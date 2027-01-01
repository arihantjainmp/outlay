import { describe, expect, it } from 'vitest';
import { parseDateValue, parseFilterTime, parseTimestampInput } from '../src/domain/dates';
import { formatMinor, normalizeAmountString, normalizeCurrency, parseAmountToMinor } from '../src/domain/money';
import type { RawExtraction, TransactionType } from '../src/domain/types';
import { validateExtraction, type ValidationInput } from '../src/domain/validation';

const RECEIVED_AT = Date.parse('2026-12-30T18:22:00Z');

function baseInput(): ValidationInput {
  return {
    message: { receivedAt: RECEIVED_AT, metadata: null },
    decision: { isTransaction: true, confidence: 0.98, reason: 'card charge' },
    classification: { type: 'expense', confidence: 0.97, reason: 'purchase' },
    extraction: {
      amount: 45.6,
      currency: 'USD',
      merchant: 'Whole Foods',
      transactionDate: '2026-12-29',
      account: 'Visa',
      cardLast4: '1234',
      direction: 'debit',
      category: 'Groceries',
      reference: 'TXN-1',
      balance: '1200.50',
      notes: null,
      confidence: 0.95,
    },
    defaultCurrency: 'USD',
    acceptThreshold: 0.8,
  };
}

function withExtraction(patch: Partial<RawExtraction>, classification?: TransactionType): ValidationInput {
  const input = baseInput();
  input.extraction = { ...input.extraction, ...patch };
  if (classification) input.classification = { ...input.classification, type: classification };
  return input;
}

describe('money helpers', () => {
  it('converts decimal amounts to minor units without float drift', () => {
    expect(parseAmountToMinor(45.6, 'USD')).toEqual({ minor: 4560, problem: null });
    expect(parseAmountToMinor('1,234.56', 'USD')).toEqual({ minor: 123456, problem: null });
    expect(parseAmountToMinor('0.1', 'USD').minor).toBe(10);
    expect(parseAmountToMinor('1000', 'JPY').minor).toBe(1000);
    expect(parseAmountToMinor('1.234', 'KWD').minor).toBe(1234);
  });

  it('normalizes currency symbols, negatives, and separator styles', () => {
    expect(normalizeAmountString('$1,234.56')).toBe('1234.56');
    expect(normalizeAmountString('₹45.60')).toBe('45.60');
    expect(normalizeAmountString('1.234,56 €')).toBe('1234.56');
    expect(normalizeAmountString('-45,60')).toBe('-45.60');
    expect(normalizeAmountString('1,234')).toBe('1234');
    expect(parseAmountToMinor('-45.60', 'USD').minor).toBe(-4560);
  });

  it('distinguishes missing from unparseable amounts', () => {
    expect(parseAmountToMinor(null, 'USD')).toEqual({ minor: null, problem: 'missing' });
    expect(parseAmountToMinor('   ', 'USD')).toEqual({ minor: null, problem: 'missing' });
    expect(parseAmountToMinor('about twenty', 'USD')).toEqual({ minor: null, problem: 'unparseable' });
    expect(parseAmountToMinor(Number.NaN, 'USD')).toEqual({ minor: null, problem: 'unparseable' });
    expect(parseAmountToMinor({}, 'USD')).toEqual({ minor: null, problem: 'unparseable' });
  });

  it('formats minor units back to decimal strings', () => {
    expect(formatMinor(4560, 'USD')).toBe('45.60');
    expect(formatMinor(-5, 'USD')).toBe('-0.05');
    expect(formatMinor(1000, 'JPY')).toBe('1000');
    expect(formatMinor(1234, 'KWD')).toBe('1.234');
  });

  it('accepts only ISO 4217 codes and known symbols', () => {
    expect(normalizeCurrency('usd')).toBe('USD');
    expect(normalizeCurrency('₹')).toBe('INR');
    expect(normalizeCurrency('S$')).toBe('SGD');
    expect(normalizeCurrency('UTC')).toBeNull();
    expect(normalizeCurrency('ZZZ')).toBeNull();
    expect(normalizeCurrency('$')).toBeNull();
    expect(normalizeCurrency(42)).toBeNull();
  });
});

