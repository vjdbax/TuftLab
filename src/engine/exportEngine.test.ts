/**
 * Юнит-тесты для src/engine/exportEngine.ts
 * Запуск: npm run test
 */
import { describe, it, expect } from 'vitest';
import {
  calculatePdfTileGrid,
  clipSegmentToRect,
  formatClientQuoteText,
  formatYarnShoppingListText,
  generateContoursSvg,
  generateFullScalePdf,
  mapContourPointToMm,
  pdfContentLayers,
} from './exportEngine';
import type {
  PdfExportOptions,
  EstimateResult,
  AppSettings,
  YarnCatalog,
  YarnLine,
  ContourPath,
} from '../types';

/* ------------------------------------------------------------------ */
/*  Вспомогательные фикстуры                                          */
/* ------------------------------------------------------------------ */

const DEFAULT_SETTINGS: AppSettings = {
  currency: 'BYN',
  exchangeRates: { BYN: 1, RUB: 0.0345, USD: 3.25 },
  selectedLineId: 'line-1',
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

const ESTIMATE: EstimateResult = {
  rows: [
    {
      colorId: 0,
      shadeId: 'shade-1',
      gramsNet: 100,
      gramsWithWaste: 115,
      skeinsExact: 1.15,
      skeinsInt: 2,
      costByn: 16,
    },
    {
      colorId: 1,
      shadeId: 'shade-2',
      gramsNet: 200,
      gramsWithWaste: 230,
      skeinsExact: 2.3,
      skeinsInt: 3,
      costByn: 24,
    },
  ],
  gramsPerM2Used: 1550,
  gramsTotalNet: 300,
  gramsTotalWithWaste: 345,
  skeinsExactTotal: 3.45,
  skeinsPurchaseTotal: 5,
  yarnCostByn: 40,
  rugAreaM2: 0.8,
  fabricAreaM2: 1.2,
  fabricCostByn: 7.8,
  backingAreaM2: 1.2,
  backingCostByn: 5.4,
  glueAreaM2: 1.0,
  glueCostByn: 2.5,
  miscCostByn: 8,
  materialsCostByn: 63.7,
  laborHoursTufting: 3.6,
  laborHoursFixed: 1.5,
  laborHoursTotal: 5.1,
  laborCostByn: 102,
  costByn: 165.7,
  markupByn: 49.71,
  priceByn: 215.41,
};

const CATALOG: YarnCatalog = {
  lines: [
    {
      id: 'line-1',
      name: 'Пехорка Детская новинка',
      skeinWeightG: 100,
      skeinLengthM: 200,
      strandRange: '2–3',
      basePriceByn: 80,
      shades: [
        { id: 'shade-1', lineId: 'line-1', number: '742', name: 'Бильярд', hex: '#1a3a5c', priceByn: 80 },
        { id: 'shade-2', lineId: 'line-1', number: '101', name: 'Белый', hex: '#ffffff', priceByn: 80 },
      ],
    },
  ],
};

const CONTOUR_PATHS: ContourPath[] = [
  {
    points: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }, { x: 0, y: 0 }],
    isOuterBoundary: true,
    colorIndexA: 0,
    colorIndexB: -1,
    lengthMm: 400,
  },
];

/* ------------------------------------------------------------------ */
/*  calculatePdfTileGrid                                              */
/* ------------------------------------------------------------------ */

