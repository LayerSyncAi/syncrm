import { convexAuth } from "@convex-dev/auth/server";
import { Password } from "@convex-dev/auth/providers/Password";
import { ConvexError } from "convex/values";
import type { GenericActionCtx, GenericDataModel } from "convex/server";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { SIGN_IN_ERROR, signInErrorCodeFor } from "./lib/signInErrors";

const HOUR_MS = 60 * 60 * 1000;

type Authorize = (
  params: Record<string, unknown>,
  ctx: GenericActionCtx<GenericDataModel>
) => Promise<{ userId: Id<"users">; sessionId?: string } | null>;

/**
 * The stock Password provider, with sign-in failures the login page can tell
 * apart. Convex hides plain error text in production, so a wrong password, a
 * switched-off login and a server fault all reached the page as "Server
 * Error". Known failures now leave as ConvexError codes (lib/signInErrors.ts),
 * and a correct password on a switched-off login is refused with its own code
 * instead of opening a session.
 */
function passwordWithClearErrors() {
  const provider = Password();
  // ConvexCredentials keeps the real authorize on `options` (merged over the
  // provider by Convex Auth when it is configured).
  const options = (provider as unknown as { options: { authorize: Authorize } }).options;
  const authorize = options.authorize;
  options.authorize = async (params, ctx) => {
    let result: Awaited<ReturnType<Authorize>>;
    try {
      result = await authorize(params, ctx);
    } catch (err) {
      const code = err instanceof Error ? signInErrorCodeFor(err.message) : null;
      if (code) throw new ConvexError(code);
      throw err;
    }
    if (result && params.flow === "signIn") {
      const active = await ctx.runQuery(internal.users.isActiveForSignIn, { userId: result.userId });
      if (!active) throw new ConvexError(SIGN_IN_ERROR.loginSwitchedOff);
    }
    return result;
  };
  return provider;
}

export const { auth, signIn, signOut, store, isAuthenticated } = convexAuth({
  providers: [passwordWithClearErrors()],
  // Sessions are long so the mobile app never asks people to sign in again:
  // a phone stays signed in while the app is opened at least every 90 days.
  // The working-day idle timeout (BRD Hub HB-10) is enforced in desktop
  // browsers only (src/hooks/useIdleSignOut.ts). Deactivating a user still
  // stops every session at once, because each request checks isActive.
  session: {
    inactiveDurationMs: 90 * 24 * HOUR_MS,
    totalDurationMs: 10 * 365 * 24 * HOUR_MS,
  },
  callbacks: {
    async createOrUpdateUser(ctx, args) {
      if (args.existingUserId) {
        return args.existingUserId;
      } else {
        // Create new user - they become admin of their org
        // orgId is set by the setupOrganization mutation after signup
        const timestamp = Date.now();
        const email = args.profile.email as string | undefined;
        const name = (args.profile.name as string | undefined) || email?.split("@")[0] || "User";

        const newUserId = await ctx.db.insert("users", {
          email,
          name,
          fullName: name,
          role: "admin", // First user of their org is admin
          isActive: true,
          createdAt: timestamp,
          updatedAt: timestamp,
        });

        return newUserId;
      }
    },
  },
});
