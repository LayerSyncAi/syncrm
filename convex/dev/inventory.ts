/**
 * SyncDev stand inventory: every stand in a development and whether it is
 * available, reserved or sold by us, or sold, held or withheld by someone
 * else (2.1). Selling a stand creates the buyer's sale and payment plan
 * (sales.ts), linked both ways; cancelling the sale puts the stand back on
 * the market. Every change is written to the stand's history (events.ts).
 */
import { ConvexError, v } from "convex/values";
import { mutation, query, MutationCtx } from "../_generated/server";
import { Doc, Id } from "../_generated/dataModel";
import { todayForOrg, userLabel } from "../stay/shared";
import { isValidDate, formatAmount } from "../stay/ledger";
import { buildPlan, round2 } from "../finance/lib";
import { devStandType, devPhase } from "../schemas/devShared";
import { SalesAccess, canSeeSale, devAudit, getDevelopment, requireManage, requireSales } from "./access";
import { insertStand, upsertBuyer } from "./sales";
import { logStandEvent } from "./events";
import { dealForSale, ensureStandLead, notifyStandChange, notifyStandsChange, onStandReleased, onStandReserved } from "./crm";
import {
  EXTERNAL_STATUSES,
  STATUS_NAMES,
  availabilityStale,
  compareStandNumbers,
  effectiveStatus,
  isExternal,
  parseStandNumbers,
  planPriceChange,
  planStatusChange,
  priceFromType,
  repricable,
  type StandType,
} from "./lib";
import { capitalOf, generateSchedule, type PlanTerms } from "./planLib";
import { hasEstateRole, orgModules } from "../lib/modules";
import { notifyUsers } from "../lib/notify";

async function getInventoryStand(ctx: Parameters<typeof todayForOrg>[0], orgId: Id<"organizations">, id: Id<"devStands">) {
  const s = await ctx.db.get(id);
  if (!s || s.orgId !== orgId) throw new ConvexError("Stand not found");
  return s;
}

/** A development's stands in natural order, with the buyer's position on sold ones. */
export const list = query({
  args: { developmentId: v.id("finDevelopments") },
  handler: async (ctx, args) => {
    const access = await requireSales(ctx);
    const dev = await getDevelopment(ctx, access.orgId, args.developmentId);
    const today = await todayForOrg(ctx, access.orgId);
    const stands = await ctx.db
      .query("devStands")
      .withIndex("by_development", (q) => q.eq("developmentId", dev._id))
      .collect();
    const sales = new Map(
      (
        await ctx.db
          .query("finStands")
          .withIndex("by_development", (q) => q.eq("developmentId", dev._id))
          .collect()
      ).map((s) => [s._id as string, s])
    );
    const users = new Map((await ctx.db.query("users").withIndex("by_org", (q) => q.eq("orgId", access.orgId)).collect()).map((u) => [u._id as string, u]));
    // Who is interested in each stand (3.2): "3 interested" on the stand.
    const interestRows = await ctx.db.query("devStandInterests").withIndex("by_development", (q) => q.eq("developmentId", dev._id)).collect();
    const interested = new Map<string, string[]>();
    // An agent sees the names of their own people only; everyone sees how many (5.1).
    const interestCount = new Map<string, number>();
    for (const i of interestRows) {
      interestCount.set(i.standId, (interestCount.get(i.standId) ?? 0) + 1);
      if (access.canManage || (i.agentUserId ?? i.createdByUserId) === access.user._id) interested.set(i.standId, [...(interested.get(i.standId) ?? []), i.name]);
    }
    // Sales waiting for approval of other terms (1.2), by stand.
    const waiting = new Map(
      (await ctx.db.query("devSaleRequests").withIndex("by_org_status", (q) => q.eq("orgId", access.orgId).eq("status", "pending")).collect())
        .filter((r) => r.developmentId === dev._id)
        .map((r) => [r.standId as string, r])
    );
    const confirmedBy = dev.availabilityConfirmedByUserId ? users.get(dev.availabilityConfirmedByUserId) : undefined;
    return {
      development: {
        _id: dev._id,
        name: dev.name,
        location: dev.location ?? "",
        currency: dev.currency,
        moneyHeldBy: dev.moneyHeldBy,
        isActive: dev.isActive,
        phases: dev.phases ?? [],
        standTypes: dev.standTypes ?? [],
        vatInclusive: dev.vatInclusive ?? null,
        servicing: dev.servicing ?? "",
        titleStatus: dev.titleStatus ?? "",
        defaultPlanId: dev.defaultPlanId ?? null,
        agentCommissionConfigId: dev.agentCommissionConfigId ?? null,
        commissionPct: dev.commissionPct,
        developerName: dev.developerName,
        developerPhone: dev.developerPhone ?? "",
        // When someone last checked availability with the developer (2.4).
        availability: {
          confirmedAt: dev.availabilityConfirmedAt ?? null,
          confirmedBy: confirmedBy ? userLabel(confirmedBy) : "",
          staleHours: dev.availabilityStaleHours ?? 24,
          stale: availabilityStale(dev.availabilityConfirmedAt, Date.now(), dev.availabilityStaleHours ?? 24),
        },
      },
      role: { canManage: access.canManage, financeOn: access.financeOn, userId: access.user._id, crmOn: access.org ? orgModules(access.org).includes("crm") : false },
      // The agency's date, for plan and reservation defaults.
      today,
      stands: stands
        .map((s) => {
          const sale = s.saleId ? sales.get(s.saleId) : undefined;
          const status = effectiveStatus(s, today);
          // An agent sees only their own buyers' names and money (5.1).
          const visible = sale ? canSeeSale(access, sale) : false;
          const agentId = sale ? sale.agentUserId ?? sale.createdByUserId : s.reservedFor?.agentUserId ?? s.reservedFor?.byUserId;
          return {
            _id: s._id,
            number: s.number,
            sizeSqm: s.sizeSqm ?? null,
            price: s.price,
            status,
            phaseKey: s.phaseKey ?? null,
            typeKey: s.typeKey ?? null,
            premiumPct: s.premiumPct ?? 0,
            // An agent sees who a stand is held for only when it is their own hold (5.1).
            reservedFor:
              status === "reserved" && s.reservedFor
                ? access.canManage || (s.reservedFor.agentUserId ?? s.reservedFor.byUserId) === access.user._id
                  ? s.reservedFor
                  : { name: "Another agent's buyer", until: s.reservedFor.until, byUserId: s.reservedFor.byUserId, agentUserId: s.reservedFor.agentUserId }
                : null,
            external: isExternal(status) ? s.external ?? null : null,
            agentName: agentId ? userLabel(users.get(agentId)) : "",
            interested: interested.get(s._id) ?? [],
            interestedCount: interestCount.get(s._id) ?? 0,
            notes: s.notes ?? "",
            // A sale on other terms waiting for a manager: who sees what follows the hold.
            approval: waiting.has(s._id)
              ? { requestId: waiting.get(s._id)!._id, mine: waiting.get(s._id)!.requestedByUserId === access.user._id, visible: access.canManage || waiting.get(s._id)!.requestedByUserId === access.user._id }
              : null,
            sale:
              sale && visible
                ? { _id: sale._id, buyerName: sale.buyerName, paidToDate: sale.paidToDate, balance: sale.balance, overdue: sale.overdue, status: sale.status }
                : null,
          };
        })
        .sort((a, b) => compareStandNumbers(a.number, b.number)),
    };
  },
});