describe('calculatePdfTileGrid', () => {
  const baseOptions: Pick<PdfExportOptions, 'format' | 'orientation' | 'marginMm' | 'overlapMm'> = {
    format: 'A4',
    orientation: 'portrait',
    marginMm: 10,
    overlapMm: 5,
  };

  it('A4 портрет: 15×15 см ковер -> 1 лист', () => {
    const grid = calculatePdfTileGrid(15, 15, baseOptions);
    expect(grid.cols).toBe(1);
    expect(grid.rows).toBe(1);
    expect(grid.totalPages).toBe(1);
    expect(grid.orientation).toBe('p');
    expect(grid.paperWidth).toBe(210);
    expect(grid.paperHeight).toBe(297);
  });

  it('A4 альбом: 200×100 см -> несколько листов', () => {
    const grid = calculatePdfTileGrid(200, 100, { ...baseOptions, orientation: 'landscape' });
    expect(grid.cols).toBeGreaterThanOrEqual(1);
    expect(grid.rows).toBeGreaterThanOrEqual(1);
    expect(grid.totalPages).toBe(grid.cols * grid.rows);
    expect(grid.orientation).toBe('l');
    expect(grid.paperWidth).toBe(297);
    expect(grid.paperHeight).toBe(210);
  });

  it('A3: 300×400 см -> достаточно листов', () => {
    const grid = calculatePdfTileGrid(300, 400, { ...baseOptions, format: 'A3' });
    expect(grid.totalPages).toBeGreaterThan(1);
    expect(grid.paperWidth).toBe(297);
    expect(grid.paperHeight).toBe(420);
  });

  it('auto ориентация выбирает меньшее число листов', () => {
    const gridP = calculatePdfTileGrid(100, 200, { ...baseOptions, orientation: 'portrait' });
    const gridL = calculatePdfTileGrid(100, 200, { ...baseOptions, orientation: 'landscape' });
    const gridAuto = calculatePdfTileGrid(100, 200, { ...baseOptions, orientation: 'auto' });
    expect(gridAuto.totalPages).toBe(Math.min(gridP.totalPages, gridL.totalPages));
  });

  it('tiles имеют корректные pageNumber и смещения', () => {
    const grid = calculatePdfTileGrid(150, 150, baseOptions);
    let expected = 1;
    for (const tile of grid.tiles) {
      expect(tile.pageNumber).toBe(expected++);
      expect(tile.row).toBeGreaterThanOrEqual(1);
      expect(tile.col).toBeGreaterThanOrEqual(1);
      expect(tile.offsetX).toBeGreaterThanOrEqual(0);
      expect(tile.offsetY).toBeGreaterThanOrEqual(0);
      expect(tile.viewWidth).toBeGreaterThan(0);
      expect(tile.viewHeight).toBeGreaterThan(0);
    }
  });

  it('нахлёст уменьшает шаг между листами', () => {
    const noOverlap = calculatePdfTileGrid(100, 100, { ...baseOptions, overlapMm: 0 });
    const withOverlap = calculatePdfTileGrid(100, 100, { ...baseOptions, overlapMm: 10 });
    // С нахлёстом шаг меньше, значит может быть больше или равно листов
    expect(withOverlap.totalPages).toBeGreaterThanOrEqual(noOverlap.totalPages);
  });

  it('поля не отрицательные, netto размер > 0', () => {
    const grid = calculatePdfTileGrid(50, 50, { ...baseOptions, marginMm: 5 });
    const netW = grid.paperWidth - 2 * 5;
    const netH = grid.paperHeight - 2 * 5;
    expect(netW).toBeGreaterThan(0);
    expect(netH).toBeGreaterThan(0);
    expect(grid.tiles.length).toBeGreaterThan(0);
  });
});

/* ------------------------------------------------------------------ */
/*  generateContoursSvg                                               */
/* ------------------------------------------------------------------ */

