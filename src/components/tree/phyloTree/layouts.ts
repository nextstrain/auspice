/* eslint-disable no-multi-spaces */
/* eslint-disable space-infix-ops */
import { scaleLinear, ScalePoint, scalePoint } from "d3-scale";
import { timerStart, timerEnd } from "../../../util/perf";
import { getTraitFromNode, getDivFromNode } from "../../../util/treeMiscHelpers";
import { DISTANCE, setDistanceMetric, isMutationCountBranchLength } from "../../../util/computeDistanceMetric";
import { stemParent, nodeOrdering } from "./helpers";
import { numDate } from "../../../util/colorHelpers";
import { Layout, ScatterVariables } from "../../../reducers/controls";
import { ReduxNode, colorBySymbol } from "../../../reducers/tree/types";
import { Distance, Params, PhyloNode, PhyloTreeType, Ripple, TipLabelCallback } from "./types";

/**
 * assigns the attribute this.layout and calls the function that
 * calculates the x,y coordinates for the respective layouts
 */
export const setLayout = function setLayout(
  this: PhyloTreeType,
  layout?: Layout,
  scatterVariables?: ScatterVariables,
): void {
  // console.log("set layout");
  timerStart("setLayout");
  if (typeof layout === "undefined" || layout !== this.layout) {
    this.nodes.forEach((d) => {d.update = true;});
  }
  if (typeof layout === "undefined") {
    this.layout = "rect";
  } else {
    this.layout = layout;
  }

  // remove any regression. This will be recalculated if required.
  this.regression = undefined;

  // assign scatterVariables, needed for clock / scatter layouts.
  // P.S. we overwrite the x & y axis for clock views _only_ within PhyloTree. This allows
  // the scatterplot variables to be remembered while viewing other layouts
  if (scatterVariables) this.scatterVariables = {...scatterVariables};
  if (this.layout === "clock") {
    this.scatterVariables.x="num_date";
    this.scatterVariables.y="div";
  }

  if (this.layout === "rect") {
    this.rectangularLayout();
  } else if (this.layout === "clock" || this.layout === "scatter") {
    this.scatterplotLayout();
  } else if (this.layout === "radial") {
    this.radialLayout();
  } else if (this.layout === "unrooted") {
    this.unrootedLayout();
  }
  timerEnd("setLayout");
};

/**
 * assignes x,y coordinates for a rectangular layout
 */
export const rectangularLayout = function rectangularLayout(this: PhyloTreeType): void {
  this.nodes.forEach((d) => {
    d.y = d.displayOrder; // precomputed y-values
    d.x = d.depth;    // depth according to current distance
    d.px = d.pDepth;  // parent positions
    d.py = d.y;
    // d.x_conf = d.conf; // assign confidence intervals
  });
  if (this.vaccines) {
    this.vaccines.forEach((d) => {
      d.xCross = d.crossDepth;
      d.yCross = d.y;
    });
  }
};

/**
 * assign x,y coordinates for nodes based upon user-selected variables
 * TODO: timeVsRootToTip is a specific instance of this
 */
