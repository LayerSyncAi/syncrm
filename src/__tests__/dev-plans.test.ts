import { describe, it, expect } from "vitest";
import { addMonths, capitalOf, capitalShare, checkTerms, generateSchedule, milestonesReached, overdueBeyondGrace, parseDeposit, type PlanTerms } from "../../convex/dev/planLib";
import { initials, matchStandNumbers, planPriceChange, planStatusChange, priceFromType, rateFor, effectiveStatus, availabilityStale } from "../../convex/dev/lib";

const base: PlanTerms = { name: "Plan", months: 24, interestMethod: "none", fees: [], milestones: [] };
const dates = { start: "2027-01-15", firstDue: "2027-02-15" };

describe("generateSchedule", () => {
  it("flat interest: USD 24,000 over 24 months at 12% is 1,240 a month", () => {
    const g = generateSchedule(24000, { ...base, interestMethod: "flat", interestPctPerYear: 12 }, dates);
    expect(g.monthly).toBe(1240);
    expect(g.totalInterest).toBe(5760);
    expect(g.rows).toHaveLength(24);
    expect(capitalOf(g.rows)).toBe(24000);
  });

  it("reducing balance: USD 24,000 over 24 months at 12% is 1,129.76 a month", () => {
    const g = generateSchedule(24000, { ...base, interestMethod: "reducing", interestPctPerYear: 12 }, dates);
    expect(g.monthly).toBe(1129.76);
    expect(g.totalInterest).toBeCloseTo(3114.3, 0);
    expect(capitalOf(g.rows)).toBe(24000);
    // Interest falls as the balance is paid down.
    expect(g.rows[0].interest).toBe(240);
    expect(g.rows[23].interest!).toBeLessThan(12);
  });

  it("a 40% deposit over 4 months, then the rest with no interest", () => {
    const g = generateSchedule(10000, { ...base, depositPct: 40, depositParts: 4, months: 12 }, dates);
    expect(g.deposit).toBe(4000);
    expect(g.rows.slice(0, 4).map((r) => [r.dueDate, r.amount])).toEqual([
      ["2027-01-15", 1000],
      ["2027-02-15", 1000],
      ["2027-03-15", 1000],
      ["2027-04-15", 1000],
    ]);
    expect(g.rows.filter((r) => r.label.startsWith("Instalment"))).toHaveLength(12);
    expect(g.total).toBe(10000);
  });

  it("adds fees on top, and they are not price", () => {
    const g = generateSchedule(20000, { ...base, months: 10, depositAmount: 2000, fees: [{ label: "Processing", amount: 150 }, { label: "Legal", pct: 1 }] }, dates);
    expect(g.totalFees).toBe(350);
    expect(g.total).toBe(20350);
    expect(capitalOf(g.rows)).toBe(20000);
  });

  it("pays in full with the cash discount", () => {
    const g = generateSchedule(20000, { ...base, cashDiscountPct: 5 }, { ...dates, payInFull: true });
    expect(g.price).toBe(19000);
    expect(g.rows).toEqual([{ dueDate: "2027-01-15", amount: 19000, label: "Full payment", kind: "plan" }]);
  });

  it("uses a terms price and a chosen term", () => {
    const g = generateSchedule(10000, { ...base, priceAdjustPct: 10, months: 12, monthsMin: 6, monthsMax: 36 }, { ...dates, months: 6 });
    expect(g.price).toBe(11000);
    expect(g.rows).toHaveLength(6);
    expect(capitalOf(g.rows)).toBe(11000);
  });
});

describe("checkTerms", () => {
  it("needs a rate when interest is on", () => {
    expect(checkTerms({ ...base, interestMethod: "flat" })).toMatch(/rate/);
    expect(checkTerms({ ...base, interestMethod: "flat", interestPctPerYear: 12 })).toBeNull();
  });
  it("keeps the usual term inside its range", () => {
    expect(checkTerms({ ...base, months: 40, monthsMin: 12, monthsMax: 36 })).toMatch(/longer/);
  });
});

describe("capitalShare", () => {
  it("earns commission on the price part only", () => {
    const rows = [
      { dueDate: "2027-01-01", amount: 150, kind: "fee" },
      { dueDate: "2027-02-01", amount: 1240, kind: "plan", interest: 240 },
    ];
    expect(capitalShare(rows, 0, 150)).toBe(0);
    expect(capitalShare(rows, 150, 1240)).toBe(1000);
    expect(capitalShare(rows, 0, 1390)).toBe(1000);
  });
  it("counts rows with no interest in full", () => {
    expect(capitalShare([{ dueDate: "2027-01-01", amount: 500 }], 0, 500)).toBe(500);
  });
});

