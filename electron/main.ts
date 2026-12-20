import { app, BrowserWindow, ipcMain, screen } from 'electron';
import type { Display } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import { DEFAULT_SETTINGS } from '../src/types';
import type {
  AppSettings,
  GuideSettings,
  ProjectorDisplayInfo,
  ProjectorOpenParams,
  ProjectorSceneState,
  ProjectorStageDisplayGeometry,
  ProjectorSyncOptions,
  ProjectorWindowMode,
  SavedProject,
  SavedProjectMeta,
  SavedRoomTemplate,
  YarnCatalog,
} from '../src/types';
import { PEKHORKA_CATALOG } from '../src/data/pekhorkaCatalog';
import { createDefaultGuideSettings } from '../src/engine/guideOverlay';
import {
  createEmptyProjectorControlWorkspace,
  decideProjectorControlOpen,
  ProjectorControlSnapshotStore,
  projectorControlCloseTargets,
  type ProjectorControlInitialState,
  type ProjectorControlWorkspacePatch,
} from '../src/engine/projectorControlSync';
import { normalizeProjectorCalibration } from '../src/engine/projectorCalibration';
import {
  computeProjectorWindowGeometry,
  isRectVisibleOnAnyDisplay,
  resolveProjectorDisplay,
} from '../src/engine/projectorDisplay';
import {
  createProjectorStageDisplayGeometry,
  decideProjectorStageGeometryUpdate,
} from '../src/engine/projectorDisplayGeometry';
import { normalizeProjectorWindowMode } from '../src/engine/projectorWindowSync';
import {
  decideProjectorWindowClosed,
  executeProjectorWindowOpen,
  isFramelessProjectorMode,
  type ProjectorWindowHost,
} from '../src/engine/projectorWindowTransaction';
import { closeProjectorWindowGracefully } from '../src/engine/projectorWindowCleanup';
import { createProjectorWindowHost } from '../src/engine/projectorWindowHost';

/** URL Vite dev-сервера (задаётся скриптом dev:electron). */
const DEV_SERVER_URL = process.env.VITE_DEV_SERVER_URL;

let mainWindow: BrowserWindow | null = null;

/* ------------------------------------------------------------------ */
/*  Многоэкранный проектор 2.0                                         */
/* ------------------------------------------------------------------ */

/** Окно проекции (создаётся/обновляется через projector:open). */
let projectorWindow: BrowserWindow | null = null;
/** Дисплей, на котором открыто окно проекции. */
let projectorDisplayId: string | null = null;
/** Текущий режим окна проекции (для смены стиля рамки). */
let projectorMode: ProjectorWindowMode | null = null;
/** Признак окна без рамки (frame: false) — меняется только пересозданием окна. */
let projectorFrameless = false;
/** Окна, закрываемые при пересоздании: их closed не шлёт ложное «закрыто». */
const silentProjectorClosures = new WeakSet<BrowserWindow>();
/**
 * Последняя учтённая геометрия фактического дисплея для каждого окна Stage
 * (дедупликация move/resize/display-metrics-changed, BUG-23).
 */
const projectorStageDisplayGeometries = new WeakMap<
  BrowserWindow,
  ProjectorStageDisplayGeometry
>();

/**
 * Фактический режим каждого созданного окна проекции: передаётся в URL
 * загрузки (?windowMode=), чтобы сцена сразу знала режим окна
 * (перетаскивание доступно только в borderless).
 */
const projectorWindowModes = new WeakMap<BrowserWindow, ProjectorWindowMode>();
/** Последнее состояние сцены (отдаётся окну проекции по запросу). */
let lastProjectorState: ProjectorSceneState | null = null;

/* ------------------------------------------------------------------ */
/*  Отдельное окно пульта Проектора 2.0 (BUG-20)                       */
/* ------------------------------------------------------------------ */

/** Окно пульта (создаётся по projectorControl:open, закрывается пользователем). */
let controlWindow: BrowserWindow | null = null;
/** Кэш снимка данных пульта с монотонной ревизией. */
const controlSnapshotStore = new ProjectorControlSnapshotStore();
/** Ожидают ответа запросы свежего снимка у главного окна. */
const pendingControlPublish: Array<(initial: ProjectorControlInitialState) => void> = [];

/** Безопасно шлёт сообщение в окно пульта (окно может быть уже закрыто). */
function sendToControlWindow(channel: string, ...args: unknown[]): void {
  if (!controlWindow || controlWindow.isDestroyed()) return;
  try {
    controlWindow.webContents.send(channel, ...args);
  } catch {
    // Окно пульта закрывается — уведомление не критично.
  }
}

/** Уведомляет главное окно об открытии/закрытии пульта. */
function notifyControlOpenChanged(open: boolean): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  try {
    mainWindow.webContents.send('projectorControl:openChanged', open);
  } catch {
    // Главное окно закрывается — уведомление не критично.
  }
}

/**
 * Запрашивает у главного окна свежий снимок данных (главное окно —
 * источник истины). Таймаут защищает от зависания, если окно занято
 * или уже закрыто: возвращается кэшированный снимок.
 */
function requestControlPublishFromMainWindow(
  timeoutMs = 2000,
): Promise<ProjectorControlInitialState> {
  const cached: ProjectorControlInitialState = {
    snapshot: controlSnapshotStore.current(),
    scene: lastProjectorState,
  };
  if (!mainWindow || mainWindow.isDestroyed()) return Promise.resolve(cached);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (initial: ProjectorControlInitialState): void => {
      if (settled) return;
      settled = true;
      const index = pendingControlPublish.indexOf(finish);
      if (index >= 0) pendingControlPublish.splice(index, 1);
      clearTimeout(timer);
      resolve(initial);
    };
    const timer = setTimeout(() => finish(cached), timeoutMs);
    pendingControlPublish.push(finish);
    try {
      mainWindow?.webContents.send('projectorControl:publishRequest');
    } catch {
      finish(cached);
    }
  });
}

