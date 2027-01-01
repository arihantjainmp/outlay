import type { Context } from 'hono';
import type { z } from 'zod';
import { ApiError } from './errors';

const MAX_BODY_BYTES = 64 * 1024;

export interface IssueLike {
  path: readonly PropertyKey[];
  message: string;
}

export function formatIssues(issues: readonly IssueLike[]): Array<{ path: string; message: string }> {
  return issues.map((issue) => ({ path: issue.path.map(String).join('.'), message: issue.message }));
}

export function validateInput<T>(
  schema: z.ZodType<T>,
  value: unknown,
  message = 'Request validation failed',
): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new ApiError(400, 'validation_error', message, formatIssues(parsed.error.issues));
  }
  return parsed.data;
}

/** Reads a JSON request body with size and syntax checks. */
export async function readJsonBody(c: Context): Promise<unknown> {
  const contentLength = Number(c.req.header('content-length') ?? '0');
  if (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) {
    throw new ApiError(413, 'payload_too_large', `Request body must be at most ${MAX_BODY_BYTES} bytes`);
  }
  let text: string;
  try {
    text = await c.req.text();
  } catch {
    throw new ApiError(400, 'invalid_json', 'Request body could not be read');
  }
  if (new TextEncoder().encode(text).length > MAX_BODY_BYTES) {
    throw new ApiError(413, 'payload_too_large', `Request body must be at most ${MAX_BODY_BYTES} bytes`);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new ApiError(400, 'invalid_json', 'Request body must be valid JSON');
  }
}

/** Parses query parameters, ignoring empty values, against a zod schema. */
export function parseQuery<T>(c: Context, schema: z.ZodType<T>): T {
  const cleaned: Record<string, string> = {};
  for (const [key, value] of Object.entries(c.req.query())) {
    if (value !== undefined && value !== '') cleaned[key] = value;
  }
  return validateInput(schema, cleaned, 'Query parameter validation failed');
}
