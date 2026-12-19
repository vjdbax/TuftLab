/**
 * Импорт / экспорт базы данных TuftLab:
 *  - CSV/TSV-файлы оттенков пряжи (формат «Пехорки»: Код,Название,HEX,Цена,…);
 *  - полный JSON-бэкап (настройки + каталог + проекты + шаблоны комнат).
 *
 * Чистые функции на TypeScript: без React, Electron и обращений к ФС —
 * чтение/запись файлов делает вызывающий код (UI), здесь только текст.
 */
import type {
  AppSettings,
  SavedProject,
  SavedRoomTemplate,
  YarnCatalog,
  YarnLine,
  YarnShade,
} from '../types';

/** Версия формата полного JSON-бэкапа. */
export const FULL_BACKUP_VERSION = 1;

/** Режим импорта CSV в справочник пряжи. */
export type CsvImportMode = 'merge' | 'replace' | 'create';

/** Метаданные новой линейки при импорте CSV (режим «create»). */
export interface CsvLineMeta {
  /** Название линейки. */
  name: string;
  /** Вес мотка, г. */
  skeinWeightG: number;
  /** Длина мотка, м. */
  skeinLengthM: number;
  /** Рекомендуемое сложение нитей, например «2–3». */
  strandRange: string;
  /** Базовая цена мотка, BYN. */
  basePriceByn: number;
}

/** Одна разобранная строка CSV-файла оттенков. */
export interface ParsedShadeRow {
  /** Заводской код (однозначный дополняется до 2 символов: «1» → «01»). */
  number: string;
  /** Название оттенка. */
  name: string;
  /** HEX-код цвета (с «#», в нижнем регистре). */
  hex: string;
  /** Цена мотка, BYN (пустая цена → значение по умолчанию). */
  priceByn: number;
  /** Группа цвета (подсказка). */
  group: string;
  /** Ссылка на покупку в Беларуси. */
  buyUrl: string;
  /** Другие магазины РБ через « / ». */
  otherShops: string;
}

/** Полный бэкап базы приложения. */
export interface FullBackup {
  /** Версия формата. */
  version: number;
  /** Момент экспорта, ISO-8601. */
  exportedAt: string;
  /** Настройки расчётов (null — отсутствуют). */
  settings: AppSettings | null;
  /** Каталог пряжи (null — отсутствует). */
  catalog: YarnCatalog | null;
  /** Все сохранённые проекты. */
  projects: SavedProject[];
  /** Все фото-шаблоны комнат. */
  roomTemplates: SavedRoomTemplate[];
}

/* ------------------------------------------------------------------ */
/*  Разбор CSV / TSV                                                   */
/* ------------------------------------------------------------------ */

/** Разделители, которые поддерживает парсер. */
const CSV_DELIMITERS: readonly string[] = [',', ';', '\t'];

/** Допустимые колонки формата «Пехорки» (индексы по умолчанию). */
const DEFAULT_COLUMNS = {
  code: 0,
  name: 1,
  hex: 2,
  price: 3,
  group: 4,
  buyUrl: 5,
  otherShops: 6,
} as const;

/** Число колонок по умолчанию (без учёта «лишних» запятых в ценах). */
const DEFAULT_COLUMN_COUNT = 7;

/** Нормализует код оттенка: однозначный код дополняется до 2 символов. */
export function normalizeShadeCode(raw: string): string {
  const code = raw.trim();
  if (code.length === 0) return '';
  return code.length === 1 ? `0${code}` : code;
}

