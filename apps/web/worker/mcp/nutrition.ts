/**
 * MCP nutrition tools (docs/NUTRITION.md → MCP). Agents are the main way food gets logged, so every
 * nutrition action of the apps is here. Like every tool they call the JSON API in-process (api.ts),
 * so agent-logged entries are marked `source: agent`, unreviewed, for the athlete to check.
 *
 * Kept in its own module (spread into TOOLS by tools.ts); only types are imported from tools.ts so
 * there is no import cycle. Input mistakes surface as ApiCallError, which server.ts turns into
 * `isError` results.
 */
import { z } from 'zod';
import {
  EXERCISE_ADJUSTS,
  MEAL_SLOTS,
  NUTRIENT_KEYS,
  type Food,
  type FoodEntry,
  type FoodSearchResponse,
  type Nutrients,
  type NutritionDay,
  type NutritionSnapshot,
  type NutritionTargets,
  type NutritionTrend,
  type SavedMeal,
} from '@cadence/core/domain';
import { diffDays } from '@cadence/core/time';
import { ApiCallError, type ApiClient } from './api';
import type { ToolAnnotations, ToolContext, ToolDef } from './tools';

function tool<S extends z.ZodObject>(def: {
  name: string;
  title: string;
  description: string;
  input: S;
  annotations: ToolAnnotations;
  run: (args: z.output<S>, ctx: ToolContext) => Promise<unknown>;
}): ToolDef {
  return { ...def, run: (args, ctx) => def.run(args as z.output<S>, ctx) };
}

const READ: ToolAnnotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const WRITE = (o: Partial<ToolAnnotations> = {}): ToolAnnotations => ({ readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false, ...o });
const invalid = (message: string) => new ApiCallError(400, 'invalid_input', message);

// ───────────────────────────── inputs ─────────────────────────────

