/**
 * Чистые функции сцены многоэкранного проектора 2.0:
 * - создание/изменение слоёв-картинок (неизменяемые операции над состоянием);
 * - выбор data:URL слоя по режиму просмотра;
 * - отрисовка сцены на Canvas и тест попадания по слоям;
 * - мост связи пульта и окна проекции (Electron IPC или BroadcastChannel).
 *
 * Никакой математики вне чистых функций: компоненты только вызывают их.
 */
import type {
  ProjectorDisplayInfo,
  ProjectorLayer,
  ProjectorLayerViewMode,
  ProjectorOpenParams,
  ProjectorSceneState,
  ProjectorStageDisplayGeometry,
  ProjectorSyncOptions,
  ProjectorWindowMode,
} from '../types';
import { buildGuideGeometry, createDefaultGuideSettings, drawGuideGeometry, normalizeGuideSettings } from './guideOverlay';
import type { GuideBox } from './guideOverlay';
import {
  createDefaultProjectorCalibration,
  normalizeProjectorCalibration,
} from './projectorCalibration';

/* ------------------------------------------------------------------ */
/*  Создание и изменение слоёв                                         */
/* ------------------------------------------------------------------ */

/** Параметры нового слоя (все поля, кроме имени, имеют значения по умолчанию). */
export interface CreateProjectorLayerParams {
  id?: string;
  name: string;
  originalDataUrl: string;
  yarnDataUrl?: string;
  contoursDarkDataUrl?: string;
  contoursLightDataUrl?: string;
  viewMode?: ProjectorLayerViewMode;
  x?: number;
  y?: number;
  scale?: number;
  rotationDeg?: number;
  isMirrored?: boolean;
  invertContours?: boolean;
  visible?: boolean;
}

/** Создаёт слой с значениями по умолчанию. */
export function createProjectorLayer(params: CreateProjectorLayerParams): ProjectorLayer {
  return {
    id: params.id ?? 'layer-1',
    name: params.name,
    x: params.x ?? 0,
    y: params.y ?? 0,
    scale: params.scale ?? 1,
    rotationDeg: params.rotationDeg ?? 0,
    isMirrored: params.isMirrored ?? false,
    viewMode: params.viewMode ?? 'original',
    invertContours: params.invertContours ?? false,
    visible: params.visible ?? true,
    originalDataUrl: params.originalDataUrl,
    yarnDataUrl: params.yarnDataUrl ?? '',
    contoursDarkDataUrl: params.contoursDarkDataUrl ?? '',
    contoursLightDataUrl: params.contoursLightDataUrl ?? '',
  };
}

/** Пустая сцена (чёрный фон, без слоёв, разметка выключена). */
export function createEmptyProjectorScene(): ProjectorSceneState {
  return {
    background: 'black',
    hideOverlayUi: false,
    showGuides: false,
    guides: createDefaultGuideSettings(),
    guidesBoxCm: { widthCm: 0, heightCm: 0 },
    guidesRugNorm: { x: 0, y: 0, width: 1, height: 1 },
    calibration: createDefaultProjectorCalibration(),
    layers: [],
    activeLayerId: null,
  };
}

/**
 * Следующий свободный идентификатор вида `layer-N` (N = максимум + 1).
 * Независит от порядка слоёв и игнорирует нестандартные id.
 */
export function nextProjectorLayerId(layers: readonly ProjectorLayer[]): string {
  let max = 0;
  for (const layer of layers) {
    const match = /^layer-(\d+)$/.exec(layer.id);
    if (match) max = Math.max(max, Number(match[1]));
  }
  return `layer-${max + 1}`;
}

/** Идентификатор автоматического слоя №1 (текущий эскиз TuftLab). */
export const PROJECTOR_BASE_LAYER_ID = 'layer-1';

/** data:URL-ы базового слоя, которые обновляются при смене эскиза. */
export interface ProjectorBaseLayerDataUrls {
  originalDataUrl: string;
  yarnDataUrl: string;
  contoursDarkDataUrl: string;
  contoursLightDataUrl: string;
}

