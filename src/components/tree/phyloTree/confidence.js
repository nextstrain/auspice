import { getDomId } from "./helpers";
import { clearGroupFast } from "./renderers";

const SVG_NS = "http://www.w3.org/2000/svg";

export const calcConfidenceWidth = (el) =>
  el["stroke-width"] === 1 ? 0 :
    el["stroke-width"] > 6 ? el["stroke-width"] + 6 :
      el["stroke-width"] * 2;

export const removeConfidence = function removeConfidence(dt) {
  const wasShowing = this.confidencesInSVG;
  this.confidencesInSVG = false;
  if (wasShowing && this.useWebGL && this.webglRenderer) {
    this.webglRenderer.rebuildConfidence(true);
  }
  if (!("confidenceIntervals" in this.groups)) return;

  if (dt) {
    this.groups.confidenceIntervals
      .selectAll("*")
      .transition().duration(dt)
        .style("opacity", 0)
        .remove();
  } else {
    this.groups.confidenceIntervals = clearGroupFast(this.groups.confidenceIntervals);
  }
};

export const drawConfidence = function drawConfidence(dt) {
  this.confidencesInSVG = true;
  if (this.useWebGL && this.webglRenderer) {
    this.webglRenderer.rebuildConfidence(true);
    return;
  }
  if (!("confidenceIntervals" in this.groups)) {
    this.groups.confidenceIntervals = this.svg.append("g")
      .attr("id", "confidenceIntervals")
      .style("fill", "none")
      .style("pointer-events", "none");
  }
  if (dt) {
    this.groups.confidenceIntervals
      .selectAll(".conf")
      .data(this.nodes)
      .enter()
      .call((sel) => this.drawSingleCI(sel, 0));
    this.groups.confidenceIntervals
      .transition().duration(dt)
        .style("opacity", 0.5);
  } else {
    this.groups.confidenceIntervals = clearGroupFast(this.groups.confidenceIntervals);
    const gNode = this.groups.confidenceIntervals.node();
    const tplConf = document.createElementNS(SVG_NS, "path");
    tplConf.setAttribute("class", "conf");
    tplConf.setAttribute("opacity", "0.5");
    const frag = document.createDocumentFragment();
    const allNodes = this.nodes;
    for (let i = 0; i < allNodes.length; i++) {
      const d = allNodes[i];
      const el = tplConf.cloneNode(false);
      el.__data__ = d;
      el.id = getDomId("conf", d.n.name);
      if (d.confLine) el.setAttribute("d", d.confLine);
      el.setAttribute("stroke", d.branchStroke || "#888");
      el.setAttribute("stroke-width", String(calcConfidenceWidth(d)));
      frag.appendChild(el);
    }
    gNode.appendChild(frag);
  }
};

export const drawSingleCI = function drawSingleCI(selection, opacity) {
  selection.append("path")
    .attr("class", "conf")
    .attr("id", (d) => getDomId("conf", d.n.name))
    .attr("d", (d) => d.confLine || (d.conf ? ` M ${d.that.xScale(d.conf[0])},${d.yBase} L ${d.that.xScale(d.conf[1])},${d.yTip}` : ""))
    .attr("stroke", (d) => d.branchStroke || "#888")
    .attr("opacity", opacity)
    .attr("fill", "none")
    .attr("stroke-width", calcConfidenceWidth)
    .style("pointer-events", "none"); // setting to "none" to prevent CIs from grabbing branch hovers
};
