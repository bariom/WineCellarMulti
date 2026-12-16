from datetime import datetime
from decimal import Decimal
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, EmailStr, Field


class RedeemCodeCreate(BaseModel):
    label: str = Field(default="", max_length=160)
    duration_days: int = Field(ge=1, le=3650)
    max_redemptions: int = Field(default=1, ge=1, le=10000)
    email: EmailStr | None = None
    expires_at: datetime | None = None


class RedeemCodeResponse(BaseModel):
    id: UUID
    code: str | None = None
    code_prefix: str
    kind: str
    label: str
    duration_days: int
    max_redemptions: int
    redeemed_count: int
    email: str | None
    expires_at: datetime | None
    created_at: datetime
    revoked_at: datetime | None
    is_active: bool


class RedeemRequest(BaseModel):
    code: str = Field(min_length=6, max_length=80)


class CheckoutSessionCreate(BaseModel):
    plan: Literal["monthly", "annual", "ai_credits"] = "annual"


class CheckoutSessionResponse(BaseModel):
    checkout_url: str
    stripe_session_id: str
    plan: Literal["monthly", "annual", "ai_credits"]


class GiftCheckoutCreate(BaseModel):
    gift_months: int = Field(default=2, ge=2, le=24)


class GiftCheckoutResponse(BaseModel):
    checkout_url: str


class GiftCheckoutStatus(BaseModel):
    ready: bool
    gift: "RedeemCodeResponse | None" = None


class GiftListResponse(BaseModel):
    month_price_cents: int
    currency: str
    ai_credit_usd: Decimal
    gifts: list[RedeemCodeResponse]


class BillingPortalResponse(BaseModel):
    portal_url: str


class EntitlementResponse(BaseModel):
    id: UUID
    source: str
    valid_from: datetime
    valid_until: datetime
    created_at: datetime


class BillingStatusResponse(BaseModel):
    is_ambassador: bool = False
    ambassador_until: datetime | None = None
    ambassador_ai_credit_balance_usd: Decimal = Decimal("0")
    standard_ai_credit_balance_usd: Decimal = Decimal("0")
    has_active_entitlement: bool
    valid_until: datetime | None
    active_source: str | None
    entitlements: list[EntitlementResponse]
    available_redeem_codes: list[RedeemCodeResponse] = []
    ai_credit_balance_usd: Decimal = Decimal("0")
    ai_credit_pack_size_usd: Decimal = Decimal("0")
    can_purchase_ai_credits: bool = False


class GiftStatsEntry(BaseModel):
    id: UUID
    code_prefix: str
    months: int
    created_at: datetime
    redeemed_at: datetime | None
    buyer_email: str | None
    amount_total: int | None
    currency: str | None
    complimentary: bool = False


class GiftRevenue(BaseModel):
    currency: str
    amount_total: int


class GiftStatsResponse(BaseModel):
    issued: int
    redeemed: int
    open: int
    months_issued: int
    months_redeemed: int
    revenue: list[GiftRevenue]
    recent: list[GiftStatsEntry]
