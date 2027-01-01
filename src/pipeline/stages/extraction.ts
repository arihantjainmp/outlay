import { z } from 'zod';
import { ISO_4217_CURRENCIES } from '../../domain/money';
import type { Direction, MessageRecord, RawExtraction } from '../../domain/types';
import { buildSmsStateText } from '../prompts';
import { runStage, type StageContext, type StageRun } from '../stage-runner';

/** Category options offered to the typed extraction model (normalized again by validation). */
const CATEGORY_OPTIONS = [
  'groceries',
  'dining',
  'transport',
  'shopping',
  'utilities',
  'housing',
  'healthcare',
  'entertainment',
  'travel',
  'education',
  'insurance',
  'subscriptions',
  'fees',
  'salary',
  'interest',
  'transfer',
  'cash',
  'refunds',
  'other',
] as const;

/** Clairic System One field schema: typed fields with per-field confidence output. */
export const EXTRACTION_FIELDS = {
  amount: {
    type: 'number',
    decimals: 2,
    instructions:
      'Transaction amount as a plain decimal number without currency symbol or thousands separators; keep a minus sign only if the SMS explicitly states a negative amount; not the account balance. Return null if no amount is stated.',
  },
  currency: {
    type: 'enum',
    enum: [...ISO_4217_CURRENCIES],
    instructions:
      '3-letter ISO 4217 currency code for the amount. Infer from the symbol or context (e.g. $ -> USD, EUR symbol -> EUR, INR symbol -> INR, GBP symbol -> GBP); prefer the metadata currency when present. Return null only if no currency can be inferred. Never return a timezone or non-currency code.',
  },
  merchant: {
    type: 'text',
    instructions: 'Merchant or counterparty name as written in the SMS, cleaned of extra wording. Return null if not stated.',
  },
  transaction_date: {
    type: 'date',
    instructions:
      'Date the transaction happened. Resolve relative dates such as "today" or "yesterday" against the reference date. Return null if no date is stated.',
  },
  account: {
    type: 'text',
    instructions:
      'Bank account number, account name, or account type mentioned in the SMS (e.g. "HDFC Savings", "account 9876"); masked digits are fine. Do not put payment card details here — use card_last4 for cards. Never return a full account number. Return null if not stated.',
  },
  card_last4: {
    type: 'text',
    instructions:
      'Last 4 digits of a payment card only when the SMS explicitly mentions a card (e.g. "card ending 1234"); never use an account number. Never return the full card number. Return null if no card is mentioned.',
  },
  direction: {
    type: 'enum',
    enum: ['debit', 'credit'],
    instructions: 'debit if money leaves the account, credit if money enters the account. Return null if unclear.',
  },
  category: {
    type: 'enum',
    enum: [...CATEGORY_OPTIONS],
    instructions: 'Best spending or income category for the transaction. Return null if unclear.',
  },
  reference: {
    type: 'text',
    instructions: 'Transaction id, UTR, ARN, or reference code. Return null if not stated.',
  },
  balance: {
    type: 'number',
    decimals: 2,
    instructions: 'Account balance after the transaction as a plain decimal number. Return null if not stated.',
  },
  notes: {
    type: 'text',
    instructions: 'Any other useful detail from the SMS; never PINs, passwords, OTPs, or full card numbers. Return null if none.',
  },
} as const;

/**
 * Weights used to derive overall extraction confidence from Clairic's
 * per-field confidences. Weighted fields sum to 1.
 */
const EXTRACTION_CONFIDENCE_WEIGHTS: Record<string, number> = {
  amount: 0.3,
  currency: 0.15,
  merchant: 0.15,
  transaction_date: 0.15,
  direction: 0.1,
  card_last4: 0.05,
  category: 0.05,
  reference: 0.025,
  balance: 0.025,
};

const answerBase = {
  valid: z.boolean().optional(),
  complete: z.boolean().optional(),
  confidence: z.number().optional(),
  p_null: z.number().optional(),
};

const textValue = z.union([z.string(), z.number(), z.null()]);
const numberValue = z.union([z.number(), z.string(), z.null()]);
const dateValue = z.union([z.string(), z.number(), z.null()]);

