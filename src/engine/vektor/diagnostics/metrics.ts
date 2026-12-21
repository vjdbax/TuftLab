/**
 * Чистые функции подсчёта диагностических метрик векторизации (TASK 008).
 *
 * Не меняют данные pipeline: только читают документы, палитру и colorMap.
 * Вызываются исключительно при включённой диагностике (`complete()`).
 */
import type {
  AnchorPoint,
  Point2D,
  VectorDocument,
  VectorPath,
  VectorSubpath,
} from '../types';
import { evaluateCubicBezier, pointInPolygon, polygonSignedArea } from '../geometry';
import type {
  BBox,
  ColorDroppedCluster,
  ColorMetrics,
  ConsistencyMetrics,
  DetailMetrics,
  DiagnosticsCounts,
  DiagnosticsFinalizeContext,
  DocumentMetrics,
  GeometryAnomalies,
  LayerTopologyMetrics,
  SizeStats,
  VectorizationReport,
} from './types';

/** Компонент размером меньше этого числа пикселей считается «маленьким островком». */
export const TINY_COMPONENT_MAX_PIXELS = 4;

/** Контур короче этого значения (px) считается «очень коротким». */
export const SHORT_CONTOUR_PX = 4;

/** Границы ведров гистограммы длин контуров (px). */
export const LENGTH_HISTOGRAM_EDGES = [4, 20, 80, 320, 1280] as const;

/** Число отсчётов на один сегмент Безье при дискретизации длины. */
const LENGTH_SAMPLES_PER_SEGMENT = 12;

/* ------------------------------------------------------------------ */
/*  Общие утилиты                                                      */
/* ------------------------------------------------------------------ */

export function computeSizeStats(values: readonly number[]): SizeStats {
  if (values.length === 0) {
    return { min: 0, p50: 0, p95: 0, max: 0, avg: 0 };
  }
  const sorted = [...values].sort((a, b) => a - b);
  const at = (q: number): number =>
    sorted[Math.min(sorted.length - 1, Math.floor(q * (sorted.length - 1)))];
  let sum = 0;
  for (const v of sorted) sum += v;
  return {
    min: sorted[0],
    p50: at(0.5),
    p95: at(0.95),
    max: sorted[sorted.length - 1],
    avg: sum / sorted.length,
  };
}

export function buildLengthHistogram(lengths: readonly number[]): number[] {
  const buckets = new Array<number>(LENGTH_HISTOGRAM_EDGES.length + 1).fill(0);
  for (const len of lengths) {
    let idx: number = LENGTH_HISTOGRAM_EDGES.length;
    for (let e = 0; e < LENGTH_HISTOGRAM_EDGES.length; e++) {
      if (len <= LENGTH_HISTOGRAM_EDGES[e]) {
        idx = e;
        break;
      }
    }
    buckets[idx]++;
  }
  return buckets;
}

/* ------------------------------------------------------------------ */
/*  Связные компоненты                                                 */
/* ------------------------------------------------------------------ */

/**
 * Считает связные компоненты (4-связность) для каждого ярлыка ≥ 0.
 * Возвращает суммарное число компонент; размеры — по компонентам.
 */
export function labelColorComponents(
  colorMap: Int32Array | Int16Array,
  width: number,
  height: number,
  paletteSize: number,
  withIds = false
): { total: number; perColor: number[]; sizes: number[]; ids: Int32Array | null } {
  const perColor = new Array<number>(Math.max(0, paletteSize)).fill(0);
  const sizes: number[] = [];
  const ids = withIds ? new Int32Array(width * height).fill(-1) : null;
  if (width <= 0 || height <= 0 || colorMap.length < width * height) {
    return { total: 0, perColor, sizes, ids };
  }

  const total = width * height;
  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);
  let componentId = 0;

  for (let start = 0; start < total; start++) {
    const label = colorMap[start];
    if (label < 0 || visited[start]) continue;

    let head = 0;
    let tail = 0;
    queue[tail++] = start;
    visited[start] = 1;
    let size = 0;

    while (head < tail) {
      const idx = queue[head++];
      size++;
      if (ids) ids[idx] = componentId;
      const x = idx % width;
      const y = (idx - x) / width;
      if (x > 0) {
        const nb = idx - 1;
        if (!visited[nb] && colorMap[nb] === label) {
          visited[nb] = 1;
          queue[tail++] = nb;
        }
      }
      if (x + 1 < width) {
        const nb = idx + 1;
        if (!visited[nb] && colorMap[nb] === label) {
          visited[nb] = 1;
          queue[tail++] = nb;
        }
      }
      if (y > 0) {
        const nb = idx - width;
        if (!visited[nb] && colorMap[nb] === label) {
          visited[nb] = 1;
          queue[tail++] = nb;
        }
      }
      if (y + 1 < height) {
        const nb = idx + width;
        if (!visited[nb] && colorMap[nb] === label) {
          visited[nb] = 1;
          queue[tail++] = nb;
        }
      }
    }

    sizes.push(size);
    if (label < perColor.length) perColor[label]++;
    componentId++;
  }

  return { total: componentId, perColor, sizes, ids };
}

