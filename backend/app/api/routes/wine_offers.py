"""Offers on wishlist wines, shared anonymously within a market, and the opportunities they make.

Offers are the one place where data a household enters reaches other households: the
response never carries who reported an offer, and private offers stay with their household.
"""

from datetime import UTC, date, datetime, timedelta
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Response, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.api.deps import CurrentContext, get_current_context, require_write_context
from app.api.routes.wishlist import get_household_wishlist_item, get_household_wishlist_list
from app.db.session import get_db
from app.models import SharedWineOffer, WishlistItem
from app.schemas.wine_offer import (
    MarketOfferGroup,
    WineOfferCreate,
    WineOfferExtraction,
    WineOfferExtractRequest,
    WineOfferResponse,
    WishlistOpportunity,
)
from app.services.shared_wine_data import normalize_format
from app.services.wine_offer_extraction import clean_extraction, extraction_schema
from app.services.wine_offers import (
    MAX_VALIDITY_DAYS,
    market_offers,
    offer_payload,
    offers_for_item,
    opportunities,
    visibility_filter,
    wishlist_identity,
)

router = APIRouter()


@router.get("/wine-offers/market", response_model=list[MarketOfferGroup])
def list_market_offers(
    db: Session = Depends(get_db),
    context: CurrentContext = Depends(get_current_context),
) -> list[dict]:
    """Current offers of the viewer's market, with taste affinity: wines in no list too."""
    return market_offers(db, context)


@router.get("/wishlist/opportunities", response_model=list[WishlistOpportunity])
def list_wishlist_opportunities(
    wishlist_list_id: UUID,
    db: Session = Depends(get_db),
    context: CurrentContext = Depends(get_current_context),
) -> list[dict]:
    get_household_wishlist_list(db, context, wishlist_list_id)
    items = list(
        db.scalars(
            select(WishlistItem).where(
                WishlistItem.household_id == context.household.id,
                WishlistItem.wishlist_list_id == wishlist_list_id,
            )
        )
    )
    return opportunities(db, context, items)


@router.get("/wishlist/{item_id}/offers", response_model=list[WineOfferResponse])
def list_item_offers(
    item_id: UUID,
    db: Session = Depends(get_db),
    context: CurrentContext = Depends(get_current_context),
) -> list[dict]:
    item = get_household_wishlist_item(db, context, item_id)
    return [offer_payload(offer, context) for offer in offers_for_item(db, context, item)]


@router.post(
    "/wishlist/{item_id}/offers",
    response_model=WineOfferResponse,
    status_code=status.HTTP_201_CREATED,
)
def create_item_offer(
    item_id: UUID,
    payload: WineOfferCreate,
    db: Session = Depends(get_db),
    context: CurrentContext = Depends(require_write_context),
) -> dict:
    item = get_household_wishlist_item(db, context, item_id)
    today = date.today()
    if payload.valid_until < today:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "The offer has already expired")
    if payload.valid_until > today + timedelta(days=MAX_VALIDITY_DAYS):
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            f"An offer can last at most {MAX_VALIDITY_DAYS} days",
        )
    identity = wishlist_identity(db, item, create=True)
    if identity is None:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            "Add the producer and the vintage to report an offer",
        )
    currency = (payload.currency or item.currency or "").strip().upper()[:8]
    if not currency:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Currency is required")
    format_key = normalize_format(item.format)
    # Demo visitors try the feature without publishing to real users.
    visibility = "shared" if payload.shared and not context.household.is_demo else "private"
    # The same household reporting the same merchant again updates its offer.
    offer = db.scalar(
        select(SharedWineOffer).where(
            SharedWineOffer.identity_id == identity.id,
            SharedWineOffer.household_id == context.household.id,
            SharedWineOffer.format_key == format_key,
            SharedWineOffer.merchant_name == payload.merchant_name,
            SharedWineOffer.currency == currency,
            SharedWineOffer.sold_out_at.is_(None),
            SharedWineOffer.valid_until >= today,
        )
    )
    now = datetime.now(UTC)
    if offer is None:
        offer = SharedWineOffer(
            identity_id=identity.id,
            format_key=format_key,
            household_id=context.household.id,
            created_by_user_id=context.user.id,
            merchant_name=payload.merchant_name,
            currency=currency,
            created_at=now,
        )
        db.add(offer)
    offer.price = payload.price
    offer.format_label = (item.format or "")[:80]
    offer.wine_type = (item.type or "")[:80]
    offer.region = (item.region or "")[:120]
    offer.appellation = (item.appellation or "")[:120]
    offer.country = (item.country or "")[:120]
    offer.url = payload.url
    offer.valid_until = payload.valid_until
    offer.vat_included = payload.vat_included
    offer.visibility = visibility
    offer.market_country = (context.user.market_country or "").strip().upper()[:2]
    offer.updated_at = now
    db.commit()
    db.refresh(offer)
    return offer_payload(offer, context)


