import { lazy, Suspense, useEffect, useState, type ReactNode } from "react";
import { WineValueConstellation } from "../../components/CellarAnalyticsCharts";
import { formatDisplayDate, formatMoney, wineTone } from "../../components/panelSupport";
import { formatBottleCount, formatPercentage, type CellarValueParts, type CellarValueSplit } from "../../domain/cellar";
import { localizeRegion } from "../../domain/places";
import { LOSS_EXIT_TYPES } from "../../domain/stockExits";
import { api } from "../../services/api";
import { translate, type TranslationKey } from "../../i18n";
import type { Locale, QuickWineFilter, StockMovement, Wine } from "../../types";

const TimeSeriesChart = lazy(() => import("../../components/TimeSeriesChart"));

type ValueGroup = { label: string; value: number; bottles?: number };

type ValueDashboardProps = {
  locale: Locale;
  cellarStats: { missingValue: number; sharedBottles: number; valueSplit: CellarValueSplit };
  portfolioValuePoints: Array<{ recorded_at: string; timestampMs: number; numericValue: number; priceChange?: number; flowChange?: number }>;
  applyQuickWineFilter: (filter: QuickWineFilter) => void;
  valueByCanonicalType: Array<ValueGroup & { bottles: number }>;
  valueByRegion: ValueGroup[];
  valueByProducer: ValueGroup[];
  onOpenType: (label: string) => void;
  onOpenRegion: (label: string) => void;
  renderTopValueWidget: () => ReactNode;
  /** The most valuable wines with the user's bottles of each, for the compact list on phones. */
  topValueWines: Array<{ wine: Wine; unitValue: number; bottles: number }>;
  missingValueWines: Wine[];
  openWineFromDashboard: (wine: Wine) => void;
  /** The user's share of the value of these bottles of a wine, at today's value. */
  lossValue: (wineId: string, bottles: number) => number;
  onOpenExits: () => void;
};

type Basis = "mine" | "all";
type Period = "1" | "3" | "6" | "all";
type Dimension = "type" | "region" | "producer";

/**
 * Dashboard → Value. The hero above carries the headline (the user's shares); this page
 * answers, in order: where the value sits, how it moved, what it is made of, what to do.
 */
