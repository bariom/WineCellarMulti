import type { Wine } from "../types";
import "./ProducerVintage.css";

/** The line under a wine name on the Home: producer, then the vintage in the outlined pill of the cellar rows. */
export function ProducerVintage({ wine }: { wine: Pick<Wine, "producer" | "vintage"> }) {
  return <>{wine.producer}{wine.producer && wine.vintage ? " " : null}{wine.vintage ? <span className="vintage-pill">{wine.vintage}</span> : null}</>;
}
