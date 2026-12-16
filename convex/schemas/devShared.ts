/**
 * SyncDev validators shared with the finance tables (developments and sales
 * live there). Kept apart from dev.ts so the two schema files do not import
 * each other.
 */
import { v } from "convex/values";

/** A stand's status: ours, or someone else's (2.1). */
export const devStandStatus = v.union(
  v.literal("available"),
  v.literal("reserved"),
  v.literal("sold"),
  v.literal("sold_other"),
  v.literal("held_other"),
  v.literal("withheld")
);

/** A saved payment plan's settings (1.1). Also stored on each sale as signed. */
export const devPlanTerms = v.object({
  name: v.string(),
  priceAdjustPct: v.optional(v.number()),
  depositPct: v.optional(v.number()),
  depositAmount: v.optional(v.number()),
  depositParts: v.optional(v.number()),
  months: v.number(),
  monthsMin: v.optional(v.number()),
  monthsMax: v.optional(v.number()),
  interestMethod: v.union(v.literal("none"), v.literal("flat"), v.literal("reducing")),
  interestPctPerYear: v.optional(v.number()),
  fees: v.array(v.object({ label: v.string(), amount: v.optional(v.number()), pct: v.optional(v.number()) })),
  cashDiscountPct: v.optional(v.number()),
  milestones: v.array(v.object({ label: v.string(), pct: v.number() })),
  overdueRatePctPerMonth: v.optional(v.number()),
  autoChargeOverdue: v.optional(v.boolean()),
  graceDays: v.optional(v.number()),
  commissionOnInterest: v.optional(v.boolean()),
});

/** Stand types and phases on a development (4.1). */
export const devStandType = v.object({
  key: v.string(),
  name: v.string(),
  ratePerSqm: v.optional(v.number()),
  fixedPrice: v.optional(v.number()),
  bands: v.optional(v.array(v.object({ minSqm: v.optional(v.number()), maxSqm: v.optional(v.number()), ratePerSqm: v.number() }))),
});
export const devPhase = v.object({ key: v.string(), name: v.string() });