/** Add stands in one go: "1-40", "A1-A12, B3". Numbers already there are skipped. */
export const add = mutation({
  args: {
    developmentId: v.id("finDevelopments"),
    numbers: v.string(),
    // Leave out when the stand type sets the price (4.1).
    price: v.optional(v.number()),
    sizeSqm: v.optional(v.number()),
    phaseKey: v.optional(v.string()),
    typeKey: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const access = await requireSales(ctx);
    requireManage(access);
    const dev = await getDevelopment(ctx, access.orgId, args.developmentId);
    const parsed = parseStandNumbers(args.numbers);
    if ("error" in parsed) throw new ConvexError(parsed.error);
    if (args.sizeSqm !== undefined && !(args.sizeSqm > 0)) throw new ConvexError("Size must be more than zero");
    const type = typeOf(dev, args.typeKey);
    if (args.phaseKey && !(dev.phases ?? []).some((p) => p.key === args.phaseKey)) throw new ConvexError("Phase not found");
    const price = round2(priceFromType(type, args.sizeSqm) ?? args.price ?? 0);
    if (!(price > 0)) throw new ConvexError(type ? `${type.name} has no price for this size. Enter the price.` : "Enter the price");
    const existing = new Set(
      (
        await ctx.db
          .query("devStands")
          .withIndex("by_development", (q) => q.eq("developmentId", dev._id))
          .collect()
      ).map((s) => s.number.toLowerCase())
    );
    const now = Date.now();
    let added = 0;
    const skipped: string[] = [];
    for (const number of parsed.numbers) {
      if (existing.has(number.toLowerCase())) {
        skipped.push(number);
        continue;
      }
      const id = await ctx.db.insert("devStands", {
        orgId: access.orgId,
        developmentId: dev._id,
        number,
        sizeSqm: args.sizeSqm,
        price,
        status: "available",
        phaseKey: args.phaseKey || undefined,
        typeKey: args.typeKey || undefined,
        createdAt: now,
        updatedAt: now,
      });
      await logStandEvent(ctx, access.user, { _id: id, orgId: access.orgId, developmentId: dev._id }, "added", { to: formatAmount(price, dev.currency) });
      added++;
    }
    await devAudit(ctx, access, {
      action: "dev.stands_add",
      description: `Added ${added} stands to ${dev.name} at ${formatAmount(price, dev.currency)}`,
      targetType: "finDevelopment",
      targetId: dev._id,
    });
    return { added, skipped };
  },
});

/** Change a stand's number, price, size or notes. A sold stand's price is the sale's. */
export const update = mutation({
  args: {
    standId: v.id("devStands"),
    number: v.optional(v.string()),
    price: v.optional(v.number()),
    sizeSqm: v.optional(v.union(v.number(), v.null())),
    notes: v.optional(v.string()),
    phaseKey: v.optional(v.union(v.string(), v.null())),
    typeKey: v.optional(v.union(v.string(), v.null())),
    premiumPct: v.optional(v.union(v.number(), v.null())),
  },
  handler: async (ctx, args) => {
    const access = await requireSales(ctx);
    requireManage(access);
    const s = await getInventoryStand(ctx, access.orgId, args.standId);
    const dev = await getDevelopment(ctx, access.orgId, s.developmentId);
    const patch: Partial<Doc<"devStands">> & { updatedAt: number } = { updatedAt: Date.now() };
    if (args.number !== undefined) {
      const number = args.number.trim();
      if (!number) throw new ConvexError("Enter the stand number");
      if (s.status === "sold") throw new ConvexError("A sold stand keeps its number");
      const clash = (
        await ctx.db
          .query("devStands")
          .withIndex("by_development", (q) => q.eq("developmentId", s.developmentId))
          .collect()
      ).some((x) => x._id !== s._id && x.number.toLowerCase() === number.toLowerCase());
      if (clash) throw new ConvexError(`Stand ${number} already exists`);
      patch.number = number;
    }
    if (args.price !== undefined) {
      if (s.status === "sold") throw new ConvexError("The price of a sold stand is set on the sale");
      if (!(args.price > 0)) throw new ConvexError("Enter the price");
      patch.price = round2(args.price);
    }
    if (args.sizeSqm !== undefined) patch.sizeSqm = args.sizeSqm ?? undefined;
    if (args.notes !== undefined) patch.notes = args.notes.trim() || undefined;
    if (args.phaseKey !== undefined) {
      if (args.phaseKey && !(dev.phases ?? []).some((p) => p.key === args.phaseKey)) throw new ConvexError("Phase not found");
      patch.phaseKey = args.phaseKey || undefined;
    }
    if (args.typeKey !== undefined) {
      if (args.typeKey) typeOf(dev, args.typeKey);
      patch.typeKey = args.typeKey || undefined;
    }
    if (args.premiumPct !== undefined) {
      if (args.premiumPct !== null && !(args.premiumPct > -100 && args.premiumPct <= 100)) throw new ConvexError("Premium must be between -100 and 100%");
      patch.premiumPct = args.premiumPct || undefined;
    }
    // A typed stand still for sale follows its type's price (4.1).
    // Only when what sets the price changed, so a bulk price change survives
    // an edit of the notes or number.
    const merged = { ...s, ...patch };
    const pricingChanged = merged.typeKey !== s.typeKey || merged.sizeSqm !== s.sizeSqm || (merged.premiumPct ?? 0) !== (s.premiumPct ?? 0);
    const fromType = repricable(s.status) && args.price === undefined && pricingChanged ? priceFromType(typeOf(dev, merged.typeKey), merged.sizeSqm, merged.premiumPct ?? 0) : undefined;
    if (fromType !== undefined) patch.price = round2(fromType);
    await ctx.db.patch(s._id, patch);
    if (patch.price !== undefined && patch.price !== s.price) {
      await logStandEvent(ctx, access.user, s, "price", { from: formatAmount(s.price, dev.currency), to: formatAmount(patch.price, dev.currency) });
    }
    const edited = [
      patch.number !== undefined && patch.number !== s.number ? `number ${s.number} to ${patch.number}` : "",
      args.sizeSqm !== undefined && (args.sizeSqm ?? undefined) !== s.sizeSqm ? `size ${s.sizeSqm ?? "-"} to ${args.sizeSqm ?? "-"} m²` : "",
      args.typeKey !== undefined && (args.typeKey || undefined) !== s.typeKey ? "type" : "",
      args.phaseKey !== undefined && (args.phaseKey || undefined) !== s.phaseKey ? "phase" : "",
      args.premiumPct !== undefined && (args.premiumPct || undefined) !== s.premiumPct ? `premium ${args.premiumPct ?? 0}%` : "",
    ].filter(Boolean);
    if (edited.length) await logStandEvent(ctx, access.user, s, "edited", { note: `Changed ${edited.join(", ")}` });
  },
});

