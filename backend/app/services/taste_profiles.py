"""Shared wine sensory data and private, deterministic user taste calculations."""
# ruff: noqa: E501

from __future__ import annotations

from collections import defaultdict
from collections.abc import Callable
from datetime import UTC, date, datetime
from math import exp, isfinite
from typing import Any
from uuid import UUID

from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.regions import region_names
from app.core.wine_types import normalize_wine_type
from app.models import (
    ExternalWineTasting,
    SensoryProfileBaseline,
    SharedWineIdentity,
    UserTasteDeclaration,
    UserTasteProfile,
    UserTasteProfileRevision,
    UserWineRating,
    Wine,
    WineSensoryProfile,
    WineTastingEntry,
    WishlistItem,
)
from app.services.grape_names import clean_grape_name
from app.services.shared_wine_data import (
    identity_key,
    identity_parts,
    normalize_identity_part,
    resolve_shared_identity,
)

SENSORY_DIMENSIONS = (
    "body",
    "acidity",
    "tannin",
    "sweetness",
    "aromatic_intensity",
    "fruit",
    "wood",
    "spice",
    "minerality",
)
TASTE_CATEGORIES = {"Red", "White", "Rose", "Sparkling", "Sweet", "Fortified"}
NEUTRAL_RATING = 3.0  # Vinaris tastings are 1..6 stars; zero means not rated.
TASTE_PROFILE_CALCULATION_VERSION = 2
# Version 4 (observed only): every rating is compared with the user's own average
# instead of the fixed three stars, and a wine below that average pushes the
# preferred level away from its own. Most people rate nearly everything above
# three stars, so V2 ends up describing what they drink rather than what they
# prefer; V4 reads "4 stars from someone who usually gives 5" as lukewarm.
# Version 3 (an "ideal level" estimate on absolute ratings) ranked no better
# than chance and was retired.
TASTE_PROFILE_SHADOW_VERSION = 4
# The personal average starts from the neutral three stars as if rated this many
# times, so a handful of tastings cannot move it far, and stays in a range that
# leaves room on both sides of the scale.
PERSONAL_NEUTRAL_PRIOR_EXPERIENCES = 3.0
PERSONAL_NEUTRAL_RANGE = (2.0, 5.0)
# Favourites (producers, regions, grapes…) are ranked by average stars, shrunk
# as if each had this many extra experiences: liked ones toward halfway between
# neutral and the user's own average, so an unproven favourite sits below one
# confirmed by many bottles; avoided ones toward the user's average.
FAVOURITE_PRIOR_EXPERIENCES = 3.0
# Stored in a profile's attributes so readers can tell this ranking from the
# earlier "sum of experiences" one, and stale profiles can be rebuilt.
# Version 2: grapes in a blend take their share of the rating.
# Version 3: entries rated below neutral are kept as "avoided_*" for the sommelier.
# Version 4: liked entries start below the user's average, not at it.
FAVOURITE_SCORING_MARKER = [["average_stars", 4]]
# Stored on the global profile as attributes["validation"], so the sommelier can
# tell how much the sensory dimensions are worth: [[status, ranking_auc, tested, negatives]].
VALIDATION_ATTRIBUTE = "validation"
# Below this leave-one-out AUC the dimensions barely tell liked wines from
# disliked ones (0.5 is chance): the sommelier is told to rely on the lists.
WEAK_DIMENSIONS_AUC = 0.65
GOOD_DIMENSIONS_AUC = 0.75
# The dimensions a user can state a preference for, each on a 1..5 scale
# (1 = as little as possible, 5 = as much as possible), mapped onto the same
# 0..1 levels as the wine profiles.
DECLARED_DIMENSIONS = ("body", "acidity", "tannin", "sweetness", "wood", "aromatic_intensity")
DECLARED_LEVELS = {1: 0.1, 2: 0.3, 3: 0.5, 4: 0.7, 5: 0.9}
# A stated level is a clear preference; stated levels alone are still an early profile.
DECLARED_PREFERENCE_CONFIDENCE = 0.8
DECLARED_PROFILE_CONFIDENCE = 0.25
# What the sommelier is told about likes and dislikes, by attribute.
SOMMELIER_FAVOURITE_KINDS = {
    "grapes": "grapes",
    "producers": "producers",
    "regions": "regions",
    "appellations": "appellations",
}


def star_equivalent(weight: float) -> float:
    """Map a preference weight (-1..1) back onto the 1..6 star scale (3 = neutral)."""
    return NEUTRAL_RATING + weight * (6 - NEUTRAL_RATING if weight >= 0 else NEUTRAL_RATING - 1)


def has_current_favourite_scoring(attributes: dict | None) -> bool:
    return isinstance(attributes, dict) and attributes.get("scoring") == FAVOURITE_SCORING_MARKER


# These are deliberately small, explainable zero-cost defaults. Appellation/grape baselines in the
# database override/augment them and are maintained by app administrators.
TYPE_BASELINES: dict[str, dict[str, float]] = {
    "Red": {
        "body": 0.68,
        "acidity": 0.55,
        "tannin": 0.62,
        "sweetness": 0.08,
        "aromatic_intensity": 0.62,
        "fruit": 0.66,
        "wood": 0.35,
        "spice": 0.38,
        "minerality": 0.30,
    },
    "White": {
        "body": 0.38,
        "acidity": 0.70,
        "tannin": 0.08,
        "sweetness": 0.12,
        "aromatic_intensity": 0.58,
        "fruit": 0.55,
        "wood": 0.18,
        "spice": 0.15,
        "minerality": 0.48,
    },
    "Sparkling": {
        "body": 0.30,
        "acidity": 0.82,
        "tannin": 0.05,
        "sweetness": 0.18,
        "aromatic_intensity": 0.62,
        "fruit": 0.48,
        "wood": 0.08,
        "spice": 0.12,
        "minerality": 0.57,
    },
    "Sweet": {
        "body": 0.52,
        "acidity": 0.56,
        "tannin": 0.12,
        "sweetness": 0.82,
        "aromatic_intensity": 0.68,
        "fruit": 0.74,
        "wood": 0.18,
        "spice": 0.20,
        "minerality": 0.24,
    },
    "Rose": {
        "body": 0.36,
        "acidity": 0.65,
        "tannin": 0.15,
        "sweetness": 0.16,
        "aromatic_intensity": 0.52,
        "fruit": 0.65,
        "wood": 0.08,
        "spice": 0.12,
        "minerality": 0.35,
    },
}
BASELINE_WEIGHTS = {"appellation": 0.50, "grape": 0.30, "wine_type": 0.12, "region": 0.08}


def validated_dimensions(raw: object) -> dict[str, float]:
    if not isinstance(raw, dict):
        return {}
    result: dict[str, float] = {}
    for dimension in SENSORY_DIMENSIONS:
        value = raw.get(dimension)
        if value is None:
            continue
        try:
            parsed = float(value)
        except (TypeError, ValueError):
            continue
        if 0.0 <= parsed <= 1.0:
            result[dimension] = round(parsed, 4)
    return result


def sensory_dimension_confidence(profile: WineSensoryProfile, dimension: str) -> float:
    """Use trait provenance when present; retain legacy confidence for old profiles."""
    provenance = profile.provenance or {}
    if not provenance:
        return float(profile.confidence)
    proof = provenance.get(dimension)
    if not isinstance(proof, dict):
        return 0.0
    try:
        value = float(proof.get("confidence", 0))
        return value if 0 <= value <= 1 else 0.0
    except (TypeError, ValueError):
        return 0.0


def reliable_sensory_dimensions(profile: WineSensoryProfile) -> dict[str, float]:
    return {
        key: value
        for key, value in validated_dimensions(profile.dimensions).items()
        if sensory_dimension_confidence(profile, key) > 0
    }


def _grape_names(wine: Wine | ExternalWineTasting | WishlistItem) -> list[str]:
    return [
        normalize_identity_part(item.get("name"))
        for item in (getattr(wine, "grapes", []) or [])
        if isinstance(item, dict) and normalize_identity_part(item.get("name"))
    ]


def _baseline_for_value(
    db: Session, entity_type: str, entity_key: str
) -> SensoryProfileBaseline | None:
    """Find an exact baseline or the longest baseline contained in qualified metadata."""
    tokens = entity_key.split()
    candidate_keys = {
        " ".join(tokens[start:end])
        for start in range(len(tokens))
        for end in range(start + 1, len(tokens) + 1)
    }
    if not candidate_keys:
        return None
    baselines = db.scalars(
        select(SensoryProfileBaseline).where(
            SensoryProfileBaseline.entity_type == entity_type,
            SensoryProfileBaseline.entity_key.in_(candidate_keys),
            SensoryProfileBaseline.is_active.is_(True),
        )
    ).all()
    return max(baselines, key=lambda item: len(item.entity_key.split()), default=None)


def sensory_profile_for_wine(
    db: Session, wine: Wine | ExternalWineTasting, *, create_identity: bool = False
) -> WineSensoryProfile | None:
    identity = resolve_shared_identity(db, wine, create=create_identity)
    if identity is None:
        return None
    return db.scalar(
        select(WineSensoryProfile).where(WineSensoryProfile.identity_id == identity.id)
    )


