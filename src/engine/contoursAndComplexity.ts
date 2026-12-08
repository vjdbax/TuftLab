/**
 * Чистые алгоритмы извлечения контуров и анализа сложности тафтинга.
 * Модуль не зависит от React: принимает типизированные буферы и физические размеры.
 */
import type { BoundingBox } from './imageMask';
import type { ComplexityLevel, ComplexityReport, ContourPath, ContourPoint } from '../types';

/* ------------------------------------------------------------------ */
/*  Контуры                                                            */
/* ------------------------------------------------------------------ */

export interface ContourExtractParams {
  /** Рабочая ширина изображения, px. */
  width: number;
  /** Рабочая высота изображения, px. */
  height: number;
  /** Карта цветов (−1 — фон). */
  colorMap: Int16Array;
  /** Маска ковра: 1 — ковёр, 0 — удалённый фон. */
  rugMask: Uint8Array;
  /** Физический размер области boundingBox по ширине, см. */
  widthCm: number;
  /** Физический размер области boundingBox по высоте, см. */
  heightCm: number;
  /** Габариты ковра в пикселях (для масштаба px→мм). */
  boundingBox: BoundingBox | null;
  /** Сглаживание Чайкина: 0..5 итераций (0 — без сглаживания). */
  smoothing: number;
  /** Фильтровать контуры короче minContourLengthMm. */
  filterShort: boolean;
  /** Минимальная длина контура, мм (при включённой фильтрации). */
  minContourLengthMm: number;
  /** Толщина линий для отрисовки, px (параметр UI, движком не используется). */
  lineThicknessPx?: number;
}

export interface ContourExtractResult {
  /** Упорядоченные полилинии. Замкнутые контуры содержат дублированную первую точку. */
  paths: ContourPath[];
  /** Цвет региона (colorIndexA) для каждого контура, параллельно paths. */
  colorIndices: number[];
  /** Общая длина всех контуров, м. */
  totalContourMeters: number;
  /** Плотность контуров, м/м² площади ковра. */
  metersPerM2: number;
  /** Масштаб изображения: пикселей в 1 мм (средний по осям). */
  pxPerMm: number;
  /** Маска угловых точек всех контуров (1 — угловая точка). */
  pointMask: Uint8Array;
}

/** Физический масштаб: мм на один пиксель по обеим осям. */
function scaleMmPerPx(
  boundingBox: BoundingBox | null,
  width: number,
  height: number,
  widthCm: number,
  heightCm: number,
): { mmPerPxX: number; mmPerPxY: number } {
  const boxW = boundingBox ? boundingBox.width : width;
  const boxH = boundingBox ? boundingBox.height : height;
  const mmPerPxX = widthCm > 0 && boxW > 0 ? (widthCm * 10) / boxW : 1;
  const mmPerPxY = heightCm > 0 && boxH > 0 ? (heightCm * 10) / boxH : 1;
  return { mmPerPxX, mmPerPxY };
}

/** Площадь ковра, м² (по маске и физическому масштабу). */
function rugAreaM2(
  rugMask: Uint8Array,
  width: number,
  height: number,
  mmPerPxX: number,
  mmPerPxY: number,
): number {
  let pixels = 0;
  for (let p = 0; p < width * height && p < rugMask.length; p++) {
    if (rugMask[p] === 1) pixels += 1;
  }
  return (pixels * mmPerPxX * mmPerPxY) / 1_000_000;
}

/** Длина полилинии в мм с учётом пиксельного масштаба. */
function polylineLengthMm(
  points: ContourPoint[],
  closed: boolean,
  mmPerPxX: number,
  mmPerPxY: number,
): number {
  let total = 0;
  const count = closed && points.length > 1 ? points.length : points.length - 1;
  for (let i = 0; i < count; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    const dx = (b.x - a.x) * mmPerPxX;
    const dy = (b.y - a.y) * mmPerPxY;
    total += Math.sqrt(dx * dx + dy * dy);
  }
  return total;
}

