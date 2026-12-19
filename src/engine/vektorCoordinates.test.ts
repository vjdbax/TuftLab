/**
 * Регрессионные тесты BUG-01: координатная система геометрии VektorLab.
 *
 * Канонический контракт: vectorDoc, contourVectorDoc и contours всегда заданы
 * в пикселях рабочего растра (0..width, 0..height) — в тех же единицах, что
 * rugMask, BoundingBox и colorMap. Суперсемплирование (1×/2×/4×) влияет только
 * на качество трассировки и не должно менять физические размеры ковра.
 */
import { describe, expect, it } from 'vitest';
import { runVektorTrace } from './vektorBridge';
import { scaleVectorDocument } from './vektor/geometry';
import { mapContourPointToMm } from './exportEngine';
import type { BoundingBox } from './imageMask';
import type { ContourPath } from '../types';
import type { VectorDocument, VectorLayer } from './vektor/types';

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Полноразмерная сцена в рабочем растре: синий фон + красный прямоугольник
 * (и, при необходимости, синее «отверстие» внутри него). Маска — весь кадр.
 */
function makeScene(
  width: number,
  height: number,
  rect: Rect,
  hole?: Rect
): ImageData {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const inside =
        x >= rect.x && x < rect.x + rect.w && y >= rect.y && y < rect.y + rect.h;
      const inHole =
        hole !== undefined &&
        x >= hole.x && x < hole.x + hole.w && y >= hole.y && y < hole.y + hole.h;
      const off = (y * width + x) * 4;
      if (inside && !inHole) {
        data[off] = 220;
        data[off + 1] = 30;
        data[off + 2] = 30;
      } else {
        data[off] = 30;
        data[off + 1] = 60;
        data[off + 2] = 220;
      }
      data[off + 3] = 255;
    }
  }
  return { data, width, height, colorSpace: 'srgb' } as unknown as ImageData;
}

const baseSettings = {
  autoColorCount: false,
  colorCount: 2,
  grayscaleMode: false,
  globalColorSensitivity: 55,
  customPalette: null,
  bilateralFilter: false,
  bilateralStrength: 55,
  thinDetailStrokes: false,
  thinDetailSensitivity: 60,
  topologyMode: 'cutout' as const,
  curveMode: 'poly' as const,
  smoothing: 60,
  detailThreshold: 12,
  simplifyTolerance: 1,
  cornerAngle: 55,
  ignoreBackground: false,
  despeckle: false,
  maxTraceDimension: 640,
  contourMode: 'fill' as const,
  contourStrokeWidth: 2,
  contourStrokeColor: '#0F172A',
  imageOutlineEnabled: false,
  imageOutlineOffset: 10,
  imageOutlineWidth: 3,
  imageOutlineColor: '#3B82F6',
};

function traceRect(
  width: number,
  height: number,
  rect: Rect,
  hole: Rect | undefined,
  widthCm: number,
  heightCm: number,
  supersampleFactor: 1 | 2 | 4
): ReturnType<typeof runVektorTrace> {
  const imageData = makeScene(width, height, rect, hole);
  const mask = new Uint8Array(width * height).fill(1);
  const bbox: BoundingBox = { x: rect.x, y: rect.y, width: rect.w, height: rect.h };
  return runVektorTrace({
    imageData,
    rugMask: mask,
    widthCm,
    heightCm,
    boundingBox: bbox,
    settings: { ...baseSettings, supersampleFactor },
  });
}

function collectAnchorBounds(doc: VectorDocument): {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  count: number;
} {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let count = 0;
  for (const layer of doc.layers) {
    for (const path of layer.paths) {
      for (const subpath of path.subpaths) {
        for (const pt of subpath.points) {
          count++;
          if (pt.x < minX) minX = pt.x;
          if (pt.x > maxX) maxX = pt.x;
          if (pt.y < minY) minY = pt.y;
          if (pt.y > maxY) maxY = pt.y;
        }
      }
    }
  }
  return { minX, minY, maxX, maxY, count };
}

function collectContourBounds(paths: ContourPath[]): {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
} {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const path of paths) {
    for (const pt of path.points) {
      if (pt.x < minX) minX = pt.x;
      if (pt.x > maxX) maxX = pt.x;
      if (pt.y < minY) minY = pt.y;
      if (pt.y > maxY) maxY = pt.y;
    }
  }
  return { minX, minY, maxX, maxY };
}

