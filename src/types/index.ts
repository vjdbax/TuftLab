/**
 * Общие типы проекта TuftLab.
 * Модуль импортируется и рендер-процессом (src/), и main-процессом Electron (electron/).
 */
import type { Point2D } from '../engine/interiorMockup';
import type {
  ProjectorControlInitialState,
  ProjectorControlSnapshotMessage,
  ProjectorControlWorkspacePatch,
} from '../engine/projectorControlSync';

/** Поддерживаемые валюты отображения. */
export type CurrencyCode = 'BYN' | 'RUB' | 'USD';

/**
 * Курсы пересчёта относительно BYN: сколько BYN стоит 1 единица валюты.
 * BYN всегда равен 1. Например USD = 3.25 → 1 USD = 3.25 BYN,
 * RUB = 0.0345 → 100 RUB = 3.45 BYN.
 */
export interface ExchangeRates {
  BYN: number;
  RUB: number;
  USD: number;
}

/** Режим расчёта плотности расхода пряжи. */
export type YarnDensityMode = 'formula' | 'manual';

/** Режим списания пряжи в себестоимость. */
export type YarnWriteoffMode = 'grams' | 'skeins';

/** Режим расчёта клея: по площади (м²) или по расходу (кг/м² × цена за кг). */
export type GlueMode = 'area' | 'weight';

/** Настройки расчётов, которые хранятся в settings.json (userData). */
export interface AppSettings {
  /* ---- Валюта ---- */
  /** Валюта отображения: BYN (по умолчанию), RUB или USD. */
  currency: CurrencyCode;
  /** Курсы пересчёта относительно BYN (BYN за 1 единицу валюты). */
  exchangeRates: ExchangeRates;

  /* ---- Пряжа ---- */
  /** Идентификатор выбранной линейки пряжи. */
  selectedLineId: string;
  /** Число нитей в пистолете (сложение), по умолчанию 2. */
  strands: number;
  /** Высота ворса, мм (по умолчанию 12). */
  pileHeightMm: number;
  /** Режим расчёта плотности: по формуле или ручной расход г/м². */
  yarnDensityMode: YarnDensityMode;
  /** Ручной расход пряжи, г/м² (используется при yarnDensityMode = 'manual'). */
  yarnGramsPerM2: number;
  /** Корректирующий коэффициент формулы (1 — без коррекции). */
  yarnDensityFactor: number;
  /** Запас пряжи на концы/обрезку/стрижку, % (по умолчанию 15). */
  yarnWastePercent: number;
  /** Списание в себестоимость: по граммам (точно) или по целым моткам (закупка). */
  yarnWriteoffMode: YarnWriteoffMode;

  /* ---- Материалы ---- */
  /** Цена первичной тафтинговой ткани, BYN/м². */
  fabricPricePerM2: number;
  /** Припуск на раму с каждой стороны, см (по умолчанию 10). */
  fabricFrameAllowanceCm: number;
  /** Цена вторичной подложки, BYN/м². */
  backingPricePerM2: number;
  /** Режим расчёта клея. */
  glueMode: GlueMode;
  /** Цена клея, BYN/м² (режим 'area'). */
  gluePricePerM2: number;
  /** Расход клея, кг/м² (режим 'weight'). */
  glueConsumptionKgPerM2: number;
  /** Цена клея, BYN/кг (режим 'weight'). */
  gluePricePerKg: number;
  /** Прочие расходники и окантовка, BYN за проект. */
  miscCost: number;

  /* ---- Труд ---- */
  /** Часов на 1 м² набивки и контуринга. */
  laborHoursPerM2: number;
  /** Фиксированные часы на проклейку/стрижку/финиш. */
  laborFixedHours: number;
  /** Ставка мастера, BYN/час. */
  hourlyRate: number;
  /** Наценка / маржа, % (по умолчанию 30). */
  markupPercent: number;
  /** Сохранённая калибровка проектора (keystone); отсутствует в старых settings.json. */
  projectorCalibration?: ProjectorCalibrationState;
}

/** Значения по умолчанию, используются при отсутствии или повреждении settings.json. */
export const DEFAULT_SETTINGS: AppSettings = {
  currency: 'BYN',
  exchangeRates: { BYN: 1, RUB: 0.0345, USD: 3.25 },

  selectedLineId: 'detskaya-novinka',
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
  projectorCalibration: {
    enabled: false,
    showGrid: false,
    corners: [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 1, y: 1 },
      { x: 0, y: 1 },
    ],
  },
};

