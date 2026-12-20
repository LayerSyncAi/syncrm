import { ConvexError } from "convex/values";
import { QueryCtx, MutationCtx } from "./_generated/server";
import { getAuthUserId } from "@convex-dev/auth/server";
import { Doc, Id } from "./_generated/dataModel";
import {
  canAccessPropertyPrivatePure,
  canManagePropertyPure,
} from "./propertyAccessLib";

/**
 * Get the current user from the authenticated session using Convex Auth's getAuthUserId.
 * Returns null if not authenticated, user not found, or user is not active.
 */
export async function getCurrentUserOptional(ctx: QueryCtx | MutationCtx) {
  const userId = await getAuthUserId(ctx);
  if (!userId) return null;

  const user = await ctx.db.get(userId);
  if (!user || !user.isActive) return null;

  return user;
}

/**
 * Get the current user, throwing an error if not authenticated or not active.
 */
export async function getCurrentUser(ctx: QueryCtx | MutationCtx) {
  const userId = await getAuthUserId(ctx);
  if (!userId) {
    throw new ConvexError("Unauthorized");
  }

  const user = await ctx.db.get(userId);
  if (!user) {
    throw new ConvexError("User not found");
  }

  if (!user.isActive) {
    throw new ConvexError("User account is not active");
  }

  return user;
}

/**
 * Whether `ctx` can write. Convex builds a QueryCtx as {db, auth, storage,
 * runQuery} and a MutationCtx adds {scheduler, runMutation}, so the presence
 * of `scheduler` is a reliable (and type-narrowing) discriminator.
 */
export function isMutationCtx(ctx: QueryCtx | MutationCtx): ctx is MutationCtx {
  return "scheduler" in ctx;
}

/**
 * The organisation a user's requests are scoped to: their own org, or — for a
 * platform admin, who has no org of their own — the org they have opened in
 * the read-only platform view.
 */
export function getEffectiveOrgId(
  user: Pick<Doc<"users">, "orgId" | "isPlatformAdmin" | "platformViewOrgId">
): Id<"organizations"> | undefined {
  return user.orgId ?? (user.isPlatformAdmin ? user.platformViewOrgId : undefined);
}

export const PLATFORM_READ_ONLY_MESSAGE = "Platform view is read-only";

/**
 * Get the current user with their orgId, ensuring they belong to an org.
 * Returns the user object (which includes orgId).
 *
 * Platform admins (LayerSync staff, no orgId) viewing an organisation are
 * returned as an admin of that organisation for QUERIES only. Any mutation
 * reaching this helper while in platform view is rejected, which makes every
 * org-scoped write read-only for platform staff in one place.
 */
export async function getCurrentUserWithOrg(ctx: QueryCtx | MutationCtx) {
  const user = await getCurrentUser(ctx);
  if (user.orgId) {
    return user as typeof user & { orgId: Id<"organizations"> };
  }
  if (user.isPlatformAdmin && user.platformViewOrgId) {
    if (isMutationCtx(ctx)) {
      throw new ConvexError(PLATFORM_READ_ONLY_MESSAGE);
    }
    return {
      ...user,
      orgId: user.platformViewOrgId,
      role: "admin" as const,
      agentMode: false,
    };
  }
  throw new ConvexError("User is not associated with an organization");
}

/**
 * Require a platform (LayerSync staff) admin. Platform admins are not members
 * of any organisation; this gate is independent of the org-level `role`.
 */
export async function requirePlatformAdmin(ctx: QueryCtx | MutationCtx) {
  const user = await getCurrentUser(ctx);
  if (!user.isPlatformAdmin) {
    throw new ConvexError("Platform access required");
  }
  return user;
}

/**
 * Effective-admin check for DATA VISIBILITY. An admin who has toggled into
 * "Agent Mode" (users.agentMode === true) is treated as a normal agent so they
 * see only their own records. This intentionally does NOT affect hard
 * permission gates (requireAdmin, property management/private access) — those
 * always use the real `role`. Use this everywhere a query decides "all org
 * records vs. only mine", and keep using `user.role === "admin"` for gates.
 *
 * The implementation lives in the dependency-free `viewingFormLib` so it can be
 * unit-tested without the Convex runtime.
 */
export { isEffectiveAdmin } from "./viewingFormLib";

