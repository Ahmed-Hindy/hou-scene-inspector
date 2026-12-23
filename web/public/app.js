const APP_VERSION = "20261223b";
const worker = new Worker(`worker.js?v=${APP_VERSION}`);

const pendingRequests = new Map();
let nextReqId = 1;

const state = {
  samples: [],
  scene: null,
  nodeMap: new Map(),
  selectedNodePath: null,
  currentNetworkPath: "/obj",
  selectedRecordName: null,
  compareScene: null,
  diffResult: null,
  diffMode: "scene",
  diffFilter: "all",
  diffSelectedNode: null,
  diffSelectedRecord: null,
  diffShowUnchangedParms: false,
  diffGraphNetwork: null,
  graphTransform: { x: 40, y: 40, scale: 1 },
  lastLayout: new Map(),
  isDraggingGraph: false,
  dragStart: { x: 0, y: 0 },
  holdingNodeInfo: false,
  lastNodeClickPath: null,
  lastNodeClickTime: 0,
  showEmptyContexts: false,
  inspectorTab: "parms",
  parmShowRaw: new Set(),
};

const els = {
  runtimeDot: document.getElementById("runtime-dot"),
  runtimeStatus: document.getElementById("runtime-status"),
  fileInput: document.getElementById("file-input"),
  compareFileInput: document.getElementById("compare-file-input"),
  btnOpenFile: document.getElementById("btn-open-file"),
  sampleSelect: document.getElementById("sample-select"),
  activeFileLabel: document.getElementById("active-file-label"),
  menuTakeLabel: document.getElementById("menu-take-label"),
  btnExportJson: document.getElementById("btn-export-json"),
  telemetryStrip: document.getElementById("telemetry-strip"),
  pbStart: document.getElementById("pb-start"),
  pbEnd: document.getElementById("pb-end"),
  pbCur: document.getElementById("pb-cur"),
  pbCursor: document.getElementById("pb-cursor"),
  pbTicks: document.getElementById("pb-ticks"),
  pbRulerNumbers: document.getElementById("pb-ruler-numbers"),
  pbFps: document.getElementById("pb-fps"),
  sceneTree: document.getElementById("scene-tree"),
  treeSearch: document.getElementById("tree-search"),
  graphBreadcrumbs: document.getElementById("graph-breadcrumbs"),
  graphCanvasWrap: document.getElementById("graph-canvas-wrap"),
  graphViewport: document.getElementById("graph-viewport"),
  graphEmpty: document.getElementById("graph-empty"),
  networkWatermark: document.getElementById("network-watermark"),
  quickFind: document.getElementById("quick-find"),
  quickFindInput: document.getElementById("quick-find-input"),
  quickFindResults: document.getElementById("quick-find-results"),
  nodeInfoPopover: document.getElementById("node-info-popover"),
  nodeInspector: document.getElementById("node-inspector"),
  parmSearch: document.getElementById("parm-search"),
  channelsContent: document.getElementById("channels-content"),
  channelSearch: document.getElementById("channel-search"),
  channelMeta: document.getElementById("channel-meta"),
  takesContent: document.getElementById("takes-content"),
  recordsTableWrap: document.getElementById("records-table-wrap"),
  recordClassFilter: document.getElementById("record-class-filter"),
  recordSearch: document.getElementById("record-search"),
  recordViewerTitle: document.getElementById("record-viewer-title"),
  recordViewerMeta: document.getElementById("record-viewer-meta"),
  recordViewerBody: document.getElementById("record-viewer-body"),
  diffLeftName: document.getElementById("diff-left-name"),
  diffRightName: document.getElementById("diff-right-name"),
  btnSwapDiff: document.getElementById("btn-swap-diff"),
  btnLoadCompare: document.getElementById("btn-load-compare"),
  compareSampleSelect: document.getElementById("compare-sample-select"),
  diffControlsBar: document.getElementById("diff-controls-bar"),
  diffFilterChips: document.getElementById("diff-filter-chips"),
  diffNoiseWrap: document.getElementById("diff-noise-wrap"),
  diffHideNoise: document.getElementById("diff-hide-noise"),
  diffSearch: document.getElementById("diff-search"),
  diffContent: document.getElementById("diff-content"),
  dropOverlay: document.getElementById("drop-overlay"),
  toast: document.getElementById("toast"),
  countNodes: document.getElementById("count-nodes"),
  countChannels: document.getElementById("count-channels"),
  countTakes: document.getElementById("count-takes"),
  countRecords: document.getElementById("count-records"),
};

worker.onmessage = (event) => {
  const msg = event.data;
  if (msg.type === "status") {
    els.runtimeStatus.textContent = msg.phase === "ready" ? "Ready" : msg.detail;
    els.runtimeDot.classList.toggle("ready", msg.phase === "ready");
    els.runtimeDot.classList.toggle("error", msg.phase === "error");
    return;
  }
  const pending = pendingRequests.get(msg.id);
  if (!pending) return;
  pendingRequests.delete(msg.id);
  if (msg.ok) pending.resolve(msg.data);
  else pending.reject(new Error(msg.error || "Worker error"));
};

function callWorker(action, payload, transferables = []) {
  const id = nextReqId++;
  return new Promise((resolve, reject) => {
    pendingRequests.set(id, { resolve, reject });
    worker.postMessage({ id, action, payload }, transferables);
  });
}