/**
 * Число связных компонент среди ярлыков ≥ 0 (для метрик «до/после»
 * обработки тонких деталей). Ярлык −1 (фон) не учитывается.
 */
export function countLabelComponents(
  labels: Int16Array,
  width: number,
  height: number
): number {
  if (width <= 0 || height <= 0) return 0;
  const total = Math.min(width * height, labels.length);
  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);
  let count = 0;

  for (let start = 0; start < total; start++) {
    const label = labels[start];
    if (label < 0 || visited[start]) continue;
    let head = 0;
    let tail = 0;
    queue[tail++] = start;
    visited[start] = 1;
    while (head < tail) {
      const idx = queue[head++];
      const x = idx % width;
      const y = (idx - x) / width;
      if (x > 0) {
        const nb = idx - 1;
        if (!visited[nb] && labels[nb] === label) {
          visited[nb] = 1;
          queue[tail++] = nb;
        }
      }
      if (x + 1 < width) {
        const nb = idx + 1;
        if (!visited[nb] && labels[nb] === label) {
          visited[nb] = 1;
          queue[tail++] = nb;
        }
      }
      if (y > 0) {
        const nb = idx - width;
        if (!visited[nb] && labels[nb] === label) {
          visited[nb] = 1;
          queue[tail++] = nb;
        }
      }
      if (y + 1 < height) {
        const nb = idx + width;
        if (!visited[nb] && labels[nb] === label) {
          visited[nb] = 1;
          queue[tail++] = nb;
        }
      }
    }
    count++;
  }
  return count;
}

/* ------------------------------------------------------------------ */
/*  Метрики документа (контуры, узлы, Безье, аномалии)                 */
/* ------------------------------------------------------------------ */

/** Дискретизирует subpath в полилинию (12 отсчётов на сегмент Безье). */
export function discretizeSubpath(subpath: VectorSubpath): { x: number; y: number }[] {
  const pts = subpath.points;
  if (pts.length === 0) return [];
  const out: { x: number; y: number }[] = [];
  const n = subpath.closed ? pts.length : pts.length - 1;
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const isLine =
      Math.abs(a.handleOut.x - a.x) < 0.01 &&
      Math.abs(a.handleOut.y - a.y) < 0.01 &&
      Math.abs(b.handleIn.x - b.x) < 0.01 &&
      Math.abs(b.handleIn.y - b.y) < 0.01;
    if (isLine) {
      out.push({ x: a.x, y: a.y });
      if (i === n - 1) out.push({ x: b.x, y: b.y });
    } else {
      for (let s = 0; s < LENGTH_SAMPLES_PER_SEGMENT; s++) {
        const t = s / LENGTH_SAMPLES_PER_SEGMENT;
        out.push(evaluateCubicBezier(a, a.handleOut, b.handleIn, b, t));
      }
      if (i === n - 1) out.push({ x: b.x, y: b.y });
    }
  }
  if (subpath.closed && out.length > 0) out.push({ ...out[0] });
  return out;
}

export function polylineLength(points: readonly { x: number; y: number }[]): number {
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    const dx = points[i].x - points[i - 1].x;
    const dy = points[i].y - points[i - 1].y;
    total += Math.sqrt(dx * dx + dy * dy);
  }
  return total;
}

function isFinitePoint(p: AnchorPoint): boolean {
  return (
    Number.isFinite(p.x) &&
    Number.isFinite(p.y) &&
    Number.isFinite(p.handleIn.x) &&
    Number.isFinite(p.handleIn.y) &&
    Number.isFinite(p.handleOut.x) &&
    Number.isFinite(p.handleOut.y)
  );
}

/* ------------------------------------------------------------------ */
/*  Дубликаты subpath'ов (TASK 008.1)                                  */
/* ------------------------------------------------------------------ */

/** Допуск точного сравнения геометрии (anchors + handles), px. */
export const EXACT_DUPLICATE_EPSILON_PX = 1e-6;
/** Допуск приблизительного совпадения anchors, px (handles не учитываются). */
export const APPROX_DUPLICATE_TOLERANCE_PX = 1;

