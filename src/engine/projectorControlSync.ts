/**
 * Чистая логика отдельного окна пульта Проектора 2.0 (BUG-20).
 *
 * Главное окно TuftLab — источник истины: оно публикует снимок данных
 * рабочего пространства (только изменённые поля), а пульт присылает
 * пользовательские команды (сцена, разметка, быстрый фулскрин). Модуль
 * не зависит от React и Electron: здесь живут DTO для IPC, дифф/слияние
 * снимка, счётчик ревизий и решение о повторном открытии окна.
 */
import type {
  ContourPath,
  GuideSettings,
  ProjectorSceneState,
  Rgb,
  SavedProjectMeta,
} from '../types';
import type { PreparedImage } from './imageMask';
import type { VectorDocument } from './vektor/types';
import { createEmptyProjectorScene, normalizeProjectorScene } from './projectorScene';
import { resetProjectorCalibration } from './projectorCalibration';

/* ------------------------------------------------------------------ */
/*  DTO снимка рабочего пространства                                   */
/* ------------------------------------------------------------------ */

/**
 * Данные подготовленного эскиза без canvas: только то, что пересылается
 * через IPC (плоские байты безопасно сериализуются структурным клоном).
 */
export interface PreparedImageSnapshot {
  /** Пиксели рабочего изображения (RGBA). */
  imageData: Uint8ClampedArray;
  width: number;
  height: number;
  originalWidth: number;
  originalHeight: number;
  hasTransparency: boolean;
}

/** Данные рабочего пространства, необходимые пульту. */
export interface ProjectorControlWorkspace {
  prepared: PreparedImageSnapshot | null;
  mask: Uint8Array | null;
  colorMap: Int16Array | null;
  yarnPalette: Rgb[] | null;
  vectorDoc: VectorDocument | null;
  contourPaths: ContourPath[] | null;
  contourThicknessPx: number;
  projects: SavedProjectMeta[];
  guides: GuideSettings;
}

/** Ключи полей снимка (порядок публикации и тестов). */
export const PROJECTOR_CONTROL_WORKSPACE_KEYS = [
  'prepared',
  'mask',
  'colorMap',
  'yarnPalette',
  'vectorDoc',
  'contourPaths',
  'contourThicknessPx',
  'projects',
  'guides',
] as const satisfies readonly (keyof ProjectorControlWorkspace)[];

type WorkspaceKey = (typeof PROJECTOR_CONTROL_WORKSPACE_KEYS)[number];

/** Пустой снимок: пульт работает с дефолтами, пока не пришли данные. */
export function createEmptyProjectorControlWorkspace(
  guideSettings: GuideSettings,
): ProjectorControlWorkspace {
  return {
    prepared: null,
    mask: null,
    colorMap: null,
    yarnPalette: null,
    vectorDoc: null,
    contourPaths: null,
    contourThicknessPx: 2,
    projects: [],
    guides: guideSettings,
  };
}

/** Изменённые поля снимка: пульт применяет только их. */
export type ProjectorControlWorkspacePatch = Partial<ProjectorControlWorkspace>;

/**
 * Дифф двух снимков: возвращаются только поля с новой идентичностью.
 * Благодаря этому пульт сохраняет ссылки на неизменённые данные и не
 * перерисовывает базовый слой из-за незначимых обновлений (например,
 * смены настроек разметки).
 */
export function diffProjectorControlWorkspace(
  previous: ProjectorControlWorkspace,
  next: ProjectorControlWorkspace,
): ProjectorControlWorkspacePatch {
  const patch: ProjectorControlWorkspacePatch = {};
  for (const key of PROJECTOR_CONTROL_WORKSPACE_KEYS) {
    if (!Object.is(previous[key], next[key])) {
      Object.assign(patch, { [key]: next[key] });
    }
  }
  return patch;
}

/** Слияние патча в снимок: неизменённые поля сохраняют идентичность. */
export function applyProjectorControlWorkspacePatch(
  workspace: ProjectorControlWorkspace,
  patch: ProjectorControlWorkspacePatch,
): ProjectorControlWorkspace {
  const next: ProjectorControlWorkspace = { ...workspace };
  for (const key of Object.keys(patch) as WorkspaceKey[]) {
    const value = patch[key];
    if (value !== undefined) {
      (next as Record<WorkspaceKey, unknown>)[key] = value;
    }
  }
  return next;
}

