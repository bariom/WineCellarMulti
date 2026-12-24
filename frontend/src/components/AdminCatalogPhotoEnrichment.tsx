import { useState, type ChangeEvent } from "react";
import { AppIcon } from "./AppIcon";
import { ButtonBusyContent } from "./AppUi";
import { AdminCatalogPhotoEditor, TYPE_LABELS } from "./AdminCatalogPhotoEditor";
import { runCatalogListAdd, runCatalogListScan, runCatalogPhotoAutoSave, runCatalogPhotoDetails, runCatalogPhotoScan } from "../services/catalogPhotoScan";
import { usePhotoPreviews } from "../utils/photoPreview";
import type { CatalogPhotoBottle, CatalogPhotoSaveResult, CatalogPhotoScanResult, CatalogWine, Locale } from "../types";
import "./AdminCatalogPhotoEnrichment.css";
import { localizeRegion, localizeCountry } from "../domain/places";

const MAX_PHOTOS = 3;
const PREVIEW_SIDE = 1600;
// Wines researched in one go; the server asks the AI about five at a time.
const MAX_RESEARCH = 10;

type Mode = "shelf" | "close" | "list";
type Props = { locale: Locale; disabled?: boolean };

const FIELD_LABELS: Record<string, [string, string]> = {
  producer: ["produttore", "producer"],
  region: ["regione", "region"],
  appellation: ["denominazione", "appellation"],
  type: ["tipo", "type"],
  country: ["paese", "country"],
  grapes_text: ["vitigni", "grapes"],
};

const STATUS_LABELS: Record<CatalogPhotoBottle["status"], [string, string]> = {
  new: ["Nuovo", "New"],
  known: ["In catalogo", "In the catalog"],
  pending: ["Da approvare", "Awaiting approval"],
  uncertain: ["Da controllare", "Check"],
};

const PHOTO_ISSUES: Record<CatalogPhotoBottle["photo"]["issue"], [string, string]> = {
  "": ["", ""],
  uncertain: ["etichetta letta con poca sicurezza", "label read with low confidence"],
  cut: ["bottiglia non intera nella foto", "bottle not whole in the photo"],
  small: ["bottiglia troppo piccola nella foto", "bottle too small in the photo"],
  blurry: ["foto sfocata", "blurry photo"],
  dark: ["foto troppo scura", "photo too dark"],
  bright: ["foto troppo chiara", "photo too bright"],
  crowded: ["bottiglie troppo vicine tra loro", "bottles too close to each other"],
};

const AUTO_REASONS: Record<CatalogPhotoBottle["auto_reason"], [string, string]> = {
  "": ["", ""],
  uncertain_reading: ["etichetta letta senza piena sicurezza", "label not read with full confidence"],
  ambiguous: ["nel catalogo ci sono più schede simili", "several similar catalog entries"],
  not_found: ["dati non trovati sul web con fonti verificate", "no details found on the web with verified sources"],
  incomplete: ["manca il produttore o il nome", "the producer or the name is missing"],
  exists: ["nel catalogo c'è già una scheda con lo stesso nome e produttore", "the catalog already has an entry with the same name and producer"],
  failed: ["salvataggio non riuscito", "the save failed"],
};

const SAVED_PHOTO: Record<CatalogPhotoSaveResult["photo"], [string, string]> = {
  saved: ["Foto salvata nell'archivio condiviso.", "Photo saved to the shared library."],
  exists: ["La foto già presente è stata mantenuta.", "The existing photo was kept."],
  failed: ["Non è stato possibile scontornare la bottiglia: foto non salvata.", "The bottle could not be cut out: photo not saved."],
  skipped: ["", ""],
};

/** The group a wine is counted, shown and filtered in. */
function statusOf(bottle: CatalogPhotoBottle) {
  if (bottle.saved) return "saved";
  if (bottle.status !== "known") return bottle.status;
  return bottle.missing_fields.length ? "incomplete" : "complete";
}

/** Wines the server adds only once the admin has checked them. */
const doubtful = (bottle: CatalogPhotoBottle) => bottle.status === "uncertain" || bottle.confidence !== "high";

/** Wines worth researching: not saved yet and without details already found. */
const researchable = (bottle: CatalogPhotoBottle) => !bottle.saved && !bottle.details?.found;

