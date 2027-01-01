import type { PipelineRunRecord, PipelineRunStatus, StageTrace } from '../domain/types';

interface PipelineRunRow {
  id: string;
  message_id: string;
  attempt: number;
  status: string;
  stage_trace: string;
  result: string | null;
  error: string | null;
  started_at: number;
  finished_at: number | null;
}

function parseTrace(raw: string): StageTrace[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as StageTrace[]) : [];
  } catch {
    return [];
  }
}

function parseResult(raw: string | null): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function mapRunRow(row: PipelineRunRow): PipelineRunRecord {
  return {
    id: row.id,
    messageId: row.message_id,
    attempt: row.attempt,
    status: row.status as PipelineRunStatus,
    stageTrace: parseTrace(row.stage_trace),
    result: parseResult(row.result),
    error: row.error,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
  };
}

export interface NewPipelineRun {
  id: string;
  messageId: string;
  attempt: number;
  startedAt: number;
}

/**
 * Statement that closes out orphaned `running` runs for a message (for example
 * after an evicted isolate left a claim behind) once a newer run finishes.
 */
export function prepareFailOrphanedRuns(
  db: D1Database,
  messageId: string,
  currentRunId: string,
  now: number,
): D1PreparedStatement {
  return db
    .prepare(
      `UPDATE pipeline_runs
       SET status = 'failed', error = 'interrupted: superseded by a newer run', finished_at = ?
       WHERE message_id = ? AND status = 'running' AND id != ?`,
    )
    .bind(now, messageId, currentRunId);
}

export async function insertRunningRun(db: D1Database, run: NewPipelineRun): Promise<void> {
  await db
    .prepare(
      `INSERT INTO pipeline_runs (id, message_id, attempt, status, stage_trace, result, error, started_at, finished_at)
       VALUES (?, ?, ?, 'running', '[]', NULL, NULL, ?, NULL)`,
    )
    .bind(run.id, run.messageId, run.attempt, run.startedAt)
    .run();
}

export async function findLatestRunForMessage(
  db: D1Database,
  messageId: string,
): Promise<PipelineRunRecord | null> {
  const row = await db
    .prepare('SELECT * FROM pipeline_runs WHERE message_id = ? ORDER BY attempt DESC, started_at DESC LIMIT 1')
    .bind(messageId)
    .first<PipelineRunRow>();
  return row ? mapRunRow(row) : null;
}

export async function listRunsForMessage(
  db: D1Database,
  messageId: string,
  limit = 50,
): Promise<PipelineRunRecord[]> {
  const { results } = await db
    .prepare('SELECT * FROM pipeline_runs WHERE message_id = ? ORDER BY attempt DESC, started_at DESC LIMIT ?')
    .bind(messageId, limit)
    .all<PipelineRunRow>();
  return (results ?? []).map(mapRunRow);
}
