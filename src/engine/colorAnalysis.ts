/**
 * Чистые алгоритмы цветового анализа: CIELAB, квантизация цветов, операции с палитрой.
 * Модуль не зависит от React и использует только Web APIs (ImageData).
 */
import type { PaletteColor, Rgb } from '../types';

/** Цвет в пространстве CIELAB (D65). */
export interface Lab {
  l: number;
  a: number;
  b: number;
}

/** Метрики для пересчёта долей и площадей цвета. */
export interface PaletteMetrics {
  /** Всего пикселей ковра в маске. */
  totalMaskPixels: number;
  /** Сантиметров на один пиксель по X (весь эскиз). */
  cmPerPxX: number;
  /** Сантиметров на один пиксель по Y (весь эскиз). */
  cmPerPxY: number;
}

/** Общие входные данные инструментов палитры. */
export interface ColorToolContext {
  imageData: ImageData;
  width: number;
  height: number;
  metrics: PaletteMetrics;
}

/** Входные данные квантизации. */
export interface QuantizeParams extends ColorToolContext {
  /** Маска ковра: 1 = ковёр, 0 = фон. */
  mask: Uint8Array;
  /** Желаемое количество цветов (2..32). */
  colorCount: number;
}

/** Результат любой операции с палитрой. */
export interface PaletteUpdate {
  palette: PaletteColor[];
  colorMap: Int16Array;
}

const SAMPLE_LIMIT = 24000;
const KMEANS_ITERATIONS = 15;
const MIN_COLORS = 2;
const MAX_COLORS = 32;

/** Квадрат порога цветового сходства для определения «внутреннего» пикселя
 * (все 4 соседа похожи — пиксель не на границе/контуре). */
const INTERNAL_PIXEL_THRESHOLD_SQ = 3 * 26 * 26; // max channel diff ~26

/* ------------------------------------------------------------------ */
/*  CIELAB и разница цветов                                            */
/* ------------------------------------------------------------------ */

