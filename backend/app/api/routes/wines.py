import logging
import shutil
import struct
import uuid
from datetime import UTC, date, datetime
from decimal import Decimal
from pathlib import Path
from typing import Literal, cast
from uuid import UUID

from fastapi import (
    APIRouter,
    Depends,
    File,
    HTTPException,
    Query,
    Request,
    Response,
    UploadFile,
    status,
)
from fastapi.responses import FileResponse
from sqlalchemy import func, or_, select, tuple_
from sqlalchemy.orm import Session, defer, object_session
from starlette.concurrency import run_in_threadpool

from app.api.deps import (
    CurrentContext,
    get_current_context,
    require_admin_context,
    require_memories_context,
    require_wine_photo_write_context,
    require_write_context,
)
from app.api.routes.tags import get_or_create_user_tag
from app.core.config import settings
from app.core.regions import canonical_region
from app.core.wine_types import normalize_wine_type
from app.db.session import get_db
from app.models import (
    ExternalWineTasting,
    Household,
    LabelAgingProfile,
    Membership,
    User,
    UserNotification,
    UserTag,
    UserWineTag,
    Wine,
    WinePhotoLibraryEntry,
    WineShareOffer,
    WineStrategyAllocation,
    WineTastingEntry,
    WineValueHistory,
)
from app.schemas.perceived import clean_perceived
from app.schemas.wine import (
    LabelAgingResponse,
    LabelAgingResult,
    LabelAgingUpdate,
    MemoryPhotoLocationResponse,
    MemoryPhotoLocationUpdate,
    TastingArchiveItemResponse,
    TastingArchivePageResponse,
    TastingArchiveProfileResponse,
    WineConsume,
    WineCreate,
    WineResponse,
    WineShareOfferCreate,
    WineShareOfferRecipientResponse,
    WineShareOfferResponse,
    WineTastingEntryUpdate,
    WineTastingRatingUpdate,
    WineTastingSummary,
    WineUpdate,
)
from app.services.bottle_photo_ai import (
    BottlePhotoAiUnavailable,
    BottlePhotoNotDetected,
    InvalidBottlePhoto,
    process_bottle_photo,
    warm_bottle_photo_worker,
)
from app.services.catalog_sync import (
    follow_merge,
    follow_merge_data,
    propose_wine_catalog_entry,
)
from app.services.cellar_assistant import share_pct
from app.services.critic_scores import scores_for_display
from app.services.free_tier import ensure_free_tier_label_capacity
from app.services.label_aging import (
    apply_aging_years,
    apply_label_aging,
    get_label_aging,
    label_keys,
    vintage_year,
    wines_of_label,
)
from app.services.merchants import get_or_create_merchant
from app.services.notifications import create_user_notification
from app.services.portfolio_history import portfolio_points
from app.services.shared_wine_data import (
    SHARED_FEATURES,
    hydrate_wine_from_shared,
    mark_local_feature,
    resolve_shared_identity,
)
from app.services.stock_ledger import (
    add_inbound_stock,
    align_lots_to_quantity,
    reconcile_direct_quantity_change,
)
from app.services.storage import (
    add_to_storage,
    allocation_responses_by_wine,
    sync_storage_to_wine_quantity,
)
from app.services.taste_profiles import (
    mark_wine_for_sensory_enrichment,
    rebuild_user_taste_profile,
    record_user_wine_rating,
)
from app.services.tasting_photos import (
    extract_photo_location,
    memory_photo_url,
    process_memory_photo,
    thumbnail_memory_photo,
)
from app.services.wine_consumption import (
    NoBottlesAvailableError,
    normalize_tasting_history,
    record_wine_consumption,
)
from app.services.wine_photo_library import (
    archive_wine_photo,
    copy_library_photo,
    library_photo_path,
    matching_reference_photos,
    normalize_photo_identity,
    reuse_best_matching_photo,
)

router = APIRouter()
logger = logging.getLogger(__name__)

WineStrategyPurpose = Literal["drink", "maturation", "investment", "special_occasion", "undecided"]
WINE_STRATEGY_PURPOSES = frozenset(
    {"drink", "maturation", "investment", "special_occasion", "undecided"}
)

PHOTO_SIZES = {"thumbnail": (160, 240, 512_000), "detail": (480, 720, 2_000_000)}


def normalized_drink_window(
    drink_from: int | None,
    drink_peak_from: int | None,
    drink_peak_to: int | None,
    drink_to: int | None,
) -> tuple[int | None, int | None, int | None, int | None]:
    if drink_from is not None and drink_to is not None:
        return (
            drink_from,
            drink_peak_from if drink_peak_from is not None else drink_from,
            drink_peak_to if drink_peak_to is not None else drink_to,
            drink_to,
        )
    return drink_from, drink_peak_from, drink_peak_to, drink_to


def validate_drink_window(
    drink_from: int | None,
    drink_peak_from: int | None,
    drink_peak_to: int | None,
    drink_to: int | None,
) -> None:
    years = (drink_from, drink_peak_from, drink_peak_to, drink_to)
    if all(year is None for year in years):
        return
    if (
        drink_from is None
        or drink_peak_from is None
        or drink_peak_to is None
        or drink_to is None
        or not (drink_from <= drink_peak_from <= drink_peak_to <= drink_to)
    ):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Drink window must include a peak period within its start and end years",
        )


def wine_photo_path(wine: Wine, size: str) -> Path:
    return (
        Path(settings.wine_photo_storage_dir)
        / str(wine.household_id)
        / str(wine.id)
        / f"{size}.png"
    )


def validate_processed_photo(content: bytes, size: str) -> None:
    expected_width, expected_height, max_bytes = PHOTO_SIZES[size]
    if len(content) > max_bytes:
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            detail="Processed bottle photo is too large",
        )
    if len(content) < 33 or content[:8] != b"\x89PNG\r\n\x1a\n" or content[12:16] != b"IHDR":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Bottle photos must be processed PNG images",
        )
    width, height = struct.unpack(">II", content[16:24])
    color_type = content[25]
    if (width, height) != (expected_width, expected_height):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Invalid {size} bottle photo dimensions",
        )
    if color_type not in {4, 6}:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Bottle photos must include transparency",
        )


def copy_wine_photo(source: Wine, target: Wine) -> None:
    source_paths = {size: wine_photo_path(source, size) for size in PHOTO_SIZES}
    if not source.photo_version or not all(path.is_file() for path in source_paths.values()):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Bottle photo not found")

    target_dir = wine_photo_path(target, "detail").parent
    target_dir.mkdir(parents=True, exist_ok=True)
    temporary_paths: list[Path] = []
    try:
        for size, source_path in source_paths.items():
            temporary = wine_photo_path(target, size).with_suffix(".tmp")
            shutil.copyfile(source_path, temporary)
            temporary_paths.append(temporary)
        for size, temporary in zip(PHOTO_SIZES, temporary_paths, strict=True):
            temporary.replace(wine_photo_path(target, size))
    finally:
        for temporary in temporary_paths:
            temporary.unlink(missing_ok=True)

    target.photo_version = uuid.uuid4().hex


def photo_urls(wine: Wine) -> dict[str, str]:
    if not wine.photo_version:
        return {"photo_thumbnail_url": "", "photo_detail_url": ""}
    base = f"/api/v1/wines/{wine.id}/photo"
    version = wine.photo_version
    return {
        "photo_thumbnail_url": f"{base}/thumbnail?v={version}",
        "photo_detail_url": f"{base}/detail?v={version}",
    }


def user_can_see_wine(context: CurrentContext, wine: Wine) -> bool:
    if (
        context.membership.role in ("owner", "admin")
        or context.membership.visibility_scope == "all"
    ):
        return True
    if wine.created_by_user_id == context.user.id:
        return True
    user_email = context.user.email.strip().lower()
    return any(
        str(owner.get("email", "")).strip().lower() == user_email for owner in (wine.owners or [])
    )


def get_household_wine(
    db: Session, context: CurrentContext, wine_id: UUID, *, enforce_visibility: bool = True
) -> Wine:
    wine = db.scalar(
        select(Wine).where(
            Wine.id == wine_id,
            Wine.household_id == context.household.id,
        ),
    )
    if wine is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Wine not found")
    if enforce_visibility and not user_can_see_wine(context, wine):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Wine not found")
    return wine


def user_tag_names_by_wine(
    db: Session, context: CurrentContext, wine_ids: list[UUID]
) -> dict[UUID, list[str]]:
    if not wine_ids:
        return {}
    rows = db.execute(
        select(UserWineTag.wine_id, UserTag.name)
        .join(UserTag, UserTag.id == UserWineTag.tag_id)
        .where(UserWineTag.user_id == context.user.id, UserWineTag.wine_id.in_(wine_ids))
        .order_by(UserTag.name.asc()),
    ).all()
    result: dict[UUID, list[str]] = {wine_id: [] for wine_id in wine_ids}
    for wine_id, tag_name in rows:
        result.setdefault(wine_id, []).append(tag_name)
    return result


def wine_value_history_by_wine(
    db: Session, wine_ids: list[UUID]
) -> dict[UUID, list[WineValueHistory]]:
    if not wine_ids:
        return {}
    rows = db.scalars(
        select(WineValueHistory)
        .where(WineValueHistory.wine_id.in_(wine_ids))
        .order_by(WineValueHistory.recorded_at.asc(), WineValueHistory.id.asc()),
    )
    result: dict[UUID, list[WineValueHistory]] = {wine_id: [] for wine_id in wine_ids}
    for row in rows:
        result.setdefault(row.wine_id, []).append(row)
    return result


def tasting_summaries_by_wine(
    db: Session, household_id: UUID, wine_ids: list[UUID]
) -> dict[UUID, WineTastingSummary]:
    if not wine_ids:
        return {}
    rows = db.execute(
        select(
            WineTastingEntry.wine_id,
            func.count(WineTastingEntry.id),
            func.max(WineTastingEntry.rating),
            func.max(WineTastingEntry.consumed_at),
        )
        .where(
            WineTastingEntry.household_id == household_id,
            WineTastingEntry.wine_id.in_(wine_ids),
        )
        .group_by(WineTastingEntry.wine_id),
    ).all()
    return {
        wine_id: WineTastingSummary(
            count=count, best_rating=float(best or 0), last_consumed_at=last_consumed_at
        )
        for wine_id, count, best, last_consumed_at in rows
    }


def record_wine_value_history(db: Session, wine: Wine, *, source: str) -> None:
    if wine.current_value is None:
        return
    db.add(
        WineValueHistory(
            wine_id=wine.id,
            value=wine.current_value,
            currency=wine.currency,
            source=source,
            recorded_at=datetime.now(UTC),
        ),
    )