let toastTimer = null;
function showToast(message, isError = false) {
  els.toast.textContent = message;
  els.toast.classList.toggle("error", isError);
  els.toast.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.add("hidden"), 2500);
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function escapeHtml(str) {
  return String(str ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function formatScalar(val) {
  if (val === null || val === undefined) return "null";
  if (typeof val === "object") {
    if ("name" in val && "raw" in val) return `ch("${val.name}")`;
    return JSON.stringify(val);
  }
  return String(val);
}

function formatParmValue(val) {
  if (Array.isArray(val)) return `[${val.map(formatScalar).join(", ")}]`;
  return formatScalar(val);
}

function parentPathOf(path) {
  const parts = path.split("/").filter(Boolean);
  if (parts.length <= 1) return "/" + (parts[0] || "obj");
  return "/" + parts.slice(0, -1).join("/");
}

function networkWatermarkFor(netPath) {
  const parts = netPath.split("/").filter(Boolean);
  const root = (parts[0] || "obj").toLowerCase();
  if (root === "obj") return parts.length > 1 ? "SOP" : "OBJ";
  if (root === "mat" || root === "shop") return "MAT";
  if (root === "out") return "ROP";
  if (root === "stage") return "LOP";
  if (root === "ch") return "CHOP";
  if (root === "img") return "COP";
  if (root === "tasks") return "TOP";
  return root.toUpperCase();
}

function houdiniNodeStyle(nodeType) {
  const t = (nodeType || "").toLowerCase();
  if (t.includes("merge")) return { fill: "#566859", glyph: "MRG", shape: "merge" };
  if (t.includes("null")) return { fill: "#4e5259", glyph: "NUL", shape: "pill" };
  if (t.includes("subnet")) return { fill: "#5d6876", glyph: "SUB", shape: "container" };
  if (t.includes("geo")) return { fill: "#5b6775", glyph: "GEO", shape: "container" };
  if (t.includes("xform") || t.includes("transform")) return { fill: "#605c6d", glyph: "XFM", shape: "rect" };
  if (t.includes("shader") || t.includes("mat")) return { fill: "#6a5970", glyph: "MAT", shape: "rect" };
  if (t.includes("rop") || t.includes("geometry") || t.includes("output")) return { fill: "#705757", glyph: "ROP", shape: "rect" };
  if (t.includes("box")) return { fill: "#5f5f5f", glyph: "BOX", shape: "rect" };
  const abbrev = (nodeType || "OP").replace(/[^a-z0-9]/gi, "").slice(0, 3).toUpperCase() || "OP";
  return { fill: "#5f5f5f", glyph: abbrev, shape: "rect" };
}

async function initSamples() {
  try {
    const resp = await fetch("samples/manifest.json");
    if (!resp.ok) return;
    state.samples = await resp.json();
    const options = state.samples
      .map(
        (s) =>
          `<option value="${escapeHtml(s.url)}" data-filename="${escapeHtml(s.filename)}">${escapeHtml(s.label)}</option>`
      )
      .join("");
    els.sampleSelect.innerHTML = `<option value="">Samples…</option>${options}`;
    els.compareSampleSelect.innerHTML = `<option value="">Compare with sample…</option>${options}`;
  } catch (err) {
    console.warn("Could not load sample manifest:", err);
  }
}

async function loadHipFromBuffer(slot, filename, arrayBuffer, { silent = false } = {}) {
  try {
    const data = await callWorker(
      "loadHip",
      { slot, filename, buffer: arrayBuffer },
      [arrayBuffer]
    );
    if (slot === "primary") {
      applyPrimaryScene(data);
      if (!silent) showToast(`Opened ${data.filename}`);
    } else {
      state.compareScene = data;
      els.diffRightName.textContent = `${data.filename} (${formatBytes(data.file_size)})`;
      await runDiff();
    }
  } catch (err) {
    showToast(`Failed to parse ${filename}: ${err.message}`, true);
  }
}

async function loadSample(slot, url, filename, opts = {}) {
  try {
    const resp = await fetch(url);
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const buffer = await resp.arrayBuffer();
    await loadHipFromBuffer(slot, filename, buffer, opts);
  } catch (err) {
    showToast(`Failed to load sample: ${err.message}`, true);
  }
}

function renderPlaybar(scene) {
  const [start, end] = scene.frame_range || [1, 240];
  const cur = scene.current_frame ?? start;
  const fps = scene.fps ?? 24;

  els.pbStart.textContent = String(start);
  els.pbEnd.textContent = String(end);
  els.pbCur.textContent = String(cur);
  els.pbFps.textContent = `${fps} fps`;

  const span = Math.max(end - start, 1);
  const pct = Math.min(95, Math.max(0, ((cur - start) / span) * 100));
  els.pbCursor.style.left = `${pct}%`;

  // Render Houdini-style frame ruler numbers along the playbar (e.g. 20, 40, 60, ...)
  const step = span <= 60 ? 10 : span <= 250 ? 20 : span <= 600 ? 50 : 100;
  const labels = [];
  for (let f = Math.ceil(start / step) * step; f < end; f += step) {
    const lp = ((f - start) / span) * 100;
    if (lp > 4 && lp < 96) {
      labels.push(`<span class="pb-frame-label" style="left:${lp}%">${f}</span>`);
    }
  }
  els.pbRulerNumbers.innerHTML = labels.join("");

  // Green keyframe ticks from .chn records
  const keyPositions = new Set();
  for (const ch of scene.channels || []) {
    if (!ch.is_keyframed) continue;
    let t = start;
    for (const seg of ch.channel?.segments || []) {
      keyPositions.add(Math.round(t));
      if (typeof seg.length === "number") t += seg.length * fps;
    }
  }
  const tickHtml = [...keyPositions]
    .filter((f) => f >= start && f <= end)
    .slice(0, 80)
    .map((f) => {
      const kp = ((f - start) / span) * 100;
      return `<span class="pb-key-tick" style="left:${kp}%" title="Keyframe ~f${f}"></span>`;
    })
    .join("");
  els.pbTicks.innerHTML = tickHtml;

  els.menuTakeLabel.textContent = `Take: ${scene.active_take || "Main"}`;
  els.telemetryStrip.textContent = [
    scene.houdini_version ? `Houdini ${scene.houdini_version}` : null,
    scene.save_platform || null,
    scene.save_time || null,
  ]
    .filter(Boolean)
    .join("  ·  ");
}

function applyPrimaryScene(scene) {
  state.scene = scene;
  state.nodeMap = new Map(scene.nodes.map((n) => [n.path, n]));
  state.selectedRecordName = null;
  state.diffResult = null;
  state.inspectorTab = "parms";
  state.parmShowRaw.clear();
  hideNodeInfoPopover();

  els.btnExportJson.disabled = false;
  els.activeFileLabel.textContent = `${scene.filename} (${formatBytes(scene.file_size)})`;
  els.countNodes.textContent = String(scene.nodes.length);
  els.countChannels.textContent = String(scene.channels.length);
  els.countTakes.textContent = String(scene.takes.length);
  els.countRecords.textContent = String(scene.record_entries.length);
  els.diffLeftName.textContent = `${scene.filename} (${formatBytes(scene.file_size)})`;

  renderPlaybar(scene);
  renderTree();

  const contexts = Object.keys(scene.tree || {});
  const firstNode = scene.nodes[0];
  if (firstNode) {
    const container = scene.nodes.find((n) => n.children && n.children.length > 0);
    state.currentNetworkPath = container ? container.path : parentPathOf(firstNode.path);
    const firstChildPath = container
      ? `${container.path}/${container.children[0]}`
      : firstNode.path;
    selectNode(state.nodeMap.has(firstChildPath) ? firstChildPath : firstNode.path, {
      keepNetwork: true,
      autoFit: true,
    });
  } else {
    state.currentNetworkPath = contexts[0] ? `/${contexts[0]}` : "/obj";
    state.selectedNodePath = null;
    renderGraph();
    renderInspector();
  }

  renderChannels();
  renderTakes();
  renderRecordsTable();

  if (state.compareScene) runDiff();
}

// Tree View
function renderTree() {
  if (!state.scene) return;
  const query = els.treeSearch.value.trim().toLowerCase();
  const tree = state.scene.tree || {};
  const allContexts = Object.keys(tree).sort();
  const populated = allContexts.filter((ctx) => (tree[ctx] || []).length > 0);
  const empty = allContexts.filter((ctx) => (tree[ctx] || []).length === 0);
  const visible = state.showEmptyContexts || query ? [...populated, ...empty] : populated;

  const html = visible
    .map((ctx) => {
      const nodes = tree[ctx] || [];
      const rows = renderTreeNodes(nodes, 0, query);
      if (query && !rows) return "";
      return `
        <div class="tree-ctx" data-network="/${escapeHtml(ctx)}">
          <span>/${escapeHtml(ctx)}</span>
          <span class="tree-ctx-count">${nodes.length}</span>
        </div>
        ${rows}
      `;
    })
    .join("");

  const emptyToggle =
    !query && empty.length > 0
      ? `<button type="button" class="tree-empty-toggle" id="btn-toggle-empty-ctx">${
          state.showEmptyContexts
            ? `Hide empty contexts (${empty.length})`
            : `Show empty contexts (${empty.length})`
        }</button>`
      : "";

  els.sceneTree.innerHTML =
    (html || `<div class="empty-msg">No matching nodes.</div>`) + emptyToggle;
}

function renderTreeNodes(nodes, depth, query) {
  let out = "";
  for (const node of nodes) {
    const childHtml = renderTreeNodes(node.children || [], depth + 1, query);
    const matchesSelf =
      !query ||
      node.path.toLowerCase().includes(query) ||
      (node.node_type || "").toLowerCase().includes(query);
    if (!matchesSelf && !childHtml) continue;

    const selected = node.path === state.selectedNodePath ? "selected" : "";
    const flags = node.flags || {};
    const dots = [
      flags.display ? `<i class="fdot fdot-display" title="Display"></i>` : "",
      flags.bypass ? `<i class="fdot fdot-bypass" title="Bypass"></i>` : "",
      node.channel_count > 0 ? `<i class="fdot fdot-chan" title="Channels"></i>` : "",
    ].join("");

    out += `
      <div class="tree-row ${selected}" data-node-path="${escapeHtml(node.path)}" style="padding-left: ${10 + depth * 13}px">
        <span class="tree-name">${escapeHtml(node.name)}</span>
        <span class="tree-flags">${dots}</span>
        ${node.node_type ? `<span class="tree-type">${escapeHtml(node.node_type)}</span>` : ""}
      </div>
      ${childHtml}
    `;
  }
  return out;
}

function selectNode(path, { keepNetwork = false, autoFit = null } = {}) {
  state.selectedNodePath = path;
  state.inspectorTab = "parms";
  if (!keepNetwork) {
    const parent = parentPathOf(path);
    if (parent !== state.currentNetworkPath) {
      state.currentNetworkPath = parent;
    }
  }
  renderTree();
  renderGraph({ autoFit: autoFit !== null ? autoFit : !keepNetwork });
  renderInspector();
}

function enterNodeNetwork(nodePath) {
  const node = state.nodeMap.get(nodePath);
  if (node && node.children && node.children.length > 0) {
    window.getSelection()?.removeAllRanges();
    state.currentNetworkPath = node.path;
    const firstChild = `${node.path}/${node.children[0]}`;
    if (state.nodeMap.has(firstChild)) {
      selectNode(firstChild, { keepNetwork: true, autoFit: true });
    } else {
      renderGraph({ autoFit: true });
    }
  }
}

// Network View
function getNodesInNetwork(networkPath) {
  if (!state.scene) return [];
  const norm = networkPath.replace(/\/+$/, "");
  return state.scene.nodes.filter((n) => parentPathOf(n.path) === norm);
}

function renderBreadcrumbs() {
  const parts = state.currentNetworkPath.split("/").filter(Boolean);
  let accum = "";
  const crumbs = parts.map((part, idx) => {
    accum += "/" + part;
    const active = idx === parts.length - 1 ? "active" : "";
    const label = idx === 0 ? `/${part}` : part;
    return `<button type="button" class="crumb ${active}" data-network="${escapeHtml(accum)}">${escapeHtml(label)}</button>`;
  });
  els.graphBreadcrumbs.innerHTML = crumbs.join(`<span class="crumb-sep">▸</span>`);
  els.networkWatermark.textContent = networkWatermarkFor(state.currentNetworkPath);
}

function renderGraph({ autoFit = true } = {}) {
  renderBreadcrumbs();
  const nodes = getNodesInNetwork(state.currentNetworkPath);
  if (!nodes.length) {
    els.graphViewport.innerHTML = "";
    state.lastLayout = new Map();
    els.graphEmpty.classList.remove("hidden");
    return;
  }
  els.graphEmpty.classList.add("hidden");

  const TILE_W = 96;
  const TILE_H = 26;
  const SCALE_X = 118;
  const SCALE_Y = 92;

  const layout = new Map();
  let fallbackIdx = 0;
  for (const node of nodes) {
    const pos = node.definition?.position;
    let gx, gy;
    if (Array.isArray(pos) && pos.length >= 2) {
      gx = pos[0] * SCALE_X;
      gy = -pos[1] * SCALE_Y;
    } else {
      gx = (fallbackIdx % 3) * (TILE_W + 115);
      gy = Math.floor(fallbackIdx / 3) * (TILE_H + 64);
      fallbackIdx++;
    }
    layout.set(node.path, { x: gx, y: gy, node, w: TILE_W, h: TILE_H });
  }
  state.lastLayout = layout;

  const edges = (state.scene.connections || []).filter(
    (c) => layout.has(c.source_path) && layout.has(c.destination_path)
  );

  const incomingByDst = new Map();
  for (const e of edges) {
    const list = incomingByDst.get(e.destination_path) || [];
    list.push(e);
    incomingByDst.set(e.destination_path, list);
  }

  const edgeSvg = edges
    .map((e) => {
      const src = layout.get(e.source_path);
      const dst = layout.get(e.destination_path);
      const dstEdges = incomingByDst.get(e.destination_path) || [e];
      const idx = Math.max(0, dstEdges.indexOf(e));
      const count = dstEdges.length;

      const x1 = src.x + TILE_W / 2;
      const y1 = src.y + TILE_H + 4;
      const spreadX =
        count > 1
          ? dst.x + 20 + ((TILE_W - 40) * idx) / (count - 1)
          : dst.x + TILE_W / 2;
      const y2 = dst.y - 4;
      const midY = (y1 + y2) / 2;
      const hi =
        e.source_path === state.selectedNodePath || e.destination_path === state.selectedNodePath
          ? "highlighted"
          : "";
      return `<path class="hou-wire ${hi}" d="M ${x1} ${y1} C ${x1} ${midY}, ${spreadX} ${midY}, ${spreadX} ${y2}" />`;
    })
    .join("");

  const nodeSvg = nodes
    .map((node) => {
      const { x, y } = layout.get(node.path);
      const sel = node.path === state.selectedNodePath ? "selected" : "";
      const flags = node.definition?.flags || {};
      const style = houdiniNodeStyle(node.node_type);
      const hasChildren = (node.children || []).length > 0;
      const subLabel = hasChildren
        ? `${node.node_type || "net"} · ${node.children.length}`
        : node.node_type || "";

      const rx = style.shape === "pill" ? 13 : 2;
      const incoming = incomingByDst.get(node.path) || [];

      const topPortsSvg =
        style.shape === "merge" || incoming.length > 1
          ? `<rect x="16" y="-6" width="${TILE_W - 32}" height="5" rx="2.5" class="hou-node-port" />`
          : `<circle class="hou-node-port" cx="${TILE_W / 2}" cy="-4" r="3" />`;

      // Houdini left flag segments (Bypass yellow / Lock red) + divider lines
      const leftBypass = flags.bypass
        ? `<rect x="1" y="1" width="12" height="${TILE_H - 2}" rx="1" fill="#e5b82e" />`
        : `<rect x="1" y="1" width="12" height="${TILE_H - 2}" rx="1" fill="rgba(0,0,0,0.22)" />`;
      const leftLock = flags.locked || flags.hard_locked
        ? `<rect x="14" y="1" width="9" height="${TILE_H - 2}" fill="#cf4a46" />`
        : "";

      // Houdini right flag segments (Template pink / Display blue / Render purple)
      const rightTemplate = flags.template
        ? `<rect x="${TILE_W - 24}" y="1" width="9" height="${TILE_H - 2}" fill="#d465a8" />`
        : "";
      const rightDisplay = flags.display
        ? `<rect x="${TILE_W - 14}" y="1" width="13" height="${TILE_H - 2}" rx="1" fill="#2e93e6" />`
        : flags.render
          ? `<rect x="${TILE_W - 14}" y="1" width="13" height="${TILE_H - 2}" rx="1" fill="#8f62cc" />`
          : `<rect x="${TILE_W - 14}" y="1" width="13" height="${TILE_H - 2}" rx="1" fill="rgba(0,0,0,0.22)" />`;

      const dividers = `
        <line x1="13.5" y1="1" x2="13.5" y2="${TILE_H - 1}" stroke="#202020" stroke-width="1" />
        <line x1="${TILE_W - 14.5}" y1="1" x2="${TILE_W - 14.5}" y2="${TILE_H - 1}" stroke="#202020" stroke-width="1" />
      `;

      const containerFrame =
        style.shape === "container"
          ? `<rect x="16" y="3" width="${TILE_W - 32}" height="${TILE_H - 6}" rx="1" fill="none" stroke="rgba(255,255,255,0.16)" stroke-width="1" />`
          : "";

      const selRing = sel
        ? `<rect class="hou-node-ring" x="-2.5" y="-2.5" width="${TILE_W + 5}" height="${TILE_H + 5}" rx="${rx + 1}" />`
        : "";

      return `
        <g class="hou-node ${sel}" data-node-path="${escapeHtml(node.path)}" transform="translate(${x}, ${y})">
          ${topPortsSvg}
          <circle class="hou-node-port" cx="${TILE_W / 2}" cy="${TILE_H + 4}" r="3" />
          <rect class="hou-node-tile" width="${TILE_W}" height="${TILE_H}" rx="${rx}" fill="${style.fill}" />
          ${leftBypass}
          ${leftLock}
          ${rightTemplate}
          ${rightDisplay}
          ${dividers}
          ${containerFrame}
          <text x="${TILE_W / 2}" y="16.5" class="hou-node-glyph">${escapeHtml(style.glyph)}</text>
          ${selRing}
          <text x="${TILE_W + 9}" y="12" class="hou-node-label">${escapeHtml(node.name)}</text>
          ${subLabel ? `<text x="${TILE_W + 9}" y="23" class="hou-node-sub">${escapeHtml(subLabel)}</text>` : ""}
        </g>
      `;
    })
    .join("");

  els.graphViewport.innerHTML = `<g>${edgeSvg}</g><g>${nodeSvg}</g>`;

  if (autoFit) fitGraphToView(layout, TILE_W + 90, TILE_H);
  else applyGraphTransform();
}

function fitGraphToView(layout, nodeW, nodeH) {
  if (!layout || layout.size === 0) return;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const { x, y } of layout.values()) {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x + nodeW);
    maxY = Math.max(maxY, y + nodeH);
  }
  const rect = els.graphCanvasWrap.getBoundingClientRect();
  const w = Math.max(rect.width, 320);
  const h = Math.max(rect.height, 240);
  const pad = 54;
  const cw = Math.max(maxX - minX, 1);
  const ch = Math.max(maxY - minY, 1);
  const scale = Math.min(1.25, Math.max(0.4, Math.min((w - pad * 2) / cw, (h - pad * 2) / ch)));
  state.graphTransform = {
    x: (w - cw * scale) / 2 - minX * scale,
    y: (h - ch * scale) / 2 - minY * scale,
    scale,
  };
  applyGraphTransform();
}

