/**
 * Developments and stand sales on payment plans (Finance BRD 5.10).
 *
 * A development says who holds the money: the developer (our client, or the
 * agency is the developer) or the agency, in trust, for a developer it sells
 * for. A sale carries the buyer's plan. Payments are allocated oldest
 * instalment first, and the sale keeps paid to date, balance, overdue and
 * next due up to date for lists and reminders.
 *
 * Works with SyncDev, SyncFinance or both:
 *  - With Finance, a payment is a ledger receipt (trust, commission, payouts).
 *  - Without it, SyncDev records the payment itself (devPayments). Finance
 *    can bring those in later (finance/posting:bringInDevPayments).
 *
 * Late-payment interest is set per development or on the sale's payment
 * plan. Staff charge it, or the daily job does once a month when the plan
 * says so (1.4).
 */
import { ConvexError, v } from "convex/values";
import { internalMutation, mutation, query, MutationCtx, QueryCtx } from "../_generated/server";
import { internal } from "../_generated/api";
import { Doc, Id } from "../_generated/dataModel";
import { agencyOf, allocateReceiptNumber, todayForOrg } from "../stay/shared";
import { dateLabel, formatAmount, isValidDate, isValidPeriod } from "../stay/ledger";
import { getSettings, nextNumber } from "../finance/core";
import { buildPlan, monthlyInterest, pickReminder, planState, round2, standRemindersDue } from "../finance/lib";
import { finCurrency, finMethod } from "../schemas/finance";
import { documentEmail, queueDocumentEmail } from "../finance/emails";
import { standStatementDocument } from "../finance/documents";
import { postFullyPaidCommission, postStandReceipt, postStandRefund } from "../finance/posting";
import { queueMessage } from "../notify/send";
import { orgModules } from "../lib/modules";
import { recordAudit } from "../logs";
import { SalesAccess, canSeeSale, devAudit, getDevelopment, requireManage, requireSales } from "./access";
import { availabilityStale, effectiveStatus, isExternal } from "./lib";
import { capitalOf, milestonesReached, overdueBeyondGrace, type PlanTerms } from "./planLib";
import { logStandEvent } from "./events";
import { notifyStandChange, notifyStandsChange, onSaleCancelled, onStandReleased, onStandSold, recordAgentCommission, reverseAgentCommission, reverseAllAgentCommission } from "./crm";
import { capitalShare } from "./planLib";
import { userLabel } from "../stay/shared";

type Ctx = QueryCtx | MutationCtx;

async function getSale(ctx: Ctx, orgId: Id<"organizations">, id: Id<"finStands">) {
  const s = await ctx.db.get(id);
  if (!s || s.orgId !== orgId) throw new ConvexError("Sale not found");
  return s;
}

/**
 * Every payment and refund on a sale, from both places a payment can live:
 * Finance receipts and SyncDev's own records. A Dev payment brought into
 * Finance is counted once, as the Finance receipt.
 */
async function moneyOn(ctx: Ctx, standId: Id<"finStands">) {
  const txs = await ctx.db
    .query("finTransactions")
    .withIndex("by_stand", (q) => q.eq("standId", standId))
    .collect();
  const payments: Array<{ _id: string; source: "finance" | "dev"; date: string; number: string; method: string; reference: string; amount: number; reversed: boolean; isReversal: boolean }> = [];
  const refunds: Array<{ _id: string; source: "finance" | "dev"; date: string; number: string; amount: number }> = [];
  for (const t of txs) {
    if (t.kind !== "receipt" && t.kind !== "payment") continue;
    const lines = await ctx.db
      .query("finLines")
      .withIndex("by_tx", (q) => q.eq("txId", t._id))
      .collect();
    const moved = round2(lines.filter((l) => l.accountId).reduce((a, l) => a + l.amount, 0));
    if (t.kind === "receipt") {
      payments.push({ _id: t._id, source: "finance", date: t.date, number: t.number ?? "", method: t.method ?? "", reference: t.reference ?? "", amount: moved, reversed: !!t.reversedAt, isReversal: !!t.reversalOfId });
    } else {
      refunds.push({ _id: t._id, source: "finance", date: t.date, number: t.number ?? "", amount: -moved });
    }
  }
  const devPays = await ctx.db
    .query("devPayments")
    .withIndex("by_stand", (q) => q.eq("standId", standId))
    .collect();
  for (const p of devPays) {
    if (p.finTxId) continue;
    if (p.kind === "receipt") {
      payments.push({ _id: p._id, source: "dev", date: p.date, number: p.number, method: p.method, reference: p.reference ?? "", amount: p.reversedAt ? 0 : p.amount, reversed: !!p.reversedAt, isReversal: false });
    } else if (!p.reversedAt) {
      refunds.push({ _id: p._id, source: "dev", date: p.date, number: p.number, amount: p.amount });
    }
  }
  // By date, then receipt number, so a day's payments read in the order taken.
  const byDate = (a: { date: string; number: string }, b: { date: string; number: string }) =>
    a.date < b.date ? -1 : a.date > b.date ? 1 : a.number.localeCompare(b.number, undefined, { numeric: true });
  payments.sort(byDate);
  refunds.sort(byDate);
  const received = round2(payments.reduce((a, p) => a + p.amount, 0));
  const refunded = round2(refunds.reduce((a, r) => a + r.amount, 0));
  return { payments, refunds, received, refunded };
}

/** Capital paid so far: money allocated oldest row first, less plan interest and fees. */
function capitalPaid(schedule: Doc<"finStands">["schedule"], paid: number): number {
  const rows = planState(schedule, paid, "9999-12-31").rows;
  return round2(rows.reduce((a, r) => a + (r.kind === "fee" || r.kind === "interest" ? 0 : r.interest ? (r.paid * (r.amount - r.interest)) / r.amount : r.paid), 0));
}

/** A cancelled sale owes nothing: no balance, nothing overdue, nothing next. */
function cancelledState<T extends { balance: number; overdue: number; nextDueDate?: string; nextDueAmount?: number }>(status: string, st: T): T {
  return status === "cancelled" ? { ...st, balance: 0, overdue: 0, nextDueDate: undefined, nextDueAmount: undefined } : st;
}

/** FN-91: re-allocate everything paid and store the result on the sale. */
export async function recomputeStand(ctx: MutationCtx, standId: Id<"finStands">) {
  const s = await ctx.db.get(standId);
  if (!s) return null;
  const today = await todayForOrg(ctx, s.orgId);
  const paid = round2(s.openingPaid + (await moneyOn(ctx, s._id)).received);
  const st = cancelledState(s.status, planState(s.schedule, paid, today));
  await ctx.db.patch(s._id, {
    paidToDate: st.paidToDate,
    balance: st.balance,
    overdue: st.overdue,
    nextDueDate: st.nextDueDate,
    nextDueAmount: st.nextDueAmount,
    status: s.status === "cancelled" ? "cancelled" : st.balance <= 0 ? "paid" : "active",
    updatedAt: Date.now(),
  });
  return st;
}

