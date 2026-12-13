/** MCP nutrition tools (docs/NUTRITION.md → MCP). Food-database calls are stubbed; nothing reaches the network. */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { addDays } from '@cadence/core/time';
import { BASE, TEST_PASSPHRASE, anon, useProductionEnv, workerFetch } from './helpers';

// live USDA / Open Food Facts code paths (stubbed fetch): run with DEMO_MODE=0, not the offline demo catalog
useProductionEnv();
vi.setConfig({ testTimeout: 60_000 });

let token = '';
let nextId = 1;

async function rpc(method: string, params: Record<string, unknown> = {}) {
  const res = await workerFetch(`${BASE}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${token}`, 'mcp-protocol-version': '2025-11-25' },
    body: JSON.stringify({ jsonrpc: '2.0', id: nextId++, method, params }),
  });
  expect(res.status).toBe(200);
  const text = await res.text();
  if ((res.headers.get('content-type') ?? '').includes('text/event-stream')) {
    const data = text.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).filter(Boolean);
    return JSON.parse(data.at(-1)!);
  }
  return JSON.parse(text);
}

async function call(name: string, args: Record<string, unknown> = {}) {
  const m = await rpc('tools/call', { name, arguments: args });
  expect(m.error, JSON.stringify(m.error)).toBeUndefined();
  const r = m.result as { content: { text: string }[]; isError?: boolean };
  return { isError: !!r.isError, text: r.content[0]?.text ?? '' };
}

async function ok(name: string, args: Record<string, unknown> = {}): Promise<any> {
  const r = await call(name, args);
  expect(r.isError, `${name}: ${r.text}`).toBe(false);
  return JSON.parse(r.text);
}

const EGG = {
  fdcId: 171287,
  description: 'Egg, whole, raw, fresh',
  dataType: 'SR Legacy',
  foodNutrients: [
    { nutrient: { number: '208', unitName: 'kcal' }, amount: 143 },
    { nutrient: { number: '203', unitName: 'g' }, amount: 12.6 },
    { nutrient: { number: '204', unitName: 'g' }, amount: 9.51 },
    { nutrient: { number: '205', unitName: 'g' }, amount: 0.72 },
  ],
  foodPortions: [{ amount: 1, modifier: 'large', gramWeight: 50, measureUnit: { name: 'undetermined' } }],
};
const BREAD = {
  fdcId: 172688,
  description: 'Bread, whole-wheat, commercially prepared',
  dataType: 'SR Legacy',
  foodNutrients: [
    { nutrient: { number: '208', unitName: 'kcal' }, amount: 252 },
    { nutrient: { number: '203', unitName: 'g' }, amount: 12.45 },
    { nutrient: { number: '205', unitName: 'g' }, amount: 42.71 },
    { nutrient: { number: '204', unitName: 'g' }, amount: 3.5 },
  ],
  foodPortions: [{ amount: 1, modifier: 'slice', gramWeight: 32, measureUnit: { name: 'undetermined' } }],
};

async function fakeFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
  if (url.hostname === 'api.nal.usda.gov') {
    if (url.pathname === '/fdc/v1/foods/search') {
      const q = JSON.parse(String(init?.body ?? '{}')).query as string;
      const food = q.includes('egg') ? EGG : q.includes('bread') ? BREAD : null;
      return Response.json({ totalPages: 1, foods: food ? [food] : [] });
    }
    if (url.pathname === '/fdc/v1/food/171287') return Response.json(EGG);
    if (url.pathname === '/fdc/v1/food/172688') return Response.json(BREAD);
    return new Response('{}', { status: 404 });
  }
  if (url.hostname === 'world.openfoodfacts.org') return Response.json(url.pathname.startsWith('/api') ? { status: 0 } : { count: 0, products: [] });
  throw new Error(`unexpected outbound fetch in a test: ${url.href}`);
}

