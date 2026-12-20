import { mutation, query, action, internalMutation, internalQuery } from "./_generated/server";
import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import {
  getCurrentUser,
  requireAdmin,
  requirePeopleAdmin,
  adminActorLabel,
  getCurrentUserOptional,
  getCurrentUserWithOrg,
} from "./helpers";
import { getAuthUserId } from "@convex-dev/auth/server";
import { recordAudit } from "./logs";
import { rebuildPasswordAccount, randomPassword } from "./lib/authReconcile";
import { assertEmailAvailable } from "./lib/accountChecks";
import { sendStaffSignInEmail } from "./email";
import { ESTATE_ROLE_LABELS, estateRoleValidator, moduleKeyValidator } from "./lib/modules";
import { assertSeats, buildAccessPatch } from "./userGroups";
import { Doc, Id } from "./_generated/dataModel";

/**
 * Admin-created and admin-reset logins get a fresh random temporary password,
 * emailed to the person and forced to change on first sign-in (HB-11). The
 * admin sees it only when the email could not be sent.
 */
type SignInIssued = { userId: Id<"users">; emailed: boolean; tempPassword: string | null };

/**
 * Group-based access chosen on the Users screen: the person's group (or none)
 * and the modules given to them alone. Without it (the phone app), job roles
 * decide their modules as before.
 */
const accessValidator = v.object({
  groupId: v.optional(v.id("userGroups")),
  extraModules: v.array(moduleKeyValidator),
});

function branchExists(org: Doc<"organizations"> | null, branchId: string): boolean {
  return !!org?.branches?.some((b) => b.id === branchId);
}

export const getMe = query({
  handler: async (ctx) => {
    return getCurrentUserOptional(ctx);
  },
});

// Distinguishes why getMe returned null: a deactivated account is a different
// situation from a session whose user record genuinely doesn't exist.
export const getAccountStatus = query({
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return "unauthenticated" as const;
    const user = await ctx.db.get(userId);
    if (!user) return "no_account" as const;
    if (!user.isActive) return "deactivated" as const;
    return "active" as const;
  },
});

/**
 * Used by the password provider (convex/auth.ts) after the password has been
 * checked, so a switched-off login is told so instead of being signed in.
 */
export const isActiveForSignIn = internalQuery({
  args: { userId: v.id("users") },
  handler: async (ctx, args): Promise<boolean> => {
    const user = await ctx.db.get(args.userId);
    return !!user && user.isActive;
  },
});

// Debug query to understand auth state - helps diagnose user lookup issues
export const debugAuthState = query({
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    const identity = await ctx.auth.getUserIdentity();

    let user = null;
    if (userId) {
      user = await ctx.db.get(userId);
    }

    return {
      authUserId: userId,
      userFound: !!user,
      user: user ? {
        id: user._id,
        email: user.email,
        isActive: user.isActive,
        role: user.role,
        orgId: user.orgId,
      } : null,
      identity: identity ? {
        subject: identity.subject,
        tokenIdentifier: identity.tokenIdentifier,
        email: identity.email,
        issuer: identity.issuer,
      } : null,
    };
  },
});

export const getMeRequired = query({
  handler: async (ctx) => {
    return getCurrentUser(ctx);
  },
});

export const adminListUsers = query({
  handler: async (ctx) => {
    const user = await requireAdmin(ctx);
    const allUsers = await ctx.db
      .query("users")
      .withIndex("by_org", (q) => q.eq("orgId", user.orgId))
      .collect();
    return allUsers;
  },
});

