// Corners typed or pasted as text, one per line, the way treaties list them: latitude first, unless the letters say otherwise.
// "45.5 -30", "45.5, -30", "45°30'N 30°00'W", "30 W 45.5 N" all work. Returns a GeoJSON polygon or throws a sentence for the visitor.
const Corners = (() => {
  const PART = /([NSEW])?\s*([+\-\u2212]?\d+(?:\.\d+)?)\s*(?:[°ºd]\s*(?:(\d+(?:\.\d+)?)\s*['’′]?\s*(?:(\d+(?:\.\d+)?)\s*(?:"|”|″|'')\s*)?)?)?\s*([NSEW])?/gi;

  function corner(line, at) {
    const text = line.replace(/^\s*(?:\(?\d{1,3}[.):]\s+|[A-Z][.):]\s+)/i, ""); // "1. " or "A) " in front of a corner
    const found = [...text.matchAll(PART)].filter((m) => m[2] !== undefined);
    if (found.length !== 2) throw new Error(`Line ${at}: write one latitude and one longitude.`);
    const v = found.map((m) => {
      const n = parseFloat(m[2].replace("\u2212", "-")), side = (m[1] || m[5] || "").toUpperCase();
      const size = Math.abs(n) + (+m[3] || 0) / 60 + (+m[4] || 0) / 3600, minus = m[2][0] === "-" || m[2][0] === "\u2212" || side === "S" || side === "W";
      return { side, value: minus ? -size : size };
    });
    const swap = /[EW]/.test(v[0].side) || /[NS]/.test(v[1].side);
    const [lat, lon] = swap ? [v[1], v[0]] : v;
    if (/[EW]/.test(lat.side) || /[NS]/.test(lon.side)) throw new Error(`Line ${at}: write one latitude and one longitude.`);
    if (Math.abs(lat.value) > 90) throw new Error(`Line ${at}: ${lat.value} is not a latitude. Latitude comes first.`);
    if (Math.abs(lon.value) > 360) throw new Error(`Line ${at}: ${lon.value} is not a longitude.`);
    return [lon.value, lat.value];
  }

  function polygon(text) {
    const ring = [];
    text.split(/\r?\n|;/).forEach((line, i) => {
      if (!line.trim()) return;
      const c = corner(line, i + 1);
      // Across the date line, stay on the side of the corner before: 179, -179 becomes 179, 181.
      if (ring.length) c[0] += 360 * Math.round((ring[ring.length - 1][0] - c[0]) / 360);
      ring.push(c);
    });
    const [a, z] = [ring[0], ring[ring.length - 1]];
    if (ring.length > 3 && a[0] === z[0] && a[1] === z[1]) ring.pop();
    if (ring.length < 3) throw new Error("An area needs at least three corners, one per line.");
    return { type: "Polygon", coordinates: [[...ring, ring[0]]] };
  }

  return { polygon };
})();
if (typeof module !== "undefined") module.exports = Corners;
