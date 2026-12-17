import { describe, it, expect } from "vitest";
import {
  GENERAL,
  allocatePayouts,
  monthsBetween,
  periodNet,
  propertyMoneyFromLedger,
  propertyMoneyFromStay,
  splitByWeight,
  type LedgerLine,
} from "../../convex/stay/propertyMoneyLib";

// A landlord (like Lawrence) with two properties, A and B, plus money held
// for them with no property. One payout covers everything.
let n = 0;
const line = (date: string, amount: number, propertyId: string | null, kind: LedgerLine["kind"], extra: Partial<LedgerLine> = {}): LedgerLine => ({
  txId: `t${++n}`,
  date,
  currency: "USD",
  amount,
  propertyId,
  kind,
  number: `N${n}`,
  description: `${kind} ${date}`,
  ...extra,
});

const ledger: LedgerLine[] = [
  line("2026-10-01", 100, null, "opening"),
  line("2026-11-03", 600, "A", "received", { unitId: "A1" }),
  line("2026-11-03", -60, "A", "commission", { unitId: "A1" }),
  line("2026-11-05", 400, "B", "received"),
  line("2026-11-05", -40, "B", "commission"),
  line("2026-11-20", -40, "A", "expense", { unitId: "A2" }),
  // Held before the payout: A 500, B 360, general 100 = 960.
  line("2026-11-30", -960, null, "payout", { txId: "P1" }),
  line("2026-12-02", 600, "A", "received", { unitId: "A1" }),
  line("2026-12-02", -60, "A", "commission", { unitId: "A1" }),
];

describe("splitByWeight", () => {
  it("splits by positive weights and the shares add up to the cent", () => {
    const s = splitByWeight(-100, new Map([["A", 1], ["B", 1], ["C", 1]]));
    expect([...s.values()].reduce((a, b) => a + b, 0)).toBeCloseTo(-100, 10);
    expect(s.get("A")! + s.get("B")! + s.get("C")!).toBeCloseTo(-100, 10);
  });
  it("ignores negative balances and falls back to general when nothing is held", () => {
    expect([...splitByWeight(-50, new Map([["A", -10], ["B", 50]])).entries()]).toEqual([["B", -50]]);
    expect([...splitByWeight(-50, new Map([["A", -10]])).entries()]).toEqual([[GENERAL, -50]]);
  });
});

describe("allocatePayouts", () => {
  it("splits a payout by what each property held just before it", () => {
    const s = allocatePayouts(ledger).get("P1")!;
    expect(s.get("A")).toBe(-500);
    expect(s.get("B")).toBe(-360);
    expect(s.get(GENERAL)).toBe(-100);
  });
  it("a reversed payout gives each property its share back", () => {
    const rev = line("2026-12-05", 960, null, "payout", { txId: "R1", reversalOfTxId: "P1" });
    const s = allocatePayouts([...ledger, rev]).get("R1")!;
    expect(s.get("A")).toBe(500);
    expect(s.get("B")).toBe(360);
  });
  it("leaves a payout already recorded against a property alone", () => {
    const own = line("2026-12-10", -100, "A", "payout", { txId: "P2" });
    expect(allocatePayouts([...ledger, own]).has("P2")).toBe(false);
  });
});

