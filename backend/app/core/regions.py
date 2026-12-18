"""Wine regions and countries written in any language ("Toscana", "Tuscany", "Italy").

Regions and countries are stored in Italian, the app's main language, so that queries,
comparisons and search see one spelling; the app shows them in the reader's language.
REGION_NAMES mirrors REGIONS in frontend/src/domain/places.ts (tests/test_regions.py keeps
them in step); country_names.json holds every country's name in the six wine languages,
from the same Intl data the frontend uses.
"""

import json
import re
import unicodedata
from pathlib import Path

# Italian name, English name, then other common spellings.
REGION_NAMES: list[tuple[str, ...]] = [
    # Italy
    ("Piemonte", "Piedmont", "Piemont"),
    ("Lombardia", "Lombardy", "Lombardei", "Lombardie"),
    ("Toscana", "Tuscany", "Toskana", "Toscane"),
    ("Sicilia", "Sicily", "Sizilien", "Sicile"),
    ("Sardegna", "Sardinia", "Sardinien", "Sardaigne", "Cerdena"),
    ("Puglia", "Apulia", "Apulien", "Pouilles"),
    ("Valle d'Aosta", "Aosta Valley", "Vallee d Aoste", "Aostatal"),
    ("Lazio", "Lazio", "Latium"),
    ("Trentino-Alto Adige", "Trentino-South Tyrol", "Trentino Alto Adige", "Trentino-Südtirol"),
    ("Alto Adige", "South Tyrol", "Südtirol", "Sudtirol"),
    ("Friuli-Venezia Giulia", "Friuli-Venezia Giulia", "Friuli Venezia Giulia", "Friuli"),
    ("Marche", "Marche", "The Marches", "Marken"),
    # France
    ("Borgogna", "Burgundy", "Bourgogne", "Burgund", "Borgona"),
    (
        "Valle del Rodano",
        "Rhône Valley",
        "Rhone",
        "Rodano",
        "Vallee du Rhone",
        "Rhonetal",
        "Cotes du Rhone region",
    ),
    ("Valle della Loira", "Loire Valley", "Loire", "Loira", "Val de Loire", "Vallee de la Loire"),
    ("Alsazia", "Alsace", "Elsass", "Alsacia"),
    ("Provenza", "Provence", "Provenza"),
    ("Linguadoca", "Languedoc"),
    ("Linguadoca-Rossiglione", "Languedoc-Roussillon", "Languedoc Roussillon"),
    ("Rossiglione", "Roussillon"),
    ("Sud-Ovest", "South West France", "Sud Ouest", "Southwest France", "Sud-Ouest"),
    ("Savoia", "Savoie", "Savoy", "Savoyen"),
    ("Corsica", "Corsica", "Corse", "Korsika"),
    # Spain
    ("Catalogna", "Catalonia", "Cataluna", "Catalunya", "Katalonien", "Catalogne"),
    ("Andalusia", "Andalusia", "Andalucia", "Andalusien", "Andalousie"),
    ("Castiglia e León", "Castile and León", "Castilla y Leon", "Castiglia e Leon"),
    ("Castiglia-La Mancia", "Castile-La Mancha", "Castilla-La Mancha", "Castilla La Mancha"),
    ("Navarra", "Navarre", "Navarra"),
    ("Paesi Baschi", "Basque Country", "Pais Vasco", "Euskadi"),
    ("Isole Canarie", "Canary Islands", "Canarias", "Islas Canarias", "Canarie"),
    ("Isole Baleari", "Balearic Islands", "Baleares", "Islas Baleares"),
    # Germany and Austria
    ("Mosella", "Mosel", "Moselle", "Mosel-Saar-Ruwer"),
    ("Palatinato", "Palatinate", "Pfalz"),
    ("Franconia", "Franconia", "Franken"),
    ("Assia Renana", "Rheinhessen", "Rhine Hesse", "Rhinehessen"),
    ("Bassa Austria", "Lower Austria", "Niederösterreich", "Niederosterreich"),
    ("Stiria", "Styria", "Steiermark"),
    # Switzerland
    ("Vallese", "Valais", "Wallis"),
    ("Grigioni", "Grisons", "Graubünden", "Graubunden"),
    ("Ginevra", "Geneva", "Genève", "Geneve", "Genf"),
    ("Vaud", "Vaud", "Waadt"),
    ("Neuchâtel", "Neuchâtel", "Neuenburg"),
    # Elsewhere
    ("Australia Meridionale", "South Australia"),
    ("Australia Occidentale", "Western Australia"),
    ("Peloponneso", "Peloponnese", "Peloponnisos"),
    ("Creta", "Crete", "Kreta"),
    ("Macedonia", "Macedonia", "Makedonia"),
]


