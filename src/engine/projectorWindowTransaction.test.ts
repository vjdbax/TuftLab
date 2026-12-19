/**
 * Юнит-тесты транзакционного открытия/переключения окна проекции (BUG-19):
 * ошибки создания/загрузки/геометрии, rollback режима, закрытие после
 * неудачного rollback и защита от ложного closed при пересоздании.
 */
import { describe, expect, it } from 'vitest';
import type { ProjectorWindowMode } from '../types';
import {
  decideProjectorWindowClosed,
  executeProjectorWindowOpen,
  type ProjectorWindowHost,
} from './projectorWindowTransaction';

interface FakeWindow {
  id: number;
  destroyed: boolean;
}

interface FakePlacementCall {
  windowId: number;
  displayId: string;
  mode: ProjectorWindowMode;
}

interface FakeHostOptions {
  window?: FakeWindow | null;
  displayId?: string | null;
  mode?: ProjectorWindowMode | null;
  frameless?: boolean;
  createError?: Error;
  loadErrorFor?: (window: FakeWindow) => Error | null;
  placementError?: (window: FakeWindow, displayId: string, mode: ProjectorWindowMode) => Error | null;
  closeSilentlyError?: Error;
}

interface FakeHostBundle {
  host: ProjectorWindowHost<FakeWindow>;
  createdWindows: FakeWindow[];
  placementCalls: FakePlacementCall[];
  modeEvents: ProjectorWindowMode[];
  closedEvents: number;
  closedWindows: number[];
  silentlyClosedWindows: number[];
  loadedWindows: number[];
  attachedWindows: number[];
  sendStateCalls: number;
}

function makeWindow(id: number): FakeWindow {
  return { id, destroyed: false };
}

function createFakeHost(options: FakeHostOptions = {}): FakeHostBundle {
  const bundle: FakeHostBundle = {
    host: null as unknown as ProjectorWindowHost<FakeWindow>,
    createdWindows: [],
    placementCalls: [],
    modeEvents: [],
    closedEvents: 0,
    closedWindows: [],
    silentlyClosedWindows: [],
    loadedWindows: [],
    attachedWindows: [],
    sendStateCalls: 0,
  };
  let nextId = 1;

  const host: ProjectorWindowHost<FakeWindow> = {
    window: options.window ?? null,
    displayId: options.displayId ?? null,
    mode: options.mode ?? null,
    frameless: options.frameless ?? false,
    isDestroyed: (window) => window.destroyed,
    create: () => {
      if (options.createError) throw options.createError;
      const window = makeWindow(nextId++);
      bundle.createdWindows.push(window);
      return window;
    },
    attach: (window) => {
      bundle.attachedWindows.push(window.id);
    },
    load: async (window) => {
      const error = options.loadErrorFor?.(window) ?? null;
      if (error) throw error;
      bundle.loadedWindows.push(window.id);
    },
    applyPlacement: (window, displayId, mode) => {
      bundle.placementCalls.push({ windowId: window.id, displayId, mode });
      const error = options.placementError?.(window, displayId, mode) ?? null;
      if (error) throw error;
    },
    sendState: () => {
      bundle.sendStateCalls += 1;
    },
    closeSilently: async (window) => {
      bundle.silentlyClosedWindows.push(window.id);
      if (options.closeSilentlyError) throw options.closeSilentlyError;
      window.destroyed = true;
    },
    close: (window) => {
      bundle.closedWindows.push(window.id);
      window.destroyed = true;
    },
    notifyMode: (mode) => {
      bundle.modeEvents.push(mode);
    },
    notifyClosed: () => {
      bundle.closedEvents += 1;
    },
  };
  bundle.host = host;
  return bundle;
}

