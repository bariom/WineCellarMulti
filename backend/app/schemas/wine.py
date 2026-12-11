from datetime import date, datetime
from decimal import Decimal
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.schemas.perceived import PerceivedTraits
from app.schemas.storage import StorageAllocationInput, StorageAllocationResponse


class WineCreate(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    producer: str = ""
    vintage: str = ""
    quantity: int = Field(default=0, ge=0)
    currency: str = "CHF"
    price: Decimal = Field(default=Decimal("0"), ge=0)
    sale_price: Decimal | None = Field(default=None, ge=0)
    glass_price: Decimal | None = Field(default=None, ge=0)
    pour_size_ml: int = Field(default=100, ge=25, le=500)
    reorder_threshold: int = Field(default=2, ge=0, le=10000)
    reorder_enabled: bool = True
    commercial_status: Literal["active", "clearing_out", "suspended", "off_list"] = "active"
    current_value: Decimal | None = Field(default=None, ge=0)
    value_not_found: bool = False
    status: str = "Ordered"
    en_primeur: bool = False
    format: str = ""
    type: str = ""
    region: str = ""
    wine_zone: str = Field(default="", max_length=120)
    vineyard_locality: str = Field(default="", max_length=240)
    appellation: str = ""
    merchant: str = ""
    initial_stock_reference: str = Field(default="", max_length=160)
    storage_allocations: list[StorageAllocationInput] = Field(default_factory=list, max_length=100)
    order_date: date | None = None
    expected_delivery: date | None = None
    owner_share_pct: Decimal = Field(default=Decimal("100"), ge=0, le=100)
    notes: str = ""
    ai_notes: str = ""
    drink_from: int | None = None
    drink_peak_from: int | None = None
    drink_peak_to: int | None = None
    drink_to: int | None = None
    drink_window_notes: str = ""
    ai_value_notes: str = ""
    ai_value_estimated_at: datetime | None = None
    rating: float = Field(default=0, ge=0, le=6, multiple_of=0.5)
    owners: list[dict] = Field(default_factory=list)
    tags: list[str] = Field(default_factory=list)
    grapes: list[dict] = Field(default_factory=list)
    grapes_source_url: str = ""
    grapes_source_title: str = ""
    grapes_verified_at: datetime | None = None
    grapes_not_applicable: bool = False
    scores: list[dict] = Field(default_factory=list)
    scores_not_applicable: bool = False

    @model_validator(mode="after")
    def validate_storage_total(self) -> "WineCreate":
        if (
            self.storage_allocations
            and sum(item.quantity for item in self.storage_allocations) != self.quantity
        ):
            raise ValueError("Storage allocation quantities must equal the wine quantity")
        return self


class WineUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=200)
    producer: str | None = None
    vintage: str | None = None
    quantity: int | None = Field(default=None, ge=0)
    currency: str | None = None
    price: Decimal | None = Field(default=None, ge=0)
    sale_price: Decimal | None = Field(default=None, ge=0)
    glass_price: Decimal | None = Field(default=None, ge=0)
    pour_size_ml: int | None = Field(default=None, ge=25, le=500)
    reorder_threshold: int | None = Field(default=None, ge=0, le=10000)
    reorder_enabled: bool | None = None
    commercial_status: Literal["active", "clearing_out", "suspended", "off_list"] | None = None
    current_value: Decimal | None = Field(default=None, ge=0)
    value_not_found: bool | None = None
    status: str | None = None
    en_primeur: bool | None = None
    format: str | None = None
    type: str | None = None
    region: str | None = None
    wine_zone: str = Field(default="", max_length=120)
    vineyard_locality: str = Field(default="", max_length=240)
    appellation: str | None = None
    merchant: str | None = None
    order_date: date | None = None
    expected_delivery: date | None = None
    owner_share_pct: Decimal | None = Field(default=None, ge=0, le=100)
    notes: str | None = None
    ai_notes: str | None = None
    drink_from: int | None = None
    drink_peak_from: int | None = None
    drink_peak_to: int | None = None
    drink_to: int | None = None
    drink_window_notes: str | None = None
    ai_value_notes: str | None = None
    ai_value_estimated_at: datetime | None = None
    rating: float | None = Field(default=None, ge=0, le=6, multiple_of=0.5)
    owners: list[dict] | None = None
    tags: list[str] | None = None
    grapes: list[dict] | None = None
    grapes_source_url: str | None = None
    grapes_source_title: str | None = None
    grapes_verified_at: datetime | None = None
    grapes_not_applicable: bool | None = None
    scores: list[dict] | None = None
    scores_not_applicable: bool | None = None


