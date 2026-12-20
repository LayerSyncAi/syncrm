/**
 * Groups and module access (the admin's Users screen).
 *
 * An agency admin sorts staff into groups (Sales, Finance, Property
 * management...). Everyone in a group opens the group's modules; one person
 * can be given extra modules on top. Admins open every module the agency has.
 *
 * Each member carries a copy of their group's modules and job roles
 * (users.groupModules / groupRoles) so the access rules in lib/modules.ts stay
 * pure. Every write here keeps those copies in step with the group.
 *
 * Seats (lib/moduleSeats.ts) are checked on every change that gives people a
 * module. LayerSync platform admins who have opened an agency can manage all
 * of this too (helpers.requirePeopleAdmin); their changes are logged as theirs.
 */
import { ConvexError, v } from "convex/values";
import { mutation, query, MutationCtx, QueryCtx } from "./_generated/server";
import { Doc, Id } from "./_generated/dataModel";
import { adminActorLabel, requirePeopleAdmin } from "./helpers";
import { recordAudit } from "./logs";
import {
  ESTATE_ROLES,
  ESTATE_ROLE_LABELS,
  EstateRole,
  MODULE_KEYS,
  ModuleKey,
  NOTIFICATION_MODULE_LABELS,
  estateRoleValidator,
  moduleAccessSource,
  moduleKeyValidator,
  orgModules,
  usesGroupAccess,
} from "./lib/modules";
import { seatLimit, seatOverflow, seatUsage } from "./lib/moduleSeats";

type Ctx = QueryCtx | MutationCtx;

const MAX_GROUP_NAME = 60;

const moduleName = (k: ModuleKey) => NOTIFICATION_MODULE_LABELS[k];
const moduleList = (ks: readonly ModuleKey[]) => ks.map(moduleName).join(", ") || "none";
const roleList = (rs: readonly EstateRole[]) => rs.map((r) => ESTATE_ROLE_LABELS[r]).join(", ") || "none";
const personLabel = (u: Pick<Doc<"users">, "fullName" | "name" | "email">) => u.fullName || u.name || u.email || "user";

function sortModules(list: readonly ModuleKey[]): ModuleKey[] {
  return MODULE_KEYS.filter((k) => list.includes(k));
}

function sortRoles(list: readonly EstateRole[]): EstateRole[] {
  return ESTATE_ROLES.filter((r) => list.includes(r));
}

async function orgUsers(ctx: Ctx, orgId: Id<"organizations">) {
  return ctx.db
    .query("users")
    .withIndex("by_org", (q) => q.eq("orgId", orgId))
    .collect();
}

async function orgGroups(ctx: Ctx, orgId: Id<"organizations">) {
  return ctx.db
    .query("userGroups")
    .withIndex("by_org", (q) => q.eq("orgId", orgId))
    .collect();
}

async function loadOrg(ctx: Ctx, orgId: Id<"organizations">) {
  const org = await ctx.db.get(orgId);
  if (!org) throw new ConvexError("Organisation not found");
  return org;
}

async function loadGroup(ctx: Ctx, orgId: Id<"organizations">, groupId: Id<"userGroups">) {
  const group = await ctx.db.get(groupId);
  if (!group || group.orgId !== orgId) throw new ConvexError("That group no longer exists");
  return group;
}

const isMember = (u: Doc<"users">, groupId: Id<"userGroups">) => usesGroupAccess(u) && u.groupId === groupId;

/**
 * Throw when a change would put more people on a module than its seats allow.
 * `after` is the org's users as they would be once the change is saved.
 */
export function assertSeats(
  org: Doc<"organizations">,
  before: readonly Doc<"users">[],
  after: readonly (Pick<Doc<"users">, "role" | "isActive"> & Partial<Doc<"users">>)[]
) {
  const full = seatOverflow(before, after, org);
  if (full.length === 0) return;
  const detail = full.map((k) => `${moduleName(k)} (${seatLimit(org, k)} seats)`).join(", ");
  throw new ConvexError(
    `No free seats on ${detail}. Take someone else off the module, or contact LayerSync to add more seats.`
  );
}

/** The user fields that give a person their group's access. */
function groupCopy(group: Doc<"userGroups"> | null) {
  return {
    groupId: group?._id,
    groupModules: group ? sortModules(group.modules) : [],
    groupRoles: group ? sortRoles(group.estateRoles ?? []) : [],
  };
}

