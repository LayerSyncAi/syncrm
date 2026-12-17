/**
 * Rent invoices: every SyncStay charge is billed on an invoice the tenant is
 * emailed (BRD Stay ST-20). This adds what staff and tenants were missing:
 *  - View, download and resend any invoice (Finance > Invoices, the lease
 *    page and the tenant portal share one layout, invoiceDocument data);
 *  - a delivery log per invoice, from the email log;
 *  - Upcoming: rent the daily job will raise in the next weeks, with a
 *    preview, and "send now" to raise and email a batch early (e.g. all of
 *    January in December) without changing the agency's lead days.
 */
import { ConvexError, v } from "convex/values";
import { internalMutation, mutation, query, MutationCtx, QueryCtx } from "../_generated/server";
import { internal } from "../_generated/api";
import { Doc, Id } from "../_generated/dataModel";
import { requireStay, requireLeaseEditor, StayAccess } from "./access";
import { requireFinance } from "../finance/core";
import {
  dateLabel,
  formatAmount,
  invoiceLabel,
  outstanding,
  periodLabel,
  todayIn,
  upcomingRentCharges,
} from "./ledger";
import { agencyOf, allocateInvoiceNumber, canSeeLease, chainAccount, getSettings, leaseChain, leaseLabels, stayAudit } from "./shared";
import { insertCharge } from "./money";
import { invoiceEmail, queueEmail } from "./emails";
import { hasChargeForPeriod } from "./jobs";

type Ctx = QueryCtx | MutationCtx;

/** The longest look ahead the Upcoming view offers. */
export const MAX_UPCOMING_DAYS = 62;
/** Invoices raised per "send now" call; the page sends bigger batches in parts. */
export const SEND_BATCH = 100;

export type InvoiceDelivery = { at: number; to: string; status: "sent" | "failed" | "not_sent" | "bounced" | "complained"; error?: string };

/** Everything one invoice shows, for the screen and the PDF. */
export async function invoiceData(ctx: Ctx, charge: Doc<"stayCharges">, lease: Doc<"stayLeases">, org: Doc<"organizations">) {
  const settings = await getSettings(ctx, org._id);
  const label = (await leaseLabels(ctx, [lease]))(lease);
  return {
    _id: charge._id,
    number: invoiceLabel(charge),
    hasNumber: !!charge.invoiceNumber,
    issuedOn: todayIn(settings.timezone, charge.createdAt),
    dueDate: charge.dueDate,
    period: charge.period ? periodLabel(charge.period, true) : null,
    description: charge.description,
    kind: charge.kind,
    status: charge.status,
    currency: charge.currency,
    amount: charge.amount,
    paid: charge.amountPaid,
    outstanding: outstanding(charge),
    tenantName: label.tenantName,
    tenantEmail: label.tenantEmail,
    propertyName: label.propertyName,
    propertyAddress: label.propertyAddress,
    unitLabel: label.unitLabel,
    leaseId: lease._id,
    agency: { ...agencyOf(org), vatNumber: org.vatNumber ?? "" },
  };
}

/** Each time the invoice email went out (or failed), newest first. */
async function deliveries(ctx: Ctx, chargeId: Id<"stayCharges">): Promise<InvoiceDelivery[]> {
  const logs = await ctx.db
    .query("emailLogs")
    .withIndex("by_related", (q) => q.eq("relatedType", "stayCharge").eq("relatedId", chargeId))
    .take(50);
  return logs
    .filter((l) => l.kind === "stay_rent_invoice")
    .sort((a, b) => b.createdAt - a.createdAt)
    .map((l) => ({
      at: l.createdAt,
      to: l.to,
      // dev_logged: no email provider was set up, so nothing left the system.
      status: l.status === "dev_logged" ? ("not_sent" as const) : l.status,
      error: l.error,
    }));
}

/**
 * A charge staff may open: Stay users who can see its lease, or the finance
 * director and accounts (Finance > Invoices).
 */
async function staffCharge(ctx: Ctx, chargeId: Id<"stayCharges">) {
  const charge = await ctx.db.get(chargeId);
  if (!charge) throw new ConvexError("Invoice not found");
  const lease = await ctx.db.get(charge.leaseId);
  let stay: StayAccess | null = null;
  try {
    stay = await requireStay(ctx);
  } catch {
    stay = null;
  }
  if (stay && lease && charge.orgId === stay.orgId && canSeeLease(stay, lease)) {
    return { charge, lease, org: stay.org, user: stay.user, canResend: stay.canEditLeases || stay.seesAll };
  }
  const fin = await requireFinance(ctx);
  if (!fin.isStaff || !lease || charge.orgId !== fin.orgId) throw new ConvexError("Invoice not found");
  return { charge, lease, org: fin.org, user: fin.user, canResend: true };
}

