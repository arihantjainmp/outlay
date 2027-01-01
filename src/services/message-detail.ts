import { findLatestRunForMessage } from '../db/pipeline-runs';
import { findMessageById } from '../db/messages';
import { findTransactionByMessageId } from '../db/transactions';
import { serializeMessage, serializeRun, serializeTransaction } from '../http/serializers';

/** Message with its current transaction projection and latest pipeline run. */
export async function getMessageDetail(db: D1Database, messageId: string, userId?: string) {
  const message = await findMessageById(db, messageId, userId);
  if (!message) return null;
  const [transaction, latestRun] = await Promise.all([
    findTransactionByMessageId(db, messageId),
    findLatestRunForMessage(db, messageId),
  ]);
  return {
    ...serializeMessage(message),
    transaction: transaction ? serializeTransaction(transaction) : null,
    latestRun: latestRun ? serializeRun(latestRun) : null,
  };
}
