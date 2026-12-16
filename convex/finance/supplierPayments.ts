/**
 * Paying a supplier from trust for a landlord (FN-40): repairs, rates, levies.
 *
 * - A payment can name the SyncStay expense it pays (a repair's cost), so the
 *   repair counts once on the landlord's statements instead of twice.
 * - A repair over the landlord's threshold can't be paid until the landlord
 *   approves it, and a declined repair can't be paid from their money at all.
 * - Approval follows the payout setting (BRD Finance §4): with one approver a
 *   director pays at once; otherwise the payment is prepared and waits for a
 *   director (not the preparer, with two approvers) to approve it.
 */
import { ConvexError, v } from "convex/values";
import { mutation, query, MutationCtx, QueryCtx } from "../_generated/server";
import { Doc, Id } from "../_generated/dataModel";
import { nameMaps, todayForOrg } from "../stay/shared";
import { checkDate } from "./lib";
import { formatAmount } from "../stay/ledger";
import { METHOD_LABELS } from "../stay/validators";
import { approvalHold, HOLD_MESSAGES } from "../stay/repairApproval";
import { notifyUsers, orgAdminIds } from "../lib/notify";
import {
  FinanceAccess,
  financeAudit,
  getAccount,
  getSettings,
  postTransaction,
  requireDirector,
  requireFinance,
  requireFinanceStaff,
  userLabel,
} from "./core";

type Ctx = QueryCtx | MutationCtx;

export type SupplierPaymentInput = {
  date: string;
  accountId: Id<"finAccounts">;
  amount: number;
  method: Doc<"finSupplierPayments">["method"];
  reference?: string;
  description: string;
  supplier?: string;
  stayPropertyId: Id<"stayProperties">;
  stayExpenseId?: Id<"stayExpenses">;
  attachmentId?: Id<"_storage">;
};

/** Whether this person may pay a supplier at once, without a second step. */
export async function paysAtOnce(ctx: Ctx, access: FinanceAccess): Promise<boolean> {
  if (!access.canApprove) return false;
  const settings = await getSettings(ctx, access.orgId);
  return settings.approvers === "one";
}

/** Whether an expense already has a live payment, or one waiting for approval. */
async function alreadyPaid(ctx: Ctx, expenseId: Id<"stayExpenses">, except?: Id<"finSupplierPayments">) {
  const txs = await ctx.db
    .query("finTransactions")
    .withIndex("by_stay_expense", (q) => q.eq("stayExpenseId", expenseId))
    .take(20);
  if (txs.some((t) => t.kind === "payment" && !t.reversedAt && !t.reversalOfId)) return "paid" as const;
  const waiting = await ctx.db
    .query("finSupplierPayments")
    .withIndex("by_stay_expense", (q) => q.eq("stayExpenseId", expenseId))
    .take(20);
  if (waiting.some((p) => p.status === "prepared" && p._id !== except)) return "prepared" as const;
  return null;
}

/**
 * Check a supplier payment can go ahead: the property is the agency's, the
 * expense (if any) is on that property in the account's currency, its repair
 * is not held back by the landlord, and it isn't already paid.
 */
export async function checkSupplierPayment(
  ctx: Ctx,
  access: FinanceAccess,
  args: SupplierPaymentInput,
  except?: Id<"finSupplierPayments">
): Promise<{ sp: Doc<"stayProperties">; account: Doc<"finAccounts">; expense: Doc<"stayExpenses"> | null }> {
  const account = await getAccount(ctx, access.orgId, args.accountId);
  const sp = await ctx.db.get(args.stayPropertyId);
  if (!sp || sp.orgId !== access.orgId) throw new ConvexError("Property not found");
  if (!args.stayExpenseId) return { sp, account, expense: null };
  const expense = await ctx.db.get(args.stayExpenseId);
  if (!expense || expense.stayPropertyId !== sp._id) throw new ConvexError("Expense not found");
  if (expense.currency !== account.currency) throw new ConvexError(`That expense is in ${expense.currency}`);
  if (expense.maintenanceId) {
    const repair = await ctx.db.get(expense.maintenanceId);
    const hold = repair ? approvalHold(repair.landlordApproval) : null;
    if (hold) throw new ConvexError(HOLD_MESSAGES[hold]);
  }
  const paid = await alreadyPaid(ctx, expense._id, except);
  if (paid === "paid") throw new ConvexError("This expense has already been paid in SyncFinance");
  if (paid === "prepared") throw new ConvexError("A payment for this expense is already waiting for approval");
  return { sp, account, expense };
}

