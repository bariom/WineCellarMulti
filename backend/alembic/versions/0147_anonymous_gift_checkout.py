"""Let anyone buy a Vinaris gift: a gift checkout may have no user."""

import sqlalchemy as sa

from alembic import op

revision = "0147_anonymous_gift_checkout"
down_revision = "0146_validate_ai_sensory"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.alter_column("stripe_checkout_sessions", "user_id", existing_type=sa.Uuid(), nullable=True)


def downgrade() -> None:
    op.execute("DELETE FROM stripe_checkout_sessions WHERE user_id IS NULL")
    op.alter_column("stripe_checkout_sessions", "user_id", existing_type=sa.Uuid(), nullable=False)