function toLinear(channel: number): number {
  const c = channel / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function toGamma(linear: number): number {
  const c = linear <= 0.0031308 ? linear * 12.92 : 1.055 * Math.pow(linear, 1 / 2.4) - 0.055;
  return Math.round(Math.min(1, Math.max(0, c)) * 255);
}

/** Записывает Lab пикселя в массив по смещению (без аллокации). */
function writeLab(data: Uint8ClampedArray, pixelIndex: number, out: Float32Array, offset: number): void {
  const i = pixelIndex * 4;
  const r = toLinear(data[i]);
  const g = toLinear(data[i + 1]);
  const b = toLinear(data[i + 2]);

  const x = (0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047;
  const y = 0.2126729 * r + 0.7151522 * g + 0.072175 * b;
  const z = (0.0193339 * r + 0.119192 * g + 0.9503041 * b) / 1.08883;

  const fx = labF(x);
  const fy = labF(y);
  const fz = labF(z);

  out[offset] = 116 * fy - 16;
  out[offset + 1] = 500 * (fx - fy);
  out[offset + 2] = 200 * (fy - fz);
}

/** Стандартная функция f(t) CIELAB (с линейной веткой для малых значений). */
function labF(t: number): number {
  return t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116;
}

/** sRGB → CIELAB. */
export function rgbToLab(r: number, g: number, b: number): Lab {
  const out = new Float32Array(3);
  const data = new Uint8ClampedArray([r, g, b, 255]);
  writeLab(data, 0, out, 0);
  return { l: out[0], a: out[1], b: out[2] };
}

function invF(t: number): number {
  const cube = t * t * t;
  return cube > 0.008856 ? cube : (t - 16 / 116) * 7.787;
}

/** CIELAB → sRGB (с ограничением в пределах 0..255). */
export function labToRgb(lab: Lab): Rgb {
  const fy = (lab.l + 16) / 116;
  const fx = fy + lab.a / 500;
  const fz = fy - lab.b / 200;

  const x = 0.95047 * invF(fx);
  const y = 1 * invF(fy);
  const z = 1.08883 * invF(fz);

  const r = 3.2404542 * x - 1.5371385 * y - 0.4985314 * z;
  const g = -0.969266 * x + 1.8760108 * y + 0.041556 * z;
  const bl = 0.0556434 * x - 0.2040259 * y + 1.0572252 * z;

  return { r: toGamma(r), g: toGamma(g), b: toGamma(bl) };
}

/** Квадрат разницы CIE76 (без извлечения корня — для быстрых сравнений). */
function deltaESquared(x: Lab, y: Lab): number {
  const dl = x.l - y.l;
  const da = x.a - y.a;
  const db = x.b - y.b;
  return dl * dl + da * da + db * db;
}

/** Квадрат разницы между пикселем (Float32Array [l,a,b]) и цветом Lab. */
function labDistSquared(pixel: Float32Array, target: Lab): number {
  const dl = pixel[0] - target.l;
  const da = pixel[1] - target.a;
  const db = pixel[2] - target.b;
  return dl * dl + da * da + db * db;
}

/** Перцептивная разница цветов ΔE (CIE76). */
export function deltaE(x: Lab, y: Lab): number {
  return Math.sqrt(deltaESquared(x, y));
}

/** Перцептивная разница цветов ΔE (CIE94, graphic arts). */
export function deltaE94(x: Lab, y: Lab): number {
  const c1 = Math.sqrt(x.a * x.a + x.b * x.b);
  const c2 = Math.sqrt(y.a * y.a + y.b * y.b);
  const dL = x.l - y.l;
  const dC = c1 - c2;
  const da = x.a - y.a;
  const db = x.b - y.b;
  const dH2 = Math.max(0, da * da + db * db - dC * dC);
  const sc = 1 + 0.045 * c1;
  const sh = 1 + 0.015 * c1;
  return Math.sqrt(dL * dL + (dC * dC) / (sc * sc) + dH2 / (sh * sh));
}

/** RGB → HEX (например, `#a1b2c3`). */
export function rgbToHex(r: number, g: number, b: number): string {
  const part = (v: number): string => Math.min(255, Math.max(0, Math.round(v))).toString(16).padStart(2, '0');
  return `#${part(r)}${part(g)}${part(b)}`;
}

/* ------------------------------------------------------------------ */
/*  Метрики палитры                                                    */
/* ------------------------------------------------------------------ */

function applyMetrics(palette: PaletteColor[], metrics: PaletteMetrics): PaletteColor[] {
  const total = metrics.totalMaskPixels;
  return palette.map((color, index) => {
    const areaCm2 = color.pixelCount * metrics.cmPerPxX * metrics.cmPerPxY;
    return {
      ...color,
      id: index,
      percent: total > 0 ? (color.pixelCount / total) * 100 : 0,
      areaCm2,
      areaM2: areaCm2 / 10000,
    };
  });
}

/** Пересчитывает доли (%) и площади (см²/м²) при изменении размеров ковра или маски. */
export function recalculatePaletteMetrics(
  palette: PaletteColor[],
  metrics: PaletteMetrics,
): PaletteColor[] {
  return applyMetrics(palette, metrics);
}

function makeColor(
  rgb: Rgb,
  pixelCount: number,
  variance: number,
  locked: boolean,
): PaletteColor {
  return {
    id: 0,
    rgb,
    hex: rgbToHex(rgb.r, rgb.g, rgb.b),
    pixelCount,
    percent: 0,
    areaCm2: 0,
    areaM2: 0,
    variance,
    locked,
  };
}

/* ------------------------------------------------------------------ */
/*  Квантизация                                                        */
/* ------------------------------------------------------------------ */

/** K-Means++ инициализация центров по выборке пикселей (в Lab). */
function initCentersPlusPlus(
  samples: Float32Array,
  sampleCount: number,
  k: number,
): Float32Array {
  const centers = new Float32Array(k * 3);
  const minDist = new Float32Array(sampleCount);

  const first = Math.floor(Math.random() * sampleCount);
  for (let c = 0; c < 3; c++) centers[c] = samples[first * 3 + c];
  minDist.fill(Number.POSITIVE_INFINITY);

  let chosen = 1;
  for (; chosen < k; chosen++) {
    let total = 0;
    const base = (chosen - 1) * 3;
    for (let s = 0; s < sampleCount; s++) {
      const dx = samples[s * 3] - centers[base];
      const dy = samples[s * 3 + 1] - centers[base + 1];
      const dz = samples[s * 3 + 2] - centers[base + 2];
      const dist = dx * dx + dy * dy + dz * dz;
      if (dist < minDist[s]) minDist[s] = dist;
      total += minDist[s];
    }

    if (total <= 0) break;
    const target = Math.random() * total;
    let acc = 0;
    let pick = sampleCount - 1;
    for (let s = 0; s < sampleCount; s++) {
      acc += minDist[s];
      if (acc >= target) {
        pick = s;
        break;
      }
    }
    const targetBase = chosen * 3;
    centers[targetBase] = samples[pick * 3];
    centers[targetBase + 1] = samples[pick * 3 + 1];
    centers[targetBase + 2] = samples[pick * 3 + 2];
  }

  // Все центры совпали — возвращаем только реально выбранные.
  return centers.subarray(0, chosen * 3);
}

/** Уточнение центров методом Ллойда на выборке. */
function refineCenters(
  samples: Float32Array,
  sampleCount: number,
  centers: Float32Array,
  k: number,
): { centers: Float32Array; alive: number } {
  const sums = new Float64Array(k * 3);
  const counts = new Int32Array(k);

  for (let iter = 0; iter < KMEANS_ITERATIONS; iter++) {
    sums.fill(0);
    counts.fill(0);

    for (let s = 0; s < sampleCount; s++) {
      const base = s * 3;
      const sl = samples[base];
      const sa = samples[base + 1];
      const sb = samples[base + 2];
      let best = 0;
      let bestDist = Number.POSITIVE_INFINITY;
      for (let c = 0; c < k; c++) {
        const dl = sl - centers[c * 3];
        const da = sa - centers[c * 3 + 1];
        const db = sb - centers[c * 3 + 2];
        const dist = dl * dl + da * da + db * db;
        if (dist < bestDist) {
          bestDist = dist;
          best = c;
        }
      }
      counts[best] += 1;
      sums[best * 3] += sl;
      sums[best * 3 + 1] += sa;
      sums[best * 3 + 2] += sb;
    }

    for (let c = 0; c < k; c++) {
      if (counts[c] > 0) {
        centers[c * 3] = sums[c * 3] / counts[c];
        centers[c * 3 + 1] = sums[c * 3 + 1] / counts[c];
        centers[c * 3 + 2] = sums[c * 3 + 2] / counts[c];
      }
    }
  }

  // Убираем пустые кластеры (например, при повторяющихся цветах).
  const keptCenters = new Float32Array(k * 3);
  const remap = new Int32Array(k).fill(-1);
  let alive = 0;
  for (let c = 0; c < k; c++) {
    if (counts[c] > 0) {
      remap[c] = alive;
      keptCenters[alive * 3] = centers[c * 3];
      keptCenters[alive * 3 + 1] = centers[c * 3 + 1];
      keptCenters[alive * 3 + 2] = centers[c * 3 + 2];
      alive += 1;
    }
  }
  return { centers: keptCenters.subarray(0, alive * 3), alive };
}

/**
 * Проверяет, является ли пиксель «внутренним»: все 4 соседа внутри маски и
 * похожи по цвету (низкий локальный градиент). Такие пиксери представляют
 * реальные цвета рисунка, а не антиалиасинговую «грязь» на краях контуров.
 */
function isInternalPixel(
  data: Uint8ClampedArray,
  mask: Uint8Array | null,
  index: number,
  width: number,
  height: number,
): boolean {
  const x = index % width;
  const y = (index - x) / width;
  const base = index * 4;
  const r = data[base];
  const g = data[base + 1];
  const b = data[base + 2];

  const neighbors: [number, number][] = [
    [x - 1, y],
    [x + 1, y],
    [x, y - 1],
    [x, y + 1],
  ];
  for (const [nx, ny] of neighbors) {
    if (nx < 0 || ny < 0 || nx >= width || ny >= height) return false;
    const ni = ny * width + nx;
    if (mask && mask[ni] !== 1) return false;
    const nbase = ni * 4;
    const dr = data[nbase] - r;
    const dg = data[nbase + 1] - g;
    const db = data[nbase + 2] - b;
    if (dr * dr + dg * dg + db * db > INTERNAL_PIXEL_THRESHOLD_SQ) return false;
  }
  return true;
}

/**
 * Квантизует пиксели ТОЛЬКО внутри маски ковра.
 * Возвращает палитру (id, rgb, hex, pixelCount, percent, areaCm2, areaM2, variance, locked)
 * и карту цветов Int16Array (−1 — фон, 0..N-1 — индекс цвета).
 */
export function quantizeColors(params: QuantizeParams): PaletteUpdate {
  const { imageData, mask, width, height, colorCount, metrics } = params;
  const total = width * height;
  const colorMap = new Int16Array(total);
  colorMap.fill(-1);

  const data = imageData.data;
  const dataLength = Math.min(data.length / 4, total);

  let maskCount = 0;
  for (let i = 0; i < dataLength; i++) {
    if (mask[i] === 1) maskCount += 1;
  }
  if (maskCount === 0) {
    return { palette: [], colorMap };
  }

  const kTarget = Math.min(MAX_COLORS, Math.max(MIN_COLORS, Math.round(colorCount)));

  // 1. Выборка пикселей ковра: приоритет внутренним пикселям с низким
  //    локальным градиентом, чтобы граничная «грязь» не захватывала слоты
  //    палитры от реальных нежных оттенков внутри рисунка.
  const wanted = Math.min(SAMPLE_LIMIT, maskCount);
  const internalIndices: number[] = [];
  const boundaryIndices: number[] = [];
  let seen = 0;
  for (let i = 0; i < dataLength; i++) {
    if (mask[i] !== 1) continue;
    if (isInternalPixel(data, mask, i, width, height)) {
      internalIndices.push(i);
    } else {
      boundaryIndices.push(i);
    }
    seen += 1;
  }

  const sampleIndices = new Int32Array(wanted);
  let sampleCount = 0;
  const takeFrom = (arr: number[], need: number): number => {
    let taken = 0;
    if (arr.length > 0) {
      const step = Math.max(1, Math.floor(arr.length / need));
      for (let s = 0; s < arr.length && taken < need; s += step) {
        sampleIndices[sampleCount + taken] = arr[s];
        taken += 1;
      }
    }
    return taken;
  };

  // Сначала берём внутренние пиксели, затем — граничные, если не хватило.
  let taken = takeFrom(internalIndices, wanted);
  if (taken < wanted) {
    taken += takeFrom(boundaryIndices, wanted - taken);
  }
  sampleCount = taken;

  const samples = new Float32Array(sampleCount * 3);
  for (let s = 0; s < sampleCount; s++) {
    writeLab(data, sampleIndices[s], samples, s * 3);
  }

  const k = Math.min(kTarget, Math.max(1, sampleCount));
  const initialized = initCentersPlusPlus(samples, sampleCount, k);
  const refined = refineCenters(samples, sampleCount, initialized, initialized.length / 3);
  const centers = refined.centers;
  const alive = refined.alive;
  if (alive === 0) {
    return { palette: [], colorMap };
  }

  // 2. Привязка всех пикселей маски к ближайшему центру в Lab.
  const counts = new Int32Array(alive);
  const sumR = new Float64Array(alive);
  const sumG = new Float64Array(alive);
  const sumB = new Float64Array(alive);
  const sumSq = new Float64Array(alive);
  const lab = new Float32Array(3);

  for (let i = 0; i < dataLength; i++) {
    if (mask[i] !== 1) continue;
    writeLab(data, i, lab, 0);
    let best = 0;
    let bestDist = Number.POSITIVE_INFINITY;
    for (let c = 0; c < alive; c++) {
      const dl = lab[0] - centers[c * 3];
      const da = lab[1] - centers[c * 3 + 1];
      const db = lab[2] - centers[c * 3 + 2];
      const dist = dl * dl + da * da + db * db;
      if (dist < bestDist) {
        bestDist = dist;
        best = c;
      }
    }
    colorMap[i] = best;
    counts[best] += 1;
    sumSq[best] += bestDist;
    const p = i * 4;
    sumR[best] += data[p];
    sumG[best] += data[p + 1];
    sumB[best] += data[p + 2];
  }

  // 3. Сборка палитры, сортировка по убыванию площади и перенумерация.
  const raw: PaletteColor[] = [];
  const order: number[] = [];
  for (let c = 0; c < alive; c++) {
    const n = Number(counts[c]);
    if (n <= 0) continue;
    raw.push(
      makeColor(
        { r: Math.round(sumR[c] / n), g: Math.round(sumG[c] / n), b: Math.round(sumB[c] / n) },
        n,
        sumSq[c] / n,
        false,
      ),
    );
    order.push(c);
  }

  const sorted = raw
    .map((color, index) => ({ color, rank: order[index] }))
    .sort((a, b) => b.color.pixelCount - a.color.pixelCount);

  const remap = new Int32Array(alive).fill(-1);
  const palette: PaletteColor[] = [];
  sorted.forEach((entry, index) => {
    remap[entry.rank] = index;
    palette.push(entry.color);
  });

  for (let i = 0; i < dataLength; i++) {
    const value = colorMap[i];
    if (value >= 0) colorMap[i] = remap[value];
  }

  return { palette: applyMetrics(palette, metrics), colorMap };
}

/* ------------------------------------------------------------------ */
/*  Операции над палитрой                                              */
/* ------------------------------------------------------------------ */

function findRoot(parent: Int32Array, index: number): number {
  let root = index;
  while (parent[root] !== root) root = parent[root];
  let current = index;
  while (parent[current] !== root) {
    const next = parent[current];
    parent[current] = root;
    current = next;
  }
  return root;
}

/** Средневзвешенное двух цветов в Lab (вес — число пикселей). */
function weightedLab(a: PaletteColor, b: PaletteColor): Lab {
  const la = rgbToLab(a.rgb.r, a.rgb.g, a.rgb.b);
  const lb = rgbToLab(b.rgb.r, b.rgb.g, b.rgb.b);
  const total = a.pixelCount + b.pixelCount;
  const wa = total > 0 ? a.pixelCount / total : 0.5;
  const wb = total > 0 ? b.pixelCount / total : 0.5;
  return {
    l: la.l * wa + lb.l * wb,
    a: la.a * wa + lb.a * wb,
    b: la.b * wa + lb.b * wb,
  };
}

/** Формула дисперсии при объединении двух выборок (в квадратах ΔE). */
function mergedVariance(a: PaletteColor, b: PaletteColor): number {
  const total = a.pixelCount + b.pixelCount;
  if (total <= 0) return 0;
  const wa = a.pixelCount / total;
  const wb = b.pixelCount / total;
  const d = deltaE(
    rgbToLab(a.rgb.r, a.rgb.g, a.rgb.b),
    rgbToLab(b.rgb.r, b.rgb.g, b.rgb.b),
  );
  return wa * a.variance + wb * b.variance + wa * wb * d * d;
}

function rebuildMap(colorMap: Int16Array, remap: Int32Array): Int16Array {
  const next = new Int16Array(colorMap.length);
  for (let i = 0; i < colorMap.length; i++) {
    const value = colorMap[i];
    next[i] = value < 0 ? -1 : remap[value];
  }
  return next;
}

/** Пересчитывает pixelCount каждого цвета строго по карте цветов (источник истины — пиксели). */
function recountByMap(palette: PaletteColor[], colorMap: Int16Array): PaletteColor[] {
  const counts = new Int32Array(palette.length);
  for (let i = 0; i < colorMap.length; i++) {
    const value = colorMap[i];
    if (value >= 0 && value < palette.length) counts[value] += 1;
  }
  return palette.map((color, index) => ({ ...color, pixelCount: counts[index] }));
}

/**
 * Пересчитывает pixelCount каждого цвета строго по карте цветов и
 * обновляет доли (%) и площади (см²/м²) через метрики палитры.
 * Используется после подавления шума, когда карта цветов меняется.
 */
export function recountPaletteFromColorMap(
  palette: PaletteColor[],
  colorMap: Int16Array,
  metrics: PaletteMetrics,
): PaletteColor[] {
  return applyMetrics(recountByMap(palette, colorMap), metrics);
}

/* ------------------------------------------------------------------ */
/*  Подавление шума краёв (despeckle)                                  */
/* ------------------------------------------------------------------ */

/** Смещения 4-связных соседей: вправо, вниз, влево, вверх. */
const NEIGHBOR_OFFSETS: readonly [number, number][] = [
  [1, 0],
  [0, 1],
  [-1, 0],
  [0, -1],
];

/**
 * Подавляет мелкие изолированные пятна (шум сжатия JPG на границах цветов).
 *
 * Связные области одного цвета (4-связность) внутри маски ковра площадью
 * меньше `minSpecklePx` пикселей заменяются цветом доминирующего соседа
 * (наиболее частый цвет среди пикселей за пределами области, но внутри
 * `rugMask === 1`). Пятна без «чужого» соседа не изменяются.
 *
 * Чистая функция: входные буферы не изменяются, возвращается новая карта.
 *
 * @param colorMap  Карта цветов (−1 — фон), длина width * height.
 * @param rugMask   Маска ковра (1 — ковёр) или null (считаем всё поле).
 * @param width     Ширина рабочего изображения, px.
 * @param height    Высота рабочего изображения, px.
 * @param minSpecklePx  Порог площади пятна, px (≤ 1 — подавление выключено).
 */
export function despeckleColorMap(
  colorMap: Int16Array,
  rugMask: Uint8Array | null,
  width: number,
  height: number,
  minSpecklePx: number,
): Int16Array {
  const total = width * height;
  const result = new Int16Array(colorMap);
  if (minSpecklePx <= 1 || width <= 0 || height <= 0 || colorMap.length !== total) {
    return result;
  }

  const mask = rugMask && rugMask.length === total ? rugMask : null;
  const visited = new Uint8Array(total);
  const component: number[] = [];
  const stack: number[] = [];
  const neighborCounts = new Map<number, number>();

  for (let start = 0; start < total; start++) {
    if (visited[start]) continue;
    if (mask && mask[start] !== 1) {
      visited[start] = 1;
      continue;
    }
    const colorId = colorMap[start];
    if (colorId < 0) {
      visited[start] = 1;
      continue;
    }

    /* 1. Сборка связной области одного цвета (4-связность). */
    component.length = 0;
    stack.length = 0;
    stack.push(start);
    visited[start] = 1;
    while (stack.length > 0) {
      const p = stack.pop() as number;
      component.push(p);
      const x = p % width;
      const y = (p - x) / width;
      for (const [dx, dy] of NEIGHBOR_OFFSETS) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const np = ny * width + nx;
        if (visited[np]) continue;
        if (mask && mask[np] !== 1) continue;
        if (colorMap[np] !== colorId) continue;
        visited[np] = 1;
        stack.push(np);
      }
    }

    /* 2. Область крупнее порога — не шум, оставляем как есть. */
    if (component.length >= minSpecklePx) continue;

    /* 3. Доминирующий цвет среди соседей вне области (по исходной карте). */
    neighborCounts.clear();
    for (const p of component) {
      const x = p % width;
      const y = (p - x) / width;
      for (const [dx, dy] of NEIGHBOR_OFFSETS) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const np = ny * width + nx;
        if (mask && mask[np] !== 1) continue;
        const neighborColor = colorMap[np];
        if (neighborColor < 0 || neighborColor === colorId) continue;
        neighborCounts.set(neighborColor, (neighborCounts.get(neighborColor) ?? 0) + 1);
      }
    }
    if (neighborCounts.size === 0) continue;

    let dominant = -1;
    let dominantCount = -1;
    for (const [color, count] of neighborCounts) {
      if (count > dominantCount) {
        dominant = color;
        dominantCount = count;
      }
    }
    if (dominant < 0) continue;

    /* 4. Заменяем пиксели пятна на доминирующий соседний цвет. */
    for (const p of component) {
      result[p] = dominant;
    }
  }

  return result;
}