/** Предварительные (инвариантные к сдвигу/направлению) данные subpath'а. */
interface SubpathGeometry {
  closed: boolean;
  count: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/**
 * Собирает геометрию для кандидата в дубликаты.
 * null — если слишком мало точек или есть не-числовые координаты
 * (такие subpath'ы исключаются из сравнения).
 */
function measureSubpathGeometry(subpath: VectorSubpath): SubpathGeometry | null {
  const pts = subpath.points;
  if (pts.length < 2) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of pts) {
    if (!isFinitePoint(p)) return null;
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { closed: subpath.closed, count: pts.length, minX, minY, maxX, maxY };
}

/** Один проход выравнивания: a[i] ↔ b[(i+rotation) mod n], reversed — обратный обход. */
function alignmentMatches(
  a: readonly AnchorPoint[],
  b: readonly AnchorPoint[],
  rotation: number,
  reversed: boolean,
  compare: (pa: AnchorPoint, pb: AnchorPoint, swapped: boolean) => boolean
): boolean {
  const n = a.length;
  for (let i = 0; i < n; i++) {
    const idx = (i + rotation) % n;
    const j = reversed ? n - 1 - idx : idx;
    if (!compare(a[i], b[j], reversed)) return false;
  }
  return true;
}

/**
 * Перебирает все допустимые выравнивания двух контуров одинаковой длины:
 * циклический сдвиг (только замкнутые) × два направления обхода.
 * При обратном направлении handles инвертируются (handleIn ↔ handleOut).
 */
function anyAlignmentMatches(
  a: readonly AnchorPoint[],
  b: readonly AnchorPoint[],
  closed: boolean,
  compare: (pa: AnchorPoint, pb: AnchorPoint, swapped: boolean) => boolean
): boolean {
  const n = a.length;
  if (closed) {
    for (let k = 0; k < n; k++) {
      if (alignmentMatches(a, b, k, false, compare)) return true;
    }
    for (let k = 0; k < n; k++) {
      if (alignmentMatches(a, b, k, true, compare)) return true;
    }
  } else {
    if (alignmentMatches(a, b, 0, false, compare)) return true;
    if (alignmentMatches(a, b, 0, true, compare)) return true;
  }
  return false;
}

/** Сравнение полной геометрии: anchor + handleIn + handleOut (с инверсией при reversed). */
function exactAnchorCompare(
  pa: AnchorPoint,
  pb: AnchorPoint,
  swapped: boolean
): boolean {
  const eps = EXACT_DUPLICATE_EPSILON_PX;
  if (Math.abs(pa.x - pb.x) > eps || Math.abs(pa.y - pb.y) > eps) return false;
  const bIn = swapped ? pb.handleOut : pb.handleIn;
  const bOut = swapped ? pb.handleIn : pb.handleOut;
  return (
    Math.abs(pa.handleIn.x - bIn.x) <= eps &&
    Math.abs(pa.handleIn.y - bIn.y) <= eps &&
    Math.abs(pa.handleOut.x - bOut.x) <= eps &&
    Math.abs(pa.handleOut.y - bOut.y) <= eps
  );
}

/** Сравнение только координат anchors (handles игнорируются). */
function approxAnchorCompare(
  pa: AnchorPoint,
  pb: AnchorPoint,
  _swapped: boolean
): boolean {
  const eps = APPROX_DUPLICATE_TOLERANCE_PX;
  return Math.abs(pa.x - pb.x) <= eps && Math.abs(pa.y - pb.y) <= eps;
}

/**
 * Необходимое условие совпадения в пределах eps: bbox одного контура
 * лежит в пределах eps от bbox другого (инвариантно к сдвигу и направлению).
 */
function bboxWithin(a: SubpathGeometry, b: SubpathGeometry, eps: number): boolean {
  return (
    a.minX >= b.minX - eps &&
    a.maxX <= b.maxX + eps &&
    a.minY >= b.minY - eps &&
    a.maxY <= b.maxY + eps
  );
}

/** Точное геометрическое совпадение (все выравнивания, handles учитываются). */
function subpathsExactlyEqual(
  a: VectorSubpath,
  b: VectorSubpath,
  ga: SubpathGeometry,
  gb: SubpathGeometry
): boolean {
  if (ga.closed !== gb.closed || ga.count !== gb.count) return false;
  if (!bboxWithin(ga, gb, EXACT_DUPLICATE_EPSILON_PX)) return false;
  return anyAlignmentMatches(a.points, b.points, ga.closed, exactAnchorCompare);
}

/** Приблизительное совпадение: anchors в пределах 1 px, handles не учитываются. */
function subpathsApproximatelyEqual(
  a: VectorSubpath,
  b: VectorSubpath,
  ga: SubpathGeometry,
  gb: SubpathGeometry
): boolean {
  if (ga.closed !== gb.closed || ga.count !== gb.count) return false;
  if (!bboxWithin(ga, gb, APPROX_DUPLICATE_TOLERANCE_PX)) return false;
  return anyAlignmentMatches(a.points, b.points, ga.closed, approxAnchorCompare);
}

interface DuplicateGroups {
  /** Ключ: замкнутость + число точек → все встреченные кандидаты (в порядке документа). */
  groups: Map<string, { subpath: VectorSubpath; geom: SubpathGeometry }[]>;
  exact: number;
  approximate: number;
}

function createDuplicateGroups(): DuplicateGroups {
  return { groups: new Map(), exact: 0, approximate: 0 };
}

/**
 * Классифицирует subpath относительно всех ранее встреченных кандидатов
 * той же группы: точный дубликат → exact, иначе совпадение anchors в 1 px
 * → approximate, иначе — новый кандидат. Возвращает 'exact' | 'approx' | null.
 */
function classifyDuplicate(
  groups: DuplicateGroups,
  subpath: VectorSubpath,
  geom: SubpathGeometry
): 'exact' | 'approx' | null {
  const key = `${geom.closed ? 'c' : 'o'}:${geom.count}`;
  const seen = groups.groups.get(key);
  if (!seen) {
    groups.groups.set(key, [{ subpath, geom }]);
    return null;
  }
  for (const prev of seen) {
    if (subpathsExactlyEqual(subpath, prev.subpath, geom, prev.geom)) {
      groups.exact++;
      seen.push({ subpath, geom });
      return 'exact';
    }
  }
  for (const prev of seen) {
    if (subpathsApproximatelyEqual(subpath, prev.subpath, geom, prev.geom)) {
      groups.approximate++;
      seen.push({ subpath, geom });
      return 'approx';
    }
  }
  seen.push({ subpath, geom });
  return null;
}

function measureSubpathAnomalies(
  subpath: VectorSubpath,
  anomalies: GeometryAnomalies
): void {
  const pts = subpath.points;
  if (pts.length === 0) {
    anomalies.emptySubpaths++;
    return;
  }
  const minNeeded = subpath.closed ? 3 : 2;
  if (pts.length < minNeeded) anomalies.degenerateSubpaths++;

  for (const p of pts) {
    if (!isFinitePoint(p)) anomalies.nonFiniteCoordinates++;
  }

  const pairs = subpath.closed ? pts.length : pts.length - 1;
  for (let i = 0; i < pairs; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    if (Number.isFinite(a.x) && Number.isFinite(a.y) && a.x === b.x && a.y === b.y) {
      anomalies.zeroLengthSegments++;
    }
    if (i + 1 < pts.length) {
      const next = pts[i + 1];
      if (a.x === next.x && a.y === next.y) anomalies.duplicateConsecutivePoints++;
    }
  }
}

function collectPaths(doc: VectorDocument): VectorPath[] {
  const paths: VectorPath[] = [];
  for (const layer of doc.layers) {
    for (const path of layer.paths) paths.push(path);
  }
  return paths;
}

/** Метрики контуров/узлов/Безье/аномалий одного VectorDocument. */
export function computeDocumentMetrics(doc: VectorDocument): DocumentMetrics {
  const paths = collectPaths(doc);
  const anomalies: GeometryAnomalies = {
    zeroLengthSegments: 0,
    duplicateConsecutivePoints: 0,
    nonFiniteCoordinates: 0,
    emptySubpaths: 0,
    degenerateSubpaths: 0,
  };

  let subpathCount = 0;
  let closedCount = 0;
  let openCount = 0;
  let anchorTotal = 0;
  let bezierSegmentTotal = 0;
  let shortContourCount = 0;
  const nodesPerSubpath: number[] = [];
  const lengths: number[] = [];
  const duplicateGroups = createDuplicateGroups();
  let bbox: BBox | null = null;

  for (const path of paths) {
    for (const subpath of path.subpaths) {
      subpathCount++;
      if (subpath.closed) closedCount++;
      else openCount++;

      const pts = subpath.points;
      anchorTotal += pts.length;
      nodesPerSubpath.push(pts.length);
      bezierSegmentTotal += subpath.closed
        ? pts.length
        : Math.max(0, pts.length - 1);

      measureSubpathAnomalies(subpath, anomalies);

      const geom = measureSubpathGeometry(subpath);
      if (geom) classifyDuplicate(duplicateGroups, subpath, geom);

      if (pts.length >= 2) {
        const poly = discretizeSubpath(subpath);
        const len = polylineLength(poly);
        lengths.push(len);
        if (len < SHORT_CONTOUR_PX) shortContourCount++;
        for (const p of poly) {
          if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
          if (!bbox) {
            bbox = { minX: p.x, minY: p.y, maxX: p.x, maxY: p.y };
          } else {
            if (p.x < bbox.minX) bbox.minX = p.x;
            if (p.y < bbox.minY) bbox.minY = p.y;
            if (p.x > bbox.maxX) bbox.maxX = p.x;
            if (p.y > bbox.maxY) bbox.maxY = p.y;
          }
        }
      }
    }
  }

  return {
    layerCount: doc.layers.length,
    pathCount: paths.length,
    subpathCount,
    closedSubpathCount: closedCount,
    openSubpathCount: openCount,
    anchorTotal,
    bezierSegmentTotal,
    nodesPerSubpath: computeSizeStats(nodesPerSubpath),
    shortContourCount,
    contourLengthPx: computeSizeStats(lengths),
    lengthHistogram: buildLengthHistogram(lengths),
    bbox,
    anomalies,
    exactDuplicateSubpaths: duplicateGroups.exact,
    approximateDuplicateSubpaths: duplicateGroups.approximate,
  };
}

/* ------------------------------------------------------------------ */
/*  Метрики цветов                                                     */
/* ------------------------------------------------------------------ */

function countUniqueInputColors(
  data: Uint8ClampedArray,
  pixelCount: number
): number {
  const seen = new Set<number>();
  const n = Math.min(pixelCount, Math.floor(data.length / 4));
  for (let i = 0; i < n; i++) {
    const off = i * 4;
    if (data[off + 3] < 128) continue;
    seen.add((data[off] << 16) | (data[off + 1] << 8) | data[off + 2]);
  }
  return seen.size;
}

export function computeColorMetrics(
  context: DiagnosticsFinalizeContext,
  components: { total: number; perColor: number[]; sizes: number[]; ids: Int32Array | null }
): ColorMetrics {
  const { quantized, palette, colorMap, input, vectorDoc, clusterToPalette } =
    context;
  const pixelCount = input.width * input.height;

  const layerColors = new Set<string>();
  for (const layer of vectorDoc.layers) layerColors.add(layer.color.toUpperCase());

  const workingCounts = new Int32Array(Math.max(1, palette.length));
  for (let i = 0; i < colorMap.length; i++) {
    const label = colorMap[i];
    if (label >= 0 && label < workingCounts.length) workingCounts[label]++;
  }

  const totalRug = workingCounts.reduce((a, b) => a + b, 0);
  const quantTotal = quantized.pixelCounts.reduce((a, b) => a + b, 0);

  const clusters: ColorMetrics['clusters'] = [];
  const droppedClusters: ColorDroppedCluster[] = [];
  const paletteColorsWithoutLayers: { index: number; hex: string }[] = [];

  for (let idx = 0; idx < quantized.palette.length; idx++) {
    const hex = quantized.palette[idx];
    const prepPixels = quantized.pixelCounts[idx] ?? 0;
    const paletteIdx = clusterToPalette[idx];
    if (paletteIdx < 0) {
      const reason =
        quantized.backgroundClusterIndex === idx &&
        quantized.outerBackgroundMask === null
          ? 'background'
          : 'zeroMaskPixels';
      droppedClusters.push({ index: idx, hex, reason });
      continue;
    }
    const workingPixels = workingCounts[paletteIdx] ?? 0;
    const componentCount = components.perColor[paletteIdx] ?? 0;
    clusters.push({
      index: idx,
      hex,
      prepPixels,
      prepShare: quantTotal > 0 ? prepPixels / quantTotal : 0,
      workingPixels,
      workingShare: totalRug > 0 ? workingPixels / totalRug : 0,
      componentCount,
      tinyComponentCount: 0,
    });
    if (!layerColors.has(hex.toUpperCase())) {
      paletteColorsWithoutLayers.push({ index: paletteIdx, hex });
    }
  }

  /* Маленькие островки: компоненты размером < TINY_COMPONENT_MAX_PIXELS,
     распределённые по цветам через id-метки единого прохода
     labelColorComponents (компонент одноцветный — цвет берём у первого пикселя). */
  const perColorTiny = new Array<number>(Math.max(1, palette.length)).fill(0);
  if (components.ids) {
    const seenTiny = new Set<number>();
    for (let i = 0; i < components.ids.length; i++) {
      const cid = components.ids[i];
      if (cid < 0 || seenTiny.has(cid)) continue;
      if (components.sizes[cid] >= TINY_COMPONENT_MAX_PIXELS) continue;
      seenTiny.add(cid);
      const color = colorMap[i];
      if (color >= 0 && color < perColorTiny.length) {
        perColorTiny[color]++;
      }
    }
  }
  for (const cluster of clusters) {
    const paletteIdx = clusterToPalette[cluster.index];
    cluster.tinyComponentCount = paletteIdx >= 0 ? perColorTiny[paletteIdx] : 0;
  }

  const tinyTotal = perColorTiny.reduce((a, b) => a + b, 0);

  return {
    inputUniqueColors: countUniqueInputColors(input.data, pixelCount),
    quantizedPaletteSize: quantized.palette.length,
    usedClusterCount: quantized.pixelCounts.filter((c) => c > 0).length,
    paletteSize: palette.length,
    clusters,
    droppedClusters,
    paletteColorsWithoutLayers,
    componentSizeStats: computeSizeStats(components.sizes),
    componentTotal: components.total,
    tinyComponentTotal: tinyTotal,
  };
}

/* ------------------------------------------------------------------ */
/*  Топология слоёв                                                    */
/* ------------------------------------------------------------------ */

const HEX_COLOR_RE = /^#[0-9A-Fa-f]{6}$/;

function pathHasValidGeometry(path: VectorPath): boolean {
  for (const subpath of path.subpaths) {
    let finite = 0;
    for (const p of subpath.points) {
      if (Number.isFinite(p.x) && Number.isFinite(p.y)) finite++;
    }
    if (finite >= 2) return true;
  }
  return false;
}

/**
 * Допуск строгого containment, px (погрешность арифметики с плавающей
 * точкой для координат в пикселях). Точки/рёбра, находящиеся от границы
 * родителя на расстоянии ≤ допуска, считаются касанием и строгим
 * вложением не являются.
 */
const CONTAINMENT_EPSILON_PX = 1e-9;

/** Расстояние знака точки p до прямой ab (в px); для вырожденного ab — расстояние до точки. */
function lineSide(a: Point2D, b: Point2D, p: Point2D): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (len === 0) return Math.hypot(p.x - a.x, p.y - a.y);
  return (dx * (p.y - a.y) - dy * (p.x - a.x)) / len;
}

