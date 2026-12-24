import type { Locale, MaturityPhase, Session, SortMode, ValueBreakdownItem, Wine, WineCollectionFilters, WishlistItem } from "../types";
import { normalizeWineType } from "./wineTypes";
import { placeSearchText } from "./places";

export function uniqueSorted(values: string[]) {
  return Array.from(new Set(values.map((value) => value.trim()).filter(Boolean))).sort((first, second) => first.localeCompare(second));
}

export function numberLocale(locale: Locale) {
  return locale === "it" ? "it-CH" : "en-CH";
}

export function wineGroupValue(wine: Wine, field: "type" | "region") {
  return wine[field] || (field === "type" ? "Other" : "Unknown region");
}

export function isWishlistReadyToBuy(status: string) {
  const normalized = status.trim().toLowerCase();
  return ["buy", "ready", "approved", "compra", "acquista", "pronto", "approvato"]
    .some((word) => normalized.includes(word));
}

export function wineUnitValue(wine: Wine) {
  return Number(wine.current_value || wine.price || 0);
}

export function hasVintageForDrinkWindow(wine: Wine) {
  const vintage = wine.vintage.trim().toLowerCase();
  if (!vintage) return false;
  if (["nv", "mv", "sans vintage", "non vintage", "multi vintage"].includes(vintage)) return false;
  return /\d{4}/.test(vintage);
}

export function wineIdealWindowStart(wine: Wine) {
  return wine.drink_peak_from || wine.drink_from || null;
}

export function winePriorityDrinkEnd(wine: Wine) {
  return wine.drink_to || wine.drink_peak_to || null;
}

export function isWineReadyToPrioritize(wine: Wine, currentYear: number) {
  const idealStart = wineIdealWindowStart(wine);
  const drinkEnd = winePriorityDrinkEnd(wine);
  return Boolean(idealStart && drinkEnd && idealStart <= currentYear && drinkEnd >= currentYear);
}

export function isWinePhysicallyInCellar(wine: Wine) {
  const status = wine.status.trim().toLowerCase();
  return ["delivered", "consegnato", "in_cellar", "in cellar", "in cantina"].includes(status);
}

export function isWineWindowToMonitor(wine: Wine, currentYear: number) {
  return Boolean(wine.drink_from && wine.drink_to && wine.drink_from <= wine.drink_to && wine.drink_to <= currentYear);
}

export function isWineIdealSoon(wine: Wine, currentYear: number) {
  const idealStart = wineIdealWindowStart(wine);
  return Boolean(idealStart && idealStart > currentYear && idealStart <= currentYear + 2);
}

export function isFutureDeliveryWine(wine: Wine, now: Date) {
  if (!wine.expected_delivery) return false;
  const deliveryDate = new Date(wine.expected_delivery);
  if (Number.isNaN(deliveryDate.getTime()) || deliveryDate < now) return false;
  const status = wine.status.trim().toLowerCase();
  const deliveredStatuses = ["delivered", "consegnato", "bevuto", "consumed", "cancelled", "canceled", "annullato"];
  if (deliveredStatuses.some((value) => status.includes(value))) return false;
  return true;
}

// The expected date has passed (by calendar day, so a delivery due today is not
// yet late) and the wine is neither received, waiting for pickup nor closed.
export function isMissedDeliveryWine(wine: Wine, now: Date) {
  const due = (wine.expected_delivery || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(due)) return false;
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  if (due >= today || isWinePhysicallyInCellar(wine) || isToCollectWine(wine)) return false;
  const status = wine.status.trim().toLowerCase();
  return !["delivered", "consegnato", "bevuto", "consumed", "cancelled", "canceled", "annullato"].some((value) => status.includes(value));
}

export function isToCollectWine(wine: Wine) {
  const status = wine.status.trim().toLowerCase();
  return ["collect", "pickup", "ritir"].some((value) => status.includes(value));
}

/** Ordered, shipped or waiting for pickup: bought, but not in the cellar yet. */
export function isWineAwaitingDelivery(wine: Wine) {
  const status = wine.status.trim().toLowerCase();
  return ["order", "ordin", "ship", "sped", "transit", "collect", "pickup", "ritir"].some((value) => status.includes(value));
}

