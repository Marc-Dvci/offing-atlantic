// Offing map app. Its questions go to local.js, which answers without a server; no build step.
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const pct = (x) => { const v = x * 100; return (v === 0 ? "0" : v < 1 ? "<1" : v >= 10 ? Math.round(v) : v.toFixed(1)) + "%"; };
const num = (x) => Math.round(x).toLocaleString("en");
const cap = (s) => s[0].toUpperCase() + s.slice(1);
const mean = (a) => a.reduce((x, y) => x + y, 0) / (a.length || 1);
const recent = (a) => mean(a.slice(-5));

const state = {
  tab: "summary", original: null, originalFeature: null, now: null, feature: null, valid: {},
  drift: { layer: "surface", dir: "forward", season: "winter", day: "30" },
  species: null, maps: null, want: null, more: false, year: 0, scen: "ssp245", timer: null,
  tool: { goal: "water", size: "0.25" }, idea: null, saved: [],
};
try { state.saved = JSON.parse(localStorage.getItem("offing.saved") || "[]"); } catch { /* a damaged store starts empty */ }

const map = new maplibregl.Map({
  container: "map", preserveDrawingBuffer: true, attributionControl: { compact: true },
  style: {
    version: 8,
    sources: { gebco: { type: "raster", tileSize: 256, attribution: "GEBCO Compilation Group; Marine Regions",
      tiles: ["https://wms.gebco.net/mapserv?request=GetMap&service=WMS&version=1.3.0&crs=EPSG:3857&bbox={bbox-epsg-3857}&width=256&height=256&format=image/png&layers=GEBCO_LATEST&styles="] } },
    layers: [
      { id: "bg", type: "background", paint: { "background-color": "#061420" } },
      { id: "gebco", type: "raster", source: "gebco", paint: { "raster-saturation": -0.75, "raster-brightness-max": 0.5, "raster-contrast": 0.1 } },
    ],
  },
  center: [-27, 46.5], zoom: 3.5,
});
const PANEL = 430; // px the panel hides on a wide screen
const side = () => (window.innerWidth > 900 ? PANEL : 0);
// The part of the map the panel hides: its left on a wide screen, its lower half on a narrow one. The map keeps it as its own padding.
const hidden = () => ({ left: side(), top: 0, right: 0, bottom: side() ? 0 : 0.55 * window.innerHeight });
// Space kept free around an area, on top of that.
const room = () => (side() ? { left: 80, right: 90, top: 80, bottom: 130 } : { left: 24, right: 24, top: 76, bottom: 46 });
map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
let draw, field, drifters;

/* ---------- areas: presets, drawing, files ---------- */

const ask = Local.ask;
const send = (url, body) => ask(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

function hint(text, bad = false) { $("hint").hidden = !text; $("hint").textContent = text || ""; $("hint").classList.toggle("bad", bad); }

const polygons = (g) => (g.type === "Polygon" ? [g.coordinates] : g.coordinates);

// An area split at 180 degrees is shown in one piece: its western part moves to the east.
function whole(geometry) {
  const polys = polygons(geometry), x = polys.flat(2).map((p) => p[0]);
  if (polys.length < 2 || Math.max(...x) - Math.min(...x) < 300) return geometry;
  return { type: "MultiPolygon", coordinates: polys.map((p) => (p[0][0][0] < 0 ? p.map((r) => r.map(([a, b]) => [a + 360, b])) : p)) };
}

function ringOf(geometry) { // the largest outer ring
  const size = (r) => Math.abs(r.reduce((a, p, i) => { const q = r[(i + 1) % r.length]; return a + p[0] * q[1] - q[0] * p[1]; }, 0));
  return polygons(geometry).map((p) => p[0]).sort((a, b) => size(b) - size(a))[0];
}

function boxOf(points) {
  const x = points.map((p) => p[0]), y = points.map((p) => p[1]);
  return [[Math.min(...x), Math.min(...y)], [Math.max(...x), Math.max(...y)]];
}
const middle = (geometry) => { const [a, b] = boxOf(polygons(geometry).flat(2)); return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]; };

// The box that holds 95% of a drift cloud, so the map shows where it goes.
function cloudBox(cells) {
  const order = cells.slice().sort((a, b) => b[2] - a[2]), total = order.reduce((s, c) => s + c[2], 0), keep = [];
  for (let sum = 0, i = 0; i < order.length && sum < 0.95 * total; i++) { keep.push(order[i]); sum += order[i][2]; }
  return boxOf(keep);
}

function fit(geometry, zoom = 6, extra = []) {
  map.fitBounds(boxOf(polygons(geometry).flat(2).concat(extra)), { padding: room(), maxZoom: zoom, duration: 900 });
}

function home() { map.easeTo({ center: [-27, 46.5], zoom: side() ? 3.5 : 2.1, padding: hidden() }); }

async function showArea(feature, request, keepOriginal = false, tab = "summary") {
  hint("Reading the ocean for this area…");
  try {
    const answer = await request();
    feature = { ...feature, geometry: whole(feature.geometry) };
    if (!keepOriginal) { state.original = answer; state.originalFeature = feature; }
    state.now = answer; state.feature = feature;
    if (!keepOriginal) state.tab = tab;
    state.species = null; state.maps = null; state.more = false;
    dropIdea();
    map.getSource("sel").setData(feature);
    map.getSource("orig").setData(keepOriginal ? state.originalFeature : Draw.fc([]));
    fit(feature.geometry);
    view("answer");
    hint("");
    render();
    return true;
  } catch (e) { hint(e.message, true); return false; }
}

const others = () => Object.fromEntries(state.saved.slice(-12).map((s) => [s.name, s.feature.geometry]));
const post = (geometry, name, designated, bands, preset) => () => send("/api/area", { geometry, name, designated, bands, preset, others: others() });

function view(name) { // pick, answer or compare
  for (const id of ["pick", "answer", "compare"]) $(id).hidden = id !== name;
  $("lede").hidden = $("cover").hidden = name !== "pick";
  overview(name === "pick");
  $("panel").scrollTop = 0;
}

function beginDraw() {
  closeAnswer(); overview(false);
  hint("Click to place corners. Double-click to close the area.");
  $("editbar").hidden = false; $("done").disabled = true;
  draw.start((mode, n) => { $("done").disabled = n < 3; if (mode === "edit") hint("Drag a corner to adjust. Small dots add a corner."); });
}

function beginMove() {
  stopPlay(); stopWatch(true); hideField(); dropIdea(); $("timeline").hidden = $("playbar").hidden = true; $("legend").hidden = true;
  draw.edit(ringOf(state.feature.geometry), () => {});
  $("done").disabled = false; $("editbar").hidden = false; $("panel").classList.add("waiting");
  hint("Drag the corners. Small dots add a corner. Then test the new boundary.");
}

// A moved boundary is measured against the water the original one was drawn around.
const originalBands = () => Object.fromEntries(Object.entries(state.original.habitat.envelope).map(([k, v]) => [k, v.band_degC]));
const tryBoundary = (geometry) => {
  const { name, designated } = state.original.area;
  return showArea({ type: "Feature", properties: { name }, geometry }, post(geometry, name, designated, originalBands()), true);
};

async function testBoundary() {
  const geometry = draw.polygon();
  if (!geometry) return;
  const moving = $("panel").classList.contains("waiting");
  $("done").disabled = true;
  const ok = moving ? await tryBoundary(geometry) : await showArea({ type: "Feature", properties: {}, geometry }, post(geometry, "Your area", null, null));
  $("done").disabled = false;
  if (ok) endEdit();
}

