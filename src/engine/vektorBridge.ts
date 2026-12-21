/**
 * Мост между конвейером векторной трассировки (src/engine/vektor/) и TuftLab.
 * Чистый TypeScript, не зависит от React.
 *
 * Пайплайн:
 *   1. Копируем ImageData → обнуляем альфу там, где rugMask[i] === 0
 *      (строго сохраняем удаление фона и «Волшебную палочку»).
 *   2. preprocessRasterForTracing — Bilateral + суперсемплирование.
 *   3. quantizeImageData — квантование цветов (с customPalette при наличии).
 *   4. traceQuantizedToDocument — VectorDocument с кривыми Безье.
 *
 * Возвращает:
 *   1) vectorDoc — векторный документ (слои с кривыми Безье, subpathsToSvgPathD).
 *   2) palette — синхронизированная палитра PaletteColor[] (площади см²/м², % внутри rugMask).
 *   3) colorMap — Int16Array в координатах рабочего изображения (−1 вне rugMask).
 *   4) contourVectorDoc — единый контурный документ: одна Безье-цепь на каждую
 *      общую границу двух цветов (без двойных переплетённых линий), для
 *      режима «Контуры» и SVG-экспорта контуров.
 *   5) contours — гладкие полилинии, дискретизированные из contourVectorDoc.
 *
 * Также предоставляет recolorVectorDocument для мгновенной перекраски слоёв
 * при выборе оттенка Пехорки или ручного цвета.
 */

import type {
  ContourPath,
  PaletteColor,
} from '../types';
import type { BoundingBox } from './imageMask';
import type {
  TraceSettings,
  VectorDocument,
} from './vektor/types';
import {
  preprocessRasterForTracing,
  type PreprocessedRaster,
} from './vektor/preprocess';
import {
  estimateOptimalColorCount,
  hexToRgb,
  quantizeImageData,
  type QuantizedResult,
} from './vektor/quantize';
import {
  traceQuantizedToDocument,
  dissolveSmallLabelComponents,
  maskBackgroundLabels,
  createSmallIslandGuard,
  resolveMinIslandPixels,
  type SmallIslandGuard,
} from './vektor/trace';
import {
  filterBoundaryChainsWithJunctionProtection,
  CONTOUR_MIN_OPEN_LENGTH_WORKING_PX,
  CONTOUR_MIN_CLOSED_PERIMETER_WORKING_PX,
  CONTOUR_MIN_CLOSED_AREA_WORKING_PX2,
  CONTOUR_FILTER_MIN_WORKING_DIM,
} from './vektor/contourChainFilter';
import { detectHighDetailGridMask } from './detailGridAnalysis';
import {
  scaleVectorDocument,
  evaluateCubicBezier,
  compressCollinearPreserveCorners,
  fitOpenChainToBezierAnchors,
  fitClosedLoopToBezierAnchors,
} from './vektor/geometry';
import type { CurveFitOptions } from './vektor/geometry';
import type { VectorLayer, VectorPath, Point2D } from './vektor/types';
import type {
  VectorizationDiagnostics,
  VectorizationDiagnosticsSink,
} from './vektor/diagnostics/types';

/* ------------------------------------------------------------------ */
/*  Вспомогательные утилиты                                            */
/* ------------------------------------------------------------------ */

/** Число ячеек маски, равных 1 (диагностика high-detail). */
function countMaskCells(mask: Uint8Array): number {
  let n = 0;
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] === 1) n++;
  }
  return n;
}

function hexToRgbTuple(hex: string): { r: number; g: number; b: number } {
  const { r, g, b } = hexToRgb(hex);
  return { r, g, b };
}

/** Минимальный потолок растра, если на эскизе есть мелкие детали (буквы, значки), px. */
const FINE_DETAIL_MIN_TRACE_DIM = 800;

/**
 * Единая точка приведения векторного документа из координат prep-раста
 * (после downsample и суперсемплирования) в координаты рабочего изображения.
 *
 * Канонический контракт геометрии TuftLab: `vectorDoc`, `contourVectorDoc` и
 * `contours` всегда заданы в пикселях рабочего растра (0..width, 0..height) —
 * в той же системе, что `BoundingBox`, `rugMask` и `colorMap`. Конкретный
 * коэффициент суперсемплирования влияет только на качество трассировки и не
 * должен менять физические размеры и координаты результата.
 */
function toWorkingRasterDocument(
  doc: VectorDocument,
  workingWidth: number,
  workingHeight: number
): VectorDocument {
  if (doc.width <= 0 || doc.height <= 0) return doc;
  const scaleX = workingWidth / doc.width;
  const scaleY = workingHeight / doc.height;
  if (scaleX === 1 && scaleY === 1) return doc;
  const scaled = scaleVectorDocument(doc, scaleX, scaleY);
  return { ...scaled, width: workingWidth, height: workingHeight };
}

/* ------------------------------------------------------------------ */
/*  runVektorTrace                                                     */
/* ------------------------------------------------------------------ */

/**
 * Качественное уменьшение RGBA методом усреднения по площади (area-average):
 * каждый выходной пиксель — среднее всех входных пикселей его блока, поэтому
 * диагонали и тонкие линии не покрываются «лесенкой» в отличие от nearest-neighbor.
 *
 * Альфа остаётся строго чёрно-белой (0 или 255): блок считается закрытым,
 * если внутри него не меньше половины непрозрачных пикселей, — край rugMask
 * не расплывается, а контур совпадает с маской.
 */
export function downsampleRgba(
  src: Uint8ClampedArray,
  sw: number,
  sh: number,
  dw: number,
  dh: number
): Uint8ClampedArray {
  const dst = new Uint8ClampedArray(dw * dh * 4);
  for (let y = 0; y < dh; y++) {
    const sy0 = Math.floor((y * sh) / dh);
    const sy1 = Math.max(sy0 + 1, Math.floor(((y + 1) * sh) / dh));
    for (let x = 0; x < dw; x++) {
      const sx0 = Math.floor((x * sw) / dw);
      const sx1 = Math.max(sx0 + 1, Math.floor(((x + 1) * sw) / dw));
      const di = (y * dw + x) * 4;

      let sumR = 0;
      let sumG = 0;
      let sumB = 0;
      let covered = 0;
      let total = 0;
      for (let sy = sy0; sy < sy1; sy++) {
        const rowBase = sy * sw;
        for (let sx = sx0; sx < sx1; sx++) {
          const si = (rowBase + sx) * 4;
          total++;
          if (src[si + 3] < 128) continue;
          sumR += src[si];
          sumG += src[si + 1];
          sumB += src[si + 2];
          covered++;
        }
      }

      if (covered === 0) continue; // полностью прозрачный блок остаётся пустым
      dst[di] = Math.round(sumR / covered);
      dst[di + 1] = Math.round(sumG / covered);
      dst[di + 2] = Math.round(sumB / covered);
      dst[di + 3] = covered * 2 >= total ? 255 : 0;
    }
  }
  return dst;
}

