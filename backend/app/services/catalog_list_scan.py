"""App administrators enrich the shared catalog from a wine list on the web.

The page or PDF behind the link is read as text (no images), in parts small enough for
one economic AI call each; prices are never extracted. The wines then follow the same
path as the labels read on photos: catalog lookup, review and saving
(docs/CATALOG_PHOTO_ENRICHMENT.md).
"""

from __future__ import annotations

import logging
import re
import uuid
from collections.abc import Iterable
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from difflib import SequenceMatcher
from typing import Any, Literal, cast

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.wine_names import producer_core, split_vintage
from app.core.wine_types import CANONICAL_WINE_TYPES, normalize_wine_type
from app.models import WineCatalogAlias, WineCatalogEntry
from app.prompts.catalog_photo import catalog_list_prompt
from app.schemas.catalog_photo import (
    CatalogPhotoBottle,
    CatalogPhotoMatchStatus,
    CatalogPhotoScanResult,
)
from app.services import catalog_photo_scan
from app.services.catalog_photo_scan import (
    COMPLETABLE_FIELDS,
    CONFIDENCE_ORDER,
    SECTION_TIMEOUT_SECONDS,
    CatalogPhotoJob,
    _text,
    _vintage,
    _worker_context,
)
from app.services.grape_names import clean_grape_name
from app.services.score_sources import read_public_document
from app.services.shared_wine_data import normalize_identity_part

logger = logging.getLogger(__name__)

PART_CHARS = 4000
# End of the previous part, repeated so a wine keeps the producer written above it.
CONTEXT_CHARS = 1500
# A longer list is read up to here; the parts left out are reported as not read.
MAX_PARTS = 40
MAX_PARALLEL_PARTS = 4
# No part starts after this: what was read (and paid) is returned instead of timing out.
READING_LIMIT = timedelta(minutes=6)
# Two names of one producer this alike may be the same wine: the admin decides.
SIMILAR_NAME = 0.9
MAX_WINES_PER_PART = 150
STATUS_ORDER = {"new": 0, "pending": 1, "known": 2, "uncertain": 3}
TYPE_NAMES = {
    "Red": "Rosso",
    "White": "Bianco",
    "Rose": "Rosato",
    "Sparkling": "Spumante",
    "Sweet": "Dolce",
    "Fortified": "Fortificato",
}
DOCUMENT_ERRORS = {
    "blocked": "This link cannot be opened: use a public web address",
    "cloudflare_challenge": "The site does not allow automatic reading",
    "unsupported": "The link is neither a web page nor a PDF",
    "too_large": "The document is too large",
    "timeout": "The document took too long to read",
    "encrypted": "The PDF is password protected",
    "invalid_document": "The PDF could not be opened",
    "empty": "The document contains no readable text",
}
WINE_FIELDS = (
    "producer",
    "name",
    "vintage",
    "wine_type",
    "appellation",
    "region",
    "country",
)
LIST_SCHEMA = {
    "name": "catalog_wine_list",
    "schema": {
        "type": "object",
        "additionalProperties": False,
        "properties": {
            "wines": {
                "type": "array",
                "items": {
                    "type": "object",
                    "additionalProperties": False,
                    "properties": {
                        **{name: {"type": "string"} for name in WINE_FIELDS},
                        "grapes": {"type": "array", "items": {"type": "string"}},
                        "confidence": {"type": "string", "enum": ["high", "medium", "low"]},
                    },
                    "required": [*WINE_FIELDS, "grapes", "confidence"],
                },
            }
        },
        "required": ["wines"],
    },
}


def split_text(text: str) -> list[tuple[str, str]]:
    """The document as (end of the previous part, part), cut between lines when possible."""
    lines: list[str] = []
    for raw in text.splitlines():
        # Wide gaps separate columns in a PDF's text: three spaces say it as well as fifty.
        line = re.sub(r"\s{3,}", "   ", raw).strip()
        # A web page arrives as a single line: cut it between words.
        while len(line) > PART_CHARS:
            cut = line.rfind(" ", 0, PART_CHARS)
            cut = cut if cut > 0 else PART_CHARS
            lines.append(line[:cut])
            line = line[cut:].strip()
        if line:
            lines.append(line)
    parts: list[str] = []
    for line in lines:
        if parts and len(parts[-1]) + len(line) < PART_CHARS:
            parts[-1] += "\n" + line
        else:
            parts.append(line)
    return [
        (parts[index - 1][-CONTEXT_CHARS:] if index else "", part)
        for index, part in enumerate(parts)
    ]


