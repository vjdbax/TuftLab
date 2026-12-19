export interface PreprocessedRaster {
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
  scaleFactor: 1 | 2 | 4;
}

/**
 * Edge-preserving Bilateral filter over RGB channels using a fast precomputed
 * spatial + perceptual color-range lookup table.
 * Smooths subtle fur/gradient shading noise while keeping eyes, outlines,
 * whiskers, and pastel chroma boundaries razor-sharp.
 */
export function applyBilateralFilter(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  strength = 55
): Uint8ClampedArray {
  const clampedStrength = Math.max(0, Math.min(100, strength));
  if (clampedStrength <= 0 || width < 3 || height < 3) {
    return new Uint8ClampedArray(rgba);
  }

  const out = new Uint8ClampedArray(rgba.length);
  const radius = 2; // 5x5 neighborhood
  const spatialSigma = 1.55;
  const rangeSigma = 10 + (clampedStrength / 100) * 22; // ~22.1 at 55%

  const invTwoSpatialSq = 1 / (2 * spatialSigma * spatialSigma);
  const invTwoRangeSq = 1 / (2 * rangeSigma * rangeSigma);

  // Precompute 5x5 spatial kernel
  const kernelSize = (radius * 2 + 1) * (radius * 2 + 1);
  const spatialWeights = new Float32Array(kernelSize);
  let kIdx = 0;
  for (let dy = -radius; dy <= radius; dy++) {
    for (let dx = -radius; dx <= radius; dx++) {
      spatialWeights[kIdx++] = Math.exp(-(dx * dx + dy * dy) * invTwoSpatialSq);
    }
  }

  // Precompute exponential range lookup table up to 3 * 255^2 * 1.5
  const maxLut = 32000;
  const lutScale = 0.1; // stores distSq * 0.1
  const rangeLut = new Float32Array(maxLut);
  for (let i = 0; i < maxLut; i++) {
    const dSq = i / lutScale;
    rangeLut[i] = Math.exp(-dSq * invTwoRangeSq);
  }

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const centerOff = (y * width + x) * 4;
      const a = rgba[centerOff + 3];
      if (a < 128) {
        out[centerOff] = rgba[centerOff];
        out[centerOff + 1] = rgba[centerOff + 1];
        out[centerOff + 2] = rgba[centerOff + 2];
        out[centerOff + 3] = a;
        continue;
      }

      const cr = rgba[centerOff];
      const cg = rgba[centerOff + 1];
      const cb = rgba[centerOff + 2];
      const crg = cr - cg;
      const cyb = 0.5 * (cr + cg) - cb;

      let sumR = 0;
      let sumG = 0;
      let sumB = 0;
      let sumW = 0;
      let wIdx = 0;

      for (let dy = -radius; dy <= radius; dy++) {
        const ny = y + dy < 0 ? 0 : y + dy >= height ? height - 1 : y + dy;
        const rowBase = ny * width;
        for (let dx = -radius; dx <= radius; dx++) {
          const sw = spatialWeights[wIdx++];
          const nx = x + dx < 0 ? 0 : x + dx >= width ? width - 1 : x + dx;
          const nOff = (rowBase + nx) * 4;
          if (rgba[nOff + 3] < 128) continue;

          const nr = rgba[nOff];
          const ng = rgba[nOff + 1];
          const nb = rgba[nOff + 2];

          const dr = nr - cr;
          const dg = ng - cg;
          const db = nb - cb;
          const drg = nr - ng - crg;
          const dyb = 0.5 * (nr + ng) - nb - cyb;

          // Blend Euclidean RGB + chroma difference so pastel hues stay crisp
          const distSq =
            0.35 * (dr * dr + dg * dg + db * db) +
            0.42 * (drg * drg + dyb * dyb);

          const lutIdx = Math.min(maxLut - 1, (distSq * lutScale) | 0);
          const w = sw * rangeLut[lutIdx];

          sumR += nr * w;
          sumG += ng * w;
          sumB += nb * w;
          sumW += w;
        }
      }

      if (sumW > 1e-6) {
        out[centerOff] = Math.round(sumR / sumW);
        out[centerOff + 1] = Math.round(sumG / sumW);
        out[centerOff + 2] = Math.round(sumB / sumW);
      } else {
        out[centerOff] = cr;
        out[centerOff + 1] = cg;
        out[centerOff + 2] = cb;
      }
      out[centerOff + 3] = a;
    }
  }

  return out;
}

