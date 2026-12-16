import { useCallback, useEffect, useState } from 'react';
import { adminApi } from '../../shared/api/endpoints';
import type { AuditEvent, Id } from '../../shared/model/types';
import { Button } from '../../shared/ui/Button';
import { ErrorBanner } from '../../shared/ui/ErrorBanner';
import { Field } from '../../shared/ui/Field';

const LIMIT = 200;

type Names = ReadonlyMap<Id, string>;

/** Meta keys that hold user IDs (`userId`, `toUserId`, `demotedUserIds`…) read as people. */
const USER_META_KEY = /userids?$/i;

function nameOf(names: Names, id: string): string {
  return names.get(id) ?? id;
}

/** Meta is rendered as compact key=value pairs; the API guarantees it never contains secrets. */
function formatMeta(meta: AuditEvent['meta'], users: Names, projects: Names): string {
  return Object.entries(meta)
    .map(([key, value]) => {
      if (USER_META_KEY.test(key)) {
        if (typeof value === 'string') return `${key}=${nameOf(users, value)}`;
        if (Array.isArray(value)) return `${key}=${value.map((item) => nameOf(users, String(item))).join(', ')}`;
      }
      if (key === 'projectId' && typeof value === 'string') return `project=${nameOf(projects, value)}`;
      return `${key}=${typeof value === 'object' ? JSON.stringify(value) : String(value)}`;
    })
    .join(' ');
}

/** User and project targets read by name; other targets (secrets, grants…) keep their ID. */
function formatTarget(event: AuditEvent, users: Names, projects: Names): string {
  if (event.targetType === 'user') return `user: ${nameOf(users, event.targetId)}`;
  if (event.targetType === 'project') return `project: ${nameOf(projects, event.targetId)}`;
  return `${event.targetType}:${event.targetId}`;
}

export function AuditLog() {
  const [events, setEvents] = useState<AuditEvent[]>([]);
  const [actionFilter, setActionFilter] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [ticket, setTicket] = useState(0);
  const [users, setUsers] = useState<Names>(new Map());
  const [projects, setProjects] = useState<Names>(new Map());
  const refresh = useCallback(() => setTicket((value) => value + 1), []);

  // Names for IDs in the log. Best effort: an unknown or deleted account keeps showing its ID.
  useEffect(() => {
    let active = true;
    Promise.allSettled([adminApi.listUsers(), adminApi.listProjects()]).then(([userRes, projectRes]) => {
      if (!active) return;
      if (userRes.status === 'fulfilled') {
        setUsers(new Map(userRes.value.map((user) => [user.id, `${user.name} (${user.email})`])));
      }
      if (projectRes.status === 'fulfilled') {
        setProjects(new Map(projectRes.value.map((project) => [project.id, project.name])));
      }
    }, () => undefined);
    return () => {
      active = false;
    };
  }, [ticket]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    adminApi.auditLogs(LIMIT).then(
      (list) => {
        if (!active) return;
        setEvents([...list].reverse());
        setError(null);
        setLoading(false);
      },
      (caught: unknown) => {
        if (!active) return;
        setError(caught);
        setLoading(false);
      },
    );
    return () => {
      active = false;
    };
  }, [ticket]);

  const query = actionFilter.trim().toLowerCase();
  const visible = query ? events.filter((event) => event.action.toLowerCase().includes(query)) : events;

  return (
    <section aria-label="Audit log">
      <div className="pws-section-head">
        <h3>Audit log</h3>
        <Button onClick={refresh} disabled={loading}>Refresh</Button>
      </div>
      <Field
        label="Filter by action" type="search" autoComplete="off" className="pws-field--narrow"
        value={actionFilter} onValueChange={setActionFilter}
      />
      <p className="pws-hint">Filtering latest {LIMIT} loaded events.</p>
      <ErrorBanner error={error} />
      {loading ? <p role="status">Loading audit events…</p> : null}
      <div className="pws-table-wrap">
        <table>
          <thead>
            <tr><th>When</th><th>Action</th><th>Actor</th><th>Target</th><th>Details</th></tr>
          </thead>
          <tbody>
            {visible.map((event) => (
              <tr key={event.id}>
                <td>{event.occurredAt}</td>
                <td>{event.action}</td>
                <td title={event.actorId ?? undefined}>{event.actorId ? nameOf(users, event.actorId) : '—'}</td>
                <td title={event.targetId}>{formatTarget(event, users, projects)}</td>
                <td>{formatMeta(event.meta, users, projects)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
