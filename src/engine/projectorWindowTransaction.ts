/**
 * Транзакционная логика открытия/смены режима окна проекции (BUG-19).
 *
 * Модуль не зависит от Electron: все операции с BrowserWindow передаются
 * через минимальный порт `ProjectorWindowHost<W>`. Это позволяет проверять
 * сценарии ошибок создания/загрузки/размещения и rollback обычными unit-тестами
 * без мокирования всего Electron.
 */
import type { ProjectorWindowMode } from '../types';
import { normalizeProjectorWindowMode } from './projectorWindowSync';

/** Режимы, для которых окно создаётся без рамки. */
export function isFramelessProjectorMode(mode: ProjectorWindowMode): boolean {
  return mode !== 'windowed';
}

export interface ProjectorOpenRequest {
  displayId: string;
  windowMode: ProjectorWindowMode;
}

/**
 * Операции с окном и его состоянием. В main.ts порт замкнут на глобальные
 * ссылки/флаги проекта и реальный BrowserWindow; в тестах — на фейковое окно.
 */
export interface ProjectorWindowHost<W> {
  /** Актуальное окно проекции (null, если окна нет). */
  window: W | null;
  /** Дисплей, на котором фактически находится окно. */
  displayId: string | null;
  /** Фактический режим живого окна. */
  mode: ProjectorWindowMode | null;
  /** Признак актуального окна без рамки. */
  frameless: boolean;

  isDestroyed(window: W): boolean;

  /** Создаёт окно (может бросить исключение). */
  create(displayId: string, mode: ProjectorWindowMode): W;
  /** Навешивает обработчики ready-to-show/closed. */
  attach(window: W): void;
  /** Загружает контент окна (может отклонить промис). */
  load(window: W): Promise<void>;
  /** Применяет геометрию/режим к окну (может бросить исключение). */
  applyPlacement(window: W, displayId: string, mode: ProjectorWindowMode): void;
  /** Отправляет окну актуальное состояние сцены (может бросить исключение). */
  sendState(window: W): void;
  /** Закрывает старое окно при пересоздании, не уведомляя пульт. */
  closeSilently(window: W): Promise<void>;
  /** Закрывает окно, которое больше не является актуальным. */
  close(window: W): void;

  /** Уведомляет пульт о фактическом режиме живого окна. */
  notifyMode(mode: ProjectorWindowMode): void;
  /** Уведомляет пульт о том, что окна проекции больше нет. */
  notifyClosed(): void;
}

export interface ProjectorClosedDecisionInput {
  /** Событие closed пришло от окна, которое сейчас является актуальным. */
  isCurrentWindow: boolean;
  /** Окно закрывается штатным пересозданием (без projector:closed). */
  silentlyClosing: boolean;
}

export interface ProjectorClosedDecision {
  /** Сбрасывать ли ссылки/флаги окна проекции. */
  resetState: boolean;
  /** Отправлять ли пульту уведомление projector:closed. */
  notifyClosed: boolean;
}

/**
 * Решает, что делать при событии closed конкретного окна:
 * - closed от старого (уже заменённого) окна игнорируется полностью —
 *   он не должен сбрасывать состояние нового окна;
 * - штатное закрытие текущего окна сбрасывает состояние и уведомляет пульт;
 * - закрытие текущего окна при пересоздании сбрасывает состояние, но
 *   не отправляет ложное уведомление projector:closed.
 */
export function decideProjectorWindowClosed(
  input: ProjectorClosedDecisionInput,
): ProjectorClosedDecision {
  if (!input.isCurrentWindow) {
    return { resetState: false, notifyClosed: false };
  }
  return {
    resetState: true,
    notifyClosed: !input.silentlyClosing,
  };
}

/** Согласованное состояние «окна нет». */
function resetProjectorWindowState<W>(host: ProjectorWindowHost<W>): void {
  host.window = null;
  host.displayId = null;
  host.mode = null;
  host.frameless = false;
}

/**
 * Закрывает окно, операция с которым не удалась. Сначала окно отвязывается
 * от состояния, чтобы его событие closed не сбросило состояние следующего окна.
 */
function closeFailedProjectorWindow<W>(
  host: ProjectorWindowHost<W>,
  window: W,
): void {
  if (host.window === window) {
    resetProjectorWindowState(host);
  }
  if (!host.isDestroyed(window)) {
    try {
      host.close(window);
    } catch {
      // Окно уже недоступно — ссылки и флаги всё равно уже сброшены.
    }
  }
}

