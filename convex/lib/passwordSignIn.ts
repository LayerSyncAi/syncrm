/**
 * Shared pieces of the password sign-in (convex/auth.ts, convex/authPassword.ts).
 * Kept free of Convex server imports so the tests can use them directly.
 */

/** Convex Auth's id for the Password provider; password accounts are stored under it. */
export const PASSWORD_PROVIDER_ID = "password";

/** Failed passwords allowed per account per hour (Convex Auth's default). */
export const MAX_FAILED_SIGN_INS_PER_HOUR = 10;

const HOUR_MS = 60 * 60 * 1000;

/**
 * Attempts an account has left now. They refill evenly over the hour since
 * the last failure, up to the maximum: the same rule as Convex Auth, so the
 * `authRateLimits` rows it wrote before keep their meaning.
 */
export function attemptsLeftNow(
  limit: { attemptsLeft: number; lastAttemptTime: number } | null,
  now: number
): number {
  if (limit === null) return MAX_FAILED_SIGN_INS_PER_HOUR;
  const elapsed = Math.max(0, now - limit.lastAttemptTime);
  const refill = (elapsed * MAX_FAILED_SIGN_INS_PER_HOUR) / HOUR_MS;
  return Math.min(MAX_FAILED_SIGN_INS_PER_HOUR, limit.attemptsLeft + refill);
}

/** True when the account may not try another password yet. */
export function isRateLimited(
  limit: { attemptsLeft: number; lastAttemptTime: number },
  now: number
): boolean {
  return attemptsLeftNow(limit, now) < 1;
}
