import type {
  AnchorPoint,
  Point2D,
  VectorDocument,
  VectorLayer,
  VectorPath,
  VectorSubpath,
} from './types';

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function polygonSignedArea(points: Point2D[]): number {
  let area = 0;
  const n = points.length;
  for (let i = 0; i < n; i++) {
    const a = points[i];
    const b = points[(i + 1) % n];
    area += a.x * b.y - b.x * a.y;
  }
  return area * 0.5;
}

export function pointInPolygon(pt: Point2D, polygon: Point2D[]): boolean {
  let inside = false;
  const n = polygon.length;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = polygon[i].x;
    const yi = polygon[i].y;
    const xj = polygon[j].x;
    const yj = polygon[j].y;

    const intersect =
      yi > pt.y !== yj > pt.y &&
      pt.x < ((xj - xi) * (pt.y - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function perpDistance(p: Point2D, a: Point2D, b: Point2D): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-12) {
    return Math.hypot(p.x - a.x, p.y - a.y);
  }
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq));
  const projX = a.x + t * dx;
  const projY = a.y + t * dy;
  return Math.hypot(p.x - projX, p.y - projY);
}

export function rdpOpen(points: Point2D[], tolerance: number): Point2D[] {
  if (points.length <= 2 || tolerance <= 0) return points;
  let maxDist = -1;
  let index = 0;
  const start = points[0];
  const end = points[points.length - 1];
  for (let i = 1; i < points.length - 1; i++) {
    const d = perpDistance(points[i], start, end);
    if (d > maxDist) {
      maxDist = d;
      index = i;
    }
  }
  if (maxDist > tolerance) {
    const left = rdpOpen(points.slice(0, index + 1), tolerance);
    const right = rdpOpen(points.slice(index), tolerance);
    return left.slice(0, -1).concat(right);
  }
  return [start, end];
}

/**
 * Endpoint-preserving Chaikin smoothing for open boundary arcs between fixed junctions.
 */
export function smoothOpenPolylineChaikin(
  points: Point2D[],
  iterations: number
): Point2D[] {
  let current = points;
  for (let iter = 0; iter < iterations; iter++) {
    const n = current.length;
    if (n <= 2) break;
    const next: Point2D[] = [current[0]];
    for (let i = 0; i < n - 1; i++) {
      const a = current[i];
      const b = current[i + 1];
      if (i > 0) {
        next.push({
          x: 0.75 * a.x + 0.25 * b.x,
          y: 0.75 * a.y + 0.25 * b.y,
        });
      }
      if (i < n - 2) {
        next.push({
          x: 0.25 * a.x + 0.75 * b.x,
          y: 0.25 * a.y + 0.75 * b.y,
        });
      }
    }
    next.push(current[n - 1]);
    current = next;
  }
  return current;
}

/**
 * Closed-loop Ramer-Douglas-Peucker simplification.
 */
export function simplifyClosedPolygon(points: Point2D[], tolerance: number): Point2D[] {
  const n = points.length;
  if (n <= 4 || tolerance <= 0) return points;

  // Find the vertex farthest from point 0, then simplify both halves
  let splitIdx = 1;
  let maxDistSq = -1;
  const p0 = points[0];
  for (let i = 1; i < n; i++) {
    const dx = points[i].x - p0.x;
    const dy = points[i].y - p0.y;
    const dSq = dx * dx + dy * dy;
    if (dSq > maxDistSq) {
      maxDistSq = dSq;
      splitIdx = i;
    }
  }

  const half1 = rdpOpen(points.slice(0, splitIdx + 1), tolerance);
  const half2 = rdpOpen(points.slice(splitIdx).concat([points[0]]), tolerance);

  const merged = half1.slice(0, -1).concat(half2.slice(0, -1));
  return merged.length >= 3 ? merged : points.slice(0, 3);
}

/**
 * Chaikin corner-cutting for removing pixel-staircase artifacts on closed polygons.
 */
export function smoothClosedPolygonChaikin(
  points: Point2D[],
  iterations: number
): Point2D[] {
  let current = points;
  for (let iter = 0; iter < iterations; iter++) {
    const next: Point2D[] = [];
    const n = current.length;
    if (n < 3) break;
    for (let i = 0; i < n; i++) {
      const a = current[i];
      const b = current[(i + 1) % n];
      next.push({
        x: 0.75 * a.x + 0.25 * b.x,
        y: 0.75 * a.y + 0.25 * b.y,
      });
      next.push({
        x: 0.25 * a.x + 0.75 * b.x,
        y: 0.25 * a.y + 0.75 * b.y,
      });
    }
    current = next;
  }
  return current;
}

/**
 * Removes collinear interior vertices on long straight grid runs while preserving
 * 1-step neighbors around bends so Chaikin never bevels straight edges by 25%.
 */
export function compressCollinearPreserveCorners(
  pts: Point2D[],
  closed: boolean
): Point2D[] {
  const n = pts.length;
  if (closed) {
    if (n <= 4) return pts;
    const isCorner = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      const prev = pts[(i - 1 + n) % n];
      const curr = pts[i];
      const next = pts[(i + 1) % n];
      const cross =
        (curr.x - prev.x) * (next.y - curr.y) - (curr.y - prev.y) * (next.x - curr.x);
      if (Math.abs(cross) > 1e-6) isCorner[i] = 1;
    }
    const out: Point2D[] = [];
    for (let i = 0; i < n; i++) {
      if (
        isCorner[i] ||
        isCorner[(i - 1 + n) % n] ||
        isCorner[(i + 1) % n]
      ) {
        out.push(pts[i]);
      }
    }
    return out.length >= 4 ? out : pts;
  }

  if (n <= 3) return pts;
  const isCorner = new Uint8Array(n);
  isCorner[0] = 1;
  isCorner[n - 1] = 1;
  for (let i = 1; i < n - 1; i++) {
    const prev = pts[i - 1];
    const curr = pts[i];
    const next = pts[i + 1];
    const cross =
      (curr.x - prev.x) * (next.y - curr.y) - (curr.y - prev.y) * (next.x - curr.x);
    if (Math.abs(cross) > 1e-6) isCorner[i] = 1;
  }
  const out: Point2D[] = [];
  for (let i = 0; i < n; i++) {
    if (
      i === 0 ||
      i === n - 1 ||
      isCorner[i] ||
      isCorner[i - 1] ||
      isCorner[i + 1]
    ) {
      out.push(pts[i]);
    }
  }
  return out;
}

interface CubicSeg {
  p0: Point2D;
  p1: Point2D;
  p2: Point2D;
  p3: Point2D;
}

function normVec(x: number, y: number): Point2D {
  const len = Math.hypot(x, y);
  return len > 1e-9 ? { x: x / len, y: y / len } : { x: 1, y: 0 };
}

