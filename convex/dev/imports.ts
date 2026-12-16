/**
 * Stand lists from the developer (Sync Dev 4.2, 4.3). The app reads the
 * spreadsheet, or AI reads a PDF or picture of the layout plan or price list,
 * into one review table; a person fixes it and imports. Each import is one
 * batch that can be undone as a whole. Nothing imports without that review.
 */
import { ConvexError, v } from "convex/values";
import { mutation, query } from "../_generated/server";
import { formatAmount } from "../stay/ledger";
import { round2 } from "../finance/lib";
import { devAudit, getDevelopment, requireManage, requireSales } from "./access";
import { logStandEvent } from "./events";
import { checkStandRows } from "./lib";

const rowArg = v.object({
  number: v.string(),
  sizeSqm: v.optional(v.number()),
  price: v.optional(v.number()),
  typeKey: v.optional(v.string()),
  phaseKey: v.optional(v.string()),
  notes: v.optional(v.string()),
});

/** Import reviewed rows. Any row still with a problem stops the whole import. */
export const importStands = mutation({
  args: { developmentId: v.id("finDevelopments"), fileName: v.string(), source: v.union(v.literal("upload"), v.literal("ai")), rows: v.array(rowArg) },
  handler: async (ctx, args) => {
    const access = await requireSales(ctx);
    requireManage(access);
    const dev = await getDevelopment(ctx, access.orgId, args.developmentId);
    if (!args.rows.length) throw new ConvexError("There are no stands to import");
    if (args.rows.length > 2000) throw new ConvexError("At most 2000 stands at a time");
    const existing = await ctx.db
      .query("devStands")
      .withIndex("by_development", (q) => q.eq("developmentId", dev._id))
      .collect();
    const checked = checkStandRows(args.rows, { existing: existing.map((s) => s.number), standTypes: dev.standTypes ?? [], phases: dev.phases ?? [] });
    const bad = checked.find((r) => r.errors.length);
    if (bad) throw new ConvexError(`Stand ${bad.row.number || `on row ${bad.index + 1}`}: ${bad.errors[0]}`);
    const now = Date.now();
    const importId = await ctx.db.insert("devStandImports", {
      orgId: access.orgId,
      developmentId: dev._id,
      fileName: args.fileName.trim() || "Stand list",
      source: args.source,
      added: checked.length,
      createdByUserId: access.user._id,
      createdAt: now,
    });
    for (const c of checked) {
      const id = await ctx.db.insert("devStands", {
        orgId: access.orgId,
        developmentId: dev._id,
        number: c.row.number.trim(),
        sizeSqm: c.row.sizeSqm,
        price: round2(c.price!),
        status: "available",
        typeKey: c.row.typeKey || undefined,
        phaseKey: c.row.phaseKey || undefined,
        notes: c.row.notes?.trim() || undefined,
        importId,
        createdAt: now,
        updatedAt: now,
      });
      await logStandEvent(ctx, access.user, { _id: id, orgId: access.orgId, developmentId: dev._id }, "added", { to: formatAmount(c.price!, dev.currency), note: `From ${args.fileName}`, at: now });
    }
    await devAudit(ctx, access, { action: "dev.stands_import", description: `Imported ${checked.length} stands into ${dev.name} from ${args.fileName}`, targetType: "finDevelopment", targetId: dev._id });
    return { importId, added: checked.length };
  },
});

