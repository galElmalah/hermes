/**
 * Nutrition: pure logic shared by the diary, the add-food flow, the editors and the tests.
 * No React, no network — formatting (UX spec §0.4), serving maths on top of core `portion`,
 * the optimistic day recompute and small copy helpers.
 */
import {
  MEAL_SLOTS,
  NUTRIENT_KEYS,
  NUTRIENT_META,
  type Food,
  type FoodEntry,
  type FoodSnapshot,
  type MealSlot,
  type NutrientKey,
  type Nutrients,
  type NutritionDay,
} from '@cadence/core';
import { macroSplit, portion, scaleNutrients, sumNutrients, roundNutrients, unitGrams } from '@cadence/core/metrics';
import { addDays, diffDays } from '@cadence/core/time';
import { formatDateMedium, formatNumber, MINUS, NBSP } from '../../lib/format';

export const MEALS = MEAL_SLOTS;
export const MEAL_LABEL: Record<MealSlot, string> = { breakfast: 'Breakfast', lunch: 'Lunch', dinner: 'Dinner', snacks: 'Snacks' };
export const mealOptions = MEALS.map((m) => ({ value: m, label: MEAL_LABEL[m] }));

/** Meal that fits the local time (spec §3.1): <10:30 breakfast, –15:00 lunch, –17:30 snacks, –21:30 dinner, else snacks. */
export function mealForTime(hours: number, minutes = 0): MealSlot {
  const t = hours * 60 + minutes;
  if (t < 10 * 60 + 30) return 'breakfast';
  if (t < 15 * 60) return 'lunch';
  if (t < 17 * 60 + 30) return 'snacks';
  if (t < 21 * 60 + 30) return 'dinner';
  return 'snacks';
}
export const mealNow = (d: Date = new Date()) => mealForTime(d.getHours(), d.getMinutes());

// ───────────────────────────── formatting ─────────────────────────────

/** kcal: whole, grouped ("1,240"). */
export const formatKcal = (n: number | null | undefined) => formatNumber(n == null ? n : Math.round(n), 0);
/** Macros: whole grams ("92 g"). */
export const formatGrams = (n: number | null | undefined) => `${formatNumber(n == null ? n : Math.round(n), 0)}${NBSP}g`;

/** A nutrient value with its unit: kcal/macros whole; micros 1 decimal under 10, whole above ("8.4 mg", "420 mg", "12 µg"). */
export function formatNutrient(key: NutrientKey, v: number | null | undefined): string {
  const unit = NUTRIENT_META[key].unit;
  if (v == null) return '—';
  if (unit === 'kcal') return `${formatKcal(v)}${NBSP}kcal`;
  if (unit === 'g' && (NUTRIENT_META[key].group === 'macro' || v >= 10)) return `${formatNumber(Math.round(v))}${NBSP}g`;
  const decimals = Math.abs(v) < 10 ? 1 : 0;
  return `${formatNumber(v, decimals, { trim: true })}${NBSP}${unit}`;
}

/** Spoken unit names for accessible labels (spec §11: never "g"). */
export const SPOKEN_UNIT: Record<string, string> = { kcal: 'calories', g: 'grams', mg: 'milligrams', 'µg': 'micrograms', ml: 'millilitres', oz: 'ounces' };

export const FL_OZ_ML = 29.5735295625;
/** Water: litres to ≤ 2 decimals ("1.25 L") or whole fl oz in imperial. */
export function formatWater(ml: number | null | undefined, imperial = false, withUnit = true): string {
  if (ml == null) return '—';
  const v = imperial ? formatNumber(Math.round(ml / FL_OZ_ML)) : formatNumber(ml / 1000, 2, { trim: true });
  return withUnit ? `${v}${NBSP}${imperial ? 'fl oz' : 'L'}` : v;
}

/** "P 34 · C 52 · F 9 g" — the meal header's macro line. */
export const macroLine = (n: Nutrients) => `P ${Math.round(n.proteinG ?? 0)} · C ${Math.round(n.carbsG ?? 0)} · F ${Math.round(n.fatG ?? 0)}${NBSP}g`;