export interface RunVektorTraceOptions {
  imageData: ImageData;
  rugMask: Uint8Array;
  widthCm: number;
  heightCm: number;
  boundingBox: BoundingBox | null;
  settings: Partial<TraceSettings>;
  /**
   * Необязательный коллектор диагностики (TASK 008). По умолчанию null —
   * диагностика выключена: ни один диагностический блок не выполняется,
   * результат и производительность не меняются.
   */
  diagnostics?: VectorizationDiagnostics | null;
}

/**
 * Запускает полный пайплайн трассировки и возвращает синхронизированные
 * векторный документ, контурный документ, палитру, карту цветов и полилинии контуров.
 */
export function runVektorTrace(
  options: RunVektorTraceOptions
): {
  vectorDoc: VectorDocument;
  contourVectorDoc: VectorDocument;
  palette: PaletteColor[];
  colorMap: Int16Array;
  contours: ContourPath[];
} {
  const { imageData, rugMask, widthCm, heightCm, boundingBox, settings } = options;
  const diag: VectorizationDiagnostics | null = options.diagnostics ?? null;
  diag?.beginRun();
  diag?.recordImage({
    name: 'original',
    width: imageData.width,
    height: imageData.height,
    data: imageData.data,
  });

  // 1) Копируем RGBA и обнуляем альфу там, где маска ковра === 0.
  diag?.pushStage('inputPrep');
  const rgba = new Uint8ClampedArray(imageData.data);
  const width = imageData.width;
  const height = imageData.height;
  const total = width * height;
  for (let i = 0; i < total; i++) {
    if (rugMask[i] === 0) {
      rgba[i * 4 + 3] = 0;
    }
  }
  diag?.popStage();

  // 2) Масштабируем до maxTraceDimension перед предобработкой, чтобы не блокировать UI.
  const ss = settings.supersampleFactor ?? 2;
  const preserveDetails = settings.preserveSmallDetails ?? true;
  let hasFineDetail = false;
  if (preserveDetails) {
    diag?.pushStage('highDetailAnalysis');
    const inputDetailMask = detectHighDetailGridMask(rgba, width, height);
    diag?.popStage();
    hasFineDetail = inputDetailMask.includes(1);
    if (diag) diag.addCount('highDetailCellsInput', countMaskCells(inputDetailMask));
  }
  const baseMaxDim = settings.maxTraceDimension ?? 640;
  const maxTraceDim =
    ss >= 4
      ? Math.min(baseMaxDim, 380)
      : Math.max(Math.min(baseMaxDim, 640), hasFineDetail ? FINE_DETAIL_MIN_TRACE_DIM : 0);
  const maxSrcDim = Math.max(width, height);
  let traceRgba: Uint8ClampedArray = rgba;
  let traceW = width;
  let traceH = height;
  if (maxSrcDim > maxTraceDim && maxTraceDim > 0) {
    diag?.pushStage('downsample');
    const ratio = maxTraceDim / maxSrcDim;
    traceW = Math.max(1, Math.round(width * ratio));
    traceH = Math.max(1, Math.round(height * ratio));
    traceRgba = downsampleRgba(rgba, width, height, traceW, traceH);
    diag?.popStage();
  }
  diag?.pushStage('preprocess');
  const preprocessed: PreprocessedRaster = preprocessRasterForTracing(traceRgba, traceW, traceH, {
    bilateralFilter: settings.bilateralFilter ?? true,
    bilateralStrength: settings.bilateralStrength ?? 55,
    supersampleFactor: ss,
  });
  diag?.popStage();
  if (diag?.captureImages) {
    diag.recordImage({
      name: 'preprocessed',
      width: preprocessed.width,
      height: preprocessed.height,
      data: preprocessed.rgba,
    });
  }

  const prepWidth = preprocessed.width;
  const prepHeight = preprocessed.height;
  const prepTotal = prepWidth * prepHeight;

  /* Маска мелкой детализации в координатах prep-раста: защищает буквы и значки
     от растворения и даёт редким акцентным цветам шанс стать центроидом. */
  let highDetailMask: Uint8Array | null = null;
  if (preserveDetails && hasFineDetail) {
    diag?.pushStage('highDetailAnalysis');
    highDetailMask = detectHighDetailGridMask(preprocessed.rgba, prepWidth, prepHeight);
    diag?.popStage();
    if (diag) diag.addCount('highDetailCellsPrep', countMaskCells(highDetailMask));
  }

  // 3) Автоопределение числа цветов, если нужно.
  let colorCount = settings.colorCount ?? 5;
  if (settings.autoColorCount !== false) {
    diag?.pushStage('colorCountEstimation');
    colorCount = estimateOptimalColorCount(
      preprocessed.rgba,
      prepWidth,
      prepHeight,
      settings.globalColorSensitivity ?? 55,
      settings.grayscaleMode ?? false,
      highDetailMask
    );
    colorCount = Math.max(2, Math.min(16, colorCount));
    diag?.popStage();
  }

  // 4) Квантование.
  diag?.pushStage('quantization');
  const quantized: QuantizedResult = quantizeImageData(
    preprocessed.rgba,
    prepWidth,
    prepHeight,
    colorCount,
    {
      /* За удаление фона отвечает исключительно rugMask (шаг 1 уже обнулил
         альфу вне маски). Отключаем автофон, чтобы после удаления крайнего
         цвета VektorLab не вырезал его как «фон» и не оставлял дыр. */
      ignoreBackground: false,
      despeckle: settings.despeckle ?? true,
      globalColorSensitivity: settings.globalColorSensitivity ?? 55,
      grayscaleMode: settings.grayscaleMode ?? false,
      customPalette: settings.customPalette ?? null,
      highDetailMask,
    }
  );
  diag?.popStage();

  // 5) Трассировка в VectorDocument.
  const mergedSettings: TraceSettings = {
    autoColorCount: settings.autoColorCount ?? true,
    colorCount: settings.colorCount ?? 5,
    grayscaleMode: settings.grayscaleMode ?? false,
    globalColorSensitivity: settings.globalColorSensitivity ?? 55,
    customPalette: settings.customPalette ?? null,
    supersampleFactor: settings.supersampleFactor ?? 2,
    bilateralFilter: settings.bilateralFilter ?? true,
    bilateralStrength: settings.bilateralStrength ?? 55,
    thinDetailStrokes: settings.thinDetailStrokes ?? true,
    thinDetailSensitivity: settings.thinDetailSensitivity ?? 60,
    topologyMode: settings.topologyMode ?? 'cutout',
    curveMode: settings.curveMode ?? 'auto',
    smoothing: settings.smoothing ?? 60,
    detailThreshold: settings.detailThreshold ?? 12,
    simplifyTolerance: settings.simplifyTolerance ?? 1.0,
    cornerAngle: settings.cornerAngle ?? 55,
    /* Фон определяет rugMask: квантование и трассировка не вырезают цвет. */
    ignoreBackground: false,
    despeckle: settings.despeckle ?? true,
    maxTraceDimension: settings.maxTraceDimension ?? 640,
    preserveSmallDetails: preserveDetails,
    contourMode: settings.contourMode ?? 'fill',
    contourStrokeWidth: settings.contourStrokeWidth ?? 2,
    contourStrokeColor: settings.contourStrokeColor ?? '#0F172A',
    imageOutlineEnabled: settings.imageOutlineEnabled ?? false,
    imageOutlineOffset: settings.imageOutlineOffset ?? 10,
    imageOutlineWidth: settings.imageOutlineWidth ?? 3,
    imageOutlineColor: settings.imageOutlineColor ?? '#3B82F6',
  };

  const rawVectorDoc: VectorDocument = traceQuantizedToDocument(
    quantized,
    prepWidth,
    prepHeight,
    mergedSettings,
    'Векторный макет',
    preprocessed.scaleFactor,
    highDetailMask,
    diag ?? undefined
  );
  /* Оба документа строятся в координатах prep-раста (traceW·scale × traceH·scale).
     Переводим их в рабочий растр одним коэффициентом working / prep — без
     зависимости от того, включён ли supersampling и был ли downsample. */
  diag?.pushStage('documentAssembly');
  const vectorDoc = toWorkingRasterDocument(rawVectorDoc, width, height);
  diag?.popStage();

  /* 5b) Единый контурный документ: топологический граф общих границ цветов
     (каждое ребро между A и B ровно один раз) — без двойных переплетённых
     линий, свойственных слоевому рисованию. Строится в координатах prep-раста
     и приводится к рабочему растру тем же правилом, что и vectorDoc. */
  const rawContourDoc: VectorDocument = buildSingleLineBezierContours(
    quantized,
    rugMask,
    {
      settings: mergedSettings,
      highDetailMask,
      scaleFactor: preprocessed.scaleFactor,
      sourceWidth: width,
      sourceHeight: height,
      traceWidth: traceW,
      traceHeight: traceH,
      documentName: 'Контуры',
    },
    diag ?? undefined
  );
  diag?.pushStage('documentAssembly');
  const contourVectorDoc = toWorkingRasterDocument(rawContourDoc, width, height);

  /* 6–7) Палитра и карта цветов — напрямую из ярлыков квантования.
     Каждый пиксель рабочего изображения сопоставляется с пикселем
     prep-раста по геометрии даунскейла и суперсемплирования и берёт его
     ярлык `quantized.labels` — тот же, из которого построены векторные
     слои. Поэтому цвета палитры, растровая карта и слои совпадают
     полностью, а «лесенка» nearest-перебора по RGB исчезает. */
  const labels = quantized.labels;
  const quantPalette = quantized.palette; // string[] HEX
  const outerBackgroundMask = quantized.outerBackgroundMask;
  const backgroundClusterIndex = quantized.backgroundClusterIndex;

  /* Геометрия соответствия: рабочий пиксель → трассировочный → prep.
     Используем фактический коэффициент prep-раста (а не запрошенный),
     чтобы маппинг совпадал с реальными размерами preprocessed.rgba. */
  const prepScale = preprocessed.scaleFactor;
  const colToPrepX = new Int32Array(width);
  for (let x = 0; x < width; x++) {
    const traceX = Math.min(traceW - 1, Math.floor(((x + 0.5) * traceW) / width));
    colToPrepX[x] = Math.min(prepWidth - 1, traceX * prepScale + (prepScale >> 1));
  }
  const rowToPrepOffset = new Int32Array(height);
  for (let y = 0; y < height; y++) {
    const traceY = Math.min(traceH - 1, Math.floor(((y + 0.5) * traceH) / height));
    rowToPrepOffset[y] = Math.min(prepHeight - 1, traceY * prepScale + (prepScale >> 1)) * prepWidth;
  }

  /* Ярлык квантования пикселя рабочего изображения (−1 — фон ковра). */
  const clusterLabelAt = (x: number, y: number): number => {
    const prepIndex = rowToPrepOffset[y] + colToPrepX[x];
    const label = labels[prepIndex];
    if (label < 0) return -1;
    if (outerBackgroundMask) {
      return outerBackgroundMask[prepIndex] === 1 ? -1 : label;
    }
    if (backgroundClusterIndex !== null && label === backgroundClusterIndex) return -1;
    return label;
  };

  // Общее число пикселей внутри rugMask (для процентов и площадей).
  let maskPixels = 0;
  const clusterCounts = new Int32Array(quantPalette.length);
  const clusterColorMap = new Int16Array(total);
  for (let y = 0; y < height; y++) {
    const rowBase = y * width;
    for (let x = 0; x < width; x++) {
      const i = rowBase + x;
      if (rugMask[i] !== 1) {
        clusterColorMap[i] = -1;
        continue;
      }
      maskPixels++;
      const label = clusterLabelAt(x, y);
      clusterColorMap[i] = label;
      if (label >= 0) clusterCounts[label]++;
    }
  }

  // Физический размер одного пикселя в см.
  const cmPerPxX = boundingBox && boundingBox.width > 0 ? widthCm / boundingBox.width : 1;
  const cmPerPxY = boundingBox && boundingBox.height > 0 ? heightCm / boundingBox.height : 1;

  /* Палитра: только кластеры, реально занявшие пиксели ковра, — ровно те,
     что породили слои vectorDoc. Id палитры перенумеровываются подряд. */
  const palette: PaletteColor[] = [];
  const clusterToPalette = new Int32Array(quantPalette.length).fill(-1);
  for (let clusterIdx = 0; clusterIdx < quantPalette.length; clusterIdx++) {
    const count = clusterCounts[clusterIdx];
    if (count <= 0) continue;
    const hex = quantPalette[clusterIdx];
    const rgb = hexToRgbTuple(hex);
    const areaCm2 = count * cmPerPxX * cmPerPxY;
    clusterToPalette[clusterIdx] = palette.length;
    palette.push({
      id: palette.length,
      rgb,
      hex,
      pixelCount: count,
      percent: maskPixels > 0 ? (count / maskPixels) * 100 : 0,
      areaCm2,
      areaM2: areaCm2 / 10000,
      variance: 0,
      locked: false,
    });
  }

  // Переносим ярлыки кластеров в индексы палитры (−1 остаётся фоном).
  const colorMap = new Int16Array(total);
  for (let i = 0; i < total; i++) {
    const label = clusterColorMap[i];
    colorMap[i] = label >= 0 ? clusterToPalette[label] : -1;
  }

  // 8) Дискретизируем кривые Безье из contourVectorDoc в полилинии ContourPath[]:
  //    ровно одна полилиния на границу, без дублей от соседних слоёв.
  const contours: ContourPath[] = vectorDocToContours(
    contourVectorDoc,
    widthCm,
    heightCm,
    boundingBox
  );
  diag?.popStage(); // documentAssembly (контурный документ + палитра + colorMap + contours)

  /* Диагностика (TASK 008): финализация метрик. Вызывается только при
     явно переданном коллекторе; на результат не влияет. */
  diag?.endRun();
  diag?.complete({
    input: { width, height, data: imageData.data },
    rugMask,
    trace: { width: traceW, height: traceH },
    prep: {
      width: prepWidth,
      height: prepHeight,
      scaleFactor: preprocessed.scaleFactor,
    },
    colorCount: {
      requested: settings.colorCount ?? 5,
      actual: colorCount,
      auto: settings.autoColorCount !== false,
    },
    quantized,
    clusterToPalette,
    palette,
    colorMap,
    vectorDoc,
    contourVectorDoc,
    contours,
    settings: mergedSettings,
  });

  return { vectorDoc, contourVectorDoc, palette, colorMap, contours };
}

