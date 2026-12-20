/**
 * Чистые операции трансформации слоёв и плавного drag (BUG-23).
 *
 * Слой хранит геометрию в логических координатах сцены (x/y/scale/
 * rotationDeg/isMirrored). Масштаб/поворот/перемещение меняют только свои
 * поля и не затрагивают остальные. Drag использует абсолютную позицию
 * указателя и сохранённое смещение захвата — без накопления ошибки и без
 * скачка в начале. Кадровый coalescer объединяет частые pointer-события в
 * один requestAnimationFrame, а flush() гарантированно применяет последнее.
 */
import type { ProjectorLayer, ProjectorSceneState } from '../types';
import type { ProjectorPoint } from './projectorGeometry';
import { updateProjectorLayer } from './projectorScene';

/** Значения трансформации слоя по умолчанию (зеркало сбрасывается отдельно). */
export const PROJECTOR_LAYER_DEFAULT_X = 0;
export const PROJECTOR_LAYER_DEFAULT_Y = 0;
export const PROJECTOR_LAYER_DEFAULT_SCALE = 1;
export const PROJECTOR_LAYER_DEFAULT_ROTATION_DEG = 0;

/** Частичное обновление полей выбранного слоя (id неизменен). */
export type ProjectorLayerPatch = Partial<Omit<ProjectorLayer, 'id'>>;

/**
 * Применяет patch только к активному слою сцены.
 * Без активного слоя (или если он отсутствует) сцена не меняется.
 */
export function updateActiveProjectorLayerTransform(
  scene: ProjectorSceneState,
  patch: ProjectorLayerPatch,
): ProjectorSceneState {
  const activeId = scene.activeLayerId;
  if (activeId === null) return scene;
  if (!scene.layers.some((layer) => layer.id === activeId)) return scene;
  return updateProjectorLayer(scene, activeId, patch);
}

/**
 * Сбрасывает трансформацию слоя к исходным значениям: x=0, y=0, scale=1,
 * rotationDeg=0. Зеркалирование (isMirrored) и остальные свойства слоя
 * сохраняются (как и данные изображения/режим/видимость).
 */
export function resetProjectorLayerTransform(
  scene: ProjectorSceneState,
  layerId: string,
): ProjectorSceneState {
  const layer = scene.layers.find((item) => item.id === layerId);
  if (!layer) return scene;
  if (
    layer.x === PROJECTOR_LAYER_DEFAULT_X &&
    layer.y === PROJECTOR_LAYER_DEFAULT_Y &&
    layer.scale === PROJECTOR_LAYER_DEFAULT_SCALE &&
    layer.rotationDeg === PROJECTOR_LAYER_DEFAULT_ROTATION_DEG
  ) {
    return scene;
  }
  return updateProjectorLayer(scene, layerId, {
    x: PROJECTOR_LAYER_DEFAULT_X,
    y: PROJECTOR_LAYER_DEFAULT_Y,
    scale: PROJECTOR_LAYER_DEFAULT_SCALE,
    rotationDeg: PROJECTOR_LAYER_DEFAULT_ROTATION_DEG,
  });
}

/** Сбрасывает трансформацию активного слоя (без активного — no-op). */
export function resetActiveProjectorLayerTransform(
  scene: ProjectorSceneState,
): ProjectorSceneState {
  const activeId = scene.activeLayerId;
  if (activeId === null) return scene;
  return resetProjectorLayerTransform(scene, activeId);
}

/** Состояние захвата слоя: смещение указателя относительно центра слоя. */
export interface ProjectorLayerDragState {
  layerId: string;
  /** Смещение в логических координатах сцены: scenePoint - layer.xy. */
  offsetX: number;
  offsetY: number;
}

/**
 * Начинает drag слоя в точке сцены. Смещение захвата гарантирует отсутствие
 * скачка: в той же точке позиция слоя остаётся прежней.
 */
export function beginProjectorLayerDrag(
  layer: Pick<ProjectorLayer, 'id' | 'x' | 'y'>,
  scenePoint: ProjectorPoint,
): ProjectorLayerDragState {
  return {
    layerId: layer.id,
    offsetX: scenePoint.x - layer.x,
    offsetY: scenePoint.y - layer.y,
  };
}

/**
 * Абсолютная позиция слоя для текущей точки сцены. Не зависит от предыдущих
 * событий, поэтому быстрые перемещения и повторные вызовы не накапливают
 * смещение; итоговая позиция всегда соответствует последнему указателю.
 */
export function projectorLayerDragPosition(
  drag: ProjectorLayerDragState,
  scenePoint: ProjectorPoint,
): ProjectorPoint {
  return {
    x: scenePoint.x - drag.offsetX,
    y: scenePoint.y - drag.offsetY,
  };
}

/** Перемещает слой в позицию, соответствующую точке сцены (без изменения прочих полей). */
export function positionProjectorLayerAtPointer(
  scene: ProjectorSceneState,
  drag: ProjectorLayerDragState,
  scenePoint: ProjectorPoint,
): ProjectorSceneState {
  if (!Number.isFinite(scenePoint.x) || !Number.isFinite(scenePoint.y)) return scene;
  const layer = scene.layers.find((item) => item.id === drag.layerId);
  if (!layer) return scene;
  const position = projectorLayerDragPosition(drag, scenePoint);
  if (layer.x === position.x && layer.y === position.y) return scene;
  return updateProjectorLayer(scene, drag.layerId, position);
}

/** Кадровый coalescer: применяет только последнее значение раз в кадр. */
export interface ProjectorFrameCoalescer<T> {
  /** Запоминает значение и планирует один кадр, если ещё не запланирован. */
  schedule(value: T): void;
  /** Немедленно применяет последнее отложенное значение (гарантированный flush). */
  flush(): void;
  /** Отменяет кадр и сбрасывает отложенное значение без применения. */
  cancel(): void;
  /** Есть ли неприменённое значение. */
  pending(): boolean;
}

/**
 * Создаёт coalescer поверх requestAnimationFrame/cancelAnimationFrame.
 * Несколько schedule() до кадра объединяются в один apply с последним
 * значением; flush() не теряет последнее обновление даже до срабатывания
 * кадра. Планировщик внедряется параметрами (тестируется без DOM).
 */
export function createProjectorFrameCoalescer<T>(
  requestFrame: (callback: () => void) => number,
  cancelFrame: (handle: number) => void,
  apply: (value: T) => void,
): ProjectorFrameCoalescer<T> {
  let frame: number | null = null;
  let hasPending = false;
  let latest: T | undefined;

  const run = (): void => {
    frame = null;
    if (!hasPending) return;
    const value = latest as T;
    hasPending = false;
    latest = undefined;
    apply(value);
  };

  return {
    schedule(value: T): void {
      latest = value;
      hasPending = true;
      if (frame === null) {
        frame = requestFrame(run);
      }
    },
    flush(): void {
      if (frame !== null) {
        cancelFrame(frame);
        frame = null;
      }
      if (!hasPending) return;
      const value = latest as T;
      hasPending = false;
      latest = undefined;
      apply(value);
    },
    cancel(): void {
      if (frame !== null) {
        cancelFrame(frame);
        frame = null;
      }
      hasPending = false;
      latest = undefined;
    },
    pending(): boolean {
      return hasPending;
    },
  };
}
