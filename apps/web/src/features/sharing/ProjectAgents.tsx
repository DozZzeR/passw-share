import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { resolvePublicApiBaseUrl } from '../../shared/api/client';
import { grantApi, projectAgentApi, secretApi } from '../../shared/api/endpoints';
import type {
  AccessGrant, Id, IssuedAgentKey, PublicAgent, PublicAgentKey, SecretSummary,
} from '../../shared/model/types';
import { useAsyncAction } from '../../shared/model/useAsyncAction';
import { Badge } from '../../shared/ui/Badge';
import { Button } from '../../shared/ui/Button';
import { ErrorBanner } from '../../shared/ui/ErrorBanner';
import { Field, SelectField } from '../../shared/ui/Field';

const secretLabel = (secret: SecretSummary) => {
  const details = [secret.domain, secret.username].filter(Boolean).join(' · ');
  return details ? `${secret.title} (${details})` : secret.title;
};

const mcpConfig = (key: string) => JSON.stringify({
  mcpServers: {
    passwshare: {
      command: 'node',
      args: ['packages/mcp/dist/index.js'],
      env: { PASSWSHARE_API_URL: resolvePublicApiBaseUrl(), PASSWSHARE_AGENT_KEY: key },
    },
  },
}, null, 2);

/** The Agents tab of a shared project, for its admin: agents, their keys and the secrets each may read. */
export function ProjectAgents({ projectId }: { projectId: Id }) {
  const [agents, setAgents] = useState<PublicAgent[]>([]);
  const [secrets, setSecrets] = useState<SecretSummary[]>([]);
  const [grants, setGrants] = useState<AccessGrant[]>([]);
  const [selectedId, setSelectedId] = useState<Id>('');
  const [loadError, setLoadError] = useState<unknown>(null);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const { run, pending, error } = useAsyncAction();

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    Promise.all([
      projectAgentApi.list(projectId, signal), secretApi.list({ projectId }, signal), grantApi.list({ projectId }, signal),
    ]).then(([agentList, secretList, grantList]) => {
      if (signal.aborted) return;
      setAgents(agentList);
      setSecrets(secretList);
      setGrants(grantList);
    }, (caught: unknown) => {
      if (!signal.aborted) setLoadError(caught);
    });
    return () => controller.abort();
  }, [projectId]);

  const create = (event: FormEvent) => {
    event.preventDefault();
    void run(async () => {
      const created = await projectAgentApi.create(projectId, name.trim(), description.trim() || undefined);
      setAgents((list) => [...list, created]);
      setSelectedId(created.id);
      setName('');
      setDescription('');
    });
  };
  const toggle = (agent: PublicAgent) => run(async () => {
    const updated = await projectAgentApi.setStatus(projectId, agent.id, agent.status === 'active' ? 'disabled' : 'active');
    setAgents((list) => list.map((item) => (item.id === updated.id ? updated : item)));
  });
  const selected = agents.find((agent) => agent.id === selectedId);

  return (
    <section aria-label="AI Agents" className="pws-card">
      <h3>AI agents</h3>
      <p className="pws-hint">An agent reads only the secrets you pick for it, one by one. A new key opens nothing by itself.</p>
      <ErrorBanner error={loadError ?? error} />
      <form aria-label="Create AI agent" onSubmit={create}>
        <Field label="Agent name" required value={name} onValueChange={setName} placeholder="e2e-tester or telegram-bot" />
        <Field label="Description" value={description} onValueChange={setDescription} placeholder="Optional purpose" />
        <Button type="submit" variant="primary" disabled={pending || !name.trim()}>Create agent</Button>
      </form>
      {agents.length > 0 ? (
        <ul className="pws-people">
          {agents.map((agent) => (
            <li key={agent.id} data-testid={`agent-${agent.id}`}>
              <span className="pws-people__who">
                <strong>{agent.name}</strong>
                {agent.description ? <small>{agent.description}</small> : null}
              </span>
              <Badge tone={agent.status === 'active' ? 'info' : 'warn'}>{agent.status}</Badge>
              <Button className="pws-btn--sm" disabled={pending} onClick={() => setSelectedId(agent.id)}>Manage</Button>
              <Button
                className="pws-btn--sm" variant={agent.status === 'active' ? 'danger' : 'secondary'} disabled={pending}
                onClick={() => void toggle(agent)}
              >
                {agent.status === 'active' ? 'Disable' : 'Enable'}
              </Button>
            </li>
          ))}
        </ul>
      ) : <p>No AI agents yet.</p>}
      {selected ? (
        <AgentDetails
          key={`${selected.id}:${selected.status}`} projectId={projectId} agent={selected} secrets={secrets}
          grants={grants.filter((g) => !g.revokedAt && g.principalType === 'user' && g.principalId === selected.userId)}
          onGranted={(grant) => setGrants((list) => [...list, grant])}
          onRevoked={(id) => setGrants((list) => list.filter((grant) => grant.id !== id))}
        />
      ) : null}
    </section>
  );
}

