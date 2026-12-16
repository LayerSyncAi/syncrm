"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useMutation, useQuery } from "convex/react";
import { ArrowUpRight, Search, X } from "lucide-react";
import { api } from "../../../convex/_generated/api";
import { Id } from "../../../convex/_generated/dataModel";
import { Badge, type BadgeProps } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { StaggeredDropDown } from "@/components/ui/staggered-dropdown";
import { animatedToast } from "@/components/ui/animated-toaster";
import { formatMoney } from "@/lib/currency";
import { getErrorMessage } from "@/lib/errors";

const STATUS: Record<string, { label: string; variant: BadgeProps["variant"] }> = {
  available: { label: "Available", variant: "success" },
  reserved: { label: "Reserved", variant: "warning" },
  sold: { label: "Sold", variant: "info" },
  sold_other: { label: "Sold by another agency", variant: "neutral" },
  held_other: { label: "Held by another agency", variant: "neutral" },
  withheld: { label: "Withheld", variant: "neutral" },
};

type Payment = "cash" | "terms" | "either";
type Prefs = { developmentId?: Id<"finDevelopments">; minSqm?: number; maxSqm?: number; payment?: Payment } | null;

const price = (amount: number, currency: string) => formatMoney(amount, currency, { decimals: 0 });
const size = (sqm: number | null) => (sqm ? `${sqm.toLocaleString("en-GB")} m²` : null);
const standHref = (developmentId: string, standId: string) => `/app/dev/developments/${developmentId}?stand=${standId}`;

/**
 * Sync Dev 3.2 on a SynCRM lead: the SyncDev stands this person is interested
 * in, the sale if there is one, a search to attach another stand and, for a
 * Stand lead, what they want. Renders nothing for people who cannot use SyncDev.
 */
