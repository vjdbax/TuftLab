/**
 * Единая геометрия Preview / Stage Проектора 2.0 (BUG-23).
 *
 * Логическая система координат одна для пульта и окна проекции:
 * - canonical logical stage = логический размер выбранного дисплея (bounds, DIP);
 * - сцена (слои, x/y/scale/rotation, разметка) живёт в этих логических px;
 * - viewport Preview/Stage — CSS-пиксели конкретного canvas/окна;
 * - view.zoom = вписывание логической сцены в viewport (одинаковая формула);
 * - DPR влияет только на внутренний буфер canvas и не участвует в координатах;
 * - Keystone (гомография) применяется в CSS-пикселях viewport и обратимо
 *   переводится в координаты сцены.
 *
 * Модуль чистый (без React/Electron), использует математику калибровки как
 * есть и не дублирует преобразования в компонентах.
 */
import type { ProjectorCalibrationState, ProjectorDisplayInfo } from '../types';
import {
  projectSourcePointToScreen,
  screenPointToSourcePoint,
} from './projectorCalibration';
import type { ProjectorView } from './projectorScene';

/** Логический размер сцены/экрана в DIP/CSS px. */
export interface ProjectorSize {
  width: number;
  height: number;
}

/** Точка в логических координатах сцены или CSS-пикселях viewport. */
export interface ProjectorPoint {
  x: number;
  y: number;
}

/** Размер логической сцены по умолчанию (когда дисплей ещё не получен). */
export const PROJECTOR_DEFAULT_STAGE_WIDTH = 1920;
export const PROJECTOR_DEFAULT_STAGE_HEIGHT = 1080;

