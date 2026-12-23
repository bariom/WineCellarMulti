"""Let a rack have shelves of different lengths and missing slots."""

import sqlalchemy as sa

from alembic import op

revision = "0150_rack_shape"
down_revision = "0149_cellar_rack_slots"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("cellar_locations", sa.Column("rack_shape", sa.String(929), nullable=True))


def downgrade() -> None:
    op.drop_column("cellar_locations", "rack_shape")