/** Параметры вставки/обновления базового слоя (BUG-21). */
export interface UpsertProjectorBaseLayerOptions {
  /** Масштаб при создании отсутствующего слоя (по умолчанию 1). */
  createScale?: number;
  /** Имя слоя при создании. */
  name?: string;
}

/**
 * Вставляет или обновляет слой «Эскиз TuftLab» (id `layer-1`).
 *
 * - слой отсутствует → создаётся первым в списке (повторно не дублируется);
 * - слой есть → обновляются только data:URL содержимого: пользовательская
 *   геометрия (позиция, масштаб, поворот, зеркало, режим, видимость) не
 *   трогается даже при смене исходного изображения;
 * - изменений нет → возвращается исходная сцена (без лишних ререндеров).
 */
export function upsertProjectorBaseLayer(
  scene: ProjectorSceneState,
  dataUrls: ProjectorBaseLayerDataUrls,
  options: UpsertProjectorBaseLayerOptions = {},
): ProjectorSceneState {
  const existing = scene.layers.find((layer) => layer.id === PROJECTOR_BASE_LAYER_ID);
  if (!existing) {
    const layer = createProjectorLayer({
      id: PROJECTOR_BASE_LAYER_ID,
      name: options.name ?? 'Эскиз TuftLab',
      viewMode: 'original',
      scale: options.createScale ?? 1,
      ...dataUrls,
    });
    return {
      ...scene,
      layers: [layer, ...scene.layers],
      activeLayerId: scene.activeLayerId ?? layer.id,
    };
  }
  const urlsChanged =
    existing.originalDataUrl !== dataUrls.originalDataUrl ||
    existing.yarnDataUrl !== dataUrls.yarnDataUrl ||
    existing.contoursDarkDataUrl !== dataUrls.contoursDarkDataUrl ||
    existing.contoursLightDataUrl !== dataUrls.contoursLightDataUrl;
  if (!urlsChanged) return scene;
  const layers = scene.layers.map((layer) =>
    layer.id === PROJECTOR_BASE_LAYER_ID ? { ...layer, ...dataUrls } : layer,
  );
  return { ...scene, layers };
}

/** Добавляет слой в конец списка (слой становится верхним). */
export function addProjectorLayer(
  scene: ProjectorSceneState,
  layer: ProjectorLayer,
): ProjectorSceneState {
  return { ...scene, layers: [...scene.layers, layer], activeLayerId: layer.id };
}

/** Удаляет слой; выделение переходит на предыдущий слой (или null). */
export function removeProjectorLayer(
  scene: ProjectorSceneState,
  id: string,
): ProjectorSceneState {
  const layers = scene.layers.filter((layer) => layer.id !== id);
  let activeLayerId = scene.activeLayerId;
  if (activeLayerId === id) {
    activeLayerId = layers.length > 0 ? layers[layers.length - 1].id : null;
  }
  return { ...scene, layers, activeLayerId };
}

/** Дублирует слой (копия идёт верхним слоем, сдвигается вправо на 40 px). */
export function duplicateProjectorLayer(
  scene: ProjectorSceneState,
  id: string,
): ProjectorSceneState {
  const index = scene.layers.findIndex((layer) => layer.id === id);
  if (index < 0) return scene;
  const source = scene.layers[index];
  const copy: ProjectorLayer = {
    ...source,
    id: nextProjectorLayerId(scene.layers),
    name: `${source.name} (копия)`,
    x: source.x + 40,
    y: source.y + 40,
  };
  const layers = [...scene.layers];
  layers.splice(index + 1, 0, copy);
  return { ...scene, layers, activeLayerId: copy.id };
}

/** Обновляет поля выбранного слоя (id не меняется). */
export function updateProjectorLayer(
  scene: ProjectorSceneState,
  id: string,
  patch: Partial<Omit<ProjectorLayer, 'id'>>,
): ProjectorSceneState {
  let changed = false;
  const layers = scene.layers.map((layer) => {
    if (layer.id !== id) return layer;
    changed = true;
    return { ...layer, ...patch };
  });
  if (!changed) return scene;
  return { ...scene, layers };
}

