/**
 * "Download statement" on Money in and out. One account with every type is
 * an account statement (opening balance, running balance, closing balance),
 * built from the cash book. Any other filter is a list of the transactions
 * shown, with totals. Both come as PDF or Excel.
 */
import type { FunctionReturnType } from "convex/server";
import type { api } from "../../../convex/_generated/api";
import { accountLabel, accountStatementDocument, transactionListDocument } from "../../../convex/finance/documents";
import { downloadFinancePdf } from "./pdf";
import { exportReportXlsx } from "../stay/export";
import { ACCOUNT_TYPE_LABELS, TX_KIND_LABELS, dateLabel, money } from "./format";

type CashBook = FunctionReturnType<typeof api.finance.reports.cashBook>;
type MoneyRow = FunctionReturnType<typeof api.finance.money.list>[number];
type Agency = CashBook["agency"];

const r2 = (n: number) => Math.round(n * 100) / 100;

export async function downloadAccountStatement(
  format: "pdf" | "excel",
  cb: CashBook,
  range: { from: string; to: string; printedOn: string },
  logoUrl?: string | null
) {
  const c = cb.account.currency;
  const name = accountLabel(cb.account.name, c);
  if (format === "pdf") {
    await downloadFinancePdf(
      accountStatementDocument({
        agency: cb.agency,
        account: { ...cb.account, typeLabel: ACCOUNT_TYPE_LABELS[cb.account.type] ?? cb.account.type },
        from: range.from,
        to: range.to,
        printedOn: range.printedOn,
        opening: cb.opening,
        closing: cb.closing,
        rows: cb.rows,
      }),
      logoUrl
    );
    return;
  }
  const moneyIn = r2(cb.rows.reduce((t, r) => t + r.moneyIn, 0));
  const moneyOut = r2(cb.rows.reduce((t, r) => t + r.moneyOut, 0));
  await exportReportXlsx({
    filename: `Statement_${cb.account.name.replace(/\s+/g, "_")}_${range.from}_to_${range.to}`,
    title: `${cb.agency.name}: account statement`,
    subtitle: `${name}, ${dateLabel(range.from)} to ${dateLabel(range.to)}. Printed ${dateLabel(range.printedOn)}.`,
    summary: [
      { label: "Account", value: name },
      { label: "Type", value: ACCOUNT_TYPE_LABELS[cb.account.type] ?? cb.account.type },
      { label: "Opening balance", value: money(cb.opening, c) },
      { label: "Money in", value: money(moneyIn, c) },
      { label: "Money out", value: money(moneyOut, c) },
      { label: "Closing balance", value: money(cb.closing, c) },
    ],
    tables: [
      {
        name: "Statement",
        columns: [
          { key: "date", label: "Date" },
          { key: "number", label: "Number" },
          { key: "description", label: "Description" },
          { key: "party", label: "Who" },
          { key: "forWhat", label: "For" },
          { key: "moneyIn", label: `Money in (${c})` },
          { key: "moneyOut", label: `Money out (${c})` },
          { key: "balance", label: `Balance (${c})` },
        ],
        rows: [
          { date: range.from, number: "", description: "Opening balance", party: "", forWhat: "", moneyIn: null, moneyOut: null, balance: cb.opening },
          ...cb.rows.map((r) => ({ ...r, moneyIn: r.moneyIn || null, moneyOut: r.moneyOut || null })),
          { date: range.to, number: "", description: "Closing balance", party: "", forWhat: "", moneyIn: null, moneyOut: null, balance: cb.closing },
        ],
      },
    ],
  });
}

/** A title from the filters, e.g. "Money in · Trust account (USD) · 1 Dec 2026 to 16 Dec 2026". */
export function listTitle(f: { kind?: string; accountName?: string; search?: string; from: string; to: string }): string {
  return [
    f.kind ? TX_KIND_LABELS[f.kind] ?? f.kind : "Everything",
    f.accountName ?? "All accounts",
    ...(f.search ? [`"${f.search}"`] : []),
    `${dateLabel(f.from)} to ${dateLabel(f.to)}`,
  ].join(" · ");
}

export async function downloadTransactionList(
  format: "pdf" | "excel",
  rows: MoneyRow[],
  meta: { agency: Agency; title: string; printedOn: string; from: string; to: string },
  logoUrl?: string | null
) {
  const shown = rows
    .filter((r) => !r.reversed && !r.isReversal)
    .map((r) => ({
      date: r.date,
      number: r.number,
      // A transfer with no account picked nets to zero: name what it moved.
      description:
        r.kind === "transfer" && r.amount === 0 ? `${r.description} (moved ${money(r.gross, r.currency)} between accounts)` : r.description,
      party: r.counterparty,
      accounts: r.accounts,
      currency: r.currency,
      moneyIn: r.amount > 0 ? r.amount : 0,
      moneyOut: r.amount < 0 ? -r.amount : 0,
      // Same rule as the screen's tiles: transfers and opening balances aren't income or spending.
      inTotals: r.kind !== "transfer" && r.kind !== "opening",
    }))
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  if (format === "pdf") {
    await downloadFinancePdf(transactionListDocument({ agency: meta.agency, title: meta.title, printedOn: meta.printedOn, rows: shown }), logoUrl);
    return;
  }
  await exportReportXlsx({
    filename: `Transactions_${meta.from}_to_${meta.to}`,
    title: `${meta.agency.name}: transactions`,
    subtitle: `${meta.title}. Printed ${dateLabel(meta.printedOn)}. Reversed items are left out.`,
    summary: [{ label: "Items", value: String(shown.length) }],
    tables: [
      {
        name: "Transactions",
        columns: [
          { key: "date", label: "Date" },
          { key: "number", label: "Number" },
          { key: "description", label: "Description" },
          { key: "party", label: "Who" },
          { key: "accounts", label: "Account" },
          { key: "currency", label: "Currency" },
          { key: "moneyIn", label: "Money in" },
          { key: "moneyOut", label: "Money out" },
        ],
        rows: shown.map((r) => ({ ...r, moneyIn: r.moneyIn || null, moneyOut: r.moneyOut || null })),
      },
    ],
  });
}
