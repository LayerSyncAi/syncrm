"use client";

/**
 * The pieces of the admin Users screen that deal with module access:
 * module cards (who can open what, and seats), groups, the per-person access
 * editor and the module chips shown on every person.
 *
 * The rules live on the server (convex/userGroups.ts, convex/lib/modules.ts);
 * these components only show them.
 */
import { useState } from "react";
import { useMutation } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { Loader2, Pencil, Plus, Sparkles, Trash2 } from "lucide-react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import {
  ESTATE_ROLES,
  ESTATE_ROLE_HINTS,
  ESTATE_ROLE_LABELS,
  ESTATE_ROLE_MODULES,
  legacyRoleModules,
  type EstateRole,
  type ModuleAccessSource,
} from "../../../convex/lib/modules";
import { MODULES, MODULE_ORDER, type ModuleKey } from "@/config/modules";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Modal } from "@/components/ui/modal";
import { StaggeredDropDown } from "@/components/ui/staggered-dropdown";
import { animatedToast } from "@/components/ui/animated-toaster";
import { getErrorMessage } from "@/lib/errors";
import { cn } from "@/lib/utils";

export type AccessOverview = NonNullable<FunctionReturnType<typeof api.userGroups.overview>>;
export type AccessPerson = AccessOverview["people"][number];
export type AccessGroup = AccessOverview["groups"][number];
export type AccessModule = AccessOverview["modules"][number];

export const moduleName = (k: ModuleKey) => MODULES[k].name;

export function initials(name: string) {
  return (
    name
      .split(/\s+/)
      .filter(Boolean)
      .map((n) => n[0])
      .join("")
      .toUpperCase()
      .slice(0, 2) || "U"
  );
}

// ── Small building blocks ─────────────────────────────────

/** An on/off switch with a visible label, usable by keyboard and screen readers. */
export function Toggle({
  checked,
  onChange,
  disabled,
  label,
  hint,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  label: string;
  hint?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        "flex min-h-11 w-full items-center justify-between gap-3 rounded-lg border px-3 py-2 text-left text-sm transition-colors",
        checked ? "border-primary-600/60 bg-primary-600/10" : "border-border",
        disabled ? "cursor-not-allowed opacity-60" : "hover:bg-row-hover"
      )}
    >
      <span className="min-w-0">
        <span className="block font-medium">{label}</span>
        {hint && <span className="block text-xs text-text-muted">{hint}</span>}
      </span>
      <span
        aria-hidden="true"
        className={cn(
          "relative inline-flex h-6 w-10 shrink-0 items-center rounded-full transition-colors",
          checked ? "bg-primary-600" : "bg-border-strong"
        )}
      >
        <span
          className={cn(
            "block h-4 w-4 rounded-full bg-white shadow transition-transform",
            checked ? "translate-x-5" : "translate-x-1"
          )}
        />
      </span>
    </button>
  );
}

const SOURCE_STYLE: Record<ModuleAccessSource, string> = {
  admin: "bg-[var(--status-success-bg)] text-[var(--status-success-fg)]",
  group: "bg-[var(--status-info-bg)] text-[var(--status-info-fg)]",
  roles: "bg-[var(--status-info-bg)] text-[var(--status-info-fg)]",
  extra: "bg-[var(--status-warning-bg)] text-[var(--status-warning-fg)]",
};

function Pill({ className, children }: { className?: string; children: React.ReactNode }) {
  return (
    <span className={cn("inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium", className)}>
      {children}
    </span>
  );
}

/** Every module a person can open, with extras marked. Never "No roles". */
export function AccessChips({ person }: { person: AccessPerson }) {
  if (person.role === "admin") {
    return <Pill className={SOURCE_STYLE.admin}>Admin · every module</Pill>;
  }
  if (person.access.length === 0) {
    return (
      <Pill className={SOURCE_STYLE.extra}>
        {person.usesGroups && !person.groupId ? "No modules: choose a group" : "No modules yet: choose a group"}
      </Pill>
    );
  }
  return (
    <>
      {person.access.map((a) => (
        <Pill key={a.key} className={SOURCE_STYLE[a.source]}>
          {moduleName(a.key)}
          {a.source === "extra" ? " · extra" : ""}
        </Pill>
      ))}
    </>
  );
}