/** Описание одного Electron-дисплея для IPC и геометрии окна. */
function toProjectorDisplayInfo(display: Display, index: number): ProjectorDisplayInfo {
  const primaryId = screen.getPrimaryDisplay().id;
  const bounds = {
    x: display.bounds.x,
    y: display.bounds.y,
    width: display.bounds.width,
    height: display.bounds.height,
  };
  return {
    id: String(display.id),
    label: display.label && display.label.trim() !== '' ? display.label : `Экран ${index + 1}`,
    bounds,
    size: {
      width: display.size?.width ?? bounds.width,
      height: display.size?.height ?? bounds.height,
    },
    workArea: {
      x: display.workArea.x,
      y: display.workArea.y,
      width: display.workArea.width,
      height: display.workArea.height,
    },
    scaleFactor: display.scaleFactor > 0 ? display.scaleFactor : 1,
    isPrimary: display.id === primaryId,
  };
}

/** Человекочитаемый список подключённых дисплеев. */
function listProjectorDisplays(): ProjectorDisplayInfo[] {
  return screen.getAllDisplays().map((display, index) => toProjectorDisplayInfo(display, index));
}

/** Находит дисплей по идентификатору (fallback — первичный/первый доступный). */
function findProjectorDisplay(displayId: string | null): Display {
  const displays = screen.getAllDisplays();
  const infos = displays.map((display, index) => toProjectorDisplayInfo(display, index));
  const resolved = resolveProjectorDisplay(infos, displayId);
  if (resolved) {
    const found = displays.find((display) => String(display.id) === resolved.id);
    if (found) return found;
  }
  return screen.getPrimaryDisplay();
}

/** Согласованно сбрасывает ссылки и флаги окна проекции. */
function resetProjectorWindowState(): void {
  projectorWindow = null;
  projectorDisplayId = null;
  projectorMode = null;
  projectorFrameless = false;
}

/**
 * Фактическая геометрия дисплея под окном проекции: screen.getDisplayMatching
 * по текущим bounds окна (bounds в DIP + scaleFactor). null — окна нет.
 */
function resolveProjectorStageDisplayGeometry(
  window: BrowserWindow | null,
): ProjectorStageDisplayGeometry | null {
  if (!window || window.isDestroyed()) return null;
  try {
    const display = screen.getDisplayMatching(window.getBounds());
    return createProjectorStageDisplayGeometry(
      String(display.id),
      display.bounds,
      display.scaleFactor,
    );
  } catch {
    return null;
  }
}

/**
 * Читает фактическую геометрию Stage и обновляет кэш без отправки события
 * (используется IPC-запросом Stage при монтировании). Возвращает актуальное
 * значение; одинаковые значения не создают новых объектов.
 */
function readProjectorStageDisplayGeometry(
  window: BrowserWindow | null,
): ProjectorStageDisplayGeometry | null {
  const incoming = resolveProjectorStageDisplayGeometry(window);
  if (!window || !incoming) return incoming;
  const previous = projectorStageDisplayGeometries.get(window) ?? null;
  const decision = decideProjectorStageGeometryUpdate(previous, incoming);
  if (decision.changed && decision.geometry) {
    projectorStageDisplayGeometries.set(window, decision.geometry);
    projectorDisplayId = decision.geometry.displayId;
  }
  return decision.geometry;
}

/**
 * Уведомляет Stage Window об изменении фактического дисплея/его bounds.
 * Дедупликация: move внутри того же дисплея и повторные события с теми же
 * displayId/bounds/scaleFactor не отправляют IPC и не запускают цикл
 * move → IPC → resize → move.
 */
function notifyProjectorStageDisplayGeometry(window: BrowserWindow | null): void {
  if (!window || window.isDestroyed()) return;
  const incoming = resolveProjectorStageDisplayGeometry(window);
  if (!incoming) return;
  const previous = projectorStageDisplayGeometries.get(window) ?? null;
  const decision = decideProjectorStageGeometryUpdate(previous, incoming);
  if (!decision.changed || !decision.geometry) return;
  projectorStageDisplayGeometries.set(window, decision.geometry);
  projectorDisplayId = decision.geometry.displayId;
  try {
    window.webContents.send('projector:displayGeometry', decision.geometry);
  } catch {
    // Окно проекции закрывается — уведомление не критично.
  }
}

/**
 * Безопасно уведомляет о фактическом режиме проекции главное окно,
 * окно проекции и окно пульта (drag-область показывается только в borderless).
 */
function notifyProjectorModeChanged(mode: ProjectorWindowMode): void {
  for (const target of [mainWindow, projectorWindow, controlWindow]) {
    if (!target || target.isDestroyed()) continue;
    try {
      target.webContents.send('projector:windowModeChanged', mode);
    } catch {
      // Окно уже закрывается — уведомление не критично.
    }
  }
}

/** Безопасно уведомляет главное окно и пульт о закрытии окна проекции. */
function notifyProjectorClosed(): void {
  for (const target of [mainWindow, controlWindow]) {
    if (!target || target.isDestroyed()) continue;
    try {
      target.webContents.send('projector:closed');
    } catch {
      // Окно уже закрывается — уведомление не критично.
    }
  }
}

/** Уведомляет главное окно (пульт) о фактическом режиме окна проекции. */
function setProjectorMode(mode: ProjectorWindowMode | null): void {
  if (projectorMode === mode) return;
  projectorMode = mode;
  if (mode !== null) {
    notifyProjectorModeChanged(mode);
  }
}

