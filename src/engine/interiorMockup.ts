/**
 * Движок перспективного рендера для живой примерки ковра в интерьере.
 * Чистые функции на TypeScript без зависимостей от React и внешних URL.
 *
 * Возможности:
 * - Проективное преобразование (Homography 3×3) методом Гаусса 8×8
 * - Обратное отображение пикселей комнаты в координаты эскиза с билинейной интерполяцией
 * - Строгий учёт маски ковра (rugMask === 0 → прозрачно, не рисуется)
 * - Процедурная текстура ворса (детерминированный микро-шум)
 * - Мягкая тень: контактная снизу (пол) или объёмная со смещением (стена)
 * - Настройка яркости ковра (60–140%)
 * - Поворот ковра перед проекцией
 */

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** 2D-точка с плавающей точкой. */
export interface Point2D {
  x: number;
  y: number;
}

/** 3×3 матрица в виде плоского массива из 9 чисел (рядовая приоритетность). */
export type Matrix3x3 = [number, number, number, number, number, number, number, number, number];

/** Настройка рендера ковра в комнате. */
export interface InteriorMockupOptions {
  /** Ширина и высота целевого холста (комнаты), px. */
  width: number;
  /** Высота целевого холста, px. */
  height: number;
  /** Исходное изображение ковра (ImageData). */
  rugImageData: ImageData;
  /** Маска ковра: 1 — ковёр, 0 — фон; null — без маски. */
  rugMask: Uint8Array | null;
  /** Четыре целевых угла ковра в координатах комнаты (по часовой, начиная с левого верхнего). */
  corners: Point2D[];
  /** Масштаб ковра (1.0 = натуральный размер в перспективе). */
  scale: number;
  /** Поворот ковра в градусах (вращается до проекции). */
  rotationDeg: number;
  /** Текстура ворса 0–100 (микро-шум волокон). */
  pileTexture: number;
  /** Интенсивность тени 0–100. */
  shadowIntensity: number;
  /** Яркость ковра 60–140 (%). */
  brightness: number;
  /** Режим: 'floor' (на полу) или 'wall' (на стене). */
  mode: 'floor' | 'wall';
}

/** Результат рендера примера ковра. */
export interface InteriorMockupResult {
  /** Финальное ImageData комнаты с наложенным ковром. */
  imageData: ImageData;
}

/* ------------------------------------------------------------------ */
/*  Линейная алгебра: матрицы 3×3                                     */
/* ------------------------------------------------------------------ */

/**
 * Умножает две матрицы 3×3 (рядовая приоритетность).
 */
function multiply3x3(a: Matrix3x3, b: Matrix3x3): Matrix3x3 {
  return [
    a[0] * b[0] + a[1] * b[3] + a[2] * b[6],
    a[0] * b[1] + a[1] * b[4] + a[2] * b[7],
    a[0] * b[2] + a[1] * b[5] + a[2] * b[8],
    a[3] * b[0] + a[4] * b[3] + a[5] * b[6],
    a[3] * b[1] + a[4] * b[4] + a[5] * b[7],
    a[3] * b[2] + a[4] * b[5] + a[5] * b[8],
    a[6] * b[0] + a[7] * b[3] + a[8] * b[6],
    a[6] * b[1] + a[7] * b[4] + a[8] * b[7],
    a[6] * b[2] + a[7] * b[5] + a[8] * b[8],
  ];
}

/**
 * Транспонирует матрицу 3×3.
 */
function transpose3x3(m: Matrix3x3): Matrix3x3 {
  return [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]];
}

/**
 * Вычисляет определитель матрицы 3×3.
 */
function determinant3x3(m: Matrix3x3): number {
  return (
    m[0] * (m[4] * m[8] - m[5] * m[7]) -
    m[1] * (m[3] * m[8] - m[5] * m[6]) +
    m[2] * (m[3] * m[7] - m[4] * m[6])
  );
}

/**
 * Инвертирует матрицу 3×3 через матрицу алгебраических дополнений.
 * Бросает ошибку, если матрица вырождена (определитель ≈ 0).
 */
