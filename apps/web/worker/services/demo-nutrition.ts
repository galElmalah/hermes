/**
 * Demo nutrition data (DEMO_MODE seed): ~3 weeks of a plausible food diary for the demo athlete, from
 * the offline catalog (food-catalog.ts), so the nutrition UIs have something to render.
 *
 * - Dated targets (maintenance − deficit, later tightened) so the history and trend have shape.
 * - Most meals logged by hand; some by the coaching agent (`source: agent`, a few `estimated` with the
 *   athlete's words). Agent entries from earlier days are reviewed; the last two days' are not.
 * - Water most days, a custom food, two saved meals, completed past days (one half-logged day marked
 *   incomplete, one left unmarked) and a partly logged today.
 *
 * Deterministic for a seed + today. Items go through buildItem, so foods are cached like real lookups.
 */
import type { Food, FoodEntry, FoodItem, FoodItemInput, LocalDate, MealSlot as Meal, WaterLog } from '@cadence/core/domain';
import { addDays } from '@cadence/core/time';
import { putEntries, putMeal, putTargets, putWater, setComplete, upsertFood } from '../db/nutrition';
import { newId } from '../lib/ids';
import { buildItem } from './nutrition';

const DAYS = 21;
const AGENT = 'Coach (Claude)';

type Item = FoodItemInput & { estimated?: boolean; description?: string };
const f = (foodId: string, quantity?: number, unit?: string): Item => ({ foodId, ...(quantity !== undefined ? { quantity } : {}), ...(unit ? { unit } : {}) });

const OATS = 'usda:173904';
const BANANA = 'usda:173944';
const MILK = 'usda:171265';
const HONEY = 'usda:169640';
const COFFEE = 'usda:171890';
const EGG = 'usda:171287';
const WW_BREAD = 'usda:172688';
const AVOCADO = 'usda:171705';
const GREEK = 'usda:170894';
const BLUEBERRIES = 'usda:171711';
const ALMONDS = 'usda:170567';
const CHICKEN = 'usda:171477';
const BROWN_RICE = 'usda:169704';
const WHITE_RICE = 'usda:168878';
const BROCCOLI = 'usda:170379';
const TUNA = 'usda:175159';
const TOMATO = 'usda:170457';
const ROMAINE = 'usda:169247';
const LENTILS = 'usda:172421';
const QUINOA = 'usda:168917';
const SPINACH = 'usda:168462';
const OLIVE_OIL = 'usda:171413';
const HUMMUS = 'usda:169291';
const SALMON = 'usda:175167';
const SWEET_POTATO = 'usda:168483';
const SPAGHETTI = 'usda:2708405';
const TOFU = 'usda:172475';
const RED_PEPPER = 'usda:170108';
const MUSHROOMS = 'usda:169251';
const PIZZA = 'usda:2709215';
const BEER = 'usda:168746';
const POTATO = 'usda:170093';
const APPLE = 'usda:171688';
const PB = 'usda:172470';
const DARK_CHOC = 'usda:170273';
const SPORTS_DRINK = 'usda:174168';
const WHEY = 'off:2000000000015';
const GEL = 'off:2000000000022';
const PROTEIN_BAR = 'off:2000000000046';
const SKYR = 'off:2000000000060';

