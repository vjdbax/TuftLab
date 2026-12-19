import { useEffect, useRef, useState } from 'react';
import type {
  CSSProperties,
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
  ReactElement,
} from 'react';
import {
  Columns2,
  FileImage,
  Image as ImageIcon,
  Layers,
  Maximize2,
  Monitor,
  Palette,
  RefreshCcw,
  Ruler,
  Spline,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type {
  CanvasTool,
  ComplexityReport,
  ContourPath,
  GuideSettings,
  PaletteColor,
  Rgb,
  ViewMode,
} from '../types';
import type { PreparedImage } from '../engine/imageMask';
import { composeComplexityPixels, composeRugPixels, drawContourPaths } from '../engine/canvasRender';
import type { VectorDocument } from '../engine/vektor/types';
import { subpathsToSvgPathD } from '../engine/vektor/geometry';
import {
  GUIDE_COLOR_OPTIONS,
  GUIDE_GRID_STEPS_CM,
  buildGuideGeometry,
  createDefaultGuideSettings,
  drawGuideGeometry,
} from '../engine/guideOverlay';
import type { GuideBox } from '../engine/guideOverlay';

const MIN_ZOOM = 0.1;
const MAX_ZOOM = 8;

/** Яркий контрастный цвет контура подсветки выбранного цвета. */
const HIGHLIGHT_STROKE = '#38BDF8';

/** Прозрачность невыбранных слоёв при активной подсветке цвета:
    сильное приглушение, чтобы выбранный цвет читался мгновенно. */
const HIGHLIGHT_DIM_OPACITY = 0.1;

/* Границы перетаскиваемой шторки режима «Сравнение», % изображения. */
const SPLIT_MIN_PCT = 2;
const SPLIT_MAX_PCT = 98;

/* Ограничения буфера векторного слоя: холст рисуется с учётом зума и
   плотности пикселей экрана, поэтому защищаемся от чрезмерного расхода памяти. */
const CONTOUR_MAX_SIDE = 8192;
const CONTOUR_MAX_AREA = 16_000_000;
const CONTOUR_MAX_SCALE = 8;

/**
 * Масштаб буфера векторного слоя контуров: рисуем в разрешении экрана
 * (devicePixelRatio × зум), чтобы штрихи были чёткими при любом увеличении.
 */
function contourRenderScale(width: number, height: number, zoom: number, dpr: number): number {
  const wanted = Math.max(1, zoom * dpr);
  const bySide = Math.min(CONTOUR_MAX_SIDE / Math.max(1, width), CONTOUR_MAX_SIDE / Math.max(1, height));
  const byArea = Math.sqrt(CONTOUR_MAX_AREA / Math.max(1, width * height));
  return Math.max(1, Math.min(wanted, bySide, byArea, CONTOUR_MAX_SCALE));
}

/** Шахматная подложка под изображением (видно удалённый/прозрачный фон). */
const CHECKERBOARD: CSSProperties = {
  backgroundColor: '#0f172a',
  backgroundImage:
    'linear-gradient(45deg, #1e293b 25%, transparent 25%),' +
    'linear-gradient(-45deg, #1e293b 25%, transparent 25%),' +
    'linear-gradient(45deg, transparent 75%, #1e293b 75%),' +
    'linear-gradient(-45deg, transparent 75%, #1e293b 75%)',
  backgroundSize: '16px 16px',
  backgroundPosition: '0 0, 0 8px, 8px -8px, -8px 0',
};

/** Фон холста — тёмная сетка. */
const GRID_BACKGROUND: CSSProperties = {
  backgroundImage:
    'linear-gradient(rgba(148,163,184,0.05) 1px, transparent 1px),' +
    'linear-gradient(90deg, rgba(148,163,184,0.05) 1px, transparent 1px),' +
    'linear-gradient(rgba(148,163,184,0.09) 1px, transparent 1px),' +
    'linear-gradient(90deg, rgba(148,163,184,0.09) 1px, transparent 1px)',
  backgroundSize: '24px 24px, 24px 24px, 120px 120px, 120px 120px',
};

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/* ------------------------------------------------------------------ */
/*  Векторный рендер Bezier-кривых через Path2D                        */
/* ------------------------------------------------------------------ */

/** Масштаб буфера векторного слоя (аналог contourRenderScale). */
function vectorRenderScale(width: number, height: number, zoom: number, dpr: number): number {
  const wanted = Math.max(1, zoom * dpr);
  const bySide = Math.min(8192 / Math.max(1, width), 8192 / Math.max(1, height));
  const byArea = Math.sqrt(16_000_000 / Math.max(1, width * height));
  return Math.max(1, Math.min(wanted, bySide, byArea, 8));
}

/**
 * Рисует один векторный слой (все пути) через Path2D с кривыми Bezier.
 * Возвращает Path2D для возможного переиспользования (например, подсветка).
 * Контекст должен быть уже трансформирован в координаты изображения.
 */
function renderVectorLayer(
  ctx: CanvasRenderingContext2D,
  layer: import('../engine/vektor/types').VectorLayer,
  options: {
    fillColor?: string;
    strokeColor?: string;
    strokeWidth?: number;
    /**
     * Толщина подложечной обводки тем же цветом заливки, если у пути нет
     * собственного штриха: закрывает субпиксельные просветы между смежными
     * областями (белые щели на стыках). 0 — выключено.
     */
    seamWidth?: number;
    /** Игнорировать собственную толщину штриха пути и задать свою
        (используется для контура подсветки выбранного цвета). */
    forceStrokeWidth?: boolean;
    opacity?: number;
    dim?: boolean;
  } = {}
): void {
  const {
    fillColor,
    strokeColor,
    strokeWidth = 1,
    seamWidth = 0,
    forceStrokeWidth = false,
    opacity = 1,
    dim = false,
  } = options;

  ctx.save();
  ctx.globalAlpha = dim ? 0.25 : opacity;

  for (const path of layer.paths) {
    const d = subpathsToSvgPathD(path.subpaths);
    if (!d) continue;

    const path2d = new Path2D(d);

    // Fill: `'none'` и пустая строка означают «без заливки» — тогда рисуются
    // только линии контуров (режим «Контуры»), а не цветная заливка слоя.
    const fillOption = fillColor ?? (path.fill === 'none' ? undefined : layer.color);
    const fill =
      fillOption !== undefined && fillOption !== null && fillOption !== 'none' && fillOption !== ''
        ? fillOption
        : undefined;
    if (fill) {
      ctx.fillStyle = fill;
      ctx.fill(path2d);
    }

    // Stroke
    const stroke = strokeColor ?? (path.stroke === 'none' ? undefined : path.stroke || layer.color);
    const sw = forceStrokeWidth ? strokeWidth : path.strokeWidth > 0 ? path.strokeWidth : strokeWidth;
    if (stroke) {
      ctx.strokeStyle = stroke;
      ctx.lineWidth = sw;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.stroke(path2d);
    } else if (seamWidth > 0 && fill) {
      // Путь залит, но не обведён: обводим тем же цветом вполсилы,
      // чтобы между смежными заливками не мигал фон холста.
      ctx.strokeStyle = fill;
      ctx.lineWidth = seamWidth;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.stroke(path2d);
    }
  }

  ctx.restore();
}

/**
 * Строит Path2D для всех путей слоя (для hit-testing / подсветки).
 */
function buildLayerPath2D(layer: import('../engine/vektor/types').VectorLayer): Path2D | null {
  const combined = new Path2D();
  let hasAny = false;
  for (const path of layer.paths) {
    const d = subpathsToSvgPathD(path.subpaths);
    if (d) {
      combined.addPath(new Path2D(d));
      hasAny = true;
    }
  }
  return hasAny ? combined : null;
}

/* ------------------------------------------------------------------ */
/*  HUD пипетки                                                         */
/* ------------------------------------------------------------------ */

/** Состояние плавающего HUD пипетки (цвет под курсором). */
interface EyedropperHUDState {
  mode: 'add' | 'remove';
  hex: string | null;
  rgb: { r: number; g: number; b: number } | null;
}


/* Режимы просмотра холста (3 основных). Вспомогательные слои разметки
   и карта сложности живут в меню «Слои / Разметка» и работают поверх
   любого из режимов. */
const VIEW_MODES: readonly {
  key: ViewMode;
  label: string;
  icon: LucideIcon;
  hint: string;
}[] = [
  { key: 'original', label: 'Оригинал', icon: ImageIcon, hint: 'Исходный эскиз с удалённым фоном' },
  {
    key: 'split',
    label: 'Сравнение',
    icon: Columns2,
    hint: 'Слева оригинал, справа цвета пряжи — перетащите шторку',
  },
  { key: 'yarn', label: 'Цвета пряжи', icon: Palette, hint: 'Квантизованное изображение в цветах палитры' },
  { key: 'contours', label: 'Контуры', icon: Spline, hint: 'Чистые векторные контуры (трафарет для проектора)' },
];

interface CanvasWorkspaceProps {
  prepared: PreparedImage | null;
  mask: Uint8Array | null;
  tool: CanvasTool;
  showMask: boolean;
  viewMode: ViewMode;
  /** Индекс цвета палитры в colorMap или null, если подсветка выключена. */
  highlightColor: number | null;
  /** Цвета палитры по индексу colorMap (−1 — фон). */
  yarnPalette: Rgb[] | null;
  /** Карта цветов квантизации (−1 — фон) или null. */
  colorMap: Int16Array | null;
  /** Векторный документ с кривыми Bezier для плавного рендера (опционально). */
  vectorDoc?: VectorDocument | null;
  /** Единый контурный документ (одна цепь на границу) для режима «Контуры».
      Если не задан — берётся `vectorDoc`. */
  contourVectorDoc?: VectorDocument | null;
  /** Палитра для подсветки слоёв при наведении (опционально). */
  palette?: PaletteColor[] | null;
  /** Векторные контуры для режима «Контуры» или null, если не посчитаны. */
  contourPaths: ContourPath[] | null;
  /** Толщина линий контура, px (1..5, шаг 0.5). */
  contourThicknessPx: number;
  /** Инверсия контуров: белые линии на чёрном (для проектора). */
  contourInverted: boolean;
  /** Отзеркалить отображение. */
  isMirrored: boolean;
  /** Отчёт анализа сложности для легенды и слоя «Анализ сложности». */
  complexityReport: ComplexityReport | null;
  /** Настройки панели «Слои / Разметка» (владелец состояния — App). */
  guides?: GuideSettings | null;
  /** Обновляет настройки разметки. */
  onGuidesChange?: (settings: GuideSettings) => void;
  /** Прямоугольник ковра в изображении + габариты в см (для разметки в сантиметрах). */
  rugBox?: GuideBox | null;
  fileName: string | null;
  error: string | null;
  onFile: (file: File) => void;
  /** Открывает системный диалог выбора файла эскиза. */
  onOpenFile: () => void;
  onWandClick: (x: number, y: number) => void;
  /** Клик пипеткой: removeMode = true при Alt+click или режиме "− Удалить цвет". */
  onEyedropperClick: (x: number, y: number, removeMode?: boolean) => void;
  /** Режим пипетки: 'add' или 'remove'. */
  eyedropperMode?: 'add' | 'remove';
  /** Переключить режим пипетки. */
  onEyedropperModeChange?: (mode: 'add' | 'remove') => void;
  /** Завершить работу пипетки (вернуться к руке). */
  onCloseEyedropper?: () => void;
  onViewModeChange: (mode: ViewMode) => void;
  onToggleMask: () => void;
  onToggleMirrored: () => void;
  /** Включает полноэкранный режим проектора. */
  onEnterProjectorMode: () => void;
  /** Скрыть верхнюю панель инструментов (при встраивании, чтобы не дублировать кнопки). */
  hideToolbar?: boolean;
  /** Внешний запрос масштаба: применяется при смене `nonce`. */
  zoomRequest?: { zoom: number; nonce: number } | null;
  /** Внешний запрос «Вписать в экран»: применяется при смене `nonce` (> 0). */
  fitRequestNonce?: number;
  /** Отдаёт текущий масштаб наружу (для панели встраивающего компонента). */
  onZoomChange?: (zoom: number) => void;
}

interface Point {
  x: number;
  y: number;
}

export default function CanvasWorkspace(props: CanvasWorkspaceProps): ReactElement {
  const {
    prepared,
    mask,
    tool,
    showMask,
    viewMode,
    highlightColor,
    yarnPalette,
    colorMap,
    contourPaths,
    contourThicknessPx,
    contourInverted,
    isMirrored,
    complexityReport,
    guides = null,
    onGuidesChange,
    rugBox = null,
    fileName,
    error,
    onFile,
    onOpenFile,
    onWandClick,
    onEyedropperClick,
    eyedropperMode = 'add',
    onEyedropperModeChange,
    onCloseEyedropper,
    onViewModeChange,
    onToggleMask,
    onToggleMirrored,
    onEnterProjectorMode,
    vectorDoc = null,
    contourVectorDoc = null,
    palette = null,
    hideToolbar = false,
    zoomRequest = null,
    fitRequestNonce = 0,
    onZoomChange,
  } = props;

  const containerRef = useRef<HTMLDivElement | null>(null);
  const baseCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const guidesCanvasRef = useRef<HTMLCanvasElement | null>(null);
  /** Временный буфер подсветки карты сложности (переиспользуется). */
  const scratchCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const dragRef = useRef<{ pointerId: number; lastX: number; lastY: number } | null>(null);
  const fileHandlerRef = useRef(onFile);
  fileHandlerRef.current = onFile;

  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<Point>({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const [spacePressed, setSpacePressed] = useState(false);
  const [dropActive, setDropActive] = useState(false);
  const [hover, setHover] = useState<Point | null>(null);
  /* Плавающее HUD пипетки: режим добавления/удаления, цвет под курсором. */
  const [eyedropperHUD, setEyedropperHUD] = useState<EyedropperHUDState>({
    mode: 'add',
    hex: null,
    rgb: null,
  });
  /* Меню «Слои / Разметка» (раскрывающееся поверх любого режима). */
  const [layersMenuOpen, setLayersMenuOpen] = useState(false);
  /* Слои карты сложности: выключены по умолчанию, живут только в нарисовке. */
  const [showThinLines, setShowThinLines] = useState(false);
  const [showSmallDetails, setShowSmallDetails] = useState(false);
  /* Шторка режима «Сравнение»: положение в % ширины изображения. */
  const [splitPct, setSplitPct] = useState(50);
  const splitDragRef = useRef(false);
  const splitCanvasRef = useRef<HTMLCanvasElement | null>(null);

  /* ------------------------- Отрисовка canvas ------------------------- */

  /* Основной слой: режимы просмотра холста.
     - «Оригинал» / «Цвета пряжи»: composeRugPixels — пиксели с rugMask === 0
       получают alpha = 0, удалённый фон показывает шахматную подложку;
     - «Контуры»: сплошной фон (белый или чёрный) + векторные полилинии;
     - «Карта сложности»: приглушённый эскиз + яркие проблемные зоны. */
  /* Растровые режимы: «Оригинал», «Цвета пряжи», «Карта сложности».
     Режим «Контуры» рисуется отдельным эффектом векторными штрихами. */
  useEffect(() => {
    const canvas = baseCanvasRef.current;
    if (!canvas || !prepared || viewMode === 'contours') {
      return;
    }
    const context = canvas.getContext('2d');
    if (!context) {
      return;
    }
    const width = prepared.width;
    const height = prepared.height;
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    context.setTransform(1, 0, 0, 1, 0, 0);
    const output = context.createImageData(width, height);

    if (viewMode === 'complexity') {
      output.data.set(
        composeComplexityPixels({
          source: prepared.imageData.data,
          width,
          height,
          mask,
          thinLineMask: complexityReport ? complexityReport.thinLineMask : null,
          smallIslandMask: complexityReport ? complexityReport.smallIslandMask : null,
          showThinLines,
          showSmallDetails,
        }),
      );
    } else {
      output.data.set(
        composeRugPixels({
          source: prepared.imageData.data,
          width,
          height,
          mask,
          viewMode,
          colorMap,
          palette: yarnPalette,
          highlightColor,
        }),
      );
    }

    context.putImageData(output, 0, 0);
  }, [
    prepared,
    mask,
    viewMode,
    colorMap,
    yarnPalette,
    highlightColor,
    complexityReport,
    showThinLines,
    showSmallDetails,
  ]);

  /* Режим «Цвета пряжи»: при наличии vectorDoc заполняем слои вектором
     через Path2D с кривыми Bezier вместо растровой квантизации. Каждый слой
     заливается своим цветом; при наведении на цвет в палитре невыбранные
     слои приглушаются. Заливки дублируются обводкой 0.6 px того же цвета —
     субпиксельные просветы между смежными областями (стыки в режимах
     cutout и stacking) не просвечивают фоном. */
  useEffect(() => {
    const isSplit = viewMode === 'split';
    const canvas = isSplit ? splitCanvasRef.current : baseCanvasRef.current;
    if (!canvas || !prepared || (viewMode !== 'yarn' && !isSplit) || !vectorDoc) {
      return;
    }
    const context = canvas.getContext('2d');
    if (!context) {
      return;
    }
    const dpr = window.devicePixelRatio || 1;
    const scale = vectorRenderScale(prepared.width, prepared.height, zoom, dpr);
    const width = Math.max(1, Math.round(prepared.width * scale));
    const height = Math.max(1, Math.round(prepared.height * scale));
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    context.setTransform(width / prepared.width, 0, 0, height / prepared.height, 0, 0);

    // Фон: прозрачный (шахматная подложка видна через CSS).
    context.clearRect(0, 0, prepared.width, prepared.height);

    const highlightIdx = highlightColor !== null ? highlightColor : -1;
    const isDimmed = (idx: number) => highlightIdx >= 0 && idx !== highlightIdx;

    for (const layer of vectorDoc.layers) {
      const layerIdx = layer.id ? parseInt(layer.id.split('-').pop() ?? '0', 10) : -1;
      renderVectorLayer(context, layer, {
        fillColor: layer.color,
        strokeColor: undefined,
        seamWidth: 0.6,
        // dim перекрывает opacity (0.25), поэтому гасим через opacity сами.
        opacity: isDimmed(layerIdx) ? HIGHLIGHT_DIM_OPACITY : 1,
        dim: false,
      });
      // Яркий контрастный контур выбранного цвета поверх заливки.
      if (layerIdx === highlightIdx) {
        renderVectorLayer(context, layer, {
          fillColor: 'none',
          strokeColor: HIGHLIGHT_STROKE,
          strokeWidth: 2 / zoom,
          forceStrokeWidth: true,
          opacity: 1,
        });
      }
    }
  }, [
    prepared,
    viewMode,
    vectorDoc,
    zoom,
    highlightColor,
  ]);

  /* Режим «Контуры»: векторные контуры рисуются через Path2D с кривыми
     Bezier — приоритет у единого контурного документа `contourVectorDoc`
     (одна цепь на границу, без двойных линий), fallback — `vectorDoc`,
     затем полилинии ContourPath. Буфер холста создаётся с разрешением
     экрана × текущий зум, поэтому линии остаются гладкими на любом
     увеличении. */
  const activeContourDoc = contourVectorDoc ?? vectorDoc;
  useEffect(() => {
    const canvas = baseCanvasRef.current;
    if (!canvas || !prepared || viewMode !== 'contours') {
      return;
    }
    const context = canvas.getContext('2d');
    if (!context) {
      return;
    }
    const dpr = window.devicePixelRatio || 1;
    const scale = vectorRenderScale(prepared.width, prepared.height, zoom, dpr);
    const width = Math.max(1, Math.round(prepared.width * scale));
    const height = Math.max(1, Math.round(prepared.height * scale));
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    context.setTransform(width / prepared.width, 0, 0, height / prepared.height, 0, 0);

    // Фон: белый, либо чёрный при инверсии (режим проектора).
    context.fillStyle = contourInverted ? '#000000' : '#ffffff';
    context.fillRect(0, 0, prepared.width, prepared.height);

    if (activeContourDoc) {
      // Рисуем слои контурного документа через Path2D (кривые Bezier).
      const highlightIdx = highlightColor !== null ? highlightColor : -1;
      const isDimmed = (idx: number) => highlightIdx >= 0 && idx !== highlightIdx;

      for (const layer of activeContourDoc.layers) {
        const dimmed = isDimmed(layer.id ? parseInt(layer.id.split('-').pop() ?? '0', 10) : -1);
        renderVectorLayer(context, layer, {
          // Только линии контуров: без цветной заливки поверх белого листа.
          fillColor: 'none',
          strokeColor: contourInverted ? '#ffffff' : '#111827',
          strokeWidth: contourThicknessPx,
          // Ползунок толщины задаёт единую толщину: авто-шов и тонкие
          // штрихи пути не должны её перекрывать.
          forceStrokeWidth: true,
          opacity: dimmed ? HIGHLIGHT_DIM_OPACITY : 1,
          dim: false,
        });
      }
    } else {
      // Fallback: полилинии ContourPath.
      drawContourPaths({
        ctx: context,
        paths: contourPaths ?? [],
        width: prepared.width,
        height: prepared.height,
        thicknessPx: contourThicknessPx,
        inverted: contourInverted,
      });
    }
  }, [
    prepared,
    viewMode,
    contourPaths,
    contourThicknessPx,
    contourInverted,
    zoom,
    activeContourDoc,
    highlightColor,
  ]);

  useEffect(() => {
    const canvas = overlayCanvasRef.current;
    if (!canvas) {
      return;
    }
    const context = canvas.getContext('2d');
    if (!context) {
      return;
    }
    context.clearRect(0, 0, canvas.width, canvas.height);
    if (!showMask || !mask || mask.length !== canvas.width * canvas.height) {
      return;
    }
    const overlay = context.createImageData(canvas.width, canvas.height);
    const data = overlay.data;
    for (let p = 0; p < mask.length; p++) {
      if (mask[p] === 1) {
        const i = p * 4;
        data[i] = 56;
        data[i + 1] = 189;
        data[i + 2] = 248;
        data[i + 3] = 110;
      }
    }
    context.putImageData(overlay, 0, 0);
  }, [mask, showMask, prepared]);

  /* Слой разметки: карта сложности поверх любого режима + векторная
     геометрия (сетка в см, крест, круги, наклонные) с учётом зума.
     Буфер создаётся с разрешением экрана × зум — линии чёткие всегда. */
  useEffect(() => {
    const canvas = guidesCanvasRef.current;
    if (!canvas || !prepared) {
      return;
    }
    const context = canvas.getContext('2d');
    if (!context) {
      return;
    }
    const dpr = window.devicePixelRatio || 1;
    const scale = contourRenderScale(prepared.width, prepared.height, zoom, dpr);
    const width = Math.max(1, Math.round(prepared.width * scale));
    const height = Math.max(1, Math.round(prepared.height * scale));
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    const bufferScaleX = width / prepared.width;
    const bufferScaleY = height / prepared.height;
    context.setTransform(bufferScaleX, 0, 0, bufferScaleY, 0, 0);
    context.clearRect(0, 0, prepared.width, prepared.height);

    /* 1) Подсветка проблемных зон (тонкие линии / мелкие детали). */
    const total = prepared.width * prepared.height;
    if (
      viewMode !== 'complexity' &&
      complexityReport !== null &&
      (showThinLines || showSmallDetails)
    ) {
      let scratch = scratchCanvasRef.current;
      if (!scratch) {
        scratch = document.createElement('canvas');
        scratchCanvasRef.current = scratch;
      }
      if (scratch.width !== prepared.width || scratch.height !== prepared.height) {
        scratch.width = prepared.width;
        scratch.height = prepared.height;
      }
      const scratchContext = scratch.getContext('2d');
      if (scratchContext) {
        const image = scratchContext.createImageData(prepared.width, prepared.height);
        const data = image.data;
        const thin = showThinLines ? complexityReport.thinLineMask : null;
        const small = showSmallDetails ? complexityReport.smallIslandMask : null;
        const thinOk = thin !== null && thin.length === total;
        const smallOk = small !== null && small.length === total;
        for (let p = 0; p < total; p++) {
          if (mask !== null && mask[p] !== 1) continue;
          const i = p * 4;
          if (thinOk && thin !== null && thin[p] === 1) {
            data[i] = 244;
            data[i + 1] = 63;
            data[i + 2] = 94;
            data[i + 3] = 170;
          } else if (smallOk && small !== null && small[p] === 1) {
            data[i] = 251;
            data[i + 1] = 146;
            data[i + 2] = 60;
            data[i + 3] = 170;
          } else {
            data[i + 3] = 0;
          }
        }
        scratchContext.putImageData(image, 0, 0);
        context.drawImage(scratch, 0, 0);
      }
    }

    /* 2) Векторная разметка поверх. */
    if (guides && rugBox) {
      const geometry = buildGuideGeometry(guides, rugBox);
      if (geometry.lines.length > 0 || geometry.circles.length > 0) {
        drawGuideGeometry({
          ctx: context,
          geometry,
          color: guides.color,
          opacity: guides.opacity,
          /* Толщина/шрифт задаются в единицах экрана и переводятся
             в координаты изображения — линии всегда ~1.5 device px. */
          lineWidth: 1.5 / Math.max(bufferScaleX, 1e-6),
          fontSize: 11 / Math.max(bufferScaleX, 1e-6),
        });
      }
    }
  }, [
    prepared,
    mask,
    viewMode,
    zoom,
    guides,
    rugBox,
    showThinLines,
    showSmallDetails,
    complexityReport,
  ]);

  /* ---------------------------- Зум / панорама --------------------------- */

  const fitToScreen = (): void => {
    const container = containerRef.current;
    if (!container || !prepared) {
      return;
    }
    const rect = container.getBoundingClientRect();
    const next = Math.min(
      (rect.width * 0.92) / prepared.width,
      (rect.height * 0.92) / prepared.height,
    );
    setZoom(clamp(next, MIN_ZOOM, MAX_ZOOM));
    setPan({ x: 0, y: 0 });
  };

  useEffect(() => {
    if (prepared) {
      fitToScreen();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prepared]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) {
      return;
    }
    const handleWheel = (event: WheelEvent): void => {
      event.preventDefault();
      if (!prepared) {
        return;
      }
      const rect = container.getBoundingClientRect();
      const sx = event.clientX - rect.left - rect.width / 2;
      const sy = event.clientY - rect.top - rect.height / 2;
      const factor = clamp(Math.exp(-event.deltaY * 0.0016), 0.25, 4);
      const nextZoom = clamp(zoom * factor, MIN_ZOOM, MAX_ZOOM);
      const cx = (sx - pan.x) / zoom;
      const cy = (sy - pan.y) / zoom;
      setZoom(nextZoom);
      setPan({ x: sx - cx * nextZoom, y: sy - cy * nextZoom });
    };
    container.addEventListener('wheel', handleWheel, { passive: false });
    return () => container.removeEventListener('wheel', handleWheel);
  }, [zoom, pan, prepared]);

  const zoomBy = (factor: number): void => {
    setZoom((current) => clamp(current * factor, MIN_ZOOM, MAX_ZOOM));
  };

  /* Внешнее управление масштабом (для встраивания без верхней панели). */
  const onZoomChangeRef = useRef(onZoomChange);
  onZoomChangeRef.current = onZoomChange;

  useEffect(() => {
    onZoomChangeRef.current?.(zoom);
  }, [zoom]);

  useEffect(() => {
    if (!zoomRequest) return;
    setZoom(clamp(zoomRequest.zoom, MIN_ZOOM, MAX_ZOOM));
  }, [zoomRequest]);

  useEffect(() => {
    if (!fitRequestNonce) return;
    fitToScreen();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitRequestNonce]);

  /* ----------------------------- Клавиатура ----------------------------- */

  useEffect(() => {
    const isEditable = (target: EventTarget | null): boolean => {
      if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
        return true;
      }
      if (target instanceof HTMLSelectElement) {
        return true;
      }
      return target instanceof HTMLElement && target.isContentEditable;
    };

    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.code !== 'Space' || isEditable(event.target)) {
        return;
      }
      event.preventDefault();
      setSpacePressed(true);
    };
    const handleKeyUp = (event: KeyboardEvent): void => {
      if (event.code === 'Space') {
        setSpacePressed(false);
      }
    };
    const handleBlur = (): void => setSpacePressed(false);

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    window.addEventListener('blur', handleBlur);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('blur', handleBlur);
    };
  }, []);

  /* ------------------------------ Вставка ------------------------------- */

  useEffect(() => {
    const handlePaste = (event: ClipboardEvent): void => {
      const items = event.clipboardData?.items;
      if (!items) {
        return;
      }
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (item.kind === 'file' && item.type.startsWith('image/')) {
          const file = item.getAsFile();
          if (file) {
            event.preventDefault();
            fileHandlerRef.current(file);
          }
          return;
        }
      }
    };
    window.addEventListener('paste', handlePaste);
    return () => window.removeEventListener('paste', handlePaste);
  }, []);

  /* --------------------------- Указатель / drag -------------------------- */

  const screenToImage = (clientX: number, clientY: number): Point | null => {
    const container = containerRef.current;
    if (!container || !prepared) {
      return null;
    }
    const rect = container.getBoundingClientRect();
    let sx = clientX - rect.left - rect.width / 2;
    const sy = clientY - rect.top - rect.height / 2;
    if (isMirrored) sx = -sx;
    const imageX = Math.floor(prepared.width / 2 + (sx - pan.x) / zoom);
    const imageY = Math.floor(prepared.height / 2 + (sy - pan.y) / zoom);
    if (imageX < 0 || imageY < 0 || imageX >= prepared.width || imageY >= prepared.height) {
      return null;
    }
    return { x: imageX, y: imageY };
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (!prepared) {
      return;
    }
    if (event.button === 1) {
      event.preventDefault();
    }
    const isPan =
      event.button === 1 || (event.button === 0 && (tool === 'hand' || spacePressed));
    if (isPan) {
      dragRef.current = {
        pointerId: event.pointerId,
        lastX: event.clientX,
        lastY: event.clientY,
      };
      setDragging(true);
      event.currentTarget.setPointerCapture(event.pointerId);
      return;
    }
    if (event.button === 0 && tool === 'wand') {
      const point = screenToImage(event.clientX, event.clientY);
      if (point) {
        onWandClick(point.x, point.y);
      }
      return;
    }
    if (event.button === 0 && tool === 'eyedropper') {
      const point = screenToImage(event.clientX, event.clientY);
      if (point) {
        // Alt + клик временно переключает в режим удаления.
        const removeMode = event.altKey || eyedropperMode === 'remove';
        onEyedropperClick(point.x, point.y, removeMode);
      }
    }
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const drag = dragRef.current;
    if (drag && drag.pointerId === event.pointerId) {
      let dx = event.clientX - drag.lastX;
      const dy = event.clientY - drag.lastY;
      if (isMirrored) dx = -dx;
      drag.lastX = event.clientX;
      drag.lastY = event.clientY;
      setPan((current) => ({ x: current.x + dx, y: current.y + dy }));
      return;
    }
    if ((tool === 'wand' || tool === 'eyedropper') && prepared) {
      setHover(screenToImage(event.clientX, event.clientY));
      // Обновляем HUD пипетки: цвет пикселя под курсором с оригинала.
      if (tool === 'eyedropper') {
        const pt = screenToImage(event.clientX, event.clientY);
        if (pt) {
          const idx = pt.y * prepared.width + pt.x;
          const off = idx * 4;
          const data = prepared.imageData.data;
          const hex = `#${[data[off], data[off + 1], data[off + 2]]
            .map((v) => v.toString(16).padStart(2, '0'))
            .join('')
            .toUpperCase()}`;
          setEyedropperHUD((prev) => ({
            ...prev,
            hex,
            rgb: { r: data[off], g: data[off + 1], b: data[off + 2] },
          }));
        } else {
          setEyedropperHUD((prev) => ({ ...prev, hex: null, rgb: null }));
        }
      }
    } else {
      setHover(null);
      if (tool !== 'eyedropper') {
        setEyedropperHUD((prev) => ({ ...prev, hex: null, rgb: null }));
      }
    }
  };

  const endDrag = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const drag = dragRef.current;
    if (drag && drag.pointerId === event.pointerId) {
      dragRef.current = null;
      setDragging(false);
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    }
  };

  /* ----------------------- Открытие файла кликом ------------------------ */

  /** Одиночный клик открывает файл только пока полотно пустое. */
  const handleCanvasClick = (): void => {
    if (!prepared) {
      onOpenFile();
    }
  };

  /**
   * Двойной клик по полотну:
   *  - эскиз не загружен — открытие файла (то же, что одиночный клик);
   *  - активна «Рука» — всегда открытие нового эскиза;
   *  - иначе — только когда клик пришёлся за пределами рисунка.
   *    Клик по самому рисунку палочкой/пипеткой файл не открывает.
   */
  const handleCanvasDoubleClick = (event: ReactMouseEvent<HTMLDivElement>): void => {
    if (!prepared || tool === 'hand') {
      onOpenFile();
      return;
    }
    if (screenToImage(event.clientX, event.clientY) === null) {
      onOpenFile();
    }
  };

  /* ------------------------------ Курсор --------------------------------- */

  const cursor = dropActive
    ? 'copy'
    : dragging || spacePressed
      ? 'grabbing'
      : tool === 'hand'
        ? 'grab'
        : tool === 'wand' || tool === 'eyedropper'
          ? 'crosshair'
          : 'default';

  const hasImage = prepared !== null;

  /* -------------------- Меню «Слои / Разметка» ---------------------- */

  /** Обновляет настройки разметки (патчем поверх текущих). */
  const updateGuides = (patch: Partial<GuideSettings>): void => {
    if (!onGuidesChange) return;
    const current = guides ?? createDefaultGuideSettings();
    onGuidesChange({ ...current, ...patch });
  };

  /** Шаг сетки отличается от стандартных 5/10/15/20 см. */
  const gridStepIsCustom = guides !== null && !GUIDE_GRID_STEPS_CM.includes(guides.gridStepCm);

  /* -------------------- Режим «Сравнение» (split) ----------------------- */

  /* Экранные размеры изображения и позиция шторки: считаются в координатах
     контейнера (поверх зеркального wrapper, чтобы подписи не зеркалились). */
  const splitScreenW = prepared ? prepared.width * zoom : 0;
  const splitScreenH = prepared ? prepared.height * zoom : 0;
  const splitDividerLeft = `calc(50% + ${pan.x}px + ${((splitPct - 50) / 100) * splitScreenW}px)`;
  const splitPlaqueTop = `calc(50% + ${pan.y}px - ${splitScreenH / 2}px + 8px)`;

  /** Начало перетаскивания шторки: захватывает указатель на элементе. */
  const beginSplitDrag = (event: ReactPointerEvent<HTMLDivElement>): void => {
    event.preventDefault();
    event.stopPropagation();
    splitDragRef.current = true;
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  /** Перетаскивание шторки: % изображения по клиентской координате X. */
  const moveSplitDrag = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (!splitDragRef.current || !prepared || splitScreenW <= 0) return;
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const imageLeft = rect.left + rect.width / 2 + pan.x - splitScreenW / 2;
    const pct = ((event.clientX - imageLeft) / splitScreenW) * 100;
    setSplitPct(clamp(pct, SPLIT_MIN_PCT, SPLIT_MAX_PCT));
  };

  /** Окончание перетаскивания шторки: освобождает указатель. */
  const endSplitDrag = (event: ReactPointerEvent<HTMLDivElement>): void => {
    splitDragRef.current = false;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  /* ------------------------------- Разметка ------------------------------ */

  const section = (
    <section
      className="relative min-w-0 flex-1 overflow-hidden bg-[#0a0e13]"
      onDragOver={(event) => {
        event.preventDefault();
        event.dataTransfer.dropEffect = 'copy';
        if (!dropActive) setDropActive(true);
      }}
      onDragLeave={(event) => {
        const related = event.relatedTarget;
        if (related instanceof Node && event.currentTarget.contains(related)) {
          return;
        }
        setDropActive(false);
      }}
      onDrop={(event) => {
        event.preventDefault();
        setDropActive(false);
        const file = event.dataTransfer.files[0];
        if (file) onFile(file);
      }}
    >
      <div className="absolute inset-0" style={GRID_BACKGROUND} />

      {/* Рабочая область холста */}
      <div
        ref={containerRef}
        className="absolute inset-0 touch-none"
        style={{ cursor }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onPointerLeave={() => setHover(null)}
        onClick={handleCanvasClick}
        onDoubleClick={handleCanvasDoubleClick}
        onMouseDown={(event) => {
          if (event.button === 1) {
            event.preventDefault();
          }
        }}
      >
        {hasImage && prepared ? (
          <div
            className="absolute left-1/2 top-1/2"
            style={{
              transform: `translate(calc(-50% + ${pan.x}px), calc(-50% + ${pan.y}px))`,
            }}
          >
            <div
              className="relative"
              style={{
                width: prepared.width,
                height: prepared.height,
                transform: `scale(${zoom}) scaleX(${isMirrored ? -1 : 1})`,
                transformOrigin: 'center center',
                boxShadow: '0 24px 70px rgba(0,0,0,0.55)',
              }}
            >
              <div className="absolute inset-0" style={CHECKERBOARD} />
              <canvas
                ref={baseCanvasRef}
                width={prepared.width}
                height={prepared.height}
                className="absolute inset-0 h-full w-full"
              />
              {/* Правая часть «Сравнения»: цвета пряжи вектором, обрезанные
                  шторкой (с учётом зеркала — шторка всегда слева направо). */}
              {viewMode === 'split' ? (
                <canvas
                  ref={splitCanvasRef}
                  width={prepared.width}
                  height={prepared.height}
                  className="absolute inset-0 h-full w-full"
                  style={{
                    clipPath: isMirrored
                      ? `inset(0 ${splitPct}% 0 0)`
                      : `inset(0 0 0 ${splitPct}%)`,
                  }}
                />
              ) : null}
              {showMask ? (
                <canvas
                  ref={overlayCanvasRef}
                  width={prepared.width}
                  height={prepared.height}
                  className="absolute inset-0 h-full w-full"
                />
              ) : null}
              <canvas
                ref={guidesCanvasRef}
                width={prepared.width}
                height={prepared.height}
                className="pointer-events-none absolute inset-0 h-full w-full"
              />
              <div className="pointer-events-none absolute inset-0 ring-1 ring-inset ring-white/10" />
            </div>
          </div>
        ) : (
          <div className="flex h-full items-center justify-center p-6">
            <div className="w-full max-w-md rounded-2xl border-2 border-dashed border-slate-700 bg-slate-900/40 px-8 py-12 text-center transition-colors">
              <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-xl bg-slate-800/80 text-slate-400 ring-1 ring-slate-700">
                <FileImage className="h-7 w-7" />
              </div>
              <p className="text-sm font-medium text-slate-200">
                Перетащите эскиз PNG, JPG, WebP или SVG
              </p>
              <p className="mt-1.5 text-xs text-slate-500">
                кликните по полотну или нажмите «Загрузить эскиз», либо вставьте картинку из
                буфера (Ctrl+V)
              </p>
              <div className="mt-5 flex items-center justify-center gap-2 text-[11px] text-slate-600">
                <span className="rounded border border-slate-800 px-1.5 py-0.5">PNG</span>
                <span className="rounded border border-slate-800 px-1.5 py-0.5">JPG</span>
                <span className="rounded border border-slate-800 px-1.5 py-0.5">WebP</span>
                <span className="rounded border border-slate-800 px-1.5 py-0.5">SVG</span>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Шторка «Сравнение»: разделитель и плашки в экранных координатах
          поверх зеркального wrapper (текст не зеркалится). */}
      {hasImage && prepared && viewMode === 'split' ? (
        <div className="pointer-events-none absolute inset-0 z-10">
          <div
            className="pointer-events-auto absolute inset-y-0 -ml-3 w-6 cursor-col-resize touch-none"
            style={{ left: splitDividerLeft }}
            onPointerDown={beginSplitDrag}
            onPointerMove={moveSplitDrag}
            onPointerUp={endSplitDrag}
            onPointerCancel={endSplitDrag}
            title="Перетащите шторку для сравнения"
          >
            <div className="absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-white/80 shadow-[0_0_6px_rgba(0,0,0,0.85)]" />
            <div className="absolute left-1/2 top-1/2 flex h-7 w-7 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border border-white/70 bg-slate-900/90 text-slate-200 shadow-lg">
              <Columns2 className="h-3.5 w-3.5" />
            </div>
          </div>
          <div
            className="absolute rounded bg-slate-900/85 px-2 py-0.5 text-[10px] font-medium text-slate-300 ring-1 ring-white/10"
            style={{
              top: splitPlaqueTop,
              left: splitDividerLeft,
              transform: 'translate(calc(-100% - 10px), 0)',
            }}
          >
            Оригинал
          </div>
          <div
            className="absolute rounded bg-slate-900/85 px-2 py-0.5 text-[10px] font-medium text-sky-300 ring-1 ring-white/10"
            style={{ top: splitPlaqueTop, left: splitDividerLeft, marginLeft: 10 }}
          >
            Вектор
          </div>
        </div>
      ) : null}

      {/* Единая верхняя панель инструментов без наложений */}
      {hideToolbar ? null : (
        <div className="pointer-events-none absolute inset-x-3 top-3 z-20 flex flex-wrap items-center justify-between gap-2">
        <div className="pointer-events-auto order-1 max-w-[220px] truncate rounded-md border border-slate-800 bg-slate-900/90 px-2.5 py-1.5 text-[11px] text-slate-400">
          {hasImage && prepared && fileName
            ? `${fileName} · ${prepared.originalWidth}×${prepared.originalHeight} px`
            : 'Холст пуст'}
        </div>
        <div className="pointer-events-auto order-3 flex flex-wrap items-center gap-1 rounded-lg border border-slate-800 bg-slate-900/90 p-1">
        <button
          type="button"
          className="rounded p-1 text-slate-400 transition-colors hover:bg-slate-800 hover:text-slate-200 disabled:opacity-40"
          onClick={() => zoomBy(1 / 1.25)}
          disabled={!hasImage}
          title="Отдалить"
        >
          <ZoomOut className="h-4 w-4" />
        </button>
        <span className="w-11 text-center text-[11px] tabular-nums text-slate-400">
          {Math.round(zoom * 100)} %
        </span>
        <button
          type="button"
          className="rounded p-1 text-slate-400 transition-colors hover:bg-slate-800 hover:text-slate-200 disabled:opacity-40"
          onClick={() => zoomBy(1.25)}
          disabled={!hasImage}
          title="Приблизить"
        >
          <ZoomIn className="h-4 w-4" />
        </button>
        <div className="mx-0.5 h-5 w-px bg-slate-800" />
        <button
          type="button"
          className="rounded p-1 text-slate-400 transition-colors hover:bg-slate-800 hover:text-slate-200 disabled:opacity-40"
          onClick={fitToScreen}
          disabled={!hasImage}
          title="Вписать в экран"
        >
          <Maximize2 className="h-4 w-4" />
        </button>
        <div className="mx-0.5 h-5 w-px bg-slate-800" />
        <button
          type="button"
          className={`flex items-center gap-2 rounded px-2 py-1 text-[11px] transition-colors disabled:opacity-40 ${
            isMirrored ? 'bg-indigo-500/20 text-indigo-300' : 'text-slate-400 hover:bg-slate-800'
          }`}
          onClick={onToggleMirrored}
          disabled={!hasImage}
          title="Отзеркалить (горизонтально)"
        >
          <RefreshCcw className={`h-3.5 w-3.5 ${isMirrored ? 'scale-x-[-1]' : ''}`} />
          Зеркало
        </button>
        <div className="mx-0.5 h-5 w-px bg-slate-800" />
        <button
          type="button"
          onClick={onEnterProjectorMode}
          disabled={!hasImage}
          title="Режим проектора (полноэкранный)"
          className="flex items-center gap-2 rounded px-2 py-1 text-[11px] text-slate-400 transition-colors hover:bg-slate-800 hover:text-slate-200 disabled:opacity-40"
        >
          <Monitor className="h-3.5 w-3.5" />
          Проектор
        </button>
        <div className="mx-0.5 h-5 w-px bg-slate-800" />
        <button
          type="button"
          role="switch"
          aria-checked={showMask}
          onClick={onToggleMask}
          disabled={!hasImage}
          title="Подсветить маску ковра"
          className={`flex items-center gap-2 rounded px-2 py-1 text-[11px] transition-colors disabled:opacity-40 ${
            showMask ? 'bg-indigo-500/20 text-indigo-300' : 'text-slate-400 hover:bg-slate-800'
          }`}
        >
          <Layers className="h-3.5 w-3.5" />
          <span
            className={`relative h-3.5 w-6 rounded-full transition-colors ${
              showMask ? 'bg-indigo-500' : 'bg-slate-700'
            }`}
          >
            <span
              className={`absolute top-0.5 h-2.5 w-2.5 rounded-full bg-white transition-all ${
                showMask ? 'left-3' : 'left-0.5'
              }`}
            />
          </span>
          Подсветить маску
        </button>
        </div>
        {hasImage ? (
        <div className="pointer-events-auto order-2 flex flex-wrap items-center gap-1 rounded-lg border border-slate-800 bg-slate-900/90 p-1">
          {VIEW_MODES.map((mode) => {
            const active = viewMode === mode.key;
            return (
              <button
                key={mode.key}
                type="button"
                className={`flex items-center gap-1.5 rounded px-2.5 py-1 text-[11px] transition-colors ${
                  active
                    ? 'bg-indigo-500/20 text-indigo-300'
                    : 'text-slate-400 hover:bg-slate-800 hover:text-slate-200'
                }`}
                onClick={() => onViewModeChange(mode.key)}
                title={mode.hint}
              >
                <mode.icon className="h-3.5 w-3.5" />
                {mode.label}
              </button>
            );
          })}
          <div className="mx-0.5 h-5 w-px bg-slate-700" />
          <button
            type="button"
            className={`flex items-center gap-1.5 rounded px-2.5 py-1 text-[11px] transition-colors ${
              layersMenuOpen
                ? 'bg-indigo-500/20 text-indigo-300'
                : 'text-slate-400 hover:bg-slate-800 hover:text-slate-200'
            }`}
            onClick={() => setLayersMenuOpen((value) => !value)}
            title="Вспомогательные слои и разметка поверх любого режима"
          >
            <Ruler className="h-3.5 w-3.5" />
            Слои / Разметка
          </button>
        </div>
        ) : null}
        </div>
      )}

      {/* Меню «Слои / Разметка»: слои выключены по умолчанию и комбинируются */}
      {!hideToolbar && hasImage && layersMenuOpen ? (
        <>
          <div
            className="fixed inset-0 z-30"
            onClick={() => setLayersMenuOpen(false)}
            aria-hidden="true"
          />
          <div className="absolute left-1/2 top-24 z-40 w-[19rem] -translate-x-1/2 rounded-lg border border-slate-700 bg-[#0e131a] p-3 shadow-2xl">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-[9px] font-semibold uppercase tracking-wider text-slate-500">
                Слои и разметка
              </span>
              <span className="text-[9px] text-slate-600">поверх любого режима</span>
            </div>

            {/* 1) Сетка в сантиметрах */}
            <label className="flex cursor-pointer items-center gap-2 py-0.5 text-slate-300">
              <input
                type="checkbox"
                className="h-3.5 w-3.5 shrink-0 accent-indigo-500"
                checked={guides?.gridEnabled ?? false}
                disabled={!guides}
                onChange={(event) => updateGuides({ gridEnabled: event.target.checked })}
              />
              Квадратная сетка (см)
            </label>
            {guides?.gridEnabled ? (
              <div className="mb-1 flex items-center gap-2 pl-5 text-slate-400">
                <span>Шаг:</span>
                <select
                  className="rounded border border-slate-700 bg-[#0b1119] px-1.5 py-1 text-[11px] text-slate-300 outline-none focus:border-indigo-500"
                  value={gridStepIsCustom ? 'custom' : String(guides.gridStepCm)}
                  onChange={(event) => {
                    if (event.target.value === 'custom') {
                      updateGuides({ gridStepCm: 13 });
                    } else {
                      updateGuides({ gridStepCm: Number(event.target.value) });
                    }
                  }}
                  title="Шаг сетки, см"
                >
                  {GUIDE_GRID_STEPS_CM.map((step) => (
                    <option key={step} value={step}>
                      {step} см
                    </option>
                  ))}
                  <option value="custom">свой…</option>
                </select>
                {gridStepIsCustom ? (
                  <input
                    type="number"
                    min={1}
                    max={500}
                    className="w-16 rounded border border-slate-700 bg-[#0b1119] px-1.5 py-1 text-[11px] text-slate-300 outline-none focus:border-indigo-500"
                    value={guides.gridStepCm}
                    onChange={(event) =>
                      updateGuides({
                        gridStepCm: clamp(Number(event.target.value), 1, 500),
                      })
                    }
                    title="Свой шаг сетки, см"
                  />
                ) : null}
              </div>
            ) : null}

            {/* 2) Центральный крест и диагонали */}
            <label className="flex cursor-pointer items-center gap-2 py-0.5 text-slate-300">
              <input
                type="checkbox"
                className="h-3.5 w-3.5 shrink-0 accent-indigo-500"
                checked={guides?.crossEnabled ?? false}
                disabled={!guides}
                onChange={(event) => updateGuides({ crossEnabled: event.target.checked })}
              />
              Центральный крест и диагонали
            </label>

            {/* 3) Концентрические круги */}
            <label className="flex cursor-pointer items-center gap-2 py-0.5 text-slate-300">
              <input
                type="checkbox"
                className="h-3.5 w-3.5 shrink-0 accent-indigo-500"
                checked={guides?.circlesEnabled ?? false}
                disabled={!guides}
                onChange={(event) => updateGuides({ circlesEnabled: event.target.checked })}
              />
              Концентрические круги
            </label>
            {guides?.circlesEnabled ? (
              <div className="mb-1 flex items-center gap-2 pl-5 text-slate-400">
                <span>Шаг:</span>
                <input
                  type="number"
                  min={1}
                  max={500}
                  className="w-16 rounded border border-slate-700 bg-[#0b1119] px-1.5 py-1 text-[11px] text-slate-300 outline-none focus:border-indigo-500"
                  value={guides.circleStepCm}
                  onChange={(event) =>
                    updateGuides({ circleStepCm: clamp(Number(event.target.value), 1, 500) })
                  }
                  title="Шаг окружностей, см"
                />
                <span>см</span>
              </div>
            ) : null}

            {/* 4) Наклонные направляющие */}
            <label className="flex cursor-pointer items-center gap-2 py-0.5 text-slate-300">
              <input
                type="checkbox"
                className="h-3.5 w-3.5 shrink-0 accent-indigo-500"
                checked={guides?.angledEnabled ?? false}
                disabled={!guides}
                onChange={(event) => updateGuides({ angledEnabled: event.target.checked })}
              />
              Наклонные направляющие
            </label>
            {guides?.angledEnabled ? (
              <div className="mb-1 flex flex-col gap-1 pl-5 text-slate-400">
                <div className="flex items-center gap-2">
                  <span className="w-9">Угол:</span>
                  <input
                    type="range"
                    min={0}
                    max={180}
                    step={1}
                    className="flex-1 accent-indigo-500"
                    value={Math.round(guides.angleDeg)}
                    onChange={(event) =>
                      updateGuides({ angleDeg: Number(event.target.value) })
                    }
                  />
                  <span className="w-9 text-right tabular-nums text-slate-300">
                    {Math.round(guides.angleDeg)}°
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="w-9">Шаг:</span>
                  <input
                    type="number"
                    min={1}
                    max={500}
                    className="w-16 rounded border border-slate-700 bg-[#0b1119] px-1.5 py-1 text-[11px] text-slate-300 outline-none focus:border-indigo-500"
                    value={guides.angleStepCm}
                    onChange={(event) =>
                      updateGuides({ angleStepCm: clamp(Number(event.target.value), 1, 500) })
                    }
                    title="Шаг наклонных линий, см"
                  />
                  <span>см</span>
                </div>
              </div>
            ) : null}

            {/* 5) Анализ сложности (две отдельные галочки) */}
            <div className="my-1.5 h-px bg-slate-800" />
            <div className="mb-0.5 text-[9px] font-semibold uppercase tracking-wider text-slate-500">
              Анализ сложности
            </div>
            {complexityReport ? (
              <>
                <label className="flex cursor-pointer items-center gap-2 py-0.5 text-slate-300">
                  <input
                    type="checkbox"
                    className="h-3.5 w-3.5 shrink-0 accent-indigo-500"
                    checked={showThinLines}
                    onChange={(event) => setShowThinLines(event.target.checked)}
                  />
                  <span className="h-3 w-3 shrink-0 rounded-sm bg-rose-500" />
                  <span className="min-w-0">
                    Тонкие линии ({complexityReport.thinAreaPercent.toFixed(1)} %)
                  </span>
                </label>
                <label className="flex cursor-pointer items-center gap-2 py-0.5 text-slate-300">
                  <input
                    type="checkbox"
                    className="h-3.5 w-3.5 shrink-0 accent-indigo-500"
                    checked={showSmallDetails}
                    onChange={(event) => setShowSmallDetails(event.target.checked)}
                  />
                  <span className="h-3 w-3 shrink-0 rounded-sm bg-orange-400" />
                  <span className="min-w-0">
                    Мелкие детали ({complexityReport.smallIslandsCount} шт)
                  </span>
                </label>
              </>
            ) : (
              <div className="text-[10px] text-slate-600">
                Нет данных: расчёт появится после анализа.
              </div>
            )}

            {/* 6) Стиль разметки: цвет и прозрачность */}
            <div className="my-1.5 h-px bg-slate-800" />
            <div className="mb-1 text-[9px] font-semibold uppercase tracking-wider text-slate-500">
              Стиль разметки
            </div>
            <div className="mb-1.5 flex items-center gap-2">
              <span className="text-slate-400">Цвет:</span>
              {GUIDE_COLOR_OPTIONS.map((option) => (
                <button
                  key={option.id}
                  type="button"
                  className={`h-5 w-5 rounded border transition-transform ${
                    guides?.color === option.id
                      ? 'scale-110 border-indigo-400 ring-1 ring-indigo-400'
                      : 'border-slate-600 hover:scale-105'
                  }`}
                  style={{ backgroundColor: option.css }}
                  title={option.label}
                  aria-label={`Цвет разметки: ${option.label}`}
                  onClick={() => updateGuides({ color: option.id })}
                />
              ))}
            </div>
            <div className="flex items-center gap-2 text-slate-400">
              <span className="shrink-0">Прозрачность:</span>
              <input
                type="range"
                min={15}
                max={100}
                step={1}
                className="flex-1 accent-indigo-500"
                value={Math.round((guides?.opacity ?? 0.7) * 100)}
                onChange={(event) => updateGuides({ opacity: Number(event.target.value) / 100 })}
              />
              <span className="w-9 text-right tabular-nums text-slate-300">
                {Math.round((guides?.opacity ?? 0.7) * 100)} %
              </span>
            </div>

            {guides === null || !onGuidesChange ? (
              <div className="mt-2 text-[10px] text-slate-600">
                Настройки разметки недоступны.
              </div>
            ) : null}
          </div>
        </>
      ) : null}

      {/* Подсказка активного инструмента */}
      {hasImage && tool === 'wand' ? (
        <div className="pointer-events-none absolute bottom-12 left-1/2 -translate-x-1/2 rounded-md border border-indigo-500/40 bg-indigo-500/10 px-3 py-1.5 text-center text-[11px] text-indigo-300">
          Волшебная палочка: клик удаляет или возвращает область цвета
        </div>
      ) : null}
      {hasImage && tool === 'eyedropper' ? (
        <div className="pointer-events-none absolute bottom-12 left-1/2 -translate-x-1/2 rounded-md border border-indigo-500/40 bg-indigo-500/10 px-3 py-1.5 text-center text-[11px] text-indigo-300">
          Пипетка: клик добавит оттенок в палитру VektorLab, Alt+клик — уберёт его
        </div>
      ) : null}

      {/* Плавающее HUD пипетки: верх по центру холста. Панель показывается
          всегда, пока активна пипетка, — кнопки режима и выход доступны
          до первого движения курсора; цвет под курсором добавляется, когда
          курсор над эскизом. */}
      {hasImage && tool === 'eyedropper' ? (
        <div
          className="pointer-events-auto absolute bottom-24 left-1/2 -translate-x-1/2 z-50 flex flex-col items-center gap-1.5 rounded-xl border border-indigo-500/60 bg-indigo-500/10 px-3 py-2 shadow-2xl"
          role="group"
          aria-label="Пипетка оттенка"
        >
          {/* Цвет под курсором: квадратик + HEX */}
          {eyedropperHUD.hex ? (
            <div className="flex items-center gap-2">
              <div
                className="h-8 w-8 rounded border border-white/20 shadow-md"
                style={{ backgroundColor: eyedropperHUD.hex }}
              />
              <span
                className="font-mono text-xs text-slate-200"
                style={{
                  color: eyedropperHUD.hex,
                }}
              >
                {eyedropperHUD.hex}
              </span>
            </div>
          ) : (
            <div className="text-[10px] text-indigo-200/70">
              Наведите курсор на эскиз, чтобы увидеть оттенок
            </div>
          )}

          {/* Режим: + Добавить с оригинала | − Удалить цвет */}
          <div className="flex gap-0.5">
            <button
              type="button"
              onClick={() => onEyedropperModeChange?.('add')}
              className={`rounded px-2 py-1 text-[10px] transition-colors border ${
                eyedropperMode === 'add'
                  ? 'bg-indigo-500/30 text-indigo-200 border-indigo-500/50'
                  : 'text-slate-500 border-transparent hover:text-slate-300 hover:bg-white/10'
              }`}
            >
              + Добавить с оригинала
            </button>
            <button
              type="button"
              onClick={() => onEyedropperModeChange?.('remove')}
              className={`rounded px-2 py-1 text-[10px] transition-colors border ${
                eyedropperMode === 'remove'
                  ? 'bg-rose-500/30 text-rose-200 border-rose-500/50'
                  : 'text-slate-500 border-transparent hover:text-slate-300 hover:bg-white/10'
              }`}
              title="Alt + клик временно переключает в режим удаления"
            >
              − Удалить цвет
            </button>
          </div>

          <button
            type="button"
            onClick={onCloseEyedropper}
            className="rounded p-1 text-slate-500 hover:text-red-400 hover:bg-white/10 transition-colors"
            title="Выход из пипетки (Esc)"
          >
            ×
          </button>
        </div>
      ) : null}

      {/* Нижняя строка */}
      <div className="pointer-events-none absolute bottom-3 left-3 rounded-md border border-slate-800 bg-slate-900/85 px-2.5 py-1.5 text-[11px] tabular-nums text-slate-500">
        {hasImage && prepared
          ? `Рабочее разрешение: ${prepared.width}×${prepared.height} px`
          : 'Масштаб: —'}
      </div>
      <div className="pointer-events-none absolute bottom-3 right-3 rounded-md border border-slate-800 bg-slate-900/85 px-2.5 py-1.5 text-[11px] tabular-nums text-slate-500">
        X: {hover ? hover.x : '—'}   Y: {hover ? hover.y : '—'} px
      </div>

      {/* Ошибка загрузки */}
      {error ? (
        <div className="absolute bottom-14 left-1/2 -translate-x-1/2 rounded-md border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
          {error}
        </div>
      ) : null}

      {/* Подсветка зоны перетаскивания */}
      {dropActive ? (
        <div className="pointer-events-none absolute inset-3 flex items-center justify-center rounded-xl border-2 border-dashed border-indigo-400 bg-indigo-500/10">
          <span className="rounded-lg bg-indigo-500 px-4 py-2 text-sm font-medium text-white">
            Отпустите, чтобы загрузить эскиз
          </span>
        </div>
      ) : null}
    </section>
  );

  return section;
}
