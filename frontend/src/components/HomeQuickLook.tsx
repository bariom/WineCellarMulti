import type { Locale } from "../types";
import { AppIcon } from "./AppIcon";
import "./HomeQuickLook.css";

/** "Will I like it?": scan a label seen on a shelf, from the home page. */
export function HomeQuickLook({ locale, onOpen }: { locale: Locale; onOpen: () => void }) {
  const it = locale === "it";
  return (
    <button type="button" className="home-quick-look" onClick={onOpen}>
      <span className="home-quick-look-icon"><AppIcon name="camera" /></span>
      <span className="home-quick-look-text">
        <strong>{it ? "Mi piacerà?" : "Will I like it?"}</strong>
        <span>{it ? "Inquadra un'etichetta: affinità con i tuoi gusti, uvaggio e com'è il vino." : "Frame a label: how it fits your taste, its grapes and what the wine is like."}</span>
      </span>
    </button>
  );
}

export default HomeQuickLook;
