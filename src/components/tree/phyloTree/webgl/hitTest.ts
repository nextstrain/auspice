import { NODE_VISIBLE } from "../../../../util/globals";
import { PhyloNode } from "../types";

export interface ClipRect {
  x0: number
  y0: number
  width: number
  height: number
}

export interface HitSegment {
  node: PhyloNode
  x0: number
  y0: number
  x1: number
  y1: number
  halfWidth: number
}

export interface HitResult {
  node: PhyloNode
  isBranch: boolean
}

const CELL_SIZE = 24;

function pointToSegmentDistSq(
  px: number,
  py: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): number {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-6) {
    const ex = px - x0;
    const ey = py - y0;
    return ex * ex + ey * ey;
  }
  let t = ((px - x0) * dx + (py - y0) * dy) / lenSq;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const projX = x0 + t * dx;
  const projY = y0 + t * dy;
  const ex = px - projX;
  const ey = py - projY;
  return ex * ex + ey * ey;
}

/**
 * Lazy uniform-grid spatial index for O(1) hover & click hit-testing over tens
 * to hundreds of thousands of tips and branches. Rebuilt only on first pointer
 * query after a geometry/visibility change (0 ms cost during loads/animations).
 */
export class TreeHitIndex {
  private width = 0;
  private height = 0;
  private cols = 0;
  private rows = 0;
  private tipCells: Array<PhyloNode[] | undefined> = [];
  private branchCells: Array<HitSegment[] | undefined> = [];
  private clip: ClipRect = { x0: 0, y0: 0, width: 0, height: 0 };
  public dirty = true;

  public markDirty(): void {
    this.dirty = true;
  }

  public setClip(clip: ClipRect): void {
    this.clip = clip;
  }

  public rebuild(
    width: number,
    height: number,
    tips: PhyloNode[],
    branchSegments: HitSegment[],
  ): void {
    this.width = Math.max(1, width);
    this.height = Math.max(1, height);
    this.cols = Math.ceil(this.width / CELL_SIZE);
    this.rows = Math.ceil(this.height / CELL_SIZE);
    const totalCells = this.cols * this.rows;
    this.tipCells = new Array(totalCells);
    this.branchCells = new Array(totalCells);

    const cols = this.cols;
    const rows = this.rows;
    const invCell = 1 / CELL_SIZE;

    // Insert visible tips in draw order (later entries win on overlap, matching SVG paint order)
    for (let i = 0; i < tips.length; i++) {
      const d = tips[i];
      if (d.visibility !== NODE_VISIBLE) continue;
      const cx = d.xTip;
      const cy = d.yTip;
      const pad = Math.max((d.r || 4) + 3, 6);
      const minC = Math.max(0, Math.floor((cx - pad) * invCell));
      const maxC = Math.min(cols - 1, Math.floor((cx + pad) * invCell));
      const minR = Math.max(0, Math.floor((cy - pad) * invCell));
      const maxR = Math.min(rows - 1, Math.floor((cy + pad) * invCell));
      for (let r = minR; r <= maxR; r++) {
        const rowOff = r * cols;
        for (let c = minC; c <= maxC; c++) {
          const idx = rowOff + c;
          let bucket = this.tipCells[idx];
          if (!bucket) {
            bucket = [];
            this.tipCells[idx] = bucket;
          }
          bucket.push(d);
        }
      }
    }

    // Insert visible branch segments (walking cells along each segment via bounding box / DDA)
    for (let i = 0; i < branchSegments.length; i++) {
      const seg = branchSegments[i];
      const pad = Math.max(seg.halfWidth + 3.5, 5);
      const minX = seg.x0 < seg.x1 ? seg.x0 : seg.x1;
      const maxX = seg.x0 > seg.x1 ? seg.x0 : seg.x1;
      const minY = seg.y0 < seg.y1 ? seg.y0 : seg.y1;
      const maxY = seg.y0 > seg.y1 ? seg.y0 : seg.y1;

      const minC = Math.max(0, Math.floor((minX - pad) * invCell));
      const maxC = Math.min(cols - 1, Math.floor((maxX + pad) * invCell));
      const minR = Math.max(0, Math.floor((minY - pad) * invCell));
      const maxR = Math.min(rows - 1, Math.floor((maxY + pad) * invCell));
      if (minC > maxC || minR > maxR) continue;

      const spanC = maxC - minC + 1;
      const spanR = maxR - minR + 1;

      if (spanC <= 2 || spanR <= 2) {
        // Horizontal, vertical, or short segment: bounding box is already tight
        for (let r = minR; r <= maxR; r++) {
          const rowOff = r * cols;
          for (let c = minC; c <= maxC; c++) {
            const idx = rowOff + c;
            let bucket = this.branchCells[idx];
            if (!bucket) {
              bucket = [];
              this.branchCells[idx] = bucket;
            }
            bucket.push(seg);
          }
        }
      } else {
        // Diagonal long segment (unrooted / radial / scatter): sample along segment to avoid filling huge bbox
        const dx = seg.x1 - seg.x0;
        const dy = seg.y1 - seg.y0;
        const steps = Math.max(2, Math.ceil(Math.hypot(dx, dy) / (CELL_SIZE * 0.5)));
        const visited = new Set<number>();
        for (let s = 0; s <= steps; s++) {
          const t = s / steps;
          const sx = seg.x0 + dx * t;
          const sy = seg.y0 + dy * t;
          const c0 = Math.max(0, Math.floor((sx - pad) * invCell));
          const c1 = Math.min(cols - 1, Math.floor((sx + pad) * invCell));
          const r0 = Math.max(0, Math.floor((sy - pad) * invCell));
          const r1 = Math.min(rows - 1, Math.floor((sy + pad) * invCell));
          for (let r = r0; r <= r1; r++) {
            const rowOff = r * cols;
            for (let c = c0; c <= c1; c++) {
              const idx = rowOff + c;
              if (visited.has(idx)) continue;
              visited.add(idx);
              let bucket = this.branchCells[idx];
              if (!bucket) {
                bucket = [];
                this.branchCells[idx] = bucket;
              }
              bucket.push(seg);
            }
          }
        }
      }
    }

    this.dirty = false;
  }

