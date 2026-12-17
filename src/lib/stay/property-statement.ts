/**
 * The property statement: what the Money tab shows, as PDF and Excel. The
 * figures and rows are built here once, so the screen and both downloads
 * say the same thing.
 *
 * "split" shows this property's share of each landlord payout; "consolidated"
 * shows the landlord's whole payouts, which also cover their other properties.
 */
import type { ExportPayload } from "../report-export";
import type { CurrencyMoney, MoneyRow } from "../../../convex/stay/propertyMoneyLib";
import { dateLabel, datePrefix, fileSafe, money, periodLabel, type StayCurrency } from "./format";
import { exportReportXlsx } from "./export";
import { loadImage } from "./tenant-statement-pdf";

export type PayoutView = "split" | "consolidated";

export type PropertyMoneyData = {
  source: "finance" | "stay";
  property: { name: string; feePct: number };
  landlord: { name: string };
  otherProperties: string[];
  units: Array<{ _id: string; label: string }>;
  unitId: string | null;
  sections: CurrencyMoney[];
};

export type Figure = { key: string; label: string; value: number | null; tone?: "danger" | "good" };

const KIND_LABELS: Record<MoneyRow["kind"], string> = {
  opening: "Opening balance",
  received: "Received",
  deposit: "Deposit applied",
  commission: "Management fee",
  expense: "Expense",
  payout: "Paid to landlord",
  other: "Other",
};

export function kindLabel(k: MoneyRow["kind"]): string {
  return KIND_LABELS[k];
}

/** The amount a row shows: a payout's share, or its full amount when consolidated. */
export function rowAmount(r: MoneyRow, view: PayoutView): number {
  return view === "consolidated" && r.kind === "payout" && r.fullAmount !== undefined ? r.fullAmount : r.amount;
}

/** The headline figures for one currency, in the order the tab and statement show them. */
export function figures(s: CurrencyMoney, view: PayoutView): Figure[] {
  const consolidated = view === "consolidated";
  const out: Figure[] = [
    { key: "charged", label: "Rent charged", value: s.charged },
    { key: "received", label: "Received", value: s.received },
  ];
  if (s.depositApplied) out.push({ key: "deposit", label: "Deposit applied", value: s.depositApplied });
  out.push(
    { key: "arrears", label: "Arrears", value: s.arrears, tone: s.arrears > 0 ? "danger" : undefined },
    { key: "commission", label: "Management fees", value: s.commission },
    { key: "expenses", label: "Expenses", value: s.expenses }
  );
  if (s.payouts !== null) {
    out.push({ key: "payouts", label: consolidated ? "Paid to landlord, all properties" : "Paid to landlord", value: consolidated ? s.payoutsFull : s.payouts });
  }
  if (s.closing !== null) {
    out.push(
      consolidated
        ? { key: "held", label: "Held for landlord, all properties", value: s.landlordHeld }
        : { key: "held", label: "Still held", value: s.closing, tone: s.closing < 0 ? "danger" : undefined }
    );
  }
  return out;
}

/** The note under the figures that says what the payouts cover, or why they are missing. */
export function payoutNote(d: PropertyMoneyData, view: PayoutView): string {
  if (d.source === "stay") return "SyncFinance is off, so payouts to the landlord and money held are not recorded here.";
  if (d.unitId) return "Payouts and money held are for the whole property, so they are left out when one unit is picked.";
  if (!d.otherProperties.length) return `${d.landlord.name} has no other managed property, so payouts are theirs in full.`;
  const others = d.otherProperties.join(", ");
  return view === "consolidated"
    ? `Payouts show ${d.landlord.name}'s whole payments, which also cover ${others}.`
    : `${d.landlord.name}'s payouts also cover ${others}. Each payout is split by what each property held when it was paid.`;
}

function unitLabel(d: PropertyMoneyData): string {
  return d.unitId ? d.units.find((u) => u._id === d.unitId)?.label ?? "Unit" : "";
}

