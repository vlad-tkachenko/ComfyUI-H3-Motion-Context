import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";

// Panel for H3 Chain Movie. The node's own widgets stay underneath, hidden,
// and stay the source of truth: workflows save and load them as usual, and
// every control here reads and writes them.
//
// On top:
//   Chain      pick the chain to join, with where the movie goes beside it
//   Status     one line: how many clips, and whether the movie is made
//   Recreate   queue this node alone to join the clips again
//   Player     the joined movie, with join markers on the seek bar, frame
//              stepping, join looping, slow motion, full view and frame
//              drag, plus the same browser copy for files the browser
//              cannot show
//   Settings   the node's own movie settings, in one flat list
//
// The button queues only this node, so making the movie never re-runs the
// low-res chain or any other output node in the workflow.

const NODE = "MiniMaxH3ChainMovie";
const POLL_MS = 4000;
const SETTLE_MS = 250;
const MESSAGE_MS = 10000;
const JOIN_LEAD_S = 1.0;
const START_SIZE = [440, 760];

const SPEEDS = [1, 0.5, 0.25];
const SPEED_LABEL = { 1: "1x", 0.5: "1/2", 0.25: "1/4" };
const ENCODERS = { h264_nvenc: "GPU", hevc_nvenc: "GPU", libx264: "CPU",
                   libx265: "CPU" };

const CSS = `
.h3cm{display:flex;flex-direction:column;gap:7px;color:#ddd;font:12px/1.3 sans-serif;width:100%;height:100%;box-sizing:border-box;padding:2px 4px 6px 2px;overflow-y:auto;overflow-x:hidden;scrollbar-width:thin;}
.h3cm>*{flex:none;}
.h3cm button{cursor:pointer;border:1px solid #555;background:#2a2a2a;color:#ddd;border-radius:4px;padding:5px 6px;font:12px sans-serif;}
.h3cm button:hover{background:#3a3a3a;}
.h3cm button:disabled{opacity:.45;cursor:default;}
.h3cm button.on{border-color:#6f8bbd;background:#1f2a3a;color:#c5d4ee;}
.h3cm select,.h3cm input{background:#1d1d1d;color:#ddd;border:1px solid #555;border-radius:4px;padding:4px 5px;font:12px sans-serif;min-width:0;}
.h3cm-row{display:flex;gap:6px;align-items:center;}
.h3cm-row>label{width:78px;flex:none;opacity:.8;}
.h3cm-row>select,.h3cm-row>input{flex:1;}
.h3cm-slider{display:flex;flex:1;gap:6px;align-items:center;min-width:0;}
.h3cm-slider>input{flex:1;min-width:0;accent-color:#9cc8ff;}
.h3cm-slider>.h3cm-size{width:38px;text-align:right;}
.h3cm-note{opacity:.7;font-size:11px;min-height:13px;}
.h3cm-status{opacity:.85;font-size:11.5px;min-height:15px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.h3cm-size{opacity:.7;font-size:11px;white-space:nowrap;flex:none;}
.h3cm-actions{display:flex;gap:6px;}
.h3cm-main{flex:1;position:relative;overflow:hidden;font-weight:600!important;}
.h3cm-main.primary{border-color:#6f8bbd!important;background:#1f2a3a!important;color:#c5d4ee!important;}
.h3cm-main.stop{border-color:#bd7a6f!important;background:#3a241f!important;color:#eec9c5!important;}
.h3cm-main .tx{position:relative;}
.h3cm-tabs{display:flex;align-items:center;gap:2px;border-bottom:1px solid #3a3a3a;}
.h3cm .h3cm-tab{border:0;border-bottom:2px solid transparent;border-radius:0;background:none;padding:5px 10px;opacity:.65;}
.h3cm .h3cm-tab:hover{background:none;opacity:.9;}
.h3cm .h3cm-tab.on{opacity:1;border-bottom-color:#c5d4ee;background:none;color:#ddd;}
.h3cm-pane{display:flex;flex-direction:column;gap:7px;}
.h3cm-seg{display:flex;flex:1;gap:0;}
.h3cm-seg button{flex:1;border-radius:0;margin-left:-1px;padding:4px 2px;}
.h3cm-seg button:first-child{border-radius:4px 0 0 4px;margin-left:0;}
.h3cm-seg button:last-child{border-radius:0 4px 4px 0;}
.h3cm-switch{min-width:52px;flex:none;}
.h3cm-row>.h3cm-switch{margin-left:auto;}
.h3cm-hide{display:none!important;}
.h3cm-off{opacity:.42;}
.h3cm-off button,.h3cm-off select,.h3cm-off input,.h3cm-off .h3cm-drag{pointer-events:none;}
.h3cm-err{color:#e0a08f;opacity:1;}
.h3cm-warn{color:#e3c27a;opacity:1;}
.h3cm-screen{position:relative;width:100%;aspect-ratio:1/1;background:#000;border-radius:4px;overflow:hidden;flex:none;}
.h3cm-screen video{position:absolute;inset:0;width:100%;height:100%;object-fit:contain;background:#000;display:block;border-radius:0;}
.h3cm-transport{display:flex;align-items:center;gap:6px;}
.h3cm-seekbox{position:relative;flex:1;min-width:60px;height:16px;}
.h3cm-seekbox .seek{width:100%;}
.h3cm-marks{position:absolute;left:6px;right:6px;top:0;height:16px;pointer-events:none;}
.h3cm-transport .vol{width:56px;flex:none;}
.h3cm-transport input[type=range]{-webkit-appearance:none;appearance:none;box-sizing:border-box;height:16px;margin:0!important;padding:0!important;border:0!important;background:transparent!important;cursor:pointer;--pct:0%;}
.h3cm-transport input[type=range]::-webkit-slider-runnable-track{height:4px;border-radius:2px;background:linear-gradient(to right,#9cc8ff var(--pct),#555 var(--pct));}
.h3cm-transport input[type=range]::-webkit-slider-thumb{-webkit-appearance:none;appearance:none;width:12px;height:12px;margin-top:-4px;border-radius:50%;border:0;background:#cfe2ff;position:relative;z-index:1;}
.h3cm-transport input[type=range]::-moz-range-track{height:4px;border-radius:2px;background:#555;}
.h3cm-transport input[type=range]::-moz-range-progress{height:4px;border-radius:2px;background:#9cc8ff;}
.h3cm-transport input[type=range]::-moz-range-thumb{width:12px;height:12px;border-radius:50%;border:0;background:#cfe2ff;}
.h3cm-transport input[type=range]:disabled{opacity:.4;cursor:default;}
.h3cm-transport .time{font-size:11px;opacity:.85;white-space:nowrap;font-variant-numeric:tabular-nums;}
.h3cm-transport button{min-width:30px;}
.h3cm-mark{position:absolute;top:2px;width:3px;height:12px;margin-left:-1px;background:#d9a441;border-radius:1px;cursor:pointer;pointer-events:auto;}
.h3cm-mark:hover{background:#f2c46a;}
.h3cm-icons{display:flex;gap:4px;align-items:center;}
.h3cm .h3cm-icons button{min-width:28px;padding:4px 6px;}
.h3cm-icons .h3cm-readout{margin-left:auto;font-size:11px;opacity:.75;white-space:nowrap;font-variant-numeric:tabular-nums;}
.h3cm-drag{cursor:grab;border:1px dashed #666;border-radius:4px;padding:4px 6px;opacity:.85;user-select:none;white-space:nowrap;}
.h3cm-big{position:fixed;inset:0;z-index:10000;background:rgba(0,0,0,.92);display:flex;flex-direction:column;color:#ddd;font:12px/1.3 sans-serif;outline:none;}
.h3cm-big-stage{flex:1;overflow:hidden;display:flex;align-items:center;justify-content:center;cursor:grab;touch-action:none;}
.h3cm-big-stage video{max-width:100%;max-height:100%;width:auto;height:auto;background:#000;transform-origin:center center;}
.h3cm-big-bar{display:flex;gap:10px;align-items:center;padding:6px 10px;}
.h3cm-big-bar button{cursor:pointer;border:1px solid #555;background:#2a2a2a;color:#ddd;border-radius:4px;padding:5px 8px;}
`;

