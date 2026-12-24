/**
 * TASK 012 — C-1 + C-2: очистка хвоста палитры и сохранение компактных акцентов.
 *
 * Фикстуры (§5 задания): A — плоская графика с краевыми смесями; B —
 * антиалиасинговая кайма между двумя крупными цветами; C — настоящие
 * компактные акценты (надпись, эмблема, зрачок 2×3, звезда/точка,
 * компактный контрастный элемент); D — текстура/крап в зоне детализации;
 * E — разделение близких реальных цветов; F — пользовательская палитра.
 *
 * Растры фикстур построены в координатах prep-раста (как в пайплайне:
 * supersample ×2), поэтому акценты «рабочего» размера 2×3 px и т.п.
 * отмечаются здесь удвоенными.
 */
import { describe, expect, it } from 'vitest';
import {
  estimateOptimalColorCount,
  quantizeImageData,
  rgbToHex,
  type QuantizedResult,
} from './quantize';

type RgbTuple = [number, number, number];

function makeImage(
  width: number,
  height: number,
  colorAt: (x: number, y: number) => RgbTuple | null
): Uint8ClampedArray {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const off = (y * width + x) * 4;
      const c = colorAt(x, y);
      if (!c) {
        data[off + 3] = 0;
        continue;
      }
      data[off] = c[0];
      data[off + 1] = c[1];
      data[off + 2] = c[2];
      data[off + 3] = 255;
    }
  }
  return data;
}

function mix(a: RgbTuple, b: RgbTuple, t: number): RgbTuple {
  return [
    Math.round(a[0] + (b[0] - a[0]) * t),
    Math.round(a[1] + (b[1] - a[1]) * t),
    Math.round(a[2] + (b[2] - a[2]) * t),
  ];
}

function hex(c: RgbTuple): string {
  return rgbToHex(c[0], c[1], c[2]);
}

function inRect(x: number, y: number, rx: number, ry: number, rw: number, rh: number): boolean {
  return x >= rx && x < rx + rw && y >= ry && y < ry + rh;
}

function makeMask(
  width: number,
  height: number,
  rects: { x: number; y: number; w: number; h: number }[]
): Uint8Array {
  const mask = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (rects.some((r) => inRect(x, y, r.x, r.y, r.w, r.h))) mask[y * width + x] = 1;
    }
  }
  return mask;
}

/** Полный прогон оценки числа цветов + квантования, как в vektorBridge. */
function runAuto(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  mask: Uint8Array | null = null
): { k: number; result: QuantizedResult } {
  let k = estimateOptimalColorCount(rgba, width, height, 55, false, mask);
  k = Math.max(2, Math.min(16, k));
  const result = quantizeImageData(rgba, width, height, k, {
    ignoreBackground: false,
    despeckle: true,
    globalColorSensitivity: 55,
    grayscaleMode: false,
    customPalette: null,
    highDetailMask: mask,
  });
  return { k, result };
}

/** Инварианты QuantizedResult: корректные индексы, нет пустых цветов, sums. */
function expectQuantizeInvariants(result: QuantizedResult, opaqueExpected?: number): void {
  const { palette, labels, pixelCounts } = result;
  expect(palette.length).toBeGreaterThanOrEqual(1);
  expect(pixelCounts.length).toBe(palette.length);
  let opaque = 0;
  for (let i = 0; i < labels.length; i++) {
    const l = labels[i];
    expect(l).toBeGreaterThanOrEqual(-1);
    if (l >= 0) {
      expect(l).toBeLessThan(palette.length);
      opaque++;
    }
  }
  // Нет пустых/недостижимых цветов: каждый цвет палитры занимает пиксели.
  for (let c = 0; c < palette.length; c++) {
    expect(pixelCounts[c]).toBeGreaterThan(0);
  }
  const sum = pixelCounts.reduce((a, b) => a + b, 0);
  expect(sum).toBe(opaque);
  if (opaqueExpected !== undefined) expect(opaque).toBe(opaqueExpected);
}

function paletteHas(result: QuantizedResult, color: RgbTuple): boolean {
  const target = hex(color);
  return result.palette.includes(target);
}

/**
 * Цвет присутствует в палитре с допуском: Lloyd-итерации (существовали до
 * TASK 012) сдвигают центроид плоского цвета в сторону краевых оттенков.
 */
