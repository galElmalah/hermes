import { describe, expect, it } from 'vitest';
import type { FoodEntry, ResolvedNutritionTargets } from '../../src/domain';
import {
  KCAL_PER_KG,
  budgetKcal,
  defaultPortion,
  kcalFromMacros,
  macroSplit,
  mifflinStJeor,
  nutritionDay,
  nutritionTrend,
  portion,
  resolveTargets,
  roundNutrients,
  scaleNutrients,
  sumNutrients,
  unitGrams,
  withKcal,
  type DayTotals,
} from '../../src/metrics/nutrition';
import { addDays, eachDay } from '../../src/time';

const egg = { per100g: { kcal: 143, proteinG: 12.6, fatG: 9.5, carbsG: 0.7, sodiumMg: 142 }, servings: [{ label: '1 large', grams: 50 }, { label: '1 cup', grams: 243 }] };

describe('nutrients', () => {
  it('scales, sums and rounds, keeping unknown nutrients unknown', () => {
    expect(scaleNutrients({ kcal: 100, proteinG: 10 }, 0.5)).toEqual({ kcal: 50, proteinG: 5 });
    expect(sumNutrients([{ kcal: 100 }, { kcal: 50, fiberG: 2 }])).toEqual({ kcal: 150, fiberG: 2 });
    expect(sumNutrients([])).toEqual({});
    expect(roundNutrients({ kcal: 99.6, proteinG: 1.234, sodiumMg: Number.NaN })).toEqual({ kcal: 100, proteinG: 1.2 });
  });

  it('derives kcal from macros and splits energy by macro', () => {
    expect(kcalFromMacros({ proteinG: 10, carbsG: 20, fatG: 5, alcoholG: 1 })).toBe(40 + 80 + 45 + 7);
    expect(withKcal({ proteinG: 25 })).toEqual({ proteinG: 25, kcal: 100 });
    expect(withKcal({ kcal: 90, proteinG: 25 }).kcal).toBe(90);
    expect(withKcal({ sodiumMg: 5 })).toEqual({ sodiumMg: 5 });
    expect(macroSplit({ proteinG: 25, carbsG: 25, fatG: 0 })).toEqual({ proteinPct: 50, carbsPct: 50, fatPct: 0, alcoholPct: 0 });
    expect(macroSplit({ kcal: 100 })).toBeNull();
  });
});

describe('portions', () => {
  it('resolves units: grams, ounces, serving labels and the default serving', () => {
    expect(unitGrams(egg, 'g')).toBe(1);
    expect(unitGrams(egg, 'oz')).toBeCloseTo(28.35, 2);
    expect(unitGrams(egg, '1 LARGE')).toBe(50);
    expect(unitGrams(egg, 'serving')).toBe(50);
    expect(unitGrams(egg, 'slice')).toBeUndefined();
    expect(unitGrams(egg, 'ml')).toBe(1);
    expect(unitGrams({ servings: [], densityGPerMl: 1.03 }, 'ml')).toBe(1.03);
    expect(defaultPortion(egg)).toEqual({ quantity: 1, unit: '1 large' });
    expect(defaultPortion({ servings: [] })).toEqual({ quantity: 100, unit: 'g' });
  });

  it('computes a portion and names the valid units on a bad one', () => {
    expect(portion(egg, 2, '1 large')).toEqual({ grams: 100, nutrients: { kcal: 143, proteinG: 12.6, fatG: 9.5, carbsG: 0.7, sodiumMg: 142 } });
    expect(portion(egg, 30, 'g').nutrients.kcal).toBe(43);
    expect(() => portion(egg, 1, 'slice')).toThrow(/"g", "oz", "ml", "serving", "1 large", "1 cup"/);
  });

  it('servingOnly foods have no grams and refuse weight units', () => {
    const bowl = { per100g: { kcal: 650 }, servings: [{ label: '1 bowl', grams: 100 }], servingOnly: true };
    expect(portion(bowl, 1.5, 'serving')).toEqual({ nutrients: { kcal: 975 } });
    expect(() => portion(bowl, 100, 'g')).toThrow(/Unknown unit/);
  });

  it('refuses object-prototype names as units instead of returning NaN', () => {
    for (const u of ['toString', 'constructor', '__proto__', 'hasOwnProperty']) {
      expect(unitGrams(egg, u)).toBeUndefined();
      expect(() => portion(egg, 1, u)).toThrow(/Unknown unit/);
    }
  });
});

