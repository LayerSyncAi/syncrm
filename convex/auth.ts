import { convexAuth } from "@convex-dev/auth/server";
import { Password } from "@convex-dev/auth/providers/Password";
import { ConvexError } from "convex/values";

const HOUR_MS = 60 * 60 * 1000;

export const { auth, signIn, signOut, store, isAuthenticated } = convexAuth({
  providers: [Password],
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