/** Точка p лежит на отрезке ab (с допуском CONTAINMENT_EPSILON_PX). */
function pointOnSegment(p: Point2D, a: Point2D, b: Point2D): boolean {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (len === 0) {
    return Math.hypot(p.x - a.x, p.y - a.y) <= CONTAINMENT_EPSILON_PX;
  }
  const cross = dx * (p.y - a.y) - dy * (p.x - a.x);
  if (Math.abs(cross) / len > CONTAINMENT_EPSILON_PX) return false;
  const dot = (p.x - a.x) * dx + (p.y - a.y) * dy;
  return dot >= -CONTAINMENT_EPSILON_PX && dot <= len * len + CONTAINMENT_EPSILON_PX;
}

/** Точка лежит на границе кольца (на любом из его рёбер). */
function pointOnRingBoundary(p: Point2D, ring: Point2D[]): boolean {
  for (let i = 0; i < ring.length; i++) {
    if (pointOnSegment(p, ring[i], ring[(i + 1) % ring.length])) return true;
  }
  return false;
}

/** Отрезки ab и cd пересекаются (пересечение, касание или коллинеарное перекрытие). */
function segmentsIntersect(
  a: Point2D,
  b: Point2D,
  c: Point2D,
  d: Point2D
): boolean {
  const e = CONTAINMENT_EPSILON_PX;
  const s1 = lineSide(a, b, c);
  const s2 = lineSide(a, b, d);
  const s3 = lineSide(c, d, a);
  const s4 = lineSide(c, d, b);
  const proper =
    ((s1 > e && s2 < -e) || (s1 < -e && s2 > e)) &&
    ((s3 > e && s4 < -e) || (s3 < -e && s4 > e));
  if (proper) return true;
  if (Math.abs(s1) <= e && pointOnSegment(c, a, b)) return true;
  if (Math.abs(s2) <= e && pointOnSegment(d, a, b)) return true;
  if (Math.abs(s3) <= e && pointOnSegment(a, c, d)) return true;
  if (Math.abs(s4) <= e && pointOnSegment(b, c, d)) return true;
  return false;
}