describe('targets', () => {
  const ctx = { weightKg: 83, sex: 'male' as const, birthYear: 1990, today: '2026-12-13' };

  it('implements Mifflin–St Jeor', () => {
    expect(mifflinStJeor({ weightKg: 83, heightCm: 180, ageYears: 36, sex: 'male' })).toBe(830 + 1125 - 180 + 5);
    expect(mifflinStJeor({ weightKg: 60, heightCm: 165, ageYears: 30, sex: 'female' })).toBeCloseTo(600 + 1031.25 - 150 - 161, 5);
  });

  it('derives kcal from maintenance − deficit and protein from body weight', () => {
    const t = resolveTargets({ mode: 'tdee', heightCm: 180, activityFactor: 1.4, deficitKcal: 500, proteinPerKg: 2, fatG: 70 }, ctx);
    const bmr = mifflinStJeor({ weightKg: 83, heightCm: 180, ageYears: 36, sex: 'male' });
    expect(t.maintenance).toMatchObject({ method: 'mifflin_st_jeor', bmrKcal: Math.round(bmr), tdeeKcal: Math.round(bmr * 1.4), ageYears: 36 });
    expect(t.kcal).toBe(Math.round(bmr * 1.4) - 500);
    expect(t.deficitKcal).toBe(500);
    expect(t.expectedRatePerWeekKg).toBeCloseTo((-t.deficitKcal! * 7) / KCAL_PER_KG, 2);
    expect(t.proteinG).toBe(166);
    expect(t.fatG).toBe(70);
    expect(t.carbsG).toBeUndefined();
  });

  it('keeps the deficit consistent with the weekly rate (no 10-kcal rounding drift)', () => {
    for (const tdee of [2497, 2503, 2611, 3004]) {
      const t = resolveTargets({ mode: 'tdee', tdeeKcal: tdee, ratePerWeekKg: -0.45 }, ctx);
      expect(t.deficitKcal).toBe(495); // 0.45 × 7700 / 7
      expect(t.kcal).toBe(tdee - 495);
      expect(t.expectedRatePerWeekKg).toBe(-0.45);
    }
    const gain = resolveTargets({ mode: 'tdee', tdeeKcal: 2500, ratePerWeekKg: 0.25 }, ctx);
    expect(gain.deficitKcal).toBe(-275);
    expect(gain.expectedRatePerWeekKg).toBe(0.25);
  });

  it('prefers a tdee override, fills macros from percentages and warns', () => {
    const t = resolveTargets({ mode: 'tdee', tdeeKcal: 2600, deficitKcal: 1200, macroPct: { proteinPct: 30, carbsPct: 40, fatPct: 30 } }, ctx);
    expect(t.maintenance).toEqual({ method: 'tdee_override', tdeeKcal: 2600 });
    expect(t.kcal).toBe(1400);
    expect(t.proteinG).toBe(105);
    expect(t.carbsG).toBe(140);
    expect(t.fatG).toBe(47);
    expect(t.warnings.join(' ')).toMatch(/aggressive/);
    expect(t.warnings.join(' ')).toMatch(/very low/);
  });

  it('explains what is missing for a tdee estimate and keeps manual kcal', () => {
    const t = resolveTargets({ mode: 'tdee', kcal: 2000 }, { sex: 'unspecified', today: '2026-12-13' });
    expect(t.kcal).toBe(2000);
    expect(t.maintenance).toBeUndefined();
    expect(t.warnings[0]).toMatch(/a weight, heightCm, birth year/);
    const manual = resolveTargets({ mode: 'manual', kcal: 2100, waterMl: 2500, exerciseAdjust: 'half' }, ctx);
    expect(manual).toMatchObject({ kcal: 2100, waterMl: 2500, exerciseAdjust: 'half', warnings: [] });
  });

  it('uses an observed maintenance or a weekly rate, and merges micro overrides with defaults', () => {
    const t = resolveTargets({ mode: 'tdee', tdeeSource: 'observed', ratePerWeekKg: -0.5, micros: { sodiumMg: { max: 1800 }, vitaminDUg: { target: null } } }, { ...ctx, observedTdeeKcal: 2750 });
    expect(t.maintenance).toEqual({ method: 'observed', tdeeKcal: 2750 });
    expect(t.kcal).toBe(2200); // 2750 − 550
    expect(t.exerciseAdjust).toBe('full');
    expect(t.glassMl).toBe(250);
    expect(t.micros.sodiumMg).toEqual({ max: 1800, custom: true });
    expect(t.micros.vitaminDUg).toEqual({ max: 100, custom: true });
    expect(t.micros.ironMg).toEqual({ target: 18, max: 45, custom: false });
    expect(t.micros.transFatG).toBeUndefined();
    // observed without data falls back to the formula, with a warning
    const f = resolveTargets({ mode: 'tdee', tdeeSource: 'observed', heightCm: 180 }, ctx);
    expect(f.maintenance?.method).toBe('mifflin_st_jeor');
    expect(f.warnings.join(' ')).toMatch(/observed/);
  });

  it('adds the counted share of exercise to the budget', () => {
    const base: ResolvedNutritionTargets = { kcal: 2000, exerciseAdjust: 'none', glassMl: 250, micros: {}, warnings: [] };
    expect(budgetKcal(base, 600)).toBe(2000);
    expect(budgetKcal({ ...base, exerciseAdjust: 'half' }, 600)).toBe(2300);
    expect(budgetKcal({ ...base, exerciseAdjust: 'full' }, 600)).toBe(2600);
    expect(budgetKcal(null, 600)).toBeUndefined();
  });
});

