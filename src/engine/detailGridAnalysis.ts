/**
 * Анализ мелкой детализации по сетке ячеек (чистый TypeScript, без React).
 *
 * Изображение делится на сетку `gridSize × gridSize` ячеек. В каждой ячейке считается
 * плотность контрастных переходов: доля непрозрачных пикселей, у которых сосед справа
 * или снизу отличается по ΔE76 больше порога. Ячейки с высокой плотностью — буквы,
 * эмблемы, глаза, тонкие значки — попадают в маску; однородные заливки и плавные
 * градиенты (малый ΔE между соседями) — нет.
 *
 * Оптимизация (TASK 014, P-2): без массива объектов Lab и без аллокаций на пиксель —
 * interleaved Float32Array L/a/b (то же Float32-округление, что даёт rgbToLab),
 * предвычисленная таблица sRGB→linear, один проход конвертации с сравнением
 * с левым/верхним соседом (эквивалентно сравнению «справа/снизу» исходной
 * реализации), подсчёт opaque/переходов по ячейкам за тот же проход и заполнение
 * маски вторым проходом. Маска бит-в-бит идентична эталонной реализации (TASK 013).
 */
/** ΔE76 между соседними пикселями, начиная с которого переход считается контрастным. */
export const DETAIL_TRANSITION_DELTA_E = 12;

/** Минимальная доля контрастных переходов в ячейке, при которой она — зона детализации. */
export const DETAIL_DENSITY_THRESHOLD = 0.06;

/** Стандартная функция f(t) CIELAB (та же формула, что в colorAnalysis.labF). */
function labF(t: number): number {
  return t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116;
}

/**
 * Таблица sRGB (0..255) → linear RGB. Значения точно повторяют
 * `toLinear(channel)` из colorAnalysis.ts: `c = channel/255; c <= 0.04045 ?
 * c/12.92 : Math.pow((c + 0.055) / 1.055, 2.4)` — те же double-значения.
 */
const SRGB_TO_LINEAR: Float64Array = (() => {
  const lut = new Float64Array(256);
  for (let v = 0; v < 256; v++) {
    const c = v / 255;
    lut[v] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  }
  return lut;
})();