def wine_response(
    wine: Wine,
    tag_names: list[str] | None = None,
    value_history: list[WineValueHistory] | None = None,
    *,
    include_details: bool = True,
    storage_allocations=None,
    strategy_purposes: list[WineStrategyPurpose] | None = None,
    strategy_purpose_quantities: dict[WineStrategyPurpose, int] | None = None,
    tasting_summary: WineTastingSummary | None = None,
) -> WineResponse:
    # Detail and mutation responses must carry the same strategy and tasting
    # data as the list: the frontend replaces its cached wine with these responses.
    if strategy_purposes is None or strategy_purpose_quantities is None:
        db = object_session(wine)
        if db is not None:
            purposes, quantities = strategy_allocation_data_by_wine(
                db, wine.household_id, [wine.id]
            ).get(wine.id, ([], {}))
            if strategy_purposes is None:
                strategy_purposes = purposes
            if strategy_purpose_quantities is None:
                strategy_purpose_quantities = quantities
    if tasting_summary is None:
        db = object_session(wine)
        summaries = (
            tasting_summaries_by_wine(db, wine.household_id, [wine.id]) if db is not None else {}
        )
        tasting_summary = summaries.get(wine.id, WineTastingSummary())
    if include_details:
        response = WineResponse.model_validate(wine)
        response = response.model_copy(
            update={
                "details_loaded": True,
                "tasting_summary": tasting_summary,
                "scores": scores_for_display(wine.scores or []),
                "shared_data_features": [
                    feature
                    for feature in (wine.shared_data_features or [])
                    if feature in SHARED_FEATURES
                ],
                **photo_urls(wine),
            }
        )
        if storage_allocations is not None:
            response = response.model_copy(update={"storage_allocations": storage_allocations})
        if strategy_purposes is not None:
            response = response.model_copy(update={"strategy_purposes": strategy_purposes})
        if strategy_purpose_quantities is not None:
            response = response.model_copy(
                update={"strategy_purpose_quantities": strategy_purpose_quantities}
            )
        if value_history is not None:
            response = response.model_copy(update={"value_history": value_history})
        if tag_names is not None and tag_names:
            return response.model_copy(update={"tags": tag_names})
        return response

    return WineResponse(
        id=wine.id,
        details_loaded=False,
        shared_data_features=[
            feature for feature in (wine.shared_data_features or []) if feature in SHARED_FEATURES
        ],
        shared_data_updated_at=wine.shared_data_updated_at,
        household_id=wine.household_id,
        name=wine.name,
        producer=wine.producer,
        vintage=wine.vintage,
        quantity=wine.quantity,
        storage_allocations=storage_allocations or [],
        strategy_purposes=strategy_purposes or [],
        strategy_purpose_quantities=strategy_purpose_quantities or {},
        currency=wine.currency,
        price=wine.price,
        sale_price=wine.sale_price,
        glass_price=wine.glass_price,
        pour_size_ml=wine.pour_size_ml,
        reorder_threshold=wine.reorder_threshold,
        reorder_enabled=wine.reorder_enabled,
        commercial_status=cast(
            Literal["active", "clearing_out", "suspended", "off_list"], wine.commercial_status
        ),
        open_bottle_ml=wine.open_bottle_ml,
        current_value=wine.current_value,
        value_not_found=wine.value_not_found,
        en_primeur=wine.en_primeur,
        status=wine.status,
        format=wine.format,
        type=wine.type,
        region=wine.region,
        wine_zone=wine.wine_zone or "",
        appellation=wine.appellation,
        merchant=wine.merchant,
        order_date=wine.order_date,
        expected_delivery=wine.expected_delivery,
        owner_share_pct=wine.owner_share_pct,
        notes=wine.notes,
        ai_notes=wine.ai_notes,
        drink_from=wine.drink_from,
        drink_peak_from=wine.drink_peak_from,
        drink_peak_to=wine.drink_peak_to,
        drink_to=wine.drink_to,
        drink_window_notes=wine.drink_window_notes,
        ai_value_notes=wine.ai_value_notes,
        ai_value_market_country=wine.ai_value_market_country,
        ai_value_estimated_at=wine.ai_value_estimated_at,
        rating=wine.rating,
        owners=wine.owners or [],
        tags=tag_names or [],
        grapes=wine.grapes or [],
        grapes_source_url=wine.grapes_source_url or "",
        grapes_source_title=wine.grapes_source_title or "",
        grapes_verified_at=wine.grapes_verified_at,
        grapes_not_applicable=wine.grapes_not_applicable,
        scores=scores_for_display(wine.scores or []),
        scores_not_applicable=wine.scores_not_applicable,
        vineyard_name=wine.vineyard_name or "",
        vineyard_locality=wine.vineyard_locality or "",
        vineyard_country=wine.vineyard_country or "",
        vineyard_latitude=wine.vineyard_latitude,
        vineyard_longitude=wine.vineyard_longitude,
        vineyard_precision=cast(
            Literal["", "vineyard", "estate", "locality", "appellation", "manual"],
            wine.vineyard_precision or "",
        ),
        vineyard_source_url=wine.vineyard_source_url or "",
        vineyard_source_title=wine.vineyard_source_title or "",
        vineyard_notes=wine.vineyard_notes or "",
        vineyard_verified_at=wine.vineyard_verified_at,
        vineyard_not_found=wine.vineyard_not_found,
        created_at=wine.created_at,
        **photo_urls(wine),
        tasting_history=[],
        tasting_summary=tasting_summary,
        value_history=[],
    )


def strategy_allocation_data_by_wine(
    db: Session, household_id: UUID, wine_ids: list[UUID]
) -> dict[UUID, tuple[list[WineStrategyPurpose], dict[WineStrategyPurpose, int]]]:
    result: dict[UUID, tuple[list[WineStrategyPurpose], dict[WineStrategyPurpose, int]]] = {
        wine_id: ([], {}) for wine_id in wine_ids
    }
    if not wine_ids:
        return result
    rows = db.execute(
        select(
            WineStrategyAllocation.wine_id,
            WineStrategyAllocation.purpose,
            WineStrategyAllocation.quantity,
        )
        .where(
            WineStrategyAllocation.household_id == household_id,
            WineStrategyAllocation.wine_id.in_(wine_ids),
        )
        .order_by(WineStrategyAllocation.purpose.asc())
    ).all()
    for wine_id, purpose, quantity in rows:
        if purpose in WINE_STRATEGY_PURPOSES:
            purposes, quantities = result[wine_id]
            typed_purpose = cast(WineStrategyPurpose, purpose)
            if typed_purpose not in purposes:
                purposes.append(typed_purpose)
            quantities[typed_purpose] = quantities.get(typed_purpose, 0) + quantity
    return result


def share_offer_response(db: Session, offer: WineShareOffer) -> WineShareOfferResponse:
    wine = db.get(Wine, offer.wine_id)
    sender = db.get(User, offer.created_by_user_id)
    return WineShareOfferResponse(
        id=offer.id,
        wine_id=offer.wine_id,
        wine_name=wine.name if wine else "",
        wine_vintage=wine.vintage if wine else "",
        created_by_email=sender.email if sender else "",
        recipient_email=offer.recipient_email,
        share_pct=offer.share_pct,
        message=offer.message,
        status=offer.status,
        created_at=offer.created_at,
        decided_at=offer.decided_at,
    )


def user_personal_household(db: Session, user_id: UUID) -> Household | None:
    membership = db.scalar(
        select(Membership)
        .where(Membership.user_id == user_id, Membership.role == "owner")
        .order_by(Membership.id.asc()),
    )
    return db.get(Household, membership.household_id) if membership is not None else None


def normalize_owner_rows(raw_owners: list[dict]) -> list[dict]:
    owners: list[dict] = []
    for raw_owner in raw_owners or []:
        name = str(raw_owner.get("name") or "").strip()
        email = str(raw_owner.get("email") or "").strip().lower()
        share_pct = raw_owner.get("share_pct") or 0
        if not name and email:
            name = email
        if not name or not share_pct:
            continue
        owner = {"name": name, "share_pct": float(share_pct)}
        if email:
            owner["email"] = email
        owners.append(owner)
    return owners


def tasting_archive_entry_matches(entry: dict, wine: Wine, query: str) -> bool:
    if not query:
        return True
    haystack = " ".join(
        [
            wine.name,
            wine.producer,
            wine.vintage,
            wine.region,
            wine.appellation,
            str(entry.get("note") or ""),
            str(entry.get("occasion") or ""),
            str(entry.get("pairing") or ""),
            str(entry.get("companions") or ""),
        ],
    ).lower()
    return query in haystack


def tasting_archive_entry(entry: WineTastingEntry, wine: Wine) -> TastingArchiveItemResponse:
    return TastingArchiveItemResponse(
        wine_photo_thumbnail_url=photo_urls(wine)["photo_thumbnail_url"],
        wine_id=wine.id,
        wine_name=wine.name,
        wine_producer=wine.producer,
        wine_vintage=wine.vintage,
        wine_format=wine.format,
        wine_type=wine.type,
        wine_region=wine.region,
        wine_appellation=wine.appellation,
        wine_status=wine.status,
        consumed_at=entry.consumed_at,
        note=entry.note,
        rating=entry.rating,
        score_value=entry.score_value,
        score_scale=entry.score_scale,
        enjoyment=cast(Literal["", "positive", "negative"], entry.enjoyment),
        occasion=entry.occasion,
        pairing=entry.pairing,
        companions=entry.companions,
        perceived=clean_perceived(entry.perceived),
        source=entry.source,
        source_text=entry.source_text,
        sommelier_feedback=entry.sommelier_feedback,
        sommelier_pairing_score=entry.sommelier_pairing_score,
        sommelier_pairing_advice=entry.sommelier_pairing_advice,
        sommelier_feedback_cost_usd=entry.sommelier_feedback_cost_usd,
        sommelier_feedback_at=entry.sommelier_feedback_at,
        created_at=entry.created_at,
        tasting_id=entry.id,
        memory_photo_location=entry.memory_photo_location,
        memory_photo_url=memory_photo_url(
            "external" if isinstance(entry, ExternalWineTasting) else "cellar",
            entry.id,
            entry.memory_photo_version,
        ),
    )