export async function requireAdmin(ctx: QueryCtx | MutationCtx) {
  const user = await getCurrentUserWithOrg(ctx);
  if (user.role !== "admin") {
    throw new ConvexError("Admin access required");
  }
  return user;
}

/**
 * Admin gate for managing an agency's PEOPLE: inviting users, roles, branches,
 * password resets, groups and module access.
 *
 * Agency admins pass as with requireAdmin. LayerSync platform admins who have
 * opened an agency (platformViewOrgId) also pass, in queries AND mutations, so
 * they can sort out a client's logins and access. Every other write in
 * platform view stays blocked by getCurrentUserWithOrg.
 *
 * `asPlatform` is true for LayerSync staff, so audit entries can say so.
 */
export async function requirePeopleAdmin(ctx: QueryCtx | MutationCtx) {
  const user = await getCurrentUser(ctx);
  if (user.orgId) {
    if (user.role !== "admin") throw new ConvexError("Admin access required");
    return { ...user, orgId: user.orgId, asPlatform: false };
  }
  if (user.isPlatformAdmin && user.platformViewOrgId) {
    return {
      ...user,
      orgId: user.platformViewOrgId,
      role: "admin" as const,
      agentMode: false,
      asPlatform: true,
    };
  }
  throw new ConvexError("User is not associated with an organization");
}

/** How an admin appears in audit logs; LayerSync staff are marked as such. */
export function adminActorLabel(
  user: Pick<Doc<"users">, "fullName" | "name" | "email"> & { asPlatform?: boolean }
): string {
  const name = user.fullName || user.name || user.email || "user";
  return user.asPlatform ? `LayerSync (${name})` : name;
}

/**
 * Verify that a record belongs to the same org as the current user.
 * Throws if the record's orgId doesn't match the user's orgId.
 */
export function assertOrgAccess(
  record: { orgId?: Id<"organizations"> } | null,
  userOrgId: Id<"organizations">
): void {
  if (!record) return;
  // Records without an orgId are legacy/global - allow access
  if (!record.orgId) return;
  if (record.orgId !== userOrgId) {
    throw new ConvexError("Access denied: record belongs to a different organization");
  }
}

// =====================
// Property-level access control
// =====================

type AuthedUser = Doc<"users">;

/**
 * Returns true if `user` may see a property's PRIVATE data (documents, mandate
 * info, collaborator list). The property record itself stays discoverable in
 * the shared listing — this gate is only for sensitive attributes.
 *
 * Access is granted to:
 *  - admins (org-scoped) — they bypass agent-level restrictions,
 *  - the owning agent(s) (ownerUserIds),
 *  - explicitly authorised collaborators (propertyCollaborators),
 *  - legacy fallback: the creator, only while a property predates the
 *    ownership migration (no ownershipType / empty ownerUserIds).
 */
export async function canAccessPropertyPrivate(
  ctx: QueryCtx | MutationCtx,
  property: Doc<"properties"> | null,
  user: AuthedUser
): Promise<boolean> {
  if (!property) return false;

  // Fast path: admins / owners / un-migrated creator don't need a DB lookup.
  if (canAccessPropertyPrivatePure(property, user, false)) return true;

  // Otherwise the only remaining route is an explicit collaborator grant.
  const collab = await ctx.db
    .query("propertyCollaborators")
    .withIndex("by_property_agent", (q) =>
      q.eq("propertyId", property._id).eq("agentId", user._id)
    )
    .first();
  return canAccessPropertyPrivatePure(property, user, !!collab);
}

/**
 * Throws a ConvexError when the user cannot access the property's private data.
 * Use in mutations / queries that must hard-fail (uploads, deletes, etc.).
 */
export async function assertCanAccessPropertyPrivate(
  ctx: QueryCtx | MutationCtx,
  property: Doc<"properties"> | null,
  user: AuthedUser
): Promise<void> {
  const allowed = await canAccessPropertyPrivate(ctx, property, user);
  if (!allowed) {
    throw new ConvexError(
      "Access denied: you are not authorised to view this property's documents or mandate information"
    );
  }
}

/**
 * Whether `user` may manage a property: edit details, reassign ownership, and
 * add/remove collaborators. Admins and owners qualify; collaborators do not.
 */
export function canManageProperty(
  property: Doc<"properties"> | null,
  user: AuthedUser
): boolean {
  return canManagePropertyPure(property, user);
}