def wines_from_answer(parsed: dict[str, Any]) -> list[CatalogPhotoBottle]:
    wines: list[CatalogPhotoBottle] = []
    raw = parsed.get("wines")
    for item in raw if isinstance(raw, list) else []:
        if not isinstance(item, dict) or not _text(item.get("name"), 180):
            continue
        grapes: dict[str, str] = {}
        raw_grapes = item.get("grapes")
        for value in raw_grapes if isinstance(raw_grapes, list) else []:
            grape = clean_grape_name(_text(value, 60))
            if grape:
                grapes.setdefault(grape.casefold(), grape)
        wine_type = normalize_wine_type(_text(item.get("wine_type"), 40))
        confidence = str(item.get("confidence") or "")
        name, vintage = split_vintage(_text(item.get("name"), 180), _vintage(item.get("vintage")))
        wines.append(
            CatalogPhotoBottle(
                name=name,
                producer=_text(item.get("producer"), 180),
                vintage=vintage,
                wine_type=wine_type if wine_type in CANONICAL_WINE_TYPES else "",
                region=_text(item.get("region"), 120),
                appellation=_text(item.get("appellation"), 120),
                country=_text(item.get("country"), 120),
                grapes_text=", ".join(list(grapes.values())[:10])[:400],
                confidence=cast(
                    Literal["high", "medium", "low"],
                    confidence if confidence in CONFIDENCE_ORDER else "low",
                ),
            )
        )
        if len(wines) == MAX_WINES_PER_PART:
            break
    return wines


def merge_wines(readings: list[list[CatalogPhotoBottle]]) -> list[CatalogPhotoBottle]:
    """One entry per wine: the catalog keeps no vintages or formats, a list repeats both.

    A white and a red of the same name are two wines: their type joins the name, so that
    saving one never overwrites the other, and they wait for the admin's review.
    """
    names: dict[tuple[str, str], dict[str, CatalogPhotoBottle]] = {}
    for wine in (wine for wines in readings for wine in wines):
        key = (normalize_identity_part(wine.producer), normalize_identity_part(wine.name))
        by_type = names.setdefault(key, {})
        current = by_type.get(wine.wine_type)
        if current is None:
            by_type[wine.wine_type] = wine
            continue
        better = CONFIDENCE_ORDER[wine.confidence] < CONFIDENCE_ORDER[current.confidence]
        chosen, other = (wine, current) if better else (current, wine)
        years = [year for year in (chosen.vintage, other.vintage) if year.isdigit()]
        by_type[wine.wine_type] = chosen.model_copy(
            update={
                "vintage": max(years) if years else chosen.vintage or other.vintage,
                **{
                    name: getattr(chosen, name) or getattr(other, name)
                    for name in ("region", "appellation", "country", "grapes_text")
                },
            }
        )
    merged: list[CatalogPhotoBottle] = []
    for by_type in names.values():
        # The same wine read once with and once without its type is one wine.
        untyped = by_type.get("")
        if untyped is not None and len(by_type) == 2:
            wine_type, typed = next((key, wine) for key, wine in by_type.items() if key)
            by_type = {
                wine_type: typed.model_copy(
                    update={
                        name: getattr(typed, name) or getattr(untyped, name)
                        for name in ("vintage", "region", "appellation", "country", "grapes_text")
                    }
                )
            }
        if len(by_type) == 1:
            merged.extend(by_type.values())
            continue
        for wine_type, wine in by_type.items():
            suffix = TYPE_NAMES.get(wine_type, "")
            if suffix and suffix.casefold() not in wine.name.casefold():
                wine = wine.model_copy(update={"name": f"{wine.name} {suffix}"})
            merged.append(
                wine.model_copy(
                    update={"confidence": "low" if wine.confidence == "low" else "medium"}
                )
            )
    return merged


def _same_producer(left: str, right: str) -> bool:
    """Equal, or one is the short form of the other ("Antinori", "Marchesi Antinori")."""
    a, b = set(left.split()), set(right.split())
    return bool(a and b) and (a <= b or b <= a)


