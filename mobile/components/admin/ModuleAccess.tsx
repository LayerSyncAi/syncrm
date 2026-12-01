/**
 * Module access on the phone, the same rules as the website's Users screen:
 * a person gets their group's modules plus any extra modules switched on for
 * them alone. Job roles decide what they can do inside a module.
 */
import { useEffect, useState } from "react";
import { Text, View } from "react-native";
import { useMutation } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import {
  ESTATE_ROLES,
  ESTATE_ROLE_HINTS,
  ESTATE_ROLE_LABELS,
  legacyRoleModules,
  type EstateRole,
  type ModuleAccessSource,
} from "../../../convex/lib/modules";
import { Badge, Body, Button, CheckList, Field, Select, Sheet, Toggle, type BadgeTone } from "../ui";
import { MODULES, MODULE_ORDER, type ModuleKey } from "../../lib/modules";
import { confirm, useRun } from "../../lib/useRun";
import { colors, font, space } from "../../lib/theme";

export type AccessOverview = NonNullable<FunctionReturnType<typeof api.userGroups.overview>>;
export type AccessPerson = AccessOverview["people"][number];
export type AccessGroup = AccessOverview["groups"][number];
export type AccessModule = AccessOverview["modules"][number];

export const moduleName = (k: ModuleKey) => MODULES[k].name;

const SOURCE_TONE: Record<ModuleAccessSource, BadgeTone> = {
  admin: "info",
  group: "success",
  extra: "warning",
  roles: "neutral",
};

/** Where a person's access comes from, in one line. */
export function accessSummary(person: AccessPerson): string {
  if (person.role === "admin") return "Admin";
  if (!person.usesGroups) return "Not in a group yet (access from job roles)";
  return person.groupName ? `${person.groupName} group` : "No group yet";
}

/** One line for a user row: "Finance group · SyncFinance, SyncDev (extra)". */
export function accessLine(person: AccessPerson): string {
  if (person.role === "admin") return "Admin · All modules";
  const mods = person.access.map((a) => `${moduleName(a.key)}${a.source === "extra" ? " (extra)" : ""}`);
  return `${accessSummary(person)} · ${mods.length ? mods.join(", ") : "No modules yet"}`;
}

/** The modules a person opens, coloured by where the access comes from. */
export function AccessBadges({ person }: { person: AccessPerson }) {
  if (person.role === "admin") return <Badge label="All modules" tone="info" />;
  if (person.access.length === 0) return <Badge label="No modules yet" tone="danger" />;
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space.xs }}>
      {person.access.map((a) => (
        <Badge key={a.key} label={`${moduleName(a.key)}${a.source === "extra" ? " +" : ""}`} tone={SOURCE_TONE[a.source]} />
      ))}
    </View>
  );
}

export const holderSource = (h: AccessModule["holders"][number]) =>
  h.source === "admin" ? "Admin" : h.source === "extra" ? "Extra access" : h.source === "roles" ? "Job roles" : `${h.groupName ?? "Group"} group`;

// ── The access draft (invite and edit) ─────────────────────────────────

export type AccessDraft = { groupId: string; extraModules: ModuleKey[]; estateRoles: EstateRole[] };

export const emptyDraft = (): AccessDraft => ({ groupId: "", extraModules: [], estateRoles: [] });

export function draftFromPerson(person: AccessPerson, enabled: readonly ModuleKey[]): AccessDraft {
  if (person.usesGroups) {
    return { groupId: person.groupId ?? "", extraModules: [...person.extraModules], estateRoles: [...person.estateRoles] };
  }
  // Not in a group yet: the modules their job roles open become extras until a group is picked.
  return {
    groupId: "",
    extraModules: legacyRoleModules({ ...person, role: "agent" }).filter((k) => enabled.includes(k)),
    estateRoles: [...person.estateRoles],
  };
}