let cssOnce = false;
function injectCss() {
  if (cssOnce) return;
  cssOnce = true;
  const s = document.createElement("style");
  s.textContent = CSS;
  document.head.appendChild(s);
}

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

function swallow(root) {
  // keep clicks and typing inside the panel away from the canvas and
  // ComfyUI's keyboard shortcuts; default behavior is left alone
  for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup",
                      "click", "dblclick", "contextmenu", "keydown",
                      "keyup"]) {
    root.addEventListener(type, (e) => e.stopPropagation());
  }
}

// ---------------------------------------------------------------------
// widgets underneath
// ---------------------------------------------------------------------

function widget(node, name) {
  return node?.widgets?.find((w) => w.name === name);
}

function value(node, name) {
  return widget(node, name)?.value;
}

function setValue(node, name, v) {
  const w = widget(node, name);
  if (!w) return;
  w.value = v;
  w.callback?.call(w, v);
  app.graph?.setDirtyCanvas?.(true, true);
}

function hideWidgets(node) {
  for (const w of node.widgets || []) {
    if (w.name === "h3cm_panel" || w._h3cmHidden) continue;
    w._h3cmHidden = true;
    w.hidden = true;
    w.computeSize = () => [0, -4];
  }
}

function chainFolder(node) {
  const v = value(node, "chain_folder");
  return (v == null || v === "") ? "h3_context" : v;
}

function folders(node) {
  const v = value(node, "output_folder");
  return { chain_folder: chainFolder(node),
           output_folder: typeof v === "string" ? v : "" };
}

function isThisNode(node, id) {
  const s = String(id ?? "");
  const own = String(node.id);
  return s === own || s.endsWith(":" + own);
}

function graphNodes(graph) {
  return graph?._nodes || graph?.nodes || [];
}

function allGraphs() {
  const root = app.rootGraph || app.graph;
  const seen = new Set();
  const out = [];
  const visit = (g) => {
    if (!g || seen.has(g)) return;
    seen.add(g);
    out.push(g);
    for (const n of graphNodes(g)) if (n?.subgraph) visit(n.subgraph);
    const subs = g.subgraphs;
    if (subs) for (const sg of (subs.values ? subs.values() : Object.values(subs))) visit(sg);
  };
  visit(root);
  return out;
}

function panelNodes() {
  return allGraphs().flatMap((g) => graphNodes(g))
    .filter((n) => n.comfyClass === NODE && n._h3cm);
}

async function post(path, body) {
  try {
    const r = await api.fetchApi(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) return { error: j.error || `HTTP ${r.status}` };
    return j;
  } catch (e) {
    return { error: String(e) };
  }
}

// ---------------------------------------------------------------------
// text
// ---------------------------------------------------------------------

