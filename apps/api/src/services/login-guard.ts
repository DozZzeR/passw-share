import type { Id, VaultService } from '@passw-share/core';
import type { LoginLockPolicy } from '../config.js';
import { hashToken } from '../security/auth-crypto.js';
import { RateLimitedError } from './rate-limiter.js';

export const TRUSTED_SOURCE_MS = 90 * 24 * 60 * 60 * 1000;
/** Wrong attempts are forgotten after this long without a new one (counted from the end of a lock). */
export const LOGIN_FAILURES_FORGET_MS = 24 * 60 * 60 * 1000;
const NOTICE_MS = 7 * 24 * 60 * 60 * 1000;

export interface LoginKeys {
  /** The email alone: every address the account has not signed in from shares this counter. */
  shared: string;
  /** The email from one network address; its own counter once the account has signed in from there. */
  source: string;
}

export type LoginAttempt =
  | { allowed: true; key: string; lockedUntil: number | null }
  | { allowed: false; lockedUntil: number };

export interface LoginLock {
  userId: Id;
  lockedAt: number;
  lockedUntil: number;
}

export interface LoginGuardStore {
  /**
   * Atomically counts an attempt before the password is checked, so parallel guesses cannot exceed the
   * limit. `lockedUntil` is set when this attempt used up the limit: it still runs, the next one does not.
   */
  attempt(keys: LoginKeys, now: number, policy: LoginLockPolicy): Promise<LoginAttempt>;
  /** Takes one attempt back: its password was right. */
  release(key: string): Promise<void>;
  /** A complete sign-in clears the counter and makes the address known. */
  succeed(key: string, keys: LoginKeys, now: number, trustedUntil: number): Promise<void>;
  /** Forgets every counter and lock of an account. */
  clear(shared: string): Promise<void>;
  recordLock(lock: LoginLock): Promise<void>;
  locksSince(since: number): Promise<LoginLock[]>;
  /** The newest lock this person has dismissed the notice of; 0 when none. */
  seenUpTo(viewerId: Id): Promise<number>;
  markSeen(viewerId: Id, lockedAt: number): Promise<void>;
}

interface Counter {
  shared: string;
  failures: number;
  lockedUntil: number;
  lastAttemptAt: number;
  trustedUntil: number;
}

export class MemoryLoginGuardStore implements LoginGuardStore {
  readonly #counters = new Map<string, Counter>();
  #locks: LoginLock[] = [];
  readonly #seen = new Map<Id, number>();

  async attempt(keys: LoginKeys, now: number, policy: LoginLockPolicy): Promise<LoginAttempt> {
    if (this.#counters.size > 10_000) this.#prune(now);
    const key = (this.#counters.get(keys.source)?.trustedUntil ?? 0) > now ? keys.source : keys.shared;
    const counter = this.#counters.get(key) ?? this.#empty(keys.shared);
    if (counter.lockedUntil > now) return { allowed: false, lockedUntil: counter.lockedUntil };
    const stale = Math.max(counter.lastAttemptAt, counter.lockedUntil) + LOGIN_FAILURES_FORGET_MS <= now;
    counter.failures = stale ? 1 : counter.failures + 1;
    counter.lastAttemptAt = now;
    counter.lockedUntil = counter.failures % policy.attempts === 0
      ? now + (counter.failures === policy.attempts ? policy.firstMs : policy.nextMs) : 0;
    this.#counters.set(key, counter);
    return { allowed: true, key, lockedUntil: counter.lockedUntil || null };
  }

  async release(key: string): Promise<void> {
    const counter = this.#counters.get(key);
    if (!counter) return;
    counter.failures = Math.max(0, counter.failures - 1);
    counter.lockedUntil = 0;
  }

  async succeed(key: string, keys: LoginKeys, now: number, trustedUntil: number): Promise<void> {
    const used = this.#counters.get(key);
    if (used) Object.assign(used, { failures: 0, lockedUntil: 0 });
    this.#counters.set(keys.source, { ...this.#empty(keys.shared), lastAttemptAt: now, trustedUntil });
  }

  async clear(shared: string): Promise<void> {
    for (const [key, counter] of this.#counters) if (counter.shared === shared) this.#counters.delete(key);
  }

  async recordLock(lock: LoginLock): Promise<void> {
    this.#locks = [...this.#locks.filter((old) => old.lockedAt > lock.lockedAt - NOTICE_MS), lock];
  }

  async locksSince(since: number): Promise<LoginLock[]> {
    return this.#locks.filter((lock) => lock.lockedAt > since);
  }

  async seenUpTo(viewerId: Id): Promise<number> {
    return this.#seen.get(viewerId) ?? 0;
  }

  async markSeen(viewerId: Id, lockedAt: number): Promise<void> {
    this.#seen.set(viewerId, Math.max(lockedAt, await this.seenUpTo(viewerId)));
  }

  #empty(shared: string): Counter {
    return { shared, failures: 0, lockedUntil: 0, lastAttemptAt: 0, trustedUntil: 0 };
  }

  #prune(now: number): void {
    for (const [key, c] of this.#counters) {
      if (c.trustedUntil <= now && Math.max(c.lastAttemptAt, c.lockedUntil) + LOGIN_FAILURES_FORGET_MS <= now) this.#counters.delete(key);
    }
  }
}

/** One home or office: an IPv4 address, or the /64 an IPv6 device keeps while its own part changes. */
export function networkOf(ip: string): string {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped) return mapped[1]!;
  if (!ip.includes(':')) return ip;
  const [head = '', tail] = ip.toLowerCase().split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const full = tail === undefined ? left : [...left, ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  return full.slice(0, 4).map((part) => part.replace(/^0+(?=.)/, '')).join(':') + '::/64';
}

const sharedKey = (email: string) => hashToken(`login:${email.trim().toLowerCase()}`);

export interface LoginLockNotice extends LoginLock {
  name: string;
  email: string;
}

/**
 * Closes sign-in to an account after several wrong passwords. Addresses the account has signed in from
 * keep a counter of their own: otherwise anyone who knows an email could keep its owner out for good.
 */
export class LoginGuard {
  constructor(
    private readonly vault: VaultService,
    private readonly store: LoginGuardStore,
    private readonly policy: LoginLockPolicy,
    private readonly now: () => number = Date.now,
  ) {}

