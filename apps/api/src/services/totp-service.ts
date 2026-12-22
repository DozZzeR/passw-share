import { DomainError } from '@passw-share/core';
import type { Id, VaultCrypto, VaultService } from '@passw-share/core';
import type { ApiConfig } from '../config.js';
import { hashToken, matchTotpStep, newRecoveryCode, newTotpSecret, verifyPassword } from '../security/auth-crypto.js';
import type { RequestLimiter } from './rate-limiter.js';
import type { TotpRecord, TotpStore } from './totp-store.js';

export const RECOVERY_CODE_COUNT = 10;
const ISSUER = 'PasswShare';

/** AAD id of the sealed TOTP secret; secret ids are UUIDs, so the two can never be swapped. */
export const totpEnvelopeId = (userId: Id): Id => `totp:${userId}`;

const normalizeRecovery = (code: string) => code.toLowerCase().replace(/[\s-]/g, '');

export class TotpService {
  constructor(
    private readonly vault: VaultService,
    private readonly store: TotpStore,
    private readonly crypto: VaultCrypto,
    private readonly limiter: RequestLimiter,
    private readonly config: ApiConfig,
    private readonly now: () => number = Date.now,
  ) {}

  async status(userId: Id): Promise<{ enabled: boolean; recoveryCodesLeft: number }> {
    const record = await this.store.get(userId);
    const enabled = record?.enabledAt !== undefined;
    return { enabled, recoveryCodesLeft: enabled ? record!.recoveryHashes.length : 0 };
  }

  /** Step one of enrollment. The password keeps a borrowed session from locking the owner out. */
  async setup(userId: Id, password: string): Promise<{ secret: string; otpauthUri: string }> {
    const user = await this.#checkPassword(userId, password);
    const secret = newTotpSecret();
    const envelope = this.crypto.encryptSecret(totpEnvelopeId(userId), { password: secret });
    if (!await this.store.savePending(userId, envelope)) throw new DomainError('CONFLICT');
    const label = `${ISSUER}:${encodeURIComponent(user.email)}`;
    return { secret, otpauthUri: `otpauth://totp/${label}?secret=${secret}&issuer=${ISSUER}` };
  }

  /** Step two: a code from the authenticator turns it on. Recovery codes are returned only here. */
  async enable(userId: Id, code: string): Promise<{ recoveryCodes: string[] }> {
    await this.#limit(userId);
    const record = await this.store.get(userId);
    if (!record || record.enabledAt !== undefined) throw new DomainError('CONFLICT');
    const step = matchTotpStep(this.#secret(record), code.trim(), this.now());
    if (step === null) throw new DomainError('TOTP_INVALID');
    const recoveryCodes = Array.from({ length: RECOVERY_CODE_COUNT }, newRecoveryCode);
    const hashes = recoveryCodes.map((value) => hashToken(normalizeRecovery(value)));
    if (!await this.store.enable(userId, record.envelope, step, hashes, this.now())) throw new DomainError('CONFLICT');
    await this.vault.recordAuditEvent({ actorId: userId, action: 'user.totp_enabled', targetId: userId });
    return { recoveryCodes };
  }

  /**
   * The second factor of an already password-checked request. Does nothing when the user has not
   * enabled it; otherwise accepts a fresh authenticator code or an unused recovery code, once.
   */
  async verify(userId: Id, code: string | undefined): Promise<void> {
    const record = await this.store.get(userId);
    if (record?.enabledAt === undefined) return;
    const given = code?.trim();
    if (!given) throw new DomainError('TOTP_REQUIRED');
    await this.#limit(userId);
    if (/^\d{6}$/.test(given)) {
      const step = matchTotpStep(this.#secret(record), given, this.now());
      if (step !== null && await this.store.useStep(userId, step)) return;
    } else {
      const remaining = await this.store.useRecoveryCode(userId, hashToken(normalizeRecovery(given)));
      if (remaining !== null) {
        await this.vault.recordAuditEvent({
          actorId: userId, action: 'user.totp_recovery_used', targetId: userId, meta: { remaining },
        });
        return;
      }
    }
    throw new DomainError('TOTP_INVALID');
  }

  async disable(userId: Id, password: string, code: string | undefined): Promise<void> {
    await this.#checkPassword(userId, password);
    await this.verify(userId, code);
    await this.#remove(userId, 'self');
  }

  /** Operator recovery for a lost phone with no recovery codes left. */
  async disableByServer(userId: Id): Promise<void> {
    await this.#remove(userId, 'server');
  }

  /** The account is gone; drop its secret without an audit entry of its own. */
  async forget(userId: Id): Promise<void> {
    await this.store.delete(userId);
  }

  async #remove(userId: Id, via: 'self' | 'server'): Promise<void> {
    const record = await this.store.get(userId);
    if (!record) throw new DomainError('NOT_FOUND');
    await this.store.delete(userId);
    await this.vault.recordAuditEvent({ actorId: userId, action: 'user.totp_disabled', targetId: userId, meta: { via } });
  }

  async #checkPassword(userId: Id, password: string) {
    await this.limiter.consume(`password:${userId}`, this.config.loginLimit);
    const user = await this.vault.getUser(userId);
    // FORBIDDEN, not 401: the session is fine and clients must not drop it over a typo.
    if (user?.status !== 'active' || !await verifyPassword(password, user.passwordHash)) {
      throw new DomainError('FORBIDDEN');
    }
    return user;
  }

  #limit(userId: Id) {
    return this.limiter.consume(`totp:${userId}`, this.config.totpLimit);
  }

  #secret(record: TotpRecord): string {
    return this.crypto.decryptSecret(totpEnvelopeId(record.userId), record.envelope).password;
  }
}
