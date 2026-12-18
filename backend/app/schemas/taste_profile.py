from __future__ import annotations

from datetime import datetime
from decimal import Decimal
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, Field

from app.schemas.sensory_agent import CompletedDimension


class SensoryProfileResponse(BaseModel):
    is_proposal: bool = False
    baseline_revision: str = ""
    baseline_dimensions: dict[str, float | None] = Field(default_factory=dict)
    model: str = ""
    estimated_cost_usd: str = "0"
    identity_id: UUID
    dimensions: dict[str, float | None] = Field(default_factory=dict)
    provenance: dict[str, CompletedDimension] = Field(default_factory=dict)
    source: str
    confidence: float
    validated: bool
    generation_status: str
    generated_at: datetime


class WishlistSensorySignatureResponse(BaseModel):
    """The character of a wishlist wine: a shared profile, or an estimate from its grapes."""

    dimensions: dict[str, float | None] = Field(default_factory=dict)
    source: str
    confidence: float
    validated: bool = False
    generation_status: str = "available"
    estimated: bool = False


class SensoryMetadataEnrichmentResponse(SensoryProfileResponse):
    metadata_updated: list[str] = Field(default_factory=list)
    estimated_cost_usd: str = "0"


class TasteProfileResponse(BaseModel):
    category: str
    dimensions: dict[str, dict] = Field(default_factory=dict)
    attributes: dict[str, list[list[object]]] = Field(default_factory=dict)
    confidence: float
    sample_count: int
    tasting_count: int
    star_rating_count: int
    confidence_level: str
    rebuilt_at: datetime


class TasteDeclarationResponse(BaseModel):
    # dimension -> 1..5; a dimension left out means no stated preference.
    answers: dict[str, int] = Field(default_factory=dict)
    updated_at: datetime | None = None


class TasteDeclarationUpdate(BaseModel):
    answers: dict[str, int | None] = Field(default_factory=dict)


class TasteProfileEvidence(BaseModel):
    tasting_rating_count: int = 0
    enjoyment_only_count: int = 0
    direct_rating_count: int = 0
    unique_wine_count: int = 0
    sensory_covered_count: int = 0
    sensory_missing_count: int = 0


class TasteProfileCollectionResponse(BaseModel):
    profiles: list[TasteProfileResponse] = Field(default_factory=list)
    evidence: TasteProfileEvidence = Field(default_factory=TasteProfileEvidence)


class TasteProfileAlgorithmDimension(BaseModel):
    dimension: str
    v2_preference: float | None = None
    v2_confidence: float | None = None
    candidate_preference: float | None = None
    candidate_confidence: float | None = None
    scale_gap: float | None = None


class TasteProfileAlgorithmCategory(BaseModel):
    category: str
    sample_count: int
    v2_version: int
    v2_confidence: float
    candidate_version: int | None = None
    candidate_confidence: float | None = None
    # The star rating the candidate treated as neither liked nor disliked.
    candidate_neutral_rating: float | None = None
    dimensions: list[TasteProfileAlgorithmDimension] = Field(default_factory=list)
    rebuilt_at: datetime


class TasteProfileAlgorithmValidation(BaseModel):
    status: Literal["ready", "insufficient"]
    # Whole wines are held out; the older value is still read from saved profiles,
    # where "experiences" below counted single tastings.
    method: Literal["leave_one_wine_out", "leave_one_experience_out"] = "leave_one_wine_out"
    tested_experiences: int = 0
    positive_experiences: int = 0
    negative_experiences: int = 0
    v2_mean_absolute_error: float | None = None
    candidate_mean_absolute_error: float | None = None
    # Probability that a liked experience ranks above a disliked one (0.5 = chance).
    v2_ranking_auc: float | None = None
    candidate_ranking_auc: float | None = None
    # The same measure for the expected rating from similar rated wines.
    neighbour_ranking_auc: float | None = None
    # Mean distance in stars from the real rating: similar wines, and the naive guess
    # "always the user's usual rating" they have to beat.
    neighbour_star_error: float | None = None
    usual_rating_star_error: float | None = None
    winner: Literal["v2", "candidate", "tie", "insufficient"] = "insufficient"


class TasteProfileAlgorithmDiagnostics(BaseModel):
    mode: Literal["shadow"] = "shadow"
    active_version: int
    candidate_version: int
    categories: list[TasteProfileAlgorithmCategory] = Field(default_factory=list)
    validation: TasteProfileAlgorithmValidation


class LegacyTastingClaimStatus(BaseModel):
    unassigned_count: int


