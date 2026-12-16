"use client";

import * as React from "react";
import { useParams, usePathname, useRouter, useSearchParams } from "next/navigation";
import { useQuery } from "convex/react";
import { useMutation } from "convex/react";
import { Building2, CheckSquare, Clock, Download, FileUp, Grid3x3, Layers, MessageCircle, Pencil, Percent, Plus, Search, SlidersHorizontal, X } from "lucide-react";
import { api } from "../../../../../../convex/_generated/api";
import { isExternal, matchStandNumbers } from "../../../../../../convex/dev/lib";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ListSkeleton } from "@/components/ui/list-skeleton";
import { EmptyState } from "@/components/ui/empty-state";
import { Section, StatTile, StayPageHeader } from "@/components/stay/page-header";
import { DevelopmentModal, InterestModal, StandMoneyModal, type MoneySale } from "@/components/sales/modals";
import { InventoryBar, ModuleHint, useSalesFinance } from "@/components/sales/shared";
import {
  AddStandsModal,
  EditStandModal,
  SHORT_LABELS,
  StandPanel,
  StandTile,
  actionToast,
  type SoldSale,
  type StandStatus,
} from "@/components/dev/inventory";
import { BulkPriceModal, BulkStatusModal, SetupModal } from "@/components/dev/bulk";
import { UploadStandsModal, UploadsList } from "@/components/dev/upload";
import { whatsAppHref } from "@/lib/phone";
import type { Id } from "../../../../../../convex/_generated/dataModel";
import { Select } from "@/components/ui/select";
import { animatedToast } from "@/components/ui/animated-toaster";
import { getErrorMessage } from "@/lib/errors";
import { exportStandsXlsx } from "@/lib/dev/export";
import { money, parseAmount } from "@/lib/finance/format";
import { cn } from "@/lib/utils";

type Filter = "all" | StandStatus;

const CHIP_ACTIVE: Record<Filter, string> = {
  all: "border-primary-600 bg-primary-600 text-primary-foreground",
  available: "border-[var(--status-success-fg)] bg-[var(--status-success-bg)] text-[var(--status-success-fg)]",
  reserved: "border-[var(--status-warning-fg)] bg-[var(--status-warning-bg)] text-[var(--status-warning-fg)]",
  sold: "border-text bg-surface-2 text-text",
  sold_other: "border-gray-500 bg-gray-400 text-white",
  held_other: "border-gray-400 bg-gray-200 text-gray-800",
  withheld: "border-gray-500 bg-surface-2 text-text",
};

/** "07:42 today", "yesterday 18:10" or "12 Dec 09:00". */
function whenLabel(ms: number): string {
  const d = new Date(ms);
  const time = d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  const today = new Date();
  const days = Math.round((new Date(today.toDateString()).getTime() - new Date(d.toDateString()).getTime()) / 86_400_000);
  if (days === 0) return `${time} today`;
  if (days === 1) return `yesterday ${time}`;
  return `${d.toLocaleDateString(undefined, { day: "numeric", month: "short" })} ${time}`;
}