const BREAKFASTS: Item[][] = [
  [f(OATS, 2, '1/2 cup'), f(BANANA), f(MILK, 1, '1 cup'), f(HONEY, 1, '1 tbsp'), f(COFFEE)],
  [f(EGG, 2, '1 large'), f(WW_BREAD, 2, '1 slice'), f(AVOCADO, 1, '1/2 avocado'), f(COFFEE)],
  [f(GREEK, 1, '1 container (6 oz)'), f(BLUEBERRIES, 1, '1 cup'), f(ALMONDS, 1, '1 oz (23 whole kernels)'), f(HONEY, 1, '1 tbsp'), f(COFFEE)],
];
const LUNCHES: Item[][] = [
  [f(CHICKEN, 150, 'g'), f(BROWN_RICE, 1, '1 cup'), f(BROCCOLI, 1, '1 cup, chopped')],
  [f(TUNA, 1, '1 can'), f(WW_BREAD, 2, '1 slice'), f(TOMATO, 1, '1 medium'), f(ROMAINE, 1, '1 cup, shredded')],
  [f(LENTILS, 1, '1 cup'), f(QUINOA, 1, '1 cup'), f(SPINACH, 2, '1 cup'), f(OLIVE_OIL, 1, '1 tbsp'), f(HUMMUS, 2, '2 tbsp')],
];
const DINNERS: Item[][] = [
  [f(SALMON, 1, '1 fillet'), f(SWEET_POTATO, 1, '1 medium'), f(BROCCOLI, 1, '1 cup, chopped'), f(OLIVE_OIL, 1, '1 tbsp')],
  [f(SPAGHETTI, 1.5, '1 cup'), f(ROMAINE, 1, '1 cup, shredded')],
  [f(TOFU, 2, '1/2 cup'), f(WHITE_RICE, 1, '1 cup'), f(RED_PEPPER, 1, '1 medium'), f(MUSHROOMS, 1, '1 cup, pieces'), f(OLIVE_OIL, 1, '1 tbsp')],
  [f(CHICKEN, 160, 'g'), f(POTATO, 1, '1 medium'), f(TOMATO, 1, '1 medium'), f(OLIVE_OIL, 1, '1 tbsp')],
];
const SNACKS: Item[][] = [
  [f(APPLE), f(PB, 1, '2 tbsp')],
  [f(PROTEIN_BAR)],
  [f(SKYR), f(BLUEBERRIES, 0.5, '1 cup')],
  [f(DARK_CHOC, 2, '1 square')],
];
/** Agent-logged, estimated meals in the athlete's own words. */
const AGENT_MEALS: { meal: Meal; items: Item[] }[] = [
  { meal: 'lunch', items: [{ foodId: 'usda:2707873', quantity: 1, unit: '1 bowl', estimated: true, description: 'a big chicken burrito bowl from the place near work' }] },
  { meal: 'dinner', items: [{ quick: { name: 'Thai green curry with rice', nutrients: { kcal: 780, proteinG: 32, carbsG: 85, fatG: 34 } }, estimated: true, description: 'green curry with chicken and a full plate of rice' }] },
  { meal: 'lunch', items: [{ foodId: 'usda:2708968', quantity: 1, unit: '1 salad', estimated: true, description: 'caesar salad with grilled chicken' }, f(WW_BREAD, 1, '1 slice')] },
  { meal: 'snacks', items: [{ quick: { name: 'Flat white and almond croissant', nutrients: { kcal: 520, proteinG: 13, carbsG: 48, fatG: 30 } }, estimated: true, description: 'flat white and an almond croissant at the café' }] },
];

/** mulberry32 */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const TIMES: Record<Meal, [number, number]> = { breakfast: [6, 8], lunch: [12, 13], dinner: [18, 20], snacks: [15, 16] };

