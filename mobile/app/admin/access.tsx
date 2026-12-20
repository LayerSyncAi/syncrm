/** Modules & groups: who can open each module and why, seats used, and the agency's groups. */
import { useState } from "react";
import { Text, View } from "react-native";
import { useMutation, useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import { ESTATE_ROLE_LABELS } from "../../../convex/lib/modules";
import { Badge, Body, Button, Card, Chips, EmptyState, Fab, Loading, Notice, Screen } from "../../components/ui";
import { AdminGuard } from "../../components/admin/AdminGuard";
import { GroupSheet, holderSource, moduleName, type AccessGroup } from "../../components/admin/ModuleAccess";
import { useRun } from "../../lib/useRun";
import { colors, font, space } from "../../lib/theme";

const SHOWN = 6;

function Inner() {
  const overview = useQuery(api.userGroups.overview);
  const suggest = useMutation(api.userGroups.createSuggestedGroups);
  const { busy, run } = useRun();
  const [tab, setTab] = useState<"modules" | "groups">("modules");
  const [editing, setEditing] = useState<AccessGroup | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);

  if (overview === undefined) return <Loading />;
  if (overview === null) return <EmptyState icon="business-outline" title="No agency" />;
  const readOnly = overview.readOnly;

  const openGroup = (g: AccessGroup | null) => {
    if (readOnly) return;
    setEditing(g);
    setSheetOpen(true);
  };

  return (
    <>
      <Screen>
        {readOnly ? <Notice tone="warning">Platform view is read-only. You can see {overview.orgName}'s access but not change it.</Notice> : null}
        {overview.asPlatform ? <Notice tone="warning">You are managing {overview.orgName}'s access as LayerSync. Changes take effect straight away.</Notice> : null}
        <Chips
          options={[
            { value: "modules", label: "Modules" },
            { value: "groups", label: `Groups (${overview.groups.length})` },
          ]}
          value={tab}
          onChange={setTab}
        />

        {tab === "modules" ? (
          overview.modules.length === 0 ? (
            <EmptyState icon="apps-outline" title="No modules switched on" />
          ) : (
            overview.modules.map((m) => {
              const full = m.limit !== null && m.used >= m.limit;
              const over = m.limit !== null && m.used > m.limit;
              const open = expanded === m.key;
              const shown = open ? m.holders : m.holders.slice(0, SHOWN);
              return (
                <Card key={m.key} style={{ gap: space.sm }}>
                  <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: space.sm }}>
                    <Text style={{ fontSize: font.lg, fontWeight: "700", color: colors.text }}>{moduleName(m.key)}</Text>
                    <Badge
                      label={m.limit === null ? `${m.used} ${m.used === 1 ? "person" : "people"}` : `${m.used} of ${m.limit} seats`}
                      tone={over ? "danger" : full ? "warning" : "neutral"}
                    />
                  </View>
                  {m.limit !== null ? (
                    <View style={{ height: 6, borderRadius: 3, backgroundColor: colors.surface, overflow: "hidden" }}>
                      <View
                        style={{
                          height: 6,
                          width: `${Math.min(100, m.limit === 0 ? 100 : (m.used / m.limit) * 100)}%`,
                          backgroundColor: over ? colors.danger : full ? colors.warning : colors.primary,
                        }}
                      />
                    </View>
                  ) : null}
                  {full ? <Body small style={{ color: over ? colors.danger : colors.warning }}>{over ? "Over the limit. Nobody new can be added until people are moved off." : "All seats taken. Ask LayerSync for more."}</Body> : null}
                  {m.holders.length === 0 ? (
                    <Body small muted>Nobody can open this yet.</Body>
                  ) : (
                    shown.map((h) => (
                      <View key={h.userId} style={{ flexDirection: "row", justifyContent: "space-between", gap: space.sm }}>
                        <Body style={{ flex: 1 }} numberOfLines={1}>{h.name}</Body>
                        <Body small muted>{holderSource(h)}</Body>
                      </View>
                    ))
                  )}
                  {m.holders.length > SHOWN ? (
                    <Button small variant="ghost" title={open ? "Show fewer" : `+${m.holders.length - SHOWN} more`} onPress={() => setExpanded(open ? null : m.key)} />
                  ) : null}
                </Card>
              );
            })
          )
        ) : (
          <>
            <Body muted>A group is a set of modules. Everyone in it opens those modules. Change a group and everyone in it changes straight away.</Body>
            {overview.groups.length === 0 ? (
              <Card style={{ gap: space.sm }}>
                <Text style={{ fontSize: font.md, fontWeight: "700", color: colors.text }}>No groups yet</Text>
                <Body small muted>Start with Sales, Finance, Property management and Valuations, then change them to suit the agency.</Body>
                {!readOnly ? (
                  <Button title="Add starter groups" icon="sparkles-outline" loading={busy} onPress={() => run(() => suggest({}), { success: "Starter groups added." })} />
                ) : null}
              </Card>
            ) : (
              overview.groups.map((g) => (
                <Card key={g._id} onPress={readOnly ? undefined : () => openGroup(g)} style={{ gap: space.sm }}>
                  <View style={{ flexDirection: "row", justifyContent: "space-between", gap: space.sm }}>
                    <Text style={{ fontSize: font.md, fontWeight: "700", color: colors.text, flex: 1 }}>{g.name}</Text>
                    <Body small muted>{g.memberCount} {g.memberCount === 1 ? "person" : "people"}</Body>
                  </View>
                  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space.xs }}>
                    {g.modules.map((k) => (
                      <Badge key={k} label={moduleName(k)} tone="success" />
                    ))}
                  </View>
                  {g.estateRoles.length > 0 ? <Body small muted>Job roles: {g.estateRoles.map((r) => ESTATE_ROLE_LABELS[r]).join(", ")}</Body> : null}
                  {!readOnly ? <Body small style={{ color: colors.brand }}>Tap to edit</Body> : null}
                </Card>
              ))
            )}
          </>
        )}
      </Screen>
      {tab === "groups" && !readOnly && !sheetOpen ? <Fab label="New group" icon="add" onPress={() => openGroup(null)} /> : null}
      <GroupSheet group={editing} open={sheetOpen} overview={overview} onClose={() => setSheetOpen(false)} />
    </>
  );
}

export default function AccessScreen() {
  return (
    <AdminGuard>
      <Inner />
    </AdminGuard>
  );
}
