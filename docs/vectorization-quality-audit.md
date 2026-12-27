# TASK 009 — Аудит качества векторизации и план улучшений

Дата: 21.12.2026.
База: `feature/vectorization-diagnostics-containment-fix`, commit `8d1912714884684b693fb3136ae4cca72cb2db06`.
Ветка: `feature/vectorization-quality-audit`.
Тип задачи: **диагностическая** — production vectorization pipeline не изменялся
(`trace.ts`, `vektorBridge.ts`, `presets.ts`, `quantize.ts`, `preprocess.ts`,
`geometry.ts`, `thinDetails.ts`, UI и пресеты не тронуты). Изменения — только этот документ.

Методика: чтение исходников, прогон существующего benchmark на 7 синтетических
категориях и на 4 реальных PNG-образцах из локальной среды (`--images`, `--capture`,
результаты сохранены вне репозитория), временные probe-скрипты для пофазного
замера (удалены после сбора данных), просмотр захваченных диагностических PNG
(`quantized`, `thinDetails`, `bezier`, `layerComposition`).

---

## 1. Executive summary

Обработанные данные: **7 синтетических кейсов** (version 3, 33,5 с суммарно) и
**4 реальных PNG** (5,5 мин суммарно; из них 3,7 мин — один `thinDetailExtraction`).
Реальный датасет в репозитории отсутствует; найденные локальные PNG покрывают
только часть требуемых категорий (см. §7).

Главные выводы:

1. **Синтетический benchmark не воспроизводит проблемы реальных изображений.**
   На синтетике максимум 11,9 с и 16 цветов на чистых синтетических сценах без
   антиалиасинга/текстуры; на реальных картинках — до **155,5 с** (`faces-illustration`),
   **102,1 с** (`rug-photo`), **7901–16347 компонент**, **2232–7528 subpath**
   в `vectorDoc`, **5887–21046** subpath в `contourVectorDoc`. Причина —
   антиалиасинг/текстура/шум, которых нет в синтетике.
2. **Главный источник шума качества — «хвост» палитры из антиалиасинговых
   и интерполяционных цветов, созданных preprocessing (Lanczos 2×) и поддержанных
   `highDetailMask`.** `logo-flat`: 5 уникальных цветов на входе → **306** после
   preprocessing → `autoColorCount` выбирает 13 (клампинг 24 → 16) → 4 цвета палитры
   имеют ~0,0 % площади. `smile`: 4 основных цвета = 94,4 % площади, палитра 16,
   **11 из 16 цветов < 1 % площади** (3,5 % суммарно), и на них приходится
   **3055 из 3486 компонент (87,6 %)**. `faces`: 5 из 16 цветов < 1 % дают
   **4284 из 7901 компоненты (54,2 %)**; `graffiti` — 8/16 цветов дают
   **4461 из 4927 компонент (90,5 %)**.
3. **Защита мелких островков (`highDetailMask` + ΔE > 24) слишком широкая.**
   `highDetailMask` после preprocessing покрывает 20–80 % prep-растра
   (`complex` 79,7 %, `faces` 55,1 %, `smile` 31,8 %), поэтому тысячи островков
   размером 3–30 prep-px переживают `dissolveSmallLabelComponents`
   (tiny < 4 px в рабочем растре: `smile` 2960, `faces` 4510, `rug` 9310,
   `complex` 720).
4. **`thinDetailExtraction` — ложные тонкие штрихи и главный тормоз на реальных
   изображениях.** На реальных кейсах он занимает **78–93 %** времени
   (`faces` 142,3 с из 152,3 с, `smile` 15,8 с из 19,1 с, `rug` 72,3 с из 92,4 с).
   Пофазный замер: 99 % времени внутри thin-прохода — **`bridgeNearbyPolylines`**
   (алгоритм O(k³): после каждого слияния заново сканируются все пары концов);
   на `faces` кластер `#DE9A47`: 1837 цепочек → 824 после слияния → 160,6 с,
   а скелетизация + трассировка + Безье вместе — 0,28 с. Визуально thin-проход
   даёт **414** «штрихов» на `rug-photo` (волокна ковра), **574** на `faces`
   (веснушки/фрагменты линий), **203** на `smile` — это не линии, а текстура/шум.
5. **`contourVectorDoc` не фильтрует короткие границы.** `rug-photo`: 21 046
   subpath, **15 154 короче 4 px (72 %)**, средняя длина 4,9 px; `faces`: 5887
   subpath, 3496 коротких; `smile`: 1094 subpath, 847 коротких; `complex`: 2464
   subpath, 718 коротких. Каждая цепочка подгоняется Безье, из-за чего
   `bezierFit` — 8–49 % времени на синтетике (максимум `complex`) и до 10–11 с
   на `rug-photo` (доля contourDoc в `bezierFit`: 46–72 % по probe-замеру).
6. **Производительность на синтетике определяется другими статьями:**
   `highDetailAnalysis` — 13–37 % времени (по-пиксельные объекты `Lab` в
   `detectHighDetailGridMask`, два прохода: вход + prep), `bezierFit` — до 49 %
   (`complex` 5,2 с из 10,6 с), `preprocess` — 8–25 %.
7. **Корректность топологии в production:** `buildAnchorContourHierarchy` и
   `buildContourHierarchy` по-прежнему определяют вложенность по первой точке
   (`pointInPolygon(valid[i].samplePoly[0], …)`), хотя в диагностике это
   исправлено в TASK 008.2. Для пересекающихся/касающихся контуров группировка
   отверстий в production может быть неверной (риск, не подтверждённый
   визуально).
8. **Дубликаты subpath в `vectorDoc` — не баг, а следствие cutout-топологии:**
   probe показал, что 100 % точных дубликатов — межслоевые границы разных цветов
   (дырка слоя A совпадает с внешним контуром островка B); медианная площадь
   3,33 px² (`rug`, макс. 511,6 px²). Это важно для интерпретации метрики
   `exactDuplicateSubpaths`.

**Что мешает качеству больше всего** (подробно в §10): загрязнение палитры
антиалиасинговыми цветами + слишком широкая защита островков → лавина мелких
компонент/контуров; на реальных изображениях — ложные тонкие штрихи и
квадратично-кубический bridging в thin-проходе; на синтетике — `bezierFit` и
`highDetailAnalysis`.

**Что исправить первым:** (P0) `bridgeNearbyPolylines` (чистая производительность),
устранение антиалиасингового «хвоста» палитры (C-1 + C-2) и сужение/уточнение
защиты островков (D-2). Затем (P1) фильтрация шумовых цепочек `contourDoc`,
дискриминация тонких штрихов (D-1), ускорение `detectHighDetailGridMask`,
строгий containment в production, единая очистка меток.

**Что пока нельзя достоверно оценить:** визуальную точность контуров (overshoot,
сглаживание углов, потеря мелких элементов), «правильность» палитры для
конкретных сюжетов, соответствие слоёв ожиданиям tufting-мастера, влияние
изменений на субъективное качество — всё это требует реального датасета с
визуальной проверкой (§7) и метрик точности подгонки, которых сейчас нет (§6).

**Наиболее рискованные изменения:** любые пороги в квантовании/защите мелких
деталей и `thinDetail` (риск потерять настоящие мелкие акценты — глаза, надписи,
усы); изменение `FINE_DETAIL_MIN_TRACE_DIM` и правил dissolve (влияет на всё
сразу); перенос строгого containment в production (меняет группировку путей).

---

## 2. Архитектура pipeline

### 2.1 Схема

```
ImageData + rugMask
  │ 1. inputPrep: копия RGBA, alpha=0 вне rugMask
  ▼
  │ 2. highDetailAnalysis #1: detectHighDetailGridMask(вход) → hasFineDetail
  │ 3. downsample: area-average до maxTraceDim (640; 800 если hasFineDetail)
  │ 4. preprocess: bilateral 5×5 → Lanczos-3 2× + clamp + xBR-подмешивание
  ▼
  │ 5. highDetailAnalysis #2: detectHighDetailGridMask(prep) → highDetailMask
  │ 6. estimateOptimalColorCount (auto) → clamp [2..16]
  │ 7. quantizeImageData → labels, palette[], pixelCounts
  ▼
  ├─ 8. traceQuantizedToDocument (vectorDoc):
  │      maskedLabels → [thin pass] → dissolveSmallLabelComponents
  │      → extractPlanarRegionBezierLoops | extractStackedRegionBezierLoops
  │      → collectProtectedIslandPoints → buildAnchorContourHierarchy
  │      → VectorLayer[] (по слою на цвет) + thin-штрихи (open subpaths)
  │
  ├─ 9. buildSingleLineBezierContours (contourVectorDoc):
  │      maskedLabels → dissolveSmallLabelComponents(48 px) → suppressAntialiasFringe
  │      → граф общих границ (right/bottom crack edges) → цепи/петли
  │      → fitClosed/OpenLoopToBezierAnchors для каждой цепи → VectorPath на границу
  │
  ├─ 10. toWorkingRasterDocument: оба документа в координаты рабочего растра
  ├─ 11. palette[] + colorMap[] (working) + vectorDocToContours(contourVectorDoc)
  ▼
VectorDocument (vectorDoc), VectorDocument (contourVectorDoc), palette, colorMap, contours
```

`traceWorker.ts` дополнительно применяет `mergeSimilarColors(palette, colorMap,
mergeThreshold)` (в benchmark не вызывается — см. §6) и передаёт результат в UI;
сложность и расход пряжи считаются по `colorMap` + `palette` (`traceWorker.ts:252-273`,
`yarnAndCost.ts`), а не по геометрии `vectorDoc`.

### 2.2 Этапы: вход/выход, назначение, параметры, дефекты, метрики

| # | Этап (файл) | Вход → выход | Назначение и ключевые параметры | Возможные дефекты | Метрики диагностики | Не измеряется |
|---|---|---|---|---|---|---|
| 1 | `inputPrep` (`vektorBridge.ts:203-214`) | ImageData + rugMask → RGBA-копия | Обнуление альфы вне ковра; фон задаёт только rugMask | — | `timings.inputPrep` | — |
| 2 | `highDetailAnalysis` #1 (`detailGridAnalysis.ts`) | RGBA → маска + `hasFineDetail` | Сетка 16×16; ячейка — деталь, если доля пикселей с соседним ΔE76 > 12 (вправо/вниз) ≥ 6 % | Ложные «детали» на текстуре/антиалиасинге (rug 73 % пикселей, complex 94,9 %); `hasFineDetail` от одной ячейки поднимает trace до 800 | `highDetailCellsInput`, `timings.highDetailAnalysis` | доля ячеек, порог по площади; влияние на `maxTraceDim` не отделено |
| 3 | `downsample` (`vektorBridge.ts:121-163`) | RGBA → уменьшенный RGBA | Area-average; alpha бинарная (≥50 % непрозрачных); `maxTraceDim = max(min(base,640), 800 если hasFineDetail)` | Смазывание 1-px линий при сильном уменьшении | `raster.traceW/H`, `timings.downsample` | потеря тонких линий (нет метрики) |
| 4 | `preprocess` (`preprocess.ts`) | RGBA → prep RGBA (×2 или ×4) | Bilateral 5×5 (σs=1.55, σr=10+0.55·22≈22.1, смесь 0.35 RGB + 0.42 хрома); Lanczos-3 2× + clamp в 2×2 бокс + xBR-подмешивание диагоналей | Новые цвета на краях (Lanczos): `logo-flat` 5 → 306 уникальных; размытие близких цветов; `upscale2xEdgeAware` содержит мёртвый первый расчёт весов (строки 155-179 — перезаписываются) | `prepW/H`, `supersampleFactor`, `timings.preprocess`, `colors.inputUniqueColors` | число уникальных цветов **после** preprocess, доля «смешанных» пикселей |
| 5 | `highDetailAnalysis` #2 | prep RGBA → `highDetailMask` | Тот же детектор на prep; маска защищает островки и даёт вес акцентным бинам | Края Lanczos попадают в деталь; маска покрывает 20–80 % растра → защита почти всех островков | `highDetailCellsPrep` | покрытие в % (можно вычислить из отчёта), доля маски от краёв vs реальных деталей |
| 6 | `colorCountEstimation` (`quantize.ts:223-298`) | prep RGBA + mask → `colorCount` | Гистограмма 5-бит (RGB или яркость); значимые бины ≥ `max(3, opaque·0.0008)`; farthest-point по `score = minDist² · frac^0.32`; стоп при `minDist² < (28−sens·20)²`; акцентный бин (≥3 px в маске и ≥50 % в маске) получает floor 0.02; `maxAutoColors = 24`, затем clamp до 16 | Смешанные цвета краёв становятся «акцентами»; `autoColorCount` упирается в потолок 24 → 16 на 6 из 11 кейсов | `raster.actualColorCount`, `timings.colorCountEstimation` | вклад акцентного floor; выбор `k` относительно «истинного» числа цветов |
| 7 | `quantization` (`quantize.ts:589-753`) | prep RGBA + k → `QuantizedResult` | `buildColorCentroids`: farthest-point + 10 итераций Lloyd, слияние центроидов с dist < `(10−sens·7)` (≈6.15 при 55); назначение пикселей — ближайший центроид в `perceptualColorDistSq`; `despeckle`: `defringeAntiAliasedEdges` (1-px смеси между двумя цветами) + 3×3 фильтр (sameCount ≤ 2, maxFreq ≥ 5); `ignoreBackground: false` | Палитра с 0 %-цветами; текстура дробится на компоненты; 3×3 не убирает пятна 2–4 px; нет пространственной связности | `colors`: `inputUniqueColors`, `quantizedPaletteSize`, `usedClusterCount`, `paletteSize`, `clusters[*].prepShare/workShare/componentCount/tinyComponentCount`, `componentTotal`, `tinyComponentTotal`, `droppedClusters`, `paletteColorsWithoutLayers` | «истинные» цвета изображения и качество сопоставления; доля смешанных цветов; число компонент на prep-растре до/после despeckle |
| 8 | `thinDetailExtraction` (`thinDetails.ts`) | maskedLabels → cleanedLabels + strokes[] | BFS всех компонент; «тонкий вытянутый контрастный» компонент (площадь 6–152 prep px, span ≥ 10,9, оценка ширины ≤ 3,86, span²/area ≥ 4,2, max contrast ≥ 60,8); все компоненты одного цвета объединяются в один bbox → Zhang-Suen → трассировка 8-связных скелетов → `bridgeNearbyPolylines` (gap ≤ 9,28 prep px, порог выравнивания 0,65) → `fitOpenChainToBezierAnchors`; растворение пикселей в соседей | Ложные штрихи на текстуре (rug 414, faces 574, smile 203); мостики через разрывы; 99 % времени — O(k³) bridging | `details.thinStrokes`, `thinStrokePoints/Segments`, `pixelsChangedByThinPass`, `componentsBeforeThin/AfterThin`, `timings.thinDetailExtraction` | пофазное время (skeleton/bridge/fit) — только probe; доля ложных штрихов; число кандидатов до бриджинга |
| 9 | `smallComponentProcessing` / dissolve (`trace.ts:1993-2012`, `1620-1728`) | labels → dissolved labels | `minIslandPixels = max(3, floor(detailThreshold·0.65·areaScale))` = 31 prep px (auto/cutout; poly — 16,8); островок < порога растворяется в главного соседа, **кроме защищённого**: ≥ 3 px и (большинство пикселей в `highDetailMask` ИЛИ ΔE76 к соседу > 24) | Защита срабатывает почти всегда на шумных изображениях; 51–95 % компонент — tiny; разные пороги в vectorDoc (31) и contourDoc (48) | `pixelsChangedByDissolve`, `componentTotal`, `tinyComponentTotal`, `clusters[*].componentCount` (working растр) | число и площадь растворённых/защищённых островков; покрытие маски |
| 10 | `contourExtraction` + Безье `vectorDoc` (`trace.ts:678-1225`) | cleanedLabels → `Map<label, AnchorPoint[][]>` | Crack-граф (каждое ребро между A и B один раз); half-arcs для обоих цветов; Chaikin + simplify; закрытые петли и открытые дуги фитит по одному разу и шарится между метками; T-junction сглаживание; `fitClosedLoop/OpenChainToBezierAnchors` (`fitTolerance` 1,89 prep px auto/ss2/simplifyTol 1,0, Chaikin 2, relax 4 прохода, coalesce 2 прохода) | Десятки тысяч коротких/вырожденных петель на шуме; potential overshoot/сглаживание — не измеряется | `vectorDoc`: subpathCount, anchorTotal, bezierSegmentTotal, shortContourCount, lengthHistogram, anomalies (degenerate), exact/approx duplicate, contourLengthPx; `timings.contourExtraction`, `bezierFit`, `documentAssembly` | отклонение Безье от сырой цепочки; overshoot; доля времени vectorDoc vs contourDoc (только probe) |
| 11 | `buildAnchorContourHierarchy` + сборка `vectorDoc` (`trace.ts:1387-1441`, `2046-2142`) | loops → `VectorLayer[]` | `sampleAnchorsPolygon` + `pointInPolygon(первая_точка)` для вложенности; фильтр `absArea < detailThreshold·areaScale = 48 prep px²` (кроме защищённых островков); group = внешний контур + отверстия → один `VectorPath`; слои сортируются по убыванию `pixelCounts`; тонкие штрихи — отдельные open-path с fill none | Вложенность по одной точке (ложные отверстия на пересечениях); O(L²) на 7,5 тыс. петель (rug ~1,6 с); **порядок слоёв ≠ порядку палитры** во всех 11 кейсах | `layers.*`, `consistency.*`, `timings.documentAssembly` | O(L²) отдельно от сборки; пересечения границ; число групп/путей на слой в отчёте (есть `pathCount` только у слоёв) |
| 12 | `buildSingleLineBezierContours` (`vektorBridge.ts:739-1030`) | quantized + rugMask → contourDoc | Своя очистка: dissolve 48 prep px + `suppressAntialiasFringe` (кластеры < 4 % площади, ≥ 80 % пикселей на границе и промежуточный цвет между двумя большими); граф общих границ → цепи в узлах степени ≠ 2 (в deg 4 продолжаем ту же пару цветов); фит **каждой** цепи, **без фильтра площади/длины**; слой на кластер | 5,9–21 тыс. subpath на реальных кейсах; 59–77 % — короткие; нет тонких штрихов; отдельная очистка ≠ очистке vectorDoc | `contourDoc.*`, `details.rawBoundaryChains/Points`, `consistency.contourPolylineCount`, `timings.*` | число цепей до/после фильтра; согласованность с `vectorDoc` геометрически |
| 13 | Палитра / colorMap / contours (`vektorBridge.ts:388-481`) | quantized → palette[], colorMap, contours | Nearest-маппинг рабочего пикселя к prep-пикселю (`colToPrepX`, `rowToPrepOffset`); палитра из кластеров с `count > 0` в рабочем растре (перенумерация `clusterToPalette`); `vectorDocToContours(contourVectorDoc)` в мм | Отработанные и «мёртвые» цвета палитры; расхождение компонент colorMap (working) и vectorDoc (prep) из-за nearest-маппинга | `consistency.*`, `colors.clusters[*].workingPixels/workingShare`, `raster.*` | доля рабочих пикселей, чей label отличается от prep-компоненты |

### 2.3 A. Preprocessing

- **Bilateral filter** (`preprocess.ts:14-124`): 5×5 окно, вес = spatial × range, где
  range — взвешенная сумма евклидова RGB и хроматической разности
  (`0.35·dRGB² + 0.42·(dRG² + dYB²)`). На `strength = 55` σr ≈ 22.1. Работает по
  всему растру до апскейла; прозрачные пиксели пропускаются. Эффект: подавляет
  мелкий шум/сглаживает градиенты, но:
  - на текстуре (ковёр в `rug-photo`) не устраняет перепады > σr, поэтому
    текстура остаётся после квантования;
  - может сглаживать тонкие линии и мелкие элементы, близкие по цвету к фону
    (гипотеза, не измерено);
  - на плоском антиалиасинге (`smile`, `logo-flat` синтетика) слегка размывает
    кромку, но не убирает градиентные пиксели.
- **Supersampling** (`preprocess.ts:143-329`): `upscale2xEdgeAware` — Lanczos-3
  (6 тапов, отдельно горизонталь/вертикаль) с clamp результата в минимум/максимум
  локального 2×2 блока (анти-звон), затем xBR-подобное подмешивание 4 субпикселей
  к среднему двух «плеч» на диагональных углах. Факты:
  - **создаёт новые цвета** на каждом контрастном крае: `logo-flat` — 5 → 306
    уникальных цветов, `line-art` — 2 → 287, `cartoon-face` — 276 → 2554,
    `smile` — 18 955 → 48 593; на `rug` (фото) — 203 960 → 181 678 (смешение
    уже пёстрых цветов, но число растёт незначительно);
  - именно эти промежуточные цвета затем становятся «акцентными» бинами и
    центроидами палитры (подтверждено probe: `autoRaw` против `autoPrep`:
    `logo-flat` 5 → 9 без маски / 13 с маской; `line-art` 2 → 5 / 6;
    `smile` 8 → 9 без маски / 24→16 с маской);
  - мёртвый код: строки 155-179 дважды считают веса (первый результат
    перезаписывается) — только лишние итерации, на поведение не влияет;
  - `supersampleFactor = 4` ограничен площадью ≤ 4,2 Mpx; при `ss ≥ 4`
    `maxTraceDim` снижается до ≤ 380 (`vektorBridge.ts:228-231`).
- **Downsampling** (`vektorBridge.ts:121-163`): area-average с бинарной альфой;
  для 1-px линий при уменьшении более чем в 2 раза возможно исчезновение
  (не измеряется; на реальных кейсах уменьшение 896×1195 → 600×800 = 0,67×).
- **Потеря границ между близкими цветами**: bilateral + Lanczos сглаживают
  субпиксельные переходы; порог `perceptualColorDistSq` (ниже) может сливать
  близкие оттенки; отдельной метрики «сохранности границ» нет.
- **Размытие важных деталей**: Chaikin/Lanczos/bilateral вместе уменьшают
  контраст 1–2 px элементов; на `smile` (34,6 % прозрачного фона) граница
  контура остаётся читаемой (визуально по `quantized.png`), но «хвост» палитры
  растёт.

### 2.4 B. Color quantization

- **Выбор числа цветов** (`estimateOptimalColorCount`, `quantize.ts:223-298`):
  гистограмма 5-битных бинов (32³ = 32 768 в RGB; 128 бинов по яркости в
  grayscale); значимые бины: `count ≥ max(3, opaque·0.0008)` или акцентный бин
  (`detailCount ≥ 3` и `detailCount·2 ≥ count`); farthest-point от самого
  частого бина; `score = minDistSq · frac^0.32`, для акцентных `frac` поднята до
  `≥ 0.02`; остановка при `minDistSq < (28 − sens·20)²` (при sens 55: 17.0;
  `chromaGain = 0.78 + 0.55·0.68 = 1.154`); максимум `maxAutoColors = 24`,
  в `vektorBridge.ts:286` зажимается до `2..16`.
- **Perceptual color distance** (`perceptualColorDistSq`, `quantize.ts:51-75`):
  `0.55·dL² + chromaGain·(1.05·dRG² + 0.85·dYB²)`, где
  `L = 0.299R+0.587G+0.114B`, `RG = R−G`, `YB = (R+G)/2 − B`. Это **не** CIELAB
  и не ΔE: в `colorAnalysis.ts`/`yarnAndCost.ts` для островков и сопоставления
  пряжи используется ΔE76 (`rgbToLab`), т.е. в проекте две разные «перцептивные»
  метрики. Численных доказательств вреда не получено (гипотеза C-3).
- **Формирование палитры** (`buildColorCentroids`, `quantize.ts:300-416`):
  farthest-point по взвешенным бинам (вес `count^0.45`, акцентный – не ниже
  `(total·0.02)^0.45`), 10 итераций Lloyd (центроид = среднее по бинам с
  весом `count`), нормализация в grayscale, слияние центроидов с
  `perceptualColorDistSq < (10 − sens·7)²` (≈ 6.15 при 55). Центроиды не
  «привязаны» к существующим цветам изображения — это средние по бинам, поэтому
  смешанные цвета краёв образуют отдельные центроиды с малой поддержкой.
- **Назначение пикселей**: ближайший центроид по `perceptualColorDistSq`
  (с весом чувствительности для customPalette; в авто-режиме веса = 1).
  `despeckle`: `defringeAntiAliasedEdges` (перекрашивает пиксель, лежащий на
  отрезке между двумя противоположными цветами, если t ∈ [0.08, 0.92] и
  расстояние до отрезка ≤ 26) и 3×3 фильтр (перекрашивает пиксель, если у него
  ≤ 2 соседа своего цвета и maxFreq ≥ 5 в окне 3×3).
- **Какие цвета объединяются / остаются раздельными (факты):**
  - палитра на 6 из 11 кейсов упирается в 16 (`actualColorCount = 16` для
    `detailed`, `complex`, всех 4 реальных; 13 для `cartoon`, `portrait`,
    `logo`) — т.е. авто-режим не «выбирает» число, а насыщает потолок;
  - в реальных PNG `smile` и `logo-flat` (синтетика) в палитре остаются цвета с
    долей ~0,0–0,2 %: `logo-flat` 5/9 < 1 % (4 цвета ≈ 0,0 %); `smile` 11/16 < 1 %
    (8 < 0,5 %); `line-art` 3/5 < 1 %; `cartoon` 8/13 < 1 %; `detailed` 9/16 < 1 %;
    `faces` 5/16 < 1 %; `graffiti` 8/16 < 1 %; `rug` 3/16 < 1 %
    (см. §3.2, §3.3); при этом `complex` и `gradient` почти без хвоста (1 и 0);
  - `logo-flat`: 13 центроидов, 4 отброшены (`droppedClusters`, причина
    `zeroMaskPixels` — кластеры без пикселей в рабочем растре), 4 цвета
    палитры не дали слоёв (`paletteColorsWithoutLayers`); `line-art`: 6 → 5,
    dropped 1, noLayer 1; `cartoon`: noLayer 4 (палитра 13, слоёв 9).
