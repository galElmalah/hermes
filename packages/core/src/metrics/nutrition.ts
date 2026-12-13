/**
 * Nutrition maths: scaling foods to portions, day totals and macro split, targets (Mifflin–St Jeor
 * maintenance − deficit), the day summary and the range trend with an energy balance checked
 * against the weight trend. Pure: callers load rows, these functions only compute.
 */
import {
  MEAL_SLOTS,
  NUTRIENT_KEYS,
  NUTRIENT_META,
  TARGET_KEYS,
  type FoodEntry,
  type FoodServing,
  type LocalDate,
  type MacroSplit,
  type NutrientKey,
  type Nutrients,
  type NutritionAverages,
  type NutritionDay,
  type NutritionTargetsInput,
  type NutritionTrend,
  type NutritionTrendDay,
  type ResolvedNutritionTargets,
  type ExerciseAdjust,
  type Settings,
  type Sport,
  type TargetValues,
  type WaterLog,
} from '../domain';
import { addDays, diffDays, eachDay } from '../time';
import { weightSeries, type WeightEntry } from './weight';

/** Energy in one kg of body-weight change (fat + the water/glycogen that goes with it). */
export const KCAL_PER_KG = 7700;
/** Atwater factors, kcal per g. */
export const KCAL_PER_G = { protein: 4, carbs: 4, fat: 9, alcohol: 7 } as const;
export const DEFAULT_DEFICIT_KCAL = 500;
export const DEFAULT_ACTIVITY_FACTOR = 1.375;
export const DEFAULT_GLASS_ML = 250;
export const OZ_G = 28.349523125;

const round = (x: number, dp = 0) => {
  const f = 10 ** dp;
  return Math.round(x * f) / f;
};

// ───────────────────────────── nutrients ─────────────────────────────

/** Display precision: kcal whole, everything else 1 decimal. Drops non-finite values. */
export function roundNutrients(n: Nutrients): Nutrients {
  const out: Nutrients = {};
  for (const k of NUTRIENT_KEYS) {
    const v = n[k];
    if (typeof v === 'number' && Number.isFinite(v)) out[k] = round(Math.max(0, v), k === 'kcal' ? 0 : 1);
  }
  return out;
}

/** n × factor (unknown stays unknown). */
export function scaleNutrients(n: Nutrients, factor: number): Nutrients {
  const out: Nutrients = {};
  for (const k of NUTRIENT_KEYS) {
    const v = n[k];
    if (typeof v === 'number') out[k] = v * factor;
  }
  return out;
}

/** Sum; a nutrient is present when any input has it (missing values count as 0). */
export function sumNutrients(list: Nutrients[]): Nutrients {
  const out: Nutrients = {};
  for (const n of list) {
    for (const k of NUTRIENT_KEYS) {
      const v = n[k];
      if (typeof v === 'number') out[k] = (out[k] ?? 0) + v;
    }
  }
  return out;
}

export function hasAnyNutrient(n: Nutrients): boolean {
  return NUTRIENT_KEYS.some((k) => typeof n[k] === 'number');
}

/** Energy implied by the macros (4/4/9/7). */
export function kcalFromMacros(n: Nutrients): number {
  return (n.proteinG ?? 0) * KCAL_PER_G.protein + (n.carbsG ?? 0) * KCAL_PER_G.carbs + (n.fatG ?? 0) * KCAL_PER_G.fat + (n.alcoholG ?? 0) * KCAL_PER_G.alcohol;
}

/** Quick adds often carry only macros: fill kcal from them when it is missing. */
export function withKcal(n: Nutrients): Nutrients {
  if (typeof n.kcal === 'number') return n;
  const k = kcalFromMacros(n);
  return k > 0 ? { ...n, kcal: k } : n;
}

/** Share of macro energy (sums to 100, rounded to whole %); null when no macros. */
export function macroSplit(n: Nutrients): MacroSplit | null {
  const p = (n.proteinG ?? 0) * KCAL_PER_G.protein;
  const c = (n.carbsG ?? 0) * KCAL_PER_G.carbs;
  const f = (n.fatG ?? 0) * KCAL_PER_G.fat;
  const a = (n.alcoholG ?? 0) * KCAL_PER_G.alcohol;
  const total = p + c + f + a;
  if (total <= 0) return null;
  return { proteinPct: round((p / total) * 100), carbsPct: round((c / total) * 100), fatPct: round((f / total) * 100), alcoholPct: round((a / total) * 100) };
}