/** Post the payment out of trust, writing a SyncStay expense if it pays none. */
export async function postSupplierPayment(
  ctx: MutationCtx,
  access: FinanceAccess,
  args: SupplierPaymentInput & { number: string },
  checked: { sp: Doc<"stayProperties">; account: Doc<"finAccounts">; expense: Doc<"stayExpenses"> | null }
): Promise<Id<"finTransactions">> {
  const { sp, account } = checked;
  const currency = account.currency;
  let stayExpenseId = checked.expense?._id;
  if (!stayExpenseId) {
    stayExpenseId = await ctx.db.insert("stayExpenses", {
      orgId: access.orgId,
      stayPropertyId: sp._id,
      date: args.date,
      description: args.description,
      amount: args.amount,
      currency,
      supplier: args.supplier,
      rechargeToLandlord: true,
      createdByUserId: access.user._id,
      createdAt: Date.now(),
    });
  }
  return await postTransaction(
    ctx,
    access,
    {
      date: args.date,
      kind: "payment",
      number: args.number,
      description: args.description,
      method: args.method,
      reference: args.reference,
      supplier: args.supplier,
      counterparty: args.supplier,
      attachmentId: args.attachmentId,
      stayPropertyId: sp._id,
      stayExpenseId,
      contactId: sp.landlordContactId,
    },
    [
      { currency, amount: -args.amount, accountId: account._id },
      { currency, amount: -args.amount, ledger: "landlord", key: sp.landlordContactId, stayPropertyId: sp._id },
    ]
  );
}

/** Save a supplier payment to wait for a director, and tell the directors. */
export async function prepareSupplierPayment(
  ctx: MutationCtx,
  access: FinanceAccess,
  args: SupplierPaymentInput & { number: string },
  checked: { account: Doc<"finAccounts"> }
): Promise<Id<"finSupplierPayments">> {
  // The same date rule as posting, so a payment that could never be approved
  // (a closed month, a future date) is refused now, not at the director's step.
  const settings = await getSettings(ctx, access.orgId);
  const dateErr = checkDate(args.date, await todayForOrg(ctx, access.orgId), settings.lockedThrough);
  if (dateErr) throw new ConvexError(dateErr);
  const id = await ctx.db.insert("finSupplierPayments", {
    orgId: access.orgId,
    number: args.number,
    status: "prepared",
    date: args.date,
    accountId: args.accountId,
    currency: checked.account.currency,
    amount: args.amount,
    method: args.method,
    reference: args.reference,
    description: args.description,
    supplier: args.supplier,
    stayPropertyId: args.stayPropertyId,
    stayExpenseId: args.stayExpenseId,
    attachmentId: args.attachmentId,
    preparedByUserId: access.user._id,
    preparedAt: Date.now(),
  });
  const amount = formatAmount(args.amount, checked.account.currency);
  await financeAudit(ctx, access, {
    action: "finance.supplier_payment_prepare",
    description: `Prepared supplier payment ${args.number}: ${amount} ${args.description}`,
    targetType: "finSupplierPayment",
    targetId: id,
    targetLabel: args.number,
  });
  const directors = (await orgAdminIds(ctx, access.orgId)).filter((u) => u !== access.user._id);
  await notifyUsers(ctx, directors, {
    orgId: access.orgId,
    module: "finance",
    kind: "supplier_payment_approval",
    title: `Supplier payment to approve: ${amount}`,
    body: args.supplier ? `${args.supplier}: ${args.description}` : args.description,
    href: "/app/finance/money",
  });
  return id;
}

/** Prepared supplier payments, for the director to approve or cancel. */
export const listPrepared = query({
  args: {},
  handler: async (ctx) => {
    const access = await requireFinance(ctx);
    requireFinanceStaff(access);
    const settings = await getSettings(ctx, access.orgId);
    const rows = await ctx.db
      .query("finSupplierPayments")
      .withIndex("by_org_status", (q) => q.eq("orgId", access.orgId).eq("status", "prepared"))
      .take(200);
    const sps = (await Promise.all(rows.map((r) => ctx.db.get(r.stayPropertyId)))).filter(
      (sp): sp is Doc<"stayProperties"> => !!sp
    );
    const names = await nameMaps(ctx, {
      properties: sps.map((sp) => sp.propertyId),
      contacts: sps.map((sp) => sp.landlordContactId),
    });
    const out = [];
    for (const r of rows) {
      const sp = sps.find((s) => s._id === r.stayPropertyId);
      const preparer = await ctx.db.get(r.preparedByUserId);
      out.push({
        _id: r._id,
        number: r.number,
        date: r.date,
        currency: r.currency,
        amount: r.amount,
        method: METHOD_LABELS[r.method],
        description: r.description,
        supplier: r.supplier ?? "",
        propertyName: sp ? (names.property(sp.propertyId)?.title ?? "Property") : "Property",
        landlordName: sp ? (names.contact(sp.landlordContactId)?.name ?? "Landlord") : "Landlord",
        forRepair: !!r.stayExpenseId,
        preparedBy: preparer ? userLabel(preparer) : "Someone",
        canApprove: access.canApprove && (settings.approvers === "one" || r.preparedByUserId !== access.user._id),
      });
    }
    return out.sort((a, b) => (a.date < b.date ? -1 : 1));
  },
});