export function LeadStands({ leadId }: { leadId: Id<"leads"> }) {
  const data = useQuery(api.dev.crm.leadStands, { leadId });
  const removeInterest = useMutation(api.dev.crm.removeInterest);
  const [attachOpen, setAttachOpen] = useState(false);
  const [removingId, setRemovingId] = useState<string | null>(null);

  if (!data) return null;

  const { stands, sale, isStand, prefs } = data;

  const handleRemove = async (interestId: Id<"devStandInterests">) => {
    setRemovingId(interestId);
    try {
      await removeInterest({ interestId });
      animatedToast.success("Stand removed", { description: "They are no longer listed as interested in it." });
    } catch (error) {
      animatedToast.error("Could not remove the stand", { description: getErrorMessage(error) });
    } finally {
      setRemovingId(null);
    }
  };

  return (
    <Card className="p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-h3">Stands</h3>
          <p className="text-xs text-text-muted mt-0.5">
            {isStand ? "Stands in SyncDev developments this buyer is interested in." : "Interested in a stand too? Attach it from SyncDev."}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {sale && (
            <Link
              href={`/app/dev/buyers/${sale._id}`}
              className="inline-flex items-center gap-1 rounded-full bg-[var(--status-success-bg)] px-3 py-1 text-xs font-medium text-[var(--status-success-fg)] hover:opacity-90"
            >
              Sold: stand {sale.standNumber}
              <ArrowUpRight className="h-3.5 w-3.5" />
            </Link>
          )}
          {!attachOpen && (
            <Button variant="secondary" size="sm" onClick={() => setAttachOpen(true)}>
              Attach a stand
            </Button>
          )}
        </div>
      </div>

      {stands.length > 0 && (
        <div className="space-y-2">
          {stands.map((s) => {
            const st = STATUS[s.status] ?? { label: s.status, variant: "neutral" as const };
            const sz = size(s.sizeSqm);
            return (
              <div key={s._id} className="flex items-center justify-between gap-3 rounded-[10px] border border-border-strong p-3">
                <Link href={standHref(s.developmentId, s.standId)} className="min-w-0 flex-1 group">
                  <p className="text-sm font-medium group-hover:underline">
                    {s.development} · Stand {s.number}
                  </p>
                  <p className="text-xs text-text-muted">
                    {price(s.price, s.currency)}
                    {sz ? ` · ${sz}` : ""}
                  </p>
                </Link>
                <div className="flex shrink-0 items-center gap-2">
                  <Badge variant={st.variant}>{st.label}</Badge>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="text-danger hover:text-danger hover:bg-danger/10"
                    disabled={removingId === s._id}
                    onClick={() => handleRemove(s._id)}
                    aria-label={`Remove stand ${s.number}`}
                  >
                    {removingId === s._id ? "Removing..." : "Remove"}
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {attachOpen && (
        <AttachStand leadId={leadId} attached={new Set(stands.map((s) => s.standId as string))} onClose={() => setAttachOpen(false)} />
      )}

      {isStand && <StandPrefsForm key={JSON.stringify(prefs ?? {})} leadId={leadId} prefs={prefs as Prefs} />}
    </Card>
  );
}

function AttachStand({ leadId, attached, onClose }: { leadId: Id<"leads">; attached: Set<string>; onClose: () => void }) {
  const [input, setInput] = useState("");
  const [q, setQ] = useState("");
  const [attachingId, setAttachingId] = useState<string | null>(null);
  const attach = useMutation(api.dev.crm.attachStandToLead);

  useEffect(() => {
    const t = setTimeout(() => setQ(input.trim()), 250);
    return () => clearTimeout(t);
  }, [input]);

  const results = useQuery(api.dev.crm.searchStands, q.length >= 1 ? { q } : "skip");
  const shown = (results ?? []).filter((r) => !attached.has(r._id));

  const handleAttach = async (standId: Id<"devStands">, label: string) => {
    setAttachingId(standId);
    try {
      await attach({ leadId, standId });
      animatedToast.success("Stand attached", { description: `${label} is now on this lead.` });
      setInput("");
      setQ("");
    } catch (error) {
      animatedToast.error("Could not attach the stand", { description: getErrorMessage(error) });
    } finally {
      setAttachingId(null);
    }
  };

  return (
    <div className="space-y-2 rounded-[10px] border border-border p-3">
      <div className="flex items-center gap-2">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-text-muted" />
          <Input
            autoFocus
            className="pl-9"
            placeholder="Search by development or stand number..."
            value={input}
            onChange={(e) => setInput(e.target.value)}
          />
        </div>
        <Button variant="ghost" size="sm" onClick={onClose} aria-label="Close stand search">
          <X className="h-4 w-4" />
        </Button>
      </div>
      {q.length === 0 ? (
        <p className="text-xs text-text-muted">Only available stands are listed.</p>
      ) : results === undefined ? (
        <div className="flex justify-center py-3">
          <div className="animate-spin rounded-full h-5 w-5 border-b-2 border-primary" />
        </div>
      ) : shown.length === 0 ? (
        <p className="text-sm text-text-muted py-2">No available stands match.</p>
      ) : (
        <div className="max-h-[280px] space-y-1.5 overflow-y-auto">
          {shown.map((r) => {
            const label = `${r.development} stand ${r.number}`;
            const sz = size(r.sizeSqm);
            return (
              <div key={r._id} className="flex items-center justify-between gap-3 rounded-[10px] p-2 hover:bg-row-hover">
                <div className="min-w-0">
                  <p className="text-sm font-medium">
                    {r.development} · Stand {r.number}
                  </p>
                  <p className="text-xs text-text-muted">
                    {price(r.price, r.currency)}
                    {sz ? ` · ${sz}` : ""}
                  </p>
                </div>
                <Button size="sm" variant="secondary" disabled={attachingId !== null} onClick={() => handleAttach(r._id, label)}>
                  {attachingId === r._id ? "Attaching..." : "Attach"}
                </Button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

const ANY = "";

function StandPrefsForm({ leadId, prefs }: { leadId: Id<"leads">; prefs: Prefs }) {
  const developments = useQuery(api.dev.sales.listDevelopments, {});
  const setStandPrefs = useMutation(api.dev.crm.setStandPrefs);
  const [developmentId, setDevelopmentId] = useState<string>(prefs?.developmentId ?? ANY);
  const [minSqm, setMinSqm] = useState(prefs?.minSqm !== undefined ? String(prefs.minSqm) : "");
  const [maxSqm, setMaxSqm] = useState(prefs?.maxSqm !== undefined ? String(prefs.maxSqm) : "");
  const [payment, setPayment] = useState<string>(prefs?.payment ?? ANY);
  const [saving, setSaving] = useState(false);

  const parse = (raw: string): number | undefined => {
    const n = parseFloat(raw.replace(/[^0-9.]/g, ""));
    return Number.isFinite(n) && n > 0 ? n : undefined;
  };
  const min = parse(minSqm);
  const max = parse(maxSqm);
  const sizeError = min !== undefined && max !== undefined && min > max ? "The smallest size is bigger than the largest" : "";
  const dirty =
    developmentId !== (prefs?.developmentId ?? ANY) ||
    min !== prefs?.minSqm ||
    max !== prefs?.maxSqm ||
    payment !== (prefs?.payment ?? ANY);

  const handleSave = async () => {
    if (sizeError) return;
    setSaving(true);
    try {
      await setStandPrefs({
        leadId,
        developmentId: developmentId ? (developmentId as Id<"finDevelopments">) : undefined,
        minSqm: min,
        maxSqm: max,
        payment: payment ? (payment as Payment) : undefined,
      });
      animatedToast.success("Saved", { description: "What they want is updated." });
    } catch (error) {
      animatedToast.error("Could not save", { description: getErrorMessage(error) });
    } finally {
      setSaving(false);
    }
  };

  const devOptions = [
    { value: ANY, label: "Any development" },
    ...(developments ?? []).map((d) => ({ value: d._id as string, label: d.name, description: d.location || undefined })),
  ];
  // Keep a chosen development that is now archived visible.
  if (developmentId && developments && !developments.some((d) => d._id === developmentId)) {
    devOptions.push({ value: developmentId, label: "A development no longer listed", description: undefined });
  }

  return (
    <div className="space-y-3 border-t border-border pt-4">
      <div>
        <h4 className="text-sm font-semibold">What they want</h4>
        <p className="text-xs text-text-muted mt-0.5">
          Agents are told when a stand that fits comes back on the market. Their budget is the lead&apos;s own budget.
        </p>
      </div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="space-y-1.5 sm:col-span-2 lg:col-span-1">
          <Label>Development</Label>
          <StaggeredDropDown value={developmentId} onChange={setDevelopmentId} options={devOptions} searchable={devOptions.length > 8} />
        </div>
        <div className="space-y-1.5">
          <Label>Size from (m²)</Label>
          <Input inputMode="numeric" placeholder="Any" value={minSqm} onChange={(e) => setMinSqm(e.target.value)} />
        </div>
        <div className="space-y-1.5">
          <Label>Size to (m²)</Label>
          <Input inputMode="numeric" placeholder="Any" value={maxSqm} onChange={(e) => setMaxSqm(e.target.value)} />
        </div>
        <div className="space-y-1.5">
          <Label>Paying</Label>
          <StaggeredDropDown
            value={payment}
            onChange={setPayment}
            options={[
              { value: ANY, label: "Not known" },
              { value: "cash", label: "Cash" },
              { value: "terms", label: "On terms" },
              { value: "either", label: "Either" },
            ]}
          />
        </div>
      </div>
      {sizeError && <p className="text-xs text-danger">{sizeError}</p>}
      <div className="flex justify-end">
        <Button size="sm" onClick={handleSave} disabled={saving || !dirty || !!sizeError}>
          {saving ? "Saving..." : "Save"}
        </Button>
      </div>
    </div>
  );
}
