import { describe, expect, it } from 'vitest';
import { AiProviderError, type AiProvider } from '../src/ai/provider';
import { createWorkersAiProvider, unwrapSystemOnePayload } from '../src/ai/workers-ai';
import type { MessageRecord } from '../src/domain/types';
import { DEFAULT_STAGE_MODELS, loadPipelineConfig, type PipelineConfig } from '../src/pipeline/config';
import { PipelineFailure, runPipeline } from '../src/pipeline/run';
import type { StageContext } from '../src/pipeline/stage-runner';
import {
  classificationResponse,
  createFakeAi,
  decisionResponse,
  defaultStages,
  extractionResponse,
} from './helpers';

function makeMessage(overrides: Partial<MessageRecord> = {}): MessageRecord {
  return {
    id: 'msg-1',
    userId: 'user-1',
    sender: '+15551234567',
    body: 'Your card ending 1234 was charged $45.60 at Whole Foods on 2026-12-29.',
    receivedAt: Date.parse('2026-12-30T18:22:00Z'),
    location: null,
    locationDetails: null,
    metadata: null,
    contentHash: 'hash',
    idempotencyKey: null,
    status: 'processing',
    outcome: null,
    attempts: 1,
    lastError: null,
    createdAt: 1,
    updatedAt: 1,
    processedAt: null,
    ...overrides,
  };
}

const CONFIG: PipelineConfig = {
  models: { decision: 'model-decision', classification: 'model-classification', extraction: 'model-extraction' },
  defaultCurrency: 'USD',
  acceptThreshold: 0.8,
  stageRetries: 1,
};

function makeStageContext(ai: AiProvider, retries = CONFIG.stageRetries): StageContext {
  let clock = 1_000;
  return {
    ai,
    retries,
    sleep: async () => {},
    now: () => (clock += 10),
  };
}

