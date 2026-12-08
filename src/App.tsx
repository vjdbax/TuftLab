import { useEffect, useMemo, useRef, useState } from 'react';
import type { ChangeEvent, ReactElement, ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import {
  Activity,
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
  RefreshCcw,
  RotateCcw,
  Ruler,
  Save,
  Settings2,
  Split,
  Spline,
  Trash2,
  Upload,
  Wand2,
} from 'lucide-react';
import type {
  AppSettings,
  BackgroundMode,
  CanvasTool,
  ComplexityReport,
  CurrencyCode,
  DbStatus,
  EstimateResult,
  GuideSettings,
  PaletteColor,
  Rgb,
  SavedProject,
  SavedProjectMeta,
  ViewMode,
  YarnCatalog,
  YarnMatch,
  ProjectorSceneState,
} from './types';
import { DEFAULT_SETTINGS } from './types';
import CanvasWorkspace from './components/CanvasWorkspace';
import ColorSelectDropdown from './components/ColorSelectDropdown';
import ExportModal from './components/ExportModal';
import InteriorMockupModal from './components/InteriorMockupModal';
import ProjectorControlModal from './components/ProjectorControlModal';
import ProjectorOverlay from './components/ProjectorOverlay';
import SettingsModal from './components/SettingsModal';
import ProjectsModal from './components/ProjectsModal';
import { createEmptyProjectorScene, createProjectorBridge, normalizeProjectorScene } from './engine/projectorScene';
import { createDefaultGuideSettings } from './engine/guideOverlay';
import type { GuideBox } from './engine/guideOverlay';
import type { MagicWandMode, PreparedImage } from './engine/imageMask';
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
  addColorFromSample,
  deltaE,
  despeckleColorMap,
  mergeSimilarColors,
  mergeTwoColors,
  quantizeColors,
  recalculatePaletteMetrics,
  recountPaletteFromColorMap,
  removeColorAndReassign,
  rgbToLab,
  smoothColorTransitions,
  splitGradientCluster,
} from './engine/colorAnalysis';
import { analyzeComplexity, extractContours } from './engine/contoursAndComplexity';
import {
  buildDisplayPalette,
  calculateEstimate,
  formatMoney,
  matchColorsToYarn,
  computeYarnGramsPerM2,
} from './engine/yarnAndCost';
import { PEKHORKA_CATALOG } from './data/pekhorkaCatalog';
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
  const [tolerance, setTolerance] = useState(30);
  const [tool, setTool] = useState<CanvasTool>('hand');
  const [showMask, setShowMask] = useState(false);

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
  /** Показывать на холсте цвета выбранной пряжи вместо цветов эскиза. */
  const [useYarnColors, setUseYarnColors] = useState(true);
  /** Ручные HEX-цвета по id палитры (палитровый колор-пикер). */
  const [customYarnColors, setCustomYarnColors] = useState<Record<number, string>>({});
  /** Порог подавления шума краёв JPG, мм² (0 — выключено). */
  const [despeckleMm2, setDespeckleMm2] = useState(8);
  /** Число итераций сглаживания переходов градиента, 0–5. */
  const [smoothPasses, setSmoothPasses] = useState(2);

  /* ---- Контуры и анализ сложности (Этап 3) ---- */
  /** Ширина строчки пистолета, мм. */
  const [gunWidthMm, setGunWidthMm] = useState(5);
  /** Минимальная площадь мелкой детали, мм². */
  const [minIslandAreaMm2, setMinIslandAreaMm2] = useState(120);
  /** Сглаживание контуров (итерации Чайкина), 0..5. */
  const [contourSmoothing, setContourSmoothing] = useState(2);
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

  /* Синхронизация сцены: пульт → окно проекции, окно → пульт (drag/zoom). */
  const projectorSceneRef = useRef(projectorScene);
  projectorSceneRef.current = projectorScene;

  useEffect(
    () =>
      projectorBridge.onStageState((state) => {
        const normalized = normalizeProjectorScene(state);
        if (normalized) setProjectorScene(normalized);
      }),
    [projectorBridge],
  );

  useEffect(
    () =>
      projectorBridge.onRequest(() => projectorBridge.sync(projectorSceneRef.current)),
    [projectorBridge],
  );

  useEffect(() => {
    projectorBridge.sync(projectorScene);
  }, [projectorBridge, projectorScene]);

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

  /** Контуры и эскиз (SVG / PNG) */
  const [exportOpen, setExportOpen] = useState(false);
  /** Живая примерка ковра в интерьере. */
  const [isMockupOpen, setIsMockupOpen] = useState(false);

  /* Дебаунс ползунка «Количество цветов», чтобы квантизация не тянула слайдер. */
  useEffect(() => {
    const timer = window.setTimeout(() => setColorCountStable(colorCount), 300);
    return () => window.clearTimeout(timer);
  }, [colorCount]);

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
        setSettings({
          ...DEFAULT_SETTINGS,
          ...loadedSettings,
          exchangeRates: { ...DEFAULT_SETTINGS.exchangeRates, ...loadedSettings.exchangeRates },
        });
      }
      setStatus(window.api ? 'connected' : 'browser');

      try {
        const loadedCatalog = await loadCatalog();
        if (!cancelled && loadedCatalog) setCatalog(loadedCatalog);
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
    setSettings(next);
    void persistSettings(next);
  }

  /* ---- Пересчёт маски при смене эскиза / режима / чувствительности ---- */
  useEffect(() => {
    if (!prepared) {
      setMask(null);
      return;
    }
    setMask(createRugMask(prepared, backgroundMode, tolerance));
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

  /* ---- Квантизация и автослияние похожих оттенков ---- */
  useEffect(() => {
    if (!prepared || !mask || !baseMetrics) {
      setPaletteState(null);
      setColorMapState(null);
      return;
    }
    const base = quantizeColors({
      imageData: prepared.imageData,
      width: prepared.width,
      height: prepared.height,
      mask,
      colorCount: colorCountStable,
      metrics: baseMetrics,
    });
    const merged = mergeSimilarColors(base.palette, base.colorMap, mergeThreshold, baseMetrics);
    setPaletteState(merged.palette);
    setColorMapState(merged.colorMap);
  }, [prepared, mask, colorCountStable, mergeThreshold, paletteVersion, baseMetrics]);

  /* ---- Сглаживание переходов градиента + подавление шума краёв JPG ---- */
  /* Мажоритарный фильтр 3×3 (smoothColorTransitions) выравнивает «лесенки»
     градиента строго внутри маски ковра, затем связные пятна мельче порога
     заменяются доминирующим соседом (despeckleColorMap). Порог в мм²
     переводится в пиксели через масштаб рабочего изображения
     (pxPerMm = ширина в px / ширина эскиза в мм); палитра пересчитывается
     плавно при движении ползунков, контуры и сложность обновляются каскадом. */
  const despeckled = useMemo<{ palette: PaletteColor[] | null; colorMap: Int16Array | null }>(() => {
    if (
      (smoothPasses <= 0 && despeckleMm2 <= 0) ||
      !paletteState ||
      !colorMapState ||
      !prepared ||
      !mask ||
      !baseMetrics
    ) {
      return { palette: paletteState, colorMap: colorMapState };
    }

    let colorMap = colorMapState;
    if (smoothPasses > 0) {
      colorMap = smoothColorTransitions(
        colorMap,
        mask,
        prepared.width,
        prepared.height,
        smoothPasses,
      );
    }
    if (despeckleMm2 > 0 && geometry) {
      const pxPerMm = prepared.width / Math.max(1e-6, geometry.sketchWidthCm * 10);
      const minSpecklePx = Math.max(2, Math.round(despeckleMm2 * pxPerMm * pxPerMm));
      colorMap = despeckleColorMap(colorMap, mask, prepared.width, prepared.height, minSpecklePx);
    }

    const palette = recountPaletteFromColorMap(paletteState, colorMap, baseMetrics);
    return { palette, colorMap };
  }, [
    smoothPasses,
    despeckleMm2,
    paletteState,
    colorMapState,
    prepared,
    mask,
    geometry,
    baseMetrics,
  ]);

  /** Активная палитра (после подавления шума) — источник для процентов и площадей. */
  const activePalette = despeckled.palette;
  /** Активная карта цветов (после подавления шума) — для холста и анализа. */
  const activeColorMap = despeckled.colorMap;

  /* Палитра для отображения: проценты и площади пересчитываются под текущие размеры ковра. */
  const displayPalette = useMemo<PaletteColor[] | null>(() => {
    if (!activePalette || !metrics) return null;
    const recalculated = recalculatePaletteMetrics(activePalette, metrics);
    return [...recalculated].sort((a, b) => b.pixelCount - a.pixelCount);
  }, [activePalette, metrics]);

  const highlightColor = hoverColor ?? pinnedColor;

  /* ---- Контуры эскиза (Этап 3) ---- */
  const contourResult = useMemo(() => {
    if (!prepared || !activeColorMap || !mask || !bbox || widthCm === null || heightCm === null) {
      return null;
    }
    return extractContours({
      width: prepared.width,
      height: prepared.height,
      colorMap: activeColorMap,
      rugMask: mask,
      widthCm,
      heightCm,
      boundingBox: bbox,
      smoothing: contourSmoothing,
      filterShort: true,
      minContourLengthMm: 4,
      lineThicknessPx,
    });
  }, [prepared, activeColorMap, mask, bbox, widthCm, heightCm, contourSmoothing, lineThicknessPx]);

  /* ---- Анализ сложности (Этап 3) ---- */
  const complexityReport = useMemo<ComplexityReport | null>(() => {
    if (!prepared || !activeColorMap || !mask || !bbox || widthCm === null || heightCm === null) {
      return null;
    }
    return analyzeComplexity({
      colorMap: activeColorMap,
      rugMask: mask,
      width: prepared.width,
      height: prepared.height,
      widthCm,
      heightCm,
      boundingBox: bbox,
      paletteColorCount: activePalette ? activePalette.length : 0,
      totalContourMeters: contourResult ? contourResult.totalContourMeters : 0,
      gunWidthMm,
      minIslandAreaMm2,
    });
  }, [
    prepared,
    activeColorMap,
    mask,
    bbox,
    widthCm,
    heightCm,
    activePalette,
    contourResult,
    gunWidthMm,
    minIslandAreaMm2,
  ]);

  /* ---- Подбор оттенков Пехорки для цветов палитры (Этап 4) ---- */
  const selectedLine = useMemo(() => {
    const byId = catalog.lines.find((line) => line.id === settings.selectedLineId);
    return byId ?? catalog.lines[0] ?? null;
  }, [catalog, settings.selectedLineId]);

  const yarnMatches = useMemo<YarnMatch[] | null>(() => {
    if (!displayPalette || !selectedLine || selectedLine.shades.length === 0) return null;
    const auto = matchColorsToYarn(displayPalette, selectedLine.shades);
    if (auto.length !== displayPalette.length) return null;
    return auto.map((match) => {
      const override = yarnOverrides[match.colorId];
      const valid =
        override !== undefined && selectedLine.shades.some((shade) => shade.id === override);
      return valid && override ? { ...match, shadeId: override } : match;
    });
  }, [displayPalette, selectedLine, yarnOverrides]);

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
      // Новый эскиз — новая смета: сбрасываем проект и ручные подборы пряжи.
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

  /* ---- Инструменты холста ---- */
  function handleResetMask(): void {
    if (!prepared) return;
    setMask(createRugMask(prepared, backgroundMode, tolerance));
  }

  function handleWandClick(x: number, y: number): void {
    if (!prepared || !mask) return;
    if (x < 0 || y < 0 || x >= prepared.width || y >= prepared.height) return;
    const index = y * prepared.width + x;
    const mode: MagicWandMode = mask[index] === 1 ? 'remove' : 'restore';
    const next = new Uint8Array(mask);
    magicWandToggle(prepared.imageData, next, x, y, tolerance, mode);
    setMask(next);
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

  function handleMergeColors(sourceId: number, targetId: number): void {
    if (!paletteState || !colorMapState || !baseMetrics) return;
    const result = mergeTwoColors(paletteState, colorMapState, sourceId, targetId, baseMetrics);
    setPaletteState(result.palette);
    setColorMapState(result.colorMap);
    setPinnedColor((current) => (current === sourceId ? targetId : current));
    setHoverColor(null);
  }

  function handleRemoveColor(colorId: number): void {
    if (!paletteState || !colorMapState || !baseMetrics) return;
    const result = removeColorAndReassign(paletteState, colorMapState, colorId, baseMetrics);
    setPaletteState(result.palette);
    setColorMapState(result.colorMap);
    setPinnedColor((current) => (current === colorId ? null : current));
    setHoverColor(null);
  }

  /** Пипетка: берём цвет пикселя оригинала и добавляем его в палитру как закреплённый. */
  function handleEyedropperClick(x: number, y: number): void {
    if (!prepared) return;
    const context = paletteContext();
    if (!context || !paletteState || !colorMapState || !mask) return;
    if (x < 0 || y < 0 || x >= prepared.width || y >= prepared.height) return;
    const index = y * prepared.width + x;
    if (mask[index] !== 1) return;
    const data = context.imageData.data;
    const rgb: Rgb = { r: data[index * 4], g: data[index * 4 + 1], b: data[index * 4 + 2] };
    const result = addColorFromSample(rgb, paletteState, colorMapState, context);
    if (result.palette.length !== paletteState.length) {
      setPaletteState(result.palette);
      setColorMapState(result.colorMap);
      setPinnedColor(result.palette.length - 1);
    }
  }

  /** Сброс ручных правок: полная переквализация палитры. */
  function handleRecalculatePalette(): void {
    setPinnedColor(null);
    setHoverColor(null);
    setYarnOverrides({});
    setCustomYarnColors({});
    setPaletteVersion((version) => version + 1);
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
        contourSmoothing,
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
    setContourSmoothing(project.restore.contourSmoothing);
    setLineThicknessPx(project.restore.lineThicknessPx);
    setInvertContours(project.restore.invertContours);
    setIsMirrored(!!project.restore.isMirrored);
    setYarnOverrides(project.restore.yarnOverrides ?? {});
    setPinnedColor(null);
    setHoverColor(null);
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
      if (e.key === 'Escape' && isProjectorMode) {
        setIsProjectorMode(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isProjectorMode]);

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
                  onClick={() => setBackgroundMode('auto')}
                />
                <ModeButton
                  title="Без удаления (весь прямоугольник)"
                  description="Вся картинка считается ковром"
                  active={backgroundMode === 'rectangle'}
                  onClick={() => setBackgroundMode('rectangle')}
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
                onChange={(e) => setTolerance(Number(e.target.value))}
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
                  setColorCount(Number(e.target.value));
                  setYarnOverrides({});
                  setCustomYarnColors({});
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
                  setMergeThreshold(Number(e.target.value));
                  setYarnOverrides({});
                  setCustomYarnColors({});
                }}
                disabled={!prepared}
              />
            </Field>
            <Field label="Сглаживание границ и градиентов" hint={String(smoothPasses)}>
              <input
                type="range"
                min={0}
                max={5}
                step={1}
                className="mt-1 w-full accent-indigo-500"
                value={smoothPasses}
                onChange={(e) => setSmoothPasses(Number(e.target.value))}
                disabled={!prepared}
              />
            </Field>
            <Field label="Подавление шума краёв (мм²)" hint={String(despeckleMm2)}>
              <input
                type="range"
                min={0}
                max={30}
                step={1}
                className="mt-1 w-full accent-indigo-500"
                value={despeckleMm2}
                onChange={(e) => setDespeckleMm2(Number(e.target.value))}
                disabled={!prepared}
              />
            </Field>

            <div className="space-y-1.5">
              <ToolButton
                label="Пипетка оттенка"
                icon={Pipette}
                active={tool === 'eyedropper'}
                onClick={() => setTool('eyedropper')}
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
              градиентный участок. Пипеткой кликните по эскизу, чтобы закрепить точный оттенок.
              Смена числа цветов, ΔE или маски сбрасывает ручные правки палитры.
              «Сглаживание границ и градиентов» убирает лесенки и шум градиента (0 — выключено),
              «Подавление шума краёв» сглаживает мелкие JPG-пятна: 0 — выключено.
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
            <Field label="Сглаживание контуров" hint={String(contourSmoothing)}>
              <input
                type="range"
                min={0}
                max={5}
                step={1}
                className="mt-1 w-full accent-indigo-500"
                value={contourSmoothing}
                onChange={(event) => setContourSmoothing(Number(event.target.value))}
                disabled={!prepared}
              />
            </Field>
            <Field label="Толщина линий контура" hint={`${lineThicknessPx} px`}>
              <input
                type="range"
                min={1}
                max={5}
                step={1}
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
              Сглаживание убирает пиксельную «лесенку» на контурах режима «Контуры».
              Ширина строчки и порог деталей влияют на карту сложности: красным отмечаются
              участки тоньше строчки, оранжевым — детали меньше порога.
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
          highlightColor={highlightColor}
          contourPaths={contourResult ? contourResult.paths : null}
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
          onToggleMask={() => setShowMask((prev) => !prev)}
          onToggleMirrored={() => setIsMirrored(!isMirrored)}
          onEnterProjectorMode={() => setProjectorOpen(true)}
        />

        {isProjectorMode && (
          <ProjectorOverlay
            open={true}
            onClose={() => setIsProjectorMode(false)}
            prepared={prepared}
            mask={mask}
            viewMode={viewMode}
            onViewModeChange={setViewMode}
            contourPaths={contourResult ? contourResult.paths : null}
            contourThicknessPx={lineThicknessPx}
            contourInverted={invertContours}
            onToggleInverted={() => setInvertContours((prev) => !prev)}
            isMirrored={isMirrored}
            onToggleMirrored={() => setIsMirrored((prev) => !prev)}
            yarnPalette={yarnPalette}
            colorMap={activeColorMap}
          />
        )}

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
          contourPaths={contourResult ? contourResult.paths : null}
          contourThicknessPx={lineThicknessPx}
          projects={projects}
        />

        <ExportModal
          open={exportOpen}
          onClose={() => setExportOpen(false)}
          prepared={prepared}
          mask={mask}
          viewMode={viewMode}
          contourPaths={contourResult ? contourResult.paths : null}
          contourThicknessPx={lineThicknessPx}
          contourInverted={invertContours}
          isMirrored={isMirrored}
          onToggleMirrored={() => setIsMirrored((prev) => !prev)}
          yarnPalette={yarnPalette}
          colorMap={activeColorMap}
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
            <h1 className="text-sm font-semibold text-slate-100">Результаты анализа</h1>
            <p className="mt-0.5 text-xs text-slate-500">
              {prepared ? 'Эскиз загружен' : 'Ожидание эскиза'}
            </p>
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
                  const matchedShade =
                    match && selectedLine
                      ? (selectedLine.shades.find((shade) => shade.id === match.shadeId) ?? null)
                      : null;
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
                            onClick={() =>
                              setCustomYarnColors((previous) => {
                                const next = { ...previous };
                                delete next[color.id];
                                return next;
                              })
                            }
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
                            label={`№${matchedShade.number} ${matchedShade.name}`}
                            options={selectedLine.shades.map((shade) => ({
                              id: shade.id,
                              color: shade.hex,
                              label: `№${shade.number} ${shade.name}`,
                              active: String(shade.id) === String(matchedShade.id),
                            }))}
                            selectedId={matchedShade.id}
                            onSelect={(shadeId) => {
                              setYarnOverrides((previous) => ({
                                ...previous,
                                [color.id]: String(shadeId),
                              }));
                            }}
                            title="Подобранный оттенок Пехорки"
                            buttonTitle="Подобранный оттенок Пехорки (клик — заменить вручную)"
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
    </div>
  );
}
