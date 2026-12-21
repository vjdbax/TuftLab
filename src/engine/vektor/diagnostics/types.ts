/**
 * Типы диагностики векторизации (TASK 008).
 *
 * Диагностика выключена по умолчанию: `runVektorTrace` получает коллектор
 * только если вызывающий код явно передал его в `options.diagnostics`.
 * Обычный вызов не создаёт коллектор, не считает метрики и возвращает
 * прежний результат.
 *
 * Все струкуры имеют явные TypeScript-типы; модули не зависят от React
 * и от Node-specific API (время — через `performance.now()`/переданную
 * функцию), поэтому диагностика работает и в браузере, и в Node-раннере.
 */
import type { PaletteColor } from '../../../types';
import type { QuantizedResult } from '../quantize';
import type { TraceSettings, VectorDocument } from '../types';
import type { ContourPath } from '../../../types';

/* ------------------------------------------------------------------ */
/*  Стадии                                                             */
/* ------------------------------------------------------------------ */

/**
 * Стадии конвейера `runVektorTrace` (exclusive-время: вложенные стадии
 * вычитаются из родительской, поэтому сумма ≈ общее время).
 */
export type VectorizationStage =
  /** Копирование RGBA и применение rugMask к альфе. */
  | 'inputPrep'
  /** Анализ зон мелкой детализации (выходной + prep-растр). */
  | 'highDetailAnalysis'
  /** Даунскейл входного растра под maxTraceDimension. */
  | 'downsample'
  /** Предобработка: bilateral + суперсемплирование. */
  | 'preprocess'
  /** Автоопределение числа цветов. */
  | 'colorCountEstimation'
  /** Квантование цветов. */
  | 'quantization'
  /** Извлечение тонких деталей (thin-detail strokes). */
  | 'thinDetailExtraction'
  /** Растворение мелких компонентов и защита островков. */
  | 'smallComponentProcessing'
  /** Извлечение контуров (граф границ / планарные циклы). */
  | 'contourExtraction'
  /** Подгонка кривых Безье (вложенная в contourExtraction). */
  | 'bezierFit'
  /** Сборка итоговых документов, палитры, colorMap, полилиний. */
  | 'documentAssembly'
  /** Полное время runVektorTrace (wall-clock). */
  | 'total';

export type VectorizationStageTimings = Record<VectorizationStage, number>;

/* ------------------------------------------------------------------ */
/*  Счётчики                                                           */
/* ------------------------------------------------------------------ */

/** Имена инкрементальных счётчиков, заполняемых внутри pipeline. */
export type DiagnosticsCountKey =
  | 'highDetailCellsInput'
  | 'highDetailCellsPrep'
  | 'thinStrokes'
  | 'thinStrokePoints'
  | 'thinStrokeSegments'
  | 'componentsBeforeThin'
  | 'componentsAfterThin'
  | 'pixelsChangedByThinPass'
  | 'pixelsChangedByDissolve'
  | 'rawBoundaryChains'
  | 'rawBoundaryChainPoints';

export type DiagnosticsCounts = Partial<Record<DiagnosticsCountKey, number>>;

/* ------------------------------------------------------------------ */
/*  Промежуточные изображения                                          */
/* ------------------------------------------------------------------ */

export type DiagnosticImageName =
  /** 1. Исходный вход (ссылка на буфер вызывающего кода, без копии). */
  | 'original'
  /** 2. Предобработанный растр (bilateral + суперсемплирование). */
  | 'preprocessed'
  /** 3. Растр после квантования (labels → палитра). */
  | 'quantized'
  /** 4. Карта ярлыков (уникальный цвет на ярлык). */
  | 'labelMap'
  /** 5. Визуализация связных компонент по colorMap. */
  | 'components'
  /** 6. Сырая геометрия контуров (полилинии до Безье). */
  | 'rawContours'
  /** 7. Итоговая векторизация Безье (штриховка путей). */
  | 'bezier'
  /** 8. Извлечённые тонкие штрихи. */
  | 'thinDetails'
  /** 9. Итоговая композиция слоёв (заливка слоёв vectorDoc). */
  | 'layerComposition';

