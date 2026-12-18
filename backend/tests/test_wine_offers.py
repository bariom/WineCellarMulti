"""Offers on wishlist wines: shared anonymously within a market, and the opportunities they make."""

from datetime import UTC, date, datetime, timedelta

import test_auth_and_wines as harness
from fastapi.testclient import TestClient
from sqlalchemy import select

from app.main import app
from app.models import Household, User


def setup_function():
    harness.setup_function()


def teardown_function():
    harness.teardown_function()


BAROLO = {"name": "Barolo Cannubi", "producer": "Brezza", "vintage": "2019", "currency": "CHF"}


def _user(email: str, market: str = "CH", **wishlist) -> tuple[TestClient, str]:
    client = TestClient(app)
    assert harness.register(client, email).status_code == 201
    # Only the first account is approved on its own: approve the others and sign them in.
    with harness.TestingSessionLocal() as db:
        user = db.scalar(select(User).where(User.email == email))
        assert user is not None
        user.is_approved = True
        user.email_verified_at = datetime.now(UTC)
        db.commit()
    login = {"email": email, "password": "strong-password-1"}
    assert client.post("/api/v1/auth/login", json=login).status_code == 200
    preferences = client.patch("/api/v1/auth/preferences", json={"market_country": market})
    assert preferences.status_code == 200
    created = client.post("/api/v1/wishlist", json={**BAROLO, **wishlist})
    assert created.status_code == 201, created.text
    return client, created.json()["id"]


def _offer(client: TestClient, item_id: str, **fields):
    payload = {
        "price": 52,
        "merchant_name": "Enoteca Centrale",
        "valid_until": (date.today() + timedelta(days=14)).isoformat(),
        **fields,
    }
    return client.post(f"/api/v1/wishlist/{item_id}/offers", json=payload)


def test_a_shared_offer_reaches_other_users_of_the_same_market_without_its_reporter():
    first, first_item = _user("first@example.com", target_price=60)
    second, second_item = _user("second@example.com", target_price=60)
    elsewhere, elsewhere_item = _user("third@example.com", market="IT")

    created = _offer(first, first_item, url="https://enoteca.example/barolo")
    assert created.status_code == 201, created.text
    assert created.json()["mine"] is True and created.json()["shared"] is True

    seen = second.get(f"/api/v1/wishlist/{second_item}/offers").json()
    assert len(seen) == 1
    offer = seen[0]
    assert offer["mine"] is False
    assert offer["merchant_name"] == "Enoteca Centrale"
    assert offer["price"] == "52.00"
    # Anonymous: nothing in the response says which household or person reported it.
    assert not {"household_id", "created_by_user_id", "user_id", "email"} & set(offer)

    # Another market does not see Swiss offers.
    assert elsewhere.get(f"/api/v1/wishlist/{elsewhere_item}/offers").json() == []

    # Only the reporter can remove it; others can only say it is sold out.
    assert second.delete(f"/api/v1/wine-offers/{offer['id']}").status_code == 403
    assert second.post(f"/api/v1/wine-offers/{offer['id']}/sold-out").status_code == 204
    assert first.get(f"/api/v1/wishlist/{first_item}/offers").json() == []


def test_a_private_offer_stays_in_its_household_and_reporting_again_updates_it():
    first, first_item = _user("first@example.com")
    second, second_item = _user("second@example.com")
    assert _offer(first, first_item, shared=False).status_code == 201
    assert second.get(f"/api/v1/wishlist/{second_item}/offers").json() == []
    assert _offer(first, first_item, price=49, shared=False).status_code == 201
    mine = first.get(f"/api/v1/wishlist/{first_item}/offers").json()
    assert [(o["price"], o["shared"]) for o in mine] == [("49.00", False)]
    # A private offer cannot be reached by id from another household.
    assert second.post(f"/api/v1/wine-offers/{mine[0]['id']}/sold-out").status_code == 404


def test_offers_need_a_catalog_identity_and_a_valid_period():
    client, item_id = _user("first@example.com")
    yesterday = (date.today() - timedelta(days=1)).isoformat()
    too_far = (date.today() + timedelta(days=400)).isoformat()
    assert _offer(client, item_id, valid_until=yesterday).status_code == 422
    assert _offer(client, item_id, valid_until=too_far).status_code == 422
    assert _offer(client, item_id, url="javascript:alert(1)").status_code == 422
    nameless = client.post("/api/v1/wishlist", json={"name": "Rosso della casa"}).json()["id"]
    refused = _offer(client, nameless)
    assert refused.status_code == 422
    assert "vintage" in refused.json()["detail"]


