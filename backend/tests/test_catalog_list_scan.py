"""App administrators add the wines of an online wine list to the shared catalog."""

from __future__ import annotations

import json
from datetime import timedelta
from decimal import Decimal

from fastapi import HTTPException
from fastapi.testclient import TestClient
from sqlalchemy import select
from test_auth_and_wines import TestingSessionLocal, register
from test_auth_and_wines import setup_function as setup_function  # noqa: F401
from test_auth_and_wines import teardown_function as teardown_function  # noqa: F401

from app.api.routes import ai as ai_routes
from app.core.config import settings
from app.main import app
from app.models import AiAuditLog, User, WineCatalogEntry
from app.services import catalog_list_scan, catalog_photo_details, catalog_photo_scan
from app.services.openai_client import OpenAIResponse, TokenUsage
from app.services.score_sources import DocumentText

URL = "https://ristorante.example/carta.pdf"


def listed(name: str, producer: str, wine_type: str = "Red", **extra: object) -> dict[str, object]:
    return {
        "name": name,
        "producer": producer,
        "vintage": "",
        "wine_type": wine_type,
        "region": "",
        "appellation": "",
        "country": "",
        "grapes": [],
        "confidence": "high",
        **extra,
    }


def run_inline(monkeypatch, document: DocumentText, answers: list[object]) -> list[str]:
    """Run the jobs synchronously; each AI call takes the next answer."""
    prompts: list[str] = []
    monkeypatch.setattr(catalog_photo_scan, "submit", lambda task, *args: task(*args))
    monkeypatch.setattr(catalog_photo_details, "submit", lambda task, *args: task(*args))
    monkeypatch.setattr(catalog_photo_scan, "SessionLocal", TestingSessionLocal)
    monkeypatch.setattr(catalog_photo_details, "SessionLocal", TestingSessionLocal)
    monkeypatch.setattr(catalog_list_scan, "MAX_PARALLEL_PARTS", 1)
    monkeypatch.setattr(catalog_list_scan, "read_public_document", lambda url, **kwargs: document)
    monkeypatch.setattr(settings, "openai_api_key", "test-app-key")

    def fake_create_response(*args, **kwargs):
        assert kwargs["api_key"] == "test-app-key" and not kwargs.get("web_search")
        prompts.append(args[2])
        answer = answers[len(prompts) - 1]
        if isinstance(answer, Exception):
            raise answer
        return OpenAIResponse(
            text=json.dumps({"wines": answer}),
            usage=TokenUsage(input_tokens=2000, output_tokens=900, total_tokens=2900),
            model=settings.openai_economy_model,
        )

    monkeypatch.setattr(ai_routes, "create_response", fake_create_response)
    return prompts


def scan(client: TestClient) -> dict:
    started = client.post("/api/v1/catalog-photos/lists", json={"url": URL})
    assert started.status_code == 202, started.text
    return client.get(f"/api/v1/catalog-photos/scans/{started.json()['id']}").json()


