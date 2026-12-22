/**
 * Capture and compare the rendered phyloTree SVG DOM, plus the entropy and
 * frequencies panels.
 *
 * Used by renderEquivalence.mjs to assert that an incrementally-updated view
 * (phylotree.change() etc) is identical to a from-scratch full render of the same
 * state, and by crossCommit.mjs to compare two commits' renders (with a numeric
 * tolerance; see compare()).
 *
 * Tree: captures the geometry/colour-critical, stable-id elements (tips, branch
 * stems/tees, confidence lines) plus label groups, reading BOTH inline style and
 * attribute (style wins, per CSS precedence) and normalizing values so cosmetic
 * draw-vs-update differences (e.g. stroke-width "2" vs "2px") don't register.
 *
 * Tree streams and grid (streamtree areas, connectors and labels; grid lines,
 * grid/axis text and the temporal window) are recorded the same way as panels,
 * per group, within each tree <svg>.
 *
 * Panels (entropy, frequencies): their elements mostly have no stable ids, so
 * every element under the panel's <svg> is serialised to a record (its tag/class
 * ancestry plus geometry/colour/text attributes, numbers rounded to 0.1) and the
 * two sides are compared as multisets, i.e. independent of DOM order. A panel
 * that isn't rendered is recorded as `null`; both sides must agree on that too.
 */

/**
 * Runs in the browser: serialise the entropy + frequencies panels, and the tree's
 * streams and grid (TREE_GROUPS), as lists of element records.
 * Passed directly to page.evaluate, so it must be self-contained (no closures).
 */
function snapshotRecordsInPage() {
  const PANELS = { entropy: "#d3entropyParent", frequencies: "#d3frequenciesSVG" };
  // Groups within each tree <svg>, keyed by the class name they're reported under.
  // Groups may be absent (e.g. no streams) or, for #streams, duplicated after
  // streams are turned off and on again; all matches are walked.
  const TREES = ["#MainTree", "#SecondTree"];
  //
  // `skipInvisible`: leave out elements (and their descendants) whose own
  // visibility is "hidden" or opacity is 0, so that only what's on screen is
  // compared. The grid needs this: when the incremental path removes the grid
  // (e.g. switching to unrooted) it hides the old elements rather than deleting
  // them, and the date-filter shading rects keep stale geometry at opacity 0,
  // while a full render has no such elements or attributes. To do the same for
  // streams, set `skipInvisible: true` on `streams` / `streamLabels` (note that
  // stream labels too small to show are drawn with visibility "hidden").
  const TREE_GROUPS = {
    streams: { selectors: ["#streams"], skipInvisible: false }, // g.streamGroup > g.connector > path.connectorPath, g.ripples > path.ripple
    streamLabels: { selectors: ["#stream-labels"], skipInvisible: false }, // text.labelText
    grid: { selectors: ["#majorGrid", "#minorGrid", "#temporalWindow"], skipInvisible: true },
    gridText: { selectors: ["#gridText", "#axisText"], skipInvisible: true },
  };
  const NUMERIC = ["x", "y", "x1", "x2", "y1", "y2", "cx", "cy", "r", "width", "height",
    "opacity", "fill-opacity", "stroke-width", "font-size"];
  const NUMERIC_STRINGS = ["d", "transform", "points"]; // round every number inside
  const STRINGS = ["fill", "stroke", "visibility", "display", "text-anchor", "dominant-baseline"];
  const roundNums = (v) => String(v).replace(/-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi,
    (m) => String(Math.round(parseFloat(m) * 10) / 10));
  const raw = (el, name) => {
    const s = el.style ? el.style.getPropertyValue(name) : "";
    return s !== "" && s != null ? s : el.getAttribute(name) || "";
  };
  const isInvisible = (el) => raw(el, "visibility") === "hidden" || parseFloat(raw(el, "opacity")) === 0;
  /**
   * Append a record for every descendant of `root` to `records`. With
   * `skipInvisible`, invisible elements and their subtrees are left out.
   */
  const walk = (root, path, records, skipInvisible = false) => {
    for (const child of root.children) {
      if (skipInvisible && isInvisible(child)) continue;
      const tag = child.tagName.toLowerCase();
      const cls = (child.getAttribute("class") || "").trim();
      const here = `${path}/${tag}${cls ? "." + cls.split(/\s+/).join(".") : ""}`;
      const rec = { path: here };
      if (child.id) rec.id = child.id;
      for (const a of NUMERIC) { const v = raw(child, a); if (v !== "") rec[a] = roundNums(String(v).replace("px", "")); }
      for (const a of NUMERIC_STRINGS) { const v = raw(child, a); if (v !== "") rec[a] = roundNums(v); }
      for (const a of STRINGS) { const v = raw(child, a); if (v !== "") rec[a] = v; }
      if (tag === "text") {
        rec.text = child.textContent || "";
      } else {
        walk(child, here, records, skipInvisible);
      }
      records.push(JSON.stringify(rec));
    }
  };

  const panels = {};
  for (const [name, sel] of Object.entries(PANELS)) {
    const svg = document.querySelector(sel);
    if (!svg) { panels[name] = null; continue; }
    const card = svg.closest('[id$="Card"]');
    const titleEl = card ? card.querySelector("#CardTitle") : null;
    const records = [];
    walk(svg, "svg", records);
    panels[name] = {
      title: titleEl ? titleEl.textContent || "" : "",
      width: raw(svg, "width"),
      height: raw(svg, "height"),
      records,
    };
  }

  const treeGroups = {};
  for (const [name, { selectors, skipInvisible }] of Object.entries(TREE_GROUPS)) {
    const records = [];
    for (const treeSel of TREES) {
      const svg = document.querySelector(treeSel);
      if (!svg) continue;
      for (const groupSel of selectors) {
        for (const g of svg.querySelectorAll(groupSel)) walk(g, `${treeSel}/${groupSel}`, records, skipInvisible);
      }
    }
    treeGroups[name] = records;
  }
  return { panels, treeGroups };
}

