"""Vinaris admins publish offers for any wine on the market, and moderate every offer.

Curated offers belong to no household: they are shared with the chosen market like
community offers and labeled as selected by Vinaris.
"""

from datetime import UTC, date, datetime, timedelta
from types import SimpleNamespace
from uuid import UUID

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query, Response, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.api.deps import CurrentContext, require_app_admin_context
from app.core.wine_types import normalize_wine_type
from app.db.session import get_db
from app.models import (
    OfferMailMessage,
    SensoryBatchRun,
    SharedWineIdentity,
    SharedWineOffer,
    WineCatalogEntry,
    WineSensoryProfile,
)
from app.schemas.catalog_completion import CatalogCompletionStart
from app.schemas.wine_offer import (
    AdminOfferItem,
    AdminOfferUpdate,
    CuratedOfferBatch,
    CuratedOfferExtraction,
    CuratedOfferRow,
    OfferEnrichmentStatus,
    OfferSensoryProgress,
    OfferSensoryResult,
    WineOfferExtractRequest,
)
from app.services.shared_wine_data import normalize_format
from app.services.wine_offer_extraction import clean_curated_list, curated_list_schema
from app.services.wine_offers import MAX_VALIDITY_DAYS, offer_payload, wishlist_identity

router = APIRouter(prefix="/admin/wine-offers")


@router.post("/extract", response_model=CuratedOfferExtraction)
def extract_curated_offers(
    payload: WineOfferExtractRequest,
    db: Session = Depends(get_db),
    context: CurrentContext = Depends(require_app_admin_context),
) -> CuratedOfferExtraction:
    """Read a merchant's list for review. Nothing is published here."""
    from app.api.routes.ai import (
        create_ai_response,
        get_or_create_user_ai_settings,
        record_ai_audit,
    )
    from app.core.config import settings
    from app.prompts.wine_offer import curated_offer_list_prompt
    from app.services.openai_client import parse_json_response

    today = date.today()
    prompt = curated_offer_list_prompt(
        locale=payload.locale, today=today.isoformat(), offer_text=payload.text.strip()
    )
    response, provider = create_ai_response(
        db,
        context,
        get_or_create_user_ai_settings(db, context),
        model=settings.openai_economy_model,
        system_prompt=prompt.system,
        user_prompt=prompt.user,
        json_schema=curated_list_schema(),
        task_type="structured_extraction",
        app_funded=True,
        max_output_tokens=8000,
        timeout_seconds=90,
    )
    try:
        if response.incomplete:
            raise ValueError("Incomplete list")
        raw = parse_json_response(response.text)
        if not isinstance(raw, dict):
            raise ValueError("Not an object")
    except (ValueError, HTTPException) as exc:
        db.commit()
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            "The list could not be read. Paste a shorter or clearer text.",
        ) from exc
    result = clean_curated_list(
        raw, source_text=payload.text, today=today, max_days=MAX_VALIDITY_DAYS
    )
    record_ai_audit(
        db,
        context,
        entity_type="household",
        entity_id=context.household.id,
        feature=f"{prompt.id}@{prompt.version}",
        model=response.model or settings.openai_economy_model,
        summary=f"Merchant offer list read for review: {len(result.rows)} wines",
        usage=response.usage,
        provider_source=provider,
    )
    db.commit()
    return result


