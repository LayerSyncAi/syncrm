/**
 * Excel version of the tenant statement: a Summary sheet, then one sheet per
 * lease account with the same rows as the PDF. Amounts stay numbers so the
 * agency can add them up in Excel.
 */
import type { ExportPayload } from "../report-export";
import { dateLabel, money } from "./format";
import { exportReportXlsx } from "./export";
import { statementFileName, type TenantStatementData } from "./tenant-statement-pdf";

const COLUMNS = [
  { key: "date", label: "Date" },
  { key: "details", label: "Details" },
  { key: "charged", label: "Charged" },
  { key: "paid", label: "Paid" },
  { key: "balance", label: "Balance" },
];

export function tenantStatementExport(st: TenantStatementData): ExportPayload {
  const period = st.period;
  const summary: { label: string; value: string }[] = [
    { label: "Tenant", value: st.tenant.name },
    { label: "Period", value: period ? period.title : `Whole lease, as at ${dateLabel(st.asOf)}` },
  ];
  const tables = st.accounts.map((a) => {
    const p = period && a.period ? a.period : null;
    const closing = p ? p.closing : a.balance;
    summary.push({
      label: `${a.label} (${a.currency})`,
      value: `${closing < 0 ? "In credit" : "Balance due"} ${money(Math.abs(closing), a.currency)}`,
    });
    const rows: Record<string, unknown>[] = a.lines.map((l) => ({
      date: l.date,
      details: l.description,
      charged: l.debit || null,
      paid: l.credit || null,
      balance: l.balance,
    }));
    if (p && period) {
      rows.unshift({ date: period.from, details: "Balance brought forward", charged: null, paid: null, balance: p.broughtForward });
      rows.push({ date: period.to, details: "Totals for the period", charged: p.charged, paid: p.paid, balance: p.closing });
    }
    return { name: `${a.label} ${a.currency}`, columns: COLUMNS, rows };
  });
  return {
    filename: statementFileName(st.tenant.name, period),
    title: `Tenant statement: ${st.tenant.name}`,
    subtitle: period?.title,
    summary,
    tables,
  };
}

export async function downloadTenantStatementXlsx(st: TenantStatementData): Promise<void> {
  await exportReportXlsx(tenantStatementExport(st));
}
