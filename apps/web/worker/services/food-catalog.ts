/**
 * Offline food catalog for DEMO_MODE (dev, e2e, screenshots, tests): ~70 common foods so search,
 * barcode lookup and logging work without network or API keys. In demo mode the USDA / Open Food
 * Facts source functions in foods.ts answer from here instead of the network (docs/NUTRITION.md §4).
 *
 * Generic foods are `usda:<fdcId>` with per-100 g values approximating USDA SR Legacy / Foundation /
 * FNDDS data (ids follow FDC where known; demo-only otherwise). Branded products are `off:<code>` with
 * GS1 "200…" in-store codes, which never collide with real retail barcodes.
 */
import type { FoodServing, FoodSourceDetail, Nutrients } from '@cadence/core/domain';
import type { ExternalFood } from './foods';

type DataType = 'Foundation' | 'SR Legacy' | 'Survey (FNDDS)';
/** kcal, protein g, carbs g, fat g, fiber g, sugar g, saturated fat g, sodium mg, potassium mg, calcium mg, iron mg, vitamin C mg */
type Core = [number, number, number, number, number, number, number, number, number, number, number, number];
type Row = [id: number, name: string, dataType: DataType, core: Core, servings: string, extra?: Partial<Nutrients> & { density?: number }];

const GENERIC: Row[] = [
  // eggs, dairy
  [171287, 'Egg, whole, raw, fresh', 'SR Legacy', [143, 12.6, 0.72, 9.51, 0, 0.37, 3.13, 142, 138, 56, 1.75, 0], '1 large=50; 1 medium=44', { vitaminB12Ug: 0.89, vitaminDUg: 2 }],
  [170894, 'Yogurt, Greek, plain, nonfat', 'SR Legacy', [59, 10.19, 3.6, 0.39, 0, 3.24, 0.12, 36, 141, 110, 0.07, 0], '1 container (6 oz)=170; 1 cup=245', { vitaminB12Ug: 0.75 }],
  [171265, 'Milk, reduced fat, fluid, 2% milkfat', 'SR Legacy', [50, 3.3, 4.8, 1.98, 0, 5.06, 1.26, 47, 140, 120, 0.02, 0.2], '1 cup=244', { vitaminDUg: 1.2, density: 1.03 }],
  [171269, 'Milk, nonfat, fluid', 'SR Legacy', [34, 3.37, 4.96, 0.08, 0, 5.09, 0.06, 42, 156, 122, 0.03, 0], '1 cup=245', { vitaminDUg: 1.2, density: 1.03 }],
  [173414, 'Cheese, cheddar', 'SR Legacy', [403, 22.87, 3.37, 33.31, 0, 0.48, 18.87, 653, 76, 710, 0.16, 0], '1 slice=28; 1 oz=28'],
  [170845, 'Cheese, mozzarella, part skim milk', 'SR Legacy', [254, 24.26, 2.77, 15.92, 0, 1.13, 10.11, 619, 95, 782, 0.22, 0], '1 oz=28; 1 cup, shredded=112'],
  [173417, 'Cheese, cottage, lowfat, 2% milkfat', 'SR Legacy', [81, 10.45, 4.76, 2.27, 0, 4, 1.24, 308, 141, 111, 0.13, 0], '1/2 cup=113'],
  [173430, 'Butter, salted', 'SR Legacy', [717, 0.85, 0.06, 81.11, 0, 0.06, 51.37, 643, 24, 24, 0.02, 0], '1 tbsp=14.2; 1 pat=5'],
  [174832, 'Beverages, almond milk, unsweetened, shelf stable', 'SR Legacy', [15, 0.59, 0.58, 1.1, 0.2, 0, 0.1, 72, 67, 184, 0.28, 0], '1 cup=240', { density: 1.01 }],
  // fruit
  [173944, 'Bananas, raw', 'SR Legacy', [89, 1.09, 22.84, 0.33, 2.6, 12.23, 0.11, 1, 358, 5, 0.26, 8.7], '1 medium (7" to 7-7/8" long)=118; 1 large=136; 1 cup, sliced=150', { vitaminB6Mg: 0.37 }],
  [171688, 'Apples, raw, with skin', 'SR Legacy', [52, 0.26, 13.81, 0.17, 2.4, 10.39, 0.03, 1, 107, 6, 0.12, 4.6], '1 medium=182; 1 cup, sliced=109'],
  [169097, 'Oranges, raw, all commercial varieties', 'SR Legacy', [47, 0.94, 11.75, 0.12, 2.4, 9.35, 0.02, 0, 181, 40, 0.1, 53.2], '1 medium=131'],
  [171711, 'Blueberries, raw', 'SR Legacy', [57, 0.74, 14.49, 0.33, 2.4, 9.96, 0.03, 1, 77, 6, 0.28, 9.7], '1 cup=148'],
  [167762, 'Strawberries, raw', 'SR Legacy', [32, 0.67, 7.68, 0.3, 2, 4.89, 0.02, 1, 153, 16, 0.41, 58.8], '1 cup, halves=152; 1 medium=12'],
  [174683, 'Grapes, red or green, raw', 'SR Legacy', [69, 0.72, 18.1, 0.16, 0.9, 15.48, 0.05, 2, 191, 10, 0.36, 3.2], '1 cup=151'],
  [169910, 'Mangos, raw', 'SR Legacy', [60, 0.82, 14.98, 0.38, 1.6, 13.66, 0.09, 1, 168, 11, 0.16, 36.4], '1 cup, pieces=165'],
  [168165, 'Raisins, seedless', 'SR Legacy', [299, 3.07, 79.18, 0.46, 3.7, 59.19, 0.06, 11, 749, 50, 1.88, 2.3], 'small box (1.5 oz)=43'],
  [171705, 'Avocados, raw, all commercial varieties', 'SR Legacy', [160, 2, 8.53, 14.66, 6.7, 0.66, 2.13, 7, 485, 12, 0.55, 10], '1 avocado=201; 1/2 avocado=100'],
  // grains, starches
  [173904, 'Cereals, oats, regular and quick, not fortified, dry', 'SR Legacy', [379, 13.15, 67.7, 6.52, 10.1, 0.99, 1.11, 6, 362, 52, 4.25, 0], '1/2 cup=40; 1 cup=81', { magnesiumMg: 138 }],
  [173905, 'Cereals, oats, regular and quick, cooked with water, without salt', 'SR Legacy', [71, 2.54, 12, 1.52, 1.7, 0.27, 0.31, 4, 70, 9, 0.9, 0], '1 cup=234'],
  [172688, 'Bread, whole-wheat, commercially prepared', 'SR Legacy', [252, 12.45, 42.71, 3.5, 6, 4.41, 0.72, 450, 254, 161, 2.47, 0], '1 slice=32'],
  [172686, 'Bread, white, commercially prepared', 'SR Legacy', [266, 8.85, 49.2, 3.33, 2.7, 5.34, 0.72, 490, 117, 151, 3.6, 0], '1 slice=29'],
  [172676, 'Bagels, plain, enriched', 'SR Legacy', [257, 10.5, 50.5, 1.6, 2.2, 5.1, 0.5, 439, 165, 20, 3.29, 0], '1 medium (3-1/2" to 4" dia)=105'],
  [175037, 'Tortillas, ready-to-bake or -fry, flour', 'SR Legacy', [306, 8.2, 49.4, 8, 3.5, 3.7, 2.9, 736, 168, 174, 3.6, 0], '1 tortilla (8" dia)=49'],
  [168878, 'Rice, white, long-grain, regular, enriched, cooked', 'SR Legacy', [130, 2.69, 28.17, 0.28, 0.4, 0.05, 0.08, 1, 35, 10, 1.2, 0], '1 cup=158'],
  [169704, 'Rice, brown, long-grain, cooked', 'SR Legacy', [123, 2.74, 25.58, 0.97, 1.6, 0.24, 0.26, 4, 86, 3, 0.56, 0], '1 cup=195'],
  [168917, 'Quinoa, cooked', 'SR Legacy', [120, 4.4, 21.3, 1.92, 2.8, 0.87, 0.23, 7, 172, 17, 1.49, 0], '1 cup=185', { magnesiumMg: 64 }],
  [168928, 'Pasta, cooked, enriched, without added salt', 'SR Legacy', [158, 5.8, 30.86, 0.93, 1.8, 0.56, 0.18, 1, 44, 7, 1.28, 0], '1 cup=140'],
  [170093, 'Potatoes, baked, flesh and skin, without salt', 'SR Legacy', [93, 2.5, 21.15, 0.13, 2.2, 1.18, 0.03, 10, 535, 15, 1.08, 9.6], '1 medium=173'],
  [168483, 'Sweet potato, cooked, baked in skin, flesh, without salt', 'SR Legacy', [90, 2.01, 20.71, 0.15, 3.3, 6.48, 0.05, 36, 475, 38, 0.69, 19.6], '1 medium=114', { vitaminAUg: 961 }],
  // protein
  [171477, 'Chicken, broilers or fryers, breast, meat only, cooked, roasted', 'SR Legacy', [165, 31.02, 0, 3.57, 0, 0, 1.01, 74, 256, 15, 1.04, 0], '1/2 breast=86; 3 oz=85', { vitaminB6Mg: 0.6 }],
  [175167, 'Fish, salmon, Atlantic, farmed, cooked, dry heat', 'SR Legacy', [206, 22.1, 0, 12.35, 0, 0, 2.5, 61, 384, 15, 0.34, 3.7], '1 fillet=178; 3 oz=85', { vitaminDUg: 13.1, vitaminB12Ug: 2.8 }],
  [174036, 'Beef, ground, 90% lean meat / 10% fat, crumbles, cooked, pan-browned', 'SR Legacy', [217, 26.11, 0, 11.73, 0, 0, 4.64, 77, 374, 10, 2.83, 0], '3 oz=85', { zincMg: 6.4, vitaminB12Ug: 2.6 }],
  [175159, 'Fish, tuna, light, canned in water, drained solids', 'SR Legacy', [116, 25.51, 0, 0.82, 0, 0, 0.23, 338, 237, 11, 1.53, 0], '1 can=165; 3 oz=85', { vitaminB12Ug: 2.99 }],
  [175180, 'Crustaceans, shrimp, cooked', 'SR Legacy', [99, 23.98, 0.2, 0.28, 0, 0, 0.08, 111, 259, 70, 0.51, 0], '3 oz=85'],
  [172475, 'Tofu, firm, prepared with calcium sulfate', 'SR Legacy', [144, 17.27, 2.78, 8.72, 2.3, 0, 1.26, 14, 237, 683, 2.66, 0.2], '1/2 cup=126'],
  [172421, 'Lentils, mature seeds, cooked, boiled, without salt', 'SR Legacy', [116, 9.02, 20.13, 0.38, 7.9, 1.8, 0.05, 2, 369, 19, 3.33, 1.5], '1 cup=198', { folateUg: 181 }],
  [173735, 'Beans, black, mature seeds, cooked, boiled, without salt', 'SR Legacy', [132, 8.86, 23.71, 0.54, 8.7, 0.32, 0.14, 1, 355, 27, 2.1, 0], '1 cup=172', { folateUg: 149 }],
  [173757, 'Chickpeas (garbanzo beans), mature seeds, cooked, boiled, without salt', 'SR Legacy', [164, 8.86, 27.42, 2.59, 7.6, 4.8, 0.27, 7, 291, 49, 2.89, 1.3], '1 cup=164'],
  [171113, 'Turkey breast, sliced, prepackaged', 'SR Legacy', [104, 17.07, 4.21, 1.66, 0.5, 3.51, 0.47, 1015, 248, 9, 0.6, 0], '1 slice=28'],
  [168322, 'Pork, cured, bacon, cooked, pan-fried', 'SR Legacy', [541, 37.04, 1.43, 41.78, 0, 0, 13.75, 1717, 565, 11, 1.44, 0], '1 slice=8'],
  // nuts, fats, sweet
  [170567, 'Nuts, almonds', 'SR Legacy', [579, 21.15, 21.55, 49.93, 12.5, 4.35, 3.8, 1, 733, 269, 3.71, 0], '1 oz (23 whole kernels)=28; 1/4 cup=36', { magnesiumMg: 270, vitaminEMg: 25.6 }],
  [170187, 'Nuts, walnuts, english', 'SR Legacy', [654, 15.23, 13.71, 65.21, 6.7, 2.61, 6.13, 2, 441, 98, 2.91, 1.3], '1 oz (14 halves)=28'],
  [172470, 'Peanut butter, smooth style, without salt', 'SR Legacy', [588, 25.09, 19.56, 50.39, 6, 9.22, 10.29, 17, 649, 43, 1.87, 0], '2 tbsp=32; 1 tbsp=16'],
  [171413, 'Oil, olive, salad or cooking', 'SR Legacy', [884, 0, 0, 100, 0, 0, 13.81, 2, 1, 1, 0.56, 0], '1 tbsp=13.5; 1 tsp=4.5', { density: 0.92 }],
  [169640, 'Honey', 'SR Legacy', [304, 0.3, 82.4, 0, 0.2, 82.12, 0, 4, 52, 6, 0.42, 0.5], '1 tbsp=21'],
  [170273, 'Chocolate, dark, 70-85% cacao solids', 'SR Legacy', [598, 7.79, 45.9, 42.63, 10.9, 23.99, 24.49, 20, 715, 73, 11.9, 0], '1 oz=28; 1 square=10', { caffeineMg: 80, magnesiumMg: 228 }],
  [169291, 'Hummus, commercial', 'SR Legacy', [166, 7.9, 14.29, 9.6, 6, 0.27, 1.44, 379, 228, 38, 2.44, 0], '2 tbsp=30'],
  [168192, 'Snacks, potato chips, plain, salted', 'SR Legacy', [536, 7, 52.9, 34.6, 4.4, 0.3, 3.1, 525, 1275, 24, 1.6, 19.7], '1 oz=28'],
  // vegetables
  [170379, 'Broccoli, raw', 'SR Legacy', [34, 2.82, 6.64, 0.37, 2.6, 1.7, 0.04, 33, 316, 47, 0.73, 89.2], '1 cup, chopped=91', { vitaminKUg: 101.6 }],
  [168462, 'Spinach, raw', 'SR Legacy', [23, 2.86, 3.63, 0.39, 2.2, 0.42, 0.06, 79, 558, 99, 2.71, 28.1], '1 cup=30', { vitaminKUg: 482.9, folateUg: 194 }],
  [170457, 'Tomatoes, red, ripe, raw, year round average', 'SR Legacy', [18, 0.88, 3.89, 0.2, 1.2, 2.63, 0.03, 5, 237, 10, 0.27, 13.7], '1 medium=123; 1 cherry=17'],
  [170393, 'Carrots, raw', 'SR Legacy', [41, 0.93, 9.58, 0.24, 2.8, 4.74, 0.04, 69, 320, 33, 0.3, 5.9], '1 medium=61', { vitaminAUg: 835 }],
  [168409, 'Cucumber, with peel, raw', 'SR Legacy', [15, 0.65, 3.63, 0.11, 0.5, 1.67, 0.04, 2, 147, 16, 0.28, 2.8], '1/2 cup, slices=52'],
  [169247, 'Lettuce, cos or romaine, raw', 'SR Legacy', [17, 1.23, 3.29, 0.3, 2.1, 1.19, 0.04, 8, 247, 33, 0.97, 4], '1 cup, shredded=47'],
  [170000, 'Onions, raw', 'SR Legacy', [40, 1.1, 9.34, 0.1, 1.7, 4.24, 0.04, 4, 146, 23, 0.21, 7.4], '1 medium=110'],
  [170108, 'Peppers, sweet, red, raw', 'SR Legacy', [31, 0.99, 6.03, 0.3, 2.1, 4.2, 0.03, 4, 211, 7, 0.43, 127.7], '1 medium=119'],
  [169251, 'Mushrooms, white, raw', 'SR Legacy', [22, 3.09, 3.26, 0.34, 1, 1.98, 0.05, 5, 318, 3, 0.5, 2.1], '1 cup, pieces=70'],
  // drinks
  [171890, 'Beverages, coffee, brewed, prepared with tap water', 'SR Legacy', [1, 0.12, 0, 0.02, 0, 0, 0, 2, 49, 2, 0.01, 0], '1 cup (8 fl oz)=237', { caffeineMg: 40, density: 1 }],
  [169098, 'Orange juice, raw', 'SR Legacy', [45, 0.7, 10.4, 0.2, 0.2, 8.4, 0.02, 1, 200, 11, 0.2, 50], '1 cup=248', { density: 1.04 }],
  [174168, 'Beverages, sports drink', 'SR Legacy', [24, 0, 6, 0, 0, 5.6, 0, 41, 11, 0, 0, 0], '1 bottle (20 fl oz)=591; 1 cup=240', { density: 1 }],
  [168746, 'Alcoholic beverage, beer, regular, all', 'SR Legacy', [43, 0.46, 3.55, 0, 0, 0, 0, 4, 27, 4, 0.02, 0], '1 can or bottle (12 fl oz)=356', { alcoholG: 3.9, density: 1.01 }],
  [173190, 'Alcoholic beverage, wine, table, red', 'SR Legacy', [85, 0.07, 2.61, 0, 0, 0.62, 0, 4, 127, 8, 0.46, 0], '1 glass (5 fl oz)=147', { alcoholG: 10.6, density: 0.99 }],
  // mixed dishes
  [2709215, 'Pizza, cheese, from restaurant or fast food, medium crust', 'Survey (FNDDS)', [268, 11.4, 32.5, 10.3, 2.3, 3.6, 4.6, 598, 184, 186, 2.5, 0.7], '1 slice=107'],
  [2708405, 'Spaghetti with tomato sauce and meatballs', 'Survey (FNDDS)', [165, 7.4, 19.6, 6, 2.1, 3.4, 1.9, 331, 262, 30, 1.5, 3], '1 cup=248'],
  [2707873, 'Burrito bowl with chicken, rice and beans', 'Survey (FNDDS)', [148, 9.2, 17.6, 4.4, 2.6, 1.1, 1.4, 352, 241, 42, 1.2, 4.1], '1 bowl=480'],
  [2708968, 'Caesar salad with chicken', 'Survey (FNDDS)', [129, 10.8, 4.2, 7.7, 1.2, 1.3, 1.7, 312, 230, 72, 0.9, 7.5], '1 salad=350'],
];

