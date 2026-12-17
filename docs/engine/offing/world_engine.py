"""Answers for any area of the ocean, and the decision tools, from the files `world_prepare` and the world atlas write.

Everything is read from memory-mapped arrays, so an answer touches only the cells it needs.
"""

from __future__ import annotations

import base64
import json
import warnings
from functools import cached_property

import numpy as np
import pandas as pd
import shapely
from scipy import ndimage
from shapely import contains_xy
from shapely.geometry import MultiPolygon, box, mapping, shape
from shapely.geometry.base import BaseGeometry

from .config import EDITO_CREDIT
from .flags import state_of
from .geo import area_km2
from .habitat import BOTTOM, share_in_band
from .world_prepare import GAP, LAT, LAYERS, LON, NX, NY, SCALE, SCENARIOS, YEARS, home, layer_tag, service

# A layer with no water gives an empty mean: expected, and answered with NaN.
for _text in ("Mean of empty slice", "All-NaN slice encountered"):
    warnings.filterwarnings("ignore", message=_text, category=RuntimeWarning)

SEASONS = {"winter": (12, 1, 2), "spring": (3, 4, 5), "summer": (6, 7, 8), "autumn": (9, 10, 11)}
ATLASES = {"surface": ("15.8", "15 m"), "deep": ("1062.4", "1,062 m")}
DAYS = (30, 60, 90)
NEAR_DEG = 0.5  # records this close to an area count as its own
NEIGHBOUR_DEG = 2.0  # a State whose zone comes this close is a neighbour
SOUTH, NORTH = -78.0, 85.0  # the waters Offing answers for
CELL_KM2 = (111.195 * 0.25) ** 2 * np.cos(np.radians(LAT))


def layer_name(layer) -> str:
    return "seabed" if layer == BOTTOM else "surface" if layer < 1 else f"{layer:,.0f} m"


def basin_of(lon: float, lat: float) -> str:
    """The basin whose drift test applies (T1 and T5 in the North Atlantic, T6 and T7 elsewhere; same order as their protocol).

    The South China Sea lies in the Indian row of the protocol, but 2 of its 1,500 surface tracks and none of the deep ones did: it is
    named apart, so that the app does not call drift tested there."""
    if 0 < lat < 30 and (99.2 if lat > 6 else 104) <= lon <= 120:
        return "South China Sea"
    if -70 <= lon <= -10 and 20 <= lat <= 60:
        return "North Atlantic"
    if lat < -45:
        return "Southern Ocean"
    if lat < 20 and -70 <= lon <= 20:
        return "South and tropical Atlantic"
    if lat < 30 and 20 <= lon <= 120:
        return "Indian Ocean"
    if lat < 0 and (lon >= 145 or lon <= -70):
        return "South Pacific"
    if 0 <= lat < 65 and (lon >= 120 or lon <= -78):
        return "North Pacific"
    return ""


def on_globe(geom: BaseGeometry) -> BaseGeometry:
    """The same area with every longitude in -180..180: a part drawn across 180 degrees comes back on the other side."""
    parts = []
    for shift in (-360, 0, 360):
        p = shapely.transform(geom, lambda c, s=shift: c + [s, 0]).intersection(box(-180, -90, 180, 90))
        parts += [g for g in getattr(p, "geoms", [p]) if g.geom_type == "Polygon" and g.area > 0]
    return parts[0] if len(parts) == 1 else MultiPolygon(parts)


def cells_of(geom: BaseGeometry) -> np.ndarray:
    """Flat indices of the quarter degree cells whose centre lies in the area."""
    out = []
    for g in getattr(geom, "geoms", [geom]):
        x0, y0, x1, y1 = g.bounds
        i, j = np.flatnonzero((LAT >= y0) & (LAT <= y1)), np.flatnonzero((LON >= x0) & (LON <= x1))
        if i.size and j.size:
            xx, yy = np.meshgrid(LON[j], LAT[i])
            hit = contains_xy(g, xx, yy)
            out.append((i[:, None] * NX + j[None, :])[hit])
    return np.unique(np.concatenate(out)) if out else np.empty(0, dtype="int64")


def cells_in(geom: BaseGeometry) -> np.ndarray:
    """The same, and for an area too small to hold a cell centre, the cell it lies in."""
    c = cells_of(geom)
    if c.size:
        return c
    p = geom.representative_point()
    return np.array([int(np.argmin(np.abs(LAT - p.y))) * NX + int(np.argmin(np.abs(LON - p.x)))])


def packed(a: np.ndarray) -> str:
    return base64.b64encode(np.ascontiguousarray(a).tobytes()).decode()


def states_in(zone: str) -> list[str]:
    """The States behind the name of a zone: each one for joint waters, the name itself otherwise."""
    return zone[len("Joint waters ("):-1].split(" / ") if zone.startswith("Joint waters (") else [zone]