// ── Developments ─────────────────────────────────────────────────────

const developmentArgs = {
  name: v.string(),
  location: v.optional(v.string()),
  notes: v.optional(v.string()),
  developerContactId: v.optional(v.id("contacts")),
  // Blank when the agency is the developer: its own name is used.
  developerName: v.optional(v.string()),
  developerEmail: v.optional(v.string()),
  moneyHeldBy: v.union(v.literal("developer"), v.literal("agency_trust")),
  commissionPct: v.optional(v.number()),
  commissionTiming: v.optional(v.union(v.literal("each_payment"), v.literal("fully_paid"))),
  interestPctPerMonth: v.optional(v.number()),
  currency: finCurrency,
  developerPhone: v.optional(v.string()),
  vatInclusive: v.optional(v.boolean()),
  servicing: v.optional(v.string()),
  titleStatus: v.optional(v.string()),
  availabilityStaleHours: v.optional(v.number()),
};

type DevelopmentInput = {
  name: string;
  location?: string;
  notes?: string;
  developerContactId?: Id<"contacts">;
  developerName?: string;
  developerEmail?: string;
  moneyHeldBy: "developer" | "agency_trust";
  commissionPct?: number;
  commissionTiming?: "each_payment" | "fully_paid";
  interestPctPerMonth?: number;
  currency: "USD" | "ZiG";
  developerPhone?: string;
  vatInclusive?: boolean;
  servicing?: string;
  titleStatus?: string;
  availabilityStaleHours?: number;
};

function cleanDevelopment(a: DevelopmentInput, org: Doc<"organizations">) {
  const name = a.name.trim();
  if (!name) throw new ConvexError("Name the development");
  const commissionPct = a.commissionPct ?? 0;
  if (!(commissionPct >= 0 && commissionPct <= 100)) throw new ConvexError("Commission must be between 0 and 100%");
  if (a.interestPctPerMonth !== undefined && !(a.interestPctPerMonth >= 0 && a.interestPctPerMonth <= 20)) {
    throw new ConvexError("Interest must be between 0 and 20% a month");
  }
  if (a.availabilityStaleHours !== undefined && !(a.availabilityStaleHours >= 1 && a.availabilityStaleHours <= 24 * 14)) {
    throw new ConvexError("Availability can go out of date after 1 hour to 14 days");
  }
  return {
    name,
    location: a.location?.trim() || undefined,
    notes: a.notes?.trim() || undefined,
    developerContactId: a.developerContactId,
    developerName: a.developerName?.trim() || org.name,
    developerEmail: a.developerEmail?.trim() || undefined,
    moneyHeldBy: a.moneyHeldBy,
    commissionPct,
    commissionTiming: a.commissionTiming ?? ("each_payment" as const),
    interestPctPerMonth: a.interestPctPerMonth || undefined,
    currency: a.currency,
    developerPhone: a.developerPhone?.trim() || undefined,
    vatInclusive: a.vatInclusive,
    servicing: a.servicing?.trim() || undefined,
    titleStatus: a.titleStatus?.trim() || undefined,
    availabilityStaleHours: a.availabilityStaleHours,
  };
}

export const createDevelopment = mutation({
  args: developmentArgs,
  handler: async (ctx, args) => {
    const access = await requireSales(ctx);
    requireManage(access);
    const fields = cleanDevelopment(args, access.org);
    const now = Date.now();
    const id = await ctx.db.insert("finDevelopments", { ...fields, isActive: true, orgId: access.orgId, createdAt: now, updatedAt: now });
    await devAudit(ctx, access, { action: "dev.development_create", description: `Added development ${fields.name}`, targetType: "finDevelopment", targetId: id });
    return id;
  },
});

export const updateDevelopment = mutation({
  args: { developmentId: v.id("finDevelopments"), isActive: v.boolean(), ...developmentArgs },
  handler: async (ctx, args) => {
    const access = await requireSales(ctx);
    requireManage(access);
    const d = await getDevelopment(ctx, access.orgId, args.developmentId);
    const { developmentId, isActive, ...rest } = args;
    void developmentId;
    const fields = cleanDevelopment(rest, access.org);
    // Currency and who holds the money decide where past payments went.
    const sold = await ctx.db
      .query("finStands")
      .withIndex("by_development", (q) => q.eq("developmentId", d._id))
      .first();
    if (sold && (fields.currency !== d.currency || fields.moneyHeldBy !== d.moneyHeldBy)) {
      throw new ConvexError("This development has sales. Its currency and who holds the money can no longer change.");
    }
    await ctx.db.patch(d._id, { ...fields, isActive, updatedAt: Date.now() });
    await devAudit(ctx, access, { action: "dev.development_update", description: `Updated development ${fields.name}`, targetType: "finDevelopment", targetId: d._id });
  },
});

/**
 * Archive a development (5.3): it leaves the lists and keeps its sales.
 * Delete is only for one with no sales at all, cancelled ones included.
 */
export const archiveDevelopment = mutation({
  args: { developmentId: v.id("finDevelopments"), archived: v.boolean() },
  handler: async (ctx, args) => {
    const access = await requireSales(ctx);
    requireManage(access);
    const d = await getDevelopment(ctx, access.orgId, args.developmentId);
    await ctx.db.patch(d._id, { archivedAt: args.archived ? Date.now() : undefined, isActive: args.archived ? false : d.isActive, updatedAt: Date.now() });
    await devAudit(ctx, access, {
      action: args.archived ? "dev.development_archive" : "dev.development_restore",
      description: `${args.archived ? "Archived" : "Restored"} development ${d.name}`,
      targetType: "finDevelopment",
      targetId: d._id,
    });
  },
});

