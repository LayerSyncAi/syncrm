"use client";

import * as React from "react";
import { useMutation, useQuery } from "convex/react";
import { Plus, Trash2 } from "lucide-react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { STATUS_NAMES, planPriceChange, planStatusChange, type PriceChange, type StandType } from "../../../convex/dev/lib";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Modal } from "@/components/ui/modal";
import { animatedToast } from "@/components/ui/animated-toaster";
import { getErrorMessage } from "@/lib/errors";
import { FormError } from "@/components/stay/page-header";
import { money, parseAmount, type FinCurrency } from "@/lib/finance/format";
import { ModalFooter } from "@/components/sales/modals";
import type { InventoryStand } from "./inventory";

type Target = "available" | "sold_other" | "held_other" | "withheld";

/** The list of what a bulk change will do, shown before anything is saved. */
function Preview({ lines, render }: { lines: Array<{ stand: { number: string }; change: boolean; reason?: string }>; render: (i: number) => React.ReactNode }) {
  const changing = lines.filter((l) => l.change).length;
  return (
    <div className="space-y-2">
      <p className="text-sm">
        <span className="font-medium">{changing}</span> {changing === 1 ? "stand changes" : "stands change"}
        {lines.length - changing > 0 && <span className="text-text-muted">, {lines.length - changing} left as they are</span>}
      </p>
      <div className="max-h-56 overflow-y-auto rounded-[10px] border border-border text-sm">
        {lines.map((l, i) => (
          <div key={i} className="grid grid-cols-[4rem_1fr] gap-3 border-b border-border px-3 py-1.5 last:border-0">
            <span className="font-medium">{l.stand.number}</span>
            <span className={l.change ? "" : "text-text-muted"}>{l.change ? render(i) : l.reason}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * Set a status on the stands picked on the map or pasted as numbers (2.1,
 * 2.2): sold, held or withheld by someone else, or back to available. Our
 * own reservations and sales are never changed.
 */
export function BulkStatusModal({
  developmentId,
  stands,
  today,
  onClose,
  onDone,
}: {
  developmentId: Id<"finDevelopments">;
  stands: InventoryStand[];
  today: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const setStatus = useMutation(api.dev.inventory.setStatus);
  const [to, setTo] = React.useState<Target>("sold_other");
  const [agency, setAgency] = React.useState("");
  const [until, setUntil] = React.useState("");
  const [notes, setNotes] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const lines = planStatusChange(stands, to);
  const changing = lines.filter((l) => l.change);

  const submit = async () => {
    setError(null);
    setBusy(true);
    try {
      const res = await setStatus({
        developmentId,
        standIds: changing.map((l) => l.stand._id),
        status: to,
        agency: agency.trim() || undefined,
        until: to === "held_other" && until ? until : undefined,
        notes: notes.trim() || undefined,
      });
      animatedToast.success(`${res.changed} ${res.changed === 1 ? "stand" : "stands"} set to ${STATUS_NAMES[to].toLowerCase()}`);
      onDone();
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
      title="Change status"
      description="None of these creates a buyer, a Finance entry or commission, and each can be undone."
      onClose={onClose}
      footer={<ModalFooter busy={busy} onClose={onClose} onSubmit={submit} label={`Change ${changing.length}`} disabled={!changing.length} />}
    >
      <div className="space-y-4">
        <FormError message={error} />
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-2">
            <Label>Set to</Label>
            <Select value={to} onChange={(e) => setTo(e.target.value as Target)}>
              <option value="sold_other">{STATUS_NAMES.sold_other}</option>
              <option value="held_other">{STATUS_NAMES.held_other}</option>
              <option value="withheld">{STATUS_NAMES.withheld}</option>
              <option value="available">{STATUS_NAMES.available}</option>
            </Select>
          </div>
          {(to === "sold_other" || to === "held_other") && (
            <div className="space-y-2">
              <Label>Agency (optional)</Label>
              <Input value={agency} onChange={(e) => setAgency(e.target.value)} />
            </div>
          )}
          {to === "held_other" && (
            <div className="space-y-2">
              <Label>Held until (optional)</Label>
              <Input type="date" min={today} value={until} onChange={(e) => setUntil(e.target.value)} />
            </div>
          )}
          {to !== "available" && (
            <div className="space-y-2 sm:col-span-2">
              <Label>Notes (optional)</Label>
              <Input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="From the developer's WhatsApp, 16 Dec" />
            </div>
          )}
        </div>
        <Preview lines={lines} render={(i) => `${STATUS_NAMES[lines[i].stand.status]} to ${STATUS_NAMES[to].toLowerCase()}`} />
      </div>
    </Modal>
  );
}

/**
 * Change prices on the stands picked (4.4): a new rate per m², or up or
 * down by a % or an amount. Only available and withheld stands change.
 */
export function BulkPriceModal({
  developmentId,
  stands,
  currency,
  onClose,
  onDone,
}: {
  developmentId: Id<"finDevelopments">;
  stands: InventoryStand[];
  currency: FinCurrency;
  onClose: () => void;
  onDone: () => void;
}) {
  const changePrices = useMutation(api.dev.inventory.changePrices);
  const [mode, setMode] = React.useState<PriceChange["mode"]>("pct");
  const [value, setValue] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const n = value.trim() ? parseAmount(value) : NaN;
  const change: PriceChange | null = Number.isFinite(n) ? (mode === "rate" ? { mode, ratePerSqm: n } : mode === "pct" ? { mode, pct: n } : { mode, amount: n }) : null;
  const lines = change ? planPriceChange(stands, change) : [];
  const changing = lines.filter((l) => l.change);

  const submit = async () => {
    setError(null);
    if (!change) return setError("Enter the change.");
    setBusy(true);
    try {
      const res = await changePrices({ developmentId, standIds: changing.map((l) => l.stand._id), change });
      animatedToast.success(`${res.changed} ${res.changed === 1 ? "price" : "prices"} changed`, { description: "Buyers who already signed keep their price." });
      onDone();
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
      title="Change prices"
      description="Only available and withheld stands change. Each change is kept in the stand's history."
      onClose={onClose}
      footer={<ModalFooter busy={busy} onClose={onClose} onSubmit={submit} label={`Change ${changing.length}`} disabled={!changing.length} />}
    >
      <div className="space-y-4">
        <FormError message={error} />
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-2">
            <Label>How</Label>
            <Select value={mode} onChange={(e) => setMode(e.target.value as PriceChange["mode"])}>
              <option value="pct">Up or down by a %</option>
              <option value="amount">Up or down by an amount</option>
              <option value="rate">New rate per m²</option>
            </Select>
          </div>
          <div className="space-y-2">
            <Label>{mode === "pct" ? "% (use - to lower)" : mode === "amount" ? `${currency} (use - to lower)` : `${currency} per m²`}</Label>
            <Input inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} autoFocus />
          </div>
        </div>
        {change && <Preview lines={lines} render={(i) => `${money(lines[i].stand.price, currency)} to ${money(lines[i].newPrice ?? 0, currency)}`} />}
      </div>
    </Modal>
  );
}

type TypeRow = { key: string; name: string; rate: string; fixed: string; bands: Array<{ min: string; max: string; rate: string }> };

const newKey = () => Math.random().toString(36).slice(2, 10);

/**
 * Phases and stand types (4.1): each type priced per m² (optionally by size
 * band) or at a fixed price. Saving reprices typed stands still for sale.
 */
export function SetupModal({
  developmentId,
  currency,
  phases,
  standTypes,
  agentConfigId,
  onClose,
}: {
  developmentId: Id<"finDevelopments">;
  currency: FinCurrency;
  phases: Array<{ key: string; name: string }>;
  standTypes: StandType[];
  /** The SynCRM split for agents' commission on stand sales (3.5). */
  agentConfigId?: string | null;
  onClose: () => void;
}) {
  const save = useMutation(api.dev.inventory.saveSetup);
  const setSplit = useMutation(api.dev.crm.setAgentCommissionConfig);
  const configs = useQuery(api.dev.crm.commissionConfigs, {});
  const [split, setSplitValue] = React.useState(agentConfigId ?? "");
  const [ph, setPh] = React.useState(phases.map((p) => ({ ...p })));
  const [types, setTypes] = React.useState<TypeRow[]>(
    standTypes.map((t) => ({
      key: t.key,
      name: t.name,
      rate: t.ratePerSqm ? String(t.ratePerSqm) : "",
      fixed: t.fixedPrice ? String(t.fixedPrice) : "",
      bands: (t.bands ?? []).map((b) => ({ min: b.minSqm !== undefined ? String(b.minSqm) : "", max: b.maxSqm !== undefined ? String(b.maxSqm) : "", rate: String(b.ratePerSqm) })),
    }))
  );
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const num = (s: string) => (s.trim() ? parseAmount(s) : undefined);
  const setType = (i: number, t: Partial<TypeRow>) => setTypes(types.map((x, j) => (j === i ? { ...x, ...t } : x)));

  const submit = async () => {
    setError(null);
    setBusy(true);
    try {
      const res = await save({
        developmentId,
        phases: ph.map((p) => ({ key: p.key, name: p.name })),
        standTypes: types.map((t) => ({
          key: t.key,
          name: t.name,
          ratePerSqm: num(t.rate),
          fixedPrice: num(t.fixed),
          bands: t.bands.length ? t.bands.map((b) => ({ minSqm: num(b.min), maxSqm: num(b.max), ratePerSqm: num(b.rate) ?? 0 })) : undefined,
        })),
      });
      if ((agentConfigId ?? "") !== split) await setSplit({ developmentId, configId: split ? (split as Id<"commissionConfigs">) : undefined });
      animatedToast.success("Set-up saved", { description: res.repriced ? `${res.repriced} stands repriced from their type.` : undefined });
      onClose();
    } catch (e) {
      setError(getErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open title="Phases and stand types" description="Reserved and sold stands keep their price." onClose={onClose} footer={<ModalFooter busy={busy} onClose={onClose} onSubmit={submit} label="Save" />}>
      <div className="space-y-5">
        <FormError message={error} />
        <div className="space-y-2">
          <p className="text-sm font-medium">Phases</p>
          {ph.map((p, i) => (
            <div key={p.key} className="flex gap-2">
              <Input value={p.name} placeholder="Phase 1" onChange={(e) => setPh(ph.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} aria-label="Phase name" />
              <button type="button" className="rounded p-2 text-text-muted hover:text-danger" onClick={() => setPh(ph.filter((_, j) => j !== i))} aria-label="Remove phase">
                <Trash2 className="h-4 w-4" />
              </button>
            </div>
          ))}
          <Button variant="ghost" size="sm" className="gap-1" onClick={() => setPh([...ph, { key: newKey(), name: "" }])}>
            <Plus className="h-3.5 w-3.5" />
            Add a phase
          </Button>
        </div>
        <div className="space-y-3">
          <p className="text-sm font-medium">Stand types</p>
          {types.map((t, i) => (
            <div key={t.key} className="space-y-2 rounded-[10px] border border-border p-3">
              <div className="grid gap-2 sm:grid-cols-[1fr_8rem_8rem_auto]">
                <Input value={t.name} placeholder="Residential 400" onChange={(e) => setType(i, { name: e.target.value })} aria-label="Type name" />
                <Input inputMode="decimal" value={t.rate} placeholder={`${currency}/m²`} onChange={(e) => setType(i, { rate: e.target.value })} aria-label="Rate per m²" />
                <Input inputMode="decimal" value={t.fixed} placeholder="or fixed price" onChange={(e) => setType(i, { fixed: e.target.value })} aria-label="Fixed price" />
                <button type="button" className="rounded p-2 text-text-muted hover:text-danger" onClick={() => setTypes(types.filter((_, j) => j !== i))} aria-label="Remove type">
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
              {t.bands.map((b, k) => (
                <div key={k} className="grid grid-cols-[1fr_1fr_1fr_auto] items-center gap-2 text-sm">
                  <Input inputMode="decimal" value={b.min} placeholder="From m²" onChange={(e) => setType(i, { bands: t.bands.map((x, j) => (j === k ? { ...x, min: e.target.value } : x)) })} aria-label="From m²" />
                  <Input inputMode="decimal" value={b.max} placeholder="To m²" onChange={(e) => setType(i, { bands: t.bands.map((x, j) => (j === k ? { ...x, max: e.target.value } : x)) })} aria-label="To m²" />
                  <Input inputMode="decimal" value={b.rate} placeholder={`${currency}/m²`} onChange={(e) => setType(i, { bands: t.bands.map((x, j) => (j === k ? { ...x, rate: e.target.value } : x)) })} aria-label="Band rate" />
                  <button type="button" className="rounded p-2 text-text-muted hover:text-danger" onClick={() => setType(i, { bands: t.bands.filter((_, j) => j !== k) })} aria-label="Remove band">
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              ))}
              <button type="button" className="text-xs font-medium text-primary-ink hover:underline" onClick={() => setType(i, { bands: [...t.bands, { min: "", max: "", rate: "" }] })}>
                Add a size band
              </button>
            </div>
          ))}
          <Button variant="ghost" size="sm" className="gap-1" onClick={() => setTypes([...types, { key: newKey(), name: "", rate: "", fixed: "", bands: [] }])}>
            <Plus className="h-3.5 w-3.5" />
            Add a stand type
          </Button>
          <p className="text-xs text-text-muted">A size band&apos;s rate wins over the type&apos;s rate, for example {currency} 80/m² up to 599 m² and {currency} 75/m² from 600 m².</p>
        </div>
        {configs && configs.length > 0 && (
          <div className="space-y-2">
            <p className="text-sm font-medium">Agents&apos; commission on stand sales</p>
            <Select value={split} onChange={(e) => setSplitValue(e.target.value)} aria-label="Commission split">
              <option value="">Agency default for company stock</option>
              {configs.map((c) => (
                <option key={c._id} value={c._id}>
                  {c.name} (agent {c.leadAgentPercent}%)
                </option>
              ))}
            </Select>
            <p className="text-xs text-text-muted">The agent gets this share of the agency&apos;s commission each time the agency earns it.</p>
          </div>
        )}
      </div>
    </Modal>
  );
}