class WineTastingEntryResponse(BaseModel):
    memory_photo_location: dict[str, float] | None = None
    memory_photo_url: str = ""
    id: UUID
    consumed_at: date
    note: str
    rating: float = Field(default=0, ge=0, le=6, multiple_of=0.5)
    score_value: Decimal | None = Field(default=None, ge=0)
    score_scale: int | None = Field(default=None, ge=1, le=100)
    enjoyment: Literal["", "positive", "negative"] = ""
    occasion: str = ""
    pairing: str = ""
    companions: str = ""
    perceived: dict[str, int] = Field(default_factory=dict)
    source: str = "manual"
    source_text: str = ""
    sommelier_feedback: str = ""
    sommelier_pairing_score: int | None = Field(default=None, ge=1, le=10)
    sommelier_pairing_advice: str = ""
    sommelier_feedback_cost_usd: Decimal | None = None
    sommelier_feedback_at: datetime | None = None
    created_at: datetime


class TastingArchiveItemResponse(BaseModel):
    memory_photo_location: dict[str, float] | None = None
    memory_photo_url: str = ""
    wine_photo_thumbnail_url: str = ""
    wine_id: UUID
    wine_name: str
    wine_producer: str = ""
    wine_vintage: str = ""
    wine_format: str = ""
    wine_type: str = ""
    wine_region: str = ""
    wine_appellation: str = ""
    wine_status: str = ""
    consumed_at: date
    note: str = ""
    rating: float = Field(default=0, ge=0, le=6, multiple_of=0.5)
    score_value: Decimal | None = Field(default=None, ge=0)
    score_scale: int | None = Field(default=None, ge=1, le=100)
    enjoyment: Literal["", "positive", "negative"] = ""
    occasion: str = ""
    pairing: str = ""
    companions: str = ""
    perceived: dict[str, int] = Field(default_factory=dict)
    source: str = "manual"
    source_text: str = ""
    sommelier_feedback: str = ""
    sommelier_pairing_score: int | None = Field(default=None, ge=1, le=10)
    sommelier_pairing_advice: str = ""
    sommelier_feedback_cost_usd: Decimal | None = None
    sommelier_feedback_at: datetime | None = None
    created_at: datetime
    tasting_id: UUID
    # The viewer may change or remove the place of this memory photo.
    can_edit_location: bool = False


class MemoryPhotoLocation(BaseModel):
    latitude: float = Field(ge=-90, le=90, allow_inf_nan=False)
    longitude: float = Field(ge=-180, le=180, allow_inf_nan=False)


class MemoryPhotoLocationUpdate(BaseModel):
    """A place chosen by hand for a memory photo; null removes it."""

    location: MemoryPhotoLocation | None = None


class MemoryPhotoLocationResponse(BaseModel):
    memory_photo_location: dict[str, float] | None = None


class TastingArchiveProfileResponse(BaseModel):
    wine_type: str = "Other"
    currency: str = "CHF"
    count: int = 0
    purchase_total: float = 0
    comparable_purchase_total: float = 0
    market_value_total: float = 0
    comparable_count: int = 0


class TastingArchivePageResponse(BaseModel):
    total: int
    limit: int
    offset: int
    rated_count: int
    notes_count: int
    latest_consumed_at: date | None = None
    profile: list[TastingArchiveProfileResponse] = Field(default_factory=list)
    items: list[TastingArchiveItemResponse] = Field(default_factory=list)


class WineConsume(BaseModel):
    memory_photo: str | None = Field(default=None, max_length=2_800_000, repr=False)
    quantity: int = Field(default=1, ge=1, le=100000)
    consumed_at: date | None = None
    storage_allocation_id: UUID | None = None
    note: str = ""
    tasting_rating: float = Field(default=0, ge=0, le=6, multiple_of=0.5)
    tasting_enjoyment: Literal["", "positive", "negative"] = ""
    tasting_occasion: str = ""
    tasting_pairing: str = ""
    tasting_companions: str = ""
    tasting_perceived: PerceivedTraits = Field(default_factory=dict)


class WineTastingRatingUpdate(BaseModel):
    """Stars only, for a quick rating that leaves the rest of the tasting untouched."""

    rating: float = Field(ge=0.5, le=6, multiple_of=0.5)