const extractionAnswersSchema = z.object({
  amount: z.object({ ...answerBase, value: numberValue }),
  currency: z.object({ ...answerBase, value: textValue }),
  merchant: z.object({ ...answerBase, value: textValue }),
  transaction_date: z.object({ ...answerBase, value: dateValue }),
  account: z.object({ ...answerBase, value: textValue }),
  card_last4: z.object({ ...answerBase, value: textValue }),
  direction: z.object({ ...answerBase, value: textValue }),
  category: z.object({ ...answerBase, value: textValue }),
  reference: z.object({ ...answerBase, value: textValue }),
  balance: z.object({ ...answerBase, value: numberValue }),
  notes: z.object({ ...answerBase, value: textValue }),
});

function clamp01(value: number): number {
  return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
}

function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

function toText(value: unknown): string | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const text = String(value).trim();
  return text === '' ? null : text;
}

function toDirection(value: unknown): Direction | null {
  if (typeof value !== 'string') return null;
  const key = value.trim().toLowerCase();
  if (key === 'debit') return 'debit';
  if (key === 'credit') return 'credit';
  return null;
}

function fieldConfidence(value: unknown, answer: { confidence?: number; p_null?: number }): number {
  let candidate: number | undefined;
  if (typeof answer.confidence === 'number' && Number.isFinite(answer.confidence)) {
    candidate = answer.confidence;
  } else if (typeof answer.p_null === 'number' && Number.isFinite(answer.p_null)) {
    candidate = value === null ? answer.p_null : 1 - answer.p_null;
  }
  return round4(clamp01(candidate ?? 0));
}

const extractionOutputSchema = z
  .object({
    answers: extractionAnswersSchema,
    truncated: z.boolean().optional(),
  })
  .refine((value) => value.truncated !== true, {
    message: 'extraction input was truncated',
    path: ['truncated'],
  })
  .transform((value): RawExtraction => {
    const answers = value.answers as Record<
      string,
      { value: unknown; confidence?: number; p_null?: number }
    >;
    const fieldConfidences: Record<string, number> = {};
    const fieldNullProbabilities: Record<string, number> = {};
    for (const [name, answer] of Object.entries(answers)) {
      fieldConfidences[name] = fieldConfidence(answer.value, answer);
      if (typeof answer.p_null === 'number' && Number.isFinite(answer.p_null)) {
        fieldNullProbabilities[name] = round4(clamp01(answer.p_null));
      }
    }

    let confidence = 0;
    for (const [name, weight] of Object.entries(EXTRACTION_CONFIDENCE_WEIGHTS)) {
      confidence += weight * (fieldConfidences[name] ?? 0);
    }

    return {
      amount: answers.amount.value as RawExtraction['amount'],
      currency: toText(answers.currency.value),
      merchant: toText(answers.merchant.value),
      transactionDate: answers.transaction_date.value as RawExtraction['transactionDate'],
      account: toText(answers.account.value),
      cardLast4: toText(answers.card_last4.value),
      direction: toDirection(answers.direction.value),
      category: toText(answers.category.value),
      reference: toText(answers.reference.value),
      balance: answers.balance.value as RawExtraction['balance'],
      notes: toText(answers.notes.value),
      confidence: round4(clamp01(confidence)),
      fieldConfidence: fieldConfidences,
      fieldNullProbability: fieldNullProbabilities,
    };
  });

/**
 * Stage 3: extract typed transaction fields.
 * Uses a System One extraction model (Clairic): typed fields -> values +
 * calibrated per-field confidence scores, aggregated deterministically below.
 */
export async function runExtractionStage(
  message: MessageRecord,
  ctx: StageContext,
  model: string,
): Promise<StageRun<RawExtraction>> {
  return runStage(ctx, {
    stage: 'extraction',
    model,
    schema: extractionOutputSchema,
    invoke: () =>
      ctx.ai.extract({
        stage: 'extraction',
        model,
        state: buildSmsStateText(message),
        referenceDate: new Date(message.receivedAt).toISOString().slice(0, 10),
        fields: EXTRACTION_FIELDS,
      }),
  });
}
