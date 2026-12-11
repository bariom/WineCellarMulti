"""Per-household typical aging of a label: years after the vintage to peak and to end."""

import sqlalchemy as sa

from alembic import op

revision = "0145_label_aging_profiles"
down_revision = "0144_offer_vat_special"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "label_aging_profiles",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column(
            "household_id",
            sa.Uuid(),
            sa.ForeignKey("households.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("producer_key", sa.String(200), nullable=False),
        sa.Column("name_key", sa.String(200), nullable=False),
        sa.Column("peak_years", sa.Integer(), nullable=False),
        sa.Column("end_years", sa.Integer(), nullable=False),
        sa.Column(
            "updated_by_user_id",
            sa.Uuid(),
            sa.ForeignKey("users.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint(
            "household_id", "producer_key", "name_key", name="uq_label_aging_label"
        ),
    )
    op.create_index(
        "ix_label_aging_profiles_household_id", "label_aging_profiles", ["household_id"]
    )


def downgrade() -> None:
    op.drop_index("ix_label_aging_profiles_household_id", table_name="label_aging_profiles")
    op.drop_table("label_aging_profiles")
