import { httpRouter } from "convex/server";
import { ConvexError } from "convex/values";
import { auth } from "./auth";
import { httpAction } from "./_generated/server";
import { internal } from "./_generated/api";
import { parseEmailEvent, verifyWebhook } from "./lib/resendWebhook";

const http = httpRouter();

auth.addHttpRoutes(http);

/*
 * Public "Get in touch" endpoint for layersyncai.com (and any other LayerSync
 * marketing site). The browser posts { name, phone, site, interest, page, cta }
 * and then opens WhatsApp; see convex/websiteEnquiries.ts.
 *
 * The form is public, so any origin may post. Sites send the body as
 * text/plain so the browser skips the CORS preflight and a keepalive request
 * survives the tab switching to WhatsApp.
 */
const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Access-Control-Max-Age": "86400",
};

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
  });
}

const str = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);

http.route({
  path: "/website-enquiry",
  method: "OPTIONS",
  handler: httpAction(async () => new Response(null, { status: 204, headers: CORS_HEADERS })),
});

http.route({
  path: "/website-enquiry",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const text = await request.text();
    if (text.length > 4000) return json(413, { ok: false, error: "Too large" });

    let body: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(text);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
      body = parsed as Record<string, unknown>;
    } catch {
      return json(400, { ok: false, error: "Send JSON" });
    }

    const site = str(body.site) === "syncestate" ? "syncestate" : "layersync";
    try {
      await ctx.runMutation(internal.websiteEnquiries.record, {
        name: str(body.name) ?? "",
        phone: str(body.phone) ?? "",
        site,
        interest: str(body.interest),
        page: str(body.page),
        cta: str(body.cta),
      });
    } catch (error) {
      const message = error instanceof ConvexError ? String(error.data) : "Could not save";
      const status = /rate limit/i.test(error instanceof Error ? error.message : "") ? 429 : 400;
      return json(status, { ok: false, error: message });
    }
    return json(200, { ok: true });
  }),
});

/*
 * Resend's delivery webhook: bounces, spam complaints and failed sends, so
 * the email logs stop showing them as sent. Set up in the Resend dashboard
 * (Webhooks -> Add endpoint) with this URL on the deployment's .convex.site
 * host and the email.bounced, email.complained, email.failed (and, where
 * offered, email.suppressed) events; its signing secret goes in the
 * RESEND_WEBHOOK_SECRET environment variable. Without the secret every call
 * is refused, so nothing unsigned is ever trusted.
 */
http.route({
  path: "/resend-webhook",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const secret = process.env.RESEND_WEBHOOK_SECRET;
    if (!secret) return new Response("Webhook secret not set", { status: 503 });
    const body = await request.text();
    if (body.length > 256_000) return new Response("Too large", { status: 413 });
    const problem = await verifyWebhook(
      secret,
      {
        id: request.headers.get("svix-id"),
        timestamp: request.headers.get("svix-timestamp"),
        signature: request.headers.get("svix-signature"),
      },
      body
    );
    if (problem) return new Response(problem, { status: 401 });
    let parsed: unknown;
    try {
      parsed = JSON.parse(body);
    } catch {
      return new Response("Send JSON", { status: 400 });
    }
    const event = parseEmailEvent(parsed);
    // Other events (sent, delivered, opened) need nothing from us.
    if (event) await ctx.runMutation(internal.logs.applyEmailEvent, event);
    return new Response(null, { status: 204 });
  }),
});

export default http;
