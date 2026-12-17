/**
 * Money for one property over a period (the property page's Money tab and
 * the property statement). Pure, so it is unit tested; the query in
 * propertyMoney.ts gathers the records and calls these.
 *
 * With SyncFinance on, figures come from the landlord's ledger, so they match
 * the landlord statement. Payouts are recorded against the landlord, not a
 * property, so each payout is split across the landlord's properties by what
 * each one held just before it was paid ("split"). Money held for the
 * landlord with no property (money in without a property, imported opening
 * balances) is its own "general" share, so it takes its part of a payout and
 * the properties are not charged for it. The full payout is kept too, for the
 * consolidated view.
 */
import { addMonths, outstanding, round2, type StayCurrency } from "./ledger";

export const GENERAL = "general";

export type MoneyKind = "opening" | "received" | "commission" | "expense" | "payout" | "deposit" | "other";

/** One line on the landlord's ledger: positive adds to what is held for them. */
export type LedgerLine = {
  /** The transaction it belongs to. */
  txId: string;
  /** For a reversal, the transaction it reverses. */
  reversalOfTxId?: string | null;
  date: string;
  currency: StayCurrency;
  amount: number;
  /** The Stay property the line is for, or null for the landlord in general. */
  propertyId: string | null;
  kind: MoneyKind;
  number: string;
  description: string;
  /** The unit, where the line can be traced to one (through the lease or the expense). */
  unitId?: string | null;
};

type Shares = Map<string, number>;

function bucket(propertyId: string | null): string {
  return propertyId ?? GENERAL;
}

/**
 * Split `amount` across keys in proportion to positive weights, to the cent.
 * The rounding difference goes to the largest share, so the shares add up.
 */
export function splitByWeight(amount: number, weights: Map<string, number>): Shares {
  const positive = [...weights.entries()].filter(([, w]) => w > 0);
  const total = positive.reduce((s, [, w]) => s + w, 0);
  const out: Shares = new Map();
  if (total <= 0 || amount === 0) {
    out.set(GENERAL, round2(amount));
    return out;
  }
  let given = 0;
  let largest = positive[0][0];
  let largestWeight = -Infinity;
  for (const [k, w] of positive) {
    const share = round2((amount * w) / total);
    out.set(k, share);
    given = round2(given + share);
    if (w > largestWeight) {
      largestWeight = w;
      largest = k;
    }
  }
  const diff = round2(amount - given);
  if (diff !== 0) out.set(largest, round2((out.get(largest) ?? 0) + diff));
  return out;
}

/**
 * Walk the landlord's ledger in date order and split every payout that has
 * no property across what each property (and "general") held at that point.
 * Returns each such payout's shares by transaction id. A reversal of a
 * payout undoes the same shares.
 */
export function allocatePayouts(lines: LedgerLine[]): Map<string, Shares> {
  const sorted = lines.map((l, i) => ({ l, i })).sort((a, b) => (a.l.date !== b.l.date ? (a.l.date < b.l.date ? -1 : 1) : a.i - b.i));
  const held = new Map<StayCurrency, Map<string, number>>();
  const shares = new Map<string, Shares>();
  const add = (cur: StayCurrency, key: string, amount: number) => {
    if (!held.has(cur)) held.set(cur, new Map());
    const m = held.get(cur)!;
    m.set(key, round2((m.get(key) ?? 0) + amount));
  };
  for (const { l } of sorted) {
    if (l.kind === "payout" && l.propertyId === null) {
      let s: Shares;
      const original = l.reversalOfTxId ? shares.get(l.reversalOfTxId) : undefined;
      if (original) {
        s = new Map([...original.entries()].map(([k, v]) => [k, round2(-v)]));
      } else {
        s = splitByWeight(l.amount, held.get(l.currency) ?? new Map());
      }
      shares.set(l.txId, s);
      for (const [k, v] of s) add(l.currency, k, v);
    } else {
      add(l.currency, bucket(l.propertyId), l.amount);
    }
  }
  return shares;
}

export type MoneyRow = {
  date: string;
  number: string;
  description: string;
  kind: MoneyKind;
  /** This property's amount: positive is money in, negative money out. */
  amount: number;
  /** A payout's full amount across all the landlord's properties. */
  fullAmount?: number;
};

export type MonthRow = {
  month: string;
  charged: number;
  received: number;
  commission: number;
  expenses: number;
  payouts: number;
  payoutsFull: number;
};

export type CurrencyMoney = {
  currency: StayCurrency;
  /** Held for this property at the start of the period; null when it cannot be told (a unit, or SyncFinance off). */
  broughtForward: number | null;
  charged: number;
  received: number;
  arrears: number;
  commission: number;
  expenses: number;
  depositApplied: number;
  /** This property's share of payouts in the period; null when it cannot be told. */
  payouts: number | null;
  /** The landlord's whole payouts in the period, across all their properties. */
  payoutsFull: number | null;
  /** Held for this property at the end of the period. */
  closing: number | null;
  /** Held for the landlord across every property at the end of the period. */
  landlordHeld: number | null;
  moneyIn: MoneyRow[];
  moneyOut: MoneyRow[];
  months: MonthRow[];
};

