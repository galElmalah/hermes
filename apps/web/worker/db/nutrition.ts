/**
 * Nutrition repositories (migration 0009): foods, diary entries, saved meals, water, dated targets and
 * the per-day complete mark. Nutrient sets are stored as JSON in the domain's Nutrients shape.
 */
import type { Food, FoodEntry, FoodItem, FoodSnapshot, LocalDate, NutritionTargetsInput, SavedMeal, WaterLog } from '@cadence/core/domain';
import { NutritionTargetsInput as TargetsSchema } from '@cadence/core/domain';
import { roundNutrients, scaleNutrients, sumNutrients } from '@cadence/core/metrics';
import { all, chunk, compact, first, parseJson, placeholders, run } from './sql';

// ───────────────────────────── foods ─────────────────────────────

interface FoodRow {
  id: string;
  source: string;
  source_detail: string;
  source_id: string | null;
  name: string;
  brand: string | null;
  barcode: string | null;
  data_type: string | null;
  per_100g: string;
  servings: string;
  serving_only: number;
  density_g_per_ml: number | null;
  created_at: string;
  updated_at: string;
}

export function rowToFood(r: FoodRow): Food {
  return compact({
    id: r.id,
    source: r.source as Food['source'],
    sourceDetail: r.source_detail as Food['sourceDetail'],
    verified: r.source_detail === 'usda_foundation' || r.source_detail === 'usda_sr' || r.source_detail === 'usda_survey',
    sourceId: r.source_id ?? undefined,
    name: r.name,
    brand: r.brand ?? undefined,
    barcode: r.barcode ?? undefined,
    dataType: r.data_type ?? undefined,
    per100g: parseJson(r.per_100g, {}),
    servings: parseJson(r.servings, []),
    servingOnly: r.serving_only ? true : undefined,
    densityGPerMl: r.density_g_per_ml ?? undefined,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }) as Food;
}

/** Insert or refresh a food (keeps the original created_at). */
export async function upsertFood(db: D1Database, f: Omit<Food, 'createdAt' | 'updatedAt' | 'lastUsed' | 'verified'>, now: string): Promise<Food> {
  await run(
    db,
    `INSERT INTO foods (id, source, source_detail, source_id, name, brand, barcode, data_type, per_100g, servings, serving_only, density_g_per_ml, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET source = excluded.source, source_detail = excluded.source_detail, source_id = excluded.source_id,
       name = excluded.name, brand = excluded.brand, barcode = excluded.barcode, data_type = excluded.data_type, per_100g = excluded.per_100g,
       servings = excluded.servings, serving_only = excluded.serving_only, density_g_per_ml = excluded.density_g_per_ml, updated_at = excluded.updated_at`,
    f.id,
    f.source,
    f.sourceDetail,
    f.sourceId ?? null,
    f.name,
    f.brand ?? null,
    f.barcode ?? null,
    f.dataType ?? null,
    JSON.stringify(f.per100g),
    JSON.stringify(f.servings),
    f.servingOnly ? 1 : 0,
    f.densityGPerMl ?? null,
    now,
    now,
  );
  return (await getFood(db, f.id))!;
}

export async function getFood(db: D1Database, id: string): Promise<Food | null> {
  const r = await first<FoodRow>(db, 'SELECT * FROM foods WHERE id = ?', id);
  return r ? rowToFood(r) : null;
}

export async function getFoods(db: D1Database, ids: string[]): Promise<Map<string, Food>> {
  const out = new Map<string, Food>();
  for (const part of chunk([...new Set(ids)], 90)) {
    if (!part.length) continue;
    for (const r of await all<FoodRow>(db, `SELECT * FROM foods WHERE id IN (${placeholders(part.length)})`, ...part)) out.set(r.id, rowToFood(r));
  }
  return out;
}

