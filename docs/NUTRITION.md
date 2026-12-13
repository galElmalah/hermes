# Nutrition — contract

A MyFitnessPal-class food diary for the single athlete: foods from USDA FoodData Central and Open Food
Facts (plus custom foods), a diary per day and meal, saved meals/recipes, water, dated targets
(manual, or maintenance − deficit), day summaries and a trend that checks the energy balance against
the weight trend. **Agents are the main driver**: every action the apps can take is also an MCP tool
(§6), and agent-logged entries are flagged for the athlete to review.

Source of truth for shapes: `packages/core/src/domain.ts` (section "nutrition"). Maths:
`packages/core/src/metrics/nutrition.ts`. API: `apps/web/worker/routes/nutrition.ts`. Food sources:
`apps/web/worker/services/foods.ts`. MCP: `apps/web/worker/mcp/nutrition.ts`. Migration:
`apps/web/migrations/0009_nutrition.sql`.

## 1. Conventions

- JSON, camelCase, metric. **The unit is in the key**: `kcal`, `…G` grams, `…Mg` milligrams, `…Ug`
  micrograms, `…Ml` millilitres, `…Kg` kilograms. Dates `YYYY-MM-DD` in the athlete's timezone, times
  local `HH:MM`, instants ISO-8601 UTC.
- **Optional fields are omitted, never `null`**, unless the schema below says `| null` (then the key
  is always present). Swift: decode optionals with `decodeIfPresent`.
- Errors: `{ "error": { "code", "message" } }` — `validation` (400), `not_found` (404),
  `upstream_unavailable` (502: a food database is down/rate limited for a lookup that is not cached).
- Auth like every `/api` route (session cookie or `Authorization: Bearer cad_…`).
- Rounding: stored/returned nutrients are kcal whole, everything else 1 decimal. Clients format further
  (UX spec §0.4).

## 2. Data model

### Nutrients

All optional (absent = unknown, which is different from 0). Totals treat missing as 0 but only include a
key when at least one item had it.

```
kcal  proteinG  carbsG  fatG  fiberG  sugarG
saturatedFatG  transFatG  monoFatG  polyFatG  cholesterolMg
sodiumMg  potassiumMg  calciumMg  ironMg  magnesiumMg  zincMg
vitaminAUg (RAE)  vitaminCMg  vitaminDUg  vitaminEMg  vitaminKUg  vitaminB6Mg  vitaminB12Ug  folateUg (DFE)
caffeineMg  alcoholG
```

`NUTRIENT_META[key] = { label, unit: 'kcal'|'g'|'mg'|'µg', group: 'energy'|'macro'|'fat'|'mineral'|'vitamin'|'other', dailyValue?, upperLimit? }`
— labels and the default aim-for (FDA Daily Value) / stay-under limits. `NUTRIENT_KEYS` gives the order.

### Food

```
Food {
  id: string               // "usda:<fdcId>" | "off:<barcode>" | "food_<random>" (custom)
  source: "usda" | "off" | "custom"
  sourceDetail: "usda_foundation" | "usda_sr" | "usda_survey" | "usda_branded" | "off" | "custom"
  verified: bool           // USDA lab data (Foundation / SR Legacy / Survey); branded/OFF/custom = false
  sourceId?: string        // FDC id or OFF code
  name: string
  brand?: string
  barcode?: string         // digits
  dataType?: string        // "Foundation" | "SR Legacy" | "Survey (FNDDS)" | "Branded" | "Open Food Facts"
  per100g: Nutrients       // per 100 g (≈ per 100 ml for drinks)
  servings: [{ label: string, grams: number }]   // servings[0] = default portion; may be empty
  servingOnly?: true       // custom food without a known weight: per100g = nutrients of ONE serving,
                           // servings = [{ label, grams: 100 }] (nominal); g/oz/ml units are refused
  densityGPerMl?: number   // when known; "ml" quantities use it, else 1 g/ml
  lastUsed?: { quantity, unit, meal, date }      // last logged portion (search, recent, get)
  createdAt?, updatedAt?   // present once stored in D1 (custom, or an external food looked up/logged)
}
```

