/**
 * SynCRM and SyncDev working together (Sync Dev 3.1 to 3.5).
 *
 *  - 3.1/3.2 A buyer or interested person with no match becomes a contact,
 *    and also a SynCRM lead with a Stand interest when the agency has SynCRM.
 *  - 3.2 Interest in stands lives in SyncDev (devStandInterests), so agencies
 *    without SynCRM still have a list. With SynCRM it shows on the lead too.
 *  - 3.3 One sale across both: reserving moves the deal to "Stand reserved",
 *    selling marks it Won, cancelling moves it back to where it was.
 *  - 3.4 A stand back on the market tells the agents of interested and
 *    fitting leads; one sold by another agency tells interested agents.
 *  - 3.5 Agents earn a share of the agency's commission on stand sales,
 *    by the SynCRM split, as the agency earns it.
 *
 * Every SynCRM step is skipped when the agency does not have SynCRM.
 */
import { ConvexError, v } from "convex/values";
import { mutation, query, MutationCtx, QueryCtx } from "../_generated/server";
import { Doc, Id } from "../_generated/dataModel";
import { orgModules } from "../lib/modules";
import { notifyUsers } from "../lib/notify";
import { feeOn, round2 } from "../finance/lib";
import { todayForOrg, userLabel } from "../stay/shared";
import { formatAmount, isValidDate } from "../stay/ledger";
import { categoryByKey, ensureAccount, getAccount, nextNumber, postTransaction } from "../finance/core";
import { finMethod } from "../schemas/finance";
import { requireSales, requireManage, canSeeSale, getDevelopment, devAudit } from "./access";
import { upsertBuyer } from "./sales";
import { logStandEvent } from "./events";
import { compareStandNumbers, effectiveStatus } from "./lib";
import { standFits } from "./planLib";

type Ctx = QueryCtx | MutationCtx;
type Actor = { user: Doc<"users">; orgId: Id<"organizations">; org: Doc<"organizations"> };

export function crmOn(org: Doc<"organizations"> | null | undefined): boolean {
  return orgModules(org).includes("crm");
}

async function orgStages(ctx: Ctx, orgId: Id<"organizations">) {
  return (
    await ctx.db
      .query("pipelineStages")
      .withIndex("by_org", (q) => q.eq("orgId", orgId))
      .collect()
  ).sort((a, b) => a.order - b.order);
}

/** The "Stand reserved" stage, added once just before the closing stages when first needed. */
async function reservedStage(ctx: MutationCtx, orgId: Id<"organizations">): Promise<Id<"pipelineStages"> | null> {
  const stages = await orgStages(ctx, orgId);
  const found = stages.find((s) => !s.isTerminal && s.name.trim().toLowerCase() === "stand reserved");
  if (found) return found._id;
  const open = stages.filter((s) => !s.isTerminal);
  if (!open.length) return null;
  const now = Date.now();
  return ctx.db.insert("pipelineStages", {
    name: "Stand reserved",
    description: "A SyncDev stand is reserved for this buyer.",
    order: open[open.length - 1].order + 0.5,
    isTerminal: false,
    terminalOutcome: null,
    orgId,
    createdAt: now,
    updatedAt: now,
  });
}

/**
 * The buyer's open SynCRM deal for stands, or a new one (3.1, 3.2). Creates
 * nothing when the agency has no SynCRM. A lead already open for this person
 * with a Stand interest is reused, so nobody is in the pipeline twice.
 */
export async function ensureStandLead(
  ctx: MutationCtx,
  actor: Actor,
  args: { contactId: Id<"contacts">; agentUserId: Id<"users">; developmentId: Id<"finDevelopments">; note?: string }
): Promise<Id<"leads"> | undefined> {
  if (!crmOn(actor.org)) return undefined;
  const contact = await ctx.db.get(args.contactId);
  if (!contact || contact.orgId !== actor.orgId) return undefined;
  const leads = await ctx.db
    .query("leads")
    .withIndex("by_contact", (q) => q.eq("contactId", contact._id))
    .collect();
  const open = leads.filter((l) => l.orgId === actor.orgId && !l.closedAt && !l.isArchived && l.interestType === "stand");
  const same = open.find((l) => !l.standPrefs?.developmentId || l.standPrefs.developmentId === args.developmentId) ?? open[0];
  if (same) {
    if (!same.standPrefs?.developmentId) await ctx.db.patch(same._id, { standPrefs: { ...(same.standPrefs ?? {}), developmentId: args.developmentId } });
    return same._id;
  }
  const first = (await orgStages(ctx, actor.orgId)).find((s) => !s.isTerminal);
  if (!first) return undefined;
  const now = Date.now();
  const dev = await ctx.db.get(args.developmentId);
  const leadId = await ctx.db.insert("leads", {
    contactId: contact._id,
    fullName: contact.name,
    phone: contact.phone || undefined,
    normalizedPhone: contact.normalizedPhone || undefined,
    email: contact.email,
    source: "walk_in",
    interestType: "stand",
    budgetCurrency: dev?.currency,
    preferredAreas: dev?.location ? [dev.location] : [],
    notes: args.note?.trim() || `From SyncDev${dev ? `, ${dev.name}` : ""}`,
    stageId: first._id,
    ownerUserId: args.agentUserId,
    standPrefs: { developmentId: args.developmentId },
    orgId: actor.orgId,
    createdAt: now,
    updatedAt: now,
  });
  // The contact shows under buyers once they have a deal.
  if (!contact.isBuyerTenant) await ctx.db.patch(contact._id, { isBuyerTenant: true, updatedAt: now });
  return leadId;
}

