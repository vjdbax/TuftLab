import type { PaletteColorEntry } from './types';

export interface RgbColor {
  r: number;
  g: number;
  b: number;
}

export interface QuantizedResult {
  width: number;
  height: number;
  palette: string[];
  labels: Int16Array;
  backgroundClusterIndex: number | null;
  outerBackgroundMask: Uint8Array | null;
  pixelCounts: number[];
}

export function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  return (
    '#' +
    [clamp(r), clamp(g), clamp(b)]
      .map((x) => x.toString(16).padStart(2, '0'))
      .join('')
      .toUpperCase()
  );
}

export function hexToRgb(hex: string): RgbColor {
  const clean = hex.replace('#', '');
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((c) => c + c)
          .join('')
      : clean;
  const num = parseInt(full, 16);
  return {
    r: (num >> 16) & 255,
    g: (num >> 8) & 255,
    b: num & 255,
  };
}

/**
 * Opponent-color perceptual distance combining luminance (L) and chromaticity (R-G, (R+G)/2-B).
 * Naturally separates chromatic pastels (turquoise, mint, sky, blush) from achromatic white/gray.
 */
export function perceptualColorDistSq(
  r1: number,
  g1: number,
  b1: number,
  r2: number,
  g2: number,
  b2: number,
  globalSensitivity = 55
): number {
  const l1 = 0.299 * r1 + 0.587 * g1 + 0.114 * b1;
  const l2 = 0.299 * r2 + 0.587 * g2 + 0.114 * b2;
  const dL = l1 - l2;

  const rg1 = r1 - g1;
  const rg2 = r2 - g2;
  const dRG = rg1 - rg2;

  const yb1 = 0.5 * (r1 + g1) - b1;
  const yb2 = 0.5 * (r2 + g2) - b2;
  const dYB = yb1 - yb2;

  const sens = Math.max(0, Math.min(100, globalSensitivity)) / 100;
  const chromaGain = 0.78 + sens * 0.68;
  return 0.55 * dL * dL + chromaGain * (1.05 * dRG * dRG + 0.85 * dYB * dYB);
}

function pointToRgbSegmentDistSq(
  pr: number,
  pg: number,
  pb: number,
  ar: number,
  ag: number,
  ab: number,
  br: number,
  bg: number,
  bb: number
): { distSq: number; t: number } {
  const vx = br - ar;
  const vy = bg - ag;
  const vz = bb - ab;
  const lenSq = vx * vx + vy * vy + vz * vz;
  if (lenSq < 1e-6) {
    const dx = pr - ar;
    const dy = pg - ag;
    const dz = pb - ab;
    return { distSq: dx * dx + dy * dy + dz * dz, t: 0 };
  }
  const t = Math.max(
    0,
    Math.min(1, ((pr - ar) * vx + (pg - ag) * vy + (pb - ab) * vz) / lenSq)
  );
  const dx = pr - (ar + t * vx);
  const dy = pg - (ag + t * vy);
  const dz = pb - (ab + t * vz);
  return { distSq: dx * dx + dy * dy + dz * dz, t };
}

interface ColorBin {
  r: number;
  g: number;
  b: number;
  count: number;
  weight: number;
  /** Пикселей бина в зоне мелкой детализации (highDetailMask === 1). */
  detailCount: number;
  /** Площадь крупнейшей 4-связной компоненты бина, пиксели (C-2). */
  maxCompArea: number;
  /** Fill-ratio bbox крупнейшей компоненты бина (C-2). */
  maxCompFill: number;
  /** max(w,h)/min(w,h) bbox крупнейшей компоненты бина (C-2). */
  maxCompAspect: number;
  /** Число компактных компонент бина (C-2, TASK 012.1). */
  compactCount: number;
  /** Суммарная площадь компактных компонент бина (C-2, TASK 012.1). */
  compactArea: number;
}

/** Минимум пикселей акцентного бина в зоне детализации (компактный островок). */
const ACCENT_MIN_DETAIL_PIXELS = 3;

/** Нижняя граница доли акцентного бина в score выбора центроидов. */
const ACCENT_FRACTION_FLOOR = 0.02;

/** Минимальная площадь компактной компоненты-акцента, пиксели (C-2, ориентир аудита ≥ 8). */
const ACCENT_MIN_AREA = 8;

/** Минимальный fill-ratio bbox компактной компоненты (C-2, ориентир аудита ≥ 0.25). */
const ACCENT_MIN_FILL = 0.25;

/** Максимальное вытягивание компактной компоненты: кайма вдоль границы отсекается (C-2). */
const ACCENT_MAX_ASPECT = 4;

/** Потолок числа бинов, получающих статус акцента (C-2, ориентир аудита ≈ 3–4). */
const ACCENT_BIN_CAP = 4;

/**
 * Потолок числа компактных компонент для многокомпонентного акцента (C-2,
 * TASK 012.1): надпись из нескольких раздельных штрихов/элементов (2..8)
 * сохраняется, а множество мелких шумовых точек (десятки компонент) — нет.
 */
const MULTI_COMPONENT_ACCENT_MAX = 8;

/**
 * Минимальная доля площади цвета, покрытая компактными компонентами, для
 * многокомпонентного акцента (C-2, TASK 012.1). Выше порога доминирования
 * (0.5): фрагменты антиалиасинга частично распадаются на тонкие куски
 * (покрытие 50–78 %), тогда как настоящие штрихи/элементы сплошные (≈100 %).
 */
const MULTI_COMPONENT_MIN_COVERAGE = 0.8;