/** Выделяет слой на пульте. */
export function setActiveProjectorLayer(
  scene: ProjectorSceneState,
  id: string | null,
): ProjectorSceneState {
  if (id !== null && !scene.layers.some((layer) => layer.id === id)) return scene;
  if (scene.activeLayerId === id) return scene;
  return { ...scene, activeLayerId: id };
}

/** Переключает видимость слоя. */
export function toggleProjectorLayerVisible(
  scene: ProjectorSceneState,
  id: string,
): ProjectorSceneState {
  return updateProjectorLayer(scene, id, {
    visible: !scene.layers.some((layer) => layer.id === id && layer.visible),
  });
}

/** Меняет фон сцены. */
export function setProjectorBackground(
  scene: ProjectorSceneState,
  background: 'black' | 'white',
): ProjectorSceneState {
  if (scene.background === background) return scene;
  return { ...scene, background };
}

/** Переключает «Скрыть кнопки на экране проекции» (совместимый toggle). */
export function toggleProjectorOverlayUi(scene: ProjectorSceneState): ProjectorSceneState {
  return setProjectorOverlayUiHidden(scene, !scene.hideOverlayUi);
}

/**
 * Явная установка постоянной видимости кнопок Stage Window (BUG-22).
 * Это конфигурация сцены, а не временный импульс: mousemove/uiPulse не
 * должны её переопределять.
 */
export function setProjectorOverlayUiHidden(
  scene: ProjectorSceneState,
  hidden: boolean,
): ProjectorSceneState {
  const nextHidden = hidden === true;
  if (scene.hideOverlayUi === nextHidden) return scene;
  return { ...scene, hideOverlayUi: nextHidden };
}

/** Явная команда «Показать кнопки» на экране проекции. */
export function showProjectorOverlayUi(scene: ProjectorSceneState): ProjectorSceneState {
  return setProjectorOverlayUiHidden(scene, false);
}

/** Явная команда «Скрыть кнопки» на экране проекции. */
export function hideProjectorOverlayUi(scene: ProjectorSceneState): ProjectorSceneState {
  return setProjectorOverlayUiHidden(scene, true);
}

/* ------------------------------------------------------------------ */
/*  Выбор изображения слоя                                             */
/* ------------------------------------------------------------------ */

/**
 * data:URL слоя для его режима просмотра. Если растр слоя не готов
 * (например, добавлен пользовательский файл без отдельных контуров),
 * происходит мягкое откатывание на оригинал — слой никогда не «пустой».
 */
export function getProjectorLayerDataUrl(layer: ProjectorLayer): string {
  if (layer.viewMode === 'yarn') {
    return layer.yarnDataUrl || layer.originalDataUrl;
  }
  if (layer.viewMode === 'contours') {
    const contours = layer.invertContours ? layer.contoursLightDataUrl : layer.contoursDarkDataUrl;
    return contours || layer.originalDataUrl;
  }
  return layer.originalDataUrl;
}

/* ------------------------------------------------------------------ */
/*  Нормализация состояния из IPC                                      */
/* ------------------------------------------------------------------ */