/**
 * Размещает окно проекции на дисплее по выбранному режиму:
 * windowed — обычное окно с рамкой по центру дисплея;
 * borderless — без рамки на весь дисплей (можно двигать/подгонять);
 * fullscreen — координаты дисплея, затем setFullScreen(true) и frame: false.
 *
 * Стиль рамки задаётся при создании окна (Electron не меняет frame на лету),
 * поэтому здесь только координаты и полноэкранный режим.
 */
function applyProjectorPlacement(
  window: BrowserWindow,
  display: Display,
  mode: ProjectorWindowMode,
): void {
  const info = toProjectorDisplayInfo(display, 0);
  const geometry = computeProjectorWindowGeometry(info, mode);
  if (mode === 'windowed') {
    if (window.isFullScreen()) window.setFullScreen(false);
    // Задаём размер именно области содержимого, чтобы пропорции canvas
    // совпадали с пропорциями дисплея, а не искажались рамкой окна.
    window.setContentSize(geometry.contentWidth, geometry.contentHeight, false);
    const outer = window.getBounds();
    const work = info.workArea;
    const x = Math.round(work.x + (work.width - outer.width) / 2);
    const y = Math.round(work.y + (work.height - outer.height) / 2);
    window.setPosition(x, y, false);
    return;
  }

  if (mode === 'borderless') {
    if (window.isFullScreen()) window.setFullScreen(false);
    window.setBounds({
      x: geometry.x,
      y: geometry.y,
      width: geometry.width,
      height: geometry.height,
    });
    return;
  }

  /* fullscreen: при переносе на другой дисплей выходим из старого
     полноэкранного режима, задаём bounds нового дисплея и включаем фулскрин. */
  if (window.isFullScreen()) window.setFullScreen(false);
  window.setBounds({
    x: geometry.x,
    y: geometry.y,
    width: geometry.width,
    height: geometry.height,
  });
  window.setFullScreen(true);
}

/** URL окна проекции: тот же dev-сервер или файл приложения с ?mode=projector. */
async function loadProjectorContent(
  window: BrowserWindow,
  mode: ProjectorWindowMode | null,
): Promise<void> {
  const search =
    mode === null ? 'mode=projector' : `mode=projector&windowMode=${mode}`;
  if (DEV_SERVER_URL) {
    await window.loadURL(`${DEV_SERVER_URL}?${search}`);
  } else {
    await window.loadFile(path.join(__dirname, '..', '..', 'dist', 'index.html'), {
      search,
    });
  }
}

/** URL окна пульта (?mode=projector-control). */
async function loadProjectorControlContent(window: BrowserWindow): Promise<void> {
  if (DEV_SERVER_URL) {
    await window.loadURL(`${DEV_SERVER_URL}?mode=projector-control`);
  } else {
    await window.loadFile(path.join(__dirname, '..', '..', 'dist', 'index.html'), {
      search: 'mode=projector-control',
    });
  }
}

/**
 * Открывает отдельное системное окно пульта Проектора 2.0 либо активирует
 * уже открытое (повторный запрос не создаёт дубликат). Возвращает false,
 * если renderer не загрузился: окно закрывается, состояние сбрасывается,
 * а кнопка «Проектор» остаётся работоспособной для повторной попытки.
 */
async function openProjectorControlWindow(): Promise<boolean> {
  const existing =
    controlWindow && !controlWindow.isDestroyed() ? controlWindow : null;
  if (decideProjectorControlOpen(existing !== null) === 'activate' && existing) {
    if (existing.isMinimized()) existing.restore();
    existing.focus();
    return true;
  }

  const window = new BrowserWindow({
    width: 1180,
    height: 840,
    minWidth: 940,
    minHeight: 640,
    title: 'TuftLab — Проектор 2.0',
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });
  controlWindow = window;

  window.once('ready-to-show', () => {
    if (!window.isDestroyed()) window.show();
  });
  window.on('closed', () => {
    /* Пульт закрывает только себя: окно проекции и главное окно не трогаем. */
    if (controlWindow !== window) return;
    controlWindow = null;
    notifyControlOpenChanged(false);
  });

  notifyControlOpenChanged(true);
  try {
    await loadProjectorControlContent(window);
  } catch {
    if (!window.isDestroyed()) window.destroy();
    return false;
  }
  return true;
}

/** Создаёт новое BrowserWindow проекции с начальной геометрией. */
function createProjectorBrowserWindow(
  displayId: string,
  mode: ProjectorWindowMode,
): BrowserWindow {
  const display = findProjectorDisplay(displayId);
  const frameless = isFramelessProjectorMode(mode);
  const initialGeometry = computeProjectorWindowGeometry(
    toProjectorDisplayInfo(display, 0),
    mode,
  );
  return new BrowserWindow({
    x: initialGeometry.x,
    y: initialGeometry.y,
    width: initialGeometry.contentWidth,
    height: initialGeometry.contentHeight,
    frame: !frameless,
    autoHideMenuBar: true,
    title: 'TuftLab — Проектор',
    backgroundColor: '#000000',
    show: false,
    useContentSize: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });
}

/**
 * Навешивает обработчики окна проекции. Событие closed от старого окна
 * (заменённого при пересоздании) игнорируется и не сбрасывает состояние
 * нового окна; закрытие при пересоздании не шлёт ложное projector:closed.
 */
function attachProjectorWindowHandlers(window: BrowserWindow): void {
  window.once('ready-to-show', () => {
    if (!window.isDestroyed()) window.show();
  });
  /* Перемещение окна между уже подключёнными мониторами не обязано
     генерировать display-* события: определяем фактический дисплей сами.
     Дедупликация выше отбрасывает move внутри того же дисплея. */
  const handleDisplayGeometryChange = (): void => {
    notifyProjectorStageDisplayGeometry(window);
  };
  window.on('move', handleDisplayGeometryChange);
  window.on('moved', handleDisplayGeometryChange);
  window.on('resize', handleDisplayGeometryChange);
  window.on('closed', () => {
    projectorStageDisplayGeometries.delete(window);
    const silentlyClosing = silentProjectorClosures.has(window);
    silentProjectorClosures.delete(window);
    const decision = decideProjectorWindowClosed({
      isCurrentWindow: projectorWindow === window,
      silentlyClosing,
    });
    if (!decision.resetState) return;
    resetProjectorWindowState();
    if (decision.notifyClosed) {
      notifyProjectorClosed();
    }
  });
}