class WorldAtlas:
    def __init__(self, key: str):
        level, self.depth = ATLASES[key]
        folder = home() / f"atlas_z{level}"
        about = json.loads((folder / "complete.json").read_text())  # absent until the atlas is finished
        self.scale, self.lost, self.k = about["scale"], about["lost"], about["K_m2s"]
        self.starts = np.load(folder / "starts.npy")
        self.months = np.array([int(d[5:]) for d in about["dates"]])
        self.years = (int(about["dates"][0][:4]), int(about["dates"][-1][:4]))
        self.files = {d: [np.load(folder / f"{m}_{d}.npy", mmap_mode="r") for m in about["dates"]] for d in ("forward", "backward")}

    def inside(self, area: BaseGeometry) -> np.ndarray:
        hits = []
        for g in getattr(area, "geoms", [area]):
            x0, y0, x1, y1 = g.bounds
            near = np.flatnonzero((self.starts[:, 0] >= x0) & (self.starts[:, 0] <= x1) & (self.starts[:, 1] >= y0) & (self.starts[:, 1] <= y1))
            hits.append(near[contains_xy(g, self.starts[near, 0], self.starts[near, 1])])
        hit = np.unique(np.concatenate(hits))
        if not hit.size:  # smaller than the grid: the nearest start
            c = area.representative_point()
            hit = np.array([np.argmin((self.starts[:, 0] - c.x) ** 2 + (self.starts[:, 1] - c.y) ** 2)])
        return hit

    def ends(self, inside: np.ndarray, direction: str) -> np.ndarray:
        """End points (release, start, day, lon/lat) in degrees, NaN where lost."""
        a = np.stack([f[inside] for f in self.files[direction]])
        return np.where(a == self.lost, np.nan, a * self.scale).astype("float32")


class Tracks(WorldAtlas):
    """Positions every 5 days, for one release date in each season: what the map plays."""

    def __init__(self, key: str):
        folder = home() / f"tracks_z{ATLASES[key][0]}"
        about = json.loads((folder / "complete.json").read_text())
        self.scale, self.lost, self.days, self.dates = about["scale"], about["lost"], about["days"], about["dates"]
        self.starts = np.load(folder / "starts.npy")
        self.files = {s: np.load(folder / f"{s}.npy", mmap_mode="r") for s in self.dates}

    def play(self, area: BaseGeometry, season: str, most: int = 600) -> dict:
        """Tracks that start in the area, at most `most` of them spread evenly: day 0, then every 5 days, lon and lat in `scale` degrees."""
        inside = self.inside(area)
        total = int(inside.size)
        if total > most:
            inside = inside[np.linspace(0, total - 1, most).astype(int)]
        first = np.rint(self.starts[inside] / self.scale).astype("int16")[:, None]
        a = np.concatenate([first, np.asarray(self.files[season][inside])], axis=1)
        return {"days": [0, *self.days], "date": self.dates[season], "scale": self.scale, "lost": self.lost, "shape": list(a.shape), "tracks": packed(a.astype("<i2"))}


class Fishing:
    def __init__(self):
        about = json.loads((service() / "fishing.json").read_text())
        self.words, self.span = about["words"], about["fleet_years"]
        self.tables = {k: dict(np.load(service() / f"fishing_{k}.npz")) for k in ("year", "month", "flag", "gear")}

    @staticmethod
    def cells(area: BaseGeometry) -> np.ndarray:
        """Cells of the 0.1 degree fishing grid whose centre lies in the area."""
        out = []
        for g in getattr(area, "geoms", [area]):
            x0, y0, x1, y1 = g.bounds
            j, i = np.arange(int((x0 + 180) * 10) - 1, int((x1 + 180) * 10) + 2), np.arange(int((y0 + 90) * 10) - 1, int((y1 + 90) * 10) + 2)
            xx, yy = np.meshgrid(j / 10 - 180 + 0.05, i / 10 - 90 + 0.05)
            hit = contains_xy(g, xx, yy)
            out.append((i[:, None] * 3600 + j[None, :] % 3600)[hit])
        return np.unique(np.concatenate(out))

    def total(self, cells: np.ndarray, by: str) -> dict:
        t = self.tables[by]
        lo, hi = np.searchsorted(t["cell"], cells, "left"), np.searchsorted(t["cell"], cells, "right")
        rows = np.concatenate([np.arange(a, b) for a, b in zip(lo, hi) if b > a]) if (hi > lo).any() else np.empty(0, dtype=int)
        sums = np.bincount(t["code"][rows], weights=t["hours"][rows], minlength=len(self.words[by]))
        return {str(w): round(float(h), 1) for w, h in zip(self.words[by], sums)}

    @cached_property
    def quarter(self) -> np.ndarray:
        """Hours a year on the quarter degree grid, for the boundary tool."""
        t = self.tables["flag"]
        lat, lon = t["cell"] // 3600 / 10 - 90 + 0.05, t["cell"] % 3600 / 10 - 180 + 0.05
        i, j = np.floor((lat - LAT[0]) * 4 + 0.5).astype(int), np.floor((lon - LON[0]) * 4 + 0.5).astype(int) % NX
        ok = (i >= 0) & (i < NY)
        return np.bincount(i[ok] * NX + j[ok], weights=t["hours"][ok], minlength=NY * NX)