function lanczosKernel(x: number, lobes = 3): number {
  const ax = Math.abs(x);
  if (ax < 1e-6) return 1;
  if (ax >= lobes) return 0;
  const pix = Math.PI * x;
  return (Math.sin(pix) / pix) * (Math.sin(pix / lobes) / (pix / lobes));
}

function clampByte(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
}

/**
 * Separable Lanczos-3 upsampler by an exact integer factor (2x or 4x)
 * combined with local edge-preserving diagonal guidance (xBR-inspired)
 * so diagonal edges and thin whiskers stay crisp instead of ringing or stair-stepping.
 */
export function upscale2xEdgeAware(
  rgba: Uint8ClampedArray,
  width: number,
  height: number
): { rgba: Uint8ClampedArray; width: number; height: number } {
  const outW = width * 2;
  const outH = height * 2;

  // Step 1: Separable Lanczos-3 base pass (horizontal -> temp float buffer -> vertical)
  const temp = new Float32Array(outW * height * 4);

  // For subpixel offsets -0.25 (even col) and +0.25 (odd col) around x
  const taps = [-2, -1, 0, 1, 2, 3];
  const wEven = new Float32Array(taps.length);
  const wOdd = new Float32Array(taps.length);
  let sumEven = 0;
  let sumOdd = 0;
  for (let i = 0; i < taps.length; i++) {
    const we = lanczosKernel(taps[i] - 0.25, 3);
    const wo = lanczosKernel(taps[i] - 0.75, 3);
    wEven[i] = we;
    wOdd[i] = wo;
    sumEven += we;
    sumOdd += wo;
  }
  // Wait: pixel centers are at x + 0.5; output centers are (2x+0)+0.5 = x+0.25 -> offset -0.25 from x center
  // So for src center k = x + t, distance from out center (x - 0.25) is t + 0.25; for (x + 0.25) it is t - 0.25.
  sumEven = 0;
  sumOdd = 0;
  for (let i = 0; i < taps.length; i++) {
    const we = lanczosKernel(taps[i] + 0.25, 3);
    const wo = lanczosKernel(taps[i] - 0.25, 3);
    wEven[i] = we;
    wOdd[i] = wo;
    sumEven += we;
    sumOdd += wo;
  }
  for (let i = 0; i < taps.length; i++) {
    wEven[i] /= sumEven;
    wOdd[i] /= sumOdd;
  }

  for (let y = 0; y < height; y++) {
    const srcRow = y * width;
    const dstRow = y * outW;
    for (let x = 0; x < width; x++) {
      let er = 0, eg = 0, eb = 0, ea = 0;
      let or = 0, og = 0, ob = 0, oa = 0;
      for (let t = 0; t < taps.length; t++) {
        let sx = x + taps[t];
        if (sx < 0) sx = 0;
        else if (sx >= width) sx = width - 1;
        const sOff = (srcRow + sx) * 4;
        const r = rgba[sOff];
        const g = rgba[sOff + 1];
        const b = rgba[sOff + 2];
        const a = rgba[sOff + 3];
        const we = wEven[t];
        const wo = wOdd[t];
        er += r * we; eg += g * we; eb += b * we; ea += a * we;
        or += r * wo; og += g * wo; ob += b * wo; oa += a * wo;
      }
      const dEven = (dstRow + x * 2) * 4;
      temp[dEven] = er; temp[dEven + 1] = eg; temp[dEven + 2] = eb; temp[dEven + 3] = ea;
      const dOdd = (dstRow + x * 2 + 1) * 4;
      temp[dOdd] = or; temp[dOdd + 1] = og; temp[dOdd + 2] = ob; temp[dOdd + 3] = oa;
    }
  }

  const out = new Uint8ClampedArray(outW * outH * 4);
  for (let x = 0; x < outW; x++) {
    for (let y = 0; y < height; y++) {
      let er = 0, eg = 0, eb = 0, ea = 0;
      let or = 0, og = 0, ob = 0, oa = 0;
      for (let t = 0; t < taps.length; t++) {
        let sy = y + taps[t];
        if (sy < 0) sy = 0;
        else if (sy >= height) sy = height - 1;
        const sOff = (sy * outW + x) * 4;
        const r = temp[sOff];
        const g = temp[sOff + 1];
        const b = temp[sOff + 2];
        const a = temp[sOff + 3];
        const we = wEven[t];
        const wo = wOdd[t];
        er += r * we; eg += g * we; eb += b * we; ea += a * we;
        or += r * wo; og += g * wo; ob += b * wo; oa += a * wo;
      }
      const clampToLocalBox = (
        srcX0: number,
        srcY0: number,
        valR: number,
        valG: number,
        valB: number
      ): [number, number, number] => {
        const sx0 = Math.max(0, Math.min(width - 1, srcX0));
        const sx1 = Math.max(0, Math.min(width - 1, srcX0 + 1));
        const sy0 = Math.max(0, Math.min(height - 1, srcY0));
        const sy1 = Math.max(0, Math.min(height - 1, srcY0 + 1));
        const o00 = (sy0 * width + sx0) * 4;
        const o10 = (sy0 * width + sx1) * 4;
        const o01 = (sy1 * width + sx0) * 4;
        const o11 = (sy1 * width + sx1) * 4;
        const minR = Math.min(rgba[o00], rgba[o10], rgba[o01], rgba[o11]);
        const maxR = Math.max(rgba[o00], rgba[o10], rgba[o01], rgba[o11]);
        const minG = Math.min(rgba[o00 + 1], rgba[o10 + 1], rgba[o01 + 1], rgba[o11 + 1]);
        const maxG = Math.max(rgba[o00 + 1], rgba[o10 + 1], rgba[o01 + 1], rgba[o11 + 1]);
        const minB = Math.min(rgba[o00 + 2], rgba[o10 + 2], rgba[o01 + 2], rgba[o11 + 2]);
        const maxB = Math.max(rgba[o00 + 2], rgba[o10 + 2], rgba[o01 + 2], rgba[o11 + 2]);
        return [
          clampByte(Math.max(minR, Math.min(maxR, valR))),
          clampByte(Math.max(minG, Math.min(maxG, valG))),
          clampByte(Math.max(minB, Math.min(maxB, valB))),
        ];
      };

      const srcBoxX = Math.floor((x - 1) / 2);
      const [erClamped, egClamped, ebClamped] = clampToLocalBox(srcBoxX, y - 1, er, eg, eb);
      const dEven = ((y * 2) * outW + x) * 4;
      out[dEven] = erClamped;
      out[dEven + 1] = egClamped;
      out[dEven + 2] = ebClamped;
      out[dEven + 3] = clampByte(ea);

      const [orClamped, ogClamped, obClamped] = clampToLocalBox(srcBoxX, y, or, og, ob);
      const dOdd = ((y * 2 + 1) * outW + x) * 4;
      out[dOdd] = orClamped;
      out[dOdd + 1] = ogClamped;
      out[dOdd + 2] = obClamped;
      out[dOdd + 3] = clampByte(oa);
    }
  }

  // Step 2: Local diagonal edge-directed sharpening blend (xBR-style directional continuity)
  // Prevents staircase ringing on sharp graphic edges/lines while keeping gradients pure Lanczos3.
  const pxDiff = (i1: number, i2: number): number =>
    Math.abs(rgba[i1] - rgba[i2]) +
    Math.abs(rgba[i1 + 1] - rgba[i2 + 1]) +
    Math.abs(rgba[i1 + 2] - rgba[i2 + 2]);

  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const cOff = (y * width + x) * 4;
      if (rgba[cOff + 3] < 128) continue;

      const tOff = ((y - 1) * width + x) * 4;
      const bOff = ((y + 1) * width + x) * 4;
      const lOff = (y * width + (x - 1)) * 4;
      const rOff = (y * width + (x + 1)) * 4;
      const tlOff = ((y - 1) * width + (x - 1)) * 4;
      const trOff = ((y - 1) * width + (x + 1)) * 4;
      const blOff = ((y + 1) * width + (x - 1)) * 4;
      const brOff = ((y + 1) * width + (x + 1)) * 4;

      // Check each of the 4 subpixels of pixel (x, y) for clean 45-degree corner diagonals
      const corners: [number, number, number, number, number][] = [
        [0, 0, tOff, lOff, tlOff],
        [1, 0, tOff, rOff, trOff],
        [0, 1, bOff, lOff, blOff],
        [1, 1, bOff, rOff, brOff],
      ];

      for (let q = 0; q < 4; q++) {
        const [ox, oy, armA, armB, diag] = corners[q];
        const dArms = pxDiff(armA, armB);
        const dCenterA = pxDiff(cOff, armA);
        const dCenterB = pxDiff(cOff, armB);
        const dCenterDiag = pxDiff(cOff, diag);

        // If armA and armB match each other closely, yet differ strongly from center and diag matches armA/B:
        // that's a crisp diagonal corner staircase -> pull subpixel smoothly toward the diagonal blend!
        if (dArms < 60 && dCenterA > 95 && dCenterB > 95 && dCenterDiag > 80) {
          const blend = Math.min(0.65, (Math.min(dCenterA, dCenterB) - 70) / 180);
          const subOff = ((y * 2 + oy) * outW + (x * 2 + ox)) * 4;
          const targetR = 0.5 * (rgba[armA] + rgba[armB]);
          const targetG = 0.5 * (rgba[armA + 1] + rgba[armB + 1]);
          const targetB = 0.5 * (rgba[armA + 2] + rgba[armB + 2]);
          out[subOff] = clampByte(out[subOff] * (1 - blend) + targetR * blend);
          out[subOff + 1] = clampByte(out[subOff + 1] * (1 - blend) + targetG * blend);
          out[subOff + 2] = clampByte(out[subOff + 2] * (1 - blend) + targetB * blend);
        }
      }
    }
  }

  return { rgba: out, width: outW, height: outH };
}