/**
 * Snapshot format. Bump when what's recorded changes, so cross-commit comparison
 * can warn that two recordings aren't comparable.
 * 1: tree elements + panels. 2: + tree streams and grid (treeGroups).
 * 3: invisible grid elements are skipped.
 */
export const SNAPSHOT_FORMAT = 3;

/** Tree groups recorded as element-record multisets (see snapshotRecordsInPage). */
export const TREE_GROUP_NAMES = ["streams", "streamLabels", "grid", "gridText"];

export const PANEL_NAMES = ["entropy", "frequencies"];

/** Runs in the browser: returns a structured snapshot of the tree SVG. */
export async function snapshot(page) {
  const tree = await page.evaluate(() => {
    const round = (v) => {
      const f = parseFloat(String(v).replace("px", "").trim());
      return Number.isNaN(f) ? String(v) : String(Math.round(f * 10) / 10);
    };
    // read a property from style first (wins), else attribute
    const raw = (el, name) => {
      const s = el.style.getPropertyValue(name);
      return s !== "" && s != null ? s : el.getAttribute(name) || "";
    };
    const prop = (el, name, isNum) => (isNum ? round(raw(el, name)) : raw(el, name));

    const byId = (sel, spec) => {
      const out = {};
      document.querySelectorAll(sel).forEach((el) => {
        if (!el.id) return;
        const rec = {};
        for (const [name, isNum] of spec) rec[name] = prop(el, name, isNum);
        out[el.id] = rec;
      });
      return out;
    };

    // label groups have no per-element id -> capture as a list keyed by content+pos
    const textGroup = (sel) =>
      [...document.querySelectorAll(sel)].map((el) => ({
        text: el.textContent || "",
        x: round(raw(el, "x")),
        y: round(raw(el, "y")),
        visibility: raw(el, "visibility"),
        "font-size": round(raw(el, "font-size")),
      }));

    return {
      tips: byId("circle.tip", [
        ["cx", true], ["cy", true], ["r", true],
        ["fill", false], ["stroke", false], ["visibility", false],
      ]),
      branchS: byId("path.branch.S", [
        ["d", false], ["stroke", false], ["stroke-width", true], ["visibility", false],
      ]),
      branchT: byId("path.branch.T", [
        ["d", false], ["stroke", false], ["stroke-width", true], ["visibility", false],
      ]),
      conf: byId("path.conf", [
        ["d", false], ["stroke", false], ["stroke-width", true],
      ]),
      tipLabels: textGroup("#tipLabels text.tipLabel"),
      branchLabels: textGroup("#branchLabels text.branchLabel"),
    };
  });
  const { panels, treeGroups } = await page.evaluate(snapshotRecordsInPage);
  return { ...tree, treeGroups, panels };
}

