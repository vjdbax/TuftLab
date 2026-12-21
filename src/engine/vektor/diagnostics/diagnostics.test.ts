/**
 * Тесты диагностики векторизации (TASK 008) — 10 обязательных сценариев §7:
 *  1. Parity: результат runVektorTrace без диагностики и с диагностикой совпадает.
 *  2. Метрики на маленьком изображении (структура отчёта, тайминги).
 *  3. Пустое (полностью прозрачное) изображение — без падений.
 *  4. Изображение одного цвета.
 *  5. Несколько связных компонент.
 *  6. Корректный подсчёт контуров/узлов/Bezé-сегментов (независимый пересчёт).
 *  7. Битые/пустые пути — метрики не падают, аномалии фиксируются.
 *  8. Ошибка одного изображения не прерывает benchmark.
 *  9. Детерминизм структурных метрик.
 * 10. Захват промежуточных изображений только при captureImages.
 */
import { describe, expect, it } from 'vitest';
import { runVektorTrace } from '../../vektorBridge';
import { createVectorizationDiagnostics } from './collector';
import {
  computeDocumentMetrics,
  computeLayerTopologyMetrics,
  validateFinalizeContext,
} from './metrics';
import { runBenchmarkSuite, structuralSignature } from './benchmarkCore';
import {
  BENCHMARK_SYNTHETIC_IMAGES,
  makeCartoonFace,
} from './syntheticImages';
import type { VectorDocument, VectorLayer, VectorPath, VectorSubpath } from '../types';
import type { DiagnosticsFinalizeContext } from './types';

type RunOptions = Parameters<typeof runVektorTrace>[0];

const baseSettings: RunOptions['settings'] = {
  autoColorCount: false,
  colorCount: 3,
  grayscaleMode: false,
  globalColorSensitivity: 55,
  customPalette: null,
  supersampleFactor: 1,
  bilateralFilter: false,
  bilateralStrength: 55,
  thinDetailStrokes: false,
  thinDetailSensitivity: 60,
  topologyMode: 'cutout',
  curveMode: 'auto',
  smoothing: 60,
  detailThreshold: 12,
  simplifyTolerance: 1.0,
  cornerAngle: 55,
  ignoreBackground: false,
  despeckle: false,
  maxTraceDimension: 480,
  contourMode: 'fill',
  contourStrokeWidth: 2,
  contourStrokeColor: '#0F172A',
  imageOutlineEnabled: false,
  imageOutlineOffset: 10,
  imageOutlineWidth: 3,
  imageOutlineColor: '#3B82F6',
};

interface Rgb {
  r: number;
  g: number;
  b: number;
}

function makeRaster(
  width: number,
  height: number,
  colorAt: (x: number, y: number) => Rgb
): ImageData {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const c = colorAt(x, y);
      data[i] = c.r;
      data[i + 1] = c.g;
      data[i + 2] = c.b;
      data[i + 3] = 255;
    }
  }
  return { data, width, height, colorSpace: 'srgb' } as unknown as ImageData;
}

/** Три вертикальные полосы — предсказуемая кластеризация на 3 цвета. */
function makeStripedImage(width: number, height: number): ImageData {
  const colors: Rgb[] = [
    { r: 220, g: 40, b: 40 },
    { r: 40, g: 200, b: 60 },
    { r: 40, g: 60, b: 220 },
  ];
  return makeRaster(width, height, (x) =>
    colors[Math.min(colors.length - 1, Math.floor((x / width) * colors.length))]
  );
}

function makeSolidImage(width: number, height: number, color: Rgb): ImageData {
  return makeRaster(width, height, () => color);
}

function makeTransparentImage(width: number, height: number): ImageData {
  const data = new Uint8ClampedArray(width * height * 4);
  return { data, width, height, colorSpace: 'srgb' } as unknown as ImageData;
}

function fullMask(width: number, height: number): Uint8Array {
  return new Uint8Array(width * height).fill(1);
}

