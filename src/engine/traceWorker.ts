/**
 * Фоновый Web Worker трассировки VektorLab (подключается из traceWorkerClient).
 *
 * В основном потоке остаётся только постановка задачи и приём результата:
 * тяжёлые проходы — трассировка `runVektorTrace`, автослияние палитры по ΔE
 * и анализ сложности `analyzeComplexity` — выполняются здесь, поэтому UI не
 * замирает ни при загрузке эскиза, ни при клике «Волшебной палочкой», ни при
 * движении ползунков.
 *
 * Файл экспортирует чистую `executeTraceWorkerRequest`, которую вызывает и
 * сам воркер, и клиент как запасной путь, если построить Worker не удалось.
 * Поэтому в модуле нет побочных эффектов при импортировании в основной поток.
 */
import type {
  ComplexityReport,
  ContourPath,
  PaletteColor,
  VektorTraceSettings,
} from '../types';
import type { BoundingBox } from './imageMask';
import type { PaletteMetrics } from './colorAnalysis';
import type { VectorDocument } from './vektor/types';
import { runVektorTrace } from './vektorBridge';
import { mergeSimilarColors } from './colorAnalysis';
import { analyzeComplexity } from './contoursAndComplexity';

/** Задание трассировки: палитра, карта цветов, слои и контуры. */
export interface TraceJobRequest {
  type: 'trace';
  /** Порядковый номер запроса: устаревшие ответы отбрасываются клиентом. */
  requestId: number;
  imageData: ImageData;
  rugMask: Uint8Array;
  widthCm: number;
  heightCm: number;
  boundingBox: BoundingBox | null;
  settings: VektorTraceSettings;
  /** Фактическое число цветов (ползунок «Количество цветов»). */
  colorCount: number;
  /** Порог автослияния похожих оттенков ΔE. */
  mergeThreshold: number;
  /** Метрики для пересчёта долей и площадей после слияния. */
  baseMetrics: PaletteMetrics;
}

/** Задание анализа сложности по уже готовой карте цветов. */
export interface ComplexityJobRequest {
  type: 'complexity';
  requestId: number;
  colorMap: Int16Array;
  rugMask: Uint8Array;
  width: number;
  height: number;
  widthCm: number;
  heightCm: number;
  boundingBox: BoundingBox | null;
  paletteColorCount: number;
  totalContourMeters: number;
  gunWidthMm: number;
  minIslandAreaMm2: number;
}

export type TraceWorkerRequest = TraceJobRequest | ComplexityJobRequest;

/** Результат трассировки (палитра уже слита по ΔE). */
export interface TraceJobResult {
  palette: PaletteColor[];
  colorMap: Int16Array;
  vectorDoc: VectorDocument;
  /** Единый контурный документ: одна Безье-цепь на границу двух цветов. */
  contourVectorDoc: VectorDocument;
  contours: ContourPath[];
}

export type TraceWorkerResponse =
  | { type: 'trace'; requestId: number; ok: true; result: TraceJobResult }
  | { type: 'trace'; requestId: number; ok: false; error: string }
  | { type: 'complexity'; requestId: number; ok: true; report: ComplexityReport }
  | { type: 'complexity'; requestId: number; ok: false; error: string };

/** Сообщение об ошибке одной строкой (без стека в UI). */
function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Максимальная длинная сторона растра для анализа сложности. */
export const COMPLEXITY_MAX_DIM = 480;

/** Растр анализа сложности после возможного уменьшения. */
export interface DownscaledRaster {
  colorMap: Int16Array;
  rugMask: Uint8Array;
  width: number;
  height: number;
  boundingBox: BoundingBox | null;
}

/**
 * Уменьшает карту цветов и маску ковра до {@link COMPLEXITY_MAX_DIM} px по
 * длинной стороне. Метки пикселей выбираются по большинству блока, маска
 * ковра — по покрытию не меньше половины блока, а `boundingBox`
 * масштабируется пропорционально: физический масштаб (мм/px) пересчитывается
 * автоматически через `widthCm`/`heightCm`, поэтому площади и пороги в мм²
 * и мм остаются верными.
 *
 * Возвращает `null`, если уменьшение не требуется (растр уже мал или размеры
 * некорректны).
 */
