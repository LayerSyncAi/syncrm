/**
 * A small in-memory stand-in for a Convex deployment, for flow tests.
 *
 * It runs the real query and mutation handlers (their `_handler`) against
 * an in-memory database that follows the schema's indexes, with a signed-in
 * user, a scheduler that records jobs and a fake file store. A mutation that
 * throws is rolled back, as Convex does. Argument validators are not run
 * (TypeScript checks the shapes), and the scheduled jobs are recorded, not run.
 */
import schema from "../../../convex/schema";

type Row = Record<string, unknown> & { _id: string; _creationTime: number };
/** What tests read back: any field, as stored. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyRow = Record<string, any>;
type Pred = (row: Row) => boolean;
type Expr = (row: Row) => unknown;

function getPath(row: Row, path: string): unknown {
  let cur: unknown = row;
  for (const part of path.split(".")) {
    if (cur === null || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

function rank(v: unknown): number {
  if (v === undefined) return 0;
  if (v === null) return 1;
  if (typeof v === "bigint") return 2;
  if (typeof v === "number") return 3;
  if (typeof v === "boolean") return 4;
  if (typeof v === "string") return 5;
  return 6;
}

function compare(a: unknown, b: unknown): number {
  const ra = rank(a);
  const rb = rank(b);
  if (ra !== rb) return ra - rb;
  if (typeof a === "number" || typeof a === "string" || typeof a === "bigint") {
    return a < (b as typeof a) ? -1 : a > (b as typeof a) ? 1 : 0;
  }
  if (typeof a === "boolean") return Number(a) - Number(b);
  return JSON.stringify(a) < JSON.stringify(b) ? -1 : JSON.stringify(a) > JSON.stringify(b) ? 1 : 0;
}

function same(a: unknown, b: unknown): boolean {
  return compare(a, b) === 0;
}

const val = (x: unknown, row: Row) => (typeof x === "function" ? (x as Expr)(row) : x);

const filterBuilder = {
  field: (name: string): Expr => (row) => getPath(row, name),
  eq: (a: unknown, b: unknown): Expr => (row) => same(val(a, row), val(b, row)),
  neq: (a: unknown, b: unknown): Expr => (row) => !same(val(a, row), val(b, row)),
  lt: (a: unknown, b: unknown): Expr => (row) => compare(val(a, row), val(b, row)) < 0,
  lte: (a: unknown, b: unknown): Expr => (row) => compare(val(a, row), val(b, row)) <= 0,
  gt: (a: unknown, b: unknown): Expr => (row) => compare(val(a, row), val(b, row)) > 0,
  gte: (a: unknown, b: unknown): Expr => (row) => compare(val(a, row), val(b, row)) >= 0,
  and: (...xs: unknown[]): Expr => (row) => xs.every((x) => !!val(x, row)),
  or: (...xs: unknown[]): Expr => (row) => xs.some((x) => !!val(x, row)),
  not: (x: unknown): Expr => (row) => !val(x, row),
  add: (a: unknown, b: unknown): Expr => (row) => (val(a, row) as number) + (val(b, row) as number),
  sub: (a: unknown, b: unknown): Expr => (row) => (val(a, row) as number) - (val(b, row) as number),
  mul: (a: unknown, b: unknown): Expr => (row) => (val(a, row) as number) * (val(b, row) as number),
};

type TableDef = { indexes?: { indexDescriptor: string; fields: string[] }[]; export?: () => { indexes: { indexDescriptor: string; fields: string[] }[] } };

function indexFields(table: string, name: string): string[] {
  if (name === "by_creation_time") return ["_creationTime"];
  if (name === "by_id") return ["_id"];
  const def = (schema as unknown as { tables: Record<string, TableDef> }).tables[table];
  if (!def) throw new Error(`Unknown table ${table}`);
  const list = def.export ? def.export().indexes : def.indexes ?? [];
  const found = list.find((i) => i.indexDescriptor === name);
  if (!found) throw new Error(`Unknown index ${table}.${name}`);
  return [...found.fields, "_creationTime"];
}

class FakeQuery {
  private preds: Pred[] = [];
  private sortBy: string[] = ["_creationTime"];
  private desc = false;
  constructor(private db: FakeDb, private table: string) {}

  withIndex(name: string, range?: (q: unknown) => unknown) {
    this.sortBy = indexFields(this.table, name);
    const conds: Pred[] = [];
    const b = {
      eq: (f: string, v: unknown) => (conds.push((r) => same(getPath(r, f), v)), b),
      gt: (f: string, v: unknown) => (conds.push((r) => compare(getPath(r, f), v) > 0), b),
      gte: (f: string, v: unknown) => (conds.push((r) => compare(getPath(r, f), v) >= 0), b),
      lt: (f: string, v: unknown) => (conds.push((r) => compare(getPath(r, f), v) < 0), b),
      lte: (f: string, v: unknown) => (conds.push((r) => compare(getPath(r, f), v) <= 0), b),
    };
    range?.(b);
    this.preds.push((r) => conds.every((c) => c(r)));
    return this;
  }

  withSearchIndex(_name: string, search: (q: unknown) => unknown) {
    const conds: Pred[] = [];
    const b = {
      search: (f: string, text: string) => {
        const words = text.toLowerCase().split(/\s+/).filter(Boolean);
        conds.push((r) => {
          const hay = String(getPath(r, f) ?? "").toLowerCase();
          return words.every((w) => hay.includes(w));
        });
        return b;
      },
      eq: (f: string, v: unknown) => (conds.push((r) => same(getPath(r, f), v)), b),
    };
    search(b);
    this.preds.push((r) => conds.every((c) => c(r)));
    return this;
  }

  filter(fn: (q: typeof filterBuilder) => unknown) {
    const e = fn(filterBuilder);
    this.preds.push((r) => !!val(e, r));
    return this;
  }

  order(o: "asc" | "desc") {
    this.desc = o === "desc";
    return this;
  }

  private rows(): Row[] {
    const all = [...this.db.table(this.table).values()].filter((r) => this.preds.every((p) => p(r)));
    all.sort((a, b) => {
      for (const f of this.sortBy) {
        const c = compare(getPath(a, f), getPath(b, f));
        if (c) return c;
      }
      return 0;
    });
    if (this.desc) all.reverse();
    return all.map((r) => structuredClone(r));
  }

  async collect() {
    return this.rows();
  }
  async take(n: number) {
    return this.rows().slice(0, n);
  }
  async first() {
    return this.rows()[0] ?? null;
  }
  async unique() {
    const rows = this.rows();
    if (rows.length > 1) throw new Error(`unique() found ${rows.length} rows in ${this.table}`);
    return rows[0] ?? null;
  }
  async paginate(opts: { numItems: number; cursor: string | null }) {
    const rows = this.rows();
    const start = opts.cursor ? Number(opts.cursor) : 0;
    const page = rows.slice(start, start + opts.numItems);
    const end = start + page.length;
    return { page, isDone: end >= rows.length, continueCursor: String(end) };
  }
  async *[Symbol.asyncIterator]() {
    for (const r of this.rows()) yield r;
  }
}

export class FakeDb {
  private tables = new Map<string, Map<string, Row>>();
  private seq = 0;
  private clock = Date.now();

  table(name: string): Map<string, Row> {
    let t = this.tables.get(name);
    if (!t) this.tables.set(name, (t = new Map()));
    return t;
  }

  private tableOf(id: string): string {
    const i = id.indexOf(":");
    if (i < 0) throw new Error(`Bad id ${id}`);
    return id.slice(0, i);
  }

  snapshot() {
    return structuredClone({ tables: this.tables, seq: this.seq, clock: this.clock });
  }
  restore(s: ReturnType<FakeDb["snapshot"]>) {
    this.tables = s.tables;
    this.seq = s.seq;
    this.clock = s.clock;
  }

  all(table: string): AnyRow[] {
    return [...this.table(table).values()].map((r) => structuredClone(r));
  }

  async get(id: string): Promise<AnyRow | null> {
    if (typeof id !== "string" || !id.includes(":")) return null;
    const row = this.table(this.tableOf(id)).get(id);
    return row ? structuredClone(row) : null;
  }

  async insert(table: string, value: Record<string, unknown>) {
    const _id = `${table}:${++this.seq}`;
    const row: Row = { ...dropUndefined(structuredClone(value)), _id, _creationTime: ++this.clock };
    this.table(table).set(_id, row);
    return _id;
  }

  async patch(id: string, value: Record<string, unknown>) {
    const t = this.table(this.tableOf(id));
    const row = t.get(id);
    if (!row) throw new Error(`patch: ${id} not found`);
    const next: Row = { ...row };
    for (const [k, v] of Object.entries(structuredClone(value))) {
      if (v === undefined) delete next[k];
      else next[k] = v;
    }
    t.set(id, next);
  }

  async replace(id: string, value: Record<string, unknown>) {
    const t = this.table(this.tableOf(id));
    const row = t.get(id);
    if (!row) throw new Error(`replace: ${id} not found`);
    t.set(id, { ...dropUndefined(structuredClone(value)), _id: id, _creationTime: row._creationTime });
  }

  async delete(id: string) {
    const t = this.table(this.tableOf(id));
    if (!t.delete(id)) throw new Error(`delete: ${id} not found`);
  }

  query(table: string) {
    return new FakeQuery(this, table);
  }

  normalizeId(table: string, id: string) {
    return typeof id === "string" && id.startsWith(`${table}:`) && this.table(table).has(id) ? id : null;
  }

  system = {
    get: async (id: string) => this.get(id),
    query: (table: string) => this.query(table),
  };
}

function dropUndefined<T extends Record<string, unknown>>(o: T): T {
  for (const k of Object.keys(o)) if (o[k] === undefined) delete o[k];
  return o;
}

type Fn = { _handler: (ctx: unknown, args: unknown) => Promise<unknown> };

export class FakeConvex {
  db = new FakeDb();
  scheduled: { fn: unknown; args: unknown }[] = [];
  private userId: string | null = null;

  as(userId: string | null) {
    this.userId = userId;
    return this;
  }

  private ctx() {
    const userId = this.userId;
    return {
      db: this.db,
      auth: {
        getUserIdentity: async () => (userId ? { subject: `${userId}|session`, tokenIdentifier: `test|${userId}`, issuer: "test" } : null),
      },
      scheduler: {
        runAfter: async (_ms: number, fn: unknown, args: unknown) => {
          this.scheduled.push({ fn, args });
          return `_scheduled_functions:${this.scheduled.length}`;
        },
        runAt: async (_t: number, fn: unknown, args: unknown) => {
          this.scheduled.push({ fn, args });
          return `_scheduled_functions:${this.scheduled.length}`;
        },
        cancel: async () => {},
      },
      storage: {
        getUrl: async (id: string) => `https://files.test/${id}`,
        delete: async (id: string) => {
          await this.db.delete(id).catch(() => {});
        },
        generateUploadUrl: async () => "https://upload.test/",
        getMetadata: async (id: string) => this.db.get(id),
      },
    };
  }

  /** Run a mutation; on error the database is put back as it was. */
  async mutation<T = unknown>(fn: unknown, args: Record<string, unknown> = {}): Promise<T> {
    const before = this.db.snapshot();
    const queued = this.scheduled.length;
    try {
      return (await (fn as Fn)._handler(this.ctx(), args)) as T;
    } catch (e) {
      this.db.restore(before);
      this.scheduled.length = queued;
      throw e;
    }
  }

  async query<T = unknown>(fn: unknown, args: Record<string, unknown> = {}): Promise<T> {
    return (await (fn as Fn)._handler(this.ctx(), args)) as T;
  }

  /** Put a file in the fake store, as an upload would. */
  async storeFile(contentType = "application/pdf", size = 1000, uploadedAt?: number) {
    return this.db.insert("_storage", { contentType, size, sha256: "x", _uploadedAt: uploadedAt ?? Date.now() });
  }
}
