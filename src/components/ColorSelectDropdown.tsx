/**
 * Выпадающий список с цветными квадратиками (свочами) для оттенков палитры.
 * Используется вместо нативного <select> в строках палитры:
 * 1) Выбор оттенка Пехорки — квадратик + номер/название.
 * 2) «Объединить с…» — крупный квадратик + название оттенка + % площади.
 *
 * Модуль чистый UI (React + Tailwind), без любой бизнес-логики.
 */
import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react';
import { Search, X } from 'lucide-react';
import type { PaletteColor, Rgb, YarnShade } from '../types';

interface ColorSelectDropdownProps {
  /** Значение, показываемое на кнопке (ід цветов/оттенков). */
  value: string | number;
  /** Подпись кнопки, показываемая когда список закрыт. */
  label: string;
  /** Список опций. */
  options: ColorSelectDropdownOption[];
  /** Выбранная опция (по id). */
  selectedId: string | number | null;
  /** Обработчик выбора опции. */
  onSelect: (id: string | number) => void;
  /** Заголовок выпадающего списка. */
  title?: string;
  /** Подсказка на кнопке. */
  buttonTitle?: string;
  /** Размер цветного квадратика в списке (по умолчанию 14 px). */
  swatchSize?: number;
  /** Заглушка для пустого результата поиска. */
  emptyMessage?: string;
  /** Сегментированный фильтр над строкой поиска (опционально). */
  filter?: ColorSelectDropdownFilter;
}

export interface ColorSelectDropdownOption {
  id: string | number;
  /** Цветной квадратик (HEX или rgb). */
  color: Rgb | string;
  /** Название опции (например, «№583 Бирюза» или «Белый (60 %)»). */
  label: string;
  /** Вторая строка под названием (опционально). */
  sublabel?: string;
  /** Короткий бейдж-чип слева от названия (например, префикс линейки «ПДН»). */
  badge?: string;
  /** Флаг «уже выбран». */
  active?: boolean;
}

/** Сегментированный фильтр над поиском (например, «Текущая линейка / Все линейки»). */
export interface ColorSelectDropdownFilter {
  /** Варианты фильтра. */
  options: { value: string; label: string }[];
  /** Текущее значение. */
  value: string;
  /** Обработчик смены значения. */
  onChange: (value: string) => void;
}

/** Цветной квадратик (свотч). */
function Swatch({ color, size }: { color: Rgb | string; size: number }): ReactElement {
  let cssColor: string;
  if (typeof color === 'string') {
    cssColor = color;
  } else {
    cssColor = `rgb(${color.r}, ${color.g}, ${color.b})`;
  }
  return (
    <span
      className="shrink-0 rounded-sm border border-slate-600/50"
      style={{ width: size, height: size, backgroundColor: cssColor }}
      aria-hidden="true"
    />
  );
}

