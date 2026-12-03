import { useEffect, useMemo, useState } from "react";
import { CellarHomeBackdrop } from "../components/CellarHomeBackdrop";
import { AppIcon } from "../components/AppIcon";
import { KeyPositionBottleVisual } from "../components/KeyPositionCardParts";
import { formatDisplayDate, wineTone } from "../components/panelSupport";
import { offerMoney, specialOfferMail, vatLabel } from "../components/WishlistOffers";
import { localizeCountry, localizeRegion } from "../domain/places";
import { valuationMarketLabel } from "../domain/valuationMarket";
import { api } from "../services/api";
import type { Locale, MarketOfferGroup, WineTone, WishlistList } from "../types";
import "./MarketOffersView.css";

type SortKey = "affinity" | "price" | "ending";

const COUNTRY_NAMES: Record<string, { it: string; en: string }> = {
  CH: { it: "Svizzera", en: "Switzerland" },
  IT: { it: "Italia", en: "Italy" },
  FR: { it: "Francia", en: "France" },
  DE: { it: "Germania", en: "Germany" },
  AT: { it: "Austria", en: "Austria" },
};

const TONE_LABELS: Record<WineTone, { it: string; en: string }> = {
  red: { it: "Rossi", en: "Reds" },
  white: { it: "Bianchi", en: "Whites" },
  sparkling: { it: "Bollicine", en: "Sparkling" },
  rose: { it: "Rosati", en: "Rosés" },
  sweet: { it: "Dolci", en: "Sweet" },
  other: { it: "Altri", en: "Others" },
};

/** The affinity of a wine to the viewer's taste, in words a buyer reads at a glance. */
export function affinityLabel(score: number | null, confidence: number, locale: Locale) {
  const it = locale === "it";
  if (score === null || confidence < 0.15) return it ? "Affinità non ancora stimabile" : "Affinity not yet known";
  if (score >= 0.8) return it ? "Molto nel tuo stile" : "Very much your style";
  if (score >= 0.65) return it ? "Nel tuo stile" : "Your style";
  if (score >= 0.45) return it ? "Da scoprire" : "Worth discovering";
  return it ? "Lontano dal tuo gusto" : "Far from your taste";
}

function affinityValue(group: MarketOfferGroup) {
  const { score, confidence } = group.taste;
  return score === null || confidence < 0.15 ? -1 : score;
}

