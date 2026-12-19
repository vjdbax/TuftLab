/**
 * Юнит-тесты для src/engine/yarnAndCost.ts
 * Запуск: npm run test
 */
import { describe, it, expect } from 'vitest';
import {
  applyLineBasePrice,
  calculateEstimate,
  findShade,
  yarnLinePrefix,
} from './yarnAndCost';
import type { AppSettings, YarnCatalog } from '../types';

/* ------------------------------------------------------------------ */
/*  Вспомогательные фикстуры                                          */
/* ------------------------------------------------------------------ */

const DEFAULT_SETTINGS: AppSettings = {
  currency: 'BYN',
  exchangeRates: { BYN: 1, RUB: 0.0345, USD: 3.25 },
  selectedLineId: 'detskaya',
  strands: 2,
  pileHeightMm: 12,
  yarnDensityMode: 'formula',
  yarnGramsPerM2: 1550,
  yarnDensityFactor: 1,
  yarnWastePercent: 15,
  yarnWriteoffMode: 'grams',
  fabricPricePerM2: 6.5,
  fabricFrameAllowanceCm: 10,
  backingPricePerM2: 4.5,
  glueMode: 'area',
  gluePricePerM2: 2.5,
  glueConsumptionKgPerM2: 0.35,
  gluePricePerKg: 14,
  miscCost: 8,
  laborHoursPerM2: 3,
  laborFixedHours: 1.5,
  hourlyRate: 20,
  markupPercent: 30,
};

/** Две линейки разных библиотек: разные веса мотка и цены. */
const CATALOG: YarnCatalog = {
  lines: [
    {
      id: 'detskaya',
      name: 'Пехорка Детская новинка',
      skeinWeightG: 100,
      skeinLengthM: 200,
      strandRange: '2–3',
      basePriceByn: 8,
      shades: [
        {
          id: 'dn-01',
          lineId: 'detskaya',
          number: '01',
          name: 'Белый',
          hex: '#ffffff',
          priceByn: 8,
        },
        {
          id: 'dn-02',
          lineId: 'detskaya',
          number: '02',
          name: 'Чёрный',
          hex: '#1c1c1c',
          priceByn: 8,
        },
      ],
    },
    {
      id: 'udachny',
      name: 'Пехорка Удачный выбор',
      skeinWeightG: 50,
      skeinLengthM: 200,
      strandRange: '2–3',
      basePriceByn: 12,
      shades: [
        {
          id: 'uv-177',
          lineId: 'udachny',
          number: '177',
          name: 'Голубое небо',
          hex: '#7ec8e3',
          priceByn: 12,
          group: 'Голубые / синие',
          buyUrl: 'https://pehorka.by',
          otherShops: 'mytesma.by / oz.by',
        },
      ],
    },
  ],
};

/* ------------------------------------------------------------------ */
/*  Префиксы линеек                                                    */
/* ------------------------------------------------------------------ */

describe('yarnLinePrefix', () => {
  it('берёт первые буквы слов названия линейки', () => {
    expect(yarnLinePrefix('Пехорка Детская новинка')).toBe('ПДН');
    expect(yarnLinePrefix('Пехорка Удачный выбор')).toBe('ПУВ');
    expect(yarnLinePrefix('Пехорка Бисерная')).toBe('ПБ');
  });

  it('пропускает слова, начинающиеся не с буквы', () => {
    expect(yarnLinePrefix('123 Марка')).toBe('М');
    expect(yarnLinePrefix('№5 Новая')).toBe('Н');
  });

  it('возвращает пустую строку для пустого или бесбуквенного названия', () => {
    expect(yarnLinePrefix('')).toBe('');
    expect(yarnLinePrefix('   ')).toBe('');
    expect(yarnLinePrefix('123 456')).toBe('');
  });

  it('ограничивает префикс 4 символами', () => {
    expect(yarnLinePrefix('Пехорка Детская Новая Коллекция')).toBe('ПДНК');
    expect(yarnLinePrefix('Пехорка Детская Новая Коллекция Супер')).toHaveLength(4);
  });
});

/* ------------------------------------------------------------------ */
/*  findShade: поиск по всем линейкам каталога                          */
/* ------------------------------------------------------------------ */

