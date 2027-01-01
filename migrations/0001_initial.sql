-- Initial schema: multi-user accounts, built-in categories/budgets/FX/recurring
-- tracker, and SMS pipeline.

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  display_name TEXT,
  base_currency TEXT NOT NULL DEFAULT 'INR',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL
);

CREATE INDEX idx_sessions_user ON sessions (user_id);

CREATE TABLE api_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  token_prefix TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  last_used_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE INDEX idx_api_tokens_user ON api_tokens (user_id);

CREATE TABLE categories (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  slug TEXT NOT NULL,
  is_system INTEGER NOT NULL DEFAULT 0 CHECK (is_system IN (0, 1)),
  source TEXT NOT NULL DEFAULT 'user',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (user_id, slug)
);

CREATE INDEX idx_categories_user ON categories (user_id, name COLLATE NOCASE);

CREATE TABLE messages (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  sender TEXT NOT NULL,
  body TEXT NOT NULL,
  received_at INTEGER NOT NULL,
  location TEXT,
  metadata TEXT,
  content_hash TEXT NOT NULL,
  idempotency_key TEXT,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'processing', 'completed', 'failed')),
  outcome TEXT
    CHECK (outcome IS NULL OR outcome IN ('not_transaction', 'accepted', 'needs_review', 'rejected')),
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  processed_at INTEGER,
  UNIQUE (user_id, content_hash),
  UNIQUE (user_id, idempotency_key)
);

CREATE INDEX idx_messages_user ON messages (user_id, created_at DESC, id DESC);
CREATE INDEX idx_messages_status ON messages (status);
CREATE INDEX idx_messages_outcome ON messages (outcome);
CREATE INDEX idx_messages_created ON messages (created_at DESC, id DESC);

CREATE TABLE transactions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  message_id TEXT UNIQUE REFERENCES messages (id) ON DELETE CASCADE,
  source TEXT NOT NULL DEFAULT 'sms' CHECK (source IN ('sms', 'manual', 'recurring')),
  recurring_id TEXT,
  type TEXT NOT NULL
    CHECK (type IN ('expense', 'refund', 'transfer', 'fee', 'cash_withdrawal', 'unknown')),
  status TEXT NOT NULL
    CHECK (status IN ('accepted', 'needs_review', 'rejected')),
  amount_minor INTEGER,
  currency TEXT NOT NULL,
  merchant TEXT,
  transaction_date INTEGER NOT NULL,
  account TEXT,
  card_last4 TEXT,
  direction TEXT
    CHECK (direction IS NULL OR direction IN ('debit', 'credit')),
  category TEXT,
  reference TEXT,
  balance_minor INTEGER,
  notes TEXT,
  tags TEXT NOT NULL DEFAULT '[]',
  confidence REAL NOT NULL,
  validation_flags TEXT NOT NULL DEFAULT '[]',
  details TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX idx_transactions_user_created ON transactions (user_id, created_at DESC, id DESC);
CREATE INDEX idx_transactions_created ON transactions (created_at DESC, id DESC);
CREATE INDEX idx_transactions_date ON transactions (transaction_date DESC);
CREATE INDEX idx_transactions_status ON transactions (status);
CREATE INDEX idx_transactions_type ON transactions (type);
CREATE INDEX idx_transactions_category ON transactions (user_id, category);

CREATE TABLE transaction_idempotency (
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  idempotency_key TEXT NOT NULL,
  transaction_id TEXT NOT NULL REFERENCES transactions (id) ON DELETE CASCADE,
  request_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, idempotency_key)
);

CREATE TABLE pipeline_runs (
  id TEXT PRIMARY KEY,
  message_id TEXT NOT NULL REFERENCES messages (id) ON DELETE CASCADE,
  attempt INTEGER NOT NULL,
  status TEXT NOT NULL
    CHECK (status IN ('running', 'completed', 'failed')),
  stage_trace TEXT NOT NULL DEFAULT '[]',
  result TEXT,
  error TEXT,
  started_at INTEGER NOT NULL,
  finished_at INTEGER
);

CREATE INDEX idx_pipeline_runs_message ON pipeline_runs (message_id, attempt DESC);

CREATE TABLE budgets (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  category_slug TEXT NOT NULL,
  amount_minor INTEGER NOT NULL CHECK (amount_minor >= 0),
  alert_threshold_pct INTEGER NOT NULL DEFAULT 80
    CHECK (alert_threshold_pct BETWEEN 1 AND 100),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (user_id, category_slug)
);

CREATE INDEX idx_budgets_user ON budgets (user_id);

CREATE TABLE budget_overrides (
  budget_id TEXT NOT NULL REFERENCES budgets (id) ON DELETE CASCADE,
  month TEXT NOT NULL,
  amount_minor INTEGER NOT NULL CHECK (amount_minor >= 0),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (budget_id, month)
);

CREATE TABLE fx_rates (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  base_currency TEXT NOT NULL,
  quote_currency TEXT NOT NULL,
  rate REAL NOT NULL CHECK (rate > 0),
  effective_date INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (user_id, base_currency, quote_currency, effective_date)
);

CREATE INDEX idx_fx_rates_lookup
  ON fx_rates (user_id, base_currency, quote_currency, effective_date DESC);

CREATE TABLE recurring_transactions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  type TEXT NOT NULL
    CHECK (type IN ('expense', 'refund', 'transfer', 'fee', 'cash_withdrawal')),
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  currency TEXT NOT NULL,
  merchant TEXT,
  category TEXT,
  notes TEXT,
  tags TEXT NOT NULL DEFAULT '[]',
  account TEXT,
  card_last4 TEXT,
  reference TEXT,
  frequency TEXT NOT NULL CHECK (frequency IN ('daily', 'weekly', 'monthly', 'yearly')),
  next_run_at INTEGER NOT NULL,
  last_run_at INTEGER,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX idx_recurring_user ON recurring_transactions (user_id, next_run_at);

CREATE TABLE recurring_occurrences (
  recurring_id TEXT NOT NULL REFERENCES recurring_transactions (id) ON DELETE CASCADE,
  scheduled_for INTEGER NOT NULL,
  transaction_id TEXT NOT NULL REFERENCES transactions (id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (recurring_id, scheduled_for)
);