// Internal mutation to create a user record + auth account atomically
export const adminCreateUserInternal = internalMutation({
  args: {
    email: v.string(),
    fullName: v.string(),
    role: v.union(v.literal("admin"), v.literal("agent")),
    isActive: v.boolean(),
    estateRoles: v.optional(v.array(estateRoleValidator)),
    access: v.optional(accessValidator),
    branchId: v.optional(v.string()),
    adminId: v.id("users"),
    orgId: v.id("organizations"),
    passwordHash: v.string(),
  },
  handler: async (ctx, args) => {
    await assertEmailAvailable(ctx, args.email, args.orgId);

    const org = await ctx.db.get(args.orgId);
    if (args.branchId && !branchExists(org, args.branchId)) {
      throw new ConvexError("That branch no longer exists");
    }
    if (!org) throw new ConvexError("Organisation not found");
    // Admins open every module and need no SyncEstate roles.
    const estateRoles = args.role === "admin" ? [] : [...new Set(args.estateRoles ?? [])];
    const access = args.access
      ? await buildAccessPatch(ctx, org, { ...args.access, estateRoles })
      : null;
    const accessFields = access
      ? {
          moduleAccessMode: access.moduleAccessMode,
          groupId: access.groupId,
          groupModules: access.groupModules,
          groupRoles: access.groupRoles,
          extraModules: access.extraModules,
        }
      : {};

    // A new person takes a seat on every module they can open.
    const existing = await ctx.db
      .query("users")
      .withIndex("by_org", (q) => q.eq("orgId", args.orgId))
      .collect();
    assertSeats(org, existing, [
      ...existing,
      { role: args.role, isActive: args.isActive, estateRoles, ...accessFields },
    ]);

    const timestamp = Date.now();
    const userId = await ctx.db.insert("users", {
      email: args.email,
      fullName: args.fullName,
      name: args.fullName,
      role: args.role,
      isActive: args.isActive,
      orgId: args.orgId,
      estateRoles: estateRoles.length > 0 ? estateRoles : undefined,
      ...accessFields,
      branchId: args.branchId || undefined,
      resetPasswordOnNextLogin: true,
      showOnboardingInterface: true,
      createdAt: timestamp,
      updatedAt: timestamp,
    });

    // Create an auth account so the user can sign in with the temp password.
    // Uses the shared rebuild helper so that re-adding someone who was deleted
    // straight from the `users` table first purges any orphaned password
    // account for this email instead of creating a login-breaking duplicate.
    await rebuildPasswordAccount(ctx, {
      email: args.email,
      liveUserId: userId,
      passwordHash: args.passwordHash,
    });

    console.log(
      `[Admin] User created by admin ${args.adminId}: ${args.email} (${args.role}), resetPasswordOnNextLogin=true`
    );

    const admin = await ctx.db.get(args.adminId);
    const branchName = org?.branches?.find((b) => b.id === args.branchId)?.name;
    const roleNote = estateRoles.length > 0 ? `; roles: ${estateRoles.map((r) => ESTATE_ROLE_LABELS[r]).join(", ")}` : "";
    const groupNote = access ? `; group: ${access.group?.name ?? "none"}` : "";
    const branchNote = branchName ? `; branch: ${branchName}` : "";
    await recordAudit(ctx, {
      actorUserId: args.adminId,
      actorLabel: admin ? adminActorLabel({ ...admin, asPlatform: !admin.orgId && !!admin.isPlatformAdmin }) : undefined,
      action: "user.create",
      category: "user",
      description: `Invited ${args.fullName} (${args.email}) as ${args.role}${groupNote}${roleNote}${branchNote}`,
      targetType: "user",
      targetId: userId,
      targetLabel: args.email,
      metadata: {
        role: args.role,
        isActive: args.isActive,
        estateRoles,
        branchId: args.branchId,
        groupId: access?.groupId,
        extraModules: access?.extraModules,
      },
      orgId: args.orgId,
    });

    return { userId, orgName: org?.name ?? "Your agency" };
  },
});