/** Статус связи рендер-процесса с локальной JSON-базой Electron. */
export type DbStatus = 'checking' | 'connected' | 'browser';

/** Режим обработки фона эскиза. */
export type BackgroundMode = 'auto' | 'rectangle';

/** Инструмент холста. */
export type CanvasTool = 'hand' | 'wand' | 'eyedropper';

/** Режим просмотра холста. */
export type ViewMode = 'original' | 'split' | 'yarn' | 'contours' | 'complexity';

/** Точка полилинии контура в пиксельных координатах. */
export interface ContourPoint {
  x: number;
  y: number;
}

/** Упорядоченная полилиния контура (граница цветовой зоны). */
export interface ContourPath {
  /** Точки контура; для замкнутых контуров первая точка продублирована в конце. */
  points: ContourPoint[];
  /** Внешняя граница региона (true) или внутренняя дырка (false). */
  isOuterBoundary: boolean;
  /** Индекс цвета региона, которому принадлежит контур. */
  colorIndexA: number;
  /** Индекс соседнего цвета на другой стороне границы (−1 — фон). */
  colorIndexB: number;
  /** Длина контура, мм. */
  lengthMm: number;
}

/** Уровень сложности эскиза. */
export type ComplexityLevel = 'Лёгкий' | 'Средний' | 'Сложный' | 'Очень сложный';

/** Отчёт анализа сложности тафтинга. */
export interface ComplexityReport {
  /** Индекс сложности 1.0–10.0. */
  complexityIndex: number;
  /** Уровень по индексу. */
  level: ComplexityLevel;
  /** Расчётный коэффициент трудоёмкости 1.0–2.4 (для калькулятора времени и цены). */
  laborMultiplier: number;
  /** Число отдельных цветовых регионов (связных компонент). */
  totalRegions: number;
  /** Число регионов с площадью меньше minIslandAreaMm2. */
  smallIslandsCount: number;
  /** Маска мелких деталей: 1 — пиксель мелкого островка. */
  smallIslandMask: Uint8Array;
  /** Доля площади тонких линий (тоньше строчки пистолета), %. */
  thinAreaPercent: number;
  /** Число отдельных проблемных зон тонких линий. */
  thinZones: number;
  /** Маска тонких линий: 1 — пиксель тоньше строчки пистолета. */
  thinLineMask: Uint8Array;
  /** Общая длина контуров, м. */
  totalContourMeters: number;
  /** Плотность контуров, м/м². */
  contourDensityM2: number;
  /** Ширина строчки пистолета, мм (фактическая). */
  gunWidthMm: number;
  /** Порог мелких деталей, мм² (фактический). */
  minIslandAreaMm2: number;
  /** Короткие факторы сложности с пояснением. */
  factors: string[];
  /** Советы мастеру. */
  tips: string[];
}

/** Оттенок пряжи в каталоге. */
export interface YarnShade {
  /** Уникальный строковый идентификатор оттенка. */
  id: string;
  /** Идентификатор линейки, к которой принадлежит оттенок. */
  lineId: string;
  /** Заводской номер оттенка, например «742». */
  number: string;
  /** Название оттенка, например «Бильярд». */
  name: string;
  /** HEX-код цвета оттенка (для автоподбора по ΔE). */
  hex: string;
  /** Цена мотка, BYN. */
  priceByn: number;
  /** Группа цвета (например «Синие / голубые») — подсказка в справочнике. */
  group?: string;
  /** Ссылка на покупку в Беларуси. */
  buyUrl?: string;
  /** Другие магазины РБ через « / » (подсказка «где купить»). */
  otherShops?: string;
}

/** Линейка пряжи в каталоге. */
export interface YarnLine {
  /** Уникальный строковый идентификатор линейки. */
  id: string;
  /** Название линейки, например «Пехорка Детская новинка». */
  name: string;
  /** Вес мотка, г. */
  skeinWeightG: number;
  /** Длина мотка, м. */
  skeinLengthM: number;
  /** Рекомендуемое сложение нитей, например «2–3». */
  strandRange: string;
  /** Базовая цена мотка, BYN. */
  basePriceByn: number;
  /** Оттенки линейки. */
  shades: YarnShade[];
}