@router.post("", status_code=status.HTTP_201_CREATED)
def publish_curated_offers(
    payload: CuratedOfferBatch,
    db: Session = Depends(get_db),
    context: CurrentContext = Depends(require_app_admin_context),
) -> dict:
    today = date.today()
    merchant = " ".join(payload.merchant_name.split())
    for index, row in enumerate(payload.rows):
        if not today <= row.valid_until <= today + timedelta(days=MAX_VALIDITY_DAYS):
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_ENTITY,
                f"Row {index + 1}: the end date must be within {MAX_VALIDITY_DAYS} days",
            )
    now = datetime.now(UTC)
    created = 0
    for row in payload.rows:
        wine = SimpleNamespace(
            name=row.name.strip(), producer=row.producer.strip(), vintage=row.vintage.strip()
        )
        identity = wishlist_identity(db, wine, create=True)
        if identity is None:
            continue
        add_to_catalog(db, row)
        format_key = normalize_format(row.format)
        currency = row.currency.upper()
        # Publishing the same merchant's list again updates its current offers.
        offer = db.scalar(
            select(SharedWineOffer).where(
                SharedWineOffer.identity_id == identity.id,
                SharedWineOffer.source == "curated",
                SharedWineOffer.market_country == payload.market_country,
                SharedWineOffer.merchant_name == merchant,
                SharedWineOffer.format_key == format_key,
                SharedWineOffer.currency == currency,
                SharedWineOffer.sold_out_at.is_(None),
                SharedWineOffer.valid_until >= today,
            )
        )
        if offer is None:
            offer = SharedWineOffer(
                identity_id=identity.id,
                format_key=format_key,
                currency=currency,
                market_country=payload.market_country,
                merchant_name=merchant,
                source="curated",
                visibility="shared",
                household_id=None,
                created_by_user_id=context.user.id,
                created_at=now,
            )
            db.add(offer)
        offer.price = row.price
        offer.url = row.url
        offer.valid_until = row.valid_until
        offer.vat_included = row.vat_included
        offer.special = payload.special
        offer.format_label = row.format.strip()
        offer.wine_type = normalize_wine_type(row.type) if row.type.strip() else ""
        offer.region = row.region.strip()
        offer.appellation = row.appellation.strip()
        offer.country = row.country.strip()
        offer.updated_at = now
        created += 1
    if payload.inbox_message_id is not None:
        from app.api.routes.admin_offer_mail import close_message

        message = db.get(OfferMailMessage, payload.inbox_message_id)
        if message is not None:
            close_message(message, context, "published")
    db.commit()
    return {"published": created}


@router.get("", response_model=list[AdminOfferItem])
def list_offers_for_moderation(
    include_expired: bool = Query(default=False),
    db: Session = Depends(get_db),
    context: CurrentContext = Depends(require_app_admin_context),
) -> list[dict]:
    """Every shared offer, newest first: curated and from the community."""
    query = (
        select(SharedWineOffer, SharedWineIdentity)
        .join(SharedWineIdentity, SharedWineIdentity.id == SharedWineOffer.identity_id)
        .where(SharedWineOffer.visibility == "shared")
        .order_by(SharedWineOffer.created_at.desc())
        .limit(300)
    )
    if not include_expired:
        query = query.where(
            SharedWineOffer.valid_until >= date.today(), SharedWineOffer.sold_out_at.is_(None)
        )
    return [_admin_item(offer, identity, context) for offer, identity in db.execute(query).all()]


def _admin_item(
    offer: SharedWineOffer, identity: SharedWineIdentity, context: CurrentContext
) -> dict:
    return {
        **offer_payload(offer, context, reveal_merchant=True),
        "name": identity.name,
        "producer": identity.producer,
        "vintage": identity.vintage,
        "format": offer.format_label,
        "source": offer.source,
        "sold_out": offer.sold_out_at is not None,
    }