class LegacyTastingClaimResponse(TasteProfileCollectionResponse):
    claimed_count: int


class ExternalTastingEnrichmentPreview(BaseModel):
    missing_count: int = 0
    items: list[ExternalTastingEnrichmentItem] = Field(default_factory=list)


class ExternalTastingEnrichmentDismissRequest(BaseModel):
    """Tastings to stop proposing; an empty list dismisses all of them."""

    ids: list[UUID] = Field(default_factory=list, max_length=500)


class ExternalTastingEnrichmentItem(BaseModel):
    id: UUID
    name: str
    producer: str = ""
    vintage: str = ""
    type: str = ""
    region: str = ""
    appellation: str = ""


class ExternalTastingEnrichmentResultItem(BaseModel):
    id: UUID
    name: str
    profile_status: Literal["available", "unresolved"]
    catalog_status: Literal["pending", "existing", "not_proposed", "failed"]
    issue: Literal[
        "",
        "missing_name",
        "missing_producer",
        "missing_vintage",
        "profile_generation_failed",
        "catalog_save_failed",
        "processing_error",
    ] = ""


class ExternalTastingEnrichmentResponse(TasteProfileCollectionResponse):
    processed_count: int = 0
    enriched_count: int = 0
    unresolved_count: int = 0
    catalog_pending_count: int = 0
    catalog_existing_count: int = 0
    results: list[ExternalTastingEnrichmentResultItem] = Field(default_factory=list)
    estimated_cost_usd: Decimal = Decimal("0")


class TasteMatchResponse(BaseModel):
    unavailable_reason: str | None = None
    score: float | None = None
    confidence: float
    matching_traits: list[str] = Field(default_factory=list)
    conflicting_traits: list[str] = Field(default_factory=list)
    # AI spent building a missing wine profile for this answer ("Will I like it?").
    estimated_cost_usd: Decimal = Decimal("0")
    # The wine side is this wine's own profile, not the typical one of its appellation or type.
    wine_specific: bool = False
    # What the score rests on: "taste_profile" (closeness to the taste profile),
    # "similar_wines" (the user's ratings of similar wines), "own_rating" (they rated this
    # wine), "stated_taste" or "usual_rating" (no rated wine is alike: a cautious guess),
    # "same_wine" (their verdicts on other vintages) or "same_producer" (on the producer).
    basis: str = ""
    # The stars (1..6) the user would likely give, when the score is star-based.
    expected_rating: float | None = None
    # Rated wines really alike this one behind a star-based score.
    similar_wines: int = 0
    # Other vintages (same_wine) or other wines of the producer (same_producer) behind it.
    related_wines: int = 0


class TasteMatchBatchRequest(BaseModel):
    wine_ids: list[UUID] = Field(min_length=1, max_length=100)


class TasteMatchBatchResponse(BaseModel):
    matches: dict[UUID, TasteMatchResponse] = Field(default_factory=dict)


class WineSensoryDimensionsResponse(BaseModel):
    dimensions: dict[UUID, dict[str, float]] = Field(default_factory=dict)


class SensoryProfileUpdate(BaseModel):
    expected_baseline_revision: str | None = Field(default=None, min_length=64, max_length=64)
    dimensions: dict[str, float | None]
    validated: bool | None = None


class SensoryBaselineInput(BaseModel):
    entity_type: str = Field(min_length=1, max_length=24)
    entity_key: str = Field(min_length=1, max_length=240)
    dimensions: dict[str, float | None]
    confidence: float = Field(default=0.5, ge=0, le=1)
    is_active: bool = True


class SensoryBaselineResponse(SensoryBaselineInput):
    id: UUID


SensoryAdminScope = Literal["cellar", "references", "catalog"]


class BatchEnrichmentRequest(BaseModel):
    scope: SensoryAdminScope = "catalog"
    limit: int = Field(default=100, ge=1, le=1000)
    allow_ai: bool = True


class BatchPreviewWine(BaseModel):
    name: str
    producer: str
    vintage: str
    deterministic: bool


class BatchEnrichmentPreview(BaseModel):
    missing: int
    deterministic: int
    requires_ai: int
    wines: list[BatchPreviewWine] = []


class SensoryBatchRunResponse(BaseModel):
    model_config = {"from_attributes": True}

    id: UUID
    scope: SensoryAdminScope
    status: Literal["queued", "running", "completed", "failed"]
    issue: str
    total: int
    processed: int
    resolved: int
    ai_generated: int
    skipped: int
    failed: int


class BatchProfileApprovalResponse(BaseModel):
    approved: int
