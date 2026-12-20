/**
 * Окно проекции 2.0 (второй экран, режим ?mode=projector).
 *
 * Лёгкое окно без интерфейса редактора: рисует все слои сцены на
 * полноразмерном Canvas (60 FPS), поддерживает перетаскивание выбранного
 * слоя мышкой и панорамирование. Колёсико мыши масштаб не меняет.
 * Кнопка «Скрыть меню» убирает элементы — на стену светит чистая проекция;
 * видимость кнопок задаётся только постоянной настройкой сцены и не
 * зависит от движения мыши. Esc выходит из фулскрина, а затем закрывает
 * окно; H переключает меню.
 *
 * Состояние приходит по IPC (Electron) или из BroadcastChannel (браузер),
 * изменения пересылаются обратно на пульт в реальном времени.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  CSSProperties,
  PointerEvent as ReactPointerEvent,
  ReactElement,
} from 'react';
import { MousePointer2 } from 'lucide-react';
import type {
  ProjectorSceneState,
  ProjectorStageDisplayGeometry,
  ProjectorWindowMode,
} from '../types';
import {
  createEmptyProjectorScene,
  createProjectorBridge,
  drawProjectorScene,
  hideProjectorOverlayUi,
  hitTestProjectorLayer,
  normalizeProjectorScene,
  setActiveProjectorLayer,
  toggleProjectorOverlayUi,
} from '../engine/projectorScene';
import type {
  ProjectorBridge,
  ProjectorImageEntry,
  ProjectorView,
} from '../engine/projectorScene';
import {
  createProjectorStageView,
  panProjectorStageView,
} from '../engine/projectorStageUi';
import {
  createProjectorViewportGeometry,
  normalizeProjectorStageSize,
  projectorPointerToSourcePoint,
  projectorViewportPointToScenePoint,
  resolveProjectorScreenStageSize,
} from '../engine/projectorGeometry';
import type { ProjectorPoint } from '../engine/projectorGeometry';
import {
  normalizeProjectorStageDisplayGeometry,
  sameProjectorStageDisplayGeometry,
} from '../engine/projectorDisplayGeometry';
import {
  beginProjectorLayerDrag,
  createProjectorFrameCoalescer,
  positionProjectorLayerAtPointer,
} from '../engine/projectorLayerTransform';
import type {
  ProjectorFrameCoalescer,
  ProjectorLayerDragState,
} from '../engine/projectorLayerTransform';
import { projectorWarpCssTransform } from '../engine/projectorCalibration';
import {
  readProjectorViewport,
  sameProjectorViewport,
  type ProjectorViewportSnapshot,
} from '../engine/projectorDisplay';
import {
  isProjectorWindowDragTarget,
  PROJECTOR_DRAG_REGION_STYLE,
  PROJECTOR_NO_DRAG_REGION_STYLE,
  PROJECTOR_WINDOW_DRAG_ATTR,
  readProjectorWindowModeFromSearch,
  resolveProjectorStageChrome,
} from '../engine/projectorWindowDrag';

/** Состояние перетаскивания: слой (с захватом) или панорамирование вида. */
type DragState =
  | { kind: 'layer'; drag: ProjectorLayerDragState }
  | { kind: 'pan'; startX: number; startY: number; basePanX: number; basePanY: number };

/** Отложенное на кадр обновление drag. */
type DragUpdate =
  | { kind: 'layer'; drag: ProjectorLayerDragState; scenePoint: ProjectorPoint }
  | { kind: 'pan'; panX: number; panY: number };

/** Логический размер дисплея, на котором открыто окно проекции. */
function readWindowScreenSize(): { width: number; height: number } {
  if (typeof window === 'undefined' || !window.screen) return { width: 0, height: 0 };
  return {
    width: Number(window.screen.width) || 0,
    height: Number(window.screen.height) || 0,
  };
}

