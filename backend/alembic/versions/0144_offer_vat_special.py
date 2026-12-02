"""Whether an offer's price includes VAT, and Vinaris special offers.

vat_included is null when the merchant or the reporter did not say; existing offers stay
unknown. A special offer is one Vinaris brokers: viewers contact Vinaris instead of seeing
the merchant and its link.
"""

import sqlalchemy as sa

from alembic import op

revision = "0144_offer_vat_special"
down_revision = "0143_user_updates_seen"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("shared_wine_offers", sa.Column("vat_included", sa.Boolean(), nullable=True))
    op.add_column(
        "shared_wine_offers",
        sa.Column("special", sa.Boolean(), nullable=False, server_default=sa.false()),
    )


def downgrade() -> None:
    op.drop_column("shared_wine_offers", "special")
    op.drop_column("shared_wine_offers", "vat_included")
