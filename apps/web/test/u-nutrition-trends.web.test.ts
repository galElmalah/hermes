/**
 * Nutrition analytics (web): weekly buckets, the energy-balance verdict, micronutrient rows vs
 * targets (low / high / limit-only), coverage, top sources, foods to re-log, the per-nutrient
 * series, range chunking and the Today / calendar copy helpers.
 */
import { describe, expect, it } from 'vitest';
import type { FoodEntry, NutritionDay, NutritionTrendDay, ResolvedNutritionTargets } from '@cadence/core/domain';
import {
  balanceVerdict,
  caloriesLeftText,
  chunkRange,
  coveragePct,
  dayIntakeLine,
  fmtKcalAxis,
  weightAxis,
  fmtKcal,
  fmtKcalSigned,
  goalFor,
  nutrientRangeDays,
  nutrientRows,
  nutrientSeries,
  proteinPerKgLine,
  rangeDays,
  richFoods,
  sortNutrientRows,
  statusCounts,
  topSources,
  weekIntake,
  weeklyBuckets,
} from '../src/features/nutrition/trends/logic';

const tday = (p: Partial<NutritionTrendDay> & { date: string }): NutritionTrendDay => ({
  logged: true,
  complete: null,
  counted: true,
  entryCount: 3,
  kcal: 2000,
  proteinG: 150,
  carbsG: 200,
  fatG: 60,
  fiberG: 25,
  sugarG: 40,
  sodiumMg: 2000,
  waterMl: 0,
  exerciseKcal: 0,
  netKcal: 2000,
  ...p,
});

const entry = (p: Partial<FoodEntry> & { name: string; nutrients: FoodEntry['nutrients'] }): FoodEntry => ({
  kind: 'food',
  quantity: 1,
  unit: 'serving',
  id: `fe_${p.name}`,
  date: '2026-12-10',
  meal: 'lunch',
  source: 'manual',
  estimated: false,
  reviewedAt: '2026-12-10T12:00:00Z',
  createdAt: '2026-12-10T12:00:00Z',
  updatedAt: '2026-12-10T12:00:00Z',
  ...p,
});

const nday = (date: string, entries: FoodEntry[], opts: Partial<NutritionDay> = {}): NutritionDay => {
  const totals: Record<string, number> = {};
  for (const e of entries) for (const [k, v] of Object.entries(e.nutrients)) totals[k] = (totals[k] ?? 0) + (v as number);
  return {
    date,
    meals: [
      { meal: 'breakfast', entries: [], totals: {} },
      { meal: 'lunch', entries, totals },
      { meal: 'dinner', entries: [], totals: {} },
      { meal: 'snacks', entries: [], totals: {} },
    ],
    totals,
    entryCount: entries.length,
    unreviewedCount: 0,
    microsCoveragePct: 100,
    macroSplit: null,
    targets: null,
    exercise: { kcal: 0, countedKcal: 0, activities: [] },
    remaining: {},
    netKcal: totals.kcal ?? 0,
    water: { totalMl: 0, glassMl: 250, logs: [] },
    complete: null,
    ...opts,
  };
};

const targets = (micros: ResolvedNutritionTargets['micros'], extra: Partial<ResolvedNutritionTargets> = {}): ResolvedNutritionTargets => ({ exerciseAdjust: 'full', glassMl: 250, micros, warnings: [], ...extra });

describe('formatting and ranges', () => {
  it('formats kcal with separators and a real minus', () => {
    expect(fmtKcal(1240.4)).toBe('1,240');
    expect(fmtKcal(-620)).toBe('−620');
    expect(fmtKcalSigned(160)).toBe('+160');
    expect(fmtKcalSigned(-620)).toBe('−620');
    expect(fmtKcal(undefined)).toBe('—');
  });
  it('maps ranges with fallbacks', () => {
    expect(rangeDays('3m')).toEqual({ range: '3m', days: 90 });
    expect(rangeDays('all')).toEqual({ range: '6w', days: 42 });
    expect(nutrientRangeDays(undefined)).toEqual({ range: '7d', days: 7 });
    expect(nutrientRangeDays('1d').days).toBe(1);
  });
  it('chunks a range for the 31-day diary endpoint', () => {
    const c = chunkRange('2026-09-15', '2026-12-13', 31);
    expect(c).toHaveLength(3);
    expect(c[0]).toEqual({ from: '2026-09-15', to: '2026-10-15' });
    expect(c.at(-1)!.to).toBe('2026-12-13');
    expect(chunkRange('2026-12-13', '2026-12-13')).toEqual([{ from: '2026-12-13', to: '2026-12-13' }]);
  });
});