// ───────────────────────────── portions ─────────────────────────────

const FIXED_UNITS: Record<string, number> = { g: 1, gram: 1, grams: 1, ml: 1, kg: 1000, oz: OZ_G, lb: 453.59237 };

/** The food's units: g/ml/oz/kg/lb, `serving` (= servings[0]) or a serving label (case-insensitive). */
export function unitGrams(food: { servings: FoodServing[]; densityGPerMl?: number }, unit: string): number | undefined {
  const u = unit.trim().toLowerCase();
  if (u === 'ml') return food.densityGPerMl ?? 1;
  if (Object.hasOwn(FIXED_UNITS, u)) return FIXED_UNITS[u];
  if (u === 'serving' || u === 'servings') return food.servings[0]?.grams;
  return food.servings.find((s) => s.label.trim().toLowerCase() === u)?.grams;
}

/** Default portion when only a food is given: 1 × its first serving, else 100 g. */
export function defaultPortion(food: { servings: FoodServing[] }): { quantity: number; unit: string } {
  return food.servings.length ? { quantity: 1, unit: food.servings[0].label } : { quantity: 100, unit: 'g' };
}

export interface PortionFood {
  per100g: Nutrients;
  servings: FoodServing[];
  servingOnly?: boolean;
  densityGPerMl?: number;
}

/**
 * Nutrients and grams for `quantity × unit` of a food. Throws (with the valid units) when the unit is
 * unknown. `grams` is omitted for servingOnly foods (their 100 g is nominal).
 */
export function portion(food: PortionFood, quantity: number, unit: string): { grams?: number; nutrients: Nutrients } {
  const per = unitGrams(food, unit);
  if (per === undefined || !Number.isFinite(per) || (food.servingOnly && Object.hasOwn(FIXED_UNITS, unit.trim().toLowerCase()))) {
    throw new Error(`Unknown unit "${unit}". Use ${validUnits(food).map((u) => `"${u}"`).join(', ')}`);
  }
  const grams = quantity * per;
  const nutrients = roundNutrients(scaleNutrients(food.per100g, grams / 100));
  return food.servingOnly ? { nutrients } : { grams: round(grams, 1), nutrients };
}

export function validUnits(food: PortionFood): string[] {
  const labels = food.servings.map((s) => s.label);
  return food.servingOnly ? ['serving', ...labels] : ['g', 'oz', 'ml', ...(labels.length ? ['serving', ...labels] : [])];
}

// ───────────────────────────── targets ─────────────────────────────

/** Mifflin–St Jeor resting energy, kcal/day ('unspecified' sex uses the midpoint constant). */
export function mifflinStJeor(p: { weightKg: number; heightCm: number; ageYears: number; sex: Settings['sex'] }): number {
  const s = p.sex === 'male' ? 5 : p.sex === 'female' ? -161 : -78;
  return 10 * p.weightKg + 6.25 * p.heightCm - 5 * p.ageYears + s;
}

export interface TargetContext {
  /** Body weight on the day (trend preferred). */
  weightKg?: number;
  sex: Settings['sex'];
  birthYear?: number;
  /** The day the targets are resolved for. */
  today: LocalDate;
  /** Adaptive maintenance from intake vs the weight trend (nutritionTrend energyBalance), for tdeeSource 'observed'. */
  observedTdeeKcal?: number;
}

/** Default aim-for / stay-under per nutrient merged with the athlete's overrides. */
export function resolveMicros(overrides: NutritionTargetsInput['micros']): ResolvedNutritionTargets['micros'] {
  const out: ResolvedNutritionTargets['micros'] = {};
  for (const k of NUTRIENT_KEYS) {
    if (k === 'kcal') continue;
    const meta = NUTRIENT_META[k];
    const o = overrides?.[k];
    const target = o && o.target !== undefined ? o.target : meta.dailyValue;
    const max = o && o.max !== undefined ? o.max : meta.upperLimit;
    if (target == null && max == null) continue;
    const v: { target?: number; max?: number; custom: boolean } = { custom: !!o };
    if (target != null) v.target = target;
    if (max != null) v.max = max;
    out[k] = v;
  }
  return out;
}

