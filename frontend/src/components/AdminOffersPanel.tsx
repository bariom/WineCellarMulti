import { useEffect, useState } from "react";
import { api } from "../services/api";
import type { Locale } from "../types";
import { ButtonBusyContent } from "./AppUi";
import { formatDisplayDate } from "./panelSupport";
import { offerMoney } from "./WishlistOffers";
import "./AdminOffersPanel.css";

type Row = {
  key: string;
  name: string;
  producer: string;
  vintage: string;
  format: string;
  type: string;
  region: string;
  appellation: string;
  country: string;
  price: string;
  currency: string;
  url: string;
  valid_until: string;
};

type Extraction = {
  merchant_name: string;
  rows: Array<Omit<Row, "key" | "price" | "valid_until"> & { price: string | null; valid_until: string | null }>;
  warnings: string[];
};

type PublishedOffer = {
  id: string;
  name: string;
  producer: string;
  vintage: string;
  format: string;
  price: string;
  currency: string;
  merchant_name: string;
  valid_until: string;
  source: "community" | "curated";
  sold_out: boolean;
  market_country: string;
};

type Enrichment = {
  wines: number;
  in_catalog: number;
  missing_grapes_or_country: number;
  missing_sensory_profile: number;
  completion_running: boolean;
};

const MARKETS = ["CH", "IT", "FR", "DE", "AT"];

