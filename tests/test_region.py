"""The engine of the site, run outside the browser on the files the site publishes: pytest"""
import json
import sys
from pathlib import Path

import numpy as np
import pytest
from shapely.geometry import box, mapping, shape

DOCS = Path(__file__).resolve().parents[1] / "docs"
sys.path.insert(0, str(DOCS / "engine"))


@pytest.fixture(scope="module")
def site(tmp_path_factory):
    with pytest.MonkeyPatch.context() as mp:
        mp.setenv("OFFING_DATA", str(tmp_path_factory.mktemp("data")))
        from offing.region import Site

        yield Site(DOCS / "data")


def ask(site, kind, **body):
    return json.loads(site.call("answer", kind, json.dumps(body)))


def leaves(x, path=""):
    if isinstance(x, dict):
        for k, v in x.items():
            yield from leaves(v, f"{path}/{k}")
    elif isinstance(x, list):
        for i, v in enumerate(x):
            yield from leaves(v, f"{path}/{i}")
    else:
        yield path, x


@pytest.mark.parametrize("area", [p.stem for p in sorted((DOCS / "data" / "areas").glob("*.json"))])
def test_a_protected_area_has_the_figures_of_the_worldwide_application(site, area):
    worldwide = json.loads((DOCS / "data" / "areas" / f"{area}.json").read_text(encoding="utf-8"))
    p = site.presets[area]
    here = ask(site, "area", geometry=mapping(p["geometry"]), name=p["name"], designated=p.get("designated"), preset=area)["ok"]
    a, b = dict(leaves(worldwide)), dict(leaves(here))
    assert a.keys() == b.keys() and len(a) > 5000
    for k, v in a.items():
        assert b[k] == (pytest.approx(v, abs=0.0011) if isinstance(v, float) else v), k


def test_an_area_names_the_squares_of_drift_it_needs_once(site):
    body = json.dumps({"geometry": mapping(box(-14, 50, -11, 52)), "name": "Your area"})
    first = json.loads(site.call("needs", "area", body))["ok"]
    assert first and all((DOCS / "data" / f).exists() for f in first)
    assert "ok" in json.loads(site.call("answer", "area", body))
    assert json.loads(site.call("needs", "area", body))["ok"] == []


def test_a_suggestion_stays_in_the_region_and_out_of_protected_sea(site):
    for key, p in site.presets.items():
        if p["kind"] != "Protected by OSPAR":
            continue
        r = ask(site, "suggest", geometry=mapping(p["geometry"]), designated=p.get("designated"), preset=key, grow=0.5)
        if "detail" in r:
            assert "too small" in r["detail"] or "no free sea" in r["detail"]
            continue
        new, (w, e, s, n) = shape(r["ok"]["geometry"]), site.engine.about["region"]
        assert new.is_valid and box(w, s, e, n).covers(new)
        for other, q in site.presets.items():
            if other != key and q["kind"] == "Protected by OSPAR":
                assert new.difference(p["geometry"].buffer(0.01)).intersection(q["geometry"]).area < 1e-3


def test_what_cannot_be_answered_is_explained(site):
    crossing = {"type": "Polygon", "coordinates": [[[-30, 40], [-28, 42], [-28, 40], [-30, 42], [-30, 40]]]}
    for geometry, word in ((mapping(box(-70, 30, -60, 40)), "covers the North-East Atlantic"), (crossing, "crosses itself"), ({"type": "Point", "coordinates": [0, 0]}, "polygon"),
                           (mapping(box(-47, 33, -10, 59)), "larger than")):
        assert word in ask(site, "area", geometry=geometry, name="x")["detail"]


def test_the_film_starts_in_the_area(site):
    r = ask(site, "tracks", geometry=mapping(box(-35, 50, -30, 53)), layer="deep", season="spring")["ok"]
    import base64

    a = np.frombuffer(base64.b64decode(r["tracks"]), "<i2").reshape(r["shape"]) * r["scale"]
    assert r["shape"][1] == 19 and ((a[:, 0, 0] >= -35.01) & (a[:, 0, 0] <= -29.99) & (a[:, 0, 1] >= 49.99) & (a[:, 0, 1] <= 53.01)).all()
