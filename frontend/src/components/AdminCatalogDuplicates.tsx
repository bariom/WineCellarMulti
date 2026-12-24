import { useEffect, useState } from "react";
import { api } from "../services/api";
import { confirmDialog } from "../utils/appDialog";
import { localizeCountry, localizeRegion } from "../domain/places";
import type { CatalogDuplicateEntry, CatalogDuplicates, CatalogMergeResult, CatalogSummary, CatalogWine, Locale } from "../types";
import "./AdminCatalogRecovery.css";
import "./AdminCatalogDuplicates.css";

const label = (entry: CatalogWine) => [entry.producer, entry.name].filter(Boolean).join(" - ");

/** App administrators: how many wines the catalog holds, and the ones filed twice, to merge. */
export default function AdminCatalogDuplicates({ locale, disabled, entries, onMerged }: {
  locale: Locale; disabled: boolean;
  /** The lists shown below: when they change, the catalog may have too. */
  entries: [CatalogWine[], CatalogWine[]];
  onMerged: () => Promise<unknown>;
}) {
  const it = locale === "it";
  const number = (value: number) => value.toLocaleString(it ? "it-CH" : "en");
  const [summary, setSummary] = useState<CatalogSummary | null>(null);
  const [found, setFound] = useState<CatalogDuplicates | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [distinct, setDistinct] = useState<CatalogDuplicateEntry[] | null>(null);
  const [pending, results] = entries;

  useEffect(() => {
    let active = true;
    api<CatalogSummary>("/api/v1/wines/catalog/summary").then((next) => { if (active) setSummary(next); }).catch(() => undefined);
    return () => { active = false; };
  }, [pending, results]);

  async function run(task: () => Promise<void>) {
    setBusy(true); setError(""); setMessage("");
    try { await task(); }
    catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); }
    finally { setBusy(false); }
  }
  const search = async () => setFound(await api<CatalogDuplicates>("/api/v1/wines/catalog/duplicates"));

  async function merge(keep: CatalogDuplicateEntry, duplicate: CatalogDuplicateEntry) {
    const question = it
      ? `Tenere «${label(keep)}» ed eliminare «${label(duplicate)}»?\n\nIn tutte le cantine le posizioni, le wishlist e le degustazioni della scheda eliminata prendono il nome di quella tenuta. Quantità, note e storico restano invariati. L’operazione non si può annullare.`
      : `Keep “${label(keep)}” and delete “${label(duplicate)}”?\n\nIn every cellar, the wines, wishlists and tastings of the deleted entry take the name of the kept one. Quantities, notes and history stay as they are. This cannot be undone.`;
    if (!await confirmDialog(question, { tone: "danger", confirm: it ? "Fondi" : "Merge" })) return;
    await run(async () => {
      const result = await api<CatalogMergeResult>(`/api/v1/wines/catalog/${keep.id}/merge`, { method: "POST", body: JSON.stringify({ duplicate_id: duplicate.id }) });
      setDistinct(null);
      setMessage(it
        ? `Schede fuse in «${label(result.entry)}». Aggiornati: ${number(result.wines)} posizioni in cantina, ${number(result.wishlist)} vini in wishlist, ${number(result.tastings)} degustazioni fuori cantina.`
        : `Entries merged into “${label(result.entry)}”. Updated: ${number(result.wines)} cellar wines, ${number(result.wishlist)} wishlist wines, ${number(result.tastings)} tastings outside the cellar.`);
      // The deleted entry must leave the list even if the refresh below fails.
      setFound((current) => {
        const pairs = current?.pairs.filter((pair) => !pair.entries.some((entry) => entry.id === duplicate.id)) ?? [];
        return current && { total: current.total - (current.pairs.length - pairs.length), pairs };
      });
      await Promise.all([search(), onMerged()]);
    });
  }

  /** Two different wines: the pair is not proposed again, unless the admin undoes it. */
  const markDistinct = (pair: CatalogDuplicateEntry[], marked: boolean) => run(async () => {
    await api(`/api/v1/wines/catalog/${pair[0].id}/distinct/${pair[1].id}`, { method: marked ? "PUT" : "DELETE" });
    setDistinct(marked ? pair : null);
    await search();
  });

  return <>
    {summary ? <p className="admin-catalog-total">
      <strong>{number(summary.total)}</strong> {it ? "vini nel catalogo centrale" : "wines in the central catalog"}
      <small>{it
        ? `${number(summary.approved)} approvati · ${number(summary.pending)} da approvare`
        : `${number(summary.approved)} approved · ${number(summary.pending)} pending`}</small>
    </p> : null}
    <details className="operations-disclosure"><summary>{it ? "Schede doppie" : "Duplicate entries"}<span>{it ? "Trova lo stesso vino scritto in due modi e fondi le schede" : "Find the same wine written in two ways and merge the entries"}</span></summary>
      <section className="admin-catalog-recovery admin-catalog-duplicates" aria-label={it ? "Schede doppie del catalogo" : "Duplicate catalog entries"}>
        <p>{it
          ? "Confronta tutte le schede, per esempio «Vino 1» di Cadenazzi e «Vino 1» di Azienda Cadenazzi. Scegli quale tenere: l’altra viene eliminata e le sue posizioni in cantina, wishlist e degustazioni passano alla scheda tenuta."
          : "Compares every entry, for example “Vino 1” by Cadenazzi and “Vino 1” by Azienda Cadenazzi. Choose the one to keep: the other is deleted and its cellar wines, wishlists and tastings move to the kept entry."}</p>
        <button type="button" className="secondary" disabled={disabled || busy} onClick={() => void run(search)}>{busy ? (it ? "Attendere…" : "Please wait…") : (it ? "Cerca schede doppie" : "Find duplicates")}</button>
        {message ? <p role="status">{message}</p> : null}
        {distinct ? <div className="admin-catalog-duplicates-distinct">
          <p role="status">{it
            ? `«${label(distinct[0])}» e «${label(distinct[1])}» non saranno più proposte come doppie.`
            : `“${label(distinct[0])}” and “${label(distinct[1])}” will not be proposed as duplicates again.`}</p>
          <button type="button" className="secondary compact" disabled={disabled || busy} onClick={() => void markDistinct(distinct, false)}>{it ? "Annulla" : "Undo"}</button>
        </div> : null}
        {error ? <p role="alert">{error}</p> : null}
        {found ? <p className="admin-catalog-duplicates-count">{found.total
          ? <><strong>{number(found.total)}</strong> {it ? (found.total === 1 ? "possibile doppione" : "possibili doppioni") : (found.total === 1 ? "possible duplicate" : "possible duplicates")}{found.total > found.pairs.length ? (it ? ` · mostrati i primi ${found.pairs.length}` : ` · first ${found.pairs.length} shown`) : null}</>
          : (it ? "Nessuna scheda doppia trovata." : "No duplicate entries found.")}</p> : null}
        {found?.pairs.length ? <ul>
          {found.pairs.map(({ entries: pair, same_name }) => <li key={pair.map((entry) => entry.id).join()}>
            {!same_name ? <small className="admin-catalog-duplicates-similar">{it ? "Nomi solo simili: controlla che sia lo stesso vino" : "Names are only alike: check that it is the same wine"}</small> : null}
            <div className="admin-catalog-duplicates-pair">
              {pair.map((entry, index) => <div key={entry.id}>
                <strong>{entry.name}</strong>
                <span>{entry.producer}</span>
                <small>{[entry.type, entry.appellation, localizeRegion(entry.region, locale), localizeCountry(entry.country, locale), entry.grapes_text].filter(Boolean).join(" · ") || (it ? "Nessun altro dato" : "No other data")}</small>
                <small>{entry.is_active ? (it ? "Approvata" : "Approved") : (it ? "Da approvare" : "Pending")} · {number(entry.wines)} {it ? (entry.wines === 1 ? "posizione in cantina" : "posizioni in cantina") : (entry.wines === 1 ? "cellar wine" : "cellar wines")}</small>
                <button type="button" className="secondary compact" aria-label={`${it ? "Tieni questa" : "Keep this one"}: ${label(entry)}`} disabled={disabled || busy} onClick={() => void merge(entry, pair[1 - index])}>{it ? "Tieni questa" : "Keep this one"}</button>
              </div>)}
            </div>
            <button type="button" className="secondary compact" aria-label={`${it ? "Non è un doppione" : "Not a duplicate"}: ${pair.map(label).join(" / ")}`} disabled={disabled || busy} onClick={() => void markDistinct(pair, true)}>{it ? "Non è un doppione" : "Not a duplicate"}</button>
          </li>)}
        </ul> : null}
      </section>
    </details>
  </>;
}