function nearPalette(result: QuantizedResult, color: RgbTuple, maxRawDist = 12): boolean {
  return result.palette.some((p) => {
    const v = parseInt(p.replace('#', ''), 16);
    const pr = (v >> 16) & 255;
    const pg = (v >> 8) & 255;
    const pb = v & 255;
    const d = Math.hypot(pr - color[0], pg - color[1], pb - color[2]);
    return d <= maxRawDist;
  });
}

/* Детерминированный PRNG для фикстуры D (mulberry32). */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ------------------------------------------------------------------ */
/*  A. Плоская графика + искусственные краевые оттенки                  */
/* ------------------------------------------------------------------ */

/** 5 плоских цветов полосами; вдоль внутренних границ — по 4 колонки смесями. */
function makeFlatWithEdgeShades(size: number): {
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
  colors: RgbTuple[];
} {
  const colors: RgbTuple[] = [
    [216, 48, 48],
    [240, 192, 32],
    [48, 160, 80],
    [48, 80, 200],
    [245, 245, 245],
  ];
  const bandW = size / colors.length;
  const boundaries: number[] = [];
  for (let i = 1; i < colors.length; i++) boundaries.push(Math.round(i * bandW));
  const rgba = makeImage(size, size, (x) => {
    for (const b of boundaries) {
      if (x >= b - 2 && x <= b + 1) {
        const leftIdx = Math.min(colors.length - 1, Math.floor((b - 1) / bandW));
        const rightIdx = Math.min(colors.length - 1, Math.floor(b / bandW));
        const t = x <= b - 1 ? (x === b - 2 ? 0.4 : 0.7) : x === b ? 0.6 : 0.3;
        return mix(colors[leftIdx], colors[rightIdx], t);
      }
    }
    const band = Math.min(colors.length - 1, Math.floor(x / bandW));
    return colors[band];
  });
  return { rgba, width: size, height: size, colors };
}

describe('C-1/C-2 fixture A: плоская графика с краевыми смесями', () => {
  it('5 плоских цветов + 16 краевых оттенков → палитра не более 6, все 5 цветов на месте', () => {
    const { rgba, width, height, colors } = makeFlatWithEdgeShades(160);
    const { k, result } = runAuto(rgba, width, height);
    expect(result.palette.length).toBeLessThanOrEqual(6);
    expect(k).toBeLessThanOrEqual(6);
    for (const c of colors) {
      expect(nearPalette(result, c)).toBe(true);
    }
    expectQuantizeInvariants(result);
  });

  it('тот же макет в 2× размере (другой scaleFactor растра) — те же свойства', () => {
    const { rgba, width, height, colors } = makeFlatWithEdgeShades(320);
    const { k, result } = runAuto(rgba, width, height);
    expect(result.palette.length).toBeLessThanOrEqual(6);
    expect(k).toBeLessThanOrEqual(6);
    for (const c of colors) {
      expect(nearPalette(result, c)).toBe(true);
    }
    expectQuantizeInvariants(result);
  });

  it('оценка числа цветов не раздувается краевыми оттенками (политика общая с build)', () => {
    const { rgba, width, height, colors } = makeFlatWithEdgeShades(160);
    const k = estimateOptimalColorCount(rgba, width, height, 55, false, null);
    expect(k).toBeLessThanOrEqual(colors.length);
    expect(k).toBeGreaterThanOrEqual(2);
  });
});

/* ------------------------------------------------------------------ */
/*  B. Антиалиасинговая кайма между двумя крупными цветами              */
/* ------------------------------------------------------------------ */

describe('C-1/C-2 fixture B: антиалиасинговая кайма', () => {
  it('промежуточные оттенки между чёрным и белым поглощаются, а не становятся слоями', () => {
    const width = 128;
    const height = 64;
    const black: RgbTuple = [16, 16, 16];
    const white: RgbTuple = [240, 240, 240];
    const grays: RgbTuple[] = [
      [40, 40, 40],
      [72, 72, 72],
      [104, 104, 104],
      [136, 136, 136],
      [168, 168, 168],
      [200, 200, 200],
    ];
    const grayStart = 61;
    const rgba = makeImage(width, height, (x) => {
      if (x < grayStart) return black;
      if (x < grayStart + grays.length) return grays[x - grayStart];
      return white;
    });
    const { k, result } = runAuto(rgba, width, height);
    expect(result.palette.length).toBe(2);
    expect(k).toBe(2);
    expect(nearPalette(result, black)).toBe(true);
    expect(nearPalette(result, white)).toBe(true);
    expectQuantizeInvariants(result);
  });
});

