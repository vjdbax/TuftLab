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
    expect(metrics.exactDuplicateSubpaths).toBe(1);
    expect(metrics.approximateDuplicateSubpaths).toBe(0);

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
    expect(report.version).toBe(3);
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

/* ------------------------------------------------------------------ */
/*  TASK 008.1: точность метрик дубликатов и вложенности               */
/* ------------------------------------------------------------------ */

/** Anchor с заданными handles (по умолчанию — «линия», handles = точка). */
function anchorWith(
  x: number,
  y: number,
  inOff: [number, number] = [0, 0],
  outOff: [number, number] = [0, 0]
) {
  return {
    x,
    y,
    handleIn: { x: x + inOff[0], y: y + inOff[1] },
    handleOut: { x: x + outOff[0], y: y + outOff[1] },
    type: 'corner' as const,
  };
}

function subpath(points: ReturnType<typeof anchor>[], closed: boolean): VectorSubpath {
  return { id: `s${Math.random().toString(36).slice(2)}`, points, closed };
}

function docOf(subpaths: VectorSubpath[]): VectorDocument {
  const path: VectorPath = {
    id: 'p0',
    name: 'p',
    subpaths,
    fill: '#000000',
    stroke: 'none',
    strokeWidth: 0,
    opacity: 1,
  };
  const layer: VectorLayer = {
    id: 'l0',
    name: 'l',
    color: '#000000',
    visible: true,
    locked: false,
    opacity: 1,
    paths: [path],
  };
  return {
    id: 'd0',
    name: 'doc',
    width: 100,
    height: 100,
    layers: [layer],
  };
}

describe('TASK 008.1: дубликаты subpath', () => {
  const square = (s: number, ox = 0, oy = 0): ReturnType<typeof anchor>[] => [
    anchorWith(ox, oy),
    anchorWith(ox + s, oy),
    anchorWith(ox + s, oy + s),
    anchorWith(ox, oy + s),
  ];
  const openLine = (): ReturnType<typeof anchor>[] => [
    anchorWith(0, 0),
    anchorWith(10, 0),
    anchorWith(10, 10),
  ];

  it('1. Одинаковые открытые subpaths — exact duplicate', () => {
    const doc = docOf([subpath(openLine(), false), subpath(openLine(), false)]);
    const m = computeDocumentMetrics(doc);
    expect(m.exactDuplicateSubpaths).toBe(1);
    expect(m.approximateDuplicateSubpaths).toBe(0);
  });

  it('2. Одинаковые замкнутые subpaths — exact duplicate', () => {
    const doc = docOf([subpath(square(20), true), subpath(square(20), true)]);
    const m = computeDocumentMetrics(doc);
    expect(m.exactDuplicateSubpaths).toBe(1);
    expect(m.approximateDuplicateSubpaths).toBe(0);
  });

  it('3. Замкнутый контур с другим начальным anchor — exact duplicate (циклический сдвиг)', () => {
    const shifted = [square(20)[1], square(20)[2], square(20)[3], square(20)[0]];
    const doc = docOf([subpath(square(20), true), subpath(shifted, true)]);
    const m = computeDocumentMetrics(doc);
    expect(m.exactDuplicateSubpaths).toBe(1);
    expect(m.approximateDuplicateSubpaths).toBe(0);
  });

  it('4. Обратное направление обхода — exact duplicate (handles переставлены)', () => {
    // Прямоугольник с асимметричными handles: обход против часовой стрелки.
    const cw = [
      anchorWith(0, 0, [0, 0], [5, 0]),
      anchorWith(20, 0, [0, 0], [0, 5]),
      anchorWith(20, 10, [0, 0], [-5, 0]),
      anchorWith(0, 10, [0, 0], [0, -5]),
    ];
    // Геометрически корректный обратный обход: порядок точек разворачивается,
    // а у каждого anchor handleIn ↔ handleOut (инверсия касательных).
    const ccw = [cw[0], cw[3], cw[2], cw[1]].map((p) => ({
      ...p,
      handleIn: p.handleOut,
      handleOut: p.handleIn,
    }));
    const doc = docOf([subpath(cw, true), subpath(ccw, true)]);
    const m = computeDocumentMetrics(doc);
    expect(m.exactDuplicateSubpaths).toBe(1);
  });

  it('5. Одинаковые anchors, но разные handles — НЕ exact duplicate', () => {
    const straight = square(20).map((p) => ({ ...p }));
    const curved = square(20).map((p, i) =>
      i === 0 ? anchorWith(p.x, p.y, [0, 0], [8, 0]) : { ...p }
    );
    const doc = docOf([subpath(straight, true), subpath(curved, true)]);
    const m = computeDocumentMetrics(doc);
    expect(m.exactDuplicateSubpaths).toBe(0);
    // Handles не учитываются в approximate — anchors совпадают в 1 px.
    expect(m.approximateDuplicateSubpaths).toBe(1);
  });

  it('6. Разные координаты, совпадающие после округления — НЕ exact duplicate', () => {
    const a = [anchorWith(1.4, 1.4), anchorWith(10.4, 1.4), anchorWith(10.4, 10.4)];
    const b = [anchorWith(1.6, 1.6), anchorWith(10.6, 1.6), anchorWith(10.6, 10.6)];
    const doc = docOf([subpath(a, false), subpath(b, false)]);
    const m = computeDocumentMetrics(doc);
    expect(m.exactDuplicateSubpaths).toBe(0);
    // Близкие координаты (Δ ≤ 1 px) фиксируются приблизительной метрикой.
    expect(m.approximateDuplicateSubpaths).toBe(1);
  });

  it('7. Два близких, но разных контура — approximate, не exact', () => {
    const a = square(20);
    const b = square(20, 0.5, 0.5); // сдвиг 0.5 px
    const doc = docOf([subpath(a, true), subpath(b, true)]);
    const m = computeDocumentMetrics(doc);
    expect(m.exactDuplicateSubpaths).toBe(0);
    expect(m.approximateDuplicateSubpaths).toBe(1);
  });

  it('Разная замкнутость и разное число точек не считаются дубликатами', () => {
    const doc = docOf([
      subpath(square(20), true),
      subpath([...square(20), anchorWith(5, 5)], true), // +1 точка
      subpath(openLine(), false),
      subpath(openLine(), false),
    ]);
    const m = computeDocumentMetrics(doc);
    expect(m.exactDuplicateSubpaths).toBe(1); // только открытая пара
  });
});

