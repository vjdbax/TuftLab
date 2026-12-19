import { fitOpenChainToBezierAnchors, type CurveFitOptions } from './geometry';
import { hexToRgb, perceptualColorDistSq } from './quantize';
import type { AnchorPoint, Point2D } from './types';

export interface ExtractedThinStroke {
  clusterIdx: number;
  anchors: AnchorPoint[];
  strokeWidthTracePx: number;
}

/**
 * Zhang-Suen binary thinning algorithm on a compact local grid (1 = foreground, 0 = bg).
 * Reduces 2-4px upscaled whiskers/filaments down to exact 1-pixel connected centerlines.
 */
function zhangSuenThin(mask: Uint8Array, w: number, h: number): Uint8Array {
  const img = new Uint8Array(mask);
  if (w < 3 || h < 3) return img;

  const toClear: number[] = [];
  let changed = true;
  let guard = 0;

  while (changed && guard++ < 16) {
    changed = false;
    for (let step = 0; step < 2; step++) {
      toClear.length = 0;
      for (let y = 1; y < h - 1; y++) {
        const row = y * w;
        for (let x = 1; x < w - 1; x++) {
          const idx = row + x;
          if (img[idx] === 0) continue;

          const p2 = img[idx - w];
          const p3 = img[idx - w + 1];
          const p4 = img[idx + 1];
          const p5 = img[idx + w + 1];
          const p6 = img[idx + w];
          const p7 = img[idx + w - 1];
          const p8 = img[idx - 1];
          const p9 = img[idx - w - 1];

          const neighbors = p2 + p3 + p4 + p5 + p6 + p7 + p8 + p9;
          if (neighbors < 2 || neighbors > 6) continue;

          let transitions = 0;
          if (p2 === 0 && p3 === 1) transitions++;
          if (p3 === 0 && p4 === 1) transitions++;
          if (p4 === 0 && p5 === 1) transitions++;
          if (p5 === 0 && p6 === 1) transitions++;
          if (p6 === 0 && p7 === 1) transitions++;
          if (p7 === 0 && p8 === 1) transitions++;
          if (p8 === 0 && p9 === 1) transitions++;
          if (p9 === 0 && p2 === 1) transitions++;
          if (transitions !== 1) continue;

          if (step === 0) {
            if (p2 * p4 * p6 !== 0) continue;
            if (p4 * p6 * p8 !== 0) continue;
          } else {
            if (p2 * p4 * p8 !== 0) continue;
            if (p2 * p6 * p8 !== 0) continue;
          }

          toClear.push(idx);
        }
      }

      if (toClear.length > 0) {
        changed = true;
        for (let i = 0; i < toClear.length; i++) {
          img[toClear[i]] = 0;
        }
      }
    }
  }

  return img;
}

const NB8_DX = [1, 1, 0, -1, -1, -1, 0, 1];
const NB8_DY = [0, 1, 1, 1, 0, -1, -1, -1];

/**
 * Traces 8-connected skeleton pixels into open polylines (with pixel-center coords).
 */