export const deleteDevelopment = mutation({
  args: { developmentId: v.id("finDevelopments") },
  handler: async (ctx, args) => {
    const access = await requireSales(ctx);
    requireManage(access);
    const d = await getDevelopment(ctx, access.orgId, args.developmentId);
    const sale = await ctx.db
      .query("finStands")
      .withIndex("by_development", (q) => q.eq("developmentId", d._id))
      .first();
    if (sale) throw new ConvexError("This development has sales. Archive it instead.");
    const posted = (await ctx.db.query("finTransactions").withIndex("by_org", (q) => q.eq("orgId", access.orgId)).collect()).some((t) => t.developmentId === d._id);
    if (posted) throw new ConvexError("This development has money recorded against it. Archive it instead.");
    for (const st of await ctx.db.query("devStands").withIndex("by_development", (q) => q.eq("developmentId", d._id)).collect()) await ctx.db.delete(st._id);
    for (const i of await ctx.db.query("devStandInterests").withIndex("by_development", (q) => q.eq("developmentId", d._id)).collect()) await ctx.db.delete(i._id);
    for (const i of await ctx.db.query("devStandImports").withIndex("by_development", (q) => q.eq("developmentId", d._id)).collect()) await ctx.db.delete(i._id);
    for (const f of d.planFiles ?? []) await ctx.storage.delete(f.storageId);
    // Stand leads that wanted this development want any development now.
    for (const l of await ctx.db.query("leads").withIndex("by_org", (q) => q.eq("orgId", access.orgId)).collect()) {
      if (l.standPrefs?.developmentId === d._id) await ctx.db.patch(l._id, { standPrefs: { ...l.standPrefs, developmentId: undefined } });
    }
    for (const e of await ctx.db.query("devStandEvents").withIndex("by_development", (q) => q.eq("developmentId", d._id)).collect()) await ctx.db.delete(e._id);
    for (const p of await ctx.db.query("devPlans").withIndex("by_org", (q) => q.eq("orgId", access.orgId)).collect()) {
      if (p.developmentIds.includes(d._id)) await ctx.db.patch(p._id, { developmentIds: p.developmentIds.filter((x) => x !== d._id) });
    }
    await ctx.db.delete(d._id);
    await devAudit(ctx, access, { action: "dev.development_delete", description: `Deleted development ${d.name}`, targetType: "finDevelopment", targetId: d._id });
  },
});

/** Developments with their inventory and money at a glance. */
export const listDevelopments = query({
  args: { includeArchived: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    const access = await requireSales(ctx);
    const devs = (
      await ctx.db
        .query("finDevelopments")
        .withIndex("by_org", (q) => q.eq("orgId", access.orgId))
        .collect()
    ).filter((d) => args.includeArchived || !d.archivedAt);
    const today = await todayForOrg(ctx, access.orgId);
    const now = Date.now();
    const out = [];
    for (const d of devs) {
      const [sales, stands] = await Promise.all([
        ctx.db.query("finStands").withIndex("by_development", (q) => q.eq("developmentId", d._id)).collect(),
        ctx.db.query("devStands").withIndex("by_development", (q) => q.eq("developmentId", d._id)).collect(),
      ]);
      const live = sales.filter((s) => s.status !== "cancelled");
      out.push({
        ...d,
        stands: stands.length,
        // A reservation past its date counts as available, as on the grid.
        available: stands.filter((s) => effectiveStatus(s, today) === "available").length,
        reserved: stands.filter((s) => effectiveStatus(s, today) === "reserved").length,
        // Stands other people have (2.1), counted apart from our sales.
        others: stands.filter((s) => isExternal(effectiveStatus(s, today))).length,
        sold: live.length,
        archived: !!d.archivedAt,
        availabilityStale: availabilityStale(d.availabilityConfirmedAt, now, d.availabilityStaleHours ?? 24),
        contracted: round2(live.reduce((s, x) => s + x.price, 0)),
        collected: round2(live.reduce((s, x) => s + x.paidToDate, 0)),
        outstanding: round2(live.reduce((s, x) => s + x.balance, 0)),
        overdue: round2(live.reduce((s, x) => s + x.overdue, 0)),
        overdueBuyers: live.filter((s) => s.overdue > 0).length,
      });
    }
    return out.sort((a, b) => Number(b.isActive) - Number(a.isActive) || a.name.localeCompare(b.name));
  },
});

// ── Sales (buyer plans) ──────────────────────────────────────────────

/**
 * Create a sale. Keeps the inventory in step whichever screen it came from:
 * the stand is marked sold, and added to the inventory if it was not there.
 */
export async function insertStand(
  ctx: MutationCtx,
  access: { user: Doc<"users">; orgId: Id<"organizations"> },
  args: {
    developmentId: Id<"finDevelopments">;
    standNumber: string;
    buyerContactId?: Id<"contacts">;
    buyerName: string;
    buyerEmail?: string;
    buyerPhone?: string;
    price: number;
    schedule: Array<{ dueDate: string; amount: number; label: string; kind?: "plan" | "fee" | "interest"; interest?: number }>;
    openingPaid?: number;
    importId?: Id<"finImports">;
    plan?: PlanTerms;
    planId?: Id<"devPlans">;
    agentUserId?: Id<"users">;
    leadId?: Id<"leads">;
  }
): Promise<Id<"finStands">> {
  const dev = await getDevelopment(ctx, access.orgId, args.developmentId);
  const standNumber = args.standNumber.trim();
  if (!standNumber) throw new ConvexError("Enter the stand number");
  const price = round2(args.price);
  if (!(price > 0)) throw new ConvexError("Price must be more than zero");
  if (!args.schedule.length) throw new ConvexError("Add the payment plan");
  for (const r of args.schedule) {
    if (!isValidDate(r.dueDate)) throw new ConvexError("Each instalment needs a valid due date");
    if (!(r.amount > 0)) throw new ConvexError("Each instalment needs an amount");
  }
  for (const r of args.schedule) {
    if (r.interest !== undefined && !(r.interest >= 0 && r.interest < r.amount)) throw new ConvexError("An instalment's interest must be less than the instalment");
  }
  // The plan pays off the price; plan interest and fees come on top (1.3).
  const planTotal = capitalOf(args.schedule);
  if (planTotal !== price) throw new ConvexError(`The plan adds up to ${formatAmount(planTotal, dev.currency)}, not the price ${formatAmount(price, dev.currency)}`);
  const sales = await ctx.db
    .query("finStands")
    .withIndex("by_development", (q) => q.eq("developmentId", dev._id))
    .collect();
  if (sales.some((s) => s.status !== "cancelled" && s.standNumber.toLowerCase() === standNumber.toLowerCase())) {
    throw new ConvexError(`Stand ${standNumber} is already sold in ${dev.name}`);
  }
  let buyerName = args.buyerName.trim();
  let buyerEmail = args.buyerEmail?.trim() || undefined;
  let buyerPhone = args.buyerPhone?.trim() || undefined;
  if (args.buyerContactId) {
    const c = await ctx.db.get(args.buyerContactId);
    if (!c || c.orgId !== access.orgId) throw new ConvexError("Buyer not found");
    buyerName = buyerName || c.name;
    buyerEmail = buyerEmail ?? c.email ?? undefined;
    buyerPhone = buyerPhone ?? c.phone ?? undefined;
  }
  if (!buyerName) throw new ConvexError("Enter the buyer's name");
  const now = Date.now();
  const id = await ctx.db.insert("finStands", {
    orgId: access.orgId,
    developmentId: dev._id,
    standNumber,
    buyerContactId: args.buyerContactId,
    buyerName,
    buyerEmail,
    buyerPhone,
    currency: dev.currency,
    price,
    schedule: args.schedule.map((r) => ({
      dueDate: r.dueDate,
      amount: round2(r.amount),
      label: r.label.trim() || (r.kind === "fee" ? "Fee" : "Instalment"),
      kind: r.kind ?? ("plan" as const),
      ...(r.interest ? { interest: round2(r.interest) } : {}),
    })),
    plan: args.plan,
    planId: args.planId,
    agentUserId: args.agentUserId ?? access.user._id,
    leadId: args.leadId,
    openingPaid: round2(args.openingPaid ?? 0),
    paidToDate: 0,
    balance: price,
    overdue: 0,
    status: "active",
    remindersSent: [],
    importId: args.importId,
    createdByUserId: access.user._id,
    createdAt: now,
    updatedAt: now,
  });
  // The inventory stand: sold, linked both ways.
  const inventory = (
    await ctx.db
      .query("devStands")
      .withIndex("by_development", (q) => q.eq("developmentId", dev._id))
      .collect()
  ).find((s) => s.number.toLowerCase() === standNumber.toLowerCase());
  let devStandId = inventory?._id;
  if (inventory) {
    await ctx.db.patch(inventory._id, { status: "sold", saleId: id, reservedFor: undefined, external: undefined, updatedAt: now });
    await logStandEvent(ctx, access.user, inventory, "sold", { from: inventory.status, to: "sold", note: `To ${buyerName} for ${formatAmount(price, dev.currency)}` });
  } else {
    devStandId = await ctx.db.insert("devStands", { orgId: access.orgId, developmentId: dev._id, number: standNumber, price, status: "sold", saleId: id, createdAt: now, updatedAt: now });
    await logStandEvent(ctx, access.user, { _id: devStandId, orgId: access.orgId, developmentId: dev._id }, "sold", { to: "sold", note: `To ${buyerName} for ${formatAmount(price, dev.currency)}` });
  }
  await ctx.db.patch(id, { devStandId });
  await recomputeStand(ctx, id);
  // The SynCRM deal is Won (3.3).
  await onStandSold(ctx, access.orgId, { leadId: args.leadId, _id: id, price, currency: dev.currency, standNumber });
  return id;
}