export const scatterplotLayout = function scatterplotLayout(this: PhyloTreeType): void {
  if (!this.scatterVariables) {
    console.error("Scatterplot called without variables");
    return;
  }

  const getDisplayOrderPair = (this.scatterVariables.x==="displayOrder" || this.scatterVariables.y==="displayOrder") ?
    nodeOrdering(this.nodes) :
    undefined;

  /* Branch (distance) measures such as cumulative mutation counts can't be read from a node in
   * isolation - they require a traversal. We compute a `name -> value` lookup per such axis
   * (reusing it if both axes are the same measure) rather than mutating the active `DISTANCE`. */
  const xMeasure = this.scatterVariables.x;
  const yMeasure = this.scatterVariables.y;
  const xLookup = isMutationCountBranchLength(xMeasure) ?
    setDistanceMetric(this.nodes.map((d) => d.n), xMeasure, false) :
    undefined;
  const yLookup = isMutationCountBranchLength(yMeasure) ?
    (yMeasure===xMeasure ? xLookup : setDistanceMetric(this.nodes.map((d) => d.n), yMeasure, false)) :
    undefined;

  for (const d of this.nodes) {
    // set x and parent X values
    if (this.scatterVariables.x==="div") {
      d.x = getDivFromNode(d.n);
      d.px = getDivFromNode(stemParent(d.n));
    } else if (this.scatterVariables.x==="gt") {
      d.x = d.n.currentGt;
      d.px = stemParent(d.n).currentGt;
    } else if (this.scatterVariables.x==="displayOrder") {
      [d.x, d.px] = getDisplayOrderPair(d);
    } else if (xLookup) {
      d.x = xLookup[d.n.name];
      d.px = xLookup[stemParent(d.n).name];
    } else {
      d.x = getTraitFromNode(d.n, this.scatterVariables.x);
      d.px = getTraitFromNode(stemParent(d.n), this.scatterVariables.x);
      if (this.scatterVariables.xTemporal) {
        [d.x, d.px] = [numDate(d.x), numDate(d.px)]
      }
    }
    // set y and parent  values
    if (this.scatterVariables.y==="div") {
      d.y = getDivFromNode(d.n);
      d.py = getDivFromNode(stemParent(d.n));
    } else if (this.scatterVariables.y==="gt") {
      d.y = d.n.currentGt;
      d.py = stemParent(d.n).currentGt;
    } else if (this.scatterVariables.y==="displayOrder") {
      [d.y, d.py] = getDisplayOrderPair(d);
    } else if (yLookup) {
      d.y = yLookup[d.n.name];
      d.py = yLookup[stemParent(d.n).name];
    } else {
      d.y = getTraitFromNode(d.n, this.scatterVariables.y);
      d.py = getTraitFromNode(stemParent(d.n), this.scatterVariables.y);
      if (this.scatterVariables.yTemporal) {
        [d.y, d.py] = [numDate(d.y), numDate(d.py)]
      }
    }
  }

  if (this.vaccines) { /* overlay vaccine cross on tip */
    this.vaccines.forEach((d) => {
      d.xCross = d.x;
      d.yCross = d.y;
    });
  }

  if (this.scatterVariables.showRegression) {
    this.calculateRegression(); // sets this.regression
  }

};


/**
 * Utility function for the unrooted tree layout. See `unrootedLayout` for details.
 * Passes `tau` and `w` on the stack instead of mutating & `delete`ing properties on
 * every PhyloNode (which deoptimizes PhyloNode hidden classes into dictionary mode).
 */
const unrootedPlaceSubtree = (
  node: PhyloNode,
  tau: number,
  w: number,
  twoPiOverTotal: number,
  vaccineSet: Set<PhyloNode> | null,
): void => {
  const branchLength = node.depth - node.pDepth;
  const angle = tau + w * 0.5;
  const cosA = Math.cos(angle);
  const sinA = Math.sin(angle);
  node.x = node.px + branchLength * cosA;
  node.y = node.py + branchLength * sinA;
  if (vaccineSet && vaccineSet.has(node)) {
    const bL = node.crossDepth - node.depth;
    node.xCross = node.px + bL * cosA;
    node.yCross = node.py + bL * sinA;
  }
  let eta = tau; // eta is the cumulative angle for the wedges in the layout
  if (node.n.hasChildren) {
    const children = node.n.children;
    for (let i = 0; i < children.length; i++) {
      const ch = children[i].shell;
      const chW = twoPiOverTotal * leafWeight(ch.n);
      ch.px = node.x;
      ch.py = node.y;
      unrootedPlaceSubtree(ch, eta, chW, twoPiOverTotal, vaccineSet);
      eta += chW;
    }
  }
};


// TODO
// can't use the .child approach, must use parent stem function
// check internal nodes with 1 child don't increase .w

/**
 * calculates x,y coordinates for the unrooted layout. this is
 * done recursively via a the function unrootedPlaceSubtree
 */