beforeAll(async () => {
  vi.stubGlobal('fetch', fakeFetch);
  await anon('/auth/setup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ passphrase: TEST_PASSPHRASE }) });
  const res = await anon('/auth/devices', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ passphrase: TEST_PASSPHRASE, name: 'Demo coach', platform: 'agent' }) });
  token = (await res.json<{ token: string }>()).token;
});
afterAll(() => vi.unstubAllGlobals());

describe('MCP nutrition tools', () => {
  let today = '';

  it('lists every nutrition tool and explains the logging workflow', async () => {
    const init = await rpc('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'vitest', version: '1' } });
    expect(init.result.instructions).toContain('log_food');
    const names = (await rpc('tools/list')).result.tools.map((t: { name: string }) => t.name);
    for (const n of [
      'search_foods', 'lookup_barcode', 'get_food', 'get_recent_foods', 'list_custom_foods', 'create_custom_food', 'update_custom_food', 'delete_custom_food',
      'log_food', 'update_food_entry', 'delete_food_entries', 'restore_food_entries', 'move_food_entries', 'copy_food_entries', 'review_food_entries',
      'get_nutrition_day', 'get_nutrition_trend', 'set_nutrition_day_complete', 'get_nutrition_targets', 'set_nutrition_targets', 'clear_nutrition_targets',
      'list_meals', 'create_meal', 'update_meal', 'delete_meal', 'log_meal', 'log_water', 'delete_water_log',
    ]) expect(names).toContain(n);
  });

  it('sets targets with a weekly rate and shows them in the athlete context', async () => {
    await workerFetch(`${BASE}/api/settings`, { method: 'PATCH', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ sex: 'male', birthYear: 1990 }) });
    const ctx0 = await ok('get_athlete_context');
    today = ctx0.today;
    await ok('log_weight', { date: today, weightKg: 83 });
    const t = await ok('set_nutrition_targets', { mode: 'tdee', heightCm: 180, ratePerWeekKg: -0.5, proteinPerKg: 2, waterMl: 2500 });
    expect(t.resolved).toMatchObject({ proteinG: 166, exerciseAdjust: 'full', expectedRatePerWeekKg: -0.5 });
    expect(t.resolved.maintenance.method).toBe('mifflin_st_jeor');
    const merged = await ok('set_nutrition_targets', { exerciseAdjust: 'half', waterMl: null });
    expect(merged.input).toMatchObject({ mode: 'tdee', heightCm: 180, exerciseAdjust: 'half' });
    expect(merged.input.waterMl).toBeUndefined();
    expect((await ok('get_nutrition_targets')).resolved.kcal).toBe(t.resolved.kcal);
  });

  it('logs "2 eggs and a slice of toast" by searching then logging in one call', async () => {
    const eggs = await ok('search_foods', { query: 'egg', types: 'generic' });
    expect(eggs.results[0]).toMatchObject({ id: 'usda:171287', verified: true, servings: ['1 large = 50 g'], perServing: { serving: '1 large', kcal: 72 } });
    const bread = await ok('search_foods', { query: 'whole wheat bread' });
    const r = await ok('log_food', {
      meal: 'breakfast',
      items: [
        { foodId: eggs.results[0].id, quantity: 2, unit: '1 large', description: '2 eggs' },
        { foodId: bread.results[0].id, quantity: 1, unit: '1 slice', estimated: true, description: 'a slice of toast' },
      ],
    });
    expect(r.logged.map((e: any) => [e.name, e.kcal, e.grams, e.source, e.reviewed])).toEqual([
      ['Egg, whole, raw, fresh', 143, 100, 'agent', false],
      ['Bread, whole-wheat, commercially prepared', 81, 32, 'agent', false],
    ]);
    expect(r.logged[1]).toMatchObject({ estimated: true, description: 'a slice of toast', sourceName: 'Demo coach' });
    expect(r.day).toMatchObject({ date: today, eaten: { kcal: 224 }, unreviewedCount: 2 });
    expect(r.day.remaining.kcal).toBe(r.day.budgetKcal - 224);

    const quick = await ok('log_food', { date: today, meal: 'lunch', items: [{ quick: { name: 'Burrito bowl', nutrients: { kcal: 700, proteinG: 40 } }, estimated: true }] });
    expect(quick.logged[0]).toMatchObject({ name: 'Burrito bowl', kcal: 700 });
    const bad = await call('log_food', { meal: 'lunch', items: [{ foodId: 'usda:171287', quick: { nutrients: { kcal: 1 } } }] });
    expect(bad.isError).toBe(true);
    const badUnit = await call('log_food', { meal: 'lunch', items: [{ foodId: 'usda:171287', unit: 'slice' }] });
    expect(badUnit.isError).toBe(true);
    expect(badUnit.text).toMatch(/1 large/);
  });

  it('reads the day, edits, moves, copies, deletes/restores and reviews entries', async () => {
    const day = await ok('get_nutrition_day', { micros: true });
    expect(day.meals.map((m: any) => m.meal)).toEqual(['breakfast', 'lunch']);
    expect(day.micros).toBeDefined();
    const egg = day.meals[0].entries.find((e: any) => e.name.startsWith('Egg'));
    const toast = day.meals[0].entries.find((e: any) => e.name.startsWith('Bread'));

    expect((await ok('update_food_entry', { id: egg.id, quantity: 3 })).updated).toMatchObject({ quantity: 3, kcal: 215, reviewed: false });
    expect((await call('update_food_entry', { id: egg.id })).isError).toBe(true);
    expect((await ok('move_food_entries', { ids: [toast.id], toMeal: 'snacks' })).previous[0]).toMatchObject({ meal: 'breakfast' });
    const copied = await ok('copy_food_entries', { from: { date: today, meal: 'breakfast' }, toDate: addDays(today, 1) });
    expect(copied.copied).toHaveLength(1);
    const del = await ok('delete_food_entries', { from: { date: addDays(today, 1) } });
    expect(del.deleted).toHaveLength(1);
    expect((await ok('restore_food_entries', { entries: del.restore })).restored).toHaveLength(1);
    await ok('delete_food_entries', { ids: [del.deleted[0].id] });

    expect(await ok('review_food_entries', { date: today })).toMatchObject({ changed: 3 });
    expect((await ok('get_nutrition_day')).unreviewedCount).toBeUndefined();
  });

  it('manages custom foods, saved meals, water, completeness and the trend', async () => {
    const food = await ok('create_custom_food', { name: 'Demo skyr', nutrients: { kcal: 90, proteinG: 15 }, serving: { label: '1 cup', grams: 150 } });
    expect(food).toMatchObject({ source: 'custom', per100g: { kcal: 60, proteinG: 10 }, units: ['g', 'oz', 'ml', 'serving', '1 cup'] });
    expect((await ok('update_custom_food', { id: food.id, name: 'Demo skyr plain', brand: 'Demo dairy', barcode: '4000000000099' })).name).toBe('Demo skyr plain');
    const unbranded = await ok('update_custom_food', { id: food.id, brand: null, barcode: null });
    expect(unbranded.name).toBe('Demo skyr plain');
    expect(unbranded.brand).toBeUndefined();
    expect(unbranded.barcode).toBeUndefined();
    expect((await ok('list_custom_foods', { query: 'skyr' })).foods).toHaveLength(1);
    expect((await ok('get_food', { id: 'usda:171287' })).units).toContain('1 large');

    const meal = await ok('create_meal', { name: 'Skyr snack', defaultMeal: 'snacks', items: [{ foodId: food.id, unit: '1 cup' }] });
    expect(meal.total.kcal).toBe(90);
    const fromDay = await ok('create_meal', { name: 'My breakfast', fromDay: { date: today, meal: 'breakfast' } });
    expect(fromDay.items).toHaveLength(1);
    const logged = await ok('log_meal', { id: meal.id, portions: 2 });
    expect(logged.logged[0]).toMatchObject({ meal: 'snacks', quantity: 2, kcal: 180, source: 'agent' });
    expect((await ok('update_meal', { id: meal.id, name: 'Skyr' })).name).toBe('Skyr');
    expect((await ok('list_meals')).meals.map((m: any) => m.name)).toEqual(['My breakfast', 'Skyr']);
    await ok('delete_meal', { id: fromDay.id });
    expect((await ok('delete_custom_food', { id: food.id })).deleted.name).toBe('Demo skyr plain');
    expect((await ok('get_recent_foods')).recent.length).toBeGreaterThan(0);

    const w = await ok('log_water', { glasses: 3 });
    expect(w.totalMl).toBe(750);
    expect((await ok('log_water', { setTotalMl: 1200 })).totalMl).toBe(1200);
    const w2 = await ok('log_water', { ml: 300 });
    expect((await ok('delete_water_log', { id: w2.logs.at(-1).id })).totalMl).toBe(1200);
    expect((await call('log_water', { ml: 100, glasses: 1 })).isError).toBe(true);

    expect((await ok('set_nutrition_day_complete', { date: today, complete: true })).complete).toBe(true);
    const trend = await ok('get_nutrition_trend', { days: true });
    expect(trend.adherence).toMatchObject({ loggedDays: 1, countedDays: 1 });
    expect(trend.energyBalance.maintenanceKcal).toBeGreaterThan(1500);
    expect(trend.days.at(-1)).toMatchObject({ date: today, counted: true });

    const ctx = await ok('get_athlete_context');
    expect(ctx.nutrition.today.eatenKcal).toBeGreaterThan(900);
    expect(ctx.nutrition.today.targetKcal).toBeGreaterThan(1000);
    expect(ctx.nutrition.weightTrendKg).toBe(83);

    expect((await ok('clear_nutrition_targets')).input).toBeUndefined();
    const unknown = await call('lookup_barcode', { barcode: '12345678' });
    expect(unknown.isError).toBe(true);
    expect(unknown.text).toMatch(/^not_found/);
  });

  it('treats every MCP call as an agent, even with a non-agent token, and shows water log ids in the day', async () => {
    const res = await anon('/auth/devices', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ passphrase: TEST_PASSPHRASE, name: 'Shell token', platform: 'other' }) });
    const agentToken = token;
    token = (await res.json<{ token: string }>()).token;
    try {
      const day = addDays(today, 2);
      const r = await ok('log_food', { date: day, meal: 'dinner', items: [{ quick: { name: 'Pizza slice', nutrients: { kcal: 300 } } }] });
      expect(r.logged[0]).toMatchObject({ source: 'agent', reviewed: false, sourceName: 'Shell token' });

      // the athlete reviews it in the app; an agent's delete + restore brings it back unreviewed
      await workerFetch(`${BASE}/api/nutrition/entries/review`, { method: 'POST', headers: { authorization: `Bearer ${agentToken}`, 'content-type': 'application/json', 'x-hermes-client': 'app' }, body: JSON.stringify({ date: day }) });
      expect((await ok('get_nutrition_day', { date: day })).unreviewedCount).toBeUndefined();
      const del = await ok('delete_food_entries', { from: { date: day } });
      expect(del.restore[0].reviewedAt).not.toBeNull();
      const restored = await ok('restore_food_entries', { entries: del.restore });
      expect(restored.restored[0]).toMatchObject({ id: del.deleted[0].id, reviewed: false });

      const w = await ok('log_water', { date: day, ml: 400, time: '12:30' });
      const d = await ok('get_nutrition_day', { date: day });
      expect(d.water.logs).toEqual([{ id: w.logs[0].id, ml: 400, time: '12:30' }]);
      expect((await ok('delete_water_log', { id: d.water.logs[0].id })).totalMl).toBe(0);
    } finally {
      token = agentToken;
    }
  });
});
