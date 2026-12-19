/**
 * Чистые алгоритмы подготовки изображения и построения маски ковра.
 * Модуль не зависит от React и использует только Web APIs (Canvas 2D).
 */
import type { BackgroundMode } from '../types';

/** Максимальный размер рабочего изображения по длинной стороне, px. */
export const MAX_WORKING_SIZE = 1200;

/** Порог альфа-канала: значение меньше порога считается фоном. */
const ALPHA_THRESHOLD = 128;

/** Квадрат максимального цветового расстояния в RGB (255,255,255). */
const MAX_COLOR_DISTANCE_SQUARED = 3 * 255 * 255;

const SUPPORTED_MIME_TYPES: readonly string[] = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/svg+xml',
];
const SUPPORTED_EXTENSIONS = /\.(png|jpe?g|webp|svg)$/i;

/** Режим инструмента «Волшебная палочка». */
export type MagicWandMode = 'remove' | 'restore';

/** Изображение, подготовленное для анализа (ограничено MAX_WORKING_SIZE). */
export interface PreparedImage {
  /** Скрытый canvas с отрисованным изображением рабочего размера. */
  canvas: HTMLCanvasElement;
  /** Пиксели рабочего изображения. */
  imageData: ImageData;
  /** Рабочая ширина, px. */
  width: number;
  /** Рабочая высота, px. */
  height: number;
  /** Исходная ширина файла, px. */
  originalWidth: number;
  /** Исходная высота файла, px. */
  originalHeight: number;
  /** В исходнике есть прозрачные пиксели (используются как фон). */
  hasTransparency: boolean;
}

/** Прямоугольная область непустых пикселей маски. */
export interface BoundingBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Результат расчёта площади ковра. */
export interface RugAreaResult {
  boundingBox: BoundingBox | null;
  /** Количество пикселей ковра (маска = 1). */
  rugPixels: number;
  /** Доля пикселей ковра внутри его bounding box, %. */
  fillRatio: number;
  /** Чистая площадь ковра, см². */
  areaCm2: number;
  /** Чистая площадь ковра, м². */
  areaM2: number;
}

interface MaskScan {
  found: boolean;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  count: number;
}

/* ------------------------------------------------------------------ */
/*  Внутренние утилиты                                                 */
/* ------------------------------------------------------------------ */

function packRgb(data: Uint8ClampedArray, pixelIndex: number): number {
  const i = pixelIndex * 4;
  return (data[i] << 16) | (data[i + 1] << 8) | data[i + 2];
}

function distanceSquared(a: number, b: number): number {
  const dr = ((a >> 16) & 0xff) - ((b >> 16) & 0xff);
  const dg = ((a >> 8) & 0xff) - ((b >> 8) & 0xff);
  const db = (a & 0xff) - (b & 0xff);
  return dr * dr + dg * dg + db * db;
}

/** Квадрат порога цветового расстояния для чувствительности 0–100. */
function thresholdSquared(tolerance: number): number {
  const normalized = Math.min(100, Math.max(0, tolerance)) / 100;
  return normalized * normalized * MAX_COLOR_DISTANCE_SQUARED;
}

function loadHtmlImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = (): void => resolve(image);
    image.onerror = (): void => reject(new Error('Не удалось загрузить изображение'));
    image.src = url;
  });
}

/* ------------------------------------------------------------------ */
/*  Подготовка изображения                                             */
/* ------------------------------------------------------------------ */

/** Проверяет, поддерживается ли формат файла (PNG, JPG/JPEG, WebP, SVG). */
export function isSupportedImageFile(file: File): boolean {
  const type = file.type.toLowerCase();
  if (type !== '' && SUPPORTED_MIME_TYPES.includes(type)) {
    return true;
  }
  return SUPPORTED_EXTENSIONS.test(file.name);
}

/**
 * Коэффициент масштабирования рабочего изображения: только уменьшение крупных
 * снимков до MAX_WORKING_SIZE. Маленькие картинки остаются в родном разрешении:
 * размытый апскейл здесь создавал бы краевую бахрому до VektorLab.
 */
export function computeWorkingScale(sourceWidth: number, sourceHeight: number): number {
  const maxSide = Math.max(sourceWidth, sourceHeight);
  if (maxSide <= MAX_WORKING_SIZE || maxSide <= 0) return 1;
  return MAX_WORKING_SIZE / maxSide;
}