/* ------------------------------------------------------------------ */
/*  Сглаживание переходов градиента (мажоритарный фильтр 3×3)          */
/* ------------------------------------------------------------------ */

/** Максимум итераций сглаживания переходов. */
export const MAX_SMOOTH_PASSES = 5;

/**
 * Итеративный мажоритарный фильтр 3×3 для сглаживания переходов градиента
 * («лесенки» квантизации и шума сжатия на границах цветов).
 *
 * Голосуют только ячейки 3×3 внутри маски ковра (`rugMask === 1`) с цветом
 * `>= 0`; фон `-1` и область вне маски никогда не меняются. Если доминирующий
 * цвет среди 9 ячеек набирает `>= 5` голосов, пиксель выравнивается под него,
 * иначе остаётся прежним. Процедура повторяется `passes` раз (0–5):
 * 0 — сглаживание выключено.
 *
 * Чистая функция: входная карта не изменяется, возвращается новая.
 *
 * @param colorMap  Карта цветов (−1 — фон), длина width * height.
 * @param rugMask   Маска ковра (1 — ковёр) или null (считаем всё поле).
 * @param width     Ширина рабочего изображения, px.
 * @param height    Высота рабочего изображения, px.
 * @param passes    Число итераций, 0–5.
 */
export function smoothColorTransitions(
  colorMap: Int16Array,
  rugMask: Uint8Array | null,
  width: number,
  height: number,
  passes: number,
): Int16Array {
  const total = width * height;
  let current = new Int16Array(colorMap);
  const clampedPasses = Math.min(MAX_SMOOTH_PASSES, Math.max(0, Math.floor(passes)));
  if (clampedPasses === 0 || width <= 0 || height <= 0 || colorMap.length !== total) {
    return current;
  }

  const mask = rugMask && rugMask.length === total ? rugMask : null;
  const votes = new Map<number, number>();

  for (let pass = 0; pass < clampedPasses; pass++) {
    const next = new Int16Array(current);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const p = y * width + x;
        if (mask && mask[p] !== 1) continue;
        if (current[p] < 0) continue; // фон не трогаем

        /* 1. Подсчёт голосов по ячейкам 3×3 (только маска и не-фон). */
        votes.clear();
        for (let dy = -1; dy <= 1; dy++) {
          const ny = y + dy;
          if (ny < 0 || ny >= height) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const nx = x + dx;
            if (nx < 0 || nx >= width) continue;
            const np = ny * width + nx;
            if (mask && mask[np] !== 1) continue;
            const value = current[np];
            if (value < 0) continue;
            votes.set(value, (votes.get(value) ?? 0) + 1);
          }
        }

        /* 2. Доминирующий цвет: строго большинство (>= 5 из 9 ячеек). */
        let dominant = -1;
        let dominantCount = 0;
        for (const [value, count] of votes) {
          if (count > dominantCount) {
            dominant = value;
            dominantCount = count;
          }
        }
        if (dominant < 0 || dominantCount < 5) continue;

        /* 3. Выравнивание пикселя под доминирующий цвет. */
        if (next[p] !== dominant) next[p] = dominant;
      }
    }
    current = next;
  }

  return current;
}