export const unrootedLayout = function unrootedLayout(this: PhyloTreeType): void {
  /* the angle of a branch (i.e. the line leading to the node) is `tau + 0.5*w`
    `tau` stores the previous angle which has been used
    `w` is a measurement of the angle occupied by the clade defined by this node
    `eta` is a temporary variable of `tau` + the `w` of each child visited thus far
  Note 1: we don't consider this.nodes[0] as that's the (unrendered)
          root which holds the subtrees. We instead start by defining the values
          for each subtree's root, which will be used by the children of that root
  Note 2: Angles will start from `eta` as defined below, and then cover ~2*Pi radians
  */
  const totalLeafWeight = leafWeight(this.nodes[0].n);
  const twoPiOverTotal = (2.0 * Math.PI) / totalLeafWeight;
  let eta = 1.5 * Math.PI;
  const children = this.nodes[0].n.children; // <Node>
  const vaccineSet = this.vaccines ? new Set(this.vaccines) : null;
  const allNodes = this.nodes;
  for (let i = 0; i < allNodes.length; i++) {
    const d = allNodes[i];
    d.x = undefined;
    d.y = undefined;
    d.px = undefined;
    d.py = undefined;
  }
  const rootDepth = this.nodes[0].depth;
  for (let i = 0; i < children.length; i++) {
    const d = children[i].shell; // <PhyloNode>
    const w = twoPiOverTotal * leafWeight(d.n); // angle occupied by entire subtree
    if (w > 0) { // i.e. subtree has tips which should be drawn
      const distFromOrigin = d.depth - rootDepth;
      const halfAngle = eta + w * 0.5;
      d.px = distFromOrigin * Math.cos(halfAngle);
      d.py = distFromOrigin * Math.sin(halfAngle);
      unrootedPlaceSubtree(d, eta, w, twoPiOverTotal, vaccineSet);
      eta += w;
    }
  }
};

/**
 * calculates and assigns x,y coordinates for the radial layout.
 * in addition to x,y, this calculates the end-points of the radial
 * arcs and whether that arc is more than pi or not
 */
export const radialLayout = function radialLayout(this: PhyloTreeType): void {
  let maxDisplayOrder = 0;
  const allNodes = this.nodes;
  for (let i = 0; i < allNodes.length; i++) {
    const val = allNodes[i].displayOrder;
    if (val && val > maxDisplayOrder) maxDisplayOrder = val;
  }
  const offset = allNodes[0].depth;
  const angleScale = (2.0 * 0.95 * Math.PI) / maxDisplayOrder;
  for (let i = 0; i < allNodes.length; i++) {
    const d = allNodes[i];
    const angleCBar1 = angleScale * d.displayOrderRange[0];
    const angleCBar2 = angleScale * d.displayOrderRange[1];
    const angle = angleScale * d.displayOrder;
    const relDepth = d.depth - offset;
    const parentRatio = (d.pDepth - offset) / (relDepth + 1e-15);
    const y = relDepth * Math.cos(angle);
    const x = relDepth * Math.sin(angle);
    d.angle = angle;
    d.angleCBar1 = angleCBar1;
    d.angleCBar2 = angleCBar2;
    d.y = y;
    d.x = x;
    d.py = y * parentRatio;
    d.px = x * parentRatio;
    d.yCBarStart = relDepth * Math.cos(angleCBar1);
    d.xCBarStart = relDepth * Math.sin(angleCBar1);
    d.yCBarEnd = relDepth * Math.cos(angleCBar2);
    d.xCBarEnd = relDepth * Math.sin(angleCBar2);
    d.smallBigArc = Math.abs(angleCBar2 - angleCBar1) > Math.PI * 1.0;
  }
  if (this.vaccines) {
    this.vaccines.forEach((d) => {
      if (this.distance === "div") {
        d.xCross = d.x;
        d.yCross = d.y;
      } else {
        d.xCross = (d.crossDepth - offset) * Math.sin(d.angle);
        d.yCross = (d.crossDepth - offset) * Math.cos(d.angle);
      }
    });
  }
};

/**
 * set the property that is used as distance along branches
 * this is set to "depth" of each node. depth is later used to
 * calculate coordinates. Parent depth is assigned as well.
 * @sideEffect sets this.distance -> "div" or "num_date"
 */
export const setDistance = function setDistance(
  this: PhyloTreeType,
  distanceAttribute?: Distance,
): void {
  timerStart("setDistance");
  this.nodes.forEach((d) => {d.update = true;});
  if (distanceAttribute) {
    this.distance = distanceAttribute;
  }

  // todo - can the following loops be skipped for scatterplots?

  // assign node and parent depth from the precomputed distance-metric value, as well as
  // confidence intervals (only num_date has these; other measures use a [depth, depth] placeholder)
  this.nodes.forEach((d) => {
    d.depth = d.n[DISTANCE];
    d.pDepth = stemParent(d.n)[DISTANCE];
    d.conf = this.distance === "num_date" ?
      (getTraitFromNode(d.n, "num_date", {confidence: true}) || [d.depth, d.depth]) :
      [d.depth, d.depth];
  });

  if (this.vaccines) {
    this.vaccines.forEach((d) => {
      d.crossDepth = d.depth;
    });
  }

  timerEnd("setDistance");
};