function fmtBytes(n) {
  if (!n) return "";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v >= 10 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

function clock(s) {
  if (!Number.isFinite(s) || s < 0) s = 0;
  const m = Math.floor(s / 60);
  const r = s - m * 60;
  return `${m}:${r < 10 ? "0" : ""}${r.toFixed(1)}`;
}

function chainLine(node) {
  const st = node._h3cm.status;
  if (!st) return "";
  if (st.error) return st.error;
  if (!st.clips) return `No clips in ${chainFolder(node)}.`;
  const kind = st.kind === "upscale" ? ", joining an upscale" : "";
  const pin = st.pin ? `, pin ${st.pin} (recorded)` : "";
  return `${chainFolder(node)} → ${st.output}${kind}${pin}`;
}

function statusLine(node) {
  const ui = node._h3cm;
  const st = ui.status;
  const detail = [chainLine(node), st?.pin_error || ""].filter(Boolean).join("\n");
  if (!st) return { text: "Looking at the chain…", title: "", cls: "" };
  if (st.error) return { text: st.error, title: st.error, cls: "h3cm-err" };
  if (st.pin_error) {
    return { text: `Can't make the movie: ${st.pin_error}`, title: detail,
             cls: "h3cm-err" };
  }
  if (ui.awaiting || ui.runActive) {
    return { text: ui.stage || "Working", title: detail, cls: "" };
  }
  if (ui.stage && Date.now() - (ui.stageAt || 0) < MESSAGE_MS) {
    return { text: ui.stage, title: detail, cls: "" };
  }
  if (!(st.clips | 0)) {
    return { text: `No clips in ${chainFolder(node)}.`, title: detail, cls: "" };
  }
  const count = `${st.clips} clip${st.clips === 1 ? "" : "s"}`;
  const movie = st.movie
    ? `movie made${st.movie.size ? `, ${fmtBytes(st.movie.size)}` : ""}`
    : "no movie yet";
  return { text: `${count} · ${movie}`, title: detail, cls: "" };
}

// the main button: {kind, text, title, enabled}
function mainAction(node) {
  const ui = node._h3cm;
  if (ui.awaiting) {
    return { kind: "stop", enabled: true, text: "Stop making the movie",
             title: "Interrupt the current run. Finished work is kept." };
  }
  const st = ui.status;
  if (!st) {
    return { kind: "none", enabled: false, text: "Recreate movie",
             title: "Looking at the chain…" };
  }
  if (st.error) {
    return { kind: "none", enabled: false, text: "Recreate movie",
             title: st.error };
  }
  if (st.pin_error) {
    return { kind: "none", enabled: false, text: "Recreate movie",
             title: st.pin_error };
  }
  if (!(st.clips | 0)) {
    return { kind: "none", enabled: false, text: "Recreate movie",
             title: `No clips in ${chainFolder(node)} yet.` };
  }
  const up = Number(value(node, "upscale")) || 1;
  const size = up > 1
    ? `at ${up.toFixed(2).replace(/\.?0+$/, "")}x, upscaling the latents first`
    : "at the chain's own resolution";
  return { kind: "movie", enabled: true, text: "Recreate movie",
           title: `Join every clip into one movie ${size}, with the Video `
             + "settings. An unchanged chain reuses the movie it already has." };
}

// ---------------------------------------------------------------------
// controls bound to widgets
// ---------------------------------------------------------------------

const TIPS = {};

function readTips(nodeData) {
  for (const group of ["required", "optional"]) {
    for (const [name, spec] of Object.entries(nodeData?.input?.[group] || {})) {
      const tip = Array.isArray(spec) ? spec[1]?.tooltip : null;
      if (tip) TIPS[name] = tip;
    }
  }
}

function tip(e, name) {
  if (TIPS[name]) e.title = TIPS[name];
  return e;
}

function segmented(node, name, labels) {
  const box = tip(el("div", "h3cm-seg"), name);
  const w = widget(node, name);
  const values = w?.options?.values || Object.keys(labels || {});
  const buttons = values.map((v) => {
    const b = el("button", null, labels?.[v] ?? String(v));
    b.onclick = () => { setValue(node, name, v); changed(node); };
    box.append(b);
    return [v, b];
  });
  node._h3cm.paints.push(() => {
    const now = value(node, name);
    for (const [v, b] of buttons) b.classList.toggle("on", v === now);
  });
  return box;
}

function toggle(node, name, labels = ["on", "off"]) {
  const b = tip(el("button", "h3cm-switch"), name);
  b.onclick = (e) => {
    e.stopPropagation();
    setValue(node, name, !value(node, name));
    changed(node);
  };
  node._h3cm.paints.push(() => {
    const on = !!value(node, name);
    b.classList.toggle("on", on);
    b.textContent = on ? labels[0] : labels[1];
  });
  return b;
}

function dropdown(node, name) {
  const s = tip(el("select"), name);
  const fill = () => {
    const values = widget(node, name)?.options?.values || [];
    s.replaceChildren(...values.map((v) => {
      const o = el("option", null, String(v));
      o.value = v;
      return o;
    }));
  };
  fill();
  s.onchange = () => { setValue(node, name, s.value); changed(node); };
  node._h3cm.paints.push(() => {
    if (document.activeElement !== s) s.value = value(node, name);
  });
  return s;
}

const NUMBER_STEP = { crf: 1 };

function numberBox(node, name) {
  const input = tip(el("input"), name);
  input.type = "number";
  const o = widget(node, name)?.options || {};
  if (o.min != null) input.min = o.min;
  if (o.max != null) input.max = o.max;
  input.step = NUMBER_STEP[name] ?? 1;
  input.onchange = () => {
    let v = Number(input.value);
    if (!Number.isFinite(v)) v = value(node, name);
    if (o.min != null) v = Math.max(o.min, v);
    if (o.max != null) v = Math.min(o.max, v);
    setValue(node, name, v);
    changed(node);
  };
  node._h3cm.paints.push(() => {
    if (document.activeElement !== input) input.value = value(node, name);
  });
  return input;
}

function slider(node, name) {
  const box = tip(el("div", "h3cm-slider"), name);
  const input = tip(el("input"), name);
  input.type = "range";
  const o = widget(node, name)?.options || {};
  if (o.min != null) input.min = o.min;
  if (o.max != null) input.max = o.max;
  input.step = o.step ?? 0.05;
  const readout = el("span", "h3cm-size");
  const show = () => {
    const v = Number(input.value);
    readout.textContent = Number.isFinite(v)
      ? `${v.toFixed(2).replace(/\.?0+$/, "")}x` : "";
  };
  input.oninput = show;
  input.onchange = () => {
    let v = Number(input.value);
    if (!Number.isFinite(v)) v = value(node, name);
    if (o.min != null) v = Math.max(o.min, v);
    if (o.max != null) v = Math.min(o.max, v);
    setValue(node, name, v);
    changed(node);
  };
  node._h3cm.paints.push(() => {
    if (document.activeElement !== input) {
      input.value = value(node, name) ?? o.min ?? 1;
      show();
    }
  });
  box.append(input, readout);
  return box;
}

function textBox(node, name, placeholder) {
  const input = tip(el("input"), name);
  input.type = "text";
  input.placeholder = placeholder;
  const commit = () => {
    if (input.value !== value(node, name)) {
      setValue(node, name, input.value.trim());
      changed(node);
    }
  };
  input.onchange = commit;
  input.onkeydown = (e) => { if (e.key === "Enter") input.blur(); };
  node._h3cm.paints.push(() => {
    if (document.activeElement !== input) input.value = value(node, name) ?? "";
  });
  return input;
}

function row(label, ...controls) {
  const r = el("div", "h3cm-row");
  const l = el("label", null, label);
  if (controls[0]?.title) l.title = controls[0].title;
  r.append(l, ...controls);
  return r;
}

function dim(rowEl, off, why) {
  rowEl.classList.toggle("h3cm-off", !!off);
  if (off && why) rowEl.title = why;
  else rowEl.removeAttribute?.("title");
}

// ---------------------------------------------------------------------
// chain picker
// ---------------------------------------------------------------------

function paintChains(node, force = false) {
  const ui = node._h3cm;
  if (!force && document.activeElement === ui.chainSel) return;
  const current = chainFolder(node);
  const list = ui.chains || [];
  const options = list.map((c) => {
    const kind = c.kind === "upscale" ? "upscale" : "low-res";
    const o = el("option", null,
                 `${c.path} (${kind}, ${c.clips} clip${c.clips === 1 ? "" : "s"})`);
    o.value = c.path;
    return o;
  });
  if (!list.some((c) => c.path === current)) {
    const o = el("option", null, `${current} (no clips found)`);
    o.value = current;
    options.unshift(o);
  }
  const key = options.map((o) => o.value + o.textContent).join("|");
  if (key !== ui.chainsKey) {
    ui.chainsKey = key;
    ui.chainSel.replaceChildren(...options);
  }
  ui.chainSel.value = current;
}

async function loadChains(node) {
  const r = await post("/h3_motion_context/upscale_chains", {});
  if (!r.error) node._h3cm.chains = r.chains || [];
  paintChains(node, true);
}

// ---------------------------------------------------------------------
// settings
// ---------------------------------------------------------------------

function paintSettings(node) {
  const ui = node._h3cm;
  const st = ui.status;
  const pin = st && !st.error ? st.pin : null;
  const drop = st && !st.error ? st.geiru_drop : null;
  dim(ui.pinRow, pin != null, pin != null
    ? `The chain records a ${pin} frame pin, so that is used.`
    : "");
  dim(ui.geiruRow, drop != null, drop != null
    ? `The chain records Geiru drop ${drop ? drop : "off"}, so that is used.`
    : "");
  ui.pinNote.textContent = pin != null
    ? `Pin ${pin}, recorded in the chain.`
    : (st && (st.clips | 0) > 1 && !st.pin_error
      ? "No pin recorded in this chain, set it here to the context_length "
        + "the chain was made with."
      : "");
  const pro = value(node, "codec") === "ProRes";
  for (const r of ui.encodeRows) dim(r, pro, "ProRes has one quality, 422 HQ.");
  const gpu = st?.gpu || [];
  dim(ui.gpuRow, !gpu.length || pro, pro
    ? "ProRes is always encoded on the CPU."
    : "No working NVIDIA encoder found, so videos are encoded on the CPU.");
  ui.outNote.textContent = st && !st.error
    ? `The movie goes to output/${st.output}.`
    : "";
  const scaling = Number(value(node, "upscale")) > 1;
  ui.upscaleNote.textContent = scaling
    ? "The latents are upscaled before the movie is decoded."
    : "1.0x keeps the chain's own resolution.";
  dim(ui.modelRow, !scaling, "Only used when Upscale is above 1.0.");
}

function buildSettings(node) {
  const ui = node._h3cm;
  const pane = el("div", "h3cm-pane");
  ui.outNote = el("div", "h3cm-note");
  ui.pinRow = row("Pin", segmented(node, "pin_length"));
  ui.pinNote = el("div", "h3cm-note");
  ui.geiruRow = row("Geiru drop", segmented(node, "geiru_drop_last"));
  ui.upscaleNote = el("div", "h3cm-note");
  ui.modelRow = row("Model", dropdown(node, "upscale_model"));
  ui.encodeRows = [
    row("CRF", numberBox(node, "crf")),
    row("Speed", dropdown(node, "encoder_speed")),
    row("Audio", segmented(node, "audio_kbps",
                           { 128: "128k", 192: "192k", 256: "256k",
                             320: "320k" }))];
  ui.gpuRow = row("GPU", toggle(node, "gpu_encode"));
  pane.append(
    row("Output", textBox(node, "output_folder",
                          "h3_chain_movie/<chain folder>")),
    ui.outNote,
    row("Upscale", slider(node, "upscale")),
    ui.upscaleNote,
    ui.modelRow,
    ui.pinRow,
    ui.pinNote,
    ui.geiruRow,
    row("Sound", segmented(node, "sound")),
    row("Codec", segmented(node, "codec")),
    ...ui.encodeRows,
    ui.gpuRow,
    row("Frames", toggle(node, "keep_frames", ["keep", "delete"])),
  );
  return pane;
}

// ---------------------------------------------------------------------
// player: the joined movie, with a marker at every join
// ---------------------------------------------------------------------

function playing(node) {
  const ui = node._h3cm;
  const movie = ui.status?.movie;
  if (!movie || ui.status?.error) return null;
  const q = `/view?filename=${encodeURIComponent(movie.filename)}`
    + `&subfolder=${encodeURIComponent(movie.subfolder)}`
    + `&type=output&v=${encodeURIComponent(movie.v)}`;
  return { url: api.apiURL ? api.apiURL(q) : q, which: "movie",
           codec: movie.codec || null, encoder: movie.encoder || null,
           size: movie.size || null, joins: movie.joins || null };
}

function fps(node) {
  return node._h3cm.status?.fps || 24;
}

function frameNow(node) {
  return Math.floor((node._h3cm.video.currentTime || 0) * fps(node) + 1e-6);
}

function seekFrame(node, frame) {
  const v = node._h3cm.video;
  v.pause?.();
  const total = Math.round((v.duration || 0) * fps(node));
  const f = Math.max(0, total ? Math.min(total - 1, frame) : frame);
  // aim at the middle of the frame, so rounding never lands on its edge
  v.currentTime = (f + 0.5) / fps(node);
  paintReadout(node);
}

function togglePlay(node) {
  const v = node._h3cm.video;
  if (v.paused === false) v.pause?.();
  else v.play?.();
}

function nearestJoin(node) {
  const joins = playing(node)?.joins || [];
  if (!joins.length) return null;
  const now = frameNow(node);
  return joins.reduce((a, b) => (Math.abs(b - now) < Math.abs(a - now) ? b : a));
}

function playJoin(node, frame) {
  const v = node._h3cm.video;
  v.currentTime = Math.max(0, frame / fps(node) - JOIN_LEAD_S);
  v.play?.();
}

function stepJoin(node, dir) {
  const joins = playing(node)?.joins || [];
  const now = frameNow(node);
  const lead = Math.round(JOIN_LEAD_S * fps(node));
  // the join being watched counts as current until it has played past
  const pick = dir > 0
    ? joins.find((j) => j - lead > now + 1)
    : [...joins].reverse().find((j) => j - lead < now - 1);
  if (pick != null) playJoin(node, pick);
}

function loopJoin(node) {
  // play one second either side of the nearest join, round and round
  const ui = node._h3cm;
  if (ui.joinLoop) {
    ui.joinLoop = null;
  } else {
    const j = nearestJoin(node);
    if (j == null) return;
    const f = fps(node);
    ui.joinLoop = { join: j, from: Math.max(0, j / f - JOIN_LEAD_S),
                    to: j / f + JOIN_LEAD_S };
    ui.video.currentTime = ui.joinLoop.from;
    ui.video.play?.();
  }
  paint(node);
}

function onKeys(node, e) {
  const t = e.target?.tagName;
  if (t === "INPUT" || t === "SELECT" || t === "TEXTAREA") return;
  if (e.key === " " || e.code === "Space") {
    togglePlay(node);
  } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
    const dir = e.key === "ArrowRight" ? 1 : -1;
    if (e.shiftKey) stepJoin(node, dir);
    else seekFrame(node, frameNow(node) + dir);
  } else if (e.key === "Escape" && node._h3cm.big) {
    closeBig(node);
  } else {
    return;
  }
  e.preventDefault?.();
}

