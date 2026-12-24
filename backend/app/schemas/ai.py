from datetime import datetime
from decimal import Decimal
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field

CellarCommandEnjoyment = Literal["", "positive", "negative"]
CellarCommandStatus = Literal[
    "processing",
    "needs_confirmation",
    "catalog_selection",
    "wishlist_selection",
    "draft_ready",
    "ai_research_required",
    "not_found",
    "unsupported",
    "executed",
    "undone",
    "failed",
]


class AiAuditLogResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    household_id: UUID
    user_id: UUID | None = None
    entity_type: str
    entity_id: UUID
    feature: str
    model: str
    reasoning_effort: str = ""
    outcome: str
    summary: str
    sources: list[dict]
    input_tokens: int = 0
    cached_input_tokens: int = 0
    output_tokens: int = 0
    total_tokens: int = 0
    estimated_cost_usd: Decimal = Decimal("0")
    created_at: datetime


class AiUsageBucket(BaseModel):
    requests: int
    input_tokens: int
    cached_input_tokens: int
    output_tokens: int
    total_tokens: int
    estimated_cost_usd: Decimal


class AiUsageResponse(BaseModel):
    today: AiUsageBucket
    current_month: AiUsageBucket
    all_time: AiUsageBucket
    currency: str = "USD"
    is_estimate: bool = True


class AiSettingsResponse(BaseModel):
    has_openai_api_key: bool
    can_use_personal_openai_key: bool = True
    provider_mode: str
    provider_options: list[str]
    app_credit_balance_usd: Decimal = Decimal("0")
    ai_credit_pack_size_usd: Decimal = Decimal("0")
    can_use_app_credits: bool = False
    can_use_included_wine_search: bool = False
    can_use_purchase_import: bool = False
    purchase_import_included: bool = False
    ai_notes_model: str
    drink_window_model: str
    value_model: str
    grape_model: str
    score_model: str
    wishlist_model: str
    pairing_model: str
    model_advisor_enabled: bool = False
    pairing_preferences: str = ""
    pairing_candidate_limit: int = 25
    model_options: list[str]


class AiSettingsUpdate(BaseModel):
    openai_api_key: str | None = None
    provider_mode: str | None = Field(default=None, pattern="^(auto|user_key|credits)$")
    ai_notes_model: str | None = None
    drink_window_model: str | None = None
    value_model: str | None = None
    grape_model: str | None = None
    score_model: str | None = None
    wishlist_model: str | None = None
    pairing_model: str | None = None
    model_advisor_enabled: bool | None = None
    pairing_preferences: str | None = Field(default=None, max_length=2000)
    pairing_candidate_limit: int | None = Field(default=None, ge=5, le=50)


class AiGenerationRequest(BaseModel):
    locale: str = Field(default="it", pattern="^(it|en)$")
    model: str | None = Field(default=None, max_length=120)
    force_refresh: bool = False


class CellarCommandRequest(BaseModel):
    request_id: UUID
    text: str = Field(min_length=3, max_length=2000)
    locale: str = Field(default="it", pattern="^(it|en)$")
    timezone: str = Field(default="Europe/Zurich", min_length=1, max_length=80)


class CellarCommandExecuteRequest(BaseModel):
    wine_id: UUID | None = None
    confirm_all: bool = False


class CellarCommandWishlistExecuteRequest(BaseModel):
    wishlist_list_id: UUID


class CellarCommandWineCandidate(BaseModel):
    wine_id: UUID
    name: str
    producer: str = ""
    vintage: str = ""
    format: str = ""
    quantity: int
    unit_value: Decimal | None = None
    currency: str = ""
    value_source: Literal["current", "purchase", ""] = ""


class CellarCommandCatalogCandidate(BaseModel):
    catalog_entry_id: UUID
    name: str
    producer: str = ""
    region: str = ""
    appellation: str = ""
    type: str = ""
    format: str = ""
    country: str = ""
    grapes_text: str = ""