/** Parses typed amounts: "200", "1.5", "1,5", "1/2", "1 1/2", "½". Null for junk, zero or negatives. */
export function parseAmount(text: string): number | null {
  const t = text.trim().replace(/½/g, ' 1/2').replace(/¼/g, ' 1/4').replace(/¾/g, ' 3/4').replace(',', '.').replace(/\s+/g, ' ').trim();
  if (!t) return null;
  let m = /^(\d+(?:\.\d+)?)$/.exec(t);
  let v: number | null = null;
  if (m) v = Number(m[1]);
  else if ((m = /^(\d+)\/(\d+)$/.exec(t))) v = Number(m[2]) === 0 ? null : Number(m[1]) / Number(m[2]);
  else if ((m = /^(\d+) (\d+)\/(\d+)$/.exec(t))) v = Number(m[3]) === 0 ? null : Number(m[1]) + Number(m[2]) / Number(m[3]);
  return v != null && Number.isFinite(v) && v > 0 ? v : null;
}

/** Trimmed decimal for amounts in inputs and rows ("1.5", "200", "0.25"). */
export const formatAmount = (q: number) => formatNumber(q, q < 10 ? 2 : 1, { trim: true });

const WEIGHT_UNITS = new Set(['g', 'ml', 'oz', 'kg', 'lb']);
export const isWeightUnit = (u: string) => WEIGHT_UNITS.has(u.trim().toLowerCase());

/**
 * How an amount reads on a row: "200 g", "1 medium", "2 slices" (from a "1 slice" label is a stretch, so
 * "2 × 1 slice" becomes "2 slice" only when the label starts with "1 "), "1.5 servings".
 */
export function amountLabel(quantity: number, unit: string): string {
  const q = formatAmount(quantity);
  const u = unit.trim();
  if (isWeightUnit(u)) return `${q}${NBSP}${u.toLowerCase()}`;
  if (u.toLowerCase() === 'serving') return `${q} serving${quantity === 1 ? '' : 's'}`;
  const one = /^1\s+(.+)$/.exec(u);
  if (one) return `${q} ${one[1]}`;
  return quantity === 1 ? u : `${q} × ${u}`;
}

// ───────────────────────────── servings ─────────────────────────────

export interface UnitOption {
  value: string;
  label: string;
  /** Grams in ONE of this unit (undefined for serving-only foods' nominal units). */
  grams?: number;
  kind: 'serving' | 'weight';
}

type PortionSource = Pick<Food, 'per100g' | 'servings' | 'servingOnly' | 'densityGPerMl'>;

/** Units a food can be logged in: its servings first ("1 container (150 g)"), then g, oz and ml when a density is known. */
export function unitOptions(food: PortionSource): UnitOption[] {
  const servings = food.servings.map<UnitOption>((s) => ({
    value: s.label,
    label: food.servingOnly ? s.label : `${s.label} (${formatNumber(s.grams, s.grams < 10 ? 1 : 0, { trim: true })}${NBSP}g)`,
    grams: food.servingOnly ? undefined : s.grams,
    kind: 'serving',
  }));
  if (food.servingOnly) return servings.length ? servings : [{ value: 'serving', label: '1 serving', kind: 'serving' }];
  const weights: UnitOption[] = [
    { value: 'g', label: 'g', grams: 1, kind: 'weight' },
    { value: 'oz', label: 'oz', grams: unitGrams(food, 'oz'), kind: 'weight' },
  ];
  if (food.densityGPerMl) weights.push({ value: 'ml', label: 'ml', grams: food.densityGPerMl, kind: 'weight' });
  return [...servings, ...weights];
}

/** Default amount for a food: its last-used portion, else 1 × first serving, else 100 g. */
export function defaultAmount(food: Pick<Food, 'servings' | 'lastUsed' | 'servingOnly' | 'densityGPerMl' | 'per100g'>): { quantity: number; unit: string } {
  if (food.lastUsed && unitAccepted(food, food.lastUsed.unit)) return { quantity: food.lastUsed.quantity, unit: food.lastUsed.unit };
  return food.servings.length ? { quantity: 1, unit: food.servings[0]!.label } : { quantity: 100, unit: 'g' };
}