// Action: Admin invites a staff member (HB-11). Creates the login with a
// one-off random password and emails it to them.
export const adminCreateUser = action({
  args: {
    email: v.string(),
    fullName: v.string(),
    role: v.union(v.literal("admin"), v.literal("agent")),
    isActive: v.boolean(),
    estateRoles: v.optional(v.array(estateRoleValidator)),
    access: v.optional(accessValidator),
    branchId: v.optional(v.string()),
  },
  handler: async (ctx, args): Promise<SignInIssued> => {
    // Verify caller is admin
    const adminId = await getAuthUserId(ctx);
    if (!adminId) throw new Error("Unauthorized");
    const admin = await ctx.runQuery(internal.users.getAdminForAction, { userId: adminId });
    if (!admin) throw new Error("Admin access required");

    // Hash with Scrypt (same as the @convex-dev/auth Password provider)
    const tempPassword = randomPassword();
    const passwordHash = await ctx.runAction(internal.passwordNode.hashPassword, { password: tempPassword });
    const email = args.email.trim().toLowerCase();
    const fullName = args.fullName.trim();

    const result = await ctx.runMutation(internal.users.adminCreateUserInternal, {
      email,
      fullName,
      role: args.role,
      isActive: args.isActive,
      estateRoles: args.estateRoles,
      access: args.access,
      branchId: args.branchId,
      adminId: admin._id,
      orgId: admin.orgId,
      passwordHash,
    });

    const emailed = await sendStaffSignInEmail(
      ctx,
      { to: email, fullName, orgName: result.orgName, password: tempPassword, reason: "invite" },
      { triggeredByUserId: admin._id, relatedType: "user", relatedId: result.userId, orgId: admin.orgId }
    );
    return { userId: result.userId, emailed, tempPassword: emailed ? null : tempPassword };
  },
});

/** Assign a staff member to one of the agency's branches, or clear it. */
export const adminSetUserBranch = mutation({
  args: { userId: v.id("users"), branchId: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const admin = await requirePeopleAdmin(ctx);
    const target = await ctx.db.get(args.userId);
    if (!target || target.orgId !== admin.orgId) throw new ConvexError("User not found");
    const org = await ctx.db.get(admin.orgId);
    if (args.branchId && !branchExists(org, args.branchId)) {
      throw new ConvexError("That branch no longer exists");
    }
    const nameOf = (id?: string) => org?.branches?.find((b) => b.id === id)?.name ?? "none";
    const before = target.branchId;
    await ctx.db.patch(target._id, { branchId: args.branchId || undefined, updatedAt: Date.now() });
    await recordAudit(ctx, {
      actorUserId: admin._id,
      actorLabel: adminActorLabel(admin),
      action: "user.branch_change",
      category: "user",
      description: `Changed branch for ${target.email || "user"}: ${nameOf(before)} → ${nameOf(args.branchId)}`,
      targetType: "user",
      targetId: target._id,
      targetLabel: target.email,
      metadata: { from: before, to: args.branchId },
      orgId: admin.orgId,
    });
  },
});

export const adminSetUserActive = mutation({
  args: {
    userId: v.id("users"),
    isActive: v.boolean(),
  },
  handler: async (ctx, args) => {
    const admin = await requirePeopleAdmin(ctx);
    const targetUser = await ctx.db.get(args.userId);
    if (!targetUser || targetUser.orgId !== admin.orgId) {
      throw new Error("User not found");
    }
    // Switching someone back on takes their seats again.
    if (args.isActive && !targetUser.isActive) {
      const org = await ctx.db.get(admin.orgId);
      if (org) {
        const everyone = await ctx.db
          .query("users")
          .withIndex("by_org", (q) => q.eq("orgId", admin.orgId))
          .collect();
        assertSeats(org, everyone, everyone.map((u) => (u._id === targetUser._id ? { ...u, isActive: true } : u)));
      }
    }
    await ctx.db.patch(args.userId, {
      isActive: args.isActive,
      updatedAt: Date.now(),
    });
    await recordAudit(ctx, {
      actorUserId: admin._id,
      actorLabel: adminActorLabel(admin),
      action: args.isActive ? "user.activate" : "user.deactivate",
      category: "user",
      description: `${args.isActive ? "Activated" : "Deactivated"} ${targetUser.email || targetUser.fullName || "user"}`,
      targetType: "user",
      targetId: args.userId,
      targetLabel: targetUser.email,
      orgId: admin.orgId,
    });
  },
});