/** Снимок данных пульта с монотонной ревизией (защита от устаревших сообщений). */
export interface ProjectorControlSnapshot {
  revision: number;
  workspace: ProjectorControlWorkspace;
}

/** Сообщение «снимок изменился»: main шлёт пульту только изменённые поля. */
export interface ProjectorControlSnapshotMessage {
  revision: number;
  patch: ProjectorControlWorkspacePatch;
}

/**
 * Кэш снимка в main-процессе. Ревизия растёт монотонно, поэтому пульт
 * отбрасывает опоздавшие сообщения с меньшей ревизией.
 */
export class ProjectorControlSnapshotStore {
  private revision = 0;
  private workspace: ProjectorControlWorkspace | null = null;

  /** Применяет патч и возвращает его вместе с новым полным снимком. */
  publish(
    patch: ProjectorControlWorkspacePatch,
    empty: ProjectorControlWorkspace,
  ): { snapshot: ProjectorControlSnapshot; message: ProjectorControlSnapshotMessage } {
    this.revision += 1;
    this.workspace = this.workspace
      ? applyProjectorControlWorkspacePatch(this.workspace, patch)
      : applyProjectorControlWorkspacePatch(empty, patch);
    return {
      snapshot: { revision: this.revision, workspace: this.workspace },
      message: { revision: this.revision, patch },
    };
  }

  /** Текущий полный снимок (null — пока ничего не публиковалось). */
  current(): ProjectorControlSnapshot | null {
    if (this.workspace === null) return null;
    return { revision: this.revision, workspace: this.workspace };
  }
}

/** Применять ли входящий снимок/патч (true — сообщение не устарело). */
export function shouldApplyProjectorControlSnapshot(
  appliedRevision: number,
  incomingRevision: number,
): boolean {
  return Number.isFinite(incomingRevision) && incomingRevision > appliedRevision;
}

/* ------------------------------------------------------------------ */
/*  Начальная синхронизация окна пульта (BUG-21)                       */
/* ------------------------------------------------------------------ */

/**
 * Состояние начальной гидрации окна пульта.
 *
 * Пока окно не получило первый полный снимок, сообщения-патчи содержат
 * только изменённые поля и не годятся для наполнения пустого workspace:
 * они буферизуются до гидрации. Без этого ранний патч с ревизией N
 * «съедал» полный снимок с той же ревизией (строгий `>` в guard) и окно
 * навсегда оставалось без данных эскиза — «Слои (0)» (BUG-21).
 */
export interface ProjectorControlHydration {
  /** Первый полный снимок применён (или полного снимка не будет). */
  hydrated: boolean;
  /** Ревизия последнего учтённого сообщения/снимка. */
  appliedRevision: number;
  /** Сообщения, полученные до первого полного снимка. */
  buffered: ProjectorControlSnapshotMessage[];
}

/** Начальное состояние гидрации (ничего не применено). */
export function createProjectorControlHydration(): ProjectorControlHydration {
  return { hydrated: false, appliedRevision: 0, buffered: [] };
}

/** Событие синхронизации: ответ на getSnapshot или входящий патч. */
export type ProjectorControlSyncEvent =
  | { kind: 'initial'; snapshot: ProjectorControlSnapshot | null }
  | { kind: 'message'; message: ProjectorControlSnapshotMessage };

/** Результат применения события к состоянию гидрации. */
export interface ProjectorControlSyncOutcome {
  hydration: ProjectorControlHydration;
  /** Полный снимок заменяет workspace (null — не заменять). */
  replaceWith: ProjectorControlSnapshot | null;
  /** Патчи, применяемые поверх workspace в порядке ревизий. */
  patches: ProjectorControlWorkspacePatch[];
}

