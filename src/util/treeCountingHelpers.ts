import { Colorings } from "../reducers/metadata.types";
import { ReduxNode, TraitCounts, Visibility } from "../reducers/tree/types";
import { NODE_VISIBLE } from "./globals";
import { getTraitFromNode } from "./treeMiscHelpers";

/**
* traverse the tree to get state counts for supplied traits.
*/
export const countTraitsAcrossTree = (
  /** list of nodes */
  nodes: ReduxNode[],

  /** list of traits to count across the tree */
  traits: string[],

  /** if Array provided then only consider visible nodes. If false, consider all nodes. */
  visibility: Visibility[] | false,

  /** only consider terminal / leaf nodes? */
  terminalOnly: boolean,
): TraitCounts => {
  const counts: TraitCounts = {};
  const traitMaps: Map<unknown, number>[] = traits.map((trait) => {
    const m = new Map();
    counts[trait] = m;
    return m;
  });
  const nTraits = traits.length;

  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (terminalOnly && node.hasChildren) {
      continue;
    }
    if (visibility && visibility[node.arrayIdx] !== NODE_VISIBLE) {
      continue;
    }
    for (let t = 0; t < nTraits; t++) {
      const value = getTraitFromNode(node, traits[t]);      // value is "USA", "black" etc
      if (value === undefined) continue;                    // check for invalid values
      const map = traitMaps[t];
      map.set(value, (map.get(value) || 0) + 1);
    }
  }
  return counts;
};


/**
 * Scan terminal nodes and gather all trait names with at least one valid value.
 * Includes a hardcoded list of trait names we will ignore, as well as any trait
 * which we know is continuous (via a colouring definition) because the
 * filtering is not designed for these kinds of data (yet).
 */
export const gatherTraitNames = (
  nodes: ReduxNode[],
  colorings: Colorings,
): string[] => {
  const ignore = new Set([
    'num_date',
    ...Object.entries(colorings).filter(([_, info]) => info.type==='continuous').map(([name, _]) => name),
  ])
  const names = new Set<string>();
  for (const node of nodes) {
    if (node.hasChildren) continue;
    for (const traitName in node.node_attrs || {}) {
      if (ignore.has(traitName)) continue;
      if (names.has(traitName)) continue;
      if (getTraitFromNode(node, traitName)) { // ensures validity
        names.add(traitName);
      }
    }
  }
  return [...names]
}

/**
 * for each node, calculate the number of subtending tips which are visible
 * side effects: n.tipCount for each node
 */
export const calcTipCounts = (
  /** deserialized JSON root to begin traversal */
  node: ReduxNode,

  visibility: Visibility[],
): void => {
  node.tipCount = 0;
  if (typeof node.children !== "undefined") {
    for (let i = 0; i < node.children.length; i++) {
      calcTipCounts(node.children[i], visibility);
      node.tipCount += node.children[i].tipCount;
    }
  } else {
    node.tipCount = visibility[node.arrayIdx] === NODE_VISIBLE ? 1 : 0;
  }
};

/**
 * calculate the total number of tips in the tree
 */
export const calcTotalTipsInTree = (nodes: ReduxNode[]): number => {
  let count = 0;
  nodes.forEach((n) => {
    if (!n.hasChildren) count++;
  });
  return count;
};

/**
* for each node, calculate the number of subtending tips (alive or dead)
* side effects: n.fullTipCount for each node
*/
export const calcFullTipCounts = (
  /** deserialized JSON root to begin traversal */
  node: ReduxNode,
): void => {
  node.fullTipCount = 0;
  if (typeof node.children !== "undefined") {
    for (let i = 0; i < node.children.length; i++) {
      calcFullTipCounts(node.children[i]);
      node.fullTipCount += node.children[i].fullTipCount;
    }
  } else {
    node.fullTipCount = 1;
  }
};
