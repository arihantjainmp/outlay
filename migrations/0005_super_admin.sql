-- Super admin accounts, signup invites, signup settings, and admin audit log.

ALTER TABLE users
  ADD COLUMN role TEXT NOT NULL DEFAULT 'user'
  CHECK (role IN ('user', 'super_admin'));

ALTER TABLE users
  ADD COLUMN disabled_at INTEGER;

CREATE INDEX idx_users_role ON users (role);

CREATE TABLE signup_invites (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  token_prefix TEXT NOT NULL,
  email TEXT,
  label TEXT,
  max_uses INTEGER NOT NULL DEFAULT 1 CHECK (max_uses >= 1),
  uses INTEGER NOT NULL DEFAULT 0 CHECK (uses >= 0),
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER,
  last_used_at INTEGER,
  created_by_user_id TEXT REFERENCES users (id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX idx_signup_invites_created ON signup_invites (created_at DESC, id DESC);
CREATE INDEX idx_signup_invites_token_hash ON signup_invites (token_hash);

CREATE TABLE system_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_by_user_id TEXT REFERENCES users (id) ON DELETE SET NULL,
  updated_at INTEGER NOT NULL
);

INSERT INTO system_settings (key, value, updated_by_user_id, updated_at)
VALUES ('signup_mode', 'open', NULL, 0);

CREATE TABLE admin_audit_logs (
  id TEXT PRIMARY KEY,
  actor_user_id TEXT REFERENCES users (id) ON DELETE SET NULL,
  actor_email TEXT NOT NULL,
  action TEXT NOT NULL,
  target_type TEXT,
  target_id TEXT,
  detail TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL
);

CREATE INDEX idx_admin_audit_created ON admin_audit_logs (created_at DESC, id DESC);
CREATE INDEX idx_admin_audit_actor ON admin_audit_logs (actor_user_id, created_at DESC);