def infer_sensory_profile(
    db: Session, wine: Wine | ExternalWineTasting | WishlistItem
) -> tuple[dict[str, float], str, float]:
    """Blend explicit reusable baselines; use type defaults only as a last free signal."""
    candidates: list[tuple[float, dict[str, float], float, str]] = []
    grapes = {
        normalize_identity_part(item.get("name")): item
        for item in (getattr(wine, "grapes", []) or [])
        if isinstance(item, dict) and normalize_identity_part(item.get("name"))
    }
    shares: dict[str, float] = {}
    for name, item in grapes.items():
        try:
            lower = float(item["percentage_from"])
            upper = float(item.get("percentage_to", lower))
            if not (isfinite(lower) and isfinite(upper) and 0 <= lower <= upper <= 100):
                break
            shares[name] = (lower + upper) / 200
        except (KeyError, TypeError, ValueError):
            break
    if len(shares) != len(grapes) or abs(sum(shares.values()) - 1) > 0.005:
        shares = {name: 1 / len(grapes) for name in grapes}
    # A region baseline may be keyed by any of the region's names ("tuscany", "toscana").
    region_keys = [normalize_identity_part(name) for name in region_names(wine.region)]
    region_key_found = next(
        (key for key in region_keys if key and _baseline_for_value(db, "region", key)),
        region_keys[0] if region_keys else "",
    )
    lookups = [
        ("appellation", normalize_identity_part(wine.appellation), 1.0),
        ("region", region_key_found, 1.0),
        ("wine_type", normalize_identity_part(normalize_wine_type(wine.type)), 1.0),
    ] + [("grape", name, share) for name, share in shares.items()]
    for entity_type, entity_key, share in lookups:
        if not entity_key:
            continue
        baseline = _baseline_for_value(db, entity_type, entity_key)
        dimensions = validated_dimensions(baseline.dimensions) if baseline else {}
        if dimensions and baseline is not None and baseline.confidence > 0 and share > 0:
            candidates.append(
                (
                    BASELINE_WEIGHTS.get(entity_type, 0.1) * share,
                    dimensions,
                    baseline.confidence,
                    entity_type,
                )
            )
    wine_type = normalize_wine_type(wine.type)
    if not candidates and wine_type in TYPE_BASELINES:
        return dict(TYPE_BASELINES[wine_type]), "metadata", 0.35
    if not candidates:
        return {}, "missing", 0.0
    totals: dict[str, float] = defaultdict(float)
    weights: dict[str, float] = defaultdict(float)
    confidence_weight = 0.0
    confidence_total = 0.0
    kinds: set[str] = set()
    for weight, dimensions, confidence, kind in candidates:
        kinds.add(kind)
        confidence_weight += weight * max(0.0, min(float(confidence), 1.0))
        confidence_total += weight
        for key, value in dimensions.items():
            totals[key] += value * weight
            weights[key] += weight
    result = {key: round(totals[key] / weights[key], 4) for key in totals if weights[key]}
    source = next(iter(kinds)) if len(kinds) == 1 else "hybrid"
    coverage = len(result) / len(SENSORY_DIMENSIONS)
    confidence = round(
        min(0.85, (confidence_weight / confidence_total) * (0.55 + 0.45 * coverage)), 4
    )
    return result, source, confidence


def generate_wine_sensory_profile(
    db: Session,
    wine: Wine | ExternalWineTasting,
    *,
    allow_ai: bool = False,
    ai_generate: Callable[[Any], tuple[dict[str, float], str]] | None = None,
    modified_by_user_id: UUID | None = None,
    force_refresh: bool = False,
    prefer_ai: bool = False,
) -> WineSensoryProfile | None:
    """Resolve once. AI is opt-in and only reached after every free source failed,
    unless prefer_ai asks for a wine-specific estimate over the typical baselines."""
    existing = sensory_profile_for_wine(db, wine, create_identity=True)
    if existing and existing.provenance:
        return existing  # Legacy metadata inference must not replace an evidence-led profile.
    if (
        existing
        and existing.validated
        and existing.generation_status == "available"
        and validated_dimensions(existing.dimensions)
        and not force_refresh
    ):
        return existing
    dimensions, source, confidence = infer_sensory_profile(db, wine)
    model = ""
    if (prefer_ai or not dimensions) and allow_ai and ai_generate is not None:
        generated, model = ai_generate(wine)
        if estimated := validated_dimensions(generated):
            dimensions, source, confidence = estimated, "ai", 0.65
        elif not dimensions:
            source, confidence = "missing", 0.0
    if not dimensions:
        if existing:
            existing.generation_status = "pending"
        return existing
    identity = resolve_shared_identity(db, wine, create=True)
    if identity is None:
        return None
    profile = existing or WineSensoryProfile(identity_id=identity.id)
    if existing is None:
        db.add(profile)
    profile.dimensions = dimensions
    profile.provenance = {}
    profile.source = source
    profile.confidence = confidence
    # A profile the AI created starts validated; an admin can take that back in the editor.
    if source == "ai":
        profile.validated = True
    profile.generation_status = "available"
    profile.model = model[:120]
    profile.generated_at = datetime.now(UTC)
    profile.last_modified_by_user_id = modified_by_user_id
    return profile


def mark_wine_for_sensory_enrichment(db: Session, wine: Wine | ExternalWineTasting) -> None:
    profile = sensory_profile_for_wine(db, wine, create_identity=True)
    if profile is None:
        identity = resolve_shared_identity(db, wine, create=True)
        if identity is not None:
            db.add(
                WineSensoryProfile(
                    identity_id=identity.id, generation_status="pending", source="missing"
                )
            )


def rating_weight(
    rating: float,
    neutral_rating: float = NEUTRAL_RATING,
    min_rating: float = 1,
    max_rating: float = 6,
) -> float:
    # A value that is not a number is "not rated", never the best possible verdict.
    if not isfinite(rating) or rating <= 0:
        return 0.0
    if min_rating >= neutral_rating or max_rating <= neutral_rating:
        return 0.0
    denominator = (
        max_rating - neutral_rating if rating >= neutral_rating else neutral_rating - min_rating
    )
    return max(-1.0, min(1.0, (rating - neutral_rating) / denominator))


def tasting_preference_weight(
    rating: float, enjoyment: str = "", neutral_rating: float = NEUTRAL_RATING
) -> float:
    """Combine the explicit score with the optional positive/negative tasting signal."""
    enjoyment_weight = {"positive": 0.35, "negative": -0.35}.get(enjoyment, 0.0)
    return max(-1.0, min(1.0, rating_weight(rating, neutral_rating) + enjoyment_weight))


def personal_neutral_rating(ratings: list[float]) -> float:
    """The star rating that counts as neither liked nor disliked for this user (V4)."""
    rated = [rating for rating in ratings if rating > 0]
    average = (PERSONAL_NEUTRAL_PRIOR_EXPERIENCES * NEUTRAL_RATING + sum(rated)) / (
        PERSONAL_NEUTRAL_PRIOR_EXPERIENCES + len(rated)
    )
    low, high = PERSONAL_NEUTRAL_RANGE
    return max(low, min(high, average))


# One experience with sensory data: (rating, enjoyment, weight, level, source confidence).
# The weight tempers direct star ratings (0.5) against recorded tastings (1).
Experience = tuple[float, str, float, float, float]


def experience_signal(experience: Experience, neutral_rating: float = NEUTRAL_RATING) -> float:
    rating, enjoyment, weight, _, _ = experience
    return tasting_preference_weight(rating, enjoyment, neutral_rating) * weight


def _dimension_contributions(
    experiences: list[Experience], neutral_rating: float = NEUTRAL_RATING
) -> list[tuple[float, float, float]]:
    return [
        (experience_signal(experience, neutral_rating), experience[3], experience[4])
        for experience in experiences
    ]


def _category(wine: Wine | ExternalWineTasting | WishlistItem) -> str:
    wine_type = normalize_wine_type(wine.type)
    return wine_type if wine_type in TASTE_CATEGORIES else "global"


def _attribute_values(wine: Wine | ExternalWineTasting) -> dict[str, list[str]]:
    result = {
        "preferred_countries": [getattr(wine, "vineyard_country", "")],
        "preferred_regions": [wine.region],
        "preferred_appellations": [wine.appellation],
        "preferred_producers": [wine.producer],
        "preferred_grapes": [
            clean_grape_name(item.get("name", ""))
            for item in (getattr(wine, "grapes", []) or [])
            if isinstance(item, dict)
        ],
    }
    price = getattr(wine, "price", None)
    if price is not None:
        amount = float(price)
        result["preferred_price_ranges"] = [
            "under_30" if amount < 30 else "30_60" if amount <= 60 else "over_60"
        ]
    return {
        key: [str(value).strip() for value in values if str(value).strip()]
        for key, values in result.items()
    }


def grape_shares(wine: Wine | ExternalWineTasting) -> dict[str, float]:
    """Each grape's share of the wine (summing to 1), to split a rating across a blend.

    Known percentages are used (the middle of a range); grapes without one share
    what the known ones leave, or split the wine equally when none is known.
    """
    known: dict[str, float] = {}
    unknown: list[str] = []
    for item in getattr(wine, "grapes", []) or []:
        if not isinstance(item, dict):
            continue
        name = clean_grape_name(item.get("name", ""))
        if not name or name in known or name in unknown:
            continue
        values = [
            float(value)
            for value in (item.get("percentage_from"), item.get("percentage_to"))
            if isinstance(value, int | float) and not isinstance(value, bool) and value > 0
        ]
        if values:
            known[name] = sum(values) / len(values)
        else:
            unknown.append(name)
    if not known and not unknown:
        return {}
    shares = {name: percent / 100 for name, percent in known.items()}
    remaining = max(0.0, 1 - sum(shares.values()))
    if unknown:
        # With no percentage at all the grapes split the wine equally.
        each = (remaining if known else 1.0) / len(unknown)
        shares.update({name: each for name in unknown})
    total = sum(shares.values())
    if total <= 0:
        return {name: 1 / len(shares) for name in shares}
    return {name: share / total for name, share in shares.items()}


