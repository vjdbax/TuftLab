import { useCallback, useEffect, useMemo, useSyncExternalStore, useRef, useState } from 'react';
import type { ChangeEvent, ReactElement, ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import {
  Activity,
  Bug,
  Clock,
  Coins,
  Combine,
  Database,
  Eye,
  EyeOff,
  FolderOpen,
  Hand,
  Image as ImageIcon,
  Layers,
  LayoutGrid,
  Lightbulb,
  Monitor,
  Palette,
  Pipette,
  Plus,
  Redo2,
  RefreshCcw,
  RotateCcw,
  Ruler,
  Save,
  Settings2,
  Split,
  Spline,
  Trash2,
  Undo2,
  Upload,
  Wand2,
} from 'lucide-react';
import type {
  AppSettings,
  BackgroundMode,
  CanvasTool,
  ComplexityReport,
  ContourPath,
  CurrencyCode,
  CurveFitMode,
  DbStatus,
  EstimateResult,
  GuideSettings,
  LayerTopologyMode,
  PaletteColor,
  Rgb,
  SavedProject,
  SavedProjectMeta,
  SupersampleFactor,
  ViewMode,
  VektorTraceSettings,
  YarnCatalog,
  YarnMatch,
  ProjectorSceneState,
} from './types';
import { DEFAULT_SETTINGS, DEFAULT_VEKTOR_TRACE_SETTINGS } from './types';
import CanvasWorkspace from './components/CanvasWorkspace';
import ColorSelectDropdown, {
  type ColorSelectDropdownOption,
} from './components/ColorSelectDropdown';
import ExportModal from './components/ExportModal';
import InteriorMockupModal from './components/InteriorMockupModal';
import ProjectorControlModal from './components/ProjectorControlModal';
import ProjectorOverlay from './components/ProjectorOverlay';
import SettingsModal from './components/SettingsModal';
import ProjectsModal from './components/ProjectsModal';
import { createEmptyProjectorScene, createProjectorBridge, normalizeProjectorScene } from './engine/projectorScene';
import {
  diffProjectorControlWorkspace,
  toPreparedImageSnapshot,
} from './engine/projectorControlSync';
import type { ProjectorControlWorkspace } from './engine/projectorControlSync';
import {
  normalizeProjectorCalibration,
  sameProjectorCalibration,
} from './engine/projectorCalibration';
import { createDefaultGuideSettings } from './engine/guideOverlay';
import type { GuideBox } from './engine/guideOverlay';
import type { BoundingBox, MagicWandMode, PreparedImage } from './engine/imageMask';
import {
  computeBoundingBox,
  computeRugArea,
  countRugPixels,
  createRugMask,
  isSupportedImageFile,
  loadImageFromDataUrl,
  loadImageFromFile,
  magicWandToggle,
} from './engine/imageMask';
import type { ColorToolContext, PaletteMetrics } from './engine/colorAnalysis';
import {
  deltaE,
  mergeTwoColors,
  recalculatePaletteMetrics,
  rgbToLab,
  splitGradientCluster,
} from './engine/colorAnalysis';
import { buildDisplayHexMap, recolorVectorDocument } from './engine/vektorBridge';
import { TraceWorkerClient } from './engine/traceWorkerClient';
import type { WorkerMode } from './engine/traceWorkerClient';
import DebugPanel from './components/DebugPanel';
import { debugLog, countDebugErrors, getDebugVersion, installDebugErrorHandlers, subscribeDebugLog } from './store/debugLog';
import type { PaletteColorEntry, VectorDocument } from './engine/vektor/types';
import { scaleVectorDocument, subpathsToSvgPathD } from './engine/vektor/geometry';
import { hexToRgb, perceptualColorDistSq, rgbToHex } from './engine/vektor/quantize';
import {
  buildDisplayPalette,
  calculateEstimate,
  findShade,
  formatMoney,
  matchColorsToYarn,
  computeYarnGramsPerM2,
  yarnLinePrefix,
} from './engine/yarnAndCost';
import { PEKHORKA_CATALOG } from './data/pekhorkaCatalog';
import { mergeMissingShades } from './engine/catalogIo';
import {
  listProjects,
  loadCatalog,
  loadProject,
  loadSettings,
  persistCatalog,
  persistProject,
  persistSettings,
  removeProject,
} from './store/storage';
/* ------------------------------------------------------------------ */
/*  Константы и утилиты                                                */
/* ------------------------------------------------------------------ */

const INPUT_CLS =
  'w-full rounded-md border border-slate-700 bg-[#0b1119] px-2 py-1.5 text-sm text-slate-200 ' +
  'outline-none transition placeholder:text-slate-600 focus:border-indigo-500 focus:ring-1 ' +
  'focus:ring-indigo-500/40 disabled:opacity-60';

interface CurrencyInfo {
  code: CurrencyCode;
  label: string;
  symbol: string;
}

const CURRENCIES: readonly CurrencyInfo[] = [
  { code: 'BYN', label: 'Белорусский рубль (Br)', symbol: 'Br' },
  { code: 'RUB', label: 'Российский рубль (₽)', symbol: '₽' },
  { code: 'USD', label: 'Доллар США ($)', symbol: '$' },
];

function currencySymbol(code: CurrencyCode): string {
  const found = CURRENCIES.find((item) => item.code === code);
  return found ? found.symbol : code;
}

let uidCounter = 0;

/** Уникальный идентификатор для новых проектов. */
function uid(prefix: string): string {
  uidCounter += 1;
  return `${prefix}-${Date.now().toString(36)}-${uidCounter}`;
}

/** Читает файл в data:URL (для сохранения эскиза в проекте). */
function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (): void => {
      if (typeof reader.result === 'string') resolve(reader.result);
      else reject(new Error('Не удалось прочитать файл'));
    };
    reader.onerror = (): void => reject(reader.error ?? new Error('Ошибка чтения файла'));
    reader.readAsDataURL(file);
  });
}

/** Строит компактную миниатюру проекта (data:URL PNG) из рабочего изображения. */
function buildThumbnailDataUrl(image: PreparedImage): string | null {
  try {
    const maxWidth = 240;
    const scale = Math.min(1, maxWidth / image.width);
    const width = Math.max(1, Math.round(image.width * scale));
    const height = Math.max(1, Math.round(image.height * scale));

    const source = document.createElement('canvas');
    source.width = image.width;
    source.height = image.height;
    const sourceContext = source.getContext('2d');
    if (!sourceContext) return null;
    sourceContext.putImageData(image.imageData, 0, 0);

    const target = document.createElement('canvas');
    target.width = width;
    target.height = height;
    const targetContext = target.getContext('2d');
    if (!targetContext) return null;
    targetContext.imageSmoothingEnabled = true;
    targetContext.imageSmoothingQuality = 'high';
    targetContext.drawImage(source, 0, 0, width, height);
    return target.toDataURL('image/png');
  } catch {
    return null;
  }
}

/** Разбирает введённое число (поддерживает запятую как разделитель). */
function parseSize(raw: string): number | null {
  const normalized = raw.trim().replace(',', '.');
  if (normalized === '') return null;
  const value = Number(normalized);
  return Number.isFinite(value) && value > 0 ? value : null;
}

/** Округляет до десятых и возвращает строку для поля ввода. */
function formatSize(value: number): string {
  return String(Math.round(value * 10) / 10);
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Сравнение настроек трассировки по значениям: сохраняет идентичность
    состояния, когда дебаунс нечего менять (защита от лишних перезапусков). */
function sameTraceSettings(a: VektorTraceSettings, b: VektorTraceSettings): boolean {
  const keys = Object.keys(a) as Array<keyof VektorTraceSettings>;
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((key) => a[key] === b[key]);
}

/** Максимальная глубина стека Undo/Redo. */
const HISTORY_LIMIT = 30;

/** Снимок пользовательского состояния для истории Undo/Redo. */
interface HistorySnapshot {
  mask: Uint8Array | null;
  backgroundMode: BackgroundMode;
  tolerance: number;
  traceSettings: VektorTraceSettings;
  colorCount: number;
  mergeThreshold: number;
  yarnOverrides: Record<number, string>;
  customYarnColors: Record<number, string>;
  paletteVersion: number;
}

/** Глубокая копия настроек трассировки (включая ручную палитру). */
function cloneTraceSettings(settings: VektorTraceSettings): VektorTraceSettings {
  return {
    ...settings,
    customPalette: settings.customPalette
      ? settings.customPalette.map((entry) => ({ ...entry }))
      : null,
  };
}

/** Ближайшая запись ручной палитры VektorLab к образцу и её квадрат дистанции. */
function nearestCustomEntry(
  palette: PaletteColorEntry[],
  rgb: Rgb,
  sensitivity: number,
): { index: number; distSq: number } {
  let bestIndex = -1;
  let bestDistSq = Number.POSITIVE_INFINITY;
  for (let i = 0; i < palette.length; i++) {
    const candidate = hexToRgb(palette[i].hex);
    const distSq = perceptualColorDistSq(
      rgb.r,
      rgb.g,
      rgb.b,
      candidate.r,
      candidate.g,
      candidate.b,
      sensitivity,
    );
    if (distSq < bestDistSq) {
      bestDistSq = distSq;
      bestIndex = i;
    }
  }
  return { index: bestIndex, distSq: bestDistSq };
}

/** Порог «тот же цвет» для пипетки: квадрат перцептивной дистанции.
    ΔE < 3 — оттенок считается дубликатом и получает запас чувствительности,
    а не добавляется в палитру заново. */
const EYEDROPPER_DUPLICATE_DIST_SQ = 18;

/**
 * Индекс цвета слоя векторного документа, попавшего в точку `(x, y)`
 * (координаты изображения), или −1. Проверяются сверху вниз только
 * цветные слои (`layer-<индекс палитры>`); используется пипеткой
 * для удаления цвета, которого нет в colorMap под курсором.
 */
function hitTestVectorColorIndex(doc: VectorDocument, x: number, y: number): number {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.ceil(doc.width));
  canvas.height = Math.max(1, Math.ceil(doc.height));
  const context = canvas.getContext('2d');
  if (!context) return -1;

  for (let i = doc.layers.length - 1; i >= 0; i--) {
    const layer = doc.layers[i];
    const suffix = layer.id.split('-').pop() ?? '';
    if (!/^\d+$/.test(suffix)) continue;

    const combined = new Path2D();
    let hasAny = false;
    for (const path of layer.paths) {
      const d = subpathsToSvgPathD(path.subpaths);
      if (d) {
        combined.addPath(new Path2D(d));
        hasAny = true;
      }
    }
    if (!hasAny) continue;
    if (context.isPointInPath(combined, x, y)) return Number(suffix);
  }
  return -1;
}

/** Ближайший по перцептивной разнице ΔE другой цвет палитры (для быстрого слияния). */
function nearestColorId(color: PaletteColor, palette: PaletteColor[]): number {
  const source = rgbToLab(color.rgb.r, color.rgb.g, color.rgb.b);
  let bestId = -1;
  let bestDist = Number.POSITIVE_INFINITY;
  for (const other of palette) {
    if (other.id === color.id) continue;
    const candidate = rgbToLab(other.rgb.r, other.rgb.g, other.rgb.b);
    const dist = deltaE(source, candidate);
    if (dist < bestDist) {
      bestDist = dist;
      bestId = other.id;
    }
  }
  return bestId;
}

/** Ближайший по ΔE в Lab индекс цвета палитры для заданного HEX-цвета. */
function nearestPaletteIndexByHex(hex: string, palette: PaletteColor[]): number {
  const rgb = hexToRgb(hex);
  const source = rgbToLab(rgb.r, rgb.g, rgb.b);
  let bestIndex = 0;
  let bestDist = Number.POSITIVE_INFINITY;
  for (let i = 0; i < palette.length; i++) {
    const other = palette[i];
    const dist = deltaE(source, rgbToLab(other.rgb.r, other.rgb.g, other.rgb.b));
    if (dist < bestDist) {
      bestDist = dist;
      bestIndex = i;
    }
  }
  return bestIndex;
}

/** Цветовая индикация уровня сложности (бейдж и шкала в правой панели). */
function complexityLevelSkin(level: ComplexityReport['level']): {
  badge: string;
  bar: string;
} {
  switch (level) {
    case 'Лёгкий':
      return {
        badge: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300',
        bar: 'bg-emerald-400',
      };
    case 'Средний':
      return {
        badge: 'border-amber-500/40 bg-amber-500/10 text-amber-300',
        bar: 'bg-amber-400',
      };
    case 'Сложный':
      return {
        badge: 'border-orange-500/40 bg-orange-500/10 text-orange-300',
        bar: 'bg-orange-400',
      };
    default:
      return {
        badge: 'border-rose-500/40 bg-rose-500/10 text-rose-300',
        bar: 'bg-rose-400',
      };
  }
}

/* ------------------------------------------------------------------ */
/*  Мелкие UI-компоненты                                               */
/* ------------------------------------------------------------------ */

interface PanelProps {
  title: string;
  icon: LucideIcon;
  children: ReactNode;
}

function Panel({ title, icon: Icon, children }: PanelProps): ReactElement {
  return (
    <section className="mb-5">
      <h2 className="mb-2 flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
        <Icon className="h-3.5 w-3.5 text-indigo-400" />
        {title}
      </h2>
      <div className="space-y-3 rounded-lg border border-slate-800 bg-slate-900/40 p-3">{children}</div>
    </section>
  );
}

interface FieldProps {
  label: string;
  hint?: string;
  children: ReactNode;
}

function Field({ label, hint, children }: FieldProps): ReactElement {
  return (
    <label className="block">
      <span className="mb-1 flex items-baseline justify-between text-xs text-slate-400">
        {label}
        {hint ? <span className="text-[10px] text-slate-600">{hint}</span> : null}
      </span>
      {children}
    </label>
  );
}

interface ToolbarButtonProps {
  label: string;
  icon: LucideIcon;
  onClick: () => void;
  primary?: boolean;
  title?: string;
  disabled?: boolean;
}

function ToolbarButton({
  label,
  icon: Icon,
  onClick,
  primary = false,
  title,
  disabled = false,
}: ToolbarButtonProps): ReactElement {
  const base =
    'inline-flex items-center gap-2 rounded-md px-3 py-2 text-xs font-medium transition-colors ' +
    'focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/50 disabled:cursor-not-allowed disabled:opacity-50';
  const skin = primary
    ? 'bg-indigo-500 text-white hover:bg-indigo-400'
    : 'border border-slate-700 bg-slate-800/60 text-slate-300 hover:border-slate-600 hover:bg-slate-800 hover:text-slate-100';

  return (
    <button
      type="button"
      className={`${base} ${skin}`}
      onClick={onClick}
      title={title}
      disabled={disabled}
    >
      <Icon className="h-3.5 w-3.5" />
      {label}
    </button>
  );
}

/** Кнопка-инструмент холста. */
function ToolButton({
  label,
  icon: Icon,
  active = false,
  onClick,
}: {
  label: string;
  icon: LucideIcon;
  active?: boolean;
  onClick: () => void;
}): ReactElement {
  const skin = active
    ? 'border-indigo-500/60 bg-indigo-500/15 text-indigo-300'
    : 'border-slate-700 bg-slate-800/50 text-slate-400 hover:border-slate-600 hover:text-slate-200';
  return (
    <button
      type="button"
      className={`flex w-full items-center gap-2 rounded-md border px-2.5 py-2 text-xs transition-colors ${skin}`}
      onClick={onClick}
    >
      <Icon className="h-3.5 w-3.5 shrink-0" />
      <span className="truncate">{label}</span>
    </button>
  );
}