describe('findShade (кросс-библиотечный поиск)', () => {
  it('находит оттенок в любой линейке каталога', () => {
    expect(findShade(CATALOG, 'dn-01')?.line.id).toBe('detskaya');
    expect(findShade(CATALOG, 'uv-177')?.line.id).toBe('udachny');
    expect(findShade(CATALOG, 'uv-177')?.shade.name).toBe('Голубое небо');
  });

  it('возвращает null для неизвестного оттенка', () => {
    expect(findShade(CATALOG, 'нет-такого')).toBeNull();
  });
});

/* ------------------------------------------------------------------ */
/*  Глобальная цена оттенков                                           */
/* ------------------------------------------------------------------ */

describe('applyLineBasePrice', () => {
  it('устанавливает базовую цену всем оттенкам линейки, не изменяя оригинал', () => {
    const line = CATALOG.lines[0];
    const next = applyLineBasePrice(line, 9.5);

    expect(next.basePriceByn).toBe(9.5);
    expect(next.shades.map((shade) => shade.priceByn)).toEqual([9.5, 9.5]);
    // Исходный каталог не тронут.
    expect(line.basePriceByn).toBe(8);
    expect(line.shades.map((shade) => shade.priceByn)).toEqual([8, 8]);
  });

  it('пересчитывает только оттенки с прежней ценой (onlyMatchedPrice)', () => {
    const line = CATALOG.lines[1];
    const next = applyLineBasePrice(line, 15, 12);

    expect(next.basePriceByn).toBe(15);
    expect(next.shades[0].priceByn).toBe(15);
    // Оттенки с чужой ценой сохраняются.
    const mixed = { ...line, shades: [{ ...line.shades[0], priceByn: 20 }] };
    const selective = applyLineBasePrice(mixed, 15, 12);
    expect(selective.shades[0].priceByn).toBe(20);
  });

  it('не уводит цену в минус', () => {
    const next = applyLineBasePrice(CATALOG.lines[0], -5);
    expect(next.basePriceByn).toBe(0);
    expect(next.shades.every((shade) => shade.priceByn === 0)).toBe(true);
  });
});

/* ------------------------------------------------------------------ */
/*  Кросс-библиотечная смета                                           */
/* ------------------------------------------------------------------ */

describe('calculateEstimate (кросс-библиотечная смета)', () => {
  const params = {
    settings: DEFAULT_SETTINGS,
    catalog: CATALOG,
    colorIds: [0, 1],
    colorAreasM2: [0.6, 0.4],
    shadeIds: ['dn-01', 'uv-177'],
    rugWidthCm: 100,
    rugHeightCm: 100,
    rugAreaM2: 1,
    laborMultiplier: 1,
  };

  it('считает строки по весу и цене ЛИНЕЙКИ НАЙДЕННОГО ОТТЕНКА', () => {
    const estimate = calculateEstimate(params);
    expect(estimate).not.toBeNull();
    if (!estimate) return;

    const [first, second] = estimate.rows;
    // Расход: 1550 г/м² × 1.0 м², запас 15 % → 1550 г; доли 60/40 %.
    expect(first.gramsWithWaste).toBeCloseTo(1069.5, 1);
    expect(second.gramsWithWaste).toBeCloseTo(713, 1);

    // Оттенок «Детской новинки»: моток 100 г, цена 8 BYN.
    expect(first.skeinsExact).toBeCloseTo(10.7, 1);
    expect(first.costByn).toBeCloseTo(85.56, 2);

    // Оттенок «Удачного выбора»: моток 50 г, цена 12 BYN — а не вес/цена
    // выбранной линейки (100 г / 8 BYN), т.е. библиотека учитывается.
    expect(second.skeinsExact).toBeCloseTo(14.26, 2);
    expect(second.costByn).toBeCloseTo(171.12, 2);
    expect(estimate.yarnCostByn).toBeCloseTo(256.68, 2);
  });

  it('возвращает null при некорректных входных данных', () => {
    expect(calculateEstimate({ ...params, colorIds: [] })).toBeNull();
    expect(calculateEstimate({ ...params, rugAreaM2: 0 })).toBeNull();
    expect(calculateEstimate({ ...params, shadeIds: ['dn-01'] })).toBeNull();
  });
});