/** A reservation moves the deal to "Stand reserved", remembering where it was (3.3). */
export async function onStandReserved(ctx: MutationCtx, orgId: Id<"organizations">, leadId: Id<"leads"> | undefined) {
  if (!leadId) return;
  const lead = await ctx.db.get(leadId);
  if (!lead || lead.orgId !== orgId || lead.closedAt) return;
  const stageId = await reservedStage(ctx, orgId);
  if (!stageId || lead.stageId === stageId) return;
  await ctx.db.patch(lead._id, { stageId, devPreviousStageId: lead.devPreviousStageId ?? lead.stageId, updatedAt: Date.now() });
}

/** A released or lapsed reservation moves the deal back to where it was (3.3). */
export async function onStandReleased(ctx: MutationCtx, orgId: Id<"organizations">, leadId: Id<"leads"> | undefined) {
  if (!leadId) return;
  const lead = await ctx.db.get(leadId);
  if (!lead || lead.orgId !== orgId || lead.closedAt || lead.devSaleId) return;
  const stages = await orgStages(ctx, orgId);
  const current = stages.find((s) => s._id === lead.stageId);
  if (!current || current.name.trim().toLowerCase() !== "stand reserved") return;
  // Still reserving another stand for them: stay in Stand reserved.
  const today = await todayForOrg(ctx, orgId);
  const stillHeld = (await ctx.db.query("devStands").withIndex("by_org", (q) => q.eq("orgId", orgId)).collect()).some(
    (s) => s.reservedFor?.leadId === lead._id && effectiveStatus(s, today) === "reserved"
  );
  if (stillHeld) return;
  const back = stages.find((s) => s._id === lead.devPreviousStageId && !s.isTerminal) ?? stages.find((s) => !s.isTerminal);
  if (!back) return;
  await ctx.db.patch(lead._id, { stageId: back._id, devPreviousStageId: undefined, updatedAt: Date.now() });
}

/**
 * The deal a new sale should close: the one given if it is still open,
 * else the buyer's open Stand deal, else a new one. A deal that already
 * closed on another stand is never re-pointed at a second sale.
 */
export async function dealForSale(
  ctx: MutationCtx,
  actor: Actor,
  args: { leadId?: Id<"leads">; contactId?: Id<"contacts">; agentUserId: Id<"users">; developmentId: Id<"finDevelopments"> }
): Promise<Id<"leads"> | undefined> {
  if (args.leadId) {
    const lead = await ctx.db.get(args.leadId);
    if (lead && lead.orgId === actor.orgId && !lead.closedAt && !lead.devSaleId) return lead._id;
  }
  return args.contactId ? ensureStandLead(ctx, actor, { contactId: args.contactId, agentUserId: args.agentUserId, developmentId: args.developmentId }) : undefined;
}

/** A sale in SyncDev marks the deal Won, with the price as its value (3.3). */
export async function onStandSold(
  ctx: MutationCtx,
  orgId: Id<"organizations">,
  sale: { leadId?: Id<"leads">; _id: Id<"finStands">; price: number; currency: string; standNumber: string }
) {
  if (!sale.leadId) return;
  const lead = await ctx.db.get(sale.leadId);
  if (!lead || lead.orgId !== orgId || lead.devSaleId) return;
  const won = (await orgStages(ctx, orgId)).find((s) => s.isTerminal && s.terminalOutcome === "won");
  if (!won) return;
  const now = Date.now();
  await ctx.db.patch(lead._id, {
    stageId: won._id,
    devPreviousStageId: lead.devPreviousStageId ?? (lead.closedAt ? undefined : lead.stageId),
    closedAt: now,
    closeReason: `Stand ${sale.standNumber} sold in SyncDev`,
    dealValue: sale.price,
    dealCurrency: sale.currency,
    devSaleId: sale._id,
    updatedAt: now,
  });
}

/** A cancelled sale moves the deal back to the open stage it came from (3.3). */
export async function onSaleCancelled(ctx: MutationCtx, sale: Doc<"finStands">) {
  if (!sale.leadId) return;
  const lead = await ctx.db.get(sale.leadId);
  if (!lead || lead.orgId !== sale.orgId || lead.devSaleId !== sale._id) return;
  const stages = await orgStages(ctx, sale.orgId);
  const back = stages.find((s) => s._id === lead.devPreviousStageId && !s.isTerminal) ?? stages.filter((s) => !s.isTerminal && s.name.toLowerCase() !== "stand reserved").pop();
  if (!back) return;
  await ctx.db.patch(lead._id, { stageId: back._id, closedAt: undefined, closeReason: undefined, devSaleId: undefined, devPreviousStageId: undefined, updatedAt: Date.now() });
}

