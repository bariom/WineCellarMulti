"""App administrators find the same wine filed twice in the shared catalog and merge it.

Cellars do not point at a catalog entry: they share its name and producer. Merging
therefore rewrites those two fields wherever the removed spelling is used, in every
household, and moves what Vinaris knows about each vintage to the kept wine.
"""

from __future__ import annotations

import re
import unicodedata
import uuid
from collections import Counter
from datetime import UTC, datetime
from difflib import get_close_matches
from typing import Any, cast

from fastapi import HTTPException, status
from sqlalchemy import CursorResult, delete, func, or_, select, update
from sqlalchemy.orm import Session

from app.core.wine_names import GENERIC_WORDS, producer_core, split_vintage
from app.core.wine_types import normalize_wine_type
from app.models import (
    ExternalWineTasting,
    LabelAgingProfile,
    SensoryRefinementRun,
    SharedWineFact,
    SharedWineIdentity,
    SharedWineOffer,
    Wine,
    WineCatalogAlias,
    WineCatalogDistinctPair,
    WineCatalogEntry,
    WinePhotoLibraryEntry,
    WineRecognitionLog,
    WineSensoryProfile,
    WishlistItem,
)
from app.schemas.catalog import (
    CatalogDuplicateEntry,
    CatalogDuplicatePair,
    CatalogDuplicates,
    CatalogMergeResult,
    CatalogSummary,
)
from app.services.catalog_list_scan import SIMILAR_NAME
from app.services.catalog_sync import MERGE_ALIAS
from app.services.shared_wine_data import identity_key, normalize_identity_part
from app.services.wine_photo_library import normalize_photo_identity

# More pairs than an admin reviews in one go; the response still says how many there are.
MAX_PAIRS = 100
# Filled on the kept entry when it lacks them and the removed one knows them.
MERGED_FIELDS = (
    "region",
    "wine_zone",
    "locality",
    "appellation",
    "type",
    "format",
    "country",
    "grapes_text",
    "description",
    "enriched_at",
    "completion_attempted_at",
)
WineKey = tuple[str, str]


def catalog_summary(db: Session) -> CatalogSummary:
    counts = {
        active: count
        for active, count in db.execute(
            select(WineCatalogEntry.is_active, func.count()).group_by(WineCatalogEntry.is_active)
        )
    }
    approved, pending = counts.get(True, 0), counts.get(False, 0)
    return CatalogSummary(total=approved + pending, approved=approved, pending=pending)


def _text(value: str) -> str:
    """Letters and digits of any alphabet, without accents, case or punctuation.

    normalize_identity_part keeps a-z only: with it "Саперави Reserve" and "Мерло Reserve"
    would be one wine, and a merge renames wines for good.
    """
    plain = "".join(
        char
        for char in unicodedata.normalize("NFKD", value.casefold())
        if not unicodedata.combining(char)
    )
    return re.sub(r"[\W_]+", " ", plain).strip()


def _without(name: str, producer: str) -> str:
    """The wine name without the producer some wines repeat in it."""
    return f" {name} ".replace(f" {producer} ", " ").strip() or name


def wine_key(name: str, producer: str) -> WineKey:
    """One value for every spelling that is surely this producer's wine."""
    producer = _text(producer)
    return producer, _without(_text(name), producer)


def _loose_name(name: str, producer: str) -> str:
    """For the search only: "Château Petrus" and "Petrus" by Petrus are the estate's wine."""
    own = _without(wine_key(name, producer)[1], producer_core(_text(producer)))
    words = own.split()
    # A lone letter or number is a name ("Vino X", "36"), an estate word is not.
    return producer_core(_text(producer)) if all(word in GENERIC_WORDS for word in words) else own


def _similar(name: str, others: set[str]) -> bool:
    # "Sassi Grossi 2020" is a vintage of "Sassi Grossi": the catalog keeps one entry.
    name, others = split_vintage(name)[0], {split_vintage(other)[0] for other in others}
    # "Bin 28" and "Bin 128" are two wines however alike they are written.
    numbers = re.findall(r"\d+", name)
    same_numbers = [other for other in others if re.findall(r"\d+", other) == numbers]
    return bool(get_close_matches(name, same_numbers, n=1, cutoff=SIMILAR_NAME))


