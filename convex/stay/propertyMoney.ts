/**
 * The property page's Money tab and the property statement (Tadiwa, 17 Dec):
 * what one property earned and cost over a period, with money in, money out,
 * a month-by-month table and an optional unit filter.
 *
 * With SyncFinance on, the figures come from the landlord's ledger so they
 * match the landlord statement, and each payout is split across the
 * landlord's properties (see propertyMoneyLib.ts). With it off, they come
 * from Sync Stay, as the Stay landlord statement does.
 */
import { ConvexError, v } from "convex/values";
import { query, QueryCtx } from "../_generated/server";
import { Doc, Id } from "../_generated/dataModel";
import { requireStay } from "./access";
import { isValidDate } from "./ledger";
import { nameMaps, todayForOrg } from "./shared";
import { chargedToLandlord, repairHolds } from "./repairApproval";
import { financeOn } from "../finance/core";
import { lineKind } from "../finance/trust";
import { propertyMoneyFromLedger, propertyMoneyFromStay, type LedgerLine } from "./propertyMoneyLib";

export const money = query({
  args: {
    stayPropertyId: v.id("stayProperties"),
    /** "YYYY-MM-DD", or "" for since the start. */
    from: v.string(),
    to: v.string(),
    unitId: v.optional(v.id("stayUnits")),
  },
  handler: async (ctx, args) => {
    const access = await requireStay(ctx);
    const sp = await ctx.db.get(args.stayPropertyId);
    if (!sp || sp.orgId !== access.orgId) return null;
    // Managers see only their own properties, as on the property page.
    if (!access.seesAll && sp.managerUserId !== access.user._id) return null;
    if ((args.from && !isValidDate(args.from)) || !isValidDate(args.to)) throw new ConvexError("Pick valid dates");
    if (args.from && args.from > args.to) throw new ConvexError("The start date is after the end date");
    if (args.unitId) {
      const unit = await ctx.db.get(args.unitId);
      if (!unit || unit.stayPropertyId !== sp._id) throw new ConvexError("Unit not found");
    }

    const [units, leases, expenses, landlordProps] = await Promise.all([
      ctx.db.query("stayUnits").withIndex("by_stay_property", (q) => q.eq("stayPropertyId", sp._id)).collect(),
      ctx.db.query("stayLeases").withIndex("by_stay_property", (q) => q.eq("stayPropertyId", sp._id)).collect(),
      ctx.db.query("stayExpenses").withIndex("by_stay_property", (q) => q.eq("stayPropertyId", sp._id)).collect(),
      ctx.db.query("stayProperties").withIndex("by_landlord", (q) => q.eq("landlordContactId", sp.landlordContactId)).collect(),
    ]);
    const names = await nameMaps(ctx, {
      properties: [sp.propertyId, ...landlordProps.map((p) => p.propertyId)],
      contacts: [sp.landlordContactId],
    });
    const unitOfLease = new Map(leases.map((l) => [l._id as string, l.unitId as string]));
    const unitOfExpense = new Map(expenses.map((e) => [e._id as string, (e.unitId as string | undefined) ?? null]));

    const chargeLists = await Promise.all(leases.map((l) => ctx.db.query("stayCharges").withIndex("by_lease", (q) => q.eq("leaseId", l._id)).collect()));
    const charges = chargeLists
      .flat()
      // Admin fees are the agency's, not the landlord's, as on the landlord statement.
      .filter((c) => c.stayPropertyId === sp._id && c.status !== "cancelled" && c.kind !== "admin_fee")
      .map((c) => ({ dueDate: c.dueDate, amount: c.amount, amountPaid: c.amountPaid, currency: c.currency, unitId: unitOfLease.get(c.leaseId) ?? null }));

    const useFinance = financeOn(access.org);
    const base = {
      source: useFinance ? ("finance" as const) : ("stay" as const),
      today: await todayForOrg(ctx, access.orgId),
      property: { _id: sp._id, name: names.property(sp.propertyId)?.title ?? "Property", feePct: sp.managementFeePct },
      landlord: { _id: sp.landlordContactId, name: names.contact(sp.landlordContactId)?.name ?? "Landlord" },
      /** The landlord's other properties: a consolidated payout covers these too. */
      otherProperties: landlordProps
        .filter((p) => p._id !== sp._id && p.isActive)
        .map((p) => names.property(p.propertyId)?.title ?? "Property")
        .sort((a, b) => a.localeCompare(b)),
      units: units
        .sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }))
        .map((u) => ({ _id: u._id, label: u.label })),
      from: args.from,
      to: args.to,
      unitId: args.unitId ?? null,
    };

    if (useFinance) {
      const lines = await ledgerLines(ctx, access.orgId, sp.landlordContactId, unitOfLease, unitOfExpense);
      return {
        ...base,
        sections: propertyMoneyFromLedger({ propertyId: sp._id, from: args.from, to: args.to, unitId: args.unitId ?? null, lines, charges }),
      };
    }

    // Sync Stay only.
    const payments: Doc<"stayPayments">[] = [];
    const depositApplied: Array<{ date: string; description: string; amount: number; currency: Doc<"stayLeases">["currency"]; unitId: string | null }> = [];
    for (const l of leases) {
      const ps = await ctx.db.query("stayPayments").withIndex("by_lease", (q) => q.eq("leaseId", l._id)).collect();
      payments.push(...ps.filter((p) => p.purpose === "rent" && !p.reversedAt));
      const dep = await ctx.db.query("stayDeposits").withIndex("by_lease", (q) => q.eq("leaseId", l._id)).first();
      // A deposit the landlord already holds is not money passing through us.
      if (dep && dep.heldIn !== "landlord") {
        for (const m of dep.movements) {
          if (m.kind === "applied") depositApplied.push({ date: m.date, description: "Deposit applied", amount: m.amount, currency: dep.currency, unitId: l.unitId });
        }
      }
    }
    const tenants = await nameMaps(ctx, { contacts: leases.map((l) => l.tenantContactId) });
    const tenantOf = new Map(leases.map((l) => [l._id as string, tenants.contact(l.tenantContactId)?.name ?? "Tenant"]));
    const holds = await repairHolds(ctx, expenses);
    return {
      ...base,
      sections: propertyMoneyFromStay({
        from: args.from,
        to: args.to,
        unitId: args.unitId ?? null,
        feePct: sp.managementFeePct,
        payments: payments.map((p) => ({
          date: p.paidOn,
          number: p.receiptNumber,
          description: `Rent from ${tenantOf.get(p.leaseId) ?? "tenant"}`,
          amount: p.amount,
          currency: p.currency,
          unitId: unitOfLease.get(p.leaseId) ?? null,
        })),
        depositApplied,
        expenses: expenses
          .filter((e) => chargedToLandlord(e, holds))
          .map((e) => ({ date: e.date, description: e.supplier ? `${e.description} (${e.supplier})` : e.description, amount: e.amount, currency: e.currency, unitId: e.unitId ?? null })),
        charges,
      }),
    };
  },
});

