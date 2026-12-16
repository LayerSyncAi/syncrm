/**
 * Landlord approval of repair costs (BRD Stay ST-56) and what it holds back.
 *
 * A repair over the property's threshold waits for the landlord. Until it is
 * approved its cost is not the landlord's: it stays off their statement, it
 * cannot be paid from their trust money, and a declined repair is never
 * charged to them.
 */
import { Doc, Id } from "../_generated/dataModel";
import { MutationCtx, QueryCtx } from "../_generated/server";

type Approval = Doc<"stayMaintenance">["landlordApproval"];

/** Why a repair's cost is held back from the landlord, or null if it isn't. */
export function approvalHold(approval: Approval | undefined): "pending" | "declined" | null {
  if (approval?.status === "pending") return "pending";
  if (approval?.status === "declined") return "declined";
  return null;
}

export const HOLD_MESSAGES = {
  pending: "This repair is waiting for the landlord's approval, so it can't be paid from trust or charged to the landlord yet.",
  declined: "The landlord declined this repair, so it can't be paid from their trust money or charged to them.",
} as const;

/** Whether an expense goes on the landlord's statement. */
export function chargedToLandlord(
  e: { rechargeToLandlord: boolean; maintenanceId?: string },
  holds: Map<string, "pending" | "declined">
): boolean {
  return e.rechargeToLandlord && !(e.maintenanceId && holds.has(e.maintenanceId));
}

/**
 * The repairs behind these expenses that are held back, keyed by maintenance
 * id. Expenses not raised from a repair are never held.
 */
export async function repairHolds(
  ctx: QueryCtx | MutationCtx,
  expenses: Array<{ maintenanceId?: Id<"stayMaintenance"> }>
): Promise<Map<string, "pending" | "declined">> {
  const ids = [...new Set(expenses.map((e) => e.maintenanceId).filter((id): id is Id<"stayMaintenance"> => !!id))];
  const rows = await Promise.all(ids.map((id) => ctx.db.get(id)));
  const holds = new Map<string, "pending" | "declined">();
  for (const r of rows) {
    const hold = r ? approvalHold(r.landlordApproval) : null;
    if (r && hold) holds.set(r._id, hold);
  }
  return holds;
}
