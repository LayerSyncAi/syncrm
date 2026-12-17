"use client";

import * as React from "react";
import Link from "next/link";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { toast } from "sonner";
import { CheckCircle2, ExternalLink, History, MessageCircle, Pencil, Receipt, Trash2, X } from "lucide-react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { buildPlan } from "../../../convex/finance/lib";
import { STATUS_NAMES, initials, isExternal, parseStandNumbers, priceFromType, type StandType } from "../../../convex/dev/lib";
import { capitalOf, generateSchedule, parseDeposit } from "../../../convex/dev/planLib";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { Modal } from "@/components/ui/modal";
import { animatedToast } from "@/components/ui/animated-toaster";
import { getErrorMessage } from "@/lib/errors";
import { whatsAppHref } from "@/lib/phone";
import { Facts, FormError } from "@/components/stay/page-header";
import { addDays, dateLabel, money, parseAmount, type FinCurrency } from "@/lib/finance/format";
import { ModalFooter, PlanPreview, nextMonthSameDay, r2 } from "@/components/sales/modals";
import { cn } from "@/lib/utils";

export type InventoryData = FunctionReturnType<typeof api.dev.inventory.list>;
export type InventoryStand = InventoryData["stands"][number];
export type InventoryDevelopment = InventoryData["development"];
export type StandStatus = InventoryStand["status"];

export const STATUS_LABELS: Record<StandStatus, string> = STATUS_NAMES;

/** Short names for chips and tiles. */
export const SHORT_LABELS: Record<StandStatus, string> = {
  available: "Available",
  reserved: "Reserved",
  sold: "Sold",
  sold_other: "Sold elsewhere",
  held_other: "Held elsewhere",
  withheld: "Withheld",
};

export const TILE_CLASS: Record<StandStatus, string> = {
  available: "border-[var(--status-success-fg)]/40 bg-[var(--status-success-bg)] text-[var(--status-success-fg)]",
  reserved: "border-[var(--status-warning-fg)]/40 bg-[var(--status-warning-bg)] text-[var(--status-warning-fg)]",
  sold: "border-emerald-900 bg-emerald-900 text-white",
  sold_other: "border-gray-500 bg-gray-400 text-white dark:bg-gray-600",
  held_other: "border-gray-300 bg-gray-200 text-gray-700 dark:bg-gray-700 dark:text-gray-100",
  withheld:
    "border-gray-400 text-gray-700 dark:text-gray-200 bg-[repeating-linear-gradient(45deg,rgba(156,163,175,0.35)_0,rgba(156,163,175,0.35)_6px,transparent_6px,transparent_12px)]",
};

/** "USD 25k" for a small tile; the full figure goes in the tooltip. */
export function compactMoney(n: number, currency: string): string {
  const v = n >= 1_000_000 ? `${r2(n / 1_000_000)}m` : n >= 1000 ? `${Math.round(n / 100) / 10}k` : String(r2(n));
  return `${currency} ${v}`;
}

/** The second line on a tile (5.3, 4.5): who has it, or its price and size. */
function tileLine(stand: InventoryStand, currency: FinCurrency): string {
  if (stand.status === "sold") {
    if (!stand.sale) return "Sold";
    const name = stand.sale.buyerName.trim();
    return name.length <= 12 ? name : initials(name);
  }
  if (stand.status === "reserved" && stand.reservedFor) return stand.reservedFor.name;
  if (stand.status === "sold_other" || stand.status === "held_other") return stand.external?.agency || SHORT_LABELS[stand.status];
  const size = stand.sizeSqm ? ` · ${stand.sizeSqm} m²` : "";
  return `${compactMoney(stand.price, currency)}${size}`;
}

/** One stand in the grid, coloured by status. In select mode a tap ticks it. */
export function StandTile({
  stand,
  currency,
  onClick,
  selected,
}: {
  stand: InventoryStand;
  currency: FinCurrency;
  onClick: () => void;
  selected?: boolean;
}) {
  const overdue = !!stand.sale && stand.sale.overdue > 0;
  const tip = [
    `Stand ${stand.number}: ${STATUS_LABELS[stand.status]}`,
    stand.sale ? `${stand.sale.buyerName}, owes ${money(stand.sale.balance, currency)}` : money(stand.price, currency),
    stand.reservedFor ? `For ${stand.reservedFor.name}${stand.reservedFor.until ? ` until ${dateLabel(stand.reservedFor.until)}` : ""}` : "",
    stand.external?.agency ? `By ${stand.external.agency}` : "",
    stand.agentName ? `Agent: ${stand.agentName}` : "",
    stand.sizeSqm ? `${stand.sizeSqm} m²` : "",
    stand.interestedCount ? `${stand.interestedCount} interested${stand.interested.length ? `: ${stand.interested.join(", ")}` : ""}` : "",
  ]
    .filter(Boolean)
    .join("\n");
  return (
    <button
      type="button"
      title={tip}
      onClick={onClick}
      aria-pressed={selected}
      className={cn(
        "relative flex min-h-[56px] flex-col items-center justify-center rounded-[8px] border px-1 py-1.5 text-center transition hover:-translate-y-px hover:shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-600",
        TILE_CLASS[stand.status],
        overdue && "border-2 border-danger",
        selected && "ring-2 ring-primary-600 ring-offset-2 ring-offset-[var(--background)]"
      )}
    >
      {overdue && <span className="absolute right-1 top-1 h-2 w-2 rounded-full bg-danger" aria-label="Overdue" />}
      {selected && <CheckCircle2 className="absolute left-1 top-1 h-3.5 w-3.5 text-primary-600" aria-hidden />}
      {stand.interestedCount > 0 && stand.status !== "sold" && (
        <span className="absolute bottom-1 right-1 rounded-full bg-primary-600 px-1 text-[10px] font-semibold leading-4 text-white" aria-label={`${stand.interestedCount} interested`}>
          {stand.interestedCount}
        </span>
      )}
      <span className="max-w-full truncate text-sm font-semibold">{stand.number}</span>
      <span className="max-w-full truncate text-[11px] opacity-80">{tileLine(stand, currency)}</span>
    </button>
  );
}

// ── Toast with a follow-up action ────────────────────────────────────

type ToastAction = { label: string; onClick: () => void };