/**
 * Порт транзакционной логики на реальные BrowserWindow и глобальное
 * состояние окна проекции в main-процессе.
 */
function createProjectorTransactionHost(): ProjectorWindowHost<BrowserWindow> {
  return createProjectorWindowHost<BrowserWindow>({
    getWindow: () => projectorWindow,
    setWindow: (window) => {
      projectorWindow = window;
    },
    getDisplayId: () => projectorDisplayId,
    setDisplayId: (displayId) => {
      projectorDisplayId = displayId;
    },
    getMode: () => projectorMode,
    setMode: (mode) => {
      projectorMode = mode;
    },
    getFrameless: () => projectorFrameless,
    setFrameless: (frameless) => {
      projectorFrameless = frameless;
    },
    create: (displayId, mode) => {
      const window = createProjectorBrowserWindow(displayId, mode);
      projectorWindowModes.set(window, mode);
      return window;
    },
    attach: (window) => attachProjectorWindowHandlers(window),
    load: (window) => loadProjectorContent(window, projectorWindowModes.get(window) ?? null),
    applyPlacement: (window, displayId, mode) => {
      const display = findProjectorDisplay(displayId);
      applyProjectorPlacement(window, display, mode);
      /* Перенос/пересоздание окна по команде пульта: сразу сообщаем Stage
         фактический дисплей (дубликаты отсеются дедупликацией). */
      notifyProjectorStageDisplayGeometry(window);
    },
    sendState: (window) => {
      if (lastProjectorState) {
        window.webContents.send('projector:state', lastProjectorState);
      }
    },
    closeSilently: (window) => closeProjectorWindowSilently(window),
    notifyMode: (mode) => notifyProjectorModeChanged(mode),
    notifyClosed: () => notifyProjectorClosed(),
  });
}

/**
 * Создаёт окно проекции либо обновляет уже открытое (режим/дисплей)
 * транзакционно: при любой ошибке новое окно закрывается, состояние
 * откатывается или сбрасывается, а пульт получает фактический результат.
 */
async function openProjectorWindow(params: ProjectorOpenParams): Promise<boolean> {
  return executeProjectorWindowOpen(createProjectorTransactionHost(), {
    displayId: params.displayId,
    windowMode: params.windowMode,
  });
}

/**
 * Закрывает окно проекции без уведомления пульта (пересоздание окна).
 * Даже при таймауте/ошибке close окно принудительно уничтожается и
 * отвязывается от состояния, чтобы не осталось «призрачного» окна.
 */
async function closeProjectorWindowSilently(target: BrowserWindow): Promise<void> {
  if (target.isDestroyed()) {
    if (projectorWindow === target) resetProjectorWindowState();
    return;
  }

  silentProjectorClosures.add(target);
  try {
    await closeProjectorWindowGracefully(target);
  } catch {
    // close() выбросил — ниже выполним принудительное уничтожение.
  } finally {
    silentProjectorClosures.delete(target);
  }

  if (projectorWindow === target) resetProjectorWindowState();
  if (!target.isDestroyed()) {
    try {
      target.destroy();
    } catch {
      // Окно уже закрыто — состояние всё равно согласовано.
    }
  }
}

/** Закрывает окно проекции (главное окно уведомляется событием). */
function closeProjectorWindow(): void {
  if (projectorWindow && !projectorWindow.isDestroyed()) {
    projectorWindow.close();
  }
}

/** Выход из фулскрина: окно остаётся без рамки на том же дисплее. */
function exitProjectorFullscreen(): boolean {
  if (!projectorWindow || projectorWindow.isDestroyed()) return false;
  if (!projectorWindow.isFullScreen()) return false;
  const display = findProjectorDisplay(projectorDisplayId);
  projectorWindow.setFullScreen(false);
  applyProjectorPlacement(projectorWindow, display, 'borderless');
  notifyProjectorStageDisplayGeometry(projectorWindow);
  setProjectorMode('borderless');
  return true;
}

/** Уведомляет окна о смене списка/параметров дисплеев. */
function notifyProjectorDisplaysChanged(): void {
  for (const target of [mainWindow, projectorWindow, controlWindow]) {
    if (!target || target.isDestroyed()) continue;
    try {
      target.webContents.send('projector:displaysChanged');
    } catch {
      // Окно уже закрывается — уведомление не критично.
    }
  }
  /* Stage получает актуальные bounds текущего дисплея (DIP), если они изменились. */
  notifyProjectorStageDisplayGeometry(
    projectorWindow && !projectorWindow.isDestroyed() ? projectorWindow : null,
  );
}

/**
 * Если выбранный дисплей отключён или окно оказалось вне всех дисплеев —
 * безопасно переносит окно на первичный/первый доступный дисплей.
 */
function ensureProjectorWindowOnAvailableDisplay(): void {
  if (!projectorWindow || projectorWindow.isDestroyed()) return;
  const infos = listProjectorDisplays();
  const current = resolveProjectorDisplay(infos, projectorDisplayId);
  const bounds = projectorWindow.getBounds();
  const stillOnCurrent =
    projectorDisplayId !== null &&
    infos.some((display) => display.id === projectorDisplayId) &&
    isRectVisibleOnAnyDisplay(bounds, infos);
  if (stillOnCurrent || !current) return;
  const display = findProjectorDisplay(current.id);
  projectorDisplayId = String(display.id);
  applyProjectorPlacement(projectorWindow, display, projectorMode ?? 'windowed');
  notifyProjectorStageDisplayGeometry(projectorWindow);
}

