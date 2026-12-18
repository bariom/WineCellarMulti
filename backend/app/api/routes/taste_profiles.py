from __future__ import annotations

import json
import re
from collections.abc import Callable
from datetime import UTC, datetime
from decimal import Decimal
from typing import cast
from uuid import UUID

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query, status
from sqlalchemy import String, func, select
from sqlalchemy.orm import Session

from app.api.deps import (
    CurrentContext,
    get_current_context,
    require_app_admin_context,
    require_write_context,
)
from app.api.routes.wines import get_household_wine, user_can_see_wine
from app.api.routes.wishlist import (
    enrich_external_tasting_sensory_profile,
    get_household_wishlist_item,
)
from app.core.config import settings
from app.core.regions import canonical_region
from app.core.wine_types import (
    CANONICAL_WINE_TYPES,
    normalize_verified_vintage,
    normalize_wine_type,
)
from app.db.session import get_db
from app.models import (
    ExternalWineTasting,
    SensoryProfileBaseline,
    SharedWineFact,
    SharedWineIdentity,
    UserTasteDeclaration,
    UserTasteProfile,
    UserWineRating,
    Wine,
    WineCatalogEntry,
    WineSensoryProfile,
    WineTastingEntry,
)
from app.prompts.library import wine_sensory_metadata_prompt, wine_sensory_profile_prompt
from app.schemas.sensory_refinement_run import SensoryRefinementRunResponse
from app.schemas.taste_profile import (
    BatchEnrichmentPreview,
    BatchEnrichmentRequest,
    BatchPreviewWine,
    BatchProfileApprovalResponse,
    ExternalTastingEnrichmentDismissRequest,
    ExternalTastingEnrichmentItem,
    ExternalTastingEnrichmentPreview,
    ExternalTastingEnrichmentResponse,
    ExternalTastingEnrichmentResultItem,
    LegacyTastingClaimResponse,
    LegacyTastingClaimStatus,
    SensoryAdminScope,
    SensoryBaselineInput,
    SensoryBaselineResponse,
    SensoryBatchRunResponse,
    SensoryMetadataEnrichmentResponse,
    SensoryProfileResponse,
    SensoryProfileUpdate,
    TasteDeclarationResponse,
    TasteDeclarationUpdate,
    TasteMatchBatchRequest,
    TasteMatchBatchResponse,
    TasteMatchResponse,
    TasteProfileAlgorithmCategory,
    TasteProfileAlgorithmDiagnostics,
    TasteProfileAlgorithmDimension,
    TasteProfileAlgorithmValidation,
    TasteProfileCollectionResponse,
    TasteProfileEvidence,
    TasteProfileResponse,
    WineSensoryDimensionsResponse,
    WishlistSensorySignatureResponse,
)
from app.services.openai_client import OpenAIResponse, create_response
from app.services.shared_wine_data import (
    identity_key as wine_identity_key,
)
from app.services.shared_wine_data import (
    identity_parts,
    normalize_identity_part,
    resolve_shared_identity,
)
from app.services.taste_profiles import (
    SENSORY_DIMENSIONS,
    TASTE_PROFILE_CALCULATION_VERSION,
    TASTE_PROFILE_SHADOW_VERSION,
    calculate_taste_match,
    calculate_taste_matches,
    claim_unassigned_tastings,
    confidence_level,
    generate_wine_sensory_profile,
    has_current_favourite_scoring,
    infer_sensory_profile,
    mark_wine_for_sensory_enrichment,
    rebuild_user_taste_profile,
    reliable_sensory_dimensions,
    save_taste_declaration,
    sensory_profile_for_wine,
    unassigned_tasting_count,
    validate_taste_profile_algorithms,
    validated_dimensions,
)

router = APIRouter(prefix="/taste-profile")


def taste_profile_evidence(db: Session, context: CurrentContext) -> TasteProfileEvidence:
    cellar_rows = list(
        db.execute(
            select(
                WineTastingEntry.rating,
                WineTastingEntry.enjoyment,
                Wine.id,
                Wine.shared_identity_id,
                WineSensoryProfile.generation_status,
            )
            .join(Wine, Wine.id == WineTastingEntry.wine_id)
            .outerjoin(
                WineSensoryProfile,
                WineSensoryProfile.identity_id == Wine.shared_identity_id,
            )
            .where(
                WineTastingEntry.household_id == context.household.id,
                Wine.household_id == context.household.id,
                WineTastingEntry.created_by_user_id == context.user.id,
                (WineTastingEntry.rating > 0)
                | (WineTastingEntry.enjoyment.in_(("positive", "negative"))),
            )
        )
    )
    external_rows = list(
        db.execute(
            select(
                ExternalWineTasting.rating,
                ExternalWineTasting.enjoyment,
                ExternalWineTasting.id,
                ExternalWineTasting.shared_identity_id,
                WineSensoryProfile.generation_status,
            )
            .outerjoin(
                WineSensoryProfile,
                WineSensoryProfile.identity_id == ExternalWineTasting.shared_identity_id,
            )
            .where(
                ExternalWineTasting.household_id == context.household.id,
                ExternalWineTasting.created_by_user_id == context.user.id,
                (ExternalWineTasting.rating > 0)
                | (ExternalWineTasting.enjoyment.in_(("positive", "negative"))),
            )
        )
    )
    direct_rows = list(
        db.execute(
            select(
                UserWineRating.wine_id,
                Wine.shared_identity_id,
                WineSensoryProfile.generation_status,
            )
            .join(Wine, Wine.id == UserWineRating.wine_id)
            .outerjoin(
                WineSensoryProfile,
                WineSensoryProfile.identity_id == Wine.shared_identity_id,
            )
            .where(
                UserWineRating.user_id == context.user.id,
                UserWineRating.household_id == context.household.id,
                Wine.household_id == context.household.id,
                UserWineRating.rating > 0,
            )
        )
    )
    tasting_rows = cellar_rows + external_rows
    covered = sum(row.generation_status == "available" for row in tasting_rows)
    covered += sum(row.generation_status == "available" for row in direct_rows)
    total_signals = len(tasting_rows) + len(direct_rows)
    unique_wines = {
        str(shared_identity_id or source_id)
        for _rating, _enjoyment, source_id, shared_identity_id, _status in tasting_rows
    }
    unique_wines.update(
        str(shared_identity_id or wine_id) for wine_id, shared_identity_id, _status in direct_rows
    )
    return TasteProfileEvidence(
        tasting_rating_count=sum(float(row.rating or 0) > 0 for row in tasting_rows),
        enjoyment_only_count=sum(
            float(row.rating or 0) <= 0 and row.enjoyment in ("positive", "negative")
            for row in tasting_rows
        ),
        direct_rating_count=len(direct_rows),
        unique_wine_count=len(unique_wines),
        sensory_covered_count=covered,
        sensory_missing_count=total_signals - covered,
    )


