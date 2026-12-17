/**
 * Sync Dev flows, end to end through the real Convex functions (run against
 * the in-memory stand-in in helpers/fakeConvex): an agent selling on a saved
 * plan, agent commission, the SynCRM deal following reserve / sell / cancel,
 * freed-stand alerts, a new buyer becoming a lead, and the stand list upload.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { FakeConvex, type AnyRow } from "./helpers/fakeConvex";
import * as inventory from "../../convex/dev/inventory";
import * as sales from "../../convex/dev/sales";
import * as plans from "../../convex/dev/plans";
import * as crm from "../../convex/dev/crm";
import * as imports from "../../convex/dev/imports";
import * as money from "../../convex/finance/money";
import { checkStandRows, standRowsFromSheet } from "../../convex/dev/lib";
import * as XLSX from "xlsx";

type Id = string;
type Row = AnyRow;

let t: FakeConvex;
let org: Id;
let director: Id;
let agentA: Id;
let agentB: Id;
let stages: Record<string, Id>;
let dev: Id;
let plan: Id;

const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Harare" });
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

async function setup(modules: string[] = ["crm", "dev"]) {
  t = new FakeConvex();
  const db = t.db;
  const now = Date.now();
  org = await db.insert("organizations", { name: "Test Agency", slug: "test", enabledModules: modules, createdAt: now, updatedAt: now });
  const user = (name: string, role: "admin" | "agent") =>
    db.insert("users", { name, email: `${name.toLowerCase()}@test.co`, role, isActive: true, orgId: org, createdAt: now, updatedAt: now });
  director = await user("Dana", "admin");
  agentA = await user("Ann", "agent");
  agentB = await user("Ben", "agent");
  stages = {};
  for (const [i, [name, terminal, outcome]] of ([
    ["New", false, null],
    ["Viewing", false, null],
    ["Won", true, "won"],
    ["Lost", true, "lost"],
  ] as const).entries()) {
    stages[name] = await db.insert("pipelineStages", { name, order: i + 1, isTerminal: terminal, terminalOutcome: outcome, orgId: org, createdAt: now, updatedAt: now });
  }
  await db.insert("commissionConfigs", {
    name: "Company stock",
    scenario: "company_property",
    propertyAgentPercent: 0,
    leadAgentPercent: 60,
    companyPercent: 40,
    isDefault: true,
    orgId: org,
    createdByUserId: director,
    createdAt: now,
    updatedAt: now,
  });

  t.as(director);
  dev = await t.mutation(sales.createDevelopment, {
    name: "Hillside",
    location: "Borrowdale",
    moneyHeldBy: "developer",
    commissionPct: 5,
    commissionTiming: "each_payment",
    currency: "USD",
  });
  await t.mutation(inventory.add, { developmentId: dev, numbers: "1-6", price: 20_000, sizeSqm: 500 });
  plan = await t.mutation(plans.create, {
    developmentIds: [dev],
    terms: {
      name: "12 months, 10% up",
      priceAdjustPct: 10,
      depositPct: 25,
      months: 12,
      interestMethod: "none",
      fees: [{ label: "Agreement fee", amount: 100 }],
      milestones: [],
    },
  });
}

async function stand(number: string): Promise<Row> {
  return t.db.all("devStands").find((s) => s.number === number)!;
}
const one = async (table: string, pred: (r: Row) => boolean = () => true) => t.db.all(table).find(pred)!;
const alerts = (userId: Id, kind?: string) => t.db.all("notifications").filter((n) => n.userId === userId && (!kind || n.kind === kind));

describe("Agent sells on a saved plan", () => {
  beforeEach(() => setup());

  it("sells at the plan's price and builds the schedule from it", async () => {
    const s = await stand("1");
    t.as(agentA);
    const saleId = await t.mutation<Id>(inventory.sell, {
      standId: s._id,
      buyerName: "Tendai Moyo",
      buyerPhone: "0772 123 456",
      planId: plan,
      planOptions: { start: today(), firstDue: addDays(today(), 30) },
    });
    const sale = (await t.db.get(saleId))!;
    // 20,000 list price, 10% up on terms.
    expect(sale.price).toBe(22_000);
    expect(sale.agentUserId).toBe(agentA);
    const plansRows = sale.schedule.filter((r: Row) => (r.kind ?? "plan") === "plan");
    const fees = sale.schedule.filter((r: Row) => r.kind === "fee");
    expect(plansRows.reduce((a: number, r: Row) => a + r.amount, 0)).toBeCloseTo(22_000, 2);
    expect(fees.map((r: Row) => r.amount)).toEqual([100]);
    expect(plansRows[0].amount).toBe(5_500); // 25% deposit
    expect((await stand("1")).status).toBe("sold");
  });

  it("refuses other terms, another price or no plan from an agent", async () => {
    const s = await stand("1");
    t.as(agentA);
    const base = { standId: s._id, buyerName: "X", planOptions: { start: today(), firstDue: addDays(today(), 30) } };
    await expect(t.mutation(inventory.sell, { ...base, planId: plan, price: 15_000 })).rejects.toThrow(/saved payment plan/);
    await expect(t.mutation(inventory.sell, { ...base, plan: { deposit: 1, depositDue: today(), count: 1, firstDue: today() } })).rejects.toThrow(/saved payment plan/);
    await expect(t.mutation(inventory.sell, { ...base, planId: plan, schedule: [{ dueDate: today(), amount: 1, label: "x" }] })).rejects.toThrow(/saved payment plan/);
    await expect(t.mutation(inventory.sell, { ...base, planId: plan, planOptions: { start: today(), firstDue: today(), months: 48 } })).rejects.toThrow(/12 months/);
    await expect(t.mutation(inventory.sell, { ...base, planId: plan, planOptions: { start: addDays(today(), 90), firstDue: addDays(today(), 120) } })).rejects.toThrow(/within a month/);
    expect((await stand("1")).status).toBe("available");
    expect(t.db.all("finStands")).toHaveLength(0);
  });

  it("does not let an agent sell another agent's reserved stand", async () => {
    const s = await stand("2");
    t.as(agentB);
    await t.mutation(inventory.reserve, { standId: s._id, name: "Rudo" });
    t.as(agentA);
    await expect(
      t.mutation(inventory.sell, { standId: s._id, buyerName: "Someone", planId: plan, planOptions: { start: today(), firstDue: today() } })
    ).rejects.toThrow(/another agent's buyer/);
  });

  it("a manager can still sell on other terms", async () => {
    const s = await stand("3");
    t.as(director);
    const saleId = await t.mutation<Id>(inventory.sell, {
      standId: s._id,
      buyerName: "Cash Buyer",
      price: 18_000,
      plan: { deposit: 18_000, depositDue: today(), count: 0, firstDue: today() },
      agentUserId: agentB,
    });
    const sale = (await t.db.get(saleId))!;
    expect(sale.price).toBe(18_000);
    expect(sale.agentUserId).toBe(agentB);
  });
});

describe("Agent commission", () => {
  beforeEach(() => setup());

  it("is on the stand price only, not fees, by the SynCRM split", async () => {
    const s = await stand("1");
    t.as(agentA);
    const saleId = await t.mutation<Id>(inventory.sell, {
      standId: s._id,
      buyerName: "Tendai Moyo",
      planId: plan,
      planOptions: { start: today(), firstDue: addDays(today(), 30) },
    });
    t.as(director);
    // The deposit (5,500) and the 100 fee are both due today. 5,600 pays both.
    const sale = (await t.db.get(saleId))!;
    const dueToday = sale.schedule.filter((r: Row) => r.dueDate === today()).reduce((a: number, r: Row) => a + r.amount, 0);
    expect(dueToday).toBe(5_600);
    await t.mutation(sales.receivePayment, { standId: saleId, date: today(), amount: 5_600, method: "cash", emailStatement: false });
    const rows = t.db.all("devAgentCommissions");
    expect(rows).toHaveLength(1);
    // Fee earns nothing: base 5,500, agency 5% = 275, agent 60% = 165.
    expect(rows[0].base).toBe(5_500);
    expect(rows[0].agencyCommission).toBe(275);
    expect(rows[0].agentPct).toBe(60);
    expect(rows[0].amount).toBe(165);
    expect(rows[0].agentUserId).toBe(agentA);
    expect(rows[0].status).toBe("pending");

    // The agent sees only their own.
    t.as(agentB);
    const theirs = await t.query<{ rows: Row[] }>(crm.listAgentCommissions, {});
    expect(theirs.rows).toHaveLength(0);
    t.as(agentA);
    const mine = await t.query<{ rows: Row[] }>(crm.listAgentCommissions, {});
    expect(mine.rows.map((r) => r.amount)).toEqual([165]);
  });

  it("on a plan that pays commission on interest, fees still earn nothing", async () => {
    t.as(director);
    const interestPlan = await t.mutation<Id>(plans.create, {
      developmentIds: [dev],
      terms: {
        name: "24 months with interest",
        depositPct: 20,
        months: 24,
        interestMethod: "flat",
        interestPctPerYear: 10,
        fees: [{ label: "Agreement fee", amount: 100 }],
        milestones: [],
        commissionOnInterest: true,
      },
    });
    const saleId = await t.mutation<Id>(inventory.sell, {
      standId: (await stand("4"))._id,
      buyerName: "Tendai Moyo",
      agentUserId: agentA,
      planId: interestPlan,
      planOptions: { start: today(), firstDue: addDays(today(), 30) },
    });
    // Deposit 4,000 and the 100 fee, both due today.
    await t.mutation(sales.receivePayment, { standId: saleId, date: today(), amount: 4_100, method: "cash", emailStatement: false });
    const [row] = t.db.all("devAgentCommissions");
    expect(row.base).toBe(4_000);
  });

  it("goes back when the payment is reversed or the sale is cancelled", async () => {
    t.as(director);
    const s = await stand("1");
    const saleId = await t.mutation<Id>(inventory.sell, {
      standId: s._id,
      buyerName: "Tendai Moyo",
      agentUserId: agentA,
      planId: plan,
      planOptions: { start: today(), firstDue: addDays(today(), 30) },
    });
    const r1 = await t.mutation<{ number: string }>(sales.receivePayment, { standId: saleId, date: today(), amount: 5_600, method: "cash", emailStatement: false });
    await t.mutation(sales.receivePayment, { standId: saleId, date: today(), amount: 1_000, method: "cash", emailStatement: false });
    const pay1 = await one("devPayments", (p) => p.number === r1.number);
    await t.mutation(sales.reverseDevPayment, { paymentId: pay1._id, reason: "Bounced" });
    let rows = t.db.all("devAgentCommissions");
    expect(rows.find((r) => r.reference === r1.number)!.status).toBe("reversed");
    expect(rows.filter((r) => r.status === "pending")).toHaveLength(1);

    await t.mutation(sales.cancelStand, { standId: saleId, reason: "Buyer pulled out" });
    rows = t.db.all("devAgentCommissions");
    expect(rows.every((r) => r.status === "reversed")).toBe(true);
    expect((await stand("1")).status).toBe("available");
  });

  it("an agency paid when fully paid earns on the whole price once", async () => {
    t.as(director);
    await t.db.patch(dev, { commissionTiming: "fully_paid" });
    const s = await stand("2");
    const saleId = await t.mutation<Id>(inventory.sell, {
      standId: s._id,
      buyerName: "Cash Buyer",
      agentUserId: agentA,
      price: 20_000,
      plan: { deposit: 20_000, depositDue: today(), count: 0, firstDue: today() },
    });
    await t.mutation(sales.receivePayment, { standId: saleId, date: today(), amount: 10_000, method: "cash", emailStatement: false });
    expect(t.db.all("devAgentCommissions")).toHaveLength(0);
    await t.mutation(sales.receivePayment, { standId: saleId, date: today(), amount: 10_000, method: "cash", emailStatement: false });
    const rows = t.db.all("devAgentCommissions");
    expect(rows).toHaveLength(1);
    expect(rows[0].base).toBe(20_000);
    expect(rows[0].amount).toBe(600); // 5% of 20,000 = 1,000; agent 60%
  });
});

describe("The SynCRM deal follows the stand", () => {
  beforeEach(() => setup());

  it("a new buyer becomes a contact and a Stand lead, and reserving moves the deal", async () => {
    const s = await stand("1");
    t.as(agentA);
    await t.mutation(inventory.reserve, { standId: s._id, name: "Chipo Banda", phone: "0773 555 111", until: addDays(today(), 7) });
    const contact = await one("contacts", (c) => c.name === "Chipo Banda");
    expect(contact).toBeTruthy();
    const lead = await one("leads", (l) => l.contactId === contact._id);
    expect(lead.interestType).toBe("stand");
    expect(lead.ownerUserId).toBe(agentA);
    const reservedStage = await one("pipelineStages", (st) => st.name === "Stand reserved");
    expect(lead.stageId).toBe(reservedStage._id);
    expect(lead.devPreviousStageId).toBe(stages.New);
    expect((await stand("1")).reservedFor.leadId).toBe(lead._id);

    // Same person again: no second lead.
    await t.mutation(crm.addInterest, { standId: (await stand("4"))._id, name: "Chipo Banda", phone: "+263 773 555 111" });
    expect(t.db.all("leads")).toHaveLength(1);
    expect(t.db.all("contacts")).toHaveLength(1);
  });

  it("releasing puts the deal back; selling marks it Won; cancelling moves it back", async () => {
    const s = await stand("1");
    t.as(agentA);
    await t.mutation(inventory.reserve, { standId: s._id, name: "Chipo Banda", phone: "0773 555 111" });
    let lead = await one("leads");
    await t.mutation(inventory.release, { standId: s._id });
    lead = (await t.db.get(lead._id))!;
    expect(lead.stageId).toBe(stages.New);

    await t.mutation(inventory.reserve, { standId: s._id, name: "Chipo Banda", phone: "0773 555 111" });
    const saleId = await t.mutation<Id>(inventory.sell, {
      standId: s._id,
      buyerName: "Chipo Banda",
      buyerPhone: "0773 555 111",
      planId: plan,
      planOptions: { start: today(), firstDue: addDays(today(), 30) },
    });
    lead = (await t.db.get(lead._id))!;
    expect(lead.stageId).toBe(stages.Won);
    expect(lead.closedAt).toBeTruthy();
    expect(lead.devSaleId).toBe(saleId);
    expect(t.db.all("leads")).toHaveLength(1);
    // Stand leads earn through SyncDev, not the property commission records.
    expect(t.db.all("dealCommissions")).toHaveLength(0);

    t.as(director);
    await t.mutation(sales.cancelStand, { standId: saleId, reason: "Fell through" });
    lead = (await t.db.get(lead._id))!;
    expect(lead.closedAt).toBeFalsy();
    expect(lead.stageId).not.toBe(stages.Won);
    expect([stages.New, (await one("pipelineStages", (st) => st.name === "Stand reserved"))._id]).toContain(lead.stageId);
  });

  it("a lapsed reservation in the nightly run frees the stand and moves the deal back", async () => {
    const s = await stand("1");
    t.as(agentA);
    await t.mutation(inventory.reserve, { standId: s._id, name: "Chipo Banda", phone: "0773 555 111", until: today() });
    // Interested buyer of another agent's on the same stand.
    t.as(agentB);
    await t.mutation(crm.addInterest, { standId: s._id, name: "Farai", phone: "0712 000 111" });
    // Make the hold run out yesterday.
    const held = await stand("1");
    await t.db.patch(held._id, { reservedFor: { ...held.reservedFor, until: addDays(today(), -1) } });
    await t.mutation(sales.runForOrg, { orgId: org });
    expect((await stand("1")).status).toBe("available");
    const lead = await one("leads", (l) => l.fullName === "Chipo Banda");
    expect(lead.stageId).toBe(stages.New);
    expect(alerts(agentB, "dev_stand_free")).toHaveLength(1);
  });
});

describe("Freed-stand alerts", () => {
  beforeEach(() => setup());

  it("tells interested agents and agents whose leads fit, once each", async () => {
    t.as(director);
    const ids = [(await stand("1"))._id, (await stand("2"))._id, (await stand("3"))._id];
    await t.mutation(inventory.setStatus, { developmentId: dev, standIds: ids, status: "held_other", agency: "Other Realty" });
    // Ann's buyer is interested in two of them.
    t.as(agentA);
    await t.mutation(crm.addInterest, { standId: ids[0], name: "Kuda", phone: "0771 111 222" });
    await t.mutation(crm.addInterest, { standId: ids[1], name: "Kuda", phone: "0771 111 222" });
    // Ben has a Stand lead looking in Hillside within budget.
    const now = Date.now();
    const c = await t.db.insert("contacts", { name: "Nyasha", orgId: org, isBuyerTenant: true, createdAt: now, updatedAt: now });
    await t.db.insert("leads", {
      contactId: c,
      fullName: "Nyasha",
      source: "walk_in",
      interestType: "stand",
      preferredAreas: [],
      notes: "",
      stageId: stages.Viewing,
      ownerUserId: agentB,
      standPrefs: { developmentId: dev },
      budgetMax: 25_000,
      budgetCurrency: "USD",
      orgId: org,
      createdAt: now,
      updatedAt: now,
    });
    t.as(director);
    await t.mutation(inventory.setStatus, { developmentId: dev, standIds: ids, status: "available" });
    const ann = alerts(agentA, "dev_stand_free");
    const ben = alerts(agentB, "dev_stand_free");
    expect(ann).toHaveLength(1);
    expect(ben).toHaveLength(1);
    // Kuda's new lead is for Hillside with no budget, so all three suit them.
    expect(ann[0].title).toMatch(/3 stands/);
    expect(ben[0].title).toMatch(/3 stands/);
    expect(alerts(director, "dev_stand_free")).toHaveLength(0);
  });

  it("tells interested agents when another agency sells it", async () => {
    t.as(agentA);
    const s = await stand("5");
    await t.mutation(crm.addInterest, { standId: s._id, name: "Kuda", phone: "0771 111 222" });
    await t.mutation(inventory.setStatus, { developmentId: dev, standIds: [s._id], status: "sold_other", agency: "Other Realty" });
    expect(alerts(agentA, "dev_stand_gone")).toHaveLength(1);
  });
});

describe("Agents' privacy", () => {
  beforeEach(() => setup());

  it("hides another agent's buyer and interested people", async () => {
    const s = await stand("1");
    t.as(agentA);
    await t.mutation(inventory.reserve, { standId: s._id, name: "Chipo Banda", phone: "0773 555 111" });
    await t.mutation(crm.addInterest, { standId: (await stand("2"))._id, name: "Kuda", phone: "0771 111 222" });
    t.as(agentB);
    const list = await t.query<Row>(inventory.list, { developmentId: dev });
    const text = JSON.stringify(list);
    expect(text).not.toContain("Chipo");
    expect(text).not.toContain("555 111");
    const interests = await t.query<Row[]>(crm.listInterests, { developmentId: dev }).catch(() => [] as Row[]);
    const iText = JSON.stringify(interests);
    expect(iText).not.toContain("Kuda");
    expect(iText).not.toContain("111 222");
    // A contact from another agency cannot be used.
    const otherOrg = await t.db.insert("organizations", { name: "Other", slug: "o", createdAt: 0, updatedAt: 0 });
    const foreign = await t.db.insert("contacts", { name: "Foreign", orgId: otherOrg, createdAt: 0, updatedAt: 0 });
    await expect(t.mutation(inventory.reserve, { standId: (await stand("3"))._id, name: "Foreign", contactId: foreign })).rejects.toThrow(/Contact not found/);
  });
});

describe("Stand list upload", () => {
  beforeEach(() => setup());

  it("checks rows, adds them, and undo removes only stands never sold", async () => {
    t.as(director);
    await expect(
      t.mutation(imports.importStands, { developmentId: dev, fileName: "list.xlsx", source: "upload", rows: [{ number: "1", price: 100 }] })
    ).rejects.toThrow(/Stand 1/);
    const { importId } = await t.mutation<{ importId: Id }>(imports.importStands, {
      developmentId: dev,
      fileName: "list.xlsx",
      source: "upload",
      rows: [
        { number: "10", price: 15_000, sizeSqm: 400 },
        { number: "11", price: 16_000, sizeSqm: 420 },
      ],
    });
    expect(t.db.all("devStands")).toHaveLength(8);
    // Reserved since: undo waits until it is released.
    t.as(agentA);
    await t.mutation(inventory.reserve, { standId: (await stand("11"))._id, name: "Kuda" });
    t.as(director);
    await expect(t.mutation(imports.undoImport, { importId })).rejects.toThrow(/Stand 11 has been reserved/);
    await t.mutation(inventory.release, { standId: (await stand("11"))._id });
    const res = await t.mutation<{ removed: number }>(imports.undoImport, { importId });
    expect(res.removed).toBe(2);
    expect(t.db.all("devStands").map((s) => s.number).sort()).toEqual(["1", "2", "3", "4", "5", "6"]);
  });

  it("an upload with a stand that was ever sold cannot be undone", async () => {
    t.as(director);
    const { importId } = await t.mutation<{ importId: Id }>(imports.importStands, {
      developmentId: dev,
      fileName: "list.xlsx",
      source: "upload",
      rows: [{ number: "10", price: 15_000 }],
    });
    const saleId = await t.mutation<Id>(inventory.sell, {
      standId: (await stand("10"))._id,
      buyerName: "Buyer",
      price: 15_000,
      plan: { deposit: 15_000, depositDue: today(), count: 0, firstDue: today() },
    });
    await t.mutation(sales.cancelStand, { standId: saleId, reason: "No" });
    await expect(t.mutation(imports.undoImport, { importId })).rejects.toThrow(/has been sold/);
    expect(t.db.all("devStands").map((s) => s.number)).toContain("10");
  });

  it("reads an Excel file and a CSV the way the upload screen does", async () => {
    t.as(director);
    // As src/lib/worth/export.ts readFirstSheet (its "@/" imports do not resolve in tests).
    const readFirstSheet = async (file: File) => {
      const wb = XLSX.read(await file.arrayBuffer(), { type: "array", cellDates: true });
      return XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: true, defval: "" });
    };
    const toObjects = (cells: unknown[][]) => {
      const [head, ...body] = cells;
      const headers = (head ?? []).map((h) => String(h ?? "").trim());
      return body.map((r) => Object.fromEntries(headers.map((h, i) => [h, (r as unknown[])[i]])));
    };
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.aoa_to_sheet([
        ["Stand", "Size (m²)", "Price", "Notes"],
        ["20", 450, 18000, "Corner"],
        ["21", "500", "$20,500", ""],
        ["", "", "", ""],
      ]),
      "Stands"
    );
    const xlsx = new File([XLSX.write(wb, { type: "array", bookType: "xlsx" })], "stands.xlsx");
    const fromXlsx = standRowsFromSheet(toObjects(await readFirstSheet(xlsx)), [], []);
    expect(fromXlsx).toEqual([
      expect.objectContaining({ number: "20", sizeSqm: 450, price: 18000, notes: "Corner" }),
      expect.objectContaining({ number: "21", sizeSqm: 500, price: 20500 }),
    ]);

    const csv = new File(["Stand No,Size,Price\n22,400,15000\n1,300,9000\n22,400,15000\n"], "stands.csv", { type: "text/csv" });
    const fromCsv = standRowsFromSheet(toObjects(await readFirstSheet(csv)), [], []);
    const checked = checkStandRows(fromCsv, { existing: t.db.all("devStands").map((x) => x.number), standTypes: [], phases: [] });
    // 22 is in the file twice (both copies are flagged so the person picks one), and stand 1 is already there.
    expect(checked.map((c) => c.errors[0])).toEqual(["Number appears twice", "Already in this development", "Number appears twice"]);

    const { importId } = await t.mutation<{ importId: Id }>(imports.importStands, {
      developmentId: dev,
      fileName: "stands.xlsx",
      source: "upload",
      rows: fromXlsx.map(({ number, sizeSqm, price, notes }) => ({ number, sizeSqm, price, notes })),
    });
    expect((await stand("21")).price).toBe(20500);
    expect((await stand("21")).importId).toBe(importId);
  });

  it("agents cannot upload", async () => {
    t.as(agentA);
    await expect(
      t.mutation(imports.importStands, { developmentId: dev, fileName: "x", source: "upload", rows: [{ number: "20", price: 1 }] })
    ).rejects.toThrow();
  });

  it("attaches only a freshly uploaded plan file", async () => {
    t.as(director);
    const fresh = await t.storeFile();
    await t.mutation(imports.attachPlanFile, { developmentId: dev, storageId: fresh, fileName: "Layout.pdf" });
    const old = await t.storeFile();
    await t.db.patch(old, { _creationTime: Date.now() - 60 * 60_000 });
    await expect(t.mutation(imports.attachPlanFile, { developmentId: dev, storageId: old, fileName: "Old.pdf" })).rejects.toThrow(/Upload the plan again/);
    expect(((await t.db.get(dev))!.planFiles ?? []).length).toBe(1);
  });
});

describe("Agent commission and SyncFinance", () => {
  async function soldAndPaid() {
    t.as(director);
    const saleId = await t.mutation<Id>(inventory.sell, {
      standId: (await stand("1"))._id,
      buyerName: "Tendai Moyo",
      agentUserId: agentA,
      planId: plan,
      planOptions: { start: today(), firstDue: addDays(today(), 30) },
    });
    const r1 = await t.mutation<{ number: string; txId?: Id }>(sales.receivePayment, { standId: saleId, date: today(), amount: 5_600, method: "cash", emailStatement: false });
    return { saleId, r1 };
  }

  it("without SyncFinance, a reversed receipt takes paid commission back from the next payout", async () => {
    await setup();
    const { saleId, r1 } = await soldAndPaid();
    const [row] = t.db.all("devAgentCommissions");
    await t.mutation(crm.markAgentCommissionsPaid, { ids: [row._id] });
    expect(t.db.all("finTransactions")).toHaveLength(0);

    const pay1 = await one("devPayments", (p) => p.number === r1.number);
    await t.mutation(sales.reverseDevPayment, { paymentId: pay1._id, reason: "Bounced" });
    let rows = t.db.all("devAgentCommissions");
    const back = rows.find((r) => r.takesBackId === row._id)!;
    expect(back.amount).toBe(-165);
    expect(back.status).toBe("pending");
    expect(rows.find((r) => r._id === row._id)!.status).toBe("paid");
    // Reversing again does not take it back twice.
    await t.db.patch(pay1._id, { reversedAt: undefined });
    await t.mutation(sales.reverseDevPayment, { paymentId: pay1._id, reason: "Again" });
    expect(t.db.all("devAgentCommissions").filter((r) => r.takesBackId)).toHaveLength(1);

    // A take-back on its own cannot be paid out.
    await expect(t.mutation(crm.markAgentCommissionsPaid, { ids: [back._id] })).rejects.toThrow(/taken back/);
    // The next commission pays net of it.
    await t.mutation(sales.receivePayment, { standId: saleId, date: today(), amount: 6_000, method: "cash", emailStatement: false });
    rows = t.db.all("devAgentCommissions").filter((r) => r.status === "pending");
    expect(rows).toHaveLength(2);
    const res = await t.mutation<{ paid: number }>(crm.markAgentCommissionsPaid, { ids: rows.map((r) => r._id) });
    expect(res.paid).toBe(2);

    // Cancelling the sale leaves paid commission and take-backs alone.
    await t.mutation(sales.cancelStand, { standId: saleId, reason: "Pulled out" });
    expect(t.db.all("devAgentCommissions").filter((r) => r.status === "reversed")).toHaveLength(0);
  });

  it("with SyncFinance, paying records one Finance payment per agent, and reversing it owes the commission again", async () => {
    await setup(["crm", "dev", "finance"]);
    await soldAndPaid();
    t.as(director);
    await t.mutation(sales.receivePayment, { standId: t.db.all("finStands")[0]._id, date: today(), amount: 1_000, method: "cash", emailStatement: false });
    const rows = t.db.all("devAgentCommissions");
    expect(rows).toHaveLength(2);
    const total = rows.reduce((a, r) => a + r.amount, 0);

    const res = await t.mutation<{ paid: number; payments: string[] }>(crm.markAgentCommissionsPaid, { ids: rows.map((r) => r._id), method: "bank_transfer", reference: "EFT 42" });
    expect(res.payments).toHaveLength(1);
    const payout = t.db.all("finTransactions").find((x) => x.kind === "payment")!;
    expect(payout.agentUserId).toBe(agentA);
    expect(payout.reference).toBe("EFT 42");
    const lines = t.db.all("finLines").filter((l) => l.txId === payout._id);
    expect(lines.find((l) => l.accountId)!.amount).toBeCloseTo(-total, 2);
    expect(lines.find((l) => l.ledger === "agency")!.amount).toBeCloseTo(-total, 2);
    expect(t.db.all("devAgentCommissions").every((r) => r.status === "paid" && r.payoutTxId === payout._id)).toBe(true);

    // The payment reversed in Finance: the commission is owed again.
    await t.mutation(money.reverse, { txId: payout._id, reason: "Paid the wrong agent" });
    expect(t.db.all("devAgentCommissions").every((r) => r.status === "pending" && !r.payoutTxId)).toBe(true);
  });

  it("with SyncFinance, a receipt reversed in Finance takes back commission already paid", async () => {
    await setup(["crm", "dev", "finance"]);
    const { r1 } = await soldAndPaid();
    const [row] = t.db.all("devAgentCommissions");
    await t.mutation(crm.markAgentCommissionsPaid, { ids: [row._id] });
    const receipt = t.db.all("finTransactions").find((x) => x.kind === "receipt" && x.number === r1.number)!;
    await t.mutation(money.reverse, { txId: receipt._id, reason: "Cheque bounced" });
    const back = t.db.all("devAgentCommissions").find((r) => r.takesBackId === row._id)!;
    expect(back.amount).toBe(-row.amount);
    expect(back.status).toBe("pending");
  });

  it("with SyncFinance, a sales manager cannot pay agents", async () => {
    await setup(["crm", "dev", "finance"]);
    await soldAndPaid();
    const manager = await t.db.insert("users", { name: "Sam", email: "sam@test.co", role: "agent", estateRoles: ["sales_manager"], isActive: true, orgId: org, createdAt: 1, updatedAt: 1 });
    t.as(manager);
    const [row] = t.db.all("devAgentCommissions");
    await expect(t.mutation(crm.markAgentCommissionsPaid, { ids: [row._id] })).rejects.toThrow(/director or accounts/);
  });
});

describe("Approval when an agent changes the plan's numbers (1.2)", () => {
  beforeEach(() => setup());

  const rows = () => [
    { dueDate: today(), amount: 2_000, label: "Deposit", kind: "plan" },
    { dueDate: addDays(today(), 30), amount: 10_000, label: "Instalment 1", kind: "plan" },
    { dueDate: addDays(today(), 60), amount: 10_000, label: "Instalment 2", kind: "plan" },
  ];

  it("holds the stand, tells the managers, and approving sells it as asked for the agent", async () => {
    const s = await stand("1");
    t.as(agentA);
    const requestId = await t.mutation<Id>(inventory.requestSaleApproval, { standId: s._id, buyerName: "Tendai Moyo", planId: plan, schedule: rows(), note: "Buyer gets a bonus in March" });
    const req = (await t.db.get(requestId))!;
    expect(req.status).toBe("pending");
    expect(req.changes.join(" ")).toMatch(/typed by hand/);
    expect(req.requestedPrice).toBe(22_000);
    expect(req.standardPrice).toBe(22_000);
    const held = await stand("1");
    expect(held.status).toBe("reserved");
    expect(held.reservedFor.agentUserId).toBe(agentA);
    expect(t.db.all("finStands")).toHaveLength(0);
    expect(alerts(director, "dev_sale_approval")).toHaveLength(1);
    expect(alerts(agentB, "dev_sale_approval")).toHaveLength(0);

    // The agent cannot approve their own, and cannot ask twice.
    await expect(t.mutation(inventory.approveSaleRequest, { requestId })).rejects.toThrow(/cannot change sales/);
    await expect(t.mutation(inventory.requestSaleApproval, { standId: s._id, buyerName: "Tendai Moyo", planId: plan, schedule: rows() })).rejects.toThrow(/already has a sale waiting/);

    // Agents see their own; managers see all.
    t.as(agentB);
    expect((await t.query<{ rows: Row[] }>(inventory.saleRequests, {})).rows).toHaveLength(0);
    t.as(director);
    expect((await t.query<{ rows: Row[] }>(inventory.saleRequests, {})).rows).toHaveLength(1);

    const saleId = await t.mutation<Id>(inventory.approveSaleRequest, { requestId });
    const sale = (await t.db.get(saleId))!;
    expect(sale.agentUserId).toBe(agentA);
    expect(sale.schedule.map((r: Row) => r.amount)).toEqual([2_000, 10_000, 10_000]);
    expect((await stand("1")).status).toBe("sold");
    expect((await t.db.get(requestId))!.status).toBe("approved");
    expect(alerts(agentA, "dev_sale_approved")).toHaveLength(1);
    await expect(t.mutation(inventory.approveSaleRequest, { requestId })).rejects.toThrow(/already been dealt with/);
  });

  it("declining keeps the hold, and the agent can still sell on the plan", async () => {
    const s = await stand("2");
    t.as(agentA);
    const requestId = await t.mutation<Id>(inventory.requestSaleApproval, { standId: s._id, buyerName: "Rudo", planId: plan, planOptions: { start: addDays(today(), 90), firstDue: addDays(today(), 120) } });
    expect((await t.db.get(requestId))!.changes.join(" ")).toMatch(/more than a month/);
    t.as(director);
    await t.mutation(inventory.declineSaleRequest, { requestId, note: "Deposit must be this month" });
    expect((await t.db.get(requestId))!.status).toBe("declined");
    expect((await stand("2")).status).toBe("reserved");
    expect(alerts(agentA, "dev_sale_declined")[0].body).toMatch(/Deposit must be this month/);
    t.as(agentA);
    await t.mutation(inventory.sell, { standId: s._id, buyerName: "Rudo", planId: plan, planOptions: { start: today(), firstDue: addDays(today(), 30) } });
    expect((await stand("2")).status).toBe("sold");
  });

  it("refuses a request for the plan's own terms, from a manager, or on another agent's hold", async () => {
    const s = await stand("3");
    t.as(agentA);
    await expect(
      t.mutation(inventory.requestSaleApproval, { standId: s._id, buyerName: "X", planId: plan, planOptions: { start: today(), firstDue: addDays(today(), 30) } })
    ).rejects.toThrow(/plan's own terms/);
    t.as(director);
    await expect(t.mutation(inventory.requestSaleApproval, { standId: s._id, buyerName: "X", planId: plan, schedule: rows() })).rejects.toThrow(/yourself/);
    t.as(agentB);
    await t.mutation(inventory.reserve, { standId: s._id, name: "Ben's buyer" });
    t.as(agentA);
    await expect(t.mutation(inventory.requestSaleApproval, { standId: s._id, buyerName: "X", planId: plan, schedule: rows() })).rejects.toThrow(/another agent's buyer/);
    expect(t.db.all("devSaleRequests")).toHaveLength(0);
  });

  it("a request falls away when the hold is released or the stand is sold another way", async () => {
    t.as(agentA);
    const r1 = await t.mutation<Id>(inventory.requestSaleApproval, { standId: (await stand("4"))._id, buyerName: "A", planId: plan, schedule: rows() });
    await t.mutation(inventory.release, { standId: (await stand("4"))._id });
    expect((await t.db.get(r1))!.status).toBe("closed");
    expect((await stand("4")).status).toBe("available");

    const r2 = await t.mutation<Id>(inventory.requestSaleApproval, { standId: (await stand("5"))._id, buyerName: "B", planId: plan, schedule: rows() });
    t.as(director);
    await t.mutation(inventory.sell, { standId: (await stand("5"))._id, buyerName: "B", planId: plan, planOptions: { start: today(), firstDue: addDays(today(), 30) } });
    expect((await t.db.get(r2))!.status).toBe("closed");
    await expect(t.mutation(inventory.approveSaleRequest, { requestId: r2 })).rejects.toThrow(/already been dealt with/);
  });
});