export default function ProjectorStageWindow(): ReactElement {
  const [bridge] = useState<ProjectorBridge>(() => createProjectorBridge());
  const [scene, setScene] = useState<ProjectorSceneState>(() => createEmptyProjectorScene());
  const [view, setView] = useState<ProjectorView>(() => createProjectorStageView());
  /** CSS-размер окна, DPR и внутренний буфер canvas (обновляются при resize/смене дисплея). */
  const [viewport, setViewport] = useState<ProjectorViewportSnapshot>(() =>
    readProjectorViewport(window.innerWidth, window.innerHeight, window.devicePixelRatio || 1),
  );
  const refreshViewportState = useCallback((): void => {
    const next = readProjectorViewport(
      window.innerWidth,
      window.innerHeight,
      window.devicePixelRatio || 1,
    );
    setViewport((previous) => (sameProjectorViewport(previous, next) ? previous : next));
  }, []);
  /** Логический размер дисплея Stage (window.screen) — fallback без Electron/событий. */
  const [screenSize, setScreenSize] = useState<{ width: number; height: number }>(() =>
    readWindowScreenSize(),
  );
  const refreshScreenSize = useCallback((): void => {
    const next = readWindowScreenSize();
    setScreenSize((previous) =>
      previous.width === next.width && previous.height === next.height ? previous : next,
    );
  }, []);
  /** Фактическая геометрия дисплея под окном Stage (main → IPC, bounds DIP). */
  const [displayGeometry, setDisplayGeometry] = useState<ProjectorStageDisplayGeometry | null>(
    null,
  );
  const [imagesVersion, setImagesVersion] = useState(0);
  const [dragging, setDragging] = useState(false);
  /**
   * Фактический режим окна: начальное значение — из query загрузки,
   * далее синхронизируется через projector:windowModeChanged.
   * null — режим ещё неизвестен (например, обычный браузер).
   */
  const [windowMode, setWindowMode] = useState<ProjectorWindowMode | null>(() =>
    readProjectorWindowModeFromSearch(window.location.search),
  );
  const size = { width: viewport.width, height: viewport.height };

  /** Логическая сцена = логический размер дисплея (window.screen, CSS px). */
  const screenFallbackSize = useMemo(
    () => resolveProjectorScreenStageSize(screenSize.width, screenSize.height, size),
    [screenSize.width, screenSize.height, size.width, size.height],
  );
  /**
   * Основной источник логического размера — фактический дисплей Stage из
   * main (bounds DIP, обновляется при move между мониторами и display-событиях).
   * window.screen остаётся fallback (браузер/jsdom/до получения IPC).
   */
  const stageSize = useMemo(() => {
    if (displayGeometry) {
      return normalizeProjectorStageSize(
        displayGeometry.bounds.width,
        displayGeometry.bounds.height,
        screenFallbackSize,
      );
    }
    return screenFallbackSize;
  }, [displayGeometry, screenFallbackSize]);
  /**
   * Единая геометрия Preview/Stage: zoom вписывает логическую сцену в
   * фактический viewport (окно/режим/размер), поэтому resize окна не меняет
   * логические координаты слоёв, а картинка совпадает с превью пульта.
   */
  const stageGeometry = useMemo(
    () =>
      createProjectorViewportGeometry(
        stageSize,
        { width: viewport.width, height: viewport.height },
        view.panX,
        view.panY,
      ),
    [stageSize, viewport.width, viewport.height, view.panX, view.panY],
  );
  const stageView = stageGeometry.view;

  const stageContainerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const imagesRef = useRef<Map<string, ProjectorImageEntry>>(new Map());
  const dragRef = useRef<DragState | null>(null);
  const sceneRef = useRef(scene);
  sceneRef.current = scene;

  /** Применяет локальное изменение сцены и отправляет его в пульт/App. */
  const commitScene = useCallback(
    (next: ProjectorSceneState): void => {
      sceneRef.current = next;
      setScene(next);
      bridge.push(next);
    },
    [bridge],
  );

  /* Drag coalescer: один рендер/перерисовка и один push за кадр. */
  const applyDragUpdateRef = useRef<(update: DragUpdate) => void>(() => undefined);
  applyDragUpdateRef.current = (update: DragUpdate): void => {
    if (update.kind === 'pan') {
      setView((current) => panProjectorStageView(current, update.panX, update.panY));
      return;
    }
    const next = positionProjectorLayerAtPointer(sceneRef.current, update.drag, update.scenePoint);
    if (next !== sceneRef.current) {
      sceneRef.current = next;
      setScene(next);
    }
    /* Push на кадр/финальный flush: Stage остаётся источником позиции. */
    bridge.push(sceneRef.current);
  };
  const dragCoalescerRef = useRef<ProjectorFrameCoalescer<DragUpdate> | null>(null);
  if (dragCoalescerRef.current === null) {
    dragCoalescerRef.current = createProjectorFrameCoalescer(
      (callback) => window.requestAnimationFrame(callback),
      (handle) => window.cancelAnimationFrame(handle),
      (update) => applyDragUpdateRef.current(update),
    );
  }
  useEffect(
    () => () => {
      dragCoalescerRef.current?.cancel();
      dragRef.current = null;
    },
    [],
  );

  /* ------------------------ Связь с пультом ------------------------ */

  useEffect(() => {
    const unsubscribe = bridge.onState((state) => {
      const normalized = normalizeProjectorScene(state);
      if (normalized) {
        sceneRef.current = normalized;
        setScene(normalized);
      }
    });
    return unsubscribe;
  }, [bridge]);

  useEffect(() => bridge.onCloseRequest(() => window.close()), [bridge]);

  /* Фактический режим окна: синхронизация при смене (borderless ↔ fullscreen).
     Смена режима/дисплея также обновляет логический размер экрана. */
  useEffect(
    () =>
      bridge.onWindowModeChanged((mode) => {
        setWindowMode(mode);
        refreshScreenSize();
        refreshViewportState();
      }),
    [bridge, refreshScreenSize, refreshViewportState],
  );

  /* Фактический дисплей Stage Window: main передаёт bounds DIP + scaleFactor
     после переноса окна на другой монитор/изменения bounds. Дубликаты
     (move внутри того же дисплея) отсекаются по displayId/bounds/scaleFactor. */
  useEffect(() => {
    let disposed = false;
    const applyGeometry = (raw: unknown): void => {
      if (disposed) return;
      const normalized = normalizeProjectorStageDisplayGeometry(raw);
      if (!normalized) return;
      setDisplayGeometry((previous) =>
        previous && sameProjectorStageDisplayGeometry(previous, normalized) ? previous : normalized,
      );
      /* При смене scaleFactor/дисплея обновляем DPR/размер canvas. */
      refreshViewportState();
    };
    const unsubscribe = bridge.onStageDisplayGeometry(applyGeometry);
    void bridge.getStageDisplayGeometry().then(applyGeometry, () => undefined);
    return () => {
      disposed = true;
      unsubscribe();
    };
  }, [bridge, refreshViewportState]);

  /* Присылаем актуальное состояние и сообщаем о закрытии (браузер). */
  useEffect(() => {
    bridge.requestState();
    const handleUnload = (): void => bridge.notifyClosed();
    window.addEventListener('pagehide', handleUnload);
    return () => {
      window.removeEventListener('pagehide', handleUnload);
      bridge.notifyClosed();
    };
  }, [bridge]);

  /* --------------------------- Клавиатура --------------------------- */

  useEffect(() => {
    const handleKeyDown = async (event: KeyboardEvent): Promise<void> => {
      if (event.key === 'Escape') {
        const wasFullscreen = await bridge.exitFullscreen();
        if (!wasFullscreen) bridge.close();
        return;
      }
      /* H / Я (русская раскладка) — явно показать/скрыть кнопки проекции. */
      if (event.key === 'h' || event.key === 'H' || event.key === 'ь' || event.key === 'Ь') {
        commitScene(toggleProjectorOverlayUi(sceneRef.current));
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [bridge, commitScene]);

  /* ---------------- Размер окна / DPR / смена дисплея ---------------- */

  useEffect(() => {
    const refreshViewport = (): void => {
      // Равные метрики не создают новый state и не вызывают лишнюю перерисовку.
      refreshViewportState();
      refreshScreenSize();
    };
    window.addEventListener('resize', refreshViewport);
    const unsubscribeDisplays = bridge.onDisplaysChanged(refreshViewport);
    return () => {
      window.removeEventListener('resize', refreshViewport);
      unsubscribeDisplays();
    };
  }, [bridge, refreshScreenSize, refreshViewportState]);

  /* ------------------------ Загрузка изображений --------------------- */

  const getImage = useCallback((dataUrl: string): ProjectorImageEntry | null => {
    if (!dataUrl) return null;
    const cached = imagesRef.current.get(dataUrl);
    if (cached) return cached;
    const image = new Image();
    image.onload = () => {
      imagesRef.current.set(dataUrl, {
        source: image,
        width: image.naturalWidth,
        height: image.naturalHeight,
      });
      setImagesVersion((version) => version + 1);
    };
    image.onerror = () => {
      /* Битый data:URL — не кэшируем, слой просто не рисуется. */
      imagesRef.current.delete(dataUrl);
    };
    imagesRef.current.set(dataUrl, { source: image, width: 0, height: 0 });
    image.src = dataUrl;
    return null;
  }, []);

  /* ---------------------------- Отрисовка ---------------------------- */

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const context = canvas.getContext('2d');
    if (!context) return;

    if (canvas.width !== viewport.pixelWidth || canvas.height !== viewport.pixelHeight) {
      canvas.width = viewport.pixelWidth;
      canvas.height = viewport.pixelHeight;
    }

    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, viewport.pixelWidth, viewport.pixelHeight);
    context.setTransform(viewport.dpr, 0, 0, viewport.dpr, 0, 0);
    drawProjectorScene({
      ctx: context,
      scene,
      width: viewport.width,
      height: viewport.height,
      view: stageView,
      imageFor: getImage,
      highlightActive: false,
      dpr: viewport.dpr,
    });
  }, [scene, stageGeometry, viewport, imagesVersion, getImage]);

  /* ------------------------ Перетаскивание --------------------------- */

  const warpTransform = projectorWarpCssTransform(scene.calibration, size.width, size.height);

  /** Экранная CSS-точка → неискажённая точка кадра (с учётом Keystone). */
  const pointerToSource = (clientX: number, clientY: number): ProjectorPoint | null => {
    const rect = stageContainerRef.current?.getBoundingClientRect();
    const cssX = clientX - (rect?.left ?? 0);
    const cssY = clientY - (rect?.top ?? 0);
    return projectorPointerToSourcePoint(sceneRef.current.calibration, stageGeometry, {
      x: cssX,
      y: cssY,
    });
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return;
    /* Клик по области перетаскивания окна не запускает pan/layer drag. */
    if (isProjectorWindowDragTarget(event.target)) return;
    event.currentTarget.setPointerCapture(event.pointerId);

    const rect = event.currentTarget.getBoundingClientRect();
    const cssX = event.clientX - rect.left;
    const cssY = event.clientY - rect.top;
    const sourcePoint = pointerToSource(event.clientX, event.clientY);

    const hit = sourcePoint
      ? hitTestProjectorLayer({
          scene: sceneRef.current,
          width: size.width,
          height: size.height,
          view: stageView,
          imageFor: getImage,
          px: sourcePoint.x,
          py: sourcePoint.y,
        })
      : null;

    if (hit && sourcePoint) {
      if (hit.id !== sceneRef.current.activeLayerId) {
        const selected = setActiveProjectorLayer(sceneRef.current, hit.id);
        sceneRef.current = selected;
        setScene(selected);
        bridge.push(selected);
      }
      const scenePoint = projectorViewportPointToScenePoint(stageGeometry, sourcePoint);
      dragRef.current = {
        kind: 'layer',
        drag: beginProjectorLayerDrag(hit, scenePoint),
      };
    } else {
      dragRef.current = {
        kind: 'pan',
        startX: cssX,
        startY: cssY,
        basePanX: view.panX,
        basePanY: view.panY,
      };
    }
    setDragging(true);
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const drag = dragRef.current;
    if (!drag) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const cssX = event.clientX - rect.left;
    const cssY = event.clientY - rect.top;

    if (drag.kind === 'pan') {
      dragCoalescerRef.current?.schedule({
        kind: 'pan',
        panX: drag.basePanX + (cssX - drag.startX),
        panY: drag.basePanY + (cssY - drag.startY),
      });
      return;
    }

    const sourcePoint = pointerToSource(event.clientX, event.clientY);
    if (!sourcePoint) return;
    const scenePoint = projectorViewportPointToScenePoint(stageGeometry, sourcePoint);
    dragCoalescerRef.current?.schedule({
      kind: 'layer',
      drag: drag.drag,
      scenePoint,
    });
  };

  const finishPointerDrag = (
    event: ReactPointerEvent<HTMLDivElement>,
    useEventPoint: boolean,
  ): void => {
    const drag = dragRef.current;
    if (!drag) return;
    if (useEventPoint) {
      const rect = event.currentTarget.getBoundingClientRect();
      const cssX = event.clientX - rect.left;
      const cssY = event.clientY - rect.top;
      if (drag.kind === 'pan') {
        dragCoalescerRef.current?.schedule({
          kind: 'pan',
          panX: drag.basePanX + (cssX - drag.startX),
          panY: drag.basePanY + (cssY - drag.startY),
        });
      } else {
        const sourcePoint = pointerToSource(event.clientX, event.clientY);
        if (sourcePoint) {
          dragCoalescerRef.current?.schedule({
            kind: 'layer',
            drag: drag.drag,
            scenePoint: projectorViewportPointToScenePoint(stageGeometry, sourcePoint),
          });
        }
      }
    }
    /* Финальная позиция применяется и отправляется синхронно (без потери кадра). */
    dragCoalescerRef.current?.flush();
    dragRef.current = null;
    setDragging(false);
    const target = event.currentTarget;
    if (
      typeof target.hasPointerCapture === 'function' &&
      target.hasPointerCapture(event.pointerId)
    ) {
      target.releasePointerCapture(event.pointerId);
    }
  };

  const handlePointerUp = (event: ReactPointerEvent<HTMLDivElement>): void => {
    finishPointerDrag(event, true);
  };

  const handlePointerCancel = (event: ReactPointerEvent<HTMLDivElement>): void => {
    finishPointerDrag(event, false);
  };

  const hideOverlayUi = (): void => {
    commitScene(hideProjectorOverlayUi(sceneRef.current));
  };

  const chrome = resolveProjectorStageChrome({
    mode: windowMode,
    menuVisible: !scene.hideOverlayUi,
  });

  return (
    <div
      className="fixed inset-0 overflow-hidden"
      style={{ background: scene.background === 'white' ? '#ffffff' : '#000000' }}
    >
      <div
        ref={stageContainerRef}
        className="absolute inset-0 touch-none"
        style={{ cursor: dragging ? 'grabbing' : 'grab' }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
      >
        <div
          className="absolute inset-0"
          style={{
            transformOrigin: '0 0',
            transform: warpTransform ?? undefined,
          }}
        >
          <canvas
            ref={canvasRef}
            className="pointer-events-none block h-full w-full"
          />
        </div>
      </div>

      {chrome.dragRegion ? (
        <div className="pointer-events-none absolute inset-x-0 top-2 z-30 flex justify-center">
          <div
            className="pointer-events-auto cursor-grab select-none rounded-full border border-white/15 bg-black/60 px-3 py-1 text-[10px] text-slate-300 backdrop-blur-sm"
            style={PROJECTOR_DRAG_REGION_STYLE as unknown as CSSProperties}
            {...{ [PROJECTOR_WINDOW_DRAG_ATTR]: 'true' }}
            title={chrome.hint ?? undefined}
          >
            ⋮⋮ Перетащить окно
          </div>
        </div>
      ) : null}

      {chrome.menuButton ? (
        <div
          className="absolute right-4 top-4 z-20 flex items-center gap-2"
          style={PROJECTOR_NO_DRAG_REGION_STYLE as unknown as CSSProperties}
        >
          {chrome.windowedButton ? (
            <button
              type="button"
              onClick={() => void bridge.setWindowMode('windowed')}
              title="Вернуть окно проекции в оконный режим с системной рамкой"
              className="rounded-lg border border-white/15 bg-black/70 px-3 py-2 text-xs text-slate-200 backdrop-blur-sm transition-colors hover:bg-black/90"
            >
              В окно
            </button>
          ) : null}
          <button
            type="button"
            onClick={hideOverlayUi}
            title="Скрыть кнопки на экране проекции (вернуть — H или пульт)"
            className="flex items-center gap-2 rounded-lg border border-white/15 bg-black/70 px-3 py-2 text-xs text-slate-200 backdrop-blur-sm transition-colors hover:bg-black/90"
          >
            <MousePointer2 className="h-3.5 w-3.5" />
            Скрыть меню
          </button>
        </div>
      ) : null}
    </div>
  );
}