/** Turn stored targets into numbers for today. */
export function resolveTargets(input: NutritionTargetsInput, ctx: TargetContext): ResolvedNutritionTargets {
  const warnings: string[] = [];
  const ageYears = ctx.birthYear ? Number(ctx.today.slice(0, 4)) - ctx.birthYear : undefined;
  const factor = input.activityFactor ?? DEFAULT_ACTIVITY_FACTOR;

  let maintenance: ResolvedNutritionTargets['maintenance'];
  const source = input.tdeeSource ?? (input.tdeeKcal ? 'manual' : 'formula');
  if (source === 'observed' && !ctx.observedTdeeKcal) warnings.push('Not enough logged days and weigh-ins yet for an observed maintenance; using the formula.');
  if (source === 'manual' && !input.tdeeKcal) warnings.push('tdeeSource is manual but tdeeKcal is not set; using the formula.');
  if (source === 'observed' && ctx.observedTdeeKcal) {
    maintenance = { method: 'observed', tdeeKcal: round(ctx.observedTdeeKcal) };
  } else if (source === 'manual' && input.tdeeKcal) {
    maintenance = { method: 'tdee_override', tdeeKcal: round(input.tdeeKcal) };
  } else if (ctx.weightKg && input.heightCm && ageYears) {
    const bmr = mifflinStJeor({ weightKg: ctx.weightKg, heightCm: input.heightCm, ageYears, sex: ctx.sex });
    maintenance = {
      method: 'mifflin_st_jeor',
      tdeeKcal: round(bmr * factor),
      bmrKcal: round(bmr),
      weightKg: round(ctx.weightKg, 1),
      heightCm: input.heightCm,
      ageYears,
      activityFactor: factor,
    };
  }

  let kcal = input.kcal;
  if (input.mode === 'tdee') {
    if (maintenance) {
      const deficit = input.deficitKcal ?? (input.ratePerWeekKg !== undefined ? (-input.ratePerWeekKg * KCAL_PER_KG) / 7 : DEFAULT_DEFICIT_KCAL);
      // Not rounded to 10 kcal: the shown deficit (maintenance − kcal) must match the rate it came
      // from (0.45 kg/wk × 7700 / 7 = 495, not the 502 a 10-kcal rounding of the target produced).
      kcal = round(maintenance.tdeeKcal - deficit);
    } else {
      const missing = [!ctx.weightKg && 'a weight', !input.heightCm && 'heightCm', !ageYears && 'birth year (settings)'].filter(Boolean).join(', ');
      warnings.push(`Can't estimate maintenance: missing ${missing}. Set tdeeKcal (tdeeSource manual) or the missing values${kcal ? '; using the manual kcal for now' : ''}.`);
    }
  }

  const out: ResolvedNutritionTargets = { exerciseAdjust: input.exerciseAdjust ?? 'full', glassMl: input.glassMl ?? DEFAULT_GLASS_ML, micros: resolveMicros(input.micros), warnings };
  if (kcal !== undefined) out.kcal = round(kcal);
  if (maintenance) out.maintenance = maintenance;
  if (maintenance && out.kcal !== undefined) {
    out.deficitKcal = maintenance.tdeeKcal - out.kcal;
    out.expectedRatePerWeekKg = round((-out.deficitKcal * 7) / KCAL_PER_KG, 2);
    if (out.deficitKcal > 1000) warnings.push(`A ${out.deficitKcal} kcal/day deficit is aggressive (> ~1 kg/week); hard to sustain and risks muscle loss.`);
  }
  if (out.kcal !== undefined && out.kcal < (ctx.sex === 'male' ? 1500 : 1200)) warnings.push(`${out.kcal} kcal/day is very low; consider a smaller deficit.`);

  const pct = input.macroPct;
  if (pct && Math.abs(pct.proteinPct + pct.carbsPct + pct.fatPct - 100) > 1) warnings.push('macroPct does not add up to 100 %.');
  const fromPct = (p: number | undefined, kcalPerG: number) => (pct && out.kcal !== undefined && p !== undefined ? round((out.kcal * p) / 100 / kcalPerG) : undefined);

  const protein = input.proteinG ?? (input.proteinPerKg && ctx.weightKg ? round(input.proteinPerKg * ctx.weightKg) : fromPct(pct?.proteinPct, 4));
  if (input.proteinPerKg && !input.proteinG && !ctx.weightKg) warnings.push('proteinPerKg needs a logged weight.');
  const carbs = input.carbsG ?? fromPct(pct?.carbsPct, 4);
  const fat = input.fatG ?? fromPct(pct?.fatPct, 9);
  if (protein !== undefined) out.proteinG = protein;
  if (carbs !== undefined) out.carbsG = carbs;
  if (fat !== undefined) out.fatG = fat;
  for (const k of ['fiberG', 'sugarG', 'saturatedFatG', 'sodiumMg', 'waterMl'] as const) if (input[k] !== undefined) out[k] = input[k];
  if (out.kcal !== undefined && protein !== undefined && carbs !== undefined && fat !== undefined) {
    const implied = protein * 4 + carbs * 4 + fat * 9;
    if (Math.abs(implied - out.kcal) > out.kcal * 0.1) warnings.push(`Macro targets add up to ${round(implied)} kcal, not the ${out.kcal} kcal target.`);
  }
  return out;
}