def _active_dimension(
    contributions: list[tuple[float, float, float]],
) -> tuple[dict[str, float | int], float] | None:
    total_strength = sum(abs(signal) for signal, _, _ in contributions)
    if not total_strength:
        return None
    affinity = sum(signal * value for signal, value, _ in contributions) / total_strength
    source_confidence = (
        sum(abs(signal) * confidence for signal, _, confidence in contributions) / total_strength
    )
    confidence = (1 - exp(-total_strength / 6)) * source_confidence
    return (
        {
            "preference": round(0.5 + affinity / 2, 4),
            "confidence": round(confidence, 4),
            "samples": len(contributions),
        },
        confidence,
    )


def _candidate_dimension(
    contributions: list[tuple[float, float, float]],
) -> tuple[dict[str, float | int], float] | None:
    """V4: the level of the wines rated above the user's average, away from the others.

    An experience below the personal neutral pushes the preferred level toward
    the opposite side of the scale; in V2 it could only dilute the liked wines.
    """
    total_strength = sum(abs(signal) for signal, _, _ in contributions)
    if not total_strength:
        return None
    preference = (
        sum(
            abs(signal) * (value if signal > 0 else 1 - value) for signal, value, _ in contributions
        )
        / total_strength
    )
    source_confidence = (
        sum(abs(signal) * confidence for signal, _, confidence in contributions) / total_strength
    )
    confidence = (1 - exp(-total_strength / 6)) * source_confidence
    return (
        {
            "preference": round(preference, 4),
            "confidence": round(confidence, 4),
            "samples": len(contributions),
        },
        confidence,
    )


def ranking_auc(scores: list[float], signals: list[float]) -> float | None:
    """Probability that a liked experience scores above a disliked one (ties count half).

    Unlike the mean error, it does not reward a model for predicting high values
    when most experiences are positive: it only asks whether liked wines rank first.
    """
    positives = [score for score, signal in zip(scores, signals, strict=True) if signal > 0]
    negatives = [score for score, signal in zip(scores, signals, strict=True) if signal < 0]
    if not positives or not negatives:
        return None
    wins = sum(
        1.0 if positive > negative else 0.5 if positive == negative else 0.0
        for positive in positives
        for negative in negatives
    )
    return wins / (len(positives) * len(negatives))


# A rated experience with the wine's reliable traits, its shared identity and its date.
RatedExperience = tuple[Experience, dict[str, float], UUID, date | None]
# One wine the user rated: (stars, weight, traits, profile confidence, shared identity).
WineExperience = tuple[float, float, dict[str, float], float, UUID]

# Mean per-trait gap at which a rated wine still counts about a third as similar (e^-1).
NEIGHBOUR_BANDWIDTH = 0.15
# Similar-wine evidence that weighs as much as the starting point (the user's usual
# rating, or what they stated they look for).
NEIGHBOUR_PRIOR_WEIGHT = 1.0
# Rated wines with a profile needed before similar wines replace the taste profile.
NEIGHBOUR_MIN_WINES = 3
# Below this evidence no rated wine is really alike: the estimate is the usual rating.
NEIGHBOUR_MIN_EVIDENCE = 0.25
# The user's own verdict on a wine against what similar wines suggest for it.
OWN_RATING_SHARE = 0.75
OWN_RATING_CONFIDENCE = 0.9


def rated_experiences(db: Session, *, household_id: UUID, user_id: UUID) -> list[RatedExperience]:
    """Every rated experience of the user whose wine has a usable sensory profile.

    Read-only, scoped to the user's own signals in one household, in a stable order.
    """
    observations: list[RatedExperience] = []

    def append_observation(
        rating: float,
        enjoyment: str,
        weight: float,
        sensory_profile: WineSensoryProfile | None,
        when: date | None,
    ) -> None:
        if not isfinite(rating):
            rating = 0.0  # A corrupt value is "not rated", never a verdict.
        if (
            not tasting_preference_weight(rating, enjoyment)
            or sensory_profile is None
            or sensory_profile.generation_status != "available"
        ):
            return
        dimensions = reliable_sensory_dimensions(sensory_profile)
        if len(dimensions) < 3:
            return
        confidence = float(sensory_profile.confidence)
        observations.append(
            (
                (rating, enjoyment, weight, 0.0, confidence),
                dimensions,
                sensory_profile.identity_id,
                when,
            )
        )

    tasting_rows = db.execute(
        select(WineTastingEntry, WineSensoryProfile)
        .join(Wine, Wine.id == WineTastingEntry.wine_id)
        .outerjoin(WineSensoryProfile, WineSensoryProfile.identity_id == Wine.shared_identity_id)
        .where(
            WineTastingEntry.household_id == household_id,
            WineTastingEntry.created_by_user_id == user_id,
            Wine.household_id == household_id,
            or_(
                WineTastingEntry.rating > 0,
                WineTastingEntry.enjoyment.in_(("positive", "negative")),
            ),
        )
        .order_by(WineTastingEntry.consumed_at, WineTastingEntry.id)
    )
    for tasting, sensory_profile in tasting_rows:
        append_observation(
            float(tasting.rating), tasting.enjoyment, 1.0, sensory_profile, tasting.consumed_at
        )

    rating_rows = db.execute(
        select(UserWineRating, WineSensoryProfile)
        .join(Wine, Wine.id == UserWineRating.wine_id)
        .outerjoin(WineSensoryProfile, WineSensoryProfile.identity_id == Wine.shared_identity_id)
        .where(
            UserWineRating.user_id == user_id,
            UserWineRating.household_id == household_id,
            Wine.household_id == household_id,
            UserWineRating.rating > 0,
        )
        .order_by(UserWineRating.updated_at, UserWineRating.id)
    )
    for rating, sensory_profile in rating_rows:
        rated_on = rating.updated_at.date() if rating.updated_at else None
        append_observation(float(rating.rating), "", 0.5, sensory_profile, rated_on)

    external_rows = db.execute(
        select(ExternalWineTasting, WineSensoryProfile)
        .outerjoin(
            WineSensoryProfile,
            WineSensoryProfile.identity_id == ExternalWineTasting.shared_identity_id,
        )
        .where(
            ExternalWineTasting.household_id == household_id,
            ExternalWineTasting.created_by_user_id == user_id,
            or_(
                ExternalWineTasting.rating > 0,
                ExternalWineTasting.enjoyment.in_(("positive", "negative")),
            ),
        )
        .order_by(ExternalWineTasting.consumed_at, ExternalWineTasting.id)
    )
    for tasting, sensory_profile in external_rows:
        append_observation(
            float(tasting.rating), tasting.enjoyment, 1.0, sensory_profile, tasting.consumed_at
        )
    return observations


def experienced_rating(experience: Experience) -> float:
    """The stars an experience stands for; enjoyment nudges them, or stands in for them."""
    rating, enjoyment, _, _, _ = experience
    nudge = {"positive": 0.5, "negative": -0.5}.get(enjoyment, 0.0)
    if rating <= 0:
        return NEUTRAL_RATING + 3 * nudge
    return max(1.0, min(6.0, rating + nudge))


def wine_experiences(rated: list[RatedExperience]) -> list[WineExperience]:
    """One opinion per wine: its tastings and its star rating are not separate wines.

    The stars are their weighted average; drinking a wine again does not make it count
    more than one wine, and a star rating alone counts half.
    """
    grouped: dict[UUID, list[RatedExperience]] = defaultdict(list)
    for item in rated:
        grouped[item[2]].append(item)
    wines: list[WineExperience] = []
    for identity, items in grouped.items():
        total = sum(experience[2] for experience, _, _, _ in items)
        stars = (
            sum(experience[2] * experienced_rating(experience) for experience, _, _, _ in items)
            / total
        )
        wines.append((stars, min(1.0, total), items[0][1], items[0][0][4], identity))
    return wines


def neighbour_rating(
    wines: list[WineExperience], dimensions: dict[str, float], prior_rating: float
) -> tuple[float, float, int]:
    """The stars the user would likely give: their ratings of similar wines, the closest first.

    Returns the expected rating (1..6), how much similar-wine evidence backs it, and how
    many rated wines are really alike. A similarity-weighted average, not a probability.
    """
    evidence = 0.0
    weighted = 0.0
    alike = 0
    for stars, weight, rated, confidence, _identity in wines:
        common = [key for key in dimensions if key in rated]
        if len(common) < 3:
            continue
        gap = sum(abs(dimensions[key] - rated[key]) for key in common) / len(common)
        alike += gap <= NEIGHBOUR_BANDWIDTH
        similarity = exp(-((gap / NEIGHBOUR_BANDWIDTH) ** 2)) * weight * confidence
        evidence += similarity
        weighted += similarity * stars
    rating = (NEIGHBOUR_PRIOR_WEIGHT * prior_rating + weighted) / (
        NEIGHBOUR_PRIOR_WEIGHT + evidence
    )
    return rating, evidence, alike


def neighbour_confidence(evidence: float) -> float:
    """A 0..1 evidence heuristic (how many alike wines back the estimate), not a probability."""
    return round(1 - exp(-evidence), 4)


def _fold_preferences(
    training: list[RatedExperience],
) -> tuple[dict[str, tuple[float, float]], dict[str, tuple[float, float]], float]:
    """V2 and V4 preferences learnt from the training experiences only, and V4's neutral."""
    neutral = personal_neutral_rating([experience[0] for experience, _, _, _ in training])
    per_dimension: dict[str, list[Experience]] = defaultdict(list)
    for experience, dimensions, _, _ in training:
        for dimension, value in dimensions.items():
            per_dimension[dimension].append(experience[:3] + (value, experience[4]))
    v2: dict[str, tuple[float, float]] = {}
    v4: dict[str, tuple[float, float]] = {}
    for dimension, experiences in per_dimension.items():
        active = _active_dimension(_dimension_contributions(experiences))
        candidate = _candidate_dimension(_dimension_contributions(experiences, neutral))
        if active is not None and active[1] > 0:
            v2[dimension] = (float(active[0]["preference"]), active[1])
        if candidate is not None and candidate[1] > 0:
            v4[dimension] = (float(candidate[0]["preference"]), candidate[1])
    return v2, v4, neutral