function endEdit() { draw.stop(); $("editbar").hidden = true; $("panel").classList.remove("waiting"); }

function closeAnswer() {
  stopPlay(); stopWatch(true); hideField(); dropIdea();
  state.now = state.original = state.feature = state.originalFeature = null;
  map.getSource("sel").setData(Draw.fc([])); map.getSource("orig").setData(Draw.fc([]));
  $("timeline").hidden = $("playbar").hidden = true; $("legend").hidden = true;
  view("pick"); savedLink(); address();
}

/* ---------- the first screen, and links ---------- */

// The ready-made areas, coloured by the share that keeps its own temperature to 2050, can be opened from the map.
function overview(on) {
  if (!map.getLayer("areas-fill")) return;
  map.setPaintProperty("areas-fill", "fill-opacity", on ? 0.42 : 0);
  if (!on) return;
  hideField();
  $("legend").hidden = false;
  $("legend").innerHTML = "<b>Keeps its temperature to 2050</b><span>less of it</span><i class=\"grad keep\"></i><span>more</span>";
}

function openPreset(f, tab) {
  const { id, name, designated } = f.properties;
  return showArea(f, state.saved.length ? post(f.geometry, name, designated, null, id) : () => ask(`/api/area/${id}`), false, tab);
}

function areaUnder(e) { // the smallest ready-made area under the pointer
  if ($("pick").hidden || draw.mode) return null;
  const ids = map.queryRenderedFeatures(e.point, { layers: ["areas-fill"] }).map((f) => f.properties.id), span = (f) => { const [a, b] = boxOf(polygons(f.geometry).flat(2)); return (b[0] - a[0]) * (b[1] - a[1]); };
  return state.presets.filter((f) => ids.includes(f.properties.id)).sort((a, b) => span(a) - span(b))[0] || null;
}

const pack = (o) => btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(o)))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unpack = (s) => JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0))));

// What the address holds: the original area, the changed boundary if there is one, and the tab. It stays in the browser: no server sees it.
function linkText() {
  if (!state.now) return "";
  const f = state.originalFeature, a = state.original.area, id = f.properties && f.properties.id;
  const text = pack({ o: id || { g: f.geometry, n: a.name, d: a.designated || undefined }, g: changed() ? state.feature.geometry : undefined, t: state.tab });
  return text.length < 7000 ? `#${text}` : null;
}
function address() { history.replaceState(null, "", location.pathname + location.search + (linkText() || "")); }

async function copyLink() {
  if (linkText() === null) { hint("This boundary has too many corners for a link. Send the GeoJSON file of its evidence sheet instead."); return; }
  address();
  try { await navigator.clipboard.writeText(location.href); $("share").textContent = "Link copied"; } catch { hint("Copy the address of this page: it opens the same area."); }
  setTimeout(() => ($("share").textContent = "Copy link"), 2500);
}

async function openLink() {
  if (location.hash.length < 5) return;
  try {
    const l = unpack(location.hash.slice(1)), known = state.presets.find((f) => f.properties.id === l.o);
    if (!known && !(l.o && l.o.g)) throw new Error();
    const tab = ["summary", "holds", "fishing", "drift", "future", "states"].includes(l.t) ? l.t : "summary";
    const ok = known ? await openPreset(known, tab) : await showArea({ type: "Feature", properties: {}, geometry: l.o.g }, post(l.o.g, String(l.o.n || "Your area").slice(0, 120), l.o.d || null, null), false, tab);
    if (ok && l.g) await tryBoundary(l.g);
  } catch { hint("This link is damaged or incomplete.", true); }
}

async function openFile(file) {
  try {
    const g = JSON.parse(await file.text());
    const f = g.type === "FeatureCollection" ? g.features[0] : g.type === "Feature" ? g : { type: "Feature", properties: {}, geometry: g };
    const name = (f.properties && (f.properties.name || f.properties.NAME)) || file.name.replace(/\.(geo)?json$/i, "");
    await showArea(f, post(f.geometry, String(name).slice(0, 120), null, null));
  } catch (e) { hint(e instanceof SyntaxError ? "This file is not valid GeoJSON." : e.message, true); }
}

// Typed corners: the way in without a mouse, and the form in which treaties give their boundaries.
function typeCorners() {
  const open = $("corners").hidden;
  $("corners").hidden = !open; $("type").setAttribute("aria-expanded", open);
  if (open) $("corner-text").focus();
}

async function openCorners(e) {
  e.preventDefault();
  try {
    const geometry = Corners.polygon($("corner-text").value);
    await showArea({ type: "Feature", properties: {}, geometry }, post(geometry, "Your area", null, null));
  } catch (err) { hint(err.message, true); }
}

/* ---------- answers ---------- */

const changed = () => state.original && state.now !== state.original;
// "was" note beside a value when the boundary has moved
const was = (f, show) => { if (!changed()) return ""; const v = f(state.original); return v === null || v === undefined || show(v) === show(f(state.now) ?? -1) ? "" : ` <span class="was">was ${show(v)}</span>`; };
const the = (s) => (/^(United|Netherlands|Philippines|Bahamas|Maldives|Comoros|Gambia|Russian Federation|Dominican Republic|Democratic|Federated|\w+ Islands$)/.test(s) ? `the ${s}` : s);
const list = (a) => (a.length < 2 ? a.join("") : `${a.slice(0, -1).join(", ")} and ${a[a.length - 1]}`);

function render() {
  const a = state.now.area, inside = Object.keys(a.inside || {});
  $("area-kind").textContent = changed() ? "Changed boundary" : a.kind;
  $("area-name").textContent = a.name;
  $("area-meta").innerHTML = [a.designated ? `Designated ${a.designated}` : null, `${num(a.area_km2)} km²${was((o) => o.area.area_km2, num)}`, a.depth_m ? `${num(a.depth_m[0])} to ${num(a.depth_m[1])} m deep` : null].filter(Boolean).join(" · ") +
    (inside.length && a.high_seas_share < 0.995 ? `<br><span class="late">${pct(1 - a.high_seas_share)} of it lies in national waters (${esc(list(inside.slice(0, 4)))}), outside the treaty.</span>` : "");
  $("undo").hidden = !changed();
  $("whatif").hidden = !changed();
  if (changed()) $("whatif").textContent = whatIf();
  $("save").textContent = state.saved.some((s) => s.key === keyOf()) ? "Saved" : "Save to compare";
  $("tabs").querySelectorAll("button").forEach((b) => { b.classList.toggle("on", b.dataset.tab === state.tab); b.setAttribute("aria-selected", b.dataset.tab === state.tab); });
  stopPlay(); stopWatch(true);
  $("timeline").hidden = state.tab !== "future"; $("playbar").hidden = true;
  address();
  ({ summary: renderSummary, holds: renderHolds, fishing: renderFishing, drift: renderDrift, future: renderFuture, states: renderStates })[state.tab]();
}

const fishingHours = (p) => { const v = Object.values(p.fishing.years); return v.length ? recent(v) : 0; };