External ids are stable: a search hit's `id` can be logged directly; the food is fetched once
(details endpoint), cached in D1 and reused offline afterwards.

### Units (quantity × unit)

`unit` is one of `"g"`, `"ml"`, `"oz"`, `"kg"`, `"lb"`, `"serving"` (= `servings[0]`) or a serving
`label` (case-insensitive exact match, e.g. `"1 large"`). Defaults when logging a food: no unit → 1 ×
`servings[0]` (or 100 g when the food has no servings); unit `g`/`ml` without quantity → 100. A bad
unit is a 400 listing the valid ones.

### FoodItem / FoodEntry

```
FoodItem {                // also used inside SavedMeal.items
  kind: "food" | "quick"  // quick = typed-in nutrients, no food
  foodId?: string
  name: string
  brand?: string
  quantity: number        // > 0
  unit: string            // quick items: "serving"
  grams?: number          // absent for quick items and servingOnly foods
  nutrients: Nutrients    // totals for this quantity
  food?: FoodSnapshot     // kind food: { source, sourceDetail, sourceId?, barcode?, dataType?, per100g, servings, servingOnly?, densityGPerMl? }
}

FoodEntry = FoodItem + {
  id: string              // "fe_…"
  date: LocalDate
  meal: "breakfast" | "lunch" | "dinner" | "snacks"
  time?: "HH:MM"
  note?: string
  source: "manual" | "agent" | "barcode" | "quick_add" | "copy" | "meal"
  sourceName?: string     // device / agent name when logged with a device token
  estimated: bool         // portion or food is a guess (agents)
  description?: string    // the original words, e.g. "a big bowl of pasta"
  reviewedAt: string | null   // ALWAYS present; null = not reviewed
  savedMealId?: string
  createdAt, updatedAt
}
```

The snapshot makes entries independent of the food row: editing quantity/unit re-portions from
`food`; deleting a custom food keeps its entries. Quick entries scale linearly with `quantity`, unless
the same PATCH sets new `nutrients` (they are then the totals for the new quantity).

**Provenance and review.** Requests made through MCP (with any token) or authenticated with an *agent*
device token (`platform: "agent"`) log `source: "agent"` with `reviewedAt: null`, whatever source the
request asks for; entries an agent restores come back unreviewed. Other clients log `manual` (or `barcode` when the app says so), `quick_add`, `copy`,
`meal`, reviewed on creation (`reviewedAt = createdAt`). Any edit by a non-agent client marks the entry
reviewed; agent edits leave it as it was. `PATCH { reviewed }` and `POST entries/review` set it
explicitly.

### SavedMeal

```
SavedMeal { id: "meal_…", name, note?, defaultMeal?, yields: number /* portions the list makes, default 1 */,
            items: FoodItem[], totals: Nutrients /* whole list */, perPortion: Nutrients /* totals ÷ yields */,
            createdAt, updatedAt }
```

### WaterLog

`{ id: "wat_…", date, time?, ml, createdAt }`

### Targets

Stored as dated sets: a day uses the set with the latest `effectiveFrom ≤ day`; days before the first
set use the first set. `NutritionTargetsInput` (all optional except `mode`):

| field | meaning |
|---|---|
| `mode` | `"manual"` (use `kcal`) or `"tdee"` (maintenance − deficit) |
| `kcal` | manual daily kcal (800–8000) |
| `tdeeSource` | `"formula"` (default; Mifflin–St Jeor BMR from the weight trend on that day, `heightCm`, age from Settings.birthYear, Settings.sex, × `activityFactor`) · `"observed"` (adaptive: intake vs weight trend over the last 28 days, falls back to formula) · `"manual"` (`tdeeKcal`; also the default when only `tdeeKcal` is set) |
| `tdeeKcal` | known maintenance |
| `deficitKcal` / `ratePerWeekKg` | deficit (+) / surplus (−) per day; or kg/week (−0.5 → 550 kcal/day, −0.45 → 495). Default 500. The target kcal is maintenance − deficit rounded to 1 kcal (not 10), so the resolved `deficitKcal` matches the rate |
| `heightCm`, `activityFactor` | formula inputs (factor 1.1–2.2, default 1.375) |
| `proteinG` · `proteinPerKg` · `macroPct {proteinPct, carbsPct, fatPct}` | protein: grams, else per kg × weight, else % of kcal |
| `carbsG`, `fatG` | grams, else % of kcal via `macroPct` |
| `fiberG`, `sugarG`, `saturatedFatG`, `sodiumMg`, `waterMl` | daily targets |
| `glassMl` | one glass for "+ glass" (default 250) |
| `exerciseAdjust` | `"full"` (default) · `"half"` · `"none"`: share of the day's activity kcal added to the budget |
| `micros` | `{ [nutrientKey]: { target?: number\|null, max?: number\|null } }` overrides (null drops that default) |

