/**
 * External food databases (docs/NUTRITION.md → Food database).
 *
 *  - USDA FoodData Central: the primary source. Key from the optional `FDC_API_KEY` secret, else the
 *    shared `DEMO_KEY` (heavily rate limited: ~30 requests/hour per IP). Foundation / SR Legacy /
 *    Survey (FNDDS) are lab data ("verified"); Branded is label data. Nutrients are per 100 g for all
 *    of them, mapped from FDC nutrient numbers.
 *  - Open Food Facts: no key; barcode lookups and branded/packaged products worldwide.
 *
 * Nothing here is required: callers turn failures into source statuses (search) or a 502
 * `upstream_unavailable` (lookups), and manual entry always works. `fetch` is read from globalThis at
 * call time so tests can stub it — tests never reach the network.
 *
 * DEMO_MODE: every source function answers from the offline catalog (food-catalog.ts) instead —
 * no network, no key, deterministic results for dev, e2e and screenshots.
 */
import { NUTRIENT_KEYS, type Food, type FoodServing, type FoodSourceDetail, type NutrientKey, type Nutrients } from '@cadence/core/domain';
import { isDemo } from '../env';
import { ApiError } from '../lib/http';
import { demoFdcFood, demoFdcSearch, demoOffProduct, demoOffSearch } from './food-catalog';

const FDC_BASE = 'https://api.nal.usda.gov/fdc/v1';
const OFF_BASE = 'https://world.openfoodfacts.org';
/** OFF asks API clients to identify themselves; generic on purpose (no personal contact details). */
const USER_AGENT = 'Hermes-nutrition/1.0 (self-hosted training app)';
const TIMEOUT_MS = 8000;

export type ExternalFood = Omit<Food, 'createdAt' | 'updatedAt' | 'lastUsed'>;

/** A failed upstream call; `code` is surfaced in search source statuses. */
export class UpstreamError extends Error {
  constructor(
    public readonly code: 'rate_limited' | 'timeout' | 'unavailable' | 'not_found' | 'bad_response',
    message: string,
  ) {
    super(message);
  }
}

export const toApiError = (e: unknown, what: string): ApiError =>
  e instanceof UpstreamError && e.code === 'not_found'
    ? new ApiError(404, 'not_found', `${what} not found`)
    : new ApiError(502, 'upstream_unavailable', `${what}: ${e instanceof Error ? e.message : 'lookup failed'}. Try again later, or enter the food by hand (custom food / quick add).`);

