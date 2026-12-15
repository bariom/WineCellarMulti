/** Affinity 0–1 as hearts out of 6, to the half heart. */
export function heartsFromScore(score: number) {
  return Math.min(6, Math.max(1, Math.round(score * 12) / 2));
}

/** What a star-based affinity rests on, in the user's words; "" for a taste-profile score. */
export function tasteBasisNote(match: { basis?: string; similar_wines?: number; related_wines?: number } | null | undefined, italian: boolean) {
  const alike = match?.similar_wines ?? 0;
  const related = match?.related_wines ?? 0;
  switch (match?.basis) {
    case "same_wine":
      return related > 1
        ? (italian ? `Conta molto come hai trovato altre ${related} annate di questo vino.` : `How you found ${related} other vintages of this wine counts a lot.`)
        : (italian ? "Conta molto come hai trovato un'altra annata di questo vino." : "How you found another vintage of this wine counts a lot.");
    case "same_producer":
      return related > 1
        ? (italian ? `Conta come hai trovato altri ${related} vini di questo produttore.` : `How you found ${related} other wines from this producer counts.`)
        : (italian ? "Conta come hai trovato un altro vino di questo produttore." : "How you found another wine from this producer counts.");
    case "similar_wines":
      return alike > 0
        ? (italian ? `Stima dai tuoi voti a ${alike} ${alike === 1 ? "vino simile" : "vini simili"}.` : `Estimated from your ratings of ${alike} similar ${alike === 1 ? "wine" : "wines"}.`)
        : (italian ? "Stima dai tuoi voti ai vini più vicini a questo." : "Estimated from your ratings of the wines closest to this one.");
    case "own_rating":
      return italian ? "Conta soprattutto il voto che gli hai già dato." : "Your own rating of this wine counts the most.";
    case "stated_taste":
      return italian ? "Nessun vino che hai votato gli somiglia: stima da ciò che hai dichiarato di cercare." : "No wine you rated is like it: estimated from what you said you look for.";
    case "usual_rating":
      return italian ? "Nessun vino che hai votato gli somiglia: stima prudente, vicina al tuo voto abituale." : "No wine you rated is like it: a cautious estimate, close to your usual rating.";
    default:
      return "";
  }
}

/** "filled", "half" or "" for the heart at index. */
export function heartClass(hearts: number, index: number) {
  return index < Math.floor(hearts) ? "filled" : index < hearts ? "half" : "";
}