/** "Finance group", "Admin", "Job roles" or "No group yet": where a person's access comes from. */
export function accessSummary(person: AccessPerson): string {
  if (person.role === "admin") return "Admin";
  if (!person.usesGroups) return "Not in a group yet (access from job roles)";
  return person.groupName ? `${person.groupName} group` : "No group yet";
}

const SOURCE_LABEL = (h: AccessModule["holders"][number]) =>
  h.source === "admin"
    ? "Admin"
    : h.source === "extra"
      ? "Extra access"
      : h.source === "roles"
        ? "Job roles"
        : `${h.groupName ?? "Group"} group`;

// ── Modules tab ──────────────────────────────────────────

const SHOWN_HOLDERS = 4;

export function ModuleCards({
  modules,
  onManage,
}: {
  modules: AccessOverview["modules"];
  onManage?: (key: ModuleKey) => void;
}) {
  const [expanded, setExpanded] = useState<Set<ModuleKey>>(new Set());
  if (modules.length === 0) {
    return <p className="text-sm text-text-muted">Your agency has no modules switched on yet.</p>;
  }
  return (
    <div className="grid gap-4 md:grid-cols-2">
      {modules.map((m) => {
        const def = MODULES[m.key];
        const Icon = def.icon;
        const full = m.limit !== null && m.used >= m.limit;
        const pct = m.limit ? Math.min(100, Math.round((m.used / m.limit) * 100)) : 0;
        const open = expanded.has(m.key);
        const shown = open ? m.holders : m.holders.slice(0, SHOWN_HOLDERS);
        return (
          <section
            key={m.key}
            className="flex flex-col rounded-[20px] border border-border bg-card-bg p-4 shadow-[var(--shadow-card)]"
            aria-label={def.name}
          >
            <div className="flex items-center justify-between gap-3">
              <div className="flex min-w-0 items-center gap-2">
                <span className={cn("flex h-8 w-8 shrink-0 items-center justify-center rounded-lg", def.accent)}>
                  <Icon className="h-4 w-4" />
                </span>
                <h3 className="truncate font-semibold">{def.name}</h3>
              </div>
              <p className={cn("shrink-0 text-sm font-medium", full ? "text-danger" : "text-text-muted")}>
                {m.limit === null
                  ? `${m.used} ${m.used === 1 ? "person" : "people"}`
                  : `${m.used} of ${m.limit} seats${full ? " · full" : ""}`}
              </p>
            </div>
            {m.limit !== null && (
              <div
                className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-surface-2"
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={m.limit}
                aria-valuenow={m.used}
                aria-label={`${def.name} seats in use`}
              >
                <div className={cn("h-full rounded-full", full ? "bg-danger" : "bg-primary-600")} style={{ width: `${pct}%` }} />
              </div>
            )}
            <ul className="mt-3 divide-y divide-border">
              {shown.length === 0 && <li className="py-2 text-sm text-text-muted">Nobody can open this yet.</li>}
              {shown.map((h) => (
                <li key={h.userId} className="flex items-center justify-between gap-2 py-2 text-sm">
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary-600/20 text-[10px] font-semibold text-primary-ink">
                      {initials(h.name)}
                    </span>
                    <span className="truncate">{h.name}</span>
                  </span>
                  <Pill className={cn("shrink-0", SOURCE_STYLE[h.source])}>{SOURCE_LABEL(h)}</Pill>
                </li>
              ))}
            </ul>
            {m.holders.length > SHOWN_HOLDERS && (
              <button
                type="button"
                className="mt-1 self-start text-sm text-text-muted underline-offset-2 hover:underline"
                onClick={() =>
                  setExpanded((prev) => {
                    const next = new Set(prev);
                    if (next.has(m.key)) next.delete(m.key);
                    else next.add(m.key);
                    return next;
                  })
                }
              >
                {open ? "Show fewer" : `+ ${m.holders.length - SHOWN_HOLDERS} more`}
              </button>
            )}
            {full && <p className="mt-2 text-xs text-danger">Seats full. Contact LayerSync to add more.</p>}
            {onManage && (
              <div className="mt-auto pt-3">
                <Button variant="secondary" size="sm" onClick={() => onManage(m.key)}>
                  Manage access
                </Button>
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}

// ── Groups tab ───────────────────────────────────────────

export function GroupCards({
  groups,
  enabledModules,
  readOnly,
}: {
  groups: AccessGroup[];
  enabledModules: ModuleKey[];
  readOnly: boolean;
}) {
  const [editing, setEditing] = useState<AccessGroup | "new" | null>(null);
  const [addingStarters, setAddingStarters] = useState(false);
  const createSuggested = useMutation(api.userGroups.createSuggestedGroups);

  const addStarters = async () => {
    setAddingStarters(true);
    try {
      const created = await createSuggested({});
      if (created.length === 0) animatedToast.info("Those groups already exist");
      else animatedToast.success(`Added ${created.join(", ")}`, { description: "Check each group's modules, then add people." });
    } catch (err) {
      animatedToast.error("Could not add the groups", { description: getErrorMessage(err) });
    } finally {
      setAddingStarters(false);
    }
  };

  return (
    <div className="space-y-4">
      {groups.length === 0 ? (
        <div className="rounded-[20px] border border-dashed border-border p-6 text-center">
          <p className="font-medium">No groups yet</p>
          <p className="mx-auto mt-1 max-w-md text-sm text-text-muted">
            A group is a team such as Sales or Finance. Everyone in a group opens the group&apos;s modules.
          </p>
          {!readOnly && (
            <div className="mt-4 flex flex-wrap justify-center gap-2">
              <Button variant="secondary" onClick={addStarters} disabled={addingStarters} className="gap-2">
                {addingStarters ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
                Add starter groups
              </Button>
              <Button onClick={() => setEditing("new")} className="gap-2">
                <Plus className="h-4 w-4" />
                New group
              </Button>
            </div>
          )}
        </div>
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {groups.map((g) => (
            <section key={g._id} className="rounded-[20px] border border-border bg-card-bg p-4 shadow-[var(--shadow-card)]">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h3 className="truncate font-semibold">{g.name}</h3>
                  <p className="text-xs text-text-muted">
                    {g.memberCount} {g.memberCount === 1 ? "person" : "people"}
                  </p>
                </div>
                {!readOnly && (
                  <Button variant="ghost" size="sm" className="gap-1" onClick={() => setEditing(g)} aria-label={`Edit ${g.name}`}>
                    <Pencil className="h-3.5 w-3.5" />
                    Edit
                  </Button>
                )}
              </div>
              <div className="mt-3 flex flex-wrap gap-1.5">
                {g.modules.map((k) => (
                  <Pill
                    key={k}
                    className={cn(
                      SOURCE_STYLE.admin,
                      !enabledModules.includes(k) && "line-through opacity-60"
                    )}
                  >
                    {moduleName(k)}
                  </Pill>
                ))}
              </div>
              {g.estateRoles.length > 0 && (
                <p className="mt-2 text-xs text-text-muted">
                  Works as: {g.estateRoles.map((r) => ESTATE_ROLE_LABELS[r]).join(", ")}
                </p>
              )}
            </section>
          ))}
        </div>
      )}
      {groups.length > 0 && !readOnly && (
        <div className="flex justify-center">
          <Button onClick={() => setEditing("new")} className="gap-2">
            <Plus className="h-4 w-4" />
            New group
          </Button>
        </div>
      )}
      <p className="text-center text-xs text-text-muted">
        Changing a group&apos;s modules updates everyone in it straight away.
      </p>

      <GroupEditor
        key={editing === "new" ? "new" : editing?._id ?? "closed"}
        group={editing}
        enabledModules={enabledModules}
        onClose={() => setEditing(null)}
      />
    </div>
  );
}

function GroupEditor({
  group,
  enabledModules,
  onClose,
}: {
  group: AccessGroup | "new" | null;
  enabledModules: ModuleKey[];
  onClose: () => void;
}) {
  const existing = group && group !== "new" ? group : null;
  const [name, setName] = useState(existing?.name ?? "");
  const [modules, setModules] = useState<ModuleKey[]>(existing?.modules ?? []);
  const [roles, setRoles] = useState<EstateRole[]>(existing?.estateRoles ?? []);
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const createGroup = useMutation(api.userGroups.createGroup);
  const updateGroup = useMutation(api.userGroups.updateGroup);
  const deleteGroup = useMutation(api.userGroups.deleteGroup);

  // Modules the agency has, plus any the group kept after the agency switched it off.
  const choices = MODULE_ORDER.filter((k) => enabledModules.includes(k) || existing?.modules.includes(k));
  const relevantRoles = ESTATE_ROLES.filter((r) => ESTATE_ROLE_MODULES[r].some((k) => modules.includes(k)));

  const save = async () => {
    setSaving(true);
    setError(null);
    // Job roles only matter for the modules the group opens.
    const keptRoles = roles.filter((r) => relevantRoles.includes(r));
    try {
      if (existing) {
        await updateGroup({ groupId: existing._id, name, modules, estateRoles: keptRoles });
        animatedToast.success(`${name.trim()} updated`, {
          description: existing.memberCount > 0 ? `${existing.memberCount} ${existing.memberCount === 1 ? "person" : "people"} now have these modules.` : undefined,
        });
      } else {
        await createGroup({ name, modules, estateRoles: keptRoles });
        animatedToast.success(`${name.trim()} group created`);
      }
      onClose();
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!existing) return;
    setSaving(true);
    setError(null);
    try {
      await deleteGroup({ groupId: existing._id });
      animatedToast.success(`${existing.name} deleted`);
      onClose();
    } catch (err) {
      setError(getErrorMessage(err));
      setConfirmDelete(false);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={group !== null}
      onClose={onClose}
      title={existing ? `Edit ${existing.name}` : "New group"}
      description={existing ? `${existing.memberCount} ${existing.memberCount === 1 ? "person" : "people"} in this group` : "Pick the modules everyone in this group opens."}
      footer={
        <div className="flex flex-wrap items-center justify-between gap-2">
          {existing ? (
            confirmDelete ? (
              <div className="flex items-center gap-2">
                <Button variant="secondary" size="sm" onClick={() => setConfirmDelete(false)} disabled={saving}>
                  Keep
                </Button>
                <Button variant="destructive" size="sm" onClick={remove} disabled={saving}>
                  Delete group
                </Button>
              </div>
            ) : (
              <Button variant="ghost" size="sm" className="gap-1 text-danger" onClick={() => setConfirmDelete(true)} disabled={saving}>
                <Trash2 className="h-3.5 w-3.5" />
                Delete
              </Button>
            )
          ) : (
            <span />
          )}
          <Button onClick={save} disabled={saving || !name.trim() || modules.length === 0} className="min-w-28">
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : existing ? "Save group" : "Create group"}
          </Button>
        </div>
      }
    >
      <div className="space-y-5">
        {error && <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-600">{error}</p>}
        <div className="space-y-2">
          <Label htmlFor="group-name">Group name</Label>
          <Input id="group-name" value={name} maxLength={60} placeholder="e.g. Finance" onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="space-y-2">
          <Label>Modules</Label>
          <div className="grid gap-2 sm:grid-cols-2">
            {choices.map((k) => (
              <Toggle
                key={k}
                label={moduleName(k)}
                hint={enabledModules.includes(k) ? MODULES[k].tagline : "Switched off for your agency"}
                checked={modules.includes(k)}
                onChange={(on) => setModules((prev) => (on ? [...prev, k] : prev.filter((m) => m !== k)))}
              />
            ))}
          </div>
        </div>
        {relevantRoles.length > 0 && (
          <div className="space-y-2">
            <Label>What people in this group do (optional)</Label>
            <p className="text-xs text-text-muted">
              Modules decide what they can open. These decide what they can do inside them.
            </p>
            <div className="grid gap-2">
              {relevantRoles.map((r) => (
                <Toggle
                  key={r}
                  label={ESTATE_ROLE_LABELS[r]}
                  hint={ESTATE_ROLE_HINTS[r]}
                  checked={roles.includes(r)}
                  onChange={(on) => setRoles((prev) => (on ? [...prev, r] : prev.filter((x) => x !== r)))}
                />
              ))}
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}

// ── One person's access ──────────────────────────────────

export type AccessDraft = {
  groupId: Id<"userGroups"> | "";
  extraModules: ModuleKey[];
  estateRoles: EstateRole[];
};

/**
 * Start the editor from what the person can open as an agent today, so saving
 * changes nothing by surprise. `enabled` is the agency's switched-on modules.
 */
export function draftFromPerson(person: AccessPerson, enabled: readonly ModuleKey[]): AccessDraft {
  if (person.usesGroups) {
    return { groupId: person.groupId ?? "", extraModules: person.extraModules, estateRoles: person.estateRoles };
  }
  // Not in a group yet: the modules their job roles open become extras until a group is picked.
  return {
    groupId: "",
    extraModules: legacyRoleModules({ ...person, role: "agent" }).filter((k) => enabled.includes(k)),
    estateRoles: person.estateRoles,
  };
}

export function sameDraft(a: AccessDraft, b: AccessDraft) {
  const same = <T,>(x: T[], y: T[]) => x.length === y.length && x.every((v) => y.includes(v));
  return a.groupId === b.groupId && same(a.extraModules, b.extraModules) && same(a.estateRoles, b.estateRoles);
}

/**
 * Pick the group first, and its modules are included. Extra modules switch on
 * one by one. Job roles (what they do inside a module) sit underneath.
 */
export function AccessEditor({
  draft,
  onChange,
  groups,
  modules,
  isAdmin,
  disabled,
  wasInGroups = true,
}: {
  draft: AccessDraft;
  onChange: (next: AccessDraft) => void;
  groups: AccessGroup[];
  modules: AccessOverview["modules"];
  isAdmin: boolean;
  disabled?: boolean;
  /** False for someone whose job roles still decide their modules. */
  wasInGroups?: boolean;
}) {
  const [showRoles, setShowRoles] = useState(draft.estateRoles.length > 0);
  if (isAdmin) {
    return (
      <p className="rounded-lg border border-border bg-surface-2 px-3 py-2 text-sm text-text-muted">
        Admins open every module your agency has and can manage staff. Change their role to Agent to choose a group.
      </p>
    );
  }
  const enabled = modules.map((m) => m.key);
  const group = groups.find((g) => g._id === draft.groupId) ?? null;
  const fromGroup = group ? group.modules.filter((k) => enabled.includes(k)) : [];
  const extrasOffered = enabled.filter((k) => !fromGroup.includes(k));
  const seatsFull = (k: ModuleKey) => {
    const m = modules.find((x) => x.key === k);
    return !!m && m.limit !== null && m.used >= m.limit;
  };
  const allModules = [...fromGroup, ...draft.extraModules.filter((k) => !fromGroup.includes(k))];
  const relevantRoles = ESTATE_ROLES.filter((r) => ESTATE_ROLE_MODULES[r].some((k) => allModules.includes(k)));

  return (
    <div className="space-y-4">
      {!wasInGroups && (
        <p className="rounded-lg border border-[var(--status-info-bg)] bg-[var(--status-info-bg)]/40 px-3 py-2 text-xs text-[var(--status-info-fg)]">
          This person is not in a group yet. Their current modules are switched on below as extras, so saving keeps
          their access. Pick a group to manage them with their team.
        </p>
      )}
      <div className="space-y-2">
        <Label className="text-xs uppercase tracking-wide text-text-muted">Group</Label>
        <StaggeredDropDown
          value={draft.groupId}
          disabled={disabled}
          onChange={(val) => {
            const next = groups.find((g) => g._id === val);
            // Modules the new group includes are no longer extras.
            onChange({
              ...draft,
              groupId: (val as Id<"userGroups">) || "",
              extraModules: draft.extraModules.filter((k) => !next?.modules.includes(k)),
            });
          }}
          options={[
            { value: "", label: groups.length === 0 ? "No groups yet (create one in Groups)" : "No group" },
            ...groups.map((g) => ({ value: g._id, label: g.name })),
          ]}
        />
      </div>

      {group && (
        <div className="space-y-2">
          <Label className="text-xs uppercase tracking-wide text-text-muted">From the {group.name} group</Label>
          {fromGroup.length === 0 ? (
            <p className="text-sm text-text-muted">This group has no modules your agency has switched on.</p>
          ) : (
            <div className="grid gap-2">
              {fromGroup.map((k) => (
                <div key={k} className="flex min-h-11 items-center justify-between rounded-lg border border-border bg-surface-2 px-3 py-2 text-sm">
                  <span className="font-medium">{moduleName(k)}</span>
                  <span className="text-xs text-text-muted">included</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {extrasOffered.length > 0 && (
        <div className="space-y-2">
          <Label className="text-xs uppercase tracking-wide text-text-muted">Extra modules</Label>
          <p className="text-xs text-text-muted">For this person only, on top of their group.</p>
          <div className="grid gap-2">
            {extrasOffered.map((k) => {
              const on = draft.extraModules.includes(k);
              const full = !on && seatsFull(k);
              return (
                <Toggle
                  key={k}
                  label={full ? `${moduleName(k)} · seats full` : moduleName(k)}
                  checked={on}
                  disabled={disabled || full}
                  onChange={(next) =>
                    onChange({
                      ...draft,
                      extraModules: next ? [...draft.extraModules, k] : draft.extraModules.filter((m) => m !== k),
                    })
                  }
                />
              );
            })}
          </div>
        </div>
      )}

      {allModules.length === 0 && (
        <p className="rounded-lg bg-[var(--status-warning-bg)] px-3 py-2 text-sm text-[var(--status-warning-fg)]">
          No modules yet: choose a group or switch on a module. They will only see the Hub.
        </p>
      )}

      {relevantRoles.length > 0 && (
        <div className="space-y-2">
          <button
            type="button"
            className="text-sm font-medium text-primary-ink underline-offset-2 hover:underline"
            onClick={() => setShowRoles((s) => !s)}
            aria-expanded={showRoles}
          >
            {showRoles ? "Hide" : "Show"} what they do inside a module{draft.estateRoles.length > 0 ? ` (${draft.estateRoles.length})` : ""}
          </button>
          {showRoles && (
            <div className="grid gap-2">
              {group && group.estateRoles.length > 0 && (
                <p className="text-xs text-text-muted">
                  From the group: {group.estateRoles.map((r) => ESTATE_ROLE_LABELS[r]).join(", ")}
                </p>
              )}
              {relevantRoles.map((r) => {
                const viaGroup = !!group?.estateRoles.includes(r);
                return (
                  <Toggle
                    key={r}
                    label={viaGroup ? `${ESTATE_ROLE_LABELS[r]} · from group` : ESTATE_ROLE_LABELS[r]}
                    hint={ESTATE_ROLE_HINTS[r]}
                    checked={viaGroup || draft.estateRoles.includes(r)}
                    disabled={disabled || viaGroup}
                    onChange={(next) =>
                      onChange({
                        ...draft,
                        estateRoles: next ? [...draft.estateRoles, r] : draft.estateRoles.filter((x) => x !== r),
                      })
                    }
                  />
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
