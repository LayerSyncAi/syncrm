/** Edit one user: role, module access (group, extras, job roles), branch, timezone, status and password reset. */
import { useEffect, useState } from "react";
import { Text, View } from "react-native";
import { useAction, useMutation, useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import { TIMEZONES } from "@/lib/timezones";
import { Badge, Body, Button, Card, Row, Select, Sheet } from "../ui";
import { AccessBadges, AccessFields, draftFromPerson, emptyDraft, sameDraft, type AccessDraft, type AccessOverview, type AccessPerson } from "./ModuleAccess";
import { confirm, useRun } from "../../lib/useRun";
import { reportSignIn } from "../../lib/admin/signIn";
import { colors, font, space } from "../../lib/theme";
import type { Id } from "../../../convex/_generated/dataModel";

type User = AccessPerson;
const nameOf = (u: User) => u.fullName || u.name || u.email || "Unknown";

export function UserEditSheet({
  person: user,
  overview,
  meId,
  onClose,
}: {
  person: User | null;
  overview: AccessOverview;
  meId: string | undefined;
  onClose: () => void;
}) {
  const setUserActive = useMutation(api.users.adminSetUserActive);
  const setUserRole = useMutation(api.users.adminSetUserRole);
  const setTimezone = useMutation(api.users.adminUpdateUserTimezone);
  const resetPassword = useAction(api.users.adminResetUserPassword);
  const setUserAccess = useMutation(api.userGroups.setUserAccess);
  const setBranch = useMutation(api.users.adminSetUserBranch);
  const branches = useQuery(api.hub.listBranches);
  const { busy, run } = useRun();
  const [draft, setDraft] = useState<AccessDraft>(emptyDraft);
  const enabled = overview.modules.map((m) => m.key);
  const readOnly = overview.readOnly;

  // Seed the access draft whenever a different user is opened.
  const userId = user?._id;
  useEffect(() => {
    setDraft(user ? draftFromPerson(user, enabled) : emptyDraft());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId]);

  if (!user) return <Sheet open={false} onClose={onClose} title="Edit user">{null}</Sheet>;

  const dirty = user.role !== "admin" && !sameDraft(draft, draftFromPerson(user, enabled));

  const saveAccess = () =>
    run(
      () =>
        setUserAccess({
          userId: user._id,
          groupId: draft.groupId ? (draft.groupId as Id<"userGroups">) : undefined,
          extraModules: draft.extraModules,
          estateRoles: draft.estateRoles,
        }),
      { success: "Module access saved." }
    );

  if (readOnly) {
    return (
      <Sheet open onClose={onClose} title={nameOf(user)}>
        <Body small style={{ color: colors.warning }}>Platform view is read-only.</Body>
        {user.email ? <Body muted>{user.email}</Body> : null}
        <Body small muted>{user.role === "admin" ? "Admin" : "Agent"}{user.groupName ? ` · ${user.groupName} group` : ""}</Body>
        <AccessBadges person={user} />
      </Sheet>
    );
  }

  return (
    <Sheet
      open
      onClose={onClose}
      title={`Edit ${nameOf(user)}`}
      footer={user.role === "admin" ? undefined : <Button title="Save module access" loading={busy} disabled={!dirty} onPress={saveAccess} />}
    >
      {user.email ? <Body muted>{user.email}</Body> : null}

      <Select
        label="Role"
        value={user.role}
        options={[
          { value: "agent", label: "Agent" },
          { value: "admin", label: "Admin" },
        ]}
        onChange={(role) => user.role !== role && run(() => setUserRole({ userId: user._id, role }), { success: role === "admin" ? "Upgraded to Admin." : "Downgraded to Agent." })}
        hint="Admins can manage users, stages, and all settings."
      />

      <View style={{ gap: space.sm }}>
        <Text style={{ fontSize: font.sm, fontWeight: "600", color: colors.muted }}>Module access</Text>
        <AccessBadges person={user} />
        <AccessFields draft={draft} onChange={setDraft} overview={overview} isAdmin={user.role === "admin"} holdsNow={user.access.map((a) => a.key)} />
        {dirty ? <Body small style={{ color: colors.warning }}>Unsaved change. Tap Save module access below.</Body> : null}
      </View>

      {branches && branches.length > 0 ? (
        <Select
          label="Branch"
          value={user.branchId ?? ""}
          options={[{ value: "", label: "No branch" }, ...branches.map((b) => ({ value: b.id, label: b.name }))]}
          onChange={(branchId) =>
            (user.branchId ?? "") !== branchId &&
            run(() => setBranch({ userId: user._id, branchId: branchId || undefined }), { success: "Branch updated." })
          }
        />
      ) : null}

      <Select
        label="Timezone"
        value={user.timezone ?? ""}
        placeholder="Not set"
        options={[{ value: "", label: "Not set" }, ...TIMEZONES.map((tz) => ({ value: tz.value, label: tz.label }))]}
        onChange={(timezone) => run(() => setTimezone({ userId: user._id, timezone }))}
      />

      <Card style={{ gap: space.sm }}>
        <Row style={{ justifyContent: "space-between" }}>
          <Text style={{ fontSize: font.md, fontWeight: "600", color: colors.text }}>Account status</Text>
          <Badge label={user.isActive ? "Active" : "Inactive"} tone={user.isActive ? "success" : "danger"} />
        </Row>
        <Body small muted>{user.isActive ? "User can sign in and use the app." : "User is blocked from signing in."}</Body>
        <Button
          title={user.isActive ? "Deactivate" : "Activate"}
          variant={user.isActive ? "danger" : "primary"}
          disabled={busy}
          onPress={() => run(() => setUserActive({ userId: user._id, isActive: !user.isActive }), { success: user.isActive ? "User deactivated." : "User activated." })}
        />
      </Card>

      {user._id !== meId && (
        <Card style={{ gap: space.sm }}>
          <Text style={{ fontSize: font.md, fontWeight: "600", color: colors.text }}>Reset password</Text>
          <Body small muted>
            {user.resetPasswordOnNextLogin
              ? "A temporary password is pending. Resetting again emails a new one and the old one stops working."
              : "Emails them a new temporary password. They must change it when they next sign in."}
          </Body>
          <Button
            title="Reset password"
            variant="secondary"
            disabled={busy}
            onPress={async () => {
              if (!(await confirm("Reset password?", `${nameOf(user)} is emailed a new temporary password.`, "Reset", true))) return;
              const result = await run(() => resetPassword({ targetUserId: user._id }));
              reportSignIn(result, { name: nameOf(user), email: user.email ?? "" }, "New temporary password emailed.");
            }}
          />
        </Card>
      )}
    </Sheet>
  );
}