function trace(
  imageData: ImageData,
  settings: RunOptions['settings'] = baseSettings,
  diagnostics?: RunOptions['diagnostics']
) {
  return runVektorTrace({
    imageData,
    rugMask: fullMask(imageData.width, imageData.height),
    widthCm: 100,
    heightCm: Math.round((100 * imageData.height) / imageData.width),
    boundingBox: {
      x: 0,
      y: 0,
      width: imageData.width,
      height: imageData.height,
    },
    settings,
    diagnostics,
  });
}

/** Рекурсивно удаляет поля `id` (doc-id содержит Date.now()). */
function stripIds<T>(value: T): T {
  if (ArrayBuffer.isView(value)) return value; // TypedArray сравниваем как есть
  if (Array.isArray(value)) return value.map((v) => stripIds(v)) as unknown as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (k === 'id') continue;
      out[k] = stripIds(v);
    }
    return out as T;
  }
  return value;
}

/** Независимый пересчёт структуры документа (без metrics.ts). */
function recountDocument(doc: VectorDocument): {
  layerCount: number;
  pathCount: number;
  subpathCount: number;
  closedSubpathCount: number;
  openSubpathCount: number;
  anchorTotal: number;
  bezierSegmentTotal: number;
  measurableSubpaths: number;
} {
  let pathCount = 0;
  let subpathCount = 0;
  let closedSubpathCount = 0;
  let openSubpathCount = 0;
  let anchorTotal = 0;
  let bezierSegmentTotal = 0;
  let measurableSubpaths = 0;
  for (const layer of doc.layers) {
    for (const path of layer.paths) {
      pathCount++;
      for (const subpath of path.subpaths) {
        subpathCount++;
        if (subpath.closed) closedSubpathCount++;
        else openSubpathCount++;
        anchorTotal += subpath.points.length;
        bezierSegmentTotal += subpath.closed
          ? subpath.points.length
          : Math.max(0, subpath.points.length - 1);
        if (subpath.points.length >= 2) measurableSubpaths++;
      }
    }
  }
  return {
    layerCount: doc.layers.length,
    pathCount,
    subpathCount,
    closedSubpathCount,
    openSubpathCount,
    anchorTotal,
    bezierSegmentTotal,
    measurableSubpaths,
  };
}

function anchor(x: number, y: number) {
  return { x, y, handleIn: { x, y }, handleOut: { x, y }, type: 'corner' as const };
}

/* ------------------------------------------------------------------ */

