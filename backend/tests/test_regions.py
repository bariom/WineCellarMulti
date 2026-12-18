"""The backend region table must match the frontend one it mirrors."""

import re
from pathlib import Path

from app.core.regions import (
    REGION_NAMES,
    canonical_country,
    canonical_region,
    region_key,
    region_names,
)

PLACES_TS = Path(__file__).resolve().parents[2] / "frontend" / "src" / "domain" / "places.ts"


def test_region_key_joins_languages_and_keeps_unknown_names():
    assert region_key("Toscana") == region_key("Tuscany") == region_key(" toskana ")
    assert region_key("Valle d’Aosta") == region_key("Aosta Valley")
    assert region_key("Piemonte") != region_key("Toscana")
    assert region_key("Bordeaux") == "bordeaux"
    assert region_key("") == ""


def test_region_table_matches_the_frontend():
    source = PLACES_TS.read_text(encoding="utf-8")
    block = re.search(r"^const REGIONS[^\n]*\n(.*?)^\];", source, re.S | re.M)
    assert block is not None
    frontend = []
    for line in block.group(1).splitlines():
        match = re.match(r'\s*\{ it: "([^"]*)", en: "([^"]*)"(?:, aliases: \[(.*?)\])? \}', line)
        if match:
            aliases = re.findall(r'"([^"]*)"', match.group(3) or "")
            frontend.append((match.group(1), match.group(2), *aliases))
    assert frontend == REGION_NAMES


def test_places_are_stored_in_italian_and_unknown_names_kept():
    assert canonical_region("Tuscany") == canonical_region(" toskana ") == "Toscana"
    assert canonical_region("Burgundy") == "Borgogna"
    assert canonical_region("  Napa   Valley ") == "Napa Valley"
    # A country name in the region field stays: "Macedonia" is also a Greek wine region.
    assert canonical_region("Macedonia") == "Macedonia"
    assert (
        canonical_country("Italy")
        == canonical_country("IT")
        == canonical_country("italien")
        == "Italia"
    )
    assert canonical_country("USA") == canonical_country("United States") == "Stati Uniti"
    assert canonical_country("Deutschland") == "Germania"
    assert canonical_country("Narnia") == "Narnia"
    assert canonical_country("") == ""
    assert set(region_names("Toscana")) >= {"Toscana", "Tuscany", "Toskana"}
    assert region_names("Bordeaux") == ("Bordeaux",)


def test_every_save_stores_the_italian_spelling():
    import test_auth_and_wines as harness
    from fastapi.testclient import TestClient

    from app.main import app

    harness.setup_function()
    try:
        client = TestClient(app)
        assert harness.register(client).status_code == 201
        wine = client.post("/api/v1/wines", json={"name": "Chianti", "region": "Tuscany"}).json()
        assert wine["region"] == "Toscana"
        item = client.post(
            "/api/v1/wishlist",
            json={"name": "Barolo", "region": "Piedmont", "country": "Italy", "currency": "CHF"},
        ).json()
        assert (item["region"], item["country"]) == ("Piemonte", "Italia")
    finally:
        harness.teardown_function()