/** Branded products (Open Food Facts shape): [code, name, brand, core, servings, extra]. */
const BRANDED: [code: string, name: string, brand: string, core: Core, servings: string, extra?: Partial<Nutrients> & { density?: number }][] = [
  ['2000000000015', 'Whey protein, vanilla', 'Demo Nutrition', [380, 78, 8, 6, 1, 5, 3, 300, 500, 450, 1, 0], '1 scoop (30 g)=30'],
  ['2000000000022', 'Energy gel, citrus', 'Trailfuel', [250, 0, 62, 0, 0, 22, 0, 200, 40, 0, 0, 0], '1 gel (40 g)=40'],
  ['2000000000039', 'Oat & honey granola bar', 'Hillside', [471, 10, 64, 20, 6, 29, 2.5, 280, 330, 40, 2.7, 0], '1 bar (42 g)=42'],
  ['2000000000046', 'Chocolate peanut protein bar', 'Demo Nutrition', [380, 33, 38, 13, 9, 6, 6, 400, 300, 250, 3, 0], '1 bar (60 g)=60'],
  ['2000000000053', 'Oat drink, barista', 'Oatly-ish', [59, 1, 6.6, 3, 0.8, 4, 0.3, 40, 100, 120, 0, 0], '1 glass (250 ml)=250', { density: 1.03 }],
  ['2000000000060', 'Skyr, natural', 'Nordic Dairy', [63, 11, 4, 0.2, 0, 4, 0.1, 40, 150, 150, 0, 0], '1 pot (150 g)=150'],
  ['2000000000077', 'Electrolyte drink mix, lemon', 'Trailfuel', [380, 0, 94, 0, 0, 90, 0, 3300, 900, 0, 0, 0], '1 sachet (20 g)=20'],
];

