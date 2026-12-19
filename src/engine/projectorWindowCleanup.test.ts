/**
 * Тесты Electron-совместимых операций cleanup окна проекции.
 * Проверяют общий контракт close/destroy, который использует main-адаптер.
 */
import { describe, expect, it } from 'vitest';
import {
  closeProjectorWindowGracefully,
  destroyProjectorWindow,
  type ProjectorCloseableWindow,
} from './projectorWindowCleanup';

interface FakeElectronWindow extends ProjectorCloseableWindow {
  destroyed: boolean;
  listeners: Set<() => void>;
  closeCalls: number;
  destroyCalls: number;
  closeError?: Error;
  destroyError?: Error;
  blockClose?: boolean;
}

function createFakeElectronWindow(
  options: Partial<Pick<FakeElectronWindow, 'closeError' | 'destroyError' | 'blockClose'>> = {},
): FakeElectronWindow {
  const listeners = new Set<() => void>();
  const window: FakeElectronWindow = {
    destroyed: false,
    listeners,
    closeCalls: 0,
    destroyCalls: 0,
    closeError: options.closeError,
    destroyError: options.destroyError,
    blockClose: options.blockClose,
    isDestroyed: () => window.destroyed,
    once: (event, listener) => {
      if (event === 'closed') listeners.add(listener);
      return window;
    },
    removeListener: (event, listener) => {
      if (event === 'closed') listeners.delete(listener);
      return window;
    },
    close: () => {
      window.closeCalls += 1;
      if (window.closeError) throw window.closeError;
      if (window.blockClose) return;
      window.destroyed = true;
      for (const listener of [...listeners]) listener();
      listeners.clear();
    },
    destroy: () => {
      window.destroyCalls += 1;
      if (window.destroyError) throw window.destroyError;
      window.destroyed = true;
      for (const listener of [...listeners]) listener();
      listeners.clear();
    },
  };
  return window;
}

describe('projectorWindowCleanup: контракт Electron BrowserWindow', () => {
  it('closeProjectorWindowGracefully ждёт closed и возвращает true', async () => {
    const window = createFakeElectronWindow();

    await expect(closeProjectorWindowGracefully(window, 50)).resolves.toBe(true);
    expect(window.closeCalls).toBe(1);
    expect(window.destroyed).toBe(true);
    expect(window.listeners.size).toBe(0);
  });

  it('closeProjectorWindowGracefully возвращает false по таймауту, если закрытие заблокировано', async () => {
    const window = createFakeElectronWindow({ blockClose: true });

    await expect(closeProjectorWindowGracefully(window, 0)).resolves.toBe(false);
    expect(window.closeCalls).toBe(1);
    expect(window.destroyed).toBe(false);
    expect(window.listeners.size).toBe(0);
  });

  it('closeProjectorWindowGracefully отклоняет промис при исключении close()', async () => {
    const error = new Error('close failed');
    const window = createFakeElectronWindow({ closeError: error });

    await expect(closeProjectorWindowGracefully(window, 50)).rejects.toBe(error);
    expect(window.closeCalls).toBe(1);
    expect(window.destroyed).toBe(false);
    expect(window.listeners.size).toBe(0);
  });

  it('destroyProjectorWindow вызывает destroy() только для живого окна', () => {
    const window = createFakeElectronWindow();
    destroyProjectorWindow(window);
    expect(window.destroyCalls).toBe(1);
    expect(window.destroyed).toBe(true);

    destroyProjectorWindow(window);
    expect(window.destroyCalls).toBe(1);
  });
});
