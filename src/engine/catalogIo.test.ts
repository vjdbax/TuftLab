/**
 * Юнит-тесты импорта/экспорта базы: CSV-файлы линеек пряжи
 * и полный JSON-бэкап, а также проверка полноты каталога Пехорки.
 * Запуск: npm run test
 */
import { describe, it, expect } from 'vitest';
import {
  FULL_BACKUP_VERSION,
  applyCsvToLine,
  createLineFromCsv,
  exportCatalogToCsv,
  exportFullBackupJson,
  mergeMissingShades,
  normalizeShadeCode,
  parseFullBackupJson,
  parsePekhorkaCsv,
} from './catalogIo';
import type { CsvLineMeta } from './catalogIo';
import { PEKHORKA_CATALOG } from '../data/pekhorkaCatalog';
import { DEFAULT_SETTINGS } from '../types';
import type { YarnCatalog, YarnLine } from '../types';

const HEADER = 'Код;Название цвета;HEX (прибл.);Цена;Группа оттенка;Где купить в Беларуси;Другие магазины РБ';

/** Минимальная линейка для тестов. */
const LINE: YarnLine = {
  id: 'test-line',
  name: 'Тестовая линейка',
  skeinWeightG: 50,
  skeinLengthM: 200,
  strandRange: '2–3',
  basePriceByn: 4.5,
  shades: [
    {
      id: 'test-line-01',
      lineId: 'test-line',
      number: '01',
      name: 'Белый',
      hex: '#ffffff',
      priceByn: 4.5,
      group: 'Белые / светлые',
      buyUrl: 'https://pryzha.by',
      otherShops: 'ozon.by',
    },
  ],
};

/* ------------------------------------------------------------------ */
/*  normalizeShadeCode                                                 */
/* ------------------------------------------------------------------ */

describe('normalizeShadeCode', () => {
  it('однозначный код дополняется до 2 символов', () => {
    expect(normalizeShadeCode('1')).toBe('01');
    expect(normalizeShadeCode(' 7 ')).toBe('07');
  });

  it('многозначные коды не меняются, пустой — пустой', () => {
    expect(normalizeShadeCode('12')).toBe('12');
    expect(normalizeShadeCode('1402')).toBe('1402');
    expect(normalizeShadeCode('   ')).toBe('');
  });
});

/* ------------------------------------------------------------------ */
/*  parsePekhorkaCsv                                                   */
/* ------------------------------------------------------------------ */

