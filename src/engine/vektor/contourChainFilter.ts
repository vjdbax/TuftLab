/**
 * Фильтрация коротких граничных цепочек contourDoc (TASK 011).
 *
 * Чистый модуль без зависимостей от пайплайна: работает только с геометрией
 * цепочек и не меняет их координаты/порядок. Применяется до Bezier fitting,
 * чтобы не тратить время на подгонку шумовых микро-цепочек.
 *
 * Единицы измерения:
 *  - `points` цепочек заданы в prep-пикселях растра (gridW × gridH =
 *    traceWidth × scaleFactor × traceHeight × scaleFactor);
 *  - пороги (`minOpenLengthWorkingPx`, `minClosedPerimeterWorkingPx`,
 *    `minClosedAreaWorkingPx2`) заданы в пикселях (и квадратных пикселях)
 *    рабочего (source) растра — той же системы, в которой диагностика
 *    измеряет `contourLengthPx` и `shortContourCount`;
 *  - перевод координат: длина в рабочих px = prep-длина × `workingPxPerCoordX`
 *    (по X) и × `workingPxPerCoordY` (по Y), где
 *    `workingPxPerCoordX = sourceWidth / gridW = (sourceWidth / traceWidth) / scaleFactor`
 *    (и аналогично по Y). Таким образом, и downsample, и supersampling
 *    (scaleFactor) учтены в множителе.
 *
 * Правила (данные обоснования — docs/vectorization-contour-filter.md):
 *  - открытая цепочка сохраняется, если её длина ≥ `minOpenLengthWorkingPx`;
 *  - замкнутая петля сохраняется, если её периметр ≥
 *    `minClosedPerimeterWorkingPx` ИЛИ площадь ≥ `minClosedAreaWorkingPx2`
 *    (защита компактных маленьких объектов, у которых мал периметр);
 *  - цепочки с не-числовыми координатами или не-числовой длиной сохраняются
 *    (консервативно: фильтр не должен молча терять геометрию при повреждённых
 *    данных);
 *  - нечисловые/неположительные опции трактуются как «без фильтра»
 *    (порог 0) либо как единичный масштаб — без NaN в сравнениях.
 */
import type { Point2D } from './types';

/** Минимальная форма цепочки, достаточная для фильтрации. */
export interface BoundaryChainLike {
  points: readonly Point2D[];
  closed: boolean;
}

export interface BoundaryChainFilterOptions {
  /** Минимальная длина открытой цепочки, рабочие px. */
  minOpenLengthWorkingPx: number;
  /** Минимальный периметр замкнутой петли, рабочие px. */
  minClosedPerimeterWorkingPx: number;
  /** Минимальная площадь замкнутой петли, рабочие px² (защита малых объектов). */
  minClosedAreaWorkingPx2: number;
  /** Множитель перевода координат точки (prep-px) в рабочие px по X. */
  workingPxPerCoordX: number;
  /** Множитель перевода координат точки (prep-px) в рабочие px по Y. */
  workingPxPerCoordY: number;
}

/**
 * Порог открытых цепочек: 14 рабочих px (source px).
 * Минимальный целый порог, при котором на реальных PNG из TASK 009
 * число subpaths contourDoc укладывается в цели (rug ≤ 2000, faces ≤ 1500,
 * smile ≤ 400) при сохранении замкнутых петель по правилу ниже.
 */
export const CONTOUR_MIN_OPEN_LENGTH_WORKING_PX = 14;

/**
 * Порог периметра замкнутых петель: 8 рабочих px.
 * Пропускает объекты от ~2×2 рабочих px; более мелкие петли — шум/антиалиасинг.
 */
export const CONTOUR_MIN_CLOSED_PERIMETER_WORKING_PX = 8;

/**
 * Защита компактных маленьких петель: площадь ≥ 4 рабочих px² (~2×2 px).
 * Петля с периметром меньше порога, но достаточной площадью сохраняется.
 */
export const CONTOUR_MIN_CLOSED_AREA_WORKING_PX2 = 4;

/**
 * Минимальная сторона рабочего растра, при которой фильтр вообще применяется.
 * На миниатюрах (< 64 px) порог 14 px сопоставим с размером изображения и мог бы
 * удалить все контуры целиком, поэтому contourDoc миниатюр не фильтруется.
 */
export const CONTOUR_FILTER_MIN_WORKING_DIM = 64;

function hasFiniteCoordinates(points: readonly { x: number; y: number }[]): boolean {
  for (const p of points) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return false;
  }
  return true;
}

/** Длина цепочки в рабочих px; для замкнутой включает замыкающее ребро. */
function workingPerimeter(
  points: readonly { x: number; y: number }[],
  closed: boolean,
  sx: number,
  sy: number
): number {
  const n = points.length;
  if (n < 2) return 0;
  let len = 0;
  for (let i = 1; i < n; i++) {
    len += Math.hypot((points[i].x - points[i - 1].x) * sx, (points[i].y - points[i - 1].y) * sy);
  }
  if (closed) {
    len += Math.hypot(
      (points[0].x - points[n - 1].x) * sx,
      (points[0].y - points[n - 1].y) * sy
    );
  }
  return len;
}

/** Площадь замкнутой петли в рабочих px² (формула шнурования); 0 при < 3 точек. */
function workingArea(
  points: readonly { x: number; y: number }[],
  sx: number,
  sy: number
): number {
  const n = points.length;
  if (n < 3) return 0;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const a = points[i];
    const b = points[(i + 1) % n];
    sum += a.x * sx * (b.y * sy) - b.x * sx * (a.y * sy);
  }
  return Math.abs(sum) * 0.5;
}

function positiveOr(value: number, fallback: number): number {
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

function thresholdOrZero(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

/**
 * Отфильтровывает короткие граничные цепочки до Bezier fitting.
 *
 * Возвращает новый массив с теми же объектами цепочек (координаты и порядок
 * не меняются), детерминирован.
 */
export function filterShortBoundaryChains<T extends BoundaryChainLike>(
  chains: readonly T[],
  options: BoundaryChainFilterOptions
): T[] {
  if (chains.length === 0) return [];

  const sx = positiveOr(options.workingPxPerCoordX, 1);
  const sy = positiveOr(options.workingPxPerCoordY, 1);
  const minOpen = thresholdOrZero(options.minOpenLengthWorkingPx);
  const minClosedPerimeter = thresholdOrZero(options.minClosedPerimeterWorkingPx);
  const minClosedArea = thresholdOrZero(options.minClosedAreaWorkingPx2);

  const kept: T[] = [];
  for (const chain of chains) {
    if (!hasFiniteCoordinates(chain.points)) {
      /* Повреждённые координаты не удаляем — сохраняем как есть. */
      kept.push(chain);
      continue;
    }
    const perimeter = workingPerimeter(chain.points, chain.closed, sx, sy);
    if (!Number.isFinite(perimeter)) {
      kept.push(chain);
      continue;
    }
    if (chain.closed) {
      const area = workingArea(chain.points, sx, sy);
      if (perimeter >= minClosedPerimeter || (Number.isFinite(area) && area >= minClosedArea)) {
        kept.push(chain);
      }
    } else if (perimeter >= minOpen) {
      kept.push(chain);
    }
  }
  return kept;
}
