import { useRef, useState } from 'react';
import type { ReactElement } from 'react';
import { Coins, Database, Download, Palette, Plus, Ruler, Trash2, Upload, X } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type {
  AppSettings,
  CurrencyCode,
  YarnCatalog,
  YarnLine,
  YarnShade,
} from '../types';
import { applyLineBasePrice, computeYarnGramsPerM2 } from '../engine/yarnAndCost';
import {
  applyCsvToLine,
  createLineFromCsv,
  exportCatalogToCsv,
  exportFullBackupJson,
  mergeMissingShades,
  parseFullBackupJson,
  parsePekhorkaCsv,
} from '../engine/catalogIo';
import type { CsvImportMode, CsvLineMeta, ParsedShadeRow } from '../engine/catalogIo';
import { PEKHORKA_CATALOG } from '../data/pekhorkaCatalog';
import {
  listRoomTemplates,
  loadAllProjects,
  persistProject,
  persistRoomTemplate,
} from '../store/storage';

const INPUT_CLS =
  'w-full rounded-md border border-slate-700 bg-[#0b1119] px-2 py-1.5 text-sm text-slate-200 ' +
  'outline-none transition placeholder:text-slate-600 focus:border-indigo-500 focus:ring-1 ' +
  'focus:ring-indigo-500/40 disabled:opacity-60';

const SMALL_INPUT_CLS =
  'min-w-0 rounded border border-slate-700 bg-[#0b1119] px-1.5 py-1 text-[11px] text-slate-300 ' +
  'outline-none transition focus:border-indigo-500 disabled:opacity-50';

type SettingsTab = 'yarn' | 'materials' | 'currency' | 'db';

const TABS: readonly { key: SettingsTab; label: string; icon: LucideIcon }[] = [
  { key: 'yarn', label: 'Пряжа и Пехорка', icon: Palette },
  { key: 'materials', label: 'Ткань, клей и работа', icon: Ruler },
  { key: 'currency', label: 'Валюта и курсы', icon: Coins },
  { key: 'db', label: 'Импорт / Экспорт БД', icon: Database },
];

/** Режимы импорта CSV в справочник пряжи. */
const CSV_MODES: readonly { key: CsvImportMode; label: string; description: string }[] = [
  {
    key: 'merge',
    label: 'Обновить/дополнить текущую линейку',
    description: 'Существующие коды обновятся из файла, новые добавятся',
  },
  {
    key: 'replace',
    label: 'Заменить оттенки линейки',
    description: 'Все оттенки выбранной линейки заменяются на файловые',
  },
  {
    key: 'create',
    label: 'Создать новую линейку из CSV',
    description: 'Новая линейка с указанными названием, весом, длиной и ценой',
  },
];

const CURRENCY_CODES: readonly CurrencyCode[] = ['BYN', 'RUB', 'USD'];

let uidCounter = 0;

/** Уникальный идентификатор для новых строк каталога. */
function uid(prefix: string): string {
  uidCounter += 1;
  return `${prefix}-${Date.now().toString(36)}-${uidCounter}`;
}

/** Скачивает текстовый файл через временный URL (офлайн, без сети). */
function downloadText(text: string, filename: string, mime: string): void {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.download = filename;
  link.href = url;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

/** Читает файл как UTF-8 текст. */
function readTextFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(reader.error ?? new Error('Не удалось прочитать файл.'));
    reader.readAsText(file, 'utf-8');
  });
}

/** Подсказка «где купить»: группа цвета и магазины РБ. */
function buildShadeHint(shade: YarnShade): string {
  const parts: string[] = [];
  if (shade.group) parts.push(shade.group);
  if (shade.buyUrl) parts.push(`купить: ${shade.buyUrl}`);
  if (shade.otherShops) parts.push(`ещё: ${shade.otherShops}`);
  return parts.join(' · ');
}

