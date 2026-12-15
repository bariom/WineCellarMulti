import { ChangeEvent, ReactNode, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Locale, TasteMatch, WineImageRecognitionCandidate, WineImageRecognitionResult } from "../types";
import { AppIcon } from "./AppIcon";
import { photoPreview } from "../utils/photoPreview";
import "./WishlistLiveTasteScanner.css";
import { localizeRegion, localizeCountry } from "../domain/places";
import { heartClass, heartsFromScore, tasteBasisNote } from "../domain/tasteHearts";

export type WishlistLiveTasteScan = {
  recognition: WineImageRecognitionResult;
  match: TasteMatch | null;
  matchFailed?: boolean;
};

function affinityExplanation(scan: WishlistLiveTasteScan, italian: boolean) {
  if (scan.matchFailed) return italian
    ? "Il vino è riconosciuto, ma Vinaris non è riuscito a calcolare quanto ti piacerà: il servizio non ha risposto. Tocca “Riprova” tra poco, oppure aggiungi il vino alla wishlist e l’affinità verrà calcolata lì."
    : "The wine is identified, but Vinaris could not work out how much you will like it: the service did not answer. Tap “Try again” shortly, or add the wine to your wishlist and the affinity will be worked out there.";
  switch (scan.match?.unavailable_reason) {
    case "missing_user_profile": return italian
      ? "Vinaris non conosce ancora il tuo gusto. Rispondi alle sei domande di “Cosa cerchi in un vino” per un primo confronto subito; le degustazioni valutate lo renderanno più preciso."
      : "Vinaris does not know your taste yet. Answer the six questions in “What you look for in a wine” for a first comparison right away; rated tastings will make it more precise.";
    case "missing_wine_profile": return italian
      ? "Vinaris ha cercato questo vino, ma non ha trovato informazioni affidabili per stimarne il profilo sensoriale. Riprova più tardi o con una foto più nitida dell’etichetta."
      : "Vinaris looked this wine up but found no reliable information to estimate its sensory profile. Try again later or with a sharper photo of the label.";
    case "missing_both_profiles": return italian
      ? "Vinaris non conosce ancora il tuo gusto. Rispondi alle sei domande di “Cosa cerchi in un vino”: al prossimo scatto Vinaris costruirà anche il profilo del vino."
      : "Vinaris does not know your taste yet. Answer the six questions in “What you look for in a wine”: on the next scan Vinaris will also build the wine’s profile.";
    case "insufficient_comparison": return italian
      ? "I profili sono presenti, ma hanno troppo poche caratteristiche confrontabili o dati ancora poco affidabili. Rispondi a “Cosa cerchi in un vino” o registra altre degustazioni."
      : "The profiles have too few comparable traits or insufficient confidence. Answer “What you look for in a wine” or record more tastings.";
    default: return italian
      ? "Non abbiamo abbastanza informazioni per spiegare il mancato confronto. Puoi conservare i dati riconosciuti e verificare i profili dalla wishlist."
      : "There is not enough information to explain the unavailable comparison. Keep the identified data and check the profiles from your wishlist.";
  }
}

// Reasons a stated taste ("What you look for in a wine") can resolve.
const TASTE_GAP_REASONS = ["missing_user_profile", "missing_both_profiles", "insufficient_comparison"];

type ScannerPhase = "framing" | "analysing" | "result" | "error";

async function resetCameraZoom(stream: MediaStream) {
  const track = stream.getVideoTracks()[0];
  const capabilities = (track as unknown as { getCapabilities?: () => { zoom?: { min: number; max: number } } } | undefined)
    ?.getCapabilities?.();
  const zoom = capabilities?.zoom;
  if (!track || !zoom) return;
  const normalZoom = Math.min(zoom.max, Math.max(zoom.min, 1));

  try {
    await track.applyConstraints({ advanced: [{ zoom: normalZoom }] } as unknown as MediaTrackConstraints);
  } catch {
    // Some cameras expose zoom capabilities but do not allow changing them.
  }
}

// The longest side of what the stage shows: sharp on a phone, light to decode.
const PREVIEW_SIDE = 1600;