/* ------------------------------------------------------------------ */
/*  buildSingleLineBezierContours                                      */
/* ------------------------------------------------------------------ */

export interface SingleLineContourOptions {
  /** Параметры трассировки: curveMode, simplifyTolerance, cornerAngle, detailThreshold. */
  settings: Partial<TraceSettings>;
  /** Маска зон мелкой детализации в координатах prep-раста (или null). */
  highDetailMask?: Uint8Array | null;
  /** Коэффициент суперсемплинга prep-раста (areaScale = scaleFactor²). */
  scaleFactor: number;
  /** Размер рабочего растра, в котором задан rugMask. */
  sourceWidth: number;
  sourceHeight: number;
  /** Трассировочный растр (после даунскейла, до суперсемплинга) — для обратного маппинга маски. */
  traceWidth: number;
  traceHeight: number;
  /** Имя результирующего документа. */
  documentName?: string;
}

/** Доля пикселей ковра, ниже которой кластер считается кандидатом на кайму. */
const FRINGE_MAX_AREA_SHARE = 0.04;
/** Доля пикселей кластера с соседом другого цвета в радиусе, начиная с которой он — кайма. */
const FRINGE_MIN_EDGE_SHARE = 0.8;
/** Допуск промежуточности: расстояние до отрезка «цвет A — цвет B» в долях его длины. */
const FRINGE_MAX_MIX_DISTANCE_RATIO = 0.25;

