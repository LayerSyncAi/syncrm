/**
 * SyncEstate modules and the fixed role list.
 *
 * SynCRM is one module in a suite that shares one login, one set of users and
 * one list of contacts and properties (the Hub). An organisation has a set of
 * modules switched on (`organizations.enabledModules`), by its own admin in
 * Agency settings or by LayerSync; a user reaches a module when the org has it
 * switched on AND their role allows it.
 *
 * Kept dependency-free so the rules can be unit-tested and imported from both
 * Convex functions and the Next.js app.
 */
import { v } from "convex/values";

export const MODULE_KEYS = ["crm", "stay", "worth", "finance", "dev", "media"] as const;
export type ModuleKey = (typeof MODULE_KEYS)[number];

export const moduleKeyValidator = v.union(
  v.literal("crm"),
  v.literal("stay"),
  v.literal("worth"),
  v.literal("finance"),
  v.literal("dev"),
  v.literal("media")
);

/** Where a notification-centre alert comes from: a module, or the Hub itself. */
export const NOTIFICATION_MODULES = ["hub", ...MODULE_KEYS] as const;
export type NotificationModule = (typeof NOTIFICATION_MODULES)[number];

export const notificationModuleValidator = v.union(
  v.literal("hub"),
  v.literal("crm"),
  v.literal("stay"),
  v.literal("worth"),
  v.literal("finance"),
  v.literal("dev"),
  v.literal("media")
);

/**
 * Organisations created before the Hub existed have no `enabledModules`.
 * They keep exactly what they had: the CRM and the brochure studio.
 */
export const LEGACY_DEFAULT_MODULES: readonly ModuleKey[] = ["crm", "media"];

/**
 * Fixed role list (BRD Hub §4). `users.role` stays the coarse admin/agent
 * switch; an agent can hold any number of these on top. An admin is the
 * agency director and needs none of them.
 */
export const ESTATE_ROLES = [
  "sales_manager",
  "property_manager",
  "accounts",
  "marketing",
  "valuer",
  "signing_valuer",
  "valuations_admin",
] as const;
export type EstateRole = (typeof ESTATE_ROLES)[number];

export const estateRoleValidator = v.union(
  v.literal("sales_manager"),
  v.literal("property_manager"),
  v.literal("accounts"),
  v.literal("marketing"),
  v.literal("valuer"),
  v.literal("signing_valuer"),
  v.literal("valuations_admin")
);

export const ESTATE_ROLE_LABELS: Record<EstateRole, string> = {
  sales_manager: "Sales manager",
  property_manager: "Property manager",
  accounts: "Accounts",
  marketing: "Marketing",
  valuer: "Valuer",
  signing_valuer: "Signing valuer",
  valuations_admin: "Valuations admin",
};

/** Which roles open which module for a non-admin user. */
const MODULE_ROLES: Record<ModuleKey, readonly EstateRole[] | "everyone"> = {
  // Every existing agent already works in the CRM and the studio; the Hub
  // must not take that away from them.
  crm: "everyone",
  media: "everyone",
  stay: ["property_manager", "accounts"],
  worth: ["valuer", "signing_valuer", "valuations_admin", "accounts"],
  // Sales agents see their own commission statement from the CRM instead.
  finance: ["accounts", "property_manager"],
  // Every agent can see what is available and reserve a stand; selling,
  // pricing and payments are for directors, sales managers and accounts.
  dev: "everyone",
};

type OrgLike = { enabledModules?: readonly ModuleKey[] | null } | null | undefined;

/**
 * Module access comes from one of two places:
 *
 * - Groups (moduleAccessMode "groups"): the user opens their group's modules
 *   plus any extra modules given to them alone. `groupModules` and
 *   `groupRoles` are copies of the group's settings, kept in step by
 *   convex/userGroups.ts so these rules stay pure and synchronous.
 * - Job roles (no moduleAccessMode): users set up before groups existed keep
 *   exactly the access their roles gave them (MODULE_ROLES), until an admin
 *   puts them in a group. Nobody loses access when groups go live.
 *
 * Admins open every module the agency has, either way.
 */
export type UserLike = {
  role: "admin" | "agent";
  estateRoles?: readonly EstateRole[] | null;
  moduleAccessMode?: "groups" | null;
  groupModules?: readonly ModuleKey[] | null;
  groupRoles?: readonly EstateRole[] | null;
  extraModules?: readonly ModuleKey[] | null;
};

export function orgModules(org: OrgLike): ModuleKey[] {
  const list = org?.enabledModules ?? LEGACY_DEFAULT_MODULES;
  // Keep registry order regardless of how the list was stored.
  return MODULE_KEYS.filter((k) => list.includes(k));
}

/** The user's own job roles plus the ones their group gives them. */
export function effectiveEstateRoles(user: UserLike): EstateRole[] {
  const all = [...(user.estateRoles ?? []), ...(user.groupRoles ?? [])];
  return ESTATE_ROLES.filter((r) => all.includes(r));
}

export function hasEstateRole(user: UserLike, role: EstateRole): boolean {
  return effectiveEstateRoles(user).includes(role);
}

export function usesGroupAccess(user: UserLike): boolean {
  return user.moduleAccessMode === "groups";
}