def test_an_offer_under_the_maximum_price_for_a_new_region_is_an_opportunity():
    client, item_id = _user("first@example.com", target_price=60, region="Piemonte")
    chianti = {"name": "Chianti", "producer": "Test", "vintage": "2020", "quantity": 3}
    assert client.post("/api/v1/wines", json={**chianti, "region": "Toscana"}).status_code == 201
    list_id = client.get("/api/v1/wishlist").json()[0]["wishlist_list_id"]
    assert client.get(f"/api/v1/wishlist/opportunities?wishlist_list_id={list_id}").json() == []

    other, other_item = _user("second@example.com", target_price=60)
    assert _offer(other, other_item, price=48).status_code == 201

    [opportunity] = client.get(f"/api/v1/wishlist/opportunities?wishlist_list_id={list_id}").json()
    assert opportunity["wishlist_item_id"] == item_id
    assert opportunity["price"] == "48.00"
    assert opportunity["merchant_name"] == "Enoteca Centrale"
    assert opportunity["is_opportunity"] is True
    codes = {reason["code"]: reason for reason in opportunity["reasons"]}
    assert codes["below_target"]["pct"] == 20
    assert codes["new_region"]["value"] == "Piemonte"


def test_a_region_written_in_another_language_is_not_new():
    client, _ = _user("first@example.com", target_price=60, region="Tuscany")
    chianti = {"name": "Chianti", "producer": "Test", "vintage": "2020", "quantity": 3}
    assert client.post("/api/v1/wines", json={**chianti, "region": "Toscana"}).status_code == 201
    list_id = client.get("/api/v1/wishlist").json()[0]["wishlist_list_id"]

    other, other_item = _user("second@example.com", target_price=60)
    assert _offer(other, other_item, price=48).status_code == 201

    [opportunity] = client.get(f"/api/v1/wishlist/opportunities?wishlist_list_id={list_id}").json()
    assert "new_region" not in {reason["code"] for reason in opportunity["reasons"]}


def test_a_price_over_the_maximum_is_not_an_opportunity():
    client, item_id = _user("first@example.com", target_price=40)
    assert _offer(client, item_id, price=55).status_code == 201
    list_id = client.get("/api/v1/wishlist").json()[0]["wishlist_list_id"]
    [opportunity] = client.get(f"/api/v1/wishlist/opportunities?wishlist_list_id={list_id}").json()
    assert opportunity["is_opportunity"] is False
    assert opportunity["reasons"][0] == {"code": "above_target", "pct": 38, "value": None}


def test_offers_from_the_demo_never_reach_real_users():
    demo, demo_item = _user("demo@example.com")
    real, real_item = _user("real@example.com")
    with harness.TestingSessionLocal() as db:
        household = db.get(Household, _household_of(db, "demo@example.com"))
        assert household is not None
        household.is_demo = True
        db.commit()
    # The demo is read-only: visitors can look at offers but not publish one.
    assert _offer(demo, demo_item, shared=True).status_code == 403
    assert real.get(f"/api/v1/wishlist/{real_item}/offers").json() == []


def _household_of(db, email: str):
    from app.models import Membership

    user = db.scalar(select(User).where(User.email == email))
    assert user is not None
    return db.scalar(select(Membership.household_id).where(Membership.user_id == user.id))


NEWSLETTER = """Offerte della settimana - Enoteca Centrale Lugano
Barolo Cannubi 2019 Brezza, 75 cl: CHF 64.- invece di 78.-
Dettagli: https://enoteca-centrale.example/barolo-cannubi-2019
Promozione valida fino a domenica 13 dicembre."""


def _fake_ai(monkeypatch, answer: dict, seen: list | None = None):
    import json

    from app.api.routes import ai as ai_routes
    from app.services.openai_client import OpenAIResponse, TokenUsage

    def fake_create_response(*args, **kwargs):
        if seen is not None:
            seen.append((args, kwargs))
        return OpenAIResponse(
            text=json.dumps(answer),
            usage=TokenUsage(input_tokens=300, output_tokens=60, total_tokens=360),
        )

    monkeypatch.setattr(ai_routes, "create_response", fake_create_response)


