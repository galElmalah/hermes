/**
 * Pure helpers for the nutrition analytics pages (trends, nutrients, Today card, calendar lines).
 * No React, no fetches: everything here is unit-tested in test/u-nutrition-trends.web.test.ts.
 */
import { NUTRIENT_KEYS, NUTRIENT_META, type Food, type FoodEntry, type LocalDate, type NutrientKey, type NutritionDay, type NutritionTrendDay, type ResolvedNutritionTargets } from '@cadence/core/domain';
import { addDays, diffDays, weekStart, type WeekStartDay } from '@cadence/core/time';

const MINUS = '−';

// ───────────────────────── formatting ─────────────────────────

const intFmt = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });

/** `1,240` (integer, thousands separators, U+2212 minus). */
export function fmtKcal(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return '—';
  const r = Math.round(n);
  return `${r < 0 ? MINUS : ''}${intFmt.format(Math.abs(r))}`;
}

/** `+160` / `−620` / `±0`. */
export function fmtKcalSigned(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return '—';
  const r = Math.round(n);
  return `${r > 0 ? '+' : r < 0 ? MINUS : '±'}${intFmt.format(Math.abs(r))}`;
}

// ───────────────────────── ranges ─────────────────────────

export type NutritionRange = '6w' | '3m' | '6m' | '1y';
export const NUTRITION_RANGES: { value: NutritionRange; label: string; days: number }[] = [
  { value: '6w', label: '6W', days: 42 },
  { value: '3m', label: '90D', days: 90 },
  { value: '6m', label: '6M', days: 182 },
  { value: '1y', label: '1Y', days: 365 },
];
export function rangeDays(r: string | undefined, fallback: NutritionRange = '6w'): { range: NutritionRange; days: number } {
  const hit = NUTRITION_RANGES.find((x) => x.value === r) ?? NUTRITION_RANGES.find((x) => x.value === fallback)!;
  return { range: hit.value, days: hit.days };
}

export type NutrientRange = '1d' | '7d' | '6w' | '3m';
export const NUTRIENT_RANGES: { value: NutrientRange; label: string; days: number }[] = [
  { value: '1d', label: 'Day', days: 1 },
  { value: '7d', label: '7D', days: 7 },
  { value: '6w', label: '6W', days: 42 },
  { value: '3m', label: '90D', days: 90 },
];
export function nutrientRangeDays(r: string | undefined): { range: NutrientRange; days: number } {
  const hit = NUTRIENT_RANGES.find((x) => x.value === r) ?? NUTRIENT_RANGES[1]!;
  return { range: hit.value, days: hit.days };
}

/** Split [from, to] into consecutive chunks of at most `max` days (the diary endpoint takes ≤ 31). */
export function chunkRange(from: LocalDate, to: LocalDate, max = 31): { from: LocalDate; to: LocalDate }[] {
  const out: { from: LocalDate; to: LocalDate }[] = [];
  let a = from;
  while (a <= to) {
    const b = addDays(a, max - 1) < to ? addDays(a, max - 1) : to;
    out.push({ from: a, to: b });
    a = addDays(b, 1);
  }
  return out;
}

// ───────────────────────── weekly buckets (macro split, energy balance) ─────────────────────────

export interface WeekBucket {
  start: LocalDate;
  end: LocalDate;
  /** Counted days averaged. */
  days: number;
  kcal: number;
  proteinG: number;
  carbsG: number;
  fatG: number;
  /** Mean daily balance (eaten − maintenance − counted exercise) over counted days that have one. */
  balanceKcal?: number;
  /** Share of macro energy (4/4/9), 0–1, summing to 1 when any macros were logged. */
  pct: { protein: number; carbs: number; fat: number } | null;
}

