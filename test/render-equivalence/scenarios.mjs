/**
 * Render-equivalence scenarios.
 *
 * Scenario schema:
 *   { id, dataset, base, steps, slow? }
 *   - dataset: URL path segment (served from test/data or test/fetched-jsons)
 *   - base:    initial query params for the first (full) load
 *   - steps:   each step merges `set` into the running params and drives one
 *              incremental op (pushState + popstate)
 *   - slow:    use a longer load timeout (large datasets)
 *
 * A param value of `true` produces a valueless query param (e.g. `ci`).
 * A value of `null` (or `false`/`undefined`) leaves the param out of the URL, so
 * a step can remove a base param, e.g. `{ set: { streamLabel: null } }`. The app
 * then uses its default for that param, which may come from the dataset JSON,
 * so it isn't necessarily "off".
 *
 * Every scenario also compares the entropy & frequencies panels. Scenarios with
 * `d: "tree"` check that neither side renders them; the panel scenarios below
 * turn them on. `mumps` is the only test dataset with a tip-frequencies sidecar.
 * The map panel is never requested (it fetches map tiles over the network).
 */

const PANELS = "tree,entropy,frequencies";

export const SCENARIOS = [
  // ---- ebola: single operations ----
  { id: "ebola-colorby-categorical", dataset: "ebola-ebov-2013", base: { d: "tree", c: "country" }, steps: [{ set: { c: "division" } }] },
  { id: "ebola-colorby-continuous", dataset: "ebola-ebov-2013", base: { d: "tree", c: "country" }, steps: [{ set: { c: "num_date" } }] },
  { id: "ebola-layout-radial", dataset: "ebola-ebov-2013", base: { d: "tree", l: "rect" }, steps: [{ set: { l: "radial" } }] },
  { id: "ebola-layout-unrooted", dataset: "ebola-ebov-2013", base: { d: "tree", l: "rect" }, steps: [{ set: { l: "unrooted" } }] },
  { id: "ebola-layout-clock", dataset: "ebola-ebov-2013", base: { d: "tree", l: "rect" }, steps: [{ set: { l: "clock" } }] },
  { id: "ebola-layout-scatter", dataset: "ebola-ebov-2013", base: { d: "tree", l: "rect" }, steps: [{ set: { l: "scatter" } }] },
  { id: "ebola-distance", dataset: "ebola-ebov-2013", base: { d: "tree", m: "num_date" }, steps: [{ set: { m: "div" } }] },
  { id: "ebola-datefilter", dataset: "ebola-ebov-2013", base: { d: "tree" }, steps: [{ set: { dmin: "2014-08-01", dmax: "2015-03-01" } }] },
  { id: "ebola-traitfilter", dataset: "ebola-ebov-2013", base: { d: "tree" }, steps: [{ set: { f_country: "Sierra Leone" } }] },
  { id: "ebola-zoom", dataset: "ebola-ebov-2013", base: { d: "tree" }, steps: [{ set: { f_country: "Sierra Leone", treeZoom: "selected" } }] },
  { id: "ebola-confidence", dataset: "ebola-ebov-2013", base: { d: "tree", m: "num_date" }, steps: [{ set: { ci: true } }] },

  // ---- ebola: combinations (sequenced incremental ops) ----
  { id: "ebola-filter-then-colorby", dataset: "ebola-ebov-2013", base: { d: "tree", c: "country" }, steps: [{ set: { f_country: "Sierra Leone" } }, { set: { c: "division" } }] },
  { id: "ebola-colorby-then-zoom", dataset: "ebola-ebov-2013", base: { d: "tree", c: "country" }, steps: [{ set: { c: "division" } }, { set: { f_country: "Sierra Leone", treeZoom: "selected" } }] },
  { id: "ebola-date-then-layout", dataset: "ebola-ebov-2013", base: { d: "tree" }, steps: [{ set: { dmin: "2014-08-01", dmax: "2015-03-01" } }, { set: { l: "radial" } }] },
  { id: "ebola-filter-date-colorby", dataset: "ebola-ebov-2013", base: { d: "tree", c: "country" }, steps: [{ set: { f_country: "Sierra Leone" } }, { set: { dmin: "2014-08-01", dmax: "2015-03-01" } }, { set: { c: "division" } }] },

  // ---- zika: variety ----
  { id: "zika-colorby", dataset: "zika", base: { d: "tree", c: "country" }, steps: [{ set: { c: "region" } }] },
  { id: "zika-layout-unrooted", dataset: "zika", base: { d: "tree", l: "rect" }, steps: [{ set: { l: "unrooted" } }] },

  // ---- spike-sm (35k tips): scale + streamtrees (slow) ----
  { id: "spike-colorby", dataset: "spike-sm", base: { d: "tree", c: "clade_membership" }, steps: [{ set: { c: "region" } }], slow: true },
  { id: "spike-datefilter", dataset: "spike-sm", base: { d: "tree" }, steps: [{ set: { dmin: "2021-01-01", dmax: "2021-09-01" } }], slow: true },
  { id: "spike-entropy", dataset: "spike-sm", base: { d: "entropy" }, steps: [{ set: { c: "gt-ORF1b_1566" } }], slow: true },
  
  // ---- spike-sm (35k tips) + streamtrees (slow) ----
  { id: "spike-streams", dataset: "spike-sm", base: { d: "tree", streamLabel: "clade" }, steps: [{ set: { streamLabel: null } }], slow: true },
  /**
   * The following stream tree tests are FAILING and we should work out why in the future.
   * In all cases, the "fresh" render (i.e. apply 'steps' and refresh) is correct, but the incremental render
   * (apply 'steps') is removing the streamtree and rendering the normal tree.
   * This doesn't happen when manually using the sidebar UI.
   * Note that the change in zoom/color is working as expected.
   */
  // {id: "spike-streams-zoom", dataset: "spike-sm", slow: true,
  //   base: { d: "tree", c: "immune_escape", streamLabel: "emerging_lineage" },
  //   steps: [{ set: { label: 'emerging_lineage:24A' } }]
  // },
  // { id: "spike-streams-color-change", dataset: "spike-sm", base: { d: "tree", streamLabel: "clade" }, steps: [{ set: { c: "immune_escape" } }], slow: true },
  // { id: "spike-streams-label-change", dataset: "spike-sm", base: { d: "tree", streamLabel: "clade" }, steps: [{ set: { streamLabel: "emerging_lineage" } }], slow: true },

  // ---- panels: entropy + frequencies (mumps has both) ----
  { id: "mumps-panels-colorby", dataset: "mumps", base: { d: PANELS, c: "country" }, steps: [{ set: { c: "region" } }] },
  { id: "mumps-panels-colorby-continuous", dataset: "mumps", base: { d: PANELS, c: "country" }, steps: [{ set: { c: "num_date" } }] },
  { id: "mumps-panels-colorby-nuc-gt", dataset: "mumps", base: { d: PANELS, c: "country" }, steps: [{ set: { c: "gt-nuc_9073" } }] },
  { id: "mumps-panels-colorby-aa-gt", dataset: "mumps", base: { d: PANELS, c: "country" }, steps: [{ set: { c: "gt-HN_474" } }] },
  { id: "mumps-panels-datefilter", dataset: "mumps", base: { d: PANELS }, steps: [{ set: { dmin: "2010-01-01", dmax: "2020-01-01" } }] },
  { id: "mumps-panels-traitfilter", dataset: "mumps", base: { d: PANELS }, steps: [{ set: { f_region: "Asia" } }] },
  // Disabled: fails due to an app bug, not a harness problem. An incremental URL change of only
  // gmin/gmax doesn't move the entropy zoom (the full render is zoomed, the incremental one isn't).
  // EntropyChart.update() (src/components/entropy/entropyD3.js) receives recomputed bars, takes its
  // `newBars` branch, and only applies zoomMin/zoomMax there if the CDS or selected positions also
  // changed (see the "TODO XXX" comment in that function). Re-enable once that's fixed.
  // { id: "mumps-panels-entropy-zoom", dataset: "mumps", base: { d: PANELS }, steps: [{ set: { gmin: 6000, gmax: 9000 } }] },
  { id: "mumps-panels-show", dataset: "mumps", base: { d: "tree" }, steps: [{ set: { d: PANELS } }] },
  { id: "mumps-panels-hide", dataset: "mumps", base: { d: PANELS }, steps: [{ set: { d: "tree" } }] },
  { id: "mumps-panels-filter-gt-zoom", dataset: "mumps", base: { d: PANELS, c: "country" }, steps: [{ set: { f_region: "Asia" } }, { set: { c: "gt-HN_474" } }, { set: { gmin: 6000, gmax: 9000 } }] },
  { id: "ebola-entropy-datefilter", dataset: "ebola-ebov-2013", base: { d: "tree,entropy" }, steps: [{ set: { dmin: "2014-08-01", dmax: "2015-03-01" } }] },
  { id: "spike-entropy-datefilter", dataset: "spike-sm", base: { d: "tree,entropy" }, steps: [{ set: { dmin: "2021-01-01", dmax: "2021-09-01" } }], slow: true },
];
