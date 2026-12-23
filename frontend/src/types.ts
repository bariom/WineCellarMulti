/** The event a guest came in through (QR code), while the visit lasts. */
export type SessionEvent = {
  id: string;
  slug: string;
  name: string;
  place: string;
  locale: string;
  features: EventFeature[];
  landing: EventLanding;
  visitor_until: string;
};

export type EventFeature = "restaurant_wine_list" | "dish_pairing" | "bottle_photo" | "assistant" | "buying_advice" | "wine_pulse";
export type EventLanding = "pairing-restaurant" | "pairing-home" | "assistant" | "buying" | "sommelier";

export type DemoEvent = {
  id: string;
  slug: string;
  url: string;
  qr_url: string;
  name: string;
  place: string;
  locale: Locale;
  is_active: boolean;
  starts_at: string | null;
  ends_at: string | null;
  features: EventFeature[];
  landing: EventLanding;
  credit_per_visitor_usd: string;
  budget_usd: string;
  max_visitors_per_day: number;
  session_hours: number;
  created_at: string;
  stats: { visitor_count: number; active_visitors: number; conversions: number; granted_usd: string; spent_usd: string };
};

/** From the demo: the event a guest can go back to. */
export type SessionEventReturn = { slug: string; name: string; place: string };

export type Session = {
  event?: SessionEvent | null;
  event_return?: SessionEventReturn | null;
  is_ambassador?: boolean;
  ambassador_until?: string | null;
  authenticated: boolean;
  user_id?: string | null;
  user_display_name: string | null;
  user_email: string | null;
  active_household_id: string | null;
  active_household_name: string | null;
  active_household_mode: "private" | "restaurant";
  restaurant_mode_available: boolean;
  membership_role: string | null;
  is_app_admin: boolean;
  is_demo: boolean;
  pending_approval: boolean;
  pending_email_verification: boolean;
  requires_legal_acceptance?: boolean;
  legal_document_version?: string;
  locale: Locale;
  theme_preference: ThemePreference;
  /** True when the user turned Vinaris news e-mails off (opt-out model). */
  news_email_opt_out?: boolean;
  dashboard_focus: PrimaryDashboardFocus;
  personal_dashboard_widgets?: PersonalDashboardWidget[] | null;
  daily_wine_budget_chf: string | null;
  market_country?: string;
  onboarding_completed?: boolean;
  can_use_label_recognition: boolean;
  can_manage_wine_photos: boolean;
  cellar_ai_assistant_available: boolean;
  wine_shelf_scan_available?: boolean;
  cellar_ai_assistant_subscribed?: boolean;
  is_free_tier?: boolean;
  free_tier_label_limit?: number;
  can_use_personal_openai_key?: boolean;
  has_active_entitlement: boolean;
  entitlement_valid_until: string | null;
  entitlement_days_remaining: number | null;
};

export type Wine = {
  id: string;
  details_loaded: boolean;
  shared_data_features: Array<"notes" | "drink_window" | "value" | "grapes" | "scores">;
  shared_data_updated_at: string | null;
  household_id: string;
  name: string;
  producer: string;
  vintage: string;
  quantity: number;
  storage_allocations?: StorageAllocation[];
  strategy_purposes: WineStrategyPurpose[];
  strategy_purpose_quantities?: Partial<Record<WineStrategyPurpose, number>>;
  currency: string;
  price: string;
  sale_price: string | null;
  glass_price: string | null;
  pour_size_ml: number;
  reorder_threshold: number;
  reorder_enabled: boolean;
  commercial_status: "active" | "clearing_out" | "suspended" | "off_list";
  open_bottle_ml: number;
  current_value: string | null;
  value_not_found: boolean;
  status: string;
  /** Bought en primeur; stays true after delivery. */
  en_primeur: boolean;
  format: string;
  type: string;
  region: string;
  wine_zone?: string;
  appellation: string;
  merchant: string;
  order_date: string | null;
  expected_delivery: string | null;
  owner_share_pct: string;
  notes: string;
  ai_notes: string;
  drink_from: number | null;
  drink_peak_from: number | null;
  drink_peak_to: number | null;
  drink_to: number | null;
  drink_window_notes: string;
  ai_value_notes: string;
  ai_value_market_country?: string;
  ai_value_estimated_at: string | null;
  /** Personal stars: 0 means unset; otherwise 0.5 to 6 in half-point steps. */
  rating: number;
  owners: Array<{ name: string; email?: string; share_pct: number }>;
  tags: string[];
  grapes: Array<{ name: string; percentage_from?: number; percentage_to?: number }>;
  grapes_source_url: string;
  grapes_source_title: string;
  grapes_verified_at: string | null;
  grapes_not_applicable: boolean;
  scores: Array<{ critic: string; score: string; note: string; source_url?: string; verification_status?: "unverified" }>;
  scores_not_applicable: boolean;
  vineyard_name: string;
  vineyard_locality: string;
  vineyard_country: string;
  vineyard_latitude: number | null;
  vineyard_longitude: number | null;
  vineyard_precision: "" | "vineyard" | "estate" | "locality" | "appellation" | "manual";
  vineyard_source_url: string;
  vineyard_source_title: string;
  vineyard_notes: string;
  vineyard_verified_at: string | null;
  vineyard_not_found: boolean;
  photo_thumbnail_url: string;
  photo_detail_url: string;
  created_at?: string;
  tasting_history: Array<{
    memory_photo_location?: { latitude: number; longitude: number } | null;
    memory_photo_url?: string;
    id: string;
    consumed_at: string;
    note: string;
    rating: number;
    score_value?: number | string | null;
    score_scale?: number | null;
    enjoyment: TastingEnjoyment;
    occasion: string;
    pairing: string;
    companions: string;
    perceived?: PerceivedTraits;
    source?: string;
    source_text?: string;
    sommelier_feedback: string;
    sommelier_pairing_score: number | null;
    sommelier_pairing_advice: string;
    sommelier_feedback_cost_usd: string | null;
    sommelier_feedback_at: string | null;
    created_at: string;
  }>;
  /** Tasting aggregate sent even in the lightweight list; absent in older offline backups. */
  tasting_summary?: { count: number; best_rating: number; last_consumed_at: string | null };
  value_history: Array<{ id: string; value: string; currency: string; source: string; recorded_at: string }>;
};

export type PerceivedTrait = "body" | "acidity" | "tannin" | "sweetness";
/** How a wine felt, from 1 to 5; a missing trait was not recorded. */
export type PerceivedTraits = Partial<Record<PerceivedTrait, number>>;

export type ConsumeWineDraft = {
  wine?: TastingWineIdentity;
  memory_photo?: string;
  memory_photo_url?: string;
  memory_photo_processing?: boolean;
  consumed_at: string;
  note: string;
  tasting_rating: string;
  tasting_enjoyment: TastingEnjoyment;
  tasting_occasion: string;
  tasting_pairing: string;
  tasting_companions: string;
  tasting_perceived?: PerceivedTraits;
  storage_allocation_id?: string;
};

export type WineSaleDraft = {
  sold_at: string;
  quantity: string;
  unit_sale_price: string;
  note: string;
  sale_kind: "bottle" | "glass";
  storage_allocation_id?: string;
};

export type WineSale = {
  id: string;
  wine_id: string;
  wine_name: string;
  wine_producer: string;
  wine_vintage: string;
  sold_at: string;
  quantity: number;
  sale_kind: "bottle" | "glass";
  pour_size_ml: number;
  bottle_yield_ml: number;
  discarded_volume_ml: number;
  stock_bottles_consumed: number;
  unit_sale_price: string;
  unit_purchase_cost: string;
  revenue: string;
  cost: string;
  gross_margin: string;
  currency: string;
  note: string;
  voided_at: string | null;
  void_reason: string;
  created_at: string;
};

export type RestaurantSalesSummary = {
  from_date: string;
  to_date: string;
  currencies: Array<{ currency: string; revenue: string; cost: string; gross_margin: string; gross_margin_pct: string; bottles: number; glasses: number; average_sale_price: string; average_glass_price: string }>;
  series: Array<{ date: string; currency: string; revenue: string; cost: string; gross_margin: string; bottles: number; glasses: number }>;
  top_wines: Array<{ wine_id: string; label: string; revenue: string; gross_margin: string; bottles: number; glasses: number; currency: string; current_stock: number }>;
  least_sold_wines: Array<{ wine_id: string; label: string; revenue: string; gross_margin: string; bottles: number; glasses: number; currency: string; current_stock: number }>;
  sales_by_type: Array<{ label: string; currency: string; bottles: number; glasses: number; revenue: string; cost: string; gross_margin: string }>;
  sales_by_region: Array<{ label: string; currency: string; bottles: number; glasses: number; revenue: string; cost: string; gross_margin: string }>;
  sales_by_producer: Array<{ label: string; currency: string; bottles: number; glasses: number; revenue: string; cost: string; gross_margin: string }>;
  recent_sales: WineSale[];
  voided_sales: WineSale[];
};

