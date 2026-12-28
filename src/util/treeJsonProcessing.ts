import { getDefaultTreeState } from "../reducers/tree";
import { Mutations, ReduxNode, TreeState } from "../reducers/tree/types";
import { getVaccineFromNode, getTraitFromNode, getDivFromNode } from "./treeMiscHelpers";
import { calcFullTipCounts } from "./treeCountingHelpers";
import { timerStart, timerEnd } from "./perf";

const pseudoRandomName = (): string => (Math.random()*1e32).toString(36).slice(0, 6);

/**
 * Adds the following properties to each node:
 * - fullTipCount
 * - hasChildren
 * - arrayIdx
 */
const processNodes = (nodes: ReduxNode[]): {
  /** collection of all `node_attr` keys whose values are Objects */
  nodeAttrKeys: Set<string>

  /** input array (kinda unnecessary) */
  nodes: ReduxNode[]
} => {
  const nodeNamesSeen = new Set<string>();
  const nodeAttrKeys = new Set<string>();
  calcFullTipCounts(nodes[0]); /* recursive. Uses d.children */
  nodes.forEach((d, idx) => {
    d.arrayIdx = idx; /* set an index so that we can access visibility / nodeColors if needed */
    d.hasChildren = typeof d.children !== "undefined";

    /* duplicate or missing names are an error with the dataset, but typically result in
    very hard-to-interpret Auspice errors which we can improve by detecting problems early */
    if (!d.name) {
      d.name = pseudoRandomName();
      console.warn(`Tree node without a name detected. Using the name '${d.name}' and continuing...`);
    }
    if (nodeNamesSeen.has(d.name)) {
      const prev = d.name;
      d.name = `${d.name}_${pseudoRandomName()}`;
      console.warn(`Tree node detected with a duplicate name. Changing '${prev}' to '${d.name}' and continuing...`);
    }
    nodeNamesSeen.add(d.name);

    const attrs = d.node_attrs;
    if (attrs) {
      for (const attrKey in attrs) {
        if (!nodeAttrKeys.has(attrKey)) {
          const attrValue = attrs[attrKey];
          if (typeof attrValue === 'object' && attrValue !== null && 'value' in attrValue) {
            nodeAttrKeys.add(attrKey);
          }
        }
      }
    }

  });
  return {nodeAttrKeys, nodes};
};

/**
 * Scan the tree for `node.branch_attrs.labels` dictionaries and collect all available
 * (These are the options for the "Branch Labels" sidebar dropdown)
 */
const processBranchLabelsInPlace = (nodes: ReduxNode[]): string[] => {
  const availableBranchLabels = new Set<string>();
  nodes.forEach((n) => {
    if (n.branch_attrs && n.branch_attrs.labels) {
      Object.keys(n.branch_attrs.labels)
        .forEach((labelName) => {
          availableBranchLabels.add(labelName);
          /* cast all branch label values to strings */
          n.branch_attrs.labels[labelName] = String(n.branch_attrs.labels[labelName]);
        });
    }
  });
  return ["none", ...availableBranchLabels];
};


const makeSubtreeRootNode = (
  nodesArray: ReduxNode[],
  subtreeIndicies: number[],
): ReduxNode => {
  const node: ReduxNode = {
    name: "__ROOT",
    node_attrs: {hidden: "always"},
    children: subtreeIndicies.map((idx) => nodesArray[idx])
  };
  node.parent = node;
  // ensure root has minimum observed divergence & date (across subtree roots)
  const observedDivs = node.children.map((n) => getDivFromNode(n)).filter((div) => div!==undefined);
  if (observedDivs.length) node.node_attrs.div = Math.min(...observedDivs);
  const observedTimes = node.children.map((n) => getTraitFromNode(n, "num_date")).filter((num_date) => num_date!==undefined);
  if (observedTimes.length) node.node_attrs.num_date = {value: Math.min(...observedTimes)};
  return node;
};

