import { internalMutation, internalQuery } from "./_generated/server";
import { v } from "convex/values";
import {
  PASSWORD_PROVIDER_ID,
  attemptsLeftNow,
  isRateLimited,
} from "./lib/passwordSignIn";

/**
 * The database half of a password sign-in (see convex/auth.ts).
 *
 * Convex Auth checks the password inside its `auth:store` mutation, and
 * mutations may only run for 1 second. The password hash (Scrypt, N=16384,
 * r=16) can take longer than that in the Convex runtime, so every correct
 * sign-in was cut off with "Function execution timed out". The sign-in action
 * now does the slow hash check itself, where there is no 1-second limit, and
 * only these quick reads and writes run as queries and mutations.
 *
 * They use the same `authRateLimits` rows as Convex Auth (one per account, 10
 * failed attempts an hour, refilling over time), so the limit carries over.
 */

/** The password account for an email, its hash and whether it may try now. */
export const lookupForSignIn = internalQuery({
  args: { email: v.string() },
  handler: async (ctx, args) => {
    const account = await ctx.db
      .query("authAccounts")
      .withIndex("providerAndAccountId", (q) =>
        q.eq("provider", PASSWORD_PROVIDER_ID).eq("providerAccountId", args.email)
      )
      .unique();
    if (account === null) return null;

    const limit = await ctx.db
      .query("authRateLimits")
      .withIndex("identifier", (q) => q.eq("identifier", account._id))
      .unique();

    return {
      accountId: account._id,
      userId: account.userId,
      secret: account.secret ?? "",
      rateLimited: limit !== null && isRateLimited(limit, Date.now()),
    };
  },
});

/** Count one failed password for this account. */
export const recordFailedSignIn = internalMutation({
  args: { accountId: v.id("authAccounts") },
  handler: async (ctx, args) => {
    const now = Date.now();
    const limit = await ctx.db
      .query("authRateLimits")
      .withIndex("identifier", (q) => q.eq("identifier", args.accountId))
      .unique();
    if (limit !== null) {
      await ctx.db.patch(limit._id, {
        attemptsLeft: attemptsLeftNow(limit, now) - 1,
        lastAttemptTime: now,
      });
    } else {
      await ctx.db.insert("authRateLimits", {
        identifier: args.accountId,
        attemptsLeft: attemptsLeftNow(null, now) - 1,
        lastAttemptTime: now,
      });
    }
  },
});

/** A correct password clears the account's failed attempts. */
export const resetSignInLimit = internalMutation({
  args: { accountId: v.id("authAccounts") },
  handler: async (ctx, args) => {
    const limit = await ctx.db
      .query("authRateLimits")
      .withIndex("identifier", (q) => q.eq("identifier", args.accountId))
      .unique();
    if (limit !== null) await ctx.db.delete(limit._id);
  },
});
