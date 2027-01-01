import { parseDateValue } from './dates';
import { AMBIGUOUS_CURRENCY_SYMBOLS, normalizeCurrency, parseAmountToMinor } from './money';
import type {
  ClassificationResult,
  DecisionResult,
  Direction,
  RawExtraction,
  TransactionType,
  ValidationStatus,
} from './types';

/**
 * Confidence penalties per validation flag. Flags missing from this table are
 * structural failures: the transaction is rejected and confidence becomes 0.
 */
export const VALIDATION_FLAG_PENALTIES = {
  amount_missing: 1,
  amount_unparseable: 1,
  amount_zero: 1,
  amount_negative: 0.05,
  amount_implausibly_large: 0.3,
  currency_ambiguous: 0.05,
  currency_unrecognized: 0.05,
  currency_defaulted: 0.1,
  date_defaulted: 0.1,
  date_unparseable: 0.15,
  date_in_future: 0.15,
  date_too_old: 0.1,
  merchant_missing: 0.1,
  direction_mismatch: 0.25,
  direction_inferred: 0.03,
  card_last4_invalid: 0.05,
  type_unknown: 0.2,
  decision_low_confidence: 0.05,
} as const;

export type ValidationFlag = keyof typeof VALIDATION_FLAG_PENALTIES;

/** Flags that mark an extraction as structurally invalid -> status `rejected`. */
const REJECTING_FLAGS: Partial<Record<ValidationFlag, true>> = {
  amount_missing: true,
  amount_unparseable: true,
  amount_zero: true,
};

/** Expected direction implied by transaction type. Transfer/unknown are neutral. */
const TYPE_DIRECTION: Partial<Record<TransactionType, Direction>> = {
  expense: 'debit',
  fee: 'debit',
  cash_withdrawal: 'debit',
  income: 'credit',
  refund: 'credit',
};

const CONFIDENCE_WEIGHTS = {
  decision: 0.2,
  classification: 0.25,
  extraction: 0.55,
} as const;

const FUTURE_TOLERANCE_MS = 48 * 3_600_000;
const MAX_AGE_MS = 400 * 86_400_000;
const PLAUSIBLE_AMOUNT_LIMIT_MINOR = 1_000_000_000_000;

const PLACEHOLDER_VALUES: Record<string, true> = {
  unknown: true,
  'n/a': true,
  na: true,
  none: true,
  null: true,
  nil: true,
  '-': true,
  '—': true,
};

export interface ValidationInput {
  message: {
    receivedAt: number;
    metadata: Record<string, unknown> | null;
  };
  decision: DecisionResult;
  classification: ClassificationResult;
  extraction: RawExtraction;
  /** Fallback ISO 4217 currency when neither the model nor metadata provides one. */
  defaultCurrency: string;
  /** Overall confidence at or above which a valid extraction is auto-accepted. */
  acceptThreshold: number;
}

export interface ValidationResult {
  status: ValidationStatus;
  amountMinor: number | null;
  currency: string;
  merchant: string | null;
  transactionDate: number;
  account: string | null;
  cardLast4: string | null;
  direction: Direction | null;
  category: string | null;
  reference: string | null;
  balanceMinor: number | null;
  confidence: number;
  flags: ValidationFlag[];
  details: {
    notes: string | null;
    extractionConfidence: number;
    currencySource: 'model' | 'metadata' | 'default';
    /** Per-field confidence reported by a typed extraction model, when present. */
    extractionFieldConfidence?: Record<string, number>;
    confidence: {
      decision: number;
      classification: number;
      extraction: number;
      base: number;
      penalty: number;
      final: number;
      weights: typeof CONFIDENCE_WEIGHTS;
    };
    decision: { isTransaction: boolean; reason: string; probabilities?: Record<string, number> };
    classification: {
      type: TransactionType;
      reason: string;
      probabilities?: Record<string, number>;
      category?: string | null;
      categoryName?: string | null;
      categoryConfidence?: number;
      categoryProbabilities?: Record<string, number>;
    };
  };
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

/** Trims, collapses whitespace, drops edge punctuation, and rejects placeholders. */
function cleanText(value: unknown, maxLength: number): string | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const text = String(value)
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[\s,.;:|/-]+|[\s,.;:|/-]+$/g, '');
  if (!text || PLACEHOLDER_VALUES[text.toLowerCase()]) return null;
  return text.slice(0, maxLength);
}

