/**
 * Ядро воспроизводимого benchmark векторизации (TASK 008).
 *
 * Не зависит от файловой системы и Node API: раннер (scripts/) подаёт
 * уже загруженные изображения, среду и замер памяти. Ошибка одного
 * кейса не прерывает прогон остальных.
 *
 * Настройки фиксированы: `DEFAULT_TRACE_SETTINGS` берётся из presets
 * только на чтение; production presets и пользовательские настройки
 * не изменяются.
 */
import { runVektorTrace } from '../../vektorBridge';
import { DEFAULT_TRACE_SETTINGS } from '../presets';
import type { TraceSettings } from '../types';
import { createVectorizationDiagnostics } from './collector';
import type {
  DiagnosticImage,
  RasterImage,
  VectorizationReport,
  VectorizationStageTimings,
} from './types';

export interface BenchmarkCaseInput {
  /** Стабильный id (для отчёта и путей к изображениям). */
  id: string;
  label: string;
  category: string;
  image: RasterImage;
  /** Дополнительные настройки поверх фиксированного набора. */
  settings?: Partial<TraceSettings>;
  /**
   * Если задано — кейс заведомо невалиден (например, PNG не декодировался):
   * в отчёт попадает эта ошибка, трассировка не запускается, прогон не прерывается.
   */
  invalidImageError?: string;
}

export interface BenchmarkEnvironment {
  node: string | null;
  platform: string;
  arch: string;
}

export interface BenchmarkMemorySample {
  /** heapUsed после кейса, МБ. */
  heapUsedMb: number;
  /** Прирост heapUsed за время кейса, МБ (приблизительно, без forced GC). */
  heapUsedDeltaMb: number;
  rssMb: number;
}

export interface BenchmarkCaseResult {
  id: string;
  label: string;
  category: string;
  ok: boolean;
  /** Сообщение ошибки, если ok === false. */
  error?: string;
  inputSize: { width: number; height: number } | null;
  /** Физический размер макета, см (квадратные пиксели). */
  physicalSizeCm: { widthCm: number; heightCm: number } | null;
  /** Wall-clock чистого runVektorTrace, мс. */
  traceMs?: number;
  /** Изолированные времена стадий (мс). */
  stageTimings?: VectorizationStageTimings;
  /** Полный отчёт диагностики (без изображений). */
  report?: VectorizationReport;
  memory?: BenchmarkMemorySample;
}

export interface BenchmarkReport {
  /**
   * Версия формата: 2 — точные дубликаты + классификация вложенности
   * (TASK 008.1); 3 — строгий containment для hole/nesting-метрик
   * (TASK 008.2: пересечения и касания больше не считаются вложением).
   */
  version: 3;
  startedAtIso: string;
  durationMs: number;
  environment: BenchmarkEnvironment;
  /** Фиксированные настройки прогона (записаны в отчёт). */
  settings: TraceSettings;
  cases: BenchmarkCaseResult[];
}

export interface BenchmarkSuiteOptions {
  /** Захватывать промежуточные изображения (по умолчанию false). */
  captureImages?: boolean;
  /**
   * Вызывается с захваченными изображениями каждого кейса (при captureImages).
   * Раннер сохраняет их и отдаёт — буферы не копируются и не копятся в отчёте.
   */
  onImages?: (caseId: string, images: readonly DiagnosticImage[]) => void;
  environment?: BenchmarkEnvironment;
  startedAtIso?: string;
  /** Замер памяти; задаётся раннером (в браузере можно не передавать). */
  measureMemory?: () => { heapUsedMb: number; rssMb: number };
  now?: () => number;
}

/** Физическая ширина макета для benchmark, см. */
export const BENCHMARK_PHYSICAL_WIDTH_CM = 100;

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function detectEnvironment(): BenchmarkEnvironment {
  const proc = typeof process !== 'undefined' ? process : undefined;
  return {
    node: proc?.version ?? null,
    platform: proc?.platform ?? 'unknown',
    arch: proc?.arch ?? 'unknown',
  };
}

/** Приведение RasterImage к контракту ImageData (читаются только data/width/height). */
function asImageData(image: RasterImage): ImageData {
  return {
    data: image.data,
    width: image.width,
    height: image.height,
    colorSpace: 'srgb',
  } as unknown as ImageData;
}

function validateImage(image: RasterImage | undefined | null): void {
  if (!image) throw new Error('invalid image: missing raster');
  if (!Number.isInteger(image.width) || !Number.isInteger(image.height)) {
    throw new Error('invalid image: non-integer size');
  }
  if (image.width <= 0 || image.height <= 0) {
    throw new Error('invalid image: empty raster');
  }
  if (!image.data || image.data.length !== image.width * image.height * 4) {
    throw new Error(
      `invalid image: expected RGBA length ${image.width * image.height * 4}, got ${image.data ? image.data.length : 0}`
    );
  }
}

