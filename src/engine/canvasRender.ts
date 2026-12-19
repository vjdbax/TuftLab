/**
 * Чистая сборка пикселей холста: применяет маску ковра к изображению.
 *
 * Пиксели с rugMask === 0 (удалённый фон и области «Волшебной палочки»)
 * получают alpha = 0 — под ними видна шахматная подложка холста, а не белый фон.
 * Правило действует в ОБОИХ режимах просмотра: «Оригинал» и «Цвета пряжи».
 *
 * Модуль не зависит от React и использует только типизированные буферы,
 * поэтому одинаково проверяется в браузере и в юнит-тестах (Node).
 */
import type { ContourPath, Rgb, ViewMode } from '../types';

/** Входные данные сборки кадра холста. */
export interface RugRenderInput {
  /** RGBA-данные исходного эскиза рабочего размера. */
  source: Uint8ClampedArray;
  /** Рабочая ширина эскиза, px. */
  width: number;
  /** Рабочая высота эскиза, px. */
  height: number;
  /** Маска ковра: 1 — ковёр, 0 — прозрачный фон; null — маскирование выключено. */
  mask: Uint8Array | null;
  /** Режим просмотра: оригинал или квантизованная «пряжа». */
  viewMode: ViewMode;
  /** Карта цветов палитры (−1 — фон) или null, если палитра ещё не посчитана. */
  colorMap: Int16Array | null;
  /** Цвета палитры, индексуемые по colorMap. */
  palette: Rgb[] | null;
  /** Подсвечиваемый цвет (индекс палитры) или null, если подсветка выключена. */
  highlightColor: number | null;
}

/** Яркость цветов, не входящих в подсвечиваемую зону, при активной подсветке.
    Приглушение сильное (0.1), чтобы выбранный цвет читался мгновенно —
    в том числе тёмные тона на тёмном фоне холста. */
const DIM_FACTOR = 0.1;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Возвращает RGBA-буфер кадра холста размером `width * height`.
 * Удалённый фон (rugMask === 0) всегда полностью прозрачен — независимо от
 * режима просмотра, подсветки маски и подсветки выбранного цвета.
 */
export function composeRugPixels(input: RugRenderInput): Uint8ClampedArray {
  const { source, width, height, mask, viewMode, colorMap, palette, highlightColor } = input;
  const total = width * height;
  const output = new Uint8ClampedArray(total * 4);

  const rugMask = mask && mask.length === total ? mask : null;
  const map = colorMap && colorMap.length === total ? colorMap : null;
  const yarnMode = viewMode === 'yarn' && map !== null && palette !== null;

  for (let p = 0; p < total; p++) {
    const i = p * 4;

    // Удалённый фон остаётся полностью прозрачным (alpha = 0).
    if (rugMask && rugMask[p] !== 1) {
      continue;
    }

    if (yarnMode && map && palette) {
      const colorId = map[p];
      const rgb = colorId >= 0 ? palette[colorId] : null;
      if (!rgb) {
        continue; // фон по карте цветов — прозрачно, видна подложка
      }
      const dim = highlightColor !== null && highlightColor !== colorId;
      output[i] = dim ? Math.round(rgb.r * DIM_FACTOR) : rgb.r;
      output[i + 1] = dim ? Math.round(rgb.g * DIM_FACTOR) : rgb.g;
      output[i + 2] = dim ? Math.round(rgb.b * DIM_FACTOR) : rgb.b;
      output[i + 3] = 255;
      continue;
    }

    // Оригинал: выбранный цвет остаётся ярким, остальные затемняются.
    output[i] = source[i];
    output[i + 1] = source[i + 1];
    output[i + 2] = source[i + 2];
    output[i + 3] = source[i + 3];
    if (highlightColor !== null && map && map[p] !== highlightColor) {
      output[i] = Math.round(output[i] * DIM_FACTOR);
      output[i + 1] = Math.round(output[i + 1] * DIM_FACTOR);
      output[i + 2] = Math.round(output[i + 2] * DIM_FACTOR);
    }
  }

  return output;
}

/* ------------------------------------------------------------------ */
/*  Режим «Контуры»                                                    */
/* ------------------------------------------------------------------ */

/** Входные данные растеризации контуров. */
export interface ContourRasterInput {
  /** Векторные контуры (могут быть пустыми — останется только фон). */
  paths: ContourPath[];
  /** Рабочая ширина кадра, px. */
  width: number;
  /** Рабочая высота кадра, px. */
  height: number;
  /** Толщина линий, px (1..5). */
  thicknessPx: number;
  /** Инверсия: белые линии на чёрном фоне (для проектора). */
  inverted: boolean;
}

/**
 * Растеризует контуры в RGBA-кадр: сплошной фон (белый, либо чёрный при
 * инверсии) и поверх — векторные линии указанной толщины.
 */