/** Выбор режима фона. */
function ModeButton({
  title,
  description,
  active,
  onClick,
}: {
  title: string;
  description: string;
  active: boolean;
  onClick: () => void;
}): ReactElement {
  const skin = active
    ? 'border-indigo-500/60 bg-indigo-500/15'
    : 'border-slate-700 bg-slate-800/40 hover:border-slate-600';
  return (
    <button
      type="button"
      className={`flex items-start gap-2 rounded-md border px-2.5 py-2 text-left transition-colors ${skin}`}
      onClick={onClick}
    >
      <span
        className={`mt-0.5 h-3 w-3 shrink-0 rounded-full border-2 ${
          active ? 'border-indigo-400 bg-indigo-400' : 'border-slate-600 bg-transparent'
        }`}
      />
      <span className="min-w-0">
        <span className={`block text-xs ${active ? 'text-indigo-200' : 'text-slate-300'}`}>
          {title}
        </span>
        <span className="block text-[10px] leading-tight text-slate-600">{description}</span>
      </span>
    </button>
  );
}

function StatusPill({ status }: { status: DbStatus }): ReactElement {
  if (status === 'connected') {
    return (
      <span className="inline-flex items-center gap-2 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 py-1.5 text-xs text-emerald-400">
        <Database className="h-3.5 w-3.5" />
        Локальная БД: подключена
      </span>
    );
  }

  if (status === 'browser') {
    return (
      <span className="inline-flex items-center gap-2 rounded-full border border-slate-600/60 bg-slate-800/60 px-3 py-1.5 text-xs text-slate-400">
        <Monitor className="h-3.5 w-3.5" />
        Браузерный режим
      </span>
    );
  }

  return (
    <span className="inline-flex items-center gap-2 rounded-full border border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-xs text-amber-400">
      <Activity className="h-3.5 w-3.5 animate-pulse" />
      Проверка соединения…
    </span>
  );
}

