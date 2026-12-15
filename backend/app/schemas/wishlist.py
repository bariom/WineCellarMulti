from datetime import date, datetime
from decimal import Decimal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.schemas.perceived import PerceivedTraits


class WishlistGrape(BaseModel):
    """One grape of the blend, in the same shape a cellar wine stores."""

    name: str = Field(min_length=1, max_length=120)
    percentage_from: float | None = Field(default=None, ge=0, le=100)
    percentage_to: float | None = Field(default=None, ge=0, le=100)

    @field_validator("name", mode="before")
    @classmethod
    def strip_name(cls, value: object) -> object:
        return value.strip() if isinstance(value, str) else value


def validated_grapes(value: object) -> object:
    """Validate each grape, skip blank rows and store it in the cellar's shape."""
    if not isinstance(value, list):
        return value
    return [
        WishlistGrape.model_validate(grape).model_dump(exclude_none=True)
        for grape in value
        if not (isinstance(grape, dict) and not str(grape.get("name") or "").strip())
    ]


class WishlistBase(BaseModel):
    wishlist_list_id: UUID | None = None
    name: str = Field(min_length=1, max_length=200)
    producer: str = ""
    vintage: str = ""
    format: str = ""
    type: str = ""
    region: str = ""
    appellation: str = ""
    country: str = Field(default="", max_length=120)
    wine_zone: str = Field(default="", max_length=120)
    grapes: list[dict] = Field(default_factory=list, max_length=12)
    grapes_source_url: str = Field(default="", max_length=500)
    grapes_source_title: str = Field(default="", max_length=200)
    ai_notes: str = Field(default="", max_length=4000)
    target_price: Decimal = Field(default=Decimal("0"), ge=0)
    offer_price: Decimal | None = Field(default=None, ge=0)
    investment_amount: Decimal | None = Field(default=None, ge=0)
    ai_market_price: Decimal | None = Field(default=None, ge=0)
    ai_market_price_currency: str = ""
    currency: str = "CHF"
    merchant: str = ""
    priority: str = "Medium"
    purpose: str = "Drink"
    status: str = "Evaluate"
    status_source: str = "manual"
    is_shared: str = "0"
    notes: str = ""
    ai_context_note: str = ""
    ai_strategy: str = ""
    ai_purpose_advice: str = ""

    _grapes = field_validator("grapes", mode="before")(validated_grapes)


class WishlistCreate(WishlistBase):
    pass


class WishlistUpdate(BaseModel):
    wishlist_list_id: UUID | None = None
    name: str | None = Field(default=None, min_length=1, max_length=200)
    producer: str | None = None
    vintage: str | None = None
    format: str | None = None
    type: str | None = None
    region: str | None = None
    appellation: str | None = None
    country: str | None = Field(default=None, max_length=120)
    wine_zone: str | None = Field(default=None, max_length=120)
    grapes: list[dict] | None = Field(default=None, max_length=12)
    grapes_source_url: str | None = Field(default=None, max_length=500)
    grapes_source_title: str | None = Field(default=None, max_length=200)
    ai_notes: str | None = Field(default=None, max_length=4000)
    target_price: Decimal | None = Field(default=None, ge=0)
    offer_price: Decimal | None = Field(default=None, ge=0)
    investment_amount: Decimal | None = Field(default=None, ge=0)
    ai_market_price: Decimal | None = Field(default=None, ge=0)
    ai_market_price_currency: str | None = None
    currency: str | None = None
    merchant: str | None = None
    priority: str | None = None
    purpose: str | None = None
    status: str | None = None
    status_source: str | None = None
    is_shared: str | None = None
    notes: str | None = None
    ai_context_note: str | None = None
    ai_strategy: str | None = None
    ai_purpose_advice: str | None = None

    _grapes = field_validator("grapes", mode="before")(validated_grapes)


class WishlistConvert(BaseModel):
    quantity: int = Field(default=1, ge=1)


class WishlistTasteMatchPreview(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    producer: str = Field(default="", max_length=200)
    vintage: str = Field(default="", max_length=16)
    type: str = Field(default="", max_length=80)
    region: str = Field(default="", max_length=120)
    appellation: str = Field(default="", max_length=120)
    country: str = Field(default="", max_length=120)
    # A confident label read ("Will I like it?"): a wine missing from the catalog awaits review.
    propose_to_catalog: bool = False


class ExternalWineTastingCreate(BaseModel):
    memory_photo: str | None = Field(default=None, max_length=2_800_000, repr=False)
    consumed_at: date | None = None
    note: str = Field(default="", max_length=5000)
    tasting_rating: float = Field(default=0, ge=0, le=6, multiple_of=0.5)
    tasting_enjoyment: str = Field(default="", pattern="^(|positive|negative)$")
    tasting_occasion: str = Field(default="", max_length=200)
    tasting_pairing: str = Field(default="", max_length=300)
    tasting_companions: str = Field(default="", max_length=300)
    tasting_perceived: PerceivedTraits = Field(default_factory=dict)


class TastingWineMetadata(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str = Field(min_length=1, max_length=200)
    producer: str = Field(default="", max_length=200)
    vintage: str = Field(default="", max_length=16)
    format: str = Field(default="", max_length=80)
    type: str = Field(default="", pattern="^(|Red|White|Rose|Sparkling|Sweet|Fortified|Other)$")
    region: str = Field(default="", max_length=120)
    appellation: str = Field(default="", max_length=120)

    @field_validator(
        "name", "producer", "vintage", "format", "region", "appellation", mode="before"
    )
    @classmethod
    def strip_text(cls, value: object) -> object:
        return value.strip() if isinstance(value, str) else value


class ExternalWineTastingUpdate(ExternalWineTastingCreate):
    wine: TastingWineMetadata | None = None


class ExternalWineTastingResponse(BaseModel):
    memory_photo_location: dict[str, float] | None = None
    memory_photo_url: str = ""
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    wishlist_item_id: UUID | None = None
    consumed_at: date
    note: str = ""
    rating: float
    enjoyment: str
    occasion: str = ""
    pairing: str = ""
    companions: str = ""
    perceived: dict[str, int] | None = None


class StandaloneWineTastingCreate(ExternalWineTastingCreate):
    name: str = Field(min_length=1, max_length=200)
    producer: str = Field(default="", max_length=200)
    vintage: str = Field(default="", max_length=16)
    format: str = Field(default="", max_length=80)
    type: str = Field(default="", max_length=80)
    region: str = Field(default="", max_length=120)
    appellation: str = Field(default="", max_length=120)
    wishlist_item_id: UUID | None = None

    @field_validator("name", mode="before")
    @classmethod
    def strip_name(cls, value: object) -> object:
        return value.strip() if isinstance(value, str) else value


class WishlistResponse(WishlistBase):
    model_config = ConfigDict(from_attributes=True)
    ai_market_price_market_country: str = ""

    id: UUID
    household_id: UUID
    wishlist_list_id: UUID = Field(...)  # pyright: ignore[reportGeneralTypeIssues]
    tasting_count: int = 0
    ai_strategy_generated_at: datetime | None = None
    ai_purpose_generated_at: datetime | None = None


class WishlistListBase(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    description: str = Field(default="", max_length=1000)


class WishlistListCreate(WishlistListBase):
    pass


class WishlistListUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    description: str | None = Field(default=None, max_length=1000)


class WishlistListResponse(WishlistListBase):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    household_id: UUID
    item_count: int = 0
    portfolio_strategy: dict | None = None