interface RgbColour {
  r: number;
  g: number;
  b: number;
}

function colourDistanceSquared(a: RgbColour, b: RgbColour): number {
  const dr = a.r - b.r;
  const dg = a.g - b.g;
  const db = a.b - b.b;
  return dr * dr + dg * dg + db * db;
}

/**
 * Лежит ли цвет близко к отрезку между двумя соседними цветами в RGB: такой цвет —
 * смесь (антиалиасинг), а не самостоятельная деталь. Чёрный ус на белом/жёлтом
 * далёк от отрезка и остаётся.
 */
function isIntermediateColour(colour: RgbColour, a: RgbColour, b: RgbColour): boolean {
  const abr = b.r - a.r;
  const abg = b.g - a.g;
  const abb = b.b - a.b;
  const lengthSquared = abr * abr + abg * abg + abb * abb;
  if (lengthSquared <= 0) return false;
  const t = Math.max(
    0,
    Math.min(
      1,
      ((colour.r - a.r) * abr + (colour.g - a.g) * abg + (colour.b - a.b) * abb) / lengthSquared
    )
  );
  const nearest: RgbColour = { r: a.r + t * abr, g: a.g + t * abg, b: a.b + t * abb };
  const maxDistance = FRINGE_MAX_MIX_DISTANCE_RATIO * Math.sqrt(lengthSquared);
  return colourDistanceSquared(colour, nearest) <= maxDistance * maxDistance;
}

/**
 * Подавляет антиалиасинговую кайму шириной 1–3 px между двумя цветами (в prep-растре
 * при суперсемплинге кайма шире 1 px). Окно поиска — `radius` пикселей. Кластер —
 * кайма, если одновременно:
 *  1) занимает < 4% пикселей ковра;
 *  2) ≥ 80% его пикселей имеют соседа другого цвета в радиусе `radius`;
 *  3) граничит с ≥ 2 более крупными цветами;
 *  4) его цвет промежуточный между двумя самыми частыми крупными соседями.
 * Пиксели каймы заменяются на ближайший по цвету не-каймовый не-фоновый сосед
 * в том же окне. Контрастная тонкая деталь (чёрный ус на светлом фоне) не проходит
 * правило 4 и сохраняется.
 */
