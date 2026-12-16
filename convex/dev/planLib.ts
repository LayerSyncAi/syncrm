/**
 * Saved payment plans (Sync Dev 1.1 to 1.4), kept pure so the sell form, the
 * server and the tests share one schedule generator: (price, plan) to rows.
 *
 * A plan's settings are copied onto each sale when it is made, so editing a
 * plan later never changes a sale already signed.
 */
import { round2 } from "../stay/ledger";

export type InterestMethod = "none" | "flat" | "reducing";

export type PlanFee = { label: string; amount?: number; pct?: number };
export type PlanMilestone = { label: string; pct: number };

/** The settings a saved plan carries, and the snapshot stored on a sale. */
export type PlanTerms = {
  name: string;
  /** Terms price against the stand's list price: +10 for a terms price 10% up, -5 for a cash price. */
  priceAdjustPct?: number;
  /** Deposit as a share of the price, or a fixed amount. Neither means no deposit. */
  depositPct?: number;
  depositAmount?: number;
  /** Pay the deposit in this many monthly parts (1 = all at once). */
  depositParts?: number;
  /** Monthly instalments after the deposit. A range lets the agent pick within it. */
  months: number;
  monthsMin?: number;
  monthsMax?: number;
  interestMethod: InterestMethod;
  interestPctPerYear?: number;
  fees: PlanFee[];
  /** Off the price when the buyer pays everything up front. */
  cashDiscountPct?: number;
  milestones: PlanMilestone[];
  /** Late-payment interest (1.4): % a month on overdue amounts. */
  overdueRatePctPerMonth?: number;
  autoChargeOverdue?: boolean;
  graceDays?: number;
  /** Commission on interest too. Off by default: commission is on the stand price. */
  commissionOnInterest?: boolean;
};

export type ScheduleRow = {
  dueDate: string;
  amount: number;
  label: string;
  kind: "plan" | "fee";
  /** The interest part of a plan row; the rest is capital. */
  interest?: number;
};