export function actionToast(title: string, description: string, action: ToastAction, secondary?: ToastAction) {
  toast.custom(
    (id) => (
      <div className="flex w-[356px] max-w-[calc(100vw-32px)] items-start gap-3 rounded-[10px] border border-l-[3px] border-border-strong border-l-green-500 bg-card-bg px-3.5 py-3 shadow-[0_6px_20px_rgba(0,0,0,0.12)]">
        <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-green-500" />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium text-text">{title}</p>
          <p className="text-xs text-text-muted">{description}</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <Button
              size="sm"
              onClick={() => {
                toast.dismiss(id);
                action.onClick();
              }}
            >
              {action.label}
            </Button>
            {secondary && (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => {
                  toast.dismiss(id);
                  secondary.onClick();
                }}
              >
                {secondary.label}
              </Button>
            )}
          </div>
        </div>
        <button type="button" className="shrink-0 rounded p-0.5 text-text-muted hover:bg-border hover:text-text" onClick={() => toast.dismiss(id)} aria-label="Close">
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    ),
    { duration: 12000 }
  );
}

// ── Stand panel ──────────────────────────────────────────────────────

export type SoldSale = {
  _id: Id<"finStands">;
  buyerName: string;
  buyerEmail: string;
  buyerPhone: string;
  paidToDate: number;
  balance: number;
  overdue: number;
  nextDueDate: string | null;
  nextDueAmount: number | null;
  status: "active" | "paid" | "cancelled";
};

export type SoldInfo = { saleId: Id<"finStands">; buyerName: string; buyerEmail: string; price: number; firstPayment: number };

/** Who the stand is for, kept when switching between Reserve and Sell (5.2). */
type BuyerDraft = { name: string; phone: string; email: string; contactId?: Id<"contacts"> };

const EVENT_LABELS: Record<string, string> = {
  added: "Added",
  reserved: "Reserved",
  released: "Released",
  sold: "Sold",
  sale_cancelled: "Sale cancelled",
  status: "Status changed",
  price: "Price changed",
  edited: "Edited",
  confirmed: "Checked with developer",
};

function statusName(v: string): string {
  return (STATUS_NAMES as Record<string, string>)[v] ?? v;
}