function isoInDays(days: number) {
  const date = new Date();
  date.setDate(date.getDate() + days);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

const rowReady = (row: Row) => Boolean(row.name.trim() && row.producer.trim() && row.vintage.trim() && Number(row.price) > 0 && /^[A-Z]{3}$/.test(row.currency) && row.valid_until);

/** App admins publish a merchant's offers for any wine, enrich the catalog and moderate offers. */
export default function AdminOffersPanel({ locale }: { locale: Locale }) {
  const it = locale === "it";
  const [market, setMarket] = useState("CH");
  const [merchant, setMerchant] = useState("");
  const [validUntil, setValidUntil] = useState(isoInDays(7));
  const [text, setText] = useState("");
  const [rows, setRows] = useState<Row[]>([]);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [published, setPublished] = useState<PublishedOffer[]>([]);
  const [enrichment, setEnrichment] = useState<Enrichment | null>(null);
  const [budget, setBudget] = useState("5");

  async function reload() {
    const [offers, status] = await Promise.all([
      api<PublishedOffer[]>("/api/v1/admin/wine-offers").catch(() => []),
      api<Enrichment>("/api/v1/admin/wine-offers/enrichment").catch(() => null),
    ]);
    setPublished(Array.isArray(offers) ? offers : []);
    setEnrichment(status && typeof status === "object" && "wines" in status ? status : null);
  }

  useEffect(() => { void reload(); }, []);

  async function run(key: string, action: () => Promise<void>) {
    setBusy(key);
    setError("");
    setMessage("");
    try {
      await action();
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : it ? "Operazione non riuscita" : "Something went wrong");
    } finally {
      setBusy("");
    }
  }

  const read = () => run("read", async () => {
    const result = await api<Extraction>("/api/v1/admin/wine-offers/extract", { method: "POST", body: JSON.stringify({ text, locale }) });
    if (result.merchant_name && !merchant.trim()) setMerchant(result.merchant_name);
    setRows(result.rows.map((row, index) => ({
      ...row,
      key: `${Date.now()}-${index}`,
      price: row.price ? String(Number(row.price)) : "",
      currency: row.currency || "CHF",
      valid_until: row.valid_until || validUntil,
    })));
    setWarnings(result.warnings);
    if (!result.rows.length) setMessage(it ? "Nessun vino trovato nel testo." : "No wine found in the text.");
  });

  const publish = () => run("publish", async () => {
    const ready = rows.filter(rowReady);
    const result = await api<{ published: number }>("/api/v1/admin/wine-offers", {
      method: "POST",
      body: JSON.stringify({
        market_country: market,
        merchant_name: merchant.trim(),
        rows: ready.map(({ key: _key, price, ...row }) => ({ ...row, price: Number(price) })),
      }),
    });
    setRows((current) => current.filter((row) => !rowReady(row)));
    setText("");
    setWarnings([]);
    setMessage(it ? `${result.published} offerte pubblicate.` : `${result.published} offers published.`);
    await reload();
  });

  const update = (key: string, field: keyof Row, value: string) => setRows((current) => current.map((row) => row.key === key ? { ...row, [field]: value } : row));
  const readyCount = rows.filter(rowReady).length;

  return (
    <section className="admin-offers" aria-labelledby="admin-offers-title">
      <header>
        <p className="eyebrow">{it ? "Offerte sul mercato" : "Market offers"}</p>
        <h2 id="admin-offers-title">{it ? "Pubblica le offerte di un'enoteca" : "Publish a merchant's offers"}</h2>
        <p>{it ? "Incolla una newsletter o un listino: l'AI elenca vini e prezzi, tu controlli e pubblichi. I vini nuovi entrano nel catalogo condiviso." : "Paste a newsletter or price list: the AI lists wines and prices, you check and publish. New wines join the shared catalog."}</p>
      </header>

      <div className="admin-offers-source">
        <label>
          <span>{it ? "Mercato" : "Market"}</span>
          <select value={market} onChange={(event) => setMarket(event.target.value)}>
            {MARKETS.map((code) => <option key={code} value={code}>{code}</option>)}
          </select>
        </label>
        <label>
          <span>{it ? "Enoteca" : "Merchant"}</span>
          <input value={merchant} maxLength={160} onChange={(event) => setMerchant(event.target.value)} />
        </label>
        <label>
          <span>{it ? "Validità predefinita" : "Default end date"}</span>
          <input type="date" value={validUntil} onChange={(event) => setValidUntil(event.target.value)} />
        </label>
        <label className="admin-offers-text">
          <span>{it ? "Testo dell'offerta" : "Offer text"}</span>
          <textarea rows={7} maxLength={8000} value={text} onChange={(event) => setText(event.target.value)} />
        </label>
        <button type="button" className="secondary" disabled={Boolean(busy) || text.trim().length < 10} onClick={() => void read()}>
          <ButtonBusyContent busy={busy === "read"} idleLabel={it ? "Leggi con AI" : "Read with AI"} busyLabel={it ? "Lettura in corso…" : "Reading…"} ai />
        </button>
      </div>

      {warnings.length ? <ul className="admin-offers-warnings">{warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul> : null}

      {rows.length ? (
        <div className="admin-offers-review">
          <h3>{it ? `Da controllare: ${rows.length} vini` : `To check: ${rows.length} wines`}</h3>
          <ol>
            {rows.map((row) => (
              <li key={row.key} className={rowReady(row) ? "" : "is-incomplete"}>
                <div className="admin-offers-row-fields">
                  {([
                    ["producer", it ? "Produttore" : "Producer"],
                    ["name", it ? "Vino" : "Wine"],
                    ["vintage", it ? "Annata" : "Vintage"],
                    ["format", it ? "Formato" : "Format"],
                    ["type", it ? "Tipologia" : "Type"],
                    ["region", it ? "Regione" : "Region"],
                    ["appellation", it ? "Denominazione" : "Appellation"],
                    ["country", it ? "Paese" : "Country"],
                    ["price", it ? "Prezzo" : "Price"],
                    ["currency", it ? "Valuta" : "Currency"],
                    ["valid_until", it ? "Fino al" : "Until"],
                    ["url", "Link"],
                  ] as Array<[keyof Row, string]>).map(([field, label]) => (
                    <label key={field} className={`field-${field}`}>
                      <span>{label}</span>
                      <input
                        type={field === "price" ? "number" : field === "valid_until" ? "date" : "text"}
                        step={field === "price" ? "0.01" : undefined}
                        value={row[field]}
                        onChange={(event) => update(row.key, field, field === "currency" ? event.target.value.toUpperCase() : event.target.value)}
                      />
                    </label>
                  ))}
                </div>
                <div className="admin-offers-row-foot">
                  {!rowReady(row) ? <small>{it ? "Mancano produttore, annata, prezzo, valuta o data." : "Producer, vintage, price, currency or date missing."}</small> : <small>{offerMoney(row.price, row.currency, locale)}</small>}
                  <button type="button" className="secondary compact" onClick={() => setRows((current) => current.filter((item) => item.key !== row.key))}>{it ? "Escludi" : "Leave out"}</button>
                </div>
              </li>
            ))}
          </ol>
          <button type="button" disabled={Boolean(busy) || !readyCount || !merchant.trim()} onClick={() => void publish()}>
            {busy === "publish" ? (it ? "Pubblicazione…" : "Publishing…") : (it ? `Pubblica ${readyCount} offerte in ${market}` : `Publish ${readyCount} offers in ${market}`)}
          </button>
        </div>
      ) : null}

      {message ? <p className="admin-offers-message" role="status">{message}</p> : null}
      {error ? <p className="admin-offers-error" role="alert">{error}</p> : null}

      <div className="admin-offers-enrichment">
        <h3>{it ? "Catalogo dei vini in offerta" : "Catalog of the wines on offer"}</h3>
        {enrichment ? (
          <>
            <dl>
              <div><dt>{it ? "Vini in offerta" : "Wines on offer"}</dt><dd>{enrichment.wines}</dd></div>
              <div><dt>{it ? "Nel catalogo" : "In the catalog"}</dt><dd>{enrichment.in_catalog}</dd></div>
              <div><dt>{it ? "Senza uve o paese" : "Without grapes or country"}</dt><dd>{enrichment.missing_grapes_or_country}</dd></div>
              <div><dt>{it ? "Senza profilo sensoriale" : "Without sensory profile"}</dt><dd>{enrichment.missing_sensory_profile}</dd></div>
            </dl>
            <p>{it ? "Prima completa uve e origine (ricerca web con fonti), poi calcola i profili: l'affinità di ogni utente si basa su di essi." : "First complete grapes and origin (web research with sources), then estimate profiles: everyone's affinity relies on them."}</p>
            <div className="admin-offers-enrichment-actions">
              <label>
                <span>{it ? "Budget (USD)" : "Budget (USD)"}</span>
                <input type="number" min="1" max="100" step="1" value={budget} onChange={(event) => setBudget(event.target.value)} />
              </label>
              <button type="button" className="secondary compact" disabled={Boolean(busy) || enrichment.completion_running || !enrichment.missing_grapes_or_country} onClick={() => void run("catalog", async () => {
                await api("/api/v1/admin/wine-offers/enrichment/catalog", { method: "POST", body: JSON.stringify({ limit: 200, budget_usd: Number(budget) || 5, retry_not_found: false }) });
                setMessage(it ? "Ricerca di uve e origine avviata." : "Grapes and origin research started.");
                await reload();
              })}>
                {enrichment.completion_running ? (it ? "Ricerca in corso…" : "Research running…") : (it ? "1. Completa uve e origine" : "1. Complete grapes and origin")}
              </button>
              <button type="button" className="secondary compact" disabled={Boolean(busy) || !enrichment.missing_sensory_profile} onClick={() => void run("sensory", async () => {
                const result = await api<{ total: number }>("/api/v1/admin/wine-offers/enrichment/sensory", { method: "POST" });
                setMessage(it ? `Calcolo avviato per ${result.total} profili sensoriali.` : `Started estimating ${result.total} sensory profiles.`);
                await reload();
              })}>
                {it ? "2. Calcola profili sensoriali" : "2. Estimate sensory profiles"}
              </button>
              <button type="button" className="secondary compact" disabled={Boolean(busy)} onClick={() => void reload()}>{it ? "Aggiorna" : "Refresh"}</button>
            </div>
          </>
        ) : <p>{it ? "Stato non disponibile." : "Status unavailable."}</p>}
      </div>

      <div className="admin-offers-published">
        <h3>{it ? `Offerte attive (${published.length})` : `Active offers (${published.length})`}</h3>
        {published.length ? (
          <ul>
            {published.map((offer) => (
              <li key={offer.id}>
                <div>
                  <strong>{[offer.producer, offer.name, offer.vintage].filter(Boolean).join(" · ")}</strong>
                  <small>{[offer.merchant_name, offer.market_country, it ? `fino al ${formatDisplayDate(offer.valid_until)}` : `until ${formatDisplayDate(offer.valid_until)}`, offer.source === "curated" ? (it ? "Selezione Vinaris" : "Vinaris selection") : (it ? "Community" : "Community")].join(" · ")}</small>
                </div>
                <span>{offerMoney(offer.price, offer.currency, locale)}</span>
                <button type="button" className="danger compact" disabled={Boolean(busy)} onClick={() => void run(`delete-${offer.id}`, async () => {
                  await api(`/api/v1/admin/wine-offers/${offer.id}`, { method: "DELETE" });
                  await reload();
                })}>{it ? "Elimina" : "Delete"}</button>
              </li>
            ))}
          </ul>
        ) : <p>{it ? "Nessuna offerta attiva." : "No active offers."}</p>}
      </div>
    </section>
  );
}
