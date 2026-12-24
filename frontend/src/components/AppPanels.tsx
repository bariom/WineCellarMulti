import { confirmDialog } from "../utils/appDialog";
import PerceivedTraitsInput from "./PerceivedTraitsInput";
import { lazy, Suspense, useEffect, useId, useRef, useState } from "react";
import { ScrollControls, ScrollHint, useHorizontalScroll } from "./HorizontalScroll";
import { sourceMatchesMarket, valuationMarketLabel } from "../domain/valuationMarket";
import type { CSSProperties, Dispatch, FormEvent, ReactNode, SetStateAction } from "react";
import { AppIcon } from "./AppIcon";
import { AiActivity } from "./AiActivity";
import { useWineTint } from "./wineTint";
import { ButtonBusyContent, DetailField, LoadingState, RATING_HALF_STEPS, RatingInput, StarRating, TastingEnjoymentBadge, TastingEnjoymentInput, WineStatusBadge } from "./AppUi";
import { clipUiText, consumeDraftFromTastingEntry, emptyConsumeWineDraft, formatAiBudget, formatDisplayDate, formatGrape, formatMoney, formatUsd, grapesSvgIcon, readableLegacyAiText, wineTone } from "./panelSupport";
import { displayValue, reasoningEffortTranslationKey } from "../i18n";
import type { TranslationKey } from "../i18n";
import type { AiAuditLog, AiUsageBucket, ConsumeWineDraft, ContactSupportDraft, Locale, MarketViewContext, Session, TasteMatch, TasteMatchBatchResponse, TastingArchiveApiItem, TastingArchiveEntry, UserAdminStats, Wine, WineAiFeature, WineCompareAiResult, WineDraft, WinePhotoSuggestion, WineSalesHistory, WishlistDraft, WishlistItem, WishlistOpportunity, WishlistPortfolioStrategy } from "../types";
import type { WineSaleDraft } from "../types";
import { currentUserSharePct, formatBottleCount, formatPercentage, numberLocale, wineQuantityLabel } from "../domain/cellar";
import { rawNullableString, rawNumber, rawString } from "../services/offlineBackup";
import { api } from "../services/api";
import { tasteTraitLabel } from "../domain/tasteStrength";
import type { WineStockLot } from "../types";
import { WineLocationPicker, WinePlace, WineStorageSection, WineStrategySection } from "./StoragePanels";
import { slotLabel } from "./CellarRack";
import LocalizedDateInput from "./LocalizedDateInput";
import WishlistOffers from "./WishlistOffers";
import { TastingMemoryPhoto, TastingMemoryPhotoInput } from "./TastingMemoryPhoto";
import { WineSensorySignaturePanel } from "./WineSensorySignaturePanel";
import OtherExitPanel from "./OtherExitPanel";
import { LabelAgingRow, MaturityCheck, emptyMaturityCheck, maturityProposal, saveLabelAging, vintageYear } from "./LabelAging";
import "./WishlistWineProfile.css";
import { highFetchPriority } from "../utils/fetchPriority";
import { localizeRegion, localizeCountry } from "../domain/places";
import { heartClass, heartsFromScore, tasteBasisNote } from "../domain/tasteHearts";
const WineLotsSection = lazy(() => import("./WineLotsSection"));
const PurchaseDocuments = lazy(() => import("./PurchaseDocuments"));
const TimeSeriesChart = lazy(() => import("./TimeSeriesChart"));
const VineyardMap = lazy(() => import("../views/WineGeographyMap").then((module) => ({ default: module.VineyardMap })));

function ProgressiveBottlePhoto({ detailUrl, thumbnailUrl, alt }: { detailUrl: string; thumbnailUrl: string; alt: string }) {
  const [loadedDetailUrl, setLoadedDetailUrl] = useState("");
  const showsDetail = loadedDetailUrl === detailUrl || !thumbnailUrl || thumbnailUrl === detailUrl;
  const visibleUrl = showsDetail ? detailUrl : thumbnailUrl;

  useEffect(() => {
    setLoadedDetailUrl("");
    if (!detailUrl || !thumbnailUrl || thumbnailUrl === detailUrl) return;
    let active = true;
    const image = new Image();
    image.fetchPriority = "high";
    image.decoding = "async";
    image.onload = () => {
      const decoded = image.decode?.();
      if (decoded) {
        void decoded.catch(() => undefined).finally(() => {
          if (active) setLoadedDetailUrl(detailUrl);
        });
      } else if (active) {
        setLoadedDetailUrl(detailUrl);
      }
    };
    image.src = detailUrl;
    return () => {
      active = false;
    };
  }, [detailUrl, thumbnailUrl]);

  return <img src={visibleUrl} alt={alt} decoding="async" {...highFetchPriority} onError={() => {
    if (visibleUrl !== detailUrl) setLoadedDetailUrl(detailUrl);
  }} />;
}

export function DrinkWindowMini({ wine, locale = "it" }: { wine: Wine; locale?: Locale }) {
  if (!wine.drink_from || !wine.drink_to) return null;
  const drinkStart = wine.drink_from;
  const drinkEnd = wine.drink_to;
  const peakStart = wine.drink_peak_from || drinkStart;
  const peakEnd = wine.drink_peak_to || drinkEnd;
  const span = Math.max(drinkEnd - drinkStart, 1);
  const peakLeft = Math.min(Math.max(((peakStart - drinkStart) / span) * 100, 0), 96);
  const peakWidth = Math.max(((peakEnd - peakStart) / span) * 100, 4);
  const peakRightBound = Math.max(100 - peakLeft, 4);
  const currentYear = new Date().getFullYear();
  const currentYearInWindow = currentYear >= drinkStart && currentYear <= drinkEnd;
  const currentYearLeft = Math.min(Math.max(((currentYear - drinkStart) / span) * 100, 0), 100);
  const it = locale === "it";
  // One phrase for compact rows, where the three dates are too small to read.
  const phaseKey = currentYear < peakStart ? "wait" : currentYear <= peakEnd ? "ideal" : currentYear <= drinkEnd ? "soon" : "past";
  const phase = currentYear < peakStart
    ? (it ? `Da attendere fino al ${peakStart}` : `Wait until ${peakStart}`)
    : currentYear <= peakEnd
      ? (it ? `Ideale fino al ${peakEnd}` : `Ideal until ${peakEnd}`)
      : currentYear <= drinkEnd
        ? (it ? `Da bere entro il ${drinkEnd}` : `Drink by ${drinkEnd}`)
        : (it ? "Oltre la finestra" : "Past its window");

  return (
    <div className="mini-drink-window" data-phase={phaseKey} aria-label={`${drinkStart}-${drinkEnd}`}>
      <div className="mini-window-labels">
        <span>{drinkStart}</span>
        <span>{peakStart}-{peakEnd}</span>
        <span>{drinkEnd}</span>
      </div>
      <div className="mini-window-track">
        <span className="mini-window-peak" style={{ left: `${peakLeft}%`, width: `${Math.min(peakWidth, peakRightBound)}%` }} />
        {currentYearInWindow ? <span className="mini-window-current" style={{ left: `${currentYearLeft}%` }} /> : null}
      </div>
      <span className="mini-window-phase">{phase}</span>
    </div>
  );
}

export function ValueHistoryChart({ wine, t, locale }: { wine: Wine; t: (key: TranslationKey) => string; locale: Locale }) {
  const [purchaseLots, setPurchaseLots] = useState<WineStockLot[]>([]);
  const [visibleCount, setVisibleCount] = useState(6);
  const [windowStart, setWindowStart] = useState<number | null>(null);
  useEffect(() => {
    let active = true;
    void api<WineStockLot[]>(`/api/v1/inventory/lots?wine_id=${wine.id}&include_empty=true`)
      .then((lots) => { if (active) setPurchaseLots(lots); })
      .catch(() => { if (active) setPurchaseLots([]); });
    return () => { active = false; };
  }, [wine.id]);
  useEffect(() => {
    setVisibleCount(6);
    setWindowStart(null);
  }, [wine.id]);
  const historyEntries = (wine.value_history || [])
    .filter((entry) => entry.value && entry.recorded_at)
    .map((entry) => ({ ...entry, numericValue: Number(entry.value), dateMs: new Date(entry.recorded_at).getTime() }))
    .filter((entry) => Number.isFinite(entry.numericValue) && Number.isFinite(entry.dateMs))
    .sort((first, second) => first.dateMs - second.dateMs);
  const purchasePrice = Number(wine.price || 0);
  const parsedOrderDate = wine.order_date
    ? new Date(`${wine.order_date.slice(0, 10)}T00:00:00`).getTime()
    : Number.NaN;
  const purchaseDateMs = Number.isFinite(parsedOrderDate)
    ? parsedOrderDate
    : historyEntries.length
      ? historyEntries[0].dateMs - 86_400_000
      : Date.now();
  const purchaseEntries = purchaseLots
    .filter((lot) => Number(lot.unit_cost) > 0 && lot.acquired_on)
    .map((lot) => ({
      id: `purchase-${lot.id}`,
      value: lot.unit_cost,
      currency: lot.currency || wine.currency,
      source: "purchase",
      recorded_at: `${lot.acquired_on}T12:00:00.000Z`,
      numericValue: Number(lot.unit_cost),
      dateMs: new Date(`${lot.acquired_on}T12:00:00`).getTime(),
    }))
    .filter((entry) => Number.isFinite(entry.numericValue) && Number.isFinite(entry.dateMs));
  const fallbackPurchaseEntry = Number.isFinite(purchasePrice) && purchasePrice > 0
    ? {
        id: `purchase-${wine.id}`,
        value: String(purchasePrice),
        currency: wine.currency,
        source: "purchase",
        recorded_at: new Date(purchaseDateMs).toISOString(),
        numericValue: purchasePrice,
        dateMs: purchaseDateMs,
      }
    : null;
  const rawEntries = [...(purchaseEntries.length ? purchaseEntries : fallbackPurchaseEntry ? [fallbackPurchaseEntry] : []), ...historyEntries]
    .sort((first, second) => {
      const firstDay = new Date(first.dateMs);
      firstDay.setHours(0, 0, 0, 0);
      const secondDay = new Date(second.dateMs);
      secondDay.setHours(0, 0, 0, 0);
      const firstSourceRank = first.source === "purchase" ? 0 : 1;
      const secondSourceRank = second.source === "purchase" ? 0 : 1;
      return firstDay.getTime() - secondDay.getTime()
        || firstSourceRank - secondSourceRank
        || first.dateMs - second.dateMs;
    });
  const sameDayOffsets = new Map<number, number>();
  const entries = rawEntries.map((entry) => {
    const dayStart = new Date(entry.dateMs);
    dayStart.setHours(0, 0, 0, 0);
    const dayMs = dayStart.getTime();
    const offset = sameDayOffsets.get(dayMs) || 0;
    sameDayOffsets.set(dayMs, offset + 1);
    return { ...entry, dateMs: dayMs + offset * 1000 };
  });

  const windowSize = Math.min(Math.max(2, visibleCount), entries.length);
  const latestWindowStart = Math.max(0, entries.length - windowSize);
  const visibleStart = Math.min(windowStart ?? latestWindowStart, latestWindowStart);
  const visibleEntries = entries.slice(visibleStart, visibleStart + windowSize);

  if (entries.length === 0) return null;

  const values = visibleEntries.map((entry) => entry.numericValue);
  const minValue = Math.min(...values);
  const maxValue = Math.max(...values);
  const first = visibleEntries[0];
  const last = visibleEntries[visibleEntries.length - 1];
  const deltaValue = last.numericValue - first.numericValue;
  const deltaPercent = first.numericValue > 0 ? (deltaValue / first.numericValue) * 100 : 0;
  const deltaPositive = deltaValue >= 0;
  const sourceLabels: Record<string, string> = {
    ai: t("valueSourceAi"),
    imported: "Import",
    manual: t("valueSourceManual"),
    shared: "Share",
    purchase: t("purchasePrice"),
  };
  const hasAiEstimate = visibleEntries.some((entry) => entry.source === "ai");
  const hasManualCorrection = visibleEntries.some((entry) => entry.source === "manual");
  const hasPurchasePrice = visibleEntries.some((entry) => entry.source === "purchase");
  // Cents are shown as soon as a record has them: 39.40 and 39.60 must not both read "39".
  const hasCents = entries.some((entry) => Math.round(entry.numericValue * 100) % 100 !== 0);
  const amount = (value: number) => value.toLocaleString(numberLocale(locale), { minimumFractionDigits: hasCents ? 2 : 0, maximumFractionDigits: hasCents ? 2 : 0 });

  return (
    <div className="value-history-card">
      <div className="section-heading">
        <div>
          <h3>{t("valueEvolution")}</h3>
          <span>{visibleEntries.length < entries.length ? `${visibleEntries.length} / ${entries.length}` : entries.length} {t("records")}</span>
        </div>
        <strong className={deltaPositive ? "value-history-delta positive" : "value-history-delta negative"}>
          {deltaPositive ? "+" : ""}{amount(deltaValue)} ({deltaPositive ? "+" : ""}{deltaPercent.toFixed(1)}%)
        </strong>
      </div>
      {entries.length > 2 ? (
        <div className="value-history-navigation" aria-label={locale === "it" ? "Intervallo del grafico" : "Chart range"}>
          <span className="value-history-period">
            {formatDisplayDate(first.recorded_at)} – {formatDisplayDate(last.recorded_at)}
          </span>
          <div className="value-history-navigation-actions">
            <button
              type="button"
              aria-label={locale === "it" ? "Periodo precedente" : "Previous period"}
              title={locale === "it" ? "Periodo precedente" : "Previous period"}
              disabled={visibleStart === 0}
              onClick={() => setWindowStart(Math.max(0, visibleStart - Math.max(1, windowSize - 1)))}
            >←</button>
            <button
              type="button"
              aria-label={locale === "it" ? "Riduci zoom" : "Zoom out"}
              title={locale === "it" ? "Mostra più dati" : "Show more data"}
              disabled={windowSize === entries.length}
              onClick={() => {
                const nextSize = Math.min(entries.length, windowSize + 2);
                const nextStart = Math.max(0, visibleStart + windowSize - nextSize);
                setVisibleCount(nextSize);
                setWindowStart(nextStart === entries.length - nextSize ? null : nextStart);
              }}
            >−</button>
            <button
              type="button"
              aria-label={locale === "it" ? "Aumenta zoom" : "Zoom in"}
              title={locale === "it" ? "Mostra meno dati" : "Show fewer data points"}
              disabled={windowSize <= 2}
              onClick={() => {
                const nextSize = Math.max(2, windowSize - 2);
                setVisibleCount(nextSize);
                setWindowStart(Math.min(visibleStart + windowSize - nextSize, entries.length - nextSize));
              }}
            >+</button>
            <button
              type="button"
              aria-label={locale === "it" ? "Periodo successivo" : "Next period"}
              title={locale === "it" ? "Periodo successivo" : "Next period"}
              disabled={visibleStart + windowSize >= entries.length}
              onClick={() => {
                const nextStart = Math.min(latestWindowStart, visibleStart + Math.max(1, windowSize - 1));
                setWindowStart(nextStart === latestWindowStart ? null : nextStart);
              }}
            >→</button>
            <button
              type="button"
              className="value-history-range-button"
              aria-label={locale === "it" ? "Mostra i dati più recenti" : "Show recent data"}
              onClick={() => { setVisibleCount(6); setWindowStart(null); }}
            >{locale === "it" ? "Recenti" : "Recent"}</button>
            <button
              type="button"
              className="value-history-range-button"
              aria-label={locale === "it" ? "Mostra tutta la cronologia" : "Show full history"}
              onClick={() => { setVisibleCount(entries.length); setWindowStart(null); }}
            >{locale === "it" ? "Tutto" : "All"}</button>
          </div>
        </div>
      ) : null}
      <Suspense fallback={<div className="value-history-chart" aria-label={t("valueEvolution")} />}>
        <div className="value-history-chart">
          <TimeSeriesChart
            ariaLabel={t("valueEvolution")}
            locale={locale}
            currency={last.currency}
            primaryLabel={locale === "it" ? "Valore" : "Value"}
            points={visibleEntries.map((entry) => ({
              timestampMs: entry.dateMs,
              value: entry.numericValue,
              tone: entry.source === "ai" || entry.source === "manual" || entry.source === "imported" || entry.source === "shared" || entry.source === "purchase" ? entry.source : "default",
            }))}
          />
        </div>
      </Suspense>
      {hasAiEstimate || hasManualCorrection || hasPurchasePrice ? (
        <div className="value-history-legend" aria-label={t("valueEvolution")}>
          {hasPurchasePrice ? <span className="source-purchase"><i aria-hidden="true" />{t("purchasePrice")}</span> : null}
          {hasAiEstimate ? <span className="source-ai"><i aria-hidden="true" />{t("valueSourceAi")}</span> : null}
          {hasManualCorrection ? <span className="source-manual"><i aria-hidden="true" />{t("valueSourceManual")}</span> : null}
        </div>
      ) : null}
      <div className="value-history-meta">
        <span>{formatDisplayDate(first.recorded_at)}: {first.currency} {amount(first.numericValue)}</span>
        <strong>{last.currency} {amount(last.numericValue)}</strong>
        <span>{formatDisplayDate(last.recorded_at)} - {sourceLabels[last.source] || last.source}</span>
        <small>{first.currency} {amount(minValue)} - {first.currency} {amount(maxValue)}</small>
      </div>
    </div>
  );
}

