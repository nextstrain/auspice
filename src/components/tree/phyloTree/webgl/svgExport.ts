import { NODE_VISIBLE } from "../../../../util/globals";
import { calcConfidenceWidth } from "../confidence";
import { getDomId, stemParent } from "../helpers";
import { getBranchVisibility } from "../renderers";
import { PhyloTreeType } from "../types";

function escapeAttr(val: string): string {
  return String(val).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}

/**
 * Generate full-vector SVG inner markup on demand for Download SVG when PhyloTree
 * is rendering via WebGL2. Combines the background SVG (temporal slice + grid),
 * vector branches/tips/confidence intervals, and foreground SVG overlays (axes,
 * labels, streams, vaccines, regression) in exact visual z-order.
 */
export function buildTreeVectorSvgInner(tree: PhyloTreeType): string {
  const serializer = new XMLSerializer();
  const out: string[] = [];

  // 1. Clip definitions + Background SVG children (temporalWindow, majorGrid, minorGrid)
  const fgNode = tree.svg ? tree.svg.node() : null;
  if (fgNode) {
    for (let i = 0; i < fgNode.childNodes.length; i++) {
      const child: any = fgNode.childNodes[i];
      if (child.id === "clipGroup") {
        out.push(serializer.serializeToString(child));
      }
    }
  }
  const bgNode = tree.bgSvg ? tree.bgSvg.node() : null;
  if (bgNode) {
    for (let i = 0; i < bgNode.childNodes.length; i++) {
      out.push(serializer.serializeToString(bgNode.childNodes[i]));
    }
  }

  const nodes = tree.nodes;
  const params = tree.params;
  const layout = tree.layout;
  const showStreams = params.showStreamTrees;
  const xScale = tree.xScale;
  const yScale = tree.yScale;
  const defaultBranchStroke = params.branchStroke;
  const defaultBranchSW = params.branchStrokeWidth;
  const defaultTipFill = params.tipFill;
  const defaultTipStroke = params.tipStroke;
  const sc = tree._screenScale;

  // 2. Branch tees (rect and radial layouts)
  if (layout === "rect" || layout === "radial") {
    out.push(`<g id="branchTee" clip-path="url(#treeClip)" style="pointer-events:auto;fill:none">`);
    const offset = nodes[0].depth;
    const xOffset = layout === "radial" ? xScale(offset) : 0;
    const yOffset = layout === "radial" ? yScale(offset) : 0;
    for (let i = 0; i < nodes.length; i++) {
      const d = nodes[i];
      if (!d.n.hasChildren || d.displayOrder === undefined || (showStreams && d.n.inStream)) continue;
      const vis = getBranchVisibility(d);
      if (vis !== "visible") continue;
      let pathD: string;
      if (layout === "rect") {
        const y0 = yScale(d.displayOrderRange[0]);
        const y1 = yScale(d.displayOrderRange[1]);
        pathD = ` M ${d.xTip},${y0} L ${d.xTip},${y1}`;
      } else {
        const xStart = xScale(d.xCBarStart);
        const yStart = yScale(d.yCBarStart);
        const rx = xScale(d.depth) - xOffset;
        const ry = yScale(d.depth) - yOffset;
        const xEnd = xScale(d.xCBarEnd);
        const yEnd = yScale(d.yCBarEnd);
        pathD = ` M ${xStart} ${yStart} A ${rx} ${ry} 0 ${d.smallBigArc ? "1 " : "0 "} 1  ${xEnd},${yEnd}`;
      }
      const stroke = escapeAttr(d.branchStroke || defaultBranchStroke);
      const sw = d["stroke-width"] || defaultBranchSW;
      out.push(`<path class="branch T" id="${getDomId("branchT", d.n.name)}" d="${pathD}" stroke="${stroke}" stroke-width="${sw}" visibility="visible"/>`);
    }
    out.push(`</g>`);
  }

  // 3. Branch stems
  out.push(`<g id="branchStem" clip-path="url(#treeClip)" style="pointer-events:auto;stroke-linecap:round">`);
  for (let i = 0; i < nodes.length; i++) {
    const d = nodes[i];
    if (d.displayOrder === undefined || (showStreams && d.n.inStream)) continue;
    if (getBranchVisibility(d) !== "visible") continue;
    let pathD = "";
    if (layout === "rect") {
      const stemOffset = 0.5 * (stemParent(d.n).shell["stroke-width"] - d["stroke-width"]) || 0.0;
      pathD = ` M ${d.xBase - stemOffset},${d.yBase} L ${d.xTip},${d.yTip + 0.01}`;
    } else if (layout === "radial") {
      const stemOffset = 0.5 * (stemParent(d.n).shell["stroke-width"] - d["stroke-width"]) || 0.0;
      pathD = ` M ${d.xBase - stemOffset * Math.sin(d.angle)} ${d.yBase - stemOffset * Math.cos(d.angle)} L ${d.xTip} ${d.yTip}`;
    } else if (layout === "unrooted") {
      pathD = ` M ${d.xBase},${d.yBase} L ${d.xTip},${d.yTip}`;
    } else if (tree.scatterVariables?.showBranches) {
      if (
        !sc ||
        (d.xBase !== sc.hiddenXPosition &&
          d.xTip !== sc.hiddenXPosition &&
          d.yBase !== sc.hiddenYPosition &&
          d.yTip !== sc.hiddenYPosition)
      ) {
        pathD = ` M ${d.xBase},${d.yBase} L ${d.xTip},${d.yTip}`;
      }
    }
    if (!pathD) continue;
    const stroke = escapeAttr(d.branchStroke || defaultBranchStroke);
    const sw = d["stroke-width"] || defaultBranchSW;
    out.push(`<path class="branch S" id="${getDomId("branchS", d.n.name)}" d="${pathD}" stroke="${stroke}" stroke-width="${sw}" visibility="visible"/>`);
  }
  out.push(`</g>`);

  // 4. Tips
  out.push(`<g id="tips" clip-path="url(#treeClip)" style="stroke-width:${params.tipStrokeWidth}">`);
  for (let i = 0; i < nodes.length; i++) {
    const d = nodes[i];
    if (d.n.hasChildren || d.visibility !== NODE_VISIBLE || (showStreams && d.n.inStream)) continue;
    const fill = escapeAttr(d.fill || defaultTipFill);
    const stroke = escapeAttr(d.tipStroke || defaultTipStroke);
    out.push(`<circle class="tip" id="${getDomId("tip", d.n.name)}" cx="${d.xTip}" cy="${d.yTip}" r="${d.r}" fill="${fill}" stroke="${stroke}" visibility="visible"/>`);
  }
  out.push(`</g>`);

  // 5. Confidence intervals (if enabled)
  if (tree.confidencesInSVG && layout === "rect" && tree.distance === "num_date") {
    out.push(`<g id="confidenceIntervals" style="fill:none;pointer-events:none">`);
    for (let i = 0; i < nodes.length; i++) {
      const d = nodes[i];
      const sw = calcConfidenceWidth(d);
      if (!d.conf || sw <= 0 || d.displayOrder === undefined) continue;
      const stroke = escapeAttr(d.branchStroke || "#888");
      out.push(`<path class="conf" id="${getDomId("conf", d.n.name)}" d=" M ${xScale(d.conf[0])},${d.yBase} L ${xScale(d.conf[1])},${d.yTip}" stroke="${stroke}" stroke-width="${sw}" opacity="0.5"/>`);
    }
    out.push(`</g>`);
  }

  // 6. Foreground SVG overlay children (gridText, axisText, tipLabels, streams, branchLabels, vaccines, regression)
  if (fgNode) {
    for (let i = 0; i < fgNode.childNodes.length; i++) {
      const child: any = fgNode.childNodes[i];
      if (child.id === "clipGroup" || child.id === "webglHover") continue;
      out.push(serializer.serializeToString(child));
    }
  }

  return out.join("");
}
