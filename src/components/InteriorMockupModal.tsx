/**
 * Модальное окно «Живая примерка ковра в интерьере».
 *
 * Предпросмотр (60 FPS, GPU):
 *  - фон комнаты — обычный `<img>` (нейтральный пресет-фон или фото-шаблон);
 *  - ковёр — `<canvas>` с реальной прозрачностью по маске, наложенный на
 *    четыре угла через аппаратный CSS `transform: matrix3d(...)` (гомография);
 *  - тень — CSS `filter: drop-shadow(...)`, строго по силуэту ковра
 *    (без квадратной серой подложки и без обрезки при повороте);
 *  - яркость — CSS `filter: brightness(...)`.
 *
 * Фото-шаблоны: загрузка своей фотографии комнаты → подгонка четырёх углов →
 * «Сохранить как шаблон» → выбор шаблона в один клик. Хранение через
 * IPC (<userData>/room-templates.json) с fallback на localStorage.
 *
 * Экспорт PNG — однокачественный оффлайн-рендер через
 * src/engine/interiorMockup.ts (renderRugInRoom) в 2× разрешении.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactElement } from 'react';
import {
  Download,
  Image as ImageIcon,
  Layout,
  Plus,
  Save,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import type { Point2D } from '../engine/interiorMockup';
import {
  applyPileTexture,
  computeRugMatrix3d,
  mirrorMaskHorizontally,
  mirrorRgbaHorizontally,
  renderRugInRoom,
} from '../engine/interiorMockup';
import {
  findInteriorRoom,
  getDefaultInteriorRoom,
  INTERIOR_ROOMS,
} from '../data/interiorRooms';
import {
  listRoomTemplates,
  persistRoomTemplate,
  removeRoomTemplate,
} from '../store/storage';
import type { PreparedImage } from '../engine/imageMask';
import { composeRugPixels } from '../engine/canvasRender';
import type { Rgb, SavedRoomTemplate, ViewMode } from '../types';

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

/** Радиус захвата маркера угла, px. */
const CORNER_HIT_RADIUS = 16;
/** Множитель разрешения экспорта PNG (2× для чёткости). */
const EXPORT_SCALE = 2;

type BgKind = 'preset' | 'template' | 'draft';
type RugMode = 'floor' | 'wall';

/** Стандартные углы размещения ковра для режима (из нейтральных пресетов). */
function defaultQuadForMode(mode: RugMode): Point2D[] {
  const preset = INTERIOR_ROOMS.find((r) => r.mode === mode) ?? INTERIOR_ROOMS[0];
  return preset.defaultCorners.map((p) => ({ ...p }));
}

/** Точка внутри четырёхугольника (ray casting). */
function pointInQuad(p: Point2D, quad: Point2D[]): boolean {
  let inside = false;
  for (let i = 0, j = 3; i < 4; j = i++) {
    const a = quad[i];
    const b = quad[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) {
      inside = !inside;
    }
  }
  return inside;
}

