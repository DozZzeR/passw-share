import type { PasswShareAgentClient } from './client.js';

export interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string };
}

const MCP_TOOLS = [
  {
    name: 'passwshare_list_projects',
    description: 'List PasswShare team projects explicitly granted to this AI agent.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'passwshare_list_secrets',
    description: 'List metadata (id, title, domain, username) of secrets explicitly granted to this AI agent. Never returns passwords.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Optional project ID filter.' },
        domain: { type: 'string', description: 'Optional domain filter (e.g. staging.example.com).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'passwshare_reveal_secret',
    description: 'Explicitly reveal a single secret granted to this AI agent with read permission. Audited on the server.',
    inputSchema: {
      type: 'object',
      properties: {
        secretId: { type: 'string', description: 'Secret ID returned by passwshare_list_secrets.' },
      },
      required: ['secretId'],
      additionalProperties: false,
    },
  },
] as const;

const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;

function textResult(payload: unknown) {
  return { content: [{ type: 'text', text: JSON.stringify(payload) }] };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasUnknownKeys(args: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(args).some((key) => !allowed.includes(key));
}

function invalidParams(id: string | number | null, message: string): JsonRpcResponse {
  return { jsonrpc: '2.0', id, error: { code: -32602, message } };
}

/**
 * Minimal zero-dependency MCP JSON-RPC 2.0 handler for PasswShare AI agents.
 * Exposes strictly read-only, server-audited tools bound to the agent's scoped API key.
 */
export function createMcpHandler(client: PasswShareAgentClient) {
  return async function handleJsonRpc(raw: unknown): Promise<JsonRpcResponse | null> {
    if (!isObject(raw) || raw.jsonrpc !== '2.0' || typeof raw.method !== 'string') {
      return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } };
    }
    const req = raw as unknown as JsonRpcRequest;
    const id = req.id ?? null;

    // Notifications carry no id and expect no reply.
    if (req.id === undefined && req.method.startsWith('notifications/')) {
      return null;
    }

    try {
      switch (req.method) {
        case 'initialize':
          return {
            jsonrpc: '2.0',
            id,
            result: {
              protocolVersion: '2024-11-05',
              capabilities: { tools: {} },
              serverInfo: { name: 'passwshare-mcp', version: '0.1.0' },
            },
          };

        case 'ping':
          return { jsonrpc: '2.0', id, result: {} };

        case 'tools/list':
          return { jsonrpc: '2.0', id, result: { tools: MCP_TOOLS } };

        case 'tools/call': {
          const params = isObject(req.params) ? req.params : {};
          const name = typeof params.name === 'string' ? params.name : '';
          if (params.arguments !== undefined && !isObject(params.arguments)) {
            return invalidParams(id, 'arguments must be an object');
          }
          const args = isObject(params.arguments) ? params.arguments : {};

          if (name === 'passwshare_list_projects') {
            if (hasUnknownKeys(args, [])) {
              return invalidParams(id, 'passwshare_list_projects takes no arguments');
            }
            return { jsonrpc: '2.0', id, result: textResult(await client.listProjects()) };
          }
          if (name === 'passwshare_list_secrets') {
            if (hasUnknownKeys(args, ['projectId', 'domain'])) {
              return invalidParams(id, 'Unexpected argument for passwshare_list_secrets');
            }
            if (args.projectId !== undefined && (typeof args.projectId !== 'string' || !SAFE_ID.test(args.projectId.trim()))) {
              return invalidParams(id, 'projectId must be a valid identifier');
            }
            if (args.domain !== undefined && (typeof args.domain !== 'string' || args.domain.trim().length === 0)) {
              return invalidParams(id, 'domain must be a non-empty string');
            }
            const projectId = typeof args.projectId === 'string' ? args.projectId.trim() : undefined;
            const domain = typeof args.domain === 'string' ? args.domain.trim() : undefined;
            const filter = {
              ...(projectId ? { projectId } : {}),
              ...(domain ? { domain } : {}),
            };
            return { jsonrpc: '2.0', id, result: textResult(await client.listSecrets(filter)) };
          }
          if (name === 'passwshare_reveal_secret') {
            if (hasUnknownKeys(args, ['secretId'])) {
              return invalidParams(id, 'Unexpected argument for passwshare_reveal_secret');
            }
            if (typeof args.secretId !== 'string' || !SAFE_ID.test(args.secretId.trim())) {
              return invalidParams(id, 'secretId must be a valid identifier');
            }
            return { jsonrpc: '2.0', id, result: textResult(await client.revealSecret(args.secretId.trim())) };
          }
          return { jsonrpc: '2.0', id, error: { code: -32601, message: `Unknown tool: ${name}` } };
        }

        default:
          return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${req.method}` } };
      }
    } catch (error) {
      const message = error instanceof Error && error.message.startsWith('PasswShare API error ')
        ? error.message
        : 'PasswShare request failed';
      return {
        jsonrpc: '2.0',
        id,
        result: { content: [{ type: 'text', text: message }], isError: true },
      };
    }
  };
}
