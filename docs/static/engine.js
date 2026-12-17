// The engine of Offing in a worker: Python compiled for the browser (Pyodide), the same code as the worldwide application, and the files of data/.
importScripts("../runtime/pyodide.js");

const at = (path) => new URL(`../${path}`, self.location).href;
const CODE = ["__init__.py", "config.py", "flags.py", "geo.py", "habitat.py", "region.py", "world_engine.py", "world_prepare.py", "data/areas.geojson"];
const DATA = ["region.json", "base.zip", "starts_surface.npz", "starts_deep.npz"];

async function bytes(path, tries = 3) { // a file that does not come is asked for again
  try {
    const r = await fetch(at(path));
    if (!r.ok) throw new Error(`${path} did not come (${r.status})`);
    return new Uint8Array(await r.arrayBuffer());
  } catch (e) {
    if (tries <= 1) throw e;
    await new Promise((done) => setTimeout(done, 700));
    return bytes(path, tries - 1);
  }
}

const engine = (async () => {
  const files = Promise.all([...CODE.map(async (f) => [`/engine/offing/${f}`, await bytes(`engine/offing/${f}`)]), ...DATA.map(async (f) => [`/files/${f}`, await bytes(`data/${f}`)])]);
  files.catch(() => {}); // reported by the await below
  const py = await loadPyodide({ indexURL: at("runtime/") });
  const quiet = { messageCallback: () => {} };
  await py.loadPackage(["numpy", "scipy", "pandas", "shapely", "pyproj"], quiet);
  for (const folder of ["/engine/offing/data", "/files/drift", "/data"]) py.FS.mkdirTree(folder);
  for (const [path, data] of await files) py.FS.writeFile(path, data);
  py.runPython("import sys\nsys.path.insert(0, '/engine')\nfrom offing.region import Site\nsite = Site('/files')");
  const site = py.globals.get("site");
  return { call: (step, kind, body) => JSON.parse(site.call(step, kind, body)), save: (path, data) => py.FS.writeFile(`/files/${path}`, data) };
})();
engine.then(() => postMessage({ ready: true }), (e) => postMessage({ failed: String(e) })); // local.js starts another worker

async function answer({ id, kind, body }) {
  try {
    const e = await engine, need = e.call("needs", kind, body);
    if (need.detail) return { id, detail: need.detail };
    await Promise.all(need.ok.map(async (path) => e.save(path, await bytes(`data/${path}`))));
    return { id, ...e.call("answer", kind, body) };
  } catch (why) {
    console.error(why);
    return { id, detail: "The answer could not be computed in this browser. Reload the page, or try another browser." };
  }
}

let last = Promise.resolve(); // one request at a time
onmessage = ({ data }) => { last = last.then(() => engine).then(() => answer(data)).then((a) => postMessage(a), () => {}); };