/**
 * Строгое геометрическое вложение child в parent по anchor-полигонам:
 *
 * 1. каждая вершина child строго внутри parent (не на границе);
 * 2. ни одна пара рёбер child × parent не пересекается — пересечение,
 *    касание и коллинеарное перекрытие отклоняют вложение;
 * 3. если child содержит parent (или совпадает с ним), вершины child
 *    вне parent — проверка отклоняет.
 *
 * Ограничение: контуры аппроксимируются полилиниями по координатам
 * anchors — Bezier handles не учитываются (см. docs).
 */
function ringsStrictlyNested(
  child: Point2D[],
  parent: Point2D[]
): boolean {
  for (const v of child) {
    if (pointOnRingBoundary(v, parent)) return false;
    if (!pointInPolygon(v, parent)) return false;
  }
  for (let i = 0; i < child.length; i++) {
    const a1 = child[i];
    const a2 = child[(i + 1) % child.length];
    for (let j = 0; j < parent.length; j++) {
      const b1 = parent[j];
      const b2 = parent[(j + 1) % parent.length];
      if (segmentsIntersect(a1, a2, b1, b2)) return false;
    }
  }
  return true;
}

/**
 * Иерархия вложенности замкнутых колец одного VectorPath (even-odd).
 *
 * Валидность: ≥3 точек, все координаты конечны, площадь контура ≠ 0.
 * Родитель — непосредственно содержащее кольцо с минимальной площадью
 * среди действительно содержащих (строгий containment, ringsStrictlyNested:
 * все вершины ребёнка строго внутри + отсутствие пересечений/касаний
 * рёбер). Глубина = глубина родителя + 1. Классификация: глубина 0 —
 * внешний контур, нечётная глубина — отверстие, чётная ≥ 2 — внутренний
 * остров. Частично пересекающиеся и касающиеся кольца не вкладываются
 * друг в друга и классифицируются независимо. Открытые и вырожденные
 * кольца исключены.
 */