function frameURL(node) {
  // the address the dragged frame is fetched from; the filename part is
  // only the name the drop gets
  const now = playing(node);
  if (!now) return null;
  const frame = frameNow(node);
  const name = `movie_frame_${frame + 1}.png`;
  const f = folders(node);
  const q = "/h3_motion_context/movie_frame"
    + `?chain_folder=${encodeURIComponent(f.chain_folder)}`
    + `&output_folder=${encodeURIComponent(f.output_folder)}`
    + `&frame=${frame}&filename=${encodeURIComponent(name)}`;
  const rel = api.apiURL ? api.apiURL(q) : q;
  const base = typeof location !== "undefined" ? location.href : "http://localhost/";
  return { name, url: new URL(rel, base).href };
}

// full view: the same video element moves into a page-wide view, so it
// keeps playing where it was
function openBig(node) {
  const ui = node._h3cm;
  if (ui.big || !ui.srcNow) return;
  const back = el("div", "h3cm-big");
  back.tabIndex = -1;
  const stage = el("div", "h3cm-big-stage");
  const bar = el("div", "h3cm-big-bar");
  const readout = el("span", "h3cm-note");
  const hint = el("span", "h3cm-note",
                  "Space play or pause, arrows step a frame, Shift and "
                  + "arrows jump to a join, scroll to zoom, drag to move, "
                  + "double-click to reset, Esc to close.");
  hint.style.flex = "1";
  const close = el("button", null, "Close");
  close.onclick = () => closeBig(node);
  bar.append(readout, hint, close);
  back.append(stage, bar);
  const view = { z: 1, x: 0, y: 0 };
  const apply = () => {
    ui.video.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.z})`;
  };
  stage.addEventListener("wheel", (e) => {
    e.preventDefault?.();
    const r = stage.getBoundingClientRect();
    const cx = e.clientX - r.left - r.width / 2;
    const cy = e.clientY - r.top - r.height / 2;
    const z = Math.max(1, Math.min(12, view.z * Math.exp(-e.deltaY * 0.0015)));
    view.x = cx - (cx - view.x) * (z / view.z);
    view.y = cy - (cy - view.y) * (z / view.z);
    view.z = z;
    if (z === 1) { view.x = 0; view.y = 0; }
    apply();
  }, { passive: false });
  let drag = null;
  stage.addEventListener("pointerdown", (e) => {
    drag = { px: e.clientX, py: e.clientY, x: view.x, y: view.y, moved: false };
    stage.setPointerCapture?.(e.pointerId);
  });
  stage.addEventListener("pointermove", (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.px;
    const dy = e.clientY - drag.py;
    if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true;
    if (drag.moved) { view.x = drag.x + dx; view.y = drag.y + dy; apply(); }
  });
  stage.addEventListener("pointerup", () => {
    // a click without a drag plays or pauses
    if (drag && !drag.moved) togglePlay(node);
    drag = null;
  });
  stage.addEventListener("dblclick", () => {
    view.z = 1; view.x = 0; view.y = 0; apply();
  });
  back.addEventListener("keydown", (e) => onKeys(node, e));
  swallow(back);
  ui.big = { back, readout };
  ui.video.controls = false;
  stage.append(ui.video);
  document.body.appendChild(back);
  back.focus?.();
  paintReadout(node);
}

function closeBig(node) {
  const ui = node._h3cm;
  if (!ui.big) return;
  ui.video.style.transform = "";
  ui.videoBox.append(ui.video);
  ui.big.back.remove?.();
  ui.big = null;
  paint(node);
  fit(node);
}

// A browser copy for a file the browser cannot show (H.265 on most
// systems, ProRes), made on the server once per version of the file.
async function startPreview(node) {
  const ui = node._h3cm;
  const now = playing(node);
  if (!now || ui.proxy?.for === now.url) return;
  const job = ui.proxy = { for: now.url, url: null, error: null,
                           at: ui.video.currentTime || 0 };
  ui.noPicture = false;
  paint(node);
  const gpu = (ui.status?.gpu || []).includes("h264_nvenc")
    && value(node, "gpu_encode") !== false;
  const r = await post("/h3_motion_context/movie_preview",
                       { ...folders(node), gpu });
  if (ui.proxy !== job) return;
  if (r.error) {
    job.error = r.error;
  } else {
    const q = `/view?filename=${encodeURIComponent(r.filename)}`
      + `&subfolder=${encodeURIComponent(r.subfolder)}&type=${r.type || "temp"}`;
    job.url = api.apiURL ? api.apiURL(q) : q;
  }
  paint(node);
  fit(node);
}

function showFrame(v) {
  // a paused video only draws a picture once it has decoded a frame, which
  // a video loaded while hidden never does: seeking to where it already is
  // makes it decode and draw that frame
  if (!v || !v.paused || !(v.readyState >= 1)) return;
  const end = Number.isFinite(v.duration) ? v.duration : 0;
  const t = Math.max(v.currentTime || 0, 0.001);
  try { v.currentTime = end ? Math.min(t, Math.max(0, end - 0.001)) : t; }
  catch (e) { /* not seekable yet: the next load draws it */ }
}

function infoLine(node) {
  const ui = node._h3cm;
  const now = playing(node);
  const v = ui.video;
  if (!now || !ui.srcNow || !v.videoWidth) return "";
  const parts = [`${v.videoWidth}x${v.videoHeight}`, `${fps(node)} fps`];
  if (now.codec) {
    const how = ENCODERS[now.encoder];
    parts.push(how ? `${now.codec} (${how})` : now.codec);
  }
  if (now.size) parts.push(fmtBytes(now.size));
  if (ui.proxy?.url && ui.proxy.for === now.url) {
    parts.push("playing a browser copy, the file itself is unchanged");
  }
  return parts.join(", ");
}

function paintReadout(node) {
  const ui = node._h3cm;
  const v = ui.video;
  const total = Math.round((v.duration || 0) * fps(node));
  const now = Math.min(total, frameNow(node) + 1);
  ui.readout.textContent = total ? `${now} / ${total}` : "";
  ui.readout.title = total ? `Frame ${now} of ${total}` : "";
  if (ui.big) ui.big.readout.textContent = total ? `Frame ${now} / ${total}` : "";
  paintTransport(node);
}

// The panel's own play bar. The browser's built-in controls only show
// while the browser sees the mouse moving over the video, and the canvas
// around a node catches much of that, so they kept vanishing. This bar is
// always there.
function paintTransport(node) {
  const ui = node._h3cm;
  const t = ui.transport;
  if (!t) return;
  const v = ui.video;
  const dur = Number.isFinite(v.duration) ? v.duration : 0;
  t.play.textContent = v.paused === false ? "❚❚" : "▶";
  t.play.title = v.paused === false ? "Pause (Space)" : "Play (Space)";
  if (!t.seeking) t.seek.value = dur ? String(Math.round(v.currentTime / dur * 1000)) : "0";
  fillRange(t.seek);
  t.seek.disabled = !dur;
  t.time.textContent = `${clock(v.currentTime)} / ${clock(dur)}`;
  const quiet = v.muted || v.volume === 0;
  t.mute.textContent = quiet ? "🔇" : "🔊";
  t.mute.title = quiet ? "Sound off. Click for sound." : "Click to mute.";
  t.vol.value = String(v.muted ? 0 : v.volume);
  fillRange(t.vol);
}

// the filled part of a slider's track, drawn from its value, so it runs
// exactly from the start to the handle
function fillRange(input) {
  const min = Number(input.min) || 0;
  const max = Number(input.max) || 1;
  const pct = ((Number(input.value) - min) / (max - min || 1)) * 100;
  input.style.setProperty("--pct", `${Math.max(0, Math.min(100, pct))}%`);
}

// the join markers, drawn on the seek bar itself
function paintMarks(node) {
  const ui = node._h3cm;
  const joins = playing(node)?.joins;
  const dur = ui.video.duration;
  const key = `${(joins || []).join(",")}@${dur}`;
  if (key === ui.marksKey) return;
  ui.marksKey = key;
  ui.marks.classList.toggle("h3cm-hide", !joins?.length || !dur);
  if (!joins?.length || !dur) {
    ui.marks.replaceChildren();
    return;
  }
  ui.marks.replaceChildren(...joins.map((j, k) => {
    const m = el("span", "h3cm-mark");
    m.style.left = `${Math.min(100, (j / fps(node)) / dur * 100)}%`;
    m.title = `Join ${k + 1}: clip ${k + 1} to clip ${k + 2}, frame ${j + 1}. `
      + "Click to watch it.";
    m.onclick = () => playJoin(node, j);
    return m;
  }));
}

function paintPlayer(node) {
  const ui = node._h3cm;
  const now = playing(node);
  const url = now?.url || null;
  if (url !== ui.playUrl) {
    ui.playUrl = url;
    ui.noPicture = false;
    ui.joinLoop = null;
    if (ui.proxy && ui.proxy.for !== url) ui.proxy = null;
  }
  // while a browser copy is being made, nothing plays
  const proxy = ui.proxy && ui.proxy.for === url ? ui.proxy : null;
  const src = proxy ? proxy.url : url;
  if (src !== ui.srcNow) {
    ui.srcNow = src;
    if (src) {
      ui.resumeAt = proxy?.url ? proxy.at : 0;
      ui.video.removeAttribute?.("poster");
      ui.video.src = src;
    } else {
      if (ui.big) closeBig(node);
      ui.video.removeAttribute?.("src");
      ui.video.load?.();
    }
  }
  const showing = !!src && !ui.noPicture;
  // the screen and the controls stay where they are; with nothing to play
  // the screen is black and the controls are greyed
  ui.video.classList.toggle("h3cm-hide", !showing);
  ui.transport.row.classList.toggle("h3cm-off", !showing);
  ui.icons.classList.toggle("h3cm-off", !showing);
  ui.info.textContent = showing ? infoLine(node) : "";
  const st = ui.status;
  const kind = now?.codec ? now.codec + " " : "";
  const problem = ui.noPicture || !!proxy?.error || !!st?.error;
  ui.playNote.classList.toggle("h3cm-hide", showing && !problem);
  ui.playNote.classList.toggle("h3cm-err", problem);
  ui.playNote.textContent = proxy?.error
    ? `Couldn't make a browser copy of this ${kind}file: ${proxy.error}`
    : ui.noPicture
    ? `This browser can't show the picture of this ${kind}file. Open it `
      + "in a video player, or switch Codec to H.264."
    : proxy && !proxy.url
    ? `This ${kind}file doesn't play in the browser, so a browser copy is `
      + "being made for the player. The file itself is unchanged."
    : !st ? "Looking at the chain…"
    : st.error ? st.error
    : !(st.clips | 0) ? "No clips in this chain yet."
    : "No movie yet. Press Recreate movie to join the clips.";
  const noJoins = !now?.joins?.length;
  ui.joinPrev.disabled = ui.joinNext.disabled = ui.joinLoopBtn.disabled = noJoins;
  ui.joinLoopBtn.classList.toggle("on", !!ui.joinLoop);
  ui.joinLoopBtn.title = ui.joinLoop
    ? `Looping the join at frame ${ui.joinLoop.join + 1}. Click to stop.`
    : noJoins ? "Join buttons work on a movie with more than one clip."
    : "Play a second either side of the nearest join, over and over.";
  ui.loopBtn.classList.toggle("on", !!ui.video.loop);
  ui.speedBtn.textContent = SPEED_LABEL[ui.speed] || "1x";
  ui.speedBtn.classList.toggle("on", ui.speed !== 1);
  paintMarks(node);
  paintReadout(node);
}