export type WineSalesHistory = {
  wine_id: string;
  from_date: string;
  to_date: string;
  currency: string;
  revenue: string;
  gross_margin: string;
  bottles: number;
  glasses: number;
  series: Array<{ date: string; currency: string; revenue: string; cost: string; gross_margin: string; bottles: number; glasses: number }>;
};

export type StockMovementType =
  | "opening_balance"
  | "initial_purchase"
  | "purchase"
  | "adjustment_in"
  | "adjustment_out"
  | "breakage"
  | "complimentary"
  | "defective"
  | "returned"
  | "co_owner_withdrawal"
  | "sale"
  | "sale_void";

export type StockMovement = {
  id: string;
  wine_id: string;
  wine_name: string;
  wine_producer: string;
  wine_vintage: string;
  lot_id: string | null;
  sale_id: string | null;
  movement_type: StockMovementType;
  quantity_delta: number;
  unit_cost: string;
  total_cost: string;
  currency: string;
  occurred_on: string;
  supplier: string;
  reference: string;
  note: string;
  created_at: string;
};

export type CatalogRecoveryResult = { scanned: number; created: number; existing: number; skipped: number };

export type CatalogWine = {
  id?: string;
  name: string;
  producer: string;
  region: string;
  wine_zone?: string;
  locality?: string;
  appellation: string;
  type: string;
  format: string;
  country?: string;
  grapes_text?: string;
  source?: string;
  is_active?: boolean;
};

export type CatalogSummary = { total: number; approved: number; pending: number };
/** wines: cellar positions written with this name and producer, across all cellars. */
export type CatalogDuplicateEntry = CatalogWine & { wines: number };
/** The entry most worth keeping comes first; same_name is false when the names are only alike. */
export type CatalogDuplicates = { total: number; pairs: { entries: CatalogDuplicateEntry[]; same_name: boolean }[] };
export type CatalogMergeResult = { entry: CatalogWine; wines: number; wishlist: number; tastings: number };

/** A label read on an admin's catalog photo; boxes are ratios of that photo. */
export type CatalogPhotoBottle = {
  name: string;
  producer: string;
  vintage: string;
  wine_type: string;
  region: string;
  appellation: string;
  country: string;
  /** Only a wine list says the grapes. */
  grapes_text?: string;
  confidence: "high" | "medium" | "low";
  image_index: number;
  x: number;
  y: number;
  width: number;
  height: number;
  bottle_top: number;
  bottle_bottom: number;
  whole_bottle: boolean;
  status: "known" | "pending" | "uncertain" | "new";
  entry: CatalogWine | null;
  candidates: CatalogWine[];
  missing_fields: string[];
  /** Whether the bottle can go to the shared photo library, checked without AI. */
  photo: { ok: boolean; issue: "" | "uncertain" | "cut" | "small" | "blurry" | "dark" | "bright" | "crowded"; has_library_photo: boolean };
  details: CatalogPhotoDetails | null;
  saved: boolean;
  photo_saved: boolean;
  /** Outcome of the automatic saving, when the admin chose it for this wine. */
  auto: "" | "saved" | "review";
  auto_reason: "" | "uncertain_reading" | "ambiguous" | "not_found" | "incomplete" | "exists" | "failed";
};

/** Facts a web search found about a wine, already checked against the label and its sources. */
export type CatalogPhotoDetails = {
  found: boolean;
  name: string;
  producer: string;
  appellation: string;
  region: string;
  country: string;
  wine_type: string;
  grapes: string[];
  description: string;
  drink_from: number | null;
  drink_peak_from: number | null;
  drink_peak_to: number | null;
  drink_to: number | null;
  drink_notes: string;
  sources: { url: string; title: string }[];
};

export type CatalogPhotoSave = {
  entry_id: string | null;
  name: string;
  producer: string;
  appellation: string;
  region: string;
  country: string;
  type: string;
  grapes_text: string;
  description: string;
  drink_from: number | null;
  drink_peak_from: number | null;
  drink_peak_to: number | null;
  drink_to: number | null;
  save_photo: boolean;
  replace_photo: boolean;
};

export type CatalogPhotoSaveResult = {
  bottle: CatalogPhotoBottle;
  photo: "saved" | "exists" | "skipped" | "failed";
};

export type CatalogPhotoScanResult = {
  bottles: CatalogPhotoBottle[];
  photo_count: number;
  unread_sections: number;
  model: string;
  estimated_cost_usd: string;
  details_cost_usd: string;
};

export type CatalogPhotoScanStatus = {
  id: string;
  mode: "shelf" | "close" | "list";
  status: "running" | "done" | "failed";
  stage: "fetching" | "reading" | "matching" | "researching" | "saving" | "done";
  sections_total: number;
  sections_done: number;
  bottles_found: number;
  error: string;
  /** Cost of reading a wine list, known even when the reading fails. */
  cost_usd?: string;
  result: CatalogPhotoScanResult | null;
};

export type CatalogWineMetadataUpdate = Pick<CatalogWine, "region" | "appellation" | "type" | "format"> & {
  wine_zone: string;
  locality: string;
  country: string;
  grapes_text: string;
};

export type WineLabelEnrichment = {
  name: string;
  producer: string;
  vintage: string;
  type: string;
  region: string;
  appellation: string;
  country: string;
  grapes_text: string;
  confidence: string;
  notes: string;
};

export type WineDraft = {
  name: string;
  producer: string;
  vintage: string;
  quantity: string;
  currency: string;
  price: string;
  sale_price: string;
  glass_price: string;
  pour_size_ml: string;
  reorder_threshold: string;
  reorder_enabled: boolean;
  commercial_status: "active" | "clearing_out" | "suspended" | "off_list";
  current_value: string;
  status: string;
  en_primeur: boolean;
  format: string;
  type: string;
  region: string;
  wine_zone: string;
  vineyard_locality: string;
  appellation: string;
  merchant: string;
  initial_stock_reference: string;
  storage_location_id: string;
  storage_bin_id: string;
  order_date: string;
  expected_delivery: string;
  owner_share_pct: string;
  drink_from: string;
  drink_peak_from: string;
  drink_peak_to: string;
  drink_to: string;
  drink_window_notes: string;
  rating: string;
  notes: string;
  owners: Array<{ name: string; email: string; share_pct: string }>;
  tags: string[];
  grapes: Array<{ name: string; percentage_from: string; percentage_to: string }>;
  scores: Array<{ critic: string; score: string; note: string; source_url?: string; verification_status?: "unverified" }>;
};

export type WineTone = "red" | "white" | "sparkling" | "rose" | "sweet" | "other";

export type UserTag = {
  id: string;
  name: string;
  color: string;
};

export type Passkey = {
  id: string;
  name: string;
  created_at: string;
  last_used_at: string | null;
};

export type ImportMode = "add_all" | "skip_duplicates" | "update_existing" | "replace_all";

export type ImportPreview = {
  format: string;
  included_blocks: string[];
  wines_total: number;
  wishlist_total: number;
  wine_duplicates: number;
  wishlist_duplicates: number;
  wine_new: number;
  wishlist_new: number;
  sample_wine_duplicates: string[];
  sample_wishlist_duplicates: string[];
  members_total: number;
  invites_total: number;
  share_offers_total: number;
  user_tags_total: number;
  ai_audit_total: number;
  sales_total: number;
  free_tier_label_limit: number | null;
  free_tier_active_labels: number;
  free_tier_labels_required: number;
  free_tier_importable_wines: number | null;
};

export type ImportResult = {
  wines_imported: number;
  wishlist_imported: number;
  wines_skipped: number;
  wishlist_skipped: number;
  wines_updated: number;
  wishlist_updated: number;
  wines_deleted: number;
  wishlist_deleted: number;
  members_imported: number;
  members_skipped: number;
  members_updated: number;
  invites_imported: number;
  invites_skipped: number;
  invites_updated: number;
  share_offers_imported: number;
  share_offers_skipped: number;
  share_offers_updated: number;
  user_tags_imported: number;
  user_tags_skipped: number;
  user_tags_updated: number;
  ai_audit_imported: number;
  ai_audit_skipped: number;
  ai_audit_updated: number;
  sales_imported: number;
  sales_skipped: number;
  sales_updated: number;
};

/** POST /backup/preview: what a complete-backup ZIP contains, read before restoring it. */
export type FullBackupPreview = {
  schema: string;
  exported_at: string;
  household_name: string;
  counts: Record<string, number>;
  file_count: number;
  /** Bottle photos (one per wine, though saved in two sizes), memory photos, documents. */
  photo_counts?: { bottle_photos: number; memory_photos: number; documents: number };
  target_empty: boolean;
  warnings: string[];
  /** Restores this upload without sending the file again, for 30 minutes. */
  upload_token?: string;
};

/** POST /backup/restore: records written and skipped per table. */
export type FullBackupRestoreResult = {
  restored: Record<string, number>;
  skipped: Record<string, number>;
  file_count: number;
  warnings: string[];
};

export type WineShareOffer = {
  id: string;
  wine_id: string;
  wine_name: string;
  wine_vintage: string;
  created_by_email: string;
  recipient_email: string;
  share_pct: string;
  message: string;
  status: string;
  created_at: string;
  decided_at: string | null;
};