/** Weekly means over counted days (half-logged days and today-in-progress are left out). */
export function weeklyBuckets(days: NutritionTrendDay[], ws: WeekStartDay = 'monday'): WeekBucket[] {
  const map = new Map<LocalDate, NutritionTrendDay[]>();
  for (const d of days) {
    const k = weekStart(d.date, ws);
    if (!map.has(k)) map.set(k, []);
    map.get(k)!.push(d);
  }
  return [...map.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([start, ds]) => {
      const c = ds.filter((d) => d.counted);
      const mean = (f: (d: NutritionTrendDay) => number) => (c.length ? c.reduce((s, d) => s + f(d), 0) / c.length : 0);
      const bal = c.filter((d) => d.balanceKcal != null);
      const p = mean((d) => d.proteinG) * 4;
      const cb = mean((d) => d.carbsG) * 4;
      const f = mean((d) => d.fatG) * 9;
      const tot = p + cb + f;
      return {
        start,
        end: addDays(start, 6),
        days: c.length,
        kcal: mean((d) => d.kcal),
        proteinG: mean((d) => d.proteinG),
        carbsG: mean((d) => d.carbsG),
        fatG: mean((d) => d.fatG),
        ...(bal.length ? { balanceKcal: bal.reduce((s, d) => s + d.balanceKcal!, 0) / bal.length } : {}),
        pct: tot > 0 ? { protein: p / tot, carbs: cb / tot, fat: f / tot } : null,
      };
    });
}

// ───────────────────────── weight axis (energy balance chart) ─────────────────────────

/**
 * A "nice" y-domain (display units) that always contains every weight value with a little headroom
 * (so the trend never runs into the panel edge) and that STARTS AND ENDS ON A LABELLED TICK: the
 * domain is snapped outward to the tick step, so the top of the panel is never an unlabelled band.
 * 3–4 ticks (2–3 intervals; DESIGN_V2 §5 "≤ 3 gridlines" between the labelled ends).
 * `minSpan` keeps a flat trend from being blown up into noise (default 1 display unit).
 */
export function weightAxis(kgVals: number[], toDisplay: (kg: number) => number = (v) => v, minSpan = 1): { lo: number; hi: number; ticks: number[] } {
  const vals = kgVals.filter((v) => Number.isFinite(v)).map(toDisplay);
  if (!vals.length) return { lo: 0, hi: 1, ticks: [0, 1] };
  let min = Math.min(...vals);
  let max = Math.max(...vals);
  if (max - min < minSpan) {
    const mid = (min + max) / 2;
    min = mid - minSpan / 2;
    max = mid + minSpan / 2;
  }
  const pad = (max - min) * 0.04;
  const a = min - pad;
  const b = max + pad;
  // float-safe snapping (0.1 steps etc.)
  const r = (v: number) => Math.round(v * 1e6) / 1e6;
  const mag = 10 ** Math.floor(Math.log10(b - a));
  for (const m of [0.1, 0.2, 0.25, 0.5, 1, 2, 2.5, 5, 10, 20]) {
    let step = m * mag;
    let lo = r(Math.floor(r(a / step)) * step);
    let hi = r(Math.ceil(r(b / step)) * step);
    let n = Math.round((hi - lo) / step);
    if (n > 3) continue;
    if (n < 2) {
      // one interval: split it so there is a middle gridline
      step /= 2;
      n = 2;
      hi = r(lo + 2 * step);
    }
    const ticks = Array.from({ length: n + 1 }, (_, i) => r(lo + i * step));
    return { lo, hi, ticks };
  }
  return { lo: a, hi: b, ticks: [a, b] };
}

/** `+500` / `−2,000` / `0` for a kcal axis. */
export const fmtKcalAxis = (v: number) => (v === 0 ? '0' : fmtKcalSigned(v));

// ───────────────────────── energy balance verdict ─────────────────────────

export type BalanceVerdict = 'as_predicted' | 'slower' | 'faster' | 'not_losing' | 'gaining_as_predicted' | 'gaining_faster' | 'gaining_slower' | 'not_gaining';

