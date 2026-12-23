import { NODE_VISIBLE } from "./globals";
import { isColorByGenotype } from "./getGenotype";
import { getTraitFromNode } from "../util/treeMiscHelpers";

export const unassigned_label = "unassigned";

/**
 * Assign a given node to a category for the current colorScale / colorBy.
 * Categories are legend values for the given coloring (or potentially
 * a subset of legend values) and therefore will have a corresponding `colorScale.legendBounds`.
 * A node value, `v`, is assigned to a category with legend bounds {a,b} if `v \in (a, b]`
 * unless we are in the first category in which case it's `v \in [a, b]` (to consider the `v=a` case)
 * See also `determineLegendMatch`.
 * @return {any} element of `categories` OR `unassigned_label`
 */
const assignCategory = (colorScale, categories, node, colorBy, isGenotype) => {
  if (isGenotype) return node.currentGt;
  const value = getTraitFromNode(node, colorBy);

  if (!colorScale.continuous) {
    /* Note - the following conditional previously applied to continuous scales
    as well, but caused bugs in cases such as `value=0`. We should centralise and clarify
    what we mean by unknown values as there may well be bugs in here -- for instance
    can ordinal scales have `value=0`? I'm leaving it here for now to preserve previous
    behavior for non-continous scales                                   james, march 2023 */
    if (!value || value === "unknown") {
      return unassigned_label;
    }
    return value;
  }

  for (let i = 0; i < categories.length; i++) {
    const category = categories[i];
    const lowerBound = colorScale.legendBounds[category][0];
    const upperBound = colorScale.legendBounds[category][1];
    /* the following looks like it's checking `value \in [a,b]` however because category values
    are ascending the case where `value=a` can only occur for the first category (i=0). There
    is an assumption here that `b_i = a_{i+1}`; if this is not true then there is a bug in
    the generation of the bounds. */
    if (value <= upperBound && value >= lowerBound) {
      return category;
    }
  }
  /* no matching category */
  // console.log("Could not assign", value, "to a category");
  return unassigned_label;
};

// Returns a boolean specifying if frequencies are allowed to be normalized
// Currently normalization is unconditionally allowed (the previous pivot-total threshold
// check was commented out), so avoid an O(tips * pivots) loop whose result is discarded.
export const checkIfNormalizableFromRawData = () => true;

export const computeMatrixFromRawData = (
  data,
  pivots,
  nodes,
  visibility,
  colorScale,
  colorBy,
  normalizeFrequencies
) => {
  /* color scale domain forms the categories in the stream graph */
  const categories = colorScale.legendValues.filter((d) => d !== undefined);
  const isGenotype = isColorByGenotype(colorBy);

  /* Matrix shape: first level (keys of Map) are values of the current colorBy. Type is preserved (hence the use of a Map())
                   second level (elements of array) are the pivots & their frequency value.
                   matrix.get('22L')[3] is the (3+1)th pivot for the color-by value 21L */
  const matrix = new Map();
  const pivotsLen = pivots.length;
  categories.forEach((x) => {
    matrix.set(x, new Array(pivotsLen).fill(0));
  });
  matrix.set(unassigned_label, new Array(pivotsLen).fill(0)); // Will be removed later if no nodes assigned.

  const debugPivotTotals = new Array(pivotsLen).fill(0);
  for (let idx = 0; idx < data.length; idx++) {
    const d = data[idx];
    if (visibility[d.idx] === NODE_VISIBLE) {
      const category = assignCategory(colorScale, categories, nodes[d.idx], colorBy, isGenotype);
      const row = matrix.get(category);
      const values = d.values;
      for (let i = 0; i < pivotsLen; i++) {
        const v = values[i];
        row[i] += v;
        debugPivotTotals[i] += v;
      }
    }
  }

  if (normalizeFrequencies) {
    const minVal = 1e-7;
    for (const [, row] of matrix) {
      for (let i = 0; i < pivotsLen; i++) {
        const norm = debugPivotTotals[i];
        row[i] = norm > minVal ? row[i] / norm : 0.0;
      }
    }
  }

  if (matrix.get(unassigned_label).reduce((a, b) => a + b, 0) === 0) {
    matrix.delete(unassigned_label);
  }
  return matrix;
};

export const processFrequenciesJSON = (rawJSON, tree, controls) => {
  /* this function can throw */
  const pivots = rawJSON.pivots.map((d) => Math.round(parseFloat(d) * 100) / 100);
  let projection_pivot = null;
  if ("projection_pivot" in rawJSON) {
    projection_pivot = Math.round(parseFloat(rawJSON.projection_pivot) * 100) / 100;
  }
  if (!tree.loaded) {
    throw new Error("tree not loaded");
  }
  const data = [];
  tree.nodes
    .filter((d) => !d.hasChildren)
    .forEach((n) => {
      if (!rawJSON[n.name]) {
        console.warn(`No tip frequency information for ${n.name}`);
        return;
      }
      data.push({
        idx: n.arrayIdx,
        values: rawJSON[n.name].frequencies
      });
    });

  const normalizeFrequencies =
    controls.normalizeFrequencies &&
    checkIfNormalizableFromRawData(data, pivots, tree.nodes, tree.visibility);

  const matrix = computeMatrixFromRawData(
    data,
    pivots,
    tree.nodes,
    tree.visibility,
    controls.colorScale,
    controls.colorBy,
    normalizeFrequencies
  );
  return {
    data,
    pivots,
    matrix,
    projection_pivot,
    normalizeFrequencies
  };
};