function whatIf() {
  const [o, n] = [state.original, state.now], out = [];
  const rel = (n.area.area_km2 / o.area.area_km2 - 1) * 100;
  out.push(Math.abs(rel) < 1 ? "Same size." : `${Math.abs(rel).toFixed(0)}% ${rel > 0 ? "larger" : "smaller"}.`);
  const d = n.habitat.species_recorded - o.habitat.species_recorded;
  out.push(d ? `${Math.abs(d)} ${d > 0 ? "more" : "fewer"} recorded species.` : "Same number of recorded species.");
  const f = fishingHours(n) - fishingHours(o);
  if (Math.abs(f) >= 1) out.push(`${num(Math.abs(f))} ${f > 0 ? "more" : "fewer"} fishing hours a year inside.`);
  return out.join(" ");
}

// Share of the drifting life still inside after 90 days, mean of the seasons; null without an atlas.
const stays = (p, layer) => { const c = p.connectivity[layer]; return c ? mean(Object.values(c.forward.seasons).map((s) => s[90].reach.find((r) => r.target === "source area").share)) : null; };

function renderSummary() {
  hideField(); $("legend").hidden = true;
  const n = state.now, red = (p) => p.habitat.species.filter((s) => s.red_list).length, b = ownBand(n), p = b.proj[state.scen], [top, deep] = [stays(n, "surface"), stays(n, "deep")];
  const flags = Object.entries(n.fishing.flags).filter(([k]) => k !== "Unknown flag"), boats = Object.values(n.fishing.flags).reduce((x, y) => x + y, 0), who = n.consult.map((s) => s.state), years = n.habitat.years, end = years[years.length - 1];
  const fact = (tab, value, old, text, cls = "") => `<button class="fact" data-go="${tab}"><b class="${cls}${value.length > 7 ? " long" : ""}">${value}${old}</b><span>${text}</span></button>`;
  $("tab").innerHTML =
    fact("holds", num(n.habitat.species_recorded), was((o) => o.habitat.species_recorded, num), `<em>animal species</em> recorded${red(n) ? `, ${red(n)} of them threatened with extinction` : ""}`) +
    fact("fishing", num(fishingHours(n)), was(fishingHours, num), `<em>hours of fishing</em> detected a year${flags.length ? `, ${pct(flags[0][1] / boats)} of them by boats of ${esc(the(flags[0][0]))}` : ""}`) +
    (top === null ? "" : fact("drift", pct(top), was((o) => stays(o, "surface"), pct), `of its <em>drifting life</em> is still inside after 90 days near the surface${deep === null ? "" : `, ${pct(deep)} near 1,000 m`}`)) +
    fact("future", p ? pct(p.median) : "–", was((o) => { const x = ownBand(o).proj[state.scen]; return x && x.median; }, pct), `of it has ${b.fixed ? "the original's" : "its own"} <em>${b.label === "surface" ? "surface" : "sea-floor"} temperature in 2050</em>${p ? `, the middle of ${p.n_models} climate models (${pct(p.low)} to ${pct(p.high)})` : ""}. In ${end - 4}–${end}: ${pct(recent(b.share))}`, "late") +
    fact("states", num(who.length), was((o) => o.consult.length, num), `<em>${who.length === 1 ? "State" : "States"} to consult</em>${who.length ? `: ${esc(list(who.length > 4 ? [...who.slice(0, 3).map(the), `${who.length - 3} more`] : who.map(the)))}` : ""}`);
  $("tab").querySelectorAll("[data-go]").forEach((f) => (f.onclick = () => goTab(f.dataset.go)));
}

function goTab(name) {
  const left = state.tab === "drift" && name !== "drift";
  state.tab = name; render();
  if (left) fit(state.feature.geometry);
}

const GROUPS = ["Whales and seals", "Seabirds", "Sea turtles", "Sharks and rays", "Fish", "Corals and sponges", "Squid and octopus", "Other invertebrates", "Drifting animals"];
const RED = { CR: "Critically endangered", EN: "Endangered", VU: "Vulnerable" };
const common = (s) => (s.common ? `<span title="${esc(s.species)}">${esc(s.common)}</span>` : `<i>${esc(s.species)}</i>`);

function threatened(h) {
  const all = h.species.filter((s) => s.red_list);
  if (!all.length) return "";
  return `<div class="group"><h3>Threatened with extinction <span>${all.length}</span></h3><p>${Object.keys(RED).map((c) => { const l = all.filter((s) => s.red_list === c); return l.length ? `<span class="late">${RED[c]}</span>: ${l.map(common).join(", ")}` : ""; }).filter(Boolean).join("<br>")}</p></div>`;
}

function renderHolds() {
  hideField(); $("legend").hidden = true;
  const h = state.now.habitat, known = state.now.area.ebsa || [];
  const count = (p, g) => p.habitat.species.filter((s) => s.group === g).length;
  $("tab").innerHTML = `<p class="big">${num(h.species_recorded)} <small>animal species recorded in the area or within 0.5° of it since 1993, from ${num(h.records_here)} records${was((o) => o.habitat.species_recorded, num)}</small></p>` +
    (known.length ? `<div class="group"><h3>Already recognised</h3><p>${known.map((k) => `${pct(k.share)} of it lies in <b>${esc(k.name)}</b>`).join("<br>")}</p><p class="note">Ecologically or biologically significant areas described under the Convention on Biological Diversity.</p></div>` : "") +
    threatened(h) +
    GROUPS.filter((g) => count(state.now, g) || (changed() && count(state.original, g))).map((g) => {
      const l = h.species.filter((s) => s.group === g);
      return `<div class="group"><h3>${g} <span>${l.length}${was((o) => count(o, g), (v) => v)}</span></h3><p>${l.slice(0, 6).map(common).join(", ")}${l.length > 6 ? ` and ${l.length - 6} more` : ""}</p></div>`;
    }).join("") + `<p class="note after">Counts follow where ships have sampled: a short list can mean few surveys. Species need at least 30 records in the ocean to be listed.</p>`;
}

const GEAR = { drifting_longlines: "Drifting longlines", set_longlines: "Set longlines", tuna_purse_seines: "Tuna purse seines", other_purse_seines: "Purse seines", purse_seines: "Purse seines", other_seines: "Seines", seiners: "Seines", trawlers: "Trawlers", squid_jigger: "Squid jiggers", pole_and_line: "Pole and line", trollers: "Trollers", set_gillnets: "Gillnets", pots_and_traps: "Pots and traps", fixed_gear: "Fixed gear", dredge_fishing: "Dredges", fishing: "Gear not identified", unknown: "Gear not identified" };

function bars(values, labels, title) {
  const W = 376, H = 96, top = Math.max(...values, 1), w = W / values.length;
  return `<svg class="bars" viewBox="0 0 ${W} ${H + 18}" role="img" aria-label="${esc(title)}">${values.map((v, i) => `<g><title>${labels[i]}: ${num(v)} hours</title><rect x="${i * w + 2}" y="${H - (v / top) * (H - 6)}" width="${w - 4}" height="${(v / top) * (H - 6)}" rx="2"/><text x="${i * w + w / 2}" y="${H + 14}" text-anchor="middle">${labels[i]}</text></g>`).join("")}</svg>`;
}
const shares = (d, name) => { const total = Object.values(d).reduce((a, b) => a + b, 0) || 1; return `<table>${Object.entries(d).filter(([, v]) => v >= 0.5).slice(0, 6).map(([k, v]) => `<tr><td>${esc(name(k))}<div class="bar" style="width:${(100 * v) / total}%"></div></td><td class="v">${num(v)}</td></tr>`).join("")}</table>`; };

