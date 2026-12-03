import { app } from "../../scripts/app.js";

// H3 Motion Clip Iterator: each media group's _0 output is always visible. _<n>
// appears when _<n-1> is connected. node.outputs is never trimmed, so slot
// indices keep matching the backend; unused output rows are collapsed in the
// DOM, and the layout offsets are refreshed after the row set changes.
const ITERATOR = "MiniMaxH3MotionIterator";
const MEDIA_OUTPUT = /^(image|audio|video_audio|video)_(\d+)$/;
const MEDIA_KEYS = ["image", "video", "video_audio", "audio"];
const MEDIA_ROW_HEIGHT = 20;

function outputConnected(node, index) {
  if (index == null || index < 0) return false;
  if (typeof node.isOutputConnected === "function") {
    return node.isOutputConnected(index);
  }
  return !!node.outputs?.[index]?.links?.length;
}

function disconnectOutput(node, index) {
  if (!outputConnected(node, index)) return;
  if (typeof node.disconnectOutput === "function") {
    node.disconnectOutput(index);
  } else {
    const output = node.outputs?.[index];
    for (const id of [...(output?.links || [])]) node.graph?.removeLink?.(id);
    if (output) output.links = null;
  }
}

function slotRow(element) {
  return element.closest(".lg-slot") || element;
}

function applyOutputVisibility(node, hidden) {
  const prefix = `${String(node.id)}-out-`;
  let elements;
  try {
    elements = document.querySelectorAll(
      `[data-slot-key^="${CSS.escape(prefix)}"]`);
  } catch (error) {
    return;
  }
  for (const element of elements) {
    const key = element.dataset.slotKey || "";
    if (!key.startsWith(prefix)) continue;
    const index = Number(key.slice(prefix.length));
    if (!Number.isFinite(index)) continue;
    const row = slotRow(element);
    const want = hidden.has(index) ? "none" : "";
    if (row.style.display !== want) row.style.display = want;
  }
}

function watchOutputDom(node) {
  if (node._h3miObserver) return;
  const root = document.querySelector(
    `[data-node-id="${CSS.escape(String(node.id))}"]`);
  if (!root) return;
  node._h3miObserver = new MutationObserver(() => {
    if (node._h3miHidden) applyOutputVisibility(node, node._h3miHidden);
  });
  node._h3miObserver.observe(root, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["style"],
  });
}

function sameHidden(a, b) {
  if (!a || a.size !== b.size) return false;
  for (const value of a) if (!b.has(value)) return false;
  return true;
}

function refreshOutputLayout(node) {
  const width = node.size?.[0];
  if (!width) return;
  node.setSize([width + 1, node.size[1]]);
  requestAnimationFrame(() => {
    node.setSize([width, node.size[1]]);
    node.graph?.setDirtyCanvas?.(true, true);
  });
}

function syncIteratorOutputs(node) {
  if (node._h3miSyncing) return;
  node._h3miSyncing = true;
  try {
    const groups = { image: [], video: [], video_audio: [], audio: [] };
    (node.outputs || []).forEach((output, index) => {
      const match = MEDIA_OUTPUT.exec(output.name);
      if (match) groups[match[1]].push(
        { index, output, n: Number(match[2]) });
    });

    const hidden = new Set();
    for (const key of MEDIA_KEYS) {
      const rows = groups[key].sort((a, b) => a.n - b.n);
      let count = 1;
      while (count < rows.length
             && outputConnected(node, rows[count - 1].index)) {
        count += 1;
      }
      for (let i = count; i < rows.length; i++) {
        const row = rows[i];
        if (outputConnected(node, row.index)) {
          disconnectOutput(node, row.index);
        }
        hidden.add(row.index);
      }
    }

    const changed = !sameHidden(node._h3miHidden, hidden);
    node._h3miHidden = hidden;
    applyOutputVisibility(node, hidden);
    // Size from the full content height every time. A delta against the
    // previous hidden set shrinks a node whose saved size is already the
    // collapsed size (reload, paste, duplicate), collapsing it further on
    // each pass.
    const full = node.computeSize?.()?.[1] || 0;
    if (full > 0) {
      const height = Math.max(
        120, full - hidden.size * MEDIA_ROW_HEIGHT);
      if (Math.abs(height - node.size[1]) > 0.5) {
        node.setSize([node.size[0], height]);
      }
    }
    if (changed) {
      requestAnimationFrame(() => {
        applyOutputVisibility(node, hidden);
        refreshOutputLayout(node);
      });
    }
  } finally {
    node._h3miSyncing = false;
  }
}

function graphConfiguring() {
  return !!(window.LiteGraph && window.LiteGraph.configuringGraph);
}

function scheduleIteratorSync(node) {
  if (graphConfiguring()) return;
  for (const delay of [0, 120, 500]) {
    setTimeout(() => {
      watchOutputDom(node);
      syncIteratorOutputs(node);
    }, delay);
  }
}

app.registerExtension({
  name: "h3_motion_context.iterator_outputs",
  async beforeRegisterNodeDef(nodeType, nodeData) {
    if (nodeData.name !== ITERATOR) return;

    const onNodeCreated = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function () {
      const r = onNodeCreated?.apply(this, arguments);
      scheduleIteratorSync(this);
      return r;
    };

    const onAfterGraphConfigured = nodeType.prototype.onAfterGraphConfigured;
    nodeType.prototype.onAfterGraphConfigured = function () {
      const r = onAfterGraphConfigured?.apply(this, arguments);
      syncIteratorOutputs(this);
      scheduleIteratorSync(this);
      return r;
    };

    const onConnectionsChange = nodeType.prototype.onConnectionsChange;
    nodeType.prototype.onConnectionsChange = function (type) {
      const r = onConnectionsChange?.apply(this, arguments);
      if (graphConfiguring()) return r;
      syncIteratorOutputs(this);
      // Clip inputs matter too. The autogrow handler that follows this one
      // resizes the node to the full output height, and its disconnect path
      // runs on the next frame, so resize again after it.
      if (type === 1) {
        requestAnimationFrame(() =>
          requestAnimationFrame(() => syncIteratorOutputs(this)));
      }
      return r;
    };

    const onResize = nodeType.prototype.onResize;
    nodeType.prototype.onResize = function (size) {
      const r = onResize?.apply(this, arguments);
      if (this._h3miHidden) applyOutputVisibility(this, this._h3miHidden);
      return r;
    };

    const onRemoved = nodeType.prototype.onRemoved;
    nodeType.prototype.onRemoved = function () {
      this._h3miObserver?.disconnect();
      delete this._h3miObserver;
      return onRemoved?.apply(this, arguments);
    };
  },
});
