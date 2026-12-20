/**
 * Two things set up for Apple's App Review:
 *
 * - LayerSync platform admins who open an agency can manage its people
 *   (roles, groups, module access); every other write stays read-only.
 * - demoAgency builds a demo agency with sample data in every module and
 *   moves an existing login in as its admin, and is safe to run again.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { FakeConvex } from "./helpers/fakeConvex";
import * as users from "../../convex/users";
import * as userGroups from "../../convex/userGroups";
import * as demo from "../../convex/demoAgency";
import * as notifications from "../../convex/notifications";
import { getCurrentUserWithOrg, PLATFORM_READ_ONLY_MESSAGE } from "../../convex/helpers";
import { MODULE_KEYS } from "../../convex/lib/modules";

const now = Date.now();

async function agency(cx: FakeConvex, name = "Acme Realty") {
  return cx.db.insert("organizations", {
    name,
    slug: name.toLowerCase().replace(/\s+/g, "-"),
    enabledModules: [...MODULE_KEYS],
    createdAt: now,
    updatedAt: now,
  });
}

describe("Platform admins and an agency's people", () => {
  let cx: FakeConvex;
  let orgId: string;
  let platformId: string;
  let agentId: string;

  beforeEach(async () => {
    cx = new FakeConvex();
    orgId = await agency(cx);
    platformId = await cx.db.insert("users", { email: "staff@layersync.test", role: "admin", isActive: true, isPlatformAdmin: true, platformViewOrgId: orgId, createdAt: now, updatedAt: now });
    agentId = await cx.db.insert("users", { email: "agent@acme.test", fullName: "Agent", role: "agent", isActive: true, orgId, moduleAccessMode: "groups", groupModules: [], groupRoles: [], extraModules: [], createdAt: now, updatedAt: now });
  });

  it("shows the Users screen as editable, marked as LayerSync", async () => {
    const overview = await cx.as(platformId).query<{ readOnly: boolean; asPlatform: boolean }>(userGroups.overview);
    expect(overview.readOnly).toBe(false);
    expect(overview.asPlatform).toBe(true);
  });

  it("lets them change a person's module access and role, logged under LayerSync", async () => {
    await cx.as(platformId).mutation(userGroups.setUserAccess, { userId: agentId, extraModules: ["crm", "stay"], estateRoles: [] });
    expect((await cx.db.get(agentId))!.extraModules).toEqual(["crm", "stay"]);

    await cx.as(platformId).mutation(users.adminSetUserRole, { userId: agentId, role: "admin" });
    expect((await cx.db.get(agentId))!.role).toBe("admin");

    const logs = cx.db.all("auditLogs");
    expect(logs.map((l) => l.actorLabel)).toEqual(["LayerSync (staff@layersync.test)", "LayerSync (staff@layersync.test)"]);
  });

  it("only reaches the agency they have opened", async () => {
    const otherOrg = await agency(cx, "Other Realty");
    const outsider = await cx.db.insert("users", { email: "x@other.test", role: "agent", isActive: true, orgId: otherOrg, createdAt: now, updatedAt: now });
    await expect(cx.as(platformId).mutation(users.adminSetUserRole, { userId: outsider, role: "admin" })).rejects.toThrow(/not found/i);
  });

  it("keeps every other write in platform view read-only", async () => {
    const ctx = { db: cx.db, auth: { getUserIdentity: async () => ({ subject: `${platformId}|s` }) }, scheduler: {} };
    await expect(getCurrentUserWithOrg(ctx as never)).rejects.toThrow(PLATFORM_READ_ONLY_MESSAGE);
  });

  it("still refuses agents", async () => {
    await expect(cx.as(agentId).mutation(userGroups.setUserAccess, { userId: agentId, extraModules: ["finance"], estateRoles: [] })).rejects.toThrow(/Admin access required/);
  });
});

describe("Demo agency for App Review", () => {
  let cx: FakeConvex;
  let oldOrg: string;
  let reviewerId: string;
  const email = "reviewer@example.com";

  beforeEach(async () => {
    cx = new FakeConvex();
    oldOrg = await agency(cx, "LayerSync");
    reviewerId = await cx.db.insert("users", { email, fullName: "App Review", role: "agent", isActive: true, orgId: oldOrg, moduleAccessMode: "groups", groupModules: [], groupRoles: [], extraModules: [], createdAt: now, updatedAt: now });
  });

  async function runAll() {
    const seed = await cx.mutation<{ orgId: string; adminId: string }>(demo.prepareAgency, { email });
    const steps: string[] = [];
    for (const step of [demo.seedCrm, demo.seedStay, demo.seedFinance, demo.seedWorth, demo.seedDev]) {
      steps.push(await cx.mutation<string>(step, seed));
    }
    return { seed, steps };
  }

  it("moves the login in as admin with every module, and fills each module", async () => {
    const { seed, steps } = await runAll();
    const org = (await cx.db.get(seed.orgId))!;
    expect(org.isDemo).toBe(true);
    expect(org.enabledModules).toEqual([...MODULE_KEYS]);

    const me = (await cx.db.get(reviewerId))!;
    expect(me.orgId).toBe(seed.orgId);
    expect(me.role).toBe("admin");
    expect(me.moduleAccessMode).toBeUndefined();

    const inOrg = (t: string) => cx.db.all(t).filter((r) => r.orgId === seed.orgId);
    expect(inOrg("leads")).toHaveLength(8);
    expect(inOrg("properties").length).toBeGreaterThanOrEqual(6);
    expect(inOrg("activities").length).toBeGreaterThan(8);
    expect(inOrg("stayLeases")).toHaveLength(2);
    expect(inOrg("stayPayments")).toHaveLength(6);
    // The second tenant is behind: at least one rent charge is not fully paid.
    expect(inOrg("stayCharges").some((c) => c.amountPaid < c.amount)).toBe(true);
    // Receipts reach SyncFinance's ledger.
    expect(inOrg("finTransactions").length).toBeGreaterThan(0);
    expect(inOrg("finInvoices")).toHaveLength(2);
    expect(inOrg("worthJobs")).toHaveLength(2);
    expect(inOrg("devStands")).toHaveLength(12);
    expect(steps.every((s) => !s.includes("already"))).toBe(true);

    // Nothing is scheduled: no emails, reminders or pushes about demo data.
    expect(cx.scheduled).toHaveLength(0);
    expect(inOrg("activities").every((a) => a.nextReminderAt === undefined)).toBe(true);
  });

  it("is safe to run again", async () => {
    await runAll();
    const before = cx.db.all("leads").length;
    const { steps } = await runAll();
    expect(cx.db.all("leads")).toHaveLength(before);
    expect(steps.every((s) => s.includes("already"))).toBe(true);
    expect(cx.db.all("organizations").filter((o) => o.slug === demo.DEMO_SLUG)).toHaveLength(1);
  });

  it("keeps demo stands to statuses phone build 6 can show, fixing older demo data on a re-run", async () => {
    const { seed } = await runAll();
    const stands = () => cx.db.all("devStands").filter((r) => r.orgId === seed.orgId);
    expect(stands().every((st) => ["available", "reserved", "sold"].includes(st.status))).toBe(true);

    // Demo data from the first version had stands sold or withheld elsewhere.
    const [a, b] = stands();
    await cx.db.patch(a._id, { status: "sold_other", external: { agency: "X", byUserId: seed.adminId } });
    await cx.db.patch(b._id, { status: "withheld", external: { byUserId: seed.adminId } });
    expect(await cx.mutation(demo.seedDev, seed)).toMatch(/2 stands set back to available/);
    expect(stands().every((st) => ["available", "reserved", "sold"].includes(st.status) && !st.external)).toBe(true);
  });

  it("hides alerts from the agency the login was moved out of", async () => {
    await cx.db.insert("notifications", { orgId: oldOrg, userId: reviewerId, module: "worth", kind: "worth.overdue", title: "Old agency alert", createdAt: now });
    const { seed } = await runAll();
    await cx.db.insert("notifications", { orgId: seed.orgId, userId: reviewerId, module: "hub", kind: "test", title: "Demo alert", createdAt: now + 1 });
    const mine = await cx.as(reviewerId).query<Array<{ title: string }>>(notifications.listMine, {});
    expect(mine.map((n) => n.title)).toEqual(["Demo alert"]);
    expect(await cx.as(reviewerId).query(notifications.unreadCount, {})).toBe(1);
  });

  it("refuses platform admins and unknown emails", async () => {
    await cx.db.insert("users", { email: "staff@layersync.test", role: "admin", isActive: true, isPlatformAdmin: true, createdAt: now, updatedAt: now });
    await expect(cx.mutation(demo.prepareAgency, { email: "staff@layersync.test" })).rejects.toThrow(/platform admin/);
    await expect(cx.mutation(demo.prepareAgency, { email: "nobody@example.com" })).rejects.toThrow(/No login/);
  });
});