function renderFishing() {
  hideField(); $("legend").hidden = true;
  const f = state.now.fishing, years = Object.keys(f.years), total = fishingHours(state.now);
  const [y0, y1] = f.fleet_years;
  if (!Object.values(f.years).some((v) => v > 0)) { $("tab").innerHTML = `<p class="big">0 <small>hours of fishing detected in this area from ${years[0]} to ${years[years.length - 1]}${was(fishingHours, num)}</small></p><p class="note">From ship transponders. Boats without one are not counted.</p>`; return; }
  $("tab").innerHTML = `<p class="big">${num(total)} <small>hours of fishing a year inside the area, ${years[years.length - 5]} to ${years[years.length - 1]}${was(fishingHours, num)}</small></p>
    ${bars(years.map((y) => f.years[y]), years.map((y) => `${y}`), "Fishing hours each year")}
    <h3>Whose boats</h3>${shares(f.flags, (k) => k)}
    <h3>What gear</h3>${shares(f.gears, (k) => GEAR[k] || cap(k.replaceAll("_", " ")))}
    <h3>When</h3>${bars(Object.values(f.months), ["J", "F", "M", "A", "M", "J", "J", "A", "S", "O", "N", "D"], "Fishing hours each month")}
    <p class="note">Hours a year, mean of ${y0} to ${y1} for boats, gear and months. Global Fishing Watch, from ship transponders. Boats without one are not counted. Better reception from 2022 explains a large part of the rise between 2021 and 2023; 2024 is provisional.</p>`;
}

function renderStates() {
  hideField(); $("legend").hidden = true;
  const c = state.now.consult;
  const why = (s) => [s.inside ? `${pct(s.inside)} of the area lies in its waters` : null, s.neighbour ? "its waters lie next to the area" : null, s.fishing_hours ? `its boats fish here ${num(s.fishing_hours)} hours a year` : null,
    s.receives ? `its waters receive ${pct(s.receives)} of the drifting life that starts here` : null, s.sends ? `${pct(s.sends)} of the drifting life found here comes from its waters` : null].filter(Boolean);
  $("tab").innerHTML = `<p>A proposal has to report consultations with States, including adjacent coastal States. These have a stake in this area.</p>` +
    (c.length ? c.slice(0, 20).map((s) => `<div class="group"><h3>${esc(s.state)}</h3><p>${cap(why(s).join("; "))}.</p></div>`).join("") : "<p>No State stands out: no zone lies near, little fishing, and drift stays on the high seas.</p>") +
    `<p class="note after">Drift over 90 days, mean of the seasons, at the depth where the share is larger. Zones from Marine Regions. Disputed waters are named as such.</p>`;
}

const seg = (key, options, from = state.drift) => `<div class="seg" data-key="${key}">${options.map(([v, label]) => `<button data-v="${v}" class="${from[key] === v ? "on" : ""}">${label}</button>`).join("")}</div>`;
const habitatTrust = () => esc((state.valid.habitat || {})[state.now.area.basin] || "The temperature ranges have not been tested in this part of the ocean.");
const driftTrust = (layer) => { const t = (state.valid.drift || {})[state.now.area.basin]; return t && t[layer] ? esc(t[layer]) : "Drift has not been tested in this part of the ocean."; };

function renderDrift() {
  const c = state.now.connectivity, d = state.drift;
  if (!Object.keys(c).length) { $("tab").innerHTML = "<p>The drift atlas is not installed on this server.</p>"; hideField(); $("legend").hidden = true; return; }
  if (!c[d.layer]) d.layer = Object.keys(c)[0];
  const pr = c[d.layer][d.dir], s = pr.seasons[d.season][d.day], fwd = d.dir === "forward", south = state.now.area.bounds[3] < 0;
  const at = (p) => p.connectivity[d.layer] && p.connectivity[d.layer][d.dir].seasons[d.season][d.day];
  const share = (p, target) => { const x = at(p) && at(p).reach.find((r) => r.target === target); return x ? x.share : 0; };
  const rows = s.reach.filter((r) => !["source area", "national waters"].includes(r.target) && r.share >= 0.0005).map((r) => [r.target, r.share, (o) => share(o, r.target)])
    .concat(Object.entries(s.states).map(([k, v]) => [`Waters of ${the(k)}`, v, (o) => (at(o) && at(o).states[k]) || 0])).sort((a, b) => b[1] - a[1]);
  $("tab").innerHTML = seg("dir", [["forward", "Goes to"], ["backward", "Comes from"]]) +
    (c.deep && c.surface ? seg("layer", [["surface", "Near the surface"], ["deep", "About 1,000 m down"]]) : "") +
    seg("season", [["winter", south ? "Dec–Feb" : "Winter"], ["spring", south ? "Mar–May" : "Spring"], ["summer", south ? "Jun–Aug" : "Summer"], ["autumn", south ? "Sep–Nov" : "Autumn"]]) +
    seg("day", [["30", "30 days"], ["60", "60 days"], ["90", "90 days"]]) +
    `<p class="big">${pct(share(state.now, "source area"))} <small>${fwd ? `of the drifting life that starts here is still inside after ${d.day} days` : `of the drifting life found here was already inside ${d.day} days earlier`}${was((o) => share(o, "source area"), pct)}</small></p>` +
    (rows.length ? `<h3>${fwd ? "It reaches" : "It comes from"}</h3><table>${rows.slice(0, 12).map(([t, v, old]) => `<tr><td>${esc(cap(t))}<div class="bar" style="width:${Math.min(100, v * 100)}%"></div></td><td class="v">${pct(v)}${was(old, pct)}</td></tr>`).join("")}</table>` : "") +
    `<p class="note after">${num(pr.tracks)} tracks released on the first of each month, ${pr.years[0]} to ${pr.years[1]}, at ${pr.depth} on daily currents. ${driftTrust(d.layer)}</p>`;
  $("tab").querySelectorAll(".seg button").forEach((b) => (b.onclick = () => { d[b.parentNode.dataset.key] = b.dataset.v; renderDrift(); }));
  stopWatch(true);
  $("playbar").hidden = !pr.play;
  const x0 = middle(state.feature.geometry)[0], near = s.cells.map(([x, y, v]) => [x + 360 * Math.round((x0 - x) / 360), y, v]);
  paintDrift(near, fwd);
  if (near.length) fit(state.feature.geometry, 5.5, cloudBox(near));
}

/* ---------- watching the drift ---------- */

const film = { on: false, key: "", frame: 0 };
const setDay = (d) => { $("day").value = d; $("day-label").textContent = `Day ${Math.round(d)}`; };

// Stop the film. With `away`, the tracks leave the map too.
function stopWatch(away = false) {
  cancelAnimationFrame(film.frame); film.on = false;
  if (away && drifters) { drifters.clear(); film.key = ""; setDay(0); }
  $("watch").textContent = film.key ? "Play" : "Watch it drift";
}

async function loadFilm() { // the tracks of this area, depth and season; false if they did not come
  const d = state.drift, key = [d.layer, d.season, state.now.area.area_km2, ...state.now.area.bounds].join("|");
  if (film.key === key) return true;
  hint("Fetching the tracks…");
  try {
    const t = await send("/api/tracks", { geometry: state.feature.geometry, layer: d.layer, season: d.season });
    if (state.tab !== "drift") return false;
    drifters.load(t, middle(state.feature.geometry)[0], polygons(state.feature.geometry).map((p) => p[0]));
    film.key = key;
    hideField();
    $("legend").hidden = false;
    $("legend").innerHTML = `<b class="sw dot now"></b><span>inside</span><b class="sw dot fut"></b><span>outside. ${num(t.shape[0])} of the computed tracks, released on ${new Date(t.date).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" })}</span>`;
    const [a, b] = drifters.box();
    fit(state.feature.geometry, 6, [a, b]);
    hint("");
    return true;
  } catch (e) { hint(e.message, true); return false; }
}