export default function ColorSelectDropdown(props: ColorSelectDropdownProps): ReactElement {
  const {
    value,
    label,
    options,
    selectedId,
    onSelect,
    title = 'Выберите вариант',
    buttonTitle,
    swatchSize = 14,
    emptyMessage = 'Ничего не найдено',
    filter,
  } = props;

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const listRef = useRef<HTMLUListElement | null>(null);

  const filtered = options.filter((option) => {
    const text = `${option.label} ${option.sublabel ?? ''}`.toLowerCase();
    const q = query.toLowerCase();
    return q === '' || text.includes(q);
  });

  const selectedOption = options.find((o) =>
    String(o.id) === String(selectedId ?? value),
  );

  const close = useCallback((): void => {
    setOpen(false);
    setQuery('');
  }, []);

  const handleSelect = useCallback(
    (id: string | number): void => {
      onSelect(id);
      close();
    },
    [onSelect, close],
  );

  // Закрытие при клике снаружи.
  useEffect((): (() => void) => {
    const handleClick = (event: MouseEvent): void => {
      if (
        open &&
        buttonRef.current &&
        !buttonRef.current.contains(event.target as Node) &&
        listRef.current &&
        !listRef.current.contains(event.target as Node)
      ) {
        close();
      }
    };
    document.addEventListener('mousedown', handleClick);
    return (): void => document.removeEventListener('mousedown', handleClick);
  }, [open, close]);

  const displayLabel = selectedOption?.label ?? label;
  const displayColor = selectedOption
    ? typeof selectedOption.color === 'string'
      ? selectedOption.color
      : `rgb(${selectedOption.color.r}, ${selectedOption.color.g}, ${selectedOption.color.b})`
    : '';

  return (
    <div className="relative inline-block w-full">
      <button
        type="button"
        ref={buttonRef}
        onClick={() => setOpen((prev) => !prev)}
        className={`flex w-full items-center gap-2 rounded border px-2 py-1.5 text-left text-[11px] transition-colors ${
          open
            ? 'bg-slate-800/60 border-slate-600'
            : 'bg-[#0b1119]/50 border-slate-700 hover:border-slate-600 hover:text-slate-200'
        }`}
        title={buttonTitle ?? label}
        aria-expanded={open}
        aria-haspopup="listbox"
      >
        {displayColor ? (
          <Swatch color={displayColor as Rgb | string} size={swatchSize} />
        ) : (
          <span className="shrink-0 h-3.5 w-3.5 rounded-sm border border-slate-700 bg-slate-800" />
        )}
        <span className="truncate flex-1">{displayLabel}</span>
        <span className="shrink-0 text-[10px] text-slate-500">
          {open ? '▲' : '▼'}
        </span>
      </button>

      {open ? (
        <ul
          ref={listRef}
          role="listbox"
          className="absolute z-20 mt-1 w-full max-h-64 overflow-y-auto rounded border border-slate-700 bg-[#0b1119] shadow-xl text-[11px]"
        >
          <div className="px-2 py-1.5 border-b border-slate-800">
            {filter ? (
              <div className="mb-1.5 flex overflow-hidden rounded border border-slate-700">
                {filter.options.map((segment) => {
                  const active = segment.value === filter.value;
                  return (
                    <button
                      key={segment.value}
                      type="button"
                      onClick={() => filter.onChange(segment.value)}
                      className={`flex-1 px-1.5 py-1 text-[10px] transition-colors ${
                        active
                          ? 'bg-indigo-500/20 text-indigo-300'
                          : 'text-slate-500 hover:bg-slate-800 hover:text-slate-300'
                      }`}
                    >
                      {segment.label}
                    </button>
                  );
                })}
              </div>
            ) : null}
            <div className="relative">
              <Search className="absolute left-2 top-2 h-3.5 w-3.5 text-slate-500" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={title}
                className="w-full pl-7 pr-2 py-1.5 bg-transparent text-xs text-slate-300 outline-none placeholder-slate-600"
                autoFocus
              />
              {query !== '' ? (
                <button
                  type="button"
                  onClick={() => setQuery('')}
                  className="absolute right-1 top-1.5 p-1 text-slate-500 hover:text-slate-200"
                  title="Очистить поиск"
                >
                  <X className="h-3 w-3" />
                </button>
              ) : null}
            </div>
          </div>
          {filtered.length === 0 ? (
            <li role="none" className="px-2 py-2 text-center text-xs text-slate-500">
              {emptyMessage}
            </li>
          ) : (
            filtered.map((option) => {
              const isActive = option.active || String(option.id) === String(selectedId);
              return (
                <li
                  key={String(option.id)}
                  role="option"
                  aria-selected={isActive}
                  onClick={() => handleSelect(option.id)}
                  className={`flex items-center gap-2 px-2 py-1.5 cursor-pointer text-left text-slate-300 transition-colors ${
                    isActive
                      ? 'bg-indigo-500/10 text-indigo-300'
                      : 'hover:bg-slate-800 hover:text-slate-200'
                  }`}
                >
                  <Swatch
                    color={option.color as Rgb | string}
                    size={Math.max(swatchSize + 4, 18)}
                  />
                  <div className="flex flex-col min-w-0">
                    <span className="flex min-w-0 items-center gap-1.5">
                      {option.badge ? (
                        <span
                          className="shrink-0 rounded border border-slate-600 bg-slate-800 px-1 py-px text-[9px] font-semibold tracking-wide text-slate-400"
                          title="Линейка пряжи"
                        >
                          {option.badge}
                        </span>
                      ) : null}
                      <span className="truncate font-medium">{option.label}</span>
                    </span>
                    {option.sublabel ? (
                      <span className="truncate text-[9px] text-slate-500">
                        {option.sublabel}
                      </span>
                    ) : null}
                  </div>
                  {isActive ? (
                    <span className="ml-auto shrink-0 text-[10px] text-indigo-400">
                      ✔
                    </span>
                  ) : null}
                </li>
              );
            })
          )}
        </ul>
      ) : null}
    </div>
  );
}