describe("helpers", () => {
  it("adds months, keeping month ends", () => {
    expect(addMonths("2027-01-31", 1)).toBe("2027-02-28");
  });
  it("reads a deposit as % or amount", () => {
    expect(parseDeposit("25%", 32000)).toBe(8000);
    expect(parseDeposit("2,500", 32000)).toBe(2500);
    expect(parseDeposit("120%", 32000)).toBeNull();
  });
  it("marks milestones reached", () => {
    expect(milestonesReached([{ label: "May build", pct: 60 }], 6000, 10000)[0].reached).toBe(true);
  });
  it("charges late interest only past the grace period", () => {
    const rows = [
      { dueDate: "2027-03-01", amount: 100, paid: 0 },
      { dueDate: "2027-03-20", amount: 100, paid: 0 },
    ];
    expect(overdueBeyondGrace(rows, "2027-03-25", 7)).toBe(100);
  });
});

describe("stand types and bulk changes", () => {
  const type = { key: "r", name: "Residential", ratePerSqm: 80, bands: [{ minSqm: 600, ratePerSqm: 75 }] };
  it("prices by rate x size, by band, with a premium", () => {
    expect(rateFor(type, 400)).toBe(80);
    expect(rateFor(type, 800)).toBe(75);
    expect(priceFromType(type, 400)).toBe(32000);
    expect(priceFromType(type, 400, 5)).toBe(33600);
    expect(priceFromType(type, undefined)).toBeUndefined();
  });

  const stands = [
    { _id: "1", number: "12", status: "available" as const, price: 32000, sizeSqm: 400 },
    { _id: "2", number: "14", status: "sold" as const, price: 32000, sizeSqm: 400 },
    { _id: "3", number: "31", status: "withheld" as const, price: 30000, sizeSqm: 400 },
    { _id: "4", number: "32", status: "reserved" as const, price: 30000, sizeSqm: 400 },
  ];
  it("never overwrites our own reservations or sales", () => {
    const lines = planStatusChange(stands, "sold_other");
    expect(lines.filter((l) => l.change).map((l) => l.stand.number)).toEqual(["12", "31"]);
    expect(lines[1].reason).toBe("Sold by us");
  });
  it("reprices only stands still for sale", () => {
    const lines = planPriceChange(stands, { mode: "pct", pct: 10 });
    expect(lines.filter((l) => l.change).map((l) => [l.stand.number, l.newPrice])).toEqual([
      ["12", 35200],
      ["31", 33000],
    ]);
  });
  it("matches pasted numbers and reports unknown ones", () => {
    const r = matchStandNumbers("12, 14, 31-33", stands);
    expect("found" in r && r.found.map((s) => s.number)).toEqual(["12", "14", "31", "32"]);
    expect("missing" in r && r.missing).toEqual(["33"]);
  });
  it("lets another agency's hold lapse", () => {
    expect(effectiveStatus({ status: "held_other", external: { until: "2027-01-01" } }, "2027-01-02")).toBe("available");
  });
  it("flags availability as out of date after the limit", () => {
    expect(availabilityStale(undefined, 0)).toBe(true);
    expect(availabilityStale(0, 23 * 3_600_000)).toBe(false);
    expect(availabilityStale(0, 25 * 3_600_000)).toBe(true);
  });
  it("makes initials", () => {
    expect(initials("Tendai  Moyo")).toBe("T.M.");
  });
});

describe("review fixes", () => {
  it("takes fees as a % of the discounted price when paid in full", () => {
    const g = generateSchedule(1000, { ...base, priceAdjustPct: 10, cashDiscountPct: 5, fees: [{ label: "Admin", pct: 2 }] }, { ...dates, payInFull: true });
    expect(g.price).toBe(950);
    expect(g.totalFees).toBe(19);
  });
  it("splits in whole cents without float drift", () => {
    const g = generateSchedule(8.7, { ...base, months: 2 }, dates);
    expect(g.rows.map((r) => r.amount)).toEqual([4.35, 4.35]);
  });
  it("keeps reducing-balance instalments level to the end", () => {
    const g = generateSchedule(100000, { ...base, months: 360, interestMethod: "reducing", interestPctPerYear: 12 }, dates);
    const amounts = g.rows.map((r) => r.amount);
    expect(Math.max(...amounts) - Math.min(...amounts)).toBeLessThan(1);
    expect(capitalOf(g.rows)).toBe(100000);
  });
  it("earns no commission on late-payment interest, and plan interest only when asked", () => {
    const rows = [
      { dueDate: "2027-01-01", amount: 1240, kind: "plan", interest: 240 },
      { dueDate: "2027-01-02", amount: 50, kind: "interest" },
      { dueDate: "2027-01-03", amount: 100, kind: "fee" },
    ];
    expect(capitalShare(rows, 0, 1390)).toBe(1000);
    expect(capitalShare(rows, 0, 1390, { includePlanInterest: true })).toBe(1240);
  });
});