/**
 * Compare the weight change the logged balance predicts with what the trend did. Within ±25 % of
 * the prediction (or both under 0.2 kg) = as predicted. Returns null without both numbers.
 */
export function balanceVerdict(expectedKg: number | undefined, actualKg: number | undefined): BalanceVerdict | null {
  if (expectedKg == null || actualKg == null) return null;
  if (Math.abs(expectedKg) < 0.2 && Math.abs(actualKg) < 0.2) return expectedKg <= 0 ? 'as_predicted' : 'gaining_as_predicted';
  const losing = expectedKg < 0;
  const ratio = expectedKg === 0 ? Infinity : actualKg / expectedKg;
  if (ratio >= 0.75 && ratio <= 1.25) return losing ? 'as_predicted' : 'gaining_as_predicted';
  // the scale moved the other way (or not at all): "slower" would misdescribe it
  if (losing && actualKg >= 0) return 'not_losing';
  if (!losing && expectedKg > 0 && actualKg <= 0) return 'not_gaining';
  if (losing) return ratio < 0.75 ? 'slower' : 'faster';
  return ratio > 1.25 ? 'gaining_faster' : 'gaining_slower';
}

export const VERDICT_COPY: Record<BalanceVerdict, string> = {
  as_predicted: 'Your weight is falling about as fast as your logged deficit predicts.',
  slower: 'Your weight is falling slower than your logged deficit predicts. Some food may be going unlogged.',
  faster: 'Your weight is falling faster than predicted. Your maintenance may be higher than estimated.',
  not_losing: "Your logged deficit predicts a loss, but your weight isn't going down. Some food may be going unlogged, or your maintenance is lower than estimated.",
  gaining_as_predicted: 'Your weight is moving about as your logged intake predicts.',
  gaining_faster: 'Your weight is rising faster than your logged surplus predicts. Some food may be going unlogged.',
  gaining_slower: 'Your weight is rising slower than predicted. Your maintenance may be higher than estimated.',
  not_gaining: "Your logged surplus predicts a gain, but your weight isn't going up. Your maintenance may be higher than estimated.",
};

// ───────────────────────── protein per kg ─────────────────────────

/** "Protein averaged 1.9 g/kg this week (target 2.0)" — null without a weight. */
export function proteinPerKgLine(avgProteinG: number | undefined, targetProteinG: number | undefined, weightKg: number | undefined): string | null {
  if (avgProteinG == null || !weightKg) return null;
  const a = (avgProteinG / weightKg).toFixed(1);
  const t = targetProteinG != null ? ` (target ${(targetProteinG / weightKg).toFixed(1)})` : '';
  return `Protein averaged ${a} g/kg this week${t}.`;
}

// ───────────────────────── micronutrients over a range ─────────────────────────

export type NutrientGroup = 'Vitamins' | 'Minerals' | 'Other';
export const NUTRIENT_GROUPS: NutrientGroup[] = ['Vitamins', 'Minerals', 'Other'];

/** The nutrients in the micros table (macros and kcal live on the trends page). */
const OTHER_KEYS: NutrientKey[] = ['fiberG', 'sugarG', 'saturatedFatG', 'transFatG', 'monoFatG', 'polyFatG', 'cholesterolMg', 'caffeineMg', 'alcoholG'];
export function groupOf(key: NutrientKey): NutrientGroup | null {
  const g = NUTRIENT_META[key].group;
  if (g === 'vitamin') return 'Vitamins';
  if (g === 'mineral') return 'Minerals';
  return OTHER_KEYS.includes(key) ? 'Other' : null;
}
export const MICRO_KEYS: NutrientKey[] = NUTRIENT_KEYS.filter((k) => groupOf(k) != null);

/** A diary day counts toward averages when it has entries, isn't marked incomplete, and is over (or marked complete). */
export function dayCounts(d: Pick<NutritionDay, 'date' | 'entryCount' | 'complete'>, today: LocalDate): boolean {
  if (d.entryCount <= 0 || d.complete === false) return false;
  return d.date < today || d.complete === true;
}

