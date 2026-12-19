/**
 * Чистые алгоритмы экспорта: расчёт сетки PDF 1:1, генерация SVG,
 * подготовка PNG и текстовых отчётов.
 */
import type {
  AppSettings,
  ContourPath,
  EstimateResult,
  PdfContentMode,
  PdfExportOptions,
  PdfGridResult,
  PdfPaperFormat,
  PdfTile,
  ViewMode,
  YarnCatalog,
  YarnLine,
  YarnShade,
} from '../types';
import { findShade, formatMoney, yarnLinePrefix } from './yarnAndCost';
import { jsPDF } from 'jspdf';
import { composeRugPixels, rasterizeContours } from './canvasRender';
import { subpathsToSvgPathD } from './vektor/geometry';
import type { VectorDocument } from './vektor/types';
import type { BoundingBox } from './imageMask';

/* ------------------------------------------------------------------ */
/*  Сетка PDF листов 1:1                                               */
/* ------------------------------------------------------------------ */

const FORMAT_SIZES: Record<PdfPaperFormat, { w: number; h: number }> = {
  A4: { w: 210, h: 297 },
  A3: { w: 297, h: 420 },
};

/**
 * Рассчитывает сетку листов для печати ковра в масштабе 1:1.
 */
export function calculatePdfTileGrid(
  widthCm: number,
  heightCm: number,
  options: Pick<PdfExportOptions, 'format' | 'orientation' | 'marginMm' | 'overlapMm'>,
): PdfGridResult {
  const { format, orientation, marginMm, overlapMm } = options;
  const wMm = widthCm * 10;
  const hMm = heightCm * 10;

  const getBestOrientation = (
    paperW: number,
    paperH: number,
  ): { pWidth: number; pHeight: number; orient: 'p' | 'l' } => {
    const calc = (pw: number, ph: number): number => {
      const netW = pw - 2 * marginMm;
      const netH = ph - 2 * marginMm;
      if (netW <= 0 || netH <= 0) return 1e6;
      const cols = Math.ceil((wMm - netW) / (netW - overlapMm)) + 1;
      const rows = Math.ceil((hMm - netH) / (netH - overlapMm)) + 1;
      return Math.max(1, cols) * Math.max(1, rows);
    };

    const countP = calc(paperW, paperH);
    const countL = calc(paperH, paperW);

    if (orientation === 'portrait' || (orientation === 'auto' && countP <= countL)) {
      return { pWidth: paperW, pHeight: paperH, orient: 'p' };
    }
    return { pWidth: paperH, pHeight: paperW, orient: 'l' };
  };

  const { pWidth, pHeight, orient } = getBestOrientation(FORMAT_SIZES[format].w, FORMAT_SIZES[format].h);

  const netW = pWidth - 2 * marginMm;
  const netH = pHeight - 2 * marginMm;
  const stepX = netW - overlapMm;
  const stepY = netH - overlapMm;

  const cols = stepX > 0 ? Math.max(1, Math.ceil((wMm - overlapMm) / stepX)) : 1;
  const rows = stepY > 0 ? Math.max(1, Math.ceil((hMm - overlapMm) / stepY)) : 1;

  const tiles: PdfTile[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      tiles.push({
        row: r + 1,
        col: c + 1,
        pageNumber: r * cols + c + 1,
        offsetX: c * stepX,
        offsetY: r * stepY,
        viewWidth: netW,
        viewHeight: netH,
      });
    }
  }

  return {
    cols,
    rows,
    totalPages: tiles.length,
    tiles,
    orientation: orient,
    paperWidth: pWidth,
    paperHeight: pHeight,
  };
}

/* ------------------------------------------------------------------ */
/*  Векторный SVG                                                      */
/* ------------------------------------------------------------------ */

/** Округление координат и масштабов SVG до сотых. */
function roundMm(value: number): number {
  return Math.round(value * 100) / 100;
}