export type CellarValueParts = {
  cellarValue: number; cellarBottles: number;
  incomingValue: number; incomingBottles: number;
  primeurBottles: number; primeurValue: number; primeurCost: number; primeurPricedValue: number;
};

export type CellarValueSplit = { total: CellarValueParts; mine: CellarValueParts; shared: boolean };

const emptyValueParts = (): CellarValueParts => ({
  cellarValue: 0, cellarBottles: 0,
  incomingValue: 0, incomingBottles: 0,
  primeurBottles: 0, primeurValue: 0, primeurCost: 0, primeurPricedValue: 0,
});

function addValueParts(parts: CellarValueParts, wine: Wine, share: number) {
  const bottles = wine.quantity * share;
  const value = wineUnitValue(wine) * bottles;
  if (!isWineAwaitingDelivery(wine)) {
    parts.cellarValue += value;
    parts.cellarBottles += bottles;
    return;
  }
  parts.incomingValue += value;
  parts.incomingBottles += bottles;
  if (!wine.en_primeur) return;
  const price = Number(wine.price || 0);
  parts.primeurBottles += bottles;
  parts.primeurValue += value;
  if (price > 0) {
    parts.primeurCost += price * bottles;
    parts.primeurPricedValue += value;
  }
}

/**
 * Split the cellar value between the bottles already in the cellar and those awaiting
 * delivery, with the en primeur capital still to arrive: what was paid and what it is worth.
 * "mine" applies the current user's share of each wine; "shared" says whether any wine
 * is co-owned, so that the share view is worth showing.
 */
export function cellarValueSplit(items: Wine[], session: Session | null): CellarValueSplit {
  const split: CellarValueSplit = { total: emptyValueParts(), mine: emptyValueParts(), shared: false };
  for (const wine of items) {
    if (wine.quantity <= 0) continue;
    const share = currentUserSharePct(wine, session) / 100;
    if (share < 1) split.shared = true;
    addValueParts(split.total, wine, 1);
    if (share > 0) addValueParts(split.mine, wine, share);
  }
  return split;
}

/** Fraction of a wine counted in a total: the whole wine by default, or the user's share. */
export type WineShare = (wine: Wine) => number;
const wholeWine: WineShare = () => 1;

export function sumWineValue(items: Wine[], share: WineShare = wholeWine) {
  return items.reduce((total, wine) => total + wineUnitValue(wine) * wine.quantity * share(wine), 0);
}

export function sumWineBottles(items: Wine[], share: WineShare = wholeWine) {
  return items.reduce((total, wine) => total + wine.quantity * share(wine), 0);
}

export function currentUserSharePct(wine: Wine, session: Session | null) {
  const userName = (session?.user_display_name || "").trim().toLowerCase();
  const userEmail = (session?.user_email || "").trim().toLowerCase();
  if (wine.owners.length) {
    if (!userEmail) return Math.min(Math.max(Number(wine.owner_share_pct || 100), 0), 100);
    const owner = wine.owners.find((item) => {
      const name = String(item.name || "").trim().toLowerCase();
      const email = String(item.email || "").trim().toLowerCase();
      return email ? email === userEmail : name && (name === userName || name === userEmail);
    });
    if (owner) return Math.min(Math.max(Number(owner.share_pct || 0), 0), 100);
    return 0;
  }
  return Math.min(Math.max(Number(wine.owner_share_pct || 100), 0), 100);
}

export function ownedBottleCount(wine: Wine, session: Session | null) {
  return Math.round((wine.quantity * currentUserSharePct(wine, session)) / 100);
}