const entry = (p: Partial<FoodEntry> & Pick<FoodEntry, 'id' | 'meal' | 'nutrients'>): FoodEntry => ({
  kind: 'quick',
  name: p.id,
  source: 'manual',
  estimated: false,
  reviewedAt: '2026-12-13T08:00:00Z',
  quantity: 1,
  unit: 'serving',
  date: '2026-12-13',
  createdAt: '2026-12-13T08:00:00Z',
  updatedAt: '2026-12-13T08:00:00Z',
  ...p,
});

describe('nutritionDay', () => {
  it('groups meals, totals, remaining, exercise and water', () => {
    const targets: ResolvedNutritionTargets = { kcal: 2000, proteinG: 160, waterMl: 2500, exerciseAdjust: 'half', glassMl: 300, micros: {}, warnings: [] };
    const d = nutritionDay({
      date: '2026-12-13',
      entries: [
        entry({ id: 'b', meal: 'breakfast', time: '08:30', nutrients: { kcal: 300, proteinG: 20, carbsG: 30, fatG: 10 } }),
        entry({ id: 'a', meal: 'breakfast', time: '07:00', nutrients: { kcal: 200, proteinG: 10 } }),
        entry({ id: 'c', meal: 'dinner', reviewedAt: null, source: 'agent', nutrients: { kcal: 700, proteinG: 50, carbsG: 60, fatG: 25, ironMg: 4, calciumMg: 100, vitaminCMg: 10 } }),
        entry({ id: 'x', meal: 'lunch', date: '2026-12-12', nutrients: { kcal: 999 } }),
      ],
      water: [{ id: 'w1', date: '2026-12-13', ml: 500, createdAt: '2026-12-13T09:00:00Z' }, { id: 'w2', date: '2026-12-13', ml: 250, createdAt: '2026-12-13T10:00:00Z' }],
      activities: [{ id: 'act_1', title: 'Run', sport: 'run', calories: 600 }, { id: 'act_2', title: 'Yoga', sport: 'yoga' }],
      targets,
      complete: true,
    });
    expect(d.unreviewedCount).toBe(1);
    expect(d.microsCoveragePct).toBe(58); // 700 of 1200 kcal
    expect(d.complete).toBe(true);
    expect(d.water.glassMl).toBe(300);
    expect(d.meals.map((m) => m.meal)).toEqual(['breakfast', 'lunch', 'dinner', 'snacks']);
    expect(d.meals[0].entries.map((e) => e.id)).toEqual(['a', 'b']);
    expect(d.meals[0].totals).toEqual({ kcal: 500, proteinG: 30, carbsG: 30, fatG: 10 });
    expect(d.totals.kcal).toBe(1200);
    expect(d.entryCount).toBe(3);
    expect(d.exercise).toEqual({ kcal: 600, countedKcal: 300, activities: [{ id: 'act_1', title: 'Run', sport: 'run', kcal: 600 }] });
    expect(d.budgetKcal).toBe(2300);
    expect(d.remaining).toEqual({ kcal: 1100, proteinG: 80, waterMl: 1750 });
    expect(d.netKcal).toBe(600);
    expect(d.water).toMatchObject({ totalMl: 750, targetMl: 2500 });
    expect(d.macroSplit!.proteinPct + d.macroSplit!.carbsPct + d.macroSplit!.fatPct).toBeGreaterThanOrEqual(99);
  });

  it('works without targets or food', () => {
    const d = nutritionDay({ date: '2026-12-13', entries: [], water: [], activities: [], targets: null });
    expect(d).toMatchObject({ entryCount: 0, unreviewedCount: 0, microsCoveragePct: 0, totals: {}, macroSplit: null, remaining: {}, netKcal: 0, complete: null });
    expect(d.budgetKcal).toBeUndefined();
    expect(d.water.glassMl).toBe(250);
  });
});

