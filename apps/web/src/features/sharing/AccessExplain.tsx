import type { ProjectAccessReport } from '../../shared/model/types';
import { Badge } from '../../shared/ui/Badge';

interface AccessExplainProps {
  report: ProjectAccessReport | null;
}

/** Shows effective access per Vault member along with every grant/role source contributing to it. */
export function AccessExplain({ report }: AccessExplainProps) {
  if (!report || !Array.isArray(report.members)) return null;
  return (
    <section aria-label="Effective access" className="pws-card">
      <h3>Effective access</h3>
      {report.members.length === 0 ? (
        <p className="pws-hint">No members in this vault yet.</p>
      ) : (
        <ul aria-label="Effective member access">
          {report.members.map((member) => (
            <li key={member.userId} data-testid={`effective-${member.userId}`}>
              <strong>{member.name}</strong>
              {member.email ? <span className="pws-hint">{member.email}</span> : null}
              <Badge>{member.role}</Badge>
              <Badge tone={member.effectiveLevel === 'none' ? 'neutral' : 'info'}>
                effective: {member.effectiveLevel}
              </Badge>
              {member.sources.length > 0 ? (
                <ul aria-label={`Sources for ${member.name}`}>
                  {member.sources.map((src, idx) => (
                    <li key={`${src.grantId ?? src.kind}-${idx}`}>
                      <span>{src.label}</span>
                      <Badge>{src.scope}{src.targetName ? `: ${src.targetName}` : ''}</Badge>
                      <Badge tone="info">{src.level}</Badge>
                    </li>
                  ))}
                </ul>
              ) : (
                <span className="pws-hint">No active data grants</span>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