function defaultSelection(bottles: CatalogPhotoBottle[]) {
  return bottles
    .map((bottle, index) => ({ bottle, index }))
    .filter(({ bottle }) => researchable(bottle) && bottle.confidence !== "low"
      && (bottle.status === "new" || bottle.status === "pending" || (bottle.status === "known" && bottle.missing_fields.length > 0)))
    .map(({ index }) => index)
    .slice(0, MAX_RESEARCH);
}

/** The wines of a list worth adding: new ones, and entries the list can complete. */
function listSelection(bottles: CatalogPhotoBottle[]) {
  const offers = (bottle: CatalogPhotoBottle, field: string) => Boolean(
    { producer: bottle.producer, region: bottle.region, appellation: bottle.appellation, type: bottle.wine_type, country: bottle.country, grapes_text: bottle.grapes_text }[field],
  );
  return bottles.flatMap((bottle, index) => (
    !bottle.saved && bottle.confidence === "high" && bottle.producer
      && (bottle.status === "new" || bottle.status === "pending" || (bottle.status === "known" && bottle.missing_fields.some((field) => offers(bottle, field))))
      ? [index] : []
  ));
}

/** The part of the photo showing this bottle (or its label), as ratios of the photo. */
function cropOf(bottle: CatalogPhotoBottle, aspect: number) {
  const centerX = bottle.x + bottle.width / 2;
  if (bottle.bottle_bottom > bottle.bottle_top) {
    const top = Math.max(0, bottle.bottle_top - 0.02);
    const bottom = Math.min(1, bottle.bottle_bottom + 0.02);
    // A bottle is about a third as wide as it is tall; the photo's aspect turns that into ratios.
    const width = Math.min(1, Math.max(bottle.width * 1.5, ((bottom - top) * 0.42) / aspect));
    return { left: Math.min(Math.max(centerX - width / 2, 0), 1 - width), top, width, height: bottom - top };
  }
  const width = Math.min(1, bottle.width * 1.6);
  const height = Math.min(1, bottle.height * 1.6);
  const centerY = bottle.y + bottle.height / 2;
  return {
    left: Math.min(Math.max(centerX - width / 2, 0), 1 - width),
    top: Math.min(Math.max(centerY - height / 2, 0), 1 - height),
    width,
    height,
  };
}

function BottleCrop({ url, bottle, size }: { url: string; bottle: CatalogPhotoBottle; size?: [number, number] }) {
  if (!url || !size) return <span className="catalog-photo-crop is-empty" aria-hidden="true" />;
  const crop = cropOf(bottle, size[0] / size[1]);
  const ratio = (crop.width * size[0]) / Math.max(crop.height * size[1], 1);
  const position = (start: number, length: number) => (length >= 1 ? 0 : (start / (1 - length)) * 100);
  return (
    <span
      className="catalog-photo-crop"
      aria-hidden="true"
      style={{
        aspectRatio: String(Math.min(Math.max(ratio, 0.3), 1.4)),
        backgroundImage: `url("${url}")`,
        backgroundSize: `${100 / crop.width}% ${100 / crop.height}%`,
        backgroundPosition: `${position(crop.left, crop.width)}% ${position(crop.top, crop.height)}%`,
      }}
    />
  );
}

function wineTitle(item: Pick<CatalogWine, "producer" | "name">) {
  return [item.producer, item.name].filter(Boolean).join(" · ");
}

