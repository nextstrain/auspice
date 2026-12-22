# Render-equivalence suite

`npm run render-equiv` is a regression suite that guards the incremental tree-update path.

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
```

The process exits non-zero if any scenario fails.

## Files

- `renderEquivalence.mjs` — entrypoint: drives each scenario and reports PASS/FAIL.
- `scenarios.mjs` — scenario definitions (dataset, starting params, incremental steps).
- `domSnapshot.mjs` — captures and compares the tree, entropy and frequencies SVG DOM.

Building and serving are shared with the profiling harness
(`test/profiling/buildAndServe.mjs`): it uses a production build in `dist/` and serves
`test/data` and `test/fetched-jsons` on :4000. It reuses a server already listening on
:4000, so stop any other one first. Fetch the larger test datasets (e.g. `spike-sm`)
with `node scripts/fetch-test-data`.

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

Because both sides come from the **same build**, this suite catches incremental-vs-full
discrepancies, not changes in output between two versions of the code.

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
