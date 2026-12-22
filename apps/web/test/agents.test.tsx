// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { App } from '../src/app/App';
import { adminUser, mockApi, reply, sessionRoutes } from './mock-api';
import { navLink } from './nav';

describe('Admin AI Agents section', () => {
  it('creates an agent, issues a one-time pws_ag_ key with MCP snippet, grants a secret, and revokes key', async () => {
    const agent = {
      id: 'ag1', userId: 'u-ag1', name: 'e2e-tester', description: 'Staging Playwright',
      status: 'active' as const, createdBy: adminUser.id, createdAt: '2026-11-27T10:00:00.000Z',
    };
    const keyRecord = {
      id: 'k1', agentId: 'ag1', label: 'ci-runner', prefix: 'pws_ag_123456',
      expiresAt: '2026-12-27T10:00:00.000Z', createdAt: '2026-11-27T10:00:00.000Z', revokedAt: null as string | null,
    };
    let issuedKeys: (typeof keyRecord)[] = [];

    const api = mockApi({
      ...sessionRoutes(adminUser),
      'GET /admin/users': reply([adminUser]),
      'GET /audit-logs': reply([]),
      'GET /admin/agents': reply([]),
      'POST /admin/agents': reply(agent, 201),
      'GET /admin/agents/:id/keys': () => reply(issuedKeys),
      'POST /admin/agents/:id/keys': () => {
        issuedKeys = [keyRecord];
        return reply({ key: 'pws_ag_1234567890abcdef1234567890', record: keyRecord }, 201);
      },
      'DELETE /admin/agents/:id/keys/:keyId': () => {
        keyRecord.revokedAt = '2026-11-27T10:05:00.000Z';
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
    await user.click(await waitFor(() => navLink('Agents')));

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

    // Grant access to a specific secret and verify rich human-readable description (secret, project, domain, login).
    await user.selectOptions(within(section).getByLabelText('Specific secret (optional)'), 's9');
    await user.click(within(section).getByRole('button', { name: 'Grant access' }));
    const grantRow = await within(section).findByTestId('agent-grant-g-ag1');
    expect(grantRow).toHaveTextContent('Secret: Staging DB');
    expect(grantRow).toHaveTextContent('Project: Team Apollo');
    expect(grantRow).toHaveTextContent('read (can reveal password)');

    // Revoke key.
    await user.click(within(section).getByRole('button', { name: 'Revoke key' }));
    expect(await within(section).findByText('revoked')).toBeInTheDocument();
    expect(api.callsTo('DELETE', '/admin/agents/ag1/keys/k1')).toHaveLength(1);
  }, 15_000);
});