def evaluate_taste_engines(
    rated: list[RatedExperience], *, temporal: bool = False
) -> dict[str, Any]:
    """Score V2, the V4 candidate and similar wines on wines kept out of the training.

    Every experience of a wine is held out together, for every estimator, so a second
    tasting or a star rating of the same wine cannot leak its verdict. The profile
    estimators are scored with the closeness formula production uses. With temporal, the
    earliest 70% of the wines predict the later ones instead of leave-one-wine-out.
    Pure: it reads nothing and writes nothing.
    """
    by_identity: dict[UUID, list[RatedExperience]] = defaultdict(list)
    for item in rated:
        by_identity[item[2]].append(item)
    wines = wine_experiences(rated)
    # One constant for every fold: a starting point recomputed without the held-out
    # wine moves against its verdict, which alone ranks below chance.
    usual = personal_neutral_rating([stars for stars, _, _, _, _ in wines])
    identities = list(by_identity)
    allowed: set[UUID] | None = None
    if temporal:
        identities.sort(
            key=lambda identity: min(item[3] or date.min for item in by_identity[identity])
        )
        cut = int(len(identities) * 0.7)
        allowed, identities = set(identities[:cut]), identities[cut:]

    scores: dict[str, list[float]] = {"v2": [], "v4": [], "similar": []}
    signals: list[float] = []
    v2_errors: list[float] = []
    candidate_errors: list[float] = []
    similar_star_errors: list[float] = []
    usual_star_errors: list[float] = []
    for identity in identities:
        held_out = by_identity[identity]
        weight = sum(experience[2] for experience, _, _, _ in held_out)
        # Liked or disliked is the user's own absolute verdict (above or below three
        # stars) for every estimator, so the rankings are comparable.
        signal = (
            sum(experience[2] * experience_signal(experience) for experience, _, _, _ in held_out)
            / weight
        )
        if not signal:
            continue
        training = [
            item
            for item in rated
            if item[2] != identity and (allowed is None or item[2] in allowed)
        ]
        dimensions, source_confidence = held_out[0][1], held_out[0][0][4]
        v2_preferences, v4_preferences, neutral = _fold_preferences(training)
        v2_score = _closeness(dimensions, lambda _key, c=source_confidence: c, v2_preferences)[0]
        v4_score = _closeness(dimensions, lambda _key, c=source_confidence: c, v4_preferences)[0]
        if v2_score is None or v4_score is None:
            continue  # The same wines for every estimator.
        training_wines = [
            wine
            for wine in wines
            if wine[4] != identity and (allowed is None or wine[4] in allowed)
        ]
        expected = neighbour_rating(training_wines, dimensions, usual)[0]
        stars = (
            sum(experience[2] * experienced_rating(experience) for experience, _, _, _ in held_out)
            / weight
        )
        personal_signal = (
            sum(
                experience[2] * experience_signal(experience, neutral)
                for experience, _, _, _ in held_out
            )
            / weight
        )
        scores["v2"].append(v2_score)
        scores["v4"].append(v4_score)
        scores["similar"].append(expected)
        signals.append(signal)
        v2_errors.append(abs(v2_score - (0.5 + signal / 2)))
        candidate_errors.append(abs(v4_score - (0.5 + personal_signal / 2)))
        similar_star_errors.append(abs(expected - stars))
        usual_star_errors.append(abs(usual - stars))

    positive_count = sum(signal > 0 for signal in signals)
    negative_count = sum(signal < 0 for signal in signals)
    sufficient = len(signals) >= 8 and positive_count >= 2 and negative_count >= 2

    def mean(values: list[float]) -> float | None:
        return round(sum(values) / len(values), 4) if values else None

    def auc(name: str) -> float | None:
        ranking = ranking_auc(scores[name], signals)
        return None if ranking is None else round(ranking, 4)

    v2_auc, candidate_auc = auc("v2"), auc("v4")
    winner = "insufficient"
    if sufficient and v2_auc is not None and candidate_auc is not None:
        # The verdict follows the ranking: telling liked wines from disliked ones is
        # what recommendations need. The mean error is kept as a calibration hint.
        difference = candidate_auc - v2_auc
        winner = "candidate" if difference >= 0.03 else "v2" if difference <= -0.03 else "tie"
    return {
        "status": "ready" if sufficient else "insufficient",
        "method": "temporal" if temporal else "leave_one_wine_out",
        "tested_experiences": len(signals),
        "positive_experiences": positive_count,
        "negative_experiences": negative_count,
        "v2_mean_absolute_error": mean(v2_errors),
        "candidate_mean_absolute_error": mean(candidate_errors),
        "v2_ranking_auc": v2_auc,
        "candidate_ranking_auc": candidate_auc,
        "neighbour_ranking_auc": auc("similar"),
        "neighbour_star_error": mean(similar_star_errors),
        "usual_rating_star_error": mean(usual_star_errors),
        "winner": winner,
    }


def validate_taste_profile_algorithms(
    db: Session, *, household_id: UUID, user_id: UUID
) -> dict[str, Any]:
    """Compare the estimators on the user's own wines; without enough of them, say so."""
    result = evaluate_taste_engines(
        rated_experiences(db, household_id=household_id, user_id=user_id)
    )
    if result["status"] != "ready":
        for key in (
            "v2_mean_absolute_error",
            "candidate_mean_absolute_error",
            "v2_ranking_auc",
            "candidate_ranking_auc",
            "neighbour_ranking_auc",
            "neighbour_star_error",
            "usual_rating_star_error",
        ):
            result[key] = None
    return result


def _archive_profile(db: Session, profile: UserTasteProfile, *, reason: str = "rebuild") -> None:
    db.add(
        UserTasteProfileRevision(
            profile_id=profile.id,
            user_id=profile.user_id,
            household_id=profile.household_id,
            category=profile.category,
            dimensions=dict(profile.dimensions or {}),
            attributes=dict(profile.attributes or {}),
            confidence=profile.confidence,
            sample_count=profile.sample_count,
            calculation_version=profile.calculation_version,
            rebuilt_at=profile.rebuilt_at,
            archived_at=datetime.now(UTC),
            archive_reason=reason,
        )
    )


