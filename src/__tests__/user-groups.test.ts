import { describe, expect, it } from "vitest";
import {
  effectiveEstateRoles,
  hasEstateRole,
  landingHref,
  moduleAccessSource,
  userCanUseModule,
  userModules,
  type UserLike,
} from "../../convex/lib/modules";
import { normaliseSeatLimits, seatOverflow, seatUsage } from "../../convex/lib/moduleSeats";
import { worthCapabilities } from "../../convex/worth/access";

const everything = { enabledModules: ["crm", "stay", "worth", "finance", "dev", "media"] as const };

const member = (groupModules: UserLike["groupModules"], extra: UserLike["extraModules"] = [], groupRoles: UserLike["groupRoles"] = []): UserLike => ({
  role: "agent",
  moduleAccessMode: "groups",
  groupModules,
  extraModules: extra,
  groupRoles,
});

describe("group access (the examples in the brief)", () => {
  it("accounts clerk in Finance opens SyncFinance only", () => {
    expect(userModules(member(["finance"]), everything)).toEqual(["finance"]);
  });

  it("finance manager gets SyncDev as an extra on top of the group", () => {
    const fm = member(["finance"], ["dev"]);
    expect(userModules(fm, everything)).toEqual(["finance", "dev"]);
    expect(moduleAccessSource(fm, everything, "finance")).toBe("group");
    expect(moduleAccessSource(fm, everything, "dev")).toBe("extra");
  });

  it("sales agent opens SynCRM, SyncMedia and SyncDev", () => {
    expect(userModules(member(["crm", "media", "dev"]), everything)).toEqual(["crm", "dev", "media"]);
  });

  it("property manager opens SyncStay and SyncFinance", () => {
    expect(userModules(member(["stay", "finance"]), everything)).toEqual(["stay", "finance"]);
  });

  it("an admin opens every module the agency has, whatever their group", () => {
    const admin: UserLike = { role: "admin", moduleAccessMode: "groups", groupModules: ["finance"] };
    expect(userModules(admin, everything)).toEqual(["crm", "stay", "worth", "finance", "dev", "media"]);
    expect(moduleAccessSource(admin, everything, "crm")).toBe("admin");
  });

  it("a group member with no group opens nothing (no hidden CRM)", () => {
    expect(userModules(member([]), everything)).toEqual([]);
  });

  it("never opens a module the agency has switched off", () => {
    expect(userCanUseModule(member(["stay"], ["worth"]), { enabledModules: ["crm"] }, "stay")).toBe(false);
    expect(userCanUseModule(member(["stay"], ["worth"]), { enabledModules: ["crm"] }, "worth")).toBe(false);
  });
});

describe("nobody loses access when groups go live", () => {
  it("someone not yet in a group keeps their job-role modules", () => {
    const pm: UserLike = { role: "agent", estateRoles: ["property_manager"] };
    expect(userModules(pm, everything)).toEqual(["crm", "stay", "finance", "dev", "media"]);
    expect(moduleAccessSource(pm, everything, "stay")).toBe("roles");
  });
});

describe("group job roles", () => {
  it("count the same as the person's own", () => {
    const u = member(["worth"], [], ["signing_valuer"]);
    expect(hasEstateRole(u, "signing_valuer")).toBe(true);
    expect(effectiveEstateRoles({ ...u, estateRoles: ["valuer"] })).toEqual(["valuer", "signing_valuer"]);
    expect(worthCapabilities(u).canIssue).toBe(true);
  });
});

describe("landing page for group members", () => {
  it("goes straight to the only module they open", () => {
    expect(landingHref(member(["finance"]), everything)).toBe("/app/finance");
  });
  it("goes to the Hub when they open several", () => {
    expect(landingHref(member(["crm", "media", "dev"]), everything)).toBe("/app/hub");
  });
  it("follows a group role's home module", () => {
    expect(landingHref(member(["stay", "finance"], [], ["property_manager"]), everything)).toBe("/app/stay");
  });
});

describe("seats", () => {
  const org = { ...everything, seatLimits: { stay: 2 } };
  const active = (u: UserLike) => ({ ...u, isActive: true });

  it("counts active people who can open each module, admins included", () => {
    const users = [
      active({ role: "admin" }),
      active(member(["stay"])),
      { ...member(["stay"]), isActive: false },
    ];
    expect(seatUsage(users, org).stay).toBe(2);
    expect(seatUsage(users, org).crm).toBe(1);
  });

  it("blocks adding a person to a full module", () => {
    const before = [active({ role: "admin" }), active(member(["stay"]))];
    expect(seatOverflow(before, [...before, active(member(["stay"]))], org)).toEqual(["stay"]);
    expect(seatOverflow(before, [...before, active(member(["finance"]))], org)).toEqual([]);
  });

  it("never blocks a change that does not add people, even over the limit", () => {
    const over = [active({ role: "admin" }), active(member(["stay"])), active(member(["stay"]))];
    expect(seatOverflow(over, over.slice(0, 2), org)).toEqual([]);
    expect(seatOverflow(over, over, org)).toEqual([]);
  });

  it("cleans the limits form", () => {
    expect(normaliseSeatLimits({ crm: 4.7, stay: -2, worth: Number.NaN })).toEqual({ crm: 4, stay: 0 });
  });
});
