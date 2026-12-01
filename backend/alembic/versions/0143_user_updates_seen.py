"""When each user last visited the offers and Wine Pulse pages.

What appeared after that visit is counted as new in the navigation badges.
"""

import sqlalchemy as sa

from alembic import op

revision = "0143_user_updates_seen"
down_revision = "0142_offer_mail"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("users", sa.Column("offers_seen_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column("users", sa.Column("news_seen_at", sa.DateTime(timezone=True), nullable=True))


def downgrade() -> None:
    op.drop_column("users", "news_seen_at")
    op.drop_column("users", "offers_seen_at")