def test_a_wine_list_is_read_merged_and_added_without_further_ai(monkeypatch):
    client = TestClient(app)
    assert register(client).status_code == 201
    with TestingSessionLocal() as db:
        db.add_all(
            [
                WineCatalogEntry(
                    name="Solaia",
                    producer="Marchesi Antinori",
                    region="Toscana",
                    appellation="Toscana IGT",
                    type="Red",
                    country="Italia",
                    search_text="solaia marchesi antinori toscana",
                    is_active=True,
                ),
                WineCatalogEntry(
                    name="Trebbiano",
                    producer="Valentini",
                    type="Red",
                    search_text="trebbiano valentini",
                    is_active=True,
                ),
            ]
        )
        db.commit()
    prompts = run_inline(
        monkeypatch,
        DocumentText(text="Solaia   2001   3900.-\nPiaz   2021   155.-", status="readable"),
        [
            [
                listed(
                    "Solaia",
                    "Marchesi Antinori",
                    vintage="2001",
                    appellation="Altro IGT",
                    grapes=["Cabernet Sauvignon", "cabernet sauvignon", "Sangiovese ()"],
                    price="3900",
                ),
                listed("Lunario", "Rovo", vintage="2019", region="Tuscany", country="Italy"),
                listed("Lunario", "Rovo", vintage="2022", grapes=["Merlot"]),
                listed("Piaz", "Bianchi", "Red"),
                listed("Piaz", "Bianchi", "White"),
                listed("Trebbiano", "Valentini", "White"),
                listed("Senza Produttore", ""),
                listed("", "Illeggibile"),
            ]
        ],
    )
    job = scan(client)
    assert (job["status"], job["mode"], len(prompts)) == ("done", "list", 1), job
    result = job["result"]
    assert Decimal(result["estimated_cost_usd"]) > 0
    assert "3900" not in json.dumps(result)
    wines = {wine["name"]: (index, wine) for index, wine in enumerate(result["bottles"])}
    # Vintages of a wine are one entry; a white and a red of the same name are two.
    assert sorted(wines) == [
        "Lunario",
        "Piaz Bianco",
        "Piaz Rosso",
        "Senza Produttore",
        "Solaia",
        "Trebbiano",
    ]
    lunario = wines["Lunario"][1]
    assert (lunario["vintage"], lunario["region"], lunario["grapes_text"]) == (
        "2022",
        "Tuscany",
        "Merlot",
    )
    assert wines["Piaz Rosso"][1]["confidence"] == "medium"
    assert (wines["Solaia"][1]["status"], wines["Solaia"][1]["missing_fields"]) == (
        "known",
        ["grapes_text"],
    )
    # The catalog's red Trebbiano is not taken for the list's white one.
    assert (wines["Trebbiano"][1]["status"], wines["Trebbiano"][1]["entry"]) == ("uncertain", None)

    added = client.post(
        f"/api/v1/catalog-photos/scans/{job['id']}/add",
        json={"bottles": [index for index, _ in wines.values()]},
    )
    assert added.status_code == 202, added.text
    job = client.get(f"/api/v1/catalog-photos/scans/{job['id']}").json()
    assert len(prompts) == 1
    outcome = {
        wine["name"]: (wine["auto"], wine["auto_reason"]) for wine in job["result"]["bottles"]
    }
    assert outcome == {
        "Lunario": ("saved", ""),
        "Solaia": ("saved", ""),
        "Piaz Bianco": ("review", "uncertain_reading"),
        "Piaz Rosso": ("review", "uncertain_reading"),
        "Trebbiano": ("review", "ambiguous"),
        "Senza Produttore": ("review", "incomplete"),
    }
    with TestingSessionLocal() as db:
        entries = {entry.name: entry for entry in db.scalars(select(WineCatalogEntry))}
        assert sorted(entries) == ["Lunario", "Solaia", "Trebbiano"]
        new = entries["Lunario"]
        assert (new.is_active, new.source, new.region, new.country, new.grapes_text) == (
            True,
            "wine_list",
            "Toscana",
            "Italia",
            "Merlot",
        )
        # An existing entry only receives what it lacked.
        solaia = entries["Solaia"]
        assert solaia.appellation == "Toscana IGT"
        assert solaia.grapes_text == "Cabernet Sauvignon, Sangiovese"
        assert len(list(db.scalars(select(AiAuditLog)))) == 1


def test_long_lists_are_split_with_context_and_unread_parts_are_reported(monkeypatch):
    client = TestClient(app)
    assert register(client).status_code == 201
    lines = [f"Vino numero {number}" + " " * 60 + "50.-" for number in range(400)]
    text = "\n".join(lines)
    parts = catalog_list_scan.split_text(text)
    assert len(parts) == 3 and all(len(part) <= 4000 for _, part in parts)
    assert "\n".join(part for _, part in parts).count("Vino numero") == 400
    assert parts[0][0] == "" and parts[0][1].endswith(parts[1][0])
    # A web page is one long line.
    page = catalog_list_scan.split_text("Barolo Brunate " * 600)
    assert len(page) == 3 and all(len(part) <= 4000 for _, part in page)

    monkeypatch.setattr(catalog_list_scan, "MAX_PARTS", 2)
    run_inline(
        monkeypatch,
        DocumentText(text=text, status="readable"),
        [[listed("Lunario", "Rovo")], TimeoutError("part timed out")],
    )
    job = scan(client)
    assert (job["status"], len(job["result"]["bottles"])) == ("done", 1)
    assert job["result"]["unread_sections"] == 2  # one failed, one over the limit


def test_unreadable_links_fail_without_ai_and_only_app_admins_read(monkeypatch):
    client = TestClient(app)
    assert register(client).status_code == 201
    prompts = run_inline(monkeypatch, DocumentText(status="empty"), [])
    job = scan(client)
    assert (job["status"], job["error"]) == ("failed", "The document contains no readable text")
    assert prompts == []
    for url in ("file:///etc/passwd", "ftp://example.com/a.pdf", "carta.pdf"):
        assert client.post("/api/v1/catalog-photos/lists", json={"url": url}).status_code == 422
    with TestingSessionLocal() as db:
        user = db.scalar(select(User))
        assert user is not None
        user.is_app_admin = False
        db.commit()
    assert client.post("/api/v1/catalog-photos/lists", json={"url": URL}).status_code == 403
    denied = client.post(f"/api/v1/catalog-photos/scans/{job['id']}/add", json={"bottles": [0]})
    assert denied.status_code == 403