/**
 * Validate and build a person's access: their group (or none), the extra
 * modules given to them alone, and their own job roles.
 */
export async function buildAccessPatch(
  ctx: Ctx,
  org: Doc<"organizations">,
  args: { groupId?: Id<"userGroups"> | null; extraModules: readonly ModuleKey[]; estateRoles: readonly EstateRole[] }
) {
  const group = args.groupId ? await loadGroup(ctx, org._id, args.groupId) : null;
  const copy = groupCopy(group);
  const on = orgModules(org);
  const off = args.extraModules.filter((k) => !on.includes(k));
  if (off.length > 0) throw new ConvexError(`${moduleList(off)} is not switched on for your agency`);
  const extraModules = sortModules(args.extraModules.filter((k) => !copy.groupModules.includes(k)));
  return {
    moduleAccessMode: "groups" as const,
    ...copy,
    extraModules,
    estateRoles: sortRoles(args.estateRoles),
    group,
  };
}

// =====================
// The Users screen
// =====================

/**
 * Everything the admin's Users screen shows: the agency's modules with who
 * can open each and why, the groups, and every person's access.
 * LayerSync staff viewing an agency get the same and can change it.
 */
export const overview = query({
  args: {},
  handler: async (ctx) => {
    const me = await requirePeopleAdmin(ctx);
    const org = await ctx.db.get(me.orgId);
    if (!org) return null;
    const [users, groups] = await Promise.all([orgUsers(ctx, org._id), orgGroups(ctx, org._id)]);
    const modules = orgModules(org);
    const usage = seatUsage(users, org);
    const groupName = new Map(groups.map((g) => [g._id as string, g.name]));

    const people = users.map((u) => {
      const access = modules.flatMap((k) => {
        const source = moduleAccessSource(u, org, k);
        return source ? [{ key: k, source }] : [];
      });
      const groupId = usesGroupAccess(u) && u.groupId && groupName.has(u.groupId) ? u.groupId : null;
      return {
        _id: u._id,
        fullName: u.fullName,
        name: u.name,
        email: u.email,
        role: u.role,
        isActive: u.isActive,
        timezone: u.timezone,
        resetPasswordOnNextLogin: u.resetPasswordOnNextLogin,
        branchId: u.branchId,
        usesGroups: usesGroupAccess(u),
        groupId,
        groupName: groupId ? groupName.get(groupId) ?? null : null,
        extraModules: u.extraModules ?? [],
        estateRoles: u.estateRoles ?? [],
        groupRoles: u.groupRoles ?? [],
        access,
      };
    });

    const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);
    return {
      orgName: org.name,
      // LayerSync platform admins may manage a client's people too
      // (requirePeopleAdmin), so nobody sees this screen read-only. The flag
      // stays for older app builds; `asPlatform` lets screens say who is acting.
      readOnly: false,
      asPlatform: me.asPlatform,
      modules: modules.map((k) => ({
        key: k,
        used: usage[k],
        limit: seatLimit(org, k),
        holders: people
          .filter((p) => p.isActive)
          .flatMap((p) => {
            const a = p.access.find((x) => x.key === k);
            return a
              ? [{ userId: p._id, name: p.fullName || p.name || p.email || "Unknown", source: a.source, groupName: p.groupName }]
              : [];
          })
          .sort(byName),
      })),
      groups: groups
        .map((g) => ({
          _id: g._id,
          name: g.name,
          modules: sortModules(g.modules),
          estateRoles: sortRoles(g.estateRoles ?? []),
          memberCount: users.filter((u) => isMember(u, g._id)).length,
        }))
        .sort(byName),
      people,
    };
  },
});

// =====================
// Groups
// =====================

async function cleanGroupInput(
  ctx: MutationCtx,
  org: Doc<"organizations">,
  args: { name: string; modules: ModuleKey[]; estateRoles: EstateRole[] },
  existing: Doc<"userGroups"> | null
) {
  const name = args.name.trim().replace(/\s+/g, " ");
  if (!name) throw new ConvexError("Give the group a name");
  if (name.length > MAX_GROUP_NAME) throw new ConvexError(`Keep the group name under ${MAX_GROUP_NAME} characters`);
  const clash = (await orgGroups(ctx, org._id)).find(
    (g) => g._id !== existing?._id && g.name.toLowerCase() === name.toLowerCase()
  );
  if (clash) throw new ConvexError(`There is already a group called ${clash.name}`);

  const modules = sortModules(args.modules);
  if (modules.length === 0) throw new ConvexError("Pick at least one module for the group");
  // A module the agency has switched off may stay on a group that already had it.
  const on = orgModules(org);
  const off = modules.filter((k) => !on.includes(k) && !existing?.modules.includes(k));
  if (off.length > 0) throw new ConvexError(`${moduleList(off)} is not switched on for your agency`);
  return { name, modules, estateRoles: sortRoles(args.estateRoles) };
}

