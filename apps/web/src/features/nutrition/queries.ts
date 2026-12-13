/**
 * Nutrition data layer (docs/NUTRITION.md §3): every TanStack query and mutation of the diary,
 * foods, saved meals, targets and water. Keys live under ['nutrition', …] so one invalidation
 * refreshes the diary, the trend pages (features/nutrition/trendQueries.ts) and the Today card
 * (`qk.today` carries the snapshot).
 *
 * Diary mutations are optimistic: they rewrite every cached day (`patchDays`), roll back on error
 * and refetch once the last overlapping mutation settles. Destructive actions show an Undo toast
 * (no confirms anywhere), wired in `useDiaryActions`.
 */
import { keepPreviousData, useInfiniteQuery, useMutation, useQuery, useQueryClient, type QueryClient, type QueryKey } from '@tanstack/react-query';
import type {
  CustomFoodInput,
  Food,
  FoodEntry,
  FoodEntryInput,
  FoodEntryPatch,
  FoodItem,
  FoodItemInput,
  FoodSearchResponse,
  LocalDate,
  MealSlot,
  Nutrients,
  NutritionDay,
  NutritionTargets,
  NutritionTargetsInput,
  SavedMeal,
  SavedMealInput,
} from '@cadence/core';
import { roundNutrients, scaleNutrients, withKcal } from '@cadence/core/metrics';
import { api, call } from '@/lib/api';
import { qk } from '@/lib/query';
import { toast } from '@/ui/toast';
import { MEAL_LABEL, plural, previewNutrients, recomputeDay, reportionEntry, shortDate, withWater } from './model';

// ───────────────────────────── keys ─────────────────────────────

export const nk = {
  all: ['nutrition'] as const,
  days: ['nutrition', 'day'] as const,
  day: (date: LocalDate) => ['nutrition', 'day', date] as const,
  recent: ['nutrition', 'foods', 'recent'] as const,
  search: (q: string) => ['nutrition', 'foods', 'search', q] as const,
  barcode: (code: string) => ['nutrition', 'foods', 'barcode', code] as const,
  custom: ['nutrition', 'foods', 'custom'] as const,
  food: (id: string) => ['nutrition', 'foods', 'detail', id] as const,
  meals: ['nutrition', 'meals'] as const,
  meal: (id: string) => ['nutrition', 'meals', id] as const,
  targets: (date?: LocalDate) => ['nutrition', 'targets', date ?? 'today'] as const,
};

/** Mutation key shared by optimistic diary edits so overlapping ones can see each other. */
const DIARY_KEY = ['nutrition', 'diary-edit'] as const;

// ───────────────────────────── queries ─────────────────────────────

export const dayQuery = (date: LocalDate) => ({
  queryKey: nk.day(date),
  queryFn: () => call(api.nutrition.day[':date'].$get({ param: { date } })) as Promise<NutritionDay>,
  staleTime: 15_000,
});

export function useNutritionDay(date: LocalDate, enabled = true) {
  return useQuery({ ...dayQuery(date), enabled, placeholderData: (prev) => (prev && prev.date === date ? prev : undefined) });
}

/** Prefetch neighbours so ← / → feel instant. */
export function usePrefetchDay() {
  const qc = useQueryClient();
  return (date: LocalDate) => void qc.prefetchQuery(dayQuery(date));
}

export function useRecentFoods() {
  return useQuery({
    queryKey: nk.recent,
    queryFn: () => call(api.nutrition.foods.recent.$get({ query: { limit: '50' } })) as Promise<{ recent: Food[]; frequent: Food[] }>,
    staleTime: 60_000,
  });
}

/** Database search (stored + USDA + OFF), paginated 20 at a time. */
export function useFoodSearch(q: string, enabled = true) {
  return useInfiniteQuery({
    queryKey: nk.search(q),
    enabled: enabled && q.trim().length >= 2,
    initialPageParam: 1,
    queryFn: ({ pageParam, signal }) =>
      call(api.nutrition.foods.search.$get({ query: { q: q.trim(), page: String(pageParam), limit: '20' } }, { init: { signal } })) as Promise<FoodSearchResponse>,
    getNextPageParam: (last) => (last.hasMore ? last.page + 1 : undefined),
    staleTime: 5 * 60_000,
    placeholderData: keepPreviousData,
  });
}

/** Barcode lookup (custom → OFF → USDA branded). Resolves null on 404. */
export function useBarcode(code: string | null) {
  return useQuery({
    queryKey: nk.barcode(code ?? ''),
    enabled: !!code,
    queryFn: async () => {
      try {
        return (await call(api.nutrition.foods.barcode[':code'].$get({ param: { code: code! } }))) as Food;
      } catch (e) {
        if ((e as { status?: number }).status === 404) return null;
        throw e;
      }
    },
    staleTime: 10 * 60_000,
  });
}

