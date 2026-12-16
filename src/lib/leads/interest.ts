/** What a lead wants, in words: renting, buying, or a stand in a SyncDev development (3.2). */
export function interestLabel(t: string | null | undefined, short = false): string {
  if (t === "stand") return short ? "Stand" : "Buying a stand";
  if (t === "rent") return short ? "Rent" : "Renting";
  return short ? "Buy" : "Buying";
}