describe('parsePekhorkaCsv', () => {
  it('разбирает CSV с разделителем «;» и заголовком', () => {
    const text = [HEADER, '01;Белый;#FFFFFF;4,5;Белые / светлые;pryzha.by;ozon.by'].join('\n');
    const rows = parsePekhorkaCsv(text, 9);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toEqual({
      number: '01',
      name: 'Белый',
      hex: '#ffffff',
      priceByn: 4.5,
      group: 'Белые / светлые',
      buyUrl: 'pryzha.by',
      otherShops: 'ozon.by',
    });
  });

  it('пустая цена заменяется значением по умолчанию', () => {
    const text = [HEADER, '02;Чёрный;#1C1C1C;;Серые / чёрные;pehorka.by;wildberries.by'].join('\n');
    const rows = parsePekhorkaCsv(text, 7.25);
    expect(rows).toHaveLength(1);
    expect(rows[0].priceByn).toBe(7.25);
  });

  it('число с запятой «4,5» → 4.5 (разделитель «;»)', () => {
    const text = [HEADER, '05;Голубой;#5EB5E0;4,5;Синие;mytesma.by;ozon.by'].join('\r\n');
    const rows = parsePekhorkaCsv(text, 1);
    expect(rows[0].priceByn).toBe(4.5);
  });

  it('число с запятой «4,5» при разделителе «,» склеивается обратно', () => {
    const text = [
      'Код,Название цвета,HEX (прибл.),Цена,Группа оттенка,Где купить в Беларуси,Другие магазины РБ',
      '06,Красный,#D32F2F,4,5,Красные,pehorka.by,ozon.by',
    ].join('\n');
    const rows = parsePekhorkaCsv(text, 1);
    expect(rows).toHaveLength(1);
    expect(rows[0].priceByn).toBe(4.5);
    expect(rows[0].hex).toBe('#d32f2f');
    expect(rows[0].name).toBe('Красный');
  });

  it('однозначный код «1» дополняется до «01»', () => {
    const text = [HEADER, '1;Белый;#FFFFFF;4,5;Белые;pryzha.by;ozon.by'].join('\n');
    const rows = parsePekhorkaCsv(text, 4.5);
    expect(rows[0].number).toBe('01');
  });

  it('поддерживает разделитель табуляции и кавычки', () => {
    const text = ['Код\tНазвание цвета\tHEX (прибл.)\tЦена\tГруппа\tГде купить\tДругие магазины',
      '18\t"Персик, светлый"\t#FFB899\t5\tБежевые\thttps://pehorka.by\tmytesma.by'].join('\n');
    const rows = parsePekhorkaCsv(text, 4.5);
    expect(rows).toHaveLength(1);
    expect(rows[0].name).toBe('Персик, светлый');
    expect(rows[0].priceByn).toBe(5);
    expect(rows[0].buyUrl).toBe('https://pehorka.by');
  });

  it('строки без кода/названия/HEX пропускаются', () => {
    const text = [
      HEADER,
      ';;#FFFFFF;4,5;;;',
      '99;;#FFFFFF;4,5;;;',
      '99;Без цвета;;4,5;;;',
      '10;Тайга;#2E4A36;8,8;Зелёные;ozon.by;wildberries.by',
    ].join('\n');
    const rows = parsePekhorkaCsv(text, 4.5);
    expect(rows).toHaveLength(1);
    expect(rows[0].number).toBe('10');
  });

  it('файл без заголовка разбирается с колонками по умолчанию', () => {
    const rows = parsePekhorkaCsv('01;Белый;#FFFFFF;4,5;Белые;pryzha.by;ozon.by', 9);
    expect(rows).toHaveLength(1);
    expect(rows[0].number).toBe('01');
    expect(rows[0].priceByn).toBe(4.5);
  });

  it('пустой текст → пустой массив', () => {
    expect(parsePekhorkaCsv('', 4.5)).toEqual([]);
    expect(parsePekhorkaCsv('\uFEFF\n\n  \n', 4.5)).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */
/*  exportCatalogToCsv                                                 */
/* ------------------------------------------------------------------ */

describe('exportCatalogToCsv', () => {
  it('содержит UTF-8 BOM и заголовок колонок', () => {
    const csv = exportCatalogToCsv(LINE);
    expect(csv.startsWith('\uFEFF')).toBe(true);
    expect(csv).toContain('Код;Название цвета;HEX (прибл.);Цена');
    expect(csv).toContain('Где купить в Беларуси');
    expect(csv).toContain('Другие магазины РБ');
  });

  it('цена экспортируется с десятичной запятой', () => {
    const csv = exportCatalogToCsv({
      ...LINE,
      shades: [{ ...LINE.shades[0], priceByn: 8.5 }],
    });
    expect(csv).toContain('8,5');
  });

  it('кириллица и спецсимволы переживают round-trip', () => {
    const source: YarnLine = {
      ...LINE,
      shades: [
        {
          ...LINE.shades[0],
          number: '07',
          name: 'Светло-серый; «особый»',
          hex: '#c8c9cb',
          priceByn: 4.5,
          group: 'Серые / чёрные',
          buyUrl: 'https://pehorka.by',
          otherShops: 'mytesma.by / ozon.by',
        },
      ],
    };
    const rows = parsePekhorkaCsv(exportCatalogToCsv(source), 1);
    expect(rows).toHaveLength(1);
    expect(rows[0].number).toBe('07');
    expect(rows[0].name).toBe('Светло-серый; «особый»');
    expect(rows[0].hex).toBe('#c8c9cb');
    expect(rows[0].priceByn).toBe(4.5);
    expect(rows[0].group).toBe('Серые / чёрные');
    expect(rows[0].otherShops).toBe('mytesma.by / ozon.by');
  });
});

/* ------------------------------------------------------------------ */
/*  applyCsvToLine / createLineFromCsv                                 */
/* ------------------------------------------------------------------ */

describe('applyCsvToLine', () => {
  const rows = parsePekhorkaCsv(
    [HEADER, '01;Белый;#FFFFFF;5,5;Белые;pehorka.by;', '88;Красный мак;#E62E2D;5,5;Красные;pehorka.by;'].join('\n'),
    4.5,
  );

  it('merge: существующий код обновляется, новый добавляется', () => {
    const next = applyCsvToLine(LINE, rows, 'merge');
    expect(next.shades).toHaveLength(2);
    const updated = next.shades.find((shade) => shade.number === '01');
    expect(updated?.priceByn).toBe(5.5);
    expect(updated?.buyUrl).toBe('pehorka.by');
    expect(next.shades.some((shade) => shade.number === '88')).toBe(true);
    // Поля из CSV перезаписывают существующие, пустые — сохраняют старые.
    expect(updated?.group).toBe('Белые');
    expect(updated?.name).toBe('Белый');
    expect(updated?.otherShops).toBe('ozon.by');
    expect(LINE.shades).toHaveLength(1);
  });

  it('replace: оттенки линейки полностью заменяются', () => {
    const next = applyCsvToLine(LINE, rows, 'replace');
    expect(next.shades).toHaveLength(2);
    expect(next.shades[0].number).toBe('01');
    expect(next.shades[0].priceByn).toBe(5.5);
    expect(next.name).toBe(LINE.name);
  });
});

describe('createLineFromCsv', () => {
  it('создаёт линейку с метаданными и оттенками', () => {
    const rows = parsePekhorkaCsv([HEADER, '1;Белый;#FFFFFF;;Белые;;'].join('\n'), 4.5);
    const meta: CsvLineMeta = {
      name: 'Импорт из CSV',
      skeinWeightG: 100,
      skeinLengthM: 450,
      strandRange: '3–4',
      basePriceByn: 8.8,
    };
    const line = createLineFromCsv('import-1', meta, rows);
    expect(line.id).toBe('import-1');
    expect(line.name).toBe('Импорт из CSV');
    expect(line.skeinLengthM).toBe(450);
    expect(line.shades).toHaveLength(1);
    expect(line.shades[0].number).toBe('01');
    expect(line.shades[0].lineId).toBe('import-1');
    expect(line.shades[0].priceByn).toBe(4.5);
  });
});

/* ------------------------------------------------------------------ */
/*  Полный JSON-бэкап                                                  */
/* ------------------------------------------------------------------ */

describe('полный JSON-бэкап', () => {
  const input = {
    settings: { ...DEFAULT_SETTINGS, selectedLineId: 'test-line', strands: 3 },
    catalog: PEKHORKA_CATALOG,
    projects: [
      {
        id: 'p1',
        name: 'Проект',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-02T00:00:00.000Z',
        thumbnailDataUrl: null,
        widthCm: 100,
        heightCm: 50,
        imageDataUrl: null,
        restore: {} as never,
        yarnMatches: [],
        estimate: null,
      },
    ],
    roomTemplates: [
      {
        id: 'room-1',
        name: 'Гостиная',
        mode: 'floor' as const,
        imageDataUrl: 'data:image/png;base64,AAA',
        corners: [
          { x: 0.2, y: 0.5 },
          { x: 0.8, y: 0.5 },
          { x: 0.85, y: 0.9 },
          { x: 0.15, y: 0.95 },
        ],
        shadowIntensity: 40,
        brightness: 100,
      },
    ],
    exportedAt: '2026-01-03T00:00:00.000Z',
  };

  it('бэкап сериализуется и восстанавливается без потерь', () => {
    const json = exportFullBackupJson(input);
    const restored = parseFullBackupJson(json);
    expect(restored).not.toBeNull();
    expect(restored?.version).toBe(FULL_BACKUP_VERSION);
    expect(restored?.exportedAt).toBe('2026-01-03T00:00:00.000Z');
    expect(restored?.settings).toEqual(input.settings);
    expect(restored?.catalog?.lines).toHaveLength(3);
    expect(restored?.projects).toHaveLength(1);
    expect(restored?.projects[0].name).toBe('Проект');
    expect(restored?.roomTemplates).toHaveLength(1);
    expect(restored?.roomTemplates[0].corners).toHaveLength(4);
  });

  it('мусор и неизвестная версия → null', () => {
    expect(parseFullBackupJson('не json')).toBeNull();
    expect(parseFullBackupJson('[]')).toBeNull();
    expect(parseFullBackupJson('null')).toBeNull();
    expect(parseFullBackupJson('{"version":99,"projects":[]}')).toBeNull();
    expect(parseFullBackupJson('{}')).toBeNull();
  });

  it('отсутствующие разделы заменяются пустыми массивами', () => {
    const restored = parseFullBackupJson('{"version":1}');
    expect(restored?.settings).toBeNull();
    expect(restored?.catalog).toBeNull();
    expect(restored?.projects).toEqual([]);
    expect(restored?.roomTemplates).toEqual([]);
  });

  it('битые типы разделов не ломают разбор', () => {
    const restored = parseFullBackupJson(
      '{"version":1,"settings":"нет","catalog":42,"projects":"нет","roomTemplates":{}}',
    );
    expect(restored?.settings).toBeNull();
    expect(restored?.catalog).toBeNull();
    expect(restored?.projects).toEqual([]);
    expect(restored?.roomTemplates).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */
/*  Полнота встроенного каталога Пехорки                               */
/* ------------------------------------------------------------------ */

describe('встроенный каталог Пехорки', () => {
  const byName = (name: string): YarnLine | undefined =>
    PEKHORKA_CATALOG.lines.find((line) => line.name.includes(name));

  it('«Детская новинка» — не меньше 130 оттенков', () => {
    const line = byName('Детская новинка');
    expect(line).toBeDefined();
    expect(line?.shades.length).toBeGreaterThanOrEqual(130);
  });

  it('«Удачный выбор» — не меньше 70 оттенков', () => {
    const line = byName('Удачный выбор');
    expect(line).toBeDefined();
    expect(line?.shades.length).toBeGreaterThanOrEqual(70);
  });

  it('«Бисерная» — не меньше 60 оттенков', () => {
    const line = byName('Бисерная');
    expect(line).toBeDefined();
    expect(line?.shades.length).toBeGreaterThanOrEqual(60);
  });

  it('всего 271 оттенок, у каждого есть группа и магазины РБ', () => {
    const total = PEKHORKA_CATALOG.lines.reduce((sum, line) => sum + line.shades.length, 0);
    expect(total).toBe(271);
    for (const line of PEKHORKA_CATALOG.lines) {
      for (const shade of line.shades) {
        expect(shade.group, `${shade.id}: group`).toBeTruthy();
        expect(shade.buyUrl, `${shade.id}: buyUrl`).toBeTruthy();
        expect(shade.otherShops, `${shade.id}: otherShops`).toBeTruthy();
        expect(shade.hex).toMatch(/^#[0-9a-f]{6}$/);
        expect(shade.number.length).toBeGreaterThanOrEqual(2);
      }
    }
  });

  it('цены по умолчанию соответствуют линейкам', () => {
    expect(byName('Детская новинка')?.basePriceByn).toBe(4.5);
    expect(byName('Удачный выбор')?.basePriceByn).toBe(8.5);
    expect(byName('Бисерная')?.basePriceByn).toBe(8.8);
  });
});

/* ------------------------------------------------------------------ */
/*  mergeMissingShades: автодополнение каталога                         */
/* ------------------------------------------------------------------ */

describe('mergeMissingShades', () => {
  const REFERENCE: YarnCatalog = {
    lines: [
      {
        ...LINE,
        shades: [
          LINE.shades[0],
          { ...LINE.shades[0], id: 'test-line-02', number: '02', name: 'Чёрный', hex: '#1c1c1c' },
          { ...LINE.shades[0], id: 'test-line-03', number: '03', name: 'Красный', hex: '#d02020' },
        ],
      },
    ],
  };

  it('доливает недостающие оттенки и не трогает правки пользователя', () => {
    const current: YarnCatalog = {
      lines: [
        {
          ...LINE,
          shades: [{ ...LINE.shades[0], priceByn: 99, name: 'Мой белый' }],
        },
      ],
    };

    const result = mergeMissingShades(current, REFERENCE);
    expect(result.added).toBe(2);
    expect(result.catalog.lines[0].shades).toHaveLength(3);
    // Существующая запись сохранена как есть.
    expect(result.catalog.lines[0].shades[0].name).toBe('Мой белый');
    expect(result.catalog.lines[0].shades[0].priceByn).toBe(99);
    // Исходный каталог не изменён.
    expect(current.lines[0].shades).toHaveLength(1);
  });

  it('добавляет отсутствующие линейки целиком', () => {
    const empty: YarnCatalog = { lines: [] };
    const result = mergeMissingShades(empty, PEKHORKA_CATALOG);
    expect(result.added).toBe(271);
    expect(result.catalog.lines).toHaveLength(PEKHORKA_CATALOG.lines.length);
  });

  it('идемпотентен: повторный вызов ничего не добавляет', () => {
    const first = mergeMissingShades({ lines: [] }, PEKHORKA_CATALOG);
    const second = mergeMissingShades(first.catalog, PEKHORKA_CATALOG);
    expect(second.added).toBe(0);
    expect(second.catalog).toBe(first.catalog);
  });
});
