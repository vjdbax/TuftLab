import {
  bboxesStrictlyContain,
  buildContourSpatialIndex,
  classifyContour,
  computeContourBBox,
  evaluateCubicBezier,
  fitClosedLoopToBezierAnchors,
  fitOpenChainToBezierAnchors,
  polygonSignedArea,
  queryContourSpatialIndex,
  ringsStrictlyNestedPrepared,
  rdpOpen,
  reverseAnchorChain,
  simplifyClosedPolygon,
  smoothClosedPolygonChaikin,
  smoothOpenPolylineChaikin,
  type ContourBBox,
  type ContourSpatialIndex,
  type CurveFitOptions,
} from './geometry';
import { preprocessRasterForTracing } from './preprocess';
import { deltaE, rgbToLab, type Lab } from '../colorAnalysis';
import {
  estimateOptimalColorCount,
  hexToRgb,
  quantizeImageData,
  type QuantizedResult,
  type RgbColor,
} from './quantize';
import { extractThinDetailStrokes, type ExtractedThinStroke } from './thinDetails';
import type {
  AnchorPoint,
  Point2D,
  TraceSettings,
  VectorDocument,
  VectorLayer,
  VectorPath,
  VectorSubpath,
} from './types';
import type { VectorizationDiagnosticsSink } from './diagnostics/types';
import { countLabelComponents } from './diagnostics/metrics';

/* ------------------------------------------------------------------ */
/*  Диагностическая обёртка подгонки Безье (TASK 008)                  */
/*  При выключенном diagnostics — прямой вызов без накладных расходов. */
/* ------------------------------------------------------------------ */

function fitClosedTimed(
  rawPts: Point2D[],
  options: CurveFitOptions,
  alreadySmoothed: boolean,
  diagnostics?: VectorizationDiagnosticsSink
): AnchorPoint[] {
  if (!diagnostics) return fitClosedLoopToBezierAnchors(rawPts, options, alreadySmoothed);
  diagnostics.pushStage('bezierFit');
  try {
    return fitClosedLoopToBezierAnchors(rawPts, options, alreadySmoothed);
  } finally {
    diagnostics.popStage();
  }
}

function fitOpenTimed(
  rawPts: Point2D[],
  options: CurveFitOptions,
  tangentHints: Parameters<typeof fitOpenChainToBezierAnchors>[2] | undefined,
  diagnostics?: VectorizationDiagnosticsSink
): AnchorPoint[] {
  if (!diagnostics) return fitOpenChainToBezierAnchors(rawPts, options, tangentHints);
  diagnostics.pushStage('bezierFit');
  try {
    return fitOpenChainToBezierAnchors(rawPts, options, tangentHints);
  } finally {
    diagnostics.popStage();
  }
}

interface DirectedEdge {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  dx: number;
  dy: number;
}

export function extractClosedLoopsFromMask(
  mask: Uint8Array,
  width: number,
  height: number
): Point2D[][] {
  const outgoing = new Map<number, DirectedEdge[]>();
  const stride = width + 1;
  const vKey = (x: number, y: number) => y * stride + x;

  const addEdge = (x1: number, y1: number, x2: number, y2: number) => {
    const k = vKey(x1, y1);
    let list = outgoing.get(k);
    if (!list) {
      list = [];
      outgoing.set(k, list);
    }
    list.push({ x1, y1, x2, y2, dx: x2 - x1, dy: y2 - y1 });
  };

  const at = (x: number, y: number) =>
    x >= 0 && y >= 0 && x < width && y < height ? mask[y * width + x] === 1 : false;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!at(x, y)) continue;
      if (!at(x, y - 1)) addEdge(x, y, x + 1, y);
      if (!at(x + 1, y)) addEdge(x + 1, y, x + 1, y + 1);
      if (!at(x, y + 1)) addEdge(x + 1, y + 1, x, y + 1);
      if (!at(x - 1, y)) addEdge(x, y + 1, x, y);
    }
  }

  const loops: Point2D[][] = [];

  const pickNextEdge = (
    candidates: DirectedEdge[],
    prevDx: number,
    prevDy: number
  ): DirectedEdge => {
    if (candidates.length === 1) return candidates.pop()!;
    const rightDx = -prevDy;
    const rightDy = prevDx;
    let bestIdx = 0;
    for (let i = 0; i < candidates.length; i++) {
      if (candidates[i].dx === rightDx && candidates[i].dy === rightDy) {
        bestIdx = i;
        break;
      }
    }
    const chosen = candidates[bestIdx];
    candidates.splice(bestIdx, 1);
    return chosen;
  };

  for (const [startKey, list] of outgoing.entries()) {
    while (list.length > 0) {
      const first = list.pop()!;
      const raw: Point2D[] = [{ x: first.x1, y: first.y1 }];
      let currX = first.x2;
      let currY = first.y2;
      let prevDx = first.dx;
      let prevDy = first.dy;

      let safety = (width + 1) * (height + 1) * 2;
      while ((currX !== first.x1 || currY !== first.y1) && safety-- > 0) {
        raw.push({ x: currX, y: currY });
        const nextList = outgoing.get(vKey(currX, currY));
        if (!nextList || nextList.length === 0) break;
        const nextEdge = pickNextEdge(nextList, prevDx, prevDy);
        currX = nextEdge.x2;
        currY = nextEdge.y2;
        prevDx = nextEdge.dx;
        prevDy = nextEdge.dy;
      }

      if (raw.length >= 4) {
        const simplified: Point2D[] = [];
        const n = raw.length;
        for (let i = 0; i < n; i++) {
          const prev = raw[(i - 1 + n) % n];
          const curr = raw[i];
          const next = raw[(i + 1) % n];
          const cross =
            (curr.x - prev.x) * (next.y - curr.y) -
            (curr.y - prev.y) * (next.x - curr.x);
          if (cross !== 0) {
            simplified.push(curr);
          }
        }
        if (simplified.length >= 3) {
          loops.push(simplified);
        }
      }
    }
    outgoing.delete(startKey);
  }

  return loops;
}

interface CrackSegment {
  id: number;
  v1: number; // vertex key
  v2: number;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  // When walking v1 -> v2 in screen coords (y down):
  leftLabel: number;
  rightLabel: number;
  visited: boolean;
}

interface SharedHalfArc {
  startV: number;
  endV: number;
  startDx: number;
  startDy: number;
  endDx: number;
  endDy: number;
  points: Point2D[];
  isClosedLoop: boolean;
}

function removeCollinearOpen(pts: Point2D[]): Point2D[] {
  if (pts.length <= 2) return pts;
  const out: Point2D[] = [pts[0]];
  for (let i = 1; i < pts.length - 1; i++) {
    const prev = out[out.length - 1];
    const curr = pts[i];
    const next = pts[i + 1];
    const cross =
      (curr.x - prev.x) * (next.y - curr.y) - (curr.y - prev.y) * (next.x - curr.x);
    if (cross !== 0) {
      out.push(curr);
    }
  }
  out.push(pts[pts.length - 1]);
  return out;
}

function removeCollinearClosed(pts: Point2D[]): Point2D[] {
  if (pts.length <= 3) return pts;
  const out: Point2D[] = [];
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const prev = pts[(i - 1 + n) % n];
    const curr = pts[i];
    const next = pts[(i + 1) % n];
    const cross =
      (curr.x - prev.x) * (next.y - curr.y) - (curr.y - prev.y) * (next.x - curr.x);
    if (cross !== 0) {
      out.push(curr);
    }
  }
  return out.length >= 3 ? out : pts;
}

/**
 * Extracts shared-boundary closed polygons for every foreground label simultaneously.
 * Adjacent color regions share 100% identical smoothed/simplified vertices along their common border,
 * completely eliminating gaps and overlapping/criss-crossing double lines.
 */
