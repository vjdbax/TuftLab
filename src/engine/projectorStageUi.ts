/**
 * Чистая логика интерфейса Stage Window и превью пульта (BUG-22).
 *
 * Колёсико мыши не масштабирует изображение проекта. Базовый вид Stage
 * Window хранит pan (zoom=1 как базовая единица), а фактический масштаб
 * вписывания логической сцены в viewport вычисляет projectorGeometry
 * (BUG-23). Модуль не зависит от React и Electron.
 */
import type { ProjectorView } from './projectorScene';
import { computeProjectorFitZoom } from './projectorGeometry';

/** Вид Stage Window по умолчанию: zoom изображения фиксирован (1). */
export function createProjectorStageView(): ProjectorView {
  return { zoom: 1, panX: 0, panY: 0 };
}

/**
 * Панорамирование Stage Window: меняет только pan, zoom остаётся
 * неизменным (колёсико и другие жесты масштаб не меняют).
 */
export function panProjectorStageView(
  view: ProjectorView,
  panX: number,
  panY: number,
): ProjectorView {
  if (view.panX === panX && view.panY === panY) return view;
  return { ...view, panX, panY };
}

/**
 * Масштаб превью пульта: «вписать» логический экран в размер превью.
 * Не зависит от событий колеса мыши — previewScale не используется.
 */
export function resolveProjectorPreviewZoom(
  previewWidth: number,
  previewHeight: number,
  stageWidth: number,
  stageHeight: number,
): number {
  return computeProjectorFitZoom(
    { width: stageWidth, height: stageHeight },
    { width: previewWidth, height: previewHeight },
  );
}
