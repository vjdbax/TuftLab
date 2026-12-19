/**
 * Юнит-тесты транзакционного открытия/переключения окна проекции (BUG-19).
 *
 * Тестовый host создаётся тем же адаптером createProjectorWindowHost, что и
 * реальный Electron-адаптер в main.ts; фейковое окно реализует структурный
 * контракт BrowserWindow (close/destroy/closed) и общие cleanup-функции.
 */
import { describe, expect, it } from 'vitest';
import type { ProjectorWindowMode } from '../types';
import type { ProjectorCloseableWindow } from './projectorWindowCleanup';
import { createProjectorWindowHost } from './projectorWindowHost';
import {
  decideProjectorWindowClosed,
  executeProjectorWindowOpen,
  type ProjectorWindowHost,
} from './projectorWindowTransaction';

interface FakeWindow extends ProjectorCloseableWindow {
  id: number;
  destroyed: boolean;
  emitClosed(): void;
}

interface FakePlacementCall {
  windowId: number;
  displayId: string;
  mode: ProjectorWindowMode;
}

interface FakeWindowBehavior {
  closeError?: Error;
  blockClose: boolean;
  destroyError?: Error;
  closeCalls: number[];
  destroyCalls: number[];
}

interface FakeExistingOptions {
  id?: number;
  displayId: string;
  mode: ProjectorWindowMode;
  frameless: boolean;
}

interface FakeHostOptions {
  existing?: FakeExistingOptions;
  createError?: Error;
  loadErrorFor?: (window: FakeWindow) => Error | null;
  placementError?: (
    window: FakeWindow,
    displayId: string,
    mode: ProjectorWindowMode,
  ) => Error | null;
  closeSilentlyError?: Error;
  closeError?: Error;
  blockClose?: boolean;
  closeTimeoutMs?: number;
  destroyError?: Error;
}

interface FakeHostBundle {
  host: ProjectorWindowHost<FakeWindow>;
  createdWindows: FakeWindow[];
  placementCalls: FakePlacementCall[];
  modeEvents: ProjectorWindowMode[];
  closedEvents: number;
  closeCalls: number[];
  destroyCalls: number[];
  silentlyClosedWindows: number[];
  loadedWindows: number[];
  attachedWindows: number[];
  sendStateCalls: number;
}

function makeFakeWindow(id: number, behavior: FakeWindowBehavior): FakeWindow {
  const closedListeners = new Set<() => void>();
  const emitClosed = (): void => {
    const listeners = [...closedListeners];
    closedListeners.clear();
    for (const listener of listeners) listener();
  };
  const window: FakeWindow = {
    id,
    destroyed: false,
    emitClosed,
    isDestroyed: () => window.destroyed,
    once: (event, listener) => {
      if (event === 'closed') closedListeners.add(listener);
      return window;
    },
    removeListener: (event, listener) => {
      if (event === 'closed') closedListeners.delete(listener);
      return window;
    },
    close: () => {
      behavior.closeCalls.push(id);
      if (behavior.closeError) throw behavior.closeError;
      if (behavior.blockClose) return;
      window.destroyed = true;
      emitClosed();
    },
    destroy: () => {
      behavior.destroyCalls.push(id);
      if (behavior.destroyError) throw behavior.destroyError;
      window.destroyed = true;
      emitClosed();
    },
  };
  return window;
}

