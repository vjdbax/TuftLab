/**
 * Окно проекции 2.0 (второй экран, режим ?mode=projector).
 *
 * Лёгкое окно без интерфейса редактора: рисует все слои сцены на
 * полноразмерном Canvas (60 FPS), поддерживает перетаскивание выбранного
 * слоя мышкой, зум колесом и панорамирование. Кнопка «Скрыть меню»
 * убирает любые элементы — на стену светит абсолютно чистая проекция.
 * Esc выходит из фулскрина, а затем закрывает окно; H переключает меню.
 *
 * Состояние приходит по IPC (Electron) или из BroadcastChannel (браузер),
 * изменения пересылаются обратно на пульт в реальном времени.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  CSSProperties,
  PointerEvent as ReactPointerEvent,
  ReactElement,
} from 'react';
import { MousePointer2 } from 'lucide-react';
import type {
  ProjectorLayer,
  ProjectorSceneState,
  ProjectorWindowMode,
} from '../types';
import {
  createEmptyProjectorScene,
  createProjectorBridge,
  drawProjectorScene,
  hitTestProjectorLayer,
  nextZoomOnWheel,
  normalizeProjectorScene,
  setActiveProjectorLayer,
  toggleProjectorOverlayUi,
  updateProjectorLayer,
} from '../engine/projectorScene';
import type {
  ProjectorBridge,
  ProjectorImageEntry,
  ProjectorView,
} from '../engine/projectorScene';
import {
  projectorWarpCssTransform,
  screenPointToSourcePoint,
} from '../engine/projectorCalibration';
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

/** Состояние перетаскивания: слой (со смещением) или панорамирование вида. */
type DragState =
  | { kind: 'layer'; layerId: string; offsetX: number; offsetY: number }
  | { kind: 'pan'; startX: number; startY: number; basePanX: number; basePanY: number };

/** Задержка автоскрытия всплывающей кнопки меню, мс. */
const UI_PULSE_MS = 2500;