const CORE_KEYS = ['kcal', 'proteinG', 'carbsG', 'fatG', 'fiberG', 'sugarG', 'saturatedFatG', 'sodiumMg', 'potassiumMg', 'calciumMg', 'ironMg', 'vitaminCMg'] as const;
const DETAIL: Record<DataType, FoodSourceDetail> = { Foundation: 'usda_foundation', 'SR Legacy': 'usda_sr', 'Survey (FNDDS)': 'usda_survey' };

function nutrients(core: Core, extra: (Partial<Nutrients> & { density?: number }) | undefined): Nutrients {
  const n: Nutrients = {};
  CORE_KEYS.forEach((k, i) => (n[k] = core[i]));
  const { density: _d, ...rest } = extra ?? {};
  return { ...n, ...rest };
}

const servingsOf = (s: string): FoodServing[] =>
  s.split(';').map((part) => {
    const [label, grams] = part.split('=');
    return { label: label!.trim(), grams: Number(grams) };
  });

export const DEMO_FOODS: ExternalFood[] = [
  ...GENERIC.map(([id, name, dataType, core, servings, extra]): ExternalFood => {
    const f: ExternalFood = { id: `usda:${id}`, source: 'usda', sourceDetail: DETAIL[dataType], verified: true, sourceId: String(id), name, dataType, per100g: nutrients(core, extra), servings: servingsOf(servings) };
    if (extra?.density) f.densityGPerMl = extra.density;
    return f;
  }),
  ...BRANDED.map(([code, name, brand, core, servings, extra]): ExternalFood => {
    const f: ExternalFood = { id: `off:${code}`, source: 'off', sourceDetail: 'off', verified: false, sourceId: code, name, brand, barcode: code, dataType: 'Open Food Facts', per100g: nutrients(core, extra), servings: servingsOf(servings) };
    if (extra?.density) f.densityGPerMl = extra.density;
    return f;
  }),
];

