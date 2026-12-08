/**
 * Юнит-тесты живой перекраски холста (buildDisplayPalette) и подавления
 * шума краёв JPG (despeckleColorMap, recountPaletteFromColorMap).
 * Запуск: npm run test
 */
import { describe, it, expect } from 'vitest';
import { buildDisplayPalette } from './yarnAndCost';
import { despeckleColorMap, recountPaletteFromColorMap, smoothColorTransitions } from './colorAnalysis';
import type { PaletteMetrics } from './colorAnalysis';
import type { PaletteColor, Rgb } from '../types';

const BASE: Rgb[] = [
  { r: 10, g: 20, b: 30 },
  { r: 40, g: 50, b: 60 },
  { r: 70, g: 80, b: 90 },
];

function displayParams(overrides: Partial<Parameters<typeof buildDisplayPalette>[0]>): Rgb[] {
  return buildDisplayPalette({
    basePalette: BASE,
    shadeHexByColorId: {},
    customHexByColorId: {},
    useYarnColors: true,
    ...overrides,
  });
}

/* ------------------------------------------------------------------ */
/*  buildDisplayPalette: цвета выбранной пряжи на холсте               */
/* ------------------------------------------------------------------ */

describe('buildDisplayPalette', () => {
  it('useYarnColors=false — оригинальные цвета эскиза (сравнение «до/после»)', () => {
    const result = displayParams({ useYarnColors: false, shadeHexByColorId: { 0: '#ff0000' } });
    expect(result).toEqual(BASE);
  });

  it('цвет оттенка пряжи заменяет цвет квантизации', () => {
    const result = displayParams({ shadeHexByColorId: { 0: '#ff0000' } });
    expect(result[0]).toEqual({ r: 255, g: 0, b: 0 });
    // Остальные цвета не меняются.
    expect(result[1]).toEqual(BASE[1]);
    expect(result[2]).toEqual(BASE[2]);
  });

  it('ручной пользовательский цвет имеет приоритет над оттенком', () => {
    const result = displayParams({
      shadeHexByColorId: { 0: '#ff0000' },
      customHexByColorId: { 0: '#00ff00' },
    });
    expect(result[0]).toEqual({ r: 0, g: 255, b: 0 });
  });

  it('некорректный HEX игнорируется — остаётся цвет эскиза', () => {
    const result = displayParams({
      shadeHexByColorId: { 0: 'not-a-color' },
      customHexByColorId: { 1: '#zzz' },
    });
    expect(result[0]).toEqual(BASE[0]);
    expect(result[1]).toEqual(BASE[1]);
  });

  it('цвета без подобранного оттенка остаются цветами эскиза', () => {
    const result = displayParams({ shadeHexByColorId: { 2: '#123456' } });
    expect(result[0]).toEqual(BASE[0]);
    expect(result[1]).toEqual(BASE[1]);
    expect(result[2]).toEqual({ r: 0x12, g: 0x34, b: 0x56 });
  });

  it('входной массив не изменяется (чистая функция)', () => {
    const copy = BASE.map((rgb) => ({ ...rgb }));
    displayParams({ shadeHexByColorId: { 0: '#ff0000' }, customHexByColorId: { 1: '#00ff00' } });
    expect(BASE).toEqual(copy);
  });
});

/* ------------------------------------------------------------------ */
/*  despeckleColorMap: подавление шума краёв                           */
/* ------------------------------------------------------------------ */

function makeFullMask(width: number, height: number): Uint8Array {
  return new Uint8Array(width * height).fill(1);
}