export type ChargeRow = {
  dueDate: string;
  amount: number;
  amountPaid: number;
  currency: StayCurrency;
  unitId: string | null;
};

/** Every "YYYY-MM" from the month of `from` to the month of `to`. */
export function monthsBetween(from: string, to: string): string[] {
  const out: string[] = [];
  let m = from.slice(0, 7);
  const last = to.slice(0, 7);
  while (m <= last && out.length < 240) {
    out.push(m);
    m = addMonths(m, 1);
  }
  return out;
}

function emptyMonth(month: string): MonthRow {
  return { month, charged: 0, received: 0, commission: 0, expenses: 0, payouts: 0, payoutsFull: 0 };
}

/**
 * The property's money from the landlord ledger (SyncFinance on). `from` may
 * be empty for "since the start". With a unit, only lines traced to that unit
 * count, and payouts and held balances are left out (they have no unit).
 */
export function propertyMoneyFromLedger(input: {
  propertyId: string;
  from: string;
  to: string;
  unitId?: string | null;
  lines: LedgerLine[];
  charges: ChargeRow[];
}): CurrencyMoney[] {
  const { propertyId, from, to, unitId } = input;
  const byUnit = !!unitId;
  const shares = allocatePayouts(input.lines);
  const currencies = [...new Set<StayCurrency>([...input.lines.map((l) => l.currency), ...input.charges.map((c) => c.currency)])].sort();
  const firstDate = [...input.lines.map((l) => l.date), ...input.charges.map((c) => c.dueDate)].sort()[0] ?? to;
  const monthKeys = monthsBetween(from || firstDate, to);
  const out: CurrencyMoney[] = [];

  for (const currency of currencies) {
    const lines = input.lines.filter((l) => l.currency === currency);
    const months = new Map(monthKeys.map((m) => [m, emptyMonth(m)]));
    const month = (date: string) => months.get(date.slice(0, 7));
    const r: CurrencyMoney = {
      currency,
      broughtForward: byUnit ? null : 0,
      charged: 0,
      received: 0,
      arrears: 0,
      commission: 0,
      expenses: 0,
      depositApplied: 0,
      payouts: byUnit ? null : 0,
      payoutsFull: byUnit ? null : 0,
      closing: byUnit ? null : 0,
      landlordHeld: byUnit ? null : 0,
      moneyIn: [],
      moneyOut: [],
      months: [],
    };

    for (const l of lines) {
      if (l.date > to) continue;
      if (!byUnit) r.landlordHeld = round2(r.landlordHeld! + l.amount);
      const generalPayout = l.kind === "payout" && l.propertyId === null;
      if (byUnit) {
        if (l.kind === "payout" || l.propertyId !== propertyId || l.unitId !== unitId) continue;
      } else if (!generalPayout && l.propertyId !== propertyId) {
        continue;
      }
      const mine = generalPayout ? shares.get(l.txId)?.get(propertyId) ?? 0 : l.amount;
      if (from && l.date < from) {
        if (!byUnit) r.broughtForward = round2(r.broughtForward! + mine);
        continue;
      }
      if (!byUnit) r.closing = round2(r.closing! + mine);
      const m = month(l.date);
      const row: MoneyRow = { date: l.date, number: l.number, description: l.description, kind: l.kind, amount: mine };
      if (l.kind === "payout") {
        // A payout this property had no share in still shows in the
        // consolidated view, so it is listed with its full amount.
        r.payouts = round2(r.payouts! - mine);
        r.payoutsFull = round2(r.payoutsFull! - l.amount);
        if (m) {
          m.payouts = round2(m.payouts - mine);
          m.payoutsFull = round2(m.payoutsFull - l.amount);
        }
        r.moneyOut.push({ ...row, fullAmount: l.amount });
      } else if (l.kind === "received" || l.kind === "opening" || (l.kind === "other" && mine >= 0)) {
        r.received = round2(r.received + mine);
        if (m) m.received = round2(m.received + mine);
        r.moneyIn.push(row);
      } else if (l.kind === "deposit") {
        r.depositApplied = round2(r.depositApplied + mine);
        if (m) m.received = round2(m.received + mine);
        r.moneyIn.push(row);
      } else if (l.kind === "commission") {
        r.commission = round2(r.commission - mine);
        if (m) m.commission = round2(m.commission - mine);
        r.moneyOut.push(row);
      } else {
        r.expenses = round2(r.expenses - mine);
        if (m) m.expenses = round2(m.expenses - mine);
        r.moneyOut.push(row);
      }
    }
    if (!byUnit) r.closing = round2(r.broughtForward! + r.closing!);

    for (const c of input.charges) {
      if (c.currency !== currency || c.dueDate > to) continue;
      if (byUnit && c.unitId !== unitId) continue;
      r.arrears = round2(r.arrears + outstanding(c));
      if (from && c.dueDate < from) continue;
      r.charged = round2(r.charged + c.amount);
      const m = month(c.dueDate);
      if (m) m.charged = round2(m.charged + c.amount);
    }

    r.moneyIn.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    r.moneyOut.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    r.months = [...months.values()];
    const empty =
      !r.moneyIn.length && !r.moneyOut.length && !r.charged && !r.arrears && !r.broughtForward && !r.closing;
    if (!empty) out.push(r);
  }
  return out;
}