function createFakeHost(options: FakeHostOptions = {}): FakeHostBundle {
  const closeCalls: number[] = [];
  const destroyCalls: number[] = [];
  const behavior: FakeWindowBehavior = {
    closeError: options.closeError,
    blockClose: options.blockClose ?? false,
    destroyError: options.destroyError,
    closeCalls,
    destroyCalls,
  };

  const createdWindows: FakeWindow[] = [];
  const placementCalls: FakePlacementCall[] = [];
  const modeEvents: ProjectorWindowMode[] = [];
  const silentlyClosedWindows: number[] = [];
  const loadedWindows: number[] = [];
  const attachedWindows: number[] = [];
  let closedEvents = 0;
  let sendStateCalls = 0;

  let currentWindow: FakeWindow | null = null;
  let currentDisplayId: string | null = null;
  let currentMode: ProjectorWindowMode | null = null;
  let currentFrameless = false;

  if (options.existing) {
    currentWindow = makeFakeWindow(options.existing.id ?? 1, behavior);
    currentDisplayId = options.existing.displayId;
    currentMode = options.existing.mode;
    currentFrameless = options.existing.frameless;
  }
  let nextId = (options.existing?.id ?? 0) + 1;

  const host = createProjectorWindowHost<FakeWindow>({
    getWindow: () => currentWindow,
    setWindow: (window) => {
      currentWindow = window;
    },
    getDisplayId: () => currentDisplayId,
    setDisplayId: (displayId) => {
      currentDisplayId = displayId;
    },
    getMode: () => currentMode,
    setMode: (mode) => {
      currentMode = mode;
    },
    getFrameless: () => currentFrameless,
    setFrameless: (frameless) => {
      currentFrameless = frameless;
    },
    create: () => {
      if (options.createError) throw options.createError;
      const window = makeFakeWindow(nextId++, behavior);
      createdWindows.push(window);
      return window;
    },
    attach: (window) => {
      attachedWindows.push(window.id);
    },
    load: async (window) => {
      const error = options.loadErrorFor?.(window) ?? null;
      if (error) throw error;
      loadedWindows.push(window.id);
    },
    applyPlacement: (window, displayId, mode) => {
      placementCalls.push({ windowId: window.id, displayId, mode });
      const error = options.placementError?.(window, displayId, mode) ?? null;
      if (error) throw error;
    },
    sendState: () => {
      sendStateCalls += 1;
    },
    closeSilently: async (window) => {
      silentlyClosedWindows.push(window.id);
      if (options.closeSilentlyError) throw options.closeSilentlyError;
      window.destroyed = true;
      window.emitClosed();
    },
    notifyMode: (mode) => {
      modeEvents.push(mode);
    },
    notifyClosed: () => {
      closedEvents += 1;
    },
    closeTimeoutMs: options.closeTimeoutMs,
  });

  return {
    host,
    createdWindows,
    placementCalls,
    modeEvents,
    get closedEvents() {
      return closedEvents;
    },
    closeCalls,
    destroyCalls,
    silentlyClosedWindows,
    loadedWindows,
    attachedWindows,
    get sendStateCalls() {
      return sendStateCalls;
    },
  };
}