export async function seedDemoNutrition(env: Env, opts: { today: LocalDate; seed: number; sex?: 'male' | 'female' }): Promise<{ entries: number }> {
  const db = env.DB;
  const rand = rng(opts.seed * 7919 + 17);
  const pick = <T>(xs: T[]): T => xs[Math.floor(rand() * xs.length)]!;
  const start = addDays(opts.today, -(DAYS - 1));
  const stamp = (date: LocalDate, hh: number, mm: number) => `${date}T${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:00.000Z`;

  // targets: maintenance − deficit from 3 weeks ago, tightened a week ago
  const base = { mode: 'tdee', tdeeSource: 'formula', heightCm: opts.sex === 'female' ? 167 : 179, activityFactor: 1.35, proteinPerKg: 1.8, fiberG: 30, waterMl: 2500, exerciseAdjust: 'half' } as const;
  await putTargets(db, start, { ...base, ratePerWeekKg: -0.25 }, stamp(start, 7, 0));
  await putTargets(db, addDays(opts.today, -7), { ...base, ratePerWeekKg: -0.4 }, stamp(addDays(opts.today, -7), 7, 0));

  // a custom food (serving only) and two saved meals
  const now = stamp(start, 9, 0);
  const soup = await upsertFood(db, { id: newId('food'), source: 'custom', sourceDetail: 'custom', name: 'Homemade lentil soup', per100g: { kcal: 320, proteinG: 18, carbsG: 44, fatG: 7, fiberG: 12 }, servings: [{ label: '1 bowl', grams: 100 }], servingOnly: true }, now);
  const foods = new Map<string, Food>([[soup.id, soup]]);
  const items = async (list: Item[]): Promise<(FoodItem & { estimated?: boolean; description?: string })[]> => {
    const out = [];
    for (const it of list) {
      const { estimated, description, ...input } = it;
      out.push({ ...(await buildItem(env, input, foods)), ...(estimated ? { estimated } : {}), ...(description ? { description } : {}) });
    }
    return out;
  };
  const oatsMeal = { id: newId('meal'), name: 'Usual oats', defaultMeal: 'breakfast' as Meal, yields: 1, items: await items(BREAKFASTS[0]!), createdAt: now, updatedAt: now };
  await putMeal(db, oatsMeal);
  await putMeal(db, { id: newId('meal'), name: 'Recovery shake', note: 'after long or hard sessions', defaultMeal: 'snacks', yields: 1, items: await items([f(WHEY, 1), f(MILK, 1, '1 cup'), f(BANANA)]), createdAt: now, updatedAt: now });

  const entries: FoodEntry[] = [];
  const water: WaterLog[] = [];
  const halfLogged = addDays(opts.today, -9);
  const unmarked = addDays(opts.today, -4);

  for (let i = 0; i < DAYS; i++) {
    const date = addDays(start, i);
    const isToday = date === opts.today;
    const daysAgo = DAYS - 1 - i;
    const weekend = new Date(`${date}T12:00:00Z`).getUTCDay() % 6 === 0;
    const agentToday = daysAgo % 3 === 1 || daysAgo === 0; // every third day, and today
    const plan: { meal: Meal; list: Item[]; agent?: boolean; savedMealId?: string }[] = [];

    const b = pick(BREAKFASTS);
    plan.push({ meal: 'breakfast', list: b, savedMealId: b === BREAKFASTS[0] ? oatsMeal.id : undefined });
    if (date !== halfLogged) {
      if (agentToday) {
        const m = AGENT_MEALS[(i + opts.seed) % AGENT_MEALS.length]!;
        plan.push({ meal: m.meal, list: m.items, agent: true });
        if (m.meal !== 'lunch') plan.push({ meal: 'lunch', list: i % 5 === 0 ? [{ foodId: soup.id, quantity: 1, unit: 'serving' }, f(WW_BREAD, 1, '1 slice')] : pick(LUNCHES) });
      } else plan.push({ meal: 'lunch', list: i % 5 === 0 ? [{ foodId: soup.id, quantity: 1, unit: 'serving' }, f(WW_BREAD, 1, '1 slice')] : pick(LUNCHES) });
      if (!isToday) {
        if (!plan.some((p) => p.meal === 'dinner')) plan.push({ meal: 'dinner', list: weekend && rand() < 0.5 ? [f(PIZZA, 3, '1 slice'), f(BEER, 1)] : pick(DINNERS) });
        plan.push({ meal: 'snacks', list: pick(SNACKS) });
        if (rand() < 0.45) plan.push({ meal: 'snacks', list: rand() < 0.5 ? [f(SPORTS_DRINK, 1), f(GEL, 1)] : [f(WHEY, 1), f(MILK, 1, '1 cup')], agent: rand() < 0.3 });
      } else plan.push({ meal: 'snacks', list: [f(APPLE)], agent: true });
    }

    for (const p of plan) {
      const [h0, h1] = TIMES[p.meal];
      const hh = h0 + Math.floor(rand() * (h1 - h0 + 1));
      const mm = Math.floor(rand() * 4) * 15;
      const time = `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
      const created = stamp(date, hh, mm);
      const jitter = p.agent ? 1 : 0.85 + rand() * 0.35;
      const built = await items(p.list.map((it) => (it.foodId && it.quantity && jitter !== 1 && !it.unit?.startsWith('1 ') ? { ...it, quantity: Math.round(it.quantity * jitter) } : it)));
      for (const item of built) {
        const reviewed = !p.agent || daysAgo >= 2;
        const e: FoodEntry = {
          ...item,
          id: newId('fe'),
          date,
          meal: p.meal,
          time,
          source: p.agent ? 'agent' : p.savedMealId ? 'meal' : 'manual',
          estimated: !!item.estimated,
          reviewedAt: reviewed ? (p.agent ? stamp(date, Math.min(hh + 2, 23), mm) : created) : null,
          createdAt: created,
          updatedAt: created,
        };
        if (p.agent) e.sourceName = AGENT;
        if (p.savedMealId && !p.agent) e.savedMealId = p.savedMealId;
        entries.push(e);
      }
    }

    // water: a few logs most days (none on the half-logged day), a start on today
    if (date !== halfLogged) {
      const glasses = isToday ? 3 : 6 + Math.floor(rand() * 5);
      for (let g = 0; g < glasses; g++) {
        const hh = 7 + Math.round((g * 13) / glasses);
        water.push({ id: newId('wat'), date, time: `${String(hh).padStart(2, '0')}:00`, ml: rand() < 0.2 ? 500 : 250, createdAt: stamp(date, hh, 0) });
      }
    }
    if (!isToday && date !== unmarked) await setComplete(db, date, date !== halfLogged, stamp(date, 22, 0));
  }

  for (let i = 0; i < entries.length; i += 50) await putEntries(db, entries.slice(i, i + 50));
  await putWater(db, water);
  return { entries: entries.length };
}
