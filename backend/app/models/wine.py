from __future__ import annotations

import uuid
from datetime import date, datetime
from decimal import Decimal

from sqlalchemy import (
    JSON,
    Boolean,
    Date,
    DateTime,
    Float,
    ForeignKey,
    Index,
    LargeBinary,
    Numeric,
    String,
    Text,
    Uuid,
    false,
)
from sqlalchemy.orm import Mapped, mapped_column, validates

from app.core.regions import canonical_country, canonical_region
from app.db.base import Base


class Wine(Base):
    __tablename__ = "wines"
    __table_args__ = (Index("ix_wines_household_name_vintage", "household_id", "name", "vintage"),)

    id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True, default=uuid.uuid4)
    household_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("households.id", ondelete="CASCADE"), index=True
    )
    created_by_user_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    shared_identity_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("shared_wine_identities.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    shared_data_features: Mapped[list[str]] = mapped_column(JSON, default=list)
    shared_data_updated_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    name: Mapped[str] = mapped_column(String(200), index=True)
    producer: Mapped[str] = mapped_column(String(200), default="")
    vintage: Mapped[str] = mapped_column(String(16), default="", index=True)
    quantity: Mapped[int] = mapped_column(default=0)
    currency: Mapped[str] = mapped_column(String(8), default="CHF")
    price: Mapped[Decimal] = mapped_column(Numeric(10, 2), default=0)
    sale_price: Mapped[Decimal | None] = mapped_column(Numeric(10, 2), nullable=True)
    glass_price: Mapped[Decimal | None] = mapped_column(Numeric(10, 2), nullable=True)
    pour_size_ml: Mapped[int] = mapped_column(default=100)
    reorder_threshold: Mapped[int] = mapped_column(default=2)
    reorder_enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    commercial_status: Mapped[str] = mapped_column(String(24), default="active")
    open_bottle_ml: Mapped[int] = mapped_column(default=0)
    open_bottle_lot_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey(
            "wine_stock_lots.id",
            ondelete="SET NULL",
            use_alter=True,
            name="fk_wines_open_bottle_lot_id",
        ),
        nullable=True,
    )
    open_bottle_cost_remaining: Mapped[Decimal] = mapped_column(Numeric(12, 4), default=0)
    open_bottle_original_cost: Mapped[Decimal] = mapped_column(Numeric(12, 4), default=0)
    current_value: Mapped[Decimal | None] = mapped_column(Numeric(10, 2), nullable=True)
    value_not_found: Mapped[bool] = mapped_column(Boolean, default=False)
    status: Mapped[str] = mapped_column(String(32), default="Ordered")
    # Bought en primeur: kept after delivery, so the wine always says how it was bought.
    en_primeur: Mapped[bool] = mapped_column(Boolean, default=False, server_default=false())
    format: Mapped[str] = mapped_column(String(80), default="")
    type: Mapped[str] = mapped_column(String(80), default="")
    region: Mapped[str] = mapped_column(String(120), default="")
    wine_zone: Mapped[str] = mapped_column(String(120), default="", server_default="")
    appellation: Mapped[str] = mapped_column(String(120), default="")
    merchant: Mapped[str] = mapped_column(String(160), default="")
    order_date: Mapped[date | None] = mapped_column(Date, nullable=True)
    expected_delivery: Mapped[date | None] = mapped_column(Date, nullable=True)
    owner_share_pct: Mapped[Decimal] = mapped_column(Numeric(5, 2), default=100)
    notes: Mapped[str] = mapped_column(Text, default="")
    ai_notes: Mapped[str] = mapped_column(Text, default="")
    drink_from: Mapped[int | None] = mapped_column(nullable=True)
    drink_peak_from: Mapped[int | None] = mapped_column(nullable=True)
    drink_peak_to: Mapped[int | None] = mapped_column(nullable=True)
    drink_to: Mapped[int | None] = mapped_column(nullable=True)
    drink_window_notes: Mapped[str] = mapped_column(Text, default="")
    ai_value_notes: Mapped[str] = mapped_column(Text, default="")
    ai_value_market_country: Mapped[str] = mapped_column(String(2), default="")
    ai_value_estimated_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    rating: Mapped[float] = mapped_column(Float, default=0)
    owners: Mapped[list[dict]] = mapped_column(JSON, default=list)
    tags: Mapped[list[str]] = mapped_column(JSON, default=list)
    grapes: Mapped[list[dict]] = mapped_column(JSON, default=list)
    grapes_source_url: Mapped[str] = mapped_column(String(500), default="")
    grapes_source_title: Mapped[str] = mapped_column(String(200), default="")
    grapes_verified_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    grapes_not_applicable: Mapped[bool] = mapped_column(Boolean, default=False)
    scores: Mapped[list[dict]] = mapped_column(JSON, default=list)
    scores_not_applicable: Mapped[bool] = mapped_column(Boolean, default=False)
    vineyard_name: Mapped[str] = mapped_column(String(240), default="")
    vineyard_locality: Mapped[str] = mapped_column(String(240), default="")
    vineyard_country: Mapped[str] = mapped_column(String(120), default="")

    @validates("region")
    def _canonical_region(self, _key: str, value: str | None) -> str:
        return canonical_region(value)

    @validates("vineyard_country")
    def _canonical_country(self, _key: str, value: str | None) -> str:
        return canonical_country(value)

    vineyard_latitude: Mapped[float | None] = mapped_column(Float, nullable=True)
    vineyard_longitude: Mapped[float | None] = mapped_column(Float, nullable=True)
    vineyard_precision: Mapped[str] = mapped_column(String(24), default="")
    vineyard_source_url: Mapped[str] = mapped_column(String(500), default="")
    vineyard_source_title: Mapped[str] = mapped_column(String(240), default="")
    vineyard_notes: Mapped[str] = mapped_column(Text, default="")
    vineyard_verified_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    vineyard_not_found: Mapped[bool] = mapped_column(Boolean, default=False)
    photo_version: Mapped[str] = mapped_column(String(32), default="")
    tasting_history: Mapped[list[dict]] = mapped_column(JSON, default=list)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=datetime.utcnow, index=True
    )