/**
 * A buyer as a Hub contact, so the CRM, Notify and statements all know them.
 * Matches an existing contact by phone or email before creating one.
 */
export async function upsertBuyer(
  ctx: MutationCtx,
  access: { user: Doc<"users">; orgId: Id<"organizations"> },
  b: { contactId?: Id<"contacts">; name: string; email?: string; phone?: string }
): Promise<Id<"contacts"> | undefined> {
  if (b.contactId) {
    // Only a contact in this agency.
    const c = await ctx.db.get(b.contactId);
    if (!c || c.orgId !== access.orgId) throw new ConvexError("Contact not found");
    return c._id;
  }
  const name = b.name.trim();
  if (!name) return undefined;
  const email = b.email?.trim().toLowerCase();
  const phoneDigits = b.phone?.replace(/\D/g, "") ?? "";
  const contacts = await ctx.db
    .query("contacts")
    .withIndex("by_org", (q) => q.eq("orgId", access.orgId))
    .collect();
  const match = contacts.find(
    (c) => (email && c.email?.trim().toLowerCase() === email) || (phoneDigits.length >= 9 && (c.normalizedPhone ?? c.phone?.replace(/\D/g, "") ?? "").endsWith(phoneDigits.slice(-9)))
  );
  if (match) return match._id;
  const now = Date.now();
  return ctx.db.insert("contacts", {
    name,
    email: b.email?.trim() || undefined,
    phone: b.phone?.trim() || undefined,
    normalizedPhone: phoneDigits || undefined,
    isBuyerTenant: false,
    entityKind: "individual",
    ownerUserIds: [access.user._id],
    createdByUserId: access.user._id,
    orgId: access.orgId,
    createdAt: now,
    updatedAt: now,
  });
}

const planArg = v.optional(v.object({ deposit: v.number(), depositDue: v.string(), count: v.number(), firstDue: v.string() }));
const scheduleArg = v.optional(v.array(v.object({ dueDate: v.string(), amount: v.number(), label: v.string() })));

export const createStand = mutation({
  args: {
    developmentId: v.id("finDevelopments"),
    standNumber: v.string(),
    buyerContactId: v.optional(v.id("contacts")),
    buyerName: v.string(),
    buyerEmail: v.optional(v.string()),
    buyerPhone: v.optional(v.string()),
    price: v.number(),
    // Either an even plan...
    plan: planArg,
    // ...or rows typed in.
    schedule: scheduleArg,
  },
  handler: async (ctx, args) => {
    const access = await requireSales(ctx);
    requireManage(access);
    const { plan, schedule, ...rest } = args;
    // A typed-in sale on a stand of someone else's needs the stand freed first.
    const inv = (await ctx.db.query("devStands").withIndex("by_development", (q) => q.eq("developmentId", args.developmentId)).collect()).find(
      (x) => x.number.toLowerCase() === args.standNumber.trim().toLowerCase()
    );
    const today = await todayForOrg(ctx, access.orgId);
    if (inv && isExternal(effectiveStatus(inv, today))) throw new ConvexError(`Stand ${inv.number} is marked as someone else's. Set it to Available first.`);
    const rows = schedule ?? (plan ? buildPlan(args.price, plan.deposit, plan.depositDue, plan.count, plan.firstDue) : []);
    const buyerContactId = await upsertBuyer(ctx, access, { contactId: args.buyerContactId, name: args.buyerName, email: args.buyerEmail, phone: args.buyerPhone });
    const id = await insertStand(ctx, access, { ...rest, buyerContactId, schedule: rows });
    await devAudit(ctx, access, { action: "dev.sale_create", description: `Stand ${args.standNumber.trim()} sold to ${args.buyerName.trim()}`, targetType: "finStand", targetId: id });
    return id;
  },
});

