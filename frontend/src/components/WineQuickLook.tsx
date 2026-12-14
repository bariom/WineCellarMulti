import { useEffect, useState } from "react";
import type { Locale, WineImageRecognitionCandidate, WineQuickLook } from "../types";
import { quickLookIdentity } from "../domain/quickLook";
import { api } from "../services/api";
import { AppIcon } from "./AppIcon";
import "./WineQuickLook.css";

/** Grapes and a short description of a scanned wine: free when known, AI notes on request. */
export function WineQuickLookDetails({ candidate, catalogGrapes, locale, onExplain }: {
  candidate: WineImageRecognitionCandidate;
  catalogGrapes: string;
  locale: Locale;
  /** Absent when this user cannot spend AI credit. */
  onExplain?: () => Promise<WineQuickLook | null>;
}) {
  const it = locale === "it";
  const [known, setKnown] = useState<WineQuickLook | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [expanded, setExpanded] = useState(false);
  const identity = JSON.stringify(quickLookIdentity(candidate, locale));

  useEffect(() => {
    let active = true;
    setKnown(null);
    setExpanded(false);
    api<WineQuickLook>("/api/v1/wines/catalog/quick-look", { method: "POST", body: identity })
      .then((result) => { if (active) setKnown(result); })
      .catch(() => undefined);
    return () => { active = false; };
  }, [identity]);

  async function explain() {
    if (!onExplain) return;
    setBusy(true);
    setError("");
    try {
      const result = await onExplain();
      if (result) setKnown(result);
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : (it ? "Note non disponibili." : "Notes unavailable."));
    } finally {
      setBusy(false);
    }
  }

  const grapes = catalogGrapes ? "" : known?.grapes_text || "";
  const notes = known?.notes || "";
  return <>
    {grapes ? <section className="wishlist-live-facts" aria-label={it ? "Uvaggio" : "Grapes"}>
      <h3>{it ? "Dai dati condivisi" : "From shared data"}</h3>
      <dl><div><dt>{it ? "Uve" : "Grapes"}</dt><dd>{grapes}</dd></div></dl>
    </section> : null}
    {notes ? <section className="wine-quick-look-notes">
      <h3>{it ? "Com'è questo vino" : "What this wine is like"}</h3>
      <p className={expanded ? "" : "is-clamped"}>{notes}</p>
      {notes.length > 180 ? <button type="button" className="wine-quick-look-more" aria-expanded={expanded} onClick={() => setExpanded((value) => !value)}>{expanded ? (it ? "Mostra meno" : "Show less") : (it ? "Leggi tutto" : "Read more")}</button> : null}
      {known?.generated ? <small className="wine-quick-look-saved">{it ? "Salvato nel catalogo Vinaris" : "Saved to the Vinaris catalog"} · ${known.estimated_cost_usd.toFixed(4)}</small> : null}
    </section> : known && onExplain ? <div className="wine-quick-look-explain">
      <button type="button" disabled={busy} onClick={() => void explain()}>
        <AppIcon name="glass-sparkle" variant="ai" />{busy ? (it ? "Il sommelier AI scrive…" : "The AI sommelier is writing…") : (it ? "Spiegami questo vino" : "Explain this wine")}
      </button>
      <small>{it ? "Note AI su richiesta · resteranno nel catalogo Vinaris" : "AI notes on request · kept in the Vinaris catalog"}</small>
      {error ? <small role="alert" className="wine-quick-look-error">{error}</small> : null}
    </div> : null}
  </>;
}

export default WineQuickLookDetails;
