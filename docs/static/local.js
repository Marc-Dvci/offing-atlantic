// Answers without a server. Those of the eight protected areas are files; the others come from the engine of Offing, which runs in this browser (engine.js).
const Local = (() => {
  const FILES = { "/api/areas": "data/areas.json", "/api/validation": "data/validation.json" };
  const STARTING = "Starting the engine in your browser. The first answer takes a few seconds…";
  const waiting = new Map();
  let worker = null, ready = false, count = 0, starts = 0;

  function warm() { // fetch and start the engine before it is needed
    if (worker) return;
    worker = new Worker("static/engine.js");
    starts += 1;
    worker.onmessage = ({ data }) => {
      if (data.ready) { ready = true; starts = 0; return; }
      if (data.failed) { again(data.failed); return; }
      const w = waiting.get(data.id);
      waiting.delete(data.id);
      if (data.ok !== undefined) w.resolve(data.ok); else w.reject(new Error(data.detail));
    };
    worker.onerror = (e) => again(e.message);
    for (const w of waiting.values()) worker.postMessage(w.request); // questions asked before a new start
  }

  function again(why) { // the engine did not start, or stopped: try up to three times, then say so
    worker.terminate(); worker = null; ready = false;
    if (starts < 3) { setTimeout(warm, 1000 * starts); return; }
    console.error(why);
    starts = 0;
    for (const w of waiting.values()) w.reject(new Error("The engine could not start in this browser. Check the connection and try again."));
    waiting.clear();
  }

  async function file(path) {
    const r = await fetch(path);
    if (!r.ok) throw new Error("A file of this page did not come. Try again.");
    return r.json();
  }

  async function ask(url, options) {
    const [path, query] = url.split("?"), known = path.match(/^\/api\/area\/([\w-]+)$/);
    if (FILES[path]) return file(FILES[path]);
    if (known) return file(`data/areas/${known[1]}.json`);
    if (!ready) hint(STARTING);
    const id = ++count, request = { id, kind: path.slice("/api/".length), body: options ? options.body : JSON.stringify(Object.fromEntries(new URLSearchParams(query))) };
    try {
      return await new Promise((resolve, reject) => {
        waiting.set(id, { resolve, reject, request });
        if (worker) worker.postMessage(request); else warm();
      });
    } finally {
      if (document.getElementById("hint").textContent === STARTING) hint("");
    }
  }
  return { ask, warm, isReady: () => ready };
})();