function chordLengthParams(pts: Point2D[]): number[] {
  const n = pts.length;
  const u = new Array<number>(n);
  u[0] = 0;
  for (let i = 1; i < n; i++) {
    u[i] = u[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
  }
  const total = u[n - 1];
  if (total > 1e-9) {
    for (let i = 1; i < n; i++) u[i] /= total;
  } else {
    for (let i = 1; i < n; i++) u[i] = i / (n - 1);
  }
  return u;
}

function evalCubicDeriv1(p0: Point2D, p1: Point2D, p2: Point2D, p3: Point2D, t: number): Point2D {
  const u = 1 - t;
  return {
    x: 3 * u * u * (p1.x - p0.x) + 6 * u * t * (p2.x - p1.x) + 3 * t * t * (p3.x - p2.x),
    y: 3 * u * u * (p1.y - p0.y) + 6 * u * t * (p2.y - p1.y) + 3 * t * t * (p3.y - p2.y),
  };
}

function evalCubicDeriv2(p0: Point2D, p1: Point2D, p2: Point2D, p3: Point2D, t: number): Point2D {
  const u = 1 - t;
  return {
    x: 6 * u * (p2.x - 2 * p1.x + p0.x) + 6 * t * (p3.x - 2 * p2.x + p1.x),
    y: 6 * u * (p2.y - 2 * p1.y + p0.y) + 6 * t * (p3.y - 2 * p2.y + p1.y),
  };
}

function generateBezierSegment(
  pts: Point2D[],
  u: number[],
  tHat1: Point2D,
  tHat2: Point2D
): CubicSeg {
  const n = pts.length;
  const first = pts[0];
  const last = pts[n - 1];
  const chord = Math.hypot(last.x - first.x, last.y - first.y);

  let c00 = 0;
  let c01 = 0;
  let c11 = 0;
  let x0 = 0;
  let x1 = 0;

  for (let i = 0; i < n; i++) {
    const t = u[i];
    const omt = 1 - t;
    const b0 = omt * omt * omt;
    const b1 = 3 * omt * omt * t;
    const b2 = 3 * omt * t * t;
    const b3 = t * t * t;

    const a1x = tHat1.x * b1;
    const a1y = tHat1.y * b1;
    const a2x = tHat2.x * b2;
    const a2y = tHat2.y * b2;

    c00 += a1x * a1x + a1y * a1y;
    c01 += a1x * a2x + a1y * a2y;
    c11 += a2x * a2x + a2y * a2y;

    const tmpX = pts[i].x - ((b0 + b1) * first.x + (b2 + b3) * last.x);
    const tmpY = pts[i].y - ((b0 + b1) * first.y + (b2 + b3) * last.y);

    x0 += tmpX * a1x + tmpY * a1y;
    x1 += tmpX * a2x + tmpY * a2y;
  }

  const detC0C1 = c00 * c11 - c01 * c01;
  const detC0X = c00 * x1 - c01 * x0;
  const detXC1 = x0 * c11 - x1 * c01;

  let alphaL = detC0C1 !== 0 ? detXC1 / detC0C1 : 0;
  let alphaR = detC0C1 !== 0 ? detC0X / detC0C1 : 0;

  const minAlpha = Math.max(1e-3, chord * 0.02);
  const maxAlpha = chord * 0.85;
  if (
    alphaL < minAlpha ||
    alphaR < minAlpha ||
    alphaL > maxAlpha ||
    alphaR > maxAlpha ||
    !Number.isFinite(alphaL) ||
    !Number.isFinite(alphaR)
  ) {
    const dist = chord / 3;
    alphaL = dist;
    alphaR = dist;
  }

  return {
    p0: first,
    p1: { x: first.x + tHat1.x * alphaL, y: first.y + tHat1.y * alphaL },
    p2: { x: last.x + tHat2.x * alphaR, y: last.y + tHat2.y * alphaR },
    p3: last,
  };
}

function computeMaxBezierError(
  pts: Point2D[],
  seg: CubicSeg,
  u: number[]
): { maxError: number; splitPoint: number } {
  let maxDistSq = 0;
  let splitPoint = Math.floor(pts.length / 2);

  for (let i = 1; i < pts.length - 1; i++) {
    const p = evaluateCubicBezier(seg.p0, seg.p1, seg.p2, seg.p3, u[i]);
    const dx = p.x - pts[i].x;
    const dy = p.y - pts[i].y;
    const dSq = dx * dx + dy * dy;
    if (dSq >= maxDistSq) {
      maxDistSq = dSq;
      splitPoint = i;
    }
  }

  return { maxError: Math.sqrt(maxDistSq), splitPoint };
}

function reparameterizeBezier(pts: Point2D[], seg: CubicSeg, u: number[]): number[] {
  const next = [...u];
  for (let i = 1; i < pts.length - 1; i++) {
    const t = u[i];
    const q = evaluateCubicBezier(seg.p0, seg.p1, seg.p2, seg.p3, t);
    const q1 = evalCubicDeriv1(seg.p0, seg.p1, seg.p2, seg.p3, t);
    const q2 = evalCubicDeriv2(seg.p0, seg.p1, seg.p2, seg.p3, t);
    const dx = q.x - pts[i].x;
    const dy = q.y - pts[i].y;
    const num = dx * q1.x + dy * q1.y;
    const den = q1.x * q1.x + q1.y * q1.y + dx * q2.x + dy * q2.y;
    if (Math.abs(den) > 1e-9) {
      next[i] = Math.max(0, Math.min(1, t - num / den));
    }
  }
  return next;
}

function spanArcLength(pts: Point2D[]): number {
  let len = 0;
  for (let i = 1; i < pts.length; i++) {
    len += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
  }
  return len;
}

function computeSpanTangentStart(pts: Point2D[], scaleFactor = 1): Point2D {
  const n = pts.length;
  if (n < 2) return { x: 1, y: 0 };
  if (n === 2) return normVec(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
  const arcLen = spanArcLength(pts);
  const targetDist = Math.min(9.0 * scaleFactor, Math.max(1.8 * scaleFactor, arcLen * 0.16));
  let acc = 0;
  let idx = 1;
  while (idx < n - 1) {
    acc += Math.hypot(pts[idx].x - pts[idx - 1].x, pts[idx].y - pts[idx - 1].y);
    if (acc >= targetDist) break;
    idx++;
  }
  return normVec(pts[idx].x - pts[0].x, pts[idx].y - pts[0].y);
}

function computeSpanTangentEnd(pts: Point2D[], scaleFactor = 1): Point2D {
  const n = pts.length;
  if (n < 2) return { x: -1, y: 0 };
  if (n === 2) return normVec(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
  const arcLen = spanArcLength(pts);
  const targetDist = Math.min(9.0 * scaleFactor, Math.max(1.8 * scaleFactor, arcLen * 0.16));
  let acc = 0;
  let idx = n - 2;
  while (idx > 0) {
    acc += Math.hypot(pts[idx + 1].x - pts[idx].x, pts[idx + 1].y - pts[idx].y);
    if (acc >= targetDist) break;
    idx--;
  }
  return normVec(pts[idx].x - pts[n - 1].x, pts[idx].y - pts[n - 1].y);
}

function computeCenterTangent(pts: Point2D[], splitIdx: number, scaleFactor = 1): Point2D {
  const n = pts.length;
  const reach = 2.0 * scaleFactor;
  let backIdx = Math.max(0, splitIdx - 1);
  let accBack = 0;
  while (backIdx > 0 && accBack < reach) {
    accBack += Math.hypot(pts[backIdx].x - pts[backIdx - 1].x, pts[backIdx].y - pts[backIdx - 1].y);
    backIdx--;
  }
  let fwdIdx = Math.min(n - 1, splitIdx + 1);
  let accFwd = 0;
  while (fwdIdx < n - 1 && accFwd < reach) {
    accFwd += Math.hypot(pts[fwdIdx + 1].x - pts[fwdIdx].x, pts[fwdIdx + 1].y - pts[fwdIdx].y);
    fwdIdx++;
  }
  const curr = pts[splitIdx];
  const vIn = normVec(curr.x - pts[backIdx].x, curr.y - pts[backIdx].y);
  const vOut = normVec(pts[fwdIdx].x - curr.x, pts[fwdIdx].y - curr.y);
  const sumX = vIn.x + vOut.x;
  const sumY = vIn.y + vOut.y;
  if (Math.hypot(sumX, sumY) > 1e-6) {
    return normVec(sumX, sumY);
  }
  return normVec(pts[fwdIdx].x - pts[backIdx].x, pts[fwdIdx].y - pts[backIdx].y);
}

function maxChordDeviation(pts: Point2D[]): number {
  if (pts.length <= 2) return 0;
  const a = pts[0];
  const b = pts[pts.length - 1];
  let maxD = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const d = perpDistance(pts[i], a, b);
    if (d > maxD) maxD = d;
  }
  return maxD;
}

function fitCubicSubchainRecursive(
  pts: Point2D[],
  tHat1: Point2D,
  tHat2: Point2D,
  errorTol: number,
  depth = 0,
  hasExternalTangentHint = false,
  scaleFactor = 1
): CubicSeg[] {
  const n = pts.length;
  if (n <= 1) return [];
  if (n === 2) {
    const chord = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
    const dot = tHat1.x * -tHat2.x + tHat1.y * -tHat2.y;
    if (
      chord < 1.5 ||
      dot > 0.995 ||
      (depth === 0 && !hasExternalTangentHint)
    ) {
      return [{ p0: pts[0], p1: pts[0], p2: pts[1], p3: pts[1] }];
    }
    const dist = chord / 3;
    return [
      {
        p0: pts[0],
        p1: { x: pts[0].x + tHat1.x * dist, y: pts[0].y + tHat1.y * dist },
        p2: { x: pts[1].x + tHat2.x * dist, y: pts[1].y + tHat2.y * dist },
        p3: pts[1],
      },
    ];
  }

  // Collapse genuinely flat spans to a single straight segment instead of tiny Bezier curves
  const flatTol = Math.min(0.32 * scaleFactor, errorTol * 0.35);
  if (depth > 0 && maxChordDeviation(pts) <= flatTol) {
    return [{ p0: pts[0], p1: pts[0], p2: pts[n - 1], p3: pts[n - 1] }];
  }

  let u = chordLengthParams(pts);
  let seg = generateBezierSegment(pts, u, tHat1, tHat2);
  let { maxError, splitPoint } = computeMaxBezierError(pts, seg, u);

  if (maxError <= errorTol) {
    return [seg];
  }

  // Test clean circular-arc cubic approximation before subdividing sweeping arcs
  if (n >= 4) {
    const arcSeg = tryCircularArcCubic(pts, tHat1, tHat2);
    if (arcSeg) {
      const arcErr = computeMaxBezierError(pts, arcSeg, u).maxError;
      if (arcErr <= errorTol * 1.04) {
        return [arcSeg];
      }
    }
  }

  if (maxError <= errorTol * 8) {
    for (let iter = 0; iter < 4; iter++) {
      u = reparameterizeBezier(pts, seg, u);
      seg = generateBezierSegment(pts, u, tHat1, tHat2);
      const res = computeMaxBezierError(pts, seg, u);
      maxError = res.maxError;
      splitPoint = res.splitPoint;
      if (maxError <= errorTol) {
        return [seg];
      }
    }
  }

  const chord = Math.hypot(pts[n - 1].x - pts[0].x, pts[n - 1].y - pts[0].y);
  if (depth >= 10 || (n <= 4 && chord <= Math.max(2.0 * scaleFactor, errorTol * 2.0))) {
    return [seg];
  }

  const clampedSplit = Math.max(1, Math.min(n - 2, splitPoint));
  const tCenter = computeCenterTangent(pts, clampedSplit, scaleFactor);
  const left = fitCubicSubchainRecursive(
    pts.slice(0, clampedSplit + 1),
    tHat1,
    { x: -tCenter.x, y: -tCenter.y },
    errorTol,
    depth + 1,
    false,
    scaleFactor
  );
  const right = fitCubicSubchainRecursive(
    pts.slice(clampedSplit),
    tCenter,
    tHat2,
    errorTol,
    depth + 1,
    false,
    scaleFactor
  );
  return left.concat(right);
}

/**
 * Evaluates symmetric chord angle around vertex i using BOTH minimum step count (4-8 steps)
 * and Euclidean window distance to separate staircase jitter from genuine macro corners.
 */
function evalWindowedAngle(
  pts: Point2D[],
  i: number,
  closed: boolean,
  windowDist: number,
  minSteps: number
): { angle: number; valid: boolean } {
  const n = pts.length;
  let accBack = 0;
  let backIdx = i;
  let stepsBack = 0;
  while (stepsBack < n - 1) {
    const prevIdx = closed ? (backIdx - 1 + n) % n : backIdx - 1;
    if (prevIdx < 0) break;
    accBack += Math.hypot(pts[backIdx].x - pts[prevIdx].x, pts[backIdx].y - pts[prevIdx].y);
    backIdx = prevIdx;
    stepsBack++;
    if (accBack >= windowDist && stepsBack >= minSteps) break;
  }

  let accFwd = 0;
  let fwdIdx = i;
  let stepsFwd = 0;
  while (stepsFwd < n - 1) {
    const nextIdx = closed ? (fwdIdx + 1) % n : fwdIdx + 1;
    if (!closed && nextIdx >= n) break;
    accFwd += Math.hypot(pts[nextIdx].x - pts[fwdIdx].x, pts[nextIdx].y - pts[fwdIdx].y);
    fwdIdx = nextIdx;
    stepsFwd++;
    if (accFwd >= windowDist && stepsFwd >= minSteps) break;
  }

  if (backIdx === i || fwdIdx === i) return { angle: 0, valid: false };
  if (!closed && (accBack < windowDist * 0.7 || accFwd < windowDist * 0.7)) {
    return { angle: 0, valid: false };
  }
  const vin = normVec(pts[i].x - pts[backIdx].x, pts[i].y - pts[backIdx].y);
  const vout = normVec(pts[fwdIdx].x - pts[i].x, pts[fwdIdx].y - pts[i].y);
  const dot = Math.max(-1, Math.min(1, vin.x * vout.x + vin.y * vout.y));
  return { angle: Math.acos(dot), valid: true };
}

/**
 * Detects macro graphic corners along a smoothed chain using a multi-step
 * dual-scale chord angle so 1-2px staircase jitter never triggers false corners.
 */
function detectCornerIndices(
  pts: Point2D[],
  closed: boolean,
  cornerAngleDeg: number,
  windowDist = 4.5,
  scaleFactor = 1
): number[] {
  const n = pts.length;
  const cornerRad = (Math.max(15, Math.min(165, cornerAngleDeg)) * Math.PI) / 180;
  const minSteps = Math.min(
    Math.max(2, Math.floor((n - 1) / 3)),
    Math.max(4, Math.round(4 * scaleFactor))
  );
  const macroWindowDist = windowDist * 1.65;
  const angles = new Float64Array(n);

  for (let i = 0; i < n; i++) {
    if (!closed && (i === 0 || i === n - 1)) continue;
    const nearRes = evalWindowedAngle(pts, i, closed, windowDist, minSteps);
    if (!nearRes.valid || nearRes.angle < cornerRad) continue;

    // Dual-window check: reject localized 1-2px wobbles whose macro chord turn is gentle
    const macroRes = evalWindowedAngle(
      pts,
      i,
      closed,
      macroWindowDist,
      Math.min(Math.max(3, Math.floor((n - 1) / 2)), minSteps + 2)
    );
    if (macroRes.valid && macroRes.angle < cornerRad * 0.58) {
      continue;
    }

    angles[i] = nearRes.angle;
  }

  const candidateCorners: { idx: number; angle: number }[] = [];
  for (let i = 0; i < n; i++) {
    if (!closed && (i === 0 || i === n - 1)) continue;
    if (angles[i] < cornerRad) continue;

    let isPeak = true;
    for (let dir = -1; dir <= 1 && isPeak; dir += 2) {
      let stepIdx = i;
      for (let s = 0; s < n - 1; s++) {
        const nb = closed ? (stepIdx + dir + n) % n : stepIdx + dir;
        if (nb < 0 || nb >= n || nb === i) break;
        const dist = Math.hypot(pts[nb].x - pts[i].x, pts[nb].y - pts[i].y);
        if (dist > windowDist * 1.15) break;
        if (angles[nb] > angles[i] || (angles[nb] === angles[i] && nb < i)) {
          isPeak = false;
          break;
        }
        stepIdx = nb;
      }
    }
    if (isPeak) candidateCorners.push({ idx: i, angle: angles[i] });
  }

  // Greedy non-maximum suppression by Euclidean spacing
  const minSpacing = windowDist * 1.2;
  const ranked = [...candidateCorners].sort((a, b) => b.angle - a.angle);
  const accepted: number[] = [];
  for (const cand of ranked) {
    const pt = pts[cand.idx];
    const tooClose = accepted.some(
      (accIdx) => Math.hypot(pts[accIdx].x - pt.x, pts[accIdx].y - pt.y) < minSpacing
    );
    if (!tooClose) accepted.push(cand.idx);
  }
  accepted.sort((a, b) => a - b);
  return accepted;
}

/**
 * Attempts to approximate a smooth point sequence using an optimal circular-arc cubic
 * when tangents turn monotonically by <= 135 degrees, and runs iterative smooth
 * coalescing across adjacent Bezier segments to minimize node counts on smooth curves.
 */
function tryCircularArcCubic(
  pts: Point2D[],
  tHat1: Point2D,
  tHat2: Point2D
): CubicSeg | null {
  const first = pts[0];
  const last = pts[pts.length - 1];
  const dx = last.x - first.x;
  const dy = last.y - first.y;
  const chord = Math.hypot(dx, dy);
  if (chord < 2) return null;

  // Outward tangent at end is -tHat2
  const endOutX = -tHat2.x;
  const endOutY = -tHat2.y;
  const dot = Math.max(-1, Math.min(1, tHat1.x * endOutX + tHat1.y * endOutY));
  const theta = Math.acos(dot);
  if (theta < 0.08 || theta > (135 * Math.PI) / 180) return null;

  const sinHalf = Math.sin(theta * 0.5);
  if (sinHalf < 1e-4) return null;
  const radius = chord / (2 * sinHalf);
  const handleLen = (4 / 3) * Math.tan(theta * 0.25) * radius;
  if (!Number.isFinite(handleLen) || handleLen > chord * 0.85 || handleLen < 0.3) {
    return null;
  }

  return {
    p0: first,
    p1: { x: first.x + tHat1.x * handleLen, y: first.y + tHat1.y * handleLen },
    p2: { x: last.x + tHat2.x * handleLen, y: last.y + tHat2.y * handleLen },
    p3: last,
  };
}

/**
 * Endpoint-pinned bounded Gaussian-Laplacian relaxation for smoothing 2-6px
 * quantization plateaus along sweeping arcs while preserving junctions and preventing shrinkage.
 */
function relaxSpanInterior(
  pts: Point2D[],
  passes: number,
  maxDrift: number
): Point2D[] {
  const n = pts.length;
  if (n <= 3 || passes <= 0 || maxDrift <= 0) return pts;

  const orig = pts;
  let curr = pts.map((p) => ({ x: p.x, y: p.y }));
  const maxDriftSq = maxDrift * maxDrift;

  for (let pass = 0; pass < passes; pass++) {
    const next = new Array<Point2D>(n);
    next[0] = curr[0];
    next[n - 1] = curr[n - 1];
    for (let i = 1; i < n - 1; i++) {
      let sx = 0.25 * curr[i - 1].x + 0.5 * curr[i].x + 0.25 * curr[i + 1].x;
      let sy = 0.25 * curr[i - 1].y + 0.5 * curr[i].y + 0.25 * curr[i + 1].y;
      const dx = sx - orig[i].x;
      const dy = sy - orig[i].y;
      const dSq = dx * dx + dy * dy;
      if (dSq > maxDriftSq) {
        const s = maxDrift / Math.sqrt(dSq);
        sx = orig[i].x + dx * s;
        sy = orig[i].y + dy * s;
      }
      next[i] = { x: sx, y: sy };
    }
    curr = next;
  }

  return curr;
}

function tryCoalesceSegmentPair(
  a: CubicSeg,
  b: CubicSeg,
  mergeTol: number
): CubicSeg | null {
  const inDir = normVec(a.p3.x - a.p2.x, a.p3.y - a.p2.y);
  const outDir = normVec(b.p1.x - b.p0.x, b.p1.y - b.p0.y);
  const joinDot = inDir.x * outDir.x + inDir.y * outDir.y;
  if (joinDot < 0.85) return null;

  const samples: Point2D[] = [];
  for (let k = 0; k <= 6; k++) {
    samples.push(evaluateCubicBezier(a.p0, a.p1, a.p2, a.p3, k / 6));
  }
  for (let k = 1; k <= 6; k++) {
    samples.push(evaluateCubicBezier(b.p0, b.p1, b.p2, b.p3, k / 6));
  }

  const tHat1 =
    Math.hypot(a.p1.x - a.p0.x, a.p1.y - a.p0.y) > 0.2
      ? normVec(a.p1.x - a.p0.x, a.p1.y - a.p0.y)
      : computeSpanTangentStart(samples);
  const tHat2 =
    Math.hypot(b.p2.x - b.p3.x, b.p2.y - b.p3.y) > 0.2
      ? normVec(b.p2.x - b.p3.x, b.p2.y - b.p3.y)
      : computeSpanTangentEnd(samples);

  let u = chordLengthParams(samples);
  let candidate = generateBezierSegment(samples, u, tHat1, tHat2);
  let bestErr = computeMaxBezierError(samples, candidate, u).maxError;

  for (let iter = 0; iter < 3 && bestErr > mergeTol; iter++) {
    u = reparameterizeBezier(samples, candidate, u);
    const nextCand = generateBezierSegment(samples, u, tHat1, tHat2);
    const nextErr = computeMaxBezierError(samples, nextCand, u).maxError;
    if (nextErr < bestErr) {
      candidate = nextCand;
      bestErr = nextErr;
    }
  }

  const arcCand = tryCircularArcCubic(samples, tHat1, tHat2);
  if (arcCand) {
    const arcErr = computeMaxBezierError(samples, arcCand, chordLengthParams(samples)).maxError;
    if (arcErr < bestErr) {
      candidate = arcCand;
      bestErr = arcErr;
    }
  }

  return bestErr <= mergeTol ? candidate : null;
}

function coalesceSmoothBezierSegments(segs: CubicSeg[], errorTol: number): CubicSeg[] {
  if (segs.length <= 1) return segs;
  const out = [...segs];
  const mergeTol = errorTol * 1.18;

  for (let pass = 0; pass < 2; pass++) {
    let i = 0;
    while (i < out.length - 1) {
      const merged = tryCoalesceSegmentPair(out[i], out[i + 1], mergeTol);
      if (merged) {
        out.splice(i, 2, merged);
        if (i > 0) i--;
      } else {
        i++;
      }
    }
  }

  return out;
}

export interface CurveFitOptions {
  curveMode: 'auto' | 'smooth' | 'tight' | 'poly';
  smoothing: number;
  simplifyTolerance: number;
  cornerAngle: number;
  scaleFactor?: number;
}

function resolveCurveParams(options: CurveFitOptions) {
  const { curveMode, simplifyTolerance, cornerAngle } = options;
  const scaleFactor = Math.max(1, options.scaleFactor ?? 1);
  // Keep geometric tolerance & corner lookahead proportional to supersampling resolution
  // without discrete smoothing step jumps so node count responds smoothly to simplifyTolerance.
  const tolScale = Math.pow(scaleFactor, 0.85);
  const tol = Math.max(0.25, simplifyTolerance);

  if (curveMode === 'smooth') {
    const fitTolerance = Math.max(0.55, tol * 1.45) * tolScale;
    return {
      chaikinIters: 3,
      fitTolerance,
      relaxPasses: 6,
      maxRelaxDrift: fitTolerance * 0.78,
      effectiveCornerAngle: Math.min(145, cornerAngle + 14),
      windowDist: 5.5 * scaleFactor,
      scaleFactor,
    };
  }
  if (curveMode === 'tight') {
    const fitTolerance = Math.max(0.28, tol * 0.72) * tolScale;
    return {
      chaikinIters: 2,
      fitTolerance,
      relaxPasses: 2,
      maxRelaxDrift: fitTolerance * 0.32,
      effectiveCornerAngle: Math.max(25, cornerAngle - 5),
      windowDist: 3.8 * scaleFactor,
      scaleFactor,
    };
  }
  // 'auto' (Аналитика)
  const fitTolerance = Math.max(0.4, tol * 1.05) * tolScale;
  return {
    chaikinIters: 2,
    fitTolerance,
    relaxPasses: 4,
    maxRelaxDrift: fitTolerance * 0.55,
    effectiveCornerAngle: cornerAngle,
    windowDist: 4.6 * scaleFactor,
    scaleFactor,
  };
}

function roundAnchor(pt: AnchorPoint): AnchorPoint {
  return {
    x: round2(pt.x),
    y: round2(pt.y),
    handleIn: { x: round2(pt.handleIn.x), y: round2(pt.handleIn.y) },
    handleOut: { x: round2(pt.handleOut.x), y: round2(pt.handleOut.y) },
    type: pt.type,
  };
}

export interface OpenChainTangentHint {
  startTangentHint?: Point2D;
  endTangentHint?: Point2D;
}

/**
 * Fits true Cubic Bezier curves (Schneider's algorithm + circular arc recognition)
 * to an open grid chain with fixed junction endpoints.
 */
export function fitOpenChainToBezierAnchors(
  rawPts: Point2D[],
  options: CurveFitOptions,
  tangentHints?: OpenChainTangentHint
): AnchorPoint[] {
  if (rawPts.length < 2) {
    return rawPts.map((p) =>
      roundAnchor({ x: p.x, y: p.y, handleIn: p, handleOut: p, type: 'corner' })
    );
  }

  if (options.curveMode === 'poly') {
    const scale = Math.max(1, options.scaleFactor ?? 1);
    const compressed = compressCollinearPreserveCorners(rawPts, false);
    const simp = rdpOpen(compressed, options.simplifyTolerance * scale);
    return simp.map((p) =>
      roundAnchor({ x: p.x, y: p.y, handleIn: p, handleOut: p, type: 'corner' })
    );
  }

  const {
    chaikinIters,
    fitTolerance,
    relaxPasses,
    maxRelaxDrift,
    effectiveCornerAngle,
    windowDist,
    scaleFactor,
  } = resolveCurveParams(options);

  const compressed = compressCollinearPreserveCorners(rawPts, false);
  const smoothed =
    chaikinIters > 0 ? smoothOpenPolylineChaikin(compressed, chaikinIters) : compressed;

  const detectedCorners = detectCornerIndices(
    smoothed,
    false,
    effectiveCornerAngle,
    windowDist,
    scaleFactor
  );
  const splitIndices = [0, ...detectedCorners, smoothed.length - 1];

  const anchors: AnchorPoint[] = [];
  for (let s = 0; s < splitIndices.length - 1; s++) {
    const startIdx = splitIndices[s];
    const endIdx = splitIndices[s + 1];
    const rawSpan = smoothed.slice(startIdx, endIdx + 1);
    if (rawSpan.length < 2) continue;

    const span = relaxSpanInterior(rawSpan, relaxPasses, maxRelaxDrift);

    const isFirstSpan = s === 0;
    const isLastSpan = s === splitIndices.length - 2;
    const tHat1 =
      isFirstSpan && tangentHints?.startTangentHint
        ? normVec(tangentHints.startTangentHint.x, tangentHints.startTangentHint.y)
        : computeSpanTangentStart(span, scaleFactor);
    const tHat2 =
      isLastSpan && tangentHints?.endTangentHint
        ? normVec(tangentHints.endTangentHint.x, tangentHints.endTangentHint.y)
        : computeSpanTangentEnd(span, scaleFactor);
    const hasExtHint =
      (isFirstSpan && Boolean(tangentHints?.startTangentHint)) ||
      (isLastSpan && Boolean(tangentHints?.endTangentHint));
    const rawSegs = fitCubicSubchainRecursive(
      span,
      tHat1,
      tHat2,
      fitTolerance,
      0,
      hasExtHint,
      scaleFactor
    );
    const segs = coalesceSmoothBezierSegments(rawSegs, fitTolerance);

    for (let k = 0; k < segs.length; k++) {
      const seg = segs[k];
      if (anchors.length === 0) {
        anchors.push({
          x: seg.p0.x,
          y: seg.p0.y,
          handleIn: { x: seg.p0.x, y: seg.p0.y },
          handleOut: seg.p1,
          type: 'corner',
        });
      } else {
        anchors[anchors.length - 1].handleOut = seg.p1;
      }

      const isSpanEnd = k === segs.length - 1;
      anchors.push({
        x: seg.p3.x,
        y: seg.p3.y,
        handleIn: seg.p2,
        handleOut: { x: seg.p3.x, y: seg.p3.y },
        type: isSpanEnd ? 'corner' : 'smooth',
      });
    }
  }

  return anchors.map(roundAnchor);
}

/**
 * Fits true Cubic Bezier curves (Schneider's algorithm + circular arc recognition)
 * to a closed polygon loop.
 */
export function fitClosedLoopToBezierAnchors(
  rawPts: Point2D[],
  options: CurveFitOptions,
  alreadySmoothed = false
): AnchorPoint[] {
  if (rawPts.length < 3) {
    return rawPts.map((p) =>
      roundAnchor({ x: p.x, y: p.y, handleIn: p, handleOut: p, type: 'corner' })
    );
  }

  if (options.curveMode === 'poly') {
    const scale = Math.max(1, options.scaleFactor ?? 1);
    const compressed = alreadySmoothed
      ? rawPts
      : compressCollinearPreserveCorners(rawPts, true);
    const simp = simplifyClosedPolygon(compressed, options.simplifyTolerance * scale);
    return simp.map((p) =>
      roundAnchor({ x: p.x, y: p.y, handleIn: p, handleOut: p, type: 'corner' })
    );
  }

  const {
    chaikinIters,
    fitTolerance,
    relaxPasses,
    maxRelaxDrift,
    effectiveCornerAngle,
    windowDist,
    scaleFactor,
  } = resolveCurveParams(options);

  const compressed = alreadySmoothed
    ? rawPts
    : compressCollinearPreserveCorners(rawPts, true);
  const smoothed =
    !alreadySmoothed && chaikinIters > 0
      ? smoothClosedPolygonChaikin(compressed, chaikinIters)
      : compressed;

  const n = smoothed.length;
  const corners = detectCornerIndices(
    smoothed,
    true,
    effectiveCornerAngle,
    windowDist,
    scaleFactor
  );

  let rotated: Point2D[];
  let splitIndices: number[];
  let hasPinCorner = false;

  if (corners.length >= 2) {
    const offset = corners[0];
    rotated = smoothed.slice(offset).concat(smoothed.slice(0, offset));
    splitIndices = corners.map((idx) => (idx - offset + n) % n);
    hasPinCorner = true;
  } else if (corners.length === 1) {
    const offset = corners[0];
    rotated = smoothed.slice(offset).concat(smoothed.slice(0, offset));
    hasPinCorner = true;
    const mid = Math.max(1, Math.floor(n / 2));
    splitIndices = n >= 8 ? [0, Math.floor(n / 3), Math.floor((2 * n) / 3)] : [0, mid];
  } else {
    rotated = smoothed;
    splitIndices =
      n >= 20
        ? [0, Math.floor(n / 4), Math.floor(n / 2), Math.floor((3 * n) / 4)]
        : [0, Math.max(1, Math.floor(n / 2))];
  }

  const anchors: AnchorPoint[] = [];
  for (let s = 0; s < splitIndices.length; s++) {
    const startIdx = splitIndices[s];
    const isLast = s === splitIndices.length - 1;
    const endIdx = isLast ? 0 : splitIndices[s + 1];
    const rawSpan = isLast
      ? rotated.slice(startIdx).concat([rotated[0]])
      : rotated.slice(startIdx, endIdx + 1);
    if (rawSpan.length < 2) continue;

    const span = relaxSpanInterior(rawSpan, relaxPasses, maxRelaxDrift);

    const startSmooth =
      corners.length >= 2 ? false : corners.length === 1 ? s !== 0 : true;
    const endSmooth =
      corners.length >= 2 ? false : corners.length === 1 ? !isLast : true;

    const tHat1 = startSmooth
      ? computeCenterTangent(rotated, startIdx, scaleFactor)
      : computeSpanTangentStart(span, scaleFactor);

    const endCenterT = endSmooth
      ? computeCenterTangent(rotated, endIdx, scaleFactor)
      : null;
    const tHat2 = endCenterT
      ? { x: -endCenterT.x, y: -endCenterT.y }
      : computeSpanTangentEnd(span, scaleFactor);

    const rawSegs = fitCubicSubchainRecursive(
      span,
      tHat1,
      tHat2,
      fitTolerance,
      0,
      false,
      scaleFactor
    );
    const segs = coalesceSmoothBezierSegments(rawSegs, fitTolerance);
    for (let k = 0; k < segs.length; k++) {
      const seg = segs[k];
      if (anchors.length === 0) {
        anchors.push({
          x: seg.p0.x,
          y: seg.p0.y,
          handleIn: { x: seg.p0.x, y: seg.p0.y },
          handleOut: seg.p1,
          type: hasPinCorner ? 'corner' : 'smooth',
        });
      } else {
        anchors[anchors.length - 1].handleOut = seg.p1;
      }

      const isFinalWrapPoint = isLast && k === segs.length - 1;
      if (isFinalWrapPoint) {
        anchors[0].handleIn = seg.p2;
      } else {
        const isSpanEnd = k === segs.length - 1;
        anchors.push({
          x: seg.p3.x,
          y: seg.p3.y,
          handleIn: seg.p2,
          handleOut: { x: seg.p3.x, y: seg.p3.y },
          type: isSpanEnd ? (endSmooth ? 'smooth' : 'corner') : 'smooth',
        });
      }
    }
  }

  return anchors.map(roundAnchor);
}

export function reverseAnchorChain(anchors: AnchorPoint[]): AnchorPoint[] {
  return [...anchors].reverse().map((pt) => ({
    x: pt.x,
    y: pt.y,
    handleIn: { x: pt.handleOut.x, y: pt.handleOut.y },
    handleOut: { x: pt.handleIn.x, y: pt.handleIn.y },
    type: pt.type,
  }));
}

/**
 * Fits smooth Cubic Bezier AnchorPoints to a closed polygon while preserving sharp corners.
 */
export function fitBezierToPolygon(
  points: Point2D[],
  smoothingPct: number,
  cornerAngleDeg: number
): AnchorPoint[] {
  const n = points.length;
  if (n < 3) {
    return points.map((p) => ({
      x: round2(p.x),
      y: round2(p.y),
      handleIn: { x: round2(p.x), y: round2(p.y) },
      handleOut: { x: round2(p.x), y: round2(p.y) },
      type: 'corner',
    }));
  }

  const strength = Math.max(0, Math.min(1, smoothingPct / 100)) * 0.36;
  const cornerRad = (cornerAngleDeg * Math.PI) / 180;

  return points.map((curr, i) => {
    const prev = points[(i - 1 + n) % n];
    const next = points[(i + 1) % n];

    const vinX = curr.x - prev.x;
    const vinY = curr.y - prev.y;
    const lenIn = Math.hypot(vinX, vinY) || 1;

    const voutX = next.x - curr.x;
    const voutY = next.y - curr.y;
    const lenOut = Math.hypot(voutX, voutY) || 1;

    const uinX = vinX / lenIn;
    const uinY = vinY / lenIn;
    const uoutX = voutX / lenOut;
    const uoutY = voutY / lenOut;

    const dot = Math.max(-1, Math.min(1, uinX * uoutX + uinY * uoutY));
    const turnAngle = Math.acos(dot); // 0 = straight, PI = 180deg U-turn

    if (curr.pinned || turnAngle >= cornerRad || strength <= 0.01) {
      return {
        x: round2(curr.x),
        y: round2(curr.y),
        handleIn: { x: round2(curr.x), y: round2(curr.y) },
        handleOut: { x: round2(curr.x), y: round2(curr.y) },
        type: 'corner' as const,
      };
    }

    // Smooth tangent bisector
    let tanX = uinX + uoutX;
    let tanY = uinY + uoutY;
    const tanLen = Math.hypot(tanX, tanY);
    if (tanLen < 1e-6) {
      return {
        x: round2(curr.x),
        y: round2(curr.y),
        handleIn: { x: round2(curr.x), y: round2(curr.y) },
        handleOut: { x: round2(curr.x), y: round2(curr.y) },
        type: 'corner' as const,
      };
    }
    tanX /= tanLen;
    tanY /= tanLen;

    // Attenuate handle strength smoothly as turnAngle approaches cornerRad so sharp tips never bulge or self-intersect
    const angleFactor = 1 - turnAngle / cornerRad;
    const effectiveStrength = strength * angleFactor;
    const hInLen = lenIn * effectiveStrength;
    const hOutLen = lenOut * effectiveStrength;

    return {
      x: round2(curr.x),
      y: round2(curr.y),
      handleIn: {
        x: round2(curr.x - tanX * hInLen),
        y: round2(curr.y - tanY * hInLen),
      },
      handleOut: {
        x: round2(curr.x + tanX * hOutLen),
        y: round2(curr.y + tanY * hOutLen),
      },
      type: 'smooth' as const,
    };
  });
}

export function subpathToSvgD(subpath: VectorSubpath): string {
  const pts = subpath.points;
  if (pts.length === 0) return '';
  if (pts.length === 1) return `M ${round2(pts[0].x)} ${round2(pts[0].y)}`;

  const parts: string[] = [`M ${round2(pts[0].x)} ${round2(pts[0].y)}`];
  const segCount = subpath.closed ? pts.length : pts.length - 1;

  for (let i = 0; i < segCount; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const isLine =
      Math.abs(a.handleOut.x - a.x) < 0.01 &&
      Math.abs(a.handleOut.y - a.y) < 0.01 &&
      Math.abs(b.handleIn.x - b.x) < 0.01 &&
      Math.abs(b.handleIn.y - b.y) < 0.01;

    if (isLine) {
      parts.push(`L ${round2(b.x)} ${round2(b.y)}`);
    } else {
      parts.push(
        `C ${round2(a.handleOut.x)} ${round2(a.handleOut.y)}, ${round2(b.handleIn.x)} ${round2(b.handleIn.y)}, ${round2(b.x)} ${round2(b.y)}`
      );
    }
  }

  if (subpath.closed) {
    parts.push('Z');
  }
  return parts.join(' ');
}

export function subpathsToSvgPathD(subpaths: VectorSubpath[]): string {
  return subpaths.map(subpathToSvgD).filter(Boolean).join(' ');
}

export function evaluateCubicBezier(
  p0: Point2D,
  p1: Point2D,
  p2: Point2D,
  p3: Point2D,
  t: number
): Point2D {
  const u = 1 - t;
  const tt = t * t;
  const uu = u * u;
  const uuu = uu * u;
  const ttt = tt * t;
  return {
    x: uuu * p0.x + 3 * uu * t * p1.x + 3 * u * tt * p2.x + ttt * p3.x,
    y: uuu * p0.y + 3 * uu * t * p1.y + 3 * u * tt * p2.y + ttt * p3.y,
  };
}

function lerpPt(a: Point2D, b: Point2D, t: number): Point2D {
  return {
    x: round2(a.x + (b.x - a.x) * t),
    y: round2(a.y + (b.y - a.y) * t),
  };
}

/**
 * Splits a cubic Bezier segment at parameter t using De Casteljau's algorithm,
 * preserving exact curve geometry while inserting a new AnchorPoint.
 */
export function insertAnchorOnSegment(
  subpath: VectorSubpath,
  segmentIndex: number,
  t: number
): VectorSubpath {
  const pts = subpath.points;
  const n = pts.length;
  if (n < 2) return subpath;

  const idxA = segmentIndex;
  const idxB = (segmentIndex + 1) % n;
  const a = pts[idxA];
  const b = pts[idxB];

  const p0 = { x: a.x, y: a.y };
  const p1 = a.handleOut;
  const p2 = b.handleIn;
  const p3 = { x: b.x, y: b.y };

  const q0 = lerpPt(p0, p1, t);
  const q1 = lerpPt(p1, p2, t);
  const q2 = lerpPt(p2, p3, t);

  const r0 = lerpPt(q0, q1, t);
  const r1 = lerpPt(q1, q2, t);
  const mid = lerpPt(r0, r1, t);

  const newA: AnchorPoint = {
    ...a,
    handleOut: q0,
  };
  const newMid: AnchorPoint = {
    x: mid.x,
    y: mid.y,
    handleIn: r0,
    handleOut: r1,
    type: 'smooth',
  };
  const newB: AnchorPoint = {
    ...b,
    handleIn: q2,
  };

  const nextPoints = [...pts];
  nextPoints[idxA] = newA;
  nextPoints[idxB] = newB;
  nextPoints.splice(idxA + 1, 0, newMid);

  return {
    ...subpath,
    points: nextPoints,
  };
}

export function closestPointOnSubpath(
  subpath: VectorSubpath,
  target: Point2D
): { segmentIndex: number; t: number; point: Point2D; distance: number } | null {
  const pts = subpath.points;
  if (pts.length < 2) return null;
  const segCount = subpath.closed ? pts.length : pts.length - 1;
  let bestDist = Infinity;
  let bestSeg = 0;
  let bestT = 0.5;
  let bestPt: Point2D = { x: pts[0].x, y: pts[0].y };

  const steps = 24;
  for (let i = 0; i < segCount; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      const p = evaluateCubicBezier(a, a.handleOut, b.handleIn, b, t);
      const d = Math.hypot(p.x - target.x, p.y - target.y);
      if (d < bestDist) {
        bestDist = d;
        bestSeg = i;
        bestT = t;
        bestPt = p;
      }
    }
  }

  return {
    segmentIndex: bestSeg,
    t: Math.max(0.05, Math.min(0.95, bestT)),
    point: bestPt,
    distance: bestDist,
  };
}

export function getPathBounds(path: VectorPath): {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
} {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const sp of path.subpaths) {
    for (const pt of sp.points) {
      if (pt.x < minX) minX = pt.x;
      if (pt.y < minY) minY = pt.y;
      if (pt.x > maxX) maxX = pt.x;
      if (pt.y > maxY) maxY = pt.y;
    }
  }

  if (!Number.isFinite(minX)) {
    return { minX: 0, minY: 0, maxX: 0, maxY: 0, width: 0, height: 0 };
  }

  return {
    minX,
    minY,
    maxX,
    maxY,
    width: maxX - minX,
    height: maxY - minY,
  };
}

function escapeXmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Масштабирует координаты векторного документа (например, из пикселей
 * предобработанного растра в пиксели рабочего изображения).
 * Структура слоёв, путей и подпутей сохраняется, длины штрихов пересчитываются.
 */
export function scaleVectorDocument(
  doc: VectorDocument,
  scaleX: number,
  scaleY: number
): VectorDocument {
  const scalePoint = (point: Point2D): Point2D => ({
    ...point,
    x: point.x * scaleX,
    y: point.y * scaleY,
  });

  const scaleAnchor = (anchor: AnchorPoint): AnchorPoint => ({
    ...anchor,
    x: anchor.x * scaleX,
    y: anchor.y * scaleY,
    handleIn: scalePoint(anchor.handleIn),
    handleOut: scalePoint(anchor.handleOut),
  });

  const scaleSubpath = (subpath: VectorSubpath): VectorSubpath => ({
    ...subpath,
    points: subpath.points.map(scaleAnchor),
  });

  const scalePath = (path: VectorPath): VectorPath => ({
    ...path,
    subpaths: path.subpaths.map(scaleSubpath),
    strokeWidth: path.strokeWidth * (Math.abs(scaleX) + Math.abs(scaleY)) * 0.5,
  });

  const scaleLayer = (layer: VectorLayer): VectorLayer => ({
    ...layer,
    paths: layer.paths.map(scalePath),
  });

  return {
    ...doc,
    width: doc.width * scaleX,
    height: doc.height * scaleY,
    layers: doc.layers.map(scaleLayer),
  };
}