def external_tasting_archive_entry(entry: ExternalWineTasting) -> TastingArchiveItemResponse:
    return TastingArchiveItemResponse(
        # The archive needs a stable wine reference for rendering; this UUID is
        # the tasting itself and deliberately does not refer to cellar stock.
        wine_id=entry.id,
        wine_name=entry.name,
        wine_producer=entry.producer,
        wine_vintage=entry.vintage,
        wine_format=entry.format,
        wine_type=entry.type,
        wine_region=entry.region,
        wine_appellation=entry.appellation,
        wine_status="Tasted outside cellar",
        consumed_at=entry.consumed_at,
        note=entry.note,
        rating=entry.rating,
        enjoyment=cast(Literal["", "positive", "negative"], entry.enjoyment),
        occasion=entry.occasion,
        pairing=entry.pairing,
        companions=entry.companions,
        perceived=clean_perceived(entry.perceived),
        source="external_tasting",
        created_at=entry.created_at,
        tasting_id=entry.id,
        memory_photo_location=entry.memory_photo_location,
        memory_photo_url=memory_photo_url(
            "external" if isinstance(entry, ExternalWineTasting) else "cellar",
            entry.id,
            entry.memory_photo_version,
        ),
    )


def tasting_entry_index(wine: Wine, tasting_id: UUID) -> tuple[list[dict], int]:
    entries = normalize_tasting_history([dict(entry) for entry in (wine.tasting_history or [])])
    tasting_id_str = str(tasting_id)
    for index, entry in enumerate(entries):
        if entry.get("id") == tasting_id_str:
            return entries, index
    raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Tasting entry not found")


def upsert_owner_share(wine: Wine, owner_name: str, owner_email: str, share_pct: Decimal) -> None:
    cleaned_email = owner_email.strip().lower()
    cleaned_name = owner_name.strip() or cleaned_email
    owners = normalize_owner_rows([dict(owner) for owner in (wine.owners or [])])
    for owner in owners:
        if str(owner.get("email", "")).strip().lower() == cleaned_email:
            owner["name"] = cleaned_name
            owner["email"] = cleaned_email
            owner["share_pct"] = float(share_pct)
            wine.owners = owners
            return
    owners.append({"name": cleaned_name, "email": cleaned_email, "share_pct": float(share_pct)})
    wine.owners = owners


def wine_copy_for_recipient(
    source: Wine, target_household: Household, recipient: User, share_pct: Decimal
) -> Wine:
    recipient_email = recipient.email.strip().lower()
    recipient_owners = normalize_owner_rows([dict(owner) for owner in (source.owners or [])])
    if not any(
        str(owner.get("email", "")).strip().lower() == recipient_email for owner in recipient_owners
    ):
        recipient_owners.append(
            {
                "name": recipient.display_name or recipient.email,
                "email": recipient_email,
                "share_pct": float(share_pct),
            },
        )
    return Wine(
        household_id=target_household.id,
        created_by_user_id=recipient.id,
        name=source.name,
        producer=source.producer,
        vintage=source.vintage,
        quantity=source.quantity,
        currency=source.currency,
        price=source.price,
        sale_price=source.sale_price,
        glass_price=source.glass_price,
        pour_size_ml=source.pour_size_ml,
        reorder_threshold=source.reorder_threshold,
        reorder_enabled=source.reorder_enabled,
        commercial_status=source.commercial_status,
        current_value=source.current_value,
        value_not_found=source.value_not_found,
        en_primeur=source.en_primeur,
        status=source.status,
        format=source.format,
        type=source.type,
        region=source.region,
        appellation=source.appellation,
        merchant=source.merchant,
        order_date=source.order_date,
        expected_delivery=source.expected_delivery,
        owner_share_pct=share_pct,
        notes=source.notes,
        ai_notes=source.ai_notes,
        drink_from=source.drink_from,
        drink_peak_from=source.drink_peak_from,
        drink_peak_to=source.drink_peak_to,
        drink_to=source.drink_to,
        drink_window_notes=source.drink_window_notes,
        ai_value_notes=source.ai_value_notes,
        ai_value_market_country=source.ai_value_market_country,
        ai_value_estimated_at=source.ai_value_estimated_at,
        rating=source.rating,
        owners=recipient_owners,
        tags=[],
        grapes=source.grapes,
        grapes_not_applicable=source.grapes_not_applicable,
        scores=source.scores,
        scores_not_applicable=source.scores_not_applicable,
        tasting_history=normalize_tasting_history(
            [dict(entry) for entry in (source.tasting_history or [])]
        ),
    )


def set_user_wine_tags(
    db: Session, context: CurrentContext, wine: Wine, tag_names: list[str]
) -> None:
    db.query(UserWineTag).filter(
        UserWineTag.user_id == context.user.id, UserWineTag.wine_id == wine.id
    ).delete()
    cleaned_names = []
    for tag_name in tag_names:
        cleaned_name = " ".join(str(tag_name).strip().split())[:80]
        if cleaned_name and cleaned_name.lower() not in [name.lower() for name in cleaned_names]:
            cleaned_names.append(cleaned_name)
    for tag_name in cleaned_names:
        tag = get_or_create_user_tag(db, context, tag_name)
        db.add(UserWineTag(user_id=context.user.id, wine_id=wine.id, tag_id=tag.id))
    wine.tags = []


@router.get("", response_model=list[WineResponse])
def list_wines(
    db: Session = Depends(get_db),
    context: CurrentContext = Depends(get_current_context),
) -> list[WineResponse]:
    wines = list(
        db.scalars(
            select(Wine)
            .options(defer(Wine.tasting_history))
            .where(Wine.household_id == context.household.id)
            .order_by(Wine.name.asc(), Wine.vintage.desc()),
        ),
    )
    wines = [wine for wine in wines if user_can_see_wine(context, wine)]
    wine_ids = [wine.id for wine in wines]
    tags_by_wine = user_tag_names_by_wine(db, context, wine_ids)
    storage_by_wine = allocation_responses_by_wine(db, wine_ids)
    strategy_by_wine = strategy_allocation_data_by_wine(db, context.household.id, wine_ids)
    tastings_by_wine = tasting_summaries_by_wine(db, context.household.id, wine_ids)
    return [
        wine_response(
            wine,
            tags_by_wine.get(wine.id),
            include_details=False,
            storage_allocations=storage_by_wine.get(wine.id, []),
            strategy_purposes=strategy_by_wine.get(wine.id, ([], {}))[0],
            strategy_purpose_quantities=strategy_by_wine.get(wine.id, ([], {}))[1],
            tasting_summary=tastings_by_wine.get(wine.id, WineTastingSummary()),
        )
        for wine in wines
    ]


@router.get("/value-history/portfolio")
def portfolio_value_history(
    db: Session = Depends(get_db),
    context: CurrentContext = Depends(get_current_context),
    currency: str | None = Query(default=None, min_length=3, max_length=3),
) -> list[dict]:
    wines = {
        wine.id: wine
        for wine in db.scalars(select(Wine).where(Wine.household_id == context.household.id))
        if user_can_see_wine(context, wine)
        and (currency is None or wine.currency == currency.upper())
    }
    # The portfolio is the user's own: each wine counts for the user's current share,
    # applied to the whole history so the change of basis shows no artificial drop.
    # Each point also says how much of its change came from prices and how much from
    # bottles coming in or going out.
    return portfolio_points(
        db,
        wines,
        {wine.id: share_pct(wine, context.user) / 100 for wine in wines.values()},
        currency=currency.upper() if currency else None,
    )


@router.get("/tasting-photos/{source}/{tasting_id}")
def get_tasting_memory_photo(
    source: Literal["cellar", "external"],
    tasting_id: UUID,
    request: Request,
    size: Literal["full", "thumbnail"] = "full",
    db: Session = Depends(get_db),
    context: CurrentContext = Depends(get_current_context),
) -> Response:
    if source == "cellar":
        tasting = db.scalar(
            select(WineTastingEntry).where(
                WineTastingEntry.id == tasting_id,
                WineTastingEntry.household_id == context.household.id,
            )
        )
    else:
        tasting = db.scalar(
            select(ExternalWineTasting).where(
                ExternalWineTasting.id == tasting_id,
                ExternalWineTasting.household_id == context.household.id,
                ExternalWineTasting.created_by_user_id == context.user.id,
            )
        )
    if tasting is None or not tasting.memory_photo_version or not tasting.memory_photo:
        raise HTTPException(404, "Memory photo not found")
    etag = f'"memory-{tasting.memory_photo_version}-{size}-1"'
    headers = {
        "Cache-Control": "private, no-cache",
        "ETag": etag,
        "Vary": "Cookie",
        "X-Content-Type-Options": "nosniff",
    }
    # Always authorize before validating a cached response, including after logout
    # or a household switch. Revalidation avoids downloading the photo again.
    validators = request.headers.get("if-none-match", "").split(",")
    if any(value.strip().removeprefix("W/") in {etag, "*"} for value in validators):
        return Response(status_code=304, headers=headers)
    content = tasting.memory_photo
    if size == "thumbnail":
        content = thumbnail_memory_photo(content)
    return Response(
        content,
        media_type="image/jpeg",
        headers=headers,
    )


@router.put(
    "/tasting-photos/{source}/{tasting_id}/location",
    response_model=MemoryPhotoLocationResponse,
)
def update_tasting_memory_photo_location(
    source: Literal["cellar", "external"],
    tasting_id: UUID,
    payload: MemoryPhotoLocationUpdate,
    db: Session = Depends(get_db),
    context: CurrentContext = Depends(require_memories_context),
) -> MemoryPhotoLocationResponse:
    """Correct or remove where a memory photo was taken, without uploading it again."""
    location = (
        {"latitude": payload.location.latitude, "longitude": payload.location.longitude}
        if payload.location
        else None
    )
    if source == "cellar":
        require_write_context(context)
        tasting = db.scalar(
            select(WineTastingEntry).where(
                WineTastingEntry.id == tasting_id,
                WineTastingEntry.household_id == context.household.id,
            )
        )
        wine = get_household_wine(db, context, tasting.wine_id) if tasting else None
    else:
        tasting = db.scalar(
            select(ExternalWineTasting).where(
                ExternalWineTasting.id == tasting_id,
                ExternalWineTasting.household_id == context.household.id,
                ExternalWineTasting.created_by_user_id == context.user.id,
            )
        )
        wine = None
    if tasting is None or not tasting.memory_photo_version:
        raise HTTPException(404, "Memory photo not found")
    tasting.memory_photo_location = location
    if wine is not None:
        # The wine keeps a copy of its tasting history for the wine detail.
        entries = normalize_tasting_history([dict(entry) for entry in (wine.tasting_history or [])])
        for entry in entries:
            if entry.get("id") == str(tasting_id):
                entry["memory_photo_location"] = location
        wine.tasting_history = entries
    db.commit()
    return MemoryPhotoLocationResponse(memory_photo_location=location)