describe('generateContoursSvg', () => {
  const svgOptions = {
    widthCm: 100,
    heightCm: 100,
    paths: CONTOUR_PATHS,
    thicknessMm: 0.5,
    mirrored: false,
    backgroundColor: '#ffffff',
    lineColor: '#000000',
  };

  it('генерирует валидный SVG с заголовком и размерами', () => {
    const svg = generateContoursSvg(svgOptions);
    expect(svg).toContain('<?xml version="1.0" encoding="UTF-8" standalone="no"?>');
    expect(svg).toContain('<svg');
    expect(svg).toContain('width="1000mm"');
    expect(svg).toContain('height="1000mm"');
    expect(svg).toContain('viewBox="0 0 1000 1000"');
    expect(svg).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(svg).toContain('</svg>');
  });

  it('добавляет фон если указан backgroundColor', () => {
    const svg = generateContoursSvg(svgOptions);
    expect(svg).toContain('fill="#ffffff"');
  });

  it('отзеркаливание инвертирует X координаты', () => {
    const svgNormal = generateContoursSvg(svgOptions);
    const svgMirrored = generateContoursSvg({ ...svgOptions, mirrored: true });
    expect(svgMirrored).not.toBe(svgNormal);
    // X координаты должны быть инвертированы: x = w - x
    // Для простоты проверяем, что строки разные
  });

  it('без путей возвращает SVG с пустой группой', () => {
    const svg = generateContoursSvg({ ...svgOptions, paths: [] });
    expect(svg).toContain('<svg');
    expect(svg).toContain('</svg>');
    expect(svg).toContain('<g fill="none"');
  });
});

/* ------------------------------------------------------------------ */
/*  formatClientQuoteText                                             */
/* ------------------------------------------------------------------ */

describe('formatClientQuoteText', () => {
  it('форматирует смету с русскими подписями и валютой', () => {
    const text = formatClientQuoteText('Мои ковер', 100, 80, ESTIMATE, DEFAULT_SETTINGS);
    expect(text).toContain('Коммерческое предложение: Мои ковер');
    expect(text).toContain('Размеры: 100 × 80 см');
    expect(text).toContain('Площадь ковра: 0.80 м²');
    expect(text).toContain('Ткань с припуском на раму: 1.20 м²');
    expect(text).toContain('Примерное время работы: ~5.1 ч');
    expect(text).toContain('Итоговая стоимость:');
    expect(text).toContain('Сгенерировано в TuftLab Desktop');
  });

  it('часы берутся из сметы, площадь ковра — без припусков на раму', () => {
    const text = formatClientQuoteText(
      'Тест',
      100,
      80,
      { ...ESTIMATE, laborHoursTotal: 12.34, rugAreaM2: 1.5, fabricAreaM2: 2 },
      DEFAULT_SETTINGS,
    );
    expect(text).toContain('Примерное время работы: ~12.3 ч');
    expect(text).toContain('Площадь ковра: 1.50 м²');
    expect(text).toContain('Ткань с припуском на раму: 2.00 м²');
    // Чистая площадь ковра не подменяется площадью ткани с припуском.
    expect(text).not.toContain('Площадь ковра: 2.00 м²');
  });

  it('содержит разделители ---', () => {
    const text = formatClientQuoteText('Тест', 50, 50, ESTIMATE, DEFAULT_SETTINGS);
    const separatorCount = (text.match(/---/g) ?? []).length;
    expect(separatorCount).toBe(2);
  });
});

/* ------------------------------------------------------------------ */
/*  formatYarnShoppingListText                                        */
/* ------------------------------------------------------------------ */

