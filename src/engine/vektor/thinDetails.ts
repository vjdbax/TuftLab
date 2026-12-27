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
 *
 * Greedy semantics are preserved exactly: at every step the first valid pair in
 * the current chain order (i < j) is merged with the first valid end
 * combination (a.start/a.end × b.start/b.end), and the merged chain stays at
 * position i. Because merging only removes chain j (j > i) and keeps the
 * relative order of all remaining chains, "current chain order" is always the
 * original index order among alive chains. A binary heap ordered by (i, j)
 * yields the same next pair as the original nested scan.
 *
 * Only the geometry of the merged chain i changes, so candidate relations are
 * recomputed locally: endpoints of alive chains live in a uniform grid with
 * cell size slightly larger than maxGap (any endpoint within maxGap lies in
 * the 3×3 cell neighbourhood), and only pairs touching chain i are revalidated
 * after a merge.
 */
export function bridgeNearbyPolylines(
  chains: Point2D[][],
  maxGap: number
): Point2D[][] {
  if (chains.length <= 1) return chains;
  const working = chains.map((c) => [...c]);
  if (maxGap < 1e-4) return working;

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

  /** First valid end combination for (a, b) in the original scan order. */
  const findBridgeCombo = (
    a: Point2D[],
    b: Point2D[],
    gap: number
  ): { aAtEnd: boolean; bAtEnd: boolean } | null => {
    for (let aEnd = 0; aEnd < 2; aEnd++) {
      const pa = aEnd === 1 ? a[a.length - 1] : a[0];
      if (!pa) continue;
      const ta = endTangent(a, aEnd === 1);
      for (let bEnd = 0; bEnd < 2; bEnd++) {
        const pb = bEnd === 1 ? b[b.length - 1] : b[0];
        if (!pb) continue;
        const dx = pb.x - pa.x;
        const dy = pb.y - pa.y;
        const dist = Math.hypot(dx, dy);
        if (dist > gap || dist < 1e-4) continue;

        const dirX = dx / dist;
        const dirY = dy / dist;
        const tb = endTangent(b, bEnd === 1);
        const alignA = ta.x * dirX + ta.y * dirY;
        const alignB = -(tb.x * dirX + tb.y * dirY);

        if (alignA >= 0.65 && alignB >= 0.65) {
          return { aAtEnd: aEnd === 1, bAtEnd: bEnd === 1 };
        }
      }
    }
    return null;
  };

  const count = working.length;
  const alive = new Uint8Array(count).fill(1);
  const version = new Int32Array(count);
  const adjacency: Set<number>[] = Array.from({ length: count }, () => new Set<number>());

  /* Cell slightly larger than maxGap so any pair within maxGap is guaranteed
     to fall into the same or an adjacent cell (3×3 neighbourhood). */
  const cellSize = Math.max(maxGap * (1 + 1e-9), 1e-6);
  const cells = new Map<string, Set<number>>();
  const endpointKey = new Array<string>(count * 2).fill('');
  const cellKey = (x: number, y: number): string =>
    `${Math.floor(x / cellSize)},${Math.floor(y / cellSize)}`;

  const insertEndpoint = (id: number, x: number, y: number): void => {
    const key = cellKey(x, y);
    endpointKey[id] = key;
    let bucket = cells.get(key);
    if (!bucket) {
      bucket = new Set<number>();
      cells.set(key, bucket);
    }
    bucket.add(id);
  };

  const removeEndpoint = (id: number): void => {
    const key = endpointKey[id];
    if (!key) return;
    const bucket = cells.get(key);
    if (bucket) {
      bucket.delete(id);
      if (bucket.size === 0) cells.delete(key);
    }
    endpointKey[id] = '';
  };

  const addChainEndpoints = (chain: number): void => {
    const pts = working[chain];
    if (pts.length === 0) return;
    insertEndpoint(chain * 2, pts[0].x, pts[0].y);
    insertEndpoint(chain * 2 + 1, pts[pts.length - 1].x, pts[pts.length - 1].y);
  };

  const removeChainEndpoints = (chain: number): void => {
    removeEndpoint(chain * 2);
    removeEndpoint(chain * 2 + 1);
  };

  /** Calls visit(other) once for every alive chain with an endpoint near chain's ends. */
  const visitNeighborChains = (chain: number, visit: (other: number) => void): void => {
    const pts = working[chain];
    if (pts.length === 0) return;
    const seen = new Set<number>();
    for (let end = 0; end < 2; end++) {
      const pt = end === 1 ? pts[pts.length - 1] : pts[0];
      const cx = Math.floor(pt.x / cellSize);
      const cy = Math.floor(pt.y / cellSize);
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const bucket = cells.get(`${cx + dx},${cy + dy}`);
          if (!bucket) continue;
          for (const endpointId of bucket) {
            const other = endpointId >> 1;
            if (other === chain || alive[other] === 0 || seen.has(other)) continue;
            seen.add(other);
            visit(other);
          }
        }
      }
    }
  };

  interface PendingPair {
    lo: number;
    hi: number;
    loVersion: number;
    hiVersion: number;
  }
  const heap: PendingPair[] = [];
  const pairBefore = (a: PendingPair, b: PendingPair): boolean =>
    a.lo !== b.lo ? a.lo < b.lo : a.hi < b.hi;

  const heapPush = (item: PendingPair): void => {
    heap.push(item);
    let idx = heap.length - 1;
    while (idx > 0) {
      const parent = (idx - 1) >> 1;
      if (!pairBefore(heap[idx], heap[parent])) break;
      const tmp = heap[parent];
      heap[parent] = heap[idx];
      heap[idx] = tmp;
      idx = parent;
    }
  };

  const heapPop = (): PendingPair => {
    const top = heap[0];
    const last = heap.pop()!;
    if (heap.length > 0) {
      heap[0] = last;
      let idx = 0;
      for (;;) {
        const left = idx * 2 + 1;
        const right = left + 1;
        let smallest = idx;
        if (left < heap.length && pairBefore(heap[left], heap[smallest])) smallest = left;
        if (right < heap.length && pairBefore(heap[right], heap[smallest])) smallest = right;
        if (smallest === idx) break;
        const tmp = heap[idx];
        heap[idx] = heap[smallest];
        heap[smallest] = tmp;
        idx = smallest;
      }
    }
    return top;
  };

  const addPair = (a: number, b: number): void => {
    if (adjacency[a].has(b)) return;
    adjacency[a].add(b);
    adjacency[b].add(a);
    const lo = Math.min(a, b);
    const hi = Math.max(a, b);
    heapPush({ lo, hi, loVersion: version[lo], hiVersion: version[hi] });
  };

  for (let i = 0; i < count; i++) addChainEndpoints(i);
  for (let i = 0; i < count; i++) {
    visitNeighborChains(i, (other) => {
      if (other <= i) return;
      if (findBridgeCombo(working[i], working[other], maxGap) !== null) addPair(i, other);
    });
  }

  while (heap.length > 0) {
    const pending = heapPop();
    const i = pending.lo;
    const j = pending.hi;
    if (alive[i] === 0 || alive[j] === 0) continue;
    if (version[i] !== pending.loVersion || version[j] !== pending.hiVersion) continue;
    if (!adjacency[i].has(j)) continue;

    const combo = findBridgeCombo(working[i], working[j], maxGap);
    if (!combo) {
      adjacency[i].delete(j);
      adjacency[j].delete(i);
      continue;
    }

    const a = working[i];
    const b = working[j];
    const eaEnd = combo.aAtEnd;
    const ebEnd = combo.bAtEnd;
    const first = eaEnd ? a : [...a].reverse();
    const second = ebEnd ? [...b].reverse() : b;
    const merged = first.concat(second);

    for (const other of adjacency[i]) adjacency[other].delete(i);
    adjacency[i].clear();
    for (const other of adjacency[j]) adjacency[other].delete(j);
    adjacency[j].clear();
    removeChainEndpoints(i);
    removeChainEndpoints(j);

    working[i] = merged;
    alive[j] = 0;
    version[i]++;
    version[j]++;
    addChainEndpoints(i);

    /* Only chain i changed geometry: refresh relations in its local neighbourhood. */
    visitNeighborChains(i, (other) => {
      if (adjacency[i].has(other)) return;
      if (findBridgeCombo(working[i], working[other], maxGap) !== null) {
        addPair(i, other);
      }
    });
  }

  const result: Point2D[][] = [];
  for (let i = 0; i < count; i++) {
    if (alive[i] === 1) result.push(working[i]);
  }
  return result;
}

