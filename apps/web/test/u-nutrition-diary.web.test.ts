/**
 * Nutrition diary (web): pure logic in features/nutrition/model.ts — amount parsing, rounding/format
 * rules (UX spec §0.4), serving maths on top of core `portion`, the optimistic day recompute and the
 * hero ring model.
 */
import type { Food, FoodEntry, NutritionDay } from '@cadence/core';
import { describe, expect, it } from 'vitest';
import {
  amountLabel,
  entryAriaLabel,
  convertAmount,
  defaultAmount,
  formatGrams,
  formatKcal,
  formatNutrient,
  formatWater,
  isBarcode,
  macroKcalHint,
  mealForTime,
  parseAmount,
  previewNutrients,
  recomputeDay,
  reportionEntry,
  reviewBannerTitle,
  ringModel,
  sourceLine,
  unitOptions,
  withWater,
} from '../src/features/nutrition/model';

const NNBSP = ' ';
const s = (x: string) => x.replaceAll(NNBSP, ' ');

const yogurt: Food = {
  id: 'usda:1',
  source: 'usda',
  sourceDetail: 'usda_sr',
  verified: true,
  name: 'Greek yogurt',
  per100g: { kcal: 59, proteinG: 10.2, carbsG: 3.6, fatG: 0.4, calciumMg: 110 },
  servings: [
    { label: '1 container', grams: 170 },
    { label: '1 cup', grams: 245 },
  ],
};
const bar: Food = { id: 'food_1', source: 'custom', sourceDetail: 'custom', verified: false, name: 'Bar', per100g: { kcal: 220, proteinG: 20 }, servings: [{ label: '1 bar', grams: 100 }], servingOnly: true };

const entry = (p: Partial<FoodEntry>): FoodEntry => ({
  id: 'fe_1',
  kind: 'food',
  name: 'Greek yogurt',
  quantity: 200,
  unit: 'g',
  grams: 200,
  nutrients: { kcal: 118, proteinG: 20.4, carbsG: 7.2, fatG: 0.8 },
  food: { source: 'usda', sourceDetail: 'usda_sr', per100g: yogurt.per100g, servings: yogurt.servings },
  date: '2026-12-13',
  meal: 'breakfast',
  source: 'manual',
  estimated: false,
  reviewedAt: '2026-12-13T08:00:00Z',
  createdAt: '2026-12-13T08:00:00Z',
  updatedAt: '2026-12-13T08:00:00Z',
  ...p,
});

const day = (entries: FoodEntry[], p: Partial<NutritionDay> = {}): NutritionDay => ({
  date: '2026-12-13',
  meals: (['breakfast', 'lunch', 'dinner', 'snacks'] as const).map((meal) => ({ meal, entries: entries.filter((e) => e.meal === meal), totals: {} })),
  totals: {},
  entryCount: 0,
  unreviewedCount: 0,
  microsCoveragePct: 0,
  macroSplit: null,
  targets: { kcal: 2100, proteinG: 166, waterMl: 2500, exerciseAdjust: 'full', glassMl: 250, micros: {}, warnings: [] },
  exercise: { kcal: 320, countedKcal: 160, activities: [] },
  budgetKcal: 2260,
  remaining: {},
  netKcal: 0,
  water: { totalMl: 500, targetMl: 2500, glassMl: 250, logs: [] },
  complete: null,
  ...p,
});

describe('parseAmount', () => {
  it('reads decimals, commas and fractions', () => {
    expect(parseAmount('200')).toBe(200);
    expect(parseAmount(' 1.5 ')).toBe(1.5);
    expect(parseAmount('1,5')).toBe(1.5);
    expect(parseAmount('1/2')).toBe(0.5);
    expect(parseAmount('1 1/2')).toBe(1.5);
    expect(parseAmount('½')).toBe(0.5);
    expect(parseAmount('2½')).toBe(2.5);
  });
  it('rejects junk, zero and negatives', () => {
    for (const t of ['', 'abc', '0', '-2', '1/0', '1..2']) expect(parseAmount(t)).toBeNull();
  });
});