/**
*  Pre-order tree traversal visits each node using stack.
*  Checks if leaf node based on node.children
*  pushes all children into stack and continues traversal.
*/
const flattenTree = (
  /** deserialized JSON root to begin traversal */
  root: ReduxNode,
  /** target array to append into (avoids spread-argument stack overflow on large trees) */
  array: ReduxNode[],
): void => {
  const stack: ReduxNode[] = [root];
  while (stack.length !== 0) {
    const node = stack.pop();
    const div: unknown = node.node_attrs?.div;
    if (div !== undefined && !Number.isFinite(div)) {
      const repr = typeof div === "number" ? String(div) : JSON.stringify(div);
      const type = div === null ? "null" : typeof div;
      throw new Error(`Node "${node.name}" has node_attrs.div ${repr} of type ${type}; expected a finite number or undefined`);
    }
    array.push(node);
    if (node.children) {
      for (let i = node.children.length - 1; i >= 0; i -= 1) {
        stack.push(node.children[i]);
      }
    }
  }
};

/**
*  Add reference to node.parent for each node in tree
*  For root add root.parent = root
*  Pre-order tree traversal visits each node using stack.
*  Checks if leaf node based on node.children
*  pushes all children into stack and continues traversal.
*/
const appendParentsToTree = (
  /** deserialized JSON root to begin traversal */
  root: ReduxNode,
): void => {
  root.parent = root;
  const stack: ReduxNode[] = [];
  stack.push(root);

  while (stack.length !== 0) {
    const node = stack.pop();
    if (node.children) {
      for (let i = node.children.length - 1; i >= 0; i -= 1) {
        node.children[i].parent = node;
        stack.push(node.children[i]);
      }
    }
  }
};

/**
 * Currently this is limited in scope, but is intended to parse
 * information on a branch_attr indicating information about minor/
 * major parents (e.g. recombination, subtree position in another tree).
 */
const addParentInfo = (nodes: ReduxNode[]): void => {
  nodes.forEach((n) => {
    n.parentInfo = {
      original: n.parent
    };
  });
};

/**
 * Points the `parent` of each subtree root (i.e. each dataset root) at the synthetic `__ROOT` node,
 * rather than at itself, so that walking up `.parent` links always ends at `__ROOT` (the only node
 * with `parent === self`). This must run after `addParentInfo` so that `parentInfo.original`
 * keeps the node's own (self) parent, which is what the stem calculations use.
 */
export const linkSubtreeRootsToSyntheticRoot = (syntheticRoot: ReduxNode): void => {
  for (const child of syntheticRoot.children) {
    child.parent = syntheticRoot;
  }
};

/**
 * Collects all mutations on the tree
 * @todo   The original remit of this function was for homoplasy detection.
 *         If storing all the mutations becomes an issue, we may be able use an array
 *         of mutations observed more than once.
 */
const collectObservedMutations = (nodesArray: ReduxNode[]): Mutations => {
  const mutations: Mutations = {};
  for (let i = 0; i < nodesArray.length; i++) {
    const branchMuts = nodesArray[i].branch_attrs?.mutations;
    if (!branchMuts) continue;
    for (const gene in branchMuts) {
      const muts = branchMuts[gene];
      for (let j = 0; j < muts.length; j++) {
        const key = `${gene}:${muts[j]}`;
        // eslint-disable-next-line @typescript-eslint/no-unused-expressions
        mutations[key] ? mutations[key]++ : (mutations[key] = 1);
      }
    }
  }
  return mutations;
};

export const treeJsonToState = (treeJSON): TreeState => {
  timerStart("treeJsonToState");
  const trees = Array.isArray(treeJSON) ? treeJSON : [treeJSON];
  /* Reserve index 0 for __ROOT so we don't have to shift every node with unshift() */
  const nodesArray: ReduxNode[] = [undefined];
  const subtreeIndicies = [];
  for (const treeRootNode of trees) {
    appendParentsToTree(treeRootNode);
    subtreeIndicies.push(nodesArray.length);
    flattenTree(treeRootNode, nodesArray);
  }
  nodesArray[0] = makeSubtreeRootNode(nodesArray, subtreeIndicies);
  const {nodeAttrKeys, nodes} = processNodes(nodesArray);
  addParentInfo(nodesArray);
  linkSubtreeRootsToSyntheticRoot(nodesArray[0]);
  const vaccines = nodes.filter((d) => {
    const v = getVaccineFromNode(d);
    return (v && (Object.keys(v).length > 1 || Object.keys(v)[0] !== "serum"));
  });
  const availableBranchLabels = processBranchLabelsInPlace(nodesArray);
  const observedMutations = collectObservedMutations(nodesArray);
  timerEnd("treeJsonToState");
  return {
    ...getDefaultTreeState(),
    nodes,
    nodeAttrKeys,
    vaccines,
    observedMutations,
    availableBranchLabels,
    loaded: true,
  };
};