Resolved (`ResolvedNutritionTargets`):

```
{ kcal?, proteinG?, carbsG?, fatG?, fiberG?, sugarG?, saturatedFatG?, sodiumMg?, waterMl?,
  exerciseAdjust, glassMl,
  micros: { [key]: { target?, max?, custom: bool } },   // defaults (NUTRIENT_META) merged with overrides
  maintenance?: { method: "tdee_override"|"mifflin_st_jeor"|"observed", tdeeKcal, bmrKcal?, weightKg?, heightCm?, ageYears?, activityFactor? },
  deficitKcal?, expectedRatePerWeekKg?,                 // tdee − kcal, and its kg/week at 7700 kcal/kg
  warnings: string[] }                                   // missing inputs, very low kcal, aggressive deficit, macros ≠ kcal
```

`NutritionTargets` (GET/PUT/PATCH/DELETE response):
`{ date, effectiveFrom: LocalDate|null, input: NutritionTargetsInput|null, resolved: Resolved|null, history: [{ effectiveFrom, input }] }`.

### NutritionDay (diary day)

```
{ date,
  meals: [{ meal, entries: FoodEntry[], totals: Nutrients }]   // always 4, breakfast→snacks; entries by time, then logging order
  totals: Nutrients, entryCount, unreviewedCount,
  microsCoveragePct,          // 0–100: share of kcal from entries carrying ≥ 3 vitamins/minerals
  macroSplit: { proteinPct, carbsPct, fatPct, alcoholPct } | null,   // energy share (4/4/9/7)
  targets: Resolved | null,   // targets effective that day
  exercise: { kcal, countedKcal, activities: [{ id, title, sport, kcal }] },   // device activity kcal
  budgetKcal?,                // targets.kcal + countedKcal
  remaining: { kcal?, proteinG?, …, waterMl? },  // target − eaten (kcal vs budget); negative = over; only targeted keys
  netKcal,                    // eaten − exercise
  water: { totalMl, targetMl?, glassMl, logs: WaterLog[] },
  complete: bool | null }     // the athlete's "day complete" mark
```

### NutritionTrend

```
{ from, to, today,
  days: [{ date, logged, complete: bool|null, counted, entryCount, kcal, proteinG, carbsG, fatG, fiberG, sugarG,
           sodiumMg, waterMl, exerciseKcal, netKcal, targetKcal?, budgetKcal?, balanceKcal?, avg7Kcal?,
           weightKg?, trendKg?, predictedTrendKg? }],
  targets: Resolved | null,                 // effective on min(to, today)
  average: Averages | null,                 // over counted days in range
  last7: Averages | null,                   // 7 days ending min(to, today)
  adherence: { totalDays, loggedDays, countedDays, loggedPct, onTargetDays, underBudgetDays, overBudgetDays,
               proteinHitDays?, onTargetPct? },
  energyBalance: { kcalPerKg: 7700, days, maintenanceKcal?, avgIntakeKcal?, avgBalanceKcal?, expectedChangeKg?,
                   actualChangeKg?, startTrendKg?, endTrendKg?, weightRatePerWeekKg?, observedTdeeKcal?,
                   sufficiency: { countedDays, spanDays, weighIns, minDays: 14, minCountedPct: 70, ok },
                   notes: string[] } }
Averages = { loggedDays /* counted days averaged */, kcal, proteinG, carbsG, fatG, fiberG, sodiumMg, waterMl,
             exerciseKcal, netKcal, balanceKcal? }
```

