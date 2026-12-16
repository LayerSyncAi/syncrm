/**
 * Why a password sign-in failed, as a code the login page can show a clear
 * message for. Convex hides the text of ordinary errors in production
 * ("Server Error"), so the auth provider turns the failures it knows about
 * into these codes, sent as ConvexError data, which does reach the client.
 */
export const SIGN_IN_ERROR = {
  invalidCredentials: "SIGNIN_INVALID_CREDENTIALS",
  tooManyAttempts: "SIGNIN_TOO_MANY_ATTEMPTS",
  loginSwitchedOff: "SIGNIN_LOGIN_SWITCHED_OFF",
} as const;

export type SignInErrorCode = (typeof SIGN_IN_ERROR)[keyof typeof SIGN_IN_ERROR];

/**
 * Map an error thrown by Convex Auth's password provider to one of our codes.
 * Wrong email and wrong password share one code on purpose, so the page can't
 * be used to find out which emails have a login.
 */
export function signInErrorCodeFor(message: string): SignInErrorCode | null {
  switch (message) {
    case "InvalidAccountId":
    case "InvalidSecret":
    case "Invalid credentials":
      return SIGN_IN_ERROR.invalidCredentials;
    case "TooManyFailedAttempts":
      return SIGN_IN_ERROR.tooManyAttempts;
    default:
      return null;
  }
}