export function rasterizeContours(input: ContourRasterInput): Uint8ClampedArray {
  const { paths, width, height, thicknessPx, inverted } = input;
  const total = width * height;
  const output = new Uint8ClampedArray(total * 4);
  const background = inverted ? [0, 0, 0] : [255, 255, 255];
  const line = inverted ? [255, 255, 255] : [17, 24, 39];

  for (let p = 0; p < total; p++) {
    const i = p * 4;
    output[i] = background[0];
    output[i + 1] = background[1];
    output[i + 2] = background[2];
    output[i + 3] = 255;
  }

  const radius = clamp(thicknessPx, 1, 5) / 2;
  const radiusSquared = radius * radius + 0.25;
  const stamp = (cx: number, cy: number): void => {
    const reach = Math.ceil(radius);
    for (let dy = -reach; dy <= reach; dy++) {
      const y = cy + dy;
      if (y < 0 || y >= height) continue;
      for (let dx = -reach; dx <= reach; dx++) {
        if (dx * dx + dy * dy > radiusSquared) continue;
        const x = cx + dx;
        if (x < 0 || x >= width) continue;
        const i = (y * width + x) * 4;
        output[i] = line[0];
        output[i + 1] = line[1];
        output[i + 2] = line[2];
        output[i + 3] = 255;
      }
    }
  };

  for (const path of paths) {
    const points = path.points;
    for (let k = 0; k + 1 < points.length; k++) {
      const a = points[k];
      const b = points[k + 1];
      const steps = Math.max(1, Math.ceil(Math.max(Math.abs(b.x - a.x), Math.abs(b.y - a.y)) * 2));
      for (let s = 0; s <= steps; s++) {
        const t = s / steps;
        stamp(Math.round(a.x + (b.x - a.x) * t), Math.round(a.y + (b.y - a.y) * t));
      }
    }
  }

  return output;
}

/** Входные данные векторной отрисовки контуров. */
export interface ContourVectorInput {
  /** Целевой 2D-контекст холста. */
  ctx: CanvasRenderingContext2D;
  /** Векторные контуры (могут быть пустыми — останется только фон). */
  paths: ContourPath[];
  /** Ширина области рисования в координатах изображения, px. */
  width: number;
  /** Высота области рисования в координатах изображения, px. */
  height: number;
  /** Толщина линий, px (1..5). */
  thicknessPx: number;
  /** Инверсия: белые линии на чёрном фоне (для проектора). */
  inverted: boolean;
}

/**
 * Рисует контуры ВЕКТОРНЫМИ штрихами прямо на 2D-контексте
 * (`beginPath` / `moveTo` / `lineTo` с круглыми стыками), а не растеризует
 * их в ImageData. Браузер сглаживает такие линии на каждом масштабе холста,
 * поэтому даже при увеличении 400 % линии остаются гладкими.
 *
 * Контекст должен уже содержать трансформацию зума/панорамирования/зеркала —
 * функция рисует в координатах изображения (0..width, 0..height).
 */
export function drawContourPaths(input: ContourVectorInput): void {
  const { ctx, paths, width, height, thicknessPx, inverted } = input;

  ctx.save();

  // Сплошной фон: белый, либо чёрный при инверсии (режим проектора).
  ctx.fillStyle = inverted ? '#000000' : '#ffffff';
  ctx.fillRect(0, 0, width, height);

  ctx.strokeStyle = inverted ? '#ffffff' : '#111827';
  ctx.lineWidth = clamp(thicknessPx, 1, 5);
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.miterLimit = 2;
  ctx.imageSmoothingEnabled = true;

  ctx.beginPath();
  for (const path of paths) {
    const points = path.points;
    if (points.length < 2) continue;
    ctx.moveTo(points[0].x, points[0].y);
    for (let i = 1; i < points.length; i++) {
      ctx.lineTo(points[i].x, points[i].y);
    }
  }
  ctx.stroke();

  ctx.restore();
}

/* ------------------------------------------------------------------ */
/*  Режим «Карта сложности»                                            */
/* ------------------------------------------------------------------ */

/** Входные данные карты сложности. */
export interface ComplexityRenderInput {
  /** RGBA-исходника рабочего размера. */
  source: Uint8ClampedArray;
  /** Рабочая ширина кадра, px. */
  width: number;
  /** Рабочая высота кадра, px. */
  height: number;
  /** Маска ковра: 0 → прозрачный фон. */
  mask: Uint8Array | null;
  /** Маска тонких линий (красные зоны). */
  thinLineMask: Uint8Array | null;
  /** Маска мелких деталей (оранжевые зоны). */
  smallIslandMask: Uint8Array | null;
  /** Показывать тонкие линии. */
  showThinLines: boolean;
  /** Показывать мелкие детали. */
  showSmallDetails: boolean;
}