describe('formatting (spec §0.4)', () => {
  it('rounds kcal and macros the way people think', () => {
    expect(formatKcal(1240.4)).toBe('1,240');
    expect(s(formatGrams(91.6))).toBe('92 g');
  });
  it('gives micros 0–1 decimals by size', () => {
    expect(s(formatNutrient('ironMg', 8.44))).toBe('8.4 mg');
    expect(s(formatNutrient('sodiumMg', 420.3))).toBe('420 mg');
    expect(s(formatNutrient('vitaminDUg', 12))).toBe('12 µg');
    expect(s(formatNutrient('kcal', 1980))).toBe('1,980 kcal');
    expect(formatNutrient('ironMg', undefined)).toBe('—');
  });
  it('shows water in litres or fl oz', () => {
    expect(s(formatWater(1250))).toBe('1.25 L');
    expect(s(formatWater(2500))).toBe('2.5 L');
    expect(s(formatWater(500, true))).toBe('17 fl oz');
  });
  it('labels amounts by unit kind', () => {
    expect(s(amountLabel(200, 'g'))).toBe('200 g');
    expect(amountLabel(1, '1 medium')).toBe('1 medium');
    expect(amountLabel(2, '1 slice')).toBe('2 slice');
    expect(amountLabel(2, 'container')).toBe('2 × container');
    expect(amountLabel(1.5, 'serving')).toBe('1.5 servings');
  });
});

describe('meal by time of day (spec §3.1)', () => {
  it('follows the cut-offs', () => {
    expect(mealForTime(7, 0)).toBe('breakfast');
    expect(mealForTime(10, 29)).toBe('breakfast');
    expect(mealForTime(10, 30)).toBe('lunch');
    expect(mealForTime(15, 0)).toBe('snacks');
    expect(mealForTime(17, 30)).toBe('dinner');
    expect(mealForTime(21, 30)).toBe('snacks');
    expect(mealForTime(23, 0)).toBe('snacks');
  });
});

describe('servings', () => {
  it('lists servings first, then weight units', () => {
    const u = unitOptions(yogurt).map((o) => s(o.label));
    expect(u).toEqual(['1 container (170 g)', '1 cup (245 g)', 'g', 'oz']);
    expect(unitOptions({ ...yogurt, densityGPerMl: 1.03 }).map((o) => o.value)).toContain('ml');
  });
  it('serving-only foods have no weight units', () => {
    expect(unitOptions(bar).map((o) => o.value)).toEqual(['1 bar']);
    expect(previewNutrients(bar, 100, 'g')).toBeNull();
    expect(previewNutrients(bar, 2, '1 bar')?.nutrients.kcal).toBe(440);
  });
  it('defaults to the last-used portion, else the first serving, else 100 g', () => {
    expect(defaultAmount(yogurt)).toEqual({ quantity: 1, unit: '1 container' });
    expect(defaultAmount({ ...yogurt, lastUsed: { quantity: 150, unit: 'g', meal: 'breakfast', date: '2026-12-12' } })).toEqual({ quantity: 150, unit: 'g' });
    expect(defaultAmount({ ...yogurt, servings: [] })).toEqual({ quantity: 100, unit: 'g' });
  });
  it('previews nutrients live', () => {
    const p = previewNutrients(yogurt, 1, '1 container')!;
    expect(p.grams).toBe(170);
    expect(p.nutrients.kcal).toBe(100);
    expect(p.nutrients.proteinG).toBe(17.3);
    expect(previewNutrients(yogurt, null, 'g')).toBeNull();
    expect(previewNutrients(yogurt, 1, 'bowl')).toBeNull();
  });
  it('keeps the amount when replacing a food (find a match)', () => {
    expect(convertAmount({ quantity: 200, unit: 'g', grams: 200 }, yogurt)).toEqual({ quantity: 200, unit: 'g' });
    expect(convertAmount({ quantity: 1, unit: '1 cup', grams: 245 }, yogurt)).toEqual({ quantity: 1, unit: '1 cup' });
    expect(convertAmount({ quantity: 1, unit: '1 bowl', grams: 300 }, yogurt)).toEqual({ quantity: 300, unit: 'g' });
    expect(convertAmount({ quantity: 1, unit: 'serving' }, bar)).toEqual({ quantity: 1, unit: '1 bar' });
  });
});