export function suppressAntialiasFringe(
  labels: Int16Array,
  width: number,
  height: number,
  palette: readonly string[],
  radius: number
): Int16Array {
  let maxLabel = -1;
  for (let i = 0; i < labels.length; i++) {
    if (labels[i] > maxLabel) maxLabel = labels[i];
  }
  if (maxLabel < 0) return labels;

  const reach = Math.max(1, Math.round(radius));
  const clusterCount = maxLabel + 1;
  const pixelCount = new Int32Array(clusterCount);
  let rugPixels = 0;
  for (let i = 0; i < labels.length; i++) {
    const label = labels[i];
    if (label < 0) continue;
    pixelCount[label]++;
    rugPixels++;
  }

  const isCandidate = new Uint8Array(clusterCount);
  let hasCandidate = false;
  for (let label = 0; label < clusterCount; label++) {
    if (pixelCount[label] > 0 && pixelCount[label] < FRINGE_MAX_AREA_SHARE * rugPixels) {
      isCandidate[label] = 1;
      hasCandidate = true;
    }
  }
  if (!hasCandidate) return labels;

  /* Для кандидатов: сколько пикселей имеют соседа другого цвета и голоса соседей. */
  const edgePixels = new Int32Array(clusterCount);
  const neighbourVotes = new Map<number, Map<number, number>>();
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      const label = labels[idx];
      if (label < 0 || isCandidate[label] !== 1) continue;

      let votes = neighbourVotes.get(label);
      if (!votes) {
        votes = new Map<number, number>();
        neighbourVotes.set(label, votes);
      }
      let hasDifferent = false;
      for (let dy = -reach; dy <= reach; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= height) continue;
        for (let dx = -reach; dx <= reach; dx++) {
          const nx = x + dx;
          if (nx < 0 || nx >= width) continue;
          if (dx === 0 && dy === 0) continue;
          const nl = labels[ny * width + nx];
          if (nl === label) continue;
          hasDifferent = true;
          if (nl >= 0) votes.set(nl, (votes.get(nl) ?? 0) + 1);
        }
      }
      if (hasDifferent) edgePixels[label]++;
    }
  }

  const parseColour = (label: number): RgbColour | null => {
    const hex = palette[label];
    if (hex === undefined) return null;
    return hexToRgbTuple(hex);
  };

  const isFringe = new Uint8Array(clusterCount);
  let fringeFound = false;
  for (let label = 0; label < clusterCount; label++) {
    if (isCandidate[label] !== 1) continue;
    const count = pixelCount[label];
    if (edgePixels[label] < FRINGE_MIN_EDGE_SHARE * count) continue;
    const votes = neighbourVotes.get(label);
    if (!votes) continue;

    const larger = [...votes.entries()]
      .filter(([nl]) => pixelCount[nl] > count)
      .sort((p, q) => q[1] - p[1]);
    if (larger.length < 2) continue;

    const own = parseColour(label);
    const first = parseColour(larger[0][0]);
    const second = parseColour(larger[1][0]);
    if (!own || !first || !second) continue;
    if (!isIntermediateColour(own, first, second)) continue;

    isFringe[label] = 1;
    fringeFound = true;
  }
  if (!fringeFound) return labels;

  const out = new Int16Array(labels);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      const label = labels[idx];
      if (label < 0 || isFringe[label] !== 1) continue;

      const own = parseColour(label);
      if (!own) continue;
      let bestLabel = -1;
      let bestDistance = Infinity;
      for (let dy = -reach; dy <= reach; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= height) continue;
        for (let dx = -reach; dx <= reach; dx++) {
          const nx = x + dx;
          if (nx < 0 || nx >= width) continue;
          const nl = labels[ny * width + nx];
          if (nl < 0 || isFringe[nl] === 1) continue;
          const colour = parseColour(nl);
          if (!colour) continue;
          const distance = colourDistanceSquared(own, colour);
          if (distance < bestDistance) {
            bestDistance = distance;
            bestLabel = nl;
          }
        }
      }
      if (bestLabel >= 0) out[idx] = bestLabel;
    }
  }
  return out;
}

/**
 * Строит единый контурный документ по топологическому графу общих границ:
 *
 *  1. Ярлыки квантования маскируются фоном и `rugMask`, микро-пятна меньше
 *     `detailThreshold * areaScale` растворяются в соседе.
 *  2. Каждая общая граница двух пикселей (правая/нижняя граница) становится
 *     ровно одним ребром графа — ребро между A и B регистрируется один раз,
 *     поэтому двойных переплетённых линий не бывает ни в cutout, ни в stacking,
 *     и тонкие штрихи (`thinDetailStrokes`) сюда не попадают.
 *  3. Граф разрежается в узлах (степень ≠ 2) до открытых цепей и петель.
 *  4. Каждая цепь сглаживается (Chaikin) и подгоняется под кривые Безье с
 *     фиксацией концов в узлах, петли — по `curveMode`/`simplifyTolerance`/
 *     `cornerAngle`.
 *
 * Результат — документ в координатах prep-раста: один путь (`fill: 'none'`)
 * на каждую границу. Масштабирование до рабочих координат выполняет вызывающий
 * код тем же коэффициентом, что и `vectorDoc`.
 */