/**
 * Автоматически объединяет пары цветов с разницей меньше deltaEThreshold.
 * Закреплённые (locked) цвета не участвуют в автослиянии.
 */
export function mergeSimilarColors(
  palette: PaletteColor[],
  colorMap: Int16Array,
  deltaEThreshold: number,
  metrics: PaletteMetrics,
): PaletteUpdate {
  if (deltaEThreshold <= 0 || palette.length < 2) {
    return { palette, colorMap };
  }

  const labs = palette.map((c) => rgbToLab(c.rgb.r, c.rgb.g, c.rgb.b));
  const parent = new Int32Array(palette.length);
  for (let i = 0; i < parent.length; i++) parent[i] = i;

  let merged = false;
  for (let i = 0; i < palette.length; i++) {
    for (let j = i + 1; j < palette.length; j++) {
      if (palette[i].locked || palette[j].locked) continue;
      if (deltaE(labs[i], labs[j]) < deltaEThreshold) {
        const rootA = findRoot(parent, i);
        const rootB = findRoot(parent, j);
        if (rootA !== rootB) {
          parent[Math.max(rootA, rootB)] = Math.min(rootA, rootB);
          merged = true;
        }
      }
    }
  }

  if (!merged) {
    return { palette, colorMap };
  }

  const groups = new Map<number, number[]>();
  for (let i = 0; i < palette.length; i++) {
    const root = findRoot(parent, i);
    const members = groups.get(root);
    if (members) members.push(i);
    else groups.set(root, [i]);
  }

  const remap = new Int32Array(palette.length).fill(-1);
  const nextPalette: PaletteColor[] = [];
  const roots = [...groups.keys()].sort((a, b) => a - b);

  for (const root of roots) {
    const members = groups.get(root) ?? [];
    let total = 0;
    let sumL = 0;
    let sumA = 0;
    let sumB = 0;
    let within = 0;
    let locked = false;
    for (const index of members) {
      const color = palette[index];
      total += color.pixelCount;
      sumL += labs[index].l * color.pixelCount;
      sumA += labs[index].a * color.pixelCount;
      sumB += labs[index].b * color.pixelCount;
      within += color.variance * color.pixelCount;
      locked = locked || color.locked;
    }

    const mean: Lab =
      total > 0
        ? { l: sumL / total, a: sumA / total, b: sumB / total }
        : { l: labs[members[0]].l, a: labs[members[0]].a, b: labs[members[0]].b };

    let between = 0;
    for (const index of members) {
      const weight = total > 0 ? palette[index].pixelCount / total : 1 / members.length;
      between += weight * deltaESquared(labs[index], mean);
    }

    const rgb = labToRgb(mean);
    const color = makeColor(rgb, total, total > 0 ? within / total + between : 0, locked);
    for (const index of members) remap[index] = nextPalette.length;
    nextPalette.push(color);
  }

  const nextMap = rebuildMap(colorMap, remap);
  return {
    palette: applyMetrics(recountByMap(nextPalette, nextMap), metrics),
    colorMap: nextMap,
  };
}