export function useCustomFoods() {
  return useQuery({
    queryKey: nk.custom,
    queryFn: async () => ((await call(api.nutrition.foods.$get({ query: {} }))) as { foods: Food[] }).foods,
    staleTime: 60_000,
  });
}

export function useFood(id: string | undefined) {
  return useQuery({
    queryKey: nk.food(id ?? ''),
    enabled: !!id,
    queryFn: () => call(api.nutrition.foods[':id'].$get({ param: { id: id! }, query: {} })) as Promise<Food>,
    staleTime: 5 * 60_000,
  });
}

/** Full food (servings, all nutrients). Search hits are complete enough to log; this refreshes details. */
export const fetchFood = (qc: QueryClient, id: string) =>
  qc.fetchQuery({ queryKey: nk.food(id), queryFn: () => call(api.nutrition.foods[':id'].$get({ param: { id }, query: {} })) as Promise<Food>, staleTime: 5 * 60_000 });

export function useSavedMeals() {
  return useQuery({
    queryKey: nk.meals,
    queryFn: async () => ((await call(api.nutrition.meals.$get())) as { meals: SavedMeal[] }).meals,
    staleTime: 60_000,
  });
}

export function useSavedMeal(id: string | undefined) {
  const qc = useQueryClient();
  return useQuery({
    queryKey: nk.meal(id ?? ''),
    enabled: !!id,
    queryFn: () => call(api.nutrition.meals[':id'].$get({ param: { id: id! } })) as Promise<SavedMeal>,
    initialData: () => qc.getQueryData<SavedMeal[]>(nk.meals)?.find((m) => m.id === id),
    staleTime: 30_000,
  });
}

export function useTargets(date?: LocalDate) {
  return useQuery({
    queryKey: nk.targets(date),
    queryFn: () => call(api.nutrition.targets.$get({ query: date ? { date } : {} })) as Promise<NutritionTargets>,
    staleTime: 60_000,
  });
}

// ───────────────────────────── optimistic machinery ─────────────────────────────

type Snapshot = Array<[QueryKey, unknown]>;

/** Rewrite every cached day (return undefined to leave a day as is). Returns the snapshot for rollback. */
export async function patchDays(qc: QueryClient, fn: (day: NutritionDay) => NutritionDay | undefined): Promise<Snapshot> {
  await qc.cancelQueries({ queryKey: nk.days });
  const snap: Snapshot = [];
  for (const [key, data] of qc.getQueriesData<NutritionDay>({ queryKey: nk.days })) {
    if (!data) continue;
    const next = fn(data);
    if (!next || next === data) continue;
    snap.push([key, data]);
    qc.setQueryData(key, next);
  }
  return snap;
}

const restore = (qc: QueryClient, snap: Snapshot | undefined) => snap?.forEach(([k, d]) => qc.setQueryData(k, d));

/** Refetch nutrition + Today once the last overlapping diary mutation settles. */
function settle(qc: QueryClient) {
  if (qc.isMutating({ mutationKey: DIARY_KEY }) > 1) return Promise.resolve();
  return Promise.all([qc.invalidateQueries({ queryKey: nk.all }), qc.invalidateQueries({ queryKey: qk.today }), qc.invalidateQueries({ queryKey: qk.calendar.all })]);
}

/** Apply a list transform to the entries of every cached day (entries may enter or leave a day by date). */
function editEntries(qc: QueryClient, fn: (all: FoodEntry[]) => FoodEntry[], pool: FoodEntry[] = []) {
  return patchDays(qc, (day) => {
    const cur = day.meals.flatMap((m) => m.entries);
    const next = fn([...cur, ...pool.filter((p) => p.date === day.date && !cur.some((c) => c.id === p.id))]).filter((e) => e.date === day.date);
    if (next.length === cur.length && next.every((e, i) => e === cur[i])) return undefined;
    return recomputeDay(day, next);
  });
}