# ---------------------------------------------------------------- the shape of a suggested boundary

EDGE = ndimage.generate_binary_structure(2, 1)


def _block(first) -> int:
    """Side, in cells, of the blocks of sea a boundary grows by: a fifth of the width of the area, so no arm is thinner than that."""
    n = int(first.sum())
    return 1 if n < 60 else int(np.clip(round(np.sqrt(n) / 5), 3, 25)) | 1


def _grow(first, open_sea, score, pull, km2, most: float) -> np.ndarray:
    """Add the best blocks of sea along the edge, as long as the area stays under `most` km2."""
    m = _block(first)
    total = lambda a: ndimage.uniform_filter(a.astype("float64"), m, mode="constant") * m * m
    around = lambda a: ndimage.uniform_filter(a.astype("float64"), m + 2, mode="constant")
    worth = np.where(open_sea, score + 0.6 * pull, 0.0)
    inside, size = first.copy(), float(km2[first].sum())
    while True:
        new = open_sea & ~inside
        edge = ndimage.binary_dilation(inside, EDGE) & new
        count, gain, cost = total(new), total(np.where(new, worth, 0.0)), total(np.where(new, km2, 0.0))
        with np.errstate(divide="ignore", invalid="ignore"):
            # The mean worth of the sea a block adds, and how well the block fits against the area already there.
            rank = np.where(edge & (size + cost <= most) & (gain > 0.02 * count), gain / np.maximum(count, 1) + around(inside), -np.inf)
        i, j = np.unravel_index(np.argmax(rank), rank.shape)
        if not np.isfinite(rank[i, j]):
            return inside
        h = m // 2
        box_ = np.zeros_like(inside)
        box_[max(i - h, 0):i + h + 1, max(j - h, 0):j + h + 1] = True
        inside = inside | _attached(inside | (box_ & new), inside)
        size = float(km2[inside].sum())


def _attached(inside, first) -> np.ndarray:
    """The pieces that hold a part of the original area."""
    label, _ = ndimage.label(inside, EDGE)
    keep = np.unique(label[first])
    return np.isin(label, keep[keep > 0])


def _drop_useless(inside, first, useless) -> np.ndarray:
    """Give back added sea of no use, except where it is the way to good habitat further out."""
    label, n = ndimage.label(inside & ~first & useless, EDGE)
    for k in range(1, n + 1):
        less = inside & (label != k)
        if _attached(less, first).sum() == less.sum():
            inside = less
    return inside