const groupArgs = {
  name: v.string(),
  modules: v.array(moduleKeyValidator),
  estateRoles: v.optional(v.array(estateRoleValidator)),
};

export const createGroup = mutation({
  args: groupArgs,
  handler: async (ctx, args) => {
    const admin = await requirePeopleAdmin(ctx);
    const org = await loadOrg(ctx, admin.orgId);
    const clean = await cleanGroupInput(ctx, org, { ...args, estateRoles: args.estateRoles ?? [] }, null);
    const now = Date.now();
    const groupId = await ctx.db.insert("userGroups", {
      orgId: org._id,
      ...clean,
      estateRoles: clean.estateRoles.length > 0 ? clean.estateRoles : undefined,
      createdBy: admin._id,
      createdAt: now,
      updatedAt: now,
    });
    await recordAudit(ctx, {
      actorUserId: admin._id,
      actorLabel: adminActorLabel(admin),
      action: "group.create",
      category: "user",
      description: `Created group ${clean.name}: ${moduleList(clean.modules)}`,
      targetType: "userGroup",
      targetId: groupId,
      targetLabel: clean.name,
      metadata: { modules: clean.modules, estateRoles: clean.estateRoles },
      orgId: org._id,
    });
    return groupId;
  },
});

/** Change a group. Everyone in it gets the new modules straight away. */
export const updateGroup = mutation({
  args: { groupId: v.id("userGroups"), ...groupArgs },
  handler: async (ctx, args) => {
    const admin = await requirePeopleAdmin(ctx);
    const org = await loadOrg(ctx, admin.orgId);
    const group = await loadGroup(ctx, org._id, args.groupId);
    const clean = await cleanGroupInput(ctx, org, { ...args, estateRoles: args.estateRoles ?? [] }, group);

    const users = await orgUsers(ctx, org._id);
    const updated = { ...group, ...clean };
    const copy = groupCopy(updated);
    const after = users.map((u) => (isMember(u, group._id) ? { ...u, ...copy } : u));
    assertSeats(org, users, after);

    await ctx.db.patch(group._id, {
      ...clean,
      estateRoles: clean.estateRoles.length > 0 ? clean.estateRoles : undefined,
      updatedAt: Date.now(),
    });
    const members = users.filter((u) => isMember(u, group._id));
    for (const m of members) {
      await ctx.db.patch(m._id, { ...copy, updatedAt: Date.now() });
    }
    await recordAudit(ctx, {
      actorUserId: admin._id,
      actorLabel: adminActorLabel(admin),
      action: "group.update",
      category: "user",
      description:
        `Changed group ${group.name}${group.name !== clean.name ? ` (now ${clean.name})` : ""}: ` +
        `${moduleList(group.modules)} → ${moduleList(clean.modules)}; ${members.length} ${members.length === 1 ? "person" : "people"} updated`,
      targetType: "userGroup",
      targetId: group._id,
      targetLabel: clean.name,
      metadata: {
        from: { name: group.name, modules: group.modules, estateRoles: group.estateRoles ?? [] },
        to: clean,
        members: members.length,
      },
      orgId: org._id,
    });
  },
});

/** Delete an empty group. People must be moved out first so nobody loses access by surprise. */
export const deleteGroup = mutation({
  args: { groupId: v.id("userGroups") },
  handler: async (ctx, args) => {
    const admin = await requirePeopleAdmin(ctx);
    const group = await loadGroup(ctx, admin.orgId, args.groupId);
    const members = (await orgUsers(ctx, admin.orgId)).filter((u) => isMember(u, group._id));
    if (members.length > 0) {
      throw new ConvexError(
        `Move the ${members.length} ${members.length === 1 ? "person" : "people"} in ${group.name} to another group first`
      );
    }
    await ctx.db.delete(group._id);
    await recordAudit(ctx, {
      actorUserId: admin._id,
      actorLabel: adminActorLabel(admin),
      action: "group.delete",
      category: "user",
      description: `Deleted group ${group.name}`,
      targetType: "userGroup",
      targetId: group._id,
      targetLabel: group.name,
      orgId: admin.orgId,
    });
  },
});

