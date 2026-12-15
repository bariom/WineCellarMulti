/** Affinity 0–1 as hearts out of 6, to the half heart. */
export function heartsFromScore(score: number) {
  return Math.min(6, Math.max(1, Math.round(score * 12) / 2));
}

/** "filled", "half" or "" for the heart at index. */
export function heartClass(hearts: number, index: number) {
  return index < Math.floor(hearts) ? "filled" : index < hearts ? "half" : "";
}
