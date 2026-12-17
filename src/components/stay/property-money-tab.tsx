"use client";

import * as React from "react";
import { useQuery } from "convex/react";
import { Download, FileSpreadsheet, Wallet } from "lucide-react";
import { api } from "../../../convex/_generated/api";
import { Id } from "../../../convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { ListSkeleton } from "@/components/ui/list-skeleton";
import { EmptyState } from "@/components/ui/empty-state";
import { animatedToast } from "@/components/ui/animated-toaster";
import { getErrorMessage } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { Section } from "@/components/stay/page-header";
import { PeriodPicker } from "@/components/stay/period-picker";
import { dateLabel, money, periodLabel, todayLocal } from "@/lib/stay/format";
import { periodTitle, presetPeriod, type Period } from "@/lib/stay/period";
import {
  downloadPropertyStatementPdf,
  downloadPropertyStatementXlsx,
  figures,
  kindLabel,
  payoutNote,
  rowAmount,
  type PayoutView,
  type PropertyMoneyData,
} from "@/lib/stay/property-statement";
import type { CurrencyMoney, MoneyRow } from "../../../convex/stay/propertyMoneyLib";

/**
 * The Money tab on a Stay property (Tadiwa, 17 Dec): totals for a period,
 * money in and out, a month-by-month table, a unit filter and the property
 * statement as PDF and Excel.
 */