/** Known draw-vs-update inconsistencies to ignore (documented, not regressions). */
const ALLOWLIST = {
  // updateBranchLabels omits text-anchor/fill/font-family and hardcodes x=xTip-5
  // (drawBranchLabels is orientation-aware) — a real draw/update divergence tracked
  // separately, not something an incremental *tree* op regresses.
  branchLabels: new Set(["x"]),
};

const KEYED = ["tips", "branchS", "branchT", "conf"];

const NUM_RE = /-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi;
const EPS = 1e-9; // so that e.g. 12.1 vs 12.0 counts as within 0.1

/** Split a value into its non-numeric skeleton and the numbers within it. */
function skeleton(v) {
  const nums = [];
  const skel = String(v).replace(NUM_RE, (m) => { nums.push(parseFloat(m)); return "#"; });
  return { skel, nums };
}

/**
 * Equal, or (with tolerance > 0) identical apart from numbers that each differ by
 * at most `tolerance`. Applies to plain numbers and numbers inside strings
 * (path `d`, transforms, serialised panel records).
 */
function closeEnough(a, b, tolerance) {
  if (a === b) return true;
  if (!tolerance) return false;
  const A = skeleton(a), B = skeleton(b);
  if (A.skel !== B.skel || A.nums.length !== B.nums.length) return false;
  return A.nums.every((n, i) => Math.abs(n - B.nums[i]) <= tolerance + EPS);
}

/**
 * Order-independent matching of two lists of record strings. Exact matches
 * first; with tolerance, leftovers are then paired greedily with a record of the
 * same skeleton whose numbers are all within tolerance. Returns the unmatched
 * records on each side.
 */
function matchRecords(refList, incrList, tolerance) {
  const r = multiset(refList), i = multiset(incrList);
  let onlyRef = multisetMinus(r, i), onlyIncr = multisetMinus(i, r);
  if (!tolerance || !onlyRef.length || !onlyIncr.length) return { onlyRef, onlyIncr };
  const pool = new Map(); // skeleton -> unmatched incr records
  for (const rec of onlyIncr) {
    const k = skeleton(rec).skel;
    if (!pool.has(k)) pool.set(k, []);
    pool.get(k).push(rec);
  }
  const stillRef = [];
  for (const rec of onlyRef) {
    const candidates = pool.get(skeleton(rec).skel);
    const idx = candidates ? candidates.findIndex((c) => closeEnough(rec, c, tolerance)) : -1;
    if (idx === -1) stillRef.push(rec);
    else candidates.splice(idx, 1);
  }
  onlyRef = stillRef;
  onlyIncr = [...pool.values()].flat();
  return { onlyRef, onlyIncr };
}

/** Compare two id-keyed element maps; returns mismatch records. */
function diffKeyed(cls, ref, incr, tolerance) {
  const mismatches = [];
  const only = { ref: 0, incr: 0 };
  const allow = ALLOWLIST[cls] || new Set();
  const ids = new Set([...Object.keys(ref), ...Object.keys(incr)]);
  for (const id of ids) {
    const a = ref[id], b = incr[id];
    if (!a) { only.incr++; continue; }
    if (!b) { only.ref++; continue; }
    for (const k of Object.keys(a)) {
      if (allow.has(k)) continue;
      if (!closeEnough(a[k], b[k], tolerance)) mismatches.push({ cls, id, prop: k, ref: a[k], incr: b[k] });
    }
  }
  return { mismatches, only };
}