const EXERCISE_SHARE = { none: 0, half: 0.5, full: 1 } as const;

/** kcal target + the counted share of exercise kcal. */
export function budgetKcal(targets: ResolvedNutritionTargets | null, exerciseKcal: number): number | undefined {
  if (targets?.kcal === undefined) return undefined;
  return round(targets.kcal + EXERCISE_SHARE[targets.exerciseAdjust] * exerciseKcal);
}

// ───────────────────────────── day ─────────────────────────────

export interface DayActivity {
  id: string;
  title: string;
  sport: Sport;
  calories?: number;
}

/** Timed entries first by time, then the rest in logging order (stable sort keeps the caller's order on ties). */
const byTime = (a: FoodEntry, b: FoodEntry) => (a.time ?? '99:99').localeCompare(b.time ?? '99:99') || a.createdAt.localeCompare(b.createdAt);

const MICRO_KEYS = NUTRIENT_KEYS.filter((k) => NUTRIENT_META[k].group === 'mineral' || NUTRIENT_META[k].group === 'vitamin');
/** An entry "reports micros" when it carries at least 3 vitamins/minerals. */
export const reportsMicros = (n: Nutrients): boolean => MICRO_KEYS.filter((k) => typeof n[k] === 'number').length >= 3;

/** Share (0–100) of kcal from entries that report micronutrients; 0 with nothing eaten. */
export function microsCoverage(entries: { nutrients: Nutrients }[]): number {
  const total = entries.reduce((s, e) => s + (e.nutrients.kcal ?? 0), 0);
  if (total <= 0) return 0;
  const covered = entries.filter((e) => reportsMicros(e.nutrients)).reduce((s, e) => s + (e.nutrients.kcal ?? 0), 0);
  return round((covered / total) * 100);
}