/**
 * Initializes and sets the range of the scales (this.xScale, this.yScale)
 * which are used to map the x,y coordinates to the screen
 */
export const setScales = function setScales(this: PhyloTreeType): void {

  if (this.layout==="scatter" && !this.scatterVariables.xContinuous) {
    this.xScale = scalePoint().round(false).align(0.5).padding(0.5);
  } else {
    this.xScale = scaleLinear();
  }
  if (this.layout==="scatter" && !this.scatterVariables.yContinuous) {
    this.yScale = scalePoint().round(false).align(0.5).padding(0.5);
  } else {
    this.yScale = scaleLinear();
  }

  const width = parseInt(this.svg.attr("width"), 10);
  const height = parseInt(this.svg.attr("height"), 10);
  if (this.useWebGL && this.webglRenderer && width > 0 && height > 0) {
    this.webglRenderer.resize(width, height);
  }
  if (this.layout === "radial" || this.layout === "unrooted") {
    // Force Square: TODO, harmonize with the map to screen
    const xExtend = width - this.margins.left - this.margins.right;
    const yExtend = height - this.margins.bottom - this.margins.top;
    const minExtend = Math.min(xExtend, yExtend);
    const xSlack = xExtend - minExtend;
    const ySlack = yExtend - minExtend;
    this.xScale.range([0.5 * xSlack + this.margins.left, width - 0.5 * xSlack - this.margins.right]);
    this.yScale.range([0.5 * ySlack + this.margins.top, height - 0.5 * ySlack - this.margins.bottom]);

  } else {
    // for rectangular layout, allow flipping orientation of left/right and top/bottom
    if (this.params.orientation[0] > 0) {
      this.xScale.range([this.margins.left, width - this.margins.right]);
    } else {
      this.xScale.range([width - this.margins.right, this.margins.left]);
    }
    if (this.params.orientation[1] > 0) {
      this.yScale.range([this.margins.top, height - this.margins.bottom]);
    } else {
      this.yScale.range([height - this.margins.bottom, this.margins.top]);
    }
  }
};