export function unitAccepted(food: PortionSource, unit: string): boolean {
  try {
    portion(food, 1, unit);
    return true;
  } catch {
    return false;
  }
}

/** Live preview: nutrients for quantity × unit, or null when the unit doesn't apply / the amount is empty. */
export function previewNutrients(food: PortionSource, quantity: number | null, unit: string): { grams?: number; nutrients: Nutrients } | null {
  if (quantity == null || !(quantity > 0)) return null;
  try {
    return portion(food, quantity, unit);
  } catch {
    return null;
  }
}

/** Step for the amount field: 1 for g/ml, 0.25 for counted units. */
export const amountStep = (unit: string) => (['g', 'ml'].includes(unit.toLowerCase()) ? 1 : 0.25);

/**
 * "Find a match": keep the amount when switching an entry to another food, converted where units
 * allow (grams → grams; a serving label the new food also has stays as is). Falls back to the new
 * food's default amount.
 */
export function convertAmount(
  from: { quantity: number; unit: string; grams?: number },
  to: PortionSource & Pick<Food, 'lastUsed'>,
): { quantity: number; unit: string } {
  if (unitAccepted(to, from.unit) && !(from.unit.toLowerCase() === 'serving')) return { quantity: from.quantity, unit: from.unit };
  if (from.grams != null && from.grams > 0 && !to.servingOnly) return { quantity: Math.round(from.grams * 10) / 10, unit: 'g' };
  return defaultAmount({ ...to, lastUsed: undefined });
}

/** Default serving text in result rows: "1 medium · 105 kcal" (or "100 g · 52 kcal"). */
export function servingSummary(food: PortionSource & Pick<Food, 'lastUsed'>): { amount: string; kcal?: number } {
  const a = defaultAmount(food);
  const p = previewNutrients(food, a.quantity, a.unit);
  return { amount: amountLabel(a.quantity, a.unit), kcal: p?.nutrients.kcal };
}

// ───────────────────────────── the day (optimistic recompute) ─────────────────────────────

/** Re-portion an entry (food entries from their snapshot; quick entries linearly). */
export function reportionEntry(e: FoodEntry, quantity: number, unit: string): FoodEntry {
  if (e.kind === 'food' && e.food) {
    const p = previewNutrients(e.food as FoodSnapshot, quantity, unit);
    if (!p) return e;
    return { ...e, quantity, unit, nutrients: p.nutrients, ...(p.grams != null ? { grams: p.grams } : {}) };
  }
  const f = quantity / e.quantity;
  return { ...e, quantity, nutrients: roundNutrients(scaleNutrients(e.nutrients, f)) };
}

/** Recomputes every derived field of a cached day after entries change (totals, counts, remaining, split). */
export function recomputeDay(day: NutritionDay, entries?: FoodEntry[]): NutritionDay {
  const all = entries ?? day.meals.flatMap((m) => m.entries);
  const meals = MEALS.map((meal) => {
    const list = all.filter((e) => e.meal === meal && e.date === day.date);
    return { meal, entries: list, totals: roundNutrients(sumNutrients(list.map((e) => e.nutrients))) };
  });
  const flat = meals.flatMap((m) => m.entries);
  const totals = roundNutrients(sumNutrients(flat.map((e) => e.nutrients)));
  const t = day.targets;
  const remaining: NutritionDay['remaining'] = {};
  if (t) {
    if (day.budgetKcal != null) remaining.kcal = day.budgetKcal - (totals.kcal ?? 0);
    for (const k of ['proteinG', 'carbsG', 'fatG', 'fiberG', 'sugarG', 'saturatedFatG', 'sodiumMg'] as const) {
      if (t[k] != null) remaining[k] = Math.round(((t[k] as number) - (totals[k] ?? 0)) * 10) / 10;
    }
    if (t.waterMl != null) remaining.waterMl = t.waterMl - day.water.totalMl;
  }
  return {
    ...day,
    meals,
    totals,
    entryCount: flat.length,
    unreviewedCount: flat.filter((e) => e.reviewedAt == null).length,
    macroSplit: macroSplit(totals),
    remaining,
    netKcal: (totals.kcal ?? 0) - day.exercise.kcal,
  };
}

