/**
 * Make a page's rendering independent of when and how often it is loaded, so
 * snapshots recorded from two different commits can be compared.
 *
 * The app has two sources of run-to-run variation:
 *
 * - Math.random(): scatterplot jitter on categorical axes
 *   (src/components/tree/phyloTree/layouts.ts), names for unnamed or duplicate
 *   nodes (src/util/treeJsonProcessing.ts), measurements jitter. We replace it
 *   with a seeded PRNG (mulberry32), so every page load sees the same sequence.
 *   This only gives identical output across commits if both make the same
 *   Math.random() calls in the same order.
 * - The current date: the default date-slider maximum
 *   (src/reducers/controls.ts, currentCalDate) and "today" in
 *   src/util/metadataJsonParsing.ts. We fix Date with Playwright's
 *   page.clock.setFixedTime(), and fix the timezone and locale.
 *
 * The fixed clock is only used on pages that are recorded (fresh loads), not on
 * pages driven incrementally: phylotree.change() skips its transition when
 * Date.now() is within 2 transition-lengths of the previous render, which with a
 * frozen clock is always, so it would no longer test the animated update path.
 * setFixedTime leaves timers, requestAnimationFrame and performance.now()
 * running, so d3 transitions still play out.
 */

export const RANDOM_SEED = 20240101;
export const FIXED_TIME = "2025-01-01T12:00:00Z";
export const TIMEZONE = "UTC";
export const LOCALE = "en-US";

/** Runs in the page before any app code. */
function seedMathRandom(seed) {
  let a = seed >>> 0;
  Math.random = function mulberry32() {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Create a browser context whose pages use the seeded Math.random. With
 * `fixedClock`, also fix timezone and locale (pages must then go through
 * newDeterministicPage to fix the clock).
 */
export async function newDeterministicContext(browser, { viewport, fixedClock = false }) {
  const ctx = await browser.newContext({
    viewport,
    ...(fixedClock ? { timezoneId: TIMEZONE, locale: LOCALE } : {}),
  });
  await ctx.addInitScript(seedMathRandom, RANDOM_SEED);
  return ctx;
}

export async function newDeterministicPage(ctx, { fixedClock = false } = {}) {
  const page = await ctx.newPage();
  if (fixedClock) await page.clock.setFixedTime(new Date(FIXED_TIME));
  return page;
}

export const DETERMINISM_META = { randomSeed: RANDOM_SEED, fixedTime: FIXED_TIME, timezone: TIMEZONE, locale: LOCALE };