def visible_offer(db: Session, context: CurrentContext, offer_id: UUID) -> SharedWineOffer:
    offer = db.scalar(
        select(SharedWineOffer).where(SharedWineOffer.id == offer_id, visibility_filter(context))
    )
    if offer is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Offer not found")
    return offer


@router.post("/wine-offers/{offer_id}/sold-out", status_code=status.HTTP_204_NO_CONTENT)
def mark_offer_sold_out(
    offer_id: UUID,
    db: Session = Depends(get_db),
    context: CurrentContext = Depends(require_write_context),
) -> Response:
    offer = visible_offer(db, context, offer_id)
    if offer.sold_out_at is None:
        offer.sold_out_at = datetime.now(UTC)
        offer.sold_out_by_user_id = context.user.id
        db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.delete("/wine-offers/{offer_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_offer(
    offer_id: UUID,
    db: Session = Depends(get_db),
    context: CurrentContext = Depends(require_write_context),
) -> Response:
    offer = visible_offer(db, context, offer_id)
    if offer.household_id != context.household.id:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Only who reported an offer can remove it")
    db.delete(offer)
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/wishlist/{item_id}/offers/extract", response_model=WineOfferExtraction)
def extract_item_offer(
    item_id: UUID,
    payload: WineOfferExtractRequest,
    db: Session = Depends(get_db),
    context: CurrentContext = Depends(require_write_context),
) -> WineOfferExtraction:
    """Fill the offer form from pasted text. The user reviews it; nothing is saved here."""
    from app.api.routes.ai import (
        create_ai_response,
        get_or_create_user_ai_settings,
        record_ai_audit,
    )
    from app.core.config import settings
    from app.prompts.wine_offer import wine_offer_extraction_prompt
    from app.services.openai_client import parse_json_response

    item = get_household_wishlist_item(db, context, item_id)
    today = date.today()
    wine_context = "\n".join(
        [
            f"Name: {item.name}",
            f"Producer: {item.producer}",
            f"Vintage: {item.vintage}",
            f"Format: {item.format or '75 cl'}",
            f"Usual currency: {item.currency}",
        ]
    )
    prompt = wine_offer_extraction_prompt(
        locale=payload.locale,
        wine_context=wine_context,
        today=today.isoformat(),
        offer_text=payload.text.strip(),
    )
    response, provider = create_ai_response(
        db,
        context,
        get_or_create_user_ai_settings(db, context),
        model=settings.openai_economy_model,
        system_prompt=prompt.system,
        user_prompt=prompt.user,
        json_schema=extraction_schema(),
        task_type="structured_extraction",
        max_output_tokens=1500,
        timeout_seconds=45,
    )
    try:
        if response.incomplete:
            raise ValueError("Incomplete offer")
        raw = parse_json_response(response.text)
        if not isinstance(raw, dict):
            raise ValueError("Not an object")
    except (ValueError, HTTPException) as exc:
        db.commit()
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            "The offer could not be read. Check the text or fill the form by hand.",
        ) from exc
    result = clean_extraction(
        raw,
        source_text=payload.text,
        today=today,
        max_days=MAX_VALIDITY_DAYS,
        locale=payload.locale,
    )
    record_ai_audit(
        db,
        context,
        entity_type="wishlist",
        entity_id=item.id,
        feature=f"{prompt.id}@{prompt.version}",
        model=response.model or settings.openai_economy_model,
        summary="Offer read from pasted text for review",
        usage=response.usage,
        provider_source=provider,
    )
    db.commit()
    result.estimated_cost_usd = response.charged_cost_usd if provider == "credits" else None
    return result