// ── 3.4 Stands that free up ──────────────────────────────────────────

/**
 * Stands back on the market, or sold by another agency. Tell the agents of
 * leads interested in them, and (when free again) of open Stand leads whose
 * wishes fit: development, size and budget. One alert per agent however many
 * stands changed, and the agency's leads are read once.
 */
export async function notifyStandsChange(ctx: MutationCtx, stands: Doc<"devStands">[], change: "available" | "sold_other") {
  if (!stands.length) return;
  const orgId = stands[0].orgId;
  const org = await ctx.db.get(orgId);
  const devs = new Map<string, Doc<"finDevelopments"> | null>();
  const leads =
    change === "available" && crmOn(org)
      ? (await ctx.db.query("leads").withIndex("by_org", (q) => q.eq("orgId", orgId)).collect()).filter((l) => l.interestType === "stand" && !l.closedAt && !l.isArchived)
      : [];
  // agent -> stand -> names
  const byAgent = new Map<string, Map<string, { stand: Doc<"devStands">; names: string[] }>>();
  const add = (agent: Id<"users"> | undefined, stand: Doc<"devStands">, who: string) => {
    if (!agent) return;
    const m = byAgent.get(agent) ?? new Map();
    const e = m.get(stand._id) ?? { stand, names: [] };
    e.names.push(who);
    m.set(stand._id, e);
    byAgent.set(agent, m);
  };
  for (const stand of stands) {
    if (!devs.has(stand.developmentId)) devs.set(stand.developmentId, await ctx.db.get(stand.developmentId));
    const dev = devs.get(stand.developmentId);
    if (!dev) continue;
    const interests = await ctx.db
      .query("devStandInterests")
      .withIndex("by_stand", (q) => q.eq("standId", stand._id))
      .collect();
    for (const i of interests) add(i.agentUserId ?? i.createdByUserId, stand, i.name);
    const already = new Set(interests.map((i) => i.contactId as string));
    for (const l of leads) {
      if (already.has(l.contactId)) continue;
      if (standFits({ developmentId: dev._id, sizeSqm: stand.sizeSqm, price: stand.price, currency: dev.currency }, { ...l.standPrefs, budgetMax: l.budgetMax, budgetCurrency: l.budgetCurrency })) add(l.ownerUserId, stand, l.fullName);
    }
  }
  for (const [agent, m] of byAgent) {
    const items = [...m.values()];
    const first = items[0];
    const dev = devs.get(first.stand.developmentId);
    const names = [...new Set(items.flatMap((x) => x.names))];
    const who = names.slice(0, 3).join(", ") + (names.length > 3 ? ` and ${names.length - 3} more` : "");
    const one = items.length === 1;
    const what = one ? `Stand ${first.stand.number}${dev ? ` in ${dev.name}` : ""}` : `${items.length} stands (${items.slice(0, 4).map((x) => x.stand.number).join(", ")}${items.length > 4 ? "..." : ""})`;
    await notifyUsers(ctx, [agent as Id<"users">], {
      orgId,
      module: "dev",
      kind: change === "available" ? "dev_stand_free" : "dev_stand_gone",
      title: change === "available" ? `${what} ${one ? "is" : "are"} available again` : `${what} ${one ? "was" : "were"} sold by another agency`,
      body: change === "available" ? `${one ? "It suits" : "They suit"} ${who}. Reach them before another agency does.` : `${who} ${names.length === 1 ? "was" : "were"} interested.`,
      href: one ? `/app/dev/developments/${first.stand.developmentId}?stand=${first.stand._id}` : `/app/dev/developments/${first.stand.developmentId}`,
    });
  }
}

export async function notifyStandChange(ctx: MutationCtx, stand: Doc<"devStands">, change: "available" | "sold_other") {
  await notifyStandsChange(ctx, [stand], change);
}

// ── 3.2 Interest in stands ───────────────────────────────────────────

/** Note that someone is interested in a stand: a name and phone are enough. */
export const addInterest = mutation({
  args: {
    standId: v.id("devStands"),
    name: v.string(),
    phone: v.optional(v.string()),
    contactId: v.optional(v.id("contacts")),
    agentUserId: v.optional(v.id("users")),
    note: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const access = await requireSales(ctx);
    const stand = await ctx.db.get(args.standId);
    if (!stand || stand.orgId !== access.orgId) throw new ConvexError("Stand not found");
    const name = args.name.trim();
    if (!name && !args.contactId) throw new ConvexError("Enter their name");
    let agentUserId = access.user._id;
    if (args.agentUserId && args.agentUserId !== access.user._id) {
      requireManage(access);
      const u = await ctx.db.get(args.agentUserId);
      if (!u || u.orgId !== access.orgId) throw new ConvexError("Agent not found");
      agentUserId = u._id;
    }
    const contactId = await upsertBuyer(ctx, access, { contactId: args.contactId, name, phone: args.phone });
    if (!contactId) throw new ConvexError("Enter their name");
    const contact = (await ctx.db.get(contactId))!;
    const existing = (await ctx.db.query("devStandInterests").withIndex("by_stand", (q) => q.eq("standId", stand._id)).collect()).find((i) => i.contactId === contactId);
    if (existing) return existing._id;
    const leadId = await ensureStandLead(ctx, access, { contactId, agentUserId, developmentId: stand.developmentId, note: args.note });
    const id = await ctx.db.insert("devStandInterests", {
      orgId: access.orgId,
      developmentId: stand.developmentId,
      standId: stand._id,
      contactId,
      leadId,
      name: contact.name,
      phone: args.phone?.trim() || contact.phone || undefined,
      agentUserId,
      note: args.note?.trim() || undefined,
      createdByUserId: access.user._id,
      createdAt: Date.now(),
    });
    await logStandEvent(ctx, access.user, stand, "edited", { note: `${contact.name} is interested` });
    return id;
  },
});

