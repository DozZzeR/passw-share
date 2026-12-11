import { useId, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { SERVER_DESCRIPTION_MAX } from '../shared/types.js';
import type { ProfileStatus } from '../shared/types.js';
import { validateApiBaseUrl } from '../shared/url.js';
import { formatPopupError, PopupError } from './messenger.js';
import type { PopupTransport } from './messenger.js';

type Field = 'label' | 'description' | 'apiBaseUrl';

const EDIT_NAMES: Record<Field, string> = { label: 'name', description: 'description', apiBaseUrl: 'API URL' };

interface ServerPanelProps {
  transport: PopupTransport;
  profile: ProfileStatus;
  webAppUrl: string | null;
  onSaved: () => void;
  onRemove: () => void;
}

/**
 * The chosen server: its name, description, action buttons and a details expander. Name,
 * description and API URL are set once when the server is added; they are edited here, one field
 * at a time, with the pencil in front of the field.
 */
export function ServerPanel({ transport, profile, webAppUrl, onSaved, onRemove }: ServerPanelProps) {
  const detailsId = useId();
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<Field | null>(null);
  const [draft, setDraft] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const startEdit = (field: Field) => {
    setError(null);
    setEditing(field);
    setDraft(field === 'description' ? (profile.description ?? '') : profile[field]);
  };
  const cancelEdit = () => { setEditing(null); setError(null); };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!editing) return;
    setError(null);
    setPending(true);
    try {
      let url = profile.apiBaseUrl;
      if (editing === 'apiBaseUrl') {
        url = validateApiBaseUrl(draft);
        if (url !== profile.apiBaseUrl && !(await transport.requestHostPermission(url))) {
          setError('Host permission for the configured server was declined.');
          return;
        }
      }
      if (editing === 'label' && !draft.trim()) {
        setError('Server name cannot be empty.');
        return;
      }
      await transport.send({
        type: 'SET_API_BASE_URL',
        url,
        profileId: profile.id,
        ...(editing === 'label' ? { label: draft.trim() } : {}),
        ...(editing === 'description' ? { description: draft.trim() } : {}),
      });
      setEditing(null);
      onSaved();
    } catch (caught) {
      setError(formatPopupError(
        caught instanceof Error && /^[A-Z_]+$/.test(caught.message) ? new PopupError(caught.message) : caught,
      ));
    } finally {
      setPending(false);
    }
  };

  const row = (field: Field, title: string, value: ReactNode, input: ReactNode, note?: string) => (
    <div className="pws-detail">
      <span className="pws-detail__title">{title}</span>
      {editing === field ? (
        <form className="pws-detail__edit" aria-label={`Edit ${EDIT_NAMES[field]}`} onSubmit={(e) => void save(e)}>
          {input}
          {note ? <span className="pws-hint">{note}</span> : null}
          <div className="pws-row">
            <button type="submit" className="pws-btn pws-btn--primary" disabled={pending}>Save</button>
            <button type="button" className="pws-btn" onClick={cancelEdit}>Cancel</button>
          </div>
        </form>
      ) : (
        <div className="pws-detail__value">
          <button
            type="button"
            className="pws-btn pws-btn--icon pws-btn--ghost"
            aria-label={`Edit ${EDIT_NAMES[field]}`}
            title="Edit"
            onClick={() => startEdit(field)}
          >
            <Icon name="pencil" />
          </button>
          <span>{value}</span>
        </div>
      )}
    </div>
  );

  return (
    <section className="pws-server" aria-label="Server">
      <div className="pws-server__head">
        <button
          type="button"
          className="pws-btn pws-btn--icon pws-btn--ghost pws-server__toggle"
          aria-expanded={open}
          aria-controls={detailsId}
          aria-label="Server details"
          title={open ? 'Hide details' : 'Show details'}
          onClick={() => { setOpen((v) => !v); cancelEdit(); }}
        >
          <Icon name="chevron" />
        </button>
        <h2 className="pws-server__name">{profile.label}</h2>
      </div>
      {profile.description ? <p className="pws-server__desc">{profile.description}</p> : null}

      <div className="pws-server__actions">
        {webAppUrl ? (
          <a
            className="pws-btn pws-btn--icon"
            href={webAppUrl}
            target="_blank"
            rel="noopener noreferrer"
            aria-label="Open web app"
            title={webAppUrl}
          >
            <Icon name="external" />
          </a>
        ) : null}
        <button
          type="button"
          className="pws-btn pws-btn--icon"
          aria-label="Remove server"
          title={`Remove ${profile.label}`}
          onClick={onRemove}
        >
          <Icon name="trash" />
        </button>
      </div>

      {open ? (
        <div id={detailsId} className="pws-details">
          {error ? <p role="alert" className="pws-alert">{error}</p> : null}
          {row('label', 'Name', profile.label, (
            <input
              className="pws-input"
              aria-label="Server name"
              required
              autoFocus
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
            />
          ))}
          {row('description', 'Description', profile.description || <span className="pws-meta">None</span>, (
            <textarea
              className="pws-input"
              aria-label="Server description"
              rows={3}
              autoFocus
              maxLength={SERVER_DESCRIPTION_MAX}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
            />
          ))}
          {row('apiBaseUrl', 'API URL', <code>{profile.apiBaseUrl}</code>, (
            <input
              className="pws-input"
              aria-label="Server API URL"
              type="url"
              required
              autoFocus
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
            />
          ), 'Only when the server has moved. A new address signs you out of this server.')}
          <div className="pws-detail">
            <span className="pws-detail__title">Web app</span>
            <div className="pws-detail__value pws-detail__value--plain">
              {webAppUrl ? <code>{webAppUrl}</code> : <span className="pws-meta">Unknown</span>}
            </div>
          </div>
          <div className="pws-detail">
            <span className="pws-detail__title">Account</span>
            <div className="pws-detail__value pws-detail__value--plain">
              {profile.user ? profile.user.email : <span className="pws-meta">Signed out</span>}
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}

const ICON_PATHS = {
  // Arrow leaving a box, up and to the right: opens the server's web app in a new tab.
  external: ['M14 4h6v6', 'M20 4l-9 9', 'M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5'],
  trash: ['M4 7h16', 'M10 11v6', 'M14 11v6', 'M6 7l1 12a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1l1-12', 'M9 7V4h6v3'],
  plus: ['M12 5v14', 'M5 12h14'],
  pencil: ['M4 20h4L19 9l-4-4L4 16v4Z', 'M13.5 6.5l4 4'],
  // Right-pointing triangle; CSS turns it down when the details are open.
  chevron: ['M9 6l7 6-7 6Z'],
} as const;

export function Icon({ name }: { name: keyof typeof ICON_PATHS }) {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false"
      fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      {ICON_PATHS[name].map((d) => <path key={d} d={d} />)}
    </svg>
  );
}