function frameSelectedNode() {
  const item = state.lastLayout.get(state.selectedNodePath);
  if (!item) return;
  const rect = els.graphCanvasWrap.getBoundingClientRect();
  const scale = Math.max(state.graphTransform.scale, 1.05);
  state.graphTransform = {
    x: rect.width / 2 - (item.x + item.w / 2) * scale,
    y: rect.height / 2 - (item.y + item.h / 2) * scale,
    scale,
  };
  applyGraphTransform();
}

function applyGraphTransform() {
  const { x, y, scale } = state.graphTransform;
  els.graphViewport.setAttribute("transform", `translate(${x}, ${y}) scale(${scale})`);
}

function zoomAroundPoint(clientX, clientY, factor) {
  const rect = els.graphCanvasWrap.getBoundingClientRect();
  const mx = clientX - rect.left;
  const my = clientY - rect.top;
  const prev = state.graphTransform.scale;
  const next = Math.min(2.6, Math.max(0.25, prev * factor));
  const ratio = next / prev;
  state.graphTransform.x = mx - (mx - state.graphTransform.x) * ratio;
  state.graphTransform.y = my - (my - state.graphTransform.y) * ratio;
  state.graphTransform.scale = next;
  applyGraphTransform();
}

// Houdini MMB Hold Node Info Window (positioned near cursor, closes on mouseup unless pinned)
function showNodeInfoPopover(nodePath, { clientX = null, clientY = null, pinned = false } = {}) {
  const node = state.nodeMap.get(nodePath);
  if (!node) return;
  const inputs = (state.scene.connections || []).filter((c) => c.destination_path === node.path);
  const outputs = (state.scene.connections || []).filter((c) => c.source_path === node.path);
  const binBytes = Object.values(node.binary_records || {}).reduce((acc, b) => acc + (b.size || 0), 0);

  state.holdingNodeInfo = !pinned;
  els.nodeInfoPopover.innerHTML = `
    <div class="nip-head">
      <span>${escapeHtml(node.name)} (${escapeHtml(node.node_type || "node")})</span>
      ${pinned ? `<button type="button" class="nip-close" id="btn-close-nip" title="Close">×</button>` : `<span style="font-weight:400;color:#888">MMB</span>`}
    </div>
    <div class="nip-row"><span>Path</span><strong>${escapeHtml(node.path)}</strong></div>
    <div class="nip-row"><span>Inputs</span><strong>${inputs.length ? inputs.map((c) => c.source_path.split("/").pop()).join(", ") : "None"}</strong></div>
    <div class="nip-row"><span>Outputs</span><strong>${outputs.length ? outputs.map((c) => c.destination_path.split("/").pop()).join(", ") : "None"}</strong></div>
    <div class="nip-row"><span>Parameters</span><strong>${Object.keys(node.parms || {}).length}</strong></div>
    <div class="nip-row"><span>Channels</span><strong>${Object.keys(node.channels || {}).length}</strong></div>
    <div class="nip-row"><span>Children</span><strong>${(node.children || []).length}</strong></div>
    <div class="nip-row"><span>Binary Data</span><strong>${binBytes ? formatBytes(binBytes) : "None"}</strong></div>
  `;

  const rect = els.graphCanvasWrap.getBoundingClientRect();
  if (clientX !== null && clientY !== null) {
    const popW = 276;
    const popH = 190;
    const left = Math.min(Math.max(8, clientX - rect.left + 14), Math.max(8, rect.width - popW - 8));
    const top = Math.min(Math.max(8, clientY - rect.top + 14), Math.max(8, rect.height - popH - 8));
    els.nodeInfoPopover.style.left = `${left}px`;
    els.nodeInfoPopover.style.top = `${top}px`;
    els.nodeInfoPopover.style.right = "auto";
  } else {
    els.nodeInfoPopover.style.left = "auto";
    els.nodeInfoPopover.style.right = "10px";
    els.nodeInfoPopover.style.top = "10px";
  }

  els.nodeInfoPopover.classList.remove("hidden");
  const closeBtn = document.getElementById("btn-close-nip");
  if (closeBtn) closeBtn.addEventListener("click", hideNodeInfoPopover);
}

function hideNodeInfoPopover() {
  state.holdingNodeInfo = false;
  els.nodeInfoPopover.classList.add("hidden");
}

function renderChannelSparkline(links) {
  const vals = [];
  for (const l of links) {
    for (const seg of l.channel?.segments || []) {
      for (const v of seg.values || []) {
        if (typeof v === "number" && Number.isFinite(v)) vals.push(v);
      }
    }
  }
  if (vals.length < 2) return "";
  const min = Math.min(...vals);
  const max = Math.max(...vals);
  const span = max - min || 1;
  const pts = vals
    .map((v, i) => {
      const px = (i / (vals.length - 1)) * 196 + 2;
      const py = 18 - ((v - min) / span) * 14;
      return `${px.toFixed(1)},${py.toFixed(1)}`;
    })
    .join(" ");
  return `<svg class="sparkline-svg" viewBox="0 0 200 22" preserveAspectRatio="none"><polyline fill="none" stroke="#8ce3ad" stroke-width="1.5" points="${pts}" /></svg>`;
}