export function nutritionDay(p: {
  date: LocalDate;
  entries: FoodEntry[];
  water: WaterLog[];
  activities: DayActivity[];
  targets: ResolvedNutritionTargets | null;
  complete?: boolean | null;
}): NutritionDay {
  const entries = p.entries.filter((e) => e.date === p.date).sort(byTime);
  const meals = MEAL_SLOTS.map((meal) => {
    const list = entries.filter((e) => e.meal === meal);
    return { meal, entries: list, totals: roundNutrients(sumNutrients(list.map((e) => e.nutrients))) };
  });
  const totals = roundNutrients(sumNutrients(entries.map((e) => e.nutrients)));
  const acts = p.activities.filter((a) => (a.calories ?? 0) > 0).map((a) => ({ id: a.id, title: a.title, sport: a.sport, kcal: round(a.calories!) }));
  const exerciseKcal = acts.reduce((s, a) => s + a.kcal, 0);
  const countedKcal = p.targets ? round(EXERCISE_SHARE[p.targets.exerciseAdjust] * exerciseKcal) : 0;
  const water = p.water.filter((w) => w.date === p.date).sort((a, b) => (a.time ?? '').localeCompare(b.time ?? '') || a.createdAt.localeCompare(b.createdAt));
  const waterMl = round(water.reduce((s, w) => s + w.ml, 0));
  const budget = budgetKcal(p.targets, exerciseKcal);
  const day: NutritionDay = {
    date: p.date,
    meals,
    totals,
    entryCount: entries.length,
    unreviewedCount: entries.filter((e) => e.reviewedAt === null).length,
    microsCoveragePct: microsCoverage(entries),
    macroSplit: macroSplit(totals),
    targets: p.targets,
    exercise: { kcal: exerciseKcal, countedKcal, activities: acts },
    remaining: remainingOf(p.targets, totals, waterMl, budget),
    netKcal: round((totals.kcal ?? 0) - exerciseKcal),
    water: { totalMl: waterMl, glassMl: p.targets?.glassMl ?? DEFAULT_GLASS_ML, logs: water },
    complete: p.complete ?? null,
  };
  if (budget !== undefined) day.budgetKcal = budget;
  if (p.targets?.waterMl !== undefined) day.water.targetMl = p.targets.waterMl;
  return day;
}

function remainingOf(t: ResolvedNutritionTargets | null, totals: Nutrients, waterMl: number, budget: number | undefined): TargetValues {
  const out: TargetValues = {};
  if (!t) return out;
  for (const k of TARGET_KEYS) {
    const target = k === 'kcal' ? budget : t[k];
    if (target === undefined) continue;
    const eaten = k === 'waterMl' ? waterMl : (totals[k as NutrientKey] ?? 0);
    out[k] = round(target - eaten, k === 'kcal' || k === 'sodiumMg' || k === 'waterMl' ? 0 : 1);
  }
  return out;
}

// ───────────────────────────── trend ─────────────────────────────

/** Per-day totals the trend is computed from (unlogged days may be absent). */
export interface DayTotals {
  date: LocalDate;
  entryCount: number;
  totals: Nutrients;
  waterMl: number;
  exerciseKcal: number;
  complete?: boolean | null;
}

export const MIN_OBSERVED_DAYS = 14;
export const MIN_COUNTED_SHARE = 0.7;

/** A day counts toward averages when logged, not marked incomplete, and finished (before today) or marked complete. */
export function isCounted(d: { date: LocalDate; entryCount: number; complete?: boolean | null }, today: LocalDate): boolean {
  if (d.entryCount <= 0 || d.complete === false || d.date > today) return false;
  return d.date < today || d.complete === true;
}

function averages(days: NutritionTrendDay[]): NutritionAverages | null {
  const counted = days.filter((d) => d.counted);
  if (!counted.length) return null;
  const mean = (f: (d: NutritionTrendDay) => number, dp = 0) => round(counted.reduce((s, d) => s + f(d), 0) / counted.length, dp);
  const out: NutritionAverages = {
    loggedDays: counted.length,
    kcal: mean((d) => d.kcal),
    proteinG: mean((d) => d.proteinG, 1),
    carbsG: mean((d) => d.carbsG, 1),
    fatG: mean((d) => d.fatG, 1),
    fiberG: mean((d) => d.fiberG, 1),
    sodiumMg: mean((d) => d.sodiumMg),
    waterMl: mean((d) => d.waterMl),
    exerciseKcal: mean((d) => d.exerciseKcal),
    netKcal: mean((d) => d.netKcal),
  };
  const bal = counted.filter((d) => d.balanceKcal !== undefined);
  if (bal.length) out.balanceKcal = round(bal.reduce((s, d) => s + d.balanceKcal!, 0) / bal.length);
  return out;
}

/**
 * Daily intake vs target, 7-day averages, adherence and the energy balance vs the weight trend.
 * `targetsOn(date)` gives the targets effective that day (they change over time); maintenance for the
 * balance comes from each day's targets. `weights` should reach back before `from` (trend warm-up).
 * Days after `today` are listed (empty) but never counted.
 */
