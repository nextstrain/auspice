/**
 * Render-equivalence regression suite.
 *
 * For each operation (colorBy, layout, distance, filter, zoom, …) and for
 * sequences of operations, this drives the INCREMENTAL update path in-app and
 * asserts the settled SVG DOM is identical to a from-scratch FULL render of the
 * same end state. A mismatch = a stale-DOM regression in the incremental path.
 *
 * Driving: history.pushState(newURL) + a popstate event triggers the app's own
 * listener (monitor.js) which takes the incremental branch (navigation.js Case 1,
 * createStateFromQueryOrJSONs) — the same phylotree.change() path a control uses,
 * with zero source changes. Reference: a fresh page at the app's resulting URL.
 *
 * Each run also records every scenario's initial state (see ./crossCommit.mjs)
 * so that two commits can be compared afterwards.
 *
 *   npm run render-equiv                  (reuses the current dist/ build)
 *   npm run render-equiv -- --build       (force a fresh build first)
 *   npm run render-equiv -- --only ebola-colorby-categorical,ebola-zoom
 *   npm run render-equiv -- --no-record   (don't record snapshots/screenshots)
 *   npm run render-equiv -- --commit master   (run against another commit, built in a worktree)
 *   npm run render-equiv -- --compare-commits master HEAD   (compare recordings; no browser)
 *
 * Scenarios are defined in ./scenarios.mjs. Build + server orchestration is in
 * ./target.mjs, which shares the profiling harness's (../profiling/buildAndServe.mjs).
 */

import { chromium } from "playwright";
import { mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { snapshot, compare, countChanged, signature } from "./domSnapshot.mjs";
import { SCENARIOS } from "./scenarios.mjs";
import { prepareTarget, stopAll } from "./target.mjs";
import { newDeterministicContext, newDeterministicPage } from "./determinism.mjs";
import { recordScenario, compareCommits, SNAPSHOT_DIR } from "./crossCommit.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * A tall viewport so the entropy panel is (at least partly) on-screen. It only
 * recomputes its bars while visible (IntersectionObserver); entirely off-screen it
 * would show stale/"loading" bars after an incremental update by design. Panel
 * heights scale with the viewport, so the panels are never fully visible: with the
 * default 720px height the entropy panel sits wholly below the fold.
 */
const VIEWPORT = { width: 1280, height: 2400 };

/**
 * The first rendered content of any panel: a tip, a stream (streamtrees draw
 * streams instead of tips for the nodes they cover) or an entropy bar. Which one
 * appears depends on the dataset and the `d` param (e.g. `d=entropy` has no tree).
 */
const FIRST_CONTENT = "circle.tip, path.ripple, #d3entropyParent rect.bar";

/**
 * Panels whose data arrives separately (tip-frequencies sidecar) or is computed
 * lazily (entropy) may not have drawn by the time the tree has. Wait until any
 * rendered panel has content. Soft: on timeout we carry on and let the comparison
 * report whatever is there.
 */
async function waitForPanels(page, timeout = 15000) {
  try {
    await page.waitForFunction(() => {
      // FIRST_CONTENT may have been another panel; make sure the tree has drawn too.
      const tree = document.querySelector("#MainTree");
      if (tree && !tree.querySelector("circle.tip, path.ripple")) return false;
      const entropy = document.querySelector("#d3entropyParent");
      if (entropy) {
        if (entropy.querySelector("rect.loading")) return false;
        const hasBars = entropy.querySelector("rect.bar");
        const noMuts = [...entropy.querySelectorAll("text")].some((t) => /mutations/.test(t.textContent || ""));
        if (!hasBars && !noMuts) return false;
      }
      const freqs = document.querySelector("#d3frequenciesSVG");
      if (freqs && !freqs.querySelector("path")) return false;
      return true;
    }, null, { timeout, polling: 250 });
  } catch {
    console.warn("    [warn] panels did not finish drawing within timeout");
  }
}

/**
 * Warn if the entropy panel is entirely off-screen: its IntersectionObserver would
 * then report it as hidden and incremental updates wouldn't recompute its bars.
 * (Partially visible is fine. Frequencies has no such visibility check.)
 */
async function warnIfEntropyOffscreen(page) {
  const off = await page.evaluate(() => {
    const el = document.querySelector("#d3entropyParent");
    return !!el && el.getBoundingClientRect().top >= window.innerHeight;
  });
  if (off) console.warn("    [warn] entropy panel is entirely below the viewport; its bars won't recompute");
}

/** Build a query string, supporting valueless params (value === true -> `key`). */
function buildQuery(params) {
  const parts = [];
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === false) continue;
    parts.push(v === true ? encodeURIComponent(k) : `${encodeURIComponent(k)}=${encodeURIComponent(v)}`);
  }
  return parts.join("&");
}

