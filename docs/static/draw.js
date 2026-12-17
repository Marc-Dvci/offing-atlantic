// Draw a polygon, or move the corners of an existing one. No dependency.
class Draw {
  constructor(map) {
    this.map = map; this.mode = null; this.ring = []; this.hover = null; this.drag = null;
    map.addSource("draft", { type: "geojson", data: Draw.fc([]) });
    map.addLayer({ id: "draft-fill", type: "fill", source: "draft", filter: ["==", "$type", "Polygon"], paint: { "fill-color": "#ffffff", "fill-opacity": 0.08 } });
    map.addLayer({ id: "draft-line", type: "line", source: "draft", filter: ["!=", "$type", "Point"], paint: { "line-color": "#ffffff", "line-width": 2 } });
    map.addLayer({ id: "draft-mid", type: "circle", source: "draft", filter: ["==", "kind", "mid"], paint: { "circle-radius": 4, "circle-color": "#9fb6c8", "circle-opacity": 0.8 } });
    map.addLayer({ id: "draft-pt", type: "circle", source: "draft", filter: ["==", "kind", "corner"], paint: { "circle-radius": 6.5, "circle-color": "#ffffff", "circle-stroke-color": "#061420", "circle-stroke-width": 2 } });
    map.on("click", (e) => this.click(e));
    map.on("dblclick", (e) => { if (this.mode === "draw") { e.preventDefault(); this.close(); } });
    map.on("mousemove", (e) => this.moveTo(e));
    map.on("mousedown", (e) => this.grab(e));
    map.on("mouseup", () => { if (this.drag !== null) { this.drag = null; map.dragPan.enable(); } });
    document.addEventListener("keydown", (e) => {
      if (this.mode !== "draw") return;
      if (e.key === "Enter") this.close();
      if (e.key === "Backspace") { this.ring.pop(); this.show(); }
    });
  }
  static fc(features) { return { type: "FeatureCollection", features }; }
  start(onChange) { this.mode = "draw"; this.ring = []; this.onChange = onChange; this.map.doubleClickZoom.disable(); this.map.getCanvas().style.cursor = "crosshair"; this.show(); }
  edit(ring, onChange) { this.mode = "edit"; this.ring = Draw.thin(ring); this.onChange = onChange; this.show(); }
  stop() { this.mode = null; this.ring = []; this.drag = null; this.map.doubleClickZoom.enable(); this.map.dragPan.enable(); this.map.getCanvas().style.cursor = ""; this.show(); }
  polygon() { return this.ring.length < 3 ? null : { type: "Polygon", coordinates: [[...this.ring, this.ring[0]].map(([x, y]) => [+x.toFixed(4), +y.toFixed(4)])] }; }
  close() { // the second click of a double click has already added its corner
    const r = this.ring.filter((p, i) => i === 0 || this.px(p, this.ring[i - 1]) > 6);
    if (r.length < 3) return;
    this.ring = r; this.mode = "edit"; this.map.getCanvas().style.cursor = ""; this.show();
  }
  px(a, b) { const p = this.map.project(a), q = this.map.project(b); return Math.hypot(p.x - q.x, p.y - q.y); }
  click(e) {
    if (this.mode !== "draw") return;
    const p = [e.lngLat.lng, e.lngLat.lat];
    if (this.ring.length > 2 && this.px(p, this.ring[0]) < 12) return this.close();
    this.ring.push(p); this.show();
  }
  grab(e) {
    if (this.mode !== "edit") return;
    const hit = this.map.queryRenderedFeatures([[e.point.x - 7, e.point.y - 7], [e.point.x + 7, e.point.y + 7]], { layers: ["draft-pt", "draft-mid"] })[0];
    if (!hit) return;
    e.preventDefault();
    let i = hit.properties.i;
    if (hit.properties.kind === "mid") { this.ring.splice(i + 1, 0, [e.lngLat.lng, e.lngLat.lat]); i += 1; }
    this.drag = i; this.map.dragPan.disable();
  }
  moveTo(e) {
    if (this.mode === "draw") { this.hover = [e.lngLat.lng, e.lngLat.lat]; this.show(); }
    if (this.mode === "edit") {
      if (this.drag !== null) { this.ring[this.drag] = [e.lngLat.lng, e.lngLat.lat]; this.show(); }
      else this.map.getCanvas().style.cursor = this.map.queryRenderedFeatures(e.point, { layers: ["draft-pt", "draft-mid"] }).length ? "grab" : "";
    }
  }
  show() {
    const r = this.ring, f = [];
    if (r.length > 2) f.push({ type: "Feature", properties: {}, geometry: { type: "Polygon", coordinates: [[...r, r[0]]] } });
    if (this.mode === "draw" && r.length && this.hover) f.push({ type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: [...r, this.hover] } });
    r.forEach((p, i) => {
      f.push({ type: "Feature", properties: { kind: "corner", i }, geometry: { type: "Point", coordinates: p } });
      if (this.mode === "edit") { const q = r[(i + 1) % r.length]; f.push({ type: "Feature", properties: { kind: "mid", i }, geometry: { type: "Point", coordinates: [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2] } }); }
    });
    this.map.getSource("draft").setData(Draw.fc(f));
    if (this.onChange) this.onChange(this.mode, r.length);
  }
  // Keep at most `max` corners (Douglas-Peucker with a growing tolerance), so a complex boundary stays editable.
  static thin(ring, max = 24) {
    let r = ring.slice(0, -1);
    const dp = (p, tol) => {
      if (p.length < 3) return p;
      const [a, b] = [p[0], p[p.length - 1]], L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1e-9;
      let k = 0, far = 0;
      for (let i = 1; i < p.length - 1; i++) {
        const d = Math.abs((b[0] - a[0]) * (a[1] - p[i][1]) - (a[0] - p[i][0]) * (b[1] - a[1])) / L;
        if (d > far) { far = d; k = i; }
      }
      return far <= tol ? [a, b] : [...dp(p.slice(0, k + 1), tol).slice(0, -1), ...dp(p.slice(k), tol)];
    };
    for (let tol = 0.01; r.length > max; tol *= 1.6) {
      const half = Math.floor(ring.length / 2);
      r = [...dp(ring.slice(0, half + 1), tol).slice(0, -1), ...dp(ring.slice(half), tol).slice(0, -1)];
    }
    return r.map((p) => [p[0], p[1]]);
  }
}
