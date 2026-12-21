/**
 * Чистые функции подсчёта диагностических метрик векторизации (TASK 008).
 *
 * Не меняют данные pipeline: только читают документы, палитру и colorMap.
 * Вызываются исключительно при включённой диагностике (`complete()`).
 */
import type {
  AnchorPoint,
  VectorDocument,
  VectorPath,
  VectorSubpath,
} from '../types';
import { evaluateCubicBezier, pointInPolygon } from '../geometry';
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

/** Канонический ключ subpath для поиска полных дубликатов (округление 1 px). */
export function canonicalSubpathKey(subpath: VectorSubpath): string {
  const pts = subpath.points.map((p) => {
    const x = Math.round(p.x);
    const y = Math.round(p.y);
    return `${Number.isFinite(x) ? x : 'NaN'},${Number.isFinite(y) ? y : 'NaN'}`;
  });
  if (subpath.closed && pts.length > 1) {
    let minIdx = 0;
    for (let i = 1; i < pts.length; i++) {
      if (pts[i] < pts[minIdx]) minIdx = i;
    }
    const rotated = pts.slice(minIdx).concat(pts.slice(0, minIdx));
    return `c:${rotated.join(';')}`;
  }
  return `o:${pts.join(';')}`;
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
  const seenKeys = new Set<string>();
  let duplicateSubpaths = 0;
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

      if (pts.length > 0) {
        const key = canonicalSubpathKey(subpath);
        if (seenKeys.has(key)) duplicateSubpaths++;
        else seenKeys.add(key);
      }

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
    duplicateSubpaths,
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

function countHoleSubpaths(path: VectorPath): number {
  const closed = path.subpaths.filter((s) => s.closed && s.points.length >= 3);
  if (closed.length < 2) return 0;
  let holes = 0;
  for (let i = 0; i < closed.length; i++) {
    const inner = closed[i];
    if (!Number.isFinite(inner.points[0].x) || !Number.isFinite(inner.points[0].y)) {
      continue;
    }
    for (let j = 0; j < closed.length; j++) {
      if (i === j) continue;
      const outer = closed[j];
      if (pointInPolygon(inner.points[0], outer.points)) {
        holes++;
        break;
      }
    }
  }
  return holes;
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
      holeSubpathCount += countHoleSubpaths(path);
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
