/* global importScripts, loadPyodide */

const PYODIDE_BASE = "https://cdn.jsdelivr.net/pyodide/v0.27.5/full/";
const BUNDLE_VER = "20261223b";

const PACKAGE_FILES = [
  "__init__.py",
  "cpio.py",
  "jsonutil.py",
  "oracle.py",
  "oracle_matrix.py",
  "parsers.py",
  "scene.py",
];

let pyodide = null;
let readyPromise = null;

function postStatus(phase, detail) {
  self.postMessage({ type: "status", phase, detail });
}

async function ensureReady() {
  if (readyPromise) {
    return readyPromise;
  }
  readyPromise = (async () => {
    postStatus("loading_runtime", "Loading Python WebAssembly runtime...");
    importScripts(`${PYODIDE_BASE}pyodide.js`);
    pyodide = await loadPyodide({ indexURL: PYODIDE_BASE });

    postStatus("loading_modules", "Mounting hou-scene-inspector parser...");
    pyodide.FS.mkdirTree("/app/hou_scene_inspector");

    const fetchPromises = PACKAGE_FILES.map(async (filename) => {
      const resp = await fetch(`py/hou_scene_inspector/${filename}?v=${BUNDLE_VER}`, { cache: "no-store" });
      if (!resp.ok) {
        throw new Error(`Failed to fetch ${filename} (${resp.status})`);
      }
      const code = await resp.text();
      pyodide.FS.writeFile(`/app/hou_scene_inspector/${filename}`, code);
    });

    const bridgePromise = (async () => {
      const resp = await fetch(`py/web_bridge.py?v=${BUNDLE_VER}`, { cache: "no-store" });
      if (!resp.ok) {
        throw new Error(`Failed to fetch web_bridge.py (${resp.status})`);
      }
      const code = await resp.text();
      pyodide.FS.writeFile("/app/web_bridge.py", code);
    })();

    await Promise.all([...fetchPromises, bridgePromise]);

    pyodide.runPython(`
import sys
if "/app" not in sys.path:
    sys.path.insert(0, "/app")
import web_bridge
`);

    postStatus("ready", "Ready — 100% local in browser");
    return pyodide;
  })();

  return readyPromise;
}

self.onmessage = async (event) => {
  const { id, action, payload } = event.data;
  try {
    const py = await ensureReady();

    if (action === "init") {
      self.postMessage({ id, ok: true, data: { ready: true } });
      return;
    }

    if (action === "loadHip") {
      const { slot, filename, buffer } = payload;
      const bytes = new Uint8Array(buffer);
      const bridge = py.globals.get("web_bridge");
      const rawJson = bridge.load_hip_bytes(slot, filename, bytes);
      const data = JSON.parse(rawJson);
      self.postMessage({ id, ok: true, data });
      return;
    }

    if (action === "getRecord") {
      const { slot, recordName } = payload;
      const bridge = py.globals.get("web_bridge");
      const rawJson = bridge.get_record_content(slot, recordName);
      const data = JSON.parse(rawJson);
      self.postMessage({ id, ok: true, data });
      return;
    }

    if (action === "diffScenes") {
      const { leftSlot = "primary", rightSlot = "compare" } = payload || {};
      const bridge = py.globals.get("web_bridge");
      const rawJson = bridge.diff_loaded_scenes(leftSlot, rightSlot);
      const data = JSON.parse(rawJson);
      self.postMessage({ id, ok: true, data });
      return;
    }

    if (action === "swapSlots") {
      const { leftSlot = "primary", rightSlot = "compare" } = payload || {};
      const bridge = py.globals.get("web_bridge");
      const rawJson = bridge.swap_loaded_slots(leftSlot, rightSlot);
      const data = JSON.parse(rawJson);
      self.postMessage({ id, ok: true, data });
      return;
    }

    throw new Error(`Unknown worker action: ${action}`);
  } catch (err) {
    self.postMessage({
      id,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    });
  }
};