describe('runPipeline', () => {
  it('runs stages in order with per-stage models and returns a validated result', async () => {
    const ai = createFakeAi(defaultStages());
    const result = await runPipeline(makeMessage(), makeStageContext(ai), CONFIG);

    expect(result.outcome).toBe('accepted');
    expect(result.trace.map((trace) => [trace.stage, trace.model, trace.status])).toEqual([
      ['decision', 'model-decision', 'ok'],
      ['classification', 'model-classification', 'ok'],
      ['extraction', 'model-extraction', 'ok'],
    ]);
    expect(ai.calls.map((call) => [call.stage, call.model])).toEqual([
      ['decision', 'model-decision'],
      ['classification', 'model-classification'],
      ['extraction', 'model-extraction'],
    ]);
    expect(ai.calls.map((call) => call.kind)).toEqual(['decide', 'decide', 'extract']);

    const decisionCall = ai.calls.find((call) => call.stage === 'decision');
    if (!decisionCall || decisionCall.kind !== 'decide') throw new Error('expected a decide call');
    expect(decisionCall).toMatchObject({
      kind: 'decide',
      state: {
        untrusted_data_notice: expect.stringContaining('untrusted'),
        sms: { sender: '+15551234567', body: expect.stringContaining('Whole Foods') },
      },
      questions: {
        is_transaction: {
          type: 'choice',
          criteria: { transaction: expect.any(String), not_transaction: expect.any(String) },
        },
      },
    });
    expect(JSON.stringify(decisionCall.questions)).toContain('untrusted');

    const classificationCall = ai.calls.find((call) => call.stage === 'classification');
    if (!classificationCall || classificationCall.kind !== 'decide') throw new Error('expected a decide call');
    expect(classificationCall).toMatchObject({
      kind: 'decide',
      state: {
        untrusted_data_notice: expect.stringContaining('untrusted'),
        sms: { sender: '+15551234567', body: expect.stringContaining('Whole Foods') },
      },
      questions: {
        transaction_type: {
          type: 'choice',
          criteria: {
            expense: expect.any(String),
            refund: expect.any(String),
            transfer: expect.any(String),
            fee: expect.any(String),
            cash_withdrawal: expect.any(String),
            unknown: expect.any(String),
          },
        },
      },
    });
    expect(JSON.stringify(classificationCall.questions)).toContain('untrusted');

    const extractionCall = ai.calls.find((call) => call.stage === 'extraction');
    expect(extractionCall?.kind).toBe('extract');
    if (!extractionCall || extractionCall.kind !== 'extract') throw new Error('expected an extract call');
    expect(extractionCall.referenceDate).toBe('2026-12-30');
    expect(extractionCall.state).toContain('Whole Foods');
    expect(extractionCall.state).toContain('untrusted');
    expect(extractionCall.fields.amount).toMatchObject({ type: 'number', decimals: 2 });
    expect(extractionCall.fields.direction).toMatchObject({ type: 'enum', enum: ['debit', 'credit'] });
    expect(result.validation?.amountMinor).toBe(4560);
  });

  it('normalizes model synonyms, percentage confidences, and typed field answers', async () => {
    const ai = createFakeAi({
      decision: {
        answers: {
          is_transaction: {
            type: 'choice',
            choice: 'TRANSACTION',
            probabilities: { transaction: 0.99, not_transaction: 0.01 },
            confidence: '90%',
          },
        },
      },
      classification: {
        answers: {
          transaction_type: {
            type: 'choice',
            choice: 'Purchase',
            probabilities: { purchase: 0.87, unknown: 0.13 },
            confidence: '87%',
          },
        },
      },
      extraction: extractionResponse({ card_last4: 1234, category: 'Food & Dining', confidence: 0.82 }),
    });
    const result = await runPipeline(makeMessage(), makeStageContext(ai), CONFIG);

    expect(result.decision.isTransaction).toBe(true);
    expect(result.decision.confidence).toBe(0.9);
    expect(result.decision.probabilities).toEqual({ transaction: 0.99, not_transaction: 0.01 });
    expect(result.classification).toEqual({
      type: 'expense',
      confidence: 0.87,
      reason: 'Clef selected "expense" (purchase=0.87, unknown=0.13)',
      probabilities: { purchase: 0.87, unknown: 0.13 },
    });
    expect(result.extraction?.confidence).toBe(0.82);
    expect(result.extraction?.cardLast4).toBe('1234');
    expect(result.validation?.category).toBe('food_dining');
    expect(result.validation?.details.decision.probabilities).toEqual({ transaction: 0.99, not_transaction: 0.01 });
    expect(result.validation?.details.classification).toEqual({
      type: 'expense',
      reason: 'Clef selected "expense" (purchase=0.87, unknown=0.13)',
      probabilities: { purchase: 0.87, unknown: 0.13 },
    });
    expect(result.validation?.details.extractionFieldConfidence?.amount).toBe(0.82);
  });

  it('falls back to option probability when Clef omits confidence', async () => {
    const ai = createFakeAi({
      decision: decisionResponse('transaction', 0.98),
      classification: {
        answers: {
          transaction_type: {
            type: 'choice',
            choice: 'expense',
            probabilities: { expense: 0.91, unknown: 0.09 },
          },
        },
      },
      extraction: extractionResponse(),
    });
    const result = await runPipeline(makeMessage(), makeStageContext(ai), CONFIG);

    expect(result.classification?.type).toBe('expense');
    expect(result.classification?.confidence).toBe(0.91);
  });

  it('derives extraction confidence from Clairic field confidences', async () => {
    const ai = createFakeAi({
      ...defaultStages(),
      extraction: extractionResponse({ confidence: 0.9, confidences: { amount: 0.5, merchant: 0.6 } }),
    });
    const result = await runPipeline(makeMessage(), makeStageContext(ai), CONFIG);

    // weights: amount 0.30, merchant 0.15, rest 0.55 at 0.9 -> 0.15 + 0.09 + 0.495 = 0.735
    expect(result.extraction?.confidence).toBe(0.735);
    expect(result.extraction?.fieldConfidence?.amount).toBe(0.5);
    expect(result.extraction?.fieldConfidence?.merchant).toBe(0.6);
    expect(result.validation?.details.extractionFieldConfidence?.amount).toBe(0.5);
    expect(result.validation?.details.extractionConfidence).toBe(0.735);
  });

  it('falls back to probability and p_null when a field confidence is missing', async () => {
    const response = extractionResponse();
    const answers = response.answers as Record<string, Record<string, unknown>>;
    delete answers.amount.confidence;
    answers.amount.p_null = 0.0001;
    delete answers.currency.confidence;
    answers.currency.value = null;
    answers.currency.p_null = 0.8;
    const ai = createFakeAi({ ...defaultStages(), extraction: response });
    const result = await runPipeline(makeMessage(), makeStageContext(ai), CONFIG);

    expect(result.extraction?.fieldConfidence?.amount).toBe(0.9999);
    expect(result.extraction?.fieldConfidence?.currency).toBe(0.8);
    expect(result.extraction?.fieldNullProbability?.currency).toBe(0.8);
  });

  it('tolerates array-wrapped classification choices', async () => {
    const ai = createFakeAi({
      ...defaultStages(),
      classification: {
        answers: { transaction_type: { type: 'choice', choice: ['expense'], confidence: 0.9 } },
      },
    });
    const result = await runPipeline(makeMessage(), makeStageContext(ai), CONFIG);

    expect(result.classification?.type).toBe('expense');
    expect(result.classification?.confidence).toBe(0.9);
    expect(result.outcome).toBe('accepted');
  });

  it('stops after the decision stage for non-transaction messages', async () => {
    const ai = createFakeAi({
      decision: decisionResponse('not_transaction', 0.96),
    });
    const result = await runPipeline(
      makeMessage({ body: 'Your account balance is USD 1200.50 as of today.' }),
      makeStageContext(ai),
      CONFIG,
    );

    expect(result.outcome).toBe('not_transaction');
    expect(result.decision.isTransaction).toBe(false);
    expect(result.decision.confidence).toBe(0.96);
    expect(result.classification).toBeNull();
    expect(result.extraction).toBeNull();
    expect(result.validation).toBeNull();
    expect(result.trace).toHaveLength(1);
    expect(ai.calls).toHaveLength(1);
  });

  it('resolves OTP messages with the deterministic guard without calling any model', async () => {
    // No scripted responders: any model call would throw.
    const ai = createFakeAi({});
    const result = await runPipeline(
      makeMessage({ body: 'Your OTP is 482913. Do not share it with anyone.' }),
      makeStageContext(ai),
      CONFIG,
    );

    expect(result.outcome).toBe('not_transaction');
    expect(result.decision).toEqual({
      isTransaction: false,
      confidence: 1,
      reason: expect.stringContaining('Deterministic OTP guard matched'),
      guard: 'otp',
    });
    expect(result.classification).toBeNull();
    expect(result.extraction).toBeNull();
    expect(result.validation).toBeNull();
    expect(ai.calls).toHaveLength(0);
    expect(result.trace).toEqual([
      { stage: 'decision', model: 'deterministic-otp-guard', status: 'skipped', attempts: 0, durationMs: 0 },
    ]);
  });

  it('still sends transaction messages that mention OTP warnings to the models', async () => {
    const ai = createFakeAi(defaultStages());
    const result = await runPipeline(
      makeMessage({
        body: 'Your card ending 1234 was charged $45.60 at Whole Foods on 2026-12-29. Never share your OTP with anyone.',
      }),
      makeStageContext(ai),
      CONFIG,
    );

    expect(result.outcome).toBe('accepted');
    expect(ai.calls).toHaveLength(3);
  });

  it('retries invalid model output within a stage', async () => {
    const valid = defaultStages().decision;
    let decisionCalls = 0;
    const ai = createFakeAi(defaultStages());
    ai.set('decision', () => {
      decisionCalls++;
      return decisionCalls === 1
        ? { answers: { is_transaction: { type: 'choice', choice: 'maybe', confidence: 0.9 } } }
        : valid;
    });
    const result = await runPipeline(makeMessage(), makeStageContext(ai), CONFIG);

    expect(result.outcome).toBe('accepted');
    expect(result.trace[0].attempts).toBe(2);
    expect(decisionCalls).toBe(2);
  });

  it('retries invalid classification output within the classification stage', async () => {
    let classificationCalls = 0;
    const ai = createFakeAi(defaultStages());
    ai.set('classification', () => {
      classificationCalls++;
      return classificationCalls === 1
        ? { answers: { transaction_type: { type: 'choice', choice: null, confidence: 0.9 } } }
        : classificationResponse('expense', 0.95);
    });
    const result = await runPipeline(makeMessage(), makeStageContext(ai), CONFIG);

    expect(result.outcome).toBe('accepted');
    expect(result.trace[1].attempts).toBe(2);
    expect(classificationCalls).toBe(2);
  });

  it('retries truncated extraction output within the extraction stage', async () => {
    const stages = defaultStages();
    let extractionCalls = 0;
    const ai = createFakeAi(stages);
    ai.set('extraction', () => {
      extractionCalls++;
      return extractionCalls === 1 ? { ...stages.extraction, truncated: true } : stages.extraction;
    });
    const result = await runPipeline(makeMessage(), makeStageContext(ai), CONFIG);

    expect(result.outcome).toBe('accepted');
    expect(result.trace[2].attempts).toBe(2);
    expect(extractionCalls).toBe(2);
  });

  it('retries provider errors and records attempts', async () => {
    const valid = defaultStages().extraction;
    let extractionCalls = 0;
    const ai = createFakeAi(defaultStages());
    ai.set('extraction', () => {
      extractionCalls++;
      if (extractionCalls === 1) throw new AiProviderError('transient model failure');
      return valid;
    });
    const result = await runPipeline(makeMessage(), makeStageContext(ai), CONFIG);

    expect(result.outcome).toBe('accepted');
    expect(result.trace[2].attempts).toBe(2);
    expect(result.trace[2].status).toBe('ok');
  });

  it('does not retry non-retryable provider errors', async () => {
    const ai = createFakeAi(defaultStages());
    ai.set('decision', () => {
      throw new AiProviderError('model not found', { retryable: false });
    });
    let failure: PipelineFailure | null = null;
    try {
      await runPipeline(makeMessage(), makeStageContext(ai), CONFIG);
    } catch (err) {
      failure = err as PipelineFailure;
    }
    expect(failure).toBeInstanceOf(PipelineFailure);
    expect(ai.calls).toHaveLength(1);
    expect(failure?.trace).toHaveLength(1);
    expect(failure?.trace[0]).toMatchObject({ stage: 'decision', status: 'error', attempts: 1 });
    expect(failure?.message).toContain('model not found');
  });

  it('throws PipelineFailure with all stage traces when retries are exhausted', async () => {
    const ai = createFakeAi(defaultStages());
    ai.set('extraction', () => {
      throw new AiProviderError('model unavailable');
    });
    let failure: PipelineFailure | null = null;
    try {
      await runPipeline(makeMessage(), makeStageContext(ai), CONFIG);
    } catch (err) {
      failure = err as PipelineFailure;
    }
    expect(failure).toBeInstanceOf(PipelineFailure);
    expect(failure?.trace.map((trace) => [trace.stage, trace.status, trace.attempts])).toEqual([
      ['decision', 'ok', 1],
      ['classification', 'ok', 1],
      ['extraction', 'error', 2],
    ]);
    expect(failure?.message).toContain('extraction stage failed after 2 attempt(s)');
    expect(ai.calls.filter((call) => call.stage === 'extraction')).toHaveLength(2);
  });
});