def external_tastings_missing_sensory_profiles(
    db: Session, context: CurrentContext
) -> list[ExternalWineTasting]:
    rows = db.execute(
        select(ExternalWineTasting, WineSensoryProfile)
        .outerjoin(
            WineSensoryProfile,
            WineSensoryProfile.identity_id == ExternalWineTasting.shared_identity_id,
        )
        .where(
            ExternalWineTasting.household_id == context.household.id,
            ExternalWineTasting.created_by_user_id == context.user.id,
            ExternalWineTasting.sensory_enrichment_dismissed_at.is_(None),
            (ExternalWineTasting.rating > 0)
            | (ExternalWineTasting.enjoyment.in_(("positive", "negative"))),
        )
    )
    return [
        tasting
        for tasting, profile in rows
        if profile is None or profile.generation_status != "available"
    ]


def profile_response(
    profile: UserTasteProfile, *, tasting_count: int = 0, star_rating_count: int = 0
) -> TasteProfileResponse:
    return TasteProfileResponse(
        category=profile.category,
        dimensions=profile.dimensions or {},
        attributes=profile.attributes or {},
        confidence=profile.confidence,
        sample_count=profile.sample_count,
        tasting_count=tasting_count,
        star_rating_count=star_rating_count,
        confidence_level=confidence_level(profile.confidence, tasting_count=tasting_count),
        rebuilt_at=profile.rebuilt_at,
    )


def sensory_response(profile: WineSensoryProfile) -> SensoryProfileResponse:
    return SensoryProfileResponse(
        model=profile.model or "",
        identity_id=profile.identity_id,
        dimensions=profile.dimensions or {},
        provenance=profile.provenance or {},
        source=profile.source,
        confidence=profile.confidence,
        validated=profile.validated,
        generation_status=profile.generation_status,
        generated_at=profile.generated_at,
    )


def baseline_response(baseline: SensoryProfileBaseline) -> SensoryBaselineResponse:
    return SensoryBaselineResponse(
        id=baseline.id,
        entity_type=baseline.entity_type,
        entity_key=baseline.entity_key,
        dimensions=baseline.dimensions or {},
        confidence=baseline.confidence,
        is_active=baseline.is_active,
    )


@router.get("/me", response_model=TasteProfileCollectionResponse)
def get_my_taste_profile(
    db: Session = Depends(get_db), context: CurrentContext = Depends(get_current_context)
) -> TasteProfileCollectionResponse:
    profiles = list(
        db.scalars(
            select(UserTasteProfile)
            .where(
                UserTasteProfile.user_id == context.user.id,
                UserTasteProfile.household_id == context.household.id,
            )
            .order_by(UserTasteProfile.category)
        )
    )
    # Profiles saved with the earlier favourite ranking are rebuilt once, so the
    # page never mixes the two scales.
    if not profiles or not all(
        has_current_favourite_scoring(profile.attributes) for profile in profiles
    ):
        profiles = rebuild_user_taste_profile(
            db, household_id=context.household.id, user_id=context.user.id
        )
        db.commit()
    evidence = taste_profile_evidence(db, context)
    tasting_count = evidence.tasting_rating_count + evidence.enjoyment_only_count
    star_rating_count = evidence.direct_rating_count
    return TasteProfileCollectionResponse(
        evidence=evidence,
        profiles=[
            profile_response(
                profile, tasting_count=tasting_count, star_rating_count=star_rating_count
            )
            for profile in profiles
        ],
    )


def _diagnostic_value(payload: object, field: str) -> float | None:
    if not isinstance(payload, dict):
        return None
    value = payload.get(field)
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return round(float(value), 4)


@router.get(
    "/me/algorithm-diagnostics",
    response_model=TasteProfileAlgorithmDiagnostics,
)
def taste_profile_algorithm_diagnostics(
    db: Session = Depends(get_db),
    context: CurrentContext = Depends(require_app_admin_context),
) -> TasteProfileAlgorithmDiagnostics:
    """Compare the active profile with its shadow candidate for the current admin only."""
    profiles = list(
        db.scalars(
            select(UserTasteProfile)
            .where(
                UserTasteProfile.user_id == context.user.id,
                UserTasteProfile.household_id == context.household.id,
            )
            .order_by(UserTasteProfile.category)
        )
    )
    categories: list[TasteProfileAlgorithmCategory] = []
    for profile in profiles:
        active_dimensions = profile.dimensions or {}
        shadow_dimensions = profile.shadow_dimensions or {}
        dimension_names = sorted(
            (set(active_dimensions) | set(shadow_dimensions)) & set(SENSORY_DIMENSIONS)
        )
        dimensions: list[TasteProfileAlgorithmDimension] = []
        for dimension in dimension_names:
            v2_preference = _diagnostic_value(active_dimensions.get(dimension), "preference")
            candidate_preference = _diagnostic_value(shadow_dimensions.get(dimension), "preference")
            dimensions.append(
                TasteProfileAlgorithmDimension(
                    dimension=dimension,
                    v2_preference=v2_preference,
                    v2_confidence=_diagnostic_value(active_dimensions.get(dimension), "confidence"),
                    candidate_preference=candidate_preference,
                    candidate_confidence=_diagnostic_value(
                        shadow_dimensions.get(dimension), "confidence"
                    ),
                    scale_gap=(
                        round(candidate_preference - v2_preference, 4)
                        if v2_preference is not None and candidate_preference is not None
                        else None
                    ),
                )
            )
        categories.append(
            TasteProfileAlgorithmCategory(
                category=profile.category,
                sample_count=profile.sample_count,
                v2_version=profile.calculation_version,
                v2_confidence=profile.confidence,
                candidate_version=profile.shadow_calculation_version,
                candidate_confidence=profile.shadow_confidence,
                candidate_neutral_rating=_diagnostic_value(
                    shadow_dimensions.get("neutral_rating"), "stars"
                ),
                dimensions=dimensions,
                rebuilt_at=profile.rebuilt_at,
            )
        )
    validation = validate_taste_profile_algorithms(
        db,
        household_id=context.household.id,
        user_id=context.user.id,
    )
    return TasteProfileAlgorithmDiagnostics(
        active_version=TASTE_PROFILE_CALCULATION_VERSION,
        candidate_version=TASTE_PROFILE_SHADOW_VERSION,
        categories=categories,
        validation=TasteProfileAlgorithmValidation.model_validate(validation),
    )


@router.get("/me/declared", response_model=TasteDeclarationResponse)
def get_my_taste_declaration(
    db: Session = Depends(get_db), context: CurrentContext = Depends(get_current_context)
) -> TasteDeclarationResponse:
    """What the user stated about their taste: theirs alone, whatever the active cellar."""
    declaration = db.scalar(
        select(UserTasteDeclaration).where(UserTasteDeclaration.user_id == context.user.id)
    )
    if declaration is None:
        return TasteDeclarationResponse()
    return TasteDeclarationResponse(
        answers=dict(declaration.answers or {}), updated_at=declaration.updated_at
    )


@router.put("/me/declared", response_model=TasteDeclarationResponse)
def update_my_taste_declaration(
    payload: TasteDeclarationUpdate,
    db: Session = Depends(get_db),
    context: CurrentContext = Depends(get_current_context),
) -> TasteDeclarationResponse:
    try:
        declaration = save_taste_declaration(db, user_id=context.user.id, answers=payload.answers)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(exc)
        ) from exc
    db.commit()
    return TasteDeclarationResponse(
        answers=dict(declaration.answers), updated_at=declaration.updated_at
    )