@router.get("/tasting-archive", response_model=TastingArchivePageResponse)
def list_tasting_archive(
    q: str = Query(default=""),
    type: str = Query(default=""),
    status_filter: str = Query(default="", alias="status"),
    from_date: date | None = Query(default=None),
    to_date: date | None = Query(default=None),
    origin: Literal["", "cellar", "external"] = Query(default=""),
    photos_only: bool = Query(default=False),
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    db: Session = Depends(get_db),
    context: CurrentContext = Depends(get_current_context),
) -> TastingArchivePageResponse:
    if photos_only:
        require_memories_context(context)
    query = q.strip().lower()
    normalized_type = normalize_wine_type(type).lower()
    normalized_status = status_filter.strip().lower()
    filters = [WineTastingEntry.household_id == context.household.id]
    if from_date is not None:
        filters.append(WineTastingEntry.consumed_at >= from_date)
    if to_date is not None:
        filters.append(WineTastingEntry.consumed_at <= to_date)
    if normalized_type:
        filters.append(func.lower(Wine.type) == normalized_type)
    if normalized_status:
        filters.append(func.lower(Wine.status) == normalized_status)
    if query:
        like = f"%{query}%"
        filters.append(
            or_(
                func.lower(Wine.name).like(like),
                func.lower(Wine.producer).like(like),
                func.lower(Wine.vintage).like(like),
                func.lower(Wine.region).like(like),
                # Regions are stored in Italian: "Tuscany" also finds "Toscana".
                func.lower(Wine.region) == canonical_region(query).lower(),
                func.lower(Wine.appellation).like(like),
                func.lower(WineTastingEntry.note).like(like),
                func.lower(WineTastingEntry.occasion).like(like),
                func.lower(WineTastingEntry.pairing).like(like),
                func.lower(WineTastingEntry.companions).like(like),
            )
        )

    base = (
        select(WineTastingEntry, Wine)
        .join(Wine, Wine.id == WineTastingEntry.wine_id)
        .where(*filters)
    )
    archive_rows = db.execute(base).all()
    visible_archive_rows = [
        (entry, wine) for entry, wine in archive_rows if user_can_see_wine(context, wine)
    ]
    external_entries = list(
        db.scalars(
            select(ExternalWineTasting).where(
                ExternalWineTasting.household_id == context.household.id,
                ExternalWineTasting.created_by_user_id == context.user.id,
            )
        )
    )

    def external_matches(entry: ExternalWineTasting) -> bool:
        if from_date is not None and entry.consumed_at < from_date:
            return False
        if to_date is not None and entry.consumed_at > to_date:
            return False
        if normalized_type and normalize_wine_type(entry.type).lower() != normalized_type:
            return False
        # External tastings have no cellar status. They are intentionally
        # excluded when a cellar-status filter is active.
        if normalized_status:
            return False
        if not query:
            return True
        return (
            query
            in " ".join(
                [
                    entry.name,
                    entry.producer,
                    entry.vintage,
                    entry.region,
                    entry.appellation,
                    entry.note,
                    entry.occasion,
                    entry.pairing,
                    entry.companions,
                ]
            ).lower()
        )

    visible_external_entries = [entry for entry in external_entries if external_matches(entry)]
    if origin == "external":
        visible_archive_rows = []
    elif origin == "cellar":
        visible_external_entries = []
    archive_items = [tasting_archive_entry(entry, wine) for entry, wine in visible_archive_rows] + [
        external_tasting_archive_entry(entry) for entry in visible_external_entries
    ]
    if photos_only:
        archive_items = [entry for entry in archive_items if entry.memory_photo_url]
    archive_items.sort(
        key=lambda entry: (entry.consumed_at, entry.created_at, entry.tasting_id),
        reverse=True,
    )
    visible_items = archive_items[offset : offset + limit]
    can_write = context.membership.role in {"owner", "admin", "member"}
    for item in visible_items:
        if item.memory_photo_url:
            # External tastings are always the viewer's own.
            item.can_edit_location = can_write or item.source == "external_tasting"
    missing_photo_identities = {
        (normalize_photo_identity(item.wine_name), normalize_photo_identity(item.wine_producer))
        for item in visible_items
        if not item.wine_photo_thumbnail_url
        and item.wine_name.strip()
        and item.wine_producer.strip()
    }
    if missing_photo_identities:
        # These are shared catalog photos, independent of private cellar records.
        library_photos = db.scalars(
            select(WinePhotoLibraryEntry)
            .where(
                tuple_(
                    WinePhotoLibraryEntry.normalized_name,
                    WinePhotoLibraryEntry.normalized_producer,
                ).in_(sorted(missing_photo_identities))
            )
            .order_by(WinePhotoLibraryEntry.created_at.desc(), WinePhotoLibraryEntry.id.desc())
        )
        thumbnails: dict[tuple[str, str], str] = {}
        for photo in library_photos:
            identity = (photo.normalized_name, photo.normalized_producer)
            if identity not in thumbnails and library_photo_path(photo, "thumbnail").is_file():
                thumbnails[identity] = photo_suggestion_response(photo)["thumbnail_url"]
        for item in visible_items:
            if not item.wine_photo_thumbnail_url:
                identity = (
                    normalize_photo_identity(item.wine_name),
                    normalize_photo_identity(item.wine_producer),
                )
                item.wine_photo_thumbnail_url = thumbnails.get(identity, "")

    return TastingArchivePageResponse(
        total=len(archive_items),
        limit=limit,
        offset=offset,
        rated_count=sum(1 for entry in archive_items if entry.rating > 0),
        notes_count=sum(1 for entry in archive_items if entry.note),
        latest_consumed_at=archive_items[0].consumed_at if archive_items else None,
        profile=tasting_archive_profile(db, visible_archive_rows),
        items=visible_items,
    )


@router.get("/share-offers", response_model=list[WineShareOfferResponse])
def list_share_offers(
    db: Session = Depends(get_db),
    context: CurrentContext = Depends(get_current_context),
) -> list[WineShareOfferResponse]:
    offers = db.scalars(
        select(WineShareOffer)
        .where(
            WineShareOffer.recipient_user_id == context.user.id,
            WineShareOffer.status == "pending",
        )
        .order_by(WineShareOffer.created_at.desc()),
    )
    return [share_offer_response(db, offer) for offer in offers]


@router.get(
    "/{wine_id}/share-offer-recipients", response_model=list[WineShareOfferRecipientResponse]
)
def list_share_offer_recipients(
    wine_id: UUID,
    db: Session = Depends(get_db),
    context: CurrentContext = Depends(require_write_context),
) -> list[WineShareOfferRecipientResponse]:
    wine = get_household_wine(db, context, wine_id)
    owner_rows = normalize_owner_rows([dict(owner) for owner in (wine.owners or [])])
    owner_by_email = {
        str(owner.get("email") or "").strip().lower(): owner
        for owner in owner_rows
        if str(owner.get("email") or "").strip()
    }
    if not owner_by_email:
        return []
    original_sender_ids = set(
        db.scalars(
            select(WineShareOffer.created_by_user_id).where(
                WineShareOffer.recipient_wine_id == wine.id,
                WineShareOffer.status.in_(("accepted", "revocation_pending")),
            ),
        ),
    )
    existing_recipient_ids = set(
        db.scalars(
            select(WineShareOffer.recipient_user_id).where(
                WineShareOffer.wine_id == wine.id,
                WineShareOffer.status.in_(("pending", "accepted", "revocation_pending")),
            ),
        ),
    )
    users = db.scalars(select(User).where(User.email.in_(list(owner_by_email))))
    recipients: list[WineShareOfferRecipientResponse] = []
    for user in users:
        if (
            user.id == context.user.id
            or user.id in original_sender_ids
            or user.id in existing_recipient_ids
        ):
            continue
        owner = owner_by_email[user.email.lower()]
        recipients.append(
            WineShareOfferRecipientResponse(
                email=user.email,
                display_name=str(owner.get("name") or user.display_name or user.email),
                share_pct=Decimal(str(owner.get("share_pct") or 0)),
            ),
        )
    return sorted(recipients, key=lambda item: (item.display_name.lower(), item.email.lower()))


@router.get("/{wine_id}/share-offers", response_model=list[WineShareOfferResponse])
def list_outgoing_share_offers(
    wine_id: UUID,
    db: Session = Depends(get_db),
    context: CurrentContext = Depends(require_write_context),
) -> list[WineShareOfferResponse]:
    wine = get_household_wine(db, context, wine_id)
    offers = db.scalars(
        select(WineShareOffer)
        .where(
            WineShareOffer.wine_id == wine.id,
            WineShareOffer.created_by_user_id == context.user.id,
            WineShareOffer.status.in_(("pending", "accepted", "revocation_pending")),
        )
        .order_by(WineShareOffer.created_at.desc()),
    )
    return [share_offer_response(db, offer) for offer in offers]


@router.post(
    "/{wine_id}/share-offers",
    response_model=WineShareOfferResponse,
    status_code=status.HTTP_201_CREATED,
)
def create_share_offer(
    wine_id: UUID,
    payload: WineShareOfferCreate,
    db: Session = Depends(get_db),
    context: CurrentContext = Depends(require_write_context),
) -> WineShareOfferResponse:
    wine = get_household_wine(db, context, wine_id)
    recipient_email = payload.email.strip().lower()
    if recipient_email == context.user.email.lower():
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="Cannot share a wine with yourself"
        )
    recipient = db.scalar(select(User).where(User.email == recipient_email))
    if recipient is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="User must register before receiving a share offer",
        )
    original_sender = db.scalar(
        select(WineShareOffer.id).where(
            WineShareOffer.recipient_wine_id == wine.id,
            WineShareOffer.created_by_user_id == recipient.id,
            WineShareOffer.status.in_(("accepted", "revocation_pending")),
        ),
    )
    if original_sender is not None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Cannot send a received shared position back to its original sender",
        )

    offer = db.scalar(
        select(WineShareOffer).where(
            WineShareOffer.wine_id == wine.id,
            WineShareOffer.recipient_user_id == recipient.id,
            WineShareOffer.status == "pending",
        ),
    )
    if offer is None:
        offer = WineShareOffer(
            household_id=context.household.id,
            wine_id=wine.id,
            created_by_user_id=context.user.id,
            recipient_user_id=recipient.id,
            recipient_email=recipient.email,
        )
        db.add(offer)
    offer.share_pct = payload.share_pct
    offer.message = payload.message.strip()
    db.commit()
    db.refresh(offer)
    return share_offer_response(db, offer)


