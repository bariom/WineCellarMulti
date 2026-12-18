from __future__ import annotations

import uuid
from datetime import date, datetime
from decimal import Decimal

from sqlalchemy import Boolean, Date, DateTime, ForeignKey, Index, Numeric, String, Uuid, false
from sqlalchemy.orm import Mapped, mapped_column, validates

from app.core.regions import canonical_country, canonical_region
from app.db.base import Base


class SharedWineOffer(Base):
    """A price someone saw for a wine at a merchant, valid until a date.

    Shared offers belong to the common catalog: every Vinaris user of the same market
    sees them, never who reported them. Private offers stay with the reporting household.
    The reporter is kept only to let them remove it and to moderate abuse.

    source is "community" (a user, from a wishlist wine) or "curated" (a Vinaris admin,
    for any wine on the market, without a household). The wine's type, origin and format
    travel with the offer so the market list can show it and estimate taste affinity.
    """

    __tablename__ = "shared_wine_offers"
    __table_args__ = (
        Index(
            "ix_shared_wine_offers_identity_market_valid",
            "identity_id",
            "market_country",
            "valid_until",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True, default=uuid.uuid4)
    identity_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("shared_wine_identities.id", ondelete="CASCADE"), index=True
    )
    format_key: Mapped[str] = mapped_column(String(80), default="750ml")
    price: Mapped[Decimal] = mapped_column(Numeric(10, 2))
    currency: Mapped[str] = mapped_column(String(8))
    market_country: Mapped[str] = mapped_column(String(2), default="")
    # Whether the price includes VAT; None when nobody stated it.
    vat_included: Mapped[bool | None] = mapped_column(Boolean, nullable=True, default=None)
    # A special offer brokered by Vinaris: viewers contact Vinaris, never see the merchant.
    special: Mapped[bool] = mapped_column(Boolean, default=False, server_default=false())
    merchant_name: Mapped[str] = mapped_column(String(160))
    url: Mapped[str] = mapped_column(String(500), default="")
    valid_until: Mapped[date] = mapped_column(Date)
    visibility: Mapped[str] = mapped_column(String(16), default="shared")
    source: Mapped[str] = mapped_column(String(16), default="community")
    format_label: Mapped[str] = mapped_column(String(80), default="")
    wine_type: Mapped[str] = mapped_column(String(80), default="")
    region: Mapped[str] = mapped_column(String(120), default="")
    appellation: Mapped[str] = mapped_column(String(120), default="")
    country: Mapped[str] = mapped_column(String(120), default="")

    @validates("region")
    def _canonical_region(self, _key: str, value: str | None) -> str:
        return canonical_region(value)

    @validates("country")
    def _canonical_country(self, _key: str, value: str | None) -> str:
        return canonical_country(value)

    household_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("households.id", ondelete="CASCADE"),
        nullable=True,
        index=True,
    )
    created_by_user_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    sold_out_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    sold_out_by_user_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=datetime.utcnow)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=datetime.utcnow, onupdate=datetime.utcnow
    )