let tmpSeq = 0;
const now = () => new Date().toISOString();
const hhmm = () => {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

/** A local stand-in for an entry about to be created (replaced by the server's on success). */
export function tempEntry(p: { date: LocalDate; meal: MealSlot; food?: Food; quantity?: number; unit?: string; quick?: { name?: string; nutrients: Nutrients } }): FoodEntry {
  const base = { id: `tmp_${++tmpSeq}`, date: p.date, meal: p.meal, estimated: false, reviewedAt: now(), createdAt: now(), updatedAt: now(), time: hhmm() };
  if (p.quick) {
    return { ...base, kind: 'quick', name: p.quick.name || 'Quick add', quantity: 1, unit: 'serving', nutrients: roundNutrients(withKcal(p.quick.nutrients)), source: 'quick_add' };
  }
  const f = p.food!;
  const portion = previewNutrients(f, p.quantity ?? 1, p.unit ?? 'g');
  return {
    ...base,
    kind: 'food',
    foodId: f.id,
    name: f.name,
    ...(f.brand ? { brand: f.brand } : {}),
    quantity: p.quantity ?? 1,
    unit: p.unit ?? 'g',
    ...(portion?.grams != null ? { grams: portion.grams } : {}),
    nutrients: portion?.nutrients ?? {},
    food: { source: f.source, sourceDetail: f.sourceDetail, per100g: f.per100g, servings: f.servings, ...(f.servingOnly ? { servingOnly: true } : {}), ...(f.densityGPerMl ? { densityGPerMl: f.densityGPerMl } : {}) },
    source: 'manual',
  };
}

// ───────────────────────────── raw calls ─────────────────────────────

const post = {
  entries: (entries: FoodEntryInput[]) => call(api.nutrition.entries.$post({ json: { entries } })) as Promise<{ entries: FoodEntry[] }>,
  patch: (id: string, patch: FoodEntryPatch) => call(api.nutrition.entries[':id'].$patch({ param: { id }, json: patch })) as Promise<FoodEntry>,
  del: (ids: string[]) => call(api.nutrition.entries.delete.$post({ json: { ids } })) as Promise<{ deleted: FoodEntry[] }>,
  clear: (from: { date: LocalDate; meal?: MealSlot }) => call(api.nutrition.entries.delete.$post({ json: { from } })) as Promise<{ deleted: FoodEntry[] }>,
  restore: (entries: FoodEntry[]) => call(api.nutrition.entries.restore.$post({ json: { entries } as never })) as Promise<{ entries: FoodEntry[] }>,
  move: (body: { ids: string[] } | { from: { date: LocalDate; meal?: MealSlot } }, to: { date?: LocalDate; meal?: MealSlot }) =>
    call(api.nutrition.entries.move.$post({ json: { ...body, to } as never })) as Promise<{ entries: FoodEntry[]; previous: { id: string; date: LocalDate; meal: MealSlot }[] }>,
  copy: (body: { ids: string[] } | { from: { date: LocalDate; meal?: MealSlot } }, to: { date: LocalDate; meal?: MealSlot }) =>
    call(api.nutrition.entries.copy.$post({ json: { ...body, to } as never })) as Promise<{ entries: FoodEntry[] }>,
  review: (body: { ids?: string[]; date?: LocalDate; reviewed?: boolean }) => call(api.nutrition.entries.review.$post({ json: body as never })) as Promise<{ changed: number; reviewed: boolean }>,
};

// ───────────────────────────── diary mutations ─────────────────────────────

export interface AddEntriesVars {
  inputs: FoodEntryInput[];
  /** Optimistic stand-ins, same order as inputs. */
  temps?: FoodEntry[];
}

export function useAddEntries() {
  const qc = useQueryClient();
  return useMutation({
    mutationKey: DIARY_KEY,
    mutationFn: ({ inputs }: AddEntriesVars) => post.entries(inputs),
    onMutate: async ({ temps }) => ({ snap: temps?.length ? await editEntries(qc, (all) => all, temps) : [] }),
    onError: (e, _v, ctx) => {
      restore(qc, ctx?.snap);
      toast.error(`Couldn't add: ${(e as Error).message}`);
    },
    onSuccess: async (res, { temps }) => {
      const ids = new Set(temps?.map((t) => t.id));
      await editEntries(qc, (all) => all.filter((e) => !ids.has(e.id)), res.entries);
      qc.invalidateQueries({ queryKey: nk.recent });
    },
    onSettled: () => settle(qc),
  });
}

export function usePatchEntry() {
  const qc = useQueryClient();
  return useMutation({
    mutationKey: DIARY_KEY,
    mutationFn: ({ id, patch }: { id: string; patch: FoodEntryPatch; entry?: FoodEntry }) => post.patch(id, patch),
    onMutate: async ({ id, patch, entry }) => {
      const at = now();
      const apply = (e: FoodEntry): FoodEntry => {
        let n: FoodEntry = { ...e, updatedAt: at };
        if (patch.quantity != null || patch.unit != null) n = reportionEntry(n, patch.quantity ?? e.quantity, patch.unit ?? e.unit);
        if (patch.date) n.date = patch.date;
        if (patch.meal) n.meal = patch.meal;
        if (patch.name) n.name = patch.name;
        if (patch.nutrients) n.nutrients = roundNutrients(withKcal(patch.nutrients));
        if (patch.reviewed !== undefined) n.reviewedAt = patch.reviewed ? (e.reviewedAt ?? at) : null;
        else n.reviewedAt = e.reviewedAt ?? at; // editing in the app is the review
        return n;
      };
      // An entry moving to a day that is cached but doesn't hold it yet: seed it from `entry`.
      const pool = entry ? [apply(entry)] : [];
      const snap = await editEntries(qc, (all) => all.map((e) => (e.id === id ? apply(e) : e)), pool);
      return { snap };
    },
    onError: (e, _v, ctx) => {
      restore(qc, ctx?.snap);
      toast.error(`Couldn't save: ${(e as Error).message}`);
    },
    onSuccess: (saved) => void editEntries(qc, (all) => all.map((e) => (e.id === saved.id ? saved : e)), [saved]),
    onSettled: () => settle(qc),
  });
}

export function useDeleteEntries() {
  const qc = useQueryClient();
  return useMutation({
    mutationKey: DIARY_KEY,
    mutationFn: (sel: { ids: string[] } | { from: { date: LocalDate; meal?: MealSlot } }) => ('ids' in sel ? post.del(sel.ids) : post.clear(sel.from)),
    onMutate: async (sel) => ({
      snap: await editEntries(qc, (all) => all.filter((e) => ('ids' in sel ? !sel.ids.includes(e.id) : !(e.date === sel.from.date && (!sel.from.meal || e.meal === sel.from.meal))))),
    }),
    onError: (e, _v, ctx) => {
      restore(qc, ctx?.snap);
      toast.error(`Couldn't delete: ${(e as Error).message}`);
    },
    onSettled: () => settle(qc),
  });
}

export function useRestoreEntries() {
  const qc = useQueryClient();
  return useMutation({
    mutationKey: DIARY_KEY,
    mutationFn: (entries: FoodEntry[]) => post.restore(entries),
    onMutate: async (entries) => ({ snap: await editEntries(qc, (all) => all, entries) }),
    onError: (e, _v, ctx) => {
      restore(qc, ctx?.snap);
      toast.error(`Couldn't undo: ${(e as Error).message}`);
    },
    onSettled: () => settle(qc),
  });
}

export function useReviewEntries() {
  const qc = useQueryClient();
  return useMutation({
    mutationKey: DIARY_KEY,
    mutationFn: (body: { ids?: string[]; date?: LocalDate; reviewed?: boolean }) => post.review(body),
    onMutate: async ({ ids, date, reviewed = true }) => {
      const at = now();
      const hit = (e: FoodEntry) => (ids ? ids.includes(e.id) : e.date === date);
      return { snap: await editEntries(qc, (all) => all.map((e) => (hit(e) ? { ...e, reviewedAt: reviewed ? (e.reviewedAt ?? at) : null } : e))) };
    },
    onError: (e, _v, ctx) => {
      restore(qc, ctx?.snap);
      toast.error(`Couldn't update: ${(e as Error).message}`);
    },
    onSettled: () => settle(qc),
  });
}

type Sel = { ids: string[] } | { from: { date: LocalDate; meal?: MealSlot } };

export function useMoveEntries() {
  const qc = useQueryClient();
  return useMutation({
    mutationKey: DIARY_KEY,
    mutationFn: ({ sel, to }: { sel: Sel; to: { date?: LocalDate; meal?: MealSlot }; entries?: FoodEntry[] }) => post.move(sel, to),
    onMutate: async ({ sel, to, entries }) => {
      const hit = (e: FoodEntry) => ('ids' in sel ? sel.ids.includes(e.id) : e.date === sel.from.date && (!sel.from.meal || e.meal === sel.from.meal));
      const mv = (e: FoodEntry): FoodEntry => ({ ...e, date: to.date ?? e.date, meal: to.meal ?? e.meal });
      return { snap: await editEntries(qc, (all) => all.map((e) => (hit(e) ? mv(e) : e)), (entries ?? []).map(mv)) };
    },
    onError: (e, _v, ctx) => {
      restore(qc, ctx?.snap);
      toast.error(`Couldn't move: ${(e as Error).message}`);
    },
    onSettled: () => settle(qc),
  });
}

export function useCopyEntries() {
  const qc = useQueryClient();
  return useMutation({
    mutationKey: DIARY_KEY,
    mutationFn: ({ sel, to }: { sel: Sel; to: { date: LocalDate; meal?: MealSlot } }) => post.copy(sel, to),
    onSuccess: (res) => void editEntries(qc, (all) => all, res.entries),
    onError: (e) => toast.error(`Couldn't copy: ${(e as Error).message}`),
    onSettled: () => settle(qc),
  });
}

export function useSetWater() {
  const qc = useQueryClient();
  return useMutation({
    mutationKey: ['nutrition', 'water'],
    mutationFn: ({ date, totalMl }: { date: LocalDate; totalMl: number }) => call(api.nutrition.water[':date'].$put({ param: { date }, json: { totalMl } })),
    onMutate: async ({ date, totalMl }) => ({ snap: await patchDays(qc, (d) => (d.date === date ? withWater(d, totalMl) : undefined)) }),
    onError: (e, _v, ctx) => {
      restore(qc, ctx?.snap);
      toast.error(`Couldn't save water: ${(e as Error).message}`);
    },
    onSettled: () => {
      if (qc.isMutating({ mutationKey: ['nutrition', 'water'] }) > 1) return;
      return Promise.all([qc.invalidateQueries({ queryKey: nk.days }), qc.invalidateQueries({ queryKey: qk.today })]);
    },
  });
}

export function useSetDayComplete() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ date, complete }: { date: LocalDate; complete: boolean | null }) =>
      call(api.nutrition.day[':date'].complete.$put({ param: { date }, json: { complete } })) as Promise<NutritionDay>,
    onMutate: async ({ date, complete }) => ({ snap: await patchDays(qc, (d) => (d.date === date ? { ...d, complete } : undefined)) }),
    onError: (e, _v, ctx) => {
      restore(qc, ctx?.snap);
      toast.error(`Couldn't update: ${(e as Error).message}`);
    },
    onSuccess: (day) => qc.setQueryData(nk.day(day.date), day),
    onSettled: () => qc.invalidateQueries({ queryKey: ['nutrition', 'trend'] }),
  });
}