/** One invoice for staff, with its delivery log. */
export const get = query({
  args: { chargeId: v.id("stayCharges") },
  handler: async (ctx, args) => {
    const { charge, lease, org, canResend } = await staffCharge(ctx, args.chargeId);
    return {
      ...(await invoiceData(ctx, charge, lease, org)),
      deliveries: await deliveries(ctx, charge._id),
      canResend: canResend && charge.status !== "cancelled",
    };
  },
});

/** Email the invoice to the tenant now, again. */
export async function emailInvoice(
  ctx: MutationCtx,
  org: Doc<"organizations">,
  charge: Doc<"stayCharges">,
  lease: Doc<"stayLeases">,
  triggeredByUserId?: Id<"users">
): Promise<boolean> {
  const settings = await getSettings(ctx, org._id);
  const today = todayIn(settings.timezone);
  const label = (await leaseLabels(ctx, [lease]))(lease);
  if (!label.tenantEmail) return false;
  const acc = await chainAccount(ctx, await leaseChain(ctx, lease), today);
  const queued = await queueEmail(
    ctx,
    org._id,
    invoiceEmail({
      agency: agencyOf(org),
      to: label.tenantEmail,
      tenantName: label.tenantName,
      invoiceNumber: charge.invoiceNumber,
      issued: dateLabel(todayIn(settings.timezone, charge.createdAt)),
      period: charge.period ? periodLabel(charge.period, true) : charge.description,
      dueDate: dateLabel(charge.dueDate),
      // What is still to pay; a charge already settled (say from credit) says so
      // instead of asking for the full amount again.
      amount: formatAmount(outstanding(charge) || charge.amount, charge.currency),
      paidInFull: outstanding(charge) === 0,
      property: `${label.propertyName}, ${label.unitLabel}`,
      balance: formatAmount(acc.balance, charge.currency),
      chargeId: charge._id,
    }),
    triggeredByUserId
  );
  if (queued) await ctx.db.patch(charge._id, { invoiceEmailedAt: Date.now() });
  return queued;
}

export const resend = mutation({
  args: { chargeId: v.id("stayCharges") },
  handler: async (ctx, args) => {
    const { charge, lease, org, user, canResend } = await staffCharge(ctx, args.chargeId);
    if (!canResend) throw new ConvexError("Your role cannot send invoices");
    if (charge.status === "cancelled") throw new ConvexError("This invoice was cancelled");
    const sent = await emailInvoice(ctx, org, charge, lease, user._id);
    if (!sent) throw new ConvexError("The tenant has no email address. Add one to their contact first.");
    return { to: (await leaseLabels(ctx, [lease]))(lease).tenantEmail };
  },
});

/** Rent the daily job will raise in the next `days` days, not raised yet. */
export const upcoming = query({
  args: { days: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const access = await requireStay(ctx);
    const days = Math.min(Math.max(1, Math.round(args.days ?? 30)), MAX_UPCOMING_DAYS);
    const settings = await getSettings(ctx, access.orgId);
    const today = todayIn(settings.timezone);
    const leases = (
      await ctx.db
        .query("stayLeases")
        .withIndex("by_org_status", (q) => q.eq("orgId", access.orgId).eq("status", "active"))
        .collect()
    ).filter((l) => canSeeLease(access, l));
    const label = await leaseLabels(ctx, leases);
    const rows = [];
    for (const lease of leases) {
      const enteredOn = lease.renewedFromLeaseId ? undefined : todayIn(settings.timezone, lease.createdAt);
      for (const due of upcomingRentCharges(lease, today, days, settings.invoiceLeadDays, enteredOn)) {
        if (await hasChargeForPeriod(ctx, lease, due.period)) continue;
        const lab = label(lease);
        rows.push({
          leaseId: lease._id,
          period: due.period,
          periodLabel: periodLabel(due.period, true),
          dueDate: due.dueDate,
          raiseOn: due.raiseOn,
          amount: due.amount,
          currency: lease.currency,
          tenantName: lab.tenantName,
          tenantEmail: lab.tenantEmail,
          propertyName: lab.propertyName,
          unitLabel: lab.unitLabel,
        });
      }
    }
    return {
      today,
      days,
      leadDays: settings.invoiceLeadDays,
      canSend: access.canEditLeases,
      agency: { ...agencyOf(access.org), vatNumber: access.org.vatNumber ?? "" },
      rows: rows.sort((a, b) => (a.dueDate === b.dueDate ? a.tenantName.localeCompare(b.tenantName) : a.dueDate < b.dueDate ? -1 : 1)),
    };
  },
});

