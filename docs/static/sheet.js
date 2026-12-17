// Evidence sheet laid out like Article 19(4) of the High Seas Treaty (BBNJ Agreement), elements (a) to (j).
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const pct = (x) => { const v = x * 100; return (v === 0 ? "0" : v < 1 ? "<1" : v >= 10 ? Math.round(v) : v.toFixed(1)) + "%"; };
const num = (x) => Math.round(x).toLocaleString("en");
const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
const coord = (v, pos, neg) => `${Math.abs(v).toFixed(2)}° ${v >= 0 ? pos : neg}`;
const SCEN = { ssp245: "middle emissions (SSP2-4.5)", ssp585: "very high emissions (SSP5-8.5)" };
const GROUPS = ["Whales and seals", "Seabirds", "Sea turtles", "Sharks and rays", "Fish", "Corals and sponges", "Squid and octopus", "Other invertebrates", "Drifting animals"];
const name = (s) => (s.common ? `${esc(s.common)} (<i>${esc(s.species)}</i>)` : `<i>${esc(s.species)}</i>`);

function corners(feature) {
  const polys = feature.geometry.type === "Polygon" ? [feature.geometry.coordinates] : feature.geometry.coordinates;
  return polys.map((p) => p[0].slice(0, -1));
}

function drift(c) {
  const rows = [];
  for (const [layer, label] of [["surface", "15 m"], ["deep", "about 1,000 m"]]) {
    if (!c[layer]) continue;
    for (const [dir, text] of [["forward", "starts here and is still inside"], ["backward", "is found here and was already inside"]]) {
      const v = [30, 60, 90].map((d) => mean(Object.values(c[layer][dir].seasons).map((s) => (s[d].reach.find((r) => r.target === "source area") || { share: 0 }).share)));
      rows.push(`<tr><td>${label}</td><td>Share of drifting life that ${text}</td>${v.map((x) => `<td class="v">${pct(x)}</td>`).join("")}</tr>`);
    }
  }
  return rows;
}

const the = (s) => (/^(United|Netherlands|Philippines|Bahamas|Maldives|Comoros|Gambia|Russian Federation|Dominican Republic|Democratic|Federated|\w+ Islands$)/.test(s) ? `the ${s}` : s);

function links(c) { // other named areas and States reached or fed, 90 days, mean of the seasons with releases
  const out = [];
  for (const layer of ["surface", "deep"]) for (const dir of ["forward", "backward"]) {
    if (!c[layer]) continue;
    const sum = {}, seasons = Object.values(c[layer][dir].seasons);
    for (const s of seasons) {
      for (const r of s[90].reach) if (!["source area", "national waters", "left the map"].includes(r.target)) sum[r.target] = (sum[r.target] || 0) + r.share / seasons.length;
      for (const [k, v] of Object.entries(s[90].states)) sum[`the waters of ${the(k)}`] = (sum[`the waters of ${the(k)}`] || 0) + v / seasons.length;
    }
    for (const [t, v] of Object.entries(sum)) if (v >= 0.005) out.push({ layer, dir, t, v });
  }
  return out.sort((a, b) => b.v - a.v);
}

const CRITERIA = { 1: "uniqueness or rarity", 2: "life history of species", 3: "threatened species or habitats", 4: "vulnerability, fragility or slow recovery", 5: "biological productivity", 6: "biological diversity", 7: "naturalness" };
const GEAR = { drifting_longlines: "drifting longlines", set_longlines: "set longlines", tuna_purse_seines: "tuna purse seines", other_purse_seines: "purse seines", squid_jigger: "squid jiggers", set_gillnets: "gillnets", fishing: "gear not identified" };
const gear = (k) => GEAR[k] || k.replaceAll("_", " ");