/**
 * Чистый редьюсер начальной синхронизации окна пульта.
 *
 * - до гидрации патчи буферизуются;
 * - первый полный снимок применяется всегда (даже с ревизией, равной
 *   буферизованным патчам), буферизованные патчи новее снимка —
 *   догоняют его поверх;
 * - после гидрации действует обычное правило строгого `>`.
 */
export function reduceProjectorControlSync(
  hydration: ProjectorControlHydration,
  event: ProjectorControlSyncEvent,
): ProjectorControlSyncOutcome {
  if (event.kind === 'message') {
    if (!hydration.hydrated) {
      return {
        hydration: { ...hydration, buffered: [...hydration.buffered, event.message] },
        replaceWith: null,
        patches: [],
      };
    }
    if (!shouldApplyProjectorControlSnapshot(hydration.appliedRevision, event.message.revision)) {
      return { hydration, replaceWith: null, patches: [] };
    }
    return {
      hydration: { ...hydration, appliedRevision: event.message.revision, buffered: [] },
      replaceWith: null,
      patches: [event.message.patch],
    };
  }

  const { snapshot } = event;
  if (hydration.hydrated) {
    if (
      snapshot &&
      shouldApplyProjectorControlSnapshot(hydration.appliedRevision, snapshot.revision)
    ) {
      return {
        hydration: { ...hydration, appliedRevision: snapshot.revision, buffered: [] },
        replaceWith: snapshot,
        patches: [],
      };
    }
    return { hydration, replaceWith: null, patches: [] };
  }

  /* Первый полный снимок — либо его отсутствие (данные придут патчами). */
  const buffered = hydration.buffered;
  if (!snapshot) {
    const appliedRevision = buffered.reduce(
      (max, entry) => Math.max(max, entry.revision),
      hydration.appliedRevision,
    );
    return {
      hydration: { hydrated: true, appliedRevision, buffered: [] },
      replaceWith: null,
      patches: buffered.map((entry) => entry.patch),
    };
  }
  const late = buffered.filter((entry) => entry.revision > snapshot.revision);
  return {
    hydration: {
      hydrated: true,
      appliedRevision: late.reduce((max, entry) => Math.max(max, entry.revision), snapshot.revision),
      buffered: [],
    },
    replaceWith: snapshot,
    patches: late.map((entry) => entry.patch),
  };
}

/* ------------------------------------------------------------------ */
/*  Жизненный цикл окна пульта                                         */
/* ------------------------------------------------------------------ */

/** Решение при запросе открытия пульта: создать окно или активировать существующее. */
export type ProjectorControlOpenAction = 'create' | 'activate';

/**
 * Повторный запрос открытия при уже открытом пульте активирует существующее
 * окно и не создаёт дубликат.
 */
export function decideProjectorControlOpen(
  controlWindowOpen: boolean,
): ProjectorControlOpenAction {
  return controlWindowOpen ? 'activate' : 'create';
}

/** Окна, участвующие в жизненном цикле пульта. */
export type ProjectorControlWindowKind = 'control' | 'stage' | 'main';

/**
 * Какие окна закрывает main-процесс при закрытии указанного окна.
 *
 * - пульт закрывает только себя (окно проекции и главное окно живут дальше);
 * - окно проекции закрывает только себя (пульт не затрагивается);
 * - главное окно — источник истины пульта, поэтому при его закрытии
 *   пульт тоже закрывается, чтобы не осталось зависшего окна.
 */
export function projectorControlCloseTargets(
  closed: ProjectorControlWindowKind,
): ProjectorControlWindowKind[] {
  switch (closed) {
    case 'control':
      return ['control'];
    case 'stage':
      return ['stage'];
    case 'main':
      return ['main', 'control'];
  }
}

/** Начальное состояние пульта при открытии окна. */
export interface ProjectorControlInitialState {
  snapshot: ProjectorControlSnapshot | null;
  scene: ProjectorSceneState | null;
}

/* ------------------------------------------------------------------ */
/*  Гидрация данных эскиза                                             */
/* ------------------------------------------------------------------ */