function ResultRow({ label, value }: { label: string; value: string }): ReactElement {
  return (
    <div className="flex items-baseline justify-between gap-3 text-xs">
      <span className="text-slate-500">{label}</span>
      <span className="font-medium tabular-nums text-slate-300">{value}</span>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  Экран приложения                                                   */
/* ------------------------------------------------------------------ */

export default function App(): ReactElement {
  /* ---- Настройки и статус Electron ---- */
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [status, setStatus] = useState<DbStatus>('checking');

  /* ---- Эскиз и маска ---- */
  const [prepared, setPrepared] = useState<PreparedImage | null>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [mask, setMask] = useState<Uint8Array | null>(null);
  const [backgroundMode, setBackgroundMode] = useState<BackgroundMode>('auto');
  const [tolerance, setTolerance] = useState(16);
  const [tool, setTool] = useState<CanvasTool>('hand');
  const [showMask, setShowMask] = useState(false);

  /* ---- История Undo/Redo ---- */
  const [historyPast, setHistoryPast] = useState<HistorySnapshot[]>([]);
  const [historyFuture, setHistoryFuture] = useState<HistorySnapshot[]>([]);
  /** При восстановлении снимка маску берём из истории, а не пересчитываем. */
  const historyRestoringMaskRef = useRef(false);
  /** Актуальные обработчики Undo/Redo для глобального keydown. */
  const historyActionsRef = useRef<{ undo: () => void; redo: () => void }>({
    undo: () => {},
    redo: () => {},
  });

  /* ---- Размеры ковра ---- */
  const [sizeCm, setSizeCm] = useState<{ width: string; height: string }>({
    width: '100',
    height: '100',
  });
  const [keepProportions, setKeepProportions] = useState(true);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const sizeInitRef = useRef<PreparedImage | null>(null);

  /* ---- Палитра цветов (Этап 2) ---- */
  const [colorCount, setColorCount] = useState(6);
  const [colorCountStable, setColorCountStable] = useState(6);
  const [mergeThreshold, setMergeThreshold] = useState(4);
  const [paletteVersion, setPaletteVersion] = useState(0);
  const [viewMode, setViewMode] = useState<ViewMode>('original');
  const [hoverColor, setHoverColor] = useState<number | null>(null);
  const [pinnedColor, setPinnedColor] = useState<number | null>(null);
  const [paletteState, setPaletteState] = useState<PaletteColor[] | null>(null);
  const [colorMapState, setColorMapState] = useState<Int16Array | null>(null);
  /* Область выбора оттенка пряжи: только текущая линейка или весь каталог
     (кросс-библиотечный подбор с префиксами линеек). */
  const [yarnLineScope, setYarnLineScope] = useState<'current' | 'all'>('current');
  /** Показывать на холсте цвета выбранной пряжи вместо цветов эскиза. */
  const [useYarnColors, setUseYarnColors] = useState(true);
  /** Ручные HEX-цвета по id палитры (палитровый колор-пикер). */
  const [customYarnColors, setCustomYarnColors] = useState<Record<number, string>>({});

  /* ---- Векторная трассировка VektorLab (движок vektor) ---- */
  /** Параметры трассировки: билилатерал, суперсемплирование, кривые, топология. */
  const [traceSettings, setTraceSettings] = useState<VektorTraceSettings>(
    DEFAULT_VEKTOR_TRACE_SETTINGS,
  );
  /** Сырой векторный документ трассировки (координаты предобработанного растра). */
  const [traceVectorDoc, setTraceVectorDoc] = useState<VectorDocument | null>(null);
  /** Единый контурный документ трассировки: одна Безье-цепь на границу цветов. */
  const [traceContourVectorDoc, setTraceContourVectorDoc] = useState<VectorDocument | null>(null);
  /** Контуры трассировки (полилинии из кривых Безье) в координатах рабочего изображения. */
  const [traceContours, setTraceContours] = useState<ContourPath[] | null>(null);
  /** Отчёт анализа сложности: считается в фоновом воркере. */
  const [complexityReport, setComplexityReport] = useState<ComplexityReport | null>(null);
  /** Идёт фоновая обработка (трассировка или анализ сложности). */
  const [traceBusy, setTraceBusy] = useState(false);
  /** Режим пипетки: добавление оттенка с оригинала или удаление цвета. */
  const [eyedropperMode, setEyedropperMode] = useState<'add' | 'remove'>('add');
  /** Дебаунс параметров трассировки: тяжёлый переразбор не дёргает слайдер. */
  const [traceSettingsStable, setTraceSettingsStable] = useState<VektorTraceSettings>(
    DEFAULT_VEKTOR_TRACE_SETTINGS,
  );

  /* ---- Контуры и анализ сложности (Этап 3) ---- */
  /** Ширина строчки пистолета, мм. */
  const [gunWidthMm, setGunWidthMm] = useState(5);
  /** Минимальная площадь мелкой детали, мм². */
  const [minIslandAreaMm2, setMinIslandAreaMm2] = useState(120);
  /** Толщина линий контура для режима «Контуры», px. */
  const [lineThicknessPx, setLineThicknessPx] = useState(2);
  /** Инверсия контуров: белые линии на чёрном (для проектора). */
  const [invertContours, setInvertContours] = useState(false);
  const [isMirrored, setIsMirrored] = useState(false);
  const [isProjectorMode, setIsProjectorMode] = useState(false);
  /** Настройки панели «Слои / Разметка» (сетка, крест, круги, наклонные). */
  const [guideSettings, setGuideSettings] = useState<GuideSettings>(() =>
    createDefaultGuideSettings(),
  );
  /** Пульт многоэкранного Проектора 2.0. */
  const [projectorOpen, setProjectorOpen] = useState(false);
  /** Состояние сцены проектора (слои-картинки, фон, скрытие кнопок). */
  const [projectorScene, setProjectorScene] = useState<ProjectorSceneState>(() =>
    createEmptyProjectorScene(),
  );
  /** Мост связи пульта и окна проекции (IPC Electron или BroadcastChannel). */
  const [projectorBridge] = useState(() => createProjectorBridge());

  /* Синхронизация сцены: пульт → окно проекции, окно → пульт (drag/pan). */
  const projectorSceneRef = useRef(projectorScene);
  projectorSceneRef.current = projectorScene;
  /** Сцена, полученная от Stage Window: её не возвращаем эхом в Stage (BUG-23). */
  const stageSceneRef = useRef<ProjectorSceneState | null>(null);

  useEffect(
    () =>
      projectorBridge.onStageState((state) => {
        const normalized = normalizeProjectorScene(state);
        if (normalized) {
          stageSceneRef.current = normalized;
          setProjectorScene(normalized);
        }
      }),
    [projectorBridge],
  );

  useEffect(
    () =>
      projectorBridge.onRequest(() => projectorBridge.sync(projectorSceneRef.current)),
    [projectorBridge],
  );

  useEffect(() => {
    /* Сцена из пульта уже у пульта: skipControl не возвращает её эхом.
       Сцена из Stage уже в Stage: skipStage не откатывает drag эхом. */
    projectorBridge.sync(projectorScene, {
      skipControl: projectorScene === controlSceneRef.current,
      skipStage: projectorScene === stageSceneRef.current,
    });
  }, [projectorBridge, projectorScene]);

  /* Персист калибровки проектора в settings.json через существующий механизм
     настроек: сцена остаётся источником истины для окна проекции, а на диск
     сохраняется только её калибровочная часть. */
  useEffect(() => {
    if (!settingsHydratedRef.current) return;
    const calibration = normalizeProjectorCalibration(projectorScene.calibration);
    if (sameProjectorCalibration(settings.projectorCalibration, calibration)) return;
    const next: AppSettings = { ...settings, projectorCalibration: calibration };
    setSettings(next);
    void persistSettings(next);
  }, [projectorScene.calibration, settings]);

  /* ---- Пряжа, смета и проекты (Этап 4) ---- */
  /** Каталог пряжи (Пехорка + пользовательские линейки). */
  const [catalog, setCatalog] = useState<YarnCatalog>(PEKHORKA_CATALOG);
  /** Ручные замены подобранных оттенков: цвет → оттенок. */
  const [yarnOverrides, setYarnOverrides] = useState<Record<number, string>>({});
  /** Модальные окна. */
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [projectsOpen, setProjectsOpen] = useState(false);
  const [saveDialogOpen, setSaveDialogOpen] = useState(false);
  /** Список проектов из локальной БД. */
  const [projects, setProjects] = useState<SavedProjectMeta[]>([]);
  const [projectsLoading, setProjectsLoading] = useState(false);
  /** Название проекта в диалоге сохранения. */
  const [projectName, setProjectName] = useState('');
  const [saveError, setSaveError] = useState<string | null>(null);
  /** Текущий открытый проект: повторное сохранение обновляет его. */
  const currentProjectIdRef = useRef<string | null>(null);
  const projectCreatedAtRef = useRef<string | null>(null);
  /** data:URL исходного файла эскиза (для восстановления проекта). */
  const sourceDataUrlRef = useRef<string | null>(null);
  /** Каталог загружен — можно начинать сохранять его изменения. */
  const catalogLoadedRef = useRef(false);
  /** Настройки загружены из хранилища — можно сохранять калибровку проектора. */
  const settingsHydratedRef = useRef(false);

  /** Контуры и эскиз (SVG / PNG) */
  const [exportOpen, setExportOpen] = useState(false);
  /** Живая примерка ковра в интерьере. */
  const [isMockupOpen, setIsMockupOpen] = useState(false);

  /* Дебаунс ползунка «Количество цветов», чтобы квантизация не тянула слайдер. */
  useEffect(() => {
    const timer = window.setTimeout(() => setColorCountStable(colorCount), 300);
    return () => window.clearTimeout(timer);
  }, [colorCount]);

  /* Дебаунс настроек VektorLab: трассировка запускается после паузы в 300 мс.
     Если значения не изменились, идентичность состояния сохраняется — иначе
     эффект трассировки получил бы новый объект и перезапустился бы зря. */
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setTraceSettingsStable((previous) =>
        sameTraceSettings(previous, traceSettings) ? previous : traceSettings,
      );
    }, 300);
    return () => window.clearTimeout(timer);
  }, [traceSettings]);

  /* ---- Фоновый воркер трассировки VektorLab ---- */
  /* Один воркер на всё приложение: тяжёлые проходы (трассировка, слияние
     палитры, анализ сложности) выполняются вне основного потока, а индикатор
     «Обработка...» отражает наличие выполняемых или отложенных заданий.
     Эффект объявлен раньше эффектов трассировки и сложности: к моменту их
     запуска клиент уже создан. */
  const traceClientRef = useRef<TraceWorkerClient | null>(null);
  /** Режим выполнения заданий (Web Worker / основной поток) — для отладки. */
  const [workerMode, setWorkerMode] = useState<WorkerMode>('worker');
  /** Панель отладки развёрнута. */
  const [debugOpen, setDebugOpen] = useState(false);

  useEffect(() => {
    installDebugErrorHandlers();
    const client = new TraceWorkerClient({
      onBusyChange: setTraceBusy,
      onLog: (entry) => debugLog(entry.source, entry.level, entry.message, entry.durationMs),
      onModeChange: setWorkerMode,
    });
    setWorkerMode(client.mode);
    traceClientRef.current = client;
    return () => {
      client.dispose();
      traceClientRef.current = null;
    };
  }, []);

  /* ---- Старт: настройки, каталог и список проектов ---- */
  useEffect(() => {
    let cancelled = false;

    async function bootstrap(): Promise<void> {
      let loadedSettings: AppSettings | null = null;
      try {
        loadedSettings = await loadSettings();
      } catch {
        loadedSettings = null;
      }
      if (cancelled) return;
      if (loadedSettings) {
        const mergedSettings: AppSettings = {
          ...DEFAULT_SETTINGS,
          ...loadedSettings,
          exchangeRates: { ...DEFAULT_SETTINGS.exchangeRates, ...loadedSettings.exchangeRates },
          projectorCalibration: normalizeProjectorCalibration(loadedSettings.projectorCalibration),
        };
        setSettings(mergedSettings);
        setProjectorScene((previous) => ({
          ...previous,
          calibration: normalizeProjectorCalibration(mergedSettings.projectorCalibration),
        }));
      }
      settingsHydratedRef.current = true;
      setStatus(window.api ? 'connected' : 'browser');

      try {
        const loadedCatalog = await loadCatalog();
        if (!cancelled && loadedCatalog) {
          /* Автодополнение стандартного каталога Пехорки до 271 оттенка:
             добавляются только недостающие позиции, правки пользователя
             (цены, названия, ссылки) сохраняются. */
          setCatalog(mergeMissingShades(loadedCatalog, PEKHORKA_CATALOG).catalog);
        }
      } catch {
        // Каталог недоступен — работаем со стартовым справочником из пакета.
      }
      if (cancelled) return;
      catalogLoadedRef.current = true;

      await refreshProjectsList();
    }

    void bootstrap();
    return () => {
      cancelled = true;
    };
  }, []);

  /* Персист каталога (браузер и Electron) с дебаунсом. */
  useEffect(() => {
    if (!catalogLoadedRef.current) return;
    const timer = window.setTimeout(() => {
      void persistCatalog(catalog);
    }, 500);
    return () => window.clearTimeout(timer);
  }, [catalog]);

  function updateSetting<K extends keyof AppSettings>(key: K, value: AppSettings[K]): void {
    const next: AppSettings = { ...settings, [key]: value };
    setSettings(next);
    void persistSettings(next);
  }

  /** Полное обновление настроек (из модального окна). */
  function handleSettingsChange(next: AppSettings): void {
    const normalized: AppSettings = {
      ...next,
      projectorCalibration: normalizeProjectorCalibration(next.projectorCalibration),
    };
    setSettings(normalized);
    setProjectorScene((previous) => ({
      ...previous,
      calibration: normalizeProjectorCalibration(normalized.projectorCalibration),
    }));
    void persistSettings(normalized);
  }

  /** Точечное обновление параметров векторной трассировки VektorLab. */
  function updateTraceSetting<K extends keyof VektorTraceSettings>(
    key: K,
    value: VektorTraceSettings[K],
  ): void {
    setTraceSettings((previous) => ({ ...previous, [key]: value }));
  }

  /* ---- Пересчёт маски при смене эскиза / режима / чувствительности ---- */
  useEffect(() => {
    if (!prepared) {
      historyRestoringMaskRef.current = false;
      setMask(null);
      return;
    }
    if (historyRestoringMaskRef.current) {
      historyRestoringMaskRef.current = false;
      return;
    }
    setMask(createRugMask(prepared, backgroundMode, tolerance));
    debugLog(
      'ui',
      'info',
      `Фон: режим «${backgroundMode}», чувствительность ${tolerance} — маска пересчитана`,
    );
  }, [prepared, backgroundMode, tolerance]);

  /* ---- Геометрия по маске ---- */
  const bbox = useMemo(() => {
    if (!prepared || !mask) return null;
    return computeBoundingBox(mask, prepared.width, prepared.height);
  }, [prepared, mask]);

  const widthCm = parseSize(sizeCm.width);
  const heightCm = parseSize(sizeCm.height);

  const geometry = useMemo(() => {
    if (!prepared || !mask || !bbox || widthCm === null || heightCm === null) return null;
    if (bbox.width <= 0 || bbox.height <= 0) return null;
    // Заданные размеры — габариты ковра; габариты эскиза выводятся пропорционально маске.
    const sketchWidthCm = widthCm * (prepared.width / bbox.width);
    const sketchHeightCm = heightCm * (prepared.height / bbox.height);
    const area = computeRugArea(
      mask,
      prepared.width,
      prepared.height,
      sketchWidthCm,
      sketchHeightCm,
    );
    return {
      sketchWidthCm,
      sketchHeightCm,
      areaCm2: area.areaCm2,
      areaM2: area.areaM2,
      fillRatio: area.fillRatio,
    };
  }, [prepared, mask, bbox, widthCm, heightCm]);

  /* ---- Метрики палитры: пиксели ковра и сантиметры на пиксель ---- */
  const baseMetrics = useMemo<PaletteMetrics | null>(() => {
    if (!mask) return null;
    return { totalMaskPixels: countRugPixels(mask), cmPerPxX: 1, cmPerPxY: 1 };
  }, [mask]);

  const metrics = useMemo<PaletteMetrics | null>(() => {
    if (!prepared || !mask || !geometry) return null;
    return {
      totalMaskPixels: countRugPixels(mask),
      cmPerPxX: geometry.sketchWidthCm / prepared.width,
      cmPerPxY: geometry.sketchHeightCm / prepared.height,
    };
  }, [prepared, mask, geometry]);

  /* Прямоугольник ковра в изображении + габариты в см: источник
     геометрии разметки (сетка в реальных сантиметрах и т.д.). */
  const guideBox = useMemo<GuideBox | null>(() => {
    if (!bbox || widthCm === null || heightCm === null) return null;
    if (bbox.width <= 0 || bbox.height <= 0 || widthCm <= 0 || heightCm <= 0) return null;
    return { x: bbox.x, y: bbox.y, width: bbox.width, height: bbox.height, widthCm, heightCm };
  }, [bbox, widthCm, heightCm]);

  /* Разметка холста и сцены проектора — общие настройки и габариты. */
  useEffect(() => {
    setProjectorScene((previous) => ({
      ...previous,
      guides: guideSettings,
      guidesBoxCm: { widthCm: widthCm ?? 0, heightCm: heightCm ?? 0 },
      guidesRugNorm:
        prepared !== null && bbox !== null && prepared.width > 0 && prepared.height > 0
          ? {
              x: bbox.x / prepared.width,
              y: bbox.y / prepared.height,
              width: bbox.width / prepared.width,
              height: bbox.height / prepared.height,
            }
          : previous.guidesRugNorm,
    }));
  }, [guideSettings, widthCm, heightCm, prepared, bbox]);

  /* ---- Векторная трассировка VektorLab: палитра, карта цветов, слои ---- */
  /* Габариты ковра нужны мосту только для метрик площадей палитры (они
     пересчитываются заново при показе), поэтому ре-трассировка при вводе
     размеров не запускается — значения читаются из ссылки. */
  const traceGeometryRef = useRef({ widthCm: 0, heightCm: 0, bbox: null as BoundingBox | null });
  traceGeometryRef.current = { widthCm: widthCm ?? 0, heightCm: heightCm ?? 0, bbox };

  /* Тяжёлая трассировка выполняется в фоновом воркере: debounce 200 мс
     после последнего изменения (клик «Волшебной палочкой», ползунки,
     маска). Результат применяется, только пока эффект не перезапущен:
     локальный флаг `cancelled` обнуляется при каждой смене зависимостей,
     а сам клиент дополнительно возвращает `stale` для отброшенных задач.
     Сравнение с внутренним `requestId` клиента не используется — счётчики
     у App и TraceWorkerClient разные. */
  useEffect(() => {
    const client = traceClientRef.current;
    if (!prepared || !mask || !baseMetrics) {
      setPaletteState(null);
      setColorMapState(null);
      setTraceVectorDoc(null);
      setTraceContourVectorDoc(null);
      setTraceContours(null);
      return;
    }
    if (!client) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      const geometry = traceGeometryRef.current;
      void client
        .requestTrace({
          imageData: prepared.imageData,
          rugMask: mask,
          widthCm: geometry.widthCm,
          heightCm: geometry.heightCm,
          boundingBox: geometry.bbox,
          settings: traceSettingsStable,
          colorCount: colorCountStable,
          mergeThreshold,
          baseMetrics,
        })
        .then((outcome) => {
          // Эффект перезапущен или воркер размонтирован — состояние не трогаем.
          if (cancelled || traceClientRef.current !== client) return;
          if (outcome.status === 'error') {
            console.error('Ошибка трассировки:', outcome.error);
            return;
          }
          if (outcome.status !== 'ok') return;
          setPaletteState(outcome.value.palette);
          setColorMapState(outcome.value.colorMap);
          setTraceVectorDoc(outcome.value.vectorDoc);
          setTraceContourVectorDoc(outcome.value.contourVectorDoc);
          setTraceContours(outcome.value.contours);
        });
    }, 200);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    prepared,
    mask,
    traceSettingsStable,
    colorCountStable,
    mergeThreshold,
    paletteVersion,
    baseMetrics,
  ]);

  /* ---- Активные палитра и карта цветов ---- */
  /* Шум, границы и градиенты гладит сам движок VektorLab (bilateral,
     despeckle, порог деталей) внутри фонового воркера, поэтому результат
     берётся напрямую из трассировки — без дублирующих проходов
     мажоритарного фильтра и подавления шума по рабочему растр 1000×1000. */
  const activePalette = paletteState;
  const activeColorMap = colorMapState;

  /* Длина контуров трассировки, м — входная метрика анализа сложности. */
  const totalContourMeters = useMemo(() => {
    if (!traceContours || traceContours.length === 0) return 0;
    let totalMm = 0;
    for (const contour of traceContours) totalMm += contour.lengthMm;
    return totalMm / 1000;
  }, [traceContours]);

  /* Палитра для отображения: проценты и площади пересчитываются под текущие размеры ковра. */
  const displayPalette = useMemo<PaletteColor[] | null>(() => {
    if (!activePalette || !metrics) return null;
    const recalculated = recalculatePaletteMetrics(activePalette, metrics);
    return [...recalculated].sort((a, b) => b.pixelCount - a.pixelCount);
  }, [activePalette, metrics]);

  const highlightColor = hoverColor ?? pinnedColor;

  /* ---- Контуры эскиза (Этап 3) ---- */
  /* Полилинии берутся из трассировки VektorLab: мост дискретизирует кривые
     Безье в координатах рабочего изображения. Отдельный пиксельный проход
     extractContours по растр 1000×1000 убран — он дублировал готовые контуры
     и занимал основной поток. */

  /* ---- Анализ сложности (Этап 3) ---- */
  /* Считается в фоновом воркере по актуальной карте цветов: основной поток
     не блокируется. Локальный флаг `cancelled` отбрасывает результат, если
     эффект уже перезапущен (новая трассировка, новые размеры, новый порог),
     а клиент сам помечает отложенное задание как `stale`. */
  useEffect(() => {
    const client = traceClientRef.current;
    if (!prepared || !mask || !activeColorMap || widthCm === null || heightCm === null) {
      setComplexityReport(null);
      return;
    }
    if (!client) return;
    let cancelled = false;
    const startedAt = Date.now();
    void client
      .requestComplexity({
        colorMap: activeColorMap,
        rugMask: mask,
        width: prepared.width,
        height: prepared.height,
        widthCm,
        heightCm,
        boundingBox: bbox,
        paletteColorCount: activePalette ? activePalette.length : 0,
        totalContourMeters,
        gunWidthMm,
        minIslandAreaMm2,
      })
      .then((outcome) => {
        if (cancelled || traceClientRef.current !== client) return;
        if (outcome.status === 'error') {
          console.error('Ошибка анализа сложности:', outcome.error);
          return;
        }
        if (outcome.status === 'stale') {
          debugLog('trace', 'info', 'Анализ сложности: отменён (устарел)');
          return;
        }
        setComplexityReport(outcome.value);
        debugLog(
          'trace',
          'info',
          `Анализ сложности: пересчитан (индекс ${outcome.value.complexityIndex.toFixed(1)})`,
          Date.now() - startedAt,
        );
      });
    return () => {
      cancelled = true;
    };
  }, [
    prepared,
    mask,
    activeColorMap,
    bbox,
    widthCm,
    heightCm,
    activePalette,
    totalContourMeters,
    gunWidthMm,
    minIslandAreaMm2,
  ]);

  /* ---- Подбор оттенков Пехорки для цветов палитры (Этап 4) ---- */
  const selectedLine = useMemo(() => {
    const byId = catalog.lines.find((line) => line.id === settings.selectedLineId);
    return byId ?? catalog.lines[0] ?? null;
  }, [catalog, settings.selectedLineId]);

  /* Опции оттенков для выпадающего списка: текущая линейка или весь каталог.
     Кросс-библиотечные строки получают префикс линейки, цену в выбранной
     валюте и подсказку «где купить в РБ» (группа оттенка). */
  const shadeOptions = useMemo<ColorSelectDropdownOption[]>(() => {
    const lines = yarnLineScope === 'all' ? catalog.lines : selectedLine ? [selectedLine] : [];
    const options: ColorSelectDropdownOption[] = [];
    for (const line of lines) {
      const prefix = yarnLinePrefix(line.name);
      for (const shade of line.shades) {
        const crossLine = selectedLine !== null && line.id !== selectedLine.id;
        const parts: string[] = [];
        if (crossLine) parts.push(line.name);
        parts.push(formatMoney(shade.priceByn, settings.currency, settings.exchangeRates));
        if (crossLine && shade.group) parts.push(shade.group);
        options.push({
          id: shade.id,
          color: shade.hex,
          label: `№${shade.number} ${shade.name}`,
          badge: yarnLineScope === 'all' || crossLine ? prefix : undefined,
          sublabel: parts.join(' · '),
        });
      }
    }
    return options;
  }, [catalog, selectedLine, yarnLineScope, settings.currency, settings.exchangeRates]);

  const yarnMatches = useMemo<YarnMatch[] | null>(() => {
    if (!displayPalette || !selectedLine || selectedLine.shades.length === 0) return null;
    const auto = matchColorsToYarn(displayPalette, selectedLine.shades);
    if (auto.length !== displayPalette.length) return null;
    return auto.map((match) => {
      const override = yarnOverrides[match.colorId];
      /* Ручной оттенок может принадлежать любой линейке каталога —
         смета и закупка считают его глобально (кросс-библиотечный выбор). */
      const valid = override !== undefined && findShade(catalog, override) !== null;
      return valid && override ? { ...match, shadeId: override } : match;
    });
  }, [displayPalette, selectedLine, yarnOverrides, catalog]);

  /* HEX-коды оттенков по id цвета: цвет выбранного оттенка пряжи для холста. */
  const shadeHexByColorId = useMemo<Record<number, string>>(() => {
    const map: Record<number, string> = {};
    if (yarnMatches && selectedLine) {
      for (const match of yarnMatches) {
        const shade = selectedLine.shades.find((item) => item.id === match.shadeId);
        if (shade) map[match.colorId] = shade.hex;
      }
    }
    return map;
  }, [yarnMatches, selectedLine]);

  /* Цвета по индексу colorMap для режима «Цвета пряжи»: оттенок выбранной
     пряжи (или ручной цвет из колор-пикера), если включено «Отображать
     цвета выбранной пряжи», иначе оригинальные цвета эскиза. */
  const yarnPalette = useMemo<Rgb[] | null>(() => {
    if (!activePalette) return null;
    return buildDisplayPalette({
      basePalette: activePalette.map((color) => color.rgb),
      shadeHexByColorId,
      customHexByColorId: customYarnColors,
      useYarnColors,
    });
  }, [activePalette, shadeHexByColorId, customYarnColors, useYarnColors]);

  /* ---- Слои vectorDoc в координатах рабочего изображения ---- */
  /* Документ трассировки задан в пикселях предобработанного растра
     (суперсемплирование), поэтому масштабируется до рабочего размера.
     Цвета слоёв привязываются к актуальной палитре по ближайшему ΔE:
     так ручные слияния, удаления и подбор пряжи не рассинхронизируют
     слои с цветами, а id слоя перенумеровывается в пространство id палитры,
     чтобы подсветка холста совпадала с подсветкой растра. */
  const displayVectorDoc = useMemo<VectorDocument | null>(() => {
    if (!traceVectorDoc || !prepared || !activePalette || activePalette.length === 0) return null;
    if (traceVectorDoc.width <= 0 || traceVectorDoc.height <= 0) return null;

    const scaled = scaleVectorDocument(
      traceVectorDoc,
      prepared.width / traceVectorDoc.width,
      prepared.height / traceVectorDoc.height,
    );
    const displayHexMap = buildDisplayHexMap(
      activePalette,
      shadeHexByColorId,
      customYarnColors,
      useYarnColors,
    );

    const layerPalette: PaletteColor[] = [];
    const displayMap: Record<number, string> = {};
    const layers = scaled.layers.map((layer, index) => {
      const suffix = layer.id.split('-').pop() ?? '';
      const isColorLayer = /^\d+$/.test(suffix);
      const nearest = isColorLayer ? nearestPaletteIndexByHex(layer.color, activePalette) : 0;
      const target = activePalette[nearest];
      layerPalette[index] = target;
      displayMap[index] = isColorLayer
        ? (displayHexMap[target.id] ?? target.hex)
        : layer.color;
      return isColorLayer ? { ...layer, id: `layer-${nearest}` } : layer;
    });

    return recolorVectorDocument({ ...scaled, layers }, layerPalette, displayMap);
  }, [traceVectorDoc, prepared, activePalette, shadeHexByColorId, customYarnColors, useYarnColors]);

  /* ---- Контурный документ в координатах рабочего изображения ---- */
  /* Одна Безье-цепь на границу двух цветов — рисуется в режиме «Контуры»
     и служит источником для SVG-экспорта контуров. Масштабируется до
     размера рабочего изображения тем же правилом, что и displayVectorDoc;
     id слоёв перенумеровываются в пространство id палитры, чтобы
     подсветка совпадала с подсветкой растра. */
  const displayContourVectorDoc = useMemo<VectorDocument | null>(() => {
    if (!traceContourVectorDoc || !prepared || !activePalette || activePalette.length === 0) {
      return null;
    }
    if (traceContourVectorDoc.width <= 0 || traceContourVectorDoc.height <= 0) return null;

    const scaled = scaleVectorDocument(
      traceContourVectorDoc,
      prepared.width / traceContourVectorDoc.width,
      prepared.height / traceContourVectorDoc.height,
    );
    const layers = scaled.layers.map((layer) => {
      const suffix = layer.id.split('-').pop() ?? '';
      if (!/^\d+$/.test(suffix)) return layer;
      const nearest = nearestPaletteIndexByHex(layer.color, activePalette);
      return { ...layer, id: `layer-${nearest}` };
    });
    return { ...scaled, layers };
  }, [traceContourVectorDoc, prepared, activePalette]);

  /* ---- Отдельное окно пульта Проектора 2.0 (Electron, BUG-20) ---- */
  /* Главное окно — источник истины: оно публикует в main снимок данных
     рабочего пространства (только изменённые поля) и принимает команды
     пульта (сцена, разметка, быстрый фулскрин). Публикация выполняется
     только пока окно пульта открыто. */
  const controlOpenRef = useRef(false);
  /** Последний опубликованный снимок: для диффа изменённых полей. */
  const lastControlPublishedRef = useRef<ProjectorControlWorkspace | null>(null);
  /** Кэш снимка prepared по объекту-источнику: пиксели не уходят в IPC повторно. */
  const preparedSnapshotRef = useRef<{
    source: typeof prepared;
    snapshot: ReturnType<typeof toPreparedImageSnapshot>;
  } | null>(null);
  /** Сцена, полученная от пульта: её не нужно возвращать пульту эхом. */
  const controlSceneRef = useRef<ProjectorSceneState | null>(null);

  const publishControlSnapshot = useCallback((): void => {
    const api = window.api;
    if (!api) return;
    /* Снимок пикселей кэшируется по identity prepared: пока изображение
       не менялось, в IPC уходит тот же объект (дифф его пропустит). */
    const cachedPrepared = preparedSnapshotRef.current;
    const preparedSnapshot =
      cachedPrepared && cachedPrepared.source === prepared
        ? cachedPrepared.snapshot
        : toPreparedImageSnapshot(prepared);
    preparedSnapshotRef.current = { source: prepared, snapshot: preparedSnapshot };
    const next: ProjectorControlWorkspace = {
      prepared: preparedSnapshot,
      mask,
      colorMap: activeColorMap,
      yarnPalette,
      vectorDoc: displayVectorDoc,
      contourPaths: traceContours,
      contourThicknessPx: lineThicknessPx,
      projects,
      guides: guideSettings,
    };
    const previous = lastControlPublishedRef.current;
    /* Первый раз — полный снимок, дальше только изменённые поля: пульт
       сохраняет идентичность неизменённых данных. */
    const patch = previous ? diffProjectorControlWorkspace(previous, next) : next;
    lastControlPublishedRef.current = next;
    void api.projectorControlPublish(patch);
  }, [
    prepared,
    mask,
    activeColorMap,
    yarnPalette,
    displayVectorDoc,
    traceContours,
    lineThicknessPx,
    projects,
    guideSettings,
  ]);

  const publishControlRef = useRef(publishControlSnapshot);
  publishControlRef.current = publishControlSnapshot;

  useEffect(() => {
    const api = window.api;
    if (!api) return;
    const unsubscribeOpen = api.onProjectorControlOpenChanged((open) => {
      controlOpenRef.current = open;
      if (open) publishControlRef.current();
    });
    const unsubscribeRequest = api.onProjectorControlPublishRequest(() => {
      publishControlRef.current();
    });
    const unsubscribeScene = api.onProjectorControlScene((state) => {
      const normalized = normalizeProjectorScene(state);
      if (!normalized) return;
      controlSceneRef.current = normalized;
      setProjectorScene(normalized);
    });
    const unsubscribeGuides = api.onProjectorControlGuides((settings) => {
      setGuideSettings(settings);
    });
    const unsubscribeFullscreen = api.onProjectorControlQuickFullscreen(() => {
      setIsProjectorMode(true);
    });
    return () => {
      unsubscribeOpen();
      unsubscribeRequest();
      unsubscribeScene();
      unsubscribeGuides();
      unsubscribeFullscreen();
    };
  }, []);

  /* Обновление данных → свежий патч снимка в main (только пока пульт открыт). */
  useEffect(() => {
    if (!window.api || !controlOpenRef.current) return;
    publishControlSnapshot();
  }, [publishControlSnapshot]);

  /* ---- Смета: пряжа, материалы, труд, наценка (Этап 4) ---- */
  const estimate = useMemo<EstimateResult | null>(() => {
    if (
      !displayPalette ||
      !yarnMatches ||
      !selectedLine ||
      selectedLine.shades.length === 0 ||
      !geometry ||
      widthCm === null ||
      heightCm === null ||
      displayPalette.length === 0
    ) {
      return null;
    }
    return calculateEstimate({
      settings,
      catalog,
      colorIds: displayPalette.map((color) => color.id),
      colorAreasM2: displayPalette.map((color) => color.areaM2),
      shadeIds: yarnMatches.map((match) => match.shadeId),
      rugWidthCm: widthCm,
      rugHeightCm: heightCm,
      rugAreaM2: geometry.areaM2,
      laborMultiplier: complexityReport ? complexityReport.laborMultiplier : 1,
    });
  }, [
    displayPalette,
    yarnMatches,
    selectedLine,
    geometry,
    widthCm,
    heightCm,
    settings,
    catalog,
    complexityReport,
  ]);

  /* ---- Инициализация размеров при новом эскизе: большая сторона = 100 см ---- */
  useEffect(() => {
    if (!prepared || !mask || sizeInitRef.current === prepared) return;
    sizeInitRef.current = prepared;
    const box = computeBoundingBox(mask, prepared.width, prepared.height);
    const ratio =
      box && box.width > 0 ? box.height / box.width : prepared.height / prepared.width;
    const big = 100;
    if (ratio >= 1) {
      setSizeCm({ width: formatSize(big / ratio), height: formatSize(big) });
    } else {
      setSizeCm({ width: formatSize(big), height: formatSize(big * ratio) });
    }
  }, [prepared, mask]);

  /* ---- Загрузка эскиза ---- */
  async function handleFile(file: File): Promise<void> {
    if (!isSupportedImageFile(file)) {
      setLoadError('Формат не поддерживается: нужен PNG, JPG, WebP или SVG.');
      return;
    }
    try {
      const image = await loadImageFromFile(file);
      setLoadError(null);
      setFileName(file.name);
      setPrepared(image);
      // Новый эскиз — новая история и смета: сбрасываем проект и ручные подборы пряжи.
      setHistoryPast([]);
      setHistoryFuture([]);
      historyRestoringMaskRef.current = false;
      currentProjectIdRef.current = null;
      projectCreatedAtRef.current = null;
      setYarnOverrides({});
      setCustomYarnColors({});
      sourceDataUrlRef.current = null;
      void readFileAsDataUrl(file).then(
        (dataUrl) => {
          sourceDataUrlRef.current = dataUrl;
        },
        () => {
          sourceDataUrlRef.current = null;
        },
      );
    } catch {
      setLoadError('Не удалось прочитать изображение. Попробуйте другой файл.');
    }
  }

  function handleFileInputChange(event: ChangeEvent<HTMLInputElement>): void {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (file) void handleFile(file);
  }

  /* ---- Редактирование размеров ---- */
  function handleSizeInput(side: 'width' | 'height', raw: string): void {
    const value = parseSize(raw);
    if (value === null || !keepProportions || !bbox || bbox.width <= 0 || bbox.height <= 0) {
      setSizeCm((prev) => (side === 'width' ? { ...prev, width: raw } : { ...prev, height: raw }));
      return;
    }
    const ratio = bbox.height / bbox.width;
    if (side === 'width') {
      setSizeCm({ width: raw, height: formatSize(value * ratio) });
    } else {
      setSizeCm({ width: formatSize(value / ratio), height: raw });
    }
  }

  /* ---- История Undo/Redo ---- */
  function captureHistorySnapshot(): HistorySnapshot {
    return {
      mask: mask ? new Uint8Array(mask) : null,
      backgroundMode,
      tolerance,
      traceSettings: cloneTraceSettings(traceSettings),
      colorCount,
      mergeThreshold,
      yarnOverrides: { ...yarnOverrides },
      customYarnColors: { ...customYarnColors },
      paletteVersion,
    };
  }

  /** Фиксирует текущее состояние в past и очищает future (новая ветка действий). */
  function pushHistory(): void {
    const snapshot = captureHistorySnapshot();
    setHistoryPast((previous) => {
      const next = [...previous, snapshot];
      return next.length > HISTORY_LIMIT ? next.slice(next.length - HISTORY_LIMIT) : next;
    });
    setHistoryFuture([]);
  }

  function applyHistorySnapshot(snapshot: HistorySnapshot): void {
    const maskSourceChanged =
      snapshot.backgroundMode !== backgroundMode || snapshot.tolerance !== tolerance;
    if (maskSourceChanged) {
      historyRestoringMaskRef.current = true;
    }
    setMask(snapshot.mask ? new Uint8Array(snapshot.mask) : null);
    setBackgroundMode(snapshot.backgroundMode);
    setTolerance(snapshot.tolerance);
    const nextSettings = cloneTraceSettings(snapshot.traceSettings);
    setTraceSettings(nextSettings);
    setTraceSettingsStable(nextSettings);
    setColorCount(snapshot.colorCount);
    setColorCountStable(snapshot.colorCount);
    setMergeThreshold(snapshot.mergeThreshold);
    setYarnOverrides({ ...snapshot.yarnOverrides });
    setCustomYarnColors({ ...snapshot.customYarnColors });
    setPaletteVersion(snapshot.paletteVersion);
    setPinnedColor(null);
    setHoverColor(null);
  }

  function handleUndo(): void {
    if (historyPast.length === 0) return;
    const previous = historyPast[historyPast.length - 1];
    const current = captureHistorySnapshot();
    setHistoryPast((past) => past.slice(0, -1));
    setHistoryFuture((future) => [current, ...future].slice(0, HISTORY_LIMIT));
    applyHistorySnapshot(previous);
    debugLog('tool', 'info', 'Отменено действие (Ctrl+Z)');
  }

  function handleRedo(): void {
    if (historyFuture.length === 0) return;
    const next = historyFuture[0];
    const current = captureHistorySnapshot();
    setHistoryFuture((future) => future.slice(1));
    setHistoryPast((past) => [...past, current].slice(-HISTORY_LIMIT));
    applyHistorySnapshot(next);
    debugLog('tool', 'info', 'Повторено действие (Ctrl+Shift+Z)');
  }

  historyActionsRef.current = { undo: handleUndo, redo: handleRedo };

  /* ---- Инструменты холста ---- */
  function handleResetMask(): void {
    if (!prepared) return;
    pushHistory();
    setMask(createRugMask(prepared, backgroundMode, tolerance));
  }

  function handleWandClick(x: number, y: number): void {
    if (!prepared || !mask) return;
    if (x < 0 || y < 0 || x >= prepared.width || y >= prepared.height) return;
    const index = y * prepared.width + x;
    const mode: MagicWandMode = mask[index] === 1 ? 'remove' : 'restore';
    const next = new Uint8Array(mask);
    magicWandToggle(prepared.imageData, next, x, y, tolerance, mode);
    pushHistory();
    setMask(next);
    debugLog(
      'tool',
      'info',
      `Волшебная палочка: ${mode === 'remove' ? 'удалена область' : 'возвращена область'} на (${x}, ${y}), порог ${tolerance}`,
    );
  }

  /* ---- Операции над палитрой (Этап 2) ---- */
  function paletteContext(): ColorToolContext | null {
    if (!prepared || !baseMetrics) return null;
    return {
      imageData: prepared.imageData,
      width: prepared.width,
      height: prepared.height,
      metrics: baseMetrics,
    };
  }

  /** Расщепляет оттенок градиента (colorId = null — самый неоднородный участок). */
  function handleSplitGradient(colorId: number | null): void {
    const context = paletteContext();
    if (!context || !paletteState || !colorMapState) return;
    const result = splitGradientCluster(paletteState, colorMapState, colorId, context);
    setPaletteState(result.palette);
    setColorMapState(result.colorMap);
  }

  /** Ручная палитра VektorLab как база для операций с цветами. */
  function currentCustomPaletteBase(): PaletteColorEntry[] {
    if (traceSettings.customPalette && traceSettings.customPalette.length > 0) {
      return traceSettings.customPalette.map((entry) => ({ ...entry }));
    }
    if (!paletteState) return [];
    return paletteState.map((color) => ({ hex: color.hex, sensitivity: 50 }));
  }

  /** Индекс записи ручной палитры, соответствующей id цвета из палитры эскиза. */
  function customPaletteIndexOf(
    base: PaletteColorEntry[],
    colorId: number,
  ): number {
    const color =
      paletteState && colorId >= 0 && colorId < paletteState.length
        ? paletteState[colorId]
        : null;
    if (color) {
      const byHex = base.findIndex(
        (entry) => entry.hex.toUpperCase() === color.hex.toUpperCase(),
      );
      if (byHex >= 0) return byHex;
    }
    return colorId >= 0 && colorId < base.length ? colorId : -1;
  }

  function handleMergeColors(sourceId: number, targetId: number): void {
    if (!paletteState || !colorMapState || !baseMetrics) return;
    if (sourceId === targetId) return;
    if (!paletteState[sourceId] || !paletteState[targetId]) return;
    const base = currentCustomPaletteBase();
    const sourceIndex = customPaletteIndexOf(base, sourceId);
    const targetIndex = customPaletteIndexOf(base, targetId);
    if (sourceIndex < 0 || targetIndex < 0 || sourceIndex === targetIndex) return;
    if (base.length < 2) return;

    /* Смешанный цвет source→target считаем по тем же весам Lab, что и раньше,
       чтобы слияние сохраняло визуальный результат. */
    const merged = mergeTwoColors(paletteState, colorMapState, sourceId, targetId, baseMetrics);
    const mergedId = targetId > sourceId ? targetId - 1 : targetId;
    const mergedHex = merged.palette[mergedId]?.hex ?? paletteState[targetId].hex;

    const targetAfterRemoval =
      sourceIndex < targetIndex ? targetIndex - 1 : targetIndex;
    const nextPalette = base
      .filter((_, position) => position !== sourceIndex)
      .map((entry, position) =>
        position === targetAfterRemoval
          ? { ...entry, hex: mergedHex.toUpperCase() }
          : entry,
      );

    /* Пересчёт идёт через ручную палитру: вектор и карта цветов
       перестраиваются, пиксели уходят ближайшему цвету, дыр не возникает. */
    applyCustomPalette(nextPalette);
    setPinnedColor((current) => (current === sourceId ? targetId : current));
    setHoverColor(null);
    debugLog('tool', 'info', `Слияние цветов: ${sourceId} → ${targetId}`);
  }

  function handleRemoveColor(colorId: number): void {
    if (!paletteState || !baseMetrics) return;
    if (paletteState.length < 2) return;
    const base = currentCustomPaletteBase();
    const index = customPaletteIndexOf(base, colorId);
    if (index < 0 || base.length < 2) return;
    const nextPalette = base.filter((_, position) => position !== index);
    if (nextPalette.length === 0) return;

    /* Удаление через ручную палитру VektorLab: пиксели удалённого цвета
       переназначаются ближайшему оставшемуся, вектор перестраивается. */
    applyCustomPalette(nextPalette);
    setPinnedColor((current) => (current === colorId ? null : current));
    setHoverColor(null);
    debugLog('tool', 'info', `Удаление цвета: id ${colorId}`);
  }

  /** Применяет ручную палитру VektorLab (`customPalette`) и сразу перестраивает
      вектор: настройки кладутся и в дебаунс-состояние, чтобы не ждать 300 мс. */
  function applyCustomPalette(nextPalette: PaletteColorEntry[]): void {
    if (nextPalette.length === 0) return;
    pushHistory();
    const nextSettings: VektorTraceSettings = {
      ...traceSettings,
      autoColorCount: false,
      colorCount: nextPalette.length,
      customPalette: nextPalette,
    };
    setTraceSettings(nextSettings);
    setTraceSettingsStable(nextSettings);
    setColorCount(nextPalette.length);
    setColorCountStable(nextPalette.length);
    setYarnOverrides({});
    setCustomYarnColors({});
    setPinnedColor(null);
    setHoverColor(null);
    debugLog(
      'tool',
      'info',
      `Ручная палитра VektorLab — ${nextPalette.length} цвет(ов), вектор перестраивается`,
    );
  }

  /** Пипетка связана с ручной палитрой движка VektorLab (`customPalette`):
      клик «+ Добавить с оригинала» закрепляет оттенок (близкий оттенок
      получает запас чувствительности, иначе добавляется новый), а
      «− Удалить цвет» (или Alt+клик) убирает оттенок из палитры. После
      любого изменения `autoColorCount` выключается и вектор перестраивается
      заново — уже с этой палитрой. */
  function handleEyedropperClick(x: number, y: number, removeMode = false): void {
    if (!prepared || !mask) return;
    if (x < 0 || y < 0 || x >= prepared.width || y >= prepared.height) return;
    const index = y * prepared.width + x;
    if (mask[index] !== 1) return;

    const data = prepared.imageData.data;
    const off = index * 4;
    const rgb: Rgb = { r: data[off], g: data[off + 1], b: data[off + 2] };
    const sampledHex = rgbToHex(rgb.r, rgb.g, rgb.b);
    debugLog(
      'tool',
      'info',
      `Пипетка ${removeMode ? '«− Удалить цвет»' : '«+ Добавить с оригинала»'}: ${sampledHex} на (${x}, ${y})`,
    );

    /* База: ручная палитра VektorLab, иначе текущая палитра трассировки. */
    const base: PaletteColorEntry[] =
      traceSettings.customPalette && traceSettings.customPalette.length > 0
        ? traceSettings.customPalette
        : paletteState
          ? paletteState.map((color) => ({ hex: color.hex, sensitivity: 50 }))
          : [];
    if (base.length === 0) return;

    const nearest = nearestCustomEntry(base, rgb, traceSettings.globalColorSensitivity);

    if (removeMode) {
      if (base.length < 2) {
        debugLog('tool', 'warn', 'Пипетка: удаление отключено — в палитре меньше двух цветов');
        return;
      }

      /* Цвет под курсором: сначала по colorMap квантизации, затем
         hit-test слоёв векторного документа (сверху вниз), и только
         потом — ближайший оттенок палитры как запасной вариант. */
      let targetIndex = -1;
      if (activeColorMap && activeColorMap.length === prepared.width * prepared.height) {
        const colorId = activeColorMap[index];
        if (colorId >= 0 && colorId < base.length) targetIndex = colorId;
      }
      if (targetIndex < 0 && displayVectorDoc) {
        targetIndex = hitTestVectorColorIndex(displayVectorDoc, x, y);
      }
      if (targetIndex < 0) {
        const fallback = nearestCustomEntry(base, rgb, traceSettings.globalColorSensitivity);
        if (fallback.index < 0) return;
        targetIndex = fallback.index;
      }

      const removedHex = base[targetIndex]?.hex ?? '?';
      applyCustomPalette(base.filter((_, position) => position !== targetIndex));
      debugLog('tool', 'info', `Пипетка: удалён цвет ${removedHex} (индекс ${targetIndex})`);
      return;
    }

    /* Оттенок уже близок к существующему цвету — поднимаем ему
       чувствительность захвата (как в VektorLab), иначе добавляем новый. */
    const closeEnough = nearest.index >= 0 && nearest.distSq < EYEDROPPER_DUPLICATE_DIST_SQ;
    const nextPalette: PaletteColorEntry[] = closeEnough
      ? base.map((entry, position) =>
          position === nearest.index
            ? {
                hex: sampledHex,
                sensitivity: Math.min(100, Math.max(60, entry.sensitivity + 16)),
              }
            : entry,
        )
      : [...base, { hex: sampledHex, sensitivity: 62 }];
    applyCustomPalette(nextPalette);
  }

  /** Закрывает пипетку: снимает режим удаления и возвращает «Руку». */
  function handleCloseEyedropper(): void {
    setEyedropperMode('add');
    setTool('hand');
  }

  /** Сброс ручных правок: полная переквализация палитры (ручная палитра
      VektorLab, собранная пипеткой, тоже сбрасывается). */
  function handleRecalculatePalette(): void {
    pushHistory();
    setPinnedColor(null);
    setHoverColor(null);
    setYarnOverrides({});
    setCustomYarnColors({});
    setTraceSettings((previous) =>
      previous.customPalette === null ? previous : { ...previous, customPalette: null },
    );
    setPaletteVersion((version) => version + 1);
    debugLog('tool', 'info', 'Палитра: сброшены ручные правки, запущена переквализация');
  }

  /* ---- Проекты: сохранение / открытие / удаление (Этап 4) ---- */
  async function refreshProjectsList(): Promise<void> {
    setProjectsLoading(true);
    try {
      const list = await listProjects();
      setProjects(list);
    } catch {
      setProjects([]);
    } finally {
      setProjectsLoading(false);
    }
  }

  function handleOpenSettings(): void {
    setSettingsOpen(true);
  }

  function handleOpenProjects(): void {
    setProjectsOpen(true);
    void refreshProjectsList();
  }

  function handleOpenSaveDialog(): void {
    if (!prepared) return;
    setSaveError(null);
    const fallback = fileName ? fileName.replace(/\.[^.]+$/, '') : 'Проект';
    setProjectName((previous) =>
      currentProjectIdRef.current ? previous || fallback : fallback,
    );
    setSaveDialogOpen(true);
  }

  async function handleConfirmSave(): Promise<void> {
    if (!prepared) return;
    const now = new Date().toISOString();
    const name = projectName.trim() || 'Проект без названия';
    const existingId = currentProjectIdRef.current;
    const project: SavedProject = {
      id: existingId ?? uid('project'),
      name,
      createdAt: projectCreatedAtRef.current ?? now,
      updatedAt: now,
      thumbnailDataUrl: buildThumbnailDataUrl(prepared),
      widthCm: widthCm ?? 0,
      heightCm: heightCm ?? 0,
      imageDataUrl: sourceDataUrlRef.current,
      restore: {
        sizeCm: { ...sizeCm },
        colorCount,
        mergeThreshold,
        tolerance,
        backgroundMode,
        gunWidthMm,
        minIslandAreaMm2,
        lineThicknessPx,
        invertContours,
        isMirrored,
        yarnOverrides: { ...yarnOverrides },
      },
      yarnMatches: yarnMatches ?? [],
      estimate,
    };

    const ok = await persistProject(project);
    if (ok) {
      currentProjectIdRef.current = project.id;
      projectCreatedAtRef.current = project.createdAt;
      setSaveDialogOpen(false);
      setSaveError(null);
      await refreshProjectsList();
    } else {
      setSaveError('Не удалось сохранить проект: не хватает места в хранилище браузера.');
    }
  }

  async function handleOpenProject(id: string): Promise<void> {
    const project = await loadProject(id);
    if (!project) {
      setLoadError('Не удалось открыть проект: файл не найден или повреждён.');
      return;
    }
    setLoadError(null);

    // Восстановление параметров расчёта и интерфейса.
    setColorCount(project.restore.colorCount);
    setColorCountStable(project.restore.colorCount);
    setMergeThreshold(project.restore.mergeThreshold);
    setTolerance(project.restore.tolerance);
    setBackgroundMode(project.restore.backgroundMode);
    setGunWidthMm(project.restore.gunWidthMm);
    setMinIslandAreaMm2(project.restore.minIslandAreaMm2);
    setLineThicknessPx(project.restore.lineThicknessPx);
    setInvertContours(project.restore.invertContours);
    setIsMirrored(!!project.restore.isMirrored);
    setYarnOverrides(project.restore.yarnOverrides ?? {});
    setPinnedColor(null);
    setHoverColor(null);
    setHistoryPast([]);
    setHistoryFuture([]);
    historyRestoringMaskRef.current = false;
    currentProjectIdRef.current = project.id;
    projectCreatedAtRef.current = project.createdAt;
    setProjectName(project.name);
    setFileName(project.name);
    setSizeCm({ ...project.restore.sizeCm });

    if (project.imageDataUrl) {
      try {
        const image = await loadImageFromDataUrl(project.imageDataUrl);
        // Гасим автоинициализацию размеров: размеры восстанавливаем из проекта.
        sizeInitRef.current = image;
        setPrepared(image);
      } catch {
        setLoadError('Эскиз проекта восстановить не удалось, но параметры применены.');
      }
    }
    setProjectsOpen(false);
  }

  async function handleDeleteProject(id: string): Promise<void> {
    const ok = await removeProject(id);
    if (ok) {
      if (currentProjectIdRef.current === id) {
        currentProjectIdRef.current = null;
        projectCreatedAtRef.current = null;
      }
      await refreshProjectsList();
    }
  }

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (isProjectorMode) {
        setIsProjectorMode(false);
        return;
      }
      // Esc закрывает пипетку и возвращает «Руку».
      if (tool === 'eyedropper') handleCloseEyedropper();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isProjectorMode, tool]);

  /* Глобальные горячие клавиши Undo/Redo (Ctrl/Cmd+Z, Ctrl/Cmd+Shift+Z,
     Ctrl/Cmd+Y) — независимо от раскладки (e.code + кириллическая буква).
     В текстовых полях и select не перехватываем. */
  useEffect(() => {
    const handleHistoryKeyDown = (e: KeyboardEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      const target = e.target;
      if (target instanceof HTMLElement) {
        const tag = target.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
        if (target.isContentEditable) return;
      }
      const lower = e.key.toLowerCase();
      const isZ = e.code === 'KeyZ' || lower === 'z' || lower === 'я';
      const isY = e.code === 'KeyY' || lower === 'y' || lower === 'н';
      if (isZ && !e.shiftKey) {
        e.preventDefault();
        historyActionsRef.current.undo();
      } else if ((isZ && e.shiftKey) || isY) {
        e.preventDefault();
        historyActionsRef.current.redo();
      }
    };
    window.addEventListener('keydown', handleHistoryKeyDown);
    return () => window.removeEventListener('keydown', handleHistoryKeyDown);
  }, []);

  /* Журнал отладки: версия буфера нужна только для красного счётчика ошибок
     в шапке — сам список событий подписывается внутри DebugPanel. */
  const debugVersion = useSyncExternalStore(subscribeDebugLog, getDebugVersion, getDebugVersion);
  const debugErrorCount = useMemo(() => {
    void debugVersion;
    return countDebugErrors();
  }, [debugVersion]);

  const symbol = currencySymbol(settings.currency);
  const fmtMoney = (amountByn: number): string =>
    formatMoney(amountByn, settings.currency, settings.exchangeRates);
  const areaM2Text = geometry ? geometry.areaM2.toFixed(2) : '—';
  const areaCm2Text = geometry ? Math.round(geometry.areaCm2).toLocaleString('ru-RU') : '—';
  const fillText = geometry ? geometry.fillRatio.toFixed(1) : '—';
  const savingText = geometry ? Math.max(0, 100 - geometry.fillRatio).toFixed(1) : '—';
  const sketchText = geometry
    ? `${geometry.sketchWidthCm.toFixed(1)} × ${geometry.sketchHeightCm.toFixed(1)} см`
    : '—';
  const resolutionText = prepared
    ? `${prepared.originalWidth} × ${prepared.originalHeight} px`
    : '—';

  return (
    <div className="flex h-full flex-col bg-[#0a0e13] text-slate-300">
      {/* ------------------------- Верхняя панель ------------------------- */}
      <header className="flex h-14 shrink-0 items-center gap-3 border-b border-slate-800 bg-[#0e131a] px-4">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-md bg-indigo-500/15 text-indigo-400 ring-1 ring-indigo-500/30">
            <Layers className="h-4 w-4" />
          </div>
          <div className="leading-tight">
            <div className="text-sm font-semibold text-slate-100">TuftLab</div>
            <div className="text-[10px] uppercase tracking-widest text-slate-500">Анализатор тафтинга</div>
          </div>
        </div>

        <div className="mx-1 h-6 w-px bg-slate-800" />

        <div className="flex items-center gap-2">
          <ToolbarButton
            label="Загрузить эскиз"
            icon={Upload}
            primary
            onClick={() => fileInputRef.current?.click()}
            title="Файлы PNG, JPG, WebP, SVG. Можно также перетащить на холст или вставить через Ctrl+V"
          />
          <ToolbarButton
            label="Настройки расчётов"
            icon={Settings2}
            onClick={handleOpenSettings}
            title="Пряжа Пехорки, ткань, клей, труд, валюта и курсы"
          />
          <ToolbarButton
            label="Проекты"
            icon={FolderOpen}
            onClick={handleOpenProjects}
            title="Сохранённые проекты из локальной базы"
          />
          <ToolbarButton
            label="Сохранить проект"
            icon={Save}
            onClick={handleOpenSaveDialog}
            disabled={!prepared}
            title={
              prepared
                ? 'Сохранить эскиз, оттенки Пехорки и смету в локальную базу'
                : 'Сначала загрузите эскиз'
            }
          />
          <div className="flex items-center gap-0.5">
            <button
              type="button"
              onClick={handleUndo}
              disabled={historyPast.length === 0}
              title="Отменить (Ctrl+Z)"
              aria-label="Отменить"
              className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-slate-700 bg-slate-800/60 text-slate-300 transition-colors hover:border-slate-600 hover:bg-slate-800 hover:text-slate-100 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Undo2 className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={handleRedo}
              disabled={historyFuture.length === 0}
              title="Повторить (Ctrl+Shift+Z)"
              aria-label="Повторить"
              className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-slate-700 bg-slate-800/60 text-slate-300 transition-colors hover:border-slate-600 hover:bg-slate-800 hover:text-slate-100 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Redo2 className="h-4 w-4" />
            </button>
          </div>
          <ToolbarButton
            label="Экспорт"
            icon={LayoutGrid}
            onClick={() => setExportOpen(true)}
            disabled={!prepared}
            title="PDF-трафарет 1:1, SVG/PNG и смета"
          />
          <ToolbarButton
            label="Примерка"
            icon={ImageIcon}
            onClick={() => setIsMockupOpen(true)}
            disabled={!prepared}
            title="Живая примерка ковра в интерьере с перспективой"
          />
        </div>

        <div className="ml-auto flex items-center gap-2">
          {/* Переключатель валюты — суммы пересчитываются мгновенно */}
          <div
            className="flex items-center gap-0.5 rounded-md border border-slate-700 bg-slate-800/60 p-0.5"
            title="Валюта отображения (все цены хранятся в BYN)"
          >
            {CURRENCIES.map((item) => {
              const active = settings.currency === item.code;
              return (
                <button
                  key={item.code}
                  type="button"
                  className={`rounded px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                    active
                      ? 'bg-indigo-500 text-white'
                      : 'text-slate-400 hover:bg-slate-700/60 hover:text-slate-200'
                  }`}
                  onClick={() => updateSetting('currency', item.code)}
                >
                  {item.code}
                </button>
              );
            })}
          </div>
          {/* Отладка: красный счётчик показывает число ошибок в журнале. */}
          <button
            type="button"
            onClick={() => setDebugOpen((open) => !open)}
            aria-pressed={debugOpen}
            title="Журнал отладки: задачи воркера, инструменты холста и ошибки"
            className={`relative inline-flex items-center gap-2 rounded-md border px-3 py-2 text-xs font-medium transition-colors ${
              debugOpen
                ? 'border-indigo-500/60 bg-indigo-500/15 text-indigo-300'
                : 'border-slate-700 bg-slate-800/60 text-slate-300 hover:border-slate-600 hover:bg-slate-800 hover:text-slate-100'
            }`}
          >
            <Bug className="h-3.5 w-3.5" />
            Отладка
            {debugErrorCount > 0 ? (
              <span className="absolute -right-1.5 -top-1.5 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-red-500 px-1 text-[10px] font-bold leading-none text-white shadow">
                {debugErrorCount}
              </span>
            ) : null}
          </button>
          <StatusPill status={status} />
        </div>

        <input
          ref={fileInputRef}
          type="file"
          className="hidden"
          accept="image/png,image/jpeg,image/webp,image/svg+xml"
          onChange={handleFileInputChange}
        />
      </header>

      {/* ----------------------- Трёхколоночная область ---------------------- */}
      <main className="flex min-h-0 flex-1">
        {/* Левая панель — параметры ковра и фона */}
        <aside className="w-[300px] shrink-0 overflow-y-auto border-r border-slate-800 bg-[#0d1117] p-4">
          <Panel title="Параметры ковра и фона" icon={Ruler}>
            <Field label="Ширина ковра" hint="см">
              <input
                type="text"
                inputMode="decimal"
                className={INPUT_CLS}
                placeholder="0"
                value={sizeCm.width}
                onChange={(e) => handleSizeInput('width', e.target.value)}
              />
            </Field>
            <Field label="Высота ковра" hint="см">
              <input
                type="text"
                inputMode="decimal"
                className={INPUT_CLS}
                placeholder="0"
                value={sizeCm.height}
                onChange={(e) => handleSizeInput('height', e.target.value)}
              />
            </Field>

            <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-400">
              <input
                type="checkbox"
                className="h-3.5 w-3.5 accent-indigo-500"
                checked={keepProportions}
                onChange={(e) => setKeepProportions(e.target.checked)}
              />
              Сохранять пропорции
            </label>
            {keepProportions ? (
              <p className="-mt-1 text-[10px] leading-tight text-slate-600">
                Вторая сторона пересчитывается по пропорциям маски ковра
              </p>
            ) : null}

            <div>
              <div className="mb-1.5 text-xs text-slate-400">Режим фона</div>
              <div className="space-y-1.5">
                <ModeButton
                  title="Авто (прозрачность / с краёв)"
                  description="Фон удаляется от краёв по цвету или по альфа-каналу"
                  active={backgroundMode === 'auto'}
                  onClick={() => {
                    if (backgroundMode === 'auto') return;
                    pushHistory();
                    setBackgroundMode('auto');
                  }}
                />
                <ModeButton
                  title="Без удаления (весь прямоугольник)"
                  description="Вся картинка считается ковром"
                  active={backgroundMode === 'rectangle'}
                  onClick={() => {
                    if (backgroundMode === 'rectangle') return;
                    pushHistory();
                    setBackgroundMode('rectangle');
                  }}
                />
              </div>
            </div>

            <Field label="Чувствительность удаления фона" hint={String(tolerance)}>
              <input
                type="range"
                min={0}
                max={100}
                step={1}
                className="mt-1 w-full accent-indigo-500"
                value={tolerance}
                onChange={(e) => {
                  const value = Number(e.target.value);
                  if (value === tolerance) return;
                  pushHistory();
                  setTolerance(value);
                }}
              />
            </Field>

            <div className="space-y-1.5">
              <ToolButton
                label="Рука / Перемещение"
                icon={Hand}
                active={tool === 'hand'}
                onClick={() => setTool('hand')}
              />
              <ToolButton
                label="Волшебная палочка"
                icon={Wand2}
                active={tool === 'wand'}
                onClick={() => setTool('wand')}
              />
              <ToolButton label="Сбросить маску" icon={RotateCcw} onClick={handleResetMask} />
            </div>

            <p className="text-[10px] leading-relaxed text-slate-600">
              Ползунок влияет и на удаление фона, и на «Волшебную палочку». Клик по холсту палочкой
              удаляет связную область цвета, повторный клик возвращает её.
            </p>
          </Panel>

          <Panel title="Цвета и градиенты" icon={Palette}>
            <Field label="Количество цветов" hint={String(colorCount)}>
              <input
                type="range"
                min={2}
                max={32}
                step={1}
                className="mt-1 w-full accent-indigo-500"
                value={colorCount}
                onChange={(e) => {
                  const value = Number(e.target.value);
                  if (value === colorCount) return;
                  pushHistory();
                  setColorCount(value);
                  setYarnOverrides({});
                  setCustomYarnColors({});
                  // Ручное число цветов отменяет авто-подбор и пипеточную
                  // палитру VektorLab — иначе ползунок был бы бесполезен.
                  updateTraceSetting('autoColorCount', false);
                  setTraceSettings((previous) =>
                    previous.customPalette === null
                      ? previous
                      : { ...previous, customPalette: null },
                  );
                }}
                disabled={!prepared}
              />
            </Field>
            <Field label="Объединение похожих (ΔE)" hint={String(mergeThreshold)}>
              <input
                type="range"
                min={0}
                max={35}
                step={1}
                className="mt-1 w-full accent-indigo-500"
                value={mergeThreshold}
                onChange={(e) => {
                  const value = Number(e.target.value);
                  if (value === mergeThreshold) return;
                  pushHistory();
                  setMergeThreshold(value);
                  setYarnOverrides({});
                  setCustomYarnColors({});
                }}
                disabled={!prepared}
              />
            </Field>
            <div className="space-y-1.5">
              <ToolButton
                label="Пипетка оттенка"
                icon={Pipette}
                active={tool === 'eyedropper'}
                onClick={() =>
                  setTool(tool === 'eyedropper' ? 'hand' : 'eyedropper')
                }
              />
              <ToolButton
                label="+ Добавить оттенок (градиент)"
                icon={Plus}
                onClick={() => handleSplitGradient(null)}
              />
              <ToolButton
                label="Пересчитать палитру"
                icon={RefreshCcw}
                onClick={handleRecalculatePalette}
              />
            </div>

            <p className="text-[10px] leading-relaxed text-slate-600">
              ΔE = 0 — слияние отключено. «+ Добавить оттенок» разбивает самый неоднородный
              градиентный участок. Пипетка закрепляет оттенок в ручной палитре VektorLab и сразу
              перестраивает вектор: «+ Добавить» — привязать оттенок, «− Удалить» (Alt+клик) —
              убрать его. Смена числа цветов, ΔE, маски или параметров VektorLab сбрасывает
              ручные правки палитры. Шум, границы и градиенты выравниваются внутри трассировки:
              сила сглаживания Bilateral и «Порог деталей» — в панели VektorLab.
            </p>
          </Panel>

          <Panel title="VektorLab: векторная трассировка" icon={Spline}>
            <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-400">
              <input
                type="checkbox"
                className="h-3.5 w-3.5 accent-indigo-500"
                checked={traceSettings.autoColorCount}
                onChange={(event) => updateTraceSetting('autoColorCount', event.target.checked)}
              />
              Авто-число цветов
            </label>
            <p className="-mt-1 text-[10px] leading-tight text-slate-600">
              При включённом авто режиме число цветов подбирается по эскизу. Движение ползунка
              «Количество цветов» переключает на ручной режим и сбрасывает палитру, собранную
              пипеткой.
            </p>

            <Field
              label="Чувствительность цветов"
              hint={String(traceSettings.globalColorSensitivity)}
            >
              <input
                type="range"
                min={0}
                max={100}
                step={1}
                className="mt-1 w-full accent-indigo-500"
                value={traceSettings.globalColorSensitivity}
                onChange={(event) =>
                  updateTraceSetting('globalColorSensitivity', Number(event.target.value))
                }
                disabled={!prepared}
              />
            </Field>

            <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-400">
              <input
                type="checkbox"
                className="h-3.5 w-3.5 accent-indigo-500"
                checked={traceSettings.bilateralFilter}
                onChange={(event) => updateTraceSetting('bilateralFilter', event.target.checked)}
              />
              Сглаживание Bilateral (убирает шум, сохраняя края)
            </label>
            <Field
              label="Сила сглаживания"
              hint={String(traceSettings.bilateralStrength)}
            >
              <input
                type="range"
                min={0}
                max={100}
                step={1}
                className="mt-1 w-full accent-indigo-500"
                value={traceSettings.bilateralStrength}
                onChange={(event) =>
                  updateTraceSetting('bilateralStrength', Number(event.target.value))
                }
                disabled={!prepared || !traceSettings.bilateralFilter}
              />
            </Field>

            <Field label="Суперсемплирование">
              <select
                className={INPUT_CLS}
                value={traceSettings.supersampleFactor}
                onChange={(event) =>
                  updateTraceSetting(
                    'supersampleFactor',
                    Number(event.target.value) as SupersampleFactor,
                  )
                }
                disabled={!prepared}
              >
                <option value={1}>1× — без увеличения</option>
                <option value={2}>2× — чёткие края</option>
                <option value={4}>4× — максимальная детализация</option>
              </select>
            </Field>

            <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-400">
              <input
                type="checkbox"
                className="h-3.5 w-3.5 accent-indigo-500"
                checked={traceSettings.thinDetailStrokes}
                onChange={(event) => updateTraceSetting('thinDetailStrokes', event.target.checked)}
              />
              Тонкие детали (штрихи и усы)
            </label>
            <Field
              label="Чувствительность тонких деталей"
              hint={String(traceSettings.thinDetailSensitivity)}
            >
              <input
                type="range"
                min={0}
                max={100}
                step={1}
                className="mt-1 w-full accent-indigo-500"
                value={traceSettings.thinDetailSensitivity}
                onChange={(event) =>
                  updateTraceSetting('thinDetailSensitivity', Number(event.target.value))
                }
                disabled={!prepared || !traceSettings.thinDetailStrokes}
              />
            </Field>

            <Field label="Режим подгонки кривых">
              <select
                className={INPUT_CLS}
                value={traceSettings.curveMode}
                onChange={(event) =>
                  updateTraceSetting('curveMode', event.target.value as CurveFitMode)
                }
                disabled={!prepared}
              >
                <option value="auto">Аналитика (авто)</option>
                <option value="smooth">Плавные</option>
                <option value="tight">Точные</option>
                <option value="poly">Ломаная</option>
              </select>
            </Field>

            <Field
              label="Упрощение контуров"
              hint={traceSettings.simplifyTolerance.toFixed(1)}
            >
              <input
                type="range"
                min={0.3}
                max={3.5}
                step={0.1}
                className="mt-1 w-full accent-indigo-500"
                value={traceSettings.simplifyTolerance}
                onChange={(event) =>
                  updateTraceSetting('simplifyTolerance', Number(event.target.value))
                }
                disabled={!prepared}
              />
            </Field>

            <label
              className="flex cursor-pointer items-center gap-2 text-xs text-slate-400"
              title="Защищает мелкие контрастные элементы (буквы, эмблемы, точки глаз) и редкие акцентные цвета от растворения"
            >
              <input
                type="checkbox"
                className="h-3.5 w-3.5 accent-indigo-500"
                checked={traceSettings.preserveSmallDetails}
                onChange={(event) => updateTraceSetting('preserveSmallDetails', event.target.checked)}
              />
              Сохранение мелких логотипов и надписей
            </label>

            <Field label="Порог деталей (px²)" hint={`${traceSettings.detailThreshold} px²`}>
              <input
                type="number"
                min={2}
                max={120}
                step={1}
                className={INPUT_CLS}
                value={traceSettings.detailThreshold}
                title="Контрастные элементы защищены автоматически"
                onChange={(event) => {
                  const value = Number(event.target.value);
                  if (Number.isFinite(value)) {
                    updateTraceSetting('detailThreshold', clamp(Math.round(value), 2, 120));
                  }
                }}
                disabled={!prepared}
              />
            </Field>

            <Field label="Топология слоёв">
              <select
                className={INPUT_CLS}
                value={traceSettings.topologyMode}
                onChange={(event) =>
                  updateTraceSetting('topologyMode', event.target.value as LayerTopologyMode)
                }
                disabled={!prepared}
              >
                <option value="cutout">Общие границы (вырезание)</option>
                <option value="stacking">Наложение слоёв</option>
              </select>
            </Field>

            <p className="text-[10px] leading-relaxed text-slate-600">
              Эскиз сглаживается, квантуется и трассируется в слои с кривыми Безье:
              режим «Цвета пряжи» и «Контуры» рисуют гладкий вектор. «Порог деталей»
              отсекает мелкие участки, «Упрощение контуров» уменьшает число узлов.
              Трассировка и анализ сложности выполняются в фоновом воркере: ползунки
              и «Волшебная палочка» остаются отзывчивыми, индикатор «Обработка…»
              показывает, что расчёт идёт. Смена любого параметра запускает
              трассировку заново и сбрасывает ручные правки палитры.
            </p>
          </Panel>

          <Panel title="Контуры и анализ сложности" icon={Spline}>
            <Field label="Толщина строчки пистолета (мм)" hint={String(gunWidthMm)}>
              <input
                type="number"
                min={2}
                max={12}
                step={0.5}
                className={INPUT_CLS}
                value={gunWidthMm}
                onChange={(event) => {
                  const value = Number(event.target.value);
                  if (Number.isFinite(value)) setGunWidthMm(clamp(value, 2, 12));
                }}
              />
            </Field>
            <Field label="Мин. площадь детали (мм²)" hint={String(Math.round(minIslandAreaMm2))}>
              <input
                type="number"
                min={10}
                max={2000}
                step={10}
                className={INPUT_CLS}
                value={minIslandAreaMm2}
                onChange={(event) => {
                  const value = Number(event.target.value);
                  if (Number.isFinite(value)) setMinIslandAreaMm2(clamp(value, 10, 2000));
                }}
              />
            </Field>
            <Field label="Толщина линий контура" hint={`${lineThicknessPx} px`}>
              <input
                type="range"
                min={1}
                max={5}
                step={0.5}
                className="mt-1 w-full accent-indigo-500"
                value={lineThicknessPx}
                onChange={(event) => setLineThicknessPx(Number(event.target.value))}
                disabled={!prepared}
              />
            </Field>
            <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-400">
              <input
                type="checkbox"
                className="h-3.5 w-3.5 accent-indigo-500"
                checked={invertContours}
                onChange={(event) => setInvertContours(event.target.checked)}
              />
              Белые линии на чёрном (проектор)
            </label>

            <p className="text-[10px] leading-relaxed text-slate-600">
              Контуры строятся векторно по трассировке VektorLab — гладкие кривые Безье
              без пиксельной «лесенки», поэтому отдельное сглаживание не требуется.
              Ширина строчки и порог деталей участвуют в карте сложности: красным
              отмечаются участки тоньше строчки, оранжевым — детали меньше порога.
              Анализ сложности считается в фоне и не блокирует интерфейс.
            </p>
          </Panel>

          <Panel title="Пряжа и расход" icon={Layers}>
            <Field label="Линейка пряжи">
              <select
                className={INPUT_CLS}
                value={selectedLine ? selectedLine.id : ''}
                onChange={(e) => updateSetting('selectedLineId', e.target.value)}
              >
                {catalog.lines.map((line) => (
                  <option key={line.id} value={line.id}>
                    {line.name} ({line.skeinWeightG} г / {line.skeinLengthM} м)
                  </option>
                ))}
              </select>
            </Field>
            <Field
              label="Сложение нитей"
              hint={selectedLine ? `рекомендуется ${selectedLine.strandRange}` : undefined}
            >
              <input
                type="number"
                min={1}
                max={8}
                step={1}
                className={INPUT_CLS}
                value={settings.strands}
                onChange={(e) => {
                  const value = Number(e.target.value);
                  if (Number.isFinite(value)) {
                    updateSetting('strands', clamp(Math.round(value), 1, 8));
                  }
                }}
              />
            </Field>
            <Field label="Высота ворса" hint="мм">
              <input
                type="number"
                min={2}
                max={30}
                step={1}
                className={INPUT_CLS}
                value={settings.pileHeightMm}
                onChange={(e) => {
                  const value = Number(e.target.value);
                  if (Number.isFinite(value)) {
                    updateSetting('pileHeightMm', clamp(value, 2, 30));
                  }
                }}
              />
            </Field>

            <div>
              <div className="mb-1.5 text-xs text-slate-400">Плотность расхода</div>
              <div className="space-y-1.5">
                <ModeButton
                  title="По формуле"
                  description={`1550 г/м² × (ворс / 12 мм) × коэффициент = ${computeYarnGramsPerM2(settings).toFixed(0)} г/м²`}
                  active={settings.yarnDensityMode === 'formula'}
                  onClick={() => updateSetting('yarnDensityMode', 'formula')}
                />
                <ModeButton
                  title="Ручной расход"
                  description={`Свой расход: ${settings.yarnGramsPerM2} г/м²`}
                  active={settings.yarnDensityMode === 'manual'}
                  onClick={() => updateSetting('yarnDensityMode', 'manual')}
                />
              </div>
            </div>

            {settings.yarnDensityMode === 'formula' ? (
              <Field
                label="Корректирующий коэффициент"
                hint={`${computeYarnGramsPerM2(settings).toFixed(0)} г/м²`}
              >
                <input
                  type="number"
                  min={0.5}
                  max={2}
                  step={0.05}
                  className={INPUT_CLS}
                  value={settings.yarnDensityFactor}
                  onChange={(e) => {
                    const value = Number(e.target.value);
                    if (Number.isFinite(value)) {
                      updateSetting('yarnDensityFactor', clamp(value, 0.5, 2));
                    }
                  }}
                />
              </Field>
            ) : (
              <Field label="Расход пряжи" hint="г/м² (при 12 мм — 1400–1700)">
                <input
                  type="number"
                  min={0}
                  max={5000}
                  step={10}
                  className={INPUT_CLS}
                  value={settings.yarnGramsPerM2}
                  onChange={(e) => {
                    const value = Number(e.target.value);
                    if (Number.isFinite(value)) {
                      updateSetting('yarnGramsPerM2', Math.max(0, value));
                    }
                  }}
                />
              </Field>
            )}

            <Field label="Запас пряжи" hint="%">
              <input
                type="number"
                min={0}
                max={100}
                step={1}
                className={INPUT_CLS}
                value={settings.yarnWastePercent}
                onChange={(e) => {
                  const value = Number(e.target.value);
                  if (Number.isFinite(value)) {
                    updateSetting('yarnWastePercent', clamp(value, 0, 100));
                  }
                }}
              />
            </Field>

            <div>
              <div className="mb-1.5 text-xs text-slate-400">Списание в себестоимость</div>
              <div className="space-y-1.5">
                <ModeButton
                  title="По граммам"
                  description="Точный расход, мотки с дробной частью"
                  active={settings.yarnWriteoffMode === 'grams'}
                  onClick={() => updateSetting('yarnWriteoffMode', 'grams')}
                />
                <ModeButton
                  title="По целым моткам"
                  description="Себестоимость по закупке целых мотков"
                  active={settings.yarnWriteoffMode === 'skeins'}
                  onClick={() => updateSetting('yarnWriteoffMode', 'skeins')}
                />
              </div>
            </div>

            <p className="text-[10px] leading-relaxed text-slate-600">
              Сложение нитей задаёт толщину строчки, граммы считают объём ворса. Цены ткани, клея,
              ставка и наценка — в «Настройках расчётов». Оттенки подбираются автоматически по ΔE,
              заменить любой можно в списке палитры справа.
            </p>
          </Panel>
        </aside>

        {/* Центр — интерактивный холст */}
        <CanvasWorkspace
          prepared={prepared}
          mask={mask}
          tool={tool}
          showMask={showMask}
          fileName={fileName}
          error={loadError}
          viewMode={viewMode}
          onViewModeChange={setViewMode}
          colorMap={activeColorMap}
          yarnPalette={yarnPalette}
          vectorDoc={displayVectorDoc}
          contourVectorDoc={displayContourVectorDoc}
          palette={displayPalette}
          highlightColor={highlightColor}
          contourPaths={traceContours}
          contourThicknessPx={lineThicknessPx}
          contourInverted={invertContours}
          isMirrored={isMirrored}
          complexityReport={complexityReport}
          guides={guideSettings}
          onGuidesChange={setGuideSettings}
          rugBox={guideBox}
          onFile={(file) => void handleFile(file)}
          onOpenFile={() => fileInputRef.current?.click()}
          onWandClick={handleWandClick}
          onEyedropperClick={handleEyedropperClick}
          eyedropperMode={eyedropperMode}
          onEyedropperModeChange={setEyedropperMode}
          onCloseEyedropper={handleCloseEyedropper}
          onToggleMask={() => setShowMask((prev) => !prev)}
          onToggleMirrored={() => setIsMirrored(!isMirrored)}
          onEnterProjectorMode={() => {
            /* Electron: пульт живёт в отдельном системном окне (BUG-20);
               в обычном браузере остаётся прежний модальный пульт. */
            if (window.api) {
              void window.api.projectorControlOpen();
            } else {
              setProjectorOpen(true);
            }
          }}
        />

        {isProjectorMode && (
          <ProjectorOverlay
            open={true}
            onClose={() => setIsProjectorMode(false)}
            prepared={prepared}
            mask={mask}
            viewMode={viewMode}
            onViewModeChange={setViewMode}
            contourPaths={traceContours}
            contourThicknessPx={lineThicknessPx}
            contourInverted={invertContours}
            onToggleInverted={() => setInvertContours((prev) => !prev)}
            isMirrored={isMirrored}
            onToggleMirrored={() => setIsMirrored((prev) => !prev)}
            yarnPalette={yarnPalette}
            colorMap={activeColorMap}
          />
        )}

        {/* В Electron пульт открывается отдельным системным окном; модальный
            вариант сохранён для обычного браузера. */}
        {!window.api && (
          <ProjectorControlModal
            open={projectorOpen}
            onClose={() => setProjectorOpen(false)}
            bridge={projectorBridge}
            scene={projectorScene}
            onSceneChange={setProjectorScene}
            onQuickFullscreen={() => {
              setProjectorOpen(false);
              setIsProjectorMode(true);
            }}
            prepared={prepared}
            mask={mask}
            colorMap={activeColorMap}
            yarnPalette={yarnPalette}
            vectorDoc={displayVectorDoc}
            contourPaths={traceContours}
            contourThicknessPx={lineThicknessPx}
            projects={projects}
            guides={guideSettings}
            onGuidesChange={setGuideSettings}
          />
        )}

        <ExportModal
          open={exportOpen}
          onClose={() => setExportOpen(false)}
          prepared={prepared}
          mask={mask}
          viewMode={viewMode}
          contourPaths={traceContours}
          contourThicknessPx={lineThicknessPx}
          contourInverted={invertContours}
          isMirrored={isMirrored}
          onToggleMirrored={() => setIsMirrored((prev) => !prev)}
          yarnPalette={yarnPalette}
          colorMap={activeColorMap}
          vectorDoc={displayContourVectorDoc ?? displayVectorDoc}
          estimate={estimate}
          settings={{ currency: settings.currency, exchangeRates: settings.exchangeRates }}
          catalog={catalog}
          selectedLineId={selectedLine ? selectedLine.id : ''}
          projectName={projectName || 'Проект'}
          widthCm={widthCm ?? 0}
          heightCm={heightCm ?? 0}
          bbox={bbox ?? { x: 0, y: 0, width: 1, height: 1 }}
        />

        <InteriorMockupModal
          open={isMockupOpen}
          onClose={() => setIsMockupOpen(false)}
          prepared={prepared}
          mask={mask}
          viewMode={viewMode}
          yarnPalette={yarnPalette}
          colorMap={activeColorMap}
          isMirrored={isMirrored}
        />

        {/* Правая панель — результаты анализа */}
        <aside className="w-[340px] shrink-0 overflow-y-auto border-l border-slate-800 bg-[#0d1117] p-4">
          <div className="mb-4">
            <div className="flex items-center justify-between gap-2">
              <h1 className="text-sm font-semibold text-slate-100">Результаты анализа</h1>
              {traceBusy ? (
                <span
                  role="status"
                  className="flex items-center gap-1.5 rounded-full border border-amber-500/30 bg-amber-500/15 px-2 py-0.5 text-[11px] text-amber-300 animate-pulse"
                >
                  <RefreshCcw className="h-3 w-3 shrink-0 animate-spin" />
                  Обработка в фоне…
                </span>
              ) : (
                <span className="rounded-full border border-slate-700 bg-slate-800/60 px-2 py-0.5 text-[11px] text-slate-400">
                  {prepared ? 'Эскиз загружен' : 'Ожидание эскиза'}
                </span>
              )}
            </div>

            <div className="mt-2 grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setPaletteVersion((version) => version + 1)}
                disabled={!prepared}
                className="flex w-full items-center justify-center gap-1.5 rounded-md border border-slate-700 bg-slate-800/50 px-2 py-1.5 text-xs text-slate-400 transition-colors hover:border-slate-600 hover:text-slate-200 disabled:cursor-not-allowed disabled:opacity-50"
                title="Принудительно перезапустить векторную трассировку с текущими параметрами"
              >
                <RefreshCcw
                  className={`h-3.5 w-3.5 shrink-0 ${traceBusy ? 'animate-spin' : ''}`}
                />
                <span className="truncate">Перегенерировать</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  pushHistory();
                  setTraceSettings(cloneTraceSettings(DEFAULT_VEKTOR_TRACE_SETTINGS));
                }}
                disabled={!prepared}
                className="flex w-full items-center justify-center gap-1.5 rounded-md border border-slate-700 bg-slate-800/50 px-2 py-1.5 text-xs text-slate-400 transition-colors hover:border-slate-600 hover:text-slate-200 disabled:cursor-not-allowed disabled:opacity-50"
                title="Вернуть параметры VektorLab к значениям по умолчанию"
              >
                <RotateCcw className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">Сброс настроек</span>
              </button>
            </div>
          </div>

          <Panel title="Геометрия и площадь" icon={Ruler}>
            <div className="space-y-1">
              <ResultRow label="Габариты эскиза" value={sketchText} />
              <ResultRow label="Разрешение" value={resolutionText} />
              {prepared ? (
                <ResultRow
                  label="Рабочее разрешение"
                  value={`${prepared.width} × ${prepared.height} px`}
                />
              ) : null}
              <ResultRow label="Размер ковра" value={`${sizeCm.width} × ${sizeCm.height} см`} />
            </div>

            <div className="rounded-lg border border-indigo-500/30 bg-indigo-500/10 px-3 py-3 text-center">
              <div className="text-3xl font-semibold leading-none tabular-nums text-indigo-200">
                {areaM2Text} м²
              </div>
              <div className="mt-1.5 text-[11px] tabular-nums text-indigo-300/70">
                {areaCm2Text} см²
              </div>
            </div>

            <div>
              <div className="flex items-baseline justify-between text-xs">
                <span className="text-slate-500">Заполнение формы</span>
                <span className="font-medium tabular-nums text-slate-300">{fillText} %</span>
              </div>
              <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-slate-800">
                <div
                  className="h-full rounded-full bg-emerald-400 transition-all"
                  style={{ width: `${clamp(geometry ? geometry.fillRatio : 0, 0, 100)}%` }}
                />
              </div>
              <p className="mt-1.5 text-[11px] leading-tight text-slate-600">
                Экономия материала за счёт нестандартной формы относительно прямоугольника:{' '}
                {savingText} %
              </p>
            </div>
          </Panel>

          <Panel title="Палитра эскиза" icon={Palette}>
            <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-400">
              <input
                type="checkbox"
                className="h-3.5 w-3.5 accent-indigo-500"
                checked={useYarnColors}
                onChange={(event) => setUseYarnColors(event.target.checked)}
              />
              Отображать цвета выбранной пряжи
            </label>
            {displayPalette && displayPalette.length > 0 ? (
              <div className="space-y-2">
                {displayPalette.map((color) => {
                  const isHighlighted = highlightColor === color.id;
                  const isPinned = pinnedColor === color.id;
                  const match =
                    yarnMatches && yarnMatches.some((item) => item.colorId === color.id)
                      ? (yarnMatches.find((item) => item.colorId === color.id) ?? null)
                      : null;
                  const matchedFound = match ? findShade(catalog, match.shadeId) : null;
                  const matchedShade = matchedFound?.shade ?? null;
                  /* Оттенок из другой линейки помечается её префиксом. */
                  const matchedCrossLine =
                    matchedFound !== null && selectedLine !== null &&
                    matchedFound.line.id !== selectedLine.id;
                  const matchedShadeLabel = matchedShade
                    ? `${matchedCrossLine ? `[${yarnLinePrefix(matchedFound?.line.name ?? '')}] ` : ''}№${matchedShade.number} ${matchedShade.name}`
                    : '';
                  const yarnRow = estimate
                    ? (estimate.rows.find((row) => row.colorId === color.id) ?? null)
                    : null;
                  /* Цвет, который реально рисуется на холсте: ручной цвет,
                     затем оттенок выбранной пряжи, затем цвет эскиза. */
                  const customHex = customYarnColors[color.id];
                  const effectiveHex = !useYarnColors
                    ? color.hex
                    : customHex ?? (matchedShade ? matchedShade.hex : color.hex);
                  return (
                    <div
                      key={color.id}
                      className={`rounded-md border px-2 py-1.5 transition-colors ${
                        isHighlighted
                          ? 'border-indigo-400/70 bg-indigo-500/10'
                          : 'border-slate-800 bg-[#0b1119]'
                      }`}
                      onMouseEnter={() => setHoverColor(color.id)}
                      onMouseLeave={() => setHoverColor(null)}
                    >
                      <div className="flex items-center gap-2">
                        <label
                          className="relative h-5 w-5 shrink-0 cursor-pointer overflow-hidden rounded border border-slate-700"
                          style={{ backgroundColor: effectiveHex }}
                          title="Цвет на холсте: клик — выбрать свой цвет"
                        >
                          <input
                            type="color"
                            className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                            value={effectiveHex}
                            onChange={(event) => {
                              const value = event.target.value;
                              pushHistory();
                              setCustomYarnColors((previous) => ({
                                ...previous,
                                [color.id]: value,
                              }));
                            }}
                          />
                        </label>
                        {useYarnColors && customHex ? (
                          <button
                            type="button"
                            className="shrink-0 rounded p-0.5 text-slate-600 transition-colors hover:bg-slate-800 hover:text-slate-300"
                            title="Вернуть цвет оттенка пряжи"
                            onClick={() => {
                              pushHistory();
                              setCustomYarnColors((previous) => {
                                const next = { ...previous };
                                delete next[color.id];
                                return next;
                              });
                            }}
                          >
                            <RotateCcw className="h-3 w-3" />
                          </button>
                        ) : null}
                        <span className="font-mono text-[11px] text-slate-400">{effectiveHex}</span>
                        {color.variance >= 10 ? (
                          <span className="rounded border border-amber-500/40 bg-amber-500/10 px-1 text-[9px] uppercase text-amber-400">
                            градиент
                          </span>
                        ) : null}
                        <span className="ml-auto text-[11px] font-medium tabular-nums text-slate-300">
                          {color.percent.toFixed(1)} %
                        </span>
                        <button
                          type="button"
                          className={`rounded p-1 transition-colors hover:bg-slate-800 ${
                            isPinned ? 'text-indigo-300' : 'text-slate-600 hover:text-slate-300'
                          }`}
                          onClick={() =>
                            setPinnedColor((current) => (current === color.id ? null : color.id))
                          }
                          title={isPinned ? 'Снять выделение на холсте' : 'Показать на холсте'}
                        >
                          {isPinned ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
                        </button>
                      </div>

                      <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-slate-800">
                        <div
                          className="h-full rounded-full transition-all"
                          style={{
                            width: `${clamp(color.percent, 0, 100)}%`,
                            backgroundColor: color.hex,
                          }}
                        />
                      </div>

                      <div className="mt-1 flex items-baseline justify-between text-[10px]">
                        <span className="tabular-nums text-slate-500">
                          {color.areaM2.toFixed(3)} м² · {Math.round(color.areaCm2)} см²
                        </span>
                        <span className="tabular-nums text-slate-600">
                          ΔE² {Math.round(color.variance)}
                        </span>
                      </div>

                      {/* Оттенок Пехорки, вес и мотки для этого цвета */}
                      {matchedShade && selectedLine && match ? (
                        <div className="mt-1.5 flex items-center gap-1.5">
                          <span
                            className="h-3.5 w-3.5 shrink-0 rounded-sm border border-slate-600"
                            style={{ backgroundColor: matchedShade.hex }}
                            title={`ΔE ${match.deltaE.toFixed(1)} до оттенка Пехорки`}
                          />
                          <ColorSelectDropdown
                            value={matchedShade.id}
                            label={matchedShadeLabel}
                            options={shadeOptions}
                            selectedId={matchedShade.id}
                            onSelect={(shadeId) => {
                              pushHistory();
                              setYarnOverrides((previous) => ({
                                ...previous,
                                [color.id]: String(shadeId),
                              }));
                            }}
                            title="Подобранный оттенок пряжи"
                            buttonTitle="Подобранный оттенок (клик — заменить вручную, можно из другой линейки)"
                            filter={
                              catalog.lines.length > 1
                                ? {
                                    options: [
                                      { value: 'current', label: 'Текущая линейка' },
                                      { value: 'all', label: 'Все линейки' },
                                    ],
                                    value: yarnLineScope,
                                    onChange: (value) =>
                                      setYarnLineScope(value === 'all' ? 'all' : 'current'),
                                  }
                                : undefined
                            }
                          />
                          <span
                            className="shrink-0 text-[10px] tabular-nums text-slate-500"
                            title="Расход с запасом и мотки к закупке"
                          >
                            {yarnRow
                              ? `${yarnRow.gramsWithWaste.toFixed(0)} г · ${yarnRow.skeinsInt} мот`
                              : '—'}
                          </span>
                        </div>
                      ) : null}

                      <div className="mt-1.5 flex items-center gap-1">
                        <button
                          type="button"
                          className="rounded border border-slate-700 bg-slate-800/50 p-1 text-slate-400 transition-colors hover:border-slate-600 hover:text-slate-200 disabled:opacity-40"
                          onClick={() => handleSplitGradient(color.id)}
                          disabled={color.pixelCount < 2}
                          title="Разбить оттенок на два (для градиента)"
                        >
                          <Split className="h-3.5 w-3.5" />
                        </button>
                        {displayPalette.length >= 2 ? (
                          <ColorSelectDropdown
                            value=""
                            label="Объединить с…"
                            options={displayPalette
                              .filter((other) => other.id !== color.id)
                              .map((other) => ({
                                id: other.id,
                                color: other.rgb,
                                label: other.hex,
                                sublabel: `${other.percent.toFixed(1)} %`,
                              }))}
                            selectedId={null}
                            onSelect={(targetId) => {
                              const target = Number(targetId);
                              if (!isNaN(target)) handleMergeColors(color.id, target);
                            }}
                            title="Объединить с другим цветом"
                            buttonTitle="Объединить с другим цветом"
                            swatchSize={18}
                          />
                        ) : null}
                        <button
                          type="button"
                          className="rounded border border-slate-700 bg-slate-800/50 p-1 text-slate-400 transition-colors hover:border-rose-500/60 hover:text-rose-300 disabled:opacity-40"
                          onClick={() => handleRemoveColor(color.id)}
                          disabled={displayPalette.length < 2}
                          title="Удалить цвет (пиксели перейдут к ближайшему оттенку)"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          className="rounded border border-slate-700 bg-slate-800/50 p-1 text-slate-400 transition-colors hover:border-slate-600 hover:text-slate-200"
                          onClick={() => handleMergeColors(color.id, nearestColorId(color, displayPalette))}
                          disabled={displayPalette.length < 2}
                          title="Быстро объединить с ближайшим по тону цветом"
                        >
                          <Combine className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <p className="text-[11px] leading-relaxed text-slate-600">
                Палитра появится после загрузки эскиза: цвета квантизуются только внутри маски
                ковра.
              </p>
            )}

            <p className="text-[10px] leading-relaxed text-slate-600">
              Наведите курсор на цвет, чтобы подсветить его зоны на холсте. Проценты и площади
              пересчитываются автоматически при изменении размеров ковра или маски фона.
            </p>
          </Panel>

          <Panel title="Анализ сложности" icon={Activity}>
            {complexityReport ? (
              (() => {
                const skin = complexityLevelSkin(complexityReport.level);
                return (
                  <div className="space-y-3">
                    <div className={`rounded-lg border px-3 py-3 text-center ${skin.badge}`}>
                      <div className="text-2xl font-semibold leading-none tabular-nums">
                        {complexityReport.complexityIndex.toFixed(1)} / 10
                      </div>
                      <div className="mt-1 text-xs font-medium">{complexityReport.level}</div>
                      <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-slate-800/70">
                        <div
                          className={`h-full rounded-full transition-all ${skin.bar}`}
                          style={{ width: `${clamp(complexityReport.complexityIndex * 10, 0, 100)}%` }}
                        />
                      </div>
                    </div>

                    <div className="space-y-1">
                      <ResultRow
                        label="Длина всех контуров"
                        value={`${complexityReport.totalContourMeters.toFixed(2)} м`}
                      />
                      <ResultRow
                        label="Плотность контуров"
                        value={`${complexityReport.contourDensityM2.toFixed(1)} м/м²`}
                      />
                      <ResultRow
                        label="Отдельных зон (сегментов)"
                        value={`${complexityReport.totalRegions} шт`}
                      />
                      <ResultRow
                        label={`Мелких деталей (< ${Math.round(complexityReport.minIslandAreaMm2)} мм²)`}
                        value={`${complexityReport.smallIslandsCount} шт`}
                      />
                      <ResultRow
                        label={`Тонких линий (< ${complexityReport.gunWidthMm} мм)`}
                        value={`${complexityReport.thinAreaPercent.toFixed(1)} %`}
                      />
                      <ResultRow
                        label="Коэффициент трудоёмкости"
                        value={`×${complexityReport.laborMultiplier.toFixed(2)}`}
                      />
                    </div>

                    <div className="border-t border-slate-800 pt-2">
                      <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                        Советы мастеру
                      </div>
                      <ul className="space-y-1.5">
                        {complexityReport.tips.map((tip) => (
                          <li key={tip} className="flex gap-1.5 text-[11px] leading-tight text-slate-400">
                            <Lightbulb className="mt-0.5 h-3 w-3 shrink-0 text-amber-400/80" />
                            <span>{tip}</span>
                          </li>
                        ))}
                      </ul>
                    </div>

                    <div className="border-t border-slate-800 pt-2">
                      <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                        Факторы сложности
                      </div>
                      <ul className="space-y-1">
                        {complexityReport.factors.map((factor) => (
                          <li key={factor} className="flex gap-1.5 text-[11px] leading-tight text-slate-400">
                            <span className="mt-1 h-1 w-1 shrink-0 rounded-full bg-indigo-400" />
                            <span>{factor}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  </div>
                );
              })()
            ) : (
              <p className="text-[11px] leading-relaxed text-slate-600">
                Анализ появится после загрузки эскиза: считаются контуры, отдельные цветовые
                зоны, мелкие детали и участки тоньше строчки пистолета.
              </p>
            )}
          </Panel>

          <Panel title="Пряжа и смета" icon={Coins}>
            {estimate ? (
              <div className="space-y-3">
                {/* Итого пряжи */}
                <div className="rounded-lg border border-indigo-500/30 bg-indigo-500/10 px-3 py-2.5">
                  <div className="flex items-baseline justify-between">
                    <span className="text-[11px] text-indigo-300/80">Итого пряжи</span>
                    <span className="text-sm font-semibold tabular-nums text-indigo-200">
                      {estimate.gramsTotalWithWaste.toFixed(0)} г
                    </span>
                  </div>
                  <div className="mt-1 flex items-baseline justify-between text-[11px] text-indigo-300/70">
                    <span>Мотков к закупке</span>
                    <span className="tabular-nums">
                      {estimate.skeinsPurchaseTotal} мот
                      {selectedLine ? ` · ${selectedLine.name}` : ''}
                    </span>
                  </div>
                </div>

                {/* Разбивка себестоимости */}
                <div className="space-y-1">
                  <ResultRow
                    label={`Пряжа (${estimate.gramsPerM2Used} г/м²)`}
                    value={fmtMoney(estimate.yarnCostByn)}
                  />
                  <ResultRow
                    label={`Первичная ткань (${estimate.fabricAreaM2} м²)`}
                    value={fmtMoney(estimate.fabricCostByn)}
                  />
                  <ResultRow
                    label={`Подложка (${estimate.backingAreaM2} м²)`}
                    value={fmtMoney(estimate.backingCostByn)}
                  />
                  <ResultRow
                    label={`Клей (${estimate.glueAreaM2} м²)`}
                    value={fmtMoney(estimate.glueCostByn)}
                  />
                  <ResultRow
                    label="Прочие расходники"
                    value={fmtMoney(estimate.miscCostByn)}
                  />
                  <ResultRow
                    label={`Работа (~${estimate.laborHoursTotal.toFixed(1)} ч)`}
                    value={fmtMoney(estimate.laborCostByn)}
                  />
                </div>

                <div className="space-y-1 border-t border-slate-800 pt-2">
                  <ResultRow label="Себестоимость" value={fmtMoney(estimate.costByn)} />
                  <ResultRow
                    label={`Наценка (${settings.markupPercent} %)`}
                    value={fmtMoney(estimate.markupByn)}
                  />
                </div>

                <div className="rounded-md border border-emerald-500/30 bg-emerald-500/10 px-3 py-2.5 text-center">
                  <div className="text-[11px] text-emerald-300/80">Итоговая цена</div>
                  <div className="mt-0.5 text-xl font-semibold tabular-nums text-emerald-200">
                    {fmtMoney(estimate.priceByn)}
                  </div>
                </div>

                <p className="text-[10px] leading-relaxed text-slate-600">
                  Время: {estimate.laborHoursTufting.toFixed(1)} ч набивки ×{' '}
                  {complexityReport ? complexityReport.laborMultiplier.toFixed(2) : '1.00'} (сложность)
                  + {estimate.laborHoursFixed.toFixed(1)} ч проклейки/стрижки/финиша. Ставка мастера{' '}
                  {settings.hourlyRate} {symbol}/ч. Все суммы хранятся в BYN и пересчитываются при
                  смене валюты в шапке.
                </p>
              </div>
            ) : (
              <p className="text-[11px] leading-relaxed text-slate-600">
                Смета появится после загрузки эскиза: подберутся оттенки Пехорки, посчитаются
                граммы и мотки пряжи, ткань с припуском на раму, подложка, клей и работа.
              </p>
            )}
          </Panel>

          <div className="mt-6 flex items-center gap-2 rounded-md border border-slate-800 bg-slate-900/40 px-2.5 py-2 text-[11px] text-slate-600">
            <Clock className="h-3.5 w-3.5" />
            Расчёты выполняются локально, без интернета
          </div>
        </aside>
      </main>

      {/* ----------------------- Модальные окна ----------------------- */}
      <SettingsModal
        key={settingsOpen ? 'settings-open' : 'settings-closed'}
        open={settingsOpen}
        settings={settings}
        catalog={catalog}
        onSettingsChange={handleSettingsChange}
        onCatalogChange={setCatalog}
        onClose={() => setSettingsOpen(false)}
      />

      <ProjectsModal
        open={projectsOpen}
        projects={projects}
        loading={projectsLoading}
        format={fmtMoney}
        onRefresh={() => void refreshProjectsList()}
        onOpen={(id) => void handleOpenProject(id)}
        onDelete={(id) => void handleDeleteProject(id)}
        onClose={() => setProjectsOpen(false)}
      />

      {/* Диалог сохранения проекта */}
      {saveDialogOpen ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
          onMouseDown={() => setSaveDialogOpen(false)}
        >
          <div
            className="w-full max-w-sm rounded-xl border border-slate-700 bg-[#0e131a] p-4 shadow-2xl"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <h2 className="text-sm font-semibold text-slate-100">Сохранить проект</h2>
            <p className="mt-1 text-[11px] leading-relaxed text-slate-500">
              В проект попадут эскиз, размеры, оттенки Пехорки, настройки расчёта и итоговая
              смета. Повторное сохранение обновит текущий проект.
            </p>
            <label className="mt-3 block">
              <span className="mb-1 block text-xs text-slate-400">Название проекта</span>
              <input
                className={INPUT_CLS}
                value={projectName}
                autoFocus
                onChange={(event) => setProjectName(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') void handleConfirmSave();
                }}
              />
            </label>
            {saveError ? (
              <p className="mt-2 text-[11px] leading-relaxed text-rose-400">{saveError}</p>
            ) : null}
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                className="rounded-md border border-slate-700 bg-slate-800/60 px-3 py-2 text-xs text-slate-300 transition-colors hover:border-slate-600 hover:text-slate-100"
                onClick={() => setSaveDialogOpen(false)}
              >
                Отмена
              </button>
              <button
                type="button"
                className="rounded-md bg-indigo-500 px-3 py-2 text-xs font-medium text-white transition-colors hover:bg-indigo-400 disabled:opacity-50"
                onClick={() => void handleConfirmSave()}
                disabled={!projectName.trim() && !fileName}
              >
                Сохранить
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* Выдвижная панель отладки: журнал событий и состояние воркера. */}
      <DebugPanel
        open={debugOpen}
        onClose={() => setDebugOpen(false)}
        traceBusy={traceBusy}
        workerMode={workerMode}
        vectorDocWidth={traceVectorDoc ? traceVectorDoc.width : null}
        vectorDocHeight={traceVectorDoc ? traceVectorDoc.height : null}
        layerCount={traceVectorDoc ? traceVectorDoc.layers.length : 0}
        colorCount={activePalette ? activePalette.length : 0}
        autoColorCount={traceSettings.autoColorCount}
      />
    </div>
  );
}
