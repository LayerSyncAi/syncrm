/**
 * SyncEstate Hub: the shared layer every module runs on.
 *
 * Owns which modules an organisation has (switched on by its own admin or by
 * LayerSync platform staff), the SyncEstate roles a user holds, agency
 * settings, and the CRM's headline figures for the director dashboard. Stay and
 * Worth serve their own figures from `stay/dashboard.hubSummary` and
 * `worth/dashboard.hubSummary`.
 */
import { internalMutation, mutation, query } from "./_generated/server";
import { ConvexError, v } from "convex/values";
import {
  getCurrentUserOptional,
  getCurrentUserWithOrg,
  getEffectiveOrgId,
  requireAdmin,
  requirePlatformAdmin,
} from "./helpers";
import { recordAudit } from "./logs";
import { assertSeats } from "./userGroups";
import { normaliseSeatLimits, seatLimitsValidator } from "./lib/moduleSeats";
import {
  ESTATE_ROLE_LABELS,
  HubFigure,
  ModuleKey,
  effectiveEstateRoles,
  estateRoleValidator,
  landingHref,
  moduleKeyValidator,
  orgModules,
  userCanUseModule,
  userModules,
} from "./lib/modules";
import { Doc, Id } from "./_generated/dataModel";
import { MutationCtx } from "./_generated/server";

/**
 * Everything the app shell needs to draw the Hub and the module switcher.
 * Null when signed out or when there is no organisation in scope.
 */
export const getContext = query({
  args: {},
  handler: async (ctx) => {
    const me = await getCurrentUserOptional(ctx);
    if (!me) return null;
    const orgId = getEffectiveOrgId(me);
    if (!orgId) return null;
    const org = await ctx.db.get(orgId);
    if (!org) return null;
    // Platform staff viewing an org see it as its admin (helpers.ts).
    const viewer = me.orgId ? me : { ...me, role: "admin" as const };
    return {
      orgName: org.name,
      enabledModules: orgModules(org),
      myModules: userModules(viewer, org),
      // HB-51: the page this user opens on after signing in.
      landingHref: landingHref(viewer, org),
      estateRoles: effectiveEstateRoles(me),
      isAdmin: viewer.role === "admin",
      // SyncNotify sits in the Hub: directors and client-facing roles.
      canNotify:
        viewer.role === "admin" ||
        effectiveEstateRoles(me).some((r) => r === "accounts" || r === "marketing" || r === "sales_manager" || r === "property_manager"),
    };
  },
});

// =====================
// Modules
// =====================

async function applyModules(
  ctx: MutationCtx,
  org: Doc<"organizations">,
  modules: ModuleKey[],
  actor: { id?: Id<"users">; label: string }
) {
  const before = orgModules(org);
  const after = orgModules({ enabledModules: modules });
  await ctx.db.patch(org._id, { enabledModules: after, updatedAt: Date.now() });
  await recordAudit(ctx, {
    actorUserId: actor.id,
    actorLabel: actor.label,
    action: "org.modules_change",
    category: "system",
    description: `Modules changed by ${actor.label}: ${before.join(", ") || "none"} → ${after.join(", ") || "none"}`,
    targetType: "organization",
    targetId: org._id,
    targetLabel: org.name,
    metadata: { from: before, to: after },
    orgId: org._id,
  });
  return after;
}

/**
 * An agency admin chooses their own agency's modules in Agency settings.
 * Switching one off hides it and keeps its data. Platform view stays read-only.
 */
export const adminSetModules = mutation({
  args: { modules: v.array(moduleKeyValidator) },
  handler: async (ctx, args) => {
    const admin = await requireAdmin(ctx);
    if (args.modules.length === 0) throw new ConvexError("Keep at least one module switched on");
    const org = await ctx.db.get(admin.orgId);
    if (!org) throw new ConvexError("Organisation not found");
    return applyModules(ctx, org, args.modules, {
      id: admin._id,
      label: admin.fullName || admin.name || admin.email || "Admin",
    });
  },
});

