"""Layers of water, and the share of an area whose temperature lies in a range."""

import numpy as np

# Levels of the GLORYS12 reanalysis used for the habitat maps (m), and the sea floor.
LEVELS_M = [0.5, 47.0, 110.0, 222.0, 541.0, 1062.0, 1942.0]
BOTTOM = "bottom"


def share_in_band(values: np.ndarray, lo, hi) -> np.ndarray:
    """Share of ocean cells inside each [lo, hi] band. `values` is (time or model, cell); lo and hi may be
    arrays (one band per species). Returns (band, time); NaN where no cell holds water."""
    lo, hi = np.atleast_1d(lo)[:, None, None], np.atleast_1d(hi)[:, None, None]
    ocean = np.isfinite(values).sum(axis=1)
    ok = ((values >= lo) & (values <= hi)).sum(axis=2)
    return np.where(ocean > 0, ok / np.maximum(ocean, 1), np.nan)