async function getJson<T>(url: string, init: RequestInit = {}): Promise<T> {
  let res: Response;
  try {
    res = await globalThis.fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (e) {
    const timeout = e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError');
    throw new UpstreamError(timeout ? 'timeout' : 'unavailable', timeout ? 'timed out' : 'network error');
  }
  if (res.status === 404) throw new UpstreamError('not_found', 'not found');
  if (res.status === 429) throw new UpstreamError('rate_limited', 'rate limited (set the FDC_API_KEY secret for a higher USDA limit)');
  if (!res.ok) throw new UpstreamError('unavailable', `HTTP ${res.status}`);
  try {
    return (await res.json()) as T;
  } catch {
    throw new UpstreamError('bad_response', 'unreadable response');
  }
}

const r = (x: number, dp = 3) => Math.round(x * 10 ** dp) / 10 ** dp;

/** "GREEK NONFAT YOGURT" → "Greek nonfat yogurt" (branded USDA names are all caps). */
function tidyName(s: string): string {
  const t = s.trim().replace(/\s+/g, ' ');
  return /[a-z]/.test(t) ? t : t.charAt(0) + t.slice(1).toLowerCase();
}

const unitOf = (k: NutrientKey): 'kcal' | 'g' | 'mg' | 'ug' => (k === 'kcal' ? 'kcal' : k.endsWith('Mg') ? 'mg' : k.endsWith('Ug') ? 'ug' : 'g');

/** Convert an amount in `from` (FDC unit names: G, MG, UG/µg, KCAL, kJ, IU) to the key's unit. */
function convert(value: number, from: string, k: NutrientKey): number | undefined {
  // FDC writes µg with the micro sign (U+00B5); accept the Greek mu (U+03BC) and "mcg" too
  const f = from.trim().toLowerCase().replace(/[\u00b5\u03bc]/g, 'u').replace(/^mcg$/, 'ug');
  const to = unitOf(k);
  if (to === 'kcal') return f === 'kcal' ? value : f === 'kj' ? value / 4.184 : undefined;
  const grams = f === 'g' ? value : f === 'mg' ? value / 1000 : f === 'ug' ? value / 1e6 : undefined;
  if (grams === undefined) {
    // IU only for vitamin D (1 µg = 40 IU); vitamin A IU can't be converted to RAE reliably
    return f === 'iu' && k === 'vitaminDUg' ? value / 40 : undefined;
  }
  return to === 'g' ? grams : to === 'mg' ? grams * 1000 : grams * 1e6;
}

// ───────────────────────────── USDA FoodData Central ─────────────────────────────

/** FDC nutrient numbers per field, in order of preference. */
const FDC_NUMBERS: Record<NutrientKey, string[]> = {
  kcal: ['208', '958', '957', '268'], // Energy kcal, Atwater specific, Atwater general, Energy kJ
  proteinG: ['203'],
  carbsG: ['205', '205.2'], // by difference, by summation
  fatG: ['204', '298'],
  fiberG: ['291'],
  sugarG: ['269', '269.3'],
  saturatedFatG: ['606'],
  transFatG: ['605'],
  monoFatG: ['645'],
  polyFatG: ['646'],
  cholesterolMg: ['601'],
  sodiumMg: ['307'],
  potassiumMg: ['306'],
  calciumMg: ['301'],
  ironMg: ['303'],
  magnesiumMg: ['304'],
  zincMg: ['309'],
  vitaminAUg: ['320'], // RAE
  vitaminCMg: ['401'],
  vitaminDUg: ['328', '324'], // D2+D3 µg, IU
  vitaminEMg: ['323'], // alpha-tocopherol
  vitaminKUg: ['430'], // phylloquinone
  vitaminB6Mg: ['415'],
  vitaminB12Ug: ['418'],
  folateUg: ['435', '417'], // DFE, total
  caffeineMg: ['262'],
  alcoholG: ['221'],
};

interface FdcNutrientRaw {
  // search results
  nutrientNumber?: string;
  unitName?: string;
  value?: number;
  // details
  nutrient?: { number?: string; unitName?: string };
  amount?: number;
}

export function mapFdcNutrients(list: FdcNutrientRaw[] | undefined): Nutrients {
  const byNumber = new Map<string, { value: number; unit: string }>();
  for (const n of list ?? []) {
    const number = n.nutrientNumber ?? n.nutrient?.number;
    const value = n.value ?? n.amount;
    const unit = n.unitName ?? n.nutrient?.unitName;
    if (number && typeof value === 'number' && Number.isFinite(value) && unit && !byNumber.has(number)) byNumber.set(number, { value, unit });
  }
  const out: Nutrients = {};
  for (const k of NUTRIENT_KEYS) {
    for (const num of FDC_NUMBERS[k]) {
      const hit = byNumber.get(num);
      if (!hit) continue;
      const v = convert(hit.value, hit.unit, k);
      if (v !== undefined && v >= 0) {
        out[k] = r(v);
        break;
      }
    }
  }
  return out;
}

interface FdcFood {
  fdcId: number;
  description: string;
  dataType?: string;
  brandOwner?: string;
  brandName?: string;
  gtinUpc?: string;
  servingSize?: number;
  servingSizeUnit?: string;
  householdServingFullText?: string;
  foodNutrients?: FdcNutrientRaw[];
  foodMeasures?: { disseminationText?: string; gramWeight?: number; rank?: number }[];
  foodPortions?: { amount?: number; gramWeight?: number; modifier?: string; portionDescription?: string; measureUnit?: { name?: string } }[];
}

function fdcDetail(dataType: string | undefined): FoodSourceDetail {
  const t = (dataType ?? '').toLowerCase();
  if (t.startsWith('foundation')) return 'usda_foundation';
  if (t.startsWith('sr')) return 'usda_sr';
  if (t.startsWith('survey')) return 'usda_survey';
  return 'usda_branded';
}

function fdcServings(f: FdcFood): FoodServing[] {
  const out: FoodServing[] = [];
  const add = (label: string | undefined, grams: number | undefined) => {
    const l = label?.trim().replace(/\s+/g, ' ');
    if (!l || !grams || grams <= 0 || /quantity not specified/i.test(l)) return;
    if (!out.some((s) => s.label.toLowerCase() === l.toLowerCase())) out.push({ label: l.slice(0, 80), grams: r(grams, 1) });
  };
  // Branded: the label serving
  const unit = (f.servingSizeUnit ?? '').toLowerCase();
  if (f.servingSize && (unit === 'g' || unit === 'grm' || unit === 'ml' || unit === 'mlt')) {
    const size = `${r(f.servingSize, 1)} ${unit.startsWith('m') ? 'ml' : 'g'}`;
    add(f.householdServingFullText ? `${f.householdServingFullText} (${size})` : `1 serving (${size})`, f.servingSize);
  }
  for (const p of f.foodPortions ?? []) {
    const unitName = p.measureUnit?.name && p.measureUnit.name !== 'undetermined' ? p.measureUnit.name : '';
    const label = p.portionDescription || [p.amount ?? 1, unitName, p.modifier].filter((x) => x !== '' && x !== undefined).join(' ');
    add(label, p.gramWeight);
  }
  for (const m of [...(f.foodMeasures ?? [])].sort((a, b) => (a.rank ?? 99) - (b.rank ?? 99))) add(m.disseminationText, m.gramWeight);
  return out.slice(0, 12);
}

export function mapFdcFood(f: FdcFood): ExternalFood {
  const detail = fdcDetail(f.dataType);
  const food: ExternalFood = {
    id: `usda:${f.fdcId}`,
    source: 'usda',
    sourceDetail: detail,
    verified: detail !== 'usda_branded',
    sourceId: String(f.fdcId),
    name: tidyName(f.description),
    dataType: f.dataType,
    per100g: mapFdcNutrients(f.foodNutrients),
    servings: fdcServings(f),
  };
  const brand = f.brandName || f.brandOwner;
  if (brand) food.brand = tidyName(brand);
  if (f.gtinUpc && /^\d{6,14}$/.test(f.gtinUpc)) food.barcode = f.gtinUpc;
  if (!food.dataType) delete food.dataType;
  return food;
}

const fdcKey = (env: Env) => (env as { FDC_API_KEY?: string }).FDC_API_KEY || 'DEMO_KEY';

export const FDC_GENERIC = ['Foundation', 'SR Legacy', 'Survey (FNDDS)'];
export const FDC_BRANDED = ['Branded'];

export async function fdcSearch(env: Env, q: { query: string; dataTypes: string[]; pageSize: number; page: number }): Promise<{ foods: ExternalFood[]; hasMore: boolean }> {
  if (isDemo(env)) return structuredClone(demoFdcSearch(q));
  const body = await getJson<{ foods?: FdcFood[]; totalPages?: number; currentPage?: number }>(`${FDC_BASE}/foods/search?api_key=${encodeURIComponent(fdcKey(env))}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ query: q.query, dataType: q.dataTypes, pageSize: q.pageSize, pageNumber: q.page }),
  });
  const foods = (body.foods ?? []).filter((f) => f && typeof f.fdcId === 'number' && f.description).map(mapFdcFood);
  return { foods, hasMore: (body.totalPages ?? 0) > q.page };
}

export async function fdcFood(env: Env, fdcId: string): Promise<ExternalFood> {
  if (isDemo(env)) {
    const f = demoFdcFood(fdcId);
    if (!f) throw new UpstreamError('not_found', 'not found');
    return structuredClone(f);
  }
  const f = await getJson<FdcFood>(`${FDC_BASE}/food/${encodeURIComponent(fdcId)}?api_key=${encodeURIComponent(fdcKey(env))}`, { headers: { accept: 'application/json' } });
  if (!f || typeof f.fdcId !== 'number') throw new UpstreamError('bad_response', 'unexpected USDA response');
  return mapFdcFood(f);
}

// ───────────────────────────── Open Food Facts ─────────────────────────────

/** OFF `_100g` values are in grams for mass nutrients; kcal for energy-kcal. */
const OFF_KEYS: Partial<Record<NutrientKey, string>> = {
  proteinG: 'proteins',
  carbsG: 'carbohydrates',
  fatG: 'fat',
  fiberG: 'fiber',
  sugarG: 'sugars',
  saturatedFatG: 'saturated-fat',
  transFatG: 'trans-fat',
  monoFatG: 'monounsaturated-fat',
  polyFatG: 'polyunsaturated-fat',
  cholesterolMg: 'cholesterol',
  sodiumMg: 'sodium',
  potassiumMg: 'potassium',
  calciumMg: 'calcium',
  ironMg: 'iron',
  magnesiumMg: 'magnesium',
  zincMg: 'zinc',
  vitaminAUg: 'vitamin-a',
  vitaminCMg: 'vitamin-c',
  vitaminDUg: 'vitamin-d',
  vitaminEMg: 'vitamin-e',
  vitaminKUg: 'vitamin-k',
  vitaminB6Mg: 'vitamin-b6',
  vitaminB12Ug: 'vitamin-b12',
  folateUg: 'vitamin-b9',
  caffeineMg: 'caffeine',
};

interface OffProduct {
  code?: string;
  product_name?: string;
  product_name_en?: string;
  generic_name?: string;
  brands?: string;
  nutriments?: Record<string, number | string | undefined>;
  serving_size?: string;
  serving_quantity?: number | string;
  serving_quantity_unit?: string;
}

const OFF_FIELDS = 'code,product_name,product_name_en,generic_name,brands,nutriments,serving_size,serving_quantity,serving_quantity_unit';

export function mapOffProduct(p: OffProduct): ExternalFood | null {
  const name = (p.product_name_en || p.product_name || p.generic_name || '').trim();
  const code = (p.code ?? '').trim();
  if (!name || !/^\d{6,14}$/.test(code)) return null;
  const num = (k: string): number | undefined => {
    const v = p.nutriments?.[`${k}_100g`];
    const n = typeof v === 'string' ? Number(v) : v;
    return typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : undefined;
  };
  const per100g: Nutrients = {};
  const kcal = num('energy-kcal');
  const kj = num('energy-kj') ?? num('energy'); // OFF's bare `energy` is kJ
  if (kcal !== undefined) per100g.kcal = r(kcal, 1);
  else if (kj !== undefined) per100g.kcal = r(kj / 4.184, 1);
  for (const [k, off] of Object.entries(OFF_KEYS) as [NutrientKey, string][]) {
    const v = num(off);
    if (v !== undefined) per100g[k] = r(convert(v, 'g', k)!);
  }
  if (per100g.sodiumMg === undefined && num('salt') !== undefined) per100g.sodiumMg = r((num('salt')! / 2.5) * 1000);
  const alcohol = num('alcohol'); // % vol → g per 100 ml
  if (alcohol !== undefined) per100g.alcoholG = r(alcohol * 0.789, 2);
  if (per100g.kcal === undefined && per100g.proteinG === undefined && per100g.carbsG === undefined && per100g.fatG === undefined) return null;

  const servings: FoodServing[] = [];
  const sq = typeof p.serving_quantity === 'string' ? Number(p.serving_quantity) : p.serving_quantity;
  if (typeof sq === 'number' && Number.isFinite(sq) && sq > 0) servings.push({ label: (p.serving_size?.trim() || `1 serving (${sq} g)`).slice(0, 80), grams: r(sq, 1) });
  const food: ExternalFood = {
    id: `off:${code}`,
    source: 'off',
    sourceDetail: 'off',
    verified: false,
    sourceId: code,
    name: name.slice(0, 200),
    barcode: code,
    dataType: 'Open Food Facts',
    per100g,
    servings,
  };
  const brand = p.brands?.split(',')[0]?.trim();
  if (brand) food.brand = brand.slice(0, 120);
  return food;
}

export async function offProduct(env: Env, code: string): Promise<ExternalFood | null> {
  if (isDemo(env)) return structuredClone(demoOffProduct(code));
  type OffResponse = { status?: number; product?: OffProduct };
  const body: OffResponse = await getJson<OffResponse>(`${OFF_BASE}/api/v2/product/${encodeURIComponent(code)}.json?fields=${OFF_FIELDS}`, {
    headers: { 'user-agent': USER_AGENT, accept: 'application/json' },
  }).catch((e) => {
    if (e instanceof UpstreamError && e.code === 'not_found') return { status: 0 } as OffResponse;
    throw e;
  });
  if (body.status !== 1 || !body.product) return null;
  return mapOffProduct({ ...body.product, code: body.product.code || code });
}

export async function offSearch(env: Env, q: { query: string; pageSize: number; page: number }): Promise<{ foods: ExternalFood[]; hasMore: boolean }> {
  if (isDemo(env)) return structuredClone(demoOffSearch(q));
  const qs = new URLSearchParams({ search_terms: q.query, search_simple: '1', action: 'process', json: '1', page_size: String(q.pageSize), page: String(q.page), fields: OFF_FIELDS });
  const body = await getJson<{ products?: OffProduct[]; count?: number | string }>(`${OFF_BASE}/cgi/search.pl?${qs}`, { headers: { 'user-agent': USER_AGENT, accept: 'application/json' } });
  const foods = (body.products ?? []).map(mapOffProduct).filter((f): f is ExternalFood => f !== null);
  return { foods, hasMore: Number(body.count ?? 0) > q.page * q.pageSize };
}

// ───────────────────────────── ids & barcodes ─────────────────────────────

/** `usda:<fdcId>` / `off:<code>` / `food_…` → where it lives. */
export function parseFoodId(id: string): { kind: 'usda' | 'off'; ref: string } | { kind: 'custom' } | null {
  const m = /^(usda|off):(\d{1,14})$/.exec(id);
  if (m) return { kind: m[1] as 'usda' | 'off', ref: m[2] };
  return /^food_[a-z0-9]+$/.test(id) ? { kind: 'custom' } : null;
}

/** Equivalent forms of a retail barcode (UPC-A ⇄ EAN-13 with a leading 0, GTIN-14 padding). */
export function barcodeVariants(code: string): string[] {
  const bare = code.replace(/^0+/, '') || '0';
  const out = new Set([code, bare]);
  for (const len of [12, 13, 14]) if (bare.length <= len) out.add(bare.padStart(len, '0'));
  return [...out];
}
