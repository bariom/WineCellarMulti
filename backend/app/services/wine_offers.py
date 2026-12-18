"""Shared wine offers and the buying-opportunity signal of the wishlist.

An offer is a price a user saw at a merchant, valid until a date. Shared offers are
part of the common catalog: every household of the same market reads them, never who
reported them. Private offers are read only by the household that saved them.

The opportunity signal is deterministic (no AI, no credits): it weighs the best
current price against the wishlist's maximum price and market estimate, the user's
taste match and what the cellar already holds, and explains itself with reasons.
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass
from datetime import UTC, date, datetime
from decimal import Decimal
from typing import Any

from sqlalchemy import and_, func, or_, select, tuple_
from sqlalchemy.orm import Session

from app.api.deps import CurrentContext
from app.core.regions import region_key
from app.models import SharedWineIdentity, SharedWineOffer, Wine, WishlistItem
from app.models.wine_catalog import WinePhotoLibraryEntry
from app.services.shared_wine_data import identity_key, identity_parts, normalize_format
from app.services.taste_profiles import calculate_wishlist_taste_match
from app.services.wine_photo_library import library_photo_path, normalize_photo_identity

MAX_VALIDITY_DAYS = 180
OFFERS_PER_WINE = 20


def wishlist_identity(db: Session, item: Any, *, create: bool) -> SharedWineIdentity | None:
    """The catalog identity (name, producer, vintage, normalized) of any wine-like object."""
    parts = identity_parts(item)
    if parts is None:
        return None
    key = identity_key(parts)
    identity = db.scalar(select(SharedWineIdentity).where(SharedWineIdentity.identity_key == key))
    if identity is None and create:
        now = datetime.now(UTC)
        identity = SharedWineIdentity(
            identity_key=key,
            normalized_name=parts[0],
            normalized_producer=parts[1],
            normalized_vintage=parts[2],
            name=item.name.strip(),
            producer=item.producer.strip(),
            vintage=item.vintage.strip(),
            created_at=now,
            updated_at=now,
        )
        db.add(identity)
        db.flush()
    return identity


def market_filter(context: CurrentContext):
    """Shared offers of the viewer's market (community and curated)."""
    market = (context.user.market_country or "").strip().upper()
    return and_(SharedWineOffer.visibility == "shared", SharedWineOffer.market_country == market)


def visibility_filter(context: CurrentContext):
    """Shared offers of the viewer's market, plus the household's own private ones."""
    # Without a market chosen, only offers without a market are comparable.
    return or_(market_filter(context), SharedWineOffer.household_id == context.household.id)


def active_offers(
    db: Session,
    context: CurrentContext,
    identity_ids: list[uuid.UUID],
    *,
    today: date | None = None,
) -> list[SharedWineOffer]:
    if not identity_ids:
        return []
    today = today or date.today()
    return list(
        db.scalars(
            select(SharedWineOffer)
            .where(
                SharedWineOffer.identity_id.in_(identity_ids),
                SharedWineOffer.valid_until >= today,
                SharedWineOffer.sold_out_at.is_(None),
                visibility_filter(context),
            )
            .order_by(SharedWineOffer.price.asc(), SharedWineOffer.created_at.desc())
        )
    )


def offers_for_item(
    db: Session, context: CurrentContext, item: WishlistItem
) -> list[SharedWineOffer]:
    identity = wishlist_identity(db, item, create=False)
    if identity is None:
        return []
    fmt = normalize_format(item.format)
    offers = [o for o in active_offers(db, context, [identity.id]) if o.format_key == fmt]
    return offers[:OFFERS_PER_WINE]


# What viewers see in place of the merchant of a special offer.
SPECIAL_MERCHANT = "Vinaris"


