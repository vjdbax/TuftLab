/**
 * Чистая логика интерфейса Stage Window и превью пульта (BUG-22).
 *
 * Колёсико мыши не масштабирует изображение проекта: масштаб превью
 * зависит только от размеров превью и логического экрана, а вид Stage
 * Window сохраняет фиксированный zoom (панорамирование мышью меняет
 * только pan). Модуль не зависит от React и Electron.
 */
import type { ProjectorView } from './projectorScene';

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
  if (previewWidth <= 0 || previewHeight <= 0 || stageWidth <= 0 || stageHeight <= 0) {
    return 0.1;
  }
  return Math.min(previewWidth / stageWidth, previewHeight / stageHeight);
}