function classifyPathNesting(path: VectorPath): {
  holes: number;
  externals: number;
  islands: number;
  maxDepth: number;
} {
  interface Ring {
    points: Point2D[];
    area: number;
    depth: number;
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
  }
  const rings: Ring[] = [];
  for (const subpath of path.subpaths) {
    if (!subpath.closed || subpath.points.length < 3) continue;
    let finite = true;
    for (const p of subpath.points) {
      if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) {
        finite = false;
        break;
      }
    }
    if (!finite) continue;
    const points = subpath.points.map((p) => ({ x: p.x, y: p.y }));
    const area = polygonSignedArea(points);
    if (area === 0) continue;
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
    rings.push({ points, area: Math.abs(area), depth: 0, minX, minY, maxX, maxY });
  }

  let holes = 0;
  let externals = 0;
  let islands = 0;
  let maxDepth = 0;

  // Глубина вычисляется в порядке убывания площади, чтобы родитель
  // (кольцо бо́льшей площади) уже имел свою глубину: строгое вложение
  // гарантирует строго бо́льшую площадь родителя.
  const byArea = [...rings].sort((a, b) => b.area - a.area);
  for (let i = 0; i < byArea.length; i++) {
    const child = byArea[i];
    let parentArea = Infinity;
    let parentDepth = -1;
    for (let j = 0; j < byArea.length; j++) {
      if (i === j) continue;
      const other = byArea[j];
      if (other.area <= child.area) continue;
      // bbox-предфильтр: вложение подразумевает вложение bbox.
      if (
        child.minX < other.minX - CONTAINMENT_EPSILON_PX ||
        child.maxX > other.maxX + CONTAINMENT_EPSILON_PX ||
        child.minY < other.minY - CONTAINMENT_EPSILON_PX ||
        child.maxY > other.maxY + CONTAINMENT_EPSILON_PX
      ) {
        continue;
      }
      if (!ringsStrictlyNested(child.points, other.points)) continue;
      if (other.area < parentArea) {
        parentArea = other.area;
        parentDepth = other.depth;
      }
    }
    child.depth = parentDepth + 1;
    if (child.depth > maxDepth) maxDepth = child.depth;
    if (child.depth === 0) externals++;
    else if (child.depth % 2 === 1) holes++;
    else islands++;
  }

  return { holes, externals, islands, maxDepth };
}