def offer_payload(
    offer: SharedWineOffer, context: CurrentContext, *, reveal_merchant: bool = False
) -> dict:
    """What any viewer may read: never the reporting household or user, and never the
    merchant of a special offer (only app admins moderating offers see it)."""
    hidden = offer.special and not reveal_merchant
    return {
        "id": offer.id,
        "price": offer.price,
        "currency": offer.currency,
        "market_country": offer.market_country,
        "vat_included": offer.vat_included,
        "merchant_name": SPECIAL_MERCHANT if hidden else offer.merchant_name,
        "url": "" if hidden else offer.url,
        "valid_until": offer.valid_until,
        "shared": offer.visibility == "shared",
        "mine": offer.household_id is not None and offer.household_id == context.household.id,
        "curated": offer.source == "curated",
        "special": bool(offer.special),
        "reported_at": offer.created_at,
    }


@dataclass
class Reason:
    code: str
    pct: int | None = None
    value: str | None = None

    def as_dict(self) -> dict:
        return {"code": self.code, "pct": self.pct, "value": self.value}


def _pct(part: Decimal, whole: Decimal) -> int:
    return round(float(abs(whole - part) / whole) * 100)


def price_signal(
    price: Decimal, target: Decimal, market: Decimal | None
) -> tuple[float | None, list[Reason]]:
    """0..50 points from the price; None when there is nothing to compare with."""
    reasons: list[Reason] = []
    score: float | None = None
    if target > 0:
        ratio = float(price / target)
        if ratio <= 1:
            score = 30 + min(20.0, (1 - ratio) * 100)
            reasons.append(Reason("below_target", _pct(price, target)))
        else:
            score = max(0.0, 30 - (ratio - 1) * 150)
            reasons.append(Reason("above_target", _pct(price, target)))
    if market and market > 0:
        ratio = float(price / market)
        if score is None:
            score = (
                30 + min(20.0, (1 - ratio) * 100)
                if ratio <= 1
                else max(0.0, 30 - (ratio - 1) * 150)
            )
        if ratio <= 0.95:
            reasons.append(Reason("below_market", _pct(price, market)))
        elif ratio >= 1.05:
            reasons.append(Reason("above_market", _pct(price, market)))
    return score, reasons


def taste_signal(match: dict) -> tuple[float, list[Reason], bool]:
    """0..30 points from the taste match; unknown taste is neutral. Also says if it clashes."""
    score = match.get("score")
    confidence = float(match.get("confidence") or 0)
    if score is None or confidence < 0.15:
        return 15.0, [], False
    score = float(score)
    points = 30 * score
    reasons: list[Reason] = []
    if score >= 0.65:
        reasons.append(Reason("taste_match", round(score * 100)))
    clash = score < 0.4 and confidence >= 0.3
    if clash:
        reasons.append(Reason("taste_conflict", round(score * 100)))
    return points, reasons, clash


@dataclass
class CellarSnapshot:
    bottles_by_identity: dict[uuid.UUID, int]
    regions: set[str]


def cellar_snapshot(db: Session, household_id: uuid.UUID) -> CellarSnapshot:
    rows = db.execute(
        select(Wine.shared_identity_id, Wine.region, func.sum(Wine.quantity))
        .where(Wine.household_id == household_id, Wine.quantity > 0)
        .group_by(Wine.shared_identity_id, Wine.region)
    ).all()
    bottles: dict[uuid.UUID, int] = {}
    regions: set[str] = set()
    for identity_id, region, quantity in rows:
        if identity_id is not None:
            bottles[identity_id] = bottles.get(identity_id, 0) + int(quantity or 0)
        if region and region.strip():
            regions.add(region_key(region))
    return CellarSnapshot(bottles, regions)


def cellar_signal(
    item: WishlistItem, identity_id: uuid.UUID | None, cellar: CellarSnapshot
) -> tuple[float, list[Reason]]:
    """0..20 points from what the cellar already holds."""
    owned = cellar.bottles_by_identity.get(identity_id, 0) if identity_id else 0
    points = 10.0
    reasons: list[Reason] = []
    if owned >= 6:
        points = 2.0
        reasons.append(Reason("already_owned", value=str(owned)))
    elif owned > 0:
        points = 7.0
        reasons.append(Reason("already_owned", value=str(owned)))
    region = item.region.strip()
    if region and region_key(region) not in cellar.regions:
        points += 10
        reasons.append(Reason("new_region", value=region))
    return points, reasons