export function extractPlanarRegionLoops(
  labels: Int16Array,
  width: number,
  height: number,
  backgroundClusterIndex: number | null,
  chaikinIters: number,
  simplifyTolerance: number,
  outerBackgroundMask: Uint8Array | null = null
): Map<number, Point2D[][]> {
  const norm = new Int16Array(width * height);
  for (let i = 0; i < labels.length; i++) {
    const l = labels[i];
    if (outerBackgroundMask) {
      norm[i] = l < 0 || outerBackgroundMask[i] === 1 ? -1 : l;
    } else {
      norm[i] = l < 0 || l === backgroundClusterIndex ? -1 : l;
    }
  }

  const labelAt = (x: number, y: number): number =>
    x >= 0 && y >= 0 && x < width && y < height ? norm[y * width + x] : -1;

  const stride = width + 1;
  const vKey = (x: number, y: number) => y * stride + x;

  const segments: CrackSegment[] = [];
  const vertexEdges = new Map<number, CrackSegment[]>();

  const registerSeg = (
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    leftLabel: number,
    rightLabel: number
  ) => {
    const v1 = vKey(x1, y1);
    const v2 = vKey(x2, y2);
    const seg: CrackSegment = {
      id: segments.length,
      v1,
      v2,
      x1,
      y1,
      x2,
      y2,
      leftLabel,
      rightLabel,
      visited: false,
    };
    segments.push(seg);
    let l1 = vertexEdges.get(v1);
    if (!l1) {
      l1 = [];
      vertexEdges.set(v1, l1);
    }
    l1.push(seg);
    let l2 = vertexEdges.get(v2);
    if (!l2) {
      l2 = [];
      vertexEdges.set(v2, l2);
    }
    l2.push(seg);
  };

  // Horizontal crack edges (x, y) -> (x+1, y)
  for (let y = 0; y <= height; y++) {
    for (let x = 0; x < width; x++) {
      const top = labelAt(x, y - 1);
      const bot = labelAt(x, y);
      if (top !== bot) {
        registerSeg(x, y, x + 1, y, top, bot);
      }
    }
  }

  // Vertical crack edges (x, y) -> (x, y+1)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x <= width; x++) {
      const leftPx = labelAt(x - 1, y);
      const rightPx = labelAt(x, y);
      if (leftPx !== rightPx) {
        // Walking down (+y): rightPx is on the left, leftPx is on the right
        registerSeg(x, y, x, y + 1, rightPx, leftPx);
      }
    }
  }

  const isJunction = (v: number): boolean => (vertexEdges.get(v)?.length ?? 0) !== 2;

  const regionHalfArcs = new Map<number, SharedHalfArc[]>();
  const addHalfArc = (label: number, arc: SharedHalfArc) => {
    if (label < 0) return;
    let list = regionHalfArcs.get(label);
    if (!list) {
      list = [];
      regionHalfArcs.set(label, list);
    }
    list.push(arc);
  };

  const stepAcrossSegment = (
    seg: CrackSegment,
    fromV: number
  ): {
    nextV: number;
    nextX: number;
    nextY: number;
    dx: number;
    dy: number;
    leftLabel: number;
    rightLabel: number;
  } => {
    if (seg.v1 === fromV) {
      return {
        nextV: seg.v2,
        nextX: seg.x2,
        nextY: seg.y2,
        dx: seg.x2 - seg.x1,
        dy: seg.y2 - seg.y1,
        leftLabel: seg.leftLabel,
        rightLabel: seg.rightLabel,
      };
    }
    return {
      nextV: seg.v1,
      nextX: seg.x1,
      nextY: seg.y1,
      dx: seg.x1 - seg.x2,
      dy: seg.y1 - seg.y2,
      leftLabel: seg.rightLabel,
      rightLabel: seg.leftLabel,
    };
  };

  const traceArcFrom = (startSeg: CrackSegment, startV: number, closedExpected: boolean) => {
    startSeg.visited = true;
    const step0 = stepAcrossSegment(startSeg, startV);
    const startX = startSeg.v1 === startV ? startSeg.x1 : startSeg.x2;
    const startY = startSeg.v1 === startV ? startSeg.y1 : startSeg.y2;

    const rawPts: Point2D[] = [
      { x: startX, y: startY },
      { x: step0.nextX, y: step0.nextY },
    ];
    let currV = step0.nextV;
    let lastDx = step0.dx;
    let lastDy = step0.dy;
    const leftLabel = step0.leftLabel;
    const rightLabel = step0.rightLabel;

    let safety = segments.length + 2;
    while (safety-- > 0) {
      if (closedExpected && currV === startV) break;
      if (!closedExpected && isJunction(currV)) break;

      const inc = vertexEdges.get(currV);
      if (!inc) break;
      const nextSeg = inc.find((s) => !s.visited);
      if (!nextSeg) break;

      nextSeg.visited = true;
      const step = stepAcrossSegment(nextSeg, currV);
      rawPts.push({ x: step.nextX, y: step.nextY });
      currV = step.nextV;
      lastDx = step.dx;
      lastDy = step.dy;
    }

    if (closedExpected) {
      // Remove duplicate closing vertex
      if (
        rawPts.length > 1 &&
        rawPts[0].x === rawPts[rawPts.length - 1].x &&
        rawPts[0].y === rawPts[rawPts.length - 1].y
      ) {
        rawPts.pop();
      }
      const noCol = removeCollinearClosed(rawPts);
      const smoothed =
        chaikinIters > 0 ? smoothClosedPolygonChaikin(noCol, chaikinIters) : noCol;
      const simplified = simplifyClosedPolygon(smoothed, simplifyTolerance);

      // Right label gets CW forward loop; Left label gets reversed loop
      if (rightLabel >= 0) {
        addHalfArc(rightLabel, {
          startV,
          endV: startV,
          startDx: step0.dx,
          startDy: step0.dy,
          endDx: lastDx,
          endDy: lastDy,
          points: simplified,
          isClosedLoop: true,
        });
      }
      if (leftLabel >= 0) {
        addHalfArc(leftLabel, {
          startV,
          endV: startV,
          startDx: -lastDx,
          startDy: -lastDy,
          endDx: -step0.dx,
          endDy: -step0.dy,
          points: [...simplified].reverse(),
          isClosedLoop: true,
        });
      }
    } else {
      if (!closedExpected && rawPts.length >= 2) {
        rawPts[0] = { ...rawPts[0], pinned: true };
        rawPts[rawPts.length - 1] = { ...rawPts[rawPts.length - 1], pinned: true };
      }
      const noCol = removeCollinearOpen(rawPts);
      const smoothed =
        chaikinIters > 0 ? smoothOpenPolylineChaikin(noCol, chaikinIters) : noCol;
      const simplified = rdpOpen(smoothed, simplifyTolerance);
      if (simplified.length >= 2) {
        simplified[0] = { ...simplified[0], pinned: true };
        simplified[simplified.length - 1] = {
          ...simplified[simplified.length - 1],
          pinned: true,
        };
      }

      if (rightLabel >= 0) {
        addHalfArc(rightLabel, {
          startV,
          endV: currV,
          startDx: step0.dx,
          startDy: step0.dy,
          endDx: lastDx,
          endDy: lastDy,
          points: simplified,
          isClosedLoop: false,
        });
      }
      if (leftLabel >= 0) {
        addHalfArc(leftLabel, {
          startV: currV,
          endV: startV,
          startDx: -lastDx,
          startDy: -lastDy,
          endDx: -step0.dx,
          endDy: -step0.dy,
          points: [...simplified].reverse(),
          isClosedLoop: false,
        });
      }
    }
  };

  // Pass 1: Trace all open arcs anchored between junctions
  for (const [v, edges] of vertexEdges.entries()) {
    if (edges.length === 2) continue;
    for (const seg of edges) {
      if (!seg.visited) {
        traceArcFrom(seg, v, false);
      }
    }
  }

  // Pass 2: Trace remaining pure closed loops (degree-2 cycles)
  for (const seg of segments) {
    if (!seg.visited) {
      traceArcFrom(seg, seg.v1, true);
    }
  }

  // Pass 3: Stitch each label's half-arcs into closed polygons
  const result = new Map<number, Point2D[][]>();

  for (const [label, halfArcs] of regionHalfArcs.entries()) {
    const loops: Point2D[][] = [];
    const outgoing = new Map<number, SharedHalfArc[]>();

    for (const arc of halfArcs) {
      if (arc.isClosedLoop) {
        if (arc.points.length >= 3) loops.push(arc.points);
      } else {
        let list = outgoing.get(arc.startV);
        if (!list) {
          list = [];
          outgoing.set(arc.startV, list);
        }
        list.push(arc);
      }
    }

    const pickOutgoing = (
      candidates: SharedHalfArc[],
      prevDx: number,
      prevDy: number
    ): SharedHalfArc => {
      if (candidates.length === 1) return candidates.pop()!;
      // Right turn in screen coords (y down) is (-prevDy, prevDx)
      const rightDx = -prevDy;
      const rightDy = prevDx;
      let bestIdx = 0;
      for (let i = 0; i < candidates.length; i++) {
        if (candidates[i].startDx === rightDx && candidates[i].startDy === rightDy) {
          bestIdx = i;
          break;
        }
      }
      const chosen = candidates[bestIdx];
      candidates.splice(bestIdx, 1);
      return chosen;
    };

    for (const [, list] of outgoing.entries()) {
      while (list.length > 0) {
        const first = list.pop()!;
        const loopPts: Point2D[] = first.points.slice(0, -1);
        let currV = first.endV;
        let prevDx = first.endDx;
        let prevDy = first.endDy;

        let safety = halfArcs.length + 2;
        while (currV !== first.startV && safety-- > 0) {
          const nextList = outgoing.get(currV);
          if (!nextList || nextList.length === 0) break;
          const nextArc = pickOutgoing(nextList, prevDx, prevDy);
          loopPts.push(...nextArc.points.slice(0, -1));
          currV = nextArc.endV;
          prevDx = nextArc.endDx;
          prevDy = nextArc.endDy;
        }

        if (currV === first.startV && loopPts.length >= 3) {
          loops.push(loopPts);
        }
      }
    }

    if (loops.length > 0) {
      result.set(label, loops);
    }
  }

  return result;
}

/**
 * Замкнутый цикл региона с пикселями-свидетелями по обе стороны границы
 * (TASK 013.1). Свидетели фиксируются при трассировке crack-рёбер и не зависят
 * от упрощения контура, поэтому сопоставление цикла с компонентом метки
 * (защищённый островок или нет) гарантировано, а не основано на
 * point-in-polygon.
 */
export interface RegionLoop {
  anchors: AnchorPoint[];
  /** Индексы пикселей в сетке labels с двух сторон границы цикла; −1 — неизвестно/вне растра. */
  sidePixels: [number, number];
}

interface SharedBezierHalfArc {
  startV: number;
  endV: number;
  startDx: number;
  startDy: number;
  endDx: number;
  endDy: number;
  anchors: AnchorPoint[];
  isClosedLoop: boolean;
  /** Пиксели-свидетели с двух сторон границы дуги (см. RegionLoop). */
  sidePixels: [number, number];
}

interface RawOpenArcRecord {
  startV: number;
  endV: number;
  startDx: number;
  startDy: number;
  endDx: number;
  endDy: number;
  leftLabel: number;
  rightLabel: number;
  rawPts: Point2D[];
  startTangentHint?: Point2D;
  endTangentHint?: Point2D;
  /** Пиксели-свидетели с двух сторон первого crack-сегмента дуги. */
  sidePixels: [number, number];
}

function samplePointAlongOpenArc(
  pts: Point2D[],
  fromStart: boolean,
  targetDist: number
): { pt: Point2D; reachedDist: number } {
  const n = pts.length;
  if (n === 0) return { pt: { x: 0, y: 0 }, reachedDist: 0 };
  if (n === 1) return { pt: pts[0], reachedDist: 0 };

  let acc = 0;
  if (fromStart) {
    for (let i = 0; i < n - 1; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      const segLen = Math.hypot(b.x - a.x, b.y - a.y);
      if (acc + segLen >= targetDist && segLen > 1e-6) {
        const t = (targetDist - acc) / segLen;
        return {
          pt: { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t },
          reachedDist: targetDist,
        };
      }
      acc += segLen;
    }
    return { pt: pts[n - 1], reachedDist: acc };
  }

  for (let i = n - 1; i > 0; i--) {
    const a = pts[i];
    const b = pts[i - 1];
    const segLen = Math.hypot(b.x - a.x, b.y - a.y);
    if (acc + segLen >= targetDist && segLen > 1e-6) {
      const t = (targetDist - acc) / segLen;
      return {
        pt: { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t },
        reachedDist: targetDist,
      };
    }
    acc += segLen;
  }
  return { pt: pts[0], reachedDist: acc };
}

function areHandlesCollinearSmooth(
  anchorPt: Point2D,
  handleIn: Point2D,
  handleOut: Point2D
): boolean {
  const inDx = anchorPt.x - handleIn.x;
  const inDy = anchorPt.y - handleIn.y;
  const outDx = handleOut.x - anchorPt.x;
  const outDy = handleOut.y - anchorPt.y;
  const inLen = Math.hypot(inDx, inDy);
  const outLen = Math.hypot(outDx, outDy);
  if (inLen < 0.3 || outLen < 0.3) return false;
  const dot = (inDx * outDx + inDy * outDy) / (inLen * outLen);
  return dot > 0.96;
}

/**
 * Extracts shared-boundary Bezier contours for every foreground label simultaneously.
 * Each shared border arc is smoothed and fitted with Cubic Beziers ONCE, then reversed
 * for the adjacent color region so neighboring layers share 100% identical curves.
 * Smooth degree-3 pass-through T-junctions are relaxed and given shared tangent hints
 * so multi-layer seams meet smoothly with zero stepped kinks.
 */