/** Алгоритм Рамера–Дугласа–Пекера для открытой цепочки точек. */
function simplifyOpen(points: ContourPoint[], epsilon: number): ContourPoint[] {
  if (points.length <= 2) return points.slice();
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;
  const stack: number[] = [0, points.length - 1];
  while (stack.length > 0) {
    const last = stack.pop() as number;
    const first = stack.pop() as number;
    if (last - first < 2) continue;
    const a = points[first];
    const b = points[last];
    const ex = b.x - a.x;
    const ey = b.y - a.y;
    const len = Math.sqrt(ex * ex + ey * ey);
    let maxDist = -1;
    let maxIndex = -1;
    for (let i = first + 1; i < last; i++) {
      const p = points[i];
      const dist = len > 0
        ? Math.abs((p.x - a.x) * ey - (p.y - a.y) * ex) / len
        : Math.hypot(p.x - a.x, p.y - a.y);
      if (dist > maxDist) {
        maxDist = dist;
        maxIndex = i;
      }
    }
    if (maxDist > epsilon && maxIndex > 0) {
      keep[maxIndex] = 1;
      stack.push(first, maxIndex, maxIndex, last);
    }
  }
  const result: ContourPoint[] = [];
  for (let i = 0; i < points.length; i++) {
    if (keep[i] === 1) result.push(points[i]);
  }
  return result;
}

/** Упрощение замкнутого контура: разрез в самой дальней точке + RDP по половинам. */
function simplifyClosed(points: ContourPoint[], epsilon: number): ContourPoint[] {
  const open = points.slice();
  if (open.length > 1) {
    const first = open[0];
    const last = open[open.length - 1];
    if (Math.hypot(first.x - last.x, first.y - last.y) < 1e-9) {
      open.pop(); // убираем дубликат точки замыкания
    }
  }
  if (open.length <= 4) return open;
  const anchor = open[0];
  let splitIndex = 1;
  let maxDist = -1;
  for (let i = 1; i < open.length; i++) {
    const d = Math.hypot(open[i].x - anchor.x, open[i].y - anchor.y);
    if (d > maxDist) {
      maxDist = d;
      splitIndex = i;
    }
  }
  const chainA = open.slice(0, splitIndex + 1);
  const chainB = open.slice(splitIndex).concat([anchor]);
  const a = simplifyOpen(chainA, epsilon);
  const b = simplifyOpen(chainB, epsilon);
  const merged = a.slice(0, a.length - 1).concat(b.slice(0, b.length - 1));
  if (merged.length < 3) return open;
  return merged;
}

/** Один шаг сглаживания Чайкина для замкнутого контура. */
function chaikinClosed(points: ContourPoint[]): ContourPoint[] {
  const out: ContourPoint[] = [];
  const n = points.length;
  for (let i = 0; i < n; i++) {
    const p = points[i];
    const q = points[(i + 1) % n];
    out.push({ x: p.x * 0.75 + q.x * 0.25, y: p.y * 0.75 + q.y * 0.25 });
    out.push({ x: p.x * 0.25 + q.x * 0.75, y: p.y * 0.25 + q.y * 0.75 });
  }
  return out;
}

/**:
 * Извлекает граничные контуры между цветами и между цветом и фоном.
 *
 * Топологический граф границ: каждое ребро между цветом A и соседом B
 * собирается ровно один раз (каноническая пара (min(A,B), max(A,B))).
 * Граф разрезается на цепи между узловыми вершинами (степень != 2) и
 * замкнутые петли. Каждая цепь сглаживается Чайкиным / упрощается RDP с
 * жёсткой фиксацией крайних узловых точек — смежные границы всегда
 * стыкуются в узлах, никогда не дублируются и не накладываются друг на друга.
 */