def best_price(
    item: WishlistItem, offers: list[SharedWineOffer]
) -> tuple[Decimal | None, SharedWineOffer | None]:
    """Cheapest current price in the wishlist's currency: shared offers or the item's own."""
    currency = item.currency.strip().upper()
    best_offer = next((o for o in offers if o.currency.upper() == currency), None)
    own = item.offer_price if item.offer_price and item.offer_price > 0 else None
    if best_offer is not None and (own is None or best_offer.price <= own):
        return best_offer.price, best_offer
    return own, None


def opportunities(db: Session, context: CurrentContext, items: list[WishlistItem]) -> list[dict]:
    """The opportunity of every wishlist wine that has a current price."""
    identities: dict[uuid.UUID, uuid.UUID | None] = {}
    for item in items:
        identity = wishlist_identity(db, item, create=False)
        identities[item.id] = identity.id if identity is not None else None
    known = [identity for identity in identities.values() if identity is not None]
    offers = active_offers(db, context, list(set(known)))
    by_identity: dict[uuid.UUID, list[SharedWineOffer]] = {}
    for offer in offers:
        by_identity.setdefault(offer.identity_id, []).append(offer)
    cellar = cellar_snapshot(db, context.household.id)
    result: list[dict] = []
    for item in items:
        identity_id = identities[item.id]
        fmt = normalize_format(item.format)
        item_offers = (
            [o for o in by_identity.get(identity_id, []) if o.format_key == fmt]
            if identity_id
            else []
        )
        price, offer = best_price(item, item_offers)
        if price is None:
            continue
        market = (
            item.ai_market_price
            if item.ai_market_price
            and (item.ai_market_price_currency or item.currency).upper() == item.currency.upper()
            else None
        )
        price_points, reasons = price_signal(price, item.target_price or Decimal("0"), market)
        taste_points, taste_reasons, clash = taste_signal(
            calculate_wishlist_taste_match(db, context.user.id, item)
        )
        cellar_points, cellar_reasons = cellar_signal(item, identity_id, cellar)
        score = None if price_points is None else round(price_points + taste_points + cellar_points)
        is_opportunity = bool(
            price_points is not None and price_points >= 30 and not clash and (score or 0) >= 60
        )
        result.append(
            {
                "wishlist_item_id": item.id,
                "price": price,
                "currency": item.currency,
                "merchant_name": (
                    (SPECIAL_MERCHANT if offer.special else offer.merchant_name)
                    if offer
                    else item.merchant
                ),
                "valid_until": offer.valid_until if offer else None,
                "offer_id": offer.id if offer else None,
                "offer_count": len(
                    [o for o in item_offers if o.currency.upper() == item.currency.upper()]
                ),
                "score": score,
                "is_opportunity": is_opportunity,
                "reasons": [r.as_dict() for r in [*reasons, *taste_reasons, *cellar_reasons]],
            }
        )
    return result


def _market_wine(offer: SharedWineOffer, identity: SharedWineIdentity) -> dict:
    return {
        "identity_id": identity.id,
        "name": identity.name,
        "producer": identity.producer,
        "vintage": identity.vintage,
        "format": offer.format_label,
        "type": offer.wine_type,
        "region": offer.region,
        "appellation": offer.appellation,
        "country": offer.country,
        "photo_thumbnail_url": "",
        "photo_detail_url": "",
    }


