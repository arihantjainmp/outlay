-- Initial schema: SMS messages, extracted transactions, pipeline run history,
-- and Firefly III integration (instances, synced categories, expense syncs).

CREATE TABLE messages (
  id TEXT PRIMARY KEY,
  sender TEXT NOT NULL,
  body TEXT NOT NULL,
  received_at INTEGER NOT NULL,
  location TEXT,
  metadata TEXT,
  content_hash TEXT NOT NULL UNIQUE,
  idempotency_key TEXT UNIQUE,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'processing', 'completed', 'failed')),
  outcome TEXT
    CHECK (outcome IS NULL OR outcome IN ('not_transaction', 'accepted', 'needs_review', 'rejected')),
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  processed_at INTEGER
);

CREATE INDEX idx_messages_status ON messages (status);
CREATE INDEX idx_messages_outcome ON messages (outcome);
CREATE INDEX idx_messages_created ON messages (created_at DESC, id DESC);

CREATE TABLE transactions (
  id TEXT PRIMARY KEY,
  message_id TEXT NOT NULL UNIQUE REFERENCES messages (id) ON DELETE CASCADE,
  type TEXT NOT NULL
    CHECK (type IN ('expense', 'income', 'refund', 'transfer', 'fee', 'cash_withdrawal', 'unknown')),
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
  confidence REAL NOT NULL,
  validation_flags TEXT NOT NULL DEFAULT '[]',
  details TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX idx_transactions_created ON transactions (created_at DESC, id DESC);
CREATE INDEX idx_transactions_date ON transactions (transaction_date DESC);
CREATE INDEX idx_transactions_status ON transactions (status);
CREATE INDEX idx_transactions_type ON transactions (type);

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

CREATE TABLE firefly_instances (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  base_url TEXT NOT NULL,
  token_ciphertext TEXT NOT NULL,
  source_account TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 0 CHECK (is_active IN (0, 1)),
  last_connected_at INTEGER,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE UNIQUE INDEX idx_firefly_instances_active ON firefly_instances (is_active) WHERE is_active = 1;

CREATE TABLE firefly_categories (
  instance_id TEXT NOT NULL REFERENCES firefly_instances (id) ON DELETE CASCADE,
  firefly_category_id TEXT NOT NULL,
  name TEXT NOT NULL,
  slug TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (instance_id, firefly_category_id)
);

CREATE INDEX idx_firefly_categories_slug ON firefly_categories (instance_id, slug);

CREATE TABLE firefly_syncs (
  transaction_id TEXT PRIMARY KEY REFERENCES transactions (id) ON DELETE CASCADE,
  instance_id TEXT NOT NULL REFERENCES firefly_instances (id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('pending', 'synced', 'failed', 'skipped')),
  firefly_transaction_id TEXT,
  firefly_journal_id TEXT,
  fingerprint TEXT,
  payload TEXT,
  error TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  synced_at INTEGER
);

CREATE INDEX idx_firefly_syncs_status ON firefly_syncs (status);
CREATE INDEX idx_firefly_syncs_instance ON firefly_syncs (instance_id);