function frameBlob(video: HTMLVideoElement): Promise<{ blob: Blob; previewUrl: string }> {
  const canvas = document.createElement("canvas");
  const maxWidth = PREVIEW_SIDE;
  const scale = Math.min(1, maxWidth / video.videoWidth);
  canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
  canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
  canvas.getContext("2d")?.drawImage(video, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve, reject) => canvas.toBlob((blob) => {
    if (!blob) {
      reject(new Error("Unable to capture camera frame"));
      return;
    }
    resolve({ blob, previewUrl: URL.createObjectURL(blob) });
  }, "image/jpeg", 0.9));
}

function candidateName(candidate: WineImageRecognitionCandidate) {
  return candidate.wine_name || candidate.cuvee || candidate.appellation;
}

function wineTypeLabel(wineType: string, locale: Locale) {
  if (locale !== "it") return wineType;
  return ({ Red: "Rosso", White: "Bianco", Rose: "Rosé", Sparkling: "Spumante", Sweet: "Dolce", Fortified: "Fortificato", Other: "Altro" } as Record<string, string>)[wineType] || wineType;
}

function traitLabel(trait: string, locale: Locale) {
  if (locale !== "it") return trait;
  return ({
    body: "corpo",
    acidity: "acidità",
    tannin: "tannini",
    sweetness: "dolcezza",
    "aromatic intensity": "intensità aromatica",
    fruit: "frutto",
    wood: "legno",
    spice: "spezie",
    minerality: "mineralità",
  } as Record<string, string>)[trait] || trait;
}