export type TastingArchiveApiItem = {
  memory_photo_location?: { latitude: number; longitude: number } | null;
  /** The viewer may change or remove the place of this memory photo. */
  can_edit_location?: boolean;
  memory_photo_url?: string;
  wine_photo_thumbnail_url?: string;
  tasting_id: string;
  wine_id: string;
  wine_name: string;
  wine_producer: string;
  wine_vintage: string;
  wine_format: string;
  wine_type: string;
  wine_region: string;
  wine_appellation: string;
  wine_status: string;
  consumed_at: string;
  note: string;
  rating: number;
  score_value?: number | string | null;
  score_scale?: number | null;
  enjoyment: TastingEnjoyment;
  occasion: string;
  pairing: string;
  companions: string;
  perceived?: PerceivedTraits;
  source?: string;
  source_text?: string;
  sommelier_feedback: string;
  sommelier_pairing_score: number | null;
  sommelier_pairing_advice: string;
  sommelier_feedback_cost_usd: string | null;
  sommelier_feedback_at: string | null;
  created_at: string;
};

export type TastingArchiveProfile = {
  wine_type: string;
  currency: string;
  count: number;
  purchase_total: number;
  comparable_purchase_total: number;
  market_value_total: number;
  comparable_count: number;
};

export type TastingArchivePage = {
  total: number;
  limit: number;
  offset: number;
  rated_count: number;
  notes_count: number;
  latest_consumed_at: string | null;
  profile: TastingArchiveProfile[];
  items: TastingArchiveApiItem[];
};

export type TastingWineIdentity = {
  name: string;
  producer: string;
  vintage: string;
  format: string;
  type: string;
  region: string;
  appellation: string;
  wishlist_item_id?: string;
};

export type StandaloneWineTastingCreate = TastingWineIdentity & {
  memory_photo?: string;
  consumed_at?: string;
  note: string;
  tasting_rating: number;
  tasting_enjoyment: TastingEnjoyment;
  tasting_occasion: string;
  tasting_pairing: string;
  tasting_companions: string;
};

export type WishlistItem = {
  id: string;
  household_id: string;
  wishlist_list_id: string;
  tasting_count?: number;
  name: string;
  producer: string;
  vintage: string;
  format: string;
  type: string;
  region: string;
  appellation: string;
  country?: string;
  wine_zone?: string;
  grapes?: Array<{ name: string; percentage_from?: number; percentage_to?: number }>;
  grapes_source_url?: string;
  grapes_source_title?: string;
  ai_notes?: string;
  target_price: string;
  offer_price: string | null;
  investment_amount: string | null;
  ai_market_price: string;
  ai_market_price_currency: string;
  ai_market_price_market_country?: string;
  currency: string;
  merchant: string;
  priority: string;
  purpose: string;
  status: string;
  notes: string;
  ai_context_note: string;
  ai_strategy: string;
  ai_strategy_generated_at: string | null;
  ai_purpose_advice: string;
  ai_purpose_generated_at: string | null;
};

/** A price seen at a merchant. Shared offers never say who reported them. */
export type WineOffer = {
  id: string;
  price: string;
  currency: string;
  market_country: string;
  /** Whether the price includes VAT; null when the offer did not say. */
  vat_included?: boolean | null;
  merchant_name: string;
  url: string;
  valid_until: string;
  shared: boolean;
  mine: boolean;
  /** Published by a Vinaris admin for any wine on the market. */
  curated?: boolean;
  /** Brokered by Vinaris: no merchant or link, the user contacts Vinaris. */
  special?: boolean;
  reported_at: string;
};

/** One wine on the viewer's market: offers cheapest first, and its affinity to the viewer's taste. */
export type MarketOfferGroup = {
  wine: { identity_id: string; name: string; producer: string; vintage: string; format: string; type: string; region: string; appellation: string; country: string; photo_thumbnail_url?: string; photo_detail_url?: string };
  offers: WineOffer[];
  taste: { score: number | null; confidence: number; matching_traits: string[] };
  in_wishlist: boolean;
  cellar_bottles: number;
};

/** A pasted offer read by the AI: values to review in the form, nothing saved. */
export type WineOfferExtraction = {
  price: string | null;
  currency: string;
  merchant_name: string;
  url: string;
  valid_until: string | null;
  vat_included?: boolean | null;
  same_wine: "yes" | "no" | "unsure";
  warnings: string[];
  estimated_cost_usd: string | null;
};

export type OpportunityReasonCode = "below_target" | "above_target" | "below_market" | "above_market" | "taste_match" | "taste_conflict" | "already_owned" | "new_region";

export type WishlistOpportunity = {
  wishlist_item_id: string;
  price: string;
  currency: string;
  merchant_name: string;
  valid_until: string | null;
  offer_id: string | null;
  offer_count: number;
  score: number | null;
  is_opportunity: boolean;
  reasons: Array<{ code: OpportunityReasonCode; pct: number | null; value: string | null }>;
};

export type WishlistList = {
  id: string;
  household_id: string;
  name: string;
  description: string;
  item_count: number;
  portfolio_strategy: WishlistPortfolioStrategy | null;
};

export type WineShareOfferRecipient = {
  email: string;
  display_name: string;
  share_pct: string;
};

export type CoOwnershipPayment = {
  id: string;
  participant_id: string;
  amount: string;
  currency: string;
  paid_on: string;
  note: string;
  created_at: string;
  voided_at: string | null;
};

export type CoOwnershipParticipant = {
  id: string;
  user_id: string | null;
  name: string;
  email: string;
  share_pct: string;
  contribution: string | null;
  status: string;
  invited_at: string | null;
  viewed_at: string | null;
  responded_at: string | null;
  acceptance_name: string;
  acceptance_method: string;
  delivery_channel: string;
  delivery_status: string;
  invite_url: string | null;
  paid_total: string;
  outstanding: string | null;
  payments: CoOwnershipPayment[];
};

export type CoOwnershipAgreement = {
  id: string;
  wine_id: string;
  version: number;
  status: string;
  ownership_mode: "undivided" | "allocated";
  custody_location: string;
  terms: string;
  wine_snapshot: Record<string, string | number | null>;
  document_hash: string;
  created_at: string;
  finalized_at: string | null;
  responding_participant_id: string | null;
  can_cancel: boolean;
  can_manage_payments: boolean;
  participants: CoOwnershipParticipant[];
};

export type CoOwnershipParticipantDraft = {
  name: string;
  email: string;
  share_pct: string;
  contribution: string;
};

export type WishlistDraft = {
  wishlist_list_id: string;
  name: string;
  producer: string;
  vintage: string;
  format: string;
  type: string;
  region: string;
  appellation: string;
  country: string;
  wine_zone: string;
  grapes: Array<{ name: string; percentage_from: string; percentage_to: string }>;
  target_price: string;
  offer_price: string;
  investment_amount: string;
  currency: string;
  merchant: string;
  priority: string;
  purpose: string;
  status: string;
  notes: string;
  ai_context_note: string;
};

export type HouseholdMembership = {
  membership_id: string;
  household_id: string;
  household_name: string;
  operating_mode: "private" | "restaurant";
  restaurant_default_pour_size_ml: number;
  restaurant_service_loss_ml: number;
  restaurant_default_reorder_threshold: number;
  role: string;
};

export type WineStockLot = {
  id: string;
  wine_id: string;
  wine_name: string;
  acquired_on: string;
  quantity_received: number;
  quantity_remaining: number;
  unit_cost: string;
  total_remaining_cost: string;
  currency: string;
  supplier: string;
  reference: string;
  note: string;
  created_at: string;
};

export type CellarBin = { id: string; location_id: string; name: string; description: string; sort_order: number; bottle_count: number };
export type CellarLocation = { id: string; name: string; description: string; is_default: boolean; sort_order: number; bottle_count: number; rack_rows?: number | null; rack_columns?: number | null; rack_front_slots?: number; rack_shape?: string | null; bins: CellarBin[] };
export type StorageAllocation = { id: string; wine_id: string; location_id: string | null; location_name: string; bin_id: string | null; bin_name: string; quantity: number; slot_row?: number | null; slot_column?: number | null; slot_front?: boolean };
export type RackSlot = { allocation_id: string; wine_id: string; wine_name: string; producer: string; vintage: string; wine_type: string; slot_row: number; slot_column: number; slot_front: boolean };
export type WineStrategyAllocation = { id: string; wine_id: string; stock_lot_id: string | null; purpose: WineStrategyPurpose; quantity: number; horizon_year: number | null; note: string };

export type Member = {
  membership_id: string;
  user_id: string;
  email: string;
  display_name: string;
  role: string;
  visibility_scope: "all" | "shared";
};

export type InviteDraft = {
  email: string;
  role: string;
  visibility_scope: "all" | "shared";
};

export type PendingUser = {
  id: string;
  email: string;
  display_name: string;
};