export function extractPlanarRegionBezierLoops(
  labels: Int16Array,
  width: number,
  height: number,
  backgroundClusterIndex: number | null,
  curveOptions: CurveFitOptions,
  outerBackgroundMask: Uint8Array | null = null,
  diagnostics?: VectorizationDiagnosticsSink
): Map<number, RegionLoop[]> {
  const norm = new Int16Array(width * height);
  for (let i = 0; i < labels.length; i++) {
    const l = labels[i];
    if (outerBackgroundMask) {
      norm[i] = l < 0 || outerBackgroundMask[i] === 1 ? -1 : l;
    } else {
      norm[i] = l < 0 || l === backgroundClusterIndex ? -1 : l;
    }
  }

  const labelAt = (x: number, y: number): number =>
    x >= 0 && y >= 0 && x < width && y < height ? norm[y * width + x] : -1;

  /**
   * Пиксель-свидетель с указанной стороны от середины crack-сегмента
   * (направление dx,dy; экранные координаты, y вниз). Возвращает индекс
   * пикселя в сетке labels или −1 (вне растра / метка не совпала с ожидаемой).
   */
  const sidePixelForLabel = (
    mx: number,
    my: number,
    dx: number,
    dy: number,
    side: 'left' | 'right',
    expectedLabel: number
  ): number => {
    if (expectedLabel < 0) return -1;
    const nx = side === 'right' ? -dy : dy;
    const ny = side === 'right' ? dx : -dx;
    const px = Math.floor(mx + nx * 0.5);
    const py = Math.floor(my + ny * 0.5);
    if (px < 0 || py < 0 || px >= width || py >= height) return -1;
    if (labelAt(px, py) !== expectedLabel) return -1;
    return py * width + px;
  };

  const stride = width + 1;
  const vKey = (x: number, y: number) => y * stride + x;

  const segments: CrackSegment[] = [];
  const vertexEdges = new Map<number, CrackSegment[]>();

  const registerSeg = (
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    leftLabel: number,
    rightLabel: number
  ) => {
    const v1 = vKey(x1, y1);
    const v2 = vKey(x2, y2);
    const seg: CrackSegment = {
      id: segments.length,
      v1,
      v2,
      x1,
      y1,
      x2,
      y2,
      leftLabel,
      rightLabel,
      visited: false,
    };
    segments.push(seg);
    let l1 = vertexEdges.get(v1);
    if (!l1) {
      l1 = [];
      vertexEdges.set(v1, l1);
    }
    l1.push(seg);
    let l2 = vertexEdges.get(v2);
    if (!l2) {
      l2 = [];
      vertexEdges.set(v2, l2);
    }
    l2.push(seg);
  };

  for (let y = 0; y <= height; y++) {
    for (let x = 0; x < width; x++) {
      const top = labelAt(x, y - 1);
      const bot = labelAt(x, y);
      if (top !== bot) registerSeg(x, y, x + 1, y, top, bot);
    }
  }

  for (let y = 0; y < height; y++) {
    for (let x = 0; x <= width; x++) {
      const leftPx = labelAt(x - 1, y);
      const rightPx = labelAt(x, y);
      if (leftPx !== rightPx) registerSeg(x, y, x, y + 1, rightPx, leftPx);
    }
  }

  const isJunction = (v: number): boolean => (vertexEdges.get(v)?.length ?? 0) !== 2;

  const regionHalfArcs = new Map<number, SharedBezierHalfArc[]>();
  const addHalfArc = (label: number, arc: SharedBezierHalfArc) => {
    if (label < 0) return;
    let list = regionHalfArcs.get(label);
    if (!list) {
      list = [];
      regionHalfArcs.set(label, list);
    }
    list.push(arc);
  };

  const stepAcrossSegment = (seg: CrackSegment, fromV: number) => {
    if (seg.v1 === fromV) {
      return {
        nextV: seg.v2,
        nextX: seg.x2,
        nextY: seg.y2,
        dx: seg.x2 - seg.x1,
        dy: seg.y2 - seg.y1,
        leftLabel: seg.leftLabel,
        rightLabel: seg.rightLabel,
      };
    }
    return {
      nextV: seg.v1,
      nextX: seg.x1,
      nextY: seg.y1,
      dx: seg.x1 - seg.x2,
      dy: seg.y1 - seg.y2,
      leftLabel: seg.rightLabel,
      rightLabel: seg.leftLabel,
    };
  };

  const rawOpenArcs: RawOpenArcRecord[] = [];

  const traceArcFrom = (startSeg: CrackSegment, startV: number, closedExpected: boolean) => {
    startSeg.visited = true;
    const step0 = stepAcrossSegment(startSeg, startV);
    const startX = startSeg.v1 === startV ? startSeg.x1 : startSeg.x2;
    const startY = startSeg.v1 === startV ? startSeg.y1 : startSeg.y2;

    const rawPts: Point2D[] = [
      { x: startX, y: startY },
      { x: step0.nextX, y: step0.nextY },
    ];
    let currV = step0.nextV;
    let lastDx = step0.dx;
    let lastDy = step0.dy;
    const leftLabel = step0.leftLabel;
    const rightLabel = step0.rightLabel;
    /* Свидетели с двух сторон первого сегмента границы: принадлежат пикселям
       региона и соседа, не зависят от упрощения контура (TASK 013.1). */
    const midX = startX + step0.dx * 0.5;
    const midY = startY + step0.dy * 0.5;
    const sidePixels: [number, number] = [
      sidePixelForLabel(midX, midY, step0.dx, step0.dy, 'left', leftLabel),
      sidePixelForLabel(midX, midY, step0.dx, step0.dy, 'right', rightLabel),
    ];

    let safety = segments.length + 2;
    while (safety-- > 0) {
      if (closedExpected && currV === startV) break;
      if (!closedExpected && isJunction(currV)) break;

      const inc = vertexEdges.get(currV);
      if (!inc) break;
      const nextSeg = inc.find((s) => !s.visited);
      if (!nextSeg) break;

      nextSeg.visited = true;
      const step = stepAcrossSegment(nextSeg, currV);
      rawPts.push({ x: step.nextX, y: step.nextY });
      currV = step.nextV;
      lastDx = step.dx;
      lastDy = step.dy;
    }

    if (closedExpected) {
      if (
        rawPts.length > 1 &&
        rawPts[0].x === rawPts[rawPts.length - 1].x &&
        rawPts[0].y === rawPts[rawPts.length - 1].y
      ) {
        rawPts.pop();
      }
      const anchors = fitClosedTimed(rawPts, curveOptions, false, diagnostics);
      const revAnchors = reverseAnchorChain(anchors);

      if (rightLabel >= 0 && anchors.length >= 2) {
        addHalfArc(rightLabel, {
          startV,
          endV: startV,
          startDx: step0.dx,
          startDy: step0.dy,
          endDx: lastDx,
          endDy: lastDy,
          anchors,
          isClosedLoop: true,
          sidePixels,
        });
      }
      if (leftLabel >= 0 && revAnchors.length >= 2) {
        addHalfArc(leftLabel, {
          startV,
          endV: startV,
          startDx: -lastDx,
          startDy: -lastDy,
          endDx: -step0.dx,
          endDy: -step0.dy,
          anchors: revAnchors,
          isClosedLoop: true,
          sidePixels,
        });
      }
    } else {
      rawOpenArcs.push({
        startV,
        endV: currV,
        startDx: step0.dx,
        startDy: step0.dy,
        endDx: lastDx,
        endDy: lastDy,
        leftLabel,
        rightLabel,
        rawPts,
        sidePixels,
      });
    }
  };

  for (const [v, edges] of vertexEdges.entries()) {
    if (edges.length === 2) continue;
    for (const seg of edges) {
      if (!seg.visited) traceArcFrom(seg, v, false);
    }
  }

  for (const seg of segments) {
    if (!seg.visited) traceArcFrom(seg, seg.v1, true);
  }

  // Smooth pass-through T-junction vertices where two regions share a smooth continuing border
  if (curveOptions.curveMode !== 'poly' && rawOpenArcs.length > 0) {
    interface VertexArcRef {
      arc: RawOpenArcRecord;
      atStart: boolean;
    }
    const vertexArcMap = new Map<number, VertexArcRef[]>();
    const addRef = (v: number, ref: VertexArcRef) => {
      let list = vertexArcMap.get(v);
      if (!list) {
        list = [];
        vertexArcMap.set(v, list);
      }
      list.push(ref);
    };

    for (const arc of rawOpenArcs) {
      addRef(arc.startV, { arc, atStart: true });
      addRef(arc.endV, { arc, atStart: false });
    }

    for (const [v, refs] of vertexArcMap.entries()) {
      if (refs.length !== 3) continue;
      const vx = v % stride;
      const vy = (v - vx) / stride;
      // Keep canvas-border junctions pinned to image boundaries
      if (vx <= 0 || vx >= width || vy <= 0 || vy >= height) continue;

      const tSampleDist = 2.5 * Math.max(1, curveOptions.scaleFactor ?? 1);
      let bestPair: {
        inRef: VertexArcRef;
        outRef: VertexArcRef;
        pIn: Point2D;
        pOut: Point2D;
        dot: number;
      } | null = null;

      for (let i = 0; i < refs.length; i++) {
        for (let j = i + 1; j < refs.length; j++) {
          const rA = refs[i];
          const rB = refs[j];
          if (rA.arc === rB.arc) continue;

          // Looking AWAY from v along rA vs rB:
          const leftAwayA = rA.atStart ? rA.arc.leftLabel : rA.arc.rightLabel;
          const rightAwayA = rA.atStart ? rA.arc.rightLabel : rA.arc.leftLabel;
          const leftAwayB = rB.atStart ? rB.arc.leftLabel : rB.arc.rightLabel;
          const rightAwayB = rB.atStart ? rB.arc.rightLabel : rB.arc.leftLabel;

          // Walking rA -> v -> rB means leftAwayB matches rightAwayA, or rightAwayB matches leftAwayA
          const sameContinuousSide =
            rightAwayA === leftAwayB || leftAwayA === rightAwayB;
          if (!sameContinuousSide) continue;

          const sA = samplePointAlongOpenArc(rA.arc.rawPts, rA.atStart, tSampleDist);
          const sB = samplePointAlongOpenArc(rB.arc.rawPts, rB.atStart, tSampleDist);
          if (sA.reachedDist < 0.9 || sB.reachedDist < 0.9) continue;

          const uxA = (vx - sA.pt.x) / Math.max(1e-6, Math.hypot(vx - sA.pt.x, vy - sA.pt.y));
          const uyA = (vy - sA.pt.y) / Math.max(1e-6, Math.hypot(vx - sA.pt.x, vy - sA.pt.y));
          const uxB = (sB.pt.x - vx) / Math.max(1e-6, Math.hypot(sB.pt.x - vx, sB.pt.y - vy));
          const uyB = (sB.pt.y - vy) / Math.max(1e-6, Math.hypot(sB.pt.x - vx, sB.pt.y - vy));
          const contDot = uxA * uxB + uyA * uyB;

          if (contDot > 0.52 && (!bestPair || contDot > bestPair.dot)) {
            bestPair = {
              inRef: rA,
              outRef: rB,
              pIn: sA.pt,
              pOut: sB.pt,
              dot: contDot,
            };
          }
        }
      }

      if (!bestPair) continue;

      const inPts = bestPair.inRef.arc.rawPts;
      const outPts = bestPair.outRef.arc.rawPts;
      const getInPt = (offsetFromV: number): Point2D | null => {
        if (offsetFromV >= inPts.length) return null;
        return bestPair!.inRef.atStart
          ? inPts[offsetFromV]
          : inPts[inPts.length - 1 - offsetFromV];
      };
      const setInPt = (offsetFromV: number, p: Point2D) => {
        if (offsetFromV >= inPts.length) return;
        if (bestPair!.inRef.atStart) inPts[offsetFromV] = p;
        else inPts[inPts.length - 1 - offsetFromV] = p;
      };
      const getOutPt = (offsetFromV: number): Point2D | null => {
        if (offsetFromV >= outPts.length) return null;
        return bestPair!.outRef.atStart
          ? outPts[offsetFromV]
          : outPts[outPts.length - 1 - offsetFromV];
      };
      const setOutPt = (offsetFromV: number, p: Point2D) => {
        if (offsetFromV >= outPts.length) return;
        if (bestPair!.outRef.atStart) outPts[offsetFromV] = p;
        else outPts[outPts.length - 1 - offsetFromV] = p;
      };

      const p2In = getInPt(2);
      const p1In = getInPt(1);
      const p1Out = getOutPt(1);
      const p2Out = getOutPt(2);

      let vCur: Point2D = { x: vx, y: vy };

      // 2-3 passes of joint 1D smoothing across [p2In, p1In, v, p1Out, p2Out]
      // eliminates staircase steps on BOTH sides of the T-junction seam
      const smoothPasses = (curveOptions.scaleFactor ?? 1) > 1 ? 3 : 2;
      if (p1In && p1Out) {
        let n1In: Point2D = { x: p1In.x, y: p1In.y };
        let n1Out: Point2D = { x: p1Out.x, y: p1Out.y };
        for (let pass = 0; pass < smoothPasses; pass++) {
          const nextIn: Point2D = p2In
            ? {
                x: 0.25 * p2In.x + 0.5 * n1In.x + 0.25 * vCur.x,
                y: 0.25 * p2In.y + 0.5 * n1In.y + 0.25 * vCur.y,
              }
            : n1In;
          const nextV: Point2D = {
            x: 0.25 * n1In.x + 0.5 * vCur.x + 0.25 * n1Out.x,
            y: 0.25 * n1In.y + 0.5 * vCur.y + 0.25 * n1Out.y,
          };
          const nextOut: Point2D = p2Out
            ? {
                x: 0.25 * vCur.x + 0.5 * n1Out.x + 0.25 * p2Out.x,
                y: 0.25 * vCur.y + 0.5 * n1Out.y + 0.25 * p2Out.y,
              }
            : n1Out;
          n1In = nextIn;
          vCur = nextV;
          n1Out = nextOut;
        }
        if (inPts.length > 2) {
          setInPt(1, {
            x: Math.round(n1In.x * 100) / 100,
            y: Math.round(n1In.y * 100) / 100,
          });
        }
        if (outPts.length > 2) {
          setOutPt(1, {
            x: Math.round(n1Out.x * 100) / 100,
            y: Math.round(n1Out.y * 100) / 100,
          });
        }
      }

      const vRelaxed: Point2D = {
        x: Math.round(vCur.x * 100) / 100,
        y: Math.round(vCur.y * 100) / 100,
      };

      const sIn = samplePointAlongOpenArc(inPts, bestPair.inRef.atStart, tSampleDist);
      const sOut = samplePointAlongOpenArc(outPts, bestPair.outRef.atStart, tSampleDist);
      const tx = sOut.pt.x - sIn.pt.x;
      const ty = sOut.pt.y - sIn.pt.y;
      const tLen = Math.hypot(tx, ty);
      if (tLen < 1e-6) continue;
      const dir = { x: tx / tLen, y: ty / tLen };

      // Move all 3 incident arc endpoints identically to vRelaxed so zero gap/overlap forms
      for (const ref of refs) {
        if (ref.atStart) {
          ref.arc.rawPts[0] = vRelaxed;
        } else {
          ref.arc.rawPts[ref.arc.rawPts.length - 1] = vRelaxed;
        }
      }

      if (bestPair.inRef.atStart) {
        bestPair.inRef.arc.startTangentHint = { x: -dir.x, y: -dir.y };
      } else {
        bestPair.inRef.arc.endTangentHint = { x: -dir.x, y: -dir.y };
      }
      if (bestPair.outRef.atStart) {
        bestPair.outRef.arc.startTangentHint = { x: dir.x, y: dir.y };
      } else {
        bestPair.outRef.arc.endTangentHint = { x: dir.x, y: dir.y };
      }
    }
  }

  for (const arc of rawOpenArcs) {
    const anchors = fitOpenTimed(
      arc.rawPts,
      curveOptions,
      {
        startTangentHint: arc.startTangentHint,
        endTangentHint: arc.endTangentHint,
      },
      diagnostics
    );
    const revAnchors = reverseAnchorChain(anchors);

    if (arc.rightLabel >= 0 && anchors.length >= 2) {
      addHalfArc(arc.rightLabel, {
        startV: arc.startV,
        endV: arc.endV,
        startDx: arc.startDx,
        startDy: arc.startDy,
        endDx: arc.endDx,
        endDy: arc.endDy,
        anchors,
        isClosedLoop: false,
        sidePixels: arc.sidePixels,
      });
    }
    if (arc.leftLabel >= 0 && revAnchors.length >= 2) {
      addHalfArc(arc.leftLabel, {
        startV: arc.endV,
        endV: arc.startV,
        startDx: -arc.endDx,
        startDy: -arc.endDy,
        endDx: -arc.startDx,
        endDy: -arc.startDy,
        anchors: revAnchors,
        isClosedLoop: false,
        sidePixels: arc.sidePixels,
      });
    }
  }

  const result = new Map<number, RegionLoop[]>();

  for (const [label, halfArcs] of regionHalfArcs.entries()) {
    const loops: RegionLoop[] = [];
    const outgoing = new Map<number, SharedBezierHalfArc[]>();

    for (const arc of halfArcs) {
      if (arc.isClosedLoop) {
        if (arc.anchors.length >= 2) {
          loops.push({ anchors: arc.anchors, sidePixels: arc.sidePixels });
        }
      } else {
        let list = outgoing.get(arc.startV);
        if (!list) {
          list = [];
          outgoing.set(arc.startV, list);
        }
        list.push(arc);
      }
    }

    const pickOutgoing = (
      candidates: SharedBezierHalfArc[],
      prevDx: number,
      prevDy: number
    ): SharedBezierHalfArc => {
      if (candidates.length === 1) return candidates.pop()!;
      const rightDx = -prevDy;
      const rightDy = prevDx;
      let bestIdx = 0;
      for (let i = 0; i < candidates.length; i++) {
        if (candidates[i].startDx === rightDx && candidates[i].startDy === rightDy) {
          bestIdx = i;
          break;
        }
      }
      const chosen = candidates[bestIdx];
      candidates.splice(bestIdx, 1);
      return chosen;
    };

    for (const [, list] of outgoing.entries()) {
      while (list.length > 0) {
        const first = list.pop()!;
        const loopAnchors: AnchorPoint[] = first.anchors.slice(0, -1).map((a) => ({
          ...a,
          handleIn: { ...a.handleIn },
          handleOut: { ...a.handleOut },
        }));
        let loopSidePixels: [number, number] = first.sidePixels;
        let pendingHandleIn = { ...first.anchors[first.anchors.length - 1].handleIn };
        let currV = first.endV;
        let prevDx = first.endDx;
        let prevDy = first.endDy;

        let safety = halfArcs.length + 2;
        while (currV !== first.startV && safety-- > 0) {
          const nextList = outgoing.get(currV);
          if (!nextList || nextList.length === 0) break;
          const nextArc = pickOutgoing(nextList, prevDx, prevDy);
          if (loopSidePixels[0] < 0 && loopSidePixels[1] < 0) {
            loopSidePixels = nextArc.sidePixels;
          }
          const firstNext = nextArc.anchors[0];
          const isSmoothJoin = areHandlesCollinearSmooth(
            firstNext,
            pendingHandleIn,
            firstNext.handleOut
          );
          loopAnchors.push({
            x: firstNext.x,
            y: firstNext.y,
            handleIn: pendingHandleIn,
            handleOut: { ...firstNext.handleOut },
            type: isSmoothJoin ? 'smooth' : 'corner',
          });
          for (let i = 1; i < nextArc.anchors.length - 1; i++) {
            const pt = nextArc.anchors[i];
            loopAnchors.push({
              ...pt,
              handleIn: { ...pt.handleIn },
              handleOut: { ...pt.handleOut },
            });
          }
          pendingHandleIn = {
            ...nextArc.anchors[nextArc.anchors.length - 1].handleIn,
          };
          currV = nextArc.endV;
          prevDx = nextArc.endDx;
          prevDy = nextArc.endDy;
        }

        if (currV === first.startV && loopAnchors.length >= 2) {
          const isStartSmooth = areHandlesCollinearSmooth(
            loopAnchors[0],
            pendingHandleIn,
            loopAnchors[0].handleOut
          );
          loopAnchors[0] = {
            ...loopAnchors[0],
            handleIn: pendingHandleIn,
            type: isStartSmooth ? 'smooth' : 'corner',
          };
          loops.push({ anchors: loopAnchors, sidePixels: loopSidePixels });
        }
      }
    }

    if (loops.length > 0) {
      result.set(label, loops);
    }
  }

  return result;
}

