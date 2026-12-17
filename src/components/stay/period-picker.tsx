"use client";

import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { PERIOD_PRESETS, presetPeriod, type Period, type PeriodPreset } from "@/lib/stay/period";

/**
 * Period choice for statements: a preset list plus From and To dates when
 * "Choose dates" is picked. Shared by the tenant page and the property Money tab.
 */
export function PeriodPicker({
  value,
  onChange,
  today,
  presets = PERIOD_PRESETS.map((p) => p.value),
  labels = {},
}: {
  value: Period;
  onChange: (p: Period) => void;
  today: string;
  presets?: PeriodPreset[];
  /** Other words for a preset, such as "Since the start" in place of "Whole lease". */
  labels?: Partial<Record<PeriodPreset, string>>;
}) {
  const options = PERIOD_PRESETS.filter((p) => presets.includes(p.value)).map((p) => ({ ...p, label: labels[p.value] ?? p.label }));
  const pick = (preset: PeriodPreset) =>
    onChange(presetPeriod(preset, today, preset === "custom" ? { from: value.from, to: value.to } : undefined));
  const setDate = (key: "from" | "to", date: string) => {
    if (!date) return;
    onChange(presetPeriod("custom", today, { from: value.from, to: value.to, [key]: date }));
  };

  return (
    <div className="flex flex-wrap items-end gap-3">
      <div className="space-y-2">
        <Label htmlFor="period-preset">Period</Label>
        <Select id="period-preset" value={value.preset} onChange={(e) => pick(e.target.value as PeriodPreset)} className="w-44">
          {options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </Select>
      </div>
      {value.preset === "custom" && (
        <>
          <div className="space-y-2">
            <Label htmlFor="period-from">From</Label>
            <Input id="period-from" type="date" value={value.from} max={value.to || undefined} onChange={(e) => setDate("from", e.target.value)} />
          </div>
          <div className="space-y-2">
            <Label htmlFor="period-to">To</Label>
            <Input id="period-to" type="date" value={value.to} min={value.from || undefined} onChange={(e) => setDate("to", e.target.value)} />
          </div>
        </>
      )}
    </div>
  );
}