export function invertMatrix3x3(m: Matrix3x3): Matrix3x3 {
  const det = determinant3x3(m);
  if (Math.abs(det) < 1e-10) {
    throw new Error('Матрица вырождена, обратная матрица не существует.');
  }
  const invDet = 1 / det;
  return [
    (m[4] * m[8] - m[5] * m[7]) * invDet,
    (m[2] * m[7] - m[1] * m[8]) * invDet,
    (m[1] * m[5] - m[2] * m[4]) * invDet,
    (m[5] * m[6] - m[3] * m[8]) * invDet,
    (m[0] * m[8] - m[2] * m[6]) * invDet,
    (m[2] * m[3] - m[0] * m[5]) * invDet,
    (m[3] * m[7] - m[4] * m[6]) * invDet,
    (m[4] * m[6] - m[0] * m[7]) * invDet,
    (m[0] * m[4] - m[1] * m[3]) * invDet,
  ];
}

/**
 * Применяет матрицу 3×3 к точке в однородных координатах [x, y, 1].
 * Возвращает нормализованные координаты (x/w, y/w).
 */
export function applyMatrix3x3(m: Matrix3x3, x: number, y: number): Point2D {
  const w = m[6] * x + m[7] * y + m[8];
  if (Math.abs(w) < 1e-10) {
    return { x: 0, y: 0 };
  }
  return { x: (m[0] * x + m[1] * y + m[2]) / w, y: (m[3] * x + m[4] * y + m[5]) / w };
}

/* ------------------------------------------------------------------ */
/*  Homography 3×3 (метод Гаусса 8×8)                                 */
/* ------------------------------------------------------------------ */

/**
 * Вычисляет матрицу гомографии H, переводящую точки из исходного пространства
 * (srcPoints) в целевое (dstPoints), 4 пары точек.
 * Составляет систему 8×8 и решает методом Гаусса с выбором главного элемента.
 */
export function computeHomography(
  srcPoints: Point2D[],
  dstPoints: Point2D[],
): Matrix3x3 {
  if (srcPoints.length < 4 || dstPoints.length < 4) {
    throw new Error('Необходимо ровно 4 пары точек для вычисления гомографии.');
  }

  // Составляем матрицу A (8×8) и вектор b (8) для системы A*h = b,
  // где h = [h1, h2, h3, h4, h5, h6, h7, h8] (h9 = 1).
  const A: number[][] = [];
  const b: number[] = [];

  for (let i = 0; i < 4; i++) {
    const { x: sx, y: sy } = srcPoints[i];
    const { x: dx, y: dy } = dstPoints[i];

    A.push([sx, sy, 1, 0, 0, 0, -sx * dx, -sy * dx]);
    b.push(dx);
    A.push([0, 0, 0, sx, sy, 1, -sx * dy, -sy * dy]);
    b.push(dy);
  }

  // Метод Гаусса с частичным выбором главного элемента.
  const n = 8;
  const M: number[][] = [];
  for (let i = 0; i < n; i++) {
    M[i] = [...A[i], b[i]];
  }

  for (let col = 0; col < n; col++) {
    // Поиск главного элемента в столбце.
    let pivotRow = col;
    let maxVal = Math.abs(M[col][col]);
    for (let row = col + 1; row < n; row++) {
      const val = Math.abs(M[row][col]);
      if (val > maxVal) {
        maxVal = val;
        pivotRow = row;
      }
    }
    if (maxVal < 1e-12) {
      throw new Error('Система гомографии вырождена (точки коллинеарны?).');
    }
    // Обмен строк.
    if (pivotRow !== col) {
      const tmp = M[col];
      M[col] = M[pivotRow];
      M[pivotRow] = tmp;
    }
    // Прямой ход: обнуление ниже текущей строки.
    const pivot = M[col][col];
    for (let row = col + 1; row < n; row++) {
      const factor = M[row][col] / pivot;
      for (let k = col; k <= n; k++) {
        M[row][k] -= factor * M[col][k];
      }
    }
  }

  // Обратный ход.
  const h: number[] = new Array(n);
  for (let i = n - 1; i >= 0; i--) {
    let sum = M[i][n];
    for (let j = i + 1; j < n; j++) {
      sum -= M[i][j] * h[j];
    }
    h[i] = sum / M[i][i];
  }

  return [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1];
}

/**
 * Поворачивает массив из 4 точек вокруг центра на заданный угол (в градусах).
 */
function rotatePoints(points: Point2D[], center: Point2D, angleDeg: number): Point2D[] {
  const angle = (angleDeg * Math.PI) / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return points.map((p) => {
    const dx = p.x - center.x;
    const dy = p.y - center.y;
    return {
      x: center.x + dx * cos - dy * sin,
      y: center.y + dx * sin + dy * cos,
    };
  });
}