export default function ValueDashboard({
  locale,
  cellarStats,
  portfolioValuePoints,
  applyQuickWineFilter,
  valueByCanonicalType,
  valueByRegion,
  valueByProducer,
  onOpenType,
  onOpenRegion,
  renderTopValueWidget,
  topValueWines,
  missingValueWines,
  openWineFromDashboard,
  lossValue,
  onOpenExits,
}: ValueDashboardProps) {
  const t = (key: TranslationKey) => translate(locale, key);
  const it = locale === "it";
  const [basis, setBasis] = useState<Basis>("mine");
  const [period, setPeriod] = useState<Period>("3");
  // How many windows of the chosen length back from today the chart shows: 0 is the latest.
  const [windowOffset, setWindowOffset] = useState(0);
  const [dimension, setDimension] = useState<Dimension>("type");
  const { valueSplit } = cellarStats;
  const [movements, setMovements] = useState<StockMovement[]>([]);
  useEffect(() => {
    let active = true;
    api<StockMovement[]>("/api/v1/inventory/movements?limit=500")
      .then((items) => { if (active) setMovements(items); })
      .catch(() => undefined);
    return () => { active = false; };
  }, []);
  // Losses: bottles broken or faulty in the last twelve months, on the user's share at today's value.
  const lossesSince = (() => {
    const date = new Date();
    date.setFullYear(date.getFullYear() - 1);
    return date.toISOString().slice(0, 10);
  })();
  const losses = movements
    .filter((movement) => (LOSS_EXIT_TYPES as string[]).includes(movement.movement_type) && movement.occurred_on >= lossesSince)
    .reduce((sum, movement) => ({ bottles: sum.bottles - movement.quantity_delta, value: sum.value + lossValue(movement.wine_id, -movement.quantity_delta) }), { bottles: 0, value: 0 });
  const parts: CellarValueParts = basis === "mine" || !valueSplit.shared ? valueSplit.mine : valueSplit.total;
  const bottlesLabel = (count: number) => `${formatBottleCount(count, locale)} ${t("bottles").toLowerCase()}`;
  const signedMoney = (value: number) => `${value >= 0 ? "+" : ""}${formatMoney(value, "CHF", locale)}`;

  // Where the value sits: one bar, in the cellar and awaiting delivery, en primeur hatched.
  const whereTotal = parts.cellarValue + parts.incomingValue;
  const pct = (value: number) => (whereTotal > 0 ? (value / whereTotal) * 100 : 0);
  const primeurDelta = parts.primeurCost > 0 ? parts.primeurPricedValue - parts.primeurCost : null;
  const primeurDeltaPct = primeurDelta !== null ? (primeurDelta / parts.primeurCost) * 100 : null;

  // Everything in the cellar and nothing else to say: the total is already in the headline figures.
  const showWhere = valueSplit.shared || valueSplit.total.incomingBottles > 0 || losses.bottles > 0;

  // The trend over the chosen window; the recorded range becomes the chart's caption.
  const monthsBack = (months: number) => {
    const date = new Date();
    date.setMonth(date.getMonth() - months);
    return date.getTime();
  };
  const since = period === "all" ? null : monthsBack(Number(period) * (windowOffset + 1));
  const until = period === "all" || windowOffset === 0 ? null : monthsBack(Number(period) * windowOffset);
  const trendPoints = portfolioValuePoints.filter((point) => (since === null || point.timestampMs >= since) && (until === null || point.timestampMs <= until));
  const hasEarlier = since !== null && portfolioValuePoints.some((point) => point.timestampMs < since);
  const trendFirst = trendPoints[0];
  const trendLast = trendPoints[trendPoints.length - 1];
  const trendDelta = trendFirst && trendLast && trendPoints.length >= 2 ? trendLast.numericValue - trendFirst.numericValue : null;
  // Why it moved: each change after the first point is either prices (the same bottles
  // revalued) or bottles coming in and going out. The two add up to the period's change.
  const periodChanges = trendPoints.slice(1);
  const priceDelta = periodChanges.reduce((sum, point) => sum + (point.priceChange || 0), 0);
  const flowDelta = periodChanges.reduce((sum, point) => sum + (point.flowChange || 0), 0);
  // The same start, moved by prices only: the gap to the real line is what came in or went out.
  let priceOnly = trendFirst?.numericValue ?? 0;
  const priceOnlyPoints = trendPoints.map((point, index) => {
    if (index > 0) priceOnly += point.priceChange || 0;
    return { timestampMs: point.timestampMs, value: priceOnly };
  });
  const hasFlows = periodChanges.some((point) => Math.abs(point.flowChange || 0) >= 0.5);
  // Bottles in and out per day across the charted range, so the flows read as counts, not only francs.
  // shortcut: built from the last 500 movements, so "All" can miss the oldest on very busy cellars.
  const bottleBars = (() => {
    if (!trendFirst || !trendLast) return [];
    const from = new Date(trendFirst.timestampMs).setHours(0, 0, 0, 0);
    const to = new Date(trendLast.timestampMs).setHours(23, 59, 59, 999);
    const byDay = new Map<string, { timestampMs: number; added: number; removed: number }>();
    movements.forEach((movement) => {
      const timestampMs = new Date(`${movement.occurred_on}T12:00:00`).getTime();
      if (!movement.quantity_delta || timestampMs < from || timestampMs > to) return;
      const day = byDay.get(movement.occurred_on) ?? { timestampMs, added: 0, removed: 0 };
      if (movement.quantity_delta > 0) day.added += movement.quantity_delta;
      else day.removed -= movement.quantity_delta;
      byDay.set(movement.occurred_on, day);
    });
    return [...byDay.values()].sort((first, second) => first.timestampMs - second.timestampMs);
  })();
  const bottlesIn = bottleBars.reduce((sum, bar) => sum + bar.added, 0);
  const bottlesOut = bottleBars.reduce((sum, bar) => sum + bar.removed, 0);

  const groups: ValueGroup[] = dimension === "region" ? valueByRegion : valueByProducer;
  const groupsTotal = groups.reduce((sum, item) => sum + item.value, 0);
  const groupsMax = Math.max(...groups.map((item) => item.value), 1);
  const groupLabel = (label: string) => (dimension === "region" ? localizeRegion(label, locale) || label : label);

  const basisButton = (value: Basis, label: string) => (
    <button type="button" aria-pressed={basis === value} className={basis === value ? "active" : ""} onClick={() => setBasis(value)}>{label}</button>
  );
  const periodButton = (value: Period, label: string) => (
    <button type="button" aria-pressed={period === value} className={period === value ? "active" : ""} onClick={() => { setPeriod(value); setWindowOffset(0); }}>{label}</button>
  );
  const dimensionTab = (value: Dimension, label: string) => (
    <button type="button" role="tab" aria-selected={dimension === value} className={dimension === value ? "active" : ""} onClick={() => setDimension(value)}>{label}</button>
  );

  return (
    <div className="value-dashboard">
      {showWhere ? <section className="dashboard-card value-where" aria-label={it ? "Dove si trova il valore" : "Where the value sits"}>
        <div className="value-section-head">
          <h2>{it ? "Dove si trova il valore" : "Where the value sits"}</h2>
          {valueSplit.shared ? (
            <div className="value-segmented" role="group" aria-label={it ? "Base di calcolo" : "Basis"}>
              {basisButton("mine", it ? "Mie quote" : "My shares")}
              {basisButton("all", it ? "Complessivo" : "Overall")}
            </div>
          ) : null}
        </div>
        <div className="value-where-bar" role="img" aria-label={`${it ? "In cantina" : "In the cellar"} ${formatPercentage(pct(parts.cellarValue), locale)}, ${it ? "in arrivo" : "awaiting delivery"} ${formatPercentage(pct(parts.incomingValue), locale)}`}>
          <span className="is-cellar" style={{ width: `${pct(parts.cellarValue)}%` }} />
          <span className="is-incoming" style={{ width: `${pct(parts.incomingValue - parts.primeurValue)}%` }} />
          <span className="is-primeur" style={{ width: `${pct(parts.primeurValue)}%` }} />
        </div>
        <ul className="value-where-legend">
          <li><i className="is-cellar" aria-hidden="true" />{it ? "In cantina" : "In the cellar"}</li>
          <li><i className="is-incoming" aria-hidden="true" />{it ? "In arrivo" : "Awaiting delivery"}</li>
          {parts.primeurBottles > 0 ? <li><i className="is-primeur" aria-hidden="true" />{it ? "di cui en primeur" : "of which en primeur"}</li> : null}
        </ul>
        <div className="value-where-cards">
          <div>
            <span>{it ? "In cantina" : "In the cellar"}</span>
            <strong>{formatMoney(parts.cellarValue, "CHF", locale)}</strong>
            <small>{bottlesLabel(parts.cellarBottles)}</small>
          </div>
          <div>
            <span>{it ? "In arrivo" : "Awaiting delivery"}</span>
            <strong>{formatMoney(parts.incomingValue, "CHF", locale)}</strong>
            <small>{parts.incomingBottles > 0 ? bottlesLabel(parts.incomingBottles) : (it ? "Nessuna bottiglia in arrivo" : "No bottles on the way")}</small>
          </div>
        </div>
        {parts.primeurBottles > 0 ? (
          <div className="value-primeur">
            <div className="value-primeur-head">
              <span>{it ? "Capitale en primeur in arrivo" : "En primeur capital awaiting delivery"}</span>
              <small>{bottlesLabel(parts.primeurBottles)}</small>
            </div>
            <div className="value-primeur-body">
              <div><small>{it ? "Pagato" : "Paid"}</small><strong>{parts.primeurCost > 0 ? formatMoney(parts.primeurCost, "CHF", locale) : "—"}</strong></div>
              <span aria-hidden="true">→</span>
              <div><small>{it ? "Vale oggi" : "Worth today"}</small><strong>{formatMoney(parts.primeurValue, "CHF", locale)}</strong></div>
              {primeurDelta !== null ? (
                <b className={primeurDelta < 0 ? "negative" : "positive"}>
                  {signedMoney(primeurDelta)}{primeurDeltaPct === null ? "" : ` · ${primeurDeltaPct >= 0 ? "+" : ""}${primeurDeltaPct.toFixed(1)}%`}
                </b>
              ) : null}
            </div>
          </div>
        ) : null}
        {losses.bottles > 0 ? (
          <button type="button" className="value-losses" onClick={onOpenExits}>
            <span>{it ? "Perdite negli ultimi 12 mesi" : "Losses in the last 12 months"}</span>
            <strong>−{formatMoney(losses.value, "CHF", locale)}</strong>
            <small>{bottlesLabel(losses.bottles)} {it ? "rotte o difettose" : "broken or faulty"} <span aria-hidden="true">→</span></small>
          </button>
        ) : null}
        {valueSplit.shared && cellarStats.sharedBottles > 0 ? (
          <button type="button" className="value-link" onClick={() => applyQuickWineFilter("shared")}>
            {it ? "Vedi i vini in comproprietà" : "See co-owned wines"} <span aria-hidden="true">→</span>
          </button>
        ) : null}
      </section> : null}

      <section className="dashboard-card value-trend" aria-label={t("valueEvolution")}>
        <div className="value-section-head">
          <div>
            <h2>{it ? "Andamento nel tempo" : "Over time"}</h2>
            {trendDelta !== null ? <strong className={trendDelta < 0 ? "negative" : "positive"}>{signedMoney(trendDelta)} {it ? "nel periodo" : "over the period"}</strong> : null}
            {trendDelta !== null ? (
              <ul className="value-trend-causes" aria-label={it ? "Da cosa dipende" : "What it comes from"}>
                <li data-cause="price">
                  <i aria-hidden="true" />
                  <span>{it ? "Prezzi" : "Prices"}</span>
                  <b className={priceDelta < 0 ? "negative" : "positive"}>{signedMoney(priceDelta)}</b>
                </li>
                <li data-cause="flow">
                  <i aria-hidden="true" />
                  <span>{it ? "Bottiglie entrate e uscite" : "Bottles in and out"}</span>
                  <b className={flowDelta < 0 ? "negative" : "positive"}>{signedMoney(flowDelta)}</b>
                  {bottleBars.length ? (
                    <small className="value-trend-bottles">
                      <b className="positive">+{bottlesIn}</b> / <b className="negative">−{bottlesOut}</b> {t("bottles").toLowerCase()}
                    </small>
                  ) : null}
                </li>
              </ul>
            ) : null}
          </div>
          <div className="value-segmented" role="group" aria-label={it ? "Periodo" : "Period"}>
            {periodButton("1", it ? "1 mese" : "1 month")}
            {periodButton("3", it ? "3 mesi" : "3 months")}
            {periodButton("6", it ? "6 mesi" : "6 months")}
            {periodButton("all", it ? "Tutto" : "All")}
          </div>
        </div>
        {since !== null ? (
          <div className="value-trend-window" role="group" aria-label={it ? "Sposta il periodo" : "Move the period"}>
            <button type="button" disabled={!hasEarlier} onClick={() => setWindowOffset(windowOffset + 1)} aria-label={it ? "Periodo precedente" : "Previous period"}>‹</button>
            <span>{formatDisplayDate(new Date(since).toISOString())} – {formatDisplayDate(new Date(until ?? Date.now()).toISOString())}</span>
            <button type="button" disabled={windowOffset === 0} onClick={() => setWindowOffset(windowOffset - 1)} aria-label={it ? "Periodo successivo" : "Next period"}>›</button>
          </div>
        ) : null}
        {trendPoints.length >= 2 ? (
          <Suspense fallback={<div className="portfolio-value-chart-loading" aria-label={t("valueEvolution")} />}>
            <div className="portfolio-value-chart">
              <TimeSeriesChart
                ariaLabel={t("valueEvolution")}
                locale={locale}
                currency="CHF"
                height={282}
                mobileHeight={206}
                points={trendPoints.map((point) => ({ timestampMs: point.timestampMs, value: point.numericValue }))}
                primaryLabel={it ? "Valore" : "Value"}
                secondaryPoints={hasFlows ? priceOnlyPoints : []}
                secondaryLabel={it ? "Solo prezzi" : "Prices only"}
                bars={bottleBars}
                barsLabel={t("bottles")}
              />
            </div>
          </Suspense>
        ) : (
          <p className="portfolio-value-chart-empty">{it ? "Servono almeno due rilevazioni nel periodo per mostrare l'andamento." : "At least two records in the period are needed to show the trend."}</p>
        )}
        <small className="value-caption">
          {trendFirst && trendLast ? `${it ? "Rilevazioni dal" : "Records from"} ${formatDisplayDate(trendFirst.recorded_at)} ${it ? "al" : "to"} ${formatDisplayDate(trendLast.recorded_at)} · ` : ""}
          {it
            ? "sulle tue quote, con le bottiglie presenti a ogni data"
            : "on your shares, with the bottles held at each date"}
          {hasFlows ? (it ? " · tratteggio: solo variazioni di prezzo, a bottiglie invariate" : " · dashed: price changes only, with the same bottles") : ""}
          {bottleBars.length ? (it ? " · barre: bottiglie entrate (sopra) e uscite (sotto) nel giorno" : " · bars: bottles in (above) and out (below) that day") : ""}
        </small>
      </section>

      <section className="dashboard-card value-composition" aria-label={it ? "Come si compone" : "What it is made of"}>
        <div className="value-section-head">
          <h2>{it ? "Come si compone" : "What it is made of"}</h2>
          <div className="value-segmented" role="tablist" aria-label={it ? "Dimensione" : "Dimension"}>
            {dimensionTab("type", it ? "Tipologia" : "Type")}
            {dimensionTab("region", it ? "Regione" : "Region")}
            {dimensionTab("producer", it ? "Produttore" : "Producer")}
          </div>
        </div>
        {dimension === "type" ? (
          valueByCanonicalType.length ? (
            <WineValueConstellation items={valueByCanonicalType} locale={locale} onOpen={(item) => onOpenType(item.label)} />
          ) : <p className="empty-state">{t("noActionItems")}</p>
        ) : groups.length ? (
          <ol className="value-ranking">
            {groups.map((item) => {
              const row = (
                <>
                  <span className="value-ranking-label">{groupLabel(item.label)}</span>
                  <span className="value-ranking-track" aria-hidden="true"><i style={{ width: `${Math.max((item.value / groupsMax) * 100, 3)}%` }} /></span>
                  <strong>{formatMoney(item.value, "CHF", locale)}</strong>
                  <small>{formatPercentage(groupsTotal ? (item.value / groupsTotal) * 100 : 0, locale)}</small>
                </>
              );
              return (
                <li key={item.label}>
                  {dimension === "region"
                    ? <button type="button" onClick={() => onOpenRegion(item.label)} aria-label={`${groupLabel(item.label)}: ${formatMoney(item.value, "CHF", locale)} · ${it ? "apri in cantina" : "open in cellar"}`}>{row}</button>
                    : <div>{row}</div>}
                </li>
              );
            })}
          </ol>
        ) : <p className="empty-state">{t("noActionItems")}</p>}
      </section>

      <div className="value-bottom">
        {renderTopValueWidget()}
        <section className="dashboard-card top-value-list-mobile" aria-label={it ? "I vini più preziosi" : "The most valuable wines"}>
          <div className="value-section-head">
            <h2>{it ? "I vini più preziosi" : "The most valuable wines"}</h2>
          </div>
          <div className="action-list">
            {topValueWines.map(({ wine, unitValue, bottles }) => (
              <button type="button" className="action-row" key={wine.id} onClick={() => openWineFromDashboard(wine)}>
                <span>
                  <i className={`wine-dot tone-${wineTone(wine.type)}`} />
                  <span className="chart-drilldown-row-text">
                    <span>{wine.name}</span>
                    <small>{bottlesLabel(bottles)}</small>
                  </span>
                </span>
                <strong>{formatMoney(unitValue, wine.currency, locale)}</strong>
              </button>
            ))}
          </div>
        </section>
        {missingValueWines.length ? <section className="dashboard-card value-missing" aria-label={it ? "Valori da completare" : "Values to complete"}>
          <div className="value-section-head">
            <h2>{it ? "Valori da completare" : "Values to complete"}</h2>
            {cellarStats.missingValue ? <strong>{cellarStats.missingValue}</strong> : null}
          </div>
          <div className="action-list">
            {missingValueWines.map((wine) => (
              <button type="button" className="action-row" key={wine.id} onClick={() => openWineFromDashboard(wine)}>
                <span><i className={`wine-dot tone-${wineTone(wine.type)}`} />{wine.name}</span>
                <strong>{t("value")}</strong>
              </button>
            ))}
          </div>
        </section> : null}
      </div>
    </div>
  );
}
