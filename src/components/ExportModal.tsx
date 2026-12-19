/**
 * Модальное окно экспорта с тремя вкладками:
 * 1) PDF-трафарет 1:1 — сетка листов A4/A3, масштаб 1:1, отзеркаливание, схема склейки.
 * 2) Контуры и эскиз — SVG / PNG контуров, PNG цветного эскиза.
 * 3) Смета и закупка пряжи — текстовые отчёты с копированием и скачиванием .txt.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactElement } from 'react';
import {
  Copy,
  Download,
  FileText,
  Image as ImageIcon,
  LayoutGrid,
  Palette,
  Spline,
  X,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type {
  ContourPath,
  CurrencyCode,
  EstimateResult,
  ExchangeRates,
  PdfContentMode,
  PdfExportOptions,
  ViewMode,
  YarnCatalog,
} from '../types';
import type { PreparedImage } from '../engine/imageMask';
import type { BoundingBox } from '../engine/imageMask';
import type { VectorDocument } from '../engine/vektor/types';
import {
  calculatePdfTileGrid,
  formatClientQuoteText,
  formatYarnShoppingListText,
  generateContoursSvg,
  generateFullScalePdf,
  renderExportPngBlob,
} from '../engine/exportEngine';
import { composeRugPixels, rasterizeContours } from '../engine/canvasRender';

const INPUT_CLS =
  'w-full rounded-md border border-slate-700 bg-[#0b1119] px-2 py-1.5 text-sm text-slate-200 ' +
  'outline-none transition placeholder:text-slate-600 focus:border-indigo-500 focus:ring-1 ' +
  'focus:ring-indigo-500/40';

interface ExportModalProps {
  open: boolean;
  onClose: () => void;
  prepared: PreparedImage | null;
  mask: Uint8Array | null;
  viewMode: ViewMode;
  contourPaths: ContourPath[] | null;
  contourThicknessPx: number;
  contourInverted: boolean;
  isMirrored: boolean;
  onToggleMirrored: () => void;
  yarnPalette: { r: number; g: number; b: number }[] | null;
  colorMap: Int16Array | null;
  /** Векторный документ трассировки: при наличии SVG строится из слоёв Безье. */
  vectorDoc?: VectorDocument | null;
  estimate: EstimateResult | null;
  settings: { currency: CurrencyCode; exchangeRates: ExchangeRates };
  /** Каталог пряжи для списков закупки (полные названия линеек и оттенков). */
  catalog: YarnCatalog;
  /** Идентификатор выбранной линейки пряжи. */
  selectedLineId: string;
  projectName: string;
  widthCm: number;
  heightCm: number;
  /** Bounding box ковра в рабочих пикселях (единая система координат PDF 1:1). */
  bbox: BoundingBox;
}

type ExportTab = 'pdf' | 'svg-png' | 'quote';

const TABS: readonly { key: ExportTab; label: string; icon: LucideIcon }[] = [
  { key: 'pdf', label: 'PDF-трафарет 1:1', icon: LayoutGrid },
  { key: 'svg-png', label: 'Контуры и эскиз (SVG / PNG)', icon: Spline },
  { key: 'quote', label: 'Смета и закупка пряжи', icon: FileText },
];

function downloadBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function copyText(text: string): void {
  navigator.clipboard.writeText(text).catch(() => {
    // Fallback: ничего, или можно показать тост.
  });
}