export function buildSingleLineBezierContours(
  quantized: QuantizedResult,
  rugMask: Uint8Array | null,
  options: SingleLineContourOptions,
  diagnostics?: VectorizationDiagnosticsSink
): VectorDocument {
  const { settings, scaleFactor, sourceWidth, sourceHeight, traceWidth, traceHeight } = options;
  const highDetailMask = options.highDetailMask ?? null;
  const gridW = quantized.width;
  const gridH = quantized.height;
  const emptyDoc: VectorDocument = {
    id: `doc-contour-${Date.now()}`,
    name: options.documentName ?? 'Контуры',
    width: Math.max(1, gridW),
    height: Math.max(1, gridH),
    layers: [],
  };
  if (gridW <= 0 || gridH <= 0) return emptyDoc;

  const vertexCols = gridW + 1;
  const vertexCount = vertexCols * (gridH + 1);
  const { backgroundClusterIndex, outerBackgroundMask, palette } = quantized;

  /* 1) Ярлыки с учётом фона квантования (общий шаг с vectorDoc —
     maskBackgroundLabels) и rugMask (специфика contourDoc: обратный маппинг
     prep → рабочий растр). */
  const labels = maskBackgroundLabels(
    quantized.labels,
    outerBackgroundMask,
    backgroundClusterIndex
  );
  if (rugMask && sourceWidth > 0 && sourceHeight > 0 && traceWidth > 0 && traceHeight > 0) {
    const safeScale = Math.max(1, scaleFactor);
    for (let py = 0; py < gridH; py++) {
      const traceY = Math.min(traceHeight - 1, Math.floor(py / safeScale));
      const sourceY = Math.min(
        sourceHeight - 1,
        Math.floor(((traceY + 0.5) * sourceHeight) / traceHeight)
      );
      const maskRow = sourceY * sourceWidth;
      const labelRow = py * gridW;
      for (let px = 0; px < gridW; px++) {
        const traceX = Math.min(traceWidth - 1, Math.floor(px / safeScale));
        const sourceX = Math.min(
          sourceWidth - 1,
          Math.floor(((traceX + 0.5) * sourceWidth) / traceWidth)
        );
        if (rugMask[maskRow + sourceX] !== 1) labels[labelRow + px] = -1;
      }
    }
  }

  /* 2) Очистка labels contourDoc (TASK 011 — явный порядок шагов):
     - общий с vectorDoc шаг: dissolveSmallLabelComponents с общим guard
       (createSmallIslandGuard) и общей формулой порога (resolveMinIslandPixels);
       коэффициент contourDoc = 1.0 × detailThreshold × areaScale (у vectorDoc —
       0.65 / 0.35), т.к. контурный граф чистится консервативнее;
     - специфика contourDoc: suppressAntialiasFringe поглощает 1–2 px
       антиалиасинговые каймы; в vectorDoc этот шаг не применяется;
     - thin-detail pass в contourDoc не применяется: контуры строятся по
       очищенным fill-ярлыкам (штрихи — отдельные open-paths vectorDoc). */
  const areaScale = scaleFactor * scaleFactor;
  const minIslandPixels = resolveMinIslandPixels(
    settings.detailThreshold ?? 12,
    areaScale,
    1.0,
    2
  );
  const guard: SmallIslandGuard | null = createSmallIslandGuard(
    quantized.palette,
    highDetailMask,
    settings.preserveSmallDetails !== false
  );
  diagnostics?.pushStage('smallComponentProcessing');
  const dissolved = dissolveSmallLabelComponents(labels, gridW, gridH, minIslandPixels, guard);
  const cleaned = suppressAntialiasFringe(
    dissolved,
    gridW,
    gridH,
    quantized.palette,
    Math.max(1, scaleFactor)
  );
  diagnostics?.popStage();

  /* 3) Топологический граф общих границ: правая и нижняя граница каждого
     пикселя — каждое ребро между A и B регистрируется ровно один раз. */
  diagnostics?.pushStage('contourExtraction');
  const vertexId = (x: number, y: number): number => y * vertexCols + x;

  let edgeCount = 0;
  for (let y = 0; y < gridH; y++) {
    const row = y * gridW;
    for (let x = 0; x < gridW; x++) {
      const label = cleaned[row + x];
      if (x + 1 < gridW && cleaned[row + x + 1] !== label) edgeCount++;
      if (y + 1 < gridH && cleaned[row + gridW + x] !== label) edgeCount++;
    }
  }

  const edgeV0 = new Int32Array(edgeCount);
  const edgeV1 = new Int32Array(edgeCount);
  const edgeL0 = new Int16Array(edgeCount);
  const edgeL1 = new Int16Array(edgeCount);
  const degree = new Int32Array(vertexCount);

  let edgeIndex = 0;
  for (let y = 0; y < gridH; y++) {
    const row = y * gridW;
    for (let x = 0; x < gridW; x++) {
      const label = cleaned[row + x];
      if (x + 1 < gridW) {
        const right = cleaned[row + x + 1];
        if (right !== label) {
          const v0 = vertexId(x + 1, y);
          const v1 = vertexId(x + 1, y + 1);
          edgeV0[edgeIndex] = v0;
          edgeV1[edgeIndex] = v1;
          edgeL0[edgeIndex] = label;
          edgeL1[edgeIndex] = right;
          degree[v0]++;
          degree[v1]++;
          edgeIndex++;
        }
      }
      if (y + 1 < gridH) {
        const below = cleaned[row + gridW + x];
        if (below !== label) {
          const v0 = vertexId(x, y + 1);
          const v1 = vertexId(x + 1, y + 1);
          edgeV0[edgeIndex] = v0;
          edgeV1[edgeIndex] = v1;
          edgeL0[edgeIndex] = label;
          edgeL1[edgeIndex] = below;
          degree[v0]++;
          degree[v1]++;
          edgeIndex++;
        }
      }
    }
  }

  /* CSR-индекс «вершина → рёбра» (плоские массивы: растр до 1500×1500). */
  const offset = new Int32Array(vertexCount + 1);
  for (let v = 0; v < vertexCount; v++) offset[v + 1] = offset[v] + degree[v];
  const cursor = offset.slice(0, vertexCount);
  const vertexEdges = new Int32Array(edgeCount * 2);
  for (let e = 0; e < edgeCount; e++) {
    vertexEdges[cursor[edgeV0[e]]++] = e;
    vertexEdges[cursor[edgeV1[e]]++] = e;
  }

  /* 4) Разрежение графа: обход от узлов (степень ≠ 2) до узлов → открытые
     цепи, остаток без узлов → замкнутые петли. */
  const visited = new Uint8Array(edgeCount);
  const vertexPoint = (v: number): Point2D => ({ x: v % vertexCols, y: Math.floor(v / vertexCols) });

  /* Каноническая пара цветов ребра (min, max): ребро A|B и B|A совпадают. */
  const pairLo = (e: number): number => Math.min(edgeL0[e], edgeL1[e]);
  const pairHi = (e: number): number => Math.max(edgeL0[e], edgeL1[e]);

  const walkChain = (
    startVertex: number,
    firstEdge: number
  ): { points: Point2D[]; endVertex: number } => {
    const points: Point2D[] = [vertexPoint(startVertex)];
    visited[firstEdge] = 1;
    let lo = pairLo(firstEdge);
    let hi = pairHi(firstEdge);
    let current = edgeV0[firstEdge] === startVertex ? edgeV1[firstEdge] : edgeV0[firstEdge];
    points.push(vertexPoint(current));
    while (degree[current] === 2 || degree[current] === 4) {
      let nextEdge = -1;
      for (let k = offset[current]; k < offset[current + 1]; k++) {
        const candidate = vertexEdges[k];
        if (visited[candidate]) continue;
        // Перекрёсток степени 4 (касание углами): продолжаем только по ребру той же пары цветов.
        if (degree[current] === 4 && (pairLo(candidate) !== lo || pairHi(candidate) !== hi)) {
          continue;
        }
        nextEdge = candidate;
        break;
      }
      if (nextEdge < 0) break;
      visited[nextEdge] = 1;
      lo = pairLo(nextEdge);
      hi = pairHi(nextEdge);
      current = edgeV0[nextEdge] === current ? edgeV1[nextEdge] : edgeV0[nextEdge];
      points.push(vertexPoint(current));
    }
    return { points, endVertex: current };
  };

  interface BoundaryChain {
    points: Point2D[];
    closed: boolean;
    clusterIdx: number;
    pairLo: number;
    pairHi: number;
    startVertex: number;
    endVertex: number;
  }
  const resolveCluster = (l0: number, l1: number): number => (l0 < 0 ? l1 : l1 < 0 ? l0 : Math.min(l0, l1));
  const chains: BoundaryChain[] = [];

  for (let v = 0; v < vertexCount; v++) {
    const deg = degree[v];
    if (deg === 0 || deg === 2) continue;
    for (let k = offset[v]; k < offset[v + 1]; k++) {
      const e = vertexEdges[k];
      if (visited[e]) continue;
      const walk = walkChain(v, e);
      let points = walk.points;
      let closed = false;
      let endVertex = walk.endVertex;
      // Цепь, вернувшаяся в тот же узел («петля на ножке»), — замкнутая.
      if (walk.endVertex === v && points.length > 2) {
        points = points.slice(0, -1);
        closed = true;
        endVertex = v;
      }
      if (closed ? points.length < 3 : points.length < 2) continue;
      chains.push({
        points,
        closed,
        clusterIdx: resolveCluster(edgeL0[e], edgeL1[e]),
        pairLo: pairLo(e),
        pairHi: pairHi(e),
        startVertex: v,
        endVertex,
      });
    }
  }

  for (let e = 0; e < edgeCount; e++) {
    if (visited[e]) continue;
    const startVertex = edgeV0[e];
    const walk = walkChain(startVertex, e);
    if (walk.endVertex !== startVertex || walk.points.length < 4) continue;
    const points = walk.points.slice(0, -1); // замыкающая вершина дублирует первую
    chains.push({
      points,
      closed: true,
      clusterIdx: resolveCluster(edgeL0[e], edgeL1[e]),
      pairLo: pairLo(e),
      pairHi: pairHi(e),
      startVertex,
      endVertex: startVertex,
    });
  }
  diagnostics?.popStage(); // contourExtraction

  /* Диагностика: сырые цепочки границ до Безье (ссылка, без копии). */
  diagnostics?.recordRawChains(chains);

  /* 4b) Фильтрация коротких границ до Bezier fitting (TASK 011) +
     консервативная защита значимых коротких open-фрагментов, разорванных
     узлами графа (TASK 011.1): прямое продолжение / угол на deg-4.
     Координаты цепочек — prep-пиксели (gridW×gridH = trace × scaleFactor),
     пороги фильтра заданы в рабочих (source) px — как и метрики диагностики
     (contourLengthPx/shortContourCount). Множитель source / grid учитывает
     и scaleFactor, и downsample. На миниатюрах (< 64 px по стороне рабочего
     растра) фильтр/защита не применяются — иначе удалились бы все контуры. */
  const workingW = sourceWidth > 0 ? sourceWidth : gridW;
  const workingH = sourceHeight > 0 ? sourceHeight : gridH;
  const workingPxPerCoordX = gridW > 0 ? workingW / gridW : 1;
  const workingPxPerCoordY = gridH > 0 ? workingH / gridH : 1;
  const filteredChains =
    Math.min(workingW, workingH) < CONTOUR_FILTER_MIN_WORKING_DIM
      ? chains
      : filterBoundaryChainsWithJunctionProtection(chains, {
          minOpenLengthWorkingPx: CONTOUR_MIN_OPEN_LENGTH_WORKING_PX,
          minClosedPerimeterWorkingPx: CONTOUR_MIN_CLOSED_PERIMETER_WORKING_PX,
          minClosedAreaWorkingPx2: CONTOUR_MIN_CLOSED_AREA_WORKING_PX2,
          workingPxPerCoordX,
          workingPxPerCoordY,
          vertexDegree: (vertex: number) => degree[vertex] ?? 0,
        });

  /* 5) Подгонка Безье с фиксацией узловых концов. Сглаживание (Chaikin) выполняют
     сами fitOpenChainToBezierAnchors / fitClosedLoopToBezierAnchors, поэтому здесь
     только сжатие коллинеарных точек; аккуратный допуск не даёт кривым гулять на ±2 px. */
  diagnostics?.pushStage('bezierFit');
  const fitOptions: CurveFitOptions = {
    curveMode: settings.curveMode ?? 'auto',
    smoothing: settings.smoothing ?? 60,
    simplifyTolerance: Math.max(0.6, settings.simplifyTolerance ?? 1.0),
    cornerAngle: settings.cornerAngle ?? 55,
    scaleFactor,
  };

  const pathsByCluster = new Map<number, VectorPath[]>();
  for (const chain of filteredChains) {
    const compressed = compressCollinearPreserveCorners(chain.points, chain.closed);
    const anchors = chain.closed
      ? fitClosedLoopToBezierAnchors(compressed, fitOptions, false)
      : fitOpenChainToBezierAnchors(compressed, fitOptions);

    if (chain.closed ? anchors.length < 3 : anchors.length < 2) continue;

    let list = pathsByCluster.get(chain.clusterIdx);
    if (!list) {
      list = [];
      pathsByCluster.set(chain.clusterIdx, list);
    }
    const localIdx = list.length;
    list.push({
      id: `path-contour-${chain.clusterIdx}-${localIdx}`,
      name: `Граница ${localIdx + 1}`,
      subpaths: [
        {
          id: `sub-contour-${chain.clusterIdx}-${localIdx}`,
          points: anchors,
          closed: chain.closed,
        },
      ],
      fill: 'none',
      stroke: 'none',
      strokeWidth: 0,
      opacity: 1,
    });
  }
  diagnostics?.popStage(); // bezierFit

  diagnostics?.pushStage('documentAssembly');
  const layers: VectorLayer[] = [...pathsByCluster.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([clusterIdx, paths]) => ({
      id: `layer-${clusterIdx}`,
      name: `Границы слоя ${clusterIdx + 1} (${palette[clusterIdx] ?? '#000000'})`,
      color: palette[clusterIdx] ?? '#000000',
      visible: true,
      locked: false,
      opacity: 1,
      paths,
    }));

  diagnostics?.popStage(); // documentAssembly

  return { ...emptyDoc, layers };
}

