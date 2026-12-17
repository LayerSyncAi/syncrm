import { describe, it, expect } from "vitest";
import { buildStatement } from "../../convex/stay/ledger";
import { periodTitle, presetPeriod, sliceStatement } from "../lib/stay/period";
import { tenantStatementExport } from "../lib/stay/tenant-statement-xlsx";

// A lease from October: rent 500 due on the 1st, a short payment in November,
// a payment reversed in December and a deposit applied at the end.
const { lines, balance } = buildStatement(
  [
    { id: "c1", date: "2026-10-01", description: "Rent Oct 2026", amount: 500, status: "paid", createdAt: 1 },
    { id: "c2", date: "2026-11-01", description: "Rent Nov 2026", amount: 500, status: "part_paid", createdAt: 2 },
    { id: "c3", date: "2026-12-01", description: "Rent Dec 2026", amount: 500, status: "due", createdAt: 3 },
    { id: "c4", date: "2027-01-01", description: "Rent Jan 2027", amount: 500, status: "due", createdAt: 4 },
  ],
  [
    { id: "p1", date: "2026-10-03", receiptNumber: "R1", amount: 500, method: "cash", createdAt: 5 },
    { id: "p2", date: "2026-11-05", receiptNumber: "R2", amount: 300, method: "cash", createdAt: 6 },
    { id: "p3", date: "2026-12-02", receiptNumber: "R3", amount: 200, method: "cash", createdAt: 7, reversedOn: "2026-12-09" },
  ],
  [{ date: "2026-12-20", amount: 100, at: 8 }]
);

describe("presetPeriod", () => {
  const today = "2026-12-17";
  it("covers the expected dates for each preset", () => {
    expect(presetPeriod("all", today)).toEqual({ preset: "all", from: "", to: "" });
    expect(presetPeriod("this_month", today)).toEqual({ preset: "this_month", from: "2026-12-01", to: today });
    expect(presetPeriod("last_month", today)).toEqual({ preset: "last_month", from: "2026-11-01", to: "2026-11-30" });
    expect(presetPeriod("last_3_months", today)).toEqual({ preset: "last_3_months", from: "2026-10-01", to: today });
    expect(presetPeriod("this_year", today)).toEqual({ preset: "this_year", from: "2026-01-01", to: today });
  });
  it("crosses the year for last month in January", () => {
    expect(presetPeriod("last_month", "2027-01-10")).toMatchObject({ from: "2026-12-01", to: "2026-12-31" });
  });
  it("keeps chosen dates in order and fills blanks", () => {
    expect(presetPeriod("custom", today, { from: "2026-12-10", to: "2026-11-01" })).toMatchObject({ from: "2026-11-01", to: "2026-12-10" });
    expect(presetPeriod("custom", today, { from: "", to: "" })).toMatchObject({ from: "2026-12-01", to: today });
  });
  it("titles periods", () => {
    expect(periodTitle(presetPeriod("all", today))).toBe("Whole lease");
    expect(periodTitle(presetPeriod("last_month", today))).toBe("1 Nov 2026 to 30 Nov 2026");
  });
});

describe("sliceStatement", () => {
  it("brought forward plus the period's lines equals the closing balance", () => {
    for (const p of [
      { from: "2026-11-01", to: "2026-11-30" },
      { from: "2026-12-01", to: "2026-12-17" },
      { from: "2026-10-02", to: "2026-12-09" },
    ]) {
      const s = sliceStatement(lines, p);
      expect(Math.round((s.broughtForward + s.charged - s.paid) * 100) / 100).toBe(s.closing);
      expect(s.lines.every((l) => l.date >= p.from && l.date <= p.to)).toBe(true);
    }
  });
  it("matches the running balance at the period edges", () => {
    const nov = sliceStatement(lines, { from: "2026-11-01", to: "2026-11-30" });
    expect(nov.broughtForward).toBe(0);
    expect(nov.charged).toBe(500);
    expect(nov.paid).toBe(300);
    expect(nov.closing).toBe(200);
    const dec = sliceStatement(lines, { from: "2026-12-01", to: "2026-12-31" });
    expect(dec.broughtForward).toBe(200);
    // Dec rent 500 + reversal 200 charged; payment 200 + deposit 100 paid.
    expect(dec.charged).toBe(700);
    expect(dec.paid).toBe(300);
    expect(dec.closing).toBe(600);
  });
  it("an open period is the whole lease", () => {
    const all = sliceStatement(lines, { from: "", to: "" });
    expect(all.lines).toEqual(lines);
    expect(all.broughtForward).toBe(0);
    expect(all.closing).toBe(balance);
  });
  it("a quiet period carries the balance through", () => {
    const s = sliceStatement(lines, { from: "2026-11-10", to: "2026-11-20" });
    expect(s.lines).toEqual([]);
    expect(s.broughtForward).toBe(200);
    expect(s.closing).toBe(200);
  });
  it("a period before the lease starts is empty", () => {
    const s = sliceStatement(lines, { from: "2026-01-01", to: "2026-09-30" });
    expect(s).toMatchObject({ broughtForward: 0, charged: 0, paid: 0, closing: 0, lines: [] });
  });
});

describe("tenantStatementExport", () => {
  const base = {
    agency: { name: "Oasis Demo" },
    tenant: { name: "Jane Doe", phone: "", email: "", idNumber: "" },
    asOf: "2026-12-17",
  };
  const account = { label: "Unit 1, Apartment Borrowdale", status: "active", startDate: "2026-10-01", endDate: "2027-09-30", currency: "USD" as const, balance };

  it("adds brought forward and totals rows for a period", () => {
    const s = sliceStatement(lines, { from: "2026-12-01", to: "2026-12-31" });
    const p = tenantStatementExport({
      ...base,
      period: { title: "1 Dec 2026 to 31 Dec 2026", from: "2026-12-01", to: "2026-12-31" },
      accounts: [{ ...account, lines: s.lines, period: { broughtForward: s.broughtForward, charged: s.charged, paid: s.paid, closing: s.closing } }],
    });
    const rows = p.tables[0].rows;
    expect(rows[0]).toMatchObject({ details: "Balance brought forward", balance: 200 });
    expect(rows[rows.length - 1]).toMatchObject({ details: "Totals for the period", charged: 700, paid: 300, balance: 600 });
    expect(rows).toHaveLength(s.lines.length + 2);
    expect(p.filename).toMatch(/Statement_Jane_Doe_2026-12-01_to_2026-12-31$/);
    expect(p.summary).toContainEqual({ label: "Unit 1, Apartment Borrowdale (USD)", value: "Balance due USD 600" });
  });

  it("keeps the whole lease unchanged without a period", () => {
    const p = tenantStatementExport({ ...base, accounts: [{ ...account, lines }] });
    expect(p.tables[0].rows).toHaveLength(lines.length);
    expect(p.subtitle).toBeUndefined();
  });
});