export function nutritionTrend(p: {
  from: LocalDate;
  to: LocalDate;
  today: LocalDate;
  days: DayTotals[];
  weights: WeightEntry[];
  targetsOn: (date: LocalDate) => ResolvedNutritionTargets | null;
  /** Share of exercise kcal counted on days without targets (default full); used for observed maintenance. */
  exerciseAdjust?: ExerciseAdjust;
}): NutritionTrend {
  const { from, to, today } = p;
  /** Exercise kcal the budget adds back per day (targets' exerciseAdjust): observed maintenance excludes them. */
  const countedExercise = new Map<LocalDate, number>();
  const lastCounted = to < today ? to : today;
  const byDate = new Map(p.days.map((d) => [d.date, d]));
  const series = new Map(weightSeries(p.weights, lastCounted).map((w) => [w.date, w]));

  const days: NutritionTrendDay[] = eachDay(from, to).map((date) => {
    const d = byDate.get(date);
    const t = d?.totals ?? {};
    const targets = date <= lastCounted ? p.targetsOn(date) : p.targetsOn(lastCounted);
    const kcal = round(t.kcal ?? 0);
    const exerciseKcal = round(d?.exerciseKcal ?? 0);
    const entryCount = d?.entryCount ?? 0;
    const counted = isCounted({ date, entryCount, complete: d?.complete }, today);
    const out: NutritionTrendDay = {
      date,
      logged: entryCount > 0,
      complete: d?.complete ?? null,
      counted,
      entryCount,
      kcal,
      proteinG: round(t.proteinG ?? 0, 1),
      carbsG: round(t.carbsG ?? 0, 1),
      fatG: round(t.fatG ?? 0, 1),
      fiberG: round(t.fiberG ?? 0, 1),
      sugarG: round(t.sugarG ?? 0, 1),
      sodiumMg: round(t.sodiumMg ?? 0),
      waterMl: round(d?.waterMl ?? 0),
      exerciseKcal,
      netKcal: kcal - exerciseKcal,
    };
    if (targets?.kcal !== undefined) out.targetKcal = targets.kcal;
    const budget = budgetKcal(targets, exerciseKcal);
    if (budget !== undefined) out.budgetKcal = budget;
    const maintenance = targets?.maintenance?.tdeeKcal;
    const countedEx = EXERCISE_SHARE[targets?.exerciseAdjust ?? p.exerciseAdjust ?? 'full'] * exerciseKcal;
    if (counted) countedExercise.set(date, countedEx);
    if (counted && maintenance !== undefined && targets) out.balanceKcal = round(kcal - maintenance - countedEx);
    const w = series.get(date);
    if (w?.weightKg !== undefined) out.weightKg = w.weightKg;
    if (w) out.trendKg = w.trendKg;
    return out;
  });

  // rolling 7-day mean of counted days (looks back before `from` using the raw totals)
  for (const d of days) {
    if (d.date > lastCounted) continue;
    let sum = 0;
    let n = 0;
    for (let i = 0; i < 7; i++) {
      const date = addDays(d.date, -i);
      const x = byDate.get(date);
      if (x && isCounted(x, today)) {
        sum += x.totals.kcal ?? 0;
        n++;
      }
    }
    if (n) d.avg7Kcal = round(sum / n);
  }

  const inRange = days.filter((d) => d.date <= lastCounted);
  const counted = inRange.filter((d) => d.counted);
  const withBudget = counted.filter((d) => d.budgetKcal !== undefined);
  const onTarget = withBudget.filter((d) => Math.abs(d.kcal - d.budgetKcal!) <= d.budgetKcal! * 0.1).length;
  const targets = p.targetsOn(lastCounted);
  const adherence: NutritionTrend['adherence'] = {
    totalDays: inRange.length,
    loggedDays: inRange.filter((d) => d.logged).length,
    countedDays: counted.length,
    loggedPct: inRange.length ? round((inRange.filter((d) => d.logged).length / inRange.length) * 100) : 0,
    onTargetDays: onTarget,
    underBudgetDays: withBudget.filter((d) => d.kcal <= d.budgetKcal!).length,
    overBudgetDays: withBudget.filter((d) => d.kcal > d.budgetKcal! * 1.1).length,
  };
  if (withBudget.length) adherence.onTargetPct = round((onTarget / withBudget.length) * 100);
  if (targets?.proteinG !== undefined) adherence.proteinHitDays = counted.filter((d) => d.proteinG >= targets.proteinG! * 0.9).length;

  const average = averages(inRange);
  const energyBalance = balance(inRange, average, targets?.maintenance?.tdeeKcal, countedExercise);
  predict(inRange, average);
  return {
    from,
    to,
    today,
    days,
    targets,
    average,
    last7: averages(days.filter((d) => d.date >= addDays(lastCounted, -6) && d.date <= lastCounted)),
    adherence,
    energyBalance,
  };
}

