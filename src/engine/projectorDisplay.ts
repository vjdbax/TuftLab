/**
 * Чистая геометрия дисплеев и окна проектора (BUG-19).
 *
 * Разделяет явные системы координат:
 * - bounds/workArea/size дисплея из Electron — логические DIP-координаты;
 * - scaleFactor — масштаб Windows/Electron (devicePixelRatio);
 * - CSS-размер canvas — логические px внутри окна;
 * - внутреннее разрешение canvas — CSS px × dpr.
 *
 * Модуль не зависит от Electron/React и покрывается unit-тестами.
 */
import type {
  ProjectorDisplayInfo,
  ProjectorWindowMode,
} from '../types';

export interface ProjectorRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ProjectorWindowGeometry {
  /** Позиция внешнего окна (для windowed — центр в workArea). */
  x: number;
  y: number;
  /** Размер области содержимого окна (canvas) в DIP/CSS px. */
  contentWidth: number;
  contentHeight: number;
  /** Размер внешнего окна (для windowed может отличаться рамкой ОС). */
  width: number;
  height: number;
  fullscreen: boolean;
}

function safeNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function safeRect(raw: unknown, fallbackWidth: number, fallbackHeight: number): ProjectorRect {
  if (typeof raw !== 'object' || raw === null) {
    return { x: 0, y: 0, width: fallbackWidth, height: fallbackHeight };
  }
  const record = raw as Record<string, unknown>;
  return {
    x: safeNumber(record.x, 0),
    y: safeNumber(record.y, 0),
    width: Math.max(1, safeNumber(record.width, fallbackWidth)),
    height: Math.max(1, safeNumber(record.height, fallbackHeight)),
  };
}

/**
 * Приводит описание дисплея к безопасному виду (защита от старых/битых данных IPC).
 * Для старых ответов без size/workArea/scaleFactor поля выводятся из bounds.
 */
export function normalizeProjectorDisplayInfo(raw: unknown): ProjectorDisplayInfo | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const record = raw as Record<string, unknown>;
  if (typeof record.id !== 'string' || record.id.length === 0) return null;
  const bounds = safeRect(record.bounds, 1920, 1080);
  const fallbackSize = { width: bounds.width, height: bounds.height };
  const rawSize = record.size;
  const size =
    typeof rawSize === 'object' && rawSize !== null
      ? {
          width: Math.max(1, safeNumber((rawSize as Record<string, unknown>).width, fallbackSize.width)),
          height: Math.max(1, safeNumber((rawSize as Record<string, unknown>).height, fallbackSize.height)),
        }
      : fallbackSize;
  const workArea = safeRect(record.workArea, bounds.width, bounds.height);
  return {
    id: record.id,
    label:
      typeof record.label === 'string' && record.label.trim() !== ''
        ? record.label
        : `Экран ${record.id}`,
    bounds,
    size,
    workArea,
    scaleFactor: Math.max(0.5, safeNumber(record.scaleFactor, 1)),
    isPrimary: record.isPrimary === true,
  };
}

/** Соотношение сторон дисплея по его логическому размеру. */
export function getDisplayAspectRatio(display: Pick<ProjectorDisplayInfo, 'size' | 'bounds'>): number {
  const width = display.size?.width ?? display.bounds.width;
  const height = display.size?.height ?? display.bounds.height;
  if (!(width > 0) || !(height > 0)) return 1;
  return width / height;
}

/**
 * Выбирает дисплей по id; если он отключён/неизвестен — первичный,
 * затем первый доступный. null — список дисплеев пуст.
 */
export function resolveProjectorDisplay(
  displays: readonly ProjectorDisplayInfo[],
  preferredId: string | null | undefined,
): ProjectorDisplayInfo | null {
  if (displays.length === 0) return null;
  if (preferredId) {
    const found = displays.find((display) => display.id === preferredId);
    if (found) return found;
  }
  return displays.find((display) => display.isPrimary) ?? displays[0] ?? null;
}

/**
 * Геометрия окна проекции для выбранного режима.
 * windowed — сохраняет пропорции дисплея и центрируется в workArea;
 * borderless — ровно bounds дисплея;
 * fullscreen — bounds дисплея + флаг полноэкранного режима.
 */