def test_wines_of_a_known_producer_are_never_mixed_up_or_duplicated(monkeypatch):
    client = TestClient(app)
    assert register(client).status_code == 201
    with TestingSessionLocal() as db:
        for name, producer in (
            ("Solaia", "Marchesi Antinori"),
            ("Château Lafite", "Château Lafite"),
            ("Cuvée Rosé", "Laurent-Perrier"),
        ):
            db.add(
                WineCatalogEntry(
                    name=name,
                    producer=producer,
                    search_text=f"{name} {producer}".lower(),
                    is_active=True,
                )
            )
        db.commit()
    run_inline(
        monkeypatch,
        DocumentText(text="carta", status="readable"),
        [
            [
                listed("Tignanello", "Marchesi Antinori", grapes=["Sangiovese"]),
                listed("Chateau Lafite", "Chateau Lafite", grapes=["Merlot"]),
                listed("Cuvee Rose", "Laurent Perrier", "Rose"),
                listed("Guado al Tasso", "Antinori"),
                listed("Guado al Tasso", "Marchesi Antinori"),
            ]
        ],
    )
    job = scan(client)
    status = {(wine["name"], wine["producer"]): wine["status"] for wine in job["result"]["bottles"]}
    assert status == {
        ("Tignanello", "Marchesi Antinori"): "new",
        ("Chateau Lafite", "Chateau Lafite"): "known",
        ("Cuvee Rose", "Laurent Perrier"): "known",
        ("Guado al Tasso", "Antinori"): "new",
        ("Guado al Tasso", "Marchesi Antinori"): "new",
    }
    added = client.post(
        f"/api/v1/catalog-photos/scans/{job['id']}/add", json={"bottles": [0, 1, 2, 3, 4]}
    )
    assert added.status_code == 202, added.text
    job = client.get(f"/api/v1/catalog-photos/scans/{job['id']}").json()
    # The second spelling of a wine added a moment before waits for the admin.
    assert sorted(wine["auto_reason"] for wine in job["result"]["bottles"]) == [
        "",
        "",
        "",
        "",
        "ambiguous",
    ]
    with TestingSessionLocal() as db:
        entries = {entry.name: entry for entry in db.scalars(select(WineCatalogEntry))}
        assert len(list(db.scalars(select(WineCatalogEntry)))) == 5
        assert sorted(entries) == [
            "Château Lafite",
            "Cuvée Rosé",
            "Guado al Tasso",
            "Solaia",
            "Tignanello",
        ]
        assert entries["Solaia"].grapes_text == ""
        assert entries["Château Lafite"].grapes_text == "Merlot"


def test_a_vintage_in_the_name_or_a_shorter_producer_is_not_a_doubt(monkeypatch):
    client = TestClient(app)
    assert register(client).status_code == 201
    with TestingSessionLocal() as db:
        for name, producer in (
            ("Sassi Grossi", "Gialdi Vini"),
            ("Platinum 2018", "Gialdi Vini"),
            ("Merlot", "Rossi"),
            ("Merlot", "Cantina Rossi"),
            ("Barolo", "Conterno"),
        ):
            db.add(WineCatalogEntry(name=name, producer=producer, type="Red", is_active=True))
        db.commit()
    run_inline(
        monkeypatch,
        DocumentText(text="carta", status="readable"),
        [
            [
                listed("Sassi Grossi 2020", "Gialdi", grapes=["Merlot"]),
                listed("Sassi Grossi", "Gialdi", vintage="2019"),
                listed("Platinum", "Gialdi"),
                listed("Merlot", "Rossi"),
                listed("Merlot", "Azienda Rossi"),
                listed("Barolo", "Giacomo Conterno"),
            ]
        ],
    )
    job = scan(client)
    wines = {
        (wine["name"], wine["producer"]): (wine["status"], wine["vintage"])
        for wine in job["result"]["bottles"]
    }
    assert wines == {
        ("Sassi Grossi", "Gialdi"): ("known", "2020"),
        ("Platinum", "Gialdi"): ("known", ""),
        ("Merlot", "Rossi"): ("known", ""),
        ("Merlot", "Azienda Rossi"): ("known", ""),
        ("Barolo", "Giacomo Conterno"): ("uncertain", ""),
    }
    client.post(f"/api/v1/catalog-photos/scans/{job['id']}/add", json={"bottles": [0, 1, 2, 3, 4]})
    with TestingSessionLocal() as db:
        entries = list(db.scalars(select(WineCatalogEntry)))
        # Nothing doubled, and the entries keep the producer they had.
        assert len(entries) == 5
        [sassi] = [entry for entry in entries if entry.name == "Sassi Grossi"]
        assert (sassi.producer, sassi.grapes_text) == ("Gialdi Vini", "Merlot")


