export const FIREFLY_SYNC_STATUSES = ['pending', 'synced', 'failed', 'skipped'] as const;
export type FireflySyncStatus = (typeof FIREFLY_SYNC_STATUSES)[number];

/** Stored Firefly instance; token ciphertext is not part of the API projection. */
export interface FireflyInstanceRecord {
  id: string;
  name: string;
  baseUrl: string;
  tokenCiphertext: string;
  sourceAccount: string;
  isActive: boolean;
  lastConnectedAt: number | null;
  lastError: string | null;
  createdAt: number;
  updatedAt: number;
}

/** A category fetched from Firefly and cached locally for classification. */
export interface FireflyCategoryRecord {
  instanceId: string;
  fireflyCategoryId: string;
  name: string;
  /** Stable snake_case slug used as the transaction `category` value. */
  slug: string;
  createdAt: number;
  updatedAt: number;
}

/** One outgoing Firefly transaction sync per local transaction. */
export interface FireflySyncRecord {
  transactionId: string;
  instanceId: string;
  status: FireflySyncStatus;
  fireflyTransactionId: string | null;
  fireflyJournalId: string | null;
  fingerprint: string | null;
  /** Last successfully posted Firefly transaction split (stored for management/editing). */
  payload: Record<string, unknown> | null;
  error: string | null;
  attempts: number;
  createdAt: number;
  updatedAt: number;
  syncedAt: number | null;
}

/** Normalizes a category name into the same slug shape used by validation. */
export function categorySlug(value: string): string | null {
  const slug = value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return slug ? slug.slice(0, 60) : null;
}

/** Builds unique category slugs for one instance, falling back to the Firefly id. */
export function buildCategorySlugs(
  categories: Array<{ fireflyCategoryId: string; name: string }>,
): Array<{ fireflyCategoryId: string; name: string; slug: string }> {
  const used = new Set<string>();
  return categories.map((category) => {
    const base = categorySlug(category.name) ?? `category_${category.fireflyCategoryId}`;
    let slug = base;
    if (used.has(slug)) {
      slug = `${base}_${category.fireflyCategoryId}`.slice(0, 60);
      let counter = 2;
      while (used.has(slug)) {
        slug = `${base}_${category.fireflyCategoryId}_${counter}`.slice(0, 60);
        counter++;
      }
    }
    used.add(slug);
    return { ...category, slug };
  });
}