export type AppUser = PendingUser & {
  is_ambassador?: boolean;
  ambassador_until?: string | null;
  ambassador_ai_credit_balance_usd?: string;
  standard_ai_credit_balance_usd?: string;
  is_approved: boolean;
  is_app_admin: boolean;
  is_blocked: boolean;
  can_use_restaurant_mode: boolean;
  can_use_label_recognition: boolean;
  can_manage_wine_photos: boolean;
  has_demo_access: boolean;
  has_active_subscription: boolean;
  subscription_plan: "monthly" | "annual" | null;
  subscription_cancel_at_period_end: boolean;
  access_override_until: string | null;
  ai_credit_balance_usd: string;
  approved_at: string | null;
  entitlement_valid_until: string | null;
  entitlement_days_remaining: number | null;
  last_activity_at: string | null;
  last_activity_days_ago: number | null;
};

export type UserAdminStats = {
  id: string;
  email: string;
  display_name: string;
  is_approved: boolean;
  is_app_admin: boolean;
  is_blocked: boolean;
  households_total: number;
  cellar_wines_total: number;
  cellar_bottles_total: number;
  wines_created_total: number;
  ai_requests_total: number;
  last_sign_in_at: string | null;
  last_ai_request_at: string | null;
  last_activity_at: string | null;
};

export type RedeemCode = {
  id: string;
  code: string | null;
  code_prefix: string;
  kind: string;
  label: string;
  duration_days: number;
  max_redemptions: number;
  redeemed_count: number;
  email: string | null;
  expires_at: string | null;
  created_at: string;
  revoked_at: string | null;
  is_active: boolean;
};

export type UserNotification = {
  id: string;
  kind: string;
  title: string;
  message: string;
  action_url: string | null;
  created_at: string;
  read_at: string | null;
  archived_at?: string | null;
};

export type NotificationCenterCategory = "action" | "update" | "system";

export type NotificationCenterItem = UserNotification & {
  source: "notification" | "household_invite" | "share_offer";
  category: NotificationCenterCategory;
  state: "unread" | "read" | "pending" | "archived";
  action_kind: "open" | "accept_invite" | "decide_share_offer" | "decide_share_revocation";
  resource_id: string | null;
  actor_label: string | null;
  metadata: Record<string, string | number | boolean | null>;
};

export type NotificationCenterResponse = {
  items: NotificationCenterItem[];
  counts: {
    total: number;
    unread: number;
    actionable: number;
    attention: number;
    actions: number;
    updates: number;
    system: number;
  };
  offset: number;
  next_offset: number | null;
  has_more: boolean;
};

export type OperationalActionSnooze = {
  signature: string;
  until: number;
};

export type OperationalActionSnoozes = Record<string, OperationalActionSnooze>;

export type OperationalActionSnoozeRecord = {
  action_id: string;
  signature: string;
  until: string;
};

export type BillingStatus = {
  is_ambassador?: boolean;
  ambassador_until?: string | null;
  ambassador_ai_credit_balance_usd?: string;
  standard_ai_credit_balance_usd?: string;
  has_active_entitlement: boolean;
  valid_until: string | null;
  active_source: string | null;
  entitlements: Array<{
    id: string;
    source: string;
    valid_from: string;
    valid_until: string;
    created_at: string;
  }>;
  available_redeem_codes: RedeemCode[];
  ai_credit_balance_usd: string;
  ai_credit_pack_size_usd: string;
  can_purchase_ai_credits: boolean;
};

export type PaymentPlan = "monthly" | "annual" | "ai_credits";

export type GiftList = {
  month_price_cents: number;
  currency: string;
  ai_credit_usd: string;
  gifts: RedeemCode[];
};

export type CheckoutSession = {
  checkout_url: string;
  stripe_session_id: string;
  plan: PaymentPlan;
};

export type BillingPortalSession = {
  portal_url: string;
};

export type RedeemCodeDraft = {
  label: string;
  duration_days: string;
  max_redemptions: string;
  email: string;
  expires_at: string;
};

export type Invite = {
  id: string;
  household_id?: string | null;
  household_name?: string | null;
  email: string;
  role: string;
  visibility_scope?: string;
  expires_at: string;
  accepted_at: string | null;
  invite_token: string | null;
};

export type AiAuditLog = {
  id: string;
  entity_type: string;
  entity_id: string;
  feature: string;
  model: string;
  reasoning_effort: string;
  outcome: string;
  summary: string;
  input_tokens: number;
  cached_input_tokens: number;
  output_tokens: number;
  total_tokens: number;
  estimated_cost_usd: string;
  created_at: string;
  sources: Array<Record<string, unknown>>;
};

export type MarketViewContext =
  | { kind: "wine"; wine: Wine; entry: AiAuditLog }
  | { kind: "wishlist"; item: WishlistItem; entry: AiAuditLog };

export type AiUsageBucket = {
  requests: number;
  input_tokens: number;
  cached_input_tokens: number;
  output_tokens: number;
  total_tokens: number;
  estimated_cost_usd: string;
};

export type AiUsage = {
  today: AiUsageBucket;
  current_month: AiUsageBucket;
  all_time: AiUsageBucket;
  currency: string;
  is_estimate: boolean;
};

export type AiSettings = {
  has_openai_api_key: boolean;
  can_use_personal_openai_key: boolean;
  provider_mode: "auto" | "user_key" | "credits";
  provider_options: string[];
  app_credit_balance_usd: string;
  ai_credit_pack_size_usd: string;
  can_use_app_credits: boolean;
  can_use_included_wine_search: boolean;
  can_use_purchase_import: boolean;
  purchase_import_included: boolean;
  ai_notes_model: string;
  drink_window_model: string;
  value_model: string;
  grape_model: string;
  score_model: string;
  wishlist_model: string;
  pairing_model: string;
  model_advisor_enabled: boolean;
  pairing_preferences: string;
  pairing_candidate_limit: number;
  model_options: string[];
};

export type AiSettingsDraft = {
  openai_api_key: string;
  provider_mode: "auto" | "user_key" | "credits";
  ai_notes_model: string;
  drink_window_model: string;
  value_model: string;
  grape_model: string;
  score_model: string;
  wishlist_model: string;
  pairing_model: string;
  model_advisor_enabled: boolean;
  pairing_preferences: string;
  pairing_candidate_limit: number;
};

export type PairingResult = {
  summary: string;
  model: string;
  reasoning_effort: string;
  taste_profile_applied: boolean;
  cellar_matches: Array<{ wine_id: string; wine_name: string; producer: string; reason: string; serving_note: string; taste_affinity: number }>;
  market_recommendations: Record<string, Array<{ name: string; producer: string; price_hint: string; reason: string; taste_affinity: number }>>;
  dish_recommendations: Array<{ name: string; description: string; why_it_works: string; dietary_note: string }>;
  estimated_cost_usd: string;
};

export type BuyingAdviceResult = {
  summary: string;
  warning: string;
  profile_applied: boolean;
  availability_checked: boolean;
  model: string;
  reasoning_effort: string;
  recommendations: Array<{
    name: string;
    producer: string;
    vintage: string;
    merchant: string;
    merchant_type: "local_shop" | "online";
    price: string;
    currency: string;
    availability: string;
    delivery_estimate: string;
    source_url: string;
    reason: string;
    local: boolean;
    confidence: "high" | "medium" | "low";
  }>;
  estimated_cost_usd: string;
};

export type WineCompareAiResult = {
  model: string;
  reasoning_effort: string;
  style_profile: string;
  readiness: string;
  occasion: string;
  cellar_value: string;
  verdict: string;
  estimated_cost_usd: string;
};

export type WishlistPortfolioStrategy = {
  model: string;
  reasoning_effort: string;
  overview: string;
  buy_now: string;
  wait_watch: string;
  allocation: string;
  next_step: string;
  wishlist_list_id: string;
  wishlist_list_name: string;
  item_count: number;
  generated_at: string | null;
  estimated_cost_usd: string;
  profile_applied: boolean;
  stale?: boolean;
};

export type RestaurantWineListScanResult = {
  summary: string;
  extracted_text: string;
  wines: Array<{ name: string; producer: string; vintage: string; price_text: string; style: string }>;
  /** `list_index` is the choice's place in `wines` (-1 or absent on older results). */
  recommendations: Array<{ name: string; producer: string; vintage: string; price_text: string; style: string; reason: string; serving_note: string; taste_affinity: number; list_index?: number }>;
  taste_profile_applied: boolean;
  model: string;
  reasoning_effort: string;
  estimated_cost_usd: string;
};

export type RestaurantWineListQuestionTurn = { role: "user" | "assistant"; content: string };

export type RestaurantWineListQuestionPayload = {
  question: string;
  wines: RestaurantWineListScanResult["wines"];
  history: RestaurantWineListQuestionTurn[];
  dish: string;
  max_price_chf: string | null;
  ignore_preferences: boolean;
  setting?: "restaurant" | "shop";
  /** The choices already shown, best first, as indexes into `wines`. */
  recommended_indexes?: number[];
};

export type WineShelfCellarMode = "ignore" | "avoid_owned" | "fill_gaps";

export type WineShelfBottle = {
  name: string;
  producer: string;
  vintage: string;
  style: string;
  region: string;
  price_text: string;
  confidence: "high" | "medium" | "low";
  owned: boolean;
  image_index: number;
  x: number;
  y: number;
  width: number;
  height: number;
};

