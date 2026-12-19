/**
 * Чистая математика четырёхточечной калибровки проектора (keystone).
 *
 * Углы калибровки заданы в нормализованных координатах выходного кадра
 * проектора (0..1) в порядке: top-left, top-right, bottom-right, bottom-left.
 * Исходный кадр — единичный квадрат [0,1]×[0,1]. Перспективное преобразование
 * задаётся проективной гомографией 3×3 (8 степеней свободы), а не аффинным
 * skew/масштабированием.
 *
 * Модуль не зависит от React и DOM, поэтому вся математика и нормализация
 * покрываются юнит-тестами без браузера.
 */
import type {
  ProjectorCalibrationCorners,
  ProjectorCalibrationPoint,
  ProjectorCalibrationState,
} from '../types';

/** Матрица гомографии 3×3 в строчном порядке (h0..h8). */
export type HomographyMatrix = [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
];

/** Минимальная удвоенная площадь допустимого четырёхугольника. */
const MIN_QUAD_AREA2 = 1e-6;
/** Минимальный кросс-продукт соседних рёбер (строгая выпуклость). */
const MIN_EDGE_CROSS = 1e-7;
/** Порог определителя/пивота при решении системы гомографии. */
const SINGULAR_EPSILON = 1e-12;

const IDENTITY_HOMOGRAPHY: HomographyMatrix = [1, 0, 0, 0, 1, 0, 0, 0, 1];
const UNIT_SQUARE_CORNERS: readonly ProjectorCalibrationPoint[] = [
  { x: 0, y: 0 },
  { x: 1, y: 0 },
  { x: 1, y: 1 },
  { x: 0, y: 1 },
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function cloneCorners(
  corners: readonly ProjectorCalibrationPoint[],
): ProjectorCalibrationCorners {
  return [
    { x: corners[0].x, y: corners[0].y },
    { x: corners[1].x, y: corners[1].y },
    { x: corners[2].x, y: corners[2].y },
    { x: corners[3].x, y: corners[3].y },
  ];
}

/** Исходный прямоугольник без искажений (углы выходного кадра 0..1). */
export function createDefaultProjectorCorners(): ProjectorCalibrationCorners {
  return [
    { x: 0, y: 0 },
    { x: 1, y: 0 },
    { x: 1, y: 1 },
    { x: 0, y: 1 },
  ];
}

/** Калибровка по умолчанию: выключена, сетка выключена, прямоугольник. */
export function createDefaultProjectorCalibration(): ProjectorCalibrationState {
  return {
    enabled: false,
    showGrid: false,
    corners: createDefaultProjectorCorners(),
  };
}

/** Являются ли углы исходным прямоугольником (без искажений). */
export function isIdentityProjectorCorners(
  corners: readonly ProjectorCalibrationPoint[],
  epsilon = 1e-9,
): boolean {
  if (corners.length !== 4) return false;
  return corners.every(
    (corner, index) =>
      Math.abs(corner.x - UNIT_SQUARE_CORNERS[index].x) <= epsilon &&
      Math.abs(corner.y - UNIT_SQUARE_CORNERS[index].y) <= epsilon,
  );
}

/**
 * Строгая проверка четырёхугольника:
 * - ровно 4 точки с конечными координатами в [0,1];
 * - положительная ориентированная площадь (порядок TL→TR→BR→BL);
 * - строго выпуклый (все последовательные кросс-продукты > 0) —
 *   это одновременно исключает вырождение, инверсию изображения и
 *   самопересечение противоположных сторон.
 */
export function isValidProjectorQuad(
  corners: readonly ProjectorCalibrationPoint[],
): boolean {
  if (!Array.isArray(corners) || corners.length !== 4) return false;
  for (const point of corners) {
    if (
      !point ||
      !Number.isFinite(point.x) ||
      !Number.isFinite(point.y) ||
      point.x < 0 ||
      point.x > 1 ||
      point.y < 0 ||
      point.y > 1
    ) {
      return false;
    }
  }

  let area2 = 0;
  for (let i = 0; i < 4; i++) {
    const a = corners[i];
    const b = corners[(i + 1) % 4];
    area2 += a.x * b.y - b.x * a.y;
  }
  if (area2 <= MIN_QUAD_AREA2) return false;

  for (let i = 0; i < 4; i++) {
    const a = corners[i];
    const b = corners[(i + 1) % 4];
    const c = corners[(i + 2) % 4];
    const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    if (!(cross > MIN_EDGE_CROSS)) return false;
  }
  return true;
}

function normalizePoint(raw: unknown): ProjectorCalibrationPoint | null {
  if (!isRecord(raw)) return null;
  const x = raw.x;
  const y = raw.y;
  if (typeof x !== 'number' || !Number.isFinite(x)) return null;
  if (typeof y !== 'number' || !Number.isFinite(y)) return null;
  return { x: clamp01(x), y: clamp01(y) };
}

/**
 * Безопасно нормализует состояние калибровки из JSON/IPC:
 * отсутствующие/старые поля получают значения по умолчанию, битые углы
 * сбрасываются к исходному прямоугольнику, конечные координаты зажимаются
 * в [0,1]. Если четырёхугольник вырожден/самопересекается — прямоугольник.
 */
export function normalizeProjectorCalibration(raw: unknown): ProjectorCalibrationState {
  const fallback = createDefaultProjectorCalibration();
  if (!isRecord(raw)) return fallback;

  const enabled = raw.enabled === true;
  const showGrid = raw.showGrid === true;
  const rawCorners = raw.corners;
  if (!Array.isArray(rawCorners) || rawCorners.length !== 4) {
    return { enabled, showGrid, corners: fallback.corners };
  }

  const parsed: ProjectorCalibrationPoint[] = [];
  for (const item of rawCorners) {
    const point = normalizePoint(item);
    if (!point) return { enabled, showGrid, corners: fallback.corners };
    parsed.push(point);
  }
  if (!isValidProjectorQuad(parsed)) {
    return { enabled, showGrid, corners: fallback.corners };
  }
  return { enabled, showGrid, corners: cloneCorners(parsed) };
}

/** Семантическое сравнение калибровки (для избежания лишних сохранений). */
export function sameProjectorCalibration(a: unknown, b: unknown): boolean {
  const left = normalizeProjectorCalibration(a);
  const right = normalizeProjectorCalibration(b);
  if (left.enabled !== right.enabled || left.showGrid !== right.showGrid) return false;
  return left.corners.every(
    (corner, index) =>
      corner.x === right.corners[index].x && corner.y === right.corners[index].y,
  );
}

/** Включает/выключает коррекцию, не меняя углы. */
export function setProjectorCalibrationEnabled(
  calibration: ProjectorCalibrationState,
  enabled: boolean,
): ProjectorCalibrationState {
  return {
    enabled: enabled === true,
    showGrid: calibration.showGrid,
    corners: cloneCorners(calibration.corners),
  };
}

/** Включает/выключает калибровочную сетку, не меняя углы. */
export function setProjectorCalibrationGrid(
  calibration: ProjectorCalibrationState,
  showGrid: boolean,
): ProjectorCalibrationState {
  return {
    enabled: calibration.enabled,
    showGrid: showGrid === true,
    corners: cloneCorners(calibration.corners),
  };
}

/** Сброс только углов к исходному прямоугольнику; флаги сохраняются. */
export function resetProjectorCalibration(
  calibration: ProjectorCalibrationState,
): ProjectorCalibrationState {
  return {
    enabled: calibration.enabled,
    showGrid: calibration.showGrid,
    corners: createDefaultProjectorCorners(),
  };
}

/**
 * Перемещает один угол. Координаты зажимаются в [0,1]; нечисловые значения,
 * а также вырожденный/самопересекающийся четырёхугольник отклоняются —
 * возвращается предыдущее корректное состояние.
 */
export function moveProjectorCorner(
  calibration: ProjectorCalibrationState,
  cornerIndex: number,
  point: ProjectorCalibrationPoint,
): ProjectorCalibrationState {
  if (
    !Number.isInteger(cornerIndex) ||
    cornerIndex < 0 ||
    cornerIndex >= 4 ||
    !point ||
    !Number.isFinite(point.x) ||
    !Number.isFinite(point.y)
  ) {
    return calibration;
  }

  const next: ProjectorCalibrationPoint[] = calibration.corners.map((corner) => ({
    x: corner.x,
    y: corner.y,
  }));
  next[cornerIndex] = { x: clamp01(point.x), y: clamp01(point.y) };
  if (!isValidProjectorQuad(next)) return calibration;
  return {
    enabled: calibration.enabled,
    showGrid: calibration.showGrid,
    corners: cloneCorners(next),
  };
}

/* ------------------------------------------------------------------ */
/*  Гомография (проективное преобразование)                            */
/* ------------------------------------------------------------------ */

/**
 * Решает систему 8×8 для гомографии, переводящей 4 точки source в 4 точки
 * destination. Возвращает null при вырожденной системе/нечисловых данных.
 */
export function computeHomography(
  source: readonly ProjectorCalibrationPoint[],
  destination: readonly ProjectorCalibrationPoint[],
): HomographyMatrix | null {
  if (source.length < 4 || destination.length < 4) return null;
  for (let i = 0; i < 4; i++) {
    if (
      !Number.isFinite(source[i].x) ||
      !Number.isFinite(source[i].y) ||
      !Number.isFinite(destination[i].x) ||
      !Number.isFinite(destination[i].y)
    ) {
      return null;
    }
  }

  const rows: number[][] = [];
  for (let i = 0; i < 4; i++) {
    const { x: sx, y: sy } = source[i];
    const { x: dx, y: dy } = destination[i];
    rows.push([sx, sy, 1, 0, 0, 0, -sx * dx, -sy * dx, dx]);
    rows.push([0, 0, 0, sx, sy, 1, -sx * dy, -sy * dy, dy]);
  }

  for (let col = 0; col < 8; col++) {
    let pivotRow = col;
    let maxValue = Math.abs(rows[col][col]);
    for (let row = col + 1; row < 8; row++) {
      const value = Math.abs(rows[row][col]);
      if (value > maxValue) {
        maxValue = value;
        pivotRow = row;
      }
    }
    if (maxValue < SINGULAR_EPSILON) return null;
    if (pivotRow !== col) {
      const temp = rows[col];
      rows[col] = rows[pivotRow];
      rows[pivotRow] = temp;
    }
    const pivot = rows[col][col];
    for (let row = col + 1; row < 8; row++) {
      const factor = rows[row][col] / pivot;
      if (factor === 0) continue;
      for (let k = col; k <= 8; k++) {
        rows[row][k] -= factor * rows[col][k];
      }
    }
  }

  const h = new Array<number>(8).fill(0);
  for (let i = 7; i >= 0; i--) {
    let sum = rows[i][8];
    for (let j = i + 1; j < 8; j++) sum -= rows[i][j] * h[j];
    const value = sum / rows[i][i];
    if (!Number.isFinite(value)) return null;
    h[i] = value;
  }
  const matrix: HomographyMatrix = [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1];
  return matrix.every((value) => Number.isFinite(value)) ? matrix : null;
}

/** Применяет гомографию к точке; null — если w≈0 или результат не конечен. */
export function applyHomography(
  matrix: HomographyMatrix,
  point: ProjectorCalibrationPoint,
): ProjectorCalibrationPoint | null {
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return null;
  const w = matrix[6] * point.x + matrix[7] * point.y + matrix[8];
  if (!Number.isFinite(w) || Math.abs(w) < SINGULAR_EPSILON) return null;
  const x = (matrix[0] * point.x + matrix[1] * point.y + matrix[2]) / w;
  const y = (matrix[3] * point.x + matrix[4] * point.y + matrix[5]) / w;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return { x, y };
}

/** Обратная матрица гомографии 3×3; null при вырожденной матрице. */
export function invertHomography(matrix: HomographyMatrix): HomographyMatrix | null {
  const [a, b, c, d, e, f, g, h, i] = matrix;
  const det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
  if (!Number.isFinite(det) || Math.abs(det) < SINGULAR_EPSILON) return null;
  const inv: HomographyMatrix = [
    (e * i - f * h) / det,
    (c * h - b * i) / det,
    (b * f - c * e) / det,
    (f * g - d * i) / det,
    (a * i - c * g) / det,
    (c * d - a * f) / det,
    (d * h - e * g) / det,
    (b * g - a * h) / det,
    (a * e - b * d) / det,
  ];
  if (!inv.every((value) => Number.isFinite(value))) return null;
  if (Math.abs(inv[8]) > SINGULAR_EPSILON) {
    for (let k = 0; k < 9; k++) inv[k] /= inv[8];
  }
  return inv;
}

/**
 * Гомография единичного квадрата в нормализованные углы калибровки.
 * Для исходного прямоугольника возвращается точная единичная матрица.
 */
export function computeProjectorHomography(
  corners: readonly ProjectorCalibrationPoint[],
): HomographyMatrix | null {
  if (!isValidProjectorQuad(corners)) return null;
  if (isIdentityProjectorCorners(corners)) {
    return [...IDENTITY_HOMOGRAPHY] as HomographyMatrix;
  }
  return computeHomography(UNIT_SQUARE_CORNERS, corners);
}

/**
 * Активная матрица коррекции: null — коррекция выключена (тождественное
 * отображение). Для включённой коррекции возвращает гомографию (включая
 * единичную для исходного прямоугольника).
 */
export function projectorCalibrationMatrix(
  calibration: ProjectorCalibrationState,
): HomographyMatrix | null {
  if (!calibration.enabled) return null;
  return computeProjectorHomography(calibration.corners);
}

function projectNormalizedPoint(
  calibration: ProjectorCalibrationState,
  point: ProjectorCalibrationPoint,
): ProjectorCalibrationPoint | null {
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return null;
  if (!calibration.enabled || isIdentityProjectorCorners(calibration.corners)) {
    return { x: point.x, y: point.y };
  }
  const matrix = projectorCalibrationMatrix(calibration);
  if (!matrix) return null;
  return applyHomography(matrix, point);
}

/**
 * Прямое отображение точки исходного кадра (px) в экранные координаты
 * окна проекции (px). При выключенной коррекции возвращает точку без изменений.
 */
export function projectSourcePointToScreen(
  calibration: ProjectorCalibrationState,
  point: ProjectorCalibrationPoint,
  width: number,
  height: number,
): ProjectorCalibrationPoint | null {
  if (width <= 0 || height <= 0) return null;
  const mapped = projectNormalizedPoint(calibration, {
    x: point.x / width,
    y: point.y / height,
  });
  if (!mapped) return null;
  return { x: mapped.x * width, y: mapped.y * height };
}

/**
 * Обратное отображение экранной точки окна проекции (px) в координаты
 * исходного (неискажённого) кадра. Точка вне области коррекции → null.
 */
export function screenPointToSourcePoint(
  calibration: ProjectorCalibrationState,
  point: ProjectorCalibrationPoint,
  width: number,
  height: number,
): ProjectorCalibrationPoint | null {
  if (width <= 0 || height <= 0) return null;
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return null;
  if (!calibration.enabled || isIdentityProjectorCorners(calibration.corners)) {
    return { x: point.x, y: point.y };
  }
  const matrix = projectorCalibrationMatrix(calibration);
  if (!matrix) return null;
  const inverse = invertHomography(matrix);
  if (!inverse) return null;
  const source = applyHomography(inverse, {
    x: point.x / width,
    y: point.y / height,
  });
  if (!source) return null;
  const epsilon = 1e-7;
  if (
    source.x < -epsilon ||
    source.x > 1 + epsilon ||
    source.y < -epsilon ||
    source.y > 1 + epsilon
  ) {
    return null;
  }
  return {
    x: clamp01(source.x) * width,
    y: clamp01(source.y) * height,
  };
}

function homographyToCssMatrix3d(matrix: HomographyMatrix): string {
  const [h0, h1, h2, h3, h4, h5, h6, h7, h8] = matrix;
  return `matrix3d(${[h0, h3, 0, h6, h1, h4, 0, h7, 0, 0, 1, 0, h2, h5, 0, h8].join(', ')})`;
}

/**
 * CSS transform для элемента размером width×height (transform-origin: 0 0),
 * реализующий перспективное преобразование углов кадра в углы калибровки.
 * Возвращает null, если коррекция выключена, невалидна или не меняет кадр.
 */
export function projectorWarpCssTransform(
  calibration: ProjectorCalibrationState,
  width: number,
  height: number,
): string | null {
  if (!calibration.enabled || width <= 0 || height <= 0) return null;
  if (!isValidProjectorQuad(calibration.corners)) return null;
  if (isIdentityProjectorCorners(calibration.corners)) return null;

  const sourcePixels: ProjectorCalibrationPoint[] = [
    { x: 0, y: 0 },
    { x: width, y: 0 },
    { x: width, y: height },
    { x: 0, y: height },
  ];
  const targetPixels: ProjectorCalibrationPoint[] = calibration.corners.map((corner) => ({
    x: corner.x * width,
    y: corner.y * height,
  }));
  const matrix = computeHomography(sourcePixels, targetPixels);
  if (!matrix) return null;
  return homographyToCssMatrix3d(matrix);
}
