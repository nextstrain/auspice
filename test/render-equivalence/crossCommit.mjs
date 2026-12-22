/**
 * Cross-commit render comparison.
 *
 * Recording: for each scenario, a fresh page is loaded at its initial URL
 * (`dataset` + `base`, ignoring `steps`) with the deterministic settings from
 * ./determinism.mjs. Its DOM snapshot (see ./domSnapshot.mjs) and a full-page
 * screenshot are written to snapshots/<label>/<scenario-id>.{json,png}, where
 * <label> names the code that was served (a short commit, possibly with a
 * "-dirty-<hash>" suffix).
 *
 * Comparing: two such directories are compared scenario-by-scenario with
 * compare() at TOLERANCE. Screenshots only get a byte-identical check, reported
 * for information; they're for looking at when a snapshot differs.
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { snapshot, compare, SNAPSHOT_FORMAT } from "./domSnapshot.mjs";
import { newDeterministicContext, newDeterministicPage, DETERMINISM_META } from "./determinism.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const SNAPSHOT_DIR = path.join(HERE, "snapshots");

/** Largest allowed difference for any number when comparing commits. */
export const TOLERANCE = 0.1;

/**
 * Record one scenario's initial state. `load(page, url, timeout)` loads and
 * settles the page (the suite's loadFull). Returns the paths written.
 */
export async function recordScenario(browser, scn, target, { viewport, url, load }) {
  const loadTimeout = scn.slow ? 180000 : 45000;
  const ctx = await newDeterministicContext(browser, { viewport, fixedClock: true });
  try {
    const page = await newDeterministicPage(ctx, { fixedClock: true });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await load(page, url, loadTimeout);
    const snap = await snapshot(page);
    const dir = path.join(SNAPSHOT_DIR, target.label);
    mkdirSync(dir, { recursive: true });
    const jsonPath = path.join(dir, `${scn.id}.json`);
    const pngPath = path.join(dir, `${scn.id}.png`);
    // Stop CSS animations (e.g. the sidebar dropdown's looping loading dots),
    // which the fixed clock doesn't affect, and hide the text caret.
    await page.screenshot({ path: pngPath, fullPage: true, animations: "disabled", caret: "hide" });
    const meta = {
      scenario: scn.id,
      label: target.label,
      commit: target.commit,
      url: url.replace(target.baseUrl, ""),
      snapshotFormat: SNAPSHOT_FORMAT,
      viewport,
      ...DETERMINISM_META,
      pageErrors: errors,
      recordedAt: new Date().toISOString(),
    };
    writeFileSync(jsonPath, JSON.stringify({ meta, snapshot: snap }));
    return { jsonPath, pngPath, errors };
  } finally {
    await ctx.close();
  }
}

/**
 * Resolve a --compare-commits argument to a snapshot directory: a path to one,
 * a label under snapshots/, or a git ref (resolved to its 12-character label).
 */
function resolveSnapshotDir(arg) {
  if (existsSync(arg) && !existsSync(path.join(SNAPSHOT_DIR, arg))) return path.resolve(arg);
  const direct = path.join(SNAPSHOT_DIR, arg);
  if (existsSync(direct)) return direct;
  let label = null;
  try {
    label = execFileSync("git", ["rev-parse", "--short=12", "--verify", `${arg}^{commit}`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch { /* not a ref */ }
  if (label && existsSync(path.join(SNAPSHOT_DIR, label))) return path.join(SNAPSHOT_DIR, label);
  const available = existsSync(SNAPSHOT_DIR) ? readdirSync(SNAPSHOT_DIR).join(", ") || "(none)" : "(none)";
  throw new Error(`no snapshots for "${arg}"${label ? ` (${label})` : ""}. Available in ${SNAPSHOT_DIR}: ${available}`);
}

const scenarioIds = (dir) => readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5));

function fmtCounts(result) {
  return Object.entries(result.byClass)
    .filter(([, v]) => v.diffs || v.onlyRef || v.onlyIncr)
    .map(([k, v]) => `${k}:${v.diffs}${v.onlyRef || v.onlyIncr ? `(+/-${v.onlyRef}/${v.onlyIncr})` : ""}`)
    .join(" ");
}

/**
 * Compare two recorded snapshot sets. Only scenarios present in both are
 * compared (optionally limited to `only`). Returns true if all match.
 */
export function compareCommits(argA, argB, { only = null } = {}) {
  const dirA = resolveSnapshotDir(argA), dirB = resolveSnapshotDir(argB);
  const idsA = new Set(scenarioIds(dirA)), idsB = new Set(scenarioIds(dirB));
  let ids = [...idsA].filter((id) => idsB.has(id)).sort();
  if (only) ids = ids.filter((id) => only.includes(id));
  console.log(`Comparing ${path.basename(dirA)} (A) vs ${path.basename(dirB)} (B), tolerance ±${TOLERANCE}\n`);
  const missing = [...new Set([...idsA, ...idsB])].filter((id) => !(idsA.has(id) && idsB.has(id)) && (!only || only.includes(id)));
  if (missing.length) console.log(`  (not in both, skipped: ${missing.join(", ")})\n`);
  if (!ids.length) throw new Error("no scenarios recorded in both directories");

  const failures = [];
  for (const id of ids) {
    const a = JSON.parse(readFileSync(path.join(dirA, `${id}.json`), "utf8"));
    const b = JSON.parse(readFileSync(path.join(dirB, `${id}.json`), "utf8"));
    const formatA = a.meta.snapshotFormat || 1, formatB = b.meta.snapshotFormat || 1;
    if (formatA !== formatB) {
      console.log(`  [FAIL] ${id.padEnd(34)} not comparable: snapshot format ${formatA} vs ${formatB}; re-record the older one`);
      failures.push(id);
      continue;
    }
    const warnings = [];
    for (const k of ["url", "fixedTime", "randomSeed", "timezone", "locale"]) {
      if (a.meta[k] !== b.meta[k]) warnings.push(`${k} differs (${a.meta[k]} vs ${b.meta[k]})`);
    }
    if (JSON.stringify(a.meta.viewport) !== JSON.stringify(b.meta.viewport)) warnings.push("viewport differs");
    const result = compare(a.snapshot, b.snapshot, { tolerance: TOLERANCE });
    const pass = result.total === 0;
    const pngA = path.join(dirA, `${id}.png`), pngB = path.join(dirB, `${id}.png`);
    const png = existsSync(pngA) && existsSync(pngB)
      ? (readFileSync(pngA).equals(readFileSync(pngB)) ? "identical" : "differ")
      : "missing";
    const counts = fmtCounts(result);
    console.log(`  [${pass ? "PASS" : "FAIL"}] ${id.padEnd(34)} mismatch=${result.total}${counts ? "  " + counts : ""}  [screenshots ${png}]`);
    for (const w of warnings) console.log(`        ⚠ ${w}`);
    if (!pass) {
      failures.push(id);
      for (const ex of result.examples) {
        console.log(`        ${ex.cls} ${ex.id} ${ex.prop}: A=${JSON.stringify(ex.ref)} B=${JSON.stringify(ex.incr)}`);
      }
      console.log(`        screenshots: ${pngA}\n                     ${pngB}`);
    }
  }
  console.log(`\n${ids.length - failures.length}/${ids.length} scenarios render the same.`);
  if (failures.length) console.log(`DIFFER: ${failures.join(", ")}`);
  return failures.length === 0;
}
