import type { Locale } from "../types";
import { AppIcon } from "./AppIcon";
import "./HomeQuickLook.css";

/** "Will I like it?": scan a label seen on a shelf, beside the home page's search and assistant. */
export function HomeQuickLook({ locale, onOpen }: { locale: Locale; onOpen: () => void }) {
  const it = locale === "it";
  return (
    <button type="button" className="home-quick-look" onClick={onOpen}>
      <span className="home-quick-look-icon"><AppIcon name="camera" /></span>
      <strong>{it ? "Mi piacerà?" : "Will I like it?"}</strong>
      <span className="home-quick-look-hint">{it ? "Inquadra un'etichetta: affinità, uvaggio e com'è il vino" : "Frame a label: affinity, grapes and what the wine is like"}</span>
      <span className="home-quick-look-arrow" aria-hidden="true">→</span>
    </button>
  );
}

export default HomeQuickLook;