export function documentToSvgString(
  doc: VectorDocument,
  options: { includeHiddenLayers?: boolean } = {}
): string {
  const { includeHiddenLayers = false } = options;
  const visibleLayers = includeHiddenLayers
    ? doc.layers
    : doc.layers.filter((l) => l.visible);

  const lines: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${round2(doc.width)} ${round2(doc.height)}" width="${round2(doc.width)}" height="${round2(doc.height)}">`,
  ];

  for (const layer of visibleLayers) {
    const groupAttrs = [
      `id="${escapeXmlAttr(layer.id)}"`,
      `data-name="${escapeXmlAttr(layer.name)}"`,
    ];
    if (layer.opacity < 1) {
      groupAttrs.push(`opacity="${round2(layer.opacity)}"`);
    }
    if (!layer.visible) {
      groupAttrs.push(`display="none"`);
    }
    lines.push(`  <g ${groupAttrs.join(' ')}>`);
    for (const path of layer.paths) {
      const d = subpathsToSvgPathD(path.subpaths);
      if (!d) continue;
      const attrs = [
        `id="${escapeXmlAttr(path.id)}"`,
        `d="${d}"`,
        `fill="${escapeXmlAttr(path.fill)}"`,
        `fill-rule="evenodd"`,
      ];
      if (path.stroke && path.stroke !== 'none' && path.strokeWidth > 0) {
        attrs.push(`stroke="${escapeXmlAttr(path.stroke)}"`);
        attrs.push(`stroke-width="${round2(path.strokeWidth)}"`);
        attrs.push(`stroke-linecap="round"`);
        attrs.push(`stroke-linejoin="round"`);
      }
      if (path.opacity < 1) {
        attrs.push(`opacity="${round2(path.opacity)}"`);
      }
      lines.push(`    <path ${attrs.join(' ')} />`);
    }
    lines.push(`  </g>`);
  }

  lines.push(`</svg>`);
  return lines.join('\n');
}