export interface SvgExportOptions {
  widthCm: number;
  heightCm: number;
  paths: ContourPath[];
  thicknessMm: number;
  mirrored: boolean;
  backgroundColor: string | null;
  lineColor: string;
  /** Векторный документ трассировки: если задан, рисуется вместо полилиний. */
  vectorDoc?: VectorDocument | null;
}

/**
 * Генерирует строку векторного SVG с физическими размерами.
 * При наличии `vectorDoc` слои кривых Безье заливаются цветами палитры,
 * иначе рисуются полилинии контуров.
 */
export function generateContoursSvg(options: SvgExportOptions): string {
  const {
    widthCm,
    heightCm,
    paths,
    thicknessMm,
    mirrored,
    backgroundColor,
    lineColor,
    vectorDoc = null,
  } = options;
  const w = widthCm * 10;
  const h = heightCm * 10;

  const vector = vectorDoc && vectorDoc.layers.length > 0 ? vectorDoc : null;

  // Используем фиксированный масштаб: ковер w мм / ширина в пикселях.
  // Но так как у нас уже есть физические размеры и пути в пикселях,
  // нам нужно знать pxPerMm. Если его нет, вычисляем по габаритам.
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  if (vector) {
    for (const layer of vector.layers) {
      for (const path of layer.paths) {
        for (const subpath of path.subpaths) {
          for (const pt of subpath.points) {
            if (pt.x < minX) minX = pt.x;
            if (pt.x > maxX) maxX = pt.x;
            if (pt.y < minY) minY = pt.y;
            if (pt.y > maxY) maxY = pt.y;
          }
        }
      }
    }
  } else {
    for (const p of paths) {
      for (const pt of p.points) {
        if (pt.x < minX) minX = pt.x;
        if (pt.x > maxX) maxX = pt.x;
        if (pt.y < minY) minY = pt.y;
        if (pt.y > maxY) maxY = pt.y;
      }
    }
  }
  const pxW = maxX - minX;
  const pxH = maxY - minY;
  const scale = pxW > 0 && pxH > 0 ? Math.min(w / pxW, h / pxH) : 1;

  const svgLines: string[] = [];
  svgLines.push(`<?xml version="1.0" encoding="UTF-8" standalone="no"?>`);
  svgLines.push(
    `<svg width="${w}mm" height="${h}mm" viewBox="0 0 ${w} ${h}" xmlns="http://www.w3.org/2000/svg">`,
  );

  if (backgroundColor) {
    svgLines.push(`  <rect width="100%" height="100%" fill="${backgroundColor}" />`);
  }

  if (vector) {
    const tx = Number.isFinite(minX) ? -minX * scale : 0;
    const ty = Number.isFinite(minY) ? -minY * scale : 0;
    const transform = mirrored
      ? `translate(${roundMm(w)} 0) scale(-1 1) translate(${roundMm(tx)} ${roundMm(ty)}) scale(${roundMm(scale)})`
      : `translate(${roundMm(tx)} ${roundMm(ty)}) scale(${roundMm(scale)})`;

    svgLines.push(`  <g transform="${transform}" fill-rule="evenodd">`);
    for (const layer of vector.layers) {
      if (!layer.visible) continue;
      for (const path of layer.paths) {
        const d = subpathsToSvgPathD(path.subpaths);
        if (!d) continue;
        const fill = path.fill && path.fill !== 'none' ? path.fill : 'none';
        let stroke = path.stroke && path.stroke !== 'none' ? path.stroke : 'none';
        let strokeWidthMm = roundMm(path.strokeWidth);
        if (fill === 'none' && stroke === 'none') {
          /* Контурный документ (одна Безье-цепь на границу, без заливки и
             штриха) экспортируется линиями с толщиной из ползунка
             «Толщина линий контура». */
          stroke = lineColor;
          strokeWidthMm = roundMm(thicknessMm);
        }
        const attrs = [`d="${d}"`, `fill="${fill}"`, `fill-rule="evenodd"`];
        if (stroke !== 'none' && strokeWidthMm > 0) {
          attrs.push(`stroke="${stroke}"`);
          attrs.push(`stroke-width="${strokeWidthMm}"`);
          attrs.push(`stroke-linejoin="round"`);
          attrs.push(`stroke-linecap="round"`);
        }
        if (path.opacity < 1) attrs.push(`opacity="${roundMm(path.opacity)}"`);
        svgLines.push(`    <path ${attrs.join(' ')} />`);
      }
    }
    svgLines.push(`  </g>`);
  } else {
    svgLines.push(`  <g fill="none" stroke="${lineColor}" stroke-width="${thicknessMm}" stroke-linejoin="round" stroke-linecap="round">`);

    for (const path of paths) {
      const pts = path.points.map((p) => {
        let x = (p.x - minX) * scale;
        const y = (p.y - minY) * scale;
        if (mirrored) x = w - x;
        return `${x.toFixed(2)},${y.toFixed(2)}`;
      });
      if (pts.length > 0) {
        svgLines.push(`    <polyline points="${pts.join(' ')}" />`);
      }
    }

    svgLines.push(`  </g>`);
  }

  svgLines.push(`</svg>`);

  return svgLines.join('\n');
}

