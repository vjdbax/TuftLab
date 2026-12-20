/**
 * Пульт управления многоэкранного Проектора 2.0.
 *
 * Открывается по кнопке «Проектор»: выбирает дисплей и режим окна,
 * управляет фоном, слоями-картинками (эскиз TuftLab, файлы, проекты)
 * и их режимами (контуры / цвета пряжи / оригинал), масштабом, поворотом
 * и зеркалированием. Превью сцены перетаскивается мышкой и синхронизируется
 * с окном проекции в реальном времени через IPC/BroadcastChannel.
 */
import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import type { ChangeEvent, PointerEvent as ReactPointerEvent, ReactElement } from 'react';
import {
  Copy,
  Eye,
  EyeOff,
  FolderOpen,
  Image as ImageIcon,
  Monitor,
  Plus,
  RefreshCcw,
  RotateCcw,
  Trash2,
  X,
} from 'lucide-react';
import type {
  ContourPath,
  GuideSettings,
  ProjectorCalibrationState,
  ProjectorDisplayInfo,
  ProjectorLayer,
  ProjectorLayerViewMode,
  ProjectorSceneState,
  ProjectorWindowMode,
  Rgb,
  SavedProjectMeta,
} from '../types';
import type { PreparedImage } from '../engine/imageMask';
import type { VectorDocument } from '../engine/vektor/types';
import { subpathsToSvgPathD } from '../engine/vektor/geometry';
import { composeRugPixels, edgeContourPixels, rasterizeContours } from '../engine/canvasRender';
import { loadProject } from '../store/storage';
import { requestProjectorSettingsReset } from '../engine/projectorControlSync';
import {
  addProjectorLayer,
  createProjectorLayer,
  drawProjectorScene,
  duplicateProjectorLayer,
  hitTestProjectorLayer,
  nextProjectorLayerId,
  PROJECTOR_BASE_LAYER_ID as BASE_LAYER_ID,
  removeProjectorLayer,
  setActiveProjectorLayer,
  setProjectorBackground,
  setProjectorOverlayUiHidden,
  toggleProjectorLayerVisible,
  upsertProjectorBaseLayer,
} from '../engine/projectorScene';
import type {
  ProjectorBridge,
  ProjectorImageEntry,
} from '../engine/projectorScene';
import {
  createProjectorViewportGeometry,
  projectorPointerToSourcePoint,
  projectorViewportPointToScenePoint,
  resolveProjectorStageSize,
} from '../engine/projectorGeometry';
import type { ProjectorPoint } from '../engine/projectorGeometry';
import {
  beginProjectorLayerDrag,
  createProjectorFrameCoalescer,
  positionProjectorLayerAtPointer,
  resetActiveProjectorLayerTransform,
  updateActiveProjectorLayerTransform,
} from '../engine/projectorLayerTransform';
import type {
  ProjectorFrameCoalescer,
  ProjectorLayerDragState,
} from '../engine/projectorLayerTransform';
import {
  moveProjectorCorner,
  normalizeProjectorCalibration,
  projectorWarpCssTransform,
  resetProjectorCalibration,
  setProjectorCalibrationEnabled,
  setProjectorCalibrationGrid,
} from '../engine/projectorCalibration';
import {
  computeCanvasSizes,
  formatAspectRatio,
  normalizeProjectorDisplayInfo,
} from '../engine/projectorDisplay';
import {
  createProjectorUiWindowState,
  reduceProjectorUiWindowState,
} from '../engine/projectorWindowSync';

interface ProjectorControlModalProps {
  open: boolean;
  onClose: () => void;
  /** Мост связи с окном проекции (IPC Electron или BroadcastChannel). */
  bridge: ProjectorBridge;
  /** Состояние сцены (источник истины — App). */
  scene: ProjectorSceneState;
  onSceneChange: (state: ProjectorSceneState) => void;
  /** Прежний быстрый полноэкранный режим внутри главного окна. */
  onQuickFullscreen: () => void;
  /* Данные текущего эскиза для автоматического слоя №1. */
  prepared: PreparedImage | null;
  mask: Uint8Array | null;
  colorMap: Int16Array | null;
  yarnPalette: Rgb[] | null;
  /** Векторный документ трассировки: слой «Цвета пряжи» растеризуется из слоёв Безье. */
  vectorDoc?: VectorDocument | null;
  contourPaths: ContourPath[] | null;
  contourThicknessPx: number;
  /** Сохранённые проекты для кнопки «+ Из проектов». */
  projects: SavedProjectMeta[];
  /** Общие настройки разметки (синхронизированы с App и CanvasWorkspace). */
  guides: GuideSettings;
  onGuidesChange: (settings: GuideSettings) => void;
  /**
   * Закрытие по клику на фон-подложку (по умолчанию true). В отдельном
   * системном окне пульта выключается: клик по фону не должен закрывать окно.
   */
  closeOnBackdrop?: boolean;
  /**
   * Статус начальной синхронизации данных (окно пульта, BUG-21):
   * `syncing` — идёт первичный обмен, не показывать «Слои (0)»;
   * `error` — ошибка передачи/гидрации; `ready` — данные получены.
   */
  syncStatus?: 'syncing' | 'ready' | 'error';
  /** Короткое описание ошибки синхронизации (без данных изображения). */
  syncError?: string | null;
}

/** Пиксели → data:URL (PNG) через скрытый canvas. */
function pixelsToDataUrl(pixels: Uint8ClampedArray, width: number, height: number): string {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) return '';
  context.putImageData(new ImageData(new Uint8ClampedArray(pixels), width, height), 0, 0);
  return canvas.toDataURL('image/png');
}

/** Векторный документ → data:URL (PNG): слои заливаются цветами палитры. */
function vectorDocToDataUrl(doc: VectorDocument, width: number, height: number): string {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) return '';
  context.clearRect(0, 0, width, height);

  for (const layer of doc.layers) {
    if (!layer.visible) continue;
    for (const path of layer.paths) {
      const pathData = subpathsToSvgPathD(path.subpaths);
      if (!pathData) continue;
      const path2d = new Path2D(pathData);
      if (path.fill && path.fill !== 'none') {
        context.fillStyle = path.fill;
        context.fill(path2d, 'evenodd');
      }
      if (path.stroke && path.stroke !== 'none' && path.strokeWidth > 0) {
        context.strokeStyle = path.stroke;
        context.lineWidth = path.strokeWidth;
        context.lineJoin = 'round';
        context.lineCap = 'round';
        context.stroke(path2d);
      }
    }
  }

  return canvas.toDataURL('image/png');
}

/** Масштаб «вписать в экран» для нового слоя. */
function fitScaleFor(width: number, height: number): number {
  const maxWidth = window.innerWidth * 0.8;
  const maxHeight = window.innerHeight * 0.75;
  if (width <= 0 || height <= 0) return 1;
  return Math.max(0.05, Math.min(1, maxWidth / width, maxHeight / height));
}

/** data:URL → HTMLImageElement (для замера натурального размера). */
function loadImageElement(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('Не удалось загрузить изображение'));
    image.src = dataUrl;
  });
}

/** Чтение файла в data:URL. */
function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(new Error('Не удалось прочитать файл'));
    reader.readAsDataURL(file);
  });
}

