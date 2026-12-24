import base64
import hashlib
import hmac
import json
import struct
import time
import uuid
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from io import BytesIO
from urllib.parse import parse_qs, urlparse

from fastapi import HTTPException
from fastapi.testclient import TestClient
from openpyxl import load_workbook
from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.api.routes import catalog as catalog_route
from app.api.routes import map_places as map_places_route
from app.api.routes import operations as operations_route
from app.api.routes import wines as wines_route
from app.core.config import settings
from app.core.legal import LEGAL_DOCUMENT_VERSION
from app.core.rate_limit import rate_limiter
from app.db.base import Base
from app.db.session import get_db
from app.main import app
from app.models import (
    AiAuditLog,
    Household,
    Membership,
    OperationalAlertState,
    RedeemCode,
    SharedWineIdentity,
    User,
    UserActivityLog,
    UserAiCreditTransaction,
    UserAiSettings,
    UserEntitlement,
    UserNotification,
    Wine,
    WineTastingEntry,
    WineCatalogEntry,
    WinePhotoLibraryEntry,
    WineRecognitionLog,
    WineSensoryProfile,
)
from app.services.openai_client import OpenAIResponse, TokenUsage
from app.services.storage import _column_below
from app.services.wine_photo_library import library_photo_path
from app.services.wine_consumption import normalize_tasting_history


def recognized_bottle_payload(**updates):
    payload = {
        "status": "recognized",
        "producer": "Fontanafredda",
        "estate": "",
        "wine_name": "Barolo",
        "cuvee": "",
        "vintage": "2019",
        "appellation": "Barolo DOCG",
        "region": "Piemonte",
        "country": "Italia",
        "label_text": ["Fontanafredda", "Barolo", "2019"],
        "alternative_candidates": [],
        "needs_user_confirmation": True,
        "recognition_notes": [],
    }
    payload.update(updates)
    return payload


engine = create_engine(
    "sqlite+pysqlite:///:memory:",
    connect_args={"check_same_thread": False},
    poolclass=StaticPool,
)
TestingSessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False)


def override_get_db():
    db = TestingSessionLocal()
    try:
        yield db
    finally:
        db.close()


def setup_function():
    rate_limiter.clear()
    Base.metadata.drop_all(bind=engine)
    Base.metadata.create_all(bind=engine)
    app.dependency_overrides[get_db] = override_get_db


def teardown_function():
    app.dependency_overrides.clear()


def test_cellar_locations_bins_and_relocations_follow_stock():
    client = TestClient(app)
    assert register(client).status_code == 201

    fridge = client.post(
        "/api/v1/storage/locations",
        json={"name": "Frigo vini", "is_default": True},
    )
    assert fridge.status_code == 201
    fridge_id = fridge.json()["id"]
    shelf = client.post(
        f"/api/v1/storage/locations/{fridge_id}/bins",
        json={"name": "Ripiano 03"},
    )
    assert shelf.status_code == 201
    shelf_id = shelf.json()["id"]
    cellar = client.post("/api/v1/storage/locations", json={"name": "Cantina"})
    assert cellar.status_code == 201
    cellar_id = cellar.json()["id"]
    cellar_bin = client.post(
        f"/api/v1/storage/locations/{cellar_id}/bins",
        json={"name": "A-05"},
    )
    assert cellar_bin.status_code == 201

    created = client.post(
        "/api/v1/wines",
        json={
            "name": "Tignanello",
            "vintage": "2021",
            "quantity": 6,
            "status": "Delivered",
            "storage_allocations": [{"location_id": fridge_id, "bin_id": shelf_id, "quantity": 6}],
        },
    )
    assert created.status_code == 201, created.text
    wine = created.json()
    assert wine["storage_allocations"][0]["quantity"] == 6
    source_id = wine["storage_allocations"][0]["id"]

    relocated = client.post(
        "/api/v1/storage/relocations",
        json={
            "wine_id": wine["id"],
            "source_allocation_id": source_id,
            "quantity": 2,
            "location_id": cellar_id,
            "bin_id": cellar_bin.json()["id"],
        },
    )
    assert relocated.status_code == 200, relocated.text
    allocations = relocated.json()
    assert sorted(item["quantity"] for item in allocations) == [2, 4]
    assert client.get(f"/api/v1/wines/{wine['id']}").json()["quantity"] == 6

    cellar_allocation = next(item for item in allocations if item["location_id"] == cellar_id)
    consumed = client.post(
        f"/api/v1/wines/{wine['id']}/consume",
        json={"storage_allocation_id": cellar_allocation["id"]},
    )
    assert consumed.status_code == 200, consumed.text
    assert consumed.json()["quantity"] == 5
    remaining = {
        item["location_name"]: item["quantity"] for item in consumed.json()["storage_allocations"]
    }
    assert remaining == {"Cantina": 1, "Frigo vini": 4}

    assert client.delete(f"/api/v1/storage/locations/{fridge_id}").status_code == 409
    locations = client.get("/api/v1/storage/locations").json()
    assert {item["name"]: item["bottle_count"] for item in locations} == {
        "Cantina": 1,
        "Frigo vini": 4,
    }


def test_rack_slots_hold_one_bottle_each_including_front_row():
    client = TestClient(app)
    assert register(client).status_code == 201
    fridge = client.post(
        "/api/v1/storage/locations",
        json={"name": "Weinecke", "rack_rows": 6, "rack_columns": 6, "rack_front_slots": 2},
    )
    assert fridge.status_code == 201, fridge.text
    fridge_id = fridge.json()["id"]
    assert fridge.json()["rack_front_slots"] == 2
    wine = client.post(
        "/api/v1/wines",
        json={
            "name": "Barolo",
            "type": "Red",
            "quantity": 3,
            "status": "Delivered",
            "storage_allocations": [{"location_id": fridge_id, "quantity": 3}],
        },
    ).json()
    source_id = wine["storage_allocations"][0]["id"]

    def place(row, column, front=False, quantity=1):
        return client.post(
            "/api/v1/storage/relocations",
            json={
                "wine_id": wine["id"],
                "source_allocation_id": source_id,
                "quantity": quantity,
                "location_id": fridge_id,
                "slot_row": row,
                "slot_column": column,
                "slot_front": front,
            },
        )

    assert place(2, 3).status_code == 200
    assert place(2, 3).status_code == 409  # taken
    assert place(2, 3, front=True).status_code == 422  # only 2 front slots
    assert place(2, 2, front=True).status_code == 200  # in front of the back row
    assert place(7, 1).status_code == 422  # outside the rack
    assert place(1, 1, quantity=2).status_code == 422  # a slot holds one bottle

    slots = client.get(f"/api/v1/storage/locations/{fridge_id}/slots").json()
    assert {(s["slot_row"], s["slot_column"], s["slot_front"]) for s in slots} == {
        (2, 3, False),
        (2, 2, True),
    }
    assert client.get("/api/v1/storage/locations").json()[0]["bottle_count"] == 3

    # A placed bottle moves straight to another free slot; its old slot is freed.
    back = next(s for s in slots if not s["slot_front"])
    moved = client.post(
        "/api/v1/storage/relocations",
        json={
            "wine_id": wine["id"],
            "source_allocation_id": back["allocation_id"],
            "quantity": 1,
            "location_id": fridge_id,
            "slot_row": 5,
            "slot_column": 1,
        },
    )
    assert moved.status_code == 200, moved.text
    slots = client.get(f"/api/v1/storage/locations/{fridge_id}/slots").json()
    assert {(s["slot_row"], s["slot_column"], s["slot_front"]) for s in slots} == {
        (5, 1, False),
        (2, 2, True),
    }
    assert client.get("/api/v1/storage/locations").json()[0]["bottle_count"] == 3
    shrink = client.patch(
        f"/api/v1/storage/locations/{fridge_id}", json={"rack_rows": 1, "rack_columns": 6}
    )
    assert shrink.status_code == 409

    # Drinking takes the unplaced bottle first; the next one frees a slot.
    assert client.post(f"/api/v1/wines/{wine['id']}/consume", json={}).status_code == 200
    assert len(client.get(f"/api/v1/storage/locations/{fridge_id}/slots").json()) == 2
    assert client.post(f"/api/v1/wines/{wine['id']}/consume", json={}).status_code == 200
    assert len(client.get(f"/api/v1/storage/locations/{fridge_id}/slots").json()) == 1


def test_several_bottles_fill_free_slots_along_a_row_or_down_a_column():
    client = TestClient(app)
    assert register(client).status_code == 201
    fridge_id = client.post(
        "/api/v1/storage/locations",
        json={"name": "Weinecke", "rack_rows": 3, "rack_columns": 4, "rack_front_slots": 2},
    ).json()["id"]
    wine = client.post(
        "/api/v1/wines",
        json={
            "name": "Barolo",
            "type": "Red",
            "quantity": 12,
            "status": "Delivered",
            "storage_allocations": [{"location_id": fridge_id, "quantity": 12}],
        },
    ).json()
    source_id = wine["storage_allocations"][0]["id"]

    def place(row, column, quantity, direction=None, front=False):
        return client.post(
            "/api/v1/storage/relocations",
            json={
                "wine_id": wine["id"],
                "source_allocation_id": source_id,
                "quantity": quantity,
                "location_id": fridge_id,
                "slot_row": row,
                "slot_column": column,
                "slot_front": front,
                "slot_direction": direction,
            },
        )

    def taken():
        slots = client.get(f"/api/v1/storage/locations/{fridge_id}/slots").json()
        return sorted((item["slot_row"], item["slot_column"], item["slot_front"]) for item in slots)

    assert place(1, 2, 1).status_code == 200
    assert place(1, 1, 2).status_code == 422  # several bottles need a direction
    # Row 1 from column 1: skips the taken (1, 2).
    assert place(1, 1, 3, "row").status_code == 200
    assert taken() == [(1, 1, False), (1, 2, False), (1, 3, False), (1, 4, False)]
    # Not enough room: nothing is placed.
    refused = place(2, 4, 3, "column")
    assert refused.status_code == 409
    assert "Only 2 free slots" in refused.json()["detail"]
    assert len(taken()) == 4
    assert place(2, 4, 2, "column").status_code == 200
    assert place(1, 1, 2, "row", front=True).status_code == 200
    assert taken() == [
        (1, 1, False), (1, 1, True), (1, 2, False), (1, 2, True), (1, 3, False), (1, 4, False),
        (2, 4, False), (3, 4, False),
    ]
    remaining = client.get(f"/api/v1/storage/allocations?wine_id={wine['id']}").json()
    assert sum(item["quantity"] for item in remaining) == 12
    assert next(item for item in remaining if item["id"] == source_id)["quantity"] == 4


def test_the_visual_rack_needs_a_subscription():
    admin_client = TestClient(app)
    assert register(admin_client).status_code == 201
    client = TestClient(app)
    assert register(client, email="free@example.com", password="strong-password-2").status_code == 201
    pending = next(
        user
        for user in admin_client.get("/api/v1/auth/pending-users").json()
        if user["email"] == "free@example.com"
    )
    assert admin_client.post(f"/api/v1/auth/pending-users/{pending['id']}/approve").status_code == 200
    login = client.post(
        "/api/v1/auth/login", json={"email": "free@example.com", "password": "strong-password-2"}
    )
    assert login.json()["is_free_tier"] is True

    rack = {"rack_rows": 4, "rack_columns": 6}
    assert client.post("/api/v1/storage/locations", json={"name": "Frigo", **rack}).status_code == 403
    fridge = client.post("/api/v1/storage/locations", json={"name": "Frigo"})
    assert fridge.status_code == 201  # plain locations and bins stay free
    fridge_id = fridge.json()["id"]
    assert client.patch(f"/api/v1/storage/locations/{fridge_id}", json=rack).status_code == 403
    assert client.get(f"/api/v1/storage/locations/{fridge_id}/slots").status_code == 403
    wine = client.post(
        "/api/v1/wines",
        json={
            "name": "Barolo",
            "quantity": 1,
            "status": "Delivered",
            "storage_allocations": [{"location_id": fridge_id, "quantity": 1}],
        },
    ).json()
    placed = client.post(
        "/api/v1/storage/relocations",
        json={
            "wine_id": wine["id"],
            "source_allocation_id": wine["storage_allocations"][0]["id"],
            "quantity": 1,
            "location_id": fridge_id,
            "slot_row": 1,
            "slot_column": 1,
        },
    )
    assert placed.status_code == 403
    # A lapsed subscriber can still remove the rack drawing.
    removed = client.patch(
        f"/api/v1/storage/locations/{fridge_id}", json={"rack_rows": None, "rack_columns": None}
    )
    assert removed.status_code == 200


def test_legacy_score_warnings_are_returned_without_rewriting_database():
    client = TestClient(app)
    assert register(client).status_code == 201
    legacy = {"critic": "Decanter", "score": "93/100", "note": "Rose 2016, da verificare"}
    created = client.post("/api/v1/wines", json={"name": "Rose", "producer": "Test", "vintage": "2016", "quantity": 1, "price": 20, "scores": [legacy]})
    assert created.status_code == 201, created.text
    wine_id = created.json()["id"]
    assert created.json()["scores"][0]["verification_status"] == "unverified"
    assert client.get("/api/v1/wines").json()[0]["scores"][0]["verification_status"] == "unverified"
    assert client.get(f"/api/v1/wines/{wine_id}").json()["scores"][0]["verification_status"] == "unverified"
    with TestingSessionLocal() as db:
        persisted = db.get(Wine, uuid.UUID(wine_id))
        assert persisted.scores == [legacy]


def test_score_lookup_checks_page_evidence_and_keeps_strategy(monkeypatch):
    from app.api.routes import ai as ai_routes
    client = TestClient(app)
    assert register(client).status_code == 201
    created = client.post("/api/v1/wines", json={"name": "Les Femelottes", "producer": "Chavy-Chouet", "vintage": "2022", "quantity": 1, "price": 20})
    wine_id = created.json()["id"]
    client.put(f"/api/v1/intelligence/wines/{wine_id}/allocations", json={"allocations": [{"purpose": "drink", "quantity": 1}]})
    quote = "Chavy-Chouet Les Femelottes 2022 Jasper Morris 89-91 points"
    candidate = {"critic": "Jasper Morris", "score": "89-91", "note": "Published range", "source_url": "https://example.com/review", "exact_wine_and_vintage": True, "evidence_quote": quote}
    monkeypatch.setattr(ai_routes, "create_ai_response", lambda *a, **kw: (OpenAIResponse(text=json.dumps({"scores": [candidate]}), usage=TokenUsage(), web_sources=({"url": candidate["source_url"]},)), "platform"))
    monkeypatch.setattr(ai_routes, "public_page_text", lambda url: "Unavailable")
    rejected = client.post(f"/api/v1/ai/wines/{wine_id}/scores", json={"force_refresh": True})
    assert rejected.status_code == 200, rejected.text
    assert rejected.json()["scores"] == []
    assert not rejected.json()["scores_not_applicable"]
    assert rejected.json()["strategy_purposes"] == ["drink"]
    monkeypatch.setattr(ai_routes, "public_page_text", lambda url: quote)
    accepted = client.post(f"/api/v1/ai/wines/{wine_id}/scores", json={"force_refresh": True})
    assert accepted.status_code == 200, accepted.text
    assert accepted.json()["scores"][0]["verification_method"] == "page_evidence_v1"
    assert accepted.json()["strategy_purposes"] == ["drink"]


def test_en_primeur_flag_is_saved_and_kept_after_delivery():
    client = TestClient(app)
    assert register(client).status_code == 201
    created = client.post(
        "/api/v1/wines",
        json={
            "name": "Pichon Baron",
            "vintage": "2024",
            "quantity": 6,
            "price": 90,
            "status": "Ordered",
            "en_primeur": True,
        },
    )
    assert created.status_code == 201, created.text
    assert created.json()["en_primeur"] is True
    wine_id = created.json()["id"]
    delivered = client.patch(f"/api/v1/wines/{wine_id}", json={"status": "Delivered"})
    assert delivered.status_code == 200, delivered.text
    assert delivered.json()["en_primeur"] is True
    # An explicit null leaves the flag as it is; false clears it.
    unchanged = client.patch(f"/api/v1/wines/{wine_id}", json={"en_primeur": None})
    assert unchanged.json()["en_primeur"] is True
    cleared = client.patch(f"/api/v1/wines/{wine_id}", json={"en_primeur": False})
    assert cleared.json()["en_primeur"] is False
    plain = client.post("/api/v1/wines", json={"name": "Barolo", "quantity": 1})
    assert plain.json()["en_primeur"] is False


def test_cellar_intelligence_allocates_quantities_and_builds_snapshot():
    client = TestClient(app)
    assert register(client).status_code == 201
    created = client.post(
        "/api/v1/wines",
        json={
            "name": "Sassicaia",
            "producer": "Tenuta San Guido",
            "vintage": "2020",
            "quantity": 6,
            "price": 200,
            "current_value": 260,
            "status": "Delivered",
            "drink_from": 2025,
            "drink_peak_from": 2028,
            "drink_peak_to": 2038,
            "drink_to": 2045,
        },
    )
    assert created.status_code == 201, created.text
    wine_id = created.json()["id"]

    allocations = client.put(
        f"/api/v1/intelligence/wines/{wine_id}/allocations",
        json={
            "allocations": [
                {"purpose": "drink", "quantity": 2},
                {"purpose": "investment", "quantity": 4, "horizon_year": 2032},
            ]
        },
    )
    assert allocations.status_code == 200, allocations.text
    assert sorted((item["purpose"], item["quantity"]) for item in allocations.json()) == [
        ("drink", 2),
        ("investment", 4),
    ]
    listed = client.get("/api/v1/wines")
    assert listed.status_code == 200, listed.text
    assert listed.json()[0]["strategy_purposes"] == ["drink", "investment"]
    assert listed.json()[0]["strategy_purpose_quantities"] == {"drink": 2, "investment": 4}
    detail = client.get(f"/api/v1/wines/{wine_id}")
    assert detail.status_code == 200
    assert detail.json()["strategy_purposes"] == ["drink", "investment"]
    assert detail.json()["strategy_purpose_quantities"] == {"drink": 2, "investment": 4}
    updated = client.patch(f"/api/v1/wines/{wine_id}", json={"notes": "Updated notes"})
    assert updated.status_code == 200, updated.text
    assert updated.json()["strategy_purposes"] == ["drink", "investment"]
    assert updated.json()["strategy_purpose_quantities"] == {"drink": 2, "investment": 4}

    snapshot = client.get("/api/v1/intelligence/cellar")
    assert snapshot.status_code == 200, snapshot.text
    result = snapshot.json()
    assert result["bottle_count"] == 6
    assert result["allocation_coverage_pct"] == 100
    assert result["purpose_totals"]["drink"] == 2
    assert result["purpose_totals"]["investment"] == 4
    assert result["wines"][0]["unallocated_quantity"] == 0

    consumed = client.post(f"/api/v1/wines/{wine_id}/consume", json={})
    assert consumed.status_code == 200, consumed.text
    remaining_allocations = client.get(f"/api/v1/intelligence/wines/{wine_id}/allocations").json()
    assert sorted((item["purpose"], item["quantity"]) for item in remaining_allocations) == [
        ("drink", 1),
        ("investment", 4),
    ]


def test_consume_multiple_bottles_from_intelligence_action():
    client = TestClient(app)
    assert register(client).status_code == 201
    created = client.post(
        "/api/v1/wines",
        json={"name": "Barbera", "quantity": 4, "status": "Delivered"},
    )
    assert created.status_code == 201
    wine_id = created.json()["id"]
    assert (
        client.put(
            f"/api/v1/intelligence/wines/{wine_id}/allocations",
            json={"allocations": [{"purpose": "drink", "quantity": 3}]},
        ).status_code
        == 200
    )

    consumed = client.post(
        f"/api/v1/wines/{wine_id}/consume",
        json={"quantity": 2, "note": "Cellar Intelligence action"},
    )
    assert consumed.status_code == 200, consumed.text
    assert consumed.json()["quantity"] == 2
    assert len(consumed.json()["tasting_history"]) == 2
    remaining_allocations = client.get(f"/api/v1/intelligence/wines/{wine_id}/allocations").json()
    assert [(item["purpose"], item["quantity"]) for item in remaining_allocations] == [("drink", 1)]

    rejected = client.post(f"/api/v1/wines/{wine_id}/consume", json={"quantity": 3})
    assert rejected.status_code == 400
    assert client.get(f"/api/v1/wines/{wine_id}").json()["quantity"] == 2


def test_cellar_intelligence_rejects_overallocation():
    client = TestClient(app)
    assert register(client).status_code == 201
    created = client.post(
        "/api/v1/wines",
        json={"name": "Ornellaia", "vintage": "2019", "quantity": 3, "status": "Delivered"},
    )
    assert created.status_code == 201
    response = client.put(
        f"/api/v1/intelligence/wines/{created.json()['id']}/allocations",
        json={
            "allocations": [
                {"purpose": "drink", "quantity": 2},
                {"purpose": "investment", "quantity": 2},
            ]
        },
    )
    assert response.status_code == 422
    assert "exceed available bottles" in response.text


def test_cellar_intelligence_preferences_and_bulk_assignment_are_household_scoped():
    client = TestClient(app)
    assert register(client).status_code == 201
    first = client.post(
        "/api/v1/wines",
        json={"name": "Barolo", "producer": "Test", "quantity": 3, "status": "Delivered"},
    )
    second = client.post(
        "/api/v1/wines",
        json={"name": "Brunello", "producer": "Test", "quantity": 2, "status": "Delivered"},
    )
    assert first.status_code == 201
    assert second.status_code == 201

    preferences = client.put(
        "/api/v1/intelligence/preferences",
        json={
            "annual_drink_target": 36,
            "protected_capital_pct": 70,
            "special_occasion_target": 8,
            "planning_horizon_years": 7,
            "refresh_interval_days": 14,
        },
    )
    assert preferences.status_code == 200, preferences.text
    assert client.get("/api/v1/intelligence/preferences").json()["annual_drink_target"] == 36

    assigned = client.put(
        "/api/v1/intelligence/allocations/bulk",
        json={
            "wine_ids": [first.json()["id"], second.json()["id"]],
            "purpose": "maturation",
        },
    )
    assert assigned.status_code == 200, assigned.text
    assert assigned.json() == {
        "changed_wines": 2,
        "assigned_bottles": 5,
        "purpose": "maturation",
    }
    snapshot = client.get("/api/v1/intelligence/cellar").json()
    assert snapshot["purpose_totals"]["maturation"] == 5
    assert snapshot["preferences"]["planning_horizon_years"] == 7
    assert len(snapshot["fingerprint"]) == 24

    mixed_purposes = client.put(
        f"/api/v1/intelligence/wines/{second.json()['id']}/allocations",
        json={"allocations": [{"purpose": "investment", "quantity": 2}]},
    )
    assert mixed_purposes.status_code == 200, mixed_purposes.text

    reassigned = client.put(
        "/api/v1/intelligence/allocations/bulk/reassign",
        json={
            "wine_ids": [first.json()["id"], second.json()["id"]],
            "purpose": "drink",
        },
    )
    assert reassigned.status_code == 200, reassigned.text
    assert reassigned.json() == {
        "changed_wines": 2,
        "assigned_bottles": 5,
        "purpose": "drink",
    }
    moved_snapshot = client.get("/api/v1/intelligence/cellar").json()
    assert moved_snapshot["purpose_totals"]["maturation"] == 0
    assert moved_snapshot["purpose_totals"]["investment"] == 0
    assert moved_snapshot["purpose_totals"]["drink"] == 5

    missing = client.put(
        "/api/v1/intelligence/allocations/bulk",
        json={"wine_ids": [str(uuid.uuid4())], "purpose": "drink"},
    )
    assert missing.status_code == 404


def test_cellar_intelligence_ai_respects_quantitative_purposes(monkeypatch):
    from app.api.routes import ai as ai_routes

    client = TestClient(app)
    assert register(client).status_code == 201
    empty_saved_plan = client.get("/api/v1/ai/cellar-intelligence/latest")
    assert empty_saved_plan.status_code == 200
    assert empty_saved_plan.json() is None
    created = client.post(
        "/api/v1/wines",
        json={
            "name": "Sassicaia",
            "vintage": "2020",
            "quantity": 6,
            "status": "Delivered",
            "drink_from": 2034,
            "drink_to": 2045,
        },
    )
    wine_id = created.json()["id"]
    other = client.post(
        "/api/v1/wines",
        json={"name": "Wine outside selection", "quantity": 1, "status": "Delivered"},
    )
    assert other.status_code == 201
    assert (
        client.put(
            f"/api/v1/intelligence/wines/{wine_id}/allocations",
            json={
                "allocations": [
                    {"purpose": "drink", "quantity": 2},
                    {"purpose": "investment", "quantity": 3},
                ]
            },
        ).status_code
        == 200
    )

    captured_request: dict = {}

    def fake_create_ai_response(*args, **kwargs):
        captured_request.update(kwargs)
        return (
            OpenAIResponse(
                text=json.dumps(
                    {
                        "overview": "Cantina ben allocata.",
                        "immediate_action": (
                            f"Classifica subito le 4 bottiglie {wine_id} per maturazione."
                        ),
                        "risk_note": "Nessun rendimento è garantito.",
                        "recommendations": [
                            {
                                "wine_id": wine_id,
                                "action": "drink",
                                "priority": "high",
                                "quantity": 5,
                                "reason": "Finestra aperta.",
                            },
                            {
                                "wine_id": wine_id,
                                "action": "monitor",
                                "priority": "medium",
                                "quantity": 4,
                                "reason": "Controlla il valore.",
                            },
                            {
                                "wine_id": wine_id,
                                "action": "reclassify",
                                "priority": "medium",
                                "quantity": 3,
                                "reason": "La finestra e il valore suggeriscono di rivalutare l'obiettivo.",
                                "recommended_purpose": "maturation",
                            },
                            {
                                "wine_id": other.json()["id"],
                                "action": "reclassify",
                                "priority": "high",
                                "quantity": 1,
                                "reason": "Fuori selezione.",
                                "recommended_purpose": "drink",
                            },
                            {
                                "wine_id": wine_id,
                                "action": "decide",
                                "priority": "low",
                                "quantity": 1,
                                "reason": "Da destinare alla maturazione.",
                            },
                        ],
                    }
                ),
                model="gpt-5.6-luna",
                reasoning_effort="none",
                usage=TokenUsage(input_tokens=300, output_tokens=100, total_tokens=400),
            ),
            "user_key",
        )

    monkeypatch.setattr(ai_routes, "create_ai_response", fake_create_ai_response)
    response = client.post(
        "/api/v1/ai/cellar-intelligence",
        json={"locale": "it", "focus": "balanced", "wine_ids": [wine_id]},
    )
    assert response.status_code == 200, response.text
    assert captured_request["max_output_tokens"] == ai_routes.CELLAR_INTELLIGENCE_MAX_OUTPUT_TOKENS
    assert captured_request["max_output_tokens"] == 4096
    assert captured_request["timeout_seconds"] == ai_routes.CELLAR_INTELLIGENCE_TIMEOUT_SECONDS
    assert captured_request["reasoning_effort"] == "low"
    assert "Sassicaia" in captured_request["user_prompt"]
    assert "Wine outside selection" not in captured_request["user_prompt"]
    recommendations = response.json()["recommendations"]
    assert [
        (item["action"], item["quantity"], item["recommended_purpose"]) for item in recommendations
    ] == [
        ("drink", 2, None),
        ("monitor", 3, None),
        ("reclassify", 3, "maturation"),
        ("decide", 1, "maturation"),
    ]
    assert (
        response.json()["immediate_action"]
        == "Classifica subito le 4 bottiglie Sassicaia 2020 per maturazione."
    )
    assert response.json()["input_fingerprint"]
    assert recommendations[0]["confidence"] == "low"
    assert recommendations[0]["data_quality_score"] == 52
    assert set(recommendations[0]["missing_inputs"]) == {
        "producer",
        "current_value",
        "purchase_price",
    }
    saved_plan = client.get("/api/v1/ai/cellar-intelligence/latest")
    assert saved_plan.status_code == 200, saved_plan.text
    assert saved_plan.json() == response.json()
    applied_plan = client.put(
        "/api/v1/ai/cellar-intelligence/latest",
        json={"applied_recommendation_keys": ["test-recommendation"]},
    )
    assert applied_plan.status_code == 200, applied_plan.text
    assert applied_plan.json()["applied_recommendation_keys"] == ["test-recommendation"]
    assert client.get("/api/v1/ai/cellar-intelligence/latest").json()[
        "applied_recommendation_keys"
    ] == ["test-recommendation"]
    changed = client.patch(f"/api/v1/wines/{wine_id}", json={"current_value": 275})
    assert changed.status_code == 200, changed.text
    stale_plan = client.get("/api/v1/ai/cellar-intelligence/latest").json()
    assert stale_plan["stale"] is True
    assert "cellar_data_changed" in stale_plan["stale_reasons"]
    history = client.get("/api/v1/ai/cellar-intelligence/history").json()
    assert len(history) == 1
    assert history[0]["generated_at"] == response.json()["generated_at"]


def test_cellar_intelligence_keeps_wine_at_start_of_long_peak(monkeypatch):
    from app.api.routes import ai as ai_routes

    client = TestClient(app)
    assert register(client).status_code == 201
    current_year = datetime.now(UTC).year
    created = client.post(
        "/api/v1/wines",
        json={
            "name": "Testamatta",
            "quantity": 2,
            "status": "Delivered",
            "drink_from": current_year - 3,
            "drink_peak_from": current_year,
            "drink_peak_to": current_year + 8,
            "drink_to": current_year + 14,
        },
    )
    wine_id = created.json()["id"]
    assert (
        client.put(
            f"/api/v1/intelligence/wines/{wine_id}/allocations",
            json={"allocations": [{"purpose": "drink", "quantity": 2}]},
        ).status_code
        == 200
    )

    def fake_create_ai_response(*args, **kwargs):
        return (
            OpenAIResponse(
                text=json.dumps(
                    {
                        "overview": "Piano.",
                        "immediate_action": "Bevi Testamatta.",
                        "risk_note": "Nota.",
                        "recommendations": [
                            {
                                "wine_id": wine_id,
                                "action": "drink",
                                "priority": "medium",
                                "quantity": 2,
                                "reason": "Al picco.",
                                "recommended_purpose": "",
                            },
                        ],
                    }
                ),
                model="gpt-5.6-luna",
                reasoning_effort="none",
                usage=TokenUsage(input_tokens=100, output_tokens=50, total_tokens=150),
            ),
            "user_key",
        )

    monkeypatch.setattr(ai_routes, "create_ai_response", fake_create_ai_response)
    response = client.post("/api/v1/ai/cellar-intelligence", json={"locale": "it"})
    assert response.status_code == 200, response.text
    recommendation = response.json()["recommendations"][0]
    assert recommendation["action"] == "reclassify"
    assert recommendation["recommended_purpose"] == "maturation"
    assert "inizio di un picco lungo" in recommendation["reason"]


def test_cellar_intelligence_omits_redundant_maturation_hold(monkeypatch):
    from app.api.routes import ai as ai_routes

    client = TestClient(app)
    assert register(client).status_code == 201
    created = client.post(
        "/api/v1/wines",
        json={
            "name": "Chateau Cos d'Estournel",
            "vintage": "2025",
            "quantity": 6,
            "status": "Delivered",
            "drink_from": datetime.now(UTC).year + 8,
            "drink_to": datetime.now(UTC).year + 20,
        },
    )
    assert created.status_code == 201
    wine_id = created.json()["id"]
    assert (
        client.put(
            f"/api/v1/intelligence/wines/{wine_id}/allocations",
            json={"allocations": [{"purpose": "maturation", "quantity": 6}]},
        ).status_code
        == 200
    )

    def fake_create_ai_response(*args, **kwargs):
        return (
            OpenAIResponse(
                text=json.dumps(
                    {
                        "overview": "Piano equilibrato.",
                        "immediate_action": "Mantieni Chateau Cos d'Estournel.",
                        "risk_note": "Nota.",
                        "recommendations": [
                            {
                                "wine_id": wine_id,
                                "action": "hold",
                                "priority": "low",
                                "quantity": 6,
                                "reason": "Troppo giovane, va lasciato maturare.",
                                "recommended_purpose": "",
                            }
                        ],
                    }
                ),
                model="gpt-5.6-luna",
                reasoning_effort="none",
                usage=TokenUsage(input_tokens=100, output_tokens=50, total_tokens=150),
            ),
            "user_key",
        )

    monkeypatch.setattr(ai_routes, "create_ai_response", fake_create_ai_response)
    response = client.post("/api/v1/ai/cellar-intelligence", json={"locale": "it"})
    assert response.status_code == 200, response.text
    assert response.json()["recommendations"] == []


def test_restaurant_sale_tracks_margin_and_can_be_voided():
    client = TestClient(app)
    assert register(client).status_code == 201

    private_wine = client.post(
        "/api/v1/wines",
        json={"name": "Barolo", "vintage": "2019", "quantity": 3, "price": 20, "sale_price": 50},
    )
    assert private_wine.status_code == 201
    wine_id = private_wine.json()["id"]
    listed_wine = client.get("/api/v1/wines").json()[0]
    assert listed_wine["sale_price"] == "50.00"
    private_sale = client.post("/api/v1/sales", json={"wine_id": wine_id, "quantity": 1})
    assert private_sale.status_code == 201
    assert private_sale.json()["quantity"] == 1
    private_summary = client.get("/api/v1/sales/summary")
    assert private_summary.status_code == 200
    assert private_summary.json()["currencies"][0]["bottles"] == 1
    assert (
        client.post(
            f"/api/v1/sales/{private_sale.json()['id']}/void", json={"reason": "Verifica privata"}
        ).status_code
        == 200
    )

    changed = client.patch("/api/v1/household", json={"operating_mode": "restaurant"})
    assert changed.status_code == 200
    assert changed.json()["operating_mode"] == "restaurant"
    assert client.get("/api/v1/session").json()["active_household_mode"] == "restaurant"

    sold = client.post(
        "/api/v1/sales",
        json={"wine_id": wine_id, "quantity": 2, "unit_sale_price": 55, "note": "Tavolo 4"},
    )
    assert sold.status_code == 201
    sale = sold.json()
    assert sale["revenue"] == "110.00"
    assert sale["cost"] == "40.00"
    assert sale["gross_margin"] == "70.00"
    assert client.get(f"/api/v1/wines/{wine_id}").json()["quantity"] == 1

    summary = client.get("/api/v1/sales/summary")
    assert summary.status_code == 200
    assert summary.json()["currencies"][0]["gross_margin"] == "70.00"
    assert summary.json()["currencies"][0]["bottles"] == 2
    assert summary.json()["sales_by_type"][0]["bottles"] == 2
    assert summary.json()["sales_by_region"][0]["bottles"] == 2
    assert summary.json()["sales_by_producer"][0]["bottles"] == 2
    assert summary.json()["top_wines"][0]["bottles"] == 2
    assert summary.json()["least_sold_wines"][0]["current_stock"] == 1

    wine_history = client.get(f"/api/v1/sales/wine/{wine_id}/history")
    assert wine_history.status_code == 200
    assert wine_history.json()["revenue"] == "110.00"
    assert wine_history.json()["gross_margin"] == "70.00"
    assert wine_history.json()["bottles"] == 2
    assert wine_history.json()["glasses"] == 0
    assert wine_history.json()["series"][-1]["revenue"] == "110.00"

    voided = client.post(f"/api/v1/sales/{sale['id']}/void", json={"reason": "Errore cassa"})
    assert voided.status_code == 200
    assert voided.json()["voided_at"] is not None
    assert client.get(f"/api/v1/wines/{wine_id}").json()["quantity"] == 3
    assert client.get("/api/v1/sales/summary").json()["currencies"] == []


def test_restaurant_sale_can_be_edited_without_losing_stock_integrity():
    client = TestClient(app)
    assert register(client).status_code == 201
    assert (
        client.patch("/api/v1/household", json={"operating_mode": "restaurant"}).status_code == 200
    )
    restaurant_settings = client.patch(
        "/api/v1/household",
        json={
            "restaurant_default_pour_size_ml": 100,
            "restaurant_service_loss_ml": 50,
            "restaurant_default_reorder_threshold": 2,
        },
    )
    assert restaurant_settings.status_code == 200
    assert restaurant_settings.json()["restaurant_default_pour_size_ml"] == 100
    assert restaurant_settings.json()["restaurant_service_loss_ml"] == 50
    assert restaurant_settings.json()["restaurant_default_reorder_threshold"] == 2
    created = client.post(
        "/api/v1/wines",
        json={
            "name": "Editable Barbaresco",
            "vintage": "2022",
            "quantity": 5,
            "price": 20,
            "sale_price": 55,
            "currency": "CHF",
        },
    )
    assert created.status_code == 201
    wine_id = created.json()["id"]
    sold = client.post(
        "/api/v1/sales",
        json={"wine_id": wine_id, "quantity": 2, "unit_sale_price": 55, "sold_at": "2026-08-04"},
    )
    assert sold.status_code == 201

    updated = client.put(
        f"/api/v1/sales/{sold.json()['id']}",
        json={
            "quantity": 3,
            "unit_sale_price": 62,
            "sold_at": "2026-08-06",
            "note": "Corretto dopo chiusura cassa",
        },
    )
    assert updated.status_code == 200
    assert updated.json()["quantity"] == 3
    assert updated.json()["unit_sale_price"] == "62.00"
    assert updated.json()["revenue"] == "186.00"
    assert updated.json()["sold_at"] == "2026-08-06"
    assert client.get(f"/api/v1/wines/{wine_id}").json()["quantity"] == 2

    reduced = client.put(
        f"/api/v1/sales/{sold.json()['id']}",
        json={
            "quantity": 1,
            "unit_sale_price": 60,
            "sold_at": "2026-08-07",
            "note": "Una bottiglia",
        },
    )
    assert reduced.status_code == 200
    assert reduced.json()["quantity"] == 1
    assert reduced.json()["revenue"] == "60.00"
    assert client.get(f"/api/v1/wines/{wine_id}").json()["quantity"] == 4
    assert (
        client.post(
            f"/api/v1/sales/{sold.json()['id']}/void", json={"reason": "Vendita annullata"}
        ).status_code
        == 200
    )
    assert client.get(f"/api/v1/wines/{wine_id}").json()["quantity"] == 5


def test_restaurant_glass_sales_track_pours_open_bottle_and_margin():
    client = TestClient(app)
    assert register(client).status_code == 201
    assert (
        client.patch("/api/v1/household", json={"operating_mode": "restaurant"}).status_code == 200
    )
    created = client.post(
        "/api/v1/wines",
        json={
            "name": "Sauvignon al calice",
            "quantity": 2,
            "format": "Bottiglia (750ml)",
            "price": 20,
            "sale_price": 54,
            "glass_price": 12,
        },
    )
    assert created.status_code == 201
    wine_id = created.json()["id"]
    assert created.json()["pour_size_ml"] == 100

    first_sale = client.post(
        "/api/v1/sales",
        json={"wine_id": wine_id, "quantity": 7, "sale_kind": "glass"},
    )
    assert first_sale.status_code == 201
    assert first_sale.json()["sale_kind"] == "glass"
    assert first_sale.json()["pour_size_ml"] == 100
    assert first_sale.json()["bottle_yield_ml"] == 700
    assert first_sale.json()["stock_bottles_consumed"] == 1
    assert first_sale.json()["cost"] == "20.00"
    after_first = client.get(f"/api/v1/wines/{wine_id}").json()
    assert after_first["quantity"] == 1
    assert after_first["open_bottle_ml"] == 0

    second_sale = client.post(
        "/api/v1/sales",
        json={"wine_id": wine_id, "quantity": 1, "sale_kind": "glass"},
    )
    assert second_sale.status_code == 201
    assert second_sale.json()["stock_bottles_consumed"] == 0
    after_second = client.get(f"/api/v1/wines/{wine_id}").json()
    assert after_second["quantity"] == 1
    assert after_second["open_bottle_ml"] == 600

    summary = client.get("/api/v1/sales/summary").json()
    assert summary["currencies"][0]["bottles"] == 0
    assert summary["currencies"][0]["glasses"] == 8
    assert summary["currencies"][0]["average_glass_price"] == "12.00"
    assert summary["top_wines"][0]["glasses"] == 8

    out_of_order_void = client.post(
        f"/api/v1/sales/{first_sale.json()['id']}/void",
        json={"reason": "Ordine di annullamento errato"},
    )
    assert out_of_order_void.status_code == 409

    assert (
        client.post(
            f"/api/v1/sales/{second_sale.json()['id']}/void",
            json={"reason": "Calice registrato per errore"},
        ).status_code
        == 200
    )
    after_void = client.get(f"/api/v1/wines/{wine_id}").json()
    assert after_void["quantity"] == 1
    assert after_void["open_bottle_ml"] == 0

    unavailable_bottles = client.post(
        "/api/v1/sales",
        json={"wine_id": wine_id, "quantity": 2, "sale_kind": "bottle"},
    )
    assert unavailable_bottles.status_code == 409


def test_restaurant_yield_settings_define_new_wine_pour_and_saleable_volume():
    client = TestClient(app)
    assert register(client).status_code == 201
    assert (
        client.patch(
            "/api/v1/household",
            json={"restaurant_service_loss_ml": 50},
        ).status_code
        == 409
    )
    assert (
        client.patch(
            "/api/v1/household",
            json={"operating_mode": "restaurant"},
        ).status_code
        == 200
    )
    settings_response = client.patch(
        "/api/v1/household",
        json={
            "restaurant_default_pour_size_ml": 125,
            "restaurant_service_loss_ml": 50,
            "restaurant_default_reorder_threshold": 4,
        },
    )
    assert settings_response.status_code == 200

    created = client.post(
        "/api/v1/wines",
        json={
            "name": "Riesling al calice",
            "quantity": 1,
            "format": "Bottiglia (750ml)",
            "price": 20,
            "glass_price": 11,
        },
    )
    assert created.status_code == 201
    assert created.json()["pour_size_ml"] == 125
    assert created.json()["reorder_threshold"] == 4

    sold = client.post(
        "/api/v1/sales",
        json={"wine_id": created.json()["id"], "quantity": 5, "sale_kind": "glass"},
    )
    assert sold.status_code == 201
    assert sold.json()["bottle_yield_ml"] == 700
    assert sold.json()["discarded_volume_ml"] == 75
    assert sold.json()["stock_bottles_consumed"] == 1
    wine = client.get(f"/api/v1/wines/{created.json()['id']}").json()
    assert wine["quantity"] == 0
    assert wine["open_bottle_ml"] == 0
    assert (
        client.post(
            f"/api/v1/sales/{sold.json()['id']}/void",
            json={"reason": "Verifica resa commerciale"},
        ).status_code
        == 200
    )
    restored = client.get(f"/api/v1/wines/{created.json()['id']}").json()
    assert restored["quantity"] == 1
    assert restored["open_bottle_ml"] == 0


def test_restaurant_stock_ledger_tracks_lots_fifo_and_manual_losses():
    client = TestClient(app)
    assert register(client).status_code == 201
    assert (
        client.patch("/api/v1/household", json={"operating_mode": "restaurant"}).status_code == 200
    )
    created = client.post(
        "/api/v1/wines",
        json={
            "name": "FIFO Barolo",
            "producer": "Cantina Test",
            "vintage": "2020",
            "quantity": 2,
            "price": 20,
            "sale_price": 60,
            "currency": "CHF",
            "order_date": "2026-07-01",
            "initial_stock_reference": "FT-INITIAL",
        },
    )
    assert created.status_code == 201
    wine_id = created.json()["id"]

    purchase = client.post(
        "/api/v1/inventory/movements",
        json={
            "wine_id": wine_id,
            "movement_type": "purchase",
            "quantity": 2,
            "occurred_on": "2026-08-01",
            "unit_cost": 30,
            "supplier": "Fornitore SA",
            "reference": "FT-42",
        },
    )
    assert purchase.status_code == 201
    assert purchase.json()[0]["quantity_delta"] == 2
    assert client.get(f"/api/v1/wines/{wine_id}").json()["quantity"] == 4

    sold = client.post(
        "/api/v1/sales",
        json={"wine_id": wine_id, "quantity": 3, "unit_sale_price": 60},
    )
    assert sold.status_code == 201
    assert sold.json()["unit_purchase_cost"] == "23.33"
    assert sold.json()["cost"] == "70.00"

    loss = client.post(
        "/api/v1/inventory/movements",
        json={
            "wine_id": wine_id,
            "movement_type": "breakage",
            "quantity": 1,
            "note": "Bottiglia danneggiata",
        },
    )
    assert loss.status_code == 201
    assert loss.json()[0]["quantity_delta"] == -1
    assert client.get(f"/api/v1/wines/{wine_id}").json()["quantity"] == 0

    movements = client.get(f"/api/v1/inventory/movements?wine_id={wine_id}")
    assert movements.status_code == 200
    movement_types = [item["movement_type"] for item in movements.json()]
    assert "initial_purchase" in movement_types
    assert "purchase" in movement_types
    assert movement_types.count("sale") == 2
    assert "breakage" in movement_types
    initial_purchase = next(
        item for item in movements.json() if item["movement_type"] == "initial_purchase"
    )
    assert initial_purchase["reference"] == "FT-INITIAL"

    lots = client.get(f"/api/v1/inventory/lots?wine_id={wine_id}&include_empty=true")
    assert lots.status_code == 200
    assert [item["quantity_remaining"] for item in lots.json()] == [0, 0]

    voided = client.post(
        f"/api/v1/sales/{sold.json()['id']}/void",
        json={"reason": "Vendita errata"},
    )
    assert voided.status_code == 200
    assert client.get(f"/api/v1/wines/{wine_id}").json()["quantity"] == 3
    restored_lots = client.get(f"/api/v1/inventory/lots?wine_id={wine_id}").json()
    assert [item["quantity_remaining"] for item in restored_lots] == [2, 1]


def test_restaurant_excel_export_contains_sales_inventory_and_reorder_sheets():
    client = TestClient(app)
    assert register(client).status_code == 201
    assert (
        client.patch("/api/v1/household", json={"operating_mode": "restaurant"}).status_code == 200
    )
    low_stock = client.post(
        "/api/v1/wines",
        json={
            "name": "Excel Barolo",
            "producer": "Export Estate",
            "vintage": "2019",
            "quantity": 2,
            "price": 20,
            "sale_price": 55,
            "currency": "CHF",
            "type": "Red",
        },
    )
    assert low_stock.status_code == 201
    assert low_stock.json()["reorder_threshold"] == 2
    custom_threshold = client.post(
        "/api/v1/wines",
        json={
            "name": "Custom Reorder",
            "quantity": 3,
            "price": 18,
            "sale_price": 48,
            "reorder_threshold": 3,
        },
    )
    assert custom_threshold.status_code == 201
    clearing_out = client.post(
        "/api/v1/wines",
        json={
            "name": "Fine Catalogo",
            "quantity": 1,
            "price": 15,
            "sale_price": 42,
            "commercial_status": "clearing_out",
        },
    )
    assert clearing_out.status_code == 201
    assert clearing_out.json()["commercial_status"] == "clearing_out"
    assert clearing_out.json()["reorder_enabled"] is False
    assert (
        client.post(
            "/api/v1/wines",
            json={"name": "Missing Price", "quantity": 4, "price": 12, "currency": "CHF"},
        ).status_code
        == 201
    )
    assert (
        client.post(
            "/api/v1/sales",
            json={"wine_id": low_stock.json()["id"], "quantity": 1, "sold_at": "2026-08-10"},
        ).status_code
        == 201
    )

    exported = client.get(
        "/api/v1/sales/export.xlsx",
        params={"from_date": "2026-08-01", "to_date": "2026-08-31", "locale": "it"},
    )
    assert exported.status_code == 200
    assert exported.headers["content-type"].startswith(
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    )
    workbook = load_workbook(BytesIO(exported.content), read_only=True, data_only=True)
    assert workbook.sheetnames == [
        "Riepilogo",
        "Vendite",
        "Produttori",
        "Inventario",
        "Da riordinare",
        "Prezzi mancanti",
    ]
    assert workbook["Vendite"]["B2"].value == "Excel Barolo"
    assert workbook["Produttori"]["A2"].value == "Export Estate"
    assert workbook["Da riordinare"]["A2"].value == "Excel Barolo"
    assert workbook["Da riordinare"]["A3"].value == "Custom Reorder"
    assert workbook["Da riordinare"]["A4"].value is None
    assert workbook["Prezzi mancanti"]["A2"].value == "Missing Price"


def test_restaurant_commercial_status_controls_reorder_without_removing_stock():
    client = TestClient(app)
    assert register(client).status_code == 201
    changed = client.patch("/api/v1/household", json={"operating_mode": "restaurant"})
    assert changed.status_code == 200
    created = client.post(
        "/api/v1/wines",
        json={"name": "Carta stagionale", "quantity": 4, "reorder_threshold": 5},
    )
    assert created.status_code == 201
    wine_id = created.json()["id"]

    clearing_out = client.patch(
        f"/api/v1/wines/{wine_id}",
        json={"commercial_status": "clearing_out", "reorder_enabled": True},
    )
    assert clearing_out.status_code == 200
    assert clearing_out.json()["quantity"] == 4
    assert clearing_out.json()["commercial_status"] == "clearing_out"
    assert clearing_out.json()["reorder_enabled"] is False

    reactivated = client.patch(
        f"/api/v1/wines/{wine_id}",
        json={"commercial_status": "active", "reorder_enabled": True},
    )
    assert reactivated.status_code == 200
    assert reactivated.json()["reorder_enabled"] is True


def test_restaurant_mode_requires_per_user_access_and_keeps_app_admin_access():
    client = TestClient(app)
    registered = register(client)
    assert registered.status_code == 201
    assert registered.json()["is_app_admin"] is True
    assert registered.json()["restaurant_mode_available"] is True

    admin_change = client.patch("/api/v1/household", json={"operating_mode": "restaurant"})
    assert admin_change.status_code == 200

    with TestingSessionLocal() as db:
        user = db.scalar(select(User).where(User.email == "owner@example.com"))
        household = db.scalar(select(Household))
        assert user is not None
        assert household is not None
        user.is_app_admin = False
        user.access_override_until = datetime.now(UTC) + timedelta(days=1)
        household.operating_mode = "private"
        db.commit()

    assert client.get("/api/v1/session").json()["restaurant_mode_available"] is False
    unavailable = client.patch("/api/v1/household", json={"operating_mode": "restaurant"})
    assert unavailable.status_code == 403

    with TestingSessionLocal() as db:
        user = db.scalar(select(User).where(User.email == "owner@example.com"))
        assert user is not None
        user.can_use_restaurant_mode = True
        db.commit()

    assert client.get("/api/v1/session").json()["restaurant_mode_available"] is True
    enabled_change = client.patch("/api/v1/household", json={"operating_mode": "restaurant"})
    assert enabled_change.status_code == 200


def test_user_can_have_only_one_restaurant_cellar():
    client = TestClient(app)
    assert register(client).status_code == 201

    restaurant_cellar = client.post("/api/v1/household", json={"name": "Restaurant cellar"})
    assert restaurant_cellar.status_code == 201
    assert (
        client.patch("/api/v1/household", json={"operating_mode": "restaurant"}).status_code == 200
    )

    private_cellar = client.post("/api/v1/household", json={"name": "Second private cellar"})
    assert private_cellar.status_code == 201
    duplicate = client.patch("/api/v1/household", json={"operating_mode": "restaurant"})
    assert duplicate.status_code == 409
    assert duplicate.json()["detail"] == "Each user can have access to only one restaurant cellar"

    direct_duplicate = client.post(
        "/api/v1/household",
        json={"name": "Second restaurant cellar", "operating_mode": "restaurant"},
    )
    assert direct_duplicate.status_code == 409


def test_restaurant_cellar_cannot_be_changed_back_to_private():
    client = TestClient(app)
    assert register(client).status_code == 201
    assert (
        client.patch("/api/v1/household", json={"operating_mode": "restaurant"}).status_code == 200
    )

    reverted = client.patch("/api/v1/household", json={"operating_mode": "private"})
    assert reverted.status_code == 409
    assert reverted.json()["detail"] == "A restaurant cellar cannot be changed back to private"


def test_wishlist_tasting_updates_profile_without_creating_cellar_stock():
    client = TestClient(app)
    assert register(client).status_code == 201
    created = client.post(
        "/api/v1/wishlist",
        json={
            "name": "Barolo fuori cantina",
            "producer": "Produttore",
            "vintage": "2020",
            "type": "Red",
            "region": "Piemonte",
        },
    )
    assert created.status_code == 201

    tasting = client.post(
        f"/api/v1/wishlist/{created.json()['id']}/tastings",
        json={
            "consumed_at": "2026-09-10",
            "tasting_rating": 6,
            "tasting_enjoyment": "positive",
            "tasting_pairing": "Brasato",
        },
    )
    assert tasting.status_code == 201, tasting.text
    assert tasting.json()["rating"] == 6
    assert client.get("/api/v1/wines").json() == []

    archive = client.get("/api/v1/wines/tasting-archive")
    assert archive.status_code == 200
    assert archive.json()["total"] == 1
    assert archive.json()["items"][0]["wine_name"] == "Barolo fuori cantina"
    assert archive.json()["items"][0]["source"] == "external_tasting"
    assert client.get("/api/v1/wishlist").json()[0]["tasting_count"] == 1

    profile = client.get("/api/v1/taste-profile/me")
    assert profile.status_code == 200
    assert profile.json()["profiles"][0]["sample_count"] == 1
    assert profile.json()["profiles"][0]["tasting_count"] == 1

    updated = client.patch(
        f"/api/v1/wishlist/tastings/{tasting.json()['id']}",
        json={
            "consumed_at": "2026-09-11",
            "tasting_rating": 5,
            "tasting_enjoyment": "positive",
            "tasting_pairing": "Agnolotti",
            "note": "Più elegante del previsto",
        },
    )
    assert updated.status_code == 200, updated.text
    assert updated.json()["rating"] == 5
    assert updated.json()["pairing"] == "Agnolotti"


def test_standalone_tasting_is_saved_without_wishlist_or_stock():
    client = TestClient(app)
    assert register(client).status_code == 201
    tasting = client.post(
        "/api/v1/wishlist/tastings",
        json={"name": "  Vino da amici  ", "note": "Una bella serata", "tasting_rating": 5},
    )
    assert tasting.status_code == 201, tasting.text
    assert tasting.json()["wishlist_item_id"] is None
    assert client.get("/api/v1/wines").json() == []
    assert client.get("/api/v1/wishlist").json() == []
    archive = client.get("/api/v1/wines/tasting-archive?origin=external").json()
    assert archive["total"] == 1
    assert archive["items"][0]["wine_name"] == "Vino da amici"
    assert archive["items"][0]["note"] == "Una bella serata"
    assert client.get("/api/v1/wines/tasting-archive?origin=cellar").json()["total"] == 0
    assert client.get("/api/v1/taste-profile/me").json()["profiles"][0]["tasting_count"] == 1
    updated = client.patch(
        f"/api/v1/wishlist/tastings/{tasting.json()['id']}", json={"note": "Ricordo aggiornato"}
    )
    assert updated.status_code == 200
    assert updated.json()["note"] == "Ricordo aggiornato"
    assert client.delete(f"/api/v1/wishlist/tastings/{tasting.json()['id']}").status_code == 204
    assert client.get("/api/v1/wines/tasting-archive").json()["total"] == 0


def test_standalone_tasting_validates_identity_and_tenant_access():
    client = TestClient(app)
    assert client.post("/api/v1/wishlist/tastings", json={"name": "Wine"}).status_code == 401
    assert register(client).status_code == 201
    for payload in [{"name": "  "}, {"name": "x" * 201}, {"name": "Wine", "vintage": "x" * 17}, {"name": "Wine", "tasting_rating": 7}]:
        assert client.post("/api/v1/wishlist/tastings", json=payload).status_code == 422
    item = client.post("/api/v1/wishlist", json={"name": "Existing wine"}).json()
    tasting = client.post("/api/v1/wishlist/tastings", json={"name": "Ignored", "wishlist_item_id": item["id"]})
    assert tasting.status_code == 201
    assert client.get("/api/v1/wines/tasting-archive").json()["items"][0]["wine_name"] == "Existing wine"
    other = TestClient(app)
    assert register(other, email="another@example.com").status_code == 201
    pending = client.get("/api/v1/auth/pending-users").json()[0]
    assert client.post(f"/api/v1/auth/pending-users/{pending['id']}/approve").status_code == 200
    assert other.post("/api/v1/auth/login", json={"email": "another@example.com", "password": "strong-password-1"}).status_code == 200
    assert other.get("/api/v1/wines/tasting-archive").json()["total"] == 0
    assert other.post("/api/v1/wishlist/tastings", json={"name": "Wine", "wishlist_item_id": item["id"]}).status_code == 404
    assert other.patch(f"/api/v1/wishlist/tastings/{tasting.json()['id']}", json={"note": "No"}).status_code == 404
    assert other.delete(f"/api/v1/wishlist/tastings/{tasting.json()['id']}").status_code == 404


def register(
    client: TestClient, email: str = "owner@example.com", password: str = "strong-password-1"
):
    return client.post(
        "/api/v1/auth/register",
        json={
            "email": email,
            "display_name": "Cellar Owner",
            "password": password,
            "household_name": "Main Cellar",
            "locale": "it",
            "legal_document_version": LEGAL_DOCUMENT_VERSION,
            "privacy_policy_accepted": True,
            "terms_accepted": True,
            "photo_usage_disclaimer_accepted": True,
        },
    )


def test_personal_dashboard_is_private_persistent_and_validated():
    first = TestClient(app)
    second = TestClient(app)
    assert register(first).status_code == 201
    assert register(second, "other-dashboard@example.com").status_code == 201
    # Every bento size: a third, half, two thirds and the whole row.
    layout = [{"id": "regions", "width": "full"}, {"id": "ready", "width": "half"}, {"id": "value_distribution", "width": "half", "group_by": "producer"}, {"id": "to_collect", "width": "third"}, {"id": "today", "width": "two_thirds"}]
    response = first.patch("/api/v1/auth/preferences", json={
        "personal_dashboard_widgets": layout, "dashboard_focus": "personal",
    })
    assert response.status_code == 200, response.text
    assert response.json()["personal_dashboard_widgets"] == layout
    assert first.get("/api/v1/session").json()["dashboard_focus"] == "personal"
    assert second.get("/api/v1/session").json()["personal_dashboard_widgets"] is None
    # An unrelated preference update must retain the stored layout.
    response = first.patch("/api/v1/auth/preferences", json={"locale": "en"})
    assert response.json()["personal_dashboard_widgets"] == layout
    for invalid in [
        [{"id": "unknown", "width": "full"}],
        [{"id": "ready", "width": "giant"}],
        [{"id": "value_distribution", "group_by": "household_id"}],
        [{"id": "ready"}, {"id": "ready"}],
        [{"id": "ready", "household_id": "another-household"}],
    ]:
        assert first.patch("/api/v1/auth/preferences", json={
            "personal_dashboard_widgets": invalid,
        }).status_code == 422
    assert first.get("/api/v1/session").json()["personal_dashboard_widgets"] == layout
    first.post("/api/v1/auth/logout")
    assert first.post("/api/v1/auth/login", json={
        "email": "owner@example.com", "password": "strong-password-1",
    }).json()["personal_dashboard_widgets"] == layout
    assert first.patch("/api/v1/auth/preferences", json={
        "personal_dashboard_widgets": [],
    }).json()["personal_dashboard_widgets"] == []
    assert first.patch("/api/v1/auth/preferences", json={
        "personal_dashboard_widgets": None,
    }).json()["personal_dashboard_widgets"] is None
    assert TestClient(app).patch("/api/v1/auth/preferences", json={
        "personal_dashboard_widgets": layout,
    }).status_code == 401



def test_personal_dashboard_supports_complete_catalogue():
    from typing import get_args

    from app.schemas.dashboard import DashboardWidgetPreference

    widget_ids = get_args(DashboardWidgetPreference.model_fields["id"].annotation)
    assert len(widget_ids) == 41
    assert "memories" in widget_ids
    assert "polaroids" in widget_ids
    with TestClient(app) as client:
        assert register(client).status_code == 201
        layout = [{"id": widget_id, "width": "half"} for widget_id in widget_ids]
        response = client.patch("/api/v1/auth/preferences", json={"personal_dashboard_widgets": layout})
        assert response.status_code == 200, response.text
        assert client.get("/api/v1/session").json()["personal_dashboard_widgets"] == layout
        assert client.patch("/api/v1/auth/preferences", json={"personal_dashboard_widgets": layout + [layout[0]]}).status_code == 422
        reversed_layout = list(reversed(layout))
        assert client.patch("/api/v1/auth/preferences", json={"personal_dashboard_widgets": reversed_layout}).status_code == 200
        assert client.get("/api/v1/session").json()["personal_dashboard_widgets"] == reversed_layout


def test_personal_dashboard_portfolio_currency_keeps_households_and_histories_separate():
    from app.models.wine import WineValueHistory

    first = TestClient(app)
    second = TestClient(app)
    assert register(first).status_code == 201
    assert register(second, "other-portfolio@example.com").status_code == 201
    pending = first.get("/api/v1/auth/pending-users").json()[0]
    assert first.post(f"/api/v1/auth/pending-users/{pending['id']}/approve").status_code == 200
    assert second.post("/api/v1/auth/login", json={"email": "other-portfolio@example.com", "password": "strong-password-1"}).status_code == 200
    identifiers = []
    for client, currency, value in [(first, "CHF", "20"), (first, "EUR", "100"), (second, "CHF", "900")]:
        response = client.post("/api/v1/wines", json={
            "name": f"Portfolio {currency}", "quantity": 2,
            "currency": currency, "price": value, "current_value": value,
        })
        assert response.status_code == 201, response.text
        identifiers.append(response.json()["id"])
    with TestingSessionLocal() as db:
        db.add_all([
            WineValueHistory(wine_id=uuid.UUID(identifiers[0]), value=Decimal("10"), currency="CHF", recorded_at=datetime(2025, 1, 1, tzinfo=UTC)),
            WineValueHistory(wine_id=uuid.UUID(identifiers[0]), value=Decimal("800"), currency="EUR", recorded_at=datetime(2025, 1, 2, tzinfo=UTC)),
        ])
        db.commit()
    chf = first.get("/api/v1/wines/value-history/portfolio?currency=chf")
    assert chf.status_code == 200
    assert Decimal(str(chf.json()[0]["value"])) == 20
    assert Decimal(str(chf.json()[-1]["value"])) == 40
    assert all(Decimal(str(point["value"])) <= 40 for point in chf.json())
    eur = first.get("/api/v1/wines/value-history/portfolio?currency=EUR")
    assert Decimal(str(eur.json()[-1]["value"])) == 200
    assert first.get("/api/v1/wines/value-history/portfolio?currency=USD").json() == []
    # Existing callers retain their response shape and unfiltered behaviour.
    assert Decimal(str(first.get("/api/v1/wines/value-history/portfolio").json()[-1]["value"])) == 240
    assert TestClient(app).get("/api/v1/wines/value-history/portfolio?currency=CHF").status_code == 401


def test_portfolio_history_counts_only_the_users_share_of_co_owned_wines():
    from app.models.wine import WineValueHistory

    client = TestClient(app)
    assert register(client).status_code == 201
    created = client.post(
        "/api/v1/wines",
        json={
            "name": "Shared en primeur",
            "quantity": 6,
            "price": 90,
            "current_value": 110,
            "owners": [
                {"name": "Owner", "email": "owner@example.com", "share_pct": 50},
                {"name": "Friend", "email": "friend@example.com", "share_pct": 50},
            ],
        },
    )
    assert created.status_code == 201, created.text
    with TestingSessionLocal() as db:
        db.add(
            WineValueHistory(
                wine_id=uuid.UUID(created.json()["id"]),
                value=Decimal("90"),
                currency="CHF",
                recorded_at=datetime(2025, 1, 1, tzinfo=UTC),
            )
        )
        db.commit()
    points = client.get("/api/v1/wines/value-history/portfolio?currency=CHF").json()
    # Three of the six bottles are the user's, in the past as today.
    assert Decimal(str(points[0]["value"])) == 270
    assert Decimal(str(points[-1]["value"])) == 330


def create_redeem_code(
    admin_client: TestClient, email: str | None = None, duration_days: int = 30
) -> str:
    payload = {"label": "Test access", "duration_days": duration_days, "max_redemptions": 1}
    if email:
        payload["email"] = email
    created = admin_client.post("/api/v1/billing/redeem-codes", json=payload)
    assert created.status_code == 201
    return created.json()["code"]


def test_registration_requires_photo_usage_disclaimer_acceptance():
    client = TestClient(app)
    registration = {
        "email": "owner@example.com",
        "display_name": "Cellar Owner",
        "password": "strong-password-1",
        "household_name": "Main Cellar",
        "locale": "it",
        "legal_document_version": LEGAL_DOCUMENT_VERSION,
        "privacy_policy_accepted": True,
        "terms_accepted": True,
    }

    missing = client.post("/api/v1/auth/register", json=registration)
    declined = client.post(
        "/api/v1/auth/register",
        json={**registration, "photo_usage_disclaimer_accepted": False},
    )

    assert missing.status_code == 422
    assert declined.status_code == 422
    with TestingSessionLocal() as db:
        assert db.scalar(select(User).where(User.email == "owner@example.com")) is None


def test_registration_requires_current_privacy_and_terms_acceptance():
    client = TestClient(app)
    registration = {
        "email": "owner@example.com",
        "display_name": "Cellar Owner",
        "password": "strong-password-1",
        "household_name": "Main Cellar",
        "locale": "en",
        "legal_document_version": LEGAL_DOCUMENT_VERSION,
        "privacy_policy_accepted": True,
        "terms_accepted": True,
        "photo_usage_disclaimer_accepted": True,
    }

    assert (
        client.post(
            "/api/v1/auth/register",
            json={**registration, "privacy_policy_accepted": False},
        ).status_code
        == 422
    )
    assert (
        client.post(
            "/api/v1/auth/register",
            json={**registration, "terms_accepted": False},
        ).status_code
        == 422
    )
    outdated = client.post(
        "/api/v1/auth/register",
        json={**registration, "legal_document_version": "2025-01-01"},
    )
    assert outdated.status_code == 409

    registered = client.post("/api/v1/auth/register", json=registration)
    assert registered.status_code == 201
    assert registered.json()["requires_legal_acceptance"] is False
    assert registered.json()["legal_document_version"] == LEGAL_DOCUMENT_VERSION
    with TestingSessionLocal() as db:
        user = db.scalar(select(User).where(User.email == "owner@example.com"))
        assert user is not None
        assert user.locale == "en"
        assert user.legal_acceptance_locale == "en"


def test_existing_user_can_accept_current_legal_documents():
    client = TestClient(app)
    assert register(client).status_code == 201
    with TestingSessionLocal() as db:
        user = db.scalar(select(User).where(User.email == "owner@example.com"))
        assert user is not None
        user.privacy_policy_accepted_at = None
        user.privacy_policy_version = ""
        user.terms_accepted_at = None
        user.terms_version = ""
        db.commit()

    session = client.get("/api/v1/session")
    assert session.status_code == 200
    assert session.json()["requires_legal_acceptance"] is True

    outdated = client.post(
        "/api/v1/auth/legal-acceptance",
        json={
            "locale": "it",
            "legal_document_version": "2025-01-01",
            "privacy_policy_accepted": True,
            "terms_accepted": True,
        },
    )
    assert outdated.status_code == 409
    accepted = client.post(
        "/api/v1/auth/legal-acceptance",
        json={
            "locale": "it",
            "legal_document_version": LEGAL_DOCUMENT_VERSION,
            "privacy_policy_accepted": True,
            "terms_accepted": True,
        },
    )
    assert accepted.status_code == 200
    assert accepted.json()["requires_legal_acceptance"] is False
    with TestingSessionLocal() as db:
        user = db.scalar(select(User).where(User.email == "owner@example.com"))
        assert user is not None
        assert user.privacy_policy_accepted_at is not None
        assert user.terms_accepted_at is not None
        assert user.legal_acceptance_locale == "it"


def test_user_can_delete_account_while_catalog_and_reference_photo_are_preserved(
    tmp_path,
):
    client = TestClient(app)
    assert register(client).status_code == 201
    created = client.post(
        "/api/v1/wines",
        json={
            "name": "Archived Contribution",
            "producer": "Community Estate",
            "region": "Ticino",
            "vintage": "2022",
            "quantity": 1,
        },
    )
    assert created.status_code == 201
    wine_id = created.json()["id"]

    def transparent_png_header(width: int, height: int) -> bytes:
        return (
            b"\x89PNG\r\n\x1a\n"
            + struct.pack(">I", 13)
            + b"IHDR"
            + struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
            + b"\x00\x00\x00\x00"
        )

    previous_storage_dir = settings.wine_photo_storage_dir
    settings.wine_photo_storage_dir = str(tmp_path)
    try:
        uploaded = client.put(
            f"/api/v1/wines/{wine_id}/photo",
            files={
                "thumbnail_image": (
                    "thumbnail.png",
                    transparent_png_header(160, 240),
                    "image/png",
                ),
                "detail_image": (
                    "detail.png",
                    transparent_png_header(480, 720),
                    "image/png",
                ),
            },
        )
        assert uploaded.status_code == 200

        wrong_password = client.request(
            "DELETE",
            "/api/v1/auth/account",
            json={
                "confirmation_email": "owner@example.com",
                "password": "not-the-current-password",
            },
        )
        assert wrong_password.status_code == 400
        deleted = client.request(
            "DELETE",
            "/api/v1/auth/account",
            json={
                "confirmation_email": "owner@example.com",
                "password": "strong-password-1",
            },
        )
        assert deleted.status_code == 204
        assert client.get("/api/v1/session").json()["authenticated"] is False

        with TestingSessionLocal() as db:
            assert db.scalar(select(User).where(User.email == "owner@example.com")) is None
            assert (
                db.scalar(
                    select(WineCatalogEntry).where(
                        WineCatalogEntry.name == "Archived Contribution",
                        WineCatalogEntry.producer == "Community Estate",
                    )
                )
                is not None
            )
            photo = db.scalar(
                select(WinePhotoLibraryEntry).where(
                    WinePhotoLibraryEntry.normalized_name == "archived contribution",
                    WinePhotoLibraryEntry.normalized_producer == "community estate",
                )
            )
            assert photo is not None
            assert library_photo_path(photo, "thumbnail").is_file()
            assert library_photo_path(photo, "detail").is_file()
    finally:
        settings.wine_photo_storage_dir = previous_storage_dir


def test_premium_themes_persist_in_session():
    client = TestClient(app)
    assert register(client).status_code == 201
    for theme in ("atelier", "pietra-vigna", "maison-champagne", "cave-privee", "private-cellar"):
        response = client.patch("/api/v1/auth/preferences", json={"theme_preference": theme})
        assert response.status_code == 200
        assert response.json()["theme_preference"] == theme
        assert client.get("/api/v1/session").json()["theme_preference"] == theme
    assert client.patch(
        "/api/v1/auth/preferences", json={"theme_preference": "unknown-theme"}
    ).status_code == 422


def test_retired_themes_are_stored_as_their_signature_theme():
    # Installed apps with a cached bundle may still send a retired theme.
    client = TestClient(app)
    assert register(client).status_code == 201
    for retired, curated in (
        ("midnight-ledger", "cave-privee"),
        ("bordeaux", "private-cellar"),
        ("sepia", "maison-champagne"),
    ):
        response = client.patch("/api/v1/auth/preferences", json={"theme_preference": retired})
        assert response.status_code == 200
        assert response.json()["theme_preference"] == curated
        assert client.get("/api/v1/session").json()["theme_preference"] == curated


def test_register_login_session_and_logout():
    client = TestClient(app)

    anonymous = client.get("/api/v1/session")
    assert anonymous.status_code == 200
    assert anonymous.json()["authenticated"] is False
    assert client.get("/api/v1/auth/passkeys").status_code == 401

    registered = register(client)
    assert registered.status_code == 201
    assert registered.json()["authenticated"] is True
    assert registered.json()["user_email"] == "owner@example.com"
    assert registered.json()["is_app_admin"] is True
    assert registered.json()["active_household_name"] == "Main Cellar"
    assert registered.json()["locale"] == "it"
    assert registered.json()["theme_preference"] == "system"
    assert registered.json()["can_use_label_recognition"] is True
    assert registered.json()["can_manage_wine_photos"] is True
    assert client.get("/api/v1/auth/passkeys").json() == []
    with TestingSessionLocal() as db:
        registered_user = db.scalar(select(User).where(User.email == "owner@example.com"))
        assert registered_user is not None
        assert registered_user.photo_usage_disclaimer_accepted_at is not None
        assert registered_user.privacy_policy_accepted_at is not None
        assert registered_user.privacy_policy_version == LEGAL_DOCUMENT_VERSION
        assert registered_user.terms_accepted_at is not None
        assert registered_user.terms_version == LEGAL_DOCUMENT_VERSION
        assert registered_user.legal_acceptance_locale == "it"

    preferences = client.patch(
        "/api/v1/auth/preferences",
        json={
            "locale": "en",
            "theme_preference": "private-cellar",
            "dashboard_focus": "daily",
            "daily_wine_budget_chf": "45.00",
        },
    )
    assert preferences.status_code == 200
    assert preferences.json()["locale"] == "en"
    assert preferences.json()["theme_preference"] == "private-cellar"
    assert preferences.json()["dashboard_focus"] == "daily"
    assert preferences.json()["daily_wine_budget_chf"] == "45.00"

    pending_client = TestClient(app)
    pending = register(pending_client, email="pending@example.com", password="strong-password-2")
    assert pending.status_code == 201
    assert pending.json()["authenticated"] is False
    assert pending.json()["pending_approval"] is True
    blocked_login = pending_client.post(
        "/api/v1/auth/login", json={"email": "pending@example.com", "password": "strong-password-2"}
    )
    assert blocked_login.status_code == 403
    pending_users = client.get("/api/v1/auth/pending-users")
    assert pending_users.status_code == 200
    assert pending_users.json()[0]["email"] == "pending@example.com"
    approved = client.post(f"/api/v1/auth/pending-users/{pending_users.json()[0]['id']}/approve")
    assert approved.status_code == 200
    approved_login = pending_client.post(
        "/api/v1/auth/login", json={"email": "pending@example.com", "password": "strong-password-2"}
    )
    assert approved_login.status_code == 200
    assert approved_login.json()["is_app_admin"] is False
    assert approved_login.json()["has_active_entitlement"] is False
    assert pending_client.get("/api/v1/auth/pending-users").status_code == 403
    redeem_code = create_redeem_code(client, email="pending@example.com")
    redeemed = pending_client.post("/api/v1/billing/redeem", json={"code": redeem_code})
    assert redeemed.status_code == 200
    assert pending_client.get("/api/v1/auth/pending-users").status_code == 403

    users = client.get("/api/v1/auth/users")
    assert users.status_code == 200
    pending_record = next(user for user in users.json() if user["email"] == "pending@example.com")
    assert pending_record["last_activity_at"] is not None
    assert pending_record["last_activity_days_ago"] == 0
    promoted = client.patch(
        f"/api/v1/auth/users/{pending_record['id']}", json={"is_app_admin": True}
    )
    assert promoted.status_code == 200
    assert promoted.json()["is_app_admin"] is True
    assert promoted.json()["ai_credit_balance_usd"] == "0.500000"
    blocked = client.patch(f"/api/v1/auth/users/{pending_record['id']}", json={"is_blocked": True})
    assert blocked.status_code == 200
    assert blocked.json()["is_blocked"] is True
    blocked_login = pending_client.post(
        "/api/v1/auth/login", json={"email": "pending@example.com", "password": "strong-password-2"}
    )
    assert blocked_login.status_code == 403
    deleted_user = client.delete(f"/api/v1/auth/users/{pending_record['id']}")
    assert deleted_user.status_code == 204
    users_after_delete = client.get("/api/v1/auth/users")
    assert all(user["email"] != "pending@example.com" for user in users_after_delete.json())
    logged_out = client.post("/api/v1/auth/logout")
    assert logged_out.status_code == 204
    assert client.get("/api/v1/session").json()["authenticated"] is False

    passkey_options = client.post("/api/v1/auth/passkeys/login/options")
    assert passkey_options.status_code == 200
    assert passkey_options.json()["challenge"]

    login = client.post(
        "/api/v1/auth/login", json={"email": "owner@example.com", "password": "strong-password-1"}
    )
    assert login.status_code == 200
    assert login.json()["authenticated"] is True
    assert login.json()["locale"] == "en"
    assert login.json()["theme_preference"] == "private-cellar"
    assert login.json()["dashboard_focus"] == "daily"
    assert login.json()["daily_wine_budget_chf"] == "45.00"


def test_authenticated_map_config_exposes_only_the_public_arcgis_browser_key(monkeypatch):
    anonymous = TestClient(app)
    assert anonymous.get("/api/v1/map-config").status_code == 401

    client = TestClient(app)
    assert register(client).status_code == 201
    monkeypatch.setattr(settings, "arcgis_api_key", "arcgis-public-test-key")

    configured = client.get("/api/v1/map-config")

    assert configured.status_code == 200
    assert configured.headers["cache-control"] == "private, no-store"
    assert configured.json() == {
        "satellite_enabled": True,
        "arcgis_api_key": "arcgis-public-test-key",
    }


def test_wine_product_photo_upload_serves_two_private_sizes_and_deletes(tmp_path, monkeypatch):
    client = TestClient(app)
    assert register(client).status_code == 201
    ai_png = b"\x89PNG\r\n\x1a\nAI bottle result"
    monkeypatch.setattr(
        wines_route,
        "process_bottle_photo",
        lambda content, model, timeout, idle: ai_png,
    )
    monkeypatch.setattr(wines_route, "warm_bottle_photo_worker", lambda model, idle: None)
    monkeypatch.setattr(settings, "wine_photo_ai_enabled", True)
    warmed = client.post("/api/v1/wines/photo/warmup")
    assert warmed.status_code == 204
    processed = client.post(
        "/api/v1/wines/photo/process",
        files={"source_image": ("bottle.jpg", b"source image", "image/jpeg")},
    )
    assert processed.status_code == 200
    assert processed.content == ai_png
    assert processed.headers["x-bottle-segmentation"] == "birefnet-general-lite"

    created = client.post(
        "/api/v1/wines",
        json={
            "name": "Photo Bottle",
            "producer": "Photo Estate",
            "vintage": "2019",
            "quantity": 1,
        },
    )
    assert created.status_code == 201
    assert created.json()["created_at"]
    wine_id = created.json()["id"]
    assert created.json()["photo_thumbnail_url"] == ""
    assert created.json()["photo_detail_url"] == ""

    previous_storage_dir = settings.wine_photo_storage_dir
    settings.wine_photo_storage_dir = str(tmp_path)
    try:

        def transparent_png_header(width: int, height: int) -> bytes:
            return (
                b"\x89PNG\r\n\x1a\n"
                + struct.pack(">I", 13)
                + b"IHDR"
                + struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
                + b"\x00\x00\x00\x00"
            )

        uploaded = client.put(
            f"/api/v1/wines/{wine_id}/photo",
            files={
                "thumbnail_image": ("thumbnail.png", transparent_png_header(160, 240), "image/png"),
                "detail_image": ("detail.png", transparent_png_header(480, 720), "image/png"),
            },
        )
        assert uploaded.status_code == 200
        payload = uploaded.json()
        assert payload["photo_thumbnail_url"].startswith(
            f"/api/v1/wines/{wine_id}/photo/thumbnail?v="
        )
        assert payload["photo_detail_url"].startswith(f"/api/v1/wines/{wine_id}/photo/detail?v=")

        thumbnail = client.get(payload["photo_thumbnail_url"])
        detail = client.get(payload["photo_detail_url"])
        assert thumbnail.status_code == 200
        assert thumbnail.headers["content-type"] == "image/png"
        assert detail.status_code == 200
        assert detail.headers["cache-control"] == "private, max-age=31536000, immutable"

        main_household_id = client.get("/api/v1/session").json()["active_household_id"]
        second_household = client.post("/api/v1/household", json={"name": "Second Cellar"})
        assert second_household.status_code == 201
        suggestion = client.get(
            "/api/v1/wines/photo/suggestion",
            params={"name": " photo bottle ", "producer": "PHOTO ESTATE"},
        )
        assert suggestion.status_code == 200
        assert suggestion.json()["source_wine_id"] == wine_id
        assert client.get(suggestion.json()["thumbnail_url"]).status_code == 200

        target = client.post(
            "/api/v1/wines",
            json={
                "name": "Photo Bottle",
                "producer": "Photo Estate",
                "vintage": "2024",
                "quantity": 1,
            },
        )
        assert target.status_code == 201
        target_id = target.json()["id"]
        reused = client.post(f"/api/v1/wines/{target_id}/photo/reuse/{wine_id}")
        assert reused.status_code == 200
        assert reused.json()["photo_detail_url"]
        assert client.get(reused.json()["photo_detail_url"]).content == detail.content
        alternate = client.put(
            f"/api/v1/wines/{target_id}/photo",
            files={
                "thumbnail_image": (
                    "thumbnail.png",
                    transparent_png_header(160, 240) + b"alternate",
                    "image/png",
                ),
                "detail_image": (
                    "detail.png",
                    transparent_png_header(480, 720) + b"alternate",
                    "image/png",
                ),
            },
        )
        assert alternate.status_code == 200
        suggestions = client.get(
            "/api/v1/wines/photo/suggestions",
            params={"name": "Photo Bottle", "producer": "Photo Estate"},
        )
        assert suggestions.status_code == 200
        assert len(suggestions.json()) == 2
        assert all(
            client.get(item["thumbnail_url"]).status_code == 200 for item in suggestions.json()
        )
        assert client.delete(f"/api/v1/wines/{target_id}/photo").status_code == 200
        assert (
            client.post(
                "/api/v1/household/switch", json={"household_id": main_household_id}
            ).status_code
            == 200
        )

        admin_photos = client.get("/api/v1/admin/operations/photos")
        assert admin_photos.status_code == 200
        assert admin_photos.json()["total"] == 1
        admin_photo = admin_photos.json()["items"][0]
        assert admin_photo["name"] == "Photo Bottle"
        assert admin_photo["household_name"] in {"Main Cellar", "Second Cellar"}
        assert client.get(admin_photo["thumbnail_url"]).status_code == 200
        assert admin_photo["created_at"]
        assert admin_photo["is_new"] is True
        assert (
            client.get("/api/v1/admin/operations/photos", params={"q": "Photo Estate"}).json()[
                "total"
            ]
            == 1
        )
        assert (
            client.get("/api/v1/admin/operations/photos", params={"q": "not a wine"}).json()[
                "total"
            ]
            == 0
        )
        assert (
            client.get("/api/v1/admin/operations/photos", params={"new_only": "true"}).json()[
                "total"
            ]
            == 1
        )

        with TestingSessionLocal() as db:
            user = db.scalar(select(User).where(User.email == "owner@example.com"))
            assert user is not None
            user.is_app_admin = False
            user.can_manage_wine_photos = False
            now = datetime.now(UTC)
            db.add(
                UserEntitlement(
                    user_id=user.id,
                    source="test",
                    source_id=None,
                    valid_from=now,
                    valid_until=now + timedelta(days=1),
                )
            )
            db.commit()
        assert client.get(payload["photo_detail_url"]).status_code == 200
        assert client.delete(f"/api/v1/wines/{wine_id}/photo").status_code == 403
        assert client.get("/api/v1/admin/operations/photos").status_code == 403
        assert client.get(admin_photo["thumbnail_url"]).status_code == 403
        assert client.delete(f"/api/v1/admin/operations/photos/{wine_id}").status_code == 403
        assert client.get(suggestion.json()["thumbnail_url"]).status_code == 200
        assert (
            client.get(
                "/api/v1/wines/photo/suggestion",
                params={"name": "Photo Bottle", "producer": "Photo Estate"},
            ).status_code
            == 200
        )
        reusable_target = client.post(
            "/api/v1/wines",
            json={
                "name": "Photo Bottle Reuse",
                "producer": "Photo Estate",
                "vintage": "2023",
                "quantity": 1,
            },
        )
        assert reusable_target.status_code == 201
        reused_without_upload_permission = client.post(
            f"/api/v1/wines/{reusable_target.json()['id']}/photo/reuse/{wine_id}"
        )
        assert reused_without_upload_permission.status_code == 200
        assert (
            client.post(
                "/api/v1/wines/photo/process",
                files={"source_image": ("bottle.jpg", b"source image", "image/jpeg")},
            ).status_code
            == 403
        )
        with TestingSessionLocal() as db:
            user = db.scalar(select(User).where(User.email == "owner@example.com"))
            assert user is not None
            user.can_manage_wine_photos = True
            db.commit()

        delegated_process = client.post(
            "/api/v1/wines/photo/process",
            files={"source_image": ("bottle.jpg", b"source image", "image/jpeg")},
        )
        assert delegated_process.status_code == 200
        assert client.get(payload["photo_detail_url"]).status_code == 200
        assert client.get(suggestion.json()["thumbnail_url"]).status_code == 200
        delegated_upload = client.put(
            f"/api/v1/wines/{wine_id}/photo",
            files={
                "thumbnail_image": ("thumbnail.png", transparent_png_header(160, 240), "image/png"),
                "detail_image": ("detail.png", transparent_png_header(480, 720), "image/png"),
            },
        )
        assert delegated_upload.status_code == 200
        assert client.get("/api/v1/admin/operations/photos").status_code == 403

        with TestingSessionLocal() as db:
            user = db.scalar(select(User).where(User.email == "owner@example.com"))
            assert user is not None
            user.can_manage_wine_photos = False
            user.is_app_admin = True
            db.commit()

        invalid = client.put(
            f"/api/v1/wines/{wine_id}/photo",
            files={
                "thumbnail_image": ("thumbnail.png", transparent_png_header(161, 240), "image/png"),
                "detail_image": ("detail.png", transparent_png_header(480, 720), "image/png"),
            },
        )
        assert invalid.status_code == 400
        assert (
            client.delete(f"/api/v1/wines/{reusable_target.json()['id']}/photo").status_code == 200
        )

        removed = client.delete(f"/api/v1/wines/{wine_id}/photo")
        assert removed.status_code == 200
        assert removed.json()["photo_detail_url"] == ""
        assert client.get(payload["photo_detail_url"]).status_code == 404

        uploaded_again = client.put(
            f"/api/v1/wines/{wine_id}/photo",
            files={
                "thumbnail_image": ("thumbnail.png", transparent_png_header(160, 240), "image/png"),
                "detail_image": ("detail.png", transparent_png_header(480, 720), "image/png"),
            },
        )
        assert uploaded_again.status_code == 200
        for photo in client.get("/api/v1/admin/operations/photos").json()["items"]:
            admin_removed = client.delete(f"/api/v1/admin/operations/photos/{photo['wine_id']}")
            assert admin_removed.status_code == 204
        assert client.get("/api/v1/admin/operations/photos").json()["total"] == 0
        with TestingSessionLocal() as db:
            assert db.get(Wine, uuid.UUID(wine_id)).photo_version != ""
    finally:
        settings.wine_photo_storage_dir = previous_storage_dir


def test_a_free_form_rack_has_shelves_of_different_lengths_and_gaps():
    client = TestClient(app)
    assert register(client).status_code == 201
    fridge = client.post(
        "/api/v1/storage/locations",
        json={"name": "Cantinetta", "rack_rows": 4, "rack_columns": 4, "rack_shape": "11/1111/1101/11"},
    )
    assert fridge.status_code == 201, fridge.text
    assert fridge.json()["rack_shape"] == "11/1111/1101/11"
    location = f"/api/v1/storage/locations/{fridge.json()['id']}"
    wine = client.post(
        "/api/v1/wines",
        json={
            "name": "Barolo",
            "quantity": 12,
            "status": "Delivered",
            "storage_allocations": [{"location_id": fridge.json()["id"], "quantity": 12}],
        },
    ).json()

    def place(row, column, quantity=1, direction=None):
        return client.post(
            "/api/v1/storage/relocations",
            json={
                "wine_id": wine["id"],
                "source_allocation_id": wine["storage_allocations"][0]["id"],
                "quantity": quantity,
                "location_id": fridge.json()["id"],
                "slot_row": row,
                "slot_column": column,
                "slot_direction": direction,
            },
        )

    def taken():
        return sorted((s["slot_row"], s["slot_column"]) for s in client.get(f"{location}/slots").json())

    assert place(1, 3).status_code == 422  # the first shelf holds two bottles
    assert place(3, 3).status_code == 422  # a gap
    # Down the column: under slot 1 of the centred short shelf comes slot 2 of the long ones.
    assert place(1, 1, 5, "column").status_code == 409
    assert place(1, 1, 4, "column").status_code == 200
    assert taken() == [(1, 1), (2, 2), (3, 2), (4, 1)]
    # Along the row the gap and the taken slot are skipped.
    assert place(3, 1, 2, "row").status_code == 200
    assert taken() == [(1, 1), (2, 2), (3, 1), (3, 2), (3, 4), (4, 1)]

    def draw(shape, rows=4, columns=4):
        body = {"rack_rows": rows, "rack_columns": columns}
        return client.patch(location, json={**body, "rack_shape": shape} if shape else body)

    assert draw("11/1111/1011/11").status_code == 409  # (3, 2) holds a bottle
    assert draw("11/1111/1111").status_code == 422  # three shelves, not four
    assert draw("11/11/11/11").status_code == 422  # two columns, not four
    assert draw("11/1111/0000/11").status_code == 422  # an empty shelf
    assert draw("11/1111/1x11/11").status_code == 422
    assert client.patch(location, json={"rack_shape": "11"}).status_code == 422
    assert client.patch(location, json={"name": "Cantinetta blu"}).json()["rack_shape"] == "11/1111/1101/11"
    # A full rectangle needs no shape, whether drawn or sent by an older client.
    assert draw("1111/1111/1111/1111").json()["rack_shape"] is None
    assert draw("11/1111/1101/11").json()["rack_shape"] == "11/1111/1101/11"
    assert draw(None).json()["rack_shape"] is None


def test_staggered_shelves_fill_down_the_column_within_half_a_place():
    lines = ["11111", "111111", "11111", "011111"]
    assert _column_below(lines, 1, 1) == [(1, 1), (2, 1), (3, 1), (4, 2)]
    assert _column_below(lines, 2, 6) == [(2, 6), (3, 5), (4, 6)]
    assert _column_below(["1", "11111"], 2, 1) == [(2, 1)]


def test_demo_publish_copies_the_published_wines_rack(tmp_path):
    admin = TestClient(app)
    assert register(admin).status_code == 201
    fridge_id = admin.post(
        "/api/v1/storage/locations",
        json={"name": "Weinecke", "rack_rows": 4, "rack_columns": 6, "rack_front_slots": 2, "rack_shape": "1111/111111/111111/1111"},
    ).json()["id"]

    def add_wine(name, column):
        wine = admin.post(
            "/api/v1/wines",
            json={
                "name": name,
                "type": "Red",
                "quantity": 2,
                "status": "Delivered",
                "storage_allocations": [{"location_id": fridge_id, "quantity": 2}],
            },
        ).json()
        source = wine["storage_allocations"][0]["id"]
        placed = admin.post(
            "/api/v1/storage/relocations",
            json={"wine_id": wine["id"], "source_allocation_id": source, "quantity": 1, "location_id": fridge_id, "slot_row": 2, "slot_column": column, "slot_front": True},
        )
        assert placed.status_code == 200, placed.text
        return uuid.UUID(wine["id"])

    shown, private = add_wine("Barolo", 2), add_wine("Secret", 1)
    previous_storage_dir = settings.wine_photo_storage_dir
    settings.wine_photo_storage_dir = str(tmp_path)
    try:
        with TestingSessionLocal() as db:
            for wine_id in (shown, private):
                wine = db.get(Wine, wine_id)
                assert wine is not None
                wine.photo_version = "demo-photo"
                for size in wines_route.PHOTO_SIZES:
                    path = wines_route.wine_photo_path(wine, size)
                    path.parent.mkdir(parents=True, exist_ok=True)
                    path.write_bytes(b"demo png")
            db.commit()
        for _ in range(2):  # republishing rebuilds the demo's locations instead of duplicating them
            published = admin.put("/api/v1/admin/operations/demo-cellar", json={"wine_ids": [str(shown)]})
            assert published.status_code == 200, published.text

        visitor = TestClient(app)
        assert visitor.post("/api/v1/auth/demo", params={"locale": "it"}).status_code == 200
        locations = visitor.get("/api/v1/storage/locations").json()
        assert [(item["name"], item["rack_rows"], item["rack_columns"], item["rack_front_slots"], item["rack_shape"]) for item in locations] == [("Weinecke", 4, 6, 2, "1111/111111/111111/1111")]
        slots = visitor.get(f"/api/v1/storage/locations/{locations[0]['id']}/slots")
        assert slots.status_code == 200
        assert [(item["wine_name"], item["slot_row"], item["slot_column"], item["slot_front"]) for item in slots.json()] == [("Barolo", 2, 2, True)]
        demo_wine = visitor.get("/api/v1/wines").json()[0]
        assert sorted(item["quantity"] for item in demo_wine["storage_allocations"]) == [1, 1]
    finally:
        settings.wine_photo_storage_dir = previous_storage_dir


def test_admin_publishes_sanitized_read_only_demo_cellar(tmp_path):
    admin = TestClient(app)
    assert register(admin).status_code == 201
    created = admin.post(
        "/api/v1/wines",
        json={
            "name": "Demo Barolo",
            "producer": "Demo Estate",
            "vintage": "2018",
            "quantity": 6,
            "price": 72,
            "current_value": 110,
            "region": "Piemonte",
            "type": "Red",
            "notes": "Private cellar note",
            "owners": [{"name": "Private owner", "share_pct": 100}],
            "drink_from": 2024,
            "drink_to": 2034,
        },
    )
    assert created.status_code == 201
    wine_id = uuid.UUID(created.json()["id"])
    previous_storage_dir = settings.wine_photo_storage_dir
    settings.wine_photo_storage_dir = str(tmp_path)
    try:
        with TestingSessionLocal() as db:
            wine = db.get(Wine, wine_id)
            assert wine is not None
            wine.photo_version = "demo-photo"
            for size in wines_route.PHOTO_SIZES:
                path = wines_route.wine_photo_path(wine, size)
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(b"demo png")
            db.commit()

        state = admin.get("/api/v1/admin/operations/demo-cellar")
        assert state.status_code == 200
        assert state.json()["candidates"][0]["wine_id"] == str(wine_id)

        published = admin.put(
            "/api/v1/admin/operations/demo-cellar",
            json={"wine_ids": [str(wine_id)]},
        )
        assert published.status_code == 200
        assert published.json()["published_count"] == 1

        synced = admin.post("/api/v1/admin/operations/photos/sync-library")
        assert synced.status_code == 200
        assert synced.json()["processed"] == 1
        assert synced.json()["added"] == 1

        visitor = TestClient(app)
        entered = visitor.post("/api/v1/auth/demo", params={"locale": "en"})
        assert entered.status_code == 200
        assert entered.json()["is_demo"] is True
        assert visitor.patch("/api/v1/auth/preferences", json={
            "personal_dashboard_widgets": [{"id": "ready", "width": "full"}],
        }).status_code == 403
        assert entered.json()["membership_role"] == "viewer"
        assert entered.json()["has_active_entitlement"] is True
        if entered.json()["requires_legal_acceptance"]:
            accepted = visitor.post(
                "/api/v1/auth/legal-acceptance",
                json={
                    "locale": "en",
                    "legal_document_version": LEGAL_DOCUMENT_VERSION,
                    "privacy_policy_accepted": True,
                    "terms_accepted": True,
                },
            )
            assert accepted.status_code == 200
            assert accepted.json()["requires_legal_acceptance"] is False
        demo_user = next(
            user
            for user in admin.get("/api/v1/auth/users").json()
            if user["id"] == entered.json()["user_id"]
        )
        assert demo_user["has_demo_access"] is True

        demo_activity = admin.get("/api/v1/admin/operations/demo-activity")
        assert demo_activity.status_code == 200
        assert demo_activity.json()["total_visits"] == 1
        assert demo_activity.json()["visits_24h"] == 1
        assert demo_activity.json()["visits_7d"] == 1
        assert demo_activity.json()["last_visit_at"] is not None

        wines = visitor.get("/api/v1/wines")
        assert wines.status_code == 200
        demo_wine = wines.json()[0]
        assert demo_wine["name"] == "Demo Barolo"
        assert demo_wine["notes"] == ""
        assert demo_wine["owners"] == []
        assert visitor.get(demo_wine["photo_thumbnail_url"]).status_code == 200

        blocked = visitor.patch(
            f"/api/v1/wines/{demo_wine['id']}",
            json={"quantity": 99},
        )
        assert blocked.status_code == 403
        assert blocked.json()["detail"] == "Demo cellar is read-only"
        assert visitor.post("/api/v1/auth/logout").status_code == 204
    finally:
        settings.wine_photo_storage_dir = previous_storage_dir


def test_registration_rate_limit_ignores_spoofed_forwarded_ip(monkeypatch):
    monkeypatch.setattr(settings, "rate_limit_register_attempts", 2)
    monkeypatch.setattr(settings, "rate_limit_register_window_seconds", 60)
    client = TestClient(app)

    first = client.post(
        "/api/v1/auth/register",
        headers={"X-Forwarded-For": "198.51.100.10"},
        json={
            "email": "first@example.com",
            "display_name": "First",
            "password": "strong-password-1",
            "household_name": "First Cellar",
            "locale": "it",
            "legal_document_version": LEGAL_DOCUMENT_VERSION,
            "privacy_policy_accepted": True,
            "terms_accepted": True,
            "photo_usage_disclaimer_accepted": True,
        },
    )
    second = client.post(
        "/api/v1/auth/register",
        headers={"X-Forwarded-For": "198.51.100.11"},
        json={
            "email": "second@example.com",
            "display_name": "Second",
            "password": "strong-password-2",
            "household_name": "Second Cellar",
            "locale": "it",
            "legal_document_version": LEGAL_DOCUMENT_VERSION,
            "privacy_policy_accepted": True,
            "terms_accepted": True,
            "photo_usage_disclaimer_accepted": True,
        },
    )
    limited = client.post(
        "/api/v1/auth/register",
        headers={"X-Forwarded-For": "198.51.100.12"},
        json={
            "email": "third@example.com",
            "display_name": "Third",
            "password": "strong-password-3",
            "household_name": "Third Cellar",
            "locale": "it",
            "legal_document_version": LEGAL_DOCUMENT_VERSION,
            "privacy_policy_accepted": True,
            "terms_accepted": True,
            "photo_usage_disclaimer_accepted": True,
        },
    )

    assert first.status_code == 201
    assert second.status_code == 201
    assert limited.status_code == 429
    assert int(limited.headers["Retry-After"]) >= 1


def test_login_rate_limit_blocks_repeated_account_attempts(monkeypatch):
    client = TestClient(app)
    assert register(client).status_code == 201
    rate_limiter.clear()
    monkeypatch.setattr(settings, "rate_limit_login_ip_attempts", 10)
    monkeypatch.setattr(settings, "rate_limit_login_account_attempts", 2)
    monkeypatch.setattr(settings, "rate_limit_login_window_seconds", 60)

    payload = {"email": "owner@example.com", "password": "incorrect-password"}
    assert client.post("/api/v1/auth/login", json=payload).status_code == 401
    assert client.post("/api/v1/auth/login", json=payload).status_code == 401
    limited = client.post("/api/v1/auth/login", json=payload)

    assert limited.status_code == 429
    assert limited.json()["detail"] == "Too many requests. Try again later."
    assert int(limited.headers["Retry-After"]) >= 1


def test_password_reset_changes_password_invalidates_sessions_and_is_single_use(monkeypatch):
    deliveries = []

    def fake_send_email(*, recipients, subject, body):
        deliveries.append({"recipients": recipients, "subject": subject, "body": body})
        return True

    monkeypatch.setattr("app.api.routes.auth.send_email", fake_send_email)
    monkeypatch.setattr(settings, "smtp_host", "smtp.example.com")
    monkeypatch.setattr(settings, "smtp_from_email", "noreply@example.com")
    client = TestClient(app)
    assert register(client).status_code == 201
    reset_client = TestClient(app)

    requested = reset_client.post(
        "/api/v1/auth/password-reset/request", json={"email": "owner@example.com"}
    )
    assert requested.status_code == 204
    assert len(deliveries) == 1
    reset_url = next(
        part for part in deliveries[0]["body"].split() if "password_reset_token=" in part
    )
    token = parse_qs(urlparse(reset_url).query)["password_reset_token"][0]

    completed = reset_client.post(
        "/api/v1/auth/password-reset/confirm",
        json={"token": token, "password": "new-strong-password-1"},
    )
    assert completed.status_code == 204
    assert client.get("/api/v1/session").json()["authenticated"] is False
    assert (
        TestClient(app)
        .post(
            "/api/v1/auth/login",
            json={"email": "owner@example.com", "password": "strong-password-1"},
        )
        .status_code
        == 401
    )
    assert (
        TestClient(app)
        .post(
            "/api/v1/auth/login",
            json={"email": "owner@example.com", "password": "new-strong-password-1"},
        )
        .status_code
        == 200
    )
    assert (
        reset_client.post(
            "/api/v1/auth/password-reset/confirm",
            json={"token": token, "password": "another-strong-password"},
        ).status_code
        == 400
    )

    unknown = reset_client.post(
        "/api/v1/auth/password-reset/request", json={"email": "unknown@example.com"}
    )
    assert unknown.status_code == 204
    assert len(deliveries) == 1


def test_email_verification_and_passkey_options_are_rate_limited(monkeypatch):
    client = TestClient(app)
    assert register(client).status_code == 201
    rate_limiter.clear()
    monkeypatch.setattr(settings, "rate_limit_verify_email_attempts", 1)
    monkeypatch.setattr(settings, "rate_limit_verify_email_window_seconds", 60)

    payload = {"token": "invalid-verification-token"}
    assert client.post("/api/v1/auth/verify-email", json=payload).status_code == 400
    assert client.post("/api/v1/auth/verify-email", json=payload).status_code == 429

    rate_limiter.clear()
    monkeypatch.setattr(settings, "rate_limit_passkey_options_attempts", 1)
    monkeypatch.setattr(settings, "rate_limit_passkey_window_seconds", 60)
    assert (
        client.post("/api/v1/auth/passkeys/register/options", json={"name": "Laptop"}).status_code
        == 200
    )
    assert (
        client.post("/api/v1/auth/passkeys/register/options", json={"name": "Laptop"}).status_code
        == 429
    )


def test_register_receives_welcome_ai_credit():
    client = TestClient(app)
    registered = register(client)
    assert registered.status_code == 201

    billing = client.get("/api/v1/billing/status")
    assert billing.status_code == 200
    assert billing.json()["ai_credit_balance_usd"] == "0.500000"

    users = client.get("/api/v1/auth/users")
    assert users.status_code == 200
    assert users.json()[0]["ai_credit_balance_usd"] == "0.500000"

    with TestingSessionLocal() as db:
        credit_entries = db.query(UserAiCreditTransaction).all()
        assert len(credit_entries) == 1
        assert credit_entries[0].amount_usd == Decimal("0.500000")
        assert credit_entries[0].source == "signup_bonus"
        notifications = db.query(UserNotification).all()
        assert len(notifications) == 1
        assert notifications[0].kind == "ai_credits"


def test_app_admin_can_set_user_ai_credit_balance():
    admin_client = TestClient(app)
    user_client = TestClient(app)
    assert register(admin_client).status_code == 201
    assert (
        register(user_client, email="gifted@example.com", password="strong-password-2").status_code
        == 201
    )

    app_user = next(
        user
        for user in admin_client.get("/api/v1/auth/users").json()
        if user["email"] == "gifted@example.com"
    )
    assert app_user["ai_credit_balance_usd"] == "0.500000"
    assert (
        admin_client.post(f"/api/v1/auth/pending-users/{app_user['id']}/approve").status_code == 200
    )

    updated = admin_client.patch(
        f"/api/v1/auth/users/{app_user['id']}",
        json={"ai_credit_balance_target_usd": "1.75", "ai_credit_note": "Welcome gift"},
    )
    assert updated.status_code == 200
    assert updated.json()["ai_credit_balance_usd"] == "1.750000"
    assert (
        user_client.post(
            "/api/v1/auth/login",
            json={"email": "gifted@example.com", "password": "strong-password-2"},
        ).status_code
        == 200
    )
    user_notifications = user_client.get("/api/v1/notifications")
    assert user_notifications.status_code == 200
    assert any(
        "Welcome gift" in notification["message"] for notification in user_notifications.json()
    )

    second_update = admin_client.patch(
        f"/api/v1/auth/users/{app_user['id']}",
        json={"ai_credit_balance_target_usd": "2.00", "ai_credit_note": "Second gift"},
    )
    assert second_update.status_code == 200
    second_notifications = user_client.get("/api/v1/notifications")
    assert second_notifications.status_code == 200
    assert any(
        "Second gift" in notification["message"] for notification in second_notifications.json()
    )

    with TestingSessionLocal() as db:
        user = db.get(User, uuid.UUID(app_user["id"]))
        assert user is not None
        credit_entries = list(
            db.query(UserAiCreditTransaction)
            .filter(UserAiCreditTransaction.user_id == user.id)
            .order_by(UserAiCreditTransaction.created_at.asc())
        )
        assert len(credit_entries) == 3
        assert credit_entries[0].source == "signup_bonus"
        assert credit_entries[0].amount_usd == Decimal("0.500000")
        assert credit_entries[1].source == "admin_adjustment"
        assert credit_entries[1].amount_usd == Decimal("1.250000")
        assert "Welcome gift" in credit_entries[1].note
        assert credit_entries[2].source == "admin_adjustment"
        assert credit_entries[2].amount_usd == Decimal("0.250000")
        assert "Second gift" in credit_entries[2].note

        notifications = list(
            db.query(UserNotification).filter(UserNotification.user_id == user.id).all()
        )
        ai_credit_notification = next(
            notification
            for notification in notifications
            if notification.kind == "ai_credits" and "Welcome gift" in notification.message
        )
        assert "Welcome gift" in ai_credit_notification.message
        assert any(
            notification.kind == "ai_credits" and "Second gift" in notification.message
            for notification in notifications
        )


def test_app_admin_user_stats_endpoint_summarizes_cellar_and_ai_usage():
    admin_client = TestClient(app)
    member_client = TestClient(app)
    assert register(admin_client).status_code == 201
    assert (
        register(
            member_client, email="member@example.com", password="strong-password-2"
        ).status_code
        == 201
    )

    pending_user = next(
        user
        for user in admin_client.get("/api/v1/auth/pending-users").json()
        if user["email"] == "member@example.com"
    )
    assert (
        admin_client.post(f"/api/v1/auth/pending-users/{pending_user['id']}/approve").status_code
        == 200
    )
    assert (
        member_client.post(
            "/api/v1/auth/login",
            json={"email": "member@example.com", "password": "strong-password-2"},
        ).status_code
        == 200
    )

    session = member_client.get("/api/v1/session").json()
    with TestingSessionLocal() as db:
        member = db.get(User, uuid.UUID(session["user_id"]))
        household = db.get(Household, uuid.UUID(session["active_household_id"]))
        assert member is not None
        assert household is not None
        db.add_all(
            [
                Wine(
                    household_id=household.id,
                    created_by_user_id=member.id,
                    name="Barolo",
                    quantity=3,
                    price=Decimal("50.00"),
                ),
                Wine(
                    household_id=household.id,
                    created_by_user_id=member.id,
                    name="Brunello",
                    quantity=2,
                    price=Decimal("65.00"),
                ),
                AiAuditLog(
                    household_id=household.id,
                    user_id=member.id,
                    entity_type="wine",
                    entity_id=uuid.uuid4(),
                    feature="ai_notes",
                    model="gpt-5.4-mini",
                    outcome="success",
                    summary="Generated notes",
                    total_tokens=120,
                    estimated_cost_usd=Decimal("0.001000"),
                    created_at=datetime.now(UTC),
                ),
                AiAuditLog(
                    household_id=household.id,
                    user_id=member.id,
                    entity_type="wine",
                    entity_id=uuid.uuid4(),
                    feature="ai_value",
                    model="gpt-5.4-mini",
                    outcome="success",
                    summary="Estimated value",
                    total_tokens=140,
                    estimated_cost_usd=Decimal("0.001400"),
                    created_at=datetime.now(UTC),
                ),
            ],
        )
        db.commit()

    stats = admin_client.get("/api/v1/auth/users/stats")
    assert stats.status_code == 200
    member_stats = next(user for user in stats.json() if user["email"] == "member@example.com")
    assert member_stats["households_total"] == 1
    assert member_stats["cellar_wines_total"] == 2
    assert member_stats["cellar_bottles_total"] == 5
    assert member_stats["wines_created_total"] == 2
    assert member_stats["ai_requests_total"] == 2
    assert member_stats["last_sign_in_at"] is not None
    assert member_stats["last_ai_request_at"] is not None
    assert member_stats["last_activity_at"] is not None

    forbidden = member_client.get("/api/v1/auth/users/stats")
    assert forbidden.status_code == 403


def test_app_admin_can_fetch_single_user_stats():
    admin_client = TestClient(app)
    member_client = TestClient(app)
    assert register(admin_client).status_code == 201
    assert (
        register(
            member_client, email="detail@example.com", password="strong-password-2"
        ).status_code
        == 201
    )

    pending_user = next(
        user
        for user in admin_client.get("/api/v1/auth/pending-users").json()
        if user["email"] == "detail@example.com"
    )
    assert (
        admin_client.post(f"/api/v1/auth/pending-users/{pending_user['id']}/approve").status_code
        == 200
    )
    assert (
        member_client.post(
            "/api/v1/auth/login",
            json={"email": "detail@example.com", "password": "strong-password-2"},
        ).status_code
        == 200
    )

    user_stats = admin_client.get(f"/api/v1/auth/users/{pending_user['id']}/stats")
    assert user_stats.status_code == 200
    assert user_stats.json()["email"] == "detail@example.com"
    assert user_stats.json()["households_total"] == 1

    missing = admin_client.get(f"/api/v1/auth/users/{uuid.uuid4()}/stats")
    assert missing.status_code == 404

    forbidden = member_client.get(f"/api/v1/auth/users/{pending_user['id']}/stats")
    assert forbidden.status_code == 403


def test_register_auto_approves_when_approval_is_disabled(monkeypatch):
    from app.api.routes import auth as auth_routes

    deliveries: list[dict[str, object]] = []

    def fake_send_email(*, recipients: list[str], subject: str, body: str) -> bool:
        deliveries.append({"recipients": recipients, "subject": subject, "body": body})
        return True

    monkeypatch.setattr(auth_routes, "send_email", fake_send_email)
    monkeypatch.setattr(settings, "registration_requires_approval", False)
    monkeypatch.setattr(settings, "smtp_host", "smtp.example.com")
    monkeypatch.setattr(settings, "smtp_from_email", "noreply@example.com")

    admin_client = TestClient(app)
    assert register(admin_client).status_code == 201

    user_client = TestClient(app)
    registered = register(user_client, email="production@example.com", password="strong-password-2")
    assert registered.status_code == 201
    assert registered.json()["authenticated"] is False
    assert registered.json()["pending_approval"] is False
    assert registered.json()["pending_email_verification"] is True
    admin_notifications = admin_client.get("/api/v1/notifications")
    assert admin_notifications.status_code == 200
    assert admin_notifications.json()[0]["kind"] == "new_user_registration"
    assert "production@example.com" in admin_notifications.json()[0]["message"]

    blocked_login = user_client.post(
        "/api/v1/auth/login",
        json={"email": "production@example.com", "password": "strong-password-2"},
    )
    assert blocked_login.status_code == 403
    assert "verification" in blocked_login.json()["detail"].lower()

    verification_email = next(
        message for message in deliveries if message["recipients"] == ["production@example.com"]
    )
    verification_url = str(verification_email["body"]).split("email_verify_token=", 1)[1].split()[0]
    token = parse_qs(f"email_verify_token={verification_url}")["email_verify_token"][0]
    prefetched = user_client.get(f"/api/v1/auth/verify-email?token={token}", follow_redirects=False)
    assert prefetched.status_code == 303

    still_blocked_login = user_client.post(
        "/api/v1/auth/login",
        json={"email": "production@example.com", "password": "strong-password-2"},
    )
    assert still_blocked_login.status_code == 403

    verified = user_client.post("/api/v1/auth/verify-email", json={"token": token})
    assert verified.status_code == 200

    login = user_client.post(
        "/api/v1/auth/login",
        json={"email": "production@example.com", "password": "strong-password-2"},
    )
    assert login.status_code == 200
    assert login.json()["authenticated"] is True

    pending_users = admin_client.get("/api/v1/auth/pending-users")
    assert pending_users.status_code == 200
    assert pending_users.json() == []


def test_register_auto_approves_with_resend_configuration(monkeypatch):
    from app.api.routes import auth as auth_routes

    deliveries: list[dict[str, object]] = []

    def fake_send_email(*, recipients: list[str], subject: str, body: str) -> bool:
        deliveries.append({"recipients": recipients, "subject": subject, "body": body})
        return True

    monkeypatch.setattr(auth_routes, "send_email", fake_send_email)
    monkeypatch.setattr(settings, "registration_requires_approval", False)
    monkeypatch.setattr(settings, "email_provider", "resend")
    monkeypatch.setattr(settings, "resend_api_key", "re_test_key")
    monkeypatch.setattr(settings, "email_from_email", "noreply@example.com")
    monkeypatch.setattr(settings, "smtp_host", "")

    admin_client = TestClient(app)
    assert register(admin_client).status_code == 201

    user_client = TestClient(app)
    registered = register(user_client, email="resend@example.com", password="strong-password-2")
    assert registered.status_code == 201
    assert registered.json()["pending_email_verification"] is True

    verification_email = next(
        message for message in deliveries if message["recipients"] == ["resend@example.com"]
    )
    assert "email_verify_token=" in str(verification_email["body"])


def test_pending_registration_sends_admin_email(monkeypatch):
    from app.api.routes import auth as auth_routes

    deliveries: list[dict[str, object]] = []

    def fake_send_email(*, recipients: list[str], subject: str, body: str) -> bool:
        deliveries.append({"recipients": recipients, "subject": subject, "body": body})
        return True

    monkeypatch.setattr(auth_routes, "send_email", fake_send_email)
    monkeypatch.setattr(settings, "smtp_host", "smtp.example.com")
    monkeypatch.setattr(settings, "smtp_from_email", "noreply@example.com")

    admin_client = TestClient(app)
    assert register(admin_client).status_code == 201

    pending_client = TestClient(app)
    pending = register(pending_client, email="pending@example.com", password="strong-password-2")
    assert pending.status_code == 201
    assert pending.json()["pending_approval"] is True

    admin_email = next(
        message for message in deliveries if message["recipients"] == ["owner@example.com"]
    )
    user_email = next(
        message for message in deliveries if message["recipients"] == ["pending@example.com"]
    )

    assert "pending@example.com" in str(admin_email["body"])
    assert "Main Cellar" in str(admin_email["body"])
    assert "awaiting approval" in str(user_email["body"]).lower()


def test_pending_user_approval_and_rejection_send_user_email(monkeypatch):
    from app.api.routes import auth as auth_routes

    deliveries: list[dict[str, object]] = []

    def fake_send_email(*, recipients: list[str], subject: str, body: str) -> bool:
        deliveries.append({"recipients": recipients, "subject": subject, "body": body})
        return True

    monkeypatch.setattr(auth_routes, "send_email", fake_send_email)
    monkeypatch.setattr(settings, "smtp_host", "smtp.example.com")
    monkeypatch.setattr(settings, "smtp_from_email", "noreply@example.com")

    admin_client = TestClient(app)
    assert register(admin_client).status_code == 201

    pending_client = TestClient(app)
    assert (
        register(pending_client, email="approve@example.com", password="strong-password-2").json()[
            "pending_approval"
        ]
        is True
    )
    approve_target = next(
        user
        for user in admin_client.get("/api/v1/auth/pending-users").json()
        if user["email"] == "approve@example.com"
    )
    approved = admin_client.post(f"/api/v1/auth/pending-users/{approve_target['id']}/approve")
    assert approved.status_code == 200

    reject_client = TestClient(app)
    assert (
        register(reject_client, email="reject@example.com", password="strong-password-3").json()[
            "pending_approval"
        ]
        is True
    )
    reject_target = next(
        user
        for user in admin_client.get("/api/v1/auth/pending-users").json()
        if user["email"] == "reject@example.com"
    )
    rejected = admin_client.delete(f"/api/v1/auth/pending-users/{reject_target['id']}")
    assert rejected.status_code == 204

    approval_email = next(
        message
        for message in deliveries
        if message["recipients"] == ["approve@example.com"]
        and "approved" in str(message["subject"]).lower()
    )
    rejection_email = next(
        message
        for message in deliveries
        if message["recipients"] == ["reject@example.com"]
        and "not approved" in str(message["subject"]).lower()
    )
    assert "approved" in str(approval_email["subject"]).lower()
    assert "not approved" in str(rejection_email["subject"]).lower()


def test_household_invite_sends_email(monkeypatch):
    from app.api.routes import households as household_routes

    deliveries: list[dict[str, object]] = []

    def fake_send_email(*, recipients: list[str], subject: str, body: str) -> bool:
        deliveries.append({"recipients": recipients, "subject": subject, "body": body})
        return True

    monkeypatch.setattr(household_routes, "send_email", fake_send_email)
    monkeypatch.setattr(settings, "smtp_host", "smtp.example.com")
    monkeypatch.setattr(settings, "smtp_from_email", "noreply@example.com")

    owner = TestClient(app)
    assert register(owner).status_code == 201
    invite = owner.post(
        "/api/v1/household/invites", json={"email": "viewer@example.com", "role": "viewer"}
    )
    assert invite.status_code == 201

    assert len(deliveries) == 1
    assert deliveries[0]["recipients"] == ["viewer@example.com"]
    assert "Renamed Cellar" not in str(deliveries[0]["body"])
    assert "Main Cellar" in str(deliveries[0]["body"])
    assert "viewer" in str(deliveries[0]["body"]).lower()


def test_contact_support_sends_email_with_optional_context(monkeypatch):
    from app.api.routes import support as support_routes

    deliveries: list[dict[str, object]] = []

    def fake_send_email(*, recipients: list[str], subject: str, body: str) -> bool:
        deliveries.append({"recipients": recipients, "subject": subject, "body": body})
        return True

    monkeypatch.setattr(support_routes, "send_email", fake_send_email)
    monkeypatch.setattr(settings, "smtp_host", "smtp.example.com")
    monkeypatch.setattr(settings, "smtp_from_email", "noreply@example.com")

    admin_client = TestClient(app)
    assert register(admin_client).status_code == 201

    anonymous = TestClient(app)
    response = anonymous.post(
        "/api/v1/support/contact",
        json={
            "email": "guest@example.com",
            "subject": "Need help",
            "message": "I cannot understand how to start using the app.",
        },
    )
    assert response.status_code == 202

    authenticated = admin_client.post(
        "/api/v1/support/contact",
        json={
            "email": "owner@example.com",
            "subject": "Billing help",
            "message": "I need help with the redeem code screen after login.",
        },
    )
    assert authenticated.status_code == 202
    assert len(deliveries) == 2
    assert deliveries[0]["recipients"] == ["owner@example.com"]
    assert "guest@example.com" in str(deliveries[0]["body"])
    assert "Authenticated user:" not in str(deliveries[0]["body"])
    assert "Authenticated user: Cellar Owner <owner@example.com>" in str(deliveries[1]["body"])
    assert "Active household: Main Cellar" in str(deliveries[1]["body"])


def test_contact_support_is_rate_limited(monkeypatch):
    from app.api.routes import support as support_routes

    monkeypatch.setattr(support_routes, "send_email", lambda **_kwargs: True)
    monkeypatch.setattr(settings, "rate_limit_support_attempts", 2)
    monkeypatch.setattr(settings, "rate_limit_support_window_seconds", 60)
    client = TestClient(app)
    assert register(client).status_code == 201
    rate_limiter.clear()
    payload = {
        "email": "guest@example.com",
        "subject": "Need help",
        "message": "I need assistance with my cellar.",
    }

    assert client.post("/api/v1/support/contact", json=payload).status_code == 202
    assert client.post("/api/v1/support/contact", json=payload).status_code == 202
    limited = client.post("/api/v1/support/contact", json=payload)

    assert limited.status_code == 429
    assert int(limited.headers["Retry-After"]) >= 1


def test_notifications_generate_smart_reminders_without_duplicates():
    client = TestClient(app)
    assert register(client).status_code == 201

    with TestingSessionLocal() as db:
        owner = db.query(User).filter(User.email == "owner@example.com").one()
        household = db.query(Household).filter(Household.name == "Main Cellar").one()
        db.add_all(
            [
                Wine(
                    household_id=household.id,
                    created_by_user_id=owner.id,
                    name="Ready Bottle",
                    producer="Producer A",
                    vintage="2020",
                    quantity=1,
                    drink_from=2024,
                    drink_to=2028,
                ),
                Wine(
                    household_id=household.id,
                    created_by_user_id=owner.id,
                    name="Past Peak Bottle",
                    producer="Producer B",
                    vintage="2015",
                    quantity=1,
                    drink_to=2024,
                ),
                Wine(
                    household_id=household.id,
                    created_by_user_id=owner.id,
                    name="Delivery Bottle",
                    producer="Producer C",
                    vintage="2021",
                    quantity=1,
                    status="Ordered",
                    expected_delivery=(datetime.now(UTC) + timedelta(days=10)).date(),
                ),
                Wine(
                    household_id=household.id,
                    created_by_user_id=owner.id,
                    name="Pickup Bottle",
                    producer="Producer D",
                    vintage="2022",
                    quantity=1,
                    status="To collect",
                ),
            ]
        )
        db.commit()

    notifications = client.get("/api/v1/notifications")
    assert notifications.status_code == 200
    payload = notifications.json()
    kinds = {item["kind"] for item in payload}
    assert "smart_drink_now" in kinds
    assert "smart_past_window" in kinds
    assert "smart_future_deliveries" in kinds

    center = client.get("/api/v1/notifications/center")
    assert center.status_code == 200
    to_collect_items = [
        item for item in center.json()["items"] if item["kind"] == "smart_to_collect"
    ]
    assert all(item["category"] == "action" for item in to_collect_items)

    with TestingSessionLocal() as db:
        assert (
            db.query(UserNotification)
            .filter(
                UserNotification.user_id
                == db.query(User).filter(User.email == "owner@example.com").one().id
            )
            .count()
            == 5
        )

    drink_now_notification = next(item for item in payload if item["kind"] == "smart_drink_now")
    marked = client.post(f"/api/v1/notifications/{drink_now_notification['id']}/read")
    assert marked.status_code == 204

    refreshed = client.get("/api/v1/notifications")
    assert refreshed.status_code == 200
    refreshed_payload = refreshed.json()
    assert all(item["id"] != drink_now_notification["id"] for item in refreshed_payload)
    assert not any(item["kind"] == "smart_drink_now" for item in refreshed_payload)

    with TestingSessionLocal() as db:
        assert db.query(UserNotification).count() == 4

    regenerated = client.get(
        "/api/v1/notifications/center?category=system&view=active&item_state=all"
    )
    assert regenerated.status_code == 200
    assert not any(item["kind"] == "smart_drink_now" for item in regenerated.json()["items"])
    with TestingSessionLocal() as db:
        assert db.query(UserNotification).count() == 4


def test_notifications_flag_past_due_deliveries_that_never_arrived():
    client = TestClient(app)
    assert register(client).status_code == 201
    today = datetime.now(UTC).date()

    def bottle(name: str, status: str, days: int) -> Wine:
        return Wine(
            household_id=household.id,
            created_by_user_id=owner.id,
            name=name,
            producer="Producer",
            vintage="2021",
            quantity=1,
            merchant="Enoteca Test",
            status=status,
            expected_delivery=today + timedelta(days=days),
        )

    with TestingSessionLocal() as db:
        owner = db.query(User).filter(User.email == "owner@example.com").one()
        household = db.query(Household).filter(Household.name == "Main Cellar").one()
        db.add_all(
            [
                bottle("Missed Bottle", "Ordered", -5),
                bottle("Received Bottle", "Delivered", -10),
                bottle("Cellar Bottle", "in_cellar", -12),
                bottle("Pickup Bottle", "To collect", -3),
                bottle("Due Today Bottle", "Ordered", 0),
                bottle("Future Bottle", "Ordered", 10),
            ]
        )
        db.commit()

    center = client.get("/api/v1/notifications/center")
    assert center.status_code == 200
    missed = [item for item in center.json()["items"] if item["kind"] == "smart_missed_deliveries"]
    assert len(missed) == 1
    assert missed[0]["category"] == "action"
    assert missed[0]["title"] == "Consegna mancata"
    assert "Missed Bottle 2021 (Enoteca Test)" in missed[0]["message"]
    assert (today - timedelta(days=5)).strftime("%d/%m/%Y") in missed[0]["message"]
    for other in ["Received", "Cellar", "Pickup", "Due Today", "Future"]:
        assert f"{other} Bottle" not in missed[0]["message"]
    notifications = client.get("/api/v1/notifications").json()
    assert next(item for item in notifications if item["kind"] == "smart_missed_deliveries")[
        "action_url"
    ] == "/home?focus=timeline"

    # Refreshing does not repeat it; a newly late order produces a new reminder.
    client.get("/api/v1/notifications")
    with TestingSessionLocal() as db:
        owner = db.query(User).filter(User.email == "owner@example.com").one()
        household = db.query(Household).filter(Household.name == "Main Cellar").one()
        assert (
            db.query(UserNotification)
            .filter(
                UserNotification.user_id == owner.id,
                UserNotification.kind == "smart_missed_deliveries",
            )
            .count()
            == 1
        )
        db.add(bottle("Second Missed Bottle", "Shipped", -1))
        db.commit()
    items = client.get("/api/v1/notifications/center").json()["items"]
    latest = [item for item in items if item["kind"] == "smart_missed_deliveries"]
    assert len(latest) == 2
    assert any(
        item["title"] == "Consegne mancate" and item["message"].startswith("2 consegne previste")
        for item in latest
    )


def test_notifications_ask_to_rate_recent_bottles_drunk_without_stars():
    client = TestClient(app)
    assert register(client).status_code == 201
    today = datetime.now(UTC).date()

    with TestingSessionLocal() as db:
        owner = db.query(User).filter(User.email == "owner@example.com").one()
        household = db.query(Household).filter(Household.name == "Main Cellar").one()
        wine = Wine(
            household_id=household.id,
            created_by_user_id=owner.id,
            name="Barolo",
            producer="Producer",
            vintage="2019",
            quantity=3,
        )
        db.add(wine)
        db.flush()

        def tasting(days_ago: int, rating: int) -> WineTastingEntry:
            return WineTastingEntry(
                wine_id=wine.id,
                household_id=household.id,
                created_by_user_id=owner.id,
                consumed_at=today - timedelta(days=days_ago),
                rating=rating,
            )

        yesterday = tasting(1, 0)
        someone_else = tasting(1, 0)
        someone_else.created_by_user_id = None
        db.add_all([yesterday, tasting(2, 5), tasting(10, 0), tasting(0, 0), someone_else])
        db.flush()
        wine.tasting_history = [
            {
                "id": str(entry.id),
                "consumed_at": entry.consumed_at.isoformat(),
                "created_at": datetime.now(UTC).isoformat(),
                "rating": 0,
                "note": "",
            }
            for entry in (yesterday, someone_else)
        ]
        db.commit()
        wine_id, yesterday_id, someone_else_id = str(wine.id), str(yesterday.id), str(someone_else.id)

    center = client.get("/api/v1/notifications/center").json()["items"]
    reminders = [item for item in center if item["kind"] == "smart_rate_tastings"]
    assert len(reminders) == 1
    assert reminders[0]["category"] == "action"
    assert reminders[0]["title"] == "Com'era?"
    # Only yesterday's unrated bottle: rated, too old and still-tonight ones are left out.
    assert "Barolo 2019" in reminders[0]["message"]
    assert (today - timedelta(days=1)).strftime("%d/%m/%Y") in reminders[0]["message"]
    notifications = client.get("/api/v1/notifications").json()
    reminder = next(item for item in notifications if item["kind"] == "smart_rate_tastings")
    assert reminder["action_url"] == "/history?section=tastings"

    # The reminder can be answered in one tap from the notification panel.
    to_rate = client.get("/api/v1/notifications/tastings-to-rate").json()
    assert [item["tasting_id"] for item in to_rate] == [yesterday_id]
    assert to_rate[0]["wine_name"] == "Barolo"
    assert client.post(f"/api/v1/wines/{wine_id}/tastings/{yesterday_id}/rating", json={"rating": 7}).status_code == 422
    rated = client.post(f"/api/v1/wines/{wine_id}/tastings/{yesterday_id}/rating", json={"rating": 2.5})
    assert rated.status_code == 200, rated.text
    entry = next(item for item in rated.json()["tasting_history"] if item["id"] == yesterday_id)
    assert entry["rating"] == 2.5
    assert client.get("/api/v1/notifications/tastings-to-rate").json() == []
    # Another member's tasting shapes their profile, not this user's.
    assert client.post(f"/api/v1/wines/{wine_id}/tastings/{someone_else_id}/rating", json={"rating": 5}).status_code == 403


def test_notification_center_history_filters_and_pagination():
    client = TestClient(app)
    assert register(client).status_code == 201

    with TestingSessionLocal() as db:
        owner = db.query(User).filter(User.email == "owner@example.com").one()
        db.add_all(
            [
                UserNotification(
                    user_id=owner.id,
                    kind="info",
                    title=f"System event {index}",
                    message="Notification center pagination test",
                    fingerprint=f"notification-center-page:{index}",
                )
                for index in range(25)
            ]
        )
        db.commit()

    first_page = client.get(
        "/api/v1/notifications/center?category=system&view=active&item_state=all&limit=10"
    )
    assert first_page.status_code == 200
    assert len(first_page.json()["items"]) == 10
    created_at_values = [item["created_at"] for item in first_page.json()["items"]]
    assert created_at_values == sorted(created_at_values, reverse=True)
    assert first_page.json()["has_more"] is True
    assert first_page.json()["next_offset"] == 10

    second_page = client.get(
        "/api/v1/notifications/center?category=system&view=active&item_state=all&limit=10&offset=10"
    )
    assert second_page.status_code == 200
    assert set(item["id"] for item in first_page.json()["items"]).isdisjoint(
        item["id"] for item in second_page.json()["items"]
    )

    notification_id = first_page.json()["items"][0]["id"]
    assert client.post(f"/api/v1/notifications/{notification_id}/archive").status_code == 204
    archived = client.get(
        "/api/v1/notifications/center?category=system&view=archived&item_state=all"
    )
    assert archived.status_code == 200
    archived_item = next(item for item in archived.json()["items"] if item["id"] == notification_id)
    assert archived_item["state"] == "archived"

    assert client.post(f"/api/v1/notifications/{notification_id}/restore").status_code == 204
    restored = client.get(
        "/api/v1/notifications/center?category=system&view=active&item_state=unread"
    )
    assert any(item["id"] == notification_id for item in restored.json()["items"])

    assert client.post(f"/api/v1/notifications/{notification_id}/archive").status_code == 204
    assert client.delete(f"/api/v1/notifications/{notification_id}").status_code == 204
    after_delete = client.get(
        "/api/v1/notifications/center?category=system&view=archived&item_state=all"
    )
    assert all(item["id"] != notification_id for item in after_delete.json()["items"])
    with TestingSessionLocal() as db:
        assert db.get(UserNotification, uuid.UUID(notification_id)) is None
    assert client.delete(f"/api/v1/notifications/{notification_id}").status_code == 404

    assert client.post("/api/v1/notifications/read-all").status_code == 204
    unread = client.get(
        "/api/v1/notifications/center?category=system&view=active&item_state=unread"
    )
    assert unread.status_code == 200
    assert unread.json()["items"] == []
    with TestingSessionLocal() as db:
        assert (
            db.query(UserNotification)
            .filter(UserNotification.fingerprint.like("notification-center-page:%"))
            .count()
            == 0
        )


def test_authenticated_user_can_read_wine_catalog():
    client = TestClient(app)
    assert register(client).status_code == 201

    response = client.get("/api/v1/wines/catalog?q=chateau&limit=10")
    assert response.status_code == 200
    catalog = response.json()
    assert 1 <= len(catalog) <= 10
    assert {"id", "name", "producer", "region", "appellation", "type", "format"} <= set(catalog[0])


def test_create_wine_adds_pending_entry_to_catalog_for_admin_approval():
    client = TestClient(app)
    assert register(client).status_code == 201

    created = client.post(
        "/api/v1/wines",
        json={
            "name": "Unique Catalog Test",
            "producer": "Producer Test",
            "quantity": 1,
            "type": "Red",
            "region": "Ticino",
            "appellation": "Ticino DOC",
            "format": "Bottle (750ml)",
        },
    )
    assert created.status_code == 201

    catalog = client.get("/api/v1/wines/catalog?q=unique%20catalog%20test")
    assert catalog.status_code == 200
    assert catalog.json() == []

    pending = client.get("/api/v1/wines/catalog/pending")
    assert pending.status_code == 200
    pending_entry = next(
        entry for entry in pending.json() if entry["name"] == "Unique Catalog Test"
    )
    assert pending_entry["producer"] == "Producer Test"
    assert pending_entry["is_active"] is False

    approved = client.post(f"/api/v1/wines/catalog/{pending_entry['id']}/approve")
    assert approved.status_code == 200
    assert approved.json()["is_active"] is True

    catalog = client.get("/api/v1/wines/catalog?q=unique%20catalog%20test")
    assert catalog.status_code == 200
    assert catalog.json()[0]["name"] == "Unique Catalog Test"
    assert catalog.json()[0]["producer"] == "Producer Test"


def test_catalog_approval_validates_existing_available_sensory_profiles():
    client = TestClient(app)
    assert register(client).status_code == 201

    created = client.post(
        "/api/v1/wines/catalog",
        json={
            "name": "Vino Profilato Test",
            "producer": "Tenuta Profilo",
            "region": "Ticino",
            "type": "Red",
        },
    )
    assert created.status_code == 201

    with TestingSessionLocal() as db:
        user = db.scalar(select(User).where(User.email == "owner@example.com"))
        assert user is not None
        available_identity = SharedWineIdentity(
            identity_key="catalog-profile-available",
            normalized_name="vino profilato test",
            normalized_producer="tenuta profilo",
            normalized_vintage="2022",
            name="Vino Profilato Test",
            producer="Tenuta Profilo",
            vintage="2022",
        )
        pending_identity = SharedWineIdentity(
            identity_key="catalog-profile-pending",
            normalized_name="vino profilato test",
            normalized_producer="tenuta profilo",
            normalized_vintage="2023",
            name="Vino Profilato Test",
            producer="Tenuta Profilo",
            vintage="2023",
        )
        other_producer_identity = SharedWineIdentity(
            identity_key="catalog-profile-other-producer",
            normalized_name="vino profilato test",
            normalized_producer="altra tenuta",
            normalized_vintage="2022",
            name="Vino Profilato Test",
            producer="Altra Tenuta",
            vintage="2022",
        )
        db.add_all([available_identity, pending_identity, other_producer_identity])
        db.flush()
        available_profile = WineSensoryProfile(
            identity_id=available_identity.id,
            dimensions={"body": 0.72, "acidity": 0.61},
            source="ai",
            confidence=0.82,
            validated=False,
            generation_status="available",
        )
        pending_profile = WineSensoryProfile(
            identity_id=pending_identity.id,
            dimensions={},
            source="pending",
            confidence=0.0,
            validated=False,
            generation_status="pending",
        )
        other_producer_profile = WineSensoryProfile(
            identity_id=other_producer_identity.id,
            dimensions={"body": 0.55},
            source="ai",
            confidence=0.7,
            validated=False,
            generation_status="available",
        )
        db.add_all([available_profile, pending_profile, other_producer_profile])
        db.commit()
        available_profile_id = available_profile.id
        pending_profile_id = pending_profile.id
        other_producer_profile_id = other_producer_profile.id
        user_id = user.id

    approved = client.post(f"/api/v1/wines/catalog/{created.json()['id']}/approve")
    assert approved.status_code == 200

    with TestingSessionLocal() as db:
        available_profile = db.get(WineSensoryProfile, available_profile_id)
        pending_profile = db.get(WineSensoryProfile, pending_profile_id)
        other_producer_profile = db.get(WineSensoryProfile, other_producer_profile_id)
        assert available_profile is not None
        assert available_profile.validated is True
        assert available_profile.last_modified_by_user_id == user_id
        assert pending_profile is not None
        assert pending_profile.validated is False
        assert other_producer_profile is not None
        assert other_producer_profile.validated is False


def test_create_wine_without_complementary_data_does_not_create_catalog_entry():
    client = TestClient(app)
    assert register(client).status_code == 201

    created = client.post("/api/v1/wines", json={"name": "Only Name Wine", "quantity": 1})
    assert created.status_code == 201

    pending = client.get("/api/v1/wines/catalog/pending")
    assert pending.status_code == 200
    assert all(entry["name"] != "Only Name Wine" for entry in pending.json())


def test_create_catalog_entry_ignores_duplicate_aliases_in_same_request():
    client = TestClient(app)
    assert register(client).status_code == 201

    response = client.post(
        "/api/v1/wines/catalog",
        json={
            "name": "Dogaia Brivio",
            "producer": "",
            "region": "Ticino",
            "appellation": "Ticino DOC",
            "type": "Red",
            "format": "Bottle (750ml)",
            "aliases": ["Dogaia Brivio"],
        },
    )
    assert response.status_code == 201
    assert response.json()["name"] == "Dogaia Brivio"
    assert response.json()["is_active"] is False

    repeated = client.post(
        "/api/v1/wines/catalog",
        json={
            "name": "Dogaia Brivio",
            "producer": "",
            "aliases": ["Dogaia Brivio"],
        },
    )
    assert repeated.status_code == 201
    assert repeated.json()["id"] == response.json()["id"]


def test_catalog_keeps_same_wine_name_separate_when_producers_differ():
    client = TestClient(app)
    assert register(client).status_code == 201
    common_name = "Shared Appellation Identity Test"

    first = client.post(
        "/api/v1/wines/catalog",
        json={
            "name": common_name,
            "producer": "First Estate",
            "region": "Tuscany",
            "type": "Red",
        },
    )
    assert first.status_code == 201
    approved = client.post(f"/api/v1/wines/catalog/{first.json()['id']}/approve")
    assert approved.status_code == 200

    second = client.post(
        "/api/v1/wines/catalog",
        json={
            "name": common_name,
            "producer": "Second Estate",
            "region": "Tuscany",
            "type": "Red",
        },
    )
    assert second.status_code == 201
    assert second.json()["id"] != first.json()["id"]
    assert second.json()["producer"] == "Second Estate"

    first_after = client.get(
        "/api/v1/wines/catalog/admin",
        params={"q": f"First Estate {common_name}"},
    )
    assert first_after.status_code == 200
    assert first_after.json()[0]["id"] == first.json()["id"]
    assert first_after.json()[0]["is_active"] is True


def test_create_catalog_entry_requires_complementary_data():
    client = TestClient(app)
    assert register(client).status_code == 201

    response = client.post(
        "/api/v1/wines/catalog", json={"name": "Dogaia Brivio", "aliases": ["Dogaia Brivio"]}
    )
    assert response.status_code == 422


def test_app_admin_can_search_and_delete_catalog_entry():
    client = TestClient(app)
    assert register(client).status_code == 201

    created = client.post(
        "/api/v1/wines/catalog",
        json={
            "name": "Dogaia Brivio",
            "producer": "Guido Brivio",
            "region": "Ticino",
            "type": "Red",
            "aliases": ["Dogaia Brivio"],
        },
    )
    assert created.status_code == 201
    entry_id = created.json()["id"]

    found = client.get("/api/v1/wines/catalog/admin?q=dogaia")
    assert found.status_code == 200
    assert any(entry["id"] == entry_id for entry in found.json())

    deleted = client.delete(f"/api/v1/wines/catalog/{entry_id}")
    assert deleted.status_code == 204

    found_after_delete = client.get("/api/v1/wines/catalog/admin?q=dogaia")
    assert found_after_delete.status_code == 200
    assert all(entry["id"] != entry_id for entry in found_after_delete.json())


def test_ai_wine_label_enrichment(monkeypatch):
    from app.api.routes import ai as ai_routes

    client = TestClient(app)
    assert register(client).status_code == 201
    assert (
        client.patch("/api/v1/ai/settings", json={"openai_api_key": "sk-test"}).status_code == 200
    )
    with TestingSessionLocal() as db:
        user = db.query(User).filter(User.email == "owner@example.com").one()
        user.can_use_label_recognition = True
        db.commit()

    def fake_create_response(*args, **kwargs):
        assert kwargs["web_search"] is True
        return OpenAIResponse(
            text=json.dumps(
                {
                    "name": "Grattamacco Bolgheri Superiore",
                    "producer": "Grattamacco",
                    "vintage": "2016",
                    "type": "Red",
                    "region": "Tuscany",
                    "appellation": "Bolgheri Superiore",
                    "country": "Italy",
                    "grapes_text": "Cabernet Sauvignon, Merlot, Sangiovese",
                    "confidence": "high",
                    "notes": "Known Tuscan red.",
                },
            ),
            usage=TokenUsage(input_tokens=10, output_tokens=20, total_tokens=30),
        )

    monkeypatch.setattr(ai_routes, "create_response", fake_create_response)
    response = client.post(
        "/api/v1/ai/wine-label/enrich", json={"label": "grattamacco bolgheri superiore 2016"}
    )
    assert response.status_code == 200
    assert response.json()["producer"] == "Grattamacco"
    assert response.json()["appellation"] == "Bolgheri Superiore"
    assert response.json()["country"] == "Italy"
    assert response.json()["grapes_text"] == "Cabernet Sauvignon, Merlot, Sangiovese"


def test_manual_wine_data_enrichment_is_funded_by_application(monkeypatch):
    from app.api.routes import ai as ai_routes

    client = TestClient(app)
    assert register(client).status_code == 201
    session = client.get("/api/v1/session").json()
    with TestingSessionLocal() as db:
        current_user = db.get(User, uuid.UUID(session["user_id"]))
        assert current_user is not None
        current_user.can_use_label_recognition = False
        assert current_user.can_use_label_recognition is False
        current_user.is_app_admin = False
        db.add(
            UserEntitlement(
                user_id=current_user.id,
                source="test",
                valid_from=datetime.now(UTC),
                valid_until=datetime.now(UTC) + timedelta(days=30),
            ),
        )
        db.add(
            UserAiCreditTransaction(
                user_id=current_user.id,
                amount_usd=Decimal("5.000000"),
                source="purchase",
                note="Seed AI budget",
            ),
        )
        db.commit()

    assert (
        client.patch(
            "/api/v1/ai/settings", json={"provider_mode": "credits", "grape_model": "gpt-5.4"}
        ).status_code
        == 200
    )
    monkeypatch.setattr(settings, "openai_api_key", "sk-app-test")
    monkeypatch.setattr(settings, "ai_pack_markup_percent", "20")

    def fake_create_response(*args, **kwargs):
        assert args[0] == "gpt-5.4"
        assert kwargs["web_search"] is True
        return OpenAIResponse(
            text=json.dumps(
                {
                    "name": "Dogaia",
                    "producer": "Guido Brivio",
                    "vintage": "",
                    "type": "Red",
                    "region": "Ticino",
                    "appellation": "Ticino DOC",
                    "country": "Switzerland",
                    "grapes_text": "Merlot",
                    "confidence": "high",
                    "notes": "Ticino wine found with producer Guido Brivio.",
                },
            ),
            usage=TokenUsage(input_tokens=1000, output_tokens=500, total_tokens=1500),
            web_search_calls=1,
        )

    monkeypatch.setattr(ai_routes, "create_response", fake_create_response)
    starting_balance = Decimal(client.get("/api/v1/billing/status").json()["ai_credit_balance_usd"])
    response = client.post(
        "/api/v1/ai/wine-label/enrich", json={"label": "Dogaia di Brivio", "source": "manual"}
    )
    assert response.status_code == 200
    assert response.json()["name"] == "Dogaia"
    assert response.json()["producer"] == "Guido Brivio"
    assert response.json()["grapes_text"] == "Merlot"

    billing = client.get("/api/v1/billing/status")
    assert billing.status_code == 200
    assert Decimal(billing.json()["ai_credit_balance_usd"]) == starting_balance

    with TestingSessionLocal() as db:
        audit = db.scalar(select(AiAuditLog).where(AiAuditLog.feature == "wine_name_search"))
        assert audit is not None
        assert audit.estimated_cost_usd > Decimal("0")
        assert audit.sources[-1]["provider_source"] == "application"
        assert audit.sources[-1]["funded_by"] == "application"


def test_photo_wine_data_enrichment_debits_ai_credits(monkeypatch):
    from app.api.routes import ai as ai_routes

    client = TestClient(app)
    assert register(client).status_code == 201
    with TestingSessionLocal() as db:
        user = db.scalar(select(User).where(User.email == "owner@example.com"))
        assert user is not None
        user.can_use_label_recognition = True
        db.add(
            UserAiCreditTransaction(
                user_id=user.id,
                amount_usd=Decimal("1.000000"),
                source="purchase",
                note="Seed AI budget",
            )
        )
        db.commit()

    monkeypatch.setattr(settings, "openai_api_key", "sk-app-test")

    def fake_create_response(*_args, **_kwargs):
        return OpenAIResponse(
            text=json.dumps(
                {
                    "name": "Ribolla Gialla",
                    "producer": "Astoria Wines",
                    "vintage": "2023",
                    "type": "Sparkling",
                    "region": "Veneto",
                    "appellation": "Prosecco DOC",
                    "country": "Italy",
                    "grapes_text": "Glera",
                    "confidence": "high",
                    "notes": "Found a similarly named wine from another producer.",
                }
            ),
            usage=TokenUsage(input_tokens=1000, output_tokens=500, total_tokens=1500),
            web_search_calls=1,
        )

    monkeypatch.setattr(ai_routes, "create_response", fake_create_response)
    starting_balance = Decimal(client.get("/api/v1/billing/status").json()["ai_credit_balance_usd"])
    response = client.post(
        "/api/v1/ai/wine-label/enrich",
        json={
            "label": "Conte Marani Ribolla Gialla Vino Spumante 2023",
            "source": "photo",
            "confirmed_name": "Ribolla Gialla Vino Spumante",
            "confirmed_producer": "Conte Marani",
            "confirmed_vintage": "2023",
            "confirmed_appellation": "Vino Spumante",
        },
    )
    assert response.status_code == 200
    assert response.json()["name"] == "Ribolla Gialla Vino Spumante"
    assert response.json()["producer"] == "Conte Marani"
    assert response.json()["vintage"] == "2023"
    assert response.json()["appellation"] == "Vino Spumante"
    assert response.json()["type"] == ""
    assert response.json()["region"] == ""
    assert response.json()["country"] == ""
    assert response.json()["grapes_text"] == ""
    assert response.json()["confidence"] == "low"
    ending_balance = Decimal(client.get("/api/v1/billing/status").json()["ai_credit_balance_usd"])
    assert ending_balance < starting_balance
    audit_payload = client.get("/api/v1/ai/audit")
    assert audit_payload.status_code == 200
    photo_audit = next(
        entry for entry in audit_payload.json() if entry["feature"] == "wine_photo_enrichment"
    )
    assert Decimal(photo_audit["estimated_cost_usd"]) == starting_balance - ending_balance

    with TestingSessionLocal() as db:
        audit = db.scalar(select(AiAuditLog).where(AiAuditLog.feature == "wine_photo_enrichment"))
        assert audit is not None
        assert audit.estimated_cost_usd == starting_balance - ending_balance
        assert audit.sources[-1]["provider_source"] == "credits"


def test_map_places_are_cached_per_viewport(monkeypatch):
    client = TestClient(app)
    assert register(client).status_code == 201
    calls = 0

    def fake_fetch_places(south: float, west: float, north: float, east: float):
        nonlocal calls
        calls += 1
        assert (south, west, north, east) == (45.0, 8.0, 45.2, 8.2)
        return [{"name": "Cantina di prova", "latitude": 45.1, "longitude": 8.1, "kind": "winery"}]

    monkeypatch.setattr(map_places_route, "fetch_places", fake_fetch_places)
    monkeypatch.setattr(map_places_route, "fetch_nominatim_wine_places", lambda *_args: [])
    query = "south=45&west=8&north=45.2&east=8.2"
    first = client.get(f"/api/v1/map/places?{query}")
    assert first.status_code == 200
    assert first.json() == [
        {"name": "Cantina di prova", "latitude": 45.1, "longitude": 8.1, "kind": "winery"}
    ]
    second = client.get(f"/api/v1/map/places?{query}")
    assert second.status_code == 200
    assert calls == 1


def test_map_place_cache_uses_stable_geographic_cells():
    first = map_places_route.cache_bounds(43.617484, 11.455410, 43.621350, 11.476010)
    nearby = map_places_route.cache_bounds(43.616600, 11.453858, 43.620610, 11.474450)

    assert first == nearby == (43.61, 11.45, 43.63, 11.48)


def test_nominatim_complement_preserves_wineries_and_wine_shops(monkeypatch):
    search_terms: list[str] = []

    def fake_search(_south: float, _west: float, _north: float, _east: float, search_term: str):
        search_terms.append(search_term)
        return [
            {
                "name": "Ornellaia" if search_term == "winery" else "Enoteca di prova",
                "latitude": 43.21,
                "longitude": 10.62,
                "kind": "winery" if search_term == "winery" else "wine_shop",
            }
        ]

    monkeypatch.setattr(map_places_route, "fetch_nominatim_search", fake_search)
    monkeypatch.setattr(map_places_route, "sleep", lambda _seconds: None)

    places = map_places_route.fetch_nominatim_wine_places(43.19, 10.57, 43.24, 10.74)

    assert search_terms == ["winery", "wine shop"]
    assert [place["name"] for place in places] == ["Ornellaia", "Enoteca di prova"]


def test_map_places_complement_sparse_overpass_results_with_nominatim(monkeypatch):
    client = TestClient(app)
    assert register(client).status_code == 201

    monkeypatch.setattr(
        map_places_route,
        "fetch_places",
        lambda *_args: [
            {"name": "Cantina di prova", "latitude": 45.1, "longitude": 8.1, "kind": "winery"}
        ],
    )
    monkeypatch.setattr(
        map_places_route,
        "fetch_nominatim_wine_places",
        lambda *_args: [
            {"name": "Cantina di prova", "latitude": 45.1, "longitude": 8.1, "kind": "wine_shop"},
            {"name": "Enoteca di prova", "latitude": 45.12, "longitude": 8.12, "kind": "wine_shop"},
        ],
    )

    response = client.get("/api/v1/map/places?south=45&west=8&north=45.2&east=8.2")

    assert response.status_code == 200
    assert response.json() == [
        {"name": "Cantina di prova", "latitude": 45.1, "longitude": 8.1, "kind": "winery"},
        {"name": "Enoteca di prova", "latitude": 45.12, "longitude": 8.12, "kind": "wine_shop"},
    ]


def test_app_admin_can_create_and_user_can_redeem_code():
    admin_client = TestClient(app)
    registered = register(admin_client)
    assert registered.status_code == 201

    created = admin_client.post(
        "/api/v1/billing/redeem-codes",
        json={"label": "Trial", "duration_days": 30, "max_redemptions": 1},
    )
    assert created.status_code == 201
    redeem_code = created.json()["code"]
    assert redeem_code.startswith("WCM-")

    listed = admin_client.get("/api/v1/billing/redeem-codes")
    assert listed.status_code == 200
    assert listed.json()[0]["code"] == redeem_code
    assert listed.json()[0]["redeemed_count"] == 0
    unused_code_id = listed.json()[0]["id"]

    user_client = TestClient(app)
    pending = register(user_client, email="redeem@example.com", password="strong-password-2")
    assert pending.status_code == 201
    pending_users = admin_client.get("/api/v1/auth/pending-users").json()
    pending_user = next(user for user in pending_users if user["email"] == "redeem@example.com")
    assert (
        admin_client.post(f"/api/v1/auth/pending-users/{pending_user['id']}/approve").status_code
        == 200
    )
    login = user_client.post(
        "/api/v1/auth/login", json={"email": "redeem@example.com", "password": "strong-password-2"}
    )
    assert login.status_code == 200
    assert login.json()["has_active_entitlement"] is False
    assert user_client.get("/api/v1/wines").status_code == 200

    redeemed = user_client.post("/api/v1/billing/redeem", json={"code": redeem_code})
    assert redeemed.status_code == 200
    assert redeemed.json()["has_active_entitlement"] is True
    assert redeemed.json()["active_source"] == "redeem"
    assert user_client.get("/api/v1/wines").status_code == 200

    access_override = admin_client.patch(
        f"/api/v1/auth/users/{pending_user['id']}",
        json={"access_override_days": 12},
    )
    assert access_override.status_code == 200
    assert access_override.json()["entitlement_days_remaining"] == 12
    assert access_override.json()["access_override_until"] is not None
    disabled_access = admin_client.patch(
        f"/api/v1/auth/users/{pending_user['id']}",
        json={"access_override_days": 0},
    )
    assert disabled_access.status_code == 200
    assert user_client.get("/api/v1/wines").status_code == 200
    restored_access = admin_client.patch(
        f"/api/v1/auth/users/{pending_user['id']}",
        json={"clear_access_override": True},
    )
    assert restored_access.status_code == 200
    assert restored_access.json()["access_override_until"] is None
    assert user_client.get("/api/v1/wines").status_code == 200

    with TestingSessionLocal() as db:
        code = db.get(RedeemCode, uuid.UUID(unused_code_id))
        assert code is not None
        code.expires_at = datetime.now(UTC) - timedelta(minutes=1)
        db.commit()
    assert user_client.get("/api/v1/billing/status").json()["has_active_entitlement"] is True
    assert user_client.get("/api/v1/wines").status_code == 200

    duplicate = user_client.post("/api/v1/billing/redeem", json={"code": redeem_code})
    assert duplicate.status_code == 400
    revoked = admin_client.delete(f"/api/v1/billing/redeem-codes/{unused_code_id}")
    assert revoked.status_code == 204
    listed_after_revoke = admin_client.get("/api/v1/billing/redeem-codes")
    revoked_code = next(code for code in listed_after_revoke.json() if code["id"] == unused_code_id)
    assert revoked_code["is_active"] is False
    assert user_client.get("/api/v1/billing/status").json()["has_active_entitlement"] is True
    force_deleted = admin_client.delete(f"/api/v1/billing/redeem-codes/{unused_code_id}?force=true")
    assert force_deleted.status_code == 204
    assert all(
        code["id"] != unused_code_id
        for code in admin_client.get("/api/v1/billing/redeem-codes").json()
    )
    assert user_client.get("/api/v1/billing/status").json()["has_active_entitlement"] is True

    extra_code = admin_client.post(
        "/api/v1/billing/redeem-codes",
        json={"label": "Unused", "duration_days": 7, "max_redemptions": 1},
    )
    assert extra_code.status_code == 201
    extra_code_id = extra_code.json()["id"]
    deleted = admin_client.delete(f"/api/v1/billing/redeem-codes/{extra_code_id}")
    assert deleted.status_code == 204
    assert all(
        code["id"] != extra_code_id
        for code in admin_client.get("/api/v1/billing/redeem-codes").json()
    )


def test_free_tier_has_private_features_and_ai_pack_after_welcome_credit(monkeypatch):
    from app.api.routes import ai as ai_routes

    admin_client = TestClient(app)
    user_client = TestClient(app)
    assert register(admin_client).status_code == 201
    pricing = admin_client.put(
        "/api/v1/admin/operations/ai-pricing",
        json={
            "price_book_json": "",
            "ai_pack_markup_percent": "20",
            "free_tier_ai_pack_markup_percent": "100",
        },
    )
    assert pricing.status_code == 200
    assert pricing.json()["ai_pack_markup_percent"] == "20"
    assert pricing.json()["free_tier_ai_pack_markup_percent"] == "100"
    assert (
        register(user_client, email="free@example.com", password="strong-password-2").status_code
        == 201
    )
    pending_user = next(
        user
        for user in admin_client.get("/api/v1/auth/pending-users").json()
        if user["email"] == "free@example.com"
    )
    assert (
        admin_client.post(f"/api/v1/auth/pending-users/{pending_user['id']}/approve").status_code
        == 200
    )
    login = user_client.post(
        "/api/v1/auth/login",
        json={"email": "free@example.com", "password": "strong-password-2"},
    )
    assert login.status_code == 200
    assert login.json()["is_free_tier"] is True
    assert login.json()["free_tier_label_limit"] == 15
    assert login.json()["can_use_personal_openai_key"] is False
    assert login.json()["restaurant_mode_available"] is False
    second_cellar = user_client.post("/api/v1/household", json={"name": "Second cellar"})
    assert second_cellar.status_code == 409
    assert "one cellar only" in second_cellar.json()["detail"]

    first_wine = user_client.post(
        "/api/v1/wines", json={"name": "Free cellar wine", "quantity": 40}
    )
    assert first_wine.status_code == 201
    for index in range(2, 16):
        assert (
            user_client.post(
                "/api/v1/wines", json={"name": f"Free cellar wine {index}", "quantity": 1}
            ).status_code
            == 201
        )
    over_limit = user_client.post("/api/v1/wines", json={"name": "Label 16", "quantity": 1})
    assert over_limit.status_code == 409
    assert "15 of 15" in over_limit.json()["detail"]
    reduced = user_client.patch(f"/api/v1/wines/{first_wine.json()['id']}", json={"quantity": 0})
    assert reduced.status_code == 200
    assert (
        user_client.post(
            "/api/v1/wines", json={"name": "Replacement label", "quantity": 1}
        ).status_code
        == 201
    )
    stock_increase = user_client.post(
        "/api/v1/inventory/movements",
        json={
            "wine_id": first_wine.json()["id"],
            "movement_type": "purchase",
            "quantity": 1,
            "unit_cost": 0,
        },
    )
    assert stock_increase.status_code == 409

    personal_key = user_client.patch(
        "/api/v1/ai/settings", json={"openai_api_key": "sk-free-not-allowed"}
    )
    assert personal_key.status_code == 403
    ai_settings = user_client.patch("/api/v1/ai/settings", json={"provider_mode": "credits"})
    assert ai_settings.status_code == 200
    assert ai_settings.json()["provider_mode"] == "credits"
    assert ai_settings.json()["provider_options"] == ["credits"]
    assert ai_settings.json()["can_use_personal_openai_key"] is False

    # The free-tier welcome credit is intentionally one-off. Exhaust it here
    # so this assertion covers the subsequent AI Pack requirement.
    with TestingSessionLocal() as db:
        db.add(
            UserAiCreditTransaction(
                user_id=uuid.UUID(pending_user["id"]),
                amount_usd=Decimal("-0.500000"),
                source="test_adjustment",
                note="Consume welcome AI credit",
            )
        )
        db.commit()
    monkeypatch.setattr(settings, "openai_api_key", "sk-app-test")
    without_pack = user_client.post(f"/api/v1/ai/wines/{first_wine.json()['id']}/notes")
    assert without_pack.status_code == 402
    assert "AI Pack" in without_pack.json()["detail"]

    with TestingSessionLocal() as db:
        free_user = db.get(User, uuid.UUID(pending_user["id"]))
        assert free_user is not None
        free_user.can_use_restaurant_mode = True
        db.add(
            UserAiCreditTransaction(
                user_id=uuid.UUID(pending_user["id"]),
                amount_usd=Decimal("5.000000"),
                source="purchase",
                note="Purchased AI Pack",
            )
        )
        db.commit()
    restaurant_attempt = user_client.patch(
        "/api/v1/household", json={"operating_mode": "restaurant"}
    )
    assert restaurant_attempt.status_code == 403

    def fake_create_response(*_args, **_kwargs):
        return OpenAIResponse(
            text="Structured cellar note.",
            usage=TokenUsage(input_tokens=1000, output_tokens=500, total_tokens=1500),
        )

    monkeypatch.setattr(ai_routes, "create_response", fake_create_response)
    generated = user_client.post(f"/api/v1/ai/wines/{first_wine.json()['id']}/notes")
    assert generated.status_code == 200
    assert user_client.get("/api/v1/billing/status").json()["ai_credit_balance_usd"] == "4.994000"
    usage = user_client.get("/api/v1/ai/usage").json()
    assert usage["all_time"]["estimated_cost_usd"] == "0.006000"


def test_new_user_starts_on_free_tier_without_redeem_code():
    admin_client = TestClient(app)
    assert register(admin_client).status_code == 201

    user_client = TestClient(app)
    pending = register(user_client, email="trial@example.com", password="strong-password-2")
    assert pending.status_code == 201
    pending_user = next(
        user
        for user in admin_client.get("/api/v1/auth/pending-users").json()
        if user["email"] == "trial@example.com"
    )
    assert (
        admin_client.post(f"/api/v1/auth/pending-users/{pending_user['id']}/approve").status_code
        == 200
    )

    login = user_client.post(
        "/api/v1/auth/login", json={"email": "trial@example.com", "password": "strong-password-2"}
    )
    assert login.status_code == 200
    assert login.json()["has_active_entitlement"] is False
    assert user_client.get("/api/v1/wines").status_code == 200

    status_payload = user_client.get("/api/v1/billing/status").json()
    assert status_payload["available_redeem_codes"] == []


def test_new_users_receive_photo_permissions_and_admin_can_disable_them():
    admin_client = TestClient(app)
    assert register(admin_client).status_code == 201

    user_client = TestClient(app)
    pending = register(user_client, email="label-beta@example.com", password="strong-password-2")
    assert pending.status_code == 201
    pending_user = next(
        user
        for user in admin_client.get("/api/v1/auth/pending-users").json()
        if user["email"] == "label-beta@example.com"
    )
    assert (
        admin_client.post(f"/api/v1/auth/pending-users/{pending_user['id']}/approve").status_code
        == 200
    )

    login = user_client.post(
        "/api/v1/auth/login",
        json={"email": "label-beta@example.com", "password": "strong-password-2"},
    )
    assert login.status_code == 200
    assert login.json()["can_use_label_recognition"] is True
    assert login.json()["can_manage_wine_photos"] is True

    app_user = next(
        user
        for user in admin_client.get("/api/v1/auth/users").json()
        if user["email"] == "label-beta@example.com"
    )
    assert app_user["can_use_label_recognition"] is True
    assert app_user["can_manage_wine_photos"] is True
    assert app_user["can_use_restaurant_mode"] is False
    disabled = admin_client.patch(
        f"/api/v1/auth/users/{app_user['id']}",
        json={
            "can_use_label_recognition": False,
            "can_manage_wine_photos": False,
            "can_use_restaurant_mode": True,
        },
    )
    assert disabled.status_code == 200
    assert disabled.json()["can_use_label_recognition"] is False
    assert disabled.json()["can_manage_wine_photos"] is False
    assert disabled.json()["can_use_restaurant_mode"] is True

    refreshed_login = user_client.post(
        "/api/v1/auth/login",
        json={"email": "label-beta@example.com", "password": "strong-password-2"},
    )
    assert refreshed_login.status_code == 200
    assert refreshed_login.json()["can_use_label_recognition"] is False
    assert refreshed_login.json()["can_manage_wine_photos"] is False
    assert refreshed_login.json()["restaurant_mode_available"] is False
    blocked = user_client.post(
        "/api/v1/wines/catalog/recognize-bottle",
        files={"image": ("label.jpg", b"fake-image", "image/jpeg")},
    )
    assert blocked.status_code == 403


def stripe_signature(payload: bytes, secret: str) -> str:
    timestamp = int(time.time())
    digest = hmac.new(
        secret.encode("utf-8"),
        f"{timestamp}.{payload.decode('utf-8')}".encode(),
        hashlib.sha256,
    ).hexdigest()
    return f"t={timestamp},v1={digest}"


def test_stripe_checkout_webhook_creates_redeem_code_once(monkeypatch):
    from app.api.routes import billing as billing_routes

    webhook_secret = "whsec_test"
    deliveries: list[dict[str, object]] = []

    def fake_send_email(*, recipients: list[str], subject: str, body: str) -> bool:
        deliveries.append({"recipients": recipients, "subject": subject, "body": body})
        return True

    monkeypatch.setattr(billing_routes, "send_email", fake_send_email)
    monkeypatch.setattr(settings, "smtp_host", "smtp.example.com")
    monkeypatch.setattr(settings, "smtp_from_email", "noreply@example.com")
    monkeypatch.setattr(settings, "stripe_webhook_secret", webhook_secret)
    monkeypatch.setattr(settings, "stripe_monthly_entitlement_days", 31)
    client = TestClient(app)
    registered = register(client, email="stripe@example.com", password="strong-password-3")
    assert registered.status_code == 201
    user_id = registered.json()["user_id"]

    event = {
        "id": "evt_test",
        "type": "checkout.session.completed",
        "data": {
            "object": {
                "id": "cs_test_paid",
                "client_reference_id": user_id,
                "customer": "cus_test",
                "subscription": "sub_test",
                "payment_status": "paid",
                "amount_total": 4900,
                "currency": "chf",
                "metadata": {"user_id": user_id, "duration_days": "31", "plan": "monthly"},
            },
        },
    }
    payload = json.dumps(event, separators=(",", ":")).encode("utf-8")
    headers = {
        "Stripe-Signature": stripe_signature(payload, webhook_secret),
        "Content-Type": "application/json",
    }

    first = client.post("/api/v1/billing/stripe/webhook", content=payload, headers=headers)
    assert first.status_code == 204
    second = client.post("/api/v1/billing/stripe/webhook", content=payload, headers=headers)
    assert second.status_code == 204

    status_response = client.get("/api/v1/billing/status")
    assert status_response.status_code == 200
    status_payload = status_response.json()
    assert status_payload["has_active_entitlement"] is False
    assert len(status_payload["entitlements"]) == 0
    assert len(status_payload["available_redeem_codes"]) == 1
    stripe_user = next(
        user
        for user in client.get("/api/v1/auth/users").json()
        if user["email"] == "stripe@example.com"
    )
    assert stripe_user["has_active_subscription"] is True
    assert stripe_user["subscription_plan"] == "monthly"
    paid_code = status_payload["available_redeem_codes"][0]["code"]
    assert paid_code.startswith("WCM-")
    assert any(
        message["recipients"] == ["stripe@example.com"] and paid_code in str(message["body"])
        for message in deliveries
    )
    notifications = client.get("/api/v1/notifications")
    assert notifications.status_code == 200
    notification_items = notifications.json()
    assert len(notification_items) == 2
    assert notification_items[0]["kind"] == "redeem_code"
    assert notification_items[1]["kind"] == "ai_credits"
    for notification in notification_items:
        read_notification = client.post(f"/api/v1/notifications/{notification['id']}/read")
        assert read_notification.status_code == 204
    assert client.get("/api/v1/notifications").json() == []

    redeemed = client.post("/api/v1/billing/redeem", json={"code": paid_code})
    assert redeemed.status_code == 200
    assert redeemed.json()["has_active_entitlement"] is True
    assert redeemed.json()["active_source"] == "redeem"
    assert redeemed.json()["available_redeem_codes"] == []

    invoice_event = {
        "id": "evt_invoice_paid",
        "type": "invoice.paid",
        "data": {
            "object": {
                "id": "in_test_paid",
                "subscription": "sub_test",
                "status": "paid",
                "paid": True,
                "billing_reason": "subscription_cycle",
                "amount_paid": 4900,
                "currency": "chf",
            },
        },
    }
    invoice_payload = json.dumps(invoice_event, separators=(",", ":")).encode("utf-8")
    invoice_headers = {
        "Stripe-Signature": stripe_signature(invoice_payload, webhook_secret),
        "Content-Type": "application/json",
    }
    renewed = client.post(
        "/api/v1/billing/stripe/webhook", content=invoice_payload, headers=invoice_headers
    )
    assert renewed.status_code == 204
    duplicate_renewal = client.post(
        "/api/v1/billing/stripe/webhook", content=invoice_payload, headers=invoice_headers
    )
    assert duplicate_renewal.status_code == 204
    renewal_status = client.get("/api/v1/billing/status").json()
    assert len(renewal_status["entitlements"]) == 1
    assert len(renewal_status["available_redeem_codes"]) == 1
    renewal_code = renewal_status["available_redeem_codes"][0]["code"]
    assert any(
        message["recipients"] == ["stripe@example.com"] and renewal_code in str(message["body"])
        for message in deliveries
    )

    class FakePortalResponse:
        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return None

        def read(self) -> bytes:
            return b'{"id":"bps_test","url":"https://billing.stripe.test/session"}'

    portal_payload: dict[str, str] = {}

    def fake_portal_urlopen(request, timeout):
        portal_payload["data"] = request.data.decode("utf-8")
        portal_payload["timeout"] = str(timeout)
        return FakePortalResponse()

    monkeypatch.setattr(settings, "stripe_secret_key", "sk_test")
    monkeypatch.setattr("app.api.routes.billing.urlopen", fake_portal_urlopen)
    portal = client.post("/api/v1/billing/portal")
    assert portal.status_code == 200
    assert portal.json()["portal_url"] == "https://billing.stripe.test/session"
    parsed_portal = parse_qs(portal_payload["data"])
    assert parsed_portal["customer"] == ["cus_test"]


def test_coownership_agreement_supports_registered_and_external_participants(monkeypatch):
    deliveries = []

    def fake_send_email(*, recipients, subject, body):
        deliveries.append({"recipients": recipients, "subject": subject, "body": body})
        return True

    monkeypatch.setattr("app.api.routes.coownership.send_email", fake_send_email)
    owner_client = TestClient(app)
    guest_user_client = TestClient(app)
    assert register(owner_client).status_code == 201
    assert (
        register(
            guest_user_client, email="partner@example.com", password="strong-password-2"
        ).status_code
        == 201
    )
    created_wine = owner_client.post(
        "/api/v1/wines",
        json={
            "name": "Shared Barolo",
            "vintage": "2019",
            "quantity": 12,
            "price": 1200,
            "currency": "CHF",
        },
    )
    assert created_wine.status_code == 201

    created = owner_client.post(
        f"/api/v1/co-ownership-agreements/wines/{created_wine.json()['id']}",
        json={
            "ownership_mode": "undivided",
            "custody_location": "Main cellar, rack B",
            "terms": "A bottle may be opened only with unanimous consent.",
            "email_registered_users": False,
            "participants": [
                {
                    "name": "Cellar Owner",
                    "email": "owner@example.com",
                    "share_pct": "33.333334",
                    "contribution": 400,
                },
                {
                    "name": "Registered Partner",
                    "email": "partner@example.com",
                    "share_pct": "33.333333",
                    "contribution": 400,
                },
                {
                    "name": "External Partner",
                    "email": "external@example.com",
                    "share_pct": "33.333333",
                    "contribution": 400,
                },
            ],
        },
    )
    assert created.status_code == 201
    agreement = created.json()
    assert agreement["status"] == "pending"
    assert agreement["wine_snapshot"]["quantity"] == 12
    assert len(agreement["document_hash"]) == 64
    assert len(deliveries) == 1
    assert deliveries[0]["recipients"] == ["external@example.com"]
    registered = next(
        item for item in agreement["participants"] if item["email"] == "partner@example.com"
    )
    external = next(
        item for item in agreement["participants"] if item["email"] == "external@example.com"
    )
    assert registered["user_id"] is not None
    assert registered["delivery_channel"] == "notification"
    assert external["user_id"] is None
    assert external["invite_url"]
    assert agreement["can_manage_payments"] is True

    owner_agreements = owner_client.get("/api/v1/co-ownership-agreements/mine")
    assert owner_agreements.status_code == 200
    assert [item["id"] for item in owner_agreements.json()] == [agreement["id"]]
    assert owner_agreements.json()[0]["can_manage_payments"] is True

    first_payment = owner_client.post(
        f"/api/v1/co-ownership-agreements/{agreement['id']}/participants/{registered['id']}/payments",
        json={"amount": 150, "paid_on": "2026-07-15", "note": "Bank transfer"},
    )
    assert first_payment.status_code == 201
    second_payment = owner_client.post(
        f"/api/v1/co-ownership-agreements/{agreement['id']}/participants/{registered['id']}/payments",
        json={"amount": 250, "paid_on": "2026-07-16", "note": "Final balance"},
    )
    assert second_payment.status_code == 201
    unauthorized_payment = guest_user_client.post(
        f"/api/v1/co-ownership-agreements/{agreement['id']}/participants/{registered['id']}/payments",
        json={"amount": 1, "paid_on": "2026-07-16", "note": "Unauthorized"},
    )
    assert unauthorized_payment.status_code in {401, 404}

    payment_summary = owner_client.get(
        f"/api/v1/co-ownership-agreements/wines/{created_wine.json()['id']}"
    ).json()[0]
    registered_summary = next(
        item for item in payment_summary["participants"] if item["email"] == "partner@example.com"
    )
    assert Decimal(registered_summary["paid_total"]) == Decimal("400")
    assert Decimal(registered_summary["outstanding"]) == Decimal("0")

    voided = owner_client.delete(
        f"/api/v1/co-ownership-agreements/{agreement['id']}/payments/{second_payment.json()['id']}"
    )
    assert voided.status_code == 200
    assert voided.json()["voided_at"] is not None
    after_void = owner_client.get(
        f"/api/v1/co-ownership-agreements/wines/{created_wine.json()['id']}"
    ).json()[0]
    registered_after_void = next(
        item for item in after_void["participants"] if item["email"] == "partner@example.com"
    )
    assert Decimal(registered_after_void["paid_total"]) == Decimal("150")
    assert Decimal(registered_after_void["outstanding"]) == Decimal("250")
    assert len(registered_after_void["payments"]) == 2

    with TestingSessionLocal() as db:
        partner = db.query(User).filter(User.email == "partner@example.com").one()
        assert (
            db.query(UserNotification)
            .filter(
                UserNotification.user_id == partner.id,
                UserNotification.kind == "coownership_agreement",
            )
            .count()
            == 1
        )

    tokens = {
        item["email"]: parse_qs(urlparse(item["invite_url"]).query)["coownership_token"][0]
        for item in agreement["participants"]
    }
    authenticated_response = owner_client.post(
        f"/api/v1/co-ownership-agreements/{agreement['id']}/respond",
        json={"decision": "accepted", "full_name": "Cellar Owner"},
    )
    assert authenticated_response.status_code == 200
    assert authenticated_response.json()["status"] == "pending"
    authenticated_participant = next(
        item
        for item in authenticated_response.json()["participants"]
        if item["email"] == "owner@example.com"
    )
    assert authenticated_participant["acceptance_method"] == "authenticated_session"
    viewed = TestClient(app).get(
        f"/api/v1/co-ownership-agreements/public/{tokens['external@example.com']}"
    )
    assert viewed.status_code == 200
    assert viewed.json()["can_manage_payments"] is False
    first_accept = TestClient(app).post(
        f"/api/v1/co-ownership-agreements/public/{tokens['external@example.com']}/respond",
        json={"decision": "accepted", "full_name": "External Partner"},
    )
    assert first_accept.status_code == 200
    assert first_accept.json()["status"] == "pending"
    response_notifications = owner_client.get("/api/v1/notifications").json()
    response_notification = next(
        item for item in response_notifications if item["kind"] == "coownership_response"
    )
    assert response_notification["action_url"] == (
        f"/cellar?wine_id={created_wine.json()['id']}&section=coownership"
    )
    assert "Shared Barolo 2019" in response_notification["message"]
    for email in ("partner@example.com",):
        response = TestClient(app).post(
            f"/api/v1/co-ownership-agreements/public/{tokens[email]}/respond",
            json={"decision": "accepted", "full_name": email},
        )
        assert response.status_code == 200
    assert response.json()["status"] == "accepted"
    assert response.json()["finalized_at"] is not None
    replay = TestClient(app).post(
        f"/api/v1/co-ownership-agreements/public/{tokens['external@example.com']}/respond",
        json={"decision": "accepted", "full_name": "External Partner"},
    )
    assert replay.status_code == 409


def test_stripe_ai_pack_checkout_webhook_adds_balance_without_redeem_code(monkeypatch):
    from app.api.routes import billing as billing_routes

    webhook_secret = "whsec_ai_pack"
    deliveries: list[dict[str, object]] = []

    def fake_send_email(*, recipients: list[str], subject: str, body: str) -> bool:
        deliveries.append({"recipients": recipients, "subject": subject, "body": body})
        return True

    monkeypatch.setattr(billing_routes, "send_email", fake_send_email)
    monkeypatch.setattr(settings, "stripe_webhook_secret", webhook_secret)
    monkeypatch.setattr(settings, "stripe_ai_credit_amount_usd", "5.00")
    monkeypatch.setattr(settings, "signup_ai_credit_usd", "0")

    client = TestClient(app)
    registered = register(client, email="aipack@example.com", password="strong-password-5")
    assert registered.status_code == 201
    user_id = registered.json()["user_id"]

    event = {
        "id": "evt_ai_pack_paid",
        "type": "checkout.session.completed",
        "data": {
            "object": {
                "id": "cs_ai_pack_paid",
                "client_reference_id": user_id,
                "customer": "cus_ai_pack",
                "payment_status": "paid",
                "amount_total": 500,
                "currency": "chf",
                "metadata": {
                    "user_id": user_id,
                    "duration_days": "0",
                    "plan": "ai_credits",
                    "ai_credit_amount_usd": "5.00",
                },
            },
        },
    }
    payload = json.dumps(event, separators=(",", ":")).encode("utf-8")
    headers = {
        "Stripe-Signature": stripe_signature(payload, webhook_secret),
        "Content-Type": "application/json",
    }

    first = client.post("/api/v1/billing/stripe/webhook", content=payload, headers=headers)
    assert first.status_code == 204
    second = client.post("/api/v1/billing/stripe/webhook", content=payload, headers=headers)
    assert second.status_code == 204

    status_payload = client.get("/api/v1/billing/status").json()
    assert status_payload["has_active_entitlement"] is False
    assert status_payload["available_redeem_codes"] == []
    assert Decimal(status_payload["ai_credit_balance_usd"]) == Decimal("5.000000")

    notifications = client.get("/api/v1/notifications")
    assert notifications.status_code == 200
    assert notifications.json()[0]["kind"] == "ai_credits"

    assert deliveries == []

    with TestingSessionLocal() as db:
        redeem_codes = db.query(RedeemCode).all()
        credit_entries = db.query(UserAiCreditTransaction).all()
        assert redeem_codes == []
        assert len(credit_entries) == 1
        assert credit_entries[0].source == "purchase"
        assert credit_entries[0].amount_usd == Decimal("5.000000")


def gift_webhook(client: TestClient, secret: str, session_id: str, metadata: dict, email: str | None = None):
    event = {
        "id": f"evt_{session_id}",
        "type": "checkout.session.completed",
        "data": {
            "object": {
                "id": session_id,
                "payment_status": "paid",
                "amount_total": 1800,
                "currency": "chf",
                "customer_details": {"email": email},
                "success_url": "https://vinaris.test/?gift_checkout={CHECKOUT_SESSION_ID}",
                "metadata": metadata,
            },
        },
    }
    payload = json.dumps(event, separators=(",", ":")).encode("utf-8")
    headers = {"Stripe-Signature": stripe_signature(payload, secret), "Content-Type": "application/json"}
    for _ in range(2):  # Stripe may deliver twice; the voucher is made once.
        assert client.post("/api/v1/billing/stripe/webhook", content=payload, headers=headers).status_code == 204


def test_anyone_can_buy_a_gift_that_grants_months_and_ai_credit(monkeypatch):
    from app.api.routes import billing as billing_routes

    captured: dict[str, str] = {}
    deliveries: list[dict[str, object]] = []

    class FakeResponse:
        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return None

        def read(self) -> bytes:
            return b'{"id":"cs_gift_anon","url":"https://checkout.stripe.test/gift"}'

    def fake_urlopen(request, timeout):
        captured["payload"] = request.data.decode("utf-8")
        return FakeResponse()

    def fake_send_email(*, recipients: list[str], subject: str, body: str) -> bool:
        deliveries.append({"recipients": recipients, "body": body})
        return True

    monkeypatch.setattr(settings, "stripe_secret_key", "sk_test")
    monkeypatch.setattr(settings, "stripe_webhook_secret", "whsec_gift")
    monkeypatch.setattr(settings, "signup_ai_credit_usd", "0")
    monkeypatch.setattr(billing_routes, "urlopen", fake_urlopen)
    monkeypatch.setattr(billing_routes, "send_email", fake_send_email)

    giver = TestClient(app)  # never signs up
    started = giver.post("/api/v1/billing/gift-checkout", json={"gift_months": 3})
    assert started.status_code == 200, started.text
    assert started.json()["checkout_url"] == "https://checkout.stripe.test/gift"
    sent = parse_qs(captured["payload"])
    assert sent["mode"] == ["payment"]
    assert sent["line_items[0][price_data][unit_amount]"] == ["1800"]
    assert sent["success_url"] == ["http://testserver/?gift_checkout={CHECKOUT_SESSION_ID}"]
    assert "customer_email" not in sent and "metadata[user_id]" not in sent
    assert giver.post("/api/v1/billing/gift-checkout", json={"gift_months": 1}).status_code == 422
    # A year costs what the annual subscription does, not twelve months.
    assert [billing_routes.gift_price_cents(months) for months in (2, 6, 12, 14, 24)] == [1200, 3600, 6000, 7200, 12000]

    assert giver.get("/api/v1/billing/gift-checkout/cs_gift_anon").json() == {"ready": False, "gift": None}
    assert giver.get("/api/v1/billing/gift-checkout/cs_unknown").status_code == 404
    gift_webhook(giver, "whsec_gift", "cs_gift_anon", {"duration_days": "91", "plan": "gift", "gift_months": "3"}, email="giver@example.com")

    voucher = giver.get("/api/v1/billing/gift-checkout/cs_gift_anon").json()
    assert voucher["ready"] is True
    gift = voucher["gift"]
    assert gift["kind"] == "gift" and gift["duration_days"] == 91 and gift["email"] is None
    voucher_svg = giver.get("/api/v1/billing/gift-checkout/cs_gift_anon/voucher.svg")
    assert voucher_svg.status_code == 200 and voucher_svg.headers["content-type"].startswith("image/svg+xml")
    assert "data:image/jpeg;base64," in voucher_svg.text and f">{gift['code']}</text>" in voucher_svg.text
    assert len(deliveries) == 1 and deliveries[0]["recipients"] == ["giver@example.com"]
    assert gift["code"] in str(deliveries[0]["body"])
    assert "https://vinaris.test/?gift_checkout=cs_gift_anon" in str(deliveries[0]["body"])

    recipient = TestClient(app)
    assert register(recipient, email="lucky@example.com", password="strong-password-7").status_code == 201
    redeemed = recipient.post("/api/v1/billing/redeem", json={"code": gift["code"]})
    assert redeemed.status_code == 200
    body = redeemed.json()
    assert body["has_active_entitlement"] is True
    assert body["active_source"] == "gift"
    assert Decimal(body["ai_credit_balance_usd"]) == Decimal("2.000000")
    assert recipient.post("/api/v1/billing/redeem", json={"code": gift["code"]}).status_code == 400
    assert giver.get("/api/v1/billing/gift-checkout/cs_gift_anon").json()["gift"]["is_active"] is False
    stats = recipient.get("/api/v1/billing/gift-stats").json()  # the recipient is the first user, hence app admin
    assert (stats["issued"], stats["redeemed"], stats["open"], stats["months_redeemed"]) == (1, 1, 0, 3)
    assert stats["recent"][0]["redeemed_at"] is not None and stats["recent"][0]["buyer_email"] is None


def test_signed_in_giver_finds_gift_in_profile_and_keeps_own_billing(monkeypatch):
    monkeypatch.setattr(settings, "stripe_webhook_secret", "whsec_gift")
    monkeypatch.setattr(settings, "signup_ai_credit_usd", "0")
    buyer = TestClient(app)
    registered = register(buyer, email="giver@example.com", password="strong-password-6")
    buyer_id = registered.json()["user_id"]
    gift_webhook(buyer, "whsec_gift", "cs_gift_member", {"user_id": buyer_id, "duration_days": "61", "plan": "gift", "gift_months": "2"})

    gifts = buyer.get("/api/v1/billing/gifts").json()["gifts"]
    assert len(gifts) == 1 and gifts[0]["duration_days"] == 61
    assert buyer.get("/api/v1/billing/status").json()["has_active_entitlement"] is False
    assert buyer.get(f"/api/v1/billing/gifts/{gifts[0]['id']}/voucher.svg").status_code == 200
    stranger = TestClient(app)
    assert stranger.get(f"/api/v1/billing/gifts/{gifts[0]['id']}/voucher.svg").status_code == 401

    # The first user is the app admin: they see how many gifts were issued and used.
    gift_webhook(buyer, "whsec_gift", "cs_gift_anon_2", {"duration_days": "365", "plan": "gift", "gift_months": "12"})
    stats = buyer.get("/api/v1/billing/gift-stats").json()
    assert (stats["issued"], stats["redeemed"], stats["open"]) == (2, 0, 2)
    assert stats["months_issued"] == 14
    assert stats["revenue"] == [{"currency": "CHF", "amount_total": 3600}]
    assert {entry["buyer_email"] for entry in stats["recent"]} == {"giver@example.com", None}
    assert stranger.get("/api/v1/billing/gift-stats").status_code == 401

    # Admins can issue a free voucher (promotions, testing the flow without paying).
    free = buyer.post("/api/v1/billing/gifts/complimentary", json={"gift_months": 3})
    assert free.status_code == 201, free.text
    assert free.json()["kind"] == "gift" and free.json()["duration_days"] == 91 and free.json()["code"]
    assert buyer.get(f"/api/v1/billing/gifts/{free.json()['id']}/voucher.svg").status_code == 200
    stats = buyer.get("/api/v1/billing/gift-stats").json()
    assert stats["issued"] == 3 and stats["revenue"] == [{"currency": "CHF", "amount_total": 3600}]
    assert stats["recent"][0]["complimentary"] is True and stats["recent"][0]["amount_total"] is None
    assert stranger.post("/api/v1/billing/gifts/complimentary", json={"gift_months": 3}).status_code == 401


def test_stripe_checkout_uses_selected_annual_price(monkeypatch):
    captured: dict[str, str] = {}

    class FakeResponse:
        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return None

        def read(self) -> bytes:
            return b'{"id":"cs_annual","url":"https://checkout.stripe.test"}'

    def fake_urlopen(request, timeout):
        captured["payload"] = request.data.decode("utf-8")
        captured["timeout"] = str(timeout)
        return FakeResponse()

    monkeypatch.setattr(settings, "stripe_secret_key", "sk_test")
    monkeypatch.setattr(settings, "stripe_annual_price_id", "price_annual")
    monkeypatch.setattr(settings, "stripe_monthly_price_id", "price_monthly")
    monkeypatch.setattr("app.api.routes.billing.urlopen", fake_urlopen)

    client = TestClient(app)
    assert (
        register(client, email="checkout@example.com", password="strong-password-4").status_code
        == 201
    )
    response = client.post("/api/v1/billing/checkout", json={"plan": "annual"})

    assert response.status_code == 200
    assert response.json()["plan"] == "annual"
    parsed = parse_qs(captured["payload"])
    assert parsed["mode"] == ["subscription"]
    assert parsed["line_items[0][price]"] == ["price_annual"]
    assert parsed["metadata[plan]"] == ["annual"]


def test_wine_crud_requires_auth_and_is_scoped_to_active_household():
    client = TestClient(app)

    unauthenticated = client.get("/api/v1/wines")
    assert unauthenticated.status_code == 401

    registered = register(client)
    assert registered.status_code == 201

    created = client.post(
        "/api/v1/wines",
        json={
            "name": "Testamatta",
            "producer": "Bibi Graetz",
            "vintage": "2018",
            "quantity": 6,
            "price": 45.4,
            "currency": "CHF",
            "status": "Delivered",
            "rating": 4,
            "owner_share_pct": 50,
            "owners": [{"name": "Omar", "share_pct": 50}, {"name": "Luca", "share_pct": 50}],
        },
    )
    assert created.status_code == 201
    wine_id = created.json()["id"]

    with TestingSessionLocal() as db:
        other_household = Household(name="Other Cellar")
        db.add(other_household)
        db.flush()
        db.add(
            Wine(
                household_id=other_household.id,
                name="Hidden Wine",
                producer="Other",
                vintage="2020",
                quantity=1,
                price=10,
            ),
        )
        db.commit()

    listed = client.get("/api/v1/wines")
    assert listed.status_code == 200
    assert [wine["name"] for wine in listed.json()] == ["Testamatta"]
    assert listed.json()[0]["rating"] == 4
    assert listed.json()[0]["created_at"] == created.json()["created_at"]

    invalid_rating = client.patch(f"/api/v1/wines/{wine_id}", json={"rating": 7})
    assert invalid_rating.status_code == 422

    updated = client.patch(
        f"/api/v1/wines/{wine_id}", json={"quantity": 5, "status": "Shipped", "rating": 6}
    )
    assert updated.status_code == 200
    assert updated.json()["quantity"] == 5
    assert updated.json()["status"] == "Shipped"
    assert updated.json()["rating"] == 6
    assert updated.json()["owner_share_pct"] == "50.00"
    assert updated.json()["owners"][0]["name"] == "Omar"

    missing = client.get(f"/api/v1/wines/{uuid.uuid4()}")
    assert missing.status_code == 404

    deleted = client.delete(f"/api/v1/wines/{wine_id}")
    assert deleted.status_code == 204
    assert client.get("/api/v1/wines").json() == []


def test_consuming_a_bottle_updates_quantity_and_preserves_tasting_history():
    client = TestClient(app)
    assert register(client).status_code == 201

    created = client.post(
        "/api/v1/wines",
        json={
            "name": "Castello Luigi",
            "producer": "Castello Luigi",
            "vintage": "2018",
            "quantity": 2,
            "price": 120,
            "currency": "CHF",
            "status": "Delivered",
        },
    )
    assert created.status_code == 201
    wine_id = created.json()["id"]

    consumed_once = client.post(
        f"/api/v1/wines/{wine_id}/consume",
        json={
            "consumed_at": "2026-06-02",
            "note": "Opened for dinner",
            "tasting_rating": 5,
            "tasting_enjoyment": "positive",
            "tasting_occasion": "Dinner",
            "tasting_pairing": "Risotto",
            "tasting_companions": "Friends",
        },
    )
    assert consumed_once.status_code == 200
    assert consumed_once.json()["quantity"] == 1
    assert consumed_once.json()["status"] == "Delivered"
    assert consumed_once.json()["rating"] == 0
    assert len(consumed_once.json()["tasting_history"]) == 1
    assert consumed_once.json()["tasting_history"][0]["note"] == "Opened for dinner"
    assert consumed_once.json()["tasting_history"][0]["rating"] == 5
    assert consumed_once.json()["tasting_history"][0]["enjoyment"] == "positive"

    consumed_twice = client.post(f"/api/v1/wines/{wine_id}/consume", json={"note": "Last bottle"})
    assert consumed_twice.status_code == 200
    assert consumed_twice.json()["quantity"] == 0
    assert consumed_twice.json()["status"] == "Consumed"
    assert len(consumed_twice.json()["tasting_history"]) == 2

    no_more = client.post(f"/api/v1/wines/{wine_id}/consume", json={})
    assert no_more.status_code == 400


def test_private_cellar_tracks_purchase_lots_and_consumes_fifo():
    client = TestClient(app)
    assert register(client).status_code == 201
    created = client.post(
        "/api/v1/wines",
        json={
            "name": "Vino A",
            "vintage": "2020",
            "quantity": 6,
            "price": 50,
            "currency": "CHF",
            "order_date": "2026-08-13",
            "status": "Delivered",
        },
    )
    assert created.status_code == 201
    wine_id = created.json()["id"]

    added = client.post(
        "/api/v1/inventory/movements",
        json={
            "wine_id": wine_id,
            "movement_type": "purchase",
            "quantity": 6,
            "unit_cost": 40,
            "occurred_on": "2026-08-14",
            "supplier": "Enoteca",
        },
    )
    assert added.status_code == 201
    assert client.get(f"/api/v1/wines/{wine_id}").json()["quantity"] == 12

    consumed = client.post(f"/api/v1/wines/{wine_id}/consume", json={})
    assert consumed.status_code == 200
    assert consumed.json()["quantity"] == 11
    lots = client.get(f"/api/v1/inventory/lots?wine_id={wine_id}").json()
    assert [(item["quantity_remaining"], item["unit_cost"]) for item in lots] == [
        (5, "50.00"),
        (6, "40.00"),
    ]


def test_private_quantity_edits_follow_the_purchase_lots():
    client = TestClient(app)
    assert register(client).status_code == 201
    wine_id = client.post(
        "/api/v1/wines",
        json={"name": "Vino B", "vintage": "2019", "quantity": 3, "price": 30,
              "order_date": "2026-05-12", "merchant": "Caveau 99", "status": "Delivered"},
    ).json()["id"]

    def remaining():
        lots = client.get(f"/api/v1/inventory/lots?wine_id={wine_id}").json()
        return [item["quantity_remaining"] for item in lots]

    assert client.patch(f"/api/v1/wines/{wine_id}", json={"quantity": 2}).status_code == 200
    assert remaining() == [2]
    assert client.patch(f"/api/v1/wines/{wine_id}", json={"quantity": 4}).status_code == 200
    assert remaining() == [2, 2]
    # Deleting a lot the wine relied on lowers its quantity to what the other lots hold.
    latest = client.get(f"/api/v1/inventory/lots?wine_id={wine_id}").json()[-1]["id"]
    deleted = client.delete(f"/api/v1/inventory/lots/{latest}")
    assert deleted.json() == {"wine_quantity": 2, "quantity_removed": 2}
    assert client.get(f"/api/v1/wines/{wine_id}").json()["quantity"] == 2


def test_a_mistaken_purchase_lot_can_be_corrected_or_deleted():
    from types import SimpleNamespace

    from app.services.cellar_assistant import CellarAssistantTools

    client = TestClient(app)
    assert register(client).status_code == 201
    wine_id = client.post(
        "/api/v1/wines",
        json={"name": "Dom Perignon", "vintage": "2017", "quantity": 2, "price": 160,
              "region": "Champagne", "order_date": "2026-05-12", "merchant": "Caveau 99",
              "status": "Delivered"},
    ).json()["id"]
    extra = client.post(
        "/api/v1/inventory/movements",
        json={"wine_id": wine_id, "movement_type": "purchase", "quantity": 1, "unit_cost": 160,
              "occurred_on": "2026-09-10"},
    )
    assert extra.status_code == 201
    extra_lot = extra.json()[0]["lot_id"]
    # The record was later set back to two bottles without touching the lots (older behavior).
    with TestingSessionLocal() as db:
        wine = db.get(Wine, uuid.UUID(wine_id))
        wine.quantity = 2
        db.commit()

    corrected = client.patch(
        f"/api/v1/inventory/lots/{extra_lot}", json={"acquired_on": "2026-09-12", "supplier": "Arvi"}
    )
    assert corrected.status_code == 200
    assert (corrected.json()["acquired_on"], corrected.json()["supplier"]) == ("2026-09-12", "Arvi")
    movements = client.get(f"/api/v1/inventory/movements?wine_id={wine_id}").json()
    assert {(item["occurred_on"], item["supplier"]) for item in movements if item["lot_id"] == extra_lot} == {
        ("2026-09-12", "Arvi")
    }

    # The other lot still covers the two bottles, so the wine keeps its quantity.
    deleted = client.delete(f"/api/v1/inventory/lots/{extra_lot}")
    assert deleted.json() == {"wine_quantity": 2, "quantity_removed": 0}
    lots = client.get(f"/api/v1/inventory/lots?wine_id={wine_id}").json()
    assert [(item["quantity_remaining"], item["supplier"]) for item in lots] == [(2, "Caveau 99")]
    assert client.get(f"/api/v1/wines/{wine_id}").json()["quantity"] == 2

    # A lot bottles were taken from cannot be deleted.
    assert client.post(f"/api/v1/wines/{wine_id}/consume", json={}).status_code == 200
    assert client.delete(f"/api/v1/inventory/lots/{lots[0]['id']}").status_code == 409
    assert client.delete(f"/api/v1/inventory/lots/{uuid.uuid4()}").status_code == 404

    # A correction lot is not a purchase in the assistant's spend.
    assert client.patch(f"/api/v1/wines/{wine_id}", json={"quantity": 3}).status_code == 200
    with TestingSessionLocal() as db:
        wine = db.get(Wine, uuid.UUID(wine_id))
        household = db.get(Household, wine.household_id)
        user = db.query(User).filter(User.email == "owner@example.com").one()
        tools = CellarAssistantTools(
            db, SimpleNamespace(household=household, user=user), can_see=lambda _wine: True,
            today=date(2026, 10, 21),
        )
        spent = tools.invoke("purchases", json.dumps({
            "date_from": "2026-01-01", "date_to": "2026-12-31", "text": "Champagne", "group_by": "none",
        }))
    assert spent["totals"] == [{"group": "total", "bottles": 2, "cost": 320.0}]


def test_tasting_history_normalization_tolerates_legacy_empty_scores():
    entries = normalize_tasting_history(
        [
            {
                "id": str(uuid.uuid4()),
                "consumed_at": "2026-08-13",
                "created_at": "2026-08-13T19:30:00+00:00",
                "note": "Legacy tasting",
                "rating": "not set",
                "score_value": "",
                "score_scale": "not set",
            }
        ]
    )

    assert len(entries) == 1
    assert entries[0]["rating"] == 0
    assert entries[0]["score_value"] is None
    assert entries[0]["score_scale"] is None


def test_cellar_ai_confirmation_handles_legacy_malformed_tasting_scores(monkeypatch):
    from app.api.routes import ai as ai_routes

    client = TestClient(app)
    assert register(client).status_code == 201
    wine = client.post(
        "/api/v1/wines",
        json={
            "name": "Blanc De Blancs",
            "producer": "Vini Rovio",
            "vintage": "2022",
            "quantity": 2,
            "status": "Delivered",
        },
    )
    assert wine.status_code == 201
    wine_id = uuid.UUID(wine.json()["id"])
    with TestingSessionLocal() as db:
        stored_wine = db.get(Wine, wine_id)
        assert stored_wine is not None
        stored_wine.tasting_history = [
            {
                "id": str(uuid.uuid4()),
                "consumed_at": "2026-08-10",
                "created_at": "2026-08-10T20:00:00+00:00",
                "rating": "not set",
                "score_value": "",
                "score_scale": "unknown",
            }
        ]
        db.commit()

    monkeypatch.setattr(
        ai_routes,
        "create_ai_response",
        lambda *args, **kwargs: (
            OpenAIResponse(
                text=json.dumps(
                    {
                        "intent": "consume_wine",
                        "explicit_action": False,
                        "wine_name": "Blanc De Blancs",
                        "producer": "Vini Rovio",
                        "vintage": "2022",
                        "format": "",
                        "quantity": 1,
                        "consumed_at": datetime.now(UTC).date().isoformat(),
                        "note": "Molto buono",
                        "score_present": True,
                        "score_value": 8,
                        "score_scale": 10,
                        "enjoyment": "positive",
                        "occasion": "",
                        "pairing": "",
                        "companions": "",
                    }
                ),
                model="gpt-5.6-luna",
                reasoning_effort="none",
                usage=TokenUsage(input_tokens=300, output_tokens=80, total_tokens=380),
            ),
            "user_key",
        ),
    )

    command = client.post(
        "/api/v1/ai/cellar-commands",
        json={
            "request_id": str(uuid.uuid4()),
            "text": "Sto bevendo una bottiglia di Blanc De Blancs 2022, la valuto 8 su 10.",
            "locale": "it",
            "timezone": "Europe/Zurich",
        },
    )
    assert command.status_code == 200
    assert command.json()["status"] == "needs_confirmation"

    confirmed = client.post(
        f"/api/v1/ai/cellar-commands/{command.json()['command_id']}/execute",
        json={"wine_id": str(wine_id)},
    )
    assert confirmed.status_code == 200
    assert confirmed.json()["status"] == "executed"
    assert client.get(f"/api/v1/wines/{wine_id}").json()["quantity"] == 1


def test_cellar_ai_command_consumes_exact_wine_preserves_score_and_can_undo(monkeypatch):
    from app.api.routes import ai as ai_routes

    monkeypatch.setattr(settings, "openai_cellar_command_model", "gpt-6-luna")
    client = TestClient(app)
    assert register(client).status_code == 201
    wine = client.post(
        "/api/v1/wines",
        json={
            "name": "Ornellaia",
            "producer": "Tenuta dell'Ornellaia",
            "vintage": "2015",
            "quantity": 2,
            "status": "Delivered",
            "rating": 3.5,
        },
    )
    assert wine.status_code == 201
    provider_calls = 0

    def fake_create_ai_response(*args, **kwargs):
        nonlocal provider_calls
        provider_calls += 1
        assert kwargs["model"] == "gpt-6-luna"
        assert kwargs["reasoning_effort"] == "none"
        assert kwargs["task_type"] == "cellar_command"
        return (
            OpenAIResponse(
                text=json.dumps(
                    {
                        "intent": "consume_wine",
                        "explicit_action": True,
                        "wine_name": "Ornellaia",
                        "producer": "",
                        "vintage": "2015",
                        "format": "",
                        "quantity": 1,
                        "consumed_at": "2026-08-12",
                        "note": "Era eccellente",
                        "score_present": True,
                        "score_value": 9,
                        "score_scale": 10,
                        "enjoyment": "positive",
                        "occasion": "Cena",
                        "pairing": "",
                        "companions": "",
                    }
                ),
                model="gpt-5.6-luna",
                reasoning_effort="none",
                usage=TokenUsage(input_tokens=400, output_tokens=100, total_tokens=500),
                charged_cost_usd=Decimal("0.000300"),
            ),
            "credits",
        )

    monkeypatch.setattr(ai_routes, "create_ai_response", fake_create_ai_response)
    request_id = str(uuid.uuid4())
    payload = {
        "request_id": request_id,
        "text": "Ieri a cena ho bevuto una bottiglia di Ornellaia 2015 ed era eccellente, 9 su 10! Aggiorna la cantina.",
        "locale": "it",
        "timezone": "Europe/Zurich",
    }
    proposed = client.post("/api/v1/ai/cellar-commands", json=payload)
    assert proposed.status_code == 200
    # Nothing changes before the user confirms the one matching bottle.
    assert proposed.json()["status"] == "needs_confirmation"
    assert [item["wine_id"] for item in proposed.json()["candidates"]] == [wine.json()["id"]]
    assert client.get(f"/api/v1/wines/{wine.json()['id']}").json()["quantity"] == 2
    command = client.post(
        f"/api/v1/ai/cellar-commands/{request_id}/execute", json={"wine_id": wine.json()["id"]}
    )
    assert command.json()["status"] == "executed"
    assert command.json()["matched_wine"]["wine_id"] == wine.json()["id"]
    assert command.json()["previous_quantity"] == 2
    assert command.json()["new_quantity"] == 1
    assert provider_calls == 1

    updated = client.get(f"/api/v1/wines/{wine.json()['id']}")
    assert updated.status_code == 200
    tasting = updated.json()["tasting_history"][0]
    assert updated.json()["quantity"] == 1
    assert updated.json()["rating"] == 3.5
    assert tasting["note"] == "Era eccellente"
    assert Decimal(str(tasting["score_value"])) == Decimal("5")
    assert tasting["score_scale"] == 6
    assert tasting["occasion"] == "Cena"
    assert tasting["source"] == "ai_command"
    assert "Aggiorna la cantina" in tasting["source_text"]
    assert "9/10 convertito in 5/6" in command.json()["message"]

    repeated = client.post("/api/v1/ai/cellar-commands", json=payload)
    assert repeated.status_code == 200
    assert repeated.json()["status"] == "executed"
    assert provider_calls == 1
    assert client.get(f"/api/v1/wines/{wine.json()['id']}").json()["quantity"] == 1

    changed_rating = client.patch(f"/api/v1/wines/{wine.json()['id']}", json={"rating": 4.5})
    assert changed_rating.status_code == 200
    undone = client.post(f"/api/v1/ai/cellar-commands/{request_id}/undo")
    assert undone.status_code == 200
    assert undone.json()["status"] == "undone"
    restored = client.get(f"/api/v1/wines/{wine.json()['id']}").json()
    assert restored["quantity"] == 2
    assert restored["status"] == "Delivered"
    assert restored["tasting_history"] == []
    assert restored["rating"] == 4.5


def test_cellar_ai_command_returns_the_other_actions_of_the_message(monkeypatch):
    from app.api.routes import ai as ai_routes

    client = TestClient(app)
    assert register(client).status_code == 201
    wine = client.post(
        "/api/v1/wines",
        json={"name": "Barolo", "producer": "Vietti", "vintage": "2019", "quantity": 2, "status": "Delivered"},
    )

    def fake_create_ai_response(*args, **kwargs):
        return (
            OpenAIResponse(
                text=json.dumps({
                    "intent": "consume_wine", "explicit_action": True, "wine_name": "Barolo",
                    "producer": "Vietti", "vintage": "2019", "format": "", "quantity": 1,
                    "consumed_at": "2026-10-21", "note": "", "score_present": False,
                    "score_value": 0, "score_scale": 0, "enjoyment": "", "occasion": "",
                    "pairing": "", "companions": "",
                    "other_actions": [
                        "ho ordinato 6 Sassicaia 2021 da Arvi", " ", "x",
                        "a", "b c d", "e f g", "h i l", "m n o",
                    ],
                }),
                usage=TokenUsage(input_tokens=400, output_tokens=100, total_tokens=500),
                charged_cost_usd=Decimal("0.000300"),
            ),
            "credits",
        )

    monkeypatch.setattr(ai_routes, "create_ai_response", fake_create_ai_response)
    response = client.post(
        "/api/v1/ai/cellar-commands",
        json={
            "request_id": str(uuid.uuid4()),
            "text": "Ho bevuto il Barolo Vietti 2019 e ho ordinato 6 Sassicaia 2021 da Arvi",
            "locale": "it",
            "timezone": "Europe/Zurich",
        },
    )
    assert response.status_code == 200
    body = response.json()
    # The first operation waits for confirmation; the others come back as standalone texts.
    assert body["status"] == "needs_confirmation"
    assert [item["wine_id"] for item in body["candidates"]] == [wine.json()["id"]]
    assert body["follow_up_texts"] == ["ho ordinato 6 Sassicaia 2021 da Arvi", "b c d", "e f g", "h i l"]


def interpret_as(monkeypatch, **fields):
    """Make the command interpreter return these fields (the rest empty)."""
    from app.api.routes import ai as ai_routes

    parsed = {
        "intent": "unsupported", "explicit_action": True, "wine_name": "", "producer": "", "vintage": "",
        "format": "", "quantity": 1, "quantity_present": False, "strategy_purpose": "", "consumed_at": "",
        "purchase_date": "", "purchase_price_present": False, "purchase_price": 0, "currency": "",
        "merchant": "", "note": "", "score_present": False, "score_value": 0, "score_scale": 0,
        "enjoyment": "", "occasion": "", "pairing": "", "companions": "", "wishlist_list_name": "",
        "other_actions": [], "removal_reason": "", "location_name": "",
    }
    parsed.update(fields)

    def fake_create_ai_response(*args, **kwargs):
        return (
            OpenAIResponse(
                text=json.dumps(parsed),
                usage=TokenUsage(input_tokens=400, output_tokens=100, total_tokens=500),
                charged_cost_usd=Decimal("0.000300"),
            ),
            "credits",
        )

    monkeypatch.setattr(ai_routes, "create_ai_response", fake_create_ai_response)


def propose_and_confirm(client, text):
    proposed = client.post(
        "/api/v1/ai/cellar-commands",
        json={"request_id": str(uuid.uuid4()), "text": text, "locale": "it", "timezone": "Europe/Zurich"},
    )
    assert proposed.status_code == 200, proposed.text
    body = proposed.json()
    assert body["status"] == "needs_confirmation", body
    assert len(body["candidates"]) == 1
    executed = client.post(
        f"/api/v1/ai/cellar-commands/{body['command_id']}/execute",
        json={"wine_id": body["candidates"][0]["wine_id"]},
    )
    assert executed.status_code == 200, executed.text
    assert executed.json()["status"] == "executed"
    return body, executed.json()


def remaining_in_lots(client, wine_id):
    lots = client.get(f"/api/v1/inventory/lots?wine_id={wine_id}&include_empty=true").json()
    return sum(item["quantity_remaining"] for item in lots)


def test_cellar_ai_records_several_bottles_drunk_and_undo_restores_the_lots(monkeypatch):
    client = TestClient(app)
    assert register(client).status_code == 201
    wine = client.post(
        "/api/v1/wines",
        json={"name": "Barolo", "producer": "Vietti", "vintage": "2019", "quantity": 4, "status": "Delivered"},
    ).json()
    interpret_as(
        monkeypatch, intent="consume_wine", wine_name="Barolo", producer="Vietti", vintage="2019",
        quantity=2, quantity_present=True, consumed_at="2026-10-21",
    )
    proposed, executed = propose_and_confirm(client, "Abbiamo bevuto 2 bottiglie di Barolo Vietti 2019")
    assert "2 bottiglie" in proposed["message"]
    updated = client.get(f"/api/v1/wines/{wine['id']}").json()
    assert updated["quantity"] == 2
    assert len(updated["tasting_history"]) == 1
    assert remaining_in_lots(client, wine["id"]) == 2

    undone = client.post(f"/api/v1/ai/cellar-commands/{executed['command_id']}/undo")
    assert undone.json()["status"] == "undone"
    restored = client.get(f"/api/v1/wines/{wine['id']}").json()
    assert restored["quantity"] == 4
    assert restored["tasting_history"] == []
    # The bottles are back in their purchase lot too, not only in the record.
    assert remaining_in_lots(client, wine["id"]) == 4


def test_cellar_ai_marks_a_bottle_given_away_and_can_undo(monkeypatch):
    client = TestClient(app)
    assert register(client).status_code == 201
    wine = client.post(
        "/api/v1/wines",
        json={"name": "Sassicaia", "producer": "Tenuta San Guido", "vintage": "2019", "quantity": 3, "status": "Delivered"},
    ).json()
    interpret_as(
        monkeypatch, intent="remove_wine", wine_name="Sassicaia", producer="Tenuta San Guido",
        vintage="2019", removal_reason="gift",
    )
    proposed, executed = propose_and_confirm(client, "Ho regalato una bottiglia di Sassicaia 2019")
    assert "regalata" in proposed["message"]
    assert client.get(f"/api/v1/wines/{wine['id']}").json()["quantity"] == 2
    movements = client.get(f"/api/v1/inventory/movements?wine_id={wine['id']}").json()
    assert [item["movement_type"] for item in movements if item["quantity_delta"] < 0] == ["complimentary"]
    # No tasting is recorded for a bottle given away.
    assert client.get(f"/api/v1/wines/{wine['id']}").json()["tasting_history"] == []

    client.post(f"/api/v1/ai/cellar-commands/{executed['command_id']}/undo")
    assert client.get(f"/api/v1/wines/{wine['id']}").json()["quantity"] == 3
    assert remaining_in_lots(client, wine["id"]) == 3


def test_cellar_ai_moves_bottles_to_a_named_place_and_can_undo(monkeypatch):
    client = TestClient(app)
    assert register(client).status_code == 201
    fridge = client.post("/api/v1/storage/locations", json={"name": "Frigo vini"})
    assert fridge.status_code == 201
    wine = client.post(
        "/api/v1/wines",
        json={"name": "Chablis", "producer": "Raveneau", "vintage": "2020", "quantity": 3, "status": "Delivered"},
    ).json()

    def places():
        allocations = client.get(f"/api/v1/storage/allocations?wine_id={wine['id']}").json()
        return {item["location_name"]: item["quantity"] for item in allocations if item["quantity"]}

    before = places()
    interpret_as(
        monkeypatch, intent="move_wine", wine_name="Chablis", producer="Raveneau", vintage="2020",
        quantity=2, quantity_present=True, location_name="frigo vini",
    )
    proposed, executed = propose_and_confirm(client, "Sposta 2 bottiglie di Chablis nel frigo vini")
    assert "«Frigo vini»" in proposed["message"]
    assert places().get("Frigo vini") == 2

    client.post(f"/api/v1/ai/cellar-commands/{executed['command_id']}/undo")
    assert places() == before

    # An unknown place is reported with the places that exist.
    interpret_as(monkeypatch, intent="move_wine", wine_name="Chablis", location_name="garage")
    unknown = client.post(
        "/api/v1/ai/cellar-commands",
        json={"request_id": str(uuid.uuid4()), "text": "Sposta il Chablis in garage", "locale": "it", "timezone": "Europe/Zurich"},
    ).json()
    assert unknown["status"] == "failed"
    assert "Frigo vini" in unknown["message"]


def test_cellar_ai_rates_a_finished_wine_and_adds_a_note(monkeypatch):
    client = TestClient(app)
    assert register(client).status_code == 201
    wine = client.post(
        "/api/v1/wines",
        json={"name": "Chianti", "producer": "Fontodi", "vintage": "2018", "quantity": 0, "status": "Consumed", "rating": 2, "notes": "Acquistato in cantina."},
    ).json()
    interpret_as(
        monkeypatch, intent="rate_wine", wine_name="Chianti", producer="Fontodi", vintage="2018",
        score_present=True, score_value=5, score_scale=6, note="Splendido con il brasato",
    )
    proposed, executed = propose_and_confirm(client, "Dai 5 stelle al Chianti Fontodi 2018 e aggiungi una nota: splendido con il brasato")
    assert "voto 5/6" in proposed["message"]
    rated = client.get(f"/api/v1/wines/{wine['id']}").json()
    assert rated["rating"] == 5
    assert rated["notes"].startswith("Acquistato in cantina.\n")
    assert rated["notes"].endswith("Splendido con il brasato")

    client.post(f"/api/v1/ai/cellar-commands/{executed['command_id']}/undo")
    restored = client.get(f"/api/v1/wines/{wine['id']}").json()
    assert (restored["rating"], restored["notes"]) == (2, "Acquistato in cantina.")


def test_cellar_ai_command_assigns_intelligence_objective_without_overwriting_and_can_undo(
    monkeypatch,
):
    from app.api.routes import ai as ai_routes

    client = TestClient(app)
    assert register(client).status_code == 201
    wine = client.post(
        "/api/v1/wines",
        json={
            "name": "Arcadia Brut",
            "producer": "Cantina Arcadia",
            "vintage": "2021",
            "quantity": 6,
            "status": "Delivered",
        },
    )
    assert wine.status_code == 201
    wine_id = wine.json()["id"]
    existing = client.put(
        f"/api/v1/intelligence/wines/{wine_id}/allocations",
        json={
            "allocations": [
                {"purpose": "investment", "quantity": 2},
                {"purpose": "undecided", "quantity": 1},
            ]
        },
    )
    assert existing.status_code == 200, existing.text

    monkeypatch.setattr(
        ai_routes,
        "create_ai_response",
        lambda *args, **kwargs: (
            OpenAIResponse(
                text=json.dumps(
                    {
                        "intent": "set_strategy",
                        "explicit_action": True,
                        "wine_name": "Arcadia Brut",
                        "producer": "",
                        "vintage": "2021",
                        "format": "",
                        "quantity": 1,
                        "quantity_present": False,
                        "strategy_purpose": "drink",
                        "consumed_at": "",
                        "purchase_date": "",
                        "purchase_price_present": False,
                        "purchase_price": 0,
                        "currency": "",
                        "merchant": "",
                        "wishlist_list_name": "",
                        "note": "",
                        "score_present": False,
                        "score_value": 0,
                        "score_scale": 0,
                        "enjoyment": "",
                        "occasion": "",
                        "pairing": "",
                        "companions": "",
                    }
                ),
                model="gpt-5.6-luna",
                reasoning_effort="none",
                usage=TokenUsage(input_tokens=240, output_tokens=60, total_tokens=300),
            ),
            "credits",
        ),
    )
    request_id = str(uuid.uuid4())
    prepared = client.post(
        "/api/v1/ai/cellar-commands",
        json={
            "request_id": request_id,
            "text": "Considera Arcadia Brut 2021 da bere.",
            "locale": "it",
            "timezone": "Europe/Zurich",
        },
    )
    assert prepared.status_code == 200, prepared.text
    assert prepared.json()["status"] == "needs_confirmation"
    assert prepared.json()["strategy_purpose"] == "drink"
    assert prepared.json()["strategy_quantity"] == 4

    confirmed = client.post(
        f"/api/v1/ai/cellar-commands/{request_id}/execute",
        json={"wine_id": wine_id},
    )
    assert confirmed.status_code == 200, confirmed.text
    assert confirmed.json()["status"] == "executed"
    allocations = client.get(f"/api/v1/intelligence/wines/{wine_id}/allocations").json()
    assert sorted((item["purpose"], item["quantity"]) for item in allocations) == [
        ("drink", 1),
        ("drink", 3),
        ("investment", 2),
    ]

    undone = client.post(f"/api/v1/ai/cellar-commands/{request_id}/undo")
    assert undone.status_code == 200, undone.text
    restored = client.get(f"/api/v1/intelligence/wines/{wine_id}/allocations").json()
    assert sorted((item["purpose"], item["quantity"]) for item in restored) == [
        ("investment", 2),
        ("undecided", 1),
    ]


def test_cellar_ai_command_proposes_and_confirms_wines_below_value_threshold(monkeypatch):
    from app.api.routes import ai as ai_routes

    client = TestClient(app)
    assert register(client).status_code == 201
    current_value_wine = client.post(
        "/api/v1/wines",
        json={
            "name": "Bianco Quotidiano",
            "producer": "Cantina Uno",
            "vintage": "2023",
            "quantity": 3,
            "price": 25,
            "current_value": 35,
            "currency": "CHF",
            "status": "Delivered",
        },
    ).json()
    purchase_value_wine = client.post(
        "/api/v1/wines",
        json={
            "name": "Rosso Quotidiano",
            "producer": "Cantina Due",
            "vintage": "2022",
            "quantity": 1,
            "price": 30,
            "currency": "CHF",
            "status": "Delivered",
        },
    ).json()
    gifted_current_value_wine = client.post(
        "/api/v1/wines",
        json={
            "name": "Omaggio Valutato",
            "quantity": 1,
            "price": "0.01",
            "current_value": 18,
            "currency": "CHF",
            "status": "Delivered",
        },
    ).json()
    gifted_without_value_wine = client.post(
        "/api/v1/wines",
        json={
            "name": "Omaggio Senza Stima",
            "quantity": 1,
            "price": "0.01",
            "currency": "CHF",
            "status": "Delivered",
        },
    ).json()
    client.post(
        "/api/v1/wines",
        json={
            "name": "Valore Alto",
            "quantity": 1,
            "price": 20,
            "current_value": 45,
            "currency": "CHF",
            "status": "Delivered",
        },
    )
    client.post(
        "/api/v1/wines",
        json={
            "name": "Valuta Diversa",
            "quantity": 1,
            "current_value": 20,
            "currency": "EUR",
            "status": "Delivered",
        },
    )
    assert (
        client.put(
            f"/api/v1/intelligence/wines/{current_value_wine['id']}/allocations",
            json={
                "allocations": [
                    {"purpose": "investment", "quantity": 1},
                    {"purpose": "undecided", "quantity": 1},
                ]
            },
        ).status_code
        == 200
    )

    monkeypatch.setattr(
        ai_routes,
        "create_ai_response",
        lambda *args, **kwargs: (
            OpenAIResponse(
                text=json.dumps(
                    {
                        "intent": "set_strategy",
                        "explicit_action": True,
                        "wine_name": "",
                        "producer": "",
                        "vintage": "",
                        "format": "",
                        "quantity": 1,
                        "quantity_present": False,
                        "strategy_purpose": "drink",
                        "consumed_at": "",
                        "purchase_date": "",
                        "purchase_price_present": False,
                        "purchase_price": 0,
                        "currency": "CHF",
                        "merchant": "",
                        "wishlist_list_name": "",
                        "note": "",
                        "score_present": False,
                        "score_value": 0,
                        "score_scale": 0,
                        "enjoyment": "",
                        "occasion": "",
                        "pairing": "",
                        "companions": "",
                    }
                ),
                model="gpt-5.6-luna",
                reasoning_effort="none",
                usage=TokenUsage(input_tokens=240, output_tokens=60, total_tokens=300),
            ),
            "credits",
        ),
    )
    request_id = str(uuid.uuid4())
    prepared = client.post(
        "/api/v1/ai/cellar-commands",
        json={
            "request_id": request_id,
            "text": "Considera bottiglie a meno di 40 franchi come da bere.",
            "locale": "it",
            "timezone": "Europe/Zurich",
        },
    )
    assert prepared.status_code == 200, prepared.text
    result = prepared.json()
    assert result["status"] == "needs_confirmation"
    assert result["strategy_bulk"] is True
    assert result["strategy_quantity"] == 4
    assert {
        (item["name"], item["unit_value"], item["currency"], item["value_source"])
        for item in result["candidates"]
    } == {
        ("Bianco Quotidiano", "35.00", "CHF", "current"),
        ("Rosso Quotidiano", "30.00", "CHF", "purchase"),
        ("Omaggio Valutato", "18.00", "CHF", "current"),
    }
    assert gifted_without_value_wine["id"] not in {item["wine_id"] for item in result["candidates"]}

    confirmed = client.post(
        f"/api/v1/ai/cellar-commands/{request_id}/execute",
        json={"confirm_all": True},
    )
    assert confirmed.status_code == 200, confirmed.text
    assert confirmed.json()["status"] == "executed"
    first_allocations = client.get(
        f"/api/v1/intelligence/wines/{current_value_wine['id']}/allocations"
    ).json()
    assert sorted((item["purpose"], item["quantity"]) for item in first_allocations) == [
        ("drink", 1),
        ("drink", 1),
        ("investment", 1),
    ]
    second_allocations = client.get(
        f"/api/v1/intelligence/wines/{purchase_value_wine['id']}/allocations"
    ).json()
    assert [(item["purpose"], item["quantity"]) for item in second_allocations] == [("drink", 1)]
    assert [
        (item["purpose"], item["quantity"])
        for item in client.get(
            f"/api/v1/intelligence/wines/{gifted_current_value_wine['id']}/allocations"
        ).json()
    ] == [("drink", 1)]
    assert (
        client.get(
            f"/api/v1/intelligence/wines/{gifted_without_value_wine['id']}/allocations"
        ).json()
        == []
    )

    undone = client.post(f"/api/v1/ai/cellar-commands/{request_id}/undo")
    assert undone.status_code == 200, undone.text
    restored = client.get(
        f"/api/v1/intelligence/wines/{current_value_wine['id']}/allocations"
    ).json()
    assert sorted((item["purpose"], item["quantity"]) for item in restored) == [
        ("investment", 1),
        ("undecided", 1),
    ]
    assert (
        client.get(f"/api/v1/intelligence/wines/{purchase_value_wine['id']}/allocations").json()
        == []
    )
    assert (
        client.get(
            f"/api/v1/intelligence/wines/{gifted_current_value_wine['id']}/allocations"
        ).json()
        == []
    )


def test_cellar_ai_command_proposes_all_available_wines_from_a_producer(monkeypatch):
    from app.api.routes import ai as ai_routes

    client = TestClient(app)
    assert register(client).status_code == 201
    first = client.post(
        "/api/v1/wines",
        json={
            "name": "Blanc de Blancs",
            "producer": "Lantieri de Paratico",
            "vintage": "2022",
            "quantity": 2,
            "status": "Delivered",
        },
    ).json()
    second = client.post(
        "/api/v1/wines",
        json={
            "name": "Arcadia Brut",
            "producer": "Lantieri de Paratico",
            "vintage": "2021",
            "quantity": 1,
            "status": "Delivered",
        },
    ).json()
    client.post(
        "/api/v1/wines",
        json={
            "name": "Escluso",
            "producer": "Altra Cantina",
            "vintage": "2021",
            "quantity": 4,
            "status": "Delivered",
        },
    )
    client.post(
        "/api/v1/wines",
        json={
            "name": "Ordinato",
            "producer": "Lantieri de Paratico",
            "vintage": "2023",
            "quantity": 3,
            "status": "Ordered",
        },
    )

    monkeypatch.setattr(
        ai_routes,
        "create_ai_response",
        lambda *args, **kwargs: (
            OpenAIResponse(
                text=json.dumps(
                    {
                        "intent": "set_strategy",
                        "explicit_action": True,
                        "wine_name": "",
                        "producer": "Lantieri",
                        "vintage": "",
                        "format": "",
                        "quantity": 1,
                        "quantity_present": False,
                        "strategy_purpose": "drink",
                        "consumed_at": "",
                        "purchase_date": "",
                        "purchase_price_present": False,
                        "purchase_price": 0,
                        "currency": "",
                        "merchant": "",
                        "wishlist_list_name": "",
                        "note": "",
                        "score_present": False,
                        "score_value": 0,
                        "score_scale": 0,
                        "enjoyment": "",
                        "occasion": "",
                        "pairing": "",
                        "companions": "",
                    }
                ),
                model="gpt-5.6-luna",
                reasoning_effort="none",
                usage=TokenUsage(input_tokens=220, output_tokens=55, total_tokens=275),
            ),
            "credits",
        ),
    )

    request_id = str(uuid.uuid4())
    prepared = client.post(
        "/api/v1/ai/cellar-commands",
        json={
            "request_id": request_id,
            "text": "Imposta i vini di Lantieri come da bere.",
            "locale": "it",
            "timezone": "Europe/Zurich",
        },
    )
    assert prepared.status_code == 200, prepared.text
    result = prepared.json()
    assert result["status"] == "needs_confirmation"
    assert result["strategy_bulk"] is True
    assert result["strategy_quantity"] == 3
    assert {candidate["wine_id"] for candidate in result["candidates"]} == {
        first["id"],
        second["id"],
    }

    confirmed = client.post(
        f"/api/v1/ai/cellar-commands/{request_id}/execute",
        json={"confirm_all": True},
    )
    assert confirmed.status_code == 200, confirmed.text
    assert confirmed.json()["status"] == "executed"
    assert [
        (item["purpose"], item["quantity"])
        for item in client.get(f"/api/v1/intelligence/wines/{first['id']}/allocations").json()
    ] == [("drink", 2)]
    assert [
        (item["purpose"], item["quantity"])
        for item in client.get(f"/api/v1/intelligence/wines/{second['id']}/allocations").json()
    ] == [("drink", 1)]


def test_cellar_ai_command_requires_selection_for_ambiguous_wines(monkeypatch):
    from app.api.routes import ai as ai_routes

    client = TestClient(app)
    assert register(client).status_code == 201
    for wine_format in ("Bottle 0.75L", "Magnum 1.5L"):
        created = client.post(
            "/api/v1/wines",
            json={
                "name": "Ornellaia",
                "producer": "Tenuta dell'Ornellaia",
                "vintage": "2015",
                "format": wine_format,
                "quantity": 1,
            },
        )
        assert created.status_code == 201

    monkeypatch.setattr(
        ai_routes,
        "create_ai_response",
        lambda *args, **kwargs: (
            OpenAIResponse(
                text=json.dumps(
                    {
                        "intent": "consume_wine",
                        "explicit_action": True,
                        "wine_name": "Ornellaia",
                        "producer": "",
                        "vintage": "2015",
                        "format": "",
                        "quantity": 1,
                        "consumed_at": "2026-08-12",
                        "note": "Molto buono",
                        "score_present": False,
                        "score_value": 0,
                        "score_scale": 0,
                        "enjoyment": "positive",
                        "occasion": "",
                        "pairing": "",
                        "companions": "",
                    }
                ),
                model="gpt-5.6-luna",
                reasoning_effort="none",
                usage=TokenUsage(input_tokens=300, output_tokens=80, total_tokens=380),
            ),
            "user_key",
        ),
    )
    request_id = str(uuid.uuid4())
    interpreted = client.post(
        "/api/v1/ai/cellar-commands",
        json={
            "request_id": request_id,
            "text": "Ho bevuto Ornellaia 2015, aggiorna la cantina",
            "locale": "it",
            "timezone": "Europe/Zurich",
        },
    )
    assert interpreted.status_code == 200
    assert interpreted.json()["status"] == "needs_confirmation"
    assert len(interpreted.json()["candidates"]) == 2

    selected = interpreted.json()["candidates"][0]
    executed = client.post(
        f"/api/v1/ai/cellar-commands/{request_id}/execute",
        json={"wine_id": selected["wine_id"]},
    )
    assert executed.status_code == 200
    assert executed.json()["status"] == "executed"
    assert executed.json()["matched_wine"]["wine_id"] == selected["wine_id"]


def test_cellar_ai_purchase_uses_catalog_and_only_returns_a_review_draft(monkeypatch):
    from app.api.routes import ai as ai_routes

    client = TestClient(app)
    assert register(client).status_code == 201

    monkeypatch.setattr(
        ai_routes,
        "create_ai_response",
        lambda *args, **kwargs: (
            OpenAIResponse(
                text=json.dumps(
                    {
                        "intent": "acquire_wine",
                        "explicit_action": True,
                        "wine_name": "Sassicaia",
                        "producer": "Tenuta San Guido",
                        "vintage": "2021",
                        "format": "",
                        "quantity": 1,
                        "consumed_at": "",
                        "purchase_date": "2026-08-13",
                        "purchase_price_present": True,
                        "purchase_price": 245,
                        "currency": "CHF",
                        "merchant": "Arvi",
                        "note": "",
                        "score_present": False,
                        "score_value": 0,
                        "score_scale": 0,
                        "enjoyment": "",
                        "occasion": "",
                        "pairing": "",
                        "companions": "",
                    }
                ),
                model="gpt-5.6-luna",
                reasoning_effort="none",
                usage=TokenUsage(input_tokens=320, output_tokens=90, total_tokens=410),
            ),
            "user_key",
        ),
    )

    response = client.post(
        "/api/v1/ai/cellar-commands",
        json={
            "request_id": str(uuid.uuid4()),
            "text": "Ho ordinato una cassa di Sassicaia 2021 da Arvi.",
            "locale": "it",
            "timezone": "Europe/Zurich",
        },
    )

    assert response.status_code == 200
    result = response.json()
    assert result["status"] == "draft_ready"
    assert result["intent"] == "acquire_wine"
    assert result["purchase_draft"] == {
        "catalog_entry_id": result["purchase_draft"]["catalog_entry_id"],
        "lookup_source": "catalog",
        "name": "Sassicaia",
        "producer": "Tenuta San Guido",
        "vintage": "2021",
        "quantity": 6,
        "format": "Bottle (750ml)",
        "region": "Toscana",
        "appellation": "Bolgheri Sassicaia",
        "type": "Red",
        "country": "",
        "grapes_text": "",
        "price": "245",
        "currency": "CHF",
        "merchant": "Arvi",
        "order_date": "2026-08-13",
        "status": "Ordered",
    }
    assert result["purchase_draft"]["catalog_entry_id"]
    assert client.get("/api/v1/wines").json() == []


def test_cellar_ai_purchase_status_distinguishes_ordered_and_bought_wine():
    from app.api.routes.ai import cellar_command_acquisition_status

    assert (
        cellar_command_acquisition_status("Ho ordinato una cassa di Sassicaia 2022 da Arvi.")
        == "Ordered"
    )
    assert cellar_command_acquisition_status("Ho acquistato Sassicaia 2022 da Arvi.") == "Delivered"
    assert cellar_command_acquisition_status("Ho prenotato Sassicaia 2022.") == "Ordered"
    assert cellar_command_acquisition_status("Ho riservato Sassicaia 2022.") == "Ordered"
    assert cellar_command_acquisition_status("Ho ricevuto Sassicaia 2022.") == "Delivered"
    assert cellar_command_acquisition_status("I collected Sassicaia 2022.") == "Delivered"


def test_cellar_ai_normalizes_arvi_merchant_dictation_variants():
    from app.api.routes.ai import canonical_cellar_command_merchant

    assert canonical_cellar_command_merchant("Ho ordinato da Arvi.", "Harvey") == "Arvi"
    assert canonical_cellar_command_merchant("Ho ordinato da Harvey.", "Harvey") == "Arvi"
    assert canonical_cellar_command_merchant("Ho ordinato da Arvy.", "Arvy") == "Arvi"
    assert (
        canonical_cellar_command_merchant("Ho ordinato da Enoteca Rossi.", "Enoteca Rossi")
        == "Enoteca Rossi"
    )


def test_cellar_ai_falls_back_to_common_action_variants_when_ai_is_uncertain():
    from app.api.routes.ai import cellar_command_intent_hint

    commands = {
        "Metti Sassicaia 2022 in cantina.": "acquire_wine",
        "Ho preso una cassa di Sassicaia 2022.": "acquire_wine",
        "Reintegra 3 bottiglie di Sassicaia 2022 in cantina.": "acquire_wine",
        "Ho stappato una bottiglia di Sassicaia 2022.": "consume_wine",
        "Abbiamo degustato Sassicaia 2022 ieri.": "consume_wine",
        "Mi hanno inviato le bottiglie di Sassicaia 2022.": "ship_wine",
        "Il mio ordine di Sassicaia 2022 Ã¨ arrivato.": "ship_wine",
        "Segna l'ordine di Sassicaia 2022 come ricevuto.": "ship_wine",
        "Imposta i vini ordinati da Manor come in consegna.": "ship_wine",
        "Manor mi ha spedito le bottiglie.": "ship_wine",
        "Segna l'ordine Manor come spedito.": "ship_wine",
        "Metti in consegna i vini di Manor.": "ship_wine",
        "Manor shipped my wines.": "ship_wine",
        "My Manor order is on its way.": "ship_wine",
        "Ho ordinato 6 bottiglie di Sassicaia 2022, in arrivo a maggio.": "acquire_wine",
        "Ho ritirato Sassicaia 2022.": "collect_wine",
        "Ho ritirato i vini da Enoteca Rossi.": "collect_wine",
        "Sono passato a ritirare le bottiglie da Arvi.": "collect_wine",
        "I picked up Sassicaia 2022.": "collect_wine",
        "I collected my order from Enoteca Rossi.": "collect_wine",
        "Mark my pickup as collected and move it to my cellar.": "collect_wine",
        "Metti Sassicaia 2022 nella lista da valutare Rossi.": "add_to_wishlist",
        "Add Sassicaia 2022 to my buy list Rossi.": "add_to_wishlist",
        "Considera Sassicaia 2022 da bere.": "set_strategy",
        "Tieni Sassicaia 2022 come investimento.": "set_strategy",
        "Destina Sassicaia 2022 a un'occasione speciale.": "set_strategy",
    }

    assert {command: cellar_command_intent_hint(command) for command in commands} == commands


def test_cellar_ai_shipment_updates_only_matching_ordered_wine(monkeypatch):
    from app.api.routes import ai as ai_routes

    client = TestClient(app)
    assert register(client).status_code == 201
    ordered = client.post(
        "/api/v1/wines",
        json={
            "name": "Sassicaia",
            "producer": "Tenuta San Guido",
            "vintage": "2015",
            "quantity": 6,
            "status": "Ordered",
        },
    )
    assert ordered.status_code == 201

    def fake_create_ai_response(*args, **kwargs):
        return (
            OpenAIResponse(
                text=json.dumps(
                    {
                        "intent": "ship_wine",
                        "explicit_action": False,
                        "wine_name": "Sassicaia",
                        "producer": "Tenuta San Guido",
                        "vintage": "2015",
                        "format": "",
                        "quantity": 1,
                        "consumed_at": "",
                        "purchase_date": "",
                        "purchase_price_present": False,
                        "purchase_price": 0,
                        "currency": "",
                        "merchant": "",
                        "note": "",
                        "score_present": False,
                        "score_value": 0,
                        "score_scale": 0,
                        "enjoyment": "",
                        "occasion": "",
                        "pairing": "",
                        "companions": "",
                    }
                ),
                model="gpt-5.6-luna",
                reasoning_effort="none",
                usage=TokenUsage(input_tokens=240, output_tokens=60, total_tokens=300),
            ),
            "credits",
        )

    monkeypatch.setattr(ai_routes, "create_ai_response", fake_create_ai_response)
    command = client.post(
        "/api/v1/ai/cellar-commands",
        json={
            "request_id": str(uuid.uuid4()),
            "text": "Mi hanno spedito le bottiglie di Sassicaia 2015.",
            "locale": "it",
            "timezone": "Europe/Zurich",
        },
    )

    assert command.status_code == 200
    assert command.json()["status"] == "needs_confirmation"
    assert [item["wine_id"] for item in command.json()["candidates"]] == [ordered.json()["id"]]
    assert client.get(f"/api/v1/wines/{ordered.json()['id']}").json()["status"] == "Ordered"
    command = client.post(
        f"/api/v1/ai/cellar-commands/{command.json()['command_id']}/execute",
        json={"wine_id": ordered.json()["id"]},
    )
    assert command.json()["status"] == "executed"
    assert command.json()["matched_wine"]["wine_id"] == ordered.json()["id"]
    shipped = client.get(f"/api/v1/wines/{ordered.json()['id']}").json()
    assert shipped["status"] == "Shipped"
    assert shipped["quantity"] == 6

    missing = client.post(
        "/api/v1/ai/cellar-commands",
        json={
            "request_id": str(uuid.uuid4()),
            "text": "Mi hanno spedito le bottiglie di Sassicaia 2015.",
            "locale": "it",
            "timezone": "Europe/Zurich",
        },
    )
    assert missing.status_code == 200
    assert missing.json()["status"] == "not_found"
    assert missing.json()["purchase_draft"]["status"] == "Ordered"


def test_cellar_ai_marks_every_wine_ordered_from_a_merchant_as_shipped(monkeypatch):
    from app.api.routes import ai as ai_routes

    client = TestClient(app)
    assert register(client).status_code == 201

    def add(name: str, merchant: str, status: str) -> str:
        created = client.post(
            "/api/v1/wines",
            json={
                "name": name,
                "producer": "Producer",
                "vintage": "2019",
                "quantity": 6,
                "merchant": merchant,
                "status": status,
            },
        )
        assert created.status_code == 201, created.text
        return created.json()["id"]

    verso = add("Verso", "Manor", "Ordered")
    second = add("Barolo", "Manor", "Ordered")
    delivered = add("Chianti", "Manor", "Delivered")
    elsewhere = add("Soave", "Enoteca Rossi", "Ordered")

    def fake_create_ai_response(*args, **kwargs):
        return (
            OpenAIResponse(
                text=json.dumps(
                    {
                        "intent": "ship_wine",
                        "explicit_action": True,
                        "wine_name": "",
                        "producer": "",
                        "vintage": "",
                        "format": "",
                        "quantity": 1,
                        "consumed_at": "",
                        "purchase_date": "",
                        "purchase_price_present": False,
                        "purchase_price": 0,
                        "currency": "",
                        "merchant": "Manor",
                        "note": "",
                        "score_present": False,
                        "score_value": 0,
                        "score_scale": 0,
                        "enjoyment": "",
                        "occasion": "",
                        "pairing": "",
                        "companions": "",
                    }
                ),
                model="gpt-5.6-luna",
                reasoning_effort="none",
                usage=TokenUsage(input_tokens=240, output_tokens=60, total_tokens=300),
            ),
            "credits",
        )

    monkeypatch.setattr(ai_routes, "create_ai_response", fake_create_ai_response)
    command = client.post(
        "/api/v1/ai/cellar-commands",
        json={
            "request_id": str(uuid.uuid4()),
            "text": "Imposta i vini ordinati da Manor come in consegna.",
            "locale": "it",
            "timezone": "Europe/Zurich",
        },
    )
    assert command.status_code == 200, command.text
    body = command.json()
    assert body["status"] == "needs_confirmation"
    assert body["collection_bulk"] is True
    assert {candidate["wine_id"] for candidate in body["candidates"]} == {verso, second}
    assert "2 vini ordinati da Manor" in body["message"]
    # Nothing changes before the user confirms.
    assert client.get(f"/api/v1/wines/{verso}").json()["status"] == "Ordered"

    confirmed = client.post(
        f"/api/v1/ai/cellar-commands/{body['command_id']}/execute", json={"confirm_all": True}
    )
    assert confirmed.status_code == 200, confirmed.text
    assert confirmed.json()["status"] == "executed"
    assert confirmed.json()["message"] == "Fatto. 2 vini sono ora spediti."
    statuses = {wine_id: client.get(f"/api/v1/wines/{wine_id}").json()["status"] for wine_id in [verso, second, delivered, elsewhere]}
    assert statuses == {verso: "Shipped", second: "Shipped", delivered: "Delivered", elsewhere: "Ordered"}

    undone = client.post(f"/api/v1/ai/cellar-commands/{body['command_id']}/undo")
    assert undone.status_code == 200, undone.text
    assert undone.json()["message"] == "Annullato. 2 vini sono di nuovo ordinati."
    assert client.get(f"/api/v1/wines/{verso}").json()["status"] == "Ordered"
    assert client.get(f"/api/v1/wines/{second}").json()["status"] == "Ordered"

    nothing = client.post(
        "/api/v1/ai/cellar-commands",
        json={
            "request_id": str(uuid.uuid4()),
            "text": "Manor mi ha spedito le bottiglie.",
            "locale": "it",
            "timezone": "Europe/Zurich",
        },
    )
    assert nothing.json()["status"] == "needs_confirmation"
    client.post(f"/api/v1/ai/cellar-commands/{nothing.json()['command_id']}/execute", json={"confirm_all": True})
    empty = client.post(
        "/api/v1/ai/cellar-commands",
        json={
            "request_id": str(uuid.uuid4()),
            "text": "Manor mi ha spedito le bottiglie.",
            "locale": "it",
            "timezone": "Europe/Zurich",
        },
    )
    assert empty.json()["status"] == "not_found"
    assert empty.json()["message"] == "Non trovo vini ordinati da Manor."


def test_monitor_activity_lists_more_than_a_hundred_actions_in_a_stable_order():
    client = TestClient(app)
    assert register(client).status_code == 201
    moment = datetime.now(UTC) + timedelta(minutes=5)
    with TestingSessionLocal() as db:
        user = db.query(User).filter(User.email == "owner@example.com").one()
        db.add_all(
            [UserActivityLog(user_id=user.id, action="wine_updated", created_at=moment) for _ in range(120)]
        )
        db.commit()

    first = client.get("/api/v1/admin/operations/activity", params={"limit": 500})
    assert first.status_code == 200, first.text
    assert len(first.json()) >= 120
    second = client.get("/api/v1/admin/operations/activity", params={"limit": 500})
    # Actions recorded in the same instant keep the same order between refreshes.
    assert [item["id"] for item in first.json()] == [item["id"] for item in second.json()]
    assert len(client.get("/api/v1/admin/operations/activity", params={"limit": 110}).json()) == 110
    assert client.get("/api/v1/admin/operations/activity", params={"limit": 501}).status_code == 422


def pairing_cellar(client):
    assert client.patch("/api/v1/ai/settings", json={"openai_api_key": "sk-test"}).status_code == 200
    barolo = client.post(
        "/api/v1/wines",
        json={"name": "Barolo", "producer": "Vietti", "vintage": "2016", "quantity": 2, "price": 35, "status": "Delivered"},
    ).json()
    client.post(
        "/api/v1/wines",
        json={"name": "Masseto", "producer": "Ornellaia", "vintage": "2016", "quantity": 1, "price": 600, "status": "Delivered"},
    )
    return barolo


def sommelier_pairing(barolo, calls):
    def fake_create_response(*args, **kwargs):
        calls.append(kwargs)
        assert kwargs.get("agent_tools") is None
        return OpenAIResponse(
            text=json.dumps({
                "summary": "Un rosso con acidità sgrassa il formaggio fuso.",
                "cellar_matches": [{
                    "wine_id": barolo["id"], "wine_name": "Barolo", "producer": "Vietti",
                    "reason": "Acidità e tannino puliscono il palato.", "serving_note": "Servire a 16 gradi.",
                }],
                "market_recommendations": {"low": [], "medium": [], "high": []},
                "dish_recommendations": [],
            }),
            usage=TokenUsage(input_tokens=800, output_tokens=200, total_tokens=1000),
            model="gpt-5.5",
        )

    return fake_create_response


def test_cellar_assistant_lists_wines_by_tag_and_en_primeur():
    from types import SimpleNamespace

    from app.services.cellar_assistant import CellarAssistantTools, pairing_question

    # Listing requests are not pairings: "con tag ..." names a tag, not a dish.
    for question in (
        'Mostra i vini con Tag "en primeur"',
        'Mostra vini con Tag "da bere"',
        "mostrami i vini en primeur",
        "vini con tag da bere",
        "Show the wines with tag to drink",
    ):
        assert pairing_question(question) is None, question
    assert pairing_question("Che cosa apro con una raclette di formaggio?") == ("una raclette di formaggio", None)
    assert pairing_question("vino per il pesce al forno") == ("il pesce al forno", None)

    client = TestClient(app)
    assert register(client).status_code == 201
    with TestingSessionLocal() as db:
        owner = db.query(User).filter(User.email == "owner@example.com").one()
        household = db.query(Household).filter(Household.name == "Main Cellar").one()
        for name, status, tags, en_primeur in (
            ("Barolo", "Delivered", ["Da bere", "regalo"], False),
            ("Pauillac 2024", "Ordered", [], True),
            ("Margaux 2023", "Delivered", ["da bere"], True),
            ("Chianti", "Delivered", [], False),
        ):
            db.add(Wine(household_id=household.id, created_by_user_id=owner.id, name=name, producer="Producer",
                        vintage="2020", quantity=3, status=status, tags=tags, en_primeur=en_primeur))
        db.commit()
        tools = CellarAssistantTools(db, SimpleNamespace(household=household, user=owner),
                                     can_see=lambda _wine: True, today=date(2026, 11, 24))
        base = {
            "text": None, "tag": None, "en_primeur": None, "wine_type": None, "region": None, "producer": None,
            "grape": None, "vintage_from": None, "vintage_to": None, "status": "any", "drink_phase": None,
            "location": None, "ownership": "any", "max_value": None, "include_finished": False,
        }
        # The tag matches whole and ignoring case and quotes, not as part of another word.
        tagged = tools.invoke("search_wines", json.dumps({**base, "tag": '"DA BERE"'}))
        assert sorted(row["name"] for row in tagged["wines"]) == ["Barolo", "Margaux 2023"]
        assert {"Da bere", "regalo"} <= set(next(row for row in tagged["wines"] if row["name"] == "Barolo")["tags"])
        # En primeur includes the bottles still ordered.
        primeur = tools.invoke("search_wines", json.dumps({**base, "en_primeur": True}))
        assert sorted(row["name"] for row in primeur["wines"]) == ["Margaux 2023", "Pauillac 2024"]
        assert all(row["en_primeur"] is True for row in primeur["wines"])
        both = tools.invoke("search_wines", json.dumps({**base, "tag": "da bere", "en_primeur": True}))
        assert [row["name"] for row in both["wines"]] == ["Margaux 2023"]


def test_cellar_assistant_answers_a_pairing_question_with_one_quick_sommelier_call(monkeypatch):
    from app.api.routes import ai as ai_routes

    client = TestClient(app)
    assert register(client).status_code == 201
    barolo = pairing_cellar(client)
    calls: list[dict] = []
    monkeypatch.setattr(ai_routes, "create_response", sommelier_pairing(barolo, calls))

    response = client.post(
        "/api/v1/ai/cellar-assistant/ask",
        json={"question": "Che cosa apro con una raclette di formaggio?", "locale": "it", "history": [], "pairing_max_price_chf": 50},
    )
    assert response.status_code == 200, response.text
    body = response.json()
    # One call only: the Sommelier, without reasoning, on the in-budget wines.
    assert len(calls) == 1
    assert calls[0]["reasoning_effort"] == "none"
    assert body["answer"] == (
        "Un rosso con acidità sgrassa il formaggio fuso.\n"
        "- **Barolo Vietti**: Acidità e tannino puliscono il palato. Servire a 16 gradi."
    )
    assert body["tools_used"] == ["suggest_pairing"]
    assert body["pairing_dish"] == "una raclette di formaggio"
    assert body["pairing"]["cellar_matches"][0]["wine_id"] == barolo["id"]
    # The suggested bottle is linked under the answer, to open its page.
    assert [wine["id"] for wine in body["wines"]] == [barolo["id"]]
    assert Decimal(body["estimated_cost_usd"]) == Decimal(body["pairing"]["estimated_cost_usd"])


def test_cellar_assistant_pairing_keeps_the_cellar_within_the_budget(monkeypatch):
    from app.api.routes import ai as ai_routes

    client = TestClient(app)
    assert register(client).status_code == 201
    barolo = pairing_cellar(client)
    prompts: list[str] = []

    def fake_create_response(*args, **kwargs):
        prompts.append(args[2])
        return sommelier_pairing(barolo, [])(*args, **kwargs)

    monkeypatch.setattr(ai_routes, "create_response", fake_create_response)
    # The Sommelier's budget applies when the question names none...
    client.post(
        "/api/v1/ai/cellar-assistant/ask",
        json={"question": "Cosa apro con il brasato?", "locale": "it", "history": [], "pairing_max_price_chf": 100},
    )
    assert "Barolo" in prompts[-1] and "Masseto" not in prompts[-1]
    # ...and a budget in the question takes its place.
    client.post(
        "/api/v1/ai/cellar-assistant/ask",
        json={"question": "Cosa apro con il brasato, sotto i 20 franchi?", "locale": "it", "history": [], "pairing_max_price_chf": 1000},
    )
    assert "Barolo" not in prompts[-1] and "Masseto" not in prompts[-1]


def test_cellar_assistant_pairing_keeps_the_wine_colour_the_question_asks_for(monkeypatch):
    from app.api.routes import ai as ai_routes

    client = TestClient(app)
    assert register(client).status_code == 201
    barolo = pairing_cellar(client)
    prompts: list[str] = []

    def fake_create_response(*args, **kwargs):
        prompts.append(args[2])
        return sommelier_pairing(barolo, [])(*args, **kwargs)

    monkeypatch.setattr(ai_routes, "create_response", fake_create_response)
    response = client.post(
        "/api/v1/ai/cellar-assistant/ask",
        json={"question": "Quale vino rosso apro con una fondue chinoise?", "locale": "it", "history": []},
    )
    assert response.status_code == 200, response.text
    assert "Dish: Quale vino rosso apro con una fondue chinoise?" in prompts[-1]
    assert response.json()["pairing_dish"] == "una fondue chinoise"


def test_cellar_assistant_asks_the_sommelier_for_a_food_pairing(monkeypatch):
    from app.api.routes import ai as ai_routes

    client = TestClient(app)
    assert register(client).status_code == 201
    barolo = pairing_cellar(client)
    calls: list[str] = []

    def fake_create_response(*args, **kwargs):
        if kwargs.get("agent_tools") is None:
            calls.append("sommelier")
            assert "raclette" in args[2]
            return sommelier_pairing(barolo, [])(*args, **kwargs)
        calls.append("assistant")
        return OpenAIResponse(
            text="",
            usage=TokenUsage(input_tokens=300, output_tokens=40, total_tokens=340),
            model="gpt-5.5",
            agent_output=({"type": "function_call", "name": "suggest_pairing", "call_id": "call-1", "arguments": json.dumps({"dish": "raclette", "max_price_chf": None})},),
        )

    monkeypatch.setattr(ai_routes, "create_response", fake_create_response)
    # Not a recognised pairing question: the assistant decides to ask the Sommelier.
    response = client.post(
        "/api/v1/ai/cellar-assistant/ask",
        json={"question": "Stasera raclette con gli amici: tu che dici?", "locale": "it", "history": []},
    )
    assert response.status_code == 200, response.text
    body = response.json()
    # Two calls, not three: the answer is composed from the Sommelier's result.
    assert calls == ["assistant", "sommelier"]
    assert body["answer"].startswith("Un rosso con acidità")
    assert body["tools_used"] == ["suggest_pairing"]
    assert body["pairing_dish"] == "raclette"
    assert body["pairing"]["cellar_matches"][0]["wine_id"] == barolo["id"]
    assert Decimal(body["estimated_cost_usd"]) > Decimal(body["pairing"]["estimated_cost_usd"])


def test_cellar_assistant_answers_questions_by_reading_the_cellar_with_tools(monkeypatch):
    from app.api.routes import ai as ai_routes

    client = TestClient(app)
    assert register(client).status_code == 201
    assert client.patch("/api/v1/ai/settings", json={"openai_api_key": "sk-test"}).status_code == 200
    year = datetime.now(UTC).year
    barolo = client.post(
        "/api/v1/wines",
        json={
            "name": "Barolo", "producer": "Vietti", "vintage": "2019", "quantity": 3, "price": 60,
            "status": "Delivered", "drink_from": year - 2, "drink_peak_from": year + 2,
            "drink_peak_to": year + 5, "drink_to": year + 8,
            "notes": "Comprato alla fiera di Alba",
        },
    )
    assert barolo.status_code == 201, barolo.text
    finished = client.post(
        "/api/v1/wines",
        json={"name": "Barolo Finito", "producer": "Vietti", "vintage": "2015", "quantity": 0, "status": "Delivered"},
    )
    assert finished.status_code == 201, finished.text
    calls: list[dict] = []

    def fake_create_response(*args, **kwargs):
        history = kwargs["agent_history"]
        calls.append({"history": list(history), "tools": [tool["name"] for tool in kwargs["agent_tools"]]})
        outputs = [item for item in history if item.get("type") == "function_call_output"]
        if not outputs:
            arguments = {
                "text": "Barolo", "wine_type": None, "region": None, "producer": None, "grape": None,
                "vintage_from": None, "vintage_to": None, "status": "in_cellar", "drink_phase": None,
                "location": None, "max_value": None, "include_finished": False,
            }
            return OpenAIResponse(
                text="",
                usage=TokenUsage(input_tokens=300, output_tokens=40, total_tokens=340),
                model="gpt-5.5",
                agent_output=({"type": "function_call", "name": "search_wines", "call_id": "call-1", "arguments": json.dumps(arguments)},),
            )
        found = json.loads(outputs[0]["output"])
        assert [wine["name"] for wine in found["wines"]] == ["Barolo"]
        assert found["wines"][0]["producer"] == "Vietti"
        assert found["wines"][0]["purchase_price_per_bottle"] == 60.0
        assert found["wines"][0]["notes"] == "Comprato alla fiera di Alba"
        assert found["wines"][0]["phase"] == "ready"
        # The model sees a short ref per wine, never its database id.
        assert found["wines"][0]["ref"] == "w1"
        assert barolo.json()["id"] not in outputs[0]["output"]
        follow_ups = ["Quali sono al picco?", "  Mostra solo i Barolo  ", "x" * 200, "Un quarto di troppo"]
        return OpenAIResponse(
            text=json.dumps({
                "answer": "Hai 3 bottiglie di Barolo 2019 di Vietti, pronte da bere.",
                # w9 was never shown: an invented ref links nothing.
                "wine_refs": ["w1", "w9", "w1"], "follow_ups": follow_ups, "complete": True,
            }),
            usage=TokenUsage(input_tokens=500, output_tokens=60, total_tokens=560),
            model="gpt-5.5",
        )

    monkeypatch.setattr(ai_routes, "create_response", fake_create_response)
    response = client.post(
        "/api/v1/ai/cellar-assistant/ask",
        json={
            "question": "Quanti Barolo ho?",
            "locale": "it",
            "history": [
                {"role": "user", "content": "Ciao"},
                {"role": "assistant", "content": "Ciao! Chiedimi della tua cantina."},
            ],
        },
    )

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["answer"] == "Hai 3 bottiglie di Barolo 2019 di Vietti, pronte da bere."
    assert body["tools_used"] == ["search_wines"]
    # The named wine comes back as a link to its page, once; follow-ups are short and at most three.
    assert body["wines"] == [{"id": barolo.json()["id"], "name": "Barolo", "producer": "Vietti", "vintage": "2019"}]
    assert body["follow_ups"][:2] == ["Quali sono al picco?", "Mostra solo i Barolo"]
    assert len(body["follow_ups"]) == 3 and len(body["follow_ups"][2]) == 90
    assert len(calls) == 2
    # The open conversation reaches the model, followed by the new question.
    assert calls[0]["history"][:3] == [
        {"role": "user", "content": "Ciao"},
        {"role": "assistant", "content": "Ciao! Chiedimi della tua cantina."},
        {"role": "user", "content": "Quanti Barolo ho?"},
    ]
    assert "purchases" in calls[0]["tools"] and "tasting_history" in calls[0]["tools"]
    audit = client.get("/api/v1/ai/audit").json()
    assert [entry["feature"] for entry in audit[:2]] == ["cellar.assistant", "cellar.assistant"]
    # Nothing in the cellar changed.
    assert client.get(f"/api/v1/wines/{barolo.json()['id']}").json()["quantity"] == 3


def test_cellar_assistant_tries_the_economy_model_first_and_escalates_when_it_cannot_answer(monkeypatch):
    from app.api.routes import ai as ai_routes

    monkeypatch.setattr(settings, "openai_enable_gpt56", True)
    client = TestClient(app)
    assert register(client).status_code == 201
    assert client.patch("/api/v1/ai/settings", json={"openai_api_key": "sk-test"}).status_code == 200
    models: list[str] = []
    efforts: list[str | None] = []

    def fake_create_response(*args, **kwargs):
        models.append(args[0])
        efforts.append(kwargs.get("reasoning_effort"))
        usage = TokenUsage(input_tokens=200, output_tokens=30, total_tokens=230)
        if args[0] == settings.openai_economy_model:
            if "simple" in kwargs["agent_history"][-1]["content"]:
                return OpenAIResponse(text='{"answer":"Risposta semplice.","complete":true}', usage=usage, model=args[0])
            return OpenAIResponse(text='{"answer":"","complete":false}', usage=usage, model=args[0])
        return OpenAIResponse(text='{"answer":"Risposta ragionata.","complete":true}', usage=usage, model=args[0])

    monkeypatch.setattr(ai_routes, "create_response", fake_create_response)
    simple = client.post("/api/v1/ai/cellar-assistant/ask", json={"question": "Domanda simple", "locale": "it"})
    assert simple.status_code == 200, simple.text
    assert simple.json()["answer"] == "Risposta semplice."
    assert simple.json()["escalated"] is False
    assert models == [settings.openai_economy_model]

    models.clear()
    hard = client.post("/api/v1/ai/cellar-assistant/ask", json={"question": "Domanda difficile", "locale": "it"})
    assert hard.status_code == 200, hard.text
    assert hard.json()["answer"] == "Risposta ragionata."
    assert hard.json()["escalated"] is True
    # The economy model tried first, then the pairing model answered.
    assert models == [settings.openai_economy_model, settings.openai_balanced_model]
    # Luna answers without reasoning; Sol keeps a little.
    assert efforts[-2:] == ["none", "low"]


def test_cellar_assistant_tools_read_only_the_active_cellar():
    from types import SimpleNamespace

    from app.models import WineStockLot, WishlistItem, WishlistList
    from app.services.cellar_assistant import CellarAssistantTools

    client = TestClient(app)
    assert register(client).status_code == 201
    today = date(2026, 10, 21)
    with TestingSessionLocal() as db:
        owner = db.query(User).filter(User.email == "owner@example.com").one()
        household = db.query(Household).filter(Household.name == "Main Cellar").one()
        other = Household(name="Someone else")
        db.add(other)
        db.flush()

        def wine(name, *, household_id, **values):
            item = Wine(household_id=household_id, created_by_user_id=owner.id, name=name,
                        producer=values.pop("producer", "Producer"), vintage=values.pop("vintage", "2019"),
                        quantity=values.pop("quantity", 2), status=values.pop("status", "Delivered"), **values)
            db.add(item)
            db.flush()
            return item

        peak = wine("Barolo", household_id=household.id, type="Red", region="Piemonte", price=60,
                    drink_from=2022, drink_peak_from=2025, drink_peak_to=2028, drink_to=2035)
        wine("Champagne", household_id=household.id, type="Sparkling", region="Champagne", quantity=6,
             drink_from=2020, drink_to=2026)
        wine("Altro Barolo", household_id=other.id, type="Red", region="Piemonte")
        # "Champagne" is only the region here; one wine has lots, the other just an order date.
        dom = wine("Dom Perignon", household_id=household.id, producer="Moet", type="Sparkling",
                   region="Champagne", drink_from=2023, drink_to=2032)
        db.add(WineStockLot(wine_id=dom.id, household_id=household.id, acquired_on=date(2026, 5, 12),
                            quantity_received=2, quantity_remaining=2, unit_cost=160, supplier="Caveau 99"))
        wine("Krug", household_id=household.id, producer="Krug", type="Sparkling", region="Champagne",
             price=200, merchant="Arvi", order_date=date(2026, 6, 1), status="Ordered")
        db.add(WineTastingEntry(wine_id=peak.id, household_id=household.id, created_by_user_id=owner.id,
                                consumed_at=date(2026, 9, 12), rating=5, companions="Marco", pairing="Brasato"))
        db.add(WineStockLot(wine_id=peak.id, household_id=household.id, acquired_on=date(2026, 3, 1),
                            quantity_received=6, quantity_remaining=2, unit_cost=55, supplier="Enoteca Rossi"))
        wishlist = WishlistList(household_id=household.id, name="Rossi")
        db.add(wishlist)
        db.flush()
        db.add(WishlistItem(household_id=household.id, wishlist_list_id=wishlist.id, name="Sassicaia",
                            vintage="2021", target_price=180))
        db.commit()
        context = SimpleNamespace(household=household, user=owner)
        tools = CellarAssistantTools(db, context, can_see=lambda _wine: True, today=today)

        summary = tools.invoke("cellar_summary", json.dumps({"group_by": "region", "in_cellar_only": True}))
        assert summary["total_bottles"] == 10
        assert {group["group"] for group in summary["groups"]} == {"Piemonte", "Champagne"}

        peak_now = tools.invoke("drinking_plan", json.dumps({"horizon": "peak_now"}))
        assert [item["name"] for item in peak_now["wines"]] == ["Barolo"]
        ending = tools.invoke("drinking_plan", json.dumps({"horizon": "ending_this_year"}))
        assert [item["name"] for item in ending["wines"]] == ["Champagne"]

        with_marco = tools.invoke("tasting_history", json.dumps({
            "date_from": "2026-09-01", "date_to": None, "text": "Marco",
            "min_rating": None, "max_rating": None, "include_outside": True,
        }))
        assert with_marco["tastings"][0]["wine"] == "Barolo"
        assert with_marco["tastings"][0]["pairing"] == "Brasato"

        spent = tools.invoke("purchases", json.dumps({
            "date_from": "2026-01-01", "date_to": "2026-12-31", "text": None, "group_by": "supplier",
        }))
        assert spent["totals"] == [
            {"group": "Arvi", "bottles": 2, "cost": 400.0},
            {"group": "Enoteca Rossi", "bottles": 6, "cost": 330.0},
            {"group": "Caveau 99", "bottles": 2, "cost": 320.0},
        ]
        champagne = tools.invoke("purchases", json.dumps({
            "date_from": "2026-01-01", "date_to": "2026-12-31", "text": "Champagne", "group_by": "none",
        }))
        assert champagne["totals"] == [{"group": "total", "bottles": 4, "cost": 720.0}]
        assert [item["wine"] for item in champagne["purchases"]] == ["Krug", "Dom Perignon"]

        wishes = tools.invoke("wishlist", json.dumps({"list_name": "Rossi", "text": None}))
        assert wishes["items"][0]["name"] == "Sassicaia"
        assert wishes["items"][0]["target_price"] == 180.0

        everything = tools.invoke("search_wines", json.dumps({
            "text": "Barolo", "wine_type": None, "region": None, "producer": None, "grape": None,
            "vintage_from": None, "vintage_to": None, "status": "any", "drink_phase": None,
            "location": None, "max_value": None, "include_finished": True,
        }))
        # The other household's Barolo never shows up.
        assert [item["name"] for item in everything["wines"]] == ["Barolo"]
        assert tools.invoke("drop_table", "{}") == {"error": "Unknown tool drop_table"}


def test_cellar_assistant_tools_know_shared_positions_and_the_users_share():
    from types import SimpleNamespace

    from app.services.cellar_assistant import CellarAssistantTools

    client = TestClient(app)
    assert register(client).status_code == 201
    with TestingSessionLocal() as db:
        owner = db.query(User).filter(User.email == "owner@example.com").one()
        household = db.query(Household).filter(Household.name == "Main Cellar").one()

        def wine(name, quantity, value, **values):
            item = Wine(household_id=household.id, created_by_user_id=owner.id, name=name,
                        producer="Producer", vintage="2025", quantity=quantity, status="Delivered",
                        current_value=value, **values)
            db.add(item)
            return item

        # Two of six bottles are the user's, as the cellar list says "2 bottiglie di 6 condivise".
        wine("Cos d'Estournel", 6, 100, owners=[
            {"name": "Owner", "email": "OWNER@example.com", "share_pct": 33.3333},
            {"name": "Luca", "email": "luca@example.com", "share_pct": 66.6667},
        ])
        wine("Phelan Segur", 24, 40, owner_share_pct=25)
        wine("Barolo", 3, 50)
        db.commit()
        tools = CellarAssistantTools(db, SimpleNamespace(household=household, user=owner),
                                     can_see=lambda _wine: True, today=date(2026, 10, 23))

        summary = tools.invoke("cellar_summary", json.dumps({"group_by": "ownership", "in_cellar_only": True}))
        groups = {group["group"]: group for group in summary["groups"]}
        # Shared positions are told apart from the wines owned outright, with the user's part.
        assert (groups["shared"]["bottles"], groups["shared"]["value"]) == (30, 1560.0)
        assert (groups["shared"]["your_bottles"], groups["shared"]["your_value"]) == (8.0, 440.0)
        assert (groups["owned_outright"]["your_bottles"], groups["owned_outright"]["your_value"]) == (3.0, 150.0)
        assert (summary["total_value"], summary["your_value"]) == (1710.0, 590.0)

        shared = tools.invoke("search_wines", json.dumps({
            "text": None, "wine_type": None, "region": None, "producer": None, "grape": None,
            "vintage_from": None, "vintage_to": None, "status": "any", "drink_phase": None,
            "location": None, "ownership": "shared", "max_value": None, "include_finished": False,
        }))
        rows = {row["name"]: row for row in shared["wines"]}
        assert set(rows) == {"Cos d'Estournel", "Phelan Segur"}
        assert (rows["Cos d'Estournel"]["your_bottles"], rows["Cos d'Estournel"]["owners"]) == (2.0, ["Owner", "Luca"])
        assert (rows["Phelan Segur"]["your_share_pct"], rows["Phelan Segur"]["your_bottles"]) == (25.0, 6.0)


def test_cellar_assistant_is_reserved_for_subscribers(monkeypatch):
    from app.api.routes import ai as ai_routes

    monkeypatch.setattr(settings, "cellar_ai_assistant_enabled", True)
    admin_client = TestClient(app)
    assert register(admin_client).status_code == 201
    assert admin_client.get("/api/v1/session").json()["cellar_ai_assistant_subscribed"] is True

    user_client = TestClient(app)
    assert register(user_client, email="free-assistant@example.com", password="strong-password-2").status_code == 201
    pending_user = next(
        user
        for user in admin_client.get("/api/v1/auth/pending-users").json()
        if user["email"] == "free-assistant@example.com"
    )
    assert admin_client.post(f"/api/v1/auth/pending-users/{pending_user['id']}/approve").status_code == 200
    login = user_client.post(
        "/api/v1/auth/login", json={"email": "free-assistant@example.com", "password": "strong-password-2"}
    )
    assert login.status_code == 200
    session_payload = user_client.get("/api/v1/session").json()
    assert session_payload["cellar_ai_assistant_available"] is True
    assert session_payload["cellar_ai_assistant_subscribed"] is False

    def unexpected_ai_call(*args, **kwargs):
        raise AssertionError("A free-tier assistant request must not reach the AI provider")

    monkeypatch.setattr(ai_routes, "create_response", unexpected_ai_call)
    question = user_client.post(
        "/api/v1/ai/cellar-assistant/ask", json={"question": "Quanti Barolo ho?", "locale": "it"}
    )
    assert question.status_code == 402
    command = user_client.post(
        "/api/v1/ai/cellar-commands",
        json={"request_id": str(uuid.uuid4()), "text": "Ho bevuto il Barolo", "locale": "it", "timezone": "Europe/Zurich"},
    )
    assert command.status_code == 402


def test_cellar_ai_adds_unknown_wine_to_named_wishlist(monkeypatch):
    from app.api.routes import ai as ai_routes

    client = TestClient(app)
    assert register(client).status_code == 201
    wishlist_list = client.post("/api/v1/wishlist/lists", json={"name": "Rossi"})
    assert wishlist_list.status_code == 201
    monkeypatch.setattr(
        ai_routes,
        "create_ai_response",
        lambda *args, **kwargs: (
            OpenAIResponse(
                text=json.dumps(
                    {
                        "intent": "add_to_wishlist",
                        "explicit_action": True,
                        "wine_name": "Castello di Morcote",
                        "producer": "Rossi",
                        "vintage": "2021",
                        "format": "",
                        "quantity": 1,
                        "consumed_at": "",
                        "purchase_date": "",
                        "purchase_price_present": True,
                        "purchase_price": 100,
                        "currency": "CHF",
                        "merchant": "",
                        "wishlist_list_name": "Wishlist",
                        "note": "",
                        "score_present": False,
                        "score_value": 0,
                        "score_scale": 0,
                        "enjoyment": "",
                        "occasion": "",
                        "pairing": "",
                        "companions": "",
                    }
                ),
                model="gpt-5.6-luna",
                reasoning_effort="none",
                usage=TokenUsage(input_tokens=220, output_tokens=60, total_tokens=280),
            ),
            "credits",
        ),
    )

    response = client.post(
        "/api/v1/ai/cellar-commands",
        json={
            "request_id": str(uuid.uuid4()),
            "text": "Aggiungi alla wishlist Rossi il vino Castello di Morcote 2021 al prezzo di 100 franchi.",
            "locale": "it",
            "timezone": "Europe/Zurich",
        },
    )

    assert response.status_code == 200
    # The named list is proposed alone and filled only on confirmation.
    assert response.json()["status"] == "wishlist_selection"
    assert [item["name"] for item in response.json()["wishlist_lists"]] == ["Rossi"]
    response = client.post(
        f"/api/v1/ai/cellar-commands/{response.json()['command_id']}/wishlist",
        json={"wishlist_list_id": wishlist_list.json()["id"]},
    )
    assert response.json()["status"] == "executed"
    items = client.get(f"/api/v1/wishlist?wishlist_list_id={wishlist_list.json()['id']}").json()
    assert [
        (
            item["name"],
            item["producer"],
            item["vintage"],
            item["target_price"],
            item["offer_price"],
            item["currency"],
            item["status"],
        )
        for item in items
    ] == [("Castello di Morcote", "", "2021", "100.00", None, "CHF", "Evaluate")]


def test_cellar_ai_extracts_wishlist_name_from_common_command_variants():
    from app.api.routes.ai import cellar_command_wishlist_list_name

    commands = {
        "Aggiungi alla wishlist Rossi, Bricco dell'Uccellone 2024.": "Rossi",
        "Metti in wishlist Rossi, Bricco dell'Uccellone 2024.": "Rossi",
        "Metti nella wishlist Rossi, Bricco dell'Uccellone 2024.": "Rossi",
        "Aggiungi Bricco dell'Uccellone 2024 alla mia wishlist Rossi.": "Rossi",
        "Inserisci il vino sulla lista dei desideri Rossi.": "Rossi",
        "Add it to my wishlist Rossi.": "Rossi",
        "Add it to the wish list called Rossi.": "Rossi",
        "Aggiungi alla wishlist: Rossi, Bricco dell'Uccellone 2024.": "Rossi",
        "Aggiungi Bricco dell'Uccellone 2024 alla wish-list Rossi.": "Rossi",
        "Metti Bricco dell'Uccellone 2024 nella lista desideri Rossi.": "Rossi",
        "Aggiungi il vino alla lista dei miei desideri Rossi.": "Rossi",
        "Aggiungi il vino alla lista wishlist Rossi.": "Rossi",
        "Wish list Rossi.": "Rossi",
        "Wishlist Rossi.": "Rossi",
        "My wish list Rossi.": "Rossi",
        "Wish list di Rossi.": "Rossi",
        "Add it to wishlist for Rossi.": "Rossi",
        "Aggiungi la bottiglia Tasta Atta 2021 alla wishlist Rossi Franchi 50.": "Rossi",
        "Aggiungi Tasta Atta 2021 alla wishlist Rossi 50 CHF.": "Rossi",
    }

    assert {command: cellar_command_wishlist_list_name(command) for command in commands} == commands


def test_cellar_ai_classifies_wishlist_price_variants():
    from app.api.routes.ai import cellar_command_wishlist_price_kind

    target_commands = [
        "Aggiungi alla wishlist Rossi, prezzo 250 CHF.",
        "Prezzo massimo 250 CHF.",
        "Non oltre 250 CHF.",
        "Budget di 250 CHF.",
        "Up to 250 CHF.",
    ]
    offer_commands = [
        "L'ho trovata in offerta a 250 CHF.",
        "Prezzo offerto 250 CHF dal venditore.",
        "Found at 250 CHF.",
        "Available at 250 CHF.",
    ]

    assert [cellar_command_wishlist_price_kind(command) for command in target_commands] == [
        "target"
    ] * len(target_commands)
    assert [cellar_command_wishlist_price_kind(command) for command in offer_commands] == [
        "offer"
    ] * len(offer_commands)


def test_cellar_ai_global_flag_keeps_admin_access_and_blocks_regular_users(monkeypatch):
    from app.api.routes import ai as ai_routes

    monkeypatch.setattr(settings, "cellar_ai_assistant_enabled", False)
    client = TestClient(app)
    registered = register(client)
    assert registered.status_code == 201
    assert registered.json()["is_app_admin"] is True
    assert registered.json()["cellar_ai_assistant_available"] is True
    provider_calls = 0

    def fake_create_ai_response(*args, **kwargs):
        nonlocal provider_calls
        provider_calls += 1
        return (
            OpenAIResponse(
                text=json.dumps(
                    {
                        "intent": "acquire_wine",
                        "explicit_action": True,
                        "wine_name": "Sassicaia",
                        "producer": "Tenuta San Guido",
                        "vintage": "2021",
                        "format": "",
                        "quantity": 1,
                        "consumed_at": "",
                        "purchase_date": "2026-08-13",
                        "purchase_price_present": False,
                        "purchase_price": 0,
                        "currency": "",
                        "merchant": "",
                        "note": "",
                        "score_present": False,
                        "score_value": 0,
                        "score_scale": 0,
                        "enjoyment": "",
                        "occasion": "",
                        "pairing": "",
                        "companions": "",
                    }
                ),
                model="gpt-5.6-luna",
                reasoning_effort="none",
                usage=TokenUsage(input_tokens=250, output_tokens=70, total_tokens=320),
            ),
            "user_key",
        )

    monkeypatch.setattr(ai_routes, "create_ai_response", fake_create_ai_response)
    admin_command = client.post(
        "/api/v1/ai/cellar-commands",
        json={
            "request_id": str(uuid.uuid4()),
            "text": "Aggiungi Sassicaia 2021 alla cantina.",
            "locale": "it",
            "timezone": "Europe/Zurich",
        },
    )
    assert admin_command.status_code == 200
    assert admin_command.json()["status"] == "draft_ready"
    assert provider_calls == 1

    with TestingSessionLocal() as db:
        user = db.scalar(select(User))
        assert user is not None
        user.is_app_admin = False
        user.access_override_until = datetime.now(UTC) + timedelta(days=1)
        db.commit()

    regular_session = client.get("/api/v1/session")
    assert regular_session.status_code == 200
    assert regular_session.json()["cellar_ai_assistant_available"] is False
    blocked = client.post(
        "/api/v1/ai/cellar-commands",
        json={
            "request_id": str(uuid.uuid4()),
            "text": "Aggiungi Sassicaia 2021 alla cantina.",
            "locale": "it",
            "timezone": "Europe/Zurich",
        },
    )
    assert blocked.status_code == 403
    assert provider_calls == 1


def test_cellar_ai_purchase_requests_ai_research_when_catalog_has_no_match(monkeypatch):
    from app.api.routes import ai as ai_routes

    class FixedDateTime(datetime):
        @classmethod
        def now(cls, tz=None):
            fixed = datetime(2026, 8, 13, 22, 30, tzinfo=UTC)
            return fixed if tz is None else fixed.astimezone(tz)

    monkeypatch.setattr(ai_routes, "datetime", FixedDateTime)

    client = TestClient(app)
    assert register(client).status_code == 201

    monkeypatch.setattr(
        ai_routes,
        "create_ai_response",
        lambda *args, **kwargs: (
            OpenAIResponse(
                text=json.dumps(
                    {
                        "intent": "acquire_wine",
                        "explicit_action": True,
                        "wine_name": "Nebula Riserva Unica",
                        "producer": "Cantina Immaginaria",
                        "vintage": "2024",
                        "format": "",
                        "quantity": 2,
                        "consumed_at": "",
                        "purchase_date": "",
                        "purchase_price_present": False,
                        "purchase_price": 0,
                        "currency": "",
                        "merchant": "",
                        "note": "",
                        "score_present": False,
                        "score_value": 0,
                        "score_scale": 0,
                        "enjoyment": "",
                        "occasion": "",
                        "pairing": "",
                        "companions": "",
                    }
                ),
                model="gpt-5.6-luna",
                reasoning_effort="none",
                usage=TokenUsage(input_tokens=280, output_tokens=80, total_tokens=360),
            ),
            "credits",
        ),
    )

    response = client.post(
        "/api/v1/ai/cellar-commands",
        json={
            "request_id": str(uuid.uuid4()),
            "text": "Aggiungi due bottiglie di Nebula Riserva Unica 2024.",
            "locale": "it",
            "timezone": "Europe/Zurich",
        },
    )

    assert response.status_code == 200
    result = response.json()
    assert result["status"] == "ai_research_required"
    assert result["purchase_draft"]["lookup_source"] == "ai_required"
    assert result["purchase_draft"]["quantity"] == 2
    assert result["purchase_draft"]["order_date"] == "2026-08-14"
    assert result["catalog_candidates"] == []
    assert client.get("/api/v1/wines").json() == []


def test_tasting_archive_reads_paginated_normalized_entries():
    client = TestClient(app)
    assert register(client).status_code == 201
    created = client.post(
        "/api/v1/wines",
        json={
            "name": "Archive Search Wine",
            "quantity": 2,
            "price": 25,
            "current_value": 40,
            "currency": "CHF",
            "type": "Red",
            "status": "Delivered",
        },
    )
    wine_id = created.json()["id"]
    assert (
        client.post(
            f"/api/v1/wines/{wine_id}/consume",
            json={"consumed_at": "2026-01-10", "note": "First archive note"},
        ).status_code
        == 200
    )
    assert (
        client.post(
            f"/api/v1/wines/{wine_id}/consume",
            json={"consumed_at": "2026-02-10", "note": "Second archive note", "tasting_rating": 5},
        ).status_code
        == 200
    )

    page = client.get("/api/v1/wines/tasting-archive?q=second&limit=1&offset=0")
    assert page.status_code == 200
    assert page.json()["total"] == 1
    assert page.json()["rated_count"] == 1
    assert page.json()["items"][0]["note"] == "Second archive note"
    assert page.json()["profile"] == [
        {
            "wine_type": "Red",
            "currency": "CHF",
            "count": 1,
            "purchase_total": 25.0,
            "comparable_purchase_total": 25.0,
            "market_value_total": 40.0,
            "comparable_count": 1,
        }
    ]

    period_page = client.get("/api/v1/wines/tasting-archive?from_date=2026-02-01&limit=50&offset=0")
    assert period_page.status_code == 200
    assert period_page.json()["total"] == 1
    assert period_page.json()["items"][0]["note"] == "Second archive note"
    assert period_page.json()["profile"][0]["count"] == 1


def test_tasting_archive_includes_cellar_photo_and_exact_shared_catalog_photo(tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "wine_photo_storage_dir", str(tmp_path))
    client = TestClient(app)
    assert register(client).status_code == 201
    created = client.post(
        "/api/v1/wines",
        json={"name": "Memory Wine", "producer": "Memory Estate", "quantity": 1},
    )
    assert created.status_code == 201
    wine_id = created.json()["id"]
    assert client.post(f"/api/v1/wines/{wine_id}/consume", json={}).status_code == 200
    with TestingSessionLocal() as db:
        cellar_wine = db.scalar(
            select(Wine).where(
                Wine.id == uuid.UUID(wine_id),
                Wine.household_id == uuid.UUID(created.json()["household_id"]),
            )
        )
        assert cellar_wine is not None
        cellar_wine.photo_version = "own-photo"
        photo = WinePhotoLibraryEntry(
            name="Memory Wine", producer="Memory Estate",
            normalized_name="memory wine", normalized_producer="memory estate",
            photo_version="catalog-photo",
        )
        db.add(photo)
        db.commit()
        photo_id = photo.id
        thumbnail = library_photo_path(photo, "thumbnail")
        thumbnail.parent.mkdir(parents=True)
        thumbnail.write_bytes(b"catalog-thumbnail")

    external = client.post(
        "/api/v1/wishlist/tastings",
        json={"name": "MEMORY  Wine", "producer": "Memory Estate", "vintage": "2020"},
    )
    assert external.status_code == 201
    unmatched = client.post(
        "/api/v1/wishlist/tastings", json={"name": "Memory Wine", "producer": "Another Estate"},
    )
    assert unmatched.status_code == 201
    archive = client.get("/api/v1/wines/tasting-archive").json()
    cellar = next(item for item in archive["items"] if item["source"] != "external_tasting")
    assert cellar["wine_photo_thumbnail_url"] == f"/api/v1/wines/{wine_id}/photo/thumbnail?v=own-photo"
    outside = next(item for item in archive["items"] if item["tasting_id"] == external.json()["id"])
    assert outside["wine_photo_thumbnail_url"] == f"/api/v1/wines/photo/library/{photo_id}/thumbnail?v=catalog-photo"
    assert client.get(outside["wine_photo_thumbnail_url"]).status_code == 200
    other_producer = next(item for item in archive["items"] if item["tasting_id"] == unmatched.json()["id"])
    assert other_producer["wine_photo_thumbnail_url"] == ""
    with TestingSessionLocal() as db:
        cellar_wine = db.scalar(
            select(Wine).where(
                Wine.id == uuid.UUID(wine_id),
                Wine.household_id == uuid.UUID(created.json()["household_id"]),
            )
        )
        assert cellar_wine is not None
        cellar_wine.photo_version = ""
        db.commit()
    assert client.get("/api/v1/wines/tasting-archive?origin=cellar").json()["items"][0]["wine_photo_thumbnail_url"] == outside["wine_photo_thumbnail_url"]
    thumbnail.unlink()
    assert all(
        item["wine_photo_thumbnail_url"] == ""
        for item in client.get("/api/v1/wines/tasting-archive?origin=external").json()["items"]
    )


def test_user_can_create_and_switch_to_second_household():
    client = TestClient(app)
    assert register(client).status_code == 201

    before = client.get("/api/v1/household/memberships")
    assert before.status_code == 200
    assert len(before.json()) == 1
    assert before.json()[0]["household_name"] == "Main Cellar"

    created = client.post("/api/v1/household", json={"name": "Test Cellar"})
    assert created.status_code == 201
    assert created.json()["household_name"] == "Test Cellar"
    assert created.json()["role"] == "owner"

    session = client.get("/api/v1/session")
    assert session.status_code == 200
    assert session.json()["active_household_name"] == "Test Cellar"

    after = client.get("/api/v1/household/memberships")
    assert after.status_code == 200
    assert sorted(entry["household_name"] for entry in after.json()) == [
        "Main Cellar",
        "Test Cellar",
    ]

    switched = client.post(
        "/api/v1/household/switch", json={"household_id": before.json()[0]["household_id"]}
    )
    assert switched.status_code == 200
    assert switched.json()["household_name"] == "Main Cellar"


def test_household_deletion_requires_fallback_and_switches_session():
    client = TestClient(app)
    assert register(client).status_code == 201

    denied = client.delete("/api/v1/household")
    assert denied.status_code == 409

    created = client.post("/api/v1/household", json={"name": "Disposable Cellar"})
    assert created.status_code == 201
    created_household_id = created.json()["household_id"]

    listed = client.get("/api/v1/household/memberships")
    assert listed.status_code == 200
    fallback_household_id = next(
        entry["household_id"] for entry in listed.json() if entry["household_name"] == "Main Cellar"
    )

    deleted = client.delete("/api/v1/household")
    assert deleted.status_code == 204

    session = client.get("/api/v1/session")
    assert session.status_code == 200
    assert session.json()["active_household_name"] == "Main Cellar"
    assert session.json()["active_household_id"] == fallback_household_id

    memberships = client.get("/api/v1/household/memberships")
    assert memberships.status_code == 200
    assert all(entry["household_id"] != created_household_id for entry in memberships.json())


def test_household_preferences_persist_regional_gap_and_operational_snoozes():
    client = TestClient(app)
    assert client.get("/api/v1/household/regional-gap-settings").status_code == 401
    assert register(client).status_code == 201

    empty_settings = client.get("/api/v1/household/regional-gap-settings")
    assert empty_settings.status_code == 200
    assert empty_settings.json() == {
        "targets": [],
        "last_ai_suggestion": None,
        "profile_targets": {},
        "ai_suggestions": [],
        "updated_at": None,
    }

    suggestion = {
        "rationale": "Increase Burgundy exposure gradually.",
        "targets": [{"region": "Burgundy", "target_pct": 25}],
        "model": "gpt-5.4",
    }
    saved_settings = client.put(
        "/api/v1/household/regional-gap-settings",
        json={
            "targets": [
                {"region": "Bordeaux", "targetPct": 40},
                {"region": "Burgundy", "targetPct": 25},
            ],
            "last_ai_suggestion": suggestion,
            "profile_targets": {"balanced": [{"region": "Bordeaux", "targetPct": 40}]},
            "ai_suggestions": [suggestion],
        },
    )
    assert saved_settings.status_code == 200
    assert saved_settings.json()["targets"] == [
        {"region": "Bordeaux", "targetPct": 40},
        {"region": "Burgundy", "targetPct": 25},
    ]
    assert saved_settings.json()["last_ai_suggestion"] == suggestion
    assert saved_settings.json()["profile_targets"] == {
        "balanced": [{"region": "Bordeaux", "targetPct": 40}]
    }
    assert saved_settings.json()["ai_suggestions"] == [suggestion]
    assert saved_settings.json()["updated_at"] is not None

    snooze_payload = {
        "action_id": "refresh-value:barolo",
        "signature": "value-2026-07-17",
        "until": (datetime.now(UTC) + timedelta(days=14)).isoformat(),
    }
    created_snooze = client.post(
        "/api/v1/household/operational-action-snoozes", json=snooze_payload
    )
    assert created_snooze.status_code == 200
    assert created_snooze.json()["action_id"] == snooze_payload["action_id"]

    updated_snooze = client.post(
        "/api/v1/household/operational-action-snoozes",
        json={**snooze_payload, "signature": "value-2026-07-18"},
    )
    assert updated_snooze.status_code == 200
    listed_snoozes = client.get("/api/v1/household/operational-action-snoozes")
    assert listed_snoozes.status_code == 200
    assert listed_snoozes.json() == [
        {
            "action_id": snooze_payload["action_id"],
            "signature": "value-2026-07-18",
            "until": updated_snooze.json()["until"],
        }
    ]

    expired_snooze = client.post(
        "/api/v1/household/operational-action-snoozes",
        json={**snooze_payload, "action_id": "expired", "until": "2020-01-01T00:00:00Z"},
    )
    assert expired_snooze.status_code == 422


def test_operational_metrics_are_restricted_to_the_app_admin_and_sampled(monkeypatch):
    client = TestClient(app)
    assert client.get("/api/v1/admin/operations/overview").status_code == 401
    assert client.post("/api/v1/admin/operations/collect-now").status_code == 401
    assert register(client).status_code == 201

    with TestingSessionLocal() as db:
        user = db.scalar(select(User).where(User.email == "owner@example.com"))
        household = db.scalar(select(Household).where(Household.name == "Main Cellar"))
        assert user is not None
        assert household is not None
        db.add(
            Wine(
                household_id=household.id,
                created_by_user_id=user.id,
                name="Photographed Wine",
                photo_version="photo-version",
            )
        )
        db.add(
            AiAuditLog(
                household_id=household.id,
                user_id=user.id,
                entity_type="catalog",
                entity_id=household.id,
                feature="wine_name_search",
                model="gpt-5.4",
                outcome="success",
                estimated_cost_usd=Decimal("0.012345"),
            )
        )
        db.add_all(
            [
                UserActivityLog(
                    user_id=user.id,
                    household_id=household.id,
                    action="wine_updated",
                    created_at=datetime.now(UTC),
                ),
                UserActivityLog(
                    user_id=user.id,
                    household_id=household.id,
                    action="wine_updated",
                    created_at=datetime.now(UTC) - timedelta(minutes=16),
                ),
            ]
        )
        db.commit()

    overview = client.get("/api/v1/admin/operations/overview")
    assert overview.status_code == 200
    payload = overview.json()
    assert payload["system"]["host"]["cpu_percent"] >= 0
    assert payload["application"]["requests_total"] >= 1
    assert payload["business"]["users_total"] == 1
    assert payload["business"]["users_enabled"] == 1
    assert payload["business"]["households_total"] == 1
    assert payload["business"]["bottles_in_cellar"] == 0
    assert payload["business"]["bottles_to_collect"] == 0
    assert payload["business"]["bottles_in_future_deliveries"] == 0
    assert payload["business"]["tastings_total"] == 0
    assert payload["business"]["tastings_30d"] == 0
    assert payload["business"]["wishlist_items_total"] == 0
    assert payload["business"]["ai_requests_30d"] == 1
    assert payload["business"]["wine_name_searches_30d"] == 1
    assert payload["business"]["wine_name_search_cost_30d_usd"] == 0.012345
    assert payload["business"]["wine_photos_total"] == 1
    assert payload["business"]["label_recognitions_30d"] == 0
    assert payload["business"]["coownership_active"] == 0
    assert payload["business"]["coownership_pending"] == 0
    assert payload["openai"]["available"] is False
    assert isinstance(payload["active_alerts"], list)
    assert payload["history_retention_days"] == 14

    active_users = client.get("/api/v1/admin/operations/active-users")
    assert active_users.status_code == 200
    assert active_users.json()["count"] == 1
    assert active_users.json()["window_minutes"] == 15
    assert active_users.json()["last_activity_at"] is not None

    with TestingSessionLocal() as db:
        db.add(
            OperationalAlertState(
                metric="disk",
                severity="warning",
                opened_at=datetime.now(UTC),
                last_notified_at=None,
                last_value=87.4,
            )
        )
        db.commit()

    alert_payload = client.get("/api/v1/admin/operations/overview").json()
    disk_alert = next(
        alert for alert in alert_payload["active_alerts"] if alert["metric"] == "disk"
    )
    assert disk_alert["label"] == "Disco"
    assert disk_alert["value"] == 87.4
    assert disk_alert["severity"] == "warning"

    # Once a collector sample exists, opening the dashboard must not run the
    # aggregate business queries again.
    original_business_snapshot = operations_route.business_snapshot

    def unexpected_business_snapshot(_db):
        raise AssertionError("overview must use the persisted metric sample")

    monkeypatch.setattr(operations_route, "business_snapshot", unexpected_business_snapshot)
    persisted_overview = client.get("/api/v1/admin/operations/overview")
    assert persisted_overview.status_code == 200
    assert persisted_overview.json()["business"]["users_total"] == 1
    monkeypatch.setattr(operations_route, "business_snapshot", original_business_snapshot)

    history = client.get("/api/v1/admin/operations/history?hours=24")
    assert history.status_code == 200
    assert history.json()["hours"] == 24
    assert len(history.json()["samples"]) == 1

    default_history = client.get("/api/v1/admin/operations/history")
    assert default_history.status_code == 200
    assert default_history.json()["hours"] == 1

    fresh_system = {"host": {"cpu_percent": 33.0}}
    monkeypatch.setattr(operations_route, "system_snapshot", lambda: fresh_system)
    manual_collection = client.post("/api/v1/admin/operations/collect-now")
    assert manual_collection.status_code == 204
    refreshed_overview = client.get("/api/v1/admin/operations/overview")
    assert refreshed_overview.json()["system"] == fresh_system

    monkeypatch.setattr(settings, "operations_collector_token", "collector-test-token")
    rejected_collector = client.post("/api/v1/admin/operations/collect", json={"host": {}})
    assert rejected_collector.status_code == 401
    accepted_collector = client.post(
        "/api/v1/admin/operations/collect",
        headers={"X-Operations-Collector-Token": "collector-test-token"},
        json={"collected_at": "2026-07-17T00:00:00Z", "host": {"cpu_percent": 12.5}},
    )
    assert accepted_collector.status_code == 204
    assert len(client.get("/api/v1/admin/operations/history?hours=24").json()["samples"]) == 3


def test_app_admin_can_research_and_save_a_verified_vineyard(monkeypatch):
    client = TestClient(app)
    assert register(client).status_code == 201
    monkeypatch.setattr(settings, "openai_enable_gpt56", True)
    monkeypatch.setattr(settings, "openai_economy_model", "gpt-6-luna")

    with TestingSessionLocal() as db:
        user = db.scalar(select(User).where(User.email == "owner@example.com"))
        household = db.scalar(select(Household).where(Household.name == "Main Cellar"))
        assert user is not None
        assert household is not None
        wine = Wine(
            household_id=household.id,
            created_by_user_id=user.id,
            name="Château Citran",
            producer="Château Citran",
            vintage="2018",
            appellation="Haut-Médoc",
            region="Bordeaux",
        )
        db.add(wine)
        db.add(
            WineCatalogEntry(
                name=wine.name,
                producer=wine.producer,
                search_text=f"{wine.producer} {wine.name}".lower(),
            )
        )
        db.commit()
        wine_id = wine.id

    source_url = "https://commons.wikimedia.org/wiki/Category:Ch%C3%A2teau_Citran"
    web_source_url = "https://commons.wikimedia.org/wiki/Category:Château_Citran?utm_source=search"

    request_options = {}

    def fake_create_ai_response(*args, **kwargs):
        request_options.update(kwargs)
        return (
            OpenAIResponse(
                text=json.dumps(
                    {
                        "status": "found",
                        "vineyard_name": "Château Citran",
                        "locality": "Avensan, Gironda",
                        "country": "Francia",
                        "latitude": 45.0525,
                        "longitude": -0.7475,
                        "precision": "estate",
                        "source_url": source_url,
                        "source_title": "Category:Château Citran — Wikimedia Commons",
                        "notes": "Punto approssimativo riferito alla tenuta Château Citran.",
                    }
                ),
                usage=TokenUsage(input_tokens=100, output_tokens=50, total_tokens=150),
                web_sources=({"url": web_source_url, "title": "Château Citran"},),
                web_search_calls=1,
                requested_model="gpt-5.6-terra",
                model="gpt-5.6-terra",
                model_role="balanced",
            ),
            "application",
        )

    monkeypatch.setattr(operations_route, "create_ai_response", fake_create_ai_response)

    response = client.post(f"/api/v1/admin/operations/vineyards/{wine_id}/research?locale=it")

    assert response.status_code == 200
    assert request_options["model"] == "gpt-6-luna"
    assert request_options["reasoning_effort"] == "low"
    assert request_options["web_search_context_size"] == "low"
    assert request_options["max_output_tokens"] == 2048
    assert request_options["max_tool_calls"] == 1
    assert request_options["complexity"] == "low"
    assert response.json() == {
        "status": "found",
        "updated_wines": 1,
        "wine_id": str(wine_id),
        "vineyard_name": "Château Citran",
        "locality": "Avensan, Gironda",
        "country": "Francia",
        "latitude": 45.0525,
        "longitude": -0.7475,
        "precision": "estate",
        "source_url": source_url,
        "source_title": "Category:Château Citran — Wikimedia Commons",
        "notes": "Punto approssimativo riferito alla tenuta Château Citran.",
    }
    with TestingSessionLocal() as db:
        saved = db.get(Wine, wine_id)
        assert saved is not None
        assert saved.vineyard_latitude == 45.0525
        assert saved.vineyard_longitude == -0.7475
        assert saved.vineyard_source_url == source_url
        assert saved.vineyard_verified_at is not None

    queue = client.get("/api/v1/admin/operations/vineyards?q=citran")
    assert queue.status_code == 200
    assert queue.json()["precision_counts"] == {
        "vineyard": 0,
        "manual": 0,
        "estate": 1,
        "locality": 0,
        "appellation": 0,
    }


def test_app_admin_can_save_a_sourced_approximate_locality(monkeypatch):
    client = TestClient(app)
    assert register(client).status_code == 201
    monkeypatch.setattr(settings, "openai_enable_gpt56", True)

    with TestingSessionLocal() as db:
        user = db.scalar(select(User).where(User.email == "owner@example.com"))
        household = db.scalar(select(Household).where(Household.name == "Main Cellar"))
        assert user is not None
        assert household is not None
        wine = Wine(
            household_id=household.id,
            created_by_user_id=user.id,
            name="Soffocone",
            producer="Bibi Graetz",
            vintage="2022",
            region="Toscana",
            vineyard_not_found=True,
        )
        db.add(wine)
        db.add(
            WineCatalogEntry(
                name=wine.name,
                producer=wine.producer,
                search_text=f"{wine.producer} {wine.name}".lower(),
            )
        )
        db.commit()
        wine_id = wine.id

    source_url = (
        "https://www.bibigraetz.com/allegati_prod_dw/Soffocone%202022%20Tech%20Sheet%20-%20ENG.pdf"
    )

    def fake_create_ai_response(*args, **kwargs):
        return (
            OpenAIResponse(
                text=json.dumps(
                    {
                        "status": "found",
                        "vineyard_name": "Vincigliata",
                        "locality": "Fiesole",
                        "country": "Italia",
                        "latitude": 43.806,
                        "longitude": 11.293,
                        "precision": "locality",
                        "source_url": source_url,
                        "source_title": "Soffocone 2022 Technical Sheet",
                        "notes": (
                            "Origine documentata a Vincigliata; punto approssimativo "
                            "riferito alla zona di Fiesole."
                        ),
                    }
                ),
                usage=TokenUsage(input_tokens=100, output_tokens=50, total_tokens=150),
                web_sources=({"url": source_url, "title": "Soffocone 2022 Technical Sheet"},),
                web_search_calls=1,
                requested_model="gpt-5.6-terra",
                model="gpt-5.6-terra",
                model_role="balanced",
            ),
            "application",
        )

    monkeypatch.setattr(operations_route, "create_ai_response", fake_create_ai_response)

    retry_queue = client.get("/api/v1/admin/operations/vineyards?q=soffocone")
    assert retry_queue.status_code == 200
    assert retry_queue.json()["candidates"][0]["wine_id"] == str(wine_id)

    response = client.post(f"/api/v1/admin/operations/vineyards/{wine_id}/research?locale=it")

    assert response.status_code == 200
    assert response.json()["status"] == "found"
    assert response.json()["precision"] == "locality"
    with TestingSessionLocal() as db:
        saved = db.get(Wine, wine_id)
        assert saved is not None
        assert saved.vineyard_name == "Vincigliata"
        assert saved.vineyard_locality == "Fiesole"
        assert saved.vineyard_precision == "locality"
        assert saved.vineyard_not_found is False

    located_retry_queue = client.get("/api/v1/admin/operations/vineyards?q=soffocone")
    assert located_retry_queue.status_code == 200
    located_candidate = located_retry_queue.json()["candidates"][0]
    assert located_candidate["wine_id"] == str(wine_id)
    assert located_candidate["latitude"] == 43.806
    assert located_candidate["longitude"] == 11.293
    assert located_candidate["source_url"] == source_url

    invalid_manual_location = client.put(
        f"/api/v1/admin/operations/vineyards/{wine_id}/location",
        json={"latitude": 91, "longitude": 11.2945},
    )
    assert invalid_manual_location.status_code == 422

    manual_location = client.put(
        f"/api/v1/admin/operations/vineyards/{wine_id}/location",
        json={
            "latitude": 43.80512,
            "longitude": 11.29456,
            "vineyard_name": "Tenuta di Vincigliata",
            "locality": "Fiesole",
            "country": "Italia",
            "notes": "Punto verificato e impostato manualmente dall'amministratore.",
        },
    )
    assert manual_location.status_code == 200
    assert manual_location.json()["latitude"] == 43.80512
    assert manual_location.json()["longitude"] == 11.29456
    assert manual_location.json()["precision"] == "manual"
    assert manual_location.json()["source_url"] == ""
    with TestingSessionLocal() as db:
        saved = db.get(Wine, wine_id)
        assert saved is not None
    assert saved.vineyard_precision == "manual"
    assert saved.vineyard_latitude == 43.80512
    assert saved.vineyard_source_url == ""
    assert saved.vineyard_name == "Tenuta di Vincigliata"
    assert saved.vineyard_notes == "Punto verificato e impostato manualmente dall'amministratore."
    with TestingSessionLocal() as db:
        stored_wine = db.get(Wine, wine_id)
        assert stored_wine is not None
        catalog_entry = db.scalar(
            select(WineCatalogEntry).where(
                WineCatalogEntry.name == stored_wine.name,
                WineCatalogEntry.producer == stored_wine.producer,
            )
        )
        assert catalog_entry is not None
        db.delete(catalog_entry)
        db.commit()
        assert db.get(Wine, wine_id) is not None

    removed_catalog_queue = client.get("/api/v1/admin/operations/vineyards?q=citran")
    assert removed_catalog_queue.status_code == 200
    assert removed_catalog_queue.json()["candidates"] == []


def test_monitor_device_token_can_trigger_a_fresh_sample(monkeypatch):
    admin = TestClient(app)
    assert register(admin).status_code == 201
    created_token = admin.post("/api/v1/admin/operations/device-tokens")
    assert created_token.status_code == 201

    fresh_system = {"host": {"cpu_percent": 21.0}}
    monkeypatch.setattr(operations_route, "system_snapshot", lambda: fresh_system)
    monitor = TestClient(app)
    headers = {"Authorization": f"Bearer {created_token.json()['token']}"}

    collected = monitor.post("/api/v1/admin/operations/collect-now", headers=headers)
    assert collected.status_code == 204
    overview = monitor.get("/api/v1/admin/operations/overview", headers=headers)
    assert overview.status_code == 200
    assert overview.json()["system"] == fresh_system


def test_user_tags_can_be_defined_and_assigned_to_wines():
    client = TestClient(app)
    assert register(client).status_code == 201

    tag = client.post("/api/v1/tags", json={"name": "En Primeur", "color": "#8f2039"})
    assert tag.status_code == 201
    assert tag.json()["name"] == "En Primeur"
    assert tag.json()["color"] == "#8f2039"
    assert client.get("/api/v1/tags").json()[0]["name"] == "En Primeur"
    renamed = client.patch(
        f"/api/v1/tags/{tag.json()['id']}", json={"name": "Primeur", "color": "#245142"}
    )
    assert renamed.status_code == 200
    assert renamed.json()["name"] == "Primeur"

    created = client.post(
        "/api/v1/wines",
        json={
            "name": "Tagged Wine",
            "quantity": 1,
            "price": 20,
            "tags": ["Primeur"],
        },
    )
    assert created.status_code == 201
    assert created.json()["tags"] == ["Primeur"]

    wine_id = created.json()["id"]
    listed = client.get("/api/v1/wines")
    assert listed.status_code == 200
    assert listed.json()[0]["tags"] == ["Primeur"]

    updated = client.patch(f"/api/v1/wines/{wine_id}", json={"tags": ["Ready"]})
    assert updated.status_code == 200
    assert updated.json()["tags"] == ["Ready"]
    assert sorted(tag["name"] for tag in client.get("/api/v1/tags").json()) == ["Primeur", "Ready"]

    deleted = client.delete(f"/api/v1/tags/{tag.json()['id']}")
    assert deleted.status_code == 204


def test_invite_acceptance_and_viewer_permissions():
    owner = TestClient(app)
    member = TestClient(app)

    assert register(owner).status_code == 201
    renamed = owner.patch("/api/v1/household", json={"name": "Renamed Cellar"})
    assert renamed.status_code == 200
    assert renamed.json()["household_name"] == "Renamed Cellar"
    assert owner.get("/api/v1/session").json()["active_household_name"] == "Renamed Cellar"

    invite = owner.post(
        "/api/v1/household/invites", json={"email": "viewer@example.com", "role": "viewer"}
    )
    assert invite.status_code == 201
    invite_id = invite.json()["id"]
    invite_token = invite.json()["invite_token"]
    assert invite_token

    invites = owner.get("/api/v1/household/invites")
    assert invites.status_code == 200
    assert invites.json()[0]["email"] == "viewer@example.com"

    members_before = owner.get("/api/v1/household/members")
    assert members_before.status_code == 200
    assert [member_data["email"] for member_data in members_before.json()] == ["owner@example.com"]

    registered_viewer = register(member, email="viewer@example.com", password="strong-password-2")
    assert registered_viewer.status_code == 201
    assert registered_viewer.json()["pending_approval"] is True
    pending_viewers = owner.get("/api/v1/auth/pending-users")
    viewer_user = next(
        user for user in pending_viewers.json() if user["email"] == "viewer@example.com"
    )
    assert owner.post(f"/api/v1/auth/pending-users/{viewer_user['id']}/approve").status_code == 200
    assert (
        member.post(
            "/api/v1/auth/login",
            json={"email": "viewer@example.com", "password": "strong-password-2"},
        ).status_code
        == 200
    )
    redeem_code = create_redeem_code(owner, email="viewer@example.com")
    assert member.post("/api/v1/billing/redeem", json={"code": redeem_code}).status_code == 200
    received_invites = member.get("/api/v1/household/invites/received")
    assert received_invites.status_code == 200
    assert received_invites.json()[0]["household_name"] == "Renamed Cellar"
    invite_center = member.get("/api/v1/notifications/center")
    assert invite_center.status_code == 200
    invite_item = next(
        item for item in invite_center.json()["items"] if item["source"] == "household_invite"
    )
    assert invite_item["category"] == "action"
    assert invite_item["state"] == "pending"
    assert invite_center.json()["counts"]["actionable"] >= 1
    assert invite_center.json()["counts"]["unread"] >= 1
    accepted = member.post(f"/api/v1/household/invites/{invite_id}/accept")
    assert accepted.status_code == 200
    assert accepted.json()["role"] == "viewer"
    invited_membership_id = accepted.json()["membership_id"]
    owner_updates = owner.get("/api/v1/notifications/center")
    assert any(
        item["kind"] == "household_invite_accepted" and item["category"] == "update"
        for item in owner_updates.json()["items"]
    )

    members_after = owner.get("/api/v1/household/members")
    assert members_after.status_code == 200
    assert sorted(member_data["email"] for member_data in members_after.json()) == [
        "owner@example.com",
        "viewer@example.com",
    ]

    private_wine = owner.post(
        "/api/v1/wines", json={"name": "Private Wine", "quantity": 1, "price": 50}
    )
    assert private_wine.status_code == 201
    owner_wine = owner.post(
        "/api/v1/wines",
        json={
            "name": "Shared Wine",
            "quantity": 6,
            "price": 20,
            "owners": [
                {"name": "Cellar Owner", "email": "owner@example.com", "share_pct": 50},
                {"name": "Viewer", "email": "viewer@example.com", "share_pct": 50},
            ],
        },
    )
    assert owner_wine.status_code == 201
    owner_wine_id = owner_wine.json()["id"]
    eligible_recipients = owner.get(f"/api/v1/wines/{owner_wine_id}/share-offer-recipients")
    assert eligible_recipients.status_code == 200
    assert eligible_recipients.json() == [
        {"email": "viewer@example.com", "display_name": "Viewer", "share_pct": "50.0"}
    ]
    share_offer = owner.post(
        f"/api/v1/wines/{owner_wine_id}/share-offers",
        json={
            "email": "viewer@example.com",
            "share_pct": 50,
            "message": "You own this allocation too.",
        },
    )
    assert share_offer.status_code == 201
    assert share_offer.json()["recipient_email"] == "viewer@example.com"
    outgoing_offers = owner.get(f"/api/v1/wines/{owner_wine_id}/share-offers")
    assert outgoing_offers.status_code == 200
    assert len(outgoing_offers.json()) == 1
    cancelled_offer = owner.delete(f"/api/v1/wines/share-offers/{outgoing_offers.json()[0]['id']}")
    assert cancelled_offer.status_code == 200
    assert cancelled_offer.json()["status"] == "cancelled"
    reopened_recipients = owner.get(f"/api/v1/wines/{owner_wine_id}/share-offer-recipients").json()
    assert len(reopened_recipients) == 1
    assert reopened_recipients[0]["email"] == "viewer@example.com"
    assert reopened_recipients[0]["share_pct"] == "50.0"
    share_offer = owner.post(
        f"/api/v1/wines/{owner_wine_id}/share-offers",
        json={
            "email": "viewer@example.com",
            "share_pct": 50,
            "message": "You own this allocation too.",
        },
    )
    assert share_offer.status_code == 201
    assert owner.get(f"/api/v1/wines/{owner_wine_id}/share-offer-recipients").json() == []
    assert owner.patch(f"/api/v1/wines/{owner_wine_id}", json={"quantity": 5}).status_code == 200

    offers = member.get("/api/v1/wines/share-offers")
    assert offers.status_code == 200
    assert offers.json()[0]["wine_name"] == "Shared Wine"
    share_center = member.get("/api/v1/notifications/center")
    share_item = next(
        item for item in share_center.json()["items"] if item["source"] == "share_offer"
    )
    assert share_item["resource_id"] == offers.json()[0]["id"]
    assert share_item["action_kind"] == "decide_share_offer"
    assert share_center.json()["counts"]["unread"] >= 1
    accepted_offer = member.post(f"/api/v1/wines/share-offers/{offers.json()[0]['id']}/accept")
    assert accepted_offer.status_code == 200
    assert accepted_offer.json()["quantity"] == 5
    assert accepted_offer.json()["owner_share_pct"] == "50.00"
    assert sorted(owner["email"] for owner in accepted_offer.json()["owners"]) == [
        "owner@example.com",
        "viewer@example.com",
    ]
    viewer_owner = next(
        owner for owner in accepted_offer.json()["owners"] if owner["email"] == "viewer@example.com"
    )
    assert viewer_owner["share_pct"] == 50.0
    owner_share_updates = owner.get("/api/v1/notifications/center")
    assert any(
        item["kind"] == "share_offer_response" and item["category"] == "update"
        for item in owner_share_updates.json()["items"]
    )
    assert (
        member.get(f"/api/v1/wines/{accepted_offer.json()['id']}/share-offer-recipients").json()
        == []
    )
    returned_share = member.post(
        f"/api/v1/wines/{accepted_offer.json()['id']}/share-offers",
        json={"email": "owner@example.com", "share_pct": 50},
    )
    assert returned_share.status_code == 400
    personal_list = member.get("/api/v1/wines")
    assert personal_list.status_code == 200
    assert [wine["name"] for wine in personal_list.json()] == ["Shared Wine"]
    assert personal_list.json()[0]["quantity"] == 5
    agreement_created_after_share = owner.post(
        f"/api/v1/co-ownership-agreements/wines/{owner_wine_id}",
        json={
            "participants": [
                {"name": "Cellar Owner", "email": "owner@example.com", "share_pct": 50},
                {"name": "Viewer", "email": "viewer@example.com", "share_pct": 50},
            ],
        },
    )
    assert agreement_created_after_share.status_code == 201
    recipient_agreements = member.get(
        f"/api/v1/co-ownership-agreements/wines/{accepted_offer.json()['id']}"
    )
    assert recipient_agreements.status_code == 200
    assert [item["id"] for item in recipient_agreements.json()] == [
        agreement_created_after_share.json()["id"]
    ]
    accepted_outgoing = owner.get(f"/api/v1/wines/{owner_wine_id}/share-offers")
    assert accepted_outgoing.status_code == 200
    assert accepted_outgoing.json()[0]["status"] == "accepted"
    revocation = owner.post(
        f"/api/v1/wines/share-offers/{accepted_outgoing.json()[0]['id']}/revoke"
    )
    assert revocation.status_code == 200
    assert revocation.json()["status"] == "revocation_pending"
    revocation_notifications = member.get("/api/v1/notifications")
    revocation_notification = next(
        item for item in revocation_notifications.json() if item["kind"] == "share_revocation"
    )
    assert revocation_notification["title"] == "Rimozione richiesta: Shared Wine"
    assert "owner@example.com" in revocation_notification["message"]
    assert "Shared Wine" in revocation_notification["message"]
    assert "50.00% di 5 bottiglie" in revocation_notification["message"]
    approved_revocation = member.post(
        f"/api/v1/wines/share-offers/{accepted_outgoing.json()[0]['id']}/revocation/approve"
    )
    assert approved_revocation.status_code == 200
    assert approved_revocation.json()["status"] == "revoked"
    assert member.get("/api/v1/wines").json() == []
    revocation_result = next(
        item
        for item in owner.get("/api/v1/notifications").json()
        if item["kind"] == "share_revocation_result"
    )
    assert revocation_result["title"] == "Revoca comproprietà: Shared Wine"
    assert "approvato" in revocation_result["message"]
    reopened_after_revocation = owner.get(
        f"/api/v1/wines/{owner_wine_id}/share-offer-recipients"
    ).json()
    assert len(reopened_after_revocation) == 1
    assert reopened_after_revocation[0]["email"] == "viewer@example.com"
    assert reopened_after_revocation[0]["share_pct"] == "50.0"

    member_households = member.get("/api/v1/household/memberships")
    assert member_households.status_code == 200
    shared_household = next(item for item in member_households.json() if item["role"] == "viewer")
    assert shared_household["household_name"] == "Renamed Cellar"
    assert invited_membership_id

    switched = member.post(
        "/api/v1/household/switch", json={"household_id": shared_household["household_id"]}
    )
    assert switched.status_code == 200
    viewer_rename = member.patch("/api/v1/household", json={"name": "Viewer Rename"})
    assert viewer_rename.status_code == 403

    viewer_list = member.get("/api/v1/wines")
    assert viewer_list.status_code == 200
    assert [wine["name"] for wine in viewer_list.json()] == ["Shared Wine"]
    assert viewer_list.json()[0]["quantity"] == 5

    visibility_update = owner.patch(
        f"/api/v1/household/members/{invited_membership_id}",
        json={"visibility_scope": "all"},
    )
    assert visibility_update.status_code == 200
    assert visibility_update.json()["visibility_scope"] == "all"
    full_viewer_list = member.get("/api/v1/wines")
    assert full_viewer_list.status_code == 200
    assert [wine["name"] for wine in full_viewer_list.json()] == ["Private Wine", "Shared Wine"]

    viewer_create = member.post(
        "/api/v1/wines", json={"name": "Blocked Wine", "quantity": 1, "price": 20}
    )
    assert viewer_create.status_code == 403

    promoted = owner.patch(
        f"/api/v1/household/members/{invited_membership_id}", json={"role": "member"}
    )
    assert promoted.status_code == 200
    assert promoted.json()["role"] == "member"

    assert member.post("/api/v1/auth/logout").status_code == 204
    assert (
        member.post(
            "/api/v1/auth/login",
            json={"email": "viewer@example.com", "password": "strong-password-2"},
        ).status_code
        == 200
    )
    shared_household = next(
        item
        for item in member.get("/api/v1/household/memberships").json()
        if item["role"] == "member"
    )
    assert (
        member.post(
            "/api/v1/household/switch", json={"household_id": shared_household["household_id"]}
        ).status_code
        == 200
    )
    member_create = member.post(
        "/api/v1/wines", json={"name": "Allowed Wine", "quantity": 1, "price": 30}
    )
    assert member_create.status_code == 201

    viewer_members = member.get("/api/v1/household/members")
    assert viewer_members.status_code == 200

    removed = owner.delete(f"/api/v1/household/members/{invited_membership_id}")
    assert removed.status_code == 204
    members_after_remove = owner.get("/api/v1/household/members")
    assert [member_data["email"] for member_data in members_after_remove.json()] == [
        "owner@example.com"
    ]

    revoked = owner.delete(f"/api/v1/household/invites/{invite_id}")
    assert revoked.status_code == 204
    assert owner.get("/api/v1/household/invites").json() == []


def test_legacy_import_scopes_wines_and_wishlist_to_household():
    client = TestClient(app)
    assert register(client).status_code == 201
    legacy_payload = {
        "wines": [
            {
                "id": str(uuid.uuid4()),
                "name": "Imported Wine",
                "producer": "Legacy Producer",
                "vintage": "2020",
                "quantity": 2,
                "format": "Bottle (750ml)",
                "type": "Red",
                "region": "Bordeaux",
                "price": 42,
                "current_value": 50,
                "tags": ["Imported"],
                "scores": [{"critic": "Test", "score": "95/100", "note": "Good"}],
            },
        ],
        "wishlist": [
            {
                "id": str(uuid.uuid4()),
                "name": "Wanted Wine",
                "producer": "Wishlist Producer",
                "target_price": 30,
                "priority": "High",
                "purpose": "Drink",
                "ai_strategy": '{"signal":"Buon prezzo","reason":"Sotto mercato.","price_assessment":"Target interessante.","market_price_low":40,"market_price_high":50,"market_price_currency":"CHF"}',
                "ai_purpose_advice": '{"recommended_purpose":"Cellar","signal":"Da cantina","reason":"Annata giovane.","confidence":"medium"}',
            },
        ],
    }

    preview = client.post("/api/v1/imports/legacy-json/preview", json=legacy_payload)
    assert preview.status_code == 200
    assert preview.json()["wine_new"] == 1
    assert preview.json()["wishlist_new"] == 1

    imported = client.post("/api/v1/imports/legacy-json", json=legacy_payload)
    assert imported.status_code == 200
    assert imported.json()["wines_imported"] == 1
    assert imported.json()["wishlist_imported"] == 1

    duplicate_preview = client.post("/api/v1/imports/legacy-json/preview", json=legacy_payload)
    assert duplicate_preview.json()["wine_duplicates"] == 1
    assert duplicate_preview.json()["wishlist_duplicates"] == 1

    skipped = client.post("/api/v1/imports/legacy-json?mode=skip_duplicates", json=legacy_payload)
    assert skipped.status_code == 200
    assert skipped.json()["wines_skipped"] == 1
    assert skipped.json()["wishlist_skipped"] == 1

    wines = client.get("/api/v1/wines")
    assert wines.status_code == 200
    assert wines.json()[0]["name"] == "Imported Wine"
    assert wines.json()[0]["tags"] == ["Imported"]
    assert wines.json()[0]["scores"][0]["critic"] == "Test"

    wishlist_lists = client.get("/api/v1/wishlist/lists")
    assert wishlist_lists.status_code == 200
    imported_list = next(item for item in wishlist_lists.json() if item["item_count"] == 1)
    wishlist = client.get(f"/api/v1/wishlist?wishlist_list_id={imported_list['id']}")
    assert wishlist.status_code == 200
    assert wishlist.json()[0]["name"] == "Wanted Wine"
    assert wishlist.json()[0]["priority"] == "High"
    assert (
        wishlist.json()[0]["ai_strategy"]
        == "Buon prezzo. Sotto mercato. Target interessante. Fascia mercato stimata: CHF 40-50."
    )
    assert (
        wishlist.json()[0]["ai_purpose_advice"]
        == "Scopo consigliato: Cellar. Da cantina. Annata giovane. Confidenza: medium."
    )

    wishlist_id = wishlist.json()[0]["id"]
    converted = client.post(f"/api/v1/wishlist/{wishlist_id}/convert", json={"quantity": 3})
    assert converted.status_code == 201
    assert converted.json()["wine_id"]
    assert client.get("/api/v1/wishlist").json() == []
    assert sorted(wine["name"] for wine in client.get("/api/v1/wines").json()) == [
        "Imported Wine",
        "Wanted Wine",
    ]
    assert (
        next(wine for wine in client.get("/api/v1/wines").json() if wine["name"] == "Wanted Wine")[
            "quantity"
        ]
        == 3
    )

    exported = client.get("/api/v1/imports/export-json")
    assert exported.status_code == 200
    assert exported.json()["schema"] == "winecellarmulti.export.v2"
    assert [wine["name"] for wine in exported.json()["wines"]] == ["Imported Wine", "Wanted Wine"]

    replacement_payload = {
        "wines": [
            {"id": str(uuid.uuid4()), "name": "Replacement Wine", "quantity": 1, "price": 10}
        ],
        "wishlist": [],
    }
    replaced = client.post("/api/v1/imports/legacy-json?mode=replace_all", json=replacement_payload)
    assert replaced.status_code == 200
    assert replaced.json()["wines_deleted"] == 2
    assert [wine["name"] for wine in client.get("/api/v1/wines").json()] == ["Replacement Wine"]

    emptied = client.delete("/api/v1/imports/cellar")
    assert emptied.status_code == 200
    assert emptied.json()["wines_deleted"] == 1
    assert client.get("/api/v1/wines").json() == []


def test_vinaris_export_roundtrip_uses_selected_blocks():
    client = TestClient(app)
    assert register(client).status_code == 201

    created_wine = client.post(
        "/api/v1/wines",
        json={
            "name": "Roundtrip Wine",
            "rating": 4.5,
            "producer": "Roundtrip Producer",
            "vintage": "2019",
            "quantity": 3,
            "price": 33,
            "currency": "CHF",
            "status": "Delivered",
            "tags": ["Roundtrip"],
        },
    )
    assert created_wine.status_code == 201

    created_wishlist = client.post(
        "/api/v1/wishlist",
        json={
            "name": "Roundtrip Wishlist",
            "producer": "Wishlist Producer",
            "target_price": 55,
            "currency": "CHF",
            "priority": "High",
            "purpose": "Drink",
        },
    )
    assert created_wishlist.status_code == 201
    consumed = client.post(
        f"/api/v1/wines/{created_wine.json()['id']}/consume",
        json={
            "consumed_at": "2026-06-03",
            "note": "Saved in backup history",
            "tasting_rating": 6,
        },
    )
    assert consumed.status_code == 200
    assert consumed.json()["quantity"] == 2
    assert len(consumed.json()["tasting_history"]) == 1
    sale = client.post(
        "/api/v1/sales",
        json={
            "wine_id": created_wine.json()["id"],
            "quantity": 1,
            "unit_sale_price": 44,
            "sold_at": "2026-06-04",
        },
    )
    assert sale.status_code == 201

    exported = client.get(
        "/api/v1/imports/export-json?include_members=false&include_invites=false&include_share_offers=false&include_tags=false&include_ai_audit=false",
    )
    assert exported.status_code == 200
    export_payload = exported.json()
    assert export_payload["schema"] == "winecellarmulti.export.v2"
    assert export_payload["included_blocks"] == ["wines", "sales", "wishlist"]
    assert export_payload["wines"][0]["tasting_history"][0]["note"] == "Saved in backup history"
    assert len(export_payload["sales"]) == 1

    preview = client.post("/api/v1/imports/json/preview", json=export_payload)
    assert preview.status_code == 200
    assert preview.json()["format"] == "vinaris"
    assert preview.json()["included_blocks"] == ["wines", "sales", "wishlist"]
    assert preview.json()["wines_total"] == 1
    assert preview.json()["wishlist_total"] == 1

    emptied = client.delete("/api/v1/imports/cellar")
    assert emptied.status_code == 200

    imported = client.post("/api/v1/imports/json?mode=replace_all", json=export_payload)
    assert imported.status_code == 200
    assert imported.json()["wines_imported"] == 1
    assert imported.json()["wishlist_imported"] == 1
    assert imported.json()["sales_imported"] == 1
    assert imported.json()["members_imported"] == 0
    assert imported.json()["user_tags_imported"] == 0

    wines = client.get("/api/v1/wines")
    assert wines.status_code == 200
    assert [wine["name"] for wine in wines.json()] == ["Roundtrip Wine"]
    restored_wine = client.get(f"/api/v1/wines/{wines.json()[0]['id']}")
    assert restored_wine.status_code == 200
    assert restored_wine.json()["tasting_history"][0]["note"] == "Saved in backup history"
    assert restored_wine.json()["rating"] == 4.5

    wishlist_lists = client.get("/api/v1/wishlist/lists")
    assert wishlist_lists.status_code == 200
    imported_list = next(item for item in wishlist_lists.json() if item["item_count"] == 1)
    wishlist = client.get(f"/api/v1/wishlist?wishlist_list_id={imported_list['id']}")
    assert wishlist.status_code == 200
    assert [item["name"] for item in wishlist.json()] == ["Roundtrip Wishlist"]


def test_vinaris_import_from_other_household_reassigns_conflicting_ids():
    source = TestClient(app)
    target = TestClient(app)
    assert register(source, email="source@example.com").status_code == 201
    assert register(target, email="target@example.com").status_code == 201
    pending_users = source.get("/api/v1/auth/pending-users")
    assert pending_users.status_code == 200
    target_user = next(
        user for user in pending_users.json() if user["email"] == "target@example.com"
    )
    assert source.post(f"/api/v1/auth/pending-users/{target_user['id']}/approve").status_code == 200
    target_login = target.post(
        "/api/v1/auth/login", json={"email": "target@example.com", "password": "strong-password-1"}
    )
    assert target_login.status_code == 200
    target_session = target.get("/api/v1/session").json()
    with TestingSessionLocal() as db:
        db.add(
            UserEntitlement(
                user_id=uuid.UUID(target_session["user_id"]),
                source="test",
                valid_from=datetime.now(UTC),
                valid_until=datetime.now(UTC) + timedelta(days=30),
            ),
        )
        db.commit()

    created_wine = source.post(
        "/api/v1/wines",
        json={
            "name": "Shared Export Wine",
            "producer": "Source Producer",
            "quantity": 1,
            "price": 42,
            "currency": "CHF",
        },
    )
    assert created_wine.status_code == 201
    source_session = source.get("/api/v1/session").json()
    source_wine_id = uuid.UUID(created_wine.json()["id"])
    audit_id = uuid.uuid4()

    with TestingSessionLocal() as db:
        db.add(
            AiAuditLog(
                id=audit_id,
                household_id=uuid.UUID(source_session["active_household_id"]),
                user_id=uuid.UUID(source_session["user_id"]),
                entity_type="wine",
                entity_id=source_wine_id,
                feature="ai_value",
                model="gpt-5.4-mini",
                outcome="success",
                summary="Imported from source household",
                sources=[],
                input_tokens=10,
                cached_input_tokens=0,
                output_tokens=5,
                total_tokens=15,
                estimated_cost_usd=Decimal("0.001000"),
                created_at=datetime.now(UTC),
            ),
        )
        db.commit()

    exported = source.get(
        "/api/v1/imports/export-json?include_members=false&include_invites=false&include_share_offers=false&include_tags=false",
    )
    assert exported.status_code == 200
    export_payload = exported.json()
    assert "ai_audit" in export_payload["included_blocks"]

    preview = target.post("/api/v1/imports/json/preview", json=export_payload)
    assert preview.status_code == 200
    assert preview.json()["format"] == "vinaris"

    imported = target.post(
        "/api/v1/imports/json?mode=skip_duplicates",
        json={
            **export_payload,
            "import_blocks": ["wines", "wishlist", "user_tags", "ai_audit"],
        },
    )
    assert imported.status_code == 200
    assert imported.json()["wines_imported"] == 1
    assert imported.json()["ai_audit_imported"] == 1
    assert imported.json()["members_imported"] == 0

    with TestingSessionLocal() as db:
        target_household_id = uuid.UUID(target.get("/api/v1/session").json()["active_household_id"])
        memberships = list(
            db.query(Membership).filter(Membership.household_id == target_household_id).all()
        )
        assert len(memberships) == 1


def test_ai_generation_requires_configured_openai_key(monkeypatch):
    monkeypatch.setattr(settings, "openai_api_key", "")
    client = TestClient(app)
    assert register(client).status_code == 201
    created = client.post("/api/v1/wines", json={"name": "AI Wine", "quantity": 1, "price": 20})
    assert created.status_code == 201

    audit = client.get("/api/v1/ai/audit")
    assert audit.status_code == 200
    assert audit.json() == []
    usage = client.get("/api/v1/ai/usage")
    assert usage.status_code == 200
    assert usage.json()["all_time"]["requests"] == 0
    assert usage.json()["all_time"]["estimated_cost_usd"] == "0.000000"

    settings_response = client.get("/api/v1/ai/settings")
    assert settings_response.status_code == 200
    assert settings_response.json()["has_openai_api_key"] is False
    assert "gpt-5.5" in settings_response.json()["model_options"]
    assert settings_response.json()["pairing_model"] == "gpt-5.4"
    assert settings_response.json()["model_advisor_enabled"] is False

    updated_settings = client.patch(
        "/api/v1/ai/settings",
        json={
            "openai_api_key": "sk-test",
            "ai_notes_model": "gpt-5.5",
            "pairing_model": "gpt-5.5",
            "model_advisor_enabled": True,
        },
    )
    assert updated_settings.status_code == 200
    assert updated_settings.json()["has_openai_api_key"] is True
    assert updated_settings.json()["ai_notes_model"] == "gpt-5.5"
    assert updated_settings.json()["pairing_model"] == "gpt-5.5"
    assert updated_settings.json()["model_advisor_enabled"] is True
    with TestingSessionLocal() as db:
        stored_settings = db.get(
            UserAiSettings, uuid.UUID(client.get("/api/v1/session").json()["user_id"])
        )
        assert stored_settings is not None
        assert stored_settings.openai_api_key.startswith("enc:v1:")
        assert "sk-test" not in stored_settings.openai_api_key

    cleared_settings = client.patch("/api/v1/ai/settings", json={"openai_api_key": ""})
    assert cleared_settings.status_code == 200
    assert cleared_settings.json()["has_openai_api_key"] is False

    generated = client.post(f"/api/v1/ai/wines/{created.json()['id']}/notes")
    assert generated.status_code == 503
    assert generated.json()["detail"] == "No AI provider configured"


def test_verified_ai_notes_are_reused_across_independent_cellars_without_provider_call(
    monkeypatch,
):
    from app.api.routes import ai as ai_routes

    first_client = TestClient(app)
    assert register(first_client, email="first@example.com").status_code == 201
    assert (
        first_client.patch("/api/v1/ai/settings", json={"openai_api_key": "sk-test"}).status_code
        == 200
    )
    first_wine = first_client.post(
        "/api/v1/wines",
        json={
            "name": "Ferrari Perlé",
            "producer": "Ferrari Trento",
            "vintage": "2018",
            "quantity": 1,
        },
    )
    assert first_wine.status_code == 201
    provider_calls = 0

    def first_response(*args, **kwargs):
        nonlocal provider_calls
        provider_calls += 1
        return OpenAIResponse(
            text="Metodo classico di montagna, elegante e adatto alla cantina.",
            model="gpt-5.5",
            usage=TokenUsage(input_tokens=100, output_tokens=20, total_tokens=120),
        )

    monkeypatch.setattr(ai_routes, "create_response", first_response)
    generated = first_client.post(
        f"/api/v1/ai/wines/{first_wine.json()['id']}/notes",
        json={"locale": "it"},
    )
    assert generated.status_code == 200
    assert provider_calls == 1

    # Simulate deployment over existing AI-enriched rows: the first lookup must
    # promote only audited public AI fields into the new central store.
    from app.models import SharedWineFact, SharedWineIdentity

    with TestingSessionLocal() as db:
        db.query(SharedWineFact).delete()
        db.query(SharedWineIdentity).delete()
        db.commit()

    second_client = TestClient(app)
    assert register(second_client, email="second@example.com").status_code == 201
    pending_users = first_client.get("/api/v1/auth/pending-users")
    second_user = next(
        user for user in pending_users.json() if user["email"] == "second@example.com"
    )
    assert (
        first_client.post(f"/api/v1/auth/pending-users/{second_user['id']}/approve").status_code
        == 200
    )
    assert (
        first_client.patch(
            f"/api/v1/auth/users/{second_user['id']}", json={"is_app_admin": True}
        ).status_code
        == 200
    )
    assert (
        second_client.post(
            "/api/v1/auth/login",
            json={"email": "second@example.com", "password": "strong-password-1"},
        ).status_code
        == 200
    )
    second_wine = second_client.post(
        "/api/v1/wines",
        json={
            "name": "Ferrari Perle",
            "producer": "Ferrari Trento",
            "vintage": "2018",
            "quantity": 2,
        },
    )
    assert second_wine.status_code == 201
    assert second_wine.json()["ai_notes"] == generated.json()["ai_notes"]
    assert second_wine.json()["shared_data_features"] == ["notes"]

    monkeypatch.setattr(
        ai_routes,
        "create_response",
        lambda *args, **kwargs: (_ for _ in ()).throw(
            AssertionError("shared data must not call the AI provider")
        ),
    )
    reused = second_client.post(
        f"/api/v1/ai/wines/{second_wine.json()['id']}/notes",
        json={"locale": "it"},
    )
    assert reused.status_code == 200
    assert provider_calls == 1
    audit = second_client.get("/api/v1/ai/audit")
    assert audit.status_code == 200
    assert audit.json()[0]["feature"] == "shared_notes"
    assert audit.json()[0]["estimated_cost_usd"] == "0.000000"


def test_shared_wine_data_scopes_drink_window_by_format_and_expires_market_value():
    from app.services.shared_wine_data import get_shared_fact, publish_shared_fact

    standard = Wine(
        name="Testamatta",
        producer="Bibi Graetz",
        vintage="2021",
        format="75 cl",
        currency="CHF",
    )
    magnum = Wine(
        name="Testamatta",
        producer="Bibi Graetz",
        vintage="2021",
        format="Magnum",
        currency="CHF",
    )
    with TestingSessionLocal() as db:
        publish_shared_fact(
            db,
            standard,
            "drink_window",
            {
                "drink_from": 2026,
                "drink_peak_from": 2029,
                "drink_peak_to": 2036,
                "drink_to": 2040,
                "notes": "Finestra prudente.",
            },
            locale="it",
        )
        value_fact = publish_shared_fact(
            db,
            standard,
            "value",
            {"current_value": "95.00", "currency": "CHF", "notes": "Mercato svizzero."},
            locale="it",
        )
        assert value_fact is not None
        db.commit()

        assert get_shared_fact(db, standard, "drink_window", locale="it") is not None
        assert get_shared_fact(db, magnum, "drink_window", locale="it") is None
        value_fact.expires_at = datetime.now(UTC) - timedelta(seconds=1)
        db.commit()
        assert get_shared_fact(db, standard, "value", locale="it") is None


def test_legacy_full_enrichment_drink_window_is_reused_in_another_cellar():
    client = TestClient(app)
    assert register(client).status_code == 201
    source = client.post(
        "/api/v1/wines",
        json={
            "name": "Le C des Carmes Haut-Brion",
            "producer": "Chateau Les Carmes Haut-Brion",
            "vintage": "2022",
            "format": "Bottiglia (750ml)",
            "quantity": 1,
        },
    )
    assert source.status_code == 201
    session = client.get("/api/v1/session").json()
    with TestingSessionLocal() as db:
        wine = db.get(Wine, uuid.UUID(source.json()["id"]))
        assert wine is not None
        wine.drink_from = 2025
        wine.drink_peak_from = 2028
        wine.drink_peak_to = 2033
        wine.drink_to = 2037
        wine.drink_window_notes = "Finestra di beva già stimata dall'AI."
        db.add(
            AiAuditLog(
                household_id=wine.household_id,
                user_id=uuid.UUID(session["user_id"]),
                entity_type="wine",
                entity_id=wine.id,
                feature="wine_full_enrichment",
                summary="CHF 68.00; drink 2025-2037; 2 grapes; scheda completa.",
            )
        )
        db.commit()

    assert client.post("/api/v1/household", json={"name": "Restaurant cellar"}).status_code == 201
    reused = client.post(
        "/api/v1/wines",
        json={
            "name": "Le C des Carmes Haut-Brion",
            "producer": "Chateau Les Carmes Haut-Brion",
            "vintage": "2022",
            "format": "750ml",
            "quantity": 10,
        },
    )
    assert reused.status_code == 201
    assert reused.json()["drink_from"] == 2025
    assert reused.json()["drink_peak_from"] == 2028
    assert reused.json()["drink_peak_to"] == 2033
    assert reused.json()["drink_to"] == 2037
    assert "drink_window" in reused.json()["shared_data_features"]
    with TestingSessionLocal() as db:
        restaurant_wine = db.get(Wine, uuid.UUID(reused.json()["id"]))
        assert restaurant_wine is not None
        restaurant_wine.drink_from = None
        restaurant_wine.drink_peak_from = None
        restaurant_wine.drink_peak_to = None
        restaurant_wine.drink_to = None
        restaurant_wine.drink_window_notes = ""
        db.commit()

    repaired = client.get(f"/api/v1/wines/{reused.json()['id']}")
    assert repaired.status_code == 200
    assert repaired.json()["drink_from"] == 2025
    assert repaired.json()["drink_to"] == 2037


def test_ai_pack_usage_applies_markup_for_end_users(monkeypatch):
    from app.api.routes import ai as ai_routes

    client = TestClient(app)
    assert register(client).status_code == 201
    session = client.get("/api/v1/session").json()
    with TestingSessionLocal() as db:
        current_user = db.get(User, uuid.UUID(session["user_id"]))
        assert current_user is not None
        current_user.is_app_admin = False
        db.add(
            UserEntitlement(
                user_id=current_user.id,
                source="test",
                valid_from=datetime.now(UTC),
                valid_until=datetime.now(UTC) + timedelta(days=30),
            ),
        )
        db.add(
            UserAiCreditTransaction(
                user_id=current_user.id,
                amount_usd=Decimal("5.000000"),
                source="purchase",
                note="Seed AI budget",
            ),
        )
        db.commit()

    created = client.post("/api/v1/wines", json={"name": "AI Wine", "quantity": 1, "price": 20})
    assert created.status_code == 201
    assert client.patch("/api/v1/ai/settings", json={"provider_mode": "credits"}).status_code == 200

    monkeypatch.setattr(settings, "openai_api_key", "sk-app-test")
    monkeypatch.setattr(settings, "ai_pack_markup_percent", "20")

    def fake_create_response(*args, **kwargs):
        return OpenAIResponse(
            text="Structured cellar note.",
            usage=TokenUsage(input_tokens=1000, output_tokens=500, total_tokens=1500),
        )

    monkeypatch.setattr(ai_routes, "create_response", fake_create_response)

    generated = client.post(f"/api/v1/ai/wines/{created.json()['id']}/notes")
    assert generated.status_code == 200

    usage = client.get("/api/v1/ai/usage")
    assert usage.status_code == 200
    assert usage.json()["all_time"]["estimated_cost_usd"] == "0.003600"

    billing = client.get("/api/v1/billing/status")
    assert billing.status_code == 200
    assert billing.json()["ai_credit_balance_usd"] == "5.496400"
    with TestingSessionLocal() as db:
        entries = list(
            db.scalars(
                select(UserAiCreditTransaction).where(
                    UserAiCreditTransaction.user_id == uuid.UUID(session["user_id"])
                )
            )
        )
        assert any(
            entry.source == "usage_reservation" and entry.amount_usd < 0 for entry in entries
        )
        assert any(entry.source == "usage_refund" and entry.amount_usd > 0 for entry in entries)


def test_ai_pack_rejects_request_before_provider_when_balance_cannot_cover_minimum(monkeypatch):
    from app.api.routes import ai as ai_routes

    client = TestClient(app)
    assert register(client).status_code == 201
    session = client.get("/api/v1/session").json()
    with TestingSessionLocal() as db:
        current_user = db.get(User, uuid.UUID(session["user_id"]))
        assert current_user is not None
        current_user.is_app_admin = False
        db.add(
            UserEntitlement(
                user_id=current_user.id,
                source="test",
                valid_from=datetime.now(UTC),
                valid_until=datetime.now(UTC) + timedelta(days=30),
            )
        )
        db.add(
            UserAiCreditTransaction(
                user_id=current_user.id,
                amount_usd=Decimal("0.000500"),
                source="test_adjustment",
                note="Leave less than the minimum safe request budget",
            )
        )
        db.add(
            UserAiCreditTransaction(
                user_id=current_user.id,
                amount_usd=Decimal("-0.500000"),
                source="test_adjustment",
                note="Consume welcome AI credit",
            )
        )
        db.commit()

    created = client.post("/api/v1/wines", json={"name": "Budget Guard Wine", "quantity": 1})
    assert created.status_code == 201
    assert client.patch("/api/v1/ai/settings", json={"provider_mode": "credits"}).status_code == 200
    monkeypatch.setattr(settings, "openai_api_key", "sk-app-test")

    provider_called = False

    def fake_create_response(*args, **kwargs):
        nonlocal provider_called
        provider_called = True
        raise AssertionError("provider must not be called without a safe reservation")

    monkeypatch.setattr(ai_routes, "create_response", fake_create_response)
    generated = client.post(f"/api/v1/ai/wines/{created.json()['id']}/notes")

    assert generated.status_code == 402
    assert provider_called is False
    billing = client.get("/api/v1/billing/status")
    assert billing.json()["ai_credit_balance_usd"] == "0.000500"


def test_ai_pack_refunds_reservation_when_provider_fails(monkeypatch):
    from app.api.routes import ai as ai_routes

    client = TestClient(app)
    assert register(client).status_code == 201
    session = client.get("/api/v1/session").json()
    with TestingSessionLocal() as db:
        db.add(
            UserAiCreditTransaction(
                user_id=uuid.UUID(session["user_id"]),
                amount_usd=Decimal("1.000000"),
                source="purchase",
                note="Seed AI budget",
            )
        )
        db.commit()
    created = client.post("/api/v1/wines", json={"name": "Refund Wine", "quantity": 1})
    assert created.status_code == 201
    assert client.patch("/api/v1/ai/settings", json={"provider_mode": "credits"}).status_code == 200
    monkeypatch.setattr(settings, "openai_api_key", "sk-app-test")
    starting_balance = client.get("/api/v1/billing/status").json()["ai_credit_balance_usd"]

    def fake_create_response(*args, **kwargs):
        raise HTTPException(status_code=502, detail="Provider unavailable")

    monkeypatch.setattr(ai_routes, "create_response", fake_create_response)
    generated = client.post(f"/api/v1/ai/wines/{created.json()['id']}/notes")

    assert generated.status_code == 502
    assert client.get("/api/v1/billing/status").json()["ai_credit_balance_usd"] == starting_balance


def test_ai_pack_usage_keeps_base_cost_for_app_admin(monkeypatch):
    from app.api.routes import ai as ai_routes

    client = TestClient(app)
    assert register(client).status_code == 201
    session = client.get("/api/v1/session").json()
    with TestingSessionLocal() as db:
        current_user = db.get(User, uuid.UUID(session["user_id"]))
        assert current_user is not None
        db.add(
            UserAiCreditTransaction(
                user_id=current_user.id,
                amount_usd=Decimal("5.000000"),
                source="purchase",
                note="Seed AI budget",
            ),
        )
        db.commit()

    created = client.post(
        "/api/v1/wines", json={"name": "Admin AI Wine", "quantity": 1, "price": 20}
    )
    assert created.status_code == 201
    assert client.patch("/api/v1/ai/settings", json={"provider_mode": "credits"}).status_code == 200

    monkeypatch.setattr(settings, "openai_api_key", "sk-app-test")
    monkeypatch.setattr(settings, "ai_pack_markup_percent", "20")

    def fake_create_response(*args, **kwargs):
        return OpenAIResponse(
            text="Structured cellar note.",
            usage=TokenUsage(input_tokens=1000, output_tokens=500, total_tokens=1500),
        )

    monkeypatch.setattr(ai_routes, "create_response", fake_create_response)

    generated = client.post(f"/api/v1/ai/wines/{created.json()['id']}/notes")
    assert generated.status_code == 200

    usage = client.get("/api/v1/ai/usage")
    assert usage.status_code == 200
    assert usage.json()["all_time"]["estimated_cost_usd"] == "0.003000"

    billing = client.get("/api/v1/billing/status")
    assert billing.status_code == 200
    assert billing.json()["ai_credit_balance_usd"] == "5.497000"


def test_wishlist_ai_features_are_separate(monkeypatch):
    from app.api.routes import ai as ai_routes

    client = TestClient(app)
    assert register(client).status_code == 201
    assert client.patch("/api/v1/auth/preferences", json={"market_country": "CH"}).status_code == 200
    assert (
        client.patch("/api/v1/ai/settings", json={"openai_api_key": "sk-test"}).status_code == 200
    )
    created = client.post(
        "/api/v1/wishlist",
        json={
            "name": "Wishlist Wine",
            "producer": "Producer",
            "vintage": "2022",
            "target_price": 40,
            "currency": "CHF",
            "priority": "Medium",
            "purpose": "Drink",
            "status": "Evaluate",
            "ai_context_note": "In my region this bottle usually trades around CHF 150.",
        },
    )
    assert created.status_code == 201
    item_id = created.json()["id"]
    for name, region, status, quantity in [
        ("Chianti", "Toscana", "Delivered", 4),
        ("Brunello", "Toscana", "Delivered", 2),
        ("Barolo", "Piemonte", "Ordered", 6),
    ]:
        wine = {"name": name, "region": region, "type": "Red", "status": status, "quantity": quantity}
        assert client.post("/api/v1/wines", json=wine).status_code == 201

    def fake_create_response(*args, **kwargs):
        assert "CHF 150" in args[2]
        schema_name = kwargs["json_schema"]["name"]
        if schema_name == "wishlist_strategy":
            # Only delivered bottles count; ordered ones are not in the cellar yet.
            assert "Cellar summary (6 bottles). By region: Toscana 6. By type: Red 6." in args[2]
            text = '{"strategy":"Compra solo sotto target.","purpose_advice":"Non modificato.","recommended_status":"Watch","recommended_priority":"High"}'
        elif schema_name == "wishlist_purpose":
            text = '{"recommended_purpose":"Cellar","purpose_advice":"Meglio da cantina.","recommended_priority":"Medium"}'
        else:
            assert kwargs["web_search_country"] == "CH"
            assert kwargs["web_search_use_default_location"] is False
            assert "Switzerland (CH)" in args[1]
            text = (
                '{"market_price":35,"market_price_currency":"CHF","price_advice":"Target prudente.","recommended_status":"Ready",'
                '"market_note":"Buona disponibilita in Svizzera.","market_sources":[{"merchant":"Vergani","country":"Switzerland","price":36,"currency":"CHF","price_in_output_currency":36,"url":"https://example.com/ver","note":"In stock"}]}'
            )
        return OpenAIResponse(
            text=text, usage=TokenUsage(input_tokens=100, output_tokens=50, total_tokens=150)
        )

    monkeypatch.setattr(ai_routes, "create_response", fake_create_response)

    strategy = client.post(f"/api/v1/ai/wishlist/{item_id}/strategy")
    assert strategy.status_code == 200
    assert strategy.json()["ai_strategy"] == "Compra solo sotto target."
    assert strategy.json()["ai_purpose_advice"] == "Non modificato."

    purpose = client.post(f"/api/v1/ai/wishlist/{item_id}/purpose")
    assert purpose.status_code == 200
    assert purpose.json()["purpose"] == "Cellar"
    assert purpose.json()["ai_purpose_advice"] == "Meglio da cantina."

    target_price = client.post(f"/api/v1/ai/wishlist/{item_id}/target-price")
    assert target_price.status_code == 200
    assert target_price.json()["target_price"] == "40.00"
    assert target_price.json()["ai_market_price"] == "36.00"
    assert target_price.json()["ai_market_price_market_country"] == "CH"
    assert target_price.json()["status"] == "Ready"
    assert target_price.json()["ai_strategy_generated_at"]
    assert target_price.json()["ai_purpose_generated_at"]
    wishlist = client.get("/api/v1/wishlist")
    assert wishlist.status_code == 200
    assert (
        wishlist.json()[0]["ai_strategy_generated_at"]
        == target_price.json()["ai_strategy_generated_at"]
    )
    assert (
        wishlist.json()[0]["ai_purpose_generated_at"]
        == target_price.json()["ai_purpose_generated_at"]
    )
    audit = client.get("/api/v1/ai/audit")
    assert audit.status_code == 200
    wishlist_target_entry = next(
        entry for entry in audit.json() if entry["feature"] == "wishlist_target_price"
    )
    assert any(
        source.get("kind") == "market_source" and source.get("merchant") == "Vergani"
        for source in wishlist_target_entry["sources"]
    )
    assert any(source.get("kind") == "market_note" for source in wishlist_target_entry["sources"])

    usage = client.get("/api/v1/ai/usage")
    assert usage.status_code == 200
    assert usage.json()["all_time"]["requests"] == 3


def test_wishlist_portfolio_strategy_records_structured_audit(monkeypatch):
    from app.api.routes import ai as ai_routes

    client = TestClient(app)
    assert register(client).status_code == 201
    assert (
        client.patch(
            "/api/v1/ai/settings", json={"openai_api_key": "sk-test", "wishlist_model": "gpt-5.5"}
        ).status_code
        == 200
    )
    first = client.post(
        "/api/v1/wishlist",
        json={
            "name": "Sassicaia",
            "producer": "Tenuta San Guido",
            "vintage": "2021",
            "target_price": 235,
            "investment_amount": 500,
            "currency": "CHF",
            "priority": "High",
            "purpose": "Cellar",
            "status": "Monitor",
        },
    )
    second = client.post(
        "/api/v1/wishlist",
        json={
            "name": "Tignanello",
            "producer": "Antinori",
            "vintage": "2021",
            "target_price": 118,
            "currency": "CHF",
            "priority": "High",
            "purpose": "Drink",
            "status": "Buy",
        },
    )
    assert first.status_code == 201
    assert second.status_code == 201
    assert first.json()["investment_amount"] == "500.00"

    monkeypatch.setattr(
        ai_routes,
        "compact_taste_context",
        lambda *args, **kwargs: {
            "category": "global",
            "confidence": 0.8,
            "dimensions": {"body": 74},
        },
    )

    def fake_create_response(*args, **kwargs):
        prompt = args[2]
        assert "Wishlist portfolio" in prompt
        assert "Sassicaia" in prompt
        assert "Tignanello" in prompt
        assert "Declared investment capital: CHF 500.00" in prompt
        assert "Investment budget: CHF 500.00" in prompt
        assert kwargs["json_schema"]["name"] == "wishlist_portfolio_strategy"
        assert kwargs["web_search"] is True
        assert kwargs["web_search_context_size"] == "low"
        assert kwargs["max_tool_calls"] == 6
        assert '"body":74' in prompt
        return OpenAIResponse(
            text=(
                '{"overview":"La wishlist è concentrata su pochi acquisti forti e leggibili.",'
                '"buy_now":"Compra Tignanello se resta in area target: è il candidato più pronto e disciplinato.",'
                '"wait_watch":"Tieni Sassicaia sotto osservazione finché il mercato non rientra meglio nei tuoi parametri.",'
                '"allocation":"Difendi più budget sui vini ad alta convinzione e limita gli acquisti tattici secondari.",'
                '"next_step":"Aggiorna le stime di mercato mancanti e rivedi la wishlist a shortlist operativa."}'
            ),
            usage=TokenUsage(input_tokens=180, output_tokens=90, total_tokens=270),
        )

    monkeypatch.setattr(ai_routes, "create_response", fake_create_response)

    strategy = client.post("/api/v1/ai/wishlist/portfolio-strategy")
    assert strategy.status_code == 200
    assert strategy.json()["model"] == "gpt-5.5"
    assert strategy.json()["profile_applied"] is True
    assert "Tignanello" in strategy.json()["buy_now"]

    audit = client.get("/api/v1/ai/audit")
    assert audit.status_code == 200
    strategy_entry = next(
        entry for entry in audit.json() if entry["feature"] == "wishlist_portfolio_strategy"
    )
    strategy_source = next(
        source
        for source in strategy_entry["sources"]
        if source.get("kind") == "wishlist_portfolio_strategy"
    )
    assert strategy_source["item_count"] == 2
    assert "shortlist operativa" in strategy_source["next_step"]

    usage = client.get("/api/v1/ai/usage")
    assert usage.status_code == 200
    assert usage.json()["all_time"]["requests"] == 1

    updated = client.patch(f"/api/v1/wishlist/{first.json()['id']}", json={"priority": "Medium"})
    assert updated.status_code == 200
    wishlist_lists = client.get("/api/v1/wishlist/lists")
    assert wishlist_lists.status_code == 200
    assert wishlist_lists.json()[0]["portfolio_strategy"]["stale"] is True


def test_personal_onboarding_is_persistent_private_and_atomic():
    first = TestClient(app)
    second = TestClient(app)
    assert register(first).json()["onboarding_completed"] is False
    assert register(second, email="onboarding-second@example.com").status_code == 201
    with TestingSessionLocal() as db:
        second_user = db.scalar(select(User).where(User.email == "onboarding-second@example.com"))
        second_user.is_approved = True
        second_user.email_verified_at = datetime.now(UTC)
        db.commit()
    assert second.post("/api/v1/auth/login", json={"email": "onboarding-second@example.com", "password": "strong-password-1"}).status_code == 200
    payload = {"onboarding_completed": True, "locale": "en", "market_country": "CH", "dashboard_focus": "daily", "daily_wine_budget_chf": 45}
    invalid = first.patch("/api/v1/auth/preferences", json={**payload, "market_country": "ZZ"})
    assert invalid.status_code == 422
    assert first.get("/api/v1/session").json()["onboarding_completed"] is False
    assert first.patch("/api/v1/auth/preferences", json={"onboarding_completed": True}).status_code == 422
    result = first.patch("/api/v1/auth/preferences", json=payload)
    assert result.status_code == 200, result.text
    assert result.json()["onboarding_completed"] is True
    assert result.json()["daily_wine_budget_chf"] == "45.00"
    assert result.json()["locale"] == "en"
    assert result.json()["dashboard_focus"] == "daily"
    assert first.get("/api/v1/session").json()["onboarding_completed"] is True
    assert second.get("/api/v1/session").json()["onboarding_completed"] is False
    with TestingSessionLocal() as db:
        user = db.scalar(select(User).where(User.email == "owner@example.com"))
        completed_at = user.onboarding_completed_at
    assert first.patch("/api/v1/auth/preferences", json={**payload, "market_country": "IT"}).status_code == 200
    with TestingSessionLocal() as db:
        user = db.scalar(select(User).where(User.email == "owner@example.com"))
        assert user.onboarding_completed_at == completed_at
    assert first.patch("/api/v1/auth/preferences", json={"onboarding_completed": False}).status_code == 422
    international = second.patch("/api/v1/auth/preferences", json={"onboarding_completed": True, "market_country": ""})
    assert international.status_code == 200
    assert international.json()["onboarding_completed"] is True


def test_reference_market_is_a_user_preference():
    first = TestClient(app)
    second = TestClient(app)
    assert register(first).status_code == 201
    assert register(second, email="market-second@example.com").status_code == 201
    assert first.get("/api/v1/session").json()["market_country"] == ""
    for country in ("CH", "IT", "DE", "US", ""):
        response = first.patch("/api/v1/auth/preferences", json={"market_country": country})
        assert response.status_code == 200, response.text
        assert response.json()["market_country"] == country
        assert first.get("/api/v1/session").json()["market_country"] == country
        assert second.get("/api/v1/session").json()["market_country"] == ""
    assert first.patch("/api/v1/auth/preferences", json={"market_country": "ZZ"}).status_code == 422


def test_value_search_and_reuse_are_scoped_by_reference_market(monkeypatch):
    from app.api.routes import ai as ai_routes

    client = TestClient(app)
    assert register(client).status_code == 201
    assert client.patch("/api/v1/ai/settings", json={"openai_api_key": "sk-test"}).status_code == 200
    calls = []

    def fake_response(*args, **kwargs):
        country = kwargs["web_search_country"]
        assert kwargs["web_search_use_default_location"] is False
        assert f"({country})" in args[1]
        calls.append(country)
        value = 40 if country == "IT" else 55
        return OpenAIResponse(text=json.dumps({
            "current_value": value, "currency": "EUR", "notes": "Retail estimate",
            "market_note": "Exact vintage", "market_sources": [{
                "merchant": "Example", "country": country, "price": value,
                "currency": "EUR", "url": "https://example.com/exact-wine", "note": "Retail",
            }],
        }), usage=TokenUsage(input_tokens=100, output_tokens=50, total_tokens=150))

    monkeypatch.setattr(ai_routes, "create_response", fake_response)
    for country, expected in (("IT", "40.00"), ("DE", "55.00"), ("IT", "40.00")):
        assert client.patch("/api/v1/auth/preferences", json={"market_country": country}).status_code == 200
        created = client.post("/api/v1/wines", json={
            "name": "Market test", "producer": "Exact producer", "vintage": "2020", "currency": "EUR",
        })
        assert created.status_code == 201, created.text
        if country == "DE":
            assert created.json()["current_value"] is None  # No Italian value on hydration.
        result = client.post(f"/api/v1/ai/wines/{created.json()['id']}/value")
        assert result.status_code == 200, result.text
        assert result.json()["current_value"] == expected
        assert result.json()["ai_value_market_country"] == country
    assert calls == ["IT", "DE"]  # Third search correctly reuses the Italian cache.


def test_value_market_errors_do_not_replace_saved_estimates(monkeypatch):
    from app.api.routes import ai as ai_routes

    client = TestClient(app)
    assert register(client).status_code == 201
    assert client.patch("/api/v1/auth/preferences", json={"market_country": "US"}).status_code == 200
    assert client.patch("/api/v1/ai/settings", json={"openai_api_key": "sk-test"}).status_code == 200
    created = client.post("/api/v1/wines", json={"name": "Unverified value", "producer": "Test", "vintage": "2020", "currency": "EUR", "current_value": 33})
    assert created.status_code == 201
    wine_id = created.json()["id"]
    base = {"current_value": 45, "currency": "EUR", "notes": "Unknown", "market_note": "No evidence", "market_sources": []}
    invalid_url_source = {
        "merchant": "Unknown", "country": "US", "price": 45,
        "currency": "EUR", "url": "javascript:alert(1)",
    }
    for response, expected_status in (
        (json.dumps(base), 422),
        (json.dumps({**base, "current_value": "not a number"}), 502),
        (json.dumps({**base, "market_sources": [invalid_url_source]}), 422),
        ("not JSON", 502),
    ):
        monkeypatch.setattr(ai_routes, "create_response", lambda *args, text=response, **kwargs: OpenAIResponse(text=text, usage=TokenUsage(input_tokens=1, output_tokens=1, total_tokens=2)))
        result = client.post(f"/api/v1/ai/wines/{wine_id}/value", json={"force_refresh": True})
        assert result.status_code == expected_status, result.text
        saved = client.get(f"/api/v1/wines/{wine_id}").json()
        assert saved["current_value"] == "33.00"
        assert saved["ai_value_market_country"] == ""


def test_legacy_value_cache_does_not_masquerade_as_international():
    from app.services.shared_wine_data import get_shared_fact, publish_shared_fact

    wine = Wine(name="Legacy estimate", producer="Producer", vintage="2020", format="75 cl", currency="CHF")
    with TestingSessionLocal() as db:
        fact = publish_shared_fact(db, wine, "value", {"current_value": "50", "currency": "CHF"})
        assert fact is not None
        db.commit()
        assert get_shared_fact(db, wine, "value") is None
        fact.sources = [{"kind": "valuation_market", "country": ""}]
        db.commit()
        assert get_shared_fact(db, wine, "value") is not None
        assert get_shared_fact(db, wine, "value", market_country="CH") is None


def test_wine_value_audit_includes_market_sources(monkeypatch):
    from app.api.routes import ai as ai_routes

    client = TestClient(app)
    assert register(client).status_code == 201
    assert client.patch("/api/v1/auth/preferences", json={"market_country": "CH"}).status_code == 200
    assert (
        client.patch("/api/v1/ai/settings", json={"openai_api_key": "sk-test"}).status_code == 200
    )
    created = client.post(
        "/api/v1/wines",
        json={
            "name": "Dom Perignon",
            "producer": "Moet",
            "vintage": "2017",
            "quantity": 1,
            "price": 53,
            "currency": "EUR",
        },
    )
    assert created.status_code == 201
    wine_id = created.json()["id"]

    def fake_create_response(*args, **kwargs):
        assert kwargs["json_schema"]["name"] == "wine_value"
        return OpenAIResponse(
            text=(
                '{"current_value":62,"currency":"EUR","notes":"Stima prudente vicina al mercato.","market_note":"Offerta discreta presso merchant svizzeri.",'
                '"market_sources":[{"merchant":"Vergani Wiedikon","country":"Switzerland","price":53,"currency":"CHF","price_in_output_currency":56.2,"url":"https://example.com/vergani"},'
                '{"merchant":"WeinVogel","country":"Belgium","price":75,"currency":"EUR","price_in_output_currency":75,"url":"https://example.com/weinvogel","note":"Low stock"}]}'
            ),
            usage=TokenUsage(input_tokens=120, output_tokens=60, total_tokens=180),
        )

    monkeypatch.setattr(ai_routes, "create_response", fake_create_response)

    generated = client.post(f"/api/v1/ai/wines/{wine_id}/value")
    assert generated.status_code == 200
    assert generated.json()["current_value"] == "56.20"
    assert generated.json()["ai_value_notes"] == "Stima prudente vicina al mercato."

    audit = client.get("/api/v1/ai/audit")
    assert audit.status_code == 200
    value_entry = next(entry for entry in audit.json() if entry["feature"] == "ai_value")
    assert any(
        source.get("kind") == "market_source" and source.get("merchant") == "Vergani Wiedikon"
        for source in value_entry["sources"]
    )
    assert any(
        source.get("kind") == "market_note" and "merchant svizzeri" in source.get("text", "")
        for source in value_entry["sources"]
    )


def test_all_wine_ai_features_use_one_cost_optimized_request(monkeypatch):
    from app.api.routes import ai as ai_routes

    client = TestClient(app)
    assert register(client).status_code == 201
    assert client.patch("/api/v1/auth/preferences", json={"market_country": "DE"}).status_code == 200
    assert (
        client.patch(
            "/api/v1/ai/settings",
            json={"openai_api_key": "sk-test", "value_model": "gpt-5.5"},
        ).status_code
        == 200
    )
    created = client.post(
        "/api/v1/wines",
        json={
            "name": "Tignanello",
            "producer": "Antinori",
            "vintage": "2021",
            "quantity": 2,
            "price": 120,
            "currency": "CHF",
            "region": "Tuscany",
            "appellation": "Toscana IGT",
        },
    )
    assert created.status_code == 201
    wine_id = created.json()["id"]
    provider_calls = 0

    def fake_create_response(*args, **kwargs):
        nonlocal provider_calls
        provider_calls += 1
        assert args[0] == "gpt-5.5"
        assert kwargs["task_type"] == "wine_full_enrichment"
        assert kwargs["web_search_country"] == "DE"
        assert kwargs["web_search_use_default_location"] is False
        assert "Germany (DE)" in args[1]
        assert kwargs["json_schema"]["name"] == "wine_full_enrichment"
        assert kwargs["web_search"] is True
        assert kwargs["web_search_context_size"] == "low"
        assert kwargs["max_tool_calls"] == 4
        return OpenAIResponse(
            text=(
                '{"ai_notes":"Rosso strutturato e gastronomico, adatto alla cantina.",'
                '"drink_window":{"drink_from":2026,"drink_peak_from":2028,"drink_peak_to":2038,"drink_to":2043,"notes":"Attendere ancora per il picco."},'
                '"value":{"current_value":138,"currency":"CHF","notes":"Stima prudente su offerte correnti.",'
                '"market_note":"Disponibilita discreta in Svizzera.",'
                '"market_sources":[{"merchant":"Example Wine","country":"Switzerland","price":138,"currency":"CHF","url":"https://example.com/tignanello-market","note":"In stock"}]},'
                '"grape_composition":{"grapes":[{"name":"Sangiovese","percentage_from":80,"percentage_to":80},'
                '{"name":"Cabernet Sauvignon","percentage_from":15,"percentage_to":15},'
                '{"name":"Cabernet Franc","percentage_from":5,"percentage_to":5}],'
                '"notes":"Composizione verificata per il 2021.",'
                '"source_url":"https://example.com/tignanello-2021-tech","source_title":"Tignanello 2021 technical sheet"}}'
            ),
            usage=TokenUsage(input_tokens=300, output_tokens=180, total_tokens=480),
            web_sources=(
                {"url": "https://example.com/tignanello-market", "title": "Tignanello market"},
                {
                    "url": "https://example.com/tignanello-2021-tech",
                    "title": "Tignanello 2021 technical sheet",
                },
            ),
            web_search_calls=2,
        )

    monkeypatch.setattr(ai_routes, "create_response", fake_create_response)

    generated = client.post(f"/api/v1/ai/wines/{wine_id}/all")
    assert generated.status_code == 200
    payload = generated.json()
    assert provider_calls == 1
    assert payload["current_value"] == "138.00"
    assert payload["ai_value_market_country"] == "DE"
    assert payload["drink_from"] == 2026
    assert payload["drink_peak_to"] == 2038
    assert payload["ai_notes"].startswith("Rosso strutturato")
    assert payload["grapes"][0]["name"] == "Sangiovese"
    assert payload["grapes_source_url"] == "https://example.com/tignanello-2021-tech"

    audit = client.get("/api/v1/ai/audit")
    assert audit.status_code == 200
    assert len(audit.json()) == 1
    entry = audit.json()[0]
    assert entry["feature"] == "wine_full_enrichment"
    assert entry["model"] == "gpt-5.5"
    assert entry["input_tokens"] == 300
    assert any(source.get("kind") == "market_source" for source in entry["sources"])
    assert any(source.get("kind") == "grape_source" for source in entry["sources"])

    usage = client.get("/api/v1/ai/usage")
    assert usage.status_code == 200
    assert usage.json()["all_time"]["requests"] == 1
    assert usage.json()["all_time"]["total_tokens"] == 480


def test_ai_scores_respects_wine_exclusion_flag():
    client = TestClient(app)
    assert register(client).status_code == 201
    created = client.post(
        "/api/v1/wines",
        json={
            "name": "No Score Wine",
            "producer": "Producer",
            "vintage": "2022",
            "quantity": 1,
            "price": 20,
        },
    )
    assert created.status_code == 201

    updated = client.patch(
        f"/api/v1/wines/{created.json()['id']}", json={"scores_not_applicable": True}
    )
    assert updated.status_code == 200
    assert updated.json()["scores_not_applicable"] is True

    generated = client.post(f"/api/v1/ai/wines/{created.json()['id']}/scores")
    assert generated.status_code == 400
    assert "disabled" in generated.json()["detail"].lower()


def test_ai_scores_preserves_existing_scores_and_adds_only_new_ones(monkeypatch):
    from app.api.routes import ai as ai_routes

    client = TestClient(app)
    assert register(client).status_code == 201
    assert (
        client.patch(
            "/api/v1/ai/settings", json={"openai_api_key": "sk-test", "score_model": "gpt-5.5"}
        ).status_code
        == 200
    )
    created = client.post(
        "/api/v1/wines",
        json={
            "name": "Barolo",
            "producer": "Example Producer",
            "vintage": "2019",
            "quantity": 1,
            "price": 70,
            "scores": [{"critic": "Existing Critic", "score": "94", "note": "Stored score"}],
        },
    )
    assert created.status_code == 201

    source_url = "https://example.com/barolo-2019"
    duplicate_quote = "Example Producer Barolo 2019 Existing Critic 94 points."
    new_quote = "Example Producer Barolo 2019 New Critic 96 points."
    verified_new = {
        "critic": "New Critic", "score": "96", "note": "New score",
        "source_url": source_url, "evidence_quote": new_quote,
        "verification_method": "page_evidence_v1",
    }

    def fake_create_response(*args, **kwargs):
        assert args[0] == "gpt-5.4"
        assert "Name: Barolo" in args[2]
        assert "Producer: Example Producer" in args[2]
        assert "Vintage: 2019" in args[2]
        assert "Existing Critic 94" not in args[2]
        assert "Grapes:" not in args[2]
        assert "AI notes:" not in args[2]
        assert kwargs["web_search"] is True
        assert kwargs["web_search_context_size"] == "medium"
        return OpenAIResponse(
            text=json.dumps({"scores": [
                {"critic": "Existing Critic", "score": "94", "note": "Duplicate", "source_url": source_url, "evidence_quote": duplicate_quote, "exact_wine_and_vintage": True},
                {key: value for key, value in verified_new.items() if key != "verification_method"} | {"exact_wine_and_vintage": True},
            ]}),
            usage=TokenUsage(input_tokens=100, output_tokens=50, total_tokens=150),
            web_sources=({"url": source_url, "title": "Barolo 2019 reviews"},),
        )

    monkeypatch.setattr(ai_routes, "create_response", fake_create_response)
    read_sources = []

    def read_page(url):
        read_sources.append(url)
        assert url == source_url
        return f"{duplicate_quote} {new_quote}"

    monkeypatch.setattr(ai_routes, "public_page_text", read_page)
    generated = client.post(
        f"/api/v1/ai/wines/{created.json()['id']}/scores", json={"model": "gpt-5.4"}
    )
    assert generated.status_code == 200
    assert generated.json()["scores"] == [
        {"critic": "Existing Critic", "score": "94", "note": "Stored score"},
        verified_new,
    ]
    assert read_sources == [source_url]
    reopened = client.get(f"/api/v1/wines/{created.json()['id']}")
    assert reopened.json()["scores"] == generated.json()["scores"]


def test_manual_score_deletion_is_not_restored_from_shared_data():
    from app.services.shared_wine_data import publish_shared_fact

    client = TestClient(app)
    assert register(client).status_code == 201
    created = client.post(
        "/api/v1/wines",
        json={
            "name": "Manual score override",
            "producer": "Example Producer",
            "vintage": "2019",
            "quantity": 1,
            "price": 70,
        },
    )
    assert created.status_code == 201
    wine_id = uuid.UUID(created.json()["id"])

    with TestingSessionLocal() as db:
        wine = db.get(Wine, wine_id)
        assert wine is not None
        publish_shared_fact(
            db,
            wine,
            "scores",
            {"scores": [{"critic": "Shared Critic", "score": "95", "note": "Verified", "source_url": "https://example.com/review", "verification_method": "page_evidence_v1"}]},
        )
        db.commit()

    hydrated = client.get(f"/api/v1/wines/{wine_id}")
    assert hydrated.status_code == 200
    assert hydrated.json()["scores"] == [
        {"critic": "Shared Critic", "score": "95", "note": "Verified", "source_url": "https://example.com/review", "verification_method": "page_evidence_v1"}
    ]

    cleared = client.patch(
        f"/api/v1/wines/{wine_id}",
        json={
            "name": created.json()["name"],
            "producer": created.json()["producer"],
            "vintage": created.json()["vintage"],
            "scores": [],
        },
    )
    assert cleared.status_code == 200
    assert cleared.json()["scores"] == []
    assert cleared.json()["scores_not_applicable"] is False
    assert "local:scores" not in cleared.json()["shared_data_features"]

    reopened = client.get(f"/api/v1/wines/{wine_id}")
    assert reopened.status_code == 200
    assert reopened.json()["scores"] == []


def test_ai_scores_keeps_future_searches_enabled_when_no_scores_are_found(monkeypatch):
    from app.api.routes import ai as ai_routes

    client = TestClient(app)
    assert register(client).status_code == 201
    assert (
        client.patch("/api/v1/ai/settings", json={"openai_api_key": "sk-test"}).status_code == 200
    )
    created = client.post(
        "/api/v1/wines",
        json={"name": "Unrated Wine", "producer": "Example", "vintage": "2013", "quantity": 1},
    )
    assert created.status_code == 201

    monkeypatch.setattr(
        ai_routes,
        "create_response",
        lambda *args, **kwargs: OpenAIResponse(
            text='{"scores":[]}',
            usage=TokenUsage(input_tokens=100, output_tokens=50, total_tokens=150),
        ),
    )

    generated = client.post(f"/api/v1/ai/wines/{created.json()['id']}/scores")
    assert generated.status_code == 200
    assert generated.json()["scores"] == []
    assert generated.json()["scores_not_applicable"] is False
    reopened = client.get(f"/api/v1/wines/{created.json()['id']}")
    assert reopened.json()["scores_not_applicable"] is False
    retried = client.post(f"/api/v1/ai/wines/{created.json()['id']}/scores")
    assert retried.status_code == 200
    assert retried.json()["scores"] == []
    assert retried.json()["scores_not_applicable"] is False


def test_ai_grapes_cache_verified_web_result(monkeypatch):
    from app.api.routes import ai as ai_routes

    client = TestClient(app)
    assert register(client).status_code == 201
    assert (
        client.patch("/api/v1/ai/settings", json={"openai_api_key": "sk-test"}).status_code == 200
    )
    created = client.post(
        "/api/v1/wines",
        json={
            "name": "Chateau Citran",
            "producer": "Chateau Citran",
            "vintage": "2018",
            "quantity": 1,
            "price": 25,
        },
    )
    assert created.status_code == 201

    def fake_create_response(*args, **kwargs):
        assert "Name: Chateau Citran" in args[2]
        assert "Producer: Chateau Citran" in args[2]
        assert "Vintage: 2018" in args[2]
        assert "Grapes:" not in args[2]
        assert "AI notes:" not in args[2]
        assert kwargs["web_search"] is True
        return OpenAIResponse(
            text='{"grapes":[{"name":"Merlot","percentage_from":50,"percentage_to":50},{"name":"Cabernet Sauvignon","percentage_from":39,"percentage_to":39},{"name":"Cabernet Franc","percentage_from":11,"percentage_to":11}],"notes":"Source-supported 2018 blend."}',
            usage=TokenUsage(input_tokens=100, output_tokens=50, total_tokens=150),
            web_sources=(
                {"url": "https://example.com/citran-2018", "title": "Chateau Citran 2018"},
            ),
        )

    monkeypatch.setattr(ai_routes, "create_response", fake_create_response)
    generated = client.post(f"/api/v1/ai/wines/{created.json()['id']}/grapes")
    assert generated.status_code == 200
    assert generated.json()["grapes_source_url"] == "https://example.com/citran-2018"
    assert generated.json()["grapes_verified_at"] is not None

    monkeypatch.setattr(
        ai_routes,
        "create_response",
        lambda *args, **kwargs: (_ for _ in ()).throw(
            AssertionError("cached grapes must not call AI")
        ),
    )
    cached = client.post(f"/api/v1/ai/wines/{created.json()['id']}/grapes")
    assert cached.status_code == 200
    assert cached.json()["grapes"] == generated.json()["grapes"]


def test_compare_wines_ai_returns_structured_comparison(monkeypatch):
    from app.api.routes import ai as ai_routes

    client = TestClient(app)
    assert register(client).status_code == 201
    assert (
        client.patch(
            "/api/v1/ai/settings", json={"openai_api_key": "sk-test", "pairing_model": "gpt-5.5"}
        ).status_code
        == 200
    )
    first = client.post(
        "/api/v1/wines",
        json={
            "name": "Tignanello",
            "producer": "Antinori",
            "vintage": "2021",
            "quantity": 1,
            "price": 140,
            "currency": "CHF",
            "type": "Red",
            "region": "Tuscany",
        },
    )
    second = client.post(
        "/api/v1/wines",
        json={
            "name": "Dom Perignon",
            "producer": "Moet",
            "vintage": "2015",
            "quantity": 1,
            "price": 180,
            "currency": "CHF",
            "type": "Sparkling",
            "region": "Champagne",
        },
    )
    assert first.status_code == 201
    assert second.status_code == 201

    def fake_create_response(*args, **kwargs):
        prompt = args[2]
        assert "WINE A" in prompt
        assert "WINE B" in prompt
        assert "Tignanello" in prompt
        assert "Dom Perignon" in prompt
        return OpenAIResponse(
            text=(
                '{"style_profile":"Tignanello vs Dom Perignon: Tignanello is darker, more structured, and more savory, while Dom Perignon is brighter, finer, and more lifted.",'
                '"readiness":"Dom Perignon looks easier to open now, while Tignanello can still benefit from more time.",'
                '"occasion":"Choose Dom Perignon for celebration and aperitif energy; choose Tignanello for a deeper dinner table moment.",'
                '"cellar_value":"Tignanello feels more cellar-driven as a red to follow over time, while Dom Perignon offers more immediate prestige and versatility.",'
                '"verdict":"Open Dom Perignon first if the goal is immediacy and finesse; keep Tignanello for a more structured meal or a later date."}'
            ),
            usage=TokenUsage(input_tokens=220, output_tokens=140, total_tokens=360),
            reasoning_effort="medium",
        )

    monkeypatch.setattr(ai_routes, "create_response", fake_create_response)

    compared = client.post(
        "/api/v1/ai/compare-wines",
        json={"wine_ids": [first.json()["id"], second.json()["id"]], "locale": "en"},
    )
    assert compared.status_code == 200
    assert compared.json()["model"] == "gpt-5.5"
    assert compared.json()["reasoning_effort"] == "medium"
    assert "Tignanello vs Dom Perignon" in compared.json()["style_profile"]
    assert "Open Dom Perignon first" in compared.json()["verdict"]
    assert compared.json()["estimated_cost_usd"] != "0.000000"
    assert " A " not in f" {compared.json()['readiness']} "
    assert " B " not in f" {compared.json()['readiness']} "

    audit = client.get("/api/v1/ai/audit")
    assert audit.status_code == 200
    compare_entry = next(entry for entry in audit.json() if entry["feature"] == "wine_compare")
    assert "Tignanello vs Dom Perignon" in compare_entry["summary"]
    assert compare_entry["reasoning_effort"] == "medium"
    assert compare_entry["estimated_cost_usd"] == compared.json()["estimated_cost_usd"]


def test_pairing_ai_uses_delivered_cellar_wines_and_market(monkeypatch):
    from app.api.routes import ai as ai_routes

    client = TestClient(app)
    assert register(client).status_code == 201
    settings_response = client.patch(
        "/api/v1/ai/settings",
        json={
            "openai_api_key": "sk-test",
            "pairing_model": "gpt-5.4",
            "pairing_candidate_limit": 5,
        },
    )
    assert settings_response.status_code == 200
    assert settings_response.json()["pairing_candidate_limit"] == 5
    delivered = client.post(
        "/api/v1/wines",
        json={
            "name": "Barolo",
            "producer": "Produttore",
            "vintage": "2019",
            "quantity": 2,
            "price": 55,
            "status": "Delivered",
            "type": "Red",
        },
    )
    assert delivered.status_code == 201
    ignored = client.post(
        "/api/v1/wines",
        json={"name": "Future Wine", "quantity": 1, "price": 30, "status": "Ordered"},
    )
    assert ignored.status_code == 201
    wine_id = delivered.json()["id"]

    def fake_create_response(*args, **kwargs):
        assert args[0] == "gpt-5.4"
        assert "Barolo" in args[2]
        assert "Future Wine" not in args[2]
        text = (
            '{"summary":"Il Barolo funziona con il brasato.",'
            f'"cellar_matches":[{{"wine_id":"{wine_id}","wine_name":"Barolo","producer":"Produttore","reason":"Struttura e tannino.","serving_note":"Servire a 18 C."}}],'
            '"market_recommendations":{"low":[{"name":"Chianti","producer":"Prod","price_hint":"entro 30 CHF","reason":"Acidita."}],"medium":[],"high":[]}}'
        )
        return OpenAIResponse(
            text=text,
            usage=TokenUsage(input_tokens=100, output_tokens=50, total_tokens=150),
            model="gpt-5.5",
        )

    monkeypatch.setattr(ai_routes, "create_response", fake_create_response)

    pairing = client.post("/api/v1/ai/pairing", json={"dish": "Brasato", "include_market": True})
    assert pairing.status_code == 200
    assert pairing.json()["model"] == "gpt-5.5"
    assert pairing.json()["cellar_matches"][0]["wine_id"] == wine_id
    assert pairing.json()["market_recommendations"]["low"][0]["name"] == "Chianti"

    usage = client.get("/api/v1/ai/usage")
    assert usage.status_code == 200
    assert usage.json()["all_time"]["requests"] == 1
    audit = client.get("/api/v1/ai/audit")
    assert audit.status_code == 200
    assert audit.json()[0]["model"] == "gpt-5.5"


def test_pairing_follows_the_preference_written_for_one_request_without_saving_it(monkeypatch):
    from app.api.routes import ai as ai_routes

    client = TestClient(app)
    assert register(client).status_code == 201
    client.patch("/api/v1/ai/settings", json={"openai_api_key": "sk-test", "pairing_preferences": "poco legno"})
    wines = {
        kind: client.post(
            "/api/v1/wines",
            json={"name": f"Vino {kind}", "quantity": 1, "price": 30, "status": "Delivered", "type": kind},
        ).json()["id"]
        for kind in ("White", "Rose", "Red")
    }
    prompts: list[str] = []

    def fake_create_response(*args, **kwargs):
        prompts.append(args[2])
        return OpenAIResponse(
            text=json.dumps({
                "required_wine_types": ["Red"] if "Proponi vino rosso" in args[2] else [],
                "summary": "Ecco.",
                "cellar_matches": [{"wine_id": wine_id, "wine_name": kind} for kind, wine_id in wines.items()],
                "market_recommendations": {"low": [], "medium": [], "high": []},
                "dish_recommendations": [],
            }),
            usage=TokenUsage(input_tokens=100, output_tokens=50, total_tokens=150),
            model="gpt-5.5",
        )

    monkeypatch.setattr(ai_routes, "create_response", fake_create_response)

    def pair(**extra):
        response = client.post("/api/v1/ai/pairing", json={"dish": "Fondue chinoise", **extra})
        assert response.status_code == 200, response.text
        return [match["wine_name"] for match in response.json()["cellar_matches"]]

    # Ignoring the saved profile does not silence what was written for this pairing.
    for extra in ({}, {"ignore_preferences": True}):
        assert pair(pairing_preferences="Proponi vino rosso", **extra) == ["Red"]
        assert "poco legno" not in prompts[-1]
        assert "ignore_preferences: false" in prompts[-1]
    assert client.get("/api/v1/ai/settings").json()["pairing_preferences"] == "poco legno"

    assert pair() == ["White", "Rose", "Red"]
    assert "poco legno" in prompts[-1]
    pair(ignore_preferences=True)
    assert "poco legno" not in prompts[-1]
    # Clearing the field also clears the saved text for this request.
    pair(pairing_preferences="")
    assert "poco legno" not in prompts[-1]


def test_restaurant_wine_list_scan_extracts_and_ranks_only_visible_entries(monkeypatch):
    from app.api.routes import ai as ai_routes

    client = TestClient(app)
    assert register(client).status_code == 201
    monkeypatch.setattr(settings, "openai_enable_gpt56", True)
    settings_response = client.patch(
        "/api/v1/ai/settings",
        json={"openai_api_key": "sk-test"},
    )
    assert settings_response.status_code == 200
    monkeypatch.setattr(ai_routes, "optimized_wine_images", lambda _content: (b"jpeg", None))

    def fake_create_response(*args, **kwargs):
        assert args[0] == settings.openai_economy_model
        assert kwargs["input_images"] == [("image/jpeg", b"jpeg")]
        assert "Risotto" in args[2]
        return OpenAIResponse(
            text=(
                '{"summary":"Due opzioni adatte.","extracted_text":"Barolo 2019 CHF 58",'
                '"wines":[{"name":"Barolo","producer":"Produttore","vintage":"2019",'
                '"price_text":"CHF 58","style":"Red"}],'
                '"recommendations":[{"index":0,"reason":"Struttura e acidita.",'
                '"serving_note":"Servire a 18 C.","taste_affinity":0},'
                '{"index":9,"reason":"Da ignorare.","serving_note":"","taste_affinity":0}]}'
            ),
            usage=TokenUsage(input_tokens=100, output_tokens=50, total_tokens=150),
            model="gpt-5.5",
        )

    monkeypatch.setattr(ai_routes, "create_response", fake_create_response)
    response = client.post(
        "/api/v1/ai/restaurant-wine-list/scan",
        data={"dish": "Risotto", "max_price_chf": "60", "locale": "it"},
        files={"image": ("list.jpg", b"image", "image/jpeg")},
    )

    assert response.status_code == 200, response.text
    assert response.json()["wines"][0]["name"] == "Barolo"
    assert len(response.json()["recommendations"]) == 1
    assert response.json()["recommendations"][0]["reason"] == "Struttura e acidita."
    # Each choice carries its own serving note and its place in the list.
    assert response.json()["recommendations"][0]["serving_note"] == "Servire a 18 C."
    assert response.json()["recommendations"][0]["list_index"] == 0
    audit = client.get("/api/v1/ai/audit")
    assert audit.status_code == 200
    assert audit.json()[0]["feature"] == "restaurant_wine_list_scan"


def test_restaurant_wine_list_scan_reads_several_pages_in_one_request(monkeypatch):
    from app.api.routes import ai as ai_routes

    client = TestClient(app)
    assert register(client).status_code == 201
    assert client.patch("/api/v1/ai/settings", json={"openai_api_key": "sk-test"}).status_code == 200
    monkeypatch.setattr(ai_routes, "optimized_wine_images", lambda content: (b"jpeg-" + content, None))

    def fake_create_response(*args, **kwargs):
        assert kwargs["input_images"] == [("image/jpeg", b"jpeg-one"), ("image/jpeg", b"jpeg-two")]
        assert "Pages supplied: 2" in args[2]
        return OpenAIResponse(
            text=(
                '{"summary":"","extracted_text":"","wines":[{"name":"Barolo","producer":"",'
                '"vintage":"","price_text":"","style":""},{"name":"Soave","producer":"",'
                '"vintage":"","price_text":"","style":""}],"recommendations":'
                '[{"index":1,"reason":"Fresco.","serving_note":"","taste_affinity":0}]}'
            ),
            usage=TokenUsage(input_tokens=100, output_tokens=50, total_tokens=150),
            model="gpt-5.5",
        )

    monkeypatch.setattr(ai_routes, "create_response", fake_create_response)
    response = client.post(
        "/api/v1/ai/restaurant-wine-list/scan",
        data={"locale": "it"},
        files=[
            ("images", ("page-1.jpg", b"one", "image/jpeg")),
            ("images", ("page-2.jpg", b"two", "image/jpeg")),
        ],
    )
    assert response.status_code == 200, response.text
    assert [wine["name"] for wine in response.json()["wines"]] == ["Barolo", "Soave"]
    assert response.json()["recommendations"][0]["name"] == "Soave"

    too_many = client.post(
        "/api/v1/ai/restaurant-wine-list/scan",
        files=[("images", (f"page-{index}.jpg", b"x", "image/jpeg")) for index in range(5)],
    )
    assert too_many.status_code == 422
    assert client.post("/api/v1/ai/restaurant-wine-list/scan", data={"locale": "it"}).status_code == 400


def test_restaurant_wine_list_question_answers_only_about_listed_wines(monkeypatch):
    from app.api.routes import ai as ai_routes

    client = TestClient(app)
    assert register(client).status_code == 201
    assert client.patch("/api/v1/ai/settings", json={"openai_api_key": "sk-test"}).status_code == 200

    def fake_create_response(*args, **kwargs):
        assert "input_images" not in kwargs or not kwargs["input_images"]
        assert "Question: E con il dolce?" in args[2]
        assert '"1": {"name": "Moscato d\'Asti"' in args[2]
        assert "Consiglio il Barolo." in args[2]
        # "The first two choices" are the wines already shown, in their order.
        assert "Your earlier recommendations, best first (list indexes): [1, 0]" in args[2]
        return OpenAIResponse(
            text='{"answer":"Con il dolce scegli il Moscato.","referenced_indexes":[1,1,7,-1]}',
            usage=TokenUsage(input_tokens=80, output_tokens=20, total_tokens=100),
            model="gpt-5.5",
        )

    monkeypatch.setattr(ai_routes, "create_response", fake_create_response)
    payload = {
        "locale": "it",
        "question": "E con il dolce?",
        "wines": [{"name": "Barolo", "price_text": "CHF 58"}, {"name": "Moscato d'Asti"}],
        "history": [
            {"role": "user", "content": "Cosa con il brasato?"},
            {"role": "assistant", "content": "Consiglio il Barolo."},
        ],
        "dish": "Brasato",
        "max_price_chf": "80",
        "recommended_indexes": [1, 0, 9],
    }
    response = client.post("/api/v1/ai/restaurant-wine-list/ask", json=payload)
    assert response.status_code == 200, response.text
    assert response.json()["answer"] == "Con il dolce scegli il Moscato."
    assert response.json()["referenced_indexes"] == [1]
    audit = client.get("/api/v1/ai/audit")
    assert audit.json()[0]["feature"] == "restaurant_wine_list_question"

    assert client.post("/api/v1/ai/restaurant-wine-list/ask", json={**payload, "wines": []}).status_code == 422
    too_long_history = [{"role": "user", "content": "x"}] * 9
    assert client.post("/api/v1/ai/restaurant-wine-list/ask", json={**payload, "history": too_long_history}).status_code == 422


def run_shelf_scans_inline(monkeypatch, sections):
    """Run shelf jobs synchronously on the test database with fake photo sections."""
    from app.api.routes import ai as ai_routes
    from app.services import wine_shelf_scan

    monkeypatch.setattr(wine_shelf_scan, "submit", lambda task, *args: task(*args))
    monkeypatch.setattr(wine_shelf_scan, "SessionLocal", TestingSessionLocal)
    monkeypatch.setattr(wine_shelf_scan, "MAX_PARALLEL_SECTIONS", 1)
    monkeypatch.setattr(ai_routes, "shelf_photo_sections", sections)


def test_wine_shelf_scan_reads_sections_merges_bottles_and_ranks_them(monkeypatch):
    from app.api.routes import ai as ai_routes

    client = TestClient(app)
    assert register(client).status_code == 201
    assert client.patch("/api/v1/ai/settings", json={"openai_api_key": "sk-test"}).status_code == 200
    owned = client.post(
        "/api/v1/wines",
        json={"name": "Barolo", "producer": "Vietti", "vintage": "2019", "quantity": 2, "price": 60},
    )
    assert owned.status_code == 201, owned.text
    run_shelf_scans_inline(
        monkeypatch,
        lambda content: (
            [(b"left", (0.0, 0.0, 0.6, 1.0), (600, 1000)), (b"right", (0.4, 0.0, 0.6, 1.0), (600, 1000))]
            if content == b"one"
            else [(b"broken", (0.0, 0.0, 1.0, 1.0), (1000, 1000))]
        ),
    )
    readings = {
        b"left": [
            {"name": "Barolo", "producer": "Vietti", "vintage": "2019", "style": "Red", "region": "Piemonte",
             "price_text": "", "confidence": "high", "center_x": 90, "center_y": 350,
             "label_width": 60, "label_height": 300},
            {"name": "Barbera", "producer": "Cantina B", "vintage": "2022", "style": "Red", "region": "Piemonte",
             "price_text": "", "confidence": "medium", "center_x": -300, "center_y": 975,
             "label_width": 1200, "label_height": 400},
            {"name": "", "producer": "Illeggibile", "vintage": "", "style": "", "region": "",
             "price_text": "", "confidence": "low", "center_x": 300, "center_y": 500,
             "label_width": 60, "label_height": 100},
        ],
        # The same Barolo seen again in the overlap, less clearly but with its price tag.
        b"right": [
            {"name": "Barolo", "producer": "Vietti", "vintage": "2019", "style": "", "region": "",
             "price_text": "CHF 62", "confidence": "low", "center_x": 30, "center_y": 350,
             "label_width": 60, "label_height": 300},
        ],
    }
    calls = []

    def fake_create_response(*args, **kwargs):
        images = kwargs.get("input_images")
        if images:
            image = images[0][1]
            calls.append(image)
            if image == b"broken":
                raise TimeoutError("section timed out")
            assert "untrusted reference material" in args[2]
            assert "1000 pixels high" in args[2]
            return OpenAIResponse(
                text=json.dumps({"bottles": readings[image]}),
                usage=TokenUsage(input_tokens=900, output_tokens=200, total_tokens=1100),
                model="gpt-5.5",
            )
        calls.append("ranking")
        assert "Required wine type: Red" in args[2]
        assert '"producer": "Vietti"' in args[2]
        assert '"name": "Barbera"' in args[2]
        return OpenAIResponse(
            text=json.dumps({
                "summary": "Due etichette leggibili.",
                "ranking": [
                    {"bottle_index": 1, "reason": "Fresca e versatile.", "taste_affinity": 5},
                    {"bottle_index": 1, "reason": "Duplicato.", "taste_affinity": 5},
                    {"bottle_index": 9, "reason": "Inesistente.", "taste_affinity": 5},
                    {"bottle_index": 0, "reason": "Gia in cantina.", "taste_affinity": 4},
                ],
                "owned_indexes": [0],
            }),
            usage=TokenUsage(input_tokens=300, output_tokens=100, total_tokens=400),
            model="gpt-5.5",
        )

    monkeypatch.setattr(ai_routes, "create_response", fake_create_response)
    started = client.post(
        "/api/v1/ai/wine-shop/shelf-scans",
        data={"locale": "it", "wine_type": "Red", "cellar_mode": "avoid_owned", "ranking_size": "2"},
        files=[
            ("images", ("shelf-1.jpg", b"one", "image/jpeg")),
            ("images", ("shelf-2.jpg", b"two", "image/jpeg")),
        ],
    )
    assert started.status_code == 202, started.text
    job = client.get(f"/api/v1/ai/wine-shop/shelf-scans/{started.json()['id']}").json()
    assert (job["status"], job["stage"]) == ("done", "done")
    assert (job["sections_total"], job["sections_done"], job["bottles_found"]) == (3, 3, 2)
    assert sorted(map(str, calls)) == sorted(map(str, [b"left", b"right", b"broken", "ranking"]))
    body = job["result"]
    assert [bottle["name"] for bottle in body["bottles"]] == ["Barolo", "Barbera"]
    barolo, barbera = body["bottles"]
    # The clearer reading wins and borrows the price read in the overlap.
    assert (barolo["confidence"], barolo["price_text"], barolo["owned"]) == ("high", "CHF 62", True)
    # The label point (90, 350) of a 600x1000 section becomes a box centred on it.
    assert abs(barolo["x"] - 0.06) < 1e-9 and abs(barolo["width"] - 0.06) < 1e-9
    assert abs(barolo["y"] - 0.2) < 1e-9 and abs(barolo["height"] - 0.3) < 1e-9
    assert barbera["image_index"] == 0 and barbera["owned"] is False
    # A point outside the section is clamped and the box shrinks to stay inside it.
    assert (barbera["x"], barbera["width"]) == (0.0, 0.0)
    assert abs(barbera["y"] - 0.95) < 1e-9 and abs(barbera["height"] - 0.05) < 1e-9
    assert [(item["rank"], item["bottle_index"]) for item in body["recommendations"]] == [(1, 1), (2, 0)]
    # Without a structured taste profile the model's affinity is not shown.
    assert body["recommendations"][0]["taste_affinity"] == 0
    assert body["cellar_mode"] == "avoid_owned"
    assert "Sezioni della foto non lette: 1; alcune bottiglie potrebbero mancare." in body["summary"]
    audit = client.get("/api/v1/ai/audit").json()
    assert {entry["feature"] for entry in audit} == {"wine_shelf_scan"}
    assert len(audit) == 3

    # Another user, or another cellar, cannot read the job.
    other = TestClient(app)
    assert register(other, email="other@example.com", password="strong-password-2").status_code == 201
    assert other.get(f"/api/v1/ai/wine-shop/shelf-scans/{started.json()['id']}").status_code in {401, 403, 404}
    assert client.get(f"/api/v1/ai/wine-shop/shelf-scans/{uuid.uuid4()}").status_code == 404

    too_many = client.post(
        "/api/v1/ai/wine-shop/shelf-scans",
        files=[("images", (f"shelf-{index}.jpg", b"x", "image/jpeg")) for index in range(4)],
    )
    assert too_many.status_code == 422
    assert client.post("/api/v1/ai/wine-shop/shelf-scans", data={"locale": "it"}).status_code == 400


def test_wine_shelf_scan_reports_the_provider_error_when_no_section_can_be_read(monkeypatch):
    from fastapi import HTTPException as ProviderError

    from app.api.routes import ai as ai_routes

    client = TestClient(app)
    assert register(client).status_code == 201
    assert client.patch("/api/v1/ai/settings", json={"openai_api_key": "sk-test"}).status_code == 200
    run_shelf_scans_inline(monkeypatch, lambda content: [(b"a", (0.0, 0.0, 1.0, 1.0), (1000, 1000))])

    def failing_create_response(*args, **kwargs):
        raise ProviderError(402, "Not enough AI credit")

    monkeypatch.setattr(ai_routes, "create_response", failing_create_response)
    started = client.post(
        "/api/v1/ai/wine-shop/shelf-scans", files=[("images", ("shelf.jpg", b"one", "image/jpeg"))]
    )
    job = client.get(f"/api/v1/ai/wine-shop/shelf-scans/{started.json()['id']}").json()
    assert (job["status"], job["error"], job["result"]) == ("failed", "Not enough AI credit", None)


def test_wine_shelf_scan_counts_the_cost_of_an_unusable_section_answer(monkeypatch):
    from app.api.routes import ai as ai_routes

    client = TestClient(app)
    assert register(client).status_code == 201
    assert client.patch("/api/v1/ai/settings", json={"openai_api_key": "sk-test"}).status_code == 200
    run_shelf_scans_inline(
        monkeypatch,
        lambda content: [
            (b"good", (0.0, 0.0, 0.6, 1.0), (600, 1000)),
            (b"cut", (0.4, 0.0, 0.6, 1.0), (600, 1000)),
        ],
    )
    usage = TokenUsage(input_tokens=1000, output_tokens=500, total_tokens=1500)

    def fake_create_response(*args, **kwargs):
        images = kwargs.get("input_images")
        if images and images[0][1] == b"cut":
            # The provider bills an answer cut short like any other.
            return OpenAIResponse(text='{"bottles":[{"name":"Sass', usage=usage, model="gpt-5.5")
        if images:
            return OpenAIResponse(
                text=json.dumps({"bottles": [{
                    "name": "Soave", "producer": "Pieropan", "vintage": "2023", "style": "White",
                    "region": "Veneto", "price_text": "", "confidence": "high", "center_x": 300,
                    "center_y": 500, "label_width": 80, "label_height": 120,
                }]}),
                usage=usage,
                model="gpt-5.5",
            )
        return OpenAIResponse(
            text='{"summary":"Un bianco.","ranking":[{"bottle_index":0,"reason":"Fresco.","taste_affinity":0}],"owned_indexes":[]}',
            usage=usage,
            model="gpt-5.5",
        )

    monkeypatch.setattr(ai_routes, "create_response", fake_create_response)
    started = client.post(
        "/api/v1/ai/wine-shop/shelf-scans", files=[("images", ("shelf.jpg", b"one", "image/jpeg"))]
    )
    result = client.get(f"/api/v1/ai/wine-shop/shelf-scans/{started.json()['id']}").json()["result"]
    assert [bottle["name"] for bottle in result["bottles"]] == ["Soave"]
    assert "Sezioni della foto non lette: 1" in result["summary"]
    audit = client.get("/api/v1/ai/audit").json()
    assert len(audit) == 3
    assert any("unusable answer" in entry["summary"] for entry in audit)
    # The cost shown for the scan is the sum of every billed call, the unusable one included.
    assert Decimal(result["estimated_cost_usd"]) == sum(
        (Decimal(entry["estimated_cost_usd"]) for entry in audit), Decimal("0")
    )
    assert Decimal(result["estimated_cost_usd"]) > 0


def test_shelf_label_points_snap_onto_the_nearest_label():
    from PIL import Image, ImageDraw

    from app.services.wine_image_recognition import label_snapper

    # Dark glass with five pale labels, 100 px apart, centred at x = 50, 150, ... and y = 150.
    image = Image.new("RGB", (500, 300), (20, 15, 12))
    draw = ImageDraw.Draw(image)
    for left in range(20, 500, 100):
        draw.rectangle((left, 100, left + 60, 200), fill=(235, 225, 200))
    buffer = BytesIO()
    image.save(buffer, "PNG")
    snap = label_snapper(buffer.getvalue())

    # A point near the edge between two labels, and low on the label, lands on the label centre.
    x, y = snap(185 / 500, 190 / 300, 60 / 500, 100 / 300)
    assert abs(x * 500 - 150) <= 3 and abs(y * 300 - 150) <= 3
    x, y = snap(330 / 500, 120 / 300, 60 / 500, 100 / 300)
    assert abs(x * 500 - 350) <= 3 and abs(y * 300 - 150) <= 3
    # Unreadable image data leaves the model's point as it is.
    assert label_snapper(b"not an image")(0.3, 0.4, 0.1, 0.1) == (0.3, 0.4)


def run_bottle_photos_inline(monkeypatch):
    from app.api.routes import bottle_photos as bottle_routes
    from app.services import bottle_photo_import

    monkeypatch.setattr(bottle_photo_import, "submit", lambda task, *args: task(*args))
    monkeypatch.setattr(bottle_photo_import, "SessionLocal", TestingSessionLocal)
    monkeypatch.setattr(bottle_photo_import, "MAX_PARALLEL_PHOTOS", 1)
    monkeypatch.setattr(bottle_routes, "model_view_image", lambda content: (b"photo-" + content, (1000, 800)))


def test_bottle_photos_are_read_counted_matched_and_added_to_the_cellar(monkeypatch):
    from app.api.routes import ai as ai_routes
    from app.models import WineCatalogEntry

    client = TestClient(app)
    assert register(client).status_code == 201
    assert client.patch("/api/v1/ai/settings", json={"openai_api_key": "sk-test"}).status_code == 200
    barolo = client.post(
        "/api/v1/wines",
        json={"name": "Barolo", "producer": "Vietti", "vintage": "2019", "quantity": 2, "status": "Delivered"},
    ).json()
    with TestingSessionLocal() as db:
        db.add(WineCatalogEntry(name="Sassicaia", producer="Tenuta San Guido", region="Bolgheri", type="Red", country="Italia", search_text="sassicaia tenuta san guido"))
        db.commit()
    run_bottle_photos_inline(monkeypatch)

    def wine(name, producer, vintage, count, confidence="high"):
        return {
            "name": name, "producer": producer, "vintage": vintage, "format": "", "style": "Red", "region": "",
            "bottle_count": count, "confidence": confidence, "center_x": 300, "center_y": 400,
            "label_width": 80, "label_height": 120,
        }

    readings = {
        b"photo-one": [wine("Barolo", "Vietti", "2019", 2), wine("Sassicaia", "Tenuta San Guido", "2019", 1)],
        # The other photo shows one more Barolo, and something unreadable.
        b"photo-two": [wine("Barolo", "Vietti", "2019", 1, "medium"), wine("", "", "", 1, "low")],
    }

    def fake_create_response(*args, **kwargs):
        image = kwargs["input_images"][0][1]
        assert "1000 pixels wide and 800 pixels high" in args[2]
        return OpenAIResponse(
            text=json.dumps({"wines": readings[image]}),
            usage=TokenUsage(input_tokens=1200, output_tokens=300, total_tokens=1500),
            model="gpt-5.5",
        )

    monkeypatch.setattr(ai_routes, "create_response", fake_create_response)
    started = client.post(
        "/api/v1/bottle-photos/scans",
        files=[("images", ("one.jpg", b"one", "image/jpeg")), ("images", ("two.jpg", b"two", "image/jpeg"))],
    )
    assert started.status_code == 202, started.text
    job = client.get(f"/api/v1/bottle-photos/scans/{started.json()['id']}").json()
    assert (job["status"], job["photos_total"], job["photos_done"], job["wines_found"]) == ("done", 2, 2, 2)
    rows = {row["name"]: row for row in job["result"]["rows"]}
    # Identical bottles are counted, also across photos; unreadable labels are left out.
    assert set(rows) == {"Barolo", "Sassicaia"}
    assert rows["Barolo"]["quantity"] == 3
    assert rows["Barolo"]["existing_wine"]["wine_id"] == barolo["id"]
    assert rows["Sassicaia"]["existing_wine"] is None
    assert rows["Sassicaia"]["catalog"]["region"] == "Bolgheri"
    audit = client.get("/api/v1/ai/audit").json()
    assert [entry["feature"] for entry in audit].count("bottle_photo_import") == 2

    confirmed = client.post(
        "/api/v1/bottle-photos/confirm",
        json={"rows": [
            {"name": "Barolo", "producer": "Vietti", "vintage": "2019", "quantity": 3, "existing_wine_id": barolo["id"]},
            {"name": "Sassicaia", "producer": "Tenuta San Guido", "vintage": "2019", "quantity": 1, "region": "Bolgheri", "type": "Red", "price": 180},
        ]},
    )
    assert confirmed.status_code == 200, confirmed.text
    result = confirmed.json()
    assert (result["bottles"], result["saved_rows"], result["limit_reached"]) == (4, 2, False)
    assert result["updated_wine_ids"] == [barolo["id"]]
    assert client.get(f"/api/v1/wines/{barolo['id']}").json()["quantity"] == 5
    created = client.get(f"/api/v1/wines/{result['created_wine_ids'][0]}").json()
    # Bottles on the table are already at home: the new wine is in the cellar.
    assert (created["name"], created["quantity"], created["status"], created["region"]) == ("Sassicaia", 1, "Delivered", "Bolgheri")
    lots = client.get(f"/api/v1/inventory/lots?wine_id={barolo['id']}").json()
    assert sum(item["quantity_remaining"] for item in lots) == 5


def test_bottle_photos_debit_ai_credits_by_the_cost_shown(monkeypatch):
    from app.api.routes import ai as ai_routes

    client = TestClient(app)
    assert register(client).status_code == 201
    with TestingSessionLocal() as db:
        user = db.scalar(select(User).where(User.email == "owner@example.com"))
        assert user is not None
        # An ordinary subscriber, not the app administrator: the photos are open to every plan.
        user.is_app_admin = False
        db.add(
            UserAiCreditTransaction(
                user_id=user.id, amount_usd=Decimal("1.000000"), source="purchase", note="Seed AI budget"
            )
        )
        db.commit()
    monkeypatch.setattr(settings, "openai_api_key", "sk-app-test")
    assert client.patch("/api/v1/ai/settings", json={"provider_mode": "credits"}).status_code == 200
    run_bottle_photos_inline(monkeypatch)

    def fake_create_response(*_args, **_kwargs):
        wine = {
            "name": "Barolo", "producer": "Vietti", "vintage": "2019", "format": "", "style": "Red",
            "region": "", "bottle_count": 1, "confidence": "high", "center_x": 300, "center_y": 400,
            "label_width": 80, "label_height": 120,
        }
        return OpenAIResponse(
            text=json.dumps({"wines": [wine]}),
            usage=TokenUsage(input_tokens=1200, output_tokens=300, total_tokens=1500),
            model="gpt-5.5",
        )

    monkeypatch.setattr(ai_routes, "create_response", fake_create_response)
    starting_balance = Decimal(client.get("/api/v1/billing/status").json()["ai_credit_balance_usd"])
    started = client.post(
        "/api/v1/bottle-photos/scans",
        files=[("images", ("one.jpg", b"one", "image/jpeg")), ("images", ("two.jpg", b"two", "image/jpeg"))],
    )
    assert started.status_code == 202, started.text
    job = client.get(f"/api/v1/bottle-photos/scans/{started.json()['id']}").json()
    shown_cost = Decimal(job["result"]["estimated_cost_usd"])
    ending_balance = Decimal(client.get("/api/v1/billing/status").json()["ai_credit_balance_usd"])
    # Both photos are paid from the balance, exactly the total the app shows.
    assert shown_cost > 0
    assert starting_balance - ending_balance == shown_cost


def test_bottle_photos_need_ai_credit_on_the_free_tier(monkeypatch):
    from app.api.routes import ai as ai_routes

    admin_client = TestClient(app)
    assert register(admin_client).status_code == 201
    user_client = TestClient(app)
    assert register(user_client, email="free@example.com", password="strong-password-2").status_code == 201
    pending_user = next(
        user for user in admin_client.get("/api/v1/auth/pending-users").json() if user["email"] == "free@example.com"
    )
    assert admin_client.post(f"/api/v1/auth/pending-users/{pending_user['id']}/approve").status_code == 200
    assert user_client.post("/api/v1/auth/login", json={"email": "free@example.com", "password": "strong-password-2"}).status_code == 200
    run_bottle_photos_inline(monkeypatch)

    def unexpected_ai_call(*args, **kwargs):
        raise AssertionError("A free-tier request without credit must not reach the AI provider")

    monkeypatch.setattr(ai_routes, "create_response", unexpected_ai_call)
    # The welcome credit allows it; once the credit is spent, the free tier is stopped first.
    from app.api.routes import bottle_photos as bottle_routes

    monkeypatch.setattr(bottle_routes, "ai_credit_balance", lambda db, user: Decimal("0"))
    response = user_client.post("/api/v1/bottle-photos/scans", files=[("images", ("one.jpg", b"one", "image/jpeg"))])
    assert response.status_code == 402


def test_shelf_photos_are_split_into_overlapping_sections():
    from PIL import Image

    from app.services.wine_image_recognition import shelf_photo_sections

    def photo(width, height):
        buffer = BytesIO()
        Image.new("RGB", (width, height), "white").save(buffer, "JPEG")
        return buffer.getvalue()

    sections = shelf_photo_sections(photo(1800, 2400))
    boxes = [box for _, box, _ in sections]
    # Each section is sent at the size the vision model sees (short side 768 px) and
    # reports that size, so the label points it returns refer to it.
    assert sections[0][2] == (768, 1024)
    assert len(boxes) == 4
    assert boxes[0][0] == 0.0 and boxes[0][1] == 0.0
    # Neighbouring sections overlap so a bottle on the border is whole in one of them.
    assert boxes[0][0] + boxes[0][2] > boxes[1][0]
    assert all(abs(x + width - 1.0) < 1e-9 for x, _, width, _ in boxes[1::2])
    assert len(shelf_photo_sections(photo(3600, 1200))) == 6
    assert [(box, size) for _, box, size in shelf_photo_sections(photo(600, 800))] == [
        ((0.0, 0.0, 1.0, 1.0), (600, 800))
    ]


def test_wine_shelf_scanner_is_reserved_for_subscribers(monkeypatch):
    from app.api.routes import ai as ai_routes

    admin_client = TestClient(app)
    assert register(admin_client).status_code == 201
    assert admin_client.get("/api/v1/session").json()["wine_shelf_scan_available"] is True

    user_client = TestClient(app)
    assert register(user_client, email="free@example.com", password="strong-password-2").status_code == 201
    pending_user = next(
        user
        for user in admin_client.get("/api/v1/auth/pending-users").json()
        if user["email"] == "free@example.com"
    )
    assert (
        admin_client.post(f"/api/v1/auth/pending-users/{pending_user['id']}/approve").status_code
        == 200
    )
    login = user_client.post(
        "/api/v1/auth/login", json={"email": "free@example.com", "password": "strong-password-2"}
    )
    assert login.status_code == 200
    session_payload = user_client.get("/api/v1/session").json()
    assert session_payload["is_free_tier"] is True
    assert session_payload["wine_shelf_scan_available"] is False

    def unexpected_ai_call(*args, **kwargs):
        raise AssertionError("A free-tier shelf request must not reach the AI provider")

    monkeypatch.setattr(ai_routes, "create_response", unexpected_ai_call)
    scan = user_client.post(
        "/api/v1/ai/wine-shop/shelf-scans",
        files=[("images", ("shelf.jpg", b"one", "image/jpeg"))],
    )
    assert scan.status_code == 402
    question = user_client.post(
        "/api/v1/ai/restaurant-wine-list/ask",
        json={"question": "Quale compro?", "wines": [{"name": "Barolo"}], "setting": "shop"},
    )
    assert question.status_code == 402


def test_wine_shelf_scan_ignores_ownership_when_the_cellar_is_not_used(monkeypatch):
    from app.api.routes import ai as ai_routes

    client = TestClient(app)
    assert register(client).status_code == 201
    assert client.patch("/api/v1/ai/settings", json={"openai_api_key": "sk-test"}).status_code == 200
    run_shelf_scans_inline(monkeypatch, lambda content: [(b"shelf", (0.0, 0.0, 1.0, 1.0), (1000, 1000))])

    def fake_create_response(*args, **kwargs):
        if kwargs.get("input_images"):
            return OpenAIResponse(
                text=(
                    '{"bottles":[{"name":"Soave","producer":"","vintage":"","style":"",'
                    '"region":"","price_text":"","confidence":"certain",'
                    '"center_x":450,"center_y":500,"label_width":100,"label_height":200}]}'
                ),
                usage=TokenUsage(input_tokens=10, output_tokens=10, total_tokens=20),
                model="gpt-5.5",
            )
        assert "Cellar: (not used)" in args[2]
        return OpenAIResponse(
            text='{"summary":"","ranking":[],"owned_indexes":[0]}',
            usage=TokenUsage(input_tokens=10, output_tokens=10, total_tokens=20),
            model="gpt-5.5",
        )

    monkeypatch.setattr(ai_routes, "create_response", fake_create_response)
    started = client.post(
        "/api/v1/ai/wine-shop/shelf-scans",
        files=[("images", ("shelf.jpg", b"one", "image/jpeg"))],
    )
    assert started.status_code == 202, started.text
    result = client.get(f"/api/v1/ai/wine-shop/shelf-scans/{started.json()['id']}").json()["result"]
    assert result["bottles"][0]["owned"] is False
    assert result["bottles"][0]["confidence"] == "low"


def test_pairing_ai_suggests_dishes_for_a_selected_wine(monkeypatch):
    from app.api.routes import ai as ai_routes

    client = TestClient(app)
    assert register(client).status_code == 201
    assert (
        client.patch(
            "/api/v1/ai/settings", json={"openai_api_key": "sk-test"}
        ).status_code
        == 200
    )
    wine = client.post(
        "/api/v1/wines",
        json={
            "name": "Etna Rosso",
            "producer": "Produttore",
            "vintage": "2020",
            "quantity": 1,
            "price": 32,
            "status": "Delivered",
            "type": "Red",
        },
    )
    assert wine.status_code == 201

    def fake_create_response(*args, **kwargs):
        assert "Etna Rosso" in args[2]
        assert "crostacei" in args[2]
        return OpenAIResponse(
            text='{"summary":"Tre idee leggere e mediterranee.","cellar_matches":[],"market_recommendations":{"low":[],"medium":[],"high":[]},"dish_recommendations":[{"name":"Melanzane alla parmigiana","description":"Versione vegetariana.","why_it_works":"La freschezza sostiene il pomodoro.","dietary_note":"Senza crostacei."}]}',
            usage=TokenUsage(input_tokens=100, output_tokens=50, total_tokens=150),
            model="gpt-5.5",
        )

    monkeypatch.setattr(ai_routes, "create_response", fake_create_response)
    pairing = client.post(
        "/api/v1/ai/pairing",
        json={
            "target_wine_id": wine.json()["id"],
            "dietary_preferences": "vegetariano",
            "allergies": "crostacei",
        },
    )
    assert pairing.status_code == 200
    assert pairing.json()["dish_recommendations"][0]["name"] == "Melanzane alla parmigiana"
    assert pairing.json()["cellar_matches"] == []
    assert pairing.json()["market_recommendations"] == {"low": [], "medium": [], "high": []}
    assert client.get("/api/v1/ai/audit").json()[0]["feature"] == "pairing_dishes"


def test_pairing_restaurant_mode_can_prefer_local_market_wines(monkeypatch):
    from app.api.routes import ai as ai_routes

    client = TestClient(app)
    assert register(client).status_code == 201
    assert (
        client.patch(
            "/api/v1/ai/settings", json={"openai_api_key": "sk-test", "pairing_model": "gpt-5.5"}
        ).status_code
        == 200
    )

    def fake_create_response(*args, **kwargs):
        assert args[0] == "gpt-5.5"
        assert "market_only: true" in args[2]
        assert "preferire_vini_locali: true" in args[2]
        assert "origine_locale: Toscana" in args[2]
        text = (
            '{"summary":"Per una bistecca in Toscana conviene restare su rossi locali.",'
            '"cellar_matches":[],'
            '"market_recommendations":{"low":[{"name":"Chianti Classico","producer":"Prod","price_hint":"entro 30 CHF","reason":"Rosso locale adatto alla carne."}],"medium":[],"high":[]}}'
        )
        return OpenAIResponse(
            text=text, usage=TokenUsage(input_tokens=100, output_tokens=50, total_tokens=150)
        )

    monkeypatch.setattr(ai_routes, "create_response", fake_create_response)

    pairing = client.post(
        "/api/v1/ai/pairing",
        json={
            "dish": "Bistecca",
            "market_only": True,
            "prefer_local_wines": True,
            "local_origin": "Toscana",
        },
    )
    assert pairing.status_code == 200
    assert pairing.json()["cellar_matches"] == []
    assert pairing.json()["market_recommendations"]["low"][0]["name"] == "Chianti Classico"


def test_buying_advice_uses_deadline_location_and_verified_product_pages(monkeypatch):
    from app.api.routes import ai as ai_routes

    client = TestClient(app)
    assert register(client).status_code == 201
    assert (
        client.patch(
            "/api/v1/ai/settings", json={"openai_api_key": "sk-test", "pairing_model": "gpt-5.5"}
        ).status_code
        == 200
    )

    def fake_create_response(*args, **kwargs):
        assert kwargs["web_search"] is True
        assert kwargs["web_search_use_default_location"] is False
        assert kwargs["web_search_context_size"] == "low"
        assert kwargs["reasoning_effort"] == "low"
        assert kwargs["max_output_tokens"] == 3600
        assert kwargs["max_tool_calls"] == 4
        assert "available for pickup or delivery today" in args[2]
        assert "Buyer location: Lugano, Svizzera" in args[2]
        assert "CHF 75" in args[2]
        assert "Wine type: Red" in args[2]
        assert "Requested region or appellation: Ticino" in args[2]
        assert '"body":72' in args[2]
        return OpenAIResponse(
            text=(
                '{"summary":"Una proposta locale pronta da bere.","warning":"Confermare il ritiro.",'
                '"recommendations":[{"name":"Merlot del Ticino","producer":"Produttore",'
                '"vintage":"2021","merchant":"Enoteca Lugano","merchant_type":"local_shop",'
                '"price":"42.00","currency":"CHF","availability":"Disponibile, ritiro da confermare",'
                '"delivery_estimate":"Oggi con ritiro","source_url":"https://example.com/wine/merlot",'
                '"reason":"Gia pronto e vicino.","local":true,"confidence":"medium"},'
                '{"name":"Senza fonte","producer":"","vintage":"","merchant":"Negozio",'
                '"merchant_type":"online","price":"30","currency":"CHF","availability":"",'
                '"delivery_estimate":"","source_url":"","reason":"","local":false,"confidence":"low"}]}'
            ),
            usage=TokenUsage(input_tokens=100, output_tokens=50, total_tokens=150),
            web_sources=({"url": "https://example.com/wine/merlot", "title": "Merlot"},),
            web_search_calls=1,
            model="gpt-5.5",
        )

    monkeypatch.setattr(ai_routes, "create_response", fake_create_response)
    monkeypatch.setattr(
        ai_routes,
        "compact_taste_context",
        lambda *args, **kwargs: {
            "category": "Red",
            "confidence": 0.75,
            "dimensions": {"body": 72},
        },
    )
    response = client.post(
        "/api/v1/ai/buying-advice",
        json={
            "purpose": "drink_now",
            "needed_by": "today",
            "check_availability": True,
            "location": "Lugano, Svizzera",
            "max_price_chf": 75,
            "wine_type": "Red",
            "region": "Ticino",
            "use_taste_profile": True,
        },
    )
    assert response.status_code == 200
    body = response.json()
    assert body["model"] == "gpt-5.5"
    assert body["profile_applied"] is True
    assert len(body["recommendations"]) == 1
    assert body["recommendations"][0]["merchant"] == "Enoteca Lugano"
    assert body["recommendations"][0]["local"] is True
    assert body["recommendations"][0]["source_url"] == "https://example.com/wine/merlot"

    audit = client.get("/api/v1/ai/audit").json()
    entry = next(item for item in audit if item["feature"] == "buying_advice")
    assert any(
        source.get("url") == "https://example.com/wine/merlot" for source in entry["sources"]
    )


def test_buying_advice_can_recommend_by_taste_without_location_or_stock(monkeypatch):
    from app.api.routes import ai as ai_routes

    client = TestClient(app)
    assert register(client).status_code == 201
    assert (
        client.patch(
            "/api/v1/ai/settings", json={"openai_api_key": "sk-test", "pairing_model": "gpt-5.5"}
        ).status_code
        == 200
    )

    def fake_create_response(*args, **kwargs):
        assert kwargs["web_search"] is True
        assert kwargs["web_search_context_size"] == "low"
        assert kwargs["reasoning_effort"] == "low"
        assert kwargs["max_output_tokens"] == 2800
        assert kwargs["max_tool_calls"] == 2
        assert "Check current retail availability: no" in args[2]
        assert "Buyer location: not provided or needed" in args[2]
        return OpenAIResponse(
            text=(
                '{"summary":"Una selezione costruita sul profilo personale.","warning":"",'
                '"recommendations":[{"name":"Barolo Test","producer":"Produttore",'
                '"vintage":"2020","merchant":"","merchant_type":"online","price":"",'
                '"currency":"CHF","availability":"","delivery_estimate":"",'
                '"source_url":"https://example.com/producer/barolo",'
                '"reason":"Struttura e acidita coerenti con il profilo.",'
                '"local":false,"confidence":"high"}]}'
            ),
            usage=TokenUsage(input_tokens=100, output_tokens=50, total_tokens=150),
            web_sources=({"url": "https://example.com/producer/barolo", "title": "Barolo"},),
            web_search_calls=1,
            model="gpt-5.5",
        )

    monkeypatch.setattr(ai_routes, "create_response", fake_create_response)
    monkeypatch.setattr(
        ai_routes,
        "compact_taste_context",
        lambda *args, **kwargs: {"confidence": 0.8, "dimensions": {"acidity": 76}},
    )
    response = client.post(
        "/api/v1/ai/buying-advice",
        json={
            "purpose": "cellar",
            "needed_by": "can_wait",
            "location": "",
            "wine_type": "Red",
            "use_taste_profile": True,
            "check_availability": False,
        },
    )

    assert response.status_code == 200
    body = response.json()
    assert body["availability_checked"] is False
    assert body["profile_applied"] is True
    assert body["recommendations"][0]["name"] == "Barolo Test"
    assert body["recommendations"][0]["merchant"] == ""


def test_buying_advice_requires_location_only_for_availability_search():
    client = TestClient(app)
    assert register(client).status_code == 201
    response = client.post(
        "/api/v1/ai/buying-advice",
        json={
            "purpose": "drink_now",
            "needed_by": "today",
            "check_availability": True,
            "location": "",
        },
    )
    assert response.status_code == 422
    assert response.json()["detail"] == "Location is required when checking current availability"


def test_ai_usage_summarizes_current_user_costs():
    client = TestClient(app)
    assert register(client).status_code == 201
    session = client.get("/api/v1/session").json()

    with TestingSessionLocal() as db:
        db.add(
            AiAuditLog(
                household_id=uuid.UUID(session["active_household_id"]),
                user_id=uuid.UUID(session["user_id"]),
                entity_type="wine",
                entity_id=uuid.uuid4(),
                feature="ai_notes",
                model="gpt-5.4-mini",
                outcome="success",
                summary="Generated notes",
                input_tokens=1000,
                cached_input_tokens=100,
                output_tokens=250,
                total_tokens=1250,
                estimated_cost_usd=Decimal("0.001800"),
                created_at=datetime.now(UTC),
            ),
        )
        db.commit()

    usage = client.get("/api/v1/ai/usage")
    assert usage.status_code == 200
    assert usage.json()["today"]["requests"] == 1
    assert usage.json()["today"]["input_tokens"] == 1000
    assert usage.json()["today"]["cached_input_tokens"] == 100
    assert usage.json()["today"]["output_tokens"] == 250
    assert usage.json()["today"]["estimated_cost_usd"] == "0.001800"


def test_deleting_user_removes_only_households_without_remaining_members():
    admin_client = TestClient(app)
    member_client = TestClient(app)
    assert register(admin_client).status_code == 201
    assert (
        register(
            member_client, email="member@example.com", password="strong-password-2"
        ).status_code
        == 201
    )

    pending_users = admin_client.get("/api/v1/auth/pending-users").json()
    member_id = pending_users[0]["id"]
    assert admin_client.post(f"/api/v1/auth/pending-users/{member_id}/approve").status_code == 200

    with TestingSessionLocal() as db:
        admin = db.query(User).filter(User.email == "owner@example.com").one()
        member = db.query(User).filter(User.email == "member@example.com").one()
        admin_household = (
            db.query(Household).join(Membership).filter(Membership.user_id == admin.id).one()
        )
        member_household = (
            db.query(Household).join(Membership).filter(Membership.user_id == member.id).one()
        )
        db.add(Membership(user_id=member.id, household_id=admin_household.id, role="member"))
        db.commit()
        member_household_id = member_household.id
        admin_household_id = admin_household.id

    deleted = admin_client.delete(f"/api/v1/auth/users/{member_id}")
    assert deleted.status_code == 204

    with TestingSessionLocal() as db:
        assert db.get(Household, member_household_id) is None
        assert db.get(Household, admin_household_id) is not None


def test_luna_bottle_recognition_requires_confirmation(monkeypatch):
    client = TestClient(app)
    assert register(client).status_code == 201
    with TestingSessionLocal() as db:
        user = db.scalar(select(User).where(User.email == "owner@example.com"))
        assert user is not None
        user.can_use_label_recognition = True
        db.commit()

    monkeypatch.setattr(
        catalog_route,
        "recognize_wine_from_image",
        lambda *_args, **_kwargs: (
            recognized_bottle_payload(
                producer="Tenuta Conferma",
                wine_name="Cuvée Catalogo",
                appellation="Conferma DOC",
                region="Regione Test",
            ),
            "req_luna_test",
        ),
    )
    response = client.post(
        "/api/v1/wines/catalog/recognize-bottle",
        data={"locale": "it"},
        files={"image": ("bottle.jpg", b"image bytes", "image/jpeg")},
    )
    assert response.status_code == 200
    payload = response.json()
    assert payload["status"] == "recognized"
    assert payload["producer"] == "Tenuta Conferma"
    assert payload["needs_user_confirmation"] is True
    confirmed = client.post(
        "/api/v1/wines/catalog/recognition/confirm",
        json={"recognition_id": payload["recognition_id"], "corrected": False},
    )
    assert confirmed.status_code == 200
    assert confirmed.json()["catalog_status"] == "pending"
    assert confirmed.json()["sensory_profile_status"] == "pending"
    with TestingSessionLocal() as db:
        assert db.scalar(select(Wine)) is None
        log = db.get(WineRecognitionLog, uuid.UUID(payload["recognition_id"]))
        assert log is not None
        assert log.response_payload["confirmed"] is True
        assert log.response_payload["corrected"] is False
        catalog_entry = db.scalar(
            select(WineCatalogEntry).where(
                WineCatalogEntry.name == "Cuvée Catalogo",
                WineCatalogEntry.producer == "Tenuta Conferma",
            )
        )
        assert catalog_entry is not None
        assert catalog_entry.is_active is False
        assert catalog_entry.source == "confirmed_recognition"
        assert catalog_entry.country == "Italia"
        identity = db.scalar(
            select(SharedWineIdentity).where(
                SharedWineIdentity.name == "Cuvée Catalogo",
                SharedWineIdentity.producer == "Tenuta Conferma",
                SharedWineIdentity.vintage == "2019",
            )
        )
        assert identity is not None
        sensory_profile = db.scalar(
            select(WineSensoryProfile).where(WineSensoryProfile.identity_id == identity.id)
        )
        assert sensory_profile is not None
        assert sensory_profile.generation_status == "pending"

    repeated = client.post(
        "/api/v1/wines/catalog/recognition/confirm",
        json={
            "recognition_id": payload["recognition_id"],
            "corrected": True,
            "candidate": {
                "producer": "Tentativo Duplicato",
                "wine_name": "Altro Vino",
                "vintage": "2020",
            },
        },
    )
    assert repeated.status_code == 200
    with TestingSessionLocal() as db:
        duplicates = list(
            db.scalars(
                select(WineCatalogEntry).where(
                    WineCatalogEntry.name == "Cuvée Catalogo",
                    WineCatalogEntry.producer == "Tenuta Conferma",
                )
            )
        )
        assert len(duplicates) == 1
        assert (
            db.scalar(
                select(WineCatalogEntry).where(
                    WineCatalogEntry.producer == "Tentativo Duplicato"
                )
            )
            is None
        )

    monkeypatch.setattr(
        catalog_route,
        "recognize_wine_from_image",
        lambda *_args, **_kwargs: (
            recognized_bottle_payload(
                producer="",
                wine_name="Solo Nome Etichetta",
                appellation="",
                region="",
                country="",
            ),
            "req_luna_weak",
        ),
    )
    weak = client.post(
        "/api/v1/wines/catalog/recognize-bottle",
        data={"locale": "it"},
        files={"image": ("weak.jpg", b"image bytes", "image/jpeg")},
    )
    weak_confirmation = client.post(
        "/api/v1/wines/catalog/recognition/confirm",
        json={"recognition_id": weak.json()["recognition_id"], "corrected": False},
    )
    assert weak_confirmation.status_code == 200
    assert weak_confirmation.json()["catalog_status"] == "skipped"
    with TestingSessionLocal() as db:
        assert (
            db.scalar(
                select(WineCatalogEntry).where(
                    WineCatalogEntry.name == "Solo Nome Etichetta"
                )
            )
            is None
        )


def test_luna_bottle_recognition_debits_ai_credits(monkeypatch):
    from app.api.routes import ai as ai_routes

    client = TestClient(app)
    assert register(client).status_code == 201
    with TestingSessionLocal() as db:
        user = db.scalar(select(User).where(User.email == "owner@example.com"))
        assert user is not None
        user.can_use_label_recognition = True
        db.add(
            UserAiCreditTransaction(
                user_id=user.id,
                amount_usd=Decimal("1.000000"),
                source="purchase",
                note="Seed AI budget",
            )
        )
        db.commit()

    monkeypatch.setattr(settings, "openai_api_key", "sk-app-test")

    def fake_create_response(*_args, **kwargs):
        assert len(kwargs["input_images"]) == 1
        return OpenAIResponse(
            text=json.dumps(recognized_bottle_payload()),
            usage=TokenUsage(input_tokens=2000, output_tokens=400, total_tokens=2400),
            request_id="req_billed_luna",
        )

    def fake_recognize(_content, **kwargs):
        response = kwargs["response_factory"](
            system_prompt="Recognize the wine bottle.",
            user_prompt="Extract the visible label.",
            json_schema={"type": "object"},
            input_images=[("image/jpeg", b"optimized image")],
            max_output_tokens=1800,
            timeout_seconds=30,
        )
        return recognized_bottle_payload(), response.request_id

    monkeypatch.setattr(ai_routes, "create_response", fake_create_response)
    monkeypatch.setattr(catalog_route, "recognize_wine_from_image", fake_recognize)
    starting_balance = Decimal(client.get("/api/v1/billing/status").json()["ai_credit_balance_usd"])
    response = client.post(
        "/api/v1/wines/catalog/recognize-bottle",
        files={"image": ("bottle.jpg", b"image bytes", "image/jpeg")},
    )
    assert response.status_code == 200
    ending_balance = Decimal(client.get("/api/v1/billing/status").json()["ai_credit_balance_usd"])
    assert ending_balance < starting_balance
    assert Decimal(response.json()["estimated_cost_usd"]) == starting_balance - ending_balance
    audit_payload = client.get("/api/v1/ai/audit")
    assert audit_payload.status_code == 200
    recognition_audit = next(
        entry for entry in audit_payload.json() if entry["feature"] == "wine_image_recognition"
    )
    assert Decimal(recognition_audit["estimated_cost_usd"]) == starting_balance - ending_balance

    with TestingSessionLocal() as db:
        audit = db.scalar(select(AiAuditLog).where(AiAuditLog.feature == "wine_image_recognition"))
        assert audit is not None
        assert audit.estimated_cost_usd == starting_balance - ending_balance
        assert audit.sources[-1]["provider_source"] == "credits"
        log = db.get(WineRecognitionLog, uuid.UUID(response.json()["recognition_id"]))
        assert log is not None
        assert Decimal(log.response_payload["charged_cost_usd"]) == audit.estimated_cost_usd


def test_luna_bottle_recognition_returns_ambiguous_candidates(monkeypatch):
    client = TestClient(app)
    assert register(client).status_code == 201
    with TestingSessionLocal() as db:
        user = db.scalar(select(User).where(User.email == "owner@example.com"))
        assert user is not None
        user.can_use_label_recognition = True
        db.commit()
    ambiguous = recognized_bottle_payload(
        status="ambiguous",
        alternative_candidates=[recognized_bottle_payload(producer="Other Estate", vintage="2020")],
    )
    monkeypatch.setattr(
        catalog_route,
        "recognize_wine_from_image",
        lambda *_args, **_kwargs: (ambiguous, "req_ambiguous"),
    )
    response = client.post(
        "/api/v1/wines/catalog/recognize-bottle",
        files={"image": ("bottle.jpg", b"image bytes", "image/jpeg")},
    )
    assert response.status_code == 200
    assert response.json()["status"] == "ambiguous"
    assert len(response.json()["alternative_candidates"]) == 1


def test_luna_provider_error_is_non_blocking(monkeypatch):
    client = TestClient(app)
    assert register(client).status_code == 201
    with TestingSessionLocal() as db:
        user = db.scalar(select(User).where(User.email == "owner@example.com"))
        assert user is not None
        user.can_use_label_recognition = True
        db.commit()

    def timeout_luna(*_args, **_kwargs):
        raise HTTPException(status_code=502, detail="OpenAI request failed")

    monkeypatch.setattr(catalog_route, "recognize_wine_from_image", timeout_luna)
    response = client.post(
        "/api/v1/wines/catalog/recognize-bottle",
        files={"image": ("bottle.jpg", b"image bytes", "image/jpeg")},
    )
    assert response.status_code == 200
    assert response.json()["status"] == "error"


def test_cellartracker_csv_import_maps_cellar_data():
    client = TestClient(app)
    assert register(client).status_code == 201
    csv_text = (
        '"iWine","Type","Color","Category","Size","Currency","Value","Price","Quantity","Pending","Vintage","Wine","Producer","Varietal","MasterVarietal","Vineyard","Country","Region","SubRegion","Appellation","BeginConsume","EndConsume","WindowSource","PNotes","WA","WAWeb"\n'
        '"5693982","Red","Red","Dry","750ml","EUR","37,4331","37,4331","4","0","2021","Azienda Mondo Ronco dei Ciliegi Riserva","Azienda Mondo","Red Bordeaux Blend","Red Bordeaux Blend","Unknown","Switzerland","Ticino","Unknown","Ticino","2025","2032","Community Average","Private cellar note","94","https://example.com/wa"\n'
        '"4298059","White - Sparkling","White","Sparkling","750ml","EUR","240","240","1","0","1001","Krug Champagne Brut Grande Cuvée Edition 170ème","Krug","Champagne Blend","Champagne Blend","Unknown","France","Champagne","Unknown","Champagne","9999","9999","Community Average","","",""\n'
    )
    preview = client.post("/api/v1/imports/cellartracker/preview", json={"csv_text": csv_text})
    assert preview.status_code == 200, preview.text
    assert preview.json()["format"] == "cellartracker"
    assert preview.json()["wine_new"] == 2
    assert preview.json()["free_tier_label_limit"] is None

    response = client.post(
        "/api/v1/imports/cellartracker?mode=skip_duplicates", json={"csv_text": csv_text}
    )
    assert response.status_code == 200, response.text
    assert response.json()["wines_imported"] == 2
    wines = client.get("/api/v1/wines").json()
    mondo = next(wine for wine in wines if wine["producer"] == "Azienda Mondo")
    assert mondo["quantity"] == 4
    assert mondo["currency"] == "EUR"
    assert mondo["price"] == "37.43"
    assert mondo["current_value"] == "37.43"
    assert mondo["format"] == "Bottle (750ml)"
    assert mondo["type"] == "Red"
    assert mondo["region"] == "Ticino"
    assert mondo["appellation"] == "Ticino"
    assert mondo["drink_from"] == 2025
    assert mondo["drink_to"] == 2032
    assert mondo["grapes"] == [{"name": "Red Bordeaux Blend"}]
    assert mondo["scores"] == [
        {"critic": "Wine Advocate", "score": "94", "note": "https://example.com/wa"}
    ]
    assert next(wine for wine in wines if wine["producer"] == "Krug")["vintage"] == "NV"


def _cellartracker_positions(wine: dict) -> dict[tuple[str, str], int]:
    return {
        (item["location_name"], item["bin_name"]): item["quantity"]
        for item in wine["storage_allocations"]
    }


def test_cellartracker_csv_import_keeps_locations_and_bins():
    client = TestClient(app)
    assert register(client).status_code == 201
    header = '"iWine","Color","Size","Quantity","Vintage","Wine","Producer","Location","Bin"\n'
    csv_text = header + (
        '"1","Red","750ml","4","2016","Barolo Riserva","Giacosa","Cantina","A3-2"\n'
        '"1","Red","750ml","2","2016","Barolo Riserva","Giacosa","Frigo cucina",""\n'
        '"2","White","750ml","3","2021","Fendant","Bonvin","Unknown","Unknown"\n'
    )
    preview = client.post("/api/v1/imports/cellartracker/preview", json={"csv_text": csv_text})
    assert preview.status_code == 200, preview.text
    assert preview.json()["wines_total"] == 2

    imported = client.post("/api/v1/imports/cellartracker", json={"csv_text": csv_text})
    assert imported.status_code == 200, imported.text
    assert imported.json()["wines_imported"] == 2
    wines = {wine["name"]: wine for wine in client.get("/api/v1/wines").json()}
    barolo = wines["Barolo Riserva"]
    assert barolo["quantity"] == 6
    assert _cellartracker_positions(barolo) == {("Cantina", "A3-2"): 4, ("Frigo cucina", ""): 2}
    fendant = wines["Fendant"]
    assert fendant["quantity"] == 3
    assert _cellartracker_positions(fendant) == {("", ""): 3}

    # A second import of the same export does not create duplicate locations.
    again = client.post(
        "/api/v1/imports/cellartracker?mode=update_existing", json={"csv_text": csv_text}
    )
    assert again.status_code == 200, again.text
    locations = client.get("/api/v1/storage/locations").json()
    assert sorted(location["name"] for location in locations) == ["Cantina", "Frigo cucina"]
    assert [bin_["name"] for location in locations if location["name"] == "Cantina" for bin_ in location["bins"]] == ["A3-2"]
    barolo = next(wine for wine in client.get("/api/v1/wines").json() if wine["name"] == "Barolo Riserva")
    assert _cellartracker_positions(barolo) == {("Cantina", "A3-2"): 4, ("Frigo cucina", ""): 2}


def test_cellartracker_bottle_export_counts_one_bottle_per_row():
    client = TestClient(app)
    assert register(client).status_code == 201
    csv_text = (
        '"iInventory","iWine","Color","Size","Vintage","Wine","Producer","Location","Bin"\n'
        '"10","1","Red","750ml","2019","Merlot del Ticino","Gialdi","Cantina","B1"\n'
        '"11","1","Red","750ml","2019","Merlot del Ticino","Gialdi","Cantina","B1"\n'
        '"12","1","Red","750ml","2019","Merlot del Ticino","Gialdi","Cantina","B2"\n'
    )
    imported = client.post("/api/v1/imports/cellartracker", json={"csv_text": csv_text})
    assert imported.status_code == 200, imported.text
    assert imported.json()["wines_imported"] == 1
    merlot = client.get("/api/v1/wines").json()[0]
    assert merlot["quantity"] == 3
    assert _cellartracker_positions(merlot) == {("Cantina", "B1"): 2, ("Cantina", "B2"): 1}


def test_cellartracker_update_without_locations_keeps_vinaris_positions():
    client = TestClient(app)
    assert register(client).status_code == 201
    with_location = (
        '"iWine","Color","Size","Quantity","Vintage","Wine","Producer","Location","Bin"\n'
        '"1","Red","750ml","3","2018","Chianti Classico","Fontodi","Cantina","C1"\n'
    )
    assert client.post("/api/v1/imports/cellartracker", json={"csv_text": with_location}).status_code == 200
    without_location = (
        '"iWine","Color","Size","Quantity","Vintage","Wine","Producer"\n'
        '"1","Red","750ml","5","2018","Chianti Classico","Fontodi"\n'
    )
    updated = client.post(
        "/api/v1/imports/cellartracker?mode=update_existing", json={"csv_text": without_location}
    )
    assert updated.status_code == 200, updated.text
    chianti = client.get("/api/v1/wines").json()[0]
    assert chianti["quantity"] == 5
    assert _cellartracker_positions(chianti) == {("Cantina", "C1"): 3, ("", ""): 2}


def test_merchant_directory_registers_and_reuses_wine_and_wishlist_merchants():
    client = TestClient(app)
    assert register(client).status_code == 201

    wine = client.post(
        "/api/v1/wines",
        json={"name": "Merchant Test", "merchant": "  Enoteca   Rossi  "},
    )
    assert wine.status_code == 201, wine.text
    assert wine.json()["merchant"] == "Enoteca Rossi"

    wishlist = client.post(
        "/api/v1/wishlist",
        json={"name": "Wishlist merchant", "merchant": "enoteca rossi"},
    )
    assert wishlist.status_code == 201, wishlist.text
    assert wishlist.json()["merchant"] == "Enoteca Rossi"

    merchants = client.get("/api/v1/merchants")
    assert merchants.status_code == 200, merchants.text
    assert [merchant["name"] for merchant in merchants.json()] == ["Enoteca Rossi"]


def test_cellartracker_csv_import_decodes_windows_1252_accents():
    client = TestClient(app)
    assert register(client).status_code == 201
    csv_text = (
        '"iWine","Color","Category","Size","Currency","Quantity","Vintage","Wine","Producer"\n'
        '"1","White","Sparkling","750ml","CHF","1","1001","Krug Champagne Brut Grande Cuvée Edition 170ème","Krug"\n'
    )
    payload = {"csv_base64": base64.b64encode(csv_text.encode("windows-1252")).decode("ascii")}
    imported = client.post("/api/v1/imports/cellartracker", json=payload)
    assert imported.status_code == 200, imported.text
    wine = client.get("/api/v1/wines").json()[0]
    assert wine["name"] == "Krug Champagne Brut Grande Cuvée Edition 170ème"


def test_half_star_personal_rating_survives_tasting_changes():
    from app.models.taste_profile import UserWineRating

    client = TestClient(app)
    assert register(client).status_code == 201
    created = client.post(
        "/api/v1/wines",
        json={"name": "Personal stars", "quantity": 2, "rating": 3.5},
    )
    assert created.status_code == 201
    wine_id = created.json()["id"]
    assert created.json()["rating"] == 3.5
    for invalid in [-0.5, 6.5, 4.25]:
        assert client.patch(f"/api/v1/wines/{wine_id}", json={"rating": invalid}).status_code == 422
        assert client.post("/api/v1/wines", json={"name": "Invalid", "rating": invalid}).status_code == 422
    changed = client.patch(f"/api/v1/wines/{wine_id}", json={"rating": 4.5})
    assert changed.status_code == 200
    assert changed.json()["rating"] == 4.5
    consumed = client.post(
        f"/api/v1/wines/{wine_id}/consume", json={"tasting_rating": 2}
    )
    assert consumed.status_code == 200
    assert consumed.json()["rating"] == 4.5
    tasting_id = consumed.json()["tasting_history"][0]["id"]
    edited = client.patch(
        f"/api/v1/wines/{wine_id}/tastings/{tasting_id}", json={"consumed_at": "2026-10-18", "tasting_rating": 6}
    )
    assert edited.status_code == 200
    assert client.get(f"/api/v1/wines/{wine_id}").json()["rating"] == 4.5
    assert client.get("/api/v1/wines").json()[0]["rating"] == 4.5
    with TestingSessionLocal() as db:
        personal = db.scalar(select(UserWineRating).where(UserWineRating.wine_id == uuid.UUID(wine_id)))
        assert personal is not None
        assert personal.rating == 4.5
    cleared = client.patch(f"/api/v1/wines/{wine_id}", json={"rating": 0})
    assert cleared.status_code == 200
    assert cleared.json()["rating"] == 0
    with TestingSessionLocal() as db:
        assert db.scalar(select(UserWineRating).where(UserWineRating.wine_id == uuid.UUID(wine_id))) is None


def test_tasting_scores_accept_half_points():
    from app.services.wine_consumption import normalized_tasting_rating

    client = TestClient(app)
    assert register(client).status_code == 201
    wine_id = client.post("/api/v1/wines", json={"name": "Half tasting", "quantity": 2}).json()["id"]
    for invalid in [-0.5, 6.5, 4.25]:
        response = client.post(f"/api/v1/wines/{wine_id}/consume", json={"tasting_rating": invalid})
        assert response.status_code == 422
        response = client.post("/api/v1/wishlist/tastings", json={"name": "Wine", "tasting_rating": invalid})
        assert response.status_code == 422
    consumed = client.post(f"/api/v1/wines/{wine_id}/consume", json={"tasting_rating": 4.5})
    assert consumed.status_code == 200, consumed.text
    entry = consumed.json()["tasting_history"][0]
    assert entry["rating"] == 4.5
    # A tasting score never replaces the personal stars.
    assert consumed.json()["rating"] == 0
    edited = client.patch(
        f"/api/v1/wines/{wine_id}/tastings/{entry['id']}",
        json={"consumed_at": "2026-10-18", "tasting_rating": 0.5},
    )
    assert edited.status_code == 200, edited.text
    archive = client.get("/api/v1/wines/tasting-archive").json()["items"]
    assert [item["rating"] for item in archive] == [0.5]
    external = client.post("/api/v1/wishlist/tastings", json={"name": "Friends", "tasting_rating": 5.5})
    assert external.status_code == 201, external.text
    assert external.json()["rating"] == 5.5
    assert [normalized_tasting_rating(value) for value in [None, "x", 4.24, 4.26, 7, -1]] == [
        0,
        0,
        4.0,
        4.5,
        6.0,
        0.0,
    ]


def test_wine_list_and_detail_carry_the_same_tasting_summary():
    client = TestClient(app)
    assert register(client).status_code == 201
    wine_id = client.post("/api/v1/wines", json={"name": "Summary", "quantity": 3}).json()["id"]
    untasted_id = client.post("/api/v1/wines", json={"name": "Untasted", "quantity": 1}).json()["id"]
    first = client.post(
        f"/api/v1/wines/{wine_id}/consume",
        json={"consumed_at": "2025-03-01", "tasting_rating": 5.5},
    )
    assert first.status_code == 200, first.text
    second = client.post(
        f"/api/v1/wines/{wine_id}/consume",
        json={"consumed_at": "2026-01-10", "tasting_rating": 3},
    )
    assert second.status_code == 200, second.text
    expected = {"count": 2, "best_rating": 5.5, "last_consumed_at": "2026-01-10"}
    assert second.json()["tasting_summary"] == expected
    listed = {wine["id"]: wine for wine in client.get("/api/v1/wines").json()}
    assert listed[wine_id]["details_loaded"] is False
    assert listed[wine_id]["tasting_summary"] == expected
    assert listed[untasted_id]["tasting_summary"] == {
        "count": 0,
        "best_rating": 0,
        "last_consumed_at": None,
    }
    assert client.get(f"/api/v1/wines/{wine_id}").json()["tasting_summary"] == expected


def test_cellar_assistant_feedback_is_kept_for_the_app_admin_only(monkeypatch):
    monkeypatch.setattr(settings, "cellar_ai_assistant_enabled", True)
    admin_client = TestClient(app)
    assert register(admin_client).status_code == 201
    rated = admin_client.post(
        "/api/v1/ai/cellar-assistant/feedback",
        json={
            "rating": "down", "question": "  Quanti Barolo ho?  ", "answer": "Non lo so.",
            "comment": "Ne ho tre in cantina", "model": "gpt-6-luna", "tools_used": ["search_wines"],
        },
    )
    assert rated.status_code == 204, rated.text
    assert admin_client.post(
        "/api/v1/ai/cellar-assistant/feedback", json={"rating": "maybe", "question": "?"}
    ).status_code == 422
    feedback = admin_client.get("/api/v1/ai/cellar-assistant/feedback").json()
    assert [(item["rating"], item["question"], item["comment"]) for item in feedback] == [
        ("down", "Quanti Barolo ho?", "Ne ho tre in cantina")
    ]
    assert admin_client.get("/api/v1/ai/cellar-assistant/feedback?rating=up").json() == []

    # Another user rates only if the assistant is theirs, and never reads others' thumbs.
    user_client = TestClient(app)
    assert register(user_client, email="rater@example.com", password="strong-password-2").status_code == 201
    pending_user = next(
        user for user in admin_client.get("/api/v1/auth/pending-users").json() if user["email"] == "rater@example.com"
    )
    assert admin_client.post(f"/api/v1/auth/pending-users/{pending_user['id']}/approve").status_code == 200
    assert user_client.post("/api/v1/auth/login", json={"email": "rater@example.com", "password": "strong-password-2"}).status_code == 200
    assert user_client.get("/api/v1/ai/cellar-assistant/feedback").status_code == 403
    assert user_client.post(
        "/api/v1/ai/cellar-assistant/feedback", json={"rating": "up", "question": "?", "answer": "!"}
    ).status_code == 402


def test_portfolio_history_splits_each_change_into_prices_and_bottles_in_or_out():
    from datetime import timedelta

    from app.models.wine import WineStockMovement, WineValueHistory

    client = TestClient(app)
    assert register(client).status_code == 201
    today = datetime.now(UTC).date()
    bought, revalued, drunk = (today - timedelta(days=days) for days in (30, 20, 10))
    created = client.post(
        "/api/v1/wines",
        json={"name": "Flow test", "quantity": 2, "price": 100, "order_date": bought.isoformat()},
    )
    assert created.status_code == 201, created.text
    wine_id = uuid.UUID(created.json()["id"])
    with TestingSessionLocal() as db:
        wine = db.get(Wine, wine_id)
        assert wine is not None
        db.add(
            WineValueHistory(
                wine_id=wine_id,
                value=Decimal("120"),
                currency="CHF",
                recorded_at=datetime.combine(revalued, datetime.min.time(), tzinfo=UTC),
            )
        )
        db.add(
            WineStockMovement(
                wine_id=wine_id,
                household_id=wine.household_id,
                movement_type="consumption",
                quantity_delta=-1,
                occurred_on=drunk,
            )
        )
        wine.quantity = 1
        wine.current_value = Decimal("120")
        db.commit()

    points = client.get("/api/v1/wines/value-history/portfolio?currency=CHF").json()
    summary = [
        (
            point["recorded_at"][:10],
            Decimal(str(point["value"])),
            Decimal(str(point["price_change"])),
            Decimal(str(point["flow_change"])),
        )
        for point in points
    ]
    # Bought two at 100, revalued to 120 (+40 from prices), one drunk (-120 out).
    assert summary == [
        (bought.isoformat(), 200, 0, 0),
        (revalued.isoformat(), 240, 40, 0),
        (drunk.isoformat(), 120, 0, -120),
    ]
