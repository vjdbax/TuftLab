# TASK 011 — Фильтрация коротких границ contourDoc и унификация очистки

Дата: 21.12.2026.
База: `feature/vectorization-thin-bridge-optimization`, commit `050fdce3f602fa1bff3651cd9450ad5ccccf87d9`.
Ветка: `feature/vectorization-contour-short-filter`.

Задача: убрать короткие шумовые границы `contourVectorDoc` до Bezier fitting и
упорядочить/унифицировать очистку labels двух документов, не меняя `vectorDoc`,
палитру, quantization, preprocessing, `thinDetails.ts` и алгоритмы/допуски
Bezier fitting.

---

## 1. Предварительный анализ

### 1.1 Как устроен contourDoc

`buildSingleLineBezierContours` (`src/engine/vektorBridge.ts`):

1. копия `quantized.labels` + маскирование фона квантования (outerBackgroundMask /
   backgroundClusterIndex) + `rugMask` (обратный маппинг prep → рабочий растр);
2. `dissolveSmallLabelComponents(minIslandPixels = max(2, floor(detailThreshold × 1.0 × scaleFactor²)), guard)`;
3. `suppressAntialiasFringe(...)` — поглощение 1–2 px антиалиасинговых кайм (только contourDoc);
4. построение графа общих границ (правая/нижняя граница каждого пикселя — ребро A|B ровно один раз);
5. разрежение графа: открытые цепи между узлами (степень ≠ 2) и замкнутые петли;
6. **сжатие коллинеарных + Bezier fitting каждой цепи** (без фильтра размера);
7. сборка `VectorDocument` (слой на кластер, путь на цепь).

### 1.2 Единицы измерения и `scaleFactor`

- Координаты сырых цепочек (`BoundaryChain.points`, `RawBoundaryChain.points`) —
  **в prep-пикселях**: `gridW × gridH = traceWidth × scaleFactor × traceHeight × scaleFactor`
  (grid = `quantized.width/height` = prep-растр).
- Диагностика (`contourLengthPx`, `shortContourCount`) и цели TASK 009 («короче
  4 px») измеряются в **рабочих (source) пикселях** — `contourVectorDoc`
  переводится в рабочий растр в `toWorkingRasterDocument` (масштаб
  `sourceWidth / gridW`, `sourceHeight / gridH`).
- Поэтому фильтр считает длины/площади в рабочих px:
  `prep-длина × (sourceWidth / gridW)` по X и `× (sourceHeight / gridH)` по Y.
  Множитель `sourceWidth / gridW = (sourceWidth / traceWidth) / scaleFactor`
  учитывает и `scaleFactor` (ss=1/2/4), и downsample; `scaleFactor` отдельно
  нигде не «зашит».

### 1.3 Что составляло короткий хвост (probe на 4 реальных PNG TASK 009)

| Кейс | Всего цепочек | open | closed | open <4 px | closed <4 px | open ≥4 px | closed ≥4 px |
|---|---:|---:|---:|---:|---:|---:|---:|
| smile | 1 100 | 1 077 | 23 | 781 | 7 | 296 | 16 |
| faces | 5 904 | 5 816 | 88 | 2 830 | 12 | 2 986 | 76 |
| rug | 21 174 | 19 819 | 1 355 | 12 891 | 129 | 6 928 | 1 226 |
| graffiti | 745 | 673 | 72 | 247 | 14 | 426 | 58 |

Наблюдения:

- 91–98 % цепочек — **открытые**; замкнутые петли редки (23–1 355).
- Основная масса — короткие открытые фрагменты (0–4 px: 40–72 %): разрывы
  границ в узлах (степень 3/4), шумовые зубцы, антиалиасинговые фрагменты,
  фрагменты вокруг мелких компонент; у `rug` — текстура ворса.
- Короткие замкнутые петли (< 4 px) — почти все 1×1 prep-px островки/дырки
  (площадь 0.25–0.82 рабочих px²); петли 4–8 px — 2×2 prep-px (площадь
  1.2–3.7 px²).
