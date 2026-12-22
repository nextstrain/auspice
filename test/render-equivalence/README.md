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
- `domSnapshot.mjs` — captures and compares the tree (including streams and grid),
  entropy and frequencies SVG DOM.
- `crossCommit.mjs` — records each scenario's initial render and compares two recordings.
- `htmlReport.mjs` — writes the interactive HTML report for a commit comparison.
- `determinism.mjs` — the seeded `Math.random` and fixed clock (see below).
- `target.mjs` — builds and serves the code under test (the checkout, or another commit).

For the current checkout, building and serving are shared with the profiling harness
(`test/profiling/buildAndServe.mjs`): it uses a production build in `dist/` and serves
`test/data` and `test/fetched-jsons` on :4000. A server already listening on :4000 is
reused, but only if it serves the bundle in `dist/`; otherwise the run stops with an
error. Fetch the larger test datasets (e.g. `spike-sm`) with `node scripts/fetch-test-data`.

## What is compared

A snapshot (`domSnapshot.mjs`) records the elements below and nothing else. Values are
read from the inline style first, then the attribute (style wins, as in CSS). CSS
stylesheets and computed styles are **not** read. Both checks (incremental-vs-full and
commit-vs-commit) compare the same snapshot.

### Tree

Tree selectors are document-wide, not limited to `#MainTree`, so a second tree
(tanglegram) contributes too, as long as its element ids don't clash. Elements are
matched by id. Numbers are rounded to 0.1 and `px` is removed, so `2` and `2px` are
equal.

| Element | Selector | Properties |
|---|---|---|
| Tips | `circle.tip` | `cx`, `cy`, `r`, `fill`, `stroke`, `visibility` |
| Branch stems | `path.branch.S` | `d`, `stroke`, `stroke-width`, `visibility` |
| Branch tees | `path.branch.T` | `d`, `stroke`, `stroke-width`, `visibility` |
| Confidence intervals | `path.conf` | `d`, `stroke`, `stroke-width` |
| Tip labels | `#tipLabels text.tipLabel` | text, `x`, `y`, `visibility`, `font-size` |
| Branch labels | `#branchLabels text.branchLabel` | text, `y`, `visibility`, `font-size` (`x` is skipped; see the allowlist in `domSnapshot.mjs`) |

Branch path `d` strings aren't rounded (but cross-commit tolerance still applies to each
number in them). Labels have no ids, so they're compared as multisets.

**Streams and grid.** These are recorded group by group, within each tree's `<svg>`
(`#MainTree`, and `#SecondTree` for a tanglegram). Each element in a group becomes one
record, in the same way as the panels below: its ancestry, numeric attributes rounded to
0.1, colours and text. Records are compared as multisets. A group that isn't drawn
records no elements.

| Reported as | Groups | Elements |
|---|---|---|
| `streams` | `#streams` | each stream's `g.streamGroup`; its connectors (`path.connectorPath`: joiner and backbone, `d`, `stroke`, `stroke-width`); its stream areas (`path.ripple`: `d`, `fill`) |
| `streamLabels` | `#stream-labels` | stream labels (`text.labelText`): text, `x`, `y`, `font-size`, `visibility`, `text-anchor`, `dominant-baseline` |
| `grid` | `#majorGrid`, `#minorGrid`, `#temporalWindow` | grid lines (`d`, `stroke`, `stroke-width`, `visibility`) and the date-filter shading rects |
| `gridText` | `#gridText`, `#axisText` | tick labels and axis titles: text, `x`, `y`, `font-size`, `fill`, `visibility`, `text-anchor` |

The grid groups (`grid`, `gridText`) **skip invisible elements**: any element whose
own `visibility` is `hidden` or whose `opacity` is 0, along with its descendants. When
the incremental path removes the grid (e.g. switching to the unrooted layout) it hides
the old elements rather than deleting them. The date-filter shading rects keep stale
geometry at opacity 0. A full render has neither. Stream groups don't skip
invisible elements yet; to change that, set `skipInvisible` in `TREE_GROUPS` in
`domSnapshot.mjs`.

With streams on, the tips and branches inside streams aren't drawn, so the stream
elements are what gets compared for those parts of the tree.