@router.patch("/{offer_id}", response_model=AdminOfferItem)
def update_offer(
    offer_id: UUID,
    payload: AdminOfferUpdate,
    db: Session = Depends(get_db),
    context: CurrentContext = Depends(require_app_admin_context),
) -> dict:
    """Correct an offer already on the market: price, merchant, link, dates, VAT, special.

    The wine itself is not changed here: a different wine is a different offer.
    """
    offer = db.get(SharedWineOffer, offer_id)
    if offer is None or offer.visibility != "shared":
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Offer not found")
    changes = payload.model_dump(exclude_unset=True)
    for name in ("price", "currency", "market_country", "merchant_name", "url", "valid_until"):
        if changes.get(name) is None and name in changes:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, f"{name} cannot be empty")
    today = date.today()
    if "valid_until" in changes and not (
        today <= changes["valid_until"] <= today + timedelta(days=MAX_VALIDITY_DAYS)
    ):
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            f"The end date must be within {MAX_VALIDITY_DAYS} days",
        )
    if changes.get("special") and offer.source != "curated":
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_ENTITY, "Only Vinaris offers can be special"
        )
    if "special" in changes and changes["special"] is None:
        changes.pop("special")
    for name, value in changes.items():
        setattr(offer, name, value)
    offer.updated_at = datetime.now(UTC)
    db.commit()
    identity = db.get(SharedWineIdentity, offer.identity_id)
    if identity is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Offer not found")
    return _admin_item(offer, identity, context)


@router.delete("/{offer_id}", status_code=status.HTTP_204_NO_CONTENT)
def remove_offer(
    offer_id: UUID,
    db: Session = Depends(get_db),
    context: CurrentContext = Depends(require_app_admin_context),
) -> Response:
    offer = db.get(SharedWineOffer, offer_id)
    if offer is None or offer.visibility != "shared":
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Offer not found")
    db.delete(offer)
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


def add_to_catalog(db: Session, row: CuratedOfferRow) -> WineCatalogEntry | None:
    """The wine of a published offer joins the shared catalog, approved by the publishing admin.

    Facts the catalog lacks (grapes, country) are researched later by the completion batch.
    """
    from app.api.routes.catalog import ensure_catalog_entry_for_wine_data

    entry = ensure_catalog_entry_for_wine_data(
        db,
        {
            "name": row.name.strip(),
            "producer": row.producer.strip(),
            "region": row.region,
            "appellation": row.appellation,
            "type": row.type,
            "format": row.format,
            "country": row.country,
        },
        source="curated_offer",
    )
    if entry is not None and not entry.is_active and entry.source == "curated_offer":
        entry.is_active = True
    return entry


def _offer_wines(db: Session) -> list[SharedWineIdentity]:
    """The wines of every current shared offer."""
    return list(
        db.scalars(
            select(SharedWineIdentity)
            .where(
                SharedWineIdentity.id.in_(
                    select(SharedWineOffer.identity_id).where(
                        SharedWineOffer.visibility == "shared",
                        SharedWineOffer.valid_until >= date.today(),
                        SharedWineOffer.sold_out_at.is_(None),
                    )
                )
            )
            .order_by(SharedWineIdentity.producer, SharedWineIdentity.name)
        )
    )


def _catalog_entries(db: Session, wines: list[SharedWineIdentity]) -> list[WineCatalogEntry]:
    from app.services.catalog_sync import matching_catalog_entries

    entries: dict = {}
    for wine in wines:
        for entry in matching_catalog_entries(db, wine.name, wine.producer):
            entries[entry.id] = entry
    return list(entries.values())


def _without_profile(db: Session, wines: list[SharedWineIdentity]) -> list[SharedWineIdentity]:
    ready = set(
        db.scalars(
            select(WineSensoryProfile.identity_id).where(
                WineSensoryProfile.identity_id.in_([wine.id for wine in wines]),
                (WineSensoryProfile.validated.is_(True))
                | (WineSensoryProfile.generation_status == "available"),
            )
        )
    )
    return [wine for wine in wines if wine.id not in ready]