- Простой порог 4 px оставляет 28–52 % цепочек (`smile` 312, `faces` 3 062,
  `rug` 8 154, `graffiti` 484) и не достигает целей `rug ≤ 2000` /
  `faces ≤ 1500` — нужен больший порог и/или отдельные правила для open/closed.

### 1.4 Очистка vectorDoc vs contourDoc (что общего и что различается)

| Шаг | vectorDoc (`trace.ts`) | contourDoc (`vektorBridge.ts`) |
|---|---|---|
| Копия labels + маскирование фона квантования | да | да (было продублировано — унифицировано) |
| rugMask | через alpha на входе (labels уже −1) | обратный маппинг prep→working по rugMask |
| thin-detail pass | да (до dissolve) | нет (по дизайну: штрихи — отдельные open-paths vectorDoc) |
| guard мелких островков | `{palette: hexToRgb[], highDetailMask}` при `preserveSmallDetails !== false` | то же (было продублировано — унифицировано) |
| dissolve `minIslandPixels` | `max(2/3, floor(detailThreshold × 0.35|0.65 × areaScale))` (poly/auto) | `max(2, floor(detailThreshold × 1.0 × areaScale))` |
| `suppressAntialiasFringe` | нет | да (1–2 px каймы) |

Различия порогов dissolve и `suppressAntialiasFringe` — осознанные
(контурный граф не имеет слоевых заливок и thin-штрихов и чистится
консервативнее); в TASK 011 они **не менялись**, только вынесены в общие
именованные шаги (см. §3).

---

## 2. Фильтр коротких границ

### 2.1 Модуль и API

Новый чистый модуль `src/engine/vektor/contourChainFilter.ts` (без зависимостей
от пайплайна, только типы):

```ts
export interface BoundaryChainLike { points: readonly Point2D[]; closed: boolean; }

export interface BoundaryChainFilterOptions {
  minOpenLengthWorkingPx: number;
  minClosedPerimeterWorkingPx: number;
  minClosedAreaWorkingPx2: number;
  workingPxPerCoordX: number; // prep-px → working px (по X)
  workingPxPerCoordY: number; // prep-px → working px (по Y)
}

export function filterShortBoundaryChains<T extends BoundaryChainLike>(
  chains: readonly T[],
  options: BoundaryChainFilterOptions
): T[];
```

Свойства:

- возвращает **новый массив с теми же объектами** цепочек: координаты,
  геометрия и порядок сохранённых цепочек не меняются;
- длина open-цепочки — сумма длин рёбер (в рабочих px); длина closed-петли —
  периметр с замыкающим ребром; площадь closed-петли — формула шнурования в
  рабочих px² (0 при < 3 точек);
- `NaN`/`Infinity` в координатах или не-числовая длина → цепочка **сохраняется**
  (консервативно: фильтр не должен молча терять геометрию при повреждённых
  данных); нечисловые/неположительные опции трактуются как «без фильтра»
  (порог 0) / единичный масштаб — без NaN в сравнениях;
- детерминированность: чистые вычисления, без состояния, порядок обхода
  входного массива.

### 2.2 Правила и пороги

Константы в `contourChainFilter.ts`:

| Константа | Значение | Смысл |
|---|---:|---|
| `CONTOUR_MIN_OPEN_LENGTH_WORKING_PX` | 14 рабочих px | минимальная длина открытой цепочки |
| `CONTOUR_MIN_CLOSED_PERIMETER_WORKING_PX` | 8 рабочих px | минимальный периметр замкнутой петли |
| `CONTOUR_MIN_CLOSED_AREA_WORKING_PX2` | 4 рабочих px² | защита компактных маленьких петель |
| `CONTOUR_FILTER_MIN_WORKING_DIM` | 64 рабочих px | минимум по стороне растра: на миниатюрах фильтр не применяется |

Правило:

- **open**: сохраняется, если длина ≥ 14 рабочих px;
- **closed**: сохраняется, если периметр ≥ 8 рабочих px **или** площадь ≥ 4
  рабочих px² (защита маленьких компактных объектов, у которых периметр мал);
- миниатюры (< 64 px по меньшей стороне рабочего растра): фильтр отключён —
  иначе порог 14 px удалил бы все контуры целиком (например, существующий
  тест `runVektorTrace` на 8×8: границы полос длиной 8 px).

Обоснование порогов (данные probe, рабочие px):

| Порог open | rug (open+closed) | faces | smile | graffiti |
|---:|---:|---:|---:|---:|
| 4 px | 6 928 + 1 226 = 8 154 | 3 062 | 312 | 484 |
| 10 px | 2 246 + 364 = 2 610 | 1 404 | 127 | 291 |
| 12 px | 1 745 + 324 = 2 069 | 1 150 | 111 | 264 |
| **14 px** | **1 409 + 507 = 1 916** | **985 + 66 = 1 051** | **90 + 14 = 104** | **211 + 46 = 257** |
| 16 px | 1 151 + 214 = 1 365 | 865 | 88 | 232 |

- 14 px — минимальный целый порог открытых цепочек, при котором `rug`
  укладывается в цель ≤ 2 000 при сохранении замкнутых петель (порог closed 8 px
  / площадь 4 px²): `rug` 1 916, `faces` 1 051, `smile` 104.
- 8 px для closed ≈ объект от 2×2 рабочих px; площадь 4 px² — защита
  компактных петель с периметром ниже порога (в чистых данных на реальных
  изображениях площадь < 4 у петель с периметром < 8 не встречается, но правило
  покрыто тестами и защищает от потери маленьких объектов в общем случае).
- Визуальная проверка (рендер kept/dropped на 4 реальных PNG): при 14/8/4
  сохраняются силуэты и основные контуры (`smile` — 78 % суммарной длины
  границ, `faces` — 73 %, `rug` — 53 % при 52 % текстуры/шума, `graffiti` — 95 %);
  удаляются короткие фрагменты вдоль краёв, текстуры и мелких шумовых деталей.

### 2.3 Интеграция

В `buildSingleLineBezierContours` фильтр вызывается **после извлечения цепочек
графа и до `bezierFit`**:

```ts
const workingW = sourceWidth > 0 ? sourceWidth : gridW;
const workingH = sourceHeight > 0 ? sourceHeight : gridH;
const workingPxPerCoordX = gridW > 0 ? workingW / gridW : 1;
const workingPxPerCoordY = gridH > 0 ? workingH / gridH : 1;
const filteredChains =
  Math.min(workingW, workingH) < CONTOUR_FILTER_MIN_WORKING_DIM
    ? chains
    : filterShortBoundaryChains(chains, { ... });
```

- fit-цикл идёт по `filteredChains`; `contourDoc` и производные `contours` /
  `contourPolylineCount` отражают отфильтрованный набор;
- `diagnostics.recordRawChains(chains)` остаётся **до фильтра**: диагностические
  `details.rawBoundaryChains/Points` и `rawContours.png` по-прежнему показывают
  сырые цепочки графа (сопоставимость с отчётами TASK 008–010; эффект фильтра
  виден по `contourDoc.subpathCount`, `shortContourCount`, `bezierFit`);
- векторный документ `vectorDoc` не затрагивается.

---

## 3. Унификация очистки

Вынесены общие шаги в `src/engine/vektor/trace.ts` (используются обоими
документами):

| Функция | Назначение |
|---|---|
| `maskBackgroundLabels(sourceLabels, outerBackgroundMask, backgroundClusterIndex)` | копия labels с маскированием фона квантования в −1 (было продублировано в `traceQuantizedToDocument` и `buildSingleLineBezierContours`) |
| `createSmallIslandGuard(paletteHex, highDetailMask, preserveSmallDetails)` | единое создание `SmallIslandGuard` (palette RGB + mask; `preserveSmallDetails === false` → null) |
| `resolveMinIslandPixels(detailThreshold, areaScale, factor, minPixels)` | единая формула `max(minPixels, floor(detailThreshold·factor·areaScale))` с явными коэффициентами документа |