export function sameDraft(a: AccessDraft, b: AccessDraft) {
  const same = <T,>(x: T[], y: T[]) => x.length === y.length && x.every((v) => y.includes(v));
  return a.groupId === b.groupId && same(a.extraModules, b.extraModules) && same(a.estateRoles, b.estateRoles);
}

/**
 * Pick the group first and its modules are included. Extra modules switch on
 * one by one. Job roles sit underneath, folded away.
 */
export function AccessFields({
  draft,
  onChange,
  overview,
  isAdmin,
  holdsNow = [],
}: {
  draft: AccessDraft;
  onChange: (d: AccessDraft) => void;
  overview: AccessOverview;
  isAdmin: boolean;
  /** Modules this person already holds, so a full module still shows as theirs. */
  holdsNow?: ModuleKey[];
}) {
  const [showRoles, setShowRoles] = useState(draft.estateRoles.length > 0);
  if (isAdmin) {
    return <Body small muted>Admins open every module the agency has. No group needed.</Body>;
  }
  const group = overview.groups.find((g) => g._id === draft.groupId) ?? null;
  const enabled = overview.modules.map((m) => m.key);
  const fromGroup = group ? group.modules.filter((k) => enabled.includes(k)) : [];
  const extrasOffered = enabled.filter((k) => !fromGroup.includes(k));
  const full = (k: ModuleKey) => {
    const m = overview.modules.find((x) => x.key === k);
    return !!m && m.limit !== null && m.used >= m.limit && !holdsNow.includes(k);
  };

  return (
    <View style={{ gap: space.md }}>
      <Select
        label="Group"
        value={draft.groupId}
        placeholder="No group"
        options={[{ value: "", label: "No group" }, ...overview.groups.map((g) => ({ value: g._id as string, label: g.name }))]}
        onChange={(groupId) => {
          const g = overview.groups.find((x) => x._id === groupId);
          onChange({ ...draft, groupId, extraModules: draft.extraModules.filter((k) => !g?.modules.includes(k)) });
        }}
        hint={overview.groups.length === 0 ? "No groups yet. Create them under Hub admin → Modules & groups." : undefined}
      />
      {group ? (
        <Body small muted>
          From the {group.name} group: {fromGroup.length ? fromGroup.map(moduleName).join(", ") : "no modules"} (included)
        </Body>
      ) : null}

      <View style={{ gap: space.xs }}>
        <Text style={{ fontSize: font.sm, fontWeight: "600", color: colors.muted }}>Extra modules for this person</Text>
        {extrasOffered.length === 0 ? (
          <Body small muted>Their group already includes every module.</Body>
        ) : (
          <CheckList
            options={extrasOffered.map((k) => ({
              value: k,
              label: moduleName(k),
              hint: full(k) && !draft.extraModules.includes(k) ? "Seats full" : undefined,
            }))}
            value={draft.extraModules}
            onChange={(extraModules) => onChange({ ...draft, extraModules })}
          />
        )}
      </View>

      {!group && draft.extraModules.length === 0 ? <Body small style={{ color: colors.danger }}>They will open no modules. Pick a group or an extra module.</Body> : null}

      <Toggle label="Job roles (optional)" value={showRoles} onChange={setShowRoles} hint="What they can do inside a module, such as approving valuations." />
      {showRoles ? (
        <>
          {group && (group.estateRoles ?? []).length > 0 ? (
            <Body small muted>From the group: {group.estateRoles.map((r) => ESTATE_ROLE_LABELS[r]).join(", ")}</Body>
          ) : null}
          <CheckList
            options={ESTATE_ROLES.map((r) => ({ value: r, label: ESTATE_ROLE_LABELS[r], hint: ESTATE_ROLE_HINTS[r] }))}
            value={draft.estateRoles}
            onChange={(estateRoles) => onChange({ ...draft, estateRoles })}
          />
        </>
      ) : null}
    </View>
  );
}