export function extractContours(params: ContourExtractParams): ContourExtractResult {
  const {
    width,
    height,
    colorMap,
    rugMask,
    widthCm,
    heightCm,
    boundingBox,
    smoothing,
    filterShort,
    minContourLengthMm,
  } = params;

  const total = width * height;
  const empty: ContourExtractResult = {
    paths: [],
    colorIndices: [],
    totalContourMeters: 0,
    metersPerM2: 0,
    pxPerMm: 1,
    pointMask: new Uint8Array(total),
  };
  if (total <= 0 || colorMap.length !== total || rugMask.length !== total) {
    return empty;
  }

  const { mmPerPxX, mmPerPxY } = scaleMmPerPx(boundingBox, width, height, widthCm, heightCm);
  const pxPerMm = 2 / (mmPerPxX + mmPerPxY);
  const areaM2 = rugAreaM2(rugMask, width, height, mmPerPxX, mmPerPxY);

  /* ------------------------------------------------------------------ */
  /*  1. Граничные рёбра: каждая граница цветA <-> цветB — ровно один раз  */
  /* ------------------------------------------------------------------ */

  /** Цвет пикселя или −1, если фон / не ковер / за пределами кадра. */
  const cellColor = (x: number, y: number): number => {
    if (x < 0 || y < 0 || x >= width || y >= height) return -1;
    const p = y * width + x;
    if (rugMask[p] !== 1 || colorMap[p] < 0) return -1;
    return colorMap[p];
  };

  /** Канонический ключ пары цветов (меньший всегда первым). */
  const edgeKey = (a: number, b: number): string => {
    const lo = Math.min(a, b);
    const hi = Math.max(a, b);
    return `${lo},${hi}`;
  };

  /** Вершина графа: угол ячейки (x, y). */
  interface GraphVertex {
    x: number;
    y: number;
  }

  /** Направленное ребро графа между двумя вершинами. */
  interface GraphEdge {
    from: GraphVertex;
    to: GraphVertex;
    region: number;
    neighbor: number;
    key: string;
    used: boolean;
  }

  const edges: GraphEdge[] = [];
  const edgeByKey = new Map<string, GraphEdge[]>();

  const makePair = (x: number, y: number): [number, number] => y === -1 ? [x, -1] : x === -1 ? [y, -1] : x < y ? [x, y] : [y, x];
  const registerEdge = (from: GraphVertex, to: GraphVertex, ca: number, cb: number): void => {
    const [region, neighbor] = makePair(ca, cb);
    const key = edgeKey(region, neighbor);
    const edge: GraphEdge = { from, to, region, neighbor, key, used: false };
    edges.push(edge);
    const bucket = edgeByKey.get(key);
    if (bucket) bucket.push(edge); else edgeByKey.set(key, [edge]);
  };
  for (let y = -1; y < height; y++) {
    for (let x = -1; x < width; x++) {
      const region = cellColor(x, y);
      const right = cellColor(x + 1, y);
      if (region !== right) registerEdge({ x: x + 1, y }, { x: x + 1, y: y + 1 }, region, right);
      const bottom = cellColor(x, y + 1);
      if (region !== bottom) registerEdge({ x, y: y + 1 }, { x: x + 1, y: y + 1 }, region, bottom);
    }
  }
  const vertexKey = (v: GraphVertex): string => v.x + ',' + v.y;
  const vertexEdges = new Map<string, GraphEdge[]>();
  for (const edge of edges) {
    for (const v of [edge.from, edge.to]) {
      const k = vertexKey(v);
      let arr = vertexEdges.get(k);
      if (!arr) { arr = []; vertexEdges.set(k, arr); }
      arr.push(edge);
    }
  }
  const isJunction = (v: GraphVertex): boolean => { const arr = vertexEdges.get(vertexKey(v)); return arr === undefined || arr.length !== 2; };
  const chains: { points: ContourPoint[]; region: number; neighbor: number; closed: boolean }[] = [];
  const traceFromEdge = (startEdge: GraphEdge, startVertex: GraphVertex, allowClosed: boolean): void => {
    startEdge.used = true;
    const chainPoints: ContourPoint[] = [{ x: startVertex.x, y: startVertex.y }];
    let currentEdge = startEdge;
    let currentTo = startEdge.from.x === startVertex.x && startEdge.from.y === startVertex.y ? startEdge.to : startEdge.from;
    chainPoints.push({ x: currentTo.x, y: currentTo.y });
    let closed = false;
    while (true) {
      if (currentTo.x === startVertex.x && currentTo.y === startVertex.y) { closed = true; break; }
      if (!allowClosed && isJunction(currentTo)) break;
      const candidates = vertexEdges.get(vertexKey(currentTo)) ?? [];
      let next: GraphEdge | null = null;
      for (const c of candidates) { if (!c.used && c !== currentEdge && c.key === startEdge.key) { next = c; break; } }
      if (!next) { for (const c of candidates) { if (!c.used && c !== currentEdge) { next = c; break; } } }
      if (!next) break;
      next.used = true;
      const nextTo = next.from.x === currentTo.x && next.from.y === currentTo.y ? next.to : next.from;
      chainPoints.push({ x: nextTo.x, y: nextTo.y });
      currentEdge = next;
      currentTo = nextTo;
    }
    if (closed ? chainPoints.length >= 3 : chainPoints.length >= 2) {
      chains.push({ points: chainPoints, region: startEdge.region, neighbor: startEdge.neighbor, closed });
    }
  };
  for (const edge of edges) {
    if (edge.used) continue;
    if (isJunction(edge.from)) traceFromEdge(edge, edge.from, false);
    else if (isJunction(edge.to)) traceFromEdge(edge, edge.to, false);
  }
  for (const edge of edges) { if (!edge.used) traceFromEdge(edge, edge.from, true); }
  const smoothingSteps = clampInt(Math.round(smoothing), 0, 5);
  const epsilon = smoothingSteps > 0 ? 0.9 : 0.25;
  const paths: ContourPath[] = [];
  const colorIndices: number[] = [];
  const pointMask = new Uint8Array(total);
  let totalMm = 0;
  for (const chain of chains) {
    let points = chain.points;
    if (chain.closed) {
      for (let i = 0; i < smoothingSteps; i++) points = chaikinClosed(points);
      points = simplifyClosed(points, epsilon);
      if (points.length < 3) continue;
    } else {
      if (smoothingSteps > 0) points = chaikinOpenFixed(points, smoothingSteps);
      points = simplifyOpenFixed(points, epsilon);
      if (points.length < 2) continue;
    }
    const lengthMm = polylineLengthMm(points, chain.closed, mmPerPxX, mmPerPxY);
    if (filterShort && lengthMm < minContourLengthMm) continue;

    // Положительная площадь (координаты «вниз») — внешняя граница региона.
    let area2 = 0;
    const count = chain.closed ? points.length : points.length - 1;
    for (let i = 0; i < count; i++) {
      const a = points[i];
      const b = points[(i + 1) % points.length];
      area2 += a.x * b.y - b.x * a.y;
    }
    const isOuterBoundary = area2 > 0;

    // Замкнутый контур дублирует первую точку в конце — удобно для отрисовки.
    const finalPoints = chain.closed && points.length > 0
      ? points.concat([{ x: points[0].x, y: points[0].y }])
      : points;

    for (const point of finalPoints) {
      const ix = Math.min(width - 1, Math.max(0, Math.round(point.x)));
      const iy = Math.min(height - 1, Math.max(0, Math.round(point.y)));
      pointMask[iy * width + ix] = 1;
    }

    paths.push({
      points: finalPoints,
      isOuterBoundary,
      colorIndexA: chain.region,
      colorIndexB: chain.neighbor,
      lengthMm,
    });
    colorIndices.push(chain.region);
    totalMm += lengthMm;
  }

  const totalContourMeters = totalMm / 1000;
  return {
    paths,
    colorIndices,
    totalContourMeters,
    metersPerM2: areaM2 > 0 ? totalContourMeters / areaM2 : 0,
    pxPerMm,
    pointMask,
  };
}

