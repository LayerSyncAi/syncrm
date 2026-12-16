/**
 * Saved payment plans (Sync Dev 1.1). Admins set each developer's terms up
 * once, like SynCRM's commission split scenarios, and agents pick one on the
 * Sell form. A sale keeps a copy of the plan as signed (finStands.plan), so
 * editing or archiving a plan never changes a sale.
 */
import { ConvexError, v } from "convex/values";
import { mutation, query } from "../_generated/server";
import { Id } from "../_generated/dataModel";
import { devPlanTerms } from "../schemas/devShared";
import { devAudit, getDevelopment, requireManage, requireSales } from "./access";
import { checkTerms, describeTerms, type PlanTerms } from "./planLib";

function clean(t: PlanTerms): PlanTerms {
  const out: PlanTerms = {
    ...t,
    name: t.name.trim(),
    fees: t.fees.map((f) => ({ label: f.label.trim(), amount: f.amount || undefined, pct: f.pct || undefined })),
    milestones: t.milestones.map((m) => ({ label: m.label.trim(), pct: m.pct })),
  };
  if (out.interestMethod === "none") out.interestPctPerYear = undefined;
  const err = checkTerms(out);
  if (err) throw new ConvexError(err);
  return out;
}

/** Every plan, with the developments that offer it. Archived ones only when asked. */
export const list = query({
  args: { developmentId: v.optional(v.id("finDevelopments")), includeArchived: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    const access = await requireSales(ctx);
    const plans = await ctx.db
      .query("devPlans")
      .withIndex("by_org", (q) => q.eq("orgId", access.orgId))
      .collect();
    const devs = await ctx.db
      .query("finDevelopments")
      .withIndex("by_org", (q) => q.eq("orgId", access.orgId))
      .collect();
    const names = new Map(devs.map((d) => [d._id as string, d.name]));
    const defaults = new Map(devs.filter((d) => d.defaultPlanId).map((d) => [d._id as string, d.defaultPlanId as string]));
    return plans
      .filter((p) => (args.includeArchived || !p.archivedAt) && (!args.developmentId || !p.developmentIds.length || p.developmentIds.includes(args.developmentId)))
      .map((p) => ({
        _id: p._id,
        terms: p.terms,
        summary: describeTerms(p.terms),
        developmentIds: p.developmentIds,
        developments: p.developmentIds.map((id) => names.get(id) ?? "").filter(Boolean),
        archived: !!p.archivedAt,
        isDefault: !!args.developmentId && defaults.get(args.developmentId) === p._id,
      }))
      .sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || a.terms.name.localeCompare(b.terms.name));
  },
});

export const create = mutation({
  args: { terms: devPlanTerms, developmentIds: v.array(v.id("finDevelopments")) },
  handler: async (ctx, args) => {
    const access = await requireSales(ctx);
    requireManage(access);
    const terms = clean(args.terms);
    for (const id of args.developmentIds) await getDevelopment(ctx, access.orgId, id);
    const now = Date.now();
    const id = await ctx.db.insert("devPlans", { orgId: access.orgId, terms, developmentIds: args.developmentIds, createdByUserId: access.user._id, createdAt: now, updatedAt: now });
    await devAudit(ctx, access, { action: "dev.plan_create", description: `Added payment plan ${terms.name}`, targetType: "devPlan", targetId: id });
    return id;
  },
});

/** Change a plan. Sales already made keep the terms they were signed on. */
export const update = mutation({
  args: { planId: v.id("devPlans"), terms: devPlanTerms, developmentIds: v.array(v.id("finDevelopments")) },
  handler: async (ctx, args) => {
    const access = await requireSales(ctx);
    requireManage(access);
    const p = await ctx.db.get(args.planId);
    if (!p || p.orgId !== access.orgId) throw new ConvexError("Plan not found");
    const terms = clean(args.terms);
    for (const id of args.developmentIds) await getDevelopment(ctx, access.orgId, id);
    await ctx.db.patch(p._id, { terms, developmentIds: args.developmentIds, updatedAt: Date.now() });
    await devAudit(ctx, access, { action: "dev.plan_update", description: `Changed payment plan ${terms.name}`, targetType: "devPlan", targetId: p._id });
  },
});

/** Archive a plan so it is no longer offered, or bring it back. */
export const setArchived = mutation({
  args: { planId: v.id("devPlans"), archived: v.boolean() },
  handler: async (ctx, args) => {
    const access = await requireSales(ctx);
    requireManage(access);
    const p = await ctx.db.get(args.planId);
    if (!p || p.orgId !== access.orgId) throw new ConvexError("Plan not found");
    await ctx.db.patch(p._id, { archivedAt: args.archived ? Date.now() : undefined, updatedAt: Date.now() });
    if (args.archived) {
      // A development that started on this plan starts on none.
      const devs = await ctx.db
        .query("finDevelopments")
        .withIndex("by_org", (q) => q.eq("orgId", access.orgId))
        .collect();
      for (const d of devs) if (d.defaultPlanId === p._id) await ctx.db.patch(d._id, { defaultPlanId: undefined });
    }
    await devAudit(ctx, access, {
      action: args.archived ? "dev.plan_archive" : "dev.plan_restore",
      description: `${args.archived ? "Archived" : "Restored"} payment plan ${p.terms.name}`,
      targetType: "devPlan",
      targetId: p._id,
    });
  },
});

/** The plan a development's Sell form starts on. */
export const setDefault = mutation({
  args: { developmentId: v.id("finDevelopments"), planId: v.optional(v.id("devPlans")) },
  handler: async (ctx, args) => {
    const access = await requireSales(ctx);
    requireManage(access);
    const d = await getDevelopment(ctx, access.orgId, args.developmentId);
    if (args.planId) {
      const p = await ctx.db.get(args.planId);
      if (!p || p.orgId !== access.orgId || p.archivedAt) throw new ConvexError("Plan not found");
      if (p.developmentIds.length && !p.developmentIds.includes(d._id)) throw new ConvexError(`${p.terms.name} is not offered on ${d.name}`);
    }
    await ctx.db.patch(d._id, { defaultPlanId: args.planId as Id<"devPlans"> | undefined, updatedAt: Date.now() });
  },
});