describe('Диагностика векторизации (TASK 008)', () => {
  it('1. Parity: результат с диагностикой совпадает с результатом без неё', () => {
    const imageData = makeStripedImage(96, 64);
    const without = trace(imageData);
    const diagnostics = createVectorizationDiagnostics();
    const withDiag = trace(imageData, baseSettings, diagnostics);

    expect(diagnostics.report).not.toBeNull();
    expect(stripIds(withDiag)).toEqual(stripIds(without));
  });

  it('2. Метрики на маленьком изображении: структура отчёта и тайминги', () => {
    const imageData = makeStripedImage(96, 64);
    const diagnostics = createVectorizationDiagnostics();
    trace(imageData, baseSettings, diagnostics);
    const report = diagnostics.report;
    expect(report).not.toBeNull();
    if (!report) return;

    // Размеры растров.
    expect(report.raster.inputWidth).toBe(96);
    expect(report.raster.inputHeight).toBe(64);
    expect(report.raster.prepWidth).toBeGreaterThan(0);
    expect(report.raster.prepHeight).toBeGreaterThan(0);
    expect(report.raster.supersampleFactor).toBe(1);
    expect(report.raster.actualColorCount).toBe(3);

    // Тайминги: total > 0, сумма стадий не превышает total (exclusive-учёт).
    expect(report.totalMs).toBeGreaterThan(0);
    expect(report.timings.total).toBe(report.totalMs);
    const { total: _total, ...stages } = report.timings;
    const stageSum = Object.values(stages).reduce((a, b) => a + b, 0);
    expect(stageSum).toBeGreaterThan(0);
    expect(stageSum).toBeLessThanOrEqual(report.totalMs + 5);
    for (const value of Object.values(stages)) expect(value).toBeGreaterThanOrEqual(0);

    // Цвета и компоненты.
    expect(report.colors.paletteSize).toBe(3);
    expect(report.colors.componentTotal).toBeGreaterThanOrEqual(3);
    expect(report.colors.tinyComponentTotal).toBeLessThanOrEqual(report.colors.componentTotal);
    expect(report.colors.clusters.length).toBe(report.colors.quantizedPaletteSize);
    expect(report.consistency.colorMapIndicesValid).toBe(true);

    // Документы и топология.
    expect(report.vectorDoc.layerCount).toBeGreaterThan(0);
    expect(report.vectorDoc.subpathCount).toBeGreaterThan(0);
    expect(report.layers.emptyLayerCount).toBe(0);
    expect(report.details.rawBoundaryChains).toBeGreaterThanOrEqual(1);

    // Гистограмма длин: сумма ведров = число измеримых subpath'ов.
    const measured = report.vectorDoc.lengthHistogram.reduce((a, b) => a + b, 0);
    expect(measured).toBeGreaterThan(0);
    expect(measured).toBeLessThanOrEqual(report.vectorDoc.subpathCount);
  });

  it('3. Пустое (полностью прозрачное) изображение — без падений', () => {
    const imageData = makeTransparentImage(24, 24);
    const diagnostics = createVectorizationDiagnostics();
    const result = trace(imageData, baseSettings, diagnostics);
    const report = diagnostics.report;

    expect(report).not.toBeNull();
    if (!report) return;
    expect(result.vectorDoc.layers.length).toBe(0);
    expect(report.colors.paletteSize).toBe(0);
    expect(report.colors.componentTotal).toBe(0);
    expect(report.consistency.colorMapIndicesValid).toBe(true);
    expect(report.vectorDoc.anomalies.nonFiniteCoordinates).toBe(0);
  });

  it('4. Изображение одного цвета', () => {
    const imageData = makeSolidImage(32, 32, { r: 200, g: 60, b: 60 });
    const diagnostics = createVectorizationDiagnostics();
    const result = trace(imageData, baseSettings, diagnostics);
    const report = diagnostics.report;

    expect(report).not.toBeNull();
    if (!report) return;
    expect(report.colors.paletteSize).toBe(1);
    expect(report.colors.componentTotal).toBe(1);
    expect(result.vectorDoc.layers.length).toBe(1);
    expect(report.consistency.vectorDocLayerColorsInPalette).toBe(true);
    expect(report.layers.invalidColorLayerCount).toBe(0);
  });

  it('5. Несколько связных компонент (полосы)', () => {
    const imageData = makeStripedImage(96, 64);
    const diagnostics = createVectorizationDiagnostics();
    trace(imageData, baseSettings, diagnostics);
    const report = diagnostics.report;

    expect(report).not.toBeNull();
    if (!report) return;
    expect(report.colors.componentTotal).toBeGreaterThanOrEqual(3);
    expect(report.colors.componentSizeStats.max).toBeGreaterThan(0);
    // Каждый кластер палитры породил хотя бы одну компоненту.
    for (const cluster of report.colors.clusters) {
      expect(cluster.componentCount).toBeGreaterThanOrEqual(1);
    }
    expect(report.layers.disconnectedComponentCount).toBe(report.colors.componentTotal);
  });

  it('6. Корректный подсчёт контуров/узлов/Bezé-сегментов (независимый пересчёт)', () => {
    const imageData = makeStripedImage(96, 64);
    const diagnostics = createVectorizationDiagnostics();
    const result = trace(imageData, baseSettings, diagnostics);
    const report = diagnostics.report;
    expect(report).not.toBeNull();
    if (!report) return;

    const vec = recountDocument(result.vectorDoc);
    expect(report.vectorDoc.layerCount).toBe(vec.layerCount);
    expect(report.vectorDoc.pathCount).toBe(vec.pathCount);
    expect(report.vectorDoc.subpathCount).toBe(vec.subpathCount);
    expect(report.vectorDoc.closedSubpathCount).toBe(vec.closedSubpathCount);
    expect(report.vectorDoc.openSubpathCount).toBe(vec.openSubpathCount);
    expect(report.vectorDoc.anchorTotal).toBe(vec.anchorTotal);
    expect(report.vectorDoc.bezierSegmentTotal).toBe(vec.bezierSegmentTotal);

    const contour = recountDocument(result.contourVectorDoc);
    expect(report.contourDoc.layerCount).toBe(contour.layerCount);
    expect(report.contourDoc.pathCount).toBe(contour.pathCount);
    expect(report.contourDoc.subpathCount).toBe(contour.subpathCount);
    expect(report.contourDoc.anchorTotal).toBe(contour.anchorTotal);
    expect(report.contourDoc.bezierSegmentTotal).toBe(contour.bezierSegmentTotal);

    // Гистограмма длин покрывает ровно измеримые subpath'ы.
    const measured = report.vectorDoc.lengthHistogram.reduce((a, b) => a + b, 0);
    expect(measured).toBe(vec.measurableSubpaths);

    // Аномалии на реальном документе отсутствуют.
    expect(report.vectorDoc.anomalies.nonFiniteCoordinates).toBe(0);
    expect(report.vectorDoc.anomalies.emptySubpaths).toBe(0);
  });

  it('7. Битые/пустые пути: метрики не падают, аномалии фиксируются', () => {
    const emptySubpath: VectorSubpath = { id: 's0', points: [], closed: false };
    const degenerate: VectorSubpath = {
      id: 's1',
      points: [anchor(0, 0), anchor(10, 0)],
      closed: true,
    };
    const nanSubpath: VectorSubpath = {
      id: 's2',
      points: [
        anchor(5, 5),
        { x: NaN, y: 3, handleIn: { x: NaN, y: 3 }, handleOut: { x: NaN, y: 3 }, type: 'corner' },
        anchor(5, 5),
        anchor(5, 5),
      ],
      closed: false,
    };
    const duplicated: VectorSubpath = {
      id: 's3',
      points: [anchor(1, 1), anchor(2, 1), anchor(2, 2), anchor(1, 1)],
      closed: true,
    };
    const duplicatedCopy: VectorSubpath = { ...duplicated, id: 's4' };

    const brokenPath: VectorPath = {
      id: 'p0',
      name: 'битый',
      subpaths: [emptySubpath, degenerate, nanSubpath, duplicated, duplicatedCopy],
      fill: 'none',
      stroke: 'none',
      strokeWidth: 0,
      opacity: 1,
    };
    const emptyLayer: VectorLayer = {
      id: 'l0',
      name: 'пустой',
      color: '#112233',
      visible: true,
      locked: false,
      opacity: 1,
      paths: [],
    };
    const badColorLayer: VectorLayer = {
      id: 'l1',
      name: 'плохой цвет',
      color: 'red',
      visible: true,
      locked: false,
      opacity: 1,
      paths: [brokenPath],
    };
    const doc: VectorDocument = {
      id: 'd0',
      name: 'битый документ',
      width: 100,
      height: 100,
      layers: [emptyLayer, badColorLayer],
    };

    // computeDocumentMetrics не должен бросать исключения.
    const metrics = computeDocumentMetrics(doc);
    expect(metrics.anomalies.emptySubpaths).toBe(1);
    expect(metrics.anomalies.degenerateSubpaths).toBeGreaterThanOrEqual(1);
    expect(metrics.anomalies.nonFiniteCoordinates).toBeGreaterThanOrEqual(1);
    expect(metrics.anomalies.duplicateConsecutivePoints).toBeGreaterThanOrEqual(1);
    expect(metrics.anomalies.zeroLengthSegments).toBeGreaterThanOrEqual(1);
    expect(metrics.duplicateSubpaths).toBe(1);

    const topology = computeLayerTopologyMetrics(doc, 0);
    expect(topology.emptyLayerCount).toBe(1);
    expect(topology.invalidColorLayerCount).toBe(1);
    expect(topology.invalidGeometryLayerCount).toBe(0); // NaN-путь всё же имеет валидные точки

    // Пустой/битый контекст финализации → валидация, а не падение в середине метрик.
    const brokenContext = { input: null } as unknown as DiagnosticsFinalizeContext;
    expect(validateFinalizeContext(brokenContext)).toBeTruthy();
    const diagnostics = createVectorizationDiagnostics();
    expect(() => diagnostics.complete(brokenContext)).toThrow();
    expect(diagnostics.report).toBeNull();
  });

  it('8. Ошибка одного изображения не прерывает benchmark', () => {
    const good: Parameters<typeof runBenchmarkSuite>[0][number] = {
      id: 'good-1',
      label: 'Корректное',
      category: 'cartoon',
      image: {
        width: 32,
        height: 32,
        data: new Uint8ClampedArray(32 * 32 * 4).fill(128),
      },
    };
    const broken: Parameters<typeof runBenchmarkSuite>[0][number] = {
      id: 'broken',
      label: 'Битое (несоответствие размера)',
      category: 'broken',
      image: { width: 4, height: 4, data: new Uint8ClampedArray(10) },
    };
    const good2 = { ...good, id: 'good-2', label: 'Корректное после ошибки' };

    const report = runBenchmarkSuite([good, broken, good2]);
    expect(report.cases).toHaveLength(3);
    expect(report.cases[0].ok).toBe(true);
    expect(report.cases[1].ok).toBe(false);
    expect(report.cases[1].error).toBeTruthy();
    expect(report.cases[1].report).toBeUndefined();
    expect(report.cases[2].ok).toBe(true);
    expect(report.cases[2].report).toBeDefined();
    expect(report.version).toBe(1);
    expect(report.settings).toBeDefined();
  });

  it('9. Детерминизм структурных метрик', () => {
    const makeCase = () => ({
      id: 'det',
      label: 'Детерминизм',
      category: 'cartoon',
      image: makeCartoonFace(160, 120),
    });
    const first = runBenchmarkSuite([makeCase()]);
    const second = runBenchmarkSuite([makeCase()]);

    expect(first.cases[0].ok).toBe(true);
    expect(second.cases[0].ok).toBe(true);
    expect(structuralSignature(second.cases[0])).toEqual(structuralSignature(first.cases[0]));
  });

  it('10. Промежуточные изображения захватываются только при captureImages', () => {
    const imageData = makeStripedImage(64, 48);

    // Без захвата: ни изображений, ни имён в отчёте.
    const off = createVectorizationDiagnostics({ captureImages: false });
    trace(imageData, baseSettings, off);
    expect(off.images).toHaveLength(0);
    expect(off.report?.imageNames).toHaveLength(0);

    // С захватом: обязательные этапы присутствуют и валидны по размеру.
    const on = createVectorizationDiagnostics({ captureImages: true });
    trace(imageData, baseSettings, on);
    const names = on.report?.imageNames ?? [];
    for (const required of [
      'original',
      'preprocessed',
      'quantized',
      'labelMap',
      'components',
      'bezier',
      'layerComposition',
    ]) {
      expect(names).toContain(required);
    }
    expect(on.images.length).toBeGreaterThanOrEqual(7);
    for (const image of on.images) {
      expect(image.data.length).toBe(image.width * image.height * 4);
      expect(image.width).toBeGreaterThan(0);
      expect(image.height).toBeGreaterThan(0);
    }
  });
});

describe('Синтетические изображения benchmark', () => {
  /** Быстрый FNV-1a хэш RGBA-буфера (сравнение мегабайтных массивов без toEqual). */
  const fnv1a = (data: Uint8ClampedArray): string => {
    let h = 0x811c9dc5;
    for (let i = 0; i < data.length; i++) {
      h ^= data[i];
      h = Math.imul(h, 0x01000193);
    }
    return `${h >>> 0}:${data.length}`;
  };

  it('Все 7 категорий создаются детерминированно', () => {
    expect(BENCHMARK_SYNTHETIC_IMAGES).toHaveLength(7);
    for (const definition of BENCHMARK_SYNTHETIC_IMAGES) {
      const a = definition.create();
      const b = definition.create();
      expect(a.width).toBe(b.width);
      expect(a.height).toBe(b.height);
      expect(a.data.length).toBe(b.data.length);
      expect(fnv1a(a.data)).toBe(fnv1a(b.data));
    }
  });
});