/** Минимальная площадь крупнейшей компоненты, чтобы бин считался значимым, пиксели. */
const MIN_SIGNIFICANT_COMPONENT = 4;

/** Доля площади (от непрозрачных пикселей), ниже которой кластер — малоподдерживаемый (C-1). */
const TAIL_SUPPORT_FRAC = 0.01;

/** Превесство партнёров blend-теста относительно кандидата. */
const BLEND_PARTNER_RATIO = 4;

/**
 * Потолок числа партнёров blend-теста (самые весомые первыми): ограничивает
 * стоимость O(n³) → O(n·cap²) на больших растрах. На практике партнёрами
 * blend-смеси являются доминирующие цвета — они всегда в первых позициях.
 */
const BLEND_PARTNER_CAP = 48;

/* Параметры blend-теста (геометрия отрезка, в духе defringeAntiAliasedEdges). */
const BLEND_SEG_T_MIN = 0.05;
const BLEND_SEG_T_MAX = 0.95;
const BLEND_SEG_DIST_SQ = 26 * 26;
const BLEND_PAIR_DIST_SQ = 40 * 40;

/** Статистика компонент группы: крупнейшая + агрегат компактных. */
interface GroupComponentStat {
  /** Площадь крупнейшей компоненты (любой формы). */
  area: number;
  /** Fill-ratio bbox крупнейшей компоненты. */
  fill: number;
  /** max(w,h)/min(w,h) bbox крупнейшей компоненты. */
  aspect: number;
  /** Число компактных компонент (area ≥ 8, fill ≥ 0.25, aspect ≤ 4). */
  compactCount: number;
  /** Суммарная площадь компактных компонент. */
  compactArea: number;
}

/** Структура группы (бина/кластера) для единого критерия C-2. */
type AccentStructure = Pick<GroupComponentStat, 'area' | 'fill' | 'aspect' | 'compactCount' | 'compactArea'>;

/**
 * Статистика крупнейшей 4-связной компоненты каждой группы в `groupOf`
 * (группы < 0 пропускаются — прозрачность/-1). Детерминировано: обход
 * start-пикселей row-major, порядок соседей фиксирован; при равной площади
 * побеждает первая найденная компонента; от порядка обхода соседей результат
 * (агрегаты компонент) не зависит. Реализовано BFS в пределах выделенных
 * массивов (без Map — критично по памяти/времени на prep-растрах 1600²).
 */
function computeLargestComponentStats(
  groupOf: Int32Array | Int16Array,
  width: number,
  height: number,
  groupCount: number
): GroupComponentStat[] {
  const stats: GroupComponentStat[] = new Array<GroupComponentStat>(groupCount);
  for (let g = 0; g < groupCount; g++) {
    stats[g] = { area: 0, fill: 0, aspect: 0, compactCount: 0, compactArea: 0 };
  }
  const total = width * height;
  if (total <= 0 || width <= 0 || height <= 0) return stats;

  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);
  for (let start = 0; start < total; start++) {
    if (visited[start] !== 0 || groupOf[start] < 0) continue;
    const g = groupOf[start];
    let head = 0;
    let tail = 0;
    queue[tail++] = start;
    visited[start] = 1;
    let area = 0;
    let minX = width;
    let maxX = -1;
    let minY = height;
    let maxY = -1;
    while (head < tail) {
      const idx = queue[head++];
      area++;
      const x = idx % width;
      const y = (idx - x) / width;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (x + 1 < width && visited[idx + 1] === 0 && groupOf[idx + 1] === g) {
        visited[idx + 1] = 1;
        queue[tail++] = idx + 1;
      }
      if (x > 0 && visited[idx - 1] === 0 && groupOf[idx - 1] === g) {
        visited[idx - 1] = 1;
        queue[tail++] = idx - 1;
      }
      if (y + 1 < height && visited[idx + width] === 0 && groupOf[idx + width] === g) {
        visited[idx + width] = 1;
        queue[tail++] = idx + width;
      }
      if (y > 0 && visited[idx - width] === 0 && groupOf[idx - width] === g) {
        visited[idx - width] = 1;
        queue[tail++] = idx - width;
      }
    }
    const bw = maxX - minX + 1;
    const bh = maxY - minY + 1;
    const fill = area / (bw * bh);
    const aspect = Math.max(bw, bh) / Math.max(1, Math.min(bw, bh));
    const cur = stats[g];
    if (area > cur.area) {
      cur.area = area;
      cur.fill = fill;
      cur.aspect = aspect;
    }
    if (area >= ACCENT_MIN_AREA && fill >= ACCENT_MIN_FILL && aspect <= ACCENT_MAX_ASPECT) {
      cur.compactCount++;
      cur.compactArea += area;
    }
  }
  return stats;
}

/**
 * Единый консервативный критерий осмысленной структуры цвета (C-2,
 * TASK 012/012.1) — используется и для статуса акцента (`isAccentBin`),
 * и для исключения blend-крапа из отбора, и для защиты от cleanup:
 *
 *  1) цельный доминирующий объект: крупнейшая компонента компактна
 *     (площадь ≥ 8 px, fill ≥ 0.25, вытянутость ≤ 4) и занимает ≥ 50 %
 *     площади цвета — зрачок, эмблема, звезда, маленький контрастный элемент;
 *  2) несколько компактных компонент одного цвета (надпись из раздельных
 *     штрихов, несколько мелких элементов): их немного (2..MULTI_COMPONENT_ACCENT_MAX)
 *     и вместе они покрывают ≥ MULTI_COMPONENT_MIN_COVERAGE площади цвета.
 *
 * Кайма вдоль границы (компактных компонент нет либо они покрывают меньше
 * половины площади) и множество мелких шумовых точек либо частично распавшиеся
 * на тонкие куски фрагменты (число компактных компонент больше потолка или
 * покрытие ниже порога) акцентом не считаются.
 */
