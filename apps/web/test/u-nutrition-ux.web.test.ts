/**
 * Nutrition UX pass (web): the section tab row's active tab, signed weight changes that never read
 * "−0.0", week-over-week distance deltas at the precision on screen, and the shared NumberField's
 * label → input association and neutralised native validation.
 */
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { WeekSummary } from '@cadence/core/domain';
import { activeNutritionTab } from '../src/features/nutrition/layout';
import { formatWeightDelta } from '../src/lib/format';
import type { UnitPrefs } from '../src/lib/units';
import { weekCompare } from '../src/lib/weekCompare';
import { NumberField } from '../src/ui/NumberField';

const NNB = '\u202f';
const METRIC: UnitPrefs = { system: 'metric', swim: 'm' };
const IMPERIAL: UnitPrefs = { system: 'imperial', swim: 'yd' };

describe('activeNutritionTab', () => {
  it('marks exactly one tab: Diary only on the diary', () => {
    expect(activeNutritionTab('/nutrition')).toBe('/nutrition');
    expect(activeNutritionTab('/nutrition/')).toBe('/nutrition');
    expect(activeNutritionTab('/nutrition/day/2026-11-22')).toBe('/nutrition');
    expect(activeNutritionTab('/nutrition/trends')).toBe('/nutrition/trends');
    expect(activeNutritionTab('/nutrition/nutrients/ironMg')).toBe('/nutrition/nutrients');
    expect(activeNutritionTab('/nutrition/weight')).toBe('/nutrition/weight');
    expect(activeNutritionTab('/nutrition/foods/new')).toBe('/nutrition/foods');
    expect(activeNutritionTab('/nutrition/meals/meal_1')).toBe('/nutrition/foods');
    expect(activeNutritionTab('/nutrition/targets')).toBeNull();
  });
});

describe('formatWeightDelta', () => {
  it('signs by the shown value, so tiny changes read ±0.0', () => {
    expect(formatWeightDelta(-0.02, METRIC)).toBe(`±0.0${NNB}kg`);
    expect(formatWeightDelta(0.04, METRIC)).toBe(`±0.0${NNB}kg`);
    expect(formatWeightDelta(0.4, METRIC)).toBe(`+0.4${NNB}kg`);
    expect(formatWeightDelta(-1.26, METRIC)).toBe(`−1.3${NNB}kg`);
    expect(formatWeightDelta(-0.02, IMPERIAL)).toMatch(/^±0\.0/);
    expect(formatWeightDelta(-0.5, IMPERIAL)).toMatch(/^−1\.1/);
  });
});

describe('weekCompare distance precision', () => {
  const base = { isoWeek: '2026-W47', startDate: '2026-11-16', endDate: '2026-11-22', plannedSec: 0, doneSec: 0, plannedLoad: 0, doneLoad: 0, plannedDistanceM: 0, doneDistanceM: 0, isProjected: false } as const;
  it('does not show a finer change than the values it compares', () => {
    const c = weekCompare({ ...base, projectedSec: 32040, projectedLoad: 546, projectedDistanceM: 135300, prevProjectedSec: 23400, prevProjectedLoad: 257, prevProjectedDistanceM: 72000 } as WeekSummary)!;
    expect(c.rows.find((r) => r.key === 'distance')).toMatchObject({ from: '72', to: `135${NNB}km`, delta: `+63${NNB}km` });
  });
  it('keeps a decimal when both sides have one', () => {
    const c = weekCompare({ ...base, projectedSec: 3600, projectedLoad: 50, projectedDistanceM: 34200, prevProjectedSec: 3600, prevProjectedLoad: 50, prevProjectedDistanceM: 30000 } as WeekSummary)!;
    expect(c.rows.find((r) => r.key === 'distance')).toMatchObject({ from: '30', to: `34.2${NNB}km`, delta: `+4.2${NNB}km` });
  });
});

describe('NumberField', () => {
  const html = (props: Partial<Parameters<typeof NumberField>[0]> = {}) => renderToString(createElement(NumberField, { value: 120, onValueChange: () => {}, label: 'Protein', unit: 'g', step: 50, min: 1, ...props }));
  it('points its label at the input, also when the label is visually hidden', () => {
    for (const hideLabel of [false, true]) {
      const out = html({ hideLabel, scrub: false });
      const forId = out.match(/<label[^>]*for="([^"]+)"/)?.[1];
      expect(forId).toBeTruthy();
      expect(out).toMatch(new RegExp(`<input[^>]*id="${forId}"`));
    }
  });
  it('names the steppers after the field', () => {
    const out = html();
    expect(out).toContain('aria-label="Decrease Protein"');
    expect(out).toContain('aria-label="Increase Protein"');
  });
});
