import type { PersonalLayout, SavedLayout } from '@passw-share/core';
import type { Pool, PoolClient } from 'pg';
import { emptyLayout } from '../services/personal-layout.js';
import type { LayoutStore } from '../services/personal-layout.js';

export class PostgresLayoutStore implements LayoutStore {
  constructor(private readonly pool: Pool, private readonly active?: () => PoolClient | undefined) {}
  private get db() { return this.active?.() ?? this.pool; }
  async read(user: string): Promise<SavedLayout> {
    const { rows } = await this.db.query<{ layout: PersonalLayout; version: number }>(
      'SELECT layout, version FROM personal_layouts WHERE user_id = $1', [user]);
    const row = rows[0];
    return row ? { ...row.layout, version: row.version } : emptyLayout;
  }
  async save(user: string, version: number, layout: PersonalLayout) {
    try {
      const result = version === 0
        ? await this.db.query('INSERT INTO personal_layouts (user_id, layout, version) VALUES ($1, $2, 1) ON CONFLICT DO NOTHING',
            [user, layout])
        : await this.db.query('UPDATE personal_layouts SET layout=$2, version=version+1 WHERE user_id=$1 AND version=$3',
            [user, layout, version]);
      return result.rowCount === 1 ? { ...layout, version: version + 1 } : null;
    } catch (error) {
      if ((error as { code?: string })?.code === '40001') return null;
      throw error;
    }
  }
}