/** Рисует изображение на скрытый canvas с сохранением пропорций и лимитом 1200 px. */
function prepareImage(image: HTMLImageElement): PreparedImage {
  const originalWidth = image.naturalWidth > 0 ? image.naturalWidth : image.width;
  const originalHeight = image.naturalHeight > 0 ? image.naturalHeight : image.height;
  // SVG без явных размеров: берём разумный квадрат по умолчанию.
  const sourceWidth = originalWidth > 0 ? originalWidth : 1024;
  const sourceHeight = originalHeight > 0 ? originalHeight : 1024;

  const scale = computeWorkingScale(sourceWidth, sourceHeight);
  const width = Math.max(1, Math.round(sourceWidth * scale));
  const height = Math.max(1, Math.round(sourceHeight * scale));

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) {
    throw new Error('Canvas 2D недоступен');
  }

  context.clearRect(0, 0, width, height);
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = 'high';
  context.drawImage(image, 0, 0, width, height);

  const imageData = context.getImageData(0, 0, width, height);

  let hasTransparency = false;
  const data = imageData.data;
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] < ALPHA_THRESHOLD) {
      hasTransparency = true;
      break;
    }
  }

  return {
    canvas,
    imageData,
    width,
    height,
    originalWidth: sourceWidth,
    originalHeight: sourceHeight,
    hasTransparency,
  };
}

/** Загружает файл и подготавливает изображение для анализа. */
export async function loadImageFromFile(file: File): Promise<PreparedImage> {
  if (!isSupportedImageFile(file)) {
    throw new Error('Неподдерживаемый формат изображения');
  }
  const url = URL.createObjectURL(file);
  try {
    const image = await loadHtmlImage(url);
    return prepareImage(image);
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Загружает изображение из data:URL (восстановление сохранённого проекта). */
export async function loadImageFromDataUrl(dataUrl: string): Promise<PreparedImage> {
  const image = await loadHtmlImage(dataUrl);
  return prepareImage(image);
}

/* ------------------------------------------------------------------ */
/*  Маска ковра                                                        */
/* ------------------------------------------------------------------ */

/**
 * Строит маску ковра: 1 = ковёр, 0 = фон.
 * mode 'rectangle' — весь прямоугольник без удаления фона.
 * mode 'auto' — прозрачность исходника либо BFS-заливка от краёв по порогу tolerance (0–100).
 */
export function createRugMask(
  image: PreparedImage,
  mode: BackgroundMode,
  tolerance: number,
): Uint8Array {
  const width = image.width;
  const height = image.height;
  const total = width * height;
  const mask = new Uint8Array(total);

  if (mode === 'rectangle') {
    mask.fill(1);
    return mask;
  }

  const data = image.imageData.data;

  // Исходник уже с прозрачностью — альфа-канал и есть фон.
  if (image.hasTransparency) {
    for (let p = 0; p < total; p++) {
      mask[p] = data[p * 4 + 3] >= ALPHA_THRESHOLD ? 1 : 0;
    }
    return mask;
  }

  // Непрозрачный фон: заливка от всех крайних пикселей.
  mask.fill(1);
  const limit = thresholdSquared(tolerance);
  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);
  const roots = new Int32Array(total);
  let head = 0;
  let tail = 0;

  const seed = (x: number, y: number): void => {
    const index = y * width + x;
    if (visited[index] === 1) {
      return;
    }
    visited[index] = 1;
    mask[index] = 0;
    roots[index] = index;
    queue[tail] = index;
    tail += 1;
  };

  for (let x = 0; x < width; x++) {
    seed(x, 0);
    if (height > 1) {
      seed(x, height - 1);
    }
  }
  for (let y = 0; y < height; y++) {
    seed(0, y);
    if (width > 1) {
      seed(width - 1, y);
    }
  }

  const tryVisit = (n: number, rootIndex: number, rootColor: number): void => {
    if (visited[n] === 1) {
      return;
    }
    if (distanceSquared(packRgb(data, n), rootColor) > limit) {
      return;
    }
    visited[n] = 1;
    mask[n] = 0;
    roots[n] = rootIndex;
    queue[tail] = n;
    tail += 1;
  };

  while (head < tail) {
    const index = queue[head];
    head += 1;
    const rootIndex = roots[index];
    const rootColor = packRgb(data, rootIndex);
    const x = index % width;
    const y = (index / width) | 0;

    if (x > 0) {
      tryVisit(index - 1, rootIndex, rootColor);
    }
    if (x + 1 < width) {
      tryVisit(index + 1, rootIndex, rootColor);
    }
    if (y > 0) {
      tryVisit(index - width, rootIndex, rootColor);
    }
    if (y + 1 < height) {
      tryVisit(index + width, rootIndex, rootColor);
    }
  }

  return mask;
}

/**
 * Клик «Волшебной палочкой»: находит связную область цвета от стартового пикселя
 * и удаляет (mode 'remove') или возвращает (mode 'restore') её в маску.
 * Возвращает число затронутых пикселей.
 */
export function magicWandToggle(
  imageData: ImageData,
  mask: Uint8Array,
  startX: number,
  startY: number,
  tolerance: number,
  mode: MagicWandMode,
): number {
  const width = imageData.width;
  const height = imageData.height;
  const total = width * height;
  if (mask.length !== total) {
    return 0;
  }
  if (startX < 0 || startY < 0 || startX >= width || startY >= height) {
    return 0;
  }

  const data = imageData.data;
  const seedIndex = startY * width + startX;
  const seedColor = packRgb(data, seedIndex);
  const limit = thresholdSquared(tolerance);

  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;
  visited[seedIndex] = 1;
  queue[tail] = seedIndex;
  tail += 1;

  const tryVisit = (n: number): void => {
    if (visited[n] === 1) {
      return;
    }
    if (distanceSquared(packRgb(data, n), seedColor) > limit) {
      return;
    }
    visited[n] = 1;
    queue[tail] = n;
    tail += 1;
  };

  while (head < tail) {
    const index = queue[head];
    head += 1;
    const x = index % width;
    const y = (index / width) | 0;

    if (x > 0) {
      tryVisit(index - 1);
    }
    if (x + 1 < width) {
      tryVisit(index + 1);
    }
    if (y > 0) {
      tryVisit(index - width);
    }
    if (y + 1 < height) {
      tryVisit(index + width);
    }
  }

  const value = mode === 'remove' ? 0 : 1;
  let changed = 0;
  for (let p = 0; p < total; p++) {
    if (visited[p] === 1) {
      mask[p] = value;
      changed += 1;
    }
  }
  return changed;
}

/* ------------------------------------------------------------------ */
/*  Геометрия и площадь                                                */
/* ------------------------------------------------------------------ */

function scanMask(mask: Uint8Array, width: number, height: number): MaskScan {
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  let count = 0;

  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      if (mask[row + x] === 1) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        count += 1;
      }
    }
  }

  return { found: maxX >= 0, minX, minY, maxX, maxY, count };
}

