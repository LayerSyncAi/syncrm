/**
 * A demo agency for Apple's App Review (and sales demos): an organisation
 * with every module switched on, filled with invented sample data, and an
 * existing login moved in as its admin.
 *
 * Run once from the Convex dashboard (Functions → demoAgency:setUp) or the CLI:
 *
 *   npx convex run demoAgency:setUp '{"email":"reviewer@example.com"}'
 *
 * Every step is safe to run again: it skips whatever is already there. All
 * people, phone numbers and companies are made up (phones use the 000 range,
 * emails use example.com), and nothing is emailed or notified.
 *
 * Money goes through the same helpers the app uses (leases, receipts,
 * invoices), so balances, arrears and the trust ledger all agree.
 */
import { ConvexError, v } from "convex/values";
import { internalAction, internalMutation, MutationCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import { Doc, Id } from "./_generated/dataModel";
import { recordAudit } from "./logs";
import { normalizePhone } from "./contacts";
import { MODULE_KEYS } from "./lib/modules";
import { seedOrgDefaults } from "./lib/orgDefaults";
import { StayAccess } from "./stay/access";
import { createLease } from "./stay/leases";
import { recordPayment } from "./stay/payments";
import { insertCharge } from "./stay/money";
import {
  ensureSettings as ensureStaySettings,
  linkLandlordToProperty,
  refreshUnitStatus,
  upsertLandlord,
} from "./stay/shared";
import { addDays, addMonths, dueDateFor, periodLabel, periodOf, todayIn } from "./stay/ledger";
import { FinanceAccess } from "./finance/core";
import { createInvoice } from "./finance/invoices";
import { ensureSettings as ensureWorthSettings } from "./worth/settings";
import { addSystemNote } from "./worth/jobs";
import { allocateReference } from "./worth/lib";

export const DEMO_SLUG = "syncestate-demo";
const DEMO_NAME = "SyncEstate Demo Realty";

type Seed = { orgId: Id<"organizations">; adminId: Id<"users"> };
const seedArgs = { orgId: v.id("organizations"), adminId: v.id("users") };

/** Run the whole set-up. Returns what it did, step by step. */
export const setUp = internalAction({
  args: { email: v.string() },
  handler: async (ctx, args): Promise<{ orgId: Id<"organizations">; steps: string[] }> => {
    const seed: Seed = await ctx.runMutation(internal.demoAgency.prepareAgency, { email: args.email });
    const steps = [
      await ctx.runMutation(internal.demoAgency.seedCrm, seed),
      await ctx.runMutation(internal.demoAgency.seedStay, seed),
      await ctx.runMutation(internal.demoAgency.seedFinance, seed),
      await ctx.runMutation(internal.demoAgency.seedWorth, seed),
      await ctx.runMutation(internal.demoAgency.seedDev, seed),
    ];
    return { orgId: seed.orgId, steps };
  },
});

// ── Agency and login ─────────────────────────────────────────────────

/**
 * Create the demo agency (or find it) and move the login in as its admin.
 * The login keeps its email, password and sessions; only its agency, role
 * and module access change.
 */
export const prepareAgency = internalMutation({
  args: { email: v.string() },
  handler: async (ctx, args): Promise<Seed> => {
    const email = args.email.trim().toLowerCase();
    const user = await ctx.db
      .query("users")
      .withIndex("by_email", (q) => q.eq("email", email))
      .first();
    if (!user) throw new ConvexError(`No login found for ${email}`);
    if (user.isPlatformAdmin) throw new ConvexError("That is a LayerSync platform admin, not an agency login");
    if (user.portalKind) throw new ConvexError("That is a landlord or tenant portal login");

    const now = Date.now();
    let org = await ctx.db
      .query("organizations")
      .withIndex("by_slug", (q) => q.eq("slug", DEMO_SLUG))
      .first();
    if (!org) {
      const orgId = await ctx.db.insert("organizations", {
        name: DEMO_NAME,
        slug: DEMO_SLUG,
        enabledModules: [...MODULE_KEYS],
        defaultCurrency: "USD",
        address: "1 Demo Close, Belgravia, Harare",
        phone: "+263 24 200 0000",
        email: "office@demo-realty.example.com",
        isDemo: true,
        plan: "standard",
        createdAt: now,
        updatedAt: now,
      });
      org = (await ctx.db.get(orgId))!;
    }
    if (!org.isDemo) throw new ConvexError(`${org.name} is not marked as a demo agency`);

    const from = user.orgId ? await ctx.db.get(user.orgId) : null;
    await ctx.db.patch(user._id, {
      orgId: org._id,
      role: "admin",
      isActive: true,
      // Admins open every module; drop any group or job-role access.
      estateRoles: undefined,
      moduleAccessMode: undefined,
      groupId: undefined,
      groupModules: undefined,
      groupRoles: undefined,
      extraModules: undefined,
      branchId: undefined,
      agentMode: false,
      showOnboardingInterface: false,
      updatedAt: now,
    });
    await seedOrgDefaults(ctx, { orgId: org._id, ownerId: user._id, modules: org.enabledModules ?? [...MODULE_KEYS] });

    if (from?._id !== org._id) {
      await recordAudit(ctx, {
        actorUserId: user._id,
        actorLabel: "LayerSync (demo set-up)",
        action: "user.move_org",
        category: "user",
        description: `Moved ${email} into ${org.name} as admin${from ? ` (from ${from.name})` : ""}`,
        targetType: "user",
        targetId: user._id,
        targetLabel: email,
        orgId: org._id,
      });
    }
    return { orgId: org._id, adminId: user._id };
  },
});

// ── Shared helpers ───────────────────────────────────────────────────

const today = () => todayIn();
/** An instant on a given local date, at a Harare hour (UTC+2). */
const at = (date: string, hour: number) => Date.parse(`${date}T${String(hour - 2).padStart(2, "0")}:00:00Z`);

async function loadSeed(ctx: MutationCtx, seed: Seed) {
  const org = await ctx.db.get(seed.orgId);
  const admin = await ctx.db.get(seed.adminId);
  if (!org?.isDemo) throw new ConvexError("Demo agency not found");
  if (!admin || admin.orgId !== org._id) throw new ConvexError("The demo admin is not in the demo agency");
  return { org, admin: admin as Doc<"users"> & { orgId: Id<"organizations"> } };
}

/** Demo staff without a login, so the agency has a team to assign work to. */
async function demoAgents(ctx: MutationCtx, orgId: Id<"organizations">): Promise<Id<"users">[]> {
  const people = [
    { email: "rudo.moyo@demo-realty.example.com", name: "Rudo Moyo" },
    { email: "tapiwa.ncube@demo-realty.example.com", name: "Tapiwa Ncube" },
  ];
  const ids: Id<"users">[] = [];
  for (const p of people) {
    const existing = await ctx.db
      .query("users")
      .withIndex("by_email", (q) => q.eq("email", p.email))
      .first();
    if (existing) {
      ids.push(existing._id);
      continue;
    }
    const now = Date.now();
    ids.push(
      await ctx.db.insert("users", {
        email: p.email,
        fullName: p.name,
        name: p.name,
        role: "agent",
        isActive: true,
        orgId,
        createdAt: now,
        updatedAt: now,
      })
    );
  }
  return ids;
}

async function addContact(
  ctx: MutationCtx,
  seed: Seed,
  c: Partial<Omit<Doc<"contacts">, "_id" | "_creationTime">> & { name: string; phone: string },
  owners: Id<"users">[]
): Promise<Id<"contacts">> {
  const now = Date.now();
  return ctx.db.insert("contacts", {
    ...c,
    normalizedPhone: normalizePhone(c.phone),
    email: c.email ?? `${c.name.toLowerCase().replace(/[^a-z]+/g, ".")}@example.com`,
    ownerUserIds: owners,
    createdByUserId: seed.adminId,
    orgId: seed.orgId,
    createdAt: now,
    updatedAt: now,
  });
}

async function findProperty(ctx: MutationCtx, orgId: Id<"organizations">, title: string) {
  return (await ctx.db.query("properties").withIndex("by_org", (q) => q.eq("orgId", orgId)).collect()).find(
    (p) => p.title === title
  );
}

const AVONDALE = "Avondale Court, 2 bed garden flats";
const MOUNT_PLEASANT = "3 bed cluster, Mount Pleasant";
const BELGRAVIA = "Office suite, Belgravia";

// ── SynCRM ───────────────────────────────────────────────────────────

export const seedCrm = internalMutation({
  args: seedArgs,
  handler: async (ctx, seed): Promise<string> => {
    await loadSeed(ctx, seed);
    const existing = await ctx.db.query("leads").withIndex("by_org", (q) => q.eq("orgId", seed.orgId)).first();
    if (existing) return "CRM: already has data";

    const [rudo, tapiwa] = await demoAgents(ctx, seed.orgId);
    const now = Date.now();
    const d = today();

    // Properties on the books.
    const listings: Array<Omit<Doc<"properties">, "_id" | "_creationTime" | "orgId" | "createdAt" | "updatedAt">> = [
      { title: "4 bed house, Borrowdale Brooke", type: "house", listingType: "sale", price: 285000, currency: "USD", location: "Borrowdale Brooke", area: 2000, bedrooms: 4, bathrooms: 3, status: "available", description: "Family home on a quiet close with a pool, double garage and staff quarters.", images: [], ownershipType: "agent", ownerUserIds: [rudo] },
      { title: AVONDALE, type: "apartment", listingType: "rent", price: 650, currency: "USD", location: "Avondale", area: 95, bedrooms: 2, bathrooms: 1, status: "available", description: "Three garden flats in a secure complex close to Avondale shops.", images: [], ownershipType: "company", ownerUserIds: [] },
      { title: MOUNT_PLEASANT, type: "house", listingType: "sale", price: 145000, currency: "USD", location: "Mount Pleasant", area: 600, bedrooms: 3, bathrooms: 2, status: "under_offer", description: "Modern cluster in a gated development of six units.", images: [], ownershipType: "agent", ownerUserIds: [tapiwa] },
      { title: BELGRAVIA, type: "commercial", commercialType: "office", listingType: "rent", price: 1800, currency: "USD", location: "Belgravia", area: 180, status: "available", description: "First-floor office suite with eight parking bays and backup power.", images: [], ownershipType: "company", ownerUserIds: [] },
      { title: "Residential stand, Madokero", type: "land", listingType: "sale", price: 35000, currency: "USD", location: "Madokero", area: 600, status: "available", description: "Serviced 600 m² stand with title deeds.", images: [], ownershipType: "agent", ownerUserIds: [rudo] },
      { title: "3 bed house, Greendale", type: "house", listingType: "rent", price: 1200, currency: "USD", location: "Greendale", area: 1200, bedrooms: 3, bathrooms: 2, status: "available", description: "Walled house with borehole and solar geyser.", images: [], ownershipType: "agent", ownerUserIds: [tapiwa] },
    ];
    const propertyIds: Id<"properties">[] = [];
    for (const p of listings) {
      propertyIds.push(
        await ctx.db.insert("properties", {
          ...p,
          listedOnMarketAt: at(addDays(d, -30), 9),
          createdByUserId: seed.adminId,
          orgId: seed.orgId,
          createdAt: now,
          updatedAt: now,
        })
      );
    }

    // A seller for the Borrowdale house.
    const seller = await addContact(ctx, seed, { name: "Tendai Chikore", phone: "+263 77 000 0201", ownerType: "seller", isBuyerTenant: false }, [rudo]);
    await ctx.db.insert("propertyOwners", { propertyId: propertyIds[0], contactId: seller, role: "seller", linkedByUserId: seed.adminId, linkedAt: now, orgId: seed.orgId });

    const stages = (await ctx.db.query("pipelineStages").withIndex("by_org", (q) => q.eq("orgId", seed.orgId)).collect()).sort((a, b) => a.order - b.order);
    const open = stages.filter((s) => !s.isTerminal);
    const won = stages.find((s) => s.terminalOutcome === "won");
    const lost = stages.find((s) => s.terminalOutcome === "lost");
    if (open.length === 0 || !won || !lost) throw new ConvexError("The demo agency has no pipeline stages");
    const stage = (i: number) => open[Math.min(i, open.length - 1)]._id;

    const buyers: Array<{
      name: string; phone: string; interest: "rent" | "buy"; min: number; max: number; areas: string[];
      source: Doc<"leads">["source"]; stageId: Id<"pipelineStages">; owner: Id<"users">; notes: string;
      property?: number; closed?: { value?: number; reason?: string };
    }> = [
      { name: "Chipo Mlambo", phone: "+263 77 000 0101", interest: "buy", min: 200000, max: 300000, areas: ["Borrowdale Brooke", "Borrowdale"], source: "website", stageId: stage(0), owner: rudo, notes: "Enquired online about the Borrowdale Brooke house.", property: 0 },
      { name: "Blessing Dube", phone: "+263 77 000 0102", interest: "rent", min: 500, max: 800, areas: ["Avondale", "Belgravia"], source: "facebook", stageId: stage(1), owner: tapiwa, notes: "Relocating from Bulawayo next month.", property: 1 },
      { name: "Tatenda Gumbo", phone: "+263 77 000 0103", interest: "buy", min: 120000, max: 160000, areas: ["Mount Pleasant"], source: "referral", stageId: stage(2), owner: tapiwa, notes: "Pre-approved for a mortgage. Wants a cluster.", property: 2 },
      { name: "Rumbidzai Sibanda", phone: "+263 77 000 0104", interest: "rent", min: 1500, max: 2000, areas: ["Belgravia"], source: "walk_in", stageId: stage(3), owner: seed.adminId, notes: "Needs office space for a team of 12.", property: 3 },
      { name: "Farai Ziyambi", phone: "+263 77 000 0105", interest: "buy", min: 130000, max: 150000, areas: ["Mount Pleasant"], source: "propertybook", stageId: stage(4), owner: tapiwa, notes: "Offer of $140,000 made on the Mount Pleasant cluster.", property: 2 },
      { name: "Kudakwashe Marufu", phone: "+263 77 000 0106", interest: "buy", min: 30000, max: 40000, areas: ["Madokero"], source: "whatsapp", stageId: stage(0), owner: rudo, notes: "Asked about stands with title.", property: 4 },
      { name: "Nyarai Chari", phone: "+263 77 000 0107", interest: "rent", min: 1000, max: 1300, areas: ["Greendale"], source: "instagram", stageId: won._id, owner: tapiwa, notes: "Signed for a house in Greendale.", property: 5, closed: { value: 1200 } },
      { name: "Simba Mapfumo", phone: "+263 77 000 0108", interest: "buy", min: 250000, max: 280000, areas: ["Borrowdale"], source: "referral", stageId: lost._id, owner: rudo, notes: "Bought privately in the end.", property: 0, closed: { reason: "Bought elsewhere" } },
    ];

    let leadsAdded = 0;
    let tasksAdded = 0;
    for (const [i, b] of buyers.entries()) {
      const contactId = await addContact(
        ctx,
        seed,
        { name: b.name, phone: b.phone, isBuyerTenant: true, interestType: b.interest, budgetCurrency: "USD", budgetMin: b.min, budgetMax: b.max, preferredAreas: b.areas },
        [b.owner]
      );
      const created = at(addDays(d, -(20 - i * 2)), 9);
      const leadId = await ctx.db.insert("leads", {
        contactId,
        fullName: b.name,
        phone: b.phone,
        normalizedPhone: normalizePhone(b.phone),
        email: `${b.name.toLowerCase().replace(/[^a-z]+/g, ".")}@example.com`,
        source: b.source,
        interestType: b.interest,
        budgetCurrency: "USD",
        budgetMin: b.min,
        budgetMax: b.max,
        preferredAreas: b.areas,
        notes: b.notes,
        stageId: b.stageId,
        ownerUserId: b.owner,
        closedAt: b.closed ? at(addDays(d, -3), 15) : undefined,
        closeReason: b.closed?.reason,
        dealValue: b.closed?.value,
        dealCurrency: b.closed?.value ? "USD" : undefined,
        orgId: seed.orgId,
        createdAt: created,
        updatedAt: now,
      });
      leadsAdded++;

      // A finished call, and for open deals a next step on the calendar.
      const propertyId = b.property !== undefined ? propertyIds[b.property] : undefined;
      const tasks: Array<Pick<Doc<"activities">, "type" | "title" | "description" | "status"> & { when: number }> = [
        { type: "call", title: `Intro call with ${b.name}`, description: "Discussed budget, areas and timing.", status: "completed", when: at(addDays(d, -(10 - i)), 10) },
      ];
      if (!b.closed) {
        tasks.push(
          i % 2 === 0
            ? { type: "viewing", title: `Viewing with ${b.name}`, description: "Meet at the property.", status: "todo", when: at(addDays(d, 1 + (i % 3)), 10 + i) }
            : { type: "follow_up", title: `Follow up with ${b.name}`, description: "Check in after the viewing.", status: "todo", when: at(addDays(d, 2 + (i % 3)), 9 + i) }
        );
      }
      for (const t of tasks) {
        await ctx.db.insert("activities", {
          leadId,
          propertyId,
          contactId,
          type: t.type,
          title: t.title,
          description: t.description,
          scheduledAt: t.when,
          scheduledTimezone: "Africa/Harare",
          status: t.status,
          completedAt: t.status === "completed" ? t.when : undefined,
          completionNotes: t.status === "completed" ? "Keen to move ahead." : undefined,
          assignedToUserId: b.owner,
          createdByUserId: seed.adminId,
          // No nextReminderAt, so nobody is reminded about demo work.
          orgId: seed.orgId,
          createdAt: now,
          updatedAt: now,
        });
        tasksAdded++;
      }
      await ctx.db.patch(leadId, { lastActivityAt: Math.max(...tasks.map((t) => t.when).filter((w) => w <= now), created), activityCount: tasks.length });
    }

    return `CRM: ${propertyIds.length} properties, ${leadsAdded} leads, ${tasksAdded} tasks`;
  },
});

// ── SyncStay ─────────────────────────────────────────────────────────

/** The demo admin as a director with full Stay rights. */
function stayAccess(org: Doc<"organizations">, admin: Doc<"users"> & { orgId: Id<"organizations"> }): StayAccess {
  return {
    user: admin,
    org,
    orgId: org._id,
    isDirector: true,
    seesAll: true,
    canEditLeases: true,
    canRecordPayments: true,
    canAdmin: true,
  } as unknown as StayAccess;
}

export const seedStay = internalMutation({
  args: seedArgs,
  handler: async (ctx, seed): Promise<string> => {
    const { org, admin } = await loadSeed(ctx, seed);
    const existing = await ctx.db.query("stayProperties").withIndex("by_org", (q) => q.eq("orgId", seed.orgId)).first();
    if (existing) return "Stay: already has data";
    const property = await findProperty(ctx, seed.orgId, AVONDALE);
    if (!property) throw new ConvexError("Run the CRM step first");

    const access = stayAccess(org, admin);
    await ensureStaySettings(ctx, seed.orgId);
    const now = Date.now();
    const d = today();

    const landlord = await upsertLandlord(ctx, access, {
      person: { name: "Farai Mutasa", phone: "+263 77 000 0301", email: "farai.mutasa@example.com" },
    });
    const spId = await ctx.db.insert("stayProperties", {
      orgId: seed.orgId,
      propertyId: property._id,
      landlordContactId: landlord,
      managerUserId: seed.adminId,
      kind: "residential",
      managementFeePct: 10,
      isActive: true,
      createdByUserId: seed.adminId,
      createdAt: now,
      updatedAt: now,
    });
    await linkLandlordToProperty(ctx, access, property._id, landlord);

    const rooms = ["Lounge", "Kitchen", "Bedroom 1", "Bedroom 2", "Bathroom"];
    const units: Id<"stayUnits">[] = [];
    for (const label of ["Flat 1", "Flat 2", "Flat 3"]) {
      units.push(await ctx.db.insert("stayUnits", { orgId: seed.orgId, stayPropertyId: spId, label, bedrooms: 2, status: "vacant", rooms, createdAt: now, updatedAt: now }));
    }

    const thisMonth = periodOf(d);
    const leases = [
      // Pays on time; this month's rent is still to come.
      { unit: units[0], name: "Nyasha Banda", phone: "+263 77 000 0311", rent: 650, months: 3, paidMonths: 3 },
      // Paid the first month only, so last month's rent is in arrears.
      { unit: units[1], name: "Kudzai Phiri", phone: "+263 77 000 0312", rent: 600, months: 2, paidMonths: 1 },
    ];
    let receipts = 0;
    for (const l of leases) {
      const firstMonth = addMonths(thisMonth, -l.months);
      const startDate = `${firstMonth}-01`;
      const leaseId = await createLease(ctx, access, {
        unitId: l.unit,
        tenant: { person: { name: l.name, phone: l.phone, email: `${l.name.toLowerCase().replace(/[^a-z]+/g, ".")}@example.com` } },
        startDate,
        endDate: addDays(`${addMonths(firstMonth, 12)}-01`, -1),
        rentAmount: l.rent,
        currency: "USD",
        dueDay: 1,
        depositAmount: l.rent,
        depositHeldIn: "trust",
        chargeFirstMonth: true,
        silent: true,
      });
      let lease = (await ctx.db.get(leaseId))!;
      for (let m = 1; m <= l.months; m++) {
        const period = addMonths(firstMonth, m);
        await insertCharge(ctx, lease, {
          kind: "rent",
          description: `Rent ${periodLabel(period)}`,
          amount: l.rent,
          dueDate: dueDateFor(period, 1),
          period,
          createdByUserId: seed.adminId,
        });
      }
      await recordPayment(ctx, access, lease, { purpose: "deposit", paidOn: startDate, amount: l.rent, currency: "USD", method: "bank_transfer", emailReceipt: false });
      receipts++;
      for (let m = 0; m < l.paidMonths; m++) {
        lease = (await ctx.db.get(leaseId))!;
        const paidOn = addDays(dueDateFor(addMonths(firstMonth, m), 1), 2);
        await recordPayment(ctx, access, lease, { purpose: "rent", paidOn: paidOn > d ? d : paidOn, amount: l.rent, currency: "USD", method: m % 2 ? "cash" : "bank_transfer", emailReceipt: false });
        receipts++;
      }
    }
    for (const u of units) await refreshUnitStatus(ctx, u);

    await ctx.db.insert("stayMaintenance", {
      orgId: seed.orgId,
      stayPropertyId: spId,
      unitId: units[1],
      raisedVia: "staff",
      raisedByUserId: seed.adminId,
      title: "Kitchen tap leaking",
      description: "Tenant reports a steady drip from the kitchen mixer tap.",
      photos: [],
      status: "in_progress",
      assigneeUserId: seed.adminId,
      createdAt: now,
      updatedAt: now,
    });
    return `Stay: 1 property, 3 units, 2 leases, ${receipts} receipts, 1 maintenance job`;
  },
});

// ── SyncFinance ──────────────────────────────────────────────────────

export const seedFinance = internalMutation({
  args: seedArgs,
  handler: async (ctx, seed): Promise<string> => {
    const { org, admin } = await loadSeed(ctx, seed);
    const existing = await ctx.db.query("finInvoices").withIndex("by_org", (q) => q.eq("orgId", seed.orgId)).first();
    if (existing) return "Finance: already has data";
    const access = { user: admin, org, orgId: org._id, isDirector: true, isStaff: true, canApprove: true } as unknown as FinanceAccess;
    const d = today();
    const client = await addContact(ctx, seed, { name: "Highveld Holdings (demo)", phone: "+263 24 200 0401", company: "Highveld Holdings (demo)", entityKind: "company", isBuyerTenant: false }, [seed.adminId]);
    await createInvoice(ctx, access, {
      contactId: client,
      clientName: "Highveld Holdings (demo)",
      date: addDays(d, -12),
      dueDate: addDays(d, 18),
      currency: "USD",
      lines: [{ description: "Letting fee: office suite, Belgravia (one month's rent)", quantity: 1, unitPrice: 1800 }],
    });
    await createInvoice(ctx, access, {
      clientName: "Tendai Chikore",
      date: addDays(d, -4),
      dueDate: addDays(d, 26),
      currency: "USD",
      lines: [
        { description: "Marketing pack: photos and listing", quantity: 1, unitPrice: 150 },
        { description: "Valuation certificate", quantity: 1, unitPrice: 250 },
      ],
    });
    return "Finance: 2 invoices (rent receipts are in the trust account from the Stay step)";
  },
});

// ── SyncWorth ────────────────────────────────────────────────────────

export const seedWorth = internalMutation({
  args: seedArgs,
  handler: async (ctx, seed): Promise<string> => {
    await loadSeed(ctx, seed);
    const existing = await ctx.db.query("worthJobs").withIndex("by_org", (q) => q.eq("orgId", seed.orgId)).first();
    if (existing) return "Worth: already has data";
    const settings = await ensureWorthSettings(ctx, seed.orgId);
    const now = Date.now();
    const d = today();
    const jobs = [
      { property: MOUNT_PLEASANT, client: "Demo Bank Ltd", party: "bank" as const, purpose: "bank_lending" as const, cls: "residential" as const, fee: 250, received: -5, due: 5, assigned: true },
      { property: BELGRAVIA, client: "Highveld Holdings (demo)", party: "owner" as const, purpose: "insurance" as const, cls: "commercial" as const, fee: 450, received: -1, due: 9, assigned: false },
    ];
    let seq = { prefix: settings.referencePrefix, seqYear: settings.seqYear, nextSeq: settings.nextSeq };
    for (const j of jobs) {
      const property = await findProperty(ctx, seed.orgId, j.property);
      if (!property) throw new ConvexError("Run the CRM step first");
      const contacts = await ctx.db.query("contacts").withIndex("by_org", (q) => q.eq("orgId", seed.orgId)).collect();
      const clientId =
        contacts.find((c) => c.name === j.client)?._id ??
        (await addContact(ctx, seed, { name: j.client, phone: "+263 24 200 0501", company: j.client, entityKind: "company", isBuyerTenant: false }, [seed.adminId]));
      await ctx.db.patch(clientId, { isValuationClient: true, updatedAt: now });

      const ref = allocateReference(seq, Math.max(Number(d.slice(0, 4)), seq.seqYear));
      seq = { prefix: seq.prefix, seqYear: ref.seqYear, nextSeq: ref.nextSeq };
      const statusLog: Doc<"worthJobs">["statusLog"] = [{ status: "new", at: now, byUserId: seed.adminId }];
      if (j.assigned) statusLog.push({ status: "assigned", at: now, byUserId: seed.adminId });
      const jobId = await ctx.db.insert("worthJobs", {
        orgId: seed.orgId,
        reference: ref.reference,
        clientContactId: clientId,
        partyType: j.party,
        purpose: j.purpose,
        propertyId: property._id,
        propertyClass: j.cls,
        clientName: j.client,
        propertyAddress: property.title,
        suburb: property.location,
        fee: j.fee,
        currency: "USD",
        receivedDate: addDays(d, j.received),
        dueDate: addDays(d, j.due),
        status: j.assigned ? "assigned" : "new",
        statusLog,
        assignedValuerId: j.assigned ? seed.adminId : undefined,
        values: {},
        methods: [],
        narrative: {},
        reportForm: "standard",
        version: 1,
        createdByUserId: seed.adminId,
        createdAt: now,
        updatedAt: now,
      });
      await addSystemNote(ctx, { _id: jobId, orgId: seed.orgId }, `Instruction logged as ${ref.reference}`, seed.adminId);
    }
    await ctx.db.patch(settings._id, { seqYear: seq.seqYear, nextSeq: seq.nextSeq, updatedAt: now });
    return `Worth: ${jobs.length} valuation jobs`;
  },
});

// ── SyncDev ──────────────────────────────────────────────────────────

export const seedDev = internalMutation({
  args: seedArgs,
  handler: async (ctx, seed): Promise<string> => {
    await loadSeed(ctx, seed);
    const existing = await ctx.db.query("finDevelopments").withIndex("by_org", (q) => q.eq("orgId", seed.orgId)).first();
    if (existing) {
      // Phone builds up to 1.0.0 (6) cannot show stands sold or held by
      // another agency or withheld, so the demo keeps to its own statuses.
      const stands = await ctx.db.query("devStands").withIndex("by_development", (q) => q.eq("developmentId", existing._id)).collect();
      const others = stands.filter((s) => s.status !== "available" && s.status !== "reserved" && s.status !== "sold");
      for (const s of others) await ctx.db.patch(s._id, { status: "available", external: undefined, updatedAt: Date.now() });
      return others.length ? `Dev: already has data; ${others.length} stands set back to available` : "Dev: already has data";
    }
    const now = Date.now();
    const d = today();
    const devId = await ctx.db.insert("finDevelopments", {
      orgId: seed.orgId,
      name: "Madokero Gardens (demo)",
      location: "Madokero, Harare West",
      developerName: "Westgate Land Developers (demo)",
      developerPhone: "+263 77 000 0601",
      moneyHeldBy: "developer",
      commissionPct: 5,
      commissionTiming: "each_payment",
      currency: "USD",
      isActive: true,
      servicing: "Roads, water and sewer in place",
      titleStatus: "Title deeds available",
      availabilityConfirmedAt: now,
      availabilityConfirmedByUserId: seed.adminId,
      createdAt: now,
      updatedAt: now,
    });
    const [rudo] = await demoAgents(ctx, seed.orgId);
    let n = 0;
    for (let i = 1; i <= 12; i++) {
      const sizeSqm = 500 + ((i * 37) % 5) * 50;
      const base = { orgId: seed.orgId, developmentId: devId, number: String(100 + i), sizeSqm, price: sizeSqm * 55, createdAt: now, updatedAt: now };
      // Only our own statuses: phone builds up to 1.0.0 (6) cannot show stands
      // sold or held by another agency or withheld by the developer.
      if (i === 3 || i === 8 || i === 11) {
        const name = i === 3 ? "Kudakwashe Marufu" : i === 8 ? "Tariro Gwasira" : "Munyaradzi Chuma";
        await ctx.db.insert("devStands", { ...base, status: "reserved", reservedFor: { name, phone: `+263 77 000 07${10 + i}`, until: addDays(d, 7), byUserId: rudo, agentUserId: rudo } });
      } else {
        await ctx.db.insert("devStands", { ...base, status: "available" });
      }
      n++;
    }
    return `Dev: 1 development, ${n} stands`;
  },
});
