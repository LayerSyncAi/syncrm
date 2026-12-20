/** Users: list with each person's modules, invite with a group and extras, and edit. */
import { useMemo, useState } from "react";
import { Text, View } from "react-native";
import { useAction, useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { Badge, Body, Button, Card, Chips, EmptyState, Fab, Field, List, Notice, SearchBar, Select, Sheet, Toggle } from "../../components/ui";
import { AdminGuard } from "../../components/admin/AdminGuard";
import { UserEditSheet } from "../../components/admin/UserEditSheet";
import { AccessBadges, AccessFields, accessArgs, accessSummary, emptyDraft, moduleName, type AccessDraft } from "../../components/admin/ModuleAccess";
import type { ModuleKey } from "../../lib/modules";
import { useSession } from "../../lib/session";
import { useRun } from "../../lib/useRun";
import { reportSignIn } from "../../lib/admin/signIn";
import { colors, font, space } from "../../lib/theme";

const validEmail = (e: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);

function Inner() {
  const { user: me } = useSession();
  const overview = useQuery(api.userGroups.overview);
  const createUser = useAction(api.users.adminCreateUser);
  const branches = useQuery(api.hub.listBranches);
  const { busy, run } = useRun();
  const [search, setSearch] = useState("");
  const [moduleFilter, setModuleFilter] = useState<ModuleKey | "all">("all");
  const [editId, setEditId] = useState<Id<"users"> | null>(null);
  const [creating, setCreating] = useState(false);
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<"admin" | "agent">("agent");
  const [isActive, setIsActive] = useState(true);
  const [access, setAccess] = useState<AccessDraft>(emptyDraft);
  const [branchId, setBranchId] = useState("");
  const [error, setError] = useState<string | null>(null);

  const people = overview?.people;
  const readOnly = !!overview?.readOnly;

  const sorted = useMemo(() => {
    if (!people) return undefined;
    const q = search.trim().toLowerCase();
    return [...people]
      .filter((u) => !q || `${u.fullName ?? ""} ${u.name ?? ""} ${u.email ?? ""}`.toLowerCase().includes(q))
      .filter((u) => moduleFilter === "all" || u.access.some((a) => a.key === moduleFilter))
      .sort((a, b) => {
        if (a.role !== b.role) return a.role === "admin" ? -1 : 1;
        return (a.fullName || a.name || a.email || "").localeCompare(b.fullName || b.name || b.email || "");
      });
  }, [people, search, moduleFilter]);

  const editing = people?.find((u) => u._id === editId) ?? null;

  const resetForm = () => {
    setFullName("");
    setEmail("");
    setRole("agent");
    setIsActive(true);
    setAccess(emptyDraft());
    setBranchId("");
    setError(null);
  };

  const create = async () => {
    if (!fullName.trim()) return setError("Full name is required");
    if (!email.trim()) return setError("Email is required");
    if (!validEmail(email.trim())) return setError("Please enter a valid email address");
    setError(null);
    const name = fullName.trim();
    const address = email.trim().toLowerCase();
    const result = await run(() =>
      createUser({
        fullName: name,
        email: address,
        role,
        isActive,
        estateRoles: role === "agent" ? access.estateRoles : undefined,
        access: role === "agent" ? accessArgs(access) : undefined,
        branchId: branchId || undefined,
      })
    );
    if (result) {
      reportSignIn(result, { name, email: address }, `Invite emailed to ${name}.`);
      setCreating(false);
      resetForm();
    }
  };

  const filterOptions: Array<{ value: ModuleKey | "all"; label: string }> = [
    { value: "all", label: "Everyone" },
    ...(overview?.modules ?? []).map((m) => ({ value: m.key, label: moduleName(m.key) })),
  ];

  return (
    <>
      <List
        data={sorted}
        keyExtractor={(u) => u._id}
        header={
          <View style={{ gap: space.sm }}>
            {readOnly ? <Notice tone="warning">Platform view is read-only. You can see who opens what, but not change it.</Notice> : null}
            {overview?.asPlatform ? <Notice tone="warning">You are managing {overview.orgName}'s users as LayerSync. Changes take effect straight away.</Notice> : null}
            <SearchBar value={search} onChangeText={setSearch} placeholder="Search users" />
            <Chips options={filterOptions} value={moduleFilter} onChange={setModuleFilter} />
          </View>
        }
        empty={<EmptyState icon="people-outline" title={moduleFilter === "all" ? "No users found" : `Nobody opens ${moduleName(moduleFilter)}`} />}
        renderItem={({ item: u }) => (
          <Card onPress={() => setEditId(u._id)} style={{ gap: space.xs, padding: space.md }}>
            <View style={{ flexDirection: "row", justifyContent: "space-between", gap: space.sm }}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={{ fontSize: font.md, fontWeight: "600", color: colors.text }} numberOfLines={1}>
                  {`${u.fullName || u.name || "Unknown"}${u._id === me?._id ? " (you)" : ""}`}
                </Text>
                {u.email ? <Body small muted numberOfLines={1}>{u.email}</Body> : null}
              </View>
              <View style={{ alignItems: "flex-end", gap: space.xs }}>
                <Badge label={u.isActive ? "Active" : "Inactive"} tone={u.isActive ? "success" : "neutral"} />
                {u.resetPasswordOnNextLogin ? <Badge label="Reset pending" tone="warning" /> : null}
              </View>
            </View>
            <Body small muted>{accessSummary(u)}</Body>
            <AccessBadges person={u} />
          </Card>
        )}
      />
      {!readOnly && !creating && !editing ? <Fab label="Invite user" icon="person-add" onPress={() => setCreating(true)} /> : null}
      {overview ? <UserEditSheet person={editing} overview={overview} meId={me?._id} onClose={() => setEditId(null)} /> : null}
      <Sheet open={creating} onClose={() => setCreating(false)} title="Invite user" footer={<Button title="Send invite" loading={busy} onPress={create} />}>
        {error ? <Body style={{ color: colors.danger }}>{error}</Body> : null}
        <Field label="Full name" value={fullName} onChangeText={setFullName} placeholder="John Doe" />
        <Field
          label="Email"
          value={email}
          onChangeText={setEmail}
          placeholder="john@agency.com"
          keyboardType="email-address"
          autoCapitalize="none"
          autoCorrect={false}
          hint="They sign in with this email. We email them a temporary password, which they change on first sign-in."
        />
        <Select
          label="Role"
          value={role}
          options={[
            { value: "agent", label: "Agent" },
            { value: "admin", label: "Admin" },
          ]}
          onChange={setRole}
          hint="Admins can manage users, stages, and all settings"
        />
        {overview ? <AccessFields draft={access} onChange={setAccess} overview={overview} isAdmin={role === "admin"} /> : null}
        {branches && branches.length > 0 ? (
          <Select
            label="Branch"
            value={branchId}
            options={[{ value: "", label: "No branch" }, ...branches.map((b) => ({ value: b.id, label: b.name }))]}
            onChange={setBranchId}
          />
        ) : null}
        <Toggle label="Active" hint="Inactive users cannot log in" value={isActive} onChange={setIsActive} />
      </Sheet>
    </>
  );
}

export default function UsersScreen() {
  return (
    <AdminGuard>
      <Inner />
    </AdminGuard>
  );
}