  public query(x: number, y: number): HitResult | null {
    // Respect tree clip mask
    if (
      x < this.clip.x0 ||
      x > this.clip.x0 + this.clip.width ||
      y < this.clip.y0 ||
      y > this.clip.y0 + this.clip.height
    ) {
      return null;
    }

    const c = Math.floor(x / CELL_SIZE);
    const r = Math.floor(y / CELL_SIZE);
    if (c < 0 || c >= this.cols || r < 0 || r >= this.rows) return null;
    const cellIdx = r * this.cols + c;

    // 1. Tips have higher z-order than branches (drawn on top in SVG)
    const tipBucket = this.tipCells[cellIdx];
    if (tipBucket) {
      // Exact hit: last-drawn (topmost) tip wins
      for (let i = tipBucket.length - 1; i >= 0; i--) {
        const d = tipBucket[i];
        const hitR = (d.r || 4) + 1.5;
        const dx = x - d.xTip;
        const dy = y - d.yTip;
        if (dx * dx + dy * dy <= hitR * hitR) {
          return { node: d, isBranch: false };
        }
      }
    }

    // 2. Branch stems & tees: closest segment within stroke tolerance
    const branchBucket = this.branchCells[cellIdx];
    if (branchBucket) {
      let bestNode: PhyloNode | null = null;
      let bestDistSq = Infinity;
      for (let i = 0; i < branchBucket.length; i++) {
        const seg = branchBucket[i];
        const thresh = Math.max(seg.halfWidth + 3.0, 4.5);
        const distSq = pointToSegmentDistSq(x, y, seg.x0, seg.y0, seg.x1, seg.y1);
        if (distSq <= thresh * thresh && distSq < bestDistSq) {
          bestDistSq = distSq;
          bestNode = seg.node;
        }
      }
      if (bestNode) {
        return { node: bestNode, isBranch: true };
      }
    }

    return null;
  }
}