export const removeInterest = mutation({
  args: { interestId: v.id("devStandInterests") },
  handler: async (ctx, args) => {
    const access = await requireSales(ctx);
    const i = await ctx.db.get(args.interestId);
    if (!i || i.orgId !== access.orgId) throw new ConvexError("Not found");
    if (!access.canManage && (i.agentUserId ?? i.createdByUserId) !== access.user._id) throw new ConvexError("Only their agent or a sales manager can remove this");
    await ctx.db.delete(i._id);
  },
});

/** From a SynCRM lead: attach a SyncDev stand, the same as noting interest in SyncDev (3.2). */
export const attachStandToLead = mutation({
  args: { leadId: v.id("leads"), standId: v.id("devStands") },
  handler: async (ctx, args) => {
    const access = await requireSales(ctx);
    const lead = await ctx.db.get(args.leadId);
    if (!lead || lead.orgId !== access.orgId) throw new ConvexError("Lead not found");
    if (!access.canManage && lead.ownerUserId !== access.user._id) throw new ConvexError("This lead is another agent's");
    const stand = await ctx.db.get(args.standId);
    if (!stand || stand.orgId !== access.orgId) throw new ConvexError("Stand not found");
    const all = await ctx.db.query("devStandInterests").withIndex("by_stand", (q) => q.eq("standId", stand._id)).collect();
    if (all.some((i) => i.contactId === lead.contactId)) return;
    await ctx.db.insert("devStandInterests", {
      orgId: access.orgId,
      developmentId: stand.developmentId,
      standId: stand._id,
      contactId: lead.contactId,
      leadId: lead._id,
      name: lead.fullName,
      phone: lead.phone,
      agentUserId: lead.ownerUserId,
      createdByUserId: access.user._id,
      createdAt: Date.now(),
    });
    if (lead.interestType !== "stand" || !lead.standPrefs?.developmentId) {
      await ctx.db.patch(lead._id, { interestType: "stand", standPrefs: { ...(lead.standPrefs ?? {}), developmentId: lead.standPrefs?.developmentId ?? stand.developmentId }, updatedAt: Date.now() });
    }
    await logStandEvent(ctx, access.user, stand, "edited", { note: `${lead.fullName} is interested` });
  },
});

/** Set what a Stand lead is looking for (3.2): development, size, cash or terms. Budget stays on the lead. */
export const setStandPrefs = mutation({
  args: {
    leadId: v.id("leads"),
    developmentId: v.optional(v.id("finDevelopments")),
    minSqm: v.optional(v.number()),
    maxSqm: v.optional(v.number()),
    payment: v.optional(v.union(v.literal("cash"), v.literal("terms"), v.literal("either"))),
  },
  handler: async (ctx, args) => {
    const access = await requireSales(ctx);
    const lead = await ctx.db.get(args.leadId);
    if (!lead || lead.orgId !== access.orgId) throw new ConvexError("Lead not found");
    if (!access.canManage && lead.ownerUserId !== access.user._id) throw new ConvexError("This lead is another agent's");
    if (args.developmentId) await getDevelopment(ctx, access.orgId, args.developmentId);
    if (args.minSqm !== undefined && args.maxSqm !== undefined && args.minSqm > args.maxSqm) throw new ConvexError("The smallest size is bigger than the largest");
    const { leadId, ...prefs } = args;
    void leadId;
    await ctx.db.patch(lead._id, { interestType: "stand", standPrefs: prefs, updatedAt: Date.now() });
  },
});