def rebuild_user_taste_profile(
    db: Session, *, household_id: UUID, user_id: UUID
) -> list[UserTasteProfile]:
    """Authoritative rebuild: only the user's own tasting entries are eligible."""
    rows = list(
        db.execute(
            select(WineTastingEntry, Wine, WineSensoryProfile)
            .join(Wine, Wine.id == WineTastingEntry.wine_id)
            .outerjoin(
                WineSensoryProfile, WineSensoryProfile.identity_id == Wine.shared_identity_id
            )
            .where(
                Wine.household_id == household_id,
                WineTastingEntry.household_id == household_id,
                WineTastingEntry.created_by_user_id == user_id,
                or_(
                    WineTastingEntry.rating > 0,
                    WineTastingEntry.enjoyment.in_(("positive", "negative")),
                ),
            )
            .order_by(WineTastingEntry.consumed_at, WineTastingEntry.id)
        )
    )
    accumulators: dict[str, dict[str, list[Experience]]] = defaultdict(lambda: defaultdict(list))
    # Every star rating per category: the V4 candidate's neutral point.
    category_stars: dict[str, list[float]] = defaultdict(list)
    # Star-equivalent of every experience per favourite with its weight (a grape's
    # share of a blend, otherwise 1), used for the ranking; the category totals
    # give the user's own average, the starting point of each one.
    attribute_scores: dict[str, dict[str, dict[str, list[tuple[float, float]]]]] = defaultdict(
        lambda: defaultdict(lambda: defaultdict(list))
    )
    category_scores: dict[str, list[float]] = defaultdict(list)
    # Shown beside each favourite so its score can be read: how many times it was
    # drunk and how it was rated on average (stars, 1..6).
    attribute_drinks: dict[str, dict[str, dict[str, int]]] = defaultdict(
        lambda: defaultdict(lambda: defaultdict(int))
    )
    attribute_ratings: dict[str, dict[str, dict[str, list[float]]]] = defaultdict(
        lambda: defaultdict(lambda: defaultdict(list))
    )

    def record_attribute(
        category: str,
        source: Wine | ExternalWineTasting,
        score: float,
        *,
        drink: bool,
        stars: float,
    ) -> None:
        category_scores[category].append(score)
        shares = grape_shares(source)
        for key, label_values in _attribute_values(source).items():
            for value in label_values:
                # In a blend each grape takes only its share of the rating.
                weight = shares.get(value, 1.0) if key == "preferred_grapes" else 1.0
                attribute_scores[category][key][value].append((score, weight))
                if drink:
                    attribute_drinks[category][key][value] += 1
                if stars > 0:
                    attribute_ratings[category][key][value].append(stars)

    samples: dict[str, int] = defaultdict(int)
    for tasting, wine, profile in rows:
        categories = ["global"] + ([] if _category(wine) == "global" else [_category(wine)])
        weight = tasting_preference_weight(float(tasting.rating), tasting.enjoyment)
        for category in categories:
            samples[category] += 1
            category_stars[category].append(float(tasting.rating))
            record_attribute(
                category, wine, star_equivalent(weight), drink=True, stars=float(tasting.rating)
            )
            if not profile or profile.generation_status != "available":
                continue
            profile_dimensions = reliable_sensory_dimensions(profile)
            for dimension, value in profile_dimensions.items():
                accumulators[category][dimension].append(
                    (
                        float(tasting.rating),
                        tasting.enjoyment,
                        1.0,
                        value,
                        sensory_dimension_confidence(profile, dimension),
                    )
                )
    rating_rows = db.execute(
        select(UserWineRating, Wine, WineSensoryProfile)
        .join(Wine, Wine.id == UserWineRating.wine_id)
        .outerjoin(WineSensoryProfile, WineSensoryProfile.identity_id == Wine.shared_identity_id)
        .where(
            UserWineRating.user_id == user_id,
            UserWineRating.household_id == household_id,
            Wine.household_id == household_id,
            UserWineRating.rating > 0,
        )
    )
    for star_rating, wine, profile in rating_rows:
        categories = ["global"] + ([] if _category(wine) == "global" else [_category(wine)])
        for category in categories:
            samples[category] += 1
            category_stars[category].append(float(star_rating.rating))
            # The stars themselves: the halved weight only tempers the sensory profile.
            record_attribute(
                category,
                wine,
                float(star_rating.rating),
                drink=False,
                stars=float(star_rating.rating),
            )
            if not profile or profile.generation_status != "available":
                continue
            for dimension, value in reliable_sensory_dimensions(profile).items():
                accumulators[category][dimension].append(
                    (
                        float(star_rating.rating),
                        "",
                        0.5,
                        value,
                        sensory_dimension_confidence(profile, dimension),
                    )
                )
    external_rows = db.execute(
        select(ExternalWineTasting, WineSensoryProfile)
        .outerjoin(
            WineSensoryProfile,
            WineSensoryProfile.identity_id == ExternalWineTasting.shared_identity_id,
        )
        .where(
            ExternalWineTasting.household_id == household_id,
            ExternalWineTasting.created_by_user_id == user_id,
            or_(
                ExternalWineTasting.rating > 0,
                ExternalWineTasting.enjoyment.in_(("positive", "negative")),
            ),
        )
    )
    for tasting, profile in external_rows:
        categories = ["global"] + ([] if _category(tasting) == "global" else [_category(tasting)])
        weight = tasting_preference_weight(float(tasting.rating), tasting.enjoyment)
        for category in categories:
            samples[category] += 1
            category_stars[category].append(float(tasting.rating))
            record_attribute(
                category, tasting, star_equivalent(weight), drink=True, stars=float(tasting.rating)
            )
            if not profile or profile.generation_status != "available":
                continue
            for dimension, value in reliable_sensory_dimensions(profile).items():
                accumulators[category][dimension].append(
                    (
                        float(tasting.rating),
                        tasting.enjoyment,
                        1.0,
                        value,
                        sensory_dimension_confidence(profile, dimension),
                    )
                )
    existing_profiles = {
        profile.category: profile
        for profile in db.scalars(
            select(UserTasteProfile).where(
                UserTasteProfile.user_id == user_id,
                UserTasteProfile.household_id == household_id,
            )
        )
    }
    if not samples:
        samples["global"] = 0
    validation = validate_taste_profile_algorithms(db, household_id=household_id, user_id=user_id)
    now = datetime.now(UTC)
    profiles: list[UserTasteProfile] = []
    for category in sorted(samples):
        dimensions: dict[str, dict] = {}
        confidence_values: list[float] = []
        shadow_dimensions: dict[str, dict] = {}
        shadow_confidence_values: list[float] = []
        neutral = personal_neutral_rating(category_stars[category])
        for dimension, experiences in accumulators[category].items():
            active = _active_dimension(_dimension_contributions(experiences))
            if active is None:
                continue
            active_value, confidence = active
            dimensions[dimension] = active_value
            confidence_values.append(confidence)
            shadow = _candidate_dimension(_dimension_contributions(experiences, neutral))
            if shadow is not None:
                shadow_value, shadow_confidence = shadow
                shadow_dimensions[dimension] = shadow_value
                shadow_confidence_values.append(shadow_confidence)
        experiences = category_scores[category]
        user_average = sum(experiences) / len(experiences) if experiences else NEUTRAL_RATING
        # Starting at the user's own average, one good bottle would outrank a
        # country drunk eighteen times at that average.
        liked_prior = min(user_average, (NEUTRAL_RATING + user_average) / 2)

        def favourite_score(scores: list[tuple[float, float]], prior: float) -> float:
            # A few excellent bottles can lead, but one bottle cannot outweigh many.
            return (
                FAVOURITE_PRIOR_EXPERIENCES * prior
                + sum(score * weight for score, weight in scores)
            ) / (FAVOURITE_PRIOR_EXPERIENCES + sum(weight for _, weight in scores))

        def attribute_entry(category: str, key: str, value: str, score: float) -> list[object]:
            stars = attribute_ratings[category][key][value]
            # [name, adjusted stars, bottles drunk, plain average stars or None];
            # readers that only need the first two items keep working unchanged.
            return [
                value,
                round(score, 2),
                attribute_drinks[category][key][value],
                round(sum(stars) / len(stars), 2) if stars else None,
            ]

        attributes: dict[str, list[list[object]]] = {
            key: [
                attribute_entry(category, key, value, score)
                for value, score in sorted(
                    (
                        (value, favourite_score(scores, liked_prior))
                        for value, scores in values.items()
                    ),
                    key=lambda item: (item[1], len(values[item[0]])),
                    reverse=True,
                )
                # Only what was liked: above the neutral three stars.
                if score > NEUTRAL_RATING
            ][:5]
            for key, values in attribute_scores[category].items()
        }
        # Rated below neutral, and by at least two experiences: a single
        # disappointing bottle says more about that wine than about the grape.
        for key, values in attribute_scores[category].items():
            if not key.startswith("preferred_"):
                continue
            avoided = sorted(
                (
                    (value, favourite_score(scores, user_average))
                    for value, scores in values.items()
                ),
                key=lambda item: item[1],
            )
            attributes[key.replace("preferred_", "avoided_", 1)] = [
                attribute_entry(category, key, value, score)
                for value, score in avoided
                if score < NEUTRAL_RATING and len(values[value]) >= 2
            ][:5]
        attributes["scoring"] = FAVOURITE_SCORING_MARKER
        if category == "global":
            attributes[VALIDATION_ATTRIBUTE] = [
                [
                    validation["status"],
                    validation["v2_ranking_auc"],
                    validation["tested_experiences"],
                    validation["negative_experiences"],
                ]
            ]
        confidence = round(
            (sum(confidence_values) / len(confidence_values)) if confidence_values else 0.0, 4
        )
        shadow_confidence = round(
            (sum(shadow_confidence_values) / len(shadow_confidence_values))
            if shadow_confidence_values
            else 0.0,
            4,
        )
        # Kept beside the candidate's dimensions so the diagnostics can show
        # which rating it treated as neutral.
        shadow_dimensions["neutral_rating"] = {"stars": round(neutral, 2)}
        profile = existing_profiles.pop(category, None)
        if profile is None:
            profile = UserTasteProfile(
                user_id=user_id,
                household_id=household_id,
                category=category,
            )
            db.add(profile)
        elif (
            profile.dimensions != dimensions
            or profile.attributes != attributes
            or profile.confidence != confidence
            or profile.sample_count != samples[category]
            or profile.calculation_version != TASTE_PROFILE_CALCULATION_VERSION
        ):
            _archive_profile(db, profile)
        profile.dimensions = dimensions
        profile.attributes = attributes
        profile.confidence = confidence
        profile.sample_count = samples[category]
        profile.calculation_version = TASTE_PROFILE_CALCULATION_VERSION
        profile.shadow_dimensions = shadow_dimensions
        profile.shadow_confidence = shadow_confidence
        profile.shadow_calculation_version = TASTE_PROFILE_SHADOW_VERSION
        profile.rebuilt_at = now
        profiles.append(profile)
    for stale_profile in existing_profiles.values():
        _archive_profile(db, stale_profile, reason="category_removed")
        db.delete(stale_profile)
    db.flush()
    return profiles


def record_user_wine_rating(db: Session, *, user_id: UUID, wine: Wine, rating: float) -> None:
    """Persist a user's private star signal and refresh only that user's derived profile."""
    personal_rating = db.scalar(
        select(UserWineRating).where(
            UserWineRating.user_id == user_id,
            UserWineRating.household_id == wine.household_id,
            UserWineRating.wine_id == wine.id,
        )
    )
    if rating <= 0:
        if personal_rating is not None:
            db.delete(personal_rating)
    elif personal_rating is None:
        db.add(
            UserWineRating(
                user_id=user_id, household_id=wine.household_id, wine_id=wine.id, rating=rating
            )
        )
    else:
        personal_rating.rating = rating
    db.flush()
    rebuild_user_taste_profile(db, household_id=wine.household_id, user_id=user_id)


def unassigned_tasting_count(db: Session, household_id: UUID) -> int:
    return int(
        db.scalar(
            select(func.count(WineTastingEntry.id))
            .join(Wine, Wine.id == WineTastingEntry.wine_id)
            .where(
                Wine.household_id == household_id,
                WineTastingEntry.created_by_user_id.is_(None),
            )
        )
        or 0
    )


def claim_unassigned_tastings(
    db: Session, *, household_id: UUID, user_id: UUID
) -> tuple[int, list[UserTasteProfile]]:
    """Explicitly assign only unowned tasting history from the active household."""
    entries = list(
        db.scalars(
            select(WineTastingEntry)
            .join(Wine, Wine.id == WineTastingEntry.wine_id)
            .where(
                Wine.household_id == household_id,
                WineTastingEntry.created_by_user_id.is_(None),
            )
        )
    )
    for entry in entries:
        entry.created_by_user_id = user_id
    return len(entries), rebuild_user_taste_profile(db, household_id=household_id, user_id=user_id)


