# Offing: test a high-seas protected area against the moving ocean

**[Open Offing](https://marc-dvci.github.io/offing-atlantic/)**: nothing to install, no account.

A protected area is a line on a map. The water, the larvae and the species inside it move. Draw an area in the North-East Atlantic, or move the
boundary of an existing one, and see what it holds, who fishes there, where its young drift, and what remains of it in 2050.

![Offing suggests a boundary that keeps more of the area's sea-floor temperature to 2050](docs/card.jpg)

It is made for the people who draft protected areas under the High Seas Treaty (BBNJ Agreement), in force since January 2026. The evidence sheet
follows the ten elements of its Article 19(4) and opens in Word.

## Try it

1. Open **North Atlantic Current and Evlanov Sea basin**, the largest area OSPAR protects on the high seas. 78% of it still has the sea-floor
   temperature it was drawn around; the middle of six climate models puts that at 27% by 2045-2054.
2. In **Drift**, choose *About 1,000 m down* and *Watch it drift*.
3. Choose **Suggest a better one**, then *Test this boundary*: every answer shows its value before and after.
4. Open the **Evidence sheet**.

## What it answers

| Question | Data |
|---|---|
| What does it hold? | Animal species recorded since 1993 and their threat category: OBIS, obistherm, IUCN Red List through OBIS |
| Who fishes there? | Hours by flag, gear and month, 2017 to 2024: Global Fishing Watch |
| Where do its young drift? | Tracks of 30, 60 and 90 days by season, at 15 m and near 1,000 m, on the daily currents of Copernicus Marine GLORYS12 |
| Does it still hold its species in 2050? | Temperature every year since 1993 (GLORYS12) and in 2045-2054 (six CMIP6 models) |
| Who should be consulted? | States whose boats fish there, whose waters are close, or whose waters its drifting life reaches: Marine Regions |
| Is there a better boundary? | The sea most climate models keep suitable, with the least fishing, outside national waters and areas OSPAR already protects |

The drift and the temperature ranges were tested blind against drifting buoys, deep floats and later species records. The page
[Methods, tests and limits](https://marc-dvci.github.io/offing-atlantic/about.html) gives every result, passed or failed.

## How it works

There is no server. The engine is Python, compiled for the browser with [Pyodide](https://pyodide.org), and runs in a worker of the page. An area
you draw never leaves your computer.

- `docs/engine/offing/world_engine.py` is the engine of the worldwide version of Offing, unchanged. `region.py` feeds it the files of this region.
- `docs/data` holds the North-East Atlantic, 48° to 6° W and 32° to 60° N, cut out of the worldwide files by `build/make_data.py`. Drift tracks come
  in squares of 4 degrees, and the page fetches those under the area.
- `docs/static` is the page: plain JavaScript and [MapLibre](https://maplibre.org), no build step.

The worldwide version answers for any area from 78° S to 85° N. It is made for the European Digital Twin Ocean (EDITO).

## Run it on your computer

```
git clone https://github.com/Marc-Dvci/offing-atlantic
cd offing-atlantic
python serve.py
```

Then open http://127.0.0.1:8090/.

```
pip install numpy scipy pandas shapely pyproj pytest
pytest tests/test_region.py
```

The tests compute the eight OSPAR areas again and compare every figure with the worldwide version. `tests/walk.py` drives the page in a browser like
a visitor (it needs Playwright).

## Licences

The code is under the MIT licence. The data keep the terms of their sources:

- Copernicus Marine Service, GLORYS12 reanalysis (GLOBAL_MULTIYEAR_PHY_001_030, doi 10.48670/moi-00021)
- OBIS and obistherm, CC BY-NC 4.0; IUCN Red List categories through OBIS
- Global Fishing Watch, fishing effort version 3, CC BY-NC 4.0
- EMODnet Human Activities, protected areas, CC BY 4.0
- Marine Regions, Flanders Marine Institute, CC BY 4.0
- CMIP6 through Pangeo, CC BY 4.0
- Areas described under the Convention on Biological Diversity
- Common names from Wikipedia (CC BY-SA 4.0), Wikidata and WoRMS
- Basemap: GEBCO

The species and fishing data are for non-commercial use. Pyodide (MPL 2.0) and the Python packages in `docs/runtime` keep their own licences.

Generated using the EDITO service of the European Union.