export function countLayerNodes(layer: VectorLayer): number {
  let count = 0;
  for (const p of layer.paths) {
    for (const sp of p.subpaths) {
      count += sp.points.length;
    }
  }
  return count;
}

/* ------------------------------------------------------------------ */
/*  Strict production containment (TASK 015, Co-2).                   */
/*  Independent production implementation — does NOT depend on        */
/*  src/engine/vektor/diagnostics.                                    */
/* ------------------------------------------------------------------ */

/**
 * Допуск строгого containment, px. Точки/рёбра, находящиеся от границы
 * родителя на расстоянии ≤ допуска, считаются касанием и строгим
 * вложением не являются.
 */
export const CONTAINMENT_EPSILON_PX = 1e-9;

/**
 * Диагностический счётчик вызовов геометрических проверок (TASK 015.2).
 * По умолчанию выключен (null): на горячем пути только проверка null,
 * постоянные production-счётчики не ведутся. Используется тестами и
 * benchmark-скриптами через setContainmentProbe().
 */
export interface ContainmentProbe {
  isValidContourCalls: number;
  hasSelfIntersectionCalls: number;
  /** Количество точных проверок containment (ringsStrictlyNested*). */
  containmentChecks: number;
}

let activeContainmentProbe: ContainmentProbe | null = null;

