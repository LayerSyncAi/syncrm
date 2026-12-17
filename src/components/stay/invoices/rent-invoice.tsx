"use client";

import * as React from "react";
import { useConvex, useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { Download, FileText, Loader2, Mail } from "lucide-react";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { rentInvoiceDocument } from "../../../../convex/finance/documents";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { Badge } from "@/components/ui/badge";
import { animatedToast } from "@/components/ui/animated-toaster";
import { getErrorMessage } from "@/lib/errors";
import { downloadFinancePdf } from "@/lib/finance/pdf";
import { dateLabel, money } from "@/lib/finance/format";

type StaffInvoice = NonNullable<FunctionReturnType<typeof api.stay.invoices.get>>;
type PortalInvoice = NonNullable<FunctionReturnType<typeof api.portal.tenant.invoice>>;
export type InvoiceData = PortalInvoice & Partial<Pick<StaffInvoice, "deliveries" | "canResend">>;

const STATUS: Record<string, { label: string; variant: "success" | "warning" | "danger" | "neutral" }> = {
  paid: { label: "Paid", variant: "success" },
  part_paid: { label: "Part paid", variant: "warning" },
  unpaid: { label: "Unpaid", variant: "neutral" },
  cancelled: { label: "Cancelled", variant: "danger" },
};

const DELIVERY: Record<string, string> = {
  sent: "Sent",
  failed: "Failed",
  not_sent: "Not sent (email is not set up)",
  bounced: "Bounced",
  complained: "Marked as spam",
};

function timeLabel(at: number): string {
  return new Date(at).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

/** The invoice as the tenant receives it, drawn on screen. */
export function RentInvoiceView({ inv }: { inv: InvoiceData }) {
  const st = STATUS[inv.status] ?? STATUS.unpaid;
  const facts: Array<[string, string]> = [
    ["Issued", dateLabel(inv.issuedOn)],
    ["Due", dateLabel(inv.dueDate)],
    ["Bill to", inv.tenantName],
    ["Property", `${inv.propertyName}, ${inv.unitLabel}`],
    ...(inv.period ? ([["Rent for", inv.period]] as Array<[string, string]>) : []),
  ];
  return (
    <div className="space-y-4 text-sm">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="text-xs text-text-muted">{inv.agency.name}</p>
          <p className="text-lg font-semibold">Invoice {inv.number}</p>
        </div>
        <Badge variant={st.variant}>{st.label}</Badge>
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5">
        {facts.map(([k, v]) => (
          <React.Fragment key={k}>
            <dt className="text-text-muted">{k}</dt>
            <dd className="text-right">{v}</dd>
          </React.Fragment>
        ))}
      </dl>
      <div className="rounded-[12px] border border-border">
        <div className="flex justify-between gap-3 px-3 py-2">
          <span>{inv.description}</span>
          <span className="tabular-nums">{money(inv.amount, inv.currency)}</span>
        </div>
        {inv.paid > 0 && (
          <>
            <div className="flex justify-between gap-3 border-t border-border px-3 py-2 text-text-muted">
              <span>Paid</span>
              <span className="tabular-nums">{money(inv.paid, inv.currency)}</span>
            </div>
            <div className="flex justify-between gap-3 border-t border-border px-3 py-2 font-medium">
              <span>Still to pay</span>
              <span className="tabular-nums">{money(inv.outstanding, inv.currency)}</span>
            </div>
          </>
        )}
      </div>
      {!inv.hasNumber && (
        <p className="text-xs text-text-muted">This invoice was raised before invoice numbers were added. It gets one when numbers are backfilled.</p>
      )}
    </div>
  );
}

function DeliveryLog({ inv }: { inv: InvoiceData }) {
  if (!inv.deliveries) return null;
  return (
    <div className="space-y-2 text-sm">
      <h3 className="font-medium">Emails</h3>
      {inv.deliveries.length === 0 ? (
        <p className="text-text-muted">
          {inv.tenantEmail ? "Not emailed yet." : "Not emailed: the tenant has no email address."}
        </p>
      ) : (
        <ul className="divide-y divide-border rounded-[12px] border border-border">
          {inv.deliveries.map((d, i) => (
            <li key={i} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
              <span>
                {timeLabel(d.at)} to {d.to}
              </span>
              <Badge variant={d.status === "sent" ? "success" : d.status === "not_sent" ? "neutral" : "danger"}>{DELIVERY[d.status]}</Badge>
              {d.error && <span className="w-full text-xs text-[var(--status-danger-fg)]">{d.error}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Download the invoice as the branded PDF. */
export async function downloadRentInvoice(inv: InvoiceData, logoUrl?: string | null) {
  await downloadFinancePdf(rentInvoiceDocument(inv), logoUrl);
}

/**
 * View, download and (for staff) resend one invoice. `mode` picks the query:
 * staff see the delivery log; the tenant portal sees only their invoice.
 */
export function RentInvoiceModal({
  chargeId,
  mode,
  onClose,
}: {
  chargeId: Id<"stayCharges"> | null;
  mode: "staff" | "portal";
  onClose: () => void;
}) {
  const convex = useConvex();
  const staff = useQuery(api.stay.invoices.get, mode === "staff" && chargeId ? { chargeId } : "skip");
  const portal = useQuery(api.portal.tenant.invoice, mode === "portal" && chargeId ? { chargeId } : "skip");
  const resend = useMutation(api.stay.invoices.resend);
  const [busy, setBusy] = React.useState<"pdf" | "email" | null>(null);
  const inv: InvoiceData | undefined = mode === "staff" ? staff : portal;

  const download = async () => {
    if (!inv) return;
    setBusy("pdf");
    try {
      const logo =
        mode === "portal"
          ? (await convex.query(api.portal.context.get, {}).catch(() => null))?.logoUrl
          : (await convex.query(api.branding.get, {}).catch(() => null))?.logoUrl;
      await downloadRentInvoice(inv, logo ?? null);
    } catch (e) {
      animatedToast.error("Could not create the PDF", { description: getErrorMessage(e) });
    } finally {
      setBusy(null);
    }
  };

  const send = async () => {
    if (!chargeId) return;
    setBusy("email");
    try {
      const res = await resend({ chargeId });
      animatedToast.success("Invoice sent", { description: res.to ? `Emailed to ${res.to}` : undefined });
    } catch (e) {
      animatedToast.error("Could not send the invoice", { description: getErrorMessage(e) });
    } finally {
      setBusy(null);
    }
  };

  return (
    <Modal
      open={!!chargeId}
      title={inv ? `Invoice ${inv.number}` : "Invoice"}
      onClose={onClose}
      footer={
        <div className="flex flex-wrap justify-end gap-2">
          {inv?.canResend && (
            <Button variant="secondary" disabled={!!busy} onClick={send} className="gap-2">
              {busy === "email" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Mail className="h-4 w-4" />}
              Resend email
            </Button>
          )}
          <Button disabled={!inv || !!busy} onClick={download} className="gap-2">
            {busy === "pdf" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
            Download PDF
          </Button>
        </div>
      }
    >
      {!inv ? (
        <div className="flex justify-center py-8">
          <Loader2 className="h-5 w-5 animate-spin text-text-muted" />
        </div>
      ) : (
        <div className="space-y-5">
          <RentInvoiceView inv={inv} />
          <DeliveryLog inv={inv} />
        </div>
      )}
    </Modal>
  );
}

/** A small "Invoice" button that opens the invoice. */
export function RentInvoiceButton({ chargeId, mode, label = "Invoice" }: { chargeId: Id<"stayCharges">; mode: "staff" | "portal"; label?: string }) {
  const [open, setOpen] = React.useState(false);
  return (
    <>
      <Button size="sm" variant="ghost" className="gap-1" onClick={() => setOpen(true)} aria-label={`View invoice ${label}`}>
        <FileText className="h-3.5 w-3.5" />
        {label}
      </Button>
      <RentInvoiceModal chargeId={open ? chargeId : null} mode={mode} onClose={() => setOpen(false)} />
    </>
  );
}