/**
 * Рендерит изображение ковра в Blob для экспорта (PNG).
 */
export async function renderExportPngBlob(params: {
  width: number;
  height: number;
  source: Uint8ClampedArray;
  mask: Uint8Array | null;
  viewMode: ViewMode;
  colorMap: Int16Array | null;
  palette: { r: number; g: number; b: number }[] | null;
  mirrored: boolean;
}): Promise<Blob> {
  const { width, height, source, mask, viewMode, colorMap, palette, mirrored } = params;

  const pixels = composeRugPixels({
    source,
    width,
    height,
    mask,
    viewMode,
    colorMap,
    palette,
    highlightColor: null,
  });

  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Failed to get 2d context');

  const imageData = new ImageData(
    new Uint8ClampedArray(pixels),
    width,
    height,
  );

  if (mirrored) {
    ctx.scale(-1, 1);
    ctx.translate(-width, 0);
  }

  ctx.putImageData(imageData, 0, 0);

  // Если отзеркалено, putImageData перепишет всё, так как он работает с буфером напрямую.
  // Для зеркалирования нужно сначала нарисовать на временный холст.
  if (mirrored) {
    const tempCanvas = new OffscreenCanvas(width, height);
    const tempCtx = tempCanvas.getContext('2d');
    tempCtx?.putImageData(imageData, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.save();
    ctx.scale(-1, 1);
    ctx.drawImage(tempCanvas, -width, 0);
    ctx.restore();
  } else {
    ctx.putImageData(imageData, 0, 0);
  }

  return canvas.convertToBlob({ type: 'image/png' });
}

/* ------------------------------------------------------------------ */
/*  Текстовые отчёты                                                   */
/* ------------------------------------------------------------------ */

/**
 * Форматирует смету для отправки клиенту.
 * Часы берутся из реальной сметы (`laborHoursTotal`), площадь — чистая
 * площадь ковра `rugAreaM2` без припусков; площадь ткани с припуском
 * на раму указывается отдельной строкой.
 */
export function formatClientQuoteText(
  projectName: string,
  widthCm: number,
  heightCm: number,
  estimate: EstimateResult,
  settings: Pick<AppSettings, 'currency' | 'exchangeRates'>,
): string {
  const lines: string[] = [];
  lines.push(`📄 Коммерческое предложение: ${projectName}`);
  lines.push(`---`);
  lines.push(`📏 Размеры: ${Math.round(widthCm)} × ${Math.round(heightCm)} см`);
  lines.push(`🧶 Площадь ковра: ${estimate.rugAreaM2.toFixed(2)} м²`);
  lines.push(`🧵 Ткань с припуском на раму: ${estimate.fabricAreaM2.toFixed(2)} м²`);
  lines.push(`⏳ Примерное время работы: ~${estimate.laborHoursTotal.toFixed(1)} ч`);
  lines.push(`💰 Итоговая стоимость: ${formatMoney(estimate.priceByn, settings.currency, settings.exchangeRates)}`);
  lines.push(`---`);
  lines.push(`Сгенерировано в TuftLab Desktop`);

  return lines.join('\n');
}

/** Дополнительные опции списка закупки. */
export interface YarnShoppingListOptions {
  /** Показывать подсказки «где купить»: группа цвета и магазины РБ. */
  includeShopHints?: boolean;
}

/** Формирует строку-подсказку «где купить» для оттенка (или null). */
function formatShopHint(shade: YarnShade): string | null {
  const parts: string[] = [];
  if (shade.group) parts.push(shade.group);
  if (shade.buyUrl) parts.push(`магазин РБ: ${shade.buyUrl}`);
  if (shade.otherShops) parts.push(`другие магазины РБ: ${shade.otherShops}`);
  return parts.length > 0 ? `   ↳ ${parts.join(' · ')}` : null;
}

/** Строка оттенка с коротким префиксом линейки: «[ПУВ] №177 Голубое небо». */
function formatShadeLabel(line: YarnLine, shade: YarnShade): string {
  const prefix = yarnLinePrefix(line.name);
  return `${prefix ? `[${prefix}] ` : ''}№${shade.number} ${shade.name}`;
}

/**
 * Форматирует список покупок пряжи.
 *
 * Строки группируются по одинаковому оттенку (`shadeId`): граммы суммируются,
 * число мотков считается один раз как `ceil(сумма / вес мотка)` — без
 * дубликатов строк и без лишних мотков от округления каждой строки.
 * Оттенок ищется по ВСЕМ линейкам каталога, поэтому оттенок из другой
 * библиотеки (например «Удачный выбор» при выбранной «Детской новинке»)
 * получает свой вес мотка, цену и короткий префикс линейки в строке.
 */
export function formatYarnShoppingListText(
  catalog: YarnCatalog,
  selectedLineId: string,
  estimate: EstimateResult,
  options: YarnShoppingListOptions = {},
): string {
  const selectedLine = catalog.lines.find((l) => l.id === selectedLineId) ?? null;
  const lines: string[] = [];
  lines.push(`🧶 Список закупки пряжи`);
  lines.push(`Марка: ${selectedLine ? selectedLine.name : selectedLineId}`);
  lines.push(`---`);

  interface ShopGroup {
    label: string;
    grams: number;
    skeinWeightG: number | null;
    fallbackSkeins: number;
  }
  const groups = new Map<string, ShopGroup>();
  const firstSeenOrder: string[] = [];

  for (const row of estimate.rows) {
    const found = findShade(catalog, row.shadeId);
    let group = groups.get(row.shadeId);
    if (!group) {
      const line = found ? found.line : selectedLine;
      group = {
        label: found
          ? `${formatShadeLabel(found.line, found.shade)}${
              found.line.id !== selectedLineId ? ` · ${found.line.name}` : ''
            }`
          : row.shadeId,
        grams: 0,
        skeinWeightG: line && line.skeinWeightG > 0 ? line.skeinWeightG : null,
        fallbackSkeins: 0,
      };
      groups.set(row.shadeId, group);
      firstSeenOrder.push(row.shadeId);
    }
    group.grams += row.gramsWithWaste;
    group.fallbackSkeins += row.skeinsInt;
  }

  let totalSkeins = 0;
  for (const shadeId of firstSeenOrder) {
    const group = groups.get(shadeId);
    if (!group) continue;
    const grams = Math.round(group.grams * 10) / 10;
    let skeins: number;
    if (group.skeinWeightG !== null) {
      skeins = grams > 0 ? Math.max(1, Math.ceil(grams / group.skeinWeightG - 1e-9)) : 0;
    } else {
      // Нет данных о весе мотка — суммируем мотки по исходным строкам.
      skeins = group.fallbackSkeins;
    }
    totalSkeins += skeins;
    lines.push(`• ${group.label}: ${grams.toFixed(0)} г (~${skeins} мот.)`);
    if (options.includeShopHints) {
      const found = findShade(catalog, shadeId);
      if (found) {
        const hint = formatShopHint(found.shade);
        if (hint) lines.push(hint);
      }
    }
  }

  lines.push(`---`);
  lines.push(`Всего мотков: ${totalSkeins} шт.`);

  return lines.join('\n');
}

/* ------------------------------------------------------------------ */
/*  Генерация PDF 1:1                                                  */
/* ------------------------------------------------------------------ */

/**
 * Слои, которые печатаются на листах для выбранного режима содержимого:
 * `original` — только растровый оригинал (без векторных контуров),
 * `yarn-colors` — растровый слой цветов пряжи + контуры,
 * `contours` — только векторные контуры.
 */
export function pdfContentLayers(contentMode: PdfContentMode): {
  raster: boolean;
  contours: boolean;
} {
  if (contentMode === 'original') return { raster: true, contours: false };
  if (contentMode === 'yarn-colors') return { raster: true, contours: true };
  return { raster: false, contours: true };
}

/** Точка в миллиметрах относительно начала ковра. */
export interface MmPoint {
  x: number;
  y: number;
}

/** Прямоугольная область в миллиметрах (границы листа трафарета). */
export interface MmRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Преобразует пиксельную точку контура в миллиметры по единому bounding box
 * ковра: `(pt.x - bbox.x) / bbox.width * rugWidthMm`, с учётом отзеркаливания
 * (`x = rugWidthMm - x`). Используется для всех листов сетки, поэтому
 * отдельные тайлы не «разъезжаются» относительно друг друга.
 */
export function mapContourPointToMm(
  point: { x: number; y: number },
  bbox: Pick<BoundingBox, 'x' | 'y' | 'width' | 'height'>,
  rugWidthMm: number,
  rugHeightMm: number,
  mirrored: boolean,
): MmPoint {
  const w = bbox.width > 0 ? bbox.width : 1;
  const h = bbox.height > 0 ? bbox.height : 1;
  let x = ((point.x - bbox.x) / w) * rugWidthMm;
  const y = ((point.y - bbox.y) / h) * rugHeightMm;
  if (mirrored) x = rugWidthMm - x;
  return { x, y };
}

/**
 * Отсекает отрезок прямоугольником по алгоритму Лианга—Барски.
 * Возвращает обрезанные концы либо null, если отрезок область не пересекает.
 * Гарантирует, что линии контура никогда не выйдут за рамку листа.
 */
export function clipSegmentToRect(
  a: MmPoint,
  b: MmPoint,
  rect: MmRect,
): { a: MmPoint; b: MmPoint } | null {
  let t0 = 0;
  let t1 = 1;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const p: readonly number[] = [-dx, dx, -dy, dy];
  const q: readonly number[] = [
    a.x - rect.x,
    rect.x + rect.width - a.x,
    a.y - rect.y,
    rect.y + rect.height - a.y,
  ];

  for (let i = 0; i < 4; i++) {
    if (p[i] === 0) {
      // Параллельно ребру: снаружи — отрезок не пересекает прямоугольник.
      if (q[i] < 0) return null;
      continue;
    }
    const t = q[i] / p[i];
    if (p[i] < 0) {
      if (t > t1) return null;
      if (t > t0) t0 = t;
    } else {
      if (t < t0) return null;
      if (t < t1) t1 = t;
    }
  }

  if (t1 <= t0) return null;
  return {
    a: { x: a.x + t0 * dx, y: a.y + t0 * dy },
    b: { x: a.x + t1 * dx, y: a.y + t1 * dy },
  };
}

export interface PdfExportParams {
  options: PdfExportOptions;
  grid: PdfGridResult;
  widthCm: number;
  heightCm: number;
  paths: ContourPath[];
  /** Bounding box ковра в рабочих пикселях (верхний левый угол + размеры). */
  bbox: BoundingBox;
  /** Растровый слой для режимов 'yarn-colors' и 'original'. */
  rasterImageData?: ImageData;
}

/**
 * Создаёт многостраничный PDF-трафарет в масштабе 1:1.
 * Контуры рисуются векторами jsPDF, что гарантирует чёткость.
 */
export async function generateFullScalePdf(params: PdfExportParams): Promise<Blob> {
  const { options, grid, paths, bbox, widthCm, heightCm, rasterImageData } = params;
  const layers = pdfContentLayers(options.contentMode);
  const doc = new jsPDF({
    orientation: grid.orientation,
    unit: 'mm',
    format: options.format,
    compress: true,
  });

  const wMm = widthCm * 10;
  const hMm = heightCm * 10;

  // Подготавливаем растровый слой (цвета пряжи или оригинальный снимок), если нужно
  let rasterDataUrl: string | null = null;
  if (layers.raster && rasterImageData && typeof OffscreenCanvas !== 'undefined') {
    const canvas = new OffscreenCanvas(rasterImageData.width, rasterImageData.height);
    const ctx = canvas.getContext('2d');
    if (ctx) {
      // Прозрачный фон заменяем на белый: JPEG не поддерживает альфу,
      // иначе удалённый фон печатается чёрным.
      const temp = new OffscreenCanvas(rasterImageData.width, rasterImageData.height);
      const tempCtx = temp.getContext('2d');
      if (tempCtx) {
        tempCtx.putImageData(rasterImageData, 0, 0);
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, rasterImageData.width, rasterImageData.height);
        if (options.mirrored) {
          ctx.save();
          ctx.scale(-1, 1);
          ctx.drawImage(temp, -rasterImageData.width, 0);
          ctx.restore();
        } else {
          ctx.drawImage(temp, 0, 0);
        }
      }
      const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.92 });
      rasterDataUrl = URL.createObjectURL(blob);
    }
  }

  const drawStencil = (pageDoc: jsPDF, tile: PdfTile) => {
    // 1. Растровый фон (цвета пряжи или оригинальный снимок)
    if (layers.raster && rasterDataUrl) {
      // Вычисляем, какую часть картинки рисовать. 
      // offsetX/offsetY — это смещение в мм от начала ковра.
      // viewWidth/viewHeight — размер окна в мм.
      
      pageDoc.addImage(
        rasterDataUrl,
        'JPEG',
        options.marginMm - tile.offsetX,
        options.marginMm - tile.offsetY,
        wMm,
        hMm,
        undefined,
        'FAST'
      );
      
      // Закрываем лишнее белыми прямоугольниками (поля)
      pageDoc.setFillColor(255, 255, 255);
      // Верхнее поле
      pageDoc.rect(0, 0, grid.paperWidth, options.marginMm, 'F');
      // Нижнее поле
      pageDoc.rect(0, options.marginMm + tile.viewHeight, grid.paperWidth, grid.paperHeight - (options.marginMm + tile.viewHeight), 'F');
      // Левое поле
      pageDoc.rect(0, 0, options.marginMm, grid.paperHeight, 'F');
      // Правое поле
      pageDoc.rect(options.marginMm + tile.viewWidth, 0, grid.paperWidth - (options.marginMm + tile.viewWidth), grid.paperHeight, 'F');
    }

    pageDoc.setDrawColor(180, 180, 180);
    pageDoc.setLineWidth(0.1);
    pageDoc.rect(options.marginMm, options.marginMm, tile.viewWidth, tile.viewHeight);

    // Крестики склейки
    const cs = 3; // размер крестика
    const m = options.marginMm;
    const drawCross = (x: number, y: number) => {
      pageDoc.line(x - cs, y, x + cs, y);
      pageDoc.line(x, y - cs, x, y + cs);
    };
    drawCross(m, m);
    drawCross(m + tile.viewWidth, m);
    drawCross(m, m + tile.viewHeight);
    drawCross(m + tile.viewWidth, m + tile.viewHeight);

    // Контуры: карта пикселей → мм по единому bbox, затем жёсткая
    // обрезка каждого отрезка границами листа (Liang—Barsky), чтобы
    // линии никогда не выходили за рамку страницы. В режиме 'original'
    // контуры не печатаются — только сам снимок, сетка и шкала.
    if (layers.contours) {
      pageDoc.setDrawColor(0, 0, 0);
      pageDoc.setLineWidth(0.2);

      const tileRect: MmRect = {
        x: tile.offsetX,
        y: tile.offsetY,
        width: tile.viewWidth,
        height: tile.viewHeight,
      };

      for (const path of paths) {
        const points = path.points;
        if (points.length < 2) continue;

        for (let i = 0; i + 1 < points.length; i++) {
          const from = mapContourPointToMm(points[i], bbox, wMm, hMm, options.mirrored);
          const to = mapContourPointToMm(points[i + 1], bbox, wMm, hMm, options.mirrored);
          const clipped = clipSegmentToRect(from, to, tileRect);
          if (!clipped) continue;
          pageDoc.line(
            clipped.a.x - tile.offsetX + options.marginMm,
            clipped.a.y - tile.offsetY + options.marginMm,
            clipped.b.x - tile.offsetX + options.marginMm,
            clipped.b.y - tile.offsetY + options.marginMm,
          );
        }
      }
    }

    // Подпись (ASCII-безопасная)
    pageDoc.setFontSize(8);
    pageDoc.setTextColor(100);
    const label = `R${tile.row}-C${tile.col} | ${tile.pageNumber}/${grid.totalPages} | 100mm ->`;
    pageDoc.text(label, options.marginMm, options.marginMm - 2);

    // Шкала 100 мм
    pageDoc.setLineWidth(0.5);
    pageDoc.line(options.marginMm + 50, options.marginMm - 2.5, options.marginMm + 150, options.marginMm - 2.5);
    pageDoc.line(options.marginMm + 50, options.marginMm - 3.5, options.marginMm + 50, options.marginMm - 1.5);
    pageDoc.line(options.marginMm + 150, options.marginMm - 3.5, options.marginMm + 150, options.marginMm - 1.5);
  };

  // 1. Страница-схема (опционально)
  if (options.includeMapPage) {
    doc.setFontSize(14);
    doc.text(`STENCIL MAP: ${widthCm}x${heightCm} cm`, options.marginMm, options.marginMm + 10);
    doc.setFontSize(10);
    doc.text(`Total pages: ${grid.totalPages} (${grid.cols} cols x ${grid.rows} rows)`, options.marginMm, options.marginMm + 20);

    // Мини-сетка
    const mapW = 100;
    const mapH = mapW * (heightCm / widthCm);
    const scale = mapW / (widthCm * 10);
    doc.setDrawColor(200);
    doc.rect(options.marginMm, options.marginMm + 30, mapW, mapH);

    for (const tile of grid.tiles) {
      doc.rect(
        options.marginMm + tile.offsetX * scale,
        options.marginMm + 30 + tile.offsetY * scale,
        tile.viewWidth * scale,
        tile.viewHeight * scale,
      );
      doc.setFontSize(4);
      doc.text(
        `${tile.row}-${tile.col}`,
        options.marginMm + tile.offsetX * scale + 1,
        options.marginMm + 30 + tile.offsetY * scale + 3,
      );
    }
  }

  // 2. Листы трафарета
  for (let i = 0; i < grid.tiles.length; i++) {
    if (i > 0 || options.includeMapPage) doc.addPage();
    drawStencil(doc, grid.tiles[i]);
  }

  return doc.output('blob');
}