function AgentDetails({ projectId, agent, secrets, grants, onGranted, onRevoked }: {
  projectId: Id;
  agent: PublicAgent;
  secrets: readonly SecretSummary[];
  grants: readonly AccessGrant[];
  onGranted: (grant: AccessGrant) => void;
  onRevoked: (id: Id) => void;
}) {
  const [keys, setKeys] = useState<PublicAgentKey[]>([]);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [label, setLabel] = useState('');
  const [ttlDays, setTtlDays] = useState('30');
  const [issued, setIssued] = useState<IssuedAgentKey | null>(null);
  const [secretId, setSecretId] = useState<Id>('');
  const [level, setLevel] = useState<'see' | 'read'>('read');
  const { run, pending, error } = useAsyncAction();
  // Keys change here only after an action, so a slow first load must not overwrite them.
  const touched = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    projectAgentApi.listKeys(projectId, agent.id, controller.signal).then((list) => {
      if (!controller.signal.aborted && !touched.current) setKeys(list);
    }, (caught: unknown) => {
      if (!controller.signal.aborted) setLoadError(caught);
    });
    return () => controller.abort();
  }, [projectId, agent.id]);

  const issueKey = (event: FormEvent) => {
    event.preventDefault();
    void run(async () => {
      const days = Number.parseInt(ttlDays, 10);
      const created = await projectAgentApi.createKey(projectId, agent.id, label.trim(), Number.isFinite(days) ? days : 30);
      touched.current = true;
      setIssued(created);
      setLabel('');
      setKeys(await projectAgentApi.listKeys(projectId, agent.id));
    });
  };
  const revokeKey = (keyId: Id) => run(async () => {
    await projectAgentApi.revokeKey(projectId, agent.id, keyId);
    touched.current = true;
    setKeys(await projectAgentApi.listKeys(projectId, agent.id));
  });
  const grant = (event: FormEvent) => {
    event.preventDefault();
    void run(async () => {
      onGranted(await grantApi.create({
        targetType: 'secret', targetId: secretId, projectId, principalType: 'user', principalId: agent.userId, level,
      }));
      setSecretId('');
    });
  };
  const revokeGrant = (id: Id) => run(async () => {
    await grantApi.revoke(id);
    onRevoked(id);
  });
  const granted = new Set(grants.map((item) => item.targetId));
  const available = secrets.filter((secret) => !granted.has(secret.id));

  return (
    <div data-testid="agent-details" className="pws-stack">
      <h4>Agent: {agent.name}</h4>
      <ErrorBanner error={loadError ?? error} />
      <form aria-label="Issue agent API key" onSubmit={issueKey}>
        <Field label="Key label" required value={label} onValueChange={setLabel} placeholder="ci-runner" />
        <Field label="TTL (days)" type="number" min={1} max={365} value={ttlDays} onValueChange={setTtlDays} />
        <Button type="submit" variant="primary" disabled={pending || agent.status !== 'active' || !label.trim()}>Issue API key</Button>
      </form>
      {issued ? (
        <div role="status" className="pws-issued">
          <p>Copy this API key now (shown once):</p>
          <code data-testid="issued-agent-key">{issued.key}</code>
          <p>MCP config (replace <code>packages/mcp/dist/index.js</code> with the absolute path if launched from another directory):</p>
          <pre data-testid="mcp-snippet">{mcpConfig(issued.key)}</pre>
          <Button onClick={() => setIssued(null)}>Dismiss key</Button>
        </div>
      ) : null}
      {keys.length > 0 ? (
        <ul>
          {keys.map((key) => (
            <li key={key.id} data-testid={`agent-key-${key.id}`}>
              <code>{key.prefix}…</code> <strong>{key.label}</strong>{' '}
              {key.usable
                ? <Button variant="danger" disabled={pending} onClick={() => void revokeKey(key.id)}>Revoke key</Button>
                : <Badge tone="warn">{key.revokedAt === null && Date.parse(key.expiresAt) <= Date.now() ? 'expired' : 'revoked'}</Badge>}
            </li>
          ))}
        </ul>
      ) : null}

      <h4>Secrets this agent may use</h4>
      {available.length > 0 ? (
        <form aria-label="Grant secret to agent" onSubmit={grant}>
          <SelectField
            label="Secret" value={secretId} onValueChange={setSecretId}
            options={[{ value: '', label: 'Choose…' }, ...available.map((item) => ({ value: item.id, label: secretLabel(item) }))]}
          />
          <SelectField
            label="Access level" value={level} onValueChange={setLevel}
            options={[{ value: 'read', label: 'read (can reveal)' }, { value: 'see', label: 'see (metadata only)' }]}
          />
          <Button type="submit" disabled={pending || !secretId || agent.status !== 'active'}>Grant access</Button>
        </form>
      ) : null}
      {grants.length > 0 ? (
        <ul>
          {grants.map((item) => {
            const secret = secrets.find((candidate) => candidate.id === item.targetId);
            return (
              <li key={item.id} data-testid={`agent-grant-${item.id}`}>
                <strong>{secret ? secretLabel(secret) : item.targetId}</strong>{' '}
                <Badge tone="info">{item.level === 'read' ? 'read (can reveal password)' : `${item.level} (metadata only)`}</Badge>{' '}
                <Button variant="danger" disabled={pending} onClick={() => void revokeGrant(item.id)}>Revoke</Button>
              </li>
            );
          })}
        </ul>
      ) : <p>No secrets granted to this agent yet.</p>}
    </div>
  );
}