/** Ручное объединение одного цвета с другим (source поглощается target). */
export function mergeTwoColors(
  palette: PaletteColor[],
  colorMap: Int16Array,
  sourceId: number,
  targetId: number,
  metrics: PaletteMetrics,
): PaletteUpdate {
  if (sourceId === targetId || sourceId < 0 || targetId < 0) {
    return { palette: applyMetrics(palette, metrics), colorMap };
  }
  if (sourceId >= palette.length || targetId >= palette.length) {
    return { palette: applyMetrics(palette, metrics), colorMap };
  }

  const source = palette[sourceId];
  const target = palette[targetId];
  const total = source.pixelCount + target.pixelCount;
  const variance = mergedVariance(source, target);
  const rgb = labToRgb(weightedLab(source, target));

  const mergedIndex = targetId > sourceId ? targetId - 1 : targetId;
  const nextPalette: PaletteColor[] = [];
  const remap = new Int32Array(palette.length).fill(-1);

  for (let i = 0; i < palette.length; i++) {
    if (i === sourceId) {
      remap[i] = mergedIndex;
      continue;
    }
    if (i === targetId) {
      remap[i] = mergedIndex;
      nextPalette.push(makeColor(rgb, total, variance, target.locked || source.locked));
      continue;
    }
    remap[i] = i > sourceId ? i - 1 : i;
    nextPalette.push(palette[i]);
  }

  const nextMap = rebuildMap(colorMap, remap);
  return {
    palette: applyMetrics(recountByMap(nextPalette, nextMap), metrics),
    colorMap: nextMap,
  };
}

