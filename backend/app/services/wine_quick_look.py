"""A quick look at a wine seen in a shop or restaurant, without saving it anywhere."""

from __future__ import annotations

from uuid import UUID

from sqlalchemy.orm import Session

from app.core.wine_types import normalize_wine_type
from app.models import WineCatalogEntry, WishlistItem
from app.schemas.catalog import WineQuickLookRequest
from app.services.catalog_sync import matching_catalog_entries
from app.services.shared_wine_data import get_shared_fact


def quick_look_wine(household_id: UUID, payload: WineQuickLookRequest) -> WishlistItem:
    """An unsaved wine shaped like a wishlist item, as the shared-data helpers expect."""
    return WishlistItem(
        household_id=household_id,
        wishlist_list_id=UUID(int=0),
        name=payload.name.strip(),
        producer=payload.producer.strip(),
        vintage=payload.vintage.strip(),
        type=normalize_wine_type(payload.type),
        region=payload.region.strip(),
        appellation=payload.appellation.strip(),
        country=payload.country.strip(),
        format="",
        currency="",
    )


def grapes_text(grapes: object) -> str:
    parts = []
    for grape in grapes if isinstance(grapes, list) else []:
        if not isinstance(grape, dict) or not str(grape.get("name") or "").strip():
            continue
        low = str(grape.get("percentage_from") or "").strip()
        high = str(grape.get("percentage_to") or "").strip()
        share = f"{low}%" if low and low == high else f"{low}-{high}%" if low and high else ""
        parts.append(" ".join(item for item in (str(grape["name"]).strip(), share) if item))
    return ", ".join(parts)


def catalog_entry(db: Session, wine: WishlistItem) -> WineCatalogEntry | None:
    entries = matching_catalog_entries(db, wine.name, wine.producer)
    return entries[0] if len(entries) == 1 else None


def known_quick_look(db: Session, wine: WishlistItem, locale: str) -> tuple[str, str]:
    """Grapes and notes the app already holds, from the catalog or other cellars: no AI call."""
    entry = catalog_entry(db, wine)
    grapes = entry.grapes_text.strip() if entry else ""
    if not grapes:
        fact = get_shared_fact(db, wine, "grapes")
        grapes = grapes_text((fact.payload or {}).get("grapes")) if fact else ""
    notes_fact = get_shared_fact(db, wine, "notes", locale=locale)
    notes = str((notes_fact.payload or {}).get("ai_notes") or "").strip() if notes_fact else ""
    return grapes, notes or (entry.description.strip() if entry else "")