/* ------------------------------------------------------------------ */
/*  C. Настоящие компактные акценты                                     */
/* ------------------------------------------------------------------ */

const ACCENT_CANVAS = 300; // minSignificantPixels = 300·300·0.0008 = 72

/** Фон + крупная форма (два весомых «партнёра» для blend-теста). */
function accentBase(
  shapeColor: RgbTuple,
  bgColor: RgbTuple,
  shape: { x: number; y: number; w: number; h: number }
): (x: number, y: number) => RgbTuple {
  return (x, y) => (inRect(x, y, shape.x, shape.y, shape.w, shape.h) ? shapeColor : bgColor);
}

describe('C-2 fixture C: настоящие компактные акценты сохраняются', () => {
  const bg: RgbTuple = [232, 232, 232];
  const shape: RgbTuple = [32, 64, 128];
  const shapeRect = { x: 30, y: 30, w: 110, h: 110 };

  it('надпись штрихами 2×6 (3 штриха, 36 px < порога значимости) становится цветом', () => {
    const text: RgbTuple = [208, 32, 32];
    const rgba = makeImage(ACCENT_CANVAS, ACCENT_CANVAS, (x, y) => {
      if (x >= 150 && x < 164 && y >= 100 && y < 106 && (x - 150) % 5 < 2) return text;
      return accentBase(shape, bg, shapeRect)(x, y);
    });
    const mask = makeMask(ACCENT_CANVAS, ACCENT_CANVAS, [
      { x: 145, y: 95, w: 25, h: 16 },
    ]);
    const { k, result } = runAuto(rgba, ACCENT_CANVAS, ACCENT_CANVAS, mask);
    expect(paletteHas(result, text)).toBe(true);
    expect(k).toBeGreaterThanOrEqual(3);
    expectQuantizeInvariants(result);
  });

  it('зрачок 2×3 (prep 4×6 = 24 px), лежащий на отрезке фон→радужка, защищён как акцент', () => {
    const ring: RgbTuple = [64, 48, 32];
    const lightBg: RgbTuple = [245, 245, 245];
    const pupil = mix(lightBg, ring, 0.85); // геометрически — смесь двух крупных цветов
    const cx = 150;
    const cy = 150;
    const rgba = makeImage(ACCENT_CANVAS, ACCENT_CANVAS, (x, y) => {
      if (x >= cx - 2 && x < cx + 2 && y >= cy - 3 && y < cy + 3) return pupil;
      const dx = x - cx;
      const dy = y - cy;
      if (dx * dx + dy * dy <= 30 * 30) return ring;
      return lightBg;
    });
    const mask = makeMask(ACCENT_CANVAS, ACCENT_CANVAS, [
      { x: cx - 10, y: cy - 10, w: 20, h: 20 },
    ]);
    const { result } = runAuto(rgba, ACCENT_CANVAS, ACCENT_CANVAS, mask);
    expect(paletteHas(result, pupil)).toBe(true);
    expectQuantizeInvariants(result);
  });

  it('маленькая эмблема-ромб 9×9 (41 px) сохраняется', () => {
    const emblem: RgbTuple = [0, 160, 192];
    const cx = 210;
    const cy = 150;
    const rgba = makeImage(ACCENT_CANVAS, ACCENT_CANVAS, (x, y) => {
      if (Math.abs(x - cx) + Math.abs(y - cy) <= 4) return emblem;
      return accentBase(shape, bg, shapeRect)(x, y);
    });
    const mask = makeMask(ACCENT_CANVAS, ACCENT_CANVAS, [
      { x: cx - 8, y: cy - 8, w: 17, h: 17 },
    ]);
    const { result } = runAuto(rgba, ACCENT_CANVAS, ACCENT_CANVAS, mask);
    expect(paletteHas(result, emblem)).toBe(true);
    expectQuantizeInvariants(result);
  });

  it('маленькая звезда-крест (45 px) сохраняется', () => {
    const star: RgbTuple = [224, 16, 144];
    const cx = 210;
    const cy = 150;
    const rgba = makeImage(ACCENT_CANVAS, ACCENT_CANVAS, (x, y) => {
      const vert = x >= cx - 1 && x < cx + 2 && y >= cy - 4 && y < cy + 5;
      const horiz = x >= cx - 4 && x < cx + 5 && y >= cy - 1 && y < cy + 2;
      if (vert || horiz) return star;
      return accentBase(shape, bg, shapeRect)(x, y);
    });
    const mask = makeMask(ACCENT_CANVAS, ACCENT_CANVAS, [
      { x: cx - 8, y: cy - 8, w: 17, h: 17 },
    ]);
    const { result } = runAuto(rgba, ACCENT_CANVAS, ACCENT_CANVAS, mask);
    expect(paletteHas(result, star)).toBe(true);
    expectQuantizeInvariants(result);
  });

  it('компактный контрастный квадрат 7×7 (49 px) сохраняется', () => {
    const accent: RgbTuple = [0, 208, 144];
    const rgba = makeImage(ACCENT_CANVAS, ACCENT_CANVAS, (x, y) => {
      if (inRect(x, y, 210, 145, 7, 7)) return accent;
      return accentBase(shape, bg, shapeRect)(x, y);
    });
    const mask = makeMask(ACCENT_CANVAS, ACCENT_CANVAS, [
      { x: 205, y: 140, w: 17, h: 17 },
    ]);
    const { result } = runAuto(rgba, ACCENT_CANVAS, ACCENT_CANVAS, mask);
    expect(paletteHas(result, accent)).toBe(true);
    expectQuantizeInvariants(result);
  });
});