def test_pasted_offer_text_fills_the_form_without_saving_anything(monkeypatch):
    client, item_id = _user("first@example.com")
    assert (
        client.patch("/api/v1/ai/settings", json={"openai_api_key": "sk-test"}).status_code == 200
    )
    valid_until = (date.today() + timedelta(days=10)).isoformat()
    seen: list = []
    _fake_ai(
        monkeypatch,
        {
            "price": 64,
            "currency": "chf",
            "merchant_name": "Enoteca Centrale Lugano",
            "url": "https://enoteca-centrale.example/barolo-cannubi-2019",
            "valid_until": valid_until,
            "same_wine": "yes",
            "warnings": [],
        },
        seen,
    )
    read = client.post(
        f"/api/v1/wishlist/{item_id}/offers/extract", json={"text": NEWSLETTER, "locale": "it"}
    )
    assert read.status_code == 200, read.text
    body = read.json()
    assert body["price"] == "64.00"
    assert body["currency"] == "CHF"
    assert body["merchant_name"] == "Enoteca Centrale Lugano"
    assert body["url"] == "https://enoteca-centrale.example/barolo-cannubi-2019"
    assert body["valid_until"] == valid_until
    assert body["same_wine"] == "yes"
    # The wine and the pasted text go to the model; the text is marked as data.
    prompt = seen[0][0][2]
    assert "Producer: Brezza" in prompt and "Vintage: 2019" in prompt
    assert "<<<\n" + NEWSLETTER in prompt
    # Reading the offer saves nothing: the user still reviews and saves the form.
    assert client.get(f"/api/v1/wishlist/{item_id}/offers").json() == []


def test_doubtful_ai_values_are_dropped_with_a_warning(monkeypatch):
    client, item_id = _user("first@example.com")
    assert (
        client.patch("/api/v1/ai/settings", json={"openai_api_key": "sk-test"}).status_code == 200
    )
    _fake_ai(
        monkeypatch,
        {
            "price": -3,
            "currency": "francs",
            "merchant_name": "Enoteca Centrale",
            "url": "https://phishing.example/login",
            "valid_until": (date.today() - timedelta(days=2)).isoformat(),
            "same_wine": "no",
            "warnings": ["Annata diversa: 2018"],
        },
    )
    body = client.post(
        f"/api/v1/wishlist/{item_id}/offers/extract", json={"text": NEWSLETTER}
    ).json()
    assert body["price"] is None
    assert body["currency"] == ""
    assert body["url"] == ""
    assert body["valid_until"] is None
    assert body["same_wine"] == "no"
    assert body["warnings"][0] == "Annata diversa: 2018"
    assert any("Link" in warning for warning in body["warnings"])
    assert any("scaduta" in warning for warning in body["warnings"])


def _make_admin(email: str) -> None:
    with harness.TestingSessionLocal() as db:
        user = db.scalar(select(User).where(User.email == email))
        assert user is not None
        user.is_app_admin = True
        db.commit()


def _curated_rows():
    until = (date.today() + timedelta(days=7)).isoformat()
    return [
        {
            "name": "Sassicaia",
            "producer": "Tenuta San Guido",
            "vintage": "2020",
            "format": "75 cl",
            "type": "Red",
            "region": "Toscana",
            "appellation": "Bolgheri Sassicaia DOC",
            "country": "Italia",
            "price": 189,
            "currency": "CHF",
            "valid_until": until,
            "vat_included": True,
        },
        {
            "name": "Barolo Cannubi",
            "producer": "Brezza",
            "vintage": "2019",
            "type": "Red",
            "region": "Piemonte",
            "price": 61.5,
            "currency": "CHF",
            "url": "https://merchant.example/cannubi",
            "valid_until": until,
        },
    ]