/** Каталог пряжи: линейки со своими оттенками. */
export interface YarnCatalog {
  lines: YarnLine[];
}

/** Подобранный оттенок Пехорки для цвета палитры эскиза. */
export interface YarnMatch {
  /** Индекс цвета палитры (id). */
  colorId: number;
  /** Идентификатор подобранного оттенка. */
  shadeId: string;
  /** Перцептивная разница ΔE между цветом эскиза и оттенком. */
  deltaE: number;
}

/** Строка сметы по одному цвету эскиза. */
export interface YarnEstimateRow {
  /** Индекс цвета палитры (id). */
  colorId: number;
  /** Использованный оттенок. */
  shadeId: string;
  /** Чистый расход, г (без запаса). */
  gramsNet: number;
  /** Расход с запасом на концы/стрижку, г. */
  gramsWithWaste: number;
  /** Точное число мотков (с дробной частью). */
  skeinsExact: number;
  /** Целое число мотков к закупке (округление вверх). */
  skeinsInt: number;
  /** Стоимость пряжи этого цвета, BYN. */
  costByn: number;
}

/** Подробная смета проекта. Все суммы хранятся в BYN. */
export interface EstimateResult {
  /** Строки по каждому цвету эскиза. */
  rows: YarnEstimateRow[];
  /** Фактический расход, г/м² (формула или ручной ввод). */
  gramsPerM2Used: number;
  /** Итого чистых грамм пряжи. */
  gramsTotalNet: number;
  /** Итого грамм с запасом. */
  gramsTotalWithWaste: number;
  /** Итого точных мотков. */
  skeinsExactTotal: number;
  /** Итого мотков к закупке (сумма округлений по цветам). */
  skeinsPurchaseTotal: number;
  /** Стоимость пряжи, BYN. */
  yarnCostByn: number;
  /** Чистая площадь ковра без припусков, м². */
  rugAreaM2: number;
  /** Площадь первичной ткани с припуском на раму, м². */
  fabricAreaM2: number;
  /** Стоимость первичной ткани, BYN. */
  fabricCostByn: number;
  /** Площадь подложки (габарит с припуском), м². */
  backingAreaM2: number;
  /** Стоимость подложки, BYN. */
  backingCostByn: number;
  /** Площадь нанесения клея, м². */
  glueAreaM2: number;
  /** Стоимость клея, BYN. */
  glueCostByn: number;
  /** Прочие расходники/окантовка, BYN. */
  miscCostByn: number;
  /** Итого материалы, BYN. */
  materialsCostByn: number;
  /** Часы набивки и контуринга (с учётом трудоёмкости). */
  laborHoursTufting: number;
  /** Фиксированные часы (проклейка/стрижка/финиш). */
  laborHoursFixed: number;
  /** Итого часов работы. */
  laborHoursTotal: number;
  /** Стоимость работы, BYN. */
  laborCostByn: number;
  /** Себестоимость (материалы + работа), BYN. */
  costByn: number;
  /** Наценка / прибыль, BYN. */
  markupByn: number;
  /** Итоговая цена для клиента, BYN. */
  priceByn: number;
}

/** Параметры проекта, восстанавливаемые при открытии. */
export interface ProjectRestoreParams {
  /** Введённые размеры ковра, см (строки поля ввода). */
  sizeCm: { width: string; height: string };
  /** Количество цветов палитры. */
  colorCount: number;
  /** Порог слияния похожих оттенков ΔE. */
  mergeThreshold: number;
  /** Чувствительность удаления фона. */
  tolerance: number;
  /** Режим обработки фона. */
  backgroundMode: BackgroundMode;
  /** Толщина строчки пистолета, мм. */
  gunWidthMm: number;
  /** Минимальная площадь мелкой детали, мм². */
  minIslandAreaMm2: number;
  /** Сглаживание контуров, 0..5 (устарело: контуры строятся из кривых Безье). */
  contourSmoothing?: number;
  /** Толщина линий контура, px. */
  lineThicknessPx: number;
  /** Инверсия контуров (белые линии на чёрном). */
  invertContours: boolean;
  /** Отзеркалить отображение. */
  isMirrored: boolean;
  /** Ручные замены подобранных оттенков: цвет → оттенок. */
  yarnOverrides: Record<number, string>;
}