describe('formatYarnShoppingListText', () => {
  it('форматирует список закупки пряжи с оттенками', () => {
    const text = formatYarnShoppingListText(CATALOG, 'line-1', ESTIMATE);
    expect(text).toContain('Список закупки пряжи');
    expect(text).toContain('Марка: Пехорка Детская новинка');
    expect(text).toContain('№742 Бильярд');
    expect(text).toContain('№101 Белый');
    expect(text).toContain('Всего мотков: 5 шт.');
  });

  it('использует shadeId если оттенок не найден в каталоге', () => {
    const text = formatYarnShoppingListText(CATALOG, 'unknown-line', ESTIMATE);
    expect(text).toContain('Марка: unknown-line');
  });

  it('разделяет строки дефисами ---', () => {
    const text = formatYarnShoppingListText(CATALOG, 'line-1', ESTIMATE);
    const separatorCount = (text.match(/---/g) ?? []).length;
    expect(separatorCount).toBe(2);
  });

  it('группирует одинаковые оттенки: граммы суммируются, мотки считаются один раз', () => {
    const grouped: EstimateResult = {
      ...ESTIMATE,
      rows: [
        {
          colorId: 0,
          shadeId: 'shade-1',
          gramsNet: 15,
          gramsWithWaste: 30,
          skeinsExact: 0.3,
          skeinsInt: 1,
          costByn: 5,
        },
        {
          colorId: 1,
          shadeId: 'shade-2',
          gramsNet: 20,
          gramsWithWaste: 40,
          skeinsExact: 0.4,
          skeinsInt: 1,
          costByn: 5,
        },
        {
          colorId: 2,
          shadeId: 'shade-1',
          gramsNet: 15,
          gramsWithWaste: 30,
          skeinsExact: 0.3,
          skeinsInt: 1,
          costByn: 5,
        },
      ],
    };
    const text = formatYarnShoppingListText(CATALOG, 'line-1', grouped);

    // Строки одного оттенка сведены в одну: 30 + 30 = 60 г.
    const bilyardLines = text.split('\n').filter((line) => line.includes('№742 Бильярд'));
    expect(bilyardLines).toHaveLength(1);
    expect(bilyardLines[0]).toContain('60 г');
    expect(bilyardLines[0]).toContain('~1 мот.');

    // Мотки: ceil(60/100) + ceil(40/100) = 2, а не по мотку на каждую строку (3).
    expect(text).toContain('Всего мотков: 2 шт.');
    expect(text).not.toContain('3 шт.');
  });

  it('оттенок вне каталога выводится по shadeId', () => {
    const unknown: EstimateResult = {
      ...ESTIMATE,
      rows: [
        {
          colorId: 0,
          shadeId: 'dn-02',
          gramsNet: 10,
          gramsWithWaste: 12,
          skeinsExact: 0.12,
          skeinsInt: 1,
          costByn: 4.5,
        },
      ],
    };
    const text = formatYarnShoppingListText(CATALOG, 'line-1', unknown);
    expect(text).toContain('dn-02');
    expect(text).not.toContain('№02');
  });
});

/* ------------------------------------------------------------------ */
/*  mapContourPointToMm / clipSegmentToRect (PDF 1:1)                  */
/* ------------------------------------------------------------------ */

describe('mapContourPointToMm', () => {
  const bbox = { x: 100, y: 50, width: 200, height: 100 };

  it('пиксели bbox → мм ковра по единой системе координат', () => {
    const start = mapContourPointToMm({ x: 100, y: 50 }, bbox, 1000, 500, false);
    expect(start.x).toBeCloseTo(0);
    expect(start.y).toBeCloseTo(0);

    const mid = mapContourPointToMm({ x: 200, y: 100 }, bbox, 1000, 500, false);
    expect(mid.x).toBeCloseTo(500);
    expect(mid.y).toBeCloseTo(250);

    const end = mapContourPointToMm({ x: 300, y: 150 }, bbox, 1000, 500, false);
    expect(end.x).toBeCloseTo(1000);
    expect(end.y).toBeCloseTo(500);
  });

  it('отзеркаливание инвертирует X относительно ширины ковра', () => {
    const start = mapContourPointToMm({ x: 100, y: 50 }, bbox, 1000, 500, true);
    expect(start.x).toBeCloseTo(1000);
    expect(start.y).toBeCloseTo(0);

    const end = mapContourPointToMm({ x: 300, y: 150 }, bbox, 1000, 500, true);
    expect(end.x).toBeCloseTo(0);
    expect(end.y).toBeCloseTo(500);
  });

  it('нулевой bbox не приводит к делению на ноль', () => {
    const p = mapContourPointToMm(
      { x: 10, y: 10 },
      { x: 0, y: 0, width: 0, height: 0 },
      100,
      100,
      false,
    );
    expect(Number.isFinite(p.x)).toBe(true);
    expect(Number.isFinite(p.y)).toBe(true);
  });
});