В `traceQuantizedToDocument` (vectorDoc):
`maskBackgroundLabels(...)`, `createSmallIslandGuard(palette, highDetailMask, settings.preserveSmallDetails !== false)`,
`resolveMinIslandPixels(dt, areaScale, 0.35|0.65, 2|3)`.

В `buildSingleLineBezierContours` (contourDoc):
`maskBackgroundLabels(...)` + rugMask-маппинг, `createSmallIslandGuard(quantized.palette, highDetailMask, settings.preserveSmallDetails !== false)`,
`resolveMinIslandPixels(dt ?? 12, areaScale, 1.0, 2)`; далее специфика
contourDoc — `suppressAntialiasFringe`.

Порядок операций в contourDoc теперь явно прокомментирован: общий шаг
(маскирование фона, dissolve с guard и порогом) → специфика contourDoc (rugMask
маппинг, `suppressAntialiasFringe`) → граф → фильтр коротких цепочек → Bezier
fitting. В vectorDoc: маскирование → thin-detail pass (специфика) → dissolve.

**Что не менялось:** пороги dissolve обоих документов, `suppressAntialiasFringe`
и его параметры, thin-detail pass, `preserveSmallDetails`, палитра,
quantization, `colorMap`, допуски/алгоритмы Bezier fitting, топология
`vectorDoc`. Подтверждение — побайтовое совпадение всех 96 захваченных PNG
(включая `bezier.png`, `layerComposition.png`, `thinDetails.png`,
`rawContours.png`) и отсутствие изменений `vectorDoc` в отчётах (см. §5).

Известное оставшееся различие (не устранялось, т.к. изменило бы семантику
vectorDoc/contourDoc): разные пороги dissolve (0.65/0.35 vs 1.0), fringe только
в contourDoc, thin-detail pass только в vectorDoc. Это зафиксировано в §1.4 как
осознанное разделение; будущая унификация порогов — отдельная задача с A/B.

---

## 4. Тесты

`src/engine/vektor/contourChainFilter.test.ts` — 13 тестов (12 обязательных
сценариев + дополнительный):

1. короткая открытая цепочка отбрасывается;
2. длинная открытая сохраняется (тот же объект);
3. короткая замкнутая петля отбрасывается (1×1 квадрат, узкий треугольник);
4. значимая маленькая замкнутая петля сохраняется (2×2 и 3×3 квадраты;
   восьмиугольник r=1.2 с периметром ≈7.35 < 8 и площадью ≈4.07 ≥ 4 — защита
   по площади; явная проверка area-only порогов);
5. цепочка ровно на пороге (open 14; closed perimeter 8; closed area 4)
   сохраняется (`>=`);
6. непосредственно ниже/выше порога (13.999/14.001; квадраты 1.999/2.001);
7. разные множители/`scaleFactor` (0.5, 0.25, 1; разные X/Y; диагональ);
8. нулевая длина, повторяющиеся точки, дублированная замыкающая точка,
   вырожденная замкнутая из 2 точек;
9. не-числовые координаты (NaN/Infinity) → цепочка сохраняется; нечисловые
   опции → без NaN-решений;
10. порядок, ссылки и координаты сохранённых цепочек не меняются;
11. пустой набор → `[]`;
12. детерминированность (повторный вызов — те же ссылки/результат);
13. цепочка из одной точки и замкнутая из < 3 точек.

`src/engine/vektorBridge.test.ts` — новый блок `TASK 011: фильтрация коротких
границ contourDoc` (7 интеграционных тестов):

- граница двух крупных цветов (80 px) остаётся одной открытой цепью;
- замкнутый контур крупного пятна (30×30 в 80×80) сохраняется;
- маленький контрастный островок 3×3 сохраняется как замкнутый контур
  (guard ΔE > 24, периметр 12 px ≥ 8);
