/**
 * Чистая логика синхронизации состояния окна проекции между Electron main,
 * пультом (ProjectorControlModal) и окном проекции (Stage Window).
 *
 * Модуль не зависит от React/Electron и покрывается unit-тестами.
 */
import type { ProjectorWindowMode } from '../types';

/** Нормализует строку режима окна; неизвестные значения → borderless. */
export function normalizeProjectorWindowMode(value: unknown): ProjectorWindowMode {
  return value === 'windowed' || value === 'fullscreen' ? value : 'borderless';
}

export interface ProjectorUiWindowState {
  windowOpen: boolean;
  mode: ProjectorWindowMode;
}

export type ProjectorUiWindowAction =
  | { type: 'modeSelected'; mode: ProjectorWindowMode }
  | { type: 'modeChanged'; mode: ProjectorWindowMode }
  | { type: 'openSucceeded'; mode: ProjectorWindowMode }
  | { type: 'openFailed' }
  | { type: 'fullscreenExited' }
  | { type: 'closed' };

export function createProjectorUiWindowState(
  mode: ProjectorWindowMode = 'borderless',
): ProjectorUiWindowState {
  return { windowOpen: false, mode };
}

/**
 * Переходы состояния пульта:
 * - modeSelected — пользователь выбрал режим в пульте (команда ещё не подтверждена);
 * - modeChanged — фактический режим пришёл из main (например, Stage переключил
 *   borderless → windowed или Esc вышел из fullscreen); windowOpen становится true;
 * - openSucceeded/openFailed — результат await projector:open / setWindowMode;
 * - fullscreenExited — выход из fullscreen (в том числе по Esc) → borderless;
 * - closed — окно закрыто; выбранный режим сохраняется для следующего открытия.
 */
export function reduceProjectorUiWindowState(
  state: ProjectorUiWindowState,
  action: ProjectorUiWindowAction,
): ProjectorUiWindowState {
  switch (action.type) {
    case 'modeSelected': {
      const mode = normalizeProjectorWindowMode(action.mode);
      if (state.mode === mode) return state;
      return { windowOpen: state.windowOpen, mode };
    }
    case 'modeChanged': {
      const mode = normalizeProjectorWindowMode(action.mode);
      if (state.windowOpen && state.mode === mode) return state;
      return { windowOpen: true, mode };
    }
    case 'openSucceeded': {
      const mode = normalizeProjectorWindowMode(action.mode);
      if (state.windowOpen && state.mode === mode) return state;
      return { windowOpen: true, mode };
    }
    case 'openFailed':
      return state.windowOpen ? { windowOpen: false, mode: state.mode } : state;
    case 'fullscreenExited':
      return state.mode === 'borderless'
        ? state
        : { windowOpen: state.windowOpen, mode: 'borderless' };
    case 'closed':
      return state.windowOpen ? { windowOpen: false, mode: state.mode } : state;
    default:
      return state;
  }
}