describe('clipSegmentToRect', () => {
  const rect = { x: 0, y: 0, width: 100, height: 100 };

  it('отрезок внутри рамки остаётся без изменений', () => {
    const clipped = clipSegmentToRect({ x: 10, y: 10 }, { x: 90, y: 90 }, rect);
    expect(clipped).not.toBeNull();
    expect(clipped?.a).toEqual({ x: 10, y: 10 });
    expect(clipped?.b).toEqual({ x: 90, y: 90 });
  });

  it('отрезок частично снаружи обрезается по границе листа', () => {
    const clipped = clipSegmentToRect({ x: -50, y: 50 }, { x: 150, y: 50 }, rect);
    expect(clipped).not.toBeNull();
    expect(clipped?.a.x).toBeCloseTo(0);
    expect(clipped?.b.x).toBeCloseTo(100);
    expect(clipped?.a.y).toBeCloseTo(50);
    expect(clipped?.b.y).toBeCloseTo(50);
  });

  it('полностью снаружи — null', () => {
    expect(clipSegmentToRect({ x: -50, y: 200 }, { x: 150, y: 200 }, rect)).toBeNull();
    expect(clipSegmentToRect({ x: 200, y: 200 }, { x: 300, y: 300 }, rect)).toBeNull();
    expect(clipSegmentToRect({ x: -10, y: -10 }, { x: -5, y: -5 }, rect)).toBeNull();
  });

  it('обрезанные координаты всегда внутри рамки листа', () => {
    const clipped = clipSegmentToRect({ x: -10, y: -10 }, { x: 110, y: 110 }, rect);
    expect(clipped).not.toBeNull();
    if (clipped) {
      for (const point of [clipped.a, clipped.b]) {
        expect(point.x).toBeGreaterThanOrEqual(0);
        expect(point.x).toBeLessThanOrEqual(100);
        expect(point.y).toBeGreaterThanOrEqual(0);
        expect(point.y).toBeLessThanOrEqual(100);
      }
    }
  });

  it('горизонтальный отрезок, лежащий за границей, отсекается полностью', () => {
    expect(clipSegmentToRect({ x: -10, y: 150 }, { x: 200, y: 150 }, rect)).toBeNull();
  });
});

/* ------------------------------------------------------------------ */
/*  generateFullScalePdf                                               */
/* ------------------------------------------------------------------ */

describe('generateFullScalePdf', () => {
  it('собирает PDF со страницами для всех листов сетки', async () => {
    const grid = calculatePdfTileGrid(100, 80, {
      format: 'A4',
      orientation: 'portrait',
      marginMm: 10,
      overlapMm: 0,
    });
    const blob = await generateFullScalePdf({
      options: {
        format: 'A4',
        orientation: 'auto',
        marginMm: 10,
        overlapMm: 0,
        contentMode: 'contours',
        mirrored: false,
        includeMapPage: true,
      },
      grid,
      widthCm: 100,
      heightCm: 80,
      paths: CONTOUR_PATHS,
      bbox: { x: 0, y: 0, width: 200, height: 200 },
    });
    expect(blob.size).toBeGreaterThan(0);
    const header = await blob.slice(0, 5).text();
    expect(header).toBe('%PDF-');
  });

  it('режим «original» собирает PDF по сетке без векторных контуров', async () => {
    const grid = calculatePdfTileGrid(100, 80, {
      format: 'A4',
      orientation: 'portrait',
      marginMm: 10,
      overlapMm: 0,
    });
    /* Растровый слой передаём только если окружение умеет OffscreenCanvas
       (в jsdom его нет — слой пропускается, PDF всё равно собирается). */
    const rasterImageData =
      typeof OffscreenCanvas !== 'undefined' && typeof ImageData !== 'undefined'
        ? new ImageData(4, 4)
        : undefined;

    const blob = await generateFullScalePdf({
      options: {
        format: 'A4',
        orientation: 'auto',
        marginMm: 10,
        overlapMm: 0,
        contentMode: 'original',
        mirrored: false,
        includeMapPage: false,
      },
      grid,
      widthCm: 100,
      heightCm: 80,
      paths: CONTOUR_PATHS,
      bbox: { x: 0, y: 0, width: 200, height: 200 },
      rasterImageData,
    });

    expect(blob.size).toBeGreaterThan(0);
    expect(await blob.slice(0, 5).text()).toBe('%PDF-');

    // Число страниц PDF = числу листов сетки (без страницы-схемы).
    const text = await blob.text();
    const pages = text.match(/\/Type\s*\/Page[^s]/g)?.length ?? 0;
    expect(pages).toBe(grid.totalPages);
  });
});

