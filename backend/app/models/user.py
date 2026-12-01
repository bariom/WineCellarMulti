from __future__ import annotations

import uuid
from datetime import datetime
from decimal import Decimal

from sqlalchemy import JSON, Boolean, DateTime, ForeignKey, Numeric, String, Uuid
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class User(Base):
    __tablename__ = "users"

    id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True, default=uuid.uuid4)
    email: Mapped[str] = mapped_column(String(320), unique=True, index=True)
    display_name: Mapped[str] = mapped_column(String(120))
    password_hash: Mapped[str] = mapped_column(String(512))
    is_approved: Mapped[bool] = mapped_column(Boolean, default=True)
    is_app_admin: Mapped[bool] = mapped_column(Boolean, default=False)
    is_blocked: Mapped[bool] = mapped_column(Boolean, default=False)
    can_use_restaurant_mode: Mapped[bool] = mapped_column(Boolean, default=False)
    can_use_label_recognition: Mapped[bool] = mapped_column(Boolean, default=False)
    can_manage_wine_photos: Mapped[bool] = mapped_column(Boolean, default=False)
    photo_usage_disclaimer_accepted_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    privacy_policy_accepted_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    privacy_policy_version: Mapped[str] = mapped_column(String(32), default="")
    terms_accepted_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    terms_version: Mapped[str] = mapped_column(String(32), default="")
    legal_acceptance_locale: Mapped[str] = mapped_column(String(8), default="")
    approved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    email_verified_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    email_verification_token_hash: Mapped[str] = mapped_column(String(128), default="", index=True)
    email_verification_expires_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    password_reset_token_hash: Mapped[str] = mapped_column(String(128), default="", index=True)
    password_reset_expires_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    locale: Mapped[str] = mapped_column(String(8), default="it")
    market_country: Mapped[str] = mapped_column(String(2), default="")
    onboarding_completed_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    theme_preference: Mapped[str] = mapped_column(String(32), default="system")
    dashboard_focus: Mapped[str] = mapped_column(String(32), default="collector")
    personal_dashboard_widgets: Mapped[list[dict[str, str]] | None] = mapped_column(
        JSON, nullable=True
    )
    daily_wine_budget_chf: Mapped[Decimal | None] = mapped_column(Numeric(10, 2), nullable=True)
    access_override_until: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    ambassador_until: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    ambassador_credit_wallet: Mapped[str] = mapped_column(String(64), default="")
    # Guests who came in through an event QR code: the event stays as provenance
    # after they keep the account; the visitor expiry is cleared then.
    event_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("demo_events.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    event_visitor_until: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    # Last visit to the offers and Wine Pulse pages: what came after counts as new.
    offers_seen_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    news_seen_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # Vinaris news e-mails go to every account unless the user opts out.
    news_email_opt_out: Mapped[bool] = mapped_column(Boolean, default=False)


class UserMonitorDeviceToken(Base):
    __tablename__ = "user_monitor_device_tokens"

    id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    token_hash: Mapped[str] = mapped_column(String(128), unique=True, index=True)
    label: Mapped[str] = mapped_column(String(80), default="Vinaris Monitor")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=datetime.utcnow)
    last_used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
