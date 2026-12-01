"""Merchant newsletters forwarded to Vinaris become offer drafts for an admin to review.

Newsletters reach the Vinaris mailbox at an alias (offerte@vinaris.app), and a mailbox
rule files them in one folder. This job reads only that folder through Microsoft Graph:

- mail from a sender that is not an allowed merchant is never sent to the AI;
- the AI reads the offers of allowed merchants with the admin list prompt, and its output
  is checked like a pasted list (links only if in the text, prices and dates validated);
- the drafts wait for an admin: nothing is published here;
- a message read is moved to a subfolder, and only sender, subject and drafts are kept.
"""

from __future__ import annotations

import logging
import re
from collections.abc import Iterable
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, timedelta
from typing import Any
from urllib.parse import quote

import httpx
from sqlalchemy import delete, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.config import settings
from app.models import OfferMailMessage, OfferMailSender
from app.prompts.wine_offer import curated_offer_list_prompt
from app.services.openai_client import OpenAIResponse, create_response, parse_json_response
from app.services.wine_offer_extraction import clean_curated_list, curated_list_schema
from app.services.wine_offers import MAX_VALIDITY_DAYS

logger = logging.getLogger(__name__)

GRAPH_URL = "https://graph.microsoft.com/v1.0"
LOGIN_URL = "https://login.microsoftonline.com"
MAX_ATTEMPTS = 3
MAX_TEXT = 16000
STALE_PROCESSING = timedelta(minutes=30)
MESSAGE_FIELDS = "id,internetMessageId,subject,from,receivedDateTime,body,internetMessageHeaders"
RETENTION = timedelta(days=90)
OPEN_STATUSES = ("review",)

EMAIL = re.compile(r"[\w.+'-]+@[\w-]+(?:\.[\w-]+)+")
# The first "From:" line of a forwarded message names its original sender (Gmail, Outlook,
# Apple Mail; Italian, German, French).
FORWARDED_FROM = re.compile(
    r"^[\s>*]*(?:From|Da|Von|De)\s*:\s*\**\s*(.+)$", re.IGNORECASE | re.MULTILINE
)
SENDER_RULE = re.compile(r"^(?:[\w.+'-]+)?@[\w-]+(?:\.[\w-]+)+$")


class MailboxError(RuntimeError):
    """The mailbox could not be read: configuration, permission or network."""


@dataclass(frozen=True)
class MailMessage:
    graph_id: str
    internet_message_id: str
    sender: str
    subject: str
    received_at: datetime | None
    text: str
    authenticated: bool = False


@dataclass
class MailRun:
    read: int = 0
    drafts: int = 0
    ignored: int = 0
    empty: int = 0
    failed: int = 0
    skipped: int = 0
    errors: list[str] = field(default_factory=list)

    def as_dict(self) -> dict[str, Any]:
        return {
            "read": self.read,
            "drafts": self.drafts,
            "ignored": self.ignored,
            "empty": self.empty,
            "failed": self.failed,
            "skipped": self.skipped,
            "errors": self.errors,
        }


def configured() -> bool:
    return bool(
        settings.offer_mail_enabled
        and settings.offer_mail_tenant_id
        and settings.offer_mail_client_id
        and settings.offer_mail_client_secret
        and settings.offer_mail_mailbox
    )


