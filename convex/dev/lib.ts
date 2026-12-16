/**
 * SyncDev rules kept pure, shared by the server and the app.
 */

/**
 * Stand numbers from what a person types: "1-40", "A1-A12", "7, 9, 12a" or a
 * mix. Ranges keep any prefix and zero padding ("A01-A03"). Duplicates are
 * dropped, order is kept. Returns an error message for anything unreadable.
 */
export function parseStandNumbers(input: string, max = 1000): { numbers: string[] } | { error: string } {
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (n: string) => {
    const k = n.toLowerCase();
    if (!seen.has(k)) {
      seen.add(k);
      out.push(n);
    }
  };
  for (const raw of input.split(/[,;\n]+/)) {
    const part = raw.trim();
    if (!part) continue;
    const range = part.match(/^([A-Za-z]*)(\d+)\s*(?:-|–|to)\s*\1?(\d+)$/i);
    if (range) {
      const [, prefix, a, b] = range;
      const from = Number(a);
      const to = Number(b);
      if (to < from) return { error: `"${part}" counts backwards` };
      if (to - from + 1 > max) return { error: `"${part}" is more than ${max} stands` };
      const width = a.length > 1 && a.startsWith("0") ? a.length : 0;
      for (let i = from; i <= to; i++) push(`${prefix}${width ? String(i).padStart(width, "0") : i}`);
      continue;
    }
    if (!/^[\w./-]{1,20}$/.test(part)) return { error: `"${part}" is not a stand number` };
    push(part);
  }
  if (!out.length) return { error: "Enter at least one stand number" };
  if (out.length > max) return { error: `At most ${max} stands at a time` };
  return { numbers: out };
}

/** Natural order: 2 before 10, A2 before A10. */
export function compareStandNumbers(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });
}

/**
 * Our own statuses (available, reserved, sold) and three for stands other
 * people have (2.1): sold or held by another agency, or withheld by the
 * developer. Those three never create a buyer, a Finance entry or commission.
 */
export type StandStatus = "available" | "reserved" | "sold" | "sold_other" | "held_other" | "withheld";

export const STAND_STATUSES: StandStatus[] = ["available", "reserved", "sold", "sold_other", "held_other", "withheld"];
export const EXTERNAL_STATUSES = ["sold_other", "held_other", "withheld"] as const;
export type ExternalStatus = (typeof EXTERNAL_STATUSES)[number];

export const STATUS_NAMES: Record<StandStatus, string> = {
  available: "Available",
  reserved: "Reserved",
  sold: "Sold",
  sold_other: "Sold by another agency",
  held_other: "Held by another agency",
  withheld: "Withheld by developer",
};

export function isExternal(status: string): status is ExternalStatus {
  return (EXTERNAL_STATUSES as readonly string[]).includes(status);
}

/** Ours: reserved or sold by this agency. Bulk changes never touch these. */
export function isOurs(status: string): boolean {
  return status === "reserved" || status === "sold";
}

/** A reservation or another agency's hold lapses after its date; the stand reads as available again. */
export function effectiveStatus(
  s: { status: StandStatus; reservedFor?: { until?: string }; external?: { until?: string } },
  today: string
): StandStatus {
  if (s.status === "reserved" && s.reservedFor?.until && s.reservedFor.until < today) return "available";
  if (s.status === "held_other" && s.external?.until && s.external.until < today) return "available";
  return s.status;
}

// ── Stand types and prices (4.1) ─────────────────────────────────────

export type SizeBand = { minSqm?: number; maxSqm?: number; ratePerSqm: number };
export type StandType = { key: string; name: string; ratePerSqm?: number; fixedPrice?: number; bands?: SizeBand[] };
export type Phase = { key: string; name: string };

/** The rate that applies to a stand of this size: the first band it falls in, else the type's rate. */
export function rateFor(type: StandType, sizeSqm: number | undefined): number | undefined {
  if (sizeSqm !== undefined) {
    const band = (type.bands ?? []).find((b) => (b.minSqm === undefined || sizeSqm >= b.minSqm) && (b.maxSqm === undefined || sizeSqm <= b.maxSqm));
    if (band) return band.ratePerSqm;
  }
  return type.ratePerSqm;
}