export type WineShelfScanResult = {
  summary: string;
  bottles: WineShelfBottle[];
  recommendations: Array<{ bottle_index: number; rank: number; reason: string; taste_affinity: number }>;
  photo_count: number;
  taste_profile_applied: boolean;
  cellar_mode: WineShelfCellarMode;
  model: string;
  reasoning_effort: string;
  estimated_cost_usd: string;
};

export type WineShelfScanStatus = {
  id: string;
  status: "running" | "done" | "failed";
  stage: "reading" | "ranking" | "done";
  sections_total: number;
  sections_done: number;
  bottles_found: number;
  error: string;
  result: WineShelfScanResult | null;
};

export type RestaurantWineListQuestionResult = {
  answer: string;
  referenced_indexes: number[];
  taste_profile_applied: boolean;
  model: string;
  reasoning_effort: string;
  estimated_cost_usd: string;
};

export type RegionalGapProfile = "investment" | "readiness" | "daily" | "balanced";

export type RegionalGapAiSuggestion = {
  model: string;
  reasoning_effort: string;
  profile: RegionalGapProfile;
  rationale: string;
  targets: Array<{ region: string; target_pct: string | number }>;
  estimated_cost_usd: string;
  generated_at?: string;
};

export type RegionalGapSettings = {
  targets: RegionalGapTarget[];
  last_ai_suggestion: RegionalGapAiSuggestion | null;
  profile_targets: Partial<Record<RegionalGapProfile, RegionalGapTarget[]>>;
  ai_suggestions: RegionalGapAiSuggestion[];
  updated_at: string | null;
};

export type AuthDraft = {
  email: string;
  display_name: string;
  household_name: string;
  password: string;
  password_confirm: string;
  privacy_policy_accepted: boolean;
  terms_accepted: boolean;
  photo_usage_disclaimer_accepted: boolean;
};

export type ContactSupportDraft = {
  email: string;
  subject: string;
  message: string;
};

export type ExportSelection = {
  wines: boolean;
  sales: boolean;
  wishlist: boolean;
  members: boolean;
  invites: boolean;
  share_offers: boolean;
  user_tags: boolean;
  ai_audit: boolean;
};

export type ImportSelection = ExportSelection;

export type SortMode = "name" | "vintage" | "value" | "drink_window" | "priority" | "opportunity" | `sensory_${string}`;

export type Locale = "en" | "it";

export type AiOverlayProgress = {
  /** A ready-made status line, e.g. the shelf scanner's section count. */
  text?: string;
  itemName?: string;
  current?: number;
  total?: number;
} | null;

export type TastingEnjoyment = "" | "positive" | "negative";

export type PersonalDashboardWidgetId = "overview" | "ready" | "regions" | "maturity" | "balance" | "recent" | "deliveries" | "taste" | "news"
  | "featured" | "top_value" | "value_type" | "value_region" | "value_producer"
  | "tonight" | "past_window" | "to_collect" | "data_quality" | "style_balance"
  | "collection_value" | "availability" | "composition"
  | "purchase_value" | "value_changes" | "value_distribution" | "styles" | "vintages" | "grapes" | "producers" | "formats"
  | "next_peak" | "taste_origins" | "best_tastings" | "recent_tastings" | "memories" | "polaroids" | "tasting_rhythm" | "storage" | "wishlist" | "purposes" | "today";
/** Bento sizes on desktop: a third, half, two thirds or the whole row of a 12-column grid. */
export type PersonalDashboardWidgetWidth = "third" | "half" | "two_thirds" | "full";
export type PersonalDashboardWidget = { id: PersonalDashboardWidgetId; width: PersonalDashboardWidgetWidth; group_by?: "region" | "producer" | "type" | null };
export type PrimaryDashboardFocus = "collector" | "daily" | "balanced" | "personal";

export type DashboardFocus =
  | PrimaryDashboardFocus
  | "value"
  | "readiness"
  | "timeline"
  | "data"
  | "taste";

export type SettingsTab = "profile" | "ai" | "restaurant" | "storage" | "tags" | "sharing" | "users" | "photos" | "offers" | "operations" | "announcements" | "data";

export type AnnouncementDestination = "/home" | "/cellar" | "/pulse" | null;
export type AdminAnnouncement = {
  id: string;
  title: string;
  message: string;
  action_url: AnnouncementDestination;
  recipient_count: number;
  created_by_user_id: string | null;
  created_at: string;
};
export type AnnouncementDraft = Pick<AdminAnnouncement, "id" | "title" | "message" | "action_url"> & { confirm: true };

export type UserActivityLogEntry = {
  id: string;
  action: string;
  created_at: string;
  user_display_name: string;
  user_email: string;
};

export type ActiveUsersEstimate = {
  count: number;
  window_minutes: number;
  observed_since: string;
  last_activity_at: string | null;
};

export type DemoActivitySummary = {
  total_visits: number;
  visits_24h: number;
  visits_7d: number;
  last_visit_at: string | null;
};

export type OperationalMetricsOverview = {
  collected_at: string;
  system: {
    host: { cpu_percent: number; memory: { percent: number }; disk: { percent: number } };
    network: { tcp_established: number | null; tcp_time_wait: number | null; tcp_total: number | null };
    conntrack: { count: number | null; max: number | null };
  };
  application: {
    requests_total: number;
    errors_total: number;
    average_duration_ms: number | null;
    interactive_window_seconds?: number;
    interactive_requests_recent?: number;
    interactive_p50_duration_ms?: number | null;
    interactive_p95_duration_ms?: number | null;
    slow_requests_recent?: number;
    interactive_slowest_recent?: Array<{
      recorded_at: string;
      method: string;
      path: string;
      status_code: number;
      duration_ms: number;
    }>;
    recent_slow_requests?: Array<{
      recorded_at: string;
      method: string;
      path: string;
      status_code: number;
      duration_ms: number;
    }>;
    uptime_seconds: number;
  };
  business: {
    users_total: number;
    users_approved: number;
    users_blocked: number;
    users_enabled: number;
    households_total: number;
    household_inventory: Array<{
      name: string;
      is_demo: boolean;
      user_name: string;
      user_email: string;
      wine_records: number;
      bottles: number;
    }>;
    wines_total: number;
    bottles_total: number;
    bottles_in_cellar: number;
    bottles_to_collect: number;
    bottles_in_future_deliveries: number;
    tastings_total: number;
    tastings_30d: number;
    wishlist_items_total: number;
    ai_requests_30d: number;
    ai_successes_30d: number;
    wine_name_searches_30d: number;
    wine_name_search_cost_30d_usd: number;
    wine_photos_total: number;
    label_recognitions_30d: number;
    label_recognition_successes_30d: number;
    coownership_active: number;
    coownership_pending: number;
    wine_pulse: {
      enabled: boolean;
      ai_enabled: boolean;
      published: number;
      active_sources: number;
      healthy_sources: number;
      failed_sources: number;
      last_status: string;
      last_started_at: string | null;
      last_completed_at: string | null;
      last_error: string;
      last_run: {
        fetched: number;
        new: number;
        ai_processed: number;
        ai_errors: number;
        published: number;
        source_errors: number;
      };
    };
  };
  openai: {
    available: boolean;
    current_month_usd: number | null;
    previous_period_usd: number | null;
    change_percent: number | null;
    period_start: string | null;
    collected_at: string | null;
  };
  active_alerts: Array<{
    metric: string;
    label: string;
    value: number;
    suffix: string;
    severity: "warning" | "critical";
    opened_at: string;
    last_notified_at: string | null;
  }>;
  history_retention_days: number;
};

export type OperationalMetricsHistory = {
  hours: number;
  samples: Array<Pick<OperationalMetricsOverview, "collected_at" | "system" | "application" | "business">>;
};

export type WinePhotoSuggestion = {
  source_wine_id: string;
  thumbnail_url: string;
  detail_url: string;
};

export type WineImageRecognitionCandidate = {
  producer: string;
  estate: string;
  wine_name: string;
  cuvee: string;
  vintage: string;
  appellation: string;
  region: string;
  country: string;
  wine_type: string;
};

export type WineImageRecognitionResult = WineImageRecognitionCandidate & {
  recognition_id: string;
  status: "recognized" | "ambiguous" | "not_recognized" | "invalid_image" | "error";
  label_text: string[];
  alternative_candidates: WineImageRecognitionCandidate[];
  needs_user_confirmation: boolean;
  recognition_notes: string[];
  provider: "luna";
  matches: CatalogWine[];
  estimated_cost_usd: string;
};

export type WineImageRecognitionConfirmationResult = {
  catalog_entry_id: string | null;
  catalog_status: "existing" | "pending" | "skipped";
  sensory_profile_status: "available" | "pending" | "skipped";
  sensory_profile_source: string;
};

export type WinePhotoSuggestions = WinePhotoSuggestion[];

export type OperationalWinePhoto = {
  wine_id: string;
  name: string;
  producer: string;
  vintage: string;
  household_name: string;
  created_at: string;
  is_new: boolean;
  thumbnail_url: string;
  detail_url: string;
};