/** What the server takes for a new user's access. */
export const accessArgs = (d: AccessDraft) => ({
  groupId: d.groupId ? (d.groupId as Id<"userGroups">) : undefined,
  extraModules: d.extraModules,
});

// ── Group editor ───────────────────────────────────────────────────────

export function GroupSheet({
  group,
  open,
  overview,
  onClose,
}: {
  /** null with open=true means a new group. */
  group: AccessGroup | null;
  open: boolean;
  overview: AccessOverview;
  onClose: () => void;
}) {
  const createGroup = useMutation(api.userGroups.createGroup);
  const updateGroup = useMutation(api.userGroups.updateGroup);
  const deleteGroup = useMutation(api.userGroups.deleteGroup);
  const { busy, run } = useRun();
  const [name, setName] = useState("");
  const [modules, setModules] = useState<ModuleKey[]>([]);
  const [roles, setRoles] = useState<EstateRole[]>([]);
  const [showRoles, setShowRoles] = useState(false);

  const key = open ? group?._id ?? "new" : null;
  useEffect(() => {
    setName(group?.name ?? "");
    setModules(group ? [...group.modules] : []);
    setRoles(group ? [...group.estateRoles] : []);
    setShowRoles(!!group && group.estateRoles.length > 0);
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  const enabled = MODULE_ORDER.filter((k) => overview.modules.some((m) => m.key === k));
  const valid = name.trim().length > 0 && modules.length > 0;

  const save = async () => {
    const args = { name: name.trim(), modules, estateRoles: roles };
    const ok = await run(
      async () => {
        if (group) await updateGroup({ groupId: group._id, ...args });
        else await createGroup(args);
        return true;
      },
      { success: group ? `${args.name} updated. Its members' access changed straight away.` : `${args.name} group created.` }
    );
    if (ok) onClose();
  };

  const remove = async () => {
    if (!group) return;
    if (group.memberCount > 0) {
      await confirm("Move people out first", `${group.name} still has ${group.memberCount} ${group.memberCount === 1 ? "person" : "people"}. Move them to another group, then delete it.`, "OK");
      return;
    }
    if (!(await confirm(`Delete ${group.name}?`, "The group is removed. Nobody is in it, so nobody loses access.", "Delete", true))) return;
    const ok = await run(async () => {
      await deleteGroup({ groupId: group._id });
      return true;
    }, { success: "Group deleted." });
    if (ok) onClose();
  };

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={group ? `Edit ${group.name}` : "New group"}
      footer={<Button title={group ? "Save group" : "Create group"} loading={busy} disabled={!valid} onPress={save} />}
    >
      <Field label="Group name" value={name} onChangeText={setName} placeholder="e.g. Finance" />
      <View style={{ gap: space.xs }}>
        <Text style={{ fontSize: font.sm, fontWeight: "600", color: colors.muted }}>Modules this group opens</Text>
        <CheckList options={enabled.map((k) => ({ value: k, label: moduleName(k), hint: MODULES[k].tagline }))} value={modules} onChange={setModules} />
        {modules.length === 0 ? <Body small style={{ color: colors.danger }}>Pick at least one module.</Body> : null}
      </View>
      <Toggle label="Job roles for everyone in the group (optional)" value={showRoles} onChange={setShowRoles} />
      {showRoles ? (
        <CheckList options={ESTATE_ROLES.map((r) => ({ value: r, label: ESTATE_ROLE_LABELS[r], hint: ESTATE_ROLE_HINTS[r] }))} value={roles} onChange={setRoles} />
      ) : null}
      {group ? (
        <>
          <Body small muted>
            {group.memberCount} {group.memberCount === 1 ? "person is" : "people are"} in this group. Changes apply to them straight away.
          </Body>
          <Button title="Delete group" icon="trash-outline" variant="danger" small disabled={busy} onPress={remove} />
        </>
      ) : null}
    </Sheet>
  );
}