class CellarCommandWishlistList(BaseModel):
    wishlist_list_id: UUID
    name: str


class CellarCommandPurchaseDraft(BaseModel):
    catalog_entry_id: UUID | None = None
    lookup_source: Literal["catalog", "ai_required"]
    name: str
    producer: str = ""
    vintage: str = ""
    quantity: int = 1
    format: str = ""
    region: str = ""
    appellation: str = ""
    type: str = ""
    country: str = ""
    grapes_text: str = ""
    price: Decimal | None = None
    currency: str = ""
    merchant: str = ""
    order_date: str = ""
    status: str = "Ordered"


class CellarCommandTasting(BaseModel):
    consumed_at: str = ""
    note: str = ""
    score_value: Decimal | None = None
    score_scale: int | None = None
    enjoyment: CellarCommandEnjoyment = ""
    occasion: str = ""
    pairing: str = ""
    companions: str = ""


class CellarCommandResponse(BaseModel):
    command_id: UUID
    status: CellarCommandStatus
    intent: str = "unsupported"
    message: str
    # Further operations described in the same message, each to be sent as its own command.
    follow_up_texts: list[str] = Field(default_factory=list)
    candidates: list[CellarCommandWineCandidate] = Field(default_factory=list)
    catalog_candidates: list[CellarCommandCatalogCandidate] = Field(default_factory=list)
    wishlist_lists: list[CellarCommandWishlistList] = Field(default_factory=list)
    matched_wine: CellarCommandWineCandidate | None = None
    tasting: CellarCommandTasting | None = None
    purchase_draft: CellarCommandPurchaseDraft | None = None
    strategy_purpose: (
        Literal["drink", "maturation", "investment", "special_occasion", "undecided"] | None
    ) = None
    strategy_quantity: int | None = None
    strategy_bulk: bool = False
    collection_bulk: bool = False
    previous_quantity: int | None = None
    new_quantity: int | None = None
    model: str = ""
    estimated_cost_usd: Decimal = Decimal("0")


class WineLabelEnrichmentRequest(AiGenerationRequest):
    label: str = Field(min_length=2, max_length=260)
    source: str = Field(default="label", pattern="^(label|manual|photo)$")
    confirmed_name: str = Field(default="", max_length=160)
    confirmed_producer: str = Field(default="", max_length=160)
    confirmed_vintage: str = Field(default="", max_length=4)
    confirmed_appellation: str = Field(default="", max_length=160)


class WineLabelEnrichmentResponse(BaseModel):
    name: str = ""
    producer: str = ""
    vintage: str = ""
    type: str = ""
    region: str = ""
    appellation: str = ""
    country: str = ""
    grapes_text: str = ""
    confidence: str = "low"
    notes: str = ""


class WishlistPortfolioStrategyRequest(AiGenerationRequest):
    wishlist_list_id: UUID | None = None
    use_taste_profile: bool = True


class RegionalGapCurrentAllocation(BaseModel):
    region: str = Field(min_length=1, max_length=80)
    current_pct: Decimal = Field(ge=0, le=100)
    value_chf: Decimal = Field(ge=0)


class RegionalGapTarget(BaseModel):
    region: str = Field(min_length=1, max_length=80)
    target_pct: Decimal = Field(ge=0, le=100)


class RegionalGapTargetSuggestionRequest(AiGenerationRequest):
    profile: str = Field(pattern="^(investment|readiness|daily|balanced)$")
    current_allocation: list[RegionalGapCurrentAllocation] = Field(min_length=1, max_length=12)


class RegionalGapTargetSuggestionResponse(BaseModel):
    model: str
    reasoning_effort: str = ""
    profile: str
    rationale: str = ""
    targets: list[RegionalGapTarget] = Field(default_factory=list)
    estimated_cost_usd: Decimal = Decimal("0")