// ───────────────────────────── actions with Undo toasts ─────────────────────────────

const inputFromItem = (i: FoodItem, scale = 1): FoodItemInput =>
  i.kind === 'food' && i.foodId
    ? { foodId: i.foodId, quantity: Math.round(i.quantity * scale * 1000) / 1000, unit: i.unit }
    : { quick: { name: i.name, nutrients: roundNutrients(scaleNutrients(i.nutrients, scale)) } };

/**
 * Every diary action the UI performs, each with its toast (and Undo where something can be reverted).
 * Components call these instead of the raw mutations.
 */
export function useDiaryActions() {
  const qc = useQueryClient();
  const add = useAddEntries();
  const patch = usePatchEntry();
  const del = useDeleteEntries();
  const restoreM = useRestoreEntries();
  const review = useReviewEntries();
  const move = useMoveEntries();
  const copy = useCopyEntries();
  const water = useSetWater();

  const undoCreated = (ids: string[]) => () => del.mutate({ ids });

  return {
    /** Log a food (search result, recent, barcode). */
    addFood: async (food: Food, at: { date: LocalDate; meal: MealSlot; quantity: number; unit: string; source?: 'manual' | 'barcode' }) => {
      const temps = [tempEntry({ ...at, food })];
      const res = await add.mutateAsync({ inputs: [{ foodId: food.id, quantity: at.quantity, unit: at.unit, date: at.date, meal: at.meal, ...(at.source === 'barcode' ? { source: 'barcode' } : {}) }], temps });
      toast.undo(
        `Added ${food.name} to ${MEAL_LABEL[at.meal]}`,
        undoCreated(res.entries.map((e) => e.id)),
      );
      return res.entries;
    },
    addQuick: async (at: { date: LocalDate; meal: MealSlot }, quick: { name?: string; nutrients: Nutrients }) => {
      const temps = [tempEntry({ ...at, quick })];
      const res = await add.mutateAsync({ inputs: [{ quick, date: at.date, meal: at.meal }], temps });
      const kcal = res.entries[0]?.nutrients.kcal ?? 0;
      toast.undo(`Added ${Math.round(kcal).toLocaleString('en-GB')} kcal to ${MEAL_LABEL[at.meal]}`, undoCreated(res.entries.map((e) => e.id)));
      return res.entries;
    },
    /** Log a saved meal: all items (server endpoint) or a subset × portions. */
    logMeal: async (meal: SavedMeal, at: { date: LocalDate; meal: MealSlot }, opts: { portions?: number; items?: number[] } = {}) => {
      const portions = opts.portions ?? 1;
      let entries: FoodEntry[];
      if (!opts.items || opts.items.length === meal.items.length) {
        entries = ((await call(api.nutrition.meals[':id'].log.$post({ param: { id: meal.id }, json: { date: at.date, meal: at.meal, portions } as never }))) as { entries: FoodEntry[] }).entries;
        await editEntries(qc, (all) => all, entries);
        void settle(qc);
      } else {
        const scale = portions / meal.yields;
        const inputs = opts.items.map((i) => ({ ...inputFromItem(meal.items[i]!, scale), date: at.date, meal: at.meal }) as FoodEntryInput);
        entries = (await add.mutateAsync({ inputs })).entries;
      }
      toast.undo(
        `Added ${meal.name} to ${MEAL_LABEL[at.meal]} · ${plural(entries.length, 'item')}`,
        undoCreated(entries.map((e) => e.id)),
      );
      return entries;
    },
    patch: (entry: FoodEntry, p: FoodEntryPatch) => patch.mutateAsync({ id: entry.id, patch: p, entry }),
    /** Move one entry by editing its date/meal, with an Undo toast. */
    moveEntry: (entry: FoodEntry, to: { date?: LocalDate; meal?: MealSlot }) => {
      const from = { date: entry.date, meal: entry.meal };
      patch.mutate({ id: entry.id, patch: to, entry });
      const where = [to.meal ? MEAL_LABEL[to.meal] : MEAL_LABEL[entry.meal], to.date && to.date !== entry.date ? shortDate(to.date) : null].filter(Boolean).join(', ');
      toast.undo(`Moved to ${where}`, () => patch.mutate({ id: entry.id, patch: from, entry: { ...entry, ...to } }));
    },
    remove: (entries: FoodEntry[], label?: string) => {
      if (!entries.length) return;
      del.mutate({ ids: entries.map((e) => e.id) });
      toast.undo(
        label ?? (
          `Removed ${entries.length === 1 ? entries[0]!.name : plural(entries.length, 'item')}`
        ),
        () => restoreM.mutate(entries),
      );
    },
    clear: (date: LocalDate, meal: MealSlot | undefined, entries: FoodEntry[]) => {
      if (!entries.length) return;
      del.mutate({ from: { date, ...(meal ? { meal } : {}) } });
      toast.undo(meal ? `${MEAL_LABEL[meal]} cleared` : `Day cleared · ${plural(entries.length, 'item')}`, () => restoreM.mutate(entries));
    },
    review: (entries: FoodEntry[], opts: { silent?: boolean } = {}) => {
      const ids = entries.filter((e) => e.reviewedAt == null).map((e) => e.id);
      if (!ids.length) return;
      review.mutate({ ids });
      if (!opts.silent) toast.undo(`${plural(ids.length, 'item')} marked reviewed`, () => review.mutate({ ids, reviewed: false }));
    },
    unreview: (entries: FoodEntry[]) => review.mutate({ ids: entries.map((e) => e.id), reviewed: false }),
    moveMany: (entries: FoodEntry[], to: { date?: LocalDate; meal?: MealSlot }) => {
      if (!entries.length) return;
      const prev = entries.map((e) => ({ id: e.id, date: e.date, meal: e.meal }));
      move.mutate({ sel: { ids: entries.map((e) => e.id) }, to, entries });
      const where = [to.meal ? MEAL_LABEL[to.meal] : null, to.date ? shortDate(to.date) : null].filter(Boolean).join(', ');
      toast.undo(`Moved ${plural(entries.length, 'item')} to ${where}`, () => {
        // group back by original (date, meal)
        const groups = new Map<string, string[]>();
        for (const p of prev) groups.set(`${p.date}|${p.meal}`, [...(groups.get(`${p.date}|${p.meal}`) ?? []), p.id]);
        for (const [k, ids] of groups) {
          const [date, meal] = k.split('|') as [LocalDate, MealSlot];
          move.mutate({ sel: { ids }, to: { date, meal } });
        }
      });
    },
    copy: async (sel: Sel, to: { date: LocalDate; meal?: MealSlot }) => {
      const res = await copy.mutateAsync({ sel, to });
      const where = [to.meal ? MEAL_LABEL[to.meal] : null, shortDate(to.date)].filter(Boolean).join(', ');
      toast.undo(`Copied ${plural(res.entries.length, 'item')} to ${where}`, undoCreated(res.entries.map((e) => e.id)));
      return res.entries;
    },
    duplicate: async (entry: FoodEntry) => {
      const res = await copy.mutateAsync({ sel: { ids: [entry.id] }, to: { date: entry.date, meal: entry.meal } });
      toast.undo(
        `Duplicated ${entry.name}`,
        undoCreated(res.entries.map((e) => e.id)),
      );
    },
    /** "Find a match" / "Replace food…": log the new food at the same slot, delete the old entry. */
    replaceFood: async (entry: FoodEntry, food: Food, amount: { quantity: number; unit: string }) => {
      const temps = [tempEntry({ date: entry.date, meal: entry.meal, food, ...amount })];
      del.mutate({ ids: [entry.id] });
      const res = await add.mutateAsync({ inputs: [{ foodId: food.id, ...amount, date: entry.date, meal: entry.meal, ...(entry.time ? { time: entry.time } : {}) }], temps });
      toast.undo(
        `Replaced with ${food.name}`,
        () => {
          del.mutate({ ids: res.entries.map((e) => e.id) });
          restoreM.mutate([entry]);
        },
      );
      return res.entries[0];
    },
    setWater: (date: LocalDate, totalMl: number) => water.mutate({ date, totalMl: Math.max(0, Math.round(totalMl)) }),
    pending: add.isPending,
  };
}