function totalContourLengthMm(paths: ContourPath[]): number {
  let total = 0;
  for (const path of paths) total += path.lengthMm;
  return total;
}

/** Находит слой vectorDoc, соответствующий красной фигуре (а не синему фону). */
function findShapeLayer(result: ReturnType<typeof runVektorTrace>): VectorLayer {
  const shapeColor = result.palette.find((color) => color.rgb.r > color.rgb.b);
  expect(shapeColor).toBeDefined();
  const layer = result.vectorDoc.layers.find(
    (item) =>
      item.id.startsWith('layer-') &&
      item.color.toUpperCase() === shapeColor!.hex.toUpperCase()
  );
  expect(layer).toBeDefined();
  return layer!;
}

/** Границы anchor-точек слоя (без контрольных точек Безье). */
function layerAnchorBounds(layer: VectorLayer): {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  count: number;
} {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let count = 0;
  for (const path of layer.paths) {
    for (const subpath of path.subpaths) {
      for (const pt of subpath.points) {
        count++;
        if (pt.x < minX) minX = pt.x;
        if (pt.x > maxX) maxX = pt.x;
        if (pt.y < minY) minY = pt.y;
        if (pt.y > maxY) maxY = pt.y;
      }
    }
  }
  return { minX, minY, maxX, maxY, count };
}

/** Границы всех опорных и контрольных точек (anchor + handleIn/handleOut) слоя. */
function layerAllPointBounds(layer: VectorLayer): {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  anchors: number;
  handles: number;
} {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let anchors = 0;
  let handles = 0;
  const include = (x: number, y: number): void => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  };
  for (const path of layer.paths) {
    for (const subpath of path.subpaths) {
      for (const pt of subpath.points) {
        anchors++;
        include(pt.x, pt.y);
        handles += 2;
        include(pt.handleIn.x, pt.handleIn.y);
        include(pt.handleOut.x, pt.handleOut.y);
      }
    }
  }
  return { minX, minY, maxX, maxY, anchors, handles };
}

function mappedMmMetrics(
  paths: ContourPath[],
  bbox: BoundingBox,
  widthMm: number,
  heightMm: number
): {
  bounds: { minX: number; minY: number; maxX: number; maxY: number };
  lengthMm: number;
} {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let lengthMm = 0;
  for (const path of paths) {
    for (let i = 0; i < path.points.length; i++) {
      const pt = mapContourPointToMm(path.points[i], bbox, widthMm, heightMm, false);
      if (pt.x < minX) minX = pt.x;
      if (pt.x > maxX) maxX = pt.x;
      if (pt.y < minY) minY = pt.y;
      if (pt.y > maxY) maxY = pt.y;
      if (i > 0) {
        const prev = mapContourPointToMm(path.points[i - 1], bbox, widthMm, heightMm, false);
        lengthMm += Math.hypot(pt.x - prev.x, pt.y - prev.y);
      }
    }
  }
  return { bounds: { minX, minY, maxX, maxY }, lengthMm };
}