export const adminSetUserRole = mutation({
  args: {
    userId: v.id("users"),
    role: v.union(v.literal("admin"), v.literal("agent")),
  },
  handler: async (ctx, args) => {
    const currentAdmin = await requirePeopleAdmin(ctx);

    const targetUser = await ctx.db.get(args.userId);
    if (!targetUser || targetUser.orgId !== currentAdmin.orgId) {
      throw new Error("User not found");
    }

    // Prevent demoting self if last admin in the org
    if (
      currentAdmin._id === args.userId &&
      args.role === "agent" &&
      targetUser.role === "admin"
    ) {
      const orgUsers = await ctx.db
        .query("users")
        .withIndex("by_org", (q) => q.eq("orgId", currentAdmin.orgId))
        .collect();
      const adminCount = orgUsers.filter(
        (u) => u.role === "admin" && u.isActive
      ).length;

      if (adminCount <= 1) {
        throw new Error(
          "Cannot remove admin role. You are the last admin. Promote another user first."
        );
      }
    }

    // An admin opens every module, so promoting someone can fill a module's seats.
    const org = await ctx.db.get(currentAdmin.orgId);
    if (org) {
      const everyone = await ctx.db
        .query("users")
        .withIndex("by_org", (q) => q.eq("orgId", currentAdmin.orgId))
        .collect();
      assertSeats(org, everyone, everyone.map((u) => (u._id === targetUser._id ? { ...u, role: args.role } : u)));
    }

    const oldRole = targetUser.role;
    await ctx.db.patch(args.userId, {
      role: args.role,
      updatedAt: Date.now(),
    });
    await recordAudit(ctx, {
      actorUserId: currentAdmin._id,
      actorLabel: adminActorLabel(currentAdmin),
      action: "user.role_change",
      category: "user",
      description: `Changed role for ${targetUser.email || "user"}: ${oldRole} → ${args.role}`,
      targetType: "user",
      targetId: args.userId,
      targetLabel: targetUser.email,
      metadata: { from: oldRole, to: args.role },
      orgId: currentAdmin.orgId,
    });
  },
});

export const getAdminCount = query({
  handler: async (ctx) => {
    const user = await requireAdmin(ctx);
    const orgUsers = await ctx.db
      .query("users")
      .withIndex("by_org", (q) => q.eq("orgId", user.orgId))
      .collect();
    return orgUsers.filter((u) => u.role === "admin" && u.isActive).length;
  },
});

export const listActiveUsers = query({
  handler: async (ctx) => {
    const user = await requireAdmin(ctx);
    const orgUsers = await ctx.db
      .query("users")
      .withIndex("by_org", (q) => q.eq("orgId", user.orgId))
      .collect();
    return orgUsers
      .filter((u) => u.isActive)
      .map((u) => ({
        _id: u._id,
        name: u.fullName || u.name || u.email || "Unknown",
        email: u.email,
        role: u.role,
      }));
  },
});

export const listForAssignment = query({
  handler: async (ctx) => {
    const user = await getCurrentUserWithOrg(ctx);
    const orgUsers = await ctx.db
      .query("users")
      .withIndex("by_org", (q) => q.eq("orgId", user.orgId))
      .collect();
    return orgUsers
      .filter((u) => u.isActive)
      .map((u) => ({
        _id: u._id,
        name: u.fullName || u.name || u.email || "Unknown",
      }));
  },
});

export const updateMyTimezone = mutation({
  args: {
    timezone: v.string(),
  },
  handler: async (ctx, args) => {
    // Own-row preference: no org needed (platform admins have none).
    const user = await getCurrentUser(ctx);
    // Validate timezone string using Intl
    try {
      Intl.DateTimeFormat(undefined, { timeZone: args.timezone });
    } catch {
      throw new Error("Invalid timezone");
    }
    await ctx.db.patch(user._id, {
      timezone: args.timezone,
      updatedAt: Date.now(),
    });
  },
});

/**
 * Toggle the caller's view mode. Only admins have a meaningful choice: setting
 * agentMode=true makes them see only their own work (Agent Mode) and hides
 * admin-only UI. It never changes their real role or hard permissions.
 */
