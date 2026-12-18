import type { Locale, Wine, WineDraft, WishlistDraft, WishlistItem } from "../types";
import { localizeCountry, localizeRegion } from "./places";
import { normalizeWineType } from "./wineTypes";

// Regions and countries are stored in Italian; forms show them in the reader's language.
export function wineToDraft(wine: Wine, locale: Locale): WineDraft {
  return {
    name: wine.name,
    producer: wine.producer,
    vintage: wine.vintage,
    quantity: String(wine.quantity),
    currency: wine.currency,
    price: String(wine.price),
    sale_price: wine.sale_price ? String(wine.sale_price) : "",
    glass_price: wine.glass_price ? String(wine.glass_price) : "",
    pour_size_ml: String(wine.pour_size_ml || 100),
    reorder_threshold: String(wine.reorder_threshold ?? 2),
    reorder_enabled: wine.reorder_enabled !== false,
    commercial_status: wine.commercial_status || "active",
    current_value: wine.current_value ? String(wine.current_value) : "",
    status: wine.status,
    en_primeur: Boolean(wine.en_primeur),
    format: wine.format || "",
    type: normalizeWineType(wine.type),
    region: localizeRegion(wine.region, locale),
    wine_zone: wine.wine_zone || "",
    vineyard_locality: wine.vineyard_locality || "",
    appellation: wine.appellation || "",
    merchant: wine.merchant || "",
    initial_stock_reference: "",
    storage_location_id: wine.storage_allocations?.[0]?.location_id || "",
    storage_bin_id: wine.storage_allocations?.[0]?.bin_id || "",
    order_date: wine.order_date || "",
    expected_delivery: wine.expected_delivery || "",
    owner_share_pct: String(wine.owner_share_pct || "100"),
    drink_from: wine.drink_from === null ? "" : String(wine.drink_from),
    drink_peak_from: wine.drink_peak_from === null ? "" : String(wine.drink_peak_from),
    drink_peak_to: wine.drink_peak_to === null ? "" : String(wine.drink_peak_to),
    drink_to: wine.drink_to === null ? "" : String(wine.drink_to),
    drink_window_notes: wine.drink_window_notes || "",
    rating: String(wine.rating || 0),
    notes: wine.notes,
    owners: wine.owners.map((owner) => ({ name: owner.name || "", email: owner.email || "", share_pct: String(owner.share_pct || "") })),
    tags: wine.tags,
    grapes: wine.grapes.map((grape) => ({
      name: grape.name || "",
      percentage_from: grape.percentage_from === undefined ? "" : String(grape.percentage_from),
      percentage_to: grape.percentage_to === undefined ? "" : String(grape.percentage_to),
    })),
    scores: wine.scores.map((score) => ({ critic: String(score.critic ?? ""), score: String(score.score ?? ""), note: String(score.note ?? ""), source_url: score.source_url })),
  };
}