class GraphMailbox:
    """One mailbox through Microsoft Graph, with an application (client credentials) token.

    The application should be limited in Exchange to this one mailbox (RBAC for
    Applications); this class also reads only the folders it is asked for.
    """

    def __init__(
        self,
        *,
        tenant_id: str,
        client_id: str,
        client_secret: str,
        mailbox: str,
        timeout: float = 20,
        transport: httpx.BaseTransport | None = None,
    ) -> None:
        self.tenant_id = tenant_id
        self.client_id = client_id
        self.client_secret = client_secret
        self.mailbox = mailbox
        self.client = httpx.Client(timeout=timeout, transport=transport)
        self._token = ""

    def _access_token(self) -> str:
        if self._token:
            return self._token
        try:
            response = self.client.post(
                f"{LOGIN_URL}/{quote(self.tenant_id)}/oauth2/v2.0/token",
                data={
                    "client_id": self.client_id,
                    "client_secret": self.client_secret,
                    "scope": "https://graph.microsoft.com/.default",
                    "grant_type": "client_credentials",
                },
            )
        except httpx.HTTPError as exc:
            raise MailboxError("Microsoft sign-in could not be reached") from exc
        if response.status_code != 200:
            raise MailboxError(
                f"Microsoft sign-in refused the application ({response.status_code})"
            )
        self._token = str(response.json().get("access_token") or "")
        if not self._token:
            raise MailboxError("Microsoft sign-in returned no token")
        return self._token

    def _call(self, method: str, path: str, **kwargs: Any) -> dict[str, Any]:
        headers = {"Authorization": f"Bearer {self._access_token()}", **kwargs.pop("headers", {})}
        url = f"{GRAPH_URL}/users/{quote(self.mailbox)}{path}"
        try:
            response = self.client.request(method, url, headers=headers, **kwargs)
        except httpx.HTTPError as exc:
            raise MailboxError("Microsoft Graph could not be reached") from exc
        if response.status_code >= 400:
            raise MailboxError(
                f"Microsoft Graph refused {method} {path.split('?')[0]} ({response.status_code})"
            )
        return response.json() if response.content else {}

    def _child_folder(self, parent: str | None, name: str) -> str | None:
        escaped = name.replace("'", "''")
        base = f"/mailFolders/{parent}/childFolders" if parent else "/mailFolders"
        found = self._call("GET", base, params={"$filter": f"displayName eq '{escaped}'"})
        values = found.get("value") or []
        return str(values[0]["id"]) if values else None

    def folder_id(self, name: str) -> str | None:
        """A top-level folder, or a folder inside the Inbox, where mailbox rules usually file."""
        return self._child_folder(None, name) or self._child_folder("inbox", name)

    def subfolder_id(self, parent: str, name: str) -> str:
        found = self._child_folder(parent, name)
        if found:
            return found
        created = self._call(
            "POST", f"/mailFolders/{parent}/childFolders", json={"displayName": name}
        )
        return str(created["id"])

    def messages(self, folder: str, limit: int) -> list[MailMessage]:
        found = self._call(
            "GET",
            f"/mailFolders/{folder}/messages",
            params={
                "$top": str(limit),
                "$orderby": "receivedDateTime asc",
                "$select": MESSAGE_FIELDS,
            },
            headers={"Prefer": 'outlook.body-content-type="text"'},
        )
        return [message_from_graph(item) for item in found.get("value") or []]

    def move(self, graph_id: str, folder: str) -> None:
        self._call("POST", f"/messages/{quote(graph_id)}/move", json={"destinationId": folder})


def message_from_graph(item: dict[str, Any]) -> MailMessage:
    sender = ((item.get("from") or {}).get("emailAddress") or {}).get("address") or ""
    received = item.get("receivedDateTime") or ""
    try:
        received_at = datetime.fromisoformat(received.replace("Z", "+00:00")) if received else None
    except ValueError:
        received_at = None
    headers = item.get("internetMessageHeaders") or []
    return MailMessage(
        graph_id=str(item.get("id") or ""),
        internet_message_id=str(item.get("internetMessageId") or item.get("id") or "")[:500],
        sender=sender.strip().lower(),
        subject=" ".join(str(item.get("subject") or "").split())[:300],
        received_at=received_at,
        text=str((item.get("body") or {}).get("content") or ""),
        authenticated=sender_authenticated(headers),
    )


def sender_authenticated(headers: Iterable[dict[str, Any]]) -> bool:
    """Exchange's own verdict on the sender (DMARC or composite authentication)."""
    for header in headers:
        if str(header.get("name") or "").lower() != "authentication-results":
            continue
        value = str(header.get("value") or "").lower()
        if "dmarc=pass" in value or "compauth=pass" in value:
            return True
    return False


def mailbox_from_settings() -> GraphMailbox:
    return GraphMailbox(
        tenant_id=settings.offer_mail_tenant_id,
        client_id=settings.offer_mail_client_id,
        client_secret=settings.offer_mail_client_secret,
        mailbox=settings.offer_mail_mailbox,
    )


def forwarders() -> set[str]:
    return {
        item.strip().lower() for item in settings.offer_mail_forwarders.split(",") if item.strip()
    }


def forwarded_sender(text: str) -> str:
    for match in FORWARDED_FROM.finditer(text):
        found = EMAIL.search(match.group(1))
        if found:
            return found.group(0).lower()
    return ""


def original_sender(message: MailMessage, trusted_forwarders: set[str]) -> str:
    """The merchant: the sender, or the forwarded sender when a trusted address forwarded it."""
    if message.sender in trusted_forwarders:
        return forwarded_sender(message.text) or message.sender
    return message.sender


def normalize_sender_rule(value: str) -> str:
    rule = value.strip().lower()
    if not SENDER_RULE.match(rule):
        raise ValueError("Use an address (news@merchant.ch) or a domain (@merchant.ch)")
    return rule


def allowed_sender(db: Session, address: str) -> OfferMailSender | None:
    """The exact address first, then its domain and every parent domain."""
    if "@" not in address:
        return None
    domain = address.rsplit("@", 1)[1]
    labels = domain.split(".")
    candidates = [address] + ["@" + ".".join(labels[index:]) for index in range(len(labels) - 1)]
    rules = {
        rule.sender: rule
        for rule in db.scalars(
            select(OfferMailSender).where(OfferMailSender.sender.in_(candidates))
        )
    }
    return next((rules[candidate] for candidate in candidates if candidate in rules), None)


