import { describe, it, expect } from "vitest";
import { accountLabel, accountStatementDocument, transactionListDocument } from "../../convex/finance/documents";

const agency = { name: "Oasis Realty" };

describe("account names", () => {
  it("shows the currency once", () => {
    expect(accountLabel("Trust account (USD)", "USD")).toBe("Trust account (USD)");
    expect(accountLabel("Trust account", "USD")).toBe("Trust account (USD)");
    expect(accountLabel("ZiG float", "ZiG")).toBe("ZiG float");
  });
});

describe("account statement", () => {
  const doc = accountStatementDocument({
    agency,
    account: { name: "Trust account (USD)", type: "trust", typeLabel: "Trust", currency: "USD" },
    from: "2026-12-01",
    to: "2026-12-16",
    printedOn: "2026-12-16",
    opening: -4650,
    closing: 2390.84,
    rows: [
      { date: "2026-12-02", number: "RC-00010", description: "Rent", party: "Tendai", forWhat: "Landlord", moneyIn: 8800, moneyOut: 0, balance: 4150 },
      { date: "2026-12-03", number: "", description: "Commission 10%", party: "", forWhat: "Transfer: Business", moneyIn: 0, moneyOut: 1759.16, balance: 2390.84 },
    ],
  });

  it("starts at the opening balance and ends at the closing balance", () => {
    const body = doc.tables![0].body;
    expect(body[0][2]).toBe("Opening balance");
    expect(body[0][7]).toContain("4,650");
    expect(body.at(-1)![7]).toContain("2,390.84");
    expect(doc.totals!.at(-1)).toEqual(["Closing balance", expect.stringContaining("2,390.84")]);
  });

  it("counts transfers and commission moves in money out", () => {
    expect(doc.totals!.find(([k]) => k === "Money out")![1]).toContain("1,759.16");
  });
});

describe("transaction list", () => {
  it("totals per currency, without a running balance", () => {
    const doc = transactionListDocument({
      agency,
      title: "Money in · Trust account (USD) · 1 Dec 2026 to 16 Dec 2026",
      printedOn: "2026-12-16",
      rows: [
        { date: "2026-12-02", number: "RC-1", description: "Rent", party: "A", accounts: "Trust", currency: "USD", moneyIn: 100, moneyOut: 0 },
        { date: "2026-12-03", number: "RC-2", description: "Rent", party: "B", accounts: "Trust", currency: "USD", moneyIn: 50, moneyOut: 0 },
        // A transfer out of the account: listed, but left out of the totals like the screen's tiles.
        { date: "2026-12-04", number: "TR-1", description: "To call", party: "", accounts: "Trust", currency: "USD", moneyIn: 0, moneyOut: 1000, inTotals: false },
      ],
    });
    expect(doc.tables![0].head).not.toContain("Balance");
    expect(doc.tables![0].body).toHaveLength(3);
    expect(doc.totals).toEqual([
      ["Money in (USD), excluding transfers", expect.stringContaining("150")],
      ["Money out (USD), excluding transfers", expect.stringContaining("0")],
    ]);
    expect(doc.totals![1][1]).not.toContain("1,000");
  });
});