function traceSkeletonPolylines(
  skel: Uint8Array,
  w: number,
  h: number,
  offsetX: number,
  offsetY: number
): Point2D[][] {
  const total = w * h;
  const activeIndices: number[] = [];
  const deg = new Uint8Array(total);

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = y * w + x;
      if (skel[idx] === 0) continue;
      activeIndices.push(idx);
      let d = 0;
      for (let k = 0; k < 8; k++) {
        const nx = x + NB8_DX[k];
        const ny = y + NB8_DY[k];
        if (nx >= 0 && nx < w && ny >= 0 && ny < h && skel[ny * w + nx] === 1) {
          d++;
        }
      }
      deg[idx] = d;
    }
  }

  if (activeIndices.length === 0) return [];

  const visitedEdge = new Set<number>();
  const edgeKey = (a: number, b: number) =>
    a < b ? a * total + b : b * total + a;

  const polylines: Point2D[][] = [];

  const walkChain = (startIdx: number, firstNb: number) => {
    const chain: Point2D[] = [
      {
        x: (startIdx % w) + offsetX + 0.5,
        y: Math.floor(startIdx / w) + offsetY + 0.5,
      },
    ];

    let prevIdx = startIdx;
    let currIdx = firstNb;
    visitedEdge.add(edgeKey(prevIdx, currIdx));

    let guard = activeIndices.length + 4;
    while (guard-- > 0) {
      const cx = currIdx % w;
      const cy = Math.floor(currIdx / w);
      chain.push({ x: cx + offsetX + 0.5, y: cy + offsetY + 0.5 });

      if (deg[currIdx] !== 2) break;

      let nextIdx = -1;
      for (let k = 0; k < 8; k++) {
        const nx = cx + NB8_DX[k];
        const ny = cy + NB8_DY[k];
        if (nx < 0 || nx >= w || ny < 0 || ny >= h) continue;
        const nIdx = ny * w + nx;
        if (skel[nIdx] === 0 || nIdx === prevIdx) continue;
        if (!visitedEdge.has(edgeKey(currIdx, nIdx))) {
          nextIdx = nIdx;
          break;
        }
      }
      if (nextIdx === -1) break;
      visitedEdge.add(edgeKey(currIdx, nextIdx));
      prevIdx = currIdx;
      currIdx = nextIdx;
      if (currIdx === startIdx) break;
    }

    if (chain.length >= 2) {
      polylines.push(chain);
    }
  };

  // Start from endpoints & branch junctions (degree != 2)
  for (const idx of activeIndices) {
    if (deg[idx] === 2) continue;
    const x = idx % w;
    const y = Math.floor(idx / w);
    for (let k = 0; k < 8; k++) {
      const nx = x + NB8_DX[k];
      const ny = y + NB8_DY[k];
      if (nx < 0 || nx >= w || ny < 0 || ny >= h) continue;
      const nIdx = ny * w + nx;
      if (skel[nIdx] === 1 && !visitedEdge.has(edgeKey(idx, nIdx))) {
        walkChain(idx, nIdx);
      }
    }
  }

  // Fallback for closed degree-2 thin loops
  for (const idx of activeIndices) {
    const x = idx % w;
    const y = Math.floor(idx / w);
    for (let k = 0; k < 8; k++) {
      const nx = x + NB8_DX[k];
      const ny = y + NB8_DY[k];
      if (nx < 0 || nx >= w || ny < 0 || ny >= h) continue;
      const nIdx = ny * w + nx;
      if (skel[nIdx] === 1 && !visitedEdge.has(edgeKey(idx, nIdx))) {
        walkChain(idx, nIdx);
      }
    }
  }

  return polylines;
}

/**
 * Merges broken collinear whisker/hair fragments that lie close to each other
 * (e.g. a thin dashed whisker separated by 1-2 quantized pixels).
 */
function bridgeNearbyPolylines(
  chains: Point2D[][],
  maxGap: number
): Point2D[][] {
  if (chains.length <= 1) return chains;
  const working = chains.map((c) => [...c]);

  const endTangent = (pts: Point2D[], atEnd: boolean): Point2D => {
    const n = pts.length;
    if (n < 2) return { x: 1, y: 0 };
    const i0 = atEnd ? Math.max(0, n - 4) : 0;
    const i1 = atEnd ? n - 1 : Math.min(n - 1, 3);
    const dx = pts[i1].x - pts[i0].x;
    const dy = pts[i1].y - pts[i0].y;
    const len = Math.hypot(dx, dy) || 1;
    return atEnd ? { x: dx / len, y: dy / len } : { x: -dx / len, y: -dy / len };
  };

  let mergedAny = true;
  while (mergedAny) {
    mergedAny = false;
    for (let i = 0; i < working.length && !mergedAny; i++) {
      for (let j = i + 1; j < working.length && !mergedAny; j++) {
        const a = working[i];
        const b = working[j];
        const endsA = [
          { pt: a[0], atEnd: false },
          { pt: a[a.length - 1], atEnd: true },
        ];
        const endsB = [
          { pt: b[0], atEnd: false },
          { pt: b[b.length - 1], atEnd: true },
        ];

        for (const ea of endsA) {
          for (const eb of endsB) {
            const dx = eb.pt.x - ea.pt.x;
            const dy = eb.pt.y - ea.pt.y;
            const dist = Math.hypot(dx, dy);
            if (dist > maxGap || dist < 1e-4) continue;

            const dirX = dx / dist;
            const dirY = dy / dist;
            const ta = endTangent(a, ea.atEnd);
            const tb = endTangent(b, eb.atEnd);
            const alignA = ta.x * dirX + ta.y * dirY;
            const alignB = -(tb.x * dirX + tb.y * dirY);

            if (alignA >= 0.65 && alignB >= 0.65) {
              const first = ea.atEnd ? a : [...a].reverse();
              const second = eb.atEnd ? [...b].reverse() : b;
              working[i] = first.concat(second);
              working.splice(j, 1);
              mergedAny = true;
              break;
            }
          }
          if (mergedAny) break;
        }
      }
    }
  }

  return working;
}

