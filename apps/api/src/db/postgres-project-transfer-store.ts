import type { Id } from '@passw-share/core';
import type { Pool } from 'pg';
import type { ProjectTransfer, ProjectTransferStore } from '../services/project-transfers.js';

interface Row {
  project_id: string;
  to_user_id: string;
  requested_by: string;
  created_at: Date;
  due_at: Date;
}

const toTransfer = (row: Row): ProjectTransfer => ({
  projectId: row.project_id, toUserId: row.to_user_id, requestedBy: row.requested_by,
  createdAt: row.created_at.toISOString(), dueAt: row.due_at.toISOString(),
});

const COLUMNS = 'project_id, to_user_id, requested_by, created_at, due_at';

export class PostgresProjectTransferStore implements ProjectTransferStore {
  constructor(private readonly pool: Pool) {}

  async list(): Promise<ProjectTransfer[]> {
    const { rows } = await this.pool.query<Row>(`SELECT ${COLUMNS} FROM project_transfers ORDER BY due_at, project_id`);
    return rows.map(toTransfer);
  }

  async find(projectId: Id): Promise<ProjectTransfer | undefined> {
    const { rows } = await this.pool.query<Row>(`SELECT ${COLUMNS} FROM project_transfers WHERE project_id = $1`, [projectId]);
    return rows[0] ? toTransfer(rows[0]) : undefined;
  }

  async create(transfer: ProjectTransfer): Promise<boolean> {
    const result = await this.pool.query(
      `INSERT INTO project_transfers (${COLUMNS}) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (project_id) DO NOTHING`,
      [transfer.projectId, transfer.toUserId, transfer.requestedBy, transfer.createdAt, transfer.dueAt]);
    return result.rowCount === 1;
  }

  async take(projectId: Id): Promise<ProjectTransfer | undefined> {
    const { rows } = await this.pool.query<Row>(`DELETE FROM project_transfers WHERE project_id = $1 RETURNING ${COLUMNS}`, [projectId]);
    return rows[0] ? toTransfer(rows[0]) : undefined;
  }

  async takeDue(now: string): Promise<ProjectTransfer[]> {
    const { rows } = await this.pool.query<Row>(`DELETE FROM project_transfers WHERE due_at <= $1 RETURNING ${COLUMNS}`, [now]);
    return rows.map(toTransfer);
  }
}