describe('pipeline config', () => {
  it('uses System One defaults and allows independent per-stage model overrides', () => {
    const defaults = loadPipelineConfig({});
    expect(defaults.models).toEqual(DEFAULT_STAGE_MODELS);
    expect(defaults.models).toEqual({
      decision: '@cf/cloudflare/clef-2',
      classification: '@cf/cloudflare/clef-2',
      extraction: '@cf/cloudflare/clairic',
    });
    expect(defaults.defaultCurrency).toBe('USD');
    expect(defaults.acceptThreshold).toBe(0.8);
    expect(defaults.stageRetries).toBe(1);

    const overridden = loadPipelineConfig({
      AI_MODEL_DECISION: 'custom-decision',
      AI_MODEL_CLASSIFICATION: 'custom-classification',
      AI_MODEL_EXTRACTION: 'custom-extraction',
      DEFAULT_CURRENCY: 'inr',
      ACCEPT_CONFIDENCE: '5',
      AI_STAGE_RETRIES: '99',
    });
    expect(overridden.models).toEqual({
      decision: 'custom-decision',
      classification: 'custom-classification',
      extraction: 'custom-extraction',
    });
    expect(overridden.defaultCurrency).toBe('INR');
    expect(overridden.acceptThreshold).toBe(1);
    expect(overridden.stageRetries).toBe(5);
  });
});

