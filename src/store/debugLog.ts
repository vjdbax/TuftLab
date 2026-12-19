/**
 * Встроенный журнал отладки (кольцевой буфер последних событий).
 *
 * Модуль намеренно без React и без обращения к DOM кроме установки
 * глобальных обработчиков ошибок: им может пользоваться и движок (через
 * колбэк), и интерфейс. Хранятся только последние {@link DEBUG_LOG_CAPACITY}
 * событий, поэтому память ограничена даже при многочасовой сессии.
 */

/** Уровень важности события. */
export type DebugLevel = 'info' | 'warn' | 'error';

/** Источник события: воркер, трассировка, инструменты холста, интерфейс. */
export type DebugSource = 'worker' | 'trace' | 'tool' | 'ui';

/** Одно событие журнала отладки. */
export interface DebugEvent {
  /** Порядковый номер события (растёт монотонно, не повторяется). */
  id: number;
  /** Локальное время записи, ЧЧ:ММ:СС.мм. */
  time: string;
  level: DebugLevel;
  source: DebugSource;
  /** Текст события, по-русски. */
  message: string;
  /** Длительность операции в мс (для старт/финиш задач). */
  durationMs?: number;
}

/** Размер кольцевого буфера. */
export const DEBUG_LOG_CAPACITY = 150;

const buffer: DebugEvent[] = [];
/** Неизменяемая копия для подписчиков: новая идентичность на каждую запись. */
let snapshot: readonly DebugEvent[] = [];
let version = 0;
let nextId = 1;
let errorHandlersInstalled = false;
const listeners = new Set<() => void>();

/** Цифры с ведущими нулями до нужной длины. */
function pad(value: number, size: number): string {
  return value.toString().padStart(size, '0');
}

/** Формат времени ЧЧ:ММ:СС.ммм. */
function formatTime(date: Date): string {
  return `${pad(date.getHours(), 2)}:${pad(date.getMinutes(), 2)}:${pad(date.getSeconds(), 2)}.${pad(
    date.getMilliseconds(),
    3,
  )}`;
}

/** Публикует новую копию буфера всем подписчикам. */
function publish(): void {
  snapshot = buffer.slice();
  version += 1;
  for (const listener of listeners) listener();
}

/**
 * Записывает событие в журнал.
 *
 * @param source     Источник события.
 * @param level      Уровень важности.
 * @param message    Текст события.
 * @param durationMs Длительность операции, мс (если известна).
 */
export function debugLog(
  source: DebugSource,
  level: DebugLevel,
  message: string,
  durationMs?: number,
): DebugEvent {
  const event: DebugEvent = {
    id: nextId++,
    time: formatTime(new Date()),
    level,
    source,
    message,
  };
  if (durationMs !== undefined && Number.isFinite(durationMs)) {
    event.durationMs = Math.max(0, Math.round(durationMs));
  }

  buffer.push(event);
  if (buffer.length > DEBUG_LOG_CAPACITY) {
    buffer.splice(0, buffer.length - DEBUG_LOG_CAPACITY);
  }
  publish();
  return event;
}

/** Текущее содержимое буфера (каждый раз новая идентичность после записи). */
export function getDebugEvents(): readonly DebugEvent[] {
  return snapshot;
}

/** Версия журнала: растёт на каждую запись/очистку (для useSyncExternalStore). */
export function getDebugVersion(): number {
  return version;
}

/** Подписка на изменения журнала; возвращает функцию отписки. */
export function subscribeDebugLog(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Очищает журнал (пустой буфер публикуется подписчикам). */
export function clearDebugLog(): void {
  if (buffer.length === 0) return;
  buffer.length = 0;
  publish();
}

/** Число событий уровня `error` (по умолчанию — в текущем буфере). */
export function countDebugErrors(events: readonly DebugEvent[] = snapshot): number {
  let count = 0;
  for (const event of events) if (event.level === 'error') count += 1;
  return count;
}

/** Человекочитаемый текст журнала — для кнопки «Копировать лог». */
export function formatDebugLog(events: readonly DebugEvent[] = snapshot): string {
  if (events.length === 0) return 'Журнал отладки пуст';
  return events
    .map((event) => {
      const duration = event.durationMs !== undefined ? ` (${event.durationMs} мс)` : '';
      return `#${event.id} ${event.time} [${event.level}] [${event.source}] ${event.message}${duration}`;
    })
    .join('\n');
}

/** Форматирует неизвестное исключение в одну строку. */
function describeError(reason: unknown): string {
  if (reason instanceof Error) return `${reason.name}: ${reason.message}`;
  if (typeof reason === 'string') return reason;
  try {
    return JSON.stringify(reason);
  } catch {
    return String(reason);
  }
}

/**
 * Перехватывает глобальные ошибки рантайма (`window.onerror` и
 * `unhandledrejection`) и кладёт их в журнал. Повторный вызов безопасен.
 */
export function installDebugErrorHandlers(): void {
  if (errorHandlersInstalled) return;
  if (typeof window === 'undefined') return;
  errorHandlersInstalled = true;

  window.addEventListener('error', (event) => {
    debugLog('ui', 'error', `Необработанная ошибка: ${event.message || 'без текста'}`);
  });

  window.addEventListener('unhandledrejection', (event) => {
    debugLog('ui', 'error', `Отклонённый промис: ${describeError(event.reason)}`);
  });
}
