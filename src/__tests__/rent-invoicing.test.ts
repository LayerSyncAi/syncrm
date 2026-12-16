import { describe, it, expect } from "vitest";
import { invoiceLabel, upcomingRentCharges, formatReceiptNumber } from "../../convex/stay/ledger";
import { invoiceEmail } from "../../convex/stay/emails";
import { rentInvoiceDocument } from "../../convex/finance/documents";

const lease = {
  startDate: "2026-01-01",
  endDate: "2027-12-31",
  rentAmount: 500,
  dueDay: 1,
};

describe("upcoming rent invoices", () => {
  it("lists next month's rent with the day it would be sent", () => {
    // Today 16 Dec, lead days 7: January rent is due 1 Jan and sent 25 Dec.
    const rows = upcomingRentCharges(lease, "2026-12-16", 30, 7);
    expect(rows).toEqual([{ period: "2027-01", dueDate: "2027-01-01", amount: 500, raiseOn: "2026-12-25" }]);
  });

  it("covers leases due later in the month, sent today when already inside lead days", () => {
    const rows = upcomingRentCharges({ ...lease, dueDay: 15 }, "2026-12-16", 30, 30);
    expect(rows).toEqual([{ period: "2027-01", dueDate: "2027-01-15", amount: 500, raiseOn: "2026-12-16" }]);
  });

  it("stops at the end of the lease and respects the horizon", () => {
    expect(upcomingRentCharges({ ...lease, endDate: "2026-12-31" }, "2026-12-16", 30, 7)).toEqual([]);
    expect(upcomingRentCharges({ ...lease, dueDay: 25 }, "2026-12-26", 20, 7)).toEqual([]);
    expect(upcomingRentCharges({ ...lease, dueDay: 25 }, "2026-12-26", 45, 7).map((r) => r.period)).toEqual(["2027-01"]);
  });

  it("uses a planned rent increase from its date", () => {
    const rows = upcomingRentCharges(
      { ...lease, rentIncrease: { effectiveDate: "2027-01-01", newRent: 550 } },
      "2026-12-16",
      30,
      7
    );
    expect(rows[0].amount).toBe(550);
  });
});

describe("invoice numbers", () => {
  it("shows the number, or the old label for charges raised before numbering", () => {
    expect(invoiceLabel({ invoiceNumber: "RI-00012", period: "2026-12", kind: "rent" })).toBe("RI-00012");
    expect(invoiceLabel({ period: "2026-12", kind: "rent" })).toBe("Rent 2026-12");
    expect(invoiceLabel({ kind: "late_fee" })).toBe("late fee");
    expect(formatReceiptNumber("RI-", 12)).toBe("RI-00012");
  });

  it("puts the number and issue date on the email, and asks tenants to quote it", () => {
    const e = invoiceEmail({
      agency: { name: "Oasis Realty" },
      to: "tenant@example.com",
      tenantName: "Tendai",
      invoiceNumber: "RI-00012",
      issued: "25 Dec 2026",
      period: "January 2027",
      dueDate: "1 Jan 2027",
      amount: "USD 500.00",
      property: "Block A, Unit 3",
      balance: "USD 500.00",
      chargeId: "c1",
    });
    expect(e.subject).toContain("RI-00012");
    expect(e.text).toContain("Issued: 25 Dec 2026");
    expect(e.text).toContain("quote the invoice number RI-00012");
    expect(e.relatedType).toBe("stayCharge");
  });

  it("draws the rent invoice PDF with its number and what is left to pay", () => {
    const doc = rentInvoiceDocument({
      agency: { name: "Oasis Realty" },
      number: "RI-00012",
      issuedOn: "2026-12-25",
      dueDate: "2027-01-01",
      period: "January 2027",
      description: "Rent Jan 2027",
      currency: "USD",
      amount: 500,
      paid: 200,
      outstanding: 300,
      status: "part_paid",
      tenantName: "Tendai",
      propertyName: "Block A",
      unitLabel: "Unit 3",
    });
    expect(doc.number).toBe("RI-00012");
    expect(doc.totals?.at(-1)?.[0]).toBe("Still to pay");
    expect(doc.stamp).toBeUndefined();
  });
});