/* ------------------------------------------------------------------ */
/*  Пути к файлам локальной базы (<userData>)                          */
/* ------------------------------------------------------------------ */

/** Полный путь к файлу настроек: <userData>/settings.json */
function getSettingsPath(): string {
  return path.join(app.getPath('userData'), 'settings.json');
}

/** Полный путь к каталогу пряжи: <userData>/catalog.json */
function getCatalogPath(): string {
  return path.join(app.getPath('userData'), 'catalog.json');
}

/** Директория проектов: <userData>/projects */
function getProjectsDir(): string {
  return path.join(app.getPath('userData'), 'projects');
}

/** Идентификатор проекта допускает только безопасные символы (защита от path traversal). */
function sanitizeProjectId(id: unknown): string | null {
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) {
    return null;
  }
  return id;
}

/* ------------------------------------------------------------------ */
/*  Настройки                                                          */
/* ------------------------------------------------------------------ */

/** Числовые поля настроек (копируются из файла при условии finite). */
const NUMERIC_SETTING_KEYS: readonly (keyof AppSettings)[] = [
  'strands',
  'pileHeightMm',
  'yarnGramsPerM2',
  'yarnDensityFactor',
  'yarnWastePercent',
  'fabricPricePerM2',
  'fabricFrameAllowanceCm',
  'backingPricePerM2',
  'gluePricePerM2',
  'glueConsumptionKgPerM2',
  'gluePricePerKg',
  'miscCost',
  'laborHoursPerM2',
  'laborFixedHours',
  'hourlyRate',
  'markupPercent',
];

/** Строковые поля настройек с проверкой по списку допустимых значений. */
const ENUM_SETTING_KEYS: readonly { key: keyof AppSettings; allowed: readonly string[] }[] = [
  { key: 'currency', allowed: ['BYN', 'RUB', 'USD'] },
  { key: 'selectedLineId', allowed: [] }, // любая непустая строка
  { key: 'yarnDensityMode', allowed: ['formula', 'manual'] },
  { key: 'yarnWriteoffMode', allowed: ['grams', 'skeins'] },
  { key: 'glueMode', allowed: ['area', 'weight'] },
];

/** Приводит произвольный JSON к типу AppSettings, недостающие поля берутся из дефолта. */
function normalizeSettings(raw: Partial<AppSettings>): AppSettings {
  const settings: AppSettings = {
    ...DEFAULT_SETTINGS,
    exchangeRates: { ...DEFAULT_SETTINGS.exchangeRates },
  };
  const source = raw as Record<string, unknown>;

  for (const key of NUMERIC_SETTING_KEYS) {
    const value = source[key];
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
      (settings as unknown as Record<string, unknown>)[key] = value;
    }
  }

  for (const entry of ENUM_SETTING_KEYS) {
    const value = source[entry.key];
    if (typeof value !== 'string' || value.length === 0) continue;
    if (entry.allowed.length > 0 && !entry.allowed.includes(value)) continue;
    (settings as unknown as Record<string, unknown>)[entry.key] = value;
  }

  const rates = source.exchangeRates;
  if (typeof rates === 'object' && rates !== null) {
    const record = rates as Record<string, unknown>;
    for (const code of ['RUB', 'USD'] as const) {
      const value = record[code];
      if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
        settings.exchangeRates[code] = value;
      }
    }
    settings.exchangeRates.BYN = 1;
  }
  settings.projectorCalibration = normalizeProjectorCalibration(source.projectorCalibration);
  return settings;
}

function readSettings(): AppSettings {
  try {
    const raw = fs.readFileSync(getSettingsPath(), 'utf8');
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) {
      return { ...DEFAULT_SETTINGS };
    }
    return normalizeSettings(parsed as Partial<AppSettings>);
  } catch {
    // Файла ещё нет либо он повреждён — отдаём дефолтные настройки.
    return { ...DEFAULT_SETTINGS };
  }
}

function writeSettings(settings: AppSettings): void {
  const file = getSettingsPath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(settings, null, 2), 'utf8');
}

/* ------------------------------------------------------------------ */
/*  Каталог пряжи                                                      */
/* ------------------------------------------------------------------ */

/** Минимальная проверка структуры каталога; битые записи отбрасываются. */
function normalizeCatalog(raw: unknown): YarnCatalog | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const linesRaw = (raw as { lines?: unknown }).lines;
  if (!Array.isArray(linesRaw)) return null;

  const lines: YarnCatalog['lines'] = [];
  for (const lineRaw of linesRaw) {
    if (typeof lineRaw !== 'object' || lineRaw === null) continue;
    const line = lineRaw as Record<string, unknown>;
    if (typeof line.id !== 'string' || line.id === '') continue;
    if (typeof line.name !== 'string' || line.name === '') continue;
    const shadesRaw = Array.isArray(line.shades) ? line.shades : [];
    const shades: YarnCatalog['lines'][number]['shades'] = [];
    for (const shadeRaw of shadesRaw) {
      if (typeof shadeRaw !== 'object' || shadeRaw === null) continue;
      const shade = shadeRaw as Record<string, unknown>;
      if (typeof shade.id !== 'string' || shade.id === '') continue;
      if (typeof shade.number !== 'string') continue;
      if (typeof shade.name !== 'string') continue;
      if (typeof shade.hex !== 'string') continue;
      shades.push({
        id: shade.id,
        lineId: typeof shade.lineId === 'string' ? shade.lineId : line.id,
        number: shade.number,
        name: shade.name,
        hex: shade.hex,
        priceByn:
          typeof shade.priceByn === 'number' && Number.isFinite(shade.priceByn) && shade.priceByn >= 0
            ? shade.priceByn
            : typeof line.basePriceByn === 'number' && Number.isFinite(line.basePriceByn)
              ? line.basePriceByn
              : 0,
      });
    }
    lines.push({
      id: line.id,
      name: line.name,
      skeinWeightG:
        typeof line.skeinWeightG === 'number' && Number.isFinite(line.skeinWeightG) && line.skeinWeightG > 0
          ? line.skeinWeightG
          : 100,
      skeinLengthM:
        typeof line.skeinLengthM === 'number' && Number.isFinite(line.skeinLengthM) && line.skeinLengthM > 0
          ? line.skeinLengthM
          : 200,
      strandRange: typeof line.strandRange === 'string' ? line.strandRange : '1–2',
      basePriceByn:
        typeof line.basePriceByn === 'number' && Number.isFinite(line.basePriceByn) && line.basePriceByn >= 0
          ? line.basePriceByn
          : 0,
      shades,
    });
  }
  return lines.length > 0 ? { lines } : null;
}