/** Days used for a range: counted days; when none (e.g. a 1-day range on today), any logged day. */
export function daysForAverages(days: NutritionDay[], today: LocalDate): NutritionDay[] {
  const c = days.filter((d) => dayCounts(d, today));
  return c.length ? c : days.filter((d) => d.entryCount > 0);
}

export type NutrientStatus = 'low' | 'high' | null;
export interface NutrientRow {
  key: NutrientKey;
  label: string;
  unit: string;
  group: NutrientGroup;
  avg: number | null; // null = no food in range reported it
  target?: number;
  max?: number;
  /** Shown as `≤ max` (a nutrient to limit: no aim-for target, only a limit). */
  limitOnly: boolean;
  /** avg ÷ target (or ÷ max for limit-only nutrients). */
  pct: number | null;
  status: NutrientStatus;
}

/** Target/limit for one nutrient from resolved targets (micros map, plus the macro-level fiber/sugar/sat-fat/sodium targets). */
export function goalFor(key: NutrientKey, targets: ResolvedNutritionTargets | null | undefined): { target?: number; max?: number } {
  const m = targets?.micros?.[key];
  const meta = NUTRIENT_META[key];
  const direct = targets ? (targets as Record<string, unknown>)[key] : undefined;
  let target = m?.target;
  let max = m?.max;
  if (!targets) {
    target = meta.dailyValue;
    max = meta.upperLimit;
  }
  // fiber is an aim-for; sugar / saturated fat / sodium targets are stay-unders.
  if (typeof direct === 'number') {
    if (key === 'fiberG') target = direct;
    else if (key === 'sugarG' || key === 'saturatedFatG' || key === 'sodiumMg') max = direct;
  }
  return { ...(target != null ? { target } : {}), ...(max != null ? { max } : {}) };
}

/** Low under 67 % of target; high over the limit. */
export function nutrientStatus(avg: number | null, target?: number, max?: number): NutrientStatus {
  if (avg == null) return null;
  if (max != null && avg > max) return 'high';
  if (target != null && target > 0 && avg / target < 0.67) return 'low';
  return null;
}

/**
 * Average per day of every micro over the counted days, against targets. Rows with no data and no
 * goal are dropped. Sorted by group, then by % of target ascending (biggest gaps first), rows
 * without a % last.
 */
export function nutrientRows(days: NutritionDay[], targets: ResolvedNutritionTargets | null | undefined, today: LocalDate): NutrientRow[] {
  const used = daysForAverages(days, today);
  const n = used.length;
  const rows: NutrientRow[] = [];
  for (const key of MICRO_KEYS) {
    const has = used.some((d) => d.totals[key] != null);
    const avg = n && has ? used.reduce((s, d) => s + (d.totals[key] ?? 0), 0) / n : null;
    const { target, max } = goalFor(key, targets);
    if (avg == null && target == null && max == null) continue;
    const limitOnly = target == null && max != null;
    const base = target ?? max;
    rows.push({
      key,
      label: NUTRIENT_META[key].label,
      unit: NUTRIENT_META[key].unit,
      group: groupOf(key)!,
      avg,
      ...(target != null ? { target } : {}),
      ...(max != null ? { max } : {}),
      limitOnly,
      pct: avg != null && base ? avg / base : null,
      status: nutrientStatus(avg, target, max),
    });
  }
  return sortNutrientRows(rows, 'group');
}