- 1-пиксельный шумовой островок растворяется ещё до фильтра (0 subpaths);
- защищённая петля 3×3 prep-px при `scaleFactor = 2` (рабочий периметр 6 px
  < 8, площадь 2.25 < 4) отсекается фильтром — 0 subpaths;
- `scaleFactor`: одна и та же граница 15 prep-px проходит при 1× (15 рабочих px)
  и отсекается при 2×/downsample (7.5 рабочих px);
- узкая контрастная линия 2 px между двумя цветами (границы 80 px) сохраняется —
  2 открытые цепи на x≈58 и x≈60.

Существующие тесты `buildSingleLineBezierContours`, `suppressAntialiasFringe`,
`dissolveSmallLabelComponents`, `vektorCoordinates` проходят без изменений
(в т.ч. 8×8 миниатюра, 24×16, 10×10 пятно, кайма, прямоугольник 200×120 при
ss=1/2/4).

Итог: `npm test` — 451 тест (30 файлов; было 431 → +20).

---

## 5. Benchmark до/после

Условия одинаковые с TASK 009/010: `DEFAULT_TRACE_SETTINGS`, `--images <4 PNG>`
`--out <temp> --capture`; baseline — отчёт TASK 010 (commit `050fdce`,
`bench-real-010-cap/report.json`).

### 5.1 Реальные PNG

| Кейс | contourDoc subpaths до → после | open до → после | closed до → после | short (<4 px) до → после | anchors до → после |
|---|---:|---:|---:|---:|---:|
| local-smile | 1 094 → **104** (цель ≤ 400) | 1 077 → 90 | 17 → 14 | 847 → 0 | 2 363 → 357 |
| local-faces-illustration | 5 887 → **1 046** (цель ≤ 1 500) | 5 816 → 985 | 71 → 61 | 3 496 → 0 | 12 719 → 2 935 |
| local-rug-photo | 21 046 → **1 879** (цель ≤ 2 000) | 19 819 → 1 409 | 1 227 → 470 | 15 154 → 0 | 49 672 → 8 313 |
| local-graffiti-illustration | 733 → 254 | 673 → 211 | 60 → 43 | 321 → 0 | 2 346 → 1 336 |

Цели по числу subpaths достигнуты на всех трёх целевых PNG; `shortContourCount`
во всех случаях стал 0 (все оставшиеся контуры ≥ 4 рабочих px).

Время (из отчётов, `timings`):

| Кейс | bezierFit всего (vector+contour) до → после | traceMs до → после | memory до → после |
|---|---:|---:|---:|
| local-smile | 853 → 740 мс (−13 %) | 4 228 → 3 840 | 537 → 611 МБ |
| local-faces-illustration | 3 462 → 2 761 мс (−20 %) | 14 661 → 13 703 | 490 → 489 МБ |
| local-rug-photo | 10 998 → 8 782 мс (−20 %) | 33 490 → 25 105 | 583 → 642 МБ |
| local-graffiti-illustration | 2 430 → 2 313 мс (−5 %) | 9 415 → 9 495 | 506 → 507 МБ |

Время только contourDoc (`bezierFit` по профильному замеру фитинга тех же
цепочек — сумма по цепочкам в одном процессе; шум ±10 %):

| Кейс | contourDoc fit до → после | сокращение | доля raw-цепочек, оставленных |
|---|---:|---:|---:|
| smile | 124 → 85 мс | −31 % | 105 / 1 100 (9.5 %) |
| faces | 1 846 → 1 517 мс | −18 % | 1 051 / 5 904 (17.8 %) |
| rug | 4 973 → 3 658 мс | −26 % | 1 916 / 21 174 (9.0 %) |
| graffiti | 1 413 → 1 300 мс | −8 % | 257 / 745 (34.5 %) |
| complex (синт.) | 2 689 → 2 600 мс | −3 % | 1 263 / 2 467 (51.2 %) |
| line-art (синт.) | 209 → 173 мс | −17 % | 301 / 610 (49.3 %) |