describe('nutritionTrend', () => {
  const to = '2026-12-13';
  const from = addDays(to, -27);
  const targets: ResolvedNutritionTargets = { kcal: 2000, proteinG: 150, exerciseAdjust: 'none', glassMl: 250, micros: {}, warnings: [], maintenance: { method: 'tdee_override', tdeeKcal: 2500 } };
  const targetsOn = () => targets;

  it('averages logged days, scores adherence and checks the balance against the scale', () => {
    // 28 days at 2000 kcal (500 under maintenance) with one unlogged day; weight falls 0.5 kg/week.
    // `to` is today and not marked complete, so it is listed but not counted.
    const days: DayTotals[] = eachDay(from, to)
      .filter((d) => d !== addDays(to, -3))
      .map((date, i) => ({ date, entryCount: 3, totals: { kcal: i % 7 === 0 ? 2400 : 2000, proteinG: 150 }, waterMl: 2000, exerciseKcal: 300 }));
    const weights = eachDay(addDays(from, -30), to).map((date, i) => ({ date, weightKg: 86 - i * (0.5 / 7) }));
    const t = nutritionTrend({ from, to, today: to, days, weights, targetsOn });
    expect(t.days).toHaveLength(28);
    expect(t.days.find((d) => d.date === addDays(to, -3))).toMatchObject({ logged: false, kcal: 0 });
    expect(t.adherence).toMatchObject({ totalDays: 28, loggedDays: 27, countedDays: 26, onTargetDays: 22, overBudgetDays: 4, proteinHitDays: 26 });
    expect(t.days.at(-1)).toMatchObject({ logged: true, counted: false, targetKcal: 2000 });
    expect(t.average!.loggedDays).toBe(26);
    expect(t.average!.kcal).toBe(Math.round((22 * 2000 + 4 * 2400) / 26));
    expect(t.last7!.loggedDays).toBe(5);
    expect(t.days.at(-1)!.avg7Kcal).toBeDefined();
    const eb = t.energyBalance;
    expect(eb.maintenanceKcal).toBe(2500);
    expect(eb.avgBalanceKcal).toBe(t.average!.kcal - 2500);
    expect(eb.expectedChangeKg).toBeCloseTo((eb.avgBalanceKcal! * 28) / KCAL_PER_KG, 2);
    expect(eb.actualChangeKg).toBeLessThan(-1.5);
    expect(eb.weightRatePerWeekKg).toBeCloseTo(-0.5, 1);
    // scale says maintenance ≈ intake + 0.5 kg/week × 7700 / 7 ≈ intake + 550
    expect(eb.observedTdeeKcal).toBeGreaterThan(t.average!.kcal + 450);
    expect(eb.observedTdeeKcal).toBeLessThan(t.average!.kcal + 650);
    expect(eb.sufficiency).toMatchObject({ countedDays: 26, minDays: 14, ok: true });
    // the prediction walks the start trend down by ~the balance
    const pred = t.days.at(-1)!.predictedTrendKg!;
    expect(pred).toBeLessThan(t.days[0].trendKg!);
    expect(t.days[0].trendKg! - pred).toBeCloseTo((-eb.avgBalanceKcal! * 27) / KCAL_PER_KG, 0);
  });

  it('honours the complete flag and per-day targets', () => {
    const days: DayTotals[] = [
      { date: addDays(to, -2), entryCount: 2, totals: { kcal: 900 }, waterMl: 0, exerciseKcal: 0, complete: false },
      { date: addDays(to, -1), entryCount: 4, totals: { kcal: 2100 }, waterMl: 0, exerciseKcal: 400 },
      { date: to, entryCount: 4, totals: { kcal: 1900 }, waterMl: 0, exerciseKcal: 0, complete: true },
    ];
    const early = { ...targets, kcal: 2200, exerciseAdjust: 'full' as const };
    const t = nutritionTrend({ from: addDays(to, -2), to, today: to, days, weights: [], targetsOn: (d) => (d < to ? early : targets) });
    expect(t.days.map((d) => d.counted)).toEqual([false, true, true]);
    expect(t.days[1]).toMatchObject({ targetKcal: 2200, budgetKcal: 2600, balanceKcal: 2100 - 2500 - 400 });
    expect(t.days[2]).toMatchObject({ targetKcal: 2000, budgetKcal: 2000, complete: true });
    expect(t.average!.kcal).toBe(2000);
    expect(t.targets!.kcal).toBe(2000);
  });

  it('handles empty ranges and future days', () => {
    const t = nutritionTrend({ from: addDays(to, -2), to: addDays(to, 3), today: to, days: [], weights: [], targetsOn: () => null });
    expect(t.days).toHaveLength(6);
    expect(t.adherence).toMatchObject({ totalDays: 3, loggedDays: 0, loggedPct: 0 });
    expect(t.average).toBeNull();
    expect(t.last7).toBeNull();
    expect(t.energyBalance.notes.join(' ')).toMatch(/Nothing logged/);
    expect(t.energyBalance.sufficiency.ok).toBe(false);
  });

  it('observed maintenance excludes the exercise the budget adds back (no double counting)', () => {
    // 28 days at 2300 kcal with 400 kcal of exercise a day; weight falls 0.5 kg/week (≈ 550 kcal/day deficit).
    const days: DayTotals[] = eachDay(from, to).map((date) => ({ date, entryCount: 3, totals: { kcal: 2300 }, waterMl: 0, exerciseKcal: 400 }));
    const weights = eachDay(addDays(from, -30), to).map((date, i) => ({ date, weightKg: 86 - i * (0.5 / 7) }));
    const observed = (exerciseAdjust: 'full' | 'half' | 'none') => nutritionTrend({ from, to, today: to, days, weights, targetsOn: () => null, exerciseAdjust }).energyBalance.observedTdeeKcal!;
    const none = observed('none');
    expect(none).toBeGreaterThan(2300 + 450);
    expect(none).toBeLessThan(2300 + 650);
    expect(observed('full')).toBe(none - 400);
    expect(observed('half')).toBe(none - 200);
    // with per-day targets the day's exerciseAdjust applies, and the balance uses the same model:
    // observed maintenance as the TDEE gives a mean balance equal to the scale's rate
    const full = observed('full');
    const withTargets = (m: number): ResolvedNutritionTargets => ({ exerciseAdjust: 'full', glassMl: 250, micros: {}, warnings: [], maintenance: { method: 'observed', tdeeKcal: m } });
    const t = nutritionTrend({ from, to, today: to, days, weights, targetsOn: () => withTargets(full) });
    expect(t.energyBalance.observedTdeeKcal).toBe(full);
    expect(t.energyBalance.avgBalanceKcal! * 7 / KCAL_PER_KG).toBeCloseTo(t.energyBalance.weightRatePerWeekKg!, 1);
  });

  it('does not report observed maintenance from sparse logging', () => {
    const days: DayTotals[] = eachDay(from, to).filter((_, i) => i % 3 === 0).map((date) => ({ date, entryCount: 1, totals: { kcal: 1800 }, waterMl: 0, exerciseKcal: 0 }));
    const weights = [{ date: from, weightKg: 84 }, { date: to, weightKg: 83 }];
    const t = nutritionTrend({ from, to, today: to, days, weights, targetsOn });
    expect(t.energyBalance.actualChangeKg).toBeLessThan(0);
    expect(t.energyBalance.observedTdeeKcal).toBeUndefined();
  });
});