export type NutrientSort = 'group' | 'name' | 'avg' | 'pct';
export function sortNutrientRows(rows: NutrientRow[], by: NutrientSort, dir: 'asc' | 'desc' = 'asc'): NutrientRow[] {
  const s = dir === 'asc' ? 1 : -1;
  const pctKey = (r: NutrientRow) => (r.pct == null ? Infinity : r.limitOnly ? 1 - r.pct + 1 : r.pct); // limits: closer to the limit = more urgent
  const cmp = (a: NutrientRow, b: NutrientRow): number => {
    if (by === 'name') return s * a.label.localeCompare(b.label);
    if (by === 'avg') return s * ((a.avg ?? -1) - (b.avg ?? -1));
    if (by === 'pct') return s * ((a.pct ?? -1) - (b.pct ?? -1));
    const g = NUTRIENT_GROUPS.indexOf(a.group) - NUTRIENT_GROUPS.indexOf(b.group);
    if (g) return g;
    const pa = pctKey(a);
    const pb = pctKey(b);
    return pa === pb ? a.label.localeCompare(b.label) : pa - pb;
  };
  return [...rows].sort(cmp);
}

/** kcal-weighted share (0–100) of calories from foods carrying micronutrient data, over the counted days. */
export function coveragePct(days: NutritionDay[], today: LocalDate): number | null {
  const used = daysForAverages(days, today);
  const kcal = used.reduce((s, d) => s + (d.totals.kcal ?? 0), 0);
  if (!kcal) return null;
  return used.reduce((s, d) => s + (d.totals.kcal ?? 0) * d.microsCoveragePct, 0) / kcal;
}

export function statusCounts(rows: NutrientRow[]): { low: number; high: number } {
  return { low: rows.filter((r) => r.status === 'low').length, high: rows.filter((r) => r.status === 'high').length };
}

// ───────────────────────── one nutrient ─────────────────────────

export interface NutrientDayPoint {
  date: LocalDate;
  value: number | null; // null = nothing logged (gap)
  counted: boolean;
  avg7?: number;
}

/** Daily amounts with a trailing 7-day mean over counted days (gaps stay gaps). */
export function nutrientSeries(days: NutritionDay[], key: NutrientKey, today: LocalDate): NutrientDayPoint[] {
  const sorted = [...days].sort((a, b) => (a.date < b.date ? -1 : 1));
  const out: NutrientDayPoint[] = sorted.map((d) => ({ date: d.date, value: d.entryCount > 0 ? (d.totals[key] ?? 0) : null, counted: dayCounts(d, today) }));
  for (let i = 0; i < out.length; i++) {
    const win = out.slice(Math.max(0, i - 6), i + 1).filter((p) => p.counted && p.value != null && diffDays(p.date, out[i]!.date) < 7);
    if (win.length) out[i]!.avg7 = win.reduce((s, p) => s + p.value!, 0) / win.length;
  }
  return out;
}

export interface FoodSource {
  id: string; // foodId, or the name for quick entries
  foodId?: string;
  name: string;
  brand?: string;
  total: number;
  perDay: number;
  share: number; // 0–1
  entries: number;
}

const entryKey = (e: FoodEntry) => e.foodId ?? `name:${e.name.toLowerCase()}`;

/** Foods that contributed most of `key` over the counted days. */
export function topSources(days: NutritionDay[], key: NutrientKey, today: LocalDate, limit = 8): FoodSource[] {
  const used = daysForAverages(days, today);
  const n = used.length || 1;
  const map = new Map<string, FoodSource>();
  let total = 0;
  for (const d of used)
    for (const m of d.meals)
      for (const e of m.entries) {
        const v = e.nutrients[key];
        if (!v) continue;
        total += v;
        const k = entryKey(e);
        const cur = map.get(k) ?? { id: k, ...(e.foodId ? { foodId: e.foodId } : {}), name: e.name, ...(e.brand ? { brand: e.brand } : {}), total: 0, perDay: 0, share: 0, entries: 0 };
        cur.total += v;
        cur.entries += 1;
        map.set(k, cur);
      }
  return [...map.values()]
    .map((s) => ({ ...s, perDay: s.total / n, share: total ? s.total / total : 0 }))
    .sort((a, b) => b.total - a.total)
    .slice(0, limit);
}

