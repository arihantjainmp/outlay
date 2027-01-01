import { categorySlug, type CategoryRecord } from '../domain/tracker';
import { mapCategoryRow } from './users';

interface CategoryRow {
  id: string;
  user_id: string;
  name: string;
  slug: string;
  is_system: number;
  source: string;
  created_at: number;
  updated_at: number;
}

export async function listCategories(db: D1Database, userId: string): Promise<CategoryRecord[]> {
  const { results } = await db
    .prepare(
      `SELECT * FROM categories WHERE user_id = ?
       ORDER BY is_system ASC, name COLLATE NOCASE ASC, slug ASC`,
    )
    .bind(userId)
    .all<CategoryRow>();
  return (results ?? []).map(mapCategoryRow);
}

export async function findCategoryById(
  db: D1Database,
  userId: string,
  id: string,
): Promise<CategoryRecord | null> {
  const row = await db
    .prepare('SELECT * FROM categories WHERE user_id = ? AND id = ?')
    .bind(userId, id)
    .first<CategoryRow>();
  return row ? mapCategoryRow(row) : null;
}

export async function findCategoryBySlug(
  db: D1Database,
  userId: string,
  slug: string,
): Promise<CategoryRecord | null> {
  const row = await db
    .prepare('SELECT * FROM categories WHERE user_id = ? AND slug = ?')
    .bind(userId, slug)
    .first<CategoryRow>();
  return row ? mapCategoryRow(row) : null;
}

export async function createCategory(
  db: D1Database,
  input: { id: string; userId: string; name: string; slug: string; now: number; source?: string },
): Promise<CategoryRecord> {
  await db
    .prepare(
      `INSERT INTO categories (id, user_id, name, slug, is_system, source, created_at, updated_at)
       VALUES (?, ?, ?, ?, 0, ?, ?, ?)`,
    )
    .bind(
      input.id,
      input.userId,
      input.name,
      input.slug,
      input.source ?? 'user',
      input.now,
      input.now,
    )
    .run();
  const row = await db.prepare('SELECT * FROM categories WHERE id = ?').bind(input.id).first<CategoryRow>();
  if (!row) throw new Error('Category was not created');
  return mapCategoryRow(row);
}

export async function renameCategory(
  db: D1Database,
  existing: CategoryRecord,
  name: string,
  slug: string,
  now: number,
): Promise<CategoryRecord | null> {
  const statements: D1PreparedStatement[] = [
    db
      .prepare('UPDATE categories SET name = ?, slug = ?, updated_at = ? WHERE id = ? AND user_id = ?')
      .bind(name, slug, now, existing.id, existing.userId),
  ];
  if (existing.slug !== slug) {
    statements.push(
      db
        .prepare('UPDATE transactions SET category = ?, updated_at = ? WHERE user_id = ? AND category = ?')
        .bind(slug, now, existing.userId, existing.slug),
      db
        .prepare('UPDATE budgets SET category_slug = ?, updated_at = ? WHERE user_id = ? AND category_slug = ?')
        .bind(slug, now, existing.userId, existing.slug),
      db
        .prepare('UPDATE recurring_transactions SET category = ?, updated_at = ? WHERE user_id = ? AND category = ?')
        .bind(slug, now, existing.userId, existing.slug),
    );
  }
  await db.batch(statements);
  return findCategoryById(db, existing.userId, existing.id);
}

export async function deleteCategory(
  db: D1Database,
  existing: CategoryRecord,
  now: number,
): Promise<number> {
  const budgetIds = await db
    .prepare('SELECT id FROM budgets WHERE user_id = ? AND category_slug = ?')
    .bind(existing.userId, existing.slug)
    .all<{ id: string }>();
  const budgetCount = budgetIds.results?.length ?? 0;
  const updateResult = await db
    .prepare(
      `UPDATE transactions SET category = NULL, updated_at = ?
       WHERE user_id = ? AND category = ?`,
    )
    .bind(now, existing.userId, existing.slug)
    .run();
  await db.batch([
    db
      .prepare('UPDATE recurring_transactions SET category = NULL, updated_at = ? WHERE user_id = ? AND category = ?')
      .bind(now, existing.userId, existing.slug),
    db
      .prepare('DELETE FROM budgets WHERE user_id = ? AND category_slug = ?')
      .bind(existing.userId, existing.slug),
    db.prepare('DELETE FROM categories WHERE id = ? AND user_id = ?').bind(existing.id, existing.userId),
  ]);
  void budgetCount;
  return updateResult.meta.changes ?? 0;
}

export function slugForCategoryName(name: string): string | null {
  return categorySlug(name);
}