export function PropertyMoneyTab({ stayPropertyId }: { stayPropertyId: Id<"stayProperties"> }) {
  const [today] = React.useState(todayLocal);
  const [period, setPeriod] = React.useState<Period>(() => presetPeriod("this_month", today));
  const [unitId, setUnitId] = React.useState<Id<"stayUnits"> | "">("");
  const [view, setView] = React.useState<PayoutView>("split");
  const [downloading, setDownloading] = React.useState<"pdf" | "xlsx" | null>(null);
  const org = useQuery(api.hub.getOrgSettings);
  const branding = useQuery(api.branding.get);

  const to = period.to || today;
  const data = useQuery(api.stay.propertyMoney.money, {
    stayPropertyId,
    from: period.from,
    to,
    unitId: unitId || undefined,
  });
  const title = period.preset === "all" ? `Since the start, to ${dateLabel(to)}` : periodTitle(period);
  const statementPeriod = { title, from: period.from, to };

  const download = async (kind: "pdf" | "xlsx") => {
    if (!data) return;
    setDownloading(kind);
    try {
      const d = data as PropertyMoneyData;
      if (kind === "xlsx") await downloadPropertyStatementXlsx(d, view, statementPeriod);
      else
        await downloadPropertyStatementPdf(
          d,
          view,
          statementPeriod,
          {
            name: org?.name ?? branding?.orgName ?? "",
            address: org?.address || undefined,
            phone: org?.phone || undefined,
            email: org?.email || undefined,
            vatNumber: org?.vatNumber || undefined,
          },
          branding?.logoUrl
        );
    } catch (e) {
      animatedToast.error("Could not create the statement", { description: getErrorMessage(e) });
    } finally {
      setDownloading(null);
    }
  };

  const canSplit = !!data && data.source === "finance" && !data.unitId && data.otherProperties.length > 0;

  return (
    <div className="space-y-6">
      <div className="rounded-[20px] border border-border bg-card-bg p-4 shadow-[var(--shadow-card)]">
        <div className="flex flex-wrap items-end gap-3">
          <PeriodPicker
            value={period}
            onChange={setPeriod}
            today={today}
            presets={["this_month", "last_month", "last_3_months", "this_year", "all", "custom"]}
            labels={{ all: "Since the start" }}
          />
          {data && data.units.length > 1 && (
            <div className="space-y-2">
              <Label htmlFor="money-unit">Unit</Label>
              <Select id="money-unit" value={unitId} onChange={(e) => setUnitId(e.target.value as Id<"stayUnits"> | "")} className="w-40">
                <option value="">All units</option>
                {data.units.map((u) => (
                  <option key={u._id} value={u._id}>
                    {u.label}
                  </option>
                ))}
              </Select>
            </div>
          )}
          {canSplit && (
            <div className="space-y-2">
              <Label>Payouts</Label>
              <div className="inline-flex rounded-[10px] border border-border-strong p-0.5" role="tablist" aria-label="How payouts show">
                {(
                  [
                    ["split", "Split"],
                    ["consolidated", "Consolidated"],
                  ] as const
                ).map(([k, label]) => (
                  <button
                    key={k}
                    type="button"
                    role="tab"
                    aria-selected={view === k}
                    onClick={() => setView(k)}
                    className={cn("rounded-[8px] px-3 py-1.5 text-sm font-medium", view === k ? "bg-primary-600 text-primary-foreground" : "text-text-muted hover:text-text")}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          )}
          <div className="ml-auto flex flex-wrap gap-2">
            <Button variant="secondary" onClick={() => download("pdf")} disabled={!data || downloading !== null}>
              <Download className="h-4 w-4" />
              {downloading === "pdf" ? "Preparing..." : "Statement PDF"}
            </Button>
            <Button variant="secondary" onClick={() => download("xlsx")} disabled={!data || downloading !== null}>
              <FileSpreadsheet className="h-4 w-4" />
              {downloading === "xlsx" ? "Preparing..." : "Statement Excel"}
            </Button>
          </div>
        </div>
      </div>

      {data === undefined ? (
        <ListSkeleton />
      ) : data === null ? (
        <EmptyState icon={Wallet} title="Money not available" description="This property may be assigned to another manager." />
      ) : (
        <>
          <p className="text-xs text-text-muted">
            {title}. {payoutNote(data as PropertyMoneyData, canSplit ? view : "split")}
            {data.source === "finance" ? " Figures come from SyncFinance and match the landlord statement." : ""}
          </p>
          {data.sections.length === 0 ? (
            <EmptyState icon={Wallet} title="No money in this period" description="Pick another period to see rent, expenses and payouts." />
          ) : (
            data.sections.map((s) => <CurrencyBlock key={s.currency} s={s} view={canSplit ? view : "split"} />)
          )}
        </>
      )}
    </div>
  );
}

function CurrencyBlock({ s, view }: { s: CurrencyMoney; view: PayoutView }) {
  return (
    <Section title={`${s.currency}`}>
      <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
        {s.broughtForward !== null && view === "split" && <Tile label="Held at the start" value={money(s.broughtForward, s.currency)} />}
        {figures(s, view).map((f) => (
          <Tile key={f.key} label={f.label} value={f.value === null ? "-" : money(f.value, s.currency)} tone={f.tone} />
        ))}
      </div>
      <div className="grid gap-6 lg:grid-cols-2">
        <Rows title="Money in" rows={s.moneyIn} currency={s.currency} view={view} empty="No money in." />
        <Rows title="Money out" rows={s.moneyOut} currency={s.currency} view={view} empty="No money out." />
      </div>
      <h3 className="mt-6 mb-2 text-sm font-semibold">By month</h3>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-border text-left text-xs uppercase tracking-wide text-text-muted">
              <th className="py-2 pr-3">Month</th>
              <th className="py-2 pr-3 text-right">Rent charged</th>
              <th className="py-2 pr-3 text-right">Received</th>
              <th className="py-2 pr-3 text-right">Fees</th>
              <th className="py-2 pr-3 text-right">Expenses</th>
              {s.payouts !== null && <th className="py-2 text-right">Paid to landlord</th>}
            </tr>
          </thead>
          <tbody>
            {s.months.map((m) => (
              <tr key={m.month} className="border-b border-border/60">
                <td className="py-2 pr-3 whitespace-nowrap">{periodLabel(m.month)}</td>
                <td className="py-2 pr-3 text-right whitespace-nowrap">{money(m.charged, s.currency)}</td>
                <td className="py-2 pr-3 text-right whitespace-nowrap">{money(m.received, s.currency)}</td>
                <td className="py-2 pr-3 text-right whitespace-nowrap">{money(m.commission, s.currency)}</td>
                <td className="py-2 pr-3 text-right whitespace-nowrap">{money(m.expenses, s.currency)}</td>
                {s.payouts !== null && (
                  <td className="py-2 text-right whitespace-nowrap">{money(view === "consolidated" ? m.payoutsFull : m.payouts, s.currency)}</td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Section>
  );
}

function Rows({ title, rows, currency, view, empty }: { title: string; rows: MoneyRow[]; currency: CurrencyMoney["currency"]; view: PayoutView; empty: string }) {
  return (
    <div>
      <h3 className="mb-2 text-sm font-semibold">{title}</h3>
      {rows.length === 0 ? (
        <p className="text-sm text-text-muted">{empty}</p>
      ) : (
        <ul className="divide-y divide-border text-sm">
          {rows.map((r, i) => (
            <li key={`${r.date}-${r.number}-${i}`} className="flex items-start justify-between gap-3 py-2">
              <div className="min-w-0">
                <p className="font-medium">{r.description || kindLabel(r.kind)}</p>
                <p className="text-xs text-text-muted">
                  {dateLabel(r.date)}
                  {r.number ? `, ${r.number}` : ""}, {kindLabel(r.kind)}
                  {r.kind === "payout" && r.fullAmount !== undefined && r.fullAmount !== r.amount
                    ? view === "split"
                      ? `, share of ${money(Math.abs(r.fullAmount), currency)}`
                      : `, this property's share ${money(Math.abs(r.amount), currency)}`
                    : ""}
                </p>
              </div>
              <p className={cn("shrink-0 text-right whitespace-nowrap", rowAmount(r, view) > 0 && "text-[var(--status-success-fg)]")}>
                {money(rowAmount(r, view), currency)}
              </p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Tile({ label, value, tone }: { label: string; value: string; tone?: "good" | "danger" }) {
  const color = tone === "danger" ? "text-danger" : tone === "good" ? "text-[var(--status-success-fg)]" : "";
  return (
    <div className="rounded-[10px] bg-surface-2 p-3">
      <p className="text-xs text-text-muted">{label}</p>
      <p className={cn("mt-1 font-semibold", color)}>{value}</p>
    </div>
  );
}