def calculate_taste_match(
    db: Session, user_id: UUID, wine: Wine, *, category: str | None = None
) -> dict:
    return calculate_taste_matches(db, user_id, [wine], category=category)[wine.id]


# How far apart, on the 0..1 scale of a trait, a wine and a preference stop having anything in
# common. Most wines and most preferences sit mid-scale, so "1 - distance" put nearly every wine
# between 75% and 90%; a tolerance makes a small gap count, and only close wines score high.
# Preferences lean past the wines that formed them (a loved 0.9 body reads as 0.95), so even
# a wine like a favourite sits about 0.15 away: 0.6 keeps it around 75-80%.
TASTE_TOLERANCE = 0.6

# A trait the user cares about: (preferred value, confidence).
Preferences = dict[str, tuple[float, float]]


def trait_closeness(wine_value: float, preference: float) -> float:
    return max(0.0, 1 - abs(wine_value - preference) / TASTE_TOLERANCE)


def preference_weight(preference_confidence: float) -> float:
    """Traits the user feels clearly about count more than the ones they are vague on."""
    return 0.25 + 0.75 * min(1.0, max(0.0, preference_confidence))


def _profile_has_dimensions(profile: UserTasteProfile | None) -> bool:
    return bool(
        profile
        and isinstance(profile.dimensions, dict)
        and any(
            isinstance(value, dict) and value.get("confidence", 0) > 0
            for value in profile.dimensions.values()
        )
    )


def _preferences(
    profile: UserTasteProfile | None, declared: dict[str, float]
) -> tuple[Preferences, float]:
    """What the user looks for, and how far to trust it: one rule for every screen.

    Stated levels outrank inferred ones, as "What you look for in a wine" promises,
    and give new users a first affinity before they have rated anything.
    """
    preferences: Preferences = {
        key: (float(value["preference"]), float(value.get("confidence", 0)))
        for key, value in (
            profile.dimensions.items() if profile and isinstance(profile.dimensions, dict) else ()
        )
        if isinstance(value, dict) and value.get("confidence", 0) > 0
    }
    confidence = float(profile.confidence) if profile and preferences else 0.0
    preferences.update(
        {key: (level, DECLARED_PREFERENCE_CONFIDENCE) for key, level in declared.items()}
    )
    if declared:
        confidence = max(confidence, DECLARED_PROFILE_CONFIDENCE)
    return preferences, confidence


def _closeness(
    dimensions: dict[str, float], weight_of: Callable[[str], float], preferences: Preferences
) -> tuple[float | None, list[str], list[str], int]:
    """How close a wine sits to the preferences: score, traits in tune, in conflict, compared."""
    closeness = [
        (key, trait_closeness(value, preferences[key][0]))
        for key, value in dimensions.items()
        if key in preferences
    ]
    weights = {key: weight_of(key) * preference_weight(preferences[key][1]) for key, _ in closeness}
    total = sum(weights.values())
    if len(closeness) < 3 or total <= 0:
        return None, [], [], len(closeness)
    matching = [
        key.replace("_", " ")
        for key, value in sorted(closeness, key=lambda item: item[1], reverse=True)[:3]
        if value >= 0.65
    ]
    conflicting = [
        key.replace("_", " ")
        for key, value in sorted(closeness, key=lambda item: item[1])[:2]
        if value < 0.45
    ]
    score = sum(value * weights[key] for key, value in closeness) / total
    return score, matching, conflicting, len(closeness)


def _profile_match(
    dimensions: dict[str, float],
    weight_of: Callable[[str], float],
    sensory_confidence: float,
    preferences: Preferences,
    profile_confidence: float,
    direct_weights: list[float] | None = None,
) -> dict:
    """Affinity from the taste profile; the user's own verdict on this wine weighs 75%."""
    score, matching, conflicting, compared = _closeness(dimensions, weight_of, preferences)
    confidence = min(sensory_confidence, profile_confidence) * min(1.0, compared / 4)
    if score is None or confidence <= 0:
        return {
            "score": None,
            "confidence": round(confidence, 4),
            "matching_traits": [],
            "conflicting_traits": [],
            "basis": "",
        }
    basis = "taste_profile"
    if direct_weights:
        score = score * 0.25 + (0.5 + (sum(direct_weights) / len(direct_weights)) / 2) * 0.75
        basis = "own_rating"
    return {
        "score": round(score, 4),
        "confidence": round(confidence, 4),
        "matching_traits": matching,
        "conflicting_traits": conflicting,
        "basis": basis,
    }


def _similar_wines_match(
    result: dict,
    wines: list[WineExperience],
    dimensions: dict[str, float],
    sensory_confidence: float,
    identity_id: UUID | None,
    declared: dict[str, float],
) -> dict:
    """The stars the user would likely give (score x 6), once they have rated enough wines.

    It starts from what the user stated they look for, or else from their usual rating, and
    moves toward their ratings of similar wines as far as those wines are alike. Their own
    verdict on this very wine weighs most and never counts as its own neighbour. The traits
    of the taste profile are dropped: they did not produce this score.
    """
    if not dimensions or len(wines) < NEIGHBOUR_MIN_WINES:
        return result
    stated = _closeness(
        dimensions, lambda _key: 1.0, {key: (level, 1.0) for key, level in declared.items()}
    )[0]
    prior = personal_neutral_rating([wine[0] for wine in wines])
    basis = "usual_rating"
    if stated is not None:
        prior, basis = 1 + 5 * stated, "stated_taste"
    expected, evidence, alike = neighbour_rating(
        [wine for wine in wines if wine[4] != identity_id], dimensions, prior
    )
    confidence = neighbour_confidence(evidence)
    if evidence >= NEIGHBOUR_MIN_EVIDENCE:
        basis = "similar_wines"
    elif stated is not None:
        confidence = max(confidence, DECLARED_PROFILE_CONFIDENCE)
    confidence = min(confidence, sensory_confidence)
    own = next((wine for wine in wines if wine[4] == identity_id), None)
    if own is not None:
        expected = OWN_RATING_SHARE * own[0] + (1 - OWN_RATING_SHARE) * expected
        confidence, basis = OWN_RATING_CONFIDENCE, "own_rating"
    return {
        **{key: value for key, value in result.items() if key != "unavailable_reason"},
        "score": round(expected / 6, 4),
        "confidence": round(confidence, 4),
        "matching_traits": [],
        "conflicting_traits": [],
        "basis": basis,
        "expected_rating": round(expected, 2),
        "similar_wines": alike,
    }


# Track record: how the user found other vintages of this wine and other wines of its
# producer, whether or not those wines have a sensory profile. Each vintage or wine is one
# opinion; n opinions take n / (n + prior) of the estimate, so two vintages drunk take
# two thirds and three wines of the producer take half.
SAME_WINE_PRIOR_OPINIONS = 1.0
SAME_PRODUCER_PRIOR_OPINIONS = 3.0
SAME_WINE_CONFIDENCE = (0.45, 0.6)  # one vintage, two or more
SAME_PRODUCER_CONFIDENCE = 0.35
# Words that say what a producer is, not which one: "Cantina Rubio" is "Rubio".
GENERIC_PRODUCER_WORDS = frozenset(
    {
        "azienda",
        "agricola",
        "vitivinicola",
        "cantina",
        "cantine",
        "tenuta",
        "tenute",
        "fattoria",
        "podere",
        "vini",
        "vigneti",
        "societa",
        "sa",
        "srl",
        "sagl",
        "ag",
        "domaine",
        "chateau",
        "maison",
        "clos",
        "weingut",
        "bodega",
        "bodegas",
        "quinta",
        "winery",
        "estate",
        "wines",
        "di",
        "de",
        "du",
        "la",
        "le",
        "il",
        "the",
    }
)

# One wine the user drank or rated, by its label: (name tokens, producer key, vintage, stars, weight).
LabelExperience = tuple[frozenset[str], str, str, float, float]


def producer_key(value: object) -> str:
    words = normalize_identity_part(value).split()
    return " ".join(word for word in words if word not in GENERIC_PRODUCER_WORDS)


def _name_tokens(value: object) -> frozenset[str]:
    return frozenset(normalize_identity_part(value).split())


# Words of a wine name that do not tell one wine of a producer from another.
GENERIC_NAME_WORDS = frozenset(
    {
        "doc", "docg", "igt", "igp", "dop", "aoc", "aop", "do", "doca", "vdt", "ava",
        "di", "del", "della", "dei", "delle", "da", "de", "du", "des", "la", "le", "il",
        "lo", "the", "vino", "wine", "vin", "e", "and",
    }
)  # fmt: skip


def same_wine_name(first: frozenset[str], second: frozenset[str], producer: str) -> bool:
    """Whether two names of one producer's wines are the same wine, as labels and dictation
    write it: the producer's name, appellation words and numbers do not count, and one name
    may add a word or two ("Merlot Riserva" and "Merlot del Ticino Riserva DOC")."""
    ignored = GENERIC_NAME_WORDS | set(producer.split())

    def core(tokens: frozenset[str]) -> frozenset[str]:
        return frozenset(token for token in tokens if token not in ignored and not token.isdigit())

    left, right = core(first), core(second)
    if not left or not right:
        return not left and not right
    if left <= right or right <= left:
        return True
    return len(left & right) / min(len(left), len(right)) > 0.5