def normalize_place(value: str) -> str:
    """Lowercase, without accents, apostrophes or punctuation, single-spaced."""
    text = unicodedata.normalize("NFD", value)
    text = "".join(char for char in text if not unicodedata.combining(char)).lower()
    text = re.sub(r"[’'`´]", "", text)
    return re.sub(r"[^a-z0-9]+", " ", text).strip()


_KEYS = {
    normalize_place(name): normalize_place(names[1]) for names in REGION_NAMES for name in names
}


_ITALIAN = {normalize_place(name): names[0] for names in REGION_NAMES for name in names}
_ALL_NAMES = {normalize_place(name): names for names in REGION_NAMES for name in names}

# Country names Intl does not produce, or produces differently (as in places.ts).
_COUNTRY_ALIASES = {
    "usa": "US", "u s a": "US", "united states of america": "US",
    "stati uniti d america": "US", "america": "US",
    "uk": "GB", "great britain": "GB", "gran bretagna": "GB", "england": "GB",
    "inghilterra": "GB", "scotland": "GB",
    "holland": "NL", "olanda": "NL", "czech republic": "CZ", "repubblica ceca": "CZ",
    "macedonia": "MK", "north macedonia": "MK", "moldavia": "MD", "sud africa": "ZA",
}  # fmt: skip
_COUNTRY_NAMES: dict[str, list[str]] = json.loads(
    (Path(__file__).with_name("country_names.json")).read_text(encoding="utf-8")
)
_COUNTRY_CODES = dict(_COUNTRY_ALIASES)
for _code, _names in _COUNTRY_NAMES.items():
    for _name in _names:
        _COUNTRY_CODES.setdefault(normalize_place(_name), _code)


def _clean(value: str | None) -> str:
    return " ".join((value or "").split())


def region_key(value: str | None) -> str:
    """The same key for a region whatever language it is written in."""
    normalized = normalize_place(value or "")
    return _KEYS.get(normalized, normalized)


def region_names(value: str | None) -> tuple[str, ...]:
    """Every name of a known region (for data keyed by one spelling), else the value itself."""
    text = _clean(value)
    return _ALL_NAMES.get(normalize_place(text), (text,) if text else ())


def canonical_region(value: str | None) -> str:
    """A known region in Italian ("Tuscany" -> "Toscana"); anything else as written, trimmed."""
    text = _clean(value)
    return _ITALIAN.get(normalize_place(text), text)


def country_code(value: str | None) -> str:
    """The ISO code of a country written in any common language or as a code, or ""."""
    key = normalize_place(value or "")
    if re.fullmatch(r"[a-z]{2}", key) and key not in _COUNTRY_ALIASES:
        return key.upper() if key.upper() in _COUNTRY_NAMES else ""
    return _COUNTRY_CODES.get(key, "")


def canonical_country(value: str | None) -> str:
    """A known country in Italian ("Italy", "IT" -> "Italia"); anything else as written."""
    text = _clean(value)
    code = country_code(text)
    return _COUNTRY_NAMES[code][0] if code else text