@router.post("/share-offers/{offer_id}/accept", response_model=WineResponse)
def accept_share_offer(
    offer_id: UUID,
    db: Session = Depends(get_db),
    context: CurrentContext = Depends(get_current_context),
) -> WineResponse:
    offer = db.scalar(
        select(WineShareOffer).where(
            WineShareOffer.id == offer_id,
            WineShareOffer.recipient_user_id == context.user.id,
            WineShareOffer.status == "pending",
        ),
    )
    if offer is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Share offer not found")
    wine = db.get(Wine, offer.wine_id)
    if wine is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Wine not found")
    sender = db.get(User, offer.created_by_user_id)
    target_household = user_personal_household(db, context.user.id) or context.household
    if not wine.owners:
        if sender is not None:
            upsert_owner_share(
                wine,
                sender.display_name or sender.email,
                sender.email,
                Decimal("100") - offer.share_pct,
            )
    upsert_owner_share(
        wine, context.user.display_name or context.user.email, context.user.email, offer.share_pct
    )
    ensure_free_tier_label_capacity(
        db, context, will_be_active=wine.quantity > 0, household_id=target_household.id
    )
    copied_wine = wine_copy_for_recipient(wine, target_household, context.user, offer.share_pct)
    db.add(copied_wine)
    db.flush()
    offer.recipient_wine_id = copied_wine.id
    record_wine_value_history(db, copied_wine, source="shared")
    offer.status = "accepted"
    offer.decided_at = datetime.now(UTC)
    if sender is not None:
        italian = (sender.locale or "it").lower().startswith("it")
        wine_label = " ".join(part for part in (wine.name, wine.vintage) if part).strip()
        recipient_name = context.user.display_name or context.user.email
        create_user_notification(
            db,
            sender,
            kind="share_offer_response",
            title="Condivisione accettata" if italian else "Shared position accepted",
            message=(
                f"{recipient_name} ha accettato la condivisione di {wine_label}."
                if italian
                else f"{recipient_name} accepted the shared position for {wine_label}."
            ),
            action_url=f"/cellar?wine_id={wine.id}",
            fingerprint=f"share-offer-response:{offer.id}:accepted",
        )
    db.commit()
    db.refresh(copied_wine)
    return wine_response(
        copied_wine,
        user_tag_names_by_wine(db, context, [copied_wine.id]).get(copied_wine.id),
        wine_value_history_by_wine(db, [copied_wine.id]).get(copied_wine.id),
    )


@router.post("/share-offers/{offer_id}/revoke", response_model=WineShareOfferResponse)
def request_share_offer_revocation(
    offer_id: UUID,
    db: Session = Depends(get_db),
    context: CurrentContext = Depends(require_write_context),
) -> WineShareOfferResponse:
    offer = db.scalar(
        select(WineShareOffer).where(
            WineShareOffer.id == offer_id,
            WineShareOffer.household_id == context.household.id,
            WineShareOffer.created_by_user_id == context.user.id,
            WineShareOffer.status == "accepted",
        ),
    )
    if offer is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Accepted share offer not found"
        )
    recipient = db.get(User, offer.recipient_user_id)
    if recipient is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Share recipient not found"
        )
    wine = db.get(Wine, offer.wine_id)
    wine_label = " ".join(
        part for part in ((wine.name if wine else "Wine"), (wine.vintage if wine else "")) if part
    ).strip()
    sender_label = context.user.display_name or context.user.email
    share_label = f"{offer.share_pct}% of {wine.quantity if wine else 0} bottles"
    if recipient.locale.lower().startswith("it"):
        title = f"Rimozione richiesta: {wine_label}"
        message = f"{sender_label} ({context.user.email}) chiede di rimuovere dalla tua cantina la posizione condivisa '{wine_label}' ({offer.share_pct}% di {wine.quantity if wine else 0} bottiglie). Approva per completare l'operazione."
    else:
        title = f"Removal requested: {wine_label}"
        message = f"{sender_label} ({context.user.email}) requests removal of the shared position '{wine_label}' ({share_label}) from your cellar. Approve to complete the operation."
    offer.status = "revocation_pending"
    create_user_notification(
        db,
        recipient,
        kind="share_revocation",
        title=title,
        message=message,
        action_url=f"/share-offer-revocation/{offer.id}",
        fingerprint=f"share-revocation:{offer.id}",
    )
    db.commit()
    db.refresh(offer)
    return share_offer_response(db, offer)


@router.post(
    "/share-offers/{offer_id}/revocation/{decision}", response_model=WineShareOfferResponse
)
def decide_share_offer_revocation(
    offer_id: UUID,
    decision: str,
    db: Session = Depends(get_db),
    context: CurrentContext = Depends(get_current_context),
) -> WineShareOfferResponse:
    if decision not in {"approve", "decline"}:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid revocation decision"
        )
    offer = db.scalar(
        select(WineShareOffer).where(
            WineShareOffer.id == offer_id,
            WineShareOffer.recipient_user_id == context.user.id,
            WineShareOffer.status == "revocation_pending",
        ),
    )
    if offer is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Share revocation request not found"
        )
    if decision == "approve":
        copied_wine = db.get(Wine, offer.recipient_wine_id) if offer.recipient_wine_id else None
        if copied_wine is not None:
            db.delete(copied_wine)
        offer.status = "revoked"
    else:
        offer.status = "accepted"
    offer.decided_at = datetime.now(UTC)
    notification = db.scalar(
        select(UserNotification).where(
            UserNotification.user_id == context.user.id,
            UserNotification.fingerprint == f"share-revocation:{offer.id}",
        ),
    )
    if notification is not None:
        notification.read_at = datetime.now(UTC)
    sender = db.get(User, offer.created_by_user_id)
    wine = db.get(Wine, offer.wine_id)
    if sender is not None:
        wine_label = " ".join(
            part
            for part in ((wine.name if wine else "Wine"), (wine.vintage if wine else ""))
            if part
        ).strip()
        if sender.locale.lower().startswith("it"):
            title = f"Revoca comproprietà: {wine_label}"
            message = (
                f"{context.user.display_name or context.user.email} ha approvato la rimozione della posizione condivisa. "
                "Il vino è stato rimosso dalla sua cantina."
                if decision == "approve"
                else f"{context.user.display_name or context.user.email} ha scelto di mantenere la posizione condivisa nella propria cantina."
            )
        else:
            title = f"Co-ownership revocation: {wine_label}"
            message = (
                f"{context.user.display_name or context.user.email} approved removal of the shared position. "
                "The wine was removed from their cellar."
                if decision == "approve"
                else f"{context.user.display_name or context.user.email} chose to keep the shared position in their cellar."
            )
        create_user_notification(
            db,
            sender,
            kind="share_revocation_result",
            title=title,
            message=message,
            action_url="/cellar",
            fingerprint=f"share-revocation-result:{offer.id}:{decision}",
        )
    db.commit()
    db.refresh(offer)
    return share_offer_response(db, offer)


@router.delete("/share-offers/{offer_id}", response_model=WineShareOfferResponse)
def cancel_share_offer(
    offer_id: UUID,
    db: Session = Depends(get_db),
    context: CurrentContext = Depends(require_write_context),
) -> WineShareOfferResponse:
    offer = db.scalar(
        select(WineShareOffer).where(
            WineShareOffer.id == offer_id,
            WineShareOffer.household_id == context.household.id,
            WineShareOffer.created_by_user_id == context.user.id,
            WineShareOffer.status == "pending",
        ),
    )
    if offer is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Pending share offer not found"
        )
    offer.status = "cancelled"
    offer.decided_at = datetime.now(UTC)
    db.commit()
    db.refresh(offer)
    return share_offer_response(db, offer)


@router.post("/share-offers/{offer_id}/decline", response_model=WineShareOfferResponse)
def decline_share_offer(
    offer_id: UUID,
    db: Session = Depends(get_db),
    context: CurrentContext = Depends(get_current_context),
) -> WineShareOfferResponse:
    offer = db.scalar(
        select(WineShareOffer).where(
            WineShareOffer.id == offer_id,
            WineShareOffer.recipient_user_id == context.user.id,
            WineShareOffer.status == "pending",
        ),
    )
    if offer is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Share offer not found")
    sender = db.get(User, offer.created_by_user_id)
    wine = db.get(Wine, offer.wine_id)
    offer.status = "declined"
    offer.decided_at = datetime.now(UTC)
    if sender is not None:
        italian = (sender.locale or "it").lower().startswith("it")
        wine_label = " ".join(
            part for part in (wine.name if wine else "", wine.vintage if wine else "") if part
        ).strip() or ("vino" if italian else "wine")
        recipient_name = context.user.display_name or context.user.email
        create_user_notification(
            db,
            sender,
            kind="share_offer_response",
            title="Condivisione rifiutata" if italian else "Shared position declined",
            message=(
                f"{recipient_name} ha rifiutato la condivisione di {wine_label}."
                if italian
                else f"{recipient_name} declined the shared position for {wine_label}."
            ),
            action_url=f"/cellar?wine_id={offer.wine_id}",
            fingerprint=f"share-offer-response:{offer.id}:declined",
        )
    db.commit()
    db.refresh(offer)
    return share_offer_response(db, offer)