def test_admin_offers_reach_the_market_list_and_the_shared_catalog():
    from app.models import WineCatalogEntry

    admin, _ = _user("admin@example.com")
    _make_admin("admin@example.com")
    swiss, swiss_item = _user("swiss@example.com")
    italian, _ = _user("italian@example.com", market="IT")
    batch = {"market_country": "CH", "merchant_name": "Enoteca Centrale", "rows": _curated_rows()}

    assert swiss.post("/api/v1/admin/wine-offers", json=batch).status_code == 403
    published = admin.post("/api/v1/admin/wine-offers", json=batch)
    assert published.status_code == 201, published.text
    assert published.json() == {"published": 2}

    market = swiss.get("/api/v1/wine-offers/market")
    assert market.status_code == 200, market.text
    wines = {entry["wine"]["name"]: entry for entry in market.json()}
    assert set(wines) == {"Sassicaia", "Barolo Cannubi"}
    sassicaia = wines["Sassicaia"]
    assert sassicaia["wine"]["producer"] == "Tenuta San Guido"
    assert sassicaia["wine"]["region"] == "Toscana"
    offer = sassicaia["offers"][0]
    assert offer["curated"] is True and offer["mine"] is False
    assert offer["merchant_name"] == "Enoteca Centrale"
    assert not {"household_id", "created_by_user_id", "email"} & set(offer)
    assert "score" in sassicaia["taste"]
    # The Swiss user already has Barolo Cannubi 2019 in the wishlist.
    assert wines["Barolo Cannubi"]["in_wishlist"] is True
    assert sassicaia["in_wishlist"] is False
    # The wishlist wine sees the curated offer as its best price.
    item_offers = swiss.get(f"/api/v1/wishlist/{swiss_item}/offers").json()
    assert [o["price"] for o in item_offers] == ["61.50"]
    # Other markets see nothing.
    assert italian.get("/api/v1/wine-offers/market").json() == []

    # Publishing the list again updates the offers instead of duplicating them.
    batch["rows"][0]["price"] = 179
    assert admin.post("/api/v1/admin/wine-offers", json=batch).status_code == 201
    again = {e["wine"]["name"]: e for e in swiss.get("/api/v1/wine-offers/market").json()}
    assert [o["price"] for o in again["Sassicaia"]["offers"]] == ["179.00"]

    # The new wines join the shared catalog, approved.
    with harness.TestingSessionLocal() as db:
        entry = db.scalar(select(WineCatalogEntry).where(WineCatalogEntry.name == "Sassicaia"))
        assert entry is not None and entry.is_active and entry.source == "curated_offer"
        assert entry.region == "Toscana"


def test_admin_moderates_any_offer_and_sees_what_the_catalog_still_lacks(monkeypatch):
    from app.services import sensory_batch_jobs

    admin, _ = _user("admin@example.com")
    _make_admin("admin@example.com")
    user, item = _user("user@example.com")
    assert _offer(user, item).status_code == 201
    batch = {"market_country": "CH", "merchant_name": "Enoteca Centrale", "rows": _curated_rows()}
    assert admin.post("/api/v1/admin/wine-offers", json=batch).status_code == 201

    listed = admin.get("/api/v1/admin/wine-offers").json()
    assert {(o["name"], o["source"]) for o in listed} == {
        ("Sassicaia", "curated"),
        ("Barolo Cannubi", "curated"),
        ("Barolo Cannubi", "community"),
    }
    community = next(o for o in listed if o["source"] == "community")
    assert admin.delete(f"/api/v1/admin/wine-offers/{community['id']}").status_code == 204
    assert user.get(f"/api/v1/wishlist/{item}/offers").json()[0]["curated"] is True

    status = admin.get("/api/v1/admin/wine-offers/enrichment").json()
    assert status["wines"] == 2
    assert status["missing_sensory_profile"] == 2
    assert status["missing_grapes_or_country"] >= 1

    started: list = []
    monkeypatch.setattr(sensory_batch_jobs, "run_batch", lambda *args: started.append(args))
    run = admin.post("/api/v1/admin/wine-offers/enrichment/sensory")
    assert run.status_code == 202, run.text
    assert run.json()["total"] == 2
    assert len(started) == 1
    # The panel follows the batch live: counts and the wine being estimated now.
    sensory = admin.get("/api/v1/admin/wine-offers/enrichment").json()["sensory"]
    assert (sensory["status"], sensory["total"], sensory["processed"]) == ("queued", 2, 0)
    assert sensory["current"] and sensory["recent"] == []
    assert user.get("/api/v1/admin/wine-offers/enrichment").status_code == 403


