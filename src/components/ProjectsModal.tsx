import { useState } from 'react';
import type { ReactElement } from 'react';
import { FolderOpen, RefreshCcw, Trash2, X } from 'lucide-react';
import type { SavedProjectMeta } from '../types';

export interface ProjectsModalProps {
  open: boolean;
  projects: SavedProjectMeta[];
  loading: boolean;
  /** Форматирование суммы BYN в текущую валюту приложения. */
  format: (amountByn: number) => string;
  onRefresh: () => void;
  onOpen: (id: string) => void;
  onDelete: (id: string) => void;
  onClose: () => void;
}

/** Форматирует дату сохранения проекта. */
function formatDate(iso: string): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleDateString('ru-RU', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/** Модальное окно со списком сохранённых проектов. */
export default function ProjectsModal({
  open,
  projects,
  loading,
  format,
  onRefresh,
  onOpen,
  onDelete,
  onClose,
}: ProjectsModalProps): ReactElement | null {
  const [confirmId, setConfirmId] = useState<string | null>(null);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      onMouseDown={onClose}
    >
      <div
        className="flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-slate-700 bg-[#0e131a] shadow-2xl"
        onMouseDown={(event) => event.stopPropagation()}
      >
        {/* Шапка */}
        <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-100">Сохранённые проекты</h2>
            <p className="mt-0.5 text-[11px] text-slate-500">
              Локальная база данных · {projects.length} шт
            </p>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-800/60 px-2.5 py-1.5 text-[11px] text-slate-300 transition-colors hover:border-slate-600 hover:text-slate-100"
              onClick={onRefresh}
              title="Обновить список"
            >
              <RefreshCcw className="h-3.5 w-3.5" />
              Обновить
            </button>
            <button
              type="button"
              className="rounded-md p-1.5 text-slate-500 transition-colors hover:bg-slate-800 hover:text-slate-200"
              onClick={onClose}
              title="Закрыть"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Список */}
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          {loading ? (
            <p className="py-8 text-center text-xs text-slate-600">Загрузка списка…</p>
          ) : projects.length === 0 ? (
            <div className="flex flex-col items-center gap-2 py-10 text-center">
              <FolderOpen className="h-8 w-8 text-slate-700" />
              <p className="text-xs text-slate-500">Сохранённых проектов пока нет</p>
              <p className="max-w-xs text-[11px] leading-relaxed text-slate-600">
                Загрузите эскиз, настройте расчёт и нажмите «Сохранить проект» в шапке — эскиз,
                оттенки Пехорки и смета попадут в локальную базу.
              </p>
            </div>
          ) : (
            <div className="space-y-2">
              {projects.map((project) => (
                <div
                  key={project.id}
                  className="flex items-center gap-3 rounded-lg border border-slate-800 bg-[#0b1119] px-3 py-2.5 transition-colors hover:border-slate-700"
                >
                  {/* Миниатюра */}
                  {project.thumbnailDataUrl ? (
                    <img
                      src={project.thumbnailDataUrl}
                      alt=""
                      className="h-12 w-16 shrink-0 rounded border border-slate-700 object-cover"
                    />
                  ) : (
                    <div className="flex h-12 w-16 shrink-0 items-center justify-center rounded border border-slate-800 bg-slate-900">
                      <FolderOpen className="h-4 w-4 text-slate-700" />
                    </div>
                  )}

                  {/* Информация */}
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-xs font-medium text-slate-200">{project.name}</div>
                    <div className="mt-0.5 text-[10px] tabular-nums text-slate-500">
                      {formatDate(project.updatedAt)} · {Math.round(project.widthCm)} ×{' '}
                      {Math.round(project.heightCm)} см
                    </div>
                    <div className="mt-0.5 text-[11px] font-medium tabular-nums text-emerald-300/90">
                      {format(project.priceByn)}
                    </div>
                  </div>

                  {/* Действия */}
                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      className="rounded-md bg-indigo-500 px-3 py-1.5 text-[11px] font-medium text-white transition-colors hover:bg-indigo-400"
                      onClick={() => onOpen(project.id)}
                    >
                      Открыть
                    </button>
                    {confirmId === project.id ? (
                      <span className="flex items-center gap-1 text-[11px]">
                        <button
                          type="button"
                          className="rounded-md border border-rose-500/50 bg-rose-500/10 px-2 py-1.5 text-rose-300 transition-colors hover:bg-rose-500/20"
                          onClick={() => {
                            setConfirmId(null);
                            onDelete(project.id);
                          }}
                        >
                          Удалить
                        </button>
                        <button
                          type="button"
                          className="rounded-md border border-slate-700 px-2 py-1.5 text-slate-400 transition-colors hover:text-slate-200"
                          onClick={() => setConfirmId(null)}
                        >
                          Нет
                        </button>
                      </span>
                    ) : (
                      <button
                        type="button"
                        className="rounded-md border border-slate-700 bg-slate-800/50 p-1.5 text-slate-400 transition-colors hover:border-rose-500/60 hover:text-rose-300"
                        onClick={() => setConfirmId(project.id)}
                        title="Удалить проект"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