def read_offers(text: str, *, today: date) -> tuple[dict[str, Any], OpenAIResponse]:
    prompt = curated_offer_list_prompt(
        locale="it", today=today.isoformat(), offer_text=text[:MAX_TEXT]
    )
    response = create_response(
        settings.offer_mail_model or settings.openai_economy_model,
        prompt.system,
        prompt.user,
        json_schema=curated_list_schema(),
        task_type="structured_extraction",
        max_output_tokens=8000,
        timeout_seconds=90,
    )
    if response.incomplete:
        raise ValueError("The AI reading was cut short")
    raw = parse_json_response(response.text)
    if not isinstance(raw, dict):
        raise ValueError("The AI reading is not an object")
    return raw, response


def _retryable(row: OfferMailMessage, allowed: bool, now: datetime) -> bool:
    if row.status == "failed":
        return row.attempts < MAX_ATTEMPTS
    if row.status == "processing":
        updated = row.updated_at if row.updated_at.tzinfo else row.updated_at.replace(tzinfo=UTC)
        return now - updated > STALE_PROCESSING
    # A message ignored before its merchant was allowed is read when moved back to the folder.
    return row.status == "ignored" and allowed


def _file(mailbox: GraphMailbox, message: MailMessage, done_folder: str, run: MailRun) -> None:
    try:
        mailbox.move(message.graph_id, done_folder)
    except MailboxError as exc:
        # Read again next time: the message is recognized and only moved.
        logger.warning("Offer mail could not be moved: %s", exc)
        run.errors.append(str(exc))


def collect_offer_mail(
    db: Session,
    mailbox: GraphMailbox | None = None,
    *,
    limit: int | None = None,
    today: date | None = None,
) -> MailRun:
    run = MailRun()
    if mailbox is None:
        if not configured():
            run.errors.append("not_configured")
            return run
        mailbox = mailbox_from_settings()
    today = today or date.today()
    folder = mailbox.folder_id(settings.offer_mail_folder)
    if folder is None:
        raise MailboxError(
            f"The folder {settings.offer_mail_folder!r} does not exist in the mailbox"
        )
    done_folder = mailbox.subfolder_id(folder, settings.offer_mail_done_folder)
    trusted = forwarders()

    for message in mailbox.messages(folder, limit or settings.offer_mail_max_messages):
        now = datetime.now(UTC)
        sender = original_sender(message, trusted)
        rule = allowed_sender(db, sender)
        row = db.scalar(
            select(OfferMailMessage).where(
                OfferMailMessage.internet_message_id == message.internet_message_id
            )
        )
        if row is not None and not _retryable(row, rule is not None, now):
            run.skipped += 1
            _file(mailbox, message, done_folder, run)
            continue
        if row is None:
            row = OfferMailMessage(internet_message_id=message.internet_message_id, created_at=now)
            db.add(row)
        row.status = "processing"
        row.sender = sender[:254]
        row.subject = message.subject
        row.received_at = message.received_at
        row.sender_verified = message.authenticated
        row.updated_at = now
        try:
            # Claims the message: a run started at the same time skips it.
            db.commit()
        except IntegrityError:
            db.rollback()
            run.skipped += 1
            continue
        run.read += 1

        if rule is None:
            row.status = "ignored"
            row.updated_at = now
            db.commit()
            run.ignored += 1
            _file(mailbox, message, done_folder, run)
            continue

        row.merchant_name = rule.merchant_name
        row.market_country = rule.market_country
        row.attempts += 1
        try:
            raw, response = read_offers(message.text, today=today)
        except Exception as exc:  # noqa: BLE001 - a scheduled job records the failure and goes on
            logger.warning("Offer mail could not be read by the AI: %s", exc)
            row.status = "failed"
            row.error = str(getattr(exc, "detail", "") or exc)[:300]
            row.updated_at = datetime.now(UTC)
            db.commit()
            run.failed += 1
            if row.attempts >= MAX_ATTEMPTS:
                _file(mailbox, message, done_folder, run)
            continue
        extraction = clean_curated_list(
            raw, source_text=message.text, today=today, max_days=MAX_VALIDITY_DAYS
        )
        row.drafts = [item.model_dump(mode="json") for item in extraction.rows]
        row.warnings = extraction.warnings
        row.error = ""
        row.input_tokens += response.usage.input_tokens
        row.output_tokens += response.usage.output_tokens
        row.status = "review" if extraction.rows else "empty"
        row.updated_at = datetime.now(UTC)
        db.commit()
        if extraction.rows:
            run.drafts += 1
        else:
            run.empty += 1
        _file(mailbox, message, done_folder, run)

    db.execute(
        delete(OfferMailMessage)
        .where(
            OfferMailMessage.created_at < datetime.now(UTC) - RETENTION,
            OfferMailMessage.status.not_in(OPEN_STATUSES),
        )
        .execution_options(synchronize_session=False)
    )
    db.commit()
    return run


def check_mailbox_now() -> None:
    """Run from the admin panel, in the background, with its own database session."""
    from app.db.session import SessionLocal

    with SessionLocal() as db:
        try:
            result = collect_offer_mail(db)
            logger.info("Offer mail checked: %s", result.as_dict())
        except Exception:
            logger.exception("Offer mail check failed")