/**
 * Дискретизирует все кривые Безье из VectorDocument в полилинии ContourPath.
 * Длина контура считается в мм по физическим размерам ковра.
 */
function vectorDocToContours(
  doc: VectorDocument,
  widthCm: number,
  heightCm: number,
  boundingBox: BoundingBox | null
): ContourPath[] {
  const contours: ContourPath[] = [];

  const scaleX = boundingBox && boundingBox.width > 0 ? widthCm / boundingBox.width : 1;
  const scaleY = boundingBox && boundingBox.height > 0 ? heightCm / boundingBox.height : 1;
  const mmPerPxX = scaleX * 10;
  const mmPerPxY = scaleY * 10;

  // Длина полилинии в мм.
  const polylineLengthMm = (points: { x: number; y: number }[]): number => {
    let total = 0;
    for (let i = 1; i < points.length; i++) {
      const dx = (points[i].x - points[i - 1].x) * mmPerPxX;
      const dy = (points[i].y - points[i - 1].y) * mmPerPxY;
      total += Math.sqrt(dx * dx + dy * dy);
    }
    return total;
  };

  // Дискретизация одного cubic Bezier сегмента.
  const bezierToPolyline = (
    p0: { x: number; y: number },
    p1: { x: number; y: number },
    p2: { x: number; y: number },
    p3: { x: number; y: number },
    segments: number = 12
  ): { x: number; y: number }[] => {
    const pts: { x: number; y: number }[] = [];
    for (let s = 0; s <= segments; s++) {
      const t = s / segments;
      const p = evaluateCubicBezier(p0, p1, p2, p3, t);
      pts.push({ x: p.x, y: p.y });
    }
    return pts;
  };

  let colorIndex = 0;
  for (const layer of doc.layers) {
    for (const path of layer.paths) {
      for (const subpath of path.subpaths) {
        const pts = subpath.points;
        if (pts.length === 0) continue;

        const linePts: { x: number; y: number }[] = [];
        const n = subpath.closed ? pts.length : pts.length - 1;

        for (let i = 0; i < n; i++) {
          const a = pts[i];
          const b = pts[(i + 1) % pts.length];

          const isLine =
            Math.abs(a.handleOut.x - a.x) < 0.01 &&
            Math.abs(a.handleOut.y - a.y) < 0.01 &&
            Math.abs(b.handleIn.x - b.x) < 0.01 &&
            Math.abs(b.handleIn.y - b.y) < 0.01;

          if (isLine) {
            linePts.push({ x: a.x, y: a.y });
            if (i === n - 1) linePts.push({ x: b.x, y: b.y });
          } else {
            const curve = bezierToPolyline(a, a.handleOut, b.handleIn, b, 12);
            // Добавляем все точки кроме последней (она будет первой следующего сегмента)
            for (let s = 0; s < curve.length - 1; s++) {
              linePts.push(curve[s]);
            }
          }
        }

        if (subpath.closed && linePts.length > 0) {
          linePts.push({ x: linePts[0].x, y: linePts[0].y });
        }

        if (linePts.length < 2) continue;

        contours.push({
          points: linePts,
          isOuterBoundary: true,
          colorIndexA: colorIndex,
          colorIndexB: -1,
          lengthMm: polylineLengthMm(linePts),
        });
      }
      colorIndex++;
    }
  }

  return contours;
}