describe("propertyMoneyFromLedger", () => {
  const charges = [
    { dueDate: "2026-11-01", amount: 600, amountPaid: 600, currency: "USD" as const, unitId: "A1" },
    { dueDate: "2026-12-01", amount: 600, amountPaid: 600, currency: "USD" as const, unitId: "A1" },
    { dueDate: "2026-12-01", amount: 300, amountPaid: 0, currency: "USD" as const, unitId: "A2" },
  ];

  it("November for property A matches its part of the landlord statement", () => {
    const [usd] = propertyMoneyFromLedger({ propertyId: "A", from: "2026-11-01", to: "2026-11-30", lines: ledger, charges });
    expect(usd).toMatchObject({
      broughtForward: 0,
      charged: 600,
      received: 600,
      commission: 60,
      expenses: 40,
      payouts: 500,
      payoutsFull: 960,
      closing: 0,
      arrears: 0,
      landlordHeld: 0,
    });
    expect(periodNet(usd)).toBe(usd.closing! - usd.broughtForward!);
    const payout = usd.moneyOut.find((r) => r.kind === "payout")!;
    expect(payout).toMatchObject({ amount: -500, fullAmount: -960 });
    expect(usd.months).toEqual([{ month: "2026-11", charged: 600, received: 600, commission: 60, expenses: 40, payouts: 500, payoutsFull: 960 }]);
  });

  it("December carries the balance forward and counts arrears up to the end date", () => {
    const [usd] = propertyMoneyFromLedger({ propertyId: "A", from: "2026-12-01", to: "2026-12-31", lines: ledger, charges });
    expect(usd).toMatchObject({ broughtForward: 0, charged: 900, received: 600, commission: 60, payouts: 0, closing: 540, arrears: 300 });
    // No payout in December, so the consolidated list has none either.
    expect(usd.moneyOut.some((r) => r.kind === "payout")).toBe(false);
  });

  it("the property's held balances add up to the landlord's with general", () => {
    const a = propertyMoneyFromLedger({ propertyId: "A", from: "", to: "2026-12-31", lines: ledger, charges: [] })[0];
    const b = propertyMoneyFromLedger({ propertyId: "B", from: "", to: "2026-12-31", lines: ledger, charges: [] })[0];
    // General: 100 held, 100 paid out.
    expect(a.closing! + b.closing!).toBe(a.landlordHeld);
    expect(a.landlordHeld).toBe(540);
  });

  it("property B shows the payout it had a share in, with the full amount", () => {
    const [usd] = propertyMoneyFromLedger({ propertyId: "B", from: "2026-11-01", to: "2026-11-30", lines: ledger, charges: [] });
    expect(usd).toMatchObject({ received: 400, commission: 40, payouts: 360, payoutsFull: 960, closing: 0 });
  });

  it("a unit filter keeps only that unit's lines and leaves payouts and held out", () => {
    const [usd] = propertyMoneyFromLedger({ propertyId: "A", from: "2026-11-01", to: "2026-12-31", unitId: "A1", lines: ledger, charges });
    expect(usd).toMatchObject({ received: 1200, commission: 120, expenses: 0, charged: 1200, arrears: 0, payouts: null, closing: null, broughtForward: null });
    const [a2] = propertyMoneyFromLedger({ propertyId: "A", from: "2026-11-01", to: "2026-12-31", unitId: "A2", lines: ledger, charges });
    expect(a2).toMatchObject({ received: 0, expenses: 40, charged: 300, arrears: 300 });
  });
});

describe("propertyMoneyFromStay", () => {
  it("rent collected less the fee and expenses, with no payouts or held", () => {
    const [usd] = propertyMoneyFromStay({
      from: "2026-12-01",
      to: "2026-12-31",
      feePct: 10,
      payments: [
        { date: "2026-12-03", number: "R1", description: "Rent", amount: 500, currency: "USD", unitId: "U1" },
        { date: "2026-11-03", number: "R0", description: "Rent", amount: 500, currency: "USD", unitId: "U1" },
      ],
      depositApplied: [],
      expenses: [{ date: "2026-12-10", description: "Plumber", amount: 80, currency: "USD", unitId: null }],
      charges: [{ dueDate: "2026-12-01", amount: 500, amountPaid: 500, currency: "USD", unitId: "U1" }],
    });
    expect(usd).toMatchObject({ received: 500, commission: 50, expenses: 80, charged: 500, payouts: null, closing: null });
    expect(periodNet(usd)).toBe(370);
  });
});

describe("monthsBetween", () => {
  it("lists the months across a year end", () => {
    expect(monthsBetween("2026-11-15", "2027-01-02")).toEqual(["2026-11", "2026-12", "2027-01"]);
  });
});