def label_experiences(db: Session, *, household_id: UUID, user_id: UUID) -> list[LabelExperience]:
    """Every rated experience of the user by label, with or without a sensory profile.

    Read-only, scoped to the user's own signals in one household.
    """
    found: list[LabelExperience] = []

    def append(
        source: Wine | ExternalWineTasting, rating: float | None, enjoyment: str, weight: float
    ) -> None:
        value = float(rating) if rating is not None else 0.0
        if not isfinite(value):
            value = 0.0
        if not tasting_preference_weight(value, enjoyment):
            return
        producer = producer_key(source.producer)
        tokens = _name_tokens(source.name)
        if not producer or not tokens:
            return
        stars = experienced_rating((value, enjoyment, weight, 0.0, 1.0))
        found.append((tokens, producer, normalize_identity_part(source.vintage), stars, weight))

    for tasting, wine in db.execute(
        select(WineTastingEntry, Wine)
        .join(Wine, Wine.id == WineTastingEntry.wine_id)
        .where(
            WineTastingEntry.household_id == household_id,
            WineTastingEntry.created_by_user_id == user_id,
            Wine.household_id == household_id,
            or_(
                WineTastingEntry.rating > 0,
                WineTastingEntry.enjoyment.in_(("positive", "negative")),
            ),
        )
    ):
        append(wine, tasting.rating, tasting.enjoyment, 1.0)
    for rating, wine in db.execute(
        select(UserWineRating, Wine)
        .join(Wine, Wine.id == UserWineRating.wine_id)
        .where(
            UserWineRating.user_id == user_id,
            UserWineRating.household_id == household_id,
            Wine.household_id == household_id,
            UserWineRating.rating > 0,
        )
    ):
        append(wine, rating.rating, "", 0.5)
    for tasting in db.scalars(
        select(ExternalWineTasting).where(
            ExternalWineTasting.household_id == household_id,
            ExternalWineTasting.created_by_user_id == user_id,
            or_(
                ExternalWineTasting.rating > 0,
                ExternalWineTasting.enjoyment.in_(("positive", "negative")),
            ),
        )
    ):
        append(tasting, tasting.rating, tasting.enjoyment, 1.0)
    return found


def _opinions(
    items: list[LabelExperience], key: Callable[[LabelExperience], object]
) -> list[float]:
    """One weighted-average verdict per group: drinking a vintage again is not a new vintage."""
    grouped: dict[object, list[LabelExperience]] = defaultdict(list)
    for item in items:
        grouped[key(item)].append(item)
    return [
        sum(item[3] * item[4] for item in group) / sum(item[4] for item in group)
        for group in grouped.values()
    ]


def _track_record_match(result: dict, labels: list[LabelExperience], item: WishlistItem) -> dict:
    """Move the estimate toward how the user found this wine's other vintages and producer.

    The same wine of the producer (see same_wine_name), in any vintage, weighs most; other
    wines of the producer less. Two or more disappointing wines of the producer and no
    pleasing one cap the estimate at the neutral 3 stars. The user's verdict on this very
    vintage with a sensory profile already decides the estimate (own_rating), left alone.
    """
    producer = producer_key(item.producer)
    tokens = _name_tokens(item.name)
    if not producer or not tokens or result.get("basis") == "own_rating":
        return result
    same_wine: list[LabelExperience] = []
    same_producer: list[LabelExperience] = []
    for label in labels:
        if label[1] != producer:
            continue
        # The same vintage counts too: without a sensory profile it never became own_rating.
        if same_wine_name(label[0], tokens, producer):
            same_wine.append(label)
        else:
            same_producer.append(label)
    if not same_wine and not same_producer:
        return result

    score = result.get("score")
    expected = float(score) * 6 if score is not None else NEUTRAL_RATING
    confidence = float(result.get("confidence") or 0.0)
    basis = result.get("basis") or ""
    if same_producer:
        opinions = _opinions(same_producer, lambda label: (label[0], label[2]))
        share = len(opinions) / (len(opinions) + SAME_PRODUCER_PRIOR_OPINIONS)
        expected = (1 - share) * expected + share * sum(opinions) / len(opinions)
        confidence = max(confidence, SAME_PRODUCER_CONFIDENCE)
        basis = "same_producer"
    if same_wine:
        opinions = _opinions(same_wine, lambda label: label[2])
        share = len(opinions) / (len(opinions) + SAME_WINE_PRIOR_OPINIONS)
        expected = (1 - share) * expected + share * sum(opinions) / len(opinions)
        confidence = max(confidence, SAME_WINE_CONFIDENCE[int(len(opinions) > 1)])
        basis = "same_wine"
    # Two or more wines of the producer that disappointed and none that pleased: the user
    # avoids the producer, whatever the traits suggest.
    verdicts = _opinions(same_wine + same_producer, lambda label: (label[0], label[2]))
    if len(verdicts) >= 2 and max(verdicts) <= NEUTRAL_RATING:
        expected = min(expected, NEUTRAL_RATING)
    count = (
        len(_opinions(same_wine, lambda label: label[2]))
        if same_wine
        else len(_opinions(same_producer, lambda label: (label[0], label[2])))
    )
    return {
        **{key: value for key, value in result.items() if key != "unavailable_reason"},
        "score": round(expected / 6, 4),
        "confidence": round(confidence, 4),
        "matching_traits": [],
        "conflicting_traits": [],
        "basis": basis,
        "expected_rating": round(expected, 2),
        "related_wines": count,
    }


def _calculate_taste_match_from_data(
    sensory: WineSensoryProfile | None,
    profile: UserTasteProfile | None,
    direct_weights: list[float],
    declared: dict[str, float] | None = None,
) -> dict:
    dimensions = (
        reliable_sensory_dimensions(sensory)
        if sensory and sensory.generation_status == "available"
        else {}
    )
    preferences, profile_confidence = _preferences(profile, declared or {})
    if sensory is None or not preferences or not dimensions:
        return {
            "score": None,
            "confidence": 0.0,
            "matching_traits": [],
            "conflicting_traits": [],
            "basis": "",
        }
    return _profile_match(
        dimensions,
        lambda key: sensory_dimension_confidence(sensory, key),
        float(sensory.confidence),
        preferences,
        profile_confidence,
        direct_weights,
    )


def calculate_taste_matches(
    db: Session,
    user_id: UUID,
    wines: list[Wine],
    *,
    category: str | None = None,
) -> dict[UUID, dict]:
    """Calculate multiple private matches without repeating profile and signal queries per wine."""
    if not wines:
        return {}
    household_ids = {wine.household_id for wine in wines}
    if len(household_ids) != 1:
        raise ValueError("Taste matches must belong to one household")
    household_id = next(iter(household_ids))
    wine_ids = [wine.id for wine in wines]

    identity_keys_by_wine = {
        wine.id: identity_key(parts)
        for wine in wines
        if (parts := identity_parts(wine)) is not None
    }
    identity_ids_by_wine: dict[UUID, UUID] = {}
    if identity_keys_by_wine:
        identities = list(
            db.scalars(
                select(SharedWineIdentity).where(
                    SharedWineIdentity.identity_key.in_(set(identity_keys_by_wine.values()))
                )
            )
        )
        identity_ids_by_key = {identity.identity_key: identity.id for identity in identities}
        identity_ids_by_wine = {
            wine_id: identity_ids_by_key[key]
            for wine_id, key in identity_keys_by_wine.items()
            if key in identity_ids_by_key
        }

    identity_ids = set(identity_ids_by_wine.values())
    sensory_by_identity = (
        {
            sensory.identity_id: sensory
            for sensory in db.scalars(
                select(WineSensoryProfile).where(WineSensoryProfile.identity_id.in_(identity_ids))
            )
        }
        if identity_ids
        else {}
    )

    target_categories = {category or _category(wine) for wine in wines}
    profiles = list(
        db.scalars(
            select(UserTasteProfile).where(
                UserTasteProfile.user_id == user_id,
                UserTasteProfile.household_id == household_id,
                UserTasteProfile.category.in_(target_categories | {"global"}),
            )
        )
    )
    profiles_by_category = {profile.category: profile for profile in profiles}

    direct_weights_by_wine: dict[UUID, list[float]] = defaultdict(list)
    tastings = db.scalars(
        select(WineTastingEntry).where(
            WineTastingEntry.created_by_user_id == user_id,
            WineTastingEntry.household_id == household_id,
            WineTastingEntry.wine_id.in_(wine_ids),
            or_(
                WineTastingEntry.rating > 0,
                WineTastingEntry.enjoyment.in_(("positive", "negative")),
            ),
        )
    )
    for tasting in tastings:
        direct_weights_by_wine[tasting.wine_id].append(
            tasting_preference_weight(float(tasting.rating), tasting.enjoyment)
        )
    ratings = db.scalars(
        select(UserWineRating).where(
            UserWineRating.user_id == user_id,
            UserWineRating.household_id == household_id,
            UserWineRating.wine_id.in_(wine_ids),
        )
    )
    for personal_rating in ratings:
        direct_weights_by_wine[personal_rating.wine_id].append(
            rating_weight(float(personal_rating.rating))
        )

    declared = declared_taste(db, user_id=user_id)
    # One read of the rated wines for the whole batch, and only for the unified engine.
    rated_wines = (
        wine_experiences(rated_experiences(db, household_id=household_id, user_id=user_id))
        if settings.taste_affinity_engine == "similar"
        else []
    )
    matches: dict[UUID, dict] = {}
    for wine in wines:
        target_category = category or _category(wine)
        profile = profiles_by_category.get(target_category)
        if not _profile_has_dimensions(profile) and target_category != "global":
            profile = profiles_by_category.get("global")
        identity_id = identity_ids_by_wine.get(wine.id)
        sensory = sensory_by_identity.get(identity_id) if identity_id is not None else None
        match = _calculate_taste_match_from_data(
            sensory, profile, direct_weights_by_wine[wine.id], declared
        )
        if rated_wines and sensory is not None and sensory.generation_status == "available":
            match = _similar_wines_match(
                match,
                rated_wines,
                reliable_sensory_dimensions(sensory),
                float(sensory.confidence),
                identity_id,
                declared,
            )
        matches[wine.id] = match
    return matches