@router.post("", response_model=WineResponse, status_code=status.HTTP_201_CREATED)
def create_wine(
    payload: WineCreate,
    db: Session = Depends(get_db),
    context: CurrentContext = Depends(require_write_context),
) -> WineResponse:
    data = payload.model_dump()
    data["merchant"] = get_or_create_merchant(db, context, str(data.get("merchant") or ""))
    ensure_free_tier_label_capacity(db, context, will_be_active=bool(data.get("quantity", 0)))
    data["drink_from"], data["drink_peak_from"], data["drink_peak_to"], data["drink_to"] = (
        normalized_drink_window(
            data.get("drink_from"),
            data.get("drink_peak_from"),
            data.get("drink_peak_to"),
            data.get("drink_to"),
        )
    )
    validate_drink_window(
        data["drink_from"], data["drink_peak_from"], data["drink_peak_to"], data["drink_to"]
    )
    if (
        context.household.operating_mode == "restaurant"
        and "pour_size_ml" not in payload.model_fields_set
    ):
        data["pour_size_ml"] = context.household.restaurant_default_pour_size_ml
    if (
        context.household.operating_mode == "restaurant"
        and "reorder_threshold" not in payload.model_fields_set
    ):
        data["reorder_threshold"] = context.household.restaurant_default_reorder_threshold
    if data.get("commercial_status") != "active":
        data["reorder_enabled"] = False
    tag_names = data.pop("tags", [])
    initial_stock_reference = data.pop("initial_stock_reference", "")
    data.pop("storage_allocations", None)
    initial_storage_allocations = payload.storage_allocations
    data["owners"] = normalize_owner_rows(data.get("owners", []))
    data["type"] = normalize_wine_type(data.get("type"))
    if data.get("scores"):
        data["scores_not_applicable"] = False
    if data.get("grapes"):
        data["grapes_not_applicable"] = False
    if data.get("current_value") is not None:
        data["value_not_found"] = False
    data = follow_merge_data(db, data)
    wine = Wine(
        household_id=context.household.id,
        created_by_user_id=context.user.id,
        **data,
    )
    db.add(wine)
    db.flush()
    if wine.quantity > 0:
        add_inbound_stock(
            db,
            wine,
            movement_type="initial_purchase",
            quantity=wine.quantity,
            occurred_on=wine.order_date or datetime.now(UTC).date(),
            unit_cost=wine.price,
            supplier=wine.merchant,
            reference=initial_stock_reference,
            note="Initial purchase",
            user_id=context.user.id,
            update_quantity=False,
            update_storage=not bool(initial_storage_allocations),
        )
        for allocation in initial_storage_allocations:
            add_to_storage(
                db,
                wine,
                allocation.quantity,
                location_id=allocation.location_id,
                bin_id=allocation.bin_id,
            )
    shared_features = hydrate_wine_from_shared(
        db, wine, locale=context.user.locale or "it", market_country=context.user.market_country
    )
    if "drink_window" in shared_features or wine.drink_to is None:
        apply_label_aging(db, wine)
    propose_wine_catalog_entry(db, wine)
    record_wine_value_history(db, wine, source="shared" if "value" in shared_features else "manual")
    set_user_wine_tags(db, context, wine, tag_names)
    if wine.rating > 0:
        record_user_wine_rating(db, user_id=context.user.id, wine=wine, rating=wine.rating)
    # Reuse a catalog/reference photo automatically when the user did not
    # upload a private bottle photo. The frontend can still replace it later.
    reuse_best_matching_photo(db, wine)
    db.commit()
    db.refresh(wine)
    return wine_response(
        wine,
        tag_names,
        wine_value_history_by_wine(db, [wine.id]).get(wine.id),
        storage_allocations=allocation_responses_by_wine(db, [wine.id]).get(wine.id, []),
    )


@router.get("/{wine_id}", response_model=WineResponse)
def get_wine(
    wine_id: UUID,
    db: Session = Depends(get_db),
    context: CurrentContext = Depends(get_current_context),
) -> WineResponse:
    wine = get_household_wine(db, context, wine_id)
    # A shared fact can be created after this record was added (for example when
    # an older cellar is migrated). Reconcile a missing window when the user
    # opens the wine, without adding any AI/provider call to the request.
    if not all(
        value is not None
        for value in (
            wine.drink_from,
            wine.drink_peak_from,
            wine.drink_peak_to,
            wine.drink_to,
        )
    ):
        hydrated = hydrate_wine_from_shared(
            db, wine, locale=context.user.locale or "it", market_country=context.user.market_country
        )
        if "drink_window" in hydrated:
            apply_label_aging(db, wine)
        if hydrated:
            db.commit()
            db.refresh(wine)
    return wine_response(
        wine,
        user_tag_names_by_wine(db, context, [wine.id]).get(wine.id),
        wine_value_history_by_wine(db, [wine.id]).get(wine.id),
        storage_allocations=allocation_responses_by_wine(db, [wine.id]).get(wine.id, []),
    )


@router.post("/photo/warmup", status_code=status.HTTP_204_NO_CONTENT)
def warm_wine_photo_ai(
    context: CurrentContext = Depends(require_wine_photo_write_context),
) -> Response:
    del context
    if not settings.wine_photo_ai_enabled:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="AI bottle photo processing is disabled",
        )
    warm_bottle_photo_worker(
        settings.wine_photo_ai_model,
        settings.wine_photo_ai_worker_idle_seconds,
    )
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/photo/process", response_class=Response)
async def process_wine_photo(
    source_image: UploadFile = File(...),
    context: CurrentContext = Depends(require_wine_photo_write_context),
) -> Response:
    del context
    if not settings.wine_photo_ai_enabled:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="AI bottle photo processing is disabled",
        )
    content = await source_image.read(settings.wine_photo_ai_max_input_bytes + 1)
    if len(content) > settings.wine_photo_ai_max_input_bytes:
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            detail="Bottle photo is too large",
        )
    if not content:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Bottle photo is empty",
        )
    try:
        processed = await run_in_threadpool(
            process_bottle_photo,
            content,
            settings.wine_photo_ai_model,
            settings.wine_photo_ai_timeout_seconds,
            settings.wine_photo_ai_worker_idle_seconds,
        )
    except InvalidBottlePhoto as error:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(error)) from error
    except BottlePhotoNotDetected as error:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=str(error),
        ) from error
    except BottlePhotoAiUnavailable as error:
        logger.exception("Bottle photo AI processing is unavailable")
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=str(error),
        ) from error
    return Response(
        content=processed,
        media_type="image/png",
        headers={
            "Cache-Control": "no-store",
            "X-Bottle-Segmentation": settings.wine_photo_ai_model,
        },
    )


def tasting_archive_profile(
    db: Session, rows: list[tuple[WineTastingEntry, Wine]]
) -> list[TastingArchiveProfileResponse]:
    histories = wine_value_history_by_wine(db, [wine.id for _, wine in rows])
    grouped: dict[tuple[str, str], dict[str, float | int]] = {}
    for entry, wine in rows:
        wine_type = normalize_wine_type(wine.type) or "Other"
        currency = (entry.currency_at_consumption or wine.currency or "CHF").upper()
        summary = grouped.setdefault(
            (wine_type, currency),
            {
                "count": 0,
                "purchase_total": 0.0,
                "comparable_purchase_total": 0.0,
                "market_value_total": 0.0,
                "comparable_count": 0,
            },
        )
        purchase = float(
            entry.purchase_price_at_consumption
            if entry.purchase_price_at_consumption is not None
            else wine.price or 0
        )
        market_value = entry.market_value_at_consumption
        if market_value is None:
            historical_values = [
                item
                for item in histories.get(wine.id, [])
                if item.recorded_at.date() <= entry.consumed_at
            ]
            if historical_values:
                market_value = historical_values[-1].value
        summary["count"] = int(summary["count"]) + 1
        summary["purchase_total"] = float(summary["purchase_total"]) + purchase
        if market_value is not None:
            summary["comparable_count"] = int(summary["comparable_count"]) + 1
            summary["comparable_purchase_total"] = (
                float(summary["comparable_purchase_total"]) + purchase
            )
            summary["market_value_total"] = float(summary["market_value_total"]) + float(
                market_value
            )

    return [
        TastingArchiveProfileResponse(
            wine_type=wine_type,
            currency=currency,
            count=int(summary["count"]),
            purchase_total=round(float(summary["purchase_total"]), 2),
            comparable_purchase_total=round(float(summary["comparable_purchase_total"]), 2),
            market_value_total=round(float(summary["market_value_total"]), 2),
            comparable_count=int(summary["comparable_count"]),
        )
        for (wine_type, currency), summary in sorted(grouped.items())
    ]


def photo_suggestion_response(photo: WinePhotoLibraryEntry) -> dict[str, str]:
    return {
        "source_wine_id": str(photo.id),
        "thumbnail_url": f"/api/v1/wines/photo/library/{photo.id}/thumbnail?v={photo.photo_version}",
        "detail_url": f"/api/v1/wines/photo/library/{photo.id}/detail?v={photo.photo_version}",
    }


@router.get("/photo/suggestions")
def suggest_wine_photos(
    name: str = Query(min_length=2, max_length=200),
    producer: str = Query(min_length=1, max_length=200),
    db: Session = Depends(get_db),
    context: CurrentContext = Depends(require_write_context),
) -> list[dict[str, str]]:
    normalized_name = normalize_photo_identity(name)
    normalized_producer = normalize_photo_identity(producer)
    if not normalized_name or not normalized_producer:
        return []
    library_photos = matching_reference_photos(db, name, producer)
    suggestions = [
        photo_suggestion_response(photo)
        for photo in library_photos
        if all(library_photo_path(photo, size).is_file() for size in PHOTO_SIZES)
    ]
    if suggestions:
        return suggestions
    wine = db.scalar(
        select(Wine)
        .where(
            Wine.household_id == context.household.id,
            Wine.photo_version != "",
            func.lower(func.trim(Wine.name)) == normalized_name,
            func.lower(func.trim(Wine.producer)) == normalized_producer,
        )
        .limit(1)
    )
    if wine is None or not all(wine_photo_path(wine, size).is_file() for size in PHOTO_SIZES):
        return []
    return [
        {
            "source_wine_id": str(wine.id),
            "thumbnail_url": f"/api/v1/wines/photo/library/{wine.id}/thumbnail?v={wine.photo_version}",
            "detail_url": f"/api/v1/wines/photo/library/{wine.id}/detail?v={wine.photo_version}",
        }
    ]


@router.get("/photo/suggestion")
def suggest_wine_photo(
    name: str = Query(min_length=2, max_length=200),
    producer: str = Query(min_length=1, max_length=200),
    db: Session = Depends(get_db),
    context: CurrentContext = Depends(require_write_context),
) -> dict[str, str] | None:
    """Backward-compatible single-photo endpoint for older clients."""
    suggestions = suggest_wine_photos(name, producer, db, context)
    if not suggestions:
        return None
    # Older clients identify a library photo by its originating wine UUID.
    # Keep that contract while new clients use the immutable library entry UUID.
    library_photo = db.get(WinePhotoLibraryEntry, UUID(suggestions[0]["source_wine_id"]))
    if library_photo is None or library_photo.source_wine_id is None:
        return suggestions[0]
    source_id = str(library_photo.source_wine_id)
    return {
        "source_wine_id": source_id,
        "thumbnail_url": f"/api/v1/wines/photo/library/{source_id}/thumbnail?v={library_photo.photo_version}",
        "detail_url": f"/api/v1/wines/photo/library/{source_id}/detail?v={library_photo.photo_version}",
    }