export interface RichFood {
  foodId: string;
  /** A Food rebuilt from the entry's snapshot, ready to log again. */
  food: Food;
  name: string;
  brand?: string;
  /** Amount in one default serving (or 100 g). */
  perServing: number;
  servingLabel: string;
}

/** Foods from the athlete's own history richest in `key` per default serving (one-tap re-log targets). */
export function richFoods(days: NutritionDay[], key: NutrientKey, limit = 5): RichFood[] {
  const map = new Map<string, RichFood>();
  for (const d of days)
    for (const m of d.meals)
      for (const e of m.entries) {
        if (!e.foodId || !e.food || map.has(e.foodId)) continue;
        const per100 = e.food.per100g[key];
        if (!per100) continue;
        const s = e.food.servings[0];
        const grams = e.food.servingOnly ? 100 : (s?.grams ?? 100);
        const food: Food = {
          ...e.food,
          id: e.foodId,
          name: e.name,
          ...(e.brand ? { brand: e.brand } : {}),
          verified: ['usda_foundation', 'usda_sr', 'usda_survey'].includes(e.food.sourceDetail),
        };
        map.set(e.foodId, { foodId: e.foodId, food, name: e.name, ...(e.brand ? { brand: e.brand } : {}), perServing: (per100 * grams) / 100, servingLabel: s?.label ?? '100 g' });
      }
  return [...map.values()].sort((a, b) => b.perServing - a.perServing).slice(0, limit);
}

// ───────────────────────── Today card / calendar ─────────────────────────

/** "1,240 kcal left" / "180 kcal over" / "1,020 kcal eaten" (no target). */
export function caloriesLeftText(s: { kcal: number; remainingKcal?: number; budgetKcal?: number }): { value: string; over: boolean; hasTarget: boolean } {
  if (s.remainingKcal == null || s.budgetKcal == null) return { value: `${fmtKcal(s.kcal)} kcal eaten`, over: false, hasTarget: false };
  if (s.remainingKcal < 0) return { value: `${fmtKcal(-s.remainingKcal)} kcal over`, over: true, hasTarget: true };
  return { value: `${fmtKcal(s.remainingKcal)} kcal left`, over: false, hasTarget: true };
}

/**
 * "1,980 kcal · target 2,100 · P 158 · C 220 · F 70 g"; with an exercise-adjusted budget that differs
 * from the target: "… · target 1,780 + 650 exercise · …" (so the line explains the meter's end).
 */
export function dayIntakeLine(d: { kcal: number; targetKcal?: number; budgetKcal?: number; proteinG: number; carbsG: number; fatG: number }): string {
  const parts = [`${fmtKcal(d.kcal)} kcal`];
  if (d.targetKcal != null) {
    const extra = d.budgetKcal != null ? Math.round(d.budgetKcal - d.targetKcal) : 0;
    parts.push(extra > 0 ? `target ${fmtKcal(d.targetKcal)} + ${fmtKcal(extra)} exercise` : `target ${fmtKcal(d.targetKcal)}`);
  }
  parts.push(`P ${Math.round(d.proteinG)}`, `C ${Math.round(d.carbsG)}`, `F ${Math.round(d.fatG)} g`);
  return parts.join(' · ');
}

/** Average intake over a week's days: counted days only, with the target of the last such day. */
export function weekIntake(days: NutritionTrendDay[], from: LocalDate, to: LocalDate): { avgKcal: number; targetKcal?: number; counted: number; total: number } | null {
  const ds = days.filter((d) => d.date >= from && d.date <= to);
  const c = ds.filter((d) => d.counted);
  if (!c.length) return null;
  const target = [...c].reverse().find((d) => d.targetKcal != null)?.targetKcal;
  return { avgKcal: c.reduce((s, d) => s + d.kcal, 0) / c.length, ...(target != null ? { targetKcal: target } : {}), counted: c.length, total: ds.length };
}