/** Mark a sale cancelled and put its stand back on the market. */
export async function cancelSale(ctx: MutationCtx, s: Doc<"finStands">, user: Doc<"users"> | null = null, reason?: string) {
  await ctx.db.patch(s._id, { status: "cancelled", updatedAt: Date.now() });
  await recomputeStand(ctx, s._id);
  if (s.devStandId) {
    const stand = await ctx.db.get(s.devStandId);
    if (stand && stand.saleId === s._id) {
      await ctx.db.patch(stand._id, { status: "available", saleId: undefined, updatedAt: Date.now() });
      await logStandEvent(ctx, user, stand, "sale_cancelled", { from: "sold", to: "available", note: [`${s.buyerName}`, reason].filter(Boolean).join(": ") });
      await notifyStandChange(ctx, stand, "available");
    }
  }
  await onSaleCancelled(ctx, s);
  // Commission not yet paid to the agent on a sale that fell through.
  await reverseAllAgentCommission(ctx, s._id);
}

/** Cancel a sale. The stand goes back on the market; what was paid can be refunded. */
export const cancelStand = mutation({
  args: { standId: v.id("finStands"), reason: v.string() },
  handler: async (ctx, args) => {
    const access = await requireSales(ctx);
    requireManage(access);
    const s = await getSale(ctx, access.orgId, args.standId);
    if (s.status === "cancelled") throw new ConvexError("This sale is already cancelled");
    const reason = args.reason.trim();
    if (!reason) throw new ConvexError("Give a reason");
    await cancelSale(ctx, s, access.user, reason);
    await devAudit(ctx, access, { action: "dev.sale_cancel", description: `Cancelled stand ${s.standNumber} (${s.buyerName}): ${reason}`, targetType: "finStand", targetId: s._id });
  },
});

const methodArgs = {
  date: v.string(),
  amount: v.number(),
  method: finMethod,
  // Only with SyncFinance: the bank or cash account.
  accountId: v.optional(v.id("finAccounts")),
  reference: v.optional(v.string()),
};

/**
 * FN-97: pay back what a buyer paid on a cancelled sale. With Finance it
 * comes out of the ledger the money went into; without, it is recorded here.
 */
export const refundStand = mutation({
  args: { standId: v.id("finStands"), ...methodArgs },
  handler: async (ctx, args) => {
    const access = await requireSales(ctx);
    requireManage(access);
    const s = await getSale(ctx, access.orgId, args.standId);
    if (s.status !== "cancelled") throw new ConvexError("Cancel the sale before refunding the buyer");
    const dev = await getDevelopment(ctx, access.orgId, s.developmentId);
    const amount = round2(args.amount);
    if (!(amount > 0)) throw new ConvexError("Amount must be more than zero");
    if (!isValidDate(args.date)) throw new ConvexError("Enter a valid date");
    const money = await moneyOn(ctx, s._id);
    const available = round2(money.received - money.refunded);
    if (amount > available) throw new ConvexError(`Only ${formatAmount(available, s.currency)} received since go-live can be refunded`);
    const number = await nextNumber(ctx, access.orgId, "payment");
    if (access.financeOn) {
      await postStandRefund(ctx, access, s, dev, { ...args, amount, number });
    } else {
      await ctx.db.insert("devPayments", {
        orgId: access.orgId,
        standId: s._id,
        kind: "refund",
        number,
        date: args.date,
        amount,
        currency: s.currency,
        method: args.method,
        reference: args.reference?.trim() || undefined,
        createdByUserId: access.user._id,
        createdAt: Date.now(),
      });
    }
    await devAudit(ctx, access, {
      action: "dev.sale_refund",
      description: `${number}: refunded ${formatAmount(amount, s.currency)} to ${s.buyerName} (stand ${s.standNumber})`,
      targetType: "finStand",
      targetId: s._id,
      targetLabel: number,
    });
    return { number };
  },
});

/**
 * FN-90: take a payment on a sale. With SyncFinance it is a ledger receipt
 * (trust, commission); without, SyncDev records it. Either way it gets the
 * agency's next receipt number and the buyer an updated statement.
 */
export const receivePayment = mutation({
  args: { standId: v.id("finStands"), ...methodArgs, emailStatement: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    const access = await requireSales(ctx);
    requireManage(access);
    const s = await getSale(ctx, access.orgId, args.standId);
    if (s.status === "cancelled") throw new ConvexError("This sale is cancelled");
    const dev = await getDevelopment(ctx, access.orgId, s.developmentId);
    const amount = round2(args.amount);
    if (!(amount > 0)) throw new ConvexError("Amount must be more than zero");
    if (!isValidDate(args.date)) throw new ConvexError("Enter a valid date");
    if (args.date > (await todayForOrg(ctx, access.orgId))) throw new ConvexError("The date cannot be in the future");
    const number = await allocateReceiptNumber(ctx, access.orgId);
    let txId: Id<"finTransactions"> | undefined;
    if (access.financeOn) {
      txId = (await postStandReceipt(ctx, access, s, dev, { ...args, amount, number })).txId;
    } else {
      await ctx.db.insert("devPayments", {
        orgId: access.orgId,
        standId: s._id,
        kind: "receipt",
        number,
        date: args.date,
        amount,
        currency: s.currency,
        method: args.method,
        reference: args.reference?.trim() || undefined,
        createdByUserId: access.user._id,
        createdAt: Date.now(),
      });
    }
    const st = await recomputeStand(ctx, s._id);
    // The agent's share of the agency's commission (3.5), as the agency earns it.
    if (dev.commissionPct > 0) {
      if (dev.commissionTiming === "each_payment") {
        const base = capitalShare(s.schedule, s.paidToDate, amount, { includePlanInterest: !!s.plan?.commissionOnInterest });
        await recordAgentCommission(ctx, s, dev, { date: args.date, reference: number, base });
      } else if (st && st.balance <= 0) {
        // Earned once; again only if the earlier one was reversed or taken back.
        const rows = await ctx.db.query("devAgentCommissions").withIndex("by_sale", (q) => q.eq("saleId", s._id)).collect();
        const done = rows.some((r) => r.reference === "fully paid" && r.status !== "reversed" && !rows.some((x) => x.takesBackId === r._id));
        if (!done) await recordAgentCommission(ctx, s, dev, { date: args.date, reference: "fully paid", base: s.price });
      }
    }
    // Commission earned once the stand is fully paid: on the full price.
    if (access.financeOn && dev.moneyHeldBy === "agency_trust" && dev.commissionTiming === "fully_paid" && st && st.balance <= 0 && !s.commissionMoved) {
      await postFullyPaidCommission(ctx, access, s, dev, args.date);
      await ctx.db.patch(s._id, { commissionMoved: true });
    }
    await devAudit(ctx, access, {
      action: "dev.payment",
      description: `Receipt ${number}: ${formatAmount(amount, s.currency)} for stand ${s.standNumber} from ${s.buyerName}`,
      targetType: "finStand",
      targetId: s._id,
      targetLabel: number,
    });
    if (args.emailStatement !== false) await emailStatement(ctx, access, s._id);
    // The ledger receipt, when SyncFinance posted it.
    return { number, txId };
  },
});

