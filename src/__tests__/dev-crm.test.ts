import { describe, it, expect } from "vitest";
import { standFits } from "../../convex/dev/planLib";
import { checkStandRows, standRowsFromSheet } from "../../convex/dev/lib";

describe("standFits", () => {
  const stand = { developmentId: "d1", sizeSqm: 800, price: 60000, currency: "USD" };
  it("matches on development, size and budget", () => {
    expect(standFits(stand, { developmentId: "d1", minSqm: 600, maxSqm: 900, budgetMax: 65000, budgetCurrency: "USD" })).toBe(true);
    expect(standFits(stand, { developmentId: "d2" })).toBe(false);
    expect(standFits(stand, { maxSqm: 500 })).toBe(false);
    expect(standFits(stand, { budgetMax: 50000, budgetCurrency: "USD" })).toBe(false);
  });
  it("ignores a budget in another currency, and matches nothing without wishes", () => {
    expect(standFits(stand, { developmentId: "d1", budgetMax: 50000, budgetCurrency: "ZiG" })).toBe(true);
    expect(standFits(stand, {})).toBe(false);
    expect(standFits(stand, undefined)).toBe(false);
  });
});

describe("stand lists", () => {
  const types = [{ key: "r", name: "Residential", ratePerSqm: 80 }];
  const phases = [{ key: "p1", name: "Phase 1" }];
  it("reads loose headers and matches types by name", () => {
    const rows = standRowsFromSheet(
      [
        { "Stand no": "12", "Size (m²)": "400", Price: "USD 32,000", Type: "residential", Phase: "Phase 1" },
        { "Stand no": "13", "Size (m²)": 800, Price: "", Type: "Commercial", Phase: "" },
      ],
      types,
      phases
    );
    expect(rows[0]).toMatchObject({ number: "12", sizeSqm: 400, price: 32000, typeKey: "r", phaseKey: "p1" });
    expect(rows[1]).toMatchObject({ number: "13", sizeSqm: 800, typeName: "Commercial" });
  });
  it("flags missing sizes, repeats, prices off the rate and unknown types", () => {
    const checked = checkStandRows(
      [
        { number: "1", sizeSqm: 400, price: 30000, typeKey: "r" },
        { number: "2", typeKey: "r" },
        { number: "3", sizeSqm: 400 },
        { number: "3", sizeSqm: 400, price: 1 },
        { number: "9", sizeSqm: 400, typeName: "Commercial", price: 1 },
      ],
      { existing: ["9"], standTypes: types, phases }
    );
    expect(checked[0].warnings[0]).toMatch(/rate x size/);
    expect(checked[1].errors).toContain("No price");
    expect(checked[1].warnings).toContain("No size");
    expect(checked[2].errors).toContain("Number appears twice");
    expect(checked[4].errors[0]).toBe("Already in this development");
    expect(checked[4].errors).toContain('Stand type "Commercial" is not set up');
  });
});