describe('weeklyBuckets', () => {
  it('averages counted days per week and computes the macro energy share', () => {
    const days = [
      tday({ date: '2026-11-30', kcal: 1800, balanceKcal: -600 }), // Mon
      tday({ date: '2026-12-01', kcal: 2200, balanceKcal: -200 }),
      tday({ date: '2026-12-02', kcal: 500, counted: false }), // half-logged: left out
      tday({ date: '2026-12-07', logged: false, counted: false, kcal: 0, entryCount: 0 }),
    ];
    const w = weeklyBuckets(days, 'monday');
    expect(w.map((x) => x.start)).toEqual(['2026-11-30', '2026-12-07']);
    expect(w[0]!.days).toBe(2);
    expect(w[0]!.kcal).toBe(2000);
    expect(w[0]!.balanceKcal).toBe(-400);
    const p = w[0]!.pct!;
    expect(p.protein + p.carbs + p.fat).toBeCloseTo(1);
    expect(p.protein).toBeCloseTo(600 / (600 + 800 + 540));
    expect(w[1]!.days).toBe(0);
    expect(w[1]!.pct).toBeNull();
    expect(w[1]!.balanceKcal).toBeUndefined();
  });
  it('respects a Sunday week start', () => {
    expect(weeklyBuckets([tday({ date: '2026-12-06' })], 'sunday')[0]!.start).toBe('2026-12-06');
  });
});

describe('weightAxis', () => {
  it('contains every value with headroom, with a few round gridlines inside', () => {
    const a = weightAxis([72.0, 72.4, 72.9, 65.7, 68.1]);
    expect(a.lo).toBeLessThan(65.7);
    expect(a.hi).toBeGreaterThan(72.9);
    expect(a.hi - a.lo).toBeLessThan(12); // tight, not blown out to the next coarse step
    expect(a.ticks.length).toBeGreaterThanOrEqual(2);
    expect(a.ticks.length).toBeLessThanOrEqual(4);
    for (const t of a.ticks) expect(t >= a.lo && t <= a.hi).toBe(true);
  });
  it('keeps a flat trend from filling the panel', () => {
    const a = weightAxis([72.4, 72.41, 72.45]);
    expect(a.hi - a.lo).toBeGreaterThanOrEqual(1);
    expect(a.lo).toBeLessThan(72.4);
    expect(a.hi).toBeGreaterThan(72.45);
  });
  it('works in display units and without data', () => {
    const lb = (kg: number) => kg / 0.45359237;
    const a = weightAxis([72, 73], lb);
    expect(a.lo).toBeLessThan(lb(72));
    expect(a.hi).toBeGreaterThan(lb(73));
    expect(weightAxis([])).toEqual({ lo: 0, hi: 1, ticks: [0, 1] });
    expect(weightAxis([72.4, 72.41]).ticks.length).toBeGreaterThanOrEqual(2);
  });
  it('formats the kcal balance axis', () => {
    expect(fmtKcalAxis(-2000)).toBe('−2,000');
    expect(fmtKcalAxis(500)).toBe('+500');
    expect(fmtKcalAxis(0)).toBe('0');
  });
});

describe('balanceVerdict', () => {
  it('classifies the scale against the prediction', () => {
    expect(balanceVerdict(-2, -1.8)).toBe('as_predicted');
    expect(balanceVerdict(-2, -0.8)).toBe('slower');
    expect(balanceVerdict(-2, -3)).toBe('faster');
    expect(balanceVerdict(-2, 0.3)).toBe('not_losing');
    expect(balanceVerdict(-6.6, 0.4)).toBe('not_losing');
    expect(balanceVerdict(-2, 0)).toBe('not_losing');
    expect(balanceVerdict(1, 2)).toBe('gaining_faster');
    expect(balanceVerdict(1.5, -0.5)).toBe('not_gaining');
    expect(balanceVerdict(0.1, -0.1)).toBe('gaining_as_predicted');
    expect(balanceVerdict(undefined, -1)).toBeNull();
  });
  it('writes the protein per kg line', () => {
    expect(proteinPerKgLine(152, 160, 80)).toBe('Protein averaged 1.9 g/kg this week (target 2.0).');
    expect(proteinPerKgLine(152, undefined, 80)).toBe('Protein averaged 1.9 g/kg this week.');
    expect(proteinPerKgLine(152, 160, undefined)).toBeNull();
  });
});