def find_duplicates(db: Session) -> CatalogDuplicates:
    """Pairs of entries that look like one wine; nothing is changed.

    Pairs, not groups: "Conterno" resembles both Giacomo and Aldo Conterno, who are two.
    Entries without a producer, of two different types, or that an admin said are two
    wines are never proposed.
    """
    from app.api.routes.catalog import catalog_response

    aliases: dict[uuid.UUID, list[str]] = {}
    for entry_id, alias in db.execute(
        select(WineCatalogAlias.catalog_entry_id, WineCatalogAlias.alias)
    ):
        aliases.setdefault(entry_id, []).append(alias)
    producers: dict[str, dict[uuid.UUID, tuple[WineCatalogEntry, set[str]]]] = {}
    for entry in db.scalars(select(WineCatalogEntry)):
        if not all(wine_key(entry.name, entry.producer)):
            continue
        names = {
            _loose_name(name, entry.producer) for name in (entry.name, *aliases.get(entry.id, []))
        }
        producers.setdefault(producer_core(_text(entry.producer)), {})[entry.id] = (entry, names)
    by_word: dict[str, set[str]] = {}
    for core in producers:
        for word in core.split():
            by_word.setdefault(word, set()).add(core)

    distinct = {
        frozenset(pair)
        for pair in db.execute(
            select(WineCatalogDistinctPair.first_id, WineCatalogDistinctPair.second_id)
        ).tuples()
    }
    found: dict[frozenset[uuid.UUID], tuple[bool, WineCatalogEntry, WineCatalogEntry]] = {}
    for core, entries in producers.items():
        # The producers written with all the words of this one, itself included.
        for other in set.intersection(*(by_word[word] for word in core.split())):
            # "Antinori Tignanello" by Marchesi Antinori is Antinori's "Tignanello".
            candidates = [
                (candidate, {_without(name, core) for name in names})
                for candidate, names in producers[other].values()
            ]
            for entry, names in entries.values():
                for candidate, candidate_names in candidates:
                    pair = frozenset((entry.id, candidate.id))
                    types = {normalize_wine_type(entry.type), normalize_wine_type(candidate.type)}
                    if len(pair) == 1 or pair in found or pair in distinct:
                        continue
                    if len(types - {""}) == 2:
                        continue
                    same = not names.isdisjoint(candidate_names)
                    if same or any(_similar(name, candidate_names) for name in names):
                        found[pair] = (same, entry, candidate)

    # Aggregate count only: no household or private field is read.
    wines: Counter[WineKey] = Counter()
    for name, producer, count in db.execute(
        select(Wine.name, Wine.producer, func.count()).group_by(Wine.name, Wine.producer)
    ):
        wines[wine_key(name, producer)] += count

    def response(entry: WineCatalogEntry) -> CatalogDuplicateEntry:
        return CatalogDuplicateEntry(
            **catalog_response(entry).model_dump(),
            wines=wines[wine_key(entry.name, entry.producer)],
        )

    def worth(entry: CatalogDuplicateEntry) -> tuple[bool, bool, int, int]:
        filled = sum(bool(value) for value in entry.model_dump().values())
        undated = not split_vintage(entry.name)[1]
        return undated, entry.is_active, entry.wines, filled

    pairs = [
        CatalogDuplicatePair(
            # The entry most worth keeping comes first.
            entries=sorted((response(left), response(right)), key=worth, reverse=True),
            same_name=same,
        )
        for same, left, right in found.values()
    ]
    pairs.sort(
        key=lambda pair: (
            not pair.same_name,
            pair.entries[0].producer.casefold(),
            pair.entries[0].name.casefold(),
        )
    )
    return CatalogDuplicates(total=len(pairs), pairs=pairs[:MAX_PAIRS])


def _distinct_pair(one: uuid.UUID, other: uuid.UUID) -> WineCatalogDistinctPair:
    first, second = sorted((one, other))
    return WineCatalogDistinctPair(first_id=first, second_id=second)


def set_distinct(db: Session, one: uuid.UUID, other: uuid.UUID, distinct: bool) -> None:
    """Stop proposing these two as duplicates, or propose them again; the caller commits."""
    ids = select(func.count()).where(WineCatalogEntry.id.in_((one, other)))
    if db.scalar(ids) != 2:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Catalog entry not found")
    pair = db.merge(_distinct_pair(one, other))
    if not distinct:
        db.flush()
        db.delete(pair)