function hasAccentStructure(stat: AccentStructure, totalArea: number): boolean {
  const single =
    stat.area >= ACCENT_MIN_AREA &&
    stat.area * 2 >= totalArea &&
    stat.fill >= ACCENT_MIN_FILL &&
    stat.aspect <= ACCENT_MAX_ASPECT;
  if (single) return true;
  return (
    stat.compactCount >= 2 &&
    stat.compactCount <= MULTI_COMPONENT_ACCENT_MAX &&
    stat.compactArea >= totalArea * MULTI_COMPONENT_MIN_COVERAGE
  );
}

function binStructure(bin: ColorBin): AccentStructure {
  return {
    area: bin.maxCompArea,
    fill: bin.maxCompFill,
    aspect: bin.maxCompAspect,
    compactCount: bin.compactCount,
    compactArea: bin.compactArea,
  };
}

/**
 * Редкий цвет, сосредоточенный в зоне мелкой детализации (гербы, надписи, зрачки):
 * его не отсекаем порогом значимости, чтобы он мог стать отдельным центроидом.
 * C-2: бин — акцент только если его структура проходит единый критерий
 * `hasAccentStructure` (цельный объект или несколько компактных штрихов);
 * длинная кайма антиалиасинга и множество мелких шумовых точек статус
 * акцента не получают. Тот же критерий применяется в `cleanupTailClusters`,
 * поэтому цвет, выбранный как акцент, не удаляется очисткой.
 */
function isAccentBin(bin: ColorBin): boolean {
  return (
    bin.detailCount >= ACCENT_MIN_DETAIL_PIXELS &&
    bin.detailCount * 2 >= bin.count &&
    hasAccentStructure(binStructure(bin), bin.count)
  );
}

/**
 * Флаги акцентных бинов с потолком `ACCENT_BIN_CAP` (детерминированная
 * сортировка: detailCount ↓, count ↓, индекс ↑). Одинаково применяется в
 * `estimateOptimalColorCount` и `buildColorCentroids`.
 */
function computeAccentFlags(bins: readonly ColorBin[]): boolean[] {
  const flags = new Array<boolean>(bins.length).fill(false);
  const candidates: number[] = [];
  for (let i = 0; i < bins.length; i++) {
    if (isAccentBin(bins[i])) candidates.push(i);
  }
  candidates.sort((a, b) => {
    const byDetail = bins[b].detailCount - bins[a].detailCount;
    if (byDetail !== 0) return byDetail;
    const byCount = bins[b].count - bins[a].count;
    if (byCount !== 0) return byCount;
    return a - b;
  });
  const limit = Math.min(ACCENT_BIN_CAP, candidates.length);
  for (let i = 0; i < limit; i++) flags[candidates[i]] = true;
  return flags;
}

interface BlendCandidate {
  r: number;
  g: number;
  b: number;
  weight: number;
}

/** Индексы кандидатов по убыванию веса (при равенстве — по индексу): детерминированно. */
function sortByWeightDesc(candidates: readonly BlendCandidate[]): number[] {
  const order = candidates.map((_, i) => i);
  order.sort((a, b) => candidates[b].weight - candidates[a].weight || a - b);
  return order;
}

/**
 * C-1 (подход B): цвет лежит на отрезке между двумя более весомыми цветами
 * (геометрия смеси двух доминирующих областей) — типичный антиалиасинговый/
 * интерполяционный оттенок, а не самостоятельный цвет.
 * `order` — индексы `others` по убыванию веса; проверяются не более
 * `BLEND_PARTNER_CAP` самых весомых подходящих партнёров.
 */
function isBlendBetweenHeavier(
  rgb: RgbColor,
  weight: number,
  others: readonly BlendCandidate[],
  order: readonly number[]
): boolean {
  const heavy = weight * BLEND_PARTNER_RATIO;
  const partners: number[] = [];
  for (const i of order) {
    if (others[i].weight < heavy) break; // дальше все легче — ранний выход
    partners.push(i);
    if (partners.length >= BLEND_PARTNER_CAP) break;
  }
  if (partners.length < 2) return false;
  for (let ai = 0; ai < partners.length; ai++) {
    const a = partners[ai];
    const ca = others[a];
    for (let bi = ai + 1; bi < partners.length; bi++) {
      const b = partners[bi];
      const cb = others[b];
      const dx = ca.r - cb.r;
      const dy = ca.g - cb.g;
      const dz = ca.b - cb.b;
      if (dx * dx + dy * dy + dz * dz < BLEND_PAIR_DIST_SQ) continue;
      const seg = pointToRgbSegmentDistSq(
        rgb.r,
        rgb.g,
        rgb.b,
        ca.r,
        ca.g,
        ca.b,
        cb.r,
        cb.g,
        cb.b
      );
      if (
        seg.t >= BLEND_SEG_T_MIN &&
        seg.t <= BLEND_SEG_T_MAX &&
        seg.distSq <= BLEND_SEG_DIST_SQ
      ) {
        return true;
      }
    }
  }
  return false;
}

export function computeLuminance(r: number, g: number, b: number): number {
  return Math.round(0.299 * r + 0.587 * g + 0.114 * b);
}

/**
 * Detects whether an image is effectively monochrome / black-and-white
 * (e.g. a monochrome photo whose JPEG dark shadows contain subtle blue chroma noise).
 */
