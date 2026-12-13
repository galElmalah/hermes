/**
 * Nutrition API (docs/NUTRITION.md is the contract): diary, foods (USDA / Open Food Facts / custom),
 * saved meals, water, dated targets, day and trend summaries. Mounted at /api.
 *
 * Provenance: requests made with an agent device token (MCP) log entries as `source: agent`,
 * unreviewed; app requests log as manual / barcode / quick_add / copy / meal and are reviewed on
 * creation. Any app edit of an entry marks it reviewed.
 */
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import {
  CustomFoodInput,
  CustomFoodPatch,
  FoodEntry as FoodEntrySchema,
  FoodEntryInput,
  FoodEntryPatch,
  LocalDate,
  MealSlot,
  NutritionTargetsInput,
  SavedMealInput,
  type EntrySource,
  type Food,
  type FoodEntry,
  type FoodItem,
  type FoodSearchResponse,
  type SavedMeal,
  type WaterLog,
} from '@cadence/core/domain';
import { nutritionDay, roundNutrients, scaleNutrients, sumNutrients, withKcal, hasAnyNutrient } from '@cadence/core/metrics';
import { addDays, diffDays, eachDay } from '@cadence/core/time';
import type { AppEnv } from '../env';
import { badRequest, notFound } from '../lib/http';
import { newId, nowIso } from '../lib/ids';
import { first } from '../db/sql';
import {
  deleteEntries,
  deleteFood,
  deleteMeal,
  deleteTargets,
  deleteWater,
  findFoodByBarcode,
  foodUsage,
  getEntries,
  getFood,
  getFoods,
  getMeal,
  getWater,
  lastUsedByFood,
  listComplete,
  listCustomFoods,
  listEntries,
  listMeals,
  listTargets,
  listWater,
  markReviewed,
  putEntries,
  putMeal,
  putTargets,
  putWater,
  searchStoredFoods,
  setComplete,
  upsertFood,
} from '../db/nutrition';
import { FDC_BRANDED, FDC_GENERIC, barcodeVariants, fdcSearch, offProduct, offSearch, parseFoodId, toApiError, UpstreamError, type ExternalFood } from '../services/foods';
import { activitiesBetween, buildDay, buildItem, buildSnapshot, buildTrend, getTargets, reportion, resolveFood, targetsResolver } from '../services/nutrition';
import { getToday, validate } from '../services/context';
import { MCP_CLIENT_HEADER } from '../mcp/api';

const MAX_DIARY_DAYS = 31;
const MAX_TREND_DAYS = 366;
const hhmm = z.string().regex(/^\d{2}:\d{2}$/, 'HH:MM');
const DateParam = z.object({ date: LocalDate });
const IdParam = z.object({ id: z.string().min(1).max(120) });
const r3 = (x: number) => Math.round(x * 1000) / 1000;

// ───────────────────────────── provenance ─────────────────────────────

interface Actor {
  agent: boolean;
  name?: string;
}

async function actorOf(c: Context<AppEnv>): Promise<Actor> {
  const p = c.get('principal');
  if (p?.kind !== 'device') return { agent: false };
  const d = await first<{ name: string; platform: string }>(c.env.DB, 'SELECT name, platform FROM devices WHERE id = ?', p.deviceId);
  // MCP tools call the API in-process with the caller's token (which may be any device token) and mark
  // the request (mcp/api.ts); the header can only make a request *less* trusted, so it needs no proof.
  const viaMcp = c.req.header(MCP_CLIENT_HEADER) === 'mcp';
  return { agent: viaMcp || d?.platform === 'agent', ...(d?.name ? { name: d.name } : {}) };
}

function newEntry(item: FoodItem, at: { date: string; meal: FoodEntry['meal']; time?: string; note?: string }, actor: Actor, source: EntrySource, extra: Partial<FoodEntry> = {}): FoodEntry {
  const now = nowIso();
  const e: FoodEntry = {
    ...item,
    id: newId('fe'),
    date: at.date,
    meal: at.meal,
    source: actor.agent ? 'agent' : source,
    estimated: false,
    reviewedAt: actor.agent ? null : now,
    createdAt: now,
    updatedAt: now,
    ...extra,
  };
  if (at.time) e.time = at.time;
  if (at.note) e.note = at.note;
  if (actor.name) e.sourceName = actor.name;
  return e;
}