  /** Throws RateLimitedError while sign-in is closed. The caller must settle the attempt it gets. */
  async begin(email: string, clientIp: string) {
    const keys: LoginKeys = {
      shared: sharedKey(email),
      source: hashToken(`login:${email.trim().toLowerCase()}:${networkOf(clientIp)}`),
    };
    const now = this.now();
    const attempt = await this.store.attempt(keys, now, this.policy);
    if (!attempt.allowed) throw new RateLimitedError(Math.max(1, Math.ceil((attempt.lockedUntil - now) / 1000)));
    return {
      /** Wrong password. Records the lock when this was the last allowed attempt on a real account. */
      fail: async (userId: Id | undefined) => {
        if (!attempt.lockedUntil || userId === undefined) return;
        await this.store.recordLock({ userId, lockedAt: now, lockedUntil: attempt.lockedUntil });
        await this.vault.recordAuditEvent({
          actorId: null, action: 'auth.login_locked', targetId: userId,
          meta: { until: new Date(attempt.lockedUntil).toISOString() },
        });
      },
      release: () => this.store.release(attempt.key),
      succeed: () => this.store.succeed(attempt.key, keys, this.now(), this.now() + TRUSTED_SOURCE_MS),
    };
  }

  /**
   * The last week's locks the actor has not dismissed: server admins see all, a project admin those of its
   * members, anyone their own.
   */
  async notices(actorId: Id): Promise<LoginLockNotice[]> {
    const locks = await this.store.locksSince(Math.max(this.now() - NOTICE_MS, await this.store.seenUpTo(actorId)));
    if (!locks.length) return [];
    const people = new Map((await this.vault.listSupervisedUsers(actorId)).map((user) => [user.id, user]));
    const latest = new Map<Id, LoginLockNotice>();
    for (const lock of [...locks].sort((a, b) => a.lockedAt - b.lockedAt)) {
      const user = people.get(lock.userId);
      if (user) latest.set(user.id, { ...lock, name: user.name, email: user.email });
    }
    return [...latest.values()].reverse();
  }

  /** `lockedAt` is the newest lock shown, so one that came meanwhile still gets its notice. */
  async dismiss(actorId: Id, lockedAt: number): Promise<void> {
    await this.store.markSeen(actorId, Math.min(lockedAt, this.now()));
  }
}

/** For the operator's password reset: the person must be able to sign in with the new password. */
export function forgetLoginFailures(store: Pick<LoginGuardStore, 'clear'>, email: string): Promise<void> {
  return store.clear(sharedKey(email));
}
