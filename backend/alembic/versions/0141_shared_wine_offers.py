"""Offers for a wine, shared anonymously with users of the same market.

One row per price a user saw at a merchant, valid until a date. Shared offers are
read by every household of the same market; private ones only by their own. Curated
offers come from Vinaris admins, for any wine on the market, without a household.
"""

import sqlalchemy as sa

from alembic import op

revision = "0141_shared_wine_offers"
down_revision = "0140_tasting_perceived"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "shared_wine_offers",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column(
            "identity_id",
            sa.Uuid(),
            sa.ForeignKey("shared_wine_identities.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("format_key", sa.String(80), nullable=False, server_default="750ml"),
        sa.Column("price", sa.Numeric(10, 2), nullable=False),
        sa.Column("currency", sa.String(8), nullable=False),
        sa.Column("market_country", sa.String(2), nullable=False, server_default=""),
        sa.Column("merchant_name", sa.String(160), nullable=False),
        sa.Column("url", sa.String(500), nullable=False, server_default=""),
        sa.Column("valid_until", sa.Date(), nullable=False),
        sa.Column("visibility", sa.String(16), nullable=False, server_default="shared"),
        sa.Column("source", sa.String(16), nullable=False, server_default="community"),
        sa.Column("format_label", sa.String(80), nullable=False, server_default=""),
        sa.Column("wine_type", sa.String(80), nullable=False, server_default=""),
        sa.Column("region", sa.String(120), nullable=False, server_default=""),
        sa.Column("appellation", sa.String(120), nullable=False, server_default=""),
        sa.Column("country", sa.String(120), nullable=False, server_default=""),
        sa.Column(
            "household_id",
            sa.Uuid(),
            sa.ForeignKey("households.id", ondelete="CASCADE"),
            nullable=True,
        ),
        sa.Column(
            "created_by_user_id",
            sa.Uuid(),
            sa.ForeignKey("users.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("sold_out_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "sold_out_by_user_id",
            sa.Uuid(),
            sa.ForeignKey("users.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_shared_wine_offers_identity_id", "shared_wine_offers", ["identity_id"])
    op.create_index("ix_shared_wine_offers_household_id", "shared_wine_offers", ["household_id"])
    op.create_index(
        "ix_shared_wine_offers_identity_market_valid",
        "shared_wine_offers",
        ["identity_id", "market_country", "valid_until"],
    )


def downgrade() -> None:
    op.drop_index("ix_shared_wine_offers_identity_market_valid", table_name="shared_wine_offers")
    op.drop_index("ix_shared_wine_offers_household_id", table_name="shared_wine_offers")
    op.drop_index("ix_shared_wine_offers_identity_id", table_name="shared_wine_offers")
    op.drop_table("shared_wine_offers")