/**
 * A stand's price from its type: a fixed price, or rate x size, plus any
 * premium. Undefined when the type sets no price (the stand keeps its own).
 */
export function priceFromType(type: StandType | undefined, sizeSqm: number | undefined, premiumPct = 0): number | undefined {
  if (!type) return undefined;
  let base: number | undefined;
  if (type.fixedPrice && type.fixedPrice > 0) base = type.fixedPrice;
  else {
    const rate = rateFor(type, sizeSqm);
    if (rate && sizeSqm) base = rate * sizeSqm;
  }
  if (base === undefined) return undefined;
  return Math.round(base * (1 + premiumPct / 100) * 100) / 100;
}

/** Only stands still for sale follow a rate change: available and withheld (4.1, 4.4). */
export function repricable(status: StandStatus): boolean {
  return status === "available" || status === "withheld";
}

// ── Bulk changes (2.2, 4.4) ──────────────────────────────────────────

type BulkStand = { _id: string; number: string; status: StandStatus; price: number; sizeSqm?: number | null; premiumPct?: number };

export type BulkLine<T extends BulkStand> = { stand: T; change: boolean; reason?: string; newPrice?: number };

/** What setting a status on these stands would do. Ours are never overwritten. */
export function planStatusChange<T extends BulkStand>(stands: T[], to: "available" | ExternalStatus): BulkLine<T>[] {
  return stands.map((stand) => {
    if (isOurs(stand.status)) return { stand, change: false, reason: stand.status === "sold" ? "Sold by us" : "Reserved by us" };
    if (stand.status === to) return { stand, change: false, reason: "Already set" };
    return { stand, change: true };
  });
}

export type PriceChange = { mode: "rate"; ratePerSqm: number } | { mode: "pct"; pct: number } | { mode: "amount"; amount: number };

/** What a price change would do. Only available and withheld stands change. */
export function planPriceChange<T extends BulkStand>(stands: T[], c: PriceChange): BulkLine<T>[] {
  return stands.map((stand) => {
    if (!repricable(stand.status)) return { stand, change: false, reason: "Not for sale" };
    let p: number;
    if (c.mode === "rate") {
      if (!stand.sizeSqm) return { stand, change: false, reason: "No size" };
      p = c.ratePerSqm * stand.sizeSqm * (1 + (stand.premiumPct ?? 0) / 100);
    } else if (c.mode === "pct") p = stand.price * (1 + c.pct / 100);
    else p = stand.price + c.amount;
    const newPrice = Math.round(p * 100) / 100;
    if (!(newPrice > 0)) return { stand, change: false, reason: "Price would be zero or less" };
    if (newPrice === stand.price) return { stand, change: false, reason: "No change" };
    return { stand, change: true, newPrice };
  });
}

/** Stands named in "12, 14, 31-33", matched to a development's stands. Unknown numbers come back separately. */
export function matchStandNumbers<T extends { number: string }>(input: string, stands: T[]): { found: T[]; missing: string[] } | { error: string } {
  const parsed = parseStandNumbers(input);
  if ("error" in parsed) return parsed;
  const byNumber = new Map(stands.map((s) => [s.number.toLowerCase(), s]));
  const found: T[] = [];
  const missing: string[] = [];
  for (const n of parsed.numbers) {
    const s = byNumber.get(n.toLowerCase());
    if (s) found.push(s);
    else missing.push(n);
  }
  return { found, missing };
}

// ── Availability checks (2.4) ────────────────────────────────────────

/** True once the last check with the developer is older than the limit (default 24 hours). */
export function availabilityStale(confirmedAt: number | undefined, now: number, hours = 24): boolean {
  return confirmedAt === undefined || now - confirmedAt > hours * 3_600_000;
}

/** Initials for a sold tile: "Tendai Moyo" to "T.M." */
export function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => `${w[0].toUpperCase()}.`)
    .join("");
}