function buildPlayer(node) {
  const ui = node._h3cm;
  const pane = el("div", "h3cm-pane");

  ui.video = el("video", "h3cm-hide");
  // the panel draws its own play bar (paintTransport)
  ui.video.controls = false;
  ui.video.preload = "metadata";
  ui.video.playsInline = true;
  ui.video.tabIndex = 0;
  ui.speed = 1;
  ui.video.addEventListener("loadedmetadata", () => {
    ui.video.playbackRate = ui.video.defaultPlaybackRate = ui.speed;
    if (!ui.video.videoWidth) {
      // sound but no picture: the browser cannot decode this codec, so
      // the player asks for a browser copy, once
      ui.video.pause?.();
      if (!ui.proxy) { startPreview(node); return; }
      ui.noPicture = true;
    } else if (ui.resumeAt) {
      ui.video.currentTime = ui.resumeAt;
      ui.resumeAt = 0;
    } else {
      showFrame(ui.video);
    }
    paint(node);
    fit(node);
  });
  ui.video.addEventListener("error", () => {
    // the browser could not open the file at all (ProRes in most of them)
    if (!ui.srcNow) return;
    if (!ui.proxy) { startPreview(node); return; }
    ui.noPicture = true;
    paint(node);
  });
  ui.video.addEventListener("timeupdate", () => {
    const loop = ui.joinLoop;
    if (loop && (ui.video.currentTime >= loop.to
                 || ui.video.currentTime < loop.from - 0.05)) {
      ui.video.currentTime = loop.from;
    }
    paintReadout(node);
  });
  ui.video.addEventListener("seeked", () => paintReadout(node));
  // a click on the picture plays or pauses (the full view has its own)
  ui.video.addEventListener("click", () => { if (!ui.big) togglePlay(node); });

  // the screen: always there, always square, only as wide as the node.
  // The movie is fitted inside it, with black bars, so the panel never
  // changes size with the movie's shape. Empty, it is just black.
  ui.videoBox = el("div", "h3cm-screen");
  ui.videoBox.append(ui.video);

  // the play bar, with the join markers on the seek bar itself
  const tRow = el("div", "h3cm-transport");
  const tPlay = el("button");
  tPlay.onclick = () => togglePlay(node);
  const seekBox = el("div", "h3cm-seekbox");
  const tSeek = el("input", "seek");
  tSeek.type = "range"; tSeek.min = "0"; tSeek.max = "1000"; tSeek.step = "1";
  tSeek.value = "0";
  tSeek.title = "Drag to move through the video. The marks are the joins: click one to watch it.";
  ui.marks = el("div", "h3cm-marks h3cm-hide");
  seekBox.append(tSeek, ui.marks);
  const tTime = el("span", "time");
  const tMute = el("button");
  const tVol = el("input", "vol");
  tVol.type = "range"; tVol.min = "0"; tVol.max = "1"; tVol.step = "0.05";
  tVol.title = "Volume.";
  ui.transport = { row: tRow, play: tPlay, seek: tSeek, time: tTime,
                   mute: tMute, vol: tVol, seeking: false };
  const seekTo = () => {
    const dur = ui.video.duration;
    if (Number.isFinite(dur) && dur > 0) {
      ui.video.currentTime = (Number(tSeek.value) / 1000) * dur;
    }
  };
  tSeek.addEventListener("input", () => {
    ui.transport.seeking = true; fillRange(tSeek); seekTo();
  });
  tSeek.addEventListener("change", () => { seekTo(); ui.transport.seeking = false; });
  tSeek.addEventListener("pointerup", () => { ui.transport.seeking = false; });
  tMute.onclick = () => {
    if (ui.video.muted || ui.video.volume === 0) {
      ui.video.muted = false;
      if (ui.video.volume === 0) ui.video.volume = 0.5;
    } else {
      ui.video.muted = true;
    }
  };
  tVol.addEventListener("input", () => {
    fillRange(tVol);
    ui.video.volume = Number(tVol.value);
    ui.video.muted = ui.video.volume === 0;
  });
  tRow.append(tPlay, seekBox, tTime, tMute, tVol);
  for (const type of ["play", "pause", "volumechange", "durationchange",
                      "loadedmetadata", "emptied"]) {
    ui.video.addEventListener(type, () => paintTransport(node));
  }

  // one row of small buttons, each explained by its hover tip
  ui.icons = el("div", "h3cm-icons");
  const icon = (text, title, onclick) => {
    const b = el("button", null, text);
    b.title = title;
    b.onclick = onclick;
    return b;
  };
  const back = icon("‹", "Back one frame (Left arrow).",
                    () => seekFrame(node, frameNow(node) - 1));
  const fwd = icon("›", "Forward one frame (Right arrow).",
                   () => seekFrame(node, frameNow(node) + 1));
  ui.joinPrev = icon("«", "Play the join before this one, from a second "
                     + "ahead of it (Shift and Left arrow).",
                     () => stepJoin(node, -1));
  ui.joinNext = icon("»", "Play the next join, from a second ahead of "
                     + "it (Shift and Right arrow).",
                     () => stepJoin(node, 1));
  ui.joinLoopBtn = icon("⟲ J", "", () => loopJoin(node));
  ui.loopBtn = icon("↻", "Play on repeat.",
                    () => { ui.video.loop = !ui.video.loop; paint(node); });
  ui.speedBtn = icon("1x", "Playback speed: click for 1/2, then 1/4, then back to 1x.",
                     () => {
                       const k = SPEEDS.indexOf(ui.speed);
                       ui.speed = SPEEDS[(k + 1) % SPEEDS.length];
                       ui.video.playbackRate = ui.video.defaultPlaybackRate = ui.speed;
                       paint(node);
                     });
  const dragEl = el("span", "h3cm-drag", "⇩ PNG");
  dragEl.draggable = true;
  dragEl.title = "Press and drag this, not the picture. It carries the frame on screen out as a full-size PNG: drop it onto the canvas, onto a Load Image node, or into a folder.";
  dragEl.addEventListener("dragstart", (e) => {
    const f = frameURL(node);
    if (!f || !e.dataTransfer) { e.preventDefault?.(); return; }
    ui.video.pause?.();
    e.dataTransfer.setData("text/uri-list", f.url);
    e.dataTransfer.setData("text/plain", f.url);
    e.dataTransfer.setData("DownloadURL", `image/png:${f.name}:${f.url}`);
    e.dataTransfer.effectAllowed = "copy";
  });
  const bigBtn = icon("⤢", "Fill the page with the player. Scroll to zoom, drag to move around, double-click to reset, Esc to close.",
                      () => openBig(node));
  ui.readout = el("span", "h3cm-readout");
  ui.icons.append(back, fwd, ui.joinPrev, ui.joinNext, ui.joinLoopBtn,
                  ui.loopBtn, ui.speedBtn, dragEl, bigBtn, ui.readout);

  ui.info = el("div", "h3cm-note");
  ui.playNote = el("div", "h3cm-note");
  pane.append(ui.videoBox, tRow, ui.icons, ui.info, ui.playNote);
  pane.addEventListener("keydown", (e) => onKeys(node, e));
  pane.addEventListener("keyup", (e) => {
    // Space on a player button plays or pauses rather than pressing it
    if (e.key === " " || e.code === "Space") e.preventDefault?.();
  });
  return pane;
}