/** Нормализует HEX: добавляет «#», приводит к нижнему регистру. */
function normalizeHex(raw: string): string {
  const value = raw.trim().replace(/^#+/, '').toLowerCase();
  if (/^[0-9a-f]{6}$/.test(value)) return `#${value}`;
  if (/^[0-9a-f]{3}$/.test(value)) {
    return `#${value[0]}${value[0]}${value[1]}${value[1]}${value[2]}${value[2]}`;
  }
  return '';
}

/**
 * Разбирает число из строки: «4,5» → 4.5, «4.5» → 4.5, «4.50 BYN» → 4.5.
 * Возвращает fallback, если число распознать не удалось.
 */
function parseNumber(raw: string, fallback: number): number {
  const cleaned = raw.trim().replace(/\s+/g, '');
  if (cleaned.length === 0) return fallback;
  // Сначала пробуем как есть, затем с запятой как десятичным разделителем.
  const direct = Number(cleaned);
  if (Number.isFinite(direct)) return direct;
  const commaFixed = Number(cleaned.replace(',', '.'));
  if (Number.isFinite(commaFixed)) return commaFixed;
  // «4.50 BYN» / «8,5 руб.» — берём первое число из строки.
  const match = cleaned.match(/-?\d+(?:[.,]\d+)?/);
  if (match) {
    const value = Number(match[0].replace(',', '.'));
    if (Number.isFinite(value)) return value;
  }
  return fallback;
}

/** Определяет разделитель по первой строке (максимум вхождений вне кавычек). */
function detectDelimiter(line: string): string {
  let best = ',';
  let bestCount = 0;
  for (const delimiter of CSV_DELIMITERS) {
    let count = 0;
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const char = line[i];
      if (char === '"') {
        inQuotes = !inQuotes;
      } else if (!inQuotes && char === delimiter) {
        count++;
      }
    }
    if (count > bestCount) {
      best = delimiter;
      bestCount = count;
    }
  }
  return best;
}