describe('TASK 008.1: вложенность контуров (отверстия/островки)', () => {
  const ring = (size: number, ox = 0, oy = 0): ReturnType<typeof anchor>[] => [
    anchorWith(ox, oy),
    anchorWith(ox + size, oy),
    anchorWith(ox + size, oy + size),
    anchorWith(ox, oy + size),
  ];

  it('1. Один внешний контур — 0 отверстий', () => {
    const m = computeLayerTopologyMetrics(docOf([subpath(ring(50), true)]), 0);
    expect(m.holeSubpathCount).toBe(0);
    expect(m.externalContourCount).toBe(1);
    expect(m.internalIslandCount).toBe(0);
    expect(m.nestedSubpathCount).toBe(0);
    expect(m.maxNestingDepth).toBe(0);
  });

  it('2. Внешний контур + одно отверстие — одно отверстие', () => {
    const m = computeLayerTopologyMetrics(
      docOf([subpath(ring(50), true), subpath(ring(10, 20, 20), true)]),
      0
    );
    expect(m.holeSubpathCount).toBe(1);
    expect(m.externalContourCount).toBe(1);
    expect(m.internalIslandCount).toBe(0);
    expect(m.nestedSubpathCount).toBe(1);
    expect(m.maxNestingDepth).toBe(1);
  });

  it('3. Внешний + отверстие + остров — 1 отверстие и 1 остров', () => {
    const m = computeLayerTopologyMetrics(
      docOf([
        subpath(ring(80), true),
        subpath(ring(40, 20, 20), true),
        subpath(ring(10, 30, 30), true),
      ]),
      0
    );
    expect(m.holeSubpathCount).toBe(1);
    expect(m.internalIslandCount).toBe(1);
    expect(m.externalContourCount).toBe(1);
    expect(m.nestedSubpathCount).toBe(2);
    expect(m.maxNestingDepth).toBe(2);
  });

  it('4. Два независимых внешних контура — 0 отверстий', () => {
    const m = computeLayerTopologyMetrics(
      docOf([subpath(ring(30), true), subpath(ring(30, 60, 60), true)]),
      0
    );
    expect(m.holeSubpathCount).toBe(0);
    expect(m.externalContourCount).toBe(2);
    expect(m.nestedSubpathCount).toBe(0);
  });

  it('5. Несколько отверстий в одном внешнем контуре', () => {
    const m = computeLayerTopologyMetrics(
      docOf([
        subpath(ring(90), true),
        subpath(ring(15, 10, 10), true),
        subpath(ring(15, 60, 10), true),
        subpath(ring(15, 10, 60), true),
      ]),
      0
    );
    expect(m.holeSubpathCount).toBe(3);
    expect(m.externalContourCount).toBe(1);
    expect(m.internalIslandCount).toBe(0);
    expect(m.maxNestingDepth).toBe(1);
  });

  it('6. Открытые subpaths не участвуют в классификации', () => {
    const m = computeLayerTopologyMetrics(
      docOf([subpath(ring(50), true), subpath(ring(10, 20, 20), false)]),
      0
    );
    expect(m.holeSubpathCount).toBe(0);
    expect(m.externalContourCount).toBe(1);
    expect(m.nestedSubpathCount).toBe(0);
  });

  it('7. Вырожденные/невалидные контуры не участвуют', () => {
    const degenerate = subpath([anchorWith(5, 5), anchorWith(15, 5)], true); // 2 точки
    const zeroArea = subpath([anchorWith(0, 0), anchorWith(10, 0), anchorWith(20, 0)], true);
    const nanRing = subpath(
      [
        anchorWith(1, 1),
        { ...anchorWith(2, 1), x: NaN, handleIn: { x: NaN, y: 1 }, handleOut: { x: NaN, y: 1 } },
        anchorWith(2, 2),
      ],
      true
    );
    const m = computeLayerTopologyMetrics(
      docOf([subpath(ring(50), true), degenerate, zeroArea, nanRing]),
      0
    );
    expect(m.holeSubpathCount).toBe(0);
    expect(m.externalContourCount).toBe(1);
    expect(m.nestedSubpathCount).toBe(0);
  });

  it('8. Вложенные контуры с разными направлениями обхода', () => {
    const outerCW = ring(80);
    const holeCCW = [ring(30, 25, 25)[0], ring(30, 25, 25)[3], ring(30, 25, 25)[2], ring(30, 25, 25)[1]];
    const islandCW = ring(10, 35, 35);
    const m = computeLayerTopologyMetrics(
      docOf([subpath(outerCW, true), subpath(holeCCW, true), subpath(islandCW, true)]),
      0
    );
    expect(m.holeSubpathCount).toBe(1);
    expect(m.internalIslandCount).toBe(1);
    expect(m.maxNestingDepth).toBe(2);
  });
});