/* ------------------------------------------------------------------ */
/*  recolorVectorDocument                                              */
/* ------------------------------------------------------------------ */

/**
 * Перекрашивает слои VectorDocument в цвета из displayPalette.
 * Сопоставление по id слоя → индексу палитры: порядок слоёв в документе
 * должен совпадать с порядком цветов в palette.
 *
 * Если передан displayPalette (цвета выбранной пряжи/ручные HEX),
 * используются они вместо исходных цветов кластера.
 */
export function recolorVectorDocument(
  vectorDoc: VectorDocument,
  palette: PaletteColor[],
  displayPalette: Record<number, string> | null
): VectorDocument {
  const next = {
    ...vectorDoc,
    layers: vectorDoc.layers.map((layer, layerIdx) => {
      // Цвет слоя по умолчанию — цвет кластера из palette.
      const clusterColor = palette[layerIdx] ?? null;
      const displayHex =
        displayPalette && layerIdx in displayPalette
          ? displayPalette[layerIdx]
          : clusterColor
            ? clusterColor.hex
            : layer.color;
      const layerColor = layer.color;

      return {
        ...layer,
        color: displayHex,
        paths: layer.paths.map((path) => ({
          ...path,
          fill: path.fill === 'none' ? 'none' : displayHex,
          // Штрих перекрашивается, только если он был цветом слоя или заливки:
          // служебные обводки (внешний контур, явный цвет шва) сохраняются.
          stroke:
            path.stroke === 'none' || (path.stroke !== layerColor && path.stroke !== path.fill)
              ? path.stroke
              : displayHex,
        })),
      };
    }),
  };
  return next;
}

/**
 * Строит displayPalette (маппинг индекс цвета → HEX) из выбранных оттенков
 * Пехорки и ручных цветов. Используется для перекраски vectorDoc.
 */
export function buildDisplayHexMap(
  palette: PaletteColor[],
  shadeHexByColorId: Record<number, string>,
  customHexByColorId: Record<number, string>,
  useYarnColors: boolean
): Record<number, string> {
  const map: Record<number, string> = {};
  for (const color of palette) {
    if (!useYarnColors) {
      map[color.id] = color.hex;
      continue;
    }
    const custom = customHexByColorId[color.id];
    if (custom) {
      map[color.id] = custom;
      continue;
    }
    const shade = shadeHexByColorId[color.id];
    map[color.id] = shade ?? color.hex;
  }
  return map;
}