**Not recorded for the tree:**
- the regression line (scatterplot) and vaccine crosses;
- tanglegram connecting lines;
- tip and branch properties not listed above, e.g. `fill-opacity`, `stroke-opacity`,
  `stroke-dasharray`, `font-family`, `font-weight`, and anything set by CSS classes.

### Entropy and frequencies panels

For each panel, **every element under its `<svg>`** is turned into one record (children
of a `<text>` are not visited). Panels have few stable ids, so records are compared as
multisets, independent of DOM order. Each record holds:

- `path`: the element's ancestry as `tag.class` from the `<svg>` down (e.g.
  `svg/g/rect.bar`), and its `id`, if any;
- numbers (rounded to 0.1): `x`, `y`, `x1`, `x2`, `y1`, `y2`, `cx`, `cy`, `r`,
  `width`, `height`, `opacity`, `fill-opacity`, `stroke-width`, `font-size`;
- strings with every number in them rounded to 0.1: `d`, `transform`, `points`;
- exact strings: `fill`, `stroke`, `visibility`, `display`, `text-anchor`;
- for `<text>`: its text content.

The panel's card title (`#CardTitle`) and the `<svg>`'s `width` and `height` are also
compared. A panel that isn't rendered is recorded as absent, and both sides have to
agree on that.

**Entropy** (`svg#d3entropyParent`) includes:
- bars (`rect.bar`, with per-position ids), the "data loading" placeholder
  (`rect.loading`) and the "no mutations" text;
- the main and navigation x-axes, the y-axis (tick lines and text) and the axis label;
- gene/CDS annotations in both tracks (`rect.gene` / `path.gene` and their name text);
- the navigation brush: its selection rect and handles, the custom wrap-around selection
  (`rect.selection-wrapping`), the clip path (`#cliprect`) and the key-press overlay.

**Frequencies** (`svg#d3frequenciesSVG`) includes:
- the stream areas (`path` with `d`, `fill` and `opacity`) and the labels drawn over
  them;
- the x and y axes (tick lines and text);
- the projection pivot line and "Projection" text, and the hover line (`#vline`,
  normally hidden).

**Not recorded for the panels:** anything set by CSS classes, attributes outside the
lists above (e.g. `stroke-dasharray`, `font-family`, `clip-path`), the panels' HTML
(toggle buttons, the frequencies legend and hover info boxes), and tooltips.

### Outside the snapshot

- The map and measurements panels.
- The legend.
- The sidebar, header and footer, the narrative, and all other HTML.

Cross-commit recordings also save a full-page screenshot, which shows all of these.
The screenshots are only checked for being byte-identical, though, not used for
pass/fail.

### Notes

Each result line shows `[panels entropy=yes|no frequencies=yes|no]`, so you can see
whether a panel was actually exercised.

`mumps` is the only test dataset with tip frequencies, so the frequencies scenarios use
it. The map panel is never requested because it fetches map tiles over the network.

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

### HTML report

`--compare-commits A B` also writes an interactive report to
`snapshots/<labelA>-<labelB>.html` (`htmlReport.mjs`; no dependencies, CSS and JS
inline). It references the screenshots by relative path, so serve the `snapshots`
directory and open the file there:

```bash
npx serve test/render-equivalence/snapshots   # then open /<labelA>-<labelB>.html
```

The sidebar lists the run's details and one button per scenario (green: same render,
orange: differs or not comparable). For the selected scenario, the main panel shows the
text printed for it, then a draggable wipe between the screenshots of A (left) and B
(right). Keys: ↑/↓ change scenario, Shift+←/→ move the wipe. The selected
scenario is kept in the URL hash.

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

When recording, an incremental-vs-full **failure** also saves two full-page screenshots
next to the recordings, to help with debugging:
`<scenario-id>-incremental.png` (the page after the incremental update) and
`<scenario-id>-fresh.png` (a fresh load of the URL it ended on). They're removed again
the next time the scenario passes. With `--no-record` no screenshots are taken.

Recording a label again overwrites its files. Each recording stores its snapshot format
(`SNAPSHOT_FORMAT` in `domSnapshot.mjs`, bumped whenever what's recorded changes).
Recordings with different formats aren't compared: the scenario is reported as "not
comparable" and you need to re-record the older one. The full suite (the incremental checks)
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
