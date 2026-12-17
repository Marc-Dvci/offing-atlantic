"""Which State a fishing flag (ISO 3166 alpha-3 code) belongs to, with the names Marine Regions uses for national zones."""

from __future__ import annotations

import json
from functools import lru_cache

# Flags of States without a sea of their own, and codes Marine Regions does not list.
EXTRA = {"AUT": "Austria", "BOL": "Bolivia", "CHE": "Switzerland", "CZE": "Czechia", "HUN": "Hungary", "LUX": "Luxembourg", "MDA": "Moldova",
         "MNG": "Mongolia", "PRY": "Paraguay", "SVK": "Slovakia", "SWZ": "Eswatini", "TCD": "Chad", "UGA": "Uganda", "ZMB": "Zambia", "ZWE": "Zimbabwe",
         "HKG": "China", "MAC": "China", "TWN": "Taiwan", "UKR": "Ukraine", "FLK": "United Kingdom"}
# Codes sent by a few transponders for States that have neither a coast nor a fishing fleet at sea: taken as unknown, not as a State to consult.
NO_FLEET = {"AFG", "AND", "BTN", "CAF", "KGZ", "UNK", "VAT"}


@lru_cache(maxsize=1)
def table() -> dict[str, str]:
    from .world_prepare import service

    path = service() / "flag_states.json"
    return {**(json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}), **EXTRA}


def state_of(code: str) -> str | None:
    """The State's name, the code itself when it is not known, None when the ship's flag is unknown."""
    if not code or code in NO_FLEET or code.startswith(("UNKNOWN", "INVALID")):
        return None
    return table().get(code, code)