/**
* this function sets the xScale, yScale domains and maps precalculated x,y
* coordinates to their places on the screen
*/
export const mapToScreen = function mapToScreen(this: PhyloTreeType): void {
  timerStart("mapToScreen");
  const allNodes = this.nodes;
  const inViewTerminalNodes: PhyloNode[] = [];
  for (let i = 0; i < allNodes.length; i++) {
    const d = allNodes[i];
    if (!d.n.hasChildren && d.inView) {
      inViewTerminalNodes.push(d);
    }
  }

  /* set up space (padding) for axes etc, as we don't want the branches & tips to occupy the entire SVG! */
  this.margins = {
    left: (this.layout==="scatter" || this.layout==="clock") ? 40 : 5, // space for y-axis label
    right: 5 + getTipLabelPadding(this.params, inViewTerminalNodes, this.callbacks.tipLabel),
    top: this.layout==="radial" ? 10 : 15, // avoid tips rendering behind legend
    bottom: 35 // space for x-axis labels
  };

  /* construct & set the range of the x & y scales */
  this.setScales();
  /* update the clip mask accordingly */
  this.setClipMask();

  /**
   * Select the nodes that we'll use to define the domain of the scales - essentially
   * select which nodes we want to use to define the viewport.
   */
  let nodesInDomain;
  const focusOn = this.focus==='selected' && (this.layout==='rect' || this.layout==='radial');
  const focusNodes = this.focusNodes; // these are calculated by redux thunks / reducers
  /**
   * "focus on selected" limits the axis domains to nodes Auspice will actually render
   * Note: nodes marked as `inView` may be off-screen in this mode
   */
  if (focusOn && focusNodes) {
    nodesInDomain = focusNodes.nodes.map((idx) => this.nodes[idx])
      .filter((d) => d.y !== undefined && d.x !== undefined);
  } else {
    /**
     * `inView` nodes are every node which descends from the inViewRootNode - so they include
     * nodes which are filtered out, e.g. because they're beyond the selected date range
     * This is the "normal" auspice viewport behaviour, or maybe the "old fashioned" behaviour...
     */
    nodesInDomain = this.nodes.filter((d) => d.inView && d.y!==undefined && d.x!==undefined);
  }
  
  if (this.layout === "scatter" && this.scatterVariables.showBranches === false) {
    nodesInDomain = nodesInDomain.filter((d) => !d.n.hasChildren);
  }

  /* Compute the domains to pass to the d3 scales for the x & y axes */
  let xDomain, yDomain, spanX, spanY;
  if (this.layout!=="scatter" || this.scatterVariables.xContinuous) {
    let [minX, maxX] = [1000000, -100000];
    nodesInDomain.forEach((d) => {
      if (d.x < minX) minX = d.x;
      if (d.x > maxX) maxX = d.x;
    });
    /* fixes state of 0 length domain */
    if (minX === maxX && !(this.params.showStreamTrees && nodesInDomain[0].n.streamName)) {
      minX -= 0.005;
      maxX += 0.005;
    }
    /* Don't allow tiny x-axis domains -- e.g. if zoomed into a polytomy where the
    divergence values are all tiny, then we don't want to display the tree topology */
    const minimumXAxisSpan = 1E-8;
    spanX = maxX-minX;
    if (spanX < minimumXAxisSpan) {
      maxX = minimumXAxisSpan - minX;
      spanX = minimumXAxisSpan;
    }
    /* In rectangular mode, if the tree has been zoomed, leave some room to display the (clade's) root branch */
    if (this.layout==="rect" && this.zoomNode.n.arrayIdx!==0) {
      minX -= (maxX-minX)/20; // 5%
    }
    xDomain = [minX, maxX];
  } else {
    const seenValues = new Set(nodesInDomain.map((d) => d.x));
    xDomain = this.scatterVariables.xDomain.filter((v) => seenValues.has(v));
    padCategoricalScales(xDomain, this.xScale);
  }

  if (this.layout!=="scatter" || this.scatterVariables.yContinuous) {
    let [minY, maxY] = [1000000, -100000];
    nodesInDomain.forEach((d) => {
      if (d.y < minY) minY = d.y;
      if (d.y > maxY) maxY = d.y;
    });
    /* slightly pad min and max y to account for small clades */
    if (inViewTerminalNodes.length < 30) {
      const delta = 0.05 * (maxY - minY);
      minY -= delta;
      maxY += delta;
    }
    spanY = maxY-minY;
    yDomain = [minY, maxY];
  } else {
    const seenValues = new Set(nodesInDomain.map((d) => d.y));
    yDomain = this.scatterVariables.yDomain.filter((v) => seenValues.has(v));
    padCategoricalScales(yDomain, this.yScale);
  }

  /* Radial / Unrooted layouts need to be square since branch lengths
  depend on this */
  if (this.layout === "radial" || this.layout === "unrooted") {
    const maxSpan = Math.max(spanY, spanX);
    const ySlack = (spanX>spanY) ? (spanX-spanY)*0.5 : 0.0;
    const xSlack = (spanX<spanY) ? (spanY-spanX)*0.5 : 0.0;
    xDomain = [xDomain[0]-xSlack, xDomain[0]+maxSpan-xSlack];
    yDomain = [yDomain[0]-ySlack, yDomain[0]+maxSpan-ySlack];
  }
  /* Clock & Scatter plots flip the yDomain */
  if (this.layout === "clock" || this.layout === "scatter") {
    yDomain.reverse();
  }

  /**
   * The above approach doesn't include nodes which are in streams and so
   * streams may currently be outside the x/y domains
   */
  if (this.params.showStreamTrees) {
    for (const stream of Object.values(this.streams)) {
      const node = this.nodes[stream.startNode];
      if (!node.inView) continue;

      const pivots = node.n.streamPivots;
      if (pivots.at(0) < xDomain[0]) xDomain[0] = pivots.at(0);
      if (pivots.at(-1) > xDomain[1]) xDomain[1] = pivots.at(-1);

      if (node.displayOrderRange[0] < yDomain[0]) yDomain[0] = node.displayOrderRange[0];
      if (node.displayOrderRange[1] > yDomain[1]) yDomain[1] = node.displayOrderRange[1];
    }
  }

  this.xScale.domain(xDomain);
  this.yScale.domain(yDomain);

  const xScale = this.xScale;
  const yScale = this.yScale;
  const xRange = xScale.range();
  const yRange = yScale.range();
  const hiddenYPosition = yRange[1] + 100;
  const hiddenXPosition = xRange[0] - 100;

  // Fast inline linear projection avoids ~400k d3-scale bimap closure invocations per mapToScreen()
  const xIsLinear = (this.layout !== "scatter" || this.scatterVariables.xContinuous) && xDomain[1] !== xDomain[0];
  const yIsLinear = (this.layout !== "scatter" || this.scatterVariables.yContinuous) && yDomain[1] !== yDomain[0];
  const xDom0 = xIsLinear ? xDomain[0] : 0;
  const xRange0 = xRange[0];
  const xK = xIsLinear ? (xRange[1] - xRange[0]) / (xDomain[1] - xDomain[0]) : 0;
  const yDom0 = yIsLinear ? yDomain[0] : 0;
  const yRange0 = yRange[0];
  const yK = yIsLinear ? (yRange[1] - yRange[0]) / (yDomain[1] - yDomain[0]) : 0;

  this._screenScale = {
    xIsLinear,
    yIsLinear,
    xDom0,
    xRange0,
    xK,
    yDom0,
    yRange0,
    yK,
    hiddenXPosition,
    hiddenYPosition,
  };

  // pass all x,y through scales and assign to xTip, xBase
  if (xIsLinear && yIsLinear) {
    for (let i = 0; i < allNodes.length; i++) {
      const d = allNodes[i];
      d.xTip = xRange0 + (d.x - xDom0) * xK;
      d.yTip = yRange0 + (d.y - yDom0) * yK;
      d.xBase = xRange0 + (d.px - xDom0) * xK;
      d.yBase = yRange0 + (d.py - yDom0) * yK;
    }
  } else {
    for (let i = 0; i < allNodes.length; i++) {
      const d = allNodes[i];
      d.xTip = xIsLinear ? (xRange0 + (d.x - xDom0) * xK) : xScale(d.x);
      d.yTip = yIsLinear ? (yRange0 + (d.y - yDom0) * yK) : yScale(d.y);
      d.xBase = xIsLinear ? (xRange0 + (d.px - xDom0) * xK) : xScale(d.px);
      d.yBase = yIsLinear ? (yRange0 + (d.py - yDom0) * yK) : yScale(d.py);
    }
  }
  // for scatterplots we do an additional iteration as some values may be missing
  // & we want to avoid rendering these
  if (this.layout==="scatter") {
    if (!this.scatterVariables.yContinuous) jitter("y", yScale, allNodes);
    if (!this.scatterVariables.xContinuous) jitter("x", xScale, allNodes);
    for (let i = 0; i < allNodes.length; i++) {
      const d = allNodes[i];
      if (isNaN(d.xTip)) d.xTip = hiddenXPosition;
      if (isNaN(d.yTip)) d.yTip = hiddenYPosition;
      if (isNaN(d.xBase)) d.xBase = hiddenXPosition;
      if (isNaN(d.yBase)) d.yBase = hiddenYPosition;
    }
  }
  if (this.vaccines) {
    this.vaccines.forEach((d) => {
      const n = 6; /* half the number of pixels that the cross will take up */
      const xTipCross = xScale(d.xCross); /* x position of the center of the cross */
      const yTipCross = yScale(d.yCross); /* x position of the center of the cross */
      d.vaccineCross = ` M ${xTipCross-n},${yTipCross-n} L ${xTipCross+n},${yTipCross+n} M ${xTipCross-n},${yTipCross+n} L ${xTipCross+n},${yTipCross-n}`;
    });
  }

  // assign the branches as path to each node for the different layouts
  // (skipped in WebGL2 mode, which reads numeric coordinates directly into typed arrays)
  if (!this.useWebGL) {
    if (this.layout==="unrooted") {
      for (let i = 0; i < allNodes.length; i++) {
        const d = allNodes[i];
        d.branch = [` M ${d.xBase},${d.yBase} L ${d.xTip},${d.yTip}`, ""];
      }
    } else if (this.layout==="clock" || this.layout==="scatter") {
      // if nodes are deliberately obscured (as traits may not be set for some nodes), we don't want to render branches joining that node
      if (this.scatterVariables.showBranches) {
        for (let i = 0; i < allNodes.length; i++) {
          const d = allNodes[i];
          d.branch = d.xBase===hiddenXPosition || d.xTip===hiddenXPosition || d.yBase===hiddenYPosition || d.yTip===hiddenYPosition ?
            ["", ""] :
            [` M ${d.xBase},${d.yBase} L ${d.xTip},${d.yTip}`, ""];
        }
      } else {
        for (let i = 0; i < allNodes.length; i++) {
          allNodes[i].branch = ["", ""];
        }
      }
    } else if (this.layout==="rect") {
      const computeConf = Boolean(this.params.confidence);
      for (let i = 0; i < allNodes.length; i++) {
        const d = allNodes[i];
        const stem_offset = 0.5*(stemParent(d.n).shell["stroke-width"] - d["stroke-width"]) || 0.0;
        // Note that a branch cannot be perfectly horizontal and also have a (linear) gradient applied to it
        // So we add a tiny amount of jitter (e.g 1/1000px) to the horizontal line (d.branch[0])
        // see https://stackoverflow.com/questions/13223636/svg-gradient-for-perfectly-horizontal-path
        const stemPath = ` M ${d.xBase - stem_offset},${d.yBase} L ${d.xTip},${d.yTip+0.01}`;
        let teePath = "";
        if (d.n.hasChildren) {
          const y0 = yIsLinear ? (yRange0 + (d.displayOrderRange[0] - yDom0) * yK) : yScale(d.displayOrderRange[0]);
          const y1 = yIsLinear ? (yRange0 + (d.displayOrderRange[1] - yDom0) * yK) : yScale(d.displayOrderRange[1]);
          teePath = ` M ${d.xTip},${y0} L ${d.xTip},${y1}`;
        }
        d.branch = [stemPath, teePath];
        if (computeConf) {
          const cx0 = xIsLinear ? (xRange0 + (d.conf[0] - xDom0) * xK) : xScale(d.conf[0]);
          const cx1 = xIsLinear ? (xRange0 + (d.conf[1] - xDom0) * xK) : xScale(d.conf[1]);
          d.confLine = ` M ${cx0},${d.yBase} L ${cx1},${d.yTip}`;
        }
      }
    } else if (this.layout==="radial") {
      const offset = allNodes[0].depth;
      const xOffset = xIsLinear ? (xRange0 + (offset - xDom0) * xK) : xScale(offset);
      const yOffset = yIsLinear ? (yRange0 + (offset - yDom0) * yK) : yScale(offset);
      for (let i = 0; i < allNodes.length; i++) {
        const d = allNodes[i];
        const stemOffset = 0.5*(stemParent(d.n).shell["stroke-width"] - d["stroke-width"]) || 0.0;
        const stemPath = ` M ${d.xBase - stemOffset * Math.sin(d.angle)} ${d.yBase - stemOffset * Math.cos(d.angle)} L ${d.xTip} ${d.yTip}`;
        let teePath = "";
        if (d.n.hasChildren) {
          const xStart = xIsLinear ? (xRange0 + (d.xCBarStart - xDom0) * xK) : xScale(d.xCBarStart);
          const yStart = yIsLinear ? (yRange0 + (d.yCBarStart - yDom0) * yK) : yScale(d.yCBarStart);
          const rx = (xIsLinear ? (xRange0 + (d.depth - xDom0) * xK) : xScale(d.depth)) - xOffset;
          const ry = (yIsLinear ? (yRange0 + (d.depth - yDom0) * yK) : yScale(d.depth)) - yOffset;
          const xEnd = xIsLinear ? (xRange0 + (d.xCBarEnd - xDom0) * xK) : xScale(d.xCBarEnd);
          const yEnd = yIsLinear ? (yRange0 + (d.yCBarEnd - yDom0) * yK) : yScale(d.yCBarEnd);
          teePath = ` M ${xStart} ${yStart} A ${rx} ${ry} 0 ${d.smallBigArc ? "1 " : "0 "} 1  ${xEnd},${yEnd}`;
        }
        d.branch = [stemPath, teePath];
      }
    }
  }
  /* map any streams to pixel space */
  if (this.params.showStreamTrees) {
    this.mapStreamsToScreen()
  }
  timerEnd("mapToScreen");
};

