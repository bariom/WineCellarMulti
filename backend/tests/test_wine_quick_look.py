"""A quick look at a wine on a shelf: free facts first, AI notes on demand, kept for all."""

import test_auth_and_wines as harness
from fastapi.testclient import TestClient
from sqlalchemy import select

from app.main import app
from app.models import AiAuditLog, WineCatalogEntry
from app.services.openai_client import OpenAIResponse, TokenUsage
from app.services.shared_wine_data import publish_shared_fact
from app.services.wine_quick_look import grapes_text

WINE = {"name": "Barolo Cannubi", "producer": "Brezza", "vintage": "2019", "region": "Piemonte"}


def setup_function():
    harness.setup_function()


def teardown_function():
    harness.teardown_function()


def _client() -> TestClient:
    client = TestClient(app)
    assert harness.register(client).status_code == 201
    return client


def test_notes_are_generated_once_then_served_free_and_kept_in_the_catalog(monkeypatch):
    from app.api.routes import ai as ai_routes

    client = _client()
    assert client.post("/api/v1/wines/catalog/quick-look", json=WINE).json() == {
        "grapes_text": "",
        "notes": "",
        "generated": False,
        "estimated_cost_usd": 0,
    }
    assert (
        client.patch("/api/v1/ai/settings", json={"openai_api_key": "sk-test"}).status_code == 200
    )
    calls = []

    def fake_response(*args, **kwargs):
        calls.append(kwargs)
        return OpenAIResponse(
            text="Barolo austero e floreale.",
            usage=TokenUsage(input_tokens=10, output_tokens=5, total_tokens=15),
        )

    monkeypatch.setattr(ai_routes, "create_response", fake_response)
    explained = client.post("/api/v1/ai/wine-quick-look", json=WINE)
    assert explained.status_code == 200, explained.text
    assert explained.json()["notes"] == "Barolo austero e floreale."
    assert explained.json()["generated"] is True

    # Again, in either route: the shared notes answer, with no second AI call.
    again = client.post("/api/v1/ai/wine-quick-look", json={**WINE, "producer": "BREZZA"})
    assert again.json()["notes"] == "Barolo austero e floreale."
    assert again.json()["generated"] is False
    known = client.post("/api/v1/wines/catalog/quick-look", json=WINE).json()
    assert known["notes"] == "Barolo austero e floreale."
    assert len(calls) == 1

    # Nothing lands in the household; the catalog gains an entry for an admin to approve.
    assert client.get("/api/v1/wishlist").json() == []
    assert client.get("/api/v1/wines").json() == []
    with harness.TestingSessionLocal() as db:
        entry = db.scalar(select(WineCatalogEntry).where(WineCatalogEntry.name == "Barolo Cannubi"))
        assert entry is not None
        assert entry.is_active is False
        assert entry.source == "quick_look"
        assert entry.description == "Barolo austero e floreale."
        assert db.scalar(select(AiAuditLog).where(AiAuditLog.feature == "wine_quick_look"))


def test_grapes_come_from_shared_data_when_the_catalog_has_none():
    client = _client()
    with harness.TestingSessionLocal() as db:
        from uuid import uuid4

        from app.schemas.catalog import WineQuickLookRequest
        from app.services.wine_quick_look import quick_look_wine

        wine = quick_look_wine(uuid4(), WineQuickLookRequest(**WINE))
        publish_shared_fact(
            db,
            wine,
            "grapes",
            {"grapes": [{"name": "Nebbiolo", "percentage_from": 100, "percentage_to": 100}]},
        )
        db.commit()
    known = client.post("/api/v1/wines/catalog/quick-look", json=WINE).json()
    assert known["grapes_text"] == "Nebbiolo 100%"


def test_grapes_text_and_validation():
    assert (
        grapes_text(
            [
                {"name": "Merlot", "percentage_from": 70, "percentage_to": 80},
                {"name": "Cabernet Franc"},
                {"name": " "},
                "Syrah",
            ]
        )
        == "Merlot 70-80%, Cabernet Franc"
    )
    client = _client()
    assert client.post("/api/v1/wines/catalog/quick-look", json={"name": ""}).status_code == 422
    assert (
        client.post("/api/v1/ai/wine-quick-look", json={**WINE, "locale": "fr"}).status_code == 422
    )
