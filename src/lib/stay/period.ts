/**
 * Statement periods for SyncStay screens: the presets behind PeriodPicker and
 * the slicing that turns a whole running statement into one period, with a
 * balance brought forward and a closing balance. Pure, so it is unit tested.
 */
import { addMonths, dateLabel, periodRange, round2 } from "../../../convex/stay/ledger";

export type PeriodPreset = "all" | "this_month" | "last_month" | "last_3_months" | "this_year" | "custom";

/** from/to are "YYYY-MM-DD"; empty means open-ended (only for "all"). */
export type Period = { preset: PeriodPreset; from: string; to: string };

export const PERIOD_PRESETS: { value: PeriodPreset; label: string }[] = [
  { value: "all", label: "Whole lease" },
  { value: "this_month", label: "This month" },
  { value: "last_month", label: "Last month" },
  { value: "last_3_months", label: "Last 3 months" },
  { value: "this_year", label: "This year" },
  { value: "custom", label: "Choose dates" },
];

/**
 * The dates a preset covers on `today`. "Last 3 months" is the two months
 * before this one plus this month to date, matching how agencies quote it.
 */
export function presetPeriod(preset: PeriodPreset, today: string, custom?: { from: string; to: string }): Period {
  const month = today.slice(0, 7);
  switch (preset) {
    case "all":
      return { preset, from: "", to: "" };
    case "this_month":
      return { preset, from: periodRange(month).from, to: today };
    case "last_month":
      return { preset, ...periodRange(addMonths(month, -1)) };
    case "last_3_months":
      return { preset, from: periodRange(addMonths(month, -2)).from, to: today };
    case "this_year":
      return { preset, from: `${today.slice(0, 4)}-01-01`, to: today };
    case "custom": {
      const from = custom?.from || periodRange(month).from;
      const to = custom?.to || today;
      return from <= to ? { preset, from, to } : { preset, from: to, to: from };
    }
  }
}

/** "1 Dec 2026 to 31 Dec 2026", or "Whole lease" for an open period. */
export function periodTitle(p: Period): string {
  if (!p.from && !p.to) return "Whole lease";
  if (!p.from) return `Up to ${dateLabel(p.to)}`;
  if (!p.to) return `From ${dateLabel(p.from)}`;
  return `${dateLabel(p.from)} to ${dateLabel(p.to)}`;
}

type Line = { date: string; debit: number; credit: number; balance: number };

export type PeriodStatement<L extends Line> = {
  /** Balance at the end of the day before `from` (0 when nothing came before). */
  broughtForward: number;
  lines: L[];
  charged: number;
  paid: number;
  /** Balance at the end of `to`: brought forward + charged - paid. */
  closing: number;
};

/**
 * Cut a running statement (sorted by date, as buildStatement returns it) to
 * one period. Line balances are kept as they are, so they still read as the
 * running balance of the whole account.
 */
export function sliceStatement<L extends Line>(lines: L[], period: { from: string; to: string }): PeriodStatement<L> {
  const { from, to } = period;
  let broughtForward = 0;
  const inPeriod: L[] = [];
  for (const l of lines) {
    if (from && l.date < from) {
      broughtForward = l.balance;
      continue;
    }
    if (to && l.date > to) continue;
    inPeriod.push(l);
  }
  let charged = 0;
  let paid = 0;
  for (const l of inPeriod) {
    charged = round2(charged + l.debit);
    paid = round2(paid + l.credit);
  }
  const closing = inPeriod.length ? inPeriod[inPeriod.length - 1].balance : broughtForward;
  return { broughtForward: round2(broughtForward), lines: inPeriod, charged, paid, closing: round2(closing) };
}