// Houdini 21.0 Parameter Pane
function renderInspector() {
  const node = state.nodeMap.get(state.selectedNodePath);
  if (!node) {
    els.nodeInspector.innerHTML = `<div class="empty-msg">Select a node to inspect parameters.</div>`;
    return;
  }

  const query = els.parmSearch.value.trim().toLowerCase();
  const flags = node.definition?.flags || {};
  const posText = Array.isArray(node.definition?.position)
    ? `(${node.definition.position.map((v) => Number(v).toFixed(2)).join(", ")})`
    : "";

  const flagDots = [
    flags.display ? `<span class="pflag"><i style="background:var(--hou-display)"></i>Display</span>` : "",
    flags.render ? `<span class="pflag"><i style="background:var(--hou-render)"></i>Render</span>` : "",
    flags.bypass ? `<span class="pflag"><i style="background:var(--hou-bypass)"></i>Bypass</span>` : "",
    flags.template ? `<span class="pflag"><i style="background:var(--hou-template)"></i>Template</span>` : "",
    flags.locked || flags.hard_locked ? `<span class="pflag"><i style="background:var(--hou-lock)"></i>Locked</span>` : "",
  ]
    .filter(Boolean)
    .join("");

  const parmCount = Object.keys(node.parms || {}).length;
  const spareCount = (node.spareparm_templates || []).length;
  const userCount = Object.keys(node.userdata || {}).length;
  const binCount = Object.keys(node.binary_records || {}).length;

  const folderTabs = [
    { id: "parms", label: `Parameters (${parmCount})` },
    ...(spareCount ? [{ id: "spare", label: `Spare (${spareCount})` }] : []),
    ...(userCount ? [{ id: "userdata", label: `Userdata (${userCount})` }] : []),
    ...(binCount ? [{ id: "binary", label: `Binary (${binCount})` }] : []),
  ];

  if (!folderTabs.some((t) => t.id === state.inspectorTab)) {
    state.inspectorTab = "parms";
  }

  const tabsHtml = folderTabs
    .map(
      (t) =>
        `<button type="button" class="parm-folder-tab ${t.id === state.inspectorTab ? "active" : ""}" data-insp-tab="${t.id}">${escapeHtml(t.label)}</button>`
    )
    .join("");

  let bodyHtml = "";
  if (state.inspectorTab === "parms") {
    const drivenByParm = new Map();
    for (const link of node.driven_parms || []) {
      const list = drivenByParm.get(link.parm_name) || [];
      list.push(link);
      drivenByParm.set(link.parm_name, list);
    }

    const parmEntries = Object.entries(node.parms || {}).filter(
      ([name, parm]) =>
        !query ||
        name.toLowerCase().includes(query) ||
        formatParmValue(parm.value).toLowerCase().includes(query)
    );

    bodyHtml = parmEntries.length
      ? `<div class="parm-form">${parmEntries
          .map(([name, parm]) => {
            const links = drivenByParm.get(name) || [];
            const exprs = links
              .flatMap((l) => (l.channel?.segments || []).map((seg) => seg.expression).filter(Boolean))
              .filter((v, i, arr) => arr.indexOf(v) === i);
            const showRaw = state.parmShowRaw.has(`${node.path}:${name}`);

            let fieldHtml = "";
            const isBoolToggle =
              !parm.is_driven &&
              (parm.value === "on" ||
                parm.value === "off" ||
                typeof parm.value === "boolean");

            if (isBoolToggle) {
              const checked = parm.value === "on" || parm.value === true;
              fieldHtml = `
                <div class="hou-checkbox-wrap">
                  <span class="hou-checkbox ${checked ? "checked" : ""}">${checked ? "✓" : ""}</span>
                  <span class="hou-checkbox-text">${checked ? "on" : "off"}</span>
                </div>
              `;
            } else if (parm.is_driven && exprs.length && !showRaw) {
              fieldHtml = `<div class="parm-box" data-toggle-parm="${escapeHtml(name)}" title="Click to toggle expression / channel ref">${escapeHtml(exprs.join(" | "))}</div>`;
            } else if (Array.isArray(parm.value) && parm.value.length > 0 && parm.value.length <= 4) {
              fieldHtml = `<div class="parm-tuple" style="grid-template-columns: repeat(${parm.value.length}, minmax(0, 1fr))">${parm.value
                .map(
                  (v) =>
                    `<div class="parm-box" ${parm.is_driven ? `data-toggle-parm="${escapeHtml(name)}" title="Click to toggle expression"` : ""}>${escapeHtml(formatScalar(v))}</div>`
                )
                .join("")}</div>`;
            } else {
              fieldHtml = `<div class="parm-box" ${parm.is_driven ? `data-toggle-parm="${escapeHtml(name)}" title="Click to toggle expression"` : ""}>${escapeHtml(formatParmValue(parm.value))}</div>`;
            }

            const sparkHtml = parm.is_driven ? renderChannelSparkline(links) : "";

            return `
              <div class="parm-item ${parm.is_driven ? "driven" : ""}">
                <div class="parm-label" ${parm.is_driven ? `data-toggle-parm="${escapeHtml(name)}" title="Click to toggle expression / value"` : `title="${escapeHtml(name)}"`}>${escapeHtml(name)}</div>
                <div class="parm-fields">
                  ${fieldHtml}
                  ${sparkHtml}
                </div>
              </div>
            `;
          })
          .join("")}</div>`
      : `<div class="empty-msg">No parameters${query ? " match filter" : " on this node"}.</div>`;
  } else if (state.inspectorTab === "spare") {
    const grouped = new Map();
    for (const t of node.spareparm_templates || []) {
      const folder = t.folder_label || "Root";
      const list = grouped.get(folder) || [];
      list.push(t);
      grouped.set(folder, list);
    }
    bodyHtml = `<div class="parm-form">${[...grouped.entries()]
      .map(
        ([folder, items]) => `
        <div class="parm-group-title">${escapeHtml(folder)}</div>
        ${items
          .map(
            (t) => `
          <div class="parm-item">
            <div class="parm-label" title="${escapeHtml(t.name)}">${escapeHtml(t.name)}</div>
            <div class="parm-fields">
              <div class="parm-box">${escapeHtml(t.type_name || "baseparm")}${t.label ? ` · "${escapeHtml(t.label)}"` : ""}</div>
            </div>
          </div>
        `
          )
          .join("")}
      `
      )
      .join("")}</div>`;
  } else if (state.inspectorTab === "userdata") {
    bodyHtml = `<div class="parm-form">${Object.entries(node.userdata || {})
      .map(
        ([k, v]) => `
        <div class="parm-item">
          <div class="parm-label" title="${escapeHtml(k)}">${escapeHtml(k)}</div>
          <div class="parm-fields">
            <div class="parm-box">${escapeHtml(formatParmValue(v))}</div>
          </div>
        </div>
      `
      )
      .join("")}</div>`;
  } else if (state.inspectorTab === "binary") {
    bodyHtml = `<div class="parm-form">${Object.values(node.binary_records || {})
      .map(
        (b) => `
        <div class="parm-item">
          <div class="parm-label">${escapeHtml(b.semantic_name)}</div>
          <div class="parm-fields">
            <div class="parm-box">${formatBytes(b.size)} · sha256:${escapeHtml(b.sha256.slice(0, 14))}</div>
            <div class="parm-expr-line">${escapeHtml(b.preview_hex)}</div>
          </div>
        </div>
      `
      )
      .join("")}</div>`;
  }

  const diveBtn =
    node.children && node.children.length > 0
      ? `<button type="button" class="hou-btn-sm" id="btn-dive-node" style="margin-top:6px">Enter (${node.children.length}) ▸</button>`
      : "";

  els.nodeInspector.innerHTML = `
    <div class="parm-node-header">
      <div class="parm-node-top">
        <span class="parm-node-name" title="${escapeHtml(node.path)}">${escapeHtml(node.path)}</span>
        ${node.node_type ? `<span class="parm-node-type">${escapeHtml(node.node_type)}</span>` : ""}
        <button type="button" class="hou-btn-sm" id="btn-node-info" title="Node Info (or hold MMB on node)">i</button>
      </div>
      <div class="parm-node-subbar">
        <span class="parm-flag-dots">${flagDots || "<span>No flags</span>"}</span>
        <span>${escapeHtml(posText)}</span>
      </div>
      ${diveBtn}
    </div>
    <div class="parm-folder-bar">${tabsHtml}</div>
    ${bodyHtml}
  `;

  const diveEl = document.getElementById("btn-dive-node");
  if (diveEl) diveEl.addEventListener("click", () => enterNodeNetwork(node.path));
  const infoEl = document.getElementById("btn-node-info");
  if (infoEl) infoEl.addEventListener("click", () => showNodeInfoPopover(node.path, { pinned: true }));
}

// Channels / Takes / Records / Diff
function renderChannels() {
  if (!state.scene) return;
  const query = els.channelSearch.value.trim().toLowerCase();
  const rows = (state.scene.channels || []).filter((c) => {
    if (!query) return true;
    const exprText = (c.channel?.segments || []).map((s) => s.expression || "").join(" ");
    return (
      c.node_path.toLowerCase().includes(query) ||
      c.channel_name.toLowerCase().includes(query) ||
      exprText.toLowerCase().includes(query)
    );
  });

  els.channelMeta.textContent = `${rows.length} / ${state.scene.channels.length}`;
  if (!rows.length) {
    els.channelsContent.innerHTML = `<div class="empty-msg">No channels in this scene.</div>`;
    return;
  }

  els.channelsContent.innerHTML = `
    <table class="data-table">
      <thead>
        <tr>
          <th>Node</th>
          <th>Channel</th>
          <th>Kind</th>
          <th>Segs</th>
          <th>Drives</th>
          <th>Expression</th>
        </tr>
      </thead>
      <tbody>
        ${rows
          .map((c) => {
            const tags = [
              c.is_keyframed ? `<span class="tag tag-accent">keyframed</span>` : "",
              c.is_expression ? `<span class="tag tag-chan">expr</span>` : "",
            ].join(" ");
            const drives = (c.driven_parms || [])
              .map((d) => `${d.parm_name}[${d.component_index}]`)
              .join(", ");
            const exprs = (c.channel?.segments || [])
              .map((s) => s.expression)
              .filter(Boolean)
              .join("; ");
            return `
              <tr class="clickable" data-jump-node="${escapeHtml(c.node_path)}">
                <td class="mono">${escapeHtml(c.node_path)}</td>
                <td class="mono">${escapeHtml(c.channel_name)}</td>
                <td>${tags || `<span class="tag">static</span>`}</td>
                <td class="mono">${c.segments}</td>
                <td class="mono">${escapeHtml(drives || "—")}</td>
                <td class="mono" style="color:var(--hou-chan-text)">${escapeHtml(exprs || "—")}</td>
              </tr>
            `;
          })
          .join("")}
      </tbody>
    </table>
  `;
}

