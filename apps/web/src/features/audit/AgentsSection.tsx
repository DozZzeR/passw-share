import { useEffect, useState } from 'react';
import { agentApi } from '../../shared/api/endpoints';
import type { PublicAgent } from '../../shared/model/types';
import { useAsyncAction } from '../../shared/model/useAsyncAction';
import { Badge } from '../../shared/ui/Badge';
import { Button } from '../../shared/ui/Button';
import { ErrorBanner } from '../../shared/ui/ErrorBanner';

/** Every agent on the server. A server admin may switch one off; only its project's admin turns it back on. */
export function AgentsSection() {
  const [agents, setAgents] = useState<PublicAgent[] | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const { run, pending, error } = useAsyncAction();

  useEffect(() => {
    const controller = new AbortController();
    agentApi.list(controller.signal).then(setAgents, (caught: unknown) => {
      if (!controller.signal.aborted) setLoadError(caught);
    });
    return () => controller.abort();
  }, []);

  const disable = (agent: PublicAgent) => run(async () => {
    const updated = await agentApi.disable(agent.id);
    setAgents((list) => list?.map((item) => (item.id === updated.id ? { ...item, status: updated.status } : item)) ?? null);
  });

  return (
    <section aria-label="AI Agents" className="pws-card">
      <h2>AI agents</h2>
      <ErrorBanner error={loadError ?? error} />
      {agents?.length === 0 ? <p>No AI agents yet.</p> : null}
      {agents?.length ? (
        <ul className="pws-people">
          {agents.map((agent) => (
            <li key={agent.id} data-testid={`agent-${agent.id}`}>
              <span className="pws-people__who">
                <strong>{agent.name}</strong>
                <small>{agent.projectName ? `Project: ${agent.projectName}` : 'No project'}{agent.description ? ` · ${agent.description}` : ''}</small>
              </span>
              <Badge tone={agent.status === 'active' ? 'info' : 'warn'}>{agent.status}</Badge>
              {agent.status === 'active' ? (
                <Button variant="danger" className="pws-btn--sm" disabled={pending} onClick={() => void disable(agent)}>Disable</Button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