/** Who did what on the stand (2.3), newest first. */
function StandHistory({ standId }: { standId: Id<"devStands"> }) {
  const events = useQuery(api.dev.events.history, { standId });
  if (events === undefined) return <p className="text-xs text-text-muted">Loading history...</p>;
  if (!events.length) return <p className="text-xs text-text-muted">No history yet.</p>;
  return (
    <ol className="max-h-48 space-y-2 overflow-y-auto text-sm">
      {events.map((e) => (
        <li key={e._id} className="border-l-2 border-border pl-3">
          <p>
            <span className="font-medium">{EVENT_LABELS[e.kind] ?? e.kind}</span>
            {e.from || e.to ? (
              <span className="text-text-muted">
                {" "}
                {e.kind === "status" || e.kind === "sold" || e.kind === "released" || e.kind === "reserved" || e.kind === "sale_cancelled"
                  ? [e.from && statusName(e.from), e.to && statusName(e.to)].filter(Boolean).join(" to ")
                  : [e.from, e.to].filter(Boolean).join(" to ")}
              </span>
            ) : null}
          </p>
          {e.note && <p className="text-xs text-text-muted">{e.note}</p>}
          <p className="text-xs text-text-muted">
            {e.userName} · {new Date(e.at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}
          </p>
        </li>
      ))}
    </ol>
  );
}

/**
 * Ask the developer about one stand on WhatsApp with a ready message, then
 * record what they said (2.4). No WhatsApp integration: a wa.me link.
 */
function DeveloperCheck({ stand, development }: { stand: InventoryStand; development: InventoryDevelopment }) {
  const record = useMutation(api.dev.inventory.recordDeveloperAnswer);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const href = whatsAppHref(development.developerPhone);
  const text = `Hi, is stand ${stand.number} in ${development.name} still available?`;
  const answer = async (available: boolean) => {
    setBusy(true);
    setError(null);
    try {
      await record({ standId: stand._id, available });
      animatedToast.success(available ? `Stand ${stand.number} confirmed available` : `Stand ${stand.number} marked sold by another agency`);
    } catch (e) {
      setError(getErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-2 rounded-[10px] border border-border p-3">
      <p className="text-sm font-medium">Confirm with the developer</p>
      <FormError message={error} />
      <div className="flex flex-wrap gap-2">
        {href ? (
          <a href={`${href}?text=${encodeURIComponent(text)}`} target="_blank" rel="noopener noreferrer">
            <Button variant="secondary" size="sm" className="gap-1">
              <MessageCircle className="h-3.5 w-3.5" />
              Ask on WhatsApp
            </Button>
          </a>
        ) : (
          <p className="text-xs text-text-muted">Add the developer&apos;s phone to the development to ask on WhatsApp.</p>
        )}
        <Button variant="ghost" size="sm" onClick={() => answer(true)} disabled={busy}>
          Still available
        </Button>
        <Button variant="ghost" size="sm" onClick={() => answer(false)} disabled={busy}>
          It&apos;s gone
        </Button>
      </div>
    </div>
  );
}

/**
 * Who is interested in the stand (3.2), and open Stand leads that fit it
 * (3.4), each with a WhatsApp button and a ready message.
 */
function StandInterest({ stand, development, canManage }: { stand: InventoryStand; development: InventoryDevelopment; canManage: boolean }) {
  const data = useQuery(api.dev.crm.standLeads, { standId: stand._id });
  const add = useMutation(api.dev.crm.addInterest);
  const remove = useMutation(api.dev.crm.removeInterest);
  const [adding, setAdding] = React.useState(false);
  const [name, setName] = React.useState("");
  const [phone, setPhone] = React.useState("");
  const [note, setNote] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const free = stand.status === "available";
  const text = (who: string) =>
    free
      ? `Hi ${who.split(" ")[0]}, stand ${stand.number} in ${development.name}${stand.sizeSqm ? ` (${stand.sizeSqm} m²)` : ""} is available at ${money(stand.price, development.currency)}. Would you like to reserve it?`
      : `Hi ${who.split(" ")[0]}, about stand ${stand.number} in ${development.name}.`;
  const wa = (who: string, ph: string) => {
    const href = whatsAppHref(ph);
    return href ? (
      <a href={`${href}?text=${encodeURIComponent(text(who))}`} target="_blank" rel="noopener noreferrer" className="rounded p-1 text-primary-ink hover:bg-surface-2" aria-label={`WhatsApp ${who}`}>
        <MessageCircle className="h-4 w-4" />
      </a>
    ) : null;
  };
  const save = async () => {
    setError(null);
    if (!name.trim()) return setError("Enter their name.");
    setBusy(true);
    try {
      await add({ standId: stand._id, name: name.trim(), phone: phone.trim() || undefined, note: note.trim() || undefined });
      setName("");
      setPhone("");
      setNote("");
      setAdding(false);
    } catch (e) {
      setError(getErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  if (data === undefined) return null;
  return (
    <div className="space-y-2 rounded-[10px] border border-border p-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-medium">{data.interested.length ? `${data.interested.length} interested` : "Interested"}</p>
        {!adding && (
          <Button variant="ghost" size="sm" onClick={() => setAdding(true)}>
            Add someone
          </Button>
        )}
      </div>
      {data.interested.map((i) => (
        <div key={i._id} className="flex items-center gap-2 text-sm">
          <span className="min-w-0 flex-1 truncate">
            <span className="font-medium">{i.name}</span>
            <span className="text-text-muted">
              {i.phone ? ` · ${i.phone}` : ""} · {i.agentName}
              {i.note ? ` · ${i.note}` : ""}
            </span>
          </span>
          {wa(i.name, i.phone)}
          {i.canRemove && (
            <button type="button" className="rounded p-1 text-text-muted hover:text-danger" onClick={() => remove({ interestId: i._id }).catch((e) => setError(getErrorMessage(e)))} aria-label={`Remove ${i.name}`}>
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      ))}
      {adding && (
        <div className="space-y-2">
          <FormError message={error} />
          <div className="grid gap-2 sm:grid-cols-3">
            <Input placeholder="Name" value={name} onChange={(e) => setName(e.target.value)} autoFocus aria-label="Name" />
            <Input placeholder="Phone" type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} aria-label="Phone" />
            <Input placeholder="Note (optional)" value={note} onChange={(e) => setNote(e.target.value)} aria-label="Note" />
          </div>
          <div className="flex gap-2">
            <Button size="sm" onClick={save} disabled={busy}>
              {busy ? "Saving..." : "Save"}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setAdding(false)} disabled={busy}>
              Cancel
            </Button>
          </div>
          {data.crm && <p className="text-xs text-text-muted">They also become a SynCRM lead with a Stand interest{canManage ? "" : ", assigned to you"}.</p>}
        </div>
      )}
      {free && data.fitting.length > 0 && (
        <div className="space-y-1 border-t border-border pt-2">
          <p className="text-xs text-text-muted">Leads whose wishes fit this stand</p>
          {data.fitting.map((l) => (
            <div key={l.leadId} className="flex items-center gap-2 text-sm">
              <Link href={`/app/leads/${l.leadId}`} className="min-w-0 flex-1 truncate font-medium hover:underline">
                {l.name}
                <span className="font-normal text-text-muted"> · {l.agentName}</span>
              </Link>
              {wa(l.name, l.phone)}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Everything one stand allows, in one modal. An available stand opens on
 * its details (5.3) with Reserve and Sell; a reserved one with Release and
 * Sell; a sold one with the buyer's position; another agency's with Set
 * available.
 */
export function StandPanel({
  stand,
  sale,
  currency,
  development,
  canManage,
  canRelease,
  userId,
  today,
  onClose,
  onEdit,
  onTakePayment,
  onSold,
  fromLead,
}: {
  stand: InventoryStand;
  sale: SoldSale | null;
  currency: FinCurrency;
  development: InventoryDevelopment;
  canManage: boolean;
  /** The person who reserved it, or a sales manager. */
  canRelease: boolean;
  userId: Id<"users">;
  today: string;
  onClose: () => void;
  onEdit: () => void;
  onTakePayment: () => void;
  onSold: (info: SoldInfo) => void;
  /** Opened from a Won SynCRM deal (3.3): straight to Sell, with the buyer filled in. */
  fromLead?: { leadId: Id<"leads">; name: string; phone: string; email: string; contactId: Id<"contacts"> };
}) {
  const [mode, setMode] = React.useState<"view" | "reserve" | "sell">(fromLead ? "sell" : "view");
  const [draft, setDraft] = React.useState<BuyerDraft>(() =>
    fromLead
      ? { name: fromLead.name, phone: fromLead.phone, email: fromLead.email, contactId: fromLead.contactId }
      : stand.reservedFor
        ? { name: stand.reservedFor.name, phone: stand.reservedFor.phone ?? "", email: "", contactId: stand.reservedFor.contactId }
        : { name: "", phone: "", email: "" }
  );
  const [showHistory, setShowHistory] = React.useState(false);
  const release = useMutation(api.dev.inventory.release);
  const setStatus = useMutation(api.dev.inventory.setStatus);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const c = currency;
  const phase = development.phases.find((p) => p.key === stand.phaseKey);
  const type = development.standTypes.find((t) => t.key === stand.typeKey);
  // Agents sell only stands that are free or held for their own buyer.
  const reservedForMe = stand.status === "reserved" && !!stand.reservedFor && (stand.reservedFor.agentUserId ?? stand.reservedFor.byUserId) === userId;
  const canSell = development.isActive && (stand.status === "available" || (stand.status === "reserved" && (canManage || reservedForMe)));

  const run = async (fn: () => Promise<unknown>, done: string) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      animatedToast.success(done);
      onClose();
    } catch (e) {
      setError(getErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const facts = [
    { label: "Price", value: stand.status === "sold" ? "" : money(stand.price, c) + (stand.premiumPct ? ` (incl. ${stand.premiumPct > 0 ? "+" : ""}${stand.premiumPct}%)` : "") },
    { label: "Size", value: stand.sizeSqm ? `${stand.sizeSqm} m²` : "" },
    { label: "Type", value: type?.name ?? "" },
    { label: "Phase", value: phase?.name ?? "" },
    ...(stand.notes ? [{ label: "Notes", value: stand.notes }] : []),
  ].filter((f) => f.value && f.value !== "-");

  if (mode === "sell") {
    return (
      <SellForm
        stand={stand}
        currency={c}
        today={today}
        development={development}
        canManage={canManage}
        draft={draft}
        setDraft={setDraft}
        leadId={fromLead?.leadId}
        onBack={() => setMode(stand.status === "available" ? "reserve" : "view")}
        backLabel={stand.status === "available" ? "Reserve instead" : "Back"}
        onClose={onClose}
        onSold={onSold}
      />
    );
  }
  if (mode === "reserve") {
    return <ReserveForm stand={stand} today={today} canSell={canSell} draft={draft} setDraft={setDraft} onSell={() => setMode("sell")} onBack={() => setMode("view")} onClose={onClose} />;
  }

  const external = isExternal(stand.status);
  return (
    <Modal
      open
      title={`Stand ${stand.number}`}
      description={`${STATUS_LABELS[stand.status]} · ${development.name}`}
      onClose={onClose}
      footer={
        <div className="flex flex-wrap justify-end gap-2">
          {stand.status === "available" && (
            <>
              <Button variant="secondary" onClick={() => setMode("reserve")}>
                Reserve
              </Button>
              {canSell && <Button onClick={() => setMode("sell")}>Sell</Button>}
            </>
          )}
          {stand.status === "reserved" && (
            <>
              {canRelease && (
                <Button variant="secondary" onClick={() => run(() => release({ standId: stand._id }), `Stand ${stand.number} released`)} disabled={busy}>
                  {busy ? "Releasing..." : "Release"}
                </Button>
              )}
              {canSell && <Button onClick={() => setMode("sell")}>Sell to {stand.reservedFor?.name.split(" ")[0] ?? "buyer"}</Button>}
            </>
          )}
          {external && (
            <Button
              variant="secondary"
              onClick={() => run(() => setStatus({ developmentId: development._id, standIds: [stand._id], status: "available" }), `Stand ${stand.number} is available again`)}
              disabled={busy}
            >
              Set available
            </Button>
          )}
          {stand.status === "sold" && stand.sale && (
            <>
              {canManage && sale?.status === "active" && (
                <Button variant="secondary" className="gap-2" onClick={onTakePayment}>
                  <Receipt className="h-4 w-4" />
                  Take payment
                </Button>
              )}
              <Link href={`/app/dev/buyers/${stand.sale._id}`}>
                <Button className="gap-2">
                  <ExternalLink className="h-4 w-4" />
                  Open buyer account
                </Button>
              </Link>
            </>
          )}
        </div>
      }
    >
      <div className="space-y-4">
        <FormError message={error} />
        {stand.approval?.visible && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[var(--status-warning-bg)] p-3 text-sm text-[var(--status-warning-fg)]">
            <span>{stand.approval.mine ? "Your sale on other terms is waiting for a manager's approval." : "An agent asked to sell this stand on other terms."}</span>
            <Link href="/app/dev#approvals" className="font-medium underline">
              {canManage ? "Review" : "See it"}
            </Link>
          </div>
        )}
        {stand.status === "reserved" && stand.reservedFor && (
          <Facts
            items={[
              { label: "Reserved for", value: stand.reservedFor.name },
              { label: "Phone", value: stand.reservedFor.phone ?? "" },
              { label: "Until", value: stand.reservedFor.until ? dateLabel(stand.reservedFor.until) : "No end date" },
              { label: "Agent", value: stand.agentName },
              ...facts,
            ]}
          />
        )}
        {stand.status === "sold" && (
          <Facts
            items={
              stand.sale
                ? [
                    { label: "Buyer", value: stand.sale.buyerName },
                    { label: "Phone", value: sale?.buyerPhone ?? "" },
                    { label: "Agent", value: stand.agentName },
                    { label: "Paid", value: money(stand.sale.paidToDate, c) },
                    { label: "Balance", value: money(stand.sale.balance, c) },
                    { label: "Overdue", value: <span className={stand.sale.overdue > 0 ? "text-danger" : ""}>{money(stand.sale.overdue, c)}</span> },
                    { label: "Next due", value: sale?.nextDueDate ? `${money(sale.nextDueAmount, c)} on ${dateLabel(sale.nextDueDate)}` : "" },
                    ...facts,
                  ]
                : [{ label: "Agent", value: stand.agentName }, ...facts]
            }
          />
        )}
        {external && (
          <Facts
            items={[
              { label: "Agency", value: stand.external?.agency ?? "" },
              { label: stand.status === "held_other" ? "Held until" : "Date", value: stand.status === "held_other" ? (stand.external?.until ? dateLabel(stand.external.until) : "No end date") : stand.external?.date ? dateLabel(stand.external.date) : "" },
              { label: "Notes", value: stand.external?.notes ?? "" },
              ...facts,
            ]}
          />
        )}
        {stand.status === "available" && (facts.length > 0 ? <Facts items={facts} /> : <p className="text-sm text-text-muted">No details yet.</p>)}
        {stand.status === "available" && <DeveloperCheck stand={stand} development={development} />}
        {stand.status !== "sold" && <StandInterest stand={stand} development={development} canManage={canManage} />}
        <div className="flex flex-wrap items-center gap-2">
          {canManage && (
            <Button variant="ghost" size="sm" className="gap-1" onClick={onEdit}>
              <Pencil className="h-3.5 w-3.5" />
              Edit stand
            </Button>
          )}
          <Button variant="ghost" size="sm" className="gap-1" onClick={() => setShowHistory((v) => !v)}>
            <History className="h-3.5 w-3.5" />
            {showHistory ? "Hide history" : "History"}
          </Button>
        </div>
        {showHistory && <StandHistory standId={stand._id} />}
      </div>
    </Modal>
  );
}

/**
 * The buyer's name searches existing contacts and leads (3.1). Picking one
 * links the sale to them; otherwise a contact is created on save.
 */
function BuyerFields({ draft, setDraft, withEmail, autoFocus }: { draft: BuyerDraft; setDraft: (d: BuyerDraft) => void; withEmail?: boolean; autoFocus?: boolean }) {
  const [q, setQ] = React.useState("");
  React.useEffect(() => {
    const t = setTimeout(() => setQ(draft.contactId ? "" : draft.name.trim()), 300);
    return () => clearTimeout(t);
  }, [draft.name, draft.contactId]);
  const found = useQuery(api.search.global, q.length >= 2 ? { q } : "skip");
  const matches = (found?.contacts ?? []).slice(0, 5);
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <div className="relative space-y-2 sm:col-span-2">
        <Label>Buyer name</Label>
        <Input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value, contactId: undefined })} autoFocus={autoFocus} />
        {draft.contactId ? (
          <p className="text-xs text-text-muted">
            Linked to an existing contact.{" "}
            <button type="button" className="font-medium text-primary-ink hover:underline" onClick={() => setDraft({ ...draft, contactId: undefined })}>
              Unlink
            </button>
          </p>
        ) : matches.length > 0 ? (
          <div className="rounded-[10px] border border-border text-sm">
            <p className="px-3 pt-2 text-xs text-text-muted">Already in your contacts?</p>
            {matches.map((m) => (
              <button
                key={m._id}
                type="button"
                className="block w-full px-3 py-1.5 text-left hover:bg-surface-2"
                onClick={() => setDraft({ ...draft, name: m.name, contactId: m._id as Id<"contacts">, phone: draft.phone || m.detail.split(" · ").find((x) => /\d{6,}/.test(x.replace(/\D/g, ""))) || "" })}
              >
                <span className="font-medium">{m.name}</span>
                {m.detail && <span className="text-text-muted"> · {m.detail}</span>}
              </button>
            ))}
          </div>
        ) : null}
      </div>
      <div className="space-y-2">
        <Label>Phone{withEmail ? "" : " (optional)"}</Label>
        <Input type="tel" value={draft.phone} onChange={(e) => setDraft({ ...draft, phone: e.target.value })} />
      </div>
      {withEmail && (
        <div className="space-y-2">
          <Label>Email</Label>
          <Input type="email" value={draft.email} onChange={(e) => setDraft({ ...draft, email: e.target.value })} />
        </div>
      )}
    </div>
  );
}

function ReserveForm({
  stand,
  today,
  canSell,
  draft,
  setDraft,
  onSell,
  onBack,
  onClose,
}: {
  stand: InventoryStand;
  today: string;
  canSell: boolean;
  draft: BuyerDraft;
  setDraft: (d: BuyerDraft) => void;
  onSell: () => void;
  onBack: () => void;
  onClose: () => void;
}) {
  const reserve = useMutation(api.dev.inventory.reserve);
  const [until, setUntil] = React.useState(addDays(today, 7));
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const name = draft.name.trim();

  const submit = async () => {
    setError(null);
    if (!name) return setError("Who is it reserved for?");
    setBusy(true);
    try {
      await reserve({ standId: stand._id, name, phone: draft.phone.trim() || undefined, until: until || undefined, contactId: draft.contactId });
      animatedToast.success(`Stand ${stand.number} reserved`, { description: `For ${name}${until ? ` until ${dateLabel(until)}` : ""}` });
      onClose();
    } catch (e) {
      setError(getErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      title={`Reserve stand ${stand.number}`}
      description="Hold it for someone. It is released on its own after the date."
      onClose={onClose}
      footer={
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="ghost" onClick={onBack} disabled={busy}>
            Back
          </Button>
          {canSell && (
            <Button variant="ghost" onClick={onSell} disabled={busy}>
              Sell instead
            </Button>
          )}
          <Button onClick={submit} disabled={busy}>
            {busy ? "Saving..." : "Reserve"}
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        <FormError message={error} />
        <BuyerFields draft={draft} setDraft={setDraft} autoFocus={!draft.name} />
        <div className="space-y-2 sm:w-1/2">
          <Label>Until (optional)</Label>
          <Input type="date" min={today} value={until} onChange={(e) => setUntil(e.target.value)} />
        </div>
      </div>
    </Modal>
  );
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

type EditRow = { label: string; dueDate: string; amount: string; kind: "plan" | "fee"; interest?: number };

/**
 * Sell a stand. With saved plans (1.2) the form opens on the development's
 * plan and fills in the deposit, fees, interest and schedule; the agent can
 * pick the term within the plan's range or pay in full. Without plans it is
 * an even plan: a deposit (amount or "25%"), then monthly payments.
 *
 * A sales manager can change the price, choose the agent and switch on
 * "Edit rows" to adjust the schedule by hand; the rows must pay off the price.
 */
function SellForm({
  stand,
  currency,
  today,
  development,
  canManage,
  draft,
  setDraft,
  leadId,
  onBack,
  backLabel,
  onClose,
  onSold,
}: {
  stand: InventoryStand;
  currency: FinCurrency;
  today: string;
  development: InventoryDevelopment;
  canManage: boolean;
  draft: BuyerDraft;
  setDraft: (d: BuyerDraft) => void;
  leadId?: Id<"leads">;
  onBack: () => void;
  backLabel: string;
  onClose: () => void;
  onSold: (info: SoldInfo) => void;
}) {
  const sell = useMutation(api.dev.inventory.sell);
  const requestApproval = useMutation(api.dev.inventory.requestSaleApproval);
  const plans = useQuery(api.dev.plans.list, { developmentId: development._id });
  const people = useQuery(api.users.listForAssignment, canManage ? {} : "skip");
  const c = currency;
  const [planId, setPlanId] = React.useState<string>("");
  const [planTouched, setPlanTouched] = React.useState(false);
  const [months, setMonths] = React.useState<string>("");
  const [payInFull, setPayInFull] = React.useState(false);
  const [agentId, setAgentId] = React.useState<string>("");
  const [price, setPrice] = React.useState(String(stand.price));
  const [deposit, setDeposit] = React.useState("10%");
  const [depositDue, setDepositDue] = React.useState(today);
  const [count, setCount] = React.useState("12");
  const [firstDue, setFirstDue] = React.useState(nextMonthSameDay(today));
  const [editPlan, setEditPlan] = React.useState(false);
  const [editRows, setEditRows] = React.useState(false);
  const [rows, setRows] = React.useState<EditRow[]>([]);
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [approvalNote, setApprovalNote] = React.useState("");

  // Start on the development's plan, or the first one offered.
  React.useEffect(() => {
    if (planTouched || !plans || planId) return;
    const first = plans.find((p) => p.isDefault) ?? plans[0];
    if (first) {
      setPlanId(first._id);
      setMonths(String(first.terms.months));
    }
  }, [plans, planId, planTouched]);
  const plan = plans?.find((p) => p._id === planId);
  const terms = plan?.terms;

  const p = canManage ? parseAmount(price) : stand.price;
  const n = parseInt(months || count, 10);
  let generated: { rows: Array<{ label: string; dueDate: string; amount: number; kind: "plan" | "fee"; interest?: number }>; price: number; monthly: number; totalInterest: number; totalFees: number; total: number } | null = null;
  let planError: string | null = null;
  if (terms) {
    try {
      generated = DATE_RE.test(depositDue) && DATE_RE.test(firstDue) && p > 0 ? generateSchedule(p, terms, { start: depositDue, firstDue, months: Number.isFinite(n) ? n : terms.months, payInFull }) : null;
    } catch (e) {
      planError = getErrorMessage(e);
    }
  } else {
    const dep = parseDeposit(deposit, p);
    if (dep === null) planError = "Enter the deposit as an amount or a %, like 25%.";
    else if (p > 0 && dep <= p && n >= 0 && DATE_RE.test(firstDue) && (dep === 0 || DATE_RE.test(depositDue))) {
      const r = buildPlan(p, dep, depositDue, n, firstDue).map((x) => ({ ...x, kind: "plan" as const }));
      generated = { rows: r, price: p, monthly: r.find((x) => x.label !== "Deposit")?.amount ?? 0, totalInterest: 0, totalFees: 0, total: r2(r.reduce((a, x) => a + x.amount, 0)) };
    }
  }
  const rangeMin = terms?.monthsMin;
  const rangeMax = terms?.monthsMax;
  const monthChoices = terms && rangeMin !== undefined && rangeMax !== undefined ? Array.from({ length: rangeMax - rangeMin + 1 }, (_, i) => rangeMin + i).filter((m) => m === rangeMin || m === rangeMax || m % 6 === 0 || m === terms.months) : null;

  const startEditRows = () => {
    setRows((generated?.rows ?? []).map((r) => ({ label: r.label, dueDate: r.dueDate, amount: String(r.amount), kind: r.kind, interest: r.interest })));
    setEditRows(true);
  };
  const typedRows = rows.map((r) => ({ label: r.label, dueDate: r.dueDate, amount: parseAmount(r.amount), kind: r.kind, ...(r.interest ? { interest: r.interest } : {}) }));
  const typedCapital = capitalOf(typedRows);
  const salePrice = editRows ? (terms ? typedCapital : p) : generated?.price ?? p;
  // An agent changing the plan's numbers (own rows, a deposit more than a
  // month out) sends the sale to a manager instead of selling (1.2).
  const daysOut = Math.abs(Math.round((Date.parse(`${depositDue}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000));
  const needsApproval = !canManage && (editRows || (DATE_RE.test(depositDue) && daysOut > 31));

  const submit = async () => {
    setError(null);
    if (!draft.name.trim()) return setError("Enter the buyer's name.");
    if (!(p > 0)) return setError("Enter the price.");
    if (editRows) {
      if (typedRows.some((r) => !DATE_RE.test(r.dueDate) || !(r.amount > 0))) return setError("Each row needs a date and an amount.");
      if (!terms && typedCapital !== r2(p)) return setError(`The rows add up to ${money(typedCapital, c)}, not the price ${money(p, c)}.`);
    } else if (!generated || !generated.rows.length) {
      setEditPlan(true);
      return setError(planError ?? "Check the deposit, number of payments and dates.");
    }
    setBusy(true);
    if (needsApproval) {
      try {
        await requestApproval({
          standId: stand._id,
          buyerContactId: draft.contactId,
          buyerName: draft.name.trim(),
          buyerPhone: draft.phone.trim() || undefined,
          buyerEmail: draft.email.trim() || undefined,
          leadId,
          planId: terms ? (planId as Id<"devPlans">) : undefined,
          planOptions: terms && !editRows ? { start: depositDue, firstDue, months: Number.isFinite(n) ? n : undefined, payInFull } : undefined,
          schedule: editRows ? typedRows : undefined,
          note: approvalNote.trim() || undefined,
        });
        animatedToast.success("Sent for approval", { description: `A sales manager will look at it. Stand ${stand.number} is held for ${draft.name.trim()} meanwhile.` });
        onClose();
      } catch (e) {
        setError(getErrorMessage(e));
      } finally {
        setBusy(false);
      }
      return;
    }
    try {
      const saleId = await sell({
        standId: stand._id,
        buyerContactId: draft.contactId,
        buyerName: draft.name.trim(),
        buyerPhone: draft.phone.trim() || undefined,
        buyerEmail: draft.email.trim() || undefined,
        agentUserId: agentId ? (agentId as Id<"users">) : undefined,
        leadId,
        price: canManage && p !== stand.price && !(editRows && terms) ? p : undefined,
        planId: terms ? (planId as Id<"devPlans">) : undefined,
        planOptions: terms && !editRows ? { start: depositDue, firstDue, months: Number.isFinite(n) ? n : undefined, payInFull } : undefined,
        plan: !terms && !editRows ? { deposit: parseDeposit(deposit, p) ?? 0, depositDue, count: n, firstDue } : undefined,
        schedule: editRows ? typedRows : undefined,
      });
      const shown = editRows ? typedRows : generated?.rows ?? [];
      onSold({ saleId, buyerName: draft.name.trim(), buyerEmail: draft.email.trim(), price: salePrice, firstPayment: shown[0]?.amount ?? 0 });
      onClose();
    } catch (e) {
      setError(getErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const summary = generated
    ? payInFull
      ? `One payment of ${money(generated.total, c)} on ${dateLabel(depositDue)}.`
      : `${generated.rows[0] ? `${money(generated.rows[0].amount, c)} on ${dateLabel(generated.rows[0].dueDate)}, then ` : ""}${n} monthly ${n === 1 ? "payment" : "payments"} of about ${money(generated.monthly, c)}.${generated.totalInterest > 0 ? ` Interest ${money(generated.totalInterest, c)}.` : ""}${generated.totalFees > 0 ? ` Fees ${money(generated.totalFees, c)}.` : ""}`
    : planError ?? "Set the plan.";

  return (
    <Modal
      open
      title={`Sell stand ${stand.number}`}
      description="The buyer is added to your contacts and gets reminders before each payment."
      onClose={onClose}
      footer={
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="ghost" onClick={onBack} disabled={busy}>
            {backLabel}
          </Button>
          <Button onClick={submit} disabled={busy}>
            {needsApproval ? (busy ? "Sending..." : "Send for approval") : busy ? "Selling..." : `Sell for ${money(salePrice > 0 ? salePrice : 0, c)}`}
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        <FormError message={error} />
        {!canManage && plans && plans.length === 0 && (
          <p className="rounded-lg bg-[var(--status-warning-bg)] p-3 text-sm text-[var(--status-warning-fg)]">
            There is no payment plan for this development yet. Ask a sales manager to add one, or to make this sale.
          </p>
        )}
        {plans && plans.length > 0 && (
          <div className="space-y-2">
            <Label>Payment plan</Label>
            <Select
              value={planId}
              onChange={(e) => {
                setPlanTouched(true);
                setPlanId(e.target.value);
                setEditRows(false);
                const np = plans.find((x) => x._id === e.target.value);
                setMonths(np ? String(np.terms.months) : "");
              }}
            >
              {plans.map((x) => (
                <option key={x._id} value={x._id}>
                  {x.terms.name}
                </option>
              ))}
              {canManage && <option value="">No saved plan: deposit and monthly payments</option>}
            </Select>
            {plan && <p className="text-xs text-text-muted">{plan.summary}</p>}
          </div>
        )}
        <BuyerFields draft={draft} setDraft={setDraft} withEmail autoFocus={!draft.name} />
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-2">
            <Label>Price ({c})</Label>
            <Input inputMode="decimal" value={canManage ? price : String(stand.price)} disabled={!canManage || (editRows && !!terms)} onChange={(e) => setPrice(e.target.value)} />
          </div>
          {!terms && (
            <div className="space-y-2">
              <Label>Deposit ({c} or %)</Label>
              <Input value={deposit} onChange={(e) => setDeposit(e.target.value)} placeholder="2500 or 25%" />
            </div>
          )}
          {terms && monthChoices && !payInFull && (
            <div className="space-y-2">
              <Label>Months</Label>
              <Select value={months} onChange={(e) => setMonths(e.target.value)}>
                {monthChoices.map((m) => (
                  <option key={m} value={m}>
                    {m} months
                  </option>
                ))}
              </Select>
            </div>
          )}
          {canManage && people && (
            <div className="space-y-2">
              <Label>Agent</Label>
              <Select value={agentId} onChange={(e) => setAgentId(e.target.value)}>
                <option value="">Me</option>
                {people.map((u) => (
                  <option key={u._id} value={u._id}>
                    {u.name}
                  </option>
                ))}
              </Select>
            </div>
          )}
        </div>
        {terms?.cashDiscountPct ? (
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={payInFull} onChange={(e) => setPayInFull(e.target.checked)} />
            Paying in full ({terms.cashDiscountPct}% off)
          </label>
        ) : null}

        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
            <p className={cn("text-text-muted", planError && "text-danger")}>{editRows ? `The rows pay off ${money(salePrice, c)}.` : summary}</p>
            <div className="flex gap-3">
              <button type="button" className="text-sm font-medium text-primary-ink hover:underline" onClick={() => setEditPlan((v) => !v)}>
                {editPlan ? "Hide dates" : "Change dates"}
              </button>
              {(canManage || terms) && (
                <button type="button" className="text-sm font-medium text-primary-ink hover:underline" onClick={() => (editRows ? setEditRows(false) : startEditRows())}>
                  {editRows ? "Use the plan" : "Edit rows"}
                </button>
              )}
            </div>
          </div>
          {editPlan && !editRows && (
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="space-y-2">
                <Label>{payInFull ? "Payment due" : "Deposit due"}</Label>
                <Input type="date" value={depositDue} onChange={(e) => setDepositDue(e.target.value)} />
              </div>
              {!terms && (
                <div className="space-y-2">
                  <Label>Monthly payments</Label>
                  <Input inputMode="numeric" value={count} onChange={(e) => setCount(e.target.value)} />
                </div>
              )}
              {!payInFull && (
                <div className="space-y-2">
                  <Label>First monthly payment</Label>
                  <Input type="date" value={firstDue} onChange={(e) => setFirstDue(e.target.value)} />
                </div>
              )}
            </div>
          )}
          {editRows ? (
            <div className="max-h-64 space-y-1 overflow-y-auto rounded-[10px] border border-border p-2">
              {rows.map((r, i) => (
                <div key={i} className="grid grid-cols-[1fr_auto_7rem_auto] items-center gap-2">
                  <Input value={r.label} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))} aria-label="Label" />
                  <Input type="date" value={r.dueDate} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, dueDate: e.target.value } : x)))} aria-label="Due" />
                  <Input inputMode="decimal" value={r.amount} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, amount: e.target.value } : x)))} aria-label="Amount" />
                  <button type="button" className="rounded p-1 text-text-muted hover:text-danger" onClick={() => setRows(rows.filter((_, j) => j !== i))} aria-label="Remove row">
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              ))}
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setRows([...rows, { label: `Instalment ${rows.length + 1}`, dueDate: rows[rows.length - 1]?.dueDate ?? firstDue, amount: "", kind: "plan" }])}
              >
                Add a row
              </Button>
            </div>
          ) : (
            <PlanPreview rows={generated?.rows ?? []} currency={c} />
          )}
        </div>
        {needsApproval && (
          <div className="space-y-2 rounded-lg bg-[var(--status-warning-bg)] p-3 text-sm text-[var(--status-warning-fg)]">
            <p>These are not the plan&apos;s numbers, so a sales manager approves the sale first. The stand is held for the buyer meanwhile.</p>
            <Input value={approvalNote} onChange={(e) => setApprovalNote(e.target.value)} placeholder="Why the buyer needs these terms (optional)" />
          </div>
        )}
      </div>
    </Modal>
  );
}

// ── Add and edit stands ──────────────────────────────────────────────

export function AddStandsModal({
  developmentId,
  currency,
  defaultPrice,
  phases = [],
  standTypes = [],
  onClose,
}: {
  developmentId: Id<"finDevelopments">;
  currency: FinCurrency;
  /** The development's usual price, so adding stands takes one field. */
  defaultPrice?: number;
  phases?: Array<{ key: string; name: string }>;
  standTypes?: StandType[];
  onClose: () => void;
}) {
  const add = useMutation(api.dev.inventory.add);
  const [numbers, setNumbers] = React.useState("");
  const [price, setPrice] = React.useState(defaultPrice ? String(defaultPrice) : "");
  const [size, setSize] = React.useState("");
  const [phaseKey, setPhaseKey] = React.useState("");
  const [typeKey, setTypeKey] = React.useState(standTypes[0]?.key ?? "");
  const type = standTypes.find((t) => t.key === typeKey);
  const typePrice = priceFromType(type, size.trim() ? parseAmount(size) : undefined);
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const parsed = numbers.trim() ? parseStandNumbers(numbers) : null;
  const count = parsed && "numbers" in parsed ? parsed.numbers.length : 0;

  const submit = async () => {
    setError(null);
    if (!parsed) return setError("Enter the stand numbers.");
    if ("error" in parsed) return setError(parsed.error);
    const p = typePrice ?? parseAmount(price);
    if (!(p > 0)) return setError(type ? `${type.name} has no price for this size. Enter the price or the size.` : "Enter the price.");
    const s = size.trim() ? parseAmount(size) : undefined;
    if (s !== undefined && !(s > 0)) return setError("Size must be more than zero.");
    setBusy(true);
    try {
      const res = await add({ developmentId, numbers, price: typePrice === undefined ? p : undefined, sizeSqm: s, phaseKey: phaseKey || undefined, typeKey: typeKey || undefined });
      animatedToast.success(`${res.added} ${res.added === 1 ? "stand" : "stands"} added`, {
        description: res.skipped.length ? `Already there, left as they were: ${res.skipped.slice(0, 8).join(", ")}${res.skipped.length > 8 ? "..." : ""}` : `At ${money(p, currency)} each`,
      });
      onClose();
    } catch (e) {
      setError(getErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      title="Add stands"
      description="Type ranges and single numbers. Numbers already in the development are skipped."
      onClose={onClose}
      footer={<ModalFooter busy={busy} onClose={onClose} onSubmit={submit} label={count ? `Add ${count} ${count === 1 ? "stand" : "stands"}` : "Add stands"} disabled={!count} />}
    >
      <div className="space-y-4">
        <FormError message={error} />
        <div className="space-y-2">
          <Label>Stand numbers</Label>
          <Input value={numbers} onChange={(e) => setNumbers(e.target.value)} placeholder="1-40, A1-A12" autoFocus />
          <p className={cn("text-xs", parsed && "error" in parsed ? "text-danger" : "text-text-muted")}>
            {!parsed
              ? "For example 1-40, A1-A12 or 7, 9, 12a."
              : "error" in parsed
                ? parsed.error
                : `${count} ${count === 1 ? "stand" : "stands"}: ${parsed.numbers.slice(0, 6).join(", ")}${count > 6 ? ` ... ${parsed.numbers[count - 1]}` : ""}`}
          </p>
        </div>
        {(standTypes.length > 0 || phases.length > 0) && (
          <div className="grid gap-3 sm:grid-cols-2">
            {standTypes.length > 0 && (
              <div className="space-y-2">
                <Label>Stand type</Label>
                <Select value={typeKey} onChange={(e) => setTypeKey(e.target.value)}>
                  {standTypes.map((t) => (
                    <option key={t.key} value={t.key}>
                      {t.name}
                    </option>
                  ))}
                  <option value="">No type</option>
                </Select>
              </div>
            )}
            {phases.length > 0 && (
              <div className="space-y-2">
                <Label>Phase</Label>
                <Select value={phaseKey} onChange={(e) => setPhaseKey(e.target.value)}>
                  <option value="">No phase</option>
                  {phases.map((x) => (
                    <option key={x.key} value={x.key}>
                      {x.name}
                    </option>
                  ))}
                </Select>
              </div>
            )}
          </div>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-2">
            <Label>Size in m²{typePrice === undefined && type ? "" : " (optional)"}</Label>
            <Input inputMode="decimal" value={size} onChange={(e) => setSize(e.target.value)} />
          </div>
          <div className="space-y-2">
            <Label>Price each ({currency})</Label>
            {typePrice !== undefined ? (
              <Input value={money(typePrice, currency)} disabled />
            ) : (
              // Typing replaces the suggested price instead of adding to it (5.2).
              <Input inputMode="decimal" value={price} onFocus={(e) => e.currentTarget.select()} onChange={(e) => setPrice(e.target.value)} />
            )}
          </div>
        </div>
        <p className="text-xs text-text-muted">{typePrice !== undefined ? `Priced from ${type?.name}.` : "You can change the price of any stand later."}</p>
      </div>
    </Modal>
  );
}

export function EditStandModal({
  stand,
  currency,
  phases = [],
  standTypes = [],
  onClose,
}: {
  stand: InventoryStand;
  currency: FinCurrency;
  phases?: Array<{ key: string; name: string }>;
  standTypes?: StandType[];
  onClose: () => void;
}) {
  const update = useMutation(api.dev.inventory.update);
  const remove = useMutation(api.dev.inventory.remove);
  const sold = stand.status === "sold";
  const [number, setNumber] = React.useState(stand.number);
  const [price, setPrice] = React.useState(String(stand.price));
  const [size, setSize] = React.useState(stand.sizeSqm ? String(stand.sizeSqm) : "");
  const [notes, setNotes] = React.useState(stand.notes);
  const [phaseKey, setPhaseKey] = React.useState(stand.phaseKey ?? "");
  const [typeKey, setTypeKey] = React.useState(stand.typeKey ?? "");
  const [premium, setPremium] = React.useState(stand.premiumPct ? String(stand.premiumPct) : "");
  const [confirmRemove, setConfirmRemove] = React.useState(false);
  const type = standTypes.find((t) => t.key === typeKey);
  const typePrice = sold ? undefined : priceFromType(type, size.trim() ? parseAmount(size) : undefined, premium.trim() ? parseAmount(premium) : 0);
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  const submit = async () => {
    setError(null);
    const p = parseAmount(price);
    if (!sold && !(p > 0)) return setError("Enter the price.");
    const s = size.trim() ? parseAmount(size) : null;
    if (s !== null && !(s > 0)) return setError("Size must be more than zero.");
    const prem = premium.trim() ? parseAmount(premium) : null;
    setBusy(true);
    try {
      await update({
        standId: stand._id,
        number: !sold && number.trim() !== stand.number ? number.trim() : undefined,
        price: !sold && typePrice === undefined && p !== stand.price ? p : undefined,
        sizeSqm: s,
        notes,
        phaseKey: phaseKey || null,
        typeKey: typeKey || null,
        premiumPct: prem,
      });
      animatedToast.success(`Stand ${number.trim() || stand.number} saved`);
      onClose();
    } catch (e) {
      setError(getErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const doRemove = async () => {
    if (!confirmRemove) return setConfirmRemove(true);
    setBusy(true);
    setError(null);
    try {
      await remove({ standId: stand._id });
      animatedToast.success(`Stand ${stand.number} removed`);
      onClose();
    } catch (e) {
      setError(getErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      title={`Edit stand ${stand.number}`}
      description={sold ? "A sold stand keeps its number and price. Change the price on the sale." : undefined}
      onClose={onClose}
      footer={
        <div className="flex flex-wrap items-center justify-between gap-2">
          {!sold ? (
            <Button variant={confirmRemove ? "destructive" : "ghost"} className="gap-1" onClick={doRemove} disabled={busy}>
              <Trash2 className="h-4 w-4" />
              {confirmRemove ? "Remove for good" : "Remove stand"}
            </Button>
          ) : (
            <span />
          )}
          <div className="flex gap-2">
            <Button variant="secondary" onClick={onClose} disabled={busy}>
              Cancel
            </Button>
            <Button onClick={submit} disabled={busy}>
              {busy ? "Saving..." : "Save"}
            </Button>
          </div>
        </div>
      }
    >
      <div className="space-y-4">
        <FormError message={error} />
        <div className="grid gap-3 sm:grid-cols-3">
          <div className="space-y-2">
            <Label>Number</Label>
            <Input value={number} disabled={sold} onChange={(e) => setNumber(e.target.value)} />
          </div>
          <div className="space-y-2">
            <Label>Price ({currency})</Label>
            <Input inputMode="decimal" value={typePrice !== undefined ? String(typePrice) : price} disabled={sold || typePrice !== undefined} onFocus={(e) => e.currentTarget.select()} onChange={(e) => setPrice(e.target.value)} />
          </div>
          <div className="space-y-2">
            <Label>Size in m²</Label>
            <Input inputMode="decimal" value={size} onChange={(e) => setSize(e.target.value)} />
          </div>
        </div>
        {(standTypes.length > 0 || phases.length > 0) && (
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="space-y-2">
              <Label>Stand type</Label>
              <Select value={typeKey} onChange={(e) => setTypeKey(e.target.value)}>
                <option value="">No type</option>
                {standTypes.map((t) => (
                  <option key={t.key} value={t.key}>
                    {t.name}
                  </option>
                ))}
              </Select>
            </div>
            <div className="space-y-2">
              <Label>Phase</Label>
              <Select value={phaseKey} onChange={(e) => setPhaseKey(e.target.value)}>
                <option value="">No phase</option>
                {phases.map((x) => (
                  <option key={x.key} value={x.key}>
                    {x.name}
                  </option>
                ))}
              </Select>
            </div>
            <div className="space-y-2">
              <Label>Premium %</Label>
              <Input inputMode="decimal" value={premium} placeholder="5 for a corner" onChange={(e) => setPremium(e.target.value)} />
            </div>
          </div>
        )}
        <div className="space-y-2">
          <Label>Notes</Label>
          <Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Corner stand, near the gate" />
        </div>
        {confirmRemove && <p className="text-sm text-danger">Click Remove for good to delete stand {stand.number}.</p>}
      </div>
    </Modal>
  );
}