@router.get("/photo/library/{source_wine_id}/{size}", response_class=FileResponse)
def get_library_wine_photo(
    source_wine_id: UUID,
    size: str,
    db: Session = Depends(get_db),
    _: CurrentContext = Depends(get_current_context),
) -> FileResponse:
    if size not in PHOTO_SIZES:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Bottle photo not found")
    library_photo = db.get(WinePhotoLibraryEntry, source_wine_id)
    if library_photo is None:
        library_photo = db.scalar(
            select(WinePhotoLibraryEntry).where(
                WinePhotoLibraryEntry.source_wine_id == source_wine_id
            )
        )
    if library_photo is not None:
        path = library_photo_path(library_photo, size)
    else:
        source = db.get(Wine, source_wine_id)
        if source is None or not source.photo_version:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND, detail="Bottle photo not found"
            )
        path = wine_photo_path(source, size)
    if not path.is_file():
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Bottle photo not found")
    return FileResponse(
        path,
        media_type="image/png",
        headers={"Cache-Control": "private, max-age=31536000, immutable"},
    )


@router.put("/{wine_id}/photo", response_model=WineResponse)
async def upload_wine_photo(
    wine_id: UUID,
    thumbnail_image: UploadFile = File(...),
    detail_image: UploadFile = File(...),
    db: Session = Depends(get_db),
    context: CurrentContext = Depends(require_wine_photo_write_context),
) -> WineResponse:
    wine = get_household_wine(db, context, wine_id)
    thumbnail = await thumbnail_image.read(PHOTO_SIZES["thumbnail"][2] + 1)
    detail = await detail_image.read(PHOTO_SIZES["detail"][2] + 1)
    validate_processed_photo(thumbnail, "thumbnail")
    validate_processed_photo(detail, "detail")

    target_dir = wine_photo_path(wine, "detail").parent
    target_dir.mkdir(parents=True, exist_ok=True)
    pending = {"thumbnail": thumbnail, "detail": detail}
    temporary_paths: list[Path] = []
    try:
        for size, content in pending.items():
            temporary = wine_photo_path(wine, size).with_suffix(".tmp")
            temporary.write_bytes(content)
            temporary_paths.append(temporary)
        for size, temporary in zip(pending, temporary_paths, strict=True):
            temporary.replace(wine_photo_path(wine, size))
    finally:
        for temporary in temporary_paths:
            temporary.unlink(missing_ok=True)

    wine.photo_version = uuid.uuid4().hex
    archive_wine_photo(db, wine)
    db.commit()
    db.refresh(wine)
    return wine_response(
        wine,
        user_tag_names_by_wine(db, context, [wine.id]).get(wine.id),
        wine_value_history_by_wine(db, [wine.id]).get(wine.id),
    )


@router.post("/{wine_id}/photo/reuse/{source_wine_id}", response_model=WineResponse)
def reuse_wine_photo(
    wine_id: UUID,
    source_wine_id: UUID,
    db: Session = Depends(get_db),
    context: CurrentContext = Depends(require_write_context),
) -> WineResponse:
    wine = get_household_wine(db, context, wine_id)
    library_photo = db.get(WinePhotoLibraryEntry, source_wine_id)
    if library_photo is None:
        library_photo = db.scalar(
            select(WinePhotoLibraryEntry).where(
                WinePhotoLibraryEntry.source_wine_id == source_wine_id
            )
        )
    if library_photo is not None:
        try:
            copy_library_photo(library_photo, wine)
        except FileNotFoundError as error:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND, detail="Bottle photo not found"
            ) from error
    else:
        source = db.get(Wine, source_wine_id)
        if source is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND, detail="Bottle photo not found"
            )
        copy_wine_photo(source, wine)
        archive_wine_photo(db, source)
    archive_wine_photo(db, wine)
    db.commit()
    db.refresh(wine)
    return wine_response(
        wine,
        user_tag_names_by_wine(db, context, [wine.id]).get(wine.id),
        wine_value_history_by_wine(db, [wine.id]).get(wine.id),
    )


@router.get("/{wine_id}/photo/{size}", response_class=FileResponse)
def get_wine_photo(
    wine_id: UUID,
    size: str,
    db: Session = Depends(get_db),
    context: CurrentContext = Depends(get_current_context),
) -> FileResponse:
    if size not in PHOTO_SIZES:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Bottle photo not found")
    wine = get_household_wine(db, context, wine_id)
    path = wine_photo_path(wine, size)
    if not wine.photo_version or not path.is_file():
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Bottle photo not found")
    return FileResponse(
        path,
        media_type="image/png",
        headers={"Cache-Control": "private, max-age=31536000, immutable"},
    )


@router.delete("/{wine_id}/photo", response_model=WineResponse)
def delete_wine_photo(
    wine_id: UUID,
    db: Session = Depends(get_db),
    context: CurrentContext = Depends(require_wine_photo_write_context),
) -> WineResponse:
    wine = get_household_wine(db, context, wine_id)
    for size in PHOTO_SIZES:
        wine_photo_path(wine, size).unlink(missing_ok=True)
    wine.photo_version = ""
    db.commit()
    db.refresh(wine)
    return wine_response(
        wine,
        user_tag_names_by_wine(db, context, [wine.id]).get(wine.id),
        wine_value_history_by_wine(db, [wine.id]).get(wine.id),
    )


@router.patch("/{wine_id}", response_model=WineResponse)
def update_wine(
    wine_id: UUID,
    payload: WineUpdate,
    db: Session = Depends(get_db),
    context: CurrentContext = Depends(require_write_context),
) -> WineResponse:
    wine = get_household_wine(db, context, wine_id)
    previous_quantity = wine.quantity
    data = payload.model_dump(exclude_unset=True)
    if "merchant" in data:
        data["merchant"] = get_or_create_merchant(db, context, str(data["merchant"] or ""))
    if "quantity" in data:
        ensure_free_tier_label_capacity(
            db, context, wine=wine, will_be_active=int(data["quantity"] or 0) > 0
        )
    window_fields = ("drink_from", "drink_peak_from", "drink_peak_to", "drink_to")
    effective_window = normalized_drink_window(
        data.get("drink_from", wine.drink_from),
        data.get("drink_peak_from", wine.drink_peak_from),
        data.get("drink_peak_to", wine.drink_peak_to),
        data.get("drink_to", wine.drink_to),
    )
    validate_drink_window(*effective_window)
    if any(field in data for field in window_fields):
        data.update(dict(zip(window_fields, effective_window, strict=True)))
    effective_commercial_status = data.get("commercial_status", wine.commercial_status)
    if effective_commercial_status != "active":
        data["reorder_enabled"] = False
    if wine.open_bottle_ml and "quantity" in data and int(data["quantity"] or 0) < 1:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Close the open bottle before setting stock to zero",
        )
    tag_names = data.pop("tags", None)
    if "en_primeur" in data and data["en_primeur"] is None:
        data.pop("en_primeur")
    if "type" in data:
        data["type"] = normalize_wine_type(data.get("type"))
    if data.get("scores"):
        data["scores_not_applicable"] = False
    if data.get("grapes"):
        data["grapes_not_applicable"] = False
    if data.get("current_value") is not None:
        data["value_not_found"] = False
    identity_fields = {"name", "producer", "vintage"}
    identity_changed = any(
        field in data and getattr(wine, field) != data[field] for field in identity_fields
    )
    changed_fields = {
        field
        for field, value in data.items()
        if field
        in {
            "ai_notes",
            "drink_from",
            "drink_peak_from",
            "drink_peak_to",
            "drink_to",
            "drink_window_notes",
            "current_value",
            "currency",
            "ai_value_notes",
            "grapes",
            "grapes_source_url",
            "grapes_source_title",
            "scores",
        }
        and getattr(wine, field) != value
    }
    old_value = wine.current_value
    old_currency = wine.currency
    for field, value in data.items():
        if field == "owners":
            value = normalize_owner_rows(value or [])
        setattr(wine, field, value)
    if "rating" in data:
        record_user_wine_rating(
            db, user_id=context.user.id, wine=wine, rating=float(data["rating"] or 0)
        )
    if context.household.operating_mode == "restaurant" and "quantity" in data:
        reconcile_direct_quantity_change(
            db,
            wine,
            previous_quantity=previous_quantity,
            user_id=context.user.id,
        )
    elif "quantity" in data:
        align_lots_to_quantity(
            db,
            wine,
            previous_quantity=previous_quantity,
            user_id=context.user.id,
        )
    if "quantity" in data:
        sync_storage_to_wine_quantity(db, wine)
    if "current_value" in data and "ai_value_estimated_at" not in data:
        wine.ai_value_estimated_at = None
        wine.ai_value_market_country = ""
    if identity_changed:
        follow_merge(db, wine)
        wine.shared_data_features = []
        wine.shared_data_updated_at = None
        resolve_shared_identity(db, wine, create=False)
    local_feature_fields = {
        "notes": {"ai_notes"},
        "drink_window": {
            "drink_from",
            "drink_peak_from",
            "drink_peak_to",
            "drink_to",
            "drink_window_notes",
        },
        "value": {"current_value", "currency", "ai_value_notes"},
        "grapes": {"grapes", "grapes_source_url", "grapes_source_title"},
        "scores": {"scores"},
    }
    for feature, fields in local_feature_fields.items():
        if fields.intersection(changed_fields):
            mark_local_feature(wine, feature)
    if identity_changed and "drink_window" in hydrate_wine_from_shared(
        db, wine, locale=context.user.locale or "it", market_country=context.user.market_country
    ):
        apply_label_aging(db, wine)
    if (
        "current_value" in data
        and wine.current_value is not None
        and (old_value != wine.current_value or old_currency != wine.currency)
    ):
        record_wine_value_history(db, wine, source="manual")
    if tag_names is not None:
        set_user_wine_tags(db, context, wine, tag_names)
    propose_wine_catalog_entry(db, wine)
    db.commit()
    db.refresh(wine)
    return wine_response(
        wine,
        tag_names
        if tag_names is not None
        else user_tag_names_by_wine(db, context, [wine.id]).get(wine.id),
        wine_value_history_by_wine(db, [wine.id]).get(wine.id),
        storage_allocations=allocation_responses_by_wine(db, [wine.id]).get(wine.id, []),
    )


