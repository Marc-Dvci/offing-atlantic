"""Cut the North-East Atlantic out of the worldwide files of Offing and write what this site reads into docs/data.

    OFFING_DATA=<worldwide data> python build/make_data.py <folder of the worldwide application>

Everything is copied, nothing is computed again: an area answered here has the figures of the worldwide application.
"""

import gzip
import io
import json
import shutil
import sys
import zipfile
from pathlib import Path

import numpy as np
import pandas as pd
import shapely
from shapely.geometry import box, shape

REPO = Path(sys.argv[1]).resolve()
sys.path.insert(0, str(REPO / "src"))
from offing.products import load_presets  # noqa: E402
from offing.world_engine import ATLASES, LAYERS, SEASONS, WorldEngine, cells_of, on_globe  # noqa: E402
from offing.world_prepare import GAP, LAT, LON, NX, NY, home, layer_tag, service  # noqa: E402

OUT = Path(__file__).resolve().parents[1] / "docs" / "data"
REGION = [-48.0, -6.0, 32.0, 60.0]  # west, east, south, north: where an area can be drawn
WINDOW = [-62.0, 6.0, 22.0, 70.0]   # wider: temperature and fishing around an area, for the maps and the boundary tool
TILE = 4.0                          # degrees: drift tracks come in squares, so a visitor fetches only those under the area


def packed_json(path: Path, value) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False), encoding="utf-8")


def npz(**arrays) -> bytes:
    out = io.BytesIO()
    np.savez_compressed(out, **arrays)
    return out.getvalue()


def planes(a: np.ndarray) -> np.ndarray:
    """The bytes of an int16 array, low ones then high ones: close values then look alike and compress well."""
    return np.ascontiguousarray(a.astype("<i2")).view("u1").reshape(-1, 2).T.copy()