export interface ThinDetailDiagnostics {
  candidates: number;
  rawChains: number;
  bridgedChains: number;
  emittedChains: number;
  rejectedChains: number;
  strokeLengths: number[];
  strokeWidths: number[];
  microChains: number;
  microGenuine: number;
  microArtifacts: number;
  skeletonMs: number;
  bridgingMs: number;
  classificationMs: number;
  fitMs: number;
}

interface CandidateComponent {
  label: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  area: number;
  span: number;
  estWidth: number;
  maxContrastSq: number;
  pixels: number[];
}

function polylineLength(points: Point2D[]): number {
  let len = 0;
  for (let i = 1; i < points.length; i++) {
    len += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
  }
  return len;
}

/** Расстояние от точки до отрезка ab (px). */
function pointToSegmentDistance(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  if (len2 <= 1e-12) return Math.hypot(px - ax, py - ay);
  let t = ((px - ax) * dx + (py - ay) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/** Расстояние от точки до ломаной (минимальное по его сегментам). */
function pointToPolylineDistance(px: number, py: number, chain: Point2D[]): number {
  if (chain.length === 0) return Infinity;
  if (chain.length === 1) return Math.hypot(px - chain[0].x, py - chain[0].y);
  let min = Infinity;
  for (let i = 1; i < chain.length; i++) {
    const d = pointToSegmentDistance(
      px,
      py,
      chain[i - 1].x,
      chain[i - 1].y,
      chain[i].x,
      chain[i].y
    );
    if (d < min) min = d;
  }
  return min;
}

/** Ближайшая точка ломаной, расстояние и касательная сегмента (TASK 016.2). */
function nearestPointOnPolyline(
  px: number,
  py: number,
  chain: Point2D[]
): { dist: number; x: number; y: number; tx: number; ty: number } {
  if (chain.length === 0) return { dist: Infinity, x: px, y: py, tx: 0, ty: 0 };
  if (chain.length === 1) {
    return {
      dist: Math.hypot(px - chain[0].x, py - chain[0].y),
      x: chain[0].x,
      y: chain[0].y,
      tx: 0,
      ty: 0,
    };
  }
  let bestDist = Infinity;
  let bx = chain[0].x;
  let by = chain[0].y;
  let btx = 0;
  let bty = 0;
  for (let i = 1; i < chain.length; i++) {
    const ax = chain[i - 1].x;
    const ay = chain[i - 1].y;
    const cx = chain[i].x;
    const cy = chain[i].y;
    const dx = cx - ax;
    const dy = cy - ay;
    const len2 = dx * dx + dy * dy;
    const len = Math.sqrt(len2);
    let t = len2 > 1e-12 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
    t = Math.max(0, Math.min(1, t));
    const nx = ax + t * dx;
    const ny = ay + t * dy;
    const d = Math.hypot(px - nx, py - ny);
    if (d < bestDist) {
      bestDist = d;
      bx = nx;
      by = ny;
      btx = len > 1e-12 ? dx / len : 0;
      bty = len > 1e-12 ? dy / len : 0;
    }
  }
  return { dist: bestDist, x: bx, y: by, tx: btx, ty: bty };
}

/**
 * Локальная полуширина компонента в точке скелета (расстояние до границы
 * компонента по 16 лучам, min). Для 1px линии ~0.75 px, для толстой линии —
 * половина толщины. Используется для отличия настоящих коротких ответвлений
 * от микроветвей-артефактов утолщения (TASK 016.2).
 */
function estimateLocalHalfWidth(
  px: number,
  py: number,
  componentSet: Set<number>,
  width: number,
  height: number,
  maxR = 8
): number {
  let minDist = maxR;
  for (let k = 0; k < 16; k++) {
    const ang = (k * Math.PI) / 8;
    const dx = Math.cos(ang);
    const dy = Math.sin(ang);
    let d = 0.25;
    for (; d <= maxR; d += 0.25) {
      const ix = Math.floor(px + dx * d);
      const iy = Math.floor(py + dy * d);
      if (ix < 0 || ix >= width || iy < 0 || iy >= height || !componentSet.has(iy * width + ix)) {
        break;
      }
    }
    if (d < minDist) minDist = d;
  }
  return Math.min(maxR, minDist);
}

/**
 * Устойчивое направление наружу от терминального конца принятой цепочки
 * (TASK 016.4). Используется линейная аппроксимация (PCA) по окну из
 * нескольких точек у конца, чтобы последний пиксельный сегмент скелета,
 * «загнувшийся» в сторону ветви, не искажал касательную продолжения.
 */
function terminalOutwardDirection(
  chain: Point2D[],
  atStart: boolean,
  windowPoints: number
): { x: number; y: number } | null {
  const n = chain.length;
  if (n < 2) return null;
  const k = Math.min(n, Math.max(4, windowPoints));
  const points = atStart ? chain.slice(0, k) : chain.slice(n - k);
  let mx = 0;
  let my = 0;
  for (const p of points) {
    mx += p.x;
    my += p.y;
  }
  mx /= points.length;
  my /= points.length;
  let covXX = 0;
  let covXY = 0;
  let covYY = 0;
  for (const p of points) {
    const dx = p.x - mx;
    const dy = p.y - my;
    covXX += dx * dx;
    covXY += dx * dy;
    covYY += dy * dy;
  }
  let dx = 0;
  let dy = 0;
  if (covXX + covYY > 1e-6) {
    const angle = 0.5 * Math.atan2(2 * covXY, covXX - covYY);
    dx = Math.cos(angle);
    dy = Math.sin(angle);
  }
  const ep = atStart ? chain[0] : chain[n - 1];
  const epPrev = atStart ? chain[1] : chain[n - 2];
  // Ориентируем ось наружу (от внутренней части цепочки к терминальному концу).
  const vx = ep.x - mx;
  const vy = ep.y - my;
  if (dx * vx + dy * vy < 0) {
    dx = -dx;
    dy = -dy;
  }
  if (Math.hypot(dx, dy) < 0.5) {
    dx = ep.x - epPrev.x;
    dy = ep.y - epPrev.y;
  }
  const len = Math.hypot(dx, dy);
  if (len < 1e-6) return null;
  return { x: dx / len, y: dy / len };
}

interface ChainShape {
  straightness: number;
  maxDeviationRatio: number;
  maxTurn: number;
}

/**
 * Геометрия цепочки: прямолинейность (хорда/длина), максимальное отклонение
 * от хорды и максимальный угол поворота после равномерного пересемплирования
 * по длине дуги. Пересемплирование убирает лестничный шум пиксельной сетки,
 * поэтому плавная кривая сохраняет малый maxTurn, а изломанный/зигзагообразный
 * фрагмент — большой.
 */
function computeChainShape(chain: Point2D[], resampleStep: number): ChainShape {
  const n = chain.length;
  if (n < 2) return { straightness: 0, maxDeviationRatio: 0, maxTurn: 0 };
  const len = polylineLength(chain);
  const chord = Math.hypot(chain[n - 1].x - chain[0].x, chain[n - 1].y - chain[0].y);
  let maxDev = 0;
  if (chord > 1e-6) {
    const dx = (chain[n - 1].x - chain[0].x) / chord;
    const dy = (chain[n - 1].y - chain[0].y) / chord;
    for (let i = 1; i < n - 1; i++) {
      const px = chain[i].x - chain[0].x;
      const py = chain[i].y - chain[0].y;
      const dev = Math.abs(px * dy - py * dx);
      if (dev > maxDev) maxDev = dev;
    }
  }

  const resampled: Point2D[] = [chain[0]];
  let acc = 0;
  let target = resampleStep;
  let prev = chain[0];
  for (let i = 1; i < n; i++) {
    const cur = chain[i];
    const seg = Math.hypot(cur.x - prev.x, cur.y - prev.y);
    while (acc + seg >= target && seg > 1e-12) {
      const t = (target - acc) / seg;
      resampled.push({ x: prev.x + (cur.x - prev.x) * t, y: prev.y + (cur.y - prev.y) * t });
      target += resampleStep;
    }
    acc += seg;
    prev = cur;
  }
  const last = chain[n - 1];
  const lastResampled = resampled[resampled.length - 1];
  if (Math.hypot(last.x - lastResampled.x, last.y - lastResampled.y) > resampleStep * 0.25) {
    resampled.push(last);
  }

  let maxTurn = 0;
  for (let i = 1; i < resampled.length - 1; i++) {
    const ax = resampled[i].x - resampled[i - 1].x;
    const ay = resampled[i].y - resampled[i - 1].y;
    const bx = resampled[i + 1].x - resampled[i].x;
    const by = resampled[i + 1].y - resampled[i].y;
    const la = Math.hypot(ax, ay);
    const lb = Math.hypot(bx, by);
    if (la < 1e-6 || lb < 1e-6) continue;
    const cos = Math.max(-1, Math.min(1, (ax * bx + ay * by) / (la * lb)));
    const ang = Math.acos(cos);
    if (ang > maxTurn) maxTurn = ang;
  }

  return {
    straightness: len > 0 ? chord / len : 0,
    maxDeviationRatio: len > 0 ? maxDev / len : 0,
    maxTurn,
  };
}

/**
 * Доля точек скелета, где цвет контура контрастирует с фоном С ОБЕИХ сторон
 * (TASK 016). Сторона определяется по нормали к локальной касательной;
 * первый пиксель, отличный от метки штриха, считается фоном стороны.
 * Участок границы цветовых областей обычно имеет разные/слабые цвета
 * окружения хотя бы с одной стороны, настоящая тонкая линия — контрастна
 * с обеих сторон.
 */
function chainBothSideContrastRatio(
  chain: Point2D[],
  selfLabel: number,
  labels: Int16Array,
  width: number,
  height: number,
  paletteRgb: { r: number; g: number; b: number }[],
  minContrastSq: number,
  scaleFactor: number
): number {
  const n = chain.length;
  if (n < 3) return 0;
  const selfRgb = paletteRgb[selfLabel];
  const offsets = [0.75 * scaleFactor, 1.25 * scaleFactor, 1.75 * scaleFactor];
  const fallback = 2.0 * scaleFactor;
  let samples = 0;
  let bothContrast = 0;

  const sideLabelAt = (px: number, py: number): number => {
    const ix = Math.round(px);
    const iy = Math.round(py);
    if (ix < 0 || ix >= width || iy < 0 || iy >= height) return -1;
    return labels[iy * width + ix];
  };

  for (let i = 1; i < n - 1; i++) {
    const i0 = Math.max(0, i - 2);
    const i1 = Math.min(n - 1, i + 2);
    const tx = chain[i1].x - chain[i0].x;
    const ty = chain[i1].y - chain[i0].y;
    const tl = Math.hypot(tx, ty);
    if (tl < 1e-6) continue;
    const nx = -ty / tl;
    const ny = tx / tl;

    const sideLabel = (sign: number): number => {
      for (const d of offsets) {
        const l = sideLabelAt(chain[i].x + sign * nx * d, chain[i].y + sign * ny * d);
        if (l !== selfLabel) return l;
      }
      return sideLabelAt(chain[i].x + sign * nx * fallback, chain[i].y + sign * ny * fallback);
    };

    const l1 = sideLabel(1);
    const l2 = sideLabel(-1);
    samples++;
    if (l1 === selfLabel || l2 === selfLabel) continue;

    const contrasts = (l: number): boolean => {
      if (l < 0) return true; // внешний/прозрачный фон
      const rgb = paletteRgb[l];
      if (!selfRgb || !rgb) return false;
      return (
        perceptualColorDistSq(selfRgb.r, selfRgb.g, selfRgb.b, rgb.r, rgb.g, rgb.b, 55) >= minContrastSq
      );
    };
    if (contrasts(l1) && contrasts(l2)) bothContrast++;
  }
  return samples > 0 ? bothContrast / samples : 0;
}

/**
 * Hybrid Thin-Detail Pass (TASK 016):
 * Detects thin, elongated, high-contrast filament components (e.g. panther whiskers
 * or fine eyelashes that vanish at detailThreshold = 10px²), extracts their skeleton
 * centerlines, bridges tiny pixel breaks, fits Bezier stroke curves, and removes those
 * pixels from the fill label map so they render cleanly as crisp strokes instead of blobs.
 *
 * Классификация TASK 016:
 *  - компоненты обрабатываются независимо (skeleton по bbox компонента + padding),
 *    поэтому владелец каждой цепочки известен;
 *  - перед bridging отбрасываются короткие шумовые фрагменты скелета;
 *  - цепочка принимается только при достаточной длине, контрасте с обеих сторон,
 *    плавности (maxTurn после пересемплирования) и в плотной текстурной
 *    окрестности — только если она длинная;
 *  - в cleanedLabels растворяются пиксели только принятых компонентов;
 *    отклонённые компоненты (веснушки, точки, шум, фрагменты) остаются в заливке.
 */
export function extractThinDetailStrokes(
  labels: Int16Array,
  width: number,
  height: number,
  palette: string[],
  scaleFactor: number,
  detailThreshold1x: number,
  curveOptions: CurveFitOptions,
  sensitivity = 60,
  statsOut?: ThinDetailDiagnostics
): { cleanedLabels: Int16Array; strokes: ExtractedThinStroke[] } {
  const outLabels = new Int16Array(labels);
  const total = width * height;
  if (statsOut) {
    statsOut.candidates = 0;
    statsOut.rawChains = 0;
    statsOut.bridgedChains = 0;
    statsOut.emittedChains = 0;
    statsOut.rejectedChains = 0;
    statsOut.strokeLengths = [];
    statsOut.strokeWidths = [];
    statsOut.microChains = 0;
    statsOut.microGenuine = 0;
    statsOut.microArtifacts = 0;
    statsOut.skeletonMs = 0;
    statsOut.bridgingMs = 0;
    statsOut.classificationMs = 0;
    statsOut.fitMs = 0;
  }
  if (width < 6 || height < 6 || palette.length < 2) {
    return { cleanedLabels: outLabels, strokes: [] };
  }

  const sensNorm = Math.max(0, Math.min(100, sensitivity)) / 100;
  const paletteRgb = palette.map((hex) => hexToRgb(hex));
  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);
  const compIndices: number[] = [];

  const minContrastDist = 86 - sensNorm * 42; // 86 @ 0%, ~61 @ 60%, 44 @ 100%
  const minContrastSq = minContrastDist * minContrastDist;
  const maxThinWidthPx = (1.5 + sensNorm * 0.72) * scaleFactor;
  const minSpanPx = Math.max(4.5, (6.5 - sensNorm * 2.2) * scaleFactor);
  const maxElongatedArea = Math.max(
    detailThreshold1x * (2.5 + sensNorm * 1.1) * scaleFactor * scaleFactor,
    28 * scaleFactor * scaleFactor
  );

  /* TASK 016: параметры классификации цепочек (масштабируются scaleFactor). */
  const minRawFragmentLength = Math.max(2.0, 2.0 * scaleFactor);
  const minStrokeLength = Math.max(4.5, (8.5 - sensNorm * 2.5) * scaleFactor);
  const bridgeGap = Math.max(1.0, (3.2 + sensNorm * 2.4) * scaleFactor);
  const longLineLength = 15 * scaleFactor;
  const textureDensityThreshold = 1.0;
  const maxSmoothTurn = 2.0; // rad (~115°): допускает плавные кривые и изломы, режет зигзаг
  const resampleStep = Math.max(1.5, 2.0 * scaleFactor);

  const components: CandidateComponent[] = [];
  const componentsByLabel = new Map<number, number[]>();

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

    const compIdx = components.length;
    components.push({
      label,
      minX,
      minY,
      maxX,
      maxY,
      area,
      span,
      estWidth,
      maxContrastSq,
      pixels: compIndices.slice(),
    });
    let list = componentsByLabel.get(label);
    if (!list) {
      list = [];
      componentsByLabel.set(label, list);
    }
    list.push(compIdx);
  }

  if (statsOut) statsOut.candidates = components.length;
  if (components.length === 0) {
    return { cleanedLabels: outLabels, strokes: [] };
  }

  /* Пространственная плотность кандидатов — оценка текстурности окружения. */
  const densityCell = 6 * scaleFactor;
  const densityW = Math.max(1, Math.ceil(width / densityCell));
  const densityH = Math.max(1, Math.ceil(height / densityCell));
  const densityGrid = new Int32Array(densityW * densityH);
  for (const comp of components) {
    const cx = Math.min(
      densityW - 1,
      Math.max(0, Math.floor((comp.minX + comp.maxX) / 2 / densityCell))
    );
    const cy = Math.min(
      densityH - 1,
      Math.max(0, Math.floor((comp.minY + comp.maxY) / 2 / densityCell))
    );
    densityGrid[cy * densityW + cx]++;
  }
  const sampleDensity = (x: number, y: number): number => {
    const cx = Math.min(densityW - 1, Math.max(0, Math.floor(x / densityCell)));
    const cy = Math.min(densityH - 1, Math.max(0, Math.floor(y / densityCell)));
    let count = 0;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const nx = cx + dx;
        const ny = cy + dy;
        if (nx >= 0 && nx < densityW && ny >= 0 && ny < densityH) {
          count += densityGrid[ny * densityW + nx];
        }
      }
    }
    return count;
  };
  const chainTextureDensity = (chain: Point2D[]): number => {
    if (chain.length === 0) return 0;
    let sum = 0;
    let count = 0;
    for (let i = 0; i < chain.length; i += 2) {
      sum += Math.max(0, sampleDensity(chain[i].x, chain[i].y) - 1);
      count++;
    }
    return count > 0 ? sum / count : 0;
  };

  /* Фаза скелетизации: каждый кандидат обрабатывается в своём bbox + padding. */
  const pointOwner = new Map<Point2D, number>();
  const pointChainId = new Map<Point2D, number>();
  const rawChainRecords: Point2D[][] = [];
  const rawChainOwner: number[] = [];
  const rawChainLengths: number[] = [];
  const componentRawChains: number[][] = Array.from({ length: components.length }, () => []);
  const rawChainsByLabel = new Map<number, Point2D[][]>();
  const skeletonStart = statsOut ? performance.now() : 0;
  for (let ci = 0; ci < components.length; ci++) {
    const comp = components[ci];
    const pad = 2;
    const x0 = Math.max(0, comp.minX - pad);
    const y0 = Math.max(0, comp.minY - pad);
    const x1 = Math.min(width - 1, comp.maxX + pad);
    const y1 = Math.min(height - 1, comp.maxY + pad);
    const bw = x1 - x0 + 1;
    const bh = y1 - y0 + 1;
    const localMask = new Uint8Array(bw * bh);
    for (let k = 0; k < comp.pixels.length; k++) {
      const idx = comp.pixels[k];
      const px = idx % width;
      const py = (idx - px) / width;
      localMask[(py - y0) * bw + (px - x0)] = 1;
    }
    const skel = zhangSuenThin(localMask, bw, bh);
    const chains = traceSkeletonPolylines(skel, bw, bh, x0, y0);
    let labelChains = rawChainsByLabel.get(comp.label);
    for (const chain of chains) {
      if (chain.length < 2) continue;
      const len = polylineLength(chain);
      const chainId = rawChainRecords.length;
      rawChainRecords.push(chain);
      rawChainOwner.push(ci);
      rawChainLengths.push(len);
      componentRawChains[ci].push(chainId);
      for (const p of chain) {
        pointOwner.set(p, ci);
        pointChainId.set(p, chainId);
      }
      // Короткие raw-фрагменты сохраняются в records для сопоставления
      // пикселей при растворении, но не участвуют в bridging/классификации.
      if (len < minRawFragmentLength) continue;
      if (!labelChains) {
        labelChains = [];
        rawChainsByLabel.set(comp.label, labelChains);
      }
      labelChains.push(chain);
      if (statsOut) statsOut.rawChains++;
    }
  }
  if (statsOut) statsOut.skeletonMs = performance.now() - skeletonStart;

  /* Фаза bridging + классификации. Метки ещё не изменены (side-contrast
     считается по исходным соседям). */
  const strokes: ExtractedThinStroke[] = [];
  const acceptedRawChainIds = new Set<number>();
  const strokeCurveOpts: CurveFitOptions = {
    ...curveOptions,
    curveMode: curveOptions.curveMode === 'poly' ? 'poly' : 'smooth',
    smoothing: Math.max(65, curveOptions.smoothing),
  };

  for (const [label, compList] of componentsByLabel.entries()) {
    const rawChains = rawChainsByLabel.get(label);
    if (!rawChains || rawChains.length === 0) continue;

    const bridgeStart = statsOut ? performance.now() : 0;
    const bridged = bridgeNearbyPolylines(rawChains, bridgeGap);
    if (statsOut) {
      statsOut.bridgingMs += performance.now() - bridgeStart;
      statsOut.bridgedChains += bridged.length;
    }

    for (const chain of bridged) {
      const classifyStart = statsOut ? performance.now() : 0;
      const len = polylineLength(chain);
      let accepted = false;
      let owners: Set<number> | null = null;
      if (chain.length >= 2 && len >= minStrokeLength) {
        const shape = computeChainShape(chain, resampleStep);
        owners = new Set<number>();
        for (const p of chain) {
          const owner = pointOwner.get(p);
          if (owner !== undefined) owners.add(owner);
        }
        if (owners.size > 0 && shape.maxTurn <= maxSmoothTurn) {
          const contrastRatio = chainBothSideContrastRatio(
            chain,
            label,
            outLabels,
            width,
            height,
            paletteRgb,
            minContrastSq,
            scaleFactor
          );
          const density = chainTextureDensity(chain);
          const inDenseTexture = density > textureDensityThreshold && len < longLineLength;
          accepted = contrastRatio >= 0.5 && !inDenseTexture;
        }
      }
      if (statsOut) statsOut.classificationMs += performance.now() - classifyStart;

      if (!accepted || owners === null) {
        if (statsOut) statsOut.rejectedChains++;
        continue;
      }

      let widthSum = 0;
      for (const owner of owners) widthSum += components[owner].estWidth;
      const avgWidth = widthSum / owners.size;

      const fitStart = statsOut ? performance.now() : 0;
      const anchors = fitOpenChainToBezierAnchors(chain, strokeCurveOpts);
      if (statsOut) statsOut.fitMs += performance.now() - fitStart;
      if (anchors.length >= 2) {
        const strokeWidthTracePx = Math.max(
          0.85 * scaleFactor,
          Math.min(2.2 * scaleFactor, avgWidth * 0.92)
        );
        strokes.push({
          clusterIdx: label,
          anchors,
          strokeWidthTracePx,
        });
        for (const p of chain) {
          const chainId = pointChainId.get(p);
          if (chainId !== undefined) acceptedRawChainIds.add(chainId);
        }
        if (statsOut) {
          statsOut.emittedChains++;
          statsOut.strokeLengths.push(Math.round(len * 100) / 100);
          statsOut.strokeWidths.push(Math.round(strokeWidthTracePx * 100) / 100);
        }
      } else if (statsOut) {
        statsOut.rejectedChains++;
      }
    }
    // compList используется для порядка обхода; отдельные компоненты
    // (включая отклонённые) сохраняются в outLabels без изменений.
    void compList;
  }

  /* Фаза растворения (TASK 016.1): удаляются только пиксели, относящиеся к
     принятым raw-цепочкам. В связном компоненте с принятыми и отклонёнными
     ветвями пиксель относится к ближайшей скелетной цепочке; при близости к
     отклонённой ветви (в пределах tie margin) пиксель сохраняется. */
  const acceptedComponents = new Set<number>();
  for (const chainId of acceptedRawChainIds) acceptedComponents.add(rawChainOwner[chainId]);
  const DISSOLVE_TIE_MARGIN_PX = 0.1;
  for (const ci of acceptedComponents) {
    const comp = components[ci];
    const clusterIdx = comp.label;
    const chainIds = componentRawChains[ci] ?? [];
    const acceptedChains: Point2D[][] = [];
    const rejectedChains: Point2D[][] = [];
    const microChainIds: number[] = [];
    for (const chainId of chainIds) {
      if (acceptedRawChainIds.has(chainId)) {
        acceptedChains.push(rawChainRecords[chainId]);
      } else if (rawChainLengths[chainId] >= minRawFragmentLength) {
        rejectedChains.push(rawChainRecords[chainId]);
      } else {
        microChainIds.push(chainId);
      }
    }
    if (acceptedChains.length === 0) continue;

    /* TASK 016.2: микроветви (< minRawFragmentLength) не считаются все
       артефактами. Настоящая короткая ветвь имеет пиксельную поддержку вне
       полосы принятой линии и выступ за локальную полуширину компонента;
       артефакт утолщения целиком лежит в полосе/не имеет поддержки.
       Неоднозначные ветви сохраняем консервативно. */
    if (microChainIds.length > 0) {
      const componentSet = new Set<number>(comp.pixels);
      const pixelNearestChain: number[] = new Array(comp.pixels.length);
      const pixelAcceptedDist: number[] = new Array(comp.pixels.length);
      for (let pi = 0; pi < comp.pixels.length; pi++) {
        const idx = comp.pixels[pi];
        const px = (idx % width) + 0.5;
        const py = Math.floor(idx / width) + 0.5;
        let bestAny = Infinity;
        let bestAnyId = -1;
        let bestAcc = Infinity;
        for (const chainId of chainIds) {
          const d = pointToPolylineDistance(px, py, rawChainRecords[chainId]);
          if (d < bestAny) {
            bestAny = d;
            bestAnyId = chainId;
          }
          if (acceptedRawChainIds.has(chainId) && d < bestAcc) bestAcc = d;
        }
        pixelNearestChain[pi] = bestAnyId;
        pixelAcceptedDist[pi] = bestAcc;
      }

      for (const microId of microChainIds) {
        const micro = rawChainRecords[microId];
        let bestMicroDist = Infinity;
        let nearestAccPoint = { x: micro[0].x, y: micro[0].y };
        let nearestAccTx = 0;
        let nearestAccTy = 0;
        let maxTipDist = 0;
        let tipPoint = { x: micro[0].x, y: micro[0].y };
        let nearestAccChain: Point2D[] | null = null;
        for (const p of micro) {
          let pointBest = Infinity;
          let pointNearest = { x: p.x, y: p.y, tx: 0, ty: 0 };
          let pointChain: Point2D[] | null = null;
          for (const acc of acceptedChains) {
            const near = nearestPointOnPolyline(p.x, p.y, acc);
            if (near.dist < pointBest) {
              pointBest = near.dist;
              pointNearest = near;
              pointChain = acc;
            }
          }
          if (pointBest < bestMicroDist) {
            bestMicroDist = pointBest;
            nearestAccPoint = { x: pointNearest.x, y: pointNearest.y };
            nearestAccTx = pointNearest.tx;
            nearestAccTy = pointNearest.ty;
            nearestAccChain = pointChain;
          }
          if (pointBest > maxTipDist) {
            maxTipDist = pointBest;
            tipPoint = { x: p.x, y: p.y };
          }
        }
        const localHalfWidth = estimateLocalHalfWidth(
          nearestAccPoint.x,
          nearestAccPoint.y,
          componentSet,
          width,
          height
        );

        /* TASK 016.3: геометрия точки присоединения. Продолжением линии может
           быть только микроветвь у терминального конца принятой цепочки, когда
           рядом нет другой принятой цепочки (т.е. это не узел ветвления или
           пересечения). На внутреннем узле последний сегмент скелета может
           «загибаться» в сторону ветви, поэтому одно только высокое сходство
           направлений (continuationDot) не должно удалять настоящую ветвь. */
        let endpointPoint: Point2D | null = null;
        let endpointAtStart = false;
        if (nearestAccChain && nearestAccChain.length >= 2) {
          const e0 = nearestAccChain[0];
          const e1 = nearestAccChain[nearestAccChain.length - 1];
          const d0 = Math.hypot(nearestAccPoint.x - e0.x, nearestAccPoint.y - e0.y);
          const d1 = Math.hypot(nearestAccPoint.x - e1.x, nearestAccPoint.y - e1.y);
          if (Math.min(d0, d1) <= 0.75) {
            endpointAtStart = d0 <= d1;
            endpointPoint = endpointAtStart ? e0 : e1;
          }
        }
        let otherAcceptedNearEndpoint = false;
        if (endpointPoint) {
          let nearestOtherDist = Infinity;
          for (const acc of acceptedChains) {
            if (acc === nearestAccChain) continue;
            const d = pointToPolylineDistance(endpointPoint.x, endpointPoint.y, acc);
            if (d < nearestOtherDist) nearestOtherDist = d;
          }
          const junctionRadius = Math.max(2.0, 1.5 * scaleFactor);
          otherAcceptedNearEndpoint =
            nearestOtherDist !== Infinity && nearestOtherDist <= junctionRadius;
        }
        const tlen = Math.hypot(nearestAccTx, nearestAccTy);
        let hasOutwardDir = false;
        let outwardX = 0;
        let outwardY = 0;
        if (endpointPoint && nearestAccChain) {
          const dir = terminalOutwardDirection(
            nearestAccChain,
            endpointAtStart,
            Math.max(12, 10 * scaleFactor)
          );
          if (dir) {
            hasOutwardDir = true;
            outwardX = dir.x;
            outwardY = dir.y;
          } else if (tlen > 0.5) {
            hasOutwardDir = true;
            const sign = endpointAtStart ? -1 : 1;
            outwardX = (sign * nearestAccTx) / tlen;
            outwardY = (sign * nearestAccTy) / tlen;
          }
        }

        let outsideSupport = 0;
        let maxAssignedAcceptedDist = 0;
        let assignedCount = 0;
        let sumX = 0;
        let sumY = 0;
        let maxSupportForward = 0;
        for (let pi = 0; pi < comp.pixels.length; pi++) {
          if (pixelNearestChain[pi] !== microId) continue;
          if (pixelAcceptedDist[pi] > maxAssignedAcceptedDist) {
            maxAssignedAcceptedDist = pixelAcceptedDist[pi];
          }
          if (pixelAcceptedDist[pi] > localHalfWidth + 0.5) outsideSupport++;
          if (endpointPoint && hasOutwardDir) {
            const idx = comp.pixels[pi];
            const px = (idx % width) + 0.5;
            const py = Math.floor(idx / width) + 0.5;
            assignedCount++;
            sumX += px;
            sumY += py;
            const fwd =
              (px - endpointPoint.x) * outwardX + (py - endpointPoint.y) * outwardY;
            if (fwd > maxSupportForward) maxSupportForward = fwd;
          }
        }
        let supportAngleDeg = 0;
        if (assignedCount >= 3 && endpointPoint && hasOutwardDir) {
          // Направление на центр облака пиксельной поддержки относительно
          // устойчивого направления продолжения линии.
          const cx = sumX / assignedCount - endpointPoint.x;
          const cy = sumY / assignedCount - endpointPoint.y;
          const clen = Math.hypot(cx, cy);
          if (clen > 1e-6) {
            const dot = Math.min(
              1,
              Math.abs((cx * outwardX + cy * outwardY) / clen)
            );
            supportAngleDeg = (Math.acos(dot) * 180) / Math.PI;
          }
        }
        const tipExcess = maxTipDist - localHalfWidth;
        const supportExcess = maxAssignedAcceptedDist - localHalfWidth;
        // Направление микроветви относительно локальной касательной принятой
        // линии: 1 — коллинеарно, 0 — перпендикулярно.
        const vx = tipPoint.x - nearestAccPoint.x;
        const vy = tipPoint.y - nearestAccPoint.y;
        const vlen = Math.hypot(vx, vy);
        const continuationDot =
          vlen > 1e-6 && tlen > 0.5
            ? Math.abs((vx * nearestAccTx + vy * nearestAccTy) / (vlen * tlen))
            : 0;
        const terminalEndpointExtension = endpointPoint !== null && !otherAcceptedNearEndpoint;
        const baseContinuation = continuationDot >= 0.85 && terminalEndpointExtension;

        /* TASK 016.4: терминальное продолжение с высоким continuationDot не
           удаляется автоматически, если геометрия и пиксельная поддержка
           подтверждают самостоятельную острую ветвь: достаточно поддержки вне
           полосы (>=4 px) и по выступу (>1 px), облако поддержки заметно
           отклоняется от устойчивого направления продолжения (>=12°), а сама
           принятая цепочка — существенно длиннее ответвления (>= 2.5× его
           протяжённости и >= minStrokeLength). Это отделяет короткую ветвь от
           терминального продолжения изогнутой линии/ресницы, скелет которых
           распадается на короткие цепочки. Шумовые выступы не проходят порог
           поддержки. */
        let terminalBranchConfirmed = false;
        if (
          baseContinuation &&
          endpointPoint &&
          hasOutwardDir &&
          nearestAccChain &&
          outsideSupport >= 4 &&
          assignedCount >= 4 &&
          tipExcess > 1.0 &&
          supportExcess > 1.0 &&
          supportAngleDeg >= 12
        ) {
          const acceptedChainLength = polylineLength(nearestAccChain);
          const requiredChainLength = Math.max(minStrokeLength, 2.5 * maxSupportForward);
          if (acceptedChainLength >= requiredChainLength) terminalBranchConfirmed = true;
        }
        const continuation = baseContinuation && !terminalBranchConfirmed;

        /* Настоящая ветвь: не продолжение линии и есть пиксельная поддержка
           вне полосы принятой линии. Основной критерий TASK 016.2 — выступ
           скелетной ветви tipExcess > 1.0 px. Для пологих коротких ветвей
           (например, 20–30°), у которых скелетная цепочка частично сливается с
           линией, дополнительно учитывается пиксельная поддержка: минимум два
           пикселя вне полосы и выступ поддержки supportExcess > 1.0 px.
           Последний критерий не применяется к терминальному продолжению
           изогнутой линии (иначе кончики ресниц/кривых оставались бы заливкой).
           Шумовые 1-px выступы и артефакты толстых линий не проходят порог. */
        const genuine =
          !continuation &&
          ((outsideSupport >= 1 && tipExcess > 1.0) ||
            (!terminalEndpointExtension &&
              outsideSupport >= 2 &&
              supportExcess > 1.0));
        if (statsOut) {
          statsOut.microChains++;
          if (genuine) statsOut.microGenuine++;
          else statsOut.microArtifacts++;
        }
        if (genuine) rejectedChains.push(rawChainRecords[microId]);
      }
    }

    let pixelsToDissolve: number[];
    if (rejectedChains.length === 0) {
      pixelsToDissolve = comp.pixels;
    } else {
      pixelsToDissolve = [];
      for (const idx of comp.pixels) {
        const px = (idx % width) + 0.5;
        const py = Math.floor(idx / width) + 0.5;
        let bestAccepted = Infinity;
        for (const chain of acceptedChains) {
          const d = pointToPolylineDistance(px, py, chain);
          if (d < bestAccepted) bestAccepted = d;
        }
        let bestRejected = Infinity;
        for (const chain of rejectedChains) {
          const d = pointToPolylineDistance(px, py, chain);
          if (d < bestRejected) bestRejected = d;
        }
        if (bestAccepted + DISSOLVE_TIE_MARGIN_PX < bestRejected) {
          pixelsToDissolve.push(idx);
        }
      }
    }
    if (pixelsToDissolve.length === 0) continue;

    const thinSet = new Set(pixelsToDissolve);
    for (let pass = 0; pass < 3; pass++) {
      let changed = false;
      for (const idx of pixelsToDissolve) {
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
    // Any remaining isolated accepted thin pixel surrounded purely by background becomes background
    for (const idx of pixelsToDissolve) {
      if (outLabels[idx] === clusterIdx) {
        outLabels[idx] = -1;
      }
    }
  }

  return { cleanedLabels: outLabels, strokes };
}