/** Day with a new water total (keeps the logs list for undo-free display). */
export function withWater(day: NutritionDay, totalMl: number): NutritionDay {
  const water = { ...day.water, totalMl: Math.max(0, totalMl) };
  const remaining = { ...day.remaining };
  if (day.targets?.waterMl != null) remaining.waterMl = day.targets.waterMl - water.totalMl;
  return { ...day, water, remaining };
}

// ───────────────────────────── the hero ring ─────────────────────────────

export interface RingModel {
  state: 'none' | 'under' | 'over';
  eaten: number;
  target?: number;
  exercise: number;
  budget?: number;
  /** kcal left (under) or over (over); eaten when no target. */
  value: number;
  /** 0–1 share of the budget eaten (capped at 1). */
  fraction: number;
  /** 0–1 share of a second lap (over budget). */
  over: number;
}

export function ringModel(day: Pick<NutritionDay, 'totals' | 'targets' | 'budgetKcal' | 'exercise'>): RingModel {
  const eaten = Math.round(day.totals.kcal ?? 0);
  const exercise = Math.round(day.exercise.countedKcal);
  const target = day.targets?.kcal;
  const budget = day.budgetKcal ?? (target != null ? target + exercise : undefined);
  if (target == null || budget == null || budget <= 0) return { state: 'none', eaten, exercise, value: eaten, fraction: 0, over: 0 };
  const left = Math.round(budget - eaten);
  if (left >= 0) return { state: 'under', eaten, target, exercise, budget, value: left, fraction: Math.min(1, eaten / budget), over: 0 };
  return { state: 'over', eaten, target, exercise, budget, value: -left, fraction: 1, over: Math.min(1, -left / budget) };
}

export function ringAriaLabel(r: RingModel, planned = false): string {
  const parts = `Target ${formatKcal(r.target)}, eaten ${formatKcal(r.eaten)}, exercise ${formatKcal(r.exercise)}.`;
  if (r.state === 'none') return `${formatKcal(r.eaten)} calories eaten. No target set.`;
  if (r.state === 'over') return `${formatKcal(r.value)} calories over. ${parts}`;
  return `${formatKcal(r.value)} calories ${planned ? 'planned left' : 'left'}. ${parts}`;
}

// ───────────────────────────── copy ─────────────────────────────

/** "Today" / "Yesterday" / "Tomorrow" / "Sun 13 Dec". */
export function dayLabel(date: string, today: string): string {
  const n = diffDays(today, date);
  if (n === 0) return 'Today';
  if (n === -1) return 'Yesterday';
  if (n === 1) return 'Tomorrow';
  return formatDateMedium(date, date.slice(0, 4) !== today.slice(0, 4));
}
export const shortDate = (date: string) => formatDateMedium(date).replace(/^\w+ /, ''); // "13 Dec"

/** "Logged by Claude Code · 12:41 · not reviewed" etc. (spec §2.5 / §4.2). */
export function sourceLine(e: Pick<FoodEntry, 'source' | 'sourceName' | 'time' | 'reviewedAt' | 'createdAt'>, opts: { withReview?: boolean } = {}): string {
  const time = e.time ?? localClock(e.createdAt);
  const at = time ? ` · ${time}` : '';
  switch (e.source) {
    case 'agent':
      return `Logged by ${e.sourceName || 'an agent'}${at}${opts.withReview === false ? '' : e.reviewedAt ? ' · reviewed' : ' · not reviewed'}`;
    case 'barcode':
      return `Scanned${at}`;
    case 'quick_add':
      return `Quick add${at}`;
    case 'copy':
      return `Copied${at}`;
    case 'meal':
      return `From a saved meal${at}`;
    default:
      return `Added by you${at}`;
  }
}

