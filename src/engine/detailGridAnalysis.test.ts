/**
 * Тесты анализа мелкой детализации по сетке (src/engine/detailGridAnalysis.ts):
 * контрастные штрихи (буквы, значки) попадают в маску, однородные заливки
 * и плавные градиенты — нет.
 */
import { describe, expect, it } from 'vitest';
import { detectHighDetailGridMask } from './detailGridAnalysis';
import { deltaE, rgbToLab, type Lab } from './colorAnalysis';

type Colour = [number, number, number, number];

function makeRgba(
  width: number,
  height: number,
  colourAt: (x: number, y: number) => Colour
): Uint8ClampedArray {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b, a] = colourAt(x, y);
      const off = (y * width + x) * 4;
      data[off] = r;
      data[off + 1] = g;
      data[off + 2] = b;
      data[off + 3] = a;
    }
  }
  return data;
}

const NAVY: Colour = [20, 30, 90, 255];
const WHITE: Colour = [255, 255, 255, 255];

describe('detectHighDetailGridMask', () => {
  it('ячейка с контрастными штрихами (буквы) попадает в маску, фон — нет', () => {
    const size = 64;
    // Сетка 4×4: ячейка 16 px. В ячейке (0,0) — вертикальные белые штрихи через столбец.
    const rgba = makeRgba(size, size, (x, y) =>
      x < 16 && y < 16 && x % 2 === 0 ? WHITE : NAVY
    );

    const mask = detectHighDetailGridMask(rgba, size, size, 4);

    expect(mask[4 * size + 4]).toBe(1);
    expect(mask[12 * size + 10]).toBe(1);
    // Однородный тёмно-синий фон в дальней ячейке (3,3) — не деталь.
    expect(mask[50 * size + 50]).toBe(0);
    expect(mask[40 * size + 20]).toBe(0);
  });

  it('однородная заливка даёт пустую маску', () => {
    const size = 32;
    const rgba = makeRgba(size, size, () => NAVY);

    const mask = detectHighDetailGridMask(rgba, size, size, 4);

    expect(mask.every((value) => value === 0)).toBe(true);
  });

  it('плавный градиент (малый ΔE между соседями) не считается деталью', () => {
    const size = 64;
    // Красный канал растёт на 3 единицы на пиксель: соседние пиксели почти не различаются.
    const rgba = makeRgba(size, size, (x) => [Math.min(255, x * 3), 80, 160, 255]);

    const mask = detectHighDetailGridMask(rgba, size, size, 4);

    expect(mask.every((value) => value === 0)).toBe(true);
  });

  it('прозрачные пиксели не попадают в маску даже в зоне штрихов', () => {
    const size = 32;
    const rgba = makeRgba(size, size, (x, y) =>
      y < 8 ? [x % 2 === 0 ? 255 : 0, 0, 0, 0] : NAVY
    );

    const mask = detectHighDetailGridMask(rgba, size, size, 4);

    expect(mask[2 * size + 2]).toBe(0);
  });
});

/* ------------------------------------------------------------------ */
/*  TASK 014 (P-2): оптимизация detectHighDetailGridMask               */
/*  Независимая эталонная реализация прежнего алгоритма (объекты Lab)   */
/*  и проверка бит-в-бит эквивалентности новой реализации.              */
/* ------------------------------------------------------------------ */

/**
 * Независимая эталонная реализация detectHighDetailGridMask до TASK 014:
 * массив объектов Lab, отдельные проходы переходов/ячеек/заливки маски.
 * Повторяет прежнюю математику через rgbToLab() и deltaE().
 */
function referenceHighDetailGridMask(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  gridSize = 16
): Uint8Array {
  const total = Math.max(0, width * height);
  const mask = new Uint8Array(total);
  if (total === 0) return mask;

  const cells = Math.max(1, Math.round(gridSize));
  const labs: (Lab | null)[] = new Array<Lab | null>(total);
  for (let i = 0; i < total; i++) {
    const off = i * 4;
    labs[i] =
      rgba[off + 3] < 128 ? null : rgbToLab(rgba[off], rgba[off + 1], rgba[off + 2]);
  }

  const transition = new Uint8Array(total);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      const here = labs[idx];
      if (!here) continue;
      if (x + 1 < width) {
        const right = labs[idx + 1];
        if (right && deltaE(here, right) > 12) {
          transition[idx] = 1;
        }
      }
      if (y + 1 < height) {
        const below = labs[idx + width];
        if (below && deltaE(here, below) > 12) {
          transition[idx] = 1;
        }
      }
    }
  }

  for (let cy = 0; cy < cells; cy++) {
    const y0 = Math.floor((cy * height) / cells);
    const y1 = Math.floor(((cy + 1) * height) / cells);
    for (let cx = 0; cx < cells; cx++) {
      const x0 = Math.floor((cx * width) / cells);
      const x1 = Math.floor(((cx + 1) * width) / cells);

      let opaque = 0;
      let transitions = 0;
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const idx = y * width + x;
          if (!labs[idx]) continue;
          opaque++;
          transitions += transition[idx];
        }
      }
      if (opaque === 0) continue;
      if (transitions / opaque < 0.06) continue;

      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const idx = y * width + x;
          if (labs[idx]) mask[idx] = 1;
        }
      }
    }
  }

  return mask;
}

