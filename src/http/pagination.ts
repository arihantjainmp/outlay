import { z } from 'zod';
import { ApiError } from './errors';

export interface Cursor {
  createdAt: number;
  id: string;
}

export const paginationQueryFields = {
  limit: z.coerce.number().int().min(1).max(100).optional(),
  page: z.coerce.number().int().min(1).optional(),
};

export interface PagePagination {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
  hasNext: boolean;
  hasPrevious: boolean;
}

export function buildPagePagination(page: number, limit: number, total: number): PagePagination {
  const totalPages = Math.ceil(total / limit);
  return {
    page,
    limit,
    total,
    totalPages,
    hasNext: page < totalPages,
    hasPrevious: page > 1,
  };
}

export function paginateArray<T>(
  items: T[],
  page = 1,
  limit = 100,
): { items: T[]; pagination: PagePagination } {
  const offset = (page - 1) * limit;
  return {
    items: items.slice(offset, offset + limit),
    pagination: buildPagePagination(page, limit, items.length),
  };
}

/** Opaque keyset cursor for (created_at DESC, id DESC) ordering. */
export function encodeCursor(cursor: Cursor): string {
  return btoa(`${cursor.createdAt}:${cursor.id}`);
}

export function decodeCursor(raw: string | undefined): Cursor | undefined {
  if (raw === undefined) return undefined;
  let decoded: string;
  try {
    decoded = atob(raw);
  } catch {
    throw new ApiError(400, 'invalid_cursor', 'cursor is not a valid pagination cursor');
  }
  const separator = decoded.indexOf(':');
  if (separator <= 0) {
    throw new ApiError(400, 'invalid_cursor', 'cursor is not a valid pagination cursor');
  }
  const createdAt = Number(decoded.slice(0, separator));
  const id = decoded.slice(separator + 1);
  if (!Number.isFinite(createdAt) || !id) {
    throw new ApiError(400, 'invalid_cursor', 'cursor is not a valid pagination cursor');
  }
  return { createdAt: Math.trunc(createdAt), id };
}