/** predictedTrendKg: the first trend value walked forward by each day's balance (mean balance on uncounted days). */
function predict(days: NutritionTrendDay[], average: NutritionAverages | null): void {
  const start = days.findIndex((d) => d.trendKg !== undefined);
  if (start < 0 || average?.balanceKcal === undefined) return;
  let kg = days[start].trendKg!;
  days[start].predictedTrendKg = kg;
  for (let i = start + 1; i < days.length; i++) {
    kg += (days[i - 1].balanceKcal ?? average.balanceKcal) / KCAL_PER_KG;
    days[i].predictedTrendKg = round(kg, 2);
  }
}

function balance(days: NutritionTrendDay[], average: NutritionAverages | null, maintenanceKcal: number | undefined, countedExercise: Map<LocalDate, number>): NutritionTrend['energyBalance'] {
  const notes: string[] = [];
  const n = days.length;
  const weighed = days.filter((d) => d.trendKg !== undefined);
  const first = weighed[0];
  const last = weighed.at(-1);
  const spanDays = first && last ? diffDays(first.date, last.date) : 0;
  const countedDays = average?.loggedDays ?? 0;
  const hasEnds = days.slice(0, 7).some((d) => d.weightKg !== undefined) && days.slice(-7).some((d) => d.weightKg !== undefined);
  const sufficiency = {
    countedDays,
    spanDays,
    weighIns: days.filter((d) => d.weightKg !== undefined).length,
    minDays: MIN_OBSERVED_DAYS,
    minCountedPct: MIN_COUNTED_SHARE * 100,
    ok: spanDays >= MIN_OBSERVED_DAYS - 1 && n > 0 && countedDays / n >= MIN_COUNTED_SHARE && hasEnds,
  };
  const out: NutritionTrend['energyBalance'] = { kcalPerKg: KCAL_PER_KG, days: n, sufficiency, notes };
  if (maintenanceKcal !== undefined) out.maintenanceKcal = maintenanceKcal;
  if (!average) {
    notes.push('Nothing logged in this range.');
    return out;
  }
  out.avgIntakeKcal = average.kcal;
  if (average.balanceKcal !== undefined) {
    out.avgBalanceKcal = average.balanceKcal;
    out.expectedChangeKg = round((average.balanceKcal * n) / KCAL_PER_KG, 2);
  } else {
    notes.push('No maintenance estimate: set heightCm (and a birth year in settings) or tdeeKcal in the targets.');
  }
  if (first && last && spanDays > 0) {
    out.startTrendKg = first.trendKg;
    out.endTrendKg = last.trendKg;
    const actual = round(last.trendKg! - first.trendKg!, 2);
    out.actualChangeKg = actual;
    if (spanDays >= 7) out.weightRatePerWeekKg = round((actual / spanDays) * 7, 2);
    if (sufficiency.ok) {
      // Same model as balanceKcal (intake − maintenance − counted exercise): maintenance here is before the
      // exercise kcal the budget adds back, so using it as the TDEE never counts that exercise twice.
      const avgCountedEx = countedDays ? [...countedExercise.values()].reduce((s, x) => s + x, 0) / countedDays : 0;
      out.observedTdeeKcal = round(average.kcal - avgCountedEx - (actual * KCAL_PER_KG) / spanDays);
    }
    else notes.push(`Observed maintenance needs ≥ ${MIN_OBSERVED_DAYS} days, ≥ ${MIN_COUNTED_SHARE * 100} % of them fully logged, and weigh-ins in the first and last week.`);
  } else {
    notes.push('Not enough weigh-ins in this range to compare with the scale.');
  }
  if (countedDays < n) notes.push(`${n - countedDays} of ${n} days are not counted (unlogged, marked incomplete, or today); averages use counted days only.`);
  return out;
}