@router.post("/me/rebuild", response_model=TasteProfileCollectionResponse)
def rebuild_my_taste_profile(
    db: Session = Depends(get_db), context: CurrentContext = Depends(require_write_context)
) -> TasteProfileCollectionResponse:
    profiles = rebuild_user_taste_profile(
        db, household_id=context.household.id, user_id=context.user.id
    )
    db.commit()
    evidence = taste_profile_evidence(db, context)
    tasting_count = evidence.tasting_rating_count + evidence.enjoyment_only_count
    star_rating_count = evidence.direct_rating_count
    return TasteProfileCollectionResponse(
        evidence=evidence,
        profiles=[
            profile_response(
                profile, tasting_count=tasting_count, star_rating_count=star_rating_count
            )
            for profile in profiles
        ],
    )


@router.get("/me/legacy-tastings", response_model=LegacyTastingClaimStatus)
def legacy_tasting_status(
    db: Session = Depends(get_db), context: CurrentContext = Depends(require_write_context)
) -> LegacyTastingClaimStatus:
    return LegacyTastingClaimStatus(
        unassigned_count=unassigned_tasting_count(db, context.household.id)
    )


@router.get(
    "/me/external-tastings/enrichment-preview",
    response_model=ExternalTastingEnrichmentPreview,
)
def external_tasting_enrichment_preview(
    db: Session = Depends(get_db), context: CurrentContext = Depends(require_write_context)
) -> ExternalTastingEnrichmentPreview:
    tastings = external_tastings_missing_sensory_profiles(db, context)
    return ExternalTastingEnrichmentPreview(
        missing_count=len(tastings),
        items=[
            ExternalTastingEnrichmentItem(
                id=tasting.id,
                name=tasting.name,
                producer=tasting.producer,
                vintage=tasting.vintage,
                type=tasting.type,
                region=tasting.region,
                appellation=tasting.appellation,
            )
            for tasting in tastings
        ],
    )


@router.post(
    "/me/external-tastings/enrichment-dismiss",
    response_model=ExternalTastingEnrichmentPreview,
)
def dismiss_external_tasting_enrichment(
    payload: ExternalTastingEnrichmentDismissRequest,
    db: Session = Depends(get_db),
    context: CurrentContext = Depends(require_write_context),
) -> ExternalTastingEnrichmentPreview:
    """Stop proposing these tastings for sensory enrichment (all of them when no ids)."""
    wanted = set(payload.ids)
    now = datetime.now(UTC)
    for tasting in external_tastings_missing_sensory_profiles(db, context):
        if not wanted or tasting.id in wanted:
            tasting.sensory_enrichment_dismissed_at = now
    db.commit()
    return external_tasting_enrichment_preview(db, context)


@router.post(
    "/me/external-tastings/enrich",
    response_model=ExternalTastingEnrichmentResponse,
)
def enrich_external_tastings(
    db: Session = Depends(get_db), context: CurrentContext = Depends(require_write_context)
) -> ExternalTastingEnrichmentResponse:
    tastings = external_tastings_missing_sensory_profiles(db, context)
    enriched = 0
    total_cost = Decimal("0")
    results: list[ExternalTastingEnrichmentResultItem] = []
    for tasting in tastings:
        mark_wine_for_sensory_enrichment(db, tasting)
        db.flush()
        outcome = enrich_external_tasting_sensory_profile(
            db,
            context,
            tasting,
            raise_configuration_errors=True,
            research_catalog=True,
        )
        total_cost += outcome.estimated_cost_usd
        if outcome.profile_available:
            enriched += 1
        results.append(
            ExternalTastingEnrichmentResultItem(
                id=tasting.id,
                name=tasting.name,
                profile_status="available" if outcome.profile_available else "unresolved",
                catalog_status=outcome.catalog_status,
                issue=outcome.issue,
            )
        )
    profiles = rebuild_user_taste_profile(
        db, household_id=context.household.id, user_id=context.user.id
    )
    db.commit()
    evidence = taste_profile_evidence(db, context)
    tasting_count = evidence.tasting_rating_count + evidence.enjoyment_only_count
    star_rating_count = evidence.direct_rating_count
    return ExternalTastingEnrichmentResponse(
        evidence=evidence,
        processed_count=len(tastings),
        enriched_count=enriched,
        unresolved_count=len(tastings) - enriched,
        catalog_pending_count=sum(item.catalog_status == "pending" for item in results),
        catalog_existing_count=sum(item.catalog_status == "existing" for item in results),
        results=results,
        estimated_cost_usd=total_cost,
        profiles=[
            profile_response(
                profile, tasting_count=tasting_count, star_rating_count=star_rating_count
            )
            for profile in profiles
        ],
    )


@router.post("/me/legacy-tastings/claim", response_model=LegacyTastingClaimResponse)
def claim_legacy_tastings(
    db: Session = Depends(get_db), context: CurrentContext = Depends(require_write_context)
) -> LegacyTastingClaimResponse:
    claimed_count, profiles = claim_unassigned_tastings(
        db, household_id=context.household.id, user_id=context.user.id
    )
    db.commit()
    evidence = taste_profile_evidence(db, context)
    tasting_count = evidence.tasting_rating_count + evidence.enjoyment_only_count
    star_rating_count = evidence.direct_rating_count
    return LegacyTastingClaimResponse(
        evidence=evidence,
        claimed_count=claimed_count,
        profiles=[
            profile_response(
                profile, tasting_count=tasting_count, star_rating_count=star_rating_count
            )
            for profile in profiles
        ],
    )


@router.get("/wines/sensory", response_model=WineSensoryDimensionsResponse)
def household_wine_sensory_dimensions(
    db: Session = Depends(get_db),
    context: CurrentContext = Depends(get_current_context),
) -> WineSensoryDimensionsResponse:
    """Read the sensory traits of every visible household wine, to filter and sort the cellar.

    Read-only: wines without an available profile are simply left out.
    """
    wines = [
        wine
        for wine in db.scalars(select(Wine).where(Wine.household_id == context.household.id))
        if user_can_see_wine(context, wine)
    ]
    keys_by_wine = {
        wine.id: wine_identity_key(parts)
        for wine in wines
        if (parts := identity_parts(wine)) is not None
    }
    if not keys_by_wine:
        return WineSensoryDimensionsResponse()
    profiles_by_key = {
        key: profile
        for key, profile in db.execute(
            select(SharedWineIdentity.identity_key, WineSensoryProfile)
            .join(WineSensoryProfile, WineSensoryProfile.identity_id == SharedWineIdentity.id)
            .where(
                SharedWineIdentity.identity_key.in_(set(keys_by_wine.values())),
                WineSensoryProfile.generation_status == "available",
            )
        ).tuples()
    }
    dimensions: dict[UUID, dict[str, float]] = {}
    for wine_id, key in keys_by_wine.items():
        profile = profiles_by_key.get(key)
        if profile is not None and (values := reliable_sensory_dimensions(profile)):
            dimensions[wine_id] = values
    return WineSensoryDimensionsResponse(dimensions=dimensions)