export interface DiagnosticImage {
  name: DiagnosticImageName;
  width: number;
  height: number;
  /** RGBA, длина = width * height * 4. */
  data: Uint8ClampedArray;
}

/** Сырая цепочка границы (coords в координатах quantized grid / prep-раста). */
export interface RawBoundaryChain {
  points: { x: number; y: number }[];
  closed: boolean;
}

/* ------------------------------------------------------------------ */
/*  Коллектор (sink)                                                   */
/* ------------------------------------------------------------------ */

/**
 * Внутренний интерфейс инструментирования: передаётся опционально в
 * `traceQuantizedToDocument`, `extractPlanarRegionBezierLoops`,
 * `extractStackedRegionBezierLoops` и `buildSingleLineBezierContours`.
 * Когда параметр не передан (диагностика выключена) — нулевые накладные
 * расходы: только проверка `undefined`.
 */
export interface VectorizationDiagnosticsSink {
  /** Захватывать ли промежуточные изображения (captureImages). */
  readonly captureImages: boolean;
  pushStage(stage: VectorizationStage): void;
  popStage(): void;
  addCount(key: DiagnosticsCountKey, delta: number): void;
  /** Сохранить промежуточное изображение (только при captureImages). */
  recordImage(image: DiagnosticImage): void;
  /** Сохранить сырые цепочки границ (только при captureImages). */
  recordRawChains(chains: RawBoundaryChain[]): void;
  /** Сохранить тонкие штрихи (только при captureImages). */
  recordThinStrokes(
    strokes: { anchors: { x: number; y: number }[] }[],
    strokeWidths?: number[]
  ): void;
}

/* ------------------------------------------------------------------ */
/*  Метрики                                                            */
/* ------------------------------------------------------------------ */

export interface SizeStats {
  min: number;
  p50: number;
  p95: number;
  max: number;
  avg: number;
}

export interface BBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** Аномалии геометрии одного документа (выявляются, не исправляются). */
export interface GeometryAnomalies {
  /** Сегменты с нулевой длиной (совпадающие соседние узлы). */
  zeroLengthSegments: number;
  /** Повторяющиеся подряд точки. */
  duplicateConsecutivePoints: number;
  /** Не-числовые (NaN/Infinity) координаты. */
  nonFiniteCoordinates: number;
  /** Subpath'ы без единой точки. */
  emptySubpaths: number;
  /** Замкнутые subpath'ы с < 3 точками / открытые с < 2. */
  degenerateSubpaths: number;
}

/** Метрики одного VectorDocument (контуры + узлы + длины + аномалии). */
export interface DocumentMetrics {
  layerCount: number;
  pathCount: number;
  subpathCount: number;
  closedSubpathCount: number;
  openSubpathCount: number;
  /** Всего узлов (anchor points). */
  anchorTotal: number;
  /** Всего сегментов Безье (замкнутый: n, открытый: n−1). */
  bezierSegmentTotal: number;
  nodesPerSubpath: SizeStats;
  /** Короткие контуры: дискретизированная длина < SHORT_CONTOUR_PX. */
  shortContourCount: number;
  /** Длины контуров (px, дискретизация 12 сегментов/кривая). */
  contourLengthPx: SizeStats;
  /** Распределение длин по ведрам (px): 1 bucket = 0–4, дальше ×4. */
  lengthHistogram: number[];
  bbox: BBox | null;
  anomalies: GeometryAnomalies;
  /**
   * Геометрически точные дубликаты subpath'ов: совпадают координаты
   * anchors, handleIn/handleOut (допуск EXACT_DUPLICATE_EPSILON_PX),
   * замкнутость; для замкнутых учитывается циклический сдвиг начала и
   * обратное направление обхода (с перестановкой handles). Каждый subpath
   * сравнивается с ранее принятыми представителями своей группы
   * (замкнутость + число точек); точный дубликат имеет приоритет над
   * приблизительным.
   */
  exactDuplicateSubpaths: number;
  /**
   * Возможные близкие дубликаты: anchors совпадают в пределах
   * APPROX_DUPLICATE_TOLERANCE_PX (1 px) при некотором сдвиге/направлении,
   * handles НЕ сравниваются; точные дубликаты сюда не попадают.
   * Оценочный показатель близости, а не геометрическая идентичность.
   */
  approximateDuplicateSubpaths: number;
}

