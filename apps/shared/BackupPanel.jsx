import React, { useState } from 'react';
import { openArchive, sealArchive } from './archive.mjs';

export function BackupPanel({ run, allowExport, allowImport, onRestore }) {
  const [busy, setBusy] = useState(false);
  const [different, setDifferent] = useState(false);
  const [message, setMessage] = useState('');
  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const password = String(fields.get('password') || '');
    const archivePassword = different ? String(fields.get('archivePassword') || '') : password;
    setBusy(true);
    setMessage('');
    try {
      if (event.nativeEvent.submitter?.value === 'restore') {
        const file = fields.get('file');
        if (!file?.size) throw new Error('Select a backup file.');
        const archive = await openArchive(file, archivePassword);
        const result = await run('import', { password, archive });
        setMessage('Imported ' + result.imported + ' entries.');
        onRestore();
      } else {
        if (different && archivePassword.length < 12) throw new Error('Use at least 12 characters for a new backup password.');
        const archive = await run('export', { password });
        const url = URL.createObjectURL(await sealArchive(archive, archivePassword));
        try {
          const a = globalThis.document.createElement('a');
          a.href = url;
          a.download = 'passwshare-' + archive.scope + '-' + new Date().toISOString().slice(0,10) + '.pwsbackup';
          a.click();
        } finally { setTimeout(() => URL.revokeObjectURL(url), 60000); }
        setMessage('Encrypted backup downloaded.');
      }
      form.reset();
      setDifferent(false);
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Backup failed.'); }
    finally { setBusy(false); }
  }
  if (!allowExport && !allowImport) return null;
  return <details><summary>Encrypted backup</summary><form onSubmit={submit}><fieldset disabled={busy}>
    <label>Current account password <input name="password" type="password" autoComplete="off" required /></label>
    <label><input type="checkbox" checked={different} onChange={e => setDifferent(e.target.checked)} /> Use a different backup password</label>
    {different && <label>Backup password <input name="archivePassword" type="password" autoComplete="off" required /></label>}
    {allowExport && <button type="submit" value="export">Download encrypted backup</button>}
    {allowImport && <><label>Backup file <input name="file" type="file" accept=".pwsbackup" /></label>
      <button type="submit" value="restore">Import into this vault</button></>}
    </fieldset><p role="status">{busy ? 'Working…' : message}</p></form></details>;
}