/** Operations → catalogue: read the labels on shop or close-up photos and see what the catalog lacks. */
export default function AdminCatalogPhotoEnrichment({ locale, disabled = false }: Props) {
  const it = locale === "it";
  const pick = (pair: [string, string]) => pair[it ? 0 : 1];
  const [mode, setMode] = useState<Mode>("shelf");
  const list = mode === "list";
  const [url, setUrl] = useState("");
  const validUrl = /^https?:\/\/\S+\.\S+$/i.test(url.trim());
  const [photos, setPhotos] = useState<File[]>([]);
  const previews = usePhotoPreviews(photos, PREVIEW_SIDE);
  const [sizes, setSizes] = useState<Record<string, [number, number]>>({});
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState("");
  const [error, setError] = useState("");
  const [result, setResult] = useState<CatalogPhotoScanResult | null>(null);
  const [jobId, setJobId] = useState("");
  const [selected, setSelected] = useState<number[]>([]);
  const [filter, setFilter] = useState("");
  // For a doubtful wine, the catalog entry it is; without a choice it is a new wine.
  const [entries, setEntries] = useState<Record<number, string>>({});
  const [researching, setResearching] = useState(false);
  const [editing, setEditing] = useState<number | null>(null);
  const [savedPhotos, setSavedPhotos] = useState<Record<number, CatalogPhotoSaveResult["photo"]>>({});

  const choosePhotos = (event: ChangeEvent<HTMLInputElement>) => {
    const chosen = Array.from(event.target.files ?? []).filter((file) => file.type.startsWith("image/"));
    event.target.value = "";
    if (!chosen.length) return;
    setPhotos((current) => [...current, ...chosen].slice(0, MAX_PHOTOS));
    setResult(null);
    setError("");
  };
  const removePhoto = (index: number) => {
    setPhotos((current) => current.filter((_, position) => position !== index));
    setResult(null);
  };
  const read = async () => {
    if (!(list ? validUrl : photos.length) || busy) return;
    const form = new FormData();
    form.append("mode", mode);
    for (const photo of photos) form.append("images", photo);
    setBusy(true);
    setError("");
    setResult(null);
    setEditing(null);
    setFilter("");
    setEntries({});
    setSavedPhotos({});
    try {
      const scanned = list ? await runCatalogListScan(url.trim(), locale, setProgress) : await runCatalogPhotoScan(form, locale, setProgress);
      setJobId(scanned.jobId);
      setResult(scanned.result);
      setSelected((list ? listSelection : defaultSelection)(scanned.result.bottles));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setBusy(false);
      setProgress("");
    }
  };

  const research = async (action: "details" | "auto-save" | "add") => {
    const automatic = action !== "details";
    // Research only the wines without details yet; the automatic saving also takes the others.
    const chosen = selected.filter((index) => automatic || (result ? researchable(result.bottles[index]) : false));
    if (!jobId || !chosen.length || researching) return;
    setResearching(true);
    setError("");
    setEditing(null);
    try {
      const positions = [...chosen].sort((a, b) => a - b);
      const reviewed = Object.fromEntries(positions.filter((index) => doubtful(bottles[index])).map((index) => [index, entries[index] || null]));
      const researched = action === "add"
        ? await runCatalogListAdd(jobId, positions, locale, setProgress, reviewed)
        : await (automatic ? runCatalogPhotoAutoSave : runCatalogPhotoDetails)(jobId, positions, locale, setProgress);
      setResult(researched.result);
      setSelected([]);
      setEntries({});
      if (researched.error) setError(researched.error);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setResearching(false);
      setProgress("");
    }
  };
  const toggle = (index: number, on: boolean) =>
    setSelected((current) => (on ? [...current, index].slice(0, list ? undefined : MAX_RESEARCH) : current.filter((item) => item !== index)));
  const saved = (index: number, outcome: CatalogPhotoSaveResult) => {
    setResult((current) => current && { ...current, bottles: current.bottles.map((bottle, position) => (position === index ? outcome.bottle : bottle)) });
    setSavedPhotos((current) => ({ ...current, [index]: outcome.photo }));
    setSelected((current) => current.filter((item) => item !== index));
    setEditing(null);
  };
  const working = busy || researching;

  const bottles = result?.bottles ?? [];
  const count = (key: string) => bottles.filter((bottle) => statusOf(bottle) === key).length;
  const summary: [number, string, string][] = [
    [count("new"), it ? "nuovi" : "new", "new"],
    [count("incomplete"), it ? "da completare" : "to complete", "incomplete"],
    [count("pending"), it ? "da approvare" : "awaiting approval", "pending"],
    [count("uncertain"), it ? "da controllare" : "to check", "uncertain"],
    [count("complete"), it ? "già completi" : "already complete", "complete"],
    [count("saved"), it ? "salvati" : "saved", "saved"],
  ];
  // A group emptied by a save gives way to the whole list.
  const shown = count(filter) ? filter : "";
  const isShown = (index: number, key = shown) => !key || statusOf(bottles[index]) === key;
  const chooseFilter = (key: string) => {
    setFilter(key);
    // Nothing out of sight stays ticked.
    setSelected((current) => current.filter((index) => isShown(index, key)));
    setEditing(null);
  };
  const canResearch = bottles.some((bottle) => !bottle.saved);
  const suggested = !list ? [] : shown
    ? bottles.flatMap((bottle, index) => (!bottle.saved && isShown(index) ? [index] : []))
    : listSelection(bottles);
  const checking = selected.filter((index) => bottles[index] && doubtful(bottles[index])).length;
  const toMatch = selected.filter((index) => bottles[index]?.status === "uncertain" && bottles[index].candidates.length);
  const cost = (value: number) => `$${value.toFixed(3)}`;
  const readingCost = Number(result?.estimated_cost_usd ?? 0);
  const researchCost = Number(result?.details_cost_usd ?? 0);
  const toResearch = selected.filter((index) => bottles[index] && researchable(bottles[index])).length;

  return (
    <section className="settings-card settings-card-wide catalog-photo" aria-labelledby="catalog-photo-title">
      <div className="settings-card-heading">
        <div>
          <span>{it ? "Catalogo condiviso" : "Shared catalog"}</span>
          <h3 id="catalog-photo-title">{it ? "Arricchisci da foto o carta dei vini" : "Enrich from photos or a wine list"}</h3>
          <small>
            {it
              ? "Fotografa uno scaffale o qualche bottiglia: Vinaris legge le etichette e ti mostra quali vini mancano nel catalogo e quali schede sono incomplete. La foto della bottiglia viene salvata solo se è dritta, nitida e separata dalle altre. La lettura usa la chiave di Vinaris, non i tuoi crediti. Puoi anche dare il link di una carta dei vini."
              : "Photograph a shelf or a few bottles: Vinaris reads the labels and shows which wines the catalog lacks and which entries are incomplete. A bottle's photo is kept only when it stands upright, sharp and apart from the others. Reading uses the Vinaris key, not your credits. You can also give the link of a wine list."}
          </small>
        </div>
      </div>

      <div className="catalog-photo-modes" role="radiogroup" aria-label={it ? "Da dove leggere" : "What to read"}>
        {(["shelf", "close", "list"] as const).map((value) => (
          <button
            key={value}
            type="button"
            role="radio"
            aria-checked={mode === value}
            className={mode === value ? "is-selected" : ""}
            onClick={() => { if (value !== mode) { setMode(value); setResult(null); setError(""); } }}
            disabled={working}
          >
            <strong>{value === "shelf" ? (it ? "Scaffale" : "Shelf") : value === "list" ? (it ? "Carta dei vini" : "Wine list") : (it ? "Bottiglie da vicino" : "Close-up bottles")}</strong>
            <span>
              {value === "shelf"
                ? (it ? "Molte etichette, lette a sezioni" : "Many labels, read in sections")
                : value === "list" ? (it ? "Da un link: PDF o pagina web" : "From a link: PDF or web page")
                : (it ? "Una o poche bottiglie: foto migliori" : "One or a few bottles: better photos")}
            </span>
          </button>
        ))}
      </div>

      {list ? (
        <div className="catalog-photo-field catalog-photo-link">
          <label htmlFor="catalog-photo-url">{it ? "Link della carta dei vini" : "Wine list link"}</label>
          <input
            id="catalog-photo-url"
            type="url"
            inputMode="url"
            autoComplete="off"
            placeholder="https://"
            maxLength={2000}
            value={url}
            onChange={(event) => setUrl(event.target.value)}
            onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); void read(); } }}
            disabled={working || disabled}
          />
          <small>{it ? "I prezzi vengono ignorati. Il costo dell'AI compare alla fine della lettura." : "Prices are ignored. The AI cost is shown when the reading ends."}</small>
        </div>
      ) : (
      <div className="catalog-photo-picker">
        {photos.map((photo, index) => (
          <figure key={index} className="catalog-photo-thumb">
            {previews[index] ? <img src={previews[index]} alt={photo.name} /> : <span className="catalog-photo-thumb-pending" />}
            <button type="button" className="secondary compact" onClick={() => removePhoto(index)} disabled={working} aria-label={it ? `Togli ${photo.name}` : `Remove ${photo.name}`}>
              ×
            </button>
          </figure>
        ))}
        {photos.length < MAX_PHOTOS ? (
          <>
            <label className="catalog-photo-add">
              <AppIcon name="camera" variant="ai" size="1.6em" />
              <span>{photos.length ? (it ? "Scatta un'altra" : "Take another") : (it ? "Scatta" : "Take a photo")}</span>
              <small>{it ? "Fotocamera" : "Camera"}</small>
              <input type="file" accept="image/*" capture="environment" onChange={choosePhotos} disabled={working || disabled} />
            </label>
            <label className="catalog-photo-add">
              <AppIcon name="import" size="1.6em" />
              <span>{it ? "Carica" : "Upload"}</span>
              <small>{it ? `Dalla galleria, fino a ${MAX_PHOTOS}` : `From the gallery, up to ${MAX_PHOTOS}`}</small>
              <input type="file" accept="image/*" multiple onChange={choosePhotos} disabled={working || disabled} />
            </label>
          </>
        ) : null}
      </div>
      )}

      <div className="catalog-photo-actions">
        <button type="button" className={result ? "secondary" : ""} onClick={() => void read()} disabled={!(list ? validUrl : photos.length) || working || disabled}>
          <ButtonBusyContent busy={busy} idleLabel={list ? (it ? "Leggi la carta" : "Read the list") : it ? "Leggi le etichette" : "Read the labels"} busyLabel={it ? "Leggo…" : "Reading…"} ai />
        </button>
        {progress ? <p className="catalog-photo-progress" role="status">{progress}</p> : null}
      </div>
      {error ? <p className="catalog-photo-error" role="alert">{error}</p> : null}

      {result ? (
        <div className="catalog-photo-result" aria-live="polite">
          {bottles.length ? (
            <>
              <ul className="catalog-photo-summary" aria-label={it ? "Riepilogo" : "Summary"}>
                {summary.filter(([total]) => total).map(([total, label, key]) => (
                  <li key={key}>
                    <button type="button" className={`is-${key}`} aria-pressed={shown === key} onClick={() => chooseFilter(shown === key ? "" : key)} disabled={working}>
                      <strong>{total}</strong> {label}
                    </button>
                  </li>
                ))}
                {shown ? (
                  <li><button type="button" onClick={() => chooseFilter("")} disabled={working}>{it ? `Mostra tutti (${bottles.length})` : `Show all (${bottles.length})`}</button></li>
                ) : null}
              </ul>
              {list ? (
                <p className="catalog-photo-cost">
                  {it ? "Costo AI dell'operazione: " : "AI cost of this operation: "}<strong>{cost(readingCost + researchCost)}</strong>
                  {researchCost > 0 ? ` (${it ? "lettura" : "reading"} ${cost(readingCost)} · ${it ? "ricerca dei dati" : "research"} ${cost(researchCost)})` : ""}
                </p>
              ) : null}
              {canResearch && list ? (
                <div className="catalog-photo-research">
                  <div>
                    <strong>{it ? "Aggiungi i vini al catalogo" : "Add the wines to the catalog"}</strong>
                    <span>
                      {it
                        ? "I vini spuntati entrano subito nel catalogo, approvati, con i dati della carta e senza altri costi. Le schede esistenti ricevono solo i campi vuoti."
                        : "The ticked wines enter the catalog at once, approved, with the list's details and at no further cost. Existing entries only receive their empty fields."}
                    </span>
                    <span>
                      {it
                        ? "Per convalidare insieme quelli da controllare, tocca il loro gruppo qui sopra, indica se sono vini nuovi o una scheda già presente e spuntali tutti."
                        : "To confirm the ones to check together, tap their group above, say whether they are new wines or an existing entry, and tick them all."}
                    </span>
                    <span>
                      {it
                        ? `Per pochi vini (fino a ${MAX_RESEARCH}) l'AI può prima cercare sul web descrizione e finestra di beva: circa 1 centesimo per ricerca.`
                        : `For a few wines (up to ${MAX_RESEARCH}) the AI can first search the web for a description and the drinking window: about 1 cent per search.`}
                    </span>
                  </div>
                  <div className="catalog-photo-research-actions">
                    <button type="button" className={!selected.length && !researching ? "is-empty" : ""} onClick={() => void research("add")} disabled={!selected.length || working || disabled}>
                      <ButtonBusyContent busy={researching} idleLabel={checking ? (it ? `Convalida e aggiungi (${selected.length})` : `Confirm and add (${selected.length})`) : it ? `Aggiungi al catalogo (${selected.length})` : `Add to the catalog (${selected.length})`} busyLabel={it ? "Lavoro…" : "Working…"} />
                    </button>
                    <button type="button" className="secondary" onClick={() => void research("auto-save")} disabled={!selected.length || selected.length > MAX_RESEARCH || working || disabled}>
                      {it ? "Cerca sul web e salva" : "Research and save"}
                    </button>
                    {selected.length || suggested.length ? (
                      <button type="button" className="secondary" onClick={() => setSelected(selected.length ? [] : suggested)} disabled={working || disabled}>
                        {selected.length ? (it ? "Togli le spunte" : "Untick all")
                          : shown ? (it ? `Spunta tutti (${suggested.length})` : `Tick all (${suggested.length})`)
                          : (it ? `Spunta i consigliati (${suggested.length})` : `Tick the suggested (${suggested.length})`)}
                      </button>
                    ) : null}
                    {toMatch.length > 1 ? (
                      <div className="catalog-photo-field catalog-photo-match-all">
                        <label htmlFor="catalog-photo-match-all">{it ? `I ${toMatch.length} spuntati da controllare sono` : `The ${toMatch.length} ticked to check are`}</label>
                        <select
                          id="catalog-photo-match-all"
                          value={toMatch.every((index) => !entries[index]) ? "new" : toMatch.every((index) => entries[index] === bottles[index].candidates[0].id) ? "first" : ""}
                          onChange={(event) => {
                            const first = event.target.value === "first";
                            setEntries((current) => ({ ...current, ...Object.fromEntries(toMatch.map((index) => [index, first ? bottles[index].candidates[0].id ?? "" : ""])) }));
                          }}
                          disabled={working || disabled}
                        >
                          <option value="" disabled>{it ? "Scelti uno per uno" : "Chosen one by one"}</option>
                          <option value="new">{it ? "Tutti vini nuovi" : "All new wines"}</option>
                          <option value="first">{it ? "Tutti la prima scheda simile" : "All the first similar entry"}</option>
                        </select>
                      </div>
                    ) : null}
                  </div>
                </div>
              ) : canResearch ? (
                <div className="catalog-photo-research">
                  <div>
                    <strong>{it ? "Completa le schede con l'AI" : "Complete the entries with AI"}</strong>
                    <span>
                      {it
                        ? `Scegli fino a ${MAX_RESEARCH} vini: l'AI cerca sul web produttore, denominazione, vitigni, una descrizione e la finestra di beva, mai il valore. Circa 1 centesimo per ricerca web, con la chiave di Vinaris.`
                        : `Choose up to ${MAX_RESEARCH} wines: the AI searches the web for producer, appellation, grapes, a description and the drinking window, never the value. About 1 cent per web search, on the Vinaris key.`}
                    </span>
                    <span>
                      {it
                        ? "Con \"Cerca e salva\" i vini letti con sicurezza, trovati sul web con fonti verificate e senza schede simili nel catalogo vengono salvati subito, senza foto; le schede esistenti ricevono solo i campi vuoti. Gli altri restano da rivedere qui sotto."
                        : "With \"Research and save\", wines read with confidence, found on the web with verified sources and without similar catalog entries are saved at once, without photo; existing entries only receive their empty fields. The others stay below for review."}
                    </span>
                    {!selected.length && !researching ? (
                      <span className="catalog-photo-research-hint">
                        {it ? "Spunta \"Cerca i dati\" sui vini dell'elenco qui sotto." : "Tick \"Research\" on the wines in the list below."}
                      </span>
                    ) : null}
                  </div>
                  <div className="catalog-photo-research-actions">
                    <button
                      type="button"
                      className={!selected.length && !researching ? "is-empty" : ""}
                      onClick={() => void research("auto-save")}
                      disabled={!selected.length || working || disabled}
                    >
                      <ButtonBusyContent
                        busy={researching}
                        idleLabel={it ? `Cerca e salva (${selected.length})` : `Research and save (${selected.length})`}
                        busyLabel={it ? "Lavoro…" : "Working…"}
                        ai
                      />
                    </button>
                    <button
                      type="button"
                      className={!toResearch && !researching ? "secondary is-empty" : "secondary"}
                      onClick={() => void research("details")}
                      disabled={!toResearch || working || disabled}
                    >
                      {it ? `Solo cerca i dati (${toResearch})` : `Research only (${toResearch})`}
                    </button>
                  </div>
                </div>
              ) : null}
              <ol className="catalog-photo-list">
                {bottles.map((bottle, index) => {
                  if (!isShown(index)) return null;
                  const url = previews[bottle.image_index] ?? "";
                  const statusKey = statusOf(bottle);
                  const complete = statusKey === "complete";
                  const photoOutcome = savedPhotos[index];
                  return (
                    <li key={index} className={`catalog-photo-item is-${statusKey}${list ? " is-text" : ""}`}>
                      {list ? null : <BottleCrop url={url} bottle={bottle} size={sizes[url]} />}
                      {url && !sizes[url] ? (
                        <img className="catalog-photo-probe" src={url} alt="" onLoad={(event) => {
                          const image = event.currentTarget;
                          setSizes((current) => ({ ...current, [url]: [image.naturalWidth, image.naturalHeight] }));
                        }} />
                      ) : null}
                      <div className="catalog-photo-item-body">
                        <span className={`catalog-photo-status is-${statusKey}`}>
                          {bottle.saved ? (bottle.auto === "saved" ? (it ? "Salvato in automatico" : "Saved automatically") : (it ? "Salvato" : "Saved")) : complete ? (it ? "Completo" : "Complete") : pick(STATUS_LABELS[bottle.status])}
                        </span>
                        <strong>{wineTitle(bottle)}</strong>
                        <span className="catalog-photo-meta">
                          {[bottle.vintage && `${it ? "Annata" : "Vintage"} ${bottle.vintage}`, TYPE_LABELS[bottle.wine_type] ? pick(TYPE_LABELS[bottle.wine_type]) : bottle.wine_type, bottle.appellation, localizeRegion(bottle.region, locale), localizeCountry(bottle.country, locale), bottle.grapes_text].filter(Boolean).join(" · ")
                            || (it ? "Solo il nome è leggibile" : "Only the name is legible")}
                        </span>
                        {!bottle.saved && bottle.status === "known" && bottle.missing_fields.length ? (
                          <span className="catalog-photo-note">
                            {it ? "Manca: " : "Missing: "}
                            {bottle.missing_fields.map((field) => pick(FIELD_LABELS[field] ?? [field, field])).join(", ")}
                          </span>
                        ) : null}
                        {!bottle.saved && bottle.status === "pending" && bottle.entry ? (
                          <span className="catalog-photo-note">{it ? "Scheda già proposta: " : "Entry already proposed: "}{wineTitle(bottle.entry)}</span>
                        ) : null}
                        {!list && bottle.status === "uncertain" && bottle.candidates.length ? (
                          <span className="catalog-photo-note">{it ? "Forse: " : "Maybe: "}{bottle.candidates.map(wineTitle).join("; ")}</span>
                        ) : null}
                        {bottle.confidence === "low" && !bottle.saved ? (
                          <span className="catalog-photo-note is-warning">{list ? (it ? "Letto con poca sicurezza" : "Read with low confidence") : it ? "Etichetta letta con poca sicurezza" : "Label read with low confidence"}</span>
                        ) : null}
                        {bottle.details && !bottle.saved ? (
                          <span className={`catalog-photo-note${bottle.details.found ? " is-found" : " is-warning"}`}>
                            {bottle.details.found
                              ? (it ? `Dati trovati · ${bottle.details.sources.length} ${bottle.details.sources.length === 1 ? "fonte" : "fonti"}` : `Details found · ${bottle.details.sources.length} ${bottle.details.sources.length === 1 ? "source" : "sources"}`)
                              : (it ? "Nessun dato affidabile trovato" : "No reliable details found")}
                          </span>
                        ) : null}
                        {!bottle.saved && bottle.auto === "review" ? (
                          <span className="catalog-photo-note is-warning">{it ? "Da rivedere: " : "To review: "}{list && bottle.auto_reason === "uncertain_reading" ? (it ? "letto senza piena sicurezza" : "not read with full confidence") : pick(AUTO_REASONS[bottle.auto_reason])}</span>
                        ) : null}
                        {!bottle.saved && bottle.photo.ok ? (
                          <span className="catalog-photo-note">
                            {bottle.photo.has_library_photo
                              ? (it ? "Foto adatta all'archivio · ce n'è già una" : "Photo fit for the library · one already exists")
                              : (it ? "Foto adatta all'archivio" : "Photo fit for the library")}
                          </span>
                        ) : null}
                        {!bottle.saved && bottle.photo.issue ? (
                          <span className="catalog-photo-note">{it ? "Foto non salvabile: " : "Photo not kept: "}{pick(PHOTO_ISSUES[bottle.photo.issue])}</span>
                        ) : null}
                        {bottle.saved && photoOutcome && photoOutcome !== "skipped" ? (
                          <span className="catalog-photo-note">{pick(SAVED_PHOTO[photoOutcome])}</span>
                        ) : null}
                      </div>
                      {list && !bottle.saved && editing !== index && bottle.status === "uncertain" && bottle.candidates.length ? (
                        <div className="catalog-photo-field catalog-photo-match">
                          <label htmlFor={`catalog-photo-match-${index}`}>{it ? "Nel catalogo è" : "In the catalog it is"}</label>
                          <select id={`catalog-photo-match-${index}`} value={entries[index] ?? ""} onChange={(event) => setEntries((current) => ({ ...current, [index]: event.target.value }))} disabled={working || disabled}>
                            <option value="">{it ? "Un vino nuovo" : "A new wine"}</option>
                            {bottle.candidates.map((candidate) => <option key={candidate.id} value={candidate.id ?? ""}>{wineTitle(candidate)}{TYPE_LABELS[candidate.type] ? ` (${pick(TYPE_LABELS[candidate.type])})` : ""}</option>)}
                          </select>
                        </div>
                      ) : null}
                      {!bottle.saved && editing !== index ? (
                        <div className="catalog-photo-item-actions">
                          {!bottle.saved ? (
                            <label className="catalog-photo-pick">
                              <input
                                type="checkbox"
                                checked={selected.includes(index)}
                                onChange={(event) => toggle(index, event.target.checked)}
                                disabled={working || (!list && !selected.includes(index) && selected.length >= MAX_RESEARCH)}
                              />
                              <span>{list ? (it ? "Aggiungi" : "Add") : it ? "Cerca i dati" : "Research"}</span>
                            </label>
                          ) : <span />}
                          <button type="button" className="secondary compact" onClick={() => setEditing(index)} disabled={working}>
                            {it ? "Rivedi e salva" : "Review and save"}
                          </button>
                        </div>
                      ) : null}
                      {editing === index && jobId ? (
                        <AdminCatalogPhotoEditor
                          locale={locale}
                          jobId={jobId}
                          position={index}
                          bottle={bottle}
                          onSaved={(outcome) => saved(index, outcome)}
                          onCancel={() => setEditing(null)}
                        />
                      ) : null}
                    </li>
                  );
                })}
              </ol>
            </>
          ) : (
            <p className="empty-state">
              {list
                ? (it ? "Nessun vino trovato in questo documento." : "No wines found in this document.")
                : it
                ? "Nessuna etichetta leggibile. Avvicinati, scatta con più luce e tieni il telefono dritto."
                : "No legible labels. Move closer, shoot with more light and hold the phone straight."}
            </p>
          )}
          <p className="catalog-photo-footnote">
            {result.unread_sections
              ? list ? (it ? `Parti del documento non lette: ${result.unread_sections}. L'elenco non è completo.` : `Document parts not read: ${result.unread_sections}. The list is not complete.`) : (it ? `Parti della foto non lette: ${result.unread_sections}. ` : `Photo parts not read: ${result.unread_sections}. `)
              : ""}
            {list && bottles.length ? null : `${it ? "Costo della lettura" : "Reading cost"}: ${cost(readingCost)}`}
            {!list && researchCost > 0 ? ` · ${it ? "ricerca dei dati" : "research"}: ${cost(researchCost)}` : ""}
          </p>
        </div>
      ) : null}
    </section>
  );
}
