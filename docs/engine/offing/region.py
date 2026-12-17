"""The North-East Atlantic for the engine of `world_engine`: same answers, from files small enough for a browser.

`RegionEngine` reads the files of docs/data: water, records and fishing from one package, drift from squares of the map that are
fetched when an area needs them. `Site` turns the requests of the page into answers.
"""

from __future__ import annotations

import gzip
import json
import zipfile
from functools import cached_property, lru_cache
from pathlib import Path

import numpy as np
import pandas as pd
import shapely
from shapely import is_valid_reason
from shapely.geometry import box, shape
from shapely.geometry.base import BaseGeometry

from .geo import area_km2
from .world_engine import ATLASES, Tracks, WorldAtlas, WorldEngine, cells_in, layer_name, on_globe, packed
from .world_prepare import GAP, LAT, LAYERS, LON, NX, NY, SCALE, SCENARIOS, YEARS, layer_tag, service

MAX_KM2, MAX_CORNERS = 1_500_000, 20_000
PRESETS = Path(__file__).resolve().parent / "data" / "areas.geojson"
MODELS = 6


def whole(planes: np.ndarray) -> np.ndarray:
    """The int16 values whose low and high bytes were stored apart."""
    return np.ascontiguousarray(planes.T).view("<i2").reshape(-1)


class RegionAtlas(WorldAtlas):
    """Drift tracks of the region. The squares of the map come one by one, with `add`."""

    def __init__(self, key: str, files: Path, about: dict):
        self.key, self.files_dir, self.depth = key, files, ATLASES[key][1]
        self.scale, self.lost, self.k = about["scale"], about["lost"], about["K_m2s"]
        self.months = np.array([int(d[5:]) for d in about["dates"]])
        self.years = (int(about["dates"][0][:4]), int(about["dates"][-1][:4]))
        with np.load(files / f"starts_{key}.npz") as z:
            self.starts, self.square = z["starts"], z["square"]
        self.first = np.rint(self.starts / self.scale).astype("int32")
        self.tracks = {d: np.full((len(self.months), len(self.starts), 3, 2), self.lost, dtype="int16") for d in ("forward", "backward")}

    def add(self, square: int, parts) -> None:
        rows = np.flatnonzero(self.square == square)
        for d, tracks in self.tracks.items():
            if rows.size:
                step = whole(parts[f"{self.key}_{d}"]).reshape(2, 3, rows.size, len(self.months)).transpose(3, 2, 1, 0)
                tracks[:, rows] = np.where(step == GAP, self.lost, step + self.first[rows][None, :, None])

    def ends(self, inside: np.ndarray, direction: str) -> np.ndarray:
        a = self.tracks[direction][:, inside]
        return np.where(a == self.lost, np.nan, a * self.scale).astype("float32")


class RegionTracks(Tracks):
    """Tracks the map plays, one file for each season."""

    def __init__(self, key: str, files: Path, about: dict):
        self.key, self.files_dir = key, files
        self.scale, self.lost, self.days, self.dates = about["scale"], about["lost"], about["days"], about["dates"]
        with np.load(files / f"starts_{key}.npz") as z:
            self.starts = z["play"]
        self.files = self

    @lru_cache(maxsize=8)
    def __getitem__(self, season: str) -> np.ndarray:
        with np.load(self.files_dir / f"film_{self.key}_{season}.npz") as z:
            step = whole(z["steps"]).reshape(2, len(self.days), len(self.starts)).transpose(2, 1, 0)
        return np.where(step == GAP, self.lost, step + np.rint(self.starts / self.scale).astype("int32")[:, None]).astype("int16")