const itemOf = (e: FoodEntry): FoodItem => {
  const i: FoodItem = { kind: e.kind, name: e.name, quantity: e.quantity, unit: e.unit, nutrients: e.nutrients };
  if (e.foodId) i.foodId = e.foodId;
  if (e.brand) i.brand = e.brand;
  if (e.grams !== undefined) i.grams = e.grams;
  if (e.food) i.food = e.food;
  return i;
};

// ───────────────────────────── selections (ids or date/meal) ─────────────────────────────

const Selection = z
  .object({
    ids: z.array(z.string().min(1).max(60)).min(1).max(200).optional(),
    from: z.object({ date: LocalDate, meal: MealSlot.optional() }).optional(),
  })
  .refine((v) => !!v.ids !== !!v.from, 'Give exactly one of ids or from { date, meal? }');

async function select(db: D1Database, s: z.infer<typeof Selection>): Promise<FoodEntry[]> {
  if (s.ids) {
    const found = await getEntries(db, s.ids);
    const missing = s.ids.filter((id) => !found.some((e) => e.id === id));
    if (missing.length) throw notFound(`Food entr${missing.length > 1 ? 'ies' : 'y'} ${missing.join(', ')}`);
    return found;
  }
  return listEntries(db, { from: s.from!.date, to: s.from!.date, meal: s.from!.meal });
}

// ───────────────────────────── foods ─────────────────────────────

async function withLastUsed(db: D1Database, foods: Food[]): Promise<Food[]> {
  const used = await lastUsedByFood(db, foods.map((f) => f.id));
  return foods.map((f) => (used.has(f.id) ? { ...f, lastUsed: used.get(f.id) } : f));
}

