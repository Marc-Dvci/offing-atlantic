// One canvas stretched over the map, painted from gridded values. Rows follow the Mercator projection.
class Field {
  constructor(map, id, before) {
    this.map = map; this.id = id; this.before = before;
    this.canvas = document.createElement("canvas");
    this.busy = false; this.next = null; // one picture loads at a time, and only the newest of the others is kept
    const done = (e) => { if (e.sourceId === id && (e.type === "error" || e.sourceDataType === "metadata")) { this.busy = false; if (this.next) this.put(...this.next); } };
    map.on("sourcedata", done); map.on("error", done);
  }
  static merc(lat) { return Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)); }
  static lat(m) { return (360 / Math.PI) * (Math.atan(Math.exp(m)) - Math.PI / 4); }

  // extent: [west, south, east, north]; color(lon, lat) returns [r, g, b, a] or null
  paint(extent, width, color) {
    const [w, s, e, n] = extent;
    const top = Field.merc(n), bottom = Field.merc(s);
    const height = Math.round((width * (top - bottom)) / (((e - w) * Math.PI) / 180));
    const c = this.canvas;
    if (c.width !== width || c.height !== height) { c.width = width; c.height = height; }
    const ctx = c.getContext("2d"), img = ctx.createImageData(width, height), px = img.data;
    for (let j = 0, k = 0; j < height; j++) {
      const lat = Field.lat(top - ((j + 0.5) / height) * (top - bottom));
      for (let i = 0; i < width; i++, k += 4) {
        const rgba = color(w + ((i + 0.5) / width) * (e - w), lat);
        if (rgba) { px[k] = rgba[0]; px[k + 1] = rgba[1]; px[k + 2] = rgba[2]; px[k + 3] = rgba[3]; }
      }
    }
    ctx.putImageData(img, 0, 0);
    const coords = [[w, n], [e, n], [e, s], [w, s]];
    this.put(c.toDataURL(), coords);
    this.show(true);
  }

  put(url, coords) {
    if (this.busy) { this.next = [url, coords]; return; }
    this.busy = true; this.next = null;
    const src = this.map.getSource(this.id);
    if (src) src.updateImage({ url, coordinates: coords });
    else {
      this.map.addSource(this.id, { type: "image", url, coordinates: coords });
      this.map.addLayer({ id: this.id, type: "raster", source: this.id, paint: { "raster-fade-duration": 0, "raster-opacity": 0.9 } }, this.before);
    }
  }
  show(on) { if (this.map.getLayer(this.id)) this.map.setLayoutProperty(this.id, "visibility", on ? "visible" : "none"); }
}
