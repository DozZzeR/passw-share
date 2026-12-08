import type { ReactElement } from 'react';
export interface BackupProps {
  run(action: 'export' | 'import', body: { password: string; archive?: unknown }): Promise<unknown>;
  allowExport: boolean;
  allowImport: boolean;
  onRestore(): void;
}
export function BackupPanel(props: BackupProps): ReactElement | null;
