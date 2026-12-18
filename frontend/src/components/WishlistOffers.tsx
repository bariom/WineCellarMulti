import { useEffect, useState } from "react";
import type { Locale, WineOffer, WineOfferExtraction, WishlistItem, WishlistOpportunity } from "../types";
import { api } from "../services/api";
import { ButtonBusyContent } from "./AppUi";
import LocalizedDateInput from "./LocalizedDateInput";
import { formatDisplayDate, formatMoney } from "./panelSupport";
import { localizeCountry } from "../domain/places";
import "./WishlistOffers.css";

type Reason = WishlistOpportunity["reasons"][number];

/** A price with cents only when it has them. */
export function offerMoney(value: string | number, currency: string, locale: Locale) {
  const cents = Math.round(Number(value) * 100) % 100 !== 0;
  return formatMoney(value, currency, locale, cents ? 2 : 0, cents ? 2 : 0);
}

/** "IVA incl." / "IVA escl." for a price, or nothing when the offer did not say. */
export function vatLabel(vatIncluded: boolean | null | undefined, locale: Locale) {
  if (vatIncluded == null) return "";
  const it = locale === "it";
  return vatIncluded ? (it ? "IVA incl." : "VAT incl.") : (it ? "IVA escl." : "VAT excl.");
}

export const VINARIS_CONTACT = "info@vinaris.app";

/** A mail to Vinaris about a special offer: the offer's name as subject, a message to edit. */
export function specialOfferMail(
  wine: { name: string; producer: string; vintage: string; format?: string },
  offer: { price: string | number; currency: string; vat_included?: boolean | null },
  locale: Locale,
) {
  const it = locale === "it";
  const title = [wine.producer, wine.name, wine.vintage, wine.format].filter(Boolean).join(" ");
  const vat = vatLabel(offer.vat_included, locale);
  const price = `${offerMoney(offer.price, offer.currency, locale)}${vat ? ` (${vat})` : ""}`;
  const subject = it ? `Offerta speciale: ${title}` : `Special offer: ${title}`;
  const body = it
    ? `Buongiorno,

vorrei usufruire dell'offerta speciale vista su Vinaris:
${title} a ${price} la bottiglia.

Numero di bottiglie:
Indirizzo di consegna o ritiro:
Telefono (facoltativo):

Resto in attesa delle istruzioni per procedere.

Cordiali saluti
`
    : `Hello,

I would like to take up the special offer I saw on Vinaris:
${title} at ${price} per bottle.

Number of bottles:
Delivery or pick-up address:
Phone (optional):

I look forward to your instructions.

Kind regards
`;
  return `mailto:${VINARIS_CONTACT}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

type VatChoice = "" | "yes" | "no";
export const vatChoice = (value: boolean | null | undefined): VatChoice => (value == null ? "" : value ? "yes" : "no");
export const vatFromChoice = (choice: string): boolean | null => (choice === "" ? null : choice === "yes");

/** One line that says why a price is, or is not, an opportunity. */
export function opportunityReasonText(reason: Reason, locale: Locale) {
  const it = locale === "it";
  const pct = reason.pct ?? 0;
  switch (reason.code) {
    case "below_target": return pct ? (it ? `${pct}% sotto il tuo prezzo massimo` : `${pct}% under your maximum price`) : (it ? "Al tuo prezzo massimo" : "At your maximum price");
    case "above_target": return it ? `${pct}% sopra il tuo prezzo massimo` : `${pct}% over your maximum price`;
    case "below_market": return it ? `${pct}% sotto la stima di mercato` : `${pct}% under the market estimate`;
    case "above_market": return it ? `${pct}% sopra la stima di mercato` : `${pct}% over the market estimate`;
    case "taste_match": return it ? `In linea con il tuo gusto (${pct}%)` : `Matches your taste (${pct}%)`;
    case "taste_conflict": return it ? "Poco in linea con il tuo gusto" : "Not quite your taste";
    case "already_owned": {
      const count = Number(reason.value || 0);
      return it ? `Ne hai già ${count} ${count === 1 ? "bottiglia" : "bottiglie"} in cantina` : `You already have ${count} ${count === 1 ? "bottle" : "bottles"} in the cellar`;
    }
    case "new_region": return it ? `Porta in cantina una regione che non hai: ${reason.value}` : `Brings a region you don't have yet: ${reason.value}`;
    default: return "";
  }
}

const positive = new Set(["below_target", "below_market", "taste_match", "new_region"]);