async function settle(page, { min = 700, max = 30000, interval = 250 } = {}) {
  await sleep(min);
  let prev = await signature(page);
  let stable = 0;
  const deadline = Date.now() + max;
  while (Date.now() < deadline) {
    await sleep(interval);
    const cur = await signature(page);
    if (cur === prev) { if (++stable >= 2) return; } else stable = 0;
    prev = cur;
  }
}

async function loadFull(page, url, loadTimeout) {
  await page.goto(url, { waitUntil: "commit", timeout: loadTimeout });
  await page.locator(FIRST_CONTENT).first().waitFor({ state: "attached", timeout: loadTimeout });
  await waitForPanels(page);
  await settle(page, { max: loadTimeout });
}

async function driveIncremental(page, path, loadTimeout) {
  await page.evaluate((p) => {
    history.pushState({}, "", p);
    window.dispatchEvent(new PopStateEvent("popstate"));
  }, path);
  await waitForPanels(page);
  await settle(page, { max: loadTimeout });
}

/**
 * Drive one scenario and compare. If `failureShotDir` is given and the scenario
 * fails, full-page screenshots of the incrementally updated page and of the fresh
 * load of its URL are written there as <id>-incremental.png and <id>-fresh.png
 * (stale ones from an earlier failing run are removed when it passes).
 */
async function runScenario(browser, scn, baseUrl, { failureShotDir = null } = {}) {
  const loadTimeout = scn.slow ? 180000 : 45000;
  const contexts = [];
  try {
    const ctxIncr = await newDeterministicContext(browser, { viewport: VIEWPORT });
    contexts.push(ctxIncr);
    const incrPage = await newDeterministicPage(ctxIncr);
    const errors = [];
    incrPage.on("pageerror", (e) => errors.push(e.message));

    let params = { ...scn.base };
    await loadFull(incrPage, `${baseUrl}/${scn.dataset}?${buildQuery(params)}`, loadTimeout);
    const base = await snapshot(incrPage);

    for (const step of scn.steps) {
      params = { ...params, ...step.set };
      await driveIncremental(incrPage, `/${scn.dataset}?${buildQuery(params)}`, loadTimeout);
    }
    await warnIfEntropyOffscreen(incrPage);
    const incr = await snapshot(incrPage);
    const synced = new URL(incrPage.url()).pathname + new URL(incrPage.url()).search;

    // The incremental page stays open (untouched) so it can be screenshotted on failure.
    const ctxRef = await newDeterministicContext(browser, { viewport: VIEWPORT });
    contexts.push(ctxRef);
    const refPage = await newDeterministicPage(ctxRef);
    refPage.on("pageerror", (e) => errors.push(e.message));
    await loadFull(refPage, `${baseUrl}${synced}`, loadTimeout);
    const ref = await snapshot(refPage);

    const result = compare(ref, incr);
    const changed = countChanged(base, incr);
    const pass = result.total === 0;

    const shots = [];
    if (failureShotDir) {
      const pages = { incremental: incrPage, fresh: refPage };
      for (const [suffix, page] of Object.entries(pages)) {
        const file = path.join(failureShotDir, `${scn.id}-${suffix}.png`);
        if (pass) {
          rmSync(file, { force: true });
        } else {
          mkdirSync(failureShotDir, { recursive: true });
          await page.screenshot({ path: file, fullPage: true, animations: "disabled", caret: "hide" });
          shots.push(file);
        }
      }
    }
    return { pass, changed, result, synced, errors, shots };
  } finally {
    for (const ctx of contexts) await ctx.close();
  }
}