export function wineQuantityLabel(
  wine: Wine,
  session: Session | null,
  locale: Locale,
  restaurantMode = false,
) {
  if (restaurantMode && wine.open_bottle_ml > 0) {
    const sealedBottles = Math.max(Number(wine.quantity || 0) - 1, 0);
    const availableGlasses = Math.floor(Number(wine.open_bottle_ml || 0) / Math.max(Number(wine.pour_size_ml || 100), 1));
    const glassesLabel = locale === "it" ? (availableGlasses === 1 ? "calice" : "calici") : availableGlasses === 1 ? "glass" : "glasses";
    if (availableGlasses > 0) {
      return `${bottleCountLabel(sealedBottles, locale)} + ${formatBottleCount(availableGlasses, locale)} ${glassesLabel}`;
    }
    return `${bottleCountLabel(sealedBottles, locale)} + ${locale === "it" ? "bottiglia aperta" : "open bottle"}`;
  }
  const owned = ownedBottleCount(wine, session);
  const isShared = wine.owners.length > 0 || currentUserSharePct(wine, session) < 100;
  if (isShared) return locale === "it"
    ? `${bottleCountLabel(owned, locale)} di ${formatBottleCount(wine.quantity, locale)} ${wine.quantity === 1 ? "condivisa" : "condivise"}`
    : `${bottleCountLabel(owned, locale)} of ${formatBottleCount(wine.quantity, locale)} shared`;
  return bottleCountLabel(wine.quantity, locale);
}

export function ownershipStats(items: Wine[], session: Session | null) {
  return items.reduce(
    (totals, wine) => {
      const totalBottles = wine.quantity;
      const totalValue = wineUnitValue(wine) * wine.quantity;
      const myShare = currentUserSharePct(wine, session) / 100;
      totals.totalBottles += totalBottles;
      totals.totalValue += totalValue;
      totals.myBottles += totalBottles * myShare;
      totals.myValue += totalValue * myShare;
      return totals;
    },
    { myBottles: 0, myValue: 0, totalBottles: 0, totalValue: 0 },
  );
}

export function topWineValueGroups(items: Wine[], field: "type" | "region", limit = 5, share: WineShare = wholeWine) {
  return uniqueSorted(items.map((wine) => wineGroupValue(wine, field)))
    .map((label) => ({
      label,
      value: sumWineValue(items.filter((wine) => wineGroupValue(wine, field) === label), share),
    }))
    .filter((item) => item.value > 0)
    .sort((first, second) => second.value - first.value)
    .slice(0, limit);
}

export function topWineBottleGroups(items: Wine[], field: "type" | "region") {
  return uniqueSorted(items.map((wine) => wineGroupValue(wine, field)))
    .map((label) => ({
      label,
      value: items
        .filter((wine) => wineGroupValue(wine, field) === label)
        .reduce((total, wine) => total + wine.quantity, 0),
    }))
    .filter((item) => item.value > 0)
    .sort((first, second) => second.value - first.value)
    .slice(0, 5);
}

export function topWineCountGroups(items: Wine[], field: "type" | "region") {
  return uniqueSorted(items.map((wine) => wineGroupValue(wine, field)))
    .map((label) => ({
      label,
      value: items.filter((wine) => wineGroupValue(wine, field) === label).length,
    }))
    .filter((item) => item.value > 0)
    .sort((first, second) => second.value - first.value)
    .slice(0, 5);
}

export function topProducerGroups(items: Wine[], limit = 5, share: WineShare = wholeWine) {
  return uniqueSorted(items.map((wine) => wine.producer || "Unknown producer"))
    .map((label) => {
      const producerWines = items.filter((wine) => (wine.producer || "Unknown producer") === label);
      return {
        label,
        value: sumWineValue(producerWines, share),
        bottles: sumWineBottles(producerWines, share),
      };
    })
    .filter((item) => item.value > 0)
    .sort((first, second) => second.value - first.value)
    .slice(0, limit);
}

export function formatBottleCount(value: number, locale: Locale) {
  return new Intl.NumberFormat(numberLocale(locale), {
    useGrouping: true,
    maximumFractionDigits: 0,
  }).format(Math.round(value));
}

/** "1 bottiglia", "6 bottiglie": the number with its word in the right form. */
export function bottleCountLabel(count: number, locale: Locale) {
  const one = Math.round(count) === 1;
  return `${formatBottleCount(count, locale)} ${locale === "it" ? (one ? "bottiglia" : "bottiglie") : one ? "bottle" : "bottles"}`;
}

export function wineCountLabel(count: number, locale: Locale) {
  return `${formatBottleCount(count, locale)} ${locale === "it" ? (count === 1 ? "vino" : "vini") : count === 1 ? "wine" : "wines"}`;
}

export function formatPercentage(value: number, locale: Locale, maximumFractionDigits = 0) {
  return `${new Intl.NumberFormat(numberLocale(locale), {
    maximumFractionDigits,
  }).format(value)}%`;
}