/**
 * Where the offer sits between the market estimate and the user's maximum: cheaper is
 * further left. Markers only on the track; their prices are in the legend so labels never collide.
 */
function PriceScale({ price, market, target, currency, locale }: { price: number; market: number; target: number; currency: string; locale: Locale }) {
  const it = locale === "it";
  const points = [
    { key: "offer", value: price, label: it ? "Offerta" : "Offer" },
    ...(market > 0 ? [{ key: "market", value: market, label: it ? "Mercato" : "Market" }] : []),
    ...(target > 0 ? [{ key: "target", value: target, label: it ? "Tuo massimo" : "Your maximum" }] : []),
  ];
  if (points.length < 2) return null;
  const values = points.map((point) => point.value);
  const low = Math.min(...values) * 0.85;
  const high = Math.max(...values) * 1.1;
  const at = (value: number) => `${((value - low) / (high - low)) * 100}%`;
  return (
    <div className="offer-scale" role="img" aria-label={points.map((point) => `${point.label} ${offerMoney(point.value, currency, locale)}`).join(", ")}>
      <div className="offer-scale-track" aria-hidden="true">
        {points.map((point) => <span key={point.key} className={`offer-scale-mark is-${point.key}`} style={{ left: at(point.value) }} />)}
      </div>
      <div className="offer-scale-ends" aria-hidden="true"><span>{it ? "Più conveniente" : "Better value"}</span><span>{it ? "Più caro" : "Pricier"}</span></div>
      <ul className="offer-scale-legend" aria-hidden="true">
        {points.map((point) => <li key={point.key} className={`is-${point.key}`}><i />{point.label}<b>{offerMoney(point.value, currency, locale)}</b></li>)}
      </ul>
    </div>
  );
}