def _move_distinct_pairs(db: Session, old: uuid.UUID, kept: uuid.UUID) -> None:
    """What was not the removed wine is not the kept one either."""
    pair = WineCatalogDistinctPair
    others = {
        first if second == old else second
        for first, second in db.execute(
            select(pair.first_id, pair.second_id).where(
                or_(pair.first_id == old, pair.second_id == old)
            )
        ).tuples()
    }
    db.execute(delete(pair).where(or_(pair.first_id == old, pair.second_id == old)))
    for other in others - {kept}:
        db.merge(_distinct_pair(kept, other))


def _rename(db: Session, model: Any, old: WineKey, name: str, producer: str) -> int:
    """Give the kept spelling to every row written with the removed one, in all cellars.

    Only names and producers are read: an app-admin maintenance operation never loads
    private household data.
    """
    values = {"name": name, "producer": producer}
    if model is WinePhotoLibraryEntry:
        values["normalized_name"] = normalize_photo_identity(name)
        values["normalized_producer"] = normalize_photo_identity(producer)
    renamed = 0
    for row in db.execute(select(model.name, model.producer).distinct()).all():
        if wine_key(row.name, row.producer) != old or tuple(row) == (name, producer):
            continue
        year = split_vintage(row.name)[1]
        if year and hasattr(model, "vintage") and not split_vintage(name)[1]:
            # The year leaves the name: a row that wrote it only there must not lose it.
            db.execute(
                update(model)
                .where(
                    model.name == row.name,
                    model.producer == row.producer,
                    func.trim(model.vintage) == "",
                )
                .values(vintage=year)
            )
        result = db.execute(
            update(model)
            .where(model.name == row.name, model.producer == row.producer)
            .values(**values)
        )
        renamed += cast("CursorResult[Any]", result).rowcount
    return renamed


def _move_identity(db: Session, old: SharedWineIdentity, name: str, producer: str) -> None:
    """Move one vintage (facts, sensory profile, offers) to the kept wine."""
    parts = (
        normalize_identity_part(name),
        normalize_identity_part(producer),
        old.normalized_vintage,
    )
    if not all(parts):
        return  # Shared data exists only for names with Latin letters or digits.
    key = identity_key(parts)
    target = db.scalar(select(SharedWineIdentity).where(SharedWineIdentity.identity_key == key))
    if target is None or target.id == old.id:
        old.identity_key = key
        old.normalized_name, old.normalized_producer = parts[0], parts[1]
        old.name, old.producer = name, producer
        db.flush()
        return

    moves: tuple[tuple[Any, str], ...] = (
        (Wine, "shared_identity_id"),
        (ExternalWineTasting, "shared_identity_id"),
        (SharedWineOffer, "identity_id"),
        (SensoryRefinementRun, "identity_id"),
    )
    for model, field in moves:
        db.execute(update(model).where(getattr(model, field) == old.id).values({field: target.id}))
    both = (old.id, target.id)
    facts = db.scalars(
        select(SharedWineFact)
        .where(SharedWineFact.identity_id.in_(both))
        .order_by((SharedWineFact.status == "available").desc(), SharedWineFact.verified_at.desc())
    ).all()
    profiles = db.scalars(
        select(WineSensoryProfile)
        .where(WineSensoryProfile.identity_id.in_(both))
        .order_by(
            (WineSensoryProfile.generation_status == "available").desc(),
            WineSensoryProfile.validated.desc(),
            (WineSensoryProfile.identity_id == target.id).desc(),
        )
    ).all()
    # One fact per scope and one profile per vintage: the best comes first and stays.
    kept: dict[Any, SharedWineFact | WineSensoryProfile] = {}
    for item in (*facts, *profiles):
        scope = (
            (item.feature, item.locale, item.format_key, item.currency, item.market_country)
            if isinstance(item, SharedWineFact)
            else "profile"
        )
        if scope in kept:
            db.delete(item)
        else:
            kept[scope] = item
    # The discarded rows must be gone before the others take their place.
    db.flush()
    for item in kept.values():
        item.identity_id = target.id
    db.flush()
    db.delete(old)
    db.flush()


def _move_label_aging(db: Session, old: WineKey, name: str, producer: str) -> None:
    """A household's own aging rule follows its wine; of two, the latest one stays.

    Rules keep only the a-z0-9 form of the name: one that lost letters is left alone.
    """
    producer_key = normalize_identity_part(producer)[:200]
    name_key = normalize_identity_part(name)[:200]
    for rule in db.scalars(
        select(LabelAgingProfile).where(LabelAgingProfile.producer_key == old[0][:200])
    ).all():
        if wine_key(rule.name_key, rule.producer_key) != old:
            continue
        other = db.scalar(
            select(LabelAgingProfile).where(
                LabelAgingProfile.household_id == rule.household_id,
                LabelAgingProfile.producer_key == producer_key,
                LabelAgingProfile.name_key == name_key,
                LabelAgingProfile.id != rule.id,
            )
        )
        if other is not None:
            older = min(rule, other, key=lambda item: item.updated_at)
            db.delete(older)
            db.flush()
            if older is rule:
                continue
        rule.producer_key, rule.name_key = producer_key, name_key
        db.flush()