const SearchQuery = z.object({
  q: z.string().trim().min(1).max(100),
  source: z.enum(['all', 'local', 'usda', 'off']).default('all'),
  types: z.enum(['all', 'generic', 'branded']).default('all'),
  page: z.coerce.number().int().min(1).max(50).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

const upstreamCode = (e: unknown) => (e && typeof e === 'object' && 'code' in e ? String((e as { code: unknown }).code) : 'unavailable');

async function searchFoods(env: Env, q: z.infer<typeof SearchQuery>): Promise<FoodSearchResponse> {
  const sources: FoodSearchResponse['sources'] = [];
  const local = q.page === 1 && (q.source === 'all' || q.source === 'local') ? await searchStoredFoods(env.DB, q.q, Math.min(q.limit, 10)) : [];
  if (q.source === 'all' || q.source === 'local') sources.push({ source: 'local', ok: true, count: local.length });

  const wantUsda = q.source === 'all' || q.source === 'usda';
  const wantOff = (q.source === 'all' && q.types !== 'generic') || q.source === 'off';
  const dataTypes = q.types === 'generic' ? FDC_GENERIC : q.types === 'branded' ? FDC_BRANDED : [...FDC_GENERIC, ...FDC_BRANDED];
  const [usda, off] = await Promise.allSettled([
    wantUsda ? fdcSearch(env, { query: q.q, dataTypes, pageSize: q.limit, page: q.page }) : Promise.resolve(null),
    wantOff ? offSearch(env, { query: q.q, pageSize: Math.min(q.limit, 20), page: q.page }) : Promise.resolve(null),
  ]);
  let hasMore = false;
  const remote: ExternalFood[] = [];
  if (wantUsda) {
    if (usda.status === 'fulfilled' && usda.value) {
      // lab data (Foundation / SR Legacy / Survey) before branded, keeping USDA's relevance order within each
      remote.push(...usda.value.foods.filter((f) => f.verified), ...usda.value.foods.filter((f) => !f.verified));
      hasMore ||= usda.value.hasMore;
      sources.push({ source: 'usda', ok: true, count: usda.value.foods.length });
    } else sources.push({ source: 'usda', ok: false, count: 0, error: usda.status === 'rejected' ? upstreamCode(usda.reason) : 'unavailable' });
  }
  if (wantOff) {
    if (off.status === 'fulfilled' && off.value) {
      remote.push(...off.value.foods);
      hasMore ||= off.value.hasMore;
      sources.push({ source: 'off', ok: true, count: off.value.foods.length });
    } else sources.push({ source: 'off', ok: false, count: 0, error: off.status === 'rejected' ? upstreamCode(off.reason) : 'unavailable' });
  }
  const seen = new Set(local.map((f) => f.id));
  const codes = new Set(local.map((f) => f.barcode).filter(Boolean));
  const merged: Food[] = [...local];
  for (const f of remote) {
    if (seen.has(f.id) || (f.barcode && codes.has(f.barcode))) continue;
    seen.add(f.id);
    if (f.barcode) codes.add(f.barcode);
    merged.push(f);
  }
  return { query: q.q, page: q.page, results: await withLastUsed(env.DB, merged), hasMore, sources };
}

async function lookupBarcode(env: Env, code: string): Promise<Food> {
  const variants = barcodeVariants(code);
  const stored = await findFoodByBarcode(env.DB, variants);
  if (stored) return stored;
  const errors: unknown[] = [];
  for (const v of variants.filter((x) => x.length >= 8)) {
    try {
      const f = await offProduct(env, v);
      if (f) return upsertFood(env.DB, f, nowIso());
      break; // OFF answered "unknown": its lookup already normalizes UPC/EAN
    } catch (e) {
      errors.push(e);
      break;
    }
  }
  try {
    const { foods } = await fdcSearch(env, { query: code, dataTypes: FDC_BRANDED, pageSize: 5, page: 1 });
    const hit = foods.find((f) => f.barcode && barcodeVariants(f.barcode).some((v) => variants.includes(v)));
    if (hit) return upsertFood(env.DB, hit, nowIso());
  } catch (e) {
    errors.push(e);
  }
  // 404 only when every source answered "unknown". If one of them failed (e.g. OFF: unknown, USDA:
  // down), the code may still exist: 502 upstream_unavailable so the app can offer "try again".
  const failed = errors.find((e) => !(e instanceof UpstreamError && e.code === 'not_found'));
  if (failed) throw toApiError(failed, `Barcode ${code}`);
  throw notFound(`Barcode ${code}`);
}

/** Custom food fields from input; `current` supplies defaults on PATCH. */
function customFood(input: CustomFoodPatch, current?: Food): Omit<Food, 'createdAt' | 'updatedAt' | 'lastUsed' | 'verified'> {
  const base = {
    id: current?.id ?? newId('food'),
    source: 'custom' as const,
    sourceDetail: 'custom' as const,
    name: input.name ?? current!.name,
    // undefined keeps the current value, null clears it (PATCH)
    ...((input.brand === undefined ? current?.brand : input.brand) ? { brand: (input.brand === undefined ? current?.brand : input.brand)! } : {}),
    ...((input.barcode === undefined ? current?.barcode : input.barcode) ? { barcode: (input.barcode === undefined ? current?.barcode : input.barcode)! } : {}),
    ...((input.densityGPerMl ?? current?.densityGPerMl) ? { densityGPerMl: input.densityGPerMl ?? current?.densityGPerMl } : {}),
  };
  const extra = input.servings ?? [];
  if (!input.nutrients) {
    // portions-only edit keeps the per-100 g values
    if (!current) throw badRequest('nutrients is required', 'validation');
    const servings = input.serving?.grams ? [{ label: input.serving.label ?? '1 serving', grams: input.serving.grams }, ...extra] : input.servings ? extra : current.servings;
    return { ...base, per100g: current.per100g, servings, ...(current.servingOnly && !input.serving?.grams ? { servingOnly: true, servings: current.servings } : {}) };
  }
  const nutrients = withKcal(input.nutrients);
  if (!hasAnyNutrient(nutrients)) throw badRequest('Give at least one nutrient (kcal or macros)', 'validation');
  const basis = input.basis ?? 'perServing';
  const label = input.serving?.label;
  const grams = input.serving?.grams ?? (basis === 'perServing' && !input.serving && current && !current.servingOnly ? current.servings[0]?.grams : undefined);
  const per = (n: typeof nutrients, f: number) => Object.fromEntries(Object.entries(scaleNutrients(n, f)).map(([k, v]) => [k, r3(v as number)]));
  if (basis === 'per100g') {
    const servings = grams ? [{ label: label ?? `1 serving (${grams} g)`, grams }, ...extra] : extra;
    return { ...base, per100g: per(nutrients, 1), servings };
  }
  if (grams) return { ...base, per100g: per(nutrients, 100 / grams), servings: [{ label: label ?? current?.servings[0]?.label ?? '1 serving', grams }, ...extra] };
  if (extra.length) throw badRequest('servings need serving.grams (the weight of the serving the nutrients describe)', 'validation');
  return { ...base, per100g: per(nutrients, 1), servings: [{ label: label ?? '1 serving', grams: 100 }], servingOnly: true };
}

// ───────────────────────────── water ─────────────────────────────

async function waterDay(env: Env, date: string) {
  const [logs, targets] = await Promise.all([listWater(env.DB, { from: date, to: date }), getTargets(env, date)]);
  const total = Math.round(logs.reduce((s, w) => s + w.ml, 0));
  return { date, totalMl: total, ...(targets.resolved?.waterMl !== undefined ? { targetMl: targets.resolved.waterMl } : {}), glassMl: targets.resolved?.glassMl ?? 250, logs };
}

const TargetsPut = NutritionTargetsInput.extend({ effectiveFrom: LocalDate.optional() });
/** PATCH: any field, null clears it. */
const TargetsPatch = z.object(
  Object.fromEntries(Object.entries(NutritionTargetsInput.shape).map(([k, v]) => [k, (v as z.ZodOptional<z.ZodType>).unwrap?.() ? (v as z.ZodOptional<z.ZodType>).unwrap().nullable().optional() : (v as z.ZodType).optional()])) as Record<string, z.ZodType>,
).extend({ effectiveFrom: LocalDate.optional() });

// ───────────────────────────── routes ─────────────────────────────

export const nutritionRoutes = new Hono<AppEnv>()
  // ── diary ──
  .get('/nutrition/day/:date', validate('param', DateParam), async (c) => c.json(await buildDay(c.env, c.req.valid('param').date)))
  .put('/nutrition/day/:date/complete', validate('param', DateParam), validate('json', z.object({ complete: z.boolean().nullable() })), async (c) => {
    const { date } = c.req.valid('param');
    await setComplete(c.env.DB, date, c.req.valid('json').complete, nowIso());
    return c.json(await buildDay(c.env, date));
  })
  .get('/nutrition/diary', validate('query', z.object({ from: LocalDate, to: LocalDate })), async (c) => {
    const { from, to } = c.req.valid('query');
    if (to < from) throw badRequest('to must be on or after from', 'validation');
    if (diffDays(from, to) + 1 > MAX_DIARY_DAYS) throw badRequest(`At most ${MAX_DIARY_DAYS} days per request`, 'validation');
    const today = await getToday(c.env);
    const [entries, water, acts, complete, targets] = await Promise.all([
      listEntries(c.env.DB, { from, to }),
      listWater(c.env.DB, { from, to }),
      activitiesBetween(c.env.DB, from, to),
      listComplete(c.env.DB, { from, to }),
      targetsResolver(c.env, { from, to, today }),
    ]);
    const days = eachDay(from, to).map((date) =>
      nutritionDay({
        date,
        entries,
        water,
        activities: acts.filter((a) => a.date === date),
        targets: targets.on(date),
        complete: complete.get(date) ?? null,
      }),
    );
    return c.json({ from, to, days });
  })
  .post('/nutrition/entries', validate('json', z.object({ entries: z.array(FoodEntryInput).min(1).max(50) })), async (c) => {
    const actor = await actorOf(c);
    const foods = new Map<string, Food>();
    const out: FoodEntry[] = [];
    for (const input of c.req.valid('json').entries) {
      const item = await buildItem(c.env, input, foods);
      const source: EntrySource = input.quick ? 'quick_add' : (input.source ?? 'manual');
      out.push(newEntry(item, input, actor, source, { estimated: input.estimated ?? false, ...(input.description ? { description: input.description } : {}) }));
    }
    await putEntries(c.env.DB, out);
    return c.json({ entries: out }, 201);
  })
  .post('/nutrition/entries/restore', validate('json', z.object({ entries: z.array(FoodEntrySchema).min(1).max(200) })), async (c) => {
    const actor = await actorOf(c);
    // an agent cannot vouch for what it restores (the payload is its own): restored entries need a review
    const entries = c.req.valid('json').entries.map((e) => (actor.agent ? { ...e, reviewedAt: null } : e));
    await putEntries(c.env.DB, entries);
    return c.json({ entries });
  })
  .post('/nutrition/entries/delete', validate('json', Selection), async (c) => {
    const entries = await select(c.env.DB, c.req.valid('json'));
    await deleteEntries(c.env.DB, entries.map((e) => e.id));
    return c.json({ deleted: entries });
  })
  .post('/nutrition/entries/move', validate('json', z.intersection(Selection, z.object({ to: z.object({ date: LocalDate.optional(), meal: MealSlot.optional() }) }))), async (c) => {
    const body = c.req.valid('json');
    if (!body.to.date && !body.to.meal) throw badRequest('to needs a date and/or a meal', 'validation');
    const entries = await select(c.env.DB, body);
    const actor = await actorOf(c);
    const now = nowIso();
    const previous = entries.map((e) => ({ id: e.id, date: e.date, meal: e.meal }));
    const moved = entries.map((e) => ({ ...e, date: body.to.date ?? e.date, meal: body.to.meal ?? e.meal, updatedAt: now, ...(actor.agent ? {} : { reviewedAt: e.reviewedAt ?? now }) }));
    await putEntries(c.env.DB, moved);
    return c.json({ entries: moved, previous });
  })
  .post('/nutrition/entries/copy', validate('json', z.intersection(Selection, z.object({ to: z.object({ date: LocalDate, meal: MealSlot.optional() }) }))), async (c) => {
    const body = c.req.valid('json');
    const entries = await select(c.env.DB, body);
    if (!entries.length) throw notFound('Food entries to copy');
    const actor = await actorOf(c);
    const copies = entries.map((e) =>
      newEntry(itemOf(e), { date: body.to.date, meal: body.to.meal ?? e.meal, time: e.time, note: e.note }, actor, 'copy', {
        estimated: e.estimated,
        ...(e.description ? { description: e.description } : {}),
        ...(e.savedMealId ? { savedMealId: e.savedMealId } : {}),
      }),
    );
    await putEntries(c.env.DB, copies);
    return c.json({ entries: copies }, 201);
  })
  .post('/nutrition/entries/review', validate('json', z.object({ ids: z.array(z.string().min(1)).min(1).max(200).optional(), date: LocalDate.optional(), reviewed: z.boolean().default(true) }).refine((v) => v.ids || v.date, 'Give ids and/or date')), async (c) => {
    const { ids, date, reviewed } = c.req.valid('json');
    const now = nowIso();
    const changed = await markReviewed(c.env.DB, { ids, date }, reviewed ? now : null, now);
    return c.json({ changed, reviewed });
  })
  .patch('/nutrition/entries/:id', validate('param', IdParam), validate('json', FoodEntryPatch), async (c) => {
    const [cur] = await getEntries(c.env.DB, [c.req.valid('param').id]);
    if (!cur) throw notFound('Food entry');
    const p = c.req.valid('json');
    const actor = await actorOf(c);
    const now = nowIso();
    let next: FoodEntry = { ...cur, updatedAt: now };
    if (p.date) next.date = p.date;
    if (p.meal) next.meal = p.meal;
    if (p.time !== undefined) p.time === null ? delete next.time : (next.time = p.time);
    if (p.note !== undefined) p.note === null || p.note === '' ? delete next.note : (next.note = p.note);
    if (p.description !== undefined) p.description === null || p.description === '' ? delete next.description : (next.description = p.description);
    if (p.estimated !== undefined) next.estimated = p.estimated;
    if (p.name !== undefined || p.nutrients !== undefined) {
      if (cur.kind !== 'quick') throw badRequest('name and nutrients can only be edited on quick entries; change quantity/unit, or delete and log another food', 'validation');
      if (p.name) next.name = p.name;
      if (p.nutrients) {
        const n = roundNutrients(withKcal(p.nutrients));
        if (n.kcal === undefined) throw badRequest('Quick entries need kcal or macros', 'validation');
        next.nutrients = n;
      }
    }
    if (p.nutrients && p.quantity !== undefined) {
      // quick entry with new nutrients: they are the totals for the new quantity (no re-scaling)
      next.quantity = p.quantity;
    } else if (p.quantity !== undefined || p.unit !== undefined) {
      const r = reportion(next, p.quantity ?? next.quantity, p.unit ?? next.unit);
      const { grams: _g, ...rest } = next;
      next = { ...rest, ...r };
    }
    // the athlete touching an entry in the app is the review; agents only change it explicitly
    if (p.reviewed !== undefined) next.reviewedAt = p.reviewed ? (cur.reviewedAt ?? now) : null;
    else if (!actor.agent) next.reviewedAt = cur.reviewedAt ?? now;
    await putEntries(c.env.DB, [next]);
    return c.json(next);
  })
  .delete('/nutrition/entries/:id', validate('param', IdParam), async (c) => {
    const entries = await getEntries(c.env.DB, [c.req.valid('param').id]);
    if (!entries.length) throw notFound('Food entry');
    await deleteEntries(c.env.DB, [entries[0].id]);
    return c.json({ deleted: entries });
  })

  // ── foods ──
  .get('/nutrition/foods/search', validate('query', SearchQuery), async (c) => c.json(await searchFoods(c.env, c.req.valid('query'))))
  .get('/nutrition/foods/recent', validate('query', z.object({ limit: z.coerce.number().int().min(1).max(50).default(20) })), async (c) => {
    const { limit } = c.req.valid('query');
    const since = new Date(Date.now() - 90 * 86_400_000).toISOString();
    const [recent, frequent] = await Promise.all([foodUsage(c.env.DB, { order: 'recent', since: '0', limit }), foodUsage(c.env.DB, { order: 'frequent', since, limit })]);
    const foods = await getFoods(c.env.DB, [...recent, ...frequent].map((u) => u.foodId));
    // a deleted custom food still shows up, rebuilt from the entry's snapshot
    const toFood = (u: (typeof recent)[number]): Food | null => {
      const f = foods.get(u.foodId) ?? (u.last.food ? ({ id: u.foodId, name: u.last.name, ...(u.last.brand ? { brand: u.last.brand } : {}), verified: false, ...u.last.food } as Food) : null);
      return f ? { ...f, lastUsed: { quantity: u.last.quantity, unit: u.last.unit, meal: u.last.meal, date: u.last.date } } : null;
    };
    return c.json({ recent: recent.map(toFood).filter(Boolean), frequent: frequent.map(toFood).filter(Boolean) });
  })
  .get('/nutrition/foods/barcode/:code', validate('param', z.object({ code: z.string().regex(/^\d{6,14}$/, '6–14 digits') })), async (c) => {
    const food = await lookupBarcode(c.env, c.req.valid('param').code);
    return c.json((await withLastUsed(c.env.DB, [food]))[0]);
  })
  .get('/nutrition/foods', validate('query', z.object({ q: z.string().trim().max(100).optional() })), async (c) => {
    const { q } = c.req.valid('query');
    return c.json({ foods: q ? await searchStoredFoods(c.env.DB, q, 100, { customOnly: true }) : await listCustomFoods(c.env.DB) });
  })
  .post('/nutrition/foods', validate('json', CustomFoodInput), async (c) => {
    const food = await upsertFood(c.env.DB, customFood(c.req.valid('json')), nowIso());
    return c.json(food, 201);
  })
  .get('/nutrition/foods/:id', validate('param', IdParam), validate('query', z.object({ refresh: z.enum(['0', '1']).optional() })), async (c) => {
    const food = await resolveFood(c.env, c.req.valid('param').id, { refresh: c.req.valid('query').refresh === '1' });
    return c.json((await withLastUsed(c.env.DB, [food]))[0]);
  })
  .patch('/nutrition/foods/:id', validate('param', IdParam), validate('json', CustomFoodPatch), async (c) => {
    const { id } = c.req.valid('param');
    const cur = await getFood(c.env.DB, id);
    if (!cur) throw notFound('Food');
    if (cur.source !== 'custom') throw badRequest('Only custom foods can be edited; create a custom food instead', 'validation');
    return c.json(await upsertFood(c.env.DB, customFood(c.req.valid('json'), cur), nowIso()));
  })
  .delete('/nutrition/foods/:id', validate('param', IdParam), async (c) => {
    const { id } = c.req.valid('param');
    const cur = await getFood(c.env.DB, id);
    if (!cur) throw notFound('Food');
    if (parseFoodId(id)?.kind !== 'custom') throw badRequest('Only custom foods can be deleted', 'validation');
    await deleteFood(c.env.DB, id);
    return c.json({ deleted: cur });
  })

  // ── saved meals ──
  .get('/nutrition/meals', async (c) => c.json({ meals: await listMeals(c.env.DB) }))
  .post('/nutrition/meals', validate('json', SavedMealInput), async (c) => {
    const input = c.req.valid('json');
    const foods = new Map<string, Food>();
    const items: FoodItem[] = [];
    for (const i of input.items) items.push(await buildItem(c.env, i, foods));
    const now = nowIso();
    const meal = await putMeal(c.env.DB, { id: newId('meal'), name: input.name, ...(input.note ? { note: input.note } : {}), ...(input.defaultMeal ? { defaultMeal: input.defaultMeal } : {}), yields: input.yields ?? 1, items, createdAt: now, updatedAt: now });
    return c.json(meal, 201);
  })
  .post(
    '/nutrition/meals/from-entries',
    validate('json', z.intersection(Selection, SavedMealInput.omit({ items: true }))),
    async (c) => {
      const body = c.req.valid('json');
      const entries = await select(c.env.DB, body);
      if (!entries.length) throw notFound('Food entries');
      const now = nowIso();
      const meal = await putMeal(c.env.DB, {
        id: newId('meal'),
        name: body.name,
        ...(body.note ? { note: body.note } : {}),
        ...((body.defaultMeal ?? body.from?.meal) ? { defaultMeal: body.defaultMeal ?? body.from?.meal } : {}),
        yields: body.yields ?? 1,
        items: entries.map(itemOf),
        createdAt: now,
        updatedAt: now,
      });
      return c.json(meal, 201);
    },
  )
  .get('/nutrition/meals/:id', validate('param', IdParam), async (c) => {
    const m = await getMeal(c.env.DB, c.req.valid('param').id);
    if (!m) throw notFound('Saved meal');
    return c.json(m);
  })
  .patch('/nutrition/meals/:id', validate('param', IdParam), validate('json', SavedMealInput.partial().extend({ note: z.string().max(2000).nullable().optional(), defaultMeal: MealSlot.nullable().optional() })), async (c) => {
    const cur = await getMeal(c.env.DB, c.req.valid('param').id);
    if (!cur) throw notFound('Saved meal');
    const p = c.req.valid('json');
    const next: Omit<SavedMeal, 'totals' | 'perPortion'> = { ...cur, updatedAt: nowIso() };
    if (p.name) next.name = p.name;
    if (p.yields) next.yields = p.yields;
    if (p.note !== undefined) p.note ? (next.note = p.note) : delete next.note;
    if (p.defaultMeal !== undefined) p.defaultMeal ? (next.defaultMeal = p.defaultMeal) : delete next.defaultMeal;
    if (p.items) {
      const foods = new Map<string, Food>();
      next.items = [];
      for (const i of p.items) next.items.push(await buildItem(c.env, i, foods));
    }
    return c.json(await putMeal(c.env.DB, next));
  })
  .delete('/nutrition/meals/:id', validate('param', IdParam), async (c) => {
    const cur = await getMeal(c.env.DB, c.req.valid('param').id);
    if (!cur) throw notFound('Saved meal');
    await deleteMeal(c.env.DB, cur.id);
    return c.json({ deleted: cur });
  })
  .post(
    '/nutrition/meals/:id/log',
    validate('param', IdParam),
    validate('json', z.object({ date: LocalDate, meal: MealSlot.optional(), time: hhmm.optional(), portions: z.number().positive().max(100).default(1), asSingleEntry: z.boolean().default(false), note: z.string().max(2000).optional() })),
    async (c) => {
      const saved = await getMeal(c.env.DB, c.req.valid('param').id);
      if (!saved) throw notFound('Saved meal');
      const body = c.req.valid('json');
      const meal = body.meal ?? saved.defaultMeal;
      if (!meal) throw badRequest(`"${saved.name}" has no default meal: pass meal (breakfast | lunch | dinner | snacks)`, 'validation');
      const actor = await actorOf(c);
      const scale = body.portions / saved.yields;
      const at = { date: body.date, meal, time: body.time, note: body.note };
      const items: FoodItem[] = body.asSingleEntry
        ? [{ kind: 'quick', name: saved.name, quantity: body.portions, unit: 'serving', nutrients: roundNutrients(scaleNutrients(sumNutrients(saved.items.map((i) => i.nutrients)), scale)) }]
        : saved.items.map((i) => ({ ...i, ...reportion(i, i.quantity * scale, i.unit) }));
      const entries = items.map((i) => newEntry(i, at, actor, 'meal', { savedMealId: saved.id }));
      await putEntries(c.env.DB, entries);
      return c.json({ entries }, 201);
    },
  )

  // ── targets ──
  .get('/nutrition/targets', validate('query', z.object({ date: LocalDate.optional() })), async (c) => c.json(await getTargets(c.env, c.req.valid('query').date)))
  .put('/nutrition/targets', validate('json', TargetsPut), async (c) => {
    const { effectiveFrom, ...input } = c.req.valid('json');
    const date = effectiveFrom ?? (await getToday(c.env));
    await putTargets(c.env.DB, date, input, nowIso());
    return c.json(await getTargets(c.env, date));
  })
  .patch('/nutrition/targets', validate('json', TargetsPatch), async (c) => {
    const { effectiveFrom, ...patch } = c.req.valid('json') as Record<string, unknown> & { effectiveFrom?: string };
    const date = effectiveFrom ?? (await getToday(c.env));
    const cur = (await getTargets(c.env, date)).input ?? { mode: 'manual' };
    const merged: Record<string, unknown> = { ...cur };
    for (const [k, v] of Object.entries(patch)) {
      if (v === null) delete merged[k];
      else if (v !== undefined) merged[k] = v;
    }
    const parsed = NutritionTargetsInput.safeParse(merged);
    if (!parsed.success) throw badRequest(parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '), 'validation');
    await putTargets(c.env.DB, date, parsed.data, nowIso());
    return c.json(await getTargets(c.env, date));
  })
  .delete('/nutrition/targets', validate('query', z.object({ effectiveFrom: LocalDate.optional() })), async (c) => {
    const { effectiveFrom } = c.req.valid('query');
    if (effectiveFrom) {
      if (!(await listTargets(c.env.DB)).some((t) => t.effectiveFrom === effectiveFrom)) throw notFound('Target set');
      await deleteTargets(c.env.DB, { effectiveFrom });
    } else await deleteTargets(c.env.DB, { fromOn: '0000-01-01' });
    return c.json(await getTargets(c.env));
  })

  // ── water ──
  .get('/nutrition/water/:date', validate('param', DateParam), async (c) => c.json(await waterDay(c.env, c.req.valid('param').date)))
  .post(
    '/nutrition/water',
    validate('json', z.object({ date: LocalDate, ml: z.number().positive().max(5000).optional(), glasses: z.number().positive().max(20).optional(), time: hhmm.optional() }).refine((v) => !!v.ml !== !!v.glasses, 'Give ml or glasses')),
    async (c) => {
      const { date, ml, glasses, time } = c.req.valid('json');
      const amount = ml ?? glasses! * ((await getTargets(c.env, date)).resolved?.glassMl ?? 250);
      const log: WaterLog = { id: newId('wat'), date, ml: Math.round(amount), createdAt: nowIso(), ...(time ? { time } : {}) };
      await putWater(c.env.DB, [log]);
      return c.json({ log, day: await waterDay(c.env, date) }, 201);
    },
  )
  .put('/nutrition/water/:date', validate('param', DateParam), validate('json', z.object({ totalMl: z.number().min(0).max(20_000) })), async (c) => {
    const { date } = c.req.valid('param');
    const { totalMl } = c.req.valid('json');
    await deleteWater(c.env.DB, { date });
    if (totalMl > 0) await putWater(c.env.DB, [{ id: newId('wat'), date, ml: Math.round(totalMl), createdAt: nowIso() }]);
    return c.json(await waterDay(c.env, date));
  })
  .delete('/nutrition/water/:id', validate('param', IdParam), async (c) => {
    const log = await getWater(c.env.DB, c.req.valid('param').id);
    if (!log) throw notFound('Water log');
    await deleteWater(c.env.DB, { id: log.id });
    return c.json({ deleted: log, day: await waterDay(c.env, log.date) });
  })

  // ── summaries ──
  .get('/nutrition/trend', validate('query', z.object({ from: LocalDate.optional(), to: LocalDate.optional() })), async (c) => {
    const q = c.req.valid('query');
    const to = q.to ?? (await getToday(c.env));
    const from = q.from ?? addDays(to, -27);
    if (to < from) throw badRequest('to must be on or after from', 'validation');
    if (diffDays(from, to) + 1 > MAX_TREND_DAYS) throw badRequest(`At most ${MAX_TREND_DAYS} days per request`, 'validation');
    return c.json(await buildTrend(c.env, from, to));
  })
  .get('/nutrition/snapshot', async (c) => c.json(await buildSnapshot(c.env)));