export function isImageNearMonochrome(
  rgba: Uint8ClampedArray,
  width: number,
  height: number
): boolean {
  const total = width * height;
  if (total === 0) return false;
  let opaque = 0;
  let chromaCount = 0;
  for (let i = 0; i < total; i++) {
    const off = i * 4;
    if (rgba[off + 3] < 128) continue;
    opaque++;
    const r = rgba[off];
    const g = rgba[off + 1];
    const b = rgba[off + 2];
    const spread = Math.max(r, g, b) - Math.min(r, g, b);
    if (spread > 22) {
      chromaCount++;
    }
  }
  return opaque > 0 && chromaCount / opaque < 0.025;
}

function extractColorBins(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  grayscaleMode = false,
  highDetailMask: Uint8Array | null = null
): { bins: ColorBin[]; opaquePixels: number } {
  const totalPixels = width * height;
  const binMap = new Map<
    number,
    { rSum: number; gSum: number; bSum: number; count: number; detailCount: number }
  >();
  let opaquePixels = 0;

  /* Проход 1: бины + сырые ключи пикселей (для компонентного анализа C-2). */
  const groupOf = new Int32Array(totalPixels).fill(-1);
  for (let i = 0; i < totalPixels; i++) {
    const off = i * 4;
    if (rgba[off + 3] < 128) continue;
    opaquePixels++;
    const rawR = rgba[off];
    const rawG = rgba[off + 1];
    const rawB = rgba[off + 2];
    const lum = grayscaleMode ? computeLuminance(rawR, rawG, rawB) : 0;
    const r = grayscaleMode ? lum : rawR;
    const g = grayscaleMode ? lum : rawG;
    const b = grayscaleMode ? lum : rawB;
    const key = grayscaleMode
      ? lum >> 1
      : ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
    groupOf[i] = key;
    const inDetail = highDetailMask !== null && highDetailMask[i] === 1 ? 1 : 0;
    const existing = binMap.get(key);
    if (existing) {
      existing.rSum += r;
      existing.gSum += g;
      existing.bSum += b;
      existing.count++;
      existing.detailCount += inDetail;
    } else {
      binMap.set(key, { rSum: r, gSum: g, bSum: b, count: 1, detailCount: inDetail });
    }
  }

  const bins: ColorBin[] = [];
  /* Прямая адресация по 15-битному ключу — быстрее Map на каждом пикселе. */
  const keyToIndex = new Int32Array(1 << 15).fill(-1);
  for (const [key, b] of binMap) {
    keyToIndex[key] = bins.length;
    bins.push({
      r: b.rSum / b.count,
      g: b.gSum / b.count,
      b: b.bSum / b.count,
      count: b.count,
      weight: Math.pow(b.count, 0.45),
      detailCount: b.detailCount,
      maxCompArea: 0,
      maxCompFill: 0,
      maxCompAspect: 0,
      compactCount: 0,
      compactArea: 0,
    });
  }

  /* Проход 2: ключ → индекс бина и статистика крупнейшей компоненты (C-2). */
  if (bins.length > 0) {
    for (let i = 0; i < totalPixels; i++) {
      const g = groupOf[i];
      if (g < 0) continue;
      const idx = keyToIndex[g];
      groupOf[i] = idx >= 0 ? idx : -1;
    }
    const compStats = computeLargestComponentStats(groupOf, width, height, bins.length);
    for (let i = 0; i < bins.length; i++) {
      bins[i].maxCompArea = compStats[i].area;
      bins[i].maxCompFill = compStats[i].fill;
      bins[i].maxCompAspect = compStats[i].aspect;
      bins[i].compactCount = compStats[i].compactCount;
      bins[i].compactArea = compStats[i].compactArea;
    }
  }

  return { bins, opaquePixels };
}

/**
 * Automatically estimates the optimal number of distinct color layers (2..12)
 * using opponent-color perceptual distance (or pure luminance in grayscaleMode)
 * and global color sensitivity.
 */