export type DiaryActions = ReturnType<typeof useDiaryActions>;

// ───────────────────────────── saved meals ─────────────────────────────

export function useCreateMealFromEntries() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { sel: Sel; name: string; defaultMeal?: MealSlot }) =>
      call(api.nutrition.meals['from-entries'].$post({ json: { ...body.sel, name: body.name, ...(body.defaultMeal ? { defaultMeal: body.defaultMeal } : {}) } as never })) as Promise<SavedMeal>,
    onSuccess: (m) => {
      qc.setQueryData<SavedMeal[]>(nk.meals, (prev) => (prev ? [...prev, m] : prev));
      toast.success(`Saved "${m.name}"`);
    },
    onError: (e) => toast.error(`Couldn't save the meal: ${(e as Error).message}`),
    onSettled: () => qc.invalidateQueries({ queryKey: nk.meals }),
  });
}

export const mealInputOf = (m: SavedMeal): SavedMealInput => ({
  name: m.name,
  ...(m.note ? { note: m.note } : {}),
  ...(m.defaultMeal ? { defaultMeal: m.defaultMeal } : {}),
  yields: m.yields,
  items: m.items.map((i) => inputFromItem(i)),
});

export function useCreateMeal() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: SavedMealInput) => call(api.nutrition.meals.$post({ json: input })) as Promise<SavedMeal>,
    onSuccess: (m) => qc.setQueryData(nk.meal(m.id), m),
    onSettled: () => qc.invalidateQueries({ queryKey: nk.meals }),
  });
}