class CatalogIndex:
    """The whole catalog by normalized producer, read once for the hundreds of wines of a list.

    The photo lookup scores a producer's other wines as likely matches, which suits a label
    an admin checks; wines added in bulk need the wine's own name to be the same.
    """

    def __init__(self, db: Session) -> None:
        self.producers: dict[str, dict[uuid.UUID, tuple[WineCatalogEntry, set[str]]]] = {}
        aliases: dict[uuid.UUID, list[str]] = {}
        for entry_id, alias in db.execute(
            select(WineCatalogAlias.catalog_entry_id, WineCatalogAlias.alias)
        ):
            aliases.setdefault(entry_id, []).append(alias)
        for entry in db.scalars(select(WineCatalogEntry)):
            self.add(entry, aliases.get(entry.id, []))

    @staticmethod
    def _name(name: str, producer: str) -> str:
        """The normalized wine name without the producer or vintage some entries have in it."""
        full = normalize_identity_part(split_vintage(name)[0])
        own = f" {full} ".replace(f" {normalize_identity_part(producer)} ", " ").strip()
        return own or full

    def add(self, entry: WineCatalogEntry, aliases: Iterable[str] = ()) -> None:
        producer = normalize_identity_part(entry.producer)
        names = {self._name(name, entry.producer) for name in (entry.name, *aliases)}
        self.producers.setdefault(producer, {})[entry.id] = (entry, names)

    def match(self, wine: CatalogPhotoBottle) -> CatalogPhotoBottle:
        """Known only for the same producer, name and type; anything close is for review.

        "Gialdi" and "Gialdi Vini" are the same producer, unless the catalog has both.
        """
        from app.api.routes.catalog import catalog_response

        producer = normalize_identity_part(wine.producer)
        name = self._name(wine.name, wine.producer)
        same: list[WineCatalogEntry] = []
        short: list[WineCatalogEntry] = []
        close: list[WineCatalogEntry] = []
        for other, entries in self.producers.items():
            if other and producer and not _same_producer(producer, other):
                continue
            for entry, names in entries.values():
                if name in names:
                    clash = entry.type and wine.wine_type and entry.type != wine.wine_type
                    if clash or not producer or not other:
                        close.append(entry)
                    elif other == producer:
                        same.append(entry)
                    elif producer_core(other) == producer_core(producer):
                        short.append(entry)
                    else:
                        close.append(entry)
                elif (
                    other
                    and producer
                    and any(
                        SequenceMatcher(None, name, value).ratio() >= SIMILAR_NAME
                        for value in names
                    )
                ):
                    close.append(entry)
        close = [*short, *close]
        same = same or short
        entry = same[0] if len(same) == 1 else None
        status: CatalogPhotoMatchStatus = "new"
        if entry is not None:
            status = "known" if entry.is_active else "pending"
        elif same or close:
            status = "uncertain"
        return wine.model_copy(
            update={
                "status": status,
                "entry": catalog_response(entry) if entry is not None else None,
                "candidates": (
                    [catalog_response(item) for item in dict.fromkeys([*same, *close])][:3]
                    if entry is None
                    else []
                ),
                "missing_fields": (
                    [
                        field
                        for field in COMPLETABLE_FIELDS
                        if not str(getattr(entry, field) or "").strip()
                    ]
                    if entry is not None
                    else []
                ),
            }
        )


def start_job(
    *, household_id: uuid.UUID, user_id: uuid.UUID, session_id: uuid.UUID, url: str
) -> CatalogPhotoJob:
    job = CatalogPhotoJob(
        id=uuid.uuid4(),
        household_id=household_id,
        user_id=user_id,
        session_id=session_id,
        mode="list",
        stage="fetching",
    )
    catalog_photo_scan.register_job(job)
    catalog_photo_scan.submit(run_job, job, url)
    return job


def run_job(job: CatalogPhotoJob, url: str) -> None:
    try:
        job.result = scan(job, url)
        job.stage = "done"
        job.status = "done"
    except HTTPException as exc:
        job.error = str(exc.detail)
        job.status = "failed"
    except Exception:
        logger.exception("Catalog wine list scan failed")
        job.error = "The wine list could not be read. Try again."
        job.status = "failed"