function localClock(iso: string | undefined): string | undefined {
  if (!iso) return undefined;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return undefined;
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** Agent names that logged unreviewed entries → the banner title. */
export function reviewBannerTitle(entries: Pick<FoodEntry, 'source' | 'sourceName'>[], date: string, today: string): string {
  const agents = entries.filter((e) => e.source === 'agent');
  const names = new Set(agents.map((e) => e.sourceName || 'An agent'));
  const who = names.size === 1 ? [...names][0]! : 'Agents';
  const n = agents.length;
  const when = date === today ? 'today' : `on ${shortDate(date)}`;
  return `${who} logged ${n} item${n === 1 ? '' : 's'} ${when}`;
}

export const plural = (n: number, one: string, many = `${one}s`) => `${formatNumber(n)} ${n === 1 ? one : many}`;
export const signedKcal = (n: number) => `${n < 0 ? MINUS : '+'}${formatKcal(Math.abs(n))}`;

/** Accessible name of an entry row (spec §11). */
export function entryAriaLabel(e: FoodEntry): string {
  const s = e.quantity === 1 ? '' : 's'; // "1 ounce (23 whole kernels)", "150 grams"
  const amount = amountLabel(e.quantity, e.unit).replace(/\bg\b/, `gram${s}`).replace(/\bml\b/, `millilitre${s}`).replace(/\boz\b/, `ounce${s}`);
  const who = e.source === 'agent' ? ` Logged by ${e.sourceName || 'an agent'}, ${e.reviewedAt ? 'reviewed' : 'not reviewed'}.` : '';
  return `${e.name}, ${amount}, ${formatKcal(e.nutrients.kcal ?? 0)} calories, ${MEAL_LABEL[e.meal]}.${e.estimated ? ' Estimated.' : ''}${who}`;
}

/** Micronutrients worth listing (everything but energy/macros), in NUTRIENT_KEYS order, known values only. */
export function microRows(n: Nutrients): { key: NutrientKey; value: number }[] {
  return NUTRIENT_KEYS.filter((k) => k !== 'kcal' && k !== 'proteinG' && k !== 'carbsG' && k !== 'fatG' && typeof n[k] === 'number').map((k) => ({ key: k, value: n[k] as number }));
}

/** Previous / next day helpers. */
export const prevDay = (d: string) => addDays(d, -1);
export const nextDay = (d: string) => addDays(d, 1);

/** Is the text a barcode (8–14 digits)? Search runs a barcode lookup then. */
export const isBarcode = (q: string) => /^\d{8,14}$/.test(q.trim());

/** Quick add: the kcal the macros imply, and whether that differs from the typed kcal by > 10 %. */
export function macroKcalHint(kcal: number | null, p: number | null, c: number | null, f: number | null): number | null {
  if (kcal == null || p == null || c == null || f == null) return null;
  const implied = Math.round(p * 4 + c * 4 + f * 9);
  return Math.abs(implied - kcal) > kcal * 0.1 ? implied : null;
}

// ───────────────────────── food database outages ─────────────────────────

/**
 * Friendly text for a failed database search / barcode lookup, or null when it is fine.
 * `error` is the query error (ApiError-like: `status`, `code`); `sources` are the per-source results
 * of a search that itself succeeded (USDA / Open Food Facts can each be down while ours works).
 * 502 / 503 / 504 and "every remote source failed" read as an upstream outage with a retry; status 0
 * is the device being offline.
 */
export function foodSearchDownMessage(opts: {
  error?: unknown;
  sources?: ReadonlyArray<{ source: string; ok: boolean }> | null;
  barcode?: boolean;
}): string | null {
  const e = opts.error as { status?: number; code?: string } | null | undefined;
  const remote = (opts.sources ?? []).filter((s) => s.source !== 'local');
  const allRemoteDown = remote.length > 0 && remote.every((s) => !s.ok);
  if (!e && !allRemoteDown) return null;
  if (e && opts.barcode && e.status === 404) return null;
  if (e?.status === 0 || e?.code === 'network') return "You're offline. Your own foods still work. Try again when you're back online.";
  const upstream = !e || e.status === 502 || e.status === 503 || e.status === 504 || e.code === 'upstream_unavailable';
  if (opts.barcode)
    return upstream
      ? "Couldn't look up this barcode: the food databases (USDA, Open Food Facts) aren't responding. Try again in a moment, or create the food."
      : "Couldn't look up this barcode. Try again, or create the food.";
  return upstream
    ? "The food databases (USDA, Open Food Facts) aren't responding right now. Your own foods still work. Try again in a moment."
    : "Search hit a problem. Your own foods still work. Try again.";
}