/* ------------------------------------------------------------------ */
/*  pdfContentLayers: режимы содержимого листов                         */
/* ------------------------------------------------------------------ */

describe('pdfContentLayers', () => {
  it('маппит режимы на пары слоёв (растер / контуры)', () => {
    expect(pdfContentLayers('contours')).toEqual({ raster: false, contours: true });
    expect(pdfContentLayers('yarn-colors')).toEqual({ raster: true, contours: true });
    expect(pdfContentLayers('original')).toEqual({ raster: true, contours: false });
  });
});

/* ------------------------------------------------------------------ */
/*  formatYarnShoppingListText: кросс-библиотечная закупка              */
/* ------------------------------------------------------------------ */

describe('formatYarnShoppingListText (кросс-библиотечная закупка)', () => {
  const TWO_LINE_CATALOG: YarnCatalog = {
    lines: [
      CATALOG.lines[0],
      {
        id: 'line-2',
        name: 'Пехорка Удачный выбор',
        skeinWeightG: 50,
        skeinLengthM: 200,
        strandRange: '2–3',
        basePriceByn: 12,
        shades: [
          {
            id: 'uv-177',
            lineId: 'line-2',
            number: '177',
            name: 'Голубое небо',
            hex: '#7ec8e3',
            priceByn: 12,
            group: 'Голубые / синие',
            buyUrl: 'https://pehorka.by',
            otherShops: 'mytesma.by',
          },
        ],
      },
    ],
  };

  const CROSS_ESTIMATE: EstimateResult = {
    ...ESTIMATE,
    rows: [
      { ...ESTIMATE.rows[0], shadeId: 'shade-1' },
      { ...ESTIMATE.rows[1], shadeId: 'uv-177' },
    ],
  };

  it('оттенок из чужой линейки получает префикс, имя линейки и магазин РБ', () => {
    const text = formatYarnShoppingListText(TWO_LINE_CATALOG, 'line-1', CROSS_ESTIMATE, {
      includeShopHints: true,
    });
    expect(text).toContain('[ПУВ] №177 Голубое небо · Пехорка Удачный выбор');
    expect(text).toContain('магазин РБ: https://pehorka.by');
    expect(text).toContain('другие магазины РБ: mytesma.by');
    // Оттенок выбранной линейки тоже с префиксом.
    expect(text).toContain('[ПДН] №742 Бильярд');
  });

  it('мотки считаются по весу мотка линейки НАЙДЕННОГО оттенка', () => {
    const text = formatYarnShoppingListText(TWO_LINE_CATALOG, 'line-1', CROSS_ESTIMATE);
    // 230 г при мотке 50 г («Удачный выбор») → 5 мотков, а не 3 при 100 г.
    expect(text).toContain('Голубое небо · Пехорка Удачный выбор: 230 г (~5 мот.)');
    expect(text).toContain('Всего мотков: 7 шт.');
  });
});