export async function findFoodByBarcode(db: D1Database, codes: string[]): Promise<Food | null> {
  if (!codes.length) return null;
  // custom foods win over cached lookups for the same code
  const r = await first<FoodRow>(db, `SELECT * FROM foods WHERE barcode IN (${placeholders(codes.length)}) ORDER BY source = 'custom' DESC, updated_at DESC LIMIT 1`, ...codes);
  return r ? rowToFood(r) : null;
}

/** Stored foods matching every word of `q` (name or brand), most used first. */
export async function searchStoredFoods(db: D1Database, q: string, limit: number, opts: { customOnly?: boolean } = {}): Promise<Food[]> {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 6);
  const where = words.map(() => `(lower(f.name) LIKE ? ESCAPE '\\' OR lower(coalesce(f.brand, '')) LIKE ? ESCAPE '\\')`);
  const params = words.flatMap((w) => {
    const like = `%${w.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
    return [like, like];
  });
  if (opts.customOnly) where.push(`f.source = 'custom'`);
  const rows = await all<FoodRow>(
    db,
    `SELECT f.* FROM foods f LEFT JOIN (SELECT food_id, COUNT(*) AS n FROM food_entries GROUP BY food_id) u ON u.food_id = f.id
     ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY coalesce(u.n, 0) DESC, f.source = 'custom' DESC, f.name LIMIT ?`,
    ...params,
    limit,
  );
  return rows.map(rowToFood);
}

export async function listCustomFoods(db: D1Database): Promise<Food[]> {
  return (await all<FoodRow>(db, `SELECT * FROM foods WHERE source = 'custom' ORDER BY lower(name)`)).map(rowToFood);
}

export async function deleteFood(db: D1Database, id: string): Promise<void> {
  await run(db, 'DELETE FROM foods WHERE id = ?', id);
}

/** Recently / frequently logged foods with the portion they were last logged with. */
export async function foodUsage(db: D1Database, q: { order: 'recent' | 'frequent'; since: string; limit: number }): Promise<{ foodId: string; count: number; last: FoodEntry }[]> {
  const rows = await all<{ food_id: string; n: number; last_at: string }>(
    db,
    `SELECT food_id, COUNT(*) AS n, MAX(created_at) AS last_at FROM food_entries
     WHERE food_id IS NOT NULL AND created_at >= ? GROUP BY food_id ORDER BY ${q.order === 'recent' ? 'last_at DESC' : 'n DESC, last_at DESC'} LIMIT ?`,
    q.since,
    q.limit,
  );
  if (!rows.length) return [];
  const ids = rows.map((r) => r.food_id);
  const latest = await all<EntryRow>(
    db,
    `SELECT e.* FROM food_entries e JOIN (SELECT food_id, MAX(created_at) AS m FROM food_entries WHERE food_id IN (${placeholders(ids.length)}) GROUP BY food_id) x
     ON x.food_id = e.food_id AND x.m = e.created_at`,
    ...ids,
  );
  const byFood = new Map(latest.map((r) => [r.food_id!, rowToEntry(r)]));
  return rows.filter((r) => byFood.has(r.food_id)).map((r) => ({ foodId: r.food_id, count: r.n, last: byFood.get(r.food_id)! }));
}

// ───────────────────────────── entries ─────────────────────────────

interface EntryRow {
  id: string;
  date: string;
  meal: string;
  time: string | null;
  kind: string;
  food_id: string | null;
  name: string;
  brand: string | null;
  quantity: number;
  unit: string;
  grams: number | null;
  nutrients: string;
  food: string | null;
  note: string | null;
  source: string;
  source_name: string | null;
  estimated: number;
  description: string | null;
  reviewed_at: string | null;
  saved_meal_id: string | null;
  created_at: string;
  updated_at: string;
}

export function rowToEntry(r: EntryRow): FoodEntry {
  const e = compact({
    id: r.id,
    date: r.date,
    meal: r.meal as FoodEntry['meal'],
    time: r.time ?? undefined,
    kind: r.kind as FoodEntry['kind'],
    foodId: r.food_id ?? undefined,
    name: r.name,
    brand: r.brand ?? undefined,
    quantity: r.quantity,
    unit: r.unit,
    grams: r.grams ?? undefined,
    nutrients: parseJson(r.nutrients, {}),
    food: r.food ? parseJson<FoodSnapshot | undefined>(r.food, undefined) : undefined,
    note: r.note ?? undefined,
    source: r.source as FoodEntry['source'],
    sourceName: r.source_name ?? undefined,
    estimated: !!r.estimated,
    description: r.description ?? undefined,
    savedMealId: r.saved_meal_id ?? undefined,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }) as Omit<FoodEntry, 'reviewedAt'>;
  return { ...e, reviewedAt: r.reviewed_at } as FoodEntry;
}

const ENTRY_COLS = 'id, date, meal, time, kind, food_id, name, brand, quantity, unit, grams, nutrients, food, note, source, source_name, estimated, description, reviewed_at, saved_meal_id, created_at, updated_at';
const entryParams = (e: FoodEntry) => [
  e.id,
  e.date,
  e.meal,
  e.time ?? null,
  e.kind,
  e.foodId ?? null,
  e.name,
  e.brand ?? null,
  e.quantity,
  e.unit,
  e.grams ?? null,
  JSON.stringify(e.nutrients),
  e.food ? JSON.stringify(e.food) : null,
  e.note ?? null,
  e.source,
  e.sourceName ?? null,
  e.estimated ? 1 : 0,
  e.description ?? null,
  e.reviewedAt,
  e.savedMealId ?? null,
  e.createdAt,
  e.updatedAt,
];

/** Insert (or, for restore, replace) entries in one batch. */
export async function putEntries(db: D1Database, entries: FoodEntry[]): Promise<void> {
  if (!entries.length) return;
  const stmt = db.prepare(`INSERT OR REPLACE INTO food_entries (${ENTRY_COLS}) VALUES (${placeholders(22)})`);
  await db.batch(entries.map((e) => stmt.bind(...entryParams(e))));
}

export async function getEntries(db: D1Database, ids: string[]): Promise<FoodEntry[]> {
  const out: FoodEntry[] = [];
  for (const part of chunk([...new Set(ids)], 90)) {
    if (part.length) out.push(...(await all<EntryRow>(db, `SELECT * FROM food_entries WHERE id IN (${placeholders(part.length)})`, ...part)).map(rowToEntry));
  }
  return out;
}

export async function listEntries(db: D1Database, q: { from: LocalDate; to: LocalDate; meal?: string }): Promise<FoodEntry[]> {
  const rows = q.meal
    ? await all<EntryRow>(db, 'SELECT * FROM food_entries WHERE date >= ? AND date <= ? AND meal = ? ORDER BY date, created_at, rowid', q.from, q.to, q.meal)
    : await all<EntryRow>(db, 'SELECT * FROM food_entries WHERE date >= ? AND date <= ? ORDER BY date, created_at, rowid', q.from, q.to);
  return rows.map(rowToEntry);
}

/** Per-day totals inputs for the trend: entry nutrients only (no snapshots). */
export async function listEntryNutrients(db: D1Database, q: { from: LocalDate; to: LocalDate }): Promise<{ date: string; nutrients: FoodEntry['nutrients'] }[]> {
  const rows = await all<{ date: string; nutrients: string }>(db, 'SELECT date, nutrients FROM food_entries WHERE date >= ? AND date <= ?', q.from, q.to);
  return rows.map((r) => ({ date: r.date, nutrients: parseJson(r.nutrients, {}) }));
}

export async function deleteEntries(db: D1Database, ids: string[]): Promise<void> {
  for (const part of chunk([...new Set(ids)], 90)) if (part.length) await run(db, `DELETE FROM food_entries WHERE id IN (${placeholders(part.length)})`, ...part);
}

/** Set (`at`) or clear (null) reviewed_at for ids and/or every entry of a date; returns rows changed. */
export async function markReviewed(db: D1Database, q: { ids?: string[]; date?: LocalDate }, at: string | null, now: string): Promise<number> {
  let n = 0;
  const pending = at ? 'reviewed_at IS NULL' : 'reviewed_at IS NOT NULL';
  if (q.date) n += (await run(db, `UPDATE food_entries SET reviewed_at = ?, updated_at = ? WHERE date = ? AND ${pending}`, at, now, q.date)).meta.changes ?? 0;
  for (const part of chunk([...new Set(q.ids ?? [])], 90)) {
    if (part.length) n += (await run(db, `UPDATE food_entries SET reviewed_at = ?, updated_at = ? WHERE ${pending} AND id IN (${placeholders(part.length)})`, at, now, ...part)).meta.changes ?? 0;
  }
  return n;
}

export async function countUnreviewed(db: D1Database, date: LocalDate): Promise<number> {
  return (await first<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM food_entries WHERE date = ? AND reviewed_at IS NULL', date))?.n ?? 0;
}

// ───────────────────────────── saved meals ─────────────────────────────

interface MealRow {
  id: string;
  name: string;
  note: string | null;
  default_meal: string | null;
  yields: number;
  items: string;
  created_at: string;
  updated_at: string;
}

export function rowToMeal(r: MealRow): SavedMeal {
  const items = parseJson<FoodItem[]>(r.items, []);
  const totals = sumNutrients(items.map((i) => i.nutrients));
  return compact({
    id: r.id,
    name: r.name,
    note: r.note ?? undefined,
    defaultMeal: (r.default_meal as SavedMeal['defaultMeal']) ?? undefined,
    yields: r.yields,
    items,
    totals: roundNutrients(totals),
    perPortion: roundNutrients(scaleNutrients(totals, 1 / r.yields)),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }) as SavedMeal;
}

export async function putMeal(db: D1Database, m: Omit<SavedMeal, 'totals' | 'perPortion'>): Promise<SavedMeal> {
  await run(
    db,
    `INSERT OR REPLACE INTO saved_meals (id, name, note, default_meal, yields, items, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    m.id,
    m.name,
    m.note ?? null,
    m.defaultMeal ?? null,
    m.yields,
    JSON.stringify(m.items),
    m.createdAt,
    m.updatedAt,
  );
  return (await getMeal(db, m.id))!;
}

export async function getMeal(db: D1Database, id: string): Promise<SavedMeal | null> {
  const r = await first<MealRow>(db, 'SELECT * FROM saved_meals WHERE id = ?', id);
  return r ? rowToMeal(r) : null;
}

export async function listMeals(db: D1Database): Promise<SavedMeal[]> {
  return (await all<MealRow>(db, 'SELECT * FROM saved_meals ORDER BY lower(name)')).map(rowToMeal);
}

export async function deleteMeal(db: D1Database, id: string): Promise<void> {
  await run(db, 'DELETE FROM saved_meals WHERE id = ?', id);
}

// ───────────────────────────── water ─────────────────────────────

interface WaterRow {
  id: string;
  date: string;
  time: string | null;
  ml: number;
  created_at: string;
}
const rowToWater = (r: WaterRow): WaterLog => compact({ id: r.id, date: r.date, time: r.time ?? undefined, ml: r.ml, createdAt: r.created_at }) as WaterLog;

export async function putWater(db: D1Database, logs: WaterLog[]): Promise<void> {
  if (!logs.length) return;
  const stmt = db.prepare('INSERT OR REPLACE INTO water_logs (id, date, time, ml, created_at) VALUES (?, ?, ?, ?, ?)');
  await db.batch(logs.map((w) => stmt.bind(w.id, w.date, w.time ?? null, w.ml, w.createdAt)));
}

export async function getWater(db: D1Database, id: string): Promise<WaterLog | null> {
  const r = await first<WaterRow>(db, 'SELECT * FROM water_logs WHERE id = ?', id);
  return r ? rowToWater(r) : null;
}

export async function listWater(db: D1Database, q: { from: LocalDate; to: LocalDate }): Promise<WaterLog[]> {
  return (await all<WaterRow>(db, 'SELECT * FROM water_logs WHERE date >= ? AND date <= ? ORDER BY date, created_at', q.from, q.to)).map(rowToWater);
}

export async function deleteWater(db: D1Database, q: { id?: string; date?: LocalDate }): Promise<void> {
  if (q.id) await run(db, 'DELETE FROM water_logs WHERE id = ?', q.id);
  if (q.date) await run(db, 'DELETE FROM water_logs WHERE date = ?', q.date);
}

// ───────────────────────────── targets ─────────────────────────────

/** All target sets, oldest first (a handful of rows). Invalid rows are skipped. */
export async function listTargets(db: D1Database): Promise<{ effectiveFrom: LocalDate; input: NutritionTargetsInput }[]> {
  const rows = await all<{ effective_from: string; data: string }>(db, 'SELECT effective_from, data FROM nutrition_targets ORDER BY effective_from');
  const out: { effectiveFrom: LocalDate; input: NutritionTargetsInput }[] = [];
  for (const r of rows) {
    const p = TargetsSchema.safeParse(parseJson(r.data, null));
    if (p.success) out.push({ effectiveFrom: r.effective_from, input: p.data });
  }
  return out;
}

export async function putTargets(db: D1Database, effectiveFrom: LocalDate, input: NutritionTargetsInput, now: string): Promise<void> {
  await run(
    db,
    `INSERT INTO nutrition_targets (effective_from, data, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(effective_from) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`,
    effectiveFrom,
    JSON.stringify(input),
    now,
  );
}

/** Remove target sets: one dated set, or every set from a date on. */
export async function deleteTargets(db: D1Database, q: { effectiveFrom?: LocalDate; fromOn?: LocalDate }): Promise<void> {
  if (q.effectiveFrom) await run(db, 'DELETE FROM nutrition_targets WHERE effective_from = ?', q.effectiveFrom);
  if (q.fromOn) await run(db, 'DELETE FROM nutrition_targets WHERE effective_from >= ?', q.fromOn);
}

// ───────────────────────────── day complete ─────────────────────────────

export async function listComplete(db: D1Database, q: { from: LocalDate; to: LocalDate }): Promise<Map<LocalDate, boolean>> {
  const rows = await all<{ date: string; complete: number }>(db, 'SELECT date, complete FROM nutrition_days WHERE date >= ? AND date <= ?', q.from, q.to);
  return new Map(rows.map((r) => [r.date, !!r.complete]));
}

export async function setComplete(db: D1Database, date: LocalDate, complete: boolean | null, now: string): Promise<void> {
  if (complete === null) await run(db, 'DELETE FROM nutrition_days WHERE date = ?', date);
  else
    await run(
      db,
      `INSERT INTO nutrition_days (date, complete, updated_at) VALUES (?, ?, ?) ON CONFLICT(date) DO UPDATE SET complete = excluded.complete, updated_at = excluded.updated_at`,
      date,
      complete ? 1 : 0,
      now,
    );
}

/** The portion each food was last logged with. */
export async function lastUsedByFood(db: D1Database, ids: string[]): Promise<Map<string, NonNullable<Food['lastUsed']>>> {
  const out = new Map<string, NonNullable<Food['lastUsed']>>();
  for (const part of chunk([...new Set(ids)], 90)) {
    if (!part.length) continue;
    const rows = await all<{ food_id: string; quantity: number; unit: string; meal: string; date: string }>(
      db,
      `SELECT e.food_id, e.quantity, e.unit, e.meal, e.date FROM food_entries e
       JOIN (SELECT food_id, MAX(created_at) AS m FROM food_entries WHERE food_id IN (${placeholders(part.length)}) GROUP BY food_id) x
       ON x.food_id = e.food_id AND x.m = e.created_at`,
      ...part,
    );
    for (const r of rows) out.set(r.food_id, { quantity: r.quantity, unit: r.unit, meal: r.meal, date: r.date });
  }
  return out;
}