def main():
    if OUT.exists():
        shutil.rmtree(OUT)
    OUT.mkdir(parents=True)
    engine, presets = WorldEngine(), load_presets()
    w, e, s, n = WINDOW
    ii, jj = np.flatnonzero((LAT > s) & (LAT < n)), np.flatnonzero((LON > w) & (LON < e))
    i0, i1, j0, j1 = int(ii[0]), int(ii[-1]) + 1, int(jj[0]), int(jj[-1]) + 1
    base: dict[str, bytes] = {}

    # Who was recorded where: only the cells an area of the region can reach, and only the species seen there.
    rw, re, rs, rn = REGION
    keep = cells_of(box(rw - 1, rs - 1, re + 1, rn + 1))
    ptr, sp, cnt = (np.asarray(a) for a in engine.who)
    length = np.zeros(NY * NX, dtype="int64")
    length[keep] = (ptr[1:] - ptr[:-1])[keep]
    rows = np.concatenate([np.arange(ptr[c], ptr[c + 1]) for c in keep])
    kinds = np.unique(sp[rows])
    part = engine.niches.iloc[kinds]
    base["cells.npz"] = npz(ptr=np.concatenate([[0], np.cumsum(length)]).astype("int32"), species=np.searchsorted(kinds, sp[rows]).astype("int16"), records=cnt[rows].astype("int32"))
    base["niches.json"] = json.dumps({k: [None if pd.isna(v) else v for v in part[k].tolist()] for k in ("aphia", "species", "group", "layer", "t_lo", "t_hi", "n", "common", "red_list")}, ensure_ascii=False).encode()

    # National zones for the whole ocean (drift ends anywhere), depth and fishing for the window.
    depth = np.zeros((2, NY, NX), dtype="float32")
    depth[:, i0:i1, j0:j1] = engine.depth[:, i0:i1, j0:j1]
    base["grid.npz"] = npz(zone=engine.zone, depth=depth)
    for k, t in engine.fishing.tables.items():
        lat, lon = t["cell"] // 3600 / 10 - 90 + 0.05, t["cell"] % 3600 / 10 - 180 + 0.05
        west, east, south, north = WINDOW if k == "flag" else (rw - 0.2, re + 0.2, rs - 0.2, rn + 0.2)  # the boundary tool also looks at fishing around an area
        ok = (lat > south) & (lat < north) & (lon > west) & (lon < east)
        base[f"fishing_{k}.npz"] = npz(cell=t["cell"][ok], code=t["code"][ok], hours=t["hours"][ok])
    for name in ("fishing.json", "flag_states.json", "zones.json"):
        base[name] = (service() / name).read_bytes()
    near = box(rw - 1, rs - 1, re + 1, rn + 1)
    fc = json.loads((service() / "ebsa.geojson").read_text(encoding="utf-8"))
    fc["features"] = [f for f in fc["features"] if on_globe(shapely.make_valid(shape(f["geometry"]))).intersects(near)]
    base["ebsa.geojson"] = json.dumps(fc, ensure_ascii=False).encode()

    # Water: yearly temperature since 1993 and the changes of the six climate models.
    for layer in LAYERS:
        t = np.asarray(engine.temps[layer][:, i0:i1, j0:j1])
        step = t.copy()
        step[1:] = np.where((t[1:] == GAP) | (t[:-1] == GAP), t[1:], t[1:] - t[:-1])
        base[f"temperature_{layer_tag(layer)}.npz"] = npz(step=planes(step))
    base["deltas.npz"] = npz(deltas=planes(np.asarray(engine.deltas[:, :, :, i0:i1, j0:j1])))
    with zipfile.ZipFile(OUT / "base.zip", "w", zipfile.ZIP_STORED) as z:
        for name, data in base.items():
            z.writestr(zipfile.ZipInfo(name), gzip.compress(data, 9, mtime=0) if not name.endswith(".npz") else data)

    # Drift: the tracks released in the region, one file per square of the map, as steps from their start.
    about = {"region": REGION, "window": [i0, i1, j0, j1], "tile": TILE, "layers": {}}
    tiles: dict[str, dict] = {}
    for key, atlas in engine.atlases.items():
        x, y = atlas.starts[:, 0], atlas.starts[:, 1]
        mine = np.flatnonzero((x >= rw) & (x <= re) & (y >= rs) & (y <= rn))
        square = (np.floor((y[mine] - rs) / TILE) * 100 + np.floor((x[mine] - rw) / TILE)).astype("int32")
        source = json.loads((home() / f"atlas_z{ATLASES[key][0]}" / "complete.json").read_text())
        film = json.loads((home() / f"tracks_z{ATLASES[key][0]}" / "complete.json").read_text())
        tracks = engine.tracks[key]
        fx, fy = tracks.starts[:, 0], tracks.starts[:, 1]
        play = np.flatnonzero((fx >= rw) & (fx <= re) & (fy >= rs) & (fy <= rn))
        about["layers"][key] = {"atlas": source, "film": film}
        (OUT / f"starts_{key}.npz").write_bytes(npz(starts=atlas.starts[mine], square=square, play=tracks.starts[play]))
        first = np.rint(atlas.starts[mine] / atlas.scale).astype("int32")
        for d in ("forward", "backward"):
            a = np.stack([np.asarray(f[mine]) for f in atlas.files[d]], axis=1).astype("int32")  # start, release, day, lon/lat
            gone = a == atlas.lost
            step = a - first[:, None, None]
            assert np.abs(step[~gone]).max() < 32768, "a track crosses half the globe"
            step[gone] = GAP
            for q in np.unique(square):
                tiles.setdefault(str(q), {})[f"{key}_{d}"] = planes(step[square == q].transpose(3, 2, 0, 1))
        for season, f in tracks.files.items():
            a = np.asarray(f[play]).astype("int32")
            gone = a == tracks.lost
            a -= np.rint(tracks.starts[play] / tracks.scale).astype("int32")[:, None]
            a[gone] = GAP
            (OUT / f"film_{key}_{season}.npz").write_bytes(npz(steps=planes(a.transpose(2, 1, 0))))
    (OUT / "drift").mkdir()
    for q, parts in tiles.items():
        (OUT / "drift" / f"{q}.npz").write_bytes(npz(**parts))
    packed_json(OUT / "region.json", about)

    # The eight protected areas are answered beforehand, so the page opens at once. The sixteen known areas stay as names drift can reach.
    names = {p["name"]: p["geometry"] for p in presets.values()}
    mine = {k: p for k, p in presets.items() if p["kind"] == "Protected by OSPAR"}
    facts = engine.small("preset_facts.json", {})
    packed_json(OUT / "areas.json", {"type": "FeatureCollection", "features": [{"type": "Feature", "geometry": p["geometry"].__geo_interface__,
                "properties": {k: v for k, v in p.items() if k != "geometry"} | facts.get(key, {})} for key, p in mine.items()]})
    for key, p in mine.items():
        packed_json(OUT / "areas" / f"{key}.json", engine.answer(p["geometry"], p["name"], p.get("designated"), targets=names, kind=p["kind"], source=p["source"]))
    packed_json(OUT / "validation.json", engine.small("validation.json", {}))
    line = shape(json.loads((service() / "high_seas_limit.geojson").read_text())["geometry"])
    packed_json(OUT / "high_seas.json", {"type": "Feature", "properties": {"source": "Marine Regions, High Seas, CC BY 4.0"}, "geometry": line.__geo_interface__})
    shutil.copy(REPO / "src" / "offing" / "data" / "areas.geojson", OUT.parent / "engine" / "offing" / "data" / "areas.geojson")

    sizes = {p.relative_to(OUT).as_posix(): p.stat().st_size for p in OUT.rglob("*") if p.is_file()}
    drift = [v for k, v in sizes.items() if k.startswith("drift/")]
    print(f"{len(kinds):,} species; base {sizes['base.zip'] / 1e6:.1f} MB; drift {len(drift)} squares, {sum(drift) / 1e6:.1f} MB, {np.mean(drift) / 1e6:.2f} MB each; all {sum(sizes.values()) / 1e6:.1f} MB")
    print({k: round(len(v) / 1e6, 2) for k, v in base.items()})


if __name__ == "__main__":
    main()