def test_admin_reads_a_merchant_list_and_keeps_only_links_from_the_text(monkeypatch):
    admin, _ = _user("admin@example.com")
    _make_admin("admin@example.com")
    # Reading a merchant list is paid by the application, whatever the admin's own key.
    from app.api.routes import ai as ai_routes

    monkeypatch.setattr(ai_routes.settings, "openai_api_key", "application-test-key")
    text = "Enoteca Centrale - offerte\nSassicaia 2020 CHF 189\nhttps://merchant.example/sassicaia"
    row = {
        "name": "Sassicaia",
        "producer": "Tenuta San Guido",
        "vintage": "2020",
        "format": "75 cl",
        "type": "Red",
        "region": "Toscana",
        "appellation": None,
        "country": "Italia",
        "price": 189,
        "currency": "CHF",
        "url": "https://merchant.example/sassicaia",
        "valid_until": None,
    }
    invented = {**row, "name": "Ornellaia", "url": "https://elsewhere.example/x", "price": -1}
    _fake_ai(
        monkeypatch,
        {
            "merchant_name": "Enoteca Centrale",
            "rows": [row, invented, {**row, "name": ""}],
            "warnings": [],
        },
    )
    read = admin.post("/api/v1/admin/wine-offers/extract", json={"text": text})
    assert read.status_code == 200, read.text
    body = read.json()
    assert body["merchant_name"] == "Enoteca Centrale"
    assert [r["name"] for r in body["rows"]] == ["Sassicaia", "Ornellaia"]
    assert body["rows"][0]["url"] == "https://merchant.example/sassicaia"
    assert body["rows"][0]["price"] == "189.00"
    assert body["rows"][1]["url"] == "" and body["rows"][1]["price"] is None


def test_offers_say_whether_the_price_includes_vat():
    from app.services.wine_offer_extraction import clean_curated_list, clean_extraction

    admin, _ = _user("admin@example.com")
    _make_admin("admin@example.com")
    swiss, item = _user("swiss@example.com")
    batch = {"market_country": "CH", "merchant_name": "Enoteca Centrale", "rows": _curated_rows()}
    batch["rows"][1]["vat_included"] = False
    assert admin.post("/api/v1/admin/wine-offers", json=batch).status_code == 201
    market = {e["wine"]["name"]: e for e in swiss.get("/api/v1/wine-offers/market").json()}
    assert market["Sassicaia"]["offers"][0]["vat_included"] is True
    assert market["Barolo Cannubi"]["offers"][0]["vat_included"] is False

    # A reported offer keeps what the user chose; not saying stays unknown.
    reported = _offer(swiss, item)
    assert reported.status_code == 201 and reported.json()["vat_included"] is None

    # Only an explicit true or false from the AI counts.
    today = date.today()
    rows = clean_curated_list(
        {"rows": [{"name": "A", "vat_included": False}, {"name": "B", "vat_included": "yes"}]},
        source_text="",
        today=today,
        max_days=30,
    ).rows
    assert [row.vat_included for row in rows] == [False, None]
    single = clean_extraction(
        {"vat_included": True}, source_text="", today=today, max_days=30, locale="it"
    )
    assert single.vat_included is True


def test_a_special_offer_hides_its_merchant_and_link_from_everyone_but_admins():
    admin, _ = _user("admin@example.com")
    _make_admin("admin@example.com")
    swiss, _ = _user("swiss@example.com")
    batch = {
        "market_country": "CH",
        "merchant_name": "Fornitore Riservato",
        "rows": _curated_rows(),
        "special": True,
    }
    assert admin.post("/api/v1/admin/wine-offers", json=batch).status_code == 201

    market = swiss.get("/api/v1/wine-offers/market").json()
    offers = [offer for group in market for offer in group["offers"]]
    assert offers and all(offer["special"] for offer in offers)
    assert {offer["merchant_name"] for offer in offers} == {"Vinaris"}
    assert {offer["url"] for offer in offers} == {""}
    assert "Fornitore Riservato" not in str(market)

    moderated = admin.get("/api/v1/admin/wine-offers").json()
    assert {offer["merchant_name"] for offer in moderated} == {"Fornitore Riservato"}
    assert any(offer["url"] for offer in moderated)


