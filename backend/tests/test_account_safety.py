"""Access by file import, links in emails, subscriptions of deleted accounts, blocked event loop."""

import asyncio
import inspect
import io
from datetime import UTC, datetime, timedelta
from urllib.error import HTTPError, URLError

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from starlette.requests import Request
from test_auth_and_wines import TestingSessionLocal, register
from test_auth_and_wines import setup_function as setup_function  # noqa: F401
from test_auth_and_wines import teardown_function as teardown_function  # noqa: F401

from app.api.routes import auth as auth_routes
from app.api.routes.ai import scan_restaurant_wine_list
from app.api.routes.catalog import recognize_wine_bottle
from app.api.routes.spreadsheet_imports import import_spreadsheet, preview_spreadsheet
from app.core.config import settings
from app.main import app
from app.models import HouseholdInvite, Membership, StripeCheckoutSession, User
from app.services import stripe_subscriptions


@pytest.mark.parametrize("mode", ["skip_duplicates", "update_existing", "add_all", "replace_all"])
def test_json_import_never_touches_members_or_invites(mode):
    owner = TestClient(app)
    assert register(owner).status_code == 201
    assert register(TestClient(app), email="victim@example.com").status_code == 201
    with TestingSessionLocal() as db:
        user = db.scalar(select(User).where(User.email == "owner@example.com"))
        membership = db.scalar(select(Membership).where(Membership.user_id == user.id))
        household_id = membership.household_id
        db.add(
            HouseholdInvite(
                household_id=household_id,
                invited_by_user_id=user.id,
                email="friend@example.com",
                role="viewer",
                visibility_scope="shared",
                token_hash="kept",
                expires_at=datetime.now(UTC) + timedelta(days=1),
            )
        )
        db.commit()
    payload = {
        "schema": "winecellarmulti.export.v2",
        "included_blocks": ["members", "invites", "user_tags"],
        "import_blocks": ["members", "invites", "user_tags"],
        "members": [
            {"email": "victim@example.com", "role": "owner"},
            {"email": "owner@example.com", "role": "viewer"},
        ],
        "invites": [{"email": "new@example.com", "role": "owner"}],
        "user_tags": [{"name": "Natale"}],
    }
    preview = owner.post("/api/v1/imports/json/preview", json=payload)
    assert preview.json()["included_blocks"] == ["user_tags"]
    imported = owner.post(f"/api/v1/imports/json?mode={mode}", json=payload)
    assert imported.status_code == 200, imported.text
    assert imported.json()["user_tags_imported"] == 1
    with TestingSessionLocal() as db:
        members = db.scalars(select(Membership).where(Membership.household_id == household_id))
        assert [member.role for member in members] == ["owner"]
        assert [invite.token_hash for invite in db.scalars(select(HouseholdInvite))] == ["kept"]


@pytest.mark.parametrize(
    ("host", "proto", "expected"),
    [
        ("vinaris.app", "https", "https://vinaris.app"),
        ("www.vinaris.app", "https", "https://www.vinaris.app"),
        ("localhost:5173", "http", "http://localhost:5173"),
        ("192.168.1.20:5199", "http", "http://192.168.1.20:5199"),
        ("testserver", "http", "http://testserver"),
        ("evil.example", "https", "https://vinaris.app"),
        ("192.168.1.66", "https", "https://vinaris.app"),
        ("attacker-laptop", "https", "https://vinaris.app"),
        ("[::1]:5199", "http", "http://[::1]:5199"),
        ("[abc]", "http", "https://vinaris.app"),
        ("vinaris.app.evil.example", "https", "https://vinaris.app"),
        ("localhost@evil.example", "https", "https://vinaris.app"),
        ("8.8.8.8", "http", "https://vinaris.app"),
        ("134744072", "http", "https://vinaris.app"),
        ("", "http", "https://vinaris.app"),
        ("vinaris.app", "https://evil.example/?", "http://vinaris.app"),
    ],
)
def test_links_only_use_trusted_hosts(host, proto, expected):
    headers = [(b"host", host.encode()), (b"x-forwarded-proto", proto.encode())]
    request = Request(
        {
            "type": "http",
            "method": "GET",
            "scheme": "http",
            "path": "/",
            "query_string": b"",
            "headers": headers,
            "server": ("127.0.0.1", 8000),
        }
    )
    assert auth_routes.request_origin(request) == expected


def test_password_reset_link_ignores_a_forged_host(monkeypatch):
    sent = []
    client = TestClient(app)
    assert register(client).status_code == 201
    monkeypatch.setattr(auth_routes, "send_email", lambda **mail: sent.append(mail) or True)
    monkeypatch.setattr(settings, "smtp_host", "smtp.example.com")
    monkeypatch.setattr(settings, "smtp_from_email", "noreply@example.com")
    response = client.post(
        "/api/v1/auth/password-reset/request",
        json={"email": "owner@example.com"},
        headers={"Host": "evil.example"},
    )
    assert response.status_code < 300
    assert "https://vinaris.app/?password_reset_token=" in sent[0]["body"]
    assert "evil.example" not in sent[0]["body"]


