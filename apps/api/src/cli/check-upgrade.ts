import { pathToFileURL } from 'node:url';
import { Pool } from 'pg';
import { parseServerEnv } from '../env.js';

/** One section of the report: what it means, and a query returning one `line` per finding. */
const sections: readonly { title: string; sql: string }[] = [
  {
    title: 'Projects with several admins. One stays, the others become lead and keep only access granted to them or to that role:',
    sql: `
      WITH ranked AS (
        SELECT p.id, p.name, u.name AS who, row_number() OVER (
          PARTITION BY p.id ORDER BY (u.status = 'active') DESC, (pm.user_id = p.created_by) DESC, pm.user_id) AS n
        FROM project_members pm JOIN projects p ON p.id = pm.project_id JOIN users u ON u.id = pm.user_id
        WHERE pm.role = 'project_admin'
      )
      SELECT name || ': ' || max(who) FILTER (WHERE n = 1) || ' stays admin; ' ||
        string_agg(who, ', ' ORDER BY n) FILTER (WHERE n > 1) || CASE count(*) WHEN 2 THEN ' becomes lead' ELSE ' become lead' END AS line
      FROM ranked GROUP BY id, name HAVING count(*) > 1 ORDER BY 1`,
  },
  {
    title: 'Projects with a single member. Nobody could take them over, so add a second one:',
    sql: `
      SELECT p.name || ': ' || max(u.name) AS line
      FROM projects p JOIN project_members pm ON pm.project_id = p.id JOIN users u ON u.id = pm.user_id
      WHERE NOT p.is_personal GROUP BY p.id, p.name HAVING count(*) = 1 ORDER BY 1`,
  },
  {
    title: 'Server admins inside projects. They keep their place, so check that each one belongs there:',
    sql: `
      SELECT p.name || ': ' || u.name || ' (' || u.system_role || ') is ' || pm.role AS line
      FROM project_members pm JOIN projects p ON p.id = pm.project_id JOIN users u ON u.id = pm.user_id
      WHERE u.system_role <> 'user' AND NOT p.is_personal ORDER BY 1`,
  },
  {
    title: 'Groups with access. It becomes personal access for those of the group who are members of the project:',
    sql: `
      SELECT g.name || ': ' || string_agg(DISTINCT p.name, ', ') AS line
      FROM groups g JOIN access_grants a ON a.principal_type = 'group' AND a.principal_id = g.id AND a.revoked_at IS NULL
      LEFT JOIN categories c ON a.target_type = 'category' AND c.id = a.target_id
      LEFT JOIN secrets s ON a.target_type = 'secret' AND s.id = a.target_id
      JOIN projects p ON p.id = CASE a.target_type WHEN 'project' THEN a.target_id WHEN 'category' THEN c.project_id ELSE s.project_id END
      GROUP BY g.id, g.name ORDER BY 1`,
  },
  {
    title: 'AI agents. Every key is revoked; an agent used in several projects becomes one agent in each:',
    sql: `
      SELECT ag.name || ': ' || COALESCE(string_agg(DISTINCT p.name, ', '), 'no access, will be disabled') ||
        CASE WHEN bool_or(a.target_type <> 'secret' AND p.id IS NOT NULL) THEN '; loses access to whole projects or categories' ELSE '' END AS line
      FROM agent_accounts ag JOIN users u ON u.id = ag.user_id AND u.status <> 'deleted'
      LEFT JOIN access_grants a ON a.principal_type = 'user' AND a.principal_id = ag.user_id AND a.revoked_at IS NULL
      LEFT JOIN categories c ON a.target_type = 'category' AND c.id = a.target_id
      LEFT JOIN secrets s ON a.target_type = 'secret' AND s.id = a.target_id
      LEFT JOIN projects p ON NOT p.is_personal AND
        p.id = CASE a.target_type WHEN 'project' THEN a.target_id WHEN 'category' THEN c.project_id ELSE s.project_id END
      GROUP BY ag.id, ag.name ORDER BY 1`,
  },
];

/** What moving to one admin per project, no groups and project agents will change. Reads only names, never secrets. */
export async function upgradeReport(pool: Pool): Promise<string> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN READ ONLY');
    const parts: string[] = [];
    for (const { title, sql } of sections) {
      const { rows } = await client.query<{ line: string }>(sql);
      parts.push([title, ...(rows.length ? rows.map(({ line }) => `  ${line}`) : ['  none'])].join('\n'));
    }
    return `${parts.join('\n\n')}\n`;
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
    client.release();
  }
}

const isEntrypoint = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isEntrypoint) {
  let pool: Pool | undefined;
  try {
    pool = new Pool({ connectionString: parseServerEnv(process.env).databaseUrl });
    process.stdout.write(await upgradeReport(pool));
  } catch (error) {
    process.stderr.write(`check-upgrade failed: ${error instanceof Error ? error.message : 'unknown error'}\n`);
    process.exitCode = 1;
  } finally {
    await pool?.end();
  }
}
