export interface FireflyCategory {
  fireflyCategoryId: string;
  name: string;
}

export interface FireflyTransactionSplit {
  type: 'withdrawal' | 'deposit' | 'transfer';
  date: string;
  amount: string;
  description: string;
  source_name?: string;
  destination_name?: string;
  category_name?: string;
  currency_code?: string;
  external_id?: string;
  internal_reference?: string;
  notes?: string;
  tags?: string[];
}

export interface FireflyCreatedTransaction {
  /** Firefly transaction group id (the `data.id` returned by the API). */
  fireflyTransactionId: string;
  fireflyJournalId: string | null;
}

export class FireflyClientError extends Error {
  readonly status: number | null;

  constructor(message: string, options: { status?: number | null; cause?: unknown } = {}) {
    super(message, { cause: options.cause });
    this.name = 'FireflyClientError';
    this.status = options.status ?? null;
  }
}

/** Validates and normalizes a Firefly base URL; returns null when invalid. */
export function normalizeFireflyBaseUrl(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.username || url.password || url.search || url.hash) return null;
  const path = url.pathname.replace(/\/+$/, '');
  return `${url.origin}${path}`;
}

export interface FireflyClientOptions {
  baseUrl: string;
  token: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

export interface FireflyClient {
  listCategories(): Promise<FireflyCategory[]>;
  createTransaction(split: FireflyTransactionSplit): Promise<FireflyCreatedTransaction>;
  updateTransaction(
    fireflyTransactionId: string,
    split: FireflyTransactionSplit,
    fireflyJournalId?: string | null,
  ): Promise<FireflyCreatedTransaction>;
  deleteTransaction(fireflyTransactionId: string): Promise<void>;
}

function errorMessageFromBody(body: unknown): string {
  if (!body || typeof body !== 'object') return '';
  const record = body as Record<string, unknown>;
  const parts: string[] = [];
  if (typeof record.message === 'string' && record.message.trim()) parts.push(record.message.trim());
  const errors = record.errors;
  if (errors && typeof errors === 'object') {
    for (const [key, value] of Object.entries(errors as Record<string, unknown>)) {
      if (Array.isArray(value)) {
        const messages = value.filter((item): item is string => typeof item === 'string');
        if (messages.length > 0) parts.push(`${key}: ${messages.join('; ')}`);
      } else if (typeof value === 'string') {
        parts.push(`${key}: ${value}`);
      }
    }
  }
  return parts.join(' — ').slice(0, 500);
}

function parseCreatedTransaction(body: unknown): FireflyCreatedTransaction {
  if (!body || typeof body !== 'object') {
    throw new FireflyClientError('Firefly III returned an unexpected transaction response');
  }
  const data = (body as Record<string, unknown>).data;
  if (!data || typeof data !== 'object') {
    throw new FireflyClientError('Firefly III transaction response did not include data');
  }
  const record = data as Record<string, unknown>;
  const id = typeof record.id === 'string' || typeof record.id === 'number' ? String(record.id) : '';
  if (!id) throw new FireflyClientError('Firefly III transaction response did not include an id');
  const attributes = record.attributes && typeof record.attributes === 'object'
    ? (record.attributes as Record<string, unknown>)
    : {};
  const splits = Array.isArray(attributes.transactions) ? attributes.transactions : [];
  const firstSplit = splits[0] && typeof splits[0] === 'object' ? (splits[0] as Record<string, unknown>) : null;
  const journalRaw = firstSplit?.transaction_journal_id;
  const journalId =
    typeof journalRaw === 'string' || typeof journalRaw === 'number' ? String(journalRaw) : null;
  return { fireflyTransactionId: id, fireflyJournalId: journalId };
}

/**
 * Minimal Firefly III API v1 client. Uses personal access tokens
 * (`Authorization: Bearer <token>`) and the `/api/v1` JSON:API endpoints.
 */
export function createFireflyClient(options: FireflyClientOptions): FireflyClient {
  const baseUrl = normalizeFireflyBaseUrl(options.baseUrl);
  if (!baseUrl) throw new FireflyClientError('Invalid Firefly III base URL');
  const token = options.token.trim();
  if (!token) throw new FireflyClientError('Firefly III token is empty');
  const fetchImpl = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? 10_000;

  async function request(method: string, path: string, body?: unknown): Promise<unknown> {
    let response: Response;
    try {
      response = await fetchImpl(`${baseUrl}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw new FireflyClientError(`Firefly III request failed: ${message}`, { cause: err });
    }

    const text = await response.text();
    let parsed: unknown = null;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = null;
      }
    }
    if (!response.ok) {
      const detail = errorMessageFromBody(parsed) || text.slice(0, 300) || response.statusText;
      throw new FireflyClientError(`Firefly III API ${response.status}: ${detail}`, { status: response.status });
    }
    return parsed;
  }

  return {
    async listCategories(): Promise<FireflyCategory[]> {
      const categories: FireflyCategory[] = [];
      const limit = 50;
      let page = 1;
      let totalPages = 1;
      do {
        const body = await request('GET', `/api/v1/categories?limit=${limit}&page=${page}`);
        if (!body || typeof body !== 'object') {
          throw new FireflyClientError('Firefly III returned an unexpected categories response');
        }
        const record = body as Record<string, unknown>;
        const data = Array.isArray(record.data) ? record.data : [];
        for (const item of data) {
          if (!item || typeof item !== 'object') continue;
          const entry = item as Record<string, unknown>;
          const attributes =
            entry.attributes && typeof entry.attributes === 'object'
              ? (entry.attributes as Record<string, unknown>)
              : {};
          const id = typeof entry.id === 'string' || typeof entry.id === 'number' ? String(entry.id) : '';
          const name = typeof attributes.name === 'string' ? attributes.name.trim() : '';
          if (id && name) categories.push({ fireflyCategoryId: id, name });
        }
        const meta = record.meta && typeof record.meta === 'object' ? (record.meta as Record<string, unknown>) : null;
        const pagination =
          meta?.pagination && typeof meta.pagination === 'object'
            ? (meta.pagination as Record<string, unknown>)
            : null;
        const reportedTotalPages = Number(pagination?.total_pages);
        if (Number.isFinite(reportedTotalPages) && reportedTotalPages > 0) {
          totalPages = Math.min(200, Math.floor(reportedTotalPages));
        } else {
          totalPages = data.length < limit ? page : Math.min(200, page + 1);
        }
        page++;
      } while (page <= totalPages);
      return categories;
    },

    async createTransaction(split: FireflyTransactionSplit): Promise<FireflyCreatedTransaction> {
      const body = await request('POST', '/api/v1/transactions', {
        error_if_duplicate_hash: false,
        apply_rules: true,
        fire_webhooks: true,
        transactions: [split],
      });
      return parseCreatedTransaction(body);
    },

    async updateTransaction(
      fireflyTransactionId: string,
      split: FireflyTransactionSplit,
      fireflyJournalId?: string | null,
    ): Promise<FireflyCreatedTransaction> {
      const body = await request('PUT', `/api/v1/transactions/${encodeURIComponent(fireflyTransactionId)}`, {
        apply_rules: true,
        fire_webhooks: true,
        transactions: [
          {
            ...(fireflyJournalId ? { transaction_journal_id: fireflyJournalId } : {}),
            ...split,
          },
        ],
      });
      if (body && typeof body === 'object') {
        try {
          return parseCreatedTransaction(body);
        } catch {
          // Some Firefly versions return an empty/minimal update response; keep the existing ids.
        }
      }
      return { fireflyTransactionId, fireflyJournalId: fireflyJournalId ?? null };
    },

    async deleteTransaction(fireflyTransactionId: string): Promise<void> {
      await request('DELETE', `/api/v1/transactions/${encodeURIComponent(fireflyTransactionId)}`);
    },
  };
}