/** Метрики цветов. */
export interface ClusterMetrics {
  index: number;
  hex: string;
  /** Пиксели кластера в prep-растре (из quantized.pixelCounts). */
  prepPixels: number;
  prepShare: number;
  /** Пиксели кластера в рабочем растре (colorMap). */
  workingPixels: number;
  workingShare: number;
  /** Связных компонент кластера в рабочем растре. */
  componentCount: number;
  /** Компонент размером < TINY_COMPONENT_MAX_PIXELS. */
  tinyComponentCount: number;
}

export interface ColorDroppedCluster {
  index: number;
  hex: string;
  reason: 'background' | 'zeroMaskPixels';
}

/** Цвет палитры, не породивший ни одного слоя vectorDoc. */
export interface PaletteColorWithoutLayer {
  /** Индекс в итоговой палитре. */
  index: number;
  hex: string;
}

export interface ColorMetrics {
  /** Уникальных непрозрачных RGB на входе. */
  inputUniqueColors: number;
  /** Цветов в палитре квантования. */
  quantizedPaletteSize: number;
  /** Кластеров с ненулевым счётчиком в prep-растре. */
  usedClusterCount: number;
  /** Кластеров, попавших в итоговую палитру (working raster). */
  paletteSize: number;
  clusters: ClusterMetrics[];
  /** Кластеры квантования, не попавшие в итоговую палитру. */
  droppedClusters: ColorDroppedCluster[];
  /** Цвета палитры без единого слоя в vectorDoc. */
  paletteColorsWithoutLayers: PaletteColorWithoutLayer[];
  /** Статистика размеров компонент (пиксели, рабочий растр). */
  componentSizeStats: SizeStats;
  /** Всего связных компонент во всех цветах. */
  componentTotal: number;
  /** Компонентов размером < TINY_COMPONENT_MAX_PIXELS («маленькие островки»). */
  tinyComponentTotal: number;
}

/** Связность и топология слоёв. */
export interface LayerTopologyMetrics {
  layerCount: number;
  /** Слои без единого path. */
  emptyLayerCount: number;
  /** Слои, у которых ни один path не имеет валидной геометрии. */
  invalidGeometryLayerCount: number;
  pathCount: number;
  subpathCount: number;
  /**
   * Отверстия: валидные замкнутые кольца НЕЧЁТНОЙ глубины вложенности
   * внутри одного VectorPath (even-odd). Открытые и вырожденные/невалидные
   * кольца исключены; родитель — непосредственно содержащее кольцо
   * минимальной площади.
   */
  holeSubpathCount: number;
  /**
   * Внешние контуры: валидные замкнутые кольца глубины 0
   * (нет содержащего кольца в том же path).
   */
  externalContourCount: number;
  /**
   * Внутренние островки: валидные замкнутые кольца ЧЁТНОЙ глубины ≥ 2
   * (остров внутри отверстия и т.п.).
   */
  internalIslandCount: number;
  /** Все вложенные кольца (глубина ≥ 1) = отверстия + внутренние островки. */
  nestedSubpathCount: number;
  /** Максимальная глубина вложенности колец в пределах одного path (0 = без вложенности). */
  maxNestingDepth: number;
  /** Связных компонент по colorMap (рабочий растр). */
  disconnectedComponentCount: number;
  /** Слои с пустым цветом/невалидным hex. */
  invalidColorLayerCount: number;
}

/** Согласованность четырёх представлений. */
export interface ConsistencyMetrics {
  /** Все индексы colorMap ∈ [−1, palette.length). */
  colorMapIndicesValid: boolean;
  /** Каждый индекс палитры встречается в colorMap (нет «мёртвых» цветов). */
  paletteFullyUsedInColorMap: boolean;
  /** Цвет каждого слоя vectorDoc присутствует в палитре. */
  vectorDocLayerColorsInPalette: boolean;
  /** Порядок слоёв vectorDoc совпадает с порядком palette (по hex). */
  vectorDocLayerOrderMatchesPalette: boolean;
  /** Цвета слоёв contourVectorDoc присутствуют в палитре. */
  contourDocColorsInPalette: boolean;
  /** Число слоёв vectorDoc vs размер палитры. */
  vectorDocLayerCount: number;
  paletteSize: number;
  /** Палитра квантования vs итоговая палитра. */
  quantizedPaletteSize: number;
  backgroundClusterIndex: number | null;
  /** Полилинии контуров (contours) построены из contourVectorDoc. */
  contourPolylineCount: number;
  /** Сколько кластеров квантования перешли в итоговую палитру. */
  mappedClusterCount: number;
}

