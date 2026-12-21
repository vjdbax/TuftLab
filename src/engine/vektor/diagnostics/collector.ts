/**
 * Коллектор диагностических метрик векторизации (TASK 008).
 *
 * Создаётся только явным вызовом `createVectorizationDiagnostics()` и
 * передаётся в `runVektorTrace({ diagnostics })`. Без него pipeline не
 * выполняет ни одного диагностического действия.
 *
 * Расходы при выключенной диагностике — одна проверка `undefined` на
 * каждый вызов `pushStage`/`recordImage` и т.п. При включённой —
 * инкрементальные счётчики, exclusive-тайминг стадий и (опционально)
 * захват промежуточных изображений.
 */
import type {
  DiagnosticImage,
  DiagnosticImageName,
  DiagnosticsCounts,
  DiagnosticsFinalizeContext,
  RawBoundaryChain,
  VectorizationDiagnostics,
  VectorizationDiagnosticsOptions,
  VectorizationDiagnosticsSink,
  VectorizationReport,
  VectorizationStage,
  VectorizationStageTimings,
} from './types';
import {
  buildBezierImage,
  buildComponentsImage,
  buildLayerCompositionImage,
  buildLabelMapImage,
  buildQuantizedImage,
  buildStrokesImage,
} from './images';
import {
  buildDetailMetrics,
  computeColorMetrics,
  computeConsistencyMetrics,
  computeDocumentMetrics,
  computeLayerTopologyMetrics,
  labelColorComponents,
  validateFinalizeContext,
} from './metrics';

const ZERO_STAGE = (): VectorizationStageTimings => ({
  inputPrep: 0,
  highDetailAnalysis: 0,
  downsample: 0,
  preprocess: 0,
  colorCountEstimation: 0,
  quantization: 0,
  thinDetailExtraction: 0,
  smallComponentProcessing: 0,
  contourExtraction: 0,
  bezierFit: 0,
  documentAssembly: 0,
  total: 0,
});

interface StageEntry {
  stage: VectorizationStage;
  t0: number;
}

class VectorizationDiagnosticsCollector implements VectorizationDiagnostics {
  readonly captureImages: boolean;
  private readonly now: () => number;
  private readonly timings: VectorizationStageTimings = ZERO_STAGE();
  private readonly stack: StageEntry[] = [];
  private readonly counts: DiagnosticsCounts = {};
  private readonly collectedImages: DiagnosticImage[] = [];
  private rawChains: RawBoundaryChain[] = [];
  private rawChainCount = 0;
  private rawChainPoints = 0;
  private thinStrokes: { anchors: { x: number; y: number }[] }[] = [];
  private runStartedAt: number | null = null;
  private runTotalMs = 0;
  private finishedReport: VectorizationReport | null = null;

  constructor(options?: VectorizationDiagnosticsOptions) {
    this.captureImages = options?.captureImages ?? false;
    this.now =
      options?.now ??
      (typeof performance !== 'undefined' && typeof performance.now === 'function'
        ? () => performance.now()
        : () => Date.now());
  }

  /* ---------------- sink API ---------------- */

  pushStage(stage: VectorizationStage): void {
    const t = this.now();
    const top = this.stack[this.stack.length - 1];
    if (top) this.timings[top.stage] += t - top.t0;
    this.stack.push({ stage, t0: t });
  }

  popStage(): void {
    const t = this.now();
    const entry = this.stack.pop();
    if (!entry) return;
    this.timings[entry.stage] += t - entry.t0;
    const top = this.stack[this.stack.length - 1];
    if (top) top.t0 = t;
  }

  addCount(key: keyof DiagnosticsCounts, delta: number): void {
    this.counts[key] = (this.counts[key] ?? 0) + delta;
  }

  recordImage(image: DiagnosticImage): void {
    if (!this.captureImages) return;
    this.collectedImages.push(image);
  }

  recordRawChains(chains: RawBoundaryChain[]): void {
    /* Счётчики — всегда (это метрики), геометрия — только при captureImages. */
    this.rawChainCount = chains.length;
    let points = 0;
    for (const chain of chains) points += chain.points.length;
    this.rawChainPoints = points;
    if (!this.captureImages) return;
    this.rawChains = chains;
  }

  recordThinStrokes(
    strokes: { anchors: { x: number; y: number }[] }[],
    _strokeWidths?: number[]
  ): void {
    if (!this.captureImages) return;
    this.thinStrokes = strokes;
  }

  /* ---------------- run timing ---------------- */