/**.
 * Сглаживание Чайкина для разомкнутой цепи с фиксацией крайних точек
 * (начало и конец не сдвигаются — цепи стыкуются в узловых вершинах).
 */
function chaikinOpenFixed(points: ContourPoint[], steps: number): ContourPoint[] {
  let current = points;
  for (let s = 0; s < steps; s++) {
    const next: ContourPoint[] = [current[0]]; // фиксируем начало
    for (let i = 0; i < current.length - 1; i++) {
      const p = current[i];
      const q = current[i + 1];
      next.push({ x: p.x * 0.75 + q.x * 0.25, y: p.y * 0.75 + q.y * 0.25 });
      next.push({ x: p.x * 0.25 + q.x * 0.75, y: p.y * 0.25 + q.y * 0.75 });
    }
    next.push(current[current.length - 1]); // фиксируем конец
    current = next;
  }
  return current;
}

/**.
 * Упрощение Рамера–Дугласа–Пекера для разомкнутой цепи с фиксацией
 * крайних точек.
 */
function simplifyOpenFixed(points: ContourPoint[], epsilon: number): ContourPoint[] {
  if (points.length <= 2) return points.slice();
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;
  const stack: number[] = [0, points.length - 1];
  while (stack.length > 0) {
    const last = stack.pop() as number;
    const first = stack.pop() as number;
    if (last - first < 2) continue;
    const a = points[first];
    const b = points[last];
    const ex = b.x - a.x;
    const ey = b.y - a.y;
    const len = Math.sqrt(ex * ex + ey * ey);
    let maxDist = -1;
    let maxIndex = -1;
    for (let i = first + 1; i < last; i++) {
      const p = points[i];
      const dist = len > 0
        ? Math.abs((p.x - a.x) * ey - (p.y - a.y) * ex) / len
        : Math.hypot(p.x - a.x, p.y - a.y);
      if (dist > maxDist) {
        maxDist = dist;
        maxIndex = i;
      }
    }
    if (maxDist > epsilon && maxIndex > 0) {
      keep[maxIndex] = 1;
      stack.push(first, maxIndex, maxIndex, last);
    }
  }
  const result: ContourPoint[] = [];
  for (let i = 0; i < points.length; i++) {
    if (keep[i] === 1) result.push(points[i]);
  }
  return result;
}
/* ------------------------------------------------------------------ */
/*  Анализ сложности                                                   */
/* ------------------------------------------------------------------ */