/** Reverse a payment SyncDev recorded (Finance receipts are reversed in Finance). */
export const reverseDevPayment = mutation({
  args: { paymentId: v.id("devPayments"), reason: v.string() },
  handler: async (ctx, args) => {
    const access = await requireSales(ctx);
    if (!access.canReverse) throw new ConvexError("Only a director or accounts can reverse a payment");
    const p = await ctx.db.get(args.paymentId);
    if (!p || p.orgId !== access.orgId) throw new ConvexError("Payment not found");
    if (p.reversedAt) throw new ConvexError("Already reversed");
    if (p.finTxId) throw new ConvexError("This payment is now in SyncFinance. Reverse it there.");
    const reason = args.reason.trim();
    if (!reason) throw new ConvexError("Give a reason");
    await ctx.db.patch(p._id, { reversedAt: Date.now(), reversedByUserId: access.user._id, reverseReason: reason });
    await recomputeStand(ctx, p.standId);
    await reverseAgentCommission(ctx, p.standId, p.number);
    await devAudit(ctx, access, { action: "dev.payment_reverse", description: `Reversed ${p.number}: ${reason}`, targetType: "devPayment", targetId: p._id, targetLabel: p.number });
  },
});

/** Every buyer on a plan, with what they paid and owe. */
export const listStands = query({
  args: { developmentId: v.optional(v.id("finDevelopments")), overdueOnly: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    const access = await requireSales(ctx);
    const rows = args.developmentId
      ? await ctx.db
          .query("finStands")
          .withIndex("by_development", (q) => q.eq("developmentId", args.developmentId!))
          .collect()
      : await ctx.db
          .query("finStands")
          .withIndex("by_org", (q) => q.eq("orgId", access.orgId))
          .collect();
    const devs = new Map((await ctx.db.query("finDevelopments").withIndex("by_org", (q) => q.eq("orgId", access.orgId)).collect()).map((d) => [d._id as string, d]));
    const users = new Map((await ctx.db.query("users").withIndex("by_org", (q) => q.eq("orgId", access.orgId)).collect()).map((u) => [u._id as string, u]));
    return rows
      // An agent sees their own buyers only (5.1).
      .filter((s) => s.orgId === access.orgId && (!args.overdueOnly || s.overdue > 0) && canSeeSale(access, s))
      .map((s) => ({
        _id: s._id,
        developmentId: s.developmentId,
        development: devs.get(s.developmentId)?.name ?? "",
        standNumber: s.standNumber,
        buyerName: s.buyerName,
        buyerEmail: s.buyerEmail ?? "",
        buyerPhone: s.buyerPhone ?? "",
        currency: s.currency,
        price: s.price,
        interest: round2(s.schedule.filter((r) => r.kind === "interest").reduce((t, r) => t + r.amount, 0)),
        paidToDate: s.paidToDate,
        balance: s.balance,
        overdue: s.overdue,
        nextDueDate: s.nextDueDate ?? null,
        nextDueAmount: s.nextDueAmount ?? null,
        status: s.status,
        agentName: userLabel(users.get((s.agentUserId ?? s.createdByUserId) as string)),
        planName: s.plan?.name ?? "",
      }))
      .sort((a, b) => b.overdue - a.overdue || a.buyerName.localeCompare(b.buyerName));
  },
});

/** FN-94: the buyer statement, plan and payment history. */
async function statementData(ctx: Ctx, access: { orgId: Id<"organizations">; org: Doc<"organizations"> }, s: Doc<"finStands">) {
  const dev = await getDevelopment(ctx, access.orgId, s.developmentId);
  const today = await todayForOrg(ctx, access.orgId);
  const money = await moneyOn(ctx, s._id);
  const paid = round2(s.openingPaid + money.received);
  const st = cancelledState(s.status, planState(s.schedule, paid, today));
  const deposit = s.schedule.find((r) => r.label.toLowerCase() === "deposit")?.amount ?? 0;
  return {
    agency: { ...agencyOf(access.org), vatNumber: access.org.vatNumber ?? "" },
    stand: { _id: s._id, standNumber: s.standNumber, status: s.status, currency: s.currency, price: s.price, deposit, openingPaid: s.openingPaid, devStandId: s.devStandId ?? null },
    // The late-payment rate that applies to this sale: its plan's, else the development's.
    development: { _id: dev._id, name: dev.name, developerName: dev.developerName, moneyHeldBy: dev.moneyHeldBy, interestPctPerMonth: lateRate(s, dev) },
    buyer: { name: s.buyerName, email: s.buyerEmail ?? "", phone: s.buyerPhone ?? "", contactId: s.buyerContactId ?? null },
    interest: round2(s.schedule.filter((r) => r.kind === "interest").reduce((a, r) => a + r.amount, 0)),
    // The plan as signed (1.2) and its interest and fees (1.3).
    plan: s.plan ?? null,
    planInterest: round2(s.schedule.reduce((a, r) => a + (r.interest ?? 0), 0)),
    fees: round2(s.schedule.filter((r) => r.kind === "fee").reduce((a, r) => a + r.amount, 0)),
    milestones: s.plan ? milestonesReached(s.plan.milestones, capitalPaid(s.schedule, paid), s.price) : [],
    interestReversals: s.interestReversals ?? [],
    agentName: userLabel(await ctx.db.get(s.agentUserId ?? s.createdByUserId)),
    today,
    ...st,
    payments: money.payments,
    refunds: money.refunds,
    // Received since go-live and not yet paid back (FN-97).
    refundable: round2(Math.max(0, money.received - money.refunded)),
  };
}

export const getStandStatement = query({
  args: { standId: v.id("finStands") },
  handler: async (ctx, args) => {
    const access = await requireSales(ctx);
    const s = await ctx.db.get(args.standId);
    if (!s || s.orgId !== access.orgId || !canSeeSale(access, s)) return null;
    return {
      ...(await statementData(ctx, access, s)),
      role: { canManage: access.canManage, canReverse: access.canReverse, financeOn: access.financeOn, devOn: access.devOn },
    };
  },
});