function typeOf(dev: Doc<"finDevelopments">, key: string | undefined | null): StandType | undefined {
  if (!key) return undefined;
  const t = (dev.standTypes ?? []).find((x) => x.key === key);
  if (!t) throw new ConvexError("Stand type not found");
  return t;
}

/** Hold a stand for someone. Any SyncDev user can, so agents can act on the spot. */
export const reserve = mutation({
  args: {
    standId: v.id("devStands"),
    name: v.string(),
    phone: v.optional(v.string()),
    until: v.optional(v.string()),
    // An existing contact picked from search (3.1), and the agent it is for.
    contactId: v.optional(v.id("contacts")),
    agentUserId: v.optional(v.id("users")),
  },
  handler: async (ctx, args) => {
    const access = await requireSales(ctx);
    const s = await getInventoryStand(ctx, access.orgId, args.standId);
    const today = await todayForOrg(ctx, access.orgId);
    if (effectiveStatus(s, today) !== "available") throw new ConvexError(`Stand ${s.number} is not available`);
    const name = args.name.trim();
    if (!name) throw new ConvexError("Who is it reserved for?");
    if (args.until && (!isValidDate(args.until) || args.until < today)) throw new ConvexError("Pick a date from today on");
    const agentUserId = await pickAgent(ctx, access, args.agentUserId);
    if (args.contactId) {
      const c = await ctx.db.get(args.contactId);
      if (!c || c.orgId !== access.orgId) throw new ConvexError("Contact not found");
    }
    // The buyer as a contact, and a SynCRM deal when the agency has SynCRM (3.1, 3.3).
    const contactId = await upsertBuyer(ctx, access, { contactId: args.contactId, name, phone: args.phone });
    const leadId = contactId ? await ensureStandLead(ctx, access, { contactId, agentUserId, developmentId: s.developmentId }) : undefined;
    await ctx.db.patch(s._id, {
      status: "reserved",
      reservedFor: { name, phone: args.phone?.trim() || undefined, until: args.until || undefined, byUserId: access.user._id, contactId, agentUserId, leadId },
      updatedAt: Date.now(),
    });
    await onStandReserved(ctx, access.orgId, leadId);
    await logStandEvent(ctx, access.user, s, "reserved", { from: "available", to: "reserved", note: `For ${name}${args.until ? ` until ${args.until}` : ""}` });
    await devAudit(ctx, access, { action: "dev.stand_reserve", description: `Reserved stand ${s.number} for ${name}`, targetType: "devStand", targetId: s._id });
  },
});

export const release = mutation({
  args: { standId: v.id("devStands") },
  handler: async (ctx, args) => {
    const access = await requireSales(ctx);
    const s = await getInventoryStand(ctx, access.orgId, args.standId);
    if (s.status !== "reserved") return;
    // The person who reserved it, or anyone who manages sales.
    if (!access.canManage && s.reservedFor?.byUserId !== access.user._id) throw new ConvexError("Only the person who reserved it or a sales manager can release it");
    await ctx.db.patch(s._id, { status: "available", reservedFor: undefined, updatedAt: Date.now() });
    // A sale waiting for approval on this hold falls away with it.
    for (const r of await ctx.db.query("devSaleRequests").withIndex("by_stand", (q) => q.eq("standId", s._id)).collect()) {
      if (r.status === "pending") await ctx.db.patch(r._id, { status: "closed", decisionNote: "The stand was released", decidedAt: Date.now() });
    }
    await logStandEvent(ctx, access.user, s, "released", { from: "reserved", to: "available", note: s.reservedFor ? `Was for ${s.reservedFor.name}` : undefined });
    await onStandReleased(ctx, access.orgId, s.reservedFor?.leadId);
    await notifyStandChange(ctx, s, "available");
    await devAudit(ctx, access, { action: "dev.stand_release", description: `Released stand ${s.number}`, targetType: "devStand", targetId: s._id });
  },
});

/** Remove a stand added by mistake. Never one that has been sold. */
export const remove = mutation({
  args: { standId: v.id("devStands") },
  handler: async (ctx, args) => {
    const access = await requireSales(ctx);
    requireManage(access);
    const s = await getInventoryStand(ctx, access.orgId, args.standId);
    const everSold = (
      await ctx.db
        .query("finStands")
        .withIndex("by_development", (q) => q.eq("developmentId", s.developmentId))
        .collect()
    ).some((x) => x.devStandId === s._id);
    if (s.status === "sold" || everSold) throw new ConvexError("A stand that has been sold keeps its record");
    for (const e of await ctx.db.query("devStandEvents").withIndex("by_stand", (q) => q.eq("standId", s._id)).collect()) await ctx.db.delete(e._id);
    await ctx.db.delete(s._id);
    await devAudit(ctx, access, { action: "dev.stand_remove", description: `Removed stand ${s.number}`, targetType: "devStand", targetId: s._id });
  },
});

/**
 * Who a reservation or sale is for. An agent can only name themselves; a
 * manager can name any active user in the agency.
 */
async function pickAgent(ctx: MutationCtx, access: SalesAccess, agentUserId: Id<"users"> | undefined): Promise<Id<"users">> {
  if (!agentUserId || agentUserId === access.user._id) return access.user._id;
  if (!access.canManage) throw new ConvexError("You can only sell or reserve for yourself");
  const u = await ctx.db.get(agentUserId);
  if (!u || u.orgId !== access.orgId) throw new ConvexError("Agent not found");
  return u._id;
}

const rowArg = v.object({ dueDate: v.string(), amount: v.number(), label: v.string(), kind: v.optional(v.union(v.literal("plan"), v.literal("fee"))), interest: v.optional(v.number()) });