function normalizeLayer(raw: unknown): ProjectorLayer | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const layer = raw as Record<string, unknown>;
  if (typeof layer.id !== 'string' || layer.id === '') return null;
  if (typeof layer.name !== 'string') return null;
  if (typeof layer.originalDataUrl !== 'string') return null;

  const numberOr = (value: unknown, fallback: number): number =>
    typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  const boolOr = (value: unknown, fallback: boolean): boolean =>
    typeof value === 'boolean' ? value : fallback;
  const viewMode: ProjectorLayerViewMode =
    layer.viewMode === 'contours' || layer.viewMode === 'yarn' || layer.viewMode === 'original'
      ? layer.viewMode
      : 'original';

  return {
    id: layer.id,
    name: layer.name,
    x: numberOr(layer.x, 0),
    y: numberOr(layer.y, 0),
    scale: numberOr(layer.scale, 1),
    rotationDeg: numberOr(layer.rotationDeg, 0),
    isMirrored: boolOr(layer.isMirrored, false),
    viewMode,
    invertContours: boolOr(layer.invertContours, false),
    visible: boolOr(layer.visible, true),
    originalDataUrl: layer.originalDataUrl,
    yarnDataUrl: typeof layer.yarnDataUrl === 'string' ? layer.yarnDataUrl : '',
    contoursDarkDataUrl:
      typeof layer.contoursDarkDataUrl === 'string' ? layer.contoursDarkDataUrl : '',
    contoursLightDataUrl:
      typeof layer.contoursLightDataUrl === 'string' ? layer.contoursLightDataUrl : '',
  };
}

/**
 * Строгая проверка состояния сцены, пришедшего из IPC: битые поля
 * отбрасываются, непригодное состояние — null. Гарантирует, что окно
 * проекции не упадёт на неожиданных данных.
 */
export function normalizeProjectorScene(raw: unknown): ProjectorSceneState | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const scene = raw as Record<string, unknown>;
  if (!Array.isArray(scene.layers)) return null;

  const layers: ProjectorLayer[] = [];
  for (const layerRaw of scene.layers) {
    const layer = normalizeLayer(layerRaw);
    if (layer) layers.push(layer);
  }

  const activeLayerId =
    typeof scene.activeLayerId === 'string' &&
    layers.some((layer) => layer.id === scene.activeLayerId)
      ? scene.activeLayerId
      : layers.length > 0
        ? layers[layers.length - 1].id
        : null;

  const boxCm = typeof scene.guidesBoxCm === 'object' && scene.guidesBoxCm !== null
    ? (scene.guidesBoxCm as Record<string, unknown>)
    : null;
  const rugNorm =
    typeof scene.guidesRugNorm === 'object' && scene.guidesRugNorm !== null
      ? (scene.guidesRugNorm as Record<string, unknown>)
      : null;
  const normNumber = (value: unknown, fallback: number): number =>
    typeof value === 'number' && Number.isFinite(value) ? value : fallback;

  return {
    background: scene.background === 'white' ? 'white' : 'black',
    hideOverlayUi: scene.hideOverlayUi === true,
    showGuides: scene.showGuides === true,
    guides: normalizeGuideSettings(scene.guides),
    guidesBoxCm: {
      widthCm: boxCm ? Math.max(0, normNumber(boxCm.widthCm, 0)) : 0,
      heightCm: boxCm ? Math.max(0, normNumber(boxCm.heightCm, 0)) : 0,
    },
    guidesRugNorm: {
      x: rugNorm ? Math.min(1, Math.max(0, normNumber(rugNorm.x, 0))) : 0,
      y: rugNorm ? Math.min(1, Math.max(0, normNumber(rugNorm.y, 0))) : 0,
      width: rugNorm ? Math.min(1, Math.max(0.01, normNumber(rugNorm.width, 1))) : 1,
      height: rugNorm ? Math.min(1, Math.max(0.01, normNumber(rugNorm.height, 1))) : 1,
    },
    calibration: normalizeProjectorCalibration(scene.calibration),
    layers,
    activeLayerId,
  };
}

/* ------------------------------------------------------------------ */
/*  Вид сцены: зум, отрисовка, тест попадания                          */
/* ------------------------------------------------------------------ */

/** Вид (камера) сцены: масштаб и панорамирование экрана. */
export interface ProjectorView {
  zoom: number;
  panX: number;
  panY: number;
}

/** Загруженное изображение слоя и его натуральный размер, px. */
export interface ProjectorImageEntry {
  source: CanvasImageSource;
  width: number;
  height: number;
}

/** Резолвер data:URL → загруженное изображение (или null, если не готово). */
export type ProjectorImageResolver = (dataUrl: string) => ProjectorImageEntry | null;