export function computeLayerTopologyMetrics(
  doc: VectorDocument,
  disconnectedComponentCount: number
): LayerTopologyMetrics {
  let emptyLayerCount = 0;
  let invalidGeometryLayerCount = 0;
  let invalidColorLayerCount = 0;
  let pathCount = 0;
  let subpathCount = 0;
  let holeSubpathCount = 0;
  let externalContourCount = 0;
  let internalIslandCount = 0;
  let nestedSubpathCount = 0;
  let maxNestingDepth = 0;

  for (const layer of doc.layers) {
    if (!HEX_COLOR_RE.test(layer.color)) invalidColorLayerCount++;
    if (layer.paths.length === 0) {
      emptyLayerCount++;
      continue;
    }
    let anyValid = false;
    for (const path of layer.paths) {
      pathCount++;
      subpathCount += path.subpaths.length;
      const nesting = classifyPathNesting(path);
      holeSubpathCount += nesting.holes;
      externalContourCount += nesting.externals;
      internalIslandCount += nesting.islands;
      nestedSubpathCount += nesting.holes + nesting.islands;
      if (nesting.maxDepth > maxNestingDepth) maxNestingDepth = nesting.maxDepth;
      if (pathHasValidGeometry(path)) anyValid = true;
    }
    if (!anyValid) invalidGeometryLayerCount++;
  }

  return {
    layerCount: doc.layers.length,
    emptyLayerCount,
    invalidGeometryLayerCount,
    pathCount,
    subpathCount,
    holeSubpathCount,
    externalContourCount,
    internalIslandCount,
    nestedSubpathCount,
    maxNestingDepth,
    disconnectedComponentCount,
    invalidColorLayerCount,
  };
}

