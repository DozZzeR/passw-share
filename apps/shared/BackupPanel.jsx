import React, { useState } from 'react';
import { openArchive, sealArchive } from './archive.mjs';
import { SharedIcon } from './icons.jsx';

export const MIN_BACKUP_PASSPHRASE = 12;

export function summarizeImport(result) {
  const entries = n => n + (n === 1 ? ' entry' : ' entries');
  const parts = ['Added ' + entries(result.imported)];
  if (result.skipped) parts.push('skipped ' + entries(result.skipped) + ' already present');
  if (result.foldersSkipped) parts.push(result.foldersSkipped + (result.foldersSkipped === 1 ? ' folder' : ' folders') + ' over the limit left out');
  return parts.join('; ') + '.';
}

/** Codes of the web app's and the extension's errors; any other error shows its own message. */
const refusals = {
  FORBIDDEN: 'Current account password is incorrect.',
  TOTP_REQUIRED: 'Two-factor sign-in is on: enter a code as well.',
  TOTP_INVALID: 'That code is wrong or already used. Wait for the next one and retry.',
};

/**
 * The account password only authorizes the request on the server. The file is always sealed with a
 * separate backup passphrase that never leaves the browser. Download and Restore are two tabs; a tab
 * the server does not allow is not shown.
 */
export function BackupForm({ run, allowExport, allowImport, onRestore }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [tab, setTab] = useState(allowExport ? 'export' : 'import');
  const [fileName, setFileName] = useState('');
  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const password = String(fields.get('password') || '');
    const code = String(fields.get('code') || '').trim();
    const proof = { password, ...(code ? { code } : {}) };
    const passphrase = String(fields.get('archivePassword') || '');
    setBusy(true);
    setMessage('');
    try {
      if (tab === 'import') {
        const file = fields.get('file');
        if (!file?.size) throw new Error('Select a backup file.');
        const archive = await openArchive(file, passphrase);
        const result = await run('import', { ...proof, archive });
        setMessage(summarizeImport(result));
        onRestore();
      } else {
        if (passphrase.length < MIN_BACKUP_PASSPHRASE) {
          throw new Error('Use at least ' + MIN_BACKUP_PASSPHRASE + ' characters for the backup passphrase.');
        }
        if (passphrase === password) throw new Error('The backup passphrase must differ from your account password.');
        const archive = await run('export', proof);
        const url = URL.createObjectURL(await sealArchive(archive, passphrase));
        try {
          const a = globalThis.document.createElement('a');
          a.href = url;
          a.download = 'passwshare-' + archive.scope + '-' + new Date().toISOString().slice(0,10) + '.pwsbackup';
          a.click();
        } finally { setTimeout(() => URL.revokeObjectURL(url), 60000); }
        setMessage('Encrypted backup downloaded. Keep the passphrase apart from the file.');
      }
      form.reset();
      setFileName('');
    } catch (error) { setMessage(refusals[error?.code] ?? (error instanceof Error ? error.message : 'Backup failed.')); }
    finally { setBusy(false); }
  }
  if (!allowExport && !allowImport) return null;
  const restoring = tab === 'import';
  return <form className="pws-backup__form" onSubmit={submit}><fieldset disabled={busy}>
    {allowExport && allowImport && <div className="pws-backup__tabs" role="tablist" aria-label="Backup action">
      <button type="button" role="tab" aria-selected={!restoring} onClick={() => { setTab('export'); setMessage(''); }}>Download</button>
      <button type="button" role="tab" aria-selected={restoring} onClick={() => { setTab('import'); setMessage(''); }}>Restore</button>
    </div>}
    {restoring && <label className="pws-backup__file">
      <input name="file" type="file" accept=".pwsbackup" aria-label="Backup file"
        onChange={(e) => setFileName(e.currentTarget.files?.[0]?.name ?? '')} />
      <SharedIcon name="upload" />
      <span>{fileName ? <b>{fileName}</b> : <>Choose a <b>.pwsbackup</b> file</>}</span>
    </label>}
    <label className="pws-field"><span className="pws-field__label">Current account password</span>
      <input className="pws-input" name="password" type="password" autoComplete="current-password" required /></label>
    <label className="pws-field"><span className="pws-field__label">Two-factor code, if you use one</span>
      <input className="pws-input" name="code" type="text" autoComplete="one-time-code" maxLength={64} spellCheck={false} /></label>
    <label className="pws-field"><span className="pws-field__label">Backup passphrase</span>
      <input className="pws-input" name="archivePassword" type="password" autoComplete="off" required
        placeholder={restoring ? 'Passphrase of the file' : 'At least ' + MIN_BACKUP_PASSPHRASE + ' characters'} /></label>
    {restoring
      ? <p className="pws-backup__note">Entries that already exist are skipped; nothing is overwritten.</p>
      : <p className="pws-backup__note"><SharedIcon name="shield" />The file is encrypted in this browser with the backup passphrase. The server never receives it.</p>}
    <button type="submit" className="pws-btn pws-btn--primary pws-btn--wide">
      {restoring ? 'Restore missing entries' : <><SharedIcon name="download" />Download encrypted backup</>}
    </button>
    </fieldset><p role="status" className="pws-backup__status">{busy ? 'Working…' : message}</p></form>;
}

/** A one-line row ("Encrypted backup ›") that opens the form in place. */
export function BackupPanel(props) {
  const [open, setOpen] = useState(false);
  if (!props.allowExport && !props.allowImport) return null;
  return <section className={'pws-backup' + (open ? ' pws-backup--open' : '')} aria-label="Encrypted backup">
    <button type="button" className="pws-backup__row" aria-expanded={open} onClick={() => setOpen(!open)}>
      <SharedIcon name="lock" />
      <span className="pws-backup__title"><b>Encrypted backup</b>
        {!open && <small>{props.allowImport ? 'Download or restore a .pwsbackup file' : 'Download a .pwsbackup file'}</small>}</span>
      <SharedIcon name={open ? 'close' : 'chevron'} />
    </button>
    {open && <BackupForm {...props} />}
  </section>;
}