  beginRun(): void {
    this.runStartedAt = this.now();
  }

  endRun(): void {
    if (this.runStartedAt === null) return;
    this.runTotalMs = this.now() - this.runStartedAt;
    this.runStartedAt = null;
  }

  /* ---------------- finalize ---------------- */

  get report(): VectorizationReport | null {
    return this.finishedReport;
  }

  get images(): DiagnosticImage[] {
    return this.collectedImages;
  }

  complete(context: DiagnosticsFinalizeContext): VectorizationReport {
    const invalid = validateFinalizeContext(context);
    if (invalid) {
      throw new Error(`vectorization diagnostics: ${invalid}`);
    }

    const { input, colorMap, palette, vectorDoc, contourVectorDoc, quantized } = context;

    /* Связные компоненты рабочего растра (один проход; id нужны и для
       метрики маленьких островков, и — при captureImages — для визуализации). */
    const labeled = labelColorComponents(colorMap, input.width, input.height, palette.length, true);

    const colors = computeColorMetrics(context, labeled);
    const vectorDocMetrics = computeDocumentMetrics(vectorDoc);
    const contourDocMetrics = computeDocumentMetrics(contourVectorDoc);
    const layers = computeLayerTopologyMetrics(vectorDoc, labeled.total);
    const consistency = computeConsistencyMetrics(context);

    const details = buildDetailMetrics(
      this.counts,
      this.rawChainCount,
      this.rawChainPoints
    );

    /* Производные диагностические изображения (только при captureImages). */
    if (this.captureImages) {
      this.collectedImages.push(
        buildQuantizedImage(quantized.labels, quantized.palette, context.prep.width, context.prep.height),
        buildLabelMapImage(quantized.labels, context.prep.width, context.prep.height)
      );
      if (labeled.ids) {
        this.collectedImages.push(
          buildComponentsImage(colorMap, labeled.ids, input.width, input.height)
        );
      }
      if (this.rawChains.length > 0) {
        this.collectedImages.push(
          buildStrokesImage(
            'rawContours',
            context.prep.width,
            context.prep.height,
            this.rawChains.map((chain) => ({
              points: chain.points,
              closed: chain.closed,
              color: { r: 20, g: 120, b: 220 },
              thickness: 1,
            }))
          )
        );
      }
      if (this.thinStrokes.length > 0) {
        this.collectedImages.push(
          buildStrokesImage(
            'thinDetails',
            context.prep.width,
            context.prep.height,
            this.thinStrokes.map((stroke) => ({
              points: stroke.anchors,
              closed: false,
              color: { r: 220, g: 40, b: 40 },
              thickness: 2,
            }))
          )
        );
      }
      this.collectedImages.push(
        buildBezierImage(vectorDoc, input.width, input.height),
        buildLayerCompositionImage(vectorDoc, input.width, input.height)
      );
    }

    /* Освобождаем ссылки на сырые промежуточные данные (нет утечек). */
    this.rawChains = [];
    this.thinStrokes = [];

    const timings: VectorizationStageTimings = { ...this.timings, total: this.runTotalMs };

    const report: VectorizationReport = {
      timings,
      totalMs: this.runTotalMs,
      raster: {
        inputWidth: input.width,
        inputHeight: input.height,
        traceWidth: context.trace.width,
        traceHeight: context.trace.height,
        prepWidth: context.prep.width,
        prepHeight: context.prep.height,
        supersampleFactor: context.prep.scaleFactor,
        requestedColorCount: context.colorCount.requested,
        actualColorCount: context.colorCount.actual,
        autoColorCount: context.colorCount.auto,
        rugPixels: (() => {
          let n = 0;
          for (let i = 0; i < context.rugMask.length; i++) {
            if (context.rugMask[i] === 1) n++;
          }
          return n;
        })(),
      },
      details,
      colors,
      vectorDoc: vectorDocMetrics,
      contourDoc: contourDocMetrics,
      layers,
      consistency,
      imageNames: this.collectedImages.map((img) => img.name),
    };

    this.finishedReport = report;
    return report;
  }
}

/** Создаёт коллектор диагностики. Вызывается только явно вызывающим кодом. */
export function createVectorizationDiagnostics(
  options?: VectorizationDiagnosticsOptions
): VectorizationDiagnostics {
  return new VectorizationDiagnosticsCollector(options);
}

/** Тип-помощник: объект, пригодный как sink внутри pipeline. */
export type DiagnosticsSink = VectorizationDiagnosticsSink;

export type { DiagnosticImageName };