function renderTakes() {
  if (!state.scene) return;
  const takes = state.scene.takes || [];
  if (!takes.length) {
    els.takesContent.innerHTML = `<div class="empty-msg">No takes in this scene.</div>`;
    return;
  }
  els.takesContent.innerHTML = takes
    .map(
      (t) => `
      <div class="take-block">
        <div class="take-head">
          <strong style="color:var(--hou-yellow)">${escapeHtml(t.name)}</strong>
          <span style="color:var(--hou-text-dim)">${t.child_count} child(ren) · ${(t.overrides || []).length} override(s)</span>
        </div>
        ${
          t.overrides && t.overrides.length
            ? `<div class="parm-form">${t.overrides
                .map(
                  (o) => `
                <div class="parm-item">
                  <div class="parm-label" title="${escapeHtml(o.path)}">${escapeHtml(o.path)} · ${escapeHtml(o.parm)}</div>
                  <div class="parm-fields">
                    <div class="parm-box">${escapeHtml(
                      Object.entries(o.parms || {})
                        .map(([k, v]) => `${k} = ${formatParmValue(v.value)}`)
                        .join(", ") || "—"
                    )}</div>
                  </div>
                </div>
              `
                )
                .join("")}</div>`
            : `<div class="empty-msg" style="padding:8px 12px">No overrides.</div>`
        }
      </div>
    `
    )
    .join("");
}

function renderRecordsTable() {
  if (!state.scene) return;
  const query = els.recordSearch.value.trim().toLowerCase();
  const cls = els.recordClassFilter.value;
  const entries = (state.scene.record_entries || []).filter((e) => {
    if (cls !== "all" && e.classification !== cls) return false;
    if (query && !e.name.toLowerCase().includes(query)) return false;
    return true;
  });

  els.recordsTableWrap.innerHTML = `
    <table class="data-table">
      <thead>
        <tr>
          <th>Offset</th>
          <th>Size</th>
          <th>Type</th>
          <th>Record</th>
        </tr>
      </thead>
      <tbody>
        ${entries
          .map(
            (e) => `
          <tr class="clickable ${e.name === state.selectedRecordName ? "selected" : ""}" data-record-name="${escapeHtml(e.name)}">
            <td class="mono" style="color:var(--hou-text-muted)">0x${e.header_offset.toString(16).padStart(6, "0")}</td>
            <td class="mono">${formatBytes(e.size)}</td>
            <td><span class="tag">${escapeHtml(e.classification)}</span></td>
            <td class="mono">${escapeHtml(e.name)}</td>
          </tr>
        `
          )
          .join("")}
      </tbody>
    </table>
  `;
}

async function openRecordPayload(recordName) {
  state.selectedRecordName = recordName;
  renderRecordsTable();
  els.recordViewerTitle.textContent = recordName;
  els.recordViewerMeta.textContent = "Loading…";
  try {
    const rec = await callWorker("getRecord", { slot: "primary", recordName });
    if (rec.error) throw new Error(rec.error);
    els.recordViewerMeta.textContent = `${formatBytes(rec.size)} · ${rec.classification} · sha256:${rec.sha256.slice(0, 12)}`;
    if (rec.is_text) {
      els.recordViewerBody.innerHTML = `<pre class="code-block">${escapeHtml(rec.text || "(empty)")}</pre>`;
    } else {
      const note = rec.truncated ? "\n\n… (hex preview truncated at 4 KB)" : "";
      els.recordViewerBody.innerHTML = `<pre class="code-block">${escapeHtml(rec.hex_dump + note)}</pre>`;
    }
  } catch (err) {
    els.recordViewerBody.innerHTML = `<div class="empty-msg">Error: ${escapeHtml(err.message)}</div>`;
  }
}

async function runDiff() {
  try {
    const diff = await callWorker("diffScenes", { leftSlot: "primary", rightSlot: "compare" });
    if (diff.error) throw new Error(diff.error);
    state.diffResult = diff;
    state.diffSelectedNode = null;
    state.diffSelectedRecord = null;
    state.diffGraphNetwork = null;
    els.btnSwapDiff.disabled = false;
    els.diffControlsBar.classList.remove("hidden");
    els.diffLeftName.textContent = diff.left_filename || els.diffLeftName.textContent;
    els.diffRightName.textContent = diff.right_filename || els.diffRightName.textContent;
    renderDiff();
  } catch (err) {
    showToast(`Diff failed: ${err.message}`, true);
  }
}

function allChangedDiffNodes(d) {
  return [...d.nodes.modified, ...d.nodes.added, ...d.nodes.removed];
}

function renderDiffControls() {
  const d = state.diffResult;
  if (!d) return;

  document.querySelectorAll(".diff-mode-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.diffMode === state.diffMode);
  });

  els.diffNoiseWrap.classList.toggle("hidden", state.diffMode !== "cpio");
  els.diffFilterChips.classList.toggle("hidden", state.diffMode !== "scene");

  if (state.diffMode === "scene") {
    const total = d.nodes.added.length + d.nodes.removed.length + d.nodes.modified.length;
    const chips = [
      ["all", `All (${total})`],
      ["modified", `~ Mod (${d.nodes.modified.length})`],
      ["added", `+ Add (${d.nodes.added.length})`],
      ["removed", `− Del (${d.nodes.removed.length})`],
    ];
    els.diffFilterChips.innerHTML = chips
      .map(
        ([id, label]) =>
          `<button type="button" class="diff-chip ${state.diffFilter === id ? "active" : ""}" data-diff-filter="${id}">${escapeHtml(label)}</button>`
      )
      .join("");
  }
}

function renderValueCell(val, otherVal, side) {
  if (val === undefined || val === null) {
    return `<span style="color:var(--hou-text-muted)">—</span>`;
  }
  if (Array.isArray(val) && Array.isArray(otherVal) && val.length === otherVal.length && val.length <= 4) {
    const cls = side === "left" ? "changed-del" : "changed-add";
    return `<span class="sbs-tuple">${val
      .map((v, i) => {
        const diff = JSON.stringify(v) !== JSON.stringify(otherVal[i]);
        return `<span class="sbs-comp ${diff ? cls : ""}">${escapeHtml(formatScalar(v))}</span>`;
      })
      .join("")}</span>`;
  }
  return escapeHtml(formatParmValue(val));
}

