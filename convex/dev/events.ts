/**
 * Who did what on each stand (Sync Dev 2.3). Every action that changes a
 * stand writes one event in the same mutation, so the history can never
 * miss a change. Bulk changes write one event per stand.
 */
import { v } from "convex/values";
import { MutationCtx, query } from "../_generated/server";
import { Doc, Id } from "../_generated/dataModel";
import { userLabel } from "../stay/shared";
import { requireSales } from "./access";

export type StandEventKind = Doc<"devStandEvents">["kind"];

export async function logStandEvent(
  ctx: MutationCtx,
  user: Doc<"users"> | null,
  stand: { _id: Id<"devStands">; orgId: Id<"organizations">; developmentId: Id<"finDevelopments"> },
  kind: StandEventKind,
  e: { from?: string; to?: string; note?: string; at?: number } = {}
) {
  await ctx.db.insert("devStandEvents", {
    orgId: stand.orgId,
    developmentId: stand.developmentId,
    standId: stand._id,
    kind,
    from: e.from,
    to: e.to,
    note: e.note?.trim() || undefined,
    userId: user?._id,
    userName: user ? userLabel(user) : "SyncDev",
    at: e.at ?? Date.now(),
  });
}

/** A stand's history, newest first. */
export const history = query({
  args: { standId: v.id("devStands") },
  handler: async (ctx, args) => {
    const access = await requireSales(ctx);
    const stand = await ctx.db.get(args.standId);
    if (!stand || stand.orgId !== access.orgId) return [];
    const rows = await ctx.db
      .query("devStandEvents")
      .withIndex("by_stand", (q) => q.eq("standId", stand._id))
      .collect();
    return rows
      .sort((a, b) => b.at - a.at)
      .map((e) => ({ _id: e._id, kind: e.kind, from: e.from ?? "", to: e.to ?? "", note: e.note ?? "", userName: e.userName, at: e.at }));
  },
});
