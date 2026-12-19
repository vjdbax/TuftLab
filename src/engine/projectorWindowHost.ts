/**
 * Адаптер реального Electron BrowserWindow к ProjectorWindowHost.
 *
 * Не импортирует Electron напрямую: main.ts передаёт сюда привязанные к
 * BrowserWindow и глобальному состоянию операции, а тесты — такие же
 * структурные операции с фейковым окном. Закрытие и destroy выполняются
 * общими функциями из projectorWindowCleanup.ts, которыми пользуется и main.
 */
import type { ProjectorWindowMode } from '../types';
import {
  closeProjectorWindowGracefully,
  destroyProjectorWindow,
  type ProjectorCloseableWindow,
} from './projectorWindowCleanup';
import type { ProjectorWindowHost } from './projectorWindowTransaction';

export interface ProjectorWindowHostBindings<W extends ProjectorCloseableWindow> {
  getWindow(): W | null;
  setWindow(window: W | null): void;
  getDisplayId(): string | null;
  setDisplayId(displayId: string | null): void;
  getMode(): ProjectorWindowMode | null;
  setMode(mode: ProjectorWindowMode | null): void;
  getFrameless(): boolean;
  setFrameless(frameless: boolean): void;

  create(displayId: string, mode: ProjectorWindowMode): W;
  attach(window: W): void;
  load(window: W): Promise<void>;
  applyPlacement(window: W, displayId: string, mode: ProjectorWindowMode): void;
  sendState(window: W): void;
  closeSilently(window: W): Promise<void>;
  notifyMode(mode: ProjectorWindowMode): void;
  notifyClosed(): void;

  /** Переопределение таймаута закрытия (используется в тестах). */
  closeTimeoutMs?: number;
}

/** Создаёт ProjectorWindowHost поверх Electron-совместимых операций. */
export function createProjectorWindowHost<W extends ProjectorCloseableWindow>(
  bindings: ProjectorWindowHostBindings<W>,
): ProjectorWindowHost<W> {
  return {
    get window() {
      return bindings.getWindow();
    },
    set window(value) {
      bindings.setWindow(value);
    },
    get displayId() {
      return bindings.getDisplayId();
    },
    set displayId(value) {
      bindings.setDisplayId(value);
    },
    get mode() {
      return bindings.getMode();
    },
    set mode(value) {
      bindings.setMode(value);
    },
    get frameless() {
      return bindings.getFrameless();
    },
    set frameless(value) {
      bindings.setFrameless(value);
    },
    isDestroyed: (window) => window.isDestroyed(),
    create: (displayId, mode) => bindings.create(displayId, mode),
    attach: (window) => bindings.attach(window),
    load: (window) => bindings.load(window),
    applyPlacement: (window, displayId, mode) =>
      bindings.applyPlacement(window, displayId, mode),
    sendState: (window) => bindings.sendState(window),
    closeSilently: (window) => bindings.closeSilently(window),
    close: (window) => closeProjectorWindowGracefully(window, bindings.closeTimeoutMs),
    destroy: (window) => destroyProjectorWindow(window),
    notifyMode: (mode) => bindings.notifyMode(mode),
    notifyClosed: () => bindings.notifyClosed(),
  };
}