def _thin(first) -> int:
    """Width, in cells, under which a strip is too thin to keep: half a block, and never a single cell in a larger area."""
    m = _block(first)
    return 1 if m == 1 else max(m // 2, 2)


def _tidy(inside, first) -> np.ndarray:
    """Give back added strips thinner than half a block, added pieces smaller than a block, and pieces cut off from the area."""
    w = _thin(first)
    wide = ndimage.binary_opening(np.pad(inside, w), np.ones((w, w), bool))[w:-w, w:-w] & inside
    label, n = ndimage.label(wide & ~first, EDGE)
    small = np.flatnonzero(np.bincount(label.ravel(), minlength=n + 1) < _block(first) ** 2)
    return _attached(first | (wide & ~np.isin(label, small[small > 0])), first)


def _fill(inside, open_sea) -> np.ndarray:
    """Close holes smaller than half a block: nobody would manage them apart."""
    label, n = ndimage.label(ndimage.binary_fill_holes(inside) & ~inside, EDGE)
    for k in range(1, n + 1):
        hole = label == k
        if hole.sum() <= max(_block(inside) ** 2 / 2, 1) and open_sea[hole].all():
            inside = inside | hole
    return inside


def _shrink(inside, score, km2, size0: float) -> np.ndarray:
    """Give back blocks of sea from the edge, the least useful and most exposed first, until the original size, in as many pieces as before."""
    pieces, m = ndimage.label(inside, EDGE)[1], _block(inside)
    while m >= 1:
        total = lambda a, w=m: ndimage.uniform_filter(a.astype("float64"), w, mode="constant") * w * w
        size, barred = float(km2[inside].sum()), np.zeros_like(inside)
        while size > size0:
            count, cost = total(inside), total(np.where(inside, km2, 0.0))
            edge = inside & ~ndimage.binary_erosion(inside, EDGE) & ~barred
            with np.errstate(divide="ignore", invalid="ignore"):
                rank = np.where(edge & (size - cost >= 0.995 * size0), total(np.where(inside, score, 0.0)) / np.maximum(count, 1)
                                + ndimage.uniform_filter(inside.astype("float64"), m + 2, mode="constant"), np.inf)
            i, j = np.unravel_index(np.argmin(rank), rank.shape)
            if not np.isfinite(rank[i, j]):
                break
            less, h = inside.copy(), m // 2
            less[max(i - h, 0):i + h + 1, max(j - h, 0):j + h + 1] = False
            if ndimage.label(less, EDGE)[1] > pieces:
                barred[i, j] = True
                continue
            inside, size = less, float(km2[less].sum())
        m = m // 2 if m % 4 == 3 else m // 2 - 1 if m > 4 else m - 2  # finish with smaller blocks, odd ones only
    return inside


def _outline(area: BaseGeometry, inside, first, barred, lon, lat, protected=()) -> BaseGeometry:
    """The boundary of the chosen cells, with the original corners wherever it does not move and few corners elsewhere."""
    def squares(m):
        return shapely.union_all(shapely.box(lon[m] - 0.125, lat[m] - 0.125, lon[m] + 0.125, lat[m] + 0.125), grid_size=1e-6)

    west, parts = float(lon[0, 0]) - 1, []  # the original area on the longitudes of the window
    for g in getattr(area, "geoms", [area]):
        turn = 360 * np.ceil((west - g.bounds[0]) / 360)
        parts.append(shapely.transform(g, lambda c, t=turn: c + [t, 0]))
    home_ = shapely.make_valid(shapely.union_all(parts))
    added, dropped = inside & ~first, first & ~inside
    loose = 0.26 if _block(first) > 1 else 0.0  # single cells stay squares: simplified, they would turn into spikes
    shape_ = home_
    if added.any():
        new = squares(added).simplify(loose)
        # Closing by a cell fills the slivers between the new sea and a slanting original side.
        shape_ = home_.union(home_.union(new).buffer(0.2, join_style="mitre").buffer(-0.2, join_style="mitre").intersection(new.buffer(0.3, join_style="mitre")))
    if dropped.any():
        shape_ = shape_.difference(squares(dropped).simplify(loose).buffer(0.01, join_style="mitre")).buffer(-0.1, join_style="mitre").buffer(0.1, join_style="mitre")
    shape_ = shapely.make_valid(shape_.simplify(0.002))
    if barred.any():  # last, so that nothing drawn after it can cross into national waters
        shape_ = shapely.make_valid(shape_.difference(squares(barred).buffer(0.002, join_style="mitre").difference(home_)))
    middle = float(lon.mean())
    for g in (q for p in protected for q in getattr(p, "geoms", [p])):  # along a protected area, follow its own side and not the cells
        turn = 360 * round((middle - g.centroid.x) / 360)
        shape_ = shapely.make_valid(shape_.difference(shapely.transform(g, lambda c, t=turn: c + [t, 0]).difference(home_)))
    holds = lambda g, m: bool(contains_xy(g, lon[m], lat[m]).any())
    solid = [shapely.Polygon(g.exterior, [h for h in g.interiors if shapely.Polygon(h).area > 0.2 or holds(shapely.Polygon(h), barred)])
             for g in getattr(shape_, "geoms", [shape_]) if g.geom_type == "Polygon" and holds(g, inside)]  # no sliver without a cell of its own
    return solid[0] if len(solid) == 1 else MultiPolygon(solid)


class WorldEngine:
    def __init__(self):
        self.dir = service()
        self._small: dict[str, object] = {}

    def small(self, name: str, default=None):
        """A small JSON file, read once; `default` when it has not been made."""
        if name not in self._small:
            p = self.dir / name
            self._small[name] = json.loads(p.read_text(encoding="utf-8")) if p.exists() else default
        return self._small[name]

    @cached_property
    def temps(self) -> dict:
        return {layer: np.load(home() / "temperature" / f"{layer_tag(layer)}.npy", mmap_mode="r") for layer in LAYERS}

    @cached_property
    def deltas(self) -> np.ndarray:
        return np.load(self.dir / "deltas.npy", mmap_mode="r")

    @cached_property
    def niches(self) -> pd.DataFrame:
        n = pd.read_parquet(self.dir / "niches.parquet")
        n["layer"] = [BOTTOM if v == BOTTOM else float(v) for v in n.layer]
        names, red = self.small("common_names.json", {}), self.small("red_list.json", {})
        # As objects: a text column would turn a missing name into NaN, which is true in a test and cannot be sent as JSON.
        n["common"] = pd.Series([(v[0].upper() + v[1:]) if (v := names.get(str(a))) else None for a in n.aphia], index=n.index, dtype=object)
        n["red_list"] = pd.Series([red.get(str(a)) for a in n.aphia], index=n.index, dtype=object)
        return n

    @cached_property
    def who(self) -> tuple:
        return tuple(np.load(self.dir / f"cell_{k}.npy", mmap_mode="r") for k in ("ptr", "species", "records"))

    @cached_property
    def zone(self) -> np.ndarray:
        return np.load(self.dir / "zone.npy")

    @cached_property
    def depth(self) -> np.ndarray:
        return np.load(self.dir / "depth.npy")

    @cached_property
    def fishing(self) -> Fishing:
        return Fishing()

    @cached_property
    def atlases(self) -> dict[str, WorldAtlas]:
        out = {}
        for key in ATLASES:
            try:
                out[key] = WorldAtlas(key)
            except FileNotFoundError:
                continue
        return out

    @cached_property
    def tracks(self) -> dict[str, Tracks]:
        out = {}
        for key in ATLASES:
            try:
                out[key] = Tracks(key)
            except FileNotFoundError:
                continue
        return out

    # ------------------------------------------------------------ water

    def years_of(self, layer, cells: np.ndarray) -> np.ndarray:
        """Annual temperature (year, cell) in degrees C, NaN where there is no water."""
        t = self.temps[layer].reshape(len(YEARS), -1)[:, cells]
        return np.where(t == GAP, np.nan, t / SCALE)

    def future_of(self, layer, cells: np.ndarray, scenario: str) -> np.ndarray:
        """Temperature in 2045-2054 (model, cell): the reanalysis mean of 2005-2014 plus each model's change."""
        base = self.years_of(layer, cells)[(YEARS >= 2005) & (YEARS <= 2014)].mean(axis=0)
        d = self.deltas[SCENARIOS.index(scenario), :, LAYERS.index(layer)].reshape(self.deltas.shape[1], -1)[:, cells]
        return base + np.where(d == GAP, np.nan, d / SCALE)

    @staticmethod
    def _running(a: np.ndarray, width: int = 5) -> np.ndarray:
        half = width // 2
        return np.stack([np.nanmean(a[max(i - half, 0):i + half + 1], axis=0) if np.isfinite(a).any() else a[i] for i in range(len(a))])

    @staticmethod
    def _models(values: np.ndarray, lo, hi) -> list[dict | None]:
        out = []
        for row in share_in_band(values, lo, hi):
            row = row[np.isfinite(row)]
            out.append({"median": round(float(np.median(row)), 4), "low": round(float(row.min()), 4), "high": round(float(row.max()), 4), "n_models": int(row.size)} if row.size else None)
        return out

    # ------------------------------------------------------------ answers

    def recorded(self, area: BaseGeometry) -> pd.Series:
        """Records per species (position in `niches`) in the area or within half a degree of it."""
        ptr, sp, n = self.who
        cells = cells_of(on_globe(area.buffer(NEAR_DEG)))
        rows = np.concatenate([np.arange(ptr[c], ptr[c + 1]) for c in cells]) if cells.size else np.empty(0, dtype=int)
        return pd.Series(np.asarray(n)[rows]).groupby(np.asarray(sp)[rows]).sum() if rows.size else pd.Series(dtype="int64")

    def habitat(self, area: BaseGeometry, designated: int | None, bands: dict | None = None) -> dict:
        cells = cells_in(area)
        here = self.recorded(area)
        part = self.niches.iloc[here.index.values]
        rows, series = [], {}
        with np.errstate(invalid="ignore"):
            for layer, g in part.groupby("layer", sort=False):
                raw = self.years_of(layer, cells)
                share = share_in_band(self._running(raw), g.t_lo.values, g.t_hi.values)
                later = {sc: self._models(self.future_of(layer, cells, sc), g.t_lo.values, g.t_hi.values) for sc in SCENARIOS}
                for i, (pos, n) in enumerate(zip(g.index, g.itertuples())):
                    if not np.isfinite(share[i]).any():
                        continue
                    series[n.species] = [round(float(v), 4) for v in share[i]]
                    rows.append({"species": n.species, "common": n.common, "aphia": int(n.aphia), "group": n.group, "red_list": n.red_list, "layer": layer_name(layer),
                                 "niche_lo": round(n.t_lo, 2), "niche_hi": round(n.t_hi, 2), "records_niche": int(n.n), "records_here": int(here[pos]),
                                 "projection_2050": {sc: v[i] for sc, v in later.items()}})
            rows.sort(key=lambda r: -r["records_here"])
            ref = (max(designated - 5, 1993), max(designated - 1, 1997)) if designated else (1993, 1997)
            envelope = {}
            for layer, label in ((BOTTOM, "seabed"), (LAYERS[1], "surface")):
                v = self.years_of(layer, cells)
                if not np.isfinite(v).any():
                    continue
                fixed = (bands or {}).get(label)
                lo, hi = fixed or (round(float(np.nanquantile(v[(YEARS >= ref[0]) & (YEARS <= ref[1])], q)), 2) for q in (0.10, 0.90))
                envelope[label] = {"reference_years": list(ref), "band_degC": [lo, hi], "fixed": bool(fixed),
                                   "share": [round(float(x), 4) for x in share_in_band(v, lo, hi)[0]], "mean_degC": [round(float(x), 3) for x in np.nanmean(v, axis=1)],
                                   "projection_2050": {sc: self._models(self.future_of(layer, cells, sc), lo, hi)[0] for sc in SCENARIOS}}
        return {"years": YEARS.tolist(), "map_cells": int(cells.size), "records_here": int(here.sum()), "species_recorded": int(here.size),
                "species": rows, "series": series, "envelope": envelope}

    def drift(self, area: BaseGeometry, targets: dict[str, BaseGeometry]) -> dict:
        names, out = self.small("zones.json", ["High seas"]), {}
        flat = self.zone.ravel()
        for key, atlas in self.atlases.items():
            inside, out[key] = atlas.inside(area), {}
            for d in ("forward", "backward"):
                p = atlas.ends(inside, d)
                seasons = {}
                for s, months in SEASONS.items():
                    seasons[s] = {}
                    for j, day in enumerate(DAYS):
                        x, y = (p[np.isin(atlas.months, months), :, j, c].ravel() for c in (0, 1))
                        seasons[s][str(day)] = self._reach(x, y, area, targets, flat, names)
                out[key][d] = {"depth": atlas.depth, "K_m2s": atlas.k, "tracks": int(inside.size * len(atlas.months)), "dates": len(atlas.months), "years": list(atlas.years), "seasons": seasons, "play": d == "forward" and key in self.tracks}
        return out

    @staticmethod
    def _reach(x, y, area, targets, zone, names, cell: float = 0.5) -> dict:
        n, ok = x.size, np.isfinite(x)
        if not n:
            return {"cells": [], "reach": [], "states": {}}
        x, y = x[ok].astype("float64"), y[ok].astype("float64")
        key = np.floor((y + 90) / cell).astype(int) * 720 + np.floor((x + 180) / cell).astype(int) % 720
        uniq, count = np.unique(key, return_counts=True)
        def within(g) -> int:  # only the points in its bounding box are worth a close look
            x0, y0, x1, y1 = g.bounds
            near = (x >= x0) & (x <= x1) & (y >= y0) & (y <= y1)
            return int(contains_xy(g, x[near], y[near]).sum()) if near.any() else 0

        rows = [{"target": t, "share": within(g) / n} for t, g in [("source area", area), *targets.items()]]
        i, j = np.clip(np.floor((y - LAT[0]) * 4 + 0.5).astype(int), 0, NY - 1), np.floor((x - LON[0]) * 4 + 0.5).astype(int) % NX
        z, zn = np.unique(zone[i * NX + j], return_counts=True)
        states = {names[a]: b / n for a, b in zip(z, zn) if a > 0}
        rows.append({"target": "national waters", "share": sum(states.values())})
        rows.append({"target": "left the map", "share": 1 - x.size / n})
        return {"cells": [[float(k % 720) * cell - 180 + cell / 2, float(k // 720) * cell - 90 + cell / 2, round(c / n, 5)] for k, c in zip(uniq, count)],
                "reach": [{"target": r["target"], "share": round(float(r["share"]), 4)} for r in rows],
                "states": {k: round(float(v), 4) for k, v in sorted(states.items(), key=lambda kv: -kv[1]) if v >= 0.001}}

    def catch(self, area: BaseGeometry) -> dict:
        f, c = self.fishing, self.fishing.cells(area)
        flags: dict[str, float] = {}
        for code, hours in f.total(c, "flag").items():
            state = state_of(code) or "Unknown flag"
            flags[state] = round(flags.get(state, 0) + hours, 1)
        top = lambda d, k: dict(sorted(((a, b) for a, b in d.items() if b > 0), key=lambda kv: -kv[1])[:k])
        return {"source": "Global Fishing Watch v3, apparent fishing hours from ship transponders (CC BY-NC 4.0)", "years": f.total(c, "year"),
                "flags": top(flags, 15), "gears": top(f.total(c, "gear"), 8), "months": f.total(c, "month"), "fleet_years": f.span}

    def zones_of(self, area: BaseGeometry) -> dict:
        """Share of the area on the high seas, the States whose waters it enters, and those whose waters lie close by."""
        names, flat = self.small("zones.json", ["High seas"]), self.zone.ravel()
        z = flat[cells_in(area)]
        z = z[z >= 0]
        near = flat[cells_of(on_globe(area.buffer(NEIGHBOUR_DEG)))]
        inside = {names[a]: round(float((z == a).mean()), 4) for a in np.unique(z) if a > 0}
        return {"high_seas_share": round(float((z == 0).mean()), 4) if z.size else None, "inside": inside,
                "neighbours": [names[a] for a in np.unique(near) if a > 0 and names[a] not in inside]}

    @cached_property
    def ebsa(self) -> list[tuple[str, BaseGeometry, dict]]:
        path = self.dir / "ebsa.geojson"
        if not path.exists():
            return []
        rows = []
        for f in json.loads(path.read_text(encoding="utf-8"))["features"]:
            g = on_globe(shapely.make_valid(shape(f["geometry"])))
            if not g.is_empty:
                shapely.prepare(g)
                rows.append((f["properties"]["name"], g, f["properties"].get("criteria") or {}))
        return rows

    def recognised(self, area: BaseGeometry) -> list[dict]:
        """Areas described under the Convention on Biological Diversity that cover at least 1% of this one."""
        out = []
        for name, g, criteria in self.ebsa:
            if g.intersects(area):
                share = g.intersection(area).area / area.area
                if share >= 0.01:
                    out.append({"name": name, "share": round(float(min(share, 1.0)), 4), "high": [k for k, v in criteria.items() if v == "high"]})
        return sorted(out, key=lambda r: -r["share"])

    def depth_range(self, area: BaseGeometry) -> list[int] | None:
        c = cells_in(area)
        lo, hi = self.depth[0].ravel()[c], self.depth[1].ravel()[c]
        wet = hi > 0
        return [int(round(lo[wet].min(), -1)), int(round(hi[wet].max(), -1))] if wet.any() else None

    def answer(self, area: BaseGeometry, name: str, designated: int | None = None, bands: dict | None = None,
               targets: dict[str, BaseGeometry] | None = None, **about) -> dict:
        area = on_globe(area)
        drift = self.drift(area, {k: v for k, v in (targets or {}).items() if not v.equals(area)})
        fishing, zones = self.catch(area), self.zones_of(area)
        return {"area": {"name": name, "designated": designated, "area_km2": round(area_km2(area)), "bounds": [round(v, 3) for v in area.bounds],
                         "depth_m": self.depth_range(area), "basin": basin_of(*shapely.get_coordinates(area.representative_point())[0]),
                         "ebsa": self.recognised(area), **zones, **about},
                "fishing": fishing, "connectivity": drift, "habitat": self.habitat(area, designated, bands),
                "consult": self.consult(fishing, zones, drift), "credit": EDITO_CREDIT}

    # ------------------------------------------------------------ decision tools

    def consult(self, fishing: dict, zones: dict, drift: dict, least: float = 0.01) -> list[dict]:
        """States a proposing Party would want to talk to, each with its reasons, strongest first."""
        why: dict[str, dict] = {}
        for zone in zones["neighbours"]:
            for s in states_in(zone):
                why.setdefault(s, {})["neighbour"] = True
        for zone, v in zones["inside"].items():
            for s in states_in(zone):
                w = why.setdefault(s, {})
                w["inside"] = round(w.get("inside", 0) + v, 4)
        for layer, d in drift.items():
            for direction, key in (("forward", "receives"), ("backward", "sends")):
                per = {}
                for season in d[direction]["seasons"].values():
                    for zone, v in season["90"]["states"].items():
                        for s in states_in(zone):
                            per[s] = per.get(s, 0) + v / 4
                for s, v in per.items():
                    if v >= least:
                        w = why.setdefault(s, {})
                        w[key] = max(w.get(key, 0), round(v, 4))
        total = sum(fishing["flags"].values())
        for s, hours in fishing["flags"].items():
            if s != "Unknown flag" and hours >= max(0.01 * total, 1):
                why.setdefault(s, {})["fishing_hours"] = round(hours)
        weight = lambda w: 3 * w.get("inside", 0) + 0.5 * w.get("neighbour", False) + w.get("receives", 0) + w.get("sends", 0) + w.get("fishing_hours", 0) / max(total, 1)
        return [{"state": s, **w} for s, w in sorted(why.items(), key=lambda kv: -weight(kv[1]))]

    def suggest(self, area: BaseGeometry, species: list[str] | None = None, grow: float = 0.25, same_size: bool = False,
                scenario: str = "ssp245", designated: int | None = None, fishing_weight: float = 0.3, protected=()) -> dict:
        """A boundary that keeps more of what the area is for in 2050, for the least fishing given up.

        Each cell of sea is worth the share of climate models that keep it at the right temperature (the area's own sea-floor
        temperature, or that of the chosen species), minus a penalty for the fishing it holds. The area grows from its edge by
        whole blocks of sea, the best first, drawn towards good habitat further out, so it stays in one piece; it never enters
        national waters, nor the areas of `protected`: adding sea that is protected already would protect nothing new.
        A block that fits against the area comes before one that sticks out, and strips too thin to manage are given back. With `same_size`, the
        worst cells are then given back from the edge until the original size is reached. The original corners stay where the boundary
        does not move, and every figure is measured on the outline returned.
        """
        area = on_globe(area)
        start = cells_in(area)
        flat = self.zone.ravel()
        start = start[flat[start] >= 0]
        if start.size < 4:
            raise ValueError("The area is too small for this tool: it needs at least four cells of a quarter degree.")
        # Work in a window around the area, wide enough for the growth asked for.
        reach = int(np.ceil(np.sqrt(start.size) * (1 + grow))) + 8
        si, sj = start // NX, start % NX
        mid = int(sj[0])
        dj = (sj - mid + NX // 2) % NX - NX // 2
        i0, i1 = max(si.min() - reach, 0), min(si.max() + reach, NY - 1)
        j0, j1 = dj.min() - reach, dj.max() + reach
        j1 = min(j1, j0 + NX - 1)
        ii, jj = np.meshgrid(np.arange(i0, i1 + 1), np.arange(j0, j1 + 1), indexing="ij")
        dims = ii.shape
        cells = (ii * NX + (jj + mid) % NX).ravel()
        value, goal = self._worth(cells, area, species, scenario, designated)
        value = value.reshape(dims)
        zone = flat[cells].reshape(dims)
        first = np.isin(cells, start).reshape(dims)
        taken = np.zeros(dims, dtype=bool)
        for g in protected:
            taken |= np.isin(cells, cells_of(on_globe(g))).reshape(dims)
        taken &= ~first
        open_sea = (zone == 0) & ~taken & np.isfinite(value) & (LAT[ii] > SOUTH + 0.13) & (LAT[ii] < NORTH - 0.13)
        if not (ndimage.binary_dilation(first, EDGE) & open_sea & ~first).any():
            raise ValueError("There is no free sea around this area: it is protected already, or lies in national waters.")
        km2 = CELL_KM2[ii]
        effort = self.fishing.quarter[cells].reshape(dims)
        scale = np.quantile(effort[effort > 0], 0.9) if (effort > 0).any() else 1.0
        score = np.nan_to_num(value, nan=0.0) - fishing_weight * np.minimum(effort / scale, 1.0)
        # The pull of habitat further out fades by 7% per cell, about by half every ten cells.
        pull = np.where(open_sea, np.maximum(score, 0), 0)
        for _ in range(reach):
            q = np.pad(pull, 1)
            pull = np.where(open_sea, np.maximum(pull, 0.93 * np.maximum.reduce([q[2:, 1:-1], q[:-2, 1:-1], q[1:-1, 2:], q[1:-1, :-2]])), 0)
        size0 = float(km2[first].sum())
        inside = _grow(first, open_sea, score, pull, km2, size0 + grow * min(size0, area_km2(area)))
        inside = _tidy(_drop_useless(inside, first, np.nan_to_num(value) < 0.05), first)
        if same_size:
            inside = _shrink(inside, score, km2, size0)
            for w in range(_thin(first), 1, -1):  # horns left between two blocks go too, narrow parts of the original stay
                wide = lambda m: ndimage.binary_opening(m, np.ones((w, w), bool))
                less = _attached(wide(inside) | (inside & first & ~wide(first)), first & inside)
                if km2[less].sum() >= 0.98 * km2[inside].sum():
                    inside = less
                    break
        inside = _fill(inside, open_sea)
        lon, lat = LON[0] + 0.25 * (jj + mid), LAT[ii]
        shape_ = shapely.set_precision(_outline(area, inside, first, ((zone > 0) | taken) & ~first, lon, lat, protected), 1e-4)
        new = on_globe(shape_)
        after = np.isin(cells, cells_in(new)).reshape(dims)

        def about(m, g) -> dict:
            size, every = area_km2(g), cells_in(g)
            share = CELL_KM2[every // NX]
            sea = size * float(share[flat[every] >= 0].sum() / share.sum())  # an area may take in a piece of coast or an island
            kept = float(np.nansum(value[m] * km2[m]) / km2[m].sum())
            return {"area_km2": round(size), "sea_km2": round(sea), "kept_2050": round(kept, 4), "kept_km2": round(kept * sea), "fishing_hours": round(float(effort[m].sum()))}

        kept = np.where(np.isfinite(value), np.rint(100 * np.nan_to_num(value)), 255).astype("uint8")
        return {"geometry": mapping(shape_), "goal": goal, "scenario": scenario, "before": about(first, area), "after": about(after, new),
                "cells_added": int((after & ~first).sum()), "cells_dropped": int((first & ~after).sum()),
                "map": {"lon": [float(lon[0, 0]), float(lon[0, -1])], "lat": [float(lat[0, 0]), float(lat[-1, 0])], "shape": list(dims), "kept": packed(kept)}}

    def _worth(self, cells, area, species, scenario, designated) -> tuple[np.ndarray, str]:
        """Share of climate models (and of the chosen species) for which each cell has the right temperature in 2050."""
        if species:
            n = self.niches[self.niches.species.isin(species)]
            if n.empty:
                raise ValueError("None of these species has a temperature range.")
            parts = []
            for layer, g in n.groupby("layer", sort=False):
                later = self.future_of(layer, cells, scenario)
                for r in g.itertuples():
                    parts.append(np.where(np.isfinite(later).any(axis=0), ((later >= r.t_lo) & (later <= r.t_hi)).mean(axis=0), np.nan))
            names = [r.common or r.species for r in n.itertuples()]
            return np.nanmean(np.stack(parts), axis=0), f"the temperature of {names[0] if len(names) == 1 else f'{len(names)} species'}"
        own = cells_in(area)
        v = self.years_of(BOTTOM, own)
        ref = (max(designated - 5, 1993), max(designated - 1, 1997)) if designated else (1993, 1997)
        lo, hi = np.nanquantile(v[(YEARS >= ref[0]) & (YEARS <= ref[1])], (0.10, 0.90))
        later = self.future_of(BOTTOM, cells, scenario)
        return np.where(np.isfinite(later).any(axis=0), ((later >= lo) & (later <= hi)).mean(axis=0), np.nan), "the sea-floor temperature the area was drawn around"