/* ------------------------------------------------------------------ */
/*  D. Текстура / крап в зоне детализации                               */
/* ------------------------------------------------------------------ */

describe('C-2 fixture D: текстура и крап не порождают десятки цветов', () => {
  it('случайные пятна 1–3 px и крап промежуточных цветов в highDetailMask не раздувают палитру', () => {
    const width = 300;
    const height = 300;
    const bg: RgbTuple = [232, 232, 232];
    const shape: RgbTuple = [32, 64, 128];
    const speckColors: RgbTuple[] = [
      mix(bg, shape, 0.3),
      mix(bg, shape, 0.55),
      mix(bg, shape, 0.8),
    ];
    const rand = mulberry32(0x5eed);
    // Сначала расставляем пятна, затем отрисовываем: приоритет у фоновой сетки.
    const specks = new Map<number, RgbTuple>();
    for (let n = 0; n < 150; n++) {
      const sx = Math.floor(rand() * (width - 4)) + 1;
      const sy = Math.floor(rand() * (height - 4)) + 1;
      const sw = 1 + Math.floor(rand() * 3);
      const sh = 1 + Math.floor(rand() * 3);
      const color = speckColors[Math.floor(rand() * speckColors.length)];
      for (let y = sy; y < sy + sh; y++) {
        for (let x = sx; x < sx + sw; x++) specks.set(y * width + x, color);
      }
    }
    const rgba = makeImage(width, height, (x, y) => {
      const speck = specks.get(y * width + x);
      if (speck) return speck;
      // Мелкая текстура вдоль границы: 2-px каймы промежуточных цветов.
      if (x >= 160 && x < 162 && y >= 40 && y < 160) return mix(bg, shape, 0.4);
      if (y >= 160 && y < 162 && x >= 40 && x < 162) return mix(bg, shape, 0.65);
      if (inRect(x, y, 40, 40, 120, 120)) return shape;
      return bg;
    });
    // Худший случай: вся картинка в зоне детализации.
    const mask = new Uint8Array(width * height).fill(1);
    const { result } = runAuto(rgba, width, height, mask);
    expect(result.palette.length).toBeLessThanOrEqual(3);
    expect(nearPalette(result, bg)).toBe(true);
    expect(nearPalette(result, shape)).toBe(true);
    expectQuantizeInvariants(result);
  });
});

/* ------------------------------------------------------------------ */
/*  E. Разделение близких реальных цветов                               */
/* ------------------------------------------------------------------ */