function reasons(s) {
  return [s.inside ? `${pct(s.inside)} of the area lies in its waters` : null, s.neighbour ? "its waters lie next to the area" : null, s.fishing_hours ? `its boats fish here ${num(s.fishing_hours)} hours a year` : null,
    s.receives ? `its waters receive ${pct(s.receives)} of the drifting life that starts here` : null, s.sends ? `${pct(s.sends)} of the drifting life found here comes from its waters` : null].filter(Boolean).join("; ");
}

function build({ answer: p, original, feature, valid, image, made }) {
  const a = p.area, h = p.habitat, c = p.connectivity, f = p.fishing, fy = Object.keys(f.years), hours = mean(Object.values(f.years).slice(-5)), flags = Object.entries(f.flags).filter(([, v]) => v >= 0.5), inside = Object.keys(a.inside || {});
  const drift3 = (valid && valid.drift && valid.drift[a.basin]) || {};
  const rings = corners(feature), n = rings.reduce((k, r) => k + r.length, 0);
  const [w, s, e, nn] = a.bounds, years = h ? h.years : [], end = years[years.length - 1];
  const recent = (v) => mean(v.slice(-5)), early = (v) => mean(v.slice(0, 5));
  const env = h ? [["seabed", "Sea floor"], ["surface", "Surface"]].filter(([k]) => h.envelope[k]).map(([k, label]) => ({ label, ...h.envelope[k] })) : [];
  const losing = h ? h.species.map((x) => ({ ...x, now: recent(h.series[x.species]), fut: x.projection_2050.ssp245 })).filter((x) => x.fut && x.now - x.fut.median >= 0.25).sort((x, y) => y.now - y.fut.median - (x.now - x.fut.median)) : [];
  const link = links(c), D = drift(c);
  const write = (t) => `<p class="write">For the proposing Party to write: ${t}</p>`;
  return `
  <p class="kicker">Evidence sheet, laid out as Article 19(4) of the Agreement on Marine Biological Diversity of Areas beyond National Jurisdiction</p>
  <h1>${esc(a.name)}</h1>
  <p class="dim">${original ? "Changed boundary. " : ""}Made with Offing on ${new Date(made).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })}.</p>
  <img src="${image}" alt="Map of the area">

  <h2>(a) Where it is</h2>
  <p>${num(a.area_km2)} km², between ${coord(s, "N", "S")} and ${coord(nn, "N", "S")}, ${coord(w, "E", "W")} and ${coord(e, "E", "W")}.${a.depth_m ? ` The sea floor lies between ${num(a.depth_m[0])} and ${num(a.depth_m[1])} m down.` : ""} ${a.high_seas_share >= 0.995 ? "All of it lies on the high seas." : `${pct(1 - a.high_seas_share)} of it lies in national waters (${esc(inside.join(", "))}), which the Agreement does not cover.`}${original ? ` The original boundary enclosed ${num(original.area.area_km2)} km².` : ""}</p>
  ${n <= 40 ? `<p class="src">Sides are straight in longitude and latitude. Corners (longitude, latitude): ${rings.map((r) => r.map((q) => `${q[0].toFixed(3)}, ${q[1].toFixed(3)}`).join("; ")).join(" | ")}</p>` : `<p class="src">${n} corners: download the boundary file above.</p>`}

  <h2>(b) Criteria of Annex I that the data speak to</h2>
  <table><tr><th>Criterion</th><th>What the data show</th></tr>
  ${(a.ebsa || []).map((x) => `<tr><td>Recognised area</td><td>${pct(x.share)} of it lies in ${esc(x.name)}, described under the Convention on Biological Diversity${x.high.length ? `, where experts rated these criteria high: ${x.high.map((k) => CRITERIA[k] || k).join(", ")}` : ""}.</td></tr>`).join("")}
  ${h ? `<tr><td>(d), (i) Species and biological diversity</td><td>${num(h.species_recorded)} animal species recorded since 1993, from ${num(h.records_here)} records.</td></tr>` : ""}
  ${h && h.species.some((x) => x.red_list) ? `<tr><td>(e) Threatened species</td><td>${[["CR", "Critically endangered"], ["EN", "Endangered"], ["VU", "Vulnerable"]].map(([k, label]) => { const l = h.species.filter((x) => x.red_list === k); return l.length ? `${label}: ${l.map(name).join(", ")}.` : ""; }).filter(Boolean).join("<br>")}</td></tr>` : ""}
  ${env.length ? `<tr><td>(f) Vulnerability to climate change</td><td>${env.map((x) => `${x.label}: ${pct(recent(x.share))} of the area is still at its ${x.reference_years[0]}–${x.reference_years[1]} temperature; ${x.projection_2050.ssp245 ? `${pct(x.projection_2050.ssp245.median)} in 2045–2054 under middle emissions (six models: ${pct(x.projection_2050.ssp245.low)} to ${pct(x.projection_2050.ssp245.high)})` : "no projection"}.`).join("<br>")}</td></tr>` : ""}
  ${link.length ? `<tr><td>(m) Ecological connectivity</td><td>${link.slice(0, 5).map((x) => `${pct(x.v)} of what ${x.dir === "forward" ? "starts here reaches" : "is found here came from"} ${esc(x.t)} (90 days, ${x.layer === "deep" ? "about 1,000 m" : "15 m"})`).join(";<br>")}.</td></tr>` : ""}
  <tr><td>(q) Cumulative impacts</td><td>${num(hours)} hours of fishing a year, ${fy[fy.length - 5]} to ${fy[fy.length - 1]}.</td></tr></table>
  ${write("the remaining criteria of Annex I, such as rarity, fragility, naturalness and cultural factors.")}

  <h2>(c) Human activities</h2>
  <table><tr><th>Fishing, hours</th>${fy.map((y) => `<th class="v">${y}</th>`).join("")}</tr><tr><td>All boats</td>${fy.map((y) => `<td class="v">${num(f.years[y])}</td>`).join("")}</tr></table>
  ${flags.length ? `<p>By flag, hours a year (${f.fleet_years[0]} to ${f.fleet_years[1]}): ${flags.slice(0, 8).map(([k, v]) => `${esc(k)} ${num(v)}`).join("; ")}.</p><p>By gear: ${Object.entries(f.gears).filter(([, v]) => v >= 0.5).slice(0, 5).map(([k, v]) => `${esc(gear(k))} ${num(v)}`).join("; ")}.</p>` : ""}
  <p class="src">Global Fishing Watch v3, from ship transponders (AIS). Boats without one are not counted. Better reception from 2022 explains a large part of the rise between 2021 and 2023; 2024 is provisional.</p>
  ${write("shipping, uses by Indigenous Peoples and local communities, cables, mining contracts and other activities.")}

  <h2>(d) State of the ocean and of its life</h2>
  ${h ? `<table><tr><th>Group</th><th class="v">Species</th><th>Most recorded</th></tr>${GROUPS.map((g) => { const l = h.species.filter((x) => x.group === g); return l.length ? `<tr><td>${g}</td><td class="v">${l.length}</td><td>${l.slice(0, 3).map(name).join("; ")}</td></tr>` : ""; }).join("")}</table>
  <p class="src">OBIS records in the area or within 0.5° of it. Counts follow where ships have sampled. Species with at least 30 records in the ocean.</p>
  <h3>Temperature</h3><table><tr><th>Layer</th><th class="v">${years[0]}–${years[4]}</th><th class="v">${end - 4}–${end}</th></tr>${env.map((x) => `<tr><td>${x.label}</td><td class="v">${early(x.mean_degC).toFixed(2)} °C</td><td class="v">${recent(x.mean_degC).toFixed(2)} °C</td></tr>`).join("")}</table>
  ${losing.length ? `<h3>Species that lose the most ground by 2045–2054</h3><table><tr><th>Species</th><th class="v">${end - 4}–${end}</th><th class="v">2045–2054</th><th class="v">Six models</th></tr>${losing.slice(0, 10).map((x) => `<tr><td>${name(x)}</td><td class="v">${pct(x.now)}</td><td class="v">${pct(x.fut.median)}</td><td class="v">${pct(x.fut.low)} to ${pct(x.fut.high)}</td></tr>`).join("")}</table><p class="src">Share of the area at the right temperature for each species, ${SCEN.ssp245}. Temperature only.</p>` : "<p>No listed species loses more than a quarter of the area by 2045–2054 in the middle of the six models.</p>"}` : ""}
  ${D.length ? `<h3>Drift</h3><table><tr><th>Depth</th><th></th><th class="v">30 days</th><th class="v">60 days</th><th class="v">90 days</th></tr>${D.join("")}</table><p class="src">Mean of the four seasons, releases on the first of each month, 2019 to 2021.</p>` : ""}

  <h2>(e) Objectives</h2>${write("conservation and, where appropriate, sustainable use objectives.")}
  <h2>(f) Draft management plan</h2>${write("measures, monitoring, research and review.")}${h || D.length ? "<p>Figures in sections (b) and (d) can be produced again each year as the data grow, which gives the plan a monitoring baseline.</p>" : ""}
  <h2>(g) Duration</h2>${write("the duration of the area and its measures, if any.")}
  <h2>(h) Consultations</h2>${p.consult.length ? `<p>States with a stake in this area, from the figures above:</p><table><tr><th>State</th><th>Why</th></tr>${p.consult.slice(0, 15).map((s) => `<tr><td>${esc(s.state)}</td><td>${esc(reasons(s))}</td></tr>`).join("")}</table>` : ""}${write("the consultations held with these States and with regional and sectoral bodies.")}
  <h2>(i) Existing measures</h2>${a.designated ? `<p>Designated in ${a.designated} (${esc(a.kind)}).</p>` : ""}${write("area-based measures already in force under other bodies.")}

  <h2>(j) Scientific input</h2>
  <p>Data: Copernicus Marine Service GLORYS12 reanalysis (currents, temperature); OBIS and obistherm (species records, CC BY-NC 4.0); Global Fishing Watch v3 (fishing hours, CC BY-NC 4.0); CMIP6 through Pangeo (six models); Marine Regions (zones, CC BY 4.0); Convention on Biological Diversity (recognised areas); Wikipedia, Wikidata and WoRMS (common names); IUCN Red List categories through OBIS.</p>
  <p>Method: each species' temperature range is the 5th to 95th percentile of annual-mean temperature at its records. Drift uses 4th-order Runge-Kutta on daily currents with a random walk for unresolved eddies; drifting life is taken as passive.</p>
  ${[drift3.surface, drift3.deep, valid && valid.habitat && valid.habitat[a.basin]].filter(Boolean).map((t) => `<p>${esc(t)}</p>`).join("")}
  ${write("traditional knowledge of Indigenous Peoples and local communities, where available.")}
  <p class="src">${esc(p.credit)}.</p>`;
}

function save(filename, data) {
  const l = document.createElement("a");
  l.href = URL.createObjectURL(data instanceof Blob ? data : new Blob([JSON.stringify(data)], { type: "application/json" }));
  l.download = filename; l.click(); URL.revokeObjectURL(l.href);
}

const stored = JSON.parse(localStorage.getItem("offing.sheet") || "null");
if (stored) {
  document.getElementById("sheet").innerHTML = build(stored);
  document.title = `${stored.answer.area.name}: Offing evidence sheet`;
  const slug = stored.answer.area.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  document.getElementById("word").onclick = () => save(`offing-${slug}.docx`, Docx.make(document.getElementById("sheet"), document.title));
  document.getElementById("data").onclick = () => save(`offing-${slug}.json`, stored.answer);
  document.getElementById("shape").onclick = () => save(`offing-${slug}.geojson`, { type: "Feature", properties: { name: stored.answer.area.name }, geometry: stored.feature.geometry });
}
document.getElementById("print").onclick = () => window.print();