/**
 * Масштабирует массив из 4 точек вокруг центра.
 */
function scalePoints(points: Point2D[], center: Point2D, scale: number): Point2D[] {
  return points.map((p) => ({
    x: center.x + (p.x - center.x) * scale,
    y: center.y + (p.y - center.y) * scale,
  }));
}

/* ------------------------------------------------------------------ */
/*  Билинейная интерполяция                                           */
/* ------------------------------------------------------------------ */

/**
 * Билинейная интерполяция пикселя в RGBA-буфере.
 * Возвращает null, если координата вне границ.
 */
function bilinearInterpolate(
  source: Uint8ClampedArray,
  width: number,
  height: number,
  u: number,
  v: number,
): { r: number; g: number; b: number; a: number } | null {
  if (u < 0 || u >= width - 1 || v < 0 || v >= height - 1) {
    return null;
  }

  const x0 = Math.floor(u);
  const y0 = Math.floor(v);
  const x1 = x0 + 1;
  const y1 = y0 + 1;

  const dx = u - x0;
  const dy = v - y0;

  const i00 = (y0 * width + x0) * 4;
  const i01 = (y0 * width + x1) * 4;
  const i10 = (y1 * width + x0) * 4;
  const i11 = (y1 * width + x1) * 4;

  const w00 = (1 - dx) * (1 - dy);
  const w01 = dx * (1 - dy);
  const w10 = (1 - dx) * dy;
  const w11 = dx * dy;

  const r =
    source[i00] * w00 + source[i01] * w01 + source[i10] * w10 + source[i11] * w11;
  const g =
    source[i00 + 1] * w00 + source[i01 + 1] * w01 + source[i10 + 1] * w10 + source[i11 + 1] * w11;
  const b =
    source[i00 + 2] * w00 + source[i01 + 2] * w01 + source[i10 + 2] * w10 + source[i11 + 2] * w11;
  const a =
    source[i00 + 3] * w00 + source[i01 + 3] * w01 + source[i10 + 3] * w10 + source[i11 + 3] * w11;

  return { r: Math.round(r), g: Math.round(g), b: Math.round(b), a: Math.round(a) };
}

/* ------------------------------------------------------------------ */
/*  Генерация шума (детерминированный микро-шум ворса)                */
/* ------------------------------------------------------------------ */

/**
 * Простой детерминированный шум на основе хэша координат.
 * Возвращает значение в диапазоне [0, 1).
 */
function deterministicNoise(x: number, y: number, seed: number): number {
  const n = Math.sin(x * 12.9898 + y * 78.233 + seed) * 43758.5453;
  return n - Math.floor(n);
}

/* ------------------------------------------------------------------ */
/*  Проверка точки внутри четырёхугольника                            */
/* ------------------------------------------------------------------ */

/**
 * Проверяет, находится ли точка внутри Four-угольника (выпуклого),
 * заданного 4 углами по часовой стрелке.
 * Использует метод векторного произведения (проверка одинакового знака
 * для всех четырёх рёбер).
 */
function pointInQuad(point: Point2D, quad: Point2D[]): boolean {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = quad[i];
    const b = quad[(i + 1) % 4];
    const cross = (b.x - a.x) * (point.y - a.y) - (b.y - a.y) * (point.x - a.x);
    if (cross === 0) continue;
    const s = cross > 0 ? 1 : -1;
    if (sign === 0) {
      sign = s;
    } else if (s !== sign) {
      return false;
    }
  }
  return true;
}

/* ------------------------------------------------------------------ */
/*  Рендер тени                                                       */
/* ------------------------------------------------------------------ */

/**
 * Наносит мягкую тень на буфер комнаты по контуру четырёхугольника ковра.
 * Для 'floor': контактная тень снизу (вдоль нижнего ребра).
 * Для 'wall': объёмная тень со смещением вниз и вправо.
 */