function requireExistingWindow(host: ProjectorWindowHost<FakeWindow>): FakeWindow {
  const window = host.window;
  if (!window) throw new Error('expected existing projector window');
  return window;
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
    expect(fake.closeCalls).toEqual([]);
    expect(fake.destroyCalls).toEqual([]);
    expect(fake.modeEvents).toEqual([]);
    expect(fake.closedEvents).toBe(1);
  });

  it('ошибка создания нового окна при пересоздании не оставляет старое окно актуальным', async () => {
    const fake = createFakeHost({
      existing: {
        displayId: '1',
        mode: 'borderless',
        frameless: true,
      },
      createError: new Error('create failed'),
    });
    const oldWindow = requireExistingWindow(fake.host);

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

  it('close() завершился успешно — окно закрыто, состояние сброшено', async () => {
    const fake = createFakeHost({
      loadErrorFor: () => new Error('load failed'),
    });

    const result = await executeProjectorWindowOpen(fake.host, {
      displayId: '2',
      windowMode: 'fullscreen',
    });

    expect(result).toBe(false);
    expect(fake.createdWindows).toHaveLength(1);
    expect(fake.closeCalls).toEqual([1]);
    expect(fake.destroyCalls).toEqual([]);
    expect(fake.createdWindows[0].destroyed).toBe(true);
    expect(fake.host.window).toBeNull();
    expect(fake.host.displayId).toBeNull();
    expect(fake.host.mode).toBeNull();
    expect(fake.host.frameless).toBe(false);
    expect(fake.placementCalls).toEqual([]);
    expect(fake.modeEvents).toEqual([]);
    expect(fake.closedEvents).toBe(1);
  });

  it('close() выбросил исключение — вызывается принудительное уничтожение', async () => {
    const fake = createFakeHost({
      loadErrorFor: () => new Error('load failed'),
      closeError: new Error('close failed'),
    });

    const result = await executeProjectorWindowOpen(fake.host, {
      displayId: '2',
      windowMode: 'windowed',
    });

    expect(result).toBe(false);
    expect(fake.closeCalls).toEqual([1]);
    expect(fake.destroyCalls).toEqual([1]);
    expect(fake.createdWindows[0].destroyed).toBe(true);
    expect(fake.host.window).toBeNull();
    expect(fake.host.mode).toBeNull();
    expect(fake.closedEvents).toBe(1);
  });

  it('close() не завершил закрытие — предусмотрен fallback на destroy()', async () => {
    const fake = createFakeHost({
      loadErrorFor: () => new Error('load failed'),
      blockClose: true,
      closeTimeoutMs: 0,
    });

    const result = await executeProjectorWindowOpen(fake.host, {
      displayId: '2',
      windowMode: 'fullscreen',
    });

    expect(result).toBe(false);
    expect(fake.closeCalls).toEqual([1]);
    expect(fake.destroyCalls).toEqual([1]);
    expect(fake.createdWindows[0].destroyed).toBe(true);
    expect(fake.host.window).toBeNull();
    expect(fake.host.displayId).toBeNull();
    expect(fake.host.mode).toBeNull();
    expect(fake.host.frameless).toBe(false);
    expect(fake.closedEvents).toBe(1);
  });

  it('destroy() выбросил исключение — нет необработанного rejection, состояние согласовано', async () => {
    const fake = createFakeHost({
      loadErrorFor: () => new Error('load failed'),
      closeError: new Error('close failed'),
      destroyError: new Error('destroy failed'),
    });

    await expect(
      executeProjectorWindowOpen(fake.host, {
        displayId: '2',
        windowMode: 'windowed',
      }),
    ).resolves.toBe(false);

    expect(fake.closeCalls).toEqual([1]);
    expect(fake.destroyCalls).toEqual([1]);
    expect(fake.host.window).toBeNull();
    expect(fake.host.displayId).toBeNull();
    expect(fake.host.mode).toBeNull();
    expect(fake.host.frameless).toBe(false);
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
    expect(fake.closeCalls).toEqual([1]);
    expect(fake.destroyCalls).toEqual([]);
    expect(fake.createdWindows[0].destroyed).toBe(true);
    expect(fake.host.window).toBeNull();
    expect(fake.host.displayId).toBeNull();
    expect(fake.host.mode).toBeNull();
    expect(fake.host.frameless).toBe(false);
    expect(fake.modeEvents).toEqual([]);
    expect(fake.closedEvents).toBe(1);
  });

  it('ошибка смены режима существующего окна откатывает размещение и не шлёт новый режим', async () => {
    const fake = createFakeHost({
      existing: {
        displayId: '1',
        mode: 'borderless',
        frameless: true,
      },
      placementError: (_window, displayId, mode) =>
        displayId === '2' && mode === 'fullscreen'
          ? new Error('placement failed')
          : null,
    });
    const existing = requireExistingWindow(fake.host);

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
    expect(fake.closeCalls).toEqual([]);
    expect(fake.destroyCalls).toEqual([]);
    expect(fake.modeEvents).toEqual([]);
    expect(fake.closedEvents).toBe(0);
    expect(fake.placementCalls).toEqual([
      { windowId: 1, displayId: '2', mode: 'fullscreen' },
      { windowId: 1, displayId: '1', mode: 'borderless' },
    ]);
  });

  it('неудачный rollback существующего окна приводит к гарантированному cleanup', async () => {
    const fake = createFakeHost({
      existing: {
        displayId: '1',
        mode: 'borderless',
        frameless: true,
      },
      placementError: () => new Error('placement failed'),
    });
    const existing = requireExistingWindow(fake.host);

    const result = await executeProjectorWindowOpen(fake.host, {
      displayId: '2',
      windowMode: 'fullscreen',
    });

    expect(result).toBe(false);
    expect(fake.placementCalls).toEqual([
      { windowId: 1, displayId: '2', mode: 'fullscreen' },
      { windowId: 1, displayId: '1', mode: 'borderless' },
    ]);
    expect(fake.closeCalls).toEqual([1]);
    expect(existing.destroyed).toBe(true);
    expect(fake.host.window).toBeNull();
    expect(fake.host.displayId).toBeNull();
    expect(fake.host.mode).toBeNull();
    expect(fake.host.frameless).toBe(false);
    expect(fake.modeEvents).toEqual([]);
    expect(fake.closedEvents).toBe(1);
  });

  it('неудачный rollback с заблокированным close гарантированно уничтожает окно', async () => {
    const fake = createFakeHost({
      existing: {
        displayId: '1',
        mode: 'borderless',
        frameless: true,
      },
      placementError: () => new Error('placement failed'),
      blockClose: true,
      closeTimeoutMs: 0,
    });
    const existing = requireExistingWindow(fake.host);

    const result = await executeProjectorWindowOpen(fake.host, {
      displayId: '2',
      windowMode: 'fullscreen',
    });

    expect(result).toBe(false);
    expect(fake.closeCalls).toEqual([1]);
    expect(fake.destroyCalls).toEqual([1]);
    expect(existing.destroyed).toBe(true);
    expect(fake.host.window).toBeNull();
    expect(fake.host.mode).toBeNull();
    expect(fake.closedEvents).toBe(1);
  });

  it('штатное пересоздание не шлёт ложный closed; поздний closed старого окна не сбрасывает новое', async () => {
    const fake = createFakeHost({
      existing: {
        displayId: '1',
        mode: 'borderless',
        frameless: true,
      },
    });
    const oldWindow = requireExistingWindow(fake.host);

    const result = await executeProjectorWindowOpen(fake.host, {
      displayId: '2',
      windowMode: 'windowed',
    });

    expect(result).toBe(true);
    expect(fake.silentlyClosedWindows).toEqual([1]);
    expect(oldWindow.destroyed).toBe(true);
    expect(fake.createdWindows).toHaveLength(1);
    const newWindow = fake.createdWindows[0];
    expect(fake.host.window).toBe(newWindow);
    expect(fake.host.window).not.toBe(oldWindow);
    expect(fake.host.displayId).toBe('2');
    expect(fake.host.mode).toBe('windowed');
    expect(fake.host.frameless).toBe(false);
    expect(fake.modeEvents).toEqual(['windowed']);
    expect(fake.closedEvents).toBe(0);

    // Позднее событие closed от старого окна не должно ничего сбросить.
    oldWindow.emitClosed();
    expect(fake.host.window).toBe(newWindow);
    expect(fake.host.displayId).toBe('2');
    expect(fake.host.mode).toBe('windowed');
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

  it('уведомление projector:closed при ошибке cleanup отправляется ровно один раз', async () => {
    const fake = createFakeHost({
      existing: {
        displayId: '1',
        mode: 'borderless',
        frameless: true,
      },
      placementError: () => new Error('placement failed'),
      closeError: new Error('close failed'),
      destroyError: new Error('destroy failed'),
    });
    const existing = requireExistingWindow(fake.host);

    const result = await executeProjectorWindowOpen(fake.host, {
      displayId: '2',
      windowMode: 'fullscreen',
    });

    expect(result).toBe(false);
    expect(fake.closedEvents).toBe(1);
    expect(fake.host.window).toBeNull();
    expect(fake.host.mode).toBeNull();

    // Даже если событие closed придёт позже, повторного уведомления нет.
    existing.emitClosed();
    expect(fake.closedEvents).toBe(1);
    expect(fake.host.window).toBeNull();
  });

  it('успешное обновление существующего окна коммитит новое состояние и режим', async () => {
    const fake = createFakeHost({
      existing: {
        displayId: '1',
        mode: 'borderless',
        frameless: true,
      },
    });
    const existing = requireExistingWindow(fake.host);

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
