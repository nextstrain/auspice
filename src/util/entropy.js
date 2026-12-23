import { genotypeColors, NODE_VISIBLE, nucleotide_gene } from "./globals";
import { timerStart, timerEnd } from "./perf";

export function parseMutation(m) {
  const pos = parseInt(m.slice(1, m.length - 1), 10);
  const from = m.slice(0, 1);
  const to = m.slice(-1);
  return {from, to, pos};
}

const calcMutationCounts = (nodes, visibility, selectedCds) => {
  const isAA = selectedCds!==nucleotide_gene;
  const sparse = [];
  const cdsName = isAA ? selectedCds.name : nucleotide_gene;

  for (let idx = 0; idx < nodes.length; idx++) {
    const n = nodes[idx];
    if (visibility[n.arrayIdx] !== NODE_VISIBLE || n.node_attrs?.hidden === "always") {
      continue;
    }
    const muts = n.branch_attrs?.mutations?.[cdsName];
    if (!muts) {continue;}
    for (let k = 0; k < muts.length; k++) {
      const m = muts[k];
      const len = m.length;
      const from = m[0];
      const to = m[len - 1];
      if (validMutation(from, to, isAA)) {
        const pos = parseInt(m.slice(1, len - 1), 10);
        // eslint-disable-next-line @typescript-eslint/no-unused-expressions
        sparse[pos] ? sparse[pos]++ : sparse[pos] = 1;
      }
    }
  }
  const counts = [];
  let j = 0; /* length of the counts array */
  let m = 0; /* maximum observed count */
  for (let i = 0; i < sparse.length; i++) {
    if (!sparse[i]) {continue;}
    if (sparse[i] > m) {m = sparse[i];}
    counts[j] = isAA ?
      {codon: parseInt(i, 10), y: sparse[i]} :
      {x: i, y: sparse[i]}; /* TODO reset y scale in D3 or compute entropy */
    j++;
  }
  return [counts, m];
};