class PairingRequest(AiGenerationRequest):
    dish: str = Field(default="", max_length=240)
    target_wine_id: UUID | None = None
    dietary_preferences: str = Field(default="", max_length=600)
    allergies: str = Field(default="", max_length=600)
    # Written for this request only, never stored; None uses the saved preferences.
    pairing_preferences: str | None = Field(default=None, max_length=2000)
    max_price_chf: Decimal | None = Field(default=None, gt=0, le=100000)
    include_market: bool = False
    market_only: bool = False
    only_ideal_drink_window: bool = False
    ignore_preferences: bool = False
    prefer_local_wines: bool = False
    local_origin: str = Field(default="", max_length=160)


class PairingCellarMatch(BaseModel):
    wine_id: UUID
    wine_name: str
    producer: str = ""
    reason: str = ""
    serving_note: str = ""
    taste_affinity: int = Field(default=0, ge=0, le=6)


class PairingMarketWine(BaseModel):
    name: str
    producer: str = ""
    price_hint: str = ""
    reason: str = ""
    taste_affinity: int = Field(default=0, ge=0, le=6)


class PairingDishRecommendation(BaseModel):
    name: str
    description: str = ""
    why_it_works: str = ""
    dietary_note: str = ""


class PairingResponse(BaseModel):
    summary: str = ""
    model: str
    reasoning_effort: str = ""
    taste_profile_applied: bool = False
    cellar_matches: list[PairingCellarMatch] = Field(default_factory=list)
    market_recommendations: dict[str, list[PairingMarketWine]] = Field(default_factory=dict)
    dish_recommendations: list[PairingDishRecommendation] = Field(default_factory=list)
    estimated_cost_usd: Decimal = Decimal("0")


class RestaurantWineListEntry(BaseModel):
    """A transcribed item from a photographed restaurant wine list."""

    name: str = ""
    producer: str = ""
    vintage: str = ""
    price_text: str = ""
    style: str = ""


class RestaurantWineListRecommendation(RestaurantWineListEntry):
    # Its position in `wines`: follow-up questions name the choices by it.
    list_index: int = -1
    reason: str = ""
    serving_note: str = ""
    taste_affinity: int = Field(default=0, ge=0, le=6)


class RestaurantWineListScanResponse(BaseModel):
    summary: str = ""
    extracted_text: str = ""
    wines: list[RestaurantWineListEntry] = Field(default_factory=list)
    recommendations: list[RestaurantWineListRecommendation] = Field(default_factory=list)
    taste_profile_applied: bool = False
    model: str
    reasoning_effort: str = ""
    estimated_cost_usd: Decimal = Decimal("0")


class RestaurantWineListQuestionWine(BaseModel):
    """A wine returned by an earlier scan, sent back by the client as untrusted context."""

    name: str = Field(min_length=1, max_length=180)
    producer: str = Field(default="", max_length=180)
    vintage: str = Field(default="", max_length=12)
    price_text: str = Field(default="", max_length=80)
    style: str = Field(default="", max_length=100)


class RestaurantWineListQuestionTurn(BaseModel):
    role: Literal["user", "assistant"]
    content: str = Field(min_length=1, max_length=1500)


class RestaurantWineListQuestionRequest(AiGenerationRequest):
    question: str = Field(min_length=2, max_length=500)
    wines: list[RestaurantWineListQuestionWine] = Field(min_length=1, max_length=120)
    history: list[RestaurantWineListQuestionTurn] = Field(default_factory=list, max_length=8)
    dish: str = Field(default="", max_length=240)
    max_price_chf: Decimal | None = Field(default=None, gt=0, le=100000)
    ignore_preferences: bool = False
    # "shop" answers about bottles recognized on a wine-shop shelf.
    setting: Literal["restaurant", "shop"] = "restaurant"
    # The choices already shown, best first, as indexes into `wines`.
    recommended_indexes: list[int] = Field(default_factory=list, max_length=5)


WineShelfCellarMode = Literal["ignore", "avoid_owned", "fill_gaps"]


