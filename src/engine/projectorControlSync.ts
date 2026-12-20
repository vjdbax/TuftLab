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