export default function ExportModal(props: ExportModalProps): ReactElement | null {
  if (!props.open) return null;

  const {
    prepared,
    mask,
    viewMode,
    contourPaths,
    contourThicknessPx,
    contourInverted,
    isMirrored,
    onToggleMirrored,
    yarnPalette,
    colorMap,
    vectorDoc = null,
    estimate,
    settings,
    catalog,
    selectedLineId,
    projectName,
    widthCm,
    heightCm,
    bbox,
    onClose,
  } = props;

  const [tab, setTab] = useState<ExportTab>('pdf');

  /* ---- Вкладка 1: PDF ---- */
  const [pdfFormat, setPdfFormat] = useState<'A4' | 'A3'>('A4');
  const [pdfOrientation, setPdfOrientation] = useState<'portrait' | 'landscape' | 'auto'>('auto');
  const [pdfMargin, setPdfMargin] = useState(10);
  const [pdfOverlap, setPdfOverlap] = useState(5);
  const [pdfContentMode, setPdfContentMode] = useState<PdfContentMode>('contours');
  const [pdfMirrored, setPdfMirrored] = useState(isMirrored);
  const [pdfIncludeMap, setPdfIncludeMap] = useState(true);
  const [pdfGrid, setPdfGrid] = useState<ReturnType<typeof calculatePdfTileGrid> | null>(null);
  const [pdfDownloading, setPdfDownloading] = useState(false);

  const pdfOptions: PdfExportOptions = useMemo(
    () => ({
      format: pdfFormat,
      orientation: pdfOrientation,
      marginMm: pdfMargin,
      overlapMm: pdfOverlap,
      contentMode: pdfContentMode,
      mirrored: pdfMirrored,
      includeMapPage: pdfIncludeMap,
    }),
    [pdfFormat, pdfOrientation, pdfMargin, pdfOverlap, pdfContentMode, pdfMirrored, pdfIncludeMap],
  );

  const recalcGrid = useCallback((): void => {
    if (!prepared || widthCm === null || heightCm === null) return;
    const grid = calculatePdfTileGrid(widthCm, heightCm, {
      format: pdfFormat,
      orientation: pdfOrientation,
      marginMm: pdfMargin,
      overlapMm: pdfOverlap,
    });
    setPdfGrid(grid);
  }, [prepared, widthCm, heightCm, pdfFormat, pdfOrientation, pdfMargin, pdfOverlap]);

  useEffect(() => {
    recalcGrid();
  }, [recalcGrid]);

  const handleDownloadPdf = useCallback(async (): Promise<void> => {
    if (!prepared || !contourPaths || !pdfGrid) return;
    setPdfDownloading(true);
    try {
      // Растровый слой для режимов «цвета пряжи» и «оригинал»: рисуем ковёр
      // в цветах выбранной пряжи либо исходный снимок (с удалённым фоном).
      let rasterImageData: ImageData | undefined;
      if (pdfContentMode === 'yarn-colors' || pdfContentMode === 'original') {
        const pixels = composeRugPixels({
          source: prepared.imageData.data,
          width: prepared.width,
          height: prepared.height,
          mask,
          viewMode: pdfContentMode === 'original' ? 'original' : 'yarn',
          colorMap,
          palette: yarnPalette,
          highlightColor: null,
        });
        rasterImageData = new ImageData(
          new Uint8ClampedArray(pixels),
          prepared.width,
          prepared.height,
        );
      }

      const blob = await generateFullScalePdf({
        options: pdfOptions,
        grid: pdfGrid,
        widthCm,
        heightCm,
        paths: contourPaths,
        bbox,
        rasterImageData,
      });
      downloadBlob(blob, `trapeciya_${widthCm}x${heightCm}cm_1to1.pdf`);
    } finally {
      setPdfDownloading(false);
    }
  }, [prepared, contourPaths, pdfGrid, pdfOptions, widthCm, heightCm, bbox, pdfContentMode, mask, colorMap, yarnPalette]);

  /* ---- Вкладка 2: SVG / PNG ---- */
  const [svgDownloading, setSvgDownloading] = useState(false);
  const [pngDownloading, setPngDownloading] = useState(false);

  const svgContent = useMemo((): string => {
    if (!prepared || (!contourPaths && !vectorDoc)) return '';
    return generateContoursSvg({
      widthCm,
      heightCm,
      paths: contourPaths ?? [],
      thicknessMm: contourThicknessPx / prepared.width * (widthCm * 10),
      mirrored: pdfMirrored,
      backgroundColor: contourInverted ? '#000000' : '#ffffff',
      lineColor: contourInverted ? '#ffffff' : '#000000',
      vectorDoc,
    });
  }, [prepared, contourPaths, vectorDoc, widthCm, heightCm, contourThicknessPx, pdfMirrored, contourInverted]);

  const handleDownloadSvg = useCallback((): void => {
    if (!svgContent) return;
    setSvgDownloading(true);
    const blob = new Blob([svgContent], { type: 'image/svg+xml;charset=utf-8' });
    downloadBlob(blob, `kontury_${widthCm}x${heightCm}cm.svg`);
    setSvgDownloading(false);
  }, [svgContent, widthCm, heightCm]);

  const handleDownloadContourPng = useCallback(async (): Promise<void> => {
    if (!prepared) return;
    setPngDownloading(true);
    try {
      const pixels = await renderExportPngBlob({
        width: prepared.width,
        height: prepared.height,
        source: prepared.imageData.data,
        mask,
        viewMode: 'contours',
        colorMap,
        palette: null,
        mirrored: pdfMirrored,
      });
      downloadBlob(pixels, `kontury_${widthCm}x${heightCm}cm.png`);
    } finally {
      setPngDownloading(false);
    }
  }, [prepared, mask, colorMap, pdfMirrored]);

  const handleDownloadSketchPng = useCallback(async (): Promise<void> => {
    if (!prepared) return;
    setPngDownloading(true);
    try {
      const pixels = await renderExportPngBlob({
        width: prepared.width,
        height: prepared.height,
        source: prepared.imageData.data,
        mask,
        viewMode,
        colorMap,
        palette: yarnPalette,
        mirrored: pdfMirrored,
      });
      downloadBlob(pixels, `eskiz_${widthCm}x${heightCm}cm.png`);
    } finally {
      setPngDownloading(false);
    }
  }, [prepared, mask, viewMode, colorMap, yarnPalette, pdfMirrored]);

  /* ---- Вкладка 3: Смета и закупка ---- */
  const [copyQuoteCopied, setCopyQuoteCopied] = useState(false);
  const [copyYarnCopied, setCopyYarnCopied] = useState(false);

  const quoteText = useMemo((): string => {
    if (!estimate) return '';
    return formatClientQuoteText(projectName, widthCm, heightCm, estimate, {
      currency: settings.currency,
      exchangeRates: settings.exchangeRates,
    });
  }, [estimate, projectName, widthCm, heightCm, settings]);

  const yarnListText = useMemo((): string => {
    if (!estimate) return '';
    return formatYarnShoppingListText(catalog, selectedLineId, estimate, {
      includeShopHints: true,
    });
  }, [catalog, selectedLineId, estimate]);

  /* ---- Превью раскладки: миниатюра эскиза/контуров под сеткой листов ---- */
  const thumbRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = thumbRef.current;
    if (!canvas || !prepared) return;
    const context = canvas.getContext('2d');
    if (!context) return;
    const { width, height } = prepared;
    if (width <= 0 || height <= 0) return;
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, width, height);

    const pixels =
      pdfContentMode === 'contours' && contourPaths
        ? rasterizeContours({
            paths: contourPaths,
            width,
            height,
            thicknessPx: contourThicknessPx,
            inverted: false,
          })
        : composeRugPixels({
            source: prepared.imageData.data,
            width,
            height,
            mask,
            viewMode:
              pdfContentMode === 'yarn-colors'
                ? 'yarn'
                : pdfContentMode === 'original'
                  ? 'original'
                  : viewMode,
            colorMap,
            palette: yarnPalette,
            highlightColor: null,
          });

    // putImageData игнорирует трансформации, поэтому рисуем через
    // промежуточный холст — так работает и отзеркаливание.
    const imageCanvas = document.createElement('canvas');
    imageCanvas.width = width;
    imageCanvas.height = height;
    const imageContext = imageCanvas.getContext('2d');
    if (!imageContext) return;
    imageContext.putImageData(
      new ImageData(new Uint8ClampedArray(pixels), width, height),
      0,
      0,
    );

    if (pdfMirrored) {
      context.save();
      context.translate(width, 0);
      context.scale(-1, 1);
      context.drawImage(imageCanvas, 0, 0);
      context.restore();
    } else {
      context.drawImage(imageCanvas, 0, 0);
    }
  }, [
    prepared,
    mask,
    viewMode,
    pdfContentMode,
    yarnPalette,
    colorMap,
    contourPaths,
    contourThicknessPx,
    pdfMirrored,
  ]);

  /* Сетка листов выравнивается по миниатюре (object-contain в aspect-video):
     иначе ячейки R-C не совпадали бы с частями рисунка. */
  const rugAspect = heightCm > 0 ? widthCm / heightCm : 1;
  const boxAspect = 16 / 9;
  const gridBoxStyle: React.CSSProperties =
    rugAspect > boxAspect
      ? {
          left: '0%',
          width: '100%',
          top: `${((1 - boxAspect / rugAspect) / 2) * 100}%`,
          height: `${(boxAspect / rugAspect) * 100}%`,
        }
      : {
          left: `${((1 - rugAspect / boxAspect) / 2) * 100}%`,
          width: `${(rugAspect / boxAspect) * 100}%`,
          top: '0%',
          height: '100%',
        };

  /* ---- Рендер ---- */

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      onMouseDown={onClose}
    >
      <div
        className="flex max-h-[95vh] w-full max-w-5xl flex-col overflow-hidden rounded-xl border border-slate-700 bg-[#0e131a] shadow-2xl"
        onMouseDown={(event) => event.stopPropagation()}
      >
        {/* Шапка */}
        <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
          <h2 className="text-sm font-semibold text-slate-100">Экспорт проекта</h2>
          <button
            type="button"
            className="rounded-md p-1.5 text-slate-500 transition-colors hover:bg-slate-800 hover:text-slate-200"
            onClick={onClose}
            title="Закрыть"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Вкладки */}
        <div className="flex gap-1 border-b border-slate-800 px-3 pt-2">
          {TABS.map((item) => {
            const Icon = item.icon;
            const active = tab === item.key;
            return (
              <button
                key={item.key}
                type="button"
                className={`flex items-center gap-1.5 rounded-t-md border-b-2 px-3 py-2 text-xs transition-colors ${
                  active
                    ? 'border-indigo-500 text-indigo-300'
                    : 'border-transparent text-slate-500 hover:text-slate-300'
                }`}
                onClick={() => setTab(item.key)}
              >
                <Icon className="h-3.5 w-3.5" />
                {item.label}
              </button>
            );
          })}
        </div>

        {/* Содержимое */}
        <div className="min-h-0 flex-1 overflow-y-auto p-4 space-y-4">
          {/* ================ Вкладка 1: PDF ================ */}
          {tab === 'pdf' && (
            <div className="space-y-3">
              <div className="rounded-lg border border-slate-800 bg-slate-900/60 p-3">
                <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  Параметры листа
                </div>
                <div className="grid grid-cols-2 gap-3 mb-2">
                  <div>
                    <label className="block text-xs text-slate-400 mb-1">Формат</label>
                    <button
                      onClick={() => setPdfFormat('A4')}
                      className={`w-full py-1.5 text-xs rounded border transition-colors ${
                        pdfFormat === 'A4' ? 'border-indigo-500 bg-indigo-500/10 text-indigo-300' : 'border-slate-700 text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      A4 (210×297 мм)
                    </button>
                  </div>
                  <div>
                    <button
                      onClick={() => setPdfFormat('A3')}
                      className={`w-full py-1.5 text-xs rounded border transition-colors ${
                        pdfFormat === 'A3' ? 'border-indigo-500 bg-indigo-500/10 text-indigo-300' : 'border-slate-700 text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      A3 (297×420 мм)
                    </button>
                  </div>
                </div>
                <div className="grid grid-cols-3 gap-2 mb-2">
                  <label className="block text-xs text-slate-400 mb-1">Ориентация</label>
                  <button
                    onClick={() => setPdfOrientation('auto')}
                    className={`w-full py-1.5 text-xs rounded border transition-colors ${
                      pdfOrientation === 'auto' ? 'border-indigo-500 bg-indigo-500/10 text-indigo-300' : 'border-slate-700 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    Авто
                  </button>
                  <button
                    onClick={() => setPdfOrientation('portrait')}
                    className={`w-full py-1.5 text-xs rounded border transition-colors ${
                      pdfOrientation === 'portrait' ? 'border-indigo-500 bg-indigo-500/10 text-indigo-300' : 'border-slate-700 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    Книжная
                  </button>
                  <button
                    onClick={() => setPdfOrientation('landscape')}
                    className={`w-full py-1.5 text-xs rounded border transition-colors ${
                      pdfOrientation === 'landscape' ? 'border-indigo-500 bg-indigo-500/10 text-indigo-300' : 'border-slate-700 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    Альбомная
                  </button>
                </div>
                <div className="grid grid-cols-2 gap-3 mb-2">
                  <div>
                    <label className="block text-xs text-slate-400 mb-1">Поля (мм)</label>
                    <input
                      type="number"
                      min={0}
                      max={50}
                      step={1}
                      className={INPUT_CLS}
                      value={pdfMargin}
                      onChange={(e) => setPdfMargin(Number(e.target.value) || 0)}
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-slate-400 mb-1">Нахлёст (мм)</label>
                    <input
                      type="number"
                      min={0}
                      max={50}
                      step={1}
                      className={INPUT_CLS}
                      value={pdfOverlap}
                      onChange={(e) => setPdfOverlap(Number(e.target.value) || 0)}
                    />
                  </div>
                </div>
                <div className="mb-2 space-y-1.5">
                  <span className="block text-xs text-slate-400">Содержимое листов</span>
                  {(
                    [
                      { value: 'original', label: 'Оригинал (снимок 1:1)' },
                      { value: 'yarn-colors', label: 'Цвета пряжи + контуры' },
                      { value: 'contours', label: 'Только контуры' },
                    ] as { value: PdfContentMode; label: string }[]
                  ).map((option) => (
                    <label
                      key={option.value}
                      className="flex cursor-pointer items-center gap-2 text-xs text-slate-400"
                    >
                      <input
                        type="radio"
                        name="pdf-content-mode"
                        className="h-3.5 w-3.5 accent-indigo-500"
                        checked={pdfContentMode === option.value}
                        onChange={() => setPdfContentMode(option.value)}
                      />
                      {option.label}
                    </label>
                  ))}
                </div>
                <div className="flex items-center gap-2">
                  <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-400">
                    <input
                      type="checkbox"
                      className="h-3.5 w-3.5 accent-indigo-500"
                      checked={pdfMirrored}
                      onChange={() => setPdfMirrored(!pdfMirrored)}
                    />
                    Отзеркалить (зеркальное отображение)
                  </label>
                  <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-400 ml-4">
                    <input
                      type="checkbox"
                      className="h-3.5 w-3.5 accent-indigo-500"
                      checked={pdfIncludeMap}
                      onChange={() => setPdfIncludeMap(!pdfIncludeMap)}
                    />
                    Страница-схема склейки
                  </label>
                </div>
              </div>

              {/* Живое превью сетки */}
              {pdfGrid && (
                <div className="rounded-lg border border-slate-800 bg-slate-900/60 p-3">
                  <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    Превью сетки листов ({pdfGrid.totalPages} шт., {pdfGrid.cols}×{pdfGrid.rows})
                  </div>
                  <div className="relative w-full aspect-video bg-black rounded overflow-hidden">
                    {/* Миниатюра эскиза/контуров (с учётом отзеркаливания) */}
                    <canvas
                      ref={thumbRef}
                      className="absolute inset-0 h-full w-full object-contain"
                    />
                    {/* Сетка листов поверх миниатюры, выровненная по object-contain */}
                    <div
                      className="absolute pointer-events-none grid"
                      style={{
                        ...gridBoxStyle,
                        gridTemplateColumns: `repeat(${pdfGrid.cols}, 1fr)`,
                        gridTemplateRows: `repeat(${pdfGrid.rows}, 1fr)`,
                        gap: '0',
                      } as React.CSSProperties
                    }>
                      {pdfGrid.tiles.map((tile) => (
                        <div
                          key={`${tile.row}-${tile.col}`}
                          className="border border-indigo-400/40 bg-indigo-500/5 flex items-center justify-center text-[9px] text-indigo-300/80 font-mono"
                        >
                          R{tile.row}-C{tile.col}
                        </div>
                      ))}
                    </div>
                  </div>
                  <div className="mt-1 text-xs text-slate-500">
                    Карта раскладки листов для печати 1:1 (склейка по меткам R-C)
                  </div>
                </div>
              )}

              <button
                type="button"
                disabled={!prepared || !pdfGrid || pdfDownloading}
                onClick={handleDownloadPdf}
                className={`w-full rounded-md px-4 py-2 text-xs font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${
                  pdfDownloading
                    ? 'bg-slate-700 text-slate-500'
                    : 'bg-indigo-500 text-white hover:bg-indigo-400'
                }`}
              >
                {pdfDownloading ? 'Генерация PDF…' : 'Скачать PDF (1:1)'}
              </button>
            </div>
          )}

          {/* ================ Вкладка 2: SVG / PNG ================ */}
          {tab === 'svg-png' && (
            <div className="space-y-3">
              <div className="rounded-lg border border-slate-800 bg-slate-900/60 p-3">
                <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  Экспорт файлов
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <button
                    type="button"
                    disabled={(!contourPaths && !vectorDoc) || svgDownloading}
                    onClick={handleDownloadSvg}
                    className={`w-full rounded-md border px-3 py-2 text-xs transition-colors disabled:opacity-50 ${
                      svgDownloading
                        ? 'border-slate-700 text-slate-500 bg-slate-800/50'
                        : 'border-indigo-500 bg-indigo-500/10 text-indigo-300 hover:bg-indigo-500/20 hover:text-white'
                    }`}
                  >
                    <Download className="h-3.5 w-3.5 mr-2" />
                    Скачать SVG контуров
                  </button>
                  <button
                    type="button"
                    disabled={!prepared || pngDownloading}
                    onClick={handleDownloadContourPng}
                    className={`w-full rounded-md border px-3 py-2 text-xs transition-colors disabled:opacity-50 ${
                      pngDownloading
                        ? 'border-slate-700 text-slate-500 bg-slate-800/50'
                        : 'border-indigo-500 bg-indigo-500/10 text-indigo-300 hover:bg-indigo-500/20 hover:text-white'
                    }`}
                  >
                    <Download className="h-3.5 w-3.5 mr-2" />
                    Скачать PNG контуров
                  </button>
                  <button
                    type="button"
                    disabled={!prepared || pngDownloading}
                    onClick={handleDownloadSketchPng}
                    className={`w-full rounded-md border px-3 py-2 text-xs transition-colors disabled:opacity-50 ${
                      pngDownloading
                        ? 'border-slate-700 text-slate-500 bg-slate-800/50'
                        : 'border-indigo-500 bg-indigo-500/10 text-indigo-300 hover:bg-indigo-500/20 hover:text-white'
                    }`}
                  >
                    <Download className="h-3.5 w-3.5 mr-2" />
                    Скачать PNG цветного эскиза
                  </button>
                </div>
                <div className="mt-3 flex items-center gap-2">
                  <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-400">
                    <input
                      type="checkbox"
                      className="h-3.5 w-3.5 accent-indigo-500"
                      checked={pdfMirrored}
                      onChange={() => setPdfMirrored(!pdfMirrored)}
                    />
                    Применить отзеркаливание
                  </label>
                </div>
              </div>
            </div>
          )}

          {/* ================ Вкладка 3: Смета и закупка ================ */}
          {tab === 'quote' && (
            <div className="space-y-4">
              <div className="rounded-lg border border-slate-800 bg-slate-900/60 p-3">
                <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  Коммерческое предложение для клиента
                </div>
                <div className="rounded border border-slate-800 bg-[#0b1119] p-3 text-xs text-slate-300 whitespace-pre-wrap max-h-64 overflow-y-auto">
                  {quoteText || 'Нет данных сметы'}
                </div>
                <div className="mt-2 flex gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      copyText(quoteText);
                      setCopyQuoteCopied(true);
                      setTimeout(() => setCopyQuoteCopied(false), 1500);
                    }}
                    className="flex items-center gap-1 rounded-md border px-3 py-1.5 text-xs transition-colors border-slate-700 bg-slate-800/60 text-slate-300 hover:border-slate-600 hover:text-slate-200"
                  >
                    <Copy className="h-3.5 w-3.5" /> {copyQuoteCopied ? 'Скопировано' : 'Копировать'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const blob = new Blob([quoteText], { type: 'text/plain;charset=utf-8' });
                      downloadBlob(blob, `smeta_${projectName}.txt`);
                    }}
                    className="flex items-center gap-1 rounded-md border px-3 py-1.5 text-xs transition-colors border-slate-700 bg-slate-800/60 text-slate-300 hover:border-slate-600 hover:text-slate-200"
                  >
                    <Download className="h-3.5 w-3.5" /> .txt
                  </button>
                </div>
              </div>

              <div className="rounded-lg border border-slate-800 bg-slate-900/60 p-3">
                <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  Список закупки пряжи
                </div>
                <div className="rounded border border-slate-800 bg-[#0b1119] p-3 text-xs text-slate-300 whitespace-pre-wrap max-h-64 overflow-y-auto">
                  {yarnListText || 'Нет данных'}
                </div>
                <div className="mt-2 flex gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      copyText(yarnListText);
                      setCopyYarnCopied(true);
                      setTimeout(() => setCopyYarnCopied(false), 1500);
                    }}
                    className="flex items-center gap-1 rounded-md border px-3 py-1.5 text-xs transition-colors border-slate-700 bg-slate-800/60 text-slate-300 hover:border-slate-600 hover:text-slate-200"
                  >
                    <Copy className="h-3.5 w-3.5" /> {copyYarnCopied ? 'Скопировано' : 'Копировать'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const blob = new Blob([yarnListText], { type: 'text/plain;charset=utf-8' });
                      downloadBlob(blob, `zakupka_priji_${projectName}.txt`);
                    }}
                    className="flex items-center gap-1 rounded-md border px-3 py-1.5 text-xs transition-colors border-slate-700 bg-slate-800/60 text-slate-300 hover:border-slate-600 hover:text-slate-200"
                  >
                    <Download className="h-3.5 w-3.5" /> .txt
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Подвал */}
        <div className="flex justify-end border-t border-slate-800 px-4 py-3">
          <button
            type="button"
            className="rounded-md bg-indigo-500 px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-indigo-400"
            onClick={onClose}
          >
            Закрыть
          </button>
        </div>
      </div>
    </div>
  );
}