export function setContainmentProbe(probe: ContainmentProbe | null): void {
  activeContainmentProbe = probe;
}

/** Расстояние знака точки p до прямой ab (в px). */
function containmentLineSide(a: Point2D, b: Point2D, p: Point2D): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (len === 0) return Math.hypot(p.x - a.x, p.y - a.y);
  return (dx * (p.y - a.y) - dy * (p.x - a.x)) / len;
}

/** Точка p лежит на отрезке ab (с допуском CONTAINMENT_EPSILON_PX). */
function containmentPointOnSegment(p: Point2D, a: Point2D, b: Point2D): boolean {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  const e = CONTAINMENT_EPSILON_PX;
  if (len === 0) {
    return Math.hypot(p.x - a.x, p.y - a.y) <= e;
  }
  const cross = dx * (p.y - a.y) - dy * (p.x - a.x);
  if (Math.abs(cross) / len > e) return false;
  const dot = (p.x - a.x) * dx + (p.y - a.y) * dy;
  return dot >= -e && dot <= len * len + e;
}

/** Точка лежит на границе кольца (на любом из его рёбер). */
function containmentPointOnRingBoundary(p: Point2D, ring: Point2D[]): boolean {
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    if (containmentPointOnSegment(p, ring[i], ring[(i + 1) % n])) return true;
  }
  return false;
}