describe('C-1 fixture E: близкие реальные цвета не сливаются', () => {
  it('два близких крупных цвета остаются двумя', () => {
    const a: RgbTuple = [216, 200, 168];
    const b: RgbTuple = [205, 187, 149];
    const width = 256;
    const height = 256;
    const rgba = makeImage(width, height, (x) => (x < width / 2 ? a : b));
    const { result } = runAuto(rgba, width, height);
    expect(result.palette.length).toBe(2);
    expect(paletteHas(result, a)).toBe(true);
    expect(paletteHas(result, b)).toBe(true);
    expectQuantizeInvariants(result);
  });

  it('три близких тона кожи/бежевого разной площади — все три в палитре', () => {
    // Отстоят друг от друга дальше порога stop-distance оценки (≈27.5 при
    // sensitivity 55), но читаются как близкие бежевые тона.
    const a: RgbTuple = [255, 245, 230];
    const b: RgbTuple = [225, 205, 175];
    const c: RgbTuple = [190, 165, 130];
    const width = 300;
    const height = 300;
    const rgba = makeImage(width, height, (x) => {
      if (x < 180) return a;
      if (x < 270) return b;
      return c;
    });
    const { k, result } = runAuto(rgba, width, height);
    expect(k).toBe(3);
    expect(result.palette.length).toBe(3);
    expect(paletteHas(result, a)).toBe(true);
    expect(paletteHas(result, b)).toBe(true);
    expect(paletteHas(result, c)).toBe(true);
    expectQuantizeInvariants(result);
  });

  it('маленький (0,5 %) реальный цвет, близкий к крупному, но не лежащий на отрезке смеси, сохраняется', () => {
    const bg: RgbTuple = [232, 213, 192];
    const dark: RgbTuple = [48, 64, 80];
    const smallReal: RgbTuple = [224, 200, 168]; // близок к фону, но не blend двух крупных
    const width = 300;
    const height = 300;
    const cx = 230;
    const cy = 150;
    const rgba = makeImage(width, height, (x, y) => {
      const dx = x - cx;
      const dy = y - cy;
      if (dx * dx + dy * dy <= 12 * 12) return smallReal;
      if (x < 105) return dark;
      return bg;
    });
    const { result } = runAuto(rgba, width, height);
    expect(paletteHas(result, smallReal)).toBe(true);
    expect(paletteHas(result, bg)).toBe(true);
    expect(paletteHas(result, dark)).toBe(true);
    expectQuantizeInvariants(result);
  });
});

/* ------------------------------------------------------------------ */
/*  F. Пользовательская палитра                                         */
/* ------------------------------------------------------------------ */

describe('C-1 fixture F: customPalette не очищается и не перестраивается', () => {
  const custom = [
    { hex: '#AA0000', sensitivity: 70 },
    { hex: '#00BB00', sensitivity: 40 },
    { hex: '#0000CC', sensitivity: 55 },
    { hex: '#FFCC00', sensitivity: 50 },
  ];
  const width = 240;
  const height = 240;

  /** Картинка содержит все 4 пользовательских цвета, включая редкий. */
  function makeCustomImage(): Uint8ClampedArray {
    return makeImage(width, height, (x, y) => {
      if (inRect(x, y, 20, 20, 80, 80)) return [170, 0, 0];
      if (inRect(x, y, 120, 20, 80, 80)) return [0, 187, 0];
      if (inRect(x, y, 20, 120, 80, 80)) return [0, 0, 204];
      if (inRect(x, y, 180, 180, 12, 12)) return [255, 204, 0]; // редкий: 144 px
      return [240, 240, 240];
    });
  }

  it('цвета, порядок и значения пользовательской палитры сохраняются (mask включён)', () => {
    const rgba = makeCustomImage();
    const mask = makeMask(width, height, [{ x: 175, y: 175, w: 22, h: 22 }]);
    const result = quantizeImageData(rgba, width, height, 4, {
      ignoreBackground: false,
      despeckle: true,
      globalColorSensitivity: 55,
      grayscaleMode: false,
      customPalette: custom,
      highDetailMask: mask,
    });
    expect(result.palette).toEqual(['#AA0000', '#00BB00', '#0000CC', '#FFCC00']);
    expectQuantizeInvariants(result);
  });

  it('то же без highDetailMask (preserveSmallDetails=false): палитра не очищается', () => {
    const rgba = makeCustomImage();
    const result = quantizeImageData(rgba, width, height, 4, {
      ignoreBackground: false,
      despeckle: true,
      globalColorSensitivity: 55,
      grayscaleMode: false,
      customPalette: custom,
      highDetailMask: null,
    });
    expect(result.palette).toEqual(['#AA0000', '#00BB00', '#0000CC', '#FFCC00']);
    expectQuantizeInvariants(result);
  });

  it('редкий пользовательский цвет с малой площадью не удаляется очисткой', () => {
    const rgba = makeCustomImage();
    const result = quantizeImageData(rgba, width, height, 4, {
      ignoreBackground: false,
      despeckle: false,
      globalColorSensitivity: 55,
      grayscaleMode: false,
      customPalette: custom,
      highDetailMask: null,
    });
    const rareIdx = result.palette.indexOf('#FFCC00');
    expect(rareIdx).toBeGreaterThanOrEqual(0);
    expect(result.pixelCounts[rareIdx]).toBeGreaterThan(0);
    for (const entry of custom) {
      expect(result.palette).toContain(entry.hex);
    }
  });
});

