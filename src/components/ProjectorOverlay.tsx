/**
 * Полноэкранный оверлей «Режим проектора».
 * Показывает только холст на чёрном фоне с мини-панелью управления:
 * - переключение Контуры / Цвета / Оригинал
 * - Белые линии на чёрном (инверсия контуров)
 * - Отзеркалить (горизонтальное зеркалирование)
 * - Масштаб / «Вписать в экран» — панель самого CanvasWorkspace
 *   (колесо мыши, кнопки +/− и «Вписать»)
 * - Выход по Esc или кнопке
 *
 * Контейнер вокруг холста имеет явные размеры (flex-1 w-full min-h-0),
 * поэтому секция CanvasWorkspace растягивается на весь экран и никогда
 * не схлопывается в нулевую высоту (иначе — чёрный экран).
 */
import { useEffect, useState } from 'react';
import type { ReactElement } from 'react';
import {
  Image as ImageIcon,
  Maximize2,
  Monitor,
  Palette,
  RefreshCcw,
  Spline,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { ContourPath, ViewMode } from '../types';
import type { PreparedImage } from '../engine/imageMask';
import CanvasWorkspace from './CanvasWorkspace';

interface ProjectorOverlayProps {
  /** Видимость оверлея. */
  open: boolean;
  /** Закрыть оверлей. */
  onClose: () => void;
  prepared: PreparedImage | null;
  mask: Uint8Array | null;
  viewMode: ViewMode;
  onViewModeChange: (mode: ViewMode) => void;
  contourPaths: ContourPath[] | null;
  contourThicknessPx: number;
  contourInverted: boolean;
  onToggleInverted: () => void;
  isMirrored: boolean;
  onToggleMirrored: () => void;
  yarnPalette: { r: number; g: number; b: number }[] | null;
  colorMap: Int16Array | null;
}

const VIEW_MODES: readonly { key: ViewMode; label: string; icon: LucideIcon }[] = [
  { key: 'contours', label: 'Контуры', icon: Spline },
  { key: 'yarn', label: 'Цвета', icon: Palette },
  { key: 'original', label: 'Оригинал', icon: ImageIcon },
];

export default function ProjectorOverlay(props: ProjectorOverlayProps): ReactElement | null {
  const {
    open,
    prepared,
    mask,
    viewMode,
    onViewModeChange,
    contourPaths,
    contourThicknessPx,
    contourInverted,
    onToggleInverted,
    isMirrored,
    onToggleMirrored,
    yarnPalette,
    colorMap,
    onClose,
  } = props;

  /* Выход по Esc: слушаем в фазе capture на window, чтобы событие не
     перехватывалось никаким дочерним контейнером. */
  useEffect(() => {
    if (!open) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [open, onClose]);

  /* Масштаб холста: верхняя панель инструментов скрыта (не дублируем кнопки),
     управление масштабом живёт в мини-панели внизу. */
  const [canvasZoom, setCanvasZoom] = useState(1);
  const [zoomRequest, setZoomRequest] = useState<{ zoom: number; nonce: number } | null>(null);
  const [fitNonce, setFitNonce] = useState(0);

  const applyZoom = (factor: number): void => {
    setZoomRequest((previous) => ({
      zoom: canvasZoom * factor,
      nonce: (previous ? previous.nonce : 0) + 1,
    }));
  };

  /* Хуки вызываются безусловно, ранний выход — только перед возвратом JSX. */
  if (!open) {
    return null;
  }

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-black">
      {/* Контейнер холста: явные ненулевые размеры на всю оставшуюся высоту */}
      <div className="relative flex min-h-0 w-full flex-1 overflow-hidden bg-black">
        <CanvasWorkspace
          prepared={prepared}
          mask={mask}
          tool="hand"
          showMask={false}
          viewMode={viewMode}
          highlightColor={null}
          yarnPalette={yarnPalette}
          colorMap={colorMap}
          contourPaths={contourPaths}
          contourThicknessPx={contourThicknessPx}
          contourInverted={contourInverted}
          isMirrored={isMirrored}
          complexityReport={null}
          fileName={null}
          error={null}
          onFile={() => {}}
          onOpenFile={() => {}}
          onWandClick={() => {}}
          onEyedropperClick={() => {}}
          onViewModeChange={onViewModeChange}
          onToggleMask={() => {}}
          onToggleMirrored={onToggleMirrored}
          onEnterProjectorMode={() => {}}
          hideToolbar
          zoomRequest={zoomRequest}
          fitRequestNonce={fitNonce}
          onZoomChange={setCanvasZoom}
        />
      </div>

      {/* Мини-панель управления внизу */}
      <div className="absolute left-1/2 bottom-8 -translate-x-1/2 flex items-center gap-2 rounded-full border border-slate-800 bg-slate-900/90 px-3 py-2 shadow-2xl backdrop-blur-md">
        <div className="flex items-center gap-1 mr-4">
          {VIEW_MODES.map((m) => (
            <button
              key={m.key}
              type="button"
              className={`px-2.5 py-1 text-xs rounded transition-colors ${
                viewMode === m.key
                  ? 'bg-indigo-500 text-white'
                  : 'text-slate-400 hover:text-white hover:bg-slate-800'
              }`}
              onClick={() => onViewModeChange(m.key)}
              title={m.label}
            >
              {m.label}
            </button>
          ))}
        </div>
        {/* Масштаб: верхняя панель холста скрыта, кнопки живут здесь */}
        <div className="flex items-center gap-1 mr-2">
          <button
            type="button"
            className="p-1.5 rounded-full bg-slate-800 text-slate-400 transition-colors hover:text-white"
            onClick={() => applyZoom(1 / 1.25)}
            title="Отдалить"
          >
            <ZoomOut className="h-4 w-4" />
          </button>
          <span className="w-11 text-center text-[11px] tabular-nums text-slate-400">
            {Math.round(canvasZoom * 100)} %
          </span>
          <button
            type="button"
            className="p-1.5 rounded-full bg-slate-800 text-slate-400 transition-colors hover:text-white"
            onClick={() => applyZoom(1.25)}
            title="Приблизить"
          >
            <ZoomIn className="h-4 w-4" />
          </button>
          <button
            type="button"
            className="p-1.5 rounded-full bg-slate-800 text-slate-400 transition-colors hover:text-white"
            onClick={() => setFitNonce((nonce) => nonce + 1)}
            title="Вписать в экран"
          >
            <Maximize2 className="h-4 w-4" />
          </button>
        </div>
        <button
          type="button"
          className={`p-1.5 rounded-full transition-colors ${
            contourInverted
              ? 'bg-indigo-500 text-white'
              : 'bg-slate-800 text-slate-400 hover:text-white hover:bg-slate-800'
          }`}
          onClick={onToggleInverted}
          title="Инверсия контуров (белые линии на чёрном)"
        >
          <Monitor className="h-4 w-4" />
        </button>
        <button
          type="button"
          className={`p-1.5 rounded-full transition-colors ${
            isMirrored
              ? 'bg-indigo-500 text-white'
              : 'bg-slate-800 text-slate-400 hover:text-white hover:bg-slate-800'
          }`}
          onClick={onToggleMirrored}
          title="Отзеркалить"
        >
          <RefreshCcw className={`h-4 w-4 ${isMirrored ? 'scale-x-[-1]' : ''}`} />
        </button>
        <div className="w-px h-5 bg-slate-800 mx-2" />
        <button
          type="button"
          id="tuftlab-projector-exit"
          onClick={onClose}
          title="Выход (Esc)"
          className="px-3 py-1 text-xs font-medium text-slate-300 hover:text-white transition-colors"
        >
          Выход <X className="h-3.5 w-3.5 ml-1 inline" />
        </button>
      </div>
    </div>
  );
}
