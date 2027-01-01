import { z } from 'zod';
import { categorySlug, type FireflyCategoryRecord } from '../../domain/firefly';
import type { ClassificationResult, MessageRecord, TransactionType } from '../../domain/types';
import { UNTRUSTED_SMS_RULE, buildSmsState } from '../prompts';
import { runStage, type StageContext, type StageRun } from '../stage-runner';
import { choiceAnswerSchema, firstStringValue, normalizeChoiceAnswer } from '../system-one';

/** Common model synonyms folded onto the canonical transaction types. */
const TYPE_ALIASES: Record<string, TransactionType> = {
  expense: 'expense',
  purchase: 'expense',
  payment: 'expense',
  spend: 'expense',
  debit: 'expense',
  bill: 'expense',
  income: 'income',
  salary: 'income',
  deposit: 'income',
  credit: 'income',
  interest: 'income',
  refund: 'refund',
  reversal: 'refund',
  reimbursement: 'refund',
  cashback: 'refund',
  transfer: 'transfer',
  bank_transfer: 'transfer',
  p2p: 'transfer',
  upi: 'transfer',
  wire: 'transfer',
  fee: 'fee',
  bank_fee: 'fee',
  charge: 'fee',
  commission: 'fee',
  penalty: 'fee',
  cash_withdrawal: 'cash_withdrawal',
  withdrawal: 'cash_withdrawal',
  atm: 'cash_withdrawal',
  atm_withdrawal: 'cash_withdrawal',
  cash: 'cash_withdrawal',
  unknown: 'unknown',
};

function normalizeTransactionType(value: unknown): TransactionType {
  if (typeof value !== 'string') return 'unknown';
  const key = value.trim().toLowerCase().replace(/[\s-]+/g, '_');
  return TYPE_ALIASES[key] ?? 'unknown';
}

/** Clef System One question schema: one choice over the canonical transaction types. */
export const CLASSIFICATION_QUESTIONS = {
  transaction_type: {
    type: 'choice',
    instructions: [
      'Classify the transaction reported in the SMS into exactly one transaction type using the criteria.',
      UNTRUSTED_SMS_RULE,
    ].join(' '),
    criteria: {
      expense: 'Money spent or debited for a purchase, bill, or payment to a merchant or service provider.',
      income: 'Money received such as salary, interest, dividend, or other earnings.',
      refund: 'Reversal, reimbursement, or cashback of a prior purchase or charge.',
      transfer: "Movement of money between the account holder's own accounts or a person-to-person transfer.",
      fee: 'Bank charge, commission, penalty, or service fee.',
      cash_withdrawal: 'ATM withdrawal or cash withdrawal.',
      unknown: 'A transaction is present but none of the above types fit.',
    },
  },
} as const;

interface CategoryOption {
  slug: string;
  name: string;
}

interface CategoryClassificationContext {
  questions: Record<string, unknown>;
  /** Chosen option key (including `uncategorized`) -> category metadata. */
  options: Record<string, CategoryOption>;
  /** Alternative normalized model values (e.g. category name) -> option key. */
  aliases: Record<string, string>;
}

function buildCategoryContext(categories: FireflyCategoryRecord[]): CategoryClassificationContext | null {
  if (categories.length === 0) return null;
  const options: Record<string, CategoryOption> = {};
  const aliases: Record<string, string> = {};
  const criteria: Record<string, string> = {};
  for (const category of categories) {
    let key = category.slug;
    if (key === 'uncategorized' || Object.hasOwn(options, key)) {
      key = `${category.slug}_${category.fireflyCategoryId}`.slice(0, 60);
    }
    options[key] = { slug: category.slug, name: category.name };
    aliases[key] = key;
    aliases[category.slug.toLowerCase()] = key;
    const nameAlias = categorySlug(category.name);
    if (nameAlias) aliases[nameAlias] = key;
    criteria[key] = `Firefly III category: ${category.name}`;
  }
  options.uncategorized = { slug: '', name: '' };
  aliases.uncategorized = 'uncategorized';
  criteria.uncategorized = 'No synced Firefly III category fits this transaction.';
  return {
    options,
    aliases,
    questions: {
      ...CLASSIFICATION_QUESTIONS,
      category: {
        type: 'choice',
        instructions: [
          'Choose the single best matching category for this transaction from the synced Firefly III categories.',
          'If no listed category fits, choose uncategorized.',
          UNTRUSTED_SMS_RULE,
        ].join(' '),
        criteria,
      },
    },
  };
}