describe('despeckleColorMap', () => {
  it('одиночный пиксель «шума» заменяется доминирующим соседом', () => {
    const width = 5;
    const height = 5;
    const mask = makeFullMask(width, height);
    const colorMap = new Int16Array(width * height); // всё цвет 0
    colorMap[2 * width + 2] = 1; // пятно в центре

    const cleaned = despeckleColorMap(colorMap, mask, width, height, 2);
    expect(cleaned[2 * width + 2]).toBe(0);
    // Остальные пиксели не тронуты.
    for (let i = 0; i < cleaned.length; i++) {
      if (i === 2 * width + 2) continue;
      expect(cleaned[i]).toBe(0);
    }
  });

  it('входная карта не изменяется (чистая функция)', () => {
    const width = 5;
    const height = 5;
    const mask = makeFullMask(width, height);
    const colorMap = new Int16Array(width * height);
    colorMap[2 * width + 2] = 1;

    despeckleColorMap(colorMap, mask, width, height, 2);
    expect(colorMap[2 * width + 2]).toBe(1);
  });

  it('порог ≤ 1 отключает подавление', () => {
    const width = 5;
    const height = 5;
    const mask = makeFullMask(width, height);
    const colorMap = new Int16Array(width * height);
    colorMap[2 * width + 2] = 1;

    expect(despeckleColorMap(colorMap, mask, width, height, 1)[2 * width + 2]).toBe(1);
    expect(despeckleColorMap(colorMap, mask, width, height, 0)[2 * width + 2]).toBe(1);
  });

  it('область не меньше порога сохраняется, меньше — удаляется', () => {
    const width = 5;
    const height = 5;
    const mask = makeFullMask(width, height);
    const colorMap = new Int16Array(width * height);
    // Область из 4 пикселей (угол 2×2).
    colorMap[0] = 1;
    colorMap[1] = 1;
    colorMap[width] = 1;
    colorMap[width + 1] = 1;

    const kept = despeckleColorMap(colorMap, mask, width, height, 4);
    expect(kept[0]).toBe(1);
    expect(kept[1]).toBe(1);
    expect(kept[width]).toBe(1);
    expect(kept[width + 1]).toBe(1);

    const removed = despeckleColorMap(colorMap, mask, width, height, 5);
    expect(removed[0]).toBe(0);
    expect(removed[1]).toBe(0);
    expect(removed[width]).toBe(0);
    expect(removed[width + 1]).toBe(0);
  });

  it('выбирается доминирующий по числу пикселей сосед', () => {
    const width = 5;
    const height = 5;
    const mask = makeFullMask(width, height);
    // Левые 3 колонки — цвет 0, правые 2 колонки — цвет 1.
    const colorMap = new Int16Array(width * height);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        colorMap[y * width + x] = x < 3 ? 0 : 1;
      }
    }
    // Пятно цвета 2 на границе: соседи — (2,2)=0, (4,2)=1, (3,1)=1, (3,3)=1.
    colorMap[2 * width + 3] = 2;

    const cleaned = despeckleColorMap(colorMap, mask, width, height, 2);
    expect(cleaned[2 * width + 3]).toBe(1); // 1 соседей больше, чем 0
    // Крупные области не тронуты.
    expect(cleaned[0]).toBe(0);
    expect(cleaned[4]).toBe(1);
  });

  it('пиксели вне маски ковра не обрабатываются', () => {
    const width = 5;
    const height = 5;
    const mask = makeFullMask(width, height);
    mask[2 * width + 2] = 0; // дырка в маске
    const colorMap = new Int16Array(width * height);
    colorMap[2 * width + 2] = 1;

    const cleaned = despeckleColorMap(colorMap, mask, width, height, 2);
    expect(cleaned[2 * width + 2]).toBe(1); // вне маски — не трогаем
  });

  it('пятно без «чужого» соседа не изменяется', () => {
    const width = 3;
    const height = 3;
    const mask = makeFullMask(width, height);
    const colorMap = new Int16Array(width * height); // весь ковёр одного цвета

    const cleaned = despeckleColorMap(colorMap, mask, width, height, 100);
    for (let i = 0; i < cleaned.length; i++) expect(cleaned[i]).toBe(0);
  });
});

/* ------------------------------------------------------------------ */
/*  recountPaletteFromColorMap: пересчёт долей и площадей              */
/* ------------------------------------------------------------------ */

function makePaletteColor(id: number, pixelCount: number): PaletteColor {
  return {
    id,
    rgb: { r: id * 10, g: id * 10, b: id * 10 },
    hex: `#${id}${id}${id}${id}${id}${id}`,
    pixelCount,
    percent: 0,
    areaCm2: 0,
    areaM2: 0,
    variance: 0,
    locked: false,
  };
}

describe('recountPaletteFromColorMap', () => {
  const metrics: PaletteMetrics = {
    totalMaskPixels: 5,
    cmPerPxX: 0.1,
    cmPerPxY: 0.1,
  };

  it('pixelCount пересчитывается строго по карте цветов', () => {
    const palette = [makePaletteColor(0, 1), makePaletteColor(1, 1)];
    const colorMap = new Int16Array([0, 0, 0, 1, 1]);
    const recounted = recountPaletteFromColorMap(palette, colorMap, metrics);
    expect(recounted[0].pixelCount).toBe(3);
    expect(recounted[1].pixelCount).toBe(2);
  });

  it('доли (%) и площади (см²/м²) обновляются по метрикам', () => {
    const palette = [makePaletteColor(0, 1), makePaletteColor(1, 1)];
    const colorMap = new Int16Array([0, 0, 0, 1, 1]);
    const recounted = recountPaletteFromColorMap(palette, colorMap, metrics);
    expect(recounted[0].percent).toBeCloseTo(60);
    expect(recounted[1].percent).toBeCloseTo(40);
    expect(recounted[0].areaCm2).toBeCloseTo(3 * 0.01);
    expect(recounted[0].areaM2).toBeCloseTo(3 * 0.01 / 10000);
  });

  it('входная палитра не изменяется', () => {
    const palette = [makePaletteColor(0, 1), makePaletteColor(1, 1)];
    const colorMap = new Int16Array([0, 0, 0, 1, 1]);
    recountPaletteFromColorMap(palette, colorMap, metrics);
    expect(palette[0].pixelCount).toBe(1);
    expect(palette[1].pixelCount).toBe(1);
  });
});