const WINDOW_MODES: readonly { key: ProjectorWindowMode; label: string }[] = [
  { key: 'windowed', label: 'В окне' },
  { key: 'borderless', label: 'Без рамки' },
  { key: 'fullscreen', label: 'Фулскрин' },
];

const LAYER_VIEW_MODES: readonly { key: ProjectorLayerViewMode; label: string }[] = [
  { key: 'contours', label: 'Контуры' },
  { key: 'yarn', label: 'Цвета пряжи' },
  { key: 'original', label: 'Оригинал' },
];

export default function ProjectorControlModal(props: ProjectorControlModalProps): ReactElement | null {
  const {
    open,
    onClose,
    bridge,
    scene,
    onSceneChange,
    onQuickFullscreen,
    prepared,
    mask,
    colorMap,
    yarnPalette,
    vectorDoc = null,
    contourPaths,
    contourThicknessPx,
    projects,
    guides,
    onGuidesChange,
    closeOnBackdrop = true,
    syncStatus = 'ready',
    syncError = null,
  } = props;

  const [displays, setDisplays] = useState<ProjectorDisplayInfo[]>([]);
  const [displayId, setDisplayId] = useState('');
  const [windowState, dispatchWindowState] = useReducer(
    reduceProjectorUiWindowState,
    createProjectorUiWindowState(),
  );
  const windowMode = windowState.mode;
  const windowOpen = windowState.windowOpen;
  const [projectsListOpen, setProjectsListOpen] = useState(false);
  /** Выделять контур добавляемого файла по яркости (быстрый трафарет). */
  const [edgeForFiles, setEdgeForFiles] = useState(false);
  /** Режим настройки четырёх углов калибровки (локальный режим пульта). */
  const [calibrationAdjusting, setCalibrationAdjusting] = useState(false);

  const sceneRef = useRef(scene);
  sceneRef.current = scene;
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  /* Превью: камера, кэш изображений, перетаскивание слоя. */
  const previewContainerRef = useRef<HTMLDivElement | null>(null);
  const previewRef = useRef<HTMLCanvasElement | null>(null);
  const [previewSize, setPreviewSize] = useState({ width: 0, height: 0 });
  const [imagesVersion, setImagesVersion] = useState(0);
  const imagesRef = useRef<Map<string, ProjectorImageEntry>>(new Map());
  const previewDragRef = useRef<ProjectorLayerDragState | null>(null);
  /** Кадровый coalescer обновлений drag: не шлёт IPC на каждый pointermove. */
  const previewDragCoalescerRef = useRef<ProjectorFrameCoalescer<{
    drag: ProjectorLayerDragState;
    scenePoint: ProjectorPoint;
  }> | null>(null);
  const cornerDragRef = useRef<number | null>(null);
  /** Плотность пикселей экрана (для чёткости превью и линий разметки). */
  const dpr = window.devicePixelRatio || 1;

  /* ---------------------- Связь с окном проекции ---------------------- */

  /* Уведомление «окно проекции закрылось» и синхронизация фактического
     режима окна из main (в том числе при переключении из Stage Window/Esc).
     Подписка активна всегда, пока смонтирован пульт, чтобы повторное открытие
     не возвращало устаревший режим. */
  useEffect(() => {
    const unsubscribeClosed = bridge.onClosed(() => {
      dispatchWindowState({ type: 'closed' });
    });
    const unsubscribeMode = bridge.onWindowModeChanged((mode) => {
      dispatchWindowState({ type: 'modeChanged', mode });
    });
    return () => {
      unsubscribeClosed();
      unsubscribeMode();
    };
  }, [bridge]);

  const refreshDisplays = useCallback(async (): Promise<void> => {
    const list = await bridge.getDisplays();
    setDisplays(list);
    setDisplayId((previous) => {
      if (previous && list.some((display) => display.id === previous)) return previous;
      const primary = list.find((display) => display.isPrimary);
      return primary ? primary.id : list.length > 0 ? list[0].id : '';
    });
  }, [bridge]);

  useEffect(() => {
    if (open) void refreshDisplays();
  }, [open, refreshDisplays]);

  useEffect(() => {
    if (!open) return;
    return bridge.onDisplaysChanged(() => {
      void refreshDisplays();
    });
  }, [open, bridge, refreshDisplays]);

  const selectedDisplay = normalizeProjectorDisplayInfo(
    displays.find((display) => display.id === displayId) ?? displays[0] ?? null,
  );
  /** Логическая сцена = логический размер выбранного дисплея (DIP). */
  const previewStageSize = resolveProjectorStageSize(selectedDisplay);
  const previewStageAspect = previewStageSize.width / previewStageSize.height;

  /* ------------------- Слой №1: текущий эскиз TuftLab ----------------- */

  /** Есть ли в сцене базовый слой: эффект перезапускается при его потере. */
  const hasBaseLayer = scene.layers.some((layer) => layer.id === BASE_LAYER_ID);
  /** Пользователь удалил слой №1 вручную: не восстанавливаем до смены эскиза. */
  const baseLayerDismissedRef = useRef(false);

  useEffect(() => {
    /* Новый эскиз или повторное открытие пульта — слой №1 снова актуален. */
    baseLayerDismissedRef.current = false;
  }, [prepared, open]);

  const applyBaseLayer = useCallback(
    (dataUrls: {
      originalDataUrl: string;
      yarnDataUrl: string;
      contoursDarkDataUrl: string;
      contoursLightDataUrl: string;
    }) => {
      const current = sceneRef.current;
      /* Обновление/создание без дубликатов. При смене исходного
         изображения обновляется только содержимое слоя: пользовательская
         геометрия (позиция/масштаб/поворот/зеркало) сохраняется. */
      const next = upsertProjectorBaseLayer(current, dataUrls, {
        createScale: prepared ? fitScaleFor(prepared.width, prepared.height) : 1,
        name: 'Эскиз TuftLab',
      });
      if (next !== current) onSceneChange(next);
    },
    [onSceneChange, prepared],
  );

  useEffect(() => {
    if (!open || !prepared || baseLayerDismissedRef.current) return;
    const { width, height } = prepared;
    if (width <= 0 || height <= 0) return;

    const original = pixelsToDataUrl(
      composeRugPixels({
        source: prepared.imageData.data,
        width,
        height,
        mask,
        viewMode: 'original',
        colorMap,
        palette: yarnPalette,
        highlightColor: null,
      }),
      width,
      height,
    );
    const yarn = vectorDoc
      ? vectorDocToDataUrl(vectorDoc, width, height)
      : pixelsToDataUrl(
          composeRugPixels({
            source: prepared.imageData.data,
            width,
            height,
            mask,
            viewMode: 'yarn',
            colorMap,
            palette: yarnPalette,
            highlightColor: null,
          }),
          width,
          height,
        );
    const dark = pixelsToDataUrl(
      rasterizeContours({
        paths: contourPaths ?? [],
        width,
        height,
        thicknessPx: contourThicknessPx,
        inverted: false,
      }),
      width,
      height,
    );
    const light = pixelsToDataUrl(
      rasterizeContours({
        paths: contourPaths ?? [],
        width,
        height,
        thicknessPx: contourThicknessPx,
        inverted: true,
      }),
      width,
      height,
    );
    if (original) {
      applyBaseLayer({
        originalDataUrl: original,
        yarnDataUrl: yarn,
        contoursDarkDataUrl: dark,
        contoursLightDataUrl: light,
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    open,
    prepared,
    mask,
    colorMap,
    yarnPalette,
    vectorDoc,
    contourPaths,
    contourThicknessPx,
    /* Пересоздание слоя, если сцена пришла/ушла без него (гонка синхронизации). */
    hasBaseLayer,
  ]);

  /* ------------------------------ Слои -------------------------------- */

  const activeLayer: ProjectorLayer | null =
    scene.layers.find((layer) => layer.id === scene.activeLayerId) ?? null;

  const patchScene = (next: ProjectorSceneState): void => {
    sceneRef.current = next;
    onSceneChange(next);
  };
  const patchSceneRef = useRef(patchScene);
  patchSceneRef.current = patchScene;

  /* Drag слоя в превью: до кадра копим последнюю точку и отправляем сцену
     в App/Stage один раз за кадр; pointerup гарантированно применяет
     финальную позицию синхронно (BUG-23-C). */
  if (previewDragCoalescerRef.current === null) {
    previewDragCoalescerRef.current = createProjectorFrameCoalescer(
      (callback) => window.requestAnimationFrame(callback),
      (handle) => window.cancelAnimationFrame(handle),
      (update) => {
        const next = positionProjectorLayerAtPointer(
          sceneRef.current,
          update.drag,
          update.scenePoint,
        );
        if (next !== sceneRef.current) patchSceneRef.current(next);
      },
    );
  }
  useEffect(
    () => () => {
      previewDragCoalescerRef.current?.cancel();
      previewDragRef.current = null;
    },
    [],
  );

  const calibration = normalizeProjectorCalibration(scene.calibration);

  const updateCalibration = (next: ProjectorCalibrationState): void => {
    const normalized = normalizeProjectorCalibration(next);
    patchScene({ ...sceneRef.current, calibration: normalized });
  };

  const applyGuides = (nextGuides: GuideSettings, showGuides?: boolean): void => {
    const nextShow = showGuides ?? sceneRef.current.showGuides;
    patchScene({ ...sceneRef.current, showGuides: nextShow, guides: nextGuides });
    onGuidesChange(nextGuides);
  };

  /**
   * Сброс настроек проектора к значениям по умолчанию (BUG-21): фон,
   * служебные элементы, разметка, Keystone/углы/сетка. Слои, изображения,
   * проекты и геометрия слоёв не затрагиваются; окна не закрываются.
   */
  const handleResetSettings = (): void => {
    const next = requestProjectorSettingsReset(sceneRef.current, (message) =>
      window.confirm(message),
    );
    if (!next) return;
    /* Атомарно: новая конфигурация сцены + дефолтная разметка в App;
       окно проекции и главное окно получают состояние через sync-мост. */
    setCalibrationAdjusting(false);
    cornerDragRef.current = null;
    patchScene(next);
    onGuidesChange(next.guides);
  };

  const handleToggleShowGuides = (checked: boolean): void => {
    const anyEnabled =
      guides.gridEnabled ||
      guides.crossEnabled ||
      guides.circlesEnabled ||
      guides.angledEnabled;
    const nextGuides =
      checked && !anyEnabled ? { ...guides, gridEnabled: true } : guides;
    applyGuides(nextGuides, checked);
  };

  const patchActiveLayer = (patch: Partial<Omit<ProjectorLayer, 'id'>>): void => {
    if (!activeLayer) return;
    const next = updateActiveProjectorLayerTransform(sceneRef.current, patch);
    if (next !== sceneRef.current) patchScene(next);
  };

  /** Сброс положения/масштаба/поворота активного слоя (зеркало сохраняется). */
  const handleResetActiveLayerTransform = (): void => {
    const next = resetActiveProjectorLayerTransform(sceneRef.current);
    if (next !== sceneRef.current) patchScene(next);
  };

  const setActiveLayerScalePercent = (percent: number): void => {
    if (!Number.isFinite(percent)) return;
    const clamped = Math.min(400, Math.max(10, percent));
    patchActiveLayer({ scale: clamped / 100 });
  };

  const setActiveLayerRotationDeg = (degrees: number): void => {
    if (!Number.isFinite(degrees)) return;
    const clamped = Math.min(180, Math.max(-180, degrees));
    patchActiveLayer({ rotationDeg: clamped });
  };

  const setActiveLayerCoordinate = (axis: 'x' | 'y', value: number): void => {
    if (!Number.isFinite(value)) return;
    if (axis === 'x') patchActiveLayer({ x: value });
    else patchActiveLayer({ y: value });
  };

  const selectLayer = (id: string): void => {
    patchScene(setActiveProjectorLayer(sceneRef.current, id));
  };

  const handleAddFile = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      const dataUrl = await readFileAsDataUrl(file);
      const image = await loadImageElement(dataUrl);
      const width = image.naturalWidth;
      const height = image.naturalHeight;

      let contoursDark = '';
      let contoursLight = '';
      let viewMode: ProjectorLayerViewMode = 'original';
      if (edgeForFiles && width > 0 && height > 0) {
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const context = canvas.getContext('2d');
        if (context) {
          context.drawImage(image, 0, 0);
          const source = context.getImageData(0, 0, width, height).data;
          contoursDark = pixelsToDataUrl(
            edgeContourPixels({ source, width, height, inverted: false }),
            width,
            height,
          );
          contoursLight = pixelsToDataUrl(
            edgeContourPixels({ source, width, height, inverted: true }),
            width,
            height,
          );
          viewMode = 'contours';
        }
      }

      const current = sceneRef.current;
      const layer = createProjectorLayer({
        id: nextProjectorLayerId(current.layers),
        name: file.name.replace(/\.[^.]+$/, ''),
        originalDataUrl: dataUrl,
        contoursDarkDataUrl: contoursDark,
        contoursLightDataUrl: contoursLight,
        viewMode,
        scale: fitScaleFor(width, height),
      });
      patchScene(addProjectorLayer(current, layer));
    } catch {
      // Нечитаемый файл — просто не добавляем слой.
    }
  };

  const handleAddFromProject = async (projectId: string): Promise<void> => {
    try {
      const project = await loadProject(projectId);
      if (!project || !project.imageDataUrl) return;
      const image = await loadImageElement(project.imageDataUrl);
      const current = sceneRef.current;
      const layer = createProjectorLayer({
        id: nextProjectorLayerId(current.layers),
        name: project.name,
        originalDataUrl: project.imageDataUrl,
        viewMode: 'original',
        scale: fitScaleFor(image.naturalWidth, image.naturalHeight),
      });
      patchScene(addProjectorLayer(current, layer));
      setProjectsListOpen(false);
    } catch {
      // Повреждённый проект пропускаем.
    }
  };

  /* ---------------------------- Превью -------------------------------- */

  const getImage = useCallback((dataUrl: string): ProjectorImageEntry | null => {
    if (!dataUrl) return null;
    const cached = imagesRef.current.get(dataUrl);
    if (cached) return cached;
    const image = new Image();
    image.onload = () => {
      imagesRef.current.set(dataUrl, {
        source: image,
        width: image.naturalWidth,
        height: image.naturalHeight,
      });
      setImagesVersion((version) => version + 1);
    };
    imagesRef.current.set(dataUrl, { source: image, width: 0, height: 0 });
    image.src = dataUrl;
    return null;
  }, []);

  useEffect(() => {
    if (!open) {
      setCalibrationAdjusting(false);
      cornerDragRef.current = null;
      return;
    }
    const container = previewContainerRef.current;
    if (!container) return;
    const update = (): void => {
      const rect = container.getBoundingClientRect();
      /* Точные CSS-размеры (без округления): те же пиксели использует
         рисование и обратное преобразование указателя. */
      const width = Math.max(1, rect.width);
      const height = Math.max(1, rect.height);
      setPreviewSize((previous) =>
        previous.width === width && previous.height === height ? previous : { width, height },
      );
    };
    update();
    const observer =
      typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : null;
    observer?.observe(container);
    window.addEventListener('resize', update);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', update);
    };
  }, [open]);

  const previewWarpTransform = projectorWarpCssTransform(
    calibration,
    previewSize.width,
    previewSize.height,
  );

  // Единая логическая сцена Preview / Stage: размер дисплея (bounds в DIP) +
  // вписывание в CSS-размер превью. Та же формула используется в Stage.
  const previewGeometry = createProjectorViewportGeometry(previewStageSize, previewSize, 0, 0);
  const previewView = previewGeometry.view;

  useEffect(() => {
    const canvas = previewRef.current;
    if (!canvas || previewSize.width <= 0 || previewSize.height <= 0) return;
    const context = canvas.getContext('2d');
    if (!context) return;
    const metrics = computeCanvasSizes(previewSize.width, previewSize.height, dpr);
    if (canvas.width !== metrics.pixelWidth || canvas.height !== metrics.pixelHeight) {
      canvas.width = metrics.pixelWidth;
      canvas.height = metrics.pixelHeight;
    }
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, metrics.pixelWidth, metrics.pixelHeight);
    context.setTransform(metrics.dpr, 0, 0, metrics.dpr, 0, 0);
    drawProjectorScene({
      ctx: context,
      scene,
      width: metrics.cssWidth,
      height: metrics.cssHeight,
      view: previewView,
      imageFor: getImage,
      highlightActive: true,
      dpr: metrics.dpr,
    });
  }, [scene, previewSize, previewView.zoom, imagesVersion, getImage, dpr]);

  const previewPointerToSource = (
    clientX: number,
    clientY: number,
  ): ProjectorPoint | null => {
    const container = previewContainerRef.current;
    if (!container || previewSize.width <= 0 || previewSize.height <= 0) return null;
    const rect = container.getBoundingClientRect();
    return projectorPointerToSourcePoint(calibration, previewGeometry, {
      x: clientX - rect.left,
      y: clientY - rect.top,
    });
  };

  const handlePreviewPointerDown = (event: ReactPointerEvent<HTMLCanvasElement>): void => {
    if (event.button !== 0 || calibrationAdjusting) return;
    const source = previewPointerToSource(event.clientX, event.clientY);
    if (!source) return;
    const hit = hitTestProjectorLayer({
      scene: sceneRef.current,
      width: previewSize.width,
      height: previewSize.height,
      view: previewView,
      imageFor: getImage,
      px: source.x,
      py: source.y,
    });
    if (!hit) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    if (hit.id !== sceneRef.current.activeLayerId) {
      patchScene(setActiveProjectorLayer(sceneRef.current, hit.id));
    }
    const scenePoint = projectorViewportPointToScenePoint(previewGeometry, source);
    previewDragRef.current = beginProjectorLayerDrag(hit, scenePoint);
  };

  const handlePreviewPointerMove = (event: ReactPointerEvent<HTMLCanvasElement>): void => {
    const drag = previewDragRef.current;
    if (!drag) return;
    const source = previewPointerToSource(event.clientX, event.clientY);
    if (!source) return;
    const scenePoint = projectorViewportPointToScenePoint(previewGeometry, source);
    previewDragCoalescerRef.current?.schedule({ drag, scenePoint });
  };

  const finishPreviewDrag = (
    event: ReactPointerEvent<HTMLCanvasElement>,
    useEventPoint: boolean,
  ): void => {
    const drag = previewDragRef.current;
    if (!drag) return;
    if (useEventPoint) {
      const source = previewPointerToSource(event.clientX, event.clientY);
      if (source) {
        const scenePoint = projectorViewportPointToScenePoint(previewGeometry, source);
        previewDragCoalescerRef.current?.schedule({ drag, scenePoint });
      }
    }
    /* Гарантированно применяем финальную позицию (даже если кадр не успел). */
    previewDragCoalescerRef.current?.flush();
    previewDragRef.current = null;
    const target = event.currentTarget;
    if (
      typeof target.hasPointerCapture === 'function' &&
      target.hasPointerCapture(event.pointerId)
    ) {
      target.releasePointerCapture(event.pointerId);
    }
  };

  const handlePreviewPointerUp = (event: ReactPointerEvent<HTMLCanvasElement>): void => {
    finishPreviewDrag(event, true);
  };

  const handlePreviewPointerCancel = (event: ReactPointerEvent<HTMLCanvasElement>): void => {
    finishPreviewDrag(event, false);
  };

  const handleCornerPointerDown = (
    index: number,
    event: ReactPointerEvent<HTMLButtonElement>,
  ): void => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    cornerDragRef.current = index;
  };

  const handleCornerPointerMove = (event: ReactPointerEvent<HTMLButtonElement>): void => {
    const index = cornerDragRef.current;
    if (index === null) return;
    const container = previewContainerRef.current;
    if (!container) return;
    const rect = container.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const next = moveProjectorCorner(sceneRef.current.calibration, index, {
      x: (event.clientX - rect.left) / rect.width,
      y: (event.clientY - rect.top) / rect.height,
    });
    if (next !== sceneRef.current.calibration) updateCalibration(next);
  };

  const handleCornerPointerUp = (event: ReactPointerEvent<HTMLButtonElement>): void => {
    if (cornerDragRef.current === null) return;
    cornerDragRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  /* --------------------------- Управление ----------------------------- */

  const moveOpenWindowTo = (
    nextDisplayId: string,
    nextMode: ProjectorWindowMode,
    onFailure?: () => void,
  ): void => {
    if (!windowOpen) return;
    void bridge.open({ displayId: nextDisplayId, windowMode: nextMode }).then(
      (ok) => {
        if (ok) {
          dispatchWindowState({ type: 'openSucceeded', mode: nextMode });
        } else {
          // При ошибке main уже либо восстановил прежнее окно, либо прислал
          // projector:closed — не закрываем windowOpen ложно по результату IPC.
          onFailure?.();
        }
      },
      () => {
        onFailure?.();
      },
    );
  };

  const handleDisplayChange = (nextDisplayId: string): void => {
    const previousDisplayId = displayId;
    if (nextDisplayId === previousDisplayId) return;
    setDisplayId(nextDisplayId);
    if (!windowOpen) return;
    moveOpenWindowTo(nextDisplayId, windowMode, () => {
      setDisplayId((current) => (current === nextDisplayId ? previousDisplayId : current));
    });
  };

  const handleWindowModeChange = (nextMode: ProjectorWindowMode): void => {
    if (!windowOpen) {
      dispatchWindowState({ type: 'modeSelected', mode: nextMode });
      return;
    }
    if (nextMode === windowMode) return;
    // Не меняем локальный режим оптимистично: фактическое состояние окна
    // подтверждает main через projector:windowModeChanged / projector:closed.
    moveOpenWindowTo(displayId, nextMode);
  };

  const handleOpenOnDisplay = async (): Promise<void> => {
    const wasOpen = windowOpen;
    try {
      const ok = await bridge.open({ displayId, windowMode });
      if (ok) {
        dispatchWindowState({ type: 'openSucceeded', mode: windowMode });
        bridge.sync(sceneRef.current);
      } else if (!wasOpen) {
        dispatchWindowState({ type: 'openFailed' });
      }
    } catch {
      if (!wasOpen) {
        dispatchWindowState({ type: 'openFailed' });
      }
    }
  };

  if (!open) {
    return null;
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
      onMouseDown={(event) => {
        if (closeOnBackdrop && event.target === event.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-xl border border-slate-800 bg-[#0e131a] shadow-2xl">
        {/* Заголовок */}
        <div className="flex shrink-0 items-center justify-between border-b border-slate-800 px-4 py-3">
          <div className="flex items-center gap-2">
            <Monitor className="h-4 w-4 text-indigo-400" />
            <div>
              <div className="text-sm font-semibold text-slate-100">Проектор 2.0 — пульт</div>
              <div className="text-[10px] uppercase tracking-widest text-slate-500">
                Несколько экранов и картинок
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1.5 text-slate-400 transition-colors hover:bg-slate-800 hover:text-slate-200"
            title="Закрыть пульт"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="grid min-h-0 flex-1 grid-cols-1 gap-4 overflow-y-auto p-4 lg:grid-cols-[minmax(0,1fr)_340px]">
          {/* Левая колонка: превью сцены + слои */}
          <div className="flex min-w-0 flex-col gap-3">
            <div className="text-xs font-semibold uppercase tracking-wider text-slate-500">
              Превью сцены ({selectedDisplay ? formatAspectRatio(selectedDisplay) : '16:9'} · перетаскивайте слои мышкой)
            </div>
            <div
              ref={previewContainerRef}
              className="relative w-full"
              style={{ aspectRatio: String(previewStageAspect) }}
            >
              <div
                className="absolute inset-0 overflow-hidden rounded-lg border border-slate-800"
                style={{
                  backgroundColor: scene.background === 'white' ? '#ffffff' : '#000000',
                }}
              >
                <div
                  className="absolute inset-0"
                  style={{
                    transformOrigin: '0 0',
                    transform: previewWarpTransform ?? undefined,
                  }}
                >
                  <canvas
                    ref={previewRef}
                    className="block h-full w-full cursor-grab touch-none active:cursor-grabbing"
                    onPointerDown={handlePreviewPointerDown}
                    onPointerMove={handlePreviewPointerMove}
                    onPointerUp={handlePreviewPointerUp}
                    onPointerCancel={handlePreviewPointerCancel}
                  />
                </div>
              </div>
              {calibrationAdjusting ? (
                <div className="pointer-events-none absolute inset-0 z-10">
                  <svg
                    className="absolute inset-0 h-full w-full overflow-visible"
                    viewBox="0 0 100 100"
                    preserveAspectRatio="none"
                    aria-hidden="true"
                  >
                    <polygon
                      points={calibration.corners
                        .map((corner) => `${corner.x * 100},${corner.y * 100}`)
                        .join(' ')}
                      fill="none"
                      stroke="rgba(56, 189, 248, 0.9)"
                      strokeWidth={1.5}
                      vectorEffect="non-scaling-stroke"
                    />
                  </svg>
                  {calibration.corners.map((corner, index) => (
                    <button
                      key={index}
                      type="button"
                      aria-label={`Угол калибровки ${index + 1}`}
                      title={
                        ['Верхний левый угол', 'Верхний правый угол', 'Нижний правый угол', 'Нижний левый угол'][index]
                      }
                      className="pointer-events-auto absolute h-4 w-4 -translate-x-1/2 -translate-y-1/2 cursor-grab touch-none rounded-full border-2 border-white bg-indigo-500 shadow-md active:cursor-grabbing"
                      style={{
                        left: `${corner.x * 100}%`,
                        top: `${corner.y * 100}%`,
                      }}
                      onPointerDown={(event) => handleCornerPointerDown(index, event)}
                      onPointerMove={handleCornerPointerMove}
                      onPointerUp={handleCornerPointerUp}
                      onPointerCancel={handleCornerPointerUp}
                    />
                  ))}
                </div>
              ) : null}
            </div>

            {/* Список слоёв */}
            <div className="flex items-center justify-between">
              <div className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                {syncStatus === 'syncing' ? 'Слои …' : `Слои (${scene.layers.length})`}
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="flex items-center gap-1 rounded-md bg-indigo-500 px-2 py-1 text-[11px] font-medium text-white transition-colors hover:bg-indigo-400"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Добавить картинку (файл)
                </button>
                <button
                  type="button"
                  onClick={() => setProjectsListOpen((value) => !value)}
                  className="flex items-center gap-1 rounded-md border border-slate-700 px-2 py-1 text-[11px] text-slate-300 transition-colors hover:bg-slate-800"
                >
                  <FolderOpen className="h-3.5 w-3.5" />
                  Из проектов
                </button>
              </div>
            </div>

            {/* Состояние начальной синхронизации (окно пульта, BUG-21) */}
            {syncStatus === 'syncing' ? (
              <div className="text-[10px] text-cyan-300/80">
                Синхронизация данных с главным окном…
              </div>
            ) : null}
            {syncStatus === 'error' ? (
              <div className="text-[10px] text-rose-400">
                Ошибка синхронизации: {syncError ?? 'неизвестная ошибка'}
              </div>
            ) : null}
            {syncStatus === 'ready' && scene.layers.length === 0 && !prepared ? (
              <div className="text-[10px] text-slate-500">
                Изображение не загружено — откройте эскиз в главном окне или добавьте картинку
                вручную.
              </div>
            ) : null}

            <input
              ref={fileInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/svg+xml"
              className="hidden"
              onChange={(event) => void handleAddFile(event)}
            />

            <label className="flex cursor-pointer items-center gap-2 text-[11px] text-slate-400">
              <input
                type="checkbox"
                className="h-3.5 w-3.5 accent-indigo-500"
                checked={edgeForFiles}
                onChange={(event) => setEdgeForFiles(event.target.checked)}
              />
              Быстро выделить контур добавляемой картинки (по яркости)
            </label>

            {projectsListOpen ? (
              <div className="max-h-32 overflow-y-auto rounded-lg border border-slate-800 bg-[#0b1119] p-1.5">
                {projects.length === 0 ? (
                  <div className="px-2 py-1.5 text-[11px] text-slate-500">
                    Сохранённых проектов пока нет
                  </div>
                ) : (
                  projects.map((project) => (
                    <button
                      key={project.id}
                      type="button"
                      className="block w-full truncate rounded px-2 py-1 text-left text-[11px] text-slate-300 transition-colors hover:bg-slate-800"
                      onClick={() => void handleAddFromProject(project.id)}
                    >
                      {project.name}
                    </button>
                  ))
                )}
              </div>
            ) : null}

            <div className="flex flex-col gap-1">
              {scene.layers.length === 0 ? (
                <div className="rounded-lg border border-dashed border-slate-700 px-3 py-4 text-center text-[11px] text-slate-500">
                  Слоев нет. Добавьте картинку или откройте проект.
                </div>
              ) : (
                scene.layers.map((layer, index) => {
                  const active = layer.id === scene.activeLayerId;
                  return (
                    <div
                      key={layer.id}
                      role="button"
                      tabIndex={0}
                      onClick={() => selectLayer(layer.id)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' || event.key === ' ') selectLayer(layer.id);
                      }}
                      className={`flex cursor-pointer items-center gap-2 rounded-md border px-2 py-1.5 transition-colors ${
                        active
                          ? 'border-indigo-500/60 bg-indigo-500/10'
                          : 'border-slate-800 bg-[#0b1119] hover:border-slate-700'
                      }`}
                    >
                      <span className="w-5 shrink-0 text-[10px] tabular-nums text-slate-500">
                        {index + 1}
                      </span>
                      <ImageIcon className="h-3.5 w-3.5 shrink-0 text-slate-500" />
                      <span
                        className={`min-w-0 flex-1 truncate text-[11px] ${
                          layer.visible ? 'text-slate-200' : 'text-slate-500 line-through'
                        }`}
                        title={layer.name}
                      >
                        {layer.name}
                      </span>
                      <span className="shrink-0 text-[10px] text-slate-500">
                        {layer.viewMode === 'contours'
                          ? 'контуры'
                          : layer.viewMode === 'yarn'
                            ? 'пряжа'
                            : 'оригинал'}
                      </span>
                      <button
                        type="button"
                        className="shrink-0 rounded p-0.5 text-slate-500 transition-colors hover:bg-slate-800 hover:text-slate-300"
                        title={layer.visible ? 'Скрыть слой' : 'Показать слой'}
                        onClick={(event) => {
                          event.stopPropagation();
                          patchScene(toggleProjectorLayerVisible(sceneRef.current, layer.id));
                        }}
                      >
                        {layer.visible ? (
                          <Eye className="h-3.5 w-3.5" />
                        ) : (
                          <EyeOff className="h-3.5 w-3.5" />
                        )}
                      </button>
                    </div>
                  );
                })
              )}
            </div>

            {/* Настройки выбранного слоя */}
            {activeLayer ? (
              <div className="flex flex-col gap-2.5 rounded-lg border border-slate-800 bg-[#0b1119] p-3">
                <div className="flex items-center justify-between">
                  <span className="truncate text-xs font-medium text-slate-200">
                    {activeLayer.name}
                  </span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      className="rounded p-1 text-slate-400 transition-colors hover:bg-slate-800 hover:text-slate-200"
                      title="Дублировать слой"
                      onClick={() => patchScene(duplicateProjectorLayer(sceneRef.current, activeLayer.id))}
                    >
                      <Copy className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      className="rounded p-1 text-slate-400 transition-colors hover:bg-slate-800 hover:text-rose-400"
                      title="Удалить слой"
                      onClick={() => {
                        if (activeLayer.id === BASE_LAYER_ID) {
                          baseLayerDismissedRef.current = true;
                        }
                        patchScene(removeProjectorLayer(sceneRef.current, activeLayer.id));
                      }}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                <div className="flex gap-1">
                  {LAYER_VIEW_MODES.map((mode) => (
                    <button
                      key={mode.key}
                      type="button"
                      className={`flex-1 rounded px-2 py-1 text-[11px] transition-colors ${
                        activeLayer.viewMode === mode.key
                          ? 'bg-indigo-500 text-white'
                          : 'bg-slate-800 text-slate-400 hover:text-slate-200'
                      }`}
                      onClick={() => patchActiveLayer({ viewMode: mode.key })}
                    >
                      {mode.label}
                    </button>
                  ))}
                </div>

                <div className="flex flex-wrap gap-x-4 gap-y-1">
                  <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-slate-400">
                    <input
                      type="checkbox"
                      className="h-3.5 w-3.5 accent-indigo-500"
                      checked={activeLayer.invertContours}
                      onChange={(event) => patchActiveLayer({ invertContours: event.target.checked })}
                    />
                    Инверсия контуров
                  </label>
                  <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-slate-400">
                    <input
                      type="checkbox"
                      className="h-3.5 w-3.5 accent-indigo-500"
                      checked={activeLayer.isMirrored}
                      onChange={(event) => patchActiveLayer({ isMirrored: event.target.checked })}
                    />
                    Отзеркалить
                  </label>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <label className="block text-[11px] text-slate-400">
                    Позиция X, px
                    <input
                      type="number"
                      step={1}
                      aria-label="Позиция слоя X"
                      className="mt-1 w-full rounded-md border border-slate-700 bg-[#0b1119] px-2 py-1 text-[11px] tabular-nums text-slate-200 outline-none focus:border-indigo-500"
                      value={Math.round(activeLayer.x)}
                      onChange={(event) =>
                        setActiveLayerCoordinate('x', Number(event.target.value))
                      }
                    />
                  </label>
                  <label className="block text-[11px] text-slate-400">
                    Позиция Y, px
                    <input
                      type="number"
                      step={1}
                      aria-label="Позиция слоя Y"
                      className="mt-1 w-full rounded-md border border-slate-700 bg-[#0b1119] px-2 py-1 text-[11px] tabular-nums text-slate-200 outline-none focus:border-indigo-500"
                      value={Math.round(activeLayer.y)}
                      onChange={(event) =>
                        setActiveLayerCoordinate('y', Number(event.target.value))
                      }
                    />
                  </label>
                </div>

                <label className="block text-[11px] text-slate-400">
                  Масштаб: {Math.round(activeLayer.scale * 100)} %
                  <div className="mt-1 flex items-center gap-2">
                    <input
                      type="range"
                      min={10}
                      max={400}
                      step={1}
                      className="min-w-0 flex-1 accent-indigo-500"
                      value={Math.round(activeLayer.scale * 100)}
                      onChange={(event) =>
                        setActiveLayerScalePercent(Number(event.target.value))
                      }
                    />
                    <input
                      type="number"
                      min={10}
                      max={400}
                      step={1}
                      aria-label="Масштаб слоя, %"
                      className="w-16 rounded-md border border-slate-700 bg-[#0b1119] px-1.5 py-1 text-[11px] tabular-nums text-slate-200 outline-none focus:border-indigo-500"
                      value={Math.round(activeLayer.scale * 100)}
                      onChange={(event) =>
                        setActiveLayerScalePercent(Number(event.target.value))
                      }
                    />
                  </div>
                </label>

                <label className="block text-[11px] text-slate-400">
                  Поворот: {Math.round(activeLayer.rotationDeg)} °
                  <div className="mt-1 flex items-center gap-2">
                    <input
                      type="range"
                      min={-180}
                      max={180}
                      step={1}
                      className="min-w-0 flex-1 accent-indigo-500"
                      value={Math.round(activeLayer.rotationDeg)}
                      onChange={(event) =>
                        setActiveLayerRotationDeg(Number(event.target.value))
                      }
                    />
                    <input
                      type="number"
                      min={-180}
                      max={180}
                      step={1}
                      aria-label="Угол поворота слоя, °"
                      className="w-16 rounded-md border border-slate-700 bg-[#0b1119] px-1.5 py-1 text-[11px] tabular-nums text-slate-200 outline-none focus:border-indigo-500"
                      value={Math.round(activeLayer.rotationDeg)}
                      onChange={(event) =>
                        setActiveLayerRotationDeg(Number(event.target.value))
                      }
                    />
                  </div>
                </label>

                <button
                  type="button"
                  onClick={handleResetActiveLayerTransform}
                  className="flex w-full items-center justify-center gap-1.5 rounded-md border border-slate-700 px-3 py-1.5 text-[11px] text-slate-300 transition-colors hover:bg-slate-800 hover:text-slate-100"
                  title="Вернуть положение (0, 0), масштаб 100 % и поворот 0° (зеркалирование сохраняется)"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  Сбросить трансформацию
                </button>
              </div>
            ) : null}
          </div>

          {/* Правая колонка: экраны, режим окна, сцена */}
          <div className="flex flex-col gap-3">
            <div className="text-xs font-semibold uppercase tracking-wider text-slate-500">
              Экран проекции
            </div>
            <div className="flex gap-2">
              <select
                className="min-w-0 flex-1 rounded-md border border-slate-700 bg-[#0b1119] px-2 py-1.5 text-xs text-slate-200 outline-none focus:border-indigo-500"
                value={displayId}
                onChange={(event) => handleDisplayChange(event.target.value)}
              >
                {displays.length === 0 ? (
                  <option value="">Экраны не найдены</option>
                ) : (
                  displays.map((display, index) => (
                    <option key={display.id} value={display.id}>
                      {display.label || `Экран ${index + 1}`}
                      {display.isPrimary ? ' (основной)' : ''} · {display.size.width}×
                      {display.size.height}
                    </option>
                  ))
                )}
              </select>
              <button
                type="button"
                className="rounded-md border border-slate-700 p-1.5 text-slate-400 transition-colors hover:bg-slate-800 hover:text-slate-200"
                title="Обновить экраны"
                onClick={() => void refreshDisplays()}
              >
                <RefreshCcw className="h-3.5 w-3.5" />
              </button>
            </div>
            {selectedDisplay ? (
              <div className="rounded-md border border-slate-800 bg-[#0b1119] px-2.5 py-2 text-[10px] leading-relaxed text-slate-400">
                <div>
                  Размер дисплея:{' '}
                  <span className="tabular-nums text-slate-300">
                    {selectedDisplay.size.width}×{selectedDisplay.size.height}
                  </span>{' '}
                  · {formatAspectRatio(selectedDisplay)}
                </div>
                <div>
                  Границы (DIP):{' '}
                  <span className="tabular-nums text-slate-300">
                    {selectedDisplay.bounds.x},{selectedDisplay.bounds.y} ·{' '}
                    {selectedDisplay.bounds.width}×{selectedDisplay.bounds.height}
                  </span>
                </div>
                <div>
                  Масштаб: <span className="tabular-nums text-slate-300">{Math.round(selectedDisplay.scaleFactor * 100)}%</span>{' '}
                  (DPR {selectedDisplay.scaleFactor}) · рабочая область{' '}
                  <span className="tabular-nums text-slate-300">
                    {selectedDisplay.workArea.width}×{selectedDisplay.workArea.height}
                  </span>
                </div>
              </div>
            ) : null}

            <div className="flex gap-1">
              {WINDOW_MODES.map((mode) => (
                <button
                  key={mode.key}
                  type="button"
                  className={`flex-1 rounded px-2 py-1.5 text-[11px] transition-colors ${
                    windowMode === mode.key
                      ? 'bg-indigo-500 text-white'
                      : 'bg-slate-800 text-slate-400 hover:text-slate-200'
                  }`}
                  onClick={() => handleWindowModeChange(mode.key)}
                >
                  {mode.label}
                </button>
              ))}
            </div>

            <div className="flex flex-col gap-1.5">
              <button
                type="button"
                className="rounded-md bg-indigo-500 px-3 py-2 text-xs font-medium text-white transition-colors hover:bg-indigo-400"
                onClick={() => void handleOpenOnDisplay()}
                title="Открыть окно проекции на выбранном дисплее или перенести уже открытое окно на него"
              >
                {windowOpen ? 'Переместить / обновить окно' : 'Вывести на экран'}
              </button>
              <div className="text-[10px] leading-relaxed text-slate-500">
                {windowMode === 'windowed'
                  ? 'Оконный режим: окно можно перемещать за системную строку заголовка; пропорции полотна сохраняются.'
                  : windowMode === 'borderless'
                    ? 'Без рамки: окно занимает выбранный дисплей. Перемещайте его за плашку «Перетащить окно» сверху на экране проекции или верните кнопкой «В окно».'
                    : 'Полноэкранный режим: окно занимает выбранный дисплей целиком. Esc выходит из полноэкранного режима.'}
              </div>
              <div className="flex gap-1.5">
                <button
                  type="button"
                  className="flex-1 rounded-md border border-slate-700 px-3 py-2 text-xs text-slate-300 transition-colors hover:bg-slate-800"
                  onClick={onQuickFullscreen}
                  title="Прежний быстрый полноэкранный режим в этом окне"
                >
                  На весь этот экран
                </button>
                <button
                  type="button"
                  className="flex-1 rounded-md border border-slate-700 px-3 py-2 text-xs text-slate-300 transition-colors hover:bg-slate-800 hover:text-rose-400 disabled:opacity-40"
                  onClick={() => {
                    bridge.close();
                    dispatchWindowState({ type: 'closed' });
                  }}
                  disabled={!windowOpen}
                >
                  Закрыть окно проекции
                </button>
              </div>
              <div className="text-[10px] text-slate-500">
                {windowOpen
                  ? 'Окно проекции открыто — изменения видны сразу.'
                  : 'Окно проекции закрыто.'}
              </div>
            </div>

            <div className="h-px bg-slate-800" />

            <div className="text-xs font-semibold uppercase tracking-wider text-slate-500">
              Сцена
            </div>
            <div className="flex gap-1">
              <button
                type="button"
                className={`flex-1 rounded px-2 py-1.5 text-[11px] transition-colors ${
                  scene.background === 'black'
                    ? 'bg-indigo-500 text-white'
                    : 'bg-slate-800 text-slate-400 hover:text-slate-200'
                }`}
                onClick={() => patchScene(setProjectorBackground(sceneRef.current, 'black'))}
              >
                Чёрный фон
              </button>
              <button
                type="button"
                className={`flex-1 rounded px-2 py-1.5 text-[11px] transition-colors ${
                  scene.background === 'white'
                    ? 'bg-indigo-500 text-white'
                    : 'bg-slate-800 text-slate-400 hover:text-slate-200'
                }`}
                onClick={() => patchScene(setProjectorBackground(sceneRef.current, 'white'))}
              >
                Белый фон
              </button>
            </div>

            <label className="flex cursor-pointer items-center gap-2 text-[11px] text-slate-400">
              <input
                type="checkbox"
                className="h-3.5 w-3.5 accent-indigo-500"
                checked={scene.hideOverlayUi}
                onChange={(event) =>
                  patchScene(setProjectorOverlayUiHidden(sceneRef.current, event.target.checked))
                }
              />
              Скрыть кнопки на экране проекции
            </label>

            <label className="flex cursor-pointer items-center gap-2 text-[11px] text-slate-400">
              <input
                type="checkbox"
                className="h-3.5 w-3.5 accent-indigo-500"
                checked={scene.showGuides}
                onChange={(event) => handleToggleShowGuides(event.target.checked)}
              />
              Показать разметку на проекции (сетка/крест/круги)
            </label>
            {scene.showGuides ? (
              <div className="rounded-md border border-slate-800 bg-[#0b1119] px-2.5 py-2">
                <div className="grid grid-cols-2 gap-x-3 gap-y-1">
                  <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-slate-400">
                    <input
                      type="checkbox"
                      className="h-3.5 w-3.5 accent-indigo-500"
                      checked={guides.gridEnabled}
                      onChange={(event) =>
                        applyGuides({ ...guides, gridEnabled: event.target.checked })
                      }
                    />
                    Сетка
                  </label>
                  <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-slate-400">
                    <input
                      type="checkbox"
                      className="h-3.5 w-3.5 accent-indigo-500"
                      checked={guides.crossEnabled}
                      onChange={(event) =>
                        applyGuides({ ...guides, crossEnabled: event.target.checked })
                      }
                    />
                    Крест и диагонали
                  </label>
                  <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-slate-400">
                    <input
                      type="checkbox"
                      className="h-3.5 w-3.5 accent-indigo-500"
                      checked={guides.circlesEnabled}
                      onChange={(event) =>
                        applyGuides({ ...guides, circlesEnabled: event.target.checked })
                      }
                    />
                    Окружности
                  </label>
                  <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-slate-400">
                    <input
                      type="checkbox"
                      className="h-3.5 w-3.5 accent-indigo-500"
                      checked={guides.angledEnabled}
                      onChange={(event) =>
                        applyGuides({ ...guides, angledEnabled: event.target.checked })
                      }
                    />
                    Наклонные
                  </label>
                </div>
                <div className="mt-1.5 text-[10px] leading-tight text-slate-600">
                  Шаг, угол и цвет разметки настраиваются в меню «Слои / Разметка» на холсте.
                  Разметка проходит через ту же перспективную коррекцию, что и изображение.
                </div>
              </div>
            ) : null}

            <div className="h-px bg-slate-800" />

            <div className="text-xs font-semibold uppercase tracking-wider text-slate-500">
              Настройка проектора (Keystone)
            </div>
            <label className="flex cursor-pointer items-center gap-2 text-[11px] text-slate-400">
              <input
                type="checkbox"
                className="h-3.5 w-3.5 accent-indigo-500"
                checked={calibration.enabled}
                onChange={(event) =>
                  updateCalibration(
                    setProjectorCalibrationEnabled(
                      sceneRef.current.calibration,
                      event.target.checked,
                    ),
                  )
                }
              />
              Коррекция перспективы (keystone) включена
            </label>
            <label className="flex cursor-pointer items-center gap-2 text-[11px] text-slate-400">
              <input
                type="checkbox"
                className="h-3.5 w-3.5 accent-indigo-500"
                checked={calibrationAdjusting}
                onChange={(event) => {
                  const checked = event.target.checked;
                  setCalibrationAdjusting(checked);
                  if (checked && !sceneRef.current.calibration.enabled) {
                    updateCalibration(
                      setProjectorCalibrationEnabled(sceneRef.current.calibration, true),
                    );
                  }
                }}
              />
              Настройка проектора: перетаскивать углы в превью
            </label>
            <label className="flex cursor-pointer items-center gap-2 text-[11px] text-slate-400">
              <input
                type="checkbox"
                className="h-3.5 w-3.5 accent-indigo-500"
                checked={calibration.showGrid}
                onChange={(event) =>
                  updateCalibration(
                    setProjectorCalibrationGrid(
                      sceneRef.current.calibration,
                      event.target.checked,
                    ),
                  )
                }
              />
              Калибровочная сетка (превью и проекция)
            </label>
            <div className="flex gap-1.5">
              {calibrationAdjusting ? (
                <button
                  type="button"
                  className="flex flex-1 items-center justify-center gap-1.5 rounded-md border border-indigo-500/60 bg-indigo-500/15 px-3 py-1.5 text-[11px] text-indigo-200 transition-colors hover:bg-indigo-500/25"
                  onClick={() => {
                    setCalibrationAdjusting(false);
                    cornerDragRef.current = null;
                  }}
                >
                  Завершить настройку
                </button>
              ) : null}
              <button
                type="button"
                className="flex flex-1 items-center justify-center gap-1.5 rounded-md border border-slate-700 px-3 py-1.5 text-[11px] text-slate-300 transition-colors hover:bg-slate-800 hover:text-slate-100"
                onClick={() => {
                  setCalibrationAdjusting(false);
                  cornerDragRef.current = null;
                  updateCalibration(resetProjectorCalibration(sceneRef.current.calibration));
                }}
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Сбросить углы
              </button>
            </div>
            {calibrationAdjusting ? (
              <div className="text-[10px] leading-relaxed text-cyan-300/80">
                Перетаскивайте четыре угла в превью слева. Порядок: верхний левый, верхний
                правый, нижний правый, нижний левый. Для выравнивания включите калибровочную
                сетку; после настройки нажмите «Завершить настройку».
              </div>
            ) : (
              <div className="text-[10px] leading-relaxed text-slate-500">
                Для обычной проекции режим настройки углов и сетку можно выключить — коррекция
                перспективы продолжит работать.
              </div>
            )}

            <div className="h-px bg-slate-800" />

            <button
              type="button"
              onClick={handleResetSettings}
              className="flex w-full items-center justify-center gap-1.5 rounded-md border border-rose-800/70 px-3 py-2 text-xs font-medium text-rose-300 transition-colors hover:bg-rose-950/40"
              title="Вернуть фон, разметку, Keystone и калибровку к значениям по умолчанию. Слои, изображения, проекты и геометрия слоёв не затрагиваются."
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Сбросить настройки
            </button>

            <div className="rounded-lg border border-slate-800 bg-[#0b1119] p-2.5 text-[10px] leading-relaxed text-slate-500">
              Слой №1 создаётся из текущего эскиза TuftLab (контуры и цвета пряжи обновляются
              автоматически). На экране проекции: перетаскивание слоя, панорамирование
              пустого места, H — показать/скрыть кнопки, Esc — выход из фулскрина и закрытие.
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