/** Starter groups an agency can add in one go, trimmed to the modules it has. */
const SUGGESTED_GROUPS: { name: string; modules: ModuleKey[]; estateRoles: EstateRole[] }[] = [
  { name: "Sales", modules: ["crm", "media", "dev"], estateRoles: [] },
  { name: "Finance", modules: ["finance"], estateRoles: ["accounts"] },
  { name: "Property management", modules: ["stay", "finance"], estateRoles: ["property_manager"] },
  { name: "Valuations", modules: ["worth"], estateRoles: ["valuer"] },
];

export const createSuggestedGroups = mutation({
  args: {},
  handler: async (ctx) => {
    const admin = await requirePeopleAdmin(ctx);
    const org = await loadOrg(ctx, admin.orgId);
    const on = orgModules(org);
    const taken = new Set((await orgGroups(ctx, org._id)).map((g) => g.name.toLowerCase()));
    const now = Date.now();
    const created: string[] = [];
    for (const s of SUGGESTED_GROUPS) {
      const modules = s.modules.filter((k) => on.includes(k));
      if (modules.length === 0 || taken.has(s.name.toLowerCase())) continue;
      await ctx.db.insert("userGroups", {
        orgId: org._id,
        name: s.name,
        modules,
        estateRoles: s.estateRoles.length > 0 ? s.estateRoles : undefined,
        createdBy: admin._id,
        createdAt: now,
        updatedAt: now,
      });
      created.push(s.name);
    }
    if (created.length > 0) {
      await recordAudit(ctx, {
        actorUserId: admin._id,
        actorLabel: adminActorLabel(admin),
        action: "group.create",
        category: "user",
        description: `Added starter groups: ${created.join(", ")}`,
        targetType: "organization",
        targetId: org._id,
        targetLabel: org.name,
        orgId: org._id,
      });
    }
    return created;
  },
});

// =====================
// One person's access
// =====================

/**
 * Put a person in a group (or none) and choose their extra modules and own
 * job roles. Moving them to another group changes their modules at once.
 */
export const setUserAccess = mutation({
  args: {
    userId: v.id("users"),
    groupId: v.optional(v.id("userGroups")),
    extraModules: v.array(moduleKeyValidator),
    estateRoles: v.array(estateRoleValidator),
  },
  handler: async (ctx, args) => {
    const admin = await requirePeopleAdmin(ctx);
    const target = await ctx.db.get(args.userId);
    if (!target || target.orgId !== admin.orgId) throw new ConvexError("User not found");
    const org = await loadOrg(ctx, admin.orgId);
    const { group, ...patch } = await buildAccessPatch(ctx, org, args);

    const users = await orgUsers(ctx, org._id);
    assertSeats(
      org,
      users,
      users.map((u) => (u._id === target._id ? { ...u, ...patch } : u))
    );
    await ctx.db.patch(target._id, { ...patch, updatedAt: Date.now() });

    const beforeGroup = usesGroupAccess(target) && target.groupId ? (await ctx.db.get(target.groupId))?.name : undefined;
    await recordAudit(ctx, {
      actorUserId: admin._id,
      actorLabel: adminActorLabel(admin),
      action: "user.access_change",
      category: "user",
      description:
        `Changed access for ${target.email || personLabel(target)}: ` +
        `group ${beforeGroup ?? (usesGroupAccess(target) ? "none" : "job roles")} → ${group?.name ?? "none"}; ` +
        `extra modules ${moduleList(patch.extraModules)}; roles ${roleList(patch.estateRoles)}`,
      targetType: "user",
      targetId: target._id,
      targetLabel: target.email,
      metadata: {
        from: {
          mode: target.moduleAccessMode ?? "roles",
          groupId: target.groupId,
          extraModules: target.extraModules ?? [],
          estateRoles: target.estateRoles ?? [],
        },
        to: { groupId: patch.groupId, extraModules: patch.extraModules, estateRoles: patch.estateRoles },
      },
      orgId: org._id,
    });
  },
});