const planOptionsArg = v.object({ start: v.string(), firstDue: v.string(), months: v.optional(v.number()), payInFull: v.optional(v.boolean()) });
const evenPlanArg = v.object({ deposit: v.number(), depositDue: v.string(), count: v.number(), firstDue: v.string() });

const sellArgs = {
  standId: v.id("devStands"),
  buyerContactId: v.optional(v.id("contacts")),
  buyerName: v.string(),
  buyerEmail: v.optional(v.string()),
  buyerPhone: v.optional(v.string()),
  agentUserId: v.optional(v.id("users")),
  price: v.optional(v.number()),
  planId: v.optional(v.id("devPlans")),
  planOptions: v.optional(planOptionsArg),
  // The SynCRM deal this sale closes, when opened from a Won deal (3.3).
  leadId: v.optional(v.id("leads")),
  plan: v.optional(evenPlanArg),
  schedule: v.optional(v.array(rowArg)),
};

type SellArgs = {
  standId: Id<"devStands">;
  buyerContactId?: Id<"contacts">;
  buyerName: string;
  buyerEmail?: string;
  buyerPhone?: string;
  agentUserId?: Id<"users">;
  price?: number;
  planId?: Id<"devPlans">;
  planOptions?: { start: string; firstDue: string; months?: number; payInFull?: boolean };
  leadId?: Id<"leads">;
  plan?: { deposit: number; depositDue: string; count: number; firstDue: string };
  schedule?: Array<{ dueDate: string; amount: number; label: string; kind?: "plan" | "fee"; interest?: number }>;
};

/** A stand an agent (or anyone) may sell now: not sold, not someone else's, not another agent's hold. */
function checkSellable(access: SalesAccess, s: Doc<"devStands">, today: string) {
  const status = effectiveStatus(s, today);
  if (status === "sold") throw new ConvexError(`Stand ${s.number} is already sold`);
  if (isExternal(status)) throw new ConvexError(`Stand ${s.number} is ${STATUS_NAMES[status].toLowerCase()}`);
  // An agent cannot sell a stand another agent has on hold.
  if (!access.canManage && status === "reserved" && s.reservedFor && (s.reservedFor.agentUserId ?? s.reservedFor.byUserId) !== access.user._id) {
    throw new ConvexError(`Stand ${s.number} is reserved for another agent's buyer`);
  }
}

/**
 * The plan and schedule a sale would have. `asManager` relaxes the limits
 * agents sell within (term range, deposit within a month); the rows must
 * still make sense.
 */
async function saleTerms(ctx: MutationCtx, orgId: Id<"organizations">, s: Doc<"devStands">, dev: Doc<"finDevelopments">, args: SellArgs, today: string, asManager: boolean) {
  let terms: PlanTerms | undefined;
  if (args.planId) {
    const p = await ctx.db.get(args.planId);
    if (!p || p.orgId !== orgId || p.archivedAt) throw new ConvexError("Payment plan not found");
    if (p.developmentIds.length && !p.developmentIds.includes(dev._id)) throw new ConvexError(`${p.terms.name} is not offered on ${dev.name}`);
    terms = p.terms;
  }
  let price = round2(args.price ?? s.price);
  let rows: Array<{ dueDate: string; amount: number; label: string; kind?: "plan" | "fee"; interest?: number }>;
  if (args.schedule) {
    rows = args.schedule;
    if (!rows.length) throw new ConvexError("Add at least one row");
    if (rows.some((r) => !isValidDate(r.dueDate) || !(r.amount > 0))) throw new ConvexError("Each row needs a date and an amount");
    if (terms) {
      // Edited rows on a saved plan: the price is what the rows pay off.
      price = capitalOf(rows);
    }
  } else if (terms) {
    const o = args.planOptions ?? { start: today, firstDue: today };
    const months = o.months ?? terms.months;
    const lo = terms.monthsMin ?? terms.months;
    const hi = terms.monthsMax ?? terms.months;
    if (!Number.isInteger(months) || months < 0 || months > 360) throw new ConvexError("Months must be a whole number up to 360");
    if (!asManager && (months < lo || months > hi)) {
      throw new ConvexError(lo === hi ? `${terms.name} is for ${lo} months` : `${terms.name} is for ${lo} to ${hi} months`);
    }
    if (!isValidDate(o.start) || !isValidDate(o.firstDue)) throw new ConvexError("Pick the deposit and first payment dates");
    checkPlanDates(o.start, o.firstDue, today, asManager);
    const g = generateSchedule(price, terms, { start: o.start, firstDue: o.firstDue, months, payInFull: o.payInFull });
    price = g.price;
    rows = g.rows;
  } else if (args.plan) {
    if (!Number.isInteger(args.plan.count) || args.plan.count < 0 || args.plan.count > 360) throw new ConvexError("Monthly payments must be a whole number up to 360");
    if (!isValidDate(args.plan.depositDue) || !isValidDate(args.plan.firstDue)) throw new ConvexError("Pick the deposit and first payment dates");
    checkPlanDates(args.plan.depositDue, args.plan.firstDue, today, asManager);
    rows = buildPlan(price, args.plan.deposit, args.plan.depositDue, args.plan.count, args.plan.firstDue).map((r) => ({ ...r, kind: "plan" as const }));
  } else {
    throw new ConvexError("Pick a payment plan");
  }
  return { terms, price, rows };
}