/** Красная подсветка: участок тоньше строчки пистолета. */
const THIN_COLOR: readonly [number, number, number] = [239, 68, 68];
/** Оранжевая подсветка: мелкая деталь. */
const ISLAND_COLOR: readonly [number, number, number] = [251, 146, 60];
/** Яркость приглушённой подложки эскиза. */
const COMPLEXITY_BASE_FACTOR = 0.45;
/** Прозрачность приглушённой подложки (сквозь неё видна шахматка). */
const COMPLEXITY_BASE_ALPHA = 150;

/**
 * Собирает кадр карты сложности: приглушённый эскиз подложкой и ярко
 * подсвеченные проблемные места поверх него (тонкие линии и мелкие детали).
 */
export function composeComplexityPixels(input: ComplexityRenderInput): Uint8ClampedArray {
  const {
    source,
    width,
    height,
    mask,
    thinLineMask,
    smallIslandMask,
    showThinLines,
    showSmallDetails,
  } = input;
  const total = width * height;
  const output = new Uint8ClampedArray(total * 4);

  const rugMask = mask && mask.length === total ? mask : null;
  const thin = showThinLines && thinLineMask && thinLineMask.length === total ? thinLineMask : null;
  const islands =
    showSmallDetails && smallIslandMask && smallIslandMask.length === total
      ? smallIslandMask
      : null;

  for (let p = 0; p < total; p++) {
    if (rugMask && rugMask[p] !== 1) {
      continue; // удалённый фон остаётся прозрачным
    }
    const i = p * 4;

    // Тонкие линии — красные (приоритет над мелкими деталями).
    if (thin && thin[p] === 1) {
      output[i] = THIN_COLOR[0];
      output[i + 1] = THIN_COLOR[1];
      output[i + 2] = THIN_COLOR[2];
      output[i + 3] = 255;
      continue;
    }
    // Мелкие детали — оранжевые.
    if (islands && islands[p] === 1) {
      output[i] = ISLAND_COLOR[0];
      output[i + 1] = ISLAND_COLOR[1];
      output[i + 2] = ISLAND_COLOR[2];
      output[i + 3] = 255;
      continue;
    }

    // Приглушённая подложка эскиза.
    output[i] = Math.round(source[i] * COMPLEXITY_BASE_FACTOR);
    output[i + 1] = Math.round(source[i + 1] * COMPLEXITY_BASE_FACTOR);
    output[i + 2] = Math.round(source[i + 2] * COMPLEXITY_BASE_FACTOR);
    output[i + 3] = COMPLEXITY_BASE_ALPHA;
  }

  return output;
}

/* ------------------------------------------------------------------ */
/*  Быстрое выделение контура картинки (пульт проектора)               */
/* ------------------------------------------------------------------ */

/** Входные данные выделения контура по градиенту яркости. */
export interface EdgeContourInput {
  /** RGBA-данные исходной картинки. */
  source: Uint8ClampedArray;
  /** Ширина картинки, px. */
  width: number;
  /** Высота картинки, px. */
  height: number;
  /** Инверсия: белые линии на чёрном (по умолчанию — чёрные на белом). */
  inverted: boolean;
  /** Порог градиента яркости, 1..255 (по умолчанию 48). */
  threshold?: number;
}

/**
 * Быстро превращает картинку в трафарет: линии границ выделяются по
 * градиенту яркости (оператор Собеля 3×3) на плоском фоне.
 * Чистая функция: входной буфер не изменяется.
 */
export function edgeContourPixels(input: EdgeContourInput): Uint8ClampedArray {
  const { source, width, height, inverted } = input;
  const threshold = clamp(input.threshold ?? 48, 1, 255);
  const total = width * height;
  const output = new Uint8ClampedArray(total * 4);
  const background = inverted ? 0 : 255;
  const line = inverted ? 255 : 17;

  const luminance = (x: number, y: number): number => {
    const index = (y * width + x) * 4;
    return 0.299 * source[index] + 0.587 * source[index + 1] + 0.114 * source[index + 2];
  };

  for (let y = 0; y < height; y++) {
    const y0 = Math.max(0, y - 1);
    const y1 = Math.min(height - 1, y + 1);
    for (let x = 0; x < width; x++) {
      const x0 = Math.max(0, x - 1);
      const x1 = Math.min(width - 1, x + 1);

      const gx =
        luminance(x1, y0) +
        2 * luminance(x1, y) +
        luminance(x1, y1) -
        luminance(x0, y0) -
        2 * luminance(x0, y) -
        luminance(x0, y1);
      const gy =
        luminance(x0, y1) +
        2 * luminance(x, y1) +
        luminance(x1, y1) -
        luminance(x0, y0) -
        2 * luminance(x, y0) -
        luminance(x1, y0);

      const magnitude = Math.sqrt(gx * gx + gy * gy) / 4;
      const value = magnitude >= threshold ? line : background;
      const index = (y * width + x) * 4;
      output[index] = value;
      output[index + 1] = value;
      output[index + 2] = value;
      output[index + 3] = 255;
    }
  }

  return output;
}