export function propertyStatementFileName(d: PropertyMoneyData, period: { from: string; to: string }): string {
  const unit = unitLabel(d);
  return `${datePrefix()}Property_statement_${fileSafe(d.property.name)}${unit ? `_${fileSafe(unit)}` : ""}_${period.from || "start"}_to_${period.to}`;
}

export function propertyStatementExport(d: PropertyMoneyData, view: PayoutView, period: { title: string; from: string; to: string }): ExportPayload {
  const unit = unitLabel(d);
  const summary: { label: string; value: string }[] = [
    { label: "Property", value: unit ? `${d.property.name}, ${unit}` : d.property.name },
    { label: "Landlord", value: d.landlord.name },
    { label: "Period", value: period.title },
    { label: "Payouts", value: payoutNote(d, view) },
  ];
  const tables: ExportPayload["tables"] = [];
  for (const s of d.sections) {
    if (s.broughtForward !== null && view === "split") summary.push({ label: `${s.currency} held at the start`, value: money(s.broughtForward, s.currency) });
    for (const f of figures(s, view)) summary.push({ label: `${s.currency} ${f.label.toLowerCase()}`, value: f.value === null ? "" : money(f.value, s.currency) });
    const rows = (list: MoneyRow[]) =>
      list.map((r) => ({ date: r.date, number: r.number, type: kindLabel(r.kind), details: r.description, amount: rowAmount(r, view) }));
    const cols = [
      { key: "date", label: "Date" },
      { key: "number", label: "Number" },
      { key: "type", label: "Type" },
      { key: "details", label: "Details" },
      { key: "amount", label: `Amount (${s.currency})` },
    ];
    tables.push({ name: `Money in ${s.currency}`, columns: cols, rows: rows(s.moneyIn) });
    tables.push({ name: `Money out ${s.currency}`, columns: cols, rows: rows(s.moneyOut) });
    tables.push({
      name: `By month ${s.currency}`,
      columns: [
        { key: "month", label: "Month" },
        { key: "charged", label: "Rent charged" },
        { key: "received", label: "Received" },
        { key: "commission", label: "Management fees" },
        { key: "expenses", label: "Expenses" },
        ...(s.payouts !== null ? [{ key: "payouts", label: view === "consolidated" ? "Paid to landlord, all properties" : "Paid to landlord" }] : []),
      ],
      rows: s.months.map((m) => ({ ...m, month: periodLabel(m.month), payouts: view === "consolidated" ? m.payoutsFull : m.payouts })),
    });
  }
  return {
    filename: propertyStatementFileName(d, period),
    title: `Property statement: ${d.property.name}`,
    subtitle: period.title,
    summary,
    tables,
  };
}

export async function downloadPropertyStatementXlsx(d: PropertyMoneyData, view: PayoutView, period: { title: string; from: string; to: string }) {
  await exportReportXlsx(propertyStatementExport(d, view, period));
}

type Agency = { name: string; address?: string; phone?: string; email?: string; vatNumber?: string };
const GREEN: [number, number, number] = [5, 150, 105];
const GREY = 110;