const calcEntropy = (nodes, visibility, selectedCds) => {
  const isAA = selectedCds!==nucleotide_gene;
  const name = isAA ? selectedCds.name : nucleotide_gene;
  /* anc_state: the ancestral (root) nuc/aa for each position, known once we see the 1st mutation */
  const anc_state = {};
  const counts = {}; /* for each position keep a dict of nuc/aa -> observed counts */

  /* Precompute visible terminal tip count per subtree in one O(N) post-order pass.
   * This lets us accumulate per-site residue counts in O(N + total mutations) during
   * a single backtracking DFS instead of cloning the full mutation state at every node. */
  const subVisTips = new Uint32Array(nodes.length);
  const postOrder = [];
  const orderStack = [nodes[0]];
  while (orderStack.length) {
    const node = orderStack.pop();
    postOrder.push(node);
    if (node.hasChildren) {
      const children = node.children;
      for (let i = children.length - 1; i >= 0; i--) {
        orderStack.push(children[i]);
      }
    }
  }
  for (let i = postOrder.length - 1; i >= 0; i--) {
    const node = postOrder[i];
    if (node.hasChildren) {
      let sum = 0;
      const children = node.children;
      for (let j = 0; j < children.length; j++) {
        sum += subVisTips[children[j].arrayIdx];
      }
      subVisTips[node.arrayIdx] = sum;
    } else if (visibility[node.arrayIdx] === NODE_VISIBLE) {
      subVisTips[node.arrayIdx] = 1;
    }
  }
  const visibleTips = subVisTips[nodes[0].arrayIdx];

  /* Single mutable state dict with an undo stack (push on branch entry, restore on exit).
   * When a branch with `tipDelta` visible descendant tips mutates `pos` from `prev` -> `B`,
   * all `tipDelta` tips under this branch move from `prev` (or unobserved/ancestral if undefined)
   * to `B` until a descendant branch overrides `pos` again. */
  const state = {};
  const undoPos = [];
  const undoPrev = [];
  const dfsNodes = [nodes[0]];
  const dfsUndoMarks = [-1]; // >= 0 marks a backtrack frame to restore undo stack down to that length

  while (dfsNodes.length) {
    const mark = dfsUndoMarks.pop();
    if (mark >= 0) {
      dfsNodes.pop();
      for (let k = undoPos.length - 1; k >= mark; k--) {
        state[undoPos[k]] = undoPrev[k];
      }
      undoPos.length = mark;
      undoPrev.length = mark;
      continue;
    }

    const node = dfsNodes.pop();
    const undoStart = undoPos.length;
    const tipDelta = subVisTips[node.arrayIdx];
    const muts = node.branch_attrs?.mutations?.[name];
    if (muts) {
      for (let k = 0; k < muts.length; k++) {
        const mutation = muts[k];
        const len = mutation.length;
        const A = mutation[0];
        const B = mutation[len - 1];
        if (!validMutation(A, B, isAA)) continue;
        const pos = parseInt(mutation.slice(1, len - 1), 10);
        if (!anc_state[pos]) {
          anc_state[pos] = A;
        }
        const prev = state[pos];
        undoPos.push(pos);
        undoPrev.push(prev);
        state[pos] = B;
        if (tipDelta > 0) {
          let posCounts = counts[pos];
          if (!posCounts) {
            posCounts = {};
            counts[pos] = posCounts;
          }
          if (prev !== undefined) {
            posCounts[prev] -= tipDelta;
          }
          posCounts[B] = (posCounts[B] || 0) + tipDelta;
        }
      }
    }

    if (node.hasChildren) {
      if (undoPos.length > undoStart) {
        dfsNodes.push(null);
        dfsUndoMarks.push(undoStart);
      }
      const children = node.children;
      for (let i = children.length - 1; i >= 0; i--) {
        dfsNodes.push(children[i]);
        dfsUndoMarks.push(-1);
      }
    } else if (undoPos.length > undoStart) {
      for (let k = undoPos.length - 1; k >= undoStart; k--) {
        state[undoPos[k]] = undoPrev[k];
      }
      undoPos.length = undoStart;
      undoPrev.length = undoStart;
    }
  }

  /**
   * For each position where we have observed a mutation (anywhere), there may well be tips which
   * did not have observed mutations leading to them, so we assign these the ancestral nuc/aa.
   * We can then calculate the Shannon entropy for this position & push it onto the entropy array.
   */
  const entropy = [];
  let m = 0; /* maximum observed entropy value */
  let i = 0; /* length of the entropy array */
  for (const position of Object.keys(counts)) {
    const posCounts = counts[position];
    let nObserved = 0; /* number of tips with directly observed nuc_aa (at this position) */
    for (const observedCount of Object.values(posCounts)) {
      nObserved += observedCount;
    }
    if (nObserved === 0) continue;
    const nUnobserved = visibleTips - nObserved;
    if (nUnobserved > 0) {
      const anc = anc_state[position];
      posCounts[anc] = (posCounts[anc] || 0) + nUnobserved;
    }

    let s = 0; /* shannon entropy */
    for (const count of Object.values(posCounts)) {
      if (count <= 0) continue;
      const a = count / visibleTips;
      s += (-1 * a * Math.log(a));
    }
    if (s > m) {m = s;} /* update maximum observed entropy */
    entropy[i] = isAA ? {
      y: s.toFixed(3),
      codon: parseInt(position, 10), // check
      fill: genotypeColors[i % 10],
    } : {
      x: parseInt(position, 10),
      y: s.toFixed(3),
    };
    i++;
  }
  return [entropy, m];
};

/**
* traverse the tree and compile the entropy data for the visible branches
* @param {Array} nodes - list of nodes
* @param {Array} visibility - 1-1 correspondence with nodes.
* @param {String|Cds} selectedCds - selected CDS or `nucleotide_gene` (string)
* @param {bool} showCounts show counts or entropy values?
* @return {obj} keys: the entries in attrs. Values: an object mapping values -> counts
* TODO: this algorithm can be much improved, and the data structures returned improved also
*/
export const calcEntropyInView = (nodes, visibility, selectedCds, showCounts) => {
  timerStart("calcEntropyInView");
  const result = showCounts ?
    calcMutationCounts(nodes, visibility, selectedCds) :
    calcEntropy(nodes, visibility, selectedCds);
  timerEnd("calcEntropyInView");
  return result;
};

/**
 * Returns an array of all CDSs in the (first chromosome of the) genome
 */
export function getCds(genomeMap) {
  let cds = [];
  genomeMap[0].genes.forEach((gene) => {
    cds = cds.concat(gene.cds);
  })
  return cds;
}