/* ------------------------------------------------------------------ */
/*  TASK 012.1: многокомпонентные blend-акценты                          */
/* ------------------------------------------------------------------ */

describe('TASK 012.1: многокомпонентные blend-акценты (единый критерий C-2)', () => {
  const bg: RgbTuple = [232, 232, 232];
  const shape: RgbTuple = [32, 64, 128];
  const shapeRect = { x: 30, y: 30, w: 110, h: 110 };

  it('A. надпись из трёх раздельных штрихов, лежащая на отрезке фон→фигура, остаётся в конечной палитре', () => {
    const text = mix(bg, shape, 0.5); // #8494B4 — геометрическая смесь двух крупных цветов
    const rgba = makeImage(ACCENT_CANVAS, ACCENT_CANVAS, (x, y) => {
      if (y >= 100 && y < 106 && x >= 200 && x < 214) {
        // три раздельных вертикальных штриха 2×6 (по 12 px, между ними зазоры 4 px)
        if ((x - 200) % 6 < 2) return text;
      }
      return accentBase(shape, bg, shapeRect)(x, y);
    });
    const mask = makeMask(ACCENT_CANVAS, ACCENT_CANVAS, [{ x: 195, y: 95, w: 25, h: 16 }]);
    const { result } = runAuto(rgba, ACCENT_CANVAS, ACCENT_CANVAS, mask);

    // Цвет надписи в конечной палитре (полный quantizeImageData, не только estimate).
    expect(result.palette.length).toBe(3);
    expect(paletteHas(result, text)).toBe(true);
    const textIdx = result.palette.indexOf(hex(text));
    expect(textIdx).toBeGreaterThanOrEqual(0);
    expect(result.pixelCounts[textIdx]).toBeGreaterThanOrEqual(36);
    // Labels пикселей штрихов указывают на этот цвет (remap не убил его).
    for (const sx of [200, 206, 212]) {
      const idx = (104 * ACCENT_CANVAS + sx) * 1; // y=104, x=sx
      expect(result.labels[idx]).toBe(textIdx);
    }
    expectQuantizeInvariants(result);
  });

  it('B. несколько компактных элементов одного blend-цвета (ни один < 50 % площади) сохраняются', () => {
    const accent = mix(bg, shape, 0.6); // #7D90C0
    const rgba = makeImage(ACCENT_CANVAS, ACCENT_CANVAS, (x, y) => {
      if (inRect(x, y, 220, 100, 4, 4)) return accent;
      if (inRect(x, y, 228, 104, 4, 4)) return accent;
      if (inRect(x, y, 236, 108, 4, 4)) return accent;
      return accentBase(shape, bg, shapeRect)(x, y);
    });
    const mask = makeMask(ACCENT_CANVAS, ACCENT_CANVAS, [{ x: 215, y: 95, w: 32, h: 24 }]);
    const { result } = runAuto(rgba, ACCENT_CANVAS, ACCENT_CANVAS, mask);

    expect(result.palette.length).toBe(3);
    expect(paletteHas(result, accent)).toBe(true);
    const accentIdx = result.palette.indexOf(hex(accent));
    expect(accentIdx).toBeGreaterThanOrEqual(0);
    expect(result.pixelCounts[accentIdx]).toBeGreaterThanOrEqual(48);
    for (const [px, py] of [
      [221, 101],
      [229, 105],
      [237, 109],
    ]) {
      expect(result.labels[py * ACCENT_CANVAS + px]).toBe(accentIdx);
    }
    expectQuantizeInvariants(result);
  });

  it('C. множество мелких шумовых точек blend-цвета (30 компактных пятен 3×3) не защищается и не раздувает палитру', () => {
    const speckColor = mix(bg, shape, 0.5);
    const specks = new Set<number>();
    for (let n = 0; n < 30; n++) {
      const sx = 168 + (n % 6) * 10;
      const sy = 150 + Math.floor(n / 6) * 9;
      for (let y = sy; y < sy + 3; y++) {
        for (let x = sx; x < sx + 3; x++) specks.add(y * ACCENT_CANVAS + x);
      }
    }
    const rgba = makeImage(ACCENT_CANVAS, ACCENT_CANVAS, (x, y) => {
      if (specks.has(y * ACCENT_CANVAS + x)) return speckColor;
      return accentBase(shape, bg, shapeRect)(x, y);
    });
    const mask = makeMask(ACCENT_CANVAS, ACCENT_CANVAS, [{ x: 160, y: 145, w: 75, h: 55 }]);
    const { result } = runAuto(rgba, ACCENT_CANVAS, ACCENT_CANVAS, mask);

    // Все 30 пятен — компактные (9 px, fill 1, aspect 1), но их слишком много:
    // потолок MULTI_COMPONENT_ACCENT_MAX не даёт крапу получить статус акцента.
    expect(result.palette.length).toBe(2);
    expect(nearPalette(result, bg)).toBe(true);
    expect(nearPalette(result, shape)).toBe(true);
    expect(paletteHas(result, speckColor)).toBe(false);
    expect(nearPalette(result, speckColor, 14)).toBe(false);
    expectQuantizeInvariants(result);
  });
});