/** Make the sale. Shared by selling directly and by approving an agent's request. */
async function sellStand(ctx: MutationCtx, access: SalesAccess, args: SellArgs, opts: { requestId?: Id<"devSaleRequests"> } = {}) {
  const s = await getInventoryStand(ctx, access.orgId, args.standId);
  const today = await todayForOrg(ctx, access.orgId);
  checkSellable(access, s, today);
  if (!access.canManage && (args.price !== undefined || args.schedule || args.plan || !args.planId)) {
    throw new ConvexError("Agents sell on a saved payment plan at the stand's price. To change the numbers, send the sale for approval.");
  }
  const agentUserId = await pickAgent(ctx, access, args.agentUserId);
  const dev = await getDevelopment(ctx, access.orgId, s.developmentId);
  const { terms, price, rows } = await saleTerms(ctx, access.orgId, s, dev, args, today, access.canManage);
  let leadId: Id<"leads"> | undefined;
  let contactIdArg = args.buyerContactId;
  if (args.leadId) {
    const lead = await ctx.db.get(args.leadId);
    if (!lead || lead.orgId !== access.orgId) throw new ConvexError("Deal not found");
    if (!access.canManage && lead.ownerUserId !== access.user._id) throw new ConvexError("This deal is another agent's");
    leadId = lead._id;
    contactIdArg = contactIdArg ?? lead.contactId;
  }
  const buyerContactId = await upsertBuyer(ctx, access, { contactId: contactIdArg, name: args.buyerName, email: args.buyerEmail, phone: args.buyerPhone });
  // The deal: the one named, the reservation's, or the buyer's open Stand
  // deal, never one already closed on another stand (3.1, 3.3).
  if (!leadId && s.reservedFor?.leadId && (!s.reservedFor.contactId || s.reservedFor.contactId === buyerContactId)) leadId = s.reservedFor.leadId;
  leadId = await dealForSale(ctx, access, { leadId, contactId: buyerContactId, agentUserId, developmentId: s.developmentId });
  const saleId = await insertStand(ctx, access, {
    leadId,
    developmentId: s.developmentId,
    standNumber: s.number,
    buyerContactId,
    buyerName: args.buyerName,
    buyerEmail: args.buyerEmail,
    buyerPhone: args.buyerPhone,
    price,
    schedule: rows,
    plan: terms,
    planId: args.planId,
    agentUserId,
  });
  // Any other request to sell this stand no longer applies.
  for (const r of await ctx.db.query("devSaleRequests").withIndex("by_stand", (q) => q.eq("standId", s._id)).collect()) {
    if (r.status === "pending" && r._id !== opts.requestId) await ctx.db.patch(r._id, { status: "closed", decisionNote: "The stand was sold", decidedAt: Date.now() });
  }
  await devAudit(ctx, access, {
    action: "dev.sale_create",
    description: `Stand ${s.number} sold to ${args.buyerName.trim()}${terms ? ` on ${terms.name}` : ""}${args.schedule && terms ? " (rows edited)" : ""}${opts.requestId ? " (approved terms)" : ""}`,
    targetType: "finStand",
    targetId: saleId,
  });
  return saleId;
}

/**
 * Sell a stand: the buyer (an existing contact or a new one) and the plan.
 *
 *  - On a saved plan (1.2): the server builds the schedule from the plan,
 *    and the sale keeps a copy of the plan as signed.
 *  - Or an even plan: deposit, then equal monthly payments.
 *  - A sales manager can also change the price and type the rows by hand
 *    ("Edit rows"); the rows must still pay off the price.
 *
 * Agents sell at the stand price on the plan as set up (5.1). To sell on
 * other numbers they send the sale for approval (requestSaleApproval).
 */
export const sell = mutation({
  args: sellArgs,
  handler: async (ctx, args) => {
    const access = await requireSales(ctx);
    return sellStand(ctx, access, args);
  },
});

// ── 1.2 Approval when an agent changes the plan's numbers ────────────

/** Directors, accounts and sales managers: who approves. */
async function approvers(ctx: MutationCtx, orgId: Id<"organizations">): Promise<Id<"users">[]> {
  const users = await ctx.db.query("users").withIndex("by_org", (q) => q.eq("orgId", orgId)).collect();
  return users
    .filter((u) => u.isActive && ((u.role === "admin" && !u.agentMode) || hasEstateRole(u, "accounts") || hasEstateRole(u, "sales_manager")))
    .map((u) => u._id);
}

/** What an agent's sale changes from the plan as set up, in words. Empty when nothing does. */
function changesFrom(args: SellArgs, s: Doc<"devStands">, terms: PlanTerms | undefined, price: number, standardPrice: number, today: string, currency: Doc<"finDevelopments">["currency"]): string[] {
  const out: string[] = [];
  const days = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
  if (!args.planId) out.push("Not on a saved payment plan");
  if (args.price !== undefined && round2(args.price) !== round2(s.price)) out.push(`Price ${formatAmount(args.price, currency)} instead of ${formatAmount(s.price, currency)}`);
  if (args.schedule) out.push(`Payment rows typed by hand (${args.schedule.length} ${args.schedule.length === 1 ? "row" : "rows"})`);
  if (args.schedule && terms && round2(price) !== round2(standardPrice)) out.push(`The rows pay off ${formatAmount(price, currency)} instead of ${formatAmount(standardPrice, currency)}`);
  if (terms && args.planOptions && !args.schedule) {
    const months = args.planOptions.months ?? terms.months;
    const lo = terms.monthsMin ?? terms.months;
    const hi = terms.monthsMax ?? terms.months;
    if (months < lo || months > hi) out.push(`${months} months instead of ${lo === hi ? lo : `${lo} to ${hi}`}`);
  }
  const start = args.plan?.depositDue ?? (args.schedule ? undefined : args.planOptions?.start);
  if (start && Math.abs(days(today, start)) > 31) out.push(`Deposit due ${start}, more than a month from today`);
  return out;
}

/**
 * An agent asks to sell on other numbers than the plan's: their own rows,
 * another price, a longer term, a later deposit. The stand is held for the
 * buyer while a manager looks, and the approvers are told.
 */
