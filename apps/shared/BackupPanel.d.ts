import type { ReactElement } from 'react';
export interface ImportResult { imported: number; skipped: number; foldersSkipped?: number }
export interface BackupProps {
  run(action: 'export' | 'import', body: { password: string; code?: string; archive?: unknown }): Promise<unknown>;
  allowExport: boolean;
  allowImport: boolean;
  onRestore(): void;
}
export const MIN_BACKUP_PASSPHRASE: number;
export function summarizeImport(result: ImportResult): string;
/** The form alone (Download / Restore tabs), e.g. inside a dialog. */
export function BackupForm(props: BackupProps): ReactElement | null;
/** A collapsed "Encrypted backup" row that opens the form in place. */
export function BackupPanel(props: BackupProps): ReactElement | null;
