"""A household's own finding of how long a label lasts, applied to every vintage of it.

The years count from the vintage. The rule overrides automated windows (AI and shared data)
on this household's wines only; it is never published to shared data.
"""

from __future__ import annotations

from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import LabelAgingProfile, Wine
from app.services.shared_wine_data import normalize_identity_part


def label_keys(wine: Wine) -> tuple[str, str] | None:
    producer = normalize_identity_part(wine.producer)[:200]
    name = normalize_identity_part(wine.name)[:200]
    return (producer, name) if producer and name else None


def vintage_year(wine: Wine) -> int | None:
    value = str(wine.vintage or "").strip()
    return int(value) if value.isdigit() and 1800 <= int(value) <= 2200 else None


def get_label_aging(db: Session, household_id: UUID, wine: Wine) -> LabelAgingProfile | None:
    keys = label_keys(wine)
    if keys is None:
        return None
    return db.scalar(
        select(LabelAgingProfile).where(
            LabelAgingProfile.household_id == household_id,
            LabelAgingProfile.producer_key == keys[0],
            LabelAgingProfile.name_key == keys[1],
        )
    )


def apply_aging_years(wine: Wine, peak_years: int, end_years: int) -> bool:
    """Set the peak end and the window end from the vintage; keep the start where it fits."""
    year = vintage_year(wine)
    if year is None:
        return False
    peak_to = year + peak_years
    drink_to = year + end_years
    drink_from = min(wine.drink_from or year + 1, peak_to)
    peak_from = min(max(wine.drink_peak_from or drink_from, drink_from), peak_to)
    values = (drink_from, peak_from, peak_to, drink_to)
    if values == (wine.drink_from, wine.drink_peak_from, wine.drink_peak_to, wine.drink_to):
        return False
    wine.drink_from, wine.drink_peak_from, wine.drink_peak_to, wine.drink_to = values
    return True


def apply_label_aging(db: Session, wine: Wine) -> bool:
    """Call after an automated window write, so the household's own finding wins."""
    profile = get_label_aging(db, wine.household_id, wine)
    if profile is None:
        return False
    return apply_aging_years(wine, profile.peak_years, profile.end_years)


def wines_of_label(db: Session, household_id: UUID, wine: Wine) -> list[Wine]:
    keys = label_keys(wine)
    if keys is None:
        return []
    candidates = db.scalars(
        select(Wine).where(Wine.household_id == household_id, Wine.producer != "")
    )
    return [candidate for candidate in candidates if label_keys(candidate) == keys]
