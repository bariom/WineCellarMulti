"""The cellar reads every wine's sensory traits at once, to filter and sort by them."""

from uuid import UUID

import test_auth_and_wines as harness
from fastapi.testclient import TestClient

from app.main import app
from app.models import Wine, WineSensoryProfile
from app.services.shared_wine_data import resolve_shared_identity


def setup_function():
    harness.setup_function()


def teardown_function():
    harness.teardown_function()


def _wine(client: TestClient, name: str) -> str:
    created = client.post(
        "/api/v1/wines",
        json={"name": name, "producer": "Brezza", "vintage": "2019", "quantity": 1, "price": 30},
    )
    assert created.status_code == 201, created.text
    return created.json()["id"]


def _profile(wine_id: str, dimensions: dict, status: str = "available") -> None:
    with harness.TestingSessionLocal() as db:
        wine = db.get(Wine, UUID(wine_id))
        identity = resolve_shared_identity(db, wine, create=True)
        assert identity is not None
        db.add(
            WineSensoryProfile(
                identity_id=identity.id,
                dimensions=dimensions,
                confidence=0.8,
                generation_status=status,
            )
        )
        db.commit()


def test_cellar_sensory_dimensions_skip_missing_and_pending_profiles_and_stay_in_the_household():
    client = TestClient(app)
    assert harness.register(client).status_code == 201
    fruity = _wine(client, "Barolo Cannubi")
    pending = _wine(client, "Barolo Sarmassa")
    _wine(client, "Langhe Nebbiolo")
    _profile(fruity, {"fruit": 0.8, "tannin": 0.3, "unknown": 0.5})
    _profile(pending, {"fruit": 0.2}, status="pending")

    body = client.get("/api/v1/taste-profile/wines/sensory").json()
    assert body == {"dimensions": {fruity: {"fruit": 0.8, "tannin": 0.3}}}

    stranger = TestClient(app)
    assert harness.register(stranger, email="other@example.com").status_code == 201
    pending = client.get("/api/v1/auth/pending-users").json()[0]
    assert client.post(f"/api/v1/auth/pending-users/{pending['id']}/approve").status_code == 200
    login = {"email": "other@example.com", "password": "strong-password-1"}
    assert stranger.post("/api/v1/auth/login", json=login).status_code == 200
    assert stranger.get("/api/v1/taste-profile/wines/sensory").json() == {"dimensions": {}}
