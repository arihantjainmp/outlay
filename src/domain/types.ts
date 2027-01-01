export const TRANSACTION_TYPES = [
  'expense',
  'income',
  'refund',
  'transfer',
  'fee',
  'cash_withdrawal',
  'unknown',
] as const;

export type TransactionType = (typeof TRANSACTION_TYPES)[number];

export const MESSAGE_STATUSES = ['pending', 'processing', 'completed', 'failed'] as const;
export type MessageStatus = (typeof MESSAGE_STATUSES)[number];

export const MESSAGE_OUTCOMES = ['not_transaction', 'accepted', 'needs_review', 'rejected'] as const;
export type MessageOutcome = (typeof MESSAGE_OUTCOMES)[number];

export const TRANSACTION_STATUSES = ['accepted', 'needs_review', 'rejected'] as const;
export type ValidationStatus = (typeof TRANSACTION_STATUSES)[number];

export type Direction = 'debit' | 'credit';

export const STAGE_NAMES = ['decision', 'classification', 'extraction'] as const;
export type StageName = (typeof STAGE_NAMES)[number];

export interface MessageRecord {
  id: string;
  sender: string;
  body: string;
  /** Epoch milliseconds. */
  receivedAt: number;
  location: string | null;
  metadata: Record<string, unknown> | null;
  contentHash: string;
  idempotencyKey: string | null;
  status: MessageStatus;
  outcome: MessageOutcome | null;
  attempts: number;
  lastError: string | null;
  createdAt: number;
  updatedAt: number;
  processedAt: number | null;
}

export interface TransactionRecord {
  id: string;
  messageId: string;
  type: TransactionType;
  status: ValidationStatus;
  /** Signed minor units (cents for USD). Null only for rejected extractions without a parseable amount. */
  amountMinor: number | null;
  currency: string;
  merchant: string | null;
  /** Epoch milliseconds. Date-only values are normalized to UTC midnight. */
  transactionDate: number;
  account: string | null;
  cardLast4: string | null;
  direction: Direction | null;
  category: string | null;
  reference: string | null;
  balanceMinor: number | null;
  /** Overall confidence in [0, 1]. */
  confidence: number;
  validationFlags: string[];
  details: Record<string, unknown>;
  createdAt: number;
  updatedAt: number;
}

export type PipelineRunStatus = 'running' | 'completed' | 'failed';

export interface StageTrace {
  stage: StageName;
  model: string;
  status: 'ok' | 'error' | 'skipped';
  attempts: number;
  durationMs: number;
  error?: string;
}

export interface PipelineRunRecord {
  id: string;
  messageId: string;
  attempt: number;
  status: PipelineRunStatus;
  stageTrace: StageTrace[];
  result: Record<string, unknown> | null;
  error: string | null;
  startedAt: number;
  finishedAt: number | null;
}

/** Output of the decision model, after schema/confidence normalization. */
export interface DecisionResult {
  isTransaction: boolean;
  confidence: number;
  reason: string;
  /** Option probabilities returned by a System One decision model, when present. */
  probabilities?: Record<string, number>;
  /** Set when a deterministic guard resolved the decision without calling a model. */
  guard?: 'otp';
}

/** Output of the classification model, after type alias normalization. */
export interface ClassificationResult {
  type: TransactionType;
  confidence: number;
  reason: string;
  /** Option probabilities returned by a System One decision model, when present. */
  probabilities?: Record<string, number>;
  /**
   * Selected Firefly III category slug when synced categories were available
   * for classification; null means the model chose "uncategorized".
   */
  category?: string | null;
  /** Display name of the selected Firefly III category, when present. */
  categoryName?: string | null;
  categoryConfidence?: number;
  categoryProbabilities?: Record<string, number>;
}

/** Normalized output of the extraction model, before deterministic validation. */
export interface RawExtraction {
  amount: number | string | null;
  currency: string | null;
  merchant: string | null;
  transactionDate: string | number | null;
  account: string | null;
  cardLast4: string | null;
  direction: Direction | null;
  category: string | null;
  reference: string | null;
  balance: number | string | null;
  notes: string | null;
  confidence: number;
  /** Per-field confidence from a typed extraction model, when present. */
  fieldConfidence?: Record<string, number>;
  /** Per-field null probability from a typed extraction model, when present. */
  fieldNullProbability?: Record<string, number>;
}
