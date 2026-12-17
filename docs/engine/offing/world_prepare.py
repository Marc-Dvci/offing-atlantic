"""The grid every file of Offing shares: quarter degree cells, numbered over the whole globe."""

import numpy as np

from .config import data_dir
from .habitat import BOTTOM, LEVELS_M

NY, NX = 680, 1440
LON = -180 + 1 / 12 + 0.25 * np.arange(NX)
LAT = -80 + 1 / 12 + 0.25 * np.arange(NY)
YEARS = np.arange(1993, 2026)
LAYERS = [BOTTOM, *LEVELS_M]
SCENARIOS = ("ssp245", "ssp585")
SCALE, GAP = 500, -32768


def home():
    return data_dir() / "world"


def service():
    p = home() / "service"
    p.mkdir(parents=True, exist_ok=True)
    return p


def layer_tag(layer) -> str:
    return "bottom" if layer == BOTTOM else f"z{layer:g}"