export function WishlistLiveTasteScanner({
  disabled,
  locale,
  onAnalyse,
  onConfirm,
  title,
  startToken,
  renderDetails,
  renderActions,
  onOpenTasteProfile,
  onClose,
}: {
  disabled: boolean;
  locale: Locale;
  onAnalyse: (image: Blob) => Promise<WishlistLiveTasteScan>;
  onConfirm?: (candidate: WineImageRecognitionCandidate, recognitionId: string) => void;
  /** Replaces the header's tagline. */
  title?: string;
  /** When set, the scanner has no button of its own and opens each time the token changes. */
  startToken?: number;
  /** More about the identified wine, below the affinity. */
  renderDetails?: (recognized: WineImageRecognitionResult, catalogGrapes: string) => ReactNode;
  /** Replaces "Continue with this wine". */
  renderActions?: (recognized: WineImageRecognitionResult, close: () => void) => ReactNode;
  /** Offered when the affinity is missing because Vinaris does not know the user's taste. */
  onOpenTasteProfile?: () => void;
  /** With startToken: forget the token, or a later remount (e.g. the next login) would reopen the camera. */
  onClose?: () => void;
}) {
  const italian = locale === "it";
  const [open, setOpen] = useState(false);
  const [cameraReady, setCameraReady] = useState(false);
  const [phase, setPhase] = useState<ScannerPhase>("framing");
  const [guide, setGuide] = useState(italian ? "Inquadra una sola etichetta" : "Frame a single label");
  const [scan, setScan] = useState<WishlistLiveTasteScan | null>(null);
  const [previewUrl, setPreviewUrl] = useState("");
  const streamRef = useRef<MediaStream | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const previousFrameRef = useRef<Uint8ClampedArray | null>(null);
  const stableFramesRef = useRef(0);
  const analysisStartedRef = useRef(false);

  function stopCamera() {
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    setCameraReady(false);
  }

  function clearPreview() {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setPreviewUrl("");
  }

  function close() {
    stopCamera();
    clearPreview();
    setScan(null);
    setOpen(false);
    onClose?.();
  }

  async function startCamera() {
    stopCamera();
    clearPreview();
    setScan(null);
    setPhase("framing");
    setGuide(italian ? "Inquadra una sola etichetta" : "Frame a single label");
    previousFrameRef.current = null;
    stableFramesRef.current = 0;
    analysisStartedRef.current = false;
    setOpen(true);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: "environment" }, width: { ideal: 1440 }, height: { ideal: 1920 } },
        audio: false,
      });
      // A photo chosen while the camera permission was pending wins over the camera.
      if (analysisStartedRef.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      streamRef.current = stream;
      await resetCameraZoom(stream);
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }
      setCameraReady(true);
    } catch {
      if (analysisStartedRef.current) return;
      setPhase("error");
      setGuide(italian ? "Fotocamera non disponibile. Puoi scegliere una foto." : "Camera unavailable. You can choose a photo.");
    }
  }

  async function analyse(blob: Blob, nextPreviewUrl: string) {
    if (analysisStartedRef.current) return;
    analysisStartedRef.current = true;
    setPreviewUrl(nextPreviewUrl);
    setPhase("analysing");
    setGuide(italian ? "Riconosco il vino e confronto il tuo gusto…" : "Identifying the wine and comparing your taste…");
    stopCamera();
    try {
      const result = await onAnalyse(blob);
      setScan(result);
      setPhase("result");
    } catch {
      setPhase("error");
      setGuide(italian ? "Non sono riuscito a leggere l’etichetta." : "I could not read the label.");
    }
  }

  async function capture() {
    const video = videoRef.current;
    if (!video?.videoWidth || !video.videoHeight || analysisStartedRef.current) return;
    const captured = await frameBlob(video);
    await analyse(captured.blob, captured.previewUrl);
  }

  async function selectFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    clearPreview();
    analysisStartedRef.current = false;
    // The original goes to the AI; the stage shows a light copy (see photoPreview).
    await analyse(file, await photoPreview(file, PREVIEW_SIDE));
  }

  useEffect(() => () => {
    streamRef.current?.getTracks().forEach((track) => track.stop());
  }, []);

  useEffect(() => {
    if (startToken) void startCamera();
    // Only a new token opens the scanner.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [startToken]);

  useEffect(() => {
    const video = videoRef.current;
    const stream = streamRef.current;
    if (!open || !video || !stream || previewUrl) return;
    if (video.srcObject !== stream) video.srcObject = stream;
    void video.play().then(() => setCameraReady(true)).catch(() => {
      setPhase("error");
      setGuide(italian ? "Il browser ha bloccato la fotocamera." : "The browser blocked the camera.");
    });
  }, [italian, open, previewUrl]);

  useEffect(() => {
    if (!open || !cameraReady || phase !== "framing") return;
    const timer = window.setInterval(() => {
      const video = videoRef.current;
      if (!video?.videoWidth || !video.videoHeight || analysisStartedRef.current) return;
      const canvas = document.createElement("canvas");
      canvas.width = 80;
      canvas.height = 112;
      const context = canvas.getContext("2d", { willReadFrequently: true });
      if (!context) return;
      context.drawImage(video, video.videoWidth * 0.18, video.videoHeight * 0.2, video.videoWidth * 0.64, video.videoHeight * 0.6, 0, 0, 80, 112);
      const pixels = context.getImageData(0, 0, 80, 112).data;
      const luminance = new Uint8ClampedArray(80 * 112);
      let total = 0;
      let variation = 0;
      for (let pixel = 0, sample = 0; pixel < pixels.length; pixel += 4, sample += 1) {
        const value = Math.round(pixels[pixel] * 0.299 + pixels[pixel + 1] * 0.587 + pixels[pixel + 2] * 0.114);
        luminance[sample] = value;
        total += value;
        if (sample > 0) variation += Math.abs(value - luminance[sample - 1]);
      }
      const brightness = total / luminance.length;
      const detail = variation / luminance.length;
      const previous = previousFrameRef.current;
      let movement = Number.POSITIVE_INFINITY;
      if (previous?.length === luminance.length) {
        let difference = 0;
        for (let index = 0; index < luminance.length; index += 1) difference += Math.abs(luminance[index] - previous[index]);
        movement = difference / luminance.length;
      }
      previousFrameRef.current = luminance;
      const readable = brightness >= 42 && brightness <= 222 && detail >= 10;
      const stable = readable && movement < 7;
      stableFramesRef.current = stable ? stableFramesRef.current + 1 : 0;
      setGuide(!readable
        ? (italian ? "Più luce e avvicina l’etichetta" : "Add light and move closer")
        : stableFramesRef.current >= 2
          ? (italian ? "Etichetta stabile · acquisizione" : "Label steady · capturing")
          : (italian ? "Una sola etichetta · tieni fermo" : "One label only · hold still"));
      if (stableFramesRef.current >= 3) void capture();
    }, 450);
    return () => window.clearInterval(timer);
  }, [cameraReady, italian, open, phase]);

  const recognized = scan?.recognition;
  const catalog = recognized?.matches.find((item) =>
    item.name.trim().toLocaleLowerCase() === candidateName(recognized).trim().toLocaleLowerCase()
    && Boolean(item.producer.trim())
    && item.producer.trim().toLocaleLowerCase() === (recognized.producer || recognized.estate).trim().toLocaleLowerCase());
  const facts = recognized ? [
    [italian ? "Tipologia" : "Type", wineTypeLabel(recognized.wine_type, locale)],
    [italian ? "Origine" : "Origin", [localizeRegion(recognized.region, locale), localizeCountry(recognized.country, locale)].filter(Boolean).join(" · ")],
    [italian ? "Denominazione" : "Appellation", recognized.appellation],
  ].filter(([, value]) => value) : [];
  const canConfirm = Boolean(recognized && (recognized.status === "recognized" || recognized.status === "ambiguous") && candidateName(recognized));
  const profileCost = Number(scan?.match?.estimated_cost_usd || 0);
  const hearts = scan?.match?.score === null || scan?.match?.score === undefined
    ? 0
    : heartsFromScore(scan.match.score);

  return <>
    {startToken === undefined ? <button type="button" className="wishlist-live-scan-launch" disabled={disabled} onClick={() => void startCamera()}>
      <AppIcon name="camera" />
      <span>{italian ? "Scansiona etichetta" : "Scan label"}</span>
    </button> : null}
    {open ? createPortal(<div className="wishlist-live-scan-layer" role="dialog" aria-modal="true" aria-label={italian ? "Scansiona etichetta" : "Scan label"}>
      <section className="wishlist-live-scan-modal">
        <header><div><span>VINARIS VISION</span><strong>{title || (italian ? "Inquadra. Riconosci. Scopri." : "Frame. Identify. Discover.")}</strong></div><button type="button" onClick={close} aria-label={italian ? "Chiudi" : "Close"}>×</button></header>
        <div className={`wishlist-live-scan-stage${phase === "result" ? " has-result" : ""}`}>
          {previewUrl ? <img src={previewUrl} alt="" /> : <video ref={videoRef} autoPlay muted playsInline />}
          <div className={`wishlist-live-scan-reticle ${phase}`} aria-hidden="true"><i /><i /><i /><i /></div>
          {phase !== "result" ? <div className={`wishlist-live-scan-status ${phase}`} role="status"><span className="wishlist-live-scan-pulse" />{phase === "analysing" ? (italian ? "Sommelier AI al lavoro" : "AI sommelier working") : guide}</div> : null}
          {phase === "result" && recognized ? <article className="wishlist-live-result">
            <span>{recognized.status === "ambiguous" ? (italian ? "CONFERMA NECESSARIA" : "CONFIRMATION NEEDED") : (italian ? "VINO RICONOSCIUTO" : "WINE IDENTIFIED")}</span>
            <h2>{candidateName(recognized) || (italian ? "Etichetta non identificata" : "Label not identified")}</h2>
            <p>{[recognized.producer || recognized.estate, recognized.vintage].filter(Boolean).join(" · ")}</p>
            {facts.length ? <section className="wishlist-live-facts" aria-label={italian ? "Dati riconosciuti" : "Identified information"}>
              <h3>{italian ? "Dall’etichetta" : "From the label"}</h3>
              <dl>{facts.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
            </section> : null}
            {catalog?.grapes_text ? <section className="wishlist-live-facts" aria-label={italian ? "Dati catalogo" : "Catalog information"}>
              <h3>{italian ? "Dal catalogo · dati generali del vino" : "From the catalog · general wine information"}</h3>
              <dl><div><dt>{italian ? "Uve" : "Grapes"}</dt><dd>{catalog.grapes_text}</dd></div></dl>
            </section> : null}
            {hearts ? <div className="wishlist-live-affinity" aria-label={`${hearts}/6`}><div>{Array.from({ length: 6 }, (_, index) => <i key={index} className={heartClass(hearts, index)}>♥</i>)}</div><span><small>{scan.match && scan.match.confidence < .3 ? (italian ? "Affinità iniziale" : "Early affinity") : (italian ? "Affinità personale" : "Personal affinity")}</small><strong>{hearts}/6</strong></span></div> : <div className="wishlist-live-affinity-unavailable"><strong>{italian ? "Affinità non ancora disponibile" : "Affinity not available yet"}</strong><small>{italian ? "Puoi comunque continuare e aggiungere questo vino alla wishlist." : "You can still continue and add this wine to your wishlist."}</small></div>}
            {scan.match?.matching_traits.length ? <small>{italian ? "In sintonia" : "In tune"}: {scan.match.matching_traits.map((trait) => traitLabel(trait, locale)).join(", ")}</small> : null}
            {hearts && tasteBasisNote(scan?.match, italian) ? <small>{tasteBasisNote(scan?.match, italian)}</small> : null}
            {!hearts && scan ? <p className="wishlist-live-affinity-explanation">{affinityExplanation(scan, italian)}</p> : null}
            {!hearts && onOpenTasteProfile && TASTE_GAP_REASONS.includes(scan?.match?.unavailable_reason || "") ? <button type="button" className="secondary compact wishlist-live-taste-link" onClick={() => { close(); onOpenTasteProfile(); }}>{italian ? "Dicci cosa cerchi in un vino" : "Tell us what you look for in a wine"}</button> : null}
            {canConfirm ? renderDetails?.(recognized, catalog?.grapes_text || "") : null}
            <small className="wishlist-live-ai-cost">{italian ? "Riconoscimento AI" : "AI identification"} · ${Number(recognized.estimated_cost_usd || 0).toFixed(4)}<span>{italian ? "Identifica il vino dalla foto." : "Identifies the wine from the photo."}</span></small>
            {hearts && profileCost <= 0 ? <small className="wishlist-live-ai-cost">{italian ? "Profilo sensoriale" : "Sensory profile"} · {scan.match?.wine_specific ? (italian ? "già nel catalogo" : "already in the catalog") : (italian ? "stima tipica" : "typical estimate")}<span>{scan.match?.wine_specific
              ? (italian ? "L’affinità confronta il tuo gusto con il profilo di questo vino già presente nel catalogo Vinaris: nessun costo aggiuntivo." : "The affinity compares your taste with this wine’s profile already in the Vinaris catalog: no extra cost.")
              : (italian ? "Il profilo specifico di questo vino non è disponibile: l’affinità usa il profilo tipico di denominazione, vitigni e tipologia." : "This wine’s own profile is not available: the affinity uses the typical profile of its appellation, grapes and type.")}</span></small> : null}
            {profileCost > 0 ? <small className="wishlist-live-ai-cost">{italian ? "Profilo sensoriale AI" : "AI sensory profile"} · ${profileCost.toFixed(4)}<span>{recognized.vintage && (recognized.producer || recognized.estate)
                ? (italian ? "Vinaris ha stimato con l’AI il profilo di questo vino; resterà nel catalogo per i prossimi confronti." : "Vinaris estimated this wine’s profile with AI; it stays in the catalog for future comparisons.")
                : (italian ? "Vinaris ha stimato con l’AI il profilo di questo vino. Senza produttore e annata non può salvarlo: lo stimerà di nuovo al prossimo scatto." : "Vinaris estimated this wine’s profile with AI. Without producer and vintage it cannot keep it: the next scan estimates it again.")}</span></small> : null}
          </article> : null}
        </div>
        <footer className={`${phase}${renderActions ? " has-actions" : ""}`}>
          <input ref={fileRef} type="file" accept="image/*" onChange={(event) => void selectFile(event)} />
          {phase === "framing" ? <><button type="button" className="secondary" onClick={() => fileRef.current?.click()}>{italian ? "Scegli foto" : "Choose photo"}</button><button type="button" disabled={!cameraReady} onClick={() => void capture()}><AppIcon name="camera" />{italian ? "Scatta ora" : "Capture now"}</button></> : null}
          {canConfirm && recognized && renderActions ? renderActions(recognized, close) : null}
          {canConfirm && recognized && onConfirm && !renderActions ? <button type="button" className="wishlist-live-continue" onClick={() => { onConfirm(recognized, recognized.recognition_id); close(); }}>{italian ? "Continua con questo vino" : "Continue with this wine"}</button> : null}
          {phase === "result" || phase === "error" ? <button type="button" className="secondary" onClick={() => void startCamera()}>{italian ? "Riprova" : "Try again"}</button> : null}
        </footer>
      </section>
    </div>, document.body) : null}
  </>;
}

export default WishlistLiveTasteScanner;