@router.get("/enrichment", response_model=OfferEnrichmentStatus)
def offer_enrichment_status(
    db: Session = Depends(get_db),
    context: CurrentContext = Depends(require_app_admin_context),
) -> OfferEnrichmentStatus:
    """What the shared catalog still lacks about the wines on offer."""
    from app.services import catalog_completion

    wines = _offer_wines(db)
    entries = _catalog_entries(db, wines)
    missing_facts = [
        entry for entry in entries if not entry.grapes_text.strip() or not entry.country.strip()
    ]
    job = catalog_completion.completion_status(db).job
    return OfferEnrichmentStatus(
        wines=len(wines),
        in_catalog=len(entries),
        missing_grapes_or_country=len(missing_facts),
        missing_sensory_profile=len(_without_profile(db, wines)),
        completion_running=bool(job and job.status == "running"),
        completion=job,
        sensory=_sensory_progress(db, context),
    )


SENSORY_RECENT = 6


def _sensory_progress(db: Session, context: CurrentContext) -> OfferSensoryProgress | None:
    """The latest catalog sensory batch of this household: counts, the wine in progress, and
    whether the last few wines it went through now have a profile."""
    from app.services.sensory_batch_jobs import expire_interrupted

    run = db.scalar(
        select(SensoryBatchRun)
        .where(
            SensoryBatchRun.household_id == context.household.id,
            SensoryBatchRun.scope == "catalog",
        )
        .order_by(SensoryBatchRun.created_at.desc())
        .limit(1)
    )
    if run is None:
        return None
    expire_interrupted(run)
    targets = [UUID(target["identity_id"]) for target in run.targets or []]
    done = targets[: run.processed][-SENSORY_RECENT:]
    running = run.status in {"queued", "running"}
    now = targets[run.processed] if running and run.processed < len(targets) else None
    wanted = [*done, *([now] if now else [])]
    wines = {
        wine.id: wine
        for wine in db.scalars(select(SharedWineIdentity).where(SharedWineIdentity.id.in_(wanted)))
    }
    profiled = set(
        db.scalars(
            select(WineSensoryProfile.identity_id).where(
                WineSensoryProfile.identity_id.in_(done),
                (WineSensoryProfile.validated.is_(True))
                | (WineSensoryProfile.generation_status == "available"),
            )
        )
    )

    def label(identity_id: UUID) -> str:
        wine = wines.get(identity_id)
        return " ".join(part for part in (wine.producer, wine.name) if part) if wine else ""

    return OfferSensoryProgress(
        status=run.status,  # type: ignore[arg-type]
        issue=run.issue,
        total=run.total,
        processed=run.processed,
        resolved=run.resolved,
        skipped=run.skipped,
        failed=run.failed,
        current=label(now) if now else "",
        recent=[
            OfferSensoryResult(
                name=wines[item].name, producer=wines[item].producer, profiled=item in profiled
            )
            for item in reversed(done)
            if item in wines
        ],
    )


@router.post("/enrichment/catalog", status_code=status.HTTP_202_ACCEPTED)
def complete_offer_wines(
    payload: CatalogCompletionStart,
    db: Session = Depends(get_db),
    context: CurrentContext = Depends(require_app_admin_context),
) -> dict:
    """Research grapes and country of the offer wines, with the catalog completion batch."""
    from app.services import catalog_completion

    entries = _catalog_entries(db, _offer_wines(db))
    catalog_completion.start(
        db,
        household_id=context.household.id,
        user_id=context.user.id,
        session_id=context.session.id,
        locale=context.user.locale,
        limit=payload.limit,
        budget_usd=payload.budget_usd,
        retry_not_found=payload.retry_not_found,
        only_entry_ids=[entry.id for entry in entries],
    )
    return {"started": True}


@router.post("/enrichment/sensory", status_code=status.HTTP_202_ACCEPTED)
def profile_offer_wines(
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    context: CurrentContext = Depends(require_app_admin_context),
) -> dict:
    """Estimate the sensory profile of offer wines that have none, for everyone's affinity."""
    from app.services.sensory_batch_jobs import start_identity_batch

    missing = _without_profile(db, _offer_wines(db))
    run = start_identity_batch(db, context, [wine.id for wine in missing], background_tasks)
    return {"run_id": str(run.id), "total": run.total}