const byId = new Map(DEMO_FOODS.map((f) => [f.id, f]));

// ───────────────────────────── search ─────────────────────────────

const SYNONYMS: Record<string, string> = { toast: 'bread', yoghurt: 'yogurt', garbanzo: 'chickpea', prawn: 'shrimp', oatmeal: 'oat', porridge: 'oat', courgette: 'zucchini', fries: 'potato' };
const stem = (w: string) => {
  const s = w.length > 4 && w.endsWith('ies') ? `${w.slice(0, -3)}y` : w.length > 3 && w.endsWith('es') && !w.endsWith('ses') ? w.slice(0, -2) : w.length > 3 && w.endsWith('s') ? w.slice(0, -1) : w;
  return SYNONYMS[s] ?? s;
};
const words = (s: string) => s.toLowerCase().split(/[^a-z0-9%]+/).filter(Boolean).map(stem);

/** Every query word must prefix-match a word of the name/brand; earlier and shorter names rank higher. */
function score(f: ExternalFood, q: string[]): number {
  const name = words(f.name);
  const all = [...name, ...words(f.brand ?? '')];
  let s = 0;
  for (const t of q) {
    const i = all.findIndex((w) => w.startsWith(t) || (t.length > 3 && t.startsWith(w) && w.length > 3));
    if (i < 0) return 0;
    s += i === 0 ? 10 : i < name.length ? 5 - Math.min(i, 4) * 0.5 : 2;
  }
  return s - name.length * 0.1;
}