describe('Workers AI provider', () => {
  it('runs System One decision, classification, and extraction models with typed inputs', async () => {
    const seen: Array<{ model: string; inputs: Record<string, unknown> }> = [];
    const provider = createWorkersAiProvider({
      async run(model, inputs) {
        seen.push({ model, inputs });
        if (model === '@cf/cloudflare/clef-2') {
          return {
            model: 'clef-2',
            answers: {
              is_transaction: {
                type: 'choice',
                choice: 'transaction',
                probabilities: { transaction: 0.99, not_transaction: 0.01 },
                confidence: 0.98,
              },
            },
            usage: { input_tokens: 100, output_tokens: 0 },
          };
        }
        return {
          model: 'clairic-27b',
          answers: {
            amount: { type: 'number', value: 45.6, valid: true, complete: true, confidence: 0.99, p_null: 0.0001 },
          },
          truncated: false,
          usage: {},
        };
      },
    });

    const questions = { is_transaction: { type: 'choice', instructions: 'x', criteria: {} } };
    const fields = { amount: { type: 'number', decimals: 2 } };
    const decision = await provider.decide({
      stage: 'decision',
      model: '@cf/cloudflare/clef-2',
      state: { sms: { body: 'x' } },
      questions,
    });
    expect(decision).toMatchObject({ answers: { is_transaction: { choice: 'transaction' } } });
    expect(seen[0]).toEqual({
      model: '@cf/cloudflare/clef-2',
      inputs: { state: { sms: { body: 'x' } }, questions },
    });

    const classification = await provider.decide({
      stage: 'classification',
      model: '@cf/cloudflare/clef-2',
      state: { sms: { body: 'x' } },
      questions,
    });
    expect(classification).toMatchObject({ answers: { is_transaction: { choice: 'transaction' } } });
    expect(seen[1]).toEqual({
      model: '@cf/cloudflare/clef-2',
      inputs: { state: { sms: { body: 'x' } }, questions },
    });

    const extraction = await provider.extract({
      stage: 'extraction',
      model: '@cf/cloudflare/clairic',
      state: 'SMS text',
      referenceDate: '2026-12-30',
      fields,
    });
    expect(extraction).toMatchObject({ answers: { amount: { value: 45.6 } } });
    expect(seen[2]).toEqual({
      model: '@cf/cloudflare/clairic',
      inputs: { state: 'SMS text', fields, reference_date: '2026-12-30' },
    });
  });

  it('wraps binding failures in a retryable provider error', async () => {
    const provider = createWorkersAiProvider({
      async run() {
        throw new Error('upstream timeout');
      },
    });
    await expect(
      provider.decide({ stage: 'decision', model: 'm', state: 'x', questions: {} }),
    ).rejects.toMatchObject({ name: 'AiProviderError', retryable: true });
    await expect(
      provider.extract({ stage: 'extraction', model: 'm', state: 'x', fields: {} }),
    ).rejects.toMatchObject({ name: 'AiProviderError', retryable: true });
  });

  it('does not retry deprecated, missing, or invalid-request model errors', async () => {
    const deprecated = createWorkersAiProvider({
      async run() {
        throw new Error('5028: @cf/meta/old-model was deprecated on 2026-05-30');
      },
    });
    await expect(
      deprecated.decide({ stage: 'decision', model: 'old-model', state: 'x', questions: {} }),
    ).rejects.toMatchObject({ name: 'AiProviderError', retryable: false });

    const invalidRequest = createWorkersAiProvider({
      async run() {
        throw new Error("AiError: field direction: unknown options ['values']");
      },
    });
    await expect(
      invalidRequest.extract({ stage: 'extraction', model: 'm', state: 'x', fields: {} }),
    ).rejects.toMatchObject({ name: 'AiProviderError', retryable: false });
  });

  it('unwraps System One envelopes', () => {
    const inner = { model: 'clef-2', answers: { is_transaction: { choice: 'transaction' } } };
    expect(unwrapSystemOnePayload(inner, 'test')).toBe(inner);
    expect(unwrapSystemOnePayload({ result: inner }, 'test')).toBe(inner);
    expect(unwrapSystemOnePayload({ response: inner }, 'test')).toBe(inner);
    expect(() => unwrapSystemOnePayload('not an object', 'test')).toThrow(AiProviderError);
  });
});