function renderSceneDiffView() {
  const d = state.diffResult;
  const query = els.diffSearch.value.trim().toLowerCase();

  let list = allChangedDiffNodes(d);
  if (state.diffFilter !== "all") {
    list = list.filter((n) => n.status === state.diffFilter);
  }
  if (query) {
    list = list.filter(
      (n) =>
        n.path.toLowerCase().includes(query) ||
        (n.node_type || "").toLowerCase().includes(query)
    );
  }

  if (!list.some((n) => n.path === state.diffSelectedNode)) {
    state.diffSelectedNode = list[0]?.path || null;
  }

  // Group left tree by parent network
  const groups = new Map();
  for (const n of list) {
    const parent = n.parent || "/";
    const arr = groups.get(parent) || [];
    arr.push(n);
    groups.set(parent, arr);
  }

  const listHtml = list.length
    ? [...groups.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(
          ([parent, nodes]) => `
          <div class="diff-group-hdr">${escapeHtml(parent)}</div>
          ${nodes
            .map((n) => {
              const badgeCls =
                n.status === "added"
                  ? "diff-badge-add"
                  : n.status === "removed"
                    ? "diff-badge-del"
                    : "diff-badge-mod";
              const letter = n.status === "added" ? "A" : n.status === "removed" ? "D" : "M";
              const sel = n.path === state.diffSelectedNode ? "selected" : "";
              const count = n.change_count ? `<span style="margin-left:auto;color:var(--hou-text-muted)">${n.change_count}</span>` : `<span style="margin-left:auto;color:var(--hou-text-muted)">${escapeHtml(n.node_type || "")}</span>`;
              return `
                <button type="button" class="diff-node-item ${sel}" data-diff-node="${escapeHtml(n.path)}">
                  <span class="diff-badge ${badgeCls}">${letter}</span>
                  <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(n.name)}</span>
                  ${count}
                </button>
              `;
            })
            .join("")}
        `
        )
        .join("")
    : `<div class="empty-msg">No node changes match this filter.</div>`;

  const selected = list.find((n) => n.path === state.diffSelectedNode);
  let detailHtml = `<div class="empty-msg">Select a changed node on the left to inspect its side-by-side diff.</div>`;

  if (selected) {
    const statusLabel =
      selected.status === "added"
        ? `<span class="tag tag-add">Added in B</span>`
        : selected.status === "removed"
          ? `<span class="tag tag-del">Removed from A</span>`
          : `<span class="tag tag-accent">Modified (${selected.change_count})</span>`;

    const sections = [];

    if (selected.status === "modified") {
      // Flags & Wiring
      const fwRows = [];
      for (const f of selected.flag_changes || []) {
        fwRows.push(
          `<tr><td>flag: ${escapeHtml(f.flag)}</td><td class="sbs-cell-del">${f.left ? "on" : "off"}</td><td class="sbs-cell-add">${f.right ? "on" : "off"}</td></tr>`
        );
      }
      for (const w of selected.wire_changes || []) {
        if (w.kind === "added") {
          fwRows.push(
            `<tr><td>input[${w.input_index}]</td><td style="color:var(--hou-text-muted)">—</td><td class="sbs-cell-add">+ ${escapeHtml(w.source)}</td></tr>`
          );
        } else {
          fwRows.push(
            `<tr><td>input[${w.input_index}]</td><td class="sbs-cell-del">− ${escapeHtml(w.source)}</td><td style="color:var(--hou-text-muted)">—</td></tr>`
          );
        }
      }
      if (fwRows.length) {
        sections.push(`
          <div>
            <div class="diff-sub-title">Flags &amp; Wiring</div>
            <table class="sbs-table">
              <thead><tr><th style="width:28%">Property</th><th style="width:36%">File A</th><th style="width:36%">File B</th></tr></thead>
              <tbody>${fwRows.join("")}</tbody>
            </table>
          </div>
        `);
      }

      // Channels / Expressions
      if ((selected.channel_changes || []).length) {
        const chRows = selected.channel_changes
          .map((c) => {
            const lText = c.left ? `${(c.left.expressions || []).join("; ") || `${c.left.segments} seg(s)`}` : "—";
            const rText = c.right ? `${(c.right.expressions || []).join("; ") || `${c.right.segments} seg(s)`}` : "—";
            return `<tr><td>${escapeHtml(c.name)}</td><td class="sbs-cell-del">${escapeHtml(lText)}</td><td class="sbs-cell-add">${escapeHtml(rText)}</td></tr>`;
          })
          .join("");
        sections.push(`
          <div>
            <div class="diff-sub-title">Channels &amp; Expressions</div>
            <table class="sbs-table">
              <thead><tr><th style="width:28%">Channel</th><th style="width:36%">File A</th><th style="width:36%">File B</th></tr></thead>
              <tbody>${chRows}</tbody>
            </table>
          </div>
        `);
      }

      // Parameters
      const parmRows = (selected.parm_changes || []).map(
        (p) => `
        <tr>
          <td>${escapeHtml(p.name)}</td>
          <td class="sbs-cell-del">${renderValueCell(p.left, p.right, "left")}</td>
          <td class="sbs-cell-add">${renderValueCell(p.right, p.left, "right")}</td>
        </tr>
      `
      );
      if (state.diffShowUnchangedParms) {
        for (const u of selected.unchanged_parms || []) {
          const val = escapeHtml(formatParmValue(u.value));
          parmRows.push(
            `<tr style="opacity:0.55"><td>${escapeHtml(u.name)}</td><td>${val}</td><td>${val}</td></tr>`
          );
        }
      }
      const unchCount = (selected.unchanged_parms || []).length;
      sections.push(`
        <div>
          <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:5px">
            <span class="diff-sub-title" style="margin:0">Parameters (${(selected.parm_changes || []).length} changed)</span>
            ${unchCount ? `<button type="button" class="hou-btn-sm" id="btn-toggle-unchanged-parms">${state.diffShowUnchangedParms ? "Hide" : "Show"} ${unchCount} unchanged</button>` : ""}
          </div>
          ${
            parmRows.length
              ? `<table class="sbs-table">
                  <thead><tr><th style="width:28%">Parameter</th><th style="width:36%">File A</th><th style="width:36%">File B</th></tr></thead>
                  <tbody>${parmRows.join("")}</tbody>
                </table>`
              : `<div class="empty-msg" style="padding:8px">No parameter differences on this node.</div>`
          }
        </div>
      `);
    } else {
      // Added or Removed node: show its parameters on the relevant side
      const entries = Object.entries(selected.parms || {});
      const isAdd = selected.status === "added";
      sections.push(`
        <div>
          <div class="diff-sub-title">Parameters (${entries.length})</div>
          ${
            entries.length
              ? `<table class="sbs-table">
                  <thead><tr><th style="width:28%">Parameter</th><th style="width:36%">File A</th><th style="width:36%">File B</th></tr></thead>
                  <tbody>${entries
                    .map(
                      ([k, v]) => `
                    <tr>
                      <td>${escapeHtml(k)}</td>
                      <td class="${isAdd ? "" : "sbs-cell-del"}">${isAdd ? "—" : escapeHtml(formatParmValue(v))}</td>
                      <td class="${isAdd ? "sbs-cell-add" : ""}">${isAdd ? escapeHtml(formatParmValue(v)) : "—"}</td>
                    </tr>
                  `
                    )
                    .join("")}</tbody>
                </table>`
              : `<div class="empty-msg" style="padding:8px">No authored parameters.</div>`
          }
        </div>
      `);
    }

    detailHtml = `
      <div class="diff-detail-head">
        <div>
          <span class="mono" style="font-weight:600">${escapeHtml(selected.path)}</span>
          <span class="mono" style="color:var(--hou-text-dim);margin-left:8px">${escapeHtml(selected.node_type || "")}</span>
        </div>
        ${statusLabel}
      </div>
      <div class="diff-detail-body">${sections.join("")}</div>
    `;
  }

  els.diffContent.innerHTML = `
    <div class="diff-master-detail">
      <div class="diff-list-pane">${listHtml}</div>
      <div class="diff-detail-pane">${detailHtml}</div>
    </div>
  `;
}

function renderGraphDiffView() {
  const d = state.diffResult;
  const allNodes = [...d.nodes.added, ...d.nodes.removed, ...d.nodes.modified, ...d.nodes.unchanged];
  const networks = [...new Set(allNodes.map((n) => n.parent || "/"))].sort();

  if (!state.diffGraphNetwork || !networks.includes(state.diffGraphNetwork)) {
    // Prefer a network that actually has changes
    const changedNet = allChangedDiffNodes(d)[0]?.parent;
    state.diffGraphNetwork = changedNet || networks[0] || "/obj";
  }

  const netNodes = allNodes.filter((n) => (n.parent || "/") === state.diffGraphNetwork);
  const TILE_W = 96;
  const TILE_H = 26;
  const SCALE_X = 118;
  const SCALE_Y = 92;

  const layout = new Map();
  let fb = 0;
  for (const n of netNodes) {
    let gx, gy;
    if (Array.isArray(n.position) && n.position.length >= 2) {
      gx = n.position[0] * SCALE_X;
      gy = -n.position[1] * SCALE_Y;
    } else {
      gx = (fb % 3) * (TILE_W + 115);
      gy = Math.floor(fb / 3) * (TILE_H + 64);
      fb++;
    }
    layout.set(n.path, { x: gx, y: gy, node: n });
  }

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const { x, y } of layout.values()) {
    minX = Math.min(minX, x - 20);
    minY = Math.min(minY, y - 20);
    maxX = Math.max(maxX, x + TILE_W + 100);
    maxY = Math.max(maxY, y + TILE_H + 30);
  }
  if (!Number.isFinite(minX)) {
    minX = 0; minY = 0; maxX = 400; maxY = 260;
  }
  const vbW = Math.max(maxX - minX, 320);
  const vbH = Math.max(maxY - minY, 220);

  const edgeSvg = (d.edges || [])
    .filter((e) => layout.has(e.source_path) && layout.has(e.destination_path))
    .map((e) => {
      const s = layout.get(e.source_path);
      const t = layout.get(e.destination_path);
      const x1 = s.x + TILE_W / 2;
      const y1 = s.y + TILE_H + 4;
      const x2 = t.x + TILE_W / 2;
      const y2 = t.y - 4;
      const midY = (y1 + y2) / 2;
      const cls =
        e.status === "added"
          ? "diff-wire-add"
          : e.status === "removed"
            ? "diff-wire-del"
            : "diff-wire-same";
      return `<path class="${cls}" d="M ${x1} ${y1} C ${x1} ${midY}, ${x2} ${midY}, ${x2} ${y2}" />`;
    })
    .join("");

  const nodeSvg = netNodes
    .map((n) => {
      const { x, y } = layout.get(n.path);
      const st = houdiniNodeStyle(n.node_type);
      const outlineCls =
        n.status === "added"
          ? "diff-node-add"
          : n.status === "removed"
            ? "diff-node-del"
            : n.status === "modified"
              ? "diff-node-mod"
              : "";
      const dimCls = n.status === "unchanged" ? "diff-node-same" : "";
      const badge =
        n.status === "added" ? "+ " : n.status === "removed" ? "− " : n.status === "modified" ? "~ " : "";
      return `
        <g class="hou-node ${dimCls}" data-graph-diff-node="${escapeHtml(n.path)}" transform="translate(${x}, ${y})">
          <rect width="${TILE_W}" height="${TILE_H}" rx="2" fill="${st.fill}" class="${outlineCls}" />
          <text x="${TILE_W / 2}" y="16.5" class="hou-node-glyph">${escapeHtml(st.glyph)}</text>
          <text x="${TILE_W + 9}" y="12" class="hou-node-label">${escapeHtml(badge + n.name)}</text>
          <text x="${TILE_W + 9}" y="23" class="hou-node-sub">${escapeHtml(n.node_type || "")}</text>
        </g>
      `;
    })
    .join("");

  els.diffContent.innerHTML = `
    <div class="graph-diff-wrap">
      <div class="graph-diff-bar">
        <div class="bar-controls">
          <span class="menu-label">Network:</span>
          <select id="diff-graph-net-select" class="hou-select compact">
            ${networks.map((net) => `<option value="${escapeHtml(net)}" ${net === state.diffGraphNetwork ? "selected" : ""}>${escapeHtml(net)}</option>`).join("")}
          </select>
        </div>
        <div class="graph-diff-legend">
          <span class="dl-add">■ Added</span>
          <span class="dl-del">┄ Removed</span>
          <span style="color:var(--hou-yellow)">■ Modified</span>
          <span>Click a changed node to inspect</span>
        </div>
      </div>
      <div class="graph-diff-canvas">
        <svg class="network-svg" viewBox="${minX} ${minY} ${vbW} ${vbH}" xmlns="http://www.w3.org/2000/svg">
          <g>${edgeSvg}</g>
          <g>${nodeSvg}</g>
        </svg>
      </div>
    </div>
  `;
}