def test_an_admin_corrects_an_offer_already_on_the_market():
    admin, _ = _user("admin@example.com")
    _make_admin("admin@example.com")
    swiss, item = _user("swiss@example.com")
    batch = {"market_country": "CH", "merchant_name": "Enoteca Centrale", "rows": _curated_rows()}
    assert admin.post("/api/v1/admin/wine-offers", json=batch).status_code == 201
    assert _offer(swiss, item).status_code == 201
    listed = admin.get("/api/v1/admin/wine-offers").json()
    sassicaia = next(o for o in listed if o["name"] == "Sassicaia")
    community = next(o for o in listed if o["source"] == "community")
    until = (date.today() + timedelta(days=20)).isoformat()

    changed = admin.patch(
        f"/api/v1/admin/wine-offers/{sassicaia['id']}",
        json={
            "price": 175,
            "merchant_name": "  Enoteca   Nuova ",
            "url": "https://merchant.example/sassicaia",
            "valid_until": until,
            "vat_included": False,
            "special": True,
        },
    )
    assert changed.status_code == 200, changed.text
    body = changed.json()
    assert (body["price"], body["merchant_name"], body["valid_until"]) == (
        "175.00",
        "Enoteca Nuova",
        until,
    )
    assert body["vat_included"] is False and body["special"] is True
    # Users see the corrected price, and a special offer without its merchant.
    market = {e["wine"]["name"]: e for e in swiss.get("/api/v1/wine-offers/market").json()}
    offer = market["Sassicaia"]["offers"][0]
    assert (offer["price"], offer["merchant_name"], offer["url"]) == ("175.00", "Vinaris", "")

    # Only what is sent changes; VAT can go back to unknown.
    again = admin.patch(
        f"/api/v1/admin/wine-offers/{sassicaia['id']}", json={"vat_included": None}
    ).json()
    assert again["vat_included"] is None and again["price"] == "175.00"

    url = f"/api/v1/admin/wine-offers/{sassicaia['id']}"
    too_late = (date.today() + timedelta(days=400)).isoformat()
    assert admin.patch(url, json={"valid_until": too_late}).status_code == 422
    assert admin.patch(url, json={"price": None}).status_code == 422
    assert admin.patch(url, json={"url": "merchant.example"}).status_code == 422
    community_url = f"/api/v1/admin/wine-offers/{community['id']}"
    assert admin.patch(community_url, json={"special": True}).status_code == 422
    assert swiss.patch(url, json={"price": 1}).status_code == 403


def test_market_offers_carry_the_bottle_from_the_shared_photo_library():
    from app.models.wine_catalog import WinePhotoLibraryEntry
    from app.services.wine_photo_library import library_photo_path

    admin, _ = _user("admin@example.com")
    _make_admin("admin@example.com")
    swiss, _ = _user("swiss@example.com")
    batch = {"market_country": "CH", "merchant_name": "Enoteca Centrale", "rows": _curated_rows()}
    assert admin.post("/api/v1/admin/wine-offers", json=batch).status_code == 201
    with harness.TestingSessionLocal() as db:
        photo = WinePhotoLibraryEntry(
            name="Sassicaia",
            producer="Tenuta San Guido",
            normalized_name="sassicaia",
            normalized_producer="tenuta san guido",
            photo_version="v1",
        )
        db.add(photo)
        db.commit()
        photo_id = photo.id
        thumbnail = library_photo_path(photo, "thumbnail")
        thumbnail.parent.mkdir(parents=True, exist_ok=True)
        thumbnail.write_bytes(b"thumbnail")

    market = {e["wine"]["name"]: e["wine"] for e in swiss.get("/api/v1/wine-offers/market").json()}
    expected = f"/api/v1/wines/photo/library/{photo_id}/thumbnail?v=v1"
    assert market["Sassicaia"]["photo_thumbnail_url"] == expected
    # Only the sizes on disk are offered, and a wine without a library photo has none.
    assert market["Sassicaia"]["photo_detail_url"] == ""
    assert market["Barolo Cannubi"]["photo_thumbnail_url"] == ""
    assert swiss.get(expected).status_code == 200


def test_a_cheaper_offer_from_someone_else_sends_a_price_alert_once():
    client, _ = _user("first@example.com", target_price=60)
    other, other_item = _user("second@example.com", target_price=60)
    assert _offer(other, other_item, price=48).status_code == 201

    def alerts(c: TestClient) -> list[dict]:
        listed = c.get("/api/v1/notifications")
        assert listed.status_code == 200, listed.text
        return [n for n in listed.json() if n["kind"] == "smart_offer_opportunity"]

    [alert] = alerts(client)
    assert alert["title"] == "Occasione: Barolo Cannubi 2019"
    assert alert["message"] == "CHF 48 da Enoteca Centrale, 20% sotto il tuo prezzo obiettivo."
    assert alert["action_url"] == "/wishlist"
    assert len(alerts(client)) == 1
    # The reporter is not alerted about the offer they reported themselves.
    assert alerts(other) == []
