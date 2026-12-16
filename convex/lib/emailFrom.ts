/**
 * The sender on every system email.
 *
 * Set EMAIL_FROM on each Convex deployment to an address on a domain that is
 * verified in Resend. When it is missing we use SyncEstate's own default, never
 * a client's domain. The default domain must be verified in Resend before it
 * will deliver.
 */
export const DEFAULT_EMAIL_FROM = "SyncEstate <no-reply@layersyncai.com>";

export function emailFrom(env: string | undefined = process.env.EMAIL_FROM): string {
  const value = env?.trim();
  return value || DEFAULT_EMAIL_FROM;
}