export function maturityBuckets(items: Wine[], currentYear: number, locale: Locale) {
  const labels =
    locale === "it"
      ? { young: "Giovani", soon: "In arrivo", now: "Al picco", past: "Scaduti", unknown: "Sconosciuti" }
      : { young: "Young", soon: "Coming up", now: "At peak", past: "Past", unknown: "Unknown" };
  const buckets = [
    { key: "young", label: labels.young, value: items.filter((wine) => (wineIdealWindowStart(wine) || 0) > currentYear + 2).length },
    { key: "soon", label: labels.soon, value: items.filter((wine) => isWineIdealSoon(wine, currentYear)).length },
    { key: "now", label: labels.now, value: items.filter((wine) => isWineReadyToPrioritize(wine, currentYear)).length },
    { key: "past", label: labels.past, value: items.filter((wine) => wine.drink_to && wine.drink_to < currentYear).length },
    { key: "unknown", label: labels.unknown, value: items.filter((wine) => !wine.drink_from || !wine.drink_to).length },
  ];
  const max = Math.max(...buckets.map((bucket) => bucket.value), 1);
  return buckets.map((bucket) => ({ ...bucket, pct: Math.max((bucket.value / max) * 100, bucket.value ? 8 : 0) }));
}

export function maturityPhaseForYear(wine: Wine, year: number): MaturityPhase {
  if (!wine.drink_from && !wine.drink_to) return "unknown";
  const drinkStart = wine.drink_from || wine.drink_peak_from || null;
  const drinkEnd = wine.drink_to || wine.drink_peak_to || null;
  if (drinkEnd && year > drinkEnd) return "past";
  if (drinkStart && year < drinkStart) return "early";
  const peakStart = wine.drink_peak_from || drinkStart;
  const peakEnd = wine.drink_peak_to || drinkEnd;
  if (peakStart && peakEnd && year >= peakStart && year <= peakEnd) return "peak";
  if (drinkStart && drinkEnd && year >= drinkStart && year <= drinkEnd) return "drinkable";
  return "unknown";
}

export function isWineAtMaturityPeak(wine: Wine, year: number) {
  return maturityPhaseForYear(wine, year) === "peak";
}

export function isWineInExplicitIdealWindow(wine: Wine, year: number) {
  return Boolean(wine.drink_peak_from && wine.drink_peak_to && year >= wine.drink_peak_from && year <= wine.drink_peak_to);
}

export function daysUntil(value: string) {
  const target = new Date(value).getTime();
  if (Number.isNaN(target)) return null;
  return Math.ceil((target - Date.now()) / 86400000);
}

export function valueEstimateAgeDays(wine: Wine, now: Date) {
  if (!wine.ai_value_estimated_at) return null;
  const estimatedAt = new Date(wine.ai_value_estimated_at).getTime();
  if (Number.isNaN(estimatedAt)) return null;
  return Math.floor((now.getTime() - estimatedAt) / 86400000);
}

export function needsValueRefresh(wine: Wine, thresholdDays: number, now: Date) {
  if (!wine.current_value) return true;
  if (thresholdDays <= 0) return false;
  const ageDays = valueEstimateAgeDays(wine, now);
  return ageDays === null || ageDays >= thresholdDays;
}

export function wineSearchText(wine: Wine) {
  return [
    wine.name,
    wine.producer,
    wine.vintage,
    wine.format,
    wine.type,
    // "Tuscany" finds a wine saved as "Toscana", and the other way round.
    placeSearchText(wine.region),
    placeSearchText(wine.vineyard_country),
    wine.appellation,
    wine.merchant,
    wine.status,
    wine.notes,
    wine.ai_notes,
    (wine.storage_allocations || []).map((allocation) => `${allocation.location_name} ${allocation.bin_name}`).join(" "),
    wine.rating ? `${wine.rating} stars rating` : "",
    wine.tags.join(" "),
    wine.grapes.map((grape) => grape.name).join(" "),
    wine.scores.map((score) => `${score.critic} ${score.score} ${score.note}`).join(" "),
  ].join(" ").toLowerCase();
}

