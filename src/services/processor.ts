import type { AiProvider } from '../ai/provider';
import { findActiveFireflyInstance, listFireflyCategories } from '../db/firefly';
import { insertRunningRun, prepareFailOrphanedRuns } from '../db/pipeline-runs';
import { claimPendingMessage, findMessageById } from '../db/messages';
import { prepareUpsertTransaction } from '../db/transactions';
import type { MessageRecord, TransactionRecord } from '../domain/types';
import type { PipelineConfig } from '../pipeline/config';
import { PipelineFailure, runPipeline, type PipelineResult } from '../pipeline/run';
import type { StageContext } from '../pipeline/stage-runner';
import { syncTransactionForMessage } from './firefly-sync';

export interface ProcessorConfigEnv {
  DB: D1Database;
  TOKEN_ENCRYPTION_KEY?: string;
}

export interface ProcessorDeps {
  ai: AiProvider;
  config: PipelineConfig;
  now: () => number;
  generateId: () => string;
  sleep: (ms: number) => Promise<void>;
  fetch?: typeof fetch;
}

function resultPayload(result: PipelineResult): Record<string, unknown> {
  return {
    outcome: result.outcome,
    decision: result.decision,
    classification: result.classification,
    extraction: result.extraction,
    validation: result.validation,
  };
}

/**
 * Claims a pending message and runs the pipeline. Safe to call concurrently:
 * only the caller that wins the pending -> processing transition executes.
 */
export async function processMessage(
  env: ProcessorConfigEnv,
  messageId: string,
  deps: ProcessorDeps,
): Promise<void> {
  const claimed = await claimPendingMessage(env.DB, messageId, deps.now());
  if (!claimed) return;
  await runClaimedMessage(env, messageId, deps);
}

/**
 * Runs the pipeline for a message already atomically claimed (status
 * `processing`, attempts incremented). Persists a pipeline run, updates the
 * transaction projection and message status, and never throws on pipeline
 * failures: those are recorded as `failed` with `last_error` for reprocessing.
 */
export async function runClaimedMessage(
  env: ProcessorConfigEnv,
  messageId: string,
  deps: ProcessorDeps,
): Promise<void> {
  const db = env.DB;
  const message = await findMessageById(db, messageId);
  if (!message) return;

  const startedAt = deps.now();
  const runId = deps.generateId();
  await insertRunningRun(db, { id: runId, messageId, attempt: message.attempts, startedAt });

  try {
    const stageCtx: StageContext = {
      ai: deps.ai,
      retries: deps.config.stageRetries,
      sleep: deps.sleep,
      now: deps.now,
    };
    // Synced Firefly III categories drive the classification category choice.
    const activeFirefly = await findActiveFireflyInstance(db);
    const categories = activeFirefly ? await listFireflyCategories(db, activeFirefly.id) : [];
    const result = await runPipeline(message, stageCtx, deps.config, { categories });
    await persistSuccess(env, message, runId, result, deps);
    console.log(
      JSON.stringify({
        event: 'message.processed',
        messageId,
        runId,
        attempt: message.attempts,
        outcome: result.outcome,
        durationMs: deps.now() - startedAt,
      }),
    );
    if (result.outcome !== 'not_transaction') {
      try {
        await syncTransactionForMessage(env, messageId, {
          fetch: deps.fetch,
          now: deps.now,
        });
      } catch (err) {
        console.error(
          JSON.stringify({
            event: 'firefly.sync_error',
            messageId,
            error: err instanceof Error ? err.message : String(err),
          }),
        );
      }
    }
  } catch (err) {
    const trace = err instanceof PipelineFailure ? err.trace : [];
    const errorText = err instanceof Error ? err.message : String(err);
    const finishedAt = deps.now();
    await db.batch([
      db
        .prepare(`UPDATE messages SET status = 'failed', last_error = ?, updated_at = ? WHERE id = ?`)
        .bind(errorText.slice(0, 1000), finishedAt, messageId),
      db
        .prepare(
          `UPDATE pipeline_runs SET status = 'failed', stage_trace = ?, error = ?, finished_at = ? WHERE id = ?`,
        )
        .bind(JSON.stringify(trace), errorText.slice(0, 2000), finishedAt, runId),
      prepareFailOrphanedRuns(db, messageId, runId, finishedAt),
    ]);
    console.error(
      JSON.stringify({
        event: 'message.failed',
        messageId,
        runId,
        attempt: message.attempts,
        error: errorText,
        durationMs: finishedAt - startedAt,
      }),
    );
  }
}

async function persistSuccess(
  env: ProcessorConfigEnv,
  message: MessageRecord,
  runId: string,
  result: PipelineResult,
  deps: ProcessorDeps,
): Promise<void> {
  const db = env.DB;
  const now = deps.now();
  const statements: D1PreparedStatement[] = [];

  if (result.outcome === 'not_transaction' || result.validation === null) {
    // Reprocessing can flip a previous transaction to not-a-transaction.
    statements.push(db.prepare('DELETE FROM transactions WHERE message_id = ?').bind(message.id));
  } else {
    const validation = result.validation;
    const transaction: TransactionRecord = {
      id: deps.generateId(),
      messageId: message.id,
      type: result.classification?.type ?? 'unknown',
      status: validation.status,
      amountMinor: validation.amountMinor,
      currency: validation.currency,
      merchant: validation.merchant,
      transactionDate: validation.transactionDate,
      account: validation.account,
      cardLast4: validation.cardLast4,
      direction: validation.direction,
      category: validation.category,
      reference: validation.reference,
      balanceMinor: validation.balanceMinor,
      confidence: validation.confidence,
      validationFlags: validation.flags,
      details: validation.details as unknown as Record<string, unknown>,
      createdAt: now,
      updatedAt: now,
    };
    statements.push(prepareUpsertTransaction(db, transaction));
  }

  statements.push(
    db
      .prepare(
        `UPDATE messages SET status = 'completed', outcome = ?, last_error = NULL, processed_at = ?, updated_at = ? WHERE id = ?`,
      )
      .bind(result.outcome, now, now, message.id),
    db
      .prepare(
        `UPDATE pipeline_runs SET status = 'completed', stage_trace = ?, result = ?, error = NULL, finished_at = ? WHERE id = ?`,
      )
      .bind(JSON.stringify(result.trace), JSON.stringify(resultPayload(result)), now, runId),
    prepareFailOrphanedRuns(db, message.id, runId, now),
  );

  // D1 batch executes as one transaction: transaction row, message status, and
  // run record commit together.
  await db.batch(statements);
}