describe('micronutrient rows', () => {
  const today = '2026-12-13';
  const days = [
    nday('2026-12-10', [entry({ name: 'Spinach', foodId: 'usda:1', nutrients: { kcal: 100, ironMg: 4, vitaminDUg: 2, sodiumMg: 3000 } })]),
    nday('2026-12-11', [entry({ name: 'Steak', foodId: 'usda:2', date: '2026-12-11', nutrients: { kcal: 600, ironMg: 2, sodiumMg: 2000 } })]),
    // today, in progress: excluded while complete days exist
    nday('2026-12-13', [entry({ name: 'Salt', nutrients: { kcal: 0, sodiumMg: 9000 } })]),
    nday('2026-12-12', []),
  ];
  const t = targets({ ironMg: { target: 8, max: 45, custom: true }, vitaminDUg: { target: 20, max: 100, custom: false }, sodiumMg: { max: 2300, custom: false } });

  it('averages complete days and flags low / high', () => {
    const rows = nutrientRows(days, t, today);
    const iron = rows.find((r) => r.key === 'ironMg')!;
    expect(iron.avg).toBe(3);
    expect(iron.pct).toBeCloseTo(3 / 8);
    expect(iron.status).toBe('low');
    const sodium = rows.find((r) => r.key === 'sodiumMg')!;
    expect(sodium.avg).toBe(2500);
    expect(sodium.limitOnly).toBe(true);
    expect(sodium.status).toBe('high');
    const d = rows.find((r) => r.key === 'vitaminDUg')!;
    expect(d.avg).toBe(1); // missing on one day counts as 0 once any day had it
    expect(statusCounts(rows)).toEqual({ low: 2, high: 1 });
  });
  it('groups vitamins → minerals → other, biggest gaps first', () => {
    const rows = nutrientRows(days, t, today);
    const groups = rows.map((r) => r.group);
    expect(groups.indexOf('Minerals')).toBeGreaterThan(groups.lastIndexOf('Vitamins'));
    const minerals = rows.filter((r) => r.group === 'Minerals' && r.pct != null && !r.limitOnly);
    for (let i = 1; i < minerals.length; i++) expect(minerals[i]!.pct!).toBeGreaterThanOrEqual(minerals[i - 1]!.pct!);
    expect(sortNutrientRows(rows, 'name').map((r) => r.label)).toEqual([...rows.map((r) => r.label)].sort((a, b) => a.localeCompare(b)));
  });
  it('drops rows with neither data nor a goal and falls back to Daily Values without targets', () => {
    const rows = nutrientRows(days, null, today);
    expect(rows.find((r) => r.key === 'ironMg')!.target).toBe(18);
    expect(rows.find((r) => r.key === 'monoFatG')).toBeUndefined();
  });
  it('reads fiber / sodium goals from the macro-level targets', () => {
    expect(goalFor('fiberG', targets({}, { fiberG: 32 }))).toEqual({ target: 32 });
    expect(goalFor('sodiumMg', targets({ sodiumMg: { max: 2300, custom: false } }, { sodiumMg: 2000 }))).toEqual({ max: 2000 });
  });
  it('uses a lone logged day when nothing is complete (1-day range on today)', () => {
    const rows = nutrientRows([days[2]!], t, today);
    expect(rows.find((r) => r.key === 'sodiumMg')!.avg).toBe(9000);
  });
  it('weights coverage by calories', () => {
    const a = nday('2026-12-10', [entry({ name: 'A', nutrients: { kcal: 300 } })], { microsCoveragePct: 100 });
    const b = nday('2026-12-11', [entry({ name: 'B', nutrients: { kcal: 900 } })], { microsCoveragePct: 0 });
    expect(coveragePct([a, b], today)).toBe(25);
    expect(coveragePct([], today)).toBeNull();
  });
});