/** Читает catalog.json; при первом запуске засевает его из пакета (PEKHORKA_CATALOG). */
function readCatalog(): YarnCatalog | null {
  try {
    const raw = fs.readFileSync(getCatalogPath(), 'utf8');
    const parsed: unknown = JSON.parse(raw);
    const normalized = normalizeCatalog(parsed);
    if (normalized) return normalized;
  } catch {
    // Файла ещё нет — засеваем стартовым справочником ниже.
  }
  writeCatalog(PEKHORKA_CATALOG);
  return PEKHORKA_CATALOG;
}

function writeCatalog(catalog: YarnCatalog): void {
  const file = getCatalogPath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(catalog, null, 2), 'utf8');
}

/* ------------------------------------------------------------------ */
/*  Проекты                                                            */
/* ------------------------------------------------------------------ */

/** Извлекает краткую карточку проекта из полного JSON. */
function toProjectMeta(project: SavedProject): SavedProjectMeta {
  return {
    id: project.id,
    name: typeof project.name === 'string' ? project.name : 'Проект',
    updatedAt: typeof project.updatedAt === 'string' ? project.updatedAt : '',
    thumbnailDataUrl: typeof project.thumbnailDataUrl === 'string' ? project.thumbnailDataUrl : null,
    widthCm: typeof project.widthCm === 'number' ? project.widthCm : 0,
    heightCm: typeof project.heightCm === 'number' ? project.heightCm : 0,
    priceByn: project.estimate && typeof project.estimate.priceByn === 'number' ? project.estimate.priceByn : 0,
  };
}

/** Читает все проекты и сортирует по дате обновления (свежие сверху). */
function listProjectMetas(): SavedProjectMeta[] {
  const dir = getProjectsDir();
  const metas: SavedProjectMeta[] = [];
  let entries: string[];
  try {
    entries = fs.readdirSync(dir);
  } catch {
    return [];
  }
  for (const entry of entries) {
    if (!entry.endsWith('.json')) continue;
    try {
      const raw = fs.readFileSync(path.join(dir, entry), 'utf8');
      const parsed: unknown = JSON.parse(raw);
      if (typeof parsed !== 'object' || parsed === null) continue;
      const project = parsed as SavedProject;
      if (typeof project.id !== 'string' || sanitizeProjectId(project.id) === null) continue;
      metas.push(toProjectMeta(project));
    } catch {
      // Повреждённый файл проекта пропускаем.
    }
  }
  metas.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
  return metas;
}

function readProject(id: string): SavedProject | null {
  const safeId = sanitizeProjectId(id);
  if (safeId === null) return null;
  try {
    const raw = fs.readFileSync(path.join(getProjectsDir(), `${safeId}.json`), 'utf8');
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return null;
    const project = parsed as SavedProject;
    return project.id === safeId ? project : null;
  } catch {
    return null;
  }
}

