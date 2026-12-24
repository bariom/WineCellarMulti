"""Remember the catalog entries an app admin said are two different wines."""

import sqlalchemy as sa

from alembic import op

revision = "0151_catalog_distinct_pairs"
down_revision = "0150_rack_shape"
branch_labels = None
depends_on = None


def upgrade() -> None:
    entry = "wine_catalog_entries.id"
    op.create_table(
        "wine_catalog_distinct_pairs",
        sa.Column(
            "first_id", sa.Uuid(), sa.ForeignKey(entry, ondelete="CASCADE"), primary_key=True
        ),
        sa.Column(
            "second_id", sa.Uuid(), sa.ForeignKey(entry, ondelete="CASCADE"), primary_key=True
        ),
    )
    op.create_index(
        "ix_wine_catalog_distinct_pairs_second_id", "wine_catalog_distinct_pairs", ["second_id"]
    )


def downgrade() -> None:
    op.drop_table("wine_catalog_distinct_pairs")