function renderShadow(
  target: Uint8ClampedArray,
  width: number,
  height: number,
  corners: Point2D[],
  mode: 'floor' | 'wall',
  intensity: number,
): void {
  if (intensity <= 0) return;

  const shadowStrength = clamp(intensity, 0, 100) / 100;
  const blurRadius = Math.max(4, Math.min(width, height) * 0.06);

  // Вычисляем bounding box quattroугольника.
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const c of corners) {
    minX = Math.min(minX, c.x);
    minY = Math.min(minY, c.y);
    maxX = Math.max(maxX, c.x);
    maxY = Math.max(maxY, c.y);
  }

  // Для тени рисуем полупрозрачный чёрный размытый прямоугольник/овоид
  // под ковром. Упрощённо: заполняем область внутри quad с градиентом
  // intensity от центра к краям, затем смещаем для wall.
  const offsetX = mode === 'wall' ? width * 0.03 : 0;
  const offsetY = mode === 'wall' ? height * 0.03 : 0;
  const verticalBias = mode === 'floor' ? 0.5 : 0.0; // для пола тень concentrated ниже

  for (let py = Math.floor(minY - blurRadius); py <= Math.ceil(maxY + blurRadius); py++) {
    if (py < 0 || py >= height) continue;
    for (let px = Math.floor(minX - blurRadius); px <= Math.ceil(maxX + blurRadius); px++) {
      if (px < 0 || px >= width) continue;

      // Точка должна быть внутри quad (или недалеко от него для размытия).
      const inside = pointInQuad({ x: px, y: py }, corners);
      if (!inside) {
        // Для размытия 근처 краёв — проверяем расстояние до ближайшего ребра.
        // Упрощённо: пропускаем точки далеко вне quad.
        const dMin = Math.min(
          Math.abs(px - minX),
          Math.abs(px - maxX),
          Math.abs(py - minY),
          Math.abs(py - maxY),
        );
        if (dMin > blurRadius) continue;
      }

      const idx = (py * width + px) * 4;
      // Уже нарисованный ковер не должен получать тень сверху (тень под ковром).
      // Смещаем точку на смещение для wall.
      const sx = px - offsetX;
      const sy = py - offsetY;
      const distFromCenter = Math.sqrt(
        Math.pow((sx - (minX + maxX) / 2) / ((maxX - minX) / 2), 2) +
          Math.pow((sy - (minY + maxY) / 2) / ((maxY - minY) / 2), 2),
      );
      const falloff = clamp(1 - distFromCenter, 0, 1);
      const shadowAlpha = Math.round(shadowStrength * falloff * 120);

      if (shadowAlpha > 0) {
        target[idx] = Math.round(target[idx] * (1 - shadowAlpha / 255));
        target[idx + 1] = Math.round(target[idx + 1] * (1 - shadowAlpha / 255));
        target[idx + 2] = Math.round(target[idx + 2] * (1 - shadowAlpha / 255));
        // alpha оставляем как есть (фон комнаты не прозрачный)
      }
    }
  }
}

/* ------------------------------------------------------------------ */
/*  Основной рендер                                                   */
/* ------------------------------------------------------------------ */

/**
 * Рендерит ковёр в перспективе комнаты с текстурой ворса, тенью и яркостью.
 * Пиксели ковра берутся из rugImageData с учётом rugMask (где 0 — не рисуется).
 * Результат записывается в переданный целевой canvas (Room background).
 */