const date = (what = 'Date') => z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD').describe(`${what} (YYYY-MM-DD, athlete's local date)`);
const hhmm = z.string().regex(/^\d{2}:\d{2}$/, 'Use HH:MM (24 h)').describe('Local time HH:MM (24 h)');
const meal = z.enum(MEAL_SLOTS).describe('breakfast | lunch | dinner | snacks');
const ids = z.array(z.string().min(1).max(60)).min(1).max(200).describe('Entry ids (fe_…)');
const nutrients = z
  .object(Object.fromEntries(NUTRIENT_KEYS.map((k) => [k, z.number().nonnegative().max(1_000_000).optional()])) as Record<(typeof NUTRIENT_KEYS)[number], z.ZodOptional<z.ZodNumber>>)
  .describe(`Nutrient amounts; the unit is in the key (kcal, …G grams, …Mg milligrams, …Ug micrograms). Keys: ${NUTRIENT_KEYS.join(', ')}. Omit unknown ones.`);
const from = z.object({ date: date('Source day'), meal: meal.optional().describe('Only this meal (omit for the whole day)') });

/** `{ ids }` or `{ from }`, exactly one. */
function selection(a: { ids?: string[]; from?: { date: string; meal?: string } }) {
  if (!!a.ids === !!a.from) throw invalid('Give exactly one of ids or from { date, meal? }');
  return a.ids ? { ids: a.ids } : { from: a.from };
}

async function today(api: ApiClient): Promise<string> {
  return (await api.get<{ date: string }>('/nutrition/targets')).date;
}

// ───────────────────────────── output ─────────────────────────────

const r = (x: number | undefined, dp = 0) => (x === undefined ? undefined : Math.round(x * 10 ** dp) / 10 ** dp);
function clean<T extends Record<string, unknown>>(o: T): T {
  for (const k of Object.keys(o)) if (o[k] === undefined || o[k] === null) delete o[k];
  return o;
}
const macros = (n: Nutrients) => clean({ kcal: r(n.kcal) ?? 0, proteinG: r(n.proteinG, 1), carbsG: r(n.carbsG, 1), fatG: r(n.fatG, 1) });

export const entryOut = (e: FoodEntry) =>
  clean({
    id: e.id,
    date: e.date,
    meal: e.meal,
    time: e.time,
    name: e.name,
    brand: e.brand,
    quantity: e.quantity,
    unit: e.unit,
    grams: e.grams,
    ...macros(e.nutrients),
    foodId: e.foodId,
    source: e.source,
    sourceName: e.sourceName,
    estimated: e.estimated || undefined,
    description: e.description,
    reviewed: e.reviewedAt !== null,
    note: e.note,
  });

function perServing(f: Food) {
  const s = f.servings[0];
  if (!s) return undefined;
  const k = s.grams / 100;
  return { serving: s.label, ...macros({ kcal: (f.per100g.kcal ?? 0) * k, proteinG: f.per100g.proteinG !== undefined ? f.per100g.proteinG * k : undefined, carbsG: f.per100g.carbsG !== undefined ? f.per100g.carbsG * k : undefined, fatG: f.per100g.fatG !== undefined ? f.per100g.fatG * k : undefined }) };
}

const foodHit = (f: Food) =>
  clean({
    id: f.id,
    name: f.name,
    brand: f.brand,
    source: f.sourceDetail,
    verified: f.verified || undefined,
    per100g: f.servingOnly ? undefined : macros(f.per100g),
    perServing: perServing(f),
    servings: f.servings.slice(0, 6).map((s) => (f.servingOnly ? s.label : `${s.label} = ${r(s.grams, 1)} g`)),
    lastUsed: f.lastUsed,
  });

const foodFull = (f: Food) =>
  clean({
    id: f.id,
    name: f.name,
    brand: f.brand,
    barcode: f.barcode,
    source: f.sourceDetail,
    verified: f.verified,
    dataType: f.dataType,
    servingOnly: f.servingOnly,
    per100g: f.servingOnly ? undefined : f.per100g,
    perServingNutrients: f.servingOnly ? f.per100g : undefined,
    servings: f.servings,
    units: f.servingOnly ? ['serving', ...f.servings.map((s) => s.label)] : ['g', 'oz', 'ml', ...(f.servings.length ? ['serving', ...f.servings.map((s) => s.label)] : [])],
    lastUsed: f.lastUsed,
    densityGPerMl: f.densityGPerMl,
  });

const MAIN_KEYS = ['kcal', 'proteinG', 'carbsG', 'fatG', 'fiberG', 'sugarG', 'saturatedFatG', 'sodiumMg'] as const;

function dayOut(d: NutritionDay, opts: { entries?: boolean; micros?: boolean } = {}) {
  const totals = Object.fromEntries(MAIN_KEYS.map((k) => [k, d.totals[k] ?? 0]));
  const t = d.targets;
  return clean({
    date: d.date,
    eaten: totals,
    targets: t ? clean({ ...Object.fromEntries(['kcal', 'proteinG', 'carbsG', 'fatG', 'fiberG', 'sodiumMg', 'waterMl'].map((k) => [k, t[k as keyof typeof t]])), exerciseCounted: t.exerciseAdjust }) : undefined,
    budgetKcal: d.budgetKcal,
    remaining: Object.keys(d.remaining).length ? d.remaining : undefined,
    exercise: d.exercise.kcal ? { kcal: d.exercise.kcal, countedKcal: d.exercise.countedKcal, activities: d.exercise.activities.map((a) => `${a.title} (${a.sport}) ${a.kcal} kcal`) } : undefined,
    netKcal: d.netKcal,
    macroSplit: d.macroSplit ?? undefined,
    water: clean({ totalMl: d.water.totalMl, targetMl: d.water.targetMl, glassMl: d.water.glassMl, logs: d.water.logs.length ? d.water.logs.map((w) => clean({ id: w.id, ml: w.ml, time: w.time })) : undefined }),
    entryCount: d.entryCount,
    unreviewedCount: d.unreviewedCount || undefined,
    complete: d.complete,
    meals:
      opts.entries === false
        ? undefined
        : d.meals.filter((m) => m.entries.length).map((m) => ({ meal: m.meal, ...macros(m.totals), entries: m.entries.map(entryOut) })),
    micros: opts.micros
      ? clean({
          coveragePct: d.microsCoveragePct,
          eaten: Object.fromEntries(NUTRIENT_KEYS.filter((k) => !MAIN_KEYS.includes(k as never) && d.totals[k] !== undefined).map((k) => [k, d.totals[k]])),
          goals: t?.micros,
        })
      : undefined,
    warnings: t?.warnings.length ? t.warnings : undefined,
  });
}

const targetsOut = (t: NutritionTargets) =>
  clean({ date: t.date, effectiveFrom: t.effectiveFrom, input: t.input, resolved: t.resolved ? clean({ ...t.resolved, micros: undefined }) : null, history: t.history.length > 1 ? t.history.map((h) => h.effectiveFrom) : undefined });

const mealOut = (m: SavedMeal) =>
  clean({ id: m.id, name: m.name, note: m.note, defaultMeal: m.defaultMeal, yields: m.yields, perPortion: macros(m.perPortion), total: macros(m.totals), items: m.items.map((i) => clean({ name: i.name, brand: i.brand, quantity: i.quantity, unit: i.unit, grams: i.grams, foodId: i.foodId, ...macros(i.nutrients) })) });

// ───────────────────────────── item inputs ─────────────────────────────

const itemInput = z.object({
  foodId: z.string().min(1).max(120).optional().describe('Food id from search_foods / get_recent_foods / lookup_barcode / list_custom_foods (usda:…, off:…, food_…)'),
  quantity: z.number().positive().max(100_000).optional().describe('How many units (default: 1 serving, or 100 when unit is g/ml). For a quick add it is only the number of portions shown; quick nutrients are already the totals and are not multiplied by it'),
  unit: z.string().min(1).max(80).optional().describe('"g", "ml", "oz", "serving" (the default serving) or one of the food\'s serving labels exactly as listed, e.g. "1 large". Default: the first serving'),
  quick: z
    .object({ name: z.string().min(1).max(200).optional().describe('What it was, e.g. "Restaurant burger"'), nutrients })
    .optional()
    .describe('Quick add instead of a food: typed-in totals for what was eaten (kcal, or macros from which kcal is derived). Use when no food fits, e.g. restaurant meals or a label in hand'),
});
const toItem = (i: z.infer<typeof itemInput>) => {
  if (!!i.foodId === !!i.quick) throw invalid('Each item needs exactly one of foodId or quick');
  return clean({ foodId: i.foodId, quantity: i.quantity, unit: i.unit, quick: i.quick ? clean({ name: i.quick.name, nutrients: clean({ ...i.quick.nutrients }) }) : undefined });
};

const targetFields = {
  mode: z.enum(['manual', 'tdee']).optional().describe("'manual' = use kcal; 'tdee' = maintenance − deficit"),
  kcal: z.number().min(800).max(8000).nullable().optional().describe('Daily kcal target (manual mode)'),
  tdeeSource: z.enum(['formula', 'observed', 'manual']).nullable().optional().describe("Maintenance from: 'formula' (Mifflin–St Jeor × activityFactor; needs heightCm, a weight and birth year), 'observed' (adaptive: logged intake vs weight trend, 28 days), 'manual' (tdeeKcal)"),
  tdeeKcal: z.number().min(1000).max(8000).nullable().optional().describe('Known maintenance kcal (tdeeSource manual)'),
  deficitKcal: z.number().min(-1500).max(1500).nullable().optional().describe('Daily deficit (+) or surplus (−), default 500'),
  ratePerWeekKg: z.number().min(-1.5).max(1).nullable().optional().describe('Alternative to deficitKcal: target kg/week (−0.5 = lose 0.5 kg/week)'),
  heightCm: z.number().min(120).max(230).nullable().optional(),
  activityFactor: z.number().min(1.1).max(2.2).nullable().optional().describe('1.2 sedentary · 1.375 light (default) · 1.55 moderate · 1.725 very active'),
  proteinG: z.number().min(0).max(500).nullable().optional(),
  proteinPerKg: z.number().min(0.5).max(4).nullable().optional().describe('Protein g per kg body weight (e.g. 1.8–2.2 while losing weight)'),
  carbsG: z.number().min(0).max(1500).nullable().optional(),
  fatG: z.number().min(0).max(400).nullable().optional(),
  macroPct: z.object({ proteinPct: z.number(), carbsPct: z.number(), fatPct: z.number() }).nullable().optional().describe('Macro split of kcal (sums to 100); fills macros not given in grams'),
  fiberG: z.number().min(0).max(200).nullable().optional(),
  sugarG: z.number().min(0).max(500).nullable().optional(),
  saturatedFatG: z.number().min(0).max(200).nullable().optional(),
  sodiumMg: z.number().min(0).max(10_000).nullable().optional(),
  waterMl: z.number().min(0).max(10_000).nullable().optional(),
  glassMl: z.number().min(50).max(2000).nullable().optional().describe('Size of one glass for log_water { glasses }'),
  exerciseAdjust: z.enum(EXERCISE_ADJUSTS).nullable().optional().describe("How much of the day's Garmin activity kcal is added to the budget: full (default) | half | none"),
  micros: z.record(z.string(), z.object({ target: z.number().nullable().optional(), max: z.number().nullable().optional() })).nullable().optional().describe('Per-nutrient overrides, e.g. { "sodiumMg": { "max": 2000 } } (null target/max drops that default)'),
};

// ───────────────────────────── tools ─────────────────────────────

const LOG_HOWTO =
  'To log "2 eggs and a slice of toast": search_foods "egg" and "whole wheat bread", pick the best hits (prefer verified USDA lab data, or lastUsed foods the athlete eats), then call log_food once with items [{ foodId: "usda:…", quantity: 2, unit: "1 large" }, { foodId: "usda:…", quantity: 1, unit: "1 slice" }]. Use the serving labels exactly as search_foods lists them, or grams.';

export const NUTRITION_TOOLS: ToolDef[] = [
  // ── foods ──
  tool({
    name: 'search_foods',
    title: 'Search foods',
    description: `Search the food database: the athlete's own and previously used foods first (with lastUsed portion), then USDA FoodData Central (verified lab data first, then branded), then Open Food Facts (packaged products). Each hit has an id to log with, kcal/macros per 100 g and per default serving, and serving labels with grams. ${LOG_HOWTO} If sources report errors (rate limits, offline) fall back to recent foods, a custom food, or a quick add.`,
    input: z.object({
      query: z.string().trim().min(1).max(100).describe('What to look for, e.g. "egg", "greek yogurt 0%", "brand + product"'),
      source: z.enum(['all', 'local', 'usda', 'off']).optional().describe('Default all'),
      types: z.enum(['all', 'generic', 'branded']).optional().describe('generic = whole/unbranded foods (USDA lab data); branded = packaged products. Default all'),
      page: z.number().int().min(1).max(50).optional(),
      limit: z.number().int().min(1).max(50).optional().describe('Per source, default 10'),
    }),
    annotations: { ...READ, openWorldHint: true },
    run: async (a, { api }) => {
      const res = await api.get<FoodSearchResponse>('/nutrition/foods/search', { q: a.query, source: a.source, types: a.types, page: a.page, limit: a.limit ?? 10 });
      return { query: res.query, page: res.page, hasMore: res.hasMore, sources: res.sources.map((s) => clean({ ...s, error: s.error })), results: res.results.map(foodHit) };
    },
  }),
  tool({
    name: 'lookup_barcode',
    title: 'Look up barcode',
    description: 'Find a packaged food by its barcode (EAN-13 / UPC-A digits): custom foods first, then Open Food Facts, then USDA branded. Returns the food (id to log with, nutrients per 100 g, servings) or a not_found error — then create_custom_food from the label.',
    input: z.object({ barcode: z.string().regex(/^\d{6,14}$/, '6–14 digits') }),
    annotations: { ...READ, openWorldHint: true },
    run: async ({ barcode }, { api }) => foodFull(await api.get<Food>(`/nutrition/foods/barcode/${barcode}`)),
  }),
  tool({
    name: 'get_food',
    title: 'Food details',
    description: 'One food with every known nutrient per 100 g (or per serving for serving-only custom foods), all serving sizes and the units log_food accepts for it. External foods are fetched once and cached.',
    input: z.object({ id: z.string().min(1).max(120).describe('usda:…, off:… or food_…'), refresh: z.boolean().optional().describe('Re-fetch from the source') }),
    annotations: { ...READ, openWorldHint: true },
    run: async ({ id, refresh }, { api }) => foodFull(await api.get<Food>(`/nutrition/foods/${encodeURIComponent(id)}`, { refresh: refresh ? '1' : undefined })),
  }),
  tool({
    name: 'get_recent_foods',
    title: 'Recent and frequent foods',
    description: "Foods the athlete logged recently and most often (last 90 days), each with the portion and meal it was last logged with. Check these first: re-logging a usual food is the most accurate option.",
    input: z.object({ limit: z.number().int().min(1).max(50).optional() }),
    annotations: READ,
    run: async ({ limit }, { api }) => {
      const r = await api.get<{ recent: Food[]; frequent: Food[] }>('/nutrition/foods/recent', { limit: limit ?? 15 });
      return { recent: r.recent.map(foodHit), frequent: r.frequent.map(foodHit) };
    },
  }),
  tool({
    name: 'list_custom_foods',
    title: 'List custom foods',
    description: "The athlete's own foods (entered by hand), optionally filtered by text.",
    input: z.object({ query: z.string().trim().max(100).optional() }),
    annotations: READ,
    run: async ({ query }, { api }) => ({ foods: (await api.get<{ foods: Food[] }>('/nutrition/foods', { q: query || undefined })).foods.map(foodHit) }),
  }),
  tool({
    name: 'create_custom_food',
    title: 'Create custom food',
    description:
      'Save a food that is not in the databases (home recipe, local product, label in hand). Give nutrients for one serving (default basis perServing, with serving.grams when the weight is known) or per 100 g (basis per100g). Without serving.grams the food is serving-only (logged in servings, no grams). Returns the food id to log with.',
    input: z.object({
      name: z.string().min(1).max(200),
      brand: z.string().max(120).optional(),
      barcode: z.string().regex(/^\d{6,14}$/).optional(),
      basis: z.enum(['perServing', 'per100g']).optional(),
      nutrients,
      serving: z.object({ label: z.string().min(1).max(80).optional().describe('e.g. "1 bar", "1 bowl"'), grams: z.number().positive().optional() }).optional(),
      servings: z.array(z.object({ label: z.string().min(1).max(80), grams: z.number().positive() })).max(20).optional().describe('Extra portions'),
      densityGPerMl: z.number().positive().max(5).optional().describe('Grams per ml for drinks/liquids, so "ml" quantities convert correctly (default 1)'),
    }),
    annotations: WRITE(),
    run: async (a, { api }) => foodFull(await api.send<Food>('POST', '/nutrition/foods', clean({ ...a, nutrients: clean({ ...a.nutrients }) }))),
  }),
  tool({
    name: 'update_custom_food',
    title: 'Update custom food',
    description: 'Change a custom food (name, brand, barcode, nutrients with basis/serving, servings); omitted fields stay, brand/barcode null clears them. Past diary entries keep their own snapshot.',
    input: z.object({
      id: z.string().min(1).max(60).describe('food_…'),
      name: z.string().min(1).max(200).optional(),
      brand: z.string().max(120).nullable().optional().describe('null clears the brand'),
      barcode: z.string().regex(/^\d{6,14}$/).nullable().optional().describe('null clears the barcode'),
      basis: z.enum(['perServing', 'per100g']).optional(),
      nutrients: nutrients.optional(),
      serving: z.object({ label: z.string().min(1).max(80).optional(), grams: z.number().positive().optional() }).optional(),
      servings: z.array(z.object({ label: z.string().min(1).max(80), grams: z.number().positive() })).max(20).optional().describe('Replaces the extra portions'),
      densityGPerMl: z.number().positive().max(5).optional().describe('Grams per ml (drinks/liquids)'),
    }),
    annotations: WRITE({ destructiveHint: true, idempotentHint: true }),
    run: async ({ id, ...p }, { api }) => {
      const body: Record<string, unknown> = clean({ ...p, nutrients: p.nutrients ? clean({ ...p.nutrients }) : undefined });
      // clean() drops nulls; null is meaningful here (clear the field)
      if (p.brand === null) body.brand = null;
      if (p.barcode === null) body.barcode = null;
      return foodFull(await api.send<Food>('PATCH', `/nutrition/foods/${encodeURIComponent(id)}`, body));
    },
  }),
  tool({
    name: 'delete_custom_food',
    title: 'Delete custom food',
    description: 'Delete a custom food. Diary entries that used it are kept (they hold a snapshot).',
    input: z.object({ id: z.string().min(1).max(60).describe('food_…') }),
    annotations: WRITE({ destructiveHint: true, idempotentHint: true }),
    run: async ({ id }, { api }) => ({ deleted: foodHit((await api.send<{ deleted: Food }>('DELETE', `/nutrition/foods/${encodeURIComponent(id)}`)).deleted) }),
  }),

  // ── diary ──
  tool({
    name: 'log_food',
    title: 'Log food',
    description: `Add one or more items to the food diary in one call (each by foodId + quantity/unit, or a quick add with typed-in nutrients). ${LOG_HOWTO} Set estimated: true when you guessed the portion or used a stand-in food, and pass the athlete's own words as description — entries you log are flagged for the athlete to review. Returns the entries and the day's totals vs target.`,
    input: z.object({
      date: date('Day (default today)').optional(),
      meal,
      time: hhmm.optional(),
      items: z
        .array(
          itemInput.extend({
            meal: meal.optional().describe('Override the meal for this item'),
            note: z.string().max(2000).optional(),
            estimated: z.boolean().optional().describe('true = portion or food is your guess'),
            description: z.string().max(500).optional().describe("The athlete's original words, e.g. \"a big bowl of pasta\""),
          }),
        )
        .min(1)
        .max(50),
    }),
    annotations: WRITE(),
    run: async (a, { api }) => {
      const d = a.date ?? (await today(api));
      const entries = a.items.map((i) => clean({ ...toItem(i), date: d, meal: i.meal ?? a.meal, time: a.time, note: i.note, estimated: i.estimated, description: i.description }));
      const res = await api.send<{ entries: FoodEntry[] }>('POST', '/nutrition/entries', { entries });
      const day = await api.get<NutritionDay>(`/nutrition/day/${d}`);
      return { logged: res.entries.map(entryOut), day: dayOut(day, { entries: false }) };
    },
  }),
  tool({
    name: 'update_food_entry',
    title: 'Update food entry',
    description: 'Change a diary entry: quantity/unit (nutrients are recomputed from the food), meal, date, time, note, estimated, description; name/nutrients for quick adds only (new nutrients are the totals; with quantity they are for that quantity, otherwise changing quantity scales them). reviewed: true marks it checked by the athlete (only when they confirmed it). null clears time/note/description.',
    input: z.object({
      id: z.string().min(1).max(60).describe('fe_…'),
      quantity: z.number().positive().optional(),
      unit: z.string().min(1).max(80).optional(),
      meal: meal.optional(),
      date: date().optional(),
      time: hhmm.nullable().optional(),
      note: z.string().max(2000).nullable().optional(),
      name: z.string().min(1).max(200).optional(),
      nutrients: nutrients.optional(),
      estimated: z.boolean().optional(),
      description: z.string().max(500).nullable().optional(),
      reviewed: z.boolean().optional(),
    }),
    annotations: WRITE({ destructiveHint: true, idempotentHint: true }),
    run: async ({ id, ...p }, { api }) => {
      const body = Object.fromEntries(Object.entries(p).filter(([, v]) => v !== undefined));
      if (!Object.keys(body).length) throw invalid('Nothing to change: pass at least one field');
      if (body.nutrients) body.nutrients = clean({ ...(body.nutrients as object) });
      return { updated: entryOut(await api.send<FoodEntry>('PATCH', `/nutrition/entries/${encodeURIComponent(id)}`, body)) };
    },
  }),
  tool({
    name: 'delete_food_entries',
    title: 'Delete food entries',
    description: 'Delete diary entries by ids, or clear a whole meal / day (from { date, meal? }). Returns what was deleted plus `restore` (pass it to restore_food_entries to undo).',
    input: z.object({ ids: ids.optional(), from: from.optional() }),
    annotations: WRITE({ destructiveHint: true, idempotentHint: true }),
    run: async (a, { api }) => {
      const r = await api.send<{ deleted: FoodEntry[] }>('POST', '/nutrition/entries/delete', selection(a));
      return { deleted: r.deleted.map(entryOut), restore: r.deleted };
    },
  }),
  tool({
    name: 'restore_food_entries',
    title: 'Restore food entries',
    description: 'Undo a delete: re-insert entries exactly as returned in delete_food_entries `restore`.',
    input: z.object({ entries: z.array(z.record(z.string(), z.json())).min(1).max(200).describe('The `restore` array from delete_food_entries, unchanged') }),
    annotations: WRITE({ idempotentHint: true }),
    run: async ({ entries }, { api }) => ({ restored: (await api.send<{ entries: FoodEntry[] }>('POST', '/nutrition/entries/restore', { entries })).entries.map(entryOut) }),
  }),
  tool({
    name: 'move_food_entries',
    title: 'Move food entries',
    description: 'Move entries (ids, or a whole meal/day via from) to another meal and/or date. Returns the moved entries and their previous date/meal.',
    input: z.object({ ids: ids.optional(), from: from.optional(), toDate: date('Target day').optional(), toMeal: meal.optional() }),
    annotations: WRITE({ idempotentHint: true }),
    run: async (a, { api }) => {
      if (!a.toDate && !a.toMeal) throw invalid('Give toDate and/or toMeal');
      const r = await api.send<{ entries: FoodEntry[]; previous: unknown[] }>('POST', '/nutrition/entries/move', { ...selection(a), to: clean({ date: a.toDate, meal: a.toMeal }) });
      return { moved: r.entries.map(entryOut), previous: r.previous };
    },
  }),
  tool({
    name: 'copy_food_entries',
    title: 'Copy food entries',
    description: 'Copy entries (ids), a meal (from { date, meal }) or a whole day (from { date }) to another date, optionally into a different meal — e.g. "same breakfast as yesterday".',
    input: z.object({ ids: ids.optional(), from: from.optional(), toDate: date('Target day'), toMeal: meal.optional().describe('Put every copy in this meal (default: keep each meal)') }),
    annotations: WRITE(),
    run: async (a, { api }) => {
      const r = await api.send<{ entries: FoodEntry[] }>('POST', '/nutrition/entries/copy', { ...selection(a), to: clean({ date: a.toDate, meal: a.toMeal }) });
      return { copied: r.entries.map(entryOut) };
    },
  }),
  tool({
    name: 'review_food_entries',
    title: 'Mark entries reviewed',
    description: 'Mark entries (ids) or every entry of a day (date) as reviewed by the athlete — only after they confirmed them. reviewed: false flags them for review again.',
    input: z.object({ ids: ids.optional(), date: date().optional(), reviewed: z.boolean().optional() }),
    annotations: WRITE({ idempotentHint: true }),
    run: async (a, { api }) => {
      if (!a.ids && !a.date) throw invalid('Give ids and/or date');
      return api.send('POST', '/nutrition/entries/review', clean({ ...a }));
    },
  }),
  tool({
    name: 'get_nutrition_day',
    title: 'Nutrition day',
    description:
      "A day's food diary: eaten vs targets, budget (target + counted exercise kcal), remaining, exercise kcal from Garmin activities, net kcal, macro split %, water, unreviewed count, the complete mark, and every entry per meal (with source agent/manual, estimated, reviewed). micros: true adds vitamins/minerals eaten vs their goals.",
    input: z.object({ date: date('Day (default today)').optional(), micros: z.boolean().optional() }),
    annotations: READ,
    run: async ({ date: d, micros }, { api }) => dayOut(await api.get<NutritionDay>(`/nutrition/day/${d ?? (await today(api))}`), { micros }),
  }),
  tool({
    name: 'get_nutrition_trend',
    title: 'Nutrition trend',
    description:
      'Intake over a range (default last 28 days, max 366): averages and last-7-day averages of counted days (fully logged, not today unless marked complete), adherence (days logged, on target ±10 %, over, protein hit), and the energy balance vs the scale: maintenance estimate, mean daily balance, expected vs actual weight change (7700 kcal/kg), weight rate, and observed maintenance (adaptive TDEE) with its data sufficiency. days: true adds the per-day series.',
    input: z.object({ from: date('First day').optional(), to: date('Last day').optional(), days: z.boolean().optional() }),
    annotations: READ,
    run: async ({ from: f, to, days }, { api }) => {
      if (f && to && diffDays(f, to) > 365) throw invalid('Range too long (max 366 days)');
      const t = await api.get<NutritionTrend>('/nutrition/trend', { from: f, to });
      return clean({
        from: t.from,
        to: t.to,
        targetKcal: t.targets?.kcal,
        targetProteinG: t.targets?.proteinG,
        average: t.average,
        last7: t.last7,
        adherence: t.adherence,
        energyBalance: t.energyBalance,
        days: days
          ? t.days.map((d) => clean({ date: d.date, counted: d.counted || undefined, logged: d.logged || undefined, kcal: d.kcal, proteinG: d.proteinG, carbsG: d.carbsG, fatG: d.fatG, targetKcal: d.targetKcal, budgetKcal: d.budgetKcal, exerciseKcal: d.exerciseKcal || undefined, balanceKcal: d.balanceKcal, weightKg: d.weightKg, trendKg: d.trendKg }))
          : undefined,
      });
    },
  }),
  tool({
    name: 'set_nutrition_day_complete',
    title: 'Mark day complete',
    description: 'Mark a day fully logged (complete: true), knowingly incomplete (false: excluded from averages and the adaptive TDEE) or unset (null).',
    input: z.object({ date: date(), complete: z.boolean().nullable() }),
    annotations: WRITE({ idempotentHint: true }),
    run: async ({ date: d, complete }, { api }) => dayOut(await api.send<NutritionDay>('PUT', `/nutrition/day/${d}/complete`, { complete }), { entries: false }),
  }),

  // ── targets ──
  tool({
    name: 'get_nutrition_targets',
    title: 'Nutrition targets',
    description: 'The targets in effect on a day (default today): what was set (input), the resolved numbers (kcal, macros, water, how exercise counts, maintenance estimate and its method, deficit, expected kg/week, warnings) and the dates of earlier target sets.',
    input: z.object({ date: date().optional() }),
    annotations: READ,
    run: async ({ date: d }, { api }) => targetsOut(await api.get<NutritionTargets>('/nutrition/targets', { date: d })),
  }),
  tool({
    name: 'set_nutrition_targets',
    title: 'Set nutrition targets',
    description:
      'Set daily targets, effective from a date (default today; earlier days keep their targets). Fields merge into the current set (null clears one); replace: true starts from scratch. For weight loss use mode "tdee" with heightCm (plus the athlete\'s birth year and a logged weight) and ratePerWeekKg (e.g. −0.5) or deficitKcal, and proteinPerKg ≈ 1.8–2.2. Returns the resolved targets and any warnings.',
    input: z.object({ ...targetFields, effectiveFrom: date('First day these targets apply').optional(), replace: z.boolean().optional() }),
    annotations: WRITE({ destructiveHint: true, idempotentHint: true }),
    run: async ({ replace, ...a }, { api }) => {
      const body = Object.fromEntries(Object.entries(a).filter(([, v]) => v !== undefined));
      if (replace) {
        const clear = Object.fromEntries(Object.entries(body).filter(([, v]) => v !== null));
        return targetsOut(await api.send<NutritionTargets>('PUT', '/nutrition/targets', { mode: 'manual', ...clear }));
      }
      return targetsOut(await api.send<NutritionTargets>('PATCH', '/nutrition/targets', body));
    },
  }),
  tool({
    name: 'clear_nutrition_targets',
    title: 'Clear nutrition targets',
    description: 'Delete one dated target set (effectiveFrom) or, without it, every target set.',
    input: z.object({ effectiveFrom: date().optional() }),
    annotations: WRITE({ destructiveHint: true, idempotentHint: true }),
    run: async ({ effectiveFrom }, { api }) => targetsOut(await api.send<NutritionTargets>('DELETE', `/nutrition/targets${effectiveFrom ? `?effectiveFrom=${effectiveFrom}` : ''}`)),
  }),

  // ── saved meals ──
  tool({
    name: 'list_meals',
    title: 'List saved meals',
    description: 'Saved meals / recipes (named item lists logged in one go) with per-portion and total kcal/macros and their items.',
    input: z.object({}),
    annotations: READ,
    run: async (_a, { api }) => ({ meals: (await api.get<{ meals: SavedMeal[] }>('/nutrition/meals')).meals.map(mealOut) }),
  }),
  tool({
    name: 'create_meal',
    title: 'Create saved meal',
    description: 'Save a meal or recipe: from items (same shape as log_food items) or from existing diary entries (fromEntryIds, or fromDay { date, meal? }). yields = portions the recipe makes (log_meal then logs portions/yields of it).',
    input: z.object({
      name: z.string().min(1).max(200),
      note: z.string().max(2000).optional(),
      defaultMeal: meal.optional(),
      yields: z.number().positive().max(100).optional(),
      items: z.array(itemInput).min(1).max(50).optional(),
      fromEntryIds: ids.optional(),
      fromDay: from.optional(),
    }),
    annotations: WRITE(),
    run: async ({ items, fromEntryIds, fromDay, ...rest }, { api }) => {
      const n = [items, fromEntryIds, fromDay].filter(Boolean).length;
      if (n !== 1) throw invalid('Give exactly one of items, fromEntryIds or fromDay');
      const meta = clean({ ...rest });
      const m = items
        ? await api.send<SavedMeal>('POST', '/nutrition/meals', { ...meta, items: items.map(toItem) })
        : await api.send<SavedMeal>('POST', '/nutrition/meals/from-entries', { ...meta, ...(fromEntryIds ? { ids: fromEntryIds } : { from: fromDay }) });
      return mealOut(m);
    },
  }),
  tool({
    name: 'update_meal',
    title: 'Update saved meal',
    description: 'Rename a saved meal, change its note/default meal/yields, or replace its items (full new list). null clears note/defaultMeal.',
    input: z.object({
      id: z.string().min(1).max(60).describe('meal_…'),
      name: z.string().min(1).max(200).optional(),
      note: z.string().max(2000).nullable().optional(),
      defaultMeal: meal.nullable().optional(),
      yields: z.number().positive().max(100).optional(),
      items: z.array(itemInput).min(1).max(50).optional(),
    }),
    annotations: WRITE({ destructiveHint: true, idempotentHint: true }),
    run: async ({ id, items, ...p }, { api }) => {
      const body: Record<string, unknown> = Object.fromEntries(Object.entries(p).filter(([, v]) => v !== undefined));
      if (items) body.items = items.map(toItem);
      if (!Object.keys(body).length) throw invalid('Nothing to change: pass at least one field');
      return mealOut(await api.send<SavedMeal>('PATCH', `/nutrition/meals/${encodeURIComponent(id)}`, body));
    },
  }),
  tool({
    name: 'delete_meal',
    title: 'Delete saved meal',
    description: 'Delete a saved meal (entries already logged from it stay).',
    input: z.object({ id: z.string().min(1).max(60) }),
    annotations: WRITE({ destructiveHint: true, idempotentHint: true }),
    run: async ({ id }, { api }) => ({ deleted: mealOut((await api.send<{ deleted: SavedMeal }>('DELETE', `/nutrition/meals/${encodeURIComponent(id)}`)).deleted) }),
  }),
  tool({
    name: 'log_meal',
    title: 'Log saved meal',
    description: 'Log a saved meal to the diary: every item as its own entry (default), or one combined entry (asSingleEntry, handy for recipes). portions scales it (portions ÷ yields of the recipe).',
    input: z.object({
      id: z.string().min(1).max(60).describe('meal_…'),
      date: date('Day (default today)').optional(),
      meal: meal.optional().describe("Default: the saved meal's defaultMeal"),
      time: hhmm.optional(),
      portions: z.number().positive().max(100).optional().describe('Portions eaten (default 1); with yields 4, portions 1 logs a quarter of the recipe'),
      asSingleEntry: z.boolean().optional(),
      note: z.string().max(2000).optional(),
    }),
    annotations: WRITE(),
    run: async ({ id, date: d, ...rest }, { api }) => {
      const day = d ?? (await today(api));
      const r = await api.send<{ entries: FoodEntry[] }>('POST', `/nutrition/meals/${encodeURIComponent(id)}/log`, clean({ date: day, ...rest }));
      return { logged: r.entries.map(entryOut), day: dayOut(await api.get<NutritionDay>(`/nutrition/day/${day}`), { entries: false }) };
    },
  }),

  // ── water ──
  tool({
    name: 'log_water',
    title: 'Log water',
    description: 'Add water drunk (ml, or glasses of the target glass size), or set the day total outright (setTotalMl; 0 clears). Returns the day total vs target and the individual logs (ids for delete_water_log).',
    input: z.object({
      date: date('Day (default today)').optional(),
      ml: z.number().positive().max(5000).optional(),
      glasses: z.number().positive().max(20).optional(),
      setTotalMl: z.number().min(0).max(20_000).optional(),
      time: hhmm.optional(),
    }),
    annotations: WRITE(),
    run: async ({ date: d, ml, glasses, setTotalMl, time }, { api }) => {
      if ([ml, glasses, setTotalMl].filter((x) => x !== undefined).length !== 1) throw invalid('Give exactly one of ml, glasses or setTotalMl');
      const day = d ?? (await today(api));
      if (setTotalMl !== undefined) return api.send('PUT', `/nutrition/water/${day}`, { totalMl: setTotalMl });
      return (await api.send<{ day: unknown }>('POST', '/nutrition/water', clean({ date: day, ml, glasses, time }))).day;
    },
  }),
  tool({
    name: 'delete_water_log',
    title: 'Delete water log',
    description: 'Remove one water log (id wat_… from log_water / get_nutrition_day water logs).',
    input: z.object({ id: z.string().min(1).max(60) }),
    annotations: WRITE({ destructiveHint: true, idempotentHint: true }),
    run: async ({ id }, { api }) => (await api.send<{ day: unknown }>('DELETE', `/nutrition/water/${encodeURIComponent(id)}`)).day,
  }),
];

/** Compact nutrition block for get_athlete_context. */
export const nutritionHeadline = (s: NutritionSnapshot) =>
  clean({
    today: clean({ eatenKcal: s.kcal, targetKcal: s.targetKcal, budgetKcal: s.budgetKcal, remainingKcal: s.remainingKcal, proteinG: s.proteinG, targetProteinG: s.targetProteinG, exerciseKcal: s.exerciseKcal || undefined, waterMl: s.waterMl, entries: s.entryCount, unreviewed: s.unreviewedCount || undefined }),
    last7: s.last7 ? clean({ loggedDays: s.last7.loggedDays, avgKcal: s.last7.kcal, avgProteinG: s.last7.proteinG, avgBalanceKcal: s.last7.balanceKcal }) : 'nothing logged in the last 7 days',
    weightTrendKg: s.weightTrendKg,
    weightRatePerWeekKg: s.weightRatePerWeekKg,
    observedTdeeKcal: s.observedTdeeKcal,
  });