/**
 * Подготовленный узел иерархии (TASK 015.2). Неизменяемые признаки контура
 * (валидность, площадь, bbox, ссылка на исходные точки) вычисляются один раз
 * при подготовке; дальнейшие проверки вложенности используют
 * ringsStrictlyNestedPrepared() без повторной валидации.
 */
export interface PreparedHierarchyNode<T> {
  /** Исходный элемент (Point2D[] для контуров, AnchorPoint[] для якорей). */
  item: T;
  /** Полигон для геометрических проверок (для anchor — sampled polygon). */
  points: Point2D[];
  /** Индекс исходного элемента во входном массиве (стабильная идентичность). */
  sourceIndex: number;
  absArea: number;
  signedArea: number;
  bbox: ContourBBox;
  parentIndex: number;
  depth: number;
  /**
   * true — контур с самопересечением: сохраняется как самостоятельный корень,
   * но исключается из поиска родителя/кандидатов (не используется как
   * родитель или ребёнок в иерархии; TASK 015.2).
   */
  isolated: boolean;
}

export interface HierarchyResolution<T> {
  /** Группы колец: groups[groupIndex] = массив колец (T — тип кольца). */
  groups: T[][];
  /** Индексы корневых элементов (parentIndex < 0) в массиве nodes после сортировки. */
  rootIndices: number[];
}

/**
 * Фаза подготовки контуров: валидация (isValidContour ровно один раз на контур,
 * включая hasSelfIntersection) + площадь + bbox. Невалидные и слишком малые
 * контуры исключаются.
 */
export function prepareContourHierarchyNodes(
  loops: Point2D[][],
  minArea: number
): PreparedHierarchyNode<Point2D[]>[] {
  const nodes: PreparedHierarchyNode<Point2D[]>[] = [];
  for (let sourceIndex = 0; sourceIndex < loops.length; sourceIndex++) {
    const pts = loops[sourceIndex];
    // Валидация выполняется ровно один раз на контур (TASK 015.2, P1).
    const classification = classifyContour(pts);
    if (classification === 'invalid') continue;
    const signedArea = polygonSignedArea(pts);
    const absArea = Math.abs(signedArea);
    if (absArea < minArea) continue;
    nodes.push({
      item: pts,
      points: pts,
      sourceIndex,
      absArea,
      signedArea,
      bbox: computeContourBBox(pts),
      parentIndex: -1,
      depth: 0,
      isolated: classification === 'self-intersecting',
    });
  }
  return nodes;
}

/**
 * Фаза иерархии: сортировка по убыванию площади, поиск минимального по площади
 * строго содержащего родителя (bbox-предфильтр + пространственный индекс для
 * больших наборов), ранний выход. Проверка вложенности — ringsStrictlyNestedPrepared
 * (без повторной валидации: узлы уже прошли isValidContour в фазе подготовки).
 */
export function resolvePreparedHierarchy<T>(
  nodes: PreparedHierarchyNode<T>[]
): HierarchyResolution<T> {
  // По убыванию площади: родитель (большая площадь) обрабатывается раньше потомка.
  nodes.sort((a, b) => b.absArea - a.absArea);

  const n = nodes.length;
  // P-4: порог использования пространственного индекса. Для небольшого
  // числа контуров накладные расходы на постройку индекса и Set-перевірку
  // превышают выгоду — тогда используем прямой перебор с bbox-предфильтром.
  const USE_SPATIAL_THRESHOLD = 1000;
  let spatialIndex: ContourSpatialIndex | null = null;
  if (n >= USE_SPATIAL_THRESHOLD) {
    spatialIndex = buildContourSpatialIndex(
      nodes.map((node) => ({ bbox: node.bbox }))
    );
  }

  for (let i = 0; i < n; i++) {
    const child = nodes[i];
    let bestParentIndex = -1;

    // Самопересекающиеся контуры не ищут родителя и не участвуют в
    // вложенности — остаются самостоятельными корнями (TASK 015.2).
    if (child.isolated) continue;

    let spatialCands: Set<number> | null = null;
    if (spatialIndex) {
      spatialCands = new Set<number>(queryContourSpatialIndex(spatialIndex, child.bbox));
    }

    // valid отсортирован по убыванию площади: j от i-1 к 0 — от меньшей
    // площади к большей среди кандидатов; первое строгое вложение —
    // минимальный по площади подходящий родитель.
    for (let j = i - 1; j >= 0; j--) {
      if (spatialCands && !spatialCands.has(j)) continue;
      const cand = nodes[j];
      if (cand.isolated) continue;
      if (cand.absArea <= child.absArea) continue;
      if (!spatialIndex && !bboxesStrictlyContain(child.bbox, cand.bbox)) continue;
      if (!ringsStrictlyNestedPrepared(child.points, cand.points)) continue;
      bestParentIndex = j;
      break;
    }

    if (bestParentIndex >= 0) {
      child.parentIndex = bestParentIndex;
      child.depth = nodes[bestParentIndex].depth + 1;
    }
  }

  const grouped = new Map<number, T[]>();
  const rootIndices: number[] = [];
  for (let i = 0; i < n; i++) {
    if (nodes[i].parentIndex < 0) rootIndices.push(i);
    if (nodes[i].depth % 2 === 0) {
      grouped.set(i, [nodes[i].item]);
    } else if (nodes[i].parentIndex >= 0) {
      const parentGroup = grouped.get(nodes[i].parentIndex);
      if (parentGroup) {
        parentGroup.push(nodes[i].item);
      }
    }
  }

  return { groups: Array.from(grouped.values()), rootIndices };
}