export function renderRugInRoom(
  targetCanvas: OffscreenCanvas,
  options: InteriorMockupOptions,
): InteriorMockupResult {
  const {
    width,
    height,
    rugImageData,
    rugMask,
    corners,
    scale,
    rotationDeg,
    pileTexture,
    shadowIntensity,
    brightness,
    mode,
  } = options;

  const ctx = targetCanvas.getContext('2d');
  if (!ctx) throw new Error('Не удалось получить контекст 2d для целевого холста.');

  const rugW = rugImageData.width;
  const rugH = rugImageData.height;
  const rugData = rugImageData.data;

  // Центр ковра для поворота и масштаба.
  const rugCenter = { x: rugW / 2, y: rugH / 2 };

  // Исходные углы ковра (в его локальном пространстве).
  const srcCorners: Point2D[] = [
    { x: 0, y: 0 },
    { x: rugW, y: 0 },
    { x: rugW, y: rugH },
    { x: 0, y: rugH },
  ];

  // Применяем поворот и масштаб к исходным углам.
  const rotated = rotatePoints(srcCorners, rugCenter, rotationDeg);
  const scaled = scalePoints(rotated, rugCenter, scale);

  // Вычисляем гомографию: из локального пространства ковра -> в пространство комнаты.
  const H = computeHomography(scaled, corners);

  // Обратная матрица: из комнаты -> в локальное пространство ковра.
  const HInv = invertMatrix3x3(H);

  // Яркость как множитель (60% → 0.6, 100% → 1.0, 140% → 1.4).
  const brightnessFactor = clamp(brightness, 60, 140) / 100;
  const textureAmount = clamp(pileTexture, 0, 100) / 100;

  const targetData = ctx.getImageData(0, 0, width, height);
  const target = targetData.data;

  // Предварительно наносим тень на целевой буфер (она должна быть под ковром).
  renderShadow(target, width, height, corners, mode, shadowIntensity);

  // Проходим по всем пикселям целевого холста.
  // Оптимизация: только внутри bounding box四边的.
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const c of corners) {
    minX = Math.min(minX, c.x);
    minY = Math.min(minY, c.y);
    maxX = Math.max(maxX, c.x);
    maxY = Math.max(maxY, c.y);
  }
  const startX = Math.max(0, Math.floor(minX));
  const startY = Math.max(0, Math.floor(minY));
  const endX = Math.min(width - 1, Math.ceil(maxX));
  const endY = Math.min(height - 1, Math.ceil(maxY));

  for (let py = startY; py <= endY; py++) {
    for (let px = startX; px <= endX; px++) {
      // Быстрая проверка: точка внутри quatroугольника.
      if (!pointInQuad({ x: px, y: py }, corners)) continue;

      // Обратное отображение: комната -> ковер.
      const rugPt = applyMatrix3x3(HInv, px, py);
      const u = rugPt.x;
      const v = rugPt.y;

      // Проверка границ ковра.
      if (u < 0 || u >= rugW || v < 0 || v >= rugH) continue;

      // Индекс пикселя в исходном ковре (для маски).
      const ru = Math.round(u);
      const rv = Math.round(v);
      const maskIdx = rv * rugW + ru;

      // Учитываем маску ковра: где rugMask === 0 — не рисуем.
      if (rugMask && rugMask[maskIdx] === 0) continue;

      // Билинейная интерполяция цвета ковра.
      const sample = bilinearInterpolate(rugData, rugW, rugH, u, v);
      if (!sample) continue;

      // Прозрачные пикселя исходника не рисуем.
      if (sample.a < 10) continue;

      const targetIdx = (py * width + px) * 4;

      // Применяем яркость.
      let r = Math.round(sample.r * brightnessFactor);
      let g = Math.round(sample.g * brightnessFactor);
      let b = Math.round(sample.b * brightnessFactor);

      // Процедурная текстура ворса: детерминированный микро-шум.
      if (textureAmount > 0) {
        const noise = deterministicNoise(px * 3 + py * 7, px * 5 - py * 3, 42);
        const textureShift = (noise - 0.5) * textureAmount * 25;
        r = clamp(Math.round(r + textureShift), 0, 255);
        g = clamp(Math.round(g + textureShift), 0, 255);
        b = clamp(Math.round(b + textureShift), 0, 255);
      }

      // Накладываем пиксель ковра поверх целевого буфера (с учётом альфы).
      const alpha = sample.a / 255;
      target[targetIdx] = Math.round(target[targetIdx] * (1 - alpha) + r * alpha);
      target[targetIdx + 1] = Math.round(target[targetIdx + 1] * (1 - alpha) + g * alpha);
      target[targetIdx + 2] = Math.round(target[targetIdx + 2] * (1 - alpha) + b * alpha);
    }
  }

  ctx.putImageData(targetData, 0, 0);

  return { imageData: targetData };
}

/**
 * Создаёт ImageData из RGBA-буфера.
 */
export function createImageDataFromPixels(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
): ImageData {
  return new ImageData(new Uint8ClampedArray(pixels), width, height);
}

/**
 * Зеркально отражает RGBA-буфер ковра по горизонтали (in place).
 * Буфер должен быть свежим (результатом composeRugPixels), а не общим.
 */
export function mirrorRgbaHorizontally(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
): void {
  const stride = width * 4;
  for (let y = 0; y < height; y++) {
    const row = y * stride;
    for (let x = 0; x < (width >> 1); x++) {
      const left = row + x * 4;
      const right = row + (width - 1 - x) * 4;
      for (let c = 0; c < 4; c++) {
        const tmp = pixels[left + c];
        pixels[left + c] = pixels[right + c];
        pixels[right + c] = tmp;
      }
    }
  }
}