function search(foods: ExternalFood[], query: string, pageSize: number, page: number): { foods: ExternalFood[]; hasMore: boolean } {
  const q = words(query);
  if (!q.length) return { foods: [], hasMore: false };
  const hits = foods
    .map((f) => ({ f, s: score(f, q) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || a.f.name.localeCompare(b.f.name))
    .map((x) => x.f);
  const start = (page - 1) * pageSize;
  return { foods: hits.slice(start, start + pageSize), hasMore: hits.length > start + pageSize };
}

const GENERIC_TYPES = new Set(['Foundation', 'SR Legacy', 'Survey (FNDDS)']);

/** Stand-in for fdcSearch: the catalog's USDA foods (generic data types only; there are no branded USDA foods here). */
export function demoFdcSearch(q: { query: string; dataTypes: string[]; pageSize: number; page: number }) {
  const pool = DEMO_FOODS.filter((f) => f.source === 'usda' && q.dataTypes.includes(f.dataType ?? '') && GENERIC_TYPES.has(f.dataType ?? ''));
  return search(pool, q.query, q.pageSize, q.page);
}

export const demoFdcFood = (fdcId: string): ExternalFood | undefined => byId.get(`usda:${fdcId}`);

export function demoOffSearch(q: { query: string; pageSize: number; page: number }) {
  return search(
    DEMO_FOODS.filter((f) => f.source === 'off'),
    q.query,
    q.pageSize,
    q.page,
  );
}

export const demoOffProduct = (code: string): ExternalFood | null => byId.get(`off:${code}`) ?? null;