/* ------------------------------------------------------------------ */
/*  Согласованность представлений                                      */
/* ------------------------------------------------------------------ */

export function computeConsistencyMetrics(
  context: DiagnosticsFinalizeContext
): ConsistencyMetrics {
  const { palette, colorMap, vectorDoc, contourVectorDoc, quantized, contours, clusterToPalette } =
    context;

  let colorMapIndicesValid = true;
  const usedPalette = new Set<number>();
  for (let i = 0; i < colorMap.length; i++) {
    const v = colorMap[i];
    if (v < -1 || v >= palette.length) {
      colorMapIndicesValid = false;
      break;
    }
    if (v >= 0) usedPalette.add(v);
  }
  const paletteFullyUsed =
    palette.length > 0 && usedPalette.size === palette.length;

  const paletteHexes = new Set(palette.map((c) => c.hex.toUpperCase()));
  let vectorDocLayerColorsInPalette = true;
  for (const layer of vectorDoc.layers) {
    if (!paletteHexes.has(layer.color.toUpperCase())) {
      vectorDocLayerColorsInPalette = false;
      break;
    }
  }

  let vectorDocLayerOrderMatchesPalette =
    vectorDoc.layers.length === palette.length;
  if (vectorDocLayerOrderMatchesPalette) {
    for (let i = 0; i < palette.length; i++) {
      if (vectorDoc.layers[i].color.toUpperCase() !== palette[i].hex.toUpperCase()) {
        vectorDocLayerOrderMatchesPalette = false;
        break;
      }
    }
  }

  let contourDocColorsInPalette = true;
  for (const layer of contourVectorDoc.layers) {
    if (!paletteHexes.has(layer.color.toUpperCase())) {
      contourDocColorsInPalette = false;
      break;
    }
  }

  const backgroundClusterIndex =
    quantized.outerBackgroundMask === null
      ? quantized.backgroundClusterIndex
      : null;

  return {
    colorMapIndicesValid,
    paletteFullyUsedInColorMap: paletteFullyUsed,
    vectorDocLayerColorsInPalette,
    vectorDocLayerOrderMatchesPalette,
    contourDocColorsInPalette,
    vectorDocLayerCount: vectorDoc.layers.length,
    paletteSize: palette.length,
    quantizedPaletteSize: quantized.palette.length,
    backgroundClusterIndex,
    contourPolylineCount: contours.length,
    /* сколько кластеров квантования реально перешли в палитру */
    mappedClusterCount: clusterToPalette.filter((v) => v >= 0).length,
  };
}

/* ------------------------------------------------------------------ */
/*  Итоговая сборка                                                    */
/* ------------------------------------------------------------------ */

export function buildDetailMetrics(
  counts: DiagnosticsCounts,
  rawChainCount: number,
  rawChainPoints: number
): DetailMetrics {
  return {
    highDetailCellsInput: counts.highDetailCellsInput ?? 0,
    highDetailCellsPrep: counts.highDetailCellsPrep ?? 0,
    thinStrokes: counts.thinStrokes ?? 0,
    thinStrokePoints: counts.thinStrokePoints ?? 0,
    thinStrokeSegments: counts.thinStrokeSegments ?? 0,
    componentsBeforeThin: counts.componentsBeforeThin ?? 0,
    componentsAfterThin: counts.componentsAfterThin ?? 0,
    pixelsChangedByThinPass: counts.pixelsChangedByThinPass ?? 0,
    pixelsChangedByDissolve: counts.pixelsChangedByDissolve ?? 0,
    rawBoundaryChains: rawChainCount,
    rawBoundaryChainPoints: rawChainPoints,
  };
}

/** Проверяет корректность входных данных финализации (защита от падений). */
export function validateFinalizeContext(context: DiagnosticsFinalizeContext): string | null {
  if (!context.input || !context.quantized || !context.palette || !context.colorMap) {
    return 'missing finalize inputs';
  }
  if (!context.vectorDoc || !context.contourVectorDoc || !Array.isArray(context.contours)) {
    return 'missing finalize outputs';
  }
  if (!Array.isArray(context.quantized.palette) || !Array.isArray(context.quantized.pixelCounts)) {
    return 'invalid quantized result';
  }
  return null;
}