/* ------------------------------------------------------------------ */
/*  smoothColorTransitions: сглаживание переходов градиента             */
/* ------------------------------------------------------------------ */

function fullMask(width: number, height: number): Uint8Array {
  return new Uint8Array(width * height).fill(1);
}

describe('smoothColorTransitions', () => {
  it('шумовой пиксель внутри маски выравнивается под большинство 3×3', () => {
    const width = 5;
    const height = 5;
    const colorMap = new Int16Array(width * height); // всё цвет 0
    colorMap[2 * width + 2] = 1; // одиночный «шум» в центре

    const smoothed = smoothColorTransitions(colorMap, fullMask(width, height), width, height, 1);
    expect(smoothed[2 * width + 2]).toBe(0);
    expect(smoothed[0]).toBe(0);
  });

  it('фон -1 внутри маски никогда не меняется', () => {
    const width = 5;
    const height = 5;
    const colorMap = new Int16Array(width * height).fill(-1);
    // Окружение центра — цвет 0, сам центр — фон -1.
    for (let y = 1; y <= 3; y++) {
      for (let x = 1; x <= 3; x++) {
        if (y === 2 && x === 2) continue;
        colorMap[y * width + x] = 0;
    }
    }

    const smoothed = smoothColorTransitions(colorMap, fullMask(width, height), width, height, 3);
    expect(smoothed[2 * width + 2]).toBe(-1);
    expect(smoothed[0]).toBe(-1); // угол — тоже фон
  });

  it('пиксели вне маски ковра не обрабатываются', () => {
    const width = 5;
    const height = 5;
    const mask = fullMask(width, height);
    mask[2 * width + 2] = 0; // дырка в маске
    const colorMap = new Int16Array(width * height);
    colorMap[2 * width + 2] = 1; // шум в дырке

    const smoothed = smoothColorTransitions(colorMap, mask, width, height, 3);
    expect(smoothed[2 * width + 2]).toBe(1);
  });

  it('чёткая граница двух больших областей сохраняется', () => {
    const width = 6;
    const height = 6;
    const colorMap = new Int16Array(width * height);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        colorMap[y * width + x] = x < 3 ? 0 : 1;
      }
    }
    const original = Int16Array.from(colorMap);

    const smoothed = smoothColorTransitions(colorMap, fullMask(width, height), width, height, 3);
    expect(Array.from(smoothed)).toEqual(Array.from(original));
  });

  it('большинство строго >= 5: 4 голоса не выравнивают пиксель', () => {
    // Окно 3×3: четыре 0, четыре 1 и центр 2 — доминирующих меньше 5.
    const colorMap = new Int16Array([
      0, 0, 1,
      0, 2, 1,
      0, 1, 1,
    ]);
    const smoothed = smoothColorTransitions(colorMap, null, 3, 3, 1);
    expect(smoothed[4]).toBe(2);
  });

  it('passes = 0 возвращает копию без изменений', () => {
    const colorMap = new Int16Array([0, 1, 1, 0]);
    const smoothed = smoothColorTransitions(colorMap, null, 2, 2, 0);
    expect(Array.from(smoothed)).toEqual([0, 1, 1, 0]);
    expect(smoothed).not.toBe(colorMap);
  });

  it('проходы итеративны: за несколько проходов убирается цепочка шума', () => {
    const width = 7;
    const height = 3;
    const colorMap = new Int16Array(width * height); // всё 0
    // Горизонтальный «зуб» из цвета 1 высотой 1 px посередине поля.
    colorMap[1 * width + 2] = 1;
    colorMap[1 * width + 3] = 1;
    colorMap[1 * width + 4] = 1;

    const once = smoothColorTransitions(colorMap, fullMask(width, height), width, height, 1);
    expect(once[1 * width + 3]).toBe(0);
    expect(once[1 * width + 2]).toBe(0);
    expect(once[1 * width + 4]).toBe(0);
  });

  it('входная карта не изменяется (чистая функция)', () => {
    const colorMap = new Int16Array(25);
    colorMap[12] = 1;
    const copy = Int16Array.from(colorMap);
    smoothColorTransitions(colorMap, fullMask(5, 5), 5, 5, 5);
    expect(Array.from(colorMap)).toEqual(Array.from(copy));
  });

  it('passes больше 5 ограничивается пятью итерациями', () => {
    const colorMap = new Int16Array(25);
    colorMap[12] = 1;
    const five = smoothColorTransitions(colorMap, fullMask(5, 5), 5, 5, 5);
    const many = smoothColorTransitions(colorMap, fullMask(5, 5), 5, 5, 99);
    expect(Array.from(many)).toEqual(Array.from(five));
  });
});