async function emailStatement(ctx: MutationCtx, access: Pick<SalesAccess, "orgId" | "org" | "user">, standId: Id<"finStands">) {
  const s = await getSale(ctx, access.orgId, standId);
  if (!s.buyerEmail) return false;
  const d = await statementData(ctx, access, s);
  const c = s.currency;
  return queueDocumentEmail(
    ctx,
    access.orgId,
    documentEmail({
      agency: agencyOf(access.org),
      to: s.buyerEmail,
      name: s.buyerName,
      subject: `Statement for stand ${s.standNumber}, ${d.development.name}`,
      intro: `Here is the latest statement for stand ${s.standNumber} in ${d.development.name}.`,
      lines: {
        head: ["Date", "Receipt", "Amount"],
        body: d.payments.filter((p) => !p.reversed).map((p) => [dateLabel(p.date), p.number, formatAmount(p.amount, c)]),
      },
      items: [
        ["Price", formatAmount(s.price, c)],
        ...(d.interest > 0 ? ([["Interest charged", formatAmount(d.interest, c)]] as Array<[string, string]>) : []),
        ["Paid to date", formatAmount(d.paidToDate, c)],
        ["Balance", formatAmount(d.balance, c)],
        ["Overdue", formatAmount(d.overdue, c)],
        ...(d.nextDueDate ? ([["Next payment", `${formatAmount(d.nextDueAmount ?? 0, c)} on ${dateLabel(d.nextDueDate)}`]] as Array<[string, string]>) : []),
      ],
      kind: "dev_stand_statement",
      relatedType: "finStand",
      relatedId: s._id,
    }),
    standStatementDocument({ ...d, payments: d.payments.filter((p) => !p.reversed) }),
    access.user._id
  );
}

export const emailStandStatement = mutation({
  args: { standId: v.id("finStands") },
  handler: async (ctx, args) => {
    const access = await requireSales(ctx);
    const sale = await getSale(ctx, access.orgId, args.standId);
    if (!canSeeSale(access, sale)) throw new ConvexError("This buyer is another agent's");
    if (!(await emailStatement(ctx, access, args.standId))) throw new ConvexError("The buyer has no email address");
  },
});

/** The late-payment rate on a sale: its plan's, else its development's. */
function lateRate(s: Doc<"finStands">, d: Doc<"finDevelopments">): number {
  return s.plan?.overdueRatePctPerMonth ?? d.interestPctPerMonth ?? 0;
}

/**
 * One month's late-payment interest on one sale, added as its own row.
 * Skips amounts still inside the plan's grace period. Returns the amount.
 */
async function chargeInterestOn(ctx: MutationCtx, s: Doc<"finStands">, d: Doc<"finDevelopments">, month: string, today: string): Promise<number> {
  const rate = lateRate(s, d);
  if (!(rate > 0) || s.status !== "active" || (s.interestMonths ?? []).includes(month)) return 0;
  const st = await recomputeStand(ctx, s._id);
  if (!st) return 0;
  const base = overdueBeyondGrace(st.rows, today, s.plan?.graceDays ?? 0);
  const amount = monthlyInterest(base, rate);
  if (!(amount > 0)) return 0;
  const fresh = (await ctx.db.get(s._id))!;
  await ctx.db.patch(s._id, {
    schedule: [...fresh.schedule, { dueDate: today, amount, label: `Interest ${month} (${rate}% on overdue)`, kind: "interest" as const }],
    interestMonths: [...(fresh.interestMonths ?? []), month],
  });
  await recomputeStand(ctx, s._id);
  return amount;
}

/**
 * Charge one month's interest on every overdue plan that charges interest,
 * by the sale's plan or its development. Once per sale per month; dated today.
 */
export const chargeInterest = mutation({
  args: { month: v.string(), developmentId: v.optional(v.id("finDevelopments")) },
  handler: async (ctx, args) => {
    const access = await requireSales(ctx);
    requireManage(access);
    if (!isValidPeriod(args.month)) throw new ConvexError("Pick a month");
    const today = await todayForOrg(ctx, access.orgId);
    const devs = (await ctx.db.query("finDevelopments").withIndex("by_org", (q) => q.eq("orgId", access.orgId)).collect()).filter(
      (d) => !args.developmentId || d._id === args.developmentId
    );
    let charged = 0;
    let total = 0;
    for (const d of devs) {
      const sales = await ctx.db
        .query("finStands")
        .withIndex("by_development", (q) => q.eq("developmentId", d._id))
        .collect();
      for (const s of sales) {
        const amount = await chargeInterestOn(ctx, s, d, args.month, today);
        if (!(amount > 0)) continue;
        charged++;
        total = round2(total + amount);
      }
    }
    await devAudit(ctx, access, {
      action: "dev.interest",
      description: `Charged interest for ${args.month} on ${charged} overdue plans`,
      targetType: "organization",
      targetId: access.orgId,
      metadata: { charged, total },
    });
    return { charged };
  },
});

/** Take a late-payment interest charge off a sale, with the reason (1.4). The month is not charged again. */
export const reverseInterest = mutation({
  args: { standId: v.id("finStands"), dueDate: v.string(), label: v.string(), reason: v.string() },
  handler: async (ctx, args) => {
    const access = await requireSales(ctx);
    requireManage(access);
    const s = await getSale(ctx, access.orgId, args.standId);
    const reason = args.reason.trim();
    if (!reason) throw new ConvexError("Give a reason");
    const i = s.schedule.findIndex((r) => r.kind === "interest" && r.dueDate === args.dueDate && r.label === args.label);
    if (i < 0) throw new ConvexError("That interest charge is not on this sale");
    const row = s.schedule[i];
    await ctx.db.patch(s._id, {
      schedule: s.schedule.filter((_, j) => j !== i),
      interestReversals: [...(s.interestReversals ?? []), { dueDate: row.dueDate, amount: row.amount, label: row.label, reason, byUserId: access.user._id, at: Date.now() }],
    });
    await recomputeStand(ctx, s._id);
    await devAudit(ctx, access, {
      action: "dev.interest_reverse",
      description: `Took off ${row.label} (${formatAmount(row.amount, s.currency)}) on stand ${s.standNumber}: ${reason}`,
      targetType: "finStand",
      targetId: s._id,
    });
  },
});

/**
 * FN-96: per development, stands sold, contracted, collected, outstanding,
 * overdue by buyer. Commission, payouts and money held need SyncFinance.
 */
