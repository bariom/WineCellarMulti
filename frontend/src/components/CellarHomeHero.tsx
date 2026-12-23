import type { DashboardFocus, Locale, Wine } from "../types";
import { formatBottleCount } from "../domain/cellar";
import { AppIcon, type AppIconName } from "./AppIcon";
import { formatMoney } from "./panelSupport";

/** Counts and valuations use the same stock and currency rules as CollectorOverview. */
export function CellarHomeStats({ wines, readyCount, monitoringCount, locale, onNavigate }: {
  wines: Wine[]; readyCount: number; monitoringCount: number; locale: Locale; onNavigate?: (focus: DashboardFocus, initialIndex?: number) => void;
}) {
  const it = locale === "it";
  const stock = wines.filter(wine => wine.quantity > 0);
  const totals = new Map<string, number>();
  let priced = 0;
  for (const wine of stock) {
    const current = Number(wine.current_value);
    const purchase = Number(wine.price);
    const value = Number.isFinite(current) && current > 0 ? current : Number.isFinite(purchase) && purchase > 0 ? purchase : 0;
    if (value) {
      priced++;
      totals.set(wine.currency, (totals.get(wine.currency) || 0) + value * wine.quantity);
    }
  }
  function metric(icon: AppIconName, label: string, values: string[], note: string, focus: DashboardFocus, initialIndex = 0, unit = "") {
    return <article className="cellar-home-stat" tabIndex={0} aria-label={label} onClick={() => onNavigate?.(focus, initialIndex)} onKeyDown={event => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onNavigate?.(focus, initialIndex); } }}>
      <AppIcon name={icon} detailLevel="compact" />
      <h3>{label}</h3>
      <div className="cellar-home-stat-values">{values.map(value => <strong key={value}>{value}</strong>)}{unit ? <span className="cellar-home-stat-unit">{unit}</span> : null}</div>
      <p>{note}</p>
    </article>;
  }
  const unit = (count: number) => it ? (count === 1 ? "vino" : "vini") : (count === 1 ? "wine" : "wines");
  return <div className="cellar-home-intro">
    <section className="cellar-home-stats" aria-label={it ? "Riepilogo cantina" : "Cellar summary"} tabIndex={0}>
      {metric("chart", it ? "Valore cantina" : "Cellar value",
        totals.size ? [...totals].sort(([a], [b]) => a.localeCompare(b)).map(([currency, value]) => formatMoney(value, currency, locale)) : ["—"],
        it ? `Valori disponibili · ${priced}/${stock.length} vini` : `Available values · ${priced}/${stock.length} wines`, "value")}
      {metric("tasting", it ? "Pronti da bere" : "Ready to drink", [String(readyCount)], it ? "Disponibili in cantina" : "Available in your cellar", "readiness", 0, unit(readyCount))}
      {metric("bell", it ? "Da monitorare" : "To review", [String(monitoringCount)], it ? "A fine finestra o oltre" : "At or past their window", "readiness", 2, unit(monitoringCount))}
    </section>
  </div>;
}

export type CellarHomeHeroStat = { value: string; label: string };

/** Views without their own summary cards pass three figures to show on the photo. */
export function CellarHomeHero({ wines, locale, stats }: { wines: Wine[]; locale: Locale; stats?: CellarHomeHeroStat[] }) {
  const it = locale === "it";
  const bottles = wines.reduce((sum, wine) => sum + wine.quantity, 0);
  return <section className="cellar-home-hero" aria-label={it ? "La mia cantina" : "My cellar"}>
    <p className="cellar-home-kicker">{it ? "Una collezione, una passione." : "A collection. A passion."}</p>
    <h2>{it ? "La mia cantina" : "My cellar"}</h2>
    {stats?.length ? <dl className="cellar-home-hero-stats">
      {stats.map((stat) => <div key={stat.label}><dt>{stat.label}</dt><dd>{stat.value}</dd></div>)}
    </dl> : <p className="cellar-home-count">{formatBottleCount(bottles, locale)} {it ? (bottles === 1 ? "bottiglia" : "bottiglie") : (bottles === 1 ? "bottle" : "bottles")} · {wines.length} {it ? (wines.length === 1 ? "vino" : "vini") : (wines.length === 1 ? "wine" : "wines")}</p>}
  </section>;
}