describe('projectorWindowTransaction: транзакционное открытие и переключение окна', () => {
  it('ошибка создания нового окна оставляет согласованное закрытое состояние', async () => {
    const fake = createFakeHost({ createError: new Error('create failed') });

    const result = await executeProjectorWindowOpen(fake.host, {
      displayId: '2',
      windowMode: 'windowed',
    });

    expect(result).toBe(false);
    expect(fake.host.window).toBeNull();
    expect(fake.host.displayId).toBeNull();
    expect(fake.host.mode).toBeNull();
    expect(fake.host.frameless).toBe(false);
    expect(fake.createdWindows).toEqual([]);
    expect(fake.closedWindows).toEqual([]);
    expect(fake.modeEvents).toEqual([]);
    expect(fake.closedEvents).toBe(1);
  });

  it('ошибка создания нового окна при пересоздании не оставляет старое окно актуальным', async () => {
    const oldWindow = makeWindow(1);
    const fake = createFakeHost({
      window: oldWindow,
      displayId: '1',
      mode: 'borderless',
      frameless: true,
      createError: new Error('create failed'),
    });

    const result = await executeProjectorWindowOpen(fake.host, {
      displayId: '2',
      windowMode: 'windowed',
    });

    expect(result).toBe(false);
    expect(fake.silentlyClosedWindows).toEqual([1]);
    expect(oldWindow.destroyed).toBe(true);
    expect(fake.host.window).toBeNull();
    expect(fake.host.displayId).toBeNull();
    expect(fake.host.mode).toBeNull();
    expect(fake.host.frameless).toBe(false);
    expect(fake.modeEvents).toEqual([]);
    expect(fake.closedEvents).toBe(1);
  });

  it('ошибка загрузки контента закрывает созданное окно и сбрасывает ссылки/флаги', async () => {
    const fake = createFakeHost({
      loadErrorFor: () => new Error('load failed'),
    });

    const result = await executeProjectorWindowOpen(fake.host, {
      displayId: '2',
      windowMode: 'fullscreen',
    });

    expect(result).toBe(false);
    expect(fake.createdWindows).toHaveLength(1);
    expect(fake.closedWindows).toEqual([1]);
    expect(fake.createdWindows[0].destroyed).toBe(true);
    expect(fake.host.window).toBeNull();
    expect(fake.host.displayId).toBeNull();
    expect(fake.host.mode).toBeNull();
    expect(fake.host.frameless).toBe(false);
    expect(fake.placementCalls).toEqual([]);
    expect(fake.modeEvents).toEqual([]);
    expect(fake.closedEvents).toBe(1);
  });

  it('ошибка применения геометрии нового окна закрывает созданное окно', async () => {
    const fake = createFakeHost({
      placementError: () => new Error('geometry failed'),
    });

    const result = await executeProjectorWindowOpen(fake.host, {
      displayId: '2',
      windowMode: 'windowed',
    });

    expect(result).toBe(false);
    expect(fake.createdWindows).toHaveLength(1);
    expect(fake.closedWindows).toEqual([1]);
    expect(fake.createdWindows[0].destroyed).toBe(true);
    expect(fake.host.window).toBeNull();
    expect(fake.host.displayId).toBeNull();
    expect(fake.host.mode).toBeNull();
    expect(fake.host.frameless).toBe(false);
    expect(fake.modeEvents).toEqual([]);
    expect(fake.closedEvents).toBe(1);
  });

  it('ошибка смены режима существующего окна откатывает размещение и не шлёт новый режим', async () => {
    const existing = makeWindow(1);
    const fake = createFakeHost({
      window: existing,
      displayId: '1',
      mode: 'borderless',
      frameless: true,
      placementError: (_window, displayId, mode) =>
        displayId === '2' && mode === 'fullscreen'
          ? new Error('placement failed')
          : null,
    });

    const result = await executeProjectorWindowOpen(fake.host, {
      displayId: '2',
      windowMode: 'fullscreen',
    });

    expect(result).toBe(false);
    expect(fake.host.window).toBe(existing);
    expect(fake.host.displayId).toBe('1');
    expect(fake.host.mode).toBe('borderless');
    expect(fake.host.frameless).toBe(true);
    expect(existing.destroyed).toBe(false);
    expect(fake.closedWindows).toEqual([]);
    expect(fake.modeEvents).toEqual([]);
    expect(fake.closedEvents).toBe(0);
    expect(fake.placementCalls).toEqual([
      { windowId: 1, displayId: '2', mode: 'fullscreen' },
      { windowId: 1, displayId: '1', mode: 'borderless' },
    ]);
  });

  it('неудачный rollback закрывает существующее окно и отправляет корректный closed', async () => {
    const existing = makeWindow(1);
    const fake = createFakeHost({
      window: existing,
      displayId: '1',
      mode: 'borderless',
      frameless: true,
      placementError: () => new Error('placement failed'),
    });

    const result = await executeProjectorWindowOpen(fake.host, {
      displayId: '2',
      windowMode: 'fullscreen',
    });

    expect(result).toBe(false);
    expect(fake.placementCalls).toEqual([
      { windowId: 1, displayId: '2', mode: 'fullscreen' },
      { windowId: 1, displayId: '1', mode: 'borderless' },
    ]);
    expect(fake.closedWindows).toEqual([1]);
    expect(existing.destroyed).toBe(true);
    expect(fake.host.window).toBeNull();
    expect(fake.host.displayId).toBeNull();
    expect(fake.host.mode).toBeNull();
    expect(fake.host.frameless).toBe(false);
    expect(fake.modeEvents).toEqual([]);
    expect(fake.closedEvents).toBe(1);
  });

  it('штатное пересоздание не шлёт ложный closed; closed старого окна ничего не сбрасывает', async () => {
    const oldWindow = makeWindow(1);
    const fake = createFakeHost({
      window: oldWindow,
      displayId: '1',
      mode: 'borderless',
      frameless: true,
    });

    const result = await executeProjectorWindowOpen(fake.host, {
      displayId: '2',
      windowMode: 'windowed',
    });

    expect(result).toBe(true);
    expect(fake.silentlyClosedWindows).toEqual([1]);
    expect(oldWindow.destroyed).toBe(true);
    expect(fake.createdWindows).toHaveLength(1);
    expect(fake.host.window).toBe(fake.createdWindows[0]);
    expect(fake.host.window).not.toBe(oldWindow);
    expect(fake.host.displayId).toBe('2');
    expect(fake.host.mode).toBe('windowed');
    expect(fake.host.frameless).toBe(false);
    expect(fake.modeEvents).toEqual(['windowed']);
    expect(fake.closedEvents).toBe(0);

    // Решение для события closed: старое окно не текущее — не трогаем новое.
    expect(
      decideProjectorWindowClosed({ isCurrentWindow: false, silentlyClosing: false }),
    ).toEqual({ resetState: false, notifyClosed: false });
    // Текущее окно при пересоздании: сброс без ложного closed.
    expect(
      decideProjectorWindowClosed({ isCurrentWindow: true, silentlyClosing: true }),
    ).toEqual({ resetState: true, notifyClosed: false });
    // Обычное закрытие текущего окна: сброс и уведомление пульта.
    expect(
      decideProjectorWindowClosed({ isCurrentWindow: true, silentlyClosing: false }),
    ).toEqual({ resetState: true, notifyClosed: true });
  });

  it('успешное обновление существующего окна коммитит новое состояние и режим', async () => {
    const existing = makeWindow(1);
    const fake = createFakeHost({
      window: existing,
      displayId: '1',
      mode: 'borderless',
      frameless: true,
    });

    const result = await executeProjectorWindowOpen(fake.host, {
      displayId: '2',
      windowMode: 'fullscreen',
    });

    expect(result).toBe(true);
    expect(fake.host.window).toBe(existing);
    expect(fake.host.displayId).toBe('2');
    expect(fake.host.mode).toBe('fullscreen');
    expect(fake.host.frameless).toBe(true);
    expect(fake.modeEvents).toEqual(['fullscreen']);
    expect(fake.closedEvents).toBe(0);
    expect(fake.sendStateCalls).toBe(1);
  });
});