def calculate_wishlist_taste_match(
    db: Session,
    user_id: UUID,
    item: WishlistItem,
    *,
    estimated_dimensions: dict[str, float] | None = None,
) -> dict:
    """Estimate fit for a saved wine without adding it to the user's cellar or history.

    wine_specific tells whether the wine side describes this wine (AI, sources or an admin)
    rather than the typical profile of its appellation, grapes, region or type.

    Once the user has rated a few wines, the score is the rating they would likely give
    (score x 6 = stars), learnt from their ratings of the most similar wines; basis says
    what the score rests on. TASTE_AFFINITY_ENGINE=v2 keeps the taste-profile score.
    """
    parts = identity_parts(item)
    identity = (
        db.scalar(
            select(SharedWineIdentity).where(SharedWineIdentity.identity_key == identity_key(parts))
        )
        if parts
        else None
    )
    sensory = (
        db.scalar(select(WineSensoryProfile).where(WineSensoryProfile.identity_id == identity.id))
        if identity is not None
        else None
    )
    stored = sensory if sensory is not None and sensory.generation_status == "available" else None
    wine_specific = False
    if estimated_dimensions:
        dimensions, sensory_confidence, wine_specific = estimated_dimensions, 0.65, True
        stored = None
    elif stored is not None:
        dimensions = reliable_sensory_dimensions(stored)
        sensory_confidence = float(stored.confidence)
        wine_specific = bool(stored.source == "ai" or stored.validated or stored.provenance)
    else:
        dimensions, _source, sensory_confidence = infer_sensory_profile(db, item)

    target_category = _category(item)
    profile = db.scalar(
        select(UserTasteProfile).where(
            UserTasteProfile.user_id == user_id,
            UserTasteProfile.household_id == item.household_id,
            UserTasteProfile.category == target_category,
        )
    )
    if not _profile_has_dimensions(profile) and target_category != "global":
        profile = db.scalar(
            select(UserTasteProfile).where(
                UserTasteProfile.user_id == user_id,
                UserTasteProfile.household_id == item.household_id,
                UserTasteProfile.category == "global",
            )
        )
    declared = declared_taste(db, user_id=user_id)
    preferences, profile_confidence = _preferences(profile, declared)
    if not preferences or not dimensions:
        result = {
            "score": None,
            "confidence": 0.0,
            "matching_traits": [],
            "conflicting_traits": [],
            "basis": "",
            "unavailable_reason": (
                "missing_both_profiles"
                if not preferences and not dimensions
                else "missing_user_profile"
                if not preferences
                else "missing_wine_profile"
            ),
        }
    else:
        result = _profile_match(
            dimensions,
            lambda key: sensory_dimension_confidence(stored, key) if stored else sensory_confidence,
            sensory_confidence,
            preferences,
            profile_confidence,
        )
        if result["score"] is None:
            result["unavailable_reason"] = "insufficient_comparison"
    result["wine_specific"] = wine_specific
    if dimensions and settings.taste_affinity_engine != "v2":
        result = _similar_wines_match(
            result,
            wine_experiences(
                rated_experiences(db, household_id=item.household_id, user_id=user_id)
            ),
            dimensions,
            sensory_confidence,
            identity.id if identity is not None else None,
            declared,
        )
    return _track_record_match(
        result,
        label_experiences(db, household_id=item.household_id, user_id=user_id),
        item,
    )


def confidence_level(confidence: float, *, tasting_count: int) -> str:
    """Describe evidence conservatively: a stable profile needs both quality and volume."""
    if confidence >= 0.6 and tasting_count >= 30:
        return "established"
    if confidence >= 0.3 and tasting_count >= 10:
        return "probable"
    return "emerging"


def compact_taste_context(
    db: Session, *, household_id: UUID, user_id: UUID, category: str | None = None
) -> dict:
    """Small, non-identifying context safe to pass to the sommelier prompt."""
    selected = category if category in TASTE_CATEGORIES else "global"
    profile = db.scalar(
        select(UserTasteProfile).where(
            UserTasteProfile.user_id == user_id,
            UserTasteProfile.household_id == household_id,
            UserTasteProfile.category == selected,
        )
    )
    if (profile is None or profile.confidence < 0.2) and selected != "global":
        profile = db.scalar(
            select(UserTasteProfile).where(
                UserTasteProfile.user_id == user_id,
                UserTasteProfile.household_id == household_id,
                UserTasteProfile.category == "global",
            )
        )
    declared = declared_taste(db, user_id=user_id)
    if profile is None or profile.confidence < 0.2:
        if not declared:
            return {}
        return {
            "declared": declared,
            "how_to_use": DECLARED_GUIDANCE,
        }
    dimensions = {
        key: value.get("preference")
        for key, value in (profile.dimensions or {}).items()
        if isinstance(value, dict) and value.get("confidence", 0) >= 0.2
    }
    context: dict = {
        "category": profile.category,
        "confidence": round(profile.confidence, 2),
        "dimensions": dimensions,
        "dimensions_reliability": dimensions_reliability(
            db, household_id=household_id, user_id=user_id
        ),
    }
    # Likes and dislikes from the user's own ratings, so recommendations stop
    # proposing what the user drinks often but does not really enjoy.
    attributes = profile.attributes if has_current_favourite_scoring(profile.attributes) else {}
    liked = {
        label: [str(entry[0]) for entry in attributes.get(f"preferred_{kind}", [])[:3]]
        for kind, label in SOMMELIER_FAVOURITE_KINDS.items()
    }
    disliked = {
        label: [str(entry[0]) for entry in attributes.get(f"avoided_{kind}", [])[:3]]
        for kind, label in SOMMELIER_FAVOURITE_KINDS.items()
    }
    liked = {label: names for label, names in liked.items() if names}
    disliked = {label: names for label, names in disliked.items() if names}
    if liked:
        context["liked"] = liked
    if disliked:
        context["disliked"] = disliked
    guidance = []
    if declared:
        context["declared"] = declared
        guidance.append(DECLARED_GUIDANCE)
    if liked or disliked:
        guidance.append(
            "liked and disliked come from the user's own ratings: favour liked grapes, "
            "producers and origins, and avoid disliked ones unless the user asks for them."
        )
    if context["dimensions_reliability"] == "weak":
        guidance.append(
            "dimensions did not predict which wines this user liked when checked against "
            "their own tastings: treat them as a faint hint only, rely on liked and "
            "disliked instead, and do not describe the user's sensory taste from them."
        )
    if guidance:
        context["how_to_use"] = " ".join(guidance)
    return context


DECLARED_GUIDANCE = (
    "declared are the levels (0 = as little as possible, 1 = as much as possible) the user "
    "stated for themselves: they outrank the computed dimensions whenever the two disagree."
)


def declared_taste(db: Session, *, user_id: UUID) -> dict[str, float]:
    """The levels the user asked for, in their own words, as 0..1 per dimension."""
    declaration = db.scalar(
        select(UserTasteDeclaration).where(UserTasteDeclaration.user_id == user_id)
    )
    answers = declaration.answers if declaration and isinstance(declaration.answers, dict) else {}
    return {
        dimension: DECLARED_LEVELS[int(answers[dimension])]
        for dimension in DECLARED_DIMENSIONS
        if isinstance(answers.get(dimension), int) and int(answers[dimension]) in DECLARED_LEVELS
    }


def save_taste_declaration(
    db: Session, *, user_id: UUID, answers: dict[str, int | None]
) -> UserTasteDeclaration:
    """Replace the user's stated preferences; unknown dimensions and levels are refused."""
    cleaned: dict[str, int] = {}
    for dimension, level in answers.items():
        if level is None:
            continue
        if dimension not in DECLARED_DIMENSIONS or level not in DECLARED_LEVELS:
            raise ValueError(f"Unknown taste declaration: {dimension}={level}")
        cleaned[dimension] = int(level)
    declaration = db.scalar(
        select(UserTasteDeclaration).where(UserTasteDeclaration.user_id == user_id)
    )
    if declaration is None:
        declaration = UserTasteDeclaration(user_id=user_id)
        db.add(declaration)
    declaration.answers = cleaned
    declaration.updated_at = datetime.now(UTC)
    db.flush()
    return declaration


def dimensions_reliability(db: Session, *, household_id: UUID, user_id: UUID) -> str:
    """How much the sensory dimensions are worth: "weak", "fair" or "good".

    Read from the validation stored at the last rebuild of the global profile;
    a profile without one (rebuilt before it existed) counts as weak.
    """
    attributes = db.scalar(
        select(UserTasteProfile.attributes).where(
            UserTasteProfile.user_id == user_id,
            UserTasteProfile.household_id == household_id,
            UserTasteProfile.category == "global",
        )
    )
    stored = (attributes or {}).get(VALIDATION_ATTRIBUTE) if isinstance(attributes, dict) else None
    if not stored or not isinstance(stored[0], list) or len(stored[0]) < 2:
        return "weak"
    status, auc = stored[0][0], stored[0][1]
    if status != "ready" or not isinstance(auc, int | float) or auc < WEAK_DIMENSIONS_AUC:
        return "weak"
    return "good" if auc >= GOOD_DIMENSIONS_AUC else "fair"