/** Параметры отрисовки сцены. */
export interface ProjectorDrawParams {
  ctx: CanvasRenderingContext2D;
  scene: ProjectorSceneState;
  /** Размер холста, px. */
  width: number;
  height: number;
  view: ProjectorView;
  imageFor: ProjectorImageResolver;
  /** Обводить рамкой выделенный слой (превью пульта). */
  highlightActive?: boolean;
  /** Плотность пикселей устройства (для постоянной толщины линий разметки). */
  dpr?: number;
}

/**
 * Прямоугольник ковра в координатах сцены для разметки: привязывается к
 * слою №1 (или первому слою) с учётом нормализованного ковра внутри
 * картинки; без слоёв — ко всему экрану. null — габариты в см не заданы.
 */
export function projectorGuidesBox(
  scene: ProjectorSceneState,
  width: number,
  height: number,
  imageFor: ProjectorImageResolver,
): GuideBox | null {
  const { widthCm, heightCm } = scene.guidesBoxCm;
  if (!(widthCm > 0) || !(heightCm > 0)) return null;

  const anchor = scene.layers.find((layer) => layer.id === 'layer-1') ?? scene.layers[0] ?? null;
  if (anchor) {
    const entry = imageFor(getProjectorLayerDataUrl(anchor));
    if (entry && entry.width > 0 && entry.height > 0) {
      const drawnWidth = entry.width * Math.abs(anchor.scale);
      const drawnHeight = entry.height * Math.abs(anchor.scale);
      const norm = scene.guidesRugNorm;
      return {
        x: anchor.x - drawnWidth / 2 + norm.x * drawnWidth,
        y: anchor.y - drawnHeight / 2 + norm.y * drawnHeight,
        width: drawnWidth * norm.width,
        height: drawnHeight * norm.height,
        widthCm,
        heightCm,
      };
    }
  }
  return { x: -width / 2, y: -height / 2, width, height, widthCm, heightCm };
}

/** Калибровочная сетка поверх исходного кадра (до перспективной коррекции). */
function drawProjectorCalibrationGrid(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
): void {
  if (width <= 0 || height <= 0) return;
  ctx.save();
  const divisions = 8;
  ctx.lineWidth = 1;
  ctx.strokeStyle = 'rgba(56, 189, 248, 0.55)';
  ctx.beginPath();
  for (let i = 1; i < divisions; i++) {
    const t = i / divisions;
    ctx.moveTo(t * width, 0);
    ctx.lineTo(t * width, height);
    ctx.moveTo(0, t * height);
    ctx.lineTo(width, t * height);
  }
  ctx.stroke();

  ctx.strokeStyle = 'rgba(56, 189, 248, 0.3)';
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(width, height);
  ctx.moveTo(width, 0);
  ctx.lineTo(0, height);
  ctx.stroke();

  ctx.strokeStyle = 'rgba(248, 250, 252, 0.9)';
  ctx.lineWidth = 2;
  ctx.strokeRect(1, 1, Math.max(0, width - 2), Math.max(0, height - 2));
  ctx.restore();
}

/**
 * Рисует сцену: фон, затем каждый видимый слой (сдвиг → поворот → масштаб
 * → зеркало) с общим видом-камерой. Один и тот же рисунок получают
 * окно проекции и превью пульта — они всегда совпадают.
 */