/** returns undefined if not found */
export function getCdsByName(genomeMap, name) {
  return getCds(genomeMap).filter((cds)=>cds.name===name)[0];
}

/**
 * Given a CDS (and all the inherent complexity possible there), and two points
 * on the genome (rangeGenome), return rangeLocal coordinates for the part of
 * the CDS that's "in view". The returned coordinates are expanded outwards to
 * include the entire codon (in the 2/3rd of cases where they fall inside a
 * codon).
 * If _either_ of the rangeGenome positions are _beyond_ the CDS then we return
 * the entire rangeLocal of the cds + set the flag `valid` to false.
 *
 * For wrapping genes, the UI forces the rangeGenome (i.e. the zoomCoordinates)
 * to be on either side of the origin, and we maintain thus assumption here.
 *
 * Returns [rangeLocalInView:rangeLocal, valid:bool]
 */
export function getCdsRangeLocalFromRangeGenome(cds, rangeGenome) {
  const positive = cds.strand==='+';
  const [zoomStart, zoomEnd] = cds.isWrapping ?
    [rangeGenome[1], rangeGenome[0]] : // .toReversed() not available for Auspice?!?
    rangeGenome;
  const segments = cds.segments;
  // segA is the segment closest to genome position 1. segB is closest to the end.
  const [segA, segB] = positive ?
    [segments[0], segments[segments.length-1]] :
    [segments[segments.length-1], segments[0]]

  let [cdsLocalStart, cdsLocalEnd] = [1, cds.length];

  if (zoomStart < segA.rangeGenome[0] || zoomEnd > segB.rangeGenome[1]) {
    return [[cdsLocalStart, cdsLocalEnd], false];
  }
  /**
   * The general approach is to visit the segments in the order they appear,
   * i.e. in the context of the strand it's always 5' -> 3' but for -ve strand
   * CDSs this appears 3' -> 5' in the context of the +ve strand. Once we find
   * an intersection we can work out the appropriate local coordinate.
   * Remember that zoomStart/End are reversed if the CDS is wrapping!
   */
  let prevSeg;
  for (const seg of segments) {
    /* If the zoom start (5') is inside the segment, then we know one of the local bounds */
    if (seg.rangeGenome[0]<=zoomStart && seg.rangeGenome[1]>=zoomStart) {
      if (positive) {
        const delta = zoomStart - seg.rangeGenome[0];
        cdsLocalStart = seg.rangeLocal[0] + delta;
      } else {
        const delta = zoomStart - seg.rangeGenome[0];
        cdsLocalEnd = seg.rangeLocal[1] - delta;
      }
    }
    /* If the zoom end (3') is inside the segment, then we know one of the local bounds */
    if (seg.rangeGenome[0]<=zoomEnd && seg.rangeGenome[1]>=zoomEnd) {
      if (positive) {
        const delta = zoomEnd - seg.rangeGenome[0];
        cdsLocalEnd = seg.rangeLocal[0] + delta;
        // if (segments.length>1) {
        //   console.log(`Zoom end (${zoomEnd}) in segment`, seg.rangeGenome, seg.rangeLocal, cdsLocalEnd)
        // }
      } else {
        const delta = seg.rangeGenome[1] - zoomEnd;
        cdsLocalStart = seg.rangeLocal[0] + delta;
      }
    }
    /* Check to see if the zoom fell in the space between segments */
    if (prevSeg) {
      if (positive) {
        if (prevSeg.rangeGenome[1] < zoomStart && seg.rangeGenome[0] > zoomStart) {
          cdsLocalStart = seg.rangeLocal[0];
        }
        if (prevSeg.rangeGenome[1] < zoomEnd && seg.rangeGenome[0] > zoomEnd) {
          cdsLocalEnd = prevSeg.rangeLocal[1];
        }
      } else {
        if (prevSeg.rangeGenome[0] > zoomStart && seg.rangeGenome[1] < zoomStart) {
          cdsLocalEnd = prevSeg.rangeLocal[1];
        }
        if (prevSeg.rangeGenome[0] > zoomEnd && seg.rangeGenome[1] < zoomEnd) {
          cdsLocalStart = seg.rangeLocal[0];
        }
      }
    }
    prevSeg = seg;
  }
  /* Expand the local CDS coordinates so that they are not within a codon. Note
  that this does result is some weirdness; for example a segment finishes at
  (genome) position 10 but pos 10 is inside a codon (in that segment), and we've
  zoomed to pos 10, then we'll expand the local coordinates into the next
  segment to complete the codon even though the next segment may be well beyond
  the zoom bounds */
  cdsLocalStart -= (cdsLocalStart-1)%3;
  const endOverhang = cdsLocalEnd%3;
  if (endOverhang) {
    cdsLocalEnd += endOverhang===1 ? 2 : 1;
  }

  return [[cdsLocalStart, cdsLocalEnd], true];
}