class WineShelfBottle(BaseModel):
    """A bottle recognized on a shelf photo; the box is normalized to that photo."""

    name: str = ""
    producer: str = ""
    vintage: str = ""
    style: str = ""
    region: str = ""
    price_text: str = ""
    confidence: Literal["high", "medium", "low"] = "low"
    owned: bool = False
    image_index: int = 0
    x: float = 0
    y: float = 0
    width: float = 0
    height: float = 0


class WineShelfRecommendation(BaseModel):
    bottle_index: int
    rank: int
    reason: str = ""
    taste_affinity: int = Field(default=0, ge=0, le=6)


class WineShelfScanResponse(BaseModel):
    summary: str = ""
    bottles: list[WineShelfBottle] = Field(default_factory=list)
    recommendations: list[WineShelfRecommendation] = Field(default_factory=list)
    photo_count: int = 1
    taste_profile_applied: bool = False
    cellar_mode: WineShelfCellarMode = "ignore"
    model: str
    reasoning_effort: str = ""
    estimated_cost_usd: Decimal = Decimal("0")


class WineShelfScanStatus(BaseModel):
    """Progress of a background shelf scan; the result is set once it is done."""

    id: UUID
    status: Literal["running", "done", "failed"]
    stage: Literal["reading", "ranking", "done"]
    sections_total: int = 0
    sections_done: int = 0
    bottles_found: int = 0
    error: str = ""
    result: WineShelfScanResponse | None = None


class RestaurantWineListQuestionResponse(BaseModel):
    answer: str = ""
    referenced_indexes: list[int] = Field(default_factory=list)
    taste_profile_applied: bool = False
    model: str
    reasoning_effort: str = ""
    estimated_cost_usd: Decimal = Decimal("0")


class TastingReflectionRequest(AiGenerationRequest):
    wine_id: UUID
    tasting_id: UUID
    personal_feedback: str = Field(default="", max_length=1200)


class TastingReflectionResponse(BaseModel):
    feedback: str = ""
    pairing_score: int = Field(ge=1, le=10)
    advice: str = ""
    model: str
    reasoning_effort: str = ""
    estimated_cost_usd: Decimal = Decimal("0")


class BuyingAdviceRequest(AiGenerationRequest):
    purpose: str = Field(pattern="^(drink_now|cellar|pairing)$")
    pairing_with: str = Field(default="", max_length=240)
    preferences: str = Field(default="", max_length=600)
    wine_type: Literal["", "Red", "White", "Rose", "Sparkling", "Sweet", "Fortified", "Other"] = ""
    region: str = Field(default="", max_length=160)
    use_taste_profile: bool = True
    check_availability: bool = False
    needed_by: str = Field(pattern="^(today|tomorrow|can_wait)$")
    location: str = Field(default="", max_length=160)
    min_price_chf: Decimal | None = Field(default=None, gt=0, le=100000)
    max_price_chf: Decimal | None = Field(default=None, gt=0, le=100000)


class BuyingRecommendation(BaseModel):
    name: str
    producer: str = ""
    vintage: str = ""
    merchant: str = ""
    merchant_type: str = "online"
    price: str = ""
    currency: str = "CHF"
    availability: str = ""
    delivery_estimate: str = ""
    source_url: str
    reason: str = ""
    local: bool = False
    confidence: str = "medium"


class BuyingAdviceResponse(BaseModel):
    summary: str = ""
    model: str
    reasoning_effort: str = ""
    recommendations: list[BuyingRecommendation] = Field(default_factory=list)
    warning: str = ""
    profile_applied: bool = False
    availability_checked: bool = False
    estimated_cost_usd: Decimal = Decimal("0")


class WineCompareRequest(AiGenerationRequest):
    wine_ids: list[UUID] = Field(min_length=2, max_length=2)


class WineCompareResponse(BaseModel):
    model: str
    reasoning_effort: str = ""
    style_profile: str
    readiness: str
    occasion: str
    cellar_value: str
    verdict: str
    estimated_cost_usd: Decimal