/* ------------------------------------------------------------------ */
/*  Инварианты: детерминизм, прозрачность, согласованность              */
/* ------------------------------------------------------------------ */

describe('инварианты квантования (TASK 012)', () => {
  it('детерминированность: повторный прогон даёт идентичные palette и labels', () => {
    const { rgba, width, height } = makeFlatWithEdgeShades(160);
    const first = runAuto(rgba, width, height).result;
    const second = runAuto(rgba, width, height).result;
    expect(second.palette).toEqual(first.palette);
    expect(Array.from(second.labels)).toEqual(Array.from(first.labels));
    expect(second.pixelCounts).toEqual(first.pixelCounts);
  });

  it('прозрачность: пиксели с alpha < 128 получают -1 и не считаются в поддержку', () => {
    const width = 120;
    const height = 120;
    const red: RgbTuple = [220, 40, 40];
    const blue: RgbTuple = [40, 60, 220];
    const rgba = makeImage(width, height, (x, y) => {
      if (x >= 55 && x < 65 && y >= 55 && y < 65) return null; // дырка
      return x < width / 2 ? red : blue;
    });
    const result = quantizeImageData(rgba, width, height, 2, {
      ignoreBackground: false,
      despeckle: true,
      globalColorSensitivity: 55,
      grayscaleMode: false,
      customPalette: null,
      highDetailMask: null,
    });
    expectQuantizeInvariants(result, width * height - 100);
    for (let y = 55; y < 65; y++) {
      for (let x = 55; x < 65; x++) {
        expect(result.labels[y * width + x]).toBe(-1);
      }
    }
    expect(paletteHas(result, red)).toBe(true);
    expect(paletteHas(result, blue)).toBe(true);
  });

  it('после очистки все индексы labels плотные (0..palette.length-1), пустых цветов нет', () => {
    const { rgba, width, height } = makeFlatWithEdgeShades(160);
    const { result } = runAuto(rgba, width, height);
    const used = new Set<number>();
    for (let i = 0; i < result.labels.length; i++) {
      const l = result.labels[i];
      if (l >= 0) used.add(l);
    }
    expect(used.size).toBe(result.palette.length);
    for (let c = 0; c < result.palette.length; c++) {
      expect(result.pixelCounts[c]).toBeGreaterThan(0);
    }
  });
});