/** Сохранённый проект в локальной JSON-базе. */
export interface SavedProject {
  /** Уникальный идентификатор (файл projects/<id>.json). */
  id: string;
  /** Название проекта. */
  name: string;
  /** Дата создания, ISO. */
  createdAt: string;
  /** Дата последнего сохранения, ISO. */
  updatedAt: string;
  /** Миниатюра проекта (data:URL) для списка. */
  thumbnailDataUrl: string | null;
  /** Ширина ковра, см. */
  widthCm: number;
  /** Высота ковра, см. */
  heightCm: number;
  /** Исходный эскиз (data:URL) для восстановления, если удалось прочитать. */
  imageDataUrl: string | null;
  /** Параметры интерфейса для восстановления. */
  restore: ProjectRestoreParams;
  /** Подобранные оттенки Пехорки на момент сохранения. */
  yarnMatches: YarnMatch[];
  /** Снимок итоговой сметы (в BYN). */
  estimate: EstimateResult | null;
}

/**
 * Сохранённый фото-шаблон комнаты для «Примерки в интерьере».
 * Хранится в <userData>/room-templates.json (или localStorage в браузере).
 */
export interface SavedRoomTemplate {
  /** Уникальный строковый идентификатор. */
  id: string;
  /** Название шаблона, например «Гостиная у окна». */
  name: string;
  /** Режим размещения ковра: на полу или на стене. */
  mode: 'floor' | 'wall';
  /** Фото комнаты (data:URL, PNG/JPG/WebP). */
  imageDataUrl: string;
  /** Четыре нормализованных угла размещения ковра (0..1). */
  corners: Point2D[];
  /** Интенсивность тени ковра, % (0–100). */
  shadowIntensity: number;
  /** Яркость ковра, % (60–140). */
  brightness: number;
}

/** Краткая карточка проекта для списка. */
export interface SavedProjectMeta {
  id: string;
  name: string;
  updatedAt: string;
  thumbnailDataUrl: string | null;
  widthCm: number;
  heightCm: number;
  /** Итоговая цена на момент сохранения, BYN. */
  priceByn: number;
}

/** Цвет в 8-битном RGB. */
export interface Rgb {
  r: number;
  g: number;
  b: number;
}

/** Цвет палитры эскиза (цвет пряжи после квантизации). */
export interface PaletteColor {
  /** Индекс цвета в палитре (0..N-1), совпадает с индексом в colorMap. */
  id: number;
  /** Средний цвет кластера в RGB. */
  rgb: Rgb;
  /** HEX-представление цвета (например, `#a1b2c3`). */
  hex: string;
  /** Число пикселей ковра этого цвета. */
  pixelCount: number;
  /** Доля цвета от площади ковра, %. */
  percent: number;
  /** Площадь цвета, см². */
  areaCm2: number;
  /** Площадь цвета, м². */
  areaM2: number;
  /** Разброс оттенков внутри кластера: средний квадрат ΔE (больше — сильнее градиент). */
  variance: number;
  /** Закреплён ли цвет пользователем (не участвует в автослиянии). */
  locked: boolean;
}

/* ------------------------------------------------------------------ */
/*  Настройки векторной трассировки (движок vektor)                   */
/* ------------------------------------------------------------------ */

/** Режим подгонки кривых Безье. */
export type CurveFitMode = 'auto' | 'smooth' | 'tight' | 'poly';

/** Коэффициент суперсемплирования. */
export type SupersampleFactor = 1 | 2 | 4;

/** Режим топологии слоёв контуров. */
export type LayerTopologyMode = 'cutout' | 'stacking';

/** Режим отрисовки контура. */
export type ContourRenderMode = 'fill' | 'fill-stroke' | 'stroke-only';

/** Параметры векторной трассировки (клонируются из DEFAULT_VEKTOR_TRACE_SETTINGS). */
export interface VektorTraceSettings {
  autoColorCount: boolean;
  colorCount: number;
  grayscaleMode: boolean;
  globalColorSensitivity: number;
  customPalette: { hex: string; sensitivity: number }[] | null;
  supersampleFactor: SupersampleFactor;
  bilateralFilter: boolean;
  bilateralStrength: number;
  thinDetailStrokes: boolean;
  thinDetailSensitivity: number;
  topologyMode: LayerTopologyMode;
  curveMode: CurveFitMode;
  smoothing: number;
  detailThreshold: number;
  simplifyTolerance: number;
  cornerAngle: number;
  ignoreBackground: boolean;
  despeckle: boolean;
  maxTraceDimension: number;
  /** Защита мелких логотипов, надписей и редких акцентных цветов. */
  preserveSmallDetails: boolean;
  contourMode: ContourRenderMode;
  contourStrokeWidth: number;
  contourStrokeColor: string;
  imageOutlineEnabled: boolean;
  imageOutlineOffset: number;
  imageOutlineWidth: number;
  imageOutlineColor: string;
}