export function computeProjectorWindowGeometry(
  display: ProjectorDisplayInfo,
  mode: ProjectorWindowMode,
): ProjectorWindowGeometry {
  if (mode === 'windowed') {
    const work = display.workArea;
    const aspect = getDisplayAspectRatio(display);
    const maxWidth = Math.max(1, Math.min(work.width * 0.8, 1400));
    const maxHeight = Math.max(1, Math.min(work.height * 0.8, 900));
    let contentWidth = maxWidth;
    let contentHeight = contentWidth / aspect;
    if (contentHeight > maxHeight) {
      contentHeight = maxHeight;
      contentWidth = contentHeight * aspect;
    }
    contentWidth = Math.max(1, Math.round(contentWidth));
    contentHeight = Math.max(1, Math.round(contentHeight));
    return {
      x: Math.round(work.x + (work.width - contentWidth) / 2),
      y: Math.round(work.y + (work.height - contentHeight) / 2),
      width: contentWidth,
      height: contentHeight,
      contentWidth,
      contentHeight,
      fullscreen: false,
    };
  }

  const bounds = display.bounds;
  return {
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    contentWidth: bounds.width,
    contentHeight: bounds.height,
    fullscreen: mode === 'fullscreen',
  };
}

/** Проверяет, что прямоугольник хотя бы частично пересекает хотя бы один дисплей. */
export function isRectVisibleOnAnyDisplay(
  rect: ProjectorRect,
  displays: readonly ProjectorDisplayInfo[],
): boolean {
  if (!(rect.width > 0) || !(rect.height > 0)) return false;
  return displays.some((display) => {
    const b = display.bounds;
    const overlapX = Math.min(rect.x + rect.width, b.x + b.width) - Math.max(rect.x, b.x);
    const overlapY = Math.min(rect.y + rect.height, b.y + b.height) - Math.max(rect.y, b.y);
    return overlapX > 0 && overlapY > 0;
  });
}

/** Снимок метрик viewport/окна для Stage Window (CSS, DPR и буфер canvas). */
export interface ProjectorViewportSnapshot {
  width: number;
  height: number;
  dpr: number;
  pixelWidth: number;
  pixelHeight: number;
}

/** Читает текущие размеры окна/дисплея и рассчитывает буфер canvas. */
export function readProjectorViewport(
  width: number,
  height: number,
  devicePixelRatio: number,
): ProjectorViewportSnapshot {
  const sizes = computeCanvasSizes(width, height, devicePixelRatio);
  return {
    width: sizes.cssWidth,
    height: sizes.cssHeight,
    dpr: sizes.dpr,
    pixelWidth: sizes.pixelWidth,
    pixelHeight: sizes.pixelHeight,
  };
}

/** Равенство снимков viewport — защита от лишних перерисовок при событиях дисплея. */
export function sameProjectorViewport(
  a: ProjectorViewportSnapshot,
  b: ProjectorViewportSnapshot,
): boolean {
  return (
    a.width === b.width &&
    a.height === b.height &&
    a.dpr === b.dpr &&
    a.pixelWidth === b.pixelWidth &&
    a.pixelHeight === b.pixelHeight
  );
}

/** Явный расчёт CSS-размера и внутреннего разрешения canvas (с учётом HiDPI). */
export function computeCanvasSizes(
  cssWidth: number,
  cssHeight: number,
  dpr: number,
): {
  cssWidth: number;
  cssHeight: number;
  pixelWidth: number;
  pixelHeight: number;
  dpr: number;
} {
  const safeDpr = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
  const w = Number.isFinite(cssWidth) && cssWidth > 0 ? cssWidth : 1;
  const h = Number.isFinite(cssHeight) && cssHeight > 0 ? cssHeight : 1;
  return {
    cssWidth: w,
    cssHeight: h,
    pixelWidth: Math.max(1, Math.round(w * safeDpr)),
    pixelHeight: Math.max(1, Math.round(h * safeDpr)),
    dpr: safeDpr,
  };
}

/** Формат соотношения сторон для отображения в интерфейсе (например, 16:9). */
export function formatAspectRatio(display: Pick<ProjectorDisplayInfo, 'size' | 'bounds'>): string {
  const aspect = getDisplayAspectRatio(display);
  if (!Number.isFinite(aspect) || aspect <= 0) return '—';
  const known: readonly [number, number][] = [
    [16, 9],
    [16, 10],
    [4, 3],
    [21, 9],
    [5, 4],
    [3, 2],
    [32, 9],
  ];
  for (const [w, h] of known) {
    // 3440×1440 и 2560×1080 — распространённые «21:9»-панели (43:18 / 64:27).
    const tolerance = w === 21 && h === 9 ? 0.07 : 0.02;
    if (Math.abs(aspect - w / h) < tolerance) return `${w}:${h}`;
  }
  return aspect.toFixed(2);
}