/** Удаляет цвет из палитры и переназначает его пиксели на ближайший оставшийся цвет в Lab. */
export function removeColorAndReassign(
  palette: PaletteColor[],
  colorMap: Int16Array,
  colorId: number,
  metrics: PaletteMetrics,
): PaletteUpdate {
  if (palette.length < 2 || colorId < 0 || colorId >= palette.length) {
    return { palette: applyMetrics(palette, metrics), colorMap };
  }

  const removed = palette[colorId];
  const removedLab = rgbToLab(removed.rgb.r, removed.rgb.g, removed.rgb.b);
  let targetId = -1;
  let bestDist = Number.POSITIVE_INFINITY;
  for (let i = 0; i < palette.length; i++) {
    if (i === colorId) continue;
    const candidate = palette[i];
    const dist = deltaE(removedLab, rgbToLab(candidate.rgb.r, candidate.rgb.g, candidate.rgb.b));
    if (dist < bestDist) {
      bestDist = dist;
      targetId = i;
    }
  }

  const remap = new Int32Array(palette.length).fill(-1);
  const nextPalette: PaletteColor[] = [];
  for (let i = 0; i < palette.length; i++) {
    if (i === colorId) {
      remap[i] = targetId > colorId ? targetId - 1 : targetId;
      continue;
    }
    remap[i] = nextPalette.length;
    nextPalette.push(palette[i]);
  }

  const nextMap = new Int16Array(colorMap.length);
  for (let i = 0; i < colorMap.length; i++) {
    const value = colorMap[i];
    nextMap[i] = value < 0 ? -1 : remap[value];
  }

  return { palette: applyMetrics(recountByMap(nextPalette, nextMap), metrics), colorMap: nextMap };
}