/** Имя файла без запрещённых символов. */
function sanitizeFilename(name: string): string {
  return name.replace(/[\\/:*?"<>|\s]+/g, '_') || 'primerka';
}

interface DragState {
  kind: 'corner' | 'move' | null;
  cornerIndex: number;
  startX: number;
  startY: number;
  startCorners: Point2D[];
}

export default function InteriorMockupModal(props: InteriorMockupModalProps): ReactElement | null {
  const { open, onClose, prepared, mask, yarnPalette, colorMap, isMirrored } = props;

  const stageRef = useRef<HTMLDivElement | null>(null);
  const rugCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const bgImgRef = useRef<HTMLImageElement | null>(null);
  const dragRef = useRef<DragState>({
    kind: null,
    cornerIndex: -1,
    startX: 0,
    startY: 0,
    startCorners: [],
  });

  /* ----------------------------- Фон ----------------------------- */
  const [templates, setTemplates] = useState<SavedRoomTemplate[]>([]);
  const [templatesLoaded, setTemplatesLoaded] = useState(false);
  const [bgKind, setBgKind] = useState<BgKind>('preset');
  const [presetId, setPresetId] = useState(getDefaultInteriorRoom().id);
  const [presetBgUrl, setPresetBgUrl] = useState<string | null>(null);
  const [activeTemplateId, setActiveTemplateId] = useState<string | null>(null);
  const [draftPhoto, setDraftPhoto] = useState<string | null>(null);
  const [draftName, setDraftName] = useState('');
  const [saveStatus, setSaveStatus] = useState<string | null>(null);

  /* --------------------------- Ковёр ----------------------------- */
  const [mode, setMode] = useState<RugMode>(getDefaultInteriorRoom().mode);
  const [sourceMode, setSourceMode] = useState<'yarn' | 'original'>('yarn');
  const [mirrored, setMirrored] = useState(isMirrored);
  const [showMarkers, setShowMarkers] = useState(true);
  const [scale, setScale] = useState(1);
  const [rotationDeg, setRotationDeg] = useState(0);
  const [pileTexture, setPileTexture] = useState(30);
  const [shadowIntensity, setShadowIntensity] = useState(40);
  const [brightness, setBrightness] = useState(100);
  const [stageSize, setStageSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  const [isDragging, setIsDragging] = useState(false);

  const activeTemplate = templates.find((t) => t.id === activeTemplateId) ?? null;
  const preset = findInteriorRoom(presetId) ?? getDefaultInteriorRoom();

  /* Углы ковра (нормализованные 0..1) — объявлены до rugMatrix. */
  const [corners, setCorners] = useState<Point2D[]>(() =>
    defaultQuadForMode(getDefaultInteriorRoom().mode),
  );

  const bgUrl =
    bgKind === 'template'
      ? (activeTemplate?.imageDataUrl ?? null)
      : bgKind === 'draft'
        ? draftPhoto
        : presetBgUrl;

  const bgLabel =
    bgKind === 'template'
      ? (activeTemplate?.name ?? 'шаблон')
      : bgKind === 'draft'
        ? 'новое_фото'
        : preset.label;

  /* ------------------------------------------------------------------ */
  /*  Загрузка сохранённых фото-шаблонов                                */
  /* ------------------------------------------------------------------ */

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    listRoomTemplates()
      .then((list) => {
        if (cancelled) return;
        setTemplates(list);
        setTemplatesLoaded(true);
      })
      .catch(() => {
        if (!cancelled) setTemplatesLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  /* Если выбранный шаблон исчез (удалён/не загрузился) — возврат к пресету. */
  useEffect(() => {
    if (templatesLoaded && bgKind === 'template' && !activeTemplate) {
      setBgKind('preset');
      setActiveTemplateId(null);
    }
  }, [templatesLoaded, bgKind, activeTemplate]);

  /* ------------------------------------------------------------------ */
  /*  Генерация нейтрального пресет-фона в data:URL (для <img>)         */
  /* ------------------------------------------------------------------ */

  useEffect(() => {
    if (bgKind !== 'preset') return;
    let cancelled = false;
    const off = new OffscreenCanvas(1600, 1000);
    preset.renderBackground(off);
    off
      .convertToBlob({ type: 'image/jpeg', quality: 0.92 })
      .then((blob) => {
        if (cancelled) return;
        const reader = new FileReader();
        reader.onload = () => {
          if (!cancelled && typeof reader.result === 'string') {
            setPresetBgUrl(reader.result);
          }
        };
        reader.readAsDataURL(blob);
      })
      .catch(() => {
        /* офлайн-фон не критичен — останется нейтральная заливка */
      });
    return () => {
      cancelled = true;
    };
  }, [bgKind, preset]);

  /* ------------------------------------------------------------------ */
  /*  Пиксели ковра для предпросмотра (прозрачность по маске)            */
  /* ------------------------------------------------------------------ */

  const getRugSource = useCallback(
    (): { imageData: ImageData; mask: Uint8Array | null } | null => {
      if (!prepared) return null;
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
        mirrorRgbaHorizontally(pixels, prepared.width, prepared.height);
        rugMask = mask ? mirrorMaskHorizontally(mask, prepared.width, prepared.height) : null;
      }
      return {
        imageData: new ImageData(new Uint8ClampedArray(pixels), prepared.width, prepared.height),
        mask: rugMask,
      };
    },
    [prepared, mask, sourceMode, colorMap, yarnPalette, mirrored],
  );

  /* Отрисовка ковра в <canvas> натурального размера (прозрачный фон). */
  useEffect(() => {
    const canvas = rugCanvasRef.current;
    if (!canvas || !prepared) return;
    const rw = prepared.width;
    const rh = prepared.height;
    canvas.width = rw;
    canvas.height = rh;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const pixels = composeRugPixels({
      source: prepared.imageData.data,
      width: rw,
      height: rh,
      mask,
      viewMode: sourceMode,
      colorMap,
      palette: yarnPalette ?? null,
      highlightColor: null,
    });
    if (mirrored) mirrorRgbaHorizontally(pixels, rw, rh);
    applyPileTexture(pixels, rw, rh, pileTexture);
    ctx.putImageData(new ImageData(new Uint8ClampedArray(pixels), rw, rh), 0, 0);
  }, [prepared, mask, sourceMode, colorMap, yarnPalette, mirrored, pileTexture]);

  /* ------------------------------------------------------------------ */
  /*  Замер размеров сцены (для гомографии в пиксели контейнера)         */
  /* ------------------------------------------------------------------ */

  useEffect(() => {
    if (!open) return;
    const el = stageRef.current;
    if (!el) return;
    const observer = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (!rect) return;
      setStageSize({ w: rect.width, h: rect.height });
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [open]);

  /* CSS matrix3d: натуральный прямоугольник ковра → четыре угла сцены. */
  const rugMatrix = useMemo<string | null>(() => {
    if (!prepared || stageSize.w <= 0 || stageSize.h <= 0) return null;
    const pixelCorners = cornersToPixels(corners, stageSize.w, stageSize.h);
    try {
      return computeRugMatrix3d({
        rugWidth: prepared.width,
        rugHeight: prepared.height,
        corners: pixelCorners,
        scale,
        rotationDeg,
      });
    } catch {
      return null;
    }
  }, [prepared, corners, stageSize, scale, rotationDeg]);

  /* ------------------------------------------------------------------ */
  /*  Углы ковра — см. объявление выше                                  */
  /* ------------------------------------------------------------------ */

  const resetCorners = useCallback((): void => {
    if (bgKind === 'template' && activeTemplate) {
      setCorners(activeTemplate.corners.map((p) => ({ ...p })));
      return;
    }
    setCorners(defaultQuadForMode(mode));
  }, [bgKind, activeTemplate, mode]);

  /* ------------------------------------------------------------------ */
  /*  Управление углами (drag мышью/тачем)                              */
  /* ------------------------------------------------------------------ */

  const getStagePoint = (clientX: number, clientY: number): Point2D | null => {
    const el = stageRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    return { x: clientX - rect.left, y: clientY - rect.top };
  };

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (!prepared) return;
    const el = stageRef.current;
    if (!el) return;
    const pt = getStagePoint(event.clientX, event.clientY);
    if (!pt) return;
    const rect = el.getBoundingClientRect();

    const pixelCorners = cornersToPixels(corners, rect.width, rect.height);

    let hitCorner = -1;
    for (let i = 0; i < 4; i++) {
      const dx = pt.x - pixelCorners[i].x;
      const dy = pt.y - pixelCorners[i].y;
      if (dx * dx + dy * dy <= CORNER_HIT_RADIUS * CORNER_HIT_RADIUS) {
        hitCorner = i;
        break;
      }
    }

    const kind: DragState['kind'] =
      hitCorner >= 0 ? 'corner' : pointInQuad(pt, pixelCorners) ? 'move' : null;
    if (!kind) return;

    dragRef.current = {
      kind,
      cornerIndex: hitCorner,
      startX: pt.x,
      startY: pt.y,
      startCorners: corners.map((p) => ({ ...p })),
    };
    setIsDragging(true);
    el.setPointerCapture(event.pointerId);
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>): void => {
    const drag = dragRef.current;
    if (!drag.kind) return;
    const el = stageRef.current;
    if (!el) return;
    const pt = getStagePoint(event.clientX, event.clientY);
    if (!pt) return;
    const rect = el.getBoundingClientRect();
    const dx = (pt.x - drag.startX) / rect.width;
    const dy = (pt.y - drag.startY) / rect.height;

    const next = drag.startCorners.map((p) => ({ ...p }));
    if (drag.kind === 'corner' && drag.cornerIndex >= 0) {
      const i = drag.cornerIndex;
      next[i] = {
        x: clamp01(drag.startCorners[i].x + dx),
        y: clamp01(drag.startCorners[i].y + dy),
      };
    } else if (drag.kind === 'move') {
      for (let i = 0; i < 4; i++) {
        next[i] = {
          x: clamp01(drag.startCorners[i].x + dx),
          y: clamp01(drag.startCorners[i].y + dy),
        };
      }
    } else {
      return;
    }
    setCorners(next);
  };

  const handlePointerUp = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (!dragRef.current.kind) return;
    dragRef.current = { kind: null, cornerIndex: -1, startX: 0, startY: 0, startCorners: [] };
    setIsDragging(false);
    stageRef.current?.releasePointerCapture(event.pointerId);
  };

  /* ------------------------------------------------------------------ */
  /*  Выбор фона                                                        */
  /* ------------------------------------------------------------------ */

  const selectPreset = useCallback(
    (id: string): void => {
      const next = findInteriorRoom(id) ?? getDefaultInteriorRoom();
      setPresetId(next.id);
      setBgKind('preset');
      setActiveTemplateId(null);
      setDraftPhoto(null);
      setMode(next.mode);
      setCorners(next.defaultCorners.map((p) => ({ ...p })));
      setSaveStatus(null);
    },
    [],
  );

  const selectTemplate = useCallback((template: SavedRoomTemplate): void => {
    setBgKind('template');
    setActiveTemplateId(template.id);
    setDraftPhoto(null);
    setMode(template.mode);
    setCorners(template.corners.map((p) => ({ ...p })));
    setShadowIntensity(template.shadowIntensity);
    setBrightness(template.brightness);
    setSaveStatus(null);
  }, []);

  const handleModeChange = (nextMode: RugMode): void => {
    if (bgKind === 'preset') {
      const target = INTERIOR_ROOMS.find((r) => r.mode === nextMode);
      if (target) {
        selectPreset(target.id);
        return;
      }
    }
    setMode(nextMode);
  };

  /* ------------------------------------------------------------------ */
  /*  Загрузка и сохранение фото-шаблона                                */
  /* ------------------------------------------------------------------ */

  const handlePhotoUpload = (event: React.ChangeEvent<HTMLInputElement>): void => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result !== 'string') return;
      setDraftPhoto(reader.result);
      setBgKind('draft');
      setActiveTemplateId(null);
      setCorners(defaultQuadForMode(mode));
      setDraftName('');
      setSaveStatus(null);
    };
    reader.readAsDataURL(file);
  };

  const cancelDraft = (): void => {
    setDraftPhoto(null);
    setDraftName('');
    setSaveStatus(null);
    if (activeTemplate && templates.some((t) => t.id === activeTemplate.id)) {
      setBgKind('template');
    } else {
      setBgKind('preset');
      setActiveTemplateId(null);
    }
  };

  const handleSaveTemplate = async (): Promise<void> => {
    if (!draftPhoto) return;
    const name = draftName.trim() || `Комната ${templates.length + 1}`;
    const template: SavedRoomTemplate = {
      id: `room-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      name,
      mode,
      imageDataUrl: draftPhoto,
      corners: corners.map((p) => ({ ...p })),
      shadowIntensity,
      brightness,
    };
    const ok = await persistRoomTemplate(template);
    if (ok) {
      setTemplates((prev) => [...prev.filter((t) => t.id !== template.id), template]);
      setTemplatesLoaded(true);
      setBgKind('template');
      setActiveTemplateId(template.id);
      setDraftPhoto(null);
      setDraftName('');
      setSaveStatus('Шаблон сохранён');
    } else {
      setSaveStatus('Не удалось сохранить шаблон');
    }
  };

  const handleDeleteTemplate = async (id: string): Promise<void> => {
    const ok = await removeRoomTemplate(id);
    if (!ok) return;
    setTemplates((prev) => prev.filter((t) => t.id !== id));
    if (activeTemplateId === id) {
      selectPreset(getDefaultInteriorRoom().id);
    }
  };

  /* ------------------------------------------------------------------ */
  /*  Однокачественный экспорт PNG (оффлайн, 2×)                        */
  /* ------------------------------------------------------------------ */

  const handleDownloadPng = useCallback(async (): Promise<void> => {
    const stage = stageRef.current;
    if (!stage || !prepared) return;
    const rect = stage.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const ew = Math.round(rect.width * EXPORT_SCALE);
    const eh = Math.round(rect.height * EXPORT_SCALE);
    const off = new OffscreenCanvas(ew, eh);
    const octx = off.getContext('2d');
    if (!octx) return;

    /* 1. Фон комнаты (cover-fit, как в предпросмотре). */
    const img = bgImgRef.current;
    if (img && img.complete && img.naturalWidth > 0) {
      const k = Math.max(ew / img.naturalWidth, eh / img.naturalHeight);
      const dw = img.naturalWidth * k;
      const dh = img.naturalHeight * k;
      octx.drawImage(img, (ew - dw) / 2, (eh - dh) / 2, dw, dh);
    } else {
      octx.fillStyle = '#111827';
      octx.fillRect(0, 0, ew, eh);
    }

    /* 2. Ковёр в перспективе (полный движок: маска, текстура, тень, свет). */
    const rugSource = getRugSource();
    if (rugSource) {
      try {
        renderRugInRoom(off, {
          width: ew,
          height: eh,
          rugImageData: rugSource.imageData,
          rugMask: rugSource.mask,
          corners: cornersToPixels(corners, ew, eh),
          scale,
          rotationDeg,
          pileTexture,
          shadowIntensity,
          brightness,
          mode,
        });
      } catch {
        /* фон остаётся без ковра — не ломаем экспорт */
      }
    }

    /* 3. Скачивание. */
    try {
      const blob = await off.convertToBlob({ type: 'image/png' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.download = `primerka_${sanitizeFilename(bgLabel)}.png`;
      link.href = url;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch {
      /* пользователь отменил скачивание */
    }
  }, [
    prepared,
    getRugSource,
    corners,
    scale,
    rotationDeg,
    pileTexture,
    shadowIntensity,
    brightness,
    mode,
    bgLabel,
  ]);

  /* ------------------------------------------------------------------ */
  /*  Рендер UI                                                         */
  /* ------------------------------------------------------------------ */

  /* Хуки вызываются безусловно, ранний выход — только перед возвратом JSX. */
  if (!open) return null;

  const shadowFilter = buildDropShadow(shadowIntensity, mode);

  const presetButtons = INTERIOR_ROOMS.map((r) => (
    <button
      key={r.id}
      type="button"
      onClick={() => selectPreset(r.id)}
      className={`w-full flex items-center gap-2 rounded-md border px-2.5 py-2 text-left text-xs transition-colors ${
        bgKind === 'preset' && presetId === r.id
          ? 'border-indigo-500 bg-indigo-500/15 text-indigo-300'
          : 'border-slate-700 bg-slate-800/50 text-slate-400 hover:border-slate-600 hover:text-slate-200'
      }`}
    >
      <Layout className="h-3 w-3 shrink-0" />
      <span className="truncate">{r.label}</span>
    </button>
  ));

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
            {/* --- Фон: пресеты --- */}
            <div className="space-y-2">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                Комната
              </div>
              <div className="space-y-2">{presetButtons}</div>
            </div>

            {/* --- Мои фото-шаблоны --- */}
            <div className="space-y-2">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                Мои фото-шаблоны
              </div>

              <label className="flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-md border border-dashed border-slate-600 bg-slate-800/40 px-2.5 py-2 text-xs text-slate-300 transition-colors hover:border-indigo-500 hover:text-indigo-300">
                <Plus className="h-3.5 w-3.5" />
                Загрузить фото комнаты
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  onChange={handlePhotoUpload}
                  className="hidden"
                />
              </label>

              {bgKind === 'draft' && draftPhoto && (
                <div className="space-y-1.5 rounded-md border border-indigo-500/40 bg-indigo-500/10 p-2">
                  <div className="text-[10px] leading-snug text-indigo-300">
                    Подгоните четыре угла под перспективу фото и сохраните шаблон.
                  </div>
                  <input
                    type="text"
                    value={draftName}
                    onChange={(e) => setDraftName(e.target.value)}
                    placeholder="Название, например «Гостиная у окна»"
                    className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-xs text-slate-200 placeholder:text-slate-600 focus:border-indigo-500 focus:outline-none"
                  />
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      onClick={() => void handleSaveTemplate()}
                      className="flex items-center justify-center gap-1.5 rounded-md bg-indigo-500 px-2 py-1.5 text-[11px] font-medium text-white transition-colors hover:bg-indigo-400"
                    >
                      <Save className="h-3 w-3" /> Сохранить
                    </button>
                    <button
                      type="button"
                      onClick={cancelDraft}
                      className="rounded-md border border-slate-700 bg-slate-800/50 px-2 py-1.5 text-[11px] text-slate-400 transition-colors hover:border-slate-600 hover:text-slate-200"
                    >
                      Отмена
                    </button>
                  </div>
                  {saveStatus && (
                    <div className="text-[10px] text-emerald-400">{saveStatus}</div>
                  )}
                </div>
              )}

              {templates.length > 0 ? (
                <div className="grid grid-cols-2 gap-1.5">
                  {templates.map((t) => (
                    <div
                      key={t.id}
                      role="button"
                      tabIndex={0}
                      onClick={() => selectTemplate(t)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') selectTemplate(t);
                      }}
                      className={`group relative cursor-pointer overflow-hidden rounded-md border transition-colors ${
                        bgKind === 'template' && activeTemplateId === t.id
                          ? 'border-indigo-500 ring-1 ring-indigo-500/50'
                          : 'border-slate-700 hover:border-slate-500'
                      }`}
                    >
                      <img
                        src={t.imageDataUrl}
                        alt={t.name}
                        className="h-14 w-full bg-slate-900 object-cover"
                        draggable={false}
                      />
                      <div className="truncate px-1.5 py-1 text-[10px] text-slate-300">
                        {t.name}
                      </div>
                      <button
                        type="button"
                        title="Удалить шаблон"
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleDeleteTemplate(t.id);
                        }}
                        className="absolute right-1 top-1 rounded bg-black/60 p-0.5 text-slate-400 opacity-0 transition-opacity hover:text-red-400 group-hover:opacity-100"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-[10px] leading-snug text-slate-600">
                  Нет сохранённых шаблонов. Загрузите фото своей комнаты — углы запомнятся для
                  быстрой примерки.
                </p>
              )}
            </div>

            {/* --- Режим: пол / стена --- */}
            <div className="space-y-2">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                Размещение
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() => handleModeChange('floor')}
                  className={`rounded-md border py-1.5 text-xs transition-colors ${
                    mode === 'floor'
                      ? 'border-indigo-500 bg-indigo-500/15 text-indigo-300'
                      : 'border-slate-700 bg-slate-800/50 text-slate-400 hover:border-slate-600 hover:text-slate-200'
                  }`}
                >
                  На полу
                </button>
                <button
                  type="button"
                  onClick={() => handleModeChange('wall')}
                  className={`rounded-md border py-1.5 text-xs transition-colors ${
                    mode === 'wall'
                      ? 'border-indigo-500 bg-indigo-500/15 text-indigo-300'
                      : 'border-slate-700 bg-slate-800/50 text-slate-400 hover:border-slate-600 hover:text-slate-200'
                  }`}
                >
                  На стене
                </button>
              </div>
            </div>

            {/* --- Источник ковра --- */}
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
                      : 'border-slate-700 bg-slate-800/50 text-slate-400 hover:border-slate-600 hover:text-slate-200'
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
                      : 'border-slate-700 bg-slate-800/50 text-slate-400 hover:border-slate-600 hover:text-slate-200'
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

            {/* --- Настройки ковра --- */}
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
                <Zap className="h-3.5 w-3.5 mr-1.5" /> Сбросить углы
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
                onClick={() => void handleDownloadPng()}
                disabled={!prepared}
                className="w-full rounded-md bg-indigo-500 px-3 py-2.5 text-xs font-medium text-white transition-colors disabled:opacity-50 disabled:cursor-not-allowed hover:bg-indigo-400"
              >
                <Download className="h-3.5 w-3.5 mr-2" />
                Скачать фото примерки (PNG)
              </button>
            </div>
          </div>

          {/* ================ Центральная сцена ================ */}
          <div className="flex-1 relative bg-[#0a0e13] min-w-0">
            <div
              ref={stageRef}
              className={`absolute inset-0 overflow-hidden ${prepared ? 'cursor-grab active:cursor-grabbing' : ''}`}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerUp}
            >
              {/* 1. Фон комнаты — обычный <img> (cover-fit). */}
              {bgUrl ? (
                <img
                  ref={bgImgRef}
                  src={bgUrl}
                  alt="Фон комнаты"
                  className="absolute inset-0 h-full w-full object-cover select-none"
                  draggable={false}
                />
              ) : (
                <div className="absolute inset-0 bg-[#111827]" />
              )}

              {/* 2. Ковёр: matrix3d (GPU) + тень строго по силуэту. */}
              {prepared && (
                <div
                  className="absolute inset-0"
                  style={{ filter: shadowFilter, willChange: 'filter' }}
                >
                  <canvas
                    ref={rugCanvasRef}
                    className="pointer-events-none absolute left-0 top-0"
                    style={{
                      width: prepared.width,
                      height: prepared.height,
                      transformOrigin: '0 0',
                      transform: rugMatrix ?? 'none',
                      visibility: rugMatrix ? 'visible' : 'hidden',
                      filter: `brightness(${brightness}%)`,
                      willChange: 'transform',
                    }}
                  />
                </div>
              )}

              {/* 3. Маркеры углов (перетаскиваются мышью/тачем). */}
              {showMarkers &&
                corners.map((c, i) => (
                  <div
                    key={i}
                    className="pointer-events-none absolute z-10 flex h-5 w-5 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border-2 border-indigo-500 bg-white text-[9px] font-bold text-indigo-600 shadow"
                    style={{ left: `${c.x * 100}%`, top: `${c.y * 100}%` }}
                  >
                    {i + 1}
                  </div>
                ))}
            </div>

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
            Тяните маркеры углов для перспективы, центр ковра — для перемещения. Свои фото комнат
            сохраняются как шаблоны и работают без интернета.
          </p>
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  Вспомогательные функции                                           */
/* ------------------------------------------------------------------ */

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

/** Нормализованные углы → пиксели сцены. */
function cornersToPixels(corners: Point2D[], w: number, h: number): Point2D[] {
  return corners.map((c) => ({ x: c.x * w, y: c.y * h }));
}

/**
 * CSS drop-shadow строго по силуэту ковра (alpha-канал canvas).
 * Направление — вниз для пола, вбок-вниз для стены; при 0 % тень отключается.
 */
function buildDropShadow(intensity: number, mode: RugMode): string {
  const s = Math.max(0, Math.min(100, intensity)) / 100;
  if (s <= 0) return 'none';
  const alpha = (s * 0.55).toFixed(3);
  if (mode === 'wall') {
    const dx = Math.round(2 + s * 6);
    const dy = Math.round(3 + s * 8);
    const blur = Math.round(5 + s * 14);
    return `drop-shadow(${dx}px ${dy}px ${blur}px rgba(0,0,0,${alpha}))`;
  }
  const dy = Math.round(4 + s * 14);
  const blur = Math.round(6 + s * 18);
  return `drop-shadow(0 ${dy}px ${blur}px rgba(0,0,0,${alpha}))`;
}
