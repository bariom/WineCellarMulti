from datetime import datetime
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field

from app.schemas.wine_offer import CuratedOfferDraftRow


class OfferMailSenderCreate(BaseModel):
    sender: str = Field(min_length=3, max_length=254)
    merchant_name: str = Field(min_length=1, max_length=160)
    market_country: str = Field(default="CH", pattern="^[A-Z]{2}$")


class OfferMailSenderResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    sender: str
    merchant_name: str
    market_country: str


class OfferMailMessageResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    sender: str
    subject: str
    received_at: datetime | None
    status: str
    merchant_name: str
    market_country: str
    sender_verified: bool
    drafts: list[CuratedOfferDraftRow]
    warnings: list[str]
    error: str
    created_at: datetime


class OfferMailInbox(BaseModel):
    configured: bool
    folder: str
    messages: list[OfferMailMessageResponse]
    senders: list[OfferMailSenderResponse]