def test_doubtful_wines_are_confirmed_together(monkeypatch):
    client = TestClient(app)
    assert register(client).status_code == 201
    with TestingSessionLocal() as db:
        for name, wine_type in (("Tignanello Riserva", "Red"), ("Trebbiano", "Red")):
            db.add(
                WineCatalogEntry(
                    name=name,
                    producer="Marchesi Antinori",
                    type=wine_type,
                    search_text=name.lower(),
                    is_active=True,
                )
            )
        db.commit()
    run_inline(
        monkeypatch,
        DocumentText(text="carta", status="readable"),
        [
            [
                listed("Tignanello Riservato", "Marchesi Antinori", grapes=["Sangiovese"]),
                listed("Tignanello Riserve", "Marchesi Antinori"),
                listed("Trebbiano", "Marchesi Antinori", "White", grapes=["Trebbiano"]),
                listed("Lunario", "Rovo", confidence="low"),
                listed("Piaz", "Bianchi", confidence="medium"),
            ]
        ],
    )
    job = scan(client)
    wines = {wine["name"]: index for index, wine in enumerate(job["result"]["bottles"])}
    assert [job["result"]["bottles"][wines[name]]["status"] for name in list(wines)].count(
        "uncertain"
    ) == 3
    url = f"/api/v1/catalog-photos/scans/{job['id']}/add"
    entry_id = job["result"]["bottles"][wines["Tignanello Riservato"]]["candidates"][0]["id"]
    # An entry that was not offered for that wine is refused, and so is a wine not chosen.
    for bottles, reviewed in (
        ([wines["Lunario"]], {wines["Lunario"]: entry_id}),
        ([wines["Lunario"]], {wines["Piaz"]: None}),
        ([wines["Lunario"]], {99: None}),
    ):
        refused = client.post(url, json={"bottles": bottles, "reviewed": reviewed})
        assert refused.status_code == 422, refused.text
    added = client.post(
        url,
        json={
            "bottles": list(range(5)),
            "reviewed": {
                wines["Tignanello Riservato"]: entry_id,
                wines["Tignanello Riserve"]: None,
                wines["Trebbiano"]: None,
                wines["Lunario"]: None,
            },
        },
    )
    assert added.status_code == 202, added.text
    job = client.get(f"/api/v1/catalog-photos/scans/{job['id']}").json()
    reasons = {wine["name"]: wine["auto_reason"] for wine in job["result"]["bottles"]}
    assert reasons == {
        "Tignanello Riservato": "",
        "Tignanello Riserve": "",
        "Trebbiano": "exists",
        "Lunario": "",
        "Piaz": "uncertain_reading",
    }
    with TestingSessionLocal() as db:
        entries = {entry.name: entry for entry in db.scalars(select(WineCatalogEntry))}
        assert sorted(entries) == [
            "Lunario",
            "Tignanello Riserva",
            "Tignanello Riserve",
            "Trebbiano",
        ]
        assert entries["Tignanello Riserva"].grapes_text == "Sangiovese"
        assert entries["Trebbiano"].grapes_text == ""


def test_the_cost_survives_a_failed_reading_and_late_parts_are_not_started(monkeypatch):
    client = TestClient(app)
    assert register(client).status_code == 201
    document = DocumentText(text="carta", status="readable")
    run_inline(monkeypatch, document, ["not a list of wines"])
    parse = "app.services.openai_client.parse_json_response"

    def unusable(text: str) -> dict:
        raise HTTPException(502, "unusable")

    with monkeypatch.context() as patch:
        patch.setattr(parse, unusable)
        job = scan(client)
    assert (job["status"], job["result"]) == ("failed", None)
    assert Decimal(job["cost_usd"]) > 0

    monkeypatch.setattr(catalog_list_scan, "READING_LIMIT", timedelta(seconds=-1))
    prompts = run_inline(monkeypatch, document, [])
    assert scan(client)["status"] == "failed"
    assert prompts == []
