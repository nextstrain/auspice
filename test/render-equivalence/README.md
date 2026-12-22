# Render-equivalence suite

`npm run render-equiv` does two things:

- **Incremental vs full render** (within one build): a regression suite that guards the
  incremental tree-update path. This is described first.
- **Commit A vs commit B** (across builds): each run also records every scenario's
  initial render, so you can check that two commits render the same. See
  [Comparing two commits](#comparing-two-commits).

For each scenario it:

1. loads a dataset with a starting URL state (a full render);
2. drives one or more **incremental** updates in-app via `history.pushState` + a
   `popstate` event, which the app's own listener turns into an incremental
   `phylotree.change()` (no source changes needed);
3. loads a fresh page at the app's resulting URL (a from-scratch **full render** of the
   same end state);
4. asserts the settled SVG DOM of (2) is **identical** to (3).

Any mismatch is a stale-DOM regression in the incremental path. Run it after any change
to the tree render/update code.

```bash
npm run render-equiv                 # reuse current dist/ build
npm run render-equiv -- --build      # force a fresh build first
npm run render-equiv -- --only ebola-zoom,ebola-filter-date-colorby
npm run render-equiv -- --no-record  # don't record snapshots/screenshots
```

The process exits non-zero if any scenario fails.

## Files

- `renderEquivalence.mjs` — entrypoint: drives each scenario and reports PASS/FAIL.
- `scenarios.mjs` — scenario definitions (dataset, starting params, incremental steps).
- `domSnapshot.mjs` — captures and compares the tree, entropy and frequencies SVG DOM.
- `crossCommit.mjs` — records each scenario's initial render and compares two recordings.
- `determinism.mjs` — the seeded `Math.random` and fixed clock (see below).
- `target.mjs` — builds and serves the code under test (the checkout, or another commit).

For the current checkout, building and serving are shared with the profiling harness
(`test/profiling/buildAndServe.mjs`): it uses a production build in `dist/` and serves
`test/data` and `test/fetched-jsons` on :4000. A server already listening on :4000 is
reused, but only if it serves the bundle in `dist/`; otherwise the run stops with an
error. Fetch the larger test datasets (e.g. `spike-sm`) with `node scripts/fetch-test-data`.

## What is compared

**Tree** (main tree SVG): tip circles (position, radius, fill, stroke, visibility),
branch stems and tees (path, stroke, stroke-width, visibility), confidence intervals,
and label groups, matched by element id. Values are normalised so cosmetic
draw-vs-update differences (e.g. `2` vs `2px`) don't register.

**Entropy and frequencies panels**: every element under the panel's `<svg>` is
serialised (tag/class ancestry, id, geometry, colour, visibility, text; numbers
rounded to 0.1) and the two sides are compared as multisets, so DOM order doesn't
matter. The panel title and SVG size are compared too. If a panel isn't rendered, both
sides must agree on that. Each result line shows `[panels entropy=yes|no
frequencies=yes|no]` so you can see whether a panel was actually exercised.

`mumps` is the only test dataset with tip frequencies, so the frequencies scenarios use
it. The map panel is never requested because it fetches map tiles over the network.

Not covered: the map and measurements panels, the legend, and anything outside these
SVGs.

Because both sides come from the **same build**, this check catches incremental-vs-full
discrepancies, not changes in output between two versions of the code. For that, see
[Comparing two commits](#comparing-two-commits).

### Viewport

Pages use a 1280×2400 viewport. The entropy panel only recomputes its bars while it is
(at least partly) on-screen, and panel heights scale with the viewport, so with the
default 720px height the entropy panel would sit entirely below the fold. A warning is
printed if that happens.

### Known failure (disabled)

`mumps-panels-entropy-zoom` is commented out in `scenarios.mjs` because it fails: changing only `gmin`/`gmax` via an incremental URL
update doesn't move the entropy zoom. `EntropyChart.update()` receives recomputed bars,
takes its `newBars` branch, and only applies `zoomMin`/`zoomMax` there when the CDS or
selected positions also changed.

## Comparing two commits

Every run (unless `--no-record`) also loads each scenario's **initial** URL (`dataset` +
`base`; `steps` are ignored) in a separate fresh page, and writes its DOM snapshot and a
full-page screenshot to the gitignored directory
`test/render-equivalence/snapshots/<label>/<scenario-id>.{json,png}`. Run that for two
commits, then compare the recordings:

```bash
npm run render-equiv -- --commit master        # record master
npm run render-equiv -- --commit my-branch     # record my-branch
npm run render-equiv -- --compare-commits master my-branch
```

