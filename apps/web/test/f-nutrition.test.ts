/**
 * Nutrition API (docs/NUTRITION.md). Outbound food-database calls are stubbed: `fetch` is replaced
 * for the whole file and answers only the USDA / Open Food Facts URLs below — nothing reaches the network.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { addDays } from '@cadence/core/time';
import { mifflinStJeor } from '@cadence/core/metrics';
import { BASE, TEST_PASSPHRASE, anon, api, json, useProductionEnv, workerFetch } from './helpers';

// live USDA / Open Food Facts code paths (stubbed fetch): run with DEMO_MODE=0, not the offline demo catalog
useProductionEnv();
vi.setConfig({ testTimeout: 30_000 });

// ── demo fixtures (shapes as returned by FoodData Central and Open Food Facts) ──
const EGG_SEARCH = {
  fdcId: 171287,
  description: 'Egg, whole, raw, fresh',
  dataType: 'SR Legacy',
  foodNutrients: [
    { nutrientNumber: '208', unitName: 'KCAL', value: 143 },
    { nutrientNumber: '203', unitName: 'G', value: 12.6 },
    { nutrientNumber: '204', unitName: 'G', value: 9.51 },
    { nutrientNumber: '205', unitName: 'G', value: 0.72 },
    { nutrientNumber: '307', unitName: 'MG', value: 142 },
    { nutrientNumber: '324', unitName: 'IU', value: 82 },
  ],
  foodMeasures: [{ disseminationText: '1 large', gramWeight: 50, rank: 1 }, { disseminationText: '1 cup', gramWeight: 243, rank: 2 }],
};
const EGG_DETAIL = {
  fdcId: 171287,
  description: 'Egg, whole, raw, fresh',
  dataType: 'SR Legacy',
  foodNutrients: [
    { nutrient: { number: '208', unitName: 'kcal' }, amount: 143 },
    { nutrient: { number: '203', unitName: 'g' }, amount: 12.6 },
    { nutrient: { number: '204', unitName: 'g' }, amount: 9.51 },
    { nutrient: { number: '205', unitName: 'g' }, amount: 0.72 },
    { nutrient: { number: '307', unitName: 'mg' }, amount: 142 },
    { nutrient: { number: '301', unitName: 'mg' }, amount: 56 },
    { nutrient: { number: '303', unitName: 'mg' }, amount: 1.75 },
    { nutrient: { number: '418', unitName: 'µg' }, amount: 0.89 },
  ],
  foodPortions: [
    { amount: 1, modifier: 'large', gramWeight: 50, measureUnit: { name: 'undetermined' } },
    { amount: 1, modifier: 'medium', gramWeight: 44, measureUnit: { name: 'undetermined' } },
  ],
};
const BRANDED_EGGS = {
  fdcId: 2000001,
  description: 'LARGE BROWN EGGS',
  dataType: 'Branded',
  brandOwner: 'Demo Farms',
  gtinUpc: '000111222333',
  servingSize: 50,
  servingSizeUnit: 'g',
  householdServingFullText: '1 egg',
  foodNutrients: [{ nutrientNumber: '208', unitName: 'KCAL', value: 140 }],
};
const BREAD_DETAIL = {
  fdcId: 172688,
  description: 'Bread, whole-wheat, commercially prepared',
  dataType: 'SR Legacy',
  foodNutrients: [
    { nutrient: { number: '208', unitName: 'kcal' }, amount: 252 },
    { nutrient: { number: '203', unitName: 'g' }, amount: 12.45 },
    { nutrient: { number: '205', unitName: 'g' }, amount: 42.71 },
    { nutrient: { number: '204', unitName: 'g' }, amount: 3.5 },
    { nutrient: { number: '291', unitName: 'g' }, amount: 6 },
  ],
  foodPortions: [{ amount: 1, modifier: 'slice', gramWeight: 32, measureUnit: { name: 'undetermined' } }],
};
const OAT_BAR = {
  code: '5000000000017',
  product_name: 'Demo oat bar',
  brands: 'Demo Co, Other',
  nutriments: { 'energy-kcal_100g': 420, proteins_100g: 8, carbohydrates_100g: 60, fat_100g: 15, salt_100g: 0.5, 'vitamin-c_100g': 0.01 },
  serving_size: '1 bar (40 g)',
  serving_quantity: 40,
};

const net = { usdaDown: false, offDown: false, calls: [] as string[] };

async function fakeFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
  net.calls.push(url.href);
  const ok = (body: unknown) => Response.json(body);
  if (url.hostname === 'api.nal.usda.gov') {
    if (net.usdaDown) throw new TypeError('network down');
    if (url.pathname === '/fdc/v1/foods/search') {
      const q = JSON.parse(String(init?.body ?? '{}')) as { query: string; dataType: string[] };
      if (q.query === 'egg') return ok({ totalPages: 2, foods: [BRANDED_EGGS, EGG_SEARCH].filter((f) => q.dataType.includes(f.dataType)) });
      if (q.query === 'bread') return ok({ totalPages: 1, foods: [{ ...BREAD_DETAIL, foodNutrients: [{ nutrientNumber: '208', unitName: 'KCAL', value: 252 }] }] });
      return ok({ totalPages: 0, foods: [] });
    }
    if (url.pathname === '/fdc/v1/food/171287') return ok(EGG_DETAIL);
    if (url.pathname === '/fdc/v1/food/172688') return ok(BREAD_DETAIL);
    return new Response('{}', { status: 404 });
  }
  if (url.hostname === 'world.openfoodfacts.org') {
    if (net.offDown) return new Response('down', { status: 503 });
    if (url.pathname === `/api/v2/product/${OAT_BAR.code}.json`) return ok({ status: 1, product: OAT_BAR });
    if (url.pathname.startsWith('/api/v2/product/')) return ok({ status: 0, status_verbose: 'product not found' });
    if (url.pathname === '/cgi/search.pl') return ok({ count: url.searchParams.get('search_terms') === 'oat bar' ? 1 : 0, products: url.searchParams.get('search_terms') === 'oat bar' ? [OAT_BAR] : [] });
  }
  throw new Error(`unexpected outbound fetch in a test: ${url.href}`);
}

let today = '';
let tomorrow = '';
let agentToken = '';

const agentApi = (path: string, init: { method?: string; body?: unknown } = {}) =>
  workerFetch(`${BASE}/api${path}`, {
    method: init.method ?? 'GET',
    headers: { authorization: `Bearer ${agentToken}`, 'content-type': 'application/json' },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });

beforeAll(() => {
  vi.stubGlobal('fetch', fakeFetch);
});
afterAll(() => {
  vi.unstubAllGlobals();
});

describe('nutrition targets', () => {
  it('derives kcal from maintenance − rate and protein from body weight; merges patches; keeps history', async () => {
    await json('/settings', { method: 'PATCH', body: { sex: 'male', birthYear: 1990 } });
    const empty = await json('/nutrition/targets');
    expect(empty).toMatchObject({ input: null, resolved: null, history: [] });
    today = empty.date;
    tomorrow = addDays(today, 1);
    await json(`/weight/${today}`, { method: 'PUT', body: { weightKg: 83 } });

    const t = await json('/nutrition/targets', { method: 'PUT', body: { mode: 'tdee', heightCm: 180, activityFactor: 1.4, ratePerWeekKg: -0.5, proteinPerKg: 2, waterMl: 2500, exerciseAdjust: 'half' } });
    const age = Number(today.slice(0, 4)) - 1990;
    const tdee = Math.round(mifflinStJeor({ weightKg: 83, heightCm: 180, ageYears: age, sex: 'male' }) * 1.4);
    expect(t.effectiveFrom).toBe(today);
    expect(t.resolved).toMatchObject({ kcal: tdee - 550, deficitKcal: 550, proteinG: 166, waterMl: 2500, exerciseAdjust: 'half', glassMl: 250 });
    expect(t.resolved.maintenance).toMatchObject({ method: 'mifflin_st_jeor', tdeeKcal: tdee, weightKg: 83, ageYears: age });
    expect(t.resolved.expectedRatePerWeekKg).toBeCloseTo(-0.5, 1);
    expect(t.resolved.micros.sodiumMg).toEqual({ max: 2300, custom: false });

    const p = await json('/nutrition/targets', { method: 'PATCH', body: { fatG: 70, waterMl: null, micros: { sodiumMg: { max: 2000 } } } });
    expect(p.input).toMatchObject({ mode: 'tdee', fatG: 70, heightCm: 180 });
    expect(p.input.waterMl).toBeUndefined();
    expect(p.resolved.micros.sodiumMg).toEqual({ max: 2000, custom: true });
    await json('/nutrition/targets', { method: 'PATCH', body: { waterMl: 2500 } });

    // a future set doesn't change today's targets
    await json('/nutrition/targets', { method: 'PUT', body: { mode: 'manual', kcal: 2400, effectiveFrom: addDays(today, 30) } });
    const now = await json('/nutrition/targets');
    expect(now.input.mode).toBe('tdee');
    expect(now.history.map((h: any) => h.effectiveFrom)).toEqual([today, addDays(today, 30)]);
    expect((await json(`/nutrition/targets?date=${addDays(today, 31)}`)).resolved.kcal).toBe(2400);
    await json(`/nutrition/targets?effectiveFrom=${addDays(today, 30)}`, { method: 'DELETE' });
    expect((await api('/nutrition/targets?effectiveFrom=2001-01-01', { method: 'DELETE' })).status).toBe(404);
    expect((await api('/nutrition/targets', { method: 'PATCH', body: { kcal: 50 } })).status).toBe(400);
  });
});

describe('food search', () => {
  it('searches USDA (lab data first) and Open Food Facts, with the shared key by default', async () => {
    const r = await json('/nutrition/foods/search?q=egg');
    expect(r.sources).toEqual([
      { source: 'local', ok: true, count: 0 },
      { source: 'usda', ok: true, count: 2 },
      { source: 'off', ok: true, count: 0 },
    ]);
    expect(r.hasMore).toBe(true);
    const [egg, branded] = r.results;
    expect(egg).toMatchObject({ id: 'usda:171287', name: 'Egg, whole, raw, fresh', source: 'usda', sourceDetail: 'usda_sr', verified: true, per100g: { kcal: 143, proteinG: 12.6, sodiumMg: 142, vitaminDUg: 2.05 } });
    expect(egg.servings[0]).toEqual({ label: '1 large', grams: 50 });
    expect(branded).toMatchObject({ id: 'usda:2000001', name: 'Large brown eggs', brand: 'Demo Farms', verified: false, barcode: '000111222333', servings: [{ label: '1 egg (50 g)', grams: 50 }] });
    expect(net.calls.some((u) => u.includes('api_key=DEMO_KEY'))).toBe(true);

    const generic = await json('/nutrition/foods/search?q=egg&types=generic');
    expect(generic.results.map((f: any) => f.id)).toEqual(['usda:171287']);
    expect(generic.sources.map((s: any) => s.source)).toEqual(['local', 'usda']);

    const off = await json('/nutrition/foods/search?q=oat%20bar&source=off');
    expect(off.results[0]).toMatchObject({ id: 'off:5000000000017', name: 'Demo oat bar', brand: 'Demo Co', source: 'off', per100g: { kcal: 420, sodiumMg: 200, vitaminCMg: 10 } });
  });

  it('degrades gracefully when a source is down', async () => {
    net.offDown = true;
    const r = await json('/nutrition/foods/search?q=bread');
    expect(r.results[0].id).toBe('usda:172688');
    expect(r.sources.find((s: any) => s.source === 'off')).toEqual({ source: 'off', ok: false, count: 0, error: 'unavailable' });
    net.usdaDown = true;
    const none = await json('/nutrition/foods/search?q=bread');
    expect(none.results).toEqual([]);
    expect(none.sources.find((s: any) => s.source === 'usda')).toMatchObject({ ok: false, error: 'unavailable' });
    net.offDown = false;
    net.usdaDown = false;
    expect((await api('/nutrition/foods/search?q=')).status).toBe(400);
  });
});

describe('diary', () => {
  let eggEntry = '';
  let breadEntry = '';
  let quickEntry = '';

  it('logs several items at once (foods resolved, cached and snapshotted) and summarises the day', async () => {
    const res = await api('/nutrition/entries', {
      method: 'POST',
      body: {
        entries: [
          { date: today, meal: 'breakfast', time: '07:30', foodId: 'usda:171287', quantity: 2, unit: '1 large' },
          { date: today, meal: 'breakfast', time: '07:30', foodId: 'usda:172688', unit: '1 slice' },
          { date: today, meal: 'snacks', quick: { name: 'Coffee with milk', nutrients: { proteinG: 2, carbsG: 3, fatG: 2 } } },
        ],
      },
    });
    expect(res.status).toBe(201);
    const { entries } = await res.json<any>();
    [eggEntry, breadEntry, quickEntry] = entries.map((e: any) => e.id);
    expect(entries[0]).toMatchObject({ kind: 'food', foodId: 'usda:171287', quantity: 2, unit: '1 large', grams: 100, nutrients: { kcal: 143, proteinG: 12.6, calciumMg: 56 }, source: 'manual', estimated: false });
    expect(entries[0].reviewedAt).toBeTruthy();
    expect(entries[0].food).toMatchObject({ source: 'usda', sourceDetail: 'usda_sr', servings: [{ label: '1 large', grams: 50 }, { label: '1 medium', grams: 44 }] });
    expect(entries[1]).toMatchObject({ quantity: 1, unit: '1 slice', grams: 32, nutrients: { kcal: 81, fiberG: 1.9 } });
    expect(entries[2]).toMatchObject({ kind: 'quick', name: 'Coffee with milk', unit: 'serving', nutrients: { kcal: 38 }, source: 'quick_add' });

    const day = await json(`/nutrition/day/${today}`);
    expect(day.totals.kcal).toBe(143 + 81 + 38);
    expect(day.meals.map((m: any) => m.entries.length)).toEqual([2, 0, 0, 1]);
    expect(day.unreviewedCount).toBe(0);
    expect(day.budgetKcal).toBe(day.targets.kcal); // no activities today
    expect(day.remaining.kcal).toBe(day.budgetKcal - 262);
    expect(day.remaining.proteinG).toBeCloseTo(166 - day.totals.proteinG, 1);
    expect(day.microsCoveragePct).toBe(55); // the eggs (143 of 262 kcal) carry calcium, iron, sodium, B12
    expect(day.macroSplit.proteinPct).toBeGreaterThan(20);
    expect(day.complete).toBeNull();

    // the foods are cached: they resolve while the network is down
    net.usdaDown = true;
    expect((await json('/nutrition/foods/usda:171287')).name).toBe('Egg, whole, raw, fresh');
    const missing = await api('/nutrition/foods/usda:999');
    expect(missing.status).toBe(502);
    expect((await missing.json<any>()).error.code).toBe('upstream_unavailable');
    net.usdaDown = false;
    expect((await api('/nutrition/foods/usda:999')).status).toBe(404);
  });

  it('rejects bad items', async () => {
    const bad = (entry: unknown) => api('/nutrition/entries', { method: 'POST', body: { entries: [entry] } });
    expect((await bad({ date: today, meal: 'lunch', foodId: 'usda:171287', quick: { nutrients: { kcal: 1 } } })).status).toBe(400);
    expect((await bad({ date: today, meal: 'lunch', foodId: 'nope' })).status).toBe(400);
    const unit = await bad({ date: today, meal: 'lunch', foodId: 'usda:171287', unit: 'slice' });
    expect(unit.status).toBe(400);
    expect((await unit.json<any>()).error.message).toMatch(/"1 large", "1 medium"/);
    expect((await bad({ date: today, meal: 'lunch', quick: { nutrients: { sodiumMg: 5 } } })).status).toBe(400);
  });

  it('edits entries: quantity/unit re-portion from the snapshot, quick nutrients, notes', async () => {
    expect(await json(`/nutrition/entries/${eggEntry}`, { method: 'PATCH', body: { quantity: 3 } })).toMatchObject({ grams: 150, nutrients: { kcal: 215 } });
    expect(await json(`/nutrition/entries/${eggEntry}`, { method: 'PATCH', body: { quantity: 60, unit: 'g' } })).toMatchObject({ grams: 60, unit: 'g', nutrients: { kcal: 86 } });
    expect((await api(`/nutrition/entries/${eggEntry}`, { method: 'PATCH', body: { unit: 'slice' } })).status).toBe(400);
    expect((await api(`/nutrition/entries/${eggEntry}`, { method: 'PATCH', body: { nutrients: { kcal: 1 } } })).status).toBe(400);
    expect(await json(`/nutrition/entries/${quickEntry}`, { method: 'PATCH', body: { nutrients: { kcal: 50 }, name: 'Latte', note: 'oat milk', time: '10:00' } })).toMatchObject({ name: 'Latte', nutrients: { kcal: 50 }, note: 'oat milk', time: '10:00' });
    const cleared = await json(`/nutrition/entries/${quickEntry}`, { method: 'PATCH', body: { note: null, time: null, quantity: 2 } });
    expect(cleared.note).toBeUndefined();
    expect(cleared.nutrients.kcal).toBe(100);
    // new quick nutrients with a new quantity are the totals for that quantity (not scaled again)
    const both = await json(`/nutrition/entries/${quickEntry}`, { method: 'PATCH', body: { nutrients: { kcal: 300 }, quantity: 3 } });
    expect(both).toMatchObject({ quantity: 3, nutrients: { kcal: 300 } });
    expect((await json(`/nutrition/entries/${quickEntry}`, { method: 'PATCH', body: { quantity: 1 } })).nutrients.kcal).toBe(100);
    await json(`/nutrition/entries/${quickEntry}`, { method: 'PATCH', body: { quantity: 2 } });
    // object-prototype names are not units
    expect((await api(`/nutrition/entries/${eggEntry}`, { method: 'PATCH', body: { unit: 'constructor' } })).status).toBe(400);
    expect((await api('/nutrition/entries/fe_missing', { method: 'PATCH', body: { quantity: 1 } })).status).toBe(404);
  });

  it('moves, copies (a whole day), deletes and restores entries', async () => {
    const moved = await json('/nutrition/entries/move', { method: 'POST', body: { ids: [breadEntry], to: { meal: 'lunch' } } });
    expect(moved.entries[0]).toMatchObject({ id: breadEntry, meal: 'lunch', date: today });
    expect(moved.previous).toEqual([{ id: breadEntry, date: today, meal: 'breakfast' }]);

    const copied = await api('/nutrition/entries/copy', { method: 'POST', body: { from: { date: today }, to: { date: tomorrow } } });
    expect(copied.status).toBe(201);
    const copies = (await copied.json<any>()).entries;
    expect(copies).toHaveLength(3);
    expect(copies.every((e: any) => e.source === 'copy' && e.date === tomorrow && e.id !== eggEntry)).toBe(true);
    expect(copies.map((e: any) => e.meal).sort()).toEqual(['breakfast', 'lunch', 'snacks']);

    const lunchOnly = await json('/nutrition/entries/copy', { method: 'POST', body: { from: { date: today, meal: 'lunch' }, to: { date: tomorrow, meal: 'dinner' } } });
    expect(lunchOnly.entries.map((e: any) => e.meal)).toEqual(['dinner']);

    const deleted = await json('/nutrition/entries/delete', { method: 'POST', body: { from: { date: tomorrow } } });
    expect(deleted.deleted).toHaveLength(4);
    expect((await json(`/nutrition/day/${tomorrow}`)).entryCount).toBe(0);
    await json('/nutrition/entries/restore', { method: 'POST', body: { entries: deleted.deleted } });
    expect((await json(`/nutrition/day/${tomorrow}`)).entryCount).toBe(4);
    await json('/nutrition/entries/delete', { method: 'POST', body: { from: { date: tomorrow } } });
    expect((await api('/nutrition/entries/delete', { method: 'POST', body: { ids: ['fe_nope'] } })).status).toBe(404);
    expect((await api('/nutrition/entries/move', { method: 'POST', body: { ids: [breadEntry], to: {} } })).status).toBe(400);

    const single = await json(`/nutrition/entries/${quickEntry}`, { method: 'DELETE' });
    expect(single.deleted[0].id).toBe(quickEntry);
    await json('/nutrition/entries/restore', { method: 'POST', body: { entries: single.deleted } });
  });

  it('marks agent-logged entries unreviewed until the athlete reviews or edits them', async () => {
    const res = await anon('/auth/devices', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ passphrase: TEST_PASSPHRASE, name: 'Demo agent', platform: 'agent' }) });
    agentToken = (await res.json<{ token: string }>()).token;
    const logged = await agentApi('/nutrition/entries', {
      method: 'POST',
      body: { entries: [{ date: today, meal: 'dinner', quick: { name: 'Pasta with pesto', nutrients: { kcal: 750 } }, estimated: true, description: 'a big bowl of pasta' }, { date: today, meal: 'dinner', foodId: 'usda:172688', source: 'barcode' }] },
    });
    expect(logged.status).toBe(201);
    const [pasta, bread] = (await logged.json<any>()).entries;
    expect(pasta).toMatchObject({ source: 'agent', sourceName: 'Demo agent', estimated: true, description: 'a big bowl of pasta', reviewedAt: null });
    expect(bread).toMatchObject({ source: 'agent', reviewedAt: null });
    expect((await json(`/nutrition/day/${today}`)).unreviewedCount).toBe(2);

    // an agent edit keeps it unreviewed; an app edit is the review
    expect((await (await agentApi(`/nutrition/entries/${pasta.id}`, { method: 'PATCH', body: { note: 'with parmesan' } })).json<any>()).reviewedAt).toBeNull();
    expect((await json(`/nutrition/entries/${pasta.id}`, { method: 'PATCH', body: { quantity: 1 } })).reviewedAt).toBeTruthy();

    expect(await json('/nutrition/entries/review', { method: 'POST', body: { date: today } })).toEqual({ changed: 1, reviewed: true });
    expect((await json(`/nutrition/day/${today}`)).unreviewedCount).toBe(0);
    await json('/nutrition/entries/review', { method: 'POST', body: { ids: [bread.id], reviewed: false } });
    expect((await json(`/nutrition/day/${today}`)).unreviewedCount).toBe(1);
    expect((await json(`/nutrition/entries/${bread.id}`, { method: 'PATCH', body: { reviewed: true } })).reviewedAt).toBeTruthy();
    await json(`/nutrition/entries/${bread.id}`, { method: 'DELETE' });
  });
});

describe('foods', () => {
  it('creates, finds by barcode, edits and deletes custom foods (diary entries survive)', async () => {
    const bar = await json('/nutrition/foods', { method: 'POST', body: { name: 'Demo protein bar', brand: 'Demo', barcode: '4000000000001', nutrients: { kcal: 200, proteinG: 20 }, serving: { label: '1 bar', grams: 50 } } });
    expect(bar).toMatchObject({ source: 'custom', sourceDetail: 'custom', verified: false, per100g: { kcal: 400, proteinG: 40 }, servings: [{ label: '1 bar', grams: 50 }] });
    expect(bar.id).toMatch(/^food_/);
    const calls = net.calls.length;
    expect((await json('/nutrition/foods/barcode/4000000000001')).id).toBe(bar.id);
    expect(net.calls.length).toBe(calls);

    const bowl = await json('/nutrition/foods', { method: 'POST', body: { name: 'Restaurant bowl', nutrients: { kcal: 650, proteinG: 30 } } });
    expect(bowl).toMatchObject({ servingOnly: true, per100g: { kcal: 650 }, servings: [{ label: '1 serving', grams: 100 }] });
    const [e] = (await json('/nutrition/entries', { method: 'POST', body: { entries: [{ date: today, meal: 'lunch', foodId: bowl.id, quantity: 1.5, unit: 'serving' }] } })).entries;
    expect(e.nutrients.kcal).toBe(975);
    expect(e.grams).toBeUndefined();
    expect((await api('/nutrition/entries', { method: 'POST', body: { entries: [{ date: today, meal: 'lunch', foodId: bowl.id, quantity: 100, unit: 'g' }] } })).status).toBe(400);

    const edited = await json(`/nutrition/foods/${bar.id}`, { method: 'PATCH', body: { name: 'Demo protein bar XL', nutrients: { kcal: 240, proteinG: 24 } } });
    expect(edited).toMatchObject({ name: 'Demo protein bar XL', brand: 'Demo', barcode: '4000000000001', per100g: { kcal: 480 }, servings: [{ label: '1 bar', grams: 50 }] });
    // null clears brand / barcode; omitted keeps them
    const cleared = await json(`/nutrition/foods/${bar.id}`, { method: 'PATCH', body: { brand: null, barcode: null } });
    expect(cleared.brand).toBeUndefined();
    expect(cleared.barcode).toBeUndefined();
    expect(cleared).toMatchObject({ name: 'Demo protein bar XL', per100g: { kcal: 480 } });
    expect((await api('/nutrition/foods/barcode/4000000000001')).status).toBe(404);
    const back = await json(`/nutrition/foods/${bar.id}`, { method: 'PATCH', body: { brand: 'Demo' } });
    expect(back).toMatchObject({ brand: 'Demo' });
    expect(back.barcode).toBeUndefined();
    expect((await api('/nutrition/foods', { method: 'POST', body: { name: 'x', brand: null, nutrients: { kcal: 1 } } })).status).toBe(400);
    expect((await json('/nutrition/foods?q=protein')).foods.map((f: any) => f.id)).toEqual([bar.id]);
    expect((await json('/nutrition/foods/search?q=protein%20bar&source=local')).results[0].id).toBe(bar.id);
    expect((await api('/nutrition/foods/usda:171287', { method: 'PATCH', body: { name: 'x' } })).status).toBe(400);
    expect((await api('/nutrition/foods', { method: 'POST', body: { name: 'Nothing', nutrients: {} } })).status).toBe(400);

    await json(`/nutrition/foods/${bowl.id}`, { method: 'DELETE' });
    expect((await api(`/nutrition/foods/${bowl.id}`)).status).toBe(404);
    const day = await json(`/nutrition/day/${today}`);
    expect(day.meals[1].entries.some((x: any) => x.foodId === bowl.id)).toBe(true);
    // a deleted food still appears in recents, rebuilt from the entry snapshot
    const recent = await json('/nutrition/foods/recent');
    expect(recent.recent.find((f: any) => f.id === bowl.id)).toMatchObject({ name: 'Restaurant bowl', lastUsed: { quantity: 1.5, unit: 'serving', meal: 'lunch', date: today } });
    await json(`/nutrition/entries/${e.id}`, { method: 'DELETE' });
  });

  it('looks up barcodes on Open Food Facts, caches them, and tells unknown from unavailable', async () => {
    const bar = await json(`/nutrition/foods/barcode/${OAT_BAR.code}`);
    expect(bar).toMatchObject({ id: `off:${OAT_BAR.code}`, sourceDetail: 'off', barcode: OAT_BAR.code, per100g: { kcal: 420, sodiumMg: 200 }, servings: [{ label: '1 bar (40 g)', grams: 40 }] });
    const calls = net.calls.length;
    expect((await json(`/nutrition/foods/barcode/${OAT_BAR.code}`)).id).toBe(bar.id);
    expect(net.calls.length).toBe(calls);
    expect((await api('/nutrition/foods/barcode/99999999')).status).toBe(404);
    net.usdaDown = true;
    net.offDown = true;
    const down = await api('/nutrition/foods/barcode/98989898');
    expect(down.status).toBe(502);
    net.offDown = false;
    // OFF says "unknown" but USDA failed: inconclusive → 502 (try again), not 404
    const half = await api('/nutrition/foods/barcode/97979797');
    expect(half.status).toBe(502);
    expect((await half.json<any>()).error.code).toBe('upstream_unavailable');
    net.usdaDown = false;
    // USDA answers, OFF failed: also inconclusive
    net.offDown = true;
    expect((await api('/nutrition/foods/barcode/96969696')).status).toBe(502);
    net.offDown = false;
    expect((await api('/nutrition/foods/barcode/12ab')).status).toBe(400);
  });

  it('lists recent and frequent foods with the last portion', async () => {
    const r = await json('/nutrition/foods/recent');
    expect(r.recent.map((f: any) => f.id)).toContain('usda:171287');
    expect(r.frequent.map((f: any) => f.id)).toEqual(expect.arrayContaining(['usda:171287', 'usda:172688']));
    expect(r.recent.find((f: any) => f.id === 'usda:171287').lastUsed).toMatchObject({ quantity: 60, unit: 'g', meal: 'breakfast' });
  });
});

describe('saved meals', () => {
  it('saves meals from items or entries and logs them (items, scaled portions, single entry)', async () => {
    const res = await api('/nutrition/meals', { method: 'POST', body: { name: 'Eggs on toast', defaultMeal: 'breakfast', items: [{ foodId: 'usda:171287', quantity: 2, unit: '1 large' }, { foodId: 'usda:172688', unit: '1 slice' }] } });
    expect(res.status).toBe(201);
    const meal = await res.json<any>();
    expect(meal).toMatchObject({ name: 'Eggs on toast', yields: 1, totals: { kcal: 224 }, perPortion: { kcal: 224 } });
    expect(meal.id).toMatch(/^meal_/);

    const logged = await json(`/nutrition/meals/${meal.id}/log`, { method: 'POST', body: { date: tomorrow, portions: 2 } });
    expect(logged.entries.map((e: any) => [e.meal, e.quantity, e.nutrients.kcal, e.source, e.savedMealId])).toEqual([
      ['breakfast', 4, 286, 'meal', meal.id],
      ['breakfast', 2, 161, 'meal', meal.id],
    ]);
    const single = await json(`/nutrition/meals/${meal.id}/log`, { method: 'POST', body: { date: tomorrow, meal: 'dinner', asSingleEntry: true } });
    expect(single.entries).toHaveLength(1);
    expect(single.entries[0]).toMatchObject({ kind: 'quick', name: 'Eggs on toast', meal: 'dinner', nutrients: { kcal: 224 } });

    const recipe = await json('/nutrition/meals/from-entries', { method: 'POST', body: { from: { date: tomorrow, meal: 'breakfast' }, name: 'Family eggs', yields: 4 } });
    expect(recipe).toMatchObject({ defaultMeal: 'breakfast', yields: 4, totals: { kcal: 447 } });
    const quarter = await json(`/nutrition/meals/${recipe.id}/log`, { method: 'POST', body: { date: tomorrow, meal: 'snacks' } });
    expect(quarter.entries.map((e: any) => e.quantity)).toEqual([1, 0.5]);

    const patched = await json(`/nutrition/meals/${meal.id}`, { method: 'PATCH', body: { name: 'Eggs & toast', defaultMeal: null, items: [{ quick: { name: 'Toast', nutrients: { kcal: 80 } } }] } });
    expect(patched).toMatchObject({ name: 'Eggs & toast', totals: { kcal: 80 } });
    expect(patched.defaultMeal).toBeUndefined();
    expect((await api(`/nutrition/meals/${meal.id}/log`, { method: 'POST', body: { date: tomorrow } })).status).toBe(400);
    expect((await json('/nutrition/meals')).meals.map((m: any) => m.name)).toEqual(['Eggs & toast', 'Family eggs']);
    await json(`/nutrition/meals/${recipe.id}`, { method: 'DELETE' });
    expect((await api(`/nutrition/meals/${recipe.id}`)).status).toBe(404);
  });
});

describe('water, completeness and summaries', () => {
  it('logs water by ml or glasses, sets a total and deletes logs', async () => {
    const g = await json('/nutrition/water', { method: 'POST', body: { date: today, glasses: 2 } });
    expect(g.log.ml).toBe(500);
    const ml = await json('/nutrition/water', { method: 'POST', body: { date: today, ml: 330, time: '12:00' } });
    expect(ml.day).toMatchObject({ totalMl: 830, targetMl: 2500, glassMl: 250 });
    expect((await json(`/nutrition/water/${today}`)).logs).toHaveLength(2);
    const set = await json(`/nutrition/water/${today}`, { method: 'PUT', body: { totalMl: 1500 } });
    expect(set).toMatchObject({ totalMl: 1500 });
    expect(set.logs).toHaveLength(1);
    const del = await json(`/nutrition/water/${set.logs[0].id}`, { method: 'DELETE' });
    expect(del.day.totalMl).toBe(0);
    await json('/nutrition/water', { method: 'POST', body: { date: today, ml: 2000 } });
    expect((await api('/nutrition/water', { method: 'POST', body: { date: today } })).status).toBe(400);
  });

  it('marks days complete and summarises a range, the snapshot and Today', async () => {
    expect((await json(`/nutrition/day/${today}/complete`, { method: 'PUT', body: { complete: true } })).complete).toBe(true);
    const diary = await json(`/nutrition/diary?from=${today}&to=${tomorrow}`);
    expect(diary.days.map((d: any) => d.date)).toEqual([today, tomorrow]);
    expect(diary.days[0].water.totalMl).toBe(2000);
    expect((await api(`/nutrition/diary?from=${today}&to=${addDays(today, 40)}`)).status).toBe(400);

    const trend = await json('/nutrition/trend');
    expect(trend.days).toHaveLength(28);
    const last = trend.days.at(-1);
    expect(last).toMatchObject({ date: today, logged: true, complete: true, counted: true, waterMl: 2000 });
    expect(last.targetKcal).toBe(trend.targets.kcal);
    expect(last.balanceKcal).toBe(last.kcal - trend.targets.maintenance.tdeeKcal);
    expect(trend.adherence).toMatchObject({ totalDays: 28, loggedDays: 1, countedDays: 1 });
    expect(trend.average.kcal).toBe(last.kcal);
    expect(trend.energyBalance.sufficiency.ok).toBe(false);
    expect((await api(`/nutrition/trend?from=${addDays(today, -400)}&to=${today}`)).status).toBe(400);

    const snap = await json('/nutrition/snapshot');
    expect(snap).toMatchObject({ date: today, kcal: last.kcal, waterMl: 2000, targetWaterMl: 2500, weightTrendKg: 83 });
    expect(snap.remainingKcal).toBe(snap.budgetKcal - snap.kcal);
    expect((await json('/today')).nutrition).toMatchObject({ date: today, kcal: last.kcal });

    await json(`/nutrition/day/${today}/complete`, { method: 'PUT', body: { complete: null } });
    expect((await json('/nutrition/trend')).days.at(-1).counted).toBe(false); // today, not marked complete
  });
});