export function useUpdateMeal() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: Partial<Omit<SavedMealInput, 'note' | 'defaultMeal'>> & { note?: string | null; defaultMeal?: MealSlot | null } }) =>
      call(api.nutrition.meals[':id'].$patch({ param: { id }, json: patch as never })) as Promise<SavedMeal>,
    onMutate: async ({ id, patch }) => {
      const prev = qc.getQueryData<SavedMeal>(nk.meal(id));
      if (prev && !patch.items) qc.setQueryData<SavedMeal>(nk.meal(id), { ...prev, ...(patch as Partial<SavedMeal>) });
      return { prev };
    },
    onError: (e, { id }, ctx) => {
      if (ctx?.prev) qc.setQueryData(nk.meal(id), ctx.prev);
      toast.error(`Couldn't save: ${(e as Error).message}`);
    },
    onSuccess: (m) => qc.setQueryData(nk.meal(m.id), m),
    onSettled: () => qc.invalidateQueries({ queryKey: nk.meals }),
  });
}

export function useDeleteMeal() {
  const qc = useQueryClient();
  const create = useCreateMeal();
  const m = useMutation({
    mutationFn: (id: string) => call(api.nutrition.meals[':id'].$delete({ param: { id } })) as Promise<{ deleted: SavedMeal }>,
    onMutate: async (id) => {
      const prev = qc.getQueryData<SavedMeal[]>(nk.meals);
      if (prev) qc.setQueryData(nk.meals, prev.filter((x) => x.id !== id));
      return { prev };
    },
    onError: (e, _id, ctx) => {
      if (ctx?.prev) qc.setQueryData(nk.meals, ctx.prev);
      toast.error(`Couldn't delete: ${(e as Error).message}`);
    },
    onSettled: () => qc.invalidateQueries({ queryKey: nk.meals }),
  });
  return (meal: SavedMeal) => {
    m.mutate(meal.id);
    toast.undo(
      `Deleted ${meal.name}`,
      () => create.mutate(mealInputOf(meal)),
    );
  };
}

