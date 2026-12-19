/**
 * Юнит-тесты математики экранных координат холста (BUG-04):
 * зеркалирование, pan в экранных координатах, zoom колесом и round-trip.
 */
import { describe, expect, it } from 'vitest';
import {
  MAX_ZOOM,
  MIN_ZOOM,
  applyScreenPanDelta,
  computeWheelZoom,
  imageOffsetToScreenOffset,
  imagePointToScreenOffset,
  screenOffsetToImageOffset,
  screenOffsetToImagePixel,
  screenOffsetToImagePoint,
} from './canvasViewport';
import type { ViewportGeometry, ViewportTransform } from './canvasViewport';

const WIDTH = 100;
const HEIGHT = 80;

function viewport(overrides: Partial<ViewportGeometry> = {}): ViewportGeometry {
  return {
    width: WIDTH,
    height: HEIGHT,
    zoom: 1,
    panX: 0,
    panY: 0,
    mirrored: false,
    ...overrides,
  };
}

describe('canvasViewport: screen ↔ image (BUG-04)', () => {
  it('без зеркала, pan = 0, zoom = 1: несимметричная точка попадает в свой пиксель', () => {
    const view = viewport();
    expect(screenOffsetToImagePoint(10, 15, view)).toEqual({ x: 60, y: 55 });
    expect(screenOffsetToImagePixel(10, 15, view)).toEqual({ x: 60, y: 55 });
    expect(screenOffsetToImagePoint(27, -11, view)).toEqual({ x: 77, y: 29 });
    expect(screenOffsetToImagePixel(27, -11, view)).toEqual({ x: 77, y: 29 });
  });

  it('с зеркалом, pan = 0, zoom = 1: X отражается относительно центра, Y не меняется', () => {
    const view = viewport({ mirrored: true });
    expect(screenOffsetToImagePoint(10, 15, view)).toEqual({ x: 40, y: 55 });
    expect(screenOffsetToImagePixel(10, 15, view)).toEqual({ x: 40, y: 55 });
    // Зеркало не должно менять вертикальную координату.
    expect(screenOffsetToImagePixel(10, -11, view)).toEqual({ x: 40, y: 29 });
  });

  it('без зеркала, ненулевой положительный pan', () => {
    const view = viewport({ panX: 12, panY: 7 });
    expect(screenOffsetToImagePoint(30, 20, view)).toEqual({ x: 68, y: 53 });
    expect(screenOffsetToImagePixel(30, 20, view)).toEqual({ x: 68, y: 53 });
  });

  it('без зеркала, ненулевой отрицательный pan', () => {
    const view = viewport({ panX: -14, panY: -9 });
    expect(screenOffsetToImagePoint(-6, 4, view)).toEqual({ x: 58, y: 53 });
    expect(screenOffsetToImagePixel(-6, 4, view)).toEqual({ x: 58, y: 53 });
  });

  it('с зеркалом, ненулевой положительный pan: pan остаётся в экранных координатах', () => {
    const view = viewport({ mirrored: true, panX: 12, panY: 7 });
    // imageX = 50 - (30 - 12) = 32; imageY = 40 + (20 - 7) = 53
    expect(screenOffsetToImagePoint(30, 20, view)).toEqual({ x: 32, y: 53 });
    expect(screenOffsetToImagePixel(30, 20, view)).toEqual({ x: 32, y: 53 });
  });

  it('с зеркалом, ненулевой отрицательный pan', () => {
    const view = viewport({ mirrored: true, panX: -14, panY: -9 });
    // imageX = 50 - (4 - (-14)) = 32; imageY = 40 + (6 - (-9)) = 55
    expect(screenOffsetToImagePoint(4, 6, view)).toEqual({ x: 32, y: 55 });
    expect(screenOffsetToImagePixel(4, 6, view)).toEqual({ x: 32, y: 55 });
  });

  it('zoom = 0.5, 1, 2, 4: прямая и обратная связь для обычного и зеркального режима', () => {
    const imageX = 73.5;
    const imageY = 22.5;
    const panX = 7;
    const panY = -5;
    const imageOffsetX = imageX - WIDTH / 2; // 23.5
    const imageOffsetY = imageY - HEIGHT / 2; // -17.5
    const expectedUnmirroredX: Record<number, number> = {
      0.5: 18.75,
      1: 30.5,
      2: 54,
      4: 101,
    };
    const expectedMirroredX: Record<number, number> = {
      0.5: -4.75,
      1: -16.5,
      2: -40,
      4: -87,
    };
    const expectedY: Record<number, number> = {
      0.5: -13.75,
      1: -22.5,
      2: -40,
      4: -75,
    };

    for (const zoom of [0.5, 1, 2, 4]) {
      for (const mirrored of [false, true]) {
        const view = viewport({ zoom, panX, panY, mirrored });
        const screen = imagePointToScreenOffset(imageX, imageY, view);
        expect(screen.x).toBeCloseTo(
          mirrored ? expectedMirroredX[zoom] : expectedUnmirroredX[zoom],
          10,
        );
        expect(screen.y).toBeCloseTo(expectedY[zoom], 10);

        const offset = screenOffsetToImageOffset(screen.x, screen.y, view);
        expect(offset.x).toBeCloseTo(imageOffsetX, 10);
        expect(offset.y).toBeCloseTo(imageOffsetY, 10);
        expect(screenOffsetToImagePoint(screen.x, screen.y, view).x).toBeCloseTo(imageX, 10);
        expect(screenOffsetToImagePoint(screen.x, screen.y, view).y).toBeCloseTo(imageY, 10);
      }
    }
  });

  it('round-trip: пиксель изображения → экран → тот же пиксель при любом zoom/pan/зеркале', () => {
    const imageX = 73;
    const imageY = 22;
    // Центр пикселя (73, 22).
    const centerX = imageX + 0.5;
    const centerY = imageY + 0.5;

    for (const zoom of [0.5, 1, 2, 4]) {
      for (const mirrored of [false, true]) {
        for (const [panX, panY] of [
          [0, 0],
          [12, 7],
          [-14, -9],
        ] as const) {
          const view = viewport({ zoom, panX, panY, mirrored });
          const screen = imagePointToScreenOffset(centerX, centerY, view);
          expect(screenOffsetToImagePixel(screen.x, screen.y, view)).toEqual({
            x: imageX,
            y: imageY,
          });
        }
      }
    }
  });

  it('границы изображения и выход за пределы (с зеркалом и без)', () => {
    // Левый/правый край при zoom=1, pan=0.
    expect(screenOffsetToImagePixel(-50, 0, viewport())).toEqual({ x: 0, y: 40 });
    expect(screenOffsetToImagePixel(-50.01, 0, viewport())).toBeNull();
    expect(screenOffsetToImagePixel(49.99, 0, viewport())).toEqual({ x: 99, y: 40 });
    expect(screenOffsetToImagePixel(50, 0, viewport())).toBeNull();

    // Верхний/нижний край (вертикаль не зеркалируется).
    expect(screenOffsetToImagePixel(0, -40, viewport())).toEqual({ x: 50, y: 0 });
    expect(screenOffsetToImagePixel(0, -40.01, viewport())).toBeNull();
    expect(screenOffsetToImagePixel(0, 39.99, viewport())).toEqual({ x: 50, y: 79 });
    expect(screenOffsetToImagePixel(0, 40, viewport())).toBeNull();

    // Зеркальный режим: X-границы меняются местами.
    const mirrored = viewport({ mirrored: true });
    expect(screenOffsetToImagePixel(50, 0, mirrored)).toEqual({ x: 0, y: 40 });
    expect(screenOffsetToImagePixel(50.01, 0, mirrored)).toBeNull();
    expect(screenOffsetToImagePixel(-49.99, 0, mirrored)).toEqual({ x: 99, y: 40 });
    expect(screenOffsetToImagePixel(-50, 0, mirrored)).toBeNull();

    // Смещённый pan + зеркало + zoom: границы считаются в той же системе.
    const shifted = viewport({ mirrored: true, panX: 12, panY: 7, zoom: 2 });
    // imageX = 50 - (sx - 12)/2: при sx = -87 получаем 99.5 → пиксель 99,
    // при sx = -88 получаем ровно 100 → выход за изображение.
    expect(screenOffsetToImagePixel(-87, 7, shifted)).toEqual({ x: 99, y: 40 });
    expect(screenOffsetToImagePixel(-88, 7, shifted)).toBeNull();
  });

  it('drag delta в экранных координатах одинаково сдвигает pan при зеркале и без него', () => {
    const pan = { x: 15, y: -8 };
    const dx = 12;
    const dy = -5;
    const nextPan = applyScreenPanDelta(pan, dx, dy);
    expect(nextPan).toEqual({ x: 27, y: -13 });
    expect(applyScreenPanDelta(pan, -dx, -dy)).toEqual({ x: 3, y: -3 });

    // Визуальный сдвиг фиксированной точки изображения на экране равен delta
    // и не зависит от зеркалирования.
    const imageOffsetX = 10;
    const imageOffsetY = -4;
    for (const mirrored of [false, true]) {
      const before = viewport({
        mirrored,
        zoom: 1.5,
        panX: pan.x,
        panY: pan.y,
      });
      const after = viewport({
        mirrored,
        zoom: 1.5,
        panX: nextPan.x,
        panY: nextPan.y,
      });
      const pBefore = imageOffsetToScreenOffset(imageOffsetX, imageOffsetY, before);
      const pAfter = imageOffsetToScreenOffset(imageOffsetX, imageOffsetY, after);
      expect(pAfter.x - pBefore.x).toBeCloseTo(dx, 10);
      expect(pAfter.y - pBefore.y).toBeCloseTo(dy, 10);
    }
  });

  it('wheel zoom сохраняет точку под курсором в зеркальном режиме (и без зеркала)', () => {
    const pan = { x: 17, y: -9 };
    const screenOffsetX = 33;
    const screenOffsetY = -21;
    const zoom = 1.5;

    for (const mirrored of [false, true]) {
      const base: ViewportTransform = {
        zoom,
        panX: pan.x,
        panY: pan.y,
        mirrored,
      };
      const before = screenOffsetToImageOffset(screenOffsetX, screenOffsetY, base);

      for (const deltaY of [-120, 180]) {
        const next = computeWheelZoom({
          zoom,
          pan,
          screenOffsetX,
          screenOffsetY,
          deltaY,
          mirrored,
        });
        expect(next.zoom).toBeGreaterThanOrEqual(MIN_ZOOM);
        expect(next.zoom).toBeLessThanOrEqual(MAX_ZOOM);
        expect(next.zoom).not.toBeCloseTo(zoom, 5);

        const after = screenOffsetToImageOffset(screenOffsetX, screenOffsetY, {
          zoom: next.zoom,
          panX: next.pan.x,
          panY: next.pan.y,
          mirrored,
        });
        expect(after.x).toBeCloseTo(before.x, 10);
        expect(after.y).toBeCloseTo(before.y, 10);
      }
    }
  });

  it('wheel zoom соблюдает MIN_ZOOM / MAX_ZOOM и сохраняет точку под курсором на границе', () => {
    const pan = { x: 3, y: 4 };
    const screenOffsetX = -22;
    const screenOffsetY = 11;

    const zoomedIn = computeWheelZoom({
      zoom: 7,
      pan,
      screenOffsetX,
      screenOffsetY,
      deltaY: -1000,
      mirrored: true,
    });
    expect(zoomedIn.zoom).toBe(MAX_ZOOM);
    const beforeIn = screenOffsetToImageOffset(screenOffsetX, screenOffsetY, {
      zoom: 7,
      panX: pan.x,
      panY: pan.y,
      mirrored: true,
    });
    const afterIn = screenOffsetToImageOffset(screenOffsetX, screenOffsetY, {
      zoom: zoomedIn.zoom,
      panX: zoomedIn.pan.x,
      panY: zoomedIn.pan.y,
      mirrored: true,
    });
    expect(afterIn.x).toBeCloseTo(beforeIn.x, 10);
    expect(afterIn.y).toBeCloseTo(beforeIn.y, 10);

    const zoomedOut = computeWheelZoom({
      zoom: 0.2,
      pan,
      screenOffsetX,
      screenOffsetY,
      deltaY: 1000,
      mirrored: false,
    });
    expect(zoomedOut.zoom).toBe(MIN_ZOOM);
  });
});