**Дополнительная цель «−50 % bezierFit contourDoc» не достигнута:**
фактически −8…−31 % на реальных PNG. Причина установлена профилированием по
длине цепочек: стоимость фитинга сосредоточена в длинных цепочках, а не в
количестве коротких:

| rug: бакет длины (раб. px) | цепочки | точки | время фита |
|---|---:|---:|---:|
| < 14 (отфильтрованы) | 18 903 | ~130 000 | **1 315 мс (26 %)** |
| 14–24 | 960 | 27 182 | 822 мс |
| 24–40 | 392 | 19 022 | 603 мс |
| 40–80 | 194 | 16 324 | 534 мс |
| 80–160 | 90 | 16 581 | 464 мс |
| 160–320 | 33 | 10 875 | 331 мс |
| ≥ 320 | 25 | 26 995 | 804 мс |

Длинные цепочки (14+ px) дают ~74 % времени фита и должны сохраняться как
значимые контуры; их удаление ради −50 % противоречило бы требованию «не за
счёт удаления значимых контуров». Оптимизация самого fitting для длинных
цепочек (Chaikin/угловой анализ/coalesce) выходит за рамки TASK 011 (запрещено
менять алгоритмы и допуски fitting) — кандидат на отдельную задачу (P-3 из
TASK 009). Для `complex` фильтр почти не меняет время фита (−3 %), т.к.
удалённые короткие цепи дешёвые, а основная стоимость — в длинных извилистых
границах.

### 5.2 Synthetic benchmark (`npm run benchmark`, 7/7 ok)

| Кейс | contourDoc subpaths до → после | open до → после | closed до → после | short до → после | bezierFit всего до → после | trace мс |
|---|---:|---:|---:|---:|---:|---:|
| cartoon-face | 38 → 31 | 31 → 24 | 7 → 7 | 7 → 0 | 155 → 156 | 1 400 |
| portrait-soft | 90 → 48 | 84 → 42 | 6 → 6 | 39 → 0 | 530 → 484 | 2 706 |
| logo-flat | 7 → 7 | 3 → 3 | 4 → 4 | 0 → 0 | 291 → 287 | 3 759 |
| detailed-illustration | 738 → 351 | 389 → 157 | 349 → 194 | 166 → 0 | 2 030 → 2 032 | 7 647 |
| line-art | 366 → 240 | 0 → 0 | 366 → 240 | 126 → 0 | 693 → 711 | 5 024 |
| gradient-soft | 4 → 4 | 4 → 4 | 0 → 0 | 0 → 0 | 194 → 168 | 2 044 |
| complex-composition | 2 464 → 1 260 | 2 424 → 1 224 | 40 → 36 | 718 → 0 | 5 504 → 5 522 | 12 223 |

(`bezierFit` — сумма vectorDoc + contourDoc из отчёта; на синтетике разница в
пределах шума/мала, т.к. удалённые короткие цепи дешёвые, а на сложных кейсах
доминируют длинные; сравнение standalone-прогонов `npm run benchmark` до/после.)

`logo-flat` и `gradient-soft` не изменились (все их границы длинные).
`line-art` — все границы замкнутые, порог closed (8 px / 4 px²) убрал 126
мелких петель; при этом суммарная длина сохранённых границ — 78 %.

### 5.3 Подтверждение неизменности vectorDoc и прочего

- Сравнение отчётов до/после (11 кейсов, все поля кроме `timings`/`totalMs`/
  `memory`/`traceMs`): отличия **только** в `contourDoc.*` и
  `consistency.contourPolylineCount`; 0 отличий в `vectorDoc`, `layers`,
  `colors`, `details` (в т.ч. `rawBoundaryChains/Points`), `consistency`
  (кроме `contourPolylineCount`), `raster`. Для synthetic — аналогично
  (0 неожиданных отличий).