export function auditMarketSources(entry: AiAuditLog) {
  return (entry.sources || [])
    .filter((source) => source && typeof source === "object" && source.kind === "market_source")
    .map((source) => ({
      merchant: rawString(source.merchant),
      country: rawString(source.country),
      currency: rawString(source.currency),
      url: rawString(source.url),
      note: rawString(source.note),
      price: Number(source.price),
    }))
    .filter((source) => source.merchant && Number.isFinite(source.price));
}

export function auditWebSearchSources(entry: AiAuditLog) {
  return (entry.sources || [])
    .filter((source) => source && typeof source === "object" && source.kind === "web_search_source")
    .map((source) => ({
      title: rawString(source.title),
      url: rawString(source.url),
    }))
    .filter((source) => source.url);
}

export function auditMarketNote(entry: AiAuditLog) {
  const noteEntry = (entry.sources || []).find((source) => source && typeof source === "object" && source.kind === "market_note");
  return noteEntry ? rawString(noteEntry.text) : "";
}

export function auditWishlistPortfolioStrategySource(entry: AiAuditLog) {
  return (entry.sources || []).find((source) => source && typeof source === "object" && source.kind === "wishlist_portfolio_strategy") || null;
}

export function auditWishlistPortfolioStrategy(entry: AiAuditLog): WishlistPortfolioStrategy | null {
  const strategyEntry = auditWishlistPortfolioStrategySource(entry);
  if (!strategyEntry) return null;
  return {
    model: entry.model,
    reasoning_effort: entry.reasoning_effort,
    overview: rawString(strategyEntry.overview),
    buy_now: rawString(strategyEntry.buy_now),
    wait_watch: rawString(strategyEntry.wait_watch),
    allocation: rawString(strategyEntry.allocation),
    next_step: rawString(strategyEntry.next_step),
    wishlist_list_id: rawString(strategyEntry.wishlist_list_id),
    wishlist_list_name: rawString(strategyEntry.wishlist_list_name),
    item_count: rawNumber(strategyEntry.item_count),
    generated_at: rawNullableString(entry.created_at),
    estimated_cost_usd: rawString(entry.estimated_cost_usd),
    profile_applied: strategyEntry.profile_applied === true,
  };
}

export function averageMarketPrice(sources: ReturnType<typeof auditMarketSources>) {
  if (!sources.length) return null;
  return sources.reduce((sum, source) => sum + source.price, 0) / sources.length;
}

export function compareDrinkWindowLabel(wine: Wine, t: (key: TranslationKey) => string) {
  if (!wine.drink_from && !wine.drink_to) return t("notSpecified");
  if (wine.drink_from && wine.drink_to) return `${wine.drink_from}-${wine.drink_to}`;
  if (wine.drink_from) return `${wine.drink_from}-...`;
  return `...-${wine.drink_to}`;
}

export function compareScoresLabel(wine: Wine, t: (key: TranslationKey) => string) {
  if (!wine.scores.length) return t("notSpecified");
  return wine.scores.filter(score => score.verification_status !== "unverified").slice(0, 2).map((score) => `${score.critic} ${score.score}`.trim()).join(" • ");
}

export function compareGrapesLabel(wine: Wine, t: (key: TranslationKey) => string) {
  if (!wine.grapes.length) return t("notSpecified");
  return wine.grapes.slice(0, 4).map((grape) => formatGrape(grape)).join(" • ");
}

export function compareTagsLabel(wine: Wine, t: (key: TranslationKey) => string) {
  if (!wine.tags.length) return t("notSpecified");
  return wine.tags.slice(0, 4).join(" • ");
}

export function CompareWinesModal({
  wines,
  session,
  t,
  locale,
  canGenerateAi,
  aiResult,
  aiLoading,
  onRunAiCompare,
  onClose,
  onRemove,
}: {
  wines: Wine[];
  session: Session | null;
  t: (key: TranslationKey) => string;
  locale: Locale;
  canGenerateAi: boolean;
  aiResult: WineCompareAiResult | null;
  aiLoading: boolean;
  onRunAiCompare: () => void;
  onClose: () => void;
  onRemove: (wineId: string) => void;
}) {
  const aiResultRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!aiResult || !aiResultRef.current) return;
    aiResultRef.current.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [aiResult]);

  return (
    <div className="compare-modal-overlay" onClick={onClose}>
      <div className="compare-modal-card" onClick={(event) => event.stopPropagation()}>
        <div className="compare-modal-head">
          <div>
            <h2>{t("compareSelection")}</h2>
            <span>{wines.length} {t("winesLabel")}</span>
          </div>
          <button type="button" className="secondary compact" onClick={onClose}>
            {t("close")}
          </button>
        </div>
        <div className="compare-ai-toolbar">
          {wines.length === 2 ? (
            <button type="button" className="secondary" disabled={!canGenerateAi || aiLoading} onClick={onRunAiCompare}>
              <ButtonBusyContent busy={aiLoading} idleLabel={t("aiCompare")} busyLabel={t("generating")} ai />
            </button>
          ) : (
            <p className="empty-state">{t("aiCompareOnlyTwo")}</p>
          )}
        </div>
        {aiLoading ? <AiActivity compact locale={locale} label={t("generating")} /> : null}
        {aiResult ? (
          <section className="compare-ai-panel" ref={aiResultRef}>
            <div className="compare-ai-grid">
              <div className="compare-section">
                <strong>{t("styleProfile")}</strong>
                <p>{aiResult.style_profile}</p>
              </div>
              <div className="compare-section">
                <strong>{t("compareReadiness")}</strong>
                <p>{aiResult.readiness}</p>
              </div>
              <div className="compare-section">
                <strong>{t("compareOccasion")}</strong>
                <p>{aiResult.occasion}</p>
              </div>
              <div className="compare-section">
                <strong>{t("compareCellarValue")}</strong>
                <p>{aiResult.cellar_value}</p>
              </div>
            </div>
            <div className="compare-section compare-verdict">
              <strong>{t("compareVerdict")}</strong>
              <p>{aiResult.verdict}</p>
            </div>
            <div className="compare-ai-cost">
              <strong>{t("aiRequestCost")}</strong>
              <span>{formatAiBudget(aiResult.estimated_cost_usd)}</span>
              <span>{aiResult.model} · {t("reasoningEffort")}: {t(reasoningEffortTranslationKey(aiResult.reasoning_effort))}</span>
            </div>
          </section>
        ) : null}
        <div className="compare-columns">
          {wines.map((wine) => (
            <article className={`compare-wine-card tone-${wineTone(wine.type)}`} key={wine.id}>
              <div className="compare-wine-head">
                <div>
                  <h3>
                    <i className={`wine-dot tone-${wineTone(wine.type)}`} />
                    {wine.name}
                  </h3>
                  <span>{[wine.producer, wine.vintage].filter(Boolean).join(" • ")}</span>
                </div>
                <button type="button" className="secondary compact" onClick={() => onRemove(wine.id)}>
                  {t("remove")}
                </button>
              </div>
              <div className="compare-field-grid">
                <DetailField label={t("purchasePrice")} value={formatMoney(wine.price, wine.currency, locale)} emptyLabel={t("notSpecified")} />
                <DetailField label={t("currentValue")} value={wine.current_value ? formatMoney(wine.current_value, wine.currency, locale) : ""} emptyLabel={t("notSpecified")} />
                <DetailField label={t("drinkWindow")} value={compareDrinkWindowLabel(wine, t)} emptyLabel={t("notSpecified")} />
                <DetailField label={t("region")} value={localizeRegion(wine.region, locale)} emptyLabel={t("notSpecified")} />
              </div>
              <div className="compare-section">
                <strong>{t("grapes")}</strong>
                <p>{compareGrapesLabel(wine, t)}</p>
              </div>
            </article>
          ))}
        </div>
      </div>
    </div>
  );
}