/**
 * Расщепляет указанный кластер (или самый неоднородный — градиентный участок)
 * на два промежуточных оттенка по оси наибольшей цветовой дисперсии.
 */
export function splitGradientCluster(
  palette: PaletteColor[],
  colorMap: Int16Array,
  colorId: number | null,
  context: ColorToolContext,
): PaletteUpdate {
  if (palette.length < 1) {
    return { palette: applyMetrics(palette, context.metrics), colorMap };
  }

  let targetId: number;
  if (colorId !== null && colorId >= 0 && colorId < palette.length) {
    targetId = colorId;
  } else {
    targetId = -1;
    let bestVariance = -1;
    for (let i = 0; i < palette.length; i++) {
      if (palette[i].pixelCount < 2) continue;
      if (palette[i].variance > bestVariance) {
        bestVariance = palette[i].variance;
        targetId = i;
      }
    }
    if (targetId < 0) {
      return { palette, colorMap };
    }
  }

  // Собираем пиксели кластера.
  const pixels: number[] = [];
  for (let i = 0; i < colorMap.length; i++) {
    if (colorMap[i] === targetId) pixels.push(i);
  }
  if (pixels.length < 2) {
    return { palette: applyMetrics(palette, context.metrics), colorMap };
  }

  const data = context.imageData.data;
  const labs = new Float32Array(pixels.length * 3);
  for (let p = 0; p < pixels.length; p++) {
    writeLab(data, pixels[p], labs, p * 3);
  }

  // Ось наибольшей дисперсии (l*, a* или b*).
  const variances = [0, 0, 0];
  for (const axis of [0, 1, 2]) {
    let sum = 0;
    for (let p = 0; p < pixels.length; p++) sum += labs[p * 3 + axis];
    const mean = sum / pixels.length;
    let acc = 0;
    for (let p = 0; p < pixels.length; p++) {
      const diff = labs[p * 3 + axis] - mean;
      acc += diff * diff;
    }
    variances[axis] = acc / pixels.length;
  }
  let axis = 0;
  if (variances[1] > variances[axis]) axis = 1;
  if (variances[2] > variances[axis]) axis = 2;
  if (variances[axis] <= 0) {
    return { palette: applyMetrics(palette, context.metrics), colorMap };
  }

  // Разрез по медиане выбранной оси.
  const projections = new Float64Array(pixels.length);
  for (let p = 0; p < pixels.length; p++) projections[p] = labs[p * 3 + axis];
  const sortedProjections = Float64Array.from(projections).sort();
  const median = sortedProjections[Math.floor(sortedProjections.length / 2)];

  const sums = [
    new Float64Array(3),
    new Float64Array(3),
  ];
  const rgbSums = [
    new Float64Array(3),
    new Float64Array(3),
  ];
  const counts = [0, 0];
  const sqSums = [0, 0];

  for (let p = 0; p < pixels.length; p++) {
    const side = projections[p] < median ? 0 : 1;
    counts[side] += 1;
    for (let c = 0; c < 3; c++) sums[side][c] += labs[p * 3 + c];
    const pixel = pixels[p] * 4;
    rgbSums[side][0] += data[pixel];
    rgbSums[side][1] += data[pixel + 1];
    rgbSums[side][2] += data[pixel + 2];
  }
  if (counts[0] === 0 || counts[1] === 0) {
    return { palette: applyMetrics(palette, context.metrics), colorMap };
  }
  for (const side of [0, 1]) {
    const meanLab: Lab = {
      l: sums[side][0] / counts[side],
      a: sums[side][1] / counts[side],
      b: sums[side][2] / counts[side],
    };
    for (let p = 0; p < pixels.length; p++) {
      const belongs = projections[p] < median ? 0 : 1;
      if (belongs !== side) continue;
      const dl = labs[p * 3] - meanLab.l;
      const da = labs[p * 3 + 1] - meanLab.a;
      const db = labs[p * 3 + 2] - meanLab.b;
      sqSums[side] += dl * dl + da * da + db * db;
    }
  }

  const parentColor = palette[targetId];
  const colorA = makeColor(
    {
      r: Math.round(rgbSums[0][0] / counts[0]),
      g: Math.round(rgbSums[0][1] / counts[0]),
      b: Math.round(rgbSums[0][2] / counts[0]),
    },
    counts[0],
    sqSums[0] / counts[0],
    parentColor.locked,
  );
  const colorB = makeColor(
    {
      r: Math.round(rgbSums[1][0] / counts[1]),
      g: Math.round(rgbSums[1][1] / counts[1]),
      b: Math.round(rgbSums[1][2] / counts[1]),
    },
    counts[1],
    sqSums[1] / counts[1],
    parentColor.locked,
  );

  const nextPalette: PaletteColor[] = [
    ...palette.slice(0, targetId),
    colorA,
    colorB,
    ...palette.slice(targetId + 1),
  ];

  const nextMap = new Int16Array(colorMap.length).fill(-1);
  for (let i = 0; i < colorMap.length; i++) {
    const value = colorMap[i];
    if (value < 0) continue;
    if (value < targetId) nextMap[i] = value;
    else if (value > targetId) nextMap[i] = value + 1;
  }
  for (let p = 0; p < pixels.length; p++) {
    nextMap[pixels[p]] = projections[p] < median ? targetId : targetId + 1;
  }

  return { palette: applyMetrics(nextPalette, context.metrics), colorMap: nextMap };
}

