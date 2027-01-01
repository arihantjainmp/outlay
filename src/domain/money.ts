/**
 * Money is stored as integer minor units (cents for USD, yen for JPY) to avoid
 * floating-point drift. Currency exponents follow ISO 4217.
 */

const ZERO_DECIMAL_CURRENCIES: Record<string, true> = {
  BIF: true, CLP: true, DJF: true, GNF: true, ISK: true, JPY: true, KMF: true, KRW: true, PYG: true,
  RWF: true, UGX: true, UYI: true, VND: true, VUV: true, XAF: true, XOF: true, XPF: true,
};

const THREE_DECIMAL_CURRENCIES: Record<string, true> = {
  BHD: true, IQD: true, JOD: true, KWD: true, LYD: true, OMR: true, TND: true,
};

const CURRENCY_SYMBOLS: Record<string, string> = {
  '₹': 'INR',
  'RS': 'INR',
  'RS.': 'INR',
  '€': 'EUR',
  '£': 'GBP',
  '¥': 'JPY',
  '₩': 'KRW',
  '₽': 'RUB',
  '฿': 'THB',
  '₫': 'VND',
  '₱': 'PHP',
  'A$': 'AUD',
  'C$': 'CAD',
  'HK$': 'HKD',
  'NZ$': 'NZD',
  'S$': 'SGD',
  'R$': 'BRL',
};

/** Symbols that are valid but do not identify a single currency. */
export const AMBIGUOUS_CURRENCY_SYMBOLS: Record<string, true> = {
  '$': true,
  'US$': true,
  'USD$': true,
};

/** Active ISO 4217 currency codes (excluding testing/no-currency codes XXX and XTS). */
const ISO_4217_CODES: Record<string, true> = {
  AED: true, AFN: true, ALL: true, AMD: true, ANG: true, AOA: true, ARS: true, AUD: true, AWG: true,
  AZN: true, BAM: true, BBD: true, BDT: true, BGN: true, BHD: true, BIF: true, BMD: true, BND: true,
  BOB: true, BOV: true, BRL: true, BSD: true, BTN: true, BWP: true, BYN: true, BZD: true, CAD: true,
  CDF: true, CHE: true, CHF: true, CHW: true, CLF: true, CLP: true, CNY: true, COP: true, COU: true,
  CRC: true, CUC: true, CUP: true, CVE: true, CZK: true, DJF: true, DKK: true, DOP: true, DZD: true,
  EGP: true, ERN: true, ETB: true, EUR: true, FJD: true, FKP: true, GBP: true, GEL: true, GHS: true,
  GIP: true, GMD: true, GNF: true, GTQ: true, GYD: true, HKD: true, HNL: true, HTG: true, HUF: true,
  IDR: true, ILS: true, INR: true, IQD: true, IRR: true, ISK: true, JMD: true, JOD: true, JPY: true,
  KES: true, KGS: true, KHR: true, KMF: true, KPW: true, KRW: true, KWD: true, KYD: true, KZT: true,
  LAK: true, LBP: true, LKR: true, LRD: true, LSL: true, LYD: true, MAD: true, MDL: true, MGA: true,
  MKD: true, MMK: true, MNT: true, MOP: true, MRU: true, MUR: true, MVR: true, MWK: true, MXN: true,
  MXV: true, MYR: true, MZN: true, NAD: true, NGN: true, NIO: true, NOK: true, NPR: true, NZD: true,
  OMR: true, PAB: true, PEN: true, PGK: true, PHP: true, PKR: true, PLN: true, PYG: true, QAR: true,
  RON: true, RSD: true, RUB: true, RWF: true, SAR: true, SBD: true, SCR: true, SDG: true, SEK: true,
  SGD: true, SHP: true, SLE: true, SLL: true, SOS: true, SRD: true, SSP: true, STN: true, SVC: true,
  SYP: true, SZL: true, THB: true, TJS: true, TMT: true, TND: true, TOP: true, TRY: true, TTD: true,
  TWD: true, TZS: true, UAH: true, UGX: true, USD: true, USN: true, UYI: true, UYU: true, UYW: true,
  UZS: true, VED: true, VES: true, VND: true, VUV: true, WST: true, XAF: true, XAG: true, XAU: true,
  XBA: true, XBB: true, XBC: true, XBD: true, XCD: true, XCG: true, XDR: true, XOF: true, XPD: true,
  XPF: true, XPT: true, XSU: true, XUA: true, YER: true, ZAR: true, ZMW: true, ZWG: true,
};