- Захваченные диагностические PNG: 96/96 файлов совпали по SHA-256
  (`original`, `preprocessed`, `quantized`, `labelMap`, `components`,
  `rawContours`, `thinDetails`, `bezier`, `layerComposition` по 11 кейсам) —
  `vectorDoc`, палитра, colorMap, thin-штрихи и сырые цепочки графа не
  изменились; визуально `bezier.png` и `layerComposition.png` идентичны.
- Визуальная проверка фильтра: отдельный рендер kept/dropped (синие —
  сохранённые, красные — удалённые) на 4 реальных PNG: основные силуэты и
  контуры сохранены, удалены короткие фрагменты вдоль краёв/текстуры.

---

## 6. Ограничения и что осталось

1. **Цель −50 % `bezierFit` contourDoc не достигнута** (−8…−31 % на реальных
   PNG, −3…−17 % на синтетике); узкое место — fitting длинных цепочек
   (14+ px ≈ 74 % времени на `rug`), который в TASK 011 менять запрещено.
   См. §5.1 и TASK 009 P-3.
2. **Короткие открытые цепи могут оставлять небольшие разрывы** в линии
   большого контура в узлах (степень 3/4), где цепь была удалена; визуально на
   реальных кейсах основные контуры читаемы, но для «непрерывных» контуров
   будущая альтернатива — не удалять, а сшивать короткие промежуточные цепи с
   соседними (отдельная задача).
3. Пороги (14 / 8 / 4 рабочих px) подобраны на 4 реальных PNG TASK 009 +
   synthetic; для других масштабов/разрешений они пересчитываются только через
   `source/grid` (рабочие px), адаптивности по разрешению нет, кроме отключения
   фильтра на миниатюрах < 64 px. Возможна донастройка после расширения
   реального датасета (TASK 009 §7).
4. `diagnostics.details.rawBoundaryChains/rawBoundaryChainPoints` и
   `rawContours.png` остаются **до фильтра** (сырые цепи графа); для
   сопоставимости с TASK 008–010 это не менялось. После фильтра видны
   `contourDoc.*`, `shortContourCount`, `contourPolylineCount`.
5. `contourDoc.layerCount` может уменьшаться вместе с исчезновением всех цепей
   кластера (напр. `smile` 9 → 4, `rug` 15 → 12) — это слои контурного
   документа; слои `vectorDoc` не меняются (16/16 и т.д.).
6. Различия очистки vectorDoc/contourDoc (пороги dissolve, fringe, thin pass)
   сохранены осознанно; их унификация без изменения поведения невозможна и
   вынесена в будущую задачу.
7. `vektorCoordinates` и другие тесты используют маленькие растры; для них
   фильтр либо отключён (< 64 px), либо пороги не срабатывают на длинных
   границах — поведение подтверждено тестами.

---

## 7. Проверки и изменения

Изменённые/новые файлы:

- `src/engine/vektor/contourChainFilter.ts` (новый, чистый фильтр);
- `src/engine/vektor/contourChainFilter.test.ts` (новый, 13 тестов);
- `src/engine/vektor/trace.ts` (общие helpers `maskBackgroundLabels`,
  `createSmallIslandGuard`, `resolveMinIslandPixels`; их использование в
  `traceQuantizedToDocument` — поведение не изменилось);
- `src/engine/vektorBridge.ts` (использование общих helpers, фильтр перед
  `bezierFit`, комментарии порядка очистки);
- `src/engine/vektorBridge.test.ts` (7 интеграционных тестов TASK 011);
- `docs/vectorization-contour-filter.md` (этот документ).

Проверки: `npm test` (451/451), `npm run typecheck`, `npm run build`,
`npm run benchmark` (7/7 ok), real-image benchmark `--images` (11/11 ok),
`git diff --check`. Временные probe-скрипты удалены; результаты и PNG — только
в `%TEMP%` / `benchmark-results/` (`.gitignore`).
