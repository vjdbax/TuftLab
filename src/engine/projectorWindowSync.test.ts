/**
 * Юнит-тесты синхронизации режима окна проектора (BUG-19):
 * Stage Window/Esc/main → пульт, повторное открытие, результат open.
 */
import { describe, expect, it } from 'vitest';
import {
  createProjectorUiWindowState,
  normalizeProjectorWindowMode,
  reduceProjectorUiWindowState,
  type ProjectorUiWindowState,
} from './projectorWindowSync';

function openState(mode: ProjectorUiWindowState['mode']): ProjectorUiWindowState {
  return { windowOpen: true, mode };
}

describe('projectorWindowSync: синхронизация режима окна', () => {
  it('borderless → windowed из Stage Window обновляет режим пульта', () => {
    const initial = openState('borderless');
    const next = reduceProjectorUiWindowState(initial, {
      type: 'modeChanged',
      mode: 'windowed',
    });
    expect(next).toEqual({ windowOpen: true, mode: 'windowed' });
    // Повтор того же события не создаёт новый state (без лишних перерисовок).
    expect(
      reduceProjectorUiWindowState(next, { type: 'modeChanged', mode: 'windowed' }),
    ).toBe(next);
  });

  it('выход из fullscreen через Esc переводит режим в borderless', () => {
    const fullscreen = openState('fullscreen');
    const exited = reduceProjectorUiWindowState(fullscreen, { type: 'fullscreenExited' });
    expect(exited).toEqual({ windowOpen: true, mode: 'borderless' });
    expect(reduceProjectorUiWindowState(exited, { type: 'fullscreenExited' })).toBe(exited);

    // Также режим приходит из main через modeChanged.
    const fromMain = reduceProjectorUiWindowState(fullscreen, {
      type: 'modeChanged',
      mode: 'borderless',
    });
    expect(fromMain).toEqual({ windowOpen: true, mode: 'borderless' });
  });

  it('выбор режима в пульте и подтверждение из main обновляют состояние без цикла', () => {
    const closed = createProjectorUiWindowState();
    const selected = reduceProjectorUiWindowState(closed, {
      type: 'modeSelected',
      mode: 'windowed',
    });
    expect(selected).toEqual({ windowOpen: false, mode: 'windowed' });
    expect(
      reduceProjectorUiWindowState(selected, { type: 'modeSelected', mode: 'windowed' }),
    ).toBe(selected);

    const opened = reduceProjectorUiWindowState(selected, {
      type: 'openSucceeded',
      mode: 'windowed',
    });
    expect(opened).toEqual({ windowOpen: true, mode: 'windowed' });
    const confirmed = reduceProjectorUiWindowState(opened, {
      type: 'modeChanged',
      mode: 'windowed',
    });
    expect(confirmed).toBe(opened);
  });

  it('повторное открытие не возвращает устаревший режим', () => {
    let state = openState('borderless');
    state = reduceProjectorUiWindowState(state, { type: 'modeChanged', mode: 'windowed' });
    // Окно закрыто — выбранный/фактический режим сохраняется до следующего открытия.
    state = reduceProjectorUiWindowState(state, { type: 'closed' });
    expect(state).toEqual({ windowOpen: false, mode: 'windowed' });
    expect(reduceProjectorUiWindowState(state, { type: 'closed' })).toBe(state);

    state = reduceProjectorUiWindowState(state, { type: 'modeSelected', mode: 'fullscreen' });
    expect(state).toEqual({ windowOpen: false, mode: 'fullscreen' });
    state = reduceProjectorUiWindowState(state, { type: 'openSucceeded', mode: 'fullscreen' });
    expect(state).toEqual({ windowOpen: true, mode: 'fullscreen' });

    // Неудачное открытие не оставляет windowOpen=true и не сбрасывает выбранный режим.
    const failed = reduceProjectorUiWindowState(
      { windowOpen: false, mode: 'fullscreen' },
      { type: 'openFailed' },
    );
    expect(failed).toEqual({ windowOpen: false, mode: 'fullscreen' });
    const failedAfterOpen = reduceProjectorUiWindowState(
      openState('windowed'),
      { type: 'openFailed' },
    );
    expect(failedAfterOpen).toEqual({ windowOpen: false, mode: 'windowed' });
  });

  it('нормализует неизвестные режимы окна в borderless', () => {
    expect(normalizeProjectorWindowMode('windowed')).toBe('windowed');
    expect(normalizeProjectorWindowMode('fullscreen')).toBe('fullscreen');
    expect(normalizeProjectorWindowMode('borderless')).toBe('borderless');
    expect(normalizeProjectorWindowMode('unknown')).toBe('borderless');
    expect(normalizeProjectorWindowMode(null)).toBe('borderless');
    expect(
      reduceProjectorUiWindowState(createProjectorUiWindowState('fullscreen'), {
        type: 'modeSelected',
        mode: 'invalid' as never,
      }),
    ).toEqual({ windowOpen: false, mode: 'borderless' });
  });

  it('успешное открытие включает windowOpen и сохраняет режим; неудачное — закрывает', () => {
    const initial = createProjectorUiWindowState('windowed');
    expect(reduceProjectorUiWindowState(initial, { type: 'openFailed' })).toBe(initial);
    expect(
      reduceProjectorUiWindowState(initial, { type: 'openSucceeded', mode: 'windowed' }),
    ).toEqual({ windowOpen: true, mode: 'windowed' });
  });
});