async function watch() {
  if (film.on) return stopWatch();
  if (!(await loadFilm())) return;
  film.on = true; $("watch").textContent = "Pause";
  let day = +$("day").value >= drifters.last ? 0 : +$("day").value, before = performance.now();
  const step = (now) => {
    if (!film.on) return;
    day = Math.min(day + Math.min(now - before, 100) * 0.0075, drifters.last); before = now; // 90 days in 12 seconds
    drifters.show(day); setDay(day);
    if (day >= drifters.last) { stopWatch(); $("watch").textContent = "Watch again"; return; }
    film.frame = requestAnimationFrame(step);
  };
  film.frame = requestAnimationFrame(step);
}

async function scrub() {
  const day = +$("day").value;
  stopWatch();
  if (await loadFilm()) { drifters.show(day); setDay(day); }
}

/* ---------- map layers ---------- */

function hideField() { if (field) field.show(false); }

// Share of a cell relative to the fullest cell of the cloud, so small and large areas read alike.
const RAMP = [[0.01, 27, 77, 107, 70], [0.06, 42, 127, 143, 165], [0.25, 95, 211, 196, 210], [0.6, 242, 232, 109, 230], [1, 242, 166, 90, 240]];
function ramp(v) {
  if (v < RAMP[0][0] / 2) return null;
  if (v <= RAMP[0][0]) return RAMP[0].slice(1);
  for (let i = 1; i < RAMP.length; i++) if (v <= RAMP[i][0]) {
    const w = Math.log(v / RAMP[i - 1][0]) / Math.log(RAMP[i][0] / RAMP[i - 1][0]);
    return RAMP[i].slice(1).map((c, j) => RAMP[i - 1][j + 1] * (1 - w) + c * w);
  }
  return RAMP[RAMP.length - 1].slice(1);
}

function paintDrift(cells, fwd) {
  if (!cells.length) { hideField(); $("legend").hidden = true; return; }
  const S = 0.5, [[a0, b0], [a1, b1]] = boxOf(cells);
  const W = Math.floor(a0) - 1, B = Math.max(Math.floor(b0) - 1, -80), E = Math.min(Math.ceil(a1) + 1, W + 200), N = Math.min(Math.ceil(b1) + 1, 85);
  const nx = (E - W) / S, ny = (N - B) / S, g = new Float32Array(nx * ny);
  cells.forEach(([x, y, v]) => { const i = Math.floor((x - W) / S), j = Math.floor((y - B) / S); if (i >= 0 && j >= 0 && i < nx && j < ny) g[j * nx + i] = v; });
  const top = cells.reduce((m, c) => Math.max(m, c[2]), 1e-9);
  const at = (i, j) => (i < 0 || j < 0 || i >= nx || j >= ny ? 0 : g[j * nx + i] / top);
  field.paint([W, B, E, N], Math.min(1000, nx * 5), (lon, lat) => {
    const x = (lon - W) / S - 0.5, y = (lat - B) / S - 0.5, i = Math.floor(x), j = Math.floor(y), a = x - i, b = y - j;
    return ramp((1 - b) * ((1 - a) * at(i, j) + a * at(i + 1, j)) + b * ((1 - a) * at(i, j + 1) + a * at(i + 1, j + 1)));
  });
  $("legend").hidden = false;
  $("legend").innerHTML = `<b>${fwd ? "Where it goes" : "Where it comes from"}</b><span>less</span><i class="grad"></i><span>more</span>`;
}

const bytes = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

async function loadMaps(band) {
  const [lon, lat] = middle(state.feature.geometry);
  const m = await ask(`/api/suitable?${new URLSearchParams({ layer: band.layer, lo: band.lo, hi: band.hi, lon, lat })}`);
  const [ny, nx] = m.shape;
  return { ...m, nx, ny, ocean: bytes(m.ocean), bits: bytes(m.maps), row: Math.ceil((nx * ny) / 8), fut: Object.fromEntries(Object.entries(m.future).map(([k, v]) => [k, bytes(v)])) };
}

function paintSuitable() {
  const m = state.maps;
  if (!m || state.tab !== "future") return;
  const last = m.years.length, t = state.year, sx = (m.lon[1] - m.lon[0]) / (m.nx - 1), sy = (m.lat[1] - m.lat[0]) / (m.ny - 1);
  const fut = m.fut[state.scen];
  field.paint([m.lon[0] - sx / 2, Math.max(m.lat[0] - sy / 2, -84), m.lon[1] + sx / 2, Math.min(m.lat[1] + sy / 2, 84)], 960, (lon, lat) => {
    const i = Math.round((lon - m.lon[0]) / sx), j = Math.round((lat - m.lat[0]) / sy), c = j * m.nx + i;
    if (i < 0 || j < 0 || i >= m.nx || j >= m.ny || !m.ocean[c]) return null;
    if (t === last) return fut[c] ? [242, 166, 90, 45 + (170 * fut[c]) / m.models] : null;
    return (m.bits[t * m.row + (c >> 3)] >> (7 - (c & 7))) & 1 ? [95, 211, 196, 165] : null;
  });
  $("year").max = last; $("year").value = t;
  $("year-label").textContent = t === last ? "2045–2054" : m.years[t];
  $("legend").hidden = false;
  $("legend").innerHTML = t === last ? `<b class="sw fut"></b><span>Right temperature in 2045–2054, stronger where more of the ${m.models} climate models agree</span>` : `<b class="sw now"></b><span>Right temperature in ${m.years[t]}</span>`;
}

function stopPlay() { clearInterval(state.timer); state.timer = null; $("play").textContent = "Play"; }
function play() {
  if (state.timer) return stopPlay();
  if (!state.maps) return;
  if (state.year >= state.maps.years.length) state.year = 0;
  $("play").textContent = "Pause";
  state.timer = setInterval(() => { state.year += 1; paintSuitable(); if (state.year >= state.maps.years.length) stopPlay(); }, 260);
}

/* ---------- 2050 ---------- */

const ownBand = (p) => { const e = p.habitat.envelope, label = e.seabed ? "seabed" : "surface", v = e[label]; return { own: true, label, fixed: v.fixed, layer: label, lo: v.band_degC[0], hi: v.band_degC[1], share: v.share, proj: v.projection_2050, ref: v.reference_years }; };
const speciesBand = (p, name) => { const s = p.habitat.species.find((x) => x.species === name); return s ? { label: s.common || s.species, layer: s.layer, lo: s.niche_lo, hi: s.niche_hi, share: p.habitat.series[name], proj: s.projection_2050 } : null; };
const bandOf = (p) => (state.species ? speciesBand(p, state.species) : ownBand(p));