// ---------------------------------------------------------------------
// painting
// ---------------------------------------------------------------------

function paintTabs(node) {
  const ui = node._h3cm;
  const tab = node.properties?.h3cm_tab === "settings" ? "settings" : "player";
  ui.tabPlayer.classList.toggle("on", tab === "player");
  ui.tabSettings.classList.toggle("on", tab === "settings");
  ui.playerPane.classList.toggle("h3cm-hide", tab !== "player");
  ui.settingsPane.classList.toggle("h3cm-hide", tab !== "settings");
}

function paint(node) {
  const ui = node._h3cm;
  if (!ui) return;
  if (ui.stage !== ui.lastStage) {
    // a new message: it stays on the status line for a while
    ui.lastStage = ui.stage;
    ui.stageAt = Date.now();
  }

  // the main button
  const main = mainAction(node);
  ui.mainKind = main.kind;
  ui.mainText.textContent = main.text;
  ui.mainBtn.title = main.title || "";
  ui.mainBtn.disabled = !main.enabled;
  ui.mainBtn.classList.toggle("primary", main.enabled && main.kind !== "stop");
  ui.mainBtn.classList.toggle("stop", main.kind === "stop");

  // the status line
  const line = statusLine(node);
  ui.statusEl.textContent = line.text;
  ui.statusEl.title = line.title || line.text;
  ui.statusEl.classList.toggle("h3cm-err", line.cls === "h3cm-err");

  // where the movie goes, beside the chain picker
  const st = ui.status;
  ui.topNote.textContent = st && !st.error ? `→ ${st.output}` : "";
  ui.topNote.title = chainLine(node);

  paintTabs(node);
  paintSettings(node);
  for (const f of ui.paints) f();
  paintPlayer(node);
}

