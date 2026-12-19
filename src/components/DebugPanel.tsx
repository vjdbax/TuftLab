import { useState, useSyncExternalStore } from 'react';
import type { ReactElement } from 'react';
import { Bug, Check, Copy, Trash2, X } from 'lucide-react';
import type { DebugEvent, DebugLevel, DebugSource } from '../store/debugLog';
import {
  clearDebugLog,
  countDebugErrors,
  formatDebugLog,
  getDebugEvents,
  subscribeDebugLog,
} from '../store/debugLog';

/** Фильтр журнала: всё / только ошибки / только воркер. */
type DebugFilter = 'all' | 'errors' | 'worker';

export interface DebugPanelProps {
  /** Панель развёрнута. */
  open: boolean;
  /** Закрыть панель. */
  onClose: () => void;
  /** Идёт фоновая задача трассировки или анализа сложности. */
  traceBusy: boolean;
  /** Режим выполнения: настоящий Web Worker или запасной основной поток. */
  workerMode: 'worker' | 'inline';
  /** Ширина векторного документа в координатах трассировки, px. */
  vectorDocWidth: number | null;
  /** Высота векторного документа, px. */
  vectorDocHeight: number | null;
  /** Число векторных слоёв. */
  layerCount: number;
  /** Число цветов активной палитры. */
  colorCount: number;
  /** Автоподбор числа цветов включён. */
  autoColorCount: boolean;
}

const FILTERS: ReadonlyArray<{ id: DebugFilter; label: string }> = [
  { id: 'all', label: 'Все' },
  { id: 'errors', label: 'Ошибки' },
  { id: 'worker', label: 'Воркер' },
];

const LEVEL_LABEL: Record<DebugLevel, string> = {
  info: 'инфо',
  warn: 'внимание',
  error: 'ошибка',
};

const SOURCE_LABEL: Record<DebugSource, string> = {
  worker: 'Воркер',
  trace: 'Трассировка',
  tool: 'Инструмент',
  ui: 'Интерфейс',
};

const LEVEL_SKIN: Record<DebugLevel, string> = {
  info: 'border-slate-700 bg-slate-800/60 text-slate-400',
  warn: 'border-amber-500/40 bg-amber-500/10 text-amber-300',
  error: 'border-red-500/50 bg-red-500/15 text-red-300',
};

/** Строка состояния: подпись + значение. */
function StateChip({ label, value }: { label: string; value: string }): ReactElement {
  return (
    <span className="rounded border border-slate-700 bg-slate-900/70 px-2 py-0.5 text-[11px] text-slate-400">
      {label}:{' '}
      <span className="font-medium text-slate-200">{value}</span>
    </span>
  );
}

/**
 * Выдвижная панель отладки внизу окна: журнал событий с фильтрами,
 * текущее состояние воркера и кнопки «Копировать лог» / «Очистить».
 */
