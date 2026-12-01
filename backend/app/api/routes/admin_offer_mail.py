"""App admins review the offers read from merchant newsletters, and choose whose mail is read.

Drafts are published with the curated offers endpoint, which then closes the message.
"""

from datetime import UTC, datetime
from uuid import UUID

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Response, status
from sqlalchemy import case, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.api.deps import CurrentContext, require_app_admin_context
from app.core.config import settings
from app.db.session import get_db
from app.models import OfferMailMessage, OfferMailSender
from app.schemas.offer_mail import (
    OfferMailInbox,
    OfferMailSenderCreate,
    OfferMailSenderResponse,
)
from app.services import offer_mail

router = APIRouter(prefix="/admin/wine-offers/inbox")


@router.get("", response_model=OfferMailInbox)
def offer_mail_inbox(
    db: Session = Depends(get_db),
    context: CurrentContext = Depends(require_app_admin_context),
) -> OfferMailInbox:
    """Messages to review first, then the latest others; and the allowed merchants."""
    to_review_first = case((OfferMailMessage.status == "review", 0), else_=1)
    messages = db.scalars(
        select(OfferMailMessage)
        .order_by(to_review_first, OfferMailMessage.created_at.desc())
        .limit(60)
    ).all()
    senders = db.scalars(select(OfferMailSender).order_by(OfferMailSender.merchant_name)).all()
    return OfferMailInbox.model_validate(
        {
            "configured": offer_mail.configured(),
            "folder": settings.offer_mail_folder,
            "messages": messages,
            "senders": senders,
        },
        from_attributes=True,
    )


@router.post("/check", status_code=status.HTTP_202_ACCEPTED)
def check_offer_mail(
    background_tasks: BackgroundTasks,
    context: CurrentContext = Depends(require_app_admin_context),
) -> dict:
    """Check the mailbox now; the reading itself runs in the background."""
    if not offer_mail.configured():
        raise HTTPException(
            status.HTTP_409_CONFLICT, "The offers mailbox is not configured on the server"
        )
    # Sign-in and folder are checked here, so the admin sees a wrong setup at once.
    try:
        if offer_mail.mailbox_from_settings().folder_id(settings.offer_mail_folder) is None:
            raise offer_mail.MailboxError(
                f"The folder {settings.offer_mail_folder!r} does not exist in the mailbox"
            )
    except offer_mail.MailboxError as exc:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, str(exc)) from exc
    background_tasks.add_task(offer_mail.check_mailbox_now)
    return {"started": True}


@router.post("/{message_id}/dismiss", status_code=status.HTTP_204_NO_CONTENT)
def dismiss_offer_mail(
    message_id: UUID,
    db: Session = Depends(get_db),
    context: CurrentContext = Depends(require_app_admin_context),
) -> Response:
    message = db.get(OfferMailMessage, message_id)
    if message is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Message not found")
    close_message(message, context, "dismissed")
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


def close_message(message: OfferMailMessage, context: CurrentContext, outcome: str) -> None:
    now = datetime.now(UTC)
    message.status = outcome
    message.reviewed_at = now
    message.reviewed_by_user_id = context.user.id
    message.updated_at = now


@router.post(
    "/senders", response_model=OfferMailSenderResponse, status_code=status.HTTP_201_CREATED
)
def allow_sender(
    payload: OfferMailSenderCreate,
    db: Session = Depends(get_db),
    context: CurrentContext = Depends(require_app_admin_context),
) -> OfferMailSender:
    try:
        rule = offer_mail.normalize_sender_rule(payload.sender)
    except ValueError as exc:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, str(exc)) from exc
    sender = OfferMailSender(
        sender=rule,
        merchant_name=" ".join(payload.merchant_name.split()),
        market_country=payload.market_country,
        created_by_user_id=context.user.id,
        created_at=datetime.now(UTC),
    )
    db.add(sender)
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(status.HTTP_409_CONFLICT, "This sender is already allowed") from exc
    db.refresh(sender)
    return sender


@router.delete("/senders/{sender_id}", status_code=status.HTTP_204_NO_CONTENT)
def remove_sender(
    sender_id: UUID,
    db: Session = Depends(get_db),
    context: CurrentContext = Depends(require_app_admin_context),
) -> Response:
    sender = db.get(OfferMailSender, sender_id)
    if sender is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Sender not found")
    db.delete(sender)
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