/** Modules a job-role (pre-groups) user could open, ignoring the agency's switches. */
export function legacyRoleModules(user: UserLike): ModuleKey[] {
  return MODULE_KEYS.filter((k) => {
    const allowed = MODULE_ROLES[k];
    return allowed === "everyone" || allowed.some((r) => hasEstateRole(user, r));
  });
}

export function userCanUseModule(user: UserLike, org: OrgLike, key: ModuleKey): boolean {
  if (!orgModules(org).includes(key)) return false;
  if (user.role === "admin") return true;
  if (usesGroupAccess(user)) {
    return !!user.groupModules?.includes(key) || !!user.extraModules?.includes(key);
  }
  const allowed = MODULE_ROLES[key];
  if (allowed === "everyone") return true;
  return allowed.some((r) => hasEstateRole(user, r));
}

/** Why a user can open a module, for the admin's Users screen. */
export type ModuleAccessSource = "admin" | "group" | "extra" | "roles";

export function moduleAccessSource(user: UserLike, org: OrgLike, key: ModuleKey): ModuleAccessSource | null {
  if (!userCanUseModule(user, org, key)) return null;
  if (user.role === "admin") return "admin";
  if (!usesGroupAccess(user)) return "roles";
  return user.groupModules?.includes(key) ? "group" : "extra";
}

export function userModules(user: UserLike, org: OrgLike): ModuleKey[] {
  return orgModules(org).filter((k) => userCanUseModule(user, org, k));
}

/**
 * Each module's home route. Mirrors `homeHref` in src/config/modules.ts,
 * repeated here so server code never imports the front-end registry.
 */
export const MODULE_HOME_HREFS: Record<ModuleKey, string> = {
  crm: "/app/dashboard",
  stay: "/app/stay",
  worth: "/app/worth",
  finance: "/app/finance",
  dev: "/app/dev",
  media: "/app/syncmedia",
};

export const HUB_HREF = "/app/hub";

/** The module each role works in day to day, which decides where they land. */
const ROLE_HOME_MODULE: Record<EstateRole, ModuleKey> = {
  sales_manager: "crm",
  property_manager: "stay",
  accounts: "finance",
  marketing: "media",
  valuer: "worth",
  signing_valuer: "worth",
  valuations_admin: "worth",
};

/**
 * HB-51: where a user lands after signing in. Directors land on the Hub. A
 * staff member whose roles all point at one module lands in it; one whose
 * roles span several lands on the Hub to choose. With no role, a sales agent
 * lands in the CRM.
 */
export function landingHref(user: UserLike, org: OrgLike): string {
  if (user.role === "admin") return HUB_HREF;
  const homes = new Set<ModuleKey>();
  for (const r of effectiveEstateRoles(user)) {
    const key = ROLE_HOME_MODULE[r];
    if (userCanUseModule(user, org, key)) homes.add(key);
  }
  if (homes.size === 1) return MODULE_HOME_HREFS[[...homes][0]];
  if (homes.size > 1) return HUB_HREF;
  if (usesGroupAccess(user)) {
    // A group member who opens exactly one module goes straight to it.
    const mine = userModules(user, org);
    return mine.length === 1 ? MODULE_HOME_HREFS[mine[0]] : HUB_HREF;
  }
  return userCanUseModule(user, org, "crm") ? MODULE_HOME_HREFS.crm : HUB_HREF;
}

/** Display names used in alert emails ("hub" is the Hub itself). */
export const NOTIFICATION_MODULE_LABELS: Record<NotificationModule, string> = {
  hub: "SyncEstate",
  crm: "SynCRM",
  stay: "SyncStay",
  worth: "SyncWorth",
  finance: "SyncFinance",
  dev: "SyncDev",
  media: "SyncMedia",
};

/** HB-61: alert sources a user may choose to receive by email. */
export function emailAlertChoices(user: UserLike, org: OrgLike): NotificationModule[] {
  return ["hub", ...userModules(user, org)];
}

/**
 * One headline figure on the Hub director dashboard. Each module serves its
 * own list from a `hubSummary` query; the Hub renders them uniformly. Values
 * are pre-formatted on the server because a module may need to show two
 * currencies side by side (USD and ZiG are never converted).
 */
export type HubFigure = {
  label: string;
  value: string;
  hint?: string;
  tone?: "default" | "good" | "warning";
  href?: string;
};

/** What each job role does inside a module, for the admin's group and user screens. */
export const ESTATE_ROLE_HINTS: Record<EstateRole, string> = {
  sales_manager: "Prices, sells and takes payments on stands in SyncDev.",
  property_manager: "Runs the SyncStay properties assigned to them and edits leases.",
  accounts: "Sees every record in SyncFinance and SyncStay, and handles fees in SyncWorth.",
  marketing: "Sends SyncNotify campaigns.",
  valuer: "Inspects and values the SyncWorth jobs assigned to them.",
  signing_valuer: "Reviews, approves and issues SyncWorth reports.",
  valuations_admin: "Logs SyncWorth instructions, assigns jobs and sends reports.",
};

/** The modules where each job role makes a difference. */
export const ESTATE_ROLE_MODULES: Record<EstateRole, readonly ModuleKey[]> = {
  sales_manager: ["crm", "dev"],
  property_manager: ["stay", "finance"],
  accounts: ["finance", "stay", "worth", "dev"],
  marketing: ["media", "crm"],
  valuer: ["worth"],
  signing_valuer: ["worth"],
  valuations_admin: ["worth"],
};
