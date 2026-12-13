/**
 * Nutrition assembly (docs/NUTRITION.md): resolves dated targets, builds the diary day, the range
 * trend and the compact snapshot, and turns food ids into cached foods. Maths lives in
 * core/metrics/nutrition; rows in db/nutrition.
 */
import type { ExerciseAdjust, Food, FoodItem, FoodItemInput, LocalDate, NutritionDay, NutritionSnapshot, NutritionTargets, NutritionTargetsInput, NutritionTrend, ResolvedNutritionTargets, Settings } from '@cadence/core/domain';
import { defaultPortion, nutritionDay, nutritionTrend, portion, resolveTargets, roundNutrients, sumNutrients, weightSeries, withKcal, type DayActivity, type DayTotals, type WeightEntry } from '@cadence/core/metrics';
import { addDays } from '@cadence/core/time';
import { ApiError, badRequest, notFound } from '../lib/http';
import { nowIso } from '../lib/ids';
import { listWellness } from '../db/furniture';
import { getSettings } from '../db/settings';
import { all } from '../db/sql';
import { getFood, listComplete, listEntries, listEntryNutrients, listTargets, listWater, upsertFood } from '../db/nutrition';
import { fdcFood, offProduct, parseFoodId, toApiError } from './foods';
import { getToday } from './context';

/** Weight readings before a range used to warm up the trend. */
const WEIGHT_WARMUP_DAYS = 56;
const OBSERVED_WINDOW_DAYS = 28;

// ───────────────────────────── loading ─────────────────────────────

export async function activitiesBetween(db: D1Database, from: LocalDate, to: LocalDate): Promise<(DayActivity & { date: LocalDate })[]> {
  const rows = await all<{ id: string; title: string; sport: DayActivity['sport']; local_date: string; calories: number | null }>(
    db,
    'SELECT id, title, sport, local_date, calories FROM activities WHERE deleted_at IS NULL AND local_date >= ? AND local_date <= ? ORDER BY started_at',
    from,
    to,
  );
  return rows.map((r) => ({ id: r.id, title: r.title, sport: r.sport, date: r.local_date, ...(r.calories ? { calories: r.calories } : {}) }));
}

async function weightEntries(db: D1Database, from: LocalDate, to: LocalDate): Promise<WeightEntry[]> {
  const days = await listWellness(db, { from: addDays(from, -WEIGHT_WARMUP_DAYS), to });
  return days.filter((d) => typeof d.weightKg === 'number' && d.weightKg > 0).map((d) => ({ date: d.date, weightKg: d.weightKg! }));
}

async function dayTotals(db: D1Database, from: LocalDate, to: LocalDate): Promise<DayTotals[]> {
  const [entries, water, acts, complete] = await Promise.all([listEntryNutrients(db, { from, to }), listWater(db, { from, to }), activitiesBetween(db, from, to), listComplete(db, { from, to })]);
  const by = new Map<LocalDate, DayTotals & { list: FoodItem['nutrients'][] }>();
  const day = (date: LocalDate) => {
    let d = by.get(date);
    if (!d) by.set(date, (d = { date, entryCount: 0, totals: {}, waterMl: 0, exerciseKcal: 0, list: [], complete: complete.get(date) ?? null }));
    return d;
  };
  for (const e of entries) {
    const d = day(e.date);
    d.entryCount++;
    d.list.push(e.nutrients);
  }
  for (const w of water) day(w.date).waterMl += w.ml;
  for (const a of acts) day(a.date).exerciseKcal += a.calories ?? 0;
  for (const [date, c] of complete) day(date).complete = c;
  return [...by.values()].map(({ list, ...d }) => ({ ...d, totals: sumNutrients(list) }));
}

// ───────────────────────────── targets ─────────────────────────────

export interface TargetsResolver {
  history: { effectiveFrom: LocalDate; input: NutritionTargetsInput }[];
  /** The set effective on `date` (the earliest set for days before any set exists). */
  setOn(date: LocalDate): { effectiveFrom: LocalDate; input: NutritionTargetsInput } | null;
  on(date: LocalDate): ResolvedNutritionTargets | null;
}

/**
 * Observed maintenance (intake vs weight trend) over the 28 days ending `date`, when there is enough data.
 * It excludes the exercise kcal the budget adds back (`exerciseAdjust` of the observed set), so the
 * budget (maintenance − deficit + counted exercise) never counts that exercise twice.
 */
async function observedTdee(db: D1Database, date: LocalDate, today: LocalDate, exerciseAdjust: ExerciseAdjust): Promise<number | undefined> {
  const from = addDays(date, -(OBSERVED_WINDOW_DAYS - 1));
  const [days, weights] = await Promise.all([dayTotals(db, from, date), weightEntries(db, from, date)]);
  return nutritionTrend({ from, to: date, today, days, weights, targetsOn: () => null, exerciseAdjust }).energyBalance.observedTdeeKcal;
}