/** Нормализует HEX к виду #rrggbb (для input[type=color]). */
function normalizeHex(hex: string): string {
  const value = hex.trim().replace(/^#/, '');
  if (value.length === 3) {
    return `#${value[0]}${value[0]}${value[1]}${value[1]}${value[2]}${value[2]}`.toLowerCase();
  }
  if (value.length === 6 && /^[0-9a-fA-F]{6}$/.test(value)) {
    return `#${value.toLowerCase()}`;
  }
  return '#808080';
}

/* ------------------------------------------------------------------ */
/*  Мелкие UI-элементы                                                 */
/* ------------------------------------------------------------------ */

interface NumFieldProps {
  label: string;
  hint?: string;
  value: number;
  min?: number;
  max?: number;
  step?: number;
  onChange: (value: number) => void;
}

/** Числовое поле ввода с подписью и подсказкой. */
function NumField({ label, hint, value, min, max, step, onChange }: NumFieldProps): ReactElement {
  return (
    <label className="block">
      <span className="mb-1 flex items-baseline justify-between text-xs text-slate-400">
        {label}
        {hint ? <span className="text-[10px] text-slate-600">{hint}</span> : null}
      </span>
      <input
        type="number"
        className={INPUT_CLS}
        value={value}
        min={min}
        max={max}
        step={step}
        onChange={(event) => {
          if (event.target.value === '') return;
          const parsed = Number(event.target.value);
          if (Number.isFinite(parsed)) onChange(parsed);
        }}
      />
    </label>
  );
}

/** Сегментированный переключатель вариантов. */
function ChoiceRow({
  options,
  value,
  onChange,
}: {
  options: readonly { key: string; label: string; description?: string }[];
  value: string;
  onChange: (key: string) => void;
}): ReactElement {
  return (
    <div className="grid grid-cols-2 gap-1.5">
      {options.map((option) => {
        const active = option.key === value;
        return (
          <button
            key={option.key}
            type="button"
            className={`rounded-md border px-2.5 py-2 text-left transition-colors ${
              active
                ? 'border-indigo-500/60 bg-indigo-500/15'
                : 'border-slate-700 bg-slate-800/40 hover:border-slate-600'
            }`}
            onClick={() => onChange(option.key)}
          >
            <span className={`block text-xs ${active ? 'text-indigo-200' : 'text-slate-300'}`}>
              {option.label}
            </span>
            {option.description ? (
              <span className="mt-0.5 block text-[10px] leading-tight text-slate-600">
                {option.description}
              </span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}

/** Заголовок вкладки внутри модального окна. */
function SectionTitle({ children }: { children: React.ReactNode }): ReactElement {
  return (
    <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
      {children}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  Модальное окно настроек                                            */
/* ------------------------------------------------------------------ */

export interface SettingsModalProps {
  open: boolean;
  settings: AppSettings;
  catalog: YarnCatalog;
  onSettingsChange: (next: AppSettings) => void;
  onCatalogChange: (next: YarnCatalog) => void;
  onClose: () => void;
}

/** Модальное окно «Настройки расчётов» с тремя вкладками. */
export default function SettingsModal({
  open,
  settings,
  catalog,
  onSettingsChange,
  onCatalogChange,
  onClose,
}: SettingsModalProps): ReactElement | null {
  const [tab, setTab] = useState<SettingsTab>('yarn');
  const [editingLineId, setEditingLineId] = useState(settings.selectedLineId);

  /* ---- Импорт / Экспорт БД ---- */
  const csvFileRef = useRef<HTMLInputElement | null>(null);
  const backupFileRef = useRef<HTMLInputElement | null>(null);
  const [csvRows, setCsvRows] = useState<ParsedShadeRow[] | null>(null);
  const [csvFileName, setCsvFileName] = useState('');
  const [csvMode, setCsvMode] = useState<CsvImportMode>('merge');
  const [importStatus, setImportStatus] = useState<string | null>(null);
  const [backupStatus, setBackupStatus] = useState<string | null>(null);
  const [newLineName, setNewLineName] = useState('Импорт из CSV');
  const [newLineWeight, setNewLineWeight] = useState(100);
  const [newLineLength, setNewLineLength] = useState(200);
  const [newLinePrice, setNewLinePrice] = useState(8.5);
  /* Статус действий с каталогом (глобальная цена, обновление Пехорки). */
  const [catalogStatus, setCatalogStatus] = useState<string | null>(null);

  if (!open) return null;

  const patch = (partial: Partial<AppSettings>): void => {
    onSettingsChange({ ...settings, ...partial });
  };

  const editingLine: YarnLine | null =
    catalog.lines.find((line) => line.id === editingLineId) ?? catalog.lines[0] ?? null;

  const updateLine = (lineId: string, partial: Partial<YarnLine>): void => {
    onCatalogChange({
      ...catalog,
      lines: catalog.lines.map((line) => (line.id === lineId ? { ...line, ...partial } : line)),
    });
  };

  const updateShade = (lineId: string, shadeId: string, partial: Partial<YarnShade>): void => {
    onCatalogChange({
      lines: catalog.lines.map((line) =>
        line.id === lineId
          ? {
              ...line,
              shades: line.shades.map((shade) =>
                shade.id === shadeId ? { ...shade, ...partial } : shade,
              ),
            }
          : line,
      ),
    });
  };

  /** Глобальная цена: устанавливает базовую цену линейки всем её оттенкам. */
  const handleApplyBasePriceToAll = (): void => {
    if (!editingLine) return;
    const next = applyLineBasePrice(editingLine, editingLine.basePriceByn);
    updateLine(editingLine.id, { basePriceByn: next.basePriceByn, shades: next.shades });
    setCatalogStatus(
      `Цена ${next.basePriceByn.toFixed(2)} BYN применена к ${next.shades.length} оттенкам линейки «${next.name}».`,
    );
  };

  /** Доливает недостающие оттенки эталонного каталога Пехорки (271 цвет РБ). */
  const handleRefreshPekhorkaCatalog = (): void => {
    const result = mergeMissingShades(catalog, PEKHORKA_CATALOG);
    const total = result.catalog.lines.reduce((sum, line) => sum + line.shades.length, 0);
    if (result.added === 0) {
      setCatalogStatus(`Каталог Пехорки уже полный: ${total} оттенков, обновление не требуется.`);
      return;
    }
    onCatalogChange(result.catalog);
    setCatalogStatus(`Каталог обновлён: добавлено ${result.added} оттенков, всего ${total}.`);
  };

  const handleAddShade = (): void => {
    if (!editingLine) return;
    const shade: YarnShade = {
      id: uid(`shade-${editingLine.id}`),
      lineId: editingLine.id,
      number: '—',
      name: 'Новый оттенок',
      hex: '#808080',
      priceByn: editingLine.basePriceByn,
    };
    updateLine(editingLine.id, { shades: [...editingLine.shades, shade] });
  };

  const handleRemoveShade = (shadeId: string): void => {
    if (!editingLine || editingLine.shades.length <= 1) return;
    updateLine(editingLine.id, { shades: editingLine.shades.filter((shade) => shade.id !== shadeId) });
  };

  const handleAddLine = (): void => {
    const lineId = uid('line');
    const line: YarnLine = {
      id: lineId,
      name: 'Новая линейка',
      skeinWeightG: 100,
      skeinLengthM: 200,
      strandRange: '1–2',
      basePriceByn: 8,
      shades: [
        {
          id: uid(`shade-${lineId}`),
          lineId,
          number: '01',
          name: 'Белый',
          hex: '#ffffff',
          priceByn: 8,
        },
      ],
    };
    onCatalogChange({ ...catalog, lines: [...catalog.lines, line] });
    setEditingLineId(lineId);
    if (catalog.lines.length === 0) {
      patch({ selectedLineId: lineId });
    }
  };

  const handleRemoveLine = (lineId: string): void => {
    if (catalog.lines.length <= 1) return;
    const remaining = catalog.lines.filter((line) => line.id !== lineId);
    onCatalogChange({ ...catalog, lines: remaining });
    if (editingLineId === lineId) setEditingLineId(remaining[0]?.id ?? '');
    if (settings.selectedLineId === lineId) {
      patch({ selectedLineId: remaining[0]?.id ?? '' });
    }
  };

  const gramsPerM2 = computeYarnGramsPerM2(settings);

  /* ------------------------------------------------------------------ */
  /*  Импорт CSV                                                        */
  /* ------------------------------------------------------------------ */

  const handleCsvFile = (event: React.ChangeEvent<HTMLInputElement>): void => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    void readTextFile(file)
      .then((text) => {
        const rows = parsePekhorkaCsv(text, editingLine?.basePriceByn ?? 4.5);
        setCsvRows(rows);
        setCsvFileName(file.name);
        setImportStatus(
          rows.length > 0
            ? null
            : 'Не удалось распознать строки: проверьте колонки (Код; Название; HEX; Цена; …) и разделитель.',
        );
      })
      .catch(() => {
        setCsvRows(null);
        setImportStatus('Не удалось прочитать файл.');
      });
  };

  const handleApplyImport = (): void => {
    if (!csvRows || csvRows.length === 0) return;

    if (csvMode === 'create') {
      const meta: CsvLineMeta = {
        name: newLineName.trim() || 'Импорт из CSV',
        skeinWeightG: Math.max(1, newLineWeight),
        skeinLengthM: Math.max(1, newLineLength),
        strandRange: '1–2',
        basePriceByn: Math.max(0, newLinePrice),
      };
      const lineId = uid('line');
      const line = createLineFromCsv(lineId, meta, csvRows);
      onCatalogChange({ ...catalog, lines: [...catalog.lines, line] });
      setEditingLineId(lineId);
      setImportStatus(`Создана линейка «${line.name}»: оттенков — ${line.shades.length}.`);
      setCsvRows(null);
      return;
    }

    if (!editingLine) return;
    const next = applyCsvToLine(editingLine, csvRows, csvMode);
    onCatalogChange({
      ...catalog,
      lines: catalog.lines.map((line) => (line.id === next.id ? next : line)),
    });
    setImportStatus(
      `${csvMode === 'replace' ? 'Заменены' : 'Обновлены'} оттенки линейки «${next.name}»: всего — ${next.shades.length}.`,
    );
    setCsvRows(null);
  };

  /* ------------------------------------------------------------------ */
  /*  Экспорт линейки и полный бэкап                                    */
  /* ------------------------------------------------------------------ */

  const handleExportCsv = (): void => {
    if (!editingLine) return;
    downloadText(exportCatalogToCsv(editingLine), `line_${editingLine.id}.csv`, 'text/csv;charset=utf-8');
    setBackupStatus(`Линейка «${editingLine.name}» выгружена в CSV (${editingLine.shades.length} оттенков).`);
  };

  const handleBackupDownload = (): void => {
    void (async () => {
      try {
        const [projects, roomTemplates] = await Promise.all([loadAllProjects(), listRoomTemplates()]);
        const json = exportFullBackupJson({ settings, catalog, projects, roomTemplates });
        downloadText(
          json,
          `tuftlab_backup_${new Date().toISOString().slice(0, 10)}.json`,
          'application/json;charset=utf-8',
        );
        setBackupStatus(
          `Бэкап сохранён: линеек — ${catalog.lines.length}, проектов — ${projects.length}, шаблонов комнат — ${roomTemplates.length}.`,
        );
      } catch {
        setBackupStatus('Не удалось сформировать бэкап.');
      }
    })();
  };

  const handleRestoreFile = (event: React.ChangeEvent<HTMLInputElement>): void => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    void readTextFile(file)
      .then(async (text) => {
        const backup = parseFullBackupJson(text);
        if (!backup) {
          setBackupStatus('Файл не распознан как бэкап TuftLab (нет метки версии формата).');
          return;
        }
        if (backup.settings) onSettingsChange(backup.settings);
        if (backup.catalog && backup.catalog.lines.length > 0) onCatalogChange(backup.catalog);

        let restoredProjects = 0;
        for (const project of backup.projects) {
          if (await persistProject(project)) restoredProjects++;
        }
        let restoredRooms = 0;
        for (const template of backup.roomTemplates) {
          if (await persistRoomTemplate(template)) restoredRooms++;
        }
        setBackupStatus(
          `Восстановлено: настроек — ${backup.settings ? 1 : 0}, каталогов — ${backup.catalog ? 1 : 0}, проектов — ${restoredProjects}, шаблонов комнат — ${restoredRooms}.`,
        );
      })
      .catch(() => setBackupStatus('Не удалось прочитать файл бэкапа.'));
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      onMouseDown={onClose}
    >
      <div
        className="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-slate-700 bg-[#0e131a] shadow-2xl"
        onMouseDown={(event) => event.stopPropagation()}
      >
        {/* Шапка окна */}
        <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
          <h2 className="text-sm font-semibold text-slate-100">Настройки расчётов</h2>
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
        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-4">
          {/* -------- Вкладка 1: Пряжа и Пехорка -------- */}
          {tab === 'yarn' ? (
            <>
              <div className="space-y-3">
                <SectionTitle>Расчёт пряжи</SectionTitle>
                <label className="block">
                  <span className="mb-1 block text-xs text-slate-400">Линейка пряжи</span>
                  <select
                    className={INPUT_CLS}
                    value={settings.selectedLineId}
                    onChange={(event) => patch({ selectedLineId: event.target.value })}
                  >
                    {catalog.lines.map((line) => (
                      <option key={line.id} value={line.id}>
                        {line.name} ({line.skeinWeightG} г / {line.skeinLengthM} м)
                      </option>
                    ))}
                  </select>
                </label>

                <div className="grid grid-cols-2 gap-3">
                  <NumField
                    label="Число нитей в пистолете"
                    hint={`рекомендуется ${editingLine ? editingLine.strandRange : '—'}`}
                    value={settings.strands}
                    min={1}
                    max={8}
                    step={1}
                    onChange={(value) => patch({ strands: Math.round(Math.min(8, Math.max(1, value))) })}
                  />
                  <NumField
                    label="Высота ворса"
                    hint="мм"
                    value={settings.pileHeightMm}
                    min={2}
                    max={30}
                    step={1}
                    onChange={(value) =>
                      patch({ pileHeightMm: Math.min(30, Math.max(2, value)) })
                    }
                  />
                </div>

                <div>
                  <SectionTitle>Режим расчёта плотности</SectionTitle>
                  <ChoiceRow
                    value={settings.yarnDensityMode}
                    onChange={(key) => patch({ yarnDensityMode: key === 'manual' ? 'manual' : 'formula' })}
                    options={[
                      {
                        key: 'formula',
                        label: 'По формуле',
                        description: `1550 г/м² × (ворс / 12 мм) × коэффициент = ${gramsPerM2.toFixed(0)} г/м²`,
                      },
                      { key: 'manual', label: 'Ручной расход', description: 'Свой расход г/м²' },
                    ]}
                  />
                </div>

                {settings.yarnDensityMode === 'formula' ? (
                  <NumField
                    label="Корректирующий коэффициент"
                    hint={`фактически ${gramsPerM2.toFixed(0)} г/м²`}
                    value={settings.yarnDensityFactor}
                    min={0.5}
                    max={2}
                    step={0.05}
                    onChange={(value) =>
                      patch({ yarnDensityFactor: Math.min(2, Math.max(0.5, value)) })
                    }
                  />
                ) : (
                  <NumField
                    label="Расход пряжи"
                    hint="г/м² (при 12 мм ворса обычно 1400–1700)"
                    value={settings.yarnGramsPerM2}
                    min={0}
                    max={5000}
                    step={10}
                    onChange={(value) => patch({ yarnGramsPerM2: Math.max(0, value) })}
                  />
                )}

                <NumField
                  label="Запас пряжи на концы/обрезку/стрижку"
                  hint="%"
                  value={settings.yarnWastePercent}
                  min={0}
                  max={100}
                  step={1}
                  onChange={(value) => patch({ yarnWastePercent: Math.min(100, Math.max(0, value)) })}
                />

                <div>
                  <SectionTitle>Списание в себестоимость</SectionTitle>
                  <ChoiceRow
                    value={settings.yarnWriteoffMode}
                    onChange={(key) => patch({ yarnWriteoffMode: key === 'skeins' ? 'skeins' : 'grams' })}
                    options={[
                      { key: 'grams', label: 'По граммам', description: 'Точный расход, дробные мотки' },
                      { key: 'skeins', label: 'По целым моткам', description: 'Закупка только целых мотков' },
                    ]}
                  />
                </div>
              </div>

              {/* Каталог Пехорки */}
              <div className="border-t border-slate-800 pt-4">
                <div className="mb-2 flex items-center justify-between gap-2">
                  <SectionTitle>Каталог пряжи (редактируемый)</SectionTitle>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-800/60 px-2 py-1 text-[11px] text-slate-300 transition-colors hover:border-indigo-500/60 hover:text-indigo-300"
                      onClick={handleRefreshPekhorkaCatalog}
                      title="Долить недостающие оттенки эталонного каталога, не трогая ваши правки"
                    >
                      <Database className="h-3 w-3" />
                      Обновить каталог Пехорки (271 цвет РБ)
                    </button>
                    <button
                      type="button"
                      className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-800/60 px-2 py-1 text-[11px] text-slate-300 transition-colors hover:border-slate-600 hover:text-slate-100"
                      onClick={handleAddLine}
                    >
                      <Plus className="h-3 w-3" />
                      Линейка
                    </button>
                  </div>
                </div>

                {catalogStatus ? (
                  <p className="mb-2 rounded-md border border-slate-800 bg-[#0b1119] px-2 py-1.5 text-[11px] text-slate-400">
                    {catalogStatus}
                  </p>
                ) : null}

                <div className="mb-3 flex items-center gap-2">
                  <select
                    className={`${INPUT_CLS} flex-1`}
                    value={editingLine ? editingLine.id : ''}
                    onChange={(event) => setEditingLineId(event.target.value)}
                  >
                    {catalog.lines.map((line) => (
                      <option key={line.id} value={line.id}>
                        {line.name}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="rounded-md border border-slate-700 bg-slate-800/60 p-1.5 text-slate-400 transition-colors hover:border-rose-500/60 hover:text-rose-300 disabled:opacity-40"
                    onClick={() => editingLine && handleRemoveLine(editingLine.id)}
                    disabled={catalog.lines.length <= 1}
                    title="Удалить линейку"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>

                {editingLine ? (
                  <div className="space-y-3">
                    <div className="grid grid-cols-2 gap-3">
                      <label className="block">
                        <span className="mb-1 block text-xs text-slate-400">Название линейки</span>
                        <input
                          className={INPUT_CLS}
                          value={editingLine.name}
                          onChange={(event) => updateLine(editingLine.id, { name: event.target.value })}
                        />
                      </label>
                      <label className="block">
                        <span className="mb-1 block text-xs text-slate-400">Сложение (рекомендация)</span>
                        <input
                          className={INPUT_CLS}
                          value={editingLine.strandRange}
                          onChange={(event) =>
                            updateLine(editingLine.id, { strandRange: event.target.value })
                          }
                        />
                      </label>
                    </div>

                    <div className="grid grid-cols-3 gap-3">
                      <NumField
                        label="Вес мотка"
                        hint="г"
                        value={editingLine.skeinWeightG}
                        min={1}
                        max={2000}
                        step={1}
                        onChange={(value) =>
                          updateLine(editingLine.id, { skeinWeightG: Math.max(1, value) })
                        }
                      />
                      <NumField
                        label="Длина мотка"
                        hint="м"
                        value={editingLine.skeinLengthM}
                        min={1}
                        max={10000}
                        step={10}
                        onChange={(value) =>
                          updateLine(editingLine.id, { skeinLengthM: Math.max(1, value) })
                        }
                      />
                      <NumField
                        label="Базовая цена"
                        hint="BYN/мот"
                        value={editingLine.basePriceByn}
                        min={0}
                        max={10000}
                        step={0.1}
                        onChange={(value) =>
                          updateLine(editingLine.id, { basePriceByn: Math.max(0, value) })
                        }
                      />
                    </div>

                    <button
                      type="button"
                      className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-800/60 px-2 py-1 text-[11px] text-slate-300 transition-colors hover:border-indigo-500/60 hover:text-indigo-300"
                      onClick={handleApplyBasePriceToAll}
                      title="Установить текущую базовую цену всем оттенкам этой линейки"
                    >
                      <Coins className="h-3 w-3" />
                      Применить ко всем оттенкам
                    </button>

                    <div className="flex items-center justify-between">
                      <span className="text-[11px] text-slate-500">
                        Оттенков: {editingLine.shades.length}
                      </span>
                      <button
                        type="button"
                        className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-800/60 px-2 py-1 text-[11px] text-slate-300 transition-colors hover:border-slate-600 hover:text-slate-100"
                        onClick={handleAddShade}
                      >
                        <Plus className="h-3 w-3" />
                        Оттенок
                      </button>
                    </div>

                    <div className="space-y-1.5">
                      {editingLine.shades.map((shade) => (
                        <div key={shade.id} className="rounded-md border border-slate-800 bg-[#0b1119] px-2 py-1.5">
                          <div className="flex items-center gap-1.5">
                            <input
                              className={`${SMALL_INPUT_CLS} w-14 shrink-0`}
                              value={shade.number}
                              placeholder="№"
                              title="Заводской номер"
                              onChange={(event) =>
                                updateShade(editingLine.id, shade.id, { number: event.target.value })
                              }
                            />
                            <input
                              className={`${SMALL_INPUT_CLS} flex-1`}
                              value={shade.name}
                              placeholder="Название оттенка"
                              onChange={(event) =>
                                updateShade(editingLine.id, shade.id, { name: event.target.value })
                              }
                            />
                            <input
                              type="color"
                              className="h-7 w-8 shrink-0 cursor-pointer rounded border border-slate-700 bg-slate-800 p-0.5"
                              value={normalizeHex(shade.hex)}
                              title="HEX-код оттенка"
                              onChange={(event) =>
                                updateShade(editingLine.id, shade.id, { hex: event.target.value })
                              }
                            />
                            <input
                              type="number"
                              className={`${SMALL_INPUT_CLS} w-16 shrink-0`}
                              value={shade.priceByn}
                              min={0}
                              step={0.1}
                              title="Цена мотка, BYN"
                              onChange={(event) => {
                                if (event.target.value === '') return;
                                const price = Number(event.target.value);
                                if (Number.isFinite(price) && price >= 0) {
                                  updateShade(editingLine.id, shade.id, { priceByn: price });
                                }
                              }}
                            />
                            <button
                              type="button"
                              className="shrink-0 rounded p-1 text-slate-600 transition-colors hover:text-rose-300 disabled:opacity-30"
                              onClick={() => handleRemoveShade(shade.id)}
                              disabled={editingLine.shades.length <= 1}
                              title="Удалить оттенок"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          </div>
                          {shade.group || shade.buyUrl || shade.otherShops ? (
                            <div className="mt-1 truncate text-[10px] leading-tight text-slate-600" title={buildShadeHint(shade)}>
                              {buildShadeHint(shade)}
                            </div>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  </div>
                ) : (
                  <p className="text-[11px] text-slate-600">Каталог пуст — добавьте линейку.</p>
                )}
              </div>
            </>
          ) : null}

          {/* -------- Вкладка 2: Ткань, клей и работа -------- */}
          {tab === 'materials' ? (
            <>
              <div className="space-y-3">
                <SectionTitle>Первичная тафтинговая ткань</SectionTitle>
                <div className="grid grid-cols-2 gap-3">
                  <NumField
                    label="Цена ткани"
                    hint="BYN/м²"
                    value={settings.fabricPricePerM2}
                    min={0}
                    max={10000}
                    step={0.5}
                    onChange={(value) => patch({ fabricPricePerM2: Math.max(0, value) })}
                  />
                  <NumField
                    label="Припуск на раму с каждой стороны"
                    hint="см"
                    value={settings.fabricFrameAllowanceCm}
                    min={0}
                    max={50}
                    step={1}
                    onChange={(value) =>
                      patch({
                        fabricFrameAllowanceCm: Math.min(50, Math.max(0, value)),
                      })
                    }
                  />
                </div>
                <p className="text-[10px] leading-relaxed text-slate-600">
                  Ткань считается по прямоугольнику (ширина + 2×припуск) × (высота + 2×припуск),
                  потому что ковёр крепится на раме с запасом по периметру.
                </p>
              </div>

              <div className="space-y-3 border-t border-slate-800 pt-4">
                <SectionTitle>Вторичная подложка</SectionTitle>
                <NumField
                  label="Цена подложки"
                  hint="BYN/м²"
                  value={settings.backingPricePerM2}
                  min={0}
                  max={10000}
                  step={0.5}
                  onChange={(value) => patch({ backingPricePerM2: Math.max(0, value) })}
                />
                <p className="text-[10px] leading-relaxed text-slate-600">
                  Площадь подложки — габарит ковра с тем же припуском, что и у первичной ткани.
                </p>
              </div>

              <div className="space-y-3 border-t border-slate-800 pt-4">
                <SectionTitle>Клей (латексный / ПВА)</SectionTitle>
                <ChoiceRow
                  value={settings.glueMode}
                  onChange={(key) => patch({ glueMode: key === 'weight' ? 'weight' : 'area' })}
                  options={[
                    { key: 'area', label: 'По площади', description: 'Цена за м²' },
                    { key: 'weight', label: 'По расходу', description: 'кг/м² × цена за кг' },
                  ]}
                />
                {settings.glueMode === 'area' ? (
                  <NumField
                    label="Цена клея"
                    hint="BYN/м²"
                    value={settings.gluePricePerM2}
                    min={0}
                    max={10000}
                    step={0.1}
                    onChange={(value) => patch({ gluePricePerM2: Math.max(0, value) })}
                  />
                ) : (
                  <div className="grid grid-cols-2 gap-3">
                    <NumField
                      label="Расход клея"
                      hint="кг/м²"
                      value={settings.glueConsumptionKgPerM2}
                      min={0}
                      max={10}
                      step={0.05}
                      onChange={(value) =>
                        patch({ glueConsumptionKgPerM2: Math.max(0, value) })
                      }
                    />
                    <NumField
                      label="Цена клея"
                      hint="BYN/кг"
                      value={settings.gluePricePerKg}
                      min={0}
                      max={10000}
                      step={0.5}
                      onChange={(value) => patch({ gluePricePerKg: Math.max(0, value) })}
                    />
                  </div>
                )}
                <NumField
                  label="Прочие расходники / окантовка"
                  hint="BYN за проект"
                  value={settings.miscCost}
                  min={0}
                  max={100000}
                  step={1}
                  onChange={(value) => patch({ miscCost: Math.max(0, value) })}
                />
              </div>

              <div className="space-y-3 border-t border-slate-800 pt-4">
                <SectionTitle>Труд и наценка</SectionTitle>
                <div className="grid grid-cols-2 gap-3">
                  <NumField
                    label="Набивка и контуринг"
                    hint="часов на м²"
                    value={settings.laborHoursPerM2}
                    min={0}
                    max={100}
                    step={0.1}
                    onChange={(value) => patch({ laborHoursPerM2: Math.max(0, value) })}
                  />
                  <NumField
                    label="Проклейка/стрижка/финиш"
                    hint="фикс., часов"
                    value={settings.laborFixedHours}
                    min={0}
                    max={500}
                    step={0.5}
                    onChange={(value) => patch({ laborFixedHours: Math.max(0, value) })}
                  />
                  <NumField
                    label="Ставка мастера"
                    hint="BYN/час"
                    value={settings.hourlyRate}
                    min={0}
                    max={100000}
                    step={1}
                    onChange={(value) => patch({ hourlyRate: Math.max(0, value) })}
                  />
                  <NumField
                    label="Наценка / маржа"
                    hint="%"
                    value={settings.markupPercent}
                    min={0}
                    max={500}
                    step={1}
                    onChange={(value) => patch({ markupPercent: Math.min(500, Math.max(0, value)) })}
                  />
                </div>
                <p className="text-[10px] leading-relaxed text-slate-600">
                  Часы набивки умножаются на коэффициент сложности эскиза (1.0–2.4), фиксированные
                  часы — нет. Итоговая цена = (материалы + работа) × (1 + наценка).
                </p>
              </div>
            </>
          ) : null}

          {/* -------- Вкладка 3: Валюта и курсы -------- */}
          {tab === 'currency' ? (
            <>
              <div className="space-y-3">
                <SectionTitle>Валюта отображения</SectionTitle>
                <div className="flex gap-1.5">
                  {CURRENCY_CODES.map((code) => {
                    const active = settings.currency === code;
                    return (
                      <button
                        key={code}
                        type="button"
                        className={`flex-1 rounded-md border px-3 py-2 text-xs font-semibold transition-colors ${
                          active
                            ? 'border-indigo-500/60 bg-indigo-500/15 text-indigo-200'
                            : 'border-slate-700 bg-slate-800/40 text-slate-400 hover:border-slate-600'
                        }`}
                        onClick={() => patch({ currency: code })}
                      >
                        {code}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-3 border-t border-slate-800 pt-4">
                <SectionTitle>Курсы пересчёта относительно BYN</SectionTitle>
                <div className="grid grid-cols-2 gap-3">
                  <label className="block">
                    <span className="mb-1 block text-xs text-slate-400">1 USD = ? BYN</span>
                    <input
                      type="number"
                      className={INPUT_CLS}
                      value={settings.exchangeRates.USD}
                      min={0.01}
                      step={0.01}
                      onChange={(event) => {
                        if (event.target.value === '') return;
                        const value = Number(event.target.value);
                        if (Number.isFinite(value) && value > 0) {
                          patch({
                            exchangeRates: { ...settings.exchangeRates, USD: value },
                          });
                        }
                      }}
                    />
                  </label>
                  <label className="block">
                    <span className="mb-1 block text-xs text-slate-400">
                      1 RUB = ? BYN ({Math.round(settings.exchangeRates.RUB * 100)} RUB ={' '}
                      {(settings.exchangeRates.RUB * 100).toFixed(2)} BYN)
                    </span>
                    <input
                      type="number"
                      className={INPUT_CLS}
                      value={settings.exchangeRates.RUB}
                      min={0.001}
                      step={0.0005}
                      onChange={(event) => {
                        if (event.target.value === '') return;
                        const value = Number(event.target.value);
                        if (Number.isFinite(value) && value > 0) {
                          patch({
                            exchangeRates: { ...settings.exchangeRates, RUB: value },
                          });
                        }
                      }}
                    />
                  </label>
                </div>

                <label className="block">
                  <span className="mb-1 block text-xs text-slate-400">1 BYN = ? BYN (основная)</span>
                  <input type="number" className={INPUT_CLS} value={1} disabled readOnly />
                </label>

                <p className="text-[10px] leading-relaxed text-slate-600">
                  Курсы хранятся как количество BYN за 1 единицу валюты: сумма в BYN ÷ курс = сумма
                  в выбранной валюте. Все цены в настройках всегда вводятся в BYN, пересчёт в RUB
                  и USD происходит только при отображении.
                </p>
              </div>
            </>
          ) : null}

          {/* -------- Вкладка 4: Импорт / Экспорт БД -------- */}
          {tab === 'db' ? (
            <>
              <div className="space-y-3">
                <SectionTitle>Импорт CSV (оттенки пряжи)</SectionTitle>
                <p className="text-[10px] leading-relaxed text-slate-600">
                  Колонки: Код; Название цвета; HEX; Цена; Группа оттенка; Где купить в Беларуси;
                  Другие магазины РБ. Разделители «,», «;» и табуляция, кавычки поддерживаются,
                  цена «4,5» и пустая цена тоже. Однозначный код «1» дополняется до «01».
                </p>

                <input
                  ref={csvFileRef}
                  type="file"
                  accept=".csv,.tsv,.txt,text/csv,text/plain"
                  className="hidden"
                  onChange={handleCsvFile}
                />
                <button
                  type="button"
                  className="inline-flex items-center gap-2 rounded-md border border-slate-700 bg-slate-800/60 px-3 py-2 text-xs text-slate-300 transition-colors hover:border-slate-600 hover:text-slate-100"
                  onClick={() => csvFileRef.current?.click()}
                >
                  <Upload className="h-3.5 w-3.5" />
                  Импорт CSV
                </button>

                {csvRows !== null ? (
                  <div className="space-y-2.5 rounded-lg border border-slate-800 bg-[#0b1119] p-3">
                    <div className="text-xs text-slate-300">
                      Распознано оттенков: <b className="text-indigo-300">{csvRows.length}</b>
                      {csvFileName ? <span className="text-slate-500"> · {csvFileName}</span> : null}
                    </div>

                    <div className="space-y-1.5">
                      {CSV_MODES.map((mode) => (
                        <button
                          key={mode.key}
                          type="button"
                          className={`w-full rounded-md border px-2.5 py-2 text-left transition-colors ${
                            csvMode === mode.key
                              ? 'border-indigo-500/60 bg-indigo-500/15'
                              : 'border-slate-700 bg-slate-800/40 hover:border-slate-600'
                          }`}
                          onClick={() => setCsvMode(mode.key)}
                        >
                          <span
                            className={`block text-xs ${csvMode === mode.key ? 'text-indigo-200' : 'text-slate-300'}`}
                          >
                            {mode.label}
                          </span>
                          <span className="mt-0.5 block text-[10px] leading-tight text-slate-600">
                            {mode.description}
                          </span>
                        </button>
                      ))}
                    </div>

                    {csvMode === 'create' ? (
                      <div className="grid grid-cols-2 gap-2">
                        <label className="col-span-2 block">
                          <span className="mb-1 block text-[11px] text-slate-400">Название линейки</span>
                          <input
                            className={SMALL_INPUT_CLS}
                            value={newLineName}
                            onChange={(event) => setNewLineName(event.target.value)}
                          />
                        </label>
                        <label className="block">
                          <span className="mb-1 block text-[11px] text-slate-400">Вес мотка, г</span>
                          <input
                            type="number"
                            min={1}
                            className={SMALL_INPUT_CLS}
                            value={newLineWeight}
                            onChange={(event) => setNewLineWeight(Number(event.target.value) || 1)}
                          />
                        </label>
                        <label className="block">
                          <span className="mb-1 block text-[11px] text-slate-400">Длина мотка, м</span>
                          <input
                            type="number"
                            min={1}
                            className={SMALL_INPUT_CLS}
                            value={newLineLength}
                            onChange={(event) => setNewLineLength(Number(event.target.value) || 1)}
                          />
                        </label>
                        <label className="block">
                          <span className="mb-1 block text-[11px] text-slate-400">Цена, BYN</span>
                          <input
                            type="number"
                            min={0}
                            step={0.1}
                            className={SMALL_INPUT_CLS}
                            value={newLinePrice}
                            onChange={(event) => setNewLinePrice(Number(event.target.value) || 0)}
                          />
                        </label>
                        <div className="flex items-end text-[10px] text-slate-600">
                          Сложение: 1–2
                        </div>
                      </div>
                    ) : (
                      <div className="text-[11px] text-slate-500">
                        Целевая линейка: {editingLine ? editingLine.name : '—'}
                      </div>
                    )}

                    <button
                      type="button"
                      className="w-full rounded-md bg-indigo-500 px-3 py-2 text-xs font-medium text-white transition-colors hover:bg-indigo-400 disabled:opacity-50"
                      disabled={csvRows.length === 0 || (csvMode !== 'create' && !editingLine)}
                      onClick={handleApplyImport}
                    >
                      Применить импорт
                    </button>
                  </div>
                ) : null}

                {importStatus ? (
                  <div className="rounded-md border border-slate-800 bg-slate-900/60 px-3 py-2 text-[11px] text-slate-400">
                    {importStatus}
                  </div>
                ) : null}
              </div>

              <div className="space-y-3 border-t border-slate-800 pt-4">
                <SectionTitle>Экспорт и полный бэкап</SectionTitle>
                <div className="space-y-2">
                  <button
                    type="button"
                    className="inline-flex w-full items-center gap-2 rounded-md border border-slate-700 bg-slate-800/60 px-3 py-2 text-xs text-slate-300 transition-colors hover:border-slate-600 hover:text-slate-100 disabled:opacity-50"
                    disabled={!editingLine}
                    onClick={handleExportCsv}
                  >
                    <Download className="h-3.5 w-3.5" />
                    Экспорт линейки в CSV{editingLine ? ` (${editingLine.name})` : ''}
                  </button>

                  <button
                    type="button"
                    className="inline-flex w-full items-center gap-2 rounded-md border border-slate-700 bg-slate-800/60 px-3 py-2 text-xs text-slate-300 transition-colors hover:border-slate-600 hover:text-slate-100"
                    onClick={handleBackupDownload}
                  >
                    <Database className="h-3.5 w-3.5" />
                    Скачать полный бэкап (.json)
                  </button>

                  <input
                    ref={backupFileRef}
                    type="file"
                    accept=".json,application/json"
                    className="hidden"
                    onChange={handleRestoreFile}
                  />
                  <button
                    type="button"
                    className="inline-flex w-full items-center gap-2 rounded-md border border-slate-700 bg-slate-800/60 px-3 py-2 text-xs text-slate-300 transition-colors hover:border-rose-500/50 hover:text-rose-200"
                    onClick={() => backupFileRef.current?.click()}
                  >
                    <Upload className="h-3.5 w-3.5" />
                    Восстановить из бэкапа (.json)
                  </button>
                </div>

                <p className="text-[10px] leading-relaxed text-slate-600">
                  В бэкап входят настройки, каталог пряжи, все проекты и фото-шаблоны комнат.
                  Восстановление перезаписывает текущие настройки и каталог.
                </p>

                {backupStatus ? (
                  <div className="rounded-md border border-slate-800 bg-slate-900/60 px-3 py-2 text-[11px] text-slate-400">
                    {backupStatus}
                  </div>
                ) : null}
              </div>
            </>
          ) : null}
        </div>

        {/* Подвал */}
        <div className="flex justify-end border-t border-slate-800 px-4 py-3">
          <button
            type="button"
            className="rounded-md bg-indigo-500 px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-indigo-400"
            onClick={onClose}
          >
            Готово
          </button>
        </div>
      </div>
    </div>
  );
}
