"""What in a written wine name or producer does not tell one wine from another."""

import re
from datetime import UTC, datetime

# What a producer is, not who: "Azienda Cadenazzi" and "Cantina Cadenazzi" are one name.
GENERIC_WORDS = set(
    "azienda aziende agricola agricole agr az vitivinicola vitivinicole vinicola vini vino "
    "cantina cantine tenuta tenute fattoria podere poderi societa soc srl sagl spa sa snc sas "
    "winery estate weingut chateau domaine domaines bodega bodegas cave caves "
    "fratelli flli lli figli di del della dei de du des la le les e et and the".split()
)
# "Cuvée 1955", "Anno 1950": here the year is the wine's name.
_YEAR_IS_NAME = r"(?:cuv[eé]e|anno|dal|since|depuis|seit)"
_VINTAGE = re.compile(r"(.*\w)[\W_]+((?:19|20)\d\d)\W*")


def producer_core(producer: str) -> str:
    """The words of an already normalized producer that say who it is."""
    own = (word for word in producer.split() if len(word) > 1 and word not in GENERIC_WORDS)
    return " ".join(own) or producer


def split_vintage(name: str, vintage: str = "") -> tuple[str, str]:
    """The name without the vintage written at its end, and the vintage.

    A year other than the wine's own vintage is part of the name and stays.
    """
    match = _VINTAGE.fullmatch(name.strip())
    if match is None or int(match[2]) > datetime.now(UTC).year + 1:
        return name, vintage
    if re.search(rf"\b{_YEAR_IS_NAME}$", match[1], re.IGNORECASE):
        return name, vintage
    if vintage.strip() not in {"", match[2]}:
        return name, vintage
    return match[1], match[2]