/** Отрезки ab и cd пересекаются (касание, пересечение, коллинеарный нахлест). */
function containmentSegmentsIntersect(
  a: Point2D,
  b: Point2D,
  c: Point2D,
  d: Point2D
): boolean {
  const e = CONTAINMENT_EPSILON_PX;
  const s1 = containmentLineSide(a, b, c);
  const s2 = containmentLineSide(a, b, d);
  const s3 = containmentLineSide(c, d, a);
  const s4 = containmentLineSide(c, d, b);
  const proper =
    ((s1 > e && s2 < -e) || (s1 < -e && s2 > e)) &&
    ((s3 > e && s4 < -e) || (s3 < -e && s4 > e));
  if (proper) return true;
  if (Math.abs(s1) <= e && containmentPointOnSegment(c, a, b)) return true;
  if (Math.abs(s2) <= e && containmentPointOnSegment(d, a, b)) return true;
  if (Math.abs(s3) <= e && containmentPointOnSegment(a, c, d)) return true;
  if (Math.abs(s4) <= e && containmentPointOnSegment(b, c, d)) return true;
  return false;
}

/**
 * Строгое геометрическое вложение child в parent БЕЗ повторной валидации.
 * Вызывающий обязан гарантировать, что оба контура уже прошли
 * isValidContour() (подготовленные узлы иерархии). Используется внутри
 * buildContourHierarchy()/buildAnchorContourHierarchy(), где каждый контур
 * валидируется один раз при подготовке списка valid.
 */
export function ringsStrictlyNestedPrepared(
  child: Point2D[],
  parent: Point2D[]
): boolean {
  const probe = activeContainmentProbe;
  if (probe) probe.containmentChecks++;
  for (const v of child) {
    if (containmentPointOnRingBoundary(v, parent)) return false;
    if (!pointInPolygon(v, parent)) return false;
  }
  for (let i = 0; i < child.length; i++) {
    const a1 = child[i];
    const a2 = child[(i + 1) % child.length];
    for (let j = 0; j < parent.length; j++) {
      const b1 = parent[j];
      const b2 = parent[(j + 1) % parent.length];
      if (containmentSegmentsIntersect(a1, a2, b1, b2)) return false;
    }
  }
  return true;
}

/**
 * Строгое геометрическое вложение child в parent:
 * 1. каждая вершина child строго внутри parent (не на границе);
 * 2. ни одно ребро child не пересекает и не касается границы parent;
 * 3. результат не зависит от направления обхода (even-odd pointInPolygon).
 * Ограничение: проверяется аппроксимирующий полигон, а не точная
 * кривая Bezier (см. sampleAnchorsPolygon).
 *
 * Публичная функция самостоятельно валидирует оба контура, поэтому
 * безопасна при независимом вызове с произвольными данными. Иерархия
 * использует ringsStrictlyNestedPrepared() для уже провалидированных узлов.
 */
export function ringsStrictlyNested(child: Point2D[], parent: Point2D[]): boolean {
  if (!isValidContour(child) || !isValidContour(parent)) return false;
  return ringsStrictlyNestedPrepared(child, parent);
}

/**
 * Трёхзначная классификация контура (TASK 015.2):
 *   - 'invalid' — меньше 3 вершин, неконечные координаты, нулевой сегмент
 *     (дубль соседних вершин) или нулевая площадь: контур не включается в
 *     иерархию и не выводится;
 *   - 'self-intersecting' — базово валиден, но имеет самопересечение/касание/
 *     коллинеарное наложение/повтор несоседних вершин: не может быть
 *     родителем или ребёнком в иерархии, но сохраняется как самостоятельный
 *     корневой контур (иначе теряются реальные заполняемые области —
 *     например, самокасающиеся границы квантизованных регионов);
 *   - 'valid' — полностью валиден и допускается к вложенности.
 */
export type ContourClassification = 'valid' | 'self-intersecting' | 'invalid';

export function classifyContour(points: Point2D[]): ContourClassification {
  const probe = activeContainmentProbe;
  if (probe) probe.isValidContourCalls++;
  const n = points.length;
  if (n < 3) return 'invalid';
  for (const p of points) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return 'invalid';
  }
  for (let i = 0; i < n; i++) {
    const a = points[i];
    const b = points[(i + 1) % n];
    if (a.x === b.x && a.y === b.y) return 'invalid'; // вырожденный сегмент / дубль
  }
  if (Math.abs(polygonSignedArea(points)) === 0) return 'invalid';
  if (hasSelfIntersection(points)) return 'self-intersecting';
  return 'valid';
}

/** Валидность контура для иерархии: ≥3 вершин, конечные координаты,
 *  ненулевая площадь, нет вырожденных (нулевых) сегментов и дублей-соседей,
 *  нет самопересечений (включая касание и коллинеарное наложение несоседей рёбер).
 *
 * Недопустимый контур не должен использоваться ни как родитель, ни как дочерний
 * в иерархии вложенности.
 */
export function isValidContour(points: Point2D[]): boolean {
  return classifyContour(points) === 'valid';
}

/** Axis-aligned bounding box контура. */
export interface ContourBBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export function computeContourBBox(points: Point2D[]): ContourBBox {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY };
}

/**
 * Быстрая отрицательная проверка: bbox дочернего контура должен помещаться
 * внутрь bbox родителя (с учетом epsilon), иначе строгое вложение невозможно.
 */
export function bboxesStrictlyContain(childBox: ContourBBox, parentBox: ContourBBox): boolean {
  const e = CONTAINMENT_EPSILON_PX;
  return !(
    childBox.minX < parentBox.minX - e ||
    childBox.maxX > parentBox.maxX + e ||
    childBox.minY < parentBox.minY - e ||
    childBox.maxY > parentBox.maxY + e
  );
}

/** Узел иерархии с предвычисленным bbox (P-4 оптимизация). */
export interface ContourHierarchyNode {
  points: Point2D[];
  absArea: number;
  signedArea: number;
  bbox: ContourBBox;
  parentIndex: number;
  depth: number;
}

/* ------------------------------------------------------------------ */
/*  Self-intersection detection (TASK 015.1, P1).                    */
/* ------------------------------------------------------------------ */