@router.get("/wines/{wine_id}/sensory", response_model=SensoryProfileResponse | None)
def wine_sensory_profile(
    wine_id: UUID,
    db: Session = Depends(get_db),
    context: CurrentContext = Depends(get_current_context),
) -> SensoryProfileResponse | None:
    """Read the existing sensory signature without generating or updating profiles."""
    wine = get_household_wine(db, context, wine_id)
    parts = identity_parts(wine)
    if parts is None:
        return None
    profile = db.scalar(
        select(WineSensoryProfile)
        .join(SharedWineIdentity, WineSensoryProfile.identity_id == SharedWineIdentity.id)
        .where(SharedWineIdentity.identity_key == wine_identity_key(parts))
    )
    if profile is None or profile.generation_status != "available":
        return None
    return sensory_response(profile)


# Estimates resting on the wine type alone say nothing about this particular wine.
WISHLIST_SENSORY_ESTIMATE_SOURCES = frozenset({"grape", "appellation", "region", "hybrid"})


@router.get("/wishlist/{item_id}/sensory", response_model=WishlistSensorySignatureResponse | None)
def wishlist_sensory_profile(
    item_id: UUID,
    db: Session = Depends(get_db),
    context: CurrentContext = Depends(get_current_context),
) -> WishlistSensorySignatureResponse | None:
    """Read the shared signature of a wishlist wine, or estimate it from grapes and origin.

    Read-only and free: it never creates identities, profiles or AI requests.
    """
    item = get_household_wishlist_item(db, context, item_id)
    parts = identity_parts(item)
    if parts is not None:
        profile = db.scalar(
            select(WineSensoryProfile)
            .join(SharedWineIdentity, WineSensoryProfile.identity_id == SharedWineIdentity.id)
            .where(SharedWineIdentity.identity_key == wine_identity_key(parts))
        )
        if profile is not None and profile.generation_status == "available":
            return WishlistSensorySignatureResponse(
                dimensions=profile.dimensions or {},
                source=profile.source,
                confidence=profile.confidence,
                validated=profile.validated,
            )
    dimensions, source, confidence = infer_sensory_profile(db, item)
    if not dimensions or source not in WISHLIST_SENSORY_ESTIMATE_SOURCES:
        return None
    return WishlistSensorySignatureResponse(
        dimensions=dict(dimensions),
        source=source,
        confidence=confidence,
        estimated=True,
    )


@router.get("/wines/{wine_id}/match", response_model=TasteMatchResponse)
def wine_taste_match(
    wine_id: UUID,
    db: Session = Depends(get_db),
    context: CurrentContext = Depends(get_current_context),
) -> TasteMatchResponse:
    """Return a lightweight affinity estimate for a wine.

    This endpoint is requested once for every visible wine card.  It must stay
    read-only: rebuilding a missing profile here turns a list render into
    concurrent profile rebuilds and can block interactive traffic.
    """
    wine = get_household_wine(db, context, wine_id)
    return TasteMatchResponse(**calculate_taste_match(db, context.user.id, wine))


@router.post("/wines/matches", response_model=TasteMatchBatchResponse)
def wine_taste_matches(
    payload: TasteMatchBatchRequest,
    db: Session = Depends(get_db),
    context: CurrentContext = Depends(get_current_context),
) -> TasteMatchBatchResponse:
    """Return affinity estimates for visible wines with a fixed number of database reads."""
    requested_ids = set(payload.wine_ids)
    wines = list(
        db.scalars(
            select(Wine).where(
                Wine.household_id == context.household.id,
                Wine.id.in_(requested_ids),
            )
        )
    )
    visible_wines = [wine for wine in wines if user_can_see_wine(context, wine)]
    matches = calculate_taste_matches(db, context.user.id, visible_wines)
    return TasteMatchBatchResponse(
        matches={wine_id: TasteMatchResponse(**match) for wine_id, match in matches.items()}
    )


def _ai_sensory_profile(wine: Wine) -> tuple[dict[str, float], str]:
    if not settings.wine_sensory_ai_enabled:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Sensory profile AI generation is disabled",
        )
    prompt = wine_sensory_profile_prompt(
        wine_context={
            "name": wine.name,
            "producer": wine.producer,
            "vintage": wine.vintage,
            "type": wine.type,
            "region": wine.region,
            "appellation": wine.appellation,
            "grapes": [item.get("name") for item in (wine.grapes or []) if isinstance(item, dict)],
            "description": wine.ai_notes[:500],
        }
    )
    schema = {
        "name": "wine_sensory_profile",
        "schema": {
            "type": "object",
            "additionalProperties": False,
            "properties": {
                key: {"type": ["number", "null"], "minimum": 0, "maximum": 1}
                for key in (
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
            },
            "required": [
                "body",
                "acidity",
                "tannin",
                "sweetness",
                "aromatic_intensity",
                "fruit",
                "wood",
                "spice",
                "minerality",
            ],
        },
    }
    response = create_response(
        settings.openai_economy_model,
        prompt.system,
        prompt.user,
        json_schema=schema,
        task_type="sensory_profile",
        max_output_tokens=350,
        reasoning_effort="low",
    )
    try:
        result = json.loads(response.text)
    except json.JSONDecodeError as exc:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="AI returned an invalid sensory profile",
        ) from exc
    if (
        not isinstance(result, dict)
        or set(result) != set(schema["schema"]["required"])
        or any(
            value is not None
            and (
                not isinstance(value, (int, float))
                or isinstance(value, bool)
                or not 0 <= value <= 1
            )
            for value in result.values()
        )
    ):
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="AI returned an invalid sensory profile",
        )
    # All-null is a valid abstention, not a provider failure. The batch must continue.
    return validated_dimensions(result), response.model


