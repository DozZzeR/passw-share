import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { resolvePublicApiBaseUrl } from '../../shared/api/client';
import { agentApi, grantApi, projectApi, secretApi } from '../../shared/api/endpoints';
import type {
  AccessGrant, Category, Id, IssuedAgentKey, Project, PublicAgent, PublicAgentKey, SecretSummary,
} from '../../shared/model/types';
import { Badge } from '../../shared/ui/Badge';
import { Button } from '../../shared/ui/Button';
import { ErrorBanner } from '../../shared/ui/ErrorBanner';
import { Field, SelectField } from '../../shared/ui/Field';

export function AgentsSection() {
  const [agents, setAgents] = useState<PublicAgent[]>([]);
  const [selectedId, setSelectedId] = useState<Id>('');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');

  const [keys, setKeys] = useState<PublicAgentKey[]>([]);
  const [keyLabel, setKeyLabel] = useState('');
  const [ttlDays, setTtlDays] = useState('30');
  const [issuedKey, setIssuedKey] = useState<IssuedAgentKey | null>(null);

  const [projects, setProjects] = useState<Project[]>([]);
  const [grantProjectId, setGrantProjectId] = useState<Id>('');
  const [projectSecrets, setProjectSecrets] = useState<SecretSummary[]>([]);
  const [secretsById, setSecretsById] = useState<Record<Id, SecretSummary>>({});
  const [categoriesById, setCategoriesById] = useState<Record<Id, Category>>({});
  const [grantSecretId, setGrantSecretId] = useState<Id>('');
  const [grantLevel, setGrantLevel] = useState<'see' | 'read'>('read');
  const [agentGrants, setAgentGrants] = useState<AccessGrant[]>([]);

  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const selectedIdRef = useRef<Id>('');
  selectedIdRef.current = selectedId;

  const selectedAgent = agents.find((a) => a.id === selectedId) ?? null;

  const loadAgents = useCallback(async () => {
    try {
      const [agentList, projectList, allSecrets] = await Promise.all([
        agentApi.list(),
        projectApi.list(),
        secretApi.list({}).catch(() => [] as SecretSummary[]),
      ]);
      setAgents(agentList);
      const teamProjects = projectList.filter((p) => !p.isPersonal);
      setProjects(teamProjects);
      if (teamProjects[0]) setGrantProjectId((curr) => curr || teamProjects[0]!.id);
      if (allSecrets.length > 0) {
        setSecretsById((prev) => {
          const next = { ...prev };
          for (const s of allSecrets) next[s.id] = s;
          return next;
        });
      }
      const catResults = await Promise.allSettled(
        teamProjects.map((p) => projectApi.listCategories(p.id)),
      );
      const nextCats: Record<Id, Category> = {};
      for (const res of catResults) {
        if (res.status === 'fulfilled') {
          for (const c of res.value) nextCats[c.id] = c;
        }
      }
      setCategoriesById(nextCats);
    } catch (caught) {
      setError(caught);
    }
  }, []);

  useEffect(() => {
    void loadAgents();
  }, [loadAgents]);

  useEffect(() => {
    if (!selectedAgent) {
      setKeys([]);
      setAgentGrants([]);
      setIssuedKey(null);
      return;
    }
    const ctrl = new AbortController();
    Promise.all([
      agentApi.listKeys(selectedAgent.id, ctrl.signal),
      grantApi.list({}, ctrl.signal),
    ]).then(([keyList, allGrants]) => {
      if (ctrl.signal.aborted) return;
      setKeys(keyList);
      setAgentGrants(
        allGrants.filter((g) => !g.revokedAt && g.principalType === 'user' && g.principalId === selectedAgent.userId),
      );
    }).catch((caught: unknown) => {
      if (!ctrl.signal.aborted) setError(caught);
    });
    return () => ctrl.abort();
  }, [selectedAgent]);

  useEffect(() => {
    if (!grantProjectId) {
      setProjectSecrets([]);
      setGrantSecretId('');
      return;
    }
    const ctrl = new AbortController();
    secretApi.list({ projectId: grantProjectId }, ctrl.signal).then(
      (list) => {
        if (!ctrl.signal.aborted) {
          setProjectSecrets(list);
          setSecretsById((prev) => {
            const next = { ...prev };
            for (const s of list) next[s.id] = s;
            return next;
          });
          setGrantSecretId('');
        }
      },
      () => undefined,
    );
    return () => ctrl.abort();
  }, [grantProjectId]);

  const createAgent = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setPending(true);
    try {
      const created = await agentApi.create(name.trim(), description.trim() || undefined);
      setAgents((list) => [...list, created]);
      setSelectedId(created.id);
      setName('');
      setDescription('');
    } catch (caught) {
      setError(caught);
    } finally {
      setPending(false);
    }
  };

  const toggleStatus = async (agent: PublicAgent) => {
    setError(null);
    setPending(true);
    try {
      const nextStatus = agent.status === 'active' ? 'disabled' : 'active';
      const updated = await agentApi.setStatus(agent.id, nextStatus);
      setAgents((list) => list.map((a) => (a.id === updated.id ? updated : a)));
      if (selectedId === updated.id) {
        setKeys(await agentApi.listKeys(updated.id));
      }
    } catch (caught) {
      setError(caught);
    } finally {
      setPending(false);
    }
  };

  const issueKey = async (event: FormEvent) => {
    event.preventDefault();
    if (!selectedAgent) return;
    const targetAgentId = selectedAgent.id;
    setError(null);
    setPending(true);
    try {
      const days = Number.parseInt(ttlDays, 10);
      const issued = await agentApi.createKey(
        targetAgentId,
        keyLabel.trim(),
        Number.isFinite(days) ? days : 30,
      );
      if (selectedIdRef.current !== targetAgentId) return;
      setIssuedKey(issued);
      setKeys((list) => [issued.record, ...list]);
      setKeyLabel('');
    } catch (caught) {
      setError(caught);
    } finally {
      setPending(false);
    }
  };

  const revokeKey = async (keyId: Id) => {
    if (!selectedAgent) return;
    setError(null);
    setPending(true);
    try {
      await agentApi.revokeKey(selectedAgent.id, keyId);
      setKeys(await agentApi.listKeys(selectedAgent.id));
    } catch (caught) {
      setError(caught);
    } finally {
      setPending(false);
    }
  };

  const grantToAgent = async (event: FormEvent) => {
    event.preventDefault();
    if (!selectedAgent || !grantProjectId) return;
    setError(null);
    setPending(true);
    try {
      const targetType = grantSecretId ? 'secret' : 'project';
      const targetId = grantSecretId || grantProjectId;
      const created = await grantApi.create({
        targetType,
        targetId,
        projectId: grantProjectId,
        principalType: 'user',
        principalId: selectedAgent.userId,
        level: grantLevel,
      });
      setAgentGrants((list) => [...list, created]);
    } catch (caught) {
      setError(caught);
    } finally {
      setPending(false);
    }
  };

  const revokeGrant = async (grantId: Id) => {
    setError(null);
    setPending(true);
    try {
      await grantApi.revoke(grantId);
      setAgentGrants((list) => list.filter((g) => g.id !== grantId));
    } catch (caught) {
      setError(caught);
    } finally {
      setPending(false);
    }
  };

  const mcpSnippet = issuedKey
    ? JSON.stringify({
      mcpServers: {
        passwshare: {
          command: 'node',
          args: ['packages/mcp/dist/index.js'],
          env: {
            PASSWSHARE_API_URL: resolvePublicApiBaseUrl(),
            PASSWSHARE_AGENT_KEY: issuedKey.key,
          },
        },
      },
    }, null, 2)
    : null;

  const projectsById = Object.fromEntries(projects.map((p) => [p.id, p]));

  const formatSecretOption = (s: SecretSummary) => {
    const details = [s.domain, s.username].filter(Boolean).join(' · ');
    return details ? `${s.title} (${details})` : s.title;
  };

  const describeGrant = (grant: AccessGrant) => {
    const levelDesc = grant.level === 'read' ? 'read (can reveal password)' : `${grant.level} (metadata only)`;
    if (grant.targetType === 'secret') {
      const secret = secretsById[grant.targetId];
      const project = secret ? projectsById[secret.projectId] : undefined;
      const parts = [
        project ? `Project: ${project.name}` : null,
        secret?.domain ? `Site/Domain: ${secret.domain}` : null,
        secret?.username ? `Login: ${secret.username}` : null,
      ].filter(Boolean);
      return {
        title: secret ? `Secret: ${secret.title}` : `Secret: ${grant.targetId}`,
        details: parts.join(' · '),
        levelDesc,
      };
    }
    if (grant.targetType === 'category') {
      const cat = categoriesById[grant.targetId];
      const project = cat ? projectsById[cat.projectId] : undefined;
      return {
        title: cat ? `Category: ${cat.name}` : `Category: ${grant.targetId}`,
        details: project ? `Project: ${project.name} · all secrets in category` : 'All secrets in category',
        levelDesc,
      };
    }
    const project = projectsById[grant.targetId];
    return {
      title: project ? `Project: ${project.name}` : `Project: ${grant.targetId}`,
      details: 'All secrets in project',
      levelDesc,
    };
  };

  return (
    <section aria-label="AI Agents" className="pws-card">
      <h2>AI Agents &amp; API Keys</h2>
      <ErrorBanner error={error} />

      <form aria-label="Create AI agent" onSubmit={(e) => void createAgent(e)}>
        <Field label="Agent name" required value={name} onValueChange={setName} placeholder="e2e-tester or telegram-bot" />
        <Field label="Description" value={description} onValueChange={setDescription} placeholder="Optional purpose" />
        <Button type="submit" variant="primary" disabled={pending || !name.trim()}>Create agent</Button>
      </form>

      {agents.length > 0 ? (
        <ul>
          {agents.map((agent) => (
            <li key={agent.id} data-testid={`agent-${agent.id}`}>
              <strong>{agent.name}</strong>{' '}
              <Badge tone={agent.status === 'active' ? 'info' : 'warn'}>{agent.status}</Badge>{' '}
              {agent.description ? <span>{agent.description} </span> : null}
              <Button disabled={pending} onClick={() => { setSelectedId(agent.id); setIssuedKey(null); }}>Manage</Button>{' '}
              <Button variant={agent.status === 'active' ? 'danger' : 'secondary'} disabled={pending} onClick={() => void toggleStatus(agent)}>
                {agent.status === 'active' ? 'Disable' : 'Enable'}
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <p>No AI agents yet.</p>
      )}

      {selectedAgent ? (
        <div data-testid="agent-details" style={{ marginTop: '12px' }}>
          <h3>Agent: {selectedAgent.name}</h3>

          <form aria-label="Issue agent API key" onSubmit={(e) => void issueKey(e)}>
            <Field label="Key label" required value={keyLabel} onValueChange={setKeyLabel} placeholder="ci-runner" />
            <Field label="TTL (days)" type="number" min={1} max={365} value={ttlDays} onValueChange={setTtlDays} />
            <Button type="submit" variant="primary" disabled={pending || selectedAgent.status !== 'active' || !keyLabel.trim()}>
              Issue API key
            </Button>
          </form>

          {issuedKey ? (
            <div role="status" style={{ marginTop: '8px' }}>
              <p>Copy this API key now (shown once):</p>
              <code data-testid="issued-agent-key" style={{ wordBreak: 'break-all' }}>{issuedKey.key}</code>
              {mcpSnippet ? (
                <>
                  <p>MCP config (replace <code>packages/mcp/dist/index.js</code> with the absolute path if launched from another directory):</p>
                  <pre data-testid="mcp-snippet" style={{ overflowX: 'auto' }}>{mcpSnippet}</pre>
                </>
              ) : null}
              <Button onClick={() => setIssuedKey(null)}>Dismiss key</Button>
            </div>
          ) : null}

          {keys.length > 0 ? (
            <ul>
              {keys.map((k) => (
                <li key={k.id} data-testid={`agent-key-${k.id}`}>
                  <code>{k.prefix}…</code> <strong>{k.label}</strong>{' '}
                  {k.revokedAt ? <Badge tone="warn">revoked</Badge> : (
                    <Button variant="danger" disabled={pending} onClick={() => void revokeKey(k.id)}>Revoke key</Button>
                  )}
                </li>
              ))}
            </ul>
          ) : null}

          <h4>Allowed secrets &amp; projects</h4>
          {projects.length > 0 ? (
            <form aria-label="Grant secret to agent" onSubmit={(e) => void grantToAgent(e)}>
              <SelectField
                label="Team project"
                value={grantProjectId}
                onValueChange={setGrantProjectId}
                options={projects.map((p) => ({ value: p.id, label: p.name }))}
              />
              <SelectField
                label="Specific secret (optional)"
                value={grantSecretId}
                onValueChange={setGrantSecretId}
                options={[
                  { value: '', label: 'Entire project' },
                  ...projectSecrets.map((s) => ({ value: s.id, label: formatSecretOption(s) })),
                ]}
              />
              <SelectField
                label="Access level"
                value={grantLevel}
                onValueChange={setGrantLevel}
                options={[
                  { value: 'read', label: 'read (can reveal)' },
                  { value: 'see', label: 'see (metadata only)' },
                ]}
              />
              <Button type="submit" disabled={pending}>Grant access</Button>
            </form>
          ) : null}

          {agentGrants.length > 0 ? (
            <ul>
              {agentGrants.map((g) => {
                const desc = describeGrant(g);
                return (
                  <li key={g.id} data-testid={`agent-grant-${g.id}`}>
                    <strong>{desc.title}</strong>{' '}
                    <Badge tone="info">{desc.levelDesc}</Badge>{' '}
                    {desc.details ? <span>— {desc.details} </span> : null}
                    <Button variant="danger" disabled={pending} onClick={() => void revokeGrant(g.id)}>Revoke</Button>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p>No secrets granted to this agent yet.</p>
          )}
        </div>
      ) : null}
    </section>
  );
}