function runOneCase(
  testCase: BenchmarkCaseInput,
  settings: TraceSettings,
  options: BenchmarkSuiteOptions,
  now: () => number
): BenchmarkCaseResult {
  const base = {
    id: testCase.id,
    label: testCase.label,
    category: testCase.category,
  };
  if (testCase.invalidImageError) {
    return {
      ...base,
      ok: false,
      error: testCase.invalidImageError,
      inputSize: null,
      physicalSizeCm: null,
    };
  }
  try {
    validateImage(testCase.image);
    const { width, height } = testCase.image;
    const inputSize = { width, height };
    const heightCm = round2((BENCHMARK_PHYSICAL_WIDTH_CM * height) / width);
    const physicalSizeCm = { widthCm: BENCHMARK_PHYSICAL_WIDTH_CM, heightCm };

    const rugMask = new Uint8Array(width * height).fill(1);
    const mergedSettings: TraceSettings = { ...settings, ...testCase.settings };

    const memoryBefore = options.measureMemory?.();
    const diagnostics = createVectorizationDiagnostics({
      captureImages: options.captureImages,
    });

    const t0 = now();
    runVektorTrace({
      imageData: asImageData(testCase.image),
      rugMask,
      widthCm: BENCHMARK_PHYSICAL_WIDTH_CM,
      heightCm,
      boundingBox: { x: 0, y: 0, width, height },
      settings: mergedSettings,
      diagnostics,
    });
    const traceMs = now() - t0;

    const report = diagnostics.report;
    if (options.captureImages && options.onImages && diagnostics.images.length > 0) {
      options.onImages(testCase.id, diagnostics.images);
    }
    const memoryAfter = options.measureMemory?.();
    const memory: BenchmarkMemorySample | undefined = memoryAfter
      ? {
          heapUsedMb: round2(memoryAfter.heapUsedMb),
          heapUsedDeltaMb: round2(memoryAfter.heapUsedMb - (memoryBefore?.heapUsedMb ?? memoryAfter.heapUsedMb)),
          rssMb: round2(memoryAfter.rssMb),
        }
      : undefined;

    return {
      ...base,
      ok: true,
      inputSize,
      physicalSizeCm,
      traceMs: round2(traceMs),
      stageTimings: report?.timings,
      report: report ?? undefined,
      memory,
    };
  } catch (err) {
    const image = testCase.image;
    return {
      ...base,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      inputSize:
        image && Number.isInteger(image.width) && Number.isInteger(image.height)
          ? { width: image.width, height: image.height }
          : null,
      physicalSizeCm: null,
    };
  }
}

/**
 * Запускает все кейсы последовательно с фиксированными настройками.
 * Ошибка одного кейса записывается в отчёт и не прерывает прогон.
 */
export function runBenchmarkSuite(
  cases: readonly BenchmarkCaseInput[],
  options: BenchmarkSuiteOptions = {}
): BenchmarkReport {
  const now =
    options.now ??
    (typeof performance !== 'undefined' && typeof performance.now === 'function'
      ? () => performance.now()
      : () => Date.now());
  const startedAtIso = options.startedAtIso ?? new Date().toISOString();
  const suiteStart = now();
  const settings: TraceSettings = { ...DEFAULT_TRACE_SETTINGS };
  const results: BenchmarkCaseResult[] = [];

  for (const testCase of cases) {
    results.push(runOneCase(testCase, settings, options, now));
  }

  return {
    version: 3,
    startedAtIso,
    durationMs: round2(now() - suiteStart),
    environment: options.environment ?? detectEnvironment(),
    settings,
    cases: results,
  };
}

/**
 * Структурная часть результата кейса — без временных показателей.
 * Используется для проверки воспроизводимости (одинаковые входы →
 * одинаковые структурные метрики).
 */
export function structuralSignature(
  result: BenchmarkCaseResult
): Record<string, unknown> {
  const report = result.report;
  return {
    id: result.id,
    ok: result.ok,
    error: result.error ?? null,
    inputSize: result.inputSize,
    physicalSizeCm: result.physicalSizeCm,
    raster: report?.raster ?? null,
    details: report?.details ?? null,
    colors: report?.colors ?? null,
    vectorDoc: report?.vectorDoc ?? null,
    contourDoc: report?.contourDoc ?? null,
    layers: report?.layers ?? null,
    consistency: report?.consistency ?? null,
  };
}
