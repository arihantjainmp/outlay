/**
 * Deterministic OTP guard.
 *
 * Runs before any AI model is called. When an SMS is recognizably an OTP or
 * verification code, the pipeline records it as `not_transaction` without
 * sending the message to Clef-2 or any other model.
 *
 * Matching is intentionally conservative: an OTP keyword must either be near
 * a numeric code in the same sentence (excluding card/account/amount/date
 * references), or appear in an explicit OTP notification/instruction phrase.
 * A bare warning such as "Never share your OTP" never blocks a bank
 * transaction SMS.
 */

export type OtpGuardRule =
  | 'otp_keyword_with_code'
  | 'otp_notification'
  | 'otp_instruction'
  | 'otp_validity';

export interface OtpGuardMatch {
  rule: OtpGuardRule;
  /** Safe to persist/log: never contains the OTP code or any SMS content. */
  reason: string;
}

const OTP_KEYWORD_SOURCE = String.raw`(?:otps?|one[\s-]?time\s+(?:password|passcode|pin|code)|verification\s+(?:code|pin)|security\s+code|auth(?:entication)?\s+code|confirmation\s+code|login\s+code|sign[\s-]?in\s+code|passcode|2fa\s+code|two[\s-]?factor\s+code|dynamic\s+pin)`;

const OTP_KEYWORD_RE = new RegExp(`\\b${OTP_KEYWORD_SOURCE}\\b`, 'gi');
const OTP_CODE_RE = /(?:\d{3}[ -]\d{3}|\d{4,8})/g;

const RULE_REASONS: Record<OtpGuardRule, string> = {
  otp_keyword_with_code: 'OTP keyword near a numeric code',
  otp_notification: 'explicit OTP notification phrase',
  otp_instruction: 'explicit OTP instruction phrase',
  otp_validity: 'explicit OTP validity/expiry phrase',
};

/** A bare warning that mentions OTPs must not block a real transaction alert. */
const OTP_WARNING_BEFORE_RE =
  /(?:never|do not|don't|not|no)\s+(?:share|disclose|reveal|give|tell|forward|send|ask(?:s|ed)?(?:\s+for)?|request(?:s|ed)?|require(?:s|d)?)\b[^.!?\n]{0,35}$/i;
const OTP_NEGATED_AFTER_RE = /^\s*(?:is\s+|was\s+)?not\s+(?:required|needed|mandatory)\b/i;

const OTP_NOTIFICATION_PATTERNS: RegExp[] = [
  new RegExp(
    `\\byour\\s+(?:[\\w-]+\\s+){0,3}?${OTP_KEYWORD_SOURCE}\\s+(?:has\\s+been|was|is|will\\s+be)\\s+(?:sent|generated|created|issued|shared|dispatched|delivered|requested)\\b`,
    'i',
  ),
  new RegExp(
    `\\b(?:enter|submit|provide|type|input|use)\\s+(?:the\\s+|this\\s+|your\\s+)?${OTP_KEYWORD_SOURCE}\\b`,
    'i',
  ),
  new RegExp(
    `\\b${OTP_KEYWORD_SOURCE}\\s+(?:valid|expires?|validity|has\\s+expired|will\\s+expire)\\b`,
    'i',
  ),
];

function sentenceBounds(text: string, index: number): { start: number; end: number } {
  let start = index;
  while (start > 0 && !'.!?\n'.includes(text[start - 1])) start--;
  let end = index;
  while (end < text.length && !'.!?\n'.includes(text[end])) end++;
  return { start, end };
}

/**
 * Returns the numeric OTP-like codes in a sentence that are not obviously card
 * numbers, account numbers, references, amounts, or dates. We never need to
 * expose the code value; it is only used as evidence of OTP intent.
 */
function hasOtpCodeInSentence(text: string, lower: string, start: number, end: number): boolean {
  OTP_CODE_RE.lastIndex = start;
  let match: RegExpExecArray | null;
  while ((match = OTP_CODE_RE.exec(text)) !== null) {
    const index = match.index;
    if (index >= end) break;
    if (index < start) continue;
    const value = match[0];
    const beforeChar = index > 0 ? text[index - 1] : '';
    const afterChar = index + value.length < text.length ? text[index + value.length] : '';
    // Part of a longer alphanumeric token (reference/transaction ids, phone numbers).
    if (beforeChar && /[a-z0-9]/i.test(beforeChar)) continue;
    if (afterChar && /[a-z0-9]/i.test(afterChar)) continue;
    // Date or decimal fragments ("2026-12-29", "1234.56").
    if ((afterChar === '-' || afterChar === '/' || afterChar === '.') && /\d/.test(text[index + value.length + 1] ?? '')) {
      continue;
    }
    const before = lower.slice(Math.max(start, index - 32), index);
    // Card/account/reference identifiers and currency-attached amounts.
    if (
      /(?:card|cards|a\/c|acct|account|ending(?:\s+in)?|ref(?:erence)?|txn|utr|order|invoice|booking|id)\b[^.!?\n]{0,20}$/i.test(
        before,
      )
    ) {
      continue;
    }
    if (/(?:\$|€|£|₹|\b(?:usd|inr|eur|gbp|aud|cad|sgd|aed|jpy|chf|rs|rupees?|dollars?)\b)\s*$/i.test(before)) {
      continue;
    }
    return true;
  }
  return false;
}

/**
 * Detects OTP/verification-code messages deterministically. Returns null for
 * anything that is not clearly an OTP, so normal bank transactions still go to
 * the decision model.
 */
export function detectOtp(body: string): OtpGuardMatch | null {
  const text = body.normalize('NFKC');
  const lower = text.toLowerCase();

  OTP_KEYWORD_RE.lastIndex = 0;
  let keyword: RegExpExecArray | null;
  while ((keyword = OTP_KEYWORD_RE.exec(text)) !== null) {
    const keywordStart = keyword.index;
    const keywordEnd = keywordStart + keyword[0].length;
    const { start, end } = sentenceBounds(text, keywordStart);
    const beforeKeyword = lower.slice(Math.max(start, keywordStart - 50), keywordStart);
    const afterKeyword = lower.slice(keywordEnd, Math.min(end, keywordEnd + 40));
    if (OTP_WARNING_BEFORE_RE.test(beforeKeyword) || OTP_NEGATED_AFTER_RE.test(afterKeyword)) continue;
    if (hasOtpCodeInSentence(text, lower, start, end)) {
      return { rule: 'otp_keyword_with_code', reason: RULE_REASONS.otp_keyword_with_code };
    }
  }

  // Explicit no-code OTP phrases (e.g. "Your OTP has been sent", "Enter OTP").
  if (OTP_NOTIFICATION_PATTERNS[0].test(lower)) {
    return { rule: 'otp_notification', reason: RULE_REASONS.otp_notification };
  }
  if (OTP_NOTIFICATION_PATTERNS[1].test(lower)) {
    return { rule: 'otp_instruction', reason: RULE_REASONS.otp_instruction };
  }
  if (OTP_NOTIFICATION_PATTERNS[2].test(lower)) {
    return { rule: 'otp_validity', reason: RULE_REASONS.otp_validity };
  }
  return null;
}
