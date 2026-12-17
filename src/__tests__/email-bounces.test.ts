/**
 * Resend's delivery webhook: the signature check, reading the events, and
 * the email log (and SyncNotify message) moving to bounced or spam.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { FakeConvex } from "./helpers/fakeConvex";
import * as logs from "../../convex/logs";
import * as notifySend from "../../convex/notify/send";
import { nextEmailStatus, parseEmailEvent, signWebhook, verifyWebhook } from "../../convex/lib/resendWebhook";

const SECRET = `whsec_${Buffer.from("a-test-signing-secret-32-bytes!!").toString("base64")}`;
const now = Math.floor(Date.now() / 1000);

async function headers(body: string, ts = now, id = "msg_1") {
  return { id, timestamp: String(ts), signature: `v1,${await signWebhook(SECRET, id, String(ts), body)}` };
}

describe("Webhook signature", () => {
  const body = JSON.stringify({ type: "email.bounced", data: { email_id: "e1" } });

  it("matches the published Svix example", async () => {
    // From Svix's "verifying webhooks manually" docs.
    const sig = await signWebhook("whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw", "msg_p5jXN8AQM9LWM0D4loKWxJek", "1614265330", '{"test": 2432232314}');
    expect(sig).toBe("g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=");
  });

  it("accepts Resend's signature", async () => {
    expect(await verifyWebhook(SECRET, await headers(body), body, now)).toBeNull();
  });

  it("accepts it among several signatures, as after a secret rotation", async () => {
    const h = await headers(body);
    expect(await verifyWebhook(SECRET, { ...h, signature: `v1,bm90LWl0 ${h.signature}` }, body, now)).toBeNull();
  });

  it("refuses a changed body, a wrong secret, missing headers and an old timestamp", async () => {
    const h = await headers(body);
    expect(await verifyWebhook(SECRET, h, body.replace("e1", "e2"), now)).toMatch(/does not match/);
    const other = `whsec_${Buffer.from("another-secret-another-secret!!!").toString("base64")}`;
    expect(await verifyWebhook(other, h, body, now)).toMatch(/does not match/);
    expect(await verifyWebhook(SECRET, { ...h, signature: null }, body, now)).toMatch(/Missing/);
    const old = await headers(body, now - 600);
    expect(await verifyWebhook(SECRET, old, body, now)).toMatch(/too old/);
  });
});

describe("Reading events", () => {
  it("reads a bounce with its type and message", () => {
    const e = parseEmailEvent({
      type: "email.bounced",
      created_at: "2026-12-17T08:00:00.000Z",
      data: { email_id: "e1", to: ["tenant@example.com"], bounce: { type: "Permanent", subType: "General", message: "Mailbox does not exist" } },
    });
    expect(e).toEqual({
      kind: "bounced",
      messageId: "e1",
      bounceType: "Permanent",
      reason: "Bounced (Permanent, General): Mailbox does not exist",
      at: Date.parse("2026-12-17T08:00:00.000Z"),
    });
  });

  it("reads complaints, failures and suppressed sends", () => {
    expect(parseEmailEvent({ type: "email.complained", data: { email_id: "e2" } })?.kind).toBe("complained");
    expect(parseEmailEvent({ type: "email.failed", data: { email_id: "e3", failed: { reason: "invalid from" } } })).toMatchObject({ kind: "failed", reason: "Resend could not send it: invalid from" });
    expect(parseEmailEvent({ type: "email.suppressed", data: { email_id: "e4" } })?.kind).toBe("bounced");
  });

  it("ignores other events and bodies without an email id", () => {
    expect(parseEmailEvent({ type: "email.delivered", data: { email_id: "e1" } })).toBeNull();
    expect(parseEmailEvent({ type: "email.bounced", data: {} })).toBeNull();
    expect(parseEmailEvent("nonsense")).toBeNull();
  });

  it("never moves an email back to sent, and a complaint outranks a bounce", () => {
    expect(nextEmailStatus("sent", "bounced")).toBe("bounced");
    expect(nextEmailStatus("bounced", "failed")).toBe("bounced");
    expect(nextEmailStatus("bounced", "complained")).toBe("complained");
    expect(nextEmailStatus("complained", "bounced")).toBe("complained");
  });
});

describe("Email logs follow the webhook", () => {
  let t: FakeConvex;
  let org: string;
  beforeEach(async () => {
    t = new FakeConvex();
    org = await t.db.insert("organizations", { name: "Agency", slug: "a", createdAt: 1, updatedAt: 1 });
  });

  const logEmail = (messageId: string, extra: Record<string, unknown> = {}) =>
    t.db.insert("emailLogs", { to: "tenant@example.com", from: "x@y.co", subject: "Your invoice", kind: "stay_rent_invoice", status: "sent", messageId, orgId: org, createdAt: 1, ...extra });

  it("marks the email bounced with the reason, and repeats change nothing", async () => {
    const id = await logEmail("e1");
    const event = { messageId: "e1", kind: "bounced", reason: "Bounced (Permanent): no such mailbox", bounceType: "Permanent", at: 123 };
    expect(await t.mutation(logs.applyEmailEvent, event)).toEqual({ matched: 1 });
    await t.mutation(logs.applyEmailEvent, event);
    const row = (await t.db.get(id))!;
    expect(row.status).toBe("bounced");
    expect(row.error).toBe("Bounced (Permanent): no such mailbox");
    expect(row.bounceType).toBe("Permanent");
    expect(row.eventAt).toBe(123);
  });

  it("leaves emails it has no log of alone", async () => {
    const id = await logEmail("e1");
    expect(await t.mutation(logs.applyEmailEvent, { messageId: "other", kind: "bounced", reason: "x", at: 1 })).toEqual({ matched: 0 });
    expect((await t.db.get(id))!.status).toBe("sent");
  });

  it("marks the SyncNotify message too, and the sender does not set it back to sent", async () => {
    const user = await t.db.insert("users", { name: "Dana", email: "d@x.co", role: "admin", isActive: true, orgId: org, createdAt: 1, updatedAt: 1 });
    const msg = await t.db.insert("notifyMessages", {
      orgId: org,
      channel: "email",
      to: "tenant@example.com",
      name: "Tenant",
      body: "Hello",
      status: "queued",
      source: "notify",
      kind: "campaign",
      createdByUserId: user,
      createdAt: 1,
    });
    await logEmail("e9", { kind: "notify_campaign", relatedType: "notifyMessage", relatedId: msg });
    await t.mutation(logs.applyEmailEvent, { messageId: "e9", kind: "complained", reason: "The person marked this email as spam", at: 5 });
    expect((await t.db.get(msg))!.status).toBe("complained");
    // The send finishing after the webhook arrived keeps the complaint.
    await t.mutation(notifySend.markResult, { messageId: msg, status: "sent" });
    expect((await t.db.get(msg))!.status).toBe("complained");
  });
});