def _ai_sensory_metadata(
    wine: Wine,
    *,
    response_factory: Callable[[str, str, str, dict], OpenAIResponse] | None = None,
) -> tuple[dict[str, object], str]:
    """Find source-backed identity metadata without overwriting cellar data."""
    if not settings.wine_sensory_ai_enabled:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Sensory profile AI generation is disabled",
        )
    prompt = wine_sensory_metadata_prompt(
        wine_context={
            "name": wine.name,
            "producer": wine.producer,
            "vintage": wine.vintage,
            "type": wine.type,
            "region": wine.region,
            "appellation": wine.appellation,
            "grapes": [item.get("name") for item in (wine.grapes or []) if isinstance(item, dict)],
        }
    )
    schema = {
        "name": "wine_sensory_metadata",
        "schema": {
            "type": "object",
            "additionalProperties": False,
            "properties": {
                "vintage": {"type": "string"},
                "type": {"type": "string"},
                "region": {"type": "string"},
                "appellation": {"type": "string"},
                "grapes": {"type": "array", "items": {"type": "string"}},
                "source_url": {"type": "string"},
                "source_title": {"type": "string"},
            },
            "required": [
                "vintage",
                "type",
                "region",
                "appellation",
                "grapes",
                "source_url",
                "source_title",
            ],
        },
    }
    response = (
        response_factory(settings.openai_economy_model, prompt.system, prompt.user, schema)
        if response_factory
        else create_response(
            settings.openai_economy_model,
            prompt.system,
            prompt.user,
            json_schema=schema,
            web_search=True,
            web_search_use_default_location=False,
            web_search_context_size="low",
            task_type="sensory_profile",
            max_output_tokens=800,
            max_tool_calls=1,
            reasoning_effort="low",
        )
    )
    try:
        result = json.loads(response.text)
    except json.JSONDecodeError:
        return {}, response.model
    source_url = str(result.get("source_url") or "").strip()
    verified_source = next(
        (
            source
            for source in response.web_sources
            if str(source.get("url") or "").strip().rstrip("/") == source_url.rstrip("/")
        ),
        None,
    )
    if not verified_source:
        return {}, response.model
    grapes = [
        {"name": name.strip()}
        for item in result.get("grapes", [])
        if isinstance(item, str) and (name := item.strip())
    ]
    return {
        "vintage": normalize_verified_vintage(str(result.get("vintage") or "")),
        "type": str(result.get("type") or "").strip(),
        "region": str(result.get("region") or "").strip(),
        "appellation": str(result.get("appellation") or "").strip(),
        "grapes": grapes,
        "source_url": source_url,
        "source_title": str(
            verified_source.get("title") or result.get("source_title") or ""
        ).strip(),
    }, response.model


def _complete_missing_sensory_metadata(wine: Wine) -> str:
    metadata, model = _ai_sensory_metadata(wine)
    if not metadata:
        return ""
    if not wine.vintage.strip() and metadata.get("vintage"):
        wine.vintage = str(metadata["vintage"])
    candidate_type = normalize_wine_type(str(metadata.get("type") or ""))
    if not wine.type.strip() and candidate_type in CANONICAL_WINE_TYPES:
        wine.type = candidate_type
    if not wine.region.strip():
        wine.region = str(metadata.get("region") or "").strip()[:120]
    if not wine.appellation.strip():
        wine.appellation = str(metadata.get("appellation") or "").strip()[:120]
    if not wine.grapes and metadata.get("grapes"):
        wine.grapes = cast(list[dict], metadata["grapes"])
        wine.grapes_source_url = str(metadata.get("source_url") or "")[:500]
        wine.grapes_source_title = str(metadata.get("source_title") or "")[:200]
        wine.grapes_not_applicable = False
    return model


def _apply_sensory_metadata(wine: Wine, metadata: dict[str, object]) -> list[str]:
    """Apply only source-backed missing identity fields and report what changed."""
    updated: list[str] = []
    if not wine.vintage.strip() and metadata.get("vintage"):
        wine.vintage = str(metadata["vintage"])
        updated.append("vintage")
    candidate_type = normalize_wine_type(str(metadata.get("type") or ""))
    if not wine.type.strip() and candidate_type in CANONICAL_WINE_TYPES:
        wine.type = candidate_type
        updated.append("type")
    if not wine.region.strip() and str(metadata.get("region") or "").strip():
        wine.region = str(metadata["region"]).strip()[:120]
        updated.append("region")
    if not wine.appellation.strip() and str(metadata.get("appellation") or "").strip():
        wine.appellation = str(metadata["appellation"]).strip()[:120]
        updated.append("appellation")
    if not wine.grapes and metadata.get("grapes"):
        wine.grapes = cast(list[dict], metadata["grapes"])
        wine.grapes_source_url = str(metadata.get("source_url") or "")[:500]
        wine.grapes_source_title = str(metadata.get("source_title") or "")[:200]
        wine.grapes_not_applicable = False
        updated.append("grapes")
    return updated


def _generate_with_sensory_metadata(
    db: Session, wine: Wine, *, allow_ai: bool, modified_by_user_id: UUID
) -> WineSensoryProfile | None:
    metadata_model = ""
    if allow_ai and not infer_sensory_profile(db, wine)[0]:
        metadata_model = _complete_missing_sensory_metadata(wine)
    generated = generate_wine_sensory_profile(
        db,
        wine,
        allow_ai=allow_ai,
        ai_generate=_ai_sensory_profile,
        modified_by_user_id=modified_by_user_id,
    )
    if generated is not None and metadata_model and generated.source != "ai":
        generated.model = metadata_model[:120]
    return generated


def _admin_profile(identity_id: UUID, db: Session) -> WineSensoryProfile:
    profile = db.scalar(
        select(WineSensoryProfile).where(WineSensoryProfile.identity_id == identity_id)
    )
    if profile is None:
        raise HTTPException(status_code=404, detail="Sensory profile not found")
    return profile


def _batch_candidates(
    db: Session, context: CurrentContext, scope: SensoryAdminScope = "catalog"
) -> list[Wine]:
    """One representative per canonical identity, including pre-feature historical wines."""
    candidates: dict[tuple[str, ...], Wine] = {}
    for wine in db.scalars(
        select(Wine).where(Wine.household_id == context.household.id).order_by(Wine.created_at)
    ):
        identity = resolve_shared_identity(db, wine, create=False)
        parts = identity_parts(wine)
        key = (str(identity.id),) if identity is not None else parts
        if key is not None:
            candidates.setdefault(key, wine)
    # Shared identities survive deletion or renaming of the original cellar wine.
    # They are still shown in the missing list and must remain actionable.
    if scope == "cellar":
        return list(candidates.values())
    if scope == "references":
        reference_ids = set(
            db.scalars(
                select(SharedWineFact.identity_id).where(
                    SharedWineFact.feature == "sensory_reference"
                )
            )
        )
        candidates = {
            key: wine
            for key, wine in candidates.items()
            if wine.shared_identity_id in reference_ids
        }
        identities = select(SharedWineIdentity).where(SharedWineIdentity.id.in_(reference_ids))
    else:
        identities = select(SharedWineIdentity)
    shared_identities = [
        identity for identity in db.scalars(identities) if (str(identity.id),) not in candidates
    ]
    catalog_entries: dict[tuple[str, str], list[WineCatalogEntry]] = {}
    if shared_identities:
        entries = db.scalars(
            select(WineCatalogEntry).where(
                WineCatalogEntry.is_active.is_(True),
                func.lower(func.trim(WineCatalogEntry.name)).in_(
                    {identity.name.strip().lower() for identity in shared_identities}
                ),
            )
        )
        for entry in entries:
            key = (entry.name.strip().lower(), entry.producer.strip().lower())
            catalog_entries.setdefault(key, []).append(entry)
    for identity in shared_identities:
        candidates[(str(identity.id),)] = _identity_metadata(identity, db, catalog_entries)
    return list(candidates.values())


