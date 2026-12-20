/**
 * Чистая логика интерфейса перемещения окна проекции (BUG-19).
 *
 * Модуль не зависит от React и Electron: из текущего режима окна и
 * состояния меню вычисляется, должна ли быть показана постоянная
 * drag-область и подсказка о перемещении. Решение о drag-области
 * принимается только по режиму окна и не зависит от состояния меню.
 */
import type { ProjectorWindowMode } from '../types';

/** HTML-атрибут, помечающий элементы — области перетаскивания окна. */
export const PROJECTOR_WINDOW_DRAG_ATTR = 'data-projector-window-drag';

/** Electron drag region: элемент перемещает окно системным способом. */
export const PROJECTOR_DRAG_REGION_STYLE = { WebkitAppRegion: 'drag' } as const;

/**
 * Исключение элемента из drag region: кнопки остаются кликабельными,
 * даже если окажутся в зоне захвата.
 */
export const PROJECTOR_NO_DRAG_REGION_STYLE = { WebkitAppRegion: 'no-drag' } as const;

/** Подсказка о перемещении безрамочного окна. */
export const PROJECTOR_WINDOW_DRAG_HINT = 'Потяните, чтобы переместить окно проекции';

/**
 * Режим окна из query-параметров загрузки (?windowMode=...).
 * Возвращает null, если параметр отсутствует или некорректен
 * (например, в обычном браузере, где перемещение окна не применяется).
 */
export function readProjectorWindowModeFromSearch(search: string): ProjectorWindowMode | null {
  const raw = new URLSearchParams(search).get('windowMode');
  if (raw === 'windowed' || raw === 'borderless' || raw === 'fullscreen') return raw;
  return null;
}

/** Входные данные для решения об интерфейсе окна проекции. */
export interface ProjectorStageChromeInput {
  /** Фактический режим окна (null — ещё неизвестен). */
  mode: ProjectorWindowMode | null;
  /**
   * Постоянная настройка видимости кнопок Stage Window
   * (`!scene.hideOverlayUi`). Не зависит от движения мыши.
   */
  menuVisible: boolean;
  /**
   * Временное уведомление/импульс (например, подсветка уведомления).
   * НЕ управляет видимостью кнопок и не отменяет ручное скрытие (BUG-22).
   */
  uiPulse?: boolean;
}

/** Видимость элементов интерфейса окна проекции. */
export interface ProjectorStageChrome {
  /**
   * Кнопки Stage Window видны только по постоянной настройке
   * (`menuVisible`); transient-импульс uiPulse на них не влияет.
   */
  menuButton: boolean;
  /**
   * Постоянная область перетаскивания окна. Доступна только в borderless
   * и не зависит от состояния меню; в windowed работает системный заголовок,
   * в fullscreen перемещение неприменимо.
   */
  dragRegion: boolean;
  /** Подсказка о перемещении окна (null — не показывать, чтобы не вводить в заблуждение). */
  hint: string | null;
  /**
   * Кнопка «В окно» имеет реальное действие только в безрамочных режимах
   * (borderless/fullscreen). В windowed работает системная рамка, в
   * браузере/неизвестном режиме действие недоступно — кнопку не показываем.
   */
  windowedButton: boolean;
}

/**
 * Решает, какие элементы перемещения/меню показывать в окне проекции.
 *
 * - постоянное состояние кнопок задаёт только menuVisible;
 * - uiPulse (временное уведомление) не показывает кнопки при ручном скрытии;
 * - drag-область зависит только от mode и не исчезает при скрытом меню;
 * - ложные кнопки в режимах без реального действия не показываются.
 */
export function resolveProjectorStageChrome(input: ProjectorStageChromeInput): ProjectorStageChrome {
  const dragRegion = input.mode === 'borderless';
  return {
    menuButton: input.menuVisible === true,
    dragRegion,
    hint: dragRegion ? PROJECTOR_WINDOW_DRAG_HINT : null,
    windowedButton: input.mode === 'borderless' || input.mode === 'fullscreen',
  };
}

/**
 * Определяет, что событие указателя пришло из области перетаскивания окна.
 * Такие события не должны запускать панорамирование или перемещение слоя.
 */
export function isProjectorWindowDragTarget(target: unknown): boolean {
  if (typeof target !== 'object' || target === null) return false;
  const element = target as { closest?: (selector: string) => unknown };
  if (typeof element.closest !== 'function') return false;
  try {
    return element.closest(`[${PROJECTOR_WINDOW_DRAG_ATTR}]`) !== null;
  } catch {
    return false;
  }
}
