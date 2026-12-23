const worker = new Worker("worker.js");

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
  graphTransform: { x: 40, y: 40, scale: 1 },
  isDraggingGraph: false,
  dragStart: { x: 0, y: 0 },
  showEmptyContexts: false,
  inspectorTab: "parms",
};

const els = {
  runtimeDot: document.getElementById("runtime-dot"),
  runtimeStatus: document.getElementById("runtime-status"),
  fileInput: document.getElementById("file-input"),
  compareFileInput: document.getElementById("compare-file-input"),
  btnOpenFile: document.getElementById("btn-open-file"),
  sampleSelect: document.getElementById("sample-select"),
  activeFileLabel: document.getElementById("active-file-label"),
  btnExportJson: document.getElementById("btn-export-json"),
  telemetryStrip: document.getElementById("telemetry-strip"),
  sceneTree: document.getElementById("scene-tree"),
  treeSearch: document.getElementById("tree-search"),
  graphBreadcrumbs: document.getElementById("graph-breadcrumbs"),
  graphCanvasWrap: document.getElementById("graph-canvas-wrap"),
  graphViewport: document.getElementById("graph-viewport"),
  graphEmpty: document.getElementById("graph-empty"),
  networkWatermark: document.getElementById("network-watermark"),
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
  btnLoadCompare: document.getElementById("btn-load-compare"),
  compareSampleSelect: document.getElementById("compare-sample-select"),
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
    els.runtimeStatus.textContent = msg.phase === "ready" ? "Pyodide Ready" : msg.detail;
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
  toastTimer = setTimeout(() => els.toast.classList.add("hidden"), 2800);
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

function houdiniNodeFill(nodeType) {
  const t = (nodeType || "").toLowerCase();
  if (t.includes("geo") || t.includes("subnet")) return "#5a6673";
  if (t.includes("merge") || t.includes("null")) return "#546657";
  if (t.includes("xform") || t.includes("transform")) return "#5f5b6b";
  if (t.includes("shader") || t.includes("mat")) return "#69586e";
  if (t.includes("rop") || t.includes("output")) return "#6e5555";
  return "#5c5c5c";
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

function applyPrimaryScene(scene) {
  state.scene = scene;
  state.nodeMap = new Map(scene.nodes.map((n) => [n.path, n]));
  state.selectedRecordName = null;
  state.diffResult = null;
  state.inspectorTab = "parms";

  els.btnExportJson.disabled = false;
  els.activeFileLabel.textContent = `${scene.filename} (${formatBytes(scene.file_size)})`;
  els.countNodes.textContent = String(scene.nodes.length);
  els.countChannels.textContent = String(scene.channels.length);
  els.countTakes.textContent = String(scene.takes.length);
  els.countRecords.textContent = String(scene.record_entries.length);
  els.diffLeftName.textContent = `${scene.filename} (${formatBytes(scene.file_size)})`;

  const frames = scene.frame_range ? `${scene.frame_range[0]}–${scene.frame_range[1]}` : "—";
  els.telemetryStrip.textContent = [
    scene.houdini_version ? `Houdini ${scene.houdini_version}` : null,
    `${scene.fps ?? 24} fps`,
    `Range ${frames}`,
    `Take: ${scene.active_take || "Main"}`,
    scene.save_platform || null,
  ]
    .filter(Boolean)
    .join("   |   ");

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
      <div class="tree-row ${selected}" data-node-path="${escapeHtml(node.path)}" style="padding-left: ${10 + depth * 14}px">
        <span class="tree-name">${escapeHtml(node.name)}</span>
        <span class="tree-flags">${dots}</span>
        ${node.node_type ? `<span class="tree-type">${escapeHtml(node.node_type)}</span>` : ""}
      </div>
      ${childHtml}
    `;
  }
  return out;
}

function selectNode(path, { keepNetwork = false } = {}) {
  state.selectedNodePath = path;
  state.inspectorTab = "parms";
  if (!keepNetwork) {
    const parent = parentPathOf(path);
    if (parent !== state.currentNetworkPath) {
      state.currentNetworkPath = parent;
    }
  }
  renderTree();
  renderGraph();
  renderInspector();
}

// Houdini Network View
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
    els.graphEmpty.classList.remove("hidden");
    return;
  }
  els.graphEmpty.classList.add("hidden");

  // Authentic Houdini horizontal node tile with label to the right
  const TILE_W = 92;
  const TILE_H = 28;
  const SCALE_X = 115;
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
      gx = (fallbackIdx % 3) * (TILE_W + 110);
      gy = Math.floor(fallbackIdx / 3) * (TILE_H + 64);
      fallbackIdx++;
    }
    layout.set(node.path, { x: gx, y: gy, node });
  }

  const edges = (state.scene.connections || []).filter(
    (c) => layout.has(c.source_path) && layout.has(c.destination_path)
  );

  const edgeSvg = edges
    .map((e) => {
      const src = layout.get(e.source_path);
      const dst = layout.get(e.destination_path);
      const x1 = src.x + TILE_W / 2;
      const y1 = src.y + TILE_H + 4;
      const x2 = dst.x + TILE_W / 2;
      const y2 = dst.y - 4;
      const midY = (y1 + y2) / 2;
      const hi =
        e.source_path === state.selectedNodePath || e.destination_path === state.selectedNodePath
          ? "highlighted"
          : "";
      return `<path class="hou-wire ${hi}" d="M ${x1} ${y1} C ${x1} ${midY}, ${x2} ${midY}, ${x2} ${y2}" />`;
    })
    .join("");

  const nodeSvg = nodes
    .map((node) => {
      const { x, y } = layout.get(node.path);
      const sel = node.path === state.selectedNodePath ? "selected" : "";
      const flags = node.definition?.flags || {};
      const fill = houdiniNodeFill(node.node_type);
      const hasChildren = (node.children || []).length > 0;
      const subLabel = hasChildren
        ? `${node.node_type || "net"} · ${node.children.length}`
        : node.node_type || "";

      // Left flag caps (Bypass yellow, Lock red, Template pink)
      const leftBypass = flags.bypass
        ? `<rect x="1" y="1" width="12" height="${TILE_H - 2}" rx="2" fill="#e5b82e" />`
        : `<rect x="1" y="1" width="12" height="${TILE_H - 2}" rx="2" fill="rgba(0,0,0,0.22)" />`;
      const leftTemplate = flags.template
        ? `<rect x="14" y="1" width="9" height="${TILE_H - 2}" fill="#d96bb2" />`
        : "";
      const leftLock = flags.locked || flags.hard_locked
        ? `<rect x="14" y="1" width="9" height="${TILE_H - 2}" fill="#d9534f" />`
        : "";

      // Right Display/Render flag cap (Houdini signature bright blue)
      const rightDisplay = flags.display
        ? `<rect x="${TILE_W - 15}" y="1" width="14" height="${TILE_H - 2}" rx="2" fill="#3399ff" />`
        : flags.render
          ? `<rect x="${TILE_W - 15}" y="1" width="14" height="${TILE_H - 2}" rx="2" fill="#9b6fd8" />`
          : `<rect x="${TILE_W - 15}" y="1" width="14" height="${TILE_H - 2}" rx="2" fill="rgba(0,0,0,0.22)" />`;

      // Subtle inner highlight bar
      const topGloss = `<line x1="3" y1="2" x2="${TILE_W - 3}" y2="2" stroke="rgba(255,255,255,0.16)" stroke-width="1" />`;

      // Selection halo
      const selRing = sel
        ? `<rect class="hou-node-ring" x="-2.5" y="-2.5" width="${TILE_W + 5}" height="${TILE_H + 5}" />`
        : "";

      return `
        <g class="hou-node ${sel}" data-node-path="${escapeHtml(node.path)}" transform="translate(${x}, ${y})">
          <circle class="hou-node-port" cx="${TILE_W / 2}" cy="-4" r="3" />
          <circle class="hou-node-port" cx="${TILE_W / 2}" cy="${TILE_H + 4}" r="3" />
          <rect class="hou-node-tile" width="${TILE_W}" height="${TILE_H}" fill="${fill}" />
          ${leftBypass}
          ${leftTemplate}
          ${leftLock}
          ${rightDisplay}
          ${topGloss}
          ${selRing}
          <text x="${TILE_W + 10}" y="13" class="hou-node-label">${escapeHtml(node.name)}</text>
          ${subLabel ? `<text x="${TILE_W + 10}" y="25" class="hou-node-sub">${escapeHtml(subLabel)}</text>` : ""}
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
  const pad = 56;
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

function applyGraphTransform() {
  const { x, y, scale } = state.graphTransform;
  els.graphViewport.setAttribute("transform", `translate(${x}, ${y}) scale(${scale})`);
}

// Authentic Houdini Parameter Pane (Right-aligned labels + recessed fields + tuple boxes + folder tabs)
function renderInspector() {
  const node = state.nodeMap.get(state.selectedNodePath);
  if (!node) {
    els.nodeInspector.innerHTML = `<div class="empty-msg">Select a node to inspect parameters.</div>`;
    return;
  }

  const query = els.parmSearch.value.trim().toLowerCase();
  const flags = node.definition?.flags || {};
  const posText = Array.isArray(node.definition?.position)
    ? `pos (${node.definition.position.map((v) => Number(v).toFixed(2)).join(", ")})`
    : "";

  const flagPills = [
    flags.display ? `<span class="flag-pill flag-display">Display</span>` : "",
    flags.render ? `<span class="flag-pill flag-render">Render</span>` : "",
    flags.bypass ? `<span class="flag-pill flag-bypass">Bypass</span>` : "",
    flags.template ? `<span class="flag-pill flag-template">Template</span>` : "",
    flags.locked || flags.hard_locked ? `<span class="flag-pill flag-lock">Locked</span>` : "",
    posText ? `<span class="flag-pill flag-pos">${escapeHtml(posText)}</span>` : "",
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

            let fieldHtml = "";
            if (Array.isArray(parm.value) && parm.value.length > 0 && parm.value.length <= 4) {
              fieldHtml = `<div class="parm-tuple" style="grid-template-columns: repeat(${parm.value.length}, minmax(0, 1fr))">${parm.value
                .map((v) => `<div class="parm-box">${escapeHtml(formatScalar(v))}</div>`)
                .join("")}</div>`;
            } else {
              fieldHtml = `<div class="parm-box">${escapeHtml(formatParmValue(parm.value))}</div>`;
            }

            return `
              <div class="parm-item ${parm.is_driven ? "driven" : ""}">
                <div class="parm-label" title="${escapeHtml(name)}">${escapeHtml(name)}</div>
                <div class="parm-fields">
                  ${fieldHtml}
                  ${exprs.length ? `<div class="parm-expr-line">${escapeHtml(exprs.join(" | "))}</div>` : ""}
                </div>
              </div>
            `;
          })
          .join("")}</div>`
      : `<div class="empty-msg">No parameters${query ? " match filter" : " on this node"}.</div>`;
  } else if (state.inspectorTab === "spare") {
    bodyHtml = `<div class="parm-form">${(node.spareparm_templates || [])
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
      ? `<button type="button" class="hou-btn-sm" id="btn-dive-node" style="margin-top:8px">Dive inside (${node.children.length} children) ▸</button>`
      : "";

  els.nodeInspector.innerHTML = `
    <div class="parm-node-header">
      <div class="parm-node-top">
        <span class="parm-node-name">${escapeHtml(node.path)}</span>
        ${node.node_type ? `<span class="parm-node-type">${escapeHtml(node.node_type)}</span>` : ""}
      </div>
      ${flagPills ? `<div class="parm-node-flags">${flagPills}</div>` : ""}
      ${diveBtn}
    </div>
    <div class="parm-folder-bar">${tabsHtml}</div>
    ${bodyHtml}
  `;

  const diveEl = document.getElementById("btn-dive-node");
  if (diveEl) {
    diveEl.addEventListener("click", () => {
      state.currentNetworkPath = node.path;
      renderGraph();
    });
  }
}

// Channels Tab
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

// Takes Tab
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
            : `<div class="empty-msg" style="padding:10px 14px">No overrides.</div>`
        }
      </div>
    `
    )
    .join("");
}

// CPIO Records Tab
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

// Diff Tab
async function runDiff() {
  try {
    const diff = await callWorker("diffScenes", { leftSlot: "primary", rightSlot: "compare" });
    if (diff.error) throw new Error(diff.error);
    state.diffResult = diff;
    renderDiff();
  } catch (err) {
    showToast(`Diff failed: ${err.message}`, true);
  }
}

function formatUnifiedDiff(text) {
  return text
    .split("\n")
    .map((line) => {
      const esc = escapeHtml(line);
      if (line.startsWith("+") && !line.startsWith("+++")) return `<span class="dl-add">${esc}</span>`;
      if (line.startsWith("-") && !line.startsWith("---")) return `<span class="dl-del">${esc}</span>`;
      if (line.startsWith("@@")) return `<span class="dl-hunk">${esc}</span>`;
      return esc;
    })
    .join("\n");
}

function renderDiff() {
  const d = state.diffResult;
  if (!d) return;

  const nodeRows = [
    ...d.nodes.added.map(
      (n) => `<div class="diff-row"><span class="tag tag-add">+</span><span>${escapeHtml(n.path)}</span><span style="color:var(--hou-text-muted)">${escapeHtml(n.node_type)}</span></div>`
    ),
    ...d.nodes.removed.map(
      (n) => `<div class="diff-row"><span class="tag tag-del">−</span><span>${escapeHtml(n.path)}</span><span style="color:var(--hou-text-muted)">${escapeHtml(n.node_type)}</span></div>`
    ),
    ...d.nodes.modified.map(
      (n) => `
      <details class="diff-details" open>
        <summary>
          <span class="tag tag-accent">~</span>
          <span>${escapeHtml(n.path)}</span>
          <span style="color:var(--hou-text-muted)">${n.changes.length} change(s)</span>
        </summary>
        <div class="parm-form" style="padding:8px 14px">
          ${n.changes
            .map(
              (c) => `
            <div class="parm-item">
              <div class="parm-label">${escapeHtml(c.name)}</div>
              <div class="parm-fields">
                <div class="parm-box"><span class="dl-del">${escapeHtml(formatParmValue(c.left))}</span> → <span class="dl-add">${escapeHtml(formatParmValue(c.right))}</span></div>
              </div>
            </div>
          `
            )
            .join("")}
        </div>
      </details>
    `
    ),
  ].join("");

  const recRows = d.records.changed
    .map(
      (r) => `
      <details class="diff-details">
        <summary>
          <span>${escapeHtml(r.name)}</span>
          <span style="color:var(--hou-text-muted)">${formatBytes(r.left_size)} → ${formatBytes(r.right_size)} (${r.size_delta >= 0 ? "+" : ""}${r.size_delta} B)</span>
        </summary>
        ${
          r.unified_diff
            ? `<pre class="diff-pre">${formatUnifiedDiff(r.unified_diff)}</pre>`
            : `<div class="empty-msg" style="padding:8px 14px">Binary payload changed (${escapeHtml(r.left_classification)} → ${escapeHtml(r.right_classification)}).</div>`
        }
      </details>
    `
    )
    .join("");

  els.diffContent.innerHTML = `
    <div class="diff-summary-strip">
      <span class="dl-add">+${d.nodes.added.length} nodes</span>
      <span class="dl-del">−${d.nodes.removed.length} nodes</span>
      <span style="color:var(--hou-yellow)">~${d.nodes.modified.length} modified</span>
      <span style="color:var(--hou-border)">|</span>
      <span>${d.records.changed.length} changed records</span>
      <span class="dl-add">+${d.records.added.length}</span>
      <span class="dl-del">−${d.records.removed.length}</span>
      <span style="color:var(--hou-text-muted)">${d.records.unchanged_count} unchanged</span>
    </div>

    <div class="diff-section-head">Nodes &amp; Parameters</div>
    ${nodeRows || `<div class="empty-msg">No node or parameter differences.</div>`}

    <div class="diff-section-head">Changed CPIO Records (${d.records.changed.length})</div>
    ${recRows || `<div class="empty-msg">No modified shared CPIO records.</div>`}
  `;
}

function switchTab(tabName) {
  document.querySelectorAll(".pane-tab").forEach((btn) => {
    const active = btn.dataset.tab === tabName;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-selected", String(active));
  });
  document.querySelectorAll(".tab-panel").forEach((panel) => {
    panel.classList.toggle("active", panel.id === `tab-${tabName}`);
  });
  if (tabName === "scene" && state.scene) renderGraph({ autoFit: false });
}

function bindEvents() {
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

  document.querySelectorAll(".pane-tab").forEach((btn) => {
    btn.addEventListener("click", () => switchTab(btn.dataset.tab));
  });

  els.sceneTree.addEventListener("click", (e) => {
    if (e.target.closest("#btn-toggle-empty-ctx")) {
      state.showEmptyContexts = !state.showEmptyContexts;
      renderTree();
      return;
    }
    const ctxEl = e.target.closest("[data-network]");
    if (ctxEl) {
      state.currentNetworkPath = ctxEl.dataset.network;
      renderGraph();
      return;
    }
    const row = e.target.closest("[data-node-path]");
    if (row) selectNode(row.dataset.nodePath);
  });

  els.nodeInspector.addEventListener("click", (e) => {
    const tabBtn = e.target.closest("[data-insp-tab]");
    if (tabBtn) {
      state.inspectorTab = tabBtn.dataset.inspTab;
      renderInspector();
    }
  });

  els.treeSearch.addEventListener("input", renderTree);
  els.parmSearch.addEventListener("input", renderInspector);
  els.channelSearch.addEventListener("input", renderChannels);
  els.recordSearch.addEventListener("input", renderRecordsTable);
  els.recordClassFilter.addEventListener("change", renderRecordsTable);

  els.graphBreadcrumbs.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-network]");
    if (btn) {
      state.currentNetworkPath = btn.dataset.network;
      renderGraph();
    }
  });

  els.graphViewport.addEventListener("click", (e) => {
    const g = e.target.closest(".hou-node");
    if (g) selectNode(g.dataset.nodePath, { keepNetwork: true });
  });

  els.graphViewport.addEventListener("dblclick", (e) => {
    const g = e.target.closest(".hou-node");
    if (!g) return;
    const node = state.nodeMap.get(g.dataset.nodePath);
    if (node && node.children && node.children.length > 0) {
      state.currentNetworkPath = node.path;
      renderGraph();
    }
  });

  els.graphCanvasWrap.addEventListener("mousedown", (e) => {
    if (e.target.closest(".hou-node")) return;
    state.isDraggingGraph = true;
    state.dragStart = {
      x: e.clientX - state.graphTransform.x,
      y: e.clientY - state.graphTransform.y,
    };
    els.graphCanvasWrap.classList.add("dragging");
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
  });

  els.graphCanvasWrap.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.12 : 0.89;
      state.graphTransform.scale = Math.min(2.5, Math.max(0.25, state.graphTransform.scale * factor));
      applyGraphTransform();
    },
    { passive: false }
  );

  document.getElementById("btn-zoom-in").addEventListener("click", () => {
    state.graphTransform.scale = Math.min(2.5, state.graphTransform.scale * 1.18);
    applyGraphTransform();
  });
  document.getElementById("btn-zoom-out").addEventListener("click", () => {
    state.graphTransform.scale = Math.max(0.25, state.graphTransform.scale * 0.84);
    applyGraphTransform();
  });
  document.getElementById("btn-zoom-fit").addEventListener("click", () => renderGraph({ autoFit: true }));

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
    els.runtimeStatus.textContent = "WASM failed to load";
    els.runtimeDot.classList.add("error");
    showToast(`Runtime init error: ${err.message}`, true);
  }
}

boot();
