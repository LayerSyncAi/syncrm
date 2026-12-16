"use client";

import * as React from "react";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { CalendarClock, Eye, Send } from "lucide-react";
import { api } from "../../../../../convex/_generated/api";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { Modal } from "@/components/ui/modal";
import { Table, TableCell, TableHead, TableRow } from "@/components/ui/table";
import { ListSkeleton } from "@/components/ui/list-skeleton";
import { EmptyState } from "@/components/ui/empty-state";
import { animatedToast } from "@/components/ui/animated-toaster";
import { getErrorMessage } from "@/lib/errors";
import { FormError, Section, StayPageHeader } from "@/components/stay/page-header";
import { RentInvoiceView } from "@/components/stay/invoices/rent-invoice";
import { dateLabel, formatTotals, money } from "@/lib/stay/format";

type Data = FunctionReturnType<typeof api.stay.invoices.upcoming>;
type Row = Data["rows"][number];

const SEND_BATCH = 100;
const key = (r: Pick<Row, "leaseId" | "period">) => `${r.leaseId}:${r.period}`;

/**
 * Upcoming rent invoices: what the daily job will raise and email in the next
 * weeks, with a preview, and "send now" to raise and email a batch early.
 */
export default function UpcomingInvoicesPage() {
  const [days, setDays] = React.useState(30);
  const [month, setMonth] = React.useState("");
  const data = useQuery(api.stay.invoices.upcoming, { days });
  const sendNow = useMutation(api.stay.invoices.sendNow);
  const [selected, setSelected] = React.useState<Set<string>>(new Set());
  const [preview, setPreview] = React.useState<Row | null>(null);
  const [confirming, setConfirming] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const months = React.useMemo(() => {
    const m = new Map<string, string>();
    for (const r of data?.rows ?? []) m.set(r.period, r.periodLabel);
    return [...m.entries()];
  }, [data]);
  const rows = (data?.rows ?? []).filter((r) => !month || r.period === month);
  const chosen = rows.filter((r) => selected.has(key(r)));

  // Keep the selection to rows still on the list (sent ones drop off).
  React.useEffect(() => {
    if (!data) return;
    const live = new Set(data.rows.map(key));
    setSelected((s) => new Set([...s].filter((k) => live.has(k))));
  }, [data]);

  if (data === undefined) return <ListSkeleton />;

  const toggle = (r: Row) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(key(r))) n.delete(key(r));
      else n.add(key(r));
      return n;
    });
  const allChosen = rows.length > 0 && rows.every((r) => selected.has(key(r)));
  const toggleAll = () => setSelected(allChosen ? new Set() : new Set(rows.map(key)));

  const totals: Partial<Record<"USD" | "ZiG", number>> = {};
  for (const r of chosen) totals[r.currency] = Math.round(((totals[r.currency] ?? 0) + r.amount) * 100) / 100;
  const noEmail = chosen.filter((r) => !r.tenantEmail).length;

  const send = async () => {
    setBusy(true);
    setError(null);
    let raised = 0;
    let emailed = 0;
    let skipped = 0;
    try {
      for (let i = 0; i < chosen.length; i += SEND_BATCH) {
        const part = chosen.slice(i, i + SEND_BATCH).map((r) => ({ leaseId: r.leaseId, period: r.period }));
        const res = await sendNow({ items: part });
        raised += res.raised;
        emailed += res.emailed;
        skipped += res.skipped;
      }
      animatedToast.success(`${raised} invoice${raised === 1 ? "" : "s"} raised`, {
        description: `${emailed} emailed${skipped ? `, ${skipped} skipped because they were already raised` : ""}.`,
      });
      setConfirming(false);
      setSelected(new Set());
    } catch (e) {
      // Earlier parts went through: say so, so nobody sends them twice by hand.
      setError(
        raised
          ? `${raised} invoice${raised === 1 ? " was" : "s were"} raised before this stopped: ${getErrorMessage(e)}`
          : getErrorMessage(e)
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <StayPageHeader
        title="Upcoming invoices"
        description={`Rent the daily job will raise and email ${data.leadDays} days before it falls due. Review it here, or send a batch now, for example all of next month's rent before the month ends. This does not change the lead days.`}
        back={{ href: "/app/stay", label: "Lettings" }}
        actions={
          data.canSend ? (
            <Button disabled={!chosen.length} onClick={() => setConfirming(true)} className="h-11 gap-2 px-4">
              <Send className="h-4 w-4" />
              Send {chosen.length || ""} now
            </Button>
          ) : undefined
        }
      />

      <div className="grid grid-cols-2 gap-3 sm:max-w-md">
        <Select value={String(days)} onChange={(e) => setDays(Number(e.target.value))} aria-label="How far ahead">
          <option value="30">Next 30 days</option>
          <option value="45">Next 45 days</option>
          <option value="62">Next 2 months</option>
        </Select>
        <Select value={month} onChange={(e) => setMonth(e.target.value)} aria-label="Month">
          <option value="">All months</option>
          {months.map(([p, label]) => (
            <option key={p} value={p}>
              {label}
            </option>
          ))}
        </Select>
      </div>

      <Section title={`${rows.length} invoice${rows.length === 1 ? "" : "s"} to come`}>
        {rows.length === 0 ? (
          <EmptyState icon={CalendarClock} title="Nothing to raise yet" description="Rent already raised shows on each lease and under SyncFinance > Invoices." />
        ) : (
          <Table>
            <thead>
              <TableRow>
                {data.canSend && (
                  <TableHead className="w-10">
                    <input type="checkbox" className="h-4 w-4" checked={allChosen} onChange={toggleAll} aria-label="Select all" />
                  </TableHead>
                )}
                <TableHead>Tenant</TableHead>
                <TableHead>Rent for</TableHead>
                <TableHead>Due</TableHead>
                <TableHead>Sent on</TableHead>
                <TableHead className="text-right">Amount</TableHead>
                <TableHead className="w-12" />
              </TableRow>
            </thead>
            <tbody>
              {rows.map((r) => (
                <TableRow key={key(r)}>
                  {data.canSend && (
                    <TableCell>
                      <input type="checkbox" className="h-4 w-4" checked={selected.has(key(r))} onChange={() => toggle(r)} aria-label={`Select ${r.tenantName}`} />
                    </TableCell>
                  )}
                  <TableCell>
                    <p className="font-medium">{r.tenantName}</p>
                    <p className="text-xs text-text-muted">
                      {r.propertyName}, {r.unitLabel}
                      {r.tenantEmail ? "" : ". No email address"}
                    </p>
                  </TableCell>
                  <TableCell>{r.periodLabel}</TableCell>
                  <TableCell>{dateLabel(r.dueDate)}</TableCell>
                  <TableCell>{r.raiseOn === data.today ? "Today" : dateLabel(r.raiseOn)}</TableCell>
                  <TableCell className="text-right tabular-nums">{money(r.amount, r.currency)}</TableCell>
                  <TableCell>
                    <Button variant="ghost" size="sm" aria-label={`Preview ${r.tenantName}'s invoice`} onClick={() => setPreview(r)}>
                      <Eye className="h-4 w-4" />
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </tbody>
          </Table>
        )}
      </Section>

      <Modal open={!!preview} title="Invoice preview" description="How the invoice will look. It gets its number when it is raised." onClose={() => setPreview(null)}>
        {preview && (
          <RentInvoiceView
            inv={{
              _id: "" as never,
              number: "(number given when raised)",
              hasNumber: true,
              issuedOn: preview.raiseOn,
              dueDate: preview.dueDate,
              period: preview.periodLabel,
              description: `Rent ${preview.periodLabel}`,
              kind: "rent",
              status: "unpaid",
              currency: preview.currency,
              amount: preview.amount,
              paid: 0,
              outstanding: preview.amount,
              tenantName: preview.tenantName,
              tenantEmail: preview.tenantEmail,
              propertyName: preview.propertyName,
              propertyAddress: "",
              unitLabel: preview.unitLabel,
              leaseId: preview.leaseId,
              agency: data.agency,
            }}
          />
        )}
      </Modal>

      <Modal
        open={confirming}
        title={`Send ${chosen.length} invoice${chosen.length === 1 ? "" : "s"} now?`}
        description="Each one is raised today and emailed to the tenant straight away. This can't be unsent."
        onClose={() => (busy ? undefined : setConfirming(false))}
        footer={
          <div className="flex justify-end gap-2">
            <Button variant="secondary" disabled={busy} onClick={() => setConfirming(false)}>
              Not now
            </Button>
            <Button disabled={busy} onClick={send} className="gap-2">
              <Send className="h-4 w-4" />
              {busy ? "Sending..." : `Raise and send ${chosen.length}`}
            </Button>
          </div>
        }
      >
        <div className="space-y-3 text-sm">
          <FormError message={error} />
          <p>
            Total {formatTotals(totals)} across {chosen.length} lease{chosen.length === 1 ? "" : "s"}.
          </p>
          {noEmail > 0 && (
            <p className="text-[var(--status-warning-fg)]">
              {noEmail} tenant{noEmail === 1 ? " has" : "s have"} no email address: their invoice{noEmail === 1 ? " is" : "s are"} raised but not emailed.
            </p>
          )}
        </div>
      </Modal>
    </div>
  );
}
