"""Store wine regions and countries in Italian, one spelling each.

"Tuscany", "Toskana" and "Toscana" become "Toscana"; "Italy" and "IT" become "Italia".
Names that are not recognised stay as written, trimmed. New values get the same
treatment from the model validators (app/core/regions.py).

Downgrade is a no-op: the original spellings are not kept, and the app shows
every spelling in the reader's language anyway.
"""

import sqlalchemy as sa

from alembic import op
from app.core.regions import canonical_country, canonical_region

revision = "0148_canonical_places"
down_revision = "0147_anonymous_gift_checkout"
branch_labels = None
depends_on = None

COLUMNS = [
    ("wines", "region", canonical_region),
    ("wines", "vineyard_country", canonical_country),
    ("wishlist_items", "region", canonical_region),
    ("wishlist_items", "country", canonical_country),
    ("external_wine_tastings", "region", canonical_region),
    ("wine_catalog_entries", "region", canonical_region),
    ("wine_catalog_entries", "country", canonical_country),
    ("shared_wine_offers", "region", canonical_region),
    ("shared_wine_offers", "country", canonical_country),
]


def upgrade() -> None:
    bind = op.get_bind()
    for table_name, column_name, canonical in COLUMNS:
        table = sa.table(table_name, sa.column(column_name, sa.String(120)))
        column = table.c[column_name]
        for (value,) in bind.execute(sa.select(column).distinct()).all():
            if value is None:
                continue
            new_value = canonical(value)[:120]
            if new_value != value:
                bind.execute(table.update().where(column == value).values({column_name: new_value}))


def downgrade() -> None:
    pass