describe('date helpers', () => {
  it('parses ISO date-only values to UTC midnight', () => {
    expect(parseDateValue('2026-12-29')).toEqual({ ms: Date.UTC(2026, 11, 29), dateOnly: true });
    expect(parseDateValue('2026/12/29')).toEqual({ ms: Date.UTC(2026, 11, 29), dateOnly: true });
  });

  it('parses datetimes with timezone offsets', () => {
    expect(parseDateValue('2026-12-29T10:30:00Z')?.ms).toBe(Date.UTC(2026, 11, 29, 10, 30));
    expect(parseDateValue('2026-12-29T16:00:00+05:30')?.ms).toBe(Date.UTC(2026, 11, 29, 10, 30));
    expect(parseDateValue('2026-12-29 10:30')?.ms).toBe(Date.UTC(2026, 11, 29, 10, 30));
  });

  it('rejects impossible dates and non-ISO text', () => {
    expect(parseDateValue('2026-02-30')).toBeNull();
    expect(parseDateValue('yesterday')).toBeNull();
    expect(parseDateValue('')).toBeNull();
    expect(parseDateValue('2026-12-29T25:00:00Z')).toBeNull();
    expect(parseDateValue(null)).toBeNull();
  });

  it('accepts epoch seconds and milliseconds', () => {
    expect(parseDateValue(1_798_500_000)?.ms).toBe(1_798_500_000_000);
    expect(parseDateValue(1_798_500_000_000)?.ms).toBe(1_798_500_000_000);
  });

  it('validates API timestamps within 2000-2100', () => {
    const iso = '2026-12-30T18:22:00Z';
    expect(parseTimestampInput(iso)).toBe(Date.parse(iso));
    expect(parseTimestampInput(Date.parse(iso))).toBe(Date.parse(iso));
    expect(parseTimestampInput('not a date')).toBeNull();
    expect(parseTimestampInput('1999-12-31T00:00:00Z')).toBeNull();
  });

  it('resolves date-only filter bounds, inclusive for endOfDay', () => {
    expect(parseFilterTime('2026-12-29')).toBe(Date.UTC(2026, 11, 29));
    expect(parseFilterTime('2026-12-29', true)).toBe(Date.UTC(2026, 11, 29) + 86_400_000 - 1);
  });
});