describe('BUG-01: координаты геометрии VektorLab при суперсемплировании', () => {
  it('прямоугольник 100×50 мм: ss=1/2/4 дают одинаковую физическую геометрию в рабочем растре', () => {
    const W = 200;
    const H = 120;
    const rect: Rect = { x: 40, y: 30, w: 100, h: 50 };
    const bbox: BoundingBox = { x: 40, y: 30, width: 100, height: 50 };
    const totalMm = 2 * (100 + 50); // 300 мм при 1 мм/px
    const lengths: number[] = [];

    for (const ss of [1, 2, 4] as const) {
      const result = traceRect(W, H, rect, undefined, 10, 5, ss);

      // Каноническая система — рабочий растр, а не prep-растр × ss.
      expect(result.vectorDoc.width).toBe(W);
      expect(result.vectorDoc.height).toBe(H);
      expect(result.contourVectorDoc.width).toBe(W);
      expect(result.contourVectorDoc.height).toBe(H);

      // Контуры не выходят за bbox (с допуском на пиксельную дискретизацию).
      const anchorBounds = collectAnchorBounds(result.contourVectorDoc);
      expect(anchorBounds.count).toBeGreaterThan(0);
      expect(anchorBounds.minX).toBeGreaterThanOrEqual(bbox.x - 1);
      expect(anchorBounds.maxX).toBeLessThanOrEqual(bbox.x + bbox.width + 1);
      expect(anchorBounds.minY).toBeGreaterThanOrEqual(bbox.y - 1);
      expect(anchorBounds.maxY).toBeLessThanOrEqual(bbox.y + bbox.height + 1);

      expect(result.contours.length).toBeGreaterThan(0);
      const contourBounds = collectContourBounds(result.contours);
      expect(contourBounds.minX).toBeGreaterThanOrEqual(bbox.x - 2);
      expect(contourBounds.maxX).toBeLessThanOrEqual(bbox.x + bbox.width + 2);
      expect(contourBounds.minY).toBeGreaterThanOrEqual(bbox.y - 2);
      expect(contourBounds.maxY).toBeLessThanOrEqual(bbox.y + bbox.height + 2);
      for (const path of result.contours) {
        for (const pt of path.points) {
          expect(pt.x).toBeGreaterThanOrEqual(0);
          expect(pt.x).toBeLessThanOrEqual(W);
          expect(pt.y).toBeGreaterThanOrEqual(0);
          expect(pt.y).toBeLessThanOrEqual(H);
        }
      }

      // Физический периметр прямоугольника 100×50 мм ≈ 300 мм.
      const length = totalContourLengthMm(result.contours);
      expect(Math.abs(length - totalMm)).toBeLessThanOrEqual(6);
      lengths.push(length);

      // Отображение не должно применять поправку на supersampling повторно:
      // документ уже в координатах рабочего растра, коэффициент отображения = 1.
      const displayScaleX = W / result.contourVectorDoc.width;
      const displayScaleY = H / result.contourVectorDoc.height;
      expect(displayScaleX).toBe(1);
      expect(displayScaleY).toBe(1);
      const displayed = scaleVectorDocument(result.contourVectorDoc, displayScaleX, displayScaleY);
      const displayedBounds = collectAnchorBounds(displayed);
      expect(displayedBounds.minX).toBeCloseTo(anchorBounds.minX, 5);
      expect(displayedBounds.maxX).toBeCloseTo(anchorBounds.maxX, 5);
      expect(displayedBounds.minY).toBeCloseTo(anchorBounds.minY, 5);
      expect(displayedBounds.maxY).toBeCloseTo(anchorBounds.maxY, 5);

      // Позиционирование относительно bbox -> физические мм (PDF-координаты).
      const mapped = mappedMmMetrics(result.contours, bbox, 100, 50);
      expect(mapped.bounds.minX).toBeGreaterThanOrEqual(-0.01);
      expect(mapped.bounds.minX).toBeLessThanOrEqual(1.5);
      expect(mapped.bounds.maxX).toBeLessThanOrEqual(100.01);
      expect(mapped.bounds.maxX).toBeGreaterThanOrEqual(99);
      expect(mapped.bounds.minY).toBeGreaterThanOrEqual(-0.01);
      expect(mapped.bounds.minY).toBeLessThanOrEqual(1.5);
      expect(mapped.bounds.maxY).toBeLessThanOrEqual(50.01);
      expect(mapped.bounds.maxY).toBeGreaterThanOrEqual(49);
      expect(Math.abs(mapped.lengthMm - totalMm)).toBeLessThanOrEqual(6);
    }

    // Увеличение supersampling не должно увеличивать физическую длину контуров.
    expect(lengths[1]).toBeLessThanOrEqual(lengths[0] + 0.01);
    expect(lengths[2]).toBeLessThanOrEqual(lengths[1] + 0.01);
  });

  it('фигура с внутренним отверстием: ss=1/2/4 сохраняют внешний и внутренний периметры', () => {
    const W = 200;
    const H = 120;
    const rect: Rect = { x: 40, y: 30, w: 100, h: 50 };
    const hole: Rect = { x: 80, y: 45, w: 20, h: 10 };
    const expectedOuterMm = 2 * (100 + 50); // 300 мм
    const expectedInnerMm = 2 * (20 + 10); // 60 мм
    const totals: number[] = [];

    for (const ss of [1, 2, 4] as const) {
      const result = traceRect(W, H, rect, hole, 10, 5, ss);
      expect(result.contourVectorDoc.width).toBe(W);
      expect(result.contourVectorDoc.height).toBe(H);
      expect(result.contours.length).toBe(2);

      const sorted = [...result.contours].sort((a, b) => a.lengthMm - b.lengthMm);
      expect(Math.abs(sorted[0].lengthMm - expectedInnerMm)).toBeLessThanOrEqual(4);
      expect(Math.abs(sorted[1].lengthMm - expectedOuterMm)).toBeLessThanOrEqual(6);

      // Внутренний контур расположен вокруг отверстия 80..100 × 45..55.
      const innerBounds = collectContourBounds([sorted[0]]);
      expect(innerBounds.minX).toBeGreaterThanOrEqual(hole.x - 2);
      expect(innerBounds.maxX).toBeLessThanOrEqual(hole.x + hole.w + 2);
      expect(innerBounds.minY).toBeGreaterThanOrEqual(hole.y - 2);
      expect(innerBounds.maxY).toBeLessThanOrEqual(hole.y + hole.h + 2);

      // Внешний контур — вокруг всего прямоугольника.
      const outerBounds = collectContourBounds([sorted[1]]);
      expect(outerBounds.minX).toBeGreaterThanOrEqual(rect.x - 2);
      expect(outerBounds.maxX).toBeLessThanOrEqual(rect.x + rect.w + 2);
      expect(outerBounds.minY).toBeGreaterThanOrEqual(rect.y - 2);
      expect(outerBounds.maxY).toBeLessThanOrEqual(rect.y + rect.h + 2);

      totals.push(totalContourLengthMm(result.contours));
      expect(Math.abs(totals[totals.length - 1] - (expectedOuterMm + expectedInnerMm))).toBeLessThanOrEqual(8);
    }

    expect(totals[1]).toBeLessThanOrEqual(totals[0] + 0.01);
    expect(totals[2]).toBeLessThanOrEqual(totals[1] + 0.01);
  });

  it('неквадратный растр и другой aspect ratio ковра: 20×5 см для 100×50 px -> 500 мм', () => {
    const W = 200;
    const H = 120;
    const rect: Rect = { x: 40, y: 30, w: 100, h: 50 };
    const bbox: BoundingBox = { x: 40, y: 30, width: 100, height: 50 };
    // 100 px → 200 мм (2 мм/px), 50 px → 50 мм (1 мм/px).
    const expectedMm = 2 * (100 * 2 + 50 * 1); // 500 мм
    const lengths: number[] = [];

    for (const ss of [1, 2, 4] as const) {
      const result = traceRect(W, H, rect, undefined, 20, 5, ss);

      expect(result.vectorDoc.width).toBe(W);
      expect(result.vectorDoc.height).toBe(H);
      expect(result.contourVectorDoc.width).toBe(W);
      expect(result.contourVectorDoc.height).toBe(H);

      const contourBounds = collectContourBounds(result.contours);
      expect(contourBounds.minX).toBeGreaterThanOrEqual(bbox.x - 2);
      expect(contourBounds.maxX).toBeLessThanOrEqual(bbox.x + bbox.width + 2);
      expect(contourBounds.minY).toBeGreaterThanOrEqual(bbox.y - 2);
      expect(contourBounds.maxY).toBeLessThanOrEqual(bbox.y + bbox.height + 2);

      const total = totalContourLengthMm(result.contours);
      expect(Math.abs(total - expectedMm)).toBeLessThanOrEqual(12);
      lengths.push(total);

      const mapped = mappedMmMetrics(result.contours, bbox, 200, 50);
      expect(mapped.bounds.minX).toBeGreaterThanOrEqual(-0.01);
      expect(mapped.bounds.minX).toBeLessThanOrEqual(2.5);
      expect(mapped.bounds.maxX).toBeLessThanOrEqual(200.01);
      expect(mapped.bounds.maxX).toBeGreaterThanOrEqual(197);
      expect(mapped.bounds.minY).toBeGreaterThanOrEqual(-0.01);
      expect(mapped.bounds.minY).toBeLessThanOrEqual(2);
      expect(mapped.bounds.maxY).toBeLessThanOrEqual(50.01);
      expect(mapped.bounds.maxY).toBeGreaterThanOrEqual(48);
      expect(Math.abs(mapped.lengthMm - expectedMm)).toBeLessThanOrEqual(12);
    }

    expect(lengths[1]).toBeLessThanOrEqual(lengths[0] + 0.01);
    expect(lengths[2]).toBeLessThanOrEqual(lengths[1] + 0.01);
  });

  it('портретный несимметричный эскиз со смещённым bbox: ss=1/2/4 дают 280 мм', () => {
    const W = 120;
    const H = 200;
    const rect: Rect = { x: 20, y: 50, w: 40, h: 100 };
    const bbox: BoundingBox = { x: 20, y: 50, width: 40, height: 100 };
    const expectedMm = 2 * (40 + 100); // 280 мм при 1 мм/px

    for (const ss of [1, 2, 4] as const) {
      const result = traceRect(W, H, rect, undefined, 4, 10, ss);

      expect(result.vectorDoc.width).toBe(W);
      expect(result.vectorDoc.height).toBe(H);
      expect(result.contourVectorDoc.width).toBe(W);
      expect(result.contourVectorDoc.height).toBe(H);

      const bounds = collectContourBounds(result.contours);
      expect(bounds.minX).toBeGreaterThanOrEqual(bbox.x - 2);
      expect(bounds.maxX).toBeLessThanOrEqual(bbox.x + bbox.width + 2);
      expect(bounds.minY).toBeGreaterThanOrEqual(bbox.y - 2);
      expect(bounds.maxY).toBeLessThanOrEqual(bbox.y + bbox.height + 2);
      expect(Math.abs(totalContourLengthMm(result.contours) - expectedMm)).toBeLessThanOrEqual(6);
    }
  });
});