function finitePositive(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

/**
 * Нормализует логический размер сцены. Некорректные значения заменяются
 * fallback (по умолчанию 1920×1080).
 */
export function normalizeProjectorStageSize(
  width: unknown,
  height: unknown,
  fallback: ProjectorSize = {
    width: PROJECTOR_DEFAULT_STAGE_WIDTH,
    height: PROJECTOR_DEFAULT_STAGE_HEIGHT,
  },
): ProjectorSize {
  const safeFallbackWidth = finitePositive(fallback.width) ?? PROJECTOR_DEFAULT_STAGE_WIDTH;
  const safeFallbackHeight = finitePositive(fallback.height) ?? PROJECTOR_DEFAULT_STAGE_HEIGHT;
  return {
    width: finitePositive(width) ?? safeFallbackWidth,
    height: finitePositive(height) ?? safeFallbackHeight,
  };
}

/**
 * Логический размер сцены для выбранного дисплея: его bounds в DIP.
 * Preview пульта использует эту же величину, что и Stage Window.
 */
export function resolveProjectorStageSize(
  display: Pick<ProjectorDisplayInfo, 'bounds'> | null | undefined,
): ProjectorSize {
  return normalizeProjectorStageSize(display?.bounds?.width, display?.bounds?.height);
}

/**
 * Логический размер сцены Stage Window: размер дисплея окна в CSS px
 * (window.screen), с fallback на размер viewport (например, jsdom/браузер).
 */
export function resolveProjectorScreenStageSize(
  screenWidth: unknown,
  screenHeight: unknown,
  viewport: ProjectorSize,
): ProjectorSize {
  const fallback = normalizeProjectorStageSize(viewport.width, viewport.height, {
    width: PROJECTOR_DEFAULT_STAGE_WIDTH,
    height: PROJECTOR_DEFAULT_STAGE_HEIGHT,
  });
  return normalizeProjectorStageSize(screenWidth, screenHeight, fallback);
}

/**
 * Масштаб вписывания логической сцены в viewport (CSS px).
 * Одинаков для Preview и Stage; при некорректных размерах — безопасный 0.1.
 */
export function computeProjectorFitZoom(stageSize: ProjectorSize, viewportSize: ProjectorSize): number {
  const vw = finitePositive(viewportSize.width);
  const vh = finitePositive(viewportSize.height);
  const sw = finitePositive(stageSize.width);
  const sh = finitePositive(stageSize.height);
  if (vw === null || vh === null || sw === null || sh === null) return 0.1;
  return Math.min(vw / sw, vh / sh);
}

/** Геометрия viewport: логическая сцена + CSS-размер canvas + view (zoom/pan). */
export interface ProjectorViewportGeometry {
  stageSize: ProjectorSize;
  viewportSize: ProjectorSize;
  view: ProjectorView;
}

/**
 * Создаёт единую геометрию viewport: zoom = вписывание логической сцены,
 * центр сцены = центр viewport + pan. Для Preview и Stage формула одна.
 */
export function createProjectorViewportGeometry(
  stageSize: ProjectorSize,
  viewportSize: ProjectorSize,
  panX = 0,
  panY = 0,
): ProjectorViewportGeometry {
  const safeStage = normalizeProjectorStageSize(stageSize.width, stageSize.height);
  const safeViewport = normalizeProjectorStageSize(viewportSize.width, viewportSize.height, {
    width: 1,
    height: 1,
  });
  const safePanX = Number.isFinite(panX) ? panX : 0;
  const safePanY = Number.isFinite(panY) ? panY : 0;
  return {
    stageSize: safeStage,
    viewportSize: safeViewport,
    view: {
      zoom: computeProjectorFitZoom(safeStage, safeViewport),
      panX: safePanX,
      panY: safePanY,
    },
  };
}

/** Центр сцены в CSS-пикселях viewport (с учётом панорамирования). */
export function projectorViewportCenter(geometry: ProjectorViewportGeometry): ProjectorPoint {
  return {
    x: geometry.viewportSize.width / 2 + geometry.view.panX,
    y: geometry.viewportSize.height / 2 + geometry.view.panY,
  };
}

/**
 * Логическая точка сцены → точка неискажённого кадра viewport (CSS px).
 * Порядок: центр + pan + scene × zoom (тот же, что в drawProjectorScene).
 */
export function projectorScenePointToViewportPoint(
  geometry: ProjectorViewportGeometry,
  scenePoint: ProjectorPoint,
): ProjectorPoint {
  const center = projectorViewportCenter(geometry);
  return {
    x: center.x + scenePoint.x * geometry.view.zoom,
    y: center.y + scenePoint.y * geometry.view.zoom,
  };
}

/**
 * Точка неискажённого кадра viewport (CSS px) → логическая точка сцены.
 * Обратное к projectorScenePointToViewportPoint.
 */
export function projectorViewportPointToScenePoint(
  geometry: ProjectorViewportGeometry,
  viewportPoint: ProjectorPoint,
): ProjectorPoint {
  const center = projectorViewportCenter(geometry);
  const zoom = geometry.view.zoom;
  return {
    x: (viewportPoint.x - center.x) / zoom,
    y: (viewportPoint.y - center.y) / zoom,
  };
}

/**
 * Экранная точка указателя (CSS px относительно viewport) → точка
 * неискажённого кадра с учётом Keystone (обратная гомография).
 * null — точка вне области коррекции/некорректные данные.
 */
export function projectorPointerToSourcePoint(
  calibration: ProjectorCalibrationState,
  geometry: ProjectorViewportGeometry,
  pointerViewportPoint: ProjectorPoint,
): ProjectorPoint | null {
  return screenPointToSourcePoint(
    calibration,
    pointerViewportPoint,
    geometry.viewportSize.width,
    geometry.viewportSize.height,
  );
}

/** Экранная точка указателя (CSS px) → логическая точка сцены (с Keystone). */
export function projectorPointerToScenePoint(
  calibration: ProjectorCalibrationState,
  geometry: ProjectorViewportGeometry,
  pointerViewportPoint: ProjectorPoint,
): ProjectorPoint | null {
  const source = projectorPointerToSourcePoint(calibration, geometry, pointerViewportPoint);
  if (!source) return null;
  return projectorViewportPointToScenePoint(geometry, source);
}

/**
 * Логическая точка сцены → экранная точка viewport (CSS px) с учётом
 * Keystone (прямая гомография). Обратное к projectorPointerToScenePoint.
 */
export function projectorScenePointToPointerPoint(
  calibration: ProjectorCalibrationState,
  geometry: ProjectorViewportGeometry,
  scenePoint: ProjectorPoint,
): ProjectorPoint | null {
  const viewportPoint = projectorScenePointToViewportPoint(geometry, scenePoint);
  return projectSourcePointToScreen(
    calibration,
    viewportPoint,
    geometry.viewportSize.width,
    geometry.viewportSize.height,
  );
}