function renderCpioDiffView() {
  const d = state.diffResult;
  const hideNoise = els.diffHideNoise.checked;
  const query = els.diffSearch.value.trim().toLowerCase();

  let records = d.records.changed || [];
  const noiseCount = records.filter((r) => r.is_noise).length;
  if (hideNoise) records = records.filter((r) => !r.is_noise);
  if (query) records = records.filter((r) => r.name.toLowerCase().includes(query));

  if (!records.some((r) => r.name === state.diffSelectedRecord)) {
    state.diffSelectedRecord = records[0]?.name || null;
  }

  const listHtml = `
    ${hideNoise && noiseCount ? `<div class="diff-group-hdr">${noiseCount} save-noise record(s) hidden</div>` : ""}
    ${
      records.length
        ? records
            .map((r) => {
              const sel = r.name === state.diffSelectedRecord ? "selected" : "";
              const delta = `${r.size_delta >= 0 ? "+" : ""}${r.size_delta} B`;
              return `
                <button type="button" class="diff-node-item ${sel}" data-diff-rec="${escapeHtml(r.name)}">
                  <span class="diff-badge diff-badge-mod">M</span>
                  <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(r.name)}</span>
                  <span style="margin-left:auto;color:var(--hou-text-muted)">${delta}</span>
                </button>
              `;
            })
            .join("")
        : `<div class="empty-msg">No non-noise shared CPIO records changed.</div>`
    }
    ${
      (d.records.added || []).length
        ? `<div class="diff-group-hdr">Added Records (${d.records.added.length})</div>` +
          d.records.added
            .slice(0, 40)
            .map((name) => `<div class="diff-node-item"><span class="diff-badge diff-badge-add">A</span><span>${escapeHtml(name)}</span></div>`)
            .join("")
        : ""
    }
    ${
      (d.records.removed || []).length
        ? `<div class="diff-group-hdr">Removed Records (${d.records.removed.length})</div>` +
          d.records.removed
            .slice(0, 40)
            .map((name) => `<div class="diff-node-item"><span class="diff-badge diff-badge-del">D</span><span>${escapeHtml(name)}</span></div>`)
            .join("")
        : ""
    }
  `;

  const rec = records.find((r) => r.name === state.diffSelectedRecord);
  let detailHtml = `<div class="empty-msg">Select a modified CPIO record to view its side-by-side diff.</div>`;
  if (rec) {
    if (rec.side_by_side && rec.side_by_side.length) {
      const rowsHtml = rec.side_by_side
        .map((row) => {
          if (row.kind === "skip") {
            return `<tr class="sbs-row-skip"><td colspan="4">${escapeHtml(row.left)}</td></tr>`;
          }
          return `
            <tr class="sbs-row-${row.kind}">
              <td class="sbs-lno">${row.left_no ?? ""}</td>
              <td style="width:48%">${escapeHtml(row.left)}</td>
              <td class="sbs-lno">${row.right_no ?? ""}</td>
              <td style="width:48%">${escapeHtml(row.right)}</td>
            </tr>
          `;
        })
        .join("");
      detailHtml = `
        <div class="diff-detail-head">
          <span class="mono" style="font-weight:600">${escapeHtml(rec.name)}</span>
          <span class="mono" style="color:var(--hou-text-dim)">${formatBytes(rec.left_size)} → ${formatBytes(rec.right_size)}</span>
        </div>
        <div class="pane-scroll">
          <table class="sbs-code-table"><tbody>${rowsHtml}</tbody></table>
        </div>
      `;
    } else {
      detailHtml = `
        <div class="diff-detail-head">
          <span class="mono" style="font-weight:600">${escapeHtml(rec.name)}</span>
          <span class="mono" style="color:var(--hou-text-dim)">${formatBytes(rec.left_size)} → ${formatBytes(rec.right_size)}</span>
        </div>
        <div class="empty-msg">Binary payload changed (${escapeHtml(rec.left_classification)} → ${escapeHtml(rec.right_classification)}).</div>
      `;
    }
  }

  els.diffContent.innerHTML = `
    <div class="diff-master-detail">
      <div class="diff-list-pane">${listHtml}</div>
      <div class="diff-detail-pane">${detailHtml}</div>
    </div>
  `;
}

function renderDiff() {
  if (!state.diffResult) return;
  renderDiffControls();
  if (state.diffMode === "scene") renderSceneDiffView();
  else if (state.diffMode === "graph") renderGraphDiffView();
  else renderCpioDiffView();
}

function switchTab(tabName) {
  document.querySelectorAll(".center-tab-bar .hou-tab").forEach((btn) => {
    const active = btn.dataset.tab === tabName;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-selected", String(active));
  });
  document.querySelectorAll(".tab-panel").forEach((panel) => {
    panel.classList.toggle("active", panel.id === `tab-${tabName}`);
  });
  if (tabName === "scene" && state.scene) renderGraph({ autoFit: false });
}

function openQuickFind() {
  if (!state.scene) return;
  switchTab("scene");
  els.quickFind.classList.remove("hidden");
  els.quickFindInput.value = "";
  renderQuickFindResults("");
  els.quickFindInput.focus();
}

function closeQuickFind() {
  els.quickFind.classList.add("hidden");
}

function renderQuickFindResults(query) {
  const q = query.trim().toLowerCase();
  const matches = (state.scene?.nodes || [])
    .filter(
      (n) =>
        !q ||
        n.path.toLowerCase().includes(q) ||
        (n.node_type || "").toLowerCase().includes(q)
    )
    .slice(0, 14);
  els.quickFindResults.innerHTML = matches.length
    ? matches
        .map(
          (n, idx) => `
        <button type="button" class="qf-item ${idx === 0 ? "active" : ""}" data-qf-path="${escapeHtml(n.path)}">
          <span>${escapeHtml(n.path)}</span>
          <span style="color:var(--hou-text-muted)">${escapeHtml(n.node_type || "")}</span>
        </button>
      `
        )
        .join("")
    : `<div class="empty-msg" style="padding:8px">No matching nodes.</div>`;
}

function initSplitters() {
  const root = document.documentElement;
  let activeSplitter = null;

  function startDrag(which, el) {
    activeSplitter = { which, el };
    el.classList.add("active");
    document.body.style.cursor = "col-resize";
  }

  document.getElementById("splitter-left").addEventListener("mousedown", (e) => {
    e.preventDefault();
    startDrag("left", e.currentTarget);
  });
  document.getElementById("splitter-right").addEventListener("mousedown", (e) => {
    e.preventDefault();
    startDrag("right", e.currentTarget);
  });

  window.addEventListener("mousemove", (e) => {
    if (!activeSplitter) return;
    if (activeSplitter.which === "left") {
      const w = Math.min(440, Math.max(170, e.clientX - 4));
      root.style.setProperty("--tree-w", `${w}px`);
    } else {
      const w = Math.min(580, Math.max(260, window.innerWidth - e.clientX - 4));
      root.style.setProperty("--parms-w", `${w}px`);
    }
  });

  window.addEventListener("mouseup", () => {
    if (!activeSplitter) return;
    activeSplitter.el.classList.remove("active");
    activeSplitter = null;
    document.body.style.cursor = "";
  });
}

function goUpNetwork() {
  const parts = state.currentNetworkPath.split("/").filter(Boolean);
  if (parts.length <= 1) return;
  state.currentNetworkPath = "/" + parts.slice(0, -1).join("/");
  renderGraph({ autoFit: true });
}

function walkWire(direction) {
  if (!state.scene || !state.selectedNodePath) return;
  const conns = state.scene.connections || [];
  const edge =
    direction === "up"
      ? conns.find((c) => c.destination_path === state.selectedNodePath)
      : conns.find((c) => c.source_path === state.selectedNodePath);
  if (!edge) return;
  const nextPath = direction === "up" ? edge.source_path : edge.destination_path;
  if (state.nodeMap.has(nextPath)) {
    selectNode(nextPath, { keepNetwork: true });
    frameSelectedNode();
  }
}