export function drawProjectorScene(params: ProjectorDrawParams): void {
  const { ctx, scene, width, height, view, imageFor, highlightActive } = params;
  const dpr = params.dpr ?? 1;
  ctx.save();
  ctx.fillStyle = scene.background === 'white' ? '#ffffff' : '#000000';
  ctx.fillRect(0, 0, width, height);

  ctx.translate(width / 2 + view.panX, height / 2 + view.panY);
  ctx.scale(view.zoom, view.zoom);

  for (const layer of scene.layers) {
    if (!layer.visible) continue;
    const entry = imageFor(getProjectorLayerDataUrl(layer));
    if (!entry || entry.width <= 0 || entry.height <= 0) continue;

    ctx.save();
    ctx.translate(layer.x, layer.y);
    if (layer.rotationDeg !== 0) {
      ctx.rotate((layer.rotationDeg * Math.PI) / 180);
    }
    const mirror = layer.isMirrored ? -1 : 1;
    ctx.scale(layer.scale * mirror, layer.scale);
    ctx.drawImage(
      entry.source,
      -entry.width / 2,
      -entry.height / 2,
      entry.width,
      entry.height,
    );
    ctx.restore();

    if (highlightActive && layer.id === scene.activeLayerId) {
      ctx.save();
      ctx.translate(layer.x, layer.y);
      if (layer.rotationDeg !== 0) {
        ctx.rotate((layer.rotationDeg * Math.PI) / 180);
      }
      ctx.strokeStyle = 'rgba(99, 102, 241, 0.9)';
      ctx.lineWidth = 2 / view.zoom;
      ctx.setLineDash([8 / view.zoom, 6 / view.zoom]);
      const halfW = (entry.width * layer.scale) / 2;
      const halfH = (entry.height * layer.scale) / 2;
      ctx.strokeRect(-halfW, -halfH, halfW * 2, halfH * 2);
      ctx.restore();
    }
  }

  /* Вспомогательная разметка (сетка/крест/круги/наклонные) поверх слоёв. */
  if (scene.showGuides) {
    const guidesBox = projectorGuidesBox(scene, width, height, imageFor);
    if (guidesBox) {
      const geometry = buildGuideGeometry(scene.guides, guidesBox);
      const screenPx = view.zoom * dpr;
      drawGuideGeometry({
        ctx,
        geometry,
        color: scene.guides.color,
        opacity: scene.guides.opacity,
        lineWidth: 1.5 / Math.max(screenPx, 1e-6),
        fontSize: 12 / Math.max(screenPx, 1e-6),
      });
    }
  }

  ctx.restore();

  if (scene.calibration?.showGrid === true) {
    drawProjectorCalibrationGrid(ctx, width, height);
  }
}

/** Параметры теста попадания. */
export interface ProjectorHitTestParams {
  scene: ProjectorSceneState;
  width: number;
  height: number;
  view: ProjectorView;
  imageFor: ProjectorImageResolver;
  /** Координаты указателя на холсте, px. */
  px: number;
  py: number;
}

/**
 * Возвращает верхний слой, попавший под указатель, либо null (пустой фон —
 * тогда начинается панорамирование). Учитывает сдвиг, поворот, масштаб
 * и зеркалирование слоя.
 */
export function hitTestProjectorLayer(params: ProjectorHitTestParams): ProjectorLayer | null {
  const { scene, width, height, view, imageFor, px, py } = params;
  const sceneX = (px - width / 2 - view.panX) / view.zoom;
  const sceneY = (py - height / 2 - view.panY) / view.zoom;

  for (let i = scene.layers.length - 1; i >= 0; i--) {
    const layer = scene.layers[i];
    if (!layer.visible) continue;
    const entry = imageFor(getProjectorLayerDataUrl(layer));
    if (!entry || entry.width <= 0 || entry.height <= 0) continue;
    if (layer.scale === 0) continue;

    const dx = sceneX - layer.x;
    const dy = sceneY - layer.y;
    const cos = Math.cos((layer.rotationDeg * Math.PI) / 180);
    const sin = Math.sin((layer.rotationDeg * Math.PI) / 180);
    /* Обратный поворот, затем обратный масштаб и зеркало. */
    let localX = (dx * cos + dy * sin) / layer.scale;
    const localY = (-dx * sin + dy * cos) / layer.scale;
    if (layer.isMirrored) localX = -localX;

    if (Math.abs(localX) <= entry.width / 2 && Math.abs(localY) <= entry.height / 2) {
      return layer;
    }
  }
  return null;
}

/* ------------------------------------------------------------------ */
/*  Мост пульта и окна проекции                                        */
/* ------------------------------------------------------------------ */