export const requestSaleApproval = mutation({
  args: { ...sellArgs, note: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const access = await requireSales(ctx);
    if (access.canManage) throw new ConvexError("You can sell on these terms yourself");
    const { note, ...sale } = args;
    const s = await getInventoryStand(ctx, access.orgId, sale.standId);
    const today = await todayForOrg(ctx, access.orgId);
    checkSellable(access, s, today);
    if (sale.agentUserId && sale.agentUserId !== access.user._id) throw new ConvexError("You can only sell or reserve for yourself");
    const buyerName = sale.buyerName.trim();
    if (!buyerName) throw new ConvexError("Enter the buyer's name");
    if (sale.leadId) {
      const lead = await ctx.db.get(sale.leadId);
      if (!lead || lead.orgId !== access.orgId || lead.ownerUserId !== access.user._id) throw new ConvexError("This deal is another agent's");
    }
    if (sale.buyerContactId) {
      const c = await ctx.db.get(sale.buyerContactId);
      if (!c || c.orgId !== access.orgId) throw new ConvexError("Contact not found");
    }
    const open = (await ctx.db.query("devSaleRequests").withIndex("by_stand", (q) => q.eq("standId", s._id)).collect()).find((r) => r.status === "pending");
    if (open) throw new ConvexError(`Stand ${s.number} already has a sale waiting for approval`);
    const dev = await getDevelopment(ctx, access.orgId, s.developmentId);
    // The numbers must make sense even for a manager; only the agent limits are lifted.
    const { terms, price } = await saleTerms(ctx, access.orgId, s, dev, sale, today, true);
    // The price the plan itself would charge (its price adjustment included).
    let standard = s.price;
    if (terms) {
      try {
        standard = generateSchedule(s.price, terms, { start: today, firstDue: today, months: terms.months }).price;
      } catch {
        standard = s.price;
      }
    }
    const changes = changesFrom(sale, s, terms, price, standard, today, dev.currency);
    if (!changes.length) throw new ConvexError("These are the plan's own terms, so you can sell it now");
    const requestId = await ctx.db.insert("devSaleRequests", {
      orgId: access.orgId,
      developmentId: dev._id,
      standId: s._id,
      requestedByUserId: access.user._id,
      buyerContactId: sale.buyerContactId,
      buyerName,
      buyerEmail: sale.buyerEmail?.trim() || undefined,
      buyerPhone: sale.buyerPhone?.trim() || undefined,
      leadId: sale.leadId,
      price: sale.price,
      planId: sale.planId,
      planOptions: sale.planOptions,
      plan: sale.plan,
      schedule: sale.schedule,
      changes,
      standardPrice: standard,
      requestedPrice: price,
      currency: dev.currency,
      note: note?.trim() || undefined,
      status: "pending",
      createdAt: Date.now(),
    });
    // Hold the stand for the buyer while it waits.
    if (effectiveStatus(s, today) === "available") {
      await ctx.db.patch(s._id, {
        status: "reserved",
        reservedFor: { name: buyerName, phone: sale.buyerPhone?.trim() || undefined, byUserId: access.user._id, agentUserId: access.user._id, contactId: sale.buyerContactId, leadId: sale.leadId },
        updatedAt: Date.now(),
      });
      await logStandEvent(ctx, access.user, s, "reserved", { from: "available", to: "reserved", note: `For ${buyerName}, waiting for approval of other terms` });
    }
    await notifyUsers(ctx, await approvers(ctx, access.orgId), {
      orgId: access.orgId,
      module: "dev",
      kind: "dev_sale_approval",
      title: `${userLabel(access.user)} asks to sell stand ${s.number} on other terms`,
      body: `${buyerName}, ${dev.name}: ${changes.join("; ")}.`,
      href: "/app/dev#approvals",
    });
    await devAudit(ctx, access, { action: "dev.sale_request", description: `Asked to sell stand ${s.number} to ${buyerName} on other terms: ${changes.join("; ")}`, targetType: "devSaleRequest", targetId: requestId });
    return requestId;
  },
});

async function pendingRequest(ctx: MutationCtx, orgId: Id<"organizations">, id: Id<"devSaleRequests">) {
  const r = await ctx.db.get(id);
  if (!r || r.orgId !== orgId) throw new ConvexError("Request not found");
  if (r.status !== "pending") throw new ConvexError("This request has already been dealt with");
  return r;
}

/** A manager approves: the sale is made exactly as the agent asked, for that agent. */
export const approveSaleRequest = mutation({
  args: { requestId: v.id("devSaleRequests"), note: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const access = await requireSales(ctx);
    requireManage(access);
    const r = await pendingRequest(ctx, access.orgId, args.requestId);
    const saleId = await sellStand(
      ctx,
      access,
      {
        standId: r.standId,
        buyerContactId: r.buyerContactId,
        buyerName: r.buyerName,
        buyerEmail: r.buyerEmail,
        buyerPhone: r.buyerPhone,
        agentUserId: r.requestedByUserId,
        price: r.price,
        planId: r.planId,
        planOptions: r.planOptions,
        leadId: r.leadId,
        plan: r.plan,
        schedule: r.schedule,
      },
      { requestId: r._id }
    );
    await ctx.db.patch(r._id, { status: "approved", decidedByUserId: access.user._id, decidedAt: Date.now(), decisionNote: args.note?.trim() || undefined, saleId });
    const stand = await ctx.db.get(r.standId);
    await notifyUsers(ctx, [r.requestedByUserId], {
      orgId: access.orgId,
      module: "dev",
      kind: "dev_sale_approved",
      title: `Stand ${stand?.number ?? ""} sold to ${r.buyerName} on your terms`,
      body: `${userLabel(access.user)} approved it.${args.note?.trim() ? ` ${args.note.trim()}` : ""}`,
      href: `/app/dev/buyers/${saleId}`,
    });
    return saleId;
  },
});

/** A manager declines. The stand stays held for the buyer, on the plan's own terms. */
export const declineSaleRequest = mutation({
  args: { requestId: v.id("devSaleRequests"), note: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const access = await requireSales(ctx);
    requireManage(access);
    const r = await pendingRequest(ctx, access.orgId, args.requestId);
    const note = args.note?.trim() || undefined;
    await ctx.db.patch(r._id, { status: "declined", decidedByUserId: access.user._id, decidedAt: Date.now(), decisionNote: note });
    const stand = await ctx.db.get(r.standId);
    await notifyUsers(ctx, [r.requestedByUserId], {
      orgId: access.orgId,
      module: "dev",
      kind: "dev_sale_declined",
      title: `Other terms for stand ${stand?.number ?? ""} were declined`,
      body: `${userLabel(access.user)} declined.${note ? ` ${note}` : ""} The stand is still held for ${r.buyerName}: sell it on the plan, or release it.`,
      href: `/app/dev/developments/${r.developmentId}?stand=${r.standId}`,
    });
    await devAudit(ctx, access, { action: "dev.sale_request_declined", description: `Declined other terms for stand ${stand?.number ?? ""} (${r.buyerName})${note ? `: ${note}` : ""}`, targetType: "devSaleRequest", targetId: r._id });
  },
});

/** The agent takes their request back. The hold stays until they release it. */
export const withdrawSaleRequest = mutation({
  args: { requestId: v.id("devSaleRequests") },
  handler: async (ctx, args) => {
    const access = await requireSales(ctx);
    const r = await pendingRequest(ctx, access.orgId, args.requestId);
    if (r.requestedByUserId !== access.user._id) throw new ConvexError("Only the agent who asked can withdraw it");
    await ctx.db.patch(r._id, { status: "withdrawn", decidedAt: Date.now() });
  },
});

/**
 * Sales waiting for approval (managers see all; an agent sees their own),
 * and the last few decided ones.
 */