export function MarketValueModal({
  context,
  t,
  locale,
  onClose,
}: {
  context: MarketViewContext;
  t: (key: TranslationKey) => string;
  locale: Locale;
  onClose: () => void;
}) {
  const isWine = context.kind === "wine";
  const title = isWine ? context.wine.name : context.item.name;
  const producer = isWine ? context.wine.producer : context.item.producer;
  const vintage = isWine ? context.wine.vintage : context.item.vintage;
  const entry = context.entry;
  const sources = auditMarketSources(entry);
  const webSources = auditWebSearchSources(entry);
  const note = auditMarketNote(entry);
  const marketCurrency = isWine ? context.wine.currency : (context.item.ai_market_price_currency || context.item.currency);
  const marketCountry = (isWine ? context.wine.ai_value_market_country : context.item.ai_market_price_market_country) || "";
  const marketContext = entry?.sources?.find(source => source.kind === "valuation_market");
  const marketLabel = marketCountry ? valuationMarketLabel(marketCountry, locale) : marketContext?.country === "" ? (locale === "it" ? "Internazionale" : "International") : (locale === "it" ? "Non specificato" : "Not specified");
  const foreignSources = marketCountry && sources.some(source => !sourceMatchesMarket(source.country || "", marketCountry));
  const storedMarketPrice = isWine ? Number(context.wine.current_value || 0) : Number(context.item.ai_market_price || 0);
  const marketPrice = storedMarketPrice > 0 ? storedMarketPrice : (averageMarketPrice(sources) || 0);
  const referenceLabel = isWine ? t("purchasePrice") : t("targetPrice");
  const referenceCurrency = isWine ? context.wine.currency : context.item.currency;
  const referencePrice = isWine ? Number(context.wine.price || 0) : Number(context.item.target_price || 0);
  const deltaPct = referencePrice > 0 && marketPrice > 0 ? ((marketPrice - referencePrice) / referencePrice) * 100 : null;
  // The valuation before this one: value history keeps every update, the newest being the current
  // value. Only same-currency points compare; a repeated identical update still reads as 0%.
  const pastValues = isWine
    ? (context.wine.value_history || [])
      .filter(point => point.currency === marketCurrency && Number(point.value) > 0 && Number.isFinite(Date.parse(point.recorded_at)))
      .sort((first, second) => Date.parse(first.recorded_at) - Date.parse(second.recorded_at))
    : [];
  const latestPast = pastValues[pastValues.length - 1];
  const previousValue = latestPast && Number(latestPast.value) === storedMarketPrice ? pastValues[pastValues.length - 2] : latestPast;
  const previousPrice = previousValue ? Number(previousValue.value) : 0;
  const previousPct = storedMarketPrice > 0 && previousPrice > 0 ? ((storedMarketPrice - previousPrice) / previousPrice) * 100 : null;
  const deltaLine = (pct: number, caption: string, className = "") => (
    <p className={`${pct >= 0 ? "positive" : "negative"} ${className}`.trim()}>
      <b>{pct >= 0 ? "↗" : "↘"} {pct > 0 ? "+" : ""}{pct.toFixed(1)}%</b>
      <small>{caption}</small>
    </p>
  );

  return (
    <div className="market-modal-overlay" onClick={onClose}>
      <div className="market-modal-card" onClick={(event) => event.stopPropagation()}>
        <div className="market-modal-head">
          <div>
            <h2>{t("marketValueView")}</h2>
            <strong>{title}</strong>
            <span>{[producer, vintage].filter(Boolean).join(" • ")}</span>
          </div>
          <button type="button" className="secondary compact" onClick={onClose}>
            {t("close")}
          </button>
        </div>

        <div className="market-summary-panel">
          <span>{t("averageMarketPrice")}</span>
          <strong>{formatMoney(marketPrice, marketCurrency, locale, 2, 2)}</strong>
          <small>{locale === "it" ? "Mercato" : "Market"}: {marketLabel} · {marketCurrency}</small>
          {foreignSources ? <small>{locale === "it" ? "Include fonti estere o con paese non verificato. Disponibilità e costi locali da verificare." : "Includes foreign sources or unverified source countries. Check local availability and costs."}</small> : null}
          {deltaPct !== null || previousPct !== null ? (
            <div className="market-deltas">
              {deltaPct !== null ? deltaLine(deltaPct, isWine
                ? (locale === "it" ? "sul prezzo d'acquisto" : "vs purchase price")
                : (locale === "it" ? "sul prezzo obiettivo" : "vs target price")) : null}
              {previousPct !== null && previousValue ? deltaLine(previousPct, locale === "it"
                ? `sulla valutazione del ${formatDisplayDate(previousValue.recorded_at)} (${formatMoney(previousPrice, marketCurrency, locale, 2, 2)})`
                : `vs valuation of ${formatDisplayDate(previousValue.recorded_at)} (${formatMoney(previousPrice, marketCurrency, locale, 2, 2)})`, "market-delta-previous") : null}
            </div>
          ) : null}
          {referencePrice > 0 ? <small>{referenceLabel}: {formatMoney(referencePrice, referenceCurrency, locale, 2, 2)}</small> : null}
        </div>

        <div className="market-request-transparency" aria-label={locale === "it" ? "Trasparenza richiesta AI" : "AI request transparency"}>
          <div>
            <span>{t("aiModelUsed")}</span>
            <strong>{entry.model || t("valueUnavailable")}</strong>
          </div>
          <div>
            <span>{t("estimatedAiRequestCost")}</span>
            <strong>{formatUsd(entry.estimated_cost_usd)}</strong>
          </div>
        </div>

        {/* The note sums up the sources, so it is read before them. */}
        {note ? (
          <div className="market-note-block">
            <strong>{t("marketAvailability")}</strong>
            <p>{note}</p>
          </div>
        ) : null}

        <div className="market-sources-section">
          <div className="section-heading">
            <h3>{t("marketSources")}</h3>
            <span>{sources.length}</span>
          </div>
          {sources.length ? (
            <div className="market-source-list">
              {sources.map((source, index) => (
                <a
                  key={`${source.merchant}-${index}`}
                  className="market-source-row"
                  href={source.url || undefined}
                  target={source.url ? "_blank" : undefined}
                  rel={source.url ? "noreferrer" : undefined}
                >
                  <div>
                    <strong>{source.merchant}{source.country ? ` (${localizeCountry(source.country, locale)})` : ""}</strong>
                    {source.note ? <span>{source.note}</span> : null}
                  </div>
                  <b>{formatMoney(source.price, source.currency, locale, 2, 2)}</b>
                </a>
              ))}
            </div>
          ) : !webSources.length ? (
            <p className="empty-state">{t("marketSourcesUnavailable")}</p>
          ) : null}
          {webSources.length ? (
            <div className="market-web-sources">
              <strong>{t("webSources")}</strong>
              <div className="market-source-list">
                {webSources.map((source, index) => (
                  <a
                    key={`${source.url}-${index}`}
                    className="market-source-row market-source-row-web"
                    href={source.url}
                    target="_blank"
                    rel="noreferrer"
                  >
                    <div>
                      <strong>{source.title || source.url}</strong>
                      <span>{source.url}</span>
                    </div>
                  </a>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}

export function UserStatsModal({
  stats,
  loading,
  title,
  onClose,
}: {
  stats: UserAdminStats | null;
  loading: boolean;
  title: string;
  onClose: () => void;
}) {
  return (
    <div className="market-modal-overlay" onClick={onClose}>
      <div className="market-modal-card user-stats-modal-card" onClick={(event) => event.stopPropagation()}>
        <div className="market-modal-head">
          <div>
            <h2>User stats</h2>
            <strong>{title || "User"}</strong>
            <span>{stats?.email || "Loading..."}</span>
          </div>
          <div className="member-actions">
            {stats ? (
              <button type="button" className="secondary compact" onClick={() => navigator.clipboard?.writeText(JSON.stringify(stats, null, 2))}>
                Copy JSON
              </button>
            ) : null}
            <button type="button" className="secondary compact" onClick={onClose}>
              Close
            </button>
          </div>
        </div>
        {loading ? <LoadingState label="Loading user stats" compact /> : null}
        {stats ? (
          <>
            <div className="row-meta">
              <span>{stats.is_approved ? "approved" : "pending"}</span>
              {stats.is_blocked ? <span>blocked</span> : null}
              {stats.is_app_admin ? <span>App admin</span> : null}
              <span>Households: {stats.households_total}</span>
              <span>Wines: {stats.cellar_wines_total}</span>
              <span>Bottles: {stats.cellar_bottles_total}</span>
              <span>AI: {stats.ai_requests_total}</span>
            </div>
            <pre className="user-stats-json-block">
              {JSON.stringify(stats, null, 2)}
            </pre>
          </>
        ) : null}
      </div>
    </div>
  );
}

export function DetailNote({ title, children }: { title: string; children: string }) {
  return (
    <article className="detail-note">
      <h3>{title}</h3>
      <p>{children}</p>
    </article>
  );
}

export function ownershipRows(wine: Wine) {
  if (wine.owners.length) return wine.owners;
  const share = Number(wine.owner_share_pct || 0);
  return share > 0 && share < 100 ? [{ name: "Owner", share_pct: share }] : [];
}

export function hasSharedOwnership(wine: Wine) {
  return wine.owners.length > 0 || Number(wine.owner_share_pct || 100) < 100;
}

export function TastingEntryEditor({
  draft,
  setDraft,
  saving,
  t,
  locale,
  wineType = "",
  onSave,
  onCancel,
  onDelete,
}: {
  draft: ConsumeWineDraft;
  setDraft: Dispatch<SetStateAction<ConsumeWineDraft>>;
  saving: boolean;
  t: (key: TranslationKey) => string;
  locale: Locale;
  wineType?: string;
  onSave: () => Promise<void>;
  onCancel: () => void;
  onDelete: () => Promise<void>;
}) {
  return (
    <div className="tasting-entry-editor">
      <div className="detail-grid consume-grid">
        <label>
          <span>{t("tastingDate")}</span>
          <LocalizedDateInput value={draft.consumed_at} onChange={(consumed_at) => setDraft((current) => ({ ...current, consumed_at }))} locale={locale} disabled={saving} />
        </label>
        <label>
          <span>{t("tastingRating")}</span>
          <select
            value={draft.tasting_rating}
            onChange={(event) => setDraft((current) => ({ ...current, tasting_rating: event.target.value }))}
            disabled={saving}
          >
            {RATING_HALF_STEPS.map((score) => (
              <option key={score} value={String(score)}>
                {score === 0 ? t("notSpecified") : `${score}/6`}
              </option>
            ))}
          </select>
        </label>
        <label className="tasting-enjoyment-field">
          <span>{t("tastingEnjoyment")}</span>
          <TastingEnjoymentInput
            value={draft.tasting_enjoyment}
            disabled={saving}
            t={t}
            onChange={(value) => setDraft((current) => ({ ...current, tasting_enjoyment: value }))}
          />
        </label>
        <label>
          <span>{t("tastingOccasion")}</span>
          <input
            value={draft.tasting_occasion}
            onChange={(event) => setDraft((current) => ({ ...current, tasting_occasion: event.target.value }))}
            disabled={saving}
          />
        </label>
        <label>
          <span>{t("tastingPairing")}</span>
          <input
            value={draft.tasting_pairing}
            onChange={(event) => setDraft((current) => ({ ...current, tasting_pairing: event.target.value }))}
            disabled={saving}
          />
        </label>
      </div>
      <PerceivedTraitsInput locale={locale} disabled={saving} wineType={wineType} value={draft.tasting_perceived} onChange={(tasting_perceived) => setDraft((current) => ({ ...current, tasting_perceived }))} />
      <label>
        <span>{t("tastingCompanions")}</span>
        <input
          value={draft.tasting_companions}
          onChange={(event) => setDraft((current) => ({ ...current, tasting_companions: event.target.value }))}
          disabled={saving}
        />
      </label>
      <label>
        <span>{t("notes")}</span>
        <textarea
          rows={3}
          value={draft.note}
          onChange={(event) => setDraft((current) => ({ ...current, note: event.target.value }))}
          disabled={saving}
        />
      </label>
      <TastingMemoryPhotoInput locale={locale} value={draft.memory_photo} existingUrl={draft.memory_photo_url} disabled={saving} onChange={memory_photo => setDraft(current => ({ ...current, memory_photo }))} onProcessingChange={memory_photo_processing => setDraft(current => ({ ...current, memory_photo_processing }))} />
      <div className="tasting-entry-actions">
        <button type="button" disabled={saving || draft.memory_photo_processing} onClick={() => onSave().catch(() => undefined)}>
          {saving ? t("saving") : t("saveChanges")}
        </button>
        <button type="button" className="secondary compact" disabled={saving} onClick={onCancel}>
          {t("cancel")}
        </button>
        <button type="button" className="danger compact" disabled={saving} onClick={() => onDelete().catch(() => undefined)}>
          {t("delete")}
        </button>
      </div>
    </div>
  );
}

export function TastingEntryMeta({
  note,
  occasion,
  pairing,
  companions,
  t,
}: {
  note: string;
  occasion: string;
  pairing: string;
  companions: string;
  t: (key: TranslationKey) => string;
}) {
  const indicators = [
    note ? t("notes") : "",
    occasion ? t("tastingOccasion") : "",
    pairing ? t("tastingPairing") : "",
    companions ? t("tastingCompanions") : "",
  ].filter(Boolean);

  if (!indicators.length) return null;

  return (
    <div className="tasting-entry-meta">
      {indicators.map((indicator) => (
        <span key={indicator}>{indicator}</span>
      ))}
    </div>
  );
}

export function TastingHistorySection({
  wine,
  entries,
  canWrite,
  saving,
  onUpdateEntry,
  onDeleteEntry,
  t,
  locale,
}: {
  wine: Wine;
  entries: Wine["tasting_history"];
  canWrite: boolean;
  saving: boolean;
  onUpdateEntry: (wine: Wine, entryId: string, payload: ConsumeWineDraft) => Promise<void>;
  onDeleteEntry: (wine: Wine, entryId: string) => Promise<void>;
  t: (key: TranslationKey) => string;
  locale: Locale;
}) {
  const orderedEntries = [...entries].sort((first, second) => second.consumed_at.localeCompare(first.consumed_at));
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<ConsumeWineDraft>(emptyConsumeWineDraft);

  useEffect(() => {
    if (!editingId) return;
    const matchingEntry = entries.find((entry) => entry.id === editingId);
    if (!matchingEntry) {
      setEditingId(null);
      setEditDraft(emptyConsumeWineDraft());
    }
  }, [entries, editingId]);

  return (
    <div className="detail-section">
      <h3>{t("tastingHistory")}</h3>
      {orderedEntries.length ? (
        <div className="tasting-history-list">
          {orderedEntries.map((entry) => (
            <article className="tasting-history-entry" key={entry.id}>
              <div className="section-heading tasting-history-head">
                <div>
                  <strong>{formatDisplayDate(entry.consumed_at)}</strong>
                  {entry.score_value !== null && entry.score_value !== undefined && entry.score_scale
                    ? <span>{t("tastingRating")}: {entry.score_value}/{entry.score_scale}</span>
                    : entry.rating ? <span>{t("tastingRating")}: {entry.rating}/6</span> : null}
                  <TastingEnjoymentBadge value={entry.enjoyment} t={t} />
                </div>
                {canWrite ? (
                  <div className="tasting-history-actions">
                    <button
                      type="button"
                      className="secondary compact"
                      disabled={saving}
                      onClick={() => {
                        setEditingId(entry.id);
                        setEditDraft(consumeDraftFromTastingEntry(entry));
                      }}
                    >
                      {t("edit")}
                    </button>
                  </div>
                ) : null}
              </div>
              {editingId === entry.id ? (
                <TastingEntryEditor
                  draft={editDraft}
                  setDraft={setEditDraft}
                  saving={saving}
                  t={t}
                  locale={locale}
                  wineType={wine.type}
                  onSave={async () => {
                    await onUpdateEntry(wine, entry.id, editDraft);
                    setEditingId(null);
                    setEditDraft(emptyConsumeWineDraft());
                  }}
                  onCancel={() => {
                    setEditingId(null);
                    setEditDraft(emptyConsumeWineDraft());
                  }}
                  onDelete={async () => {
                    if (!await confirmDialog(t("delete"), { tone: "danger", confirm: t("delete") })) return;
                    await onDeleteEntry(wine, entry.id);
                    setEditingId(null);
                    setEditDraft(emptyConsumeWineDraft());
                  }}
                />
              ) : (
                <>
                  <TastingEntryMeta
                    note={entry.note}
                    occasion={entry.occasion}
                    pairing={entry.pairing}
                    companions={entry.companions}
                    t={t}
                  />
                  <TastingMemoryPhoto location={entry.memory_photo_location} url={entry.memory_photo_url} locale={locale} wineName={wine.name} consumedAt={entry.consumed_at} note={entry.note} />
                  {entry.note && !entry.memory_photo_url ? <p>{entry.note}</p> : null}
                  {entry.occasion || entry.pairing || entry.companions ? (
                    <div className="chip-list">
                      {entry.occasion ? <span>{t("tastingOccasion")}: {entry.occasion}</span> : null}
                      {entry.pairing ? <span>{t("tastingPairing")}: {entry.pairing}</span> : null}
                      {entry.companions ? <span>{t("tastingCompanions")}: {entry.companions}</span> : null}
                    </div>
                  ) : null}
                </>
              )}
            </article>
          ))}
        </div>
      ) : (
        <p className="empty-state">{t("noTastingHistory")}</p>
      )}
    </div>
  );
}

export function tastingArchiveSearchText(entry: TastingArchiveEntry) {
  return [
    entry.note,
    entry.enjoyment,
    entry.occasion,
    entry.pairing,
    entry.companions,
  ]
    .join(" ")
    .toLowerCase();
}

export function tastingArchiveItemToWine(item: TastingArchiveApiItem): Wine {
  return {
    id: item.wine_id,
    details_loaded: false,
    shared_data_features: [],
    shared_data_updated_at: null,
    strategy_purposes: [],
    household_id: "",
    name: item.wine_name,
    producer: item.wine_producer,
    vintage: item.wine_vintage,
    quantity: 0,
    currency: "CHF",
    price: "0",
    sale_price: null,
    glass_price: null,
    pour_size_ml: 100,
    reorder_threshold: 2,
    reorder_enabled: true,
    commercial_status: "active",
    open_bottle_ml: 0,
    current_value: null,
    value_not_found: false,
    status: item.wine_status,
    en_primeur: false,
    format: item.wine_format,
    type: item.wine_type,
    region: item.wine_region,
    appellation: item.wine_appellation,
    merchant: "",
    order_date: null,
    expected_delivery: null,
    owner_share_pct: "100",
    notes: "",
    ai_notes: "",
    drink_from: null,
    drink_peak_from: null,
    drink_peak_to: null,
    drink_to: null,
    drink_window_notes: "",
    ai_value_notes: "",
    ai_value_estimated_at: null,
    rating: 0,
    owners: [],
    tags: [],
    grapes: [],
    grapes_source_url: "",
    grapes_source_title: "",
    grapes_verified_at: null,
    grapes_not_applicable: false,
    scores: [],
    scores_not_applicable: false,
    vineyard_name: "",
    vineyard_locality: "",
    vineyard_country: "",
    vineyard_latitude: null,
    vineyard_longitude: null,
    vineyard_precision: "",
    vineyard_source_url: "",
    vineyard_source_title: "",
    vineyard_notes: "",
    vineyard_verified_at: null,
    vineyard_not_found: false,
    photo_thumbnail_url: "",
    photo_detail_url: "",
    tasting_history: [],
    value_history: [],
  };
}

function TasteHeartScale({ score, confidence, locale, compact = false, className = "" }: { score: number; confidence: number; locale: Locale; compact?: boolean; className?: string }) {
  const hearts = heartsFromScore(score);
  const provisional = confidence < 0.3;
  const label = locale === "it" ? `${provisional ? "Affinità iniziale" : "Affinità personale"}: ${hearts} su 6` : `${provisional ? "Early affinity" : "Personal affinity"}: ${hearts} out of 6`;
  return <span className={`taste-heart-rating${provisional ? " provisional" : ""}${compact ? " compact" : ""}${className ? ` ${className}` : ""}`} aria-label={label} title={label}>
    {Array.from({ length: 6 }, (_, index) => <span key={index} className={heartClass(hearts, index)} aria-hidden="true">♥</span>)}
  </span>;
}

type TasteMatchWaiter = {
  resolve: (match: TasteMatch | null) => void;
  reject: (error: unknown) => void;
};

const tasteMatchQueue = new Map<string, TasteMatchWaiter[]>();
let tasteMatchQueueTimer: ReturnType<typeof setTimeout> | null = null;

async function flushTasteMatchQueue() {
  tasteMatchQueueTimer = null;
  const batch = new Map(tasteMatchQueue);
  tasteMatchQueue.clear();
  const wineIds = [...batch.keys()];
  try {
    const responses = await Promise.all(
      Array.from({ length: Math.ceil(wineIds.length / 100) }, (_, index) =>
        api<TasteMatchBatchResponse>("/api/v1/taste-profile/wines/matches", {
          method: "POST",
          body: JSON.stringify({ wine_ids: wineIds.slice(index * 100, (index + 1) * 100) }),
        }),
      ),
    );
    const matches = Object.assign({}, ...responses.map((response) => response.matches));
    batch.forEach((waiters, wineId) => {
      const match = matches[wineId] ?? null;
      waiters.forEach(({ resolve }) => resolve(match));
    });
  } catch (error) {
    batch.forEach((waiters) => waiters.forEach(({ reject }) => reject(error)));
  }
}

function requestTasteMatch(wineId: string): Promise<TasteMatch | null> {
  return new Promise((resolve, reject) => {
    tasteMatchQueue.set(wineId, [...(tasteMatchQueue.get(wineId) ?? []), { resolve, reject }]);
    if (tasteMatchQueueTimer === null) {
      tasteMatchQueueTimer = setTimeout(() => void flushTasteMatchQueue(), 20);
    }
  });
}

export function TasteHearts({ wineId, locale, compact = false, className = "" }: { wineId: string; locale: Locale; compact?: boolean; className?: string }) {
  const [match, setMatch] = useState<TasteMatch | null>(null);
  const [visible, setVisible] = useState(false);
  const anchorRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    setMatch(null);
    setVisible(false);
    const target = anchorRef.current?.parentElement;
    if (!target || typeof IntersectionObserver === "undefined") {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry?.isIntersecting) return;
      setVisible(true);
      observer.disconnect();
    }, { rootMargin: "160px 0px" });
    observer.observe(target);
    return () => observer.disconnect();
  }, [wineId]);

  useEffect(() => {
    if (!visible) return;
    let active = true;
    requestTasteMatch(wineId)
      .then((result) => { if (active) setMatch(result); })
      .catch(() => { if (active) setMatch(null); });
    return () => { active = false; };
  }, [visible, wineId]);

  return <span ref={anchorRef} className="taste-heart-anchor">
    {match && match.score !== null ? <TasteHeartScale score={match.score} confidence={match.confidence} locale={locale} compact={compact} className={className} /> : null}
  </span>;
}

function TasteNote({ wineId, locale }: { wineId: string; locale: Locale }) {
  const italian = locale === "it";
  const [match, setMatch] = useState<TasteMatch | null>(null);

  useEffect(() => {
    let active = true;
    setMatch(null);
    requestTasteMatch(wineId)
      .then((result) => { if (active) setMatch(result); })
      .catch(() => { if (active) setMatch(null); });
    return () => { active = false; };
  }, [wineId]);

  if (!match || match.score === null) return null;
  const score = Math.round(match.score * 100);

  return <aside className="taste-note" aria-label={italian ? "Nota di gusto" : "Taste note"}>
    <div className="taste-note-heading">
      <TasteHeartScale score={match.score} confidence={match.confidence} locale={locale} />
      <div><span>{italian ? "Nota di gusto" : "Taste note"}</span><strong>{italian ? `${score}% in sintonia con i tuoi gusti` : `${score}% aligned with your taste`}</strong></div>
      <i aria-hidden="true">✦</i>
    </div>
    {match.matching_traits.length ? <p>{italian ? "In sintonia: " : "Aligned traits: "}{match.matching_traits.map((trait) => tasteTraitLabel(trait, locale)).join(", ")}.</p> : <p>{tasteBasisNote(match, italian) || (italian ? "Questo vino è compatibile con il tuo profilo personale." : "This wine is compatible with your personal profile.")}</p>}
    {match.conflicting_traits.length ? <small>{italian ? "Da esplorare: " : "To explore: "}{match.conflicting_traits.map((trait) => tasteTraitLabel(trait, locale)).join(", ")}.</small> : null}
  </aside>;
}

export function WineDetail({
  wine,
  session,
  auditEntries,
  auditHasMore = false,
  onLoadMoreAudit,
  canGenerate,
  canWrite,
  saving,
  generating,
  onGenerate,
  onOpenPairing,
  onToggleValueAiExclusion,
  onToggleGrapesAiExclusion,
  onToggleScoresAiExclusion,
  onUpdateRating,
  onConsume,
  onLotsChanged,
  restaurantMode = false,
  salesHistory = null,
  salesHistoryLoading = false,
  onSell,
  onUpdateCommercialStatus,
  onUpdateTastingEntry,
  onDeleteTastingEntry,
  marketAuditEntry,
  onOpenMarketView,
  coOwnershipSection,
  photoActions,
  photoSuggestion,
  onUseSuggestedPhoto,
  onDismissSuggestedPhoto,
  showBottlePhoto = false,
  focusStorageRequestId = null,
  t,
  locale,
}: {
  wine: Wine;
  session: Session | null;
  auditEntries: AiAuditLog[];
  /** More AI audit entries exist beyond the ones shown (they load 10 at a time). */
  auditHasMore?: boolean;
  onLoadMoreAudit?: () => Promise<void>;
  canGenerate: boolean;
  canWrite: boolean;
  saving: boolean;
  generating: string;
  onGenerate: (feature: WineAiFeature) => void;
  onOpenPairing: () => void;
  onToggleValueAiExclusion: (excluded: boolean) => void;
  onToggleGrapesAiExclusion: (excluded: boolean) => void;
  onToggleScoresAiExclusion: (excluded: boolean) => void;
  onUpdateRating: (rating: string) => Promise<void>;
  onConsume: (payload: ConsumeWineDraft) => Promise<void>;
  onLotsChanged: () => Promise<void> | void;
  restaurantMode?: boolean;
  salesHistory?: WineSalesHistory | null;
  salesHistoryLoading?: boolean;
  onSell: (payload: WineSaleDraft) => Promise<void>;
  onUpdateCommercialStatus: (status: Wine["commercial_status"]) => Promise<void>;
  onUpdateTastingEntry: (wine: Wine, entryId: string, payload: ConsumeWineDraft) => Promise<void>;
  onDeleteTastingEntry: (wine: Wine, entryId: string) => Promise<void>;
  marketAuditEntry: AiAuditLog | null;
  onOpenMarketView: (entry: AiAuditLog) => void;
  coOwnershipSection?: ReactNode;
  photoActions?: ReactNode;
  photoSuggestion?: WinePhotoSuggestion | null;
  onUseSuggestedPhoto?: (sourceWineId: string) => void;
  onDismissSuggestedPhoto?: () => void;
  showBottlePhoto?: boolean;
  focusStorageRequestId?: number | null;
  t: (key: TranslationKey) => string;
  locale: Locale;
}) {
  /** Open 06 Notes and history and bring its co-ownership part into view (the 01 "Manage" link). */
  function openCoOwnership(from: HTMLElement) {
    const detail = from.closest(".wine-detail") || document;
    const history = detail.querySelector<HTMLDetailsElement>('[data-wine-detail-section="06"]');
    if (history) history.open = true;
    window.requestAnimationFrame(() => {
      const target = detail.querySelector<HTMLElement>(".coownership-workspace") || history;
      target?.scrollIntoView({ behavior: "smooth", block: "start" });
      target?.focus({ preventScroll: true });
    });
  }

  // Asks the storage section to open on the rack: from outside (a Sommelier answer, a list chip) or from the place line.
  // Local, so moving to another wine in the same detail does not reopen it.
  const [storageFocus, setStorageFocus] = useState<number | null>(null);
  useEffect(() => { setStorageFocus(null); }, [wine.id]);
  useEffect(() => { if (focusStorageRequestId !== null) setStorageFocus((current) => (current || 0) + 1); }, [focusStorageRequestId]);
  const rackEnabled = Boolean(session && !session.is_free_tier);
  const inRack = rackEnabled && (wine.storage_allocations || []).some((item) => item.slot_row && item.quantity > 0);

  const drinkStart = wine.drink_from || Number(wine.vintage) || new Date().getFullYear();
  const drinkEnd = wine.drink_to || drinkStart;
  const peakStart = wine.drink_peak_from || drinkStart;
  const peakEnd = wine.drink_peak_to || drinkEnd;
  const span = Math.max(drinkEnd - drinkStart, 1);
  const peakLeft = Math.min(Math.max(((peakStart - drinkStart) / span) * 100, 0), 96);
  const peakWidth = Math.max(((peakEnd - peakStart) / span) * 100, 4);
  const peakRightBound = Math.max(100 - peakLeft, 4);
  const currentYear = new Date().getFullYear();
  const currentYearInWindow = currentYear >= drinkStart && currentYear <= drinkEnd;
  const currentYearLeft = Math.min(Math.max(((currentYear - drinkStart) / span) * 100, 0), 100);
  const peakCenter = Math.min(Math.max(peakLeft + Math.min(peakWidth, peakRightBound) / 2, 0), 100);
  const arcHeightAt = (progress: number) => 122 - 88 * Math.sin((progress / 100) * Math.PI);
  const currentArcTop = arcHeightAt(currentYearLeft);
  const peakArcTop = arcHeightAt(peakCenter);
  // The detail is mounted twice (side panel and phone sheet): one gradient id per instance.
  const curveGradientId = `maturity-curve-${useId().replace(/:/g, "")}`;
  const maturityPhaseLabel = currentYear < drinkStart
    ? t("youngWine")
    : currentYear > drinkEnd
      ? t("pastWindow")
      : currentYear >= peakStart && currentYear <= peakEnd
        ? t("idealWindow")
        : t("youngWine");
  const [consumeDraft, setConsumeDraft] = useState<ConsumeWineDraft>(emptyConsumeWineDraft);
  const [maturityCheck, setMaturityCheck] = useState(emptyMaturityCheck);
  const [saleDraft, setSaleDraft] = useState<WineSaleDraft>({ sold_at: new Date().toISOString().slice(0, 10), quantity: "1", unit_sale_price: wine.sale_price || "", note: "", sale_kind: "bottle" });
  const [glassSaleDraft, setGlassSaleDraft] = useState<WineSaleDraft>({ sold_at: new Date().toISOString().slice(0, 10), quantity: "1", unit_sale_price: wine.glass_price || "", note: "", sale_kind: "glass" });
  const [aiToolsOpen, setAiToolsOpen] = useState(false);
  // When AI notes finish generating, open 06 Notes and history and bring the new note into view.
  const notesGrid = useRef<HTMLDivElement | null>(null);
  const notesBeforeGenerate = useRef<string | null>(null);
  useEffect(() => {
    if (generating === "notes") {
      notesBeforeGenerate.current ??= wine.ai_notes;
      return;
    }
    if (notesBeforeGenerate.current === null) return;
    const changed = wine.ai_notes && wine.ai_notes !== notesBeforeGenerate.current;
    notesBeforeGenerate.current = null;
    const grid = notesGrid.current;
    if (!changed || !grid) return;
    const history = grid.closest("details");
    if (history) history.open = true;
    window.requestAnimationFrame(() => grid.scrollIntoView({ behavior: "smooth", block: "start" }));
  }, [generating, wine.ai_notes]);
  const [activeOperation, setActiveOperation] = useState<"consume" | "sale" | "glass" | "exit" | null>(null);
  const [drinkNotesExpanded, setDrinkNotesExpanded] = useState(false);
  const [originMapOpenRequest, setOriginMapOpenRequest] = useState(0);
  const consumePanelRef = useRef<HTMLDetailsElement>(null);
  const salePanelRef = useRef<HTMLDetailsElement>(null);
  const exitPanelRef = useRef<HTMLDetailsElement>(null);
  const glassSalePanelRef = useRef<HTMLDetailsElement>(null);
  const wineDetailRef = useRef<HTMLElement>(null);
  const [loadingMoreAudit, setLoadingMoreAudit] = useState(false);
  const wineTintStyle = useWineTint(showBottlePhoto ? wine.photo_thumbnail_url || wine.photo_detail_url : "", wineTone(wine.type));
  const hasMarketEvidence = marketAuditEntry ? auditMarketSources(marketAuditEntry).length > 0 || Boolean(auditMarketNote(marketAuditEntry)) : false;
  const detailValue = formatMoney(wine.current_value || wine.price, wine.currency, locale);
  const collectorSignals = [
    Number(wine.price || 0) === 0.01
      ? { key: "gift", label: locale === "it" ? "Omaggio" : "Gift" }
      : null,
    wine.ai_value_estimated_at
      ? { key: "value", label: locale === "it" ? "Valore aggiornato" : "Value updated" }
      : null,
    wine.vineyard_verified_at
      ? { key: "origin", label: locale === "it" ? "Origine documentata" : "Origin documented" }
      : null,
  ].filter((signal): signal is { key: string; label: string } => signal !== null);
  const originPreview = (wine.vineyard_latitude !== null && wine.vineyard_longitude !== null) || wine.region || wine.appellation ? <button type="button" className="wine-origin-preview" onClick={() => setOriginMapOpenRequest((current) => current + 1)}>
    <AppIcon name="location" />
    <span>{locale === "it" ? "Origine" : "Origin"}</span>
  </button> : null;
  const photoOriginActions = photoActions || originPreview ? <div className="detail-photo-actions detail-photo-origin-actions">{photoActions}{originPreview}</div> : null;
  const sharedFeatureLabels: Record<Wine["shared_data_features"][number], string> = {
    notes: locale === "it" ? "note" : "notes",
    drink_window: locale === "it" ? "finestra di beva" : "drink window",
    value: locale === "it" ? "valore" : "value",
    grapes: locale === "it" ? "uvaggio" : "grapes",
    scores: locale === "it" ? "punteggi" : "scores",
  };
  const missingAiData = [
    !wine.ai_notes ? sharedFeatureLabels.notes : "",
    !(wine.drink_from && wine.drink_to) ? sharedFeatureLabels.drink_window : "",
    wine.current_value === null || wine.current_value === undefined || wine.current_value === "" ? sharedFeatureLabels.value : "",
    !wine.grapes_not_applicable && (!Array.isArray(wine.grapes) || !wine.grapes.length) ? sharedFeatureLabels.grapes : "",
    !wine.scores_not_applicable && (!Array.isArray(wine.scores) || !wine.scores.length) ? sharedFeatureLabels.scores : "",
  ].filter(Boolean);
  const commercialStatuses: Array<{ value: Wine["commercial_status"]; label: string }> = [
    { value: "active", label: locale === "it" ? "In carta" : "On the list" },
    { value: "clearing_out", label: locale === "it" ? "A esaurimento" : "Clearing out" },
    { value: "suspended", label: locale === "it" ? "Sospeso" : "Suspended" },
    { value: "off_list", label: locale === "it" ? "Fuori carta" : "Off list" },
  ];
  const commercialStatus = commercialStatuses.find((item) => item.value === wine.commercial_status) || commercialStatuses[0];
  const storageOptions = wine.storage_allocations || [];
  const storageOptionLabel = (allocation: (typeof storageOptions)[number]) => allocation.location_id
    ? `${allocation.location_name}${allocation.bin_name ? ` · ${allocation.bin_name}` : ""}${allocation.slot_row && allocation.slot_column ? ` · ${slotLabel({ row: allocation.slot_row, column: allocation.slot_column, front: Boolean(allocation.slot_front) }, locale)}` : ""} (${allocation.quantity})`
    : `${locale === "it" ? "Da collocare" : "Unassigned"} (${allocation.quantity})`;

  useEffect(() => {
    setConsumeDraft(emptyConsumeWineDraft());
    setMaturityCheck(emptyMaturityCheck());
    setSaleDraft({ sold_at: new Date().toISOString().slice(0, 10), quantity: "1", unit_sale_price: wine.sale_price || "", note: "", sale_kind: "bottle" });
    setGlassSaleDraft({ sold_at: new Date().toISOString().slice(0, 10), quantity: "1", unit_sale_price: wine.glass_price || "", note: "", sale_kind: "glass" });
    setAiToolsOpen(false);
    setActiveOperation(null);
    setDrinkNotesExpanded(false);
    setOriginMapOpenRequest(0);
  }, [restaurantMode, wine.id]);

  async function submitConsume(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (consumeDraft.memory_photo_processing) return;
    const aging = maturityProposal(wine, consumeDraft.consumed_at, maturityCheck.verdict);
    await onConsume(consumeDraft);
    if (aging && (maturityCheck.saveLabel || maturityCheck.thisVintage)) {
      // The window change is its own request: a failure here leaves the recorded bottle as it is.
      await saveLabelAging(wine.id, aging, maturityCheck.saveLabel).then(() => onLotsChanged()).catch(() => undefined);
    }
    setConsumeDraft(emptyConsumeWineDraft());
    setMaturityCheck(emptyMaturityCheck());
    setActiveOperation(null);
  }

  async function submitSale(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await onSell(saleDraft);
    setSaleDraft((current) => ({ ...current, quantity: "1", note: "" }));
    setActiveOperation(null);
  }

  async function submitGlassSale(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await onSell(glassSaleDraft);
    setGlassSaleDraft((current) => ({ ...current, quantity: "1", note: "" }));
    setActiveOperation(null);
  }

  function revealAction(operation: "consume" | "sale" | "glass" | "exit", panel: { current: HTMLDetailsElement | null }) {
    setActiveOperation(operation);
    window.requestAnimationFrame(() => {
      panel.current?.setAttribute("open", "");
      panel.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  }

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const wineDetail = wineDetailRef.current;
      if (!wineDetail || !event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || target?.closest("input, textarea, select, [contenteditable='true']")) return;

      const sections = Array.from(wineDetail.querySelectorAll<HTMLElement>("[data-wine-detail-section]"))
        .sort((left, right) => Number(left.dataset.wineDetailSection) - Number(right.dataset.wineDetailSection));
      const requestedNumber = Number(event.key);
      let targetSection = Number.isInteger(requestedNumber)
        ? sections.find((section) => Number(section.dataset.wineDetailSection) === requestedNumber)
        : undefined;
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        const current = target?.closest<HTMLElement>("[data-wine-detail-section]");
        const currentIndex = current ? sections.indexOf(current) : -1;
        const nextIndex = event.key === "ArrowDown"
          ? Math.min(currentIndex + 1, sections.length - 1)
          : currentIndex < 0 ? sections.length - 1 : Math.max(currentIndex - 1, 0);
        targetSection = sections[nextIndex];
      }
      if (!targetSection) return;
      event.preventDefault();
      event.stopPropagation();
      if (targetSection instanceof HTMLDetailsElement) targetSection.open = true;
      window.requestAnimationFrame(() => {
        if (targetSection && wineDetail) {
          const detailRect = wineDetail.getBoundingClientRect();
          const sectionRect = targetSection.getBoundingClientRect();
          wineDetail.scrollTo({ top: wineDetail.scrollTop + sectionRect.top - detailRect.top - 12, behavior: "smooth" });
        }
        targetSection?.querySelector<HTMLElement>("summary")?.focus({ preventScroll: true });
      });
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [wine.id]);

  return (
    <section ref={wineDetailRef} className={`wine-detail tone-${wineTone(wine.type)}`} data-wine-detail-id={wine.id} style={wineTintStyle}>
      <div className="detail-hero">
        <div className="detail-title">
          {showBottlePhoto && wine.photo_detail_url ? (
            <div className="detail-bottle-photo">
              <ProgressiveBottlePhoto detailUrl={wine.photo_detail_url} thumbnailUrl={wine.photo_thumbnail_url} alt={`${wine.name} ${wine.vintage}`.trim()} />
            </div>
          ) : null}
          <div>
            <p className="eyebrow detail-wine-origin">{[wine.appellation, localizeRegion(wine.region, locale)].filter(Boolean).join(" · ") || t("wineDetail")}</p>
            <h2 className={`detail-wine-name ${wine.name.length > 34 ? "detail-wine-name--long" : wine.name.length > 20 ? "detail-wine-name--medium" : "detail-wine-name--short"}`}>
              <span>{wine.name}</span>{" "}
              {wine.vintage ? <span className="detail-wine-vintage" aria-hidden="true">{wine.vintage}</span> : null}
            </h2>
            {!restaurantMode ? canWrite ? (
              <RatingInput
                value={String(wine.rating || 0)}
                disabled={saving}
                label={t("rating")} clearLabel={locale === "it" ? "Togli valutazione" : "Clear rating"} hint={locale === "it" ? "Tieni premuta una stella per il mezzo punto" : "Hold a star for a half point"}
                onChange={(rating) => { void onUpdateRating(rating); }}
              />
            ) : wine.rating ? <StarRating value={wine.rating} label={t("rating")} /> : null : null}
            <span className="detail-wine-meta">{wine.producer}{wine.vintage ? <span className="sr-only"> · {wine.vintage}</span> : null}</span>
            {collectorSignals.length ? <div className="detail-collector-signals" aria-label={locale === "it" ? "Segnali della collezione" : "Collection signals"}>
              {collectorSignals.map((signal) => <small key={signal.key} className={`detail-collector-signal is-${signal.key}`}>
                <i aria-hidden="true" />{signal.label}
              </small>)}
            </div> : null}
            {restaurantMode ? <div className="restaurant-detail-quick-actions">
              {canWrite ? <details className={`wine-commercial-status is-${commercialStatus.value}`}>
                <summary>{commercialStatus.label}</summary>
                <div role="menu" aria-label={locale === "it" ? "Stato in carta" : "Wine list status"}>
                  {commercialStatuses.map((status) => <button type="button" role="menuitemradio" aria-checked={status.value === wine.commercial_status} key={status.value} disabled={saving || status.value === wine.commercial_status} onClick={(event) => {
                    void onUpdateCommercialStatus(status.value);
                    event.currentTarget.closest("details")?.removeAttribute("open");
                  }}>{status.label}</button>)}
                </div>
              </details> : <span className={`wine-commercial-status wine-commercial-status--readonly is-${commercialStatus.value}`}>{commercialStatus.label}</span>}
              {photoOriginActions}
              <strong>{detailValue}</strong>
            </div> : null}
            {photoSuggestion ? <aside className="detail-photo-suggestion" aria-label={locale === "it" ? "Foto disponibile" : "Available photo"}>
              <img src={photoSuggestion.thumbnail_url} alt={locale === "it" ? `Foto proposta per ${wine.name}` : `Suggested photo for ${wine.name}`} />
              <div>
                <strong>{locale === "it" ? "Foto già disponibile" : "Photo already available"}</strong>
                <small>{locale === "it" ? "Trovata nel database centrale Vinaris. Verifica annata e formato prima di usarla." : "Found in the central Vinaris database. Check vintage and bottle format before using it."}</small>
              </div>
              <div className="detail-photo-suggestion-actions">
                <button type="button" className="secondary compact" disabled={saving} onClick={onDismissSuggestedPhoto}>{locale === "it" ? "Non ora" : "Not now"}</button>
                <button type="button" className="compact" disabled={saving} onClick={() => onUseSuggestedPhoto?.(photoSuggestion.source_wine_id)}>{locale === "it" ? "Usa foto" : "Use photo"}</button>
              </div>
            </aside> : null}
          </div>
          {!restaurantMode ? <strong className="detail-current-value"><span>{t("currentValue")}</span>{detailValue}</strong> : null}
        </div>
        {canWrite && wine.quantity > 0 ? <section className="wine-detail-quick-actions" aria-label={locale === "it" ? "Azioni sul vino" : "Wine actions"}>
          <div>
            {!restaurantMode ? <button type="button" onClick={() => revealAction("consume", consumePanelRef)}>{locale === "it" ? "Registra bevuta" : "Record tasting"}</button> : null}
            <button type="button" className={restaurantMode ? "" : "secondary"} onClick={() => revealAction("sale", salePanelRef)}>{locale === "it" ? "Registra vendita" : "Record sale"}</button>
            {restaurantMode ? <button type="button" className="secondary" onClick={() => revealAction("glass", glassSalePanelRef)}>{locale === "it" ? "Registra mescita" : "Record glasses"}</button> : null}
            {!restaurantMode ? <button type="button" className="secondary wine-detail-other-exit" onClick={() => revealAction("exit", exitPanelRef)}>{locale === "it" ? "Altra uscita" : "Other exit"} <span aria-hidden="true">· {locale === "it" ? "regalo, rottura…" : "gift, breakage…"}</span></button> : null}
          </div>
        </section> : null}
        {!restaurantMode ? photoOriginActions : null}


        <Suspense fallback={<LoadingState label={locale === "it" ? "Carico la mappa" : "Loading map"} compact />}>
          <VineyardMap wine={wine} locale={locale} openRequestId={originMapOpenRequest} />
        </Suspense>

        <details className="wine-ai-tools" open={aiToolsOpen} onToggle={(event) => setAiToolsOpen(event.currentTarget.open)}>
          <summary><AppIcon name="glass-sparkle" variant="ai" />{restaurantMode ? (locale === "it" ? "Completa i dati del vino con l’AI" : "Complete wine data with AI") : (locale === "it" ? "Sommelier AI per questo vino" : "Sommelier AI for this wine")}</summary>
          {wine.shared_data_features.length ? (
            <div className="shared-wine-data-notice">
              <strong>{locale === "it" ? "Dati Vinaris riutilizzati gratuitamente" : "Vinaris data reused at no cost"}</strong>
              <span><b>{locale === "it" ? "Riutilizzati:" : "Reused:"}</b> {wine.shared_data_features.map((feature) => sharedFeatureLabels[feature]).join(" · ")}</span>
              {missingAiData.length ? <span><b>{locale === "it" ? "Ancora da verificare:" : "Still to verify:"}</b> {missingAiData.join(" · ")}</span> : null}
              <small>{locale === "it" ? "Vinaris condivide soltanto informazioni verificate; i dati manuali o privi di fonte non vengono copiati automaticamente." : "Vinaris only shares verified information; manual or unsourced data is not copied automatically."}</small>
            </div>
          ) : null}
          <div className="ai-actions detail-ai-actions">
            {canGenerate ? (
              <button type="button" className="secondary compact" disabled={Boolean(generating)} onClick={onOpenPairing}>
                <AppIcon name="glass-sparkle" variant="ai" />
                {t("pairing")}
              </button>
            ) : null}
            <button type="button" className="secondary compact wine-ai-all-button" disabled={!canGenerate || Boolean(generating)} onClick={() => onGenerate("all")}>
              <ButtonBusyContent busy={generating === "all"} idleLabel={t("runAllWineAi")} busyLabel={t("generating")} ai />
            </button>
            <small className="wine-ai-all-help">{t("runAllWineAiHelp")}</small>
            <button type="button" className="secondary compact" disabled={!canGenerate || Boolean(generating)} onClick={() => onGenerate("notes")}>
              <ButtonBusyContent busy={generating === "notes"} idleLabel={t("aiNotes")} busyLabel={t("generating")} ai />
            </button>
            <button type="button" className="secondary compact" disabled={!canGenerate || Boolean(generating)} onClick={() => onGenerate("drink-window")}>
              <ButtonBusyContent busy={generating === "drink-window"} idleLabel={t("drinkWindow")} busyLabel={t("generating")} ai />
            </button>
            <button type="button" className="secondary compact" disabled={!canGenerate || Boolean(generating) || wine.value_not_found} onClick={() => onGenerate("value")}>
              <ButtonBusyContent busy={generating === "value"} idleLabel={t("value")} busyLabel={t("generating")} ai />
            </button>
            <button type="button" className="secondary compact" disabled={!canGenerate || Boolean(generating) || wine.grapes_not_applicable} onClick={() => onGenerate("grapes")}>
              <ButtonBusyContent busy={generating === "grapes"} idleLabel={t("grapes")} busyLabel={t("generating")} ai />
            </button>
            <button type="button" className="secondary compact" disabled={!canGenerate || Boolean(generating) || wine.scores_not_applicable} onClick={() => onGenerate("scores")}>
              <ButtonBusyContent busy={generating === "scores"} idleLabel={wine.scores.length ? t("findMoreScores") : t("scores")} busyLabel={t("generating")} ai />
            </button>
          </div>
          {generating ? <AiActivity compact locale={locale} label={t("generating")} /> : null}
          <div className="detail-preference-bar detail-ai-preference-bar">
            <label className="detail-toggle-row">
              <input
                type="checkbox"
                checked={wine.value_not_found}
                disabled={!canWrite || saving}
                onChange={(event) => onToggleValueAiExclusion(event.target.checked)}
              />
              <span>{t("excludeFromAiValue")}</span>
            </label>
            <label className="detail-toggle-row">
              <input
                type="checkbox"
                checked={wine.grapes_not_applicable}
                disabled={!canWrite || saving}
                onChange={(event) => onToggleGrapesAiExclusion(event.target.checked)}
              />
              <span>{t("excludeFromAiGrapes")}</span>
            </label>
            <label className="detail-toggle-row">
              <input
                type="checkbox"
                checked={wine.scores_not_applicable}
                disabled={!canWrite || saving}
                onChange={(event) => onToggleScoresAiExclusion(event.target.checked)}
              />
              <span>{t("excludeFromAiScores")}</span>
            </label>
            {wine.value_not_found ? <small>{t("excludedFromAiValue")}</small> : null}
            {wine.grapes_not_applicable ? <small>{t("excludedFromAiGrapes")}</small> : null}
            {wine.scores_not_applicable ? <small>{t("excludedFromAiScores")}</small> : null}
          </div>
        </details>

        <div className="detail-hero-metrics">
          <div className="detail-hero-metric">
            <span>{t("status")}</span>
            <strong><WineStatusBadge status={wine.status} locale={locale} /></strong>
          </div>
          <div className="detail-hero-metric">
            <span>{t("quantity")}</span>
            <strong>{wineQuantityLabel(wine, session, locale, restaurantMode)}</strong>
          </div>
          {!restaurantMode ? <div className="detail-hero-place"><WinePlace allocations={wine.storage_allocations} locale={locale} showLabel={locale === "it" ? "Mostra nel rack" : "Show in the rack"} onShow={inRack ? () => setStorageFocus((current) => (current || 0) + 1) : undefined} /></div> : null}
      </div>

      {restaurantMode ? <section className="restaurant-wine-sales-history" aria-busy={salesHistoryLoading}>
        <div className="restaurant-wine-sales-history-heading">
          <div>
            <p className="eyebrow">{locale === "it" ? "Andamento" : "Performance"}</p>
            <h3>{locale === "it" ? "Vendite del vino · ultimi 12 mesi" : "Wine sales · last 12 months"}</h3>
          </div>
          {salesHistory ? <strong>{formatMoney(salesHistory.revenue, salesHistory.currency, locale)}</strong> : null}
        </div>
        {salesHistoryLoading ? <LoadingState label={locale === "it" ? "Carico lo storico vendite" : "Loading sales history"} compact /> : salesHistory?.series.length ? <>
          <div className="restaurant-wine-sales-history-kpis">
            <span><b>{salesHistory.bottles}</b> {locale === "it" ? "bottiglie vendute" : "bottles sold"}</span>
            <span><b>{salesHistory.glasses}</b> {locale === "it" ? "calici serviti" : "glasses served"}</span>
            <span><b>{formatMoney(salesHistory.gross_margin, salesHistory.currency, locale)}</b> {locale === "it" ? "margine lordo" : "gross margin"}</span>
          </div>
          <Suspense fallback={<div className="restaurant-wine-sales-history-chart" />}>
            <div className="restaurant-wine-sales-history-chart">
              <TimeSeriesChart
                ariaLabel={locale === "it" ? "Evoluzione dei ricavi del vino" : "Wine revenue trend"}
                locale={locale}
                currency={salesHistory.currency}
                height={176}
                mobileHeight={150}
                points={salesHistory.series.map((point) => ({ timestampMs: new Date(`${point.date}T12:00:00`).getTime(), value: Number(point.revenue), tone: "manual" as const }))}
              />
            </div>
          </Suspense>
        </> : <p className="empty-state">{locale === "it" ? "Nessuna vendita registrata negli ultimi 12 mesi." : "No sales recorded in the last 12 months."}</p>}
      </section> : null}

      {(wine.drink_from || wine.drink_to) ? (
          <div className="drink-window detail-hero-window">
            <div className="section-heading">
              <h3>{t("drinkingWindow")}</h3>
              <span>{drinkStart}-{drinkEnd}</span>
            </div>
            <p className="maturity-horizon-status" aria-hidden="true">{maturityPhaseLabel} · {currentYear}</p>
            <div
              className={`maturity-horizon${currentYearInWindow ? " is-active" : ""}`}
              role="img"
              aria-label={`${t("drinkingWindow")}: ${drinkStart}–${drinkEnd}. ${t("peakLabel")}: ${peakStart}–${peakEnd}. ${t("currentYear")}: ${currentYear}, ${maturityPhaseLabel}.`}
              style={{
                "--peak-left": `${peakLeft}%`,
                "--peak-width": `${Math.min(peakWidth, peakRightBound)}%`,
                "--current-left": `${currentYearLeft}%`,
                "--current-top": `${(currentArcTop / 170) * 100}%`,
                "--peak-center": `${peakCenter}%`,
                "--peak-top": `${(peakArcTop / 170) * 100}%`,
              } as CSSProperties}
            >
              <div className="maturity-horizon-peak-zone" aria-hidden="true" />
              <svg className="maturity-horizon-curve" viewBox="0 0 520 170" preserveAspectRatio="none" aria-hidden="true">
                <defs>
                  <linearGradient id={curveGradientId} x1="0" y1="0" x2="1" y2="0">
                    <stop offset="0%" stopColor="var(--drink-young)" />
                    <stop offset={`${peakLeft}%`} stopColor="var(--drink-young)" />
                    <stop offset={`${Math.min(peakLeft + Math.min(peakWidth, peakRightBound) / 2, 100)}%`} stopColor="var(--drink-ideal)" />
                    <stop offset={`${Math.min(peakLeft + Math.min(peakWidth, peakRightBound), 100)}%`} stopColor="var(--drink-ideal)" />
                    <stop offset="100%" stopColor="var(--drink-past)" />
                  </linearGradient>
                </defs>
                <path className="maturity-horizon-shadow" d="M18 122 C100 116 136 28 260 25 C384 28 420 116 502 122" />
                <path className="maturity-horizon-line" pathLength={1} d="M18 122 C100 116 136 28 260 25 C384 28 420 116 502 122" stroke={`url(#${curveGradientId})`} />
              </svg>
              <span className="maturity-horizon-peak" aria-hidden="true"><i /></span>
              <span className="maturity-horizon-current" aria-hidden="true"><i /></span>
              <div className="maturity-horizon-years" aria-hidden="true">
                <span>{drinkStart}</span>
                <span>{t("peakLabel")} {peakStart}-{peakEnd}</span>
                <span>{drinkEnd}</span>
              </div>
            </div>
            {wine.drink_window_notes ? <div className={`drink-window-copy${drinkNotesExpanded ? " is-expanded" : ""}`}>
              <p>{wine.drink_window_notes}</p>
              {wine.drink_window_notes.length > 180 ? <button type="button" className="secondary compact drink-window-copy-toggle" aria-expanded={drinkNotesExpanded} onClick={() => setDrinkNotesExpanded((current) => !current)}>
                {drinkNotesExpanded ? (locale === "it" ? "Mostra meno" : "Show less") : (locale === "it" ? "Mostra altro" : "Show more")}
              </button> : null}
            </div> : null}
            {/* onLotsChanged reloads the wine list: the rule rewrites every vintage of the label. */}
            {!restaurantMode ? <LabelAgingRow wine={wine} canWrite={canWrite} locale={locale} onWinesChanged={onLotsChanged} /> : null}
          </div>
        ) : null}
      </div>

      {/* Taste and character sit above the numbered sections, so 01-07 stay together as one list. */}
      {!restaurantMode ? <TasteNote wineId={wine.id} locale={locale} /> : null}
      <WineSensorySignaturePanel key={wine.id} wineId={wine.id} locale={locale} />

      <details className="detail-overview-block wine-detail-view-section" data-wine-detail-section="01" tabIndex={-1}>
        <summary className="wine-detail-structured-summary">
          <div><span>01</span><strong>{locale === "it" ? "Identit\u00e0 e disponibilit\u00e0" : "Identity and availability"}</strong></div>
          <small>{restaurantMode ? (locale === "it" ? "Formato, tipologia, acquisto e giacenza" : "Format, type, purchase and stock") : (locale === "it" ? "Formato, tipologia, giacenza e proprietà" : "Format, type, stock and ownership")}</small>
        </summary>
        {restaurantMode && canWrite ? <div className="restaurant-commercial-actions">
          {wine.commercial_status === "active" ? <button type="button" className="secondary compact" disabled={saving} onClick={() => void onUpdateCommercialStatus("clearing_out")}>{locale === "it" ? "Non riordinare più" : "Stop reordering"}</button> : null}
          {wine.commercial_status !== "active" ? <button type="button" className="secondary compact" disabled={saving} onClick={() => void onUpdateCommercialStatus("active")}>{locale === "it" ? "Riporta in carta" : "Return to list"}</button> : null}
        </div> : null}
        <div className="detail-grid detail-facts-grid">
          <DetailField label={t("format")} value={displayValue(wine.format, locale, "format")} emptyLabel={t("notSpecified")} />
          <DetailField label={t("type")} value={displayValue(wine.type, locale, "type")} emptyLabel={t("notSpecified")} />
          {!restaurantMode ? <DetailField label={t("rating")} value={wine.rating ? `${wine.rating}/6` : ""} emptyLabel={t("notSpecified")} /> : null}
          {restaurantMode ? <DetailField label={locale === "it" ? "Prezzo di vendita" : "Sale price"} value={wine.sale_price ? formatMoney(wine.sale_price, wine.currency, locale) : ""} emptyLabel={t("notSpecified")} /> : null}
          {restaurantMode ? <DetailField label={locale === "it" ? "Mescita" : "By the glass"} value={wine.glass_price ? `${formatMoney(wine.glass_price, wine.currency, locale)} · ${(wine.pour_size_ml / 100).toLocaleString(locale)} dl` : ""} emptyLabel={t("notSpecified")} /> : null}
          {restaurantMode ? <DetailField label={locale === "it" ? "Stato commerciale" : "Commercial status"} value={locale === "it" ? ({ active: "In carta", clearing_out: "A esaurimento", suspended: "Sospeso", off_list: "Fuori carta" }[wine.commercial_status] || "In carta") : ({ active: "On the list", clearing_out: "Clearing out", suspended: "Suspended", off_list: "Off list" }[wine.commercial_status] || "On the list")} emptyLabel={t("notSpecified")} /> : null}
          {restaurantMode ? <DetailField label={locale === "it" ? "Riordino" : "Reorder"} value={wine.reorder_enabled && wine.commercial_status === "active" ? `${locale === "it" ? "Attivo" : "Enabled"} · ${wine.reorder_threshold} ${locale === "it" ? "bottiglie" : "bottles"}` : (locale === "it" ? "Disattivato" : "Disabled")} emptyLabel={t("notSpecified")} /> : null}
          {restaurantMode && wine.open_bottle_ml > 0 ? <DetailField label={locale === "it" ? "Bottiglia aperta" : "Open bottle"} value={`${(wine.open_bottle_ml / 100).toLocaleString(locale)} dl`} emptyLabel={t("notSpecified")} /> : null}
          <DetailField label={t("delivery")} value={formatDisplayDate(wine.expected_delivery)} emptyLabel={t("notSpecified")} />
          {wine.en_primeur ? <DetailField label={locale === "it" ? "Acquisto" : "Purchase"} value="En primeur" emptyLabel={t("notSpecified")} /> : null}
          {!restaurantMode ? <DetailField
            label={locale === "it" ? "Proprietà" : "Ownership"}
            value={<span className="detail-ownership-value">
              <span>{hasSharedOwnership(wine)
                ? (locale === "it" ? `Condivisa · tua quota ${formatPercentage(currentUserSharePct(wine, session), locale)}` : `Shared · your share ${formatPercentage(currentUserSharePct(wine, session), locale)}`)
                : (locale === "it" ? "Solo tua" : "Yours alone")}</span>
              {coOwnershipSection ? <button type="button" className="secondary compact detail-ownership-manage" onClick={(event) => openCoOwnership(event.currentTarget)}>{locale === "it" ? "Gestisci" : "Manage"}</button> : null}
            </span>}
            emptyLabel={t("notSpecified")}
          /> : null}
        </div>
        {wine.wine_zone || wine.vineyard_locality ? <div className="detail-grid detail-facts-grid" role="group" aria-label={locale === "it" ? "Dettagli geografici" : "Geographic details"}>
          {wine.wine_zone ? <DetailField label={locale === "it" ? "Zona vitivinicola" : "Wine-growing area"} value={wine.wine_zone} emptyLabel={t("notSpecified")} /> : null}
          {wine.vineyard_locality ? <DetailField label={locale === "it" ? "Località / Comune" : "Locality / Municipality"} value={wine.vineyard_locality} emptyLabel={t("notSpecified")} /> : null}
        </div> : null}
      </details>

      <details className="detail-market-block wine-detail-view-section" data-wine-detail-section="02" tabIndex={-1}>
        <summary className="wine-detail-structured-summary">
          <div><span>02</span><strong>{locale === "it" ? "Prezzi e valore" : "Prices and value"}</strong></div>
          <small>{locale === "it" ? "Costo d'acquisto e andamento del valore" : "Purchase cost and value history"}</small>
        </summary>
        <div className="detail-grid detail-facts-grid">
          <DetailField label={t("purchasePrice")} value={formatMoney(wine.price, wine.currency, locale)} emptyLabel={t("notSpecified")} />
          <DetailField label={t("currentValue")} value={detailValue} emptyLabel={t("notSpecified")} />
          <DetailField label={t("merchant")} value={wine.merchant} emptyLabel={t("notSpecified")} />
        </div>
        <ValueHistoryChart wine={wine} t={t} locale={locale} />
        {marketAuditEntry && hasMarketEvidence ? (
          <div className="market-view-bar">
            <button type="button" className="secondary compact" onClick={() => onOpenMarketView(marketAuditEntry)}>
              {t("viewMarketSources")}
            </button>
          </div>
        ) : null}
      </details>

      {(wine.scores.length || wine.grapes.length || wine.tags.length) ? (
        <details className="detail-technical-block wine-detail-view-section" data-wine-detail-section="03" tabIndex={-1}>
          <summary className="wine-detail-structured-summary">
            <div><span>03</span><strong>{locale === "it" ? "Profilo e riconoscimenti" : "Profile and ratings"}</strong></div>
            <small>{locale === "it" ? "Uvaggi, punteggi e tag" : "Grapes, scores and tags"}</small>
          </summary>
          {wine.scores.some(score => score.verification_status !== "unverified") ? (
            <div className="detail-section">
              <h3>{t("scores")}</h3>
              <ul>
                {wine.scores.filter(score => score.verification_status !== "unverified").map((score, index) => (
                  <li key={`${score.critic}-${index}`}>
                    <strong>{score.critic} {score.score}</strong>
                    {score.note ? <span>{score.note}</span> : null}
                    {score.source_url && /^https?:\/\//.test(score.source_url) && <a href={score.source_url} target="_blank" rel="noopener noreferrer">{locale === "it" ? "Consulta la fonte" : "View source"}</a>}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {wine.scores.some(score => score.verification_status === "unverified") && <details className="detail-section unverified-score-section">
            <summary>{locale === "it" ? "Dati precedenti non verificati" : "Unverified previous data"}</summary>
            <p>{locale === "it" ? "Queste voci contengono stime o dubbi espliciti. Sono conservate per revisione, ma escluse dai punteggi mostrati in cantina." : "These entries contain estimates or explicit uncertainty. They are retained for review but excluded from cellar score badges."}</p>
            <ul>{wine.scores.filter(score => score.verification_status === "unverified").map((score, index) => <li key={index}><strong>{score.critic} {score.score}</strong><span>{score.note}</span></li>)}</ul>
          </details>}

          {wine.grapes.length ? (
            <div className="detail-section">
              <h3><i className="dashboard-section-icon" aria-hidden="true">{grapesSvgIcon()}</i>{t("grapes")}</h3>
              <div className="chip-list">
                {wine.grapes.map((grape, index) => <span key={`${grape.name}-${index}`}>{formatGrape(grape)}</span>)}
              </div>
              {wine.grapes_source_url ? (
                <small>
                  <a href={wine.grapes_source_url} target="_blank" rel="noreferrer">
                    {t("verifiedSource")}{wine.grapes_source_title ? `: ${wine.grapes_source_title}` : ""}
                  </a>
                  {wine.grapes_verified_at ? ` · ${formatDisplayDate(wine.grapes_verified_at)}` : ""}
                </small>
              ) : null}
            </div>
          ) : null}

          {wine.tags.length ? (
            <div className="detail-section">
              <h3>{t("tags")}</h3>
              <div className="chip-list">
                {wine.tags.map((tag) => <span key={tag}>{tag}</span>)}
              </div>
            </div>
          ) : null}

        </details>
      ) : null}

      {!restaurantMode ? <WineStrategySection wine={wine} locale={locale} canWrite={canWrite} onChanged={onLotsChanged} /> : null}

      {canWrite && wine.quantity > 0 ? <section className="wine-detail-operations" hidden={!activeOperation}>
        {restaurantMode ? (<>
        <details className="detail-section consume-panel sale-panel" ref={salePanelRef} hidden={activeOperation !== "sale"}>
          <summary><span>{locale === "it" ? "Registra vendita" : "Record sale"}</span></summary>
          <p className="consume-help">{locale === "it" ? "Registra la vendita senza creare una degustazione. Il costo d’acquisto viene salvato come fotografia storica del margine." : "Record a sale without creating a tasting. Purchase cost is snapshotted for historical margin reporting."}</p>
          <form className="consume-form" onSubmit={submitSale}>
            <div className="detail-grid consume-grid">
              <label><span>{locale === "it" ? "Data vendita" : "Sale date"}</span><LocalizedDateInput value={saleDraft.sold_at} onChange={(sold_at) => setSaleDraft({ ...saleDraft, sold_at })} locale={locale} disabled={saving} required ariaLabel={locale === "it" ? "Data vendita" : "Sale date"} /></label>
              <label><span>{locale === "it" ? "Bottiglie" : "Bottles"}</span><input type="number" min="1" max={wine.quantity} value={saleDraft.quantity} onChange={(event) => setSaleDraft({ ...saleDraft, quantity: event.target.value })} disabled={saving} required /></label>
              {storageOptions.length > 1 ? <label><span>{locale === "it" ? "Preleva da" : "Take from"}</span><select value={saleDraft.storage_allocation_id || ""} onChange={(event) => setSaleDraft({ ...saleDraft, storage_allocation_id: event.target.value })} required><option value="">—</option>{storageOptions.map((allocation) => <option key={allocation.id} value={allocation.id}>{storageOptionLabel(allocation)}</option>)}</select></label> : null}
              <label><span>{locale === "it" ? `Prezzo unitario (${wine.currency})` : `Unit price (${wine.currency})`}</span><input type="number" min="0" step="0.01" value={saleDraft.unit_sale_price} onChange={(event) => setSaleDraft({ ...saleDraft, unit_sale_price: event.target.value })} disabled={saving} required /></label>
            </div>
            <label><span>{locale === "it" ? "Nota vendita" : "Sale note"}</span><textarea rows={2} value={saleDraft.note} onChange={(event) => setSaleDraft({ ...saleDraft, note: event.target.value })} disabled={saving} /></label>
            <div className="form-actions"><button type="submit" disabled={saving || !saleDraft.unit_sale_price}><ButtonBusyContent busy={saving} idleLabel={locale === "it" ? "Registra vendita" : "Record sale"} busyLabel={t("working")} /></button></div>
          </form>
        </details>
        <details className="detail-section consume-panel sale-panel glass-sale-panel" ref={glassSalePanelRef} hidden={activeOperation !== "glass"}>
          <summary>
            <span>{locale === "it" ? "Mescita al bicchiere" : "Wine by the glass"}</span>
            <small>{(wine.pour_size_ml / 100).toLocaleString(locale)} dl</small>
          </summary>
          <p className="consume-help">
            {wine.open_bottle_ml > 0
              ? (locale === "it" ? `Bottiglia aperta: ${(wine.open_bottle_ml / 100).toLocaleString(locale)} dl disponibili.` : `Open bottle: ${(wine.open_bottle_ml / 100).toLocaleString(locale)} dl available.`)
              : (locale === "it" ? "La prima mescita apre automaticamente una bottiglia e ne traccia il residuo." : "The first pour automatically opens a bottle and tracks the remaining volume.")}
          </p>
          <form className="consume-form" onSubmit={submitGlassSale}>
            <div className="detail-grid consume-grid">
              <label><span>{locale === "it" ? "Data vendita" : "Sale date"}</span><LocalizedDateInput value={glassSaleDraft.sold_at} onChange={(sold_at) => setGlassSaleDraft({ ...glassSaleDraft, sold_at })} locale={locale} disabled={saving} required ariaLabel={locale === "it" ? "Data vendita" : "Sale date"} /></label>
              <label><span>{locale === "it" ? "Calici" : "Glasses"}</span><input type="number" min="1" value={glassSaleDraft.quantity} onChange={(event) => setGlassSaleDraft({ ...glassSaleDraft, quantity: event.target.value })} disabled={saving} required /></label>
              {storageOptions.length > 1 && !wine.open_bottle_ml ? <label><span>{locale === "it" ? "Apri da" : "Open from"}</span><select value={glassSaleDraft.storage_allocation_id || ""} onChange={(event) => setGlassSaleDraft({ ...glassSaleDraft, storage_allocation_id: event.target.value })} required><option value="">—</option>{storageOptions.map((allocation) => <option key={allocation.id} value={allocation.id}>{storageOptionLabel(allocation)}</option>)}</select></label> : null}
              <label><span>{locale === "it" ? `Prezzo per calice (${wine.currency})` : `Price per glass (${wine.currency})`}</span><input type="number" min="0" step="0.01" value={glassSaleDraft.unit_sale_price} onChange={(event) => setGlassSaleDraft({ ...glassSaleDraft, unit_sale_price: event.target.value })} disabled={saving} required /></label>
            </div>
            <label><span>{locale === "it" ? "Nota vendita" : "Sale note"}</span><textarea rows={2} value={glassSaleDraft.note} onChange={(event) => setGlassSaleDraft({ ...glassSaleDraft, note: event.target.value })} disabled={saving} /></label>
            <div className="form-actions"><button type="submit" disabled={saving || !glassSaleDraft.unit_sale_price}><ButtonBusyContent busy={saving} idleLabel={locale === "it" ? "Registra mescita" : "Record glasses"} busyLabel={t("working")} /></button></div>
          </form>
        </details>
      </>) : (
        <details className="detail-section consume-panel" ref={consumePanelRef} hidden={activeOperation !== "consume"}>
          <summary>
            <span>{locale === "it" ? "Registra bevuta" : "Record tasting"}</span>
          </summary>
          <p className="consume-help">{t("consumeBottleHelp")}</p>
          <form className="consume-form" onSubmit={submitConsume}>
            <div className="detail-grid consume-grid">
              <label>
                <span>{t("tastingDate")}</span>
                <LocalizedDateInput value={consumeDraft.consumed_at} onChange={(consumed_at) => setConsumeDraft({ ...consumeDraft, consumed_at })} locale={locale} disabled={saving} />
              </label>
              {storageOptions.length > 1 ? <label><span>{locale === "it" ? "Preleva da" : "Take from"}</span><select value={consumeDraft.storage_allocation_id || ""} onChange={(event) => setConsumeDraft({ ...consumeDraft, storage_allocation_id: event.target.value })} required><option value="">—</option>{storageOptions.map((allocation) => <option key={allocation.id} value={allocation.id}>{storageOptionLabel(allocation)}</option>)}</select></label> : null}
              <label>
                <span>{t("tastingRating")}</span>
                <select
                  value={consumeDraft.tasting_rating}
                  onChange={(event) => setConsumeDraft({ ...consumeDraft, tasting_rating: event.target.value })}
                  disabled={saving}
                >
                  {RATING_HALF_STEPS.map((score) => (
                    <option key={score} value={String(score)}>
                      {score === 0 ? t("notSpecified") : `${score}/6`}
                    </option>
                  ))}
                </select>
              </label>
              <label className="tasting-enjoyment-field">
                <span>{t("tastingEnjoyment")}</span>
                <TastingEnjoymentInput
                  value={consumeDraft.tasting_enjoyment}
                  disabled={saving}
                  t={t}
                  onChange={(value) => setConsumeDraft({ ...consumeDraft, tasting_enjoyment: value })}
                />
              </label>
              <label>
                <span>{t("tastingOccasion")}</span>
                <input
                  value={consumeDraft.tasting_occasion}
                  onChange={(event) => setConsumeDraft({ ...consumeDraft, tasting_occasion: event.target.value })}
                  disabled={saving}
                />
              </label>
              <label>
                <span>{t("tastingPairing")}</span>
                <input
                  value={consumeDraft.tasting_pairing}
                  onChange={(event) => setConsumeDraft({ ...consumeDraft, tasting_pairing: event.target.value })}
                  disabled={saving}
                />
              </label>
            </div>
            <PerceivedTraitsInput locale={locale} disabled={saving} wineType={wine.type} value={consumeDraft.tasting_perceived} onChange={(tasting_perceived) => setConsumeDraft({ ...consumeDraft, tasting_perceived })} />
            {vintageYear(wine) !== null ? <MaturityCheck wine={wine} consumedAt={consumeDraft.consumed_at} value={maturityCheck} onChange={setMaturityCheck} disabled={saving} locale={locale} /> : null}
            <label>
              <span>{t("tastingCompanions")}</span>
              <input
                value={consumeDraft.tasting_companions}
                onChange={(event) => setConsumeDraft({ ...consumeDraft, tasting_companions: event.target.value })}
                disabled={saving}
              />
            </label>
            <label>
              <span>{t("tastingNote")}</span>
              <textarea
                rows={3}
                value={consumeDraft.note}
                onChange={(event) => setConsumeDraft({ ...consumeDraft, note: event.target.value })}
                disabled={saving}
              />
            </label>
            <TastingMemoryPhotoInput locale={locale} value={consumeDraft.memory_photo} disabled={saving} onChange={memory_photo => setConsumeDraft(current => ({ ...current, memory_photo }))} onProcessingChange={memory_photo_processing => setConsumeDraft(current => ({ ...current, memory_photo_processing }))} />
            <div className="form-actions">
              <button type="submit" disabled={saving || consumeDraft.memory_photo_processing}>
                <ButtonBusyContent busy={saving} idleLabel={t("saveTasting")} busyLabel={t("working")} />
              </button>
            </div>
          </form>
        </details>
      )}

      {!restaurantMode ? (
        <details className="detail-section consume-panel sale-panel" ref={salePanelRef} hidden={activeOperation !== "sale"}>
          <summary><span>{locale === "it" ? "Registra vendita" : "Record sale"}</span></summary>
          <p className="consume-help">{locale === "it" ? "Registra una o più bottiglie vendute. La quantità iniziale è 1 e non può superare la giacenza disponibile." : "Record one or more sold bottles. Quantity starts at 1 and cannot exceed available stock."}</p>
          <form className="consume-form" onSubmit={submitSale}>
            <div className="detail-grid consume-grid">
              <label><span>{locale === "it" ? "Data vendita" : "Sale date"}</span><LocalizedDateInput value={saleDraft.sold_at} onChange={(sold_at) => setSaleDraft({ ...saleDraft, sold_at })} locale={locale} disabled={saving} required ariaLabel={locale === "it" ? "Data vendita" : "Sale date"} /></label>
              <label><span>{locale === "it" ? "Bottiglie vendute" : "Bottles sold"}</span><input type="number" min="1" max={wine.quantity} value={saleDraft.quantity} onChange={(event) => setSaleDraft({ ...saleDraft, quantity: event.target.value })} disabled={saving} required /></label>
              {storageOptions.length > 1 ? <label><span>{locale === "it" ? "Preleva da" : "Take from"}</span><select value={saleDraft.storage_allocation_id || ""} onChange={(event) => setSaleDraft({ ...saleDraft, storage_allocation_id: event.target.value })} required><option value="">—</option>{storageOptions.map((allocation) => <option key={allocation.id} value={allocation.id}>{storageOptionLabel(allocation)}</option>)}</select></label> : null}
              <label><span>{locale === "it" ? `Prezzo unitario (${wine.currency})` : `Unit price (${wine.currency})`}</span><input type="number" min="0" step="0.01" value={saleDraft.unit_sale_price} onChange={(event) => setSaleDraft({ ...saleDraft, unit_sale_price: event.target.value })} disabled={saving} required /></label>
            </div>
            <label><span>{locale === "it" ? "Nota vendita" : "Sale note"}</span><textarea rows={2} value={saleDraft.note} onChange={(event) => setSaleDraft({ ...saleDraft, note: event.target.value })} disabled={saving} /></label>
            <div className="form-actions"><button type="submit" disabled={saving || !saleDraft.unit_sale_price}><ButtonBusyContent busy={saving} idleLabel={locale === "it" ? "Registra vendita" : "Record sale"} busyLabel={t("working")} /></button></div>
          </form>
        </details>
      ) : null}
      {!restaurantMode ? <OtherExitPanel key={wine.id} wine={wine} session={session} locale={locale} saving={saving} panelRef={exitPanelRef} hidden={activeOperation !== "exit"} onDone={onLotsChanged} /> : null}
      </section> : null}

      <details className="detail-section wine-detail-group wine-detail-group--stock" data-wine-detail-section="05" tabIndex={-1}>
        <summary className="wine-detail-structured-summary"><div><span>05</span><strong>{locale === "it" ? "Giacenza e acquisti" : "Stock and purchases"}</strong></div><small>{locale === "it" ? "Posizione, lotti e costi" : "Location, lots and costs"}</small></summary>
        <WineStorageSection wine={wine} canWrite={canWrite} locale={locale} onChanged={onLotsChanged} focusRequestId={storageFocus} rackEnabled={rackEnabled} />
        <Suspense fallback={<LoadingState label={t("loadingData")} compact />}><WineLotsSection wine={wine} canWrite={canWrite} saving={saving} locale={locale} onChanged={onLotsChanged} /></Suspense>
        <Suspense fallback={<LoadingState label={t("loadingData")} compact />}><PurchaseDocuments wineId={wine.id} locale={locale} canWrite={canWrite} /></Suspense>
      </details>

      {(wine.ai_notes || wine.ai_value_notes || wine.notes || coOwnershipSection || (!restaurantMode && wine.tasting_history?.length)) ? <details className="detail-section wine-detail-group wine-detail-group--history" data-wine-detail-section="06" tabIndex={-1}>
        <summary className="wine-detail-structured-summary"><div><span>06</span><strong>{locale === "it" ? "Note e storia" : "Notes and history"}</strong></div><small>{locale === "it" ? "Degustazioni, appunti e propriet\u00e0" : "Tastings, notes and ownership"}</small></summary>
        {wine.ai_notes || wine.ai_value_notes || wine.notes ? <div className="notes-grid" ref={notesGrid}>
          {wine.notes ? <DetailNote title={t("notes")}>{wine.notes}</DetailNote> : null}
          {wine.ai_notes ? <DetailNote title={t("aiNotes")}>{wine.ai_notes}</DetailNote> : null}
          {wine.ai_value_notes ? <DetailNote title={t("value")}>{wine.ai_value_notes}</DetailNote> : null}
        </div> : null}

        {coOwnershipSection}

        {!restaurantMode ? <TastingHistorySection
        wine={wine}
        entries={wine.tasting_history || []}
        canWrite={canWrite}
        saving={saving}
        onUpdateEntry={onUpdateTastingEntry}
        onDeleteEntry={onDeleteTastingEntry}
        t={t}
        locale={locale}
        /> : null}
      </details> : null}

      <details className="detail-section ai-audit-detail" data-wine-detail-section="07" tabIndex={-1}>
        <summary className="wine-detail-structured-summary">
          <div><span>07</span><strong>{t("aiAudit")}</strong></div>
          <small>{auditEntries.length}{auditHasMore ? "+" : ""}</small>
        </summary>
        {auditEntries.length ? (
          <div className="audit-list">
            {auditEntries.map((entry) => (
              <div className="audit-row" key={entry.id}>
                <strong>{entry.feature.replace(/_/g, " ")}</strong>
                <span>{entry.model} · {t("reasoningEffort")}: {t(reasoningEffortTranslationKey(entry.reasoning_effort))} - {formatDisplayDate(entry.created_at)} - {entry.total_tokens.toLocaleString()} {t("tokens")} - {formatUsd(entry.estimated_cost_usd)}</span>
                <p>{entry.summary}</p>
              </div>
            ))}
            {auditHasMore && onLoadMoreAudit ? <button type="button" className="secondary compact audit-load-more" disabled={loadingMoreAudit} onClick={() => {
              setLoadingMoreAudit(true);
              void onLoadMoreAudit().finally(() => setLoadingMoreAudit(false));
            }}>{loadingMoreAudit ? (locale === "it" ? "Carico…" : "Loading…") : (locale === "it" ? "Mostra altri" : "Show more")}</button> : null}
          </div>
        ) : (
          <p className="empty-state">{t("noAiAudit")}</p>
        )}
      </details>
    </section>
  );
}

export type WishlistAiFeature = "strategy" | "purpose" | "target-price" | "grapes" | "notes";

export function WishlistDetail({
  item,
  auditEntries,
  canGenerate,
  generating,
  onGenerate,
  canWrite,
  saving,
  onRecordTasting,
  marketAuditEntry,
  onOpenMarketView,
  opportunity = null,
  marketCountry = "",
  onOffersChanged = () => undefined,
  t,
  locale,
}: {
  item: WishlistItem;
  opportunity?: WishlistOpportunity | null;
  marketCountry?: string;
  onOffersChanged?: () => void;
  auditEntries: AiAuditLog[];
  canGenerate: boolean;
  generating: string;
  onGenerate: (feature: WishlistAiFeature) => void;
  canWrite: boolean;
  saving: boolean;
  onRecordTasting: (payload: ConsumeWineDraft) => Promise<void>;
  marketAuditEntry: AiAuditLog | null;
  onOpenMarketView: (entry: AiAuditLog) => void;
  t: (key: TranslationKey) => string;
  locale: Locale;
}) {
  const [externalTastingOpen, setExternalTastingOpen] = useState(false);
  const [externalTastingDraft, setExternalTastingDraft] = useState<ConsumeWineDraft>(emptyConsumeWineDraft);
  const [tasteMatch, setTasteMatch] = useState<TasteMatch | null>(null);
  const [tasteMatchLoading, setTasteMatchLoading] = useState(false);
  useEffect(() => setTasteMatch(null), [item.id]);
  const aiMarketPrice = item.ai_market_price ? formatMoney(item.ai_market_price, item.ai_market_price_currency || item.currency, locale) : "";
  const offerPrice = item.offer_price ? formatMoney(item.offer_price, item.currency, locale) : "";
  const targetPrice = Number(item.target_price) > 0 ? formatMoney(item.target_price, item.currency, locale) : "";
  const investmentAmount = item.investment_amount ? formatMoney(item.investment_amount, item.currency, locale) : "";
  const hasMarketEvidence = marketAuditEntry ? auditMarketSources(marketAuditEntry).length > 0 || Boolean(auditMarketNote(marketAuditEntry)) : false;
  const latestStrategyAudit = auditEntries
    .filter((entry) => entry.feature === "wishlist_strategy")
    .sort((first, second) => second.created_at.localeCompare(first.created_at))[0];
  const latestPurposeAudit = auditEntries
    .filter((entry) => entry.feature === "wishlist_purpose")
    .sort((first, second) => second.created_at.localeCompare(first.created_at))[0];
  const strategyGeneratedAt = item.ai_strategy_generated_at || latestStrategyAudit?.created_at || "";
  const purposeGeneratedAt = item.ai_purpose_generated_at || latestPurposeAudit?.created_at || "";
  // "Analyse offer" and "Advice on this wine" share ai_strategy: the newer run wrote it.
  const marketVerdictIsLatest = Boolean(marketAuditEntry) && (!latestStrategyAudit || (marketAuditEntry?.created_at || "") >= latestStrategyAudit.created_at);
  const strategyLabel = marketVerdictIsLatest ? (locale === "it" ? "Valutazione offerta AI" : "AI offer evaluation") : t("aiStrategy");
  const strategyTitle = strategyGeneratedAt ? `${strategyLabel} - ${t("generatedAt")} ${formatDisplayDate(strategyGeneratedAt)}` : strategyLabel;
  const purposeTitle = purposeGeneratedAt ? `${t("aiPurpose")} - ${t("generatedAt")} ${formatDisplayDate(purposeGeneratedAt)}` : t("aiPurpose");
  const grapes = item.grapes || [];
  const grapesSourceUrl = /^https?:\/\//.test(item.grapes_source_url || "") ? item.grapes_source_url || "" : "";
  // The estimate rests on grapes and origin: refetch it when either changes.
  const sensoryKey = [item.id, item.type, item.region, item.appellation, grapes.map((grape) => grape.name).join("|")].join("::");
  async function checkTasteCompatibility() {
    setTasteMatchLoading(true);
    try {
      setTasteMatch(await api<TasteMatch>(`/api/v1/wishlist/${item.id}/taste-match`));
    } catch {
      setTasteMatch(null);
    } finally {
      setTasteMatchLoading(false);
    }
  }
  return (
    <section className={`wine-detail tone-${wineTone(item.type)}`}>
      <div className="detail-title">
        <div>
          <p className="eyebrow">{t("wishlistDetail")}</p>
          <h2><i className={`wine-dot tone-${wineTone(item.type)}`} />{item.name}</h2>
          <span>{[item.producer, item.vintage, localizeRegion(item.region, locale), item.appellation, localizeCountry(item.country, locale)].filter(Boolean).join(" - ")}</span>
        </div>
        {offerPrice || targetPrice ? <div className="wishlist-price-block">
          <span>{offerPrice ? (locale === "it" ? "PREZZO OFFERTO" : "OFFER PRICE") : (locale === "it" ? "PREZZO MASSIMO" : "MAXIMUM PRICE")}</span>
          <strong className="wishlist-price">{offerPrice || targetPrice}</strong>
        </div> : null}
      </div>
      <p>{locale === "it" ? "Valuta questo vino: confronta il prezzo offerto, verifica se incontra il tuo gusto o chiedi un consiglio sull’acquisto." : "Evaluate this wine: compare its offer price, check your taste match or ask for purchase advice."}</p>
      <div className="ai-actions">
        <button type="button" className="secondary compact" disabled={tasteMatchLoading} onClick={() => void checkTasteCompatibility()}>
          {tasteMatchLoading ? (locale === "it" ? "Verifica in corso…" : "Checking…") : (locale === "it" ? "Verifica compatibilità" : "Check compatibility")}
        </button>
        <button type="button" className="secondary compact" disabled={!canGenerate || Boolean(generating)} onClick={() => onGenerate("strategy")}>
          <ButtonBusyContent busy={generating === "strategy"} idleLabel={locale === "it" ? "Consiglio su questo vino" : "Advice on this wine"} busyLabel={t("generating")} ai />
        </button>
        <button type="button" className="secondary compact" disabled={!canGenerate || Boolean(generating)} onClick={() => onGenerate("purpose")}>
          <ButtonBusyContent busy={generating === "purpose"} idleLabel={locale === "it" ? "Bere o conservare?" : "Drink or cellar?"} busyLabel={t("generating")} ai />
        </button>
        <button type="button" className="secondary compact" disabled={!canGenerate || Boolean(generating)} onClick={() => onGenerate("target-price")}>
          <ButtonBusyContent busy={generating === "target-price"} idleLabel={locale === "it" ? "Analizza offerta" : "Analyse offer"} busyLabel={t("generating")} ai />
        </button>
        <button type="button" className="secondary compact" disabled={!canGenerate || Boolean(generating)} onClick={() => onGenerate("grapes")}>
          <ButtonBusyContent busy={generating === "grapes"} idleLabel={t("grapes")} busyLabel={t("generating")} ai />
        </button>
        <button type="button" className="secondary compact" disabled={!canGenerate || Boolean(generating)} onClick={() => onGenerate("notes")}>
          <ButtonBusyContent busy={generating === "notes"} idleLabel={t("aiNotes")} busyLabel={t("generating")} ai />
        </button>
      </div>
      {tasteMatch ? <section className="external-tasting-card wishlist-taste-match-card">
        <div>
          <span>{locale === "it" ? "IL TUO GUSTO" : "YOUR TASTE"}</span>
          <h3>{tasteMatch.score === null ? (locale === "it" ? "Affinità non ancora stimabile" : "Affinity cannot be estimated yet") : (locale === "it" ? "Compatibilità personale" : "Personal compatibility")}</h3>
          {tasteMatch.score === null ? <p>{locale === "it" ? "Servono più dati sul tuo profilo o sul carattere di questo vino. Puoi comunque tenerlo in wishlist e tornare qui dopo nuove degustazioni." : "More information is needed about your profile or this wine. You can keep it in your wishlist and check again after new tastings."}</p> : <><TasteHeartScale score={tasteMatch.score} confidence={tasteMatch.confidence} locale={locale} /><p>{tasteBasisNote(tasteMatch, locale === "it") || (locale === "it" ? `Stima basata sul tuo profilo gusto (${tasteMatch.confidence < .3 ? "ancora in formazione" : "consolidato"}) e sui dati sensoriali disponibili.` : `Estimate based on your ${tasteMatch.confidence < .3 ? "emerging" : "established"} taste profile and available sensory data.`)}</p>{tasteMatch.matching_traits.length ? <small>{locale === "it" ? `In sintonia: ${tasteMatch.matching_traits.map((trait) => tasteTraitLabel(trait, locale)).join(", ")}.` : `In tune: ${tasteMatch.matching_traits.map((trait) => tasteTraitLabel(trait, locale)).join(", ")}.`}</small> : null}{tasteMatch.conflicting_traits.length ? <small>{locale === "it" ? `Da valutare: ${tasteMatch.conflicting_traits.map((trait) => tasteTraitLabel(trait, locale)).join(", ")}.` : `Worth considering: ${tasteMatch.conflicting_traits.map((trait) => tasteTraitLabel(trait, locale)).join(", ")}.`}</small> : null}</>}
        </div>
        <button type="button" className="secondary compact" disabled={tasteMatchLoading} onClick={() => void checkTasteCompatibility()}>{locale === "it" ? "Aggiorna" : "Refresh"}</button>
      </section> : null}
      <WishlistOffers
        item={item} opportunity={opportunity} canWrite={canWrite} canUseAi={canGenerate} marketCountry={marketCountry} locale={locale} onChanged={onOffersChanged}
        marketCheck={item.ai_market_price ? {
          checkedAt: marketAuditEntry?.created_at || "",
          verdict: marketVerdictIsLatest && item.ai_strategy ? readableLegacyAiText(item.ai_strategy, "strategy") : "",
        } : null}
        onShowSources={marketAuditEntry && hasMarketEvidence ? () => onOpenMarketView(marketAuditEntry) : undefined}
        onCheckMarket={canGenerate ? () => onGenerate("target-price") : undefined}
        checkingMarket={generating === "target-price"}
      />
      <section className="external-tasting-card">
        <div>
          <span>{locale === "it" ? "ESPERIENZA PERSONALE" : "PERSONAL EXPERIENCE"}</span>
          <h3>{locale === "it" ? "L'hai assaggiato?" : "Have you tasted it?"}</h3>
          <p>{locale === "it" ? "Registra il tuo giudizio: aggiorna il profilo gusto, senza creare una bottiglia in cantina." : "Save your verdict to update your taste profile, without adding stock to the cellar."}</p>
          {item.tasting_count ? <small>{locale === "it" ? `Già assaggiato ${item.tasting_count} ${item.tasting_count === 1 ? "volta" : "volte"}` : `Tasted ${item.tasting_count} ${item.tasting_count === 1 ? "time" : "times"}`}</small> : null}
        </div>
        <button type="button" className="secondary compact" disabled={!canWrite || saving} onClick={() => setExternalTastingOpen((current) => !current)}>
          {externalTastingOpen ? (locale === "it" ? "Chiudi" : "Close") : (locale === "it" ? "Ho assaggiato" : "I tasted it")}
        </button>
      </section>
      {externalTastingOpen ? (
        <form className="consume-form external-tasting-form" onSubmit={(event) => {
          event.preventDefault();
          if (externalTastingDraft.memory_photo_processing) return;
          void onRecordTasting(externalTastingDraft).then(() => {
            setExternalTastingDraft(emptyConsumeWineDraft());
            setExternalTastingOpen(false);
          });
        }}>
          <div className="detail-grid consume-grid">
            <label><span>{t("tastingDate")}</span><LocalizedDateInput value={externalTastingDraft.consumed_at} onChange={(consumed_at) => setExternalTastingDraft((current) => ({ ...current, consumed_at }))} locale={locale} disabled={saving} /></label>
            <label><span>{t("tastingRating")}</span><select value={externalTastingDraft.tasting_rating} onChange={(event) => setExternalTastingDraft((current) => ({ ...current, tasting_rating: event.target.value }))} disabled={saving}>{RATING_HALF_STEPS.map((score) => <option key={score} value={String(score)}>{score === 0 ? t("notSpecified") : `${score}/6`}</option>)}</select></label>
            <label className="tasting-enjoyment-field"><span>{t("tastingEnjoyment")}</span><TastingEnjoymentInput value={externalTastingDraft.tasting_enjoyment} disabled={saving} t={t} onChange={(tasting_enjoyment) => setExternalTastingDraft((current) => ({ ...current, tasting_enjoyment }))} /></label>
            <label><span>{t("tastingOccasion")}</span><input value={externalTastingDraft.tasting_occasion} onChange={(event) => setExternalTastingDraft((current) => ({ ...current, tasting_occasion: event.target.value }))} disabled={saving} /></label>
            <label><span>{t("tastingPairing")}</span><input value={externalTastingDraft.tasting_pairing} onChange={(event) => setExternalTastingDraft((current) => ({ ...current, tasting_pairing: event.target.value }))} disabled={saving} /></label>
          </div>
          <TastingMemoryPhotoInput locale={locale} value={externalTastingDraft.memory_photo} disabled={saving} onChange={memory_photo => setExternalTastingDraft(current => ({ ...current, memory_photo }))} onProcessingChange={memory_photo_processing => setExternalTastingDraft(current => ({ ...current, memory_photo_processing }))} />
          <PerceivedTraitsInput locale={locale} disabled={saving} wineType={item.type} value={externalTastingDraft.tasting_perceived} onChange={(tasting_perceived) => setExternalTastingDraft((current) => ({ ...current, tasting_perceived }))} />
          <label><span>{t("tastingCompanions")}</span><input value={externalTastingDraft.tasting_companions} onChange={(event) => setExternalTastingDraft((current) => ({ ...current, tasting_companions: event.target.value }))} disabled={saving} /></label>
          <label><span>{t("tastingNote")}</span><textarea rows={3} value={externalTastingDraft.note} onChange={(event) => setExternalTastingDraft((current) => ({ ...current, note: event.target.value }))} disabled={saving} /></label>
          <div className="form-actions"><button type="submit" disabled={saving || externalTastingDraft.memory_photo_processing}><ButtonBusyContent busy={saving} idleLabel={locale === "it" ? "Salva degustazione" : "Save tasting"} busyLabel={t("saving")} /></button></div>
        </form>
      ) : null}
      {generating ? <AiActivity compact locale={locale} label={t("generating")} /> : null}
      {(item.ai_strategy && !marketVerdictIsLatest) || item.ai_purpose_advice ? (
        <div className="notes-grid wishlist-ai-summary">
          {/* The offer verdict is shown in the offers card; only general advice stays here. */}
          {item.ai_strategy && !marketVerdictIsLatest ? <DetailNote title={strategyTitle}>{readableLegacyAiText(item.ai_strategy, "strategy")}</DetailNote> : null}
          {item.ai_purpose_advice ? <DetailNote title={purposeTitle}>{readableLegacyAiText(item.ai_purpose_advice, "purpose")}</DetailNote> : null}
        </div>
      ) : null}
      <section className="wishlist-wine-profile" aria-label={locale === "it" ? "Profilo del vino" : "Wine profile"}>
        <h3>{locale === "it" ? "Profilo del vino" : "Wine profile"}</h3>
        <div className="detail-grid detail-facts-grid" role="group" aria-label={locale === "it" ? "Origine" : "Origin"}>
          <DetailField label={locale === "it" ? "Paese" : "Country"} value={localizeCountry(item.country, locale)} emptyLabel={t("notSpecified")} />
          <DetailField label={t("region")} value={localizeRegion(item.region, locale)} emptyLabel={t("notSpecified")} />
          <DetailField label={locale === "it" ? "Zona vitivinicola" : "Wine-growing area"} value={item.wine_zone || ""} emptyLabel={t("notSpecified")} />
          <DetailField label={t("appellation")} value={item.appellation} emptyLabel={t("notSpecified")} />
        </div>
        <div className="detail-section wishlist-grapes">
          <h3><i className="dashboard-section-icon" aria-hidden="true">{grapesSvgIcon()}</i>{t("grapes")}</h3>
          {grapes.length ? (
            <div className="chip-list">
              {grapes.map((grape, index) => <span key={`${grape.name}-${index}`}>{formatGrape(grape)}</span>)}
            </div>
          ) : (
            <p className="empty-state">{locale === "it" ? "Uvaggio non ancora indicato: modificalo a mano o usa “Uve” per cercarlo con una fonte verificata." : "Blend not set yet: edit it by hand or use “Grapes” to find it with a verified source."}</p>
          )}
          {grapes.length && grapesSourceUrl ? (
            <small>
              <a href={grapesSourceUrl} target="_blank" rel="noopener noreferrer">
                {t("verifiedSource")}{item.grapes_source_title ? `: ${item.grapes_source_title}` : ""}
              </a>
            </small>
          ) : null}
        </div>
        {item.ai_notes ? <div className="notes-grid"><DetailNote title={t("aiNotes")}>{item.ai_notes}</DetailNote></div> : null}
      </section>
      <WineSensorySignaturePanel key={sensoryKey} wineId={item.id} endpoint={`/api/v1/taste-profile/wishlist/${item.id}/sensory`} locale={locale} />
      <div className="detail-grid">
        <DetailField label={t("format")} value={displayValue(item.format, locale, "format")} emptyLabel={t("notSpecified")} />
        <DetailField label={t("type")} value={displayValue(item.type, locale, "type")} emptyLabel={t("notSpecified")} />
        <DetailField label={t("priority")} value={displayValue(item.priority, locale, "priority")} emptyLabel={t("notSpecified")} />
        <DetailField label={t("purpose")} value={displayValue(item.purpose, locale, "purpose")} emptyLabel={t("notSpecified")} />
        <DetailField label={t("status")} value={displayValue(item.status, locale, "status")} emptyLabel={t("notSpecified")} />
        <DetailField label={locale === "it" ? "Prezzo offerto" : "Offer price"} value={offerPrice} emptyLabel={t("notSpecified")} />
        <DetailField label={locale === "it" ? "Prezzo massimo" : "Maximum price"} value={targetPrice} emptyLabel={t("notSpecified")} />
        <DetailField label={locale === "it" ? "Capitale da investire" : "Investment budget"} value={investmentAmount} emptyLabel={t("notSpecified")} />
        <DetailField label={t("aiMarketPrice")} value={aiMarketPrice} emptyLabel={t("notSpecified")} />
        <DetailField label={t("merchant")} value={item.merchant} emptyLabel={t("notSpecified")} />
      </div>
      {item.notes || item.ai_context_note ? (
        <div className="notes-grid">
          {item.notes ? <DetailNote title={t("notes")}>{item.notes}</DetailNote> : null}
          {item.ai_context_note ? <DetailNote title={t("aiContextNote")}>{item.ai_context_note}</DetailNote> : null}
        </div>
      ) : null}

      <details className="detail-section ai-audit-detail">
        <summary>
          <span>{t("aiAudit")}</span>
          <strong>{auditEntries.length}</strong>
        </summary>
        {auditEntries.length ? (
          <div className="audit-list">
            {auditEntries.map((entry) => (
              <div className="audit-row" key={entry.id}>
                <strong>{entry.feature.replace(/_/g, " ")}</strong>
                <span>{entry.model} · {t("reasoningEffort")}: {t(reasoningEffortTranslationKey(entry.reasoning_effort))} - {formatDisplayDate(entry.created_at)} - {entry.total_tokens.toLocaleString()} {t("tokens")} - {formatUsd(entry.estimated_cost_usd)}</span>
                <p>{entry.summary}</p>
              </div>
            ))}
          </div>
        ) : (
          <p className="empty-state">{t("noAiAudit")}</p>
        )}
      </details>
    </section>
  );
}

export function WishlistPortfolioStrategyPanel({
  strategy,
  canGenerate,
  generating,
  onGenerate,
  open,
  onToggle,
  useTasteProfile,
  onUseTasteProfileChange,
  t,
}: {
  strategy: WishlistPortfolioStrategy | null;
  canGenerate: boolean;
  generating: boolean;
  onGenerate: () => void;
  open: boolean;
  onToggle: (open: boolean) => void;
  useTasteProfile: boolean;
  onUseTasteProfileChange: (value: boolean) => void;
  t: (key: TranslationKey) => string;
}) {
  const generatedAtLabel = strategy?.generated_at ? `${t("generatedAt")} ${formatDisplayDate(strategy.generated_at)}` : "";
  return (
    <details className="wine-detail wishlist-portfolio-panel wishlist-strategy-details" open={open} onToggle={(event) => onToggle((event.currentTarget as HTMLDetailsElement).open)}>
      <summary className="wishlist-strategy-summary">
        <div className="detail-title">
          <div>
            <h2>{t("wishlistPortfolioStrategy")}</h2>
            {strategy ? (
              <span className={`wishlist-strategy-status${strategy.stale ? " is-stale" : ""}`}>
                {strategy.stale ? `${t("wishlistStrategyOutdated")} · ${generatedAtLabel}` : generatedAtLabel}
              </span>
            ) : <span>{t("wishlistPortfolioStrategyHelp")}</span>}
            {strategy && !open ? (
              <div className="wishlist-strategy-preview">
                <div className="wishlist-strategy-preview-meta">
                  <strong>{strategy.item_count}</strong>
                  <span>{t("records")}</span>
                  <strong>{formatAiBudget(strategy.estimated_cost_usd)}</strong>
                  <span>{strategy.model} · {t("reasoningEffort")}: {t(reasoningEffortTranslationKey(strategy.reasoning_effort))}</span>
                  {generatedAtLabel ? <span>{generatedAtLabel}</span> : null}
                </div>
                <p>{clipUiText(strategy.buy_now || strategy.overview, 168)}</p>
              </div>
            ) : null}
          </div>
          <button type="button" className="secondary compact wishlist-strategy-cta" disabled={!canGenerate || generating} onClick={(event) => { event.preventDefault(); onGenerate(); }}>
            <ButtonBusyContent
              busy={generating}
              idleLabel={strategy ? t("refreshWishlistPortfolioStrategy") : t("generateWishlistPortfolioStrategy")}
              busyLabel={t("generating")} ai
            />
          </button>
        </div>
      </summary>
      <label className="pairing-option">
        <input
          type="checkbox"
          checked={useTasteProfile}
          onChange={(event) => onUseTasteProfileChange(event.target.checked)}
          disabled={!canGenerate || generating}
        />
        <span>{t("wishlistUseTasteProfile")}</span>
      </label>
      {strategy ? (
        <small className="wishlist-strategy-profile-status">
          {t(strategy.profile_applied ? "wishlistTasteProfileApplied" : "wishlistTasteProfileNotApplied")}
        </small>
      ) : null}
      {generating ? <AiActivity compact label={t("generating")} /> : null}
      {strategy ? (
        <>
          <div className="notes-grid">
            <DetailNote title={t("wishlistStrategyOverview")}>{strategy.overview}</DetailNote>
            <DetailNote title={t("wishlistStrategyBuyNow")}>{strategy.buy_now}</DetailNote>
            <DetailNote title={t("wishlistStrategyWaitWatch")}>{strategy.wait_watch}</DetailNote>
            <DetailNote title={t("wishlistStrategyAllocation")}>{strategy.allocation}</DetailNote>
            <DetailNote title={t("wishlistStrategyNextStep")}>{strategy.next_step}</DetailNote>
          </div>
          <div className="compare-ai-cost">
            <strong>{t("aiRequestCost")}</strong>
            <span>{formatAiBudget(strategy.estimated_cost_usd)}</span>
            <span>{strategy.model} · {t("reasoningEffort")}: {t(reasoningEffortTranslationKey(strategy.reasoning_effort))}</span>
            {generatedAtLabel ? <span>{generatedAtLabel}</span> : null}
          </div>
        </>
      ) : (
        <p className="empty-state">{t("noWishlistPortfolioStrategy")}</p>
      )}
    </details>
  );
}

export function AiUsageRow({ label, bucket }: { label: string; bucket: AiUsageBucket }) {
  return (
    <div className="usage-row">
      <strong>{label}</strong>
      <span>{bucket.requests} req</span>
      <span>{bucket.total_tokens.toLocaleString()} tokens</span>
      <span>{formatUsd(bucket.estimated_cost_usd)}</span>
    </div>
  );
}

export function ContactSupportPanel({
  t,
  draft,
  setDraft,
  saving,
  onSubmit,
}: {
  t: (key: TranslationKey) => string;
  draft: ContactSupportDraft;
  setDraft: (draft: ContactSupportDraft) => void;
  saving: boolean;
  onSubmit: (event: FormEvent<HTMLFormElement>) => Promise<void>;
}) {
  return (
    <details className="support-panel">
      <summary>
        <strong>{t("contactSupport")}</strong>
        <span>{t("contactSupportHelp")}</span>
      </summary>
      <form className="support-form" onSubmit={onSubmit}>
        <label>
          <span>{t("email")}</span>
          <input type="email" value={draft.email} onChange={(event) => setDraft({ ...draft, email: event.target.value })} required />
        </label>
        <label>
          <span>{t("subject")}</span>
          <input value={draft.subject} onChange={(event) => setDraft({ ...draft, subject: event.target.value })} minLength={3} required />
        </label>
        <label>
          <span>{t("message")}</span>
          <textarea value={draft.message} onChange={(event) => setDraft({ ...draft, message: event.target.value })} rows={5} minLength={10} required />
        </label>
        <button type="submit" disabled={saving}>
          {saving ? t("working") : t("sendSupportRequest")}
        </button>
      </form>
    </details>
  );
}

export function DashboardCarousel({ label, children, className, locale, initialIndex = 0 }: {
  label: string; children: ReactNode; className?: string; locale: Locale; initialIndex?: number;
}) {
  const scroll = useHorizontalScroll(initialIndex);
  const id = useId();
  return <div className={["dashboard-carousel-shell", className].filter(Boolean).join(" ")}>
    {scroll.overflow && <div className="dashboard-scroll-heading"><ScrollControls scroll={scroll} label={label} locale={locale} target={id} /></div>}
    <ScrollHint scroll={scroll} locale={locale} />
    <div className="dashboard-grid" id={id} aria-label={label} role="region" ref={scroll.ref} onPointerDown={scroll.interact} onKeyDown={scroll.interact}>
      {children}
    </div>
  </div>;
}