// ───────────────────────────── custom foods ─────────────────────────────

/** A custom food as an input again (undo a delete, duplicate). */
export function foodInputOf(f: Food): CustomFoodInput {
  return {
    name: f.name,
    ...(f.brand ? { brand: f.brand } : {}),
    ...(f.barcode ? { barcode: f.barcode } : {}),
    ...(f.densityGPerMl ? { densityGPerMl: f.densityGPerMl } : {}),
    ...(f.servingOnly
      ? { basis: 'perServing' as const, nutrients: f.per100g, serving: { label: f.servings[0]?.label ?? '1 serving' }, servings: f.servings.slice(1) }
      : { basis: 'per100g' as const, nutrients: f.per100g, servings: f.servings }),
  };
}

export function useCreateFood() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: CustomFoodInput) => call(api.nutrition.foods.$post({ json: input })) as Promise<Food>,
    onSuccess: (f) => qc.setQueryData(nk.food(f.id), f),
    onSettled: () => Promise.all([qc.invalidateQueries({ queryKey: nk.custom }), qc.invalidateQueries({ queryKey: ['nutrition', 'foods', 'search'] })]),
  });
}

export function useUpdateFood() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input }: { id: string; input: Partial<CustomFoodInput> }) => call(api.nutrition.foods[':id'].$patch({ param: { id }, json: input })) as Promise<Food>,
    onSuccess: (f) => qc.setQueryData(nk.food(f.id), f),
    onSettled: () => Promise.all([qc.invalidateQueries({ queryKey: nk.custom }), qc.invalidateQueries({ queryKey: ['nutrition', 'foods', 'search'] }), qc.invalidateQueries({ queryKey: nk.recent })]),
  });
}