class WineTastingEntryUpdate(BaseModel):
    memory_photo: str | None = Field(default=None, max_length=2_800_000, repr=False)
    consumed_at: date
    note: str = ""
    tasting_rating: float = Field(default=0, ge=0, le=6, multiple_of=0.5)
    tasting_enjoyment: Literal["", "positive", "negative"] = ""
    tasting_occasion: str = ""
    tasting_pairing: str = ""
    tasting_companions: str = ""
    tasting_perceived: PerceivedTraits = Field(default_factory=dict)


class WineValueHistoryResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    value: Decimal
    currency: str
    source: str
    recorded_at: datetime


class WineTastingSummary(BaseModel):
    """Per-wine tasting aggregate, available even in the lightweight list."""

    count: int = 0
    best_rating: float = 0
    last_consumed_at: date | None = None


class WineResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    details_loaded: bool = True
    shared_data_features: list[str] = Field(default_factory=list)
    shared_data_updated_at: datetime | None = None
    household_id: UUID
    name: str
    producer: str
    vintage: str
    quantity: int
    storage_allocations: list[StorageAllocationResponse] = Field(default_factory=list)
    strategy_purposes: list[
        Literal["drink", "maturation", "investment", "special_occasion", "undecided"]
    ] = Field(default_factory=list)
    strategy_purpose_quantities: dict[
        Literal["drink", "maturation", "investment", "special_occasion", "undecided"], int
    ] = Field(default_factory=dict)
    currency: str
    price: Decimal
    sale_price: Decimal | None = None
    glass_price: Decimal | None = None
    pour_size_ml: int = 100
    reorder_threshold: int = 2
    reorder_enabled: bool = True
    commercial_status: Literal["active", "clearing_out", "suspended", "off_list"] = "active"
    open_bottle_ml: int = 0
    current_value: Decimal | None = None
    value_not_found: bool = False
    status: str
    en_primeur: bool = False
    format: str
    type: str
    region: str
    wine_zone: str = ""
    appellation: str
    merchant: str
    order_date: date | None = None
    expected_delivery: date | None = None
    owner_share_pct: Decimal
    notes: str
    ai_notes: str
    drink_from: int | None = None
    drink_peak_from: int | None = None
    drink_peak_to: int | None = None
    drink_to: int | None = None
    drink_window_notes: str
    ai_value_notes: str
    ai_value_market_country: str = ""
    ai_value_estimated_at: datetime | None = None
    rating: float
    owners: list[dict]
    tags: list[str]
    grapes: list[dict]
    grapes_source_url: str = ""
    grapes_source_title: str = ""
    grapes_verified_at: datetime | None = None
    grapes_not_applicable: bool = False
    scores: list[dict]
    scores_not_applicable: bool = False
    vineyard_name: str = ""
    vineyard_locality: str = ""
    vineyard_country: str = ""
    vineyard_latitude: float | None = None
    vineyard_longitude: float | None = None
    vineyard_precision: Literal["", "vineyard", "estate", "locality", "appellation", "manual"] = ""
    vineyard_source_url: str = ""
    vineyard_source_title: str = ""
    vineyard_notes: str = ""
    vineyard_verified_at: datetime | None = None
    vineyard_not_found: bool = False
    photo_thumbnail_url: str = ""
    photo_detail_url: str = ""
    created_at: datetime
    tasting_history: list[WineTastingEntryResponse] = Field(default_factory=list)
    tasting_summary: WineTastingSummary = Field(default_factory=WineTastingSummary)
    value_history: list[WineValueHistoryResponse] = Field(default_factory=list)


class WineShareOfferCreate(BaseModel):
    email: str = Field(min_length=3, max_length=320)
    share_pct: Decimal = Field(gt=0, le=100)
    message: str = ""


class WineShareOfferRecipientResponse(BaseModel):
    email: str
    display_name: str
    share_pct: Decimal


class WineShareOfferResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    wine_id: UUID
    wine_name: str
    wine_vintage: str
    created_by_email: str
    recipient_email: str
    share_pct: Decimal
    message: str
    status: str
    created_at: datetime
    decided_at: datetime | None = None


class LabelAgingUpdate(BaseModel):
    peak_years: int = Field(ge=1, le=80)
    end_years: int = Field(ge=1, le=100)
    # False changes only this vintage's window and saves no rule for the label.
    save_label: bool = True

    @model_validator(mode="after")
    def peak_within_end(self) -> "LabelAgingUpdate":
        if self.peak_years > self.end_years:
            raise ValueError("peak_years cannot exceed end_years")
        return self


class LabelAgingResponse(BaseModel):
    peak_years: int
    end_years: int


class LabelAgingResult(BaseModel):
    label_aging: LabelAgingResponse | None
    wines: list[WineResponse]
