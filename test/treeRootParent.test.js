import { treeJsonToState } from "../src/util/treeJsonProcessing";
import { findFilteredMRCA } from "../src/util/treeVisibilityHelpers";
import { getParentBeyondPolytomy, stemParent } from "../src/components/tree/phyloTree/helpers";
import { applyInViewNodesToTree, getFocusedNodes } from "../src/actions/tree";
import { NODE_VISIBLE } from "../src/util/globals";

/**
 * __ROOT (idx 0) -> root (1) -> [cladeA (2) -> [tipA1 (3), tipA2 (4)], tipB (5)]
 */
const makeTree = (nucMutations = false) => treeJsonToState({
  name: "root",
  node_attrs: {div: 0, num_date: {value: 2000}},
  children: [
    {
      name: "cladeA",
      node_attrs: {div: 1, num_date: {value: 2001}},
      branch_attrs: nucMutations ? {mutations: {nuc: ["A1T"]}} : {},
      children: [
        {name: "tipA1", node_attrs: {div: 2, num_date: {value: 2002}}},
        {name: "tipA2", node_attrs: {div: 2, num_date: {value: 2002}}},
      ],
    },
    {name: "tipB", node_attrs: {div: 2, num_date: {value: 2002}}},
  ],
});

const idx = (tree, name) => tree.nodes.find((n) => n.name === name).arrayIdx;

describe("Dataset root is linked to the synthetic __ROOT node", () => {
  test("__ROOT is the only node which is its own parent", () => {
    const {nodes} = makeTree();
    expect(nodes[0].name).toBe("__ROOT");
    expect(nodes.filter((n) => n.parent === n).map((n) => n.name)).toEqual(["__ROOT"]);
    expect(nodes[1].name).toBe("root");
    expect(nodes[1].parent).toBe(nodes[0]);
  });

  test("Every node reaches __ROOT by walking up parents", () => {
    for (const n of makeTree().nodes) {
      let cur = n;
      for (let i = 0; cur.parent !== cur && i < 100; i++) cur = cur.parent;
      expect(cur.name).toBe("__ROOT");
    }
  });

  test("Stems of the dataset root still start at the dataset root", () => {
    const {nodes} = makeTree();
    expect(stemParent(nodes[1])).toBe(nodes[1]);
  });

  test.each([false, true])("Zooming out from the dataset root reaches __ROOT (nuc mutations: %s)", (nuc) => {
    const tree = makeTree(nuc);
    const root = tree.nodes[1];
    // minimal stand-in for the phylotree object which the tolerance calculations reach into
    root.shell = {that: {dateRange: [2000, 2002], xScale: {domain: () => [0, 2]}, nodes: [{depth: 0}]}};
    for (const measure of ["div", "num_date"]) {
      expect(getParentBeyondPolytomy(root, measure, tree.observedMutations).arrayIdx).toBe(0);
    }
  });
});

describe("findFilteredMRCA", () => {
  const filteredFor = (tree, names) => tree.nodes.map((n) => names.includes(n.name));

  test("Finds the clade containing all matching tips", () => {
    const tree = makeTree();
    const filtered = filteredFor(tree, ["tipA1", "tipA2"]);
    expect(findFilteredMRCA(tree.nodes, filtered)).toBe(idx(tree, "cladeA"));
  });

  test("Finds the dataset root (not __ROOT) when the tips span the tree", () => {
    const tree = makeTree();
    const filtered = filteredFor(tree, ["tipA1", "tipB"]);
    expect(findFilteredMRCA(tree.nodes, filtered)).toBe(idx(tree, "root"));
  });

  test("Finds a single matching tip", () => {
    const tree = makeTree();
    const filtered = filteredFor(tree, ["tipB"]);
    expect(findFilteredMRCA(tree.nodes, filtered)).toBe(idx(tree, "tipB"));
  });
});

/**
 * Forest: __ROOT (0) -> [singletonA (1), rootB (2) -> [tipB1 (3), tipB2 (4)]]
 * singletonA is a subtree consisting of a single (labelled) tip.
 */
const makeForest = () => treeJsonToState([
  {
    name: "singletonA",
    node_attrs: {div: 0, num_date: {value: 2000}},
    branch_attrs: {labels: {clade: "A"}},
  },
  {
    name: "rootB",
    node_attrs: {div: 0, num_date: {value: 2000}},
    children: [
      {name: "tipB1", node_attrs: {div: 1, num_date: {value: 2001}}},
      {name: "tipB2", node_attrs: {div: 1, num_date: {value: 2001}}},
    ],
  },
]);

describe("Singleton subtree roots in a forest", () => {
  test("Zooming to a singleton subtree (before shells exist) only puts that subtree in view", () => {
    const tree = makeForest();
    applyInViewNodesToTree(idx(tree, "singletonA"), tree);
    const inView = tree.nodes.filter((n) => n.inView).map((n) => n.name);
    expect(inView).toEqual(["singletonA"]);
  });

  test("Zooming to a tip of a normal subtree puts its parent's clade in view", () => {
    const tree = makeForest();
    applyInViewNodesToTree(idx(tree, "tipB1"), tree);
    const inView = tree.nodes.filter((n) => n.inView).map((n) => n.name);
    expect(inView).toEqual(["rootB", "tipB1", "tipB2"]);
  });

  test("Focus roots include a visible singleton subtree root", () => {
    const tree = makeForest();
    const visibility = tree.nodes.map((n) => n.name === "singletonA" ? NODE_VISIBLE : 0);
    expect(getFocusedNodes(tree.nodes, visibility).roots).toEqual([idx(tree, "singletonA")]);
  });
});