def merge_entries(
    db: Session, keep_id: uuid.UUID, duplicate_id: uuid.UUID, *, user_id: uuid.UUID
) -> CatalogMergeResult:
    """Fold the duplicate into the kept entry and delete it; the caller commits."""
    from app.api.routes.catalog import (
        build_search_text,
        catalog_response,
        normalize_catalog_text,
        validate_available_sensory_profiles_for_catalog_entry,
    )

    entries = {
        entry.id: entry
        for entry in db.scalars(
            select(WineCatalogEntry)
            .where(WineCatalogEntry.id.in_((keep_id, duplicate_id)))
            .order_by(WineCatalogEntry.id)
            .with_for_update()
        )
    }
    if len(entries) != 2:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Catalog entry not found")
    keep, duplicate = entries[keep_id], entries[duplicate_id]
    old = wine_key(duplicate.name, duplicate.producer)
    if not all(old) or not all(wine_key(keep.name, keep.producer)):
        # Without a producer the name alone would drag along other estates' wines.
        raise HTTPException(status.HTTP_409_CONFLICT, "Both entries need a name and a producer")

    name, producer = keep.name.strip(), keep.producer.strip()
    renamed = {
        model: _rename(db, model, old, name, producer)
        for model in (Wine, WishlistItem, ExternalWineTasting, WinePhotoLibraryEntry)
    }
    for identity in db.scalars(
        select(SharedWineIdentity).where(
            SharedWineIdentity.normalized_producer == normalize_identity_part(duplicate.producer)
        )
    ).all():
        if wine_key(identity.name, identity.producer) == old:
            _move_identity(db, identity, name, producer)
    _move_label_aging(db, old, name, producer)

    for field in MERGED_FIELDS:
        if not getattr(keep, field):
            setattr(keep, field, getattr(duplicate, field))
    keep.sources = [
        *(keep.sources or []),
        *(source for source in duplicate.sources or [] if source not in (keep.sources or [])),
    ]
    keep.search_text = build_search_text(
        keep.name,
        keep.producer,
        keep.region,
        keep.appellation,
        keep.type,
        keep.country,
        keep.grapes_text,
        keep.wine_zone,
        keep.locality,
    )
    keep.updated_at = datetime.now(UTC)

    db.execute(
        update(WineCatalogAlias)
        .where(WineCatalogAlias.catalog_entry_id == duplicate.id)
        .values(catalog_entry_id=keep.id)
    )
    # The removed spelling keeps leading here (catalog_sync.merged_name). An alias belongs
    # to one entry only, and the entry usually had this one already.
    text = f"{duplicate.producer.strip()} {duplicate.name.strip()}"[:260]
    normalized = normalize_catalog_text(text)
    alias = db.scalar(
        select(WineCatalogAlias)
        .where(WineCatalogAlias.normalized_alias == normalized)
        .execution_options(populate_existing=True)
    )
    if alias is None:
        alias = WineCatalogAlias(
            alias=text, normalized_alias=normalized, created_at=datetime.now(UTC)
        )
        db.add(alias)
    alias.catalog_entry_id, alias.source = keep.id, MERGE_ALIAS
    db.execute(
        update(WineRecognitionLog)
        .where(WineRecognitionLog.matched_catalog_entry_id == duplicate.id)
        .values(matched_catalog_entry_id=keep.id)
    )
    _move_distinct_pairs(db, duplicate.id, keep.id)
    newly_approved = keep.is_active != duplicate.is_active
    keep.is_active = keep.is_active or duplicate.is_active
    db.delete(duplicate)
    db.flush()
    if newly_approved:
        validate_available_sensory_profiles_for_catalog_entry(db, keep, modified_by_user_id=user_id)
    return CatalogMergeResult(
        entry=catalog_response(keep),
        wines=renamed[Wine],
        wishlist=renamed[WishlistItem],
        tastings=renamed[ExternalWineTasting],
    )