async function renderFuture() {
  const h = state.now.habitat, b = bandOf(state.now), p = b.proj[state.scen], years = h.years, end = years[years.length - 1];
  const where = b.layer === "seabed" ? "the sea floor" : b.layer === "surface" ? "the surface" : `${b.layer} down`;
  const water = b.label === "surface" ? "surface" : "sea-floor";
  const small = h.map_cells < 10 ? ` The area spans only ${h.map_cells} map cell${h.map_cells > 1 ? "s" : ""}, so shares move in steps of ${pct(1 / h.map_cells)}.` : "";
  const lead = b.own
    ? b.fixed ? `of the new area has the ${water} temperature the original one had in ${b.ref[0]}–${b.ref[1]} (${b.lo} to ${b.hi} °C)`
      : `of the area still has the ${water} temperature it had in ${b.ref[0]}–${b.ref[1]} (${b.lo} to ${b.hi} °C, which covered 80% of it then)`
    : `of the area is right for ${esc(b.label)} (${b.lo} to ${b.hi} °C at ${where})`;
  const loss = (s) => { const q = s.projection_2050[state.scen]; return q ? recent(h.series[s.species]) - q.median : -1; };
  const ranked = h.species.slice().sort((x, y) => loss(y) - loss(x));
  $("tab").innerHTML = `<p class="big">${pct(recent(b.share))} <small>${lead}, in ${end - 4}–${end}${was((o) => { const x = bandOf(o); return x && recent(x.share); }, pct)}</small></p>
    <p class="big late">${p ? pct(p.median) : "–"} <small>in 2045–2054, the middle of ${p ? p.n_models : 0} climate models that run from ${p ? `${pct(p.low)} to ${pct(p.high)}` : "–"}${was((o) => { const x = bandOf(o); return x && x.proj[state.scen] && x.proj[state.scen].median; }, pct)}</small></p>
    ${chart(b, years)}
    ${state.species ? `<button class="link" id="own">Back to the area's own temperature</button>` : ""}
    ${ranked.length ? `<h3>Species</h3><p class="note">Share of the area at the right temperature: 1993–1997, ${end - 4}–${end}, 2045–2054. Those that lose the most come first. Choose one to see it on the map.</p>
    <table id="species">${ranked.slice(0, state.more ? 600 : 12).map((s) => { const v = h.series[s.species], q = s.projection_2050[state.scen]; return `<tr data-s="${esc(s.species)}" class="${s.species === state.species ? "on" : ""}" tabindex="0"><td>${s.common ? `${esc(s.common)}<span class="note"><i>${esc(s.species)}</i>, ${s.layer}</span>` : `<i>${esc(s.species)}</i><span class="note">${esc(s.group)}, ${s.layer}</span>`}</td><td class="v">${pct(mean(v.slice(0, 5)))}</td><td class="v">${pct(recent(v))}</td><td class="v late">${q ? pct(q.median) : "–"}</td></tr>`; }).join("")}</table>
    ${ranked.length > 12 && !state.more ? `<button class="link" id="more">Show all ${ranked.length}</button>` : ""}` : "<p>No species with enough records has been seen here.</p>"}
    <p class="note after">Temperature only: food, oxygen and fishing also decide where a species lives.${small} ${habitatTrust()}</p>`;
  if ($("own")) $("own").onclick = () => pickSpecies(null);
  if ($("more")) $("more").onclick = () => { state.more = true; renderFuture(); };
  $("tab").querySelectorAll("#species tr").forEach((tr) => { tr.onclick = () => pickSpecies(tr.dataset.s); tr.onkeydown = (e) => { if (e.key === "Enter") tr.click(); }; });
  if (!state.maps) {
    const want = [b.layer, b.lo, b.hi, state.now.area.area_km2].join("|");
    state.want = want;
    try {
      const m = await loadMaps(b);
      if (state.want !== want) return;
      state.maps = m; state.year = m.years.length - 1;
    } catch (e) { hint(e.message, true); return; }
  }
  paintSuitable();
}

function pickSpecies(name) { state.species = name; state.maps = null; stopPlay(); renderFuture(); $("panel").scrollTo({ top: $("tabs").offsetTop - 12, behavior: "smooth" }); }

function chart(b, years) {
  const W = 380, H = 150, L = 34, R = 18, T = 10, B = 20, y0 = years[0], x = (y) => L + ((y - y0) / (2050 - y0)) * (W - L - R), y = (v) => T + (1 - v) * (H - T - B);
  const line = (s, cls) => `<polyline class="${cls}" points="${s.map((v, i) => `${x(years[i]).toFixed(1)},${y(v).toFixed(1)}`).join(" ")}"/>`;
  const p = b.proj[state.scen], o = changed() ? bandOf(state.original) : null, n = years.length - 1;
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Share of the area at the right temperature, ${y0} to 2050">
    <line class="axis" x1="${L}" x2="${W - R}" y1="${y(0)}" y2="${y(0)}"/><line class="axis" x1="${L}" x2="${W - R}" y1="${y(1)}" y2="${y(1)}"/>
    <text x="${L - 5}" y="${y(1) + 4}" text-anchor="end">100%</text><text x="${L - 5}" y="${y(0) + 4}" text-anchor="end">0%</text>
    <text x="${L}" y="${H - 4}">${y0}</text><text x="${x(years[n])}" y="${H - 4}" text-anchor="middle">${years[n]}</text><text x="${x(2050)}" y="${H - 4}" text-anchor="middle">2050</text>
    ${o ? line(o.share, "old") : ""}${line(b.share, "now")}
    ${p ? `<line class="to" x1="${x(years[n])}" y1="${y(recent(b.share))}" x2="${x(2050)}" y2="${y(p.median)}"/><line class="bar50" x1="${x(2050)}" x2="${x(2050)}" y1="${y(p.low)}" y2="${y(p.high)}"/><circle class="dot50" cx="${x(2050)}" cy="${y(p.median)}" r="4.5"/>` : ""}</svg>`;
}

/* ---------- a better boundary ---------- */

function dropIdea() { state.idea = null; $("tool").hidden = true; if (map.getSource("idea")) map.getSource("idea").setData(Draw.fc([])); }

const closeTool = () => { const shown = state.idea; dropIdea(); if (shown) render(); };

// Where the chosen habitat is in 2045-2054: the reason for the suggested boundary.
function paintIdea(i) {
  const m = i.map, [ny, nx] = m.shape, kept = bytes(m.kept), sx = (m.lon[1] - m.lon[0]) / (nx - 1), sy = (m.lat[1] - m.lat[0]) / (ny - 1);
  stopPlay(); stopWatch(true); $("timeline").hidden = $("playbar").hidden = true;
  const turn = 360 * Math.round((middle(i.geometry)[0] - (m.lon[0] + m.lon[1]) / 2) / 360);
  field.paint([m.lon[0] - sx / 2 + turn, Math.max(m.lat[0] - sy / 2, -84), m.lon[1] + sx / 2 + turn, Math.min(m.lat[1] + sy / 2, 84)], 960, (lon, lat) => {
    const a = Math.round((lon - turn - m.lon[0]) / sx), b = Math.round((lat - m.lat[0]) / sy), v = a < 0 || b < 0 || a >= nx || b >= ny ? 255 : kept[b * nx + a];
    const edge = Math.min(a, b, nx - 1 - a, ny - 1 - b); // the map fades out where the tool stopped looking
    return v === 255 || v === 0 ? null : [242, 166, 90, (30 + 1.6 * v) * Math.min(1, (edge + 1) / 8)];
  });
  $("legend").hidden = false;
  $("legend").innerHTML = `<b class="sw fut"></b><span>Keeps ${esc(i.goal)} in 2045–2054, stronger where more climate models agree</span>`;
}

