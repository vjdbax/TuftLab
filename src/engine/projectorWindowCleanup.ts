/**
 * Операции закрытия и принудительного уничтожения окна проекции.
 *
 * Модуль не импортирует Electron: структурный интерфейс
 * `ProjectorCloseableWindow` совместим с Electron BrowserWindow, поэтому
 * те же функции использует реальный main-adapter и unit-тесты.
 */

/** Таймаут ожидания штатного закрытия окна перед fallback на destroy(), мс. */
export const PROJECTOR_WINDOW_CLOSE_TIMEOUT_MS = 1000;

/** Минимальный контракт окна, необходимый для закрытия/уничтожения. */
export interface ProjectorCloseableWindow {
  isDestroyed(): boolean;
  once(event: 'closed', listener: () => void): unknown;
  removeListener(event: 'closed', listener: () => void): unknown;
  close(): void;
  destroy(): void;
}

/**
 * Инициирует штатное закрытие окна и ждёт события `closed`.
 *
 * Возвращает:
 * - `true` — окно уже уничтожено (до вызова или после `closed`);
 * - `false` — закрытие не завершилось за timeoutMs (нужен fallback destroy()).
 *
 * Если `window.close()` выбросил исключение, промис отклоняется — вызывающий
 * cleanup обязан поймать ошибку и выполнить принудительное уничтожение.
 */
export function closeProjectorWindowGracefully(
  window: ProjectorCloseableWindow,
  timeoutMs: number = PROJECTOR_WINDOW_CLOSE_TIMEOUT_MS,
): Promise<boolean> {
  if (window.isDestroyed()) return Promise.resolve(true);

  return new Promise<boolean>((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    function cleanup(): void {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      window.removeListener('closed', onClosed);
    }

    function finish(result: boolean): void {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    }

    function onClosed(): void {
      finish(true);
    }

    window.once('closed', onClosed);
    timer = setTimeout(() => finish(false), Math.max(0, timeoutMs));
    try {
      window.close();
    } catch (error) {
      if (!settled) {
        settled = true;
        cleanup();
        reject(error);
      }
    }
  });
}

/** Принудительно уничтожает окно (Electron BrowserWindow.destroy()). */
export function destroyProjectorWindow(window: ProjectorCloseableWindow): void {
  if (!window.isDestroyed()) {
    window.destroy();
  }
}
