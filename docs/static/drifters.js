// Plays computed tracks over the map. Positions are known every 5 days; a smooth curve joins them, one point a day.
class Drifters {
  constructor(map) {
    this.map = map; this.n = 0; this.day = 0; this.last = 0;
    this.canvas = document.createElement("canvas");
    this.canvas.className = "drifters";
    map.getCanvasContainer().appendChild(this.canvas);
    map.on("render", () => { if (this.n) this.paint(); });
  }

  // answer: the reply of /api/tracks; lon0: the side of the globe the visitor looks at; rings: the outer rings of the area
  load(answer, lon0, rings) {
    const raw = Uint8Array.from(atob(answer.tracks), (c) => c.charCodeAt(0)), a = new Int16Array(raw.buffer), [n, m] = answer.shape, days = answer.days;
    this.last = days[m - 1]; this.n = n; this.date = answer.date;
    this.x = new Float32Array(n * (this.last + 1)); this.y = new Float32Array(n * (this.last + 1)); this.inside = new Uint8Array(n * (this.last + 1));
    for (let i = 0; i < n; i++) {
      const lon = [], lat = [];
      for (let j = 0; j < m; j++) {
        const u = a[2 * (i * m + j)], v = a[2 * (i * m + j) + 1];
        if (u === answer.lost) break;
        let x = u * answer.scale;
        x += 360 * Math.round(((j ? lon[j - 1] : lon0) - x) / 360);
        lon.push(x); lat.push(v * answer.scale);
      }
      for (let d = 0, j = 0; d <= this.last; d++) {
        while (j < m - 2 && d > days[j + 1]) j++;
        const k = i * (this.last + 1) + d;
        if (j + 1 >= lon.length) { this.x[k] = NaN; continue; }
        const t = (d - days[j]) / (days[j + 1] - days[j]);
        this.x[k] = Drifters.curve(lon, j, t); this.y[k] = Drifters.curve(lat, j, t);
        this.inside[k] = Drifters.within(this.x[k], this.y[k], rings) ? 1 : 0;
      }
    }
    this.canvas.style.display = "block";
    this.show(0);
  }

  static curve(p, j, t) { // Catmull-Rom through the known positions
    const b = p[j], c = p[j + 1], a = j ? p[j - 1] : 2 * b - c, d = j + 2 < p.length ? p[j + 2] : 2 * c - b;
    return 0.5 * (2 * b + (c - a) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (3 * b - a - 3 * c + d) * t * t * t);
  }

  static within(x, y, rings) {
    let hit = false;
    for (const r of rings) for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      if (r[i][1] > y !== r[j][1] > y && x < ((r[j][0] - r[i][0]) * (y - r[i][1])) / (r[j][1] - r[i][1]) + r[i][0]) hit = !hit;
    }
    return hit;
  }

  box() { // the box that holds the tracks to the end, without the 2% that go furthest on each side
    const cut = (a) => { const v = Array.from(a).filter((q) => !Number.isNaN(q)).sort((p, q) => p - q); return [v[Math.floor(0.02 * v.length)], v[Math.ceil(0.98 * v.length) - 1]]; };
    const [w, e] = cut(this.x), [s, n] = cut(this.y.filter((_, i) => !Number.isNaN(this.x[i])));
    return [[w, s], [e, n]];
  }

  show(day) { this.day = day; this.paint(); }

  paint() {
    const c = this.canvas, dpr = Math.min(window.devicePixelRatio || 1, 2), W = this.map.getCanvas().clientWidth, H = this.map.getCanvas().clientHeight;
    if (c.width !== Math.round(W * dpr) || c.height !== Math.round(H * dpr)) { c.width = Math.round(W * dpr); c.height = Math.round(H * dpr); c.style.width = `${W}px`; c.style.height = `${H}px`; }
    const g = c.getContext("2d");
    g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H);
    if (!this.n) return;
    const L = this.last + 1, at = (i, d) => {
      const lo = Math.floor(d), hi = Math.min(lo + 1, this.last), w = d - lo, k = i * L;
      const x = this.x[k + lo] * (1 - w) + this.x[k + hi] * w;
      return Number.isNaN(x) ? null : this.map.project([x, this.y[k + lo] * (1 - w) + this.y[k + hi] * w]);
    };
    const TAIL = 20, STEPS = 10, seen = []; // days of tail, pieces it is drawn in
    for (let i = 0; i < this.n; i++) {
      const p = [];
      for (let s = 0; s <= STEPS; s++) { const d = this.day - TAIL + (TAIL * s) / STEPS; p.push(d < 0 ? null : at(i, d)); }
      seen.push(p);
    }
    g.lineCap = "round"; g.lineWidth = this.n > 250 ? 1.1 : 1.6; g.strokeStyle = "#dff6f2";
    for (let s = 0; s < STEPS; s++) { // one path per age, so a whole frame takes ten strokes
      g.globalAlpha = 0.55 * ((s + 1) / STEPS) ** 1.6; g.beginPath();
      for (const p of seen) if (p[s] && p[s + 1]) { g.moveTo(p[s].x, p[s].y); g.lineTo(p[s + 1].x, p[s + 1].y); }
      g.stroke();
    }
    g.globalAlpha = 1;
    const r = this.n > 250 ? 2.1 : 3, day = Math.min(Math.round(this.day), this.last);
    for (const [flag, colour] of [[0, "#f2a65a"], [1, "#5fd3c4"]]) {
      g.fillStyle = colour; g.beginPath();
      for (let i = 0; i < this.n; i++) { const q = seen[i][STEPS]; if (q && this.inside[i * L + day] === flag) { g.moveTo(q.x + r, q.y); g.arc(q.x, q.y, r, 0, 2 * Math.PI); } }
      g.fill();
    }
  }

  clear() { this.n = 0; this.paint(); this.canvas.style.display = "none"; } // hidden too: some browsers keep the last frame of an emptied canvas
}