describe('TASK 008.2: строгий containment (пересечения и касания)', () => {
  const ring = (size: number, ox = 0, oy = 0): ReturnType<typeof anchor>[] => [
    anchorWith(ox, oy),
    anchorWith(ox + size, oy),
    anchorWith(ox + size, oy + size),
    anchorWith(ox, oy + size),
  ];

  it('1. Полностью вложенный контур — hole', () => {
    const m = computeLayerTopologyMetrics(
      docOf([subpath(ring(100), true), subpath(ring(30, 35, 35), true)]),
      0
    );
    expect(m.holeSubpathCount).toBe(1);
    expect(m.externalContourCount).toBe(1);
    expect(m.internalIslandCount).toBe(0);
    expect(m.nestedSubpathCount).toBe(1);
    expect(m.maxNestingDepth).toBe(1);
  });

  it('2. Три уровня: external → hole → island', () => {
    const m = computeLayerTopologyMetrics(
      docOf([
        subpath(ring(100), true),
        subpath(ring(60, 20, 20), true),
        subpath(ring(20, 40, 40), true),
      ]),
      0
    );
    expect(m.externalContourCount).toBe(1);
    expect(m.holeSubpathCount).toBe(1);
    expect(m.internalIslandCount).toBe(1);
    expect(m.nestedSubpathCount).toBe(2);
    expect(m.maxNestingDepth).toBe(2);
  });

  it('3. Пересекающийся контур с первой точкой внутри родителя — НЕ hole', () => {
    // Ребёнок (50,50)-(150,150): первая точка (50,50) внутри родителя
    // (0,0)-(100,100), но контур пересекает его границу.
    const m = computeLayerTopologyMetrics(
      docOf([subpath(ring(100), true), subpath(ring(100, 50, 50), true)]),
      0
    );
    expect(m.holeSubpathCount).toBe(0);
    expect(m.externalContourCount).toBe(2);
    expect(m.internalIslandCount).toBe(0);
    expect(m.nestedSubpathCount).toBe(0);
    expect(m.maxNestingDepth).toBe(0);
  });

  it('4. Пересекающийся контур с первой точкой снаружи — НЕ hole', () => {
    // Ребёнок (-50,-50)-(50,50): первая точка (-50,-50) вне родителя,
    // половина контура внутри — частичное пересечение.
    const m = computeLayerTopologyMetrics(
      docOf([subpath(ring(100), true), subpath(ring(100, -50, -50), true)]),
      0
    );
    expect(m.holeSubpathCount).toBe(0);
    expect(m.externalContourCount).toBe(2);
    expect(m.internalIslandCount).toBe(0);
    expect(m.nestedSubpathCount).toBe(0);
    expect(m.maxNestingDepth).toBe(0);
  });

  it('5. Касание границы родителя — не строгое вложение', () => {
    // Ребёнок (0,20)-(50,80): вершины (0,20) и (0,80) лежат на левой
    // границе родителя (0,0)-(100,100) — касание, не вложение.
    const touching = [
      anchorWith(0, 20),
      anchorWith(50, 20),
      anchorWith(50, 80),
      anchorWith(0, 80),
    ];
    const m = computeLayerTopologyMetrics(
      docOf([subpath(ring(100), true), subpath(touching, true)]),
      0
    );
    expect(m.holeSubpathCount).toBe(0);
    expect(m.externalContourCount).toBe(2);
    expect(m.nestedSubpathCount).toBe(0);
    expect(m.maxNestingDepth).toBe(0);
  });

  it('6. Все вершины внутри, но рёбра пересекают границу невыпуклого родителя — НЕ вложение', () => {
    // Родитель — C-образная фигура, вырез справа: (30,30)-(100,70) вне полигона.
    const cShape: ReturnType<typeof anchor>[] = [
      anchorWith(0, 0),
      anchorWith(100, 0),
      anchorWith(100, 30),
      anchorWith(30, 30),
      anchorWith(30, 70),
      anchorWith(100, 70),
      anchorWith(100, 100),
      anchorWith(0, 100),
    ];
    // Ребёнок — прямоугольник (10,10)-(80,90): все 4 вершины строго
    // внутри C (левое ребро и верхний/нижний выступы), но правая грань
    // x=80 проходит через вырез и пересекает границу дважды.
    const child = [
      anchorWith(10, 10),
      anchorWith(80, 10),
      anchorWith(80, 90),
      anchorWith(10, 90),
    ];
    const m = computeLayerTopologyMetrics(
      docOf([subpath(cShape, true), subpath(child, true)]),
      0
    );
    expect(m.holeSubpathCount).toBe(0);
    expect(m.externalContourCount).toBe(2);
    expect(m.internalIslandCount).toBe(0);
    expect(m.nestedSubpathCount).toBe(0);
    expect(m.maxNestingDepth).toBe(0);
  });

  it('7. Два независимых непересекающихся контура — два external', () => {
    const m = computeLayerTopologyMetrics(
      docOf([subpath(ring(40), true), subpath(ring(40, 60, 60), true)]),
      0
    );
    expect(m.externalContourCount).toBe(2);
    expect(m.holeSubpathCount).toBe(0);
    expect(m.internalIslandCount).toBe(0);
    expect(m.nestedSubpathCount).toBe(0);
    expect(m.maxNestingDepth).toBe(0);
  });

  it('8. Несколько корректно вложенных отверстий — правильные счётчики', () => {
    const m = computeLayerTopologyMetrics(
      docOf([
        subpath(ring(120), true),
        subpath(ring(20, 10, 10), true),
        subpath(ring(20, 90, 10), true),
        subpath(ring(20, 10, 90), true),
        subpath(ring(20, 90, 90), true),
      ]),
      0
    );
    expect(m.holeSubpathCount).toBe(4);
    expect(m.externalContourCount).toBe(1);
    expect(m.internalIslandCount).toBe(0);
    expect(m.nestedSubpathCount).toBe(4);
    expect(m.maxNestingDepth).toBe(1);
  });

  it('9. Обратное направление обхода не меняет классификацию', () => {
    const outerCW = ring(100);
    const outerCCW = [outerCW[0], outerCW[3], outerCW[2], outerCW[1]];
    const holeCW = ring(40, 30, 30);
    const holeCCW = [holeCW[0], holeCW[3], holeCW[2], holeCW[1]];

    const forward = computeLayerTopologyMetrics(
      docOf([subpath(outerCW, true), subpath(holeCW, true)]),
      0
    );
    const reversed = computeLayerTopologyMetrics(
      docOf([subpath(outerCCW, true), subpath(holeCCW, true)]),
      0
    );
    const mixed = computeLayerTopologyMetrics(
      docOf([subpath(outerCCW, true), subpath(holeCW, true)]),
      0
    );

    for (const m of [forward, reversed, mixed]) {
      expect(m.holeSubpathCount).toBe(1);
      expect(m.externalContourCount).toBe(1);
      expect(m.internalIslandCount).toBe(0);
      expect(m.nestedSubpathCount).toBe(1);
      expect(m.maxNestingDepth).toBe(1);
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