- **counted** = has entries, not marked incomplete, and before today (or marked complete). Averages,
  adherence and the energy balance use counted days only, so half-logged days and today-in-progress
  don't skew them.
- `balanceKcal` = eaten − (maintenance + counted exercise) for counted days (negative = deficit).
- `onTarget` = within ±10 % of the budget; `over` = > 110 %; `proteinHit` = ≥ 90 % of the protein target.
- Energy balance: `expectedChangeKg = avgBalance × days ÷ 7700`; `actualChangeKg` = weight-trend change
  over the range; `observedTdeeKcal = avgIntake − avgCountedExercise − actualChange × 7700 ÷ spanDays`,
  only when `sufficiency.ok` (≥ 14 days, ≥ 70 % counted, weigh-ins in the first and last week).
  `avgCountedExercise` is the exercise kcal the budget adds back (each day's `exerciseAdjust`; full on
  days without targets), so observed maintenance fits the same model as `balanceKcal` and, used as
  `tdeeSource: observed`, never counts that exercise twice.
- `predictedTrendKg`: the first trend value walked forward by each day's balance ÷ 7700 (uncounted
  days use the mean balance) — plot against `trendKg`.
- Weight comes from the existing weight log (`wellness_days.weight_kg`, `GET/PUT /weight`), smoothed
  with the same EMA as `GET /weight`.

### NutritionSnapshot (Today, MCP context)

`{ date, entryCount, unreviewedCount, kcal, targetKcal?, budgetKcal?, remainingKcal?, proteinG, targetProteinG?, carbsG, fatG, exerciseKcal, waterMl, targetWaterMl?, last7: Averages|null, weightTrendKg?, weightRatePerWeekKg?, observedTdeeKcal? }`.
`GET /api/today` carries it as `nutrition` (`null` if it could not be computed — Today never fails because of nutrition).

## 3. REST API (`/api`)