export function estimateOptimalColorCount(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  globalColorSensitivity = 55,
  grayscaleMode = false,
  highDetailMask: Uint8Array | null = null
): number {
  const { bins, opaquePixels } = extractColorBins(rgba, width, height, grayscaleMode, highDetailMask);
  if (bins.length <= 2 || opaquePixels === 0) return 2;

  const accentFlags = computeAccentFlags(bins);
  const blendOthers: BlendCandidate[] = bins.map((b) => ({
    r: b.r,
    g: b.g,
    b: b.b,
    weight: b.count,
  }));
  const blendOrder = sortByWeightDesc(blendOthers);
  const blendScattered = bins.map(
    (b) =>
      isBlendBetweenHeavier(b, b.count, blendOthers, blendOrder) &&
      !hasAccentStructure(binStructure(b), b.count)
  );

  // Allow delicate accents (e.g. pale cyan eye/tooth shading) down to 0.08% of opaque pixels
  // and compact accents inside high-detail zones (гербы, надписи) regardless of their size.
  // C-1: бин без единой осмысленной компоненты (один крап < 4 px) значимым не считается.
  const minSignificantPixels = Math.max(3, opaquePixels * 0.0008);
  const pool: number[] = [];
  for (let i = 0; i < bins.length; i++) {
    const b = bins[i];
    const significant =
      (b.count >= minSignificantPixels && b.maxCompArea >= MIN_SIGNIFICANT_COMPONENT) ||
      accentFlags[i];
    if (significant) pool.push(i);
  }
  // C-1 (подход B): blend-крап не участвует в отборе центроидов, пока остаётся
  // хотя бы два осмысленных кандидата (политика общая с buildColorCentroids).
  let workIdx = pool.filter((i) => !blendScattered[i]);
  if (workIdx.length < 2) workIdx = pool;
  if (workIdx.length < 2) workIdx = bins.map((_, i) => i);

  let firstIdx = workIdx[0];
  for (const i of workIdx) {
    if (bins[i].count > bins[firstIdx].count) firstIdx = i;
  }

  const centroids: RgbColor[] = [
    { r: bins[firstIdx].r, g: bins[firstIdx].g, b: bins[firstIdx].b },
  ];
  const minDistSq = new Float64Array(workIdx.length).fill(Infinity);

  const sens = Math.max(0, Math.min(100, globalColorSensitivity)) / 100;
  const stopDist = 28 - sens * 20; // ~27.5 at default 55 sensitivity
  const stopPerceptualDistSq = stopDist * stopDist;
  const maxAutoColors = 24;

  while (centroids.length < maxAutoColors) {
    const last = centroids[centroids.length - 1];
    let bestSlot = 0;
    let bestScore = -1;

    for (let slot = 0; slot < workIdx.length; slot++) {
      const i = workIdx[slot];
      const d = perceptualColorDistSq(
        bins[i].r,
        bins[i].g,
        bins[i].b,
        last.r,
        last.g,
        last.b,
        globalColorSensitivity
      );
      if (d < minDistSq[slot]) minDistSq[slot] = d;
      const rawFrac = bins[i].count / opaquePixels;
      const frac = accentFlags[i] ? Math.max(rawFrac, ACCENT_FRACTION_FLOOR) : rawFrac;
      const score = minDistSq[slot] * Math.pow(frac, 0.32);
      if (score > bestScore) {
        bestScore = score;
        bestSlot = slot;
      }
    }

    if (minDistSq[bestSlot] < stopPerceptualDistSq) {
      break;
    }

    const picked = workIdx[bestSlot];
    centroids.push({
      r: bins[picked].r,
      g: bins[picked].g,
      b: bins[picked].b,
    });
  }

  return Math.max(2, Math.min(maxAutoColors, centroids.length));
}

function buildColorCentroids(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  k: number,
  globalColorSensitivity: number,
  grayscaleMode = false,
  highDetailMask: Uint8Array | null = null
): RgbColor[] {
  const totalPixels = width * height;
  const { bins } = extractColorBins(rgba, width, height, grayscaleMode, highDetailMask);
  const accentFlags = computeAccentFlags(bins);
  const accentWeightFloor = Math.pow(totalPixels * ACCENT_FRACTION_FLOOR, 0.45);
  if (bins.length === 0) return [{ r: 0, g: 0, b: 0 }];
  if (bins.length <= k) {
    return bins.map((b) => ({ r: b.r, g: b.g, b: b.b }));
  }

  /* C-1 (подход B): blend-крап (цвет на отрезке между двумя более весомыми,
     без собственной компактной области) не участвует в отборе стартовых
     центроидов — политика та же, что в estimateOptimalColorCount. */
  const blendOthers: BlendCandidate[] = bins.map((b) => ({
    r: b.r,
    g: b.g,
    b: b.b,
    weight: b.count,
  }));
  const blendOrder = sortByWeightDesc(blendOthers);
  let workIdx: number[] = [];
  for (let i = 0; i < bins.length; i++) {
    const b = bins[i];
    const blendScattered =
      isBlendBetweenHeavier(b, b.count, blendOthers, blendOrder) &&
      !hasAccentStructure(binStructure(b), b.count);
    if (!blendScattered) workIdx.push(i);
  }
  if (workIdx.length < 2) workIdx = bins.map((_, i) => i);

  let firstIdx = workIdx[0];
  for (const i of workIdx) {
    if (bins[i].count > bins[firstIdx].count) firstIdx = i;
  }

  const centroids: RgbColor[] = [
    { r: bins[firstIdx].r, g: bins[firstIdx].g, b: bins[firstIdx].b },
  ];
  const minDistSq = new Float64Array(workIdx.length).fill(Infinity);

  while (centroids.length < k) {
    const last = centroids[centroids.length - 1];
    let bestSlot = 0;
    let bestScore = -1;

    for (let slot = 0; slot < workIdx.length; slot++) {
      const i = workIdx[slot];
      const d = perceptualColorDistSq(
        bins[i].r,
        bins[i].g,
        bins[i].b,
        last.r,
        last.g,
        last.b,
        globalColorSensitivity
      );
      if (d < minDistSq[slot]) minDistSq[slot] = d;
      const weight = accentFlags[i]
        ? Math.max(bins[i].weight, accentWeightFloor)
        : bins[i].weight;
      const score = minDistSq[slot] * weight;
      if (score > bestScore) {
        bestScore = score;
        bestSlot = slot;
      }
    }

    if (bestScore <= 0) break;
    const picked = workIdx[bestSlot];
    centroids.push({ r: bins[picked].r, g: bins[picked].g, b: bins[picked].b });
  }

  for (let iter = 0; iter < 10; iter++) {
    const sumR = new Float64Array(centroids.length);
    const sumG = new Float64Array(centroids.length);
    const sumB = new Float64Array(centroids.length);
    const sumW = new Float64Array(centroids.length);

    for (let i = 0; i < bins.length; i++) {
      const bin = bins[i];
      let bestC = 0;
      let bestD = Infinity;
      for (let c = 0; c < centroids.length; c++) {
        const d = perceptualColorDistSq(
          bin.r,
          bin.g,
          bin.b,
          centroids[c].r,
          centroids[c].g,
          centroids[c].b,
          globalColorSensitivity
        );
        if (d < bestD) {
          bestD = d;
          bestC = c;
        }
      }
      sumR[bestC] += bin.r * bin.count;
      sumG[bestC] += bin.g * bin.count;
      sumB[bestC] += bin.b * bin.count;
      sumW[bestC] += bin.count;
    }

    for (let c = 0; c < centroids.length; c++) {
      if (sumW[c] > 0) {
        centroids[c] = {
          r: sumR[c] / sumW[c],
          g: sumG[c] / sumW[c],
          b: sumB[c] / sumW[c],
        };
      }
    }
  }

  const normalized = grayscaleMode
    ? centroids.map((c) => {
        const lum = Math.round(0.299 * c.r + 0.587 * c.g + 0.114 * c.b);
        return { r: lum, g: lum, b: lum };
      })
    : centroids;

  const sens = Math.max(0, Math.min(100, globalColorSensitivity)) / 100;
  const mergeThreshSq = Math.pow(10 - sens * 7, 2);
  const merged: RgbColor[] = [];
  for (const c of normalized) {
    const dup = merged.some(
      (m) =>
        perceptualColorDistSq(c.r, c.g, c.b, m.r, m.g, m.b, globalColorSensitivity) <
        mergeThreshSq
    );
    if (!dup) merged.push(c);
  }
  return merged.length > 0 ? merged : normalized;
}

