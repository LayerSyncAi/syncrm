import { leadToasts } from "@/lib/toast";

/** What `api.leads.moveStage` returns: a stand to sell when a Stand deal was just won (Sync Dev 3.3). */
export type StandSale = { developmentId: string; standId: string; leadId: string } | null | undefined;

/** The SyncDev page whose Sell form opens on the stand, prefilled with the lead. */
export function standSaleHref(s: NonNullable<StandSale>): string {
  return `/app/dev/developments/${s.developmentId}?sell=${s.standId}&lead=${s.leadId}`;
}

/**
 * After a stage move: when the result names a stand to sell, open SyncDev's
 * Sell form on it and say so. Returns true when it navigated.
 */
export function openStandSale(result: { standSale?: StandSale } | null | undefined, push: (href: string) => void): boolean {
  const s = result?.standSale;
  if (!s) return false;
  leadToasts.standSellOpened();
  push(standSaleHref(s));
  return true;
}
