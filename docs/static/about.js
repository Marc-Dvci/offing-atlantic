// The test results of each ocean, from the same file the map reads.
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const ORDER = ["North Atlantic", "South and tropical Atlantic", "North Pacific", "South Pacific", "Indian Ocean", "Southern Ocean", "South China Sea"];
const doubt = (t) => /failed|misses|outside the 85%|margin of error/.test(t);

fetch("data/validation.json").then((r) => r.json()).then((v) => {
  const cell = (t) => `<td${t && doubt(t) ? ' class="write"' : ""}>${t ? esc(t) : "Not tested."}</td>`;
  const rows = ORDER.filter((b) => (v.drift || {})[b] || (v.habitat || {})[b]).map((b) => { const d = (v.drift || {})[b] || {}; return `<tr><td>${b}</td>${cell(d.surface)}${cell(d.deep)}${cell((v.habitat || {})[b])}</tr>`; });
  document.getElementById("tests").innerHTML = rows.length ? `<table class="tests"><tr><th>Ocean</th><th>Drift near the surface</th><th>Drift near 1,000 m</th><th>Species and temperature</th></tr>${rows.join("")}</table><p class="src">Results in orange failed a criterion, or passed it by too little to count on.</p>` : "<p>The test results are not installed on this server.</p>";
}).catch(() => { document.getElementById("tests").innerHTML = "<p>The test results could not be read. Reload the page to try again.</p>"; });
