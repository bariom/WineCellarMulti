"""Merchant newsletters read from the Vinaris mailbox into offer drafts.

offer_mail_senders lists the merchants whose mail may be read; offer_mail_messages
records each message read (sender, subject, AI drafts, never the text) and its review.
"""

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision = "0142_offer_mail"
down_revision = "0141_shared_wine_offers"
branch_labels = None
depends_on = None

JSON_LIST = sa.JSON().with_variant(postgresql.JSONB(), "postgresql")


def upgrade() -> None:
    op.create_table(
        "offer_mail_senders",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("sender", sa.String(254), nullable=False, unique=True),
        sa.Column("merchant_name", sa.String(160), nullable=False),
        sa.Column("market_country", sa.String(2), nullable=False, server_default="CH"),
        sa.Column(
            "created_by_user_id",
            sa.Uuid(),
            sa.ForeignKey("users.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_table(
        "offer_mail_messages",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("internet_message_id", sa.String(500), nullable=False, unique=True),
        sa.Column("sender", sa.String(254), nullable=False, server_default=""),
        sa.Column("subject", sa.String(300), nullable=False, server_default=""),
        sa.Column("received_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("status", sa.String(16), nullable=False, server_default="processing"),
        sa.Column("merchant_name", sa.String(160), nullable=False, server_default=""),
        sa.Column("market_country", sa.String(2), nullable=False, server_default=""),
        sa.Column("sender_verified", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("drafts", JSON_LIST, nullable=False, server_default="[]"),
        sa.Column("warnings", JSON_LIST, nullable=False, server_default="[]"),
        sa.Column("error", sa.String(300), nullable=False, server_default=""),
        sa.Column("attempts", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("input_tokens", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("output_tokens", sa.Integer(), nullable=False, server_default="0"),
        sa.Column(
            "reviewed_by_user_id",
            sa.Uuid(),
            sa.ForeignKey("users.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("reviewed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_offer_mail_messages_status", "offer_mail_messages", ["status"])


def downgrade() -> None:
    op.drop_index("ix_offer_mail_messages_status", table_name="offer_mail_messages")
    op.drop_table("offer_mail_messages")
    op.drop_table("offer_mail_senders")