export interface ComplexityParams {
  colorMap: Int16Array;
  rugMask: Uint8Array;
  width: number;
  height: number;
  widthCm: number;
  heightCm: number;
  boundingBox: BoundingBox | null;
  /** Число цветов в палитре (после квантизации). */
  paletteColorCount: number;
  /** Общая длина контуров, м (результат extractContours). */
  totalContourMeters: number;
  /** Ширина строчки пистолета, мм (по умолчанию 5). */
  gunWidthMm?: number;
  /** Минимальная площадь мелкой детали, мм² (по умолчанию 120). */
  minIslandAreaMm2?: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function clampInt(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function roundTo(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function clamp01(value: number): number {
  return clamp(value, 0, 1);
}

const INF_OFFSET = 16384;

/**
 * Квадрат расстояния до ближайшего пикселя с mask === 0 (2-проходный алгоритм
 * Дэниэлссона). edgeAsBackground — считать пиксели на границе кадра фоном
 * (расстояние за пределы изображения).
 */
function distanceTransformSquared(
  mask: Uint8Array,
  width: number,
  height: number,
  edgeAsBackground: boolean,
): Int32Array {
  const total = width * height;
  const dx = new Int32Array(total);
  const dy = new Int32Array(total);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = y * width + x;
      if (mask[p] === 0) {
        dx[p] = 0;
        dy[p] = 0;
      } else if (
        edgeAsBackground &&
        (x === 0 || y === 0 || x === width - 1 || y === height - 1)
      ) {
        dx[p] = 1; // фон лежит за пределами кадра
        dy[p] = 0;
      } else {
        dx[p] = INF_OFFSET;
        dy[p] = INF_OFFSET;
      }
    }
  }

  const relax = (
    x: number,
    y: number,
    nx: number,
    ny: number,
    outX: Int32Array,
    outY: Int32Array,
  ): void => {
    if (nx < 0 || ny < 0 || nx >= width || ny >= height) return;
    const n = ny * width + nx;
    const baseX = outX[n];
    const baseY = outY[n];
    if (baseX >= INF_OFFSET && baseY >= INF_OFFSET) return;
    const candX = nx - x + baseX;
    const candY = ny - y + baseY;
    const p = y * width + x;
    const current = outX[p] * outX[p] + outY[p] * outY[p];
    const cand = candX * candX + candY * candY;
    if (cand < current) {
      outX[p] = candX;
      outY[p] = candY;
    }
  };

  // Проход 1: слева-направо, сверху-вниз.
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      relax(x, y, x - 1, y, dx, dy);
      relax(x, y, x, y - 1, dx, dy);
      relax(x, y, x - 1, y - 1, dx, dy);
      relax(x, y, x + 1, y - 1, dx, dy);
    }
  }
  // Проход 2: справа-налево, снизу-вверх.
  for (let y = height - 1; y >= 0; y--) {
    for (let x = width - 1; x >= 0; x--) {
      relax(x, y, x + 1, y, dx, dy);
      relax(x, y, x, y + 1, dx, dy);
      relax(x, y, x + 1, y + 1, dx, dy);
      relax(x, y, x - 1, y + 1, dx, dy);
    }
  }

  const dist = new Int32Array(total);
  for (let p = 0; p < total; p++) {
    const ax = dx[p];
    const ay = dy[p];
    dist[p] = ax >= INF_OFFSET && ay >= INF_OFFSET ? 0x7fffffff : ax * ax + ay * ay;
  }
  return dist;
}