export function getNucCoordinatesFromAaPos(cds, aaPos) {
  let frame;
  const nucCoordinates = [];
  const ntCodonStart = (aaPos-1)*3 + 1; /* codon triplet starts here (inclusive, 1-based) */
  const positive = cds.strand==='+';
  for (let i=0; i<cds.segments.length; i++) {
    let segment = cds.segments[i];
    if (segment.rangeLocal[1] < ntCodonStart) continue;
    frame = `frame ${segment.frame}`;
    if (positive) {
      let ntPosGenome = segment.rangeGenome[0] + (ntCodonStart - segment.rangeLocal[0]);
      while (ntPosGenome <= segment.rangeGenome[1] && nucCoordinates.length<3) {
        nucCoordinates.push(ntPosGenome++);
      }
    } else {
      let ntPosGenome = segment.rangeGenome[1] - (ntCodonStart - segment.rangeLocal[0]);
      while (ntPosGenome >= segment.rangeGenome[0] && nucCoordinates.length<3) {
        nucCoordinates.push(ntPosGenome--);
      }
    }
    /** If we were lucky and the entire codon fell into a single segment, then
     * we're done. If not, we proceed to the next segment and grab the one or
     * two nucleotides to make up the codon */
    if (nucCoordinates.length!==3) {
      /* Codon bridges 2 segments */
      segment = cds.segments[i+1];
      /* rewrite "frame x" to "frames x → y" */
      frame = frame.replace('frame', 'frames') + ` → ${segment.frame}`;
      /* sanity check the phase */
      if (segment.phase!==(3-nucCoordinates.length)) {
        console.error(`Internal Error -- phase mismatch for CDS ${cds.name} when mapping codon ${aaPos}`);
        nucCoordinates.push("Internal Error!")
        break;
      }
      /* grab the necessary nucleotides -- at most there'll be two needed */
      if (positive) {
        nucCoordinates.push(segment.rangeGenome[0]);
        if (nucCoordinates.length<3) {
          nucCoordinates.push(segment.rangeGenome[0]+1);
        }
      } else {
        nucCoordinates.push(segment.rangeGenome[1]);
        if (nucCoordinates.length<3) {
          nucCoordinates.push(segment.rangeGenome[1]-1);
        }
      }
    }
    break;
  }
  return {frame, nucCoordinates};
}

/**
 * A -> B mutations are valid unless either state is a gap
 * or unknown (N for nuc, X for AA).
 * Note that we consider mutations to/from ambiguous nucleotides
 * as valid, e.g. A100R would be a valid mutation
 */
export function validMutation(A, B, isAA) {
  const unknown = isAA ? 'X' : 'N';
  const gap = '-';
  return A !== unknown && B !== unknown && A !== gap && B !== gap;
}

/**
 * Given a nucleotide in Genome space (e.g. from `rangeGenome`) find all CDSs
 * which have a segment covering that nucleotide and return the local coordinate
 * of that position (in both nuc + aa coordinates)
 * Returns {cds: CDS; nucLocal: number; aaLocal: number}[]
 */
export function nucleotideToAaPosition(genomeMap, nucPos) {
  const matches = [];
  getCds(genomeMap).forEach((cds) => {
    for (const segment of cds.segments) {
      if (segment.rangeGenome[0] <= nucPos && segment.rangeGenome[1] >= nucPos) {
        const delta = cds.strand==='+' ?
          nucPos - segment.rangeGenome[0] :
          segment.rangeGenome[1] - nucPos;
        const nucLocal = segment.rangeLocal[0]+delta;
        const aaLocal = Math.ceil(nucLocal/3);
        matches.push({cds, nucLocal, aaLocal})
        /* Don't return here - we want to check future segments as segments can
        be overlapping */
      }
    }
  })
  return matches;
}