export const setMyViewMode = mutation({
  args: { agentMode: v.boolean() },
  handler: async (ctx, args) => {
    // Own-row preference: no org needed (platform admins have none).
    const user = await getCurrentUser(ctx);
    await ctx.db.patch(user._id, {
      agentMode: args.agentMode,
      updatedAt: Date.now(),
    });
    return { agentMode: args.agentMode };
  },
});

export const adminUpdateUserTimezone = mutation({
  args: {
    userId: v.id("users"),
    timezone: v.string(),
  },
  handler: async (ctx, args) => {
    const admin = await requirePeopleAdmin(ctx);
    const targetUser = await ctx.db.get(args.userId);
    if (!targetUser || targetUser.orgId !== admin.orgId) {
      throw new Error("User not found");
    }
    try {
      Intl.DateTimeFormat(undefined, { timeZone: args.timezone });
    } catch {
      throw new Error("Invalid timezone");
    }
    await ctx.db.patch(args.userId, {
      timezone: args.timezone,
      updatedAt: Date.now(),
    });
  },
});

export const listAll = query({
  handler: async (ctx) => {
    const user = await getCurrentUserWithOrg(ctx);
    const orgUsers = await ctx.db
      .query("users")
      .withIndex("by_org", (q) => q.eq("orgId", user.orgId))
      .collect();
    return orgUsers
      .filter((u) => u.isActive)
      .map((u) => ({
        _id: u._id,
        fullName: u.fullName,
        name: u.name,
        email: u.email,
        role: u.role,
      }));
  },
});

export const completeOnboarding = mutation({
  handler: async (ctx) => {
    const user = await getCurrentUser(ctx);
    await ctx.db.patch(user._id, {
      showOnboardingInterface: false,
      updatedAt: Date.now(),
    });
  },
});

// Internal query used by actions to verify admin status
export const getAdminForAction = internalQuery({
  args: { userId: v.id("users") },
  handler: async (ctx, args) => {
    const user = await ctx.db.get(args.userId);
    if (!user || !user.isActive) return null;
    if (user.orgId) {
      return user.role === "admin" ? { _id: user._id, orgId: user.orgId } : null;
    }
    // LayerSync staff who have opened an agency may manage its people
    // (see requirePeopleAdmin); this query only serves those actions.
    if (user.isPlatformAdmin && user.platformViewOrgId) {
      return { _id: user._id, orgId: user.platformViewOrgId };
    }
    return null;
  },
});

// Internal mutation to reset a user's password to the temp password
export const adminResetUserPasswordInternal = internalMutation({
  args: {
    adminId: v.id("users"),
    targetUserId: v.id("users"),
    orgId: v.id("organizations"),
    passwordHash: v.string(),
  },
  handler: async (ctx, args) => {
    const targetUser = await ctx.db.get(args.targetUserId);
    if (!targetUser || targetUser.orgId !== args.orgId) {
      throw new Error("User not found");
    }
    if (!targetUser.email) {
      throw new Error(
        "User has no email on record, so a password account cannot be rebuilt."
      );
    }

    const now = Date.now();

    // Rebuild a single clean password account for this email. Beyond setting the
    // new temp password, this purges any orphaned / duplicate `authAccounts`
    // (and their sessions) left behind when a user was deleted straight from the
    // `users` table and later re-added — duplicates that otherwise make every
    // login fail with "wrong username or password", even after a naive reset.
    const { deletedAccounts, deletedSessions } = await rebuildPasswordAccount(
      ctx,
      {
        email: targetUser.email,
        liveUserId: args.targetUserId,
        passwordHash: args.passwordHash,
      }
    );

    // Set the forced reset flag
    await ctx.db.patch(args.targetUserId, {
      resetPasswordOnNextLogin: true,
      updatedAt: now,
    });

    console.log(
      `[Admin] Password reset by admin ${args.adminId} for user ${args.targetUserId}, ` +
        `resetPasswordOnNextLogin=true (removed ${deletedAccounts} stale account(s), ${deletedSessions} session(s))`
    );

    const admin = await ctx.db.get(args.adminId);
    const cleanupNote =
      deletedAccounts > 1 || deletedSessions > 0
        ? ` (removed ${deletedAccounts} stale account(s), ${deletedSessions} session(s))`
        : "";
    await recordAudit(ctx, {
      actorUserId: args.adminId,
      actorLabel: admin ? adminActorLabel({ ...admin, asPlatform: !admin.orgId && !!admin.isPlatformAdmin }) : undefined,
      action: "user.password_reset_by_admin",
      category: "user",
      description: `Reset password for ${targetUser.email || "user"} (temp password issued)${cleanupNote}`,
      targetType: "user",
      targetId: args.targetUserId,
      targetLabel: targetUser.email,
      orgId: args.orgId,
    });

    const org = await ctx.db.get(args.orgId);
    return {
      email: targetUser.email,
      fullName: targetUser.fullName || targetUser.name || targetUser.email,
      orgName: org?.name ?? "Your agency",
    };
  },
});