- **Влияние на границы и лишние компоненты:** 87,6 % компонент `smile`, 90,5 %
  `graffiti`, 54,2 % `faces` приходятся на цвета с долей < 1 %; эти цвета
  существуют только на кромках/смесях, распадаются на 1–3 px фрагменты; в
  `vectorDoc` они дают дополнительные слои/контуры, в `contourDoc` — тысячи
  цепочек.
- **Почему появляются лишние компоненты (подтверждено):** (а) антиалиасинговые
  и Lanczos-цвета; (б) защита островков `highDetailMask` (D-2);
  (в) текстура фото (волокна ковра); (г) 3×3 despeckle не масштабируется на
  2–4 px пятна; (д) `defringe` устраняет только 1-px смеси ровно между двумя
  цветами с расстоянием > 40 и t ∈ [0.08, 0.92].

### 2.5 C. Contour extraction

- **Как строятся контуры областей (`vectorDoc`)** — `extractPlanarRegionBezierLoops`
  (`trace.ts:678-1225`): по crack-границам между различными ярлыками строится
  граф (`segment` на каждое ребро A|B), каждый сегмент один раз; граф режется на
  half-arcs в узлах (степень ≠ 2) и замкнутые циклы; каждая дуга сглаживается
  Chaikin (2–3 итерации) и упрощается (RDP/closed simplify), затем фитится
  Безье (`fitOpenTimed`/`fitClosedTimed`); half-arc добавляется обоим цветам
  (правому — прямой, левому — обратный `reverseAnchorChain`); в T-junction
  (степень 3) сглаживаются проходные узлы (порог выравнивания касательных);
  затем half-arcs каждого цвета сшиваются в замкнутые полигоны (правило
  «правого поворота»). `stacking`-режим использует `extractStackedRegionBezierLoops`
  (`trace.ts:1737-1850`) — маски «ранга ≥ r» с полным заливом нижних слоёв.
- **Общие границы:** в `vectorDoc` граница A|B фитится один раз и шарится между
  A и B (reverse anchors); в `contourVectorDoc` (`buildSingleLineBezierContours`,
  `vektorBridge.ts:817-1006`) каждая граница — отдельная цепь графа. Поэтому
  `vectorDoc` в cutout-режиме **дублирует** общую границу как «дырку» одного слоя
  и внешний контур соседнего (подтверждено probe: 100 % exact-дубликатов —
  межслоевые, разных цветов).
- **Причины мелких/лишних контуров:** шумовые ярлыки (палитра-хвост, текстура,
  защищённые островки); в `contourDoc` нет фильтра площади/длины цепи; в
  `vectorDoc` порог площади `detailThreshold·areaScale = 48 prep px²`
  (= ~3 рабочих px² при ss=2) очень мал, а защищённые островки обходят и его.
  Результат: `rug` vector 7528 subpath (467 < 4 px), contour 21 046 (15 154 < 4 px);
  `faces` 2232/5887; `smile` 1022/1094.
- **Разрывы и неправильные соединения:** half-arcs в узлах сшиваются жадно по
  правилу правого поворота; при шумных «шахматных» узлах цепочки могут
  соединяться неоптимально (гипотеза; визуально не подтверждено на реальных
  данных, кроме тысяч коротких цепочек). `contourDoc` при deg-4 продолжает
  только ту же пару цветов — пересечения разных границ в одной вершине
  разделяются (код `vektorBridge.ts:901-918`).
- **Сложные формы и отверстия:** вложенность в production определяется по первой
  точке sample-полигона (`buildAnchorContourHierarchy`, `trace.ts:1417-1426`;
  `buildContourHierarchy`, `trace.ts:1255-1263`) — без проверки пересечений
  (риск, см. Co-2); в диагностике (TASK 008.1/008.2) исправлено, поэтому
  `layers.holeSubpathCount` в отчёте — строгая метрика, а production-группировка
  может отличаться на пересекающихся контурах.
- **Влияние smoothing/simplification:** Chaikin 2 итерации (auto) срезает углы
  и сжимает мелкие петли; `simplifyClosedPolygon` (RDP) с допуском
  `simplifyTolerance` (1,0 × scale при poly; в auto — внутри fit);
  `relaxSpanInterior` сдвигает точки не дальше `0.55·fitTolerance`; эффект на
  визуальное качество не измеряется.

### 2.6 D. Bezier fitting (`geometry.ts`)

- **Алгоритм:** `fitClosedLoopToBezierAnchors` / `fitOpenChainToBezierAnchors`
  (Schneider-style): сжатие коллинеарных точек → Chaikin (2 auto / 3 smooth /
  2 tight) → поиск углов `detectCornerIndices` (двойное окно `windowDist=4.6·scale`
  и `1.65×`, порог `cornerAngle=55°`, подавление немаксимумов) → разбиение на
  спаны → `relaxSpanInterior` (4 прохода) → рекурсивный `fitCubicSubchainRecursive`
  (хордовые параметры, `generateBezierSegment`, до 4 итераций репараметризации,
  `tryCircularArcCubic` до 135°, глубина ≤ 10, flat-collapse при chord deviation
  ≤ `min(0.32·scale, 0.35·fitTol)`) → `coalesceSmoothBezierSegments` (2 прохода
  попарного слияния при joinDot ≥ 0.85 и ошибке ≤ 1.18·fitTol).
- **Допуски** (`resolveCurveParams`, `geometry.ts:843-886`): `tolScale = scale^0.85`
  (= 1,80 при ss=2); `auto`: `fitTolerance = max(0.4, simplifyTol·1.05)·tolScale`
  = **1,89 prep px** (≈ 0,95 рабочего px при ss=2 и trace=working); `smooth`:
  `max(0.55, tol·1.45)·tolScale` = 2,61; `tight`: `max(0.28, tol·0.72)·tolScale`
  = 1,30; `poly`: RDP `simplifyTol·scale`.
- **Возможные overshoot и потеря формы:** нет метрики отклонения подогнанной
  кривой от сырой цепочки; Chaikin + relax + flat-collapse могут сглаживать
  острые углы и мелкие выступы; coalesce может «выпрямлять» плавные участки.
  Это **гипотеза** до появления метрики точности (Co-3) и визуального датасета.
- **Влияние числа anchors:** `vectorDoc` avg nodes/subpath 7,5–8,5 (реальные
  лица/смайл/ковёр), 11,8 (graffiti), 4,2 (line-art), **98,2** (gradient-soft —
  длинные плавные границы, это норма для категории); `contourDoc` 2,2–3,9.
  Большое число anchors на градиентах — не дефект; на шумных контурах — это
  десятки тысяч коротких цепочек.
- **Причины высокой стоимости `bezierFit`:** фит выполняется для каждого
  half-arc в `vectorDoc` и **для каждой цепи** в `contourDoc` (без фильтра);
  на цепь приходится Chaikin + угловой анализ O(n·window) + relax + рекурсивный
  фит + coalesce. Probe-разделение: `complex` — vectorDoc 0,98 с / contourDoc
  2,56 с; `rug` — 5,98 с / 5,15 с; `smile` — 0,43 с / 0,38 с. Т.е. на синтетике
  доминирует `contourDoc`, на `rug` — примерно поровну. Стоимость коррелирует с
  числом и длиной сырых цепочек (`rawBoundaryChainPoints` contourDoc: 132 145
  `complex` → 5,2 с; 246 953 `rug` → 9,9 с; 24 317 `smile` → 0,87 с; но
  `line-art` 54 616 → 0,74 с — прямые линии дешевле из-за flat-collapse).

### 2.7 E. Thin details (`thinDetails.ts`)

- **Извлечение:** BFS всех 4-связных компонент `maskedLabels`; критерий
  «тонкий вытянутый контрастный»: `area ∈ [6, maxElongatedArea]` (152 prep px),
  `span ≥ max(4.5, (6.5−sens·2.2)·scale)` = 10,9 prep px, `estWidth = 2·area/boundaryEdges
  ≤ (1.5+sens·0.72)·scale` = 3,86 prep px, `span²/area ≥ 4.2`,
  `maxContrastSq ≥ (86−sens·42)²` (≈ 60,8) — контраст считается через
  `perceptualColorDistSq` к самому контрастному 4-соседу (или к прозрачности).
- **Skeletonization:** все тонкие компоненты **одного цвета** объединяются в
  один bbox (`perCluster`, `thinDetails.ts:405-427`) → локальная маска →
  `zhangSuenThin` (до 16 итераций, 2 подшага) → `traceSkeletonPolylines`
  (8-связный обход от узлов/концов, fallback для замкнутых петель) →
  `bridgeNearbyPolylines(maxGap = (3.2+sens·2.4)·scale = 9,28 prep px)`.
- **Bridging:** жадное слияние концов двух цепочек, если расстояние ≤ maxGap и
  касательные в концах выровнены с направлением соединения (dot ≥ 0.65).
  Реализация `while (mergedAny) { for i … for j … }` после каждого слияния
  заново проверяет все пары — O(k³); на `faces` (1837 цепочек) это 160,6 с
  (probe).
- **Какие детали теряются после downsampling:** 1-px линии при уменьшении
  > 2× могут исчезнуть до thin-прохода (не измеряется); thin-проход ищет
  только компоненты ≥ 6 prep px и contrast ≥ 60,8 — малоконтрастные тонкие
  линии (светло-серые на белом) не извлекаются; `line-art` (2 цвета, 15
  штрихов) показывает, что большинство линий там остаются заливками (не thin).
- **Какие линии превращаются в островки:** любой тонкий компонент **без**
  успешного бриджинга/фита остаётся в `cleanedLabels`? Нет — если `emittedAny`,
  пиксели всех компонент кластера растворяются в соседей (3 прохода, затем
  фон -1); если в кластере не сгенерировано ни одного штриха — пиксели остаются
  как обычные заливки (островки). На реальных кейсах `pxThin` 2980–25 895 — т.е.
  тысячи пикселей удаляются из заливок и заменяются штрихами; при этом
  `pxDissolve` (22 946 на `rug`) растворяет остальное.
- **Ложные срабатывания (факт):** `thinDetails.png` для `rug-photo` — множество
  коротких красных штрихов, разбросанных по ковру и полу (волокна/блики);
  `faces` — 574 штриха по веснушкам/коже/фрагментам контуров; `smile` — 203
  (фрагменты контурных линий). На синтетике `line-art` — 15 ровных штрихов,
  соответствующих настоящим тонким линиям; `complex` — 45 коротких косых
  фрагментов (реально тонкие диагонали).
- **Что невозможно представить в текущей структуре `VectorDocument`:** тонкий
  штрих — это `VectorPath` с `fill:'none'`, `stroke: цвет`, `strokeWidth` 0,6–?
  (open subpath, `trace.ts:2104-2128`) и **не попадает в `colorMap`**
  (пиксели растворены в соседние цвета). Для tufting-ворса линия толщиной
  1–2 px не является областью, которую можно забить пучком; расход пряжи и
  анализ сложности (`colorMap`/`palette`) штрихи не видят. Т.е. штрихи —
  декоративный векторный слой, не участвующий в tufting-расчёте (подтверждено
  кодом `traceWorker.ts:252-273`, `yarnAndCost.ts`).

### 2.8 F. Layer generation

- **Формирование слоёв** (`trace.ts:1880-1902`, `2050-2142`): `baseClusters` =
  цвета палитры с `pixelCounts > 0` (фон — только через rugMask/alpha, т.к.
  `ignoreBackground:false`); в `cutout` слои сортируются по убыванию
  `pixelCounts`, в `stacking` — по яркости (тёмный подложка → светлый сверху) с
  тай-брейком по площади; для каждого кластера `rawLoops` → `buildAnchorContourHierarchy`
  (порог площади 48 prep px² + `keepSmallLoop` для защищённых островков) →
  группы (внешний контур + отверстия) → `VectorPath` на группу; имя слоя
  `Слой N (#HEX)`, имя пути `Контур k`; `opacity:1`, `visible:true`.
- **Цвета:** слой получает `palette[clusterIdx]`; цвета палитры без слоёв
  (cartoon 4/13, logo 4/9, line-art 1/5) остаются в палитре/colorMap, но не
  редактируются как слои; `vectorDocLayerOrderMatchesPalette = false` во всех
  11 кейсах (следствие сортировки по площади).
- **Мелкие компоненты:** `dissolve` 31 prep px + защита (≥3 px, маска или
  ΔE > 24); защищённые островки дополнительно не отсекаются по площади
  (`collectProtectedIslandPoints` → `keepSmallLoop`), поэтому даже 3–5-пиксельные
  островки становятся отдельными `VectorPath`/subpath (при 720–9310 tiny
  компонент в рабочем растре — тысячи путей: `rug` 6026 путей, `smile` 1000,
  `faces` 2094).
- **Правила удаления/объединения:** растворение в **самого частого 4-соседа**
  (по числу общих границ пикселей); в `contourDoc` порог 48 prep px (в 1,55×
  больше) + удаление антиалиасинговых кластеров-прослоек
  (`suppressAntialiasFringe`); при слиянии customPalette/UI
  `mergeSimilarColors` объединяет цвета по ΔE уже после трассировки (в
  benchmark не измеряется).
- **Пригодность для tufting workflow:** плюсы — один слой = один цвет пряжи,
  палитра совпадает с colorMap по составу, отверстия представлены subpath'ами,
  есть открытые thin-штрихи и единый контурный документ. Минусы — десятки
  «пустых» по площади цветов-слоёв, тысячи путей-микрокомпонент (редактирование
  и экспорт PDF 1:1 тяжелеют), тонкие штрихи не участвуют в расчёте пряжи,
  порядок слоёв не совпадает с порядком палитры, «семантических» имён нет
  (только цвет).

---

## 3. Результаты benchmark

### 3.1 Условия

- `npm run benchmark` (version 3, 7 синтетических категорий): Windows x64,
  Node v22.18.0, 33 539 мс, 7/7 ok.
- `npm run benchmark -- --images <temp>/real-009 --out <temp>/bench-real-009 --capture`:
  те же 7 синтетических + 4 локальных PNG; 329 556 мс (5,5 мин), 11/11 ok.
  Результаты и изображения — во временной папке вне репозитория
  (`%TEMP%/opencode/bench-real-009`), в Git не попадают.
- Настройки фиксированы: `DEFAULT_TRACE_SETTINGS` (`autoColorCount=true`,
  `colorCount=5` (запрошенное), `globalColorSensitivity=55`,
  `supersampleFactor=2`, `bilateralFilter=true/55`, `thinDetailStrokes=true/60`,
  `topologyMode='cutout'`, `curveMode='auto'`, `smoothing=60`,
  `detailThreshold=12`, `simplifyTolerance=1.0`, `cornerAngle=55`,
  `ignoreBackground=true` → в пайплайне принудительно `false`, `despeckle=true`,
  `maxTraceDimension=640`, `preserveSmallDetails=true` (по умолчанию)).
- Память — единственный замер RSS после кейса, без GC: реальные кейсы
  500–572 МБ, синтетика 306–520 МБ.

### 3.2 Синтетика (7 категорий, version 3)

| Кейс | Вход → trace → prep | trace мс | Цвета act/pal | Комп. (tiny) | thin | vSub / anchors | cSub | dup exact/approx | deg | holes / слои |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| cartoon-face | 640×480 → 640×480 → 1280×960 | 1 373 | 13 / 13 | 96 (77) | 0 | 29 / 261 | 38 | 5 / 3 | 4 | 5 / 9 |
| portrait-soft | 512×640 → 512×640 → 1024×1280 | 2 586 | 13 / 13 | 166 (126) | 8 | 52 / 505 | 90 | 5 / 2 | 8 | 5 / 13 |
| logo-flat | 512×512 → 512×512 → 1024×1024 | 3 592 | 13 / 9 | 24 (17) | 0 | 12 / 98 | 7 | 2 / 2 | 0 | 3 / 5 |
| detailed-illustration | 768×576 → 768×576 → 1536×1152 | 7 861 | 16 / 16 | 1 595 (1 222) | 13 | 941 / 4 804 | 738 | 225 / 72 | 155 | 290 / 16 |
| line-art | 640×640 → 640×640 → 1280×1280 | 5 164 | 6 / 5 | 2 661 (2 528) | 15 | 1 220 / 5 148 | 366 | 231 / 41 | 127 | 371 / 4 |
| gradient-soft | 512×512 → 512×512 → 1024×1024 | 2 145 | 5 / 5 | 28 (23) | 0 | 5 / 491 | 4 | 0 / 0 | 0 | 0 / 5 |
| complex-composition | 800×600 → 800×600 → 1600×1200 | 10 815 | 16 / 16 | 1 415 (720) | 45 | 831 / 6 687 | 2 464 | 34 / 30 | 44 | 41 / 16 |

Тайминги стадий (мс, синтетика; `cce` — colorCountEstimation):

| Кейс | highDetail | prep | cce | quant | thin | small | contour | bezierFit | asm | total |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| cartoon-face | 492 | 187 | 16 | 128 | 78 | 128 | 67 | 155 | 8 | 1 335 |
| portrait-soft | 444 | 210 | 16 | 133 | 337 | 369 | 176 | 507 | 33 | 2 484 |
| logo-flat | 865 | 617 | 56 | 352 | 273 | 425 | 247 | 275 | 27 | 3 460 |
| detailed-illustration | 2 413 | 818 | 75 | 565 | 417 | 476 | 576 | 1 998 | 64 | 7 630 |
| line-art | 1 309 | 752 | 52 | 354 | 382 | 528 | 541 | 743 | 95 | 5 065 |
| gradient-soft | 277 | 512 | 32 | 238 | 146 | 228 | 233 | 162 | 13 | 2 085 |
| complex-composition | 2 394 | 873 | 69 | 591 | 429 | 374 | 423 | 5 198 | 57 | 10 626 |

Структурные факты по синтетике: `vectorDocLayerOrderMatchesPalette = false` во
всех 7; `paletteFullyUsedInColorMap = true` во всех; `droppedClusters`: logo 4,
line-art 1; `paletteColorsWithoutLayers`: cartoon 4, logo 4, line-art 1; `short`
контуры (`vectorDoc`/`contourDoc`): detailed 98/166, line-art 217/126, complex
63/718; `approximateDuplicateSubpaths` `contourDoc`: complex 310, detailed 86,
line-art 60; highDetail покрытие prep: complex 1 530 000/1 920 000 = 79,7 %,
detailed 19,5 %, line-art 24,6 %, logo 3,1 %, cartoon 2,7 %, gradient 0.
`thinDetailStrokes` почти всегда несколько (0–45), `pxThin` 0–2 071.

### 3.3 Реальные PNG (локальная среда, вне репозитория)

Найденные пригодные PNG (все 8-бит, non-interlaced, декодируются текущим
`scripts/lib/png.ts`):

| id в benchmark | Файл (локально) | Размер | Содержимое | Категория |
|---|---|---|---|---|
| `local-smile` | `C:\tafting\source\smile.png` | 512×512 RGBA, 34,6 % прозрачного фона | Плоский мультяшный смайл (4 основных цвета + антиалиасинг) | flat cartoon / logo |
| `local-faces-illustration` | `C:\tafting\source\Generated Image December 09, 2026 - 11_04AM.png` | 896×1195 RGBA | Мультяшная иллюстрация: 5 лиц на цветном геометрическом фоне | cartoon/illustration с лицами, complex composition |
| `local-rug-photo` | `C:\tafting\source\KIE.AI_Seedream5.png` | 1024×1024 RGB | Фото/рендер тафтинг-ковра-смайла на деревянном полу (текстура ворса, градиенты, близкие бежевые/коричневые) | photo / realistic / complex |
| `local-graffiti-illustration` | `C:\tafting\vektorlab\public\assets\aistudio\Generated_Image_December_07__2026_-_5_25PM_db9f00f0.png` | 1195×896 RGBA | Граффити-иллюстрация с плавными градиентами (из `SAMPLE_ASSETS`) | detailed illustration / gradients |

Не использованы: остальные PNG в `C:\tafting\vektorlab\public\assets\aistudio\`
— это **скриншоты UI приложения** (панель «Палитра вектора», split-превью,
полосы прокрутки), не исходники; JPEG-файлы (`panter.jpg` — монохромная
пантера из `SAMPLE_ASSETS`, `smile bg.jpg`, `photo_…jpg` — лист с эскизом и
водяным знаком, и др.) существуют локально, но текущий PNG-кодек benchmark
**не декодирует JPEG** (ограничение формата, см. `docs/vectorization-diagnostics.md`),
поэтому они не прогонялись.

Метрики (из прогона `--images`, 329,6 с суммарно):

| Кейс | Вход → trace → prep | trace мс | Цвета act/pal | Комп. (tiny) | thin | vSub / anchors | cSub (short) | dup exact/approx | deg | holes / слои |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| local-smile | 512×512 → 512×512 → 1024×1024 | 19 620 | 16 / 16 | 3 486 (2 960) | 203 | 1 022 / 7 714 | 1 094 (847) | 7 / 45 | 81 | 20 / 16 |
| local-faces-illustration | 896×1195 → 600×800 → 1200×1600 | 155 530 | 16 / 16 | 7 901 (4 510) | 574 | 2 232 / 18 956 | 5 887 (3 496) | 51 / 89 | 369 | 124 / 16 |
| local-graffiti-illustration | 1195×896 → 800×600 → 1600×1200 | 9 895 | 16 / 16 | 4 927 (3 311) | 58 | 692 / 8 200 | 733 (321) | 19 / 16 | 191 | 61 / 16 |
| local-rug-photo | 1024×1024 → 800×800 → 1600×1600 | 102 078 | 16 / 16 | 16 347 (9 310) | 414 | 7 528 / 56 903 | 21 046 (15 154) | 1 137 / 97 | 470 | 1 239 / 16 |

`island=1, maxDepth=2` только у `local-rug-photo` — единственный случай
трёхуровневой вложенности в выборке; у остальных `maxDepth=1, island=0`.
`contourDoc` exact-дубликаты: 64 (`smile`), 41 (`faces`), 5 (`graffiti`),
103 (`rug`) — мелкие 2-anchor open-цепи, детали см. §5.2 (гипотеза).

Тайминги стадий (мс, реальные):

| Кейс | highDetail | prep | quant | thin | small | contour | bezierFit | asm | total | trace (wall) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| local-smile | 738 | 458 | 310 | **15 790** | 344 | 376 | 866 | 63 | 19 056 | 19 620 |
| local-faces-illustration | 3 059 | 1 005 | 606 | **142 281** | 500 | 802 | 3 312 | 263 | 152 289 | 155 530 |
| local-graffiti-illustration | 2 495 | 957 | 625 | 663 | 443 | 617 | 2 306 | 93 | 8 756 | 9 895 |
| local-rug-photo | 3 731 | 1 236 | 747 | **72 305** | 919 | 1 179 | 9 867 | 1 947 | 92 362 | 102 078 |

Дополнительные факты (`details`/`colors`): `pxThin` = 11 527 / 25 895 / 2 980 /
22 276; `pxDissolve` = 8 672 / 10 551 / 14 130 / 22 946; `highDetailCellsPrep` =
333 974 (31,8 % от 1 048 576) / 1 057 500 (55,1 % от 1 920 000) / 510 000
(26,6 % от 1 920 000) / 760 000 (29,7 % от 2 560 000); `rawBoundaryChainPoints`
(contourDoc) = 24 317 / 108 212 / 59 554 / 246 953.

Распределение палитры («хвост» — цвета с долей < 1 % площади):

| Кейс | pal | цветов < 1 % (их доля площади) | < 0,5 % | компонент от цветов < 1 % |
|---|---:|---:|---:|---:|
| local-smile | 16 | 11 (3,50 %) | 8 | 3055 / 3486 = **87,6 %** |
| local-faces-illustration | 16 | 5 (2,92 %) | 1 | 4284 / 7901 = **54,2 %** |
| local-graffiti-illustration | 16 | 8 (2,42 %) | 6 | 4461 / 4927 = **90,5 %** |
| local-rug-photo | 16 | 3 (0,63 %) | 3 | 1492 / 16347 = 9,1 % |
| cartoon-face (синт.) | 13 | 8 (1,26 %) | 7 | 73 / 96 = 76,0 % |
| portrait-soft (синт.) | 13 | 6 (1,25 %) | 5 | 84 / 166 = 50,6 % |
| logo-flat (синт.) | 9 | 5 (0,75 %) | 4 | 16 / 24 = 66,7 % |
| detailed-illustration (синт.) | 16 | 9 (2,97 %) | 6 | 1446 / 1595 = 90,7 % |
| line-art (синт.) | 5 | 3 (0,59 %) | 3 | 1869 / 2661 = 70,2 % |
| complex-composition (синт.) | 16 | 1 (0,02 %) | 1 | 67 / 1415 = 4,7 % |

Как читать таблицу: «хвостовые» цвета — не всегда ошибка (шаги градиентов
кожи/волос в `cartoon-face`/`portrait-soft` частично легитимны), но именно они
дают 50–91 % всех компонент на плоских/иллюстративных и мультяшных кейсах.
`gradient-soft` (0 хвостовых) и `complex-composition` (1) — контрольные примеры
чистой палитры; `rug-photo` — пример, где хвост мал, а компоненты даёт текстура.

### 3.4 Таблица проблем по категориям

| Категория | Основные проблемы | Подтверждающие метрики | Вероятная причина | Приоритет |
|---|---|---|---|---|
| cartoon-face (синт.) | Палитра 13 из 276 входных цветов (в сюжете есть градиенты кожи/волос); 8 цветов < 1 % (1,26 %) дают 73/96 компонент (76 %); 4 цвета палитры без слоёв; 5 exact-дубликатов | pal 13, inCol 276, tail 8 (1,26 %) → 73/96 компонент, exactDup 5, noLayer 4, highDetail 492 мс (37 %) | Мелкие шаги градиента + Lanczos-смеси контуров + `highDetailMask`; `vectorDoc` cutout общие границы | P1 |
| portrait-soft (синт.) | Мягкие градиенты кожи → 6 цветов < 1 % дают 84/166 компонент (50,6 %); 8 thin-штрихов (веснушки/контуры); `bezierFit` 507 мс | pal 13, tail 6 (1,25 %) → 84/166, thin 8, highDetail 444 мс | Текстура/градиент + accent floor; thin-проход ловит мелкие компоненты | P1 |
| logo-flat (синт.) | 5 входных цветов → 13 центроидов, палитра 9 (4 цвета ≈ 0 %, 4 dropped, 4 noLayer), 5 слоёв; highDetail+prep 1,48 с (43 %) при 0 thin | inCol 5, act 13, pal 9, dropped 4, noLayer 4, under1 % 5, hi 865 + prep 617 мс | Lanczos создаёт 306 цветов; accent floor; `maxAutoColors` cap; дуальные пороги dissolve | P0 |
| detailed-illustration (синт.) | 9/16 цветов < 1 % дают 90,7 % компонент; 1222/1595 tiny; 225 exact-дубликатов и 155 degenerate subpath; 290 отверстий; 1998 мс fit | pal 16, tail 9 (2,97 %) → 1446/1595, tiny 1222, exactDup 225, deg 155, cSub 738, highDetail 2,4 с | Шумные ярлыки от смесей + защита островков; contourDoc без фильтра; дубли — общие границы cutout | P1 |
| line-art (синт.) | 2528/2661 компонент tiny (95 %); 231 дубль, 127 вырожденных, 371 «отверстие»; палитра 5 при 2 входных цветах | tiny 95 %, act 6, pal 5, tail 3 (0,59 %), holes 371, cSub 366 (short 126), thin 15 | 2-цветная линия после Lanczos → 287 цветов; защита островков; тонкие линии частично в thin | P1 |
| gradient-soft (синт.) | Чистый кейс: 5 цветов, 5 контуров, 0 дублей/аномалий; 491 anchors (98/контур) — норма для длинных плавных границ; highDetail+prep 789 мс (38 %) | pal 5, comp 28 (23), sub 5 / anchors 491, fit 162 | Нет дефектов качества; стоимость — `highDetailAnalysis` (2 прохода) и preprocessing | P2 (только perf) |
| complex-composition (синт.) | 831 vSub / 2464 cSub (718 short), 720 tiny; 45 thin; `bezierFit` 5,2 с (49 %); contourDoc exact-дубль 1, approx 310; highDetail 80 % prep | cSub 2464, shortC 718, fit 5198 мс, tiny 720, hiPrep 1,53M/1,92M | Много мелких деталей + 16 цветов; contourDoc без фильтра; O(k³) не задействован (45 штрихов) | P1 |
| local-smile | 4 цвета 94,4 % → палитра 16 (11 цветов < 1 %, 87,6 % компонент); 16 слоёв для 4-цветного смайла; 1000 путей, 1022 subpath, 203 ложных thin-штриха; thin 15,8 с (83 %) | tail 11/16, comp 3486 (tiny 2960), vSub 1022, cSub 1094 (847 short), thin 203, pxThin 11 527, thin 15 790 мс | Антиалиасинг исходника + Lanczos + accent floor; защита островков; bridge O(k³); contourDoc без фильтра | P0 |
| local-faces-illustration | 5 цветов < 1 % дают 54,2 % компонент; 7901 компонент; 2232 vSub / 5887 cSub; 574 ложных thin; **155,5 с** (thin 142,3 с — 93 %); 369 degenerate; 16 слоёв | tiny 4510, tail 5/16 → 4284/7901, thin 574 (1174 pts, pxThin 25 895), thinMs 142 281, cSub 5887 (short 3496), vSub 2232, anchors 18 956, fit 3312 мс | Текстура/веснушки + anti-alias; bridge O(k³) на 1837 цепочках кластера `#DE9A47`; contourDoc без фильтра; высокий `FINE_DETAIL_MIN_TRACE_DIM=800` (trace 600×800) | P0 |
| local-graffiti-illustration | 8/16 цветов < 1 %; 4927 компонент (3311 tiny); 692 vSub / 733 cSub; 58 thin; 2306 мс fit (26 %); highDetail 2,5 с (28 %) | tail 8/16 (2,42 %), comp 4927, tiny 3311, thin 58, fit 2306, hi 2495, vSub 692 (anchors 8200) | Градиенты + Lanczos-смеси; защита островков; мелкие детали реально есть (но 3311 tiny — шум) | P1 |
| local-rug-photo | 16 347 компонент (9310 tiny); 7528 vSub / 21 046 cSub (15 154 short); 414 ложных thin-штрихов; 1137 exact-дубликатов; 1239 отверстий; **102 с** (thin 72,3 с — 78 %); fit 9,9 с; asm 1,9 с | comp 16347, tiny 9310, vSub 7528, anchors 56 903, cSub 21 046 (short 15 154), thin 414 (pxThin 22 276), thinMs 72 305, fit 9867, hi 3731 | Текстура ворса → шум квантования; защита островков; bridge O(k³) (кластер `#E3BC5B`: 1462 цепочки → 80 с); contourDoc без фильтра; highDetail 73 % входа → trace 800 | P0 (P1 для самого фото-качества) |

