import { describe, it, expect } from "vitest";
import { ConvexError } from "convex/values";
import { DEFAULT_EMAIL_FROM, emailFrom } from "../../convex/lib/emailFrom";
import { FALLBACK_SITE_URL, siteUrl } from "../../convex/lib/siteUrl";
import { SIGN_IN_ERROR, signInErrorCodeFor } from "../../convex/lib/signInErrors";
import { SIGN_IN_MESSAGES, signInErrorMessage } from "../lib/signInErrorMessage";
import { arrearsByCurrency } from "../../convex/stay/ledger";
import { approvalHold, chargedToLandlord } from "../../convex/stay/repairApproval";

describe("system email sender", () => {
  it("never falls back to a client's domain", () => {
    expect(emailFrom(undefined)).toBe(DEFAULT_EMAIL_FROM);
    expect(emailFrom("  ")).toBe(DEFAULT_EMAIL_FROM);
    expect(DEFAULT_EMAIL_FROM).not.toMatch(/accesshealthcare/i);
  });

  it("uses EMAIL_FROM when set", () => {
    expect(emailFrom("SyncEstate <no-reply@example.com>")).toBe("SyncEstate <no-reply@example.com>");
  });
});

describe("site URL for email links", () => {
  it("falls back to the production address, not localhost", () => {
    expect(siteUrl(undefined)).toBe(FALLBACK_SITE_URL);
    expect(siteUrl(undefined)).not.toMatch(/localhost/);
  });

  it("drops trailing slashes", () => {
    expect(siteUrl("https://app.example.com/")).toBe("https://app.example.com");
  });
});

describe("sign-in errors", () => {
  it("maps wrong email and wrong password to one code", () => {
    expect(signInErrorCodeFor("InvalidAccountId")).toBe(SIGN_IN_ERROR.invalidCredentials);
    expect(signInErrorCodeFor("InvalidSecret")).toBe(SIGN_IN_ERROR.invalidCredentials);
    expect(signInErrorCodeFor("TooManyFailedAttempts")).toBe(SIGN_IN_ERROR.tooManyAttempts);
    expect(signInErrorCodeFor("Something else")).toBeNull();
  });

  it("keeps the generic message for a wrong email or password", () => {
    expect(signInErrorMessage(new ConvexError(SIGN_IN_ERROR.invalidCredentials), "SyncEstate")).toBe(
      SIGN_IN_MESSAGES.invalidCredentials
    );
  });

  it("tells a switched-off login apart", () => {
    expect(signInErrorMessage(new ConvexError(SIGN_IN_ERROR.loginSwitchedOff), "SyncEstate")).toBe(
      "Your login has been switched off. Please contact your agency."
    );
  });

  it("reads the code from a plain error passed on by the Next.js auth proxy", () => {
    const err = new Error(`[Request ID: abc] Server Error\nUncaught ConvexError: ${SIGN_IN_ERROR.loginSwitchedOff}`);
    expect(signInErrorMessage(err, "SyncEstate")).toBe(SIGN_IN_MESSAGES.loginSwitchedOff);
  });

  it("shows a reach-us message for network and server errors", () => {
    const msg = "We couldn't reach SyncEstate. Please try again.";
    expect(signInErrorMessage(new TypeError("Failed to fetch"), "SyncEstate")).toBe(msg);
    expect(signInErrorMessage(new Error("[CONVEX A(auth:signIn)] Server Error"), "SyncEstate")).toBe(msg);
    expect(signInErrorMessage(undefined, "SyncEstate")).toBe(msg);
  });
});

describe("landlord portal arrears", () => {
  const charge = (dueDate: string, amount: number, amountPaid = 0, status = "unpaid") => ({
    dueDate,
    amount,
    amountPaid,
    status,
    currency: "USD" as const,
  });

  it("counts rent on its due date, like the staff Arrears page", () => {
    expect(arrearsByCurrency([charge("2026-12-15", 500)], "2026-12-15")).toEqual({ USD: 500 });
    expect(arrearsByCurrency([charge("2026-12-16", 500)], "2026-12-15")).toEqual({});
  });

  it("counts only what is still owed, and skips cancelled charges", () => {
    expect(
      arrearsByCurrency(
        [charge("2026-12-01", 500, 200, "part_paid"), charge("2026-11-01", 300, 0, "cancelled"), charge("2026-10-01", 100, 100, "paid")],
        "2026-12-15"
      )
    ).toEqual({ USD: 300 });
  });
});

describe("repair approval holds", () => {
  it("holds back pending and declined repairs only", () => {
    expect(approvalHold(undefined)).toBeNull();
    expect(approvalHold({ status: "approved" })).toBeNull();
    expect(approvalHold({ status: "pending" })).toBe("pending");
    expect(approvalHold({ status: "declined" })).toBe("declined");
  });

  it("keeps held repairs off the landlord's statement", () => {
    const holds = new Map<string, "pending" | "declined">([
      ["m1", "pending"],
      ["m2", "declined"],
    ]);
    expect(chargedToLandlord({ rechargeToLandlord: true, maintenanceId: "m1" }, holds)).toBe(false);
    expect(chargedToLandlord({ rechargeToLandlord: true, maintenanceId: "m2" }, holds)).toBe(false);
    expect(chargedToLandlord({ rechargeToLandlord: true, maintenanceId: "m3" }, holds)).toBe(true);
    expect(chargedToLandlord({ rechargeToLandlord: true }, holds)).toBe(true);
    expect(chargedToLandlord({ rechargeToLandlord: false }, holds)).toBe(false);
  });
});
