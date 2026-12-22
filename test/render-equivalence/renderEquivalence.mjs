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
 *   npm run render-equiv            (reuses the current dist/ build)
 *   npm run render-equiv -- --build (force a fresh build first)
 *   npm run render-equiv -- --only ebola-colorby-categorical,ebola-zoom
 *
 * Scenarios are defined in ./scenarios.mjs. Build + server orchestration is
 * shared with the profiling harness (../profiling/buildAndServe.mjs).
 */

import { chromium } from "playwright";
import { ensureTimingBuild, startServer, stopServer, BASE_URL } from "../profiling/buildAndServe.mjs";
import { snapshot, compare, countChanged, signature } from "./domSnapshot.mjs";
import { SCENARIOS } from "./scenarios.mjs";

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
 * Panels whose data arrives separately (tip-frequencies sidecar) or is computed
 * lazily (entropy) may not have drawn by the time the tree has. Wait until any
 * rendered panel has content. Soft: on timeout we carry on and let the comparison
 * report whatever is there.
 */
async function waitForPanels(page, timeout = 15000) {
  try {
    await page.waitForFunction(() => {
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
  await page.locator("circle.tip").first().waitFor({ state: "attached", timeout: loadTimeout });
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

async function runScenario(browser, scn) {
  const loadTimeout = scn.slow ? 180000 : 45000;
  const ctxIncr = await browser.newContext({ viewport: VIEWPORT });
  const incrPage = await ctxIncr.newPage();
  const errors = [];
  incrPage.on("pageerror", (e) => errors.push(e.message));

  let params = { ...scn.base };
  await loadFull(incrPage, `${BASE_URL}/${scn.dataset}?${buildQuery(params)}`, loadTimeout);
  const base = await snapshot(incrPage);

  for (const step of scn.steps) {
    params = { ...params, ...step.set };
    await driveIncremental(incrPage, `/${scn.dataset}?${buildQuery(params)}`, loadTimeout);
  }
  await warnIfEntropyOffscreen(incrPage);
  const incr = await snapshot(incrPage);
  const synced = new URL(incrPage.url()).pathname + new URL(incrPage.url()).search;
  await ctxIncr.close();

  const ctxRef = await browser.newContext({ viewport: VIEWPORT });
  const refPage = await ctxRef.newPage();
  refPage.on("pageerror", (e) => errors.push(e.message));
  await loadFull(refPage, `${BASE_URL}${synced}`, loadTimeout);
  const ref = await snapshot(refPage);
  await ctxRef.close();

  const result = compare(ref, incr);
  const changed = countChanged(base, incr);
  const pass = result.total === 0;
  return { pass, changed, result, synced, errors };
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

async function main() {
  const argv = process.argv.slice(2);
  const build = argv.includes("--build");
  const onlyIdx = argv.indexOf("--only");
  const only = onlyIdx >= 0 ? argv[onlyIdx + 1].split(",") : null;
  const scenarios = only ? SCENARIOS.filter((s) => only.includes(s.id)) : SCENARIOS;

  await ensureTimingBuild({ force: build });
  await startServer();
  const browser = await chromium.launch({ headless: true });
  const failures = [];
  try {
    for (const scn of scenarios) {
      let r;
      try {
        r = await runScenario(browser, scn);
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
      }
    }
  } finally {
    await browser.close();
    await stopServer();
  }
  console.log(`\n${scenarios.length - failures.length}/${scenarios.length} scenarios passed.`);
  if (failures.length) {
    console.log(`FAILED: ${failures.join(", ")}`);
    process.exitCode = 1;
  }
}

main().catch((e) => { console.error("[FATAL]", e); stopServer().finally(() => process.exit(1)); });