/**
 * Targets for any day in [from, to]. Body weight per day = the weight trend on that day; observed
 * maintenance (tdeeSource 'observed') is computed once, as of min(to, today).
 */
export async function targetsResolver(env: Env, q: { from: LocalDate; to: LocalDate; today: LocalDate; settings?: Settings }): Promise<TargetsResolver> {
  const [history, settings] = await Promise.all([listTargets(env.DB), q.settings ?? getSettings(env.DB)]);
  const asOf = q.to < q.today ? q.to : q.today;
  const needsWeight = history.some((h) => h.input.mode === 'tdee' || h.input.proteinPerKg);
  const weights = needsWeight ? weightSeries(await weightEntries(env.DB, q.from, asOf), asOf) : [];
  const observedSet = history.findLast((h) => h.input.tdeeSource === 'observed');
  const observed = observedSet ? await observedTdee(env.DB, asOf, q.today, observedSet.input.exerciseAdjust ?? 'full') : undefined;
  const weightOn = (date: LocalDate) => {
    let w: number | undefined;
    for (const p of weights) {
      if (p.date > date) break;
      w = p.trendKg;
    }
    return w ?? weights[0]?.trendKg;
  };
  const setOn = (date: LocalDate) => {
    if (!history.length) return null;
    let s = history[0];
    for (const h of history) if (h.effectiveFrom <= date) s = h;
    return s;
  };
  const memo = new Map<LocalDate, ResolvedNutritionTargets | null>();
  return {
    history,
    setOn,
    on(date) {
      if (!memo.has(date)) {
        const set = setOn(date);
        memo.set(date, set ? resolveTargets(set.input, { weightKg: weightOn(date), sex: settings.sex, birthYear: settings.birthYear, today: date, observedTdeeKcal: observed }) : null);
      }
      return memo.get(date)!;
    },
  };
}

export async function getTargets(env: Env, date?: LocalDate): Promise<NutritionTargets> {
  const today = await getToday(env);
  const d = date ?? today;
  const t = await targetsResolver(env, { from: d, to: d, today });
  const set = t.setOn(d);
  return { date: d, effectiveFrom: set?.effectiveFrom ?? null, input: set?.input ?? null, resolved: t.on(d), history: t.history };
}

// ───────────────────────────── day / trend / snapshot ─────────────────────────────

export async function buildDay(env: Env, date: LocalDate): Promise<NutritionDay> {
  const today = await getToday(env);
  const [entries, water, acts, complete, targets] = await Promise.all([
    listEntries(env.DB, { from: date, to: date }),
    listWater(env.DB, { from: date, to: date }),
    activitiesBetween(env.DB, date, date),
    listComplete(env.DB, { from: date, to: date }),
    targetsResolver(env, { from: date, to: date, today }),
  ]);
  return nutritionDay({ date, entries, water, activities: acts, targets: targets.on(date), complete: complete.get(date) ?? null });
}

export async function buildTrend(env: Env, from: LocalDate, to: LocalDate): Promise<NutritionTrend> {
  const today = await getToday(env);
  // a week of totals before `from` feeds the rolling 7-day average
  const [days, weights, targets] = await Promise.all([dayTotals(env.DB, addDays(from, -6), to), weightEntries(env.DB, from, to < today ? to : today), targetsResolver(env, { from, to, today })]);
  return nutritionTrend({ from, to, today, days, weights, targetsOn: (d) => targets.on(d) });
}

/** Compact block for Today and the MCP athlete context: today vs target, last 7 days, weight link. */
export async function buildSnapshot(env: Env): Promise<NutritionSnapshot> {
  const today = await getToday(env);
  const [day, trend] = await Promise.all([buildDay(env, today), buildTrend(env, addDays(today, -27), today)]);
  const t = day.targets;
  const eb = trend.energyBalance;
  const lastTrend = [...trend.days].reverse().find((d) => d.trendKg !== undefined);
  const snap: NutritionSnapshot = {
    date: today,
    entryCount: day.entryCount,
    unreviewedCount: day.unreviewedCount,
    kcal: day.totals.kcal ?? 0,
    proteinG: day.totals.proteinG ?? 0,
    carbsG: day.totals.carbsG ?? 0,
    fatG: day.totals.fatG ?? 0,
    exerciseKcal: day.exercise.kcal,
    waterMl: day.water.totalMl,
    last7: trend.last7,
  };
  if (t?.kcal !== undefined) snap.targetKcal = t.kcal;
  if (day.budgetKcal !== undefined) snap.budgetKcal = day.budgetKcal;
  if (day.remaining.kcal !== undefined) snap.remainingKcal = day.remaining.kcal;
  if (t?.proteinG !== undefined) snap.targetProteinG = t.proteinG;
  if (t?.waterMl !== undefined) snap.targetWaterMl = t.waterMl;
  if (lastTrend?.trendKg !== undefined) snap.weightTrendKg = lastTrend.trendKg;
  if (eb.weightRatePerWeekKg !== undefined) snap.weightRatePerWeekKg = eb.weightRatePerWeekKg;
  if (eb.observedTdeeKcal !== undefined) snap.observedTdeeKcal = eb.observedTdeeKcal;
  return snap;
}