export function downscaleForComplexity(request: ComplexityJobRequest): DownscaledRaster | null {
  const { width, height, colorMap, rugMask } = request;
  const total = width * height;
  if (total <= 0 || colorMap.length !== total || rugMask.length !== total) return null;
  if (width <= COMPLEXITY_MAX_DIM && height <= COMPLEXITY_MAX_DIM) return null;

  const scale = Math.min(COMPLEXITY_MAX_DIM / width, COMPLEXITY_MAX_DIM / height, 1);
  const smallW = Math.max(1, Math.min(COMPLEXITY_MAX_DIM, Math.round(width * scale)));
  const smallH = Math.max(1, Math.min(COMPLEXITY_MAX_DIM, Math.round(height * scale)));
  if (smallW === width && smallH === height) return null;

  /* --- Карта цветов: метка по большинству блока --- */
  let maxLabel = -1;
  for (let i = 0; i < colorMap.length; i++) {
    if (colorMap[i] > maxLabel) maxLabel = colorMap[i];
  }
  const tally = new Int32Array(maxLabel + 2); // индекс = метка + 1 (−1 → 0)
  const touched: number[] = [];
  const smallColorMap = new Int16Array(smallW * smallH);

  /* --- Маска ковра: блок закрыт, если он покрыт наполовину --- */
  const smallMask = new Uint8Array(smallW * smallH);

  for (let y = 0; y < smallH; y++) {
    const y0 = Math.floor((y * height) / smallH);
    const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * height) / smallH));
    for (let x = 0; x < smallW; x++) {
      const x0 = Math.floor((x * width) / smallW);
      const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * width) / smallW));

      let bestLabel = -1;
      let bestCount = 0;
      let covered = 0;
      let blockTotal = 0;
      touched.length = 0;

      for (let sy = y0; sy < y1; sy++) {
        const row = sy * width;
        for (let sx = x0; sx < x1; sx++) {
          const index = row + sx;
          blockTotal += 1;
          if (rugMask[index] === 1) covered += 1;

          const slot = colorMap[index] + 1;
          const count = tally[slot] + 1;
          tally[slot] = count;
          if (count === 1) touched.push(slot);
          if (count > bestCount) {
            bestCount = count;
            bestLabel = slot - 1;
          }
        }
      }
      for (const slot of touched) tally[slot] = 0;

      const out = y * smallW + x;
      smallColorMap[out] = bestLabel;
      smallMask[out] = covered * 2 >= blockTotal ? 1 : 0;
    }
  }

  /* --- Габариты ковра пропорционально уменьшенному растр 1000×1000 --- */
  const box = request.boundingBox;
  const boundingBox: BoundingBox | null = box
    ? {
        x: (box.x * smallW) / width,
        y: (box.y * smallH) / height,
        width: (box.width * smallW) / width,
        height: (box.height * smallH) / height,
      }
    : null;

  return { colorMap: smallColorMap, rugMask: smallMask, width: smallW, height: smallH, boundingBox };
}

/**
 * Растягивает маску анализа сложности обратно к размерам рабочего изображения
 * (ближайший сосед): один пиксель уменьшенного растра покрывает блок пикселей
 * полного, поэтому тонкие линии и мелкие островки не исчезают.
 */
export function upscaleMask(
  mask: Uint8Array,
  smallW: number,
  smallH: number,
  width: number,
  height: number,
): Uint8Array {
  if (smallW === width && smallH === height) return mask;
  const out = new Uint8Array(width * height);
  if (smallW <= 0 || smallH <= 0) return out;
  for (let y = 0; y < height; y++) {
    const sy = Math.min(smallH - 1, Math.floor(((y + 0.5) * smallH) / height));
    const srcRow = sy * smallW;
    const dstRow = y * width;
    for (let x = 0; x < width; x++) {
      const sx = Math.min(smallW - 1, Math.floor(((x + 0.5) * smallW) / width));
      out[dstRow + x] = mask[srcRow + sx];
    }
  }
  return out;
}

