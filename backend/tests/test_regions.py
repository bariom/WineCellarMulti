"""The backend region table must match the frontend one it mirrors."""

import re
from pathlib import Path

from app.core.regions import REGION_NAMES, region_key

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