describe('BUG-01: дополнительные регрессионные сценарии', () => {
  it('downsampling + supersampling: ss=1/2/4 возвращают геометрию в координатах исходного растра', () => {
    // Исходник 640×320 больше maxTraceDimension=200, поэтому трассировка идёт
    // через downsample (200×100), а затем через фактический prep-scale 1/2/4.
    const W = 640;
    const H = 320;
    const rect: Rect = { x: 120, y: 80, w: 300, h: 150 };
    const bbox: BoundingBox = { x: rect.x, y: rect.y, width: rect.w, height: rect.h };
    const widthCm = 30;
    const heightCm = 15;
    const expectedMm = 2 * (rect.w + rect.h); // 900 мм при 1 мм/px
    // Одна трассировочная точка ≈ 640/200 = 3.2 px рабочего растра.
    const downsampleTolerancePx = 8;
    const lengths: number[] = [];

    for (const ss of [1, 2, 4] as const) {
      const imageData = makeScene(W, H, rect);
      const mask = new Uint8Array(W * H).fill(1);
      const result = runVektorTrace({
        imageData,
        rugMask: mask,
        widthCm,
        heightCm,
        boundingBox: bbox,
        settings: {
          ...baseSettings,
          // preserveSmallDetails=false гарантирует лимит maxTraceDimension=200
          // и для ss=1/2 (иначе мелкие детали поднимают потолок до 800).
          preserveSmallDetails: false,
          maxTraceDimension: 200,
          supersampleFactor: ss,
        },
      });

      // Документы всегда в координатах рабочего (исходного) растра,
      // независимо от downsampling и фактически достигнутого prep-scale.
      expect(result.vectorDoc.width).toBe(W);
      expect(result.vectorDoc.height).toBe(H);
      expect(result.contourVectorDoc.width).toBe(W);
      expect(result.contourVectorDoc.height).toBe(H);

      const anchorBounds = collectAnchorBounds(result.contourVectorDoc);
      expect(anchorBounds.count).toBeGreaterThan(0);
      expect(anchorBounds.minX).toBeGreaterThanOrEqual(bbox.x - downsampleTolerancePx);
      expect(anchorBounds.maxX).toBeLessThanOrEqual(bbox.x + bbox.width + downsampleTolerancePx);
      expect(anchorBounds.minY).toBeGreaterThanOrEqual(bbox.y - downsampleTolerancePx);
      expect(anchorBounds.maxY).toBeLessThanOrEqual(bbox.y + bbox.height + downsampleTolerancePx);

      const contourBounds = collectContourBounds(result.contours);
      expect(result.contours.length).toBeGreaterThan(0);
      expect(contourBounds.minX).toBeGreaterThanOrEqual(bbox.x - downsampleTolerancePx);
      expect(contourBounds.maxX).toBeLessThanOrEqual(bbox.x + bbox.width + downsampleTolerancePx);
      expect(contourBounds.minY).toBeGreaterThanOrEqual(bbox.y - downsampleTolerancePx);
      expect(contourBounds.maxY).toBeLessThanOrEqual(bbox.y + bbox.height + downsampleTolerancePx);
      for (const path of result.contours) {
        for (const pt of path.points) {
          expect(pt.x).toBeGreaterThanOrEqual(0);
          expect(pt.x).toBeLessThanOrEqual(W);
          expect(pt.y).toBeGreaterThanOrEqual(0);
          expect(pt.y).toBeLessThanOrEqual(H);
        }
      }

      // Слой фигуры в vectorDoc тоже остаётся около смещённого bbox.
      const shapeLayer = findShapeLayer(result);
      const shapeBounds = layerAnchorBounds(shapeLayer);
      expect(shapeBounds.count).toBeGreaterThan(0);
      expect(shapeBounds.minX).toBeGreaterThanOrEqual(bbox.x - downsampleTolerancePx);
      expect(shapeBounds.maxX).toBeLessThanOrEqual(bbox.x + bbox.width + downsampleTolerancePx);
      expect(shapeBounds.minY).toBeGreaterThanOrEqual(bbox.y - downsampleTolerancePx);
      expect(shapeBounds.maxY).toBeLessThanOrEqual(bbox.y + bbox.height + downsampleTolerancePx);

      // Физическая длина с допуском на downsample/антиалиасинг, но без
      // пропорционального ss-увеличения.
      const total = totalContourLengthMm(result.contours);
      expect(total).toBeGreaterThan(expectedMm * 0.85);
      expect(total).toBeLessThan(expectedMm * 1.15);
      lengths.push(total);
    }

    expect(Math.max(...lengths) / Math.min(...lengths)).toBeLessThan(1.2);
  });

  it('Bezier auto: anchor и handleIn/handleOut в рабочем растре, масштаб не растёт с ss', () => {
    const W = 200;
    const H = 120;
    const rect: Rect = { x: 40, y: 30, w: 100, h: 50 };
    const bbox: BoundingBox = { x: 40, y: 30, width: 100, height: 50 };
    const expectedMm = 2 * (rect.w + rect.h); // 300 мм при 1 мм/px
    const lengths: number[] = [];

    for (const ss of [1, 2, 4] as const) {
      const imageData = makeScene(W, H, rect);
      const mask = new Uint8Array(W * H).fill(1);
      const result = runVektorTrace({
        imageData,
        rugMask: mask,
        widthCm: 10,
        heightCm: 5,
        boundingBox: bbox,
        settings: {
          ...baseSettings,
          curveMode: 'auto',
          supersampleFactor: ss,
        },
      });

      expect(result.vectorDoc.width).toBe(W);
      expect(result.vectorDoc.height).toBe(H);
      expect(result.contourVectorDoc.width).toBe(W);
      expect(result.contourVectorDoc.height).toBe(H);

      // Все anchor- и handle-точки слоя фигуры — в рабочем растре и около bbox.
      const shapeLayer = findShapeLayer(result);
      const shapeGeometry = layerAllPointBounds(shapeLayer);
      expect(shapeGeometry.anchors).toBeGreaterThanOrEqual(3);
      expect(shapeGeometry.handles).toBeGreaterThan(0);
      expect(shapeGeometry.minX).toBeGreaterThanOrEqual(bbox.x - 4);
      expect(shapeGeometry.maxX).toBeLessThanOrEqual(bbox.x + bbox.width + 4);
      expect(shapeGeometry.minY).toBeGreaterThanOrEqual(bbox.y - 4);
      expect(shapeGeometry.maxY).toBeLessThanOrEqual(bbox.y + bbox.height + 4);
      expect(shapeGeometry.minX).toBeGreaterThanOrEqual(0);
      expect(shapeGeometry.maxX).toBeLessThanOrEqual(W);
      expect(shapeGeometry.minY).toBeGreaterThanOrEqual(0);
      expect(shapeGeometry.maxY).toBeLessThanOrEqual(H);

      // Явная проверка каждой контрольной точки каждого anchor: конечность,
      // границы рабочего растра и близость к смещённому bbox.
      let checkedHandles = 0;
      let nonIdentityHandles = 0;
      for (const path of shapeLayer.paths) {
        for (const subpath of path.subpaths) {
          for (const anchor of subpath.points) {
            const handles = [
              { name: 'handleIn', x: anchor.handleIn.x, y: anchor.handleIn.y },
              { name: 'handleOut', x: anchor.handleOut.x, y: anchor.handleOut.y },
            ];
            for (const handle of handles) {
              checkedHandles++;
              expect(Number.isFinite(handle.x), `${handle.name}.x должен быть конечным`).toBe(true);
              expect(Number.isFinite(handle.y), `${handle.name}.y должен быть конечным`).toBe(true);
              expect(handle.x).toBeGreaterThanOrEqual(0);
              expect(handle.x).toBeLessThanOrEqual(W);
              expect(handle.y).toBeGreaterThanOrEqual(0);
              expect(handle.y).toBeLessThanOrEqual(H);
              expect(handle.x).toBeGreaterThanOrEqual(bbox.x - 4);
              expect(handle.x).toBeLessThanOrEqual(bbox.x + bbox.width + 4);
              expect(handle.y).toBeGreaterThanOrEqual(bbox.y - 4);
              expect(handle.y).toBeLessThanOrEqual(bbox.y + bbox.height + 4);
              if (
                Math.abs(handle.x - anchor.x) > 1e-9 ||
                Math.abs(handle.y - anchor.y) > 1e-9
              ) {
                nonIdentityHandles++;
              }
            }
          }
        }
      }
      expect(checkedHandles).toBeGreaterThan(0);
      // Handles действительно задают кривизну, а не просто дублируют anchor-точки.
      expect(nonIdentityHandles).toBeGreaterThan(0);

      // Контрольные точки контурного документа также не выходят за рабочий растр.
      for (const layer of result.contourVectorDoc.layers) {
        const bounds = layerAllPointBounds(layer);
        expect(bounds.minX).toBeGreaterThanOrEqual(Math.min(0, bbox.x - 4));
        expect(bounds.maxX).toBeLessThanOrEqual(Math.max(W, bbox.x + bbox.width + 4));
        expect(bounds.minY).toBeGreaterThanOrEqual(Math.min(0, bbox.y - 4));
        expect(bounds.maxY).toBeLessThanOrEqual(Math.max(H, bbox.y + bbox.height + 4));
      }

      const total = totalContourLengthMm(result.contours);
      // Форма Безье между ss может немного отличаться, но физический масштаб
      // должен оставаться тем же (ошибка BUG-01 давала бы ×2/×4).
      expect(Math.abs(total - expectedMm)).toBeLessThanOrEqual(12);
      lengths.push(total);
    }

    const baseLength = lengths[0];
    expect(lengths[1]).toBeLessThan(baseLength * 1.15);
    expect(lengths[2]).toBeLessThan(baseLength * 1.15);
  });

  it('vectorDoc: anchor-точки слоя фигуры не сдвигаются при смещённом bbox (ss=1/2/4)', () => {
    const W = 200;
    const H = 120;
    const rect: Rect = { x: 40, y: 30, w: 100, h: 50 };
    const bbox: BoundingBox = { x: 40, y: 30, width: 100, height: 50 };

    for (const ss of [1, 2, 4] as const) {
      const result = traceRect(W, H, rect, undefined, 10, 5, ss);
      expect(result.vectorDoc.width).toBe(W);
      expect(result.vectorDoc.height).toBe(H);

      const shapeLayer = findShapeLayer(result);
      const bounds = layerAnchorBounds(shapeLayer);
      expect(bounds.count).toBeGreaterThanOrEqual(3);
      // Старая ошибка сдвигала/масштабировала anchor-точки (x=80..280 вместо 40..140).
      expect(bounds.minX).toBeGreaterThanOrEqual(bbox.x - 1);
      expect(bounds.maxX).toBeLessThanOrEqual(bbox.x + bbox.width + 1);
      expect(bounds.minY).toBeGreaterThanOrEqual(bbox.y - 1);
      expect(bounds.maxY).toBeLessThanOrEqual(bbox.y + bbox.height + 1);

      // Размеры геометрии слоя в пикселях рабочего растра ~ 100×50, а не ×ss.
      expect(bounds.maxX - bounds.minX).toBeGreaterThan(bbox.width - 3);
      expect(bounds.maxX - bounds.minX).toBeLessThanOrEqual(bbox.width + 1);
      expect(bounds.maxY - bounds.minY).toBeGreaterThan(bbox.height - 3);
      expect(bounds.maxY - bounds.minY).toBeLessThanOrEqual(bbox.height + 1);
    }
  });
});