/** HB-01: LayerSync switches modules on or off for an agency. */
export const setOrgModules = mutation({
  args: { orgId: v.id("organizations"), modules: v.array(moduleKeyValidator) },
  handler: async (ctx, args) => {
    const me = await requirePlatformAdmin(ctx);
    const org = await ctx.db.get(args.orgId);
    if (!org) throw new ConvexError("Organisation not found");
    return applyModules(ctx, org, args.modules, {
      id: me._id,
      label: me.email ?? "LayerSync",
    });
  },
});

/**
 * LayerSync sets how many people may open each module (seats). A module with
 * no number has no limit. Lowering a limit never takes anyone off a module;
 * it only stops the agency adding more people until they are under it.
 */
export const setOrgSeatLimits = mutation({
  args: { orgId: v.id("organizations"), seatLimits: seatLimitsValidator },
  handler: async (ctx, args) => {
    const me = await requirePlatformAdmin(ctx);
    const org = await ctx.db.get(args.orgId);
    if (!org) throw new ConvexError("Organisation not found");
    const before = org.seatLimits ?? {};
    const after = normaliseSeatLimits(args.seatLimits);
    await ctx.db.patch(org._id, { seatLimits: after, updatedAt: Date.now() });
    const describe = (l: typeof after) =>
      Object.entries(l)
        .map(([k, n]) => `${k} ${n}`)
        .join(", ") || "no limits";
    await recordAudit(ctx, {
      actorUserId: me._id,
      actorLabel: me.email ?? "LayerSync",
      action: "org.seat_limits_change",
      category: "system",
      description: `Seat limits changed by ${me.email ?? "LayerSync"}: ${describe(before)} → ${describe(after)}`,
      targetType: "organization",
      targetId: org._id,
      targetLabel: org.name,
      metadata: { from: before, to: after },
      orgId: org._id,
    });
    return after;
  },
});

/**
 * CLI equivalent, for deployments without a platform admin yet:
 *   npx convex run hub:setOrgModulesCli '{"slug":"acme","modules":["crm","stay","worth","media"]}'
 */
export const setOrgModulesCli = internalMutation({
  args: { slug: v.string(), modules: v.array(moduleKeyValidator) },
  handler: async (ctx, args) => {
    const org = await ctx.db
      .query("organizations")
      .withIndex("by_slug", (q) => q.eq("slug", args.slug.trim()))
      .unique();
    if (!org) throw new Error(`No organisation with slug "${args.slug}"`);
    return applyModules(ctx, org, args.modules, { label: "CLI" });
  },
});

// =====================
// Roles and agency settings (agency admin)
// =====================

/** HB-11: assign SyncEstate roles to a user of the admin's own org. */
export const adminSetEstateRoles = mutation({
  args: { userId: v.id("users"), roles: v.array(estateRoleValidator) },
  handler: async (ctx, args) => {
    const admin = await requireAdmin(ctx);
    const target = await ctx.db.get(args.userId);
    if (!target || target.orgId !== admin.orgId) throw new ConvexError("User not found");
    const roles = [...new Set(args.roles)];
    const before = target.estateRoles ?? [];
    // Job roles still decide modules for people not yet in a group.
    const org = await ctx.db.get(admin.orgId);
    if (org) {
      const everyone = await ctx.db
        .query("users")
        .withIndex("by_org", (q) => q.eq("orgId", admin.orgId))
        .collect();
      assertSeats(org, everyone, everyone.map((u) => (u._id === target._id ? { ...u, estateRoles: roles } : u)));
    }
    await ctx.db.patch(target._id, { estateRoles: roles, updatedAt: Date.now() });
    const label = (rs: readonly (keyof typeof ESTATE_ROLE_LABELS)[]) =>
      rs.map((r) => ESTATE_ROLE_LABELS[r]).join(", ") || "none";
    await recordAudit(ctx, {
      actorUserId: admin._id,
      actorLabel: admin.fullName || admin.name || admin.email,
      action: "user.estate_roles_change",
      category: "user",
      description: `Changed roles for ${target.email || "user"}: ${label(before)} → ${label(roles)}`,
      targetType: "user",
      targetId: target._id,
      targetLabel: target.email,
      metadata: { from: before, to: roles },
      orgId: admin.orgId,
    });
  },
});

