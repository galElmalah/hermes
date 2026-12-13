/** DEMO_MODE food sources: the offline catalog answers search, lookups and barcodes — no network at all. */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { DEMO_FOODS } from '../worker/services/food-catalog';
import { NUTRIENT_KEYS } from '@cadence/core/domain';
import { api, json } from './helpers';

const calls: string[] = [];
beforeAll(() => {
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    calls.push(String(input instanceof Request ? input.url : input));
    throw new Error('no network in demo mode');
  });
});
afterAll(() => {
  vi.unstubAllGlobals();
  expect(calls).toEqual([]);
});

describe('offline demo food catalog', () => {
  it('has ~70 well-formed foods', () => {
    expect(DEMO_FOODS.length).toBeGreaterThanOrEqual(60);
    expect(new Set(DEMO_FOODS.map((f) => f.id)).size).toBe(DEMO_FOODS.length);
    for (const f of DEMO_FOODS) {
      expect(f.id, f.name).toMatch(/^(usda:\d+|off:200\d{10})$/);
      expect(f.servings.length, f.name).toBeGreaterThan(0);
      for (const s of f.servings) expect(s.grams, `${f.name} ${s.label}`).toBeGreaterThan(0);
      for (const k of Object.keys(f.per100g)) expect(NUTRIENT_KEYS, `${f.name} ${k}`).toContain(k);
      // kcal roughly consistent with macros (4/4/9/7)
      const n = f.per100g;
      const fromMacros = 4 * (n.proteinG ?? 0) + 4 * (n.carbsG ?? 0) + 9 * (n.fatG ?? 0) + 7 * (n.alcoholG ?? 0);
      expect(Math.abs(fromMacros - n.kcal!), f.name).toBeLessThan(Math.max(15, n.kcal! * 0.15));
    }
  });

  it('searches, looks up and logs without network', async () => {
    const egg = await json('/nutrition/foods/search?q=eggs');
    expect(egg.results[0]).toMatchObject({ id: 'usda:171287', verified: true });
    expect(egg.results[0].servings[0]).toEqual({ label: '1 large', grams: 50 });
    expect(egg.sources.every((s: any) => s.ok)).toBe(true);
    expect((await json('/nutrition/foods/search?q=whole%20wheat%20toast')).results[0].id).toBe('usda:172688');
    expect((await json('/nutrition/foods/search?q=protein&source=off')).results.map((f: any) => f.id)).toContain('off:2000000000046');
    expect((await json('/nutrition/foods/search?q=chicken&types=generic')).results.every((f: any) => f.source === 'usda')).toBe(true);
    expect((await json('/nutrition/foods/search?q=zzzz')).results).toEqual([]);

    expect(await json('/nutrition/foods/barcode/2000000000015')).toMatchObject({ id: 'off:2000000000015', brand: 'Demo Nutrition', name: 'Whey protein, vanilla' });
    expect((await api('/nutrition/foods/barcode/5012345678900')).status).toBe(404);
    expect((await json('/nutrition/foods/usda:175167')).name).toMatch(/salmon/i);
    expect((await api('/nutrition/foods/usda:1')).status).toBe(404);

    const { entries } = await json('/nutrition/entries', { method: 'POST', body: { entries: [{ date: '2026-12-01', meal: 'lunch', foodId: 'usda:171477', quantity: 150, unit: 'g' }] } });
    expect(entries[0]).toMatchObject({ grams: 150, nutrients: { kcal: 248, proteinG: 46.5 } });
  });
});