export function useDeleteFood() {
  const qc = useQueryClient();
  const create = useCreateFood();
  const m = useMutation({
    mutationFn: (id: string) => call(api.nutrition.foods[':id'].$delete({ param: { id } })) as Promise<{ deleted: Food }>,
    onMutate: async (id) => {
      const prev = qc.getQueryData<Food[]>(nk.custom);
      if (prev) qc.setQueryData(nk.custom, prev.filter((x) => x.id !== id));
      return { prev };
    },
    onError: (e, _id, ctx) => {
      if (ctx?.prev) qc.setQueryData(nk.custom, ctx.prev);
      toast.error(`Couldn't delete: ${(e as Error).message}`);
    },
    onSettled: () => Promise.all([qc.invalidateQueries({ queryKey: nk.custom }), qc.invalidateQueries({ queryKey: nk.recent })]),
  });
  return (food: Food) => {
    m.mutate(food.id);
    toast.undo(
      `Deleted ${food.name}. Past entries are kept.`,
      () => create.mutate(foodInputOf(food)),
    );
  };
}

// ───────────────────────────── targets ─────────────────────────────

export type TargetsPatch = { [K in keyof NutritionTargetsInput]?: NutritionTargetsInput[K] | null };

export function usePatchTargets() {
  const qc = useQueryClient();
  return useMutation({
    mutationKey: ['nutrition', 'targets-edit'],
    mutationFn: (patch: TargetsPatch) => call(api.nutrition.targets.$patch({ json: patch as never })) as Promise<NutritionTargets>,
    onMutate: async (patch) => {
      await qc.cancelQueries({ queryKey: nk.targets() });
      const prev = qc.getQueryData<NutritionTargets>(nk.targets());
      if (prev) {
        const input = { ...(prev.input ?? { mode: 'manual' as const }) } as Record<string, unknown>;
        for (const [k, v] of Object.entries(patch)) v === null ? delete input[k] : (input[k] = v);
        qc.setQueryData<NutritionTargets>(nk.targets(), { ...prev, input: input as NutritionTargetsInput });
      }
      return { prev };
    },
    onError: (e, _p, ctx) => {
      if (ctx?.prev) qc.setQueryData(nk.targets(), ctx.prev);
      toast.error(`Couldn't save targets: ${(e as Error).message}`);
    },
    onSuccess: (t) => {
      if (qc.isMutating({ mutationKey: ['nutrition', 'targets-edit'] }) <= 1) qc.setQueryData(nk.targets(), t);
    },
    onSettled: () => {
      if (qc.isMutating({ mutationKey: ['nutrition', 'targets-edit'] }) > 1) return;
      return Promise.all([qc.invalidateQueries({ queryKey: nk.all }), qc.invalidateQueries({ queryKey: qk.today })]);
    },
  });
}