/** Everyone interested across a development: a simple lead list for agencies without SynCRM. */
export const listInterests = query({
  args: { developmentId: v.id("finDevelopments") },
  handler: async (ctx, args) => {
    const access = await requireSales(ctx);
    await getDevelopment(ctx, access.orgId, args.developmentId);
    const rows = await ctx.db
      .query("devStandInterests")
      .withIndex("by_development", (q) => q.eq("developmentId", args.developmentId))
      .collect();
    const users = new Map((await ctx.db.query("users").withIndex("by_org", (q) => q.eq("orgId", access.orgId)).collect()).map((u) => [u._id as string, u]));
    const stands = new Map<string, Doc<"devStands"> | null>();
    for (const r of rows) if (!stands.has(r.standId)) stands.set(r.standId, await ctx.db.get(r.standId));
    const today = await todayForOrg(ctx, access.orgId);
    return rows
      .map((r) => {
        const s = stands.get(r.standId);
        const mine = (r.agentUserId ?? r.createdByUserId) === access.user._id;
        const open = access.canManage || mine;
        return {
          _id: r._id,
          standId: r.standId,
          standNumber: s?.number ?? "",
          standStatus: s ? effectiveStatus(s, today) : ("available" as const),
          name: open ? r.name : "Another agent's buyer",
          phone: open ? r.phone ?? "" : "",
          note: open ? r.note ?? "" : "",
          leadId: open ? r.leadId ?? null : null,
          agentName: userLabel(users.get((r.agentUserId ?? r.createdByUserId) as string)),
          mine,
          createdAt: r.createdAt,
        };
      })
      .sort((a, b) => compareStandNumbers(a.standNumber, b.standNumber) || a.name.localeCompare(b.name));
  },
});

/**
 * Who to call about a stand (3.4): the people interested in it, then open
 * Stand leads whose wishes fit, each with a phone for WhatsApp.
 */
export const standLeads = query({
  args: { standId: v.id("devStands") },
  handler: async (ctx, args) => {
    const access = await requireSales(ctx);
    const stand = await ctx.db.get(args.standId);
    if (!stand || stand.orgId !== access.orgId) return { interested: [], fitting: [], crm: false };
    const dev = await ctx.db.get(stand.developmentId);
    const users = new Map((await ctx.db.query("users").withIndex("by_org", (q) => q.eq("orgId", access.orgId)).collect()).map((u) => [u._id as string, u]));
    const interests = await ctx.db.query("devStandInterests").withIndex("by_stand", (q) => q.eq("standId", stand._id)).collect();
    // An agent sees only their own people's names and numbers (5.1).
    const interested = interests.map((i) => {
      const mine = (i.agentUserId ?? i.createdByUserId) === access.user._id;
      const open = access.canManage || mine;
      return {
        _id: i._id,
        name: open ? i.name : "Another agent's buyer",
        phone: open ? i.phone ?? "" : "",
        note: open ? i.note ?? "" : "",
        leadId: open ? i.leadId ?? null : null,
        agentName: userLabel(users.get((i.agentUserId ?? i.createdByUserId) as string)),
        canRemove: open,
      };
    });
    const crm = crmOn(access.org);
    const fitting: Array<{ leadId: Id<"leads">; name: string; phone: string; agentName: string }> = [];
    if (crm && dev) {
      const taken = new Set(interests.map((i) => i.contactId as string));
      const leads = await ctx.db.query("leads").withIndex("by_org", (q) => q.eq("orgId", access.orgId)).collect();
      for (const l of leads) {
        if (l.interestType !== "stand" || l.closedAt || l.isArchived || taken.has(l.contactId)) continue;
        // An agent sees their own leads only.
        if (!access.canManage && l.ownerUserId !== access.user._id) continue;
        if (standFits({ developmentId: dev._id, sizeSqm: stand.sizeSqm, price: stand.price, currency: dev.currency }, { ...l.standPrefs, budgetMax: l.budgetMax, budgetCurrency: l.budgetCurrency })) {
          fitting.push({ leadId: l._id, name: l.fullName, phone: l.phone ?? "", agentName: userLabel(users.get(l.ownerUserId)) });
        }
        if (fitting.length >= 10) break;
      }
    }
    return { interested, fitting, crm };
  },
});

/** For a SynCRM lead: the stands they are interested in, and stands to attach (3.2). */
export const leadStands = query({
  args: { leadId: v.id("leads") },
  handler: async (ctx, args) => {
    const user = await requireSalesOptional(ctx);
    if (!user) return null;
    const lead = await ctx.db.get(args.leadId);
    if (!lead || lead.orgId !== user.orgId) return null;
    const rows = await ctx.db.query("devStandInterests").withIndex("by_lead", (q) => q.eq("leadId", lead._id)).collect();
    const today = await todayForOrg(ctx, user.orgId);
    const out = [];
    for (const r of rows) {
      const s = await ctx.db.get(r.standId);
      const d = await ctx.db.get(r.developmentId);
      if (!s || !d) continue;
      out.push({ _id: r._id, standId: s._id, developmentId: d._id, development: d.name, number: s.number, status: effectiveStatus(s, today), price: s.price, currency: d.currency, sizeSqm: s.sizeSqm ?? null });
    }
    const sale = lead.devSaleId ? await ctx.db.get(lead.devSaleId) : null;
    return {
      stands: out,
      prefs: lead.standPrefs ?? null,
      isStand: lead.interestType === "stand",
      sale: sale && sale.status !== "cancelled" ? { _id: sale._id, standNumber: sale.standNumber } : null,
    };
  },
});

async function requireSalesOptional(ctx: Ctx) {
  try {
    return await requireSales(ctx);
  } catch {
    return null;
  }
}

