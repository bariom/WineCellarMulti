import { useState } from "react";
import { highFetchPriority } from "../utils/fetchPriority";

export const HOME_BACKDROP_SESSION_KEY = "vinaris.home-backdrop.v1";
export const HOME_BACKDROPS = [
  { id: "vineyard", src: "/images/home-vineyard-v1.jpg" },
  { id: "barrels", src: "/images/home-barrels-v1.jpg" },
  { id: "tasting", src: "/images/home-tasting-v1.jpg" },
  { id: "lakeside", src: "/images/home-lakeside-v1.jpg" },
  { id: "harvest", src: "/images/home-harvest-v1.jpg" },
  { id: "bottle-cellar", src: "/images/home-bottle-cellar-v1.jpg" },
  { id: "sparkling-cellar", src: "/images/home-sparkling-cellar-v1.jpg" },
  { id: "autumn-vineyard", src: "/images/home-autumn-vineyard-v1.jpg" },
  { id: "evening-tasting", src: "/images/home-evening-tasting-v1.jpg" },
  { id: "wine-press", src: "/images/home-wine-press-v1.jpg" },
  { id: "langhe", src: "/images/home-langhe-v1.jpg" },
  { id: "douro", src: "/images/home-douro-v1.jpg" },
  { id: "lavaux", src: "/images/home-lavaux-v1.jpg" },
  { id: "etna", src: "/images/home-etna-v1.jpg" },
  { id: "winter-vineyard", src: "/images/home-winter-vineyard-v1.jpg" },
  { id: "amphorae", src: "/images/home-amphorae-v1.jpg" },
] as const;
// Vertical focus of scenes whose landmark sits low, for the shallow masthead of inner pages
// (CellarRefined.css defaults to center 42%).
const COMPACT_POSITION: Partial<Record<(typeof HOME_BACKDROPS)[number]["id"], string>> = {
  langhe: "center 52%",
  lavaux: "center 50%",
  etna: "center 56%",
  "winter-vineyard": "center 58%",
  amphorae: "center 48%",
};
const fallback = "/images/premium-cellar-empty.jpg";
let memoryChoice: (typeof HOME_BACKDROPS)[number] | undefined;

function sessionBackdrop() {
  // React remounts and in-app navigation must not trigger another draw.
  if (memoryChoice) return memoryChoice;
  let previous: (typeof HOME_BACKDROPS)[number] | undefined;
  try {
    const stored = window.sessionStorage.getItem(HOME_BACKDROP_SESSION_KEY);
    previous = HOME_BACKDROPS.find(image => image.id === stored);
  } catch { /* Storage may be disabled; keep the selection in memory. */ }
  const navigation = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
  if (previous && navigation?.type !== "reload") {
    memoryChoice = previous;
    return memoryChoice;
  }
  // Both ordinary and cache-bypassing reloads pick a different scene.
  const candidates = HOME_BACKDROPS.filter(image => image.id !== previous?.id);
  memoryChoice = candidates[Math.floor(Math.random() * candidates.length)];
  try { window.sessionStorage.setItem(HOME_BACKDROP_SESSION_KEY, memoryChoice.id); } catch { /* No persistence available. */ }
  return memoryChoice;
}

/** The scene drawn for this session, so inner page mastheads match Home. */
export function sessionBackdropSrc() {
  return sessionBackdrop().src;
}

/** Where the inner-page masthead centres this session's scene, when not the default. */
export function sessionBackdropPosition() {
  return COMPACT_POSITION[sessionBackdrop().id];
}

export function resetHomeBackdropSession() {
  memoryChoice = undefined;
  try { window.sessionStorage.removeItem(HOME_BACKDROP_SESSION_KEY); } catch { /* Storage may be disabled. */ }
}

/** Decorative photography stays stable in-app; a full reload draws another scene. */
export function CellarHomeBackdrop() {
  const [selection] = useState(sessionBackdrop);
  const [src, setSrc] = useState<string>(selection.src);
  const [failed, setFailed] = useState(false);
  return <div className="cellar-home-backdrop" aria-hidden="true" data-scene={selection.id}>
    {!failed && <img src={src} alt="" decoding="async" {...highFetchPriority} onError={() => {
      if (src !== fallback) setSrc(fallback);
      else setFailed(true);
    }} />}
  </div>;
}