/** Current offers on the viewer's market, with the affinity of each wine to their taste. */
export default function MarketOffersView({
  locale,
  marketCountry,
  canWrite,
  onWishlistChanged,
  onOpenSettings,
  onOpenTasteProfile,
  wishlistLists = [],
  canShowPhotos = true,
}: {
  locale: Locale;
  marketCountry: string;
  canWrite: boolean;
  wishlistLists?: WishlistList[];
  /** Bottle photos of the shared library need the photo permission, like elsewhere. */
  canShowPhotos?: boolean;
  onWishlistChanged: () => void;
  onOpenSettings: () => void;
  onOpenTasteProfile?: () => void;
}) {
  const it = locale === "it";
  const [groups, setGroups] = useState<MarketOfferGroup[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [sort, setSort] = useState<SortKey>("affinity");
  const [tone, setTone] = useState<WineTone | "all">("all");
  const [query, setQuery] = useState("");
  const [adding, setAdding] = useState("");
  const [choosing, setChoosing] = useState("");
  const [added, setAdded] = useState<Set<string>>(new Set());
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const country = COUNTRY_NAMES[marketCountry]?.[locale] || marketCountry;

  useEffect(() => {
    let cancelled = false;
    setFailed(false);
    api<MarketOfferGroup[]>("/api/v1/wine-offers/market")
      .then((next) => {
        if (cancelled) return;
        const loaded = Array.isArray(next) ? next : [];
        setGroups(loaded);
        // Without any known affinity, sorting by it would silently sort by price: say so instead.
        setSort(loaded.length && loaded.every((group) => affinityValue(group) < 0) ? "price" : "affinity");
      })
      .catch(() => { if (!cancelled) { setGroups([]); setFailed(true); } });
    return () => { cancelled = true; };
  }, [marketCountry]);

  const tones = useMemo(() => {
    const present = new Set((groups || []).map((group) => wineTone(group.wine.type)));
    return (Object.keys(TONE_LABELS) as WineTone[]).filter((key) => present.has(key));
  }, [groups]);

  const tasteUnknown = Boolean(groups?.length) && (groups || []).every((group) => affinityValue(group) < 0);

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return (groups || [])
      .filter((group) => tone === "all" || wineTone(group.wine.type) === tone)
      .filter((group) => !needle || [group.wine.name, group.wine.producer, group.wine.region, group.wine.appellation, group.offers[0]?.merchant_name].join(" ").toLowerCase().includes(needle))
      .sort((first, second) => {
        if (sort === "price") return Number(first.offers[0].price) - Number(second.offers[0].price);
        if (sort === "ending") return first.offers[0].valid_until.localeCompare(second.offers[0].valid_until);
        return affinityValue(second) - affinityValue(first) || Number(first.offers[0].price) - Number(second.offers[0].price);
      });
  }, [groups, tone, query, sort]);

  async function addToWishlist(group: MarketOfferGroup, listId?: string) {
    const best = group.offers[0];
    setAdding(group.wine.identity_id);
    try {
      await api("/api/v1/wishlist", {
        method: "POST",
        body: JSON.stringify({
          ...(listId ? { wishlist_list_id: listId } : {}),
          name: group.wine.name,
          producer: group.wine.producer,
          vintage: group.wine.vintage,
          format: group.wine.format,
          type: group.wine.type,
          region: group.wine.region,
          appellation: group.wine.appellation,
          country: group.wine.country,
          currency: best.currency,
          // Added for this price: it becomes the maximum the user wants to pay, editable later.
          target_price: Number(best.price),
          merchant: best.merchant_name,
        }),
      });
      setAdded((current) => new Set(current).add(group.wine.identity_id));
      setChoosing("");
      onWishlistChanged();
    } finally {
      setAdding("");
    }
  }

  const toggleExpanded = (id: string) => setExpanded((current) => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  return (
    <section className="market-offers-view" aria-labelledby="market-offers-title">
      <header className="market-offers-hero">
        <CellarHomeBackdrop />
        <span className="market-offers-kicker">{it ? "Offerte sul mercato" : "Offers on the market"}</span>
        <h1 id="market-offers-title">{it ? "Offerte in corso" : "Current offers"}</h1>
        <p>
          {marketCountry
            ? (it ? `I prezzi segnalati dalle enoteche in ${country} e dalla community Vinaris, con l'affinità di ogni vino al tuo gusto.` : `Prices reported by merchants in ${country} and by the Vinaris community, with each wine's affinity to your taste.`)
            : (it ? "I prezzi segnalati dalle enoteche e dalla community Vinaris, con l'affinità di ogni vino al tuo gusto." : "Prices reported by merchants and by the Vinaris community, with each wine's affinity to your taste.")}
        </p>
        {groups?.length ? <small>{it ? `${groups.length} ${groups.length === 1 ? "vino in offerta" : "vini in offerta"}` : `${groups.length} ${groups.length === 1 ? "wine on offer" : "wines on offer"}`}</small> : null}
      </header>

      {!marketCountry ? (
        <div className="market-offers-empty">
          <strong>{it ? "Scegli il tuo paese" : "Choose your country"}</strong>
          <p>{it ? "Le offerte dipendono dal mercato: indica dove acquisti, nelle impostazioni del profilo." : "Offers depend on the market: tell us where you buy, in your profile settings."}</p>
          <button type="button" className="secondary compact" onClick={onOpenSettings}>{it ? "Apri le impostazioni" : "Open settings"}</button>
        </div>
      ) : null}

      {groups && groups.length ? (
        <div className="market-offers-controls">
          <label className="market-offers-search">
            <span>{it ? "Cerca" : "Search"}</span>
            <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={it ? "Vino, produttore, regione, enoteca" : "Wine, producer, region, merchant"} />
          </label>
          <label>
            <span>{it ? "Ordina" : "Sort"}</span>
            <select value={sort} onChange={(event) => setSort(event.target.value as SortKey)}>
              <option value="affinity">{it ? "Affinità con il tuo gusto" : "Affinity to your taste"}</option>
              <option value="price">{it ? "Prezzo" : "Price"}</option>
              <option value="ending">{it ? "In scadenza" : "Ending soon"}</option>
            </select>
          </label>
          {tones.length > 1 ? (
            <div className="market-offers-tones" role="group" aria-label={it ? "Tipologia" : "Type"}>
              <button type="button" className={tone === "all" ? "" : "secondary"} aria-pressed={tone === "all"} onClick={() => setTone("all")}>{it ? "Tutti" : "All"}</button>
              {tones.map((key) => (
                <button key={key} type="button" className={tone === key ? "" : "secondary"} aria-pressed={tone === key} onClick={() => setTone(key)}>{TONE_LABELS[key][locale]}</button>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      {tasteUnknown ? (
        <div className="market-offers-taste-hint" role="note">
          <div>
            <strong>{it ? "Il tuo gusto non è ancora profilato" : "Your taste is not profiled yet"}</strong>
            <p>{it ? "Registra e valuta qualche degustazione: Vinaris imparerà il tuo stile e ti dirà quanto ogni vino in offerta ti somiglia. Intanto le offerte sono ordinate per prezzo." : "Record and rate a few tastings: Vinaris will learn your style and tell you how close each wine on offer is to it. Meanwhile, offers are sorted by price."}</p>
          </div>
          {onOpenTasteProfile ? <button type="button" className="secondary compact" onClick={onOpenTasteProfile}>{it ? "Il mio profilo di gusto" : "My taste profile"}</button> : null}
        </div>
      ) : null}

      {groups === null ? <p className="market-offers-loading">{it ? "Caricamento delle offerte…" : "Loading offers…"}</p> : null}
      {groups && !groups.length && marketCountry ? (
        <div className="market-offers-empty">
          <strong>{failed ? (it ? "Offerte non disponibili" : "Offers unavailable") : (it ? "Nessuna offerta in corso" : "No current offers")}</strong>
          <p>{failed ? (it ? "Riprova tra poco." : "Try again shortly.") : (it ? "Quando un'enoteca o un appassionato segnala un'offerta, la trovi qui." : "When a merchant or an enthusiast reports an offer, you find it here.")}</p>
        </div>
      ) : null}

      <ul className="market-offers-list">
        {visible.map((group) => {
          const best = group.offers[0];
          const others = group.offers.slice(1);
          const id = group.wine.identity_id;
          const score = group.taste.score;
          const known = score !== null && group.taste.confidence >= 0.15;
          const inWishlist = group.in_wishlist || added.has(id);
          const origin = [localizeRegion(group.wine.region, locale), group.wine.appellation, localizeCountry(group.wine.country, locale)].filter(Boolean).join(" · ");
          const tone = wineTone(group.wine.type);
          const hasMainAction = Boolean(best.special || best.url);
          return (
            <li key={`${id}-${group.wine.format}`} className={`market-offer-card tone-${tone}${best.special ? " is-special" : ""}`}>
              {/* The wine: its bottle on a stage in the wine's colour, then who it is and how
                  close it is to the viewer's taste. */}
              <div className="market-offer-top">
                <div className={`market-offer-stage tone-${tone}`}>
                  <KeyPositionBottleVisual
                    photoUrl={canShowPhotos ? group.wine.photo_thumbnail_url || group.wine.photo_detail_url || "" : ""}
                    detailUrl={canShowPhotos ? group.wine.photo_detail_url || undefined : undefined}
                    sizes="110px"
                    tone={tone}
                  />
                </div>
                <div className="market-offer-wine">
                  <div className="market-offer-affinity" data-known={known}>
                    <span>{affinityLabel(score, group.taste.confidence, locale)}{known ? ` · ${Math.round((score || 0) * 100)}%` : ""}</span>
                    <div className="market-offer-affinity-meter" aria-hidden="true"><i style={{ width: `${known ? Math.round((score || 0) * 100) : 0}%` }} /></div>
                  </div>
                  <h2>{group.wine.name}</h2>
                  <p>{[group.wine.producer, group.wine.vintage, group.wine.format].filter(Boolean).join(" · ")}</p>
                  {origin ? <small>{origin}</small> : null}
                  <div className="market-offer-badges">
                    {best.special ? <span className="is-special">{it ? "Offerta speciale" : "Special offer"}</span> : best.curated ? <span className="is-curated">{it ? "Selezione Vinaris" : "Vinaris selection"}</span> : <span>{it ? "Dalla community" : "From the community"}</span>}
                    {inWishlist ? <span>{it ? "In wishlist" : "In wishlist"}</span> : null}
                    {group.cellar_bottles ? <span>{it ? `In cantina: ${group.cellar_bottles}` : `In cellar: ${group.cellar_bottles}`}</span> : null}
                  </div>
                </div>
                {/* Other merchants' prices stay with the wine, so the offer band lines up across cards. */}
                {others.length ? (
                  <div className="market-offer-others">
                    <button type="button" className="market-offer-others-toggle" aria-expanded={expanded.has(id)} onClick={() => toggleExpanded(id)}>
                      {it ? `${others.length} ${others.length === 1 ? "altra offerta" : "altre offerte"}` : `${others.length} more ${others.length === 1 ? "offer" : "offers"}`}
                    </button>
                    {expanded.has(id) ? (
                      <ul>
                        {others.map((offer) => (
                          <li key={offer.id}>
                            <strong>{offerMoney(offer.price, offer.currency, locale)}</strong>
                            {offer.special ? <a href={specialOfferMail(group.wine, offer, locale)}>{it ? "Offerta speciale: contattaci" : "Special offer: contact us"}</a> : offer.url ? <a href={offer.url} target="_blank" rel="noopener noreferrer nofollow">{offer.merchant_name}</a> : <span>{offer.merchant_name}</span>}
                            <small>{[vatLabel(offer.vat_included, locale), formatDisplayDate(offer.valid_until)].filter(Boolean).join(" · ")}</small>
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </div>
                ) : null}
              </div>
              {/* The offer itself: the price with its VAT, and where, in which market, until when. */}
              <div className="market-offer-deal">
                <div className="market-offer-price">
                  <strong>{offerMoney(best.price, best.currency, locale)}</strong>
                  {vatLabel(best.vat_included, locale) ? <small className="offer-vat" data-included={String(best.vat_included)}>{vatLabel(best.vat_included, locale)}</small> : null}
                </div>
                <div className="market-offer-where">
                  {best.special
                    ? <p className="market-offer-source">{it ? "Riservata Vinaris" : "Vinaris reserve"}</p>
                    : <p className="market-offer-source market-offer-merchant">{best.merchant_name}</p>}
                  <p className="market-offer-meta">
                    {best.market_country ? <span className="market-offer-market" title={it ? "Mercato dell'offerta" : "Market of the offer"}>{valuationMarketLabel(best.market_country, locale)}</span> : null}
                    <span>{it ? `fino al ${formatDisplayDate(best.valid_until)}` : `until ${formatDisplayDate(best.valid_until)}`}</span>
                  </p>
                </div>
              </div>
              {/* One row of actions: where the offer is taken (the merchant's page, or Vinaris
                  for a special offer), and the wishlist beside it. */}
              {canWrite && choosing === id && !inWishlist ? (
                <div className="market-offer-actions market-offer-list-choice" role="group" aria-label={it ? "In quale wishlist?" : "Which wishlist?"}>
                  <span>{it ? "In quale wishlist?" : "Which wishlist?"}</span>
                  {wishlistLists.map((list) => (
                    <button key={list.id} type="button" className="compact" disabled={adding === id} onClick={() => void addToWishlist(group, list.id)}>{list.name}</button>
                  ))}
                  <button type="button" className="secondary compact" onClick={() => setChoosing("")}>{it ? "Annulla" : "Cancel"}</button>
                </div>
              ) : canWrite || hasMainAction ? (
                <div className="market-offer-actions">
                  {best.special ? (
                    <a className="market-offer-go" href={specialOfferMail(group.wine, best, locale)} aria-label={it ? "Contattaci per usufruire di questa offerta" : "Contact us to take up this offer"}>
                      <span>{it ? "Richiedi a Vinaris" : "Ask Vinaris"}</span>
                      <b aria-hidden="true">✉</b>
                    </a>
                  ) : best.url ? (
                    <a className="market-offer-go" href={best.url} target="_blank" rel="noopener noreferrer nofollow" aria-label={it ? `Vai all'offerta su ${best.merchant_name}` : `Go to the offer at ${best.merchant_name}`}>
                      <span>{it ? "Vai all'offerta" : "Go to the offer"}</span>
                      <b aria-hidden="true">↗</b>
                    </a>
                  ) : null}
                  {canWrite ? (
                    <button
                      type="button"
                      className={`market-offer-save${hasMainAction || inWishlist ? " secondary" : ""}`}
                      disabled={inWishlist || adding === id}
                      aria-haspopup={wishlistLists.length > 1 ? "true" : undefined}
                      aria-label={inWishlist ? (it ? "Già in wishlist" : "Already in wishlist") : adding === id ? (it ? "Aggiunta…" : "Adding…") : (it ? "Aggiungi alla wishlist" : "Add to wishlist")}
                      onClick={() => { if (wishlistLists.length > 1) setChoosing(id); else void addToWishlist(group, wishlistLists[0]?.id); }}
                    >
                      <AppIcon name="wishlist" />
                      <span>{inWishlist ? (it ? "In wishlist" : "In wishlist") : adding === id ? (it ? "Aggiunta…" : "Adding…") : hasMainAction ? "Wishlist" : (it ? "Aggiungi alla wishlist" : "Add to wishlist")}</span>
                    </button>
                  ) : null}
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
      {groups && groups.length && !visible.length ? <p className="market-offers-loading">{it ? "Nessun vino corrisponde ai filtri." : "No wine matches the filters."}</p> : null}
    </section>
  );
}