/**
 * Detects dominant border color cluster and computes a 4-connected flood-fill mask
 * strictly from the outer image edges so enclosed shapes (white eyes/teeth) are preserved.
 */
function computeOuterBackgroundMask(
  labels: Int16Array,
  width: number,
  height: number,
  clusterCount: number
): { backgroundClusterIndex: number | null; outerBackgroundMask: Uint8Array | null } {
  if (clusterCount <= 1 || width === 0 || height === 0) {
    return { backgroundClusterIndex: null, outerBackgroundMask: null };
  }

  const borderCounts = new Int32Array(clusterCount);
  let borderTotal = 0;
  for (let x = 0; x < width; x++) {
    const top = labels[x];
    const bot = labels[(height - 1) * width + x];
    if (top >= 0) {
      borderCounts[top]++;
      borderTotal++;
    }
    if (bot >= 0) {
      borderCounts[bot]++;
      borderTotal++;
    }
  }
  for (let y = 1; y < height - 1; y++) {
    const left = labels[y * width];
    const right = labels[y * width + (width - 1)];
    if (left >= 0) {
      borderCounts[left]++;
      borderTotal++;
    }
    if (right >= 0) {
      borderCounts[right]++;
      borderTotal++;
    }
  }

  if (borderTotal === 0) {
    return { backgroundClusterIndex: null, outerBackgroundMask: null };
  }

  let topCluster = 0;
  for (let c = 1; c < clusterCount; c++) {
    if (borderCounts[c] > borderCounts[topCluster]) {
      topCluster = c;
    }
  }

  if (borderCounts[topCluster] / borderTotal < 0.55) {
    return { backgroundClusterIndex: null, outerBackgroundMask: null };
  }

  const total = width * height;
  const mask = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;

  const trySeed = (idx: number) => {
    if (mask[idx] === 0 && (labels[idx] === topCluster || labels[idx] < 0)) {
      mask[idx] = 1;
      queue[tail++] = idx;
    }
  };

  for (let x = 0; x < width; x++) {
    trySeed(x);
    trySeed((height - 1) * width + x);
  }
  for (let y = 1; y < height - 1; y++) {
    trySeed(y * width);
    trySeed(y * width + (width - 1));
  }

  while (head < tail) {
    const idx = queue[head++];
    const x = idx % width;
    const y = (idx - x) / width;
    if (x > 0) trySeed(idx - 1);
    if (x + 1 < width) trySeed(idx + 1);
    if (y > 0) trySeed(idx - width);
    if (y + 1 < height) trySeed(idx + width);
  }

  return { backgroundClusterIndex: topCluster, outerBackgroundMask: mask };
}

/**
 * Eliminates anti-aliased 1px edge slivers whose RGB value lies on the linear blend
 * segment between two opposing neighboring clusters (e.g. peach fringes between black & yellow).
 */
