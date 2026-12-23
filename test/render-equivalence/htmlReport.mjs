/**
 * Interactive HTML report for a commit-vs-commit comparison.
 *
 * writeHtmlReport() writes one self-contained HTML file (no dependencies, all
 * CSS and JS inline). The screenshots are not embedded: they're referenced by
 * paths relative to the HTML file, so serve the directory that holds both,
 * e.g. `npx serve test/render-equivalence/snapshots`.
 *
 * The page has a sidebar with the run's details and one button per scenario
 * (green: same render, orange: differs or not comparable). The main panel shows
 * the selected scenario: the text the command printed for it, then an image
 * wipe between the two screenshots.
 */

import { writeFileSync } from "node:fs";
import path from "node:path";

/**
 * @param {string} outPath   where to write the HTML file
 * @param {object} report
 *   info:      [[key, value], ...] shown at the top of the sidebar
 *   header:    lines printed before the scenarios
 *   footer:    lines printed after them
 *   scenarios: [{ id, status: "pass"|"fail", lines: [...], pngA, pngB, screenshots }]
 *              pngA/pngB are absolute paths (or null if missing)
 *   labelA, labelB
 */
export function writeHtmlReport(outPath, report) {
  const dir = path.dirname(outPath);
  const rel = (p) => (p ? path.relative(dir, p).split(path.sep).map(encodeURIComponent).join("/") : null);
  const data = {
    ...report,
    scenarios: report.scenarios.map((s) => ({ ...s, pngA: rel(s.pngA), pngB: rel(s.pngB) })),
  };
  // Escape "<" so no string in the data can close the <script> element.
  const json = JSON.stringify(data).replace(/</g, "\\u003c");
  const title = `render-equiv: ${report.labelA} vs ${report.labelB}`;
  writeFileSync(outPath, TEMPLATE.replace("__TITLE__", escapeHtml(title)).replace("__DATA__", () => json));
}

const escapeHtml = (s) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