/** Маска зон мелкой детализации в координатах изображения: 1 — деталь, 0 — фон/заливка. */
export function detectHighDetailGridMask(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  gridSize = 16
): Uint8Array {
  const total = Math.max(0, width * height);
  const mask = new Uint8Array(total);
  if (total === 0) return mask;
  if (width <= 0 || height <= 0) return mask;

  const cells = Math.max(1, Math.round(gridSize));
  if (!Number.isFinite(cells)) return mask;

  /* Разбиение сетки — строго по исходным формулам с Math.floor. Карты
     пиксель → ячейка покрывают [0,width)×[0,height) без пропусков
     (границы не убывают; пустые ячейки при cells > width просто не получают
     пикселей, как и в исходных циклах). */
  const cellOfX = new Int32Array(width);
  const cellOfY = new Int32Array(height);
  for (let cx = 0; cx < cells; cx++) {
    const x0 = Math.floor((cx * width) / cells);
    const x1 = Math.floor(((cx + 1) * width) / cells);
    for (let x = x0; x < x1; x++) cellOfX[x] = cx;
  }
  for (let cy = 0; cy < cells; cy++) {
    const y0 = Math.floor((cy * height) / cells);
    const y1 = Math.floor(((cy + 1) * height) / cells);
    for (let y = y0; y < y1; y++) cellOfY[y] = cy;
  }
  const cellRowBase = new Int32Array(height);
  for (let y = 0; y < height; y++) cellRowBase[y] = cellOfY[y] * cells;

  const cellCount = cells * cells;
  const lab = new Float32Array(total * 3);
  const opaque = new Uint8Array(total);
  const transition = new Uint8Array(total);
  const cellOpaque = new Int32Array(cellCount);
  const cellTransitions = new Int32Array(cellCount);

  const markTransition = (pixelIdx: number, cellIdx: number): void => {
    if (transition[pixelIdx] === 0) {
      transition[pixelIdx] = 1;
      cellTransitions[cellIdx]++;
    }
  };

  const strideLab = width * 3;

  /* Проход 1: конвертация RGB→Lab (interleaved Float32, как в rgbToLab),
     подсчёт opaque по ячейкам и переходы. Сравнение с левым и верхним
     соседом эквивалентно исходному сравнению «справа» и «снизу»: при
     обработке пикселя q переход помечается его левому соседу p (q — это
     «справа» от p) или верхнему соседу p (q — это «снизу» от p).
     ΔE76 симметрична, sqrt сравнивается строго > DETAIL_TRANSITION_DELTA_E. */
  for (let y = 0; y < height; y++) {
    const row = y * width;
    const rowCellBase = cellRowBase[y];
    const prevRowCellBase = y > 0 ? cellRowBase[y - 1] : 0;
    for (let x = 0; x < width; x++) {
      const i = row + x;
      const off = i * 4;
      if (rgba[off + 3] < 128) continue;
      opaque[i] = 1;

      const r = SRGB_TO_LINEAR[rgba[off]];
      const g = SRGB_TO_LINEAR[rgba[off + 1]];
      const b = SRGB_TO_LINEAR[rgba[off + 2]];
      const X = (0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047;
      const Y = 0.2126729 * r + 0.7151522 * g + 0.072175 * b;
      const Z = (0.0193339 * r + 0.119192 * g + 0.9503041 * b) / 1.08883;
      const fx = labF(X);
      const fy = labF(Y);
      const fz = labF(Z);
      const lo = i * 3;
      lab[lo] = 116 * fy - 16;
      lab[lo + 1] = 500 * (fx - fy);
      lab[lo + 2] = 200 * (fy - fz);

      const cellX = rowCellBase + cellOfX[x];
      cellOpaque[cellX]++;

      if (x > 0 && opaque[i - 1] === 1) {
        const l2 = lo - 3;
        const dl = lab[lo] - lab[l2];
        const da = lab[lo + 1] - lab[l2 + 1];
        const db = lab[lo + 2] - lab[l2 + 2];
        if (Math.sqrt(dl * dl + da * da + db * db) > DETAIL_TRANSITION_DELTA_E) {
          markTransition(i - 1, rowCellBase + cellOfX[x - 1]);
        }
      }
      if (y > 0 && opaque[i - width] === 1) {
        const l2 = lo - strideLab;
        const dl = lab[lo] - lab[l2];
        const da = lab[lo + 1] - lab[l2 + 1];
        const db = lab[lo + 2] - lab[l2 + 2];
        if (Math.sqrt(dl * dl + da * da + db * db) > DETAIL_TRANSITION_DELTA_E) {
          markTransition(i - width, prevRowCellBase + cellOfX[x]);
        }
      }
    }
  }

  /* Проход 2: активность ячеек (то же условие, что в исходной реализации:
     opaque > 0 и transitions / opaque >= DETAIL_DENSITY_THRESHOLD) и маска. */
  const cellActive = new Uint8Array(cellCount);
  for (let c = 0; c < cellCount; c++) {
    const opaqueCount = cellOpaque[c];
    if (opaqueCount === 0) continue;
    if (cellTransitions[c] / opaqueCount < DETAIL_DENSITY_THRESHOLD) continue;
    cellActive[c] = 1;
  }
  for (let y = 0; y < height; y++) {
    const row = y * width;
    const rowCellBase = cellRowBase[y];
    for (let x = 0; x < width; x++) {
      const i = row + x;
      if (opaque[i] === 1 && cellActive[rowCellBase + cellOfX[x]] === 1) {
        mask[i] = 1;
      }
    }
  }

  return mask;
}