function fmt(scn, r) {
  const status = r.pass ? "PASS" : "FAIL";
  const counts = Object.entries(r.result.byClass)
    .filter(([, v]) => v.diffs || v.onlyRef || v.onlyIncr)
    .map(([k, v]) => `${k}:${v.diffs}${v.onlyRef || v.onlyIncr ? `(+/-${v.onlyRef}/${v.onlyIncr})` : ""}`)
    .join(" ");
  let line = `  [${status}] ${scn.id.padEnd(30)} mismatch=${r.result.total} changed=${r.changed}${counts ? "  " + counts : ""}`;
  const panels = Object.entries(r.result.panels)
    .map(([name, status]) => `${name}=${status === "present" ? "yes" : status === "absent" ? "no" : "MISMATCH"}`)
    .join(" ");
  line += `  [panels ${panels}]`;
  if (r.changed === 0) line += "  ⚠ op produced no DOM change (drive may have no-oped)";
  if (r.errors.length) line += `  ⚠ ${r.errors.length} pageerror`;
  return line;
}

/** Value following a flag, or null if the flag is absent. */
function flagValue(argv, flag, count = 1) {
  const i = argv.indexOf(flag);
  if (i < 0) return null;
  const vals = argv.slice(i + 1, i + 1 + count);
  if (vals.length < count || vals.some((v) => v.startsWith("--"))) {
    throw new Error(`${flag} takes ${count} argument${count > 1 ? "s" : ""}`);
  }
  return count === 1 ? vals[0] : vals;
}

async function main() {
  const argv = process.argv.slice(2);
  const build = argv.includes("--build");
  const record = !argv.includes("--no-record");
  const commit = flagValue(argv, "--commit");
  const compareArgs = flagValue(argv, "--compare-commits", 2);
  const onlyArg = flagValue(argv, "--only");
  const only = onlyArg ? onlyArg.split(",") : null;

  if (compareArgs) {
    if (!compareCommits(compareArgs[0], compareArgs[1], { only })) process.exitCode = 1;
    return;
  }

  const scenarios = only ? SCENARIOS.filter((s) => only.includes(s.id)) : SCENARIOS;
  if (only && scenarios.length !== only.length) {
    const known = new Set(SCENARIOS.map((s) => s.id));
    throw new Error(`unknown scenario(s): ${only.filter((id) => !known.has(id)).join(", ")}`);
  }

  const target = await prepareTarget({ commit, force: build, record });
  console.log(`[target] ${target.label} at ${target.baseUrl}${record ? `; recording to ${SNAPSHOT_DIR}/${target.label}/` : ""}`);
  const browser = await chromium.launch({ headless: true });
  const failures = [];
  try {
    for (const scn of scenarios) {
      let r;
      try {
        if (record) {
          const url = `${target.baseUrl}/${scn.dataset}?${buildQuery(scn.base)}`;
          const rec = await recordScenario(browser, scn, target, { viewport: VIEWPORT, url, load: loadFull });
          if (rec.errors.length) console.log(`    [warn] ${rec.errors.length} pageerror while recording ${scn.id}`);
        }
        r = await runScenario(browser, scn, target.baseUrl, {
          failureShotDir: record ? path.join(SNAPSHOT_DIR, target.label) : null,
        });
      } catch (e) {
        console.log(`  [ERROR] ${scn.id}: ${e.message}`);
        failures.push(scn.id);
        continue;
      }
      console.log(fmt(scn, r));
      if (!r.pass) {
        failures.push(scn.id);
        for (const ex of r.result.examples) {
          console.log(`        ${ex.cls} ${ex.id} ${ex.prop}: ref=${JSON.stringify(ex.ref)} incr=${JSON.stringify(ex.incr)}`);
        }
        for (const file of r.shots) console.log(`        screenshot: ${file}`);
      }
    }
  } finally {
    await browser.close();
    await target.stop();
  }
  console.log(`\n${scenarios.length - failures.length}/${scenarios.length} scenarios passed.`);
  if (failures.length) {
    console.log(`FAILED: ${failures.join(", ")}`);
    process.exitCode = 1;
  }
}

main().catch((e) => { console.error("[FATAL]", e); stopAll().finally(() => process.exit(1)); });
