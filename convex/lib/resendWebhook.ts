/**
 * Resend delivery webhooks: checking the signature and reading the event.
 *
 * Resend signs each webhook the Svix way. The headers carry an id, a unix
 * timestamp and one or more "v1,<base64 HMAC-SHA256>" signatures of
 * `${id}.${timestamp}.${body}`, keyed with the endpoint's signing secret
 * ("whsec_" + base64). Plain Web Crypto, so it runs in Convex's default
 * runtime without a package.
 */

/** Events older or newer than this are refused, so a captured request cannot be replayed later. */
export const WEBHOOK_TOLERANCE_SECONDS = 5 * 60;

export type WebhookHeaders = { id: string | null; timestamp: string | null; signature: string | null };

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** The base64 HMAC-SHA256 Svix expects for this body. */
export async function signWebhook(secret: string, id: string, timestamp: string, body: string): Promise<string> {
  const keyBytes = base64ToBytes(secret.startsWith("whsec_") ? secret.slice("whsec_".length) : secret);
  const key = await crypto.subtle.importKey("raw", keyBytes as BufferSource, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${id}.${timestamp}.${body}`));
  return bytesToBase64(new Uint8Array(mac));
}

/**
 * Whether the request really came from Resend. Returns a reason when not,
 * null when it checks out.
 */
export async function verifyWebhook(secret: string, headers: WebhookHeaders, body: string, nowSeconds = Math.floor(Date.now() / 1000)): Promise<string | null> {
  const { id, timestamp, signature } = headers;
  if (!id || !timestamp || !signature) return "Missing signature headers";
  const ts = Number(timestamp);
  if (!Number.isFinite(ts)) return "Bad timestamp";
  if (Math.abs(nowSeconds - ts) > WEBHOOK_TOLERANCE_SECONDS) return "Timestamp too old or too new";
  let expected: string;
  try {
    expected = await signWebhook(secret, id, timestamp, body);
  } catch {
    return "The signing secret is not valid base64";
  }
  const given = signature
    .split(" ")
    .map((part) => part.trim())
    .filter((part) => part.startsWith("v1,"))
    .map((part) => part.slice(3));
  return given.some((sig) => sameText(sig, expected)) ? null : "Signature does not match";
}

/** What a delivery event means for our email log. */
export type EmailEventKind = "bounced" | "complained" | "failed";

export type EmailEvent = {
  kind: EmailEventKind;
  /** Resend's email id: the messageId we logged when sending. */
  messageId: string;
  /** Plain words for the log, e.g. "Bounced (Permanent, Suppressed): mailbox does not exist". */
  reason: string;
  /** Resend's bounce type, e.g. "Permanent" or "Transient". */
  bounceType?: string;
  at: number;
};

const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);

/**
 * Read a Resend webhook body. Only the events that mean the email did not
 * reach the person are returned; anything else (sent, delivered, opened,
 * delayed) gives null and is acknowledged without change.
 */
export function parseEmailEvent(body: unknown): EmailEvent | null {
  if (!body || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  const type = str(b.type);
  const data = (b.data && typeof b.data === "object" ? b.data : {}) as Record<string, unknown>;
  const messageId = str(data.email_id);
  if (!type || !messageId) return null;
  const parsedAt = Date.parse(str(b.created_at) ?? "");
  const at = Number.isFinite(parsedAt) ? parsedAt : Date.now();

  if (type === "email.bounced") {
    const bounce = (data.bounce && typeof data.bounce === "object" ? data.bounce : {}) as Record<string, unknown>;
    const bounceType = str(bounce.type);
    const subType = str(bounce.subType) ?? str(bounce.sub_type);
    const detail = [bounceType, subType].filter(Boolean).join(", ");
    const message = str(bounce.message);
    return {
      kind: "bounced",
      messageId,
      bounceType,
      reason: `Bounced${detail ? ` (${detail})` : ""}${message ? `: ${message}` : ""}`,
      at,
    };
  }
  if (type === "email.suppressed") {
    // Resend did not send it: the address bounced or complained before.
    return { kind: "bounced", messageId, bounceType: "Suppressed", reason: "Not sent: this address bounced or complained before", at };
  }
  if (type === "email.complained") {
    return { kind: "complained", messageId, reason: "The person marked this email as spam", at };
  }
  if (type === "email.failed") {
    const failed = (data.failed && typeof data.failed === "object" ? data.failed : {}) as Record<string, unknown>;
    const why = str(failed.reason);
    return { kind: "failed", messageId, reason: `Resend could not send it${why ? `: ${why}` : ""}`, at };
  }
  return null;
}

/**
 * The status an email log row moves to. A complaint outranks a bounce, a
 * bounce outranks a failure, and nothing moves a row back to "sent".
 */
const RANK: Record<string, number> = { dev_logged: 0, sent: 1, failed: 2, bounced: 3, complained: 4 };

export function nextEmailStatus<S extends string>(current: S, event: EmailEventKind): S | EmailEventKind {
  return (RANK[event] ?? 0) > (RANK[current] ?? 0) ? event : current;
}
