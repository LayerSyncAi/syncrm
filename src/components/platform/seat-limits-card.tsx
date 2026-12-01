"use client";

import { useState } from "react";
import { useMutation } from "convex/react";
import { Loader2, Save } from "lucide-react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import type { SeatLimits } from "../../../convex/lib/moduleSeats";
import { MODULES, MODULE_ORDER, type ModuleKey } from "@/config/modules";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { animatedToast } from "@/components/ui/animated-toaster";
import { getErrorMessage } from "@/lib/errors";
import { cn } from "@/lib/utils";

/**
 * LayerSync sets how many people may open each module. Blank means no limit.
 * The agency's admin sees the same numbers on their Users screen.
 */
export function SeatLimitsCard({
  orgId,
  enabledModules,
  seatLimits,
  seatUsage,
}: {
  orgId: Id<"organizations">;
  enabledModules: ModuleKey[];
  seatLimits: SeatLimits;
  seatUsage: Record<ModuleKey, number>;
}) {
  const setSeatLimits = useMutation(api.hub.setOrgSeatLimits);
  const [draft, setDraft] = useState<Record<ModuleKey, string>>(
    () => Object.fromEntries(MODULE_ORDER.map((k) => [k, seatLimits[k]?.toString() ?? ""])) as Record<ModuleKey, string>
  );
  const [saving, setSaving] = useState(false);
  const modules = MODULE_ORDER.filter((k) => enabledModules.includes(k));
  const invalid = modules.some((k) => draft[k].trim() !== "" && !/^\d+$/.test(draft[k].trim()));

  const save = async () => {
    setSaving(true);
    try {
      const limits: SeatLimits = {};
      for (const k of modules) {
        const raw = draft[k].trim();
        if (raw !== "") limits[k] = Number(raw);
      }
      await setSeatLimits({ orgId, seatLimits: limits });
      animatedToast.success("Seats updated", { description: "The agency's admins see the new numbers straight away." });
    } catch (err) {
      animatedToast.error("Could not save", { description: getErrorMessage(err) });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <h2 className="text-base font-semibold">Seats</h2>
        <p className="text-sm text-text-muted">
          How many people may open each module. Leave blank for no limit. Lowering a number never takes anyone off a
          module; the agency just can&apos;t add more people until they are under it.
        </p>
      </CardHeader>
      <CardContent className="space-y-3">
        {modules.length === 0 ? (
          <p className="text-sm text-text-muted">Switch on a module first.</p>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2">
            {modules.map((k) => {
              const limit = draft[k].trim() === "" ? null : Number(draft[k]);
              const over = limit !== null && seatUsage[k] > limit;
              return (
                <label key={k} className="flex items-center justify-between gap-3 rounded-lg border border-border px-3 py-2">
                  <span className="min-w-0">
                    <span className="block text-sm font-medium">{MODULES[k].name}</span>
                    <span className={cn("block text-xs", over ? "text-danger" : "text-text-muted")}>
                      {seatUsage[k]} in use{over ? " · over the limit" : ""}
                    </span>
                  </span>
                  <Input
                    inputMode="numeric"
                    aria-label={`${MODULES[k].name} seats`}
                    placeholder="No limit"
                    className="w-28"
                    value={draft[k]}
                    onChange={(e) => setDraft((prev) => ({ ...prev, [k]: e.target.value }))}
                  />
                </label>
              );
            })}
          </div>
        )}
        {invalid && <p className="text-xs text-danger">Use whole numbers only.</p>}
        <Button size="sm" disabled={saving || invalid || modules.length === 0} onClick={save}>
          {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
          Save seats
        </Button>
      </CardContent>
    </Card>
  );
}
