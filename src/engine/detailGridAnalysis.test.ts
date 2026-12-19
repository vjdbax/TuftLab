/**
 * Тесты анализа мелкой детализации по сетке (src/engine/detailGridAnalysis.ts):
 * контрастные штрихи (буквы, значки) попадают в маску, однородные заливки
 * и плавные градиенты — нет.
 */
import { describe, expect, it } from 'vitest';
import { detectHighDetailGridMask } from './detailGridAnalysis';

type Colour = [number, number, number, number];

function makeRgba(
  width: number,
  height: number,
  colourAt: (x: number, y: number) => Colour
): Uint8ClampedArray {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b, a] = colourAt(x, y);
      const off = (y * width + x) * 4;
      data[off] = r;
      data[off + 1] = g;
      data[off + 2] = b;
      data[off + 3] = a;
    }
  }
  return data;
}

const NAVY: Colour = [20, 30, 90, 255];
const WHITE: Colour = [255, 255, 255, 255];

describe('detectHighDetailGridMask', () => {
  it('ячейка с контрастными штрихами (буквы) попадает в маску, фон — нет', () => {
    const size = 64;
    // Сетка 4×4: ячейка 16 px. В ячейке (0,0) — вертикальные белые штрихи через столбец.
    const rgba = makeRgba(size, size, (x, y) =>
      x < 16 && y < 16 && x % 2 === 0 ? WHITE : NAVY
    );

    const mask = detectHighDetailGridMask(rgba, size, size, 4);

    expect(mask[4 * size + 4]).toBe(1);
    expect(mask[12 * size + 10]).toBe(1);
    // Однородный тёмно-синий фон в дальней ячейке (3,3) — не деталь.
    expect(mask[50 * size + 50]).toBe(0);
    expect(mask[40 * size + 20]).toBe(0);
  });

  it('однородная заливка даёт пустую маску', () => {
    const size = 32;
    const rgba = makeRgba(size, size, () => NAVY);

    const mask = detectHighDetailGridMask(rgba, size, size, 4);

    expect(mask.every((value) => value === 0)).toBe(true);
  });

  it('плавный градиент (малый ΔE между соседями) не считается деталью', () => {
    const size = 64;
    // Красный канал растёт на 3 единицы на пиксель: соседние пиксели почти не различаются.
    const rgba = makeRgba(size, size, (x) => [Math.min(255, x * 3), 80, 160, 255]);

    const mask = detectHighDetailGridMask(rgba, size, size, 4);

    expect(mask.every((value) => value === 0)).toBe(true);
  });

  it('прозрачные пиксели не попадают в маску даже в зоне штрихов', () => {
    const size = 32;
    const rgba = makeRgba(size, size, (x, y) =>
      y < 8 ? [x % 2 === 0 ? 255 : 0, 0, 0, 0] : NAVY
    );

    const mask = detectHighDetailGridMask(rgba, size, size, 4);

    expect(mask[2 * size + 2]).toBe(0);
  });
});
