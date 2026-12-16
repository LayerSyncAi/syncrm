"use client";

import * as React from "react";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { Archive, ArchiveRestore, ListChecks, Pencil, Plus, Trash2 } from "lucide-react";
import { api } from "../../../../../convex/_generated/api";
import type { Id } from "../../../../../convex/_generated/dataModel";
import { addMonths, checkTerms, describeTerms, generateSchedule, type GeneratedSchedule, type InterestMethod, type PlanTerms } from "../../../../../convex/dev/planLib";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Modal } from "@/components/ui/modal";
import { ListSkeleton } from "@/components/ui/list-skeleton";
import { EmptyState } from "@/components/ui/empty-state";
import { animatedToast } from "@/components/ui/animated-toaster";
import { getErrorMessage } from "@/lib/errors";
import { FormError, StayPageHeader } from "@/components/stay/page-header";
import { ModalFooter } from "@/components/sales/modals";
import { parseAmount, todayLocal } from "@/lib/finance/format";

type Plan = FunctionReturnType<typeof api.dev.plans.list>[number];

/** The example the preview works on. */
const EXAMPLE_PRICE = 24000;

const num = (n: number) => n.toLocaleString("en-GB", { minimumFractionDigits: 0, maximumFractionDigits: 2 });

/** Payment plans (Sync Dev 1.1): everyone can look, managers set them up. */
export default function DevPlansPage() {
  const summary = useQuery(api.dev.dashboard.summary);
  const [showArchived, setShowArchived] = React.useState(false);
  const plans = useQuery(api.dev.plans.list, { includeArchived: showArchived });
  const devs = useQuery(api.dev.sales.listDevelopments, {});
  const setArchived = useMutation(api.dev.plans.setArchived);
  const [editing, setEditing] = React.useState<Plan | "new" | null>(null);

  if (summary === undefined || plans === undefined || devs === undefined) return <ListSkeleton />;
  const { canManage } = summary.role;

  const archive = async (p: Plan) => {
    try {
      await setArchived({ planId: p._id, archived: !p.archived });
      animatedToast.success(p.archived ? "Plan restored" : "Plan archived", { description: p.terms.name });
    } catch (e) {
      animatedToast.error("Could not change the plan", { description: getErrorMessage(e) });
    }
  };

  return (
    <div className="space-y-6">
      <StayPageHeader
        back={{ href: "/app/dev", label: "SyncDev" }}
        title="Payment plans"
        description={canManage ? "Set each developer's terms once. Agents pick a plan when they sell a stand." : "The plans agents can pick when they sell a stand."}
        actions={
          canManage && (
            <Button className="h-11 gap-2 px-5" onClick={() => setEditing("new")}>
              <Plus className="h-4 w-4" />
              New plan
            </Button>
          )
        }
      />

      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" className="h-4 w-4" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />
        Show archived plans
      </label>

      {plans.length === 0 ? (
        <EmptyState
          icon={ListChecks}
          title="No payment plans yet"
          description={canManage ? "Add a plan with its deposit, months, interest and fees." : "Ask a director or sales manager to add the first plan."}
          action={canManage ? <Button onClick={() => setEditing("new")}>New plan</Button> : undefined}
        />
      ) : (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {plans.map((p) => (
            <div key={p._id} className={`rounded-[20px] border border-border bg-card-bg p-4 shadow-[var(--shadow-card)] ${p.archived ? "opacity-70" : ""}`}>
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="font-semibold break-words">{p.terms.name}</p>
                  <p className="mt-1 text-sm text-text-muted">{p.summary}</p>
                </div>
                {p.archived && <Badge variant="neutral">Archived</Badge>}
              </div>
              <dl className="mt-3 space-y-1 text-sm">
                <div className="flex gap-2">
                  <dt className="text-text-muted">On</dt>
                  <dd className="min-w-0 break-words">{p.developmentIds.length === 0 ? "All developments" : p.developments.join(", ") || "-"}</dd>
                </div>
                {p.terms.milestones.length > 0 && (
                  <div className="flex gap-2">
                    <dt className="text-text-muted">Milestones</dt>
                    <dd className="min-w-0 break-words">{p.terms.milestones.map((m) => `${m.label} at ${m.pct}%`).join(", ")}</dd>
                  </div>
                )}
                {(p.terms.overdueRatePctPerMonth ?? 0) > 0 && (
                  <div className="flex gap-2">
                    <dt className="text-text-muted">Late</dt>
                    <dd>
                      {p.terms.overdueRatePctPerMonth}% a month
                      {p.terms.graceDays ? ` after ${p.terms.graceDays} days` : ""}
                      {p.terms.autoChargeOverdue ? ", charged automatically" : ""}
                    </dd>
                  </div>
                )}
                {p.terms.commissionOnInterest && <p className="text-text-muted">Commission on interest too</p>}
              </dl>
              {canManage && (
                <div className="mt-3 flex flex-wrap gap-2">
                  {!p.archived && (
                    <Button variant="secondary" size="sm" className="gap-1.5" onClick={() => setEditing(p)}>
                      <Pencil className="h-3.5 w-3.5" />
                      Edit
                    </Button>
                  )}
                  <Button variant="ghost" size="sm" className="gap-1.5" onClick={() => archive(p)}>
                    {p.archived ? <ArchiveRestore className="h-3.5 w-3.5" /> : <Archive className="h-3.5 w-3.5" />}
                    {p.archived ? "Restore" : "Archive"}
                  </Button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {editing && <PlanFormModal plan={editing === "new" ? null : editing} devs={devs.map((d) => ({ _id: d._id, name: d.name }))} onClose={() => setEditing(null)} />}
    </div>
  );
}

// ── Plan form ────────────────────────────────────────────────────────

type FeeRow = { label: string; value: string; mode: "amount" | "pct" };
type MilestoneRow = { label: string; pct: string };

const str = (n: number | undefined) => (n === undefined || n === null ? "" : String(n));

/** A typed number, undefined when blank, NaN when not a number. */
function opt(s: string): number | undefined {
  return s.trim() ? parseAmount(s) : undefined;
}

function PlanFormModal({ plan, devs, onClose }: { plan: Plan | null; devs: Array<{ _id: Id<"finDevelopments">; name: string }>; onClose: () => void }) {
  const create = useMutation(api.dev.plans.create);
  const update = useMutation(api.dev.plans.update);
  const t = plan?.terms;
  const [name, setName] = React.useState(t?.name ?? "");
  const [priceAdjust, setPriceAdjust] = React.useState(str(t?.priceAdjustPct));
  const [depositMode, setDepositMode] = React.useState<"pct" | "amount">(t?.depositAmount ? "amount" : "pct");
  const [deposit, setDeposit] = React.useState(t?.depositAmount ? str(t.depositAmount) : str(t?.depositPct));
  const [depositParts, setDepositParts] = React.useState(str(t?.depositParts ?? 1));
  const [months, setMonths] = React.useState(str(t?.months ?? 12));
  const [monthsMin, setMonthsMin] = React.useState(str(t?.monthsMin));
  const [monthsMax, setMonthsMax] = React.useState(str(t?.monthsMax));
  const [interestMethod, setInterestMethod] = React.useState<InterestMethod>(t?.interestMethod ?? "none");
  const [interestPct, setInterestPct] = React.useState(str(t?.interestPctPerYear));
  const [fees, setFees] = React.useState<FeeRow[]>(
    (t?.fees ?? []).map((f) => ({ label: f.label, value: f.pct ? str(f.pct) : str(f.amount), mode: f.pct ? "pct" : "amount" }))
  );
  const [cashDiscount, setCashDiscount] = React.useState(str(t?.cashDiscountPct));
  const [milestones, setMilestones] = React.useState<MilestoneRow[]>((t?.milestones ?? []).map((m) => ({ label: m.label, pct: str(m.pct) })));
  const [overdueRate, setOverdueRate] = React.useState(str(t?.overdueRatePctPerMonth));
  const [autoCharge, setAutoCharge] = React.useState(t?.autoChargeOverdue ?? false);
  const [graceDays, setGraceDays] = React.useState(str(t?.graceDays));
  const [commissionOnInterest, setCommissionOnInterest] = React.useState(t?.commissionOnInterest ?? false);
  const [developmentIds, setDevelopmentIds] = React.useState<string[]>(plan?.developmentIds ?? []);
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  /** The typed form as plan terms, or what is wrong with it. */
  const built = React.useMemo((): { terms: PlanTerms } | { error: string } => {
    const numbers: Array<[string, number | undefined]> = [
      ["price change", opt(priceAdjust)],
      ["deposit", opt(deposit)],
      ["deposit parts", opt(depositParts)],
      ["months", opt(months)],
      ["shortest term", opt(monthsMin)],
      ["longest term", opt(monthsMax)],
      ["interest rate", interestMethod === "none" ? undefined : opt(interestPct)],
      ["discount", opt(cashDiscount)],
      ["late interest", opt(overdueRate)],
      ["grace days", opt(graceDays)],
    ];
    const bad = numbers.find(([, n]) => n !== undefined && Number.isNaN(n));
    if (bad) return { error: `Check the ${bad[0]}: it is not a number.` };
    const dep = opt(deposit);
    const terms: PlanTerms = {
      name: name.trim(),
      priceAdjustPct: opt(priceAdjust) || undefined,
      depositPct: depositMode === "pct" ? dep : undefined,
      depositAmount: depositMode === "amount" ? dep : undefined,
      depositParts: opt(depositParts) ?? 1,
      months: opt(months) ?? 0,
      monthsMin: opt(monthsMin),
      monthsMax: opt(monthsMax),
      interestMethod,
      interestPctPerYear: interestMethod === "none" ? undefined : opt(interestPct),
      fees: [],
      cashDiscountPct: opt(cashDiscount) || undefined,
      milestones: [],
      overdueRatePctPerMonth: opt(overdueRate),
      autoChargeOverdue: autoCharge || undefined,
      graceDays: opt(graceDays),
      commissionOnInterest: commissionOnInterest || undefined,
    };
    for (const f of fees) {
      if (!f.label.trim() && !f.value.trim()) continue;
      const v = opt(f.value);
      if (v !== undefined && Number.isNaN(v)) return { error: `Check the fee ${f.label || ""}: it is not a number.` };
      terms.fees.push({ label: f.label.trim(), amount: f.mode === "amount" ? v : undefined, pct: f.mode === "pct" ? v : undefined });
    }
    for (const m of milestones) {
      if (!m.label.trim() && !m.pct.trim()) continue;
      const v = opt(m.pct);
      if (v !== undefined && Number.isNaN(v)) return { error: `Check the milestone ${m.label || ""}: it is not a number.` };
      terms.milestones.push({ label: m.label.trim(), pct: v ?? 0 });
    }
    const err = checkTerms(terms);
    return err ? { error: err } : { terms };
  }, [
    name,
    priceAdjust,
    depositMode,
    deposit,
    depositParts,
    months,
    monthsMin,
    monthsMax,
    interestMethod,
    interestPct,
    fees,
    cashDiscount,
    milestones,
    overdueRate,
    autoCharge,
    graceDays,
    commissionOnInterest,
  ]);

  const submit = async () => {
    setError(null);
    if ("error" in built) return setError(built.error);
    const ids = developmentIds as Id<"finDevelopments">[];
    setBusy(true);
    try {
      if (plan) {
        await update({ planId: plan._id, terms: built.terms, developmentIds: ids });
        animatedToast.success("Plan updated", { description: built.terms.name });
      } else {
        await create({ terms: built.terms, developmentIds: ids });
        animatedToast.success("Plan added", { description: built.terms.name });
      }
      onClose();
    } catch (e) {
      setError(getErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const setFee = (i: number, patch: Partial<FeeRow>) => setFees((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const setMilestone = (i: number, patch: Partial<MilestoneRow>) => setMilestones((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const toggleDev = (id: string) => setDevelopmentIds((ids) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]));

  return (
    <Modal
      open
      title={plan ? `Edit ${plan.terms.name}` : "New payment plan"}
      description={plan ? "Sales already made keep the terms they were signed on." : "Agents pick this plan when they sell a stand."}
      onClose={onClose}
      footer={<ModalFooter busy={busy} onClose={onClose} onSubmit={submit} label={plan ? "Save" : "Add plan"} />}
    >
      <div className="space-y-5">
        <FormError message={error} />

        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-2">
            <Label>Plan name</Label>
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="30% down, 24 months" autoFocus={!plan} />
          </div>
          <div className="space-y-2">
            <Label>Price change % (optional)</Label>
            <Input inputMode="decimal" value={priceAdjust} onChange={(e) => setPriceAdjust(e.target.value)} placeholder="10 for a terms price, -5 for cash" />
          </div>
        </div>

        <fieldset className="space-y-3">
          <legend className="text-sm font-semibold">Deposit</legend>
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="space-y-2">
              <Label>Deposit as</Label>
              <Select value={depositMode} onChange={(e) => setDepositMode(e.target.value as "pct" | "amount")}>
                <option value="pct">% of the price</option>
                <option value="amount">An amount</option>
              </Select>
            </div>
            <div className="space-y-2">
              <Label>{depositMode === "pct" ? "Deposit %" : "Deposit amount"}</Label>
              <Input inputMode="decimal" value={deposit} onChange={(e) => setDeposit(e.target.value)} placeholder="Blank for none" />
            </div>
            <div className="space-y-2">
              <Label>Paid in (monthly parts)</Label>
              <Input inputMode="numeric" value={depositParts} onChange={(e) => setDepositParts(e.target.value)} placeholder="1" />
            </div>
          </div>
        </fieldset>

        <fieldset className="space-y-3">
          <legend className="text-sm font-semibold">Months and interest</legend>
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="space-y-2">
              <Label>Usual months</Label>
              <Input inputMode="numeric" value={months} onChange={(e) => setMonths(e.target.value)} />
            </div>
            <div className="space-y-2">
              <Label>Shortest (optional)</Label>
              <Input inputMode="numeric" value={monthsMin} onChange={(e) => setMonthsMin(e.target.value)} />
            </div>
            <div className="space-y-2">
              <Label>Longest (optional)</Label>
              <Input inputMode="numeric" value={monthsMax} onChange={(e) => setMonthsMax(e.target.value)} />
            </div>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-2">
              <Label>Interest</Label>
              <Select value={interestMethod} onChange={(e) => setInterestMethod(e.target.value as InterestMethod)}>
                <option value="none">None</option>
                <option value="flat">Flat</option>
                <option value="reducing">Reducing balance</option>
              </Select>
            </div>
            {interestMethod !== "none" && (
              <div className="space-y-2">
                <Label>% a year</Label>
                <Input inputMode="decimal" value={interestPct} onChange={(e) => setInterestPct(e.target.value)} placeholder="12" />
              </div>
            )}
          </div>
          <div className="space-y-2 sm:w-1/2 sm:pr-1.5">
            <Label>Discount % for paying in full (optional)</Label>
            <Input inputMode="decimal" value={cashDiscount} onChange={(e) => setCashDiscount(e.target.value)} />
          </div>
        </fieldset>

        <fieldset className="space-y-3">
          <legend className="text-sm font-semibold">Once-off fees</legend>
          {fees.map((f, i) => (
            <div key={i} className="grid grid-cols-[1fr_7rem_6rem_auto] items-end gap-2">
              <Input aria-label="Fee" value={f.label} onChange={(e) => setFee(i, { label: e.target.value })} placeholder="Agreement of sale fee" />
              <Input aria-label="Amount or %" inputMode="decimal" value={f.value} onChange={(e) => setFee(i, { value: e.target.value })} />
              <Select aria-label="Amount or %" value={f.mode} onChange={(e) => setFee(i, { mode: e.target.value as FeeRow["mode"] })}>
                <option value="amount">Amount</option>
                <option value="pct">% of price</option>
              </Select>
              <Button variant="ghost" className="h-10 w-10 p-0" aria-label="Remove fee" onClick={() => setFees((rs) => rs.filter((_, j) => j !== i))}>
                <Trash2 className="h-4 w-4" />
              </Button>
            </div>
          ))}
          <Button variant="secondary" size="sm" className="gap-1.5" onClick={() => setFees((rs) => [...rs, { label: "", value: "", mode: "amount" }])}>
            <Plus className="h-3.5 w-3.5" />
            Add fee
          </Button>
        </fieldset>

        <fieldset className="space-y-3">
          <legend className="text-sm font-semibold">Milestones</legend>
          <p className="text-xs text-text-muted">Reached when the buyer has paid this share of the price, e.g. May build at 60%.</p>
          {milestones.map((m, i) => (
            <div key={i} className="grid grid-cols-[1fr_6rem_auto] items-end gap-2">
              <Input aria-label="Milestone" value={m.label} onChange={(e) => setMilestone(i, { label: e.target.value })} placeholder="May build" />
              <Input aria-label="% paid" inputMode="decimal" value={m.pct} onChange={(e) => setMilestone(i, { pct: e.target.value })} placeholder="60" />
              <Button variant="ghost" className="h-10 w-10 p-0" aria-label="Remove milestone" onClick={() => setMilestones((rs) => rs.filter((_, j) => j !== i))}>
                <Trash2 className="h-4 w-4" />
              </Button>
            </div>
          ))}
          <Button variant="secondary" size="sm" className="gap-1.5" onClick={() => setMilestones((rs) => [...rs, { label: "", pct: "" }])}>
            <Plus className="h-3.5 w-3.5" />
            Add milestone
          </Button>
        </fieldset>

        <fieldset className="space-y-3">
          <legend className="text-sm font-semibold">Late payments</legend>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-2">
              <Label>Interest % a month (optional)</Label>
              <Input inputMode="decimal" value={overdueRate} onChange={(e) => setOverdueRate(e.target.value)} placeholder="Blank for the development's rate" />
            </div>
            <div className="space-y-2">
              <Label>Grace days (optional)</Label>
              <Input inputMode="numeric" value={graceDays} onChange={(e) => setGraceDays(e.target.value)} placeholder="0" />
            </div>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" className="h-4 w-4" checked={autoCharge} onChange={(e) => setAutoCharge(e.target.checked)} />
            Charge late interest automatically each month
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" className="h-4 w-4" checked={commissionOnInterest} onChange={(e) => setCommissionOnInterest(e.target.checked)} />
            Commission on interest too
          </label>
        </fieldset>

        <fieldset className="space-y-2">
          <legend className="text-sm font-semibold">Developments</legend>
          <p className="text-xs text-text-muted">Tick none to offer it on every development.</p>
          {devs.length === 0 ? (
            <p className="text-sm text-text-muted">No developments yet.</p>
          ) : (
            <div className="grid gap-1.5 sm:grid-cols-2">
              {devs.map((d) => (
                <label key={d._id} className="flex items-center gap-2 text-sm">
                  <input type="checkbox" className="h-4 w-4" checked={developmentIds.includes(d._id)} onChange={() => toggleDev(d._id)} />
                  {d.name}
                </label>
              ))}
            </div>
          )}
        </fieldset>

        <PlanExample built={built} />
      </div>
    </Modal>
  );
}

/** A worked example on a 24,000 stand starting today. */
function PlanExample({ built }: { built: { terms: PlanTerms } | { error: string } }) {
  const example = React.useMemo((): { g: GeneratedSchedule; full: GeneratedSchedule | null } | null => {
    if ("error" in built) return null;
    const start = todayLocal();
    const firstDue = addMonths(start, Math.max(1, built.terms.depositParts ?? 1));
    try {
      const g = generateSchedule(EXAMPLE_PRICE, built.terms, { start, firstDue });
      const full = built.terms.cashDiscountPct ? generateSchedule(EXAMPLE_PRICE, built.terms, { start, firstDue, payInFull: true }) : null;
      return { g, full };
    } catch {
      return null;
    }
  }, [built]);

  return (
    <div className="rounded-[10px] border border-border bg-surface-2 p-3 text-sm">
      <p className="font-semibold">Example on a {num(EXAMPLE_PRICE)} stand, starting today</p>
      {!example ? (
        <p className="mt-1 text-text-muted">{"error" in built ? built.error : "Fill in the plan to see an example."}</p>
      ) : (
        <>
          <p className="mt-1 text-text-muted">{describeTerms((built as { terms: PlanTerms }).terms)}</p>
          <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 sm:grid-cols-3">
            <Fact label="Price on this plan" value={num(example.g.price)} />
            <Fact label="Deposit" value={num(example.g.deposit)} />
            <Fact label="Monthly" value={example.g.monthly ? num(example.g.monthly) : "-"} />
            <Fact label="Total interest" value={num(example.g.totalInterest)} />
            <Fact label="Fees" value={num(example.g.totalFees)} />
            <Fact label="Buyer pays in all" value={num(example.g.total)} />
            {example.full && <Fact label="Paid in full" value={num(example.full.total)} />}
          </dl>
        </>
      )}
    </div>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs text-text-muted">{label}</dt>
      <dd className="font-medium">{value}</dd>
    </div>
  );
}