describe('one nutrient', () => {
  const today = '2026-12-13';
  const snap = (per100: number, grams: number) => ({ source: 'usda' as const, sourceDetail: 'usda_sr' as const, per100g: { ironMg: per100 }, servings: [{ label: '1 cup', grams }] });
  const days = [
    nday('2026-12-09', [entry({ name: 'Spinach', foodId: 'usda:1', nutrients: { ironMg: 6 }, food: snap(2.7, 30) }), entry({ name: 'Lentils', foodId: 'usda:3', nutrients: { ironMg: 2 }, food: snap(3.3, 198) })]),
    nday('2026-12-10', [entry({ name: 'Spinach', foodId: 'usda:1', nutrients: { ironMg: 4 }, food: snap(2.7, 30) })]),
    nday('2026-12-11', []),
    nday('2026-12-12', [entry({ name: 'Oats', nutrients: { ironMg: 4 } })], { complete: false }),
  ];
  it('builds a series with gaps and a 7-day average over counted days', () => {
    const s = nutrientSeries(days, 'ironMg', today);
    expect(s.map((p) => p.value)).toEqual([8, 4, null, 4]);
    expect(s[1]!.avg7).toBe(6);
    expect(s[3]!.counted).toBe(false);
    expect(s[3]!.avg7).toBe(6); // the incomplete day is left out
  });
  it('ranks top sources by total with per-day and share', () => {
    const src = topSources(days, 'ironMg', today);
    expect(src[0]).toMatchObject({ name: 'Spinach', total: 10, perDay: 5, entries: 2 });
    expect(src[0]!.share).toBeCloseTo(10 / 12);
    expect(src.find((x) => x.name === 'Oats')).toBeUndefined(); // incomplete day
  });
  it('lists rich foods per default serving, rebuilt as loggable foods', () => {
    const r = richFoods(days, 'ironMg');
    expect(r.map((x) => x.name)).toEqual(['Lentils', 'Spinach']);
    expect(r[0]!.perServing).toBeCloseTo(6.534);
    expect(r[0]!.food).toMatchObject({ id: 'usda:3', name: 'Lentils', verified: true, servings: [{ label: '1 cup', grams: 198 }] });
  });
});

describe('Today card and calendar copy', () => {
  it('says how much is left, over, or eaten without a target', () => {
    expect(caloriesLeftText({ kcal: 860, remainingKcal: 1240, budgetKcal: 2100 })).toEqual({ value: '1,240 kcal left', over: false, hasTarget: true });
    expect(caloriesLeftText({ kcal: 2280, remainingKcal: -180, budgetKcal: 2100 })).toEqual({ value: '180 kcal over', over: true, hasTarget: true });
    expect(caloriesLeftText({ kcal: 1020 })).toEqual({ value: '1,020 kcal eaten', over: false, hasTarget: false });
  });
  it('writes the day intake line', () => {
    expect(dayIntakeLine({ kcal: 1980, targetKcal: 2100, proteinG: 158.4, carbsG: 220, fatG: 70 })).toBe('1,980 kcal · target 2,100 · P 158 · C 220 · F 70 g');
    expect(dayIntakeLine({ kcal: 900, proteinG: 50, carbsG: 100, fatG: 30 })).toBe('900 kcal · P 50 · C 100 · F 30 g');
    // an exercise-adjusted budget explains where the meter ends
    expect(dayIntakeLine({ kcal: 2365, targetKcal: 1780, budgetKcal: 2430, proteinG: 151, carbsG: 261, fatG: 80 })).toBe('2,365 kcal · target 1,780 + 650 exercise · P 151 · C 261 · F 80 g');
    expect(dayIntakeLine({ kcal: 1500, targetKcal: 1780, budgetKcal: 1780, proteinG: 1, carbsG: 1, fatG: 1 })).toBe('1,500 kcal · target 1,780 · P 1 · C 1 · F 1 g');
  });
  it('averages a week over counted days', () => {
    const days = [tday({ date: '2026-12-07', kcal: 1900, targetKcal: 2100 }), tday({ date: '2026-12-08', kcal: 2100, targetKcal: 2000 }), tday({ date: '2026-12-09', counted: false, kcal: 300 })];
    expect(weekIntake(days, '2026-12-07', '2026-12-13')).toEqual({ avgKcal: 2000, targetKcal: 2000, counted: 2, total: 3 });
    expect(weekIntake(days, '2026-12-14', '2026-12-20')).toBeNull();
  });
});

describe('weightAxis labelled ends', () => {
  const cases: number[][] = [
    [72.0, 72.4, 72.9, 65.7, 68.1],
    [72.4, 72.41, 72.45],
    [80.2, 81.9, 83.3],
    [58.05, 58.6],
    [101, 112, 95.5],
  ];
  it.each(cases)('starts and ends on a tick, with 3–4 ticks: %s', (...vals) => {
    const a = weightAxis(vals);
    expect(a.ticks[0]).toBe(a.lo);
    expect(a.ticks[a.ticks.length - 1]).toBe(a.hi);
    expect(a.ticks.length).toBeGreaterThanOrEqual(3);
    expect(a.ticks.length).toBeLessThanOrEqual(4);
    expect(a.lo).toBeLessThan(Math.min(...vals));
    expect(a.hi).toBeGreaterThan(Math.max(...vals));
  });
});