export function draftPayload(draft: WineDraft) {
  const optionalYear = (value: string) => {
    const year = Number(value);
    return value.trim() && Number.isInteger(year) ? year : null;
  };
  const drinkFrom = optionalYear(draft.drink_from);
  const drinkTo = optionalYear(draft.drink_to);
  const drinkPeakFrom = optionalYear(draft.drink_peak_from);
  const drinkPeakTo = optionalYear(draft.drink_peak_to);
  return {
    name: draft.name.trim(),
    producer: draft.producer.trim(),
    vintage: draft.vintage.trim(),
    quantity: Number(draft.quantity || 0),
    currency: draft.currency.trim().toUpperCase() || "CHF",
    price: Number(draft.price || 0),
    sale_price: draft.sale_price ? Number(draft.sale_price) : null,
    glass_price: draft.glass_price ? Number(draft.glass_price) : null,
    pour_size_ml: Number(draft.pour_size_ml || 100),
    reorder_threshold: Number(draft.reorder_threshold || 0),
    reorder_enabled: draft.reorder_enabled,
    commercial_status: draft.commercial_status,
    current_value: draft.current_value ? Number(draft.current_value) : null,
    status: draft.status,
    en_primeur: draft.en_primeur,
    format: draft.format.trim(),
    type: normalizeWineType(draft.type),
    region: draft.region.trim(),
    wine_zone: draft.wine_zone.trim(),
    vineyard_locality: draft.vineyard_locality.trim(),
    appellation: draft.appellation.trim(),
    merchant: draft.merchant.trim(),
    initial_stock_reference: draft.initial_stock_reference.trim(),
    storage_allocations: Number(draft.quantity || 0) > 0 ? [{ location_id: draft.storage_location_id || null, bin_id: draft.storage_bin_id || null, quantity: Number(draft.quantity || 0) }] : [],
    order_date: draft.order_date || null,
    expected_delivery: draft.expected_delivery || null,
    owner_share_pct: Number(draft.owner_share_pct || 100),
    drink_from: drinkFrom,
    drink_peak_from: drinkFrom === null || drinkTo === null ? null : (drinkPeakFrom ?? drinkFrom),
    drink_peak_to: drinkFrom === null || drinkTo === null ? null : (drinkPeakTo ?? drinkTo),
    drink_to: drinkTo,
    drink_window_notes: draft.drink_window_notes.trim(),
    rating: Number(draft.rating || 0),
    notes: draft.notes.trim(),
    owners: draft.owners
      .map((owner) => ({ name: owner.name.trim(), email: owner.email.trim().toLowerCase(), share_pct: Number(owner.share_pct || 0) }))
      .filter((owner) => owner.name && owner.share_pct > 0),
    tags: draft.tags,
    grapes: draft.grapes
      .map((grape) => ({
        name: grape.name.trim(),
        percentage_from: grape.percentage_from === "" ? undefined : Number(grape.percentage_from),
        percentage_to: grape.percentage_to === "" ? undefined : Number(grape.percentage_to),
      }))
      .filter((grape) => grape.name),
    scores: draft.scores
      .map((score) => ({ critic: String(score.critic ?? "").trim(), score: String(score.score ?? "").trim(), note: String(score.note ?? "").trim(), source_url: score.source_url }))
      .filter((score) => score.critic || score.score || score.note),
  };
}

export function wishlistToDraft(item: WishlistItem, locale: Locale): WishlistDraft {
  return {
    wishlist_list_id: item.wishlist_list_id,
    name: item.name,
    producer: item.producer,
    vintage: item.vintage,
    format: item.format,
    type: normalizeWineType(item.type),
    region: localizeRegion(item.region, locale),
    appellation: item.appellation,
    country: localizeCountry(item.country, locale),
    wine_zone: item.wine_zone || "",
    grapes: (item.grapes || []).map((grape) => ({
      name: grape.name || "",
      percentage_from: grape.percentage_from === undefined || grape.percentage_from === null ? "" : String(grape.percentage_from),
      percentage_to: grape.percentage_to === undefined || grape.percentage_to === null ? "" : String(grape.percentage_to),
    })),
    target_price: String(item.target_price),
    offer_price: item.offer_price === null ? "" : String(item.offer_price),
    investment_amount: item.investment_amount === null ? "" : String(item.investment_amount),
    currency: item.currency,
    merchant: item.merchant,
    priority: item.priority,
    purpose: item.purpose,
    status: item.status,
    notes: item.notes,
    ai_context_note: item.ai_context_note,
  };
}

export function wishlistPayload(draft: WishlistDraft) {
  return {
    wishlist_list_id: draft.wishlist_list_id,
    name: draft.name.trim(),
    producer: draft.producer.trim(),
    vintage: draft.vintage.trim(),
    format: draft.format.trim(),
    type: normalizeWineType(draft.type),
    region: draft.region.trim(),
    appellation: draft.appellation.trim(),
    country: draft.country.trim(),
    wine_zone: draft.wine_zone.trim(),
    grapes: draft.grapes
      .map((grape) => ({
        name: grape.name.trim(),
        percentage_from: grape.percentage_from === "" ? undefined : Number(grape.percentage_from),
        percentage_to: grape.percentage_to === "" ? undefined : Number(grape.percentage_to),
      }))
      .filter((grape) => grape.name),
    target_price: Number(draft.target_price || 0),
    offer_price: draft.offer_price === "" ? null : Number(draft.offer_price),
    investment_amount: draft.investment_amount === "" ? null : Number(draft.investment_amount),
    currency: draft.currency.trim().toUpperCase() || "CHF",
    merchant: draft.merchant.trim(),
    priority: draft.priority,
    purpose: draft.purpose,
    status: draft.status,
    notes: draft.notes.trim(),
    ai_context_note: draft.ai_context_note.trim(),
  };
}
