// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { App } from '../src/app/App';
import { adminUser, mockApi, reply, sessionRoutes } from './mock-api';
import { navLink, vaultTab } from './nav';

describe('Server AI agents list', () => {
  it('shows every agent with its project and only lets a server admin switch one off', async () => {
    const agent = { id: 'ag1', userId: 'u-ag1', name: 'bot', description: '', status: 'active', projectId: 'p2', projectName: 'Team Apollo',
      createdBy: 'u1', createdAt: '2026-11-27T10:00:00.000Z' };
    const api = mockApi({
      ...sessionRoutes(adminUser),
      'GET /admin/agents': reply([agent]),
      'PATCH /admin/agents/:id/status': reply({ ...agent, projectName: undefined, status: 'disabled' }),
    });
    const user = userEvent.setup();
    render(<App />);
    await waitFor(() => expect(window.location.pathname).not.toBe('/'));
    await user.click(await waitFor(() => navLink('Agents')));
    const row = await screen.findByTestId('agent-ag1');
    expect(row).toHaveTextContent('Project: Team Apollo');
    await user.click(within(row).getByRole('button', { name: 'Disable' }));
    await waitFor(() => expect(row).toHaveTextContent('disabled'));
    expect(api.callsTo('PATCH', '/admin/agents/ag1/status')[0]?.body).toEqual({ status: 'disabled' });
    expect(within(row).queryByRole('button')).toBeNull();
    expect(screen.queryByLabelText('Agent name')).toBeNull();
  }, 15_000);
});

describe('Project AI agents tab', () => {
  it('creates an agent, issues a one-time pws_ag_ key with MCP snippet, grants a secret, and revokes key', async () => {
    const agent = {
      id: 'ag1', userId: 'u-ag1', name: 'e2e-tester', description: 'Staging Playwright',
      status: 'active' as const, projectId: 'p2', createdBy: adminUser.id, createdAt: '2026-11-27T10:00:00.000Z',
    };
    const keyRecord = {
      id: 'k1', agentId: 'ag1', label: 'ci-runner', prefix: 'pws_ag_123456',
      expiresAt: '2026-12-27T10:00:00.000Z', createdAt: '2026-11-27T10:00:00.000Z', revokedAt: null as string | null, usable: true,
    };
    let issuedKeys: (typeof keyRecord)[] = [];

    const api = mockApi({
      ...sessionRoutes(adminUser),
      'GET /projects/:id/agents': reply([]),
      'POST /projects/:id/agents': reply(agent, 201),
      'GET /projects/:id/agents/:agentId/keys': () => reply(issuedKeys),
      'POST /projects/:id/agents/:agentId/keys': () => {
        issuedKeys = [keyRecord];
        return reply({ key: 'pws_ag_1234567890abcdef1234567890', record: keyRecord }, 201);
      },
      'DELETE /projects/:id/agents/:agentId/keys/:keyId': () => {
        keyRecord.revokedAt = '2026-11-27T10:05:00.000Z';
        keyRecord.usable = false;
        issuedKeys = [{ ...keyRecord }];
        return reply({ revoked: true });
      },
      'POST /grants': reply({
        id: 'g-ag1', targetType: 'secret', targetId: 's9', principalType: 'user', principalId: 'u-ag1',
        level: 'read', grantedBy: adminUser.id, createdAt: '2026-11-27T10:01:00.000Z', revokedAt: null,
      }, 201),
    });

    const user = userEvent.setup();
    render(<App />);
    // The shell redirects "/" to a vault once it loads; a click before that gets overridden.
    await waitFor(() => expect(window.location.pathname).not.toBe('/'));
    await user.click(await waitFor(() => navLink('Team Apollo')));
    await user.click(await waitFor(() => vaultTab('Agents')));

    const section = await screen.findByRole('region', { name: 'AI Agents' });
    await user.type(within(section).getByLabelText('Agent name'), 'e2e-tester');
    await user.type(within(section).getByLabelText('Description'), 'Staging Playwright');
    await user.click(within(section).getByRole('button', { name: 'Create agent' }));

    expect(await within(section).findByTestId('agent-ag1')).toHaveTextContent('e2e-tester');

    // Issue one-time API key and verify MCP config snippet appears.
    await user.type(within(section).getByLabelText('Key label'), 'ci-runner');
    await user.click(within(section).getByRole('button', { name: 'Issue API key' }));
    expect(await within(section).findByTestId('issued-agent-key')).toHaveTextContent('pws_ag_1234567890abcdef1234567890');
    expect(within(section).getByTestId('mcp-snippet')).toHaveTextContent('PASSWSHARE_AGENT_KEY');

    // Grant access to a specific secret and verify rich human-readable description (secret, domain, login).
    await user.selectOptions(within(section).getByLabelText('Secret'), 's9');
    await user.click(within(section).getByRole('button', { name: 'Grant access' }));
    const grantRow = await within(section).findByTestId('agent-grant-g-ag1');
    expect(grantRow).toHaveTextContent('Staging DB (db.internal · app)');
    expect(api.callsTo('POST', '/grants')[0]?.body).toMatchObject({ targetType: 'secret', targetId: 's9', projectId: 'p2', level: 'read' });
    expect(grantRow).toHaveTextContent('read (can reveal password)');

    // Revoke key.
    await user.click(within(section).getByRole('button', { name: 'Revoke key' }));
    expect(await within(section).findByText('revoked')).toBeInTheDocument();
    expect(api.callsTo('DELETE', '/projects/p2/agents/ag1/keys/k1')).toHaveLength(1);
  }, 15_000);
});
