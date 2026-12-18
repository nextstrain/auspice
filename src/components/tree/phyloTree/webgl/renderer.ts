import { NODE_VISIBLE } from "../../../../util/globals";
import { getEmphasizedColor } from "../../../../util/colorHelpers";
import { calcConfidenceWidth } from "../confidence";
import { stemParent } from "../helpers";
import { getBranchVisibility } from "../renderers";
import { PhyloNode, PhyloTreeType } from "../types";
import { parseCssColor } from "./colorParser";
import { ClipRect, HitResult, HitSegment, TreeHitIndex } from "./hitTest";
import {
  SEGMENT_FRAGMENT_SHADER,
  SEGMENT_VERTEX_SHADER,
  TIP_FRAGMENT_SHADER,
  TIP_VERTEX_SHADER,
  compileProgram,
} from "./shaders";

const UNIT_QUAD = new Float32Array([
  -1, -1,
   1, -1,
  -1,  1,
   1,  1,
]);

class SegmentLayer {
  public vao: WebGLVertexArrayObject;
  public geomVbo: WebGLBuffer;
  public colorVbo: WebGLBuffer;
  public geomData = new Float32Array(0);
  public colorData = new Uint8Array(0);
  public count = 0;
  public capacity = 0;

  constructor(gl: WebGL2RenderingContext, quadVbo: WebGLBuffer) {
    const vao = gl.createVertexArray();
    const geomVbo = gl.createBuffer();
    const colorVbo = gl.createBuffer();
    if (!vao || !geomVbo || !colorVbo) {
      throw new Error("Failed to create WebGL2 segment buffers");
    }
    this.vao = vao;
    this.geomVbo = geomVbo;
    this.colorVbo = colorVbo;

    gl.bindVertexArray(vao);

    // Location 0: static unit quad
    gl.bindBuffer(gl.ARRAY_BUFFER, quadVbo);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    // Locations 1, 2, 3: per-instance [x0, y0, x1, y1, width, cap]
    gl.bindBuffer(gl.ARRAY_BUFFER, geomVbo);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 24, 0);
    gl.vertexAttribDivisor(1, 1);

    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 2, gl.FLOAT, false, 24, 8);
    gl.vertexAttribDivisor(2, 1);

    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 2, gl.FLOAT, false, 24, 16);
    gl.vertexAttribDivisor(3, 1);

    // Location 4: per-instance [r, g, b, a] normalized bytes
    gl.bindBuffer(gl.ARRAY_BUFFER, colorVbo);
    gl.enableVertexAttribArray(4);
    gl.vertexAttribPointer(4, 4, gl.UNSIGNED_BYTE, true, 4, 0);
    gl.vertexAttribDivisor(4, 1);

    gl.bindVertexArray(null);
  }

  public ensureCapacity(gl: WebGL2RenderingContext, needed: number): void {
    if (needed <= this.capacity) return;
    const nextCap = Math.max(needed, Math.ceil(this.capacity * 1.25), 256);
    const nextGeom = new Float32Array(nextCap * 6);
    nextGeom.set(this.geomData);
    const nextColor = new Uint8Array(nextCap * 4);
    nextColor.set(this.colorData);
    this.geomData = nextGeom;
    this.colorData = nextColor;
    this.capacity = nextCap;

    gl.bindBuffer(gl.ARRAY_BUFFER, this.geomVbo);
    gl.bufferData(gl.ARRAY_BUFFER, nextCap * 24, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.colorVbo);
    gl.bufferData(gl.ARRAY_BUFFER, nextCap * 4, gl.DYNAMIC_DRAW);
  }

  public uploadGeom(gl: WebGL2RenderingContext, start = 0, count = this.count): void {
    if (count <= 0) return;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.geomVbo);
    gl.bufferSubData(
      gl.ARRAY_BUFFER,
      start * 24,
      this.geomData.subarray(start * 6, (start + count) * 6),
    );
  }

  public uploadColor(gl: WebGL2RenderingContext, start = 0, count = this.count): void {
    if (count <= 0) return;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.colorVbo);
    gl.bufferSubData(
      gl.ARRAY_BUFFER,
      start * 4,
      this.colorData.subarray(start * 4, (start + count) * 4),
    );
  }

  public draw(gl: WebGL2RenderingContext): void {
    if (this.count <= 0) return;
    gl.bindVertexArray(this.vao);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.count);
  }

  public destroy(gl: WebGL2RenderingContext): void {
    gl.deleteBuffer(this.geomVbo);
    gl.deleteBuffer(this.colorVbo);
    gl.deleteVertexArray(this.vao);
  }
}

class TipLayer {
  public vao: WebGLVertexArrayObject;
  public geomVbo: WebGLBuffer;
  public colorVbo: WebGLBuffer;
  public geomData = new Float32Array(0);
  public colorData = new Uint8Array(0);
  public count = 0;
  public capacity = 0;

  constructor(gl: WebGL2RenderingContext, quadVbo: WebGLBuffer) {
    const vao = gl.createVertexArray();
    const geomVbo = gl.createBuffer();
    const colorVbo = gl.createBuffer();
    if (!vao || !geomVbo || !colorVbo) {
      throw new Error("Failed to create WebGL2 tip buffers");
    }
    this.vao = vao;
    this.geomVbo = geomVbo;
    this.colorVbo = colorVbo;

    gl.bindVertexArray(vao);

    // Location 0: static unit quad
    gl.bindBuffer(gl.ARRAY_BUFFER, quadVbo);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    // Locations 1, 2: per-instance [cx, cy, r]
    gl.bindBuffer(gl.ARRAY_BUFFER, geomVbo);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 12, 0);
    gl.vertexAttribDivisor(1, 1);

    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 1, gl.FLOAT, false, 12, 8);
    gl.vertexAttribDivisor(2, 1);

    // Locations 3, 4: per-instance [fillRGBA, strokeRGBA]
    gl.bindBuffer(gl.ARRAY_BUFFER, colorVbo);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 4, gl.UNSIGNED_BYTE, true, 8, 0);
    gl.vertexAttribDivisor(3, 1);

    gl.enableVertexAttribArray(4);
    gl.vertexAttribPointer(4, 4, gl.UNSIGNED_BYTE, true, 8, 4);
    gl.vertexAttribDivisor(4, 1);

    gl.bindVertexArray(null);
  }

  public ensureCapacity(gl: WebGL2RenderingContext, needed: number): void {
    if (needed <= this.capacity) return;
    const nextCap = Math.max(needed, Math.ceil(this.capacity * 1.25), 256);
    const nextGeom = new Float32Array(nextCap * 3);
    nextGeom.set(this.geomData);
    const nextColor = new Uint8Array(nextCap * 8);
    nextColor.set(this.colorData);
    this.geomData = nextGeom;
    this.colorData = nextColor;
    this.capacity = nextCap;

    gl.bindBuffer(gl.ARRAY_BUFFER, this.geomVbo);
    gl.bufferData(gl.ARRAY_BUFFER, nextCap * 12, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.colorVbo);
    gl.bufferData(gl.ARRAY_BUFFER, nextCap * 8, gl.DYNAMIC_DRAW);
  }

  public uploadGeom(gl: WebGL2RenderingContext, start = 0, count = this.count): void {
    if (count <= 0) return;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.geomVbo);
    gl.bufferSubData(
      gl.ARRAY_BUFFER,
      start * 12,
      this.geomData.subarray(start * 3, (start + count) * 3),
    );
  }

  public uploadColor(gl: WebGL2RenderingContext, start = 0, count = this.count): void {
    if (count <= 0) return;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.colorVbo);
    gl.bufferSubData(
      gl.ARRAY_BUFFER,
      start * 8,
      this.colorData.subarray(start * 8, (start + count) * 8),
    );
  }

  public draw(gl: WebGL2RenderingContext): void {
    if (this.count <= 0) return;
    gl.bindVertexArray(this.vao);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.count);
  }

  public destroy(gl: WebGL2RenderingContext): void {
    gl.deleteBuffer(this.geomVbo);
    gl.deleteBuffer(this.colorVbo);
    gl.deleteVertexArray(this.vao);
  }
}

interface TeeCrossfade {
  oldGeom: Float32Array
  oldColor: Uint8Array
  oldCount: number
  newGeom: Float32Array
  newColor: Uint8Array
  newCount: number
  phase: "old" | "hidden" | "new"
}

interface LayoutSnapshot {
  stemGeom: Float32Array
  stemColor: Uint8Array
  stemCount: number
  tipGeom: Float32Array
  tipColor: Uint8Array
  tipCount: number
  teeGeom: Float32Array
  teeColor: Uint8Array
  teeCount: number
}