/** The landlord's whole ledger, with each line's kind and, where it can be traced, its unit. */
async function ledgerLines(
  ctx: QueryCtx,
  orgId: Id<"organizations">,
  landlordId: Id<"contacts">,
  unitOfLease: Map<string, string>,
  unitOfExpense: Map<string, string | null>
): Promise<LedgerLine[]> {
  const rows = await ctx.db
    .query("finLines")
    .withIndex("by_org_ledger_key", (q) => q.eq("orgId", orgId).eq("ledger", "landlord").eq("key", landlordId))
    .collect();
  const txCache = new Map<string, Doc<"finTransactions"> | null>();
  const txOf = async (id: Id<"finTransactions">) => {
    if (!txCache.has(id)) txCache.set(id, await ctx.db.get(id));
    return txCache.get(id)!;
  };
  const unitOfTx = async (t: Doc<"finTransactions"> | null): Promise<string | null> => {
    if (!t) return null;
    if (t.feeOfTxId) return unitOfTx(await txOf(t.feeOfTxId));
    if (t.leaseId) return unitOfLease.get(t.leaseId) ?? null;
    if (t.stayExpenseId) return unitOfExpense.get(t.stayExpenseId) ?? null;
    return null;
  };
  const out: LedgerLine[] = [];
  for (const l of rows) {
    const t = await txOf(l.txId);
    out.push({
      txId: l.txId,
      reversalOfTxId: t?.reversalOfId ?? null,
      date: l.date,
      currency: l.currency,
      amount: l.amount,
      propertyId: l.stayPropertyId ?? null,
      kind: lineKind(t, l.amount),
      number: t?.number ?? "",
      description: t?.description ?? "",
      unitId: await unitOfTx(t),
    });
  }
  return out;
}
