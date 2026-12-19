/**
 * Анализ мелкой детализации по сетке ячеек (чистый TypeScript, без React).
 *
 * Изображение делится на сетку `gridSize × gridSize` ячеек. В каждой ячейке считается
 * плотность контрастных переходов: доля непрозрачных пикселей, у которых сосед справа
 * или снизу отличается по ΔE76 больше порога. Ячейки с высокой плотностью — буквы,
 * эмблемы, глаза, тонкие значки — попадают в маску; однородные заливки и плавные
 * градиенты (малый ΔE между соседями) — нет.
 */
import { deltaE, rgbToLab, type Lab } from './colorAnalysis';

/** ΔE76 между соседними пикселями, начиная с которого переход считается контрастным. */
export const DETAIL_TRANSITION_DELTA_E = 12;

/** Минимальная доля контрастных переходов в ячейке, при которой она — зона детализации. */
export const DETAIL_DENSITY_THRESHOLD = 0.06;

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

  const cells = Math.max(1, Math.round(gridSize));
  const labs: (Lab | null)[] = new Array<Lab | null>(total);
  for (let i = 0; i < total; i++) {
    const off = i * 4;
    labs[i] = rgba[off + 3] < 128 ? null : rgbToLab(rgba[off], rgba[off + 1], rgba[off + 2]);
  }

  const transition = new Uint8Array(total);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      const here = labs[idx];
      if (!here) continue;
      if (x + 1 < width) {
        const right = labs[idx + 1];
        if (right && deltaE(here, right) > DETAIL_TRANSITION_DELTA_E) {
          transition[idx] = 1;
        }
      }
      if (y + 1 < height) {
        const below = labs[idx + width];
        if (below && deltaE(here, below) > DETAIL_TRANSITION_DELTA_E) {
          transition[idx] = 1;
        }
      }
    }
  }

  for (let cy = 0; cy < cells; cy++) {
    const y0 = Math.floor((cy * height) / cells);
    const y1 = Math.floor(((cy + 1) * height) / cells);
    for (let cx = 0; cx < cells; cx++) {
      const x0 = Math.floor((cx * width) / cells);
      const x1 = Math.floor(((cx + 1) * width) / cells);

      let opaque = 0;
      let transitions = 0;
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const idx = y * width + x;
          if (!labs[idx]) continue;
          opaque++;
          transitions += transition[idx];
        }
      }
      if (opaque === 0) continue;
      if (transitions / opaque < DETAIL_DENSITY_THRESHOLD) continue;

      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const idx = y * width + x;
          if (labs[idx]) mask[idx] = 1;
        }
      }
    }
  }

  return mask;
}
