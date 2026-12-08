import React, { useState } from 'react';
import { openArchive, sealArchive } from './archive.mjs';

export const MIN_BACKUP_PASSPHRASE = 12;

export function summarizeImport(result) {
  const entries = n => n + (n === 1 ? ' entry' : ' entries');
  const parts = ['Added ' + entries(result.imported)];
  if (result.skipped) parts.push('skipped ' + entries(result.skipped) + ' already present');
  if (result.foldersSkipped) parts.push(result.foldersSkipped + (result.foldersSkipped === 1 ? ' folder' : ' folders') + ' over the limit left out');
  return parts.join('; ') + '.';
}

/**
 * The account password only authorizes the request on the server. The file is always sealed with a
 * separate backup passphrase that never leaves the browser.
 */
export function BackupPanel({ run, allowExport, allowImport, onRestore }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const password = String(fields.get('password') || '');
    const passphrase = String(fields.get('archivePassword') || '');
    setBusy(true);
    setMessage('');
    try {
      if (event.nativeEvent.submitter?.value === 'restore') {
        const file = fields.get('file');
        if (!file?.size) throw new Error('Select a backup file.');
        const archive = await openArchive(file, passphrase);
        const result = await run('import', { password, archive });
        setMessage(summarizeImport(result));
        onRestore();
      } else {
        if (passphrase.length < MIN_BACKUP_PASSPHRASE) {
          throw new Error('Use at least ' + MIN_BACKUP_PASSPHRASE + ' characters for the backup passphrase.');
        }
        if (passphrase === password) throw new Error('The backup passphrase must differ from your account password.');
        const archive = await run('export', { password });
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
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Backup failed.'); }
    finally { setBusy(false); }
  }
  if (!allowExport && !allowImport) return null;
  return <details><summary>Encrypted backup</summary><form onSubmit={submit}><fieldset disabled={busy}>
    <label>Current account password <input name="password" type="password" autoComplete="current-password" required /></label>
    <label>Backup passphrase <input name="archivePassword" type="password" autoComplete="off" required /></label>
    <small>The file is encrypted in this browser with the backup passphrase. The server never receives it.</small>
    {allowExport && <button type="submit" value="export">Download encrypted backup</button>}
    {allowImport && <><label>Backup file <input name="file" type="file" accept=".pwsbackup" /></label>
      <button type="submit" value="restore">Restore missing entries</button></>}
    </fieldset><p role="status">{busy ? 'Working…' : message}</p></form></details>;
}
