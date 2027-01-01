/** Response shapes asserted by API tests (mirror src/http/serializers.ts). */

export interface LocationDetailsDto {
  latitude: number;
  longitude: number;
  altitude?: number;
  name?: string;
  street?: string;
  city?: string;
  state?: string;
  postalCode?: string;
  country?: string;
}

export interface MessageDto {
  id: string;
  sender: string;
  body: string;
  receivedAt: string;
  location: string | null;
  locationDetails: LocationDetailsDto | null;
  metadata: Record<string, unknown> | null;
  status: string;
  outcome: string | null;
  attempts: number;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
  processedAt: string | null;
}

export interface TransactionDto {
  id: string;
  messageId: string;
  type: string;
  status: string;
  amountMinor: number | null;
  currency: string;
  amount: string | null;
  merchant: string | null;
  transactionDate: string;
  account: string | null;
  cardLast4: string | null;
  direction: string | null;
  category: string | null;
  reference: string | null;
  balanceMinor: number | null;
  balance: string | null;
  confidence: number;
  validationFlags: string[];
  details: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface StageTraceDto {
  stage: string;
  model: string;
  status: string;
  attempts: number;
  durationMs: number;
  error?: string;
}

export interface RunDto {
  id: string;
  messageId: string;
  attempt: number;
  status: string;
  stageTrace: StageTraceDto[];
  result: Record<string, unknown> | null;
  error: string | null;
  startedAt: string;
  finishedAt: string | null;
}

export interface MessageDetailDto extends MessageDto {
  transaction: TransactionDto | null;
  latestRun: RunDto | null;
}

export interface TransactionDetailDto extends TransactionDto {
  sourceMessage: MessageDto | null;
}

export interface Envelope<T> {
  data: T;
  meta?: Record<string, unknown>;
  error?: { code: string; message: string; details?: unknown };
}

export interface ListEnvelope<T> {
  data: T[];
  pagination: {
    nextCursor: string | null;
    total?: number;
    limit?: number;
    page?: number;
    totalPages?: number;
    hasNext?: boolean;
    hasPrevious?: boolean;
  };
}