export function buildContourHierarchy(
  loops: Point2D[][],
  minArea: number
): Point2D[][][] {
  return resolvePreparedHierarchy(prepareContourHierarchyNodes(loops, minArea)).groups;
}

function edt1d(f: Float32Array, n: number, d: Float32Array): void {
  const v = new Int32Array(n);
  const z = new Float32Array(n + 1);
  let k = 0;
  v[0] = 0;
  z[0] = -Infinity;
  z[1] = Infinity;

  for (let q = 1; q < n; q++) {
    let s =
      (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    while (s <= z[k]) {
      k--;
      s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    }
    k++;
    v[k] = q;
    z[k] = s;
    z[k + 1] = Infinity;
  }

  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1] < q) k++;
    const dx = q - v[k];
    d[q] = dx * dx + f[v[k]];
  }
}

export function computeMaskOutwardOffset(
  mask: Uint8Array,
  width: number,
  height: number,
  offsetRadius: number
): { mask: Uint8Array; width: number; height: number; pad: number } {
  const r = Math.max(0, offsetRadius);
  const pad = Math.ceil(r) + 2;
  const pw = width + pad * 2;
  const ph = height + pad * 2;

  if (r < 0.5) {
    const out = new Uint8Array(pw * ph);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        out[(y + pad) * pw + (x + pad)] = mask[y * width + x];
      }
    }
    return { mask: out, width: pw, height: ph, pad };
  }

  const INF = 1e9;
  const grid = new Float32Array(pw * ph).fill(INF);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (mask[y * width + x] === 1) {
        grid[(y + pad) * pw + (x + pad)] = 0;
      }
    }
  }

  const colIn = new Float32Array(ph);
  const colOut = new Float32Array(ph);
  for (let x = 0; x < pw; x++) {
    for (let y = 0; y < ph; y++) colIn[y] = grid[y * pw + x];
    edt1d(colIn, ph, colOut);
    for (let y = 0; y < ph; y++) grid[y * pw + x] = colOut[y];
  }

  const rowIn = new Float32Array(pw);
  const rowOut = new Float32Array(pw);
  for (let y = 0; y < ph; y++) {
    const rowOff = y * pw;
    for (let x = 0; x < pw; x++) rowIn[x] = grid[rowOff + x];
    edt1d(rowIn, pw, rowOut);
    for (let x = 0; x < pw; x++) grid[rowOff + x] = rowOut[x];
  }

  const rSq = r * r;
  const outMask = new Uint8Array(pw * ph);
  for (let i = 0; i < pw * ph; i++) {
    if (grid[i] <= rSq) outMask[i] = 1;
  }

  return { mask: outMask, width: pw, height: ph, pad };
}

/**
 * Аппроксимирует замкнутый Bezier-контур anchors полигоном для проверки
 * вложенности: прямые сегменты (handleOut/handleIn совпадают с anchor с
 * допуском 0.01) — одно ребро, криволинейные — две внутренние точки при
 * t = 0.33 и t = 0.67. TASK 015.1/015.2: fitting не меняется; строгая
 * гарантия даётся только для этого sampled polygon, не для точной кривой.
 */
export function sampleAnchorsPolygon(anchors: AnchorPoint[]): Point2D[] {
  const n = anchors.length;
  const pts: Point2D[] = [];
  for (let i = 0; i < n; i++) {
    const a = anchors[i];
    const b = anchors[(i + 1) % n];
    const isLine =
      Math.abs(a.handleOut.x - a.x) < 0.01 &&
      Math.abs(a.handleOut.y - a.y) < 0.01 &&
      Math.abs(b.handleIn.x - b.x) < 0.01 &&
      Math.abs(b.handleIn.y - b.y) < 0.01;
    pts.push({ x: a.x, y: a.y });
    if (!isLine) {
      pts.push(evaluateCubicBezier(a, a.handleOut, b.handleIn, b, 0.33));
      pts.push(evaluateCubicBezier(a, a.handleOut, b.handleIn, b, 0.67));
    }
  }
  return pts;
}

/**
 * Фаза подготовки anchor-контуров: sampled polygon, валидация (ровно один
 * раз на контур), площадь, bbox. keepSmallLoop сохраняет мелкие петли,
 * если срабатывает защита TASK 013.
 */
export function prepareAnchorContourHierarchyNodes(
  loops: RegionLoop[],
  minArea: number,
  keepSmallLoop: ((loop: RegionLoop) => boolean) | null = null
): PreparedHierarchyNode<AnchorPoint[]>[] {
  const nodes: PreparedHierarchyNode<AnchorPoint[]>[] = [];
  for (let sourceIndex = 0; sourceIndex < loops.length; sourceIndex++) {
    const loop = loops[sourceIndex];
    const samplePoly = sampleAnchorsPolygon(loop.anchors);
    // Валидация выполняется ровно один раз на контур (TASK 015.2, P1).
    const classification = classifyContour(samplePoly);
    if (classification === 'invalid') continue;
    const signedArea = polygonSignedArea(samplePoly);
    const absArea = Math.abs(signedArea);
    if (absArea < minArea && (keepSmallLoop === null || !keepSmallLoop(loop))) continue;
    nodes.push({
      item: loop.anchors,
      points: samplePoly,
      sourceIndex,
      absArea,
      signedArea,
      bbox: computeContourBBox(samplePoly),
      parentIndex: -1,
      depth: 0,
      isolated: classification === 'self-intersecting',
    });
  }
  return nodes;
}

export function buildAnchorContourHierarchy(
  loops: RegionLoop[],
  minArea: number,
  keepSmallLoop: ((loop: RegionLoop) => boolean) | null = null
): AnchorPoint[][][] {
  return resolvePreparedHierarchy(
    prepareAnchorContourHierarchyNodes(loops, minArea, keepSmallLoop)
  ).groups;
}

function scaleAnchors(
  anchors: AnchorPoint[],
  scaleX: number,
  scaleY: number,
  offsetX = 0,
  offsetY = 0
): AnchorPoint[] {
  const round2 = (n: number) => Math.round(n * 100) / 100;
  return anchors.map((pt) => ({
    x: round2((pt.x - offsetX) * scaleX),
    y: round2((pt.y - offsetY) * scaleY),
    handleIn: {
      x: round2((pt.handleIn.x - offsetX) * scaleX),
      y: round2((pt.handleIn.y - offsetY) * scaleY),
    },
    handleOut: {
      x: round2((pt.handleOut.x - offsetX) * scaleX),
      y: round2((pt.handleOut.y - offsetY) * scaleY),
    },
    type: pt.type,
  }));
}

/**
 * Островки от этого размера могут защищаться от растворения (TASK 013).
 * 6 prep px — нижняя граница диапазона 6–8: сохраняет зрачок 2×3 px даже при
 * supersample=1 (6 px) и мелкие 6–7-px детали line-art/detailed; шумовой крап
 * 1–5 px растворяется.
 */
export const PROTECTED_ISLAND_MIN_PIXELS = 6;

/** Минимальный fill-ratio bbox защищаемого островка (компактность, как в C-2). */
export const PROTECTED_ISLAND_MIN_FILL = 0.25;

/** Максимальная вытянутость bbox защищаемого островка (max/min стороны). */
export const PROTECTED_ISLAND_MAX_ASPECT = 4;

/**
 * Доля контактов с двумя главными соседями, при которой островок считается
 * «прослойкой» между ними (TASK 013): если его цвет — смесь цветов этих двух
 * соседей (отрезок RGB, как в C-1), это антиалиасинговая кайма, а не деталь.
 */
export const PROTECTED_ISLAND_SLIVER_TOP2_SHARE = 0.8;

/**
 * Максимальная «толщина» (площадь / длинная сторона bbox) blend-прослойки,
 * для которой blend-тест может отклонить защиту (TASK 013.1).
 *
 * Антиалиасинговая кайма между двумя областями — это узкая полоса толщиной
 * 1–3 px (по probe на реальных PNG: медиана 2.0–2.3 px, p90 ≤ 3.4 px).
 * Компактный элемент с собственной площадью ≥ 4 px по короткой стороне
 * (например, серая деталь 4×4 между чёрной и белой областями) не является
 * каймой и защищается как самостоятельный цвет — даже если его цвет
 * геометрически лежит на RGB-отрезке соседей.
 */
export const PROTECTED_ISLAND_SLIVER_MAX_THICKNESS = 3;

/** ΔE76 между островком и его главным соседом, выше которого островок — контрастный. */
export const ISLAND_CONTRAST_DELTA_E = 24;

/** Геометрия blend-теста краевой прослойки (в духе C-1/TASK 012). */
const ISLAND_BLEND_SEG_DIST_SQ = 26 * 26;
const ISLAND_BLEND_PAIR_DIST_SQ = 40 * 40;

/** Защита мелких контрастных элементов (буквы, гербы, точки глаз) от растворения. */
export interface SmallIslandGuard {
  /** Палитра цветов по меткам ярлыков (RGB 0–255). */
  palette: readonly RgbColor[];
  /** Маска зон мелкой детализации в координатах ярлыков (1 — деталь) или null. */
  highDetailMask: Uint8Array | null;
}

/** Геометрия и окружение компонента-островка для единого правила защиты (TASK 013). */
interface IslandSample {
  /** Площадь компонента, prep-пиксели. */
  size: number;
  /** Пикселей компонента в highDetailMask. */
  maskPixels: number;
  /** Отношение площади к площади bbox. */
  fill: number;
  /** Вытянутость bbox: max(w,h)/min(w,h). */
  aspect: number;
  /** «Толщина» компонента: площадь / длинная сторона bbox (TASK 013.1). */
  thickness: number;
  /** Самый частый соседний ярлык (−1 — соседей нет). */
  mainNeighbour: number;
  /** Второй по частоте соседний ярлык (−1 — нет). */
  secondNeighbour: number;
  /** Доля контактов с двумя главными соседями от всех контактов (1 — один сосед). */
  top2Share: number;
}

function buildIslandSample(
  compIndices: readonly number[],
  width: number,
  height: number,
  mask: Uint8Array | null,
  neighbourContacts: ReadonlyMap<number, number>
): IslandSample {
  let minX = width;
  let maxX = -1;
  let minY = height;
  let maxY = -1;
  let maskPixels = 0;
  for (let k = 0; k < compIndices.length; k++) {
    const idx = compIndices[k];
    const x = idx % width;
    const y = (idx - x) / width;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (mask !== null && mask[idx] === 1) maskPixels++;
  }
  const size = compIndices.length;
  const bw = Math.max(1, maxX - minX + 1);
  const bh = Math.max(1, maxY - minY + 1);
  const fill = size / (bw * bh);
  const aspect = Math.max(bw, bh) / Math.min(bw, bh);
  const thickness = size / Math.max(bw, bh);

  let main = -1;
  let second = -1;
  let c1 = 0;
  let c2 = 0;
  let total = 0;
  for (const [label, count] of neighbourContacts) {
    total += count;
    if (count > c1) {
      second = main;
      c2 = c1;
      main = label;
      c1 = count;
    } else if (count > c2) {
      second = label;
      c2 = count;
    }
  }
  const top2Share = total > 0 ? (c1 + c2) / total : 1;
  return {
    size,
    maskPixels,
    fill,
    aspect,
    thickness,
    mainNeighbour: main,
    secondNeighbour: second,
    top2Share,
  };
}

