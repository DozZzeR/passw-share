export interface Migration {
  readonly version: string;
  readonly sql: string;
}

export const migrations: readonly Migration[] = Object.freeze([
  {
    version: '001_init',
    sql: `
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        email TEXT NOT NULL,
        name TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        system_role TEXT NOT NULL CHECK (system_role IN ('super_admin', 'admin', 'user')),
        status TEXT NOT NULL CHECK (status IN ('invited', 'active', 'disabled'))
      );
      CREATE UNIQUE INDEX IF NOT EXISTS users_email_lower_uq ON users (lower(email));

      CREATE TABLE IF NOT EXISTS workspaces (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL CHECK (kind IN ('personal', 'company', 'client')),
        name TEXT NOT NULL,
        owner_user_id TEXT REFERENCES users(id)
      );

      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL REFERENCES workspaces(id),
        name TEXT NOT NULL,
        created_by TEXT NOT NULL REFERENCES users(id),
        is_personal BOOLEAN NOT NULL
      );
      CREATE INDEX IF NOT EXISTS projects_workspace_idx ON projects (workspace_id);

      CREATE TABLE IF NOT EXISTS categories (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id),
        name TEXT NOT NULL,
        slug TEXT NOT NULL,
        UNIQUE (project_id, slug)
      );

      CREATE TABLE IF NOT EXISTS secrets (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id),
        category_id TEXT REFERENCES categories(id),
        title TEXT NOT NULL,
        url TEXT,
        domain TEXT,
        username TEXT,
        ciphertext BYTEA NOT NULL,
        iv BYTEA NOT NULL,
        auth_tag BYTEA NOT NULL,
        wrapped_dek BYTEA NOT NULL,
        dek_iv BYTEA NOT NULL,
        dek_auth_tag BYTEA NOT NULL,
        kek_version INTEGER NOT NULL CHECK (kek_version > 0),
        created_by TEXT NOT NULL REFERENCES users(id),
        updated_by TEXT NOT NULL REFERENCES users(id),
        version INTEGER NOT NULL CHECK (version > 0),
        envelope_revision INTEGER NOT NULL CHECK (envelope_revision > 0)
      );
      CREATE INDEX IF NOT EXISTS secrets_project_id_idx ON secrets (project_id);
      CREATE INDEX IF NOT EXISTS secrets_domain_lower_idx ON secrets (lower(domain)) WHERE domain IS NOT NULL;

      CREATE TABLE IF NOT EXISTS groups (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS groups_name_lower_uq ON groups (lower(name));

      CREATE TABLE IF NOT EXISTS group_members (
        group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id),
        PRIMARY KEY (group_id, user_id)
      );

      CREATE TABLE IF NOT EXISTS project_members (
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id),
        role TEXT NOT NULL CHECK (role IN ('project_admin', 'lead', 'dev', 'qa', 'viewer', 'custom')),
        PRIMARY KEY (project_id, user_id)
      );

      CREATE TABLE IF NOT EXISTS access_grants (
        id TEXT PRIMARY KEY,
        target_type TEXT NOT NULL CHECK (target_type IN ('project', 'category', 'secret')),
        target_id TEXT NOT NULL,
        principal_type TEXT NOT NULL CHECK (principal_type IN ('user', 'group', 'project_role')),
        principal_id TEXT NOT NULL,
        level TEXT NOT NULL CHECK (level IN ('see', 'read', 'write', 'share')),
        granted_by TEXT NOT NULL REFERENCES users(id),
        created_at TIMESTAMPTZ NOT NULL,
        revoked_at TIMESTAMPTZ
      );
      CREATE INDEX IF NOT EXISTS access_grants_active_target_idx
        ON access_grants (target_type, target_id) WHERE revoked_at IS NULL;

      CREATE TABLE IF NOT EXISTS audit_logs (
        seq BIGSERIAL PRIMARY KEY,
        id TEXT NOT NULL UNIQUE,
        occurred_at TIMESTAMPTZ NOT NULL,
        actor_id TEXT,
        action TEXT NOT NULL,
        target_type TEXT NOT NULL,
        target_id TEXT NOT NULL,
        meta JSONB NOT NULL
      );
      CREATE INDEX IF NOT EXISTS audit_logs_occurred_seq_idx ON audit_logs (occurred_at DESC, seq DESC);

      CREATE OR REPLACE FUNCTION passwshare_audit_append_only() RETURNS trigger AS $$
      BEGIN
        RAISE EXCEPTION 'audit_logs is append-only';
      END;
      $$ LANGUAGE plpgsql;

      DROP TRIGGER IF EXISTS audit_logs_no_mutate ON audit_logs;
      CREATE TRIGGER audit_logs_no_mutate
        BEFORE UPDATE OR DELETE ON audit_logs
        FOR EACH ROW EXECUTE FUNCTION passwshare_audit_append_only();

      CREATE TABLE IF NOT EXISTS invitations (
        token_hash TEXT PRIMARY KEY,
        id TEXT NOT NULL UNIQUE,
        email TEXT NOT NULL,
        expires_at BIGINT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS invitations_expires_idx ON invitations (expires_at);

      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id),
        expires_at BIGINT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions (user_id);

      CREATE TABLE IF NOT EXISTS session_tokens (
        token_hash TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (kind IN ('cookie', 'access', 'refresh')),
        expires_at BIGINT NOT NULL,
        retired_at BIGINT
      );
      CREATE INDEX IF NOT EXISTS session_tokens_session_idx ON session_tokens (session_id);
    `,
  },
  {
    version: '002_hardening',
    sql: `
      CREATE INDEX IF NOT EXISTS secrets_category_id_idx
        ON secrets (category_id) WHERE category_id IS NOT NULL;

      DROP TRIGGER IF EXISTS audit_logs_no_truncate ON audit_logs;
      CREATE TRIGGER audit_logs_no_truncate
        BEFORE TRUNCATE ON audit_logs
        FOR EACH STATEMENT EXECUTE FUNCTION passwshare_audit_append_only();
    `,
  },
  {
    version: '003_connect_codes',
    sql: `
      CREATE TABLE IF NOT EXISTS connect_codes (
        code_hash TEXT PRIMARY KEY,
        id TEXT NOT NULL UNIQUE,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        expires_at BIGINT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS connect_codes_expires_idx ON connect_codes (expires_at);
      CREATE INDEX IF NOT EXISTS connect_codes_user_idx ON connect_codes (user_id);
    `,
  },
  {
    version: '004_agents',
    sql: `
      CREATE TABLE IF NOT EXISTS agent_accounts (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        created_by TEXT NOT NULL REFERENCES users(id),
        created_at BIGINT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS agent_keys (
        key_hash TEXT PRIMARY KEY,
        id TEXT NOT NULL UNIQUE,
        agent_id TEXT NOT NULL REFERENCES agent_accounts(id) ON DELETE CASCADE,
        label TEXT NOT NULL,
        prefix TEXT NOT NULL,
        expires_at BIGINT NOT NULL,
        created_at BIGINT NOT NULL,
        revoked_at BIGINT
      );
      CREATE INDEX IF NOT EXISTS agent_keys_agent_idx ON agent_keys (agent_id);
    `,
  },
  {
    version: '005_user_revocation_epoch',
    sql: `
      ALTER TABLE users ADD COLUMN IF NOT EXISTS revocation_epoch INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE sessions ADD COLUMN IF NOT EXISTS user_revocation_epoch INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE connect_codes ADD COLUMN IF NOT EXISTS user_revocation_epoch INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE agent_keys ADD COLUMN IF NOT EXISTS user_revocation_epoch INTEGER NOT NULL DEFAULT 0;
    `,
  },
  {
    version: '006_rate_limits_and_expiry',
    sql: `
      -- Fixed-window counters shared by every API replica; keys are SHA-256 digests (no emails or IPs at rest).
      DO $compat$ BEGIN IF EXISTS (SELECT FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='rate_limits' AND column_name='bucket') THEN ALTER TABLE rate_limits RENAME COLUMN bucket TO key_hash; ALTER TABLE rate_limits RENAME COLUMN hits TO count; ALTER TABLE rate_limits RENAME COLUMN expires_at TO reset_at; ALTER TABLE rate_limits ALTER COLUMN reset_at TYPE BIGINT USING (extract(epoch FROM reset_at)*1000)::BIGINT; END IF; END; $compat$;
      CREATE TABLE IF NOT EXISTS rate_limits (
        key_hash TEXT PRIMARY KEY,
        count INTEGER NOT NULL,
        reset_at BIGINT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS rate_limits_reset_idx ON rate_limits (reset_at);
      CREATE INDEX IF NOT EXISTS sessions_expires_idx ON sessions (expires_at);
      CREATE INDEX IF NOT EXISTS session_tokens_expires_idx ON session_tokens (expires_at);
    `,
  },
  {
    version: '007_project_ownership',
    sql: `
      -- Server-level right to create shared projects. Existing users keep the old behaviour (everyone could).
      ALTER TABLE users ADD COLUMN IF NOT EXISTS can_create_projects BOOLEAN NOT NULL DEFAULT true;
      ALTER TABLE users ALTER COLUMN can_create_projects SET DEFAULT false;

      -- 'deleted' is a terminal tombstone: audit rows and authorship keep pointing at the account.
      ALTER TABLE users DROP CONSTRAINT IF EXISTS users_status_check;
      ALTER TABLE users ADD CONSTRAINT users_status_check
        CHECK (status IN ('invited', 'active', 'disabled', 'deleted'));
    `,
  },
  {
    version: '008_personal_layouts',
    sql: `CREATE TABLE personal_layouts (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      version INTEGER NOT NULL CHECK (version > 0),
      layout JSONB NOT NULL
    )`,
  },
  {
    version: '009_project_description',
    sql: `ALTER TABLE projects ADD COLUMN IF NOT EXISTS description TEXT NOT NULL DEFAULT ''`,
  },
  {
    version: '010_member_manager_role',
    sql: `
      ALTER TABLE project_members DROP CONSTRAINT IF EXISTS project_members_role_check;
      ALTER TABLE project_members ADD CONSTRAINT project_members_role_check
        CHECK (role IN ('project_admin', 'member_manager', 'lead', 'dev', 'qa', 'viewer', 'custom'));
    `,
  },
  {
    // A member manager's pending request for a role that carries data grants; a project admin resolves it.
    version: '011_project_role_requests',
    sql: `CREATE TABLE project_role_requests (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      role TEXT NOT NULL CHECK (role IN ('lead', 'dev', 'qa', 'viewer', 'custom')),
      requested_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TIMESTAMPTZ NOT NULL,
      UNIQUE (project_id, user_id)
    )`,
  },
  {
    version: '012_user_totp',
    sql: `CREATE TABLE user_totp (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      ciphertext BYTEA NOT NULL,
      iv BYTEA NOT NULL,
      auth_tag BYTEA NOT NULL,
      wrapped_dek BYTEA NOT NULL,
      dek_iv BYTEA NOT NULL,
      dek_auth_tag BYTEA NOT NULL,
      kek_version INTEGER NOT NULL CHECK (kek_version > 0),
      enabled_at BIGINT,
      last_step BIGINT NOT NULL DEFAULT 0,
      recovery_hashes TEXT[] NOT NULL DEFAULT '{}'
    )`,
  },
  {
    // One project_admin per project: its owner (the creator) if still an active admin, else another
    // active admin. The others become lead, as after a transfer.
    version: '013_single_project_admin',
    sql: `
      UPDATE project_members m SET role = 'lead'
      FROM (
        SELECT pm.project_id, pm.user_id, row_number() OVER (
          PARTITION BY pm.project_id
          ORDER BY (u.status = 'active') DESC, (pm.user_id = p.created_by) DESC, pm.user_id
        ) AS place
        FROM project_members pm
        JOIN projects p ON p.id = pm.project_id
        JOIN users u ON u.id = pm.user_id
        WHERE pm.role = 'project_admin'
      ) ranked
      WHERE ranked.place > 1 AND m.project_id = ranked.project_id AND m.user_id = ranked.user_id;
      CREATE UNIQUE INDEX project_members_single_admin_idx ON project_members (project_id) WHERE role = 'project_admin';
    `,
  },
  {
    // A super admin's transfer waits here until due_at, visible to the project's members.
    version: '014_project_transfers',
    sql: `CREATE TABLE project_transfers (
      project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
      to_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      requested_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TIMESTAMPTZ NOT NULL,
      due_at TIMESTAMPTZ NOT NULL
    )`,
  },
  {
    // Server groups are gone: a server admin could open secrets by filling a group. Each active group
    // grant becomes a personal one for the group's people who are members of that project. The groups and
    // a copy of their grants stay for reference until a later version; nothing reads them.
    version: '015_groups_to_personal_grants',
    sql: `
      INSERT INTO access_grants (id, target_type, target_id, principal_type, principal_id, level, granted_by, created_at)
      SELECT gen_random_uuid()::text, g.target_type, g.target_id, 'user', pm.user_id, g.level, g.granted_by, g.created_at
      FROM access_grants g
      JOIN group_members gm ON gm.group_id = g.principal_id
      LEFT JOIN categories c ON g.target_type = 'category' AND c.id = g.target_id
      LEFT JOIN secrets s ON g.target_type = 'secret' AND s.id = g.target_id
      JOIN projects p ON p.id = CASE g.target_type
        WHEN 'project' THEN g.target_id WHEN 'category' THEN c.project_id ELSE s.project_id END
      JOIN project_members pm ON pm.project_id = p.id AND pm.user_id = gm.user_id
      WHERE g.principal_type = 'group' AND g.revoked_at IS NULL AND NOT p.is_personal;
      CREATE TABLE group_grants_archive AS SELECT * FROM access_grants WHERE principal_type = 'group';
      DELETE FROM access_grants WHERE principal_type = 'group';
      ALTER TABLE access_grants DROP CONSTRAINT IF EXISTS access_grants_principal_type_check;
      ALTER TABLE access_grants ADD CONSTRAINT access_grants_principal_type_check
        CHECK (principal_type IN ('user', 'project_role'));
    `,
  },
  {
    // An agent belongs to one project. One with grants in several becomes a separate agent in each, one
    // with none is disabled. Grants on whole projects and categories end: its admin picks secrets one by
    // one. Every key is revoked, since server admins could have kept the old ones.
    version: '016_project_agents',
    sql: `
      ALTER TABLE users ADD COLUMN agent_project_id TEXT REFERENCES projects(id) ON DELETE SET NULL;
      CREATE INDEX users_agent_project_idx ON users (agent_project_id) WHERE agent_project_id IS NOT NULL;

      UPDATE agent_keys SET revoked_at = (extract(epoch FROM now()) * 1000)::bigint WHERE revoked_at IS NULL;
      UPDATE users u SET revocation_epoch = u.revocation_epoch + 1 FROM agent_accounts a WHERE a.user_id = u.id;

      CREATE TABLE agent_split AS
      SELECT user_id, project_id, row_number() OVER (PARTITION BY user_id ORDER BY project_id) AS n,
        gen_random_uuid()::text AS new_user_id, gen_random_uuid()::text AS new_agent_id
      FROM (
        SELECT DISTINCT a.user_id, p.id AS project_id
        FROM agent_accounts a
        JOIN users u ON u.id = a.user_id AND u.status <> 'deleted'
        JOIN access_grants g ON g.principal_type = 'user' AND g.principal_id = a.user_id AND g.revoked_at IS NULL
        LEFT JOIN categories c ON g.target_type = 'category' AND c.id = g.target_id
        LEFT JOIN secrets s ON g.target_type = 'secret' AND s.id = g.target_id
        JOIN projects p ON NOT p.is_personal AND p.id = CASE g.target_type
          WHEN 'project' THEN g.target_id WHEN 'category' THEN c.project_id ELSE s.project_id END
      ) granted;

      UPDATE users u SET agent_project_id = a.project_id FROM agent_split a WHERE a.n = 1 AND a.user_id = u.id;
      UPDATE users u SET status = 'disabled' FROM agent_accounts a
        WHERE a.user_id = u.id AND u.status = 'active' AND u.agent_project_id IS NULL;
      INSERT INTO users (id, email, name, password_hash, system_role, status, revocation_epoch, can_create_projects, agent_project_id)
        SELECT a.new_user_id, 'agent+' || a.new_agent_id || '@agents.passwshare.local', u.name, u.password_hash,
          'user', u.status, 0, false, a.project_id
        FROM agent_split a JOIN users u ON u.id = a.user_id WHERE a.n > 1;
      INSERT INTO agent_accounts (id, user_id, name, description, created_by, created_at)
        SELECT a.new_agent_id, a.new_user_id, old.name, old.description, old.created_by, old.created_at
        FROM agent_split a JOIN agent_accounts old ON old.user_id = a.user_id WHERE a.n > 1;
      UPDATE access_grants g SET principal_id = a.new_user_id FROM agent_split a, secrets s
        WHERE a.n > 1 AND g.principal_type = 'user' AND g.principal_id = a.user_id AND g.revoked_at IS NULL
          AND g.target_type = 'secret' AND s.id = g.target_id AND s.project_id = a.project_id;
      DROP TABLE agent_split;

      UPDATE access_grants g SET revoked_at = now() FROM agent_accounts a
        WHERE g.principal_type = 'user' AND g.principal_id = a.user_id AND g.revoked_at IS NULL AND g.target_type <> 'secret';
      UPDATE access_grants g SET level = 'read' FROM agent_accounts a
        WHERE g.principal_type = 'user' AND g.principal_id = a.user_id AND g.revoked_at IS NULL AND g.level IN ('write', 'share');
    `,
  },
  {
    // Shown to a project admin before they let a person in. Past invitations come from the journal.
    version: '017_invited_by',
    sql: `
      ALTER TABLE users ADD COLUMN invited_by TEXT REFERENCES users(id), ADD COLUMN invited_at TIMESTAMPTZ;
      ALTER TABLE invitations ADD COLUMN invited_by TEXT REFERENCES users(id), ADD COLUMN invited_at TIMESTAMPTZ;
      UPDATE users u SET invited_by = i.actor_id, invited_at = i.occurred_at
      FROM (
        SELECT DISTINCT ON (r.target_id) r.target_id AS user_id, l.actor_id, l.occurred_at
        FROM audit_logs r
        JOIN users reg ON reg.id = r.target_id
        JOIN audit_logs l ON l.action = 'user.invited' AND l.seq < r.seq AND l.meta->>'email' = lower(reg.email)
        JOIN users inviter ON inviter.id = l.actor_id
        WHERE r.action = 'user.registered'
        ORDER BY r.target_id, l.seq DESC
      ) i WHERE i.user_id = u.id;
      UPDATE invitations v SET invited_by = l.actor_id, invited_at = l.occurred_at
      FROM audit_logs l JOIN users inviter ON inviter.id = l.actor_id
      WHERE l.action = 'user.invited' AND l.target_id = v.id;
    `,
  },
  {
    // Times are epoch milliseconds, as in rate_limits; 0 means never. Keys are SHA-256 digests.
    version: '018_login_locks',
    sql: `
      CREATE TABLE login_guards (
        key_hash TEXT PRIMARY KEY,
        email_hash TEXT NOT NULL,
        failures INTEGER NOT NULL DEFAULT 0,
        locked_until BIGINT NOT NULL DEFAULT 0,
        last_attempt_at BIGINT NOT NULL,
        trusted_until BIGINT NOT NULL DEFAULT 0
      );
      CREATE INDEX login_guards_email_idx ON login_guards (email_hash);
      CREATE TABLE login_locks (
        id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        locked_at BIGINT NOT NULL,
        locked_until BIGINT NOT NULL
      );
      CREATE INDEX login_locks_time_idx ON login_locks (locked_at);
      CREATE TABLE login_lock_views (
        user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        seen_up_to BIGINT NOT NULL
      );
    `,
  },
]);
