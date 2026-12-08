/**
 * Вспомогательные слои разметки холста: геометрия сетки в сантиметрах,
 * центрального креста с диагоналями, концентрических окружностей и
 * наклонных параллельных направляющих.
 *
 * Чистый модуль: только математика координат + отрисовка векторных линий
 * на Canvas. Никакой зависимости от React и состояния приложения.
 * Все координаты возвращаются в пикселях рабочего изображения и
 * привязываются к прямоугольнику ковра (`GuideBox`) в реальных см.
 */
import type { GuideColorId, GuideSettings } from '../types';

/* ------------------------------------------------------------------ */
/*  Типы                                                               */
/* ------------------------------------------------------------------ */

/** Прямоугольник ковра: положение в рабочем изображении (px) + габариты в см. */
export interface GuideBox {
  /** Левая граница ковра в пикселях изображения. */
  x: number;
  /** Верхняя граница ковра в пикселях изображения. */
  y: number;
  /** Ширина ковра в пикселях изображения. */
  width: number;
  /** Высота ковра в пикселях изображения. */
  height: number;
  /** Ширина ковра в сантиметрах. */
  widthCm: number;
  /** Высота ковра в сантиметрах. */
  heightCm: number;
}

/** Отрезок разметки (в координатах изображения). */
export interface GuideLine {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  /** Подпись в сантиметрах (только у линий сетки). */
  label?: string;
}

/** Окружность/эллипс разметки (в координатах изображения). */
export interface GuideCircle {
  cx: number;
  cy: number;
  /** Полуось по X, px. */
  radiusX: number;
  /** Полуось по Y, px. */
  radiusY: number;
  /** Радиус в сантиметрах (для тестов и отладки). */
  radiusCm: number;
}

/** Готовая геометрия всех включённых слоёв разметки. */
export interface GuideGeometry {
  lines: GuideLine[];
  circles: GuideCircle[];
}

/** Параметры отрисовки геометрии на Canvas. */
export interface GuideDrawParams {
  ctx: CanvasRenderingContext2D;
  geometry: GuideGeometry;
  color: GuideColorId;
  /** Прозрачность 0.15–1. */
  opacity: number;
  /** Толщина линии в координатах контекста. */
  lineWidth: number;
  /** Размер подписей в координатах контекста (0 — без подписей). */
  fontSize: number;
}

/* ------------------------------------------------------------------ */
/*  Константы и цвета                                                   */
/* ------------------------------------------------------------------ */

/** Стандартные шаги сетки, см. */
export const GUIDE_GRID_STEPS_CM: readonly number[] = [5, 10, 15, 20];

/** Нижняя и верхняя границы прозрачности. */
export const GUIDE_MIN_OPACITY = 0.15;
export const GUIDE_MAX_OPACITY = 1;

/** Диапазон углов наклонных направляющих, градусы. */
export const GUIDE_MIN_ANGLE_DEG = 0;
export const GUIDE_MAX_ANGLE_DEG = 180;

/** Допустимые шаги разметки, см (защита от 0 и отрицательных значений). */
export const GUIDE_MIN_STEP_CM = 1;
export const GUIDE_MAX_STEP_CM = 500;

/** Палитра цветов линий разметки. */
export const GUIDE_COLOR_OPTIONS: readonly {
  id: GuideColorId;
  label: string;
  css: string;
}[] = [
  { id: 'cyan', label: 'Голубой', css: '#38bdf8' },
  { id: 'red', label: 'Красный', css: '#f43f5e' },
  { id: 'green', label: 'Зелёный', css: '#4ade80' },
  { id: 'white', label: 'Белый', css: '#f8fafc' },
  { id: 'black', label: 'Чёрный', css: '#0f172a' },
];

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

/** CSS-цвет по идентификатору (палитра по умолчанию — голубой). */
export function guideCssColor(id: GuideColorId): string {
  const found = GUIDE_COLOR_OPTIONS.find((option) => option.id === id);
  return found ? found.css : GUIDE_COLOR_OPTIONS[0].css;
}