/** Пытается вернуть существующему окну прежнее размещение и режим. */
function attemptProjectorRollback<W>(
  host: ProjectorWindowHost<W>,
  window: W,
  displayId: string,
  mode: ProjectorWindowMode,
): boolean {
  if (host.isDestroyed(window)) return false;
  try {
    host.applyPlacement(window, displayId, mode);
    return true;
  } catch {
    return false;
  }
}

/**
 * Меняет размещение/режим уже открытого окна. Новые displayId/mode становятся
 * фактическим состоянием только после успешного выполнения всех шагов.
 * При ошибке выполняется rollback; если он невозможен — окно закрывается.
 */
function updateExistingProjectorWindow<W>(
  host: ProjectorWindowHost<W>,
  window: W,
  displayId: string,
  nextMode: ProjectorWindowMode,
): boolean {
  const previousDisplayId = host.displayId ?? displayId;
  const previousMode = host.mode;

  try {
    host.applyPlacement(window, displayId, nextMode);
    host.sendState(window);
  } catch {
    const restored =
      previousMode !== null &&
      attemptProjectorRollback(host, window, previousDisplayId, previousMode);
    if (restored) {
      // Пульту не сообщаем запрошенный (новый) режим: окно осталось
      // в прежнем фактическом режиме и на прежнем дисплее.
      return false;
    }
    closeFailedProjectorWindow(host, window);
    host.notifyClosed();
    return false;
  }

  host.window = window;
  host.displayId = displayId;
  host.mode = nextMode;
  host.frameless = isFramelessProjectorMode(nextMode);
  host.notifyMode(nextMode);
  return true;
}

/**
 * Создаёт новое окно. При любой ошибке созданное окно закрывается, ссылки и
 * флаги сбрасываются, а пульт получает корректное уведомление о закрытии.
 */
async function createProjectorWindow<W>(
  host: ProjectorWindowHost<W>,
  displayId: string,
  nextMode: ProjectorWindowMode,
  nextFrameless: boolean,
): Promise<boolean> {
  let created: W | null = null;
  try {
    created = host.create(displayId, nextMode);
    host.window = created;
    host.frameless = nextFrameless;
    host.attach(created);
    await host.load(created);
    host.applyPlacement(created, displayId, nextMode);
    host.sendState(created);
  } catch {
    if (created !== null) {
      closeFailedProjectorWindow(host, created);
    } else {
      resetProjectorWindowState(host);
    }
    // Фактически окна нет: даже если ранее пульт считал его открытым
    // (например, при неудачном пересоздании), состояние синхронизируется.
    host.notifyClosed();
    return false;
  }

  host.window = created;
  host.displayId = displayId;
  host.mode = nextMode;
  host.frameless = nextFrameless;
  host.notifyMode(nextMode);
  return true;
}

/**
 * Транзакционно открывает окно проекции либо меняет дисплей/режим уже
 * открытого окна. Возвращает true только тогда, когда новое состояние
 * действительно применено к живому окну.
 */
export async function executeProjectorWindowOpen<W>(
  host: ProjectorWindowHost<W>,
  request: ProjectorOpenRequest,
): Promise<boolean> {
  const nextMode = normalizeProjectorWindowMode(request.windowMode);
  const nextFrameless = isFramelessProjectorMode(nextMode);
  const existing = host.window;
  const hadLiveExisting = existing !== null && !host.isDestroyed(existing);

  if (existing !== null && !hadLiveExisting) {
    // Устаревшая ссылка на уже уничтоженное окно.
    resetProjectorWindowState(host);
  }

  if (hadLiveExisting && existing !== null && host.frameless !== nextFrameless) {
    // Смена стиля рамки возможна только пересозданием окна.
    try {
      await host.closeSilently(existing);
    } catch {
      if (host.window === existing && !host.isDestroyed(existing)) {
        // Старое окно ещё живо — оставляем его и прежнее состояние без изменений.
        return false;
      }
      resetProjectorWindowState(host);
      host.notifyClosed();
      return false;
    }
    if (host.window === existing) {
      resetProjectorWindowState(host);
    }
  }

  const current = host.window;
  if (current !== null && !host.isDestroyed(current)) {
    return updateExistingProjectorWindow(host, current, request.displayId, nextMode);
  }

  return createProjectorWindow(host, request.displayId, nextMode, nextFrameless);
}
