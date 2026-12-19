/**
 * Чистые алгоритмы подбора пряжи Пехорки и расчёта сметы (гр/м², мотки,
 * материалы, труд, наценка). Все суммы хранятся в BYN и конвертируются
 * в выбранную валюту только на этапе отображения.
 *
 * Модуль не зависит от React: принимает типизированные данные и настройки.
 */
import { deltaE, rgbToLab } from './colorAnalysis';
import type {
  AppSettings,
  CurrencyCode,
  EstimateResult,
  ExchangeRates,
  PaletteColor,
  Rgb,
  YarnCatalog,
  YarnLine,
  YarnMatch,
  YarnShade,
} from '../types';

/** Базовый расход пряжи при высоте ворса 12 мм, г/м² (реалистичный диапазон 1400–1700). */
export const BASE_YARN_GRAMS_PER_M2 = 1550;

/** Эталонная высота ворса для базового расхода, мм. */
export const BASE_PILE_HEIGHT_MM = 12;

/* ------------------------------------------------------------------ */
/*  Цвета и оттенки                                                    */
/* ------------------------------------------------------------------ */

/** Разбирает HEX-код (#rgb либо #rrggbb) в RGB; null, если код некорректен. */
export function parseHexColor(hex: string): { r: number; g: number; b: number } | null {
  const value = hex.trim().replace(/^#/, '');
  if (value.length === 3) {
    const doubled = value[0] + value[0] + value[1] + value[1] + value[2] + value[2];
    return parseHexColor(`#${doubled}`);
  }
  if (value.length !== 6 || !/^[0-9a-fA-F]{6}$/.test(value)) {
    return null;
  }
  return {
    r: parseInt(value.slice(0, 2), 16),
    g: parseInt(value.slice(2, 4), 16),
    b: parseInt(value.slice(4, 6), 16),
  };
}

/** Ищет оттенок по идентификатору в каталоге. */
export function findShade(
  catalog: YarnCatalog,
  shadeId: string,
): { line: YarnLine; shade: YarnShade } | null {
  for (const line of catalog.lines) {
    for (const shade of line.shades) {
      if (shade.id === shadeId) {
        return { line, shade };
      }
    }
  }
  return null;
}

/** Максимальная длина короткого префикса линейки (бейдж в списках). */
export const YARN_LINE_PREFIX_MAX = 4;

/**
 * Генерирует короткий префикс линейки из первых букв слов названия:
 * «Пехорка Детская новинка» → «ПДН», «Пехорка Удачный выбор» → «ПУВ»,
 * «Пехорка Бисерная» → «ПБ». Слова, начинающиеся не с буквы, пропускаются;
 * при пустом результате возвращается пустая строка.
 */
export function yarnLinePrefix(lineName: string): string {
  const words = lineName.trim().split(/\s+/);
  let prefix = '';
  for (const word of words) {
    const first = word.charAt(0);
    if (!/^[A-Za-zА-Яа-яЁё]$/.test(first)) continue;
    prefix += first.toUpperCase();
    if (prefix.length >= YARN_LINE_PREFIX_MAX) break;
  }
  return prefix;
}

/**
 * Обновляет базовую цену линейки и оттенки.
 * `onlyMatchedPrice` (обычно прежняя базовая цена) — пересчитываются только
 * оттенки с этой ценой; без него цена ставится всем оттенкам линейки.
 * Чистая функция: исходная линейка не изменяется.
 */
export function applyLineBasePrice(
  line: YarnLine,
  newBasePrice: number,
  onlyMatchedPrice?: number,
): YarnLine {
  const price = Math.max(0, newBasePrice);
  return {
    ...line,
    basePriceByn: price,
    shades: line.shades.map((shade) =>
      onlyMatchedPrice === undefined || shade.priceByn === onlyMatchedPrice
        ? { ...shade, priceByn: price }
        : shade,
    ),
  };
}

/**
 * Сопоставляет каждый цвет палитры эскиза с ближайшим оттенком пряжи
 * по перцептивной разнице ΔE (CIELAB). Ручное переопределение применяется
 * вызывающей стороной поверх результата.
 */
export function matchColorsToYarn(
  palette: readonly PaletteColor[],
  shades: readonly YarnShade[],
): YarnMatch[] {
  const matches: YarnMatch[] = [];
  for (const color of palette) {
    const source = rgbToLab(color.rgb.r, color.rgb.g, color.rgb.b);
    let best: YarnShade | null = null;
    let bestDist = Number.POSITIVE_INFINITY;
    for (const shade of shades) {
      const rgb = parseHexColor(shade.hex);
      if (!rgb) continue;
      const dist = deltaE(source, rgbToLab(rgb.r, rgb.g, rgb.b));
      if (dist < bestDist) {
        bestDist = dist;
        best = shade;
      }
    }
    if (best) {
      matches.push({
        colorId: color.id,
        shadeId: best.id,
        deltaE: Math.round(bestDist * 100) / 100,
      });
    }
  }
  return matches;
}

/* ------------------------------------------------------------------ */
/*  Расход пряжи                                                       */
/* ------------------------------------------------------------------ */

/**
 * Расход пряжи, г/м².
 * Формула: 1550 г/м² × (высота ворса / 12 мм) × корректирующий коэффициент.
 * Ручной режим возвращает заданный пользователем расход.
 */
export function computeYarnGramsPerM2(
  settings: Pick<
    AppSettings,
    'yarnDensityMode' | 'yarnGramsPerM2' | 'pileHeightMm' | 'yarnDensityFactor'
  >,
): number {
  if (settings.yarnDensityMode === 'manual') {
    return Math.max(0, settings.yarnGramsPerM2);
  }
  const pile = Math.max(0, settings.pileHeightMm);
  const factor = Math.max(0, settings.yarnDensityFactor);
  return BASE_YARN_GRAMS_PER_M2 * (pile / BASE_PILE_HEIGHT_MM) * factor;
}

/* ------------------------------------------------------------------ */
/*  Валюта                                                             */
/* ------------------------------------------------------------------ */

/** Пересчитывает сумму из BYN в указанную валюту по курсам из настроек. */
export function convertFromByn(
  amountByn: number,
  currency: CurrencyCode,
  rates: ExchangeRates,
): number {
  const rate = currency === 'BYN' ? 1 : rates[currency];
  if (!Number.isFinite(rate) || rate <= 0) {
    return amountByn;
  }
  return amountByn / rate;
}

/** Форматирует сумму из BYN в выбранную валюту: «123.45 BYN». */
export function formatMoney(
  amountByn: number,
  currency: CurrencyCode,
  rates: ExchangeRates,
): string {
  const value = convertFromByn(amountByn, currency, rates);
  return `${value.toFixed(2)} ${currency}`;
}

/* ------------------------------------------------------------------ */
/*  Смета                                                              */
/* ------------------------------------------------------------------ */

/** Входные данные расчёта сметы. */
export interface EstimateParams {
  /** Настройки расчётов (цены, режимы, труд). */
  settings: AppSettings;
  /** Каталог пряжи (цены мотков, веса/длины). */
  catalog: YarnCatalog;
  /** Индексы цветов палитры (id), параллельно colorAreasM2 и shadeIds. */
  colorIds: readonly number[];
  /** Площадь каждого цвета, м². */
  colorAreasM2: readonly number[];
  /** Подобранный оттенок для каждого цвета. */
  shadeIds: readonly string[];
  /** Ширина ковра, см. */
  rugWidthCm: number;
  /** Высота ковра, см. */
  rugHeightCm: number;
  /** Чистая площадь ковра, м². */
  rugAreaM2: number;
  /** Коэффициент трудоёмкости из ComplexityReport (1 — без поправки). */
  laborMultiplier: number;
}

function roundTo(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/**
 * Строит подробную смету: пряжа по цветам (граммы, мотки, стоимость),
 * ткань с припуском на раму, подложка, клей, прочие расходники, труд
 * с учётом коэффициента сложности, себестоимость, наценка и итоговая цена.
 * Возвращает null, если данных недостаточно (нет цветов или площади).
 */
export function calculateEstimate(params: EstimateParams): EstimateResult | null {
  const { settings, catalog, colorIds, colorAreasM2, shadeIds, laborMultiplier } = params;

  if (
    colorIds.length === 0 ||
    colorIds.length !== colorAreasM2.length ||
    colorIds.length !== shadeIds.length ||
    !(params.rugAreaM2 > 0) ||
    !(params.rugWidthCm > 0) ||
    !(params.rugHeightCm > 0)
  ) {
    return null;
  }

  let totalColorArea = 0;
  for (const area of colorAreasM2) {
    if (area > 0) totalColorArea += area;
  }
  if (!(totalColorArea > 0)) {
    return null;
  }

  const gramsPerM2 = computeYarnGramsPerM2(settings);
  const wasteFactor = 1 + Math.max(0, settings.yarnWastePercent) / 100;
  const totalNetGrams = params.rugAreaM2 * gramsPerM2;

  /* --- Пряжа по цветам --- */
  const rows = colorIds.map((colorId, index) => {
    const share = Math.max(0, colorAreasM2[index]) / totalColorArea;
    const gramsNet = totalNetGrams * share;
    const gramsWithWaste = gramsNet * wasteFactor;

    const found = findShade(catalog, shadeIds[index]);
    const line = found ? found.line : catalog.lines.find((item) => item.id === settings.selectedLineId) ?? null;
    const priceByn = found ? found.shade.priceByn : line ? line.basePriceByn : 0;
    const skeinWeightG = line && line.skeinWeightG > 0 ? line.skeinWeightG : 1;

    const skeinsExact = gramsWithWaste / skeinWeightG;
    const skeinsInt = gramsWithWaste > 0 ? Math.max(1, Math.ceil(skeinsExact - 1e-9)) : 0;
    const costByn =
      settings.yarnWriteoffMode === 'skeins' ? skeinsInt * priceByn : skeinsExact * priceByn;

    return {
      colorId,
      shadeId: shadeIds[index],
      gramsNet: roundTo(gramsNet, 1),
      gramsWithWaste: roundTo(gramsWithWaste, 1),
      skeinsExact: roundTo(skeinsExact, 2),
      skeinsInt,
      costByn: roundTo(costByn, 2),
    };
  });

  let gramsTotalNet = 0;
  let gramsTotalWithWaste = 0;
  let skeinsExactTotal = 0;
  let skeinsPurchaseTotal = 0;
  let yarnCostByn = 0;
  for (const row of rows) {
    gramsTotalNet += row.gramsNet;
    gramsTotalWithWaste += row.gramsWithWaste;
    skeinsExactTotal += row.skeinsExact;
    skeinsPurchaseTotal += row.skeinsInt;
    yarnCostByn += row.costByn;
  }

  /* --- Ткань с припуском на раму (прямоугольник + припуск с каждой стороны) --- */
  const allowance = Math.max(0, settings.fabricFrameAllowanceCm);
  const fabricAreaM2 =
    ((params.rugWidthCm + 2 * allowance) * (params.rugHeightCm + 2 * allowance)) / 10000;
  const fabricCostByn = fabricAreaM2 * Math.max(0, settings.fabricPricePerM2);

  /* --- Подложка: габарит с тем же припуском --- */
  const backingAreaM2 = fabricAreaM2;
  const backingCostByn = backingAreaM2 * Math.max(0, settings.backingPricePerM2);

  /* --- Клей: по площади или по расходу кг --- */
  const glueAreaM2 = backingAreaM2;
  const glueCostByn =
    settings.glueMode === 'weight'
      ? glueAreaM2 * Math.max(0, settings.glueConsumptionKgPerM2) * Math.max(0, settings.gluePricePerKg)
      : glueAreaM2 * Math.max(0, settings.gluePricePerM2);

  const miscCostByn = Math.max(0, settings.miscCost);
  const materialsCostByn = yarnCostByn + fabricCostByn + backingCostByn + glueCostByn + miscCostByn;

  /* --- Труд: часы набивки × трудоёмкость + фиксированные часы --- */
  const safeMultiplier = laborMultiplier > 0 ? laborMultiplier : 1;
  const laborHoursTufting = params.rugAreaM2 * Math.max(0, settings.laborHoursPerM2) * safeMultiplier;
  const laborHoursFixed = Math.max(0, settings.laborFixedHours);
  const laborHoursTotal = laborHoursTufting + laborHoursFixed;
  const laborCostByn = laborHoursTotal * Math.max(0, settings.hourlyRate);

  /* --- Себестоимость, наценка, итоговая цена --- */
  const costByn = materialsCostByn + laborCostByn;
  const markupByn = costByn * (Math.max(0, settings.markupPercent) / 100);
  const priceByn = costByn + markupByn;

  return {
    rows,
    gramsPerM2Used: roundTo(gramsPerM2, 1),
    gramsTotalNet: roundTo(gramsTotalNet, 1),
    gramsTotalWithWaste: roundTo(gramsWithWasteTotal(rows), 1),
    skeinsExactTotal: roundTo(skeinsExactTotal, 2),
    skeinsPurchaseTotal,
    yarnCostByn: roundTo(yarnCostByn, 2),
    rugAreaM2: roundTo(params.rugAreaM2, 3),
    fabricAreaM2: roundTo(fabricAreaM2, 3),
    fabricCostByn: roundTo(fabricCostByn, 2),
    backingAreaM2: roundTo(backingAreaM2, 3),
    backingCostByn: roundTo(backingCostByn, 2),
    glueAreaM2: roundTo(glueAreaM2, 3),
    glueCostByn: roundTo(glueCostByn, 2),
    miscCostByn: roundTo(miscCostByn, 2),
    materialsCostByn: roundTo(materialsCostByn, 2),
    laborHoursTufting: roundTo(laborHoursTufting, 2),
    laborHoursFixed: roundTo(laborHoursFixed, 2),
    laborHoursTotal: roundTo(laborHoursTotal, 2),
    laborCostByn: roundTo(laborCostByn, 2),
    costByn: roundTo(costByn, 2),
    markupByn: roundTo(markupByn, 2),
    priceByn: roundTo(priceByn, 2),
  };
}

/** Сумма граммов с запасом по строкам (с точностью до 0.1 г). */
function gramsWithWasteTotal(rows: readonly { gramsWithWaste: number }[]): number {
  let total = 0;
  for (const row of rows) {
    total += row.gramsWithWaste;
  }
  return total;
}

/* ------------------------------------------------------------------ */
/*  Живая перекраска холста (цвета выбранной пряжи)                    */
/* ------------------------------------------------------------------ */

/** Входные данные сборки палитры отображения холста. */
export interface DisplayPaletteParams {
  /** Квантизованные цвета эскиза, индекс = id цвета в colorMap. */
  basePalette: readonly Rgb[];
  /** HEX-код оттенка выбранной пряжи по id цвета (автоподбор или ручная замена). */
  shadeHexByColorId: Readonly<Record<number, string>>;
  /** Ручной HEX-цвет, выбранный пользователем, по id цвета. */
  customHexByColorId: Readonly<Record<number, string>>;
  /** true — показывать цвета выбранной пряжи; false — оригинальные цвета эскиза. */
  useYarnColors: boolean;
}

/**
 * Собирает палитру для режима «Цвета пряжи» (холст, проектор, интерьер,
 * PNG-экспорт): цвет выбранного оттенка пряжи, затем ручной пользовательский
 * цвет, затем цвет квантизации эскиза. При `useYarnColors = false` возвращаются
 * оригинальные цвета эскиза — для сравнения «до/после».
 *
 * Чистая функция: входные массивы не изменяются.
 */
export function buildDisplayPalette(params: DisplayPaletteParams): Rgb[] {
  const { basePalette, shadeHexByColorId, customHexByColorId, useYarnColors } = params;
  return basePalette.map((rgb, id) => {
    if (!useYarnColors) return rgb;
    const custom = customHexByColorId[id];
    if (custom) {
      const parsedCustom = parseHexColor(custom);
      if (parsedCustom) return parsedCustom;
    }
    const shadeHex = shadeHexByColorId[id];
    if (shadeHex) {
      const parsedShade = parseHexColor(shadeHex);
      if (parsedShade) return parsedShade;
    }
    return rgb;
  });
}