/** Результат работы моста трассировки. */
export interface VektorTraceResult {
  /** Векторный документ со слоями и кривыми Безье. */
  vectorDoc: import('../engine/vektor/types').VectorDocument;
  /** Единый контурный документ: одна Безье-цепь на границу двух цветов. */
  contourVectorDoc: import('../engine/vektor/types').VectorDocument;
  /** Синхронизированная палитра с процентами и площадями внутри rugMask. */
  palette: PaletteColor[];
  /** Карта цветов в координатах рабочего изображения (−1 вне маски). */
  colorMap: Int16Array;
  /** Гладкие полилинии, дискретизированные из contourVectorDoc. */
  contours: ContourPath[];
}

/** Значения по умолчанию для настроек трассировки. */
export const DEFAULT_VEKTOR_TRACE_SETTINGS: VektorTraceSettings = {
  autoColorCount: true,
  colorCount: 5,
  grayscaleMode: false,
  globalColorSensitivity: 55,
  customPalette: null,
  supersampleFactor: 2,
  bilateralFilter: true,
  bilateralStrength: 55,
  thinDetailStrokes: true,
  thinDetailSensitivity: 60,
  topologyMode: 'stacking',
  curveMode: 'auto',
  smoothing: 60,
  detailThreshold: 12,
  simplifyTolerance: 1.0,
  cornerAngle: 55,
  ignoreBackground: true,
  despeckle: true,
  maxTraceDimension: 640,
  preserveSmallDetails: true,
  contourMode: 'fill',
  contourStrokeWidth: 2,
  contourStrokeColor: '#0F172A',
  imageOutlineEnabled: false,
  imageOutlineOffset: 10,
  imageOutlineWidth: 3,
  imageOutlineColor: '#3B82F6',
};

/** Тип листа для печати 1:1. */
export type PdfPaperFormat = 'A4' | 'A3';

/** Ориентация листа. */
export type PdfOrientation = 'portrait' | 'landscape' | 'auto';

/** Режим содержимого листов PDF-трафарета. */
export type PdfContentMode = 'contours' | 'yarn-colors' | 'original';

/** Настройки генерации PDF-трафарета. */
export interface PdfExportOptions {
  format: PdfPaperFormat;
  orientation: PdfOrientation;
  /** Поля страницы, мм. */
  marginMm: number;
  /** Нахлёст листов для склейки, мм. */
  overlapMm: number;
  /** Режим содержимого: контуры, цвета + контуры или оригинальный снимок. */
  contentMode: PdfContentMode;
  /** Отзеркалить по горизонтали. */
  mirrored: boolean;
  /** Добавить первую страницу со схемой сборки. */
  includeMapPage: boolean;
}

/** Информация о тайле (листе) PDF. */
export interface PdfTile {
  /** Индекс строки (1..N). */
  row: number;
  /** Индекс столбца (1..N). */
  col: number;
  /** Номер страницы (1..N). */
  pageNumber: number;
  /** Смещение по X относительно левого верхнего угла ковра, мм. */
  offsetX: number;
  /** Смещение по Y относительно левого верхнего угла ковра, мм. */
  offsetY: number;
  /** Ширина области ковра на этом листе, мм. */
  viewWidth: number;
  /** Высота области ковра на этом листе, мм. */
  viewHeight: number;
}

/** Результат расчёта сетки PDF. */
export interface PdfGridResult {
  cols: number;
  rows: number;
  totalPages: number;
  tiles: PdfTile[];
  /** Результирующая ориентация листов. */
  orientation: 'p' | 'l';
  /** Размер листа, мм. */
  paperWidth: number;
  paperHeight: number;
}

/* ------------------------------------------------------------------ */
/*  Вспомогательные слои разметки (сетка, крест, круги, наклонные)     */
/* ------------------------------------------------------------------ */

