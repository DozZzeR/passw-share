import type { Id, ProjectRole } from '@passw-share/core';
import type { Pool } from 'pg';
import type { RoleRequest, RoleRequestStore } from '../services/role-requests.js';

interface Row {
  id: string;
  project_id: string;
  user_id: string;
  role: ProjectRole;
  requested_by: string;
  created_at: Date;
}

const toRequest = (row: Row): RoleRequest => ({
  id: row.id, projectId: row.project_id, userId: row.user_id, role: row.role,
  requestedBy: row.requested_by, createdAt: row.created_at.toISOString(),
});

const COLUMNS = 'id, project_id, user_id, role, requested_by, created_at';

export class PostgresRoleRequestStore implements RoleRequestStore {
  constructor(private readonly pool: Pool) {}

  async list(projectId: Id): Promise<RoleRequest[]> {
    const { rows } = await this.pool.query<Row>(
      `SELECT ${COLUMNS} FROM project_role_requests WHERE project_id = $1 ORDER BY created_at, id`, [projectId]);
    return rows.map(toRequest);
  }

  async find(id: Id): Promise<RoleRequest | undefined> {
    const { rows } = await this.pool.query<Row>(`SELECT ${COLUMNS} FROM project_role_requests WHERE id = $1`, [id]);
    return rows[0] ? toRequest(rows[0]) : undefined;
  }

  async create(request: RoleRequest): Promise<boolean> {
    const result = await this.pool.query(
      `INSERT INTO project_role_requests (${COLUMNS}) VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (project_id, user_id) DO NOTHING`,
      [request.id, request.projectId, request.userId, request.role, request.requestedBy, request.createdAt]);
    return result.rowCount === 1;
  }

  async remove(id: Id): Promise<boolean> {
    const result = await this.pool.query('DELETE FROM project_role_requests WHERE id = $1', [id]);
    return result.rowCount === 1;
  }
}
