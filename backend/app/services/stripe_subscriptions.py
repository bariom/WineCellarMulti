"""Stop the Stripe payments of an account that is being deleted."""

import json
import logging
from datetime import UTC, datetime, timedelta
from typing import Any
from urllib.error import HTTPError
from urllib.parse import quote
from urllib.request import Request, urlopen

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import settings
from app.models import StripeCheckoutSession, User

logger = logging.getLogger(__name__)

CLOSED_STATUSES = {"canceled", "incomplete_expired"}
# A checkout page lives 24 hours and Stripe retries its webhook for three days.
PENDING_CHECKOUT_DAYS = 4


def open_payments(db: Session, user: User) -> tuple[list[str], list[str]]:
    """The subscriptions still running and the checkouts whose outcome is not known yet."""
    subscriptions: set[str] = set()
    checkouts: list[str] = []
    recent = datetime.now(UTC) - timedelta(days=PENDING_CHECKOUT_DAYS)
    for checkout in db.scalars(
        select(StripeCheckoutSession).where(StripeCheckoutSession.user_id == user.id)
    ):
        if checkout.stripe_subscription_id:
            if checkout.subscription_status not in CLOSED_STATUSES:
                subscriptions.add(checkout.stripe_subscription_id)
        # A gift is for somebody else and stays valid without the buyer's account.
        elif checkout.status == "pending" and checkout.plan != "gift":
            created = checkout.created_at
            if (created if created.tzinfo else created.replace(tzinfo=UTC)) >= recent:
                checkouts.append(checkout.stripe_session_id)
    return sorted(subscriptions), checkouts


def stop_payments(subscription_ids: list[str], checkout_ids: list[str]) -> None:
    for checkout_id in checkout_ids:
        url = f"{settings.stripe_checkout_url}/{quote(checkout_id, safe='')}"
        session = stripe_call("GET", url)
        if session.get("status") == "open":
            stripe_call("POST", f"{url}/expire")
        elif session.get("subscription"):
            subscription_ids = [*subscription_ids, str(session["subscription"])]
    for subscription_id in subscription_ids:
        stripe_call(
            "DELETE", f"{settings.stripe_subscriptions_url}/{quote(subscription_id, safe='')}"
        )


def stripe_call(method: str, url: str) -> dict[str, Any]:
    """Stripe's answer, or nothing for an object that no longer exists (already cancelled)."""
    request = Request(
        url,
        headers={"Authorization": f"Bearer {settings.stripe_secret_key}"},
        method=method,
    )
    try:
        with urlopen(request, timeout=20) as response:
            return json.loads(response.read())
    except HTTPError as error:
        if is_missing(error):
            return {}
        logger.warning("Stripe refused to stop a payment: HTTP %s", error.code)
        raise cancellation_failed() from error
    except (OSError, ValueError) as error:
        logger.warning("Stripe did not answer while stopping a payment")
        raise cancellation_failed() from error


def is_missing(error: HTTPError) -> bool:
    if error.code != 404:
        return False
    try:
        return json.loads(error.read())["error"]["code"] == "resource_missing"
    except (ValueError, KeyError, TypeError):
        return False


def cancellation_failed() -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_502_BAD_GATEWAY,
        detail="The subscription could not be cancelled on Stripe, so the account was not deleted",
    )