/** Разбирает одну строку CSV с поддержкой кавычек и удвоенных кавычек. */
function splitCsvLine(line: string, delimiter: string): string[] {
  const fields: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (inQuotes) {
      if (char === '"') {
        if (line[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        current += char;
      }
      continue;
    }
    if (char === '"') {
      inQuotes = true;
      continue;
    }
    if (char === delimiter) {
      fields.push(current);
      current = '';
      continue;
    }
    current += char;
  }
  fields.push(current);
  return fields;
}

/** Маппинг заголовка колонок на индексы (по ключевым словам). */
function mapHeaderColumns(header: string[]): Record<string, number> | null {
  const result: Record<string, number> = { ...DEFAULT_COLUMNS };
  let recognized = 0;
  for (let i = 0; i < header.length; i++) {
    const cell = header[i].trim().toLowerCase();
    if (cell.length === 0) continue;
    if (cell.includes('код')) {
      result.code = i;
      recognized++;
    } else if (cell.includes('hex') || cell.includes('цвет') && cell.includes('#')) {
      result.hex = i;
      recognized++;
    } else if (cell.includes('назв')) {
      result.name = i;
      recognized++;
    } else if (cell.includes('цен') || cell.includes('стоим')) {
      result.price = i;
      recognized++;
    } else if (cell.includes('групп')) {
      result.group = i;
      recognized++;
    } else if (cell.includes('где купить') || cell.includes('покуп') || cell.includes('ссылк')) {
      result.buyUrl = i;
      recognized++;
    } else if (cell.includes('друг') || cell.includes('магазин')) {
      result.otherShops = i;
      recognized++;
    }
  }
  // Заголовком считаем строку, где распознано хотя бы 2 ключевых слова.
  return recognized >= 2 ? result : null;
}

/**
 * Разбирает CSV/TSV-файл оттенков пряжи.
 *
 * Поддерживает разделители `,`, `;`, `\t`, кавычки, числа с запятой
 * («4,5» → 4.5), пустую цену (подставляется defaultPrice) и однозначный
 * код («1» → «01»). Строки без кода/названия/HEX пропускаются.
 */
export function parsePekhorkaCsv(text: string, defaultPrice: number): ParsedShadeRow[] {
  const source = text.replace(/^\uFEFF/, '');
  const rawLines = source.split(/\r\n|\n|\r/);
  const lines = rawLines.filter((line) => line.trim().length > 0);
  if (lines.length === 0) return [];

  const delimiter = detectDelimiter(lines[0]);
  const firstFields = splitCsvLine(lines[0], delimiter);
  const columns = mapHeaderColumns(firstFields);
  const hasHeader = columns !== null;
  const cols = columns ?? DEFAULT_COLUMNS;
  const startIndex = hasHeader ? 1 : 0;

  const rows: ParsedShadeRow[] = [];
  const maxIndex = Math.max(cols.code, cols.name, cols.hex, cols.price, cols.group, cols.buyUrl, cols.otherShops);

  for (let i = startIndex; i < lines.length; i++) {
    let fields = splitCsvLine(lines[i], delimiter);

    /* «Лишняя» запятая: цена «4,5» при разделителе «,» разъехалась на
       две колонки — склеиваем их обратно, если обе части целые числа. */
    if (fields.length > Math.max(maxIndex + 1, DEFAULT_COLUMN_COUNT)) {
      const expected = Math.max(maxIndex + 1, DEFAULT_COLUMN_COUNT);
      const extra = fields.length - expected;
      const priceIdx = Math.min(cols.price, fields.length - 1);
      if (priceIdx + extra < fields.length) {
        const parts = fields.slice(priceIdx, priceIdx + extra + 1);
        if (parts.every((part) => /^\d+$/.test(part.trim()))) {
          fields = [
            ...fields.slice(0, priceIdx),
            `${parts[0]}.${parts.slice(1).join('')}`,
            ...fields.slice(priceIdx + extra + 1),
          ];
        }
      }
    }

    const number = normalizeShadeCode(fields[cols.code] ?? '');
    const name = (fields[cols.name] ?? '').trim();
    const hex = normalizeHex(fields[cols.hex] ?? '');
    if (number.length === 0 || name.length === 0 || hex.length === 0) continue;

    rows.push({
      number,
      name,
      hex,
      priceByn: parseNumber(fields[cols.price] ?? '', defaultPrice),
      group: (fields[cols.group] ?? '').trim(),
      buyUrl: (fields[cols.buyUrl] ?? '').trim(),
      otherShops: (fields[cols.otherShops] ?? '').trim(),
    });
  }

  return rows;
}

/* ------------------------------------------------------------------ */
/*  Экспорт линейки в CSV                                              */
/* ------------------------------------------------------------------ */

/** Экранирует поле CSV: кавычки удваиваются, при необходимости — обёртка. */
function escapeCsvField(value: string): string {
  const needsQuotes = value.includes(';') || value.includes('"') || value.includes('\n') || value.includes('\r');
  if (!needsQuotes) return value;
  return `"${value.replace(/"/g, '""')}"`;
}

/**
 * Экспортирует линейку в CSV с UTF-8 BOM (чтобы Excel корректно
 * открыл кириллицу). Разделитель «;», цена — с десятичной запятой.
 */
export function exportCatalogToCsv(line: YarnLine): string {
  const header = [
    'Код',
    'Название цвета',
    'HEX (прибл.)',
    'Цена',
    'Группа оттенка',
    'Где купить в Беларуси',
    'Другие магазины РБ',
  ].join(';');

  const body = line.shades.map((shade) =>
    [
      escapeCsvField(shade.number),
      escapeCsvField(shade.name),
      escapeCsvField(shade.hex),
      escapeCsvField(String(shade.priceByn).replace('.', ',')),
      escapeCsvField(shade.group ?? ''),
      escapeCsvField(shade.buyUrl ?? ''),
      escapeCsvField(shade.otherShops ?? ''),
    ].join(';'),
  );

  return `\uFEFF${[header, ...body].join('\r\n')}\r\n`;
}

/* ------------------------------------------------------------------ */
/*  Применение импорта к каталогу                                      */
/* ------------------------------------------------------------------ */

/** Создаёт оттенок линейки из разобранной строки CSV. */
function rowToShade(lineId: string, row: ParsedShadeRow): YarnShade {
  return {
    id: `${lineId}-${row.number}`,
    lineId,
    number: row.number,
    name: row.name,
    hex: row.hex,
    priceByn: row.priceByn,
    group: row.group,
    buyUrl: row.buyUrl,
    otherShops: row.otherShops,
  };
}

/**
 * Применяет разобранные строки CSV к линейке.
 * merge — обновить существующие коды и добавить новые,
 * replace — полностью заменить оттенки линейки.
 */
export function applyCsvToLine(
  line: YarnLine,
  rows: ParsedShadeRow[],
  mode: 'merge' | 'replace',
): YarnLine {
  if (mode === 'replace') {
    return { ...line, shades: rows.map((row) => rowToShade(line.id, row)) };
  }

  const byNumber = new Map<string, YarnShade>();
  for (const shade of line.shades) {
    byNumber.set(shade.number, shade);
  }
  for (const row of rows) {
    const existing = byNumber.get(row.number);
    byNumber.set(
      row.number,
      existing
        ? {
            ...existing,
            name: row.name,
            hex: row.hex,
            priceByn: row.priceByn,
            group: row.group || existing.group,
            buyUrl: row.buyUrl || existing.buyUrl,
            otherShops: row.otherShops || existing.otherShops,
          }
        : rowToShade(line.id, row),
    );
  }
  return { ...line, shades: Array.from(byNumber.values()) };
}

/** Создаёт новую линейку из разобранных строк CSV и метаданных. */
export function createLineFromCsv(
  id: string,
  meta: CsvLineMeta,
  rows: ParsedShadeRow[],
): YarnLine {
  return {
    id,
    name: meta.name,
    skeinWeightG: meta.skeinWeightG,
    skeinLengthM: meta.skeinLengthM,
    strandRange: meta.strandRange,
    basePriceByn: meta.basePriceByn,
    shades: rows.map((row) => rowToShade(id, row)),
  };
}

/* ------------------------------------------------------------------ */
/*  Автодополнение каталога эталонными оттенками                       */
/* ------------------------------------------------------------------ */

/**
 * Доливает недостающие оттенки эталонного каталога в загруженный.
 *
 * Существующие оттенки и правки пользователя (цены, названия, ссылки)
 * сохраняются: добавляются только оттенки, которых нет по `id` или по паре
 * `lineId + number`. Линейки, отсутствующие в текущем каталоге, добавляются
 * целиком. Возвращает новый каталог и число добавленных оттенков.
 */
export function mergeMissingShades(
  current: YarnCatalog,
  reference: YarnCatalog,
): { catalog: YarnCatalog; added: number } {
  let added = 0;
  const lines: YarnLine[] = current.lines.map((line) => ({
    ...line,
    shades: line.shades.map((shade) => ({ ...shade })),
  }));

  for (const refLine of reference.lines) {
    const index = lines.findIndex((line) => line.id === refLine.id);
    if (index < 0) {
      lines.push({ ...refLine, shades: refLine.shades.map((shade) => ({ ...shade })) });
      added += refLine.shades.length;
      continue;
    }

    const line = lines[index];
    const existingIds = new Set(line.shades.map((shade) => shade.id));
    const existingNumbers = new Set(line.shades.map((shade) => `${line.id}:${shade.number}`));
    const missing = refLine.shades.filter(
      (shade) =>
        !existingIds.has(shade.id) && !existingNumbers.has(`${line.id}:${shade.number}`),
    );
    if (missing.length === 0) continue;
    lines[index] = {
      ...line,
      shades: [...line.shades, ...missing.map((shade) => ({ ...shade }))],
    };
    added += missing.length;
  }

  if (added === 0) {
    return { catalog: current, added: 0 };
  }
  return { catalog: { lines }, added };
}

/* ------------------------------------------------------------------ */
/*  Полный JSON-бэкап                                                  */
/* ------------------------------------------------------------------ */
/** Сериализует полный бэкап базы в JSON-строку (pretty, для читаемости). */
export function exportFullBackupJson(input: {
  settings: AppSettings | null;
  catalog: YarnCatalog | null;
  projects: SavedProject[];
  roomTemplates: SavedRoomTemplate[];
  exportedAt?: string;
}): string {
  const backup: FullBackup = {
    version: FULL_BACKUP_VERSION,
    exportedAt: input.exportedAt ?? new Date().toISOString(),
    settings: input.settings,
    catalog: input.catalog,
    projects: input.projects,
    roomTemplates: input.roomTemplates,
  };
  return JSON.stringify(backup, null, 2);
}

/** Проверяет, что значение — объект-запись (не массив и не null). */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Разбирает полный JSON-бэкап. Возвращает null для мусора или файла
 * неизвестной версии; отсутствующие разделы заменяются пустыми массивами.
 */
export function parseFullBackupJson(text: string): FullBackup | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  if (parsed.version !== FULL_BACKUP_VERSION) return null;

  const settings = parsed.settings === null || isRecord(parsed.settings)
    ? (parsed.settings as AppSettings | null)
    : null;
  const catalog = parsed.catalog === null || isRecord(parsed.catalog)
    ? (parsed.catalog as YarnCatalog | null)
    : null;
  const projects = Array.isArray(parsed.projects) ? (parsed.projects as SavedProject[]) : [];
  const roomTemplates = Array.isArray(parsed.roomTemplates)
    ? (parsed.roomTemplates as SavedRoomTemplate[])
    : [];

  return {
    version: FULL_BACKUP_VERSION,
    exportedAt: typeof parsed.exportedAt === 'string' ? parsed.exportedAt : '',
    settings,
    catalog,
    projects,
    roomTemplates,
  };
}
