from datetime import date, datetime
from decimal import Decimal
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, Field, field_validator

from app.schemas.catalog_completion import CatalogCompletionJobStatus


class WineOfferCreate(BaseModel):
    price: Decimal = Field(gt=0, le=Decimal("1000000"))
    currency: str | None = Field(default=None, max_length=8)
    merchant_name: str = Field(min_length=1, max_length=160)
    url: str = Field(default="", max_length=500)
    valid_until: date
    shared: bool = True
    # Whether the price includes VAT; None when the offer does not say.
    vat_included: bool | None = None

    @field_validator("merchant_name")
    @classmethod
    def clean_merchant(cls, value: str) -> str:
        value = " ".join(value.split())
        if not value:
            raise ValueError("Merchant is required")
        return value

    @field_validator("url")
    @classmethod
    def clean_url(cls, value: str) -> str:
        value = value.strip()
        if value and not value.lower().startswith(("https://", "http://")):
            raise ValueError("The link must start with http:// or https://")
        return value


class WineOfferResponse(BaseModel):
    """An offer as any viewer may read it: never who reported it."""

    id: UUID
    price: Decimal
    currency: str
    market_country: str
    vat_included: bool | None = None
    merchant_name: str
    url: str
    valid_until: date
    shared: bool
    mine: bool
    curated: bool = False
    # Brokered by Vinaris: the merchant and its link are hidden, viewers contact Vinaris.
    special: bool = False
    reported_at: datetime


class OpportunityReason(BaseModel):
    code: str
    pct: int | None = None
    value: str | None = None


class WishlistOpportunity(BaseModel):
    wishlist_item_id: UUID
    price: Decimal
    currency: str
    merchant_name: str = ""
    valid_until: date | None = None
    offer_id: UUID | None = None
    offer_count: int = 0
    score: int | None = None
    is_opportunity: bool = False
    reasons: list[OpportunityReason] = Field(default_factory=list)


class WineOfferExtractRequest(BaseModel):
    text: str = Field(min_length=10, max_length=8000)
    locale: str = Field(default="it", pattern="^(it|en)$")


class WineOfferExtraction(BaseModel):
    """A pasted offer read by the AI, to review in the form: nothing is saved."""

    price: Decimal | None = None
    currency: str = ""
    merchant_name: str = ""
    url: str = ""
    valid_until: date | None = None
    vat_included: bool | None = None
    same_wine: str = "unsure"
    warnings: list[str] = Field(default_factory=list)
    estimated_cost_usd: Decimal | None = None


class MarketWine(BaseModel):
    identity_id: UUID
    name: str
    producer: str
    vintage: str
    format: str = ""
    type: str = ""
    region: str = ""
    appellation: str = ""
    country: str = ""
    # The bottle from the shared photo library, when one matches the wine and producer.
    photo_thumbnail_url: str = ""
    photo_detail_url: str = ""


class MarketTaste(BaseModel):
    score: float | None = None
    confidence: float = 0
    matching_traits: list[str] = Field(default_factory=list)


class MarketOfferGroup(BaseModel):
    """One wine on the market: its offers, cheapest first, and the viewer's affinity."""

    wine: MarketWine
    offers: list[WineOfferResponse]
    taste: MarketTaste
    in_wishlist: bool = False
    cellar_bottles: int = 0


class CuratedOfferRow(BaseModel):
    """One wine of a merchant's list, as an admin publishes it."""

    name: str = Field(min_length=1, max_length=200)
    producer: str = Field(min_length=1, max_length=200)
    vintage: str = Field(min_length=1, max_length=16)
    format: str = Field(default="", max_length=80)
    type: str = Field(default="", max_length=80)
    region: str = Field(default="", max_length=120)
    appellation: str = Field(default="", max_length=120)
    country: str = Field(default="", max_length=120)
    price: Decimal = Field(gt=0, le=Decimal("1000000"))
    currency: str = Field(min_length=3, max_length=3)
    url: str = Field(default="", max_length=500)
    valid_until: date
    vat_included: bool | None = None

    @field_validator("url")
    @classmethod
    def clean_url(cls, value: str) -> str:
        value = value.strip()
        if value and not value.lower().startswith(("https://", "http://")):
            raise ValueError("The link must start with http:// or https://")
        return value


class CuratedOfferBatch(BaseModel):
    market_country: str = Field(pattern="^[A-Z]{2}$")
    merchant_name: str = Field(min_length=1, max_length=160)
    rows: list[CuratedOfferRow] = Field(min_length=1, max_length=100)
    # Offers only Vinaris can obtain: published without the merchant, viewers contact Vinaris.
    special: bool = False
    # The newsletter these rows were read from: publishing closes its review.
    inbox_message_id: UUID | None = None


class CuratedOfferDraftRow(BaseModel):
    """A wine read from a pasted list by the AI, to review: fields may be empty."""

    name: str = ""
    producer: str = ""
    vintage: str = ""
    format: str = ""
    type: str = ""
    region: str = ""
    appellation: str = ""
    country: str = ""
    price: Decimal | None = None
    currency: str = ""
    url: str = ""
    valid_until: date | None = None
    vat_included: bool | None = None


class CuratedOfferExtraction(BaseModel):
    merchant_name: str = ""
    rows: list[CuratedOfferDraftRow] = Field(default_factory=list)
    warnings: list[str] = Field(default_factory=list)


class AdminOfferItem(WineOfferResponse):
    name: str
    producer: str
    vintage: str
    format: str = ""
    source: str
    sold_out: bool = False


class AdminOfferUpdate(BaseModel):
    """Changes an admin makes to an offer already published; omitted fields stay as they are."""

    price: Decimal | None = Field(default=None, gt=0, le=Decimal("1000000"))
    currency: str | None = Field(default=None, pattern="^[A-Z]{3}$")
    market_country: str | None = Field(default=None, pattern="^[A-Z]{2}$")
    merchant_name: str | None = Field(default=None, min_length=1, max_length=160)
    url: str | None = Field(default=None, max_length=500)
    valid_until: date | None = None
    vat_included: bool | None = None
    special: bool | None = None

    @field_validator("merchant_name")
    @classmethod
    def clean_merchant(cls, value: str | None) -> str | None:
        if value is None:
            return value
        value = " ".join(value.split())
        if not value:
            raise ValueError("Merchant is required")
        return value

    @field_validator("url")
    @classmethod
    def clean_url(cls, value: str | None) -> str | None:
        if value is None:
            return value
        value = value.strip()
        if value and not value.lower().startswith(("https://", "http://")):
            raise ValueError("The link must start with http:// or https://")
        return value


class OfferSensoryResult(BaseModel):
    name: str
    producer: str = ""
    profiled: bool


class OfferSensoryProgress(BaseModel):
    """The household's latest catalog sensory batch, with the wine being estimated now."""

    status: Literal["queued", "running", "completed", "failed"]
    issue: str = ""
    total: int = 0
    processed: int = 0
    resolved: int = 0
    skipped: int = 0
    failed: int = 0
    current: str = ""
    recent: list[OfferSensoryResult] = Field(default_factory=list)


class OfferEnrichmentStatus(BaseModel):
    """What the shared catalog knows about the wines of current offers."""

    wines: int
    in_catalog: int
    missing_grapes_or_country: int
    missing_sensory_profile: int
    completion_running: bool = False
    # Live progress of the two AI steps: the latest catalog research and sensory batch.
    completion: CatalogCompletionJobStatus | None = None
    sensory: OfferSensoryProgress | None = None