export async function downloadPropertyStatementPdf(
  d: PropertyMoneyData,
  view: PayoutView,
  period: { title: string; from: string; to: string },
  agency: Agency,
  logoUrl?: string | null
): Promise<void> {
  const { jsPDF } = await import("jspdf");
  const autoTable = (await import("jspdf-autotable")).default;
  const doc = new jsPDF({ unit: "pt", format: "a4" });
  const pageW = doc.internal.pageSize.getWidth();
  const margin = 40;
  const after = () => (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY;
  const ensure = (need: number) => {
    if (y > 800 - need) {
      doc.addPage();
      y = 50;
    }
  };

  let y = 40;
  const logo = await loadImage(logoUrl);
  if (logo) {
    const h = 44;
    doc.addImage(logo.data, logo.format, margin, y, Math.min(160, (logo.w / logo.h) * h), h);
  } else {
    doc.setFont("helvetica", "bold");
    doc.setFontSize(16);
    doc.text(agency.name, margin, y + 18);
  }
  doc.setFont("helvetica", "normal");
  doc.setFontSize(9);
  doc.setTextColor(GREY);
  const head = [agency.name, agency.address, agency.phone, agency.email, agency.vatNumber ? `VAT ${agency.vatNumber}` : undefined].filter((s): s is string => !!s);
  head.forEach((l, i) => doc.text(l, pageW - margin, y + 8 + i * 12, { align: "right" }));
  doc.setTextColor(0);
  y += Math.max(56, head.length * 12 + 12);
  doc.setDrawColor(...GREEN);
  doc.setLineWidth(1.5);
  doc.line(margin, y, pageW - margin, y);
  y += 24;

  const unit = unitLabel(d);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(18);
  doc.text("Property statement", margin, y);
  doc.setFontSize(10);
  doc.setFont("helvetica", "normal");
  doc.text(period.title, pageW - margin, y, { align: "right" });
  y += 20;
  doc.text(unit ? `${d.property.name}, ${unit}` : d.property.name, margin, y);
  doc.setTextColor(GREY);
  doc.text(`Landlord: ${d.landlord.name}`, margin, y + 14);
  const note = doc.splitTextToSize(payoutNote(d, view), pageW - margin * 2) as string[];
  doc.text(note, margin, y + 28);
  doc.setTextColor(0);
  y += 28 + note.length * 12 + 12;

  if (!d.sections.length) doc.text("No money in or out for this property in the period.", margin, y);

  for (const s of d.sections) {
    ensure(120);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(12);
    doc.text(s.currency, margin, y);
    doc.setFont("helvetica", "normal");
    y += 8;
    const figs = figures(s, view);
    const summaryRows: string[][] = [];
    if (s.broughtForward !== null && view === "split") summaryRows.push(["Held at the start", money(s.broughtForward, s.currency)]);
    for (const f of figs) summaryRows.push([f.label, f.value === null ? "" : money(f.value, s.currency)]);
    autoTable(doc, {
      startY: y,
      body: summaryRows,
      styles: { fontSize: 9 },
      columnStyles: { 0: { cellWidth: 220 }, 1: { halign: "right" } },
      margin: { left: margin, right: margin },
      theme: "plain",
    });
    y = after() + 14;
    const table = (title: string, list: MoneyRow[], empty: string) => {
      ensure(60);
      doc.setFont("helvetica", "bold");
      doc.setFontSize(10);
      doc.text(title, margin, y);
      doc.setFont("helvetica", "normal");
      autoTable(doc, {
        startY: y + 6,
        head: [["Date", "Number", "Details", "Amount"]],
        body: list.length
          ? list.map((r) => [dateLabel(r.date), r.number, r.description || kindLabel(r.kind), money(rowAmount(r, view), s.currency as StayCurrency)])
          : [["", "", empty, ""]],
        styles: { fontSize: 8 },
        headStyles: { fillColor: GREEN },
        columnStyles: { 3: { halign: "right" } },
        margin: { left: margin, right: margin },
      });
      y = after() + 16;
    };
    table("Money in", s.moneyIn, "No money in");
    table("Money out", s.moneyOut, "No money out");
    ensure(60);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(10);
    doc.text("By month", margin, y);
    doc.setFont("helvetica", "normal");
    const withPayouts = s.payouts !== null;
    autoTable(doc, {
      startY: y + 6,
      head: [["Month", "Rent charged", "Received", "Fees", "Expenses", ...(withPayouts ? ["Paid to landlord"] : [])]],
      body: s.months.map((m) => [
        periodLabel(m.month),
        money(m.charged, s.currency),
        money(m.received, s.currency),
        money(m.commission, s.currency),
        money(m.expenses, s.currency),
        ...(withPayouts ? [money(view === "consolidated" ? m.payoutsFull : m.payouts, s.currency)] : []),
      ]),
      styles: { fontSize: 8 },
      headStyles: { fillColor: GREEN },
      columnStyles: { 1: { halign: "right" }, 2: { halign: "right" }, 3: { halign: "right" }, 4: { halign: "right" }, 5: { halign: "right" } },
      margin: { left: margin, right: margin },
    });
    y = after() + 24;
  }

  doc.save(`${propertyStatementFileName(d, period)}.pdf`);
}
