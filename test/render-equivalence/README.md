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
- `domSnapshot.mjs` — captures and compares the tree SVG DOM.

Building and serving are shared with the profiling harness
(`test/profiling/buildAndServe.mjs`): it uses a production build in `dist/` and serves
`test/data` and `test/fetched-jsons` on :4000. It reuses a server already listening on
:4000, so stop any other one first. Fetch the larger test datasets (e.g. `spike-sm`)
with `node scripts/fetch-test-data`.

## What is compared

The snapshot covers the main tree SVG only: tip circles (position, radius, fill, stroke,
visibility), branch stems and tees (path, stroke, stroke-width, visibility), confidence
intervals, and label groups. Values are normalised so cosmetic draw-vs-update
differences (e.g. `2` vs `2px`) don't register.

Not covered: the entropy, frequencies, map and measurements panels, the legend, and
anything outside the tree SVG.

Because both sides come from the **same build**, this suite catches incremental-vs-full
discrepancies, not changes in output between two versions of the code.

## Output

Each scenario prints a line such as:

```
  [PASS] ebola-colorby-categorical      mismatch=0 changed=4788
```

- `mismatch` — number of differing elements/properties between incremental and full render.
- `changed` — number of elements that changed from the starting state; `0` is flagged
  with a warning because it suggests the operation didn't actually do anything.
- failures list example diffs (`class id prop: ref=… incr=…`), and any page errors are flagged.