/**
 * The property's money from Sync Stay alone (SyncFinance off): rent collected
 * by payment date, deposit applied, less the management fee and expenses
 * charged to the landlord, as the Stay landlord statement works. Stay keeps
 * no payouts, so paid-to-landlord and held are left out.
 */
export function propertyMoneyFromStay(input: {
  from: string;
  to: string;
  unitId?: string | null;
  feePct: number;
  payments: Array<{ date: string; number: string; description: string; amount: number; currency: StayCurrency; unitId: string | null }>;
  depositApplied: Array<{ date: string; description: string; amount: number; currency: StayCurrency; unitId: string | null }>;
  expenses: Array<{ date: string; description: string; amount: number; currency: StayCurrency; unitId: string | null }>;
  charges: ChargeRow[];
}): CurrencyMoney[] {
  const { from, to, unitId } = input;
  const keep = (r: { unitId: string | null }) => !unitId || r.unitId === unitId;
  const inPeriod = (date: string) => (!from || date >= from) && date <= to;
  const payments = input.payments.filter((p) => keep(p) && inPeriod(p.date));
  const deposits = input.depositApplied.filter((d) => keep(d) && inPeriod(d.date));
  const expenses = input.expenses.filter((e) => keep(e) && inPeriod(e.date));
  const charges = input.charges.filter((c) => keep(c) && c.dueDate <= to);
  const currencies = [
    ...new Set<StayCurrency>([...payments, ...deposits, ...expenses].map((x) => x.currency).concat(charges.map((c) => c.currency))),
  ].sort();
  const firstDate = [...payments.map((p) => p.date), ...charges.map((c) => c.dueDate), ...expenses.map((e) => e.date)].sort()[0] ?? to;
  const monthKeys = monthsBetween(from || firstDate, to);
  const out: CurrencyMoney[] = [];
  for (const currency of currencies) {
    const months = new Map(monthKeys.map((m) => [m, emptyMonth(m)]));
    const month = (date: string) => months.get(date.slice(0, 7));
    const r: CurrencyMoney = {
      currency,
      broughtForward: null,
      charged: 0,
      received: 0,
      arrears: 0,
      commission: 0,
      expenses: 0,
      depositApplied: 0,
      payouts: null,
      payoutsFull: null,
      closing: null,
      landlordHeld: null,
      moneyIn: [],
      moneyOut: [],
      months: [],
    };
    for (const p of payments.filter((x) => x.currency === currency)) {
      const fee = round2((p.amount * input.feePct) / 100);
      r.received = round2(r.received + p.amount);
      r.commission = round2(r.commission + fee);
      const m = month(p.date);
      if (m) {
        m.received = round2(m.received + p.amount);
        m.commission = round2(m.commission + fee);
      }
      r.moneyIn.push({ date: p.date, number: p.number, description: p.description, kind: "received", amount: p.amount });
      if (fee) r.moneyOut.push({ date: p.date, number: p.number, description: `Management fee ${input.feePct}% on receipt ${p.number}`, kind: "commission", amount: -fee });
    }
    for (const d of deposits.filter((x) => x.currency === currency)) {
      r.depositApplied = round2(r.depositApplied + d.amount);
      const m = month(d.date);
      if (m) m.received = round2(m.received + d.amount);
      r.moneyIn.push({ date: d.date, number: "", description: d.description, kind: "deposit", amount: d.amount });
    }
    for (const e of expenses.filter((x) => x.currency === currency)) {
      r.expenses = round2(r.expenses + e.amount);
      const m = month(e.date);
      if (m) m.expenses = round2(m.expenses + e.amount);
      r.moneyOut.push({ date: e.date, number: "", description: e.description, kind: "expense", amount: -e.amount });
    }
    for (const c of charges.filter((x) => x.currency === currency)) {
      r.arrears = round2(r.arrears + outstanding(c));
      if (from && c.dueDate < from) continue;
      r.charged = round2(r.charged + c.amount);
      const m = month(c.dueDate);
      if (m) m.charged = round2(m.charged + c.amount);
    }
    r.moneyIn.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    r.moneyOut.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    r.months = [...months.values()];
    out.push(r);
  }
  return out;
}

/** Net for the landlord in the period from the figures, for a quick check. */
export function periodNet(r: CurrencyMoney): number {
  return round2(r.received + r.depositApplied - r.commission - r.expenses - (r.payouts ?? 0));
}