/**
 * Recompute only `d.branch[0]` (stem path) for nodes with `d.update === true`.
 * Used on pure visibility / branch-thickness changes (e.g. animation ticks, date/trait filters
 * when focus is off) where scales and node screen coordinates have not changed, so only the
 * stem_offset term in rect/radial layouts needs updating.
 */
export const updateBranchStemsForUpdated = function updateBranchStemsForUpdated(this: PhyloTreeType): void {
  if (this.useWebGL) return;
  const layout = this.layout;
  if (layout !== "rect" && layout !== "radial") return;
  const allNodes = this.nodes;
  if (layout === "rect") {
    for (let i = 0; i < allNodes.length; i++) {
      const d = allNodes[i];
      if (!d.update) continue;
      const stemOffset = 0.5 * (stemParent(d.n).shell["stroke-width"] - d["stroke-width"]) || 0.0;
      d.branch[0] = ` M ${d.xBase - stemOffset},${d.yBase} L ${d.xTip},${d.yTip + 0.01}`;
    }
  } else {
    for (let i = 0; i < allNodes.length; i++) {
      const d = allNodes[i];
      if (!d.update) continue;
      const stemOffset = 0.5 * (stemParent(d.n).shell["stroke-width"] - d["stroke-width"]) || 0.0;
      d.branch[0] = ` M ${d.xBase - stemOffset * Math.sin(d.angle)} ${d.yBase - stemOffset * Math.cos(d.angle)} L ${d.xTip} ${d.yTip}`;
    }
  }
};

