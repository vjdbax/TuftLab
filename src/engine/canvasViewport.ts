/**
 * Чистая математика экранных координат рабочего холста (CanvasWorkspace).
 *
 * Модель отображения изображения:
 *   внешний wrapper сдвигает центр изображения на pan (в экранных px);
 *   внутренний элемент масштабирует его на zoom и при зеркалировании
 *   отражает по X относительно центра (scaleX(-1)).
 *
 * Для смещения относительно центра контейнера/изображения:
 *   screenX = panX + zoom * mirrorSign * imageOffsetX
 *   screenY = panY + zoom * imageOffsetY
 * где mirrorSign = +1 без зеркала и -1 при зеркалировании.
 *
 * Обратное преобразование:
 *   imageOffsetX = mirrorSign * (screenX - panX) / zoom
 *   imageOffsetY = (screenY - panY) / zoom
 *
 * Модуль не зависит от React и DOM, поэтому вся математика покрывается
 * юнит-тестами без браузера.
 */

export const MIN_ZOOM = 0.1;
export const MAX_ZOOM = 8;

/** Коэффициент шага колеса мыши (как в прежнем обработчике wheel). */
const WHEEL_ZOOM_SENSITIVITY = 0.0016;
const WHEEL_ZOOM_FACTOR_MIN = 0.25;
const WHEEL_ZOOM_FACTOR_MAX = 4;

export interface ViewportPoint {
  x: number;
  y: number;
}

export interface ViewportPan {
  x: number;
  y: number;
}

/** Параметры текущего преобразования без привязки к размерам изображения. */
export interface ViewportTransform {
  zoom: number;
  panX: number;
  panY: number;
  mirrored: boolean;
}

/** Полные параметры преобразования, включая размеры изображения в px. */
export interface ViewportGeometry extends ViewportTransform {
  width: number;
  height: number;
}

function mirrorSign(mirrored: boolean): 1 | -1 {
  return mirrored ? -1 : 1;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Смещение в пикселях изображения от его центра → экранное смещение от центра. */
export function imageOffsetToScreenOffset(
  imageOffsetX: number,
  imageOffsetY: number,
  transform: ViewportTransform,
): ViewportPoint {
  const sign = mirrorSign(transform.mirrored);
  return {
    x: transform.panX + transform.zoom * sign * imageOffsetX,
    y: transform.panY + transform.zoom * imageOffsetY,
  };
}

/** Экранное смещение от центра → смещение в пикселях изображения от центра. */
export function screenOffsetToImageOffset(
  screenOffsetX: number,
  screenOffsetY: number,
  transform: ViewportTransform,
): ViewportPoint {
  const sign = mirrorSign(transform.mirrored);
  return {
    x: (sign * (screenOffsetX - transform.panX)) / transform.zoom,
    y: (screenOffsetY - transform.panY) / transform.zoom,
  };
}

/** Непрерывные координаты изображения (0..width, 0..height) для экранного смещения. */
export function screenOffsetToImagePoint(
  screenOffsetX: number,
  screenOffsetY: number,
  viewport: ViewportGeometry,
): ViewportPoint {
  const imageOffset = screenOffsetToImageOffset(screenOffsetX, screenOffsetY, viewport);
  return {
    x: viewport.width / 2 + imageOffset.x,
    y: viewport.height / 2 + imageOffset.y,
  };
}

/** Координаты пикселя изображения для экранного смещения; null — вне изображения. */
export function screenOffsetToImagePixel(
  screenOffsetX: number,
  screenOffsetY: number,
  viewport: ViewportGeometry,
): ViewportPoint | null {
  const point = screenOffsetToImagePoint(screenOffsetX, screenOffsetY, viewport);
  const imageX = Math.floor(point.x);
  const imageY = Math.floor(point.y);
  if (imageX < 0 || imageY < 0 || imageX >= viewport.width || imageY >= viewport.height) {
    return null;
  }
  return { x: imageX, y: imageY };
}

/** Пиксель (центр пикселя) изображения → экранное смещение от центра контейнера. */
export function imagePointToScreenOffset(
  imageX: number,
  imageY: number,
  viewport: ViewportGeometry,
): ViewportPoint {
  return imageOffsetToScreenOffset(
    imageX - viewport.width / 2,
    imageY - viewport.height / 2,
    viewport,
  );
}

/**
 * Перемещение холста мышью. Pan хранится в экранных координатах, поэтому
 * дельта указателя всегда прибавляется напрямую — зеркалирование не меняет
 * направление перетаскивания.
 */
export function applyScreenPanDelta(
  pan: ViewportPan,
  screenDeltaX: number,
  screenDeltaY: number,
): ViewportPan {
  return {
    x: pan.x + screenDeltaX,
    y: pan.y + screenDeltaY,
  };
}

export interface WheelZoomParams {
  zoom: number;
  pan: ViewportPan;
  /** Экранное смещение курсора от центра контейнера, px. */
  screenOffsetX: number;
  screenOffsetY: number;
  deltaY: number;
  mirrored: boolean;
  minZoom?: number;
  maxZoom?: number;
}

/**
 * Изменение масштаба колесом мыши с сохранением точки изображения под курсором.
 * Ограничения MIN_ZOOM / MAX_ZOOM сохраняются, шаг масштаба тот же, что раньше.
 */
export function computeWheelZoom(params: WheelZoomParams): {
  zoom: number;
  pan: ViewportPan;
} {
  const {
    zoom,
    pan,
    screenOffsetX,
    screenOffsetY,
    deltaY,
    mirrored,
  } = params;
  const minZoom = params.minZoom ?? MIN_ZOOM;
  const maxZoom = params.maxZoom ?? MAX_ZOOM;
  const factor = clamp(
    Math.exp(-deltaY * WHEEL_ZOOM_SENSITIVITY),
    WHEEL_ZOOM_FACTOR_MIN,
    WHEEL_ZOOM_FACTOR_MAX,
  );
  const nextZoom = clamp(zoom * factor, minZoom, maxZoom);
  const imageOffset = screenOffsetToImageOffset(screenOffsetX, screenOffsetY, {
    zoom,
    panX: pan.x,
    panY: pan.y,
    mirrored,
  });
  const sign = mirrorSign(mirrored);
  return {
    zoom: nextZoom,
    pan: {
      x: screenOffsetX - nextZoom * sign * imageOffset.x,
      y: screenOffsetY - nextZoom * imageOffset.y,
    },
  };
}