/** Цвет линий вспомогательной разметки. */
export type GuideColorId = 'cyan' | 'red' | 'green' | 'white' | 'black';

/**
 * Настройки панели «Слои / Разметка». Все слои по умолчанию выключены
 * и свободно комбинируются поверх любого режима просмотра.
 */
export interface GuideSettings {
  /** Квадратная сетка в реальных сантиметрах по габаритам ковра. */
  gridEnabled: boolean;
  /** Шаг сетки, см (обычно 5 / 10 / 15 / 20 или свой). */
  gridStepCm: number;
  /** Центральный крест (+) и диагонали (×). */
  crossEnabled: boolean;
  /** Концентрические окружности из центра ковра. */
  circlesEnabled: boolean;
  /** Шаг окружностей, см. */
  circleStepCm: number;
  /** Наклонные параллельные направляющие. */
  angledEnabled: boolean;
  /** Угол наклонных направляющих, градусы (0–180, по умолчанию 45). */
  angleDeg: number;
  /** Шаг наклонных направляющих, см. */
  angleStepCm: number;
  /** Цвет линий разметки. */
  color: GuideColorId;
  /** Прозрачность линий (0.15–1, ползунок 15–100 %). */
  opacity: number;
}

/** Режим отображения слоя проектора. */
export type ProjectorLayerViewMode = 'contours' | 'yarn' | 'original';

/**
 * Слой-картинка сцены проектора. Все данные — сериализуемые строки data:URL,
 * поэтому слой без потерь проходит через Electron IPC и рендерится на 60 FPS.
 */
export interface ProjectorLayer {
  /** Уникальный идентификатор слоя. */
  id: string;
  /** Отображаемое имя слоя. */
  name: string;
  /** Смещение слоя по X относительно центра экрана, px (сцена). */
  x: number;
  /** Смещение слоя по Y относительно центра экрана, px (сцена). */
  y: number;
  /** Масштаб слоя (1 = натуральный размер). */
  scale: number;
  /** Поворот слоя, градусы. */
  rotationDeg: number;
  /** Отзеркалить слой по горизонтали. */
  isMirrored: boolean;
  /** Какой режим показывает слой: контуры / цвета пряжи / оригинал. */
  viewMode: ProjectorLayerViewMode;
  /** Инверсия контуров: белые линии на чёрном. */
  invertContours: boolean;
  /** Видимость слоя. */
  visible: boolean;
  /* Готовые растральные слои (data:URL) — без пересчёта при показе. */
  /** Оригинальное изображение (эскиз с прозрачным фоном или файл). */
  originalDataUrl: string;
  /** Эскиз в цветах выбранной пряжи. */
  yarnDataUrl: string;
  /** Контуры: тёмные линии на светлом фоне. */
  contoursDarkDataUrl: string;
  /** Контуры: светлые линии на тёмном фоне. */
  contoursLightDataUrl: string;
}

/** Точка калибровки проектора в нормализованных координатах (0..1). */
export interface ProjectorCalibrationPoint {
  x: number;
  y: number;
}

/**
 * Четыре угла калибровки в порядке: top-left, top-right, bottom-right,
 * bottom-left. Исходный прямоугольник — [0,0], [1,0], [1,1], [0,1].
 */
export type ProjectorCalibrationCorners = [
  ProjectorCalibrationPoint,
  ProjectorCalibrationPoint,
  ProjectorCalibrationPoint,
  ProjectorCalibrationPoint,
];

/** Состояние четырёхточечной перспективной калибровки проектора. */
export interface ProjectorCalibrationState {
  /** Применять ли коррекцию к итоговой проекции. */
  enabled: boolean;
  /** Показывать ли калибровочную сетку поверх проекции. */
  showGrid: boolean;
  /** Углы выходного кадра: TL, TR, BR, BL (нормализовано 0..1). */
  corners: ProjectorCalibrationCorners;
}