/** Точка-цвет лежит на отрезке RGB между двумя соседями (антиалиасинговая смесь). */
function isBlendColorBetween(island: RgbColor, a: RgbColor, b: RgbColor): boolean {
  const abx = a.r - b.r;
  const aby = a.g - b.g;
  const abz = a.b - b.b;
  if (abx * abx + aby * aby + abz * abz < ISLAND_BLEND_PAIR_DIST_SQ) return false;
  const vx = b.r - a.r;
  const vy = b.g - a.g;
  const vz = b.b - a.b;
  const lenSq = vx * vx + vy * vy + vz * vz;
  if (lenSq < 1e-6) return false;
  const t = Math.max(
    0,
    Math.min(1, ((island.r - a.r) * vx + (island.g - a.g) * vy + (island.b - a.b) * vz) / lenSq)
  );
  const dx = island.r - (a.r + t * vx);
  const dy = island.g - (a.g + t * vy);
  const dz = island.b - (a.b + t * vz);
  return t >= 0.05 && t <= 0.95 && dx * dx + dy * dy + dz * dz <= ISLAND_BLEND_SEG_DIST_SQ;
}

/**
 * Единое правило защиты мелкого островка от растворения (TASK 013):
 *   1) размер ≥ PROTECTED_ISLAND_MIN_PIXELS;
 *   2) компактность: fill-ratio bbox ≥ 0.25 и вытянутость ≤ 4 (как в C-2);
 *   3) не узкая краевая прослойка: если ≥ 80 % контактов приходится на двух
 *      главных соседей, цвет островка лежит на RGB-отрезке между ними И
 *      толщина (area / длинная сторона bbox) ≤ 3 — это антиалиасинговая кайма,
 *      не защищается даже в highDetailMask. Более широкий компактный элемент
 *      с цветом-смесью (толщина ≥ 4 px, например серая деталь между чёрной и
 *      белой областями) — самостоятельный цвет и защищается (TASK 013.1);
 *   4) основание защиты: большинство пикселей в highDetailMask ИЛИ ΔE76 к
 *      главному соседу > 24.
 */
function isProtectedIsland(
  sample: IslandSample,
  islandLabel: number,
  guard: SmallIslandGuard,
  paletteLabs: Lab[]
): boolean {
  if (sample.size < PROTECTED_ISLAND_MIN_PIXELS) return false;
  if (sample.fill < PROTECTED_ISLAND_MIN_FILL) return false;
  if (sample.aspect > PROTECTED_ISLAND_MAX_ASPECT) return false;

  if (
    sample.thickness <= PROTECTED_ISLAND_SLIVER_MAX_THICKNESS &&
    sample.secondNeighbour >= 0 &&
    sample.top2Share >= PROTECTED_ISLAND_SLIVER_TOP2_SHARE
  ) {
    const islandRgb = guard.palette[islandLabel];
    const aRgb = guard.palette[sample.mainNeighbour];
    const bRgb = guard.palette[sample.secondNeighbour];
    if (islandRgb && aRgb && bRgb && isBlendColorBetween(islandRgb, aRgb, bRgb)) {
      return false;
    }
  }

  if (guard.highDetailMask && sample.maskPixels * 2 >= sample.size) return true;

  if (sample.mainNeighbour < 0) return false;
  const island = paletteLabs[islandLabel];
  const neighbour = paletteLabs[sample.mainNeighbour];
  if (!island || !neighbour) return false;
  return deltaE(island, neighbour) > ISLAND_CONTRAST_DELTA_E;
}

/**
 * Маска пикселей защищённых мелких островков: компоненты меньше `maxPixels`
 * пикселей, сохраняемые правилом `isProtectedIsland`. Используется для
 * гарантированного удержания контура (TASK 013.1): цикл региона, граница
 * которого касается защищённого пикселя (по пикселям-свидетелям crack-рёбер,
 * без point-in-polygon), не отсекается порогом площади `minArea`.
 */
export function collectProtectedIslandMask(
  labels: Int16Array,
  width: number,
  height: number,
  maxPixels: number,
  guard: SmallIslandGuard
): Uint8Array {
  const total = width * height;
  const protectedMask = new Uint8Array(total);
  if (total === 0 || maxPixels <= 0) return protectedMask;

  const paletteLabs = guard.palette.map((color) => rgbToLab(color.r, color.g, color.b));
  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);

  for (let start = 0; start < total; start++) {
    if (visited[start]) continue;
    const label = labels[start];
    if (label < 0) {
      visited[start] = 1;
      continue;
    }

    let head = 0;
    let tail = 0;
    queue[tail++] = start;
    visited[start] = 1;
    while (head < tail) {
      const idx = queue[head++];
      const x = idx % width;
      const y = (idx - x) / width;
      if (x > 0 && !visited[idx - 1] && labels[idx - 1] === label) {
        visited[idx - 1] = 1;
        queue[tail++] = idx - 1;
      }
      if (x + 1 < width && !visited[idx + 1] && labels[idx + 1] === label) {
        visited[idx + 1] = 1;
        queue[tail++] = idx + 1;
      }
      if (y > 0 && !visited[idx - width] && labels[idx - width] === label) {
        visited[idx - width] = 1;
        queue[tail++] = idx - width;
      }
      if (y + 1 < height && !visited[idx + width] && labels[idx + width] === label) {
        visited[idx + width] = 1;
        queue[tail++] = idx + width;
      }
    }

    if (tail >= maxPixels) continue;
    const component = Array.from(queue.subarray(0, tail));

    const neighbourCounts = new Map<number, number>();
    for (const idx of component) {
      const x = idx % width;
      const y = (idx - x) / width;
      const around = [
        x > 0 ? labels[idx - 1] : -1,
        x + 1 < width ? labels[idx + 1] : -1,
        y > 0 ? labels[idx - width] : -1,
        y + 1 < height ? labels[idx + width] : -1,
      ];
      for (const nl of around) {
        if (nl >= 0 && nl !== label) {
          neighbourCounts.set(nl, (neighbourCounts.get(nl) ?? 0) + 1);
        }
      }
    }
    const sample = buildIslandSample(
      component,
      width,
      height,
      guard.highDetailMask,
      neighbourCounts
    );
    if (sample.mainNeighbour < 0) continue;

    if (isProtectedIsland(sample, label, guard, paletteLabs)) {
      for (const idx of component) protectedMask[idx] = 1;
    }
  }

  return protectedMask;
}

/**
 * Точки-представители защищённых мелких островков (совместимый API TASK 013):
 * ближайший к центроиду пиксель каждого защищённого компонента.
 * Само удержание контура в `traceQuantizedToDocument` теперь основано на
 * `collectProtectedIslandMask` и пикселях-свидетелях циклов (TASK 013.1).
 */
export function collectProtectedIslandPoints(
  labels: Int16Array,
  width: number,
  height: number,
  maxPixels: number,
  guard: SmallIslandGuard
): Point2D[] {
  const points: Point2D[] = [];
  const protectedMask = collectProtectedIslandMask(labels, width, height, maxPixels, guard);
  const total = width * height;
  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);
  for (let start = 0; start < total; start++) {
    if (protectedMask[start] === 0 || visited[start] === 1) continue;
    let head = 0;
    let tail = 0;
    queue[tail++] = start;
    visited[start] = 1;
    let sumX = 0;
    let sumY = 0;
    while (head < tail) {
      const idx = queue[head++];
      const x = idx % width;
      const y = (idx - x) / width;
      sumX += x;
      sumY += y;
      if (x > 0 && protectedMask[idx - 1] === 1 && visited[idx - 1] === 0) {
        visited[idx - 1] = 1;
        queue[tail++] = idx - 1;
      }
      if (x + 1 < width && protectedMask[idx + 1] === 1 && visited[idx + 1] === 0) {
        visited[idx + 1] = 1;
        queue[tail++] = idx + 1;
      }
      if (y > 0 && protectedMask[idx - width] === 1 && visited[idx - width] === 0) {
        visited[idx - width] = 1;
        queue[tail++] = idx - width;
      }
      if (y + 1 < height && protectedMask[idx + width] === 1 && visited[idx + width] === 0) {
        visited[idx + width] = 1;
        queue[tail++] = idx + width;
      }
    }
    const cx = sumX / tail;
    const cy = sumY / tail;
    let nearIdx = queue[0];
    let nearD = Infinity;
    for (let k = 0; k < tail; k++) {
      const idx = queue[k];
      const x = idx % width;
      const y = (idx - x) / width;
      const d = (x - cx) * (x - cx) + (y - cy) * (y - cy);
      if (d < nearD) {
        nearD = d;
        nearIdx = idx;
      }
    }
    const x = nearIdx % width;
    points.push({ x: x + 0.5, y: (nearIdx - x) / width + 0.5 });
  }
  return points;
}

/* ------------------------------------------------------------------ */
/*  Общие шаги очистки labels (TASK 011)                               */
/*  Используются и vectorDoc (traceQuantizedToDocument), и contourDoc   */
/*  (buildSingleLineBezierContours); специфичные для документа шаги     */
/*  (thin-detail pass, suppressAntialiasFringe) остаются раздельными.   */
/* ------------------------------------------------------------------ */

/**
 * Копия карты ярлыков с маскированием фона квантования (в −1).
 * Общий шаг обоих документов; contourDoc дополнительно применяет rugMask
 * (обратный маппинг prep → рабочий растр) уже поверх результата.
 */
export function maskBackgroundLabels(
  sourceLabels: Int16Array,
  outerBackgroundMask: Uint8Array | null,
  backgroundClusterIndex: number | null
): Int16Array {
  const out = new Int16Array(sourceLabels);
  if (outerBackgroundMask) {
    for (let i = 0; i < out.length; i++) {
      if (outerBackgroundMask[i] === 1) out[i] = -1;
    }
  } else if (backgroundClusterIndex !== null) {
    for (let i = 0; i < out.length; i++) {
      if (out[i] === backgroundClusterIndex) out[i] = -1;
    }
  }
  return out;
}

/**
 * Guard защиты мелких островков при растворении (ΔE > 24 или зона
 * highDetailMask). `preserveSmallDetails === false` отключает защиту.
 */
export function createSmallIslandGuard(
  paletteHex: readonly string[],
  highDetailMask: Uint8Array | null,
  preserveSmallDetails: boolean
): SmallIslandGuard | null {
  if (!preserveSmallDetails) return null;
  return { palette: paletteHex.map((hex) => hexToRgb(hex)), highDetailMask };
}

/**
 * Единый порог растворения мелких компонент (TASK 013, prep-пиксели):
 *   max(MIN_ISLAND_DISSOLVE_MIN_PIXELS,
 *       floor(detailThreshold * MIN_ISLAND_DISSOLVE_FACTOR * areaScale)).
 *
 * Одинаков для vectorDoc и contourDoc (ранее vectorDoc использовал 0.65 → 31 px,
 * contourDoc — 1.0 → 48 px): оба документа строятся по одним и тем же
 * растворённым labels, а защищённые островки (`isProtectedIsland`) сохраняются
 * независимо от порога. Различие документов — только в специфичных шагах
 * очистки (thin-detail pass и suppressAntialiasFringe), не в пороге.
 */