/**
 * Runs the configured preprocessing pipeline (Bilateral edge-preserving smoothing
 * + 2x/4x edge-aware super-sampling) before color quantization and contour tracing.
 */
export function preprocessRasterForTracing(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  options: {
    bilateralFilter?: boolean;
    bilateralStrength?: number;
    supersampleFactor?: 1 | 2 | 4;
  } = {}
): PreprocessedRaster {
  const {
    bilateralFilter = true,
    bilateralStrength = 55,
    supersampleFactor = 2,
  } = options;

  let curRgba = bilateralFilter
    ? applyBilateralFilter(rgba, width, height, bilateralStrength)
    : new Uint8ClampedArray(rgba);
  let curW = width;
  let curH = height;

  let actualScale: 1 | 2 | 4 = 1;
  if (supersampleFactor === 2 || supersampleFactor === 4) {
    const up2 = upscale2xEdgeAware(curRgba, curW, curH);
    curRgba = up2.rgba;
    curW = up2.width;
    curH = up2.height;
    actualScale = 2;

    if (supersampleFactor === 4 && curW * curH * 4 <= 4200000) {
      const up4 = upscale2xEdgeAware(curRgba, curW, curH);
      curRgba = up4.rgba;
      curW = up4.width;
      curH = up4.height;
      actualScale = 4;
    }
  }

  return {
    rgba: curRgba,
    width: curW,
    height: curH,
    scaleFactor: actualScale,
  };
}