/** Полное сериализуемое состояние сцены проектора. */
export interface ProjectorSceneState {
  /** Цвет фона сцены. */
  background: 'black' | 'white';
  /** Скрыть служебные кнопки на экране проекции. */
  hideOverlayUi: boolean;
  /** Показывать вспомогательную разметку (сетку/крест/круги/наклонные). */
  showGuides: boolean;
  /** Настройки разметки (общие с панелью «Слои / Разметка» главного окна). */
  guides: GuideSettings;
  /** Габариты ковра в сантиметрах (масштаб разметки проектора). */
  guidesBoxCm: { widthCm: number; heightCm: number };
  /**
   * Прямоугольник ковра внутри картинки слоя, нормализованный (0..1):
   * разметка привязывается к реальным габаритам ковра, а не к краям картинки.
   */
  guidesRugNorm: { x: number; y: number; width: number; height: number };
  /** Четырёхточечная калибровка (keystone) итоговой проекции. */
  calibration: ProjectorCalibrationState;
  /** Слои-картинки (нижний в массиве — верхний визуально). */
  layers: ProjectorLayer[];
  /** Выделенный слой (для пульта) или null. */
  activeLayerId: string | null;
}

/** Режим окна проекции. */
export type ProjectorWindowMode = 'windowed' | 'borderless' | 'fullscreen';

/** Прямоугольник в координатах Electron (DIP, логические px). */
export interface ProjectorRectLike {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Информация о подключённом дисплее. */
export interface ProjectorDisplayInfo {
  /** Строковый идентификатор дисплея (стабилен между вызовами). */
  id: string;
  /** Человекочитаемое имя («Экран 1» и т.п.). */
  label: string;
  /** Границы дисплея в логических координатах Electron (DIP). */
  bounds: ProjectorRectLike;
  /** Логический размер дисплея (DIP) для расчёта пропорций полотна. */
  size: { width: number; height: number };
  /** Рабочая область дисплея без панели задач (DIP). */
  workArea: ProjectorRectLike;
  /** Масштаб дисплея (Windows scaling / devicePixelRatio). */
  scaleFactor: number;
  /** Первичный дисплей. */
  isPrimary: boolean;
}

/**
 * Фактическая геометрия дисплея, на котором находится Stage Window
 * (main → Stage, BUG-23): bounds в DIP + масштаб дисплея для дедупликации
 * и обновления HiDPI-буфера. Координаты слоёв при этом не меняются.
 */
export interface ProjectorStageDisplayGeometry {
  displayId: string;
  bounds: ProjectorRectLike;
  scaleFactor: number;
}

/** Параметры открытия окна проекции. */
export interface ProjectorOpenParams {
  /** Идентификатор целевого дисплея. */
  displayId: string;
  /** Режим окна. */
  windowMode: ProjectorWindowMode;
}

/** Параметры синхронизации сцены проектора (пульт → окно проекции). */
export interface ProjectorSyncOptions {
  /**
   * Не пересылать состояние обратно в окно пульта: пульт уже содержит
   * эту версию сцены. Защита от циклического IPC-эхо (BUG-20).
   */
  skipControl?: boolean;
  /**
   * Не возвращать состояние обратно в Stage Window: сцена пришла из
   * Stage (drag, H, кнопки) и уже применена локально. Защита от эха,
   * которое откатывает позицию во время быстрого перетаскивания (BUG-23).
   */
  skipStage?: boolean;
}

/** API, которое preload.ts открывает рендер-процессу через contextBridge. */
export interface ElectronApi {
  getSettings: () => Promise<AppSettings>;
  saveSettings: (settings: AppSettings) => Promise<boolean>;
  /** Каталог пряжи (засевается из пакета при первом запуске). */
  getCatalog: () => Promise<YarnCatalog | null>;
  saveCatalog: (catalog: YarnCatalog) => Promise<boolean>;
  /** Список сохранённых проектов (краткие карточки). */
  listProjects: () => Promise<SavedProjectMeta[]>;
  /** Полное сохранённое проект по идентификатору (или null). */
  loadProject: (id: string) => Promise<SavedProject | null>;
  saveProject: (project: SavedProject) => Promise<boolean>;
  deleteProject: (id: string) => Promise<boolean>;
  /** Список фото-шаблонов комнат для примерки. */
  roomsList: () => Promise<SavedRoomTemplate[]>;
  /** Создаёт или обновляет фото-шаблон комнаты. */
  roomsSave: (template: SavedRoomTemplate) => Promise<boolean>;
  /** Удаляет фото-шаблон комнаты; true, если удалён. */
  roomsDelete: (id: string) => Promise<boolean>;
  /** Список подключённых дисплеев. */
  projectorGetDisplays: () => Promise<ProjectorDisplayInfo[]>;
  /** Фактическая геометрия дисплея, на котором находится окно проекции (Stage). */
  projectorGetDisplayGeometry: () => Promise<ProjectorStageDisplayGeometry | null>;
  /** Подписка Stage на изменение фактического дисплея окна проекции. */
  onProjectorDisplayGeometry: (
    handler: (geometry: ProjectorStageDisplayGeometry) => void,
  ) => () => void;
  /** Создаёт (или обновляет) окно проекции на выбранном дисплее. */
  projectorOpen: (params: ProjectorOpenParams) => Promise<boolean>;
  /** Переключает режим уже открытого окна проекции (окно/без рамки/фулскрин). */
  projectorSetWindowMode: (mode: ProjectorWindowMode) => Promise<boolean>;
  /** Пересылает состояние сцены в окно проекции. */
  projectorSyncState: (
    state: ProjectorSceneState,
    options?: ProjectorSyncOptions,
  ) => Promise<boolean>;
  /** Окно проекции передаёт своё состояние обратно в главное окно. */
  projectorPushState: (state: ProjectorSceneState) => Promise<boolean>;
  /** Окно проекции запрашивает актуальное состояние сцены. */
  projectorRequestState: () => Promise<boolean>;
  /** Закрывает окно проекции. */
  projectorClose: () => Promise<boolean>;
  /** Выходит из полноэкранного режима окна проекции. */
  projectorExitFullscreen: () => Promise<boolean>;
  /** Подписка на состояние сцены из главного окна (для окна проекции). */
  onProjectorState: (handler: (state: ProjectorSceneState) => void) => () => void;
  /** Подписка на состояние сцены из окна проекции (для главного окна). */
  onProjectorStageState: (handler: (state: ProjectorSceneState) => void) => () => void;
  /** Уведомление: окно проекции закрыто. */
  onProjectorClosed: (handler: () => void) => () => void;
  /** Уведомление: изменился список/параметры дисплеев. */
  onProjectorDisplaysChanged: (handler: () => void) => () => void;
  /** Уведомление: фактический режим окна проекции изменён (main → пульт). */
  onProjectorWindowModeChanged: (handler: (mode: ProjectorWindowMode) => void) => () => void;