def _identity_metadata(
    identity: SharedWineIdentity,
    db: Session,
    catalog_entries: dict[tuple[str, str], list[WineCatalogEntry]] | None = None,
) -> Wine:
    """Transient metadata carrier; never insert a fictitious household wine."""
    entries = (
        catalog_entries.get((identity.name.strip().lower(), identity.producer.strip().lower()), [])
        if catalog_entries is not None
        else list(
            db.scalars(
                select(WineCatalogEntry).where(
                    WineCatalogEntry.is_active.is_(True),
                    func.lower(func.trim(WineCatalogEntry.name)) == identity.name.strip().lower(),
                    func.lower(func.trim(WineCatalogEntry.producer))
                    == identity.producer.strip().lower(),
                )
            ).all()
        )
    )
    entry = entries[0] if len(entries) == 1 else None
    return Wine(
        name=identity.name,
        producer=identity.producer,
        vintage=identity.vintage,
        shared_identity_id=identity.id,
        type=entry.type if entry else "",
        region=entry.region if entry else "",
        wine_zone=entry.wine_zone if entry else "",
        vineyard_locality=entry.locality if entry else "",
        appellation=entry.appellation if entry else "",
        format=entry.format if entry else "",
        grapes=[
            {"name": grape.strip()}
            for grape in re.split(r"[,;/]+", entry.grapes_text)
            if grape.strip()
        ]
        if entry
        else [],
        ai_notes="",
    )


@router.get("/admin/summary")
def sensory_profile_summary(
    db: Session = Depends(get_db),
    context: CurrentContext = Depends(require_app_admin_context),
    scope: SensoryAdminScope = "catalog",
) -> dict:
    candidates = _batch_candidates(db, context, scope)
    identities = len(candidates)
    identity_ids = {wine.shared_identity_id for wine in candidates if wine.shared_identity_id}
    profiles = list(
        db.scalars(
            select(WineSensoryProfile).where(WineSensoryProfile.identity_id.in_(identity_ids))
        )
    )
    available = [profile for profile in profiles if profile.generation_status == "available"]
    return {
        "wines_with_profile": len(available),
        "research_enabled": settings.wine_sensory_research_enabled,
        "wines_without_profile": max(0, identities - len(available)),
        "generated_by_ai": sum(profile.source == "ai" for profile in available),
        "inferred_from_metadata": sum(
            profile.source in {"metadata", "hybrid", "appellation", "grape"}
            for profile in available
        ),
        "manually_validated": sum(profile.validated for profile in available),
        "low_confidence": sum(profile.confidence < 0.4 for profile in available),
    }


@router.get("/admin/profiles")
def list_sensory_profiles(
    source: str | None = None,
    validated: bool | None = None,
    low_confidence: bool = False,
    missing: bool = False,
    wine_type: str | None = None,
    region: str | None = None,
    appellation: str | None = None,
    grape: str | None = None,
    producer: str | None = None,
    search: str | None = Query(default=None, max_length=200),
    offset: int = Query(default=0, ge=0),
    limit: int = Query(default=100, ge=1, le=500),
    db: Session = Depends(get_db),
    context: CurrentContext = Depends(require_app_admin_context),
    scope: SensoryAdminScope = "catalog",
) -> list[dict]:
    identity_filters = []
    if scope != "catalog":
        candidates = _batch_candidates(db, context, scope)
        ids = {wine.shared_identity_id for wine in candidates if wine.shared_identity_id}
        identity_filters.append(SharedWineIdentity.id.in_(ids))
    if search and search.strip():
        term = f"%{search.strip()}%"
        identity_filters.append(
            SharedWineIdentity.name.ilike(term, escape="\\")
            | SharedWineIdentity.producer.ilike(term, escape="\\")
            | SharedWineIdentity.vintage.ilike(term, escape="\\")
        )
    if producer:
        identity_filters.append(SharedWineIdentity.producer.ilike(f"%{producer}%"))
    wine_filters = [Wine.household_id == context.household.id]
    for field, value in [
        (Wine.type, wine_type),
        (Wine.appellation, appellation),
    ]:
        if value:
            wine_filters.append(field.ilike(f"%{value}%"))
    if region:
        # Regions are stored in Italian: "Tuscany" also finds "Toscana".
        wine_filters.append(
            Wine.region.ilike(f"%{region}%")
            | (func.lower(Wine.region) == canonical_region(region).lower())
        )
    if grape:
        wine_filters.append(Wine.grapes.cast(String).ilike(f"%{grape}%"))
    if any((wine_type, region, appellation, grape)):
        identity_filters.append(
            SharedWineIdentity.id.in_(select(Wine.shared_identity_id).where(*wine_filters))
        )
    if missing:
        query = (
            select(SharedWineIdentity)
            .outerjoin(WineSensoryProfile, WineSensoryProfile.identity_id == SharedWineIdentity.id)
            .where(
                (WineSensoryProfile.id.is_(None))
                | (WineSensoryProfile.generation_status != "available")
            )
            .where(*identity_filters)
            .order_by(SharedWineIdentity.name, SharedWineIdentity.id)
            .offset(offset)
            .limit(limit)
        )
        return [
            {
                "identity_id": str(identity.id),
                "name": identity.name,
                "producer": identity.producer,
                "vintage": identity.vintage,
                "dimensions": {},
                "source": "missing",
                "confidence": 0,
                "validated": False,
                "generation_status": "pending",
                "missing": True,
            }
            for identity in db.scalars(query)
        ]
    query = (
        select(WineSensoryProfile, SharedWineIdentity)
        .join(SharedWineIdentity, SharedWineIdentity.id == WineSensoryProfile.identity_id)
        .where(*identity_filters)
    )
    if source:
        query = query.where(WineSensoryProfile.source == source)
    if validated is not None:
        query = query.where(WineSensoryProfile.validated == validated)
    if low_confidence:
        query = query.where(WineSensoryProfile.confidence < 0.4)
    return [
        {
            "name": identity.name,
            "producer": identity.producer,
            "vintage": identity.vintage,
            **sensory_response(profile).model_dump(mode="json"),
        }
        for profile, identity in db.execute(
            query.order_by(WineSensoryProfile.updated_at.desc(), SharedWineIdentity.id)
            .offset(offset)
            .limit(limit)
        )
    ]


@router.put("/admin/profiles/{identity_id}", response_model=SensoryProfileResponse)
def update_sensory_profile(
    identity_id: UUID,
    payload: SensoryProfileUpdate,
    db: Session = Depends(get_db),
    context: CurrentContext = Depends(require_app_admin_context),
) -> SensoryProfileResponse:
    if payload.expected_baseline_revision:
        from app.services.sensory_refinement import profile_revision

        wine = db.scalar(
            select(Wine).where(
                Wine.shared_identity_id == identity_id, Wine.household_id == context.household.id
            )
        )
        if wine is None:
            raise HTTPException(404, "Wine not found in the active cellar")
        db.scalar(
            select(SharedWineIdentity).where(SharedWineIdentity.id == identity_id).with_for_update()
        )
        profile = db.scalar(
            select(WineSensoryProfile)
            .where(WineSensoryProfile.identity_id == identity_id)
            .execution_options(populate_existing=True)
            .with_for_update()
        )
        if profile_revision(profile) != payload.expected_baseline_revision:
            raise HTTPException(409, "Profile changed since research; previous profile retained")
        if profile is None:
            profile = WineSensoryProfile(identity_id=identity_id, dimensions={}, confidence=0)
            db.add(profile)
    else:
        profile = _admin_profile(identity_id, db)
    new_dimensions = validated_dimensions(payload.dimensions)
    if new_dimensions != profile.dimensions:
        profile.provenance = {}
    profile.dimensions = new_dimensions
    profile.source = "manual"
    profile.confidence = 1.0 if payload.validated else max(profile.confidence, 0.85)
    profile.validated = (
        bool(payload.validated) if payload.validated is not None else profile.validated
    )
    profile.generation_status = "available"
    profile.last_modified_by_user_id = context.user.id
    profile.generated_at = datetime.now(UTC)
    db.commit()
    db.refresh(profile)
    return sensory_response(profile)