def add_library_photos(db: Session, wines: list[dict]) -> None:
    """Give each wine the bottle of the shared photo library for its name and producer.

    These photos are shared catalog assets, independent of any private cellar. One query
    covers the whole list; the newest photo of an identity wins.
    """
    wanted = {
        (normalize_photo_identity(wine["name"]), normalize_photo_identity(wine["producer"]))
        for wine in wines
        if wine["name"].strip() and wine["producer"].strip()
    }
    if not wanted:
        return
    photos: dict[tuple[str, str], WinePhotoLibraryEntry] = {}
    for photo in db.scalars(
        select(WinePhotoLibraryEntry)
        .where(
            tuple_(
                WinePhotoLibraryEntry.normalized_name,
                WinePhotoLibraryEntry.normalized_producer,
            ).in_(sorted(wanted))
        )
        .order_by(WinePhotoLibraryEntry.created_at.desc(), WinePhotoLibraryEntry.id.desc())
    ):
        key = (photo.normalized_name, photo.normalized_producer)
        if key not in photos and library_photo_path(photo, "thumbnail").is_file():
            photos[key] = photo
    for wine in wines:
        found = photos.get(
            (normalize_photo_identity(wine["name"]), normalize_photo_identity(wine["producer"]))
        )
        if found is None:
            continue
        base = f"/api/v1/wines/photo/library/{found.id}"
        wine["photo_thumbnail_url"] = f"{base}/thumbnail?v={found.photo_version}"
        if library_photo_path(found, "detail").is_file():
            wine["photo_detail_url"] = f"{base}/detail?v={found.photo_version}"


def market_offers(db: Session, context: CurrentContext, *, limit: int = 80) -> list[dict]:
    """Current shared offers of the viewer's market, one entry per wine and format.

    Each entry carries the best price first, the other offers, the viewer's taste affinity
    and whether the wine is already in the household's wishlist or cellar.
    """
    today = date.today()
    rows = db.execute(
        select(SharedWineOffer, SharedWineIdentity)
        .join(SharedWineIdentity, SharedWineIdentity.id == SharedWineOffer.identity_id)
        .where(
            market_filter(context),
            SharedWineOffer.valid_until >= today,
            SharedWineOffer.sold_out_at.is_(None),
        )
        .order_by(SharedWineOffer.price.asc(), SharedWineOffer.created_at.desc())
    ).all()
    groups: dict[tuple[uuid.UUID, str], dict] = {}
    for offer, identity in rows:
        key = (identity.id, offer.format_key)
        group = groups.get(key)
        if group is None:
            if len(groups) >= limit:
                continue
            group = {"wine": _market_wine(offer, identity), "offers": []}
            groups[key] = group
        wine = group["wine"]
        # Fill gaps in the wine's description from any of its offers.
        for field, value in (
            ("format", offer.format_label),
            ("type", offer.wine_type),
            ("region", offer.region),
            ("appellation", offer.appellation),
            ("country", offer.country),
        ):
            if not wine[field] and value:
                wine[field] = value
        if len(group["offers"]) < 5:
            group["offers"].append(offer_payload(offer, context))
    if not groups:
        return []
    add_library_photos(db, [group["wine"] for group in groups.values()])

    wishlist_keys = set()
    for item in db.scalars(
        select(WishlistItem).where(WishlistItem.household_id == context.household.id)
    ):
        parts = identity_parts(item)
        if parts:
            wishlist_keys.add(identity_key(parts))
    identity_keys: dict[uuid.UUID, str] = {
        row_id: key
        for row_id, key in db.execute(
            select(SharedWineIdentity.id, SharedWineIdentity.identity_key).where(
                SharedWineIdentity.id.in_({key[0] for key in groups})
            )
        ).all()
    }
    cellar = cellar_snapshot(db, context.household.id)
    result: list[dict] = []
    for (identity_id, _format), group in groups.items():
        wine = group["wine"]
        candidate = WishlistItem(
            household_id=context.household.id,
            wishlist_list_id=uuid.UUID(int=0),
            name=wine["name"],
            producer=wine["producer"],
            vintage=wine["vintage"],
            format=wine["format"],
            type=wine["type"],
            region=wine["region"],
            appellation=wine["appellation"],
        )
        match = calculate_wishlist_taste_match(db, context.user.id, candidate)
        result.append(
            {
                **group,
                "taste": {
                    "score": match.get("score"),
                    "confidence": float(match.get("confidence") or 0),
                    "matching_traits": match.get("matching_traits") or [],
                },
                "in_wishlist": identity_keys.get(identity_id) in wishlist_keys,
                "cellar_bottles": cellar.bottles_by_identity.get(identity_id, 0),
            }
        )
    return result