export const saleRequests = query({
  args: {},
  handler: async (ctx) => {
    let access: SalesAccess;
    try {
      access = await requireSales(ctx);
    } catch {
      return null;
    }
    const pending = access.canManage
      ? await ctx.db.query("devSaleRequests").withIndex("by_org_status", (q) => q.eq("orgId", access.orgId).eq("status", "pending")).collect()
      : (await ctx.db.query("devSaleRequests").withIndex("by_requester", (q) => q.eq("requestedByUserId", access.user._id)).collect()).filter((r) => r.status === "pending");
    const recent = access.canManage
      ? []
      : (await ctx.db.query("devSaleRequests").withIndex("by_requester", (q) => q.eq("requestedByUserId", access.user._id)).order("desc").take(20)).filter((r) => r.status !== "pending").slice(0, 5);
    const out = [];
    for (const r of [...pending, ...recent]) {
      if (r.orgId !== access.orgId) continue;
      const [stand, dev, by, decider] = await Promise.all([ctx.db.get(r.standId), ctx.db.get(r.developmentId), ctx.db.get(r.requestedByUserId), r.decidedByUserId ? ctx.db.get(r.decidedByUserId) : null]);
      out.push({
        _id: r._id,
        status: r.status,
        createdAt: r.createdAt,
        standId: r.standId,
        standNumber: stand?.number ?? "",
        developmentId: r.developmentId,
        development: dev?.name ?? "",
        agentName: userLabel(by),
        mine: r.requestedByUserId === access.user._id,
        buyerName: r.buyerName,
        currency: r.currency,
        standardPrice: r.standardPrice,
        requestedPrice: r.requestedPrice,
        changes: r.changes,
        note: r.note ?? "",
        rows: r.schedule ?? null,
        decidedBy: decider ? userLabel(decider) : "",
        decisionNote: r.decisionNote ?? "",
        saleId: r.saleId ?? null,
      });
    }
    return { canManage: access.canManage, rows: out.sort((a, b) => b.createdAt - a.createdAt) };
  },
});

/**
 * Sensible plan dates: the first monthly payment on or after the deposit and
 * within a year of it; an agent's deposit within a month either side of today.
 */
function checkPlanDates(start: string, firstDue: string, today: string, canManage: boolean) {
  const days = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
  if (firstDue < start) throw new ConvexError("The first monthly payment cannot be before the deposit");
  if (days(start, firstDue) > 366) throw new ConvexError("The first monthly payment must be within a year of the deposit");
  if (!canManage && Math.abs(days(today, start)) > 31) throw new ConvexError("The deposit must be due within a month of today");
}

// ── Other agencies' sales and bulk changes (2.1, 2.2, 4.4) ───────────

const externalArg = v.union(v.literal("available"), ...EXTERNAL_STATUSES.map((x) => v.literal(x)));

async function standsIn(ctx: MutationCtx, access: SalesAccess, developmentId: Id<"finDevelopments">, standIds: Id<"devStands">[]) {
  const dev = await getDevelopment(ctx, access.orgId, developmentId);
  if (!standIds.length) throw new ConvexError("Pick at least one stand");
  if (standIds.length > 1000) throw new ConvexError("At most 1000 stands at a time");
  const today = await todayForOrg(ctx, access.orgId);
  const out: Array<Doc<"devStands"> & { status: Doc<"devStands">["status"] }> = [];
  for (const id of standIds) {
    const st = await ctx.db.get(id);
    if (!st || st.orgId !== access.orgId || st.developmentId !== dev._id) throw new ConvexError("Stand not found");
    out.push({ ...st, status: effectiveStatus(st, today) });
  }
  return { dev, stands: out, today };
}

/**
 * Set a status on many stands in one go (2.2): sold, held or withheld by
 * someone else, or back to available. Stands we have reserved or sold are
 * never changed. Nothing here creates a buyer, a Finance entry or commission.
 */
export const setStatus = mutation({
  args: {
    developmentId: v.id("finDevelopments"),
    standIds: v.array(v.id("devStands")),
    status: externalArg,
    agency: v.optional(v.string()),
    date: v.optional(v.string()),
    until: v.optional(v.string()),
    notes: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const access = await requireSales(ctx);
    // One stand on the developer's word is any agent's to record; many at once is for managers.
    if (args.standIds.length > 1) requireManage(access);
    const { dev, stands, today } = await standsIn(ctx, access, args.developmentId, args.standIds);
    if (args.until && (!isValidDate(args.until) || args.until < today)) throw new ConvexError("Pick a date from today on");
    if (args.date && !isValidDate(args.date)) throw new ConvexError("Enter a valid date");
    const lines = planStatusChange(
      stands.map((x) => ({ ...x, _id: x._id as string, sizeSqm: x.sizeSqm })),
      args.status
    );
    const now = Date.now();
    let changed = 0;
    const changedStands: typeof stands = [];
    for (const l of lines) {
      if (!l.change) continue;
      const st = stands.find((x) => x._id === l.stand._id)!;
      await ctx.db.patch(st._id, {
        status: args.status,
        external:
          args.status === "available"
            ? undefined
            : {
                agency: args.agency?.trim() || undefined,
                date: args.date || (args.status === "sold_other" ? today : undefined),
                until: args.status === "held_other" ? args.until || undefined : undefined,
                notes: args.notes?.trim() || undefined,
                byUserId: access.user._id,
              },
        reservedFor: undefined,
        updatedAt: now,
      });
      await logStandEvent(ctx, access.user, st, "status", {
        from: st.status,
        to: args.status,
        note: [args.agency?.trim(), args.notes?.trim()].filter(Boolean).join(": ") || undefined,
        at: now,
      });
      changedStands.push(st);
      changed++;
    }
    // One alert per agent for the whole change (3.4).
    if (args.status === "available" || args.status === "sold_other") await notifyStandsChange(ctx, changedStands, args.status);
    const skipped = lines.filter((l) => !l.change).map((l) => ({ number: l.stand.number, reason: l.reason ?? "" }));
    if (changed) {
      await devAudit(ctx, access, {
        action: "dev.stand_status",
        description: `${changed} ${changed === 1 ? "stand" : "stands"} in ${dev.name} set to ${STATUS_NAMES[args.status].toLowerCase()}`,
        targetType: "finDevelopment",
        targetId: dev._id,
      });
    }
    return { changed, skipped };
  },
});

const priceChangeArg = v.union(
  v.object({ mode: v.literal("rate"), ratePerSqm: v.number() }),
  v.object({ mode: v.literal("pct"), pct: v.number() }),
  v.object({ mode: v.literal("amount"), amount: v.number() })
);

/**
 * Change prices on many stands (4.4): a new rate per m², or up or down by a
 * % or an amount. Only available and withheld stands change; signed buyers
 * keep their price. Each change goes in the stand's history.
 */