/** Тип обработчика состояния сцены. */
export type ProjectorStateHandler = (state: ProjectorSceneState) => void;

/** Мост связи главного окна и окна проекции. */
export interface ProjectorBridge {
  /** Список дисплеев (в браузере — одно виртуальное окно). */
  getDisplays: () => Promise<ProjectorDisplayInfo[]>;
  /** Открыть/обновить окно проекции. */
  open: (params: ProjectorOpenParams) => Promise<boolean>;
  /** Переключить режим уже открытого окна проекции. */
  setWindowMode: (mode: ProjectorWindowMode) => Promise<boolean>;
  /** Пульт → окно проекции: новое состояние сцены. */
  sync: (state: ProjectorSceneState, options?: ProjectorSyncOptions) => void;
  /** Окно проекции → пульт: состояние изменилось перетаскиванием/зумом. */
  push: (state: ProjectorSceneState) => void;
  /** Окно проекции просит прислать актуальное состояние. */
  requestState: () => void;
  /** Закрыть окно проекции. */
  close: () => void;
  /** Выйти из полноэкранного режима; true — если окно было в фулскрине. */
  exitFullscreen: () => Promise<boolean>;
  /** Подписка на состояние сцены (получает окно проекции). */
  onState: (handler: ProjectorStateHandler) => () => void;
  /** Подписка на состояние из окна проекции (получает пульт). */
  onStageState: (handler: ProjectorStateHandler) => () => void;
  /** Подписка на закрытие окна проекции. */
  onClosed: (handler: () => void) => () => void;
  /** Подписка на запрос состояния (в браузере; в Electron отвечает main). */
  onRequest: (handler: () => void) => () => void;
  /** Подписка на «закрой окно проекции» (в браузере; в Electron закрывает main). */
  onCloseRequest: (handler: () => void) => () => void;
  /** Подписка на изменение списка/параметров дисплеев. */
  onDisplaysChanged: (handler: () => void) => () => void;
  /** Фактическая геометрия дисплея Stage Window (Electron; null — браузер). */
  getStageDisplayGeometry: () => Promise<ProjectorStageDisplayGeometry | null>;
  /** Подписка Stage на перенос окна на другой дисплей/изменение его bounds. */
  onStageDisplayGeometry: (
    handler: (geometry: ProjectorStageDisplayGeometry) => void,
  ) => () => void;
  /** Подписка на изменение фактического режима окна проекции. */
  onWindowModeChanged: (handler: (mode: ProjectorWindowMode) => void) => () => void;
  /** Сообщает пульту, что окно проекции закрылось (в браузере). */
  notifyClosed: () => void;
}

/** Имя BroadcastChannel для браузерного режима (без Electron). */
const PROJECTOR_CHANNEL = 'tuftlab-projector';

type ChannelMessage =
  | { kind: 'state'; state: ProjectorSceneState; skipStage?: boolean }
  | { kind: 'stageState'; state: ProjectorSceneState }
  | { kind: 'request' }
  | { kind: 'close' }
  | { kind: 'closed' };

/** Признак режима окна проекции (?mode=projector). */
export function isProjectorStageWindow(): boolean {
  if (typeof window === 'undefined') return false;
  return new URLSearchParams(window.location.search).get('mode') === 'projector';
}

/**
 * Мост сцены проектора: в Electron — через IPC (preload), в браузере —
 * через BroadcastChannel между вкладками одного приложения.
 * Канал создаётся лениво, чтобы не накапливать подписки при перерисовках.
 */