/**
 * Raise and email these upcoming rent invoices now. Each item must still be
 * upcoming (not raised meanwhile); those that aren't are skipped and counted.
 */
export const sendNow = mutation({
  args: { items: v.array(v.object({ leaseId: v.id("stayLeases"), period: v.string() })) },
  handler: async (ctx, args) => {
    const access = await requireStay(ctx);
    requireLeaseEditor(access);
    if (args.items.length > SEND_BATCH) throw new ConvexError(`Send at most ${SEND_BATCH} invoices at a time`);
    const settings = await getSettings(ctx, access.orgId);
    const today = todayIn(settings.timezone);
    let raised = 0;
    let emailed = 0;
    let skipped = 0;
    for (const item of args.items) {
      const lease = await ctx.db.get(item.leaseId);
      if (!lease || lease.status !== "active" || !canSeeLease(access, lease)) {
        skipped++;
        continue;
      }
      const enteredOn = lease.renewedFromLeaseId ? undefined : todayIn(settings.timezone, lease.createdAt);
      const due = upcomingRentCharges(lease, today, MAX_UPCOMING_DAYS, settings.invoiceLeadDays, enteredOn).find(
        (d) => d.period === item.period
      );
      if (!due || (await hasChargeForPeriod(ctx, lease, due.period))) {
        skipped++;
        continue;
      }
      const chargeId = await insertCharge(ctx, lease, {
        kind: "rent",
        description: `Rent ${periodLabel(due.period)}`,
        amount: due.amount,
        dueDate: due.dueDate,
        period: due.period,
        createdByUserId: access.user._id,
      });
      raised++;
      const charge = (await ctx.db.get(chargeId))!;
      const fresh = (await ctx.db.get(lease._id))!;
      if (await emailInvoice(ctx, access.org, charge, fresh, access.user._id)) emailed++;
    }
    if (raised) {
      await stayAudit(ctx, access, {
        action: "stay.invoices_send_now",
        description: `Raised and sent ${raised} rent invoice${raised === 1 ? "" : "s"} early (${emailed} emailed)`,
        targetType: "organization",
        targetId: access.orgId,
        metadata: { raised, emailed, skipped },
      });
    }
    return { raised, emailed, skipped };
  },
});

/**
 * Give invoice numbers to charges raised before numbering existed, oldest
 * first, in each agency's own sequence. Safe to run again: numbered charges
 * are skipped. Run once after deploying:
 *   npx convex run stay/invoices:backfillInvoiceNumbers --prod
 */
export const backfillInvoiceNumbers = internalMutation({
  args: { orgId: v.optional(v.id("organizations")), cursor: v.optional(v.union(v.string(), v.null())) },
  handler: async (ctx, args) => {
    if (!args.orgId) {
      const orgs = await ctx.db.query("organizations").collect();
      for (const org of orgs) {
        await ctx.scheduler.runAfter(0, internal.stay.invoices.backfillInvoiceNumbers, { orgId: org._id, cursor: null });
      }
      return { scheduled: orgs.length };
    }
    const orgId = args.orgId;
    const page = await ctx.db
      .query("stayCharges")
      .withIndex("by_org", (q) => q.eq("orgId", orgId))
      .paginate({ numItems: 200, cursor: args.cursor ?? null });
    let numbered = 0;
    for (const c of page.page.sort((a, b) => a.createdAt - b.createdAt)) {
      if (c.invoiceNumber) continue;
      await ctx.db.patch(c._id, { invoiceNumber: await allocateInvoiceNumber(ctx, orgId) });
      numbered++;
    }
    if (!page.isDone) {
      await ctx.scheduler.runAfter(0, internal.stay.invoices.backfillInvoiceNumbers, { orgId, cursor: page.continueCursor });
    }
    return { numbered, isDone: page.isDone };
  },
});