export default function DebugPanel({
  open,
  onClose,
  traceBusy,
  workerMode,
  vectorDocWidth,
  vectorDocHeight,
  layerCount,
  colorCount,
  autoColorCount,
}: DebugPanelProps): ReactElement | null {
  const [filter, setFilter] = useState<DebugFilter>('all');
  const [copied, setCopied] = useState(false);

  const events = useSyncExternalStore(subscribeDebugLog, getDebugEvents, getDebugEvents);
  const errorCount = countDebugErrors(events);

  if (!open) return null;

  const visible = events.filter((event) => {
    if (filter === 'errors') return event.level === 'error';
    if (filter === 'worker') return event.source === 'worker';
    return true;
  });

  const handleCopy = (): void => {
    const text = formatDebugLog(events);
    const markCopied = (): void => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    };
    void (async () => {
      try {
        if (navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(text);
          markCopied();
          return;
        }
        throw new Error('clipboard недоступен');
      } catch {
        // Запасной путь для окружения без доступа к буферу обмена.
        const area = document.createElement('textarea');
        area.value = text;
        area.style.position = 'fixed';
        area.style.opacity = '0';
        document.body.appendChild(area);
        area.select();
        try {
          document.execCommand('copy');
          markCopied();
        } finally {
          document.body.removeChild(area);
        }
      }
    })();
  };

  return (
    <aside
      className="fixed inset-x-0 bottom-0 z-50 flex h-72 flex-col border-t border-slate-700 bg-[#0b1017]/97 shadow-[0_-8px_24px_rgba(0,0,0,0.5)] backdrop-blur"
      aria-label="Панель отладки"
    >
      {/* Шапка панели */}
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-slate-800 px-3 py-2">
        <span className="flex items-center gap-1.5 text-xs font-semibold text-slate-200">
          <Bug className="h-3.5 w-3.5 text-indigo-400" />
          Отладка
        </span>

        <div className="flex items-center gap-0.5 rounded-md border border-slate-700 bg-slate-900/70 p-0.5">
          {FILTERS.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setFilter(item.id)}
              className={`rounded px-2 py-0.5 text-[11px] transition-colors ${
                filter === item.id
                  ? 'bg-indigo-500 text-white'
                  : 'text-slate-400 hover:bg-slate-700/60 hover:text-slate-200'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        <span className="text-[11px] text-slate-500">
          событий: {visible.length}
          {errorCount > 0 ? (
            <span className="ml-2 rounded bg-red-500/20 px-1.5 py-0.5 font-medium text-red-300">
              ошибок: {errorCount}
            </span>
          ) : null}
        </span>

        <div className="ml-auto flex items-center gap-1.5">
          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-800/60 px-2.5 py-1 text-[11px] text-slate-300 transition-colors hover:border-slate-600 hover:bg-slate-800 hover:text-slate-100"
          >
            {copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
            {copied ? 'Скопировано' : 'Копировать лог'}
          </button>
          <button
            type="button"
            onClick={clearDebugLog}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-800/60 px-2.5 py-1 text-[11px] text-slate-300 transition-colors hover:border-slate-600 hover:bg-slate-800 hover:text-slate-100"
          >
            <Trash2 className="h-3 w-3" />
            Очистить
          </button>
          <button
            type="button"
            onClick={onClose}
            title="Закрыть панель отладки"
            className="rounded-md p-1.5 text-slate-500 transition-colors hover:bg-white/10 hover:text-slate-200"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Текущее состояние */}
      <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-slate-800/70 px-3 py-1.5">
        <StateChip label="Задача" value={traceBusy ? 'выполняется' : 'простой'} />
        <StateChip
          label="Воркер"
          value={workerMode === 'worker' ? 'Web Worker' : 'основной поток'}
        />
        <StateChip
          label="vectorDoc"
          value={
            vectorDocWidth !== null && vectorDocHeight !== null
              ? `${vectorDocWidth}×${vectorDocHeight}`
              : 'нет'
          }
        />
        <StateChip label="Слоёв" value={String(layerCount)} />
        <StateChip label="Цветов" value={String(colorCount)} />
        <StateChip label="Авто-число цветов" value={autoColorCount ? 'вкл' : 'выкл'} />
      </div>

      {/* Журнал */}
      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2">
        {visible.length === 0 ? (
          <p className="py-6 text-center text-[11px] text-slate-600">
            {filter === 'errors' ? 'Ошибок не было' : 'Событий пока нет'}
          </p>
        ) : (
          <ul className="space-y-0.5 font-mono text-[11px] leading-relaxed">
            {[...visible].reverse().map((event: DebugEvent) => (
              <li key={event.id} className="flex gap-2 rounded px-1 py-0.5 hover:bg-white/5">
                <span className="shrink-0 text-slate-600">{event.time}</span>
                <span
                  className={`shrink-0 rounded border px-1 text-[10px] uppercase ${LEVEL_SKIN[event.level]}`}
                >
                  {LEVEL_LABEL[event.level]}
                </span>
                <span className="w-20 shrink-0 text-indigo-400/80">
                  {SOURCE_LABEL[event.source]}
                </span>
                <span
                  className={
                    event.level === 'error'
                      ? 'text-red-300'
                      : event.level === 'warn'
                        ? 'text-amber-200'
                        : 'text-slate-300'
                  }
                >
                  {event.message}
                </span>
                {event.durationMs !== undefined ? (
                  <span className="ml-auto shrink-0 text-emerald-400/80">{event.durationMs} мс</span>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </div>
    </aside>
  );
}