/** Детерминированный PRNG (mulberry32) для differential-тестов. */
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

function expectEquivalent(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  gridSize: number
): void {
  const referenceMask = referenceHighDetailGridMask(rgba, width, height, gridSize);
  const newMask = detectHighDetailGridMask(rgba, width, height, gridSize);
  expect(newMask).toEqual(referenceMask);
}

describe('TASK 014: detectHighDetailGridMask — бит-в-бит эквивалентность', () => {
  it('однородная заливка и полностью прозрачный растр', () => {
    for (const size of [32, 33]) {
      expectEquivalent(makeRgba(size, size, () => [20, 30, 90, 255]), size, size, 4);
      expectEquivalent(makeRgba(size, size, () => [200, 100, 50, 0]), size, size, 4);
      expectEquivalent(makeRgba(size, size, () => [200, 100, 50, 127]), size, size, 4);
    }
  });

  it('контрастные вертикальные и горизонтальные штрихи, шахматный рисунок', () => {
    const size = 64;
    const vertical = makeRgba(size, size, (x) => (x % 2 === 0 ? WHITE : NAVY));
    const horizontal = makeRgba(size, size, (_x, y) => (y % 2 === 0 ? WHITE : NAVY));
    const checker = makeRgba(size, size, (x, y) => ((x + y) % 2 === 0 ? WHITE : NAVY));
    for (const gridSize of [1, 2, 4, 8, 16, 32]) {
      expectEquivalent(vertical, size, size, gridSize);
      expectEquivalent(horizontal, size, size, gridSize);
      expectEquivalent(checker, size, size, gridSize);
    }
  });

  it('плавный градиент (соседние пиксели близки) и ступенчатый градиент', () => {
    const size = 48;
    const smooth = makeRgba(size, size, (x, y) => [Math.min(255, x * 3), y * 2, 160, 255]);
    const stepped = makeRgba(size, size, (x) => [(x >> 1) * 10, 40, 200, 255]);
    expectEquivalent(smooth, size, size, 4);
    expectEquivalent(smooth, size, size, 16);
    expectEquivalent(stepped, size, size, 4);
  });

  it('частично прозрачные пиксели и граница alpha 127/128', () => {
    const size = 40;
    for (const alpha of [126, 127, 128, 129, 254, 255]) {
      const rgba = makeRgba(size, size, (x, y) => {
        if (y < 20) return [x % 2 === 0 ? 255 : 0, 0, 0, alpha];
        return [(x + y) % 2 === 0 ? 255 : 0, 255, 0, alpha];
      });
      expectEquivalent(rgba, size, size, 4);
      expectEquivalent(rgba, size, size, 8);
    }
    // Смесь alpha 127/128 в соседних пикселях: только 128 непрозрачен.
    const mixed = makeRgba(32, 32, (x, y) => [
      x % 2 === 0 ? 255 : 0,
      y % 2 === 0 ? 255 : 0,
      0,
      (x + y) % 2 === 0 ? 128 : 127,
    ]);
    expectEquivalent(mixed, 32, 32, 4);
    expectEquivalent(mixed, 32, 32, 1);
  });

  it('разные размеры (включая нечётные), не кратные gridSize, меньше сетки', () => {
    const rnd = mulberry32(0xabc123);
    const sizes: [number, number][] = [
      [1, 1],
      [1, 7],
      [7, 1],
      [3, 5],
      [15, 17],
      [31, 33],
      [63, 65],
      [64, 64],
    ];
    for (const [w, h] of sizes) {
      const rgba = new Uint8ClampedArray(w * h * 4);
      for (let i = 0; i < rgba.length; i++) rgba[i] = Math.floor(rnd() * 256);
      for (const gridSize of [1, 2, 4, 8, 16, 32]) {
        expectEquivalent(rgba, w, h, gridSize);
      }
    }
  });

  it('округление gridSize (дробные значения, 0, отрицательные)', () => {
    const w = 37;
    const h = 41;
    const rnd = mulberry32(0x5555);
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < rgba.length; i++) rgba[i] = Math.floor(rnd() * 256);
    for (const gridSize of [0, 0.4, 1.6, 2.4, 3.5, 4.49, -1, -5]) {
      expectEquivalent(rgba, w, h, gridSize);
    }
  });

  it('граничный случай ΔE около 12: непосредственно ниже и выше (строгое >)', () => {
    // Пары серых пикселей, найденные детерминированным поиском:
    //   (122,153): ΔE ≈ 11.99945 (< 12) — перехода нет;
    //   (209,243): ΔE ≈ 12.00132 (> 12) — переход есть.
    const below: Colour = [122, 122, 122, 255];
    const above: Colour = [209, 209, 209, 255];
    const dark: Colour = [153, 153, 153, 255];
    const light: Colour = [243, 243, 243, 255];

    // Подтверждение эталонных значений ΔE.
    const dBelow = deltaE(rgbToLab(122, 122, 122), rgbToLab(153, 153, 153));
    const dAbove = deltaE(rgbToLab(209, 209, 209), rgbToLab(243, 243, 243));
    expect(dBelow).toBeLessThan(12);
    expect(dAbove).toBeGreaterThan(12);

    // Горизонтальные и вертикальные пары; 1×2 и 2×1 с gridSize 1.
    const hBelow = makeRgba(2, 1, (x) => (x === 0 ? below : dark));
    const hAbove = makeRgba(2, 1, (x) => (x === 0 ? above : light));
    const vBelow = makeRgba(1, 2, (_x, y) => (y === 0 ? below : dark));
    const vAbove = makeRgba(1, 2, (_x, y) => (y === 0 ? above : light));
    for (const rgba of [hBelow, hAbove, vBelow, vAbove]) {
      const w = rgba.length / 4 === 2 ? 2 : 1;
      const h = rgba.length / 4 === 2 ? 1 : 2;
      expectEquivalent(rgba, w, h, 1);
      expectEquivalent(rgba, w, h, 4);
    }
    // Ниже 12 — маска пуста; выше 12 — оба пикселя попадают в ячейку-деталь.
    expect(detectHighDetailGridMask(hBelow, 2, 1, 1).every((v) => v === 0)).toBe(true);
    expect(Array.from(detectHighDetailGridMask(hAbove, 2, 1, 1))).toEqual([1, 1]);
    expect(detectHighDetailGridMask(vBelow, 1, 2, 1).every((v) => v === 0)).toBe(true);
    expect(Array.from(detectHighDetailGridMask(vAbove, 1, 2, 1))).toEqual([1, 1]);
  });

  it('seeded random differential: 150 случайных изображений (размеры, alpha, gridSize)', () => {
    const rnd = mulberry32(0x5eed2026);
    const gridSizes = [1, 2, 4, 8, 16, 32];
    let cases = 0;
    for (let t = 0; t < 150; t++) {
      const w = 1 + Math.floor(rnd() * 80);
      const h = 1 + Math.floor(rnd() * 80);
      const gridSize = gridSizes[t % gridSizes.length];
      const alphaMode = t % 5;
      const rgba = new Uint8ClampedArray(w * h * 4);
      for (let i = 0; i < w * h; i++) {
        const off = i * 4;
        if (alphaMode === 0) {
          // Шумные RGB, все непрозрачные.
          rgba[off] = Math.floor(rnd() * 256);
          rgba[off + 1] = Math.floor(rnd() * 256);
          rgba[off + 2] = Math.floor(rnd() * 256);
          rgba[off + 3] = 255;
        } else if (alphaMode === 1) {
          // Псевдографика: контрастные пары цветов.
          const pick = rnd() < 0.5;
          rgba[off] = pick ? 255 : 16;
          rgba[off + 1] = pick ? 255 : 24;
          rgba[off + 2] = pick ? 255 : 80;
          rgba[off + 3] = 255;
        } else if (alphaMode === 2) {
          // Случайная альфа по всему диапазону.
          rgba[off] = Math.floor(rnd() * 256);
          rgba[off + 1] = Math.floor(rnd() * 256);
          rgba[off + 2] = Math.floor(rnd() * 256);
          rgba[off + 3] = Math.floor(rnd() * 256);
        } else if (alphaMode === 3) {
          // Альфа около порога 128 (125..130).
          rgba[off] = Math.floor(rnd() * 256);
          rgba[off + 1] = Math.floor(rnd() * 256);
          rgba[off + 2] = Math.floor(rnd() * 256);
          rgba[off + 3] = 125 + Math.floor(rnd() * 6);
        } else {
          // Разреженные контрастные точки на прозрачном/сплошном фоне.
          const on = rnd() < 0.08;
          rgba[off] = on ? 255 : 40;
          rgba[off + 1] = on ? 255 : 40;
          rgba[off + 2] = on ? 255 : 40;
          rgba[off + 3] = rnd() < 0.5 ? 255 : Math.floor(rnd() * 256);
        }
      }
      expectEquivalent(rgba, w, h, gridSize);
      cases++;
    }
    expect(cases).toBe(150);
  });

  it('пустой растр (width=0 или height=0) возвращает пустую маску', () => {
    expect(detectHighDetailGridMask(new Uint8ClampedArray(0), 0, 0, 4)).toEqual(new Uint8Array(0));
    expect(detectHighDetailGridMask(new Uint8ClampedArray(0), 0, 10, 4)).toEqual(new Uint8Array(0));
    expect(detectHighDetailGridMask(new Uint8ClampedArray(0), 10, 0, 4)).toEqual(new Uint8Array(0));
  });
});