/**
 * Compare label lists (order-independent) after allowlisting props. Each
 * unmatched label on either side is one mismatch.
 */
function diffLabels(cls, ref, incr, tolerance) {
  const allow = ALLOWLIST[cls] || new Set();
  const key = (r) => JSON.stringify(Object.fromEntries(Object.entries(r).filter(([k]) => !allow.has(k))));
  const { onlyRef, onlyIncr } = matchRecords(ref.map(key), incr.map(key), tolerance);
  const mismatches = [
    ...onlyRef.map((rec) => ({ cls, id: "(label)", prop: "only-in-ref", ref: rec, incr: null })),
    ...onlyIncr.map((rec) => ({ cls, id: "(label)", prop: "only-in-incr", ref: null, incr: rec })),
  ];
  return { mismatches, only: { ref: 0, incr: 0 } };
}

/** Count occurrences of each record string. */
function multiset(records) {
  const m = new Map();
  for (const r of records) m.set(r, (m.get(r) || 0) + 1);
  return m;
}

/** Records in `a` not matched in `b` (respecting multiplicity). */
function multisetMinus(a, b) {
  const out = [];
  for (const [r, n] of a) {
    const extra = n - (b.get(r) || 0);
    for (let i = 0; i < extra; i++) out.push(r);
  }
  return out;
}

const truncate = (v, n = 160) => {
  const str = typeof v === "string" ? v : JSON.stringify(v);
  return str && str.length > n ? str.slice(0, n) + "…" : str;
};

/**
 * Compare one panel. Returns {status, diffs, only, examples} where status is
 * "absent" (neither side renders it), "present" (both do) or "presence-mismatch".
 * `diffs` counts panel-level differences (presence, title, size); `only` counts
 * element records unmatched on each side.
 */
function diffPanel(name, ref, incr, tolerance) {
  const none = { ref: 0, incr: 0 };
  if (!ref && !incr) return { status: "absent", diffs: 0, only: none, examples: [] };
  if (!ref || !incr) {
    return {
      status: "presence-mismatch",
      diffs: 1,
      only: none,
      examples: [{ cls: name, id: "(panel)", prop: "present", ref: !!ref, incr: !!incr }],
    };
  }
  const examples = [];
  for (const k of ["title", "width", "height"]) {
    if (ref[k] !== incr[k]) examples.push({ cls: name, id: "(panel)", prop: k, ref: ref[k], incr: incr[k] });
  }
  const diffs = examples.length;
  const { onlyRef, onlyIncr } = matchRecords(ref.records, incr.records, tolerance);
  for (const rec of onlyRef.slice(0, 2)) examples.push({ cls: name, id: "(element)", prop: "only-in-ref", ref: truncate(rec), incr: null });
  for (const rec of onlyIncr.slice(0, 2)) examples.push({ cls: name, id: "(element)", prop: "only-in-incr", ref: null, incr: truncate(rec) });
  return { status: "present", diffs, only: { ref: onlyRef.length, incr: onlyIncr.length }, examples };
}

/**
 * Full comparison of two snapshots. Returns {total, byClass, examples, panels}.
 * `tolerance` (default 0: exact) is the largest allowed difference for any number,
 * see closeEnough().
 */
