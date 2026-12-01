"""New offers and Wine Pulse articles since the user's last visit, for the navigation badges.

Counts only: the pages themselves load the content. Before a first visit, recent items
count as new (offers of the last week, the current Wine Pulse edition).
"""

from datetime import UTC, date, datetime, timedelta

from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.api.deps import CurrentContext
from app.models import SharedWineOffer, WineNewsArticle
from app.services.wine_offers import market_filter

FIRST_VISIT_OFFERS = timedelta(days=7)
NEWS_EDITION = timedelta(hours=72)


def new_offers(db: Session, context: CurrentContext, *, now: datetime | None = None) -> int:
    """Wines (and formats) of the user's market with an offer reported since the last visit.

    Offers the household reported itself are not news to it.
    """
    now = now or datetime.now(UTC)
    since = context.user.offers_seen_at or now - FIRST_VISIT_OFFERS
    wines = (
        select(SharedWineOffer.identity_id, SharedWineOffer.format_key)
        .where(
            market_filter(context),
            SharedWineOffer.created_at > since,
            SharedWineOffer.valid_until >= date.today(),
            SharedWineOffer.sold_out_at.is_(None),
            or_(
                SharedWineOffer.household_id.is_(None),
                SharedWineOffer.household_id != context.household.id,
            ),
        )
        .distinct()
        .subquery()
    )
    return int(db.scalar(select(func.count()).select_from(wines)) or 0)


def new_articles(db: Session, context: CurrentContext, *, now: datetime | None = None) -> int:
    """Articles of the current Wine Pulse edition that reached the feed since the last visit."""
    now = now or datetime.now(UTC)
    filters = [
        WineNewsArticle.status == "published",
        WineNewsArticle.source_published_at >= now - NEWS_EDITION,
    ]
    if context.user.news_seen_at is not None:
        reached = func.coalesce(WineNewsArticle.ai_processed_at, WineNewsArticle.discovered_at)
        filters.append(reached > context.user.news_seen_at)
    return int(db.scalar(select(func.count(WineNewsArticle.id)).where(*filters)) or 0)