export type OperationalWinePhotos = {
  total: number;
  items: OperationalWinePhoto[];
};

export type CellarCommandWineCandidate = {
  wine_id: string;
  name: string;
  producer: string;
  vintage: string;
  format: string;
  quantity: number;
  unit_value: number | string | null;
  currency: string;
  value_source: "current" | "purchase" | "";
};

export type CellarCommandCatalogCandidate = {
  catalog_entry_id: string;
  name: string;
  producer: string;
  region: string;
  appellation: string;
  type: string;
  format: string;
  country: string;
  grapes_text: string;
};

export type CellarCommandWishlistList = {
  wishlist_list_id: string;
  name: string;
};

export type CellarCommandPurchaseDraft = {
  catalog_entry_id: string | null;
  lookup_source: "catalog" | "ai_required";
  name: string;
  producer: string;
  vintage: string;
  quantity: number;
  format: string;
  region: string;
  appellation: string;
  type: string;
  country: string;
  grapes_text: string;
  price: number | string | null;
  currency: string;
  merchant: string;
  order_date: string;
  status: string;
};

export type CellarCommandResult = {
  command_id: string;
  /** Further operations of the same message, sent as their own commands. */
  follow_up_texts?: string[];
  status: "processing" | "needs_confirmation" | "catalog_selection" | "wishlist_selection" | "draft_ready" | "ai_research_required" | "not_found" | "unsupported" | "executed" | "undone" | "failed";
  intent: string;
  message: string;
  candidates: CellarCommandWineCandidate[];
  catalog_candidates: CellarCommandCatalogCandidate[];
  wishlist_lists: CellarCommandWishlistList[];
  matched_wine: CellarCommandWineCandidate | null;
  tasting: {
    consumed_at: string;
    note: string;
    score_value: number | string | null;
    score_scale: number | null;
    enjoyment: TastingEnjoyment;
    occasion: string;
    pairing: string;
    companions: string;
  } | null;
  purchase_draft: CellarCommandPurchaseDraft | null;
  strategy_purpose: WineStrategyPurpose | null;
  strategy_quantity: number | null;
  strategy_bulk: boolean;
  collection_bulk: boolean;
  previous_quantity: number | null;
  new_quantity: number | null;
  model: string;
  estimated_cost_usd: number | string;
};

export type ViewName = "home" | "cellar" | "history" | "wishlist" | "offers" | "intelligence" | "assistant" | "pairing" | "pulse" | "buying" | "sommelier" | "help" | "settings" | "event";

export type WineStrategyPurpose = "drink" | "maturation" | "investment" | "special_occasion" | "undecided";

export type CellarIntelligencePreferences = {
  annual_drink_target: number;
  protected_capital_pct: number;
  special_occasion_target: number;
  next_special_occasion_date: string | null;
  planning_horizon_years: number;
  refresh_interval_days: number;
};

export type CellarIntelligenceWine = {
  wine_id: string;
  name: string;
  photo_thumbnail_url: string;
  producer: string;
  vintage: string;
  region: string;
  type: string;
  quantity: number;
  allocated_quantity: number;
  unallocated_quantity: number;
  currency: string;
  purchase_value: string;
  current_value: string;
  drink_from: number | null;
  drink_peak_from: number | null;
  drink_peak_to: number | null;
  drink_to: number | null;
  readiness: "unknown" | "too_young" | "ready" | "peak" | "late";
  purposes: Partial<Record<WineStrategyPurpose, number>>;
  signals: string[];
};

export type CellarIntelligenceSnapshot = {
  generated_at: string;
  fingerprint: string;
  preferences: CellarIntelligencePreferences;
  wine_count: number;
  bottle_count: number;
  allocated_bottle_count: number;
  allocation_coverage_pct: number;
  purpose_totals: Record<WineStrategyPurpose, number>;
  drink_now_count: number;
  maturation_count: number;
  investment_count: number;
  undecided_count: number;
  wines: CellarIntelligenceWine[];
};

export type CellarIntelligencePlan = {
  model: string;
  reasoning_effort: string;
  overview: string;
  immediate_action: string;
  risk_note: string;
  recommendations: Array<{
    wine_id: string;
    action: "drink" | "hold" | "monitor" | "decide" | "reclassify";
    priority: "high" | "medium" | "low";
    quantity: number;
    reason: string;
    recommended_purpose: WineStrategyPurpose | null;
    confidence: "high" | "medium" | "low";
    data_quality_score: number;
    missing_inputs: string[];
  }>;
  applied_recommendation_keys: string[];
  input_fingerprint: string;
  stale: boolean;
  stale_reasons: string[];
  generated_at: string;
  estimated_cost_usd: string;
};

export type WineNewsCategory = "wine_world" | "regions_vintages" | "producers" | "market" | "climate_vineyards" | "events_awards";

export type WineNewsArticle = {
  id: string;
  source: string;
  source_url: string;
  article_url: string;
  published_at: string;
  source_language: "it" | "en";
  original_title: string;
  headline: string;
  summary: string;
  category: WineNewsCategory;
  importance_score: number;
  image_url: string | null;
  ai_generated: boolean;
};

export type WineNewsFeed = {
  items: WineNewsArticle[];
  locale: Locale;
  category: WineNewsCategory | null;
  view: "current" | "archive";
  generated_at: string | null;
  total: number;
  offset: number;
  next_offset: number | null;
  has_more: boolean;
};

export type HistorySection = "tastings" | "moments" | "wines" | "sales" | "exits";

export type QuickWineFilter = "" | "mine" | "shared" | "in_cellar" | "drink_now" | "drink_soon" | "past_window" | "future_deliveries" | "to_collect" | "missing_data" | "low_stock" | "missing_sale_price";

export type MaturityPhase = "early" | "drinkable" | "peak" | "past" | "unknown";

export type MaturityFilter = { year: number; tone: WineTone } | null;

export type RegionalGapTarget = { region: string; targetPct: number };

export type RegionalGapTargetDraft = { region: string; targetPct: string };

export type OperationalActionItem = {
  id: string;
  kind: string;
  title: string;
  detail: string;
  count: number;
  signature: string;
  onOpen: () => void;
};

export type WineAiFeature = "all" | "notes" | "drink-window" | "value" | "grapes" | "scores";

export type ThemePreference =
  | "system"
  | "light"
  | "dark"
  | "private-cellar"
  | "sepia"
  | "white-wine"
  | "red-wine"
  | "rose-wine"
  | "champagne"
  | "bordeaux"
  | "burgundy"
  | "tuscany"
  | "piedmont"
  | "ticino"
  | "atelier"
  | "midnight-ledger"
  | "maison-champagne"
  | "pietra-vigna"
  | "cave-privee";

export type TastingArchiveEntry = {
  memory_photo_location?: { latitude: number; longitude: number } | null;
  memory_photo_url?: string;
  id: string;
  wine: Wine;
  consumed_at: string;
  note: string;
  rating: number;
  score_value?: number | string | null;
  score_scale?: number | null;
  enjoyment: TastingEnjoyment;
  occasion: string;
  pairing: string;
  companions: string;
  perceived?: PerceivedTraits;
  source?: string;
  source_text?: string;
  sommelier_feedback: string;
  sommelier_pairing_score: number | null;
  sommelier_pairing_advice: string;
  sommelier_feedback_cost_usd: string | null;
  sommelier_feedback_at: string | null;
  created_at: string;
};

export type TastingReflectionResult = {
  feedback: string;
  pairing_score: number;
  advice: string;
  model: string;
  reasoning_effort: string;
  estimated_cost_usd: number;
};

export type ValueBreakdownItem = { label: string; value: number };

export type BreakdownMetric = "value" | "bottles" | "wines";

export type WineCollectionFilters = {
  query: string;
  region: string;
  type: string;
  status: string;
  storage: string;
  strategyPurpose: WineStrategyPurpose | "";
  minPrice: number | null;
  maxPrice: number | null;
  ownership: string;
  quick: string;
  tags: string[];
  grapes: string[];
  currentYear: number;
  now: Date;
  session: Session | null;
};

export type TasteDimensionPreference = {
  preference: number;
  confidence: number;
  samples: number;
};

/** [name, score, bottles drunk, average stars 1..6]; older profiles carry only the first two. */
export type TastePreferenceEntry = [string, number, number?, (number | null)?];

export type TasteProfile = {
  category: string;
  dimensions: Record<string, TasteDimensionPreference>;
  attributes: Record<string, TastePreferenceEntry[]>;
  confidence: number;
  sample_count: number;
  tasting_count?: number;
  star_rating_count?: number;
  confidence_level: "emerging" | "probable" | "established";
  rebuilt_at?: string;
};

export type TasteProfileEvidence = {
  tasting_rating_count: number;
  enjoyment_only_count: number;
  direct_rating_count: number;
  unique_wine_count: number;
  sensory_covered_count: number;
  sensory_missing_count: number;
};

export type TasteProfileCollection = {
  profiles: TasteProfile[];
  evidence?: TasteProfileEvidence;
};

