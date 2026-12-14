import type { Locale, WineImageRecognitionCandidate } from "../types";

/** The identity a quick look asks about, from a recognised label. */
export function quickLookIdentity(candidate: WineImageRecognitionCandidate, locale: Locale) {
  return {
    name: candidate.wine_name || candidate.cuvee || candidate.appellation,
    producer: candidate.producer || candidate.estate,
    vintage: candidate.vintage,
    type: candidate.wine_type,
    region: candidate.region,
    appellation: candidate.appellation,
    country: candidate.country,
    locale,
  };
}