export function compare(ref, incr, { tolerance = 0 } = {}) {
  const byClass = {};
  const examples = [];
  let total = 0;
  for (const cls of KEYED) {
    const { mismatches, only } = diffKeyed(cls, ref[cls], incr[cls], tolerance);
    byClass[cls] = { diffs: mismatches.length, onlyRef: only.ref, onlyIncr: only.incr };
    total += mismatches.length + only.ref + only.incr;
    for (const m of mismatches.slice(0, 4)) examples.push(m);
  }
  for (const cls of ["tipLabels", "branchLabels"]) {
    const { mismatches } = diffLabels(cls, ref[cls], incr[cls], tolerance);
    byClass[cls] = { diffs: mismatches.length };
    total += mismatches.length;
    for (const m of mismatches.slice(0, 2)) examples.push(m);
  }
  for (const name of TREE_GROUP_NAMES) {
    const { onlyRef, onlyIncr } = matchRecords(ref.treeGroups[name], incr.treeGroups[name], tolerance);
    byClass[name] = { diffs: 0, onlyRef: onlyRef.length, onlyIncr: onlyIncr.length };
    total += onlyRef.length + onlyIncr.length;
    for (const rec of onlyRef.slice(0, 2)) examples.push({ cls: name, id: "(element)", prop: "only-in-ref", ref: truncate(rec), incr: null });
    for (const rec of onlyIncr.slice(0, 2)) examples.push({ cls: name, id: "(element)", prop: "only-in-incr", ref: null, incr: truncate(rec) });
  }
  const panels = {};
  for (const name of PANEL_NAMES) {
    const { status, diffs, only, examples: panelExamples } = diffPanel(name, ref.panels[name], incr.panels[name], tolerance);
    panels[name] = status;
    byClass[name] = { diffs, onlyRef: only.ref, onlyIncr: only.incr };
    total += diffs + only.ref + only.incr;
    for (const m of panelExamples.slice(0, 4)) examples.push(m);
  }
  return { total, byClass, examples: examples.slice(0, 12), panels };
}

/** Count how many element records changed between two snapshots (for the "op did something" guard). */
export function countChanged(a, b) {
  let n = 0;
  for (const cls of KEYED) {
    const ids = new Set([...Object.keys(a[cls]), ...Object.keys(b[cls])]);
    for (const id of ids) {
      const x = a[cls][id], y = b[cls][id];
      if (!x || !y) { n++; continue; }
      if (Object.keys(x).some((k) => x[k] !== y[k])) n++;
    }
  }
  for (const name of TREE_GROUP_NAMES) {
    const mx = multiset(a.treeGroups[name]), my = multiset(b.treeGroups[name]);
    n += Math.max(multisetMinus(mx, my).length, multisetMinus(my, mx).length);
  }
  for (const name of PANEL_NAMES) {
    const x = a.panels[name], y = b.panels[name];
    if (!x && !y) continue;
    if (!x || !y) { n += ((x || y).records.length || 1); continue; }
    const mx = multiset(x.records), my = multiset(y.records);
    n += Math.max(multisetMinus(mx, my).length, multisetMinus(my, mx).length);
    if (x.title !== y.title) n++;
  }
  return n;
}

/** A cheap signature for settle-detection (do positions/paths still change?). */
export async function signature(page) {
  const treeSig = await page.evaluate(() => {
    const t = [...document.querySelectorAll("circle.tip")].slice(0, 50)
      .map((e) => (e.getAttribute("cx") || "") + (e.style.visibility || "")).join(",");
    const b = [...document.querySelectorAll("path.branch.S")].slice(0, 25)
      .map((e) => e.getAttribute("d") || "").join("|");
    const counts = ["circle.tip", "path.branch.S", "path.branch.T", "path.conf"]
      .map((s) => document.querySelectorAll(s).length).join("/");
    return counts + "##" + t + "##" + b;
  });
  const { panels, treeGroups } = await page.evaluate(snapshotRecordsInPage);
  const panelSig = PANEL_NAMES.map((name) => {
    const p = panels[name];
    return p ? `${name}:${p.records.length}:${hash(p.title + "|" + p.records.join("\n"))}` : `${name}:absent`;
  }).join(",");
  const groupSig = TREE_GROUP_NAMES.map((name) => `${name}:${treeGroups[name].length}:${hash(treeGroups[name].join("\n"))}`).join(",");
  return treeSig + "##" + panelSig + "##" + groupSig;
}

/** Small non-cryptographic string hash (djb2) to keep signatures compact. */
function hash(str) {
  let h = 5381;
  for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) | 0;
  return (h >>> 0).toString(16);
}