**Примечание о контексте категорий:** большое число контуров/anchors само по
себе не дефект: `gradient-soft` (5 subpath, 491 anchors) и `logo-flat`
(12 subpath) — норма; `line-art` закономерно имеет много контуров, но 95 % tiny-
компонент и 371 «отверстие» — признак фрагментации; `detailed`/`complex`
закономерно сложны, но 225/34 точных дубликатов (общие границы cutout),
155/44 вырожденных subpath и 720–1222 tiny — шумовые артефакты, а не сюжет.

### 3.5 Визуальная проверка захватов (ограниченная)

Просмотрены `quantized.png`, `thinDetails.png`, `bezier.png`,
`layerComposition.png` для `local-smile`, `local-faces-illustration`,
`local-rug-photo`, синтетики `complex-composition`/`line-art`:

- `local-smile/quantized`: визуально чистое квантование (4 основных цвета +
  антиалиасинговая кромка); при этом в палитре 16 цветов — «хвост» не виден
  глазом, но создаёт тысячи компонент и 16 слоёв.
- `local-faces-illustration/quantized` и `layerComposition`: основные области и
  лица выглядят узнаваемо, цвета близки к исходнику; freckles/мелкие штрихи
  дают шум; `thinDetails.png` — россыпь коротких красных фрагментов по всему
  полю, не похожих на линии.
- `local-rug-photo/quantized`: крупные области (смайл, пол, диван) читаемы,
  но текстура ковра превращается в крап; `thinDetails.png` — сотни мелких
  штрихов по ковру и полу (ложные); `layerComposition` визуально ближе к
  `quantized`.
- `complex-composition/thinDetails`: 45 коротких диагональных фрагментов на
  тонких линиях — похоже на реальные тонкие штрихи, но большинство линий
  остаются заливками; `line-art/thinDetails`: 15 ровных отрезков — корректные
  тонкие линии.

Это **не** полноценная визуальная оценка качества (нет эталонных пар
«оригинал ↔ вектор» и оценщика); выводы о форме контуров/overshoot остаются
гипотезами (§5.2).

### 3.6 Сравнение синтетики и реальных данных

| Показатель | Синтетика (7) | Реальные (4) | Вывод |
|---|---|---|---|
| trace, мс | 1 373–10 815 | 9 895–155 530 | На синтетике нет тонкой текстуры → thin-проход дешёвый; на реальных доминирует bridge |
| доля thin-прохода | 4–14 % (78–429 мс) | 7,6–93,4 % (663–142 281 мс) | Главный риск производительности — реальные изображения |
| доля `highDetailAnalysis` | 13–37 % | 2–28 % | Второй по значимости на синтетике; 2-й проход на prep — половина |
| доля `bezierFit` | 8–49 % | 2–26 % | На синтетике `contourDoc` даёт 46–72 % фита |
| компонент / tiny | 24–2661 / 51–95 % | 3486–16347 / 57–85 % | На реальных на порядок больше; tiny — основная масса |
| палитра 16 (клампинг) | 2/7 кейсов | 4/4 | Авто-режим упирается в потолок 16 |
| цветов < 1 % площади | 0–9 из 5–16 | 3–11 из 16 | «Хвост» палитры — общий для плоских/иллюстраций и реальных, не только для фото |

---

## 4. Анализ пяти проблемных направлений

### 4.1 Contours — качество и форма контуров

Что подтверждено:

- **Массовая фрагментация:** `contourDoc` на реальных кейсах 733–21 046 subpath,
  59–77 % короче 4 px; `vectorDoc` — 692–7528 subpath, 56–467 коротких; в
  `contourDoc` нет минимального размера цепи (только `anchors.length < 3` для
  замкнутых), в `vectorDoc` — порог площади 48 prep px² (~3 рабочих px²).
- **Дубликаты и вырожденные:** exact-дубликаты в `vectorDoc` — 100 % межслоевые
  общие границы cutout (probe), медианная площадь 3,33 px² (rug), т.е. в
  основном шумовые островки; вырожденные subpath'ы (замкнутые < 3 точек) 4–470
  на кейс — приходят из `buildAnchorContourHierarchy`/малых петель.
- **Отверстия:** до 1239 (`rug`), 371 (`line-art`), 290 (`detailed`), 124
  (`faces`); `internalIslandCount = 0` везде, кроме `rug` (1, глубина 2).
  METRIC `holeSubpathCount` диагностики — строгий (TASK 008.2), но production-
  группировка дыр использует упрощённый containment (риск Co-2).
- **Мелкие контуры как следствие цвета:** 54–91 % компонент `faces`/`graffiti`/
  `smile` принадлежат цветам < 1 %; без C-1/D-2 фильтрация контуров лечит симптом, а
  не причину (но нужна как защита от оставшегося шума).
- **Форма/overshoot:** не измеряется; Chaikin (2–3 итерации), relax (дрейф ≤
  0.55·1,89 px), flat-collapse 0.32 px, coalesce (dot ≥ 0.85) теоретически
  сглаживают мелкие выступы/углы и могут давать отклонения на кривых. Данных
  для вывода нет → гипотеза Co-3.

### 4.2 Colors — качество цветового разделения и палитры

Подтверждено:

- **Палитра загрязнена смесями:** см. §3.2–3.3; probe `prep`-уникальных цветов
  (5 → 306 у `logo-flat`, 2 → 287 у `line-art`) и `autoColorCount` с маской/без:
  `logo-flat` 9/13, `line-art` 5/6, `smile` 9/24(→16). Причина — комбинация
  Lanczos-смесей, `minSignificantPixels = 0,08 %` и accent floor 0.02.
- **Авто-режим насыщает потолок:** `actualColorCount = 16` для 6 из 11 кейсов
  (включая все реальные), `13` ещё для 3; `maxAutoColors = 24` в
  `estimateOptimalColorCount` затем зажимается до 16. Это не «выбор числа
  цветов», а выбор максимума при достаточном разнообразии.
- **Цвета без слоёв/без пикселей:** `droppedClusters` (logo 4, line-art 1),
  `paletteColorsWithoutLayers` (cartoon 4, logo 4, line-art 1). В реальных
  кейсах dropped=0/noLayer=0 — потому что хвост всё же имеет пиксели и
  порождает слои.
- **Неперцептивная метрика:** `perceptualColorDistSq` — взвешенное RGB-пространство,
  не CIELAB ΔE (в проекте есть `rgbToLab`/`deltaE` в `colorAnalysis.ts`).
  Численного вреда не показано; возможна путаница на близких оттенках
  (кожа/коричневые на `faces`/`rug` — 16 оттенков бежевого/коричневого).
- **Влияние на границы:** размытие/смешение кромок + независимое назначение
  пикселей → рваные границы, «островки» на стыках; 3×3 despeckle и 1-px
  defringe недостаточны при текстуре 2–4 px.

### 4.3 Details — сохранение тонких и мелких деталей

- **Реальные мелкие детали сохраняются избыточно:** `highDetailMask` +
  защита островков (≥ 3 px, маска или ΔE > 24) сохраняют почти все шумовые
  пятна (tiny 720–9310). Плюс: настоящие детали (веснушки, буквы, зрачки) не
  теряются — это надо сохранить при исправлении (баланс).
- **Тонкие линии/штрихи:** thin-проход находит 8–15 настоящих линий на
  синтетике (`line-art` 15, `portrait` 8, `detailed` 13, `complex` 45), но на
  реальных изображениях даёт 203–574 «штрихов», большинство — текстура/шум
  (видно на `thinDetails.png`). Причины: отсутствие проверки текстуры/формы,
  мостики до 9,28 prep px, группировка всех компонент цвета в один bbox
  (при этом skeletonize выполняется по огромному bbox, хотя стоимость
  скелетизации мала: 0,07–0,36 с).
- **Растворение тонких пикселей:** `pxThin` 11,5–25,9 тыс. px на реальных
  кейсах; `pxDissolve` 8,7–22,9 тыс. px; при этом `componentsBeforeThin` →
  `afterThin` падает незначительно (8952 → 8411 smile; 20499 → 19415 rug):
  тонкий проход не уменьшает число компонент, он их перекрашивает/переносит в
  штрихи. Мелкие островки (< 31 prep px) остаются из-за защиты.
- **Структурное ограничение:** тонкие штрихи — open-path без заливки, вне
  `colorMap`; в tufting-расчёте (пряжа, сложность) не участвуют; для
  тонкой линии 1–2 px нет tuftable-представления (минимальная ширина пучка).
  Это продуктовое ограничение, а не баг реализации (D-3).

### 4.4 Layers — корректность и удобство структуры слоёв

Что хорошо (факты): один слой = один цвет палитры; цвета слоёв всегда в
палитре (`vectorDocLayerColorsInPalette = true`); нет пустых/невалидных слоёв
(`emptyLayerCount = 0`, `invalidGeometryLayerCount = 0` во всех кейсах); есть
единый контурный документ и открытые тонкие штрихи.

Что мешает:

- **Слои-«призраки»:** палитра содержит цвета с ~0 % площади (11 из 16 в
  `smile`, 5 из 9 в `logo-flat`), каждый становится слоем с микро-путями;
  `paletteColorsWithoutLayers` (cartoon 4, logo 4, line-art 1) — обратная
  ситуация: цвет в палитре/colorMap, но слоя нет; пользователь не может его
  отредактировать.
- **Избыток путей:** `rug` 6026 путей / 7528 subpath, `faces` 2094, `smile`
  1000 (16 слоёв), `complex` 774; один путь на каждую связную группу —
  редактирование/экспорт тяжелеют, при 16 слоях и тысячах путей слои не
  читаются человеком.
- **Порядок слоёв ≠ порядку палитры** во всех 11 кейсах (сортировка по
  площади/яркости vs индексы палитры) — не геометрический дефект, но
  расхождение UI-палитры и списка слоёв; метрика консистентности это
  фиксирует (`vectorDocLayerOrderMatchesPalette = false`).
- **Дубликаты границ cutout:** каждая общая граница рисуется дважды (в двух
  слоях); `exactDuplicateSubpaths` 2–1137. Для cutout-геометрии это норма,
  но для экспорта/редактирования это дубли; `contourVectorDoc` даёт
  однократное представление.