function writeProject(project: SavedProject): boolean {
  const safeId = sanitizeProjectId(project.id);
  if (safeId === null) return false;
  const dir = getProjectsDir();
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${safeId}.json`), JSON.stringify(project, null, 2), 'utf8');
  return true;
}

function deleteProject(id: string): boolean {
  const safeId = sanitizeProjectId(id);
  if (safeId === null) return false;
  try {
    fs.unlinkSync(path.join(getProjectsDir(), `${safeId}.json`));
    return true;
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------ */
/*  Фото-шаблоны комнат («Примерка в интерьере»)                       */
/* ------------------------------------------------------------------ */

/** Полный путь к базе шаблонов: <userData>/room-templates.json */
function getRoomTemplatesPath(): string {
  return path.join(app.getPath('userData'), 'room-templates.json');
}

/** Проверяет, что значение — точка с конечными координатами. */
function isPoint(value: unknown): value is { x: number; y: number } {
  if (typeof value !== 'object' || value === null) return false;
  const point = value as { x?: unknown; y?: unknown };
  return typeof point.x === 'number' && Number.isFinite(point.x)
    && typeof point.y === 'number' && Number.isFinite(point.y);
}

/** Минимальная проверка структуры шаблона; битые записи отбрасываются. */
function normalizeRoomTemplate(raw: unknown): SavedRoomTemplate | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const record = raw as Record<string, unknown>;
  if (typeof record.id !== 'string' || sanitizeProjectId(record.id) === null) return null;
  if (typeof record.name !== 'string' || record.name.trim().length === 0) return null;
  if (record.mode !== 'floor' && record.mode !== 'wall') return null;
  if (typeof record.imageDataUrl !== 'string' || !record.imageDataUrl.startsWith('data:')) {
    return null;
  }
  const cornersRaw = record.corners;
  if (!Array.isArray(cornersRaw) || cornersRaw.length !== 4 || !cornersRaw.every(isPoint)) {
    return null;
  }

  const shadowIntensity =
    typeof record.shadowIntensity === 'number' && Number.isFinite(record.shadowIntensity)
      ? Math.min(100, Math.max(0, record.shadowIntensity))
      : 40;
  const brightness =
    typeof record.brightness === 'number' && Number.isFinite(record.brightness)
      ? Math.min(140, Math.max(60, record.brightness))
      : 100;

  return {
    id: record.id,
    name: record.name.slice(0, 120),
    mode: record.mode,
    imageDataUrl: record.imageDataUrl,
    corners: cornersRaw.map((point) => ({ x: point.x, y: point.y })),
    shadowIntensity,
    brightness,
  };
}

/** Читает базу шаблонов; повреждённый файл → пустой список. */
function readRoomTemplates(): SavedRoomTemplate[] {
  try {
    const raw = fs.readFileSync(getRoomTemplatesPath(), 'utf8');
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map(normalizeRoomTemplate)
      .filter((template): template is SavedRoomTemplate => template !== null);
  } catch {
    return [];
  }
}

function writeRoomTemplates(templates: SavedRoomTemplate[]): void {
  const file = getRoomTemplatesPath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(templates, null, 2), 'utf8');
}

/** Создаёт или обновляет шаблон в базе (по id). */
function saveRoomTemplate(template: SavedRoomTemplate): boolean {
  const normalized = normalizeRoomTemplate(template);
  if (normalized === null) return false;
  const list = readRoomTemplates();
  const index = list.findIndex((item) => item.id === normalized.id);
  if (index >= 0) {
    list[index] = normalized;
  } else {
    list.push(normalized);
  }
  writeRoomTemplates(list);
  return true;
}

/** Удаляет шаблон по id; true, если найден и удалён. */
function deleteRoomTemplate(id: string): boolean {
  const safeId = sanitizeProjectId(id);
  if (safeId === null) return false;
  const list = readRoomTemplates();
  const next = list.filter((item) => item.id !== safeId);
  if (next.length === list.length) return false;
  writeRoomTemplates(next);
  return true;
}

/* ------------------------------------------------------------------ */
/*  IPC                                                                */
/* ------------------------------------------------------------------ */

function registerIpcHandlers(): void {
  ipcMain.handle('storage:getSettings', (): AppSettings => readSettings());
  ipcMain.handle(
    'storage:saveSettings',
    (_event, settings: AppSettings): boolean => {
      writeSettings(normalizeSettings(settings));
      return true;
    },
  );
  ipcMain.handle('storage:getCatalog', (): YarnCatalog | null => readCatalog());
  ipcMain.handle(
    'storage:saveCatalog',
    (_event, catalog: YarnCatalog): boolean => {
      const normalized = normalizeCatalog(catalog);
      if (!normalized) return false;
      writeCatalog(normalized);
      return true;
    },
  );
  ipcMain.handle('projects:list', (): SavedProjectMeta[] => listProjectMetas());
  ipcMain.handle('projects:load', (_event, id: string): SavedProject | null => readProject(id));
  ipcMain.handle(
    'projects:save',
    (_event, project: SavedProject): boolean => {
      if (typeof project !== 'object' || project === null) return false;
      return writeProject(project);
    },
  );
  ipcMain.handle('projects:delete', (_event, id: string): boolean => deleteProject(id));

  /* ---- Фото-шаблоны комнат («Примерка в интерьере») ---- */
  ipcMain.handle('rooms:list', (): SavedRoomTemplate[] => readRoomTemplates());
  ipcMain.handle(
    'rooms:save',
    (_event, template: SavedRoomTemplate): boolean => {
      if (typeof template !== 'object' || template === null) return false;
      return saveRoomTemplate(template);
    },
  );
  ipcMain.handle('rooms:delete', (_event, id: string): boolean => deleteRoomTemplate(id));

  /* ---- Многоэкранный проектор 2.0 ---- */
  ipcMain.handle('projector:getDisplays', (): ProjectorDisplayInfo[] => listProjectorDisplays());
  ipcMain.handle(
    'projector:getDisplayGeometry',
    (event): ProjectorStageDisplayGeometry | null => {
      if (!projectorWindow || projectorWindow.isDestroyed()) return null;
      if (event.sender.id !== projectorWindow.webContents.id) return null;
      return readProjectorStageDisplayGeometry(projectorWindow);
    },
  );
  ipcMain.handle(
    'projector:open',
    async (_event, params: ProjectorOpenParams): Promise<boolean> => {
      if (typeof params !== 'object' || params === null) return false;
      const windowMode = normalizeProjectorWindowMode(params.windowMode);
      const displayId = typeof params.displayId === 'string' ? params.displayId : '';
      try {
        return await openProjectorWindow({ displayId, windowMode });
      } catch {
        return false;
      }
    },
  );
  ipcMain.handle(
    'projector:setWindowMode',
    async (_event, mode: ProjectorWindowMode): Promise<boolean> => {
      if (!projectorWindow || projectorWindow.isDestroyed()) return false;
      try {
        return await openProjectorWindow({
          displayId: projectorDisplayId ?? '',
          windowMode: normalizeProjectorWindowMode(mode),
        });
      } catch {
        return false;
      }
    },
  );
  ipcMain.handle(
    'projector:syncState',
    (_event, state: ProjectorSceneState, options?: ProjectorSyncOptions): boolean => {
      if (typeof state !== 'object' || state === null) return false;
      lastProjectorState = state;
      let delivered = false;
      if (
        projectorWindow &&
        !projectorWindow.isDestroyed() &&
        options?.skipStage !== true
      ) {
        projectorWindow.webContents.send('projector:state', state);
        delivered = true;
      }
      /* Окно пульта получает сцены только от главного окна: собственная
         команда пульта не возвращается ему эхом (нет циклической
         синхронизации, BUG-20). */
      const senderIsControl =
        controlWindow !== null &&
        !controlWindow.isDestroyed() &&
        _event.sender.id === controlWindow.webContents.id;
      if (
        controlWindow &&
        !controlWindow.isDestroyed() &&
        options?.skipControl !== true &&
        !senderIsControl
      ) {
        controlWindow.webContents.send('projectorControl:scene', state);
      }
      return delivered;
    },
  );
  ipcMain.handle(
    'projector:pushState',
    (_event, state: ProjectorSceneState): boolean => {
      if (typeof state !== 'object' || state === null) return false;
      lastProjectorState = state;
      mainWindow?.webContents.send('projector:stageState', state);
      return true;
    },
  );
  ipcMain.handle('projector:requestState', (): boolean => {
    if (lastProjectorState && projectorWindow && !projectorWindow.isDestroyed()) {
      projectorWindow.webContents.send('projector:state', lastProjectorState);
      return true;
    }
    return false;
  });
  ipcMain.handle('projector:close', (): boolean => {
    closeProjectorWindow();
    return true;
  });
  ipcMain.handle('projector:exitFullscreen', (): boolean => exitProjectorFullscreen());

  /* ---- Отдельное окно пульта Проектора 2.0 (BUG-20) ---- */

  ipcMain.handle('projectorControl:open', async (): Promise<boolean> => {
    try {
      return await openProjectorControlWindow();
    } catch {
      return false;
    }
  });

  ipcMain.handle(
    'projectorControl:getSnapshot',
    async (event): Promise<ProjectorControlInitialState | null> => {
      if (!controlWindow || controlWindow.isDestroyed()) return null;
      if (event.sender.id !== controlWindow.webContents.id) return null;
      return requestControlPublishFromMainWindow();
    },
  );

  ipcMain.handle(
    'projectorControl:publish',
    (event, patch: ProjectorControlWorkspacePatch): boolean => {
      if (!mainWindow || mainWindow.isDestroyed()) return false;
      if (event.sender.id !== mainWindow.webContents.id) return false;
      if (typeof patch !== 'object' || patch === null) return false;
      const { snapshot, message } = controlSnapshotStore.publish(
        patch,
        createEmptyProjectorControlWorkspace(createDefaultGuideSettings()),
      );
      sendToControlWindow('projectorControl:snapshot', message);
      const initial: ProjectorControlInitialState = { snapshot, scene: lastProjectorState };
      for (const finish of [...pendingControlPublish]) finish(initial);
      return true;
    },
  );

  ipcMain.handle(
    'projectorControl:scene',
    (event, state: ProjectorSceneState): boolean => {
      if (!controlWindow || controlWindow.isDestroyed()) return false;
      if (event.sender.id !== controlWindow.webContents.id) return false;
      if (typeof state !== 'object' || state === null) return false;
      if (!mainWindow || mainWindow.isDestroyed()) return false;
      mainWindow.webContents.send('projectorControl:scene', state);
      return true;
    },
  );

  ipcMain.handle(
    'projectorControl:guides',
    (event, settings: GuideSettings): boolean => {
      if (!controlWindow || controlWindow.isDestroyed()) return false;
      if (event.sender.id !== controlWindow.webContents.id) return false;
      if (typeof settings !== 'object' || settings === null) return false;
      if (!mainWindow || mainWindow.isDestroyed()) return false;
      mainWindow.webContents.send('projectorControl:guides', settings);
      return true;
    },
  );

  ipcMain.handle('projectorControl:quickFullscreen', (event): boolean => {
    if (!controlWindow || controlWindow.isDestroyed()) return false;
    if (event.sender.id !== controlWindow.webContents.id) return false;
    if (!mainWindow || mainWindow.isDestroyed()) return false;
    mainWindow.webContents.send('projectorControl:quickFullscreen');
    return true;
  });
}

async function createWindow(): Promise<void> {
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 1100,
    minHeight: 700,
    title: 'TuftLab — Анализатор тафтинга',
    backgroundColor: '#0a0e13',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      // Необходимо для загрузки CommonJS-preload (контекст изоляция сохраняется).
      sandbox: false,
    },
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
  });

  if (DEV_SERVER_URL) {
    await mainWindow.loadURL(DEV_SERVER_URL);
    mainWindow.webContents.openDevTools({ mode: 'detach' });
  } else {
    await mainWindow.loadFile(path.join(__dirname, '..', '..', 'dist', 'index.html'));
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
    /* Главное окно — источник истины пульта: при его закрытии отдельное
       окно пульта закрывается, чтобы не осталось зависшего окна. */
    if (
      controlWindow &&
      !controlWindow.isDestroyed() &&
      projectorControlCloseTargets('main').includes('control')
    ) {
      controlWindow.close();
    }
  });
}

app.setAppUserModelId('com.tuftlab.desktop');

app.whenReady().then(() => {
  registerIpcHandlers();
  screen.on('display-added', () => {
    notifyProjectorDisplaysChanged();
    ensureProjectorWindowOnAvailableDisplay();
  });
  screen.on('display-removed', () => {
    notifyProjectorDisplaysChanged();
    ensureProjectorWindowOnAvailableDisplay();
  });
  screen.on('display-metrics-changed', (_event, display) => {
    notifyProjectorDisplaysChanged();
    if (
      projectorWindow &&
      !projectorWindow.isDestroyed() &&
      projectorDisplayId === String(display.id)
    ) {
      applyProjectorPlacement(projectorWindow, display, projectorMode ?? 'windowed');
      notifyProjectorStageDisplayGeometry(projectorWindow);
    } else {
      ensureProjectorWindowOnAvailableDisplay();
    }
  });
  void createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      void createWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