function goals() {
  const s = state.now.habitat.species, of = (f) => s.filter(f).map((x) => x.species), out = [["water", "Its own sea-floor temperature", []]];
  const red = of((x) => x.red_list), coral = of((x) => x.group === "Corals and sponges");
  if (red.length) out.push(["red", `Its threatened species (${red.length})`, red]);
  if (coral.length) out.push(["coral", `Its corals and sponges (${coral.length})`, coral]);
  if (state.species) { const x = s.find((q) => q.species === state.species); if (x) out.push(["one", x.common || x.species, [x.species]]); }
  return out;
}

function renderTool() {
  const t = state.tool, g = goals(), i = state.idea;
  if (!g.some(([k]) => k === t.goal)) t.goal = "water";
  $("tool").hidden = false;
  $("tool").innerHTML = `<h3>What should it keep until 2050?</h3>${seg("goal", g.map(([k, label]) => [k, esc(label)]), t)}
    <h3>How large may it be?</h3>${seg("size", [["same", "Same size"], ["0.1", "10% larger"], ["0.25", "25% larger"], ["0.5", "50% larger"]], t)}
    <div class="actions"><button class="primary" id="find">${i ? "Suggest again" : "Suggest a boundary"}</button><button class="link" id="tool-close">Close</button></div>
    ${i ? ideaText(i) : `<p class="note">Offing adds the sea that most climate models keep at the right temperature, with the least fishing. It stays out of national waters and of the areas OSPAR already protects.</p>`}`;
  $("tool").querySelectorAll(".seg button").forEach((b) => (b.onclick = () => { t[b.parentNode.dataset.key] = b.dataset.v; closeTool(); renderTool(); }));
  $("tool-close").onclick = closeTool;
  $("find").onclick = findIdea;
  if ($("take")) $("take").onclick = () => { const geometry = i.geometry; tryBoundary(geometry); };
}

function ideaText(i) {
  const [a, b] = [i.before, i.after], size = (b.sea_km2 / a.sea_km2 - 1) * 100, f = b.fishing_hours - a.fishing_hours;
  const gain = `${num(Math.abs(b.kept_km2 - a.kept_km2))} km² ${b.kept_km2 >= a.kept_km2 ? "more" : "less"} of lasting habitat, for an area ${Math.abs(size) < 1.5 ? "of the same size" : `${Math.abs(size).toFixed(0)}% ${size > 0 ? "larger" : "smaller"}`} and ${Math.abs(f) < 1 ? "no change in fishing" : `${num(Math.abs(f))} ${f > 0 ? "more" : "fewer"} fishing hours a year inside`}.`;
  // The sea around may keep less than the area itself: then the present boundary is the better one, and the tool says so.
  if (b.kept_2050 <= a.kept_2050 + 0.005) return `<p class="big">${pct(a.kept_2050)} <small>of the present boundary keeps ${esc(i.goal)} in 2045–2054, on average across the climate models. The sea around it does no better: the area drawn in green would keep ${pct(b.kept_2050)}.</small></p>
    <p>It would bring ${gain}</p>
    <div class="actions"><button class="link" id="take">Test it anyway</button></div>`;
  return `<p class="big">${pct(b.kept_2050)} <small>of the suggested area keeps ${esc(i.goal)} in 2045–2054, on average across the climate models. The present boundary: ${pct(a.kept_2050)}.</small></p>
    <p>${gain}</p>
    <div class="actions"><button class="primary" id="take">Test this boundary</button></div>`;
}

async function findIdea() {
  const t = state.tool, chosen = goals().find(([k]) => k === t.goal);
  hint("Looking for a better boundary…");
  try {
    const i = await send("/api/suggest", { geometry: state.feature.geometry, species: chosen[2], grow: t.size === "same" ? 0.25 : +t.size, same_size: t.size === "same", scenario: state.scen, designated: state.original.area.designated, preset: (state.originalFeature.properties || {}).id });
    i.geometry = whole(i.geometry);
    state.idea = i;
    map.getSource("idea").setData({ type: "Feature", properties: {}, geometry: i.geometry });
    paintIdea(i);
    fit(i.geometry);
    hint("");
    renderTool();
  } catch (e) { hint(e.message, true); }
}

/* ---------- saved areas, side by side ---------- */

const keyOf = () => `${state.now.area.name}|${state.now.area.area_km2}|${state.now.area.bounds.join(",")}`;

function saveArea() {
  if (state.saved.some((s) => s.key === keyOf())) return compare();
  const n = state.now, e = n.habitat.envelope.seabed || n.habitat.envelope.surface;
  const same = state.saved.filter((s) => s.base === n.area.name).length;
  state.saved.push({ key: keyOf(), base: n.area.name, name: same ? `${n.area.name} (${same + 1})` : n.area.name, feature: state.feature, designated: n.area.designated,
    km2: n.area.area_km2, species: n.habitat.species_recorded, red: n.habitat.species.filter((s) => s.red_list).length, fishing: fishingHours(n),
    now: recent(e.share), later: e.projection_2050.ssp245, surface: stays(n, "surface"), deep: stays(n, "deep"), states: n.consult.length });
  state.saved = state.saved.slice(-12);
  localStorage.setItem("offing.saved", JSON.stringify(state.saved));
  render();
}

function savedLink() { $("compare-open").hidden = !state.saved.length; $("compare-open").textContent = `Compare your ${state.saved.length} saved area${state.saved.length > 1 ? "s" : ""}`; }

function compare() {
  stopPlay(); stopWatch(true); hideField(); dropIdea(); $("timeline").hidden = $("playbar").hidden = true; $("legend").hidden = true;
  const s = state.saved.slice(-4), row = (label, f, best) => {
    const v = s.map(f), n = v.map((x) => (Array.isArray(x) ? x[0] : x)), text = v.map((x) => (Array.isArray(x) ? String(x[1]).split("<br>")[0] : x)), good = best && n.every((x) => x !== null) && new Set(text).size > 1 ? (best > 0 ? Math.max(...n) : Math.min(...n)) : null;
    return `<tr><td>${label}</td>${v.map((x, i) => `<td class="v${good !== null && n[i] === good ? " best" : ""}">${x === null ? "–" : Array.isArray(x) ? x[1] : x}</td>`).join("")}</tr>`;
  };
  $("compare-body").innerHTML = s.length ? `<table class="compare"><tr><th></th>${s.map((x) => `<th>${esc(x.name)}</th>`).join("")}</tr>
    ${row("Size, km²", (x) => [x.km2, num(x.km2)])}${row("Species recorded", (x) => [x.species, num(x.species)], 1)}${row("Threatened species", (x) => [x.red, num(x.red)], 1)}
    ${row("Fishing hours a year", (x) => [x.fishing, num(x.fishing)])}${row("Still at its own temperature today", (x) => [x.now, pct(x.now)], 1)}
    ${row("In 2045–2054", (x) => (x.later ? [x.later.median, `${pct(x.later.median)}<br><span class="note">${pct(x.later.low) === pct(x.later.high) ? "all models agree" : `${pct(x.later.low)} to ${pct(x.later.high)}`}</span>`] : null), 1)}
    ${row("Drifting life still inside after 90 days, surface", (x) => (x.surface === null ? null : [x.surface, pct(x.surface)]), 1)}${row("The same near 1,000 m", (x) => (x.deep === null ? null : [x.deep, pct(x.deep)]), 1)}
    ${row("States with a stake", (x) => [x.states, x.states])}
    <tr><td></td>${s.map((x) => `<td class="v"><button class="link" data-drop="${esc(x.key)}">Remove</button></td>`).join("")}</tr></table>
    <p class="note">The last four areas you saved. They stay in this browser.</p>` : "<p>No saved area yet. Open one and choose Save to compare.</p>";
  $("compare-body").querySelectorAll("[data-drop]").forEach((b) => (b.onclick = () => { state.saved = state.saved.filter((x) => x.key !== b.dataset.drop); localStorage.setItem("offing.saved", JSON.stringify(state.saved)); compare(); }));
  view("compare");
  map.getSource("sel").setData(Draw.fc(s.map((x) => x.feature)));
  if (s.length) fit({ type: "MultiPolygon", coordinates: s.flatMap((x) => polygons(x.feature.geometry)) });
}