export default function ProjectorStageWindow(): ReactElement {
  const [bridge] = useState<ProjectorBridge>(() => createProjectorBridge());
  const [scene, setScene] = useState<ProjectorSceneState>(() => createEmptyProjectorScene());
  const [view, setView] = useState<ProjectorView>({ zoom: 1, panX: 0, panY: 0 });
  /** CSS-размер окна, DPR и внутренний буфер canvas (обновляются при resize/смене дисплея). */
  const [viewport, setViewport] = useState<ProjectorViewportSnapshot>(() =>
    readProjectorViewport(window.innerWidth, window.innerHeight, window.devicePixelRatio || 1),
  );
  const [imagesVersion, setImagesVersion] = useState(0);
  const [uiPulse, setUiPulse] = useState(false);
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

  const stageContainerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const imagesRef = useRef<Map<string, ProjectorImageEntry>>(new Map());
  const dragRef = useRef<DragState | null>(null);
  const sceneRef = useRef(scene);
  sceneRef.current = scene;
  const pushQueuedRef = useRef(false);
  const pulseTimerRef = useRef<number | null>(null);

  /* ------------------------ Связь с пультом ------------------------ */

  useEffect(() => {
    const unsubscribe = bridge.onState((state) => {
      const normalized = normalizeProjectorScene(state);
      if (normalized) setScene(normalized);
    });
    return unsubscribe;
  }, [bridge]);

  useEffect(() => bridge.onCloseRequest(() => window.close()), [bridge]);

  /* Фактический режим окна: синхронизация при смене (borderless ↔ fullscreen). */
  useEffect(() => bridge.onWindowModeChanged((mode) => setWindowMode(mode)), [bridge]);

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
      /* H / Я (русская раскладка) — показать/скрыть меню проекции. */
      if (event.key === 'h' || event.key === 'H' || event.key === 'ь' || event.key === 'Ь') {
        const next = toggleProjectorOverlayUi(sceneRef.current);
        sceneRef.current = next;
        setScene(next);
        bridge.push(next);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [bridge]);

  /* --------------------- Всплывающая кнопка меню --------------------- */

  const pulseUi = useCallback((): void => {
    setUiPulse(true);
    if (pulseTimerRef.current !== null) window.clearTimeout(pulseTimerRef.current);
    pulseTimerRef.current = window.setTimeout(() => setUiPulse(false), UI_PULSE_MS);
  }, []);

  useEffect(
    () => () => {
      if (pulseTimerRef.current !== null) window.clearTimeout(pulseTimerRef.current);
    },
    [],
  );

  /* ---------------- Размер окна / DPR / смена дисплея ---------------- */

  useEffect(() => {
    const refreshViewport = (): void => {
      const next = readProjectorViewport(
        window.innerWidth,
        window.innerHeight,
        window.devicePixelRatio || 1,
      );
      // Равные метрики не создают новый state и не вызывают лишнюю перерисовку.
      setViewport((previous) => (sameProjectorViewport(previous, next) ? previous : next));
    };
    window.addEventListener('resize', refreshViewport);
    const unsubscribeDisplays = bridge.onDisplaysChanged(refreshViewport);
    return () => {
      window.removeEventListener('resize', refreshViewport);
      unsubscribeDisplays();
    };
  }, [bridge]);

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
      view,
      imageFor: getImage,
      highlightActive: false,
      dpr: viewport.dpr,
    });
  }, [scene, view, viewport, imagesVersion, getImage]);

  /* ------------------------ Перетаскивание --------------------------- */

  const warpTransform = projectorWarpCssTransform(scene.calibration, size.width, size.height);

  /** Точка указателя в координатах сцены (центр экрана = 0,0). */
  const toScenePoint = (cssX: number, cssY: number): { x: number; y: number } => ({
    x: (cssX - size.width / 2 - view.panX) / view.zoom,
    y: (cssY - size.height / 2 - view.panY) / view.zoom,
  });

  /** Экранные координаты указателя в неискажённом кадре (с учётом keystone). */
  const pointerToSource = (
    clientX: number,
    clientY: number,
  ): { x: number; y: number } | null => {
    const rect = stageContainerRef.current?.getBoundingClientRect();
    const cssX = clientX - (rect?.left ?? 0);
    const cssY = clientY - (rect?.top ?? 0);
    return screenPointToSourcePoint(
      sceneRef.current.calibration,
      { x: cssX, y: cssY },
      size.width,
      size.height,
    );
  };

  const schedulePush = (): void => {
    if (pushQueuedRef.current) return;
    pushQueuedRef.current = true;
    window.requestAnimationFrame(() => {
      pushQueuedRef.current = false;
      bridge.push(sceneRef.current);
    });
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return;
    /* Клик по области перетаскивания окна не запускает pan/layer drag. */
    if (isProjectorWindowDragTarget(event.target)) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    pulseUi();

    const rect = event.currentTarget.getBoundingClientRect();
    const cssX = event.clientX - rect.left;
    const cssY = event.clientY - rect.top;
    const sourcePoint = pointerToSource(event.clientX, event.clientY);

    const hit = sourcePoint
      ? hitTestProjectorLayer({
          scene: sceneRef.current,
          width: size.width,
          height: size.height,
          view,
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
      const point = toScenePoint(sourcePoint.x, sourcePoint.y);
      dragRef.current = {
        kind: 'layer',
        layerId: hit.id,
        offsetX: point.x - hit.x,
        offsetY: point.y - hit.y,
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
      setView((current) => ({
        ...current,
        panX: drag.basePanX + (cssX - drag.startX),
        panY: drag.basePanY + (cssY - drag.startY),
      }));
      return;
    }

    const sourcePoint = pointerToSource(event.clientX, event.clientY);
    if (!sourcePoint) return;
    const point = toScenePoint(sourcePoint.x, sourcePoint.y);
    const next = updateProjectorLayer(sceneRef.current, drag.layerId, {
      x: point.x - drag.offsetX,
      y: point.y - drag.offsetY,
    });
    sceneRef.current = next;
    setScene(next);
    schedulePush();
  };

  const handlePointerUp = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (!dragRef.current) return;
    dragRef.current = null;
    setDragging(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    bridge.push(sceneRef.current);
  };

  const toggleOverlayUi = (): void => {
    const next = toggleProjectorOverlayUi(sceneRef.current);
    sceneRef.current = next;
    setScene(next);
    bridge.push(next);
  };

  const chrome = resolveProjectorStageChrome({
    mode: windowMode,
    menuVisible: !scene.hideOverlayUi,
    uiPulse,
  });

  return (
    <div
      className="fixed inset-0 overflow-hidden"
      style={{ background: scene.background === 'white' ? '#ffffff' : '#000000' }}
      onMouseMove={pulseUi}
    >
      <div
        ref={stageContainerRef}
        className="absolute inset-0 touch-none"
        style={{ cursor: dragging ? 'grabbing' : 'grab' }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onWheel={(event) => {
          event.preventDefault();
          setView((current) => ({
            ...current,
            zoom: nextZoomOnWheel(current.zoom, event.deltaY),
          }));
        }}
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
          <button
            type="button"
            onClick={() => void bridge.setWindowMode('windowed')}
            title="Вернуть окно проекции в оконный режим с системной рамкой"
            className="rounded-lg border border-white/15 bg-black/70 px-3 py-2 text-xs text-slate-200 backdrop-blur-sm transition-colors hover:bg-black/90"
          >
            В окно
          </button>
          <button
            type="button"
            onClick={toggleOverlayUi}
            className="flex items-center gap-2 rounded-lg border border-white/15 bg-black/70 px-3 py-2 text-xs text-slate-200 backdrop-blur-sm transition-colors hover:bg-black/90"
          >
            <MousePointer2 className="h-3.5 w-3.5" />
            {scene.hideOverlayUi ? 'Показать меню' : 'Скрыть меню'}
          </button>
        </div>
      ) : null}
    </div>
  );
}
