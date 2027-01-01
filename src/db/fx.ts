import type { FxRateRecord } from '../domain/tracker';

interface FxRow {
  id: string;
  user_id: string;
  base_currency: string;
  quote_currency: string;
  rate: number;
  effective_date: number;
  created_at: number;
  updated_at: number;
}

function mapFxRow(row: FxRow): FxRateRecord {
  return {
    id: row.id,
    userId: row.user_id,
    baseCurrency: row.base_currency,
    quoteCurrency: row.quote_currency,
    rate: row.rate,
    effectiveDate: row.effective_date,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function listFxRates(
  db: D1Database,
  userId: string,
  baseCurrency: string,
): Promise<FxRateRecord[]> {
  const { results } = await db
    .prepare(
      `SELECT * FROM fx_rates
       WHERE user_id = ? AND base_currency = ?
       ORDER BY quote_currency ASC, effective_date DESC`,
    )
    .bind(userId, baseCurrency)
    .all<FxRow>();
  return (results ?? []).map(mapFxRow);
}

export async function findFxRateById(
  db: D1Database,
  userId: string,
  id: string,
): Promise<FxRateRecord | null> {
  const row = await db
    .prepare('SELECT * FROM fx_rates WHERE user_id = ? AND id = ?')
    .bind(userId, id)
    .first<FxRow>();
  return row ? mapFxRow(row) : null;
}

export async function upsertFxRate(
  db: D1Database,
  input: {
    id: string;
    userId: string;
    baseCurrency: string;
    quoteCurrency: string;
    rate: number;
    effectiveDate: number;
    now: number;
  },
): Promise<FxRateRecord> {
  await db
    .prepare(
      `INSERT INTO fx_rates
        (id, user_id, base_currency, quote_currency, rate, effective_date, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (user_id, base_currency, quote_currency, effective_date) DO UPDATE SET
         rate = excluded.rate,
         updated_at = excluded.updated_at`,
    )
    .bind(
      input.id,
      input.userId,
      input.baseCurrency,
      input.quoteCurrency,
      input.rate,
      input.effectiveDate,
      input.now,
      input.now,
    )
    .run();
  const row = await db
    .prepare(
      `SELECT * FROM fx_rates
       WHERE user_id = ? AND base_currency = ? AND quote_currency = ? AND effective_date = ?`,
    )
    .bind(input.userId, input.baseCurrency, input.quoteCurrency, input.effectiveDate)
    .first<FxRow>();
  if (!row) throw new Error('FX rate was not saved');
  return mapFxRow(row);
}

export async function deleteFxRate(db: D1Database, userId: string, id: string): Promise<boolean> {
  const result = await db
    .prepare('DELETE FROM fx_rates WHERE id = ? AND user_id = ?')
    .bind(id, userId)
    .run();
  return result.meta.changes > 0;
}

export async function listAllFxRatesForUser(db: D1Database, userId: string): Promise<FxRateRecord[]> {
  const { results } = await db
    .prepare('SELECT * FROM fx_rates WHERE user_id = ? ORDER BY base_currency ASC, quote_currency ASC, effective_date DESC')
    .bind(userId)
    .all<FxRow>();
  return (results ?? []).map(mapFxRow);
}

/** Finds the latest rate effective on or before the given timestamp. */
export function pickFxRate(
  rates: FxRateRecord[],
  baseCurrency: string,
  quoteCurrency: string,
  atMs: number,
): number | null {
  if (quoteCurrency === baseCurrency) return 1;
  let best: FxRateRecord | null = null;
  for (const rate of rates) {
    if (rate.baseCurrency !== baseCurrency || rate.quoteCurrency !== quoteCurrency) continue;
    if (rate.effectiveDate > atMs) continue;
    if (!best || rate.effectiveDate > best.effectiveDate) best = rate;
  }
  return best?.rate ?? null;
}