`--compare-commits A B` needs no build, server or browser. Each argument can be a git
ref, a label (a directory name under `snapshots/`) or a path to a snapshot directory.
Only scenarios recorded for both are compared, and `--only` limits them further. It
exits non-zero if any scenario differs, and prints example differences plus both
screenshot paths. `--only` works when recording too.

### Labels and builds

- **`--commit <ref>`** checks the commit out into a git worktree under
  `$TMPDIR/auspice-render-equiv-worktrees/<sha>/` (override with
  `AUSPICE_RENDER_EQUIV_WORKTREES`). The worktree is outside the repo because jest
  would otherwise collect its tests. Its `node_modules` is a symlink to the checkout's
  when `package-lock.json` is identical, otherwise `npm ci` is run. The commit is built
  there and served from there on **:4001**. The label is the 12-character commit hash.
  Worktrees and their builds are kept and reused; remove them with
  `git worktree remove <dir>`.
- **Without `--commit`**, the current checkout is used. The label is the 12-character
  `HEAD` hash, plus `-dirty-<hash>` if there are uncommitted changes outside `test/`
  (untracked files aren't included). `dist/` would otherwise be reused regardless of
  which code built it, so when recording, the build is stamped with its label
  (`dist/.render-equiv-build.json`) and rebuilt if the stamp doesn't match.

Recording a label again overwrites its files. The full suite (the incremental checks)
also runs against the chosen code.

### Tolerance

Commits are compared with a **±0.1 tolerance on every number**: tip positions and radii,
stroke widths, each number inside path `d` strings and transforms, and each number in a
panel element record. All other text has to match exactly. Snapshot numbers are already
rounded to 0.1 (except tree path strings), so the tolerance absorbs a value that
legitimately moves across a rounding boundary. For example, if a refactor changes the
order of floating-point operations, 12.04999 and 12.05001 round to 12.0 and 12.1. Anything
that moves further, such as 397.9 → 398.4, or that changes colour, text, visibility or the
number of elements, is reported. Labels and panel elements are compared as multisets:
leftover records are paired with a record that differs only in numbers, each within
tolerance.

The incremental-vs-full check stays **exact**: both sides are the same build, so there
is no reason for numbers to differ at all.

### Determinism

Two inputs would otherwise make repeated loads render differently. `determinism.mjs`
pins both:

- **Seeded `Math.random`.** The app uses `Math.random` for scatterplot jitter on
  categorical axes, names for unnamed or duplicate nodes, and measurements jitter. An
  init script replaces it with a seeded PRNG (mulberry32, `RANDOM_SEED`) before any app
  code runs, so every page load sees the same sequence. This is applied to all pages.
  Two commits only match if they make the same `Math.random()` calls in the same order;
  if a change reorders them, the jittered positions will show up as differences.
- **Fixed time.** The default date-slider maximum and "today" in URL handling come from
  the current date. Recorded pages use Playwright's `page.clock.setFixedTime(FIXED_TIME)`
  with the timezone fixed to UTC and the locale to en-US. Timers,
  `requestAnimationFrame` and `performance.now()` keep running, so d3 transitions still
  play. The fixed clock is **not** used on the incrementally driven pages:
  `phylotree.change()` skips its transition when `Date.now()` is close to the previous
  render, which with a frozen clock is always, so the animated update path would no
  longer be tested.

Screenshots are taken with CSS animations disabled. The fixed clock doesn't affect CSS
animations, and the sidebar dropdown's looping loading dots otherwise make screenshots
differ.

Screenshots are for looking at, not for pass/fail. The comparison reports only whether
they're byte-identical (`[screenshots identical|differ]`). Snapshots and screenshots
from different machines, or different Playwright/Chromium versions, aren't comparable
(font rendering affects text placement), so record both commits on the same machine.

## Output

Each scenario prints a line such as:

```
  [PASS] mumps-panels-colorby           mismatch=0 changed=3189  [panels entropy=yes frequencies=yes]
```

- `mismatch` — number of differing elements/properties between incremental and full render.
- `changed` — number of elements that changed from the starting state; `0` is flagged
  with a warning because it suggests the operation didn't actually do anything.
- failures list example diffs (`class id prop: ref=… incr=…`), and any page errors are flagged.
  For panels, `entropy:0(+/-5447/5458)` means 0 panel-level differences, and 5447 element
  records only in the full render / 5458 only in the incremental one; examples show
  unmatched records from each side.