export function matchesQuickWineFilter(wine: Wine, quickFilter: string, currentYear: number, now: Date, session: Session | null) {
  if (!quickFilter) return true;
  const share = currentUserSharePct(wine, session);
  if (quickFilter === "mine") return share > 0;
  if (quickFilter === "shared") return share < 100;
  if (quickFilter === "in_cellar") return share > 0 && isWinePhysicallyInCellar(wine);
  if (quickFilter === "drink_now") {
    return ownedBottleCount(wine, session) > 0
      && isWinePhysicallyInCellar(wine)
      && isWineReadyToPrioritize(wine, currentYear);
  }
  if (quickFilter === "drink_soon") return isWineIdealSoon(wine, currentYear);
  if (quickFilter === "past_window") return Boolean(wine.drink_to && wine.drink_to < currentYear);
  if (quickFilter === "future_deliveries") return isFutureDeliveryWine(wine, now);
  if (quickFilter === "to_collect") return isToCollectWine(wine);
  if (quickFilter === "missing_data") return !wine.current_value || !wine.drink_from || !wine.drink_to || (wine.scores.length === 0 && !wine.scores_not_applicable) || (wine.grapes.length === 0 && !wine.grapes_not_applicable) || !(wine.strategy_purposes || []).length;
  if (quickFilter === "low_stock") return wine.reorder_enabled !== false && wine.commercial_status === "active" && Number(wine.quantity || 0) >= 0 && Number(wine.quantity || 0) <= Number(wine.reorder_threshold ?? 2);
  if (quickFilter === "missing_sale_price") return isWinePhysicallyInCellar(wine) && Number(wine.quantity || 0) > 0 && !wine.sale_price;
  return true;
}

export function matchesWineCollectionFilters(wine: Wine, filters: WineCollectionFilters) {
  if (filters.query && !wineSearchText(wine).includes(filters.query)) return false;
  if (filters.region && wine.region.trim().toLocaleLowerCase() !== filters.region.toLocaleLowerCase()) return false;
  const normalizedType = normalizeWineType(wine.type);
  if (filters.type && normalizedType !== filters.type
    && !(filters.type === "Other" && !["Red", "White", "Rose", "Sparkling", "Sweet"].includes(normalizedType))) return false;
  if (filters.status && wine.status !== filters.status) return false;
  if (filters.storage) {
    const matchesStorage = (wine.storage_allocations || []).some((allocation) => {
      if (filters.storage === "unassigned") return !allocation.location_id;
      return `${allocation.location_id || ""}:${allocation.bin_id || ""}` === filters.storage;
    });
    if (!matchesStorage) return false;
  }
  if (filters.strategyPurpose && !(wine.strategy_purposes || []).includes(filters.strategyPurpose)) return false;
  const bottlePrice = Number(wine.price || 0);
  if (filters.minPrice !== null && bottlePrice < filters.minPrice) return false;
  if (filters.maxPrice !== null && bottlePrice > filters.maxPrice) return false;
  if (filters.ownership) {
    const share = currentUserSharePct(wine, filters.session);
    if (filters.ownership === "mine" && share <= 0) return false;
    if (filters.ownership === "shared" && share >= 100) return false;
  }
  if (!matchesQuickWineFilter(wine, filters.quick, filters.currentYear, filters.now, filters.session)) return false;
  if (filters.tags.length && !filters.tags.every((tag) => wine.tags.includes(tag))) return false;
  return !filters.grapes.length || filters.grapes.every((grape) => wine.grapes.some((item) => item.name === grape));
}

export function compareWines(sortMode: SortMode) {
  return (first: Wine, second: Wine) => {
    if (sortMode === "vintage") return (Number(second.vintage) || 0) - (Number(first.vintage) || 0);
    if (sortMode === "value") return Number(second.current_value || second.price || 0) - Number(first.current_value || first.price || 0);
    if (sortMode === "drink_window") return (first.drink_from || 9999) - (second.drink_from || 9999);
    return first.name.localeCompare(second.name);
  };
}

export function wishlistSearchText(item: WishlistItem) {
  return [
    item.name,
    item.producer,
    item.vintage,
    item.format,
    item.type,
    item.region,
    item.appellation,
    item.merchant,
    item.priority,
    item.purpose,
    item.status,
    item.notes,
  ].join(" ").toLowerCase();
}