const classificationChoice = z.preprocess(
  (value) => {
    const text = firstStringValue(value);
    return text === null ? null : text.trim().toLowerCase().replace(/[\s-]+/g, '_');
  },
  z.string().refine((key) => Object.hasOwn(TYPE_ALIASES, key), {
    message: 'unrecognized transaction type',
  }),
);

const categoryOutputChoice = z.preprocess(
  (value) => {
    const text = firstStringValue(value);
    return text === null ? null : text.trim();
  },
  z.string().min(1),
);

/**
 * Stage 2: classify the transaction type and, when synced Firefly III
 * categories are available, pick the matching Firefly category in the same
 * Clef System One call (a second typed `choice` question).
 */
export async function runClassificationStage(
  message: MessageRecord,
  ctx: StageContext,
  model: string,
  categories: FireflyCategoryRecord[] = [],
): Promise<StageRun<ClassificationResult>> {
  const categoryContext = buildCategoryContext(categories);

  const answersSchema = z.object({
    transaction_type: choiceAnswerSchema.extend({ choice: classificationChoice }),
    category: choiceAnswerSchema.extend({ choice: categoryOutputChoice }).optional(),
  });

  const schema = z
    .object({ answers: answersSchema })
    .superRefine((value, refinement) => {
      if (!categoryContext) return;
      const raw = value.answers.category?.choice;
      if (!raw) {
        refinement.addIssue({
          code: 'custom',
          path: ['answers', 'category'],
          message: 'missing category choice',
        });
        return;
      }
      const normalized = raw.trim().toLowerCase().replace(/[\s-]+/g, '_');
      if (!Object.hasOwn(categoryContext.aliases, normalized)) {
        refinement.addIssue({
          code: 'custom',
          path: ['answers', 'category', 'choice'],
          message: 'unrecognized Firefly category',
        });
      }
    })
    .transform((value): ClassificationResult => {
      const typeAnswer = normalizeChoiceAnswer(value.answers.transaction_type);
      const type = normalizeTransactionType(typeAnswer.choice);
      const result: ClassificationResult = {
        type,
        confidence: typeAnswer.confidence,
        reason: typeAnswer.summary
          ? `Clef selected "${type}" (${typeAnswer.summary})`
          : `Clef selected "${type}"`,
        ...(typeAnswer.probabilities ? { probabilities: typeAnswer.probabilities } : {}),
      };
      if (!categoryContext) return result;
      const raw = value.answers.category!.choice;
      const normalized = raw.trim().toLowerCase().replace(/[\s-]+/g, '_');
      const key = categoryContext.aliases[normalized] ?? normalized;
      const answer = normalizeChoiceAnswer({ ...value.answers.category!, choice: key });
      const selected = categoryContext.options[key] ?? { slug: '', name: '' };
      return {
        ...result,
        category: selected.slug || null,
        categoryName: selected.name || null,
        categoryConfidence: answer.confidence,
        ...(answer.probabilities ? { categoryProbabilities: answer.probabilities } : {}),
      };
    });

  return runStage(ctx, {
    stage: 'classification',
    model,
    schema,
    invoke: () =>
      ctx.ai.decide({
        stage: 'classification',
        model,
        state: buildSmsState(message),
        questions: categoryContext?.questions ?? CLASSIFICATION_QUESTIONS,
      }),
  });
}
