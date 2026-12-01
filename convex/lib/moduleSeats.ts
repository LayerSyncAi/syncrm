/**
 * Module seats: how many people may open each module. LayerSync sets a limit
 * per module on the Platform page (organizations.seatLimits); no limit means
 * unlimited. A seat is taken by every active user who can open the module,
 * admins included.
 *
 * Only changes that ADD people to a full module are blocked, so an agency
 * already over its limit keeps working and nobody loses access.
 *
 * Pure, so the server and the screens share the same rules.
 */
import { v } from "convex/values";
import { MODULE_KEYS, ModuleKey, UserLike, userCanUseModule } from "./modules";

export type SeatLimits = Partial<Record<ModuleKey, number>>;

export const seatLimitsValidator = v.object({
  crm: v.optional(v.number()),
  stay: v.optional(v.number()),
  worth: v.optional(v.number()),
  finance: v.optional(v.number()),
  dev: v.optional(v.number()),
  media: v.optional(v.number()),
});

type OrgLike = { enabledModules?: readonly ModuleKey[] | null; seatLimits?: SeatLimits | null };
type SeatUser = UserLike & { isActive: boolean };

export const MAX_SEAT_LIMIT = 10_000;

export function seatLimit(org: OrgLike, key: ModuleKey): number | null {
  const n = org.seatLimits?.[key];
  return typeof n === "number" && n >= 0 ? n : null;
}

/** Active people who can open each module. */
export function seatUsage(users: readonly SeatUser[], org: OrgLike): Record<ModuleKey, number> {
  const usage = Object.fromEntries(MODULE_KEYS.map((k) => [k, 0])) as Record<ModuleKey, number>;
  for (const u of users) {
    if (!u.isActive) continue;
    for (const k of MODULE_KEYS) if (userCanUseModule(u, org, k)) usage[k] += 1;
  }
  return usage;
}

/**
 * Modules a change would push past their limit: more people after than
 * before, and more than the limit allows.
 */
export function seatOverflow(
  before: readonly SeatUser[],
  after: readonly SeatUser[],
  org: OrgLike
): ModuleKey[] {
  const was = seatUsage(before, org);
  const will = seatUsage(after, org);
  return MODULE_KEYS.filter((k) => {
    const limit = seatLimit(org, k);
    return limit !== null && will[k] > was[k] && will[k] > limit;
  });
}

/** Clean a limits form: drop blanks, keep whole non-negative numbers. */
export function normaliseSeatLimits(input: SeatLimits): SeatLimits {
  const out: SeatLimits = {};
  for (const k of MODULE_KEYS) {
    const n = input[k];
    if (typeof n !== "number" || !Number.isFinite(n)) continue;
    out[k] = Math.min(MAX_SEAT_LIMIT, Math.max(0, Math.floor(n)));
  }
  return out;
}