/**
 * Проверка коллинеарного наложения ДВУХ СОСЕДНИХ рёбер a-b и b-c
 * (общая вершина b; TASK 015.3).
 *
 * Соседние рёбра допустимо делят только общую вершину b. Наложение
 * ненулевой длины возникает, когда рёбра коллинеарны (в пределах
 * CONTAINMENT_EPSILON_PX), направлены в одну сторону от b (обратное
 * движение контура по той же линии) и длина перекрытия больше
 * CONTAINMENT_EPSILON_PX.
 *
 * Epsilon-семантика:
 *   - отклонение от общей прямой — расстояние (px) ≤ epsilon;
 *   - длина наложения — > epsilon (иначе считается отсутствием наложения).
 */
export function hasAdjacentCollinearOverlap(
  a: Point2D,
  b: Point2D,
  c: Point2D
): boolean {
  const e = CONTAINMENT_EPSILON_PX;
  const bax = a.x - b.x;
  const bay = a.y - b.y;
  const bcx = c.x - b.x;
  const bcy = c.y - b.y;

  // Направление от общей вершины b: при противоположных направлениях
  // (продолжение прямой вперёд) перекрытия нет — только общая вершина b.
  const dot = bax * bcx + bay * bcy;
  if (dot <= 0) return false;

  const lenBA = Math.hypot(bax, bay);
  const lenBC = Math.hypot(bcx, bcy);
  const overlap = Math.min(lenBA, lenBC);
  // Длина наложения вдоль общей прямой > epsilon.
  if (overlap <= e) return false;

  // Коллинеарность: расстояние каждого конца до прямой другого ребра ≤ e
  // (обе величины равны |cross| / len, отсюда |cross| ≤ e * min(len)).
  const cross = bax * bcy - bay * bcx;
  return Math.abs(cross) <= e * overlap;
}

/**
 * Проверяет, имеет ли замкнутый контур самопересечения.
 *
 * Обнаруживает:
 *   - коллинеарное наложение соседних рёбер (включая замыкающую пару) —
 *     обратное движение по той же линии ненулевой длины (TASK 015.3);
 *   - proper self-intersections (пересечение несоседей рёбер);
 *   - касание несоседей рёбер;
 *   - коллинеарное наложение несоседей рёбер;
 *   - повторяющиеся несоседние вершины.
 *
 * Соседние рёбра, делящие только общую вершину (обычный излом/поворот),
 * самопересечением не считаются.
 *
 * Стоимость: O(n) для соседних рёбер + O(n²) для несоседних в худшем
 * случае, с bbox-предфильтром по парам рёбер.
 */
export function hasSelfIntersection(points: Point2D[]): boolean {
  const probe = activeContainmentProbe;
  if (probe) probe.hasSelfIntersectionCalls++;
  const n = points.length;
  if (n < 3) return false;

  // Соседние рёбра (включая замыкающую пару): только коллинеарное
  // наложение ненулевой длины, обычная общая вершина допустима.
  for (let i = 0; i < n; i++) {
    const a = points[i];
    const b = points[(i + 1) % n];
    const c = points[(i + 2) % n];
    if (hasAdjacentCollinearOverlap(a, b, c)) return true;
  }

  if (n < 4) return false; // у треугольника все пары рёбер соседние

  // Быстрый предфильтр: если все вершины лежат на одной прямой, контур
  // вырожденный и уже отклоняется по площади (isValidContour).
  // Для больших контуров проверяем пары рёбер с bbox-предфильтром.
  for (let i = 0; i < n; i++) {
    const a1 = points[i];
    const a2 = points[(i + 1) % n];
    const aMinX = Math.min(a1.x, a2.x);
    const aMaxX = Math.max(a1.x, a2.x);
    const aMinY = Math.min(a1.y, a2.y);
    const aMaxY = Math.max(a1.y, a2.y);

    for (let j = i + 1; j < n; j++) {
      // Пропускаем соседние рёбра (делят общую вершину).
      if (j === i) continue;
      if (j === (i + 1) % n) continue;
      if (i === (j + 1) % n) continue;

      const b1 = points[j];
      const b2 = points[(j + 1) % n];

      // bbox-предфильтр: если bbox рёбер не перекрываются, они не пересекаются.
      const bMinX = Math.min(b1.x, b2.x);
      const bMaxX = Math.max(b1.x, b2.x);
      const bMinY = Math.min(b1.y, b2.y);
      const bMaxY = Math.max(b1.y, b2.y);
      if (aMaxX < bMinX || bMaxX < aMinX || aMaxY < bMinY || bMaxY < aMinY) continue;

      // Повторяющиеся несоседние вершины.
      if ((a1.x === b1.x && a1.y === b1.y) ||
          (a1.x === b2.x && a1.y === b2.y) ||
          (a2.x === b1.x && a2.y === b1.y) ||
          (a2.x === b2.x && a2.y === b2.y)) {
        return true;
      }

      if (containmentSegmentsIntersect(a1, a2, b1, b2)) return true;
    }
  }
  return false;
}

/* ------------------------------------------------------------------ */
/*  Spatial grid index for fast containment candidate retrieval (P-4). */
/* ------------------------------------------------------------------ */

/**
 * Пространственная сетка для быстрого поиска кандидатов на роль родителя.
 *
 * Каждый контур регистрируется во всех ячейках, которые перекрывает его bbox.
 * Запрос возвращает индексы контуров, чьи bbox перекрываются с запрашиваемым
 * bbox — это резко сокращает количество пар, для которых нужна точная
 * геометрическая проверка ringsStrictlyNested().
 *
 * Ячейки хранятся в плоском массиве для минимизации аллокаций.
 */
export interface ContourSpatialIndex {
  readonly cellSize: number;
  readonly ox: number;
  readonly oy: number;
  readonly cols: number;
  readonly rows: number;
  /** cells[row * cols + col] -> индексы контуров. */
  readonly cells: number[][];
}

/**
 * Построить пространственный индекс по массиву контуров с их bbox.
 */
export function buildContourSpatialIndex(
  nodes: { readonly bbox: ContourBBox }[],
  cellSize?: number
): ContourSpatialIndex {
  if (nodes.length === 0) {
    return { cellSize: 1, ox: 0, oy: 0, cols: 1, rows: 1, cells: [[]] };
  }

  // Общие границы всех контуров.
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const node of nodes) {
    const b = node.bbox;
    if (b.minX < minX) minX = b.minX;
    if (b.minY < minY) minY = b.minY;
    if (b.maxX > maxX) maxX = b.maxX;
    if (b.maxY > maxY) maxY = b.maxY;
  }

  const width = maxX - minX;
  const height = maxY - minY;
  const maxDim = Math.max(width, height, 1);

  // Размер ячейки подбираем так, чтобы всего ячеек было порядка sqrt(N)*2,
  // что даёт хороший баланс между количеством ячеек и насыщенностью.
  const defaultCellSize = maxDim / Math.max(2, Math.floor(Math.sqrt(nodes.length) * 2));
  const cs = cellSize !== undefined && cellSize > 0 ? cellSize : defaultCellSize;

  const ox = minX;
  const oy = minY;
  const cols = Math.max(1, Math.ceil(width / cs));
  const rows = Math.max(1, Math.ceil(height / cs));
  const cells: number[][] = [];
  for (let i = 0; i < cols * rows; i++) cells.push([]);

  for (let idx = 0; idx < nodes.length; idx++) {
    const b = nodes[idx].bbox;
    const c0 = Math.max(0, Math.floor((b.minX - ox) / cs));
    const r0 = Math.max(0, Math.floor((b.minY - oy) / cs));
    const c1 = Math.min(cols - 1, Math.floor((b.maxX - ox) / cs));
    const r1 = Math.min(rows - 1, Math.floor((b.maxY - oy) / cs));
    for (let r = r0; r <= r1; r++) {
      const base = r * cols;
      for (let c = c0; c <= c1; c++) {
        cells[base + c].push(idx);
      }
    }
  }

  return { cellSize: cs, ox, oy, cols, rows, cells };
}

/**
 * Запросить индексы контуров, чьи bbox перекрываются с заданным bbox.
 * Результат содержит уникальные индексы (в случайном порядке по ячейкам).
 */
export function queryContourSpatialIndex(
  index: ContourSpatialIndex,
  bbox: ContourBBox
): number[] {
  const { cellSize, ox, oy, cols, rows, cells } = index;
  const e = CONTAINMENT_EPSILON_PX;

  const c0 = Math.max(0, Math.floor((bbox.minX - ox - e) / cellSize));
  const r0 = Math.max(0, Math.floor((bbox.minY - oy - e) / cellSize));
  const c1 = Math.min(cols - 1, Math.floor((bbox.maxX - ox + e) / cellSize));
  const r1 = Math.min(rows - 1, Math.floor((bbox.maxY - oy + e) / cellSize));

  const found: number[] = [];
  for (let r = r0; r <= r1; r++) {
    const base = r * cols;
    for (let c = c0; c <= c1; c++) {
      const cell = cells[base + c];
      for (let k = 0; k < cell.length; k++) found.push(cell[k]);
    }
  }
  return found;
}
