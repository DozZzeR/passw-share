export interface McpProject {
  id: string;
  workspaceId: string;
  name: string;
  isPersonal: boolean;
}

export interface McpSecretSummary {
  id: string;
  projectId: string;
  categoryId?: string;
  title: string;
  domain?: string;
  username?: string;
  version: number;
}

export interface McpSecretPayload {
  password: string;
  notes?: string;
  fields?: Record<string, string>;
}

const localHosts = new Set(['localhost', '127.0.0.1']);
const SAFE_ERROR_CODE = /^[A-Z][A-Z0-9_]{1,63}$/;
const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;
const REQUEST_TIMEOUT_MS = 15_000;

/**
 * Validates the PasswShare API URL for the MCP server.
 * Requires HTTPS in production; plain HTTP is permitted strictly for localhost / 127.0.0.1.
 */
export function validateMcpApiUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error('PASSWSHARE_API_URL is required');
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('PASSWSHARE_API_URL must be a valid URL');
  }
  if (parsed.username || parsed.password) {
    throw new Error('PASSWSHARE_API_URL must not contain embedded credentials');
  }
  const isHttps = parsed.protocol === 'https:';
  const isLocalHttp = parsed.protocol === 'http:' && localHosts.has(parsed.hostname.toLowerCase());
  if (!isHttps && !isLocalHttp) {
    throw new Error('PASSWSHARE_API_URL must use HTTPS (or http://localhost for local development)');
  }
  const pathname = parsed.pathname.replace(/\/+$/, '');
  return `${parsed.origin}${pathname}`;
}

export function validateAgentKey(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('pws_ag_') || trimmed.length < 24 || trimmed.length > 256) {
    throw new Error('PASSWSHARE_AGENT_KEY must be a valid pws_ag_... agent API key');
  }
  return trimmed;
}

export class PasswShareAgentClient {
  readonly #baseUrl: string;
  readonly #apiKey: string;

  constructor(apiBaseUrl: string, agentKey: string) {
    this.#baseUrl = validateMcpApiUrl(apiBaseUrl);
    this.#apiKey = validateAgentKey(agentKey);
  }

  listProjects(): Promise<McpProject[]> {
    return this.#request<McpProject[]>('/projects');
  }

  listSecrets(filter: { projectId?: string; domain?: string } = {}): Promise<McpSecretSummary[]> {
    const params = new URLSearchParams();
    if (filter.projectId) {
      const projectId = filter.projectId.trim();
      if (!SAFE_ID.test(projectId)) throw new Error('Invalid projectId');
      params.set('projectId', projectId);
    }
    if (filter.domain) params.set('domain', filter.domain);
    const qs = params.toString();
    return this.#request<McpSecretSummary[]>(`/secrets${qs ? `?${qs}` : ''}`);
  }

  revealSecret(secretId: string): Promise<McpSecretPayload> {
    const id = secretId.trim();
    if (!SAFE_ID.test(id)) throw new Error('Invalid secretId');
    return this.#request<McpSecretPayload>(`/secrets/${encodeURIComponent(id)}/reveal`, { method: 'POST' });
  }

  async #request<T>(path: string, init: { method?: 'GET' | 'POST' } = {}): Promise<T> {
    const response = await fetch(`${this.#baseUrl}${path}`, {
      method: init.method ?? 'GET',
      credentials: 'omit',
      redirect: 'error',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${this.#apiKey}`,
      },
    });
    const type = response.headers.get('content-type') ?? '';
    const data = type.toLowerCase().includes('application/json') ? await response.json() as unknown : undefined;
    if (!response.ok) {
      const rawCode = typeof data === 'object' && data !== null && typeof (data as Record<string, unknown>).error === 'string'
        ? (data as Record<string, unknown>).error as string
        : '';
      const code = SAFE_ERROR_CODE.test(rawCode) ? rawCode : `HTTP_${response.status}`;
      throw new Error(`PasswShare API error (${response.status}): ${code}`);
    }
    if (data === undefined) {
      throw new Error(`PasswShare API error (${response.status}): INVALID_RESPONSE`);
    }
    return data as T;
  }
}