def read_part(
    job: CatalogPhotoJob, context_text: str, text: str, number: int
) -> tuple[list[CatalogPhotoBottle] | None, Decimal, str]:
    """Read one part on the application's key; None when the answer is unusable."""
    from app.api.routes.ai import (
        create_ai_response,
        effective_response_model,
        get_or_create_user_ai_settings,
        record_ai_audit,
    )
    from app.services.openai_client import parse_json_response

    if datetime.now(UTC) - job.phase_started_at > READING_LIMIT:
        raise TimeoutError("reading limit reached")
    prompt = catalog_list_prompt(
        part=number, parts=job.sections_total, previous=context_text, text=text
    )
    with catalog_photo_scan.SessionLocal() as db:
        context = _worker_context(db, job)
        model = settings.openai_economy_model
        response, provider_source = create_ai_response(
            db,
            context,
            get_or_create_user_ai_settings(db, context),
            model=model,
            task_type="structured_extraction",
            system_prompt=prompt.system,
            user_prompt=prompt.user,
            json_schema=LIST_SCHEMA,
            reasoning_effort="low",
            max_output_tokens=16000,
            timeout_seconds=SECTION_TIMEOUT_SECONDS,
            app_granted=True,
        )
        wines: list[CatalogPhotoBottle] | None
        try:
            wines = wines_from_answer(parse_json_response(response.text))
        except HTTPException:
            wines = None
        effective_model = effective_response_model(response, model)
        record_ai_audit(
            db,
            context,
            entity_type="catalog",
            entity_id=context.household.id,
            feature="catalog_list_scan",
            model=effective_model,
            reasoning_effort=response.reasoning_effort or "",
            summary=(
                f"Wine list part {number}/{job.sections_total} read: {len(wines)} wines."
                if wines is not None
                else f"Wine list part {number}/{job.sections_total}: unusable answer."
            ),
            usage=response.usage,
            provider_source=provider_source,
        )
        db.commit()
        return wines, response.charged_cost_usd, effective_model


def scan(job: CatalogPhotoJob, url: str) -> CatalogPhotoScanResult:
    document = read_public_document(url, allow_pdf=True, wine_list=True)
    if document.status not in {"readable", "partial"}:
        raise HTTPException(
            422, DOCUMENT_ERRORS.get(document.status, "The link could not be opened")
        )
    parts = split_text(document.text)
    skipped = max(0, len(parts) - MAX_PARTS)
    parts = parts[:MAX_PARTS]
    job.sections_total = len(parts)
    # The time limit counts from the reading, not from the download.
    job.phase_started_at = datetime.now(UTC)
    job.stage = "reading"
    readings: dict[int, list[CatalogPhotoBottle]] = {}
    failures: list[BaseException] = []
    model = ""
    with ThreadPoolExecutor(max_workers=MAX_PARALLEL_PARTS) as executor:
        futures = {
            executor.submit(read_part, job, previous, text, number): number
            for number, (previous, text) in enumerate(parts, start=1)
        }
        for future in as_completed(futures):
            try:
                wines, cost, model = future.result()
            except Exception as exc:
                failures.append(exc)
                logger.warning("Catalog wine list part failed: %s", type(exc).__name__)
            else:
                job.cost_usd += cost
                if wines is None:
                    failures.append(ValueError("unusable part answer"))
                else:
                    readings[futures[future]] = wines
            job.sections_done += 1
            job.bottles_found = len(merge_wines(list(readings.values())))
    if not readings:
        first = failures[0] if failures else None
        if isinstance(first, HTTPException):
            raise first
        raise HTTPException(502, "The wine list could not be read. Try again.")
    merged = merge_wines([readings[number] for number in sorted(readings)])
    job.bottles_found = len(merged)
    job.stage = "matching"
    with catalog_photo_scan.SessionLocal() as db:
        _worker_context(db, job)
        index = CatalogIndex(db)
        matched = [index.match(wine) for wine in merged]
    # What the admin can act on comes first; complete entries close the list.
    matched.sort(
        key=lambda wine: (
            wine.status == "known" and not wine.missing_fields,
            STATUS_ORDER[wine.status],
            wine.producer.casefold(),
            wine.name.casefold(),
        )
    )
    return CatalogPhotoScanResult(
        bottles=matched,
        unread_sections=len(failures) + skipped,
        model=model,
        estimated_cost_usd=job.cost_usd,
    )