// ───────────────────────────── foods & items ─────────────────────────────

/** A food by id: stored (custom / cached) or fetched from USDA / OFF and cached. */
export async function resolveFood(env: Env, id: string, opts: { refresh?: boolean } = {}): Promise<Food> {
  const ref = parseFoodId(id);
  if (!ref) throw badRequest(`Unknown food id "${id}". Use an id from search_foods / the foods endpoints (usda:<fdcId>, off:<barcode> or food_…).`, 'validation');
  const stored = await getFood(env.DB, id);
  if (stored && !opts.refresh) return stored;
  if (ref.kind === 'custom') throw notFound('Food');
  try {
    const ext = ref.kind === 'usda' ? await fdcFood(env, ref.ref) : await offProduct(env, ref.ref);
    if (!ext) throw notFound('Food');
    return await upsertFood(env.DB, ext, nowIso());
  } catch (e) {
    if (stored) return stored; // refresh failed: keep the cached copy
    if (e instanceof ApiError) throw e;
    throw toApiError(e, `Food ${id}`);
  }
}

/** A diary / saved-meal item from an input (foods are resolved and cached first). */
export async function buildItem(env: Env, input: FoodItemInput, foods = new Map<string, Food>()): Promise<FoodItem> {
  if (input.quick) {
    const nutrients = roundNutrients(withKcal(input.quick.nutrients));
    if (nutrients.kcal === undefined) throw badRequest('Quick add needs kcal or macros', 'validation');
    return { kind: 'quick', name: input.quick.name ?? 'Quick add', quantity: input.quantity ?? 1, unit: 'serving', nutrients };
  }
  const id = input.foodId!;
  let food = foods.get(id);
  if (!food) foods.set(id, (food = await resolveFood(env, id)));
  const def = defaultPortion(food);
  const unit = input.unit ?? def.unit;
  const quantity = input.quantity ?? (input.unit && ['g', 'ml'].includes(input.unit.toLowerCase()) ? 100 : input.unit ? 1 : def.quantity);
  let p: ReturnType<typeof portion>;
  try {
    p = portion(food, quantity, unit);
  } catch (e) {
    throw badRequest(`${food.name}: ${(e as Error).message}`, 'validation');
  }
  const item: FoodItem = {
    kind: 'food',
    foodId: food.id,
    name: food.name,
    quantity,
    unit,
    nutrients: p.nutrients,
    food: snapshotOf(food),
  };
  if (food.brand) item.brand = food.brand;
  if (p.grams !== undefined) item.grams = p.grams;
  return item;
}

export function snapshotOf(f: Food): NonNullable<FoodItem['food']> {
  const s: NonNullable<FoodItem['food']> = { source: f.source, sourceDetail: f.sourceDetail, per100g: f.per100g, servings: f.servings };
  if (f.sourceId) s.sourceId = f.sourceId;
  if (f.barcode) s.barcode = f.barcode;
  if (f.dataType) s.dataType = f.dataType;
  if (f.servingOnly) s.servingOnly = true;
  if (f.densityGPerMl) s.densityGPerMl = f.densityGPerMl;
  return s;
}

/** Re-portion an existing item (quantity/unit edit) from its own snapshot. */
export function reportion(item: FoodItem, quantity: number, unit: string): Pick<FoodItem, 'quantity' | 'unit' | 'grams' | 'nutrients'> {
  if (item.kind === 'quick' || !item.food) {
    // quick items scale linearly with quantity
    const factor = quantity / item.quantity;
    const n: FoodItem['nutrients'] = {};
    for (const [k, v] of Object.entries(item.nutrients)) if (typeof v === 'number') (n as Record<string, number>)[k] = v * factor;
    return { quantity, unit: item.unit, nutrients: roundNutrients(n) };
  }
  let p: ReturnType<typeof portion>;
  try {
    p = portion(item.food, quantity, unit);
  } catch (e) {
    throw badRequest(`${item.name}: ${(e as Error).message}`, 'validation');
  }
  return { quantity, unit, nutrients: p.nutrients, ...(p.grams !== undefined ? { grams: p.grams } : {}) };
}
