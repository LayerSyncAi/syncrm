/**
 * The public address of the web app, for links in emails and notifications.
 *
 * Set SITE_URL on every Convex deployment (Convex Auth needs it too). If it
 * is missing we fall back to the current production address rather than
 * localhost, so a link in a real email never points at someone's laptop.
 */
export const FALLBACK_SITE_URL = "https://syncrm.vercel.app";

export function siteUrl(env: string | undefined = process.env.SITE_URL): string {
  const value = env?.trim();
  return (value || FALLBACK_SITE_URL).replace(/\/+$/, "");
}
