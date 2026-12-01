"""Navigation badges: new offers and Wine Pulse articles since the user's last visit."""

from datetime import UTC, datetime

from fastapi import APIRouter, Depends, Response, status
from sqlalchemy.orm import Session

from app.api.deps import CurrentContext, get_current_context
from app.db.session import get_db
from app.schemas.updates import UpdatesResponse, UpdatesSeen
from app.services.updates import new_articles, new_offers

router = APIRouter(prefix="/updates")


@router.get("", response_model=UpdatesResponse)
def updates(
    db: Session = Depends(get_db),
    context: CurrentContext = Depends(get_current_context),
) -> UpdatesResponse:
    return UpdatesResponse(offers=new_offers(db, context), news=new_articles(db, context))


@router.post("/seen", status_code=status.HTTP_204_NO_CONTENT)
def mark_seen(
    payload: UpdatesSeen,
    db: Session = Depends(get_db),
    context: CurrentContext = Depends(get_current_context),
) -> Response:
    """The user opened the page: what is there now is no longer new."""
    # The demo account is shared by every visitor: its visits are not recorded.
    if not context.household.is_demo:
        now = datetime.now(UTC)
        if payload.section == "offers":
            context.user.offers_seen_at = now
        else:
            context.user.news_seen_at = now
        db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