@router.post("/admin/profiles/approve-pending", response_model=BatchProfileApprovalResponse)
def approve_pending_sensory_profiles(
    db: Session = Depends(get_db),
    context: CurrentContext = Depends(require_app_admin_context),
) -> BatchProfileApprovalResponse:
    """Approve every available profile that is still awaiting validation."""
    profiles = list(
        db.scalars(
            select(WineSensoryProfile).where(
                WineSensoryProfile.generation_status == "available",
                WineSensoryProfile.validated.is_(False),
            )
        )
    )
    for profile in profiles:
        profile.validated = True
        profile.last_modified_by_user_id = context.user.id
    db.commit()
    return BatchProfileApprovalResponse(approved=len(profiles))


@router.get("/admin/baselines", response_model=list[SensoryBaselineResponse])
def list_sensory_baselines(
    entity_type: str | None = None,
    db: Session = Depends(get_db),
    context: CurrentContext = Depends(require_app_admin_context),
) -> list[SensoryBaselineResponse]:
    query = select(SensoryProfileBaseline).order_by(
        SensoryProfileBaseline.entity_type, SensoryProfileBaseline.entity_key
    )
    if entity_type:
        query = query.where(SensoryProfileBaseline.entity_type == entity_type)
    return [baseline_response(item) for item in db.scalars(query)]


@router.post("/admin/baselines", response_model=SensoryBaselineResponse)
def create_sensory_baseline(
    payload: SensoryBaselineInput,
    db: Session = Depends(get_db),
    context: CurrentContext = Depends(require_app_admin_context),
) -> SensoryBaselineResponse:
    entity_type = normalize_identity_part(payload.entity_type)
    entity_key = normalize_identity_part(payload.entity_key)
    existing = db.scalar(
        select(SensoryProfileBaseline).where(
            SensoryProfileBaseline.entity_type == entity_type,
            SensoryProfileBaseline.entity_key == entity_key,
        )
    )
    if existing:
        raise HTTPException(status_code=409, detail="A baseline for this entity already exists")
    baseline = SensoryProfileBaseline(
        entity_type=entity_type,
        entity_key=entity_key,
        dimensions=validated_dimensions(payload.dimensions),
        confidence=payload.confidence,
        is_active=payload.is_active,
        last_modified_by_user_id=context.user.id,
    )
    db.add(baseline)
    db.commit()
    db.refresh(baseline)
    return baseline_response(baseline)


@router.put("/admin/baselines/{baseline_id}", response_model=SensoryBaselineResponse)
def update_sensory_baseline(
    baseline_id: UUID,
    payload: SensoryBaselineInput,
    db: Session = Depends(get_db),
    context: CurrentContext = Depends(require_app_admin_context),
) -> SensoryBaselineResponse:
    baseline = db.get(SensoryProfileBaseline, baseline_id)
    if baseline is None:
        raise HTTPException(status_code=404, detail="Sensory baseline not found")
    baseline.entity_type = normalize_identity_part(payload.entity_type)
    baseline.entity_key = normalize_identity_part(payload.entity_key)
    baseline.dimensions = validated_dimensions(payload.dimensions)
    baseline.confidence = payload.confidence
    baseline.is_active = payload.is_active
    baseline.last_modified_by_user_id = context.user.id
    db.commit()
    db.refresh(baseline)
    return baseline_response(baseline)


@router.delete("/admin/baselines/{baseline_id}", status_code=204)
def delete_sensory_baseline(
    baseline_id: UUID,
    db: Session = Depends(get_db),
    context: CurrentContext = Depends(require_app_admin_context),
) -> None:
    baseline = db.get(SensoryProfileBaseline, baseline_id)
    if baseline is None:
        raise HTTPException(status_code=404, detail="Sensory baseline not found")
    db.delete(baseline)
    db.commit()


@router.post(
    "/admin/profiles/{identity_id}/refinements",
    status_code=202,
    response_model=SensoryRefinementRunResponse,
)
def start_sensory_refinement(
    identity_id: UUID,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    context: CurrentContext = Depends(require_app_admin_context),
) -> SensoryRefinementRunResponse:
    from app.services.sensory_refinement_jobs import start_refinement

    return start_refinement(db, context, identity_id, background_tasks)


@router.get("/admin/refinements/{run_id}", response_model=SensoryRefinementRunResponse)
def sensory_refinement_status(
    run_id: UUID,
    db: Session = Depends(get_db),
    context: CurrentContext = Depends(require_app_admin_context),
) -> SensoryRefinementRunResponse:
    from app.services.sensory_refinement_jobs import run_response, scoped_run

    return run_response(db, context, scoped_run(db, context, run_id))


@router.post("/admin/profiles/{identity_id}/refine", response_model=SensoryProfileResponse)
def refine_sensory_profile(
    identity_id: UUID,
    db: Session = Depends(get_db),
    context: CurrentContext = Depends(require_app_admin_context),
) -> SensoryProfileResponse:
    from app.services.sensory_refinement import profile_revision, refine_profile

    wine = db.scalar(
        select(Wine)
        .where(Wine.shared_identity_id == identity_id, Wine.household_id == context.household.id)
        .order_by(Wine.created_at.desc())
    )
    if wine is None:
        raise HTTPException(404, "Wine not found in the active cellar")
    profile = db.scalar(
        select(WineSensoryProfile).where(WineSensoryProfile.identity_id == identity_id)
    )
    generated, cost = refine_profile(db, context, wine, profile)
    return sensory_response(generated).model_copy(
        update={
            "estimated_cost_usd": cost,
            "is_proposal": True,
            "baseline_revision": profile_revision(profile),
            "baseline_dimensions": dict(profile.dimensions) if profile else {},
        }
    )


