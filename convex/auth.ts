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
    if (params.flow === "signIn") return await signInWithPassword(params, ctx);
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

/**
 * The "signIn" flow, with the password checked here in the sign-in action.
 *
 * Convex Auth's own sign-in checks the password inside its `auth:store`
 * mutation, which may only run for 1 second. The Scrypt check can take longer
 * than that in the Convex runtime, so correct passwords were cut off with
 * "Function execution timed out" and the login page said it couldn't reach
 * the server. Actions have no such limit. The account lookup and the failed
 * attempt counter stay in quick queries and mutations (convex/authPassword.ts)
 * and keep Convex Auth's limit of 10 failed attempts an hour per account.
 *
 * The rest matches the stock Password provider: the account is found by the
 * email exactly as given, and the result is the user to start a session for.
 */
async function signInWithPassword(
  params: Record<string, unknown>,
  ctx: GenericActionCtx<GenericDataModel>
): Promise<{ userId: Id<"users"> }> {
  const email = typeof params.email === "string" ? params.email : "";
  const password = typeof params.password === "string" ? params.password : "";
  if (!email || !password) throw new ConvexError(SIGN_IN_ERROR.invalidCredentials);

  const found = await ctx.runQuery(internal.authPassword.lookupForSignIn, { email });
  // Unknown email and wrong password share one code on purpose.
  if (found === null) throw new ConvexError(SIGN_IN_ERROR.invalidCredentials);
  if (found.rateLimited) throw new ConvexError(SIGN_IN_ERROR.tooManyAttempts);

  // Checked on Node (passwordNode.ts): the same hash, in a fraction of the time.
  const correct =
    found.secret !== "" && (await ctx.runAction(internal.passwordNode.verifyPassword, { hash: found.secret, password }));
  if (!correct) {
    await ctx.runMutation(internal.authPassword.recordFailedSignIn, { accountId: found.accountId });
    throw new ConvexError(SIGN_IN_ERROR.invalidCredentials);
  }
  await ctx.runMutation(internal.authPassword.resetSignInLimit, { accountId: found.accountId });

  const active = await ctx.runQuery(internal.users.isActiveForSignIn, { userId: found.userId });
  if (!active) throw new ConvexError(SIGN_IN_ERROR.loginSwitchedOff);
  return { userId: found.userId };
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
    // There is no self sign-up. Every login is created by LayerSync (Platform
    // onboarding) or by an agency admin (Users page); those paths write the
    // users row and its password account directly (lib/authReconcile.ts) and
    // never reach this callback. Convex Auth only calls it without an
    // existingUserId for the Password provider's "signUp" flow, which would
    // leave a login with no organisation (the app crashes for it), so refuse
    // it here. Throwing rolls back the whole sign-up: no user, no account.
    async createOrUpdateUser(_ctx, args) {
      if (args.existingUserId) {
        return args.existingUserId;
      }
      throw new ConvexError(
        "Accounts are created by LayerSync or your agency admin. Please contact them for access."
      );
    },
  },
});