export const MIN_ISLAND_DISSOLVE_FACTOR = 1.0;
export const MIN_ISLAND_DISSOLVE_MIN_PIXELS = 2;

export function resolveMinIslandPixels(detailThreshold: number, areaScale: number): number {
  return Math.max(
    MIN_ISLAND_DISSOLVE_MIN_PIXELS,
    Math.floor(detailThreshold * MIN_ISLAND_DISSOLVE_FACTOR * areaScale)
  );
}

/**
 * Растворяет компоненты ярлыков меньше `minPixels` в самого частого соседа.
 * С `guard` контрастные островки (ΔE к соседу > 24) и островки в зоне мелкой
 * детализации (большинство пикселей в маске) оставляются, если их не меньше
 * PROTECTED_ISLAND_MIN_PIXELS пикселей. Используется и слоевой трассировкой
 * (`traceQuantizedToDocument`), и контурным графом (`buildSingleLineBezierContours`).
 */
export function dissolveSmallLabelComponents(
  sourceLabels: Int16Array,
  width: number,
  height: number,
  minPixels: number,
  guard: SmallIslandGuard | null = null
): Int16Array {
  const out = new Int16Array(sourceLabels);
  if (minPixels <= 1) return out;
  const paletteLabs: Lab[] = guard
    ? guard.palette.map((color) => rgbToLab(color.r, color.g, color.b))
    : [];

  const total = width * height;
  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);
  const compIndices: number[] = [];

  for (let start = 0; start < total; start++) {
    if (visited[start]) continue;
    const label = out[start];
    if (label < 0) {
      visited[start] = 1;
      continue;
    }

    let head = 0;
    let tail = 0;
    queue[tail++] = start;
    visited[start] = 1;
    compIndices.length = 0;

    while (head < tail) {
      const idx = queue[head++];
      compIndices.push(idx);
      const x = idx % width;
      const y = (idx - x) / width;

      if (x > 0) {
        const nb = idx - 1;
        if (!visited[nb] && out[nb] === label) {
          visited[nb] = 1;
          queue[tail++] = nb;
        }
      }
      if (x + 1 < width) {
        const nb = idx + 1;
        if (!visited[nb] && out[nb] === label) {
          visited[nb] = 1;
          queue[tail++] = nb;
        }
      }
      if (y > 0) {
        const nb = idx - width;
        if (!visited[nb] && out[nb] === label) {
          visited[nb] = 1;
          queue[tail++] = nb;
        }
      }
      if (y + 1 < height) {
        const nb = idx + width;
        if (!visited[nb] && out[nb] === label) {
          visited[nb] = 1;
          queue[tail++] = nb;
        }
      }
    }

    if (compIndices.length < minPixels) {
      const nbCounts = new Map<number, number>();
      for (let k = 0; k < compIndices.length; k++) {
        const idx = compIndices[k];
        const x = idx % width;
        const y = (idx - x) / width;
        const nbs = [
          x > 0 ? out[idx - 1] : -2,
          x + 1 < width ? out[idx + 1] : -2,
          y > 0 ? out[idx - width] : -2,
          y + 1 < height ? out[idx + width] : -2,
        ];
        for (const nbLabel of nbs) {
          if (nbLabel >= 0 && nbLabel !== label) {
            nbCounts.set(nbLabel, (nbCounts.get(nbLabel) ?? 0) + 1);
          }
        }
      }
      let bestLabel = -1;
      let bestCount = 0;
      for (const [nbLabel, cnt] of nbCounts.entries()) {
        if (cnt > bestCount) {
          bestCount = cnt;
          bestLabel = nbLabel;
        }
      }
      let protectedIsland = false;
      if (guard !== null && bestLabel >= 0 && label < paletteLabs.length) {
        const sample = buildIslandSample(
          compIndices,
          width,
          height,
          guard.highDetailMask,
          nbCounts
        );
        protectedIsland = isProtectedIsland(sample, label, guard, paletteLabs);
      }
      if (bestLabel >= 0 && !protectedIsland) {
        for (let k = 0; k < compIndices.length; k++) {
          out[compIndices[k]] = bestLabel;
        }
      }
    }
  }

  return out;
}

/**
 * Hierarchical Stacking Topology ("Наложение / Подложка"):
 * Orders layers darkest/largest underlay -> lightest/smallest highlights on top.
 * Lower layers smoothly cover underneath touching/enclosed higher-rank layers (no interior
 * seam cuts), while naturally preserving holes wherever a darker lower-rank feature
 * (like a pupil inside a white eye) sits inside an upper layer.
 */
function extractStackedRegionBezierLoops(
  cleanedLabels: Int16Array,
  width: number,
  height: number,
  orderedClusters: number[],
  curveOptions: CurveFitOptions,
  diagnostics?: VectorizationDiagnosticsSink
): Map<number, RegionLoop[]> {
  const total = width * height;
  const maxLabel = Math.max(0, ...orderedClusters) + 1;
  const rankOfLabel = new Int16Array(maxLabel).fill(-1);
  for (let r = 0; r < orderedClusters.length; r++) {
    rankOfLabel[orderedClusters[r]] = r;
  }

  const rankGrid = new Int16Array(total);
  for (let i = 0; i < total; i++) {
    const l = cleanedLabels[i];
    rankGrid[i] = l >= 0 && l < maxLabel ? rankOfLabel[l] : -1;
  }

  const result = new Map<number, RegionLoop[]>();
  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);
  const compIndices: number[] = [];

  for (let r = 0; r < orderedClusters.length; r++) {
    const clusterIdx = orderedClusters[r];
    const mask = new Uint8Array(total);
    let anySet = false;

    if (r === orderedClusters.length - 1) {
      for (let i = 0; i < total; i++) {
        if (rankGrid[i] === r) {
          mask[i] = 1;
          anySet = true;
        }
      }
    } else {
      visited.fill(0);
      for (let start = 0; start < total; start++) {
        if (visited[start] || rankGrid[start] < r) continue;

        let head = 0;
        let tail = 0;
        queue[tail++] = start;
        visited[start] = 1;
        compIndices.length = 0;
        let touchesSelfRank = rankGrid[start] === r;

        while (head < tail) {
          const idx = queue[head++];
          compIndices.push(idx);
          if (rankGrid[idx] === r) touchesSelfRank = true;

          const x = idx % width;
          const y = (idx - x) / width;

          if (x > 0) {
            const nb = idx - 1;
            if (!visited[nb] && rankGrid[nb] >= r) {
              visited[nb] = 1;
              queue[tail++] = nb;
            }
          }
          if (x + 1 < width) {
            const nb = idx + 1;
            if (!visited[nb] && rankGrid[nb] >= r) {
              visited[nb] = 1;
              queue[tail++] = nb;
            }
          }
          if (y > 0) {
            const nb = idx - width;
            if (!visited[nb] && rankGrid[nb] >= r) {
              visited[nb] = 1;
              queue[tail++] = nb;
            }
          }
          if (y + 1 < height) {
            const nb = idx + width;
            if (!visited[nb] && rankGrid[nb] >= r) {
              visited[nb] = 1;
              queue[tail++] = nb;
            }
          }
        }

        // Only fill connected union components anchored to at least 1 pixel of this cluster
        // (avoids painting duplicate silhouettes underneath completely separate islands)
        if (touchesSelfRank) {
          for (let k = 0; k < compIndices.length; k++) {
            mask[compIndices[k]] = 1;
          }
          anySet = true;
        }
      }
    }

    if (!anySet) continue;

    const polyLoops = extractClosedLoopsFromMask(mask, width, height);
    if (polyLoops.length === 0) continue;

    /* Свидетели сторон цикла (TASK 013.1): для первого невырожденного ребра
       полигона берём пиксели слева и справа от его середины. */
    const sidePixelsForMaskLoop = (poly: Point2D[]): [number, number] => {
      const n = poly.length;
      for (let i = 0; i < n; i++) {
        const a = poly[i];
        const b = poly[(i + 1) % n];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        if (dx === 0 && dy === 0) continue;
        const mx = (a.x + b.x) * 0.5;
        const my = (a.y + b.y) * 0.5;
        const pick = (side: 'left' | 'right'): number => {
          const nx = side === 'right' ? -dy : dy;
          const ny = side === 'right' ? dx : -dx;
          const px = Math.floor(mx + nx * 0.5);
          const py = Math.floor(my + ny * 0.5);
          if (px < 0 || py < 0 || px >= width || py >= height) return -1;
          return py * width + px;
        };
        return [pick('left'), pick('right')];
      }
      return [-1, -1];
    };

    const loopsForCluster: RegionLoop[] = [];
    for (const pts of polyLoops) {
      const anchors = fitClosedTimed(pts, curveOptions, false, diagnostics);
      if (anchors.length < 2) continue;
      loopsForCluster.push({ anchors, sidePixels: sidePixelsForMaskLoop(pts) });
    }
    if (loopsForCluster.length > 0) {
      result.set(clusterIdx, loopsForCluster);
    }
  }

  return result;
}

