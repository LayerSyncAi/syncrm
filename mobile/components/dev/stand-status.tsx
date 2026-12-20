/**
 * Stand status colours and the sold, reserved, available bar.
 *
 * Besides our own available, reserved and sold, a stand can be sold or held
 * by another agency or withheld by the developer (SyncDev 2.1). Those are
 * "not ours": grey, with no actions. statusStyle() never returns undefined,
 * so a status the app does not know yet still draws instead of crashing.
 */
import { View } from "react-native";
import { colors, radius } from "../../lib/theme";

export type StandStatus = "available" | "reserved" | "sold" | "sold_other" | "held_other" | "withheld";

type Style = { label: string; fg: string; bg: string; border: string };
const OTHER: Omit<Style, "label"> = { fg: colors.muted, bg: colors.surface, border: colors.borderStrong };

export const STATUS: Record<StandStatus, Style> = {
  available: { label: "Available", fg: colors.success, bg: colors.successBg, border: colors.success },
  reserved: { label: "Reserved", fg: colors.warning, bg: colors.warningBg, border: colors.warning },
  sold: { label: "Sold", fg: "#ffffff", bg: colors.brand, border: colors.brand },
  sold_other: { label: "Sold elsewhere", ...OTHER },
  held_other: { label: "Held elsewhere", ...OTHER },
  withheld: { label: "Withheld", ...OTHER },
};

/** The look for any status, including ones this build does not know. */
export function statusStyle(status: string): Style {
  return STATUS[status as StandStatus] ?? { label: "Not available", ...OTHER };
}

/** Sold or held by another agency, or withheld by the developer. */
export function isNotOurs(status: string): boolean {
  return status !== "available" && status !== "reserved" && status !== "sold";
}

/** One horizontal bar: sold, then reserved, then available, then not ours. */
export function StockBar({ sold, reserved, available, other = 0 }: { sold: number; reserved: number; available: number; other?: number }) {
  const total = sold + reserved + available + other;
  if (!total) return <View style={{ height: 10, borderRadius: radius.pill, backgroundColor: colors.border }} />;
  const parts: Array<[number, string]> = [
    [sold, STATUS.sold.bg],
    [reserved, STATUS.reserved.fg],
    [available, STATUS.available.fg],
    [other, colors.borderStrong],
  ];
  return (
    <View style={{ flexDirection: "row", height: 10, borderRadius: radius.pill, overflow: "hidden", backgroundColor: colors.border }}>
      {parts.map(([n, c], i) => (n > 0 ? <View key={i} style={{ flex: n, backgroundColor: c }} /> : null))}
    </View>
  );
}
