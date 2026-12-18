"""Wine regions written in different languages ("Toscana", "Tuscany") share one key.

Mirrors REGIONS in frontend/src/domain/places.ts; tests/test_regions.py keeps them in step.
"""

import re
import unicodedata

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


def region_key(value: str | None) -> str:
    """The same key for a region whatever language it is written in."""
    normalized = normalize_place(value or "")
    return _KEYS.get(normalized, normalized)