/** HB-02: agency details printed on receipts, statements and reports. */
export const getOrgSettings = query({
  args: {},
  handler: async (ctx) => {
    const user = await getCurrentUserWithOrg(ctx);
    const org = await ctx.db.get(user.orgId);
    if (!org) return null;
    return {
      name: org.name,
      defaultCurrency: org.defaultCurrency ?? "USD",
      address: org.address ?? "",
      phone: org.phone ?? "",
      email: org.email ?? "",
      vatNumber: org.vatNumber ?? "",
    };
  },
});

export const updateOrgSettings = mutation({
  args: {
    name: v.string(),
    defaultCurrency: v.union(v.literal("USD"), v.literal("ZiG")),
    address: v.string(),
    phone: v.string(),
    email: v.string(),
    vatNumber: v.string(),
  },
  handler: async (ctx, args) => {
    const admin = await requireAdmin(ctx);
    const name = args.name.trim();
    if (!name) throw new ConvexError("Agency name is required");
    const clean = (s: string) => s.trim() || undefined;
    await ctx.db.patch(admin.orgId, {
      name,
      defaultCurrency: args.defaultCurrency,
      address: clean(args.address),
      phone: clean(args.phone),
      email: clean(args.email),
      vatNumber: clean(args.vatNumber),
      updatedAt: Date.now(),
    });
    await recordAudit(ctx, {
      actorUserId: admin._id,
      actorLabel: admin.fullName || admin.name || admin.email,
      action: "org.settings_update",
      category: "system",
      description: "Updated agency settings",
      targetType: "organization",
      targetId: admin.orgId,
      targetLabel: name,
      orgId: admin.orgId,
    });
  },
});

/**
 * HB-02: the agency's branches, with how many staff work from each. Readable
 * by everyone in the org; staff are assigned in admin/users.
 */
export const listBranches = query({
  args: {},
  handler: async (ctx) => {
    const user = await getCurrentUserWithOrg(ctx);
    const org = await ctx.db.get(user.orgId);
    const branches = org?.branches ?? [];
    if (branches.length === 0) return [];
    const staff = await ctx.db
      .query("users")
      .withIndex("by_org", (q) => q.eq("orgId", user.orgId))
      .take(1000);
    return branches.map((b) => ({
      id: b.id,
      name: b.name,
      userCount: staff.filter((u) => u.branchId === b.id).length,
    }));
  },
});

function cleanBranchName(name: string, others: { name: string }[]): string {
  const clean = name.trim();
  if (!clean) throw new ConvexError("Branch name is required");
  if (others.some((b) => b.name.toLowerCase() === clean.toLowerCase())) {
    throw new ConvexError(`There is already a branch called ${clean}`);
  }
  return clean;
}

async function auditBranch(
  ctx: MutationCtx,
  admin: Doc<"users"> & { orgId: Id<"organizations"> },
  action: string,
  description: string,
  metadata: Record<string, unknown>
) {
  await recordAudit(ctx, {
    actorUserId: admin._id,
    actorLabel: admin.fullName || admin.name || admin.email,
    action,
    category: "system",
    description,
    targetType: "organization",
    targetId: admin.orgId,
    metadata,
    orgId: admin.orgId,
  });
}

export const addBranch = mutation({
  args: { name: v.string() },
  handler: async (ctx, args) => {
    const admin = await requireAdmin(ctx);
    const org = await ctx.db.get(admin.orgId);
    if (!org) throw new ConvexError("Organisation not found");
    const branches = org.branches ?? [];
    const name = cleanBranchName(args.name, branches);
    // Stable id, so renaming keeps everyone assigned to the branch.
    const id = crypto.randomUUID().slice(0, 8);
    await ctx.db.patch(org._id, { branches: [...branches, { id, name }], updatedAt: Date.now() });
    await auditBranch(ctx, admin, "org.branch_add", `Added branch ${name}`, { id, name });
    return id;
  },
});