  /* ---- Отдельное окно пульта Проектора 2.0 (BUG-20) ---- */
  /** Открывает (или активирует уже открытое) отдельное системное окно пульта. */
  projectorControlOpen: () => Promise<boolean>;
  /** Начальный снимок данных пульта: получает окно пульта при загрузке. */
  projectorControlGetSnapshot: () => Promise<ProjectorControlInitialState | null>;
  /** Главное окно публикует изменённые поля рабочего пространства. */
  projectorControlPublish: (patch: ProjectorControlWorkspacePatch) => Promise<boolean>;
  /** Подписка на патч снимка (main → окно пульта). */
  onProjectorControlSnapshot: (
    handler: (message: ProjectorControlSnapshotMessage) => void,
  ) => () => void;
  /** Запрос свежего снимка у главного окна (main → главное окно). */
  onProjectorControlPublishRequest: (handler: () => void) => () => void;
  /** Уведомление об открытии/закрытии окна пульта (main → главное окно). */
  onProjectorControlOpenChanged: (handler: (open: boolean) => void) => () => void;
  /** Пульт → главное окно: изменено состояние сцены. */
  projectorControlScene: (state: ProjectorSceneState) => Promise<boolean>;
  /** Подписка на команду сцены от пульта (main → главное окно). */
  onProjectorControlScene: (handler: (state: ProjectorSceneState) => void) => () => void;
  /** Пульт → главное окно: изменены настройки разметки. */
  projectorControlGuides: (settings: GuideSettings) => Promise<boolean>;
  /** Подписка на команду разметки от пульта (main → главное окно). */
  onProjectorControlGuides: (handler: (settings: GuideSettings) => void) => () => void;
  /** Пульт → главное окно: прежний быстрый полноэкранный режим. */
  projectorControlQuickFullscreen: () => Promise<boolean>;
  /** Подписка на команду быстрого фулскрина от пульта (main → главное окно). */
  onProjectorControlQuickFullscreen: (handler: () => void) => () => void;
}

declare global {
  interface Window {
    /** Определён только внутри Electron; отсутствует в обычном браузере. */
    api?: ElectronApi;
  }
}