/** A director approves a prepared supplier payment, which posts it. */
export const approve = mutation({
  args: { id: v.id("finSupplierPayments"), reference: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const access = await requireFinance(ctx);
    requireDirector(access);
    const p = await ctx.db.get(args.id);
    if (!p || p.orgId !== access.orgId) throw new ConvexError("Payment not found");
    if (p.status !== "prepared") throw new ConvexError("Only a prepared payment can be approved");
    const settings = await getSettings(ctx, access.orgId);
    if (settings.approvers === "two" && p.preparedByUserId === access.user._id) {
      throw new ConvexError("Two approvers are required. Another director must approve a payment you prepared.");
    }
    const input: SupplierPaymentInput & { number: string } = {
      number: p.number,
      date: p.date,
      accountId: p.accountId,
      amount: p.amount,
      method: p.method,
      reference: args.reference?.trim() || p.reference,
      description: p.description,
      supplier: p.supplier,
      stayPropertyId: p.stayPropertyId,
      stayExpenseId: p.stayExpenseId,
      attachmentId: p.attachmentId,
    };
    // Check again: the landlord may have declined the repair meanwhile.
    const checked = await checkSupplierPayment(ctx, access, input, p._id);
    const txId = await postSupplierPayment(ctx, access, input, checked);
    await ctx.db.patch(p._id, {
      status: "paid",
      txId,
      reference: input.reference,
      approvedByUserId: access.user._id,
      paidAt: Date.now(),
    });
    await financeAudit(ctx, access, {
      action: "finance.supplier_payment_pay",
      description: `Approved and paid ${p.number}: ${formatAmount(p.amount, p.currency)} ${p.description}`,
      targetType: "finTransaction",
      targetId: txId,
      targetLabel: p.number,
    });
    return { txId, number: p.number };
  },
});

/** Cancel a prepared supplier payment. Nothing was posted, so nothing to undo. */
export const cancel = mutation({
  args: { id: v.id("finSupplierPayments"), reason: v.string() },
  handler: async (ctx, args) => {
    const access = await requireFinance(ctx);
    requireFinanceStaff(access);
    const p = await ctx.db.get(args.id);
    if (!p || p.orgId !== access.orgId) throw new ConvexError("Payment not found");
    if (p.status !== "prepared") throw new ConvexError("Only a prepared payment can be cancelled");
    const reason = args.reason.trim();
    if (!reason) throw new ConvexError("Give a reason");
    await ctx.db.patch(p._id, { status: "cancelled", cancelReason: reason });
    await financeAudit(ctx, access, {
      action: "finance.supplier_payment_cancel",
      description: `Cancelled supplier payment ${p.number}: ${reason}`,
      targetType: "finSupplierPayment",
      targetId: p._id,
      targetLabel: p.number,
    });
  },
});

/**
 * Open repair costs on a property, for linking a payment to its repair:
 * expenses raised from a maintenance request and not yet paid in SyncFinance,
 * with whether the landlord's approval still holds them back.
 */
export const openRepairs = query({
  args: { stayPropertyId: v.id("stayProperties") },
  handler: async (ctx, args) => {
    const access = await requireFinance(ctx);
    requireFinanceStaff(access);
    const sp = await ctx.db.get(args.stayPropertyId);
    if (!sp || sp.orgId !== access.orgId) return [];
    const expenses = await ctx.db
      .query("stayExpenses")
      .withIndex("by_stay_property", (q) => q.eq("stayPropertyId", sp._id))
      .collect();
    const out = [];
    for (const e of expenses) {
      if (!e.maintenanceId) continue;
      if (await alreadyPaid(ctx, e._id)) continue;
      const repair = await ctx.db.get(e.maintenanceId);
      out.push({
        _id: e._id,
        date: e.date,
        description: e.description,
        amount: e.amount,
        currency: e.currency,
        supplier: e.supplier ?? "",
        hold: repair ? approvalHold(repair.landlordApproval) : null,
      });
    }
    return out.sort((a, b) => (a.date < b.date ? 1 : -1));
  },
});