function bindEvents() {
  initSplitters();

  els.btnOpenFile.addEventListener("click", () => els.fileInput.click());
  els.fileInput.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    await loadHipFromBuffer("primary", file.name, await file.arrayBuffer());
    els.fileInput.value = "";
  });

  els.sampleSelect.addEventListener("change", async (e) => {
    const opt = e.target.selectedOptions?.[0];
    if (!opt || !opt.value) return;
    await loadSample("primary", opt.value, opt.dataset.filename);
  });

  els.btnLoadCompare.addEventListener("click", () => els.compareFileInput.click());
  els.compareFileInput.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    await loadHipFromBuffer("compare", file.name, await file.arrayBuffer());
    els.compareFileInput.value = "";
  });

  els.compareSampleSelect.addEventListener("change", async (e) => {
    const opt = e.target.selectedOptions?.[0];
    if (!opt || !opt.value) return;
    await loadSample("compare", opt.value, opt.dataset.filename);
  });

  // Swap A <-> B in Diff view
  els.btnSwapDiff.addEventListener("click", async () => {
    try {
      const res = await callWorker("swapSlots", { leftSlot: "primary", rightSlot: "compare" });
      if (res.error) throw new Error(res.error);
      els.compareSampleSelect.value = "";
      await runDiff();
      showToast("Swapped A ⇄ B");
    } catch (err) {
      showToast(`Swap failed: ${err.message}`, true);
    }
  });

  // Diff mode tabs, filter chips, noise toggle, search, and delegated clicks
  document.querySelectorAll(".diff-mode-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.diffMode = btn.dataset.diffMode;
      renderDiff();
    });
  });

  els.diffFilterChips.addEventListener("click", (e) => {
    const chip = e.target.closest("[data-diff-filter]");
    if (!chip) return;
    state.diffFilter = chip.dataset.diffFilter;
    renderDiff();
  });

  els.diffHideNoise.addEventListener("change", renderDiff);
  els.diffSearch.addEventListener("input", renderDiff);

  els.diffContent.addEventListener("click", (e) => {
    const nodeBtn = e.target.closest("[data-diff-node]");
    if (nodeBtn) {
      state.diffSelectedNode = nodeBtn.dataset.diffNode;
      renderSceneDiffView();
      return;
    }
    const recBtn = e.target.closest("[data-diff-rec]");
    if (recBtn) {
      state.diffSelectedRecord = recBtn.dataset.diffRec;
      renderCpioDiffView();
      return;
    }
    if (e.target.closest("#btn-toggle-unchanged-parms")) {
      state.diffShowUnchangedParms = !state.diffShowUnchangedParms;
      renderSceneDiffView();
      return;
    }
    const graphNode = e.target.closest("[data-graph-diff-node]");
    if (graphNode) {
      const path = graphNode.dataset.graphDiffNode;
      const changed = allChangedDiffNodes(state.diffResult || { nodes: { added: [], removed: [], modified: [] } });
      if (changed.some((n) => n.path === path)) {
        state.diffMode = "scene";
        state.diffFilter = "all";
        state.diffSelectedNode = path;
        renderDiff();
      }
    }
  });

  els.diffContent.addEventListener("change", (e) => {
    if (e.target.id === "diff-graph-net-select") {
      state.diffGraphNetwork = e.target.value;
      renderGraphDiffView();
    }
  });

  els.btnExportJson.addEventListener("click", () => {
    if (!state.scene) return;
    const blob = new Blob([JSON.stringify(state.scene, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${state.scene.filename.replace(/\.hip.*$/i, "")}_inspection.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast("Exported JSON");
  });

  document.querySelectorAll(".center-tab-bar .hou-tab").forEach((btn) => {
    btn.addEventListener("click", () => switchTab(btn.dataset.tab));
  });

  // Tree View: click selects, double-click enters container without text selection
  els.sceneTree.addEventListener("click", (e) => {
    if (e.target.closest("#btn-toggle-empty-ctx")) {
      state.showEmptyContexts = !state.showEmptyContexts;
      renderTree();
      return;
    }
    const ctxEl = e.target.closest("[data-network]");
    if (ctxEl) {
      state.currentNetworkPath = ctxEl.dataset.network;
      renderGraph({ autoFit: true });
      return;
    }
    const row = e.target.closest("[data-node-path]");
    if (row) {
      const path = row.dataset.nodePath;
      const now = performance.now();
      if (state.lastNodeClickPath === path && now - state.lastNodeClickTime < 380) {
        state.lastNodeClickPath = null;
        state.lastNodeClickTime = 0;
        enterNodeNetwork(path);
        return;
      }
      state.lastNodeClickPath = path;
      state.lastNodeClickTime = now;
      selectNode(path);
    }
  });

  els.sceneTree.addEventListener("dblclick", (e) => {
    const row = e.target.closest("[data-node-path]");
    if (row) {
      e.preventDefault();
      enterNodeNetwork(row.dataset.nodePath);
    }
  });

  els.nodeInspector.addEventListener("click", (e) => {
    const tabBtn = e.target.closest("[data-insp-tab]");
    if (tabBtn) {
      state.inspectorTab = tabBtn.dataset.inspTab;
      renderInspector();
      return;
    }
    const toggleParm = e.target.closest("[data-toggle-parm]");
    if (toggleParm && state.selectedNodePath) {
      const key = `${state.selectedNodePath}:${toggleParm.dataset.toggleParm}`;
      if (state.parmShowRaw.has(key)) state.parmShowRaw.delete(key);
      else state.parmShowRaw.add(key);
      renderInspector();
    }
  });

  els.treeSearch.addEventListener("input", renderTree);
  els.parmSearch.addEventListener("input", renderInspector);
  els.channelSearch.addEventListener("input", renderChannels);
  els.recordSearch.addEventListener("input", renderRecordsTable);
  els.recordClassFilter.addEventListener("change", renderRecordsTable);

  // Network toolbar
  document.getElementById("btn-net-up").addEventListener("click", goUpNetwork);
  document.getElementById("btn-quick-find").addEventListener("click", openQuickFind);
  document.getElementById("btn-zoom-fit").addEventListener("click", () => renderGraph({ autoFit: true }));
  document.getElementById("btn-zoom-sel").addEventListener("click", frameSelectedNode);
  document.getElementById("btn-zoom-in").addEventListener("click", () => {
    const r = els.graphCanvasWrap.getBoundingClientRect();
    zoomAroundPoint(r.left + r.width / 2, r.top + r.height / 2, 1.2);
  });
  document.getElementById("btn-zoom-out").addEventListener("click", () => {
    const r = els.graphCanvasWrap.getBoundingClientRect();
    zoomAroundPoint(r.left + r.width / 2, r.top + r.height / 2, 0.83);
  });

  els.graphBreadcrumbs.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-network]");
    if (btn) {
      state.currentNetworkPath = btn.dataset.network;
      renderGraph({ autoFit: true });
    }
  });

  els.graphViewport.addEventListener("click", (e) => {
    const g = e.target.closest(".hou-node");
    if (!g) return;
    const path = g.dataset.nodePath;
    const now = performance.now();
    if (state.lastNodeClickPath === path && now - state.lastNodeClickTime < 380) {
      state.lastNodeClickPath = null;
      state.lastNodeClickTime = 0;
      enterNodeNetwork(path);
      return;
    }
    state.lastNodeClickPath = path;
    state.lastNodeClickTime = now;
    selectNode(path, { keepNetwork: true });
  });

  // Double-click on a node enters it cleanly (never selects text)
  els.graphViewport.addEventListener("dblclick", (e) => {
    const g = e.target.closest(".hou-node");
    if (!g) return;
    e.preventDefault();
    enterNodeNetwork(g.dataset.nodePath);
  });

  // Prevent browser auto-scroll icon on middle click inside Network View
  els.graphCanvasWrap.addEventListener("auxclick", (e) => {
    if (e.button === 1) e.preventDefault();
  });

  // Hold MMB on a node => Houdini Node Info popover while held; MMB on canvas => pan
  els.graphCanvasWrap.addEventListener("mousedown", (e) => {
    const nodeEl = e.target.closest(".hou-node");
    if (e.button === 1 && nodeEl) {
      e.preventDefault();
      showNodeInfoPopover(nodeEl.dataset.nodePath, {
        clientX: e.clientX,
        clientY: e.clientY,
        pinned: false,
      });
      return;
    }
    if (e.button === 1 || (e.button === 0 && !nodeEl)) {
      if (e.button === 1) e.preventDefault();
      state.isDraggingGraph = true;
      state.dragStart = {
        x: e.clientX - state.graphTransform.x,
        y: e.clientY - state.graphTransform.y,
      };
      els.graphCanvasWrap.classList.add("dragging");
    }
  });

  window.addEventListener("mousemove", (e) => {
    if (!state.isDraggingGraph) return;
    state.graphTransform.x = e.clientX - state.dragStart.x;
    state.graphTransform.y = e.clientY - state.dragStart.y;
    applyGraphTransform();
  });

  window.addEventListener("mouseup", () => {
    state.isDraggingGraph = false;
    els.graphCanvasWrap.classList.remove("dragging");
    if (state.holdingNodeInfo) {
      hideNodeInfoPopover();
    }
  });

  // Cursor-centered wheel zoom
  els.graphCanvasWrap.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      zoomAroundPoint(e.clientX, e.clientY, e.deltaY < 0 ? 1.12 : 0.89);
    },
    { passive: false }
  );

  // Quick Find
  els.quickFindInput.addEventListener("input", () => renderQuickFindResults(els.quickFindInput.value));
  els.quickFindInput.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      closeQuickFind();
    } else if (e.key === "Enter") {
      const first = els.quickFindResults.querySelector(".qf-item");
      if (first) {
        selectNode(first.dataset.qfPath);
        frameSelectedNode();
        closeQuickFind();
      }
    }
  });
  els.quickFindResults.addEventListener("click", (e) => {
    const item = e.target.closest(".qf-item");
    if (!item) return;
    selectNode(item.dataset.qfPath);
    frameSelectedNode();
    closeQuickFind();
  });

  // Houdini Keyboard Shortcuts
  window.addEventListener("keydown", (e) => {
    const tag = document.activeElement?.tagName;
    const isTyping = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";

    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
      e.preventDefault();
      openQuickFind();
      return;
    }
    if (e.key === "Escape") {
      closeQuickFind();
      hideNodeInfoPopover();
      return;
    }
    if (isTyping) return;

    const k = e.key.toLowerCase();
    if (k === "h") {
      renderGraph({ autoFit: true });
    } else if (k === "g") {
      frameSelectedNode();
    } else if (k === "u") {
      goUpNetwork();
    } else if (k === "i" || e.key === "Enter") {
      enterNodeNetwork(state.selectedNodePath);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      walkWire("up");
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      walkWire("down");
    }
  });

  els.channelsContent.addEventListener("click", (e) => {
    const row = e.target.closest("[data-jump-node]");
    if (!row) return;
    switchTab("scene");
    selectNode(row.dataset.jumpNode);
  });

  els.recordsTableWrap.addEventListener("click", (e) => {
    const row = e.target.closest("[data-record-name]");
    if (row) openRecordPayload(row.dataset.recordName);
  });

  let dragDepth = 0;
  window.addEventListener("dragenter", (e) => {
    e.preventDefault();
    dragDepth++;
    els.dropOverlay.classList.remove("hidden");
  });
  window.addEventListener("dragover", (e) => e.preventDefault());
  window.addEventListener("dragleave", () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) els.dropOverlay.classList.add("hidden");
  });
  window.addEventListener("drop", async (e) => {
    e.preventDefault();
    dragDepth = 0;
    els.dropOverlay.classList.add("hidden");
    const file = e.dataTransfer?.files?.[0];
    if (!file) return;
    const isDiffTab = document.getElementById("tab-diff").classList.contains("active");
    const slot = isDiffTab && state.scene ? "compare" : "primary";
    await loadHipFromBuffer(slot, file.name, await file.arrayBuffer());
  });
}

async function boot() {
  bindEvents();
  await initSamples();
  try {
    await callWorker("init");
    const first = state.samples[0];
    if (first && !state.scene) {
      els.sampleSelect.value = first.url;
      await loadSample("primary", first.url, first.filename, { silent: true });
    }
  } catch (err) {
    els.runtimeStatus.textContent = "WASM error";
    els.runtimeDot.classList.add("error");
    showToast(`Runtime init error: ${err.message}`, true);
  }
}

boot();
