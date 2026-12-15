import { describe, expect, it, vi } from 'vitest';
import { ROOT, setup } from './helpers.js';

describe('AI Agent accounts, scoped API keys & read-only route ceiling', () => {
  it('enforces grant whitelist, read-only ceiling, audit trail, key revoke and disable->enable Kill Switch', async () => {
    const t = await setup({ agentRevealLimit: { max: 5, windowMs: 60_000 } });
    const root = await t.login(ROOT.email, ROOT.password);
    const alice = await t.onboard(root, 'alice');

    // Non-admin cannot create agents.
    expect((await t.call({
      method: 'POST', url: '/admin/agents', cookie: alice.cookie, payload: { name: 'nope' },
    })).statusCode).toBe(403);

    // Admin creates a team project with two secrets (only one will be granted to the agent).
    const teamProj = (await t.call({
      method: 'POST', url: '/projects', cookie: root.cookie, payload: { name: 'Staging' },
    })).json<{ id: string }>();
    const allowedSecret = await t.createSecret(root, teamProj.id, 'staging-secret-pw');
    const hiddenSecret = await t.createSecret(root, teamProj.id, 'prod-secret-pw');

    // Admin creates an AI agent and issues an API key.
    const createdAgent = await t.call({
      method: 'POST', url: '/admin/agents', cookie: root.cookie,
      payload: { name: 'e2e-tester', description: 'Playwright staging bot' },
    });
    expect(createdAgent.statusCode).toBe(201);
    const agent = createdAgent.json<{ id: string; userId: string; status: string }>();
    expect(agent.status).toBe('active');

    // Agents cannot be added to project roles or groups (explicit direct grants only).
    expect((await t.call({
      method: 'POST', url: `/projects/${teamProj.id}/members`, cookie: root.cookie,
      payload: { userId: agent.userId, role: 'dev' },
    })).statusCode).toBe(403);
    const grp = (await t.call({
      method: 'POST', url: '/groups', cookie: root.cookie, payload: { name: 'QA' },
    })).json<{ id: string }>();
    expect((await t.call({
      method: 'POST', url: `/groups/${grp.id}/members`, cookie: root.cookie,
      payload: { userId: agent.userId },
    })).statusCode).toBe(403);

    // Agents cannot log in via password endpoint.
    expect((await t.call({
      method: 'POST', url: '/auth/login',
      payload: { email: `agent+${agent.id}@agents.passwshare.local`, password: 'any-password', clientType: 'extension' },
    })).statusCode).toBe(401);

    const keyRes = await t.call({
      method: 'POST', url: `/admin/agents/${agent.id}/keys`, cookie: root.cookie,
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

    const reads = vi.spyOn(t.store, 'read');
    const listedSee = await t.call({ method: 'GET', url: '/secrets', bearer: apiKey });
    expect(reads).toHaveBeenCalledTimes(1);
    reads.mockRestore();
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
    await t.call({ method: 'DELETE', url: `/admin/agents/${agent.id}/keys/${keyRec.id}`, cookie: root.cookie });
    expect((await t.call({ method: 'GET', url: '/me', bearer: apiKey })).statusCode).toBe(401);
    const auditCountAfterRevoke = (await t.store.readAudit()).length;
    await t.call({ method: 'DELETE', url: `/admin/agents/${agent.id}/keys/${keyRec.id}`, cookie: root.cookie });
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
      method: 'POST', url: `/admin/agents/${agent.id}/keys`, cookie: root.cookie,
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
      method: 'POST', url: `/admin/agents/${agent.id}/keys`, cookie: root.cookie,
      payload: { label: 'while-disabled' },
    })).statusCode).toBe(409);
    expect((await t.store.readAudit())).toHaveLength(auditBeforeDisabledKey);

    expect((await t.call({ method: 'GET', url: '/me', bearer: key2 })).statusCode).toBe(401);
    await t.call({
      method: 'PATCH', url: `/admin/agents/${agent.id}/status`, cookie: root.cookie,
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
      method: 'POST', url: `/admin/agents/${agent.id}/keys`, cookie: root.cookie,
      payload: { label: 'batch-reader' },
    })).json<{ key: string }>().key;
    await t.call({
      method: 'POST', url: '/grants', cookie: root.cookie,
      payload: { targetType: 'project', targetId: teamProj.id, principalType: 'user', principalId: agent.userId, level: 'see' },
    });
    for (let i = 0; i < 4; i += 1) {
      await t.createSecret(root, teamProj.id, `pw-${i}`);
    }
    const multiReads = vi.spyOn(t.store, 'read');
    const multiListed = await t.call({ method: 'GET', url: '/secrets', bearer: extraKey });
    expect(multiListed.json<unknown[]>()).toHaveLength(6);
    expect(multiReads).toHaveBeenCalledTimes(1);
    multiReads.mockRestore();
  }, 15_000);

  it('enforces dedicated agentRevealLimit with 429 and Retry-After', async () => {
    const t = await setup({ agentRevealLimit: { max: 2, windowMs: 60_000 } });
    const root = await t.login(ROOT.email, ROOT.password);
    const proj = (await t.call({
      method: 'POST', url: '/projects', cookie: root.cookie, payload: { name: 'QA' },
    })).json<{ id: string }>();
    const secret = await t.createSecret(root, proj.id, 'qa-pw');
    const agent = (await t.call({
      method: 'POST', url: '/admin/agents', cookie: root.cookie, payload: { name: 'qa-bot' },
    })).json<{ id: string; userId: string }>();
    await t.call({
      method: 'POST', url: '/grants', cookie: root.cookie,
      payload: {
        targetType: 'secret', targetId: secret.id, projectId: proj.id,
        principalType: 'user', principalId: agent.userId, level: 'read',
      },
    });
    const apiKey = (await t.call({
      method: 'POST', url: `/admin/agents/${agent.id}/keys`, cookie: root.cookie,
      payload: { label: 'k1' },
    })).json<{ key: string }>().key;

    expect((await t.call({ method: 'POST', url: `/secrets/${secret.id}/reveal`, bearer: apiKey })).statusCode).toBe(200);
    expect((await t.call({ method: 'POST', url: `/secrets/${secret.id}/reveal`, bearer: apiKey })).statusCode).toBe(200);
    const limited = await t.call({ method: 'POST', url: `/secrets/${secret.id}/reveal`, bearer: apiKey });
    expect(limited.statusCode).toBe(429);
    expect(limited.headers['retry-after']).toBeDefined();
  }, 15_000);

  it('blocks non-super_admin from issuing API keys for an agent with grants to inaccessible projects', async () => {
    const t = await setup();
    const root = await t.login(ROOT.email, ROOT.password);
    const regularAdmin = await t.onboard(root, 'secadmin');
    // Promote secadmin to system `admin` (not `super_admin`).
    const adminUser = (await t.store.read()).users.get(regularAdmin.userId)!;
    await t.store.commit({ users: [{ ...adminUser, systemRole: 'admin' }], audit: [] });

    // Root creates a closed project that secadmin has NO access to.
    const closedProj = (await t.call({
      method: 'POST', url: '/projects', cookie: root.cookie, payload: { name: 'Executive Vault' },
    })).json<{ id: string }>();
    const secret = await t.createSecret(root, closedProj.id, 'top-secret-pw');

    const agent = (await t.call({
      method: 'POST', url: '/admin/agents', cookie: root.cookie, payload: { name: 'exec-bot' },
    })).json<{ id: string; userId: string }>();
    await t.call({
      method: 'POST', url: '/grants', cookie: root.cookie,
      payload: {
        targetType: 'secret', targetId: secret.id, projectId: closedProj.id,
        principalType: 'user', principalId: agent.userId, level: 'read',
      },
    });

    // secadmin MUST NOT be able to mint an API key for exec-bot to bypass project isolation.
    expect((await t.call({
      method: 'POST', url: `/admin/agents/${agent.id}/keys`, cookie: regularAdmin.cookie,
      payload: { label: 'escalate' },
    })).statusCode).toBe(403);

    // Add secadmin as a project member first (active membership is required for shared project grants).
    await t.call({
      method: 'POST', url: `/projects/${closedProj.id}/members`, cookie: root.cookie,
      payload: { userId: regularAdmin.userId, role: 'viewer' },
    });
    // Granting secadmin only `see` is still insufficient (agent has `read`).
    await t.call({
      method: 'POST', url: '/grants', cookie: root.cookie,
      payload: {
        targetType: 'secret', targetId: secret.id, projectId: closedProj.id,
        principalType: 'user', principalId: regularAdmin.userId, level: 'see',
      },
    });
    expect((await t.call({
      method: 'POST', url: `/admin/agents/${agent.id}/keys`, cookie: regularAdmin.cookie,
      payload: { label: 'still-too-low' },
    })).statusCode).toBe(403);

    // Once secadmin also has `read` on the target, key issuance succeeds.
    await t.call({
      method: 'POST', url: '/grants', cookie: root.cookie,
      payload: {
        targetType: 'secret', targetId: secret.id, projectId: closedProj.id,
        principalType: 'user', principalId: regularAdmin.userId, level: 'read',
      },
    });
    expect((await t.call({
      method: 'POST', url: `/admin/agents/${agent.id}/keys`, cookie: regularAdmin.cookie,
      payload: { label: 'authorized' },
    })).statusCode).toBe(201);
  }, 15_000);
});