/** Число пикселей ковра (1) в маске. */
export function countRugPixels(mask: Uint8Array): number {
  let count = 0;
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] === 1) {
      count += 1;
    }
  }
  return count;
}

/** Bounding box самого ковра по непустым пикселям маски (или null, если маска пуста). */
export function computeBoundingBox(
  mask: Uint8Array,
  width: number,
  height: number,
): BoundingBox | null {
  if (mask.length !== width * height) {
    return null;
  }
  const scan = scanMask(mask, width, height);
  if (!scan.found) {
    return null;
  }
  return {
    x: scan.minX,
    y: scan.minY,
    width: scan.maxX - scan.minX + 1,
    height: scan.maxY - scan.minY + 1,
  };
}

/**
 * Точная площадь ковра.
 * physicalWidthCm / physicalHeightCm — заданные габариты всего эскиза в сантиметрах.
 */
export function computeRugArea(
  mask: Uint8Array,
  width: number,
  height: number,
  physicalWidthCm: number,
  physicalHeightCm: number,
): RugAreaResult {
  if (mask.length !== width * height) {
    return { boundingBox: null, rugPixels: 0, fillRatio: 0, areaCm2: 0, areaM2: 0 };
  }

  const scan = scanMask(mask, width, height);
  const boundingBox: BoundingBox | null = scan.found
    ? {
        x: scan.minX,
        y: scan.minY,
        width: scan.maxX - scan.minX + 1,
        height: scan.maxY - scan.minY + 1,
      }
    : null;

  const cmPerPxX = width > 0 ? physicalWidthCm / width : 0;
  const cmPerPxY = height > 0 ? physicalHeightCm / height : 0;
  const areaCm2 = scan.count * cmPerPxX * cmPerPxY;
  const boxArea = boundingBox ? boundingBox.width * boundingBox.height : 0;
  const fillRatio = boxArea > 0 ? (scan.count / boxArea) * 100 : 0;

  return {
    boundingBox,
    rugPixels: scan.count,
    fillRatio,
    areaCm2,
    areaM2: areaCm2 / 10000,
  };
}