| Method & path | Body / query | Response |
|---|---|---|
| **Diary** | | |
| `GET nutrition/day/:date` | | `NutritionDay` |
| `GET nutrition/diary?from&to` | ≤ 31 days | `{ from, to, days: NutritionDay[] }` |
| `PUT nutrition/day/:date/complete` | `{ complete: bool \| null }` | `NutritionDay` |
| `POST nutrition/entries` | `{ entries: FoodEntryInput[] }` (1–50) | `201 { entries: FoodEntry[] }` |
| `PATCH nutrition/entries/:id` | `FoodEntryPatch` | `FoodEntry` |
| `DELETE nutrition/entries/:id` | | `{ deleted: FoodEntry[] }` |
| `POST nutrition/entries/delete` | `Selection` | `{ deleted: FoodEntry[] }` (delete many / clear a meal or day) |
| `POST nutrition/entries/restore` | `{ entries: FoodEntry[] }` | `{ entries }` (undo: re-insert verbatim) |
| `POST nutrition/entries/move` | `Selection & { to: { date?, meal? } }` | `{ entries, previous: [{ id, date, meal }] }` (undo: move back) |
| `POST nutrition/entries/copy` | `Selection & { to: { date, meal? } }` | `201 { entries }` (new ids; undo: delete them) |
| `POST nutrition/entries/review` | `{ ids?, date?, reviewed = true }` (ids and/or date) | `{ changed, reviewed }` |
| **Foods** | | |
| `GET nutrition/foods/search` | `q` (1–100), `source=all\|local\|usda\|off`, `types=all\|generic\|branded`, `page` (1–50), `limit` (1–50, default 20) | `FoodSearchResponse` |
| `GET nutrition/foods/recent?limit` | | `{ recent: Food[], frequent: Food[] }` (each with `lastUsed`; frequent = last 90 days) |
| `GET nutrition/foods/barcode/:code` | 6–14 digits | `Food`; 404 `not_found` only when every source answered "unknown"; 502 `upstream_unavailable` when any source failed and nothing was found (show "try again") |
| `GET nutrition/foods?q` | | `{ foods: Food[] }` custom foods |
| `POST nutrition/foods` | `CustomFoodInput` | `201 Food` |
| `GET nutrition/foods/:id?refresh=1` | | `Food` (fetched + cached on first use) |
| `PATCH nutrition/foods/:id` | `CustomFoodPatch` = `Partial<CustomFoodInput>`, `brand` / `barcode` `null` clears (custom only) | `Food` |
| `DELETE nutrition/foods/:id` | (custom only) | `{ deleted: Food }` |
| **Saved meals** | | |
| `GET nutrition/meals` | | `{ meals: SavedMeal[] }` |
| `POST nutrition/meals` | `SavedMealInput` | `201 SavedMeal` |
| `POST nutrition/meals/from-entries` | `Selection & { name, note?, defaultMeal?, yields? }` | `201 SavedMeal` |
| `GET / PATCH / DELETE nutrition/meals/:id` | PATCH: any of `name, note (null clears), defaultMeal (null clears), yields, items` (items replace the list) | `SavedMeal` / `SavedMeal` / `{ deleted }` |
| `POST nutrition/meals/:id/log` | `{ date, meal? (default defaultMeal), time?, portions = 1, asSingleEntry = false, note? }` | `201 { entries }` — items × portions ÷ yields, or one quick entry named after the meal |
| **Targets** | | |
| `GET nutrition/targets?date` | | `NutritionTargets` (for `date`, default today) |
| `PUT nutrition/targets` | `NutritionTargetsInput & { effectiveFrom? (default today) }` | `NutritionTargets` — replaces the set at `effectiveFrom` |
| `PATCH nutrition/targets` | any input field (`null` clears) `& { effectiveFrom? }` | merges into the set effective that day, saved at `effectiveFrom` |
| `DELETE nutrition/targets?effectiveFrom` | | removes that set (404 if none); without the param removes all |
| **Water** | | |
| `GET nutrition/water/:date` | | `WaterDay = { date, totalMl, targetMl?, glassMl, logs }` |
| `POST nutrition/water` | `{ date, ml \| glasses, time? }` | `201 { log, day: WaterDay }` |
| `PUT nutrition/water/:date` | `{ totalMl }` (replaces the day's logs; 0 clears) | `WaterDay` |
| `DELETE nutrition/water/:id` | | `{ deleted, day: WaterDay }` |
| **Summaries** | | |
| `GET nutrition/trend?from&to` | default last 28 days, ≤ 366 | `NutritionTrend` |
| `GET nutrition/snapshot` | | `NutritionSnapshot` |

Inputs:

```
FoodItemInput  = { foodId?, quantity?, unit?, quick?: { name?, nutrients: Nutrients } }  // exactly one of foodId | quick
                 // quick needs kcal or macros (kcal is derived 4/4/9/7 when missing)
FoodEntryInput = FoodItemInput & { date, meal, time?, note?, source?: "manual"|"barcode", estimated?, description? }
FoodEntryPatch = { date?, meal?, time?|null, note?|null, quantity?, unit?, name? (quick), nutrients? (quick),
                   estimated?, description?|null, reviewed? }
Selection      = { ids: string[] } | { from: { date, meal? } }           // exactly one
CustomFoodInput = { name, brand?, barcode?, basis?: "perServing" (default) | "per100g", nutrients: Nutrients,
                    serving?: { label?, grams? }, servings?: FoodServing[], densityGPerMl? }
                  // perServing + serving.grams → per100g = nutrients × 100 / grams, servings = [serving, …extra]
                  // perServing without grams → servingOnly
                  // per100g → per100g = nutrients; serving (with grams) and servings are portions
SavedMealInput = { name, note?, defaultMeal?, yields?, items: FoodItemInput[] (1–50) }
FoodSearchResponse = { query, page, hasMore, results: Food[],
                       sources: [{ source: "local"|"usda"|"off", ok, count, error?: "rate_limited"|"timeout"|"unavailable"|"bad_response" }] }
```

## 4. Food database

**Search** (`GET nutrition/foods/search`) merges, in order: stored foods (custom + cached + previously
logged, page 1 only, most-used first), USDA results (lab data — Foundation, SR Legacy, Survey — before
Branded, keeping USDA's relevance order), then Open Food Facts. Duplicates (same id or barcode) are
dropped. USDA and OFF run in parallel with an 8 s timeout each; a failing source is reported in
`sources` and the rest still return (200). `types=generic` skips branded data and OFF.

**USDA FoodData Central** (`https://api.nal.usda.gov/fdc/v1`): `POST /foods/search` and
`GET /food/{fdcId}`. Key: the optional Worker secret `FDC_API_KEY` (free from
https://fdc.nal.usda.gov/api-key-signup); without it the shared `DEMO_KEY` is used, which is limited to
roughly 30 requests per hour per IP — fine for trying it out, set a key for real use
(`wrangler secret put FDC_API_KEY`). Nutrients map from FDC nutrient numbers with fallbacks (energy:
208 kcal → 958/957 Atwater → 268 kJ; carbs 205 → 205.2; sugars 269 → 269.3; vitamin D 328 µg → 324
IU ÷ 40; folate 435 DFE → 417), converting g/mg/µg. Servings: Branded label serving
(`householdServingFullText (N g)`), `foodPortions` (details) and `foodMeasures` (search). All-caps
branded names are sentence-cased.

**Open Food Facts** (`https://world.openfoodfacts.org`, no key, generic User-Agent):
`GET /api/v2/product/{code}.json` for barcodes, `GET /cgi/search.pl` for text. `_100g` values (grams)
convert to our units; sodium falls back to salt ÷ 2.5; alcohol % vol → g × 0.789; energy kJ ÷ 4.184.
Products without a name or any of kcal/protein/carbs/fat are skipped.

**Barcode** (`GET nutrition/foods/barcode/:code`): stored foods first (custom wins; UPC-A ⇄ EAN-13 ⇄
GTIN-14 zero padding are equivalent), then OFF, then USDA Branded (`gtinUpc`). Found foods are cached.
404 when every source answered "unknown". 502 `upstream_unavailable` when nothing was found and at
least one source failed (e.g. OFF says unknown but USDA timed out): the code may still exist, so the
app should offer "try again" rather than "not found".

**Caching**: external foods are stored in `foods` on first `GET nutrition/foods/:id`, barcode hit or
log, and reused from then on (also offline). `?refresh=1` re-fetches (keeping the cached copy if that
fails). Entries always keep their own snapshot.

**Without network or keys** everything except search/lookup of new external foods keeps working:
custom foods, quick add, recent/frequent, saved meals, cached foods, all summaries.

**Demo mode (`DEMO_MODE=1`: dev, e2e, screenshots, worker tests)** never calls USDA or OFF. The source
functions answer from an offline catalog (`apps/web/worker/services/food-catalog.ts`) of ~70 common foods:
generic foods as `usda:<fdcId>` (`verified`, SR Legacy / FNDDS-like per-100 g values with servings),
plus a few branded products as `off:<code>` with GS1 in-store barcodes `200…` (e.g. `2000000000015`
whey protein) for barcode demos. Responses have the same shapes and per-source statuses as live
search. Tests of the live USDA/OFF paths opt out with `useProductionEnv()` (test/helpers.ts) and stub `fetch`.

**Demo seed** (`POST /demo/seed`) also writes ~3 weeks of diary ending on the demo "today"
(`worker/services/demo-nutrition.ts`): two dated target sets (maintenance − deficit, tightened a week
ago), breakfast/lunch/dinner/snacks from the catalog, agent-logged entries every few days (some
`estimated` with a `description`; reviewed except the last two days'), water most days, one custom food,
two saved meals, past days marked complete (one half-logged day marked incomplete, one unmarked) and a
partly logged today.

## 5. Calculations (core/metrics/nutrition.ts)

- `portion(food, quantity, unit)` → `{ grams?, nutrients }`; `unitGrams`, `defaultPortion`, `validUnits`.
- `sumNutrients`, `scaleNutrients`, `roundNutrients`, `withKcal` (kcal from macros), `kcalFromMacros`, `macroSplit`.
- `mifflinStJeor`, `resolveTargets(input, { weightKg, sex, birthYear, today, observedTdeeKcal })`, `resolveMicros`, `budgetKcal`.
- `nutritionDay(...)`, `microsCoverage`, `isCounted`, `nutritionTrend({ from, to, today, days, weights, targetsOn })`.
- Constants: `KCAL_PER_KG = 7700`, `DEFAULT_DEFICIT_KCAL = 500`, `DEFAULT_ACTIVITY_FACTOR = 1.375`, `DEFAULT_GLASS_ML = 250`.

Exercise kcal are the activity `calories` Garmin reports. `exerciseAdjust` controls how much of that the
budget grants (default full, per the UX spec; half/none because devices tend to overestimate). With
`tdeeSource: formula` the activity factor already covers everyday activity: pick a low factor
(1.2–1.375) when counting exercise.

## 6. MCP tools

All go through the REST API in-process (see `docs/MCP.md`). Inputs default `date` to today.

| Tool | | What it does |
|---|---|---|
| `search_foods` | R, O | Search stored + USDA + OFF foods (`query`, `source`, `types`, `page`, `limit`); hits carry id, per-100 g and per-serving kcal/macros, serving labels, lastUsed, and per-source status |
| `lookup_barcode` | R, O | Food by barcode (custom → OFF → USDA branded) |
| `get_food` | R, O | All nutrients, servings and accepted units of one food |
| `get_recent_foods` | R | Recent and frequent foods with their last portion |
| `list_custom_foods` / `create_custom_food` / `update_custom_food` / `delete_custom_food` | R / W / D / D | Custom foods (per serving or per 100 g) |
| `log_food` | W | Log 1–50 items in one call (foodId + quantity/unit, or quick nutrients), with `estimated` and `description`; returns entries + the day vs target |
| `update_food_entry` | D | Quantity/unit (re-portioned), meal, date, time, note, quick nutrients, estimated, description, `reviewed` |
| `delete_food_entries` / `restore_food_entries` | D / W | Delete by ids or clear a meal/day; restore from the returned `restore` array |
| `move_food_entries` / `copy_food_entries` | W | Move or copy ids / a meal / a day to another date and/or meal |
| `review_food_entries` | W | Mark ids or a whole day reviewed (or unreviewed) |
| `get_nutrition_day` | R | Day diary: eaten vs targets, budget, remaining, exercise, net, macro split, water, entries per meal; `micros: true` adds vitamins/minerals vs goals |
| `get_nutrition_trend` | R | Averages, last 7 days, adherence, energy balance vs weight trend, observed TDEE; `days: true` adds the series |
| `set_nutrition_day_complete` | W | Mark a day complete / incomplete / unset |
| `get_nutrition_targets` / `set_nutrition_targets` / `clear_nutrition_targets` | R / D / D | Dated targets; `set` merges (null clears) or `replace: true` |
| `list_meals` / `create_meal` / `update_meal` / `delete_meal` / `log_meal` | R / W / D / D / W | Saved meals & recipes (create from items, entry ids or a day/meal; log with portions or as one entry) |
| `log_water` / `delete_water_log` | W / D | Add ml or glasses, or set the day total; delete one log |

`get_athlete_context` includes `nutrition` (today eaten/target/budget/remaining, protein, water,
unreviewed count, last-7-day averages incl. balance, weight trend/rate, observed TDEE). Agent entries
are `source: agent`, unreviewed; agents should only call `review_food_entries` when the athlete confirms.

## 7. Storage (migration 0009)

`foods`, `food_entries` (index `date, meal`; `food_id, created_at`), `saved_meals`, `water_logs`,
`nutrition_targets` (PK `effective_from`), `nutrition_days` (PK `date`, `complete`). Nutrient sets and
item lists are JSON text. All six tables are part of `GET export/json` / `POST import/json` backups
(backup `schemaVersion` 2; version-1 backups without them still import).

## 8. Open items

- `ml` for foods without a known density counts 1 g/ml.
- Observed maintenance for `tdeeSource: observed` is computed once per request, as of the last day in range. It uses the
  `exerciseAdjust` of the latest observed target set.
