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
}

/** Минимум пикселей акцентного бина в зоне детализации (компактный островок). */
const ACCENT_MIN_DETAIL_PIXELS = 3;

/** Нижняя граница доли акцентного бина в score выбора центроидов. */
const ACCENT_FRACTION_FLOOR = 0.02;

/**
 * Редкий цвет, сосредоточенный в зоне мелкой детализации (гербы, надписи): его не
 * отсекаем порогом значимости, чтобы он мог стать отдельным центроидом палитры.
 */
function isAccentBin(bin: ColorBin): boolean {
  return bin.detailCount >= ACCENT_MIN_DETAIL_PIXELS && bin.detailCount * 2 >= bin.count;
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
  totalPixels: number,
  grayscaleMode = false,
  highDetailMask: Uint8Array | null = null
): { bins: ColorBin[]; opaquePixels: number } {
  const binMap = new Map<
    number,
    { rSum: number; gSum: number; bSum: number; count: number; detailCount: number }
  >();
  let opaquePixels = 0;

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
  for (const b of binMap.values()) {
    bins.push({
      r: b.rSum / b.count,
      g: b.gSum / b.count,
      b: b.bSum / b.count,
      count: b.count,
      weight: Math.pow(b.count, 0.45),
      detailCount: b.detailCount,
    });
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
  const totalPixels = width * height;
  const { bins, opaquePixels } = extractColorBins(
    rgba,
    totalPixels,
    grayscaleMode,
    highDetailMask
  );
  if (bins.length <= 2 || opaquePixels === 0) return 2;

  // Allow delicate accents (e.g. pale cyan eye/tooth shading) down to 0.08% of opaque pixels
  // and compact accents inside high-detail zones (гербы, надписи) regardless of their size.
  const minSignificantPixels = Math.max(3, opaquePixels * 0.0008);
  const sigBins = bins.filter((b) => b.count >= minSignificantPixels || isAccentBin(b));
  const workBins = sigBins.length >= 2 ? sigBins : bins;

  let firstIdx = 0;
  for (let i = 1; i < workBins.length; i++) {
    if (workBins[i].count > workBins[firstIdx].count) firstIdx = i;
  }

  const centroids: RgbColor[] = [
    { r: workBins[firstIdx].r, g: workBins[firstIdx].g, b: workBins[firstIdx].b },
  ];
  const minDistSq = new Float64Array(workBins.length).fill(Infinity);

  const sens = Math.max(0, Math.min(100, globalColorSensitivity)) / 100;
  const stopDist = 28 - sens * 20; // ~27.5 at default 55 sensitivity
  const stopPerceptualDistSq = stopDist * stopDist;
  const maxAutoColors = 24;

  while (centroids.length < maxAutoColors) {
    const last = centroids[centroids.length - 1];
    let bestIdx = 0;
    let bestScore = -1;

    for (let i = 0; i < workBins.length; i++) {
      const d = perceptualColorDistSq(
        workBins[i].r,
        workBins[i].g,
        workBins[i].b,
        last.r,
        last.g,
        last.b,
        globalColorSensitivity
      );
      if (d < minDistSq[i]) minDistSq[i] = d;
      const rawFrac = workBins[i].count / opaquePixels;
      const frac = isAccentBin(workBins[i]) ? Math.max(rawFrac, ACCENT_FRACTION_FLOOR) : rawFrac;
      const score = minDistSq[i] * Math.pow(frac, 0.32);
      if (score > bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }

    if (minDistSq[bestIdx] < stopPerceptualDistSq) {
      break;
    }

    centroids.push({
      r: workBins[bestIdx].r,
      g: workBins[bestIdx].g,
      b: workBins[bestIdx].b,
    });
  }

  return Math.max(2, Math.min(maxAutoColors, centroids.length));
}

function buildColorCentroids(
  rgba: Uint8ClampedArray,
  totalPixels: number,
  k: number,
  globalColorSensitivity: number,
  grayscaleMode = false,
  highDetailMask: Uint8Array | null = null
): RgbColor[] {
  const { bins } = extractColorBins(rgba, totalPixels, grayscaleMode, highDetailMask);
  const accentWeightFloor = Math.pow(totalPixels * ACCENT_FRACTION_FLOOR, 0.45);
  if (bins.length === 0) return [{ r: 0, g: 0, b: 0 }];
  if (bins.length <= k) {
    return bins.map((b) => ({ r: b.r, g: b.g, b: b.b }));
  }

  let firstIdx = 0;
  for (let i = 1; i < bins.length; i++) {
    if (bins[i].count > bins[firstIdx].count) firstIdx = i;
  }

  const centroids: RgbColor[] = [
    { r: bins[firstIdx].r, g: bins[firstIdx].g, b: bins[firstIdx].b },
  ];
  const minDistSq = new Float64Array(bins.length).fill(Infinity);

  while (centroids.length < k) {
    const last = centroids[centroids.length - 1];
    let bestIdx = 0;
    let bestScore = -1;

    for (let i = 0; i < bins.length; i++) {
      const d = perceptualColorDistSq(
        bins[i].r,
        bins[i].g,
        bins[i].b,
        last.r,
        last.g,
        last.b,
        globalColorSensitivity
      );
      if (d < minDistSq[i]) minDistSq[i] = d;
      const weight = isAccentBin(bins[i])
        ? Math.max(bins[i].weight, accentWeightFloor)
        : bins[i].weight;
      const score = minDistSq[i] * weight;
      if (score > bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }

    if (bestScore <= 0) break;
    centroids.push({ r: bins[bestIdx].r, g: bins[bestIdx].g, b: bins[bestIdx].b });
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
        totalPixels,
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

  const { backgroundClusterIndex, outerBackgroundMask } = ignoreBackground
    ? computeOuterBackgroundMask(labels, width, height, centroids.length)
    : { backgroundClusterIndex: null, outerBackgroundMask: null };

  const pixelCounts = new Array<number>(centroids.length).fill(0);
  for (let i = 0; i < totalPixels; i++) {
    const l = labels[i];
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
    : centroids.map((c) => rgbToHex(c.r, c.g, c.b));

  return {
    width,
    height,
    palette,
    labels,
    backgroundClusterIndex,
    outerBackgroundMask,
    pixelCounts,
  };
}