/** Stands to attach to a lead, from SyncDev, by development and number (3.2: SynCRM's Attach search). */
export const searchStands = query({
  args: { q: v.string() },
  handler: async (ctx, args) => {
    const access = await requireSalesOptional(ctx);
    if (!access) return [];
    const term = args.q.trim().toLowerCase();
    if (term.length < 1) return [];
    const today = await todayForOrg(ctx, access.orgId);
    const devs = (await ctx.db.query("finDevelopments").withIndex("by_org", (q) => q.eq("orgId", access.orgId)).collect()).filter((d) => !d.archivedAt);
    const out = [];
    for (const d of devs) {
      const devMatch = d.name.toLowerCase().includes(term);
      const stands = await ctx.db.query("devStands").withIndex("by_development", (q) => q.eq("developmentId", d._id)).collect();
      for (const s of stands) {
        const status = effectiveStatus(s, today);
        if (status !== "available") continue;
        if (!devMatch && !s.number.toLowerCase().includes(term) && !`${d.name} ${s.number}`.toLowerCase().includes(term)) continue;
        out.push({ _id: s._id, number: s.number, development: d.name, price: s.price, currency: d.currency, sizeSqm: s.sizeSqm ?? null });
        if (out.length >= 20) return out;
      }
    }
    return out;
  },
});

// ── 3.3 From a Won deal to a sale ────────────────────────────────────

/**
 * When a Stand deal is marked Won in SynCRM and has no sale yet, the stand to
 * open the Sell form on: the one reserved for this buyer, else the one they
 * are interested in. Null when there is nothing to sell.
 */
export async function standToSell(ctx: QueryCtx | MutationCtx, lead: Doc<"leads">): Promise<{ developmentId: Id<"finDevelopments">; standId: Id<"devStands"> } | null> {
  if (lead.interestType !== "stand" || lead.devSaleId || !lead.orgId) return null;
  const orgId = lead.orgId;
  const today = await todayForOrg(ctx, orgId);
  const stands = await ctx.db.query("devStands").withIndex("by_org", (q) => q.eq("orgId", orgId)).collect();
  const reserved = stands.find((s) => effectiveStatus(s, today) === "reserved" && (s.reservedFor?.leadId === lead._id || s.reservedFor?.contactId === lead.contactId));
  if (reserved) return { developmentId: reserved.developmentId, standId: reserved._id };
  const interests = await ctx.db.query("devStandInterests").withIndex("by_lead", (q) => q.eq("leadId", lead._id)).collect();
  for (const i of interests) {
    const s = stands.find((x) => x._id === i.standId);
    if (s && effectiveStatus(s, today) === "available") return { developmentId: s.developmentId, standId: s._id };
  }
  return null;
}

// ── 3.5 Agent commission on stand sales ──────────────────────────────

/**
 * The agent's share of what the agency just earned on a stand sale, by the
 * development's SynCRM split, else the agency's default for company stock
 * (agent 50%). `base` is the stand-price part the agency's commission is on.
 */
export async function recordAgentCommission(
  ctx: MutationCtx,
  sale: Doc<"finStands">,
  dev: Doc<"finDevelopments">,
  e: { date: string; reference: string; base: number }
) {
  const agencyCommission = feeOn(e.base, dev.commissionPct);
  if (!(agencyCommission > 0)) return;
  const agentUserId = sale.agentUserId ?? sale.createdByUserId;
  const configs = await ctx.db.query("commissionConfigs").withIndex("by_org", (q) => q.eq("orgId", sale.orgId)).collect();
  const config =
    (dev.agentCommissionConfigId && configs.find((c) => c._id === dev.agentCommissionConfigId)) ||
    configs.find((c) => c.scenario === "company_property" && c.isDefault) ||
    configs.find((c) => c.scenario === "company_property");
  const agentPct = config?.leadAgentPercent ?? 50;
  const amount = round2((agencyCommission * agentPct) / 100);
  if (!(amount > 0)) return;
  await ctx.db.insert("devAgentCommissions", {
    orgId: sale.orgId,
    developmentId: dev._id,
    saleId: sale._id,
    agentUserId,
    date: e.date,
    reference: e.reference,
    currency: sale.currency,
    base: round2(e.base),
    agencyCommission,
    agentPct,
    amount,
    commissionConfigId: config?._id,
    status: "pending",
    createdAt: Date.now(),
  });
}

/**
 * A reversed payment takes its agent commission back. Call after the sale is
 * recomputed: if it is no longer fully paid, the "fully paid" commission goes
 * back too. Commission not yet paid out is simply reversed; commission the
 * agent was already paid becomes a take-back, a negative row that comes off
 * their next payout.
 */