export default function DevelopmentPage() {
  const params = useParams<{ developmentId: string }>();
  const searchParams = useSearchParams();
  const pathname = usePathname();
  const router = useRouter();
  const devs = useQuery(api.dev.sales.listDevelopments, { includeArchived: true });
  const dev = devs?.find((d) => d._id === params.developmentId);
  const id = dev?._id;
  const inv = useQuery(api.dev.inventory.list, id ? { developmentId: id } : "skip");
  const report = useQuery(api.dev.sales.developerReport, id ? { developmentId: id } : "skip");
  const sales = useQuery(api.dev.sales.listStands, id ? { developmentId: id } : "skip");
  const { today, accountsFor, loading } = useSalesFinance(inv?.role.financeOn);

  const [filter, setFilter] = React.useState<Filter>("all");
  const [q, setQ] = React.useState("");
  // ?stand= opens a stand (from an alert); ?sell=&lead= opens Sell from a Won deal (3.3, 3.4).
  const [openId, setOpenId] = React.useState<string | null>(() => searchParams.get("sell") ?? searchParams.get("stand"));
  const [sellLeadId] = React.useState(() => searchParams.get("lead"));
  const lead = useQuery(api.leads.getById, sellLeadId ? { leadId: sellLeadId as Id<"leads"> } : "skip");
  const [uploading, setUploading] = React.useState(false);
  const [interestQ, setInterestQ] = React.useState("");
  const [editId, setEditId] = React.useState<string | null>(null);
  const [adding, setAdding] = React.useState(() => searchParams.get("add") === "1");
  const [editingDev, setEditingDev] = React.useState(false);
  const [interestOpen, setInterestOpen] = React.useState(false);
  const [paying, setPaying] = React.useState<{ sale: MoneySale; amount: number } | null>(null);
  // Picking several stands for a bulk change (2.2, 4.4).
  const [selecting, setSelecting] = React.useState(false);
  const [selected, setSelected] = React.useState<Set<string>>(new Set());
  const [paste, setPaste] = React.useState("");
  const [pasteNote, setPasteNote] = React.useState<string | null>(null);
  const [bulk, setBulk] = React.useState<"status" | "price" | null>(null);
  const [setupOpen, setSetupOpen] = React.useState(false);
  // Filters over what the page already has (4.5).
  const [showFilters, setShowFilters] = React.useState(false);
  const [phaseF, setPhaseF] = React.useState("");
  const [typeF, setTypeF] = React.useState("");
  const [minSize, setMinSize] = React.useState("");
  const [maxSize, setMaxSize] = React.useState("");
  const [maxPrice, setMaxPrice] = React.useState("");
  const confirm = useMutation(api.dev.inventory.confirmAvailability);
  const interests = useQuery(api.dev.crm.listInterests, id ? { developmentId: id } : "skip");

  const stands = React.useMemo(() => inv?.stands ?? [], [inv]);
  // The price most stands carry, offered when adding more.
  const usualPrice = React.useMemo(() => {
    const counts = new Map<number, number>();
    for (const s of stands) counts.set(s.price, (counts.get(s.price) ?? 0) + 1);
    return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  }, [stands]);
  const counts = React.useMemo(() => {
    const c = { all: stands.length, available: 0, reserved: 0, sold: 0, sold_other: 0, held_other: 0, withheld: 0 };
    for (const s of stands) c[s.status]++;
    return c;
  }, [stands]);
  const shown = React.useMemo(() => {
    const term = q.trim().toLowerCase();
    const lo = minSize.trim() ? parseAmount(minSize) : undefined;
    const hi = maxSize.trim() ? parseAmount(maxSize) : undefined;
    const top = maxPrice.trim() ? parseAmount(maxPrice) : undefined;
    return stands.filter(
      (s) =>
        (filter === "all" || s.status === filter) &&
        (!phaseF || s.phaseKey === phaseF) &&
        (!typeF || s.typeKey === typeF) &&
        (lo === undefined || (s.sizeSqm ?? 0) >= lo) &&
        (hi === undefined || (s.sizeSqm !== null && s.sizeSqm <= hi)) &&
        (top === undefined || s.price <= top) &&
        (!term || s.number.toLowerCase().includes(term) || (s.sale?.buyerName ?? s.reservedFor?.name ?? s.external?.agency ?? "").toLowerCase().includes(term))
    );
  }, [stands, filter, q, phaseF, typeF, minSize, maxSize, maxPrice]);
  const filtersOn = !!(phaseF || typeF || minSize || maxSize || maxPrice);
  const salesById = React.useMemo(() => new Map((sales ?? []).map((s) => [s._id as string, s])), [sales]);

  if (devs === undefined) return <ListSkeleton />;
  if (!dev) {
    return <EmptyState icon={Building2} title="Development not found" description="It may have been removed, or the link is wrong." />;
  }
  if (inv === undefined || loading) return <ListSkeleton />;

  const c = dev.currency;
  const { canManage, financeOn } = inv.role;
  const open = openId ? stands.find((s) => s._id === openId) : undefined;
  const editing = editId ? stands.find((s) => s._id === editId) : undefined;
  const hasInterest = (dev.interestPctPerMonth ?? 0) > 0;
  const devInfo = inv.development;
  const picked = stands.filter((s) => selected.has(s._id));
  const others = counts.sold_other + counts.held_other;
  const gone = counts.sold + counts.sold_other;
  const goneShare = stands.length ? Math.round((gone / stands.length) * 100) : 0;

  const toggle = (id: string) => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelected(next);
  };
  const pickPasted = () => {
    const r = matchStandNumbers(paste, stands);
    if ("error" in r) return setPasteNote(r.error);
    setSelected(new Set([...selected, ...r.found.map((s) => s._id)]));
    setPasteNote(`${r.found.length} picked${r.missing.length ? `. Not in this development: ${r.missing.slice(0, 8).join(", ")}${r.missing.length > 8 ? "..." : ""}` : ""}`);
    setPaste("");
  };
  const stopSelecting = () => {
    setSelecting(false);
    setSelected(new Set());
    setPasteNote(null);
  };
  const doConfirm = async () => {
    try {
      await confirm({ developmentId: dev._id });
      animatedToast.success("Availability confirmed with the developer");
    } catch (e) {
      animatedToast.error(getErrorMessage(e));
    }
  };
  const doExport = () =>
    exportStandsXlsx(
      dev.name,
      stands.map((s) => ({
        Stand: s.number,
        Status: SHORT_LABELS[s.status],
        Phase: devInfo.phases.find((p) => p.key === s.phaseKey)?.name ?? "",
        Type: devInfo.standTypes.find((t) => t.key === s.typeKey)?.name ?? "",
        "Size m²": s.sizeSqm ?? "",
        [`Price ${c}`]: s.price,
        "Held or sold for": s.sale?.buyerName ?? s.reservedFor?.name ?? "",
        Agency: s.external?.agency ?? "",
        Agent: s.agentName,
        Notes: s.notes,
      }))
    );

  const closeAdd = () => {
    setAdding(false);
    if (searchParams.get("add")) router.replace(pathname);
  };

  const saleFor = (saleId: string): SoldSale | null => {
    const s = salesById.get(saleId);
    return s
      ? {
          _id: s._id,
          buyerName: s.buyerName,
          buyerEmail: s.buyerEmail,
          buyerPhone: s.buyerPhone,
          paidToDate: s.paidToDate,
          balance: s.balance,
          overdue: s.overdue,
          nextDueDate: s.nextDueDate,
          nextDueAmount: s.nextDueAmount,
          status: s.status,
        }
      : null;
  };

  const chip = (f: Filter) => (
    <button
      key={f}
      type="button"
      onClick={() => setFilter(f)}
      aria-pressed={filter === f}
      className={cn(
        "rounded-full border px-3 py-1 text-sm font-medium transition-colors",
        filter === f ? CHIP_ACTIVE[f] : "border-border-strong text-text-muted hover:text-text"
      )}
    >
      {f === "all" ? "All" : SHORT_LABELS[f]} <span className="opacity-70">{counts[f]}</span>
    </button>
  );

  return (
    <div className="space-y-6">
      <StayPageHeader
        back={{ href: "/app/dev/developments", label: "Developments" }}
        title={dev.name}
        description={[dev.location, dev.developerName, c, hasInterest ? `interest ${dev.interestPctPerMonth}% a month on overdue` : "", dev.archived ? "archived" : dev.isActive ? "" : "closed for sales"]
          .filter(Boolean)
          .join(" · ")}
        actions={
          canManage && (
            <>
              <Button variant="secondary" className="gap-2" onClick={() => setEditingDev(true)}>
                <Pencil className="h-4 w-4" />
                Edit
              </Button>
              <Button variant="secondary" className="gap-2" onClick={() => setSetupOpen(true)}>
                <Layers className="h-4 w-4" />
                Types and phases
              </Button>
              <Button variant="secondary" className="gap-2" onClick={() => setUploading(true)}>
                <FileUp className="h-4 w-4" />
                Upload stand list
              </Button>
              {hasInterest && (
                <Button variant="secondary" className="gap-2" onClick={() => setInterestOpen(true)}>
                  <Percent className="h-4 w-4" />
                  Charge interest
                </Button>
              )}
              <Button className="h-11 gap-2 px-5" onClick={() => setAdding(true)}>
                <Plus className="h-4 w-4" />
                Add stands
              </Button>
            </>
          )
        }
      />

      <div
        className={cn(
          "flex flex-wrap items-center justify-between gap-3 rounded-[12px] border px-4 py-3 text-sm",
          devInfo.availability.stale ? "border-[var(--status-warning-fg)]/40 bg-[var(--status-warning-bg)] text-[var(--status-warning-fg)]" : "border-border"
        )}
      >
        <span className="flex items-center gap-2">
          <Clock className="h-4 w-4 shrink-0" />
          {devInfo.availability.confirmedAt
            ? `Confirmed with developer ${whenLabel(devInfo.availability.confirmedAt)}${devInfo.availability.confirmedBy ? ` by ${devInfo.availability.confirmedBy.split(" ")[0]}` : ""}`
            : "Availability not yet confirmed with the developer"}
          {devInfo.availability.stale && devInfo.availability.confirmedAt ? ". Check again before selling." : ""}
        </span>
        <Button size="sm" variant={devInfo.availability.stale ? "primary" : "secondary"} onClick={doConfirm}>
          Confirm availability
        </Button>
      </div>

      {report && report.sold > 0 && (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <StatTile label="Contracted" value={money(report.contracted, c)} hint={`${report.sold} ${report.sold === 1 ? "stand" : "stands"} sold`} />
          <StatTile label="Paid" value={money(report.collected, c)} tone="good" />
          <StatTile label="Owed" value={money(report.outstanding, c)} />
          <StatTile label="Overdue" value={money(report.overdue, c)} tone={report.overdue > 0 ? "danger" : "default"} href="/app/dev/buyers" />
          {report.financeOn && dev.moneyHeldBy === "agency_trust" && (
            <>
              <StatTile label="Commission earned" value={money(report.commission, c)} />
              <StatTile label="Paid to developer" value={money(report.paidOut, c)} />
              <StatTile label="Held for developer" value={money(report.held, c)} />
            </>
          )}
        </div>
      )}
      {!financeOn && report && report.sold > 0 && <ModuleHint>SyncFinance adds commission and payouts to the developer.</ModuleHint>}

      {stands.length > 0 && (
        <Section
          title="Progress"
          actions={
            <Button variant="secondary" size="sm" className="gap-2" onClick={doExport}>
              <Download className="h-4 w-4" />
              Export to Excel
            </Button>
          }
        >
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <StatTile label="Our sales" value={String(counts.sold)} hint={`${counts.reserved} reserved by us`} tone="good" />
            <StatTile label="Sold or held by others" value={String(others)} hint={counts.withheld ? `${counts.withheld} withheld by developer` : undefined} />
            <StatTile label="Still available" value={String(counts.available)} />
            <StatTile label="Development gone" value={`${goneShare}%`} hint={`${gone} of ${stands.length} stands sold`} />
          </div>
        </Section>
      )}

      <Section title="Stands" actions={stands.length > 0 && <InventoryBar className="w-80 max-w-full" sold={counts.sold} reserved={counts.reserved} available={counts.available} />}>
        {stands.length === 0 ? (
          <EmptyState
            icon={Grid3x3}
            title="No stands yet"
            description={canManage ? "Add them in one go: type a range like 1-40 and the price." : "Ask a director or sales manager to add the stands."}
            action={canManage ? <Button onClick={() => setAdding(true)}>Add stands</Button> : undefined}
          />
        ) : (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              {(["all", "available", "reserved", "sold", "sold_other", "held_other", "withheld"] as const).filter((f) => f === "all" || !isExternal(f) || counts[f] > 0).map(chip)}
              <Button variant={showFilters || filtersOn ? "secondary" : "ghost"} size="sm" className="gap-1" onClick={() => setShowFilters((v) => !v)}>
                <SlidersHorizontal className="h-3.5 w-3.5" />
                Filters
              </Button>
              {canManage && !selecting && (
                <Button variant="ghost" size="sm" className="gap-1" onClick={() => setSelecting(true)}>
                  <CheckSquare className="h-3.5 w-3.5" />
                  Select
                </Button>
              )}
              <div className="relative ml-auto w-full sm:w-56">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-text-muted" />
                <Input className="pl-9" placeholder="Stand or name" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Find a stand" />
              </div>
            </div>
            {showFilters && (
              <div className="grid gap-2 sm:grid-cols-5">
                {devInfo.phases.length > 0 && (
                  <Select value={phaseF} onChange={(e) => setPhaseF(e.target.value)} aria-label="Phase">
                    <option value="">Any phase</option>
                    {devInfo.phases.map((p) => (
                      <option key={p.key} value={p.key}>
                        {p.name}
                      </option>
                    ))}
                  </Select>
                )}
                {devInfo.standTypes.length > 0 && (
                  <Select value={typeF} onChange={(e) => setTypeF(e.target.value)} aria-label="Type">
                    <option value="">Any type</option>
                    {devInfo.standTypes.map((t) => (
                      <option key={t.key} value={t.key}>
                        {t.name}
                      </option>
                    ))}
                  </Select>
                )}
                <Input inputMode="decimal" placeholder="From m²" value={minSize} onChange={(e) => setMinSize(e.target.value)} aria-label="Smallest size" />
                <Input inputMode="decimal" placeholder="To m²" value={maxSize} onChange={(e) => setMaxSize(e.target.value)} aria-label="Largest size" />
                <Input inputMode="decimal" placeholder={`Up to ${c}`} value={maxPrice} onChange={(e) => setMaxPrice(e.target.value)} aria-label="Highest price" />
              </div>
            )}
            {selecting && (
              <div className="space-y-2 rounded-[12px] border border-primary-600/40 p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-medium">{selected.size} picked</span>
                  <Input className="w-full sm:w-64" placeholder="Paste numbers: 12, 14, 31-33" value={paste} onChange={(e) => setPaste(e.target.value)} onKeyDown={(e) => e.key === "Enter" && pickPasted()} aria-label="Stand numbers" />
                  <Button size="sm" variant="secondary" onClick={pickPasted} disabled={!paste.trim()}>
                    Pick
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setSelected(new Set(shown.map((s) => s._id)))}>
                    All shown
                  </Button>
                  <div className="ml-auto flex flex-wrap gap-2">
                    <Button size="sm" onClick={() => setBulk("status")} disabled={!selected.size}>
                      Change status
                    </Button>
                    <Button size="sm" variant="secondary" onClick={() => setBulk("price")} disabled={!selected.size}>
                      Change prices
                    </Button>
                    <Button size="sm" variant="ghost" className="gap-1" onClick={stopSelecting}>
                      <X className="h-3.5 w-3.5" />
                      Done
                    </Button>
                  </div>
                </div>
                {pasteNote && <p className="text-xs text-text-muted">{pasteNote}</p>}
              </div>
            )}
            {shown.length === 0 ? (
              <p className="text-sm text-text-muted">No stands match.</p>
            ) : (
              <div className="grid grid-cols-[repeat(auto-fill,minmax(96px,1fr))] gap-2">
                {shown.map((s) => (
                  <StandTile key={s._id} stand={s} currency={c} selected={selecting ? selected.has(s._id) : undefined} onClick={() => (selecting ? toggle(s._id) : setOpenId(s._id))} />
                ))}
              </div>
            )}
            <p className="text-xs text-text-muted">
              {selecting ? "Tap stands to pick them, or paste their numbers." : "Tap a stand to see its details, reserve or sell it. A red dot means the buyer is overdue."}
            </p>
          </div>
        )}
      </Section>

      {interests && interests.length > 0 && (
        <Section
          title={`Interested (${interests.length})`}
          actions={<Input className="w-full sm:w-56" placeholder="Name or stand" value={interestQ} onChange={(e) => setInterestQ(e.target.value)} aria-label="Find someone interested" />}
        >
          <div className="divide-y divide-border text-sm">
            {interests
              .filter((i) => !interestQ.trim() || `${i.name} ${i.standNumber} ${i.phone}`.toLowerCase().includes(interestQ.trim().toLowerCase()))
              .map((i) => {
                const wa = whatsAppHref(i.phone);
                return (
                  <div key={i._id} className="flex flex-wrap items-center gap-2 py-1.5">
                    <button type="button" className="w-14 shrink-0 text-left font-semibold hover:underline" onClick={() => setOpenId(i.standId)}>
                      {i.standNumber}
                    </button>
                    <span className="min-w-0 flex-1 truncate">
                      {i.leadId ? (
                        <a href={`/app/leads/${i.leadId}`} className="font-medium hover:underline">
                          {i.name}
                        </a>
                      ) : (
                        <span className="font-medium">{i.name}</span>
                      )}
                      <span className="text-text-muted">
                        {i.phone ? ` · ${i.phone}` : ""} · {i.agentName} · {SHORT_LABELS[i.standStatus]}
                        {i.note ? ` · ${i.note}` : ""}
                      </span>
                    </span>
                    {wa && (
                      <a href={wa} target="_blank" rel="noopener noreferrer" className="rounded p-1 text-primary-ink hover:bg-surface-2" aria-label={`WhatsApp ${i.name}`}>
                        <MessageCircle className="h-4 w-4" />
                      </a>
                    )}
                  </div>
                );
              })}
          </div>
        </Section>
      )}

      {canManage && (
        <UploadsList developmentId={dev._id} canManage={canManage} />
      )}

      {open && (!sellLeadId || lead !== undefined) && (
        <StandPanel
          key={open._id + open.status}
          stand={open}
          sale={open.sale ? saleFor(open.sale._id) : null}
          currency={c}
          development={devInfo}
          canManage={canManage}
          canRelease={canManage || open.reservedFor?.byUserId === inv?.role.userId}
          userId={inv.role.userId}
          fromLead={
            sellLeadId && lead?.lead && open._id === searchParams.get("sell")
              ? { leadId: lead.lead._id as Id<"leads">, name: String(lead.lead.fullName ?? ""), phone: String(lead.lead.phone ?? ""), email: String(lead.lead.email ?? ""), contactId: lead.lead.contactId as Id<"contacts"> }
              : undefined
          }
          today={inv?.today ?? today}
          onClose={() => {
            setOpenId(null);
            if (searchParams.get("stand") || searchParams.get("sell")) router.replace(pathname);
          }}
          onEdit={() => {
            setOpenId(null);
            setEditId(open._id);
          }}
          onTakePayment={() => {
            const s = open.sale ? salesById.get(open.sale._id) : undefined;
            if (!s) return;
            setOpenId(null);
            setPaying({
              sale: { _id: s._id, standNumber: s.standNumber, development: dev.name, currency: c, buyerName: s.buyerName, buyerEmail: s.buyerEmail, balance: s.balance, overdue: s.overdue },
              amount: s.overdue > 0 ? s.overdue : s.nextDueAmount ?? 0,
            });
          }}
          onSold={(info) =>
            actionToast(
              `Stand ${open.number} sold`,
              `To ${info.buyerName} for ${money(info.price, c)}.`,
              {
                label: "Take first payment",
                onClick: () =>
                  setPaying({
                    sale: { _id: info.saleId, standNumber: open.number, development: dev.name, currency: c, buyerName: info.buyerName, buyerEmail: info.buyerEmail, balance: info.price, overdue: 0 },
                    amount: info.firstPayment,
                  }),
              },
              { label: "Open buyer account", onClick: () => router.push(`/app/dev/buyers/${info.saleId}`) }
            )
          }
        />
      )}
      {editing && <EditStandModal stand={editing} currency={c} phases={devInfo.phases} standTypes={devInfo.standTypes} onClose={() => setEditId(null)} />}
      {adding && canManage && <AddStandsModal developmentId={dev._id} currency={c} defaultPrice={usualPrice} phases={devInfo.phases} standTypes={devInfo.standTypes} onClose={closeAdd} />}
      {editingDev && <DevelopmentModal dev={dev} financeOn={financeOn} canManage={canManage} onClose={() => setEditingDev(false)} onDeleted={() => router.push("/app/dev/developments")} />}
      {uploading && (
        <UploadStandsModal developmentId={dev._id} currency={c} existing={stands.map((s) => s.number)} phases={devInfo.phases} standTypes={devInfo.standTypes} onClose={() => setUploading(false)} />
      )}
      {setupOpen && <SetupModal developmentId={dev._id} currency={c} phases={devInfo.phases} standTypes={devInfo.standTypes} agentConfigId={devInfo.agentCommissionConfigId} onClose={() => setSetupOpen(false)} />}
      {bulk === "status" && <BulkStatusModal developmentId={dev._id} stands={picked} today={inv.today} onClose={() => setBulk(null)} onDone={stopSelecting} />}
      {bulk === "price" && <BulkPriceModal developmentId={dev._id} stands={picked} currency={c} onClose={() => setBulk(null)} onDone={stopSelecting} />}
      {interestOpen && <InterestModal devs={[dev]} fixed={dev} today={today} onClose={() => setInterestOpen(false)} />}
      {paying && <StandMoneyModal mode="receive" sale={paying.sale} defaultAmount={paying.amount} today={today} accounts={accountsFor(c)} onClose={() => setPaying(null)} />}
    </div>
  );
}