interface ActiveTransition {
  rafId: number
  startTime: number
  duration: number
  stemStartGeom: Float32Array | null
  stemTargetGeom: Float32Array | null
  stemStartColor: Uint8Array | null
  stemTargetColor: Uint8Array | null
  teeStartGeom: Float32Array | null
  teeTargetGeom: Float32Array | null
  teeStartColor: Uint8Array | null
  teeTargetColor: Uint8Array | null
  teeCrossfade: TeeCrossfade | null
  tipStartGeom: Float32Array | null
  tipTargetGeom: Float32Array | null
  tipStartColor: Uint8Array | null
  tipTargetColor: Uint8Array | null
  confStartGeom: Float32Array | null
  confTargetGeom: Float32Array | null
  confStartColor: Uint8Array | null
  confTargetColor: Uint8Array | null
}

function easeCubicInOut(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

function lerpFloat32(out: Float32Array, a: Float32Array, b: Float32Array, len: number, t: number): void {
  const inv = 1 - t;
  for (let i = 0; i < len; i++) {
    out[i] = a[i] * inv + b[i] * t;
  }
}

function lerpStems(
  out: Float32Array,
  start: Float32Array,
  target: Float32Array,
  startCol: Uint8Array | null,
  targetCol: Uint8Array | null,
  count: number,
  t: number,
): void {
  const inv = 1 - t;
  if (!startCol || !targetCol) {
    const len = count * 6;
    for (let i = 0; i < len; i++) {
      out[i] = start[i] * inv + target[i] * t;
    }
    return;
  }
  for (let i = 0; i < count; i++) {
    const b = i * 6;
    const sa = startCol[i * 4 + 3];
    const ta = targetCol[i * 4 + 3];
    if (sa === 0 && ta > 0) {
      // Fade in smoothly at target position instead of flying in from off-screen
      out[b] = target[b];
      out[b + 1] = target[b + 1];
      out[b + 2] = target[b + 2];
      out[b + 3] = target[b + 3];
      out[b + 4] = target[b + 4];
      out[b + 5] = target[b + 5];
    } else if (sa > 0 && ta === 0) {
      // Fade out smoothly in place instead of streaking off-screen
      out[b] = start[b];
      out[b + 1] = start[b + 1];
      out[b + 2] = start[b + 2];
      out[b + 3] = start[b + 3];
      out[b + 4] = start[b + 4];
      out[b + 5] = start[b + 5];
    } else {
      out[b] = start[b] * inv + target[b] * t;
      out[b + 1] = start[b + 1] * inv + target[b + 1] * t;
      out[b + 2] = start[b + 2] * inv + target[b + 2] * t;
      out[b + 3] = start[b + 3] * inv + target[b + 3] * t;
      out[b + 4] = start[b + 4] * inv + target[b + 4] * t;
      out[b + 5] = target[b + 5];
    }
  }
}

function lerpTips(
  out: Float32Array,
  start: Float32Array,
  target: Float32Array,
  count: number,
  t: number,
): void {
  const inv = 1 - t;
  for (let i = 0; i < count; i++) {
    const b = i * 3;
    const sr = start[b + 2];
    const tr = target[b + 2];
    if (sr === 0 && tr > 0) {
      // Grow smoothly in place at target position
      out[b] = target[b];
      out[b + 1] = target[b + 1];
      out[b + 2] = tr * t;
    } else if (sr > 0 && tr === 0) {
      // Shrink smoothly in place at start position
      out[b] = start[b];
      out[b + 1] = start[b + 1];
      out[b + 2] = sr * inv;
    } else {
      out[b] = start[b] * inv + target[b] * t;
      out[b + 1] = start[b + 1] * inv + target[b + 1] * t;
      out[b + 2] = sr * inv + tr * t;
    }
  }
}

function lerpUint8(out: Uint8Array, a: Uint8Array, b: Uint8Array, len: number, t: number): void {
  const inv = 1 - t;
  for (let i = 0; i < len; i++) {
    out[i] = (a[i] * inv + b[i] * t + 0.5) | 0;
  }
}

/**
 * Hardware-accelerated WebGL2 tree renderer for Auspice PhyloTree.
 * Renders branch tees (rect vertical bars and tessellated radial arcs),
 * branch stems, tip circles, confidence intervals, and interactive hover highlights.
 */
export class WebGLTreeRenderer {
  public canvas: HTMLCanvasElement;
  public readonly isSoftwareRenderer: boolean;
  private gl: WebGL2RenderingContext;
  private tree: PhyloTreeType;

  private quadVbo: WebGLBuffer;
  private segProg: WebGLProgram;
  private tipProg: WebGLProgram;
  private segResLoc: WebGLUniformLocation | null;
  private segDprLoc: WebGLUniformLocation | null;
  private segAlphaLoc: WebGLUniformLocation | null;
  private tipResLoc: WebGLUniformLocation | null;
  private tipDprLoc: WebGLUniformLocation | null;
  private tipSWLoc: WebGLUniformLocation | null;

  private teeLayer: SegmentLayer;
  private stemLayer: SegmentLayer;
  private confLayer: SegmentLayer;
  private tipLayer: TipLayer;
  private teeAlphaScale = 1.0;

  private hoverGroup: SVGGElement | null = null;
  private hoverTipEl: SVGCircleElement | null = null;
  private hoverStemEl: SVGPathElement | null = null;
  private hoverTeeEl: SVGPathElement | null = null;

  private cssWidth = 1;
  private cssHeight = 1;
  private dpr = 1;
  private clipRect: ClipRect = { x0: 0, y0: 0, width: 1, height: 1 };

  private tipNodes: PhyloNode[] = [];
  private teeNodes: PhyloNode[] = [];
  private teeStart = new Int32Array(0);
  private teeSegCount = new Int32Array(0);
  private lastTeeLayout = "";

  private hitIndex = new TreeHitIndex();
  private hoveredTarget: HitResult | null = null;
  private hoveredTipNode: PhyloNode | null = null;
  private hoveredBranchNode: PhyloNode | null = null;

  private boundSvgNode: SVGSVGElement | null = null;
  private onMouseMoveBound: (e: MouseEvent) => void;
  private onMouseLeaveBound: () => void;
  private onClickBound: (e: MouseEvent) => void;
  private onContextLostBound: (e: Event) => void;
  private onContextRestoredBound: () => void;

  private transition: ActiveTransition | null = null;
  private pendingLayoutSnapshot: LayoutSnapshot | null = null;
  private destroyed = false;

  public static isSupported(canvas: HTMLCanvasElement | null | undefined): boolean {
    if (!canvas || typeof WebGL2RenderingContext === "undefined") return false;
    try {
      const ctx = canvas.getContext("webgl2", {
        alpha: true,
        antialias: false,
        premultipliedAlpha: true,
        depth: false,
        stencil: false,
        preserveDrawingBuffer: false,
      });
      return ctx !== null;
    } catch (_e) {
      return false;
    }
  }

  constructor(canvas: HTMLCanvasElement, tree: PhyloTreeType) {
    this.canvas = canvas;
    this.tree = tree;

    const gl = canvas.getContext("webgl2", {
      alpha: true,
      antialias: false,
      premultipliedAlpha: true,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: false,
    });
    if (!gl) {
      throw new Error("WebGL2 context unavailable");
    }
    this.gl = gl;

    let software = false;
    try {
      const dbg = gl.getExtension("WEBGL_debug_renderer_info");
      if (dbg) {
        const rendererStr = String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || "");
        if (/swiftshader|llvmpipe|softpipe|software|microsoft basic render/i.test(rendererStr)) {
          software = true;
        }
      }
    } catch (_e) {
      // ignore
    }
    this.isSoftwareRenderer = software;

    const quadVbo = gl.createBuffer();
    if (!quadVbo) throw new Error("Failed to allocate unit quad VBO");
    this.quadVbo = quadVbo;
    gl.bindBuffer(gl.ARRAY_BUFFER, quadVbo);
    gl.bufferData(gl.ARRAY_BUFFER, UNIT_QUAD, gl.STATIC_DRAW);

    this.segProg = compileProgram(gl, SEGMENT_VERTEX_SHADER, SEGMENT_FRAGMENT_SHADER);
    this.tipProg = compileProgram(gl, TIP_VERTEX_SHADER, TIP_FRAGMENT_SHADER);

    this.segResLoc = gl.getUniformLocation(this.segProg, "u_resolution");
    this.segDprLoc = gl.getUniformLocation(this.segProg, "u_dpr");
    this.segAlphaLoc = gl.getUniformLocation(this.segProg, "u_alphaScale");
    this.tipResLoc = gl.getUniformLocation(this.tipProg, "u_resolution");
    this.tipDprLoc = gl.getUniformLocation(this.tipProg, "u_dpr");
    this.tipSWLoc = gl.getUniformLocation(this.tipProg, "u_strokeWidth");

    this.teeLayer = new SegmentLayer(gl, quadVbo);
    this.stemLayer = new SegmentLayer(gl, quadVbo);
    this.confLayer = new SegmentLayer(gl, quadVbo);
    this.tipLayer = new TipLayer(gl, quadVbo);

    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    this.onMouseMoveBound = this.handleMouseMove.bind(this);
    this.onMouseLeaveBound = this.handleMouseLeave.bind(this);
    this.onClickBound = this.handleClick.bind(this);
    this.onContextLostBound = (e: Event): void => {
      e.preventDefault();
      this.cancelTransition(false);
    };
    this.onContextRestoredBound = (): void => {
      this.rebuildAll(true);
    };

    canvas.addEventListener("webglcontextlost", this.onContextLostBound, false);
    canvas.addEventListener("webglcontextrestored", this.onContextRestoredBound, false);
  }

  public attachInteractionTarget(svgNode: SVGSVGElement | null): void {
    if (this.boundSvgNode === svgNode) return;
    if (this.boundSvgNode) {
      this.boundSvgNode.removeEventListener("mousemove", this.onMouseMoveBound);
      this.boundSvgNode.removeEventListener("mouseleave", this.onMouseLeaveBound);
      this.boundSvgNode.removeEventListener("click", this.onClickBound);
    }
    if (this.hoverGroup && this.hoverGroup.parentNode) {
      this.hoverGroup.parentNode.removeChild(this.hoverGroup);
    }
    this.hoverGroup = null;
    this.hoverTipEl = null;
    this.hoverStemEl = null;
    this.hoverTeeEl = null;
    this.boundSvgNode = svgNode;
    if (svgNode) {
      svgNode.addEventListener("mousemove", this.onMouseMoveBound);
      svgNode.addEventListener("mouseleave", this.onMouseLeaveBound);
      svgNode.addEventListener("click", this.onClickBound);
    }
  }

  public resize(cssWidth: number, cssHeight: number): void {
    const w = Math.max(1, Math.round(cssWidth));
    const h = Math.max(1, Math.round(cssHeight));
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const fbW = Math.max(1, Math.round(w * dpr));
    const fbH = Math.max(1, Math.round(h * dpr));

    if (
      this.cssWidth !== w ||
      this.cssHeight !== h ||
      this.dpr !== dpr ||
      this.canvas.width !== fbW ||
      this.canvas.height !== fbH
    ) {
      this.cssWidth = w;
      this.cssHeight = h;
      this.dpr = dpr;
      this.canvas.width = fbW;
      this.canvas.height = fbH;
      this.canvas.style.width = `${w}px`;
      this.canvas.style.height = `${h}px`;
      this.gl.viewport(0, 0, fbW, fbH);
    }
  }

  public setClipRect(x0: number, y0: number, width: number, height: number): void {
    this.clipRect = { x0, y0, width, height };
    this.hitIndex.setClip(this.clipRect);
  }

  public cancelTransition(snapToTarget = true): void {
    const tr = this.transition;
    if (!tr) return;
    window.cancelAnimationFrame(tr.rafId);
    this.transition = null;
    this.teeAlphaScale = 1.0;
    if (!snapToTarget || this.destroyed) return;
    const gl = this.gl;
    if (tr.stemTargetGeom) {
      this.stemLayer.geomData.set(tr.stemTargetGeom);
      this.stemLayer.uploadGeom(gl, 0, this.stemLayer.count);
    }
    if (tr.stemTargetColor) {
      this.stemLayer.colorData.set(tr.stemTargetColor);
      this.stemLayer.uploadColor(gl, 0, this.stemLayer.count);
    }
    if (tr.teeCrossfade) {
      const cf = tr.teeCrossfade;
      this.teeLayer.ensureCapacity(gl, cf.newCount);
      this.teeLayer.count = cf.newCount;
      if (cf.newCount > 0) {
        this.teeLayer.geomData.set(cf.newGeom);
        this.teeLayer.colorData.set(cf.newColor);
        this.teeLayer.uploadGeom(gl, 0, cf.newCount);
        this.teeLayer.uploadColor(gl, 0, cf.newCount);
      }
    } else {
      if (tr.teeTargetGeom) {
        this.teeLayer.geomData.set(tr.teeTargetGeom);
        this.teeLayer.uploadGeom(gl, 0, this.teeLayer.count);
      }
      if (tr.teeTargetColor) {
        this.teeLayer.colorData.set(tr.teeTargetColor);
        this.teeLayer.uploadColor(gl, 0, this.teeLayer.count);
      }
    }
    if (tr.tipTargetGeom) {
      this.tipLayer.geomData.set(tr.tipTargetGeom);
      this.tipLayer.uploadGeom(gl, 0, this.tipLayer.count);
    }
    if (tr.tipTargetColor) {
      this.tipLayer.colorData.set(tr.tipTargetColor);
      this.tipLayer.uploadColor(gl, 0, this.tipLayer.count);
    }
    if (tr.confTargetGeom) {
      this.confLayer.geomData.set(tr.confTargetGeom);
      this.confLayer.uploadGeom(gl, 0, this.confLayer.count);
    }
    if (tr.confTargetColor) {
      this.confLayer.colorData.set(tr.confTargetColor);
      this.confLayer.uploadColor(gl, 0, this.confLayer.count);
    }
  }

  /**
   * Snapshot the current WebGL2 buffers before `drawBranches()` / `drawTips()`
   * rebuild them for a new layout, so `commitLayoutTransition()` can smoothly
   * morph stems and tips while crossfading tees.
   */
  public beginLayoutTransition(): void {
    this.cancelTransition(true);
    this.clearActiveHover();
    if (this.stemLayer.count === 0 && this.tipLayer.count === 0) {
      this.pendingLayoutSnapshot = null;
      return;
    }
    this.pendingLayoutSnapshot = {
      stemGeom: this.stemLayer.geomData.slice(0, this.stemLayer.count * 6),
      stemColor: this.stemLayer.colorData.slice(0, this.stemLayer.count * 4),
      stemCount: this.stemLayer.count,
      tipGeom: this.tipLayer.geomData.slice(0, this.tipLayer.count * 3),
      tipColor: this.tipLayer.colorData.slice(0, this.tipLayer.count * 8),
      tipCount: this.tipLayer.count,
      teeGeom: this.teeLayer.geomData.slice(0, this.teeLayer.count * 6),
      teeColor: this.teeLayer.colorData.slice(0, this.teeLayer.count * 4),
      teeCount: this.teeLayer.count,
    };
  }

  /**
   * Animate from the snapshot captured in `beginLayoutTransition()` to the
   * newly built target layout buffers over `durationMs`.
   */
  public commitLayoutTransition(durationMs: number): void {
    const snap = this.pendingLayoutSnapshot;
    this.pendingLayoutSnapshot = null;
    if (
      !snap ||
      durationMs <= 0 ||
      snap.stemCount !== this.stemLayer.count ||
      snap.tipCount !== this.tipLayer.count
    ) {
      this.render();
      return;
    }

    const teeCrossfade: TeeCrossfade | null =
      snap.teeCount > 0 || this.teeLayer.count > 0
        ? {
            oldGeom: snap.teeGeom,
            oldColor: snap.teeColor,
            oldCount: snap.teeCount,
            newGeom: this.teeLayer.geomData.slice(0, this.teeLayer.count * 6),
            newColor: this.teeLayer.colorData.slice(0, this.teeLayer.count * 4),
            newCount: this.teeLayer.count,
            phase: snap.teeCount > 0 ? "old" : "hidden",
          }
        : null;

    const tr: ActiveTransition = {
      rafId: 0,
      startTime: performance.now(),
      duration: durationMs,
      stemStartGeom: snap.stemGeom,
      stemTargetGeom: this.stemLayer.geomData.slice(0, this.stemLayer.count * 6),
      stemStartColor: snap.stemColor,
      stemTargetColor: this.stemLayer.colorData.slice(0, this.stemLayer.count * 4),
      teeStartGeom: null,
      teeTargetGeom: null,
      teeStartColor: null,
      teeTargetColor: null,
      teeCrossfade,
      tipStartGeom: snap.tipGeom,
      tipTargetGeom: this.tipLayer.geomData.slice(0, this.tipLayer.count * 3),
      tipStartColor: snap.tipColor,
      tipTargetColor: this.tipLayer.colorData.slice(0, this.tipLayer.count * 8),
      confStartGeom: null,
      confTargetGeom: null,
      confStartColor: null,
      confTargetColor: null,
    };
    this.startTransition(tr);
  }

  private startTransition(tr: ActiveTransition): void {
    const gl = this.gl;
    if (tr.teeCrossfade) {
      const cf = tr.teeCrossfade;
      if (cf.oldCount > 0) {
        this.teeLayer.ensureCapacity(gl, cf.oldCount);
        this.teeLayer.count = cf.oldCount;
        this.teeLayer.geomData.set(cf.oldGeom);
        this.teeLayer.colorData.set(cf.oldColor);
        this.teeLayer.uploadGeom(gl, 0, cf.oldCount);
        this.teeLayer.uploadColor(gl, 0, cf.oldCount);
        this.teeAlphaScale = 1.0;
        cf.phase = "old";
      } else {
        this.teeAlphaScale = 0.0;
        cf.phase = "hidden";
      }
    }

    this.transition = tr;
    const step = (now: number): void => {
      if (this.destroyed || this.transition !== tr) return;
      const rawT = Math.max(0, Math.min(1, (now - tr.startTime) / tr.duration));
      if (rawT >= 1) {
        this.cancelTransition(true);
        this.render();
        return;
      }

      const t = easeCubicInOut(rawT);
      if (tr.stemStartGeom && tr.stemTargetGeom) {
        lerpStems(
          this.stemLayer.geomData,
          tr.stemStartGeom,
          tr.stemTargetGeom,
          tr.stemStartColor,
          tr.stemTargetColor,
          this.stemLayer.count,
          t,
        );
        this.stemLayer.uploadGeom(gl, 0, this.stemLayer.count);
      }
      if (tr.stemStartColor && tr.stemTargetColor) {
        lerpUint8(this.stemLayer.colorData, tr.stemStartColor, tr.stemTargetColor, tr.stemTargetColor.length, t);
        this.stemLayer.uploadColor(gl, 0, this.stemLayer.count);
      }
      if (tr.teeCrossfade) {
        const cf = tr.teeCrossfade;
        if (t < 0.25) {
          this.teeAlphaScale = cf.oldCount > 0 ? 1 - t / 0.25 : 0;
        } else if (t < 0.75) {
          this.teeAlphaScale = 0;
          cf.phase = "hidden";
        } else {
          if (cf.phase !== "new") {
            this.teeLayer.ensureCapacity(gl, cf.newCount);
            this.teeLayer.count = cf.newCount;
            if (cf.newCount > 0) {
              this.teeLayer.geomData.set(cf.newGeom);
              this.teeLayer.colorData.set(cf.newColor);
              this.teeLayer.uploadGeom(gl, 0, cf.newCount);
              this.teeLayer.uploadColor(gl, 0, cf.newCount);
            }
            cf.phase = "new";
          }
          this.teeAlphaScale = cf.newCount > 0 ? (t - 0.75) / 0.25 : 0;
        }
      } else {
        if (tr.teeStartGeom && tr.teeTargetGeom) {
          lerpFloat32(this.teeLayer.geomData, tr.teeStartGeom, tr.teeTargetGeom, tr.teeTargetGeom.length, t);
          this.teeLayer.uploadGeom(gl, 0, this.teeLayer.count);
        }
        if (tr.teeStartColor && tr.teeTargetColor) {
          lerpUint8(this.teeLayer.colorData, tr.teeStartColor, tr.teeTargetColor, tr.teeTargetColor.length, t);
          this.teeLayer.uploadColor(gl, 0, this.teeLayer.count);
        }
      }
      if (tr.tipStartGeom && tr.tipTargetGeom) {
        lerpTips(this.tipLayer.geomData, tr.tipStartGeom, tr.tipTargetGeom, this.tipLayer.count, t);
        this.tipLayer.uploadGeom(gl, 0, this.tipLayer.count);
      }
      if (tr.tipStartColor && tr.tipTargetColor) {
        lerpUint8(this.tipLayer.colorData, tr.tipStartColor, tr.tipTargetColor, tr.tipTargetColor.length, t);
        this.tipLayer.uploadColor(gl, 0, this.tipLayer.count);
      }
      if (tr.confStartGeom && tr.confTargetGeom) {
        lerpFloat32(this.confLayer.geomData, tr.confStartGeom, tr.confTargetGeom, tr.confTargetGeom.length, t);
        this.confLayer.uploadGeom(gl, 0, this.confLayer.count);
      }
      if (tr.confStartColor && tr.confTargetColor) {
        lerpUint8(this.confLayer.colorData, tr.confStartColor, tr.confTargetColor, tr.confTargetColor.length, t);
        this.confLayer.uploadColor(gl, 0, this.confLayer.count);
      }
      this.render();
      tr.rafId = window.requestAnimationFrame(step);
    };
    tr.rafId = window.requestAnimationFrame(step);
  }

  private scaleX(v: number): number {
    const sc = this.tree._screenScale;
    if (sc && sc.xIsLinear) return sc.xRange0 + (v - sc.xDom0) * sc.xK;
    return this.tree.xScale(v);
  }

  private scaleY(v: number): number {
    const sc = this.tree._screenScale;
    if (sc && sc.yIsLinear) return sc.yRange0 + (v - sc.yDom0) * sc.yK;
    return this.tree.yScale(v);
  }

  private writeStemGeometry(slot: number, d: PhyloNode): void {
    const geom = this.stemLayer.geomData;
    const base = slot * 6;
    const layout = this.tree.layout;
    const sw = d["stroke-width"] || this.tree.params.branchStrokeWidth;
    if (layout === "rect") {
      const stemOffset = 0.5 * (stemParent(d.n).shell["stroke-width"] - d["stroke-width"]) || 0.0;
      geom[base] = d.xBase - stemOffset;
      geom[base + 1] = d.yBase;
      geom[base + 2] = d.xTip;
      geom[base + 3] = d.yTip;
    } else if (layout === "radial") {
      const stemOffset = 0.5 * (stemParent(d.n).shell["stroke-width"] - d["stroke-width"]) || 0.0;
      geom[base] = d.xBase - stemOffset * Math.sin(d.angle);
      geom[base + 1] = d.yBase - stemOffset * Math.cos(d.angle);
      geom[base + 2] = d.xTip;
      geom[base + 3] = d.yTip;
    } else {
      geom[base] = d.xBase;
      geom[base + 1] = d.yBase;
      geom[base + 2] = d.xTip;
      geom[base + 3] = d.yTip;
    }
    geom[base + 4] = sw;
    geom[base + 5] = 1.0; // round cap
  }

  private isStemVisible(d: PhyloNode): boolean {
    if (d.displayOrder === undefined) return false;
    if (this.tree.params.showStreamTrees && d.n.inStream) return false;
    if (getBranchVisibility(d) !== "visible") return false;
    const layout = this.tree.layout;
    if (layout === "clock" || layout === "scatter") {
      if (!this.tree.scatterVariables?.showBranches) return false;
      const sc = this.tree._screenScale;
      if (sc) {
        if (
          d.xBase === sc.hiddenXPosition ||
          d.xTip === sc.hiddenXPosition ||
          d.yBase === sc.hiddenYPosition ||
          d.yTip === sc.hiddenYPosition
        ) {
          return false;
        }
      }
    }
    return true;
  }

  private writeStemColor(slot: number, d: PhyloNode, defaultStroke: string): void {
    const col = this.stemLayer.colorData;
    const base = slot * 4;
    if (!this.isStemVisible(d)) {
      col[base + 3] = 0;
      return;
    }
    const rgba = parseCssColor(d.branchStroke || defaultStroke);
    col[base] = rgba[0];
    col[base + 1] = rgba[1];
    col[base + 2] = rgba[2];
    col[base + 3] = rgba[3];
  }

  /**
   * Rebuild all branch buffers (both tees and stems) from `this.tree.nodes`.
   */
  public rebuildBranches(renderNow = false): void {
    this.cancelTransition();
    const gl = this.gl;
    const nodes = this.tree.nodes;
    const n = nodes.length;
    const layout = this.tree.layout;
    const showStreams = this.tree.params.showStreamTrees;
    const defaultStroke = this.tree.params.branchStroke;
    const defaultSW = this.tree.params.branchStrokeWidth;

    // 1. Stems: fixed 1:1 slot per node in this.tree.nodes
    this.stemLayer.ensureCapacity(gl, n);
    this.stemLayer.count = n;
    for (let i = 0; i < n; i++) {
      const d = nodes[i];
      this.writeStemGeometry(i, d);
      this.writeStemColor(i, d, defaultStroke);
    }
    this.stemLayer.uploadGeom(gl, 0, n);
    this.stemLayer.uploadColor(gl, 0, n);

    // 2. Tees: rect vertical lines or radial tessellated circular arcs
    this.lastTeeLayout = layout;
    if (layout === "clock" || layout === "scatter" || layout === "unrooted") {
      this.teeLayer.count = 0;
      this.teeNodes = [];
    } else if (layout === "rect") {
      const teeNodes: PhyloNode[] = [];
      for (let i = 0; i < n; i++) {
        const d = nodes[i];
        if (d.n.hasChildren) {
          teeNodes.push(d);
        }
      }
      this.teeNodes = teeNodes;
      const tn = teeNodes.length;
      if (this.teeStart.length < n) {
        this.teeStart = new Int32Array(n);
        this.teeSegCount = new Int32Array(n);
      }
      this.teeStart.fill(-1);
      this.teeLayer.ensureCapacity(gl, tn);
      this.teeLayer.count = tn;
      const geom = this.teeLayer.geomData;
      const col = this.teeLayer.colorData;

      for (let i = 0; i < tn; i++) {
        const d = teeNodes[i];
        const nodeIdx = d.n.arrayIdx;
        this.teeStart[nodeIdx] = i;
        this.teeSegCount[nodeIdx] = 1;
        const gBase = i * 6;
        const cBase = i * 4;
        const inView =
          d.displayOrder !== undefined &&
          d.displayOrderRange !== undefined &&
          !(showStreams && d.n.inStream);
        if (!inView) {
          geom[gBase] = 0;
          geom[gBase + 1] = 0;
          geom[gBase + 2] = 0;
          geom[gBase + 3] = 0;
          geom[gBase + 4] = 0;
          geom[gBase + 5] = 0.0;
          col[cBase + 3] = 0;
          continue;
        }
        const y0 = this.scaleY(d.displayOrderRange[0]);
        const y1 = this.scaleY(d.displayOrderRange[1]);
        geom[gBase] = d.xTip;
        geom[gBase + 1] = y0;
        geom[gBase + 2] = d.xTip;
        geom[gBase + 3] = y1;
        geom[gBase + 4] = d["stroke-width"] || defaultSW;
        geom[gBase + 5] = 0.0; // butt cap (exact SVG match for vertical tee)

        if (getBranchVisibility(d) !== "visible") {
          col[cBase + 3] = 0;
        } else {
          const rgba = parseCssColor(d.branchStroke || defaultStroke);
          col[cBase] = rgba[0];
          col[cBase + 1] = rgba[1];
          col[cBase + 2] = rgba[2];
          col[cBase + 3] = rgba[3];
        }
      }
      this.teeLayer.uploadGeom(gl, 0, tn);
      this.teeLayer.uploadColor(gl, 0, tn);
    } else if (layout === "radial") {
      const teeNodes: PhyloNode[] = [];
      for (let i = 0; i < n; i++) {
        const d = nodes[i];
        if (
          d.n.hasChildren &&
          d.displayOrder !== undefined &&
          d.angleCBar1 !== undefined &&
          d.angleCBar2 !== undefined &&
          !(showStreams && d.n.inStream)
        ) {
          teeNodes.push(d);
        }
      }
      this.teeNodes = teeNodes;
      if (this.teeStart.length < n) {
        this.teeStart = new Int32Array(n);
        this.teeSegCount = new Int32Array(n);
      }
      this.teeStart.fill(-1);

      const offset = nodes[0].depth;
      const cx = this.scaleX(0);
      const cy = this.scaleY(0);
      const xK = this.scaleX(1) - cx;
      const yK = this.scaleY(1) - cy;
      const rScale = Math.max(Math.abs(xK), Math.abs(yK));

      // First pass: count tessellated segments
      let totalSegs = 0;
      for (let i = 0; i < teeNodes.length; i++) {
        const d = teeNodes[i];
        const a1 = d.angleCBar1;
        const a2 = d.angleCBar2;
        const relDepth = d.depth - offset;
        const arcPx = Math.abs(a2 - a1) * Math.abs(relDepth) * rScale;
        const steps = Math.max(1, Math.min(96, Math.ceil(arcPx / 3.5)));
        const nodeIdx = d.n.arrayIdx;
        this.teeStart[nodeIdx] = totalSegs;
        this.teeSegCount[nodeIdx] = steps;
        totalSegs += steps;
      }

      this.teeLayer.ensureCapacity(gl, totalSegs);
      this.teeLayer.count = totalSegs;
      const geom = this.teeLayer.geomData;
      const col = this.teeLayer.colorData;

      for (let i = 0; i < teeNodes.length; i++) {
        const d = teeNodes[i];
        const nodeIdx = d.n.arrayIdx;
        const start = this.teeStart[nodeIdx];
        const steps = this.teeSegCount[nodeIdx];
        const a1 = d.angleCBar1;
        const a2 = d.angleCBar2;
        const da = (a2 - a1) / steps;
        const relDepth = d.depth - offset;
        const rx = relDepth * xK;
        const ry = relDepth * yK;
        const sw = d["stroke-width"] || defaultSW;
        const visible = getBranchVisibility(d) === "visible";
        const rgba = visible ? parseCssColor(d.branchStroke || defaultStroke) : [0, 0, 0, 0];

        let prevX = cx + rx * Math.sin(a1);
        let prevY = cy + ry * Math.cos(a1);
        for (let s = 0; s < steps; s++) {
          const a = s === steps - 1 ? a2 : a1 + da * (s + 1);
          const nextX = cx + rx * Math.sin(a);
          const nextY = cy + ry * Math.cos(a);
          const segIdx = start + s;
          const gBase = segIdx * 6;
          geom[gBase] = prevX;
          geom[gBase + 1] = prevY;
          geom[gBase + 2] = nextX;
          geom[gBase + 3] = nextY;
          geom[gBase + 4] = sw;
          geom[gBase + 5] = 1.0; // round cap for seamless arc joins

          const cBase = segIdx * 4;
          col[cBase] = rgba[0];
          col[cBase + 1] = rgba[1];
          col[cBase + 2] = rgba[2];
          col[cBase + 3] = rgba[3];

          prevX = nextX;
          prevY = nextY;
        }
      }
      this.teeLayer.uploadGeom(gl, 0, totalSegs);
      this.teeLayer.uploadColor(gl, 0, totalSegs);
    }

    this.hitIndex.markDirty();
    if (renderNow) this.render();
  }

  /**
   * Rebuild tip circles buffer from `this.tree.nodes`.
   */
  public rebuildTips(renderNow = false): void {
    this.cancelTransition();
    const gl = this.gl;
    const nodes = this.tree.nodes;
    const showStreams = this.tree.params.showStreamTrees;
    const defaultFill = this.tree.params.tipFill;
    const defaultStroke = this.tree.params.tipStroke;

    const tipNodes: PhyloNode[] = [];
    for (let i = 0; i < nodes.length; i++) {
      const d = nodes[i];
      if (!d.n.hasChildren && !(showStreams && d.n.inStream)) {
        tipNodes.push(d);
      }
    }
    this.tipNodes = tipNodes;
    const m = tipNodes.length;
    this.tipLayer.ensureCapacity(gl, m);
    this.tipLayer.count = m;
    const geom = this.tipLayer.geomData;
    const col = this.tipLayer.colorData;

    for (let i = 0; i < m; i++) {
      const d = tipNodes[i];
      const gBase = i * 3;
      geom[gBase] = d.xTip;
      geom[gBase + 1] = d.yTip;
      geom[gBase + 2] = d.visibility === NODE_VISIBLE ? (d.r || 0) : 0;

      const cBase = i * 8;
      const f = parseCssColor(d.fill || defaultFill);
      const s = parseCssColor(d.tipStroke || defaultStroke);
      col[cBase] = f[0];
      col[cBase + 1] = f[1];
      col[cBase + 2] = f[2];
      col[cBase + 3] = f[3];
      col[cBase + 4] = s[0];
      col[cBase + 5] = s[1];
      col[cBase + 6] = s[2];
      col[cBase + 7] = s[3];
    }
    this.tipLayer.uploadGeom(gl, 0, m);
    this.tipLayer.uploadColor(gl, 0, m);
    this.hitIndex.markDirty();
    if (renderNow) this.render();
  }

  /**
   * Rebuild confidence interval bars buffer (rect + num_date only when confidencesInSVG is true).
   */
  public rebuildConfidence(renderNow = false): void {
    const gl = this.gl;
    if (!this.tree.confidencesInSVG || this.tree.layout !== "rect" || this.tree.distance !== "num_date") {
      this.confLayer.count = 0;
      if (renderNow) this.render();
      return;
    }
    const nodes = this.tree.nodes;
    const n = nodes.length;
    this.confLayer.ensureCapacity(gl, n);
    this.confLayer.count = n;
    const geom = this.confLayer.geomData;
    const col = this.confLayer.colorData;

    for (let i = 0; i < n; i++) {
      const d = nodes[i];
      const gBase = i * 6;
      const cBase = i * 4;
      const w = calcConfidenceWidth(d);
      if (!d.conf || w <= 0 || d.displayOrder === undefined) {
        geom[gBase + 4] = 0;
        col[cBase + 3] = 0;
        continue;
      }
      geom[gBase] = this.scaleX(d.conf[0]);
      geom[gBase + 1] = d.yBase;
      geom[gBase + 2] = this.scaleX(d.conf[1]);
      geom[gBase + 3] = d.yTip;
      geom[gBase + 4] = w;
      geom[gBase + 5] = 0.0;

      const rgba = parseCssColor(d.branchStroke || "#888");
      col[cBase] = rgba[0];
      col[cBase + 1] = rgba[1];
      col[cBase + 2] = rgba[2];
      col[cBase + 3] = 128; // opacity 0.5 matching SVG
    }
    this.confLayer.uploadGeom(gl, 0, n);
    this.confLayer.uploadColor(gl, 0, n);
    if (renderNow) this.render();
  }

  public rebuildAll(renderNow = true): void {
    this.rebuildBranches(false);
    this.rebuildTips(false);
    this.rebuildConfidence(false);
    if (renderNow) this.render();
  }

  /**
   * Fast incremental update invoked from `modifySVG()` in `change.ts`.
   * Touches only the dirty GPU buffers / ranges; supports smooth rAF interpolation
   * when `transitionTime > 0`.
   */
  public applyIncrementalUpdate(opts: {
    updateTips: boolean
    tipXY: boolean
    tipR: boolean
    tipColor: boolean
    tipVis: boolean
    updateBranchGeom: boolean
    updateBranchStemOnly: boolean
    updateBranchWidth: boolean
    updateBranchColor: boolean
    updateBranchVis: boolean
    updateConf: boolean
    transitionTime: number
  }): void {
    const gl = this.gl;
    const nodes = this.tree.nodes;
    const n = nodes.length;
    const layout = this.tree.layout;
    const defaultStroke = this.tree.params.branchStroke;
    const defaultSW = this.tree.params.branchStrokeWidth;
    const defaultTipFill = this.tree.params.tipFill;
    const defaultTipStroke = this.tree.params.tipStroke;
    const animate = opts.transitionTime > 0 && this.lastTeeLayout === layout;

    // Cancel any previous transition cleanly; note current buffer data already holds the current visual state
    this.cancelTransition();

    const needStemGeom = opts.updateBranchGeom || opts.updateBranchStemOnly || opts.updateBranchWidth;
    const needStemColor = opts.updateBranchColor || opts.updateBranchVis;
    const needTeeFullRebuild = opts.updateBranchGeom && !opts.updateBranchStemOnly && layout === "radial";
    const needTeeGeom = (opts.updateBranchGeom && !opts.updateBranchStemOnly) || opts.updateBranchWidth;
    const needTeeColor = opts.updateBranchColor || opts.updateBranchVis;
    const needTipGeom = opts.updateTips && (opts.tipXY || opts.tipR || opts.tipVis);
    const needTipColor = opts.updateTips && opts.tipColor;
    const needConf = opts.updateConf && this.tree.confidencesInSVG;

    // Snapshot starting buffers before overwriting if animating
    const canAnim = animate;
    const stemStartGeom = canAnim && needStemGeom ? this.stemLayer.geomData.slice(0, this.stemLayer.count * 6) : null;
    const stemStartColor = canAnim && (needStemColor || needStemGeom) ? this.stemLayer.colorData.slice(0, this.stemLayer.count * 4) : null;
    const oldTeeGeom = canAnim && needTeeFullRebuild ? this.teeLayer.geomData.slice(0, this.teeLayer.count * 6) : null;
    const oldTeeColor = canAnim && needTeeFullRebuild ? this.teeLayer.colorData.slice(0, this.teeLayer.count * 4) : null;
    const oldTeeCount = canAnim && needTeeFullRebuild ? this.teeLayer.count : 0;
    const teeStartGeom = canAnim && !needTeeFullRebuild && needTeeGeom && this.teeLayer.count > 0 ? this.teeLayer.geomData.slice(0, this.teeLayer.count * 6) : null;
    const teeStartColor = canAnim && !needTeeFullRebuild && needTeeColor && this.teeLayer.count > 0 ? this.teeLayer.colorData.slice(0, this.teeLayer.count * 4) : null;
    const tipStartGeom = canAnim && needTipGeom ? this.tipLayer.geomData.slice(0, this.tipLayer.count * 3) : null;
    const tipStartColor = canAnim && needTipColor ? this.tipLayer.colorData.slice(0, this.tipLayer.count * 8) : null;
    const confStartGeom = canAnim && needConf && this.confLayer.count > 0 ? this.confLayer.geomData.slice(0, this.confLayer.count * 6) : null;
    const confStartColor = canAnim && needConf && this.confLayer.count > 0 ? this.confLayer.colorData.slice(0, this.confLayer.count * 4) : null;

    // 1. Update stems (track dirty min/max range for fast bufferSubData)
    let stemMin = n;
    let stemMax = -1;
    if (needStemGeom || needStemColor) {
      if (this.stemLayer.count !== n) {
        this.rebuildBranches(false);
      } else {
        for (let i = 0; i < n; i++) {
          const d = nodes[i];
          if (!d.update) continue;
          if (i < stemMin) stemMin = i;
          if (i > stemMax) stemMax = i;
          if (needStemGeom) this.writeStemGeometry(i, d);
          if (needStemColor) this.writeStemColor(i, d, defaultStroke);
        }
      }
    }

    // 2. Update tees
    let teeMin = this.teeLayer.count;
    let teeMax = -1;
    if (needTeeFullRebuild) {
      // Radial coordinates changed: re-tessellate arcs
      this.rebuildBranches(false);
      stemMin = n;
      stemMax = -1;
    } else if ((needTeeGeom || needTeeColor) && this.teeLayer.count > 0) {
      const teeNodes = this.teeNodes;
      const geom = this.teeLayer.geomData;
      const col = this.teeLayer.colorData;
      const isRect = layout === "rect";
      const showStreams = this.tree.params.showStreamTrees;
      for (let i = 0; i < teeNodes.length; i++) {
        const d = teeNodes[i];
        if (!d.update) continue;
        const nodeIdx = d.n.arrayIdx;
        const start = this.teeStart[nodeIdx];
        const segCount = this.teeSegCount[nodeIdx];
        if (start < 0 || segCount <= 0) continue;
        if (start < teeMin) teeMin = start;
        if (start + segCount - 1 > teeMax) teeMax = start + segCount - 1;

        const inView =
          d.displayOrder !== undefined &&
          (!isRect || d.displayOrderRange !== undefined) &&
          !(showStreams && d.n.inStream);

        if (needTeeGeom) {
          const sw = inView ? (d["stroke-width"] || defaultSW) : 0;
          if (isRect) {
            const gBase = start * 6;
            if (inView && opts.updateBranchGeom && !opts.updateBranchStemOnly) {
              const y0 = this.scaleY(d.displayOrderRange[0]);
              const y1 = this.scaleY(d.displayOrderRange[1]);
              geom[gBase] = d.xTip;
              geom[gBase + 1] = y0;
              geom[gBase + 2] = d.xTip;
              geom[gBase + 3] = y1;
            }
            geom[gBase + 4] = sw;
          } else {
            for (let s = 0; s < segCount; s++) {
              geom[(start + s) * 6 + 4] = sw;
            }
          }
        }
        if (needTeeColor) {
          const visible = inView && getBranchVisibility(d) === "visible";
          const rgba = visible ? parseCssColor(d.branchStroke || defaultStroke) : [0, 0, 0, 0];
          for (let s = 0; s < segCount; s++) {
            const cBase = (start + s) * 4;
            col[cBase] = rgba[0];
            col[cBase + 1] = rgba[1];
            col[cBase + 2] = rgba[2];
            col[cBase + 3] = rgba[3];
          }
        }
      }
    }

    // 3. Update tips
    let tipMin = this.tipLayer.count;
    let tipMax = -1;
    if (needTipGeom || needTipColor) {
      const tipNodes = this.tipNodes;
      const geom = this.tipLayer.geomData;
      const col = this.tipLayer.colorData;
      for (let i = 0; i < tipNodes.length; i++) {
        const d = tipNodes[i];
        if (!d.update) continue;
        if (i < tipMin) tipMin = i;
        if (i > tipMax) tipMax = i;
        if (needTipGeom) {
          const gBase = i * 3;
          if (opts.tipXY) {
            geom[gBase] = d.xTip;
            geom[gBase + 1] = d.yTip;
          }
          if (opts.tipR || opts.tipVis) {
            geom[gBase + 2] = d.visibility === NODE_VISIBLE ? (d.r || 0) : 0;
          }
        }
        if (needTipColor) {
          const cBase = i * 8;
          const f = parseCssColor(d.fill || defaultTipFill);
          const s = parseCssColor(d.tipStroke || defaultTipStroke);
          col[cBase] = f[0];
          col[cBase + 1] = f[1];
          col[cBase + 2] = f[2];
          col[cBase + 3] = f[3];
          col[cBase + 4] = s[0];
          col[cBase + 5] = s[1];
          col[cBase + 6] = s[2];
          col[cBase + 7] = s[3];
        }
      }
    }

    // 4. Update confidence intervals
    if (needConf) {
      this.rebuildConfidence(false);
    }

    // Invalidate spatial hit index only if positions, visibility, or radii changed (NOT on pure colorBy!)
    if (needStemGeom || needTeeGeom || needTipGeom || opts.updateBranchVis || opts.tipVis) {
      this.hitIndex.markDirty();
    }

    // Refresh hover highlight if a node is currently hovered
    if (this.hoveredTipNode) this.updateHoverTipBuffer();
    if (this.hoveredBranchNode) this.updateHoverBranchBuffer();

    if (canAnim && (stemStartGeom || stemStartColor || teeStartGeom || teeStartColor || oldTeeGeom || tipStartGeom || tipStartColor || confStartGeom || confStartColor)) {
      if (needStemGeom || needTipGeom) {
        this.clearActiveHover();
      }
      const teeTargetGeom = teeStartGeom ? this.teeLayer.geomData.slice(0, this.teeLayer.count * 6) : null;
      if (teeStartGeom && teeTargetGeom) {
        for (let i = 0; i < teeTargetGeom.length; i += 6) {
          if (teeStartGeom[i + 4] === 0 && teeTargetGeom[i + 4] > 0) {
            teeStartGeom[i] = teeTargetGeom[i];
            teeStartGeom[i + 1] = teeTargetGeom[i + 1];
            teeStartGeom[i + 2] = teeTargetGeom[i + 2];
            teeStartGeom[i + 3] = teeTargetGeom[i + 3];
          }
        }
      }
      const teeCrossfade: TeeCrossfade | null =
        oldTeeGeom && oldTeeColor && (oldTeeCount > 0 || this.teeLayer.count > 0)
          ? {
              oldGeom: oldTeeGeom,
              oldColor: oldTeeColor,
              oldCount: oldTeeCount,
              newGeom: this.teeLayer.geomData.slice(0, this.teeLayer.count * 6),
              newColor: this.teeLayer.colorData.slice(0, this.teeLayer.count * 4),
              newCount: this.teeLayer.count,
              phase: oldTeeCount > 0 ? "old" : "hidden",
            }
          : null;
      const tr: ActiveTransition = {
        rafId: 0,
        startTime: performance.now(),
        duration: opts.transitionTime,
        stemStartGeom,
        stemTargetGeom: stemStartGeom ? this.stemLayer.geomData.slice(0, this.stemLayer.count * 6) : null,
        stemStartColor,
        stemTargetColor: stemStartColor ? this.stemLayer.colorData.slice(0, this.stemLayer.count * 4) : null,
        teeStartGeom,
        teeTargetGeom,
        teeStartColor,
        teeTargetColor: teeStartColor ? this.teeLayer.colorData.slice(0, this.teeLayer.count * 4) : null,
        teeCrossfade,
        tipStartGeom,
        tipTargetGeom: tipStartGeom ? this.tipLayer.geomData.slice(0, this.tipLayer.count * 3) : null,
        tipStartColor,
        tipTargetColor: tipStartColor ? this.tipLayer.colorData.slice(0, this.tipLayer.count * 8) : null,
        confStartGeom,
        confTargetGeom: confStartGeom ? this.confLayer.geomData.slice(0, this.confLayer.count * 6) : null,
        confStartColor,
        confTargetColor: confStartColor ? this.confLayer.colorData.slice(0, this.confLayer.count * 4) : null,
      };
      this.startTransition(tr);
      return;
    }

    // Immediate zero-duration upload of only dirty ranges
    if (stemMax >= stemMin) {
      if (needStemGeom) this.stemLayer.uploadGeom(gl, stemMin, stemMax - stemMin + 1);
      if (needStemColor) this.stemLayer.uploadColor(gl, stemMin, stemMax - stemMin + 1);
    }
    if (teeMax >= teeMin) {
      if (needTeeGeom) this.teeLayer.uploadGeom(gl, teeMin, teeMax - teeMin + 1);
      if (needTeeColor) this.teeLayer.uploadColor(gl, teeMin, teeMax - teeMin + 1);
    }
    if (tipMax >= tipMin) {
      if (needTipGeom) this.tipLayer.uploadGeom(gl, tipMin, tipMax - tipMin + 1);
      if (needTipColor) this.tipLayer.uploadColor(gl, tipMin, tipMax - tipMin + 1);
    }

    this.render();
  }

  private ensureHoverOverlay(): boolean {
    if (!this.boundSvgNode) return false;
    if (this.hoverGroup && this.hoverGroup.parentNode === this.boundSvgNode) {
      return true;
    }
    const SVG_NS = "http://www.w3.org/2000/svg";
    const g = document.createElementNS(SVG_NS, "g");
    g.setAttribute("id", "webglHover");
    g.setAttribute("clip-path", "url(#treeClip)");
    g.setAttribute("style", "pointer-events:none;fill:none");

    const tee = document.createElementNS(SVG_NS, "path");
    tee.setAttribute("visibility", "hidden");
    const stem = document.createElementNS(SVG_NS, "path");
    stem.setAttribute("stroke-linecap", "round");
    stem.setAttribute("visibility", "hidden");
    const tip = document.createElementNS(SVG_NS, "circle");
    tip.setAttribute("visibility", "hidden");

    g.appendChild(tee);
    g.appendChild(stem);
    g.appendChild(tip);
    this.boundSvgNode.appendChild(g);

    this.hoverGroup = g;
    this.hoverTeeEl = tee;
    this.hoverStemEl = stem;
    this.hoverTipEl = tip;
    return true;
  }

  public setHoveredTip(d: PhyloNode | null): void {
    this.hoveredTipNode = d;
    this.updateHoverTipBuffer();
  }

  private updateHoverTipBuffer(): void {
    const d = this.hoveredTipNode;
    if (!d || d.visibility !== NODE_VISIBLE) {
      if (this.hoverTipEl) this.hoverTipEl.setAttribute("visibility", "hidden");
      return;
    }
    if (!this.ensureHoverOverlay() || !this.hoverTipEl) return;
    const el = this.hoverTipEl;
    el.setAttribute("cx", String(d.xTip));
    el.setAttribute("cy", String(d.yTip));
    el.setAttribute("r", String((d.r || this.tree.params.tipRadius) + 4));
    el.setAttribute("fill", d.fill || this.tree.params.tipFill);
    el.setAttribute("stroke", d.tipStroke || this.tree.params.tipStroke);
    el.setAttribute("stroke-width", String(this.tree.params.tipStrokeWidth));
    el.setAttribute("visibility", "visible");
  }

  public setHoveredBranch(d: PhyloNode | null): void {
    this.hoveredBranchNode = d;
    this.updateHoverBranchBuffer();
  }

  private updateHoverBranchBuffer(): void {
    const d = this.hoveredBranchNode;
    if (!d || !this.isStemVisible(d)) {
      if (this.hoverStemEl) this.hoverStemEl.setAttribute("visibility", "hidden");
      if (this.hoverTeeEl) this.hoverTeeEl.setAttribute("visibility", "hidden");
      return;
    }
    if (!this.ensureHoverOverlay() || !this.hoverStemEl || !this.hoverTeeEl) return;
    const emphColor = getEmphasizedColor(d.branchStroke || this.tree.params.branchStroke);
    const nodeIdx = d.n.arrayIdx;
    const srcStemBase = nodeIdx * 6;
    const stemGeom = this.stemLayer.geomData;
    const sw = stemGeom[srcStemBase + 4] || this.tree.params.branchStrokeWidth;

    const stemEl = this.hoverStemEl;
    stemEl.setAttribute(
      "d",
      `M ${stemGeom[srcStemBase]},${stemGeom[srcStemBase + 1]} L ${stemGeom[srcStemBase + 2]},${stemGeom[srcStemBase + 3]}`,
    );
    stemEl.setAttribute("stroke", emphColor);
    stemEl.setAttribute("stroke-width", String(sw));
    stemEl.setAttribute("visibility", "visible");

    const teeEl = this.hoverTeeEl;
    const layout = this.tree.layout;
    if (d.n.hasChildren && d.displayOrder !== undefined && (layout === "rect" || layout === "radial")) {
      let teePath = "";
      if (layout === "rect" && d.displayOrderRange) {
        const y0 = this.scaleY(d.displayOrderRange[0]);
        const y1 = this.scaleY(d.displayOrderRange[1]);
        teePath = `M ${d.xTip},${y0} L ${d.xTip},${y1}`;
      } else if (layout === "radial") {
        const offset = this.tree.nodes[0].depth;
        const xStart = this.scaleX(d.xCBarStart);
        const yStart = this.scaleY(d.yCBarStart);
        const rx = this.scaleX(d.depth) - this.scaleX(offset);
        const ry = this.scaleY(d.depth) - this.scaleY(offset);
        const xEnd = this.scaleX(d.xCBarEnd);
        const yEnd = this.scaleY(d.yCBarEnd);
        teePath = `M ${xStart} ${yStart} A ${rx} ${ry} 0 ${d.smallBigArc ? "1 " : "0 "} 1 ${xEnd},${yEnd}`;
      }
      if (teePath) {
        teeEl.setAttribute("d", teePath);
        teeEl.setAttribute("stroke", emphColor);
        teeEl.setAttribute("stroke-width", String(sw));
        teeEl.setAttribute("visibility", "visible");
        return;
      }
    }
    teeEl.setAttribute("visibility", "hidden");
  }

  private ensureHitIndex(): void {
    if (!this.hitIndex.dirty) return;
    const nodes = this.tree.nodes;
    const branchSegs: HitSegment[] = [];
    const stemGeom = this.stemLayer.geomData;
    const teeGeom = this.teeLayer.geomData;

    // Only visible branches are interactive (matches callbacks.ts NODE_VISIBLE gate)
    for (let i = 0; i < nodes.length; i++) {
      const d = nodes[i];
      if (d.visibility !== NODE_VISIBLE || !this.isStemVisible(d)) continue;
      const gBase = i * 6;
      branchSegs.push({
        node: d,
        x0: stemGeom[gBase],
        y0: stemGeom[gBase + 1],
        x1: stemGeom[gBase + 2],
        y1: stemGeom[gBase + 3],
        halfWidth: stemGeom[gBase + 4] * 0.5,
      });
    }

    const teeNodes = this.teeNodes;
    const showStreams = this.tree.params.showStreamTrees;
    for (let i = 0; i < teeNodes.length; i++) {
      const d = teeNodes[i];
      if (
        d.displayOrder === undefined ||
        (showStreams && d.n.inStream) ||
        d.visibility !== NODE_VISIBLE ||
        getBranchVisibility(d) !== "visible"
      ) {
        continue;
      }
      const nodeIdx = d.n.arrayIdx;
      const start = this.teeStart[nodeIdx];
      const segCount = this.teeSegCount[nodeIdx];
      if (start < 0 || segCount <= 0) continue;
      for (let s = 0; s < segCount; s++) {
        const gBase = (start + s) * 6;
        if (teeGeom[gBase + 4] <= 0) continue;
        branchSegs.push({
          node: d,
          x0: teeGeom[gBase],
          y0: teeGeom[gBase + 1],
          x1: teeGeom[gBase + 2],
          y1: teeGeom[gBase + 3],
          halfWidth: teeGeom[gBase + 4] * 0.5,
        });
      }
    }

    this.hitIndex.rebuild(this.cssWidth, this.cssHeight, this.tipNodes, branchSegs);
  }

  private clearActiveHover(): void {
    const prev = this.hoveredTarget;
    if (!prev) return;
    this.hoveredTarget = null;
    if (this.boundSvgNode) this.boundSvgNode.style.cursor = "default";
    if (prev.isBranch) {
      this.tree.callbacks.onBranchLeave(prev.node);
    } else {
      this.tree.callbacks.onTipLeave(prev.node);
    }
  }

  private handleMouseMove(event: MouseEvent): void {
    if (!this.boundSvgNode || event.target !== this.boundSvgNode) {
      this.clearActiveHover();
      return;
    }
    const rect = this.boundSvgNode.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;

    this.ensureHitIndex();
    const hit = this.hitIndex.query(x, y);
    const prev = this.hoveredTarget;

    if (prev && hit && prev.node === hit.node && prev.isBranch === hit.isBranch) {
      return;
    }
    if (prev) {
      this.hoveredTarget = null;
      if (prev.isBranch) this.tree.callbacks.onBranchLeave(prev.node);
      else this.tree.callbacks.onTipLeave(prev.node);
    }
    if (hit) {
      this.hoveredTarget = hit;
      this.boundSvgNode.style.cursor = "pointer";
      if (hit.isBranch) this.tree.callbacks.onBranchHover(hit.node);
      else this.tree.callbacks.onTipHover(hit.node);
    } else {
      this.boundSvgNode.style.cursor = "default";
    }
  }

  private handleMouseLeave(): void {
    this.clearActiveHover();
  }

  private handleClick(event: MouseEvent): void {
    if (!this.boundSvgNode || event.target !== this.boundSvgNode) return;
    const rect = this.boundSvgNode.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;

    this.ensureHitIndex();
    const hit = this.hitIndex.query(x, y);
    if (!hit) return;
    if (hit.isBranch) {
      this.tree.callbacks.onBranchClick(hit.node);
    } else {
      this.tree.callbacks.onTipClick(hit.node);
    }
  }

  public clearCanvas(): void {
    const gl = this.gl;
    gl.disable(gl.SCISSOR_TEST);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
  }

  /**
   * Execute GPU draw pass matching exact SVG paint order:
   * branchTee -> branchStem -> tips -> confidenceIntervals (0.5 alpha) -> hover highlights.
   */
  public render(): void {
    if (this.destroyed) return;
    const gl = this.gl;
    const fbW = this.canvas.width;
    const fbH = this.canvas.height;
    if (fbW <= 0 || fbH <= 0) return;

    gl.viewport(0, 0, fbW, fbH);
    gl.disable(gl.SCISSOR_TEST);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    // Apply #treeClip scissor rectangle (WebGL Y=0 is at bottom)
    const dpr = this.dpr;
    const sx = Math.max(0, Math.floor(this.clipRect.x0 * dpr));
    const syTop = Math.max(0, Math.floor(this.clipRect.y0 * dpr));
    const sx2 = Math.min(fbW, Math.ceil((this.clipRect.x0 + this.clipRect.width) * dpr));
    const syBottom = Math.min(fbH, Math.ceil((this.clipRect.y0 + this.clipRect.height) * dpr));
    const sw = Math.max(0, sx2 - sx);
    const sh = Math.max(0, syBottom - syTop);
    if (sw <= 0 || sh <= 0) return;

    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(sx, fbH - syBottom, sw, sh);

    // 1. Branch Tees + Branch Stems
    gl.useProgram(this.segProg);
    gl.uniform2f(this.segResLoc, this.cssWidth, this.cssHeight);
    gl.uniform1f(this.segDprLoc, dpr);
    if (this.teeAlphaScale > 0) {
      gl.uniform1f(this.segAlphaLoc, this.teeAlphaScale);
      this.teeLayer.draw(gl);
    }
    gl.uniform1f(this.segAlphaLoc, 1.0);
    this.stemLayer.draw(gl);

    // 2. Tip Circles
    gl.useProgram(this.tipProg);
    gl.uniform2f(this.tipResLoc, this.cssWidth, this.cssHeight);
    gl.uniform1f(this.tipDprLoc, dpr);
    gl.uniform1f(this.tipSWLoc, this.tree.params.tipStrokeWidth);
    this.tipLayer.draw(gl);

    // 3. Confidence intervals (0.5 alpha, drawn after tips matching SVG render() order)
    if (this.confLayer.count > 0) {
      gl.useProgram(this.segProg);
      gl.uniform2f(this.segResLoc, this.cssWidth, this.cssHeight);
      gl.uniform1f(this.segDprLoc, dpr);
      gl.uniform1f(this.segAlphaLoc, 1.0);
      this.confLayer.draw(gl);
    }

    gl.bindVertexArray(null);
    gl.disable(gl.SCISSOR_TEST);
  }

  public destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.pendingLayoutSnapshot = null;
    this.cancelTransition(false);
    this.attachInteractionTarget(null);
    this.canvas.removeEventListener("webglcontextlost", this.onContextLostBound, false);
    this.canvas.removeEventListener("webglcontextrestored", this.onContextRestoredBound, false);

    const gl = this.gl;
    this.teeLayer.destroy(gl);
    this.stemLayer.destroy(gl);
    this.confLayer.destroy(gl);
    this.tipLayer.destroy(gl);
    gl.deleteBuffer(this.quadVbo);
    gl.deleteProgram(this.segProg);
    gl.deleteProgram(this.tipProg);
  }
}