class RegionEngine(WorldEngine):
    def __init__(self, files: Path):
        super().__init__()
        self.files = Path(files)
        self.about = json.loads((self.files / "region.json").read_text())
        self.window, self.loaded = self.about["window"], set()
        with zipfile.ZipFile(self.files / "base.zip") as z:
            for name in z.namelist():
                (self.dir / name).write_bytes(z.read(name) if name.endswith(".npz") else gzip.decompress(z.read(name)))

    def _file(self, name: str) -> dict:
        with np.load(self.dir / name) as z:
            return dict(z)

    @cached_property
    def niches(self) -> pd.DataFrame:
        table = json.loads((self.dir / "niches.json").read_text(encoding="utf-8"))
        return pd.DataFrame({k: pd.Series(v, dtype=object if k in ("layer", "common", "red_list") else None) for k, v in table.items()})

    @cached_property
    def who(self) -> tuple:
        f = self._file("cells.npz")
        return f["ptr"], f["species"], f["records"]

    @cached_property
    def zone(self) -> np.ndarray:
        return self._file("grid.npz")["zone"]

    @cached_property
    def depth(self) -> np.ndarray:
        return self._file("grid.npz")["depth"]

    @cached_property
    def atlases(self) -> dict:
        return {k: RegionAtlas(k, self.files, v["atlas"]) for k, v in self.about["layers"].items()}

    @cached_property
    def tracks(self) -> dict:
        return {k: RegionTracks(k, self.files, v["film"]) for k, v in self.about["layers"].items()}

    # ------------------------------------------------------------ water, kept for a window of the globe

    @cached_property
    def water(self) -> dict:
        i0, i1, j0, j1 = self.window
        out = {}
        for layer in LAYERS:
            step = whole(self._file(f"temperature_{layer_tag(layer)}.npz")["step"]).reshape(len(YEARS), i1 - i0, j1 - j0)
            t = step.copy()
            for y in range(1, len(YEARS)):  # each year is stored as its change from the year before
                t[y] = np.where((step[y] == GAP) | (t[y - 1] == GAP), step[y], t[y - 1] + step[y])
            out[layer] = t
        return out

    @cached_property
    def changes(self) -> np.ndarray:
        i0, i1, j0, j1 = self.window
        return whole(self._file("deltas.npz")["deltas"]).reshape(len(SCENARIOS), MODELS, len(LAYERS), i1 - i0, j1 - j0)

    def _pick(self, a: np.ndarray, cells: np.ndarray) -> np.ndarray:
        """Values of `a` (..., lat, lon) at cells numbered over the globe, GAP outside the window."""
        i0, i1, j0, j1 = self.window
        i, j = cells // NX - i0, cells % NX - j0
        ok = (i >= 0) & (i < i1 - i0) & (j >= 0) & (j < j1 - j0)
        if ok.all():  # the usual case, read the way the worldwide engine does, so that sums round alike
            return a.reshape(a.shape[0], -1)[:, i * (j1 - j0) + j]
        out = np.full((a.shape[0], cells.size), GAP, dtype="int16")
        out[:, ok] = a[:, i[ok], j[ok]]
        return out

    def years_of(self, layer, cells: np.ndarray) -> np.ndarray:
        t = self._pick(self.water[layer], cells)
        return np.where(t == GAP, np.nan, t / SCALE)

    def future_of(self, layer, cells: np.ndarray, scenario: str) -> np.ndarray:
        base = self.years_of(layer, cells)[(YEARS >= 2005) & (YEARS <= 2014)].mean(axis=0)
        d = self._pick(self.changes[SCENARIOS.index(scenario), :, LAYERS.index(layer)], cells)
        return base + np.where(d == GAP, np.nan, d / SCALE)

    def _worth(self, cells, *rest):
        """The boundary tool stays in the region, so that the boundary it proposes can be tested here."""
        value, goal = super()._worth(cells, *rest)
        w, e, s, n = self.about["region"]
        lon, lat = LON[cells % NX], LAT[cells // NX]
        return np.where((lon > w + 0.13) & (lon < e - 0.13) & (lat > s + 0.13) & (lat < n - 0.13), value, np.nan), goal

    def suitable(self, layer: str, lo: float, hi: float, lon: float, lat: float) -> dict:
        """Where a temperature band lies around a point, every year since 1993, and how many climate models keep it in 2045-2054."""
        key = next((k for k in LAYERS if layer_name(k) == layer), None)
        if key is None:
            raise ValueError("Unknown layer")
        i0 = int(np.clip(np.argmin(np.abs(LAT - lat)) - 100, 0, NY - 200))
        j = (int(np.argmin(np.abs(LON - ((lon + 180) % 360 - 180)))) - 160 + np.arange(320)) % NX
        cells = (np.arange(i0, i0 + 200)[:, None] * NX + j).ravel()
        t = self._pick(self.water[key], cells).astype("float32")
        t[t == GAP] = np.nan
        t /= SCALE
        with np.errstate(invalid="ignore"):
            ok = np.stack([(m >= lo) & (m <= hi) for m in (np.nanmean(t[max(y - 2, 0):y + 3], axis=0) for y in range(len(YEARS)))])
            base = t[(YEARS >= 2005) & (YEARS <= 2014)].mean(axis=0)
            future = {}
            for n, sc in enumerate(SCENARIOS):
                d = self._pick(self.changes[n, :, LAYERS.index(key)], cells)
                p = base + np.where(d == GAP, np.nan, d / SCALE)
                future[sc] = packed(((p >= lo) & (p <= hi)).sum(axis=0).astype("uint8"))
        west = float(LON[j[0]])
        return {"years": YEARS.tolist(), "lon": [west, west + 0.25 * 319], "lat": [float(LAT[i0]), float(LAT[i0 + 199])], "shape": [200, 320],
                "ocean": packed(np.isfinite(base).astype("uint8")), "maps": packed(np.packbits(ok, axis=1)), "models": MODELS, "future": future}


class Site:
    """The requests of the page. `needs` names the files an answer wants first; `answer` gives the answer."""

    def __init__(self, files):
        self.engine = RegionEngine(Path(files))
        fc = json.loads(PRESETS.read_text(encoding="utf-8"))
        self.presets = {f["properties"]["id"]: {"geometry": shape(f["geometry"]), **f["properties"]} for f in fc["features"]}

    def polygon(self, geometry: dict) -> BaseGeometry:
        try:
            geom = shape(geometry)
        except Exception:
            raise ValueError("This is not a GeoJSON polygon.")
        if geom.geom_type not in ("Polygon", "MultiPolygon") or geom.is_empty:
            raise ValueError("Offing needs a polygon.")
        if shapely.get_num_coordinates(geom) > MAX_CORNERS:
            raise ValueError(f"The boundary has more than {MAX_CORNERS:,} corners. Simplify it first.")
        if not geom.is_valid:
            raise ValueError(f"The boundary crosses itself ({is_valid_reason(geom).split('[')[0].lower()}).")
        w, e, s, n = self.engine.about["region"]
        if not box(w, s, e, n).covers(geom):
            raise ValueError(f"This page covers the North-East Atlantic: draw between {-w:.0f}° and {-e:.0f}° W, {s:.0f}° and {n:.0f}° N.")
        geom = on_globe(geom)
        if area_km2(geom) > MAX_KM2:
            raise ValueError(f"The area is larger than {MAX_KM2:,} km².")
        return geom

    def _area(self, body: dict) -> BaseGeometry:
        known = self.presets.get(body.get("preset"))
        return known["geometry"] if known and "name" in body else self.polygon(body["geometry"])

    def needs(self, kind: str, body: dict) -> list[str]:
        if kind == "tracks":
            return [f"film_{body['layer']}_{body['season']}.npz"]
        if kind != "area":
            return []
        area = self._area(body)
        squares = {int(q) for a in self.engine.atlases.values() for q in np.unique(a.square[a.inside(area)])}
        return [f"drift/{q}.npz" for q in sorted(squares - self.engine.loaded)]

    def answer(self, kind: str, body: dict):
        return getattr(self, f"_{kind}")(body)

    def _area_answer(self, body: dict) -> dict:
        known, geom, name = self.presets.get(body.get("preset")), self._area(body), str(body.get("name") or "Your area")[:120]
        if not (self.engine.zone.ravel()[cells_in(geom)] >= 0).any():
            raise ValueError("There is no sea in this area.")
        for file in self.needs("area", body):
            square = int(Path(file).stem)
            with np.load(self.engine.files / file) as parts:
                for a in self.engine.atlases.values():
                    a.add(square, parts)
            self.engine.loaded.add(square)
        targets = {q["name"]: q["geometry"] for q in self.presets.values() if q["name"] != name}
        targets |= {n[:120]: self.polygon(g) for n, g in (body.get("others") or {}).items() if n != name}
        return self.engine.answer(geom, name, body.get("designated"), body.get("bands"), targets,
                                  kind=known["kind"] if known else "Drawn in Offing", source=known["source"] if known else "Drawn in Offing")

    def _suggest(self, body: dict) -> dict:
        protected = [p["geometry"] for k, p in self.presets.items() if p["kind"] == "Protected by OSPAR" and k != body.get("preset")]
        return self.engine.suggest(self.polygon(body["geometry"]), body.get("species") or [], float(body.get("grow", 0.25)), bool(body.get("same_size")),
                                   body.get("scenario", "ssp245"), body.get("designated"), 0.3, protected)

    def _tracks(self, body: dict) -> dict:
        return self.engine.tracks[body["layer"]].play(self.polygon(body["geometry"]), body["season"])

    def _suitable(self, body: dict) -> dict:
        return self.engine.suitable(body["layer"], *(float(body[k]) for k in ("lo", "hi", "lon", "lat")))

    def call(self, step: str, kind: str, text: str) -> str:
        """From and to JSON, for the page. A request that cannot be answered comes back as {"detail": why}."""
        try:
            body = json.loads(text)
            out = self.needs(kind, body) if step == "needs" else self._area_answer(body) if kind == "area" else self.answer(kind, body)
            return json.dumps({"ok": out}, allow_nan=False)
        except ValueError as why:
            return json.dumps({"detail": str(why)})