function fit(node) {
  requestAnimationFrame(() => app.graph?.setDirtyCanvas?.(true, true));
}

// ---------------------------------------------------------------------
// status and runs
// ---------------------------------------------------------------------

function changed(node) {
  // a setting changed: repaint now, check the folder once typing settles
  paint(node);
  fit(node);
  clearTimeout(node._h3cm.settle);
  node._h3cm.settle = setTimeout(() => refresh(node), SETTLE_MS);
}

async function refresh(node) {
  const ui = node?._h3cm;
  if (!ui) return null;
  if (ui.fetching) {
    // a setting changed mid-check: look once more when this one is back
    ui.again = true;
    return ui.status;
  }
  ui.fetching = true;
  try {
    ui.status = await post("/h3_motion_context/movie_status", folders(node));
  } finally {
    ui.fetching = false;
  }
  paint(node);
  fit(node);
  if (ui.again) {
    ui.again = false;
    return refresh(node);
  }
  return ui.status;
}

// Queue this node alone, with whatever feeds it: making the movie never
// re-runs the low-res chain or any other output node in the workflow.
async function queue(node) {
  const ui = node._h3cm;
  ui.awaiting = true;
  ui.mode = "movie";
  ui.stage = "Making the movie: queued";
  ui.stageAt = Date.now();
  live = node;
  paint(node);
  try {
    const p = await app.graphToPrompt();
    const out = p?.output || {};
    const mine = Object.keys(out).filter(
      (k) => out[k]?.class_type === NODE && isThisNode(node, k));
    const key = mine.find((k) => k === String(node.id)) || mine[0];
    if (!key) {
      throw new Error("this node is not in the workflow that would run "
                      + "(is it bypassed or muted?)");
    }
    const keep = {};
    const todo = [key];
    while (todo.length) {
      const id = todo.pop();
      if (keep[id] || !out[id]) continue;
      const spec = { ...out[id], inputs: { ...out[id].inputs } };
      keep[id] = spec;
      for (const v of Object.values(spec.inputs)) {
        if (Array.isArray(v) && v.length === 2 && out[String(v[0])]) {
          todo.push(String(v[0]));
        }
      }
    }
    await api.queuePrompt(0, { output: keep, workflow: p.workflow });
  } catch (e) {
    stop(node, `Could not queue: ${e?.message || e}`);
  }
}