class WineValueHistory(Base):
    __tablename__ = "wine_value_history"
    __table_args__ = (Index("ix_wine_value_history_wine_recorded_at", "wine_id", "recorded_at"),)

    id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True, default=uuid.uuid4)
    wine_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("wines.id", ondelete="CASCADE"), index=True
    )
    value: Mapped[Decimal] = mapped_column(Numeric(10, 2))
    currency: Mapped[str] = mapped_column(String(8), default="CHF")
    source: Mapped[str] = mapped_column(String(32), default="manual")
    recorded_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=datetime.utcnow, index=True
    )


class WineTastingEntry(Base):
    __tablename__ = "wine_tasting_entries"
    __table_args__ = (
        Index(
            "ix_wine_tastings_household_consumed_created",
            "household_id",
            "consumed_at",
            "created_at",
        ),
        Index("ix_wine_tastings_wine_consumed", "wine_id", "consumed_at"),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True, default=uuid.uuid4)
    wine_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("wines.id", ondelete="CASCADE"), index=True
    )
    household_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("households.id", ondelete="CASCADE"), index=True
    )
    created_by_user_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True
    )
    memory_photo: Mapped[bytes | None] = mapped_column(LargeBinary, nullable=True, deferred=True)
    memory_photo_location: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    memory_photo_version: Mapped[str] = mapped_column(String(32), default="", server_default="")

    consumed_at: Mapped[date] = mapped_column(Date, index=True)
    note: Mapped[str] = mapped_column(Text, default="")
    rating: Mapped[float] = mapped_column(Float, default=0)
    score_value: Mapped[Decimal | None] = mapped_column(Numeric(6, 2), nullable=True)
    score_scale: Mapped[int | None] = mapped_column(nullable=True)
    enjoyment: Mapped[str] = mapped_column(String(16), default="")
    occasion: Mapped[str] = mapped_column(String(200), default="")
    pairing: Mapped[str] = mapped_column(String(300), default="")
    companions: Mapped[str] = mapped_column(String(300), default="")
    # How the wine felt: body, acidity, tannin, sweetness from 1 to 5, each optional.
    perceived: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    source: Mapped[str] = mapped_column(String(32), default="manual")
    source_text: Mapped[str] = mapped_column(Text, default="")
    sommelier_feedback: Mapped[str] = mapped_column(Text, default="")
    sommelier_pairing_score: Mapped[int | None] = mapped_column(nullable=True)
    sommelier_pairing_advice: Mapped[str] = mapped_column(Text, default="")
    sommelier_feedback_cost_usd: Mapped[Decimal | None] = mapped_column(
        Numeric(12, 6), nullable=True
    )
    sommelier_feedback_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    purchase_price_at_consumption: Mapped[Decimal | None] = mapped_column(
        Numeric(10, 2), nullable=True
    )
    market_value_at_consumption: Mapped[Decimal | None] = mapped_column(
        Numeric(10, 2), nullable=True
    )
    currency_at_consumption: Mapped[str] = mapped_column(String(8), default="")
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=datetime.utcnow, index=True
    )


