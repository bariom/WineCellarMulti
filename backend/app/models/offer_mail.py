from __future__ import annotations

import uuid
from datetime import datetime

from sqlalchemy import JSON, Boolean, DateTime, ForeignKey, Integer, String, Uuid
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class OfferMailSender(Base):
    """A merchant whose newsletters Vinaris may read for offers.

    sender is a full address ("news@merchant.ch") or a domain ("@merchant.ch", which
    also covers its subdomains). Mail from anyone else is never sent to the AI.
    """

    __tablename__ = "offer_mail_senders"

    id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True, default=uuid.uuid4)
    sender: Mapped[str] = mapped_column(String(254), unique=True)
    merchant_name: Mapped[str] = mapped_column(String(160))
    market_country: Mapped[str] = mapped_column(String(2), default="CH")
    created_by_user_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class OfferMailMessage(Base):
    """A message read from the offers folder of the Vinaris mailbox, and what came of it.

    Only the sender, subject and the AI drafts are kept, never the message text.
    status: processing, ignored (sender not allowed), review (drafts to check), empty
    (no wine found), failed, published, dismissed.
    """

    __tablename__ = "offer_mail_messages"

    id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True, default=uuid.uuid4)
    internet_message_id: Mapped[str] = mapped_column(String(500), unique=True)
    sender: Mapped[str] = mapped_column(String(254), default="")
    subject: Mapped[str] = mapped_column(String(300), default="")
    received_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    status: Mapped[str] = mapped_column(String(16), default="processing", index=True)
    merchant_name: Mapped[str] = mapped_column(String(160), default="")
    market_country: Mapped[str] = mapped_column(String(2), default="")
    sender_verified: Mapped[bool] = mapped_column(Boolean, default=False)
    drafts: Mapped[list] = mapped_column(JSON().with_variant(JSONB(), "postgresql"), default=list)
    warnings: Mapped[list] = mapped_column(JSON().with_variant(JSONB(), "postgresql"), default=list)
    error: Mapped[str] = mapped_column(String(300), default="")
    attempts: Mapped[int] = mapped_column(Integer, default=0)
    input_tokens: Mapped[int] = mapped_column(Integer, default=0)
    output_tokens: Mapped[int] = mapped_column(Integer, default=0)
    reviewed_by_user_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    reviewed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