/**
 * Выполняет одно задание воркера. Чистая функция: работает и внутри
 * Worker, и в основном потоке (запасной путь при недоступности Worker).
 *
 * Анализ сложности считается в координатах рабочего изображения: маски
 * тонких линий и мелких деталей обязаны совпадать с пикселями холста,
 * а сам проход уходит в фон — основной поток он не блокирует. Чтобы проход
 * укладывался в десятки миллисекунд, тяжёлые морфологические операции
 * выполняются на уменьшенном растре, а маски возвращаются в полный размер.
 */
export function executeTraceWorkerRequest(request: TraceWorkerRequest): TraceWorkerResponse {
  try {
    if (request.type === 'trace') {
      const trace = runVektorTrace({
        imageData: request.imageData,
        rugMask: request.rugMask,
        widthCm: request.widthCm,
        heightCm: request.heightCm,
        boundingBox: request.boundingBox,
        settings: { ...request.settings, colorCount: request.colorCount },
      });
      const merged = mergeSimilarColors(
        trace.palette,
        trace.colorMap,
        request.mergeThreshold,
        request.baseMetrics,
      );
      return {
        type: 'trace',
        requestId: request.requestId,
        ok: true,
        result: {
          palette: merged.palette,
          colorMap: merged.colorMap,
          vectorDoc: trace.vectorDoc,
          contourVectorDoc: trace.contourVectorDoc,
          contours: trace.contours,
        },
      };
    }

    const scaled = downscaleForComplexity(request);
    const raster: DownscaledRaster = scaled ?? {
      colorMap: request.colorMap,
      rugMask: request.rugMask,
      width: request.width,
      height: request.height,
      boundingBox: request.boundingBox,
    };

    const report = analyzeComplexity({
      colorMap: raster.colorMap,
      rugMask: raster.rugMask,
      width: raster.width,
      height: raster.height,
      widthCm: request.widthCm,
      heightCm: request.heightCm,
      boundingBox: raster.boundingBox,
      paletteColorCount: request.paletteColorCount,
      totalContourMeters: request.totalContourMeters,
      gunWidthMm: request.gunWidthMm,
      minIslandAreaMm2: request.minIslandAreaMm2,
    });

    if (!scaled) {
      return { type: 'complexity', requestId: request.requestId, ok: true, report };
    }

    // Маски должны совпасть с пикселями холста (canvasRender проверяет длину).
    const fullReport: ComplexityReport = {
      ...report,
      smallIslandMask: upscaleMask(
        report.smallIslandMask,
        scaled.width,
        scaled.height,
        request.width,
        request.height,
      ),
      thinLineMask: upscaleMask(
        report.thinLineMask,
        scaled.width,
        scaled.height,
        request.width,
        request.height,
      ),
    };
    return { type: 'complexity', requestId: request.requestId, ok: true, report: fullReport };
  } catch (error) {
    if (request.type === 'trace') {
      return {
        type: 'trace',
        requestId: request.requestId,
        ok: false,
        error: errorMessage(error),
      };
    }
    return {
      type: 'complexity',
      requestId: request.requestId,
      ok: false,
      error: errorMessage(error),
    };
  }
}

/* ------------------------------------------------------------------ */
/*  Подключение обработчика (только внутри Worker)                     */
/* ------------------------------------------------------------------ */

/** Минимальный интерфейс рабочей области воркера (DOM-тип Worker недоступен). */
interface WorkerScopeLike {
  postMessage(message: TraceWorkerResponse): void;
  onmessage: ((event: MessageEvent<TraceWorkerRequest>) => void) | null;
}

/* `importScripts` существует только в области видимости воркера: так модуль
   остаётся безопасным при импорте в основной поток (запасной путь клиента). */
const isWorkerScope = typeof (globalThis as { importScripts?: unknown }).importScripts === 'function';

if (isWorkerScope) {
  const scope = globalThis as unknown as WorkerScopeLike;
  scope.onmessage = (event: MessageEvent<TraceWorkerRequest>): void => {
    scope.postMessage(executeTraceWorkerRequest(event.data));
  };
}