/** Компоненты связности (8-соседей) по foreground; возвращает метки и число регионов. */
function labelComponents(
  foreground: Uint8Array,
  sameColor: Int16Array | null,
  width: number,
  height: number,
  outLabels: Int32Array,
): number {
  const total = width * height;
  outLabels.fill(-1);
  const queue = new Int32Array(total);
  let region = 0;
  for (let start = 0; start < total; start++) {
    if (foreground[start] !== 1 || outLabels[start] >= 0) continue;
    const color = sameColor ? sameColor[start] : 0;
    let head = 0;
    let tail = 0;
    queue[tail++] = start;
    outLabels[start] = region;
    while (head < tail) {
      const p = queue[head++];
      const x = p % width;
      const y = (p / width) | 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
          const np = ny * width + nx;
          if (foreground[np] !== 1 || outLabels[np] >= 0) continue;
          if (sameColor && sameColor[np] !== color) continue;
          outLabels[np] = region;
          queue[tail++] = np;
        }
      }
    }
    region += 1;
  }
  return region;
}

/**
 * Анализ сложности тафтинга: регионы, мелкие островки, тонкие линии
 * (морфологическое открытие по ширине строчки) и итоговый индекс 1.0–10.0.
 */
export function analyzeComplexity(params: ComplexityParams): ComplexityReport {
  const {
    colorMap,
    rugMask,
    width,
    height,
    widthCm,
    heightCm,
    boundingBox,
    paletteColorCount,
    totalContourMeters,
  } = params;
  const gunWidthMm = params.gunWidthMm ?? 5;
  const minIslandAreaMm2 = params.minIslandAreaMm2 ?? 120;

  const total = width * height;
  const valid = total > 0 && colorMap.length === total && rugMask.length === total;

  const smallIslandMask = new Uint8Array(total);
  const thinLineMask = new Uint8Array(total);
  const { mmPerPxX, mmPerPxY } = scaleMmPerPx(boundingBox, width, height, widthCm, heightCm);
  const pxPerMm = 2 / (mmPerPxX + mmPerPxY);
  const areaM2 = valid ? rugAreaM2(rugMask, width, height, mmPerPxX, mmPerPxY) : 0;

  let totalRegions = 0;
  let smallIslandsCount = 0;
  let thinCount = 0;
  let rugPixels = 0;

  if (valid && areaM2 > 0) {
    /* --- Фон и регионы --- */
    const foreground = new Uint8Array(total);
    for (let p = 0; p < total; p++) {
      if (rugMask[p] === 1 && colorMap[p] >= 0) foreground[p] = 1;
      if (rugMask[p] === 1) rugPixels += 1;
    }

    const labels = new Int32Array(total);
    // регионы отдельных цветов: связность считаем внутри одного цвета
    // (метки глобальные, но BFS ограничен одинаковым colorMap)
    totalRegions = labelComponents(foreground, colorMap, width, height, labels);

    // --- Мелкие островки и границы регионов ---
    const componentArea = new Float64Array(totalRegions);
    for (let p = 0; p < total; p++) {
      if (labels[p] >= 0) componentArea[labels[p]] += 1;
    }
    const areaMm2PerPx = 1 / (pxPerMm * pxPerMm);
    for (let region = 0; region < totalRegions; region++) {
      if (componentArea[region] * areaMm2PerPx < minIslandAreaMm2) {
        smallIslandsCount += 1;
      }
    }
    for (let p = 0; p < total; p++) {
      if (labels[p] >= 0) {
        const region = labels[p];
        if (componentArea[region] * areaMm2PerPx < minIslandAreaMm2) {
          smallIslandMask[p] = 1;
        }
      }
    }

    /* --- Тонкие линии: морфологическое открытие радиусом gunWidthMm/2 --- */
    const radiusPx = (gunWidthMm / 2) * pxPerMm;
    const radiusSquared = radiusPx * radiusPx;

    // Эрозия: пиксели, чьё расстояние до фона больше радиуса.
    const eroded = new Uint8Array(total);
    if (radiusSquared > 0) {
      const distToBackground = distanceTransformSquared(foreground, width, height, true);
      for (let p = 0; p < total; p++) {
        if (foreground[p] === 1 && distToBackground[p] > radiusSquared) {
          eroded[p] = 1;
        }
      }
      // Дилатация: расстояние от каждого пикселя до эродированного множества.
      const inverse = new Uint8Array(total);
      for (let p = 0; p < total; p++) inverse[p] = eroded[p] === 1 ? 0 : 1;
      const distToEroded = distanceTransformSquared(inverse, width, height, false);
      for (let p = 0; p < total; p++) {
        if (foreground[p] === 1 && distToEroded[p] > radiusSquared) {
          thinLineMask[p] = 1;
          thinCount += 1;
        }
      }
    }

  }

  /* --- Число проблемных зон тонких линий --- */
  let thinZones = 0;
  if (thinCount > 0) {
    const visited = new Uint8Array(total);
    const queue = new Int32Array(total);
    for (let start = 0; start < total; start++) {
      if (thinLineMask[start] !== 1 || visited[start] === 1) continue;
      thinZones += 1;
      let head = 0;
      let tail = 0;
      queue[tail++] = start;
      visited[start] = 1;
      while (head < tail) {
        const p = queue[head++];
        const x = p % width;
        const y = (p / width) | 0;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            const nx = x + dx;
            const ny = y + dy;
            if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
            const np = ny * width + nx;
            if (thinLineMask[np] === 1 && visited[np] === 0) {
              visited[np] = 1;
              queue[tail++] = np;
            }
          }
        }
      }
    }
  }

  const thinAreaPercent = rugPixels > 0 ? (thinCount / rugPixels) * 100 : 0;
  const contourDensityM2 = areaM2 > 0 ? totalContourMeters / areaM2 : 0;

  /* --- Взвешенная формула индекса --- */
  const colorNorm = clamp01((paletteColorCount - 1) / 15);
  const regionNorm = clamp01(totalRegions / 40);
  const contourNorm = clamp01(contourDensityM2 / 80);
  const thinNorm = clamp01(thinAreaPercent / 15);
  const islandNorm = clamp01(smallIslandsCount / 100);

  const score =
    colorNorm * 0.2 +
    regionNorm * 0.22 +
    contourNorm * 0.24 +
    thinNorm * 0.18 +
    islandNorm * 0.16;

  const complexityIndex = clamp(roundTo(1 + score * 9, 1), 1, 10);
  const level: ComplexityLevel =
    complexityIndex >= 8
      ? 'Очень сложный'
      : complexityIndex >= 6
        ? 'Сложный'
        : complexityIndex >= 3.5
          ? 'Средний'
          : 'Лёгкий';
  const laborMultiplier = clamp(roundTo(1 + 1.4 * clamp01((complexityIndex - 1) / 9), 2), 1, 2.4);

  /* --- Факторы сложности (короткие пояснения) --- */
  const factors: string[] = [];
  if (paletteColorCount >= 10) {
    factors.push(`Много цветов: ${paletteColorCount}`);
  }
  if (totalRegions >= 25) {
    factors.push(`Много отдельных сегментов: ${totalRegions} шт`);
  }
  if (contourDensityM2 >= 40) {
    factors.push(`Плотность контуров: ${contourDensityM2.toFixed(1)} м/м²`);
  }
  if (smallIslandsCount > 0) {
    factors.push(`Много мелких деталей: ${smallIslandsCount} шт`);
  }
  if (thinAreaPercent >= 3) {
    factors.push(`Тонкие линии < ${gunWidthMm} мм: ${thinAreaPercent.toFixed(1)}%`);
  }
  if (factors.length === 0) {
    factors.push('Простой эскиз: широкие зоны и ровные границы');
  }

  /* --- Советы мастеру --- */
  const tips: string[] = [];
  if (thinAreaPercent >= 3 && thinZones > 0) {
    tips.push(
      `Тонкие участки (< ${gunWidthMm} мм): ${thinZones} зон — проверьте, влезет ли строчка пистолета, или объедините зоны`,
    );
  }
  if (smallIslandsCount > 0) {
    tips.push(
      `Мелкие детали (< ${Math.round(minIslandAreaMm2)} мм²): ${smallIslandsCount} шт — аккуратно ворочайте пистолет на поворотах`,
    );
  }
  if (totalRegions >= 25) {
    tips.push(`Отдельных зон: ${totalRegions} — пробивайте по секциям, не спешите на стыках цветов`);
  }
  if (contourDensityM2 >= 40) {
    tips.push('Много контуров — меняйте направление строчки на изгибах, следите за швом');
  }
  if (complexityIndex >= 6) {
    tips.push(`Высокая сложность — заложите запас времени ×${laborMultiplier.toFixed(2)}`);
  }
  if (tips.length === 0) {
    tips.push('Эскиз простой: пробивка пойдёт ровно, ошибок на стыках не ожидается');
  }

  return {
    complexityIndex,
    level,
    laborMultiplier,
    totalRegions,
    smallIslandsCount,
    smallIslandMask,
    thinAreaPercent: roundTo(thinAreaPercent, 2),
    thinZones,
    thinLineMask,
    totalContourMeters: roundTo(totalContourMeters, 3),
    contourDensityM2: roundTo(contourDensityM2, 2),
    gunWidthMm,
    minIslandAreaMm2,
    factors,
    tips,
  };
}
