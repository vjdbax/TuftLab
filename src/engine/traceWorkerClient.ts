/**
 * Клиент воркера трассировки: ставит задания в очередь, выполняет не более
 * одной задачи за раз и отбрасывает устаревшие.
 *
 * Гарантии:
 *  - одновременно выполняется только одно задание, поэтому быстрое движение
 *    ползунков не раздувает очередь тяжёлых трассировок;
 *  - новая трассировка делает устаревшими все отложенные задания (трассировку
 *    и анализ сложности по старой карте цветов) — они завершаются со
 *    статусом `stale` и не выполняются;
 *  - если построить Worker не удалось (запасной путь), задания выполняются
 *    динамически импортируемым модулем в основном потоке — приложение
 *    остаётся работоспособным в любом окружении.
 *
 * Модуль не зависит от React и от журнала отладки: события отдаются через
 * колбэк `onLog`, который уже пишет их в `src/store/debugLog.ts`.
 */
import type { ComplexityReport, VektorTraceSettings } from '../types';
import type { BoundingBox } from './imageMask';
import type { PaletteMetrics } from './colorAnalysis';
import type {
  ComplexityJobRequest,
  TraceJobRequest,
  TraceJobResult,
  TraceWorkerRequest,
  TraceWorkerResponse,
} from './traceWorker';

/** Режим выполнения заданий: настоящий Web Worker или основной поток. */
export type WorkerMode = 'worker' | 'inline';

/** Уровень события журнала (структура совпадает с DebugLevel). */
export type TraceClientLogLevel = 'info' | 'warn' | 'error';

/** Событие клиента воркера для журнала отладки. */
export interface TraceClientLogEntry {
  source: 'worker' | 'trace';
  level: TraceClientLogLevel;
  message: string;
  durationMs?: number;
}

/** Настройки клиента. */
export interface TraceWorkerClientOptions {
  /** Вызывается при смене состояния «идёт обработка». */
  onBusyChange?: (busy: boolean) => void;
  /** Вызывается при старте, завершении, отмене или ошибке задания. */
  onLog?: (entry: TraceClientLogEntry) => void;
  /** Вызывается при переходе на запасной путь (основной поток). */
  onModeChange?: (mode: WorkerMode) => void;
}

/** Входные данные задания трассировки. */
export interface TraceJobInput {
  imageData: ImageData;
  rugMask: Uint8Array;
  widthCm: number;
  heightCm: number;
  boundingBox: BoundingBox | null;
  settings: VektorTraceSettings;
  colorCount: number;
  mergeThreshold: number;
  baseMetrics: PaletteMetrics;
}

/** Входные данные задания анализа сложности. */
export interface ComplexityJobInput {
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

/** Итог задания: результат, признак устаревания или ошибка. */
export type JobOutcome<T> =
  | { status: 'ok'; requestId: number; value: T }
  | { status: 'stale'; requestId: number }
  | { status: 'error'; requestId: number; error: string };

/** Задание в очереди клиента. */
interface PendingJob {
  request: TraceWorkerRequest;
  resolve: (outcome: JobOutcome<unknown>) => void;
}

/** Русское имя задания для журнала. */
function jobLabel(type: TraceWorkerRequest['type']): string {
  return type === 'trace' ? 'трассировка' : 'анализ сложности';
}

export class TraceWorkerClient {
  private worker: Worker | null = null;
  private readonly queue: PendingJob[] = [];
  private current: PendingJob | null = null;
  private readonly onBusyChange: ((busy: boolean) => void) | null;
  private readonly onLog: ((entry: TraceClientLogEntry) => void) | null;
  private readonly onModeChange: ((mode: WorkerMode) => void) | null;
  private lastRequestId = 0;
  private busy = false;
  private inline = false;
  private disposed = false;
  /** Момент старта текущего задания — для длительности в журнале. */
  private startedAt = 0;

  constructor(options: TraceWorkerClientOptions = {}) {
    this.onBusyChange = options.onBusyChange ?? null;
    this.onLog = options.onLog ?? null;
    this.onModeChange = options.onModeChange ?? null;
    this.worker = this.createWorker();
  }

  /** Режим выполнения: Web Worker или запасной основной поток. */
  get mode(): WorkerMode {
    return this.inline || this.worker === null ? 'inline' : 'worker';
  }

  /** Ставит трассировку в очередь; более старые задания отбрасываются. */
  requestTrace(input: TraceJobInput): Promise<JobOutcome<TraceJobResult>> {
    const request: TraceJobRequest = {
      type: 'trace',
      requestId: ++this.lastRequestId,
      ...input,
    };
    return this.submit(request) as Promise<JobOutcome<TraceJobResult>>;
  }

  /** Ставит анализ сложности в очередь (замещает не начатый анализ). */
  requestComplexity(input: ComplexityJobInput): Promise<JobOutcome<ComplexityReport>> {
    const request: ComplexityJobRequest = {
      type: 'complexity',
      requestId: ++this.lastRequestId,
      ...input,
    };
    return this.submit(request) as Promise<JobOutcome<ComplexityReport>>;
  }

  /** Останавливает воркер и помечает все незавершённые задания устаревшими. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    const pending: PendingJob[] = [];
    if (this.current) pending.push(this.current);
    pending.push(...this.queue.splice(0));
    this.current = null;
    for (const job of pending) {
      this.log('worker', 'info', `${jobLabel(job.request.type)} #${job.request.requestId}: отменена (воркер остановлен)`);
      job.resolve({ status: 'stale', requestId: job.request.requestId });
    }
    this.busy = false;
    this.log('worker', 'info', 'Воркер остановлен');
  }

  /* ---- Внутренняя механика ---- */