export type TasteDeclaration = {
  answers: Record<string, number>;
  updated_at: string | null;
};

export type TasteProfileAlgorithmDimension = {
  dimension: string;
  v2_preference: number | null;
  v2_confidence: number | null;
  candidate_preference: number | null;
  candidate_confidence: number | null;
  scale_gap: number | null;
};

export type TasteProfileAlgorithmCategory = {
  category: string;
  sample_count: number;
  v2_version: number;
  v2_confidence: number;
  candidate_version: number | null;
  candidate_confidence: number | null;
  candidate_neutral_rating: number | null;
  dimensions: TasteProfileAlgorithmDimension[];
  rebuilt_at: string;
};

export type TasteProfileAlgorithmDiagnostics = {
  mode: "shadow";
  active_version: number;
  candidate_version: number;
  categories: TasteProfileAlgorithmCategory[];
  validation: {
    status: "ready" | "insufficient";
    method: "leave_one_wine_out" | "leave_one_experience_out";
    tested_experiences: number;
    positive_experiences: number;
    negative_experiences: number;
    v2_mean_absolute_error: number | null;
    candidate_mean_absolute_error: number | null;
    v2_ranking_auc?: number | null;
    candidate_ranking_auc?: number | null;
    /** Expected rating from the most similar rated wines: what "Will I like it?" uses. */
    neighbour_ranking_auc?: number | null;
    /** Mean distance in stars from the real rating, against always guessing the usual rating. */
    neighbour_star_error?: number | null;
    usual_rating_star_error?: number | null;
    winner: "v2" | "candidate" | "tie" | "insufficient";
  };
};

export type LegacyTastingClaimStatus = { unassigned_count: number };
export type LegacyTastingClaimResult = TasteProfileCollection & { claimed_count: number };

export type TasteMatch = {
  unavailable_reason?: string | null;
  score: number | null;
  confidence: number;
  matching_traits: string[];
  conflicting_traits: string[];
  /** AI spent building a missing wine profile ("Will I like it?" preview only). */
  estimated_cost_usd?: string;
  /** The wine's own sensory profile was compared, not the typical one of its appellation or type. */
  wine_specific?: boolean;
  /** What the score rests on; star-based ones carry expected_rating and similar_wines. */
  basis?: "" | "taste_profile" | "similar_wines" | "own_rating" | "stated_taste" | "usual_rating" | "same_wine" | "same_producer";
  expected_rating?: number | null;
  similar_wines?: number;
  /** Other vintages (same_wine) or other wines of the producer (same_producer) behind the score. */
  related_wines?: number;
};

export type TasteMatchBatchResponse = { matches: Record<string, TasteMatch> };

export type SensoryRefinementRun = {
  id: string;
  identity_id: string;
  name: string;
  producer: string;
  vintage: string;
  status: "queued" | "running" | "completed" | "failed";
  issue: string;
  proposal: WineSensoryProfile | null;
};

export type WineSensoryProfile = {
  is_proposal?: boolean;
  baseline_revision?: string;
  baseline_dimensions?: Record<string, number | null>;
  model?: string;
  estimated_cost_usd?: string;
  identity_id: string;
  name: string;
  producer: string;
  vintage: string;
  dimensions: Record<string, number | null>;
  source: string;
  confidence: number;
  validated: boolean;
  generation_status: string;
  generated_at: string;
  provenance?: Record<string, SensoryProfileProvenanceDimension>;
};

export type WineSensorySignature = Omit<WineSensoryProfile, "name" | "producer" | "vintage">;

export type SensoryAdminScope = "cellar" | "references" | "catalog";

export type WineSensoryProfileSummary = {
  research_enabled?: boolean;
  wines_with_profile: number;
  wines_without_profile: number;
  generated_by_ai: number;
  inferred_from_metadata: number;
  manually_validated: number;
  low_confidence: number;
};

export type WineSensoryBatchPreview = {
  missing: number;
  deterministic: number;
  requires_ai: number;
  wines?: { name: string; producer: string; vintage: string; deterministic: boolean }[];
};

export type WineSensoryBatchRun = {
  id: string;
  scope: SensoryAdminScope;
  status: "queued" | "running" | "completed" | "failed";
  issue: string;
  total: number;
  processed: number;
  resolved: number;
  ai_generated: number;
  skipped: number;
  failed: number;
};

export type SensoryProfileBaseline = {
  id: string;
  entity_type: string;
  entity_key: string;
  dimensions: Record<string, number | null>;
  confidence: number;
  is_active: boolean;
};
export type SensoryResearchCandidate = { id: string; name: string; producer: string; vintage: string };
export type SensorySourceEvidence = {
  attribution_excerpt?: string;
  excerpt: string; source_url: string; scope: "exact_vintage" | "wine_style" | "other_vintage" | "historical_nv";
  vintage: string; published_year: number | null; publisher: string; role: "producer" | "critic" | "retailer";
};
export type CompletedSensoryDimension = {
  documentary_evidence?: SensoryTraitReview["evidence"];
  value: number | null; origin: "corroborated" | "single_source" | "wine_style" | "similar_wines" | "ai_inference" | "unknown";
  rationale?: string; lower?: number | null; upper?: number | null;
  inference_basis?: "verified_description" | "mixed_sources" | "unverified_source" | "model_knowledge" | null;
  calculation_method?: string;
  context_evidence?: SensorySourceEvidence[];
  sensory_support?: "intensity" | "description" | "context" | "none" | null;
  unverified_evidence?: SensorySourceEvidence[];
  confidence: number; issue: string; evidence: SensorySourceEvidence[];
  references: Array<{ name: string; producer: string; vintage: string; similarity: number; value: number; evidence: SensorySourceEvidence; identity_evidence?: SensorySourceEvidence | null; production_evidence?: SensorySourceEvidence[] }>;
};
export type SensoryProfileProvenanceDimension = Partial<Omit<CompletedSensoryDimension, "origin">> & {
  origin: CompletedSensoryDimension["origin"] | "baseline";
  confidence: number;
};
export type SensoryResearchComparison = {
  dimension: string; agreement: "corroborated" | "conflicting" | "single_source";
  independent: boolean; explanation: string; evidence: Array<{ excerpt: string; source_url: string }>;
};
export type SensoryResearchTrait = { value: number; basis: "documented" | "inferred"; excerpt: string; source_url: string };
export type SensoryResearchResult = {
  previous_profile?: { dimensions: Record<string, number>; provenance: Record<string, unknown>; source: string; validated: boolean; confidence: number; model: string; generated_at: string | null; replaced_at: string; replaced_by: string } | null;
  agent_steps?: { turn: number; web_search_calls: number; cost_usd: string; tools: string[] }[];
  application?: {
    policy_version: string; eligible: boolean; reason: string;
    dimensions: Record<string, { value: number; confidence: number; origin: "agent" | "baseline"; reason: string }>;
    updated: string[]; retained: string[]; review_required: string[];
    candidates?: Record<string, { value: number; confidence: number; origin: "agent" | "baseline"; reason: string }>;
  } | null;
  wine_id: string; identity_id: string | null; name: string; producer: string; vintage: string;
  status: "ready" | "incomplete" | "no_evidence" | "failed" | "skipped" | "applied";
  issue: string; summary: string; limitations: string; vintage_confirmed: boolean; confidence: number;
  identity_ambiguous?: boolean;
  identity_confirmed?: boolean; identity_evidence?: SensorySourceEvidence | null;
  agent_summary?: string; agent_limitations?: string;
  comparisons?: SensoryResearchComparison[];
  baseline: Record<string, number>; dimensions: Record<string, SensoryResearchTrait>;
  baseline_source?: string; baseline_validated?: boolean; baseline_confidence?: number | null;
  complete_profile?: Record<string, CompletedSensoryDimension>;
  coverage?: Record<string, number>; warnings?: string[];
  source_checks?: Record<string, { status: string; content_type: string; http_status: number | null; matched_excerpts: number; unmatched_excerpts: number }>;
  aromas: Array<{ name: string; excerpt: string; source_url: string }>;
  sources: Array<{ url: string; title: string }>; model: string; prompt_version: string; cost_usd: string;
  web_search_calls?: number; duration_ms?: number;
};
export type SensoryResearchRun = {
  id: string; status: string; issue: string; max_wines: number; selected_wines: number; budget_usd: string; cost_usd: string;
  results: SensoryResearchResult[]; created_at: string; updated_at: string;
};
export type SensoryReferencePreview = {
  revision: string;
  profiles_to_review: number;
  previously_approved_profiles: number;
  excluded: string[];
  rows: Array<{
    status: "new" | "matched" | "imported" | "conflict";
    identity_id: string | null;
    existing_dimensions: Record<string, number | null>;
    previously_approved: boolean;
    review_status: "needs_evidence_review";
    conflicts: string[];
    traits: SensoryTraitReview[];
    dossier: {
      id: string; name: string; producer: string; vintage: string; country: string;
      source_url: string; checked_on: string;
      analytical: Record<string, string>; observations: Record<string, string>;
      limitations: string[]; reuse: string;
    };
  }>;
};