class WineSale(Base):
    __tablename__ = "wine_sales"
    __table_args__ = (
        Index("ix_wine_sales_household_sold", "household_id", "sold_at", "created_at"),
        Index("ix_wine_sales_wine_sold", "wine_id", "sold_at"),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True, default=uuid.uuid4)
    wine_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("wines.id", ondelete="CASCADE"), index=True
    )
    household_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("households.id", ondelete="CASCADE"), index=True
    )
    created_by_user_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    sold_at: Mapped[date] = mapped_column(Date, index=True)
    quantity: Mapped[int] = mapped_column(default=1)
    sale_kind: Mapped[str] = mapped_column(String(16), default="bottle")
    pour_size_ml: Mapped[int] = mapped_column(default=0)
    bottle_yield_ml: Mapped[int] = mapped_column(default=0)
    discarded_volume_ml: Mapped[int] = mapped_column(default=0)
    stock_bottles_consumed: Mapped[int] = mapped_column(default=0)
    unit_sale_price: Mapped[Decimal] = mapped_column(Numeric(10, 2))
    unit_purchase_cost: Mapped[Decimal] = mapped_column(Numeric(10, 2))
    total_purchase_cost: Mapped[Decimal | None] = mapped_column(Numeric(12, 2), nullable=True)
    currency: Mapped[str] = mapped_column(String(8), default="CHF")
    previous_wine_status: Mapped[str] = mapped_column(String(64), default="Delivered")
    note: Mapped[str] = mapped_column(Text, default="")
    voided_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    void_reason: Mapped[str] = mapped_column(String(300), default="")
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=datetime.utcnow, index=True
    )


class WineStockLot(Base):
    __tablename__ = "wine_stock_lots"
    __table_args__ = (
        Index("ix_wine_stock_lots_household_wine", "household_id", "wine_id"),
        Index("ix_wine_stock_lots_fifo", "wine_id", "acquired_on", "created_at"),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True, default=uuid.uuid4)
    wine_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("wines.id", ondelete="CASCADE"), index=True
    )
    household_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("households.id", ondelete="CASCADE"), index=True
    )
    acquired_on: Mapped[date] = mapped_column(Date, index=True)
    quantity_received: Mapped[int] = mapped_column()
    quantity_remaining: Mapped[int] = mapped_column()
    unit_cost: Mapped[Decimal] = mapped_column(Numeric(10, 2), default=0)
    currency: Mapped[str] = mapped_column(String(8), default="CHF")
    supplier: Mapped[str] = mapped_column(String(160), default="")
    reference: Mapped[str] = mapped_column(String(160), default="")
    note: Mapped[str] = mapped_column(Text, default="")
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=datetime.utcnow, index=True
    )


class WineStrategyAllocation(Base):
    __tablename__ = "wine_strategy_allocations"
    __table_args__ = (
        Index("ix_wine_strategy_allocations_household_wine", "household_id", "wine_id"),
        Index("ix_wine_strategy_allocations_lot", "stock_lot_id"),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True, default=uuid.uuid4)
    wine_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("wines.id", ondelete="CASCADE"), index=True
    )
    household_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("households.id", ondelete="CASCADE"), index=True
    )
    stock_lot_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("wine_stock_lots.id", ondelete="CASCADE"), nullable=True
    )
    purpose: Mapped[str] = mapped_column(String(32), index=True)
    quantity: Mapped[int] = mapped_column()
    horizon_year: Mapped[int | None] = mapped_column(nullable=True)
    note: Mapped[str] = mapped_column(Text, default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=datetime.utcnow)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=datetime.utcnow, onupdate=datetime.utcnow
    )


class WineStockMovement(Base):
    __tablename__ = "wine_stock_movements"
    __table_args__ = (
        Index(
            "ix_wine_stock_movements_household_occurred",
            "household_id",
            "occurred_on",
            "created_at",
        ),
        Index("ix_wine_stock_movements_wine_occurred", "wine_id", "occurred_on"),
        Index("ix_wine_stock_movements_sale_id", "sale_id"),
        Index("ix_wine_stock_movements_lot_id", "lot_id"),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True, default=uuid.uuid4)
    wine_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("wines.id", ondelete="CASCADE"), index=True
    )
    household_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("households.id", ondelete="CASCADE"), index=True
    )
    lot_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("wine_stock_lots.id", ondelete="SET NULL"), nullable=True
    )
    sale_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("wine_sales.id", ondelete="SET NULL"), nullable=True
    )
    created_by_user_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    movement_type: Mapped[str] = mapped_column(String(32), index=True)
    quantity_delta: Mapped[int] = mapped_column()
    unit_cost: Mapped[Decimal] = mapped_column(Numeric(10, 2), default=0)
    currency: Mapped[str] = mapped_column(String(8), default="CHF")
    occurred_on: Mapped[date] = mapped_column(Date, index=True)
    supplier: Mapped[str] = mapped_column(String(160), default="")
    reference: Mapped[str] = mapped_column(String(160), default="")
    note: Mapped[str] = mapped_column(Text, default="")
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=datetime.utcnow, index=True
    )