export async function reverseAgentCommission(ctx: MutationCtx, saleId: Id<"finStands">, reference: string) {
  const rows = await ctx.db.query("devAgentCommissions").withIndex("by_sale", (q) => q.eq("saleId", saleId)).collect();
  const sale = await ctx.db.get(saleId);
  const unpaid = !!sale && sale.balance > 0;
  const takenBack = new Set(rows.filter((r) => r.takesBackId && r.status !== "reversed").map((r) => r.takesBackId as string));
  let today: string | null = null;
  for (const r of rows) {
    if (r.takesBackId) continue;
    if (!(r.reference === reference || (unpaid && r.reference === "fully paid"))) continue;
    if (r.status === "pending") {
      await ctx.db.patch(r._id, { status: "reversed" });
    } else if (r.status === "paid" && !takenBack.has(r._id)) {
      today = today ?? (await todayForOrg(ctx, r.orgId));
      await ctx.db.insert("devAgentCommissions", {
        orgId: r.orgId,
        developmentId: r.developmentId,
        saleId: r.saleId,
        agentUserId: r.agentUserId,
        date: today,
        reference: `${r.reference} reversed`,
        currency: r.currency,
        base: -r.base,
        agencyCommission: -r.agencyCommission,
        agentPct: r.agentPct,
        amount: -r.amount,
        commissionConfigId: r.commissionConfigId,
        status: "pending",
        takesBackId: r._id,
        createdAt: Date.now(),
      });
    }
  }
}

/**
 * A payout of stand commission was reversed in SyncFinance: what it paid is
 * owed to the agents again.
 */
export async function reopenAgentCommissionPayout(ctx: MutationCtx, payoutTxId: Id<"finTransactions">) {
  const rows = await ctx.db.query("devAgentCommissions").withIndex("by_payout_tx", (q) => q.eq("payoutTxId", payoutTxId)).collect();
  for (const r of rows) if (r.status === "paid") await ctx.db.patch(r._id, { status: "pending", paidAt: undefined, payoutTxId: undefined });
  return rows.length;
}

/**
 * A cancelled sale: commission not yet paid to the agent is taken back.
 * Commission already paid stays paid, and so does a take-back still owed.
 */
export async function reverseAllAgentCommission(ctx: MutationCtx, saleId: Id<"finStands">) {
  const rows = await ctx.db.query("devAgentCommissions").withIndex("by_sale", (q) => q.eq("saleId", saleId)).collect();
  for (const r of rows) if (r.status === "pending" && !r.takesBackId) await ctx.db.patch(r._id, { status: "reversed" });
}

/** Agents' commission on stand sales: an agent's own, or everyone's for managers (SyncFinance's "owed to agents"). */
export const listAgentCommissions = query({
  args: { mine: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    const access = await requireSalesOptional(ctx);
    if (!access) return null;
    const payouts = new Map<string, Doc<"finTransactions"> | null>();
    const rows =
      args.mine || !access.canManage
        ? await ctx.db.query("devAgentCommissions").withIndex("by_agent", (q) => q.eq("agentUserId", access.user._id)).collect()
        : await ctx.db.query("devAgentCommissions").withIndex("by_org", (q) => q.eq("orgId", access.orgId)).collect();
    const users = new Map((await ctx.db.query("users").withIndex("by_org", (q) => q.eq("orgId", access.orgId)).collect()).map((u) => [u._id as string, u]));
    const sales = new Map<string, Doc<"finStands"> | null>();
    const devs = new Map<string, Doc<"finDevelopments"> | null>();
    const out = [];
    for (const r of rows.filter((x) => x.orgId === access.orgId)) {
      if (!sales.has(r.saleId)) sales.set(r.saleId, await ctx.db.get(r.saleId));
      if (!devs.has(r.developmentId)) devs.set(r.developmentId, await ctx.db.get(r.developmentId));
      const s = sales.get(r.saleId);
      if (r.payoutTxId && !payouts.has(r.payoutTxId)) payouts.set(r.payoutTxId, await ctx.db.get(r.payoutTxId));
      const payout = r.payoutTxId ? payouts.get(r.payoutTxId) : null;
      out.push({
        _id: r._id,
        date: r.date,
        reference: r.reference,
        development: devs.get(r.developmentId)?.name ?? "",
        standNumber: s?.standNumber ?? "",
        buyerName: s && canSeeSale(access, s) ? s.buyerName : "",
        saleId: r.saleId,
        agentName: userLabel(users.get(r.agentUserId)),
        currency: r.currency,
        base: r.base,
        agencyCommission: r.agencyCommission,
        agentPct: r.agentPct,
        amount: r.amount,
        status: r.status,
        takesBack: !!r.takesBackId,
        // The SyncFinance payment that paid it, when there is one.
        payoutNumber: payout?.number ?? null,
      });
    }
    return {
      rows: out.sort((a, b) => (a.date < b.date ? 1 : -1)),
      canManage: access.canManage,
      // With SyncFinance, paying agents is a Finance payment: directors and accounts only.
      financeOn: access.financeOn,
      canPay: access.canManage && (!access.financeOn || access.canReverse),
    };
  },
});

/**
 * Mark agents' stand commission as paid out (managers). With SyncFinance it
 * is a real payment: one Finance payment per agent and currency, out of the
 * business account (or the cash float), so the books show it. Take-backs
 * ticked with it come off the payment; a payment cannot be nil or negative.
 */