function defringeAntiAliasedEdges(
  rgba: Uint8ClampedArray,
  labels: Int16Array,
  centroids: RgbColor[],
  width: number,
  height: number,
  globalSensitivity: number
): void {
  if (width < 3 || height < 3 || centroids.length < 3) return;
  const next = new Int16Array(labels);

  const checkAxisBlend = (
    idx: number,
    aLabel: number,
    bLabel: number,
    selfLabel: number
  ): number | null => {
    if (aLabel < 0 || bLabel < 0 || aLabel === bLabel || aLabel === selfLabel || bLabel === selfLabel) {
      return null;
    }
    const ca = centroids[aLabel];
    const cb = centroids[bLabel];
    const pairDistSq =
      (ca.r - cb.r) * (ca.r - cb.r) +
      (ca.g - cb.g) * (ca.g - cb.g) +
      (ca.b - cb.b) * (ca.b - cb.b);
    if (pairDistSq < 40 * 40) return null;

    const off = idx * 4;
    const r = rgba[off];
    const g = rgba[off + 1];
    const b = rgba[off + 2];
    const seg = pointToRgbSegmentDistSq(r, g, b, ca.r, ca.g, ca.b, cb.r, cb.g, cb.b);
    // Must lie genuinely between ca and cb (not a distinct chromatic line like cyan)
    if (seg.t < 0.08 || seg.t > 0.92 || seg.distSq > 26 * 26) {
      return null;
    }

    const da = perceptualColorDistSq(r, g, b, ca.r, ca.g, ca.b, globalSensitivity);
    const db = perceptualColorDistSq(r, g, b, cb.r, cb.g, cb.b, globalSensitivity);
    return da <= db ? aLabel : bLabel;
  };

  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const idx = y * width + x;
      const self = labels[idx];
      if (self < 0) continue;

      const top = labels[idx - width];
      const bot = labels[idx + width];
      const left = labels[idx - 1];
      const right = labels[idx + 1];

      let sameCardinal = 0;
      if (top === self) sameCardinal++;
      if (bot === self) sameCardinal++;
      if (left === self) sameCardinal++;
      if (right === self) sameCardinal++;
      if (sameCardinal >= 3) continue;

      const vSnap = checkAxisBlend(idx, top, bot, self);
      if (vSnap !== null) {
        next[idx] = vSnap;
        continue;
      }
      const hSnap = checkAxisBlend(idx, left, right, self);
      if (hSnap !== null) {
        next[idx] = hSnap;
      }
    }
  }

  labels.set(next);
}

/**
 * C-1 (подход C): пост-квантовая очистка малых blend-кластеров.
 *
 * Удаляется кластер, который одновременно:
 *   1) малоподдерживаем (< 1 % непрозрачных пикселей);
 *   2) является геометрической смесью двух более весомых цветов (C-1 B);
 *   3) не проходит единый критерий осмысленной структуры `hasAccentStructure`
 *      (C-2: цельный компактный объект или несколько компактных компонент —
 *      надпись из штрихов, мелкие элементы — защищены; кайма и множество
 *      мелких шумовых точек — нет).
 * Пустые (недостижимые) кластеры удаляются всегда. Решения считаются по
 * полной статистике и применяются одновременно — итог не зависит от порядка
 * обхода. Labels перенумеровываются плотно, удалённые кластеры сливаются с
 * ближайшим оставшимся цветом; палитра, labels и pixelCounts остаются
 * согласованными. Для пользовательской палитры не применяется.
 */
function cleanupTailClusters(
  labels: Int16Array,
  centroids: readonly RgbColor[],
  width: number,
  height: number,
  globalSensitivity: number
): { centroids: RgbColor[]; labels: Int16Array } {
  const k = centroids.length;
  if (k <= 1 || width <= 0 || height <= 0) {
    return { centroids: centroids.map((c) => ({ ...c })), labels };
  }

  const counts = new Int32Array(k);
  let opaque = 0;
  for (let i = 0; i < labels.length; i++) {
    const l = labels[i];
    if (l >= 0 && l < k) {
      counts[l]++;
      opaque++;
    }
  }
  if (opaque === 0) {
    return { centroids: centroids.map((c) => ({ ...c })), labels };
  }

  const compStats = computeLargestComponentStats(labels, width, height, k);
  const others: BlendCandidate[] = centroids.map((c, i) => ({
    r: c.r,
    g: c.g,
    b: c.b,
    weight: counts[i],
  }));
  const blendOrder = sortByWeightDesc(others);

  const removed = new Array<boolean>(k).fill(false);
  let removedCount = 0;
  for (let c = 0; c < k; c++) {
    if (counts[c] === 0) {
      removed[c] = true;
      removedCount++;
      continue;
    }
    if (counts[c] >= TAIL_SUPPORT_FRAC * opaque) continue;
    if (!isBlendBetweenHeavier(centroids[c], counts[c], others, blendOrder)) continue;
    const s = compStats[c];
    if (hasAccentStructure(s, counts[c])) continue;
    removed[c] = true;
    removedCount++;
  }

  /* Гарантия: остаётся хотя бы два кластера; восстанавливаем самые крупные
     (непустые в приоритете — сортировка по убыванию поддержки). */
  let remain = k - removedCount;
  if (remain < 2) {
    const restoreOrder: number[] = [];
    for (let c = 0; c < k; c++) if (removed[c]) restoreOrder.push(c);
    restoreOrder.sort((a, b) => counts[b] - counts[a] || a - b);
    for (const c of restoreOrder) {
      if (remain >= 2) break;
      removed[c] = false;
      remain++;
    }
  }

  const kept: number[] = [];
  for (let c = 0; c < k; c++) if (!removed[c]) kept.push(c);
  if (kept.length === k) {
    return { centroids: centroids.map((c) => ({ ...c })), labels };
  }

  const remap = new Int32Array(k).fill(-1);
  kept.forEach((oldIdx, newIdx) => {
    remap[oldIdx] = newIdx;
  });
  const keptCentroids = kept.map((c) => ({ ...centroids[c] }));
  for (let c = 0; c < k; c++) {
    if (remap[c] >= 0) continue;
    let best = 0;
    let bestD = Infinity;
    for (let n = 0; n < keptCentroids.length; n++) {
      const d = perceptualColorDistSq(
        centroids[c].r,
        centroids[c].g,
        centroids[c].b,
        keptCentroids[n].r,
        keptCentroids[n].g,
        keptCentroids[n].b,
        globalSensitivity
      );
      if (d < bestD) {
        bestD = d;
        best = n;
      }
    }
    remap[c] = best;
  }

  const newLabels = new Int16Array(labels.length);
  for (let i = 0; i < labels.length; i++) {
    const l = labels[i];
    newLabels[i] = l < 0 ? -1 : remap[l];
  }
  return { centroids: keptCentroids, labels: newLabels };
}