/* ---------- evidence sheet ---------- */

function cleanMap() { // the area on the plain basemap, whatever layer is on screen
  const on = map.getLayer("field") && map.getLayoutProperty("field", "visibility") !== "none";
  if (on) field.show(false);
  map.redraw();
  const image = map.getCanvas().toDataURL("image/jpeg", 0.85);
  if (on) field.show(true);
  return image;
}

function openSheet() {
  const slim = JSON.parse(JSON.stringify(state.now, (k, v) => (k === "cells" ? undefined : v))); // the sheet has no drift map
  localStorage.setItem("offing.sheet", JSON.stringify({ answer: slim, original: changed() ? { area: state.original.area } : null, feature: state.feature, valid: state.valid, scen: state.scen, image: cleanMap(), made: new Date().toISOString() }));
  window.open("sheet.html", "_blank");
}

/* ---------- start ---------- */

map.on("load", async () => {
  home();
  map.on("resize", () => map.setPadding(hidden()));
  for (const id of ["areas", "orig", "sel", "idea"]) map.addSource(id, { type: "geojson", data: Draw.fc([]) });
  map.addSource("limit", { type: "geojson", data: "data/high_seas.json" });
  const { region: [w, e, s, n] } = await (await fetch("data/region.json")).json(); // the part of the ocean this page covers
  map.addSource("cover", { type: "geojson", data: { type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: [[w, s], [e, s], [e, n], [w, n], [w, s]] } } });
  map.addLayer({ id: "cover", type: "line", source: "cover", paint: { "line-color": "#5fd3c4", "line-width": 1.2, "line-opacity": 0.7, "line-dasharray": [3, 3] } });
  map.addLayer({ id: "limit", type: "line", source: "limit", paint: { "line-color": "#9fb6c8", "line-width": 0.8, "line-opacity": 0.45 } });
  const rate = ["coalesce", ["get", "later"], 0.75];
  map.addLayer({ id: "areas-fill", type: "fill", source: "areas", paint: { "fill-color": ["interpolate", ["linear"], rate, 0.3, "#f2a65a", 0.6, "#f2e86d", 0.85, "#5fd3c4"], "fill-opacity": 0 } });
  map.addLayer({ id: "areas-line", type: "line", source: "areas", paint: { "line-color": "#9fb6c8", "line-width": 1, "line-dasharray": [2, 2] } });
  map.addLayer({ id: "orig", type: "line", source: "orig", paint: { "line-color": "#ffffff", "line-width": 1.5, "line-dasharray": [2, 2], "line-opacity": 0.8 } });
  map.addLayer({ id: "sel", type: "line", source: "sel", paint: { "line-color": "#ffffff", "line-width": 2.5 } });
  map.addLayer({ id: "idea-fill", type: "fill", source: "idea", paint: { "fill-color": "#8df5e6", "fill-opacity": 0.12 } });
  map.addLayer({ id: "idea", type: "line", source: "idea", paint: { "line-color": "#8df5e6", "line-width": 3.2 } });
  field = new Field(map, "field", "limit");
  draw = new Draw(map);
  drifters = new Drifters(map);
  ask("/api/validation").then((v) => (state.valid = v)).catch(() => {});

  const areas = await ask("/api/areas");
  state.presets = areas.features;
  map.getSource("areas").setData(areas);
  map.on("click", (e) => { const f = areaUnder(e); if (f) { hint(""); openPreset(f); } });
  map.on("mousemove", (e) => {
    if ($("pick").hidden || draw.mode) { state.over = null; return; }
    const f = areaUnder(e), name = f ? f.properties.name : null;
    if (name === (state.over || null)) return;
    state.over = name; hint(name); map.getCanvas().style.cursor = name ? "pointer" : "";
  });
  if (areas.features.some((f) => f.properties.later !== undefined)) $("area-list").innerHTML = `<p class="note">Share of each area at the sea-floor temperature it began with: <span style="color:var(--accent)">today</span> and <span class="late">in 2050</span>.</p>`;
  const kinds = [...new Set(areas.features.map((f) => f.properties.kind))];
  for (const k of kinds) {
    const h = document.createElement("h2"), ul = document.createElement("ul");
    h.textContent = k; ul.className = "areas";
    for (const f of areas.features.filter((x) => x.properties.kind === k)) {
      const li = document.createElement("li"), b = document.createElement("button");
      const { name, today, later, designated } = f.properties;
      b.innerHTML = `<span>${esc(name)}</span><span class="y">${later === undefined ? designated ?? "" : `<b>${pct(today)}</b><b>${pct(later)}</b>`}</span>`;
      b.onclick = () => openPreset(f);
      li.appendChild(b); ul.appendChild(li);
    }
    $("area-list").append(h, ul);
  }
  $("draw").onclick = beginDraw; $("type").onclick = typeCorners; $("corners").onsubmit = openCorners;
  $("move").onclick = beginMove;
  $("better").onclick = () => ($("tool").hidden ? renderTool() : closeTool());
  $("done").onclick = testBoundary;
  $("cancel").onclick = () => { endEdit(); hint(""); if (state.now) render(); else overview(true); };
  $("undo").onclick = () => { state.now = state.original; state.feature = state.originalFeature; state.maps = null; dropIdea(); map.getSource("sel").setData(state.feature); map.getSource("orig").setData(Draw.fc([])); fit(state.feature.geometry); render(); };
  for (const b of document.querySelectorAll("[data-back]")) b.onclick = () => { closeAnswer(); hint(""); home(); };
  $("sheet").onclick = openSheet;
  $("share").onclick = copyLink;
  $("watch").onclick = watch;
  $("day").oninput = scrub;
  $("save").onclick = saveArea;
  $("compare-open").onclick = compare;
  $("file").onchange = (e) => { if (e.target.files[0]) openFile(e.target.files[0]); e.target.value = ""; };
  $("file-label").onkeydown = (e) => { if (e.key === "Enter") $("file").click(); };
  $("play").onclick = play;
  $("year").oninput = (e) => { stopPlay(); state.year = +e.target.value; paintSuitable(); };
  $("scen").querySelectorAll("button").forEach((b) => (b.onclick = () => { state.scen = b.dataset.v; $("scen").querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b)); if (state.maps) state.year = state.maps.years.length; renderFuture(); }));
  $("tabs").querySelectorAll("button").forEach((b) => (b.onclick = () => goTab(b.dataset.tab)));
  savedLink();
  view("pick");
  await openLink();
  document.body.dataset.ready = "1";
  if (side() && !(navigator.connection && navigator.connection.saveData)) Local.warm(); // on a phone the engine waits until it is needed
});