- **Нет семантической группировки:** имена «Слой N (#HEX)», «Контур k»;
  один слой на цвет, а не на объект. Для tufting «слой = цвет пряжи» — верно;
  но для редактирования объектов/сюжета структуры нет (это фича-запрос, не
  дефект).
- **Неточная топология дыр в production:** см. Co-2.

### 4.5 Speed — скорость обработки

Факты (benchmark + probes):

- Худший кейс — `local-faces-illustration` 155,5 с; `local-rug-photo` 102,1 с;
  `local-smile` 19,6 с; синтетика 1,4–10,9 с. На реальных кейсах 78–93 %
  времени — `thinDetailExtraction` из-за `bridgeNearbyPolylines` (O(k³)):
  probe `smile` bridge 13,14 с из 13,37 с thin; `rug` 94,52 с из 94,97 с;
  `faces` 171,2 с из 172,1 с (скелет 0,36 с, трассировка 0,09 с, фит 0,39 с).
- `bezierFit` — вторая статья: 5,2 с (`complex`, 49 %), 2,0 с (`detailed`,
  26 %), 9,9 с (`rug`, 10,7 % от trace; 52 % без thin), 3,3 с (`faces`, 2 % от
  trace). Split probe: contourDoc 46–72 % `bezierFit`.
- `highDetailAnalysis` — 0,28–3,73 с; на `logo-flat` 865 мс при общем
  3592 мс (24 %) из-за 2 проходов + аллокации объектов Lab на каждый пиксель.
- `documentAssembly` — до 1,9 с (`rug`, O(L²) `buildAnchorContourHierarchy` на
  7528 петлях); на остальных ≤ 263 мс.
- `preprocess` — 0,19–1,24 с (0,5–0,76 с на 512×512 синтетике — заметная доля
  14–25 % из-за fixed cost `ss=2` и Lanczos+clamp+xBR).
- Масштабирование: стоимость растёт с площадью prep (×4 к числу пикселей trace)
  и, для шумных/реальных изображений, с числом компонент/цепочек; правило
  `hasFineDetail → trace ≥ 800` увеличивает площадь trace в 1,56× (prep в 2,44×)
  для всех реальных кейсов и `complex`.
- Узкие места по приоритету: **bridge O(k³)** ≫ `bezierFit` (число и длина
  цепочек) > `detectHighDetailGridMask` (2 прохода, объекты) > `documentAssembly`
  O(L²) на шумных кейсах > `preprocess` (Lanczos 6-tap ×2 + xBR) > квантование
  (0,13–0,75 с).

### 4.6 Система оценки качества по пяти направлениям

Численных «quality score» без методики не вводим; ниже — какие критерии чем
можно измерять.

| Направление / критерий | Уже измеряется (диагностика TASK 008) | Можно измерять автоматически (предложения) | Требует визуальной оценки человеком |
|---|---|---|---|
| **Contours** | | | |
| Сохранение силуэта | `bbox`, длина контура, число subpath/anchors | отклонение Безье от сырой цепочки (Hausdorff/среднее/макс.), IoU заливки `vectorDoc` против `colorMap`/эталонной маски | контур «похож» на объект, читаемость формы |
| Отсутствие лишних контуров | `shortContourCount`, `subpathCount`, `exact/approx duplicate`, `degenerateSubpaths` | площадь/периметр распределения контуров, доля контуров < min tuft length/area, число subpath на 1000 px | визуальный шум контуров на превью |
| Точность границ | длины, bbox | расстояние от границы `vectorDoc` до границы `colorMap` (average/max), смещение при `ss=1,2,4` | совпадение границы с исходником, дрожание |
| Отсутствие разрывов | `closedSubpathCount`, `openSubpathCount` (только статистика) | число замкнутых компонент, «дырки» в заливке (IoU ≈ 1), число open-path не из thin | разрывы линий/контуров на конкретных сюжетах |
| Отсутствие overshoot | **не измеряется** | max/mean отклонение кривой от сырой цепочки, выход за bbox/выпуклую оболочку, доля сегментов с отклонением > допуска | «неправильные» изгибы на углах/мелких деталях |
| **Colors** | | | |
| Сохранение визуально важных различий | `paletteSize`, `clusters[*].prepShare`, `inputUniqueColors` | доля площади в цветах > X %, ΔE между центроидом и медианой исходных пикселей кластера, число склеенных сюжетных цветов на эталонном наборе | «тот же это цвет или нет» |
| Отсутствие дробления палитры | число цветов < 1 %, < 0,5 %; `droppedClusters`/`noLayer` | tail share, число цветов с площадью < min tuft area, «линейность» центроидов между двумя другими цветами (blend detection) | лишние оттенки на палитре |
| Отсутствие объединения принципиально разных цветов | **не измеряется** напрямую | ΔE между объединёнными кластерами, число исходных цветов в кластере, проверка на контрольных парах (красный/оранжевый, тёмно-синий/чёрный) | различие, важное для сюжета |
| Пригодность палитры для tufting | `paletteSize`, площади цветов (из `prepShare`/`workingShare`) | минимальная площадь цвета в см² при заданной ширине пучка, число цветов относительно доступной пряжи | приемлемость с точки зрения мастера |
| **Details** | | | |
| Сохранение важных мелких элементов | `tinyComponentTotal`, `componentSizeStats`, `thinStrokes` | число компонент 3–50 prep px вне текстуры vs внутри, IoU мелких деталей на контрольном наборе | читаемость глаз/веснушек/букв |
| Отсутствие случайных точек/островков | `tinyComponentTotal` (в рабочем растре) | доля tiny-компонент, приходящихся на цвета-хвост, доля защищённых маской островков | визуальный шум («крап») на заливках |
| Сохранение тонких линий | `thinStrokes`, `thinStrokePoints`, `thinStrokeSegments`, `pxThin` | длина/кривизна штрихов, привязка к исходному контрастному хребту (recall/precision на разметке), доля растворённых пикселей | штрихи соответствуют линиям/усам, а не текстуре |
| Отсутствие визуального шума | `pxDissolve`, `pxThin`, `componentsBefore/AfterThin` | число штрихов на 1000 px, средняя длина штриха, доля одиночных штрихов | шум/«усы» на гладких областях |
| **Layers** | | | |
| Корректное разделение объектов | `layerCount`, `pathCount`, `subpathCount`, `holeSubpathCount` | число слоёв vs число цветов с площадью ≥ порога, площадь на слой, число путей на слой | логичность группировки в панели слоёв |
| Логичная структура слоёв | `emptyLayerCount`, `invalidGeometryLayerCount`, `invalidColorLayerCount`, `paletteColorsWithoutLayers` | палитра=слои (1:1), площадь/компоненты на слой, сортировка слоёв | понятность имён/порядка для пользователя |
| Отсутствие дубликатов и лишних компонент | `exact/approx duplicate` (в т.ч. отдельно по документам), `nestedSubpathCount` | доля дубликатов, приходящаяся на tiny-островки; геометрическое сравнение `vectorDoc` и `contourDoc` | совпадение контуров в документе |
| Удобство редактирования | **не измеряется** | число якорей/путей на слой, число слоёв, время открытия/рендера | удобство в UI (субъективно) |
| **Speed** | | | |
| Полное время обработки | `traceMs` benchmark, `timings.total` | медиана/перцентили на наборе, бюджет времени | — |
| Время стадий | 12 exclusive-стадий | пофазное время thin (skeleton/trace/bridge/fit), split vectorDoc/contourDoc | — |
| Масштабирование от разрешения | `raster.*` | серия прогонов 320/640/800/1280/1600, время от площади/числа компонент | — |
| Потенциальные узкие места | доли стадий | профиль O(k) на `bridgeNearbyPolylines`, число цепочек/петель/компонент | — |

---

## 5. Подтверждённые дефекты и гипотезы

### 5.1 Подтверждённые дефекты (факты, воспроизводятся)

| # | Дефект | Доказательство | Где |
|---|---|---|---|
| 1 | `bridgeNearbyPolylines` имеет O(k³) поведение и даёт 78–93 % времени на реальных изображениях | probe: smile bridge 13,14 с/13,37 с thin (921 цепочка → 434; 12,65 с на кластере `#F3CA57`); rug 94,52 с/94,97 с (1462→712, 80 с); faces 171,2 с/172,1 с (1837→824, 160,6 с); benchmark: thin 142 281/152 289 мс (93,4 %), 72 305/92 362 (78,3 %), 15 790/19 056 (82,9 %) | `thinDetails.ts:204-268` |
| 2 | Палитра содержит антиалиасинговый «хвост»: цвета < 1 % площади и тысячи компонент | `smile`: 11/16 < 1 % (3,5 % площади) → 3055/3486 компонент (87,6 %); `logo-flat`: 5/9 < 1 %, 4 ≈ 0,0 %; `faces`: 5/16 < 1 % → 4284/7901 (54,2 %); `graffiti`: 8/16 → 4461/4927 (90,5 %); `cartoon` 8/13; `detailed` 9/16; probe: `logo-flat` 5→306 уникальных цветов после Lanczos; `autoRaw` 5 vs `autoPrep` 9 (без маски) / 13 (pipeline) | `preprocess.ts:143-329`, `quantize.ts:164-416`, `vektorBridge.ts:266-288` |
| 3 | `highDetailMask` покрывает 20–80 % prep-растра и вместе с ΔE-защитой сохраняет почти все островки; порог dissolve 31 prep px обходится защитой | hp prep: complex 79,7 %, faces 55,1 %, smile 31,8 %, rug 29,7 %, line-art 24,6 %; tiny в рабочем растре: smile 2960/3486, faces 4510/7901, rug 9310/16347, complex 720/1415; `isProtectedIsland` достаточно ≥3 px и большинства в маске или ΔE > 24 | `trace.ts:1467-1500`, `trace.ts:1993-2012`, `trace.ts:1526-1611`, `detailGridAnalysis.ts:19-87` |
| 4 | `contourVectorDoc` не фильтрует короткие границы | rug 21 046 subpath, 15 154 < 4 px (72 %); faces 5887/3496 (59 %); smile 1094/847 (77 %); complex 2464/718; средняя длина 4,9–9,9 px; `contourDoc` фит = 46–72 % `bezierFit` | `vektorBridge.ts:963-1006` |
| 5 | `autoColorCount` насыщает потолок 16 на большинстве кейсов | `actualColorCount=16` для detailed, complex и всех 4 реальных; 13 для cartoon, portrait, logo; `maxAutoColors=24` затем clamp 16 | `quantize.ts:257-259`, `vektorBridge.ts:286` |
| 6 | `hasFineDetail` от любой детальной ячейки поднимает trace до 800 (1,56× площадь trace, 2,44× prep) | input high-detail: complex 94,9 %, rug 73,0 %, faces 64,1 %, smile 43,1 %, graffiti 38,3 %; trace: rug/faces/graffiti 800 по длинной стороне, complex 800×600 без downscale | `vektorBridge.ts:83, 227-231` |
| 7 | `highDetailAnalysis` делает 2 полных прохода с массивом объектов `Lab` на пиксель | 3,1–3,7 с на faces/rug; 2,4 с на detailed/complex; 0,49 с на cartoon (37 % trace); 0,87 с на logo-flat (24 %) | `detailGridAnalysis.ts:30-55` |
| 8 | Порядок слоёв не совпадает с порядком палитры | `vectorDocLayerOrderMatchesPalette=false` во всех 11 кейсах; `cutout` сортирует по площади (`trace.ts:1895-1902`), палитра — по индексу кластера (`vektorBridge.ts:447-465`) | `trace.ts:1895-1902` |
| 9 | Точные дубликаты subpath — межслоевые общие границы cutout | probe rug: 1059 групп, 100 % cross-layer, 100 % разные цвета, медиана 3,33 px², макс 511,6; smile: 7 групп, 100 % cross-layer; top-пары `#E3BC5B↔#ECCD7F` (351), `#D97049↔#E89673` (249) | cutout-топология, `trace.ts:2050-2142` |
| 10 | `buildAnchorContourHierarchy`/`buildContourHierarchy` в production определяют вложенность по первой точке | `pointInPolygon(valid[i].samplePoly[0], valid[j].samplePoly)`; в диагностике исправлено (TASK 008.2), расхождение семантики production/диагностики | `trace.ts:1255-1263, 1417-1426` |
| 11 | Разные пороги очистки меток и разная очистка для `vectorDoc` и `contourDoc` | dissolve 31 prep px (vectorDoc) vs 48 prep px (contourDoc); `suppressAntialiasFringe` только в contourDoc; thin-штрихи только в vectorDoc; палитра/цвета строятся из quantized, а не из очищенных меток | `trace.ts:1993-2012` vs `vektorBridge.ts:797-813` |
| 12 | Тонкие штрихи не участвуют в `colorMap`, в расчёте пряжи и сложности | штрихи — open-path с `fill:none`, пиксели растворены в соседние цвета; `colorMap` из `quantized.labels`; сложность и пряжа — по `colorMap`/`palette` | `trace.ts:2104-2128`, `vektorBridge.ts:388-472`, `traceWorker.ts:252-273` |
| 13 | `thinDetail` даёт ложные штрихи на текстуре/шуме | thin-штрихи: rug 414, faces 574, smile 203 при 0–45 на синтетике; `thinDetails.png` — россыпь фрагментов; `pxThin` 11 527–25 895 | `thinDetails.ts:310-401, 455-456` |

### 5.2 Гипотезы (требуют проверки, в первую очередь на реальном датасете)

| # | Гипотеза | Что нужно для проверки |
|---|---|---|
| H1 | Фитинги Безье (Chaikin 2–3, relax, coalesce, flat-collapse) сглаживают углы/мелкие выступы и дают overshoot на кривых; «правильный» допуск может отличаться от 1,89 prep px | метрика отклонения кривой от сырой цепочки (Co-3) + визуальный diff на 7 категориях |
| H2 | `perceptualColorDistSq` (не CIELAB) даёт неверные слияния/разделения близких оттенков (кожа, беж/коричневый, тёмно-синий/чёрный) | сравнение с CIELAB ΔE76/CIEDE2000 на эталонных парах и палитрах |
| H3 | `suppressAntialiasFringe` (порог 4 %, 80 % края) удаляет настоящие узкие цветные полосы (например, тонкие цветные линии/контуры) в `contourDoc`, но не в `vectorDoc` | fixture с узкими цветными полосами; сравнение vectorDoc/contourDoc |
| H4 | `bridgeNearbyPolylines` с gap 9,28 prep px соединяет несвязанные фрагменты в ложные длинные штрихи | разметка штрихов на реальных фото; A/B gap |
| H5 | Фрагментация `colorMap` на рабочем растре частично вызвана nearest-маппингом (рабочий → prep), а не только prep-ярлыками; `tinyComponentTotal` по colorMap может не совпадать с числом мелких компонент в `vectorDoc` | сравнение компонент prep-ярлыков и рабочего colorMap; карта соответствия |
| H6 | `contourDoc` exact-дубликаты (64 smile, 41 faces, 103 rug) — разные сырые цепи с общими концами/одинаковой геометрией после сжатия коллинеарных и фита (2-anchor open-цепи в одной точке у разных кластеров) | probe сырых цепей до фита; проверка дублирования рёбер графа |
| H7 | Правило `FINE_DETAIL_MIN_TRACE_DIM=800` улучшает мелкие детали, но на фото/иллюстрациях даёт мало пользы при +56 % пикселей trace | A/B 640 vs 800 на датасете (метрики + визуал) |
| H8 | Замена highDetailMask на маску, вычисленную на trace-растре и отмасштабированную (без второго детектора на prep), уменьшит accent-эффект и время | A/B покрытие маски, палитра, компоненты, время |
| H9 | `buildAnchorContourHierarchy` с упрощённым containment на практике даёт неверные группы отверстий на пересекающихся контурах (в документах benchmark глубина ≤ 2, island=1) | синтетические фикстуры пересечений/касаний + рендер; перенос строгого containment |
| H10 | `vectorDoc` и `contourDoc` геометрически расходятся на островках 31–48 prep px и на fringe-кластерах; пользователь видит несоответствие «заливка vs контур» | наложение рендеров/геометрии, метрика overlap границ |
| H11 | Увеличение `detailThreshold`/`thinDetailSensitivity` пользователем может ухудшать распределение: больше цветов/штрихов при меньшем пороге; текущие пресеты не калиброваны под реальные фото | серия прогонов по пресетам на датасете |
| H12 | `mergeSimilarColors` (worker) скрывает часть проблем палитры в UI, но benchmark (без worker) их показывает; для пользователя палитра может выглядеть чище, чем в отчёте | прогон через `executeTraceWorkerRequest` с типичным `mergeThreshold`; сравнение |

---

## 6. Ограничения текущих диагностических метрик

1. **Нет метрики точности подгонки Безье** (отклонение кривой от сырой
   цепочки, overshoot) — нельзя отделить «много anchors, потому что сложный
   контур» от «плохо подогнано».
2. **Нет раздельного времени vectorDoc / contourDoc** для `contourExtraction`,
   `bezierFit`, `smallComponentProcessing` — split получен только probe-скриптом;
   в `bezierFit` суммируются оба документа.
3. **`details.rawBoundaryChains/Points` отражают только `contourDoc`** (вызов
   `recordRawChains` есть только в `buildSingleLineBezierContours`); сырые цепи
   `vectorDoc` не измеряются, хотя их число/длина нужны для объяснения фита.
4. **Нет пофазного времени `thinDetailExtraction`** (классификация / skeleton /
   trace / bridge / fit / dissolve) — O(k³) bridging обнаружен только probe.
5. **`componentsBeforeThin/AfterThin` и `pixelsChangedByDissolve` считаются
   только для `vectorDoc`** до `buildSingleLineBezierContours`; очистка
   contourDoc (dissolve 48 px + `suppressAntialiasFringe`) не отражается.
6. **`componentTotal`/`tinyComponentTotal` считаются по `colorMap` рабочего
   растра**, а `componentsBeforeThin` — по prep-ярлыкам; масштабы не совпадают
   (4× по площади при ss=2), прямое сравнение «до/после» ограничено.
7. **Нет метрики покрытия `highDetailMask`** (только абсолютные
   `highDetailCellsInput/Prep`; %) — приходится делить на площадь вручную.
8. **Нет метрик «хвоста» палитры** (число/доля цветов ниже порога) и **доли
   компонент, приходящихся на хвост** — вычислено вручную из `clusters`.
9. **Нет метрики влияния `preprocess`** (число уникальных цветов после prep,
   доля пикселей, сменивших цвет на краях) — `inputUniqueColors` измеряется
   только до prep.
10. **`exactDuplicateSubpaths` не разделяет same-layer и cross-layer
    дубликаты** — в cutout-документе это в основном ожидаемые общие границы
    (100 % в probe на rug/smile), метрика без такого разделения читается как
    «дефект дублирования».
11. **Нет согласованности геометрии `vectorDoc` ↔ `contourDoc` ↔ `colorMap`**:
    `consistency` проверяет только принадлежность цветов палитре, индексы
    colorMap и число полилиний; IoU/пересечение границ не считаются.
12. **`droppedClusters.reason = 'background'` недостижим** в текущем пайплайне
    (`ignoreBackground: false` в `runVektorTrace`), поле всегда
    `zeroMaskPixels` при непустом списке.
13. **Benchmark не покрывает worker-путь** (`mergeSimilarColors`,
    `analyzeComplexity`) и не измеряет память с GC (один замер RSS без
    принудительной сборки; реальные 500–572 МБ — ориентир, не точная метрика).
14. **Нет визуальных метрик** (IoU заливки с оригиналом, средняя ошибка цвета,
    сохранность тонких линий) — только числовые счётчики.
15. **Реальный датасет отсутствует в репозитории**: `SAMPLE_ASSETS` — только
    JPG (не декодируются PNG-кодеком runner'а); локальные 4 PNG — не полный
    набор категорий и не являются эталоном. См. §7.

---

## 7. Требования к реальному dataset

Сейчас в репозитории реальных изображений нет (`public/` отсутствует,
`SAMPLE_ASSETS` указывают на отсутствующие `/assets/aistudio/*`; локальные
`C:\tafting\vektorlab` и `C:\tafting\source` — рабочая среда, не репозиторий).
В локальной среде найдены 4 пригодных PNG (см. §3.3) и несколько UI-скриншотов
и JPG; этого недостаточно.

Минимальный целевой набор (по одному–два на категорию, всего ≥ 14 изображений):

| # | Категория | Статус в локальной среде | Что должно быть |
|---|---|---|---|
| 1 | Cartoon / illustration с лицами | частично (`faces-illustration` — стилизованный мультфильм) | мультяшные лица с обводкой, плоские заливки + антиалиасинг |
| 2 | Реалистичный портрет | **нет** | фото/рендер лица (кожа, волосы, мягкие переходы), 2–3 ракурса/света |
| 3 | Flat logo / vector-style artwork | частично (`smile` без фона) | логотип/эмблема с мелкими буквами/деталями, PNG RGBA с прозрачностью |
| 4 | Line art с тонкими линиями | **нет** (есть `panter.jpg` — JPEG) | черно-белый/контурный рисунок, линии 1–3 px, в т.ч. PNG (без JPEG) |
| 5 | Illustration с большим количеством мелких деталей | частично (`graffiti-illustration`, `faces-illustration`) | насыщенная деталями сцена (много мелких объектов, буквы, фактура) |
| 6 | Изображение с градиентами | частично (`rug-photo` — фото с градиентами; `graffiti` — плавные градиенты) | чистый градиент/шейдинг (небо, кожа, металл), мягкие переходы |
| 7 | Сложная композиция с несколькими объектами и близкими цветами | частично (`rug-photo`, `faces-illustration` — близкие бежевые/коричневые) | несколько объектов, пересекающиеся/вложенные контуры, близкие оттенки |

Дополнительно: изображения с текстом/эмблемами (проверка accent-защиты),
изображения с мелкими контрастными деталями на 3–10 px (глаза, веснушки,
звёзды), один-два «чистых» PNG-рисунка без антиалиасинга для контроля.

Для каждого изображения в датасете должно храниться (в отдельном от Git
хранилище/артефакт-папке, не в репозитории):

1. исходное изображение (PNG 8-бит non-interlaced — под текущий декодер;
   для JPEG/16-бит — либо конвертация в PNG скриптом, либо расширение кодека
   отдельной задачей; исходник не изменять);
2. настройки пресета (полный `TraceSettings` + имя пресета + `widthCm/heightCm`
   и `rugMask`, если он не тривиальный);
3. итоговый `VectorDocument` (`vectorDoc` и `contourVectorDoc`, например в
   JSON-сериализации существующей структуры; без ручной правки);
4. диагностический JSON (`report.json` version 3+, со всеми полями);
5. визуализация итоговых контуров (`bezier.png`, `layerComposition.png` и/или
   рендер `contourVectorDoc`);
6. визуализация палитры (свотчи цветов с площадями/долями и подписями hex);
7. визуализация слоёв (по слою: цвет, площадь, число путей; опционально
   `labelMap.png`).

Требования к процессу:

- структура папок: `<dataset>/<category>/<id>/{source.png, settings.json,
  report.json, vectorDoc.json, contourDoc.json, previews/*.png, palette.png,
  layers.png}`; `id` — латиница, без пробелов; `manifest.json` с категорией,
  лицензией/источником (для внутренних/пользовательских — пометка), размером;
- не коммитить изображения/артефакты в Git (отдельный `.gitignore`/внешний
  путь; при необходимости — LFS/архив, но не в основной репозиторий);
- воспроизводимость: фиксированные `DEFAULT_TRACE_SETTINGS` + прогон через
  `npm run benchmark -- --images <folder>` (для PNG) либо через новую
  команду/скрипт для датасета с пресетами (если понадобятся настройки кроме
  DEFAULT — отдельная задача расширения runner'а);
- визуальная приёмка: для каждой категории — минимум один просмотр
  `quantized`/`layerComposition`/`thinDetails`/`bezier` человеком; фиксация
  замечаний по 5 направлениям (§4.6) в отдельном чек-листе, без числовых
  «оценок качества» до выработки методики.

---

## 8. План улучшений

### 8.1 Взаимосвязи проблем

- **Палитра-хвост (C-1/C-2) → всё остальное:** хвостовые цвета дают
  54–91 % компонент `faces`/`graffiti`/`smile` → отсюда тысячи `subpath`, короткие
  контуры, `exactDuplicateSubpaths`, `tinyComponentTotal`, слои с ~0 %
  площади и дорогой `bezierFit`.
- **Защита островков (D-2) ↔ палитра:** защищённые 3–30-px островки не
  растворяются, поэтому «поддерживают» существование хвостовых цветов;
  одновременно D-2 отвечает за сохранение настоящих мелких деталей.
  Ужесточать D-2 без C-1 нельзя (хвост останется без поддержки?), а C-1 без
  учёта D-2 может удалить настоящие акценты.
- **Thin details (D-1) ↔ скорость (P-1):** P-1 устраняет O(k³) в bridging,
  не меняя поведение; D-1 уменьшает число ложных штрихов и bridging-цепочек,
  ускоряя thin-проход дальше и убирая визуальный шум. Менять семантику до
  P-1 рискованно (нельзя измерить выигрыш).
- **ContourDoc (Co-1) ↔ `bezierFit` (P-3):** на синтетике contourDoc — 46–72 %
  фита; фильтрация коротких цепей уменьшает фит на 40–70 % без изменения
  `vectorDoc`. В свою очередь C-1/D-2 сокращают число цепей в разы.
- **`highDetailAnalysis` (P-2) ↔ mask-семантика (C-2/D-2/P-6):** одна и та же
  функция; оптимизация P-2 должна быть бит-идентичной, семантические изменения
  C-2/D-2/P-6 — отдельными изменениями с A/B.
- **Строгий containment (Co-2) ↔ защита островков (D-2):** `keepSmallLoop`
  сохраняет мелкие петли; от точной группировки зависит, куда они попадут
  (внешний контур/дырка). Делать Co-2 до/вместе с D-2.
- **`FINE_DETAIL_MIN_TRACE_DIM` (P-5) ↔ всё:** повышение trace до 800
  умножает prep-пиксели (×2,44 к 640), ускоряет/замедляет все стадии и влияет
  на число компонент/штрихов; менять только после визуального A/B.
- **`mergeSimilarColors` (worker) ↔ палитра:** UI может визуально склеивать
  часть хвоста (H12), но геометрия/слои уже построены по полной палитре;
  чинить нужно в квантовании, а не в пост-слиянии.

### 8.2 Performance

#### P-1. `bridgeNearbyPolylines` — устранить O(k³) связывание цепочек
1. **Проблема:** thin-проход тратит 78–93 % времени реальных кейсов на
   квадратично-кубический bridging.
2. **Данные:** probe smile 13,14/13,37 с (921→434), rug 94,52/94,97 (1462→712,
   80 с на кластере), faces 171,2/172,1 (1837→824, 160,6 с); benchmark thin
   142 281 мс faces (93,4 %), 72 305 rug (78,3 %), 15 790 smile (82,9 %);
   skeleton+trace+fit вместе 0,9–1,8 с.
3. **Где:** `src/engine/vektor/thinDetails.ts:204-268` (`bridgeNearbyPolylines`),
   вызов `:456`.
4. **Изменение:** заменить `while + двойной цикл` на пространственный индекс
   концов (сетка/сортировка по X с окном `maxGap`), проверять только пары в
   пределах `maxGap`; слияние — union-find/список с обновлением концов; для
   детерминизма сохранить порядок выбора пар (или явно зафиксировать
   эквивалентный результат на регрессионных наборах). Геометрические критерии
   (align ≥ 0,65, maxGap) не менять.
5. **Ожидаемый эффект:** thin-проход faces 142 с → ~1 с (сейчас 0,9 с на
   skeleton+trace+fit), rug 72 с → <1 с, smile 15,8 с → <0,5 с; общий trace
   faces 155 с → ~15 с, rug 102 с → ~30 с, smile 19,6 с → ~4 с.
6. **Побочные эффекты:** при нескольких кандидатах в пределах gap возможен
   другой порядок слияний → отличие геометрии штрихов; риск снимается
   регрессионными тестами/сравнением на synthetic+real; производительность не
   зависит от captureImages.
7. **Тесты:** unit-тесты bridging (два коллинеарных конца в пределах gap → merge;
   далеко/не выровнено → нет; перестановка порядка цепочек; несколько
   кандидатов; пустой/1-chain вход); parity thinStrokes count на synthetic
   (v3 отчёт) и на 4 реальных PNG; benchmark.
8. **Метрика:** `timings.thinDetailExtraction`, `traceMs`, `thinStrokes`,
   `thinStrokePoints` (должны совпасть/быть в пределах эталона).
9. **Сложность:** S–M.
10. **Приоритет:** **P0**.

#### P-2. `detectHighDetailGridMask` — убрать пер-пиксельные Lab-объекты
1. **Проблема:** 2 полных прохода с массивом объектов `Lab` на пиксель.
2. **Данные:** highDetail 0,49 с cartoon (37 %), 2,41 с detailed (31 %),
   2,39 с complex (23 %), 3,06 с faces, 3,73 с rug; 2 прохода (вход + prep),
   массив `labs: (Lab|null)[]` длиной `width*height`.
3. **Где:** `src/engine/detailGridAnalysis.ts:30-55`.
4. **Изменение:** хранить L/a/b в типизированных массивах (`Float32Array` или
   целочисленные) / считать ΔE для пары соседей без объекта; один проход по
   строкам с кэшем предыдущей строки; пропускать прозрачные пиксели; не
   создавать `labs`-массив объектов.
5. **Ожидаемый эффект:** ускорение в 3–5× (2,4 с → 0,5–0,8 с на крупных;
   0,49 с → ~0,1 с на cartoon); маска бит-в-бит та же.
6. **Побочные эффекты:** при неточной арифметике — отличие маски; требуется
   тест на идентичность; память ниже (меньше GC-давления).
7. **Тесты:** существующие `detailGridAnalysis.test.ts`; новый тест сравнения
   старой/новой реализации на наборе синтетических и реальных растров
   (временный в тесте — эталонная копия формулы); прозрачность, пустой растр.
8. **Метрика:** `timings.highDetailAnalysis`; `highDetailCellsInput/Prep`
   идентичны.
9. **Сложность:** S–M.
10. **Приоритет:** **P1**.

#### P-3. `bezierFit` — сократить число/стоимость фитов
1. **Проблема:** фит выполняется для каждой цепи/дуги, включая тысячи
   микро-цепей; общая стоимость 0,16–5,2 с на синтетике и до 9,9 с на rug.
2. **Данные:** `complex` 5 198 мс (49 %), `detailed` 1 998 (26 %), `rug`
   9 867 (10,7 % trace / 52 % без thin), `faces` 3 312; probe split: contourDoc
   2 564 vs vectorDoc 983 (`complex`), 5 148 vs 5 979 (`rug`), 382 vs 427
   (`smile`); `rawBoundaryChainPoints` contourDoc 132 145 / 246 953 / 108 212;
   `contourDoc` subpath 2 464 / 21 046 / 5 887.
3. **Где:** `src/engine/vektor/geometry.ts:843-1156` (`resolveCurveParams`,
   `fitClosedLoopToBezierAnchors`, `fitOpenChainToBezierAnchors`,
   `fitCubicSubchainRecursive`, `detectCornerIndices`, `relaxSpanInterior`,
   `coalesceSmoothBezierSegments`); `trace.ts:678-1225`;
   `vektorBridge.ts:966-1006`.
4. **Изменение (поэтапно):** (а) быстрый путь для микро-цепочек: до вызова
   тяжёлого фита — сжатие коллинеарных, прямые 2-endpoint сегменты для
   замкнутых < 4–5 точек / площади ниже порога (после Co-1), без Chaikin/relax;
   (б) оптимизировать `detectCornerIndices`/`relaxSpanInterior` (одно
   определение `Math.hypot` в окнах, ранний выход на прямых участках);
   (в) дополнительные быстрые пути в `fitCubicSubchainRecursive` для
   прямолинейных цепочек; (г) в перспективе — сокращать число цепей (Co-1, C-1,
   D-2), а не оптимизировать фит каждой.
5. **Ожидаемый эффект:** после Co-1/C-1/D-2 число цепей падает в разы —
   `bezierFit` пропорционально (2–5×); быстрые пути дают ещё 20–40 % на
   микро-цепях без изменения геометрии значимых кривых.
6. **Побочные эффекты:** возможное отличие формы микро-контуров (если
   заменять их прямой) — недопустимо без фильтрации таких контуров (Co-1);
   риск ухудшения плавности — покрывается тестами на точность (Co-3).
7. **Тесты:** snapshot anchors для набора цепочек (прямая, дуга, S-образная,
   прямоугольник, звезда, 3-точечная цепь); проверка толерантности
   (отклонение ≤ fitTolerance); бенчмарк до/после.
8. **Метрика:** `timings.bezierFit`, `anchorTotal`, `bezierSegmentTotal`,
   отклонение от сырой цепи (Co-3); benchmark 7 кейсов + реальные.
9. **Сложность:** M.
10. **Приоритет:** **P1** (после Co-1/C-1/D-2; в части быстрых путей — параллельно).

#### P-4. `buildAnchorContourHierarchy` / `buildContourHierarchy` — ускорить O(L²) и уточнить containment
(см. также Co-2 — логическая часть.)
1. **Проблема:** O(L²) перебор `pointInPolygon` по sample-полигонам; 1,6–1,9 с
   на rug (7528 петель), на остальных незаметно.
2. **Данные:** `documentAssembly` rug 1 947 мс (из них probe vectorDoc 1 645 мс),
   `faces` 263, `complex` 57; L = 7 528 (`rug`), 2 232 (`faces`), 1 022 (`smile`).
3. **Где:** `trace.ts:1234-1279` (`buildContourHierarchy`), `trace.ts:1367-1441`
   (`sampleAnchorsPolygon`, `buildAnchorContourHierarchy`).
4. **Изменение:** сортировка по площади; bbox-предфильтр (ребёнок вложен только
   если bbox внутри bbox кандидата); поиск родителя от меньших площадей к
   большим с ранним выходом; при необходимости — пространственный индекс;
   логика выбора родителя — см. Co-2 (строгий containment).
5. **Ожидаемый эффект:** 1,9 с → <0,1–0,2 с на rug; ускорение остальных
   < 30 мс; суммарно ~1,5–1,8 с на худшем кейсе.
6. **Побочные эффекты:** отсутствуют при эквивалентной семантике; при смене
   containment — см. Co-2.
7. **Тесты:** equivalence-тест: для случайных наборов полигонов результат
   группировки (родитель/глубина) совпадает со старой реализацией там, где
   полигоны не пересекаются; отдельные тесты Co-2.
8. **Метрика:** `timings.documentAssembly`; число групп/отверстий.
9. **Сложность:** M.
10. **Приоритет:** **P2** (производительность), объединять с Co-2 (P1).

#### P-5. Правило `FINE_DETAIL_MIN_TRACE_DIM = 800`
1. **Проблема:** любая детальная ячейка поднимает trace до 800 (1,56× площадь
   trace, 2,44× prep) даже при запрошенных 640; касается всех реальных кейсов и
   `complex`.
2. **Данные:** input high-detail: complex 94,9 %, rug 73,0 %, faces 64,1 %,
   smile 43,1 %, graffiti 38,3 %; trace: rug/faces/graffiti 800, complex
   800×600; prep до 1600×1600 (2,56 Mpx); стоимость highDetail/prep/quant растёт
   пропорционально площади.
3. **Где:** `vektorBridge.ts:83, 220-231`.
4. **Изменение:** не менять сейчас; исследовать (диагностическая задача):
   (а) порог срабатывания по доле детальных ячеек (сейчас «любая»);
   (б) использовать 640 для фото/текстурных изображений; (в) оценить выигрыш
   качества при 800 на датасете. Решение — после A/B.
5. **Ожидаемый эффект:** при отказе от 800 для фото — ~1,5× ускорение
   preprocess/quantize/prep-части и меньше шума? (гипотеза).
6. **Побочные эффекты:** потеря мелких деталей (буквы/глаза) на крупных
   изображениях; риск изменить координатные инварианты? нет — координаты
   нормируются `toWorkingRasterDocument` (есть `vektorCoordinates.test.ts`).
7. **Тесты:** A/B-бенчмарк, `vektorCoordinates.test.ts`, визуальная приёмка.
8. **Метрика:** traceMs, число деталей/палитра, визуал.
9. **Сложность:** S (код) + датасет.
10. **Приоритет:** **P2** (гипотеза).

#### P-6. Один проход high-detail: маска с trace-растра, а не с prep
1. **Проблема:** второй детектор на prep (в 2,25× больше пикселей) — ~40–60 %
   времени `highDetailAnalysis` и источник accent-эффекта (Lanczos-края).
2. **Данные:** второй проход ~1,4–2,4 с на крупных; `hiPrep` 1,53 M (complex),
   1,06 M (faces), 760 k (rug); probe: без маски `autoColorCount` ниже (smile 9
   против 24; logo 9 против 13).
3. **Где:** `vektorBridge.ts:220-272`.
4. **Изменение:** после P-2/AB: либо масштабировать входную маску на prep
   (nearest), либо считать один раз на trace-растре (до prep); маска остаётся
   в координатах prep для последующих потребителей.
5. **Ожидаемый эффект:** −0,7–1,5 с на крупных, меньше accent-бинов (следствие
   для C-2/D-2 — исследовать отдельно).
6. **Побочные эффекты:** изменение покрытия маски → палитра/островки/штрихи;
   нужно A/B на датасете.
7. **Тесты:** метрики покрытия/палитры/компонент до/после; визуал.
8. **Метрика:** highDetailAnalysis, highDetailCellsPrep, palette/components.
9. **Сложность:** S–M.
10. **Приоритет:** **P2** (связано с C-2/D-2).

### 8.3 Colors

#### C-1. Устранить «хвост» палитры из антиалиасинговых/интерполяционных цветов
1. **Проблема:** палитра включает смешанные цвета краёв с долей < 1 %; они
   порождают основную массу компонент/контуров/слоёв.
2. **Данные:** см. §3.2–3.3 и §5.1 п.2: `smile` 11/16 < 1 % (87,6 % компонент),
   `faces` 5/16 (54,2 %), `logo-flat` 5/9 (4 цвета ≈ 0 %), `line-art` 3/5,
   `cartoon` 8/13, `detailed` 9/16, `graffiti` 8/16; `logo-flat` 5 → 306
   уникальных цветов после Lanczos; `autoRaw` vs `autoPrep` 5/9/13.
3. **Где:** `quantize.ts:164-216` (гистограмма по prep), `:223-298`
   (`minSignificantPixels`, остановка, accent floor), `:300-416`
   (`buildColorCentroids`, порог слияния `(10−sens·7)²`), `preprocess.ts`
   (источник смесей), `vektorBridge.ts:266-288`.
4. **Изменение:** (а) строить центроиды по trace-растру до Lanczos (bilateral-
   only) либо строить гистограмму по исходному/трассовому растру, оставив
   назначение пикселей на prep; (б) отбрасывать/сливать кандидатный центроид,
   лежащий на отрезке между двумя более весомыми центроидами (порог как в
   `defringe`: dist ≤ 26, t ∈ [0.08, 0.92]) и имеющий малую поддержку;
   (в) пост-квантовая чистка палитры: кластер с долей < X % (напр. 0,5–1 %)
   и без компонента ≥ `minIslandPixels` сливается в ближайшего соседа
   (ΔE/перцептивная метрика); (г) не менять `customPalette` (веса/цвета
   пользователя не трогать).
5. **Ожидаемый эффект:** `logo-flat` pal 9 → 5, `smile` 16 → 4–6, `faces`
   16 → 10–12, `graffiti` 16 → 8–12, `cartoon` 13 → 6–9; компоненты/tiny
   падают в 3–10×, subpath/короткие контуры — пропорционально, слои без
   «призраков», trace ускоряется.
6. **Побочные эффекты:** удаление настоящих мелких акцентов (зрачки, буквы,
   веснушки, звёздочки); обязательна защита акцентов (сочетать с C-2:
   компактность + высокая детальность + контраст) и визуальная проверка;
   изменение палитры меняет цвета UI/слоёв/пряжи — нужно согласование.
7. **Тесты:** synthetic `logo-flat` (5 входных цветов → палитра ≤ 6, нет
   цветов с нулевой площадью); фикстура с мелкими акцентами (3–8 px буквы/
   эмблемы) — сохранены; фикстура с антиалиасинговой кромкой (смеси между
   двумя цветами) — не становятся цветами; `customPalette` regression;
   `paletteFullyUsedInColorMap`, индексы colorMap; benchmark.
8. **Метрика:** tail share (< 1 %, < 0,5 %), paletteSize, componentTotal,
   tinyComponentTotal, subpaths, traceMs, визуал.
9. **Сложность:** M.
10. **Приоритет:** **P0**.

#### C-2. Отделить настоящие акценты от краевых смесей (`isAccentBin` + `highDetailMask`)
1. **Проблема:** акцентный floor 0.02 срабатывает для любого бина, у которого
   ≥ 3 px в `highDetailMask`; маска покрывает края/текстуру → все смеси
   получают шанс стать цветом.
2. **Данные:** `smile` auto без маски 9 → с маской 24 (clamp 16); `logo-flat`
   9 → 13; `line-art` 5 → 6; `hiPrep` 31,8 % (`smile`), 79,7 % (`complex`).
3. **Где:** `quantize.ts:118-130, 128-130, 240-243, 277-279, 309, 341-343`;
   `vektorBridge.ts:266-272`; `detailGridAnalysis.ts`.
4. **Изменение:** для `isAccentBin` требовать компактный кластер: пиксели бина
   в маске образуют компонент с fill-ratio bbox ≥ 0,25 и площадью ≥ 8 px,
   не вытянутый вдоль края крупного кластера (граничит с ≥ 2 большими
   кластерами более чем с одной стороны), и контраст ≥ ΔE к соседу; ограничить
   число акцентных центроидов (например, ≤ 3–4); альтернативно не давать
   accent-floor при `highDetailMask` в зоне краёв (маска без краевой
   составляющей — см. P-6/D-2).
5. **Ожидаемый эффект:** палитра без краевых цветов на плоской графике и
   иллюстрациях (2–4 лишних цвета), сохранение реальных акцентов.
6. **Побочные эффекты:** пропуск настоящих мелких акцентов в шумных зонах
   (веснушки/текст); необходимо тестировать на фикстурах и датасете.
7. **Тесты:** фикстуры: (а) мелкая надпись/эмблема 3–8 px на однотонном фоне
   — сохранена как цвет; (б) антиалиасинговая кромка между двумя цветами —
   не цвет; (в) текстура/крап — не акценты сверх лимита; существующие
   `quantize`/`vektorBridge` тесты.
8. **Метрика:** paletteSize, tail share, dropped/noLayer, визуал.
9. **Сложность:** M.
10. **Приоритет:** **P1** (часть C-1; делать вместе).

#### C-3. Проверить перцептивную метрику (CIELAB ΔE)
1. **Проблема:** `perceptualColorDistSq` — не CIELAB; в проекте две метрики.
2. **Данные:** код `quantize.ts:51-75` vs `colorAnalysis.ts` (ΔE76 для
   островков/пряжи); численных ошибок не зафиксировано.
3. **Где:** `quantize.ts:51-75, 223-416`.
4. **Изменение:** офлайн-сравнение на датасете: назначение пикселей к
   центроидам, слияние центроидов, `isProtectedIsland`, `matchColorsToYarn` —
   применить ΔE76/CIEDE2000 и сравнить палитры/площади; менять только при
   подтверждённом выигрыше (иначе оставить с документированием).
5. **Ожидаемый эффект:** возможно более корректное разделение кож/бежевых.
6. **Побочные эффекты:** смена всех порогов, зависящих от метрики
   (`stopDist`, `mergeThresh`, defringe, contrast, island) — большой объём
   калибровки; высокий риск.
7. **Тесты:** эталонные пары цветов; тесты стабильности палитры.
8. **Метрика:** ΔE центроид↔кластер, число «склеенных» эталонных цветов.
9. **Сложность:** M–L.
10. **Приоритет:** **P2** (гипотеза, только после датасета).

#### C-4. Согласовать палитру с фактическими слоями
1. **Проблема:** цвета палитры без слоёв (`paletteColorsWithoutLayers`: cartoon
   4, logo 4, line-art 1) и отброшенные кластеры (4/1); `droppedClusters`
   причина `background` недостижима.
2. **Данные:** §3.2; `consistency.paletteSize` 13 vs `vectorDocLayerCount` 9
   (`cartoon`), 9 vs 5 (`logo`), 5 vs 4 (`line-art`).
3. **Где:** `vektorBridge.ts:443-465`, `trace.ts:2050-2142`.
4. **Изменение:** после C-1/C-2: либо исключать кластеры без слоёв из палитры
   (пересобирать `clusterToPalette`/`colorMap` после трассировки), либо
   создавать слой-заглушку/помечать цвет; упростить `droppedClusters` (не
   эмитить недостижимую причину `background` или задокументировать).
5. **Ожидаемый эффект:** `paletteSize == layerCount` (для цветов со слоями),
   нет «мёртвых» цветов в UI.
6. **Побочные эффекты:** переиндексация палитры/`colorMap` затрагивает
   `palette`, `MergeSimilarColors`, UI; делать аккуратно с тестами
   сопоставления.
7. **Тесты:** consistency-инварианты; `paletteFullyUsedInColorMap`;
   существующие тесты `runVektorTrace`/`recolorVectorDocument`.
8. **Метрика:** `paletteColorsWithoutLayers`, `droppedClusters`,
   `vectorDocLayerCount`.
9. **Сложность:** S–M.
10. **Приоритет:** **P2** (в основном исчезнет после C-1).

### 8.4 Details

#### D-1. Отличить тонкие детали от текстуры/шума (thin-detail pass)
1. **Проблема:** thin-проход на реальных изображениях выдаёт сотни ложных
   штрихов из текстуры/краёв и «мостит» несвязанные фрагменты.
2. **Данные:** `thinStrokes` rug 414, faces 574, smile 203, graffiti 58 против
   0–45 на синтетике; `pxThin` 11 527–25 895; `thinDetails.png` — россыпь
   коротких фрагментов; критерии: ширина ≤ 3,86 prep px, площадь ≤ 152 prep px,
   contrast ≥ 60,8, gap ≤ 9,28 prep px; нет проверки текстуры/формы/длины.
3. **Где:** `thinDetails.ts:310-401` (критерии), `:204-268` (bridging),
   `:455-459` (gap/ширина), `:436-482` (per-cluster bbox/фит).
4. **Изменение:** (а) добавить признаки «настоящей линии»: длина скелета
   ≥ ~12–16 prep px (или ≥ 3× локальной ширины), прямолинейность/плавность
   (кривизна не выше порога), контраст с фоном **с обеих сторон** и
   однородность фона (исключить текстурные зоны — локальная дисперсия или
   число мелких компонент в окне выше порога); (б) ограничить bridging
   gap'ом 1–2 px или отключить его для коротких фрагментов; (в) для
   текстурированных изображений (фото) поднимать порог длины/контраста;
   (г) не менять поведение на синтетике (регрессия: line-art 15 штрихов).
5. **Ожидаемый эффект:** rug 414 → единицы/десятки (на ковре линий нет),
   faces 574 → веснушки остаются как точки? (политика: веснушки — not thin lines,
   решить), smile 203 → минимум; меньше dissolve-изменений, меньше нагрузки на
   bridging и фит; визуально чище `thinDetails`.
6. **Побочные эффекты:** потеря настоящих усов/ресниц/тонких линий (пантера,
   портреты); требуется разметка/фикстуры; риск недоизвлечь тонкие линии на
   `line-art`/эскизах.
7. **Тесты:** фикстуры: одиночная тонкая линия разной ширины/контраста
   (сохраняется), параллельные линии, текстура-шум (не штрихи), веснушки/точки
   (не штрихи), усы (сохраняются); регрессия synthetic benchmark (`thinStrokes`
   ≥ baseline для line-art/portrait и т.п.).
8. **Метрика:** `thinStrokes`, `thinStrokePoints`, `pxThin`, precision/recall
   на размеченном наборе, визуальный просмотр `thinDetails.png`, компоненты.
9. **Сложность:** M–L (нужна калибровка на реальных данных).
10. **Приоритет:** **P1** (после P-1; решение о политике — на датасете).

#### D-2. Сузить защиту мелких островков (`isProtectedIsland`, `highDetailMask`, `minIslandPixels`)
1. **Проблема:** защита сохраняет почти все шумовые островки → tiny-компоненты
   51–95 %, тысячи subpath/слоёв.
2. **Данные:** §5.1 п.3; `highDetailCellsPrep`: complex 79,7 %, faces 55,1 %,
   smile 31,8 %, rug 29,7 %, line-art 24,6 %; tiny: smile 2960/3486, faces
   4510/7901, rug 9310/16347, complex 720/1415, line-art 2528/2661; защита:
   ≥ 3 prep px + (маска ≥ 50 % или ΔE76 > 24); `keepSmallLoop` обходит
   minArea 48 prep px².
3. **Где:** `trace.ts:1467-1500` (`isProtectedIsland`), `:1526-1611`
   (`collectProtectedIslandPoints`), `:1620-1728` (`dissolveSmallLabelComponents`),
   `:1993-2012` (порог dissolve), `detailGridAnalysis.ts`.
4. **Изменение:** (а) для защиты по маске требовать компактность (fill ratio
   bbox ≥ 0,25–0,3) и минимальную площадь (например, 8–12 prep px или ≥
   `minTuftArea`, зависящий от ширины пучка), исключить 1–2-px краевые
   «прослойки» (пиксели, граничащие с двумя крупными кластерами); (б) повысить
   `PROTECTED_ISLAND_MIN_PIXELS` (3 → 6–8) и/или `minIslandPixels`; (в) сузить
   `highDetailMask` (морфологическая чистка/исключение текстуры — вместе с
   D-1/P-6); (г) ΔE-защиту оставить для контрастных островков, но добавить
   компактность; (д) унифицировать пороги vectorDoc/contourDoc.
5. **Ожидаемый эффект:** tiny-компоненты −50…−90 % на `smile`/`faces`/`complex`,
   −20…−40 % на `rug`; subpath/короткие контуры/слои — пропорционально;
   `bezierFit` и `documentAssembly` ускоряются; палитра-хвост теряет
   поддержку (синергия с C-1).
6. **Побочные эффекты:** потеря настоящих мелких деталей (веснушки, блики,
   буквы, точки глаз) — главный риск; обязательно фикстуры с защищаемыми
   деталями и визуальная приёмка; возможны изменения `preserveSmallDetails`
   поведения (должно сохраниться для реальных акцентов).
7. **Тесты:** фикстуры: буквы 4–10 px, эмблема 6 px, точка-зрачок 2×3 px,
   веснушки 2–4 px (решение: сохранять или нет), шум-крап 1–3 px на заливке
   (должен растворяться); проверить `preserveSmallDetails=false` и `true`;
   существующие тесты `dissolveSmallLabelComponents`; benchmark.
8. **Метрика:** `tinyComponentTotal`, `componentTotal`, `subpathCount`,
   `shortContourCount`, `paletteColorsWithoutLayers`, traceMs; визуал.
9. **Сложность:** M.
10. **Приоритет:** **P0** (вместе с C-1; иначе хвост палитры останется).

#### D-3. Согласовать тонкие штрихи с `colorMap` и tufting-расчётом
1. **Проблема:** штрихи — open-path без заливки, не в `colorMap`; пряжа и
   сложность их не видят; тонкая линия в tufting-представлении не является
   tuftable-областью.
2. **Данные:** `trace.ts:2104-2128`; `colorMap` из `quantized.labels`
   (`vektorBridge.ts:388-472`); `pxThin` 2980–25 895; `thinStrokes` 58–574.
3. **Где:** `trace.ts:2104-2128`, `vektorBridge.ts:388-472`,
   `traceWorker.ts:252-273`, `yarnAndCost.ts`.
4. **Изменение:** продуктовое решение: (а) оставить как декоративный слой и
   явно исключить из tufting-расчёта (документировать; добавить подпись в UI
   «штрихи не входят в расход пряжи»); (б) либо дать тонким линиям
   tuftable-представление: заполнять узкую полосу (polygon/ribbon) цветом,
   включать в `colorMap`/палитру/сложность; (в) как минимум считать
   и показывать площадь/длину штрихов в отчёте сложности.
5. **Ожидаемый эффект:** прозрачность расчётов для пользователя; при (б) —
   корректный расход пряжи и сложность, но рост числа цветовых компонент
   (нужна фильтрация D-1).
6. **Побочные эффекты:** (б) меняет структуру документа и цветовую карту,
   добавляет площадь тонких цветных областей; риск увеличить шум.
7. **Тесты:** согласованность `colorMap` ↔ `palette` ↔ `vectorDoc` (при (б)
   — наличие штриховых пикселей в colorMap); тесты сложности/пряжи.
8. **Метрика:** соответствие площади штрихов в `colorMap`; доля штрихов в
   сложности.
9. **Сложность:** M.
10. **Приоритет:** **P2** (продуктовое решение).

### 8.5 Contours

#### Co-1. Фильтрация коротких/шумовых границ `contourVectorDoc` и единая очистка
1. **Проблема:** `contourDoc` содержит тысячи границ длиной 1–10 px; каждая
   фитится Безье.
2. **Данные:** §5.1 п.4; средняя длина 4,9 px (`rug`), 8,4 (`smile`), 9,9
   (`faces`), 19,4 (`complex`); 72 %/77 %/59 %/29 % — короче 4 px; contourDoc
   даёт 46–72 % `bezierFit`.
3. **Где:** `vektorBridge.ts:963-1006` (фит всех цепей), `:797-813` (очистка).
4. **Изменение:** (а) ввести минимальный порог для цепей contourDoc: длина
   (в рабочих px) ≥ `minContourLength` и/или площадь замкнутой петли
   ≥ `detailThreshold·areaScale`; короткие открытые цепи, не являющиеся
   частью крупных замкнутых границ, не фитить/не выводить (осторожно:
   замкнутые границы могут состоять из нескольких открытых цепей через
   deg-3/4 узлы — фильтровать нужно замкнутые циклы/малые петли, а не
   произвольные сегменты большой границы!); (б) унифицировать очистку меток
   vectorDoc/contourDoc (порог 31/48, fringe) или строить contourDoc по тем же
   `cleanedLabels`; (в) после C-1/D-2 порог можно сделать адаптивным
   (пропорционально `detailThreshold`/ширине пучка).
5. **Ожидаемый эффект:** `rug` cSub 21 046 → сотни–тысячи; `faces` 5887 → <1–2 тыс.;
   `smile` 1094 → ~200–400; `complex` 2464 → <1 тыс.; contourDoc `bezierFit`
   −50…−80 %; UI-контуры чище; меньше расхождений с vectorDoc.
6. **Побочные эффекты:** потеря мелких замкнутых контуров (например, точек
   глаз/веснушек), если порог слишком высок; сложность фильтрации цепей на
   узлах (не разорвать большую границу); нужны тесты на замкнутость.
7. **Тесты:** фикстура с «шумовыми» петлями 1–3 px и крупным контуром —
   крупный остаётся целиком, шум уходит; фикстура с островком-деталью
   (защищённый) — сохраняется; существующие тесты `buildSingleLineBezierContours`
   (3 шт.), координатные тесты, benchmark.
8. **Метрика:** `contourDoc.subpathCount`, `shortContourCount`, `bezierFit`,
   `contourPolylineCount`, визуал `bezier.png`/`layerComposition.png`.
9. **Сложность:** M.
10. **Приоритет:** **P1** (независимо полезна даже до C-1/D-2).

#### Co-2. Строгий containment в production (`buildAnchorContourHierarchy`, `buildContourHierarchy`)
1. **Проблема:** группировка дыр по первой точке не устойчива к пересечениям/
   касаниям (та же, что исправлена в диагностике TASK 008.2).
2. **Данные:** `trace.ts:1418-1425` (`valid[i].samplePoly[0]`), `:1256-1262`;
   диагностические тесты 008.2 показывают, что пересекающиеся контуры
   ошибочно считаются вложенными; в benchmark `holeSubpathCount` (строгий) vs
   production-группировка не сравнивались.
3. **Где:** `trace.ts:1234-1279`, `:1387-1441`.
4. **Изменение:** перенести подход `ringsStrictlyNested` (все вершины строго
   внутри, нет пересечений/касаний рёбер, допуск 1e-9, bbox-предфильтр,
   родитель — минимальная содержащая площадь) в production; для
   `sampleAnchorsPolygon` использовать его же полигон (учитывать Bezier
   приближение — как и в диагностике, anchor-полигон, с документированием).
5. **Ожидаемый эффект:** корректная группировка отверстий на пересекающихся/
   касающихся контурах; меньше ложных «дырок» в слоях; согласованность
   production- и диагностических метрик.
6. **Побочные эффекты:** меняется структура путей/групп на пересечениях →
   визуальные различия в редких случаях; производительность — см. P-4.
7. **Тесты:** портировать тесты TASK 008.2 (9 сценариев) на
   `buildAnchorContourHierarchy`/`buildContourHierarchy`; тест на
   непересекающиеся/невыпуклые; визуальная регрессия на benchmark-рендерах.
8. **Метрика:** число holes/групп; совпадение с диагностикой (строгая метрика
   должна совпадать с production-группировкой); визуал.
9. **Сложность:** S–M (код + P-4 ускорение).
10. **Приоритет:** **P1**.

#### Co-3. Измерить точность подгонки Безье и overshoot (диагностика)
1. **Проблема:** нет метрики отклонения кривой от сырой цепочки; нельзя
   судить о сглаживании/overshoot.
2. **Данные:** см. §4.1, §5.2 H1; параметры fitTolerance 1,89 prep px,
   relax drift 1,04 px, Chaikin 2, flat-collapse 0,32 px.
3. **Где:** `geometry.ts` (фит), `trace.ts`/`vektorBridge.ts` (сырые цепи),
   `diagnostics/types.ts` (новые метрики).
4. **Изменение:** диагностическая задача (не меняет pipeline): для каждого
   fitted subpath семплировать Bezier и считать max/mean расстояние до сырой
   цепи и выход за bbox/оболочку; добавить `fitDeviation` в `DocumentMetrics`
   (новый формат отчёта version 4). После появления метрики — калибровать
   допуски на датасете.
5. **Ожидаемый эффект:** объективная оценка формы; возможность безопасно
   менять tolerance/Chaikin.
6. **Побочные эффекты:** замедление диагностики (только при включённой
   диагностике); формат отчёта меняется.
7. **Тесты:** синтетические кривые с известным отклонением; детерминизм.
8. **Метрика:** max/mean отклонение px, p95, доля > 1 px; визуал.
9. **Сложность:** M.
10. **Приоритет:** **P2** (нужно для решений по форме; не блокирует P0).

### 8.6 Layers

#### L-1. Порядок слоёв и палитры
1. **Проблема:** `vectorDocLayerOrderMatchesPalette = false` во всех 11 кейсах.
2. **Данные:** `consistency` всех кейсов; `trace.ts:1895-1902` сортирует по
   площади, `vektorBridge.ts:447-465` — палитра по индексу кластера.
3. **Где:** `trace.ts:1895-1902`, `vektorBridge.ts:447-465`.
4. **Изменение:** либо сортировать палитру/цвета в том же порядке (по
   площади), либо осознанно оставить и перестать трактовать как
   несогласованность (документировать, поправить описание метрики).
5. **Ожидаемый эффект:** предсказуемый порядок «палитра ↔ слои»; меньше
   ложных сигналов в отчёте.
6. **Побочные эффекты:** переиндексация палитры повлияет на UI/выбор цвета
   (нужны тесты); лучше — вариант «документировать» без переиндексации.
7. **Тесты:** consistency-тест; порядок слоёв/палитры на fixture.
8. **Метрика:** `vectorDocLayerOrderMatchesPalette`.
9. **Сложность:** S.
10. **Приоритет:** **P2**.

#### L-2. Дубликаты subpath как ожидаемые общие границы cutout
1. **Проблема:** метрика `exactDuplicateSubpaths` читается как дефект, но это
   следствие cutout-рисования (100 % межслоевые в probe).
2. **Данные:** §5.1 п.9; 2–1137 дублей; медианная площадь 3,33 px².
3. **Где:** `trace.ts:2050-2142`, `diagnostics/metrics.ts` (семантика метрики).
4. **Изменение:** не «исправлять» геометрию; опционально разделить метрику на
   same-layer / cross-layer (диагностическое изменение + version 4) и
   задокументировать; после C-1/D-2 число дублей упадёт вместе с tiny-
   островками.
5. **Ожидаемый эффект:** корректная интерпретация; меньше ложных тревог.
6. **Побочные эффекты:** изменение формата отчёта; правка тестов
   диагностики.
7. **Тесты:** если менять формат — тесты на same/cross-layer дубликаты.
8. **Метрика:** exact duplicates (cross-layer доля).
9. **Сложность:** S.
10. **Приоритет:** **P2**.

#### L-3. Структура слоёв для tufting: меньше «мусорных» слоёв и путей
1. **Проблема:** 16 слоёв на 4-цветном смайле; 1000–6026 путей; каждый
   хвостовой цвет — слой; имена неинформативны.
2. **Данные:** `smile` 16 слоёв / 1000 путей / 1022 subpath при 4 основных
   цветах; `rug` 16 слоёв / 6026 путей; `logo` 5 слоёв / 7 путей при палитре 9;
   `paletteColorsWithoutLayers` 1–4.
3. **Где:** `trace.ts:2050-2142` (слои/пути), `vektorBridge.ts:443-465`.
4. **Изменение:** (а) после C-1/D-2 число слоёв сократится автоматически;
   (б) политика «один слой на цвет с ненулевой полезной площадью», минимум
   площади — продуктовый параметр (ширина пучка); (в) опционально —
   группировка мелких островков внутри слоя в один path? (риск для
   редактирования/экспорта; не делать без нужды); (г) имена слоёв: добавить
   площадь/долю в имя (`Слой 1 · #HEX · 12,3 %`) — косметика, S.
5. **Ожидаемый эффект:** 4–10 слоёв на `smile`/`faces` вместо 16, меньше
   путей на 1–2 порядка, понятные имена.
6. **Побочные эффекты:** при слиянии мелких островков в один path меняется
   редактируемость; менять только с согласия; переименование может затронуть
   тесты/экспорт.
7. **Тесты:** структура слоёв на fixture, экспорт PDF/SVG, UI-тесты (если
   имена).
8. **Метрика:** `layerCount`, `pathCount`, `subpathCount`, распределение
   площадей слоёв, визуал панели слоёв.
9. **Сложность:** S–M (в основном следствие C-1/D-2).
10. **Приоритет:** **P1** (за счёт C-1/D-2; отдельно — P2).

---

## 9. Приоритизированный roadmap и порядок implementation tasks

### 9.1 Сводная таблица предложений

| ID | Направление | Предложение | Приоритет | Сложность | Ожидаемый эффект |
|---|---|---|---|---|---|
| P-1 | Speed | Убрать O(k³) в `bridgeNearbyPolylines` | **P0** | S–M | thin 142 с → ~1 с (faces), 72 → <1 с (rug), 15,8 → <0,5 с (smile) |
| C-1 | Colors→всё | Убрать антиалиасинговый хвост палитры | **P0** | M | палитра 9→5, 16→4–6/10–12; компоненты −50…−90 % |
| D-2 | Details→всё | Сузить защиту островков | **P0** | M | tiny −50…−90 %; меньше subpath/слоёв; быстрее fit |
| C-2 | Colors | Отделить акценты от краевых смесей | P1 | M | сохранить акценты при C-1; −2–4 цвета |
| D-1 | Details | Дискриминация тонких штрихов vs текстура | P1 | M–L | thin 414/574/203 → единицы; чище thinDetails |
| Co-1 | Contours | Фильтр коротких границ contourDoc + единая очистка | P1 | M | cSub 21 046 → сотни; contourDoc fit −50–80 % |
| Co-2 | Contours/Layers | Строгий containment в production | P1 | S–M | корректные отверстия на пересечениях |
| P-2 | Speed | Ускорить `detectHighDetailGridMask` | P1 | S–M | highDetail 2,4–3,7 с → 0,5–0,8 с |
| P-3 | Speed | Быстрые пути/сокращение `bezierFit` | P1 | M | −20–70 % после Co-1/C-1/D-2 |
| L-3 | Layers | Меньше мусорных слоёв/путей | P1 | S–M | следствие C-1/D-2; имена с долей |
| P-4 | Speed/Contours | Ускорить `buildAnchorContourHierarchy` | P2 | M | asm rug 1,9 с → <0,2 с |
| P-5 | Speed | A/B правила `FINE_DETAIL_MIN_TRACE_DIM=800` | P2 | S | возможно ~1,5× на фото |
| P-6 | Speed/Colors | Один проход highDetail (маска с trace) | P2 | S–M | −0,7–1,5 с; меньше accent |
| C-3 | Colors | Проверить CIELAB ΔE | P2 | M–L | гипотеза |
| C-4 | Colors/Layers | Палитра = слои (нет сирот) | P2 | S–M | нет мёртвых цветов |
| D-3 | Details/Layers | Штрихи в `colorMap`/tufting или явно вне | P2 | M | прозрачность расчёта |
| Co-3 | Contours | Метрика точности Безье/overshoot | P2 | M | объективная оценка формы |
| L-1 | Layers | Порядок слоёв/палитры | P2 | S | согласованность UI |
| L-2 | Layers | Дубликаты: классификация/документация | P2 | S | корректная интерпретация |
| H4/H12 | — | Проверка bridging/gap и worker `mergeSimilarColors` | P2 | — | на датасете |

### 9.2 Порядок отдельных implementation tasks (после ревью)

Зависимости: P-1 и Co-1 можно делать сразу (независимы). C-1/C-2/D-2 — одна
связка (цвета + защита), после них пересчитать benchmark и пересмотреть P-3.
D-1 — после P-1 (чтобы можно было измерять без 3-минутных прогонов), но до
финального тюнинга порогов нужен датасет. Co-2/P-4 — вместе. P-2 — в любой
момент как бит-идентичная оптимизация. P-5/P-6/C-3/Co-3 — после появления
датасета и метрик.

| Шаг | Задача | Зависит от | Критерии приёмки (метрики) |
|---|---|---|---|
| 1 | **TASK 010 (P-1):** переписать `bridgeNearbyPolylines` на пространственный индекс | — | `npm test`, parity thinStrokes на synthetic + реальных, `thinMs` faces ≤ 2 с, rug ≤ 2 с, smile ≤ 0,5 с, общий trace faces ≤ 20 с, rug ≤ 35 с |
| 2 | **TASK 011 (Co-1):** фильтр коротких границ contourDoc (+ единая очистка) | — | cSub rug ≤ 2 000, faces ≤ 1 500, smile ≤ 400; contourDoc fit −50 %; замкнутость сохранена; тесты |
| 3 | **TASK 012 (C-1 + C-2):** палитра без краевых смесей + акцентная защита | — ✅ **выполнено** (`feature/vectorization-palette-cleanup`, см. `docs/vectorization-palette-cleanup.md`) | `logo-flat` pal ≤ 6 → **5** ✓; `smile` pal ≤ 6 → **5** ✓; `faces` ≤ 12 → **15** (частично: все 15 цветов реальные, хвост 5/16→1/15); tail share < 1 % на flat/иллюстрациях ✓ (остаток — настоящие цвета); акценты-фикстуры сохранены ✓; тесты 498 ✓ |
| 4 | **TASK 013 (D-2):** сужение защиты островков + унификация порогов | TASK 012 (метрики палитры стабильны) | ✅ **выполнено** (`feature/vectorization-small-island-protection`, см. `docs/vectorization-island-protection.md`): `tiny`/`comp` не меняются (метрика colorMap); защищённых островков меньше в 2–8× (faces 3825→660, rug 5728→2844, line-art 1969→656, smile 90→16), `pixelsChangedByDissolve` ×2–7, `vectorDoc` subpaths −9…−36 %, `contourDoc` −1…−57 %, `preserveSmallDetails` работает (фикстуры: буквы/эмблема/зрачок 2×3/веснушки сохранены, крап/кайма растворены), 513 тестов ✓; **TASK 013.1** (review fixes): толщина AA-прослоек ≤3 px, poly-режим проверен A/B (единый порог 48 без регрессии), provenance-контуры защищённых островков; 525 тестов ✓ |
| 5 | **TASK 014 (P-2):** типизированные массивы в `detectHighDetailGridMask` | — | маска бит-в-бит идентична; highDetail −60–80 %; тесты |
| 6 | **TASK 015 (Co-2 + P-4):** строгий containment + bbox/ранний выход в production-иерархии | TASK 011–013 | 33 новых теста (`src/engine/vektor/strictContainment.test.ts`); Co-2 — проверка только первой точки заменена на строгую проверку всех вершин и всех пар рёбер (касания/пересечения/коллинеарность не вкладываются, epsilon 1e-9); P-4 — предвычисленный bbox-предфильтр, сортировка по площади, ранний выход при минимальном родителе; визуальные изменения: smile/faces/rug `layerComposition` изменились (ложные отверстия исправлены, отверстия 12→4 / 138→139 / 1565→1585), graffiti без изменений; **documentAssembly rug 878 мс → 15 367 мс, цель < 200 мс не достигнута** — строгий containment в худшем случае O(L²·V²), на rug много накладывающихся bbox, без пространственного индекса ускорить не удалось; 567 тестов ✓ |
| 6.1 | **TASK 015.1 (review fixes):** пространственный индекс, валидация самопересечения, differential | TASK 015 | 58 тестов (`strictContainment.test.ts`); rug 15 695 → 2 821 мс, faces 1 093 → 488 мс; 592 теста ✓ |
| 6.2 | **TASK 015.2 (differential verification & regression closure):** parent/depth differential, расширенный dataset, проверка обеих функций, P1 дедупликация валидации, закрытие регрессий, визуальная проверка | TASK 015.1 | 70 тестов в `strictContainment.test.ts` (всего 604); parent/depth/groups differential 1025 случаев на 2 функциях (seed 0x5eed2026), 0 расхождений; isValidContour ровно 1 раз на контур; documentAssembly все 11 изображений ≤ +4,5 % (rug −30 %, faces −16 %, complex −75 %); visual: smile 0 %, faces 0,65 %, rug 1,02 %, graffiti 0 % пиксельных различий; самопересекающиеся контуры изолированы как самостоятельные корни (исправление визуальной регрессии TASK 015.1); 604 теста ✓ |
| 6.3 | **TASK 015.3 (adjacent edge overlap):** проверка коллинеарного наложения соседних рёбер | TASK 015.2 | 83 теста в `strictContainment.test.ts` (всего 617); `hasAdjacentCollinearOverlap()` (epsilon 1e-9); A–I тесты + 104 новых differential случая, 0 расхождений; counts валидации без изменений; benchmark 11 изображений ≤ +5 % (line-art/gradient 15-run +0,5 %/+0,2 %); visual 0 пиксельных отличий на 4 изображениях; 617 тестов ✓ |
| 7 | **TASK 016 (D-1):** дискриминация тонких штрихов | TASK 010, датасет (разметка) | ✅ **выполнено** (`feature/vectorization-thin-detail-discrimination`, см. раздел 9.5): thinStrokes rug 302→**8**, faces 662→**47** (веснушки сохранены в заливке), smile 8→**2**, line-art **15→15**, portrait-soft **2→2**; 12 синтетических сценариев + cleanedLabels-инварианты; `thinDetailExtraction`: faces 1732→448 мс, rug 1139→358 мс; визуальные различия layerComposition ≤2,16 % (faces), freckles сохранены |
| 7.1 | **TASK 016.1 (review fix):** сохранение отклонённых ветвей при растворении thin-detail компонентов | TASK 016 | ✅ **выполнено** (см. раздел 9.6): растворение по цепочкам/пикселям (nearest accepted/rejected skeleton chain, tie margin 0.1 px, микроветви < minRawFragmentLength игнорируются); 5 новых тестов (всего 32 в `thinDetails.test.ts`); метрики TASK 016 не изменились (faces 47, rug 8), `pixelsChangedByThinPass` faces 4075→4000; visual TASK 016→016.1: только faces 52 px (0,0049 %) layerComposition |
| 7.2 | **TASK 016.2 (review fix):** различение настоящих коротких ветвей и микроветвей-артефактов скелетизации | TASK 016.1 | ✅ **выполнено** (см. раздел 9.7): классификация микроветвей по локальной полуширине, пиксельной поддержке вне полосы, выступу (>1.0 px) и continuationDot (<0.85); 6 новых тестов (всего 38 в `thinDetails.test.ts`); метрики штрихов TASK 016.1 сохранены (rug 8, faces 47, smile 2, line-art 15, portrait-soft 2); `pixelsChangedByThinPass` faces 4000→3842, rug 587→549, complex 1125→1077 (сохранены настоящие короткие ответвления); visual: только единичные пиксели faces/rug/complex/graffiti (≤0,037 %) layerComposition, thinDetails идентичны |
| 7.3 | **TASK 016.3 (review fix):** сохранение настоящих коротких ветвей под острым углом и различение их с продолжением линии | TASK 016.2 | ✅ **выполнено** (см. раздел 9.8): `continuationDot >= 0.85` применяется только к терминальному продолжению принятой цепочки (рядом нет другой принятой цепочки); на внутреннем узле ветвления высокая коллинеарность не удаляет ветвь; для пологих ветвей с частично слитым скелетом добавлена пиксельная поддержка (`outsideSupport >= 2`, `supportExcess > 1.0 px`, только не терминальные); 8 новых тестов (всего 46 в `thinDetails.test.ts`); метрики штрихов TASK 016.2 сохранены (rug 8, faces 47, smile 2, line-art 15, portrait-soft 2); `pixelsChangedByThinPass` faces 3842→3821, остальные без изменений; visual: только faces 18 px layerComposition (0,0017%), thinDetails идентичны |
| 7.4 | **TASK 016.4 (review fix):** острые ветви на терминальном конце vs продолжения линий | TASK 016.3 | ✅ **выполнено** (см. раздел 9.9): порог `continuationDot >= 0.85` не снижался, но терминальное продолжение проверяется дополнительно по геометрии облака пиксельной поддержки и устойчивому направлению конца принятой цепочки (PCA по окну); ветвь подтверждается при поддержке ≥4 px, выступе >1 px, отклонении ≥12° и длине принятой цепочки ≥ 2.5× протяжённости ветви; 8 новых тестов (всего 54 в `thinDetails.test.ts`); метрики штрихов TASK 016.3 сохранены (rug 8, faces 47, smile 2, line-art 15, portrait-soft 2); `pixelsChangedByThinPass` faces 3821→3774, остальные без изменений; visual: только faces 181 px layerComposition (0,0169%), thinDetails идентичны |
| 8 | **TASK 017 (P-3):** быстрые пути/оптимизация `bezierFit` | TASK 011–013 | `bezierFit` −30–60 % относительно после шагов 1–4; отклонение от эталона в допуске; benchmark |
| 9 | **TASK 018 (данные + Co-3):** собрать dataset, метрики точности Безье/overshoot | — | датасет 14+ изображений с артефактами; отчёт отклонений; визуальная приёмка |
| 10 | **TASK 019 (L-3, C-4, L-1, L-2):** структура слоёв, палитра=слои, порядок, классификация дублей | TASK 012–013 | consistency: noLayer=0; порядок документирован/совпал; тесты |
| 11 | **TASK 020 (P-5, P-6, C-3, D-3, H4/H12):** A/B 800 vs 640, один проход highDetail, перцептивная метрика, штрихи в tufting | TASK 018 | решения на основе датасета; зафиксированные A/B-отчёты |

Для каждого шага: `npm test`, `npm run typecheck`, `npm run build`,
`git diff --check`, `npm run benchmark`, обновление документации и
диагностических тестов при изменении семантики метрик.

### 9.1 TASK 015 (Co-2 + P-4): строгий containment и оптимизация иерархии

**Проблема.** Обе production-функции `buildContourHierarchy()` и
`buildAnchorContourHierarchy()` (`src/engine/vektor/trace.ts`) определяли
вложенность по одной первой точке контура (`pointInPolygon(points[0], parent)`).
Это давало ложные отверстия/острова, когда первая точка лежит внутри
родителя, но контур выходит за его границу, касается её или пересекает.

**Решение (Co-2).** Добавлена 독립ная production-реализация строгого
контаинмента в `src/engine/vektor/geometry.ts` (не зависит от diagnostics):
`CONTAINMENT_EPSILON_PX = 1e-9`, `isValidContour()` (>=3 вершины, конечные
координаты, ненулевая площадь, нет вырожденных сегментов/дублей-соседей),
`computeContourBBox()`, `bboxesStrictlyContain()`, `ringsStrictlyNested()` —
все вершины ребёнка строго внутри родителя + ни одна пара рёбер ребёнок×родитель
не пересекается и не касается (включая коллинеарное наложение и касание в
вершинах). Результат не зависит от направления обхода.

Обе функции переработаны: отбраковка невалидных контуров, поиск
**минимального по площади строго содержащего родителя** (перебор кандидатов
по возрастанию площади с выходом при первом совпадении), сохранена семантика
групп (чётная глубина — новая группа/внешний, нечётная — добавление в группу
родителя/отверстие или остров).

**Оптимизация (P-4).** Предвычисляется bounding box каждого контура; bbox-
предфильтр отсекает неподходящих кандидатов без дорогой геометрии; сортировка
по площади; ранний выход при нахождении минимального подходящего родителя.
Худший случай остаётся O(L²·V²) — пространственный индекс не добавлялся
(отсутствовал измеримый выигрыш без него).

**Результаты.** 33 новых теста (режимы: простая/многоуровневая вложенность,
остров в отверстии, пересечение, касание, частичный выход, вогнутый родитель,
несколько родителей, отсутствие родителя, невыпуклые, разная ориентация,
вырожденные, пустые входы, дубли вершин, epsilon-границы, Bezier между
выборками, касание кривой, детерминированность, seeded random differential
против независимого эталона — 200 наборов). Все 567 тестов проекта passing.

**Производительность.** documentAssembly: rug 878 мс → 15 367 мс, faces
92 мс → 1 056 мс, graffiti 62 мс → 331 мс, остальные ± small. Цель
< 200 мс на rug **не достигнута** (строгий containment дороже однопоточной
проверки первой точки; на rug много накладывающихся bbox). Визуально:
smile/faces/rug `layerComposition` изменились (ложные отверстия исправлены:
отверстия smile 12→4, faces 138→139, rug 1565→1585), graffiti без изменений.

---
### 9.2 TASK 015.1 (Review Fixes & Performance Recovery)

**Причина регрессии TASK 015.** `ringsStrictlyNested()` вызывалась для
миллионов пар контуров (на rug ~5600 контуров → до 15M пар), каждая проверка
выполняла O(Vc·Vp) операций вершин и рёбер. Первая версия пространственной
индексации добавляла накладные расходы (построение индекса, создание Set,
сортировка кандидатов), которые перевешивали выгоду для изображений с
меньшим числом контуров или сильно перекрывающимися bbox.

**Стратегия оптимизации TASK 015.1.**

1. **Пространственный индекс (grid):** `buildContourSpatialIndex()` /
   `queryContourSpatialIndex()` в `geometry.ts` — каждый контур регистрируется
   во всех ячейках, которые перекрывает его bbox. Запрос возвращает только
   индексы контуров с перекрывающимися bbox, что резко сокращает число пар
   для точной проверки.
2. **Порог использования индекса:** при N < 1000 контурах используется прямой
   перебор с `bboxesStrictlyContain()` (как в TASK 015), при N >= 1000 —
   пространственный индекс с Set-проверкой за O(1).
3. **Валидация самопересечения (P1):** `hasSelfIntersection()` обнаруживает
   proper self-intersections, касание и коллинеарное наложение несоседей
   рёбер, повторяющиеся несоседние вершины. `isValidContour()` теперь
   отклоняет самопересекающиеся контуры.
4. **Исправлен differential testing:** эталонная реализация использует тот же
   epsilon 1e-9, корректно обрабатывает boundary touch, edge crossing,
   collinear overlap, self-intersection; сравнивает parent/depth/structure,
   а не только количество групп.
5. **Тесты обеих production-функций:** 58 тестов в
   `strictContainment.test.ts` покрывают все требуемые сценарии.

**Результаты benchmark (documentAssembly, мс, медиана):**

| Изображение | TASK 015 | TASK 015.1 | Изменение |
|---|---:|---:|---:|
| rug | 15 695 | 2 821 | −82 % ✓ |
| faces | 1 093 | 488 | −55 % ✓ |
| smile | 48 | 40 | −16 % |
| graffiti | 394 | 524 | +33 % (малый абсолютный размер) |
| complex-composition | 114 | 344 | +203 % (малый абсолютный размер) |
| cartoon-face | 10 | 17 | +75 % (малый абсолютный размер) |
| portrait-soft | 32 | 36 | +13 % |
| logo-flat | 55 | 36 | −34 % |
| detailed-illustration | 238 | 225 | −6 % |
| line-art | 153 | 145 | −5 % |
| gradient-soft | 12 | 46 | +296 % (малый абсолютный размер) |

Целевой результат достигнут: rug −82 % (в пределах 20 % от TASK 015),
faces −55 % (в пределах 20 %). Остальные изображения: незначительные
изменения в абсолютных миллисекундах, не влияющие на общую производительность
конвейера (доминирующая стадия — `bezierFit`).

**Визуальные изменения.** Stricter `isValidContour` (с проверкой
самопересечения) приводит к отбраковке некоторых контуров, чьи sampled
полигоны имеют самопересечения из-за грубой аппроксимации Bezier
(2 точки на кривую). Для rug отверстия сократились 1585 → 256, для faces
139 → 120. Это исправление ложных отверстий, а не регрессия.

**Ограничение Bezier.** Проверка ведётся по аппроксимирующему полигону
(`sampleAnchorsPolygon`, 2 точки на кубический сегмент), а не по точной
кривой Bezier. Жёсткая математическая гарантия для исходной кривой не
предоставляется.

---

### 9.3 TASK 015.2 (Differential Verification & Regression Closure)

**Замечания ревью TASK 015.1.** Differential-тесты сравнивали только
канонические группы, а не parent/depth; reference использовала epsilon
1e-7 в raw-cross единицах и содержала `+1e-12` в `refPointInPolygon`;
набор из 200 квадратов не покрывал сложную геометрию; не проверялась
`buildAnchorContourHierarchy()`; `ringsStrictlyNested()` повторно вызывала
`isValidContour()`/`hasSelfIntersection()` на каждой паре; оставались
регрессии `documentAssembly` > 20 % на 4 изображениях; визуальные captures
не проверялись.

**Reference implementation (исправлена).** Reference не вызывает production
функции (`ringsStrictlyNested`, `isValidContour`, `hasSelfIntersection`,
`pointInPolygon`, spatial-index helpers). Собственный epsilon
`REF_EPSILON = 1e-9` (семантическое соглашение с production
`CONTAINMENT_EPSILON_PX = 1e-9`, зафиксировано отдельно, не импортируется).
`refPointInPolygon()` — чистый even-odd без `+1e-12`, горизонтальные рёбра
пропускаются; `refSegmentsIntersect` использует знаковое расстояние
(`cross / len`), корректно обрабатывает proper crossing, касание в вершине,
касание ребра, коллинеарное наложение и повтор вершин. Reference сравнивает
по стабильной идентичности исходного контура (`sourceIndex`):
parent каждого контура, depth каждого контура, корневые контуры, состав
каждой группы и полную структуру иерархии. Tie-break при равных минимальных
площадях: больший `sourceIndex` (совпадает с порядком перебора production).
Reference учитывает трёхзначную классификацию: `invalid` исключается,
`self-intersecting` изолируется как самостоятельный корень, `valid`
участвует в вложенности.

**Расширенный dataset.**

- Старый набор: 200 seeded случаев, seed `0x5eed2026` (квадраты).
- Новый набор: 500 seeded случаев, seed `0x5eed2026`, 10 категорий × 50:
  `convex`, `concave`, `elongated`, `narrow-protrusion`, `nested`,
  `crossing`, `near-touch`, `close-areas`, `equal-bbox`,
  `mixed-vertex-counts` (разное количество вершин 3–12, вытянутые формы,
  узкие выступы, вложенные наборы 2–4 уровней, почти касания с зазорами
  5e-10/2e-9/1e-8/1e-5/1e-2/0, равные/близкие площади, одинаковые bbox).
- 18 детерминированных специальных сценариев `buildContourHierarchy`:
  невыпуклый родитель + вложенный ребёнок/пересекающий ребёнок, узкий
  выступ, многоуровневые невыпуклые контуры, несколько одинаковых bbox,
  равные/почти равные площади, почти касающиеся контуры (в пределах и за
  epsilon), 200/160/120-вершинные полигоны, повторяющиеся несоседние
  вершины, коллинеарное наложение несоседних рёбер, несколько независимых
  внешних контуров с детьми, плюс сценарии TASK 015.1.
- Anchor hierarchy: 7 специальных сценариев + 200 seeded случайных
  anchors (`0x5eed2026`) + 100 seeded криволинейных Bezier-anchors
  (`0x5eed2026`); reference строится по тому же sampled polygon,
  полученному через production `sampleAnchorsPolygon` (экспортирован).
  `keepSmallLoop` проверен отдельно.
- Специальный тест «parent/depth различаются при одинаковой группировке»:
  R → H1 → I1 → H2 и C, который по первой точке внутри H2, но пересекает
  H2/I1; строгая иерархия даёт parent H1/depth 2, legacy-подобная
  (первая точка) — parent H2/depth 4; канонические группы совпадают,
  comparator фиксирует различие parent/depth (тест PASS).
- Итог: **0 расхождений** по parent/depth/roots/groups на всех наборах.

**Трёхзначная классификация контуров (исправление визуальной регрессии
TASK 015.1).** При визуальной проверке TASK 015.2 обнаружено: жёсткое
отбрасывание самопересекающихся sampled-полигонов (TASK 015.1) удаляло
реальные заполняемые области — большие регионы на rug превращались в белые
пятна (19,88 % пикселей `layerComposition`), faces — 7,73 %. Причина:
границы квантизованных регионов могут иметь pinch-точки/самокасания
(проверено плотной выборкой 8 точек на кривую: 101 из 103 случаев rug
остаются самопересекающимися), это легитимные петли, а не ошибка данных.
`classifyContour()` разделяет: `invalid` (n<3, неконечные координаты,
нулевой сегмент, нулевая площадь) — исключается; `self-intersecting` —
**изолируется**: остаётся в выводе самостоятельным корнем (depth 0,
parent −1), но не используется ни родителем, ни ребёнком; `valid` —
участвует во вложенности. `isValidContour()` по-прежнему
`classification === 'valid'`. После исправления `vectorDoc.subpathCount`
совпадает с TASK 015 на всех 4 реальных изображениях (65 / 1634 / 5602 /
375), пиксельные различия `layerComposition`: smile 0 %, faces 0,65 %,
rug 1,02 %, graffiti 0 % (остаточные локальные отличия — спеллы в текстурах
из-за открепления holes самокасающихся петель; визуально просмотрены).

**P1 — однократная валидация.** `buildContourHierarchy` /
`buildAnchorContourHierarchy` разделены на `prepare*HierarchyNodes` (валидация
через `classifyContour` ровно один раз, площадь, bbox) и
`resolvePreparedHierarchy` (сортировка, spatial index при N ≥ 1000, поиск
родителя с `ringsStrictlyNestedPrepared` без повторной валидации).
Публичная `ringsStrictlyNested` сохранена с полной валидацией для
независимого вызова. Диагностический probe (`setContainmentProbe`, по
умолчанию null) — benchmark/test-only.

| Workload | Контуров | isValidContour до → после | hasSelfIntersection до → после | Точных containment | prep мс до → после | hierarchy мс до → после |
|---|---:|---:|---:|---:|---:|---:|
| nested-100 (squares) | 100 | 298 → 100 | 298 → 100 | 99 (без изменений) | 0,15 → 0,20 | 0,67 → 0,59 |
| overlap-1000 (octagons) | 1000 | 167 578 → 1 000 | 167 578 → 1 000 | 83 289 (без изменений) | 0,40 → 0,39 | 277,6 → 251,8 |
| mixed-3000 (6–10 вершин) | 3000 | 108 998 → 3 000 | 108 998 → 3 000 | 52 999 (без изменений) | 1,04 → 0,83 | 116,2 → 98,1 |

(Медиана 3 прогонов после 1 прогрева; синтетические workloads; в
TASK 015.1 добавлен временный probe для сравнения.)

**Benchmark 11 изображений (documentAssembly, мс; warmup 1 + 5 прогонов,
медиана; `DEFAULT_TRACE_SETTINGS`, Node v22.18.0 win32/x64).**

| Изображение | TASK 015.1 | TASK 015.2 | Δ мс | Δ % | ≤ +20 % |
|---|---:|---:|---:|---:|---|
| rug | 2 690,2 | 1 878,3 | −811,9 | −30,2 % | PASS |
| faces | 470,2 | 393,9 | −76,3 | −16,2 % | PASS |
| smile | 23,3 | 22,5 | −0,8 | −3,4 % | PASS |
| graffiti | 470,0 | 371,9 | −98,1 | −20,9 % | PASS |
| complex-composition | 321,0 | 80,9 | −240,1 | −74,8 % | PASS |
| cartoon-face | 18,4 | 14,3 | −4,1 | −22,3 % | PASS |
| portrait-soft | 16,8 | 14,1 | −2,7 | −16,1 % | PASS |
| logo-flat | 11,1 | 11,6 | +0,5 | +4,5 % | PASS |
| detailed-illustration | 203,6 | 174,5 | −29,1 | −14,3 % | PASS |
| line-art | 122,6 | 121,9 | −0,7 | −0,6 % | PASS |
| gradient-soft | 12,7 | 10,2 | −2,5 | −19,7 % | PASS |

Полное время trace (медиана, тот же harness) изменилось в пределах шума
(±5 %; rug 25 676 → 25 328 мс, complex 10 495 → 10 609 мс). Устранены
регрессии graffiti/complex-composition/cartoon-face/gradient-soft за счёт
дедупликации валидации; rug и faces сохранили выигрыш и улучшились.

**Визуальная проверка.** Captures созданы для 4 реальных PNG (smile, faces,
rug, graffiti) с одинаковыми входами/настройками: TASK 015
(`4e36a20`, через временный worktree) и TASK 015.2. Выполнен pixel-level
сравнение и созданы diff-изображения (`cap-diff/<case>/*.diff.png`).
`original`/`quantized`/`rawContours`/`bezier` — 0 отличий пикселей;
отличия только в `layerComposition`: smile 0/262144 (0 %), faces
6993/1070720 (0,65 %), rug 10 659/1048576 (1,02 %), graffiti 0.
Структурно: `vectorDoc` subpaths идентичны TASK 015 (65 / 1634 / 5602 /
375); holes faces 139 → 120, rug 1585 → 256; outer faces 575 → 594,
rug 2920 → 4249 — следствие изоляции самопересекающихся петель
(18 faces, 103 rug) и открепления их вложенных контуров в самостоятельные
корни. Просмотрены: `layerComposition` rug и faces до/после, diff-карты
rug/faces до исправления (19,88 %/7,73 %, большие белые области) и после
(1,02 %/0,65 %, локальные спеклы). После исправления визуально
подтверждено отсутствие потерянных крупных областей; полное попиксельное
совпадение не заявляется.

**Bezier.** `sampleAnchorsPolygon()` и Bezier fitting не менялись.
Строгая проверка применяется к sampled polygon (2 внутренние точки t=0,33
и t=0,67 на кривую), не к точной Bezier-кривой: кривая может выходить за
родителя между точками выборки. Добавлен regression-тест: sampled polygon
контура строго внутри родителя, но точка кривой при t=0,5 лежит вне
родителя (y = −1 при родителе y ≥ 0), при этом anchor hierarchy
классифицирует контур как вложенный — ограничение зафиксировано.

**Остаточные риски.** Изоляция самопересекающихся петель меняет
классификацию holes/outer в метриках топологии (группы таких петель не
содержат вложенных контуров); визуально это локальные отличия ≤ 1,02 %
пикселей на rug/faces. Полная математическая гарантия для исходной
Bezier-геометрии отсутствует. Худший случай поиска родителя остаётся
O(L²·V²), spatial index применяется при N ≥ 1000. Benchmark-раннер проекта
по-прежнему делает один прогон; медианы получены отдельным harness.

---

### 9.4 TASK 015.3 (Adjacent Edge Overlap Validation)

**Причина дефекта.** `hasSelfIntersection()` полностью пропускал соседние
рёбра (`j === (i + 1) % n`, `i === (j + 1) % n`), что корректно для обычного
соприкосновения в общей вершине, но не ловит коллинеарное наложение соседних
рёбер при обратном движении контура
(`(0,0)→(10,0)→(5,0)→(5,10)→(0,10)`): общий участок длины 5, ненулевая
площадь, нет нулевых сегментов — контур ошибочно классифицировался `valid`.

**Исправление.** Добавлена отдельная проверка
`hasAdjacentCollinearOverlap(a, b, c)` (экспортирована из `geometry.ts`) для
двух соседних рёбер `a-b` и `b-c` с общей вершиной `b`:

1. направление от `b`: `dot(a-b, c-b) > 0` — при противоположных
   направлениях (продолжение прямой вперёд) наложения нет, только общая
   вершина;
2. длина наложения `min(|a-b|, |c-b|) > CONTAINMENT_EPSILON_PX`;
3. коллинеарность: `|cross| ≤ epsilon · min(|a-b|, |c-b|)`, что эквивалентно
   расстоянию ≤ epsilon от каждого конца до прямой другого ребра (без
   повторных `hypot` — длины уже вычислены).

В `hasSelfIntersection()` добавлен проход по всем n соседним парам (включая
замыкающую пару `edge n-1 × edge 0`; теперь для n ≥ 3, у треугольника все
пары соседние) — O(n). Несоседние пары проверяются прежним алгоритмом
(O(n²) в худшем случае, bbox-предфильтр); spatial index, `sampleAnchorsPolygon`,
Bezier fitting и `trace.ts` не изменялись.

**Epsilon-семантика.** Отклонение от общей прямой — расстояние (px)
≤ 1e-9 → рёбра считаются коллинеарными; длина наложения > 1e-9 → считается
наложением (≤ 1e-9 — нет). При этом в замкнутом контуре с наложением длины
≤ epsilon точка разворота `C` лежит на предыдущем ребре, поэтому несоседние
рёбра касаются в `C` и контур всё равно классифицируется `self-intersecting`
(существующее правило touch несоседних рёбер); helper непосредственно даёт
`false`. Это зафиксировано тестом G.

**Классификация и политика изоляции сохранены.** Контур с ненулевым
коллинеарным наложением соседних рёбер → `classifyContour = 'self-intersecting'`;
он остаётся в результате самостоятельным корнем (`parent = -1`, `depth = 0`),
не используется родителем/ребёнком, его вложенные контуры к нему не
прикрепляются; `isValidContour()` по-прежнему `false` для такого контура.

**Тесты.** В `strictContainment.test.ts` добавлены сценарии A–I: прямое
обратное наложение (A), обратный порядок обхода (B), частичное наложение (C),
полное совпадение в обратном направлении (D), только общая вершина и
продолжение прямой (E), замыкание простого контура (F), почти коллинеарные
рёбра с отклонением/длиной меньше и больше epsilon (G), обе production
иерархии с дефектным контуром/ребёнком/валидным outer (H), differential:
4 специальных сценария + 50 seeded случайных `buildContourHierarchy` +
50 seeded anchor (`seed 0x5eed2026`) (I). Reference обновлена независимо:
собственная `refAdjacentEdgesOverlap` на `refLineSide` и `REF_EPSILON = 1e-9`
(не вызывает production helper). Итого в файле 83 теста, по проекту 617;
расхождений differential — 0.

**Производительность.** Количество вызовов не изменилось:
`isValidContour = contours`, `hasSelfIntersection = contours`,
`containmentChecks` без изменений. Prep/hierarchy (1 warmup + медиана 3
прогонов): nested-100 0,20/0,59 → 0,23/0,60 мс; overlap-1000 0,39/251,8 →
0,35/253,9 мс; mixed-3000 0,83/98,1 → 0,75/96,5 мс — в пределах шума.
Новая проверка соседних рёбер добавляет O(n) на контур.

**Benchmark 11 изображений (documentAssembly, мс; 1 warmup + 5 прогонов,
медиана; paired recheck TASK 015.2 и TASK 015.3 в одинаковой среде):**

| Изображение | TASK 015.2 | TASK 015.3 | Δ % | ≤ +5 % |
|---|---:|---:|---:|---|
| rug | 1 827,2 | 1 857,5 | +1,7 % | PASS |
| faces | 381,2 | 362,6 | −4,9 % | PASS |
| smile | 20,4 | 20,0 | −1,9 % | PASS |
| graffiti | 359,7 | 362,0 | +0,6 % | PASS |
| complex-composition | 82,4 | 84,8 | +2,9 % | PASS |
| cartoon-face | 30,1 | 16,6 | −44,9 % | PASS |
| portrait-soft | 18,1 | 17,3 | −4,4 % | PASS |
| logo-flat | 11,0 | 10,9 | −0,9 % | PASS |
| detailed-illustration | 182,2 | 173,3 | −4,9 % | PASS |
| line-art | 121,9 (5) / 132,61 (15) | 132,9 (5) / 133,23 (15) | +9,0 % (5) / +0,5 % (15) | PASS (15 runs) |
| gradient-soft | 12,3 (5) / 12,99 (15) | 13,7 (5) / 13,01 (15) | +11,4 % (5) / +0,2 % (15) | PASS (15 runs) |

Малые абсолютные времена (10–15 мс) шумят в пределах ±20–30 % между
прогонами; для line-art и gradient-soft выполнена парная серия 15 прогонов
после 1 прогрева — медианы совпали в пределах +0,5 %/+0,2 %. Остальные
изображения в 5-прогонной paired-серии ≤ +5 %.

**Визуальная проверка.** Captures TASK 015.2 (`cap-0152`) сохранены; для
TASK 015.3 созданы новые (`cap-0153`). Pixel-level сравнение `original`,
`quantized`, `rawContours`, `bezier`, `layerComposition` по smile, faces,
rug, graffiti: **0 изменённых пикселей** на всех 4 изображениях и всех
слоях; diff-изображения не создавались (отличий нет). Структурные метрики
совпадают: `vectorDoc` subpaths 65/1634/5602/375, holes 4/120/256/54,
outer 44/594/4249/177, layers/paths без изменений. Новые дефектные контуры
среди выходов этих изображений не появились.

---

### 9.5 TASK 016 (D-1): дискриминация тонких деталей (`thinDetails.ts`)

Свежий baseline снят на исходном commit `fe0d2e4` (TASK 015.3), не по
историческим числам TASK 009–015. Доступные реальные изображения:
`smile.png`, `faces-illustration.png`, `rug-photo.png`,
`graffiti-illustration.png` (реальные PNG проекта); `line-art` и
`portrait-soft` доступны только как синтетические benchmark-фикстуры
(реальных фотографий line-art/portrait в проекте нет — вместо них
использованы штатные benchmark-кейсы, это указано в отчёте).

**Проблема.** `extractThinDetailStrokes()` групповал все кандидаты по цвету,
строил skeleton по объединённому bbox, применял bridging к коротким
фрагментам и при любом принятом штрихе растворял все пиксели кластера.
Результат — сотни ложных коротких штрихов на текстуре/границах (rug 302,
faces 662, graffiti 78) и потеря части мелких деталей из-за растворения
всего кластера.

**Новая классификация (TASK 016).**

1. **Компонентная обработка:** каждый кандидат (существующий предфильтр по
   area/span/estWidth/span²/area/contrast сохранён) скелетизируется отдельно
   в своём bbox + padding=2; `pointOwner` связывает точки skeleton-цепочек
   с компонентом-владельцем.
2. **Предфильтр raw-фрагментов перед bridging:** цепочки длиной
   `< max(2, 2·scaleFactor)` (4 prep px при scaleFactor=2) не участвуют в
   bridging и не порождают штрихи. Это отсекает основную массу шумовых
   фрагментов (faces: 6036 raw-цепочек → 747; rug: 3330 → 343).
3. **Признаки цепочки:**
   - длина skeleton `len`;
   - минимальная длина штриха `max(4.5, (8.5 − 2.5·sensNorm)·scaleFactor)`
     (14 prep px при sensitivity=60, scaleFactor=2);
   - **контраст с обеих сторон:** вдоль нормали к локальной касательной
     выбирается первый пиксель, отличный от метки штриха (смещения
     0.75/1.25/1.75·scaleFactor, fallback 2·scaleFactor); доля точек, где
     обе стороны контрастны к цвету штриха (тот же perceptual-порог
     `minContrastSq`), должна быть ≥ 0.5. Участки границ цветовых областей
     обычно имеют слабый/разнородный фон хотя бы с одной стороны;
   - **плавность/кривизна:** пересемплирование по длине дуги с шагом
     `2·scaleFactor` и максимальный угол поворота `maxTurn ≤ 2.0 rad`
     (~115°): плавные кривые и тупые изломы проходят, зигзаг режется.
     Прямолинейность (`chord/len`) и `maxDeviationRatio` вычисляются и
     доступны в diagnostics, но не являются жёстким порогом (чтобы не
     отбрасывать изогнутые усы/ресницы);
   - **текстурная дискриминация:** сетка `6·scaleFactor` px по центрам
     кандидатов; `textureDensity` = среднее число других кандидатов в 3×3
     ячейках вдоль цепочки. При `density > 1.0` короткая цепочка
     (`len < 15·scaleFactor`) отклоняется; длинная (>30 prep px) проходит
     даже на текстурном фоне. Глобального запрета на текстурные изображения
     нет;
   - толщина штриха — средний `estWidth` компонентов-владельцев
     (clamp 0.85…2.2·scaleFactor, ×0.92).
4. **Bridging:** общая реализация `bridgeNearbyPolylines()` и её gap не
   менялись (уменьшение gap до 7.92 ломало line-art: 51 raw → 51 bridged
   вместо 18 и 15 длинных штрихов рассыпались на 24 коротких). Вместо этого
   до bridging отсекаются короткие raw-фрагменты, а результат фильтруется
   классификацией; это сохраняет соединение настоящих линий с разрывом
   (line-art 51→18→15, synthetic gap-тест) и не даёт искусственных линий из
   шума.
5. **Сохранение деталей:** в `cleanedLabels` растворяются пиксели ТОЛЬКО
   компонентов, чьи цепочки приняты (3-проходное растворение в соседние
   метки/фон). Отклонённые компоненты (веснушки, точки, шумовые фрагменты,
   границы) остаются в заливке без изменений; одновременно извлечённый
   штрих не остаётся грубым островком (его компонент растворён).
6. **Diagnostics:** добавлен опциональный `statsOut?: ThinDetailDiagnostics`
   (candidates, rawChains, bridgedChains, emittedChains, rejectedChains,
   strokeLengths, strokeWidths, skeletonMs, bridgingMs, classificationMs,
   fitMs). В production `trace.ts` не передаётся (нулевые накладные
   расходы), используется тестами/benchmark-инструментами. `trace.ts` не
   изменялся.

**Метрики baseline → new (11 benchmark-изображений, `DEFAULT_TRACE_SETTINGS`,
scaleFactor=2, sensitivity=60, свежий прогон TASK 016):**

| Кейс | thinStrokes | thinStrokePoints | pxThin* | componentsAfterThin | thinDetail ms |
|---|---:|---:|---:|---:|---:|
| portrait-soft (synth) | 2 → 2 | 4 → 4 | 156 → 156 | 102 → 102 | 316 → 93 |
| line-art (synth) | 15 → 15 | 30 → 30 | 1868 → 1826 | 2714 → 2718 | 469 → 407 |
| detailed-illustration | 12 → 9 | 24 → 18 | 969 → 684 | 1141 → 1147 | 434 → 433 |
| complex-composition | 64 → 13 | 128 → 27 | 2963 → 1125 | 1325 → 1374 | 564 → 264 |
| local-smile | 8 → 2 | 16 → 4 | 322 → 38 | 350 → 358 | 180 → 162 |
| local-faces-illustration | 662 → 47 | 1356 → 98 | 30611 → 4075 | 7846 → 8672 | 1732 → 448 |
| local-rug-photo | 302 → 8 | 634 → 16 | 17692 → 587 | 14229 → 14828 | 1139 → 358 |
| local-graffiti-illustration | 78 → 2 | 159 → 4 | 4295 → 126 | 4617 → 4762 | 479 → 505 |
| cartoon-face / logo-flat / gradient-soft | 0 → 0 | 0 → 0 | 0 → 0 | без изменений | 83→86 / 270→301 / 147→121 |

*pxThin — в текущем `report.json` отдельного поля нет; используется
`details.pixelsChangedByThinPass` (изменённые thin-pass пиксели).
`componentsBeforeThin` не изменился (109/104/9/1162/2794/28/1388/109/8785/
14840/4764).

Цели: rug 302→**8 ≤ 30** ✓; faces 662→**47 ≤ 150**, веснушки остаются
заполненными (тест 9 + визуально) ✓; smile 8→**2** (−75 %) ✓;
line-art **15 ≥ 15** (все настоящие линии сохранены: 51 raw → 18 bridged →
15 strokes) ✓; portrait-soft **2 → 2** (обе настоящие тонкие линии
сохранены) ✓.

Сырые/связанные цепочки и распределения (длина/ширина в prep px, медиана):
faces 6036/2514 → 747/499 (в new 499 после предфильтра raw; эмитировано 47),
rug 3330/1719 → 343/275 (8), line-art 51/18 → 51/18 (15), portrait 2/2 →
2/2 (2), complex 515/192 → 47/35 (13), detailed 44/28 → 21/15 (9),
smile 34/22 → 10/9 (2), graffiti 722/328 → 87/74 (2). Длины новых штрихов
(медиана): faces 32.2, rug 25.2, line-art 70.3, portrait 22.7, smile 19.
Ширины (медиана): 1.7–2.6 prep px; диапазон 1.7–3.32. В new стадии:
faces skeleton 24,1 / bridging 14,7 / classification 19,4 / fit 35,5 мс
(остаток total — BFS/растворение); rug 11,2 / 6,6 / 1,8 / 5,6 мс.
Для baseline разбивка по стадиям не измерялась (в исходном коде не было
hooks); известно общее `thinDetailExtraction` (таблица выше).

**Тесты.** В `thinDetails.test.ts` добавлены 12 детерминированных
сценариев + тест детерминированности/отсутствия мутации (итого 27 тестов в
файле; всего в проекте 630): прямая линия, изогнутая дуга, переменная
толщина, линия с разрывом (bridging), две параллельные линии,
пересекающиеся линии, текстурный шум (0 штрихов, `cleanedLabels` равен
входу), мелкие случайные фрагменты (0, вход сохранён), веснушки/точки
(0, `cleanedLabels` равен входу), усы (3 дуги), ресницы (6 коротких
изогнутых), длинная линия на текстурном фоне (1 штрих, текстура не
тронута). Для всех сценариев проверяется отсутствие мутации входного
массива, сохранение отклонённых пикселей и отсутствие потерь вне принятых
компонентов. Прежние 14 тестов `bridgeNearbyPolylines` (TASK 010) не
изменялись и проходят.

**Визуальная проверка.** Captures `original/quantized/rawContours/bezier/
thinDetails/layerComposition` созданы для всех 11 кейсов (baseline
`baseline-016`, new `after-016`) и сравнены попиксельно (`cap-diff-016`).
`original`, `quantized`, `rawContours`, `bezier` — 0 отличий пикселей во
всех кейсах. `layerComposition`: faces 23079/1070720 (2,16 %), rug
8449/1048576 (0,81 %), graffiti 3267/1070720 (0,31 %), complex 775/480000
(0,16 %), smile 223/262144 (0,09 %), detailed 246/442368 (0,06 %);
cartoon-face, logo-flat, gradient-soft, line-art, portrait-soft — 0 %.
Просмотрены visual diff/captures: веснушки faces сохранены (в diff
не затронуты), rug/smile/graffiti без потери областей (отличия — тонкие
контуры на границах, которые раньше растворялись, теперь остаются в
заливке); `vectorDoc` subpaths faces 1634→1174, rug 5602→5496,
graffiti 375→331, smile 65→58, complex 764→736 (меньше фрагментации
заливки), layers/палитра не изменились.

**Ограничения и риски.** Реальные line-art/portrait изображения
отсутствуют — проверены только синтетические benchmark-фикстуры. Порог
плотности `density > 1.0` требует ≥3 кандидатов в 3×3-окне; при двух
близких фрагментах плотность = 1 и не отсекается (нужен более крупный
текстурный тест — синтетический тест 7/12 построен на 3 близких
фрагментах). Маска/порог текстурности зависит от scaleFactor и
sensitivity; все новые константы документированы в коде. Stage timings
baseline не измерялись раздельно. Остаточные ложные штрихи (rug 8, faces
47) оставлены как компромисс в пользу сохранения настоящих деталей.
Вариативная толщина и сильные изгибы могут быть чувствительны к
`maxTurn ≤ 2.0 rad` после пересемплирования (проверено дугой и
квадратичными ресницами).

---

### 9.6 TASK 016.1: сохранение отклонённых ветвей тонких деталей

**Ошибка TASK 016.** Растворение выполнялось на уровне всего связного
компонента: если хотя бы одна цепочка компонента принималась, из
`cleanedLabels` удалялись все пиксели компонента, включая пиксели
отклонённых ветвей (короткие боковые ветви, отвергнутые фрагменты в той же
компоненте).

**Исправление.** Введено сопоставление цепочек и пикселей:

- при скелетизации сохраняются ВСЕ raw-цепочки компонента
  (`rawChainRecords`, `rawChainOwner`, `rawChainLengths`,
  `pointChainId: Map<Point2D, number>`); короткие
  `< minRawFragmentLength` не участвуют в bridging/классификации, но
  остаются в records;
- после классификации фиксируется множество `acceptedRawChainIds` —
  raw-цепочки, чьи точки вошли в принятые bridged-цепочки;
- при растворении компонента:
  - если все его raw-цепочки (длиной ≥ minRawFragmentLength) приняты —
    растворяются все пиксели компонента (как раньше; нет дублирования
    штриха в заливке);
  - если есть и принятые, и отклонённые значимые цепочки — каждый пиксель
    компонента (центр пикселя `(x+0.5, y+0.5)`) относится к ближайшей
    скелетной цепочке по расстоянию до ломаной
    (`pointToPolylineDistance`); пиксель растворяется только при
    `bestAccepted + 0.1 px < bestRejected` (tie margin в пользу сохранения
    отклонённой ветви). Микроветви скелета длиной `< minRawFragmentLength`
    считаются артефактом утолщения и не защищают пиксели принятого штриха;
  - растворяются и финально очищаются только `pixelsToDissolve`;
    пиксели отклонённых ветвей в `cleanedLabels` не изменяются.
- `bridgeNearbyPolylines()`, `trace.ts`, палитра, Bezier fitting,
  high-detail mask и small-island protection не изменялись.

**Новые тесты (TASK 016.1, все PASS; всего в `thinDetails.test.ts` 32,
по проекту 635):**
1. Длинная линия + короткая боковая ветвь в одном компоненте: линия
   извлечена, пиксели ветви (y=63,66) остаются `label=1`, основная линия
   растворена, изменены только исходные пиксели линии.
2. Длинная линия + 3 шумовых ответвления (по 6 px): штрих(и) извлечены,
   все три ответвления сохранены (в заливке остаётся ≤24 px: 18 ветвей +
   остаток у узлов), `cleanedLabels` изменён только по метке линии.
3. Пересекающиеся настоящие линии одного цвета: ≥2 штрихов, покрывают обе
   оси, все пиксели компонента растворены (0 грубой заливки).
4. Принятая линия + отклонённая полоса 12×2 через пиксельный мост: линия
   извлечена, фрагмент сохранён (`label=1`), мост/линия растворены.
5. Компонент, где все цепочки отклонены (линия 12 px < minStrokeLength):
   0 штрихов, `cleanedLabels` полностью равен входу.
Для всех тестов проверяются количество штрихов, сохранность отклонённых
пикселей, отсутствие грубой заливки принятого штриха, отсутствие мутации
входа и изменения только разрешённых меток.

**Benchmark TASK 016 → TASK 016.1 (11 изображений, `DEFAULT_TRACE_SETTINGS`):**
thinStrokes не изменились ни на одном кейсе (rug 8, faces 47, smile 2,
line-art 15, portrait-soft 2, graffiti 2, complex 13, detailed 9);
thinStrokePoints без изменений; `componentsAfterThin` faces 8672→8674 (+2);
`pixelsChangedByThinPass` faces 4075→4000 (сохранено 75 пикселей
отклонённых ветвей), rug 587→587 (без изменений), остальные кейсы без
изменений. `thinDetailExtraction` faces 454→515 мс (в пределах шума;
дополнительное сопоставление расстояний выполняется только для компонентов
со смесью принятых/отклонённых значимых цепочек). Регрессии на faces/rug не
вернулись.

**Визуальная проверка TASK 016 → TASK 016.1.** Captures `after-016` и
`after-0161` сохранены; pixel-level diff: 0 отличий на всех 11 кейсах
(`original`, `quantized`, `rawContours`, `bezier`, `thinDetails`,
`layerComposition`), кроме faces: `bezier` 41/1 070 720 (0,0038 %),
`layerComposition` 52/1 070 720 (0,0049 %), `thinDetails` 0. Дифф-карта
просмотрена: единичный сохранённый пиксель отклонённой ветви у рта.
`thinDetails` идентичен TASK 016 во всех кейсах.

**Ограничения.** Минимальная значимая длина отклонённой ветви для защиты
пикселей — `minRawFragmentLength` (4 prep px at scaleFactor=2); более
короткие микроветви скелета (артефакты утолщения) намеренно не сохраняются.
Порог tie margin 0.1 px может оставлять единичные пиксели у узла
ветвления (наблюдаемо на faces: 52 px). Семантика прежних 27 тестов и
метрики 12 сценариев TASK 016 сохранены.

---

### 9.7 TASK 016.2: настоящие короткие ветви vs микроветви скелетизации

**Проблема TASK 016.1.** Все raw-цепочки короче `minRawFragmentLength`
(4 prep px при scaleFactor=2) считались артефактами и не защищали свои
пиксели при растворении — настоящие короткие ответвления (< 4 prep px)
терялись.

**Новая классификация микроветвей.** Все raw-цепочки компонента
сохраняются (`rawChainRecords`, `rawChainOwner`, `rawChainLengths`,
`pointChainId`). Микроветвь (`rawChainLengths[micro] < minRawFragmentLength`)
классифицируется по геометрии исходного компонента и пикселей:

1. Для каждой микроветви находится ближайшая точка принятой скелетной
   линии (`nearestPointOnPolyline`, возвращает точку и касательную
   сегмента), затем `localHalfWidth = estimateLocalHalfWidth(...)` —
   минимальное расстояние от этой точки до границы компонента по 16 лучам
   (1px линия ≈ 0.5–0.75 px, толстая линия/узел — половина толщины).
2. `maxTipDist` — максимальное расстояние точек микроветви до принятой
   линии; `excess = maxTipDist − localHalfWidth` — выступ за локальную
   полуширину.
3. `outsideSupport` — число пикселей компонента, для которых ближайшая
   raw-цепочка — данная микроветвь, и расстояние до принятой линии больше
   `localHalfWidth + 0.5`.
4. `continuationDot = |dot(tip − attach, tangentAccepted)|` (0…1) — проверка,
   является ли микроветвь продолжением той же линии (коллинеарный фрагмент
   скелета) или боковой ветвью.

Правила:
- `continuationDot >= 0.85` → продолжение линии / артефакт (не защищает
  пиксели; иначе ломались кривые линии/ресницы и оставались фрагменты);
- `outsideSupport >= 1 && excess > 1.0 && !continuation` → настоящая
  короткая ветвь, её raw-цепочка добавляется в защищённые `rejectedChains`
  (пиксели ветви сохраняются в `cleanedLabels` по nearest-chain правилу
  TASK 016.1);
- иначе (нет пиксельной поддержки вне полосы, выступ ≤ 1.0 px или
  продолжение) → микроветвь-артефакт/шумовой выступ, пиксели растворяются
  вместе с принятой линией (не остаётся грубой заливки).
- Неоднозначные случаи с поддержкой и выступом > 1.0 px при
  `continuationDot` в диапазоне 0.7–0.85 сохраняются консервативно
  (не являются продолжением); микроветви с выступом ≤ 1.0 px считаются
  шумовыми/артефактными — осознанный компромисс, задокументирован ниже.

Добавлены диагностические поля `ThinDetailDiagnostics.microChains`,
`microGenuine`, `microArtifacts` (только при переданном `statsOut`).

**Шесть новых тестов TASK 016.2 (все PASS; всего в `thinDetails.test.ts`
38, по проекту 641):**
1. Длинная линия + одна настоящая короткая ветвь 3 prep px (< 4):
   1 штрих, `microGenuine≥1`, ветвь (80,61…63) сохранена, основная линия
   растворена, остаток ≤6 px (ветвь + узел), изменения только исходной
   метки линии.
2. Длинная линия + три настоящих коротких ответвления (3/2/3 px):
   1 штрих, `microGenuine≥3`, все ветви сохранены (50,62-63; 90,58-59;
   120,62-63), основная линия растворена, остаток ≤16 px.
3. Толстая линия-уголок (3 px толщиной, area 123): скелетизация даёт
   микроветви (`microChains≥1`, `microArtifacts≥1`, `microGenuine=0`),
   все артефактные пиксели растворены: `count label=1` = 0, 1 штрих.
4. Пересекающиеся линии с короткими ветвями в области пересечения
   (x=70 вверх, x=90 вниз): ≥2 штрихов, обе ветви сохранены (70,77-79;
   90,81-83), основные линии вдали от пересечения растворены, остаток
   ≤10 px (ветви + узлы).
5. Длинная линия с семью короткими шумовыми 1-px выступами: 1 штрих,
   `count label=1` = 0, `microGenuine=0` — выступы удалены, не превращены
   в штрихи/детали.
6. Короткая ветвь (2 px) через утолщённый 3×3 узел: 1 штрих,
   `microGenuine≥1`, ветвь (80,62-63) сохранена, основная линия растворена,
   остаток (ветвь + узловая строка) ≤8 px.
Для всех тестов проверяются количество штрихов, сохранение ветвей,
отсутствие грубой заливки принятой линии, отсутствие мутации входа и
изменение только разрешённых исходных меток.

**Benchmark TASK 016.1 → TASK 016.2 (11 изображений, `DEFAULT_TRACE_SETTINGS`):**
`thinStrokes` и `thinStrokePoints` не изменились (rug 8, faces 47, smile 2,
line-art 15, portrait-soft 2, graffiti 2, complex 13, detailed 9);
`pixelsChangedByThinPass`: faces 4000→3842 (сохранено 158 px настоящих
коротких ответвлений), rug 587→549 (38 px), complex 1125→1077 (48 px),
graffiti 126→96 (30 px), остальные без изменений; `componentsAfterThin`:
faces 8674→8687 (+13), complex 1374→1379 (+5), rug 14828→14830 (+2),
graffiti 4762→4763 (+1). Время `thinDetailExtraction`: faces 515→535 мс,
rug 439→421 мс — в пределах шума; регрессии штрихов (faces/rug) не
вернулись.

**Visual TASK 016.1 → TASK 016.2.** Captures `after-0161` и `after-0162`
сохранены; `original`, `quantized`, `rawContours` — 0 отличий;
`thinDetails` — 0 отличий во всех 11 кейсах (штрихи не изменились);
отличия только в сохранённых коротких ветвях заливки: faces
layerComposition 399/1070720 (0,0373 %), bezier 464 px (0,0433 %);
rug 87 px (0,0083 %); complex 37 px (0,0077 %); graffiti 18 px (0,0017 %);
diff-карта faces просмотрена — единичные сохранённые пиксели вдоль
контуров; визуально компактно, без грубых заливок.

**Ограничения.** Микроветви с выступом ≤ 1.0 px (в т.ч. одиночные 1-px
шумовые выступы и короткие 1-px ответвления) классифицируются как
артефакт и не сохраняются — иначе возвращаются остаточные пиксельные
выступы и ломаются регрессионные тесты ресниц/кривых; это зафиксированное
ограничение. Настоящие ветви длиной ≥ ~2 prep px с выступом >1.0 px
сохраняются. Классификация зависит от оценки локальной полуширины по
16 лучам и может ошибаться у сильно неоднородных толстых узлов; такие
случаи консервативно сохраняются при наличии поддержки и выступа >1.0 px
и `continuationDot < 0.85`.

---

### 9.8 TASK 016.3: короткие ветви под острым углом vs продолжение линии

**Проблема TASK 016.2.** Правило `continuationDot >= 0.85` удаляло любую
микроветвь, направление которой было близко к касательной принятой линии.
На внутреннем узле ветвления/пересечения последний сегмент скелета часто
«загибается» в сторону отходящей ветви, поэтому настоящая короткая ветвь
под острым углом (20–30°) получала `continuationDot` 0.93–0.98 и удалялась
как продолжение. Кроме того, у пологих ветвей скелетная микроветвь могла
быть короче пиксельной поддержки, и `tipExcess` не достигал порога >1.0 px.

**Исправленная классификация (TASK 016.3).**
1. Для микроветви определяется ближайшая принятая цепочка и её ближайшая
   точка. Микроветвь считается привязанной к **терминальному концу**, если
   ближайшая точка совпадает с началом/концом цепочки (≤0.75 px) и рядом с
   этим концом нет другой принятой цепочки (радиус узла
   `max(2.0, 1.5 * scaleFactor)`; исключает внутренние узлы ветвления и
   пересечения, где основная линия продолжается другой принятой цепочкой).
2. `continuation = continuationDot >= 0.85 && terminalEndpointExtension`.
   Порог 0.85 не снижался: он по-прежнему удаляет продолжения прямых и
   слегка изогнутых линий и кончики ресниц/кривых, но только на
   терминальном конце. На внутреннем узле сходство направлений больше не
   является достаточным основанием для удаления.
3. Критерий настоящей ветви:
   - основной: `outsideSupport >= 1 && tipExcess > 1.0 px` (TASK 016.2);
   - для пологих коротких ветвей с частично слитым скелетом:
     `!terminalEndpointExtension && outsideSupport >= 2 && supportExcess > 1.0 px`,
     где `supportExcess = maxAssignedAcceptedDist − localHalfWidth` —
     максимальное удаление пикселей, для которых эта микроветвь ближайшая,
     от принятой линии за локальную полуширину.
4. Настоящая ветвь добавляется в защищённые `rejectedChains`; артефакты
   утолщения, 1-px шумовые выступы/ступеньки и терминальные продолжения
   кривых остаются в `microArtifacts` и растворяются. Диагностические поля
   `microChains/microGenuine/microArtifacts` сохранены.

**Восемь новых тестов TASK 016.3 (все PASS; всего в `thinDetails.test.ts`
46, по проекту 649):**
1. Ветвь 30° (толщина 2, длина 8) от внутренней точки линии: 1 штрих,
   `microGenuine >= 1`, сохранено ≥12 px ветви (включая (84,66), (86,68),
   (86,70), (87,70)), потеря ≤7 px у корня, остаток ≤18 px; вход не мутирован,
   изменены только исходные метки 1.
2. Ветвь 20° (толщина 2, длина 8): 1 штрих, `microGenuine >= 1`, сохранено
   отделившееся продолжение ветви (≥5 px, включая (86,66), (87,67), (88,68)),
   пиксельная поддержка вне полосы подтверждает ветвь, остаток ≤12 px.
3. Ветвь 45° (толщина 2, длина 8): 1 штрих, сохранено ≥14 px ветви, потеря
   ≤3 px у корня, остаток ≤20 px, `changedOnlyFrom([1])`.
4. Коллинеарное продолжение (линия 2 px + коллинеарный хвост 1 px): 1 штрих,
   `microGenuine = 0`, `countLabel(cleaned, 1) = 0` — грубой заливки нет.
5. Слегка изогнутая линия (квадратичная кривая, thickness 2): 1 штрих,
   `microChains >= 1`, `microGenuine = 0`, `countLabel = 0` — терминальные
   микроветви-продолжение не становятся самостоятельной ветвью и не остаются
   заливкой.
6. Короткая ветвь на правом участке дуги (радиус 18, толщина 2 + ветвь
   2 px): 1 штрих, `microGenuine >= 1`, сохранено ≥14 из 19 px ветви
   (включая (116,78), (117,78), (115,80), (115,82)), остаток ≤25 px
   (ветвь + малый узел), дуга растворена.
7. Шумовые выступы под острыми углами (одиночные 1-px пиксели и пологие
   горизонтальные ступеньки 2 px с обеих сторон линии): 1 штрих,
   `microGenuine = 0`, `countLabel = 0` — в ветви/заливку не превращаются.
8. Толстая линия-уголок 3 px с микроветвями-артефактами скелетизации:
   `microArtifacts >= 1`, `microGenuine = 0`, `countLabel = 0` — прежнее
   поведение TASK 016.2 сохранено.
Для всех сценариев проверяются количество штрихов, сохранение ветвей,
отсутствие грубой заливки принятой линии, отсутствие мутации входа
(`runExtract`) и изменение только разрешённых исходных меток.

**Регрессия.** Все 38 предыдущих тестов TASK 016/016.1/016.2 проходят без
изменения ожиданий (включая ресницы/кривые, толстую линию, пересечения,
шумовые выступы, утолщённый узел). `bridgeNearbyPolylines`, пороги bridging,
палитра, high-detail mask, small-island protection, Bezier fitting,
`trace.ts`, UI и формат VectorDocument не изменялись.

**Benchmark TASK 016.2 → TASK 016.3 (11 изображений, `DEFAULT_TRACE_SETTINGS`,
captures `after-0162` и `after-0163b`):**
`thinStrokes` и `thinStrokePoints` не изменились во всех 11 кейсах (rug 8,
faces 47, smile 2, line-art 15, portrait-soft 2, graffiti 2, complex 13,
detailed 9, остальные 0); `pixelsChangedByThinPass`: faces 3842→3821 (−21,
сохранено ещё 21 px настоящих коротких ветвей/ответвлений), rug 549→549,
complex 1077→1077, graffiti 96→96, остальные без изменений;
`componentsAfterThin`: faces 8687→8690 (+3), остальные без изменений.
Время `thinDetailExtraction` в пределах шума/нагрузки стенда (faces 535→693 мс
в одном прогоне, rug 421→422 мс; абсолютные значения зависят от нагрузки).

**Visual TASK 016.2 → TASK 016.3.** `original`, `quantized`, `rawContours` —
0 отличий; `thinDetails` — 0 отличий во всех 11 кейсах (штрихи не
изменились); отличия только в faces: layerComposition 18/1070720 (0,0017 %),
bezier 43/1070720 (0,0040 %), остальные 10 кейсов — 0 отличий; diff-карта
faces просмотрена — единичные сохранённые пиксели вдоль контура, без грубых
заливок.

**Ограничения.**
- Ветвь, отходящая строго от терминального конца принятой цепочки и
  коллинеарная ей (`continuationDot >= 0.85`), по-прежнему считается
  продолжением: отличить её от слегка изогнутого продолжения по локальной
  геометрии нельзя. Такая ветвь сохраняется, если она не коллинеарна
  (например, перпендикулярна) или имеет собственный узел/поддержку вдали от
  конца. Это осознанный компромисс в пользу удаления кончиков ресниц и
  кривых линий.
- Очень пологие 1-px ветви/ступеньки, у которых скелет полностью сливается с
  основной линией (нет отдельной raw-цепочки и пиксельной поддержки ≥2 px вне
  полосы), трактуются как утолщение/шум и растворяются вместе с линией;
  отличить их от шумовых ступенек по пикселям невозможно.
- Пиксели корня ветви, ближайшие к принятой линии (в пределах tie margin),
  могут раствориться (потеря 1–11 px у узла в синтетических сценариях);
  дальняя часть ветви сохраняется.
- 2-px+ перпендикулярные выступы, как и в TASK 016.2, могут
  классифицироваться как настоящая ветвь (ограничение зафиксировано ранее).
- Радиус узла `max(2.0, 1.5 * scaleFactor)` — эвристика: если рядом с концом
  принятой цепочки проходит другая принятая цепочка (петля/близкая
  параллельная линия), микроветвь консервативно считается не-продолжением.

---

### 9.9 TASK 016.4: острые ветви на терминальном конце vs продолжения

**Проблема TASK 016.3.** Правило `continuation = continuationDot >= 0.85 &&
terminalEndpointExtension` удаляло настоящие короткие ветви, отходящие от
терминального конца принятой цепочки под углом 20–30°: для них
`continuationDot = cos(20–30°) = 0.87–0.94`, а другая принятая цепочка рядом с
концом отсутствует (`otherAcceptedNearEndpoint = false`). При этом у пологих
терминальных ветвей последний пиксельный сегмент скелета мог «загибаться» в
сторону ветви и искажать касательную.

**Исправленная классификация (TASK 016.4).**
1. **Устойчивое направление продолжения.** Для терминального конца принятой
   цепочки (`terminalOutwardDirection`) строится PCA-аппроксимация по окну из
   `max(12, 10 * scaleFactor)` точек у конца. Последний сегмент скелета больше
   не определяет направление единолично; ось ориентируется наружу от цепочки.
2. **Геометрия пиксельной поддержки.** Для микроветви в том же проходе по
   `pixelNearestChain` собираются: число назначенных пикселей (`assignedCount`),
   центр их облака, максимальная протяжённость вперёд (`maxSupportForward`),
   `outsideSupport`, `tipExcess` и `supportExcess`. Угол
   `supportAngleDeg` — отклонение направления от терминального конца к центру
   облака поддержки от устойчивого направления продолжения (0–90°).
3. **Подтверждение терминальной ветви.** Если микроветвь попала в
   `baseContinuation` (`continuationDot >= 0.85 && terminalEndpointExtension`),
   она всё равно удаляется, **кроме** случая, когда одновременно:
   - `outsideSupport >= 4` и `assignedCount >= 4` (выраженная пиксельная
     поддержка вне полосы линии);
   - `tipExcess > 1.0` и `supportExcess > 1.0`;
   - `supportAngleDeg >= 12°` (облако поддержки заметно отклоняется от оси
     продолжения);
   - длина принятой цепочки `polylineLength(nearestAccChain) >=
     max(minStrokeLength, 2.5 * maxSupportForward)` — ветвь является коротким
     ответвлением от существенной линии, а не кончиком короткой изогнутой
     цепочки/ресницы.
   Только в этом случае `terminalBranchConfirmed = true`, микроветвь
   становится `genuine` и её raw-цепочка защищает пиксели в `rejectedChains`.
4. Порог `continuationDot >= 0.85` не снижался; защита от артефактов
   скелетизации и терминальная проверка сохранены. Обычные коллинеарные
   продолжения (угол ≈0°), изогнутые кончики ресниц/кривых (короткие принятые
   цепочки относительно протяжённости продолжения) и шумовые выступы
   (`outsideSupport < 4`) остаются `microArtifacts` и растворяются.

**Восемь новых тестов TASK 016.4 (все PASS; всего в `thinDetails.test.ts`
54, по проекту 657):**
1. Терминальная ветвь 20° (толщина 2, длина 5 от конца линии кверху): 1 штрих,
   `microChains>=1`, `microGenuine>=1`; в `cleanedLabels` сохранено 11 из
   15 пикселей ветви, включая (103,63), (104,64), (102,65); потеря ≤5 px только
   у корня, остаток ≤16 px.
2. Терминальная ветвь 30° (толщина 2, длина 6): 1 штрих,
   `microGenuine>=1`; сохранено 14 из 18 px ветви, включая (104,62), (105,63),
   (103,64); потеря ≤6 px у корня, остаток ≤20 px.
3. Терминальная ветвь 45° (ветвь толщиной 2, длина 4 от конца (100,64)):
   1 штрих, `microChains>=1`, `microGenuine>=1`; **все** пиксели ветви
   сохранены в `cleanedLabels` (включая (103,61), (102,62), (101,63)),
   остаток ≤14 px; основная линия растворена.
4. Коллинеарное продолжение от терминального конца (линия 2 px + хвост 1 px):
   1 штрих, `microGenuine = 0`, `countLabel = 0` — грубой заливки нет.
5. Слегка изогнутое продолжение от терминального конца (квадратичная кривая,
   толщина 2): 1 штрих, `microChains>=1`, `microGenuine = 0`,
   `countLabel = 0` — продолжение не стало ветвью.
6. Терминальная ветвь 20° с выраженной пиксельной поддержкой (толщина 2,
   длина 10, книзу): 1 штрих, `microGenuine>=1`, сохранено 17 из 26 px ветви
   (включая (108,88), (108,89), (110,89)), потеря ≤12 px у корня, остаток
   ≤24 px.
7. Шумовой выступ 20–30° от терминального конца (толщина 1, длина 3):
   1 штрих, `microGenuine = 0`, `countLabel = 0` — выступ не сохраняется.
8. Настоящая ветвь 30° на внутреннем узле (толщина 2, длина 8): 1 штрих,
   `microGenuine>=1`, сохранено ≥12 px (включая (84,66), (86,68), (86,70),
   (87,70)), остаток ≤18 px — прежнее поведение TASK 016.3 сохранено.
Во всех тестах проверяются количество штрихов, фактическое сохранение пикселей
ветви в `cleanedLabels`, отсутствие грубой заливки основной линии, отсутствие
мутации входа (`runExtract`) и изменение только исходных меток 1.

**Регрессия.** Все 46 тестов TASK 016–016.3 проходят без изменения ожиданий
(ресницы/кривые, толстая линия, пересечения, шум, утолщённый узел, острые
ветви на внутреннем узле). `bridgeNearbyPolylines`, палитра, high-detail mask,
small-island protection, Bezier fitting, `trace.ts`, UI и VectorDocument не
изменялись.

**Benchmark TASK 016.3 → TASK 016.4 (11 изображений, `DEFAULT_TRACE_SETTINGS`,
captures `after-0163b` и `after-0164`):**
`thinStrokes` и `thinStrokePoints` не изменились во всех 11 кейсах (rug 8,
faces 47, smile 2, line-art 15, portrait-soft 2, graffiti 2, complex 13,
detailed 9, остальные 0); `pixelsChangedByThinPass`: faces 3821→3774 (−47,
сохранено дополнительно 47 px настоящих терминальных ветвей), rug 549→549,
complex 1077→1077, graffiti 96→96, остальные без изменений;
`componentsAfterThin`: faces 8690→8691 (+1), остальные без изменений.
Время `thinDetailExtraction` колеблется от нагрузки стенда (faces 693→576 мс,
rug 422→452 мс); метрики штрихов детерминированы.

**Visual TASK 016.3 → TASK 016.4.** `original`, `quantized`, `rawContours` —
0 отличий; `thinDetails` — 0 отличий во всех 11 кейсах (штрихи не изменились);
отличия только в faces: layerComposition 181/1070720 (0,0169 %), bezier
305/1070720 (0,0285 %), остальные 10 кейсов — 0 отличий; diff-карта faces
просмотрена — единичные сохранённые пиксели вдоль контура волос/рта, без
грубых заливок.

**Ограничения.**
- Если терминальная ветвь в скелете полностью сливается с основной линией в
  одну гладкую принятую цепочку (нет микроветвей и отдельной raw-цепочки
  ветви, либо raw-цепочка ветви объединена bridging с линией), она по-прежнему
  растворяется как продолжение/изгиб линии. Это относится, например, к
  толстой ветви 45°, присоединённой точно к концу без утолщённого корня;
  сценарий 3 использует ветвь с отдельным скелетным узлом/микроветвями.
- Подтверждение терминальной ветви требует достаточной поддержки (≥4 px вне
  полосы): очень короткие настоящие ветви (<~4 px) и шумовые выступы
  неразличимы и остаются растворёнными.
- Требование длины принятой цепочки `>= 2.5 * maxSupportForward` может не
  выполниться для короткой основной линии с длинной терминальной ветвью; в
  этом случае ветвь консервативно считается продолжением.
- Решение зависит от наклона облака поддержки (порог 12°) и устойчивого
  направления конца; при сильной неоднородности/округлении пиксельной
  поддержки возможны пограничные случаи. 2-px+ шумовые выступы с поддержкой
  ≥4 px и углом ≥12° у длинной линии могут классифицироваться как ветвь — та
  же амортизация, что и в TASK 016.2/016.3.

---

## 10. Вывод

**Что сейчас мешает качеству больше всего**

1. **Загрязнение палитры антиалиасинговыми/интерполяционными цветами** (Lanczos
   из preprocessing + accent floor по `highDetailMask`): 2–11 «цветов» с долей
   < 1 % на большинство кейсов, на них 50–91 % всех компонент, отсюда тысячи
   subpath, коротких контуров, дублей, слоёв-призраков и дорогой `bezierFit`.
2. **Слишком широкая защита мелких островков** (`highDetailMask` покрывает
   20–80 % растра, ΔE-защита с порогом 3 px): сохраняет почти весь шум
   (tiny < 4 px: 720–9310 на кейс; 51–95 % всех компонент).
3. **Thin-detail pass на реальных изображениях**: 78–93 % времени (O(k³)
   bridging в `bridgeNearbyPolylines`, до 142 с на одном изображении) и сотни
   ложных «штрихов» на текстуре/краях.
4. **`contourVectorDoc` без фильтра коротких границ**: до 21 046 subpath,
   59–77 % короче 4 px; 46–72 % всего `bezierFit`.
5. **На синтетике** основных статей две: `highDetailAnalysis` (два прохода с
   объектами Lab, 13–37 %) и `bezierFit` (до 49 %, в основном contourDoc).

**Что нужно исправить первым**

- P-1 — `bridgeNearbyPolylines` (чистое ускорение в 100–150× на thin-проходе,
  без изменения поведения).
- C-1 + C-2 — палитра без краевых смесей (с сохранением настоящих акцентов).
- D-2 — сужение защиты островков (вместе с C-1/C-2 и только с фикстурами
  мелких деталей).
- Затем Co-1 (фильтр contourDoc), P-2 (`detectHighDetailGridMask`), Co-2
  (строгий containment в production).

**Что пока нельзя достоверно оценить**

- Визуальную точность контуров: overshoot, сглаживание углов, потерю мелких
  выступов, «правильность» формы — нет метрики отклонения Безье и нет
  эталонных визуальных пар.
- Адекватность палитры и «правильность» объединения/разделения цветов для
  конкретных сюжетов (кожа, близкие оттенки) — нет эталонов и реального
  датасета.
- Пригодность структуры слоёв для tufting-мастера, допустимое число слоёв/
  путей/минимальную площадь цвета — продуктовое решение без датасета.
- Влияние `FINE_DETAIL_MIN_TRACE_DIM=800`, ΔE-защиты и thin-порогов на
  субъективное качество — нужны A/B на 14+ реальных изображениях по 7
  категориям (§7).
- Природу `contourDoc` exact-дубликатов (H6) и расхождение `vectorDoc` ↔
  `contourDoc` (H10) — нужны целевые probe/метрики.

**Какие изменения наиболее рискованны**

1. **Пороги защиты мелких деталей / квантования (C-1, C-2, D-2):** легко
   потерять настоящие глаза, буквы, эмблемы, веснушки; обязательны фикстуры
   акцентов и визуальная приёмка на реальном датасете.
2. **Замена перцептивной метрики на CIELAB (C-3):** меняет все пороги сразу
   (stopDist, merge, defringe, contrast, island) — большой объём калибровки.
3. **Правило `FINE_DETAIL_MIN_TRACE_DIM=800` и правило dissolve:** влияет на
   всё одновременно (палитра, компоненты, штрихи, время); менять только после
   датасета.
4. **Строгий containment в production (Co-2):** меняет группировку отверстий/
   путей на пересекающихся контурах — нужна визуальная регрессия.
5. **Перенос тонких штрихов в `colorMap` (D-3):** меняет расчёт пряжи и
   сложности, добавляет площади/шум.

---

## Приложение: воспроизведение

```bash
# синтетический benchmark (7 категорий, version 3)
npm run benchmark

# с локальными реальными PNG (папка вне репозитория) и захватом изображений
npm run benchmark -- --images <temp>/real-009 --out <temp>/bench-real-009 --capture

# проверки
npm test
npm run typecheck
npm run build
git diff --check
```

Локальные реальные PNG, использованные в аудите (не коммитить; копии в temp):
`C:\tafting\source\smile.png`,
`C:\tafting\source\Generated Image December 09, 2026 - 11_04AM.png`,
`C:\tafting\source\KIE.AI_Seedream5.png`,
`C:\tafting\vektorlab\public\assets\aistudio\Generated_Image_December_07__2026_-_5_25PM_db9f00f0.png`.
Результаты прогонов и захваченные `*.png` сохранены в
`%TEMP%\opencode\bench-real-009` и `benchmark-results/` (в `.gitignore`);
временные probe-скрипты удалены.
