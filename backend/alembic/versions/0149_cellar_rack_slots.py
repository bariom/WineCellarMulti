"""Draw a location as a rack and place single bottles in its slots."""

import sqlalchemy as sa

from alembic import op

revision = "0149_cellar_rack_slots"
down_revision = "0148_canonical_places"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("cellar_locations", sa.Column("rack_rows", sa.Integer(), nullable=True))
    op.add_column("cellar_locations", sa.Column("rack_columns", sa.Integer(), nullable=True))
    op.add_column(
        "cellar_locations",
        sa.Column("rack_front_slots", sa.Integer(), nullable=False, server_default="0"),
    )
    with op.batch_alter_table("wine_storage_allocations") as batch:
        batch.add_column(sa.Column("slot_row", sa.Integer(), nullable=True))
        batch.add_column(sa.Column("slot_column", sa.Integer(), nullable=True))
        batch.add_column(
            sa.Column("slot_front", sa.Boolean(), nullable=False, server_default=sa.false())
        )
        batch.create_check_constraint(
            "ck_wsa_slot_single_bottle", "slot_row IS NULL OR quantity = 1"
        )
        batch.create_unique_constraint(
            "uq_wsa_location_slot", ["location_id", "slot_row", "slot_column", "slot_front"]
        )


def downgrade() -> None:
    with op.batch_alter_table("wine_storage_allocations") as batch:
        batch.drop_constraint("uq_wsa_location_slot", type_="unique")
        batch.drop_constraint("ck_wsa_slot_single_bottle", type_="check")
        batch.drop_column("slot_front")
        batch.drop_column("slot_column")
        batch.drop_column("slot_row")
    op.drop_column("cellar_locations", "rack_front_slots")
    op.drop_column("cellar_locations", "rack_columns")
    op.drop_column("cellar_locations", "rack_rows")