/**
 * Maps the pivot space (x) and displayOrderSpace (y) into pixel space for each stream.
 * 
 * Creates `node.streamRipples` on the start node of each stream by transforming the node's `rippleDisplayOrders`
 * and `streamPivots` by the d3 scales.
 */
export function mapStreamsToScreen(this: PhyloTreeType): void {
  for (const stream of Object.values(this.streams)) {
    const node = this.nodes[stream.startNode];
    node.streamRipples = node.rippleDisplayOrders.map((displayOrderByPivot, categoryIdx) => {
      const datum: Ripple = Object.assign(
        [], 
        displayOrderByPivot.map(([min,max], pivotIdx) => {
          return {
            x: this.xScale(node.n.streamPivots[pivotIdx]),
            y0: this.yScale(min),
            y1: this.yScale(max),
          }
        }),
        /* we define a key for d3 to use which allows ribbons to morph as needed and be created/destroyed as needed */
        {key: node.n.streamCategories[categoryIdx].name+"_"+this.streams[colorBySymbol]}  // aka the name of the ripple
      );
      return datum;
    });
  }
}

const JITTER_MIN_STEP_SIZE = 50; // pixels

function padCategoricalScales(
  domain: string[],
  scale: ScalePoint<string>,
): ScalePoint<string> {
  if (scale.step() > JITTER_MIN_STEP_SIZE) return scale.padding(0.5); // balanced padding when we can jitter
  if (domain.length<=4) return scale.padding(0.4);
  if (domain.length<=6) return scale.padding(0.3);
  if (domain.length<=10) return scale.padding(0.2);
  return scale.padding(0.1);
}

