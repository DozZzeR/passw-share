import type { VaultStore } from '@passw-share/core';
import { describe, expect, it, vi } from 'vitest';
import { ROOT, setup } from './helpers.js';

/** Counts the vault snapshots `run` takes. Postgres lists secrets with a query of its own instead of `read`. */
async function countSnapshots<T>(store: VaultStore, run: () => Promise<T>): Promise<{ result: T; snapshots: number }> {
  const spies = [
    vi.spyOn(store, 'read'),
    ...(store.readSecretDirectory ? [vi.spyOn(store as Required<VaultStore>, 'readSecretDirectory')] : []),
  ];
  try {
    const result = await run();
    return { result, snapshots: spies.reduce((count, spy) => count + spy.mock.calls.length, 0) };
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
}

describe('AI Agent accounts, scoped API keys & read-only route ceiling', () => {
  it('enforces grant whitelist, read-only ceiling, audit trail, key revoke and disable->enable Kill Switch', async () => {
    const t = await setup({ agentRevealLimit: { max: 5, windowMs: 60_000 } });
    const root = await t.login(ROOT.email, ROOT.password);
    const alice = await t.onboard(root, 'alice');

    // Admin creates a team project with two secrets (only one will be granted to the agent).
    const teamProj = (await t.call({
      method: 'POST', url: '/projects', cookie: root.cookie, payload: { name: 'Staging' },
    })).json<{ id: string }>();

    // Only the project's admin creates agents in it.
    expect((await t.call({
      method: 'POST', url: `/projects/${teamProj.id}/agents`, cookie: alice.cookie, payload: { name: 'nope' },
    })).statusCode).toBe(403);
    const allowedSecret = await t.createSecret(root, teamProj.id, 'staging-secret-pw');
    const hiddenSecret = await t.createSecret(root, teamProj.id, 'prod-secret-pw');

    // Admin creates an AI agent and issues an API key.
    const createdAgent = await t.call({
      method: 'POST', url: `/projects/${teamProj.id}/agents`, cookie: root.cookie,
      payload: { name: 'e2e-tester', description: 'Playwright staging bot' },
    });
    expect(createdAgent.statusCode).toBe(201);
    const agent = createdAgent.json<{ id: string; userId: string; status: string }>();
    expect(agent.status).toBe('active');

    // Agents cannot be added to projects (explicit direct grants only).
    expect((await t.call({
      method: 'POST', url: `/projects/${teamProj.id}/members`, cookie: root.cookie,
      payload: { userId: agent.userId, role: 'dev' },
    })).statusCode).toBe(403);

    // Agents cannot log in via password endpoint.
    expect((await t.call({
      method: 'POST', url: '/auth/login',
      payload: { email: `agent+${agent.id}@agents.passwshare.local`, password: 'any-password', clientType: 'extension' },
    })).statusCode).toBe(401);

    const keyRes = await t.call({
      method: 'POST', url: `/projects/${teamProj.id}/agents/${agent.id}/keys`, cookie: root.cookie,
      payload: { label: 'ci-runner', ttlDays: 7 },
    });
    expect(keyRes.statusCode).toBe(201);
    expect(keyRes.headers['cache-control']).toBe('no-store');
    const { key: apiKey, record: keyRec } = keyRes.json<{ key: string; record: { id: string } }>();
    expect(apiKey.startsWith('pws_ag_')).toBe(true);

    // Without grants, agent sees zero projects (no personal vault) and zero secrets.
    const emptyProjects = await t.call({ method: 'GET', url: '/projects', bearer: apiKey });
    expect(emptyProjects.statusCode).toBe(200);
    expect(emptyProjects.json()).toEqual([]);
    const emptySecrets = await t.call({ method: 'GET', url: '/secrets', bearer: apiKey });
    expect(emptySecrets.statusCode).toBe(200);
    expect(emptySecrets.json()).toEqual([]);

    // Agents cannot be granted write or share levels even by an admin.
    expect((await t.call({
      method: 'POST', url: '/grants', cookie: root.cookie,
      payload: {
        targetType: 'secret', targetId: allowedSecret.id, projectId: teamProj.id,
        principalType: 'user', principalId: agent.userId, level: 'write',
      },
    })).statusCode).toBe(403);
    expect((await t.call({
      method: 'POST', url: '/grants', cookie: root.cookie,
      payload: {
        targetType: 'project', targetId: teamProj.id,
        principalType: 'user', principalId: agent.userId, level: 'share',
      },
    })).statusCode).toBe(403);

    // Grant `see` on allowedSecret -> agent sees metadata only, reveal returns 403.
    const seeGrant = (await t.call({
      method: 'POST', url: '/grants', cookie: root.cookie,
      payload: {
        targetType: 'secret', targetId: allowedSecret.id, projectId: teamProj.id,
        principalType: 'user', principalId: agent.userId, level: 'see',
      },
    })).json<{ id: string }>();

    const { result: listedSee, snapshots } = await countSnapshots(t.store, () =>
      t.call({ method: 'GET', url: '/secrets', bearer: apiKey }));
    expect(snapshots).toBe(1);
    expect(listedSee.json<{ id: string }[]>().map((s) => s.id)).toEqual([allowedSecret.id]);
    expect((await t.call({ method: 'POST', url: `/secrets/${allowedSecret.id}/reveal`, bearer: apiKey })).statusCode).toBe(403);
    expect((await t.call({ method: 'POST', url: `/secrets/${hiddenSecret.id}/reveal`, bearer: apiKey })).statusCode).toBe(403);

    // Upgrade grant to `read` -> reveal succeeds and writes audit event under agent.userId.
    await t.call({ method: 'DELETE', url: `/grants/${seeGrant.id}`, cookie: root.cookie });
    await t.call({
      method: 'POST', url: '/grants', cookie: root.cookie,
      payload: {
        targetType: 'secret', targetId: allowedSecret.id, projectId: teamProj.id,
        principalType: 'user', principalId: agent.userId, level: 'read',
      },
    });
    const revealed = await t.call({ method: 'POST', url: `/secrets/${allowedSecret.id}/reveal`, bearer: apiKey });
    expect(revealed.statusCode).toBe(200);
    expect(revealed.json<{ password: string }>().password).toBe('staging-secret-pw');

    const auditLogs = (await t.call({ method: 'GET', url: '/audit-logs', cookie: root.cookie }))
      .json<{ actorId: string | null; action: string; targetId: string; meta: Record<string, unknown> }[]>();
    expect(auditLogs.some(
      (e) => e.actorId === agent.userId && e.action === 'secret.revealed' &&
        e.targetId === allowedSecret.id && e.meta.keyId === keyRec.id,
    )).toBe(true);

    // IDOR regression: a non-admin attempting to disable the agent via /admin/users/:id/status gets 403
    // and MUST NOT revoke the agent's active API key.
    expect((await t.call({
      method: 'PATCH', url: `/admin/users/${agent.userId}/status`, cookie: alice.cookie,
      payload: { status: 'disabled' },
    })).statusCode).toBe(403);
    expect((await t.call({ method: 'GET', url: '/me', bearer: apiKey })).statusCode).toBe(200);
    expect((await t.call({ method: 'POST', url: `/secrets/${allowedSecret.id}/reveal`, bearer: apiKey })).statusCode).toBe(200);

    // Default-deny route ceiling blocks all mutations, admin, grants, and auth routes for agent_key.
    expect((await t.call({
      method: 'POST', url: '/secrets', bearer: apiKey,
      payload: { projectId: teamProj.id, title: 'Injected', payload: { password: 'x' } },
    })).statusCode).toBe(403);
    expect((await t.call({ method: 'GET', url: '/admin/agents', bearer: apiKey })).statusCode).toBe(403);
    expect((await t.call({ method: 'GET', url: '/admin/users', bearer: apiKey })).statusCode).toBe(403);
    expect((await t.call({ method: 'POST', url: '/auth/connect-codes', bearer: apiKey })).statusCode).toBe(403);
    expect((await t.call({ method: 'GET', url: '/grants', bearer: apiKey })).statusCode).toBe(403);

    // Revoking a specific key kills access immediately, and re-revoking emits no duplicate audit event.
    await t.call({ method: 'DELETE', url: `/projects/${teamProj.id}/agents/${agent.id}/keys/${keyRec.id}`, cookie: root.cookie });
    expect((await t.call({ method: 'GET', url: '/me', bearer: apiKey })).statusCode).toBe(401);
    const auditCountAfterRevoke = (await t.store.readAudit()).length;
    await t.call({ method: 'DELETE', url: `/projects/${teamProj.id}/agents/${agent.id}/keys/${keyRec.id}`, cookie: root.cookie });
    expect((await t.store.readAudit())).toHaveLength(auditCountAfterRevoke);

    const audit = (await t.store.readAudit());
    expect(audit).toEqual(expect.arrayContaining(['agent.key_issued', 'agent.key_revoked'].map((action) =>
      expect.objectContaining({ action, targetId: keyRec.id, actorId: root.userId, meta: { agentId: agent.id } }))));
    expect(JSON.stringify(audit)).not.toContain(apiKey);

    // Agent lifecycle is journaled: creation, key issue and key revoke, never the raw key.
    const lifecycle = await t.call({ method: 'GET', url: '/audit-logs', cookie: root.cookie });
    const agentEvents = lifecycle.json<{ action: string; targetId: string; meta: Record<string, unknown> }[]>()
      .filter((e) => e.targetId === agent.id).map((e) => [e.action, e.meta.keyId ?? null]);
    expect(agentEvents).toEqual([
      ['agent.created', null], ['agent.key_created', keyRec.id], ['agent.key_revoked', keyRec.id],
    ]);
    expect(lifecycle.body).not.toContain(apiKey);

    // Issue a second key, then disable via /admin/users/:id/status -> re-enable: old key stays revoked!
    const key2 = (await t.call({
      method: 'POST', url: `/projects/${teamProj.id}/agents/${agent.id}/keys`, cookie: root.cookie,
      payload: { label: 'telegram-bot' },
    })).json<{ key: string }>().key;
    expect((await t.call({ method: 'GET', url: '/me', bearer: key2 })).statusCode).toBe(200);

    await t.call({
      method: 'PATCH', url: `/admin/users/${agent.userId}/status`, cookie: root.cookie,
      payload: { status: 'disabled' },
    });
    // Issuing a key while agent is disabled fails and writes no audit event.
    const auditBeforeDisabledKey = (await t.store.readAudit()).length;
    expect((await t.call({
      method: 'POST', url: `/projects/${teamProj.id}/agents/${agent.id}/keys`, cookie: root.cookie,
      payload: { label: 'while-disabled' },
    })).statusCode).toBe(409);
    expect((await t.store.readAudit())).toHaveLength(auditBeforeDisabledKey);

    expect((await t.call({ method: 'GET', url: '/me', bearer: key2 })).statusCode).toBe(401);
    await t.call({
      method: 'PATCH', url: `/projects/${teamProj.id}/agents/${agent.id}/status`, cookie: root.cookie,
      payload: { status: 'active' },
    });
    expect((await t.call({ method: 'GET', url: '/me', bearer: key2 })).statusCode).toBe(401);

    const statusAudit = (await t.store.readAudit()).filter((e) => e.action === 'user.status_changed' && e.targetId === agent.userId);
    expect(statusAudit).toEqual([
      expect.objectContaining({ actorId: root.userId, meta: expect.objectContaining({ previous: 'active', current: 'disabled' }) }),
      expect.objectContaining({ actorId: root.userId, meta: expect.objectContaining({ previous: 'disabled', current: 'active' }) }),
    ]);

    // Listing N visible secrets performs O(1) store reads regardless of list size.
    const extraKey = (await t.call({
      method: 'POST', url: `/projects/${teamProj.id}/agents/${agent.id}/keys`, cookie: root.cookie,
      payload: { label: 'batch-reader' },
    })).json<{ key: string }>().key;
    for (let i = 0; i < 4; i += 1) {
      const extra = await t.createSecret(root, teamProj.id, `pw-${i}`);
      await t.call({
        method: 'POST', url: '/grants', cookie: root.cookie,
        payload: { targetType: 'secret', targetId: extra.id, principalType: 'user', principalId: agent.userId, level: 'see' },
      });
    }
    const { result: multiListed, snapshots: multiSnapshots } = await countSnapshots(t.store, () =>
      t.call({ method: 'GET', url: '/secrets', bearer: extraKey }));
    expect(multiListed.json<unknown[]>()).toHaveLength(5);
    expect(multiSnapshots).toBe(1);
  }, 15_000);

  it('enforces dedicated agentRevealLimit with 429 and Retry-After', async () => {
    const t = await setup({ agentRevealLimit: { max: 2, windowMs: 60_000 } });
    const root = await t.login(ROOT.email, ROOT.password);
    const proj = (await t.call({
      method: 'POST', url: '/projects', cookie: root.cookie, payload: { name: 'QA' },
    })).json<{ id: string }>();
    const secret = await t.createSecret(root, proj.id, 'qa-pw');
    const agent = (await t.call({
      method: 'POST', url: `/projects/${proj.id}/agents`, cookie: root.cookie, payload: { name: 'qa-bot' },
    })).json<{ id: string; userId: string }>();
    await t.call({
      method: 'POST', url: '/grants', cookie: root.cookie,
      payload: {
        targetType: 'secret', targetId: secret.id, projectId: proj.id,
        principalType: 'user', principalId: agent.userId, level: 'read',
      },
    });
    const apiKey = (await t.call({
      method: 'POST', url: `/projects/${proj.id}/agents/${agent.id}/keys`, cookie: root.cookie,
      payload: { label: 'k1' },
    })).json<{ key: string }>().key;

    expect((await t.call({ method: 'POST', url: `/secrets/${secret.id}/reveal`, bearer: apiKey })).statusCode).toBe(200);
    expect((await t.call({ method: 'POST', url: `/secrets/${secret.id}/reveal`, bearer: apiKey })).statusCode).toBe(200);
    const limited = await t.call({ method: 'POST', url: `/secrets/${secret.id}/reveal`, bearer: apiKey });
    expect(limited.statusCode).toBe(429);
    expect(limited.headers['retry-after']).toBeDefined();
  }, 15_000);

  it('keeps an agent inside its project, in the hands of the project admin', async () => {
    const t = await setup({ newUsersCanCreateProjects: true });
    try {
      const root = await t.root();
      const olga = await t.onboard(root, 'olga');
      const dan = await t.onboard(root, 'dan');
      const project = async (name: string) => (await t.call({
        method: 'POST', url: '/projects', cookie: olga.cookie, payload: { name },
      })).json<{ id: string }>().id;
      const infra = await project('Infra');
      const other = await project('Other');
      const secret = await t.createSecret(olga, infra, 'infra-pw');
      const foreign = await t.createSecret(olga, other, 'other-pw');
      await t.call({ method: 'POST', url: `/projects/${infra}/members`, cookie: olga.cookie, payload: { userId: dan.userId, role: 'lead' } });
      await t.call({ method: 'POST', url: '/grants', cookie: olga.cookie, payload: {
        targetType: 'project', targetId: infra, principalType: 'user', principalId: dan.userId, level: 'share' } });

      const base = `/projects/${infra}/agents`;
      const agent = (await t.call({ method: 'POST', url: base, cookie: olga.cookie, payload: { name: 'bot' } }))
        .json<{ id: string; userId: string; projectId: string }>();
      expect(agent.projectId).toBe(infra);
      const issue = (cookie: string, url = `${base}/${agent.id}/keys`) => t.call({ method: 'POST', url, cookie, payload: { label: 'k' } });
      const grant = async (cookie: string, body: object) => (await t.call({ method: 'POST', url: '/grants', cookie,
        payload: { principalType: 'user', principalId: agent.userId, level: 'read', ...body } })).statusCode;
      const reveal = async (key: string, id = secret.id) => (await t.call({ method: 'POST', url: `/secrets/${id}/reveal`, bearer: key })).statusCode;

      // Neither a server admin nor a member with share runs the project's agents.
      for (const { cookie } of [root, dan]) {
        expect((await t.call({ method: 'GET', url: base, cookie })).statusCode).toBe(403);
        expect((await t.call({ method: 'POST', url: base, cookie, payload: { name: 'mine' } })).statusCode).toBe(403);
        expect((await issue(cookie)).statusCode).toBe(403);
        expect(await grant(cookie, { targetType: 'secret', targetId: secret.id })).toBe(403);
      }
      // Nor can the admin of another project reach it by naming their own.
      expect((await issue(olga.cookie, `/projects/${other}/agents/${agent.id}/keys`)).statusCode).toBe(404);

      // Secrets go to an agent one by one, from its own project only.
      const key = (await issue(olga.cookie)).json<{ key: string }>().key;
      expect(await reveal(key)).toBe(403);
      expect(await grant(olga.cookie, { targetType: 'project', targetId: infra })).toBe(403);
      expect(await grant(olga.cookie, { targetType: 'secret', targetId: foreign.id })).toBe(403);
      expect(await grant(olga.cookie, { targetType: 'secret', targetId: secret.id })).toBe(201);
      expect(await reveal(key)).toBe(200);
      expect(await reveal(key, foreign.id)).toBe(403);
      expect((await t.call({ method: 'GET', url: '/projects', bearer: key })).json<{ id: string }[]>().map((p) => p.id)).toEqual([infra]);
      const picker = async (id: string) => (await t.call({ method: 'GET', url: `/projects/${id}/eligible-principals`, cookie: olga.cookie }))
        .json<{ agents: { name: string }[] }>().agents.map((a) => a.name);
      expect(await picker(infra)).toEqual(['bot']);
      expect(await picker(other)).toEqual([]);

      // A moved secret is out of the agent's reach, even when its grants are kept.
      const moved = await t.call({ method: 'POST', url: `/secrets/${secret.id}/move`, cookie: olga.cookie,
        payload: { targetProjectId: other, expectedVersion: secret.version, preserveSecretGrants: true } });
      expect(moved.statusCode).toBe(200);
      expect(await reveal(key)).toBe(403);
      const back = await t.call({ method: 'POST', url: `/secrets/${secret.id}/move`, cookie: olga.cookie,
        payload: { targetProjectId: infra, expectedVersion: moved.json<{ version: number }>().version } });
      expect(back.statusCode).toBe(200);
      expect(await reveal(key)).toBe(403);
      await grant(olga.cookie, { targetType: 'secret', targetId: secret.id });
      expect(await reveal(key)).toBe(200);

      // A server admin sees the agent and may switch it off, but not back on.
      expect((await t.call({ method: 'GET', url: '/admin/agents', cookie: root.cookie })).json())
        .toEqual([expect.objectContaining({ id: agent.id, projectId: infra, projectName: 'Infra' })]);
      const adminStatus = (status: string) => t.call({ method: 'PATCH', url: `/admin/agents/${agent.id}/status`, cookie: root.cookie, payload: { status } });
      expect((await adminStatus('disabled')).statusCode).toBe(200);
      expect(await reveal(key)).toBe(401);
      expect((await adminStatus('active')).statusCode).toBe(403);
      expect((await t.call({ method: 'PATCH', url: `/admin/users/${agent.userId}/status`, cookie: root.cookie, payload: { status: 'active' } })).statusCode).toBe(403);
      expect((await t.call({ method: 'PATCH', url: `${base}/${agent.id}/status`, cookie: olga.cookie, payload: { status: 'active' } })).statusCode).toBe(200);
      expect(await reveal(key)).toBe(401);

      // A handover voids the keys: the previous admin may have kept them.
      const kept = (await issue(olga.cookie)).json<{ key: string }>().key;
      expect(await reveal(kept)).toBe(200);
      expect((await t.call({ method: 'POST', url: `/projects/${infra}/transfer`, cookie: olga.cookie, payload: { userId: dan.userId } })).statusCode).toBeLessThan(300);
      expect(await reveal(kept)).toBe(401);
      expect((await issue(olga.cookie)).statusCode).toBe(403);
      expect((await t.call({ method: 'GET', url: `${base}/${agent.id}/keys`, cookie: dan.cookie })).json<{ usable: boolean }[]>()
        .every((k) => !k.usable)).toBe(true);
      const fresh = (await issue(dan.cookie)).json<{ key: string }>().key;
      expect(await reveal(fresh)).toBe(200);

      // Deleting the project leaves a disabled agent without one.
      expect((await t.call({ method: 'DELETE', url: `/admin/projects/${infra}`, cookie: root.cookie })).statusCode).toBe(204);
      expect(await reveal(fresh)).toBe(401);
      expect((await t.call({ method: 'GET', url: '/admin/agents', cookie: root.cookie })).json())
        .toEqual([expect.objectContaining({ id: agent.id, projectId: null, status: 'disabled' })]);
    } finally {
      await t.app.close();
    }
  }, 30_000);
});