function normalizeCategory(value: unknown): string | null {
  const cleaned = cleanText(value, 60);
  if (!cleaned) return null;
  const slug = cleaned
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return slug ? slug.slice(0, 60) : null;
}

function normalizeCardLast4(value: unknown): { value: string | null; invalid: boolean } {
  if (value === null || value === undefined) return { value: null, invalid: false };
  const text = String(value).trim();
  if (!text) return { value: null, invalid: false };
  const digits = text.replace(/\D/g, '');
  if (!digits) return { value: null, invalid: true };
  if (digits.length >= 4) return { value: digits.slice(-4), invalid: false };
  return { value: null, invalid: true };
}

/**
 * Deterministically validates and normalizes form data extracted by the AI
 * pipeline. Pure function: no I/O, no model calls.
 */
export function validateExtraction(input: ValidationInput): ValidationResult {
  const { message, decision, classification, extraction } = input;
  const flags: ValidationFlag[] = [];
  const addFlag = (flag: ValidationFlag) => {
    if (!flags.includes(flag)) flags.push(flag);
  };

  const decisionConfidence = clamp01(decision.confidence);
  const classificationConfidence = clamp01(classification.confidence);
  const extractionConfidence = clamp01(extraction.confidence);
  const type = classification.type;

  // --- Currency -----------------------------------------------------------
  let currency: string;
  let currencySource: 'model' | 'metadata' | 'default';
  const modelCurrency = normalizeCurrency(extraction.currency);
  const metadataCurrency = normalizeCurrency(message.metadata?.currency);
  if (modelCurrency) {
    currency = modelCurrency;
    currencySource = 'model';
  } else {
    const rawCurrency = typeof extraction.currency === 'string' ? extraction.currency.trim().toUpperCase() : '';
    if (rawCurrency && AMBIGUOUS_CURRENCY_SYMBOLS[rawCurrency]) addFlag('currency_ambiguous');
    else if (rawCurrency) addFlag('currency_unrecognized');
    if (metadataCurrency) {
      currency = metadataCurrency;
      currencySource = 'metadata';
    } else {
      currency = normalizeCurrency(input.defaultCurrency) ?? 'USD';
      currencySource = 'default';
      addFlag('currency_defaulted');
    }
  }

  // --- Amount -------------------------------------------------------------
  const parsedAmount = parseAmountToMinor(extraction.amount, currency);
  let amountMinor = parsedAmount.minor;
  if (parsedAmount.problem === 'missing') addFlag('amount_missing');
  else if (parsedAmount.problem === 'unparseable') addFlag('amount_unparseable');
  else if (amountMinor === 0) addFlag('amount_zero');
  else if (amountMinor !== null) {
    if (amountMinor < 0) {
      addFlag('amount_negative');
      amountMinor = Math.abs(amountMinor);
    }
    if (amountMinor > PLAUSIBLE_AMOUNT_LIMIT_MINOR) addFlag('amount_implausibly_large');
  }

  // --- Direction consistency ---------------------------------------------
  const expectedDirection = TYPE_DIRECTION[type];
  let direction: Direction | null =
    extraction.direction === 'debit' || extraction.direction === 'credit' ? extraction.direction : null;
  if (direction && expectedDirection && direction !== expectedDirection) {
    addFlag('direction_mismatch');
  } else if (!direction && expectedDirection) {
    direction = expectedDirection;
    addFlag('direction_inferred');
  }

  // --- Transaction date ---------------------------------------------------
  const rawDate = typeof extraction.transactionDate === 'string' ? extraction.transactionDate.trim() : extraction.transactionDate;
  const parsedDate = rawDate === null || rawDate === '' ? null : parseDateValue(rawDate);
  let transactionDate: number;
  if (!parsedDate) {
    transactionDate = message.receivedAt;
    if (rawDate === null || rawDate === '') addFlag('date_defaulted');
    else addFlag('date_unparseable');
  } else {
    transactionDate = parsedDate.ms;
    if (transactionDate > message.receivedAt + FUTURE_TOLERANCE_MS) addFlag('date_in_future');
    else if (transactionDate < message.receivedAt - MAX_AGE_MS) addFlag('date_too_old');
  }

  // --- Other fields -------------------------------------------------------
  const merchant = cleanText(extraction.merchant, 200);
  if (!merchant) addFlag('merchant_missing');
  const account = cleanText(extraction.account, 120);
  const reference = cleanText(extraction.reference, 120);
  const notes = cleanText(extraction.notes, 500);
  const category =
    classification.category !== undefined
      ? normalizeCategory(classification.category)
      : normalizeCategory(extraction.category);
  const card = normalizeCardLast4(extraction.cardLast4);
  if (card.invalid) addFlag('card_last4_invalid');

  let balanceMinor: number | null = null;
  if (extraction.balance !== null && extraction.balance !== undefined && String(extraction.balance).trim() !== '') {
    const parsedBalance = parseAmountToMinor(extraction.balance, currency);
    if (parsedBalance.problem === null) balanceMinor = parsedBalance.minor;
  }

  if (type === 'unknown') addFlag('type_unknown');
  if (decisionConfidence < 0.6) addFlag('decision_low_confidence');

  // --- Confidence and status ---------------------------------------------
  const base =
    CONFIDENCE_WEIGHTS.decision * decisionConfidence +
    CONFIDENCE_WEIGHTS.classification * classificationConfidence +
    CONFIDENCE_WEIGHTS.extraction * extractionConfidence;
  let penalty = 0;
  for (const flag of flags) penalty += VALIDATION_FLAG_PENALTIES[flag];
  const confidence = round4(clamp01(base - penalty));

  const hasRejectingFlag = flags.some((flag) => REJECTING_FLAGS[flag]);
  const acceptThreshold = clamp01(input.acceptThreshold);
  const status: ValidationStatus = hasRejectingFlag
    ? 'rejected'
    : confidence >= acceptThreshold
      ? 'accepted'
      : 'needs_review';

  return {
    status,
    amountMinor,
    currency,
    merchant,
    transactionDate,
    account,
    cardLast4: card.value,
    direction,
    category,
    reference,
    balanceMinor,
    confidence,
    flags,
    details: {
      notes,
      extractionConfidence: round4(extractionConfidence),
      currencySource,
      ...(extraction.fieldConfidence ? { extractionFieldConfidence: extraction.fieldConfidence } : {}),
      confidence: {
        decision: round4(decisionConfidence),
        classification: round4(classificationConfidence),
        extraction: round4(extractionConfidence),
        base: round4(base),
        penalty: round4(penalty),
        final: confidence,
        weights: CONFIDENCE_WEIGHTS,
      },
      decision: {
        isTransaction: decision.isTransaction,
        reason: decision.reason,
        ...(decision.probabilities ? { probabilities: decision.probabilities } : {}),
      },
      classification: {
        type,
        reason: classification.reason,
        ...(classification.probabilities ? { probabilities: classification.probabilities } : {}),
        ...(classification.category !== undefined
          ? {
              category: classification.category,
              categoryName: classification.categoryName ?? null,
              ...(classification.categoryConfidence !== undefined
                ? { categoryConfidence: classification.categoryConfidence }
                : {}),
              ...(classification.categoryProbabilities
                ? { categoryProbabilities: classification.categoryProbabilities }
                : {}),
            }
          : {}),
      },
    },
  };
}