export type SensoryTraitReview = {
  dimension: string;
  current_value: number | null;
  status: "described" | "conflicting" | "context_only" | "no_evidence";
  rationale: string;
  numerical_validation: "not_validated";
  evidence: Array<{ source_url: string; publisher: string; summary: string; note_date: string | null }>;
};
export type WineEvidenceReview = {
  identity_id: string; name: string; producer: string; vintage: string;
  previously_approved: boolean;
  dossier: SensoryReferencePreview["rows"][number]["dossier"] | null;
  traits: SensoryTraitReview[];
};

export type GuidedSensoryProposal = {
  identity_id: string; revision: string; policy: string; previously_approved: boolean;
  undo_history_id: string | null;
  choices: Array<{
    trait: SensoryTraitReview; action: "retain" | "adjust" | "blocked" | "recorded";
    proposed_value: number | null; lower: number | null; upper: number | null; advice: string;
  }>;
};
export type PurchaseImportRow = {
  name: string; producer: string; vintage: string; format: string;
  quantity: number | null; unit_price: string | number | null;
  line_total: string | number | null; wine_type?: string; warnings: string[];
};
export type PurchaseImportPreview = {
  id: string; status: string; estimated_cost_usd: string | number;
  extraction: {
    supplier: string; reference: string; order_date: string | null; currency: string | null;
    document_total: string | number | null; additional_costs: string | number | null;
    rows: PurchaseImportRow[]; warnings: string[];
  };
  matches: Array<Array<{ id: string; name: string; producer: string; vintage: string; format: string; currency: string; wine_type?: string; has_photo?: boolean }>>;
};
export type PendingPurchase = { id: string; supplier: string; reference: string; expected_delivery: string | null; bottles: number };
export type PurchasePhotoSuggestion = { id: string; thumbnail_url: string };
export type PurchaseDocument = { id: string; filename: string; mime: string; size: number; supplier: string; reference: string; status: string; wine_count: number; url: string };
export type PurchaseImportResult = { id: string; status: "received" | "pending"; wine_ids: string[]; bottles: number; unavailable_photo_wine_ids?: string[] };

export type BottlePhotoRow = {
  name: string;
  producer: string;
  vintage: string;
  format: string;
  style: string;
  region: string;
  quantity: number;
  confidence: "high" | "medium" | "low";
  image_index: number;
  x: number;
  y: number;
  width: number;
  height: number;
  existing_wine: { wine_id: string; name: string; producer: string; vintage: string; quantity: number } | null;
  catalog: { catalog_entry_id: string; name: string; producer: string; region: string; appellation: string; type: string; format: string; country: string; grapes_text: string } | null;
};

export type BottlePhotoScanStatus = {
  id: string;
  status: "running" | "done" | "failed";
  stage: "reading" | "matching" | "done";
  photos_total: number;
  photos_done: number;
  wines_found: number;
  error: string;
  result: { rows: BottlePhotoRow[]; photo_count: number; model: string; estimated_cost_usd: string } | null;
};

export type BottlePhotoConfirmResult = {
  created_wine_ids: string[];
  updated_wine_ids: string[];
  bottles: number;
  saved_rows: number;
  limit_reached: boolean;
};

/** News e-mail campaigns (docs/EMAIL_CAMPAIGNS.md); mirrors backend/app/schemas/email_campaign.py. */
export type EmailBlockType = "heading" | "paragraph" | "image" | "button";

export type EmailBlock = {
  type: EmailBlockType;
  text: string;
  asset_id: string;
  caption: string;
  path: string;
};

export type EmailDraft = {
  locale: Locale;
  subject: string;
  preheader: string;
  blocks: EmailBlock[];
};

export type EmailAssetItem = {
  id: string;
  kind: "library" | "upload";
  title: string;
  description: string;
  url: string;
};

export type EmailRecipient = {
  id: string;
  display_name: string;
  email: string;
  locale: string;
  opted_out: boolean;
};

export type EmailCampaignSummary = {
  id: string;
  subject: string;
  locale: string;
  recipient_count: number;
  sent_count: number;
  failed_count: number;
  created_at: string;
  finished_at: string | null;
};

// Generic spreadsheet import (backend/app/schemas/spreadsheet_import.py).
export type SpreadsheetSheetKind = "inventory" | "wishlist" | "tasting" | "movements" | "summary" | "ignore";
export type SpreadsheetConfidence = "high" | "medium" | "low";

export type SpreadsheetColumn = {
  key: string;
  header: string;
  field: string;
  confidence: SpreadsheetConfidence;
  source: string;
  alternatives: string[];
  samples: string[];
  filled: number;
  formulas_without_values: number;
  rejected_field: string;
  name_order: "" | "producer_first" | "wine_first";
  position_separator: string;
  currency: string;
  currency_ambiguous: boolean;
  date_order: "" | "dmy" | "mdy";
  score_scale: number | null;
};

export type SpreadsheetQuestion = {
  code: "currency" | "date_order" | "rating_words" | "position_split" | string;
  column: string;
  default: string;
  options: string[];
  examples: string[];
};

export type SpreadsheetTableAnalysis = {
  id: string;
  sheets: string[];
  title: string;
  header_row: number;
  row_count: number;
  kind: SpreadsheetSheetKind;
  kind_confidence: SpreadsheetConfidence;
  allowed_fields: string[];
  columns: SpreadsheetColumn[];
  currency: string;
  questions: SpreadsheetQuestion[];
  warnings: string[];
  movement_direction: "in" | "out";
};

export type SpreadsheetNameOverride = { producer: string; name: string; vintage: string };

export type SpreadsheetTableMapping = {
  id: string;
  kind: SpreadsheetSheetKind;
  columns: Record<string, string>;
  currency: string;
  date_orders: Record<string, "dmy" | "mdy">;
  split_positions: Record<string, boolean>;
  rating_words: "standard" | "notes_only";
  buy_again_to_wishlist: boolean;
  name_overrides: Record<string, SpreadsheetNameOverride>;
  movement_direction: "in" | "out";
  stock_includes_movements: "yes" | "no" | null;
};

export type SpreadsheetMapping = { fingerprint: string; tables: SpreadsheetTableMapping[] };

export type SpreadsheetAnalysis = {
  file_format: "xlsx" | "xls" | "ods" | "csv";
  fingerprint: string;
  tables: SpreadsheetTableAnalysis[];
  skipped_sheets: { name: string; reason: "no_table" }[];
  saved_mapping: SpreadsheetMapping | null;
  default_currency: string;
  fields_by_kind: Record<string, string[]>;
};

export type SpreadsheetNameRow = {
  ref: string;
  table_id: string;
  sheet: string;
  row: number;
  raw: string;
  producer: string;
  name: string;
  vintage: string;
  rule: string;
};

export type SpreadsheetWarning = {
  code: string;
  table_id: string;
  sheet: string;
  row: number | null;
  column: string;
  value: string;
};

export type SpreadsheetPreview = {
  tables: { id: string; kind: SpreadsheetSheetKind; rows: number; wines: number; bottles: number; wishlist: number; tastings: number; movements: number; skipped_rows: number }[];
  names: SpreadsheetNameRow[];
  unresolved_names: number;
  wines_total: number;
  wine_new: number;
  wine_duplicates: number;
  sample_wine_duplicates: string[];
  bottles_total: number;
  wishlist_total: number;
  wishlist_new: number;
  wishlist_duplicates: number;
  tastings_total: number;
  tastings_linked: number;
  warnings: SpreadsheetWarning[];
  free_tier_label_limit: number | null;
  free_tier_active_labels: number | null;
  free_tier_labels_required: number | null;
  free_tier_importable_wines: number | null;
  ai_free_names_left: number;
  movements_total: number;
  movements_linked: number;
  movements_drunk: number;
  movements_unmatched: number;
  balance_questions: string[];
  balance_example: SpreadsheetBalanceExample | null;
};

export type SpreadsheetBalanceExample = {
  table_id: string;
  wine: string;
  stock: number;
  stock_sheet: string;
  movements_sheet: string;
  steps: { date: string; delta: number }[];
  if_included: number;
  if_applied: number;
};

export type SpreadsheetNameSuggestion = { raw: string; producer: string; name: string; vintage: string; confidence: string };

export type SpreadsheetNameSplitResult = {
  suggestions: SpreadsheetNameSuggestion[];
  unsplit: number;
  free_names_used: number;
  ai_free_names_left: number;
  needs_credits: number;
  charged_cost_usd: string;
};

export type SpreadsheetImportResult = {
  wines_imported: number;
  wines_updated: number;
  wines_skipped: number;
  wines_over_free_tier: number;
  wishlist_imported: number;
  wishlist_skipped: number;
  tastings_imported: number;
  movements_imported: number;
};

/** Years after the vintage a label peaks and ends, as this household found it. */
export type LabelAging = { peak_years: number; end_years: number };
export type LabelAgingResult = { label_aging: LabelAging | null; wines: Wine[] };

/** What is known about a wine seen on a shelf; notes come from the AI only on request. */
export type WineQuickLook = {
  grapes_text: string;
  notes: string;
  generated: boolean;
  estimated_cost_usd: number;
};
