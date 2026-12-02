"""Turn the AI reading of a pasted offer into form values the user can trust.

The AI output is untrusted: every field is checked against the pasted text and the
offer rules, and anything doubtful is dropped with a warning instead of being guessed.
"""

from __future__ import annotations

import re
from datetime import date, timedelta
from decimal import Decimal, InvalidOperation
from typing import Any

from app.schemas.wine_offer import (
    CuratedOfferDraftRow,
    CuratedOfferExtraction,
    WineOfferExtraction,
)

SAME_WINE = {"yes", "no", "unsure"}


def extraction_schema() -> dict[str, Any]:
    nullable_string = {"type": ["string", "null"]}
    return {
        "name": "wine_offer_extraction",
        "schema": {
            "type": "object",
            "additionalProperties": False,
            "properties": {
                "price": {"type": ["number", "null"]},
                "currency": nullable_string,
                "merchant_name": nullable_string,
                "url": nullable_string,
                "valid_until": nullable_string,
                "vat_included": {"type": ["boolean", "null"]},
                "same_wine": {"type": "string", "enum": sorted(SAME_WINE)},
                "warnings": {"type": "array", "items": {"type": "string"}},
            },
            "required": [
                "price",
                "currency",
                "merchant_name",
                "url",
                "valid_until",
                "vat_included",
                "same_wine",
                "warnings",
            ],
        },
    }


def _vat(value: object) -> bool | None:
    """Only an explicit true or false counts; anything else means the text did not say."""
    return value if isinstance(value, bool) else None


def _text(value: object, limit: int) -> str:
    return " ".join(str(value or "").split())[:limit]


def _url_in_text(url: str, source_text: str) -> str:
    """Keep a link only if it is an http(s) link that really appears in the pasted text."""
    url = url.strip().rstrip(".,;)")
    if not re.match(r"^https?://\S+$", url, re.IGNORECASE) or len(url) > 500:
        return ""
    return url if url in source_text else ""


def clean_extraction(
    raw: dict[str, Any],
    *,
    source_text: str,
    today: date,
    max_days: int,
    locale: str,
) -> WineOfferExtraction:
    it = locale == "it"
    warnings = [_text(item, 240) for item in raw.get("warnings") or [] if _text(item, 240)][:5]

    price: Decimal | None = None
    try:
        value = raw.get("price")
        if value is not None:
            price = Decimal(str(value)).quantize(Decimal("0.01"))
    except (InvalidOperation, ValueError):
        price = None
    if price is not None and not (Decimal("0") < price <= Decimal("1000000")):
        price = None

    currency = _text(raw.get("currency"), 8).upper()
    if not re.fullmatch(r"[A-Z]{3}", currency):
        currency = ""

    url = _url_in_text(str(raw.get("url") or ""), source_text)
    if raw.get("url") and not url:
        warnings.append(
            "Link non trovato nel testo: non è stato compilato."
            if it
            else "Link not found in the text: left empty."
        )

    valid_until: date | None = None
    try:
        stated = _text(raw.get("valid_until"), 10)
        valid_until = date.fromisoformat(stated) if stated else None
    except ValueError:
        valid_until = None
    if valid_until is not None and valid_until < today:
        warnings.append(
            "L'offerta risulta già scaduta: verifica la data."
            if it
            else "The offer seems to have expired: check the date."
        )
        valid_until = None
    elif valid_until is not None and valid_until > today + timedelta(days=max_days):
        valid_until = today + timedelta(days=max_days)

    same_wine = str(raw.get("same_wine") or "unsure")
    return WineOfferExtraction(
        price=price,
        currency=currency,
        merchant_name=_text(raw.get("merchant_name"), 160),
        url=url,
        valid_until=valid_until,
        vat_included=_vat(raw.get("vat_included")),
        same_wine=same_wine if same_wine in SAME_WINE else "unsure",
        warnings=warnings,
    )


ROW_TEXT_FIELDS = {
    "name": 200,
    "producer": 200,
    "vintage": 16,
    "format": 80,
    "type": 80,
    "region": 120,
    "appellation": 120,
    "country": 120,
}


def curated_list_schema() -> dict[str, Any]:
    nullable_string = {"type": ["string", "null"]}
    row_fields: dict[str, Any] = {field: nullable_string for field in ROW_TEXT_FIELDS}
    row_fields.update(
        {
            "price": {"type": ["number", "null"]},
            "currency": nullable_string,
            "url": nullable_string,
            "valid_until": nullable_string,
            "vat_included": {"type": ["boolean", "null"]},
        }
    )
    return {
        "name": "curated_offer_list",
        "schema": {
            "type": "object",
            "additionalProperties": False,
            "properties": {
                "merchant_name": nullable_string,
                "rows": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "additionalProperties": False,
                        "properties": row_fields,
                        "required": sorted(row_fields),
                    },
                },
                "warnings": {"type": "array", "items": {"type": "string"}},
            },
            "required": ["merchant_name", "rows", "warnings"],
        },
    }


def _price(value: object) -> Decimal | None:
    try:
        price = Decimal(str(value)).quantize(Decimal("0.01")) if value is not None else None
    except (InvalidOperation, ValueError):
        return None
    return price if price is not None and Decimal("0") < price <= Decimal("1000000") else None


def _currency(value: object) -> str:
    currency = _text(value, 8).upper()
    return currency if re.fullmatch(r"[A-Z]{3}", currency) else ""


def _future_date(value: object, today: date, max_days: int) -> date | None:
    try:
        stated = _text(value, 10)
        parsed = date.fromisoformat(stated) if stated else None
    except ValueError:
        return None
    if parsed is None or parsed < today:
        return None
    return min(parsed, today + timedelta(days=max_days))


def clean_curated_list(
    raw: dict[str, Any], *, source_text: str, today: date, max_days: int
) -> CuratedOfferExtraction:
    """Every row checked like a single offer; rows without a wine name are dropped."""
    rows: list[CuratedOfferDraftRow] = []
    for item in (raw.get("rows") or [])[:100]:
        if not isinstance(item, dict):
            continue
        texts = {field: _text(item.get(field), limit) for field, limit in ROW_TEXT_FIELDS.items()}
        if not texts["name"]:
            continue
        rows.append(
            CuratedOfferDraftRow(
                **texts,
                price=_price(item.get("price")),
                currency=_currency(item.get("currency")),
                url=_url_in_text(str(item.get("url") or ""), source_text),
                valid_until=_future_date(item.get("valid_until"), today, max_days),
                vat_included=_vat(item.get("vat_included")),
            )
        )
    warnings = [_text(item, 240) for item in raw.get("warnings") or [] if _text(item, 240)][:8]
    return CuratedOfferExtraction(
        merchant_name=_text(raw.get("merchant_name"), 160), rows=rows, warnings=warnings
    )