@router.post("/{wine_id}/consume", response_model=WineResponse)
def consume_wine_bottle(
    wine_id: UUID,
    payload: WineConsume,
    db: Session = Depends(get_db),
    context: CurrentContext = Depends(require_write_context),
) -> WineResponse:
    wine = get_household_wine(db, context, wine_id)
    if payload.quantity > wine.quantity:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Not enough bottles left to consume",
        )
    photo = process_memory_photo(payload.memory_photo)
    try:
        for _ in range(payload.quantity):
            record_wine_consumption(
                db,
                wine,
                consumed_at=payload.consumed_at or datetime.now(UTC).date(),
                note=payload.note,
                rating=payload.tasting_rating,
                enjoyment=payload.tasting_enjoyment,
                occasion=payload.tasting_occasion,
                pairing=payload.tasting_pairing,
                companions=payload.tasting_companions,
                perceived=payload.tasting_perceived,
                created_by_user_id=context.user.id,
                storage_allocation_id=payload.storage_allocation_id,
                memory_photo=photo,
                memory_photo_location=extract_photo_location(payload.memory_photo),
            )
    except NoBottlesAvailableError as error:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(error)) from error

    # Tasting remains synchronous and inexpensive: it only marks missing shared data and
    # rebuilds this user's private cache. It never invokes AI.
    if payload.tasting_rating > 0 or payload.tasting_enjoyment:
        mark_wine_for_sensory_enrichment(db, wine)
        rebuild_user_taste_profile(db, household_id=context.household.id, user_id=context.user.id)

    db.commit()
    db.refresh(wine)
    return wine_response(
        wine,
        user_tag_names_by_wine(db, context, [wine.id]).get(wine.id),
        wine_value_history_by_wine(db, [wine.id]).get(wine.id),
        storage_allocations=allocation_responses_by_wine(db, [wine.id]).get(wine.id, []),
    )


@router.patch("/{wine_id}/tastings/{tasting_id}", response_model=WineResponse)
def update_wine_tasting_entry(
    wine_id: UUID,
    tasting_id: UUID,
    payload: WineTastingEntryUpdate,
    db: Session = Depends(get_db),
    context: CurrentContext = Depends(require_write_context),
) -> WineResponse:
    wine = get_household_wine(db, context, wine_id)
    entries, index = tasting_entry_index(wine, tasting_id)
    photo = process_memory_photo(payload.memory_photo) if payload.memory_photo is not None else None
    current_entry = entries[index]
    entries[index] = {
        **current_entry,
        "consumed_at": payload.consumed_at.isoformat(),
        "note": payload.note.strip(),
        "rating": payload.tasting_rating,
        "enjoyment": payload.tasting_enjoyment,
        "occasion": payload.tasting_occasion.strip(),
        "pairing": payload.tasting_pairing.strip(),
        "companions": payload.tasting_companions.strip(),
    }
    # Older clients do not send the perceived traits: they keep what was recorded.
    if "tasting_perceived" in payload.model_fields_set:
        entries[index]["perceived"] = clean_perceived(payload.tasting_perceived)
    wine.tasting_history = normalize_tasting_history(entries)
    tasting = db.scalar(
        select(WineTastingEntry).where(
            WineTastingEntry.id == tasting_id,
            WineTastingEntry.wine_id == wine.id,
            WineTastingEntry.household_id == context.household.id,
        )
    )
    if tasting is not None:
        if payload.memory_photo is not None:
            tasting.memory_photo_location = extract_photo_location(payload.memory_photo)
            entries[index]["memory_photo_location"] = tasting.memory_photo_location
            tasting.memory_photo = photo
            tasting.memory_photo_version = uuid.uuid4().hex if photo else ""
            entries[index]["memory_photo_url"] = memory_photo_url(
                "cellar", tasting.id, tasting.memory_photo_version
            )
            wine.tasting_history = normalize_tasting_history(entries)
        tasting.consumed_at = payload.consumed_at
        tasting.note = payload.note.strip()
        tasting.rating = payload.tasting_rating
        tasting.enjoyment = payload.tasting_enjoyment
        tasting.occasion = payload.tasting_occasion.strip()
        tasting.pairing = payload.tasting_pairing.strip()
        tasting.companions = payload.tasting_companions.strip()
        if "tasting_perceived" in payload.model_fields_set:
            tasting.perceived = clean_perceived(payload.tasting_perceived) or None
        if tasting.created_by_user_id:
            if payload.tasting_rating > 0 or payload.tasting_enjoyment:
                mark_wine_for_sensory_enrichment(db, wine)
            rebuild_user_taste_profile(
                db,
                household_id=context.household.id,
                user_id=tasting.created_by_user_id,
            )

    db.commit()
    db.refresh(wine)
    return wine_response(
        wine,
        user_tag_names_by_wine(db, context, [wine.id]).get(wine.id),
        wine_value_history_by_wine(db, [wine.id]).get(wine.id),
    )


@router.post("/{wine_id}/tastings/{tasting_id}/rating", response_model=WineResponse)
def rate_wine_tasting_entry(
    wine_id: UUID,
    tasting_id: UUID,
    payload: WineTastingRatingUpdate,
    db: Session = Depends(get_db),
    context: CurrentContext = Depends(require_write_context),
) -> WineResponse:
    """Give stars to one of the user's own tastings, keeping every other field."""
    wine = get_household_wine(db, context, wine_id)
    tasting = db.scalar(
        select(WineTastingEntry).where(
            WineTastingEntry.id == tasting_id,
            WineTastingEntry.wine_id == wine.id,
            WineTastingEntry.household_id == context.household.id,
        )
    )
    if tasting is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Tasting not found")
    # Another member's rating shapes their taste profile, not this user's.
    if tasting.created_by_user_id != context.user.id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN, detail="Only your own tastings can be rated"
        )
    # The tasting row feeds the taste profile; the copy in the wine's history is
    # updated too when present, but its absence must not lose the rating.
    entries = normalize_tasting_history([dict(entry) for entry in (wine.tasting_history or [])])
    for index, entry in enumerate(entries):
        if entry.get("id") == str(tasting_id):
            entries[index] = {**entry, "rating": payload.rating}
            wine.tasting_history = normalize_tasting_history(entries)
            break
    tasting.rating = payload.rating
    mark_wine_for_sensory_enrichment(db, wine)
    rebuild_user_taste_profile(db, household_id=context.household.id, user_id=context.user.id)
    db.commit()
    db.refresh(wine)
    return wine_response(
        wine,
        user_tag_names_by_wine(db, context, [wine.id]).get(wine.id),
        wine_value_history_by_wine(db, [wine.id]).get(wine.id),
    )


@router.delete("/{wine_id}/tastings/{tasting_id}", response_model=WineResponse)
def delete_wine_tasting_entry(
    wine_id: UUID,
    tasting_id: UUID,
    db: Session = Depends(get_db),
    context: CurrentContext = Depends(require_write_context),
) -> WineResponse:
    wine = get_household_wine(db, context, wine_id)
    entries, index = tasting_entry_index(wine, tasting_id)
    entries.pop(index)
    wine.tasting_history = normalize_tasting_history(entries)
    tasting = db.scalar(
        select(WineTastingEntry).where(
            WineTastingEntry.id == tasting_id,
            WineTastingEntry.wine_id == wine.id,
            WineTastingEntry.household_id == context.household.id,
        )
    )
    if tasting is not None:
        tasting_user_id = tasting.created_by_user_id
        db.delete(tasting)
        if tasting_user_id:
            rebuild_user_taste_profile(
                db, household_id=context.household.id, user_id=tasting_user_id
            )

    db.commit()
    db.refresh(wine)
    return wine_response(
        wine,
        user_tag_names_by_wine(db, context, [wine.id]).get(wine.id),
        wine_value_history_by_wine(db, [wine.id]).get(wine.id),
    )


@router.get("/{wine_id}/label-aging", response_model=LabelAgingResponse | None)
def get_wine_label_aging(
    wine_id: UUID,
    db: Session = Depends(get_db),
    context: CurrentContext = Depends(get_current_context),
) -> LabelAgingResponse | None:
    wine = get_household_wine(db, context, wine_id)
    profile = get_label_aging(db, context.household.id, wine)
    if profile is None:
        return None
    return LabelAgingResponse(peak_years=profile.peak_years, end_years=profile.end_years)


@router.put("/{wine_id}/label-aging", response_model=LabelAgingResult)
def set_wine_label_aging(
    wine_id: UUID,
    payload: LabelAgingUpdate,
    db: Session = Depends(get_db),
    context: CurrentContext = Depends(require_write_context),
) -> LabelAgingResult:
    wine = get_household_wine(db, context, wine_id)
    if vintage_year(wine) is None:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="The wine needs a vintage year",
        )
    profile = get_label_aging(db, context.household.id, wine) if payload.save_label else None
    if payload.save_label:
        keys = label_keys(wine)
        if keys is None:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail="The wine needs a producer and a name",
            )
        if profile is None:
            profile = LabelAgingProfile(
                household_id=context.household.id, producer_key=keys[0], name_key=keys[1]
            )
            db.add(profile)
        profile.peak_years = payload.peak_years
        profile.end_years = payload.end_years
        profile.updated_by_user_id = context.user.id
        profile.updated_at = datetime.now(UTC)
        targets = wines_of_label(db, context.household.id, wine)
    else:
        targets = [wine]
    changed = [
        target
        for target in targets
        if user_can_see_wine(context, target)
        and apply_aging_years(target, payload.peak_years, payload.end_years)
    ]
    for target in changed:
        mark_local_feature(target, "drink_window")
    db.commit()
    ids = [target.id for target in changed]
    tags = user_tag_names_by_wine(db, context, ids)
    history = wine_value_history_by_wine(db, ids)
    allocations = allocation_responses_by_wine(db, ids)
    for target in changed:
        db.refresh(target)
    return LabelAgingResult(
        label_aging=(
            LabelAgingResponse(peak_years=profile.peak_years, end_years=profile.end_years)
            if profile is not None
            else None
        ),
        wines=[
            wine_response(
                target,
                tags.get(target.id),
                history.get(target.id),
                storage_allocations=allocations.get(target.id, []),
            )
            for target in changed
        ],
    )


@router.delete("/{wine_id}/label-aging", status_code=status.HTTP_204_NO_CONTENT)
def delete_wine_label_aging(
    wine_id: UUID,
    db: Session = Depends(get_db),
    context: CurrentContext = Depends(require_write_context),
) -> Response:
    wine = get_household_wine(db, context, wine_id)
    profile = get_label_aging(db, context.household.id, wine)
    if profile is not None:
        db.delete(profile)
        db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.delete("/{wine_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_wine(
    wine_id: UUID,
    db: Session = Depends(get_db),
    context: CurrentContext = Depends(require_admin_context),
) -> Response:
    wine = get_household_wine(db, context, wine_id)
    archive_wine_photo(db, wine)
    for size in PHOTO_SIZES:
        wine_photo_path(wine, size).unlink(missing_ok=True)
    db.delete(wine)
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