export const changePrices = mutation({
  args: { developmentId: v.id("finDevelopments"), standIds: v.array(v.id("devStands")), change: priceChangeArg, note: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const access = await requireSales(ctx);
    requireManage(access);
    const { dev, stands } = await standsIn(ctx, access, args.developmentId, args.standIds);
    const c = args.change;
    if (c.mode === "rate" && !(c.ratePerSqm > 0)) throw new ConvexError("Enter the rate per m²");
    if (c.mode === "pct" && !(c.pct > -100 && c.pct <= 1000)) throw new ConvexError("Enter a % between -100 and 1000");
    const lines = planPriceChange(
      stands.map((x) => ({ ...x, _id: x._id as string, sizeSqm: x.sizeSqm })),
      c
    );
    const now = Date.now();
    let changed = 0;
    for (const l of lines) {
      if (!l.change || l.newPrice === undefined) continue;
      const st = stands.find((x) => x._id === l.stand._id)!;
      await ctx.db.patch(st._id, { price: l.newPrice, updatedAt: now });
      await logStandEvent(ctx, access.user, st, "price", { from: formatAmount(st.price, dev.currency), to: formatAmount(l.newPrice, dev.currency), note: args.note, at: now });
      changed++;
    }
    if (changed) {
      const what = c.mode === "rate" ? `${formatAmount(c.ratePerSqm, dev.currency)}/m²` : c.mode === "pct" ? `${c.pct > 0 ? "+" : ""}${c.pct}%` : `${c.amount > 0 ? "+" : ""}${formatAmount(c.amount, dev.currency)}`;
      await devAudit(ctx, access, { action: "dev.price_change", description: `Repriced ${changed} stands in ${dev.name} (${what})`, targetType: "finDevelopment", targetId: dev._id });
    }
    return { changed, skipped: lines.filter((l) => !l.change).map((l) => ({ number: l.stand.number, reason: l.reason ?? "" })) };
  },
});

// ── Set-up: phases, types and prices (4.1) ───────────────────────────

/**
 * Save a development's phases and stand types. Stands still for sale that
 * have a type are repriced from it; reserved and sold stands keep theirs.
 */
export const saveSetup = mutation({
  args: { developmentId: v.id("finDevelopments"), phases: v.array(devPhase), standTypes: v.array(devStandType) },
  handler: async (ctx, args) => {
    const access = await requireSales(ctx);
    requireManage(access);
    const dev = await getDevelopment(ctx, access.orgId, args.developmentId);
    const keys = new Set<string>();
    for (const x of [...args.phases, ...args.standTypes]) {
      if (!x.name.trim()) throw new ConvexError("Name each phase and stand type");
      if (!x.key.trim() || keys.has(x.key)) throw new ConvexError("Each phase and stand type needs its own key");
      keys.add(x.key);
    }
    for (const t of args.standTypes) {
      for (const n of [t.ratePerSqm, t.fixedPrice, ...(t.bands ?? []).map((b) => b.ratePerSqm)]) {
        if (n !== undefined && !(n > 0)) throw new ConvexError(`Prices for ${t.name} must be more than zero`);
      }
    }
    const stands = await ctx.db
      .query("devStands")
      .withIndex("by_development", (q) => q.eq("developmentId", dev._id))
      .collect();
    const typeKeys = new Set(args.standTypes.map((t) => t.key));
    const phaseKeys = new Set(args.phases.map((p) => p.key));
    const inUse = stands.find((st) => (st.typeKey && !typeKeys.has(st.typeKey)) || (st.phaseKey && !phaseKeys.has(st.phaseKey)));
    if (inUse) throw new ConvexError(`Stand ${inUse.number} still uses a phase or type you removed. Change it first.`);
    const standTypes = args.standTypes.map((t) => ({ ...t, name: t.name.trim() }));
    // Only types whose pricing changed reprice their stands; a bulk price
    // change on other types is kept.
    const pricing = (t: StandType | undefined) => JSON.stringify(t ? [t.ratePerSqm ?? null, t.fixedPrice ?? null, t.bands ?? []] : null);
    const changedTypes = new Set(standTypes.filter((t) => pricing(t) !== pricing((dev.standTypes ?? []).find((o) => o.key === t.key))).map((t) => t.key));
    await ctx.db.patch(dev._id, { phases: args.phases.map((p) => ({ ...p, name: p.name.trim() })), standTypes, updatedAt: Date.now() });
    let repriced = 0;
    const now = Date.now();
    for (const st of stands) {
      if (!st.typeKey || !changedTypes.has(st.typeKey) || !repricable(st.status)) continue;
      const p = priceFromType(
        standTypes.find((t) => t.key === st.typeKey),
        st.sizeSqm,
        st.premiumPct ?? 0
      );
      if (p === undefined || p === st.price) continue;
      await ctx.db.patch(st._id, { price: p, updatedAt: now });
      await logStandEvent(ctx, access.user, st, "price", { from: formatAmount(st.price, dev.currency), to: formatAmount(p, dev.currency), note: "Stand type price changed", at: now });
      repriced++;
    }
    await devAudit(ctx, access, { action: "dev.setup", description: `Updated phases and stand types for ${dev.name}${repriced ? `; repriced ${repriced} stands` : ""}`, targetType: "finDevelopment", targetId: dev._id });
    return { repriced };
  },
});

// ── Availability with the developer (2.4) ────────────────────────────

/** Record that someone checked the whole development's availability with the developer just now. */
export const confirmAvailability = mutation({
  args: { developmentId: v.id("finDevelopments") },
  handler: async (ctx, args) => {
    const access = await requireSales(ctx);
    const dev = await getDevelopment(ctx, access.orgId, args.developmentId);
    await ctx.db.patch(dev._id, { availabilityConfirmedAt: Date.now(), availabilityConfirmedByUserId: access.user._id });
    await devAudit(ctx, access, { action: "dev.availability_confirm", description: `Confirmed availability of ${dev.name} with the developer`, targetType: "finDevelopment", targetId: dev._id });
  },
});

/** Record the developer's answer about one stand: still available (it goes in its history), or gone. */
export const recordDeveloperAnswer = mutation({
  args: { standId: v.id("devStands"), available: v.boolean(), note: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const access = await requireSales(ctx);
    const s = await getInventoryStand(ctx, access.orgId, args.standId);
    const today = await todayForOrg(ctx, access.orgId);
    const status = effectiveStatus(s, today);
    if (args.available) {
      await logStandEvent(ctx, access.user, s, "confirmed", { note: args.note?.trim() || "Developer confirmed it is available" });
      return;
    }
    if (status !== "available") throw new ConvexError(`Stand ${s.number} is ${STATUS_NAMES[status].toLowerCase()} already`);
    await ctx.db.patch(s._id, { status: "sold_other", external: { date: today, notes: args.note?.trim() || "Developer said it is taken", byUserId: access.user._id }, updatedAt: Date.now() });
    await logStandEvent(ctx, access.user, s, "status", { from: "available", to: "sold_other", note: args.note?.trim() || "Developer said it is taken" });
    await notifyStandChange(ctx, s, "sold_other");
  },
});