def stripe_error(code: int, error_code: str) -> HTTPError:
    body = io.BytesIO(f'{{"error": {{"code": "{error_code}"}}}}'.encode())
    return HTTPError("https://api.stripe.com", code, "error", {}, body)  # type: ignore[arg-type]


def delete_account_with_subscriptions(monkeypatch, outcome):
    client = TestClient(app)
    assert register(client).status_code == 201
    with TestingSessionLocal() as db:
        user = db.scalar(select(User).where(User.email == "owner@example.com"))
        for number, (subscription, state) in enumerate(
            [("sub_live", "active"), ("sub_live", "active"), ("sub_old", "canceled"), (None, None)]
        ):
            db.add(
                StripeCheckoutSession(
                    user_id=user.id,
                    stripe_session_id=f"cs_{number}",
                    stripe_subscription_id=subscription,
                    subscription_status=state,
                    status="completed",
                    duration_days=31,
                )
            )
        db.commit()
    calls = []

    def fake_urlopen(request, timeout):
        calls.append((request.get_method(), request.full_url))
        if outcome is not None:
            raise outcome
        return io.BytesIO(b"{}")

    monkeypatch.setattr(stripe_subscriptions, "urlopen", fake_urlopen)
    response = client.request(
        "DELETE",
        "/api/v1/auth/account",
        json={"confirmation_email": "owner@example.com", "password": "strong-password-1"},
    )
    assert calls == [("DELETE", f"{settings.stripe_subscriptions_url}/sub_live")]
    with TestingSessionLocal() as db:
        user_left = db.scalar(select(User).where(User.email == "owner@example.com")) is not None
        members_left = db.scalar(select(Membership)) is not None
    assert user_left == members_left
    return response, user_left


@pytest.mark.parametrize("outcome", [None, stripe_error(404, "resource_missing")])
def test_deleting_an_account_stops_its_subscription(monkeypatch, outcome):
    response, user_left = delete_account_with_subscriptions(monkeypatch, outcome)
    assert response.status_code == 204
    assert not user_left


@pytest.mark.parametrize(
    "outcome", [stripe_error(401, "x"), stripe_error(404, "x"), URLError("down"), TimeoutError()]
)
def test_account_stays_when_stripe_does_not_confirm(monkeypatch, outcome):
    response, user_left = delete_account_with_subscriptions(monkeypatch, outcome)
    assert response.status_code == 502
    assert "subscription could not be cancelled" in response.json()["detail"]
    assert user_left


@pytest.mark.parametrize(
    ("session", "expected"),
    [
        ({"status": "open"}, [("POST", "checkout/cs_1/expire")]),
        ({"status": "complete", "subscription": "sub_new"}, [("DELETE", "subs/sub_new")]),
        ({"status": "expired"}, []),
    ],
)
def test_unfinished_checkouts_cannot_be_paid_after_the_account_is_gone(
    monkeypatch, session, expected
):
    monkeypatch.setattr(settings, "stripe_checkout_url", "checkout")
    monkeypatch.setattr(settings, "stripe_subscriptions_url", "subs")
    assert register(TestClient(app)).status_code == 201
    with TestingSessionLocal() as db:
        user = db.scalar(select(User).where(User.email == "owner@example.com"))
        for number, (plan, age) in enumerate([("gift", 0), ("annual", 0), ("annual", 30)]):
            db.add(
                StripeCheckoutSession(
                    user_id=user.id,
                    stripe_session_id=f"cs_{number}",
                    plan=plan,
                    duration_days=31,
                    created_at=datetime.now(UTC) - timedelta(days=age),
                )
            )
        db.commit()
        payments = stripe_subscriptions.open_payments(db, user)
    assert payments == ([], ["cs_1"])
    calls = []

    def fake_call(method, url):
        calls.append((method, url))
        return session

    monkeypatch.setattr(stripe_subscriptions, "stripe_call", fake_call)
    stripe_subscriptions.stop_payments(*payments)
    assert calls == [("GET", "checkout/cs_1"), *expected]


@pytest.mark.parametrize(
    "handler",
    [scan_restaurant_wine_list, recognize_wine_bottle, preview_spreadsheet, import_spreadsheet],
)
def test_slow_uploads_run_outside_the_event_loop(handler):
    # FastAPI runs plain functions in a thread; an async one would stop every other request.
    assert not inspect.iscoroutinefunction(handler)


def test_label_recognition_runs_in_a_worker_thread(monkeypatch):
    from app.api.routes import catalog as catalog_routes

    seen = []

    def fake_recognition(*_args, **_kwargs):
        try:
            asyncio.get_running_loop()
            seen.append("event loop")
        except RuntimeError:
            seen.append("thread")
        return {"status": "no_match"}, "req"

    client = TestClient(app, raise_server_exceptions=False)
    assert register(client).status_code == 201
    with TestingSessionLocal() as db:
        user = db.scalar(select(User).where(User.email == "owner@example.com"))
        user.can_use_label_recognition = True
        db.commit()
    monkeypatch.setattr(catalog_routes, "recognize_wine_from_image", fake_recognition)
    client.post(
        "/api/v1/wines/catalog/recognize-bottle",
        files={"image": ("label.jpg", b"image", "image/jpeg")},
    )
    assert seen == ["thread"]
