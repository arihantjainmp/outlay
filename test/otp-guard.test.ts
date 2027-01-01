import { describe, expect, it } from 'vitest';
import { detectOtp } from '../src/domain/otp-guard';

describe('deterministic OTP guard', () => {
  it.each([
    'Your OTP is 482913. Do not share it with anyone.',
    '482913 is your OTP for your USD 12.34 purchase at Corner Cafe.',
    'OTP: 123 456 valid for 5 minutes.',
    'Your one-time password is 987654. Never share it.',
    '123456 is your verification code for your payment of $45.60.',
    'Your login code: 884422',
    'Enter the OTP sent to your registered mobile number to complete the payment.',
    'Your OTP has been sent to your registered mobile number.',
    'Your security code will expire in 10 minutes.',
  ])('matches OTP message: %s', (body) => {
    const match = detectOtp(body);
    expect(match).not.toBeNull();
    expect(match?.reason).not.toMatch(/482913|123456|123 456|987654|884422/);
  });

  it('does not match transaction messages', () => {
    expect(detectOtp('Your card ending 1234 was charged $45.60 at Whole Foods on 2026-12-29.')).toBeNull();
    expect(
      detectOtp(
        'Bank alert: USD 45.60 debited from account 9876 for card ending 1234 at WHOLE FOODS MARKET on 2026-12-29.',
      ),
    ).toBeNull();
    expect(detectOtp('Your account 9876 was credited with INR 50000.00 salary from Acme Corp on 2026-12-28.')).toBeNull();
    expect(detectOtp('Your account balance is USD 1,200.50 as of 2026-12-30.')).toBeNull();
  });

  it('does not block transaction messages that merely warn about OTPs', () => {
    expect(
      detectOtp(
        'Your card ending 1234 was charged $45.60 at Whole Foods on 2026-12-29. Never share your OTP with anyone.',
      ),
    ).toBeNull();
    expect(
      detectOtp('TXN 99881: USD 45.60 debited. We never ask for your OTP or verification code.'),
    ).toBeNull();
    expect(detectOtp('OTP not required for this transaction. Card ending 1234 was charged $45.60.')).toBeNull();
  });

  it('does not treat promo codes or OTP-like digits in identifiers as OTPs', () => {
    expect(detectOtp('Use code 1234 to get 10% off your next purchase.')).toBeNull();
    expect(detectOtp('Your order 123456 has shipped and will arrive on 2026-12-31.')).toBeNull();
    expect(detectOtp('Reference TXN123456 for your payment of USD 45.60.')).toBeNull();
  });
});