/** All recognized ISO 4217 codes, for typed model fields. */
export const ISO_4217_CURRENCIES: readonly string[] = Object.keys(ISO_4217_CODES);

export function currencyExponent(currency: string): number {
  const code = currency.toUpperCase();
  if (ZERO_DECIMAL_CURRENCIES[code]) return 0;
  if (THREE_DECIMAL_CURRENCIES[code]) return 3;
  return 2;
}

/**
 * Normalizes an ISO 4217 code or an unambiguous currency symbol to a
 * three-letter uppercase code. Returns null for unknown or ambiguous input.
 */
export function normalizeCurrency(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const upper = trimmed.toUpperCase();
  if (/^[A-Z]{3}$/.test(upper)) return ISO_4217_CODES[upper] ? upper : null;
  return CURRENCY_SYMBOLS[upper] ?? null;
}

export interface AmountParseResult {
  minor: number | null;
  problem: 'missing' | 'unparseable' | null;
}

const NUMBER_TOKEN = /[+-]?\d[\d.,]*/;

/**
 * Extracts a plain decimal string ("-1234.50") from a messy value such as
 * "$1,234.56" or "1.234,56 €". Deterministic rules:
 * - both '.' and ',' present: European if `1.234,56`, otherwise ',' is grouping
 * - only ',': `1,234` (groups of three) is grouping; `12,34` is a decimal comma
 */
export function normalizeAmountString(input: string): string | null {
  const match = input.match(NUMBER_TOKEN);
  if (!match) return null;
  let token = match[0];
  let sign = '';
  if (token.startsWith('-')) {
    sign = '-';
    token = token.slice(1);
  } else if (token.startsWith('+')) {
    token = token.slice(1);
  }
  if (token.endsWith('.') || token.endsWith(',')) token = token.slice(0, -1);
  if (!token) return null;

  if (token.includes('.') && token.includes(',')) {
    if (/^\d{1,3}(\.\d{3})+,\d{1,2}$/.test(token)) {
      token = token.replace(/\./g, '').replace(',', '.');
    } else {
      token = token.replace(/,/g, '');
    }
  } else if (token.includes(',')) {
    if (/^\d{1,3}(,\d{3})+$/.test(token)) token = token.replace(/,/g, '');
    else if (/^\d+,\d{1,2}$/.test(token)) token = token.replace(',', '.');
    else token = token.replace(/,/g, '');
  }

  if (!/^\d+(\.\d+)?$/.test(token)) return null;
  return sign + token;
}

/** Parses an amount (number or messy string) into signed minor units. */
export function parseAmountToMinor(value: unknown, currency: string): AmountParseResult {
  if (value === null || value === undefined) return { minor: null, problem: 'missing' };

  let numeric: number;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return { minor: null, problem: 'unparseable' };
    numeric = value;
  } else if (typeof value === 'string') {
    if (!value.trim()) return { minor: null, problem: 'missing' };
    const normalized = normalizeAmountString(value);
    if (normalized === null) return { minor: null, problem: 'unparseable' };
    numeric = Number(normalized);
    if (!Number.isFinite(numeric)) return { minor: null, problem: 'unparseable' };
  } else {
    return { minor: null, problem: 'unparseable' };
  }

  const minor = Math.round(numeric * 10 ** currencyExponent(currency));
  if (!Number.isSafeInteger(minor)) return { minor: null, problem: 'unparseable' };
  return { minor, problem: null };
}

/** Formats minor units as a plain decimal string, e.g. 4560 USD -> "45.60". */
export function formatMinor(minor: number, currency: string): string {
  const exponent = currencyExponent(currency);
  const factor = 10 ** exponent;
  const sign = minor < 0 ? '-' : '';
  const abs = Math.abs(minor);
  const whole = Math.floor(abs / factor);
  if (exponent === 0) return `${sign}${whole}`;
  const fraction = String(abs % factor).padStart(exponent, '0');
  return `${sign}${whole}.${fraction}`;
}