/**
 * Add jitter to the already-computed node positions.
 */
function jitter(
  axis: "x" | "y",
  scale: ScalePoint<string>,
  nodes: PhyloNode[],
): void {
  const step = scale.step();
  if (scale.step() <= JITTER_MIN_STEP_SIZE) return;
  const rand: number[] = []; // pre-compute a small set of pseudo random numbers for speed
  for (let i=1e2; i--;) {
    rand.push((Math.random()-0.5)*step*0.5); // occupy 50%
  }
  const [base, tip, randLen] = [`${axis}Base`, `${axis}Tip`, rand.length];
  let j = 0;
  function recurse(phyloNode: PhyloNode): void {
    phyloNode[base] = stemParent(phyloNode.n).shell[tip];
    phyloNode[tip] += rand[j++];
    if (j>=randLen) j=0;
    if (!phyloNode.n.hasChildren) return;
    for (const child of phyloNode.n.children) recurse(child.shell);
  }
  recurse(nodes[0]);
}


export function getTipLabelPadding(
  params: Params,
  inViewTerminalNodes: PhyloNode[],

  /** produces the label text rendered for each tip (see `makeTipLabelFunc`), so
   * that the margin is sized from the labels actually on screen rather than the
   * strain names. Varies with `controls.tipLabelKey`. */
  tipLabel: TipLabelCallback,
): number {
  let padBy = 0;
  if (inViewTerminalNodes.length < params.tipLabelBreakL1) {

    let fontSize = params.tipLabelFontSizeL1;
    if (inViewTerminalNodes.length < params.tipLabelBreakL2) {
      fontSize = params.tipLabelFontSizeL2;
    }
    if (inViewTerminalNodes.length < params.tipLabelBreakL3) {
      fontSize = params.tipLabelFontSizeL3;
    }

    const longestLabel = Math.max(0, ...inViewTerminalNodes.map((d) => String(tipLabel(d) ?? "").length));
    padBy = 0.65 * longestLabel * fontSize;
  }
  return padBy;
}

function leafWeight(node: ReduxNode): number {
  return node.tipCount + 0.15*(node.fullTipCount-node.tipCount);
}