// Action: Admin issues a user a fresh temporary password and emails it
export const adminResetUserPassword = action({
  args: {
    targetUserId: v.id("users"),
  },
  handler: async (ctx, args): Promise<SignInIssued> => {
    // Verify caller is admin
    const adminId = await getAuthUserId(ctx);
    if (!adminId) throw new Error("Unauthorized");
    const admin = await ctx.runQuery(internal.users.getAdminForAction, { userId: adminId });
    if (!admin) throw new Error("Admin access required");

    const tempPassword = randomPassword();
    const passwordHash = await ctx.runAction(internal.passwordNode.hashPassword, { password: tempPassword });

    const result = await ctx.runMutation(internal.users.adminResetUserPasswordInternal, {
      adminId: admin._id,
      targetUserId: args.targetUserId,
      orgId: admin.orgId,
      passwordHash,
    });

    const emailed = await sendStaffSignInEmail(
      ctx,
      { to: result.email, fullName: result.fullName, orgName: result.orgName, password: tempPassword, reason: "reset" },
      { triggeredByUserId: admin._id, relatedType: "user", relatedId: args.targetUserId, orgId: admin.orgId }
    );
    return { userId: args.targetUserId, emailed, tempPassword: emailed ? null : tempPassword };
  },
});

// Internal mutation to update user's password after forced change
export const forceChangePasswordInternal = internalMutation({
  args: {
    userId: v.id("users"),
    passwordHash: v.string(),
  },
  handler: async (ctx, args) => {
    const user = await ctx.db.get(args.userId);
    if (!user) throw new Error("User not found");

    // Find the auth account
    const account = await ctx.db
      .query("authAccounts")
      .filter((q) => q.eq(q.field("userId"), args.userId))
      .first();

    if (!account) {
      throw new Error("No auth account found for user");
    }

    const now = Date.now();

    // Update password
    await ctx.db.patch(account._id, {
      secret: args.passwordHash,
    });

    // Clear forced reset flag and set password updated timestamp
    await ctx.db.patch(args.userId, {
      resetPasswordOnNextLogin: false,
      passwordUpdatedAt: now,
      updatedAt: now,
    });

    await recordAudit(ctx, {
      actorUserId: user._id,
      actorLabel: user.fullName || user.name || user.email,
      action: "user.password_change",
      category: "auth",
      description: `${user.email || "User"} changed their password`,
      targetType: "user",
      targetId: user._id,
      targetLabel: user.email,
      orgId: user.orgId,
    });

    return { success: true };
  },
});

// Action: User changes their own password (forced reset flow)
export const forceChangePassword = action({
  args: {
    newPassword: v.string(),
  },
  handler: async (ctx, args): Promise<{ success: boolean; error?: string }> => {
    // Verify user is authenticated
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("Unauthorized");

    // Validate password
    if (!args.newPassword || args.newPassword.length < 8) {
      return { success: false, error: "Password must be at least 8 characters" };
    }

    // Hash the new password using Scrypt (compatible with @convex-dev/auth)
    const passwordHash = await ctx.runAction(internal.passwordNode.hashPassword, { password: args.newPassword });

    await ctx.runMutation(internal.users.forceChangePasswordInternal, {
      userId,
      passwordHash,
    });

    return { success: true };
  },
});