const TEMPLATE = String.raw`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>__TITLE__</title>
<style>
  * { box-sizing: border-box; }
  html, body { margin: 0; height: 100%; font: 14px/1.4 system-ui, -apple-system, sans-serif; color: #222; }
  body { display: flex; }
  #sidebar { width: 300px; flex: none; height: 100%; overflow-y: auto; background: #f4f4f4; border-right: 1px solid #ddd; padding: 12px; }
  #sidebar h1 { font-size: 15px; margin: 0 0 8px; }
  #info { width: 100%; border-collapse: collapse; font-size: 12px; margin-bottom: 8px; }
  #info td { padding: 2px 4px; vertical-align: top; word-break: break-all; }
  #info td:first-child { color: #666; white-space: nowrap; word-break: normal; }
  #summary { font-size: 12px; margin: 8px 0 12px; }
  #list { display: flex; flex-direction: column; gap: 4px; }
  #list button { text-align: left; border: 2px solid transparent; border-radius: 4px; padding: 6px 8px; cursor: pointer; color: #fff;
    font: 12px/1.3 ui-monospace, SFMono-Regular, Menlo, monospace; word-break: break-all; }
  #list button.pass { background: #2e8b57; }
  #list button.fail { background: #e07b00; }
  #list button:hover { filter: brightness(1.1); }
  #list button.selected { border-color: #000; box-shadow: 0 0 0 1px #fff inset; }
  #main { flex: 1; min-width: 0; height: 100%; display: flex; flex-direction: column; }
  #topbar { flex: none; display: flex; align-items: center; gap: 8px; padding: 8px 12px; border-bottom: 1px solid #ddd; }
  #topbar h2 { font: 600 14px ui-monospace, SFMono-Regular, Menlo, monospace; margin: 0 12px 0 0; }
  #topbar .spacer { flex: 1; }
  #topbar label { font-size: 12px; color: #444; }
  #content { flex: 1; overflow: auto; padding: 12px; }
  pre { margin: 0 0 16px; padding: 8px; background: #f7f7f7; border: 1px solid #e4e4e4; border-radius: 4px; font: 12px/1.45 ui-monospace, SFMono-Regular, Menlo, monospace; white-space: pre-wrap; word-break: break-all; }
  .labels { display: flex; justify-content: space-between; font: 12px ui-monospace, SFMono-Regular, Menlo, monospace; margin-bottom: 4px; }
  .note { color: #666; font-size: 12px; margin-bottom: 8px; }
  .missing { color: #b00; }
  /* Wipe: both images share one grid cell, so the box is as tall as the taller one. */
  .wipe { position: relative; display: grid; line-height: 0; cursor: ew-resize; overflow: hidden; user-select: none; touch-action: none; outline: 1px solid #ccc; }
  .wipe img { grid-area: 1 / 1; width: 100%; height: auto; display: block; pointer-events: none; align-self: start; background: #fff; }
  .wipe.actual { width: max-content; }
  .wipe.actual img { width: auto; }
  .wipe .handle { position: absolute; top: 0; bottom: 0; width: 3px; margin-left: -1.5px; background: #000; pointer-events: none; }
  .wipe .grip { position: absolute; left: 50%; overflow: visible; }
</style>
</head>
<body>
<nav id="sidebar">
  <h1>Render equivalence</h1>
  <table id="info"></table>
  <div id="summary"></div>
  <div id="list"></div>
</nav>
<main id="main">
  <div id="topbar">
    <h2 id="scnTitle"></h2>
    <span class="spacer"></span>
    <label id="actualWrap"><input type="checkbox" id="actual"> actual size</label>
  </div>
  <div id="content"></div>
</main>
<script type="application/json" id="data">__DATA__</script>
<script>
"use strict";
const DATA = JSON.parse(document.getElementById("data").textContent);
const state = { id: null, pct: 50, actual: false };
const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };

// Sidebar
for (const [k, v] of DATA.info) $("info").append(el("tr", {}, el("td", { textContent: k }), el("td", { textContent: v })));
const nPass = DATA.scenarios.filter((s) => s.status === "pass").length;
$("summary").textContent = nPass + "/" + DATA.scenarios.length + " scenarios render the same.";
const buttons = new Map();
for (const s of DATA.scenarios) {
  const b = el("button", { textContent: s.id, className: s.status, title: s.status === "pass" ? "same render" : "differs" });
  b.addEventListener("click", () => select(s.id));
  buttons.set(s.id, b);
  $("list").append(b);
}

$("actual").addEventListener("change", (e) => { state.actual = e.target.checked; render(); });

function select(id) {
  state.id = id;
  history.replaceState(null, "", "#" + encodeURIComponent(id));
  render();
}

function render() {
  const s = DATA.scenarios.find((x) => x.id === state.id);
  for (const [id, b] of buttons) b.classList.toggle("selected", id === state.id);
  $("scnTitle").textContent = s ? s.id : "";
  const content = $("content");
  if (!s) { content.replaceChildren(el("p", { textContent: "Select a scenario." })); return; }
  const diff = el("pre", { textContent: s.lines.join("\n") });
  wipe = null;
  if (!s.pngA || !s.pngB) {
    content.replaceChildren(diff, el("p", { className: "missing", textContent: "Screenshot missing for " + (s.pngA ? DATA.labelB : DATA.labelA) + "." }));
    return;
  }
  const note = el("div", { className: "note", textContent:
    "Screenshots " + s.screenshots + ". Drag to wipe (or use ←/→ with Shift); ↑/↓ change scenario." });
  const labels = el("div", { className: "labels" },
    el("span", { textContent: "◀ A: " + DATA.labelA }), el("span", { textContent: "B: " + DATA.labelB + " ▶" }));
  const mount = el("div");
  content.replaceChildren(diff, note, labels, mount);
  wipe = renderWipe(mount, { lhs: s.pngA, rhs: s.pngB, actual: state.actual, pct: state.pct, onChange: (p) => { state.pct = p; } });
}

// Image wipe: lhs fully visible at the left edge, rhs revealed to the right.
const HANDLE_SIZE = 2.5; // triangle size multiplier
const HANDLE_SPACING = 15; // px from the dividing line to each arrow's inner edge
let wipe = null;
function renderWipe(mount, { lhs, rhs, actual, pct, onChange }) {
  const box = el("div", { className: "wipe" + (actual ? " actual" : "") });
  const under = el("img", { src: rhs, draggable: false, alt: "B" });
  const over = el("img", { src: lhs, draggable: false, alt: "A" });
  const handle = el("div", { className: "handle" });
  const len = 6 * HANDLE_SIZE, half = 6 * HANDLE_SIZE, base = HANDLE_SPACING, tip = base + len;
  const extent = Math.ceil(tip + 2);
  const d = "M " + -base + " " + -half + " L " + -tip + " 0 L " + -base + " " + half + " Z " +
            "M " + base + " " + -half + " L " + tip + " 0 L " + base + " " + half + " Z";
  const grip = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  grip.setAttribute("viewBox", -extent + " " + -extent + " " + 2 * extent + " " + 2 * extent);
  grip.setAttribute("width", 2 * extent);
  grip.setAttribute("height", 2 * extent);
  grip.setAttribute("class", "grip");
  grip.style.margin = -extent + "px";
  grip.innerHTML = '<path stroke="#fff" stroke-width="1.5" fill="#000" d="' + d + '"></path>';
  handle.append(grip);
  box.append(under, over, handle);
  mount.replaceChildren(box);

  // The grip follows the pointer vertically, so it stays in view on tall screenshots.
  let gripY = 200;
  const apply = () => {
    over.style.clipPath = "inset(0 " + (100 - pct) + "% 0 0)";
    handle.style.left = pct + "%";
    grip.style.top = gripY + "px";
    onChange(pct);
  };
  const set = (p) => { pct = Math.min(100, Math.max(0, p)); apply(); };
  const moveTo = (e) => {
    const r = box.getBoundingClientRect();
    gripY = e.clientY - r.top;
    set(((e.clientX - r.left) / r.width) * 100);
  };
  let dragging = false;
  box.addEventListener("pointerdown", (e) => { dragging = true; box.setPointerCapture(e.pointerId); moveTo(e); });
  box.addEventListener("pointermove", (e) => { if (dragging) moveTo(e); });
  const stop = (e) => { dragging = false; if (box.hasPointerCapture(e.pointerId)) box.releasePointerCapture(e.pointerId); };
  box.addEventListener("pointerup", stop);
  box.addEventListener("pointercancel", stop);
  apply();
  return { set: (p) => set(p), get: () => pct };
}

// Keyboard: ↑/↓ change scenario, Shift+←/→ nudge the wipe.
document.addEventListener("keydown", (e) => {
  if (e.target.tagName === "INPUT") return;
  const ids = DATA.scenarios.map((s) => s.id);
  const i = ids.indexOf(state.id);
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    const j = Math.min(ids.length - 1, Math.max(0, i + (e.key === "ArrowDown" ? 1 : -1)));
    select(ids[j]);
    buttons.get(ids[j]).scrollIntoView({ block: "nearest" });
  } else if (e.shiftKey && (e.key === "ArrowLeft" || e.key === "ArrowRight") && wipe) {
    e.preventDefault();
    wipe.set(wipe.get() + (e.key === "ArrowRight" ? 5 : -5));
  }
});

// Initial selection: the URL hash, else the first differing scenario, else the first.
const fromHash = decodeURIComponent(location.hash.slice(1));
const initial = DATA.scenarios.find((s) => s.id === fromHash) || DATA.scenarios.find((s) => s.status !== "pass") || DATA.scenarios[0];
if (initial) select(initial.id); else render();
</script>
</body>
</html>
`;