/** Undo an import: its stands go, unless one has been reserved, sold or marked since. */
export const undoImport = mutation({
  args: { importId: v.id("devStandImports") },
  handler: async (ctx, args) => {
    const access = await requireSales(ctx);
    requireManage(access);
    const imp = await ctx.db.get(args.importId);
    if (!imp || imp.orgId !== access.orgId) throw new ConvexError("Import not found");
    if (imp.undoneAt) throw new ConvexError("Already undone");
    const stands = (
      await ctx.db
        .query("devStands")
        .withIndex("by_development", (q) => q.eq("developmentId", imp.developmentId))
        .collect()
    ).filter((s) => s.importId === imp._id);
    // A stand ever sold keeps its record, even after the sale was cancelled.
    const sold = new Set(
      (
        await ctx.db
          .query("finStands")
          .withIndex("by_development", (q) => q.eq("developmentId", imp.developmentId))
          .collect()
      )
        .map((x) => x.devStandId as string | undefined)
        .filter(Boolean)
    );
    const everSold = stands.find((s) => s.saleId || sold.has(s._id));
    if (everSold) throw new ConvexError(`Stand ${everSold.number} has been sold, so this upload can no longer be undone. Remove stands one by one instead.`);
    const used = stands.find((s) => s.status !== "available");
    if (used) throw new ConvexError(`Stand ${used.number} has been reserved or marked since. Change it back first.`);
    for (const s of stands) {
      for (const e of await ctx.db.query("devStandEvents").withIndex("by_stand", (q) => q.eq("standId", s._id)).collect()) await ctx.db.delete(e._id);
      for (const i of await ctx.db.query("devStandInterests").withIndex("by_stand", (q) => q.eq("standId", s._id)).collect()) await ctx.db.delete(i._id);
      await ctx.db.delete(s._id);
    }
    await ctx.db.patch(imp._id, { undoneAt: Date.now() });
    await devAudit(ctx, access, { action: "dev.stands_import_undo", description: `Undid the import of ${stands.length} stands from ${imp.fileName}`, targetType: "devStandImport", targetId: imp._id });
    return { removed: stands.length };
  },
});

export const listImports = query({
  args: { developmentId: v.id("finDevelopments") },
  handler: async (ctx, args) => {
    const access = await requireSales(ctx);
    await getDevelopment(ctx, access.orgId, args.developmentId);
    return (
      await ctx.db
        .query("devStandImports")
        .withIndex("by_development", (q) => q.eq("developmentId", args.developmentId))
        .collect()
    )
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((i) => ({ _id: i._id, fileName: i.fileName, source: i.source, added: i.added, undone: !!i.undoneAt, createdAt: i.createdAt }));
  },
});

// ── Layout plans read by AI (4.3) ────────────────────────────────────

export const generatePlanUploadUrl = mutation({
  args: {},
  handler: async (ctx) => {
    const access = await requireSales(ctx);
    requireManage(access);
    return ctx.storage.generateUploadUrl();
  },
});

/** Keep a layout plan or price list with the development as a document. */
export const attachPlanFile = mutation({
  args: { developmentId: v.id("finDevelopments"), storageId: v.id("_storage"), fileName: v.string() },
  handler: async (ctx, args) => {
    const access = await requireSales(ctx);
    requireManage(access);
    const dev = await getDevelopment(ctx, access.orgId, args.developmentId);
    // Only a file uploaded just now, so an id from elsewhere cannot be attached.
    const meta = await ctx.db.system.get(args.storageId);
    if (!meta || Date.now() - meta._creationTime > 15 * 60_000) throw new ConvexError("Upload the plan again");
    const files = dev.planFiles ?? [];
    if (files.length >= 20) throw new ConvexError("A development keeps up to 20 plans. Remove one first.");
    await ctx.db.patch(dev._id, { planFiles: [...files, { storageId: args.storageId, fileName: args.fileName.trim() || "Layout plan", uploadedAt: Date.now() }], updatedAt: Date.now() });
  },
});

export const removePlanFile = mutation({
  args: { developmentId: v.id("finDevelopments"), storageId: v.id("_storage") },
  handler: async (ctx, args) => {
    const access = await requireSales(ctx);
    requireManage(access);
    const dev = await getDevelopment(ctx, access.orgId, args.developmentId);
    const files = dev.planFiles ?? [];
    if (!files.some((f) => f.storageId === args.storageId)) throw new ConvexError("Plan not found");
    await ctx.db.patch(dev._id, { planFiles: files.filter((f) => f.storageId !== args.storageId) });
    await ctx.storage.delete(args.storageId);
  },
});

export const planFiles = query({
  args: { developmentId: v.id("finDevelopments") },
  handler: async (ctx, args) => {
    const access = await requireSales(ctx);
    const dev = await getDevelopment(ctx, access.orgId, args.developmentId);
    const out = [];
    for (const f of dev.planFiles ?? []) out.push({ ...f, url: await ctx.storage.getUrl(f.storageId) });
    return out;
  },
});
