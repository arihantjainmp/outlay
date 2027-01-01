-- Agent access: scoped API tokens and agent audit log.

ALTER TABLE api_tokens
  ADD COLUMN scopes TEXT NOT NULL DEFAULT '["read","write"]';

CREATE TABLE agent_audit_logs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  token_id TEXT REFERENCES api_tokens (id) ON DELETE SET NULL,
  token_name TEXT,
  interface TEXT NOT NULL CHECK (interface IN ('api', 'mcp')),
  action TEXT NOT NULL,
  tool_name TEXT,
  method TEXT,
  path TEXT,
  status INTEGER NOT NULL,
  error_code TEXT,
  duration_ms INTEGER,
  detail TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL
);

CREATE INDEX idx_agent_audit_user_created
  ON agent_audit_logs (user_id, created_at DESC, id DESC);
CREATE INDEX idx_agent_audit_token
  ON agent_audit_logs (token_id, created_at DESC);