export const markAgentCommissionsPaid = mutation({
  args: {
    ids: v.array(v.id("devAgentCommissions")),
    // For the SyncFinance payment. Date defaults to today, method to bank transfer.
    date: v.optional(v.string()),
    method: v.optional(finMethod),
    accountId: v.optional(v.id("finAccounts")),
    reference: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const access = await requireSales(ctx);
    requireManage(access);
    if (access.financeOn && !access.canReverse) throw new ConvexError("Paying agents is a SyncFinance payment. Ask a director or accounts.");
    const rows: Doc<"devAgentCommissions">[] = [];
    for (const id of args.ids) {
      const r = await ctx.db.get(id);
      if (!r || r.orgId !== access.orgId || r.status !== "pending") continue;
      if (!rows.some((x) => x._id === r._id)) rows.push(r);
    }
    // One payout per agent and currency.
    const groups = new Map<string, Doc<"devAgentCommissions">[]>();
    for (const r of rows) groups.set(`${r.agentUserId}|${r.currency}`, [...(groups.get(`${r.agentUserId}|${r.currency}`) ?? []), r]);
    const today = await todayForOrg(ctx, access.orgId);
    const date = args.date ?? today;
    if (!isValidDate(date)) throw new ConvexError("Enter a valid date");
    if (date > today) throw new ConvexError("The date cannot be in the future");
    const method = args.method ?? "bank_transfer";
    const account = args.accountId ? await getAccount(ctx, access.orgId, args.accountId) : null;
    const now = Date.now();
    let n = 0;
    const totals: string[] = [];
    const numbers: string[] = [];
    for (const list of groups.values()) {
      const { agentUserId, currency } = list[0];
      const net = round2(list.reduce((a, r) => a + r.amount, 0));
      const agent = await ctx.db.get(agentUserId);
      if (!(net > 0)) {
        throw new ConvexError(`What is taken back from ${userLabel(agent)} is more than the commission ticked. Tick more of their commission, or leave the take-back for their next payout.`);
      }
      let payoutTxId: Id<"finTransactions"> | undefined;
      if (access.financeOn) {
        const from = account ?? (await ensureAccount(ctx, access.orgId, method === "cash" ? "cash" : "business", currency));
        if (from.currency !== currency) throw new ConvexError(`${from.name} is in ${from.currency}; this commission is in ${currency}`);
        const number = await nextNumber(ctx, access.orgId, "payment");
        const stands = [...new Set(list.map((r) => r.saleId as string))];
        payoutTxId = await postTransaction(
          ctx,
          access,
          {
            date,
            kind: "payment",
            number,
            description: `Stand commission to ${userLabel(agent)} (${stands.length} ${stands.length === 1 ? "sale" : "sales"})`,
            method,
            reference: args.reference?.trim() || undefined,
            counterparty: userLabel(agent),
            agentUserId,
            developmentId: list.every((r) => r.developmentId === list[0].developmentId) ? list[0].developmentId : undefined,
          },
          [
            { currency, amount: -net, accountId: from._id },
            { currency, amount: -net, ledger: "agency", categoryId: await categoryByKey(ctx, access.orgId, "agent_commission") },
          ]
        );
        numbers.push(number);
      }
      for (const r of list) await ctx.db.patch(r._id, { status: "paid", paidAt: now, payoutTxId });
      n += list.length;
      totals.push(formatAmount(net, currency));
    }
    if (n) {
      await devAudit(ctx, access, {
        action: "dev.agent_commission_paid",
        description: `Marked ${n} stand commission ${n === 1 ? "row" : "rows"} to agents as paid (${totals.join(", ")})${numbers.length ? `: Finance ${numbers.join(", ")}` : ""}`,
        targetType: "organization",
        targetId: access.orgId,
      });
    }
    return { paid: n, payments: numbers };
  },
});

/** The SynCRM split used for agents' stand commission on a development (3.5). */
export const setAgentCommissionConfig = mutation({
  args: { developmentId: v.id("finDevelopments"), configId: v.optional(v.id("commissionConfigs")) },
  handler: async (ctx, args) => {
    const access = await requireSales(ctx);
    requireManage(access);
    const d = await getDevelopment(ctx, access.orgId, args.developmentId);
    if (args.configId) {
      const c = await ctx.db.get(args.configId);
      if (!c || c.orgId !== access.orgId) throw new ConvexError("Commission split not found");
    }
    await ctx.db.patch(d._id, { agentCommissionConfigId: args.configId, updatedAt: Date.now() });
  },
});

/** The agency's SynCRM splits, to pick one for stands. */
export const commissionConfigs = query({
  args: {},
  handler: async (ctx) => {
    const access = await requireSalesOptional(ctx);
    if (!access) return [];
    return (await ctx.db.query("commissionConfigs").withIndex("by_org", (q) => q.eq("orgId", access.orgId)).collect()).map((c) => ({
      _id: c._id,
      name: c.name,
      scenario: c.scenario,
      leadAgentPercent: c.leadAgentPercent,
      isDefault: c.isDefault,
    }));
  },
});

