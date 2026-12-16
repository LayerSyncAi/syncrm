import { ConvexError } from "convex/values";
import { SIGN_IN_ERROR } from "../../convex/lib/signInErrors";

export const SIGN_IN_MESSAGES = {
  invalidCredentials: "Invalid email or password",
  tooManyAttempts: "Too many attempts. Please wait a few minutes and try again.",
  loginSwitchedOff: "Your login has been switched off. Please contact your agency.",
  unreachable: (appName: string) => `We couldn't reach ${appName}. Please try again.`,
} as const;

const CODES: string[] = Object.values(SIGN_IN_ERROR);

/**
 * Our code from a failed sign-in. The browser normally gets a ConvexError
 * with the code as its data; through the Next.js auth proxy it arrives as a
 * plain Error whose message carries the code, so look there too.
 */
function signInCode(err: unknown): string | null {
  if (err instanceof ConvexError && typeof err.data === "string") return err.data;
  if (err && typeof err === "object" && "data" in err && typeof (err as { data: unknown }).data === "string") {
    return (err as { data: string }).data;
  }
  const message = err instanceof Error ? err.message : typeof err === "string" ? err : "";
  return CODES.find((c) => message.includes(c)) ?? null;
}

/**
 * The message the login page shows when a sign-in fails. A wrong email or
 * password keeps the generic text; a switched-off login, too many attempts and
 * network or server problems each get their own.
 */
export function signInErrorMessage(err: unknown, appName: string): string {
  switch (signInCode(err)) {
    case SIGN_IN_ERROR.invalidCredentials:
      return SIGN_IN_MESSAGES.invalidCredentials;
    case SIGN_IN_ERROR.tooManyAttempts:
      return SIGN_IN_MESSAGES.tooManyAttempts;
    case SIGN_IN_ERROR.loginSwitchedOff:
      return SIGN_IN_MESSAGES.loginSwitchedOff;
    default:
      // Anything else is not about the email or password: the network
      // dropped, the server failed, or the app is misconfigured.
      return SIGN_IN_MESSAGES.unreachable(appName);
  }
}