/** data-снимок → PreparedImage для существующего интерфейса пульта. */
export function hydratePreparedImage(snapshot: PreparedImageSnapshot): PreparedImage {
  const canvas = document.createElement('canvas');
  canvas.width = snapshot.width;
  canvas.height = snapshot.height;
  return {
    canvas,
    imageData: new ImageData(
      new Uint8ClampedArray(snapshot.imageData),
      snapshot.width,
      snapshot.height,
    ),
    width: snapshot.width,
    height: snapshot.height,
    originalWidth: snapshot.originalWidth,
    originalHeight: snapshot.originalHeight,
    hasTransparency: snapshot.hasTransparency,
  };
}

/** Результат безопасной гидрации: ошибка не роняет окно пульта. */
export interface HydratePreparedImageResult {
  image: PreparedImage | null;
  error: string | null;
}

/**
 * Гидрация с перехватом повреждённого снимка (неверный размер/длина
 * пикселей). Возвращает понятную ошибку без логирования данных.
 */
export function hydratePreparedImageSafe(
  snapshot: PreparedImageSnapshot,
): HydratePreparedImageResult {
  try {
    if (
      !Number.isFinite(snapshot.width) ||
      !Number.isFinite(snapshot.height) ||
      snapshot.width <= 0 ||
      snapshot.height <= 0 ||
      !snapshot.imageData ||
      snapshot.imageData.length !== snapshot.width * snapshot.height * 4
    ) {
      return {
        image: null,
        error: 'Не удалось восстановить изображение эскиза: повреждённый снимок данных',
      };
    }
    return { image: hydratePreparedImage(snapshot), error: null };
  } catch {
    return {
      image: null,
      error: 'Не удалось восстановить изображение эскиза: повреждённый снимок данных',
    };
  }
}

/** PreparedImage → сериализуемый снимок (canvas не пересылается). */
export function toPreparedImageSnapshot(
  prepared: PreparedImage | null,
): PreparedImageSnapshot | null {
  if (!prepared) return null;
  return {
    imageData: prepared.imageData.data,
    width: prepared.width,
    height: prepared.height,
    originalWidth: prepared.originalWidth,
    originalHeight: prepared.originalHeight,
    hasTransparency: prepared.hasTransparency,
  };
}

/* ------------------------------------------------------------------ */
/*  Сброс настроек проектора (BUG-21)                                  */
/* ------------------------------------------------------------------ */

/** Текст подтверждения сброса настроек проектора. */
export const PROJECTOR_SETTINGS_RESET_CONFIRM =
  'Сбросить настройки проектора к значениям по умолчанию? Загруженные изображения, слои и сохранённые проекты останутся без изменений';

/**
 * Сброс конфигурации сцены проектора к значениям по умолчанию.
 *
 * Сбрасываются: фон сцены, видимость служебных элементов, разметка и её
 * параметры, калибровка (Keystone, координаты углов, калибровочная сетка).
 *
 * Не трогаются: слои-изображения и их геометрия (позиция/масштаб/поворот/
 * зеркало), выделение слоя, габариты и прямоугольник ковра (производны
 * от изображения, а не настройки). Дисплей и режим окна проекции в сцену
 * не входят и не меняются.
 */
export function resetProjectorControlSettings(scene: ProjectorSceneState): ProjectorSceneState {
  const defaults = createEmptyProjectorScene();
  const reset: ProjectorSceneState = {
    ...defaults,
    guidesBoxCm: scene.guidesBoxCm,
    guidesRugNorm: scene.guidesRugNorm,
    layers: scene.layers,
    activeLayerId: scene.activeLayerId,
    /* Полный дефолт калибровки: углы к исходному прямоугольнику + флаги. */
    calibration: resetProjectorCalibration(defaults.calibration),
  };
  /* Нормализация гарантирует, что все окна получат одно и то же состояние. */
  return normalizeProjectorScene(reset) ?? reset;
}

/**
 * Сброс с подтверждением: отмена диалога → null (ничего не меняется).
 * Окна при этом не закрываются — функция возвращает только новую сцену.
 */
export function requestProjectorSettingsReset(
  scene: ProjectorSceneState,
  confirm: (message: string) => boolean,
): ProjectorSceneState | null {
  if (!confirm(PROJECTOR_SETTINGS_RESET_CONFIRM)) return null;
  return resetProjectorControlSettings(scene);
}
