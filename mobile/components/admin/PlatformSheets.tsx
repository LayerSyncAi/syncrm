/** Platform sheets: module switches, seats per module and the typed-confirmation purge. */
import { useEffect, useState } from "react";
import { Text } from "react-native";
import { useMutation, useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { Body, Button, CheckList, Field, Loading, Sheet } from "../ui";
import type { SeatLimits } from "../../../convex/lib/moduleSeats";
import { MODULES, MODULE_ORDER, type ModuleKey } from "../../lib/modules";
import { useRun } from "../../lib/useRun";
import { colors, font } from "../../lib/theme";

export type OrgRow = {
  _id: Id<"organizations">;
  name: string;
  slug: string;
  deletingAt?: number;
  counts: { users: number; leads: number; contacts: number; properties: number };
  countCap: number;
  enabledModules: ModuleKey[];
};

export const formatCount = (n: number, cap: number) => (n > cap ? `${cap}+` : String(n));

export function ModulesSheet({ org, onClose }: { org: OrgRow | null; onClose: () => void }) {
  const setOrgModules = useMutation(api.hub.setOrgModules);
  const { busy, run } = useRun();
  const [draft, setDraft] = useState<ModuleKey[]>([]);
  const id = org?._id;
  useEffect(() => setDraft(org?.enabledModules ?? []), [id]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <Sheet
      open={!!org}
      onClose={onClose}
      title="Modules"
      footer={
        <Button
          title="Save"
          loading={busy}
          onPress={async () => {
            if (!org) return;
            const ok = await run(async () => {
              await setOrgModules({ orgId: org._id, modules: draft });
              return true;
            });
            if (ok) onClose();
          }}
        />
      }
    >
      {org && <Body muted>Choose what {org.name} can open.</Body>}
      <CheckList options={MODULE_ORDER.map((k) => ({ value: k, label: MODULES[k].name, hint: MODULES[k].tagline }))} value={draft} onChange={setDraft} />
    </Sheet>
  );
}

/** LayerSync sets how many people may open each module. Blank means no limit. */
export function SeatsSheet({ org, onClose }: { org: OrgRow | null; onClose: () => void }) {
  const detail = useQuery(api.onboarding.getOrganization, org ? { orgId: org._id } : "skip");
  const setSeatLimits = useMutation(api.hub.setOrgSeatLimits);
  const { busy, run } = useRun();
  const [draft, setDraft] = useState<Partial<Record<ModuleKey, string>>>({});
  const seeded = detail?._id;
  useEffect(() => {
    const limits = (detail?.seatLimits ?? {}) as SeatLimits;
    setDraft(Object.fromEntries(MODULE_ORDER.map((k) => [k, limits[k]?.toString() ?? ""])));
  }, [seeded]); // eslint-disable-line react-hooks/exhaustive-deps

  const modules = MODULE_ORDER.filter((k) => detail?.enabledModules.includes(k));
  const invalid = modules.some((k) => (draft[k] ?? "").trim() !== "" && !/^\d+$/.test((draft[k] ?? "").trim()));

  return (
    <Sheet
      open={!!org}
      onClose={onClose}
      title="Seats"
      footer={
        <Button
          title="Save seats"
          loading={busy}
          disabled={!detail || invalid || modules.length === 0}
          onPress={async () => {
            if (!org) return;
            const limits: SeatLimits = {};
            for (const k of modules) {
              const raw = (draft[k] ?? "").trim();
              if (raw !== "") limits[k] = Number(raw);
            }
            const ok = await run(async () => {
              await setSeatLimits({ orgId: org._id, seatLimits: limits });
              return true;
            }, { success: "Seats updated." });
            if (ok) onClose();
          }}
        />
      }
    >
      {org && <Body muted>How many people at {org.name} may open each module. Leave blank for no limit. Lowering a number never takes anyone off a module.</Body>}
      {!detail ? (
        <Loading />
      ) : modules.length === 0 ? (
        <Body muted>Switch on a module first.</Body>
      ) : (
        modules.map((k) => {
          const used = detail.seatUsage[k];
          const raw = (draft[k] ?? "").trim();
          const over = raw !== "" && /^\d+$/.test(raw) && used > Number(raw);
          return (
            <Field
              key={k}
              label={MODULES[k].name}
              value={draft[k] ?? ""}
              onChangeText={(t) => setDraft((d) => ({ ...d, [k]: t }))}
              placeholder="No limit"
              keyboardType="number-pad"
              hint={`${used} in use${over ? " · over the limit" : ""}`}
            />
          );
        })
      )}
      {invalid ? <Text style={{ fontSize: font.sm, color: colors.danger }}>Use whole numbers only.</Text> : null}
    </Sheet>
  );
}

/** Purge is destructive and has no undo: the button stays off until the slug is typed exactly. */
export function PurgeSheet({ org, onClose }: { org: OrgRow | null; onClose: () => void }) {
  const purge = useMutation(api.platform.purgeOrganization);
  const { busy, run } = useRun();
  const [typed, setTyped] = useState("");
  const id = org?._id;
  useEffect(() => setTyped(""), [id]);

  return (
    <Sheet
      open={!!org}
      onClose={() => !busy && onClose()}
      title={org ? `Delete ${org.name}?` : "Delete organisation"}
      footer={
        <Button
          title="Delete organisation"
          variant="danger"
          loading={busy}
          disabled={!org || typed.trim() !== org.slug}
          onPress={async () => {
            if (!org) return;
            const ok = await run(
              async () => {
                await purge({ orgId: org._id, confirmSlug: typed.trim() });
                return true;
              },
              { success: `Deletion started. "${org.name}" and all of its data are being removed in the background.` }
            );
            if (ok) onClose();
          }}
        />
      }
    >
      {org && (
        <>
          <Body muted>
            This permanently removes the organisation, every user login in it, and all of its leads, contacts, properties, documents, activities and settings. There is no undo.
          </Body>
          <Body>
            This will delete {formatCount(org.counts.users, org.countCap)} users, {formatCount(org.counts.leads, org.countCap)} leads, {formatCount(org.counts.contacts, org.countCap)} contacts and{" "}
            {formatCount(org.counts.properties, org.countCap)} properties. Nothing is exported first.
          </Body>
          <Text style={{ fontSize: font.sm, color: colors.muted }}>
            Type <Text style={{ fontWeight: "700", color: colors.text }}>{org.slug}</Text> to confirm
          </Text>
          <Field label="Organisation slug" value={typed} onChangeText={setTyped} placeholder={org.slug} autoCapitalize="none" autoCorrect={false} />
        </>
      )}
    </Sheet>
  );
}