export function traceQuantizedToDocument(
  quantized: QuantizedResult,
  outputWidth: number,
  outputHeight: number,
  settings: TraceSettings,
  documentName = 'Векторный макет',
  scaleFactor = 1,
  highDetailMask: Uint8Array | null = null,
  diagnostics?: VectorizationDiagnosticsSink
): VectorDocument {
  const {
    width,
    height,
    palette,
    labels,
    backgroundClusterIndex,
    outerBackgroundMask,
    pixelCounts,
  } = quantized;
  const islandGuard: SmallIslandGuard | null = createSmallIslandGuard(
    palette,
    highDetailMask,
    settings.preserveSmallDetails !== false
  );
  const scaleX = outputWidth / width;
  const scaleY = outputHeight / height;
  const areaScale = scaleFactor * scaleFactor;
  const hasOuterMask = outerBackgroundMask !== null && outerBackgroundMask !== undefined;

  const baseClusters = palette
    .map((_, idx) => idx)
    .filter((idx) =>
      hasOuterMask
        ? pixelCounts[idx] > 0
        : idx !== backgroundClusterIndex && pixelCounts[idx] > 0
    );

  const topologyMode = settings.topologyMode ?? 'cutout';
  const luminanceOf = (idx: number) => {
    const { r, g, b } = hexToRgb(palette[idx]);
    return 0.299 * r + 0.587 * g + 0.114 * b;
  };

  // In stacking mode, render darkest/largest underlay first -> brightest highlights on top
  const clusterIndices =
    topologyMode === 'stacking'
      ? [...baseClusters].sort((a, b) => {
          const lumDiff = luminanceOf(a) - luminanceOf(b);
          if (Math.abs(lumDiff) > 14) return lumDiff;
          return pixelCounts[b] - pixelCounts[a];
        })
      : [...baseClusters].sort((a, b) => pixelCounts[b] - pixelCounts[a]);

  const curveOptions: CurveFitOptions = {
    curveMode: settings.curveMode ?? 'auto',
    smoothing: settings.smoothing,
    simplifyTolerance: settings.simplifyTolerance,
    cornerAngle: settings.cornerAngle,
    scaleFactor,
  };

  /* Общая очистка (TASK 011): маскирование фона квантования — общий шаг
     с contourDoc; далее специфика vectorDoc: thin-detail pass и dissolve. */
  const maskedLabels = maskBackgroundLabels(labels, outerBackgroundMask, backgroundClusterIndex);

  /* Диагностика: число компонент до обработки тонких деталей. */
  if (diagnostics) {
    diagnostics.addCount(
      'componentsBeforeThin',
      countLabelComponents(maskedLabels, width, height)
    );
  }

  // Hybrid Thin-Detail Pass: extract elongated thin whiskers/hair highlights as crisp Bezier strokes
  // BEFORE small-detail dissolution wipes them out!
  let thinStrokesByCluster = new Map<number, ExtractedThinStroke[]>();
  let labelsAfterThin: Int16Array = maskedLabels;
  if (settings.thinDetailStrokes !== false) {
    diagnostics?.pushStage('thinDetailExtraction');
    const thinRes = extractThinDetailStrokes(
      maskedLabels,
      width,
      height,
      palette,
      scaleFactor,
      settings.detailThreshold,
      curveOptions,
      settings.thinDetailSensitivity ?? 60
    );
    diagnostics?.popStage();
    labelsAfterThin = thinRes.cleanedLabels;
    for (const s of thinRes.strokes) {
      let arr = thinStrokesByCluster.get(s.clusterIdx);
      if (!arr) {
        arr = [];
        thinStrokesByCluster.set(s.clusterIdx, arr);
      }
      arr.push(s);
    }
    if (diagnostics) {
      diagnostics.addCount(
        'componentsAfterThin',
        countLabelComponents(thinRes.cleanedLabels, width, height)
      );
      let changed = 0;
      for (let i = 0; i < maskedLabels.length; i++) {
        if (maskedLabels[i] !== thinRes.cleanedLabels[i]) changed++;
      }
      diagnostics.addCount('pixelsChangedByThinPass', changed);
      diagnostics.addCount('thinStrokes', thinRes.strokes.length);
      let points = 0;
      for (const s of thinRes.strokes) points += s.anchors.length;
      diagnostics.addCount('thinStrokePoints', points);
      diagnostics.addCount(
        'thinStrokeSegments',
        Math.max(0, points - thinRes.strokes.length)
      );
      if (diagnostics.captureImages) {
        diagnostics.recordThinStrokes(
          thinRes.strokes.map((s) => ({ anchors: s.anchors }))
        );
      }
    }
  } else if (diagnostics) {
    /* Тонкий проход выключен: «до» и «после» совпадают. */
    diagnostics.addCount(
      'componentsAfterThin',
      countLabelComponents(maskedLabels, width, height)
    );
  }

  /* Общий dissolve (TASK 011/013): та же функция и тот же порог, что в
     contourDoc (единый resolveMinIslandPixels); защита мелких островков —
     isProtectedIsland (компактность, размер, не-прослойка). */
  const minIslandPixels = resolveMinIslandPixels(settings.detailThreshold, areaScale);
  diagnostics?.pushStage('smallComponentProcessing');
  const cleanedLabels = dissolveSmallLabelComponents(
    labelsAfterThin,
    width,
    height,
    minIslandPixels,
    islandGuard
  );
  diagnostics?.popStage();
  if (diagnostics) {
    let changed = 0;
    for (let i = 0; i < labelsAfterThin.length; i++) {
      if (labelsAfterThin[i] !== cleanedLabels[i]) changed++;
    }
    diagnostics.addCount('pixelsChangedByDissolve', changed);
  }

  diagnostics?.pushStage('contourExtraction');
  const regionLoops =
    topologyMode === 'stacking'
      ? extractStackedRegionBezierLoops(
          cleanedLabels,
          width,
          height,
          clusterIndices,
          curveOptions,
          diagnostics
        )
      : extractPlanarRegionBezierLoops(
          cleanedLabels,
          width,
          height,
          backgroundClusterIndex,
          curveOptions,
          outerBackgroundMask,
          diagnostics
        );
  diagnostics?.popStage();

  const scaledMinArea = settings.detailThreshold * areaScale;
  diagnostics?.pushStage('smallComponentProcessing');
  const protectedMask = islandGuard
    ? collectProtectedIslandMask(cleanedLabels, width, height, scaledMinArea, islandGuard)
    : null;
  diagnostics?.popStage();
  /* Удержание контура защищённого островка — по пикселям-свидетелям цикла
     (TASK 013.1): если граница цикла касается защищённого пикселя, цикл не
     отсекается порогом площади minArea — независимо от скругления/упрощения
     контура (в отличие от point-in-polygon по точкам-представителям). */
  const keepSmallLoop =
    protectedMask !== null
      ? (loop: RegionLoop): boolean => {
          const [a, b] = loop.sidePixels;
          return (a >= 0 && protectedMask[a] === 1) || (b >= 0 && protectedMask[b] === 1);
        }
      : null;
  diagnostics?.pushStage('documentAssembly');
  const layers: VectorLayer[] = [];
  let layerCounter = 1;

  for (const clusterIdx of clusterIndices) {
    const rawLoops = regionLoops.get(clusterIdx) ?? [];
    const groups =
      rawLoops.length > 0
        ? buildAnchorContourHierarchy(rawLoops, scaledMinArea, keepSmallLoop)
        : [];
    const thinStrokes = thinStrokesByCluster.get(clusterIdx) ?? [];

    if (groups.length === 0 && thinStrokes.length === 0) continue;

    const colorHex = palette[clusterIdx];
    const paths: VectorPath[] = [];

    groups.forEach((group, groupIdx) => {
      const subpaths: VectorSubpath[] = group.map((loopAnchors, subIdx) => ({
        id: `sub-${clusterIdx}-${groupIdx}-${subIdx}`,
        points: scaleAnchors(loopAnchors, scaleX, scaleY),
        closed: true,
      }));

      const autoSeamStroke =
        topologyMode === 'cutout' && curveOptions.curveMode !== 'poly'
          ? Math.round(
              Math.max(0.35, Math.min(0.9, Math.max(outputWidth, outputHeight) / 1000)) *
                100
            ) / 100
          : 0;

      const resolvedFill =
        settings.contourMode === 'stroke-only' ? 'none' : colorHex;
      const resolvedStroke =
        settings.contourMode === 'fill'
          ? autoSeamStroke > 0
            ? colorHex
            : 'none'
          : settings.contourStrokeColor === 'auto'
            ? colorHex
            : settings.contourStrokeColor;
      const resolvedStrokeWidth =
        settings.contourMode === 'fill'
          ? autoSeamStroke
          : settings.contourStrokeWidth;

      paths.push({
        id: `path-${clusterIdx}-${groupIdx}`,
        name: `Контур ${groupIdx + 1}`,
        subpaths,
        fill: resolvedFill,
        stroke: resolvedStroke,
        strokeWidth: resolvedStrokeWidth,
        opacity: 1,
      });
    });

    // Emit hybrid thin-detail strokes (whiskers, fine lines) on their matching color layer
    thinStrokes.forEach((strokeItem, sIdx) => {
      const outStrokeWidth =
        Math.round(strokeItem.strokeWidthTracePx * ((scaleX + scaleY) * 0.5) * 100) / 100;
      const resolvedStrokeColor =
        settings.contourMode !== 'fill' && settings.contourStrokeColor !== 'auto'
          ? settings.contourStrokeColor
          : colorHex;

      paths.push({
        id: `path-thin-${clusterIdx}-${sIdx}`,
        name: `Тонкий штрих ${sIdx + 1}`,
        subpaths: [
          {
            id: `sub-thin-${clusterIdx}-${sIdx}`,
            points: scaleAnchors(strokeItem.anchors, scaleX, scaleY),
            closed: false,
          },
        ],
        fill: 'none',
        stroke: resolvedStrokeColor,
        strokeWidth: Math.max(0.6, outStrokeWidth),
        opacity: 1,
      });
    });

    if (paths.length > 0) {
      layers.push({
        id: `layer-${clusterIdx}`,
        name: `Слой ${layerCounter} (${colorHex})`,
        color: colorHex,
        visible: true,
        locked: false,
        opacity: 1,
        paths,
      });
      layerCounter++;
    }
  }

  if (settings.imageOutlineEnabled) {
    const fgMask = new Uint8Array(width * height);
    let fgCount = 0;
    for (let i = 0; i < labels.length; i++) {
      if (
        labels[i] >= 0 &&
        (hasOuterMask
          ? outerBackgroundMask![i] === 0
          : labels[i] !== backgroundClusterIndex)
      ) {
        fgMask[i] = 1;
        fgCount++;
      }
    }

    if (fgCount > 0) {
      const traceOffsetRadius = settings.imageOutlineOffset / Math.max(scaleX, scaleY);
      const dilated = computeMaskOutwardOffset(fgMask, width, height, traceOffsetRadius);
      const outlineLoops = extractClosedLoopsFromMask(
        dilated.mask,
        dilated.width,
        dilated.height
      );
      const outlineGroups = buildContourHierarchy(
        outlineLoops,
        Math.max(8, settings.detailThreshold) * areaScale
      );

      const outlineCurveOpts: CurveFitOptions = {
        curveMode: curveOptions.curveMode === 'poly' ? 'poly' : 'smooth',
        smoothing: Math.max(60, settings.smoothing),
        simplifyTolerance: Math.max(0.8, settings.simplifyTolerance),
        cornerAngle: Math.max(65, settings.cornerAngle),
        scaleFactor,
      };

      const outlinePaths: VectorPath[] = [];
      outlineGroups.forEach((group, groupIdx) => {
        const outerLoop = group[0];
        const anchors = scaleAnchors(
          fitClosedTimed(outerLoop, outlineCurveOpts, false, diagnostics),
          scaleX,
          scaleY,
          dilated.pad,
          dilated.pad
        );

        outlinePaths.push({
          id: `path-outline-${groupIdx}`,
          name: `Внешняя обводка ${groupIdx + 1}`,
          subpaths: [
            {
              id: `sub-outline-${groupIdx}-0`,
              points: anchors,
              closed: true,
            },
          ],
          fill: 'none',
          stroke: settings.imageOutlineColor,
          strokeWidth: settings.imageOutlineWidth,
          opacity: 1,
        });
      });

      if (outlinePaths.length > 0) {
        layers.push({
          id: 'layer-image-outline',
          name: `Обводка контура (+${settings.imageOutlineOffset} px)`,
          color: settings.imageOutlineColor,
          visible: true,
          locked: false,
          opacity: 1,
          paths: outlinePaths,
        });
      }
    }
  }

  diagnostics?.popStage(); // documentAssembly (слои + внешняя обводка)

  return {
    id: `doc-${Date.now()}`,
    name: documentName,
    width: outputWidth,
    height: outputHeight,
    layers,
  };
}

export function traceRgbaToVectorDocument(
  rgba: Uint8ClampedArray,
  traceWidth: number,
  traceHeight: number,
  outputWidth: number,
  outputHeight: number,
  settings: TraceSettings,
  documentName?: string
): VectorDocument {
  const prep = preprocessRasterForTracing(rgba, traceWidth, traceHeight, {
    bilateralFilter: settings.bilateralFilter ?? true,
    bilateralStrength: settings.bilateralStrength ?? 55,
    supersampleFactor: settings.supersampleFactor ?? 2,
  });

  const globalSens = settings.globalColorSensitivity ?? 55;
  const grayscaleMode = settings.grayscaleMode ?? false;
  const hasCustom =
    Array.isArray(settings.customPalette) && settings.customPalette.length > 0;
  const effectiveColors = hasCustom
    ? settings.customPalette!.length
    : settings.autoColorCount
      ? estimateOptimalColorCount(
          prep.rgba,
          prep.width,
          prep.height,
          globalSens,
          grayscaleMode
        )
      : settings.colorCount;

  const quantized = quantizeImageData(prep.rgba, prep.width, prep.height, effectiveColors, {
    ignoreBackground: settings.ignoreBackground,
    despeckle: settings.despeckle,
    globalColorSensitivity: globalSens,
    grayscaleMode,
    customPalette: settings.customPalette,
  });

  return traceQuantizedToDocument(
    quantized,
    outputWidth,
    outputHeight,
    settings,
    documentName,
    prep.scaleFactor
  );
}
