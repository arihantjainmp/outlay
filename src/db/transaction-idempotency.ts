export interface TransactionIdempotencyRecord {
  userId: string;
  idempotencyKey: string;
  transactionId: string;
  requestHash: string;
  createdAt: number;
}

interface TransactionIdempotencyRow {
  user_id: string;
  idempotency_key: string;
  transaction_id: string;
  request_hash: string;
  created_at: number;
}

function mapRow(row: TransactionIdempotencyRow): TransactionIdempotencyRecord {
  return {
    userId: row.user_id,
    idempotencyKey: row.idempotency_key,
    transactionId: row.transaction_id,
    requestHash: row.request_hash,
    createdAt: row.created_at,
  };
}

export async function findTransactionIdempotency(
  db: D1Database,
  userId: string,
  idempotencyKey: string,
): Promise<TransactionIdempotencyRecord | null> {
  const row = await db
    .prepare('SELECT * FROM transaction_idempotency WHERE user_id = ? AND idempotency_key = ?')
    .bind(userId, idempotencyKey)
    .first<TransactionIdempotencyRow>();
  return row ? mapRow(row) : null;
}

export function prepareInsertTransactionIdempotency(
  db: D1Database,
  record: TransactionIdempotencyRecord,
): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO transaction_idempotency
        (user_id, idempotency_key, transaction_id, request_hash, created_at)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .bind(
      record.userId,
      record.idempotencyKey,
      record.transactionId,
      record.requestHash,
      record.createdAt,
    );
}