/**
 * Hybrid Thin-Detail Pass:
 * Detects thin, elongated, high-contrast filament components (e.g. panther whiskers
 * or fine eyelashes that vanish at detailThreshold = 10px²), extracts their skeleton
 * centerlines, bridges tiny pixel breaks, fits Bezier stroke curves, and removes those
 * pixels from the fill label map so they render cleanly as crisp strokes instead of blobs.
 */
export function extractThinDetailStrokes(
  labels: Int16Array,
  width: number,
  height: number,
  palette: string[],
  scaleFactor: number,
  detailThreshold1x: number,
  curveOptions: CurveFitOptions,
  sensitivity = 60
): { cleanedLabels: Int16Array; strokes: ExtractedThinStroke[] } {
  const outLabels = new Int16Array(labels);
  const total = width * height;
  if (width < 6 || height < 6 || palette.length < 2) {
    return { cleanedLabels: outLabels, strokes: [] };
  }

  const sensNorm = Math.max(0, Math.min(100, sensitivity)) / 100;
  const paletteRgb = palette.map((hex) => hexToRgb(hex));
  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);
  const compIndices: number[] = [];

  interface ThinClusterMask {
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
    pixels: number[];
    widthSum: number;
    widthCount: number;
  }

  const perCluster = new Map<number, ThinClusterMask>();
  const minContrastDist = 86 - sensNorm * 42; // 86 @ 0%, ~61 @ 60%, 44 @ 100%
  const minContrastSq = minContrastDist * minContrastDist;
  const maxThinWidthPx = (1.5 + sensNorm * 0.72) * scaleFactor;
  const minSpanPx = Math.max(4.5, (6.5 - sensNorm * 2.2) * scaleFactor);
  const maxElongatedArea = Math.max(
    detailThreshold1x * (2.5 + sensNorm * 1.1) * scaleFactor * scaleFactor,
    28 * scaleFactor * scaleFactor
  );

  for (let start = 0; start < total; start++) {
    if (visited[start]) continue;
    const label = outLabels[start];
    if (label < 0) {
      visited[start] = 1;
      continue;
    }

    let head = 0;
    let tail = 0;
    queue[tail++] = start;
    visited[start] = 1;
    compIndices.length = 0;

    let minX = width;
    let maxX = -1;
    let minY = height;
    let maxY = -1;
    let boundaryEdges = 0;
    let maxContrastSq = 0;
    const selfRgb = paletteRgb[label];

    while (head < tail) {
      const idx = queue[head++];
      compIndices.push(idx);
      const x = idx % width;
      const y = (idx - x) / width;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;

      const checkNb = (nx: number, ny: number) => {
        if (nx < 0 || nx >= width || ny < 0 || ny >= height) {
          boundaryEdges++;
          return;
        }
        const nIdx = ny * width + nx;
        const nbLabel = outLabels[nIdx];
        if (nbLabel === label) {
          if (!visited[nIdx]) {
            visited[nIdx] = 1;
            queue[tail++] = nIdx;
          }
        } else {
          boundaryEdges++;
          if (nbLabel >= 0 && selfRgb) {
            const nbRgb = paletteRgb[nbLabel];
            const dSq = perceptualColorDistSq(
              selfRgb.r,
              selfRgb.g,
              selfRgb.b,
              nbRgb.r,
              nbRgb.g,
              nbRgb.b,
              55
            );
            if (dSq > maxContrastSq) maxContrastSq = dSq;
          } else {
            // Contrast against transparent outer background
            maxContrastSq = Math.max(maxContrastSq, 100 * 100);
          }
        }
      };

      checkNb(x - 1, y);
      checkNb(x + 1, y);
      checkNb(x, y - 1);
      checkNb(x, y + 1);
    }

    const area = compIndices.length;
    const span = Math.hypot(maxX - minX + 1, maxY - minY + 1);
    const estWidth = (2 * area) / Math.max(1, boundaryEdges);

    // Must be thin filament + elongated + high contrast (so fur speckle dust is NOT turned into strokes)
    const isThinElongated =
      area >= Math.max(4, 3 * scaleFactor) &&
      area <= maxElongatedArea &&
      span >= minSpanPx &&
      estWidth <= maxThinWidthPx &&
      (span * span) / Math.max(1, area) >= 4.2 &&
      maxContrastSq >= minContrastSq;

    if (!isThinElongated) continue;

    let entry = perCluster.get(label);
    if (!entry) {
      entry = {
        minX,
        minY,
        maxX,
        maxY,
        pixels: [],
        widthSum: 0,
        widthCount: 0,
      };
      perCluster.set(label, entry);
    }
    entry.minX = Math.min(entry.minX, minX);
    entry.minY = Math.min(entry.minY, minY);
    entry.maxX = Math.max(entry.maxX, maxX);
    entry.maxY = Math.max(entry.maxY, maxY);
    entry.widthSum += estWidth;
    entry.widthCount += 1;
    for (let k = 0; k < compIndices.length; k++) {
      entry.pixels.push(compIndices[k]);
    }
  }

  const strokes: ExtractedThinStroke[] = [];
  const strokeCurveOpts: CurveFitOptions = {
    ...curveOptions,
    curveMode: curveOptions.curveMode === 'poly' ? 'poly' : 'smooth',
    smoothing: Math.max(65, curveOptions.smoothing),
  };

  for (const [clusterIdx, entry] of perCluster.entries()) {
    const pad = 2;
    const x0 = Math.max(0, entry.minX - pad);
    const y0 = Math.max(0, entry.minY - pad);
    const x1 = Math.min(width - 1, entry.maxX + pad);
    const y1 = Math.min(height - 1, entry.maxY + pad);
    const bw = x1 - x0 + 1;
    const bh = y1 - y0 + 1;

    const localMask = new Uint8Array(bw * bh);
    for (let k = 0; k < entry.pixels.length; k++) {
      const idx = entry.pixels[k];
      const px = idx % width;
      const py = (idx - px) / width;
      localMask[(py - y0) * bw + (px - x0)] = 1;
    }

    const skel = zhangSuenThin(localMask, bw, bh);
    const rawChains = traceSkeletonPolylines(skel, bw, bh, x0, y0);
    const bridgeGap = (3.2 + sensNorm * 2.4) * scaleFactor;
    const bridged = bridgeNearbyPolylines(rawChains, bridgeGap);

    const avgWidth = entry.widthSum / Math.max(1, entry.widthCount);
    const strokeWidthTracePx = Math.max(0.85 * scaleFactor, Math.min(2.2 * scaleFactor, avgWidth * 0.92));

    let emittedAny = false;
    for (const chain of bridged) {
      if (chain.length < 2) continue;
      let len = 0;
      for (let i = 1; i < chain.length; i++) {
        len += Math.hypot(chain[i].x - chain[i - 1].x, chain[i].y - chain[i - 1].y);
      }
      if (len < Math.max(4.5, (7.0 - sensNorm * 2.5) * scaleFactor)) {
        continue;
      }

      const anchors = fitOpenChainToBezierAnchors(chain, strokeCurveOpts);
      if (anchors.length >= 2) {
        strokes.push({
          clusterIdx,
          anchors,
          strokeWidthTracePx,
        });
        emittedAny = true;
      }
    }

    // Dissolve extracted thin filament pixels into adjacent fill colors so they don't also leave jagged blobs
    if (emittedAny) {
      const thinSet = new Set(entry.pixels);
      for (let pass = 0; pass < 3; pass++) {
        let changed = false;
        for (const idx of entry.pixels) {
          if (outLabels[idx] !== clusterIdx) continue;
          const x = idx % width;
          const y = (idx - x) / width;
          const counts = new Map<number, number>();
          const nbs = [
            x > 0 ? idx - 1 : -1,
            x + 1 < width ? idx + 1 : -1,
            y > 0 ? idx - width : -1,
            y + 1 < height ? idx + width : -1,
          ];
          for (const nIdx of nbs) {
            if (nIdx < 0) continue;
            if (thinSet.has(nIdx) && outLabels[nIdx] === clusterIdx) continue;
            const nbL = outLabels[nIdx];
            if (nbL >= 0 && nbL !== clusterIdx) {
              counts.set(nbL, (counts.get(nbL) ?? 0) + 1);
            }
          }
          let bestNb = -2;
          let bestCnt = 0;
          for (const [nbL, cnt] of counts.entries()) {
            if (cnt > bestCnt) {
              bestCnt = cnt;
              bestNb = nbL;
            }
          }
          if (bestNb >= 0) {
            outLabels[idx] = bestNb;
            changed = true;
          }
        }
        if (!changed) break;
      }
      // Any remaining isolated thin pixel surrounded purely by background becomes background
      for (const idx of entry.pixels) {
        if (outLabels[idx] === clusterIdx) {
          outLabels[idx] = -1;
        }
      }
    }
  }

  return { cleanedLabels: outLabels, strokes };
}