describe('optimistic day recompute', () => {
  it('re-portions food entries from their snapshot and quick entries linearly', () => {
    const e = reportionEntry(entry({}), 100, 'g');
    expect(e.nutrients.kcal).toBe(59);
    expect(e.grams).toBe(100);
    const q = reportionEntry(entry({ kind: 'quick', food: undefined, quantity: 1, unit: 'serving', nutrients: { kcal: 300, fatG: 10 } }), 1.5, 'serving');
    expect(q.nutrients.kcal).toBe(450);
    expect(q.nutrients.fatG).toBe(15);
  });
  it('recomputes totals, counts, remaining and the macro split', () => {
    const d = recomputeDay(day([]), [entry({}), entry({ id: 'fe_2', meal: 'lunch', source: 'agent', reviewedAt: null, nutrients: { kcal: 600, proteinG: 50, carbsG: 60, fatG: 15 } })]);
    expect(d.entryCount).toBe(2);
    expect(d.unreviewedCount).toBe(1);
    expect(d.totals.kcal).toBe(718);
    expect(d.meals[1]!.totals.kcal).toBe(600);
    expect(d.remaining.kcal).toBe(2260 - 718);
    expect(d.remaining.proteinG).toBe(95.6);
    expect(d.remaining.waterMl).toBe(2000);
    expect(d.macroSplit?.proteinPct).toBeGreaterThan(0);
    expect(d.netKcal).toBe(718 - 320);
  });
  it('drops entries that moved to another day', () => {
    const d = recomputeDay(day([]), [entry({ date: '2026-12-14' })]);
    expect(d.entryCount).toBe(0);
  });
  it('updates water and its remaining', () => {
    const d = withWater(day([]), 1250);
    expect(d.water.totalMl).toBe(1250);
    expect(d.remaining.waterMl).toBe(1250);
  });
});

describe('ring model (spec §2.3)', () => {
  it('shows kcal left against target + counted exercise', () => {
    const r = ringModel({ totals: { kcal: 1020 }, targets: day([]).targets, budgetKcal: 2260, exercise: { kcal: 320, countedKcal: 160, activities: [] } });
    expect(r).toMatchObject({ state: 'under', value: 1240, target: 2100, exercise: 160 });
    expect(r.fraction).toBeCloseTo(1020 / 2260);
  });
  it('switches to kcal over with a second lap', () => {
    const r = ringModel({ totals: { kcal: 2440 }, targets: day([]).targets, budgetKcal: 2260, exercise: { kcal: 320, countedKcal: 160, activities: [] } });
    expect(r).toMatchObject({ state: 'over', value: 180, fraction: 1 });
    expect(r.over).toBeCloseTo(180 / 2260);
  });
  it('shows kcal eaten without a target', () => {
    expect(ringModel({ totals: { kcal: 900 }, targets: null, exercise: { kcal: 0, countedKcal: 0, activities: [] } })).toMatchObject({ state: 'none', value: 900 });
  });
});

describe('copy helpers', () => {
  it('names the agent in the source line and the banner', () => {
    const a = entry({ source: 'agent', sourceName: 'Claude Code', time: '12:41', reviewedAt: null });
    expect(sourceLine(a)).toBe('Logged by Claude Code · 12:41 · not reviewed');
    expect(sourceLine({ ...a, reviewedAt: 'x' })).toBe('Logged by Claude Code · 12:41 · reviewed');
    expect(reviewBannerTitle([a, a], '2026-12-13', '2026-12-13')).toBe('Claude Code logged 2 items today');
    expect(reviewBannerTitle([a, { ...a, sourceName: 'Codex' }], '2026-12-12', '2026-12-13')).toBe('Agents logged 2 items on 12 Dec');
  });
  it('hints when macros disagree with the calories by > 10 %', () => {
    expect(macroKcalHint(350, 10, 40, 15)).toBe(335 > 350 * 0.9 ? null : 335);
    expect(macroKcalHint(500, 10, 40, 15)).toBe(335);
    expect(macroKcalHint(500, null, 40, 15)).toBeNull();
  });
  it('detects pasted barcodes', () => {
    expect(isBarcode('5012345678900')).toBe(true);
    expect(isBarcode('1234')).toBe(false);
    expect(isBarcode('kefir')).toBe(false);
  });
});

describe('entryAriaLabel', () => {
  it('spells units out, singular for one', () => {
    expect(entryAriaLabel(entry({}))).toMatch(/^Greek yogurt, 200\s?grams, 118 calories, Breakfast\.$/u);
    expect(entryAriaLabel(entry({ name: 'Nuts, almonds', quantity: 1, unit: '1 oz (23 whole kernels)', meal: 'snacks', nutrients: { kcal: 162 } }))).toMatch(/1\s?ounce \(23 whole kernels\), 162 calories, Snacks\./u);
  });
});
