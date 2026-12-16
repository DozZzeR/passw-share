import type { ProjectAccessReport } from '../../shared/model/types';
import { roleLabel } from '../../shared/model/roles';
import { Badge } from '../../shared/ui/Badge';

interface AccessExplainProps {
  report: ProjectAccessReport | null;
}

/** Shows effective access per project member along with every grant/role source contributing to it. */
export function AccessExplain({ report }: AccessExplainProps) {
  if (!report || !Array.isArray(report.members)) return null;
  return (
    <section aria-label="Effective access">
      <h3>Effective access</h3>
      {report.members.length === 0 ? (
        <p className="pws-hint">No members in this project yet.</p>
      ) : (
        <ul aria-label="Effective member access" className="pws-people">
          {report.members.map((member) => (
            <li key={member.userId} data-testid={`effective-${member.userId}`}>
              <span className="pws-people__who">
                <strong>{member.name}</strong>
                {member.email ? <small>{member.email}</small> : null}
                <span className="pws-people__tags">
                  <Badge>{roleLabel(member.role)}</Badge>
                  <Badge tone={member.effectiveLevel === 'none' ? 'neutral' : 'info'}>
                    effective: {member.effectiveLevel}
                  </Badge>
                </span>
              </span>
              <ul aria-label={`Sources for ${member.name}`} className="pws-people__sources">
                {member.sources.length > 0 ? member.sources.map((src, idx) => (
                  <li key={`${src.grantId ?? src.kind}-${idx}`}>
                    {src.label} · {src.scope}{src.targetName ? ` “${src.targetName}”` : ''} · {src.level}
                  </li>
                )) : <li>No active data grants</li>}
              </ul>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
