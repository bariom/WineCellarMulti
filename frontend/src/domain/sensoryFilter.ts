import type { Locale } from "../types";

export const SENSORY_TRAITS = [
  ["body", "Corpo", "Body"],
  ["acidity", "Acidità", "Acidity"],
  ["tannin", "Tannino", "Tannin"],
  ["sweetness", "Dolcezza", "Sweetness"],
  ["aromatic_intensity", "Intensità aromatica", "Aromatic intensity"],
  ["fruit", "Frutto", "Fruit"],
  ["wood", "Legno", "Oak"],
  ["spice", "Spezie", "Spice"],
  ["minerality", "Mineralità", "Minerality"],
] as const;

export type SensoryTrait = typeof SENSORY_TRAITS[number][0];
export type SensoryLevel = "low" | "mid" | "high";
export type SensoryFilter = Partial<Record<SensoryTrait, SensoryLevel>>;
/** Sensory traits (0–1) of the household's wines, by wine id; wines without a profile are absent. */
export type WineSensoryDimensions = Record<string, Partial<Record<SensoryTrait, number>>>;

export const SENSORY_LEVELS: SensoryLevel[] = ["low", "mid", "high"];

/** Low up to 3.5, high from 6.5 on the 0–10 scale shown to the user. */
export function sensoryLevel(value: number): SensoryLevel {
  if (value <= 0.35) return "low";
  return value >= 0.65 ? "high" : "mid";
}

export function matchesSensoryFilter(dimensions: Partial<Record<SensoryTrait, number>> | undefined, filter: SensoryFilter) {
  return (Object.entries(filter) as Array<[SensoryTrait, SensoryLevel]>).every(([trait, level]) => {
    const value = dimensions?.[trait];
    return value !== undefined && sensoryLevel(value) === level;
  });
}

export function sensoryTraitLabel(trait: string, locale: Locale) {
  const entry = SENSORY_TRAITS.find(([key]) => key === trait);
  return entry ? entry[locale === "it" ? 1 : 2] : trait;
}

export function sensoryLevelLabel(level: SensoryLevel, locale: Locale) {
  const labels = locale === "it" ? { low: "Basso", mid: "Medio", high: "Alto" } : { low: "Low", mid: "Medium", high: "High" };
  return labels[level];
}

/** A trait value on the 0–10 scale, as "8,2" in Italian. */
export function sensoryScore(value: number, locale: Locale) {
  return (value * 10).toLocaleString(locale === "it" ? "it-IT" : "en-GB", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
}