  private log(
    source: TraceClientLogEntry['source'],
    level: TraceClientLogLevel,
    message: string,
    durationMs?: number,
  ): void {
    if (!this.onLog) return;
    this.onLog(
      durationMs === undefined ? { source, level, message } : { source, level, message, durationMs },
    );
  }

  private createWorker(): Worker | null {
    try {
      const worker = new Worker(new URL('./traceWorker.ts', import.meta.url), {
        type: 'module',
      });
      worker.onmessage = (event: MessageEvent<TraceWorkerResponse>): void => {
        this.handleResponse(event.data);
      };
      // Скрипт воркера не загрузился или упал: переходим на последовательный
      // запуск в основном потоке, чтобы приложение не осталось без палитры.
      worker.onerror = (): void => this.handleWorkerFailure();
      return worker;
    } catch {
      this.inline = true;
      this.log('worker', 'warn', 'Web Worker недоступен — расчёт идёт в основном потоке');
      this.onModeChange?.('inline');
      return null;
    }
  }

  private submit(request: TraceWorkerRequest): Promise<JobOutcome<unknown>> {
    if (this.disposed) {
      return Promise.resolve({ status: 'stale', requestId: request.requestId });
    }
    const label = jobLabel(request.type);
    return new Promise((resolve) => {
      if (request.type === 'trace') {
        // Свежая трассировка обесценивает всё отложенное: и старую
        // трассировку, и анализ сложности по устаревшей карте цветов.
        for (const dropped of this.queue.splice(0)) {
          this.log(
            'trace',
            'info',
            `${jobLabel(dropped.request.type)} #${dropped.request.requestId}: отменена (устарела)`,
          );
          dropped.resolve({ status: 'stale', requestId: dropped.request.requestId });
        }
      } else {
        const index = this.queue.findIndex((job) => job.request.type === 'complexity');
        if (index >= 0) {
          const dropped = this.queue.splice(index, 1)[0];
          this.log(
            'trace',
            'info',
            `анализ сложности #${dropped.request.requestId}: отменена (устарела)`,
          );
          dropped.resolve({ status: 'stale', requestId: dropped.request.requestId });
        }
      }
      this.queue.push({ request, resolve });
      this.log('trace', 'info', `${label} #${request.requestId}: поставлена в очередь`);
      this.notify();
      this.pump();
    });
  }

  private pump(): void {
    if (this.disposed || this.current || this.queue.length === 0) return;
    const job = this.queue.shift();
    if (!job) return;
    this.current = job;
    this.startedAt = Date.now();
    this.log(
      'worker',
      'info',
      `${jobLabel(job.request.type)} #${job.request.requestId}: старт`,
    );
    this.notify();

    if (this.inline || !this.worker) {
      void this.runInline(job);
      return;
    }
    try {
      this.worker.postMessage(job.request);
    } catch {
      this.handleWorkerFailure();
    }
  }

  /** Запасной путь: выполняем задание модулем воркера в основном потоке. */
  private async runInline(job: PendingJob): Promise<void> {
    try {
      const { executeTraceWorkerRequest } = await import('./traceWorker');
      this.handleResponse(executeTraceWorkerRequest(job.request));
    } catch (error) {
      this.finish(job, {
        status: 'error',
        requestId: job.request.requestId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private handleWorkerFailure(): void {
    if (this.disposed || this.inline) return;
    this.inline = true;
    this.log('worker', 'warn', 'Воркер упал — расчёт продолжен в основном потоке');
    this.onModeChange?.('inline');
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    const job = this.current;
    if (job) {
      void this.runInline(job);
    } else {
      this.pump();
    }
  }

  private handleResponse(response: TraceWorkerResponse): void {
    const job = this.current;
    if (!job) return;
    if (job.request.type !== response.type || job.request.requestId !== response.requestId) {
      return; // чужой или устаревший ответ
    }
    if (response.ok) {
      this.finish(job, {
        status: 'ok',
        requestId: response.requestId,
        value: response.type === 'trace' ? response.result : response.report,
      });
      return;
    }
    this.finish(job, {
      status: 'error',
      requestId: response.requestId,
      error: response.error,
    });
  }

  private finish(job: PendingJob, outcome: JobOutcome<unknown>): void {
    if (this.current !== job) return;
    this.current = null;
    const durationMs = Date.now() - this.startedAt;
    const label = jobLabel(job.request.type);
    if (outcome.status === 'ok') {
      this.log('worker', 'info', `${label} #${job.request.requestId}: готово`, durationMs);
    } else if (outcome.status === 'error') {
      this.log(
        'worker',
        'error',
        `${label} #${job.request.requestId}: ошибка — ${outcome.error}`,
        durationMs,
      );
    } else {
      this.log('worker', 'info', `${label} #${job.request.requestId}: отменена`, durationMs);
    }
    job.resolve(outcome);
    this.notify();
    this.pump();
  }

  /** Индикатор «Обработка...»: есть выполняемое или отложенное задание. */
  private notify(): void {
    const next = this.current !== null || this.queue.length > 0;
    if (next === this.busy) return;
    this.busy = next;
    this.onBusyChange?.(next);
  }
}