/**
 * Возвращает КОПИЮ маски ковра, отражённую по горизонтали.
 * Исходный буфер не изменяется (он общий для всего приложения).
 */
export function mirrorMaskHorizontally(
  mask: Uint8Array,
  width: number,
  height: number,
): Uint8Array {
  const out = new Uint8Array(mask.length);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      out[row + x] = mask[row + (width - 1 - x)];
    }
  }
  return out;
}

/* ------------------------------------------------------------------ */
/*  CSS matrix3d для аппаратного рендеринга превью                    */
/* ------------------------------------------------------------------ */

/**
 * Превращает матрицу 3×3 (гомографию) в строку CSS `matrix3d(...)`.
 * Порядок аргументов — колонками: matrix3d(h0,h3,0,h6, h1,h4,0,h7, 0,0,1,0, h2,h5,0,h8).
 * Точка (x, y, 0, 1) после трансформации делится по w = h6·x + h7·y + h8 —
 * ровно так же, как applyMatrix3x3 работает с гомографией.
 */
export function homographyToMatrix3d(h: Matrix3x3): string {
  const [h0, h1, h2, h3, h4, h5, h6, h7, h8] = h;
  const values = [h0, h3, 0, h6, h1, h4, 0, h7, 0, 0, 1, 0, h2, h5, 0, h8];
  return `matrix3d(${values.join(', ')})`;
}

/** Параметры CSS-трансформа ковра для предпросмотра. */
export interface RugMatrix3dOptions {
  /** Натуральная ширина изображения ковра, px. */
  rugWidth: number;
  /** Натуральная высота изображения ковра, px. */
  rugHeight: number;
  /** Четыре целевых угла ковра в координатах контейнера (px). */
  corners: Point2D[];
  /** Масштаб ковра (1.0 = натуральный размер в перспективе). */
  scale: number;
  /** Поворот ковра в градусах. */
  rotationDeg: number;
}

/**
 * Считает CSS `matrix3d(...)` для наложения ковра на четыре угла комнаты.
 *
 * Геометрия в точности повторяет renderRugInRoom: исходные углы ковра
 * поворачиваются и масштабируются вокруг центра, затем гомография
 * переводит их в целевые точки. Элемент-ковёр позиционируется в (0, 0)
 * с transform-origin: 0 0, поэтому матрица применяется напрямую к
 * пиксельным координатам изображения — предпросмотр (GPU, CSS) и экспорт
 * (canvas) дают идентичную геометрию.
 */
export function computeRugMatrix3d(options: RugMatrix3dOptions): string {
  const { rugWidth, rugHeight, corners, scale, rotationDeg } = options;
  const center = { x: rugWidth / 2, y: rugHeight / 2 };
  const srcCorners: Point2D[] = [
    { x: 0, y: 0 },
    { x: rugWidth, y: 0 },
    { x: rugWidth, y: rugHeight },
    { x: 0, y: rugHeight },
  ];
  const rotated = rotatePoints(srcCorners, center, rotationDeg);
  const scaled = scalePoints(rotated, center, scale);
  const H = computeHomography(scaled, corners);
  return homographyToMatrix3d(H);
}

/**
 * Накладывает процедурную текстуру ворса (детерминированный микро-шум)
 * на RGBA-буфер ковра. Та же математика, что в renderRugInRoom, —
 * используется для предпросмотра через CSS transform, где пиксельный
 * шум нельзя получить фильтрами. Прозрачные пиксели (alpha < 10) не трогаются.
 */
export function applyPileTexture(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  amountPercent: number,
): void {
  const amount = clamp(amountPercent, 0, 100) / 100;
  if (amount <= 0) return;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      if (pixels[idx + 3] < 10) continue;
      const noise = deterministicNoise(x * 3 + y * 7, x * 5 - y * 3, 42);
      const shift = Math.round((noise - 0.5) * amount * 25);
      if (shift === 0) continue;
      pixels[idx] = clamp(pixels[idx] + shift, 0, 255);
      pixels[idx + 1] = clamp(pixels[idx + 1] + shift, 0, 255);
      pixels[idx + 2] = clamp(pixels[idx + 2] + shift, 0, 255);
    }
  }
}