export const developerReport = query({
  args: { developmentId: v.id("finDevelopments") },
  handler: async (ctx, args) => {
    const access = await requireSales(ctx);
    const dev = await getDevelopment(ctx, access.orgId, args.developmentId);
    const sales = (
      await ctx.db
        .query("finStands")
        .withIndex("by_development", (q) => q.eq("developmentId", dev._id))
        .collect()
    ).filter((s) => s.status !== "cancelled");
    let commission = 0;
    let paidOut = 0;
    let held = 0;
    if (access.financeOn) {
      const lines = await ctx.db
        .query("finLines")
        .withIndex("by_org_ledger_key", (q) => q.eq("orgId", access.orgId).eq("ledger", "developer").eq("key", dev._id))
        .collect();
      for (const l of lines) {
        const t = await ctx.db.get(l.txId);
        // Net of reversals: a reversed payout or commission adds back.
        if (t?.payoutId) paidOut = round2(paidOut - l.amount);
        else if (t?.kind === "transfer") commission = round2(commission - l.amount);
      }
      held = round2(lines.reduce((s, l) => s + l.amount, 0));
    }
    return {
      agency: { ...agencyOf(access.org), vatNumber: access.org.vatNumber ?? "" },
      development: dev,
      financeOn: access.financeOn,
      sold: sales.length,
      contracted: round2(sales.reduce((s, x) => s + x.price, 0)),
      collected: round2(sales.reduce((s, x) => s + x.paidToDate, 0)),
      outstanding: round2(sales.reduce((s, x) => s + x.balance, 0)),
      overdue: round2(sales.reduce((s, x) => s + x.overdue, 0)),
      commission,
      paidOut,
      held,
      buyers: sales
        .filter((s) => canSeeSale(access, s))
        .map((s) => ({ standNumber: s.standNumber, buyerName: s.buyerName, price: s.price, paidToDate: s.paidToDate, balance: s.balance, overdue: s.overdue, nextDueDate: s.nextDueDate ?? null }))
        .sort((a, b) => b.overdue - a.overdue),
    };
  },
});

// ── Daily job ────────────────────────────────────────────────────────

/** Keep overdue figures current and send reminders (FN-95), org by org. */
export const runDaily = internalMutation({
  args: {},
  handler: async (ctx) => {
    const orgs = await ctx.db.query("organizations").collect();
    for (const org of orgs) {
      const mods = orgModules(org);
      if (org.deletingAt || (!mods.includes("finance") && !mods.includes("dev"))) continue;
      await ctx.scheduler.runAfter(0, internal.dev.sales.runForOrg, { orgId: org._id });
    }
  },
});

export const runForOrg = internalMutation({
  args: { orgId: v.id("organizations") },
  handler: async (ctx, args) => {
    const org = await ctx.db.get(args.orgId);
    if (!org) return;
    const settings = await getSettings(ctx, org._id);
    const today = await todayForOrg(ctx, org._id);
    const devs = new Map((await ctx.db.query("finDevelopments").withIndex("by_org", (q) => q.eq("orgId", org._id)).collect()).map((d) => [d._id as string, d]));
    // Reservations past their date go back on the market.
    const reserved = (
      await ctx.db
        .query("devStands")
        .withIndex("by_org", (q) => q.eq("orgId", org._id))
        .collect()
    ).filter((s) => s.status === "reserved" && s.reservedFor?.until && s.reservedFor.until < today);
    for (const s of reserved) {
      await ctx.db.patch(s._id, { status: "available", reservedFor: undefined, updatedAt: Date.now() });
      await logStandEvent(ctx, null, s, "released", { from: "reserved", to: "available", note: `Reservation for ${s.reservedFor?.name ?? "buyer"} ran out` });
      await onStandReleased(ctx, org._id, s.reservedFor?.leadId);
    }
    // Another agency's hold past its date: the stand is available again (2.1).
    const held = (
      await ctx.db
        .query("devStands")
        .withIndex("by_org", (q) => q.eq("orgId", org._id))
        .collect()
    ).filter((s) => s.status === "held_other" && s.external?.until && s.external.until < today);
    for (const s of held) {
      await ctx.db.patch(s._id, { status: "available", external: undefined, updatedAt: Date.now() });
      await logStandEvent(ctx, null, s, "status", { from: "held_other", to: "available", note: "Other agency's hold ran out" });
    }
    // One alert per agent for everything that came free today (3.4).
    await notifyStandsChange(ctx, [...reserved, ...held], "available");
    const sales = await ctx.db
      .query("finStands")
      .withIndex("by_org", (q) => q.eq("orgId", org._id))
      .collect();
    const month = today.slice(0, 7);
    for (const s of sales) {
      if (s.status !== "active") continue;
      // Late-payment interest the plan charges by itself, once a month (1.4).
      const saleDev = devs.get(s.developmentId);
      if (saleDev && s.plan?.autoChargeOverdue) {
        const amount = await chargeInterestOn(ctx, s, saleDev, month, today);
        if (amount > 0) {
          await recordAudit(ctx, {
            actorLabel: "SyncDev",
            category: "dev",
            orgId: org._id,
            action: "dev.interest_auto",
            description: `Charged ${formatAmount(amount, s.currency)} late-payment interest for ${month} on stand ${s.standNumber}`,
            targetType: "finStand",
            targetId: s._id,
          });
        }
      }
      const st = await recomputeStand(ctx, s._id);
      if (!st || (!s.buyerEmail && !s.buyerPhone)) continue;
      const due = standRemindersDue(st.rows, today, settings.standReminderDays, s.remindersSent);
      if (!due.length) continue;
      // One message per sale per day: the most pressing reminder, sent on
      // the agency's preferred channel through SyncNotify.
      const { pick, markSent } = pickReminder(due)!;
      const dev = devs.get(s.developmentId);
      const c = s.currency;
      const item = `stand ${s.standNumber}${dev ? `, ${dev.name}` : ""}`;
      const body =
        pick.kind === "overdue"
          ? `Dear ${s.buyerName}, our records show ${formatAmount(st.overdue, c)} overdue on ${item}. Balance ${formatAmount(st.balance, c)}. Please pay or contact ${org.name} to arrange a date.`
          : `Dear ${s.buyerName}, ${formatAmount(pick.row.amount - pick.row.paid, c)} (${pick.row.label}) on ${item} is due on ${dateLabel(pick.row.dueDate)}. Paid to date ${formatAmount(st.paidToDate, c)}. ${org.name}`;
      await queueMessage(ctx, org._id, {
        channel: "preferred",
        name: s.buyerName,
        email: s.buyerEmail,
        phone: s.buyerPhone,
        subject: pick.kind === "overdue" ? `Overdue: ${item}` : `Payment due ${dateLabel(pick.row.dueDate)}: ${item}`,
        body,
        source: "dev",
        kind: pick.kind === "overdue" ? "instalment_overdue" : "instalment_reminder",
        relatedType: "finStand",
        relatedId: s._id,
      });
      await ctx.db.patch(s._id, { remindersSent: [...s.remindersSent, ...markSent] });
    }
  },
});