function stop(node, stage) {
  if (!node?._h3cm) return;
  node._h3cm.awaiting = false;
  node._h3cm.runActive = false;
  node._h3cm.mode = null;
  if (stage !== undefined) {
    node._h3cm.stage = stage;
    node._h3cm.stageAt = Date.now();
  }
  if (live === node) live = null;
  paint(node);
}

async function stopRun(node) {
  const ui = node._h3cm;
  if (!ui.awaiting) return;
  ui.mode = null;
  try { await api.interrupt(); } catch (err) { /* already stopped */ }
}

function runMain(node) {
  const kind = node._h3cm.mainKind;
  if (kind === "stop") return stopRun(node);
  if (kind === "movie") return queue(node);
  return null;
}

let live = null;

async function onPromptDone(ok) {
  // any finished run can have made a new chain or movie, so every panel
  // looks again
  const node = live;
  for (const other of panelNodes()) {
    other._h3cm.runActive = false;
    loadChains(other);
    if (other !== node) refresh(other);
  }
  if (!node?._h3cm?.awaiting) {
    if (node) refresh(node);
    return;
  }
  if (!ok) {
    stop(node, node._h3cm.stage ? `Stopped. ${node._h3cm.stage}` : "Stopped.");
    refresh(node);
    return;
  }
  stop(node, "The movie is made.");
  refresh(node);
}

api.addEventListener("execution_success", () => onPromptDone(true));
api.addEventListener("execution_error", () => onPromptDone(false));
api.addEventListener("execution_interrupted", () => onPromptDone(false));

api.addEventListener("h3mc.movie", (e) => {
  const d = e.detail || {};
  for (const node of panelNodes()) {
    if (!isThisNode(node, d.node)) continue;
    node._h3cm.stage = d.stage === "done" ? "The movie is made." : d.stage;
    node._h3cm.stageAt = Date.now();
    node._h3cm.runActive = d.stage !== "done";
    paint(node);
  }
});

// keep the status current while the tab is in view; one small folder
// lookup per panel, skipped while the tab is in the background
setInterval(() => {
  if (document.visibilityState !== "visible") return;
  for (const node of panelNodes()) refresh(node);
}, POLL_MS);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible") return;
  for (const node of panelNodes()) refresh(node);
});

// ---------------------------------------------------------------------
// building the panel
// ---------------------------------------------------------------------

function build(node) {
  injectCss();
  node.properties ||= {};
  const root = el("div", "h3cm");
  const ui = node._h3cm = {
    root, paints: [], mode: null, awaiting: false, runActive: false,
    stage: "", stageAt: 0,
    status: null, chains: null, chainsKey: "", fetching: false, again: false,
    settle: null, lastStage: null, playUrl: null, srcNow: null,
    resumeAt: 0, speed: 1, proxy: null, noPicture: false, joinLoop: null,
    marksKey: "", big: null,
  };

  // chain picker, with the movie's folder beside it
  ui.chainSel = tip(el("select"), "chain_folder");
  ui.chainSel.style.flex = "1";
  ui.chainSel.onfocus = () => loadChains(node);
  ui.chainSel.onchange = () => {
    setValue(node, "chain_folder", ui.chainSel.value);
    changed(node);
  };
  ui.topNote = el("span", "h3cm-size");
  const chainRow = el("div", "h3cm-row");
  chainRow.append(ui.chainSel, ui.topNote);

  // the one status line
  ui.statusEl = el("div", "h3cm-status");

  // the main button
  const actions = el("div", "h3cm-actions");
  ui.mainBtn = el("button", "h3cm-main");
  ui.mainText = el("span", "tx");
  ui.mainBtn.append(ui.mainText);
  ui.mainBtn.onclick = () => runMain(node);
  actions.append(ui.mainBtn);

  // tabs
  const tabs = el("div", "h3cm-tabs");
  ui.tabPlayer = el("button", "h3cm-tab", "Player");
  ui.tabSettings = el("button", "h3cm-tab", "Settings");
  const pick = (tab) => {
    node.properties.h3cm_tab = tab;
    paint(node);
    fit(node);
  };
  ui.tabPlayer.onclick = () => pick("player");
  ui.tabSettings.onclick = () => pick("settings");
  tabs.append(ui.tabPlayer, ui.tabSettings);

  ui.playerPane = buildPlayer(node);
  ui.settingsPane = buildSettings(node);

  root.append(chainRow, ui.statusEl, actions, tabs,
              ui.playerPane, ui.settingsPane);
  swallow(root);
  // the wheel scrolls the panel, never zooms the canvas under it
  root.addEventListener("wheel", (e) => e.stopPropagation(), { passive: true });

  // ComfyUI takes a panel off the page when its node leaves the screen or
  // its tab is switched away. Back on screen, a paused video can come back
  // black, so it is asked to draw its frame again.
  if (typeof IntersectionObserver === "function") {
    ui.seen = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting) && ui.srcNow) {
        showFrame(ui.video);
      }
    });
    ui.seen.observe(root);
  }

  node.addDOMWidget("h3cm_panel", "H3CM", root, {
    serialize: false,
    hideOnZoom: false,
  });
  hideWidgets(node);
  paint(node);
}

app.registerExtension({
  name: "h3_motion_context.chain_movie",
  async beforeRegisterNodeDef(nodeType, nodeData) {
    if (nodeData.name !== NODE) return;
    readTips(nodeData);
    const onNodeCreated = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function () {
      const r = onNodeCreated?.apply(this, arguments);
      build(this);
      if (this.size) {
        this.setSize([Math.max(this.size[0], START_SIZE[0]),
                      Math.max(this.size[1], START_SIZE[1])]);
      }
      setTimeout(() => { loadChains(this); refresh(this); }, 300);
      return r;
    };
    const onRemoved = nodeType.prototype.onRemoved;
    nodeType.prototype.onRemoved = function () {
      this._h3cm?.seen?.disconnect();
      return onRemoved?.apply(this, arguments);
    };
    const onConfigure = nodeType.prototype.onConfigure;
    nodeType.prototype.onConfigure = function () {
      const r = onConfigure?.apply(this, arguments);
      hideWidgets(this);
      setTimeout(() => { paint(this); refresh(this); }, 300);
      return r;
    };
  },
});