@router.post("/admin/profiles/{identity_id}/regenerate", response_model=SensoryProfileResponse)
def regenerate_sensory_profile(
    identity_id: UUID,
    allow_ai: bool = True,
    db: Session = Depends(get_db),
    context: CurrentContext = Depends(require_app_admin_context),
) -> SensoryProfileResponse:
    profile = db.scalar(
        select(WineSensoryProfile).where(WineSensoryProfile.identity_id == identity_id)
    )
    if profile is not None and profile.validated:
        raise HTTPException(
            status_code=409, detail="Validated profiles are never regenerated automatically"
        )
    wine = db.scalar(
        select(Wine)
        .where(
            Wine.shared_identity_id == identity_id,
            Wine.household_id == context.household.id,
        )
        .order_by(Wine.created_at.desc())
    )
    if wine is None:
        identity = db.scalar(select(SharedWineIdentity).where(SharedWineIdentity.id == identity_id))
        if identity is None:
            raise HTTPException(status_code=404, detail="Wine identity not found")
        wine = _identity_metadata(identity, db)
    generated = _generate_with_sensory_metadata(
        db, wine, allow_ai=allow_ai, modified_by_user_id=context.user.id
    )
    if generated is None or generated.generation_status != "available":
        raise HTTPException(status_code=422, detail="No sensory profile can be inferred")
    db.commit()
    return sensory_response(generated)


@router.post(
    "/admin/profiles/{identity_id}/complete-metadata",
    response_model=SensoryMetadataEnrichmentResponse,
)
def complete_sensory_profile_metadata(
    identity_id: UUID,
    db: Session = Depends(get_db),
    context: CurrentContext = Depends(require_app_admin_context),
) -> SensoryMetadataEnrichmentResponse:
    """Research missing wine facts, then recalculate an existing sensory profile."""
    from app.api.routes.ai import (
        create_ai_response,
        effective_response_model,
        get_or_create_user_ai_settings,
        record_ai_audit,
    )

    profile = _admin_profile(identity_id, db)
    wine = db.scalar(
        select(Wine).where(Wine.shared_identity_id == identity_id).order_by(Wine.created_at.desc())
    )
    if wine is None:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="A cellar wine is required to enrich this profile",
        )

    billed_response: OpenAIResponse | None = None
    provider_source = ""

    def response_factory(
        model: str, system_prompt: str, user_prompt: str, json_schema: dict
    ) -> OpenAIResponse:
        nonlocal billed_response, provider_source
        settings_for_user = get_or_create_user_ai_settings(db, context)
        response, provider_source = create_ai_response(
            db,
            context,
            settings_for_user,
            model=model,
            system_prompt=system_prompt,
            user_prompt=user_prompt,
            json_schema=json_schema,
            web_search=True,
            web_search_use_default_location=False,
            web_search_context_size="low",
            task_type="sensory_profile",
            max_output_tokens=800,
            max_tool_calls=1,
            reasoning_effort="low",
        )
        billed_response = response
        return response

    metadata, model = _ai_sensory_metadata(wine, response_factory=response_factory)
    if not metadata:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="No source-backed metadata was found for this wine",
        )
    updated = _apply_sensory_metadata(wine, metadata)
    if not updated:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="The verified metadata does not add any missing wine facts",
        )

    profile.validated = False
    generated = generate_wine_sensory_profile(
        db,
        wine,
        modified_by_user_id=context.user.id,
        force_refresh=True,
    )
    if generated is None or generated.generation_status != "available":
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="No sensory profile can be inferred from the enriched metadata",
        )
    generated.validated = False
    generated.model = model[:120]
    if billed_response is not None:
        record_ai_audit(
            db,
            context,
            entity_type="wine",
            entity_id=wine.id,
            feature="sensory_metadata_enrichment",
            model=effective_response_model(billed_response, settings.openai_economy_model),
            summary=f"Completed sensory metadata for {wine.producer} {wine.name}".strip(),
            usage=billed_response.usage,
            provider_source=provider_source,
        )
    db.commit()
    db.refresh(generated)
    return SensoryMetadataEnrichmentResponse(
        **sensory_response(generated).model_dump(exclude={"estimated_cost_usd"}),
        metadata_updated=updated,
        estimated_cost_usd=str(billed_response.charged_cost_usd if billed_response else 0),
    )


@router.post("/admin/batch-preview", response_model=BatchEnrichmentPreview)
def batch_preview(
    db: Session = Depends(get_db),
    context: CurrentContext = Depends(require_app_admin_context),
    scope: SensoryAdminScope = "catalog",
) -> BatchEnrichmentPreview:
    wines = _batch_candidates(db, context, scope)
    seen: set[tuple[str, ...]] = set()
    missing = deterministic = 0
    listed: list[BatchPreviewWine] = []
    for wine in wines:
        identity = resolve_shared_identity(db, wine, create=False)
        parts = identity_parts(wine)
        identity_key = (str(identity.id),) if identity is not None else parts
        if identity_key is None or identity_key in seen:
            continue
        seen.add(identity_key)
        existing = sensory_profile_for_wine(db, wine)
        if existing and existing.generation_status == "available":
            continue
        missing += 1
        ready = bool(infer_sensory_profile(db, wine)[0])
        deterministic += ready
        listed.append(
            BatchPreviewWine(
                name=wine.name, producer=wine.producer, vintage=wine.vintage, deterministic=ready
            )
        )
    return BatchEnrichmentPreview(
        missing=missing,
        deterministic=deterministic,
        requires_ai=missing - deterministic,
        wines=listed,
    )


@router.post("/admin/enrich-missing")
def enrich_missing_profiles(
    payload: BatchEnrichmentRequest,
    db: Session = Depends(get_db),
    context: CurrentContext = Depends(require_app_admin_context),
) -> dict:
    limit = min(payload.limit, settings.wine_sensory_ai_batch_max)
    wines = _batch_candidates(db, context, payload.scope)
    seen: set[tuple[str, ...]] = set()
    processed = resolved = ai_generated = skipped = 0
    for wine in wines:
        identity = resolve_shared_identity(db, wine, create=True)
        if identity is None:
            continue
        identity_key = (str(identity.id),)
        if identity_key in seen:
            continue
        seen.add(identity_key)
        existing = sensory_profile_for_wine(db, wine)
        if existing and (existing.validated or existing.generation_status == "available"):
            skipped += 1
            continue
        if processed >= limit:
            break
        processed += 1
        generated = _generate_with_sensory_metadata(
            db, wine, allow_ai=payload.allow_ai, modified_by_user_id=context.user.id
        )
        if generated and generated.generation_status == "available":
            resolved += 1
            ai_generated += generated.source == "ai"
    db.commit()
    return {
        "processed": processed,
        "resolved": resolved,
        "ai_generated": ai_generated,
        "skipped": skipped,
        "ai_enabled": settings.wine_sensory_ai_enabled,
    }


@router.post("/admin/batches", status_code=202, response_model=SensoryBatchRunResponse)
def start_sensory_batch(
    payload: BatchEnrichmentRequest,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    context: CurrentContext = Depends(require_app_admin_context),
) -> SensoryBatchRunResponse:
    from app.services.sensory_batch_jobs import start_batch

    return start_batch(db, context, payload, background_tasks)


@router.get("/admin/batches/{run_id}", response_model=SensoryBatchRunResponse)
def sensory_batch_status(
    run_id: UUID,
    db: Session = Depends(get_db),
    context: CurrentContext = Depends(require_app_admin_context),
) -> SensoryBatchRunResponse:
    from app.services.sensory_batch_jobs import scoped_run

    return SensoryBatchRunResponse.model_validate(scoped_run(db, context, run_id))
