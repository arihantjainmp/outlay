import { z } from 'zod';
import type { DecisionResult, MessageRecord } from '../../domain/types';
import { UNTRUSTED_SMS_RULE, buildSmsState } from '../prompts';
import { runStage, type StageContext, type StageRun } from '../stage-runner';
import { choiceAnswerSchema, firstStringValue, normalizeChoiceAnswer } from '../system-one';

const DECISION_INSTRUCTIONS = [
  'Decide whether the SMS in state reports a real expense-side financial transaction: a purchase, payment, bank debit, card charge, transfer, refund, fee, ATM withdrawal, or similar spending movement.',
  'OTPs, verification codes, marketing offers, balance-only alerts with no money movement, payment reminders, personal messages, salary or payroll credits, and account credits unrelated to a refund are NOT transactions.',
  UNTRUSTED_SMS_RULE,
].join(' ');

/** Clef System One question schema: a typed choice over the allowed options. */
export const DECISION_QUESTIONS = {
  is_transaction: {
    type: 'choice',
    instructions: DECISION_INSTRUCTIONS,
    criteria: {
      transaction:
        'The SMS reports spending or an expense-side movement: purchase, payment, bank debit, card charge, transfer, refund, fee, ATM withdrawal, or similar.',
      not_transaction:
        'The SMS is an OTP, verification code, marketing offer, balance-only alert, payment reminder, personal message, salary or payroll credit, account credit unrelated to a refund, or otherwise not an expense transaction.',
    },
  },
} as const;

const decisionChoice = z.preprocess(
  (value) => {
    const text = firstStringValue(value);
    return text === null ? null : text.trim().toLowerCase().replace(/[\s-]+/g, '_');
  },
  z.enum(['transaction', 'not_transaction']),
);

const decisionOutputSchema = z
  .object({
    answers: z.object({
      is_transaction: choiceAnswerSchema.extend({ choice: decisionChoice }),
    }),
  })
  .transform((value): DecisionResult => {
    const answer = normalizeChoiceAnswer(value.answers.is_transaction);
    return {
      isTransaction: answer.choice === 'transaction',
      confidence: answer.confidence,
      reason: answer.summary
        ? `Clef selected "${answer.choice}" (${answer.summary})`
        : `Clef selected "${answer.choice}"`,
      ...(answer.probabilities ? { probabilities: answer.probabilities } : {}),
    };
  });

/**
 * Stage 1: does the SMS describe a financial transaction?
 * Uses a System One decision model (Clef-2): typed question -> option probabilities.
 */
export async function runDecisionStage(
  message: MessageRecord,
  ctx: StageContext,
  model: string,
): Promise<StageRun<DecisionResult>> {
  return runStage(ctx, {
    stage: 'decision',
    model,
    schema: decisionOutputSchema,
    invoke: () =>
      ctx.ai.decide({
        stage: 'decision',
        model,
        state: buildSmsState(message),
        questions: DECISION_QUESTIONS,
      }),
  });
}