export type GeneratedSchedule = {
  /** The sale price: the stand price after the plan's adjustment or cash discount. */
  price: number;
  rows: ScheduleRow[];
  deposit: number;
  monthly: number;
  totalInterest: number;
  totalFees: number;
  total: number;
};

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** The same day `n` months on, or that month's last day when it is shorter. */
export function addMonths(date: string, n: number): string {
  const [y, m, d] = date.split("-").map(Number);
  const first = new Date(Date.UTC(y, m - 1 + n, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  first.setUTCDate(Math.min(d, last));
  return first.toISOString().slice(0, 10);
}

/** What is wrong with a plan's settings, or null. Shared by the plan form and the server. */
export function checkTerms(t: PlanTerms): string | null {
  if (!t.name.trim()) return "Name the plan";
  if (t.depositPct !== undefined && !(t.depositPct >= 0 && t.depositPct <= 100)) return "Deposit must be between 0 and 100%";
  if (t.depositAmount !== undefined && !(t.depositAmount >= 0)) return "Deposit cannot be negative";
  if (t.depositParts !== undefined && !(Number.isInteger(t.depositParts) && t.depositParts >= 1 && t.depositParts <= 24)) return "Split the deposit into 1 to 24 parts";
  if (!(Number.isInteger(t.months) && t.months >= 0 && t.months <= 360)) return "Months must be a whole number up to 360";
  if (t.monthsMin !== undefined && t.monthsMax !== undefined && t.monthsMin > t.monthsMax) return "The shortest term is longer than the longest";
  if (t.monthsMin !== undefined && t.months < t.monthsMin) return "The usual term is shorter than the shortest allowed";
  if (t.monthsMax !== undefined && t.months > t.monthsMax) return "The usual term is longer than the longest allowed";
  if (t.interestMethod !== "none" && !((t.interestPctPerYear ?? 0) > 0 && (t.interestPctPerYear ?? 0) <= 100)) return "Enter the yearly interest rate";
  if (t.priceAdjustPct !== undefined && !(t.priceAdjustPct > -100 && t.priceAdjustPct <= 100)) return "Price change must be between -100 and 100%";
  if (t.cashDiscountPct !== undefined && !(t.cashDiscountPct >= 0 && t.cashDiscountPct < 100)) return "Discount must be under 100%";
  for (const f of t.fees) {
    if (!f.label.trim()) return "Name each fee";
    if (!((f.amount ?? 0) > 0 || (f.pct ?? 0) > 0)) return `Enter an amount or % for ${f.label}`;
  }
  for (const m of t.milestones) {
    if (!m.label.trim()) return "Name each milestone";
    if (!(m.pct > 0 && m.pct <= 100)) return `${m.label} needs a % between 1 and 100`;
  }
  if (t.overdueRatePctPerMonth !== undefined && !(t.overdueRatePctPerMonth >= 0 && t.overdueRatePctPerMonth <= 20)) return "Late interest must be between 0 and 20% a month";
  if (t.graceDays !== undefined && !(Number.isInteger(t.graceDays) && t.graceDays >= 0 && t.graceDays <= 90)) return "Grace period must be 0 to 90 days";
  return null;
}

/** Spread `total` over `n` rows of whole cents, the last absorbing rounding. Works in cents to avoid float drift. */
function spread(total: number, n: number): number[] {
  if (n <= 0) return [];
  const cents = Math.round(total * 100);
  const each = Math.floor(cents / n);
  return Array.from({ length: n }, (_, i) => (i === n - 1 ? cents - each * (n - 1) : each) / 100);
}

/**
 * The schedule for a stand on a plan. `start` is the deposit (and fee) date,
 * `firstDue` the first monthly instalment. `months` overrides the plan's
 * usual term within its range. `payInFull` takes the cash discount and
 * puts everything on `start`.
 */
export function generateSchedule(
  standPrice: number,
  t: PlanTerms,
  opts: { start: string; firstDue: string; months?: number; payInFull?: boolean; deposit?: number }
): GeneratedSchedule {
  if (!DATE_RE.test(opts.start) || !DATE_RE.test(opts.firstDue)) throw new Error("Pick valid dates");
  // Paid in full: the cash price after the discount. On terms: the terms price.
  const price = opts.payInFull ? round2(standPrice * (1 - (t.cashDiscountPct ?? 0) / 100)) : round2(standPrice * (1 + (t.priceAdjustPct ?? 0) / 100));
  // Fees as a % are on the price the buyer actually pays.
  const fees: ScheduleRow[] = t.fees
    .map((f) => ({ label: f.label.trim(), amount: round2((f.amount ?? 0) + (price * (f.pct ?? 0)) / 100) }))
    .filter((f) => f.amount > 0)
    .map((f) => ({ dueDate: opts.start, amount: f.amount, label: f.label, kind: "fee" as const }));
  const totalFees = round2(fees.reduce((a, f) => a + f.amount, 0));

  if (opts.payInFull) {
    const rows: ScheduleRow[] = [{ dueDate: opts.start, amount: price, label: "Full payment", kind: "plan" }, ...fees];
    return { price, rows, deposit: price, monthly: 0, totalInterest: 0, totalFees, total: round2(price + totalFees) };
  }

  const deposit = round2(Math.min(price, opts.deposit ?? (t.depositAmount ?? (price * (t.depositPct ?? 0)) / 100)));
  const rows: ScheduleRow[] = [];
  const parts = Math.max(1, t.depositParts ?? 1);
  if (deposit > 0) {
    spread(deposit, parts).forEach((amount, i) =>
      rows.push({ dueDate: addMonths(opts.start, i), amount, label: parts === 1 ? "Deposit" : `Deposit ${i + 1} of ${parts}`, kind: "plan" })
    );
  }
  rows.push(...fees);

  const principal = round2(price - deposit);
  const n = Math.max(0, Math.floor(opts.months ?? t.months));
  let totalInterest = 0;
  let monthly = 0;
  if (principal > 0 && n === 0) {
    rows.push({ dueDate: opts.firstDue, amount: principal, label: "Balance", kind: "plan" });
  } else if (principal > 0) {
    const yearly = t.interestMethod === "none" ? 0 : t.interestPctPerYear ?? 0;
    const capital = spread(principal, n);
    let interest: number[];
    if (yearly > 0 && t.interestMethod === "flat") {
      interest = spread(round2((principal * yearly * n) / 1200), n);
    } else if (yearly > 0 && t.interestMethod === "reducing") {
      // Equal payments; each month's interest is on the balance still owed.
      // The payment is worked out again each month on what is left, so
      // rounding never piles up in the last instalment.
      const r = yearly / 1200;
      let balance = principal;
      interest = [];
      for (let i = 0; i < n; i++) {
        const left = n - i;
        const payment = round2((balance * r) / (1 - Math.pow(1 + r, -left)));
        const int = round2(balance * r);
        const cap = i === n - 1 ? balance : Math.min(balance, round2(payment - int));
        capital[i] = cap;
        interest.push(int);
        balance = round2(balance - cap);
      }
    } else {
      interest = capital.map(() => 0);
    }
    for (let i = 0; i < n; i++) {
      const amount = round2(capital[i] + interest[i]);
      rows.push({ dueDate: addMonths(opts.firstDue, i), amount, label: `Instalment ${i + 1}`, kind: "plan", ...(interest[i] > 0 ? { interest: interest[i] } : {}) });
    }
    totalInterest = round2(interest.reduce((a, x) => a + x, 0));
    monthly = rows.find((r) => r.label === "Instalment 1")?.amount ?? 0;
  }
  const total = round2(rows.reduce((a, r) => a + r.amount, 0));
  return { price, rows, deposit, monthly, totalInterest, totalFees, total };
}

/** The capital part of a schedule: plan rows less their interest. Must equal the sale price. */
export function capitalOf(rows: Array<{ amount: number; kind?: string; interest?: number }>): number {
  return round2(rows.filter((r) => (r.kind ?? "plan") === "plan").reduce((a, r) => a + r.amount - (r.interest ?? 0), 0));
}

/**
 * The part of a new payment that pays off stand price, for commission (1.3).
 * Money is allocated oldest row first, as statements do. Plan interest,
 * late-payment interest and once-off fees earn no commission (plan interest
 * does when the plan says so).
 */
export function capitalShare(
  schedule: Array<{ dueDate: string; amount: number; kind?: string; interest?: number }>,
  paidBefore: number,
  amount: number,
  opts: { includePlanInterest?: boolean } = {}
): number {
  let skip = round2(Math.max(0, paidBefore));
  let left = round2(amount);
  let capital = 0;
  const rows = [...schedule].sort((a, b) => (a.dueDate < b.dueDate ? -1 : a.dueDate > b.dueDate ? 1 : 0));
  for (const r of rows) {
    if (left <= 0) break;
    const fromSkip = Math.min(skip, r.amount);
    skip = round2(skip - fromSkip);
    const open = round2(r.amount - fromSkip);
    if (open <= 0) continue;
    const take = Math.min(open, left);
    left = round2(left - take);
    const kind = r.kind ?? "plan";
    // Fees and late-payment interest earn no commission; plan interest only when the plan says so.
    const share = kind === "fee" || kind === "interest" ? 0 : r.interest && !opts.includePlanInterest ? (r.amount - r.interest) / r.amount : 1;
    capital += take * share;
  }
  // Paid beyond the plan counts as price.
  capital += Math.max(0, left);
  return round2(capital);
}

/** Milestones reached, by capital paid against the price. */
export function milestonesReached(milestones: PlanMilestone[], capitalPaid: number, price: number) {
  const pct = price > 0 ? (capitalPaid / price) * 100 : 0;
  return milestones.map((m) => ({ ...m, reached: pct + 1e-9 >= m.pct }));
}

/** A deposit typed as "25%" or "2500": a percentage of `price`, or an amount. */
export function parseDeposit(input: string, price: number): number | null {
  const s = input.trim().replace(/[\s,]/g, "");
  if (!s) return 0;
  const pct = s.match(/^(\d+(?:\.\d+)?)%$/);
  if (pct) {
    const p = Number(pct[1]);
    return p <= 100 ? round2((price * p) / 100) : null;
  }
  const n = Number(s.replace(/^[A-Za-z$]+/, ""));
  return Number.isFinite(n) && n >= 0 ? round2(n) : null;
}

/** One line describing a plan, for the plan list and the sell form. */
export function describeTerms(t: PlanTerms): string {
  const parts: string[] = [];
  if (t.priceAdjustPct) parts.push(`price ${t.priceAdjustPct > 0 ? "+" : ""}${t.priceAdjustPct}%`);
  if (t.depositAmount) parts.push(`deposit ${t.depositAmount}`);
  else if (t.depositPct) parts.push(`${t.depositPct}% deposit`);
  if ((t.depositParts ?? 1) > 1) parts.push(`in ${t.depositParts} parts`);
  const range = t.monthsMin !== undefined && t.monthsMax !== undefined && t.monthsMin !== t.monthsMax ? ` (${t.monthsMin} to ${t.monthsMax})` : "";
  if (t.months) parts.push(`${t.months} months${range}`);
  if (t.interestMethod !== "none" && t.interestPctPerYear) parts.push(`${t.interestPctPerYear}% a year ${t.interestMethod === "flat" ? "flat" : "reducing balance"}`);
  else parts.push("no interest");
  if (t.fees.length) parts.push(`${t.fees.length} ${t.fees.length === 1 ? "fee" : "fees"}`);
  if (t.cashDiscountPct) parts.push(`${t.cashDiscountPct}% off paid in full`);
  return parts.join(", ");
}

/** Late-payment interest is charged only on what has been overdue longer than the grace period. */
export function overdueBeyondGrace(rows: Array<{ dueDate: string; amount: number; paid: number }>, today: string, graceDays: number): number {
  const cutoff = new Date(Date.parse(`${today}T00:00:00Z`) - graceDays * 86_400_000).toISOString().slice(0, 10);
  return round2(rows.filter((r) => r.dueDate < cutoff).reduce((a, r) => a + Math.max(0, r.amount - r.paid), 0));
}

/**
 * Whether a free stand suits a Stand lead's wishes (3.4): the development
 * they want, a size within their range and a price within their budget. A
 * lead with no wishes at all matches nothing, so agents are not flooded.
 */
export function standFits(
  stand: { developmentId: string; sizeSqm?: number | null; price: number; currency: string },
  prefs: { developmentId?: string; minSqm?: number; maxSqm?: number; budgetMax?: number; budgetCurrency?: string } | undefined
): boolean {
  if (!prefs) return false;
  const any = prefs.developmentId || prefs.minSqm !== undefined || prefs.maxSqm !== undefined || prefs.budgetMax !== undefined;
  if (!any) return false;
  if (prefs.developmentId && prefs.developmentId !== stand.developmentId) return false;
  if (prefs.minSqm !== undefined || prefs.maxSqm !== undefined) {
    if (!stand.sizeSqm) return false;
    if (prefs.minSqm !== undefined && stand.sizeSqm < prefs.minSqm) return false;
    if (prefs.maxSqm !== undefined && stand.sizeSqm > prefs.maxSqm) return false;
  }
  if (prefs.budgetMax !== undefined && prefs.budgetMax > 0 && (!prefs.budgetCurrency || prefs.budgetCurrency === stand.currency) && stand.price > prefs.budgetMax) return false;
  return true;
}
