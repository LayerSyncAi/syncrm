/**
 * Password sign-in: the account lookup and the failed-attempt limit that the
 * sign-in action uses now that it checks the password itself (convex/auth.ts).
 *
 * Convex Auth used to check the password inside a mutation, which may only run
 * for 1 second, and correct passwords timed out. These tests cover the quick
 * database half (convex/authPassword.ts) and the limit rule it shares with
 * Convex Auth (convex/lib/passwordSignIn.ts).
 */
import { beforeEach, describe, expect, it } from "vitest";
import { Scrypt } from "lucia";
import { FakeConvex } from "./helpers/fakeConvex";
import * as authPassword from "../../convex/authPassword";
import {
  MAX_FAILED_SIGN_INS_PER_HOUR,
  attemptsLeftNow,
  isRateLimited,
} from "../../convex/lib/passwordSignIn";

const HOUR = 60 * 60 * 1000;

describe("Failed attempt limit", () => {
  it("allows the full ten attempts when nothing has failed", () => {
    expect(attemptsLeftNow(null, Date.now())).toBe(MAX_FAILED_SIGN_INS_PER_HOUR);
  });

  it("blocks once the attempts are used up", () => {
    const now = Date.now();
    expect(isRateLimited({ attemptsLeft: 0, lastAttemptTime: now }, now)).toBe(true);
    expect(isRateLimited({ attemptsLeft: 1, lastAttemptTime: now }, now)).toBe(false);
  });

  it("refills evenly over the hour, never past the maximum", () => {
    const t = 1_000_000;
    expect(attemptsLeftNow({ attemptsLeft: 0, lastAttemptTime: t }, t + HOUR / 10)).toBeCloseTo(1);
    expect(isRateLimited({ attemptsLeft: 0, lastAttemptTime: t }, t + HOUR / 10)).toBe(false);
    expect(attemptsLeftNow({ attemptsLeft: 0, lastAttemptTime: t }, t + 5 * HOUR)).toBe(MAX_FAILED_SIGN_INS_PER_HOUR);
  });
});

describe("Account lookup and attempt counter", () => {
  let cx: FakeConvex;
  let accountId: string;
  let userId: string;
  const email = "agent@example.com";

  beforeEach(async () => {
    cx = new FakeConvex();
    userId = await cx.db.insert("users", { email, name: "Agent", role: "agent", isActive: true });
    accountId = await cx.db.insert("authAccounts", {
      userId,
      provider: "password",
      providerAccountId: email,
      secret: await new Scrypt().hash("correct-horse-battery"),
    });
  });

  it("finds the password account by its email, with its hash", async () => {
    const found = await cx.query<{ accountId: string; userId: string; secret: string; rateLimited: boolean }>(
      authPassword.lookupForSignIn,
      { email }
    );
    expect(found.accountId).toBe(accountId);
    expect(found.userId).toBe(userId);
    expect(found.rateLimited).toBe(false);
    expect(await new Scrypt().verify(found.secret, "correct-horse-battery")).toBe(true);
    expect(await new Scrypt().verify(found.secret, "wrong-password")).toBe(false);
  });

  it("returns nothing for an email with no login", async () => {
    expect(await cx.query(authPassword.lookupForSignIn, { email: "nobody@example.com" })).toBeNull();
  });

  it("locks the account after ten failed passwords", async () => {
    for (let i = 0; i < MAX_FAILED_SIGN_INS_PER_HOUR - 1; i++) {
      await cx.mutation(authPassword.recordFailedSignIn, { accountId });
    }
    let found = await cx.query<{ rateLimited: boolean }>(authPassword.lookupForSignIn, { email });
    expect(found.rateLimited).toBe(false);

    await cx.mutation(authPassword.recordFailedSignIn, { accountId });
    found = await cx.query<{ rateLimited: boolean }>(authPassword.lookupForSignIn, { email });
    expect(found.rateLimited).toBe(true);
    expect(cx.db.all("authRateLimits")).toHaveLength(1);
  });

  it("clears the count after a correct password", async () => {
    await cx.mutation(authPassword.recordFailedSignIn, { accountId });
    await cx.mutation(authPassword.recordFailedSignIn, { accountId });
    expect(cx.db.all("authRateLimits")).toHaveLength(1);

    await cx.mutation(authPassword.resetSignInLimit, { accountId });
    expect(cx.db.all("authRateLimits")).toHaveLength(0);
  });
});
