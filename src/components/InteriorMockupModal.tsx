/**
 * Модальное окно «Живая примерка ковра в интерьере».
 * Позволяет наложить эскиз ковра (оригинал или цвета пряжи) на фон комнаты
 * с перспективой, текстурой ворса, тенью и яркостью.
 * Все вычисления выполняются локально через src/engine/interiorMockup.ts.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactElement } from 'react';
import {
  ArrowLeftRight,
  Download,
  Image as ImageIcon,
  Layout,
  Maximize2,
  Palette,
  RotateCcw,
  Sun,
  X,
  Zap,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { Point2D } from '../engine/interiorMockup';
import {
  mirrorMaskHorizontally,
  mirrorRgbaHorizontally,
  renderRugInRoom,
} from '../engine/interiorMockup';
import { findInteriorRoom, getDefaultInteriorRoom, INTERIOR_ROOMS } from '../data/interiorRooms';
import type { PreparedImage } from '../engine/imageMask';
import { composeRugPixels } from '../engine/canvasRender';
import type { Rgb, ViewMode } from '../types';

function clamp(v: number, min: number, max: number): number { return Math.max(min, Math.min(max, v)); }

interface InteriorMockupModalProps {
  open: boolean;
  onClose: () => void;
  prepared: PreparedImage | null;
  mask: Uint8Array | null;
  viewMode: ViewMode;
  yarnPalette: Rgb[] | null;
  colorMap: Int16Array | null;
  isMirrored: boolean;
}

const CORNER_RADIUS = 8;
const DRAG_HOVER_RADIUS = 20;

interface DragState {
  active: boolean;
  cornerIndex: number | null; // null = перемещение всего ковра (центр)
  startX: number;
  startY: number;
  startCorners: Point2D[];
}

export default function InteriorMockupModal(props: InteriorMockupModalProps): ReactElement | null {
  const {
    open,
    prepared,
    mask,
    viewMode,
    yarnPalette,
    colorMap,
    isMirrored,
    onClose,
  } = props;

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const offscreenRef = useRef<OffscreenCanvas | null>(null);
  const roomImageRef = useRef<HTMLImageElement | null>(null);
  const rugImageRef = useRef<HTMLImageElement | null>(null);
  const dragRef = useRef<DragState>({ active: false, cornerIndex: null, startX: 0, startY: 0, startCorners: [] });

  const [roomId, setRoomId] = useState(getDefaultInteriorRoom().id);
  const [customPhoto, setCustomPhoto] = useState<string | null>(null);
  const [sourceMode, setSourceMode] = useState<'yarn' | 'original'>('yarn');
  const [mirrored, setMirrored] = useState(isMirrored);
  const [showMarkers, setShowMarkers] = useState(true);
  const [scale, setScale] = useState(1);
  const [rotationDeg, setRotationDeg] = useState(0);
  const [pileTexture, setPileTexture] = useState(30);
  const [shadowIntensity, setShadowIntensity] = useState(40);
  const [brightness, setBrightness] = useState(100);
  const [isDragging, setIsDragging] = useState(false);

  const room = findInteriorRoom(roomId) ?? getDefaultInteriorRoom();
  const [corners, setCorners] = useState<Point2D[]>(() => [...room.defaultCorners]);

  const renderRef = useRef(() => {});

  /* ------------------------------------------------------------------ */
  /*  Загрузка фото комнаты                                             */
  /* ------------------------------------------------------------------ */

  const handleRoomPhotoChange = (event: React.ChangeEvent<HTMLInputElement>): void => {
    const file = event.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setCustomPhoto(reader.result);
      }
    };
    reader.readAsDataURL(file);
  };

  const loadImage = (src: string | null): Promise<HTMLImageElement> => {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = reject;
      img.src = src ?? '';
    });
  };

  /* ------------------------------------------------------------------ */
  /*  Подготовка изображения ковра (рендер в ImageData)                 */
  /* ------------------------------------------------------------------ */

  /**
   * Готовит пиксели ковра (и зеркальную копию маски, если включено
   * «Отзеркалить») для наложения на комнату.
   */
  const getRugSource = useCallback(
    (): { imageData: ImageData; mask: Uint8Array | null } | null => {
      if (!prepared) return null;

      // Рендерим пиксели ковра через composeRugPixels (учёт маски, режима палитры).
      const pixels = composeRugPixels({
        source: prepared.imageData.data,
        width: prepared.width,
        height: prepared.height,
        mask,
        viewMode: sourceMode,
        colorMap,
        palette: yarnPalette ?? null,
        highlightColor: null,
      });

      let rugMask: Uint8Array | null = mask ?? null;
      if (mirrored) {
        // Отражаем и пиксели, и маску, чтобы форма ковра осталась согласованной.
        mirrorRgbaHorizontally(pixels, prepared.width, prepared.height);
        rugMask = mask ? mirrorMaskHorizontally(mask, prepared.width, prepared.height) : null;
      }

      return {
        imageData: new ImageData(new Uint8ClampedArray(pixels), prepared.width, prepared.height),
        mask: rugMask,
      };
    },
    [prepared, mask, viewMode, sourceMode, colorMap, yarnPalette, mirrored],
  );

  /* ------------------------------------------------------------------ */
  /*  Рендер сцены                                                      */
  /* ------------------------------------------------------------------ */

  const renderScene = useCallback(async (): Promise<void> => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const w = Math.round(canvas.clientWidth);
    const h = Math.round(canvas.clientHeight);
    // Холст ещё не получил размеры (первый кадр до layout) — перерисовка
    // придёт от ResizeObserver, как только область появится.
    if (w <= 0 || h <= 0) return;

    // Ленивая инициализация оффскрин-буфера: раньше ref никогда не заполнялся,
    // renderScene выходил рано и холст оставался полностью чёрным.
    let offscreen = offscreenRef.current;
    if (!offscreen) {
      offscreen = new OffscreenCanvas(w, h);
      offscreenRef.current = offscreen;
    }
    if (offscreen.width !== w || offscreen.height !== h) {
      offscreen.width = w;
      offscreen.height = h;
    }

    canvas.width = w;
    canvas.height = h;

    const ctx = canvas.getContext('2d');
    const octx = offscreen.getContext('2d');
    if (!ctx || !octx) return;

    // 1. Рисуем фон комнаты (всегда, даже если эскиз ещё не загружен).
    octx.clearRect(0, 0, w, h);

    let roomDrawn = false;
    try {
      if (customPhoto && roomImageRef.current) {
        // Подгоняем фото под холст (заполняем, обрезая по кратчайшей стороне).
        const img = roomImageRef.current;
        const scaleImg = Math.max(w / img.width, h / img.height);
        const sw = img.width * scaleImg;
        const sh = img.height * scaleImg;
        octx.drawImage(img, (w - sw) / 2, (h - sh) / 2, sw, sh);
        roomDrawn = true;
      }

      if (!roomDrawn) {
        room.renderBackground(offscreen);
        roomDrawn = true;
      }
    } catch {
      roomDrawn = false;
    }

    if (!roomDrawn) {
      // Запасной фон, если пресет не отрисовался: область не остаётся пустой.
      octx.fillStyle = '#111827';
      octx.fillRect(0, 0, w, h);
    }

    // 2. Рендерим ковёр в перспективе.
    const pixelCorners: Point2D[] = corners.map((c) => ({
      x: c.x * w,
      y: c.y * h,
    }));
    const rugSource = getRugSource();
    if (rugSource) {
      try {
        renderRugInRoom(offscreen, {
          width: w,
          height: h,
          rugImageData: rugSource.imageData,
          rugMask: rugSource.mask,
          corners: pixelCorners,
          scale,
          rotationDeg,
          pileTexture,
          shadowIntensity,
          brightness,
          mode: room.mode,
        });
      } catch {
        // Ошибка наложения ковра не должна гасить фон комнаты и маркеры.
      }
    }

    // 3. Копируем на основной холст.
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(offscreen, 0, 0);

    // 4. Рисуем маркеры углов.
    if (showMarkers) {
      ctx.save();
      ctx.strokeStyle = '#3b82f6';
      ctx.lineWidth = 2;
      ctx.fillStyle = '#ffffff';
      for (let i = 0; i < 4; i++) {
        const c = pixelCorners[i];
        ctx.beginPath();
        ctx.arc(c.x, c.y, CORNER_RADIUS, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        // Номер угла.
        ctx.fillStyle = '#3b82f6';
        ctx.font = 'bold 11px sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(i + 1), c.x, c.y);
        ctx.fillStyle = '#ffffff';
      }
      ctx.restore();
    }
  }, [
    prepared,
    mask,
    viewMode,
    sourceMode,
    colorMap,
    yarnPalette,
    corners,
    scale,
    rotationDeg,
    pileTexture,
    shadowIntensity,
    brightness,
    room,
    customPhoto,
    showMarkers,
    mirrored,
    getRugSource,
  ]);

  useEffect(() => {
    renderRef.current = renderScene;
    void renderScene();
  }, [renderScene]);

  /* Первая отрисовка после layout + перерисовка при изменении размеров окна.
     Без этого холст мог остаться нулевого размера (чёрный экран). */
  useEffect(() => {
    if (!open) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const observer = new ResizeObserver(() => {
      void renderRef.current();
    });
    observer.observe(canvas);
    void renderRef.current();
    return () => observer.disconnect();
  }, [open]);

  /* Загрузка выбранного пользователем фото комнаты в HTMLImageElement. */
  useEffect(() => {
    let cancelled = false;
    if (!customPhoto) {
      roomImageRef.current = null;
      if (open) void renderRef.current();
      return () => {
        cancelled = true;
      };
    }
    loadImage(customPhoto)
      .then((img) => {
        if (cancelled) return;
        roomImageRef.current = img;
        void renderRef.current();
      })
      .catch(() => {
        if (!cancelled) roomImageRef.current = null;
      });
    return () => {
      cancelled = true;
    };
  }, [customPhoto, open]);

  /* ------------------------------------------------------------------ */
  /*  Управление углами (drag)                                          */
  /* ------------------------------------------------------------------ */

  const getCanvasPoint = (clientX: number, clientY: number): { x: number; y: number } | null => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    return { x: clientX - rect.left, y: clientY - rect.top };
  };

  const handlePointerDown = (event: React.PointerEvent<HTMLCanvasElement>): void => {
    if (!prepared) return;
    const pt = getCanvasPoint(event.clientX, event.clientY);
    if (!pt) return;

    const w = canvasRef.current!.clientWidth;
    const h = canvasRef.current!.clientHeight;
    const pixelCorners: Point2D[] = corners.map((c) => ({ x: c.x * w, y: c.y * h }));

    // Проверяем клик по маркеру угла.
    let hitCorner: number | null = null;
    for (let i = 0; i < 4; i++) {
      const dx = pt.x - pixelCorners[i].x;
      const dy = pt.y - pixelCorners[i].y;
      if (dx * dx + dy * dy <= DRAG_HOVER_RADIUS * DRAG_HOVER_RADIUS) {
        hitCorner = i;
        break;
      }
    }

    // Если не попали в угол, проверяем центр ковра (перемещение всего ковра).
    const centerX =
      (pixelCorners[0].x + pixelCorners[1].x + pixelCorners[2].x + pixelCorners[3].x) / 4;
    const centerY =
      (pixelCorners[0].y + pixelCorners[1].y + pixelCorners[2].y + pixelCorners[3].y) / 4;
    const dcx = pt.x - centerX;
    const dcy = pt.y - centerY;
    const hitCenter = dcx * dcx + dcy * dcy <= DRAG_HOVER_RADIUS * DRAG_HOVER_RADIUS;

    dragRef.current = {
      active: true,
      cornerIndex: hitCorner !== null ? hitCorner : hitCenter ? -1 : null,
      startX: pt.x,
      startY: pt.y,
      startCorners: [...corners],
    };
    setIsDragging(true);
    canvasRef.current?.setPointerCapture(event.pointerId);
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLCanvasElement>): void => {
    const drag = dragRef.current;
    if (!drag.active || !prepared) return;

    const pt = getCanvasPoint(event.clientX, event.clientY);
    if (!pt) return;

    const w = canvasRef.current!.clientWidth;
    const h = canvasRef.current!.clientHeight;
    const dx = (pt.x - drag.startX) / w;
    const dy = (pt.y - drag.startY) / h;

    const nextCorners = [...drag.startCorners];
    if (drag.cornerIndex !== null && drag.cornerIndex >= 0) {
      // Перемещаем один угол.
      nextCorners[drag.cornerIndex] = {
        x: clamp(drag.startCorners[drag.cornerIndex].x + dx, 0, 1),
        y: clamp(drag.startCorners[drag.cornerIndex].y + dy, 0, 1),
      };
    } else if (drag.cornerIndex === -1) {
      // Перемещение всего ковра.
      for (let i = 0; i < 4; i++) {
        nextCorners[i] = {
          x: clamp(drag.startCorners[i].x + dx, 0, 1),
          y: clamp(drag.startCorners[i].y + dy, 0, 1),
        };
      }
    } else {
      return;
    }

    setCorners(nextCorners);
    void renderScene();
  };

  const handlePointerUp = (event: React.PointerEvent<HTMLCanvasElement>): void => {
    dragRef.current = { active: false, cornerIndex: null, startX: 0, startY: 0, startCorners: [] };
    setIsDragging(false);
    canvasRef.current?.releasePointerCapture(event.pointerId);
  };

  /* ------------------------------------------------------------------ */
  /*  Сброс углов по пресету                                            */
  /* ------------------------------------------------------------------ */

  const resetCorners = useCallback((): void => {
    setCorners([...room.defaultCorners]);
    void renderScene();
  }, [room.defaultCorners, renderScene]);

  /* ------------------------------------------------------------------ */
  /*  Скачивание PNG                                                    */
  /* ------------------------------------------------------------------ */

  const handleDownloadPng = useCallback((): void => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    // Рендер без маркеров для чистого фото.
    const wasShowing = showMarkers;
    if (wasShowing) {
      setShowMarkers(false);
    }

    // Даем время на перерисовку.
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        const dataUrl = canvas.toDataURL('image/png');
        const link = document.createElement('a');
        link.download = `primerka_${room.label.replace(/\s/g, '_')}.png`;
        link.href = dataUrl;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);

        if (wasShowing) {
          setShowMarkers(true);
          void renderScene();
        }
      });
    });
  }, [canvasRef, showMarkers, renderScene, room.label]);

  /* ------------------------------------------------------------------ */
  /*  Рендер UI                                                         */
  /* ------------------------------------------------------------------ */

  /* Хуки вызываются безусловно, ранний выход — только перед возвратом JSX. */
  if (!open) return null;

  const roomOptions = (
    <div className="space-y-2">
      {INTERIOR_ROOMS.map((r) => (
        <button
          key={r.id}
          type="button"
          onClick={() => {
            setRoomId(r.id);
            setCustomPhoto(null);
            setCorners([...r.defaultCorners]);
            setMirrored(isMirrored);
          }}
          className={`w-full flex items-center gap-2 rounded-md border px-2.5 py-2 text-left text-xs transition-colors ${
            roomId === r.id
              ? 'border-indigo-500 bg-indigo-500/15 text-indigo-300'
              : 'border-slate-700 bg-slate-800/50 text-slate-400 hover:border-slate-600 hover:text-slate-200'
          }`}
        >
          <Layout className="h-3 w-3 shrink-0" />
          <span className="truncate">{r.label}</span>
        </button>
      ))}
      <div className="border-t border-slate-800 pt-2">
        <label className="block text-xs text-slate-400 mb-1">Своё фото комнаты</label>
        <input
          type="file"
          accept="image/png,image/jpeg,image/webp"
          onChange={handleRoomPhotoChange}
          className="w-full text-xs text-slate-400"
        />
        {customPhoto && (
          <button
            type="button"
            onClick={() => setCustomPhoto(null)}
            className="mt-1 w-full rounded border border-slate-700 bg-slate-800/50 px-2 py-1 text-[10px] text-slate-400 transition-colors hover:bg-slate-700"
          >
            Убрать фото
          </button>
        )}
      </div>
    </div>
  );

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
      onMouseDown={onClose}
    >
      <div
        className="flex max-h-[98vh] w-full max-w-7xl flex-col overflow-hidden rounded-xl border border-slate-700 bg-[#0e131a] shadow-2xl"
        onMouseDown={(event) => event.stopPropagation()}
      >
        {/* Шапка модалки */}
        <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
          <h2 className="text-sm font-semibold text-slate-100">Живая примерка в интерьере</h2>
          <button
            type="button"
            className="rounded-md p-1.5 text-slate-500 transition-colors hover:bg-slate-800 hover:text-slate-200"
            onClick={onClose}
            title="Закрыть"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 flex overflow-hidden">
          {/* ================ Левая панель управления ================ */}
          <div className="w-[320px] shrink-0 overflow-y-auto border-r border-slate-800 bg-[#0d1117] p-4 space-y-4">
            <div className="space-y-2">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                Комната
              </div>
              {roomOptions}
            </div>

            <div className="space-y-2">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                Режим теней
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    const r = findInteriorRoom(roomId);
                    if (r) setRoomId(r.id === 'scandi-floor' ? 'loft-floor' : 'scandi-floor');
                  }}
                  className={`rounded-md border py-1.5 text-xs transition-colors ${
                    room.mode === 'floor'
                      ? 'border-indigo-500 bg-indigo-500/15 text-indigo-300'
                      : 'border-slate-700 bg-slate-800/50 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  На полу
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const r = findInteriorRoom(roomId);
                    if (r) setRoomId(r.id === 'light-wall' ? 'dark-wall' : 'light-wall');
                  }}
                  className={`rounded-md border py-1.5 text-xs transition-colors ${
                    room.mode === 'wall'
                      ? 'border-indigo-500 bg-indigo-500/15 text-indigo-300'
                      : 'border-slate-700 bg-slate-800/50 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  На стене
                </button>
              </div>
            </div>

            <div className="space-y-2">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                Источник ковра
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() => setSourceMode('original')}
                  className={`rounded-md border py-1.5 text-xs transition-colors ${
                    sourceMode === 'original'
                      ? 'border-indigo-500 bg-indigo-500/15 text-indigo-300'
                      : 'border-slate-700 bg-slate-800/50 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Оригинал
                </button>
                <button
                  type="button"
                  onClick={() => setSourceMode('yarn')}
                  className={`rounded-md border py-1.5 text-xs transition-colors ${
                    sourceMode === 'yarn'
                      ? 'border-indigo-500 bg-indigo-500/15 text-indigo-300'
                      : 'border-slate-700 bg-slate-800/50 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Цвета пряжи
                </button>
              </div>
              <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-400">
                <input
                  type="checkbox"
                  className="h-3.5 w-3.5 accent-indigo-500"
                  checked={mirrored}
                  onChange={() => setMirrored(!mirrored)}
                />
                Отзеркалить
              </label>
            </div>

            <div className="space-y-3">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                Настройки ковра
              </div>

              <div className="space-y-1.5">
                <label className="flex items-baseline justify-between text-xs text-slate-400">
                  <span>Масштаб</span>
                  <span className="text-slate-300 tabular-nums">{Math.round(scale * 100)} %</span>
                </label>
                <input
                  type="range"
                  min="50"
                  max="200"
                  step="5"
                  className="w-full accent-indigo-500"
                  value={scale * 100}
                  onChange={(e) => setScale(Number(e.target.value) / 100)}
                />
              </div>

              <div className="space-y-1.5">
                <label className="flex items-baseline justify-between text-xs text-slate-400">
                  <span>Поворот (°)</span>
                  <span className="text-slate-300 tabular-nums">{rotationDeg}°</span>
                </label>
                <input
                  type="range"
                  min="-45"
                  max="45"
                  step="1"
                  className="w-full accent-indigo-500"
                  value={rotationDeg}
                  onChange={(e) => setRotationDeg(Number(e.target.value))}
                />
              </div>

              <div className="space-y-1.5">
                <label className="flex items-baseline justify-between text-xs text-slate-400">
                  <span>Текстура ворса</span>
                  <span className="text-slate-300 tabular-nums">{pileTexture} %</span>
                </label>
                <input
                  type="range"
                  min="0"
                  max="100"
                  step="5"
                  className="w-full accent-indigo-500"
                  value={pileTexture}
                  onChange={(e) => setPileTexture(Number(e.target.value))}
                />
              </div>

              <div className="space-y-1.5">
                <label className="flex items-baseline justify-between text-xs text-slate-400">
                  <span>Тень</span>
                  <span className="text-slate-300 tabular-nums">{shadowIntensity} %</span>
                </label>
                <input
                  type="range"
                  min="0"
                  max="100"
                  step="5"
                  className="w-full accent-indigo-500"
                  value={shadowIntensity}
                  onChange={(e) => setShadowIntensity(Number(e.target.value))}
                />
              </div>

              <div className="space-y-1.5">
                <label className="flex items-baseline justify-between text-xs text-slate-400">
                  <span>Освещение ковра</span>
                  <span className="text-slate-300 tabular-nums">{brightness} %</span>
                </label>
                <input
                  type="range"
                  min="60"
                  max="140"
                  step="5"
                  className="w-full accent-indigo-500"
                  value={brightness}
                  onChange={(e) => setBrightness(Number(e.target.value))}
                />
              </div>
            </div>

            <div className="space-y-2">
              <button
                type="button"
                onClick={resetCorners}
                className="w-full rounded-md border border-slate-700 bg-slate-800/50 px-2.5 py-2 text-[11px] text-slate-300 transition-colors hover:border-slate-600 hover:text-slate-200"
              >
                <Zap className="h-3.5 w-3.5 mr-1.5" /> Сбросить углы по пресету
              </button>
              <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-400">
                <input
                  type="checkbox"
                  className="h-3.5 w-3.5 accent-indigo-500"
                  checked={showMarkers}
                  onChange={() => setShowMarkers(!showMarkers)}
                />
                Скрыть маркеры углов
              </label>
            </div>

            <div className="mt-4">
              <button
                type="button"
                onClick={handleDownloadPng}
                disabled={!prepared}
                className="w-full rounded-md bg-indigo-500 px-3 py-2.5 text-xs font-medium text-white transition-colors disabled:opacity-50 disabled:cursor-not-allowed hover:bg-indigo-400"
              >
                <Download className="h-3.5 w-3.5 mr-2" />
                Скачать фото примерки (PNG)
              </button>
            </div>
          </div>

          {/* ================ Центральный холст ================ */}
          <div className="flex-1 relative bg-[#0a0e13] min-w-0">
            <canvas
              ref={canvasRef}
              className="w-full h-full block bg-[#0a0e13]"
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerLeave={handlePointerUp}
              style={{ cursor: isDragging ? 'grabbing' : 'default' }}
            />
            <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
              {isDragging && (
                <div className="rounded-md border border-indigo-500/50 bg-indigo-500/10 px-3 py-1 text-[11px] text-indigo-300">
                  Перемещение ковра
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Подвал */}
        <div className="border-t border-slate-800 px-4 py-3">
          <p className="text-[10px] text-slate-500">
            Тяните углы ковра для перспективы, центр — для перемещения. Рендер полностью локальный,
            без интернета.
          </p>
        </div>
      </div>
    </div>
  );
}
