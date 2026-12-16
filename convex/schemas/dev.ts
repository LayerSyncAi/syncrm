/**
 * SyncDev tables: the stand inventory of each development, and payments
 * recorded by agencies that do not have SyncFinance.
 *
 * Developments (finDevelopments) and sales to buyers on payment plans
 * (finStands) are shared with SyncFinance; see convex/schemas/finance.ts.
 * A sale points at its inventory stand (finStands.devStandId) and the stand
 * at its live sale (devStands.saleId).
 */
import { defineTable } from "convex/server";
import { v } from "convex/values";
import { finCurrency, finMethod } from "./finance";
import { devPlanTerms, devStandStatus } from "./devShared";


export const devTables = {
  // One stand (or unit, or plot) in a development, sold or not.
  devStands: defineTable({
    orgId: v.id("organizations"),
    developmentId: v.id("finDevelopments"),
    number: v.string(),
    sizeSqm: v.optional(v.number()),
    price: v.number(),
    status: devStandStatus,
    // A hold for a prospective buyer, released by hand or on its date.
    reservedFor: v.optional(
      v.object({
        name: v.string(),
        phone: v.optional(v.string()),
        until: v.optional(v.string()),
        byUserId: v.id("users"),
        // The buyer as a contact, and the agent the hold is for (3.1).
        contactId: v.optional(v.id("contacts")),
        agentUserId: v.optional(v.id("users")),
      })
    ),
    // Another agency's sale or hold, or the developer withholding it (2.1).
    external: v.optional(
      v.object({
        agency: v.optional(v.string()),
        date: v.optional(v.string()),
        until: v.optional(v.string()),
        notes: v.optional(v.string()),
        byUserId: v.id("users"),
      })
    ),
    // Phase and type keys from the development (4.1), and a premium such as +5% for a corner.
    phaseKey: v.optional(v.string()),
    typeKey: v.optional(v.string()),
    premiumPct: v.optional(v.number()),
    saleId: v.optional(v.id("finStands")),
    notes: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_org", ["orgId"])
    .index("by_development", ["developmentId"]),

  // Payments on a sale when the agency does not have SyncFinance. With
  // Finance on, payments are ledger receipts instead; bringing these into
  // Finance later sets finTxId so they are not counted twice.
  devPayments: defineTable({
    orgId: v.id("organizations"),
    standId: v.id("finStands"),
    kind: v.union(v.literal("receipt"), v.literal("refund")),
    number: v.string(),
    date: v.string(),
    amount: v.number(),
    currency: finCurrency,
    method: finMethod,
    reference: v.optional(v.string()),
    reversedAt: v.optional(v.number()),
    reversedByUserId: v.optional(v.id("users")),
    reverseReason: v.optional(v.string()),
    finTxId: v.optional(v.id("finTransactions")),
    createdByUserId: v.id("users"),
    createdAt: v.number(),
  })
    .index("by_org", ["orgId"])
    .index("by_stand", ["standId"]),

  // Saved payment plans (1.1): set up once, picked on the Sell form. A sale
  // keeps a copy of the plan as signed, so editing a plan changes no sale.
  devPlans: defineTable({
    orgId: v.id("organizations"),
    terms: devPlanTerms,
    // The developments that offer it; empty means every development.
    developmentIds: v.array(v.id("finDevelopments")),
    archivedAt: v.optional(v.number()),
    createdByUserId: v.id("users"),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_org", ["orgId"]),

  // Who did what on each stand (2.3): every reservation, sale, status and
  // price change and release, with the old and new values.
  devStandEvents: defineTable({
    orgId: v.id("organizations"),
    developmentId: v.id("finDevelopments"),
    standId: v.id("devStands"),
    kind: v.union(
      v.literal("added"),
      v.literal("reserved"),
      v.literal("released"),
      v.literal("sold"),
      v.literal("sale_cancelled"),
      v.literal("status"),
      v.literal("price"),
      v.literal("edited"),
      v.literal("confirmed")
    ),
    from: v.optional(v.string()),
    to: v.optional(v.string()),
    note: v.optional(v.string()),
    userId: v.optional(v.id("users")),
    userName: v.string(),
    at: v.number(),
  })
    .index("by_stand", ["standId"])
    .index("by_development", ["developmentId"])
    .index("by_org", ["orgId"]),
};