export function quantizeImageData(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  colorCount: number,
  options: {
    ignoreBackground?: boolean;
    despeckle?: boolean;
    globalColorSensitivity?: number;
    grayscaleMode?: boolean;
    customPalette?: PaletteColorEntry[] | null;
    /** Маска зон мелкой детализации: редкие акцентные цвета в них получают центроид. */
    highDetailMask?: Uint8Array | null;
  } = {}
): QuantizedResult {
  const {
    ignoreBackground = true,
    despeckle = true,
    globalColorSensitivity = 55,
    grayscaleMode = false,
    customPalette = null,
    highDetailMask = null,
  } = options;
  const totalPixels = width * height;
  const k = Math.max(2, Math.min(32, Math.round(colorCount)));

  const hasCustom = Array.isArray(customPalette) && customPalette.length > 0;
  const centroids: RgbColor[] = hasCustom
    ? customPalette.map((entry) => {
        const rgb = hexToRgb(entry.hex);
        if (!grayscaleMode) return rgb;
        const lum = computeLuminance(rgb.r, rgb.g, rgb.b);
        return { r: lum, g: lum, b: lum };
      })
    : buildColorCentroids(
        rgba,
        width,
        height,
        k,
        globalColorSensitivity,
        grayscaleMode,
        highDetailMask
      );

  const sensitivityWeights = new Float64Array(centroids.length);
  for (let c = 0; c < centroids.length; c++) {
    const localSens = hasCustom ? customPalette[c].sensitivity : 50;
    const norm = (Math.max(0, Math.min(100, localSens)) - 50) / 50;
    sensitivityWeights[c] = Math.pow(2.6, -norm);
  }

  const labels = new Int16Array(totalPixels);

  for (let i = 0; i < totalPixels; i++) {
    const off = i * 4;
    if (rgba[off + 3] < 128) {
      labels[i] = -1;
      continue;
    }
    const rawR = rgba[off];
    const rawG = rgba[off + 1];
    const rawB = rgba[off + 2];
    const lum = grayscaleMode ? computeLuminance(rawR, rawG, rawB) : 0;
    const r = grayscaleMode ? lum : rawR;
    const g = grayscaleMode ? lum : rawG;
    const b = grayscaleMode ? lum : rawB;
    let bestC = 0;
    let bestD = Infinity;
    for (let c = 0; c < centroids.length; c++) {
      const rawD = perceptualColorDistSq(
        r,
        g,
        b,
        centroids[c].r,
        centroids[c].g,
        centroids[c].b,
        globalColorSensitivity
      );
      const d = rawD * sensitivityWeights[c];
      if (d < bestD) {
        bestD = d;
        bestC = c;
      }
    }
    labels[i] = bestC;
  }

  if (despeckle && width >= 3 && height >= 3) {
    defringeAntiAliasedEdges(
      rgba,
      labels,
      centroids,
      width,
      height,
      globalColorSensitivity
    );

    const filtered = new Int16Array(labels);
    const freq = new Int16Array(centroids.length);
    for (let y = 1; y < height - 1; y++) {
      for (let x = 1; x < width - 1; x++) {
        const idx = y * width + x;
        const center = labels[idx];
        if (center < 0) continue;

        freq.fill(0);
        let sameCount = 0;
        let maxLabel = center;
        let maxFreq = 0;

        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const nb = labels[(y + dy) * width + (x + dx)];
            if (nb >= 0) {
              if (nb === center) sameCount++;
              const f = ++freq[nb];
              if (f > maxFreq) {
                maxFreq = f;
                maxLabel = nb;
              }
            }
          }
        }

        if (sameCount <= 2 && maxFreq >= 5) {
          filtered[idx] = maxLabel;
        }
      }
    }
    labels.set(filtered);
  }

  /* C-1 (TASK 012): очистка хвоста палитры до построения маски фона и
     pixelCounts — palette, labels и colorMap остаются согласованными.
     Пользовательская палитра не очищается (fixture F). */
  let finalLabels: Int16Array = labels;
  let finalCentroids: RgbColor[] = centroids;
  if (!hasCustom) {
    const cleaned = cleanupTailClusters(
      labels,
      centroids,
      width,
      height,
      globalColorSensitivity
    );
    finalLabels = cleaned.labels;
    finalCentroids = cleaned.centroids;
  }

  const { backgroundClusterIndex, outerBackgroundMask } = ignoreBackground
    ? computeOuterBackgroundMask(finalLabels, width, height, finalCentroids.length)
    : { backgroundClusterIndex: null, outerBackgroundMask: null };

  const pixelCounts = new Array<number>(finalCentroids.length).fill(0);
  for (let i = 0; i < totalPixels; i++) {
    const l = finalLabels[i];
    if (l >= 0 && (!outerBackgroundMask || outerBackgroundMask[i] === 0)) {
      pixelCounts[l]++;
    }
  }

  const palette = hasCustom
    ? customPalette.map((e) =>
        grayscaleMode
          ? (() => {
              const rgb = hexToRgb(e.hex);
              const lum = computeLuminance(rgb.r, rgb.g, rgb.b);
              return rgbToHex(lum, lum, lum);
            })()
          : e.hex.toUpperCase()
      )
    : finalCentroids.map((c) => rgbToHex(c.r, c.g, c.b));

  return {
    width,
    height,
    palette,
    labels: finalLabels,
    backgroundClusterIndex,
    outerBackgroundMask,
    pixelCounts,
  };
}
