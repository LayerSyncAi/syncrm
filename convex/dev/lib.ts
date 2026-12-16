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

// ── Stand lists from the developer (4.2, 4.3) ────────────────────────

export type StandRow = { number: string; sizeSqm?: number; price?: number; typeKey?: string; phaseKey?: string; notes?: string; typeName?: string; phaseName?: string };

export type CheckedRow = { index: number; row: StandRow; price?: number; errors: string[]; warnings: string[] };

/**
 * The problems in a stand list before import: errors stop the import
 * (missing or repeated numbers, no price), warnings are for a person to look
 * at (missing size, a price that is not rate x size).
 */
export function checkStandRows(rows: StandRow[], ctx: { existing: string[]; standTypes: StandType[]; phases: Phase[] }): CheckedRow[] {
  const existing = new Set(ctx.existing.map((n) => n.trim().toLowerCase()));
  const counts = new Map<string, number>();
  for (const r of rows) {
    const k = r.number.trim().toLowerCase();
    if (k) counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  return rows.map((row, index) => {
    const errors: string[] = [];
    const warnings: string[] = [];
    const k = row.number.trim().toLowerCase();
    if (!k) errors.push("No stand number");
    else if (!/^[\w./-]{1,20}$/.test(row.number.trim())) errors.push("Not a stand number");
    else if (existing.has(k)) errors.push("Already in this development");
    else if ((counts.get(k) ?? 0) > 1) errors.push("Number appears twice");
    const type = row.typeKey ? ctx.standTypes.find((t) => t.key === row.typeKey) : undefined;
    if (row.typeKey && !type) errors.push("Unknown stand type");
    if (!row.typeKey && row.typeName) errors.push(`Stand type "${row.typeName}" is not set up`);
    if (row.phaseKey && !ctx.phases.some((p) => p.key === row.phaseKey)) errors.push("Unknown phase");
    if (!row.phaseKey && row.phaseName) errors.push(`Phase "${row.phaseName}" is not set up`);
    if (row.sizeSqm !== undefined && !(row.sizeSqm > 0)) errors.push("Size must be more than zero");
    if (row.sizeSqm === undefined) warnings.push("No size");
    const fromType = priceFromType(type, row.sizeSqm);
    const price = row.price ?? fromType;
    if (!(price !== undefined && price > 0)) errors.push("No price");
    else if (row.price !== undefined && fromType !== undefined && Math.abs(row.price - fromType) > 0.5) {
      warnings.push(`Price is not rate x size (${Math.round(fromType * 100) / 100})`);
    }
    return { index, row, price, errors, warnings };
  });
}

const HEADERS: Record<keyof Omit<StandRow, "typeKey" | "phaseKey">, RegExp> = {
  number: /^(stand|stand\s*(no|number|#)|number|no\.?|plot|plot\s*(no|number)|erf|unit)$/i,
  sizeSqm: /^(size|area|sqm|m2|m²|size\s*\(?m(2|²)\)?|area\s*\(?m(2|²)\)?|size\s*m(2|²)|extent)$/i,
  price: /^(price|amount|cost|selling\s*price|price\s*\(?\w*\)?)$/i,
  typeName: /^(type|stand\s*type|use|zoning)$/i,
  phaseName: /^(phase|block|section)$/i,
  notes: /^(notes?|comments?|remarks?)$/i,
};

function toNumber(v: unknown): number | undefined {
  if (typeof v === "number") return Number.isFinite(v) ? v : undefined;
  if (typeof v !== "string") return undefined;
  const s = v.replace(/[^\d.,-]/g, "").replace(/,(?=\d{3}\b)/g, "").replace(",", ".");
  if (!s) return undefined;
  const n = Number(s);
  return Number.isFinite(n) ? n : undefined;
}

/**
 * Rows read from a spreadsheet (one object per row, keyed by its header) to
 * stand rows. Headers are matched loosely: "Stand no", "Size (m²)", "Price".
 * Type and phase names are matched to the development's by name.
 */
export function standRowsFromSheet(sheet: Array<Record<string, unknown>>, standTypes: StandType[], phases: Phase[]): StandRow[] {
  if (!sheet.length) return [];
  const keys = Object.keys(sheet[0]);
  const col = (field: keyof typeof HEADERS) => keys.find((k) => HEADERS[field].test(k.trim()));
  const c = { number: col("number"), sizeSqm: col("sizeSqm"), price: col("price"), typeName: col("typeName"), phaseName: col("phaseName"), notes: col("notes") };
  return sheet
    .map((r) => {
      const typeName = c.typeName ? String(r[c.typeName] ?? "").trim() : "";
      const phaseName = c.phaseName ? String(r[c.phaseName] ?? "").trim() : "";
      const type = typeName ? standTypes.find((t) => t.name.toLowerCase() === typeName.toLowerCase()) : undefined;
      const phase = phaseName ? phases.find((p) => p.name.toLowerCase() === phaseName.toLowerCase()) : undefined;
      return {
        number: c.number ? String(r[c.number] ?? "").trim() : "",
        sizeSqm: c.sizeSqm ? toNumber(r[c.sizeSqm]) : undefined,
        price: c.price ? toNumber(r[c.price]) : undefined,
        typeKey: type?.key,
        typeName: typeName && !type ? typeName : undefined,
        phaseKey: phase?.key,
        phaseName: phaseName && !phase ? phaseName : undefined,
        notes: c.notes ? String(r[c.notes] ?? "").trim() || undefined : undefined,
      };
    })
    .filter((r) => r.number || r.sizeSqm !== undefined || r.price !== undefined);
}