describe('validateExtraction', () => {
  it('auto-accepts a complete, high-confidence extraction', () => {
    const result = validateExtraction(baseInput());
    expect(result.status).toBe('accepted');
    expect(result.flags).toEqual([]);
    expect(result.amountMinor).toBe(4560);
    expect(result.currency).toBe('USD');
    expect(result.merchant).toBe('Whole Foods');
    expect(result.transactionDate).toBe(Date.UTC(2026, 11, 29));
    expect(result.cardLast4).toBe('1234');
    expect(result.direction).toBe('debit');
    expect(result.category).toBe('groceries');
    expect(result.balanceMinor).toBe(120050);
    expect(result.confidence).toBeCloseTo(0.2 * 0.98 + 0.25 * 0.97 + 0.55 * 0.95, 3);
    expect(result.details.currencySource).toBe('model');
  });

  it('rejects a missing or zero amount', () => {
    const missing = validateExtraction(withExtraction({ amount: null }));
    expect(missing.status).toBe('rejected');
    expect(missing.amountMinor).toBeNull();
    expect(missing.flags).toContain('amount_missing');
    expect(missing.confidence).toBe(0);

    const zero = validateExtraction(withExtraction({ amount: '0' }));
    expect(zero.status).toBe('rejected');
    expect(zero.amountMinor).toBe(0);
    expect(zero.flags).toContain('amount_zero');
  });

  it('normalizes negative amounts and infers missing direction from type', () => {
    const result = validateExtraction(withExtraction({ amount: '-45.60', direction: null }));
    expect(result.amountMinor).toBe(4560);
    expect(result.direction).toBe('debit');
    expect(result.flags).toContain('amount_negative');
    expect(result.flags).toContain('direction_inferred');
    expect(result.status).toBe('accepted');
  });

  it('falls back to metadata currency, then the default currency, with flags', () => {
    const fromMetadata = validateExtraction({
      ...withExtraction({ currency: null }),
      message: { receivedAt: RECEIVED_AT, metadata: { currency: 'inr' } },
    });
    expect(fromMetadata.currency).toBe('INR');
    expect(fromMetadata.details.currencySource).toBe('metadata');
    expect(fromMetadata.flags).not.toContain('currency_defaulted');

    const fromDefault = validateExtraction(withExtraction({ currency: null }));
    expect(fromDefault.currency).toBe('USD');
    expect(fromDefault.details.currencySource).toBe('default');
    expect(fromDefault.flags).toContain('currency_defaulted');

    const ambiguous = validateExtraction(withExtraction({ currency: '$' }));
    expect(ambiguous.flags).toContain('currency_ambiguous');
    expect(ambiguous.flags).toContain('currency_defaulted');

    const timezone = validateExtraction(withExtraction({ currency: 'UTC' }));
    expect(timezone.currency).toBe('USD');
    expect(timezone.details.currencySource).toBe('default');
    expect(timezone.flags).toContain('currency_unrecognized');
    expect(timezone.flags).toContain('currency_defaulted');
  });

  it('defaults, flags, or tolerates transaction dates deterministically', () => {
    const missing = validateExtraction(withExtraction({ transactionDate: null }));
    expect(missing.transactionDate).toBe(RECEIVED_AT);
    expect(missing.flags).toContain('date_defaulted');
    expect(missing.flags).not.toContain('merchant_missing');

    const unparseable = validateExtraction(withExtraction({ transactionDate: 'last tuesday' }));
    expect(unparseable.transactionDate).toBe(RECEIVED_AT);
    expect(unparseable.flags).toContain('date_unparseable');

    const future = validateExtraction(withExtraction({ transactionDate: '2027-01-05' }));
    expect(future.flags).toContain('date_in_future');

    const old = validateExtraction(withExtraction({ transactionDate: '2025-01-01' }));
    expect(old.flags).toContain('date_too_old');
  });

  it('flags direction/type mismatches and sends them to review', () => {
    const result = validateExtraction(withExtraction({ direction: 'credit' }));
    expect(result.flags).toContain('direction_mismatch');
    expect(result.status).toBe('needs_review');
    expect(result.confidence).toBeLessThan(0.8);
  });

  it('sends ambiguous, low-confidence extractions to needs_review', () => {
    const result = validateExtraction(
      withExtraction({
        currency: null,
        merchant: null,
        transactionDate: null,
        direction: null,
        confidence: 0.6,
      }),
    );
    expect(result.status).toBe('needs_review');
    expect(result.flags).toEqual(
      expect.arrayContaining(['currency_defaulted', 'merchant_missing', 'date_defaulted', 'direction_inferred']),
    );
    expect(result.confidence).toBeLessThan(0.5);
  });

  it('treats placeholder merchants as missing and keeps only the last four card digits', () => {
    const result = validateExtraction(
      withExtraction({ merchant: 'N/A', cardLast4: '4111 1111 1111 1234' }),
    );
    expect(result.merchant).toBeNull();
    expect(result.flags).toContain('merchant_missing');
    expect(result.cardLast4).toBe('1234');

    const invalidCard = validateExtraction(withExtraction({ cardLast4: '12' }));
    expect(invalidCard.cardLast4).toBeNull();
    expect(invalidCard.flags).toContain('card_last4_invalid');
  });

  it('flags unknown transaction types', () => {
    const result = validateExtraction(withExtraction({}, 'unknown'));
    expect(result.flags).toContain('type_unknown');
    expect(result.status).toBe('needs_review');
  });

  it('respects the configured accept threshold', () => {
    const input = baseInput();
    expect(validateExtraction(input).status).toBe('accepted');
    input.acceptThreshold = 0.99;
    expect(validateExtraction(input).status).toBe('needs_review');
  });
});