/** CSS-цвет с прозрачностью (rgba). */
export function guideRgba(id: GuideColorId, opacity: number): string {
  const css = guideCssColor(id);
  const hex = /^#([0-9a-f]{6})$/i.exec(css);
  const value = hex ? parseInt(hex[1], 16) : 0;
  const r = (value >> 16) & 255;
  const g = (value >> 8) & 255;
  const b = value & 255;
  return `rgba(${r}, ${g}, ${b}, ${clamp(opacity, GUIDE_MIN_OPACITY, GUIDE_MAX_OPACITY).toFixed(3)})`;
}

/* ------------------------------------------------------------------ */
/*  Настройки по умолчанию и нормализация                               */
/* ------------------------------------------------------------------ */

/** Настройки по умолчанию: все слои выключены, стиль — голубой 70 %. */
export function createDefaultGuideSettings(): GuideSettings {
  return {
    gridEnabled: false,
    gridStepCm: 10,
    crossEnabled: false,
    circlesEnabled: false,
    circleStepCm: 10,
    angledEnabled: false,
    angleDeg: 45,
    angleStepCm: 10,
    color: 'cyan',
    opacity: 0.7,
  };
}

function numberOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function boolOr(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function colorOr(value: unknown, fallback: GuideColorId): GuideColorId {
  return GUIDE_COLOR_OPTIONS.some((option) => option.id === value)
    ? (value as GuideColorId)
    : fallback;
}

function stepOr(value: unknown, fallback: number): number {
  return clamp(numberOr(value, fallback), GUIDE_MIN_STEP_CM, GUIDE_MAX_STEP_CM);
}

/**
 * Нормализация частичных настроек (например, из IPC): битые поля
 * заменяются значениями по умолчанию, числа зажимаются в допуски.
 */
export function normalizeGuideSettings(raw: unknown): GuideSettings {
  const defaults = createDefaultGuideSettings();
  if (typeof raw !== 'object' || raw === null) return defaults;
  const source = raw as Record<string, unknown>;
  return {
    gridEnabled: boolOr(source.gridEnabled, defaults.gridEnabled),
    gridStepCm: stepOr(source.gridStepCm, defaults.gridStepCm),
    crossEnabled: boolOr(source.crossEnabled, defaults.crossEnabled),
    circlesEnabled: boolOr(source.circlesEnabled, defaults.circlesEnabled),
    circleStepCm: stepOr(source.circleStepCm, defaults.circleStepCm),
    angledEnabled: boolOr(source.angledEnabled, defaults.angledEnabled),
    angleDeg: clamp(
      numberOr(source.angleDeg, defaults.angleDeg),
      GUIDE_MIN_ANGLE_DEG,
      GUIDE_MAX_ANGLE_DEG,
    ),
    angleStepCm: stepOr(source.angleStepCm, defaults.angleStepCm),
    color: colorOr(source.color, defaults.color),
    opacity: clamp(
      numberOr(source.opacity, defaults.opacity),
      GUIDE_MIN_OPACITY,
      GUIDE_MAX_OPACITY,
    ),
  };
}

/** Габариты ковра валидны для расчёта разметки. */
export function isValidGuideBox(box: GuideBox | null | undefined): box is GuideBox {
  return (
    box !== null &&
    box !== undefined &&
    Number.isFinite(box.x) &&
    Number.isFinite(box.y) &&
    box.width > 0 &&
    box.height > 0 &&
    box.widthCm > 0 &&
    box.heightCm > 0
  );
}

/* ------------------------------------------------------------------ */
/*  Геометрия слоёв                                                     */
/* ------------------------------------------------------------------ */

/**
 * Квадратная сетка в реальных сантиметрах: вертикальные и горизонтальные
 * линии через каждые `stepCm` (границы ковра не дублируются — их рисует
 * сам эскиз). Подписи — значения в сантиметрах по краю.
 */
export function buildGridLines(box: GuideBox, stepCm: number): GuideLine[] {
  if (!isValidGuideBox(box)) return [];
  const step = clamp(stepCm, GUIDE_MIN_STEP_CM, GUIDE_MAX_STEP_CM);
  const pxPerCmX = box.width / box.widthCm;
  const pxPerCmY = box.height / box.heightCm;
  const lines: GuideLine[] = [];

  const epsilon = step * 1e-6;
  for (let cm = step; cm < box.widthCm - epsilon; cm += step) {
    const x = box.x + cm * pxPerCmX;
    lines.push({ x1: x, y1: box.y, x2: x, y2: box.y + box.height, label: String(Math.round(cm)) });
  }
  for (let cm = step; cm < box.heightCm - epsilon; cm += step) {
    const y = box.y + cm * pxPerCmY;
    lines.push({ x1: box.x, y1: y, x2: box.x + box.width, y2: y, label: String(Math.round(cm)) });
  }
  return lines;
}

/** Центральный крест (+) через центр ковра и обе диагонали (×). */
export function buildCrossLines(box: GuideBox): GuideLine[] {
  if (!isValidGuideBox(box)) return [];
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  const x0 = box.x;
  const y0 = box.y;
  const x1 = box.x + box.width;
  const y1 = box.y + box.height;
  return [
    { x1: cx, y1: y0, x2: cx, y2: y1 }, // вертикальная ось
    { x1: x0, y1: cy, x2: x1, y2: cy }, // горизонтальная ось
    { x1: x0, y1: y0, x2: x1, y2: y1 }, // диагональ \
    { x1: x1, y1: y0, x2: x0, y2: y1 }, // диагональ /
  ];
}

/**
 * Концентрические окружности из центра ковра с шагом в сантиметрах.
 * Радиусы не выходят за габариты ковра (вписанная область).
 */
export function buildCircleGuides(box: GuideBox, stepCm: number): GuideCircle[] {
  if (!isValidGuideBox(box)) return [];
  const step = clamp(stepCm, GUIDE_MIN_STEP_CM, GUIDE_MAX_STEP_CM);
  const pxPerCmX = box.width / box.widthCm;
  const pxPerCmY = box.height / box.heightCm;
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  const maxRadiusCm = Math.min(box.widthCm, box.heightCm) / 2;

  const circles: GuideCircle[] = [];
  const epsilon = step * 1e-6;
  for (let cm = step; cm <= maxRadiusCm + epsilon; cm += step) {
    const value = Math.min(cm, maxRadiusCm);
    circles.push({
      cx,
      cy,
      radiusX: value * pxPerCmX,
      radiusY: value * pxPerCmY,
      radiusCm: value,
    });
  }
  return circles;
}

/** Liang–Barsky: отрезок в системе координат ковра (см) → тот же отрезок, обрезанный по прямоугольнику. */
function clipSegmentToBoxCm(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  widthCm: number,
  heightCm: number,
): { x1: number; y1: number; x2: number; y2: number } | null {
  let t0 = 0;
  let t1 = 1;
  const dx = x2 - x1;
  const dy = y2 - y1;

  const p = [-dx, dx, -dy, dy];
  const q = [x1, widthCm - x1, y1, heightCm - y1];

  for (let i = 0; i < 4; i++) {
    if (p[i] === 0) {
      if (q[i] < 0) return null; // Параллельно стороне и снаружи.
      continue;
    }
    const t = q[i] / p[i];
    if (p[i] < 0) {
      if (t > t1) return null;
      if (t > t0) t0 = t;
    } else {
      if (t < t0) return null;
      if (t < t1) t1 = t;
    }
  }
  return {
    x1: x1 + t0 * dx,
    y1: y1 + t0 * dy,
    x2: x1 + t1 * dx,
    y2: y1 + t1 * dy,
  };
}

/**
 * Наклонные параллельные направляющие: семейство параллельных линий под
 * углом `angleDeg` (0° — горизонтальные, 90° — вертикальные) с шагом
 * `stepCm` по нормали. Линии обрезаются по габаритам ковра.
 */
export function buildAngledLines(box: GuideBox, angleDeg: number, stepCm: number): GuideLine[] {
  if (!isValidGuideBox(box)) return [];
  const angle =
    (((angleDeg % 180) + 180) % 180) * (Math.PI / 180);
  const step = clamp(stepCm, GUIDE_MIN_STEP_CM, GUIDE_MAX_STEP_CM);

  const dirX = Math.cos(angle);
  const dirY = Math.sin(angle);
  // Нормаль к направлению линий: смещения идут вдоль неё.
  const normalX = -dirY;
  const normalY = dirX;

  const halfW = box.widthCm / 2;
  const halfH = box.heightCm / 2;
  const centerCmX = halfW;
  const centerCmY = halfH;
  // Максимальное смещение по нормали, чтобы пересечь прямоугольник.
  const supportCm = halfW * Math.abs(normalX) + halfH * Math.abs(normalY);

  const maxOffset = Math.floor(supportCm / step);
  // Защита от слишком мелкого шага на большом ковре.
  const maxLines = 400;
  const from = Math.max(-maxOffset, -maxLines);
  const to = Math.min(maxOffset, maxLines);

  const pxPerCmX = box.width / box.widthCm;
  const pxPerCmY = box.height / box.heightCm;
  // Длина отрезка до обрезки — с запасом за пределы прямоугольника.
  const lengthCm = box.widthCm + box.heightCm;

  const lines: GuideLine[] = [];
  for (let k = from; k <= to; k++) {
    const offsetCm = k * step;
    const baseX = centerCmX + normalX * offsetCm;
    const baseY = centerCmY + normalY * offsetCm;
    const clipped = clipSegmentToBoxCm(
      baseX - dirX * lengthCm,
      baseY - dirY * lengthCm,
      baseX + dirX * lengthCm,
      baseY + dirY * lengthCm,
      box.widthCm,
      box.heightCm,
    );
    if (!clipped) continue;
    lines.push({
      x1: box.x + clipped.x1 * pxPerCmX,
      y1: box.y + clipped.y1 * pxPerCmY,
      x2: box.x + clipped.x2 * pxPerCmX,
      y2: box.y + clipped.y2 * pxPerCmY,
    });
  }
  return lines;
}

/** Собирает геометрию всех включённых в настройках слоёв. */
export function buildGuideGeometry(settings: GuideSettings, box: GuideBox | null): GuideGeometry {
  const geometry: GuideGeometry = { lines: [], circles: [] };
  if (!isValidGuideBox(box)) return geometry;

  if (settings.gridEnabled) {
    geometry.lines.push(...buildGridLines(box, settings.gridStepCm));
  }
  if (settings.crossEnabled) {
    geometry.lines.push(...buildCrossLines(box));
  }
  if (settings.circlesEnabled) {
    geometry.circles.push(...buildCircleGuides(box, settings.circleStepCm));
  }
  if (settings.angledEnabled) {
    geometry.lines.push(...buildAngledLines(box, settings.angleDeg, settings.angleStepCm));
  }
  return geometry;
}

/* ------------------------------------------------------------------ */
/*  Отрисовка                                                           */
/* ------------------------------------------------------------------ */

/**
 * Рисует геометрию разметки чёткими векторными линиями Canvas:
 * линии со скруглёнными стыками + подписи сантиметров по краю.
 */
export function drawGuideGeometry(params: GuideDrawParams): void {
  const { ctx, geometry, color, opacity, lineWidth, fontSize } = params;
  if (geometry.lines.length === 0 && geometry.circles.length === 0) return;

  const alpha = clamp(opacity, GUIDE_MIN_OPACITY, GUIDE_MAX_OPACITY);
  ctx.save();
  ctx.strokeStyle = guideRgba(color, alpha);
  ctx.fillStyle = guideRgba(color, alpha);
  ctx.lineWidth = Math.max(lineWidth, 0.1);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  for (const line of geometry.lines) {
    ctx.beginPath();
    ctx.moveTo(line.x1, line.y1);
    ctx.lineTo(line.x2, line.y2);
    ctx.stroke();
  }

  for (const circle of geometry.circles) {
    ctx.beginPath();
    ctx.ellipse(circle.cx, circle.cy, circle.radiusX, circle.radiusY, 0, 0, Math.PI * 2);
    ctx.stroke();
  }

  if (fontSize > 0) {
    ctx.font = `${fontSize}px system-ui, -apple-system, "Segoe UI", sans-serif`;
    ctx.textBaseline = 'top';
    ctx.textAlign = 'left';
    const inset = fontSize * 0.3;
    for (const line of geometry.lines) {
      if (!line.label) continue;
      ctx.fillText(line.label, line.x1 + inset, line.y1 + inset);
    }
  }

  ctx.restore();
}
