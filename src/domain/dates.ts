/**
 * Deterministic date parsing for API input and model output. All timestamps
 * are UTC epoch milliseconds.
 */

const MIN_TIMESTAMP = Date.UTC(2000, 0, 1);
const MAX_TIMESTAMP = Date.UTC(2100, 0, 1);

export interface ParsedDate {
  ms: number;
  dateOnly: boolean;
}

const DATE_ONLY = /^(\d{4})[-/](\d{2})[-/](\d{2})$/;
const DATE_TIME =
  /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:?\d{2})?$/;

function buildUtcDate(year: number, month: number, day: number): number | null {
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const ms = Date.UTC(year, month - 1, day);
  const d = new Date(ms);
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) return null;
  return ms;
}

/**
 * Parses the date portion of a model extraction. Accepts ISO 8601 date or
 * datetime strings (with optional timezone; missing timezone is UTC),
 * `YYYY/MM/DD`, and epoch seconds/milliseconds numbers.
 */
export function parseDateValue(value: unknown): ParsedDate | null {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    const ms = Math.abs(value) < 1e11 ? value * 1000 : value;
    if (!Number.isFinite(ms) || Math.abs(ms) > 8.64e15) return null;
    return { ms: Math.trunc(ms), dateOnly: false };
  }
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;

  const dateOnlyMatch = trimmed.match(DATE_ONLY);
  if (dateOnlyMatch) {
    const ms = buildUtcDate(Number(dateOnlyMatch[1]), Number(dateOnlyMatch[2]), Number(dateOnlyMatch[3]));
    return ms === null ? null : { ms, dateOnly: true };
  }

  const dt = trimmed.match(DATE_TIME);
  if (dt) {
    const year = Number(dt[1]);
    const month = Number(dt[2]);
    const day = Number(dt[3]);
    const hour = Number(dt[4]);
    const minute = Number(dt[5]);
    const second = dt[6] ? Number(dt[6]) : 0;
    if (hour > 23 || minute > 59 || second > 59) return null;
    const dateMs = buildUtcDate(year, month, day);
    if (dateMs === null) return null;
    const millis = dt[7] ? Number(dt[7].padEnd(3, '0')) : 0;
    let offsetMinutes = 0;
    const tz = dt[8];
    if (tz && tz !== 'Z') {
      const sign = tz.startsWith('-') ? -1 : 1;
      const digits = tz.slice(1).replace(':', '');
      const offsetHours = Number(digits.slice(0, 2));
      const offsetMins = Number(digits.slice(2, 4));
      if (offsetHours > 14 || offsetMins > 59) return null;
      offsetMinutes = sign * (offsetHours * 60 + offsetMins);
    }
    return {
      ms: dateMs + hour * 3_600_000 + minute * 60_000 + second * 1000 + millis - offsetMinutes * 60_000,
      dateOnly: false,
    };
  }

  return null;
}

/**
 * Parses an API timestamp: ISO 8601 string or epoch milliseconds number.
 * Returns null when invalid or outside the supported 2000-2100 range.
 */
export function parseTimestampInput(value: unknown): number | null {
  let ms: number;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    ms = value;
  } else if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    ms = Date.parse(trimmed);
    if (!Number.isFinite(ms)) return null;
  } else {
    return null;
  }
  ms = Math.trunc(ms);
  if (ms < MIN_TIMESTAMP || ms >= MAX_TIMESTAMP) return null;
  return ms;
}

const DATE_ONLY_QUERY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Parses a date/datetime filter value. Date-only values resolve to UTC
 * midnight; with `endOfDay`, to the last millisecond of that UTC day.
 */
export function parseFilterTime(value: string, endOfDay = false): number | null {
  const isDateOnly = DATE_ONLY_QUERY.test(value.trim());
  const parsed = parseDateValue(value);
  if (!parsed) return null;
  if (isDateOnly && endOfDay) return parsed.ms + 86_400_000 - 1;
  return parsed.ms;
}
