import { useCallback, useEffect, useState } from 'react';
import { adminApi } from '../../shared/api/endpoints';
import type { AuditEvent } from '../../shared/model/types';
import { Button } from '../../shared/ui/Button';
import { ErrorBanner } from '../../shared/ui/ErrorBanner';
import { Field } from '../../shared/ui/Field';

const LIMIT = 200;

/** Meta is rendered as compact key=value pairs; the API guarantees it never contains secrets. */
function formatMeta(meta: AuditEvent['meta']): string {
  return Object.entries(meta)
    .map(([key, value]) => `${key}=${typeof value === 'object' ? JSON.stringify(value) : String(value)}`)
    .join(' ');
}

export function AuditLog() {
  const [events, setEvents] = useState<AuditEvent[]>([]);
  const [actionFilter, setActionFilter] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [ticket, setTicket] = useState(0);
  const refresh = useCallback(() => setTicket((value) => value + 1), []);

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
                <td>{event.actorId ?? '—'}</td>
                <td>{event.targetType}:{event.targetId}</td>
                <td>{formatMeta(event.meta)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