export function createProjectorBridge(): ProjectorBridge {
  const api = typeof window !== 'undefined' ? window.api : undefined;

  if (api) {
    return {
      getDisplays: () => api.projectorGetDisplays(),
      open: (params) => api.projectorOpen(params),
      setWindowMode: (mode) => api.projectorSetWindowMode(mode),
      sync: (state, options) => void api.projectorSyncState(state, options),
      push: (state) => void api.projectorPushState(state),
      requestState: () => void api.projectorRequestState(),
      close: () => void api.projectorClose(),
      exitFullscreen: () => api.projectorExitFullscreen(),
      onState: (handler) => api.onProjectorState(handler),
      onStageState: (handler) => api.onProjectorStageState(handler),
      onClosed: (handler) => api.onProjectorClosed(handler),
      onRequest: () => () => undefined,
      onCloseRequest: () => () => undefined,
      onDisplaysChanged: (handler) => api.onProjectorDisplaysChanged(handler),
      getStageDisplayGeometry: () => api.projectorGetDisplayGeometry(),
      onStageDisplayGeometry: (handler) => api.onProjectorDisplayGeometry(handler),
      onWindowModeChanged: (handler) => api.onProjectorWindowModeChanged(handler),
      notifyClosed: () => undefined,
    };
  }

  let channel: BroadcastChannel | null = null;
  const getChannel = (): BroadcastChannel | null => {
    if (typeof BroadcastChannel === 'undefined') return null;
    if (!channel) channel = new BroadcastChannel(PROJECTOR_CHANNEL);
    return channel;
  };
  const post = (message: ChannelMessage): void => {
    getChannel()?.postMessage(message);
  };
  const subscribe = (
    kinds: readonly ChannelMessage['kind'][],
    handler: (message: ChannelMessage) => void,
  ): (() => void) => {
    const target = getChannel();
    if (!target) return () => undefined;
    const listener = (event: MessageEvent<ChannelMessage>): void => {
      if (event.data && kinds.includes(event.data.kind)) handler(event.data);
    };
    target.addEventListener('message', listener);
    return () => target.removeEventListener('message', listener);
  };
  const isStage = isProjectorStageWindow();

  return {
    getDisplays: async () => [
      {
        id: 'browser',
        label: 'Это окно браузера',
        bounds: { x: 0, y: 0, width: window.innerWidth, height: window.innerHeight },
        size: { width: window.innerWidth, height: window.innerHeight },
        workArea: { x: 0, y: 0, width: window.innerWidth, height: window.innerHeight },
        scaleFactor: window.devicePixelRatio || 1,
        isPrimary: true,
      },
    ],
    open: async () => {
      // Начальное состояние пришлёт пульт после запроса сцены (requestState).
      const opened = window.open(`${window.location.pathname}?mode=projector`, '_blank', 'noopener');
      return opened !== null;
    },
    setWindowMode: async () => false,
    sync: (state, options) =>
      post({ kind: 'state', state, skipStage: options?.skipStage === true }),
    push: (state) => post({ kind: 'stageState', state }),
    requestState: () => post({ kind: 'request' }),
    close: () => {
      if (isStage) window.close();
      else post({ kind: 'close' });
    },
    exitFullscreen: async () => {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
        return true;
      }
      return false;
    },
    onState: (handler) =>
      subscribe(['state'], (message) => {
        /* Эхо собственной сцены Stage не возвращаем (BUG-23). */
        if (message.kind === 'state' && message.skipStage !== true) handler(message.state);
      }),
    onStageState: (handler) =>
      subscribe(['stageState'], (message) => {
        if (message.kind === 'stageState') handler(message.state);
      }),
    onClosed: (handler) =>
      subscribe(['closed'], (message) => {
        if (message.kind === 'closed') handler();
      }),
    onRequest: (handler) =>
      subscribe(['request'], (message) => {
        if (message.kind === 'request') handler();
      }),
    onCloseRequest: (handler) =>
      subscribe(['close'], (message) => {
        if (message.kind === 'close') handler();
      }),
    onDisplaysChanged: (handler) => {
      window.addEventListener('resize', handler);
      return () => window.removeEventListener('resize', handler);
    },
    getStageDisplayGeometry: async () => null,
    onStageDisplayGeometry: () => () => undefined,
    onWindowModeChanged: () => () => undefined,
    notifyClosed: () => post({ kind: 'closed' }),
  };
}