class WishlistPortfolioStrategyResponse(BaseModel):
    model: str
    reasoning_effort: str = ""
    overview: str
    buy_now: str
    wait_watch: str
    allocation: str
    next_step: str
    wishlist_list_id: UUID | None = None
    wishlist_list_name: str = ""
    item_count: int = 0
    generated_at: datetime | None = None
    estimated_cost_usd: Decimal
    profile_applied: bool = False
    stale: bool = False


class CellarIntelligencePlanRequest(AiGenerationRequest):
    focus: Literal["balanced", "drink", "maturation", "investment"] = "balanced"
    wine_ids: list[UUID] = Field(default_factory=list, max_length=120)


class CellarIntelligenceRecommendation(BaseModel):
    wine_id: UUID
    action: Literal["drink", "hold", "monitor", "decide", "reclassify"]
    priority: Literal["high", "medium", "low"]
    quantity: int = Field(ge=1)
    reason: str
    confidence: Literal["high", "medium", "low"] = "medium"
    data_quality_score: int = Field(default=0, ge=0, le=100)
    missing_inputs: list[str] = Field(default_factory=list)
    recommended_purpose: (
        Literal["drink", "maturation", "investment", "special_occasion", "undecided"] | None
    ) = None


class CellarIntelligencePlanResponse(BaseModel):
    model: str
    reasoning_effort: str = ""
    overview: str
    immediate_action: str
    risk_note: str
    recommendations: list[CellarIntelligenceRecommendation] = Field(default_factory=list)
    applied_recommendation_keys: list[str] = Field(default_factory=list, max_length=24)
    input_fingerprint: str = ""
    stale: bool = False
    stale_reasons: list[str] = Field(default_factory=list)
    generated_at: datetime
    estimated_cost_usd: Decimal


class CellarIntelligencePlanStateUpdate(BaseModel):
    applied_recommendation_keys: list[str] = Field(default_factory=list, max_length=24)


class CellarAssistantTurn(BaseModel):
    role: Literal["user", "assistant"]
    content: str = Field(min_length=1, max_length=4000)


class CellarAssistantQuestion(AiGenerationRequest):
    question: str = Field(min_length=2, max_length=1000)
    # The open conversation, so follow-ups such as "and the 2016?" keep their meaning.
    history: list[CellarAssistantTurn] = Field(default_factory=list, max_length=20)
    # The budget set in the Sommelier AI, used for a pairing when the question names none.
    pairing_max_price_chf: Decimal | None = Field(default=None, gt=0, le=100000)


class CellarAssistantFeedbackRequest(BaseModel):
    """A thumb on one answer; question and answer are kept only because the user rated them."""

    rating: Literal["up", "down"]
    question: str = Field(default="", max_length=2000)
    answer: str = Field(default="", max_length=6000)
    comment: str = Field(default="", max_length=500)
    model: str = Field(default="", max_length=80)
    tools_used: list[str] = Field(default_factory=list, max_length=20)


class CellarAssistantFeedbackResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    rating: str
    question: str
    answer: str
    comment: str
    model: str
    tools_used: list[str]
    created_at: datetime


class CellarAssistantWineLink(BaseModel):
    """A wine the answer names, for the app to open its page."""

    id: UUID
    name: str
    producer: str = ""
    vintage: str = ""


class CellarAssistantAnswer(BaseModel):
    answer: str
    wines: list[CellarAssistantWineLink] = Field(default_factory=list)
    # Short questions the user may want to ask next, in their language.
    follow_ups: list[str] = Field(default_factory=list)
    tools_used: list[str] = Field(default_factory=list)
    model: str
    reasoning_effort: str = ""
    estimated_cost_usd: Decimal = Decimal("0")
    # True when the economy model could not answer and the pairing model did.
    escalated: bool = False
    # A food pairing the assistant asked the Sommelier AI for, to open it in full.
    pairing_dish: str = ""
    pairing: PairingResponse | None = None