function isoInDays(days: number) {
  const date = new Date();
  date.setDate(date.getDate() + days);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

type Draft = { price: string; currency: string; merchant_name: string; url: string; valid_until: string; shared: boolean; vat: VatChoice };

/** Offers on a wishlist wine: the best one as an opportunity, the list, and a form to report one. */
export default function WishlistOffers({
  item,
  opportunity,
  canWrite,
  canUseAi = false,
  marketCountry,
  locale,
  onChanged,
  marketCheck = null,
  onShowSources,
  onCheckMarket,
  checkingMarket = false,
}: {
  item: WishlistItem;
  opportunity: WishlistOpportunity | null;
  canWrite: boolean;
  canUseAi?: boolean;
  marketCountry: string;
  locale: Locale;
  onChanged: () => void;
  /** The AI market research on this wine, when it has run: when, and its verdict if still current. */
  marketCheck?: { checkedAt: string; verdict: string } | null;
  onShowSources?: () => void;
  /** Absent when AI cannot run for this user. */
  onCheckMarket?: () => void;
  checkingMarket?: boolean;
}) {
  const it = locale === "it";
  const [offers, setOffers] = useState<WineOffer[]>([]);
  const [formOpen, setFormOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const emptyDraft = (): Draft => ({ price: "", merchant_name: item.merchant || "", url: "", valid_until: isoInDays(14), shared: true, currency: item.currency, vat: "" });
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [pasted, setPasted] = useState("");
  const [reading, setReading] = useState(false);
  const [readNotes, setReadNotes] = useState<string[]>([]);
  const identified = Boolean(item.producer.trim() && item.vintage.trim());

  async function load() {
    try {
      const next = await api<WineOffer[]>(`/api/v1/wishlist/${item.id}/offers`);
      setOffers(Array.isArray(next) ? next : []);
    } catch {
      setOffers([]);
    }
  }

  useEffect(() => {
    setFormOpen(false);
    setError("");
    setDraft(emptyDraft());
    setPasted("");
    setReadNotes([]);
    if (identified) void load();
    else setOffers([]);
    // Reload when another wine is opened or its identity changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item.id, item.producer, item.vintage, item.format]);

  async function run(action: () => Promise<unknown>) {
    setBusy(true);
    setError("");
    try {
      await action();
      await load();
      onChanged();
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : it ? "Operazione non riuscita" : "Something went wrong");
    } finally {
      setBusy(false);
    }
  }

  function submit(event: React.FormEvent) {
    event.preventDefault();
    void run(async () => {
      await api<WineOffer>(`/api/v1/wishlist/${item.id}/offers`, {
        method: "POST",
        body: JSON.stringify({ price: Number(draft.price), currency: draft.currency, merchant_name: draft.merchant_name, url: draft.url.trim(), valid_until: draft.valid_until, shared: draft.shared, vat_included: vatFromChoice(draft.vat) }),
      });
      closeForm();
    });
  }

  function closeForm() {
    setFormOpen(false);
    setDraft(emptyDraft());
    setPasted("");
    setReadNotes([]);
  }

  /** The AI reads the pasted offer and fills what it found; the user checks and saves. */
  async function readPasted() {
    setReading(true);
    setError("");
    setReadNotes([]);
    try {
      const read = await api<WineOfferExtraction>(`/api/v1/wishlist/${item.id}/offers/extract`, {
        method: "POST",
        body: JSON.stringify({ text: pasted, locale }),
      });
      setDraft((current) => ({
        ...current,
        price: read.price ? String(Number(read.price)) : current.price,
        currency: read.currency || current.currency,
        merchant_name: read.merchant_name || current.merchant_name,
        url: read.url || current.url,
        valid_until: read.valid_until || current.valid_until,
        vat: read.vat_included == null ? current.vat : vatChoice(read.vat_included),
      }));
      const notes: string[] = [];
      if (read.same_wine === "no") notes.push(it ? "Sembra un'offerta per un altro vino, annata o formato: controlla prima di salvare." : "This looks like an offer for another wine, vintage or format: check before saving.");
      else if (read.same_wine === "unsure") notes.push(it ? "Verifica che l'offerta sia proprio per questo vino." : "Check that the offer is for this very wine.");
      if (!read.price) notes.push(it ? "Prezzo non trovato: inseriscilo a mano." : "Price not found: enter it by hand.");
      if (!read.valid_until) notes.push(it ? "Scadenza non indicata: resta quella proposta, modificala se serve." : "No end date stated: the suggested one stays, change it if needed.");
      if (read.currency && read.currency !== item.currency) notes.push(it ? `Prezzo in ${read.currency}: le occasioni si confrontano solo con i prezzi in ${item.currency}.` : `Price in ${read.currency}: opportunities compare only prices in ${item.currency}.`);
      setReadNotes([...notes, ...read.warnings]);
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : it ? "Non sono riuscito a leggere l'offerta" : "Could not read the offer");
    } finally {
      setReading(false);
    }
  }

  const reasons = opportunity?.reasons.filter((reason) => opportunityReasonText(reason, locale)) || [];
  const marketPct = opportunity?.reasons.find((reason) => reason.code === "below_market")?.pct ?? null;
  // The scale compares like with like: a market estimate in another currency is left out.
  const marketValue = opportunity && (item.ai_market_price_currency || item.currency) === opportunity.currency ? Number(item.ai_market_price) || 0 : 0;
  return (
    <section className={`wishlist-offers${opportunity?.is_opportunity ? " is-opportunity" : ""}`} aria-label={it ? "Offerte" : "Offers"}>
      <div className="wishlist-offers-head">
        <div>
          <span className="wishlist-offers-eyebrow">{opportunity ? (it ? "Analisi dell'offerta" : "Offer analysis") : (it ? "Offerte" : "Offers")}</span>
          <h3>
            {opportunity?.is_opportunity ? <span className="offer-seal" aria-hidden="true">★</span> : null}
            {opportunity?.is_opportunity ? (it ? "È un'occasione" : "It's an opportunity") : opportunity ? (it ? "Da valutare" : "Worth a closer look") : (it ? "Prezzi segnalati" : "Reported prices")}
          </h3>
          {opportunity?.merchant_name ? <span className="wishlist-offers-merchant">{opportunity.merchant_name}</span> : null}
        </div>
        {opportunity ? (
          <div className="wishlist-offers-best">
            <small>{it ? "Miglior prezzo" : "Best price"}</small>
            <strong>{offerMoney(opportunity.price, opportunity.currency, locale)}</strong>
            {marketPct ? <span className="offer-saving">−{marketPct}% {it ? "sul mercato" : "vs market"}</span> : null}
          </div>
        ) : null}
      </div>

      {opportunity ? <PriceScale price={Number(opportunity.price)} market={marketValue} target={Number(item.target_price) || 0} currency={opportunity.currency} locale={locale} /> : null}

      {reasons.length ? <span className="offer-section-label">{it ? "Calcolato da Vinaris sui tuoi dati" : "Worked out by Vinaris from your data"}</span> : null}
      {reasons.length ? (
        <ul className="wishlist-offers-reasons">
          {reasons.map((reason) => (
            <li key={reason.code} className={positive.has(reason.code) ? "is-good" : "is-watch"}>{opportunityReasonText(reason, locale)}</li>
          ))}
        </ul>
      ) : null}

      {marketCheck || (onCheckMarket && identified) ? (
        <div className="offer-ai-check">
          <div className="offer-ai-check-head">
            <span className="offer-section-label">{it ? "Ricerca di mercato AI" : "AI market research"}</span>
            {marketCheck ? (
              <small>
                {[
                  it ? "Prezzi trovati sul web" : "Prices found on the web",
                  marketCheck.checkedAt ? formatDisplayDate(marketCheck.checkedAt) : "",
                  item.ai_market_price_market_country ? localizeCountry(item.ai_market_price_market_country, locale) : "",
                ].filter(Boolean).join(" · ")}
              </small>
            ) : null}
          </div>
          {marketCheck ? (
            <>
              <p className="offer-ai-estimate">
                <span>{it ? "Stima di mercato" : "Market estimate"}</span>
                <strong>{offerMoney(item.ai_market_price, item.ai_market_price_currency || item.currency, locale)}</strong>
              </p>
              {marketCheck.verdict ? <p className="offer-ai-verdict">{marketCheck.verdict}</p> : null}
            </>
          ) : (
            <p className="offer-ai-verdict">{it ? "L'AI cerca i prezzi di questo vino nei negozi online e li confronta con l'offerta." : "AI looks up this wine's prices in online shops and compares them with the offer."}</p>
          )}
          <div className="offer-ai-actions">
            {onShowSources ? <button type="button" className="secondary compact" onClick={onShowSources}>{it ? "Vedi le fonti" : "See the sources"}</button> : null}
            {onCheckMarket ? (
              <button type="button" className="secondary compact" disabled={checkingMarket} onClick={onCheckMarket}>
                <ButtonBusyContent busy={checkingMarket} idleLabel={marketCheck ? (it ? "Aggiorna" : "Refresh") : (it ? "Confronta col mercato" : "Compare with the market")} busyLabel={it ? "Ricerca in corso…" : "Searching…"} ai />
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {offers.length ? (
        <ul className="wishlist-offers-list">
          {offers.map((offer) => (
            <li key={offer.id}>
              <div className="wishlist-offer-price">
                {offerMoney(offer.price, offer.currency, locale)}
                {vatLabel(offer.vat_included, locale) ? <small className="offer-vat" data-included={String(offer.vat_included)}>{vatLabel(offer.vat_included, locale)}</small> : null}
              </div>
              <div className="wishlist-offer-where">
                {offer.special ? (
                  <a className="offer-special-contact" href={specialOfferMail({ name: item.name, producer: item.producer, vintage: item.vintage, format: item.format }, offer, locale)}>
                    {it ? "Contattaci per usufruire di questa offerta" : "Contact us to take up this offer"}
                  </a>
                ) : offer.url ? <a href={offer.url} target="_blank" rel="noopener noreferrer nofollow">{offer.merchant_name}</a> : <span>{offer.merchant_name}</span>}
                <small>
                  {offer.special ? (it ? "Offerta speciale Vinaris · " : "Vinaris special offer · ") : null}
                  {it ? `Valida fino al ${formatDisplayDate(offer.valid_until)}` : `Valid until ${formatDisplayDate(offer.valid_until)}`}
                  {" · "}
                  {offer.mine ? (offer.shared ? (it ? "segnalata da te, condivisa" : "reported by you, shared") : (it ? "solo per te" : "only for you")) : (it ? "dalla community" : "from the community")}
                </small>
              </div>
              {canWrite ? (
                offer.mine ? (
                  <button type="button" className="secondary compact" disabled={busy} onClick={() => void run(() => api(`/api/v1/wine-offers/${offer.id}`, { method: "DELETE" }))}>
                    {it ? "Rimuovi" : "Remove"}
                  </button>
                ) : (
                  <button type="button" className="secondary compact" disabled={busy} onClick={() => void run(() => api(`/api/v1/wine-offers/${offer.id}/sold-out`, { method: "POST" }))}>
                    {it ? "Esaurita" : "Sold out"}
                  </button>
                )
              ) : null}
            </li>
          ))}
        </ul>
      ) : identified ? (
        <p className="wishlist-offers-empty">{it ? "Vinaris non conosce offerte in corso per questo vino. Se lo vedi in vendita, segnalalo: aiuti anche gli altri appassionati." : "Vinaris knows of no current offers for this wine. If you see it for sale, report it: it helps other enthusiasts too."}</p>
      ) : (
        <p className="wishlist-offers-empty">{it ? "Aggiungi produttore e annata per vedere e segnalare le offerte su questo vino." : "Add the producer and vintage to see and report offers on this wine."}</p>
      )}

      {identified && !marketCountry ? (
        <p className="wishlist-offers-note">{it ? "Scegli il tuo paese nelle impostazioni per vedere le offerte della community." : "Choose your country in settings to see community offers."}</p>
      ) : null}

      {identified && canWrite ? (
        formOpen ? (
          <form className="wishlist-offers-form" onSubmit={submit}>
            {canUseAi ? (
              <div className="wishlist-offers-paste">
                <label>
                  <span>{it ? "Incolla il testo dell'offerta (newsletter, pagina web, messaggio)" : "Paste the offer text (newsletter, web page, message)"}</span>
                  <textarea rows={4} maxLength={8000} value={pasted} onChange={(event) => setPasted(event.target.value)} disabled={busy || reading} />
                </label>
                <button type="button" className="secondary compact" disabled={busy || reading || pasted.trim().length < 10} onClick={() => void readPasted()}>
                  <ButtonBusyContent busy={reading} idleLabel={it ? "Compila con AI" : "Fill with AI"} busyLabel={it ? "Lettura in corso…" : "Reading…"} ai />
                </button>
                {readNotes.length ? (
                  <ul className="wishlist-offers-read-notes" aria-live="polite">
                    {readNotes.map((note) => <li key={note}>{note}</li>)}
                  </ul>
                ) : null}
              </div>
            ) : null}
            <div className="wishlist-offers-fields">
              <label>
                <span>{it ? `Prezzo (${draft.currency})` : `Price (${draft.currency})`}</span>
                <input type="number" inputMode="decimal" min="0.01" step="0.01" required value={draft.price} onChange={(event) => setDraft({ ...draft, price: event.target.value })} disabled={busy} />
              </label>
              <label>
                <span>{it ? "IVA" : "VAT"}</span>
                <select value={draft.vat} onChange={(event) => setDraft({ ...draft, vat: event.target.value as VatChoice })} disabled={busy}>
                  <option value="">{it ? "Non indicata" : "Not stated"}</option>
                  <option value="yes">{it ? "Inclusa nel prezzo" : "Included in the price"}</option>
                  <option value="no">{it ? "Esclusa dal prezzo" : "Excluded from the price"}</option>
                </select>
              </label>
              <label>
                <span>{it ? "Enoteca o negozio" : "Merchant"}</span>
                <input required maxLength={160} value={draft.merchant_name} onChange={(event) => setDraft({ ...draft, merchant_name: event.target.value })} disabled={busy} />
              </label>
              <label>
                <span>{it ? "Valida fino al" : "Valid until"}</span>
                <LocalizedDateInput value={draft.valid_until} onChange={(valid_until) => setDraft({ ...draft, valid_until })} locale={locale} disabled={busy} />
              </label>
              <label>
                <span>{it ? "Link (facoltativo)" : "Link (optional)"}</span>
                <input type="url" inputMode="url" maxLength={500} placeholder="https://" value={draft.url} onChange={(event) => setDraft({ ...draft, url: event.target.value })} disabled={busy} />
              </label>
            </div>
            <label className="wishlist-offers-share">
              <input type="checkbox" checked={draft.shared} onChange={(event) => setDraft({ ...draft, shared: event.target.checked })} disabled={busy} />
              <span>{it ? "Condividi in forma anonima con gli utenti Vinaris del tuo paese" : "Share anonymously with Vinaris users in your country"}</span>
            </label>
            <div className="wishlist-offers-actions">
              <button type="button" className="secondary compact" disabled={busy} onClick={closeForm}>{it ? "Annulla" : "Cancel"}</button>
              <button type="submit" className="compact" disabled={busy || !draft.price || !draft.merchant_name.trim() || !draft.valid_until}>{it ? "Salva offerta" : "Save offer"}</button>
            </div>
          </form>
        ) : (
          <button type="button" className="secondary compact wishlist-offers-add" onClick={() => setFormOpen(true)}>{it ? "Segnala un'offerta" : "Report an offer"}</button>
        )
      ) : null}
      {error ? <p className="wishlist-offers-error" role="alert">{error}</p> : null}
    </section>
  );
}
