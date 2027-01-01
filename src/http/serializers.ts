import type { FireflyInstanceRecord, FireflyCategoryRecord, FireflySyncRecord } from '../domain/firefly';
import { formatMinor } from '../domain/money';
import type { MessageRecord, PipelineRunRecord, TransactionRecord } from '../domain/types';

function iso(ms: number): string;
function iso(ms: number | null): string | null;
function iso(ms: number | null): string | null {
  return ms === null ? null : new Date(ms).toISOString();
}

export function serializeMessage(message: MessageRecord) {
  return {
    id: message.id,
    sender: message.sender,
    body: message.body,
    receivedAt: iso(message.receivedAt),
    location: message.location,
    metadata: message.metadata,
    status: message.status,
    outcome: message.outcome,
    attempts: message.attempts,
    lastError: message.lastError,
    createdAt: iso(message.createdAt),
    updatedAt: iso(message.updatedAt),
    processedAt: iso(message.processedAt),
  };
}

export function serializeTransaction(transaction: TransactionRecord) {
  return {
    id: transaction.id,
    messageId: transaction.messageId,
    type: transaction.type,
    status: transaction.status,
    amountMinor: transaction.amountMinor,
    currency: transaction.currency,
    amount: transaction.amountMinor === null ? null : formatMinor(transaction.amountMinor, transaction.currency),
    merchant: transaction.merchant,
    transactionDate: iso(transaction.transactionDate),
    account: transaction.account,
    cardLast4: transaction.cardLast4,
    direction: transaction.direction,
    category: transaction.category,
    reference: transaction.reference,
    balanceMinor: transaction.balanceMinor,
    balance:
      transaction.balanceMinor === null ? null : formatMinor(transaction.balanceMinor, transaction.currency),
    confidence: transaction.confidence,
    validationFlags: transaction.validationFlags,
    details: transaction.details,
    createdAt: iso(transaction.createdAt),
    updatedAt: iso(transaction.updatedAt),
  };
}

export function serializeFireflyInstance(instance: FireflyInstanceRecord, categoryCount?: number) {
  return {
    id: instance.id,
    name: instance.name,
    baseUrl: instance.baseUrl,
    sourceAccount: instance.sourceAccount,
    isActive: instance.isActive,
    hasToken: true,
    lastConnectedAt: iso(instance.lastConnectedAt),
    lastError: instance.lastError,
    ...(categoryCount === undefined ? {} : { categoryCount }),
    createdAt: iso(instance.createdAt),
    updatedAt: iso(instance.updatedAt),
  };
}

export function serializeFireflyCategory(category: FireflyCategoryRecord) {
  return {
    id: category.fireflyCategoryId,
    name: category.name,
    slug: category.slug,
    updatedAt: iso(category.updatedAt),
  };
}

export function serializeFireflySync(sync: FireflySyncRecord) {
  return {
    transactionId: sync.transactionId,
    instanceId: sync.instanceId,
    status: sync.status,
    fireflyTransactionId: sync.fireflyTransactionId,
    fireflyJournalId: sync.fireflyJournalId,
    payload: sync.payload,
    error: sync.error,
    attempts: sync.attempts,
    syncedAt: iso(sync.syncedAt),
    createdAt: iso(sync.createdAt),
    updatedAt: iso(sync.updatedAt),
  };
}

export function serializeRun(run: PipelineRunRecord) {
  return {
    id: run.id,
    messageId: run.messageId,
    attempt: run.attempt,
    status: run.status,
    stageTrace: run.stageTrace,
    result: run.result,
    error: run.error,
    startedAt: iso(run.startedAt),
    finishedAt: iso(run.finishedAt),
  };
}