export const renameBranch = mutation({
  args: { id: v.string(), name: v.string() },
  handler: async (ctx, args) => {
    const admin = await requireAdmin(ctx);
    const org = await ctx.db.get(admin.orgId);
    const branches = org?.branches ?? [];
    const current = branches.find((b) => b.id === args.id);
    if (!org || !current) throw new ConvexError("Branch not found");
    const name = cleanBranchName(args.name, branches.filter((b) => b.id !== args.id));
    await ctx.db.patch(org._id, {
      branches: branches.map((b) => (b.id === args.id ? { ...b, name } : b)),
      updatedAt: Date.now(),
    });
    await auditBranch(ctx, admin, "org.branch_rename", `Renamed branch ${current.name} to ${name}`, {
      id: args.id,
      from: current.name,
      to: name,
    });
  },
});

/** Refused while staff are still assigned, so nobody is left on a branch that no longer exists. */
export const removeBranch = mutation({
  args: { id: v.string() },
  handler: async (ctx, args) => {
    const admin = await requireAdmin(ctx);
    const org = await ctx.db.get(admin.orgId);
    const branches = org?.branches ?? [];
    const current = branches.find((b) => b.id === args.id);
    if (!org || !current) throw new ConvexError("Branch not found");
    const staff = await ctx.db
      .query("users")
      .withIndex("by_org", (q) => q.eq("orgId", admin.orgId))
      .take(1000);
    const assigned = staff.filter((u) => u.branchId === args.id).length;
    if (assigned > 0) {
      throw new ConvexError(
        `${assigned} staff ${assigned === 1 ? "member works" : "members work"} from ${current.name}. Move them to another branch first.`
      );
    }
    await ctx.db.patch(org._id, {
      branches: branches.filter((b) => b.id !== args.id),
      updatedAt: Date.now(),
    });
    await auditBranch(ctx, admin, "org.branch_remove", `Removed branch ${current.name}`, {
      id: args.id,
      name: current.name,
    });
  },
});

// =====================
// Director dashboard: CRM figures
// =====================

function monthStartUtc(now: number): number {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
}

/**
 * HB-50 CRM figures: new leads this month, deals in pipeline, deals closed
 * this month. Null when the caller can't open the CRM, so the Hub can call
 * this unconditionally.
 */
export const crmSummary = query({
  args: {},
  handler: async (ctx): Promise<HubFigure[] | null> => {
    const me = await getCurrentUserOptional(ctx);
    if (!me) return null;
    const orgId = getEffectiveOrgId(me);
    if (!orgId) return null;
    const org = await ctx.db.get(orgId);
    const viewer = me.orgId ? me : { ...me, role: "admin" as const };
    if (!org || !userCanUseModule(viewer, org, "crm")) return null;

    const stages = await ctx.db
      .query("pipelineStages")
      .withIndex("by_org", (q) => q.eq("orgId", orgId))
      .collect();
    const terminal = new Map(stages.map((s) => [s._id, s.isTerminal ? s.terminalOutcome : "open"]));
    const leads = await ctx.db
      .query("leads")
      .withIndex("by_org", (q) => q.eq("orgId", orgId))
      .collect();
    // Directors see the agency; anyone else sees their own book.
    const mine = viewer.role === "admin" && !viewer.agentMode
      ? leads
      : leads.filter((l) => l.ownerUserId === viewer._id);
    const since = monthStartUtc(Date.now());
    let newThisMonth = 0;
    let open = 0;
    let wonThisMonth = 0;
    for (const l of mine) {
      if (l.isArchived) continue;
      if (l.createdAt >= since) newThisMonth++;
      const outcome = terminal.get(l.stageId);
      if (outcome === "open") open++;
      if (outcome === "won" && (l.closedAt ?? 0) >= since) wonThisMonth++;
    }
    return [
      { label: "New leads this month", value: String(newThisMonth), href: "/app/leads" },
      { label: "Deals in pipeline", value: String(open), href: "/app/leads" },
      { label: "Deals closed this month", value: String(wonThisMonth), tone: "good", href: "/app/reports" },
    ];
  },
});
