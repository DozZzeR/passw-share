import { describe, expect, it, vi } from 'vitest';
import { PasswShareAgentClient, validateAgentKey, validateMcpApiUrl } from '../src/client.js';
import { createMcpHandler } from '../src/server.js';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('PasswShare MCP server (@passw-share/mcp)', () => {
  it('validates HTTPS/localhost API URLs and pws_ag_ agent keys', () => {
    expect(validateMcpApiUrl('https://vault.example.com/api/')).toBe('https://vault.example.com/api');
    expect(validateMcpApiUrl('http://localhost:8080/api')).toBe('http://localhost:8080/api');
    expect(() => validateMcpApiUrl('http://vault.example.com/api')).toThrow(/HTTPS/i);
    expect(() => validateMcpApiUrl('https://user:pass@vault.example.com/api')).toThrow(/credentials/i);
    expect(() => validateAgentKey('not-an-agent-key')).toThrow(/pws_ag_/);
    expect(validateAgentKey('pws_ag_0123456789abcdef0123456789')).toBe('pws_ag_0123456789abcdef0123456789');
  });

  it('handles initialize, tools/list, and scoped read-only tools/call via JSON-RPC 2.0', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      expect(init?.credentials).toBe('omit');
      expect(init?.redirect).toBe('error');
      expect((init?.headers as Record<string, string>)?.Authorization).toBe('Bearer pws_ag_0123456789abcdef0123456789');

      if (url.endsWith('/projects')) {
        return jsonResponse([{ id: 'p1', workspaceId: 'w1', name: 'Staging', isPersonal: false }]);
      }
      if (url.includes('/secrets?domain=staging.app')) {
        return jsonResponse([{ id: 's1', projectId: 'p1', title: 'Staging Login', domain: 'staging.app', username: 'qa', version: 1 }]);
      }
      if (url.endsWith('/secrets/s1/reveal')) {
        return jsonResponse({ password: 'mcp-revealed-password' });
      }
      if (url.endsWith('/secrets/s-forbidden/reveal')) {
        return jsonResponse({ error: 'FORBIDDEN' }, 403);
      }
      return jsonResponse({ error: 'NOT_FOUND' }, 404);
    });
    vi.stubGlobal('fetch', fetchMock);

    const client = new PasswShareAgentClient('https://vault.test/api', 'pws_ag_0123456789abcdef0123456789');
    const handle = createMcpHandler(client);

    const init = await handle({ jsonrpc: '2.0', id: 1, method: 'initialize' });
    expect(init?.result).toMatchObject({ serverInfo: { name: 'passwshare-mcp' } });

    const notif = await handle({ jsonrpc: '2.0', method: 'notifications/initialized' });
    expect(notif).toBeNull();

    const listTools = await handle({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    const toolNames = ((listTools?.result as { tools: { name: string }[] }).tools).map((t) => t.name);
    expect(toolNames).toEqual([
      'passwshare_list_projects',
      'passwshare_list_secrets',
      'passwshare_reveal_secret',
    ]);

    const projects = await handle({
      jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'passwshare_list_projects', arguments: {} },
    });
    expect(JSON.parse((projects?.result as { content: { text: string }[] }).content[0]!.text)).toEqual([
      { id: 'p1', workspaceId: 'w1', name: 'Staging', isPersonal: false },
    ]);

    const secrets = await handle({
      jsonrpc: '2.0', id: 4, method: 'tools/call',
      params: { name: 'passwshare_list_secrets', arguments: { domain: 'staging.app' } },
    });
    expect(JSON.parse((secrets?.result as { content: { text: string }[] }).content[0]!.text)[0]).toMatchObject({
      id: 's1', title: 'Staging Login',
    });

    const revealed = await handle({
      jsonrpc: '2.0', id: 5, method: 'tools/call',
      params: { name: 'passwshare_reveal_secret', arguments: { secretId: 's1' } },
    });
    expect(JSON.parse((revealed?.result as { content: { text: string }[] }).content[0]!.text)).toEqual({
      password: 'mcp-revealed-password',
    });

    const denied = await handle({
      jsonrpc: '2.0', id: 6, method: 'tools/call',
      params: { name: 'passwshare_reveal_secret', arguments: { secretId: 's-forbidden' } },
    });
    expect(denied?.result).toMatchObject({ isError: true });
  });

  it('rejects non-string or unknown tool arguments with -32602 and sanitizes upstream API errors', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ error: 'SQL syntax error: SELECT * FROM secrets' }, 500));
    vi.stubGlobal('fetch', fetchMock);

    const client = new PasswShareAgentClient('https://vault.test/api', 'pws_ag_0123456789abcdef0123456789');
    const handle = createMcpHandler(client);

    // Non-string projectId/domain must NOT silently broaden the query to all secrets.
    expect(await handle({
      jsonrpc: '2.0', id: 10, method: 'tools/call',
      params: { name: 'passwshare_list_secrets', arguments: { projectId: 123 } },
    })).toMatchObject({ error: { code: -32602 } });

    expect(await handle({
      jsonrpc: '2.0', id: 11, method: 'tools/call',
      params: { name: 'passwshare_list_secrets', arguments: { domain: { $ne: null } } },
    })).toMatchObject({ error: { code: -32602 } });

    expect(await handle({
      jsonrpc: '2.0', id: 12, method: 'tools/call',
      params: { name: 'passwshare_list_secrets', arguments: { unexpected: 'x' } },
    })).toMatchObject({ error: { code: -32602 } });

    expect(await handle({
      jsonrpc: '2.0', id: 13, method: 'tools/call',
      params: { name: 'passwshare_list_projects', arguments: { extra: true } },
    })).toMatchObject({ error: { code: -32602 } });

    expect(await handle({
      jsonrpc: '2.0', id: 15, method: 'tools/call',
      params: { name: 'passwshare_reveal_secret', arguments: { secretId: '..' } },
    })).toMatchObject({ error: { code: -32602 } });

    expect(await handle({
      jsonrpc: '2.0', id: 16, method: 'tools/call',
      params: { name: 'passwshare_reveal_secret', arguments: { secretId: '.' } },
    })).toMatchObject({ error: { code: -32602 } });

    expect(fetchMock).not.toHaveBeenCalled();

    // Arbitrary raw upstream error text must be replaced with sanitized HTTP_<status>.
    const upstreamErr = await handle({
      jsonrpc: '2.0', id: 14, method: 'tools/call',
      params: { name: 'passwshare_list_projects', arguments: {} },
    });
    expect(upstreamErr?.result).toEqual({
      content: [{ type: 'text', text: 'PasswShare API error (500): HTTP_500' }],
      isError: true,
    });
  });
});