/**
 * Добавляет новый оттенок (например, взятый пипеткой) как закреплённый цвет
 * и перераспределяет ближайшие пиксели маски.
 */
export function addColorFromSample(
  sampleRgb: Rgb,
  palette: PaletteColor[],
  colorMap: Int16Array,
  context: ColorToolContext,
): PaletteUpdate {
  const { imageData, metrics } = context;
  const data = imageData.data;
  const newLab = rgbToLab(sampleRgb.r, sampleRgb.g, sampleRgb.b);
  const centerLabs = palette.map((c) => rgbToLab(c.rgb.r, c.rgb.g, c.rgb.b));
  const centerCount = centerLabs.length;
  const lab = new Float32Array(3);
  const counts = new Float64Array(centerCount + 1);
  let newColorCount = 0;
  let newSumSq = 0;

  const nextMap = new Int16Array(colorMap.length);
  for (let i = 0; i < colorMap.length; i++) {
    const value = colorMap[i];
    if (value < 0) {
      nextMap[i] = -1;
      continue;
    }
    writeLab(data, i, lab, 0);
    let best = centerCount; // новый цвет
    let bestDist = labDistSquared(lab, newLab);
    for (let c = 0; c < centerCount; c++) {
      const dist = labDistSquared(lab, centerLabs[c]);
      if (dist < bestDist) {
        bestDist = dist;
        best = c;
      }
    }
    nextMap[i] = best;
    counts[best] += 1;
    if (best === centerCount) {
      newColorCount += 1;
      newSumSq += bestDist;
    }
  }

  if (newColorCount === 0) {
    // Оттенок дублирует существующий цвет — палитра не меняется.
    return { palette: applyMetrics(palette, metrics), colorMap };
  }

  const added = makeColor(sampleRgb, newColorCount, newSumSq / newColorCount, true);
  const nextPalette = [
    ...palette.map((color, index) => ({ ...color, pixelCount: Number(counts[index]) })),
    added,
  ];

  return { palette: applyMetrics(nextPalette, metrics), colorMap: nextMap };
}