/** Метрики деталей (thin-detail и high-detail). */
export interface DetailMetrics {
  highDetailCellsInput: number;
  highDetailCellsPrep: number;
  thinStrokes: number;
  thinStrokePoints: number;
  thinStrokeSegments: number;
  componentsBeforeThin: number;
  componentsAfterThin: number;
  pixelsChangedByThinPass: number;
  pixelsChangedByDissolve: number;
  rawBoundaryChains: number;
  rawBoundaryChainPoints: number;
}

/** Метрики растров. */
export interface RasterMetrics {
  inputWidth: number;
  inputHeight: number;
  traceWidth: number;
  traceHeight: number;
  prepWidth: number;
  prepHeight: number;
  supersampleFactor: number;
  requestedColorCount: number;
  actualColorCount: number;
  autoColorCount: boolean;
  rugPixels: number;
}

/** Итоговый отчёт диагностики. */
export interface VectorizationReport {
  timings: VectorizationStageTimings;
  /** Wall-clock полного прогона (включая подсчёт метрик? нет — только pipeline). */
  totalMs: number;
  raster: RasterMetrics;
  details: DetailMetrics;
  colors: ColorMetrics;
  /** Метрики vectorDoc (основной векторный документ). */
  vectorDoc: DocumentMetrics;
  /** Метрики contourVectorDoc (единый контурный документ). */
  contourDoc: DocumentMetrics;
  layers: LayerTopologyMetrics;
  consistency: ConsistencyMetrics;
  /** Имя превью слоёв (для сверки). */
  imageNames: DiagnosticImageName[];
}

/* ------------------------------------------------------------------ */
/*  Контекст финализации                                               */
/* ------------------------------------------------------------------ */

export interface DiagnosticsFinalizeContext {
  /** Исходный ImageData (до применения rugMask). */
  input: { width: number; height: number; data: Uint8ClampedArray };
  rugMask: Uint8Array;
  trace: { width: number; height: number };
  prep: { width: number; height: number; scaleFactor: number };
  /** Запрошенное и фактическое число цветов. */
  colorCount: { requested: number; actual: number; auto: boolean };
  quantized: QuantizedResult;
  /** Маппинг кластер квантования → индекс итоговой палитры (−1 = не попал). */
  clusterToPalette: Int32Array;
  /** Итоговая палитра рабочего растра. */
  palette: PaletteColor[];
  colorMap: Int16Array;
  vectorDoc: VectorDocument;
  contourVectorDoc: VectorDocument;
  contours: ContourPath[];
  settings: TraceSettings;
}

/** Опции создания коллектора. */
export interface VectorizationDiagnosticsOptions {
  /** Захватывать промежуточные изображения (по умолчанию false). */
  captureImages?: boolean;
  /** Источник времени (по умолчанию performance.now). */
  now?: () => number;
}

/** Простой RGBA-растер (без зависимости от DOM ImageData). */
export interface RasterImage {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

/** Полноценный коллектор, передаваемый в runVektorTrace. */
export interface VectorizationDiagnostics extends VectorizationDiagnosticsSink {
  /** Начать замер wall-clock времени прогона. */
  beginRun(): void;
  /** Завершить замер wall-clock (вызывается до подсчёта метрик). */
  endRun(): void;
  /** Финализация: считает все метрики из контекста pipeline. */
  complete(context: DiagnosticsFinalizeContext): VectorizationReport;
  /** Отчёт после complete(); до — null. */
  readonly report: VectorizationReport | null;
  /** Захваченные изображения (пусто, если captureImages=false). */
  readonly images: DiagnosticImage[];
}
