/**
 * Foods library (UX spec §9): My foods · Meals, a filter, sort A–Z / Most used / Recent; rows open
 * the edit form; Delete runs immediately with Undo (past entries keep their copied nutrition).
 * Plus the custom food form page and the saved meal page.
 */
import type { CustomFoodInput, Food, FoodItemInput, MealSlot, SavedMeal } from '@cadence/core';
import { Link, useNavigate, useParams, useSearch } from '@tanstack/react-router';
import { Apple, Ellipsis, Plus, Search, Trash2, UtensilsCrossed, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { cn } from '@/lib/cn';
import type { NutritionFoodsSearch } from '@/shell/search';
import { Button, ButtonLink, ContextMenu, EmptyState, IconButton, Input, Menu, NumberField, Segmented, Select, Skeleton, Tab, TabList, Tabs, Textarea, type MenuEntry } from '@/ui';
import { toast } from '@/ui/toast';
import { FoodForm } from './FoodForm';
import { NutritionFrame } from './layout';
import { amountLabel, defaultAmount, formatAmount, formatKcal, MEAL_LABEL, mealOptions, parseAmount, plural, previewNutrients, servingSummary } from './model';
import { NutritionSummary } from './parts';
import {
  foodInputOf,
  mealInputOf,
  useCreateFood,
  useCreateMeal,
  useCustomFoods,
  useDeleteFood,
  useDeleteMeal,
  useFood,
  useFoodSearch,
  useRecentFoods,
  useSavedMeal,
  useSavedMeals,
  useUpdateFood,
  useUpdateMeal,
} from './queries';

type Sort = 'az' | 'used' | 'recent';

// ───────────────────────────── library ─────────────────────────────

export function FoodsPage() {
  const search = useSearch({ strict: false }) as NutritionFoodsSearch;
  const navigate = useNavigate();
  const tab = search.tab ?? 'foods';
  const [q, setQ] = useState(search.q ?? '');
  const [sort, setSort] = useState<Sort>('az');
  const foods = useCustomFoods();
  const meals = useSavedMeals();
  const recent = useRecentFoods();
  const delFood = useDeleteFood();
  const delMeal = useDeleteMeal();
  const createFood = useCreateFood();
  const createMeal = useCreateMeal();

  const rank = useMemo(() => {
    const used = new Map<string, number>();
    const rec = new Map<string, number>();
    recent.data?.frequent.forEach((f, i) => used.set(f.id, i));
    recent.data?.recent.forEach((f, i) => rec.set(f.id, i));
    return { used, rec };
  }, [recent.data]);

  const term = q.trim().toLowerCase();
  const foodRows = useMemo(() => {
    const list = (foods.data ?? []).filter((f) => !term || `${f.name} ${f.brand ?? ''}`.toLowerCase().includes(term));
    const by = (m: Map<string, number>) => (a: Food, b: Food) => (m.get(a.id) ?? 1e9) - (m.get(b.id) ?? 1e9) || a.name.localeCompare(b.name);
    return list.sort(sort === 'az' ? (a, b) => a.name.localeCompare(b.name) : sort === 'used' ? by(rank.used) : (a, b) => by(rank.rec)(a, b) || (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''));
  }, [foods.data, term, sort, rank]);
  const mealRows = useMemo(() => {
    const list = (meals.data ?? []).filter((m) => !term || m.name.toLowerCase().includes(term));
    return list.sort(sort === 'az' ? (a, b) => a.name.localeCompare(b.name) : (a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }, [meals.data, term, sort]);

  const setTab = (t: string) => void navigate({ to: '/nutrition/foods', search: (p: NutritionFoodsSearch) => ({ ...p, tab: t === 'foods' ? undefined : (t as 'meals') }), replace: true } as never);

  const primary =
    tab === 'foods' ? (
      <ButtonLink to="/nutrition/foods/new" variant="primary" size="sm" icon={<Plus />}>
        Create food
      </ButtonLink>
    ) : (
      <ButtonLink to="/nutrition/meals/new" variant="primary" size="sm" icon={<Plus />}>
        New meal
      </ButtonLink>
    );

  return (
    <NutritionFrame title="Foods" actions={primary}>
      <div className="flex flex-col gap-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Tabs value={tab} onValueChange={setTab}>
            <TabList aria-label="Library">
              <Tab value="foods" count={foods.data?.length}>
                My foods
              </Tab>
              <Tab value="meals" count={meals.data?.length}>
                Meals
              </Tab>
            </TabList>
          </Tabs>
          {/* filter + sort only once there is something to filter (empty states carry their own action) */}
          {((tab === 'foods' ? foods.data?.length : meals.data?.length) ?? 0) > 0 && (
          <div className="flex w-full items-center gap-3 sm:w-auto">
            <Input value={q} onChange={(e) => setQ(e.currentTarget.value)} leading={<Search />} placeholder={tab === 'foods' ? 'Filter foods' : 'Filter meals'} aria-label="Filter" size="sm" className="sm:w-56" />
            <Segmented
              aria-label="Sort"
              size="sm"
              value={tab === 'meals' && sort === 'used' ? 'recent' : sort}
              onValueChange={setSort}
              options={tab === 'foods' ? [{ value: 'az', label: 'A–Z' }, { value: 'used', label: 'Most used' }, { value: 'recent', label: 'Recent' }] : [{ value: 'az', label: 'A–Z' }, { value: 'recent', label: 'Recent' }]}
            />
          </div>
          )}
        </div>

        {tab === 'foods' ? (
          !foods.data ? (
            <ListSkeleton />
          ) : !foodRows.length ? (
            term ? (
              <p className="py-10 text-center text-body text-fg-3">No foods match “{q}”.</p>
            ) : (
              <EmptyState icon={<Apple />} title="No custom foods yet" action={<ButtonLink to="/nutrition/foods/new" icon={<Plus />}>Create food</ButtonLink>}>
                Foods you create or scan without a match show up here.
              </EmptyState>
            )
          ) : (
            <ul className="flex flex-col">
              {foodRows.map((f) => {
                const sv = servingSummary(f);
                const items: MenuEntry[] = [
                  { label: 'Edit', onSelect: () => void navigate({ to: '/nutrition/foods/$id', params: { id: f.id } }) },
                  { label: 'Duplicate', onSelect: () => createFood.mutate({ ...foodInputOf(f), name: `${f.name} (copy)` }, { onSuccess: (n) => toast.success(`Duplicated as "${n.name}"`) }) },
                  { type: 'separator' },
                  { label: 'Delete', destructive: true, onSelect: () => delFood(f) },
                ];
                return (
                  <li key={f.id}>
                    <ContextMenu items={items} className="block">
                      <LibraryRow to={{ to: '/nutrition/foods/$id', params: { id: f.id } }} title={f.name} sub={[f.brand, sv.amount].filter(Boolean).join(' · ')} value={sv.kcal != null ? `${formatKcal(sv.kcal)} kcal` : '—'} menu={items} />
                    </ContextMenu>
                  </li>
                );
              })}
            </ul>
          )
        ) : !meals.data ? (
          <ListSkeleton />
        ) : !mealRows.length ? (
          term ? (
            <p className="py-10 text-center text-body text-fg-3">No meals match “{q}”.</p>
          ) : (
            <EmptyState icon={<UtensilsCrossed />} title="No saved meals yet" action={<ButtonLink to="/nutrition/meals/new" icon={<Plus />}>New meal</ButtonLink>}>
              Save a meal from the diary's ⋯ menu to log it again in one tap.
            </EmptyState>
          )
        ) : (
          <ul className="flex flex-col">
            {mealRows.map((m) => {
              const items: MenuEntry[] = [
                { label: 'Edit', onSelect: () => void navigate({ to: '/nutrition/meals/$id', params: { id: m.id } }) },
                { label: 'Duplicate', onSelect: () => createMeal.mutate({ ...mealInputOf(m), name: `${m.name} (copy)` }, { onSuccess: (n) => toast.success(`Duplicated as "${n.name}"`) }) },
                { type: 'separator' },
                { label: 'Delete', destructive: true, onSelect: () => delMeal(m) },
              ];
              return (
                <li key={m.id}>
                  <ContextMenu items={items} className="block">
                    <LibraryRow
                      to={{ to: '/nutrition/meals/$id', params: { id: m.id } }}
                      title={m.name}
                      sub={[plural(m.items.length, 'item'), m.defaultMeal ? MEAL_LABEL[m.defaultMeal] : null, m.yields !== 1 ? `makes ${m.yields}` : null].filter(Boolean).join(' · ')}
                      value={`${formatKcal(m.perPortion.kcal ?? 0)} kcal`}
                      menu={items}
                    />
                  </ContextMenu>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </NutritionFrame>
  );
}

function LibraryRow({ to, title, sub, value, menu }: { to: { to: string; params: Record<string, string> }; title: string; sub: string; value: string; menu: MenuEntry[] }) {
  return (
    <div className="group relative -mx-2 flex min-h-14 items-center gap-3 rounded-md px-2 transition-colors duration-(--dur-fast) hover:bg-surface-1">
      <Link to={to.to as never} params={to.params as never} className="flex min-w-0 flex-1 items-center gap-3 self-stretch rounded-md outline-none focus-visible:outline-2 focus-visible:outline-focus">
        <div className="flex min-w-0 flex-1 flex-col py-2">
          <span className="truncate text-body text-fg-1">{title}</span>
          <span className="truncate text-body-sm text-fg-3">{sub}</span>
        </div>
        <span className="num shrink-0 text-body text-fg-2">{value}</span>
      </Link>
      <Menu trigger={<IconButton label={`${title} actions`} icon={<Ellipsis />} size="sm" variant="ghost" />} items={menu} />
    </div>
  );
}

function ListSkeleton() {
  return (
    <div className="flex flex-col gap-3" aria-hidden>
      {[0, 1, 2, 3, 4].map((i) => (
        <Skeleton key={i} className="h-12 w-full" />
      ))}
    </div>
  );
}

// ───────────────────────────── custom food form page ─────────────────────────────

export function FoodFormPage() {
  const params = useParams({ strict: false }) as { id?: string };
  const search = useSearch({ strict: false }) as { barcode?: string; name?: string };
  const navigate = useNavigate();
  const id = params.id;
  const food = useFood(id);
  const create = useCreateFood();
  const update = useUpdateFood();
  const del = useDeleteFood();
  const back = () => void navigate({ to: '/nutrition/foods' });

  if (id && !food.data) {
    return (
      <NutritionFrame title="Food" back={{ to: '/nutrition/foods' }} breadcrumb={[{ label: 'Foods', link: { to: '/nutrition/foods' } }]} tabs={false} width="prose">
        {food.isError ? <p className="text-body text-fg-2">This food doesn't exist anymore.</p> : <Skeleton className="h-96 w-full" />}
      </NutritionFrame>
    );
  }
  const f = food.data;
  const readOnly = f && f.source !== 'custom';
  return (
    <NutritionFrame
      title={f ? f.name : 'New food'}
      eyebrow={readOnly ? [f.brand, f.verified ? 'Verified' : null, f.dataType].filter(Boolean).join(' · ') : undefined}
      back={{ to: '/nutrition/foods' }}
      breadcrumb={[{ label: 'Foods', link: { to: '/nutrition/foods' } }]}
      tabs={false}
      width="prose"
    >
      {readOnly ? (
        <div className="flex flex-col gap-6">
          <NutritionSummary n={previewNutrients(f, defaultAmount(f).quantity, defaultAmount(f).unit)?.nutrients ?? f.per100g} />
          <p className="text-body text-fg-2">Database foods can't be edited. Copy it to your foods to change the values or servings.</p>
          <Button
            variant="primary"
            className="self-start"
            loading={create.isPending}
            onClick={() => create.mutate(foodInputOf(f), { onSuccess: (n) => (toast.success(`Copied "${n.name}" to My foods`), void navigate({ to: '/nutrition/foods/$id', params: { id: n.id }, replace: true })) })}
          >
            Copy to my foods
          </Button>
        </div>
      ) : (
        <FoodForm
          key={f?.id ?? 'new'}
          food={f}
          initialName={search.name}
          initialBarcode={search.barcode}
          submitLabel="Save food"
          busy={create.isPending || update.isPending}
          onCancel={back}
          footerStart={
            f ? (
              <Button
                type="button"
                variant="ghost"
                icon={<Trash2 />}
                onClick={() => {
                  del(f);
                  back();
                }}
              >
                Delete
              </Button>
            ) : undefined
          }
          onSubmit={(input: CustomFoodInput) =>
            f
              ? update.mutate({ id: f.id, input }, { onSuccess: (n) => (toast.success(`Saved ${n.name}`), back()), onError: (e) => toast.error(`Couldn't save: ${e.message}`) })
              : create.mutate(input, { onSuccess: (n) => (toast.success(`Created ${n.name}`), back()), onError: (e) => toast.error(`Couldn't save: ${e.message}`) })
          }
        />
      )}
    </NutritionFrame>
  );
}

// ───────────────────────────── saved meal page ─────────────────────────────

interface DraftItem {
  key: string;
  input: FoodItemInput;
  name: string;
  /** For display + live kcal. */
  food?: Food;
  kcal?: number;
  unit: string;
  quantity: number;
}

let draftSeq = 0;
const itemsOf = (m: SavedMeal): DraftItem[] =>
  m.items.map((i) => ({
    key: `i${++draftSeq}`,
    input: i.kind === 'food' && i.foodId ? { foodId: i.foodId, quantity: i.quantity, unit: i.unit } : { quick: { name: i.name, nutrients: i.nutrients } },
    name: i.name,
    kcal: i.nutrients.kcal,
    unit: i.unit,
    quantity: i.quantity,
    food: i.food ? ({ ...i.food, id: i.foodId ?? '', name: i.name, verified: false } as Food) : undefined,
  }));

export function SavedMealPage() {
  const params = useParams({ strict: false }) as { id?: string };
  const id = params.id;
  const q = useSavedMeal(id);
  if (id && !q.data) {
    return (
      <NutritionFrame title="Meal" back={{ to: '/nutrition/foods' }} tabs={false} width="prose">
        {q.isError ? <p className="text-body text-fg-2">This meal doesn't exist anymore.</p> : <Skeleton className="h-96 w-full" />}
      </NutritionFrame>
    );
  }
  return <SavedMealEditor key={q.data?.id ?? 'new'} meal={q.data} />;
}

function SavedMealEditor({ meal }: { meal?: SavedMeal }) {
  const navigate = useNavigate();
  const create = useCreateMeal();
  const update = useUpdateMeal();
  const del = useDeleteMeal();
  const [name, setName] = useState(meal?.name ?? '');
  const [note, setNote] = useState(meal?.note ?? '');
  const [defaultMeal, setDefaultMeal] = useState<MealSlot | 'none'>(meal?.defaultMeal ?? 'none');
  const [yields, setYields] = useState<number | null>(meal?.yields ?? 1);
  const [items, setItems] = useState<DraftItem[]>(() => (meal ? itemsOf(meal) : []));
  const [tried, setTried] = useState(false);
  const back = () => void navigate({ to: '/nutrition/foods', search: { tab: 'meals' } });

  const totalKcal = items.reduce((a, i) => a + (i.kcal ?? 0), 0);
  const perPortion = totalKcal / (yields || 1);

  const setQty = (key: string, text: string) =>
    setItems((list) =>
      list.map((i) => {
        if (i.key !== key) return i;
        const qn = parseAmount(text);
        if (!qn) return i;
        if (i.input.foodId) {
          const p = i.food ? previewNutrients(i.food, qn, i.unit) : null;
          return { ...i, quantity: qn, input: { ...i.input, quantity: qn }, kcal: p?.nutrients.kcal ?? (i.kcal != null ? (i.kcal / i.quantity) * qn : undefined) };
        }
        const f = qn / i.quantity;
        const n = i.input.quick!.nutrients;
        const scaled = Object.fromEntries(Object.entries(n).map(([k, v]) => [k, typeof v === 'number' ? v * f : v]));
        return { ...i, quantity: qn, kcal: (i.kcal ?? 0) * f, input: { quick: { ...i.input.quick!, nutrients: scaled } } };
      }),
    );

  const save = () => {
    setTried(true);
    if (!name.trim() || !items.length) return;
    const input = {
      name: name.trim(),
      ...(note.trim() ? { note: note.trim() } : {}),
      ...(defaultMeal !== 'none' ? { defaultMeal } : {}),
      yields: yields || 1,
      items: items.map((i) => i.input),
    };
    if (meal)
      update.mutate(
        { id: meal.id, patch: { ...input, note: note.trim() || null, defaultMeal: defaultMeal === 'none' ? null : defaultMeal } },
        { onSuccess: () => (toast.success(`Saved ${input.name}`), back()) },
      );
    else create.mutate(input, { onSuccess: (m) => (toast.success(`Saved "${m.name}"`), back()), onError: (e) => toast.error(`Couldn't save: ${e.message}`) });
  };

  return (
    <NutritionFrame
      title={meal ? meal.name : 'New meal'}
      back={{ to: '/nutrition/foods' }}
      breadcrumb={[{ label: 'Meals', link: { to: '/nutrition/foods', search: { tab: 'meals' } } as never }]}
      tabs={false}
      width="prose"
    >
      <div className="flex flex-col gap-8">
        <div className="flex flex-col gap-4">
          <label className="flex flex-col gap-1.5">
            <span className="text-label text-fg-2">Name</span>
            <Input value={name} onChange={(e) => setName(e.currentTarget.value)} placeholder="Usual breakfast" aria-invalid={tried && !name.trim()} autoFocus={!meal} />
          </label>
          <div className="grid grid-cols-2 gap-4">
            <Select label="Usually for" value={defaultMeal} onValueChange={(v) => setDefaultMeal(v as MealSlot | 'none')} options={[{ value: 'none', label: 'Any meal' }, ...mealOptions]} />
            <NumberField label="Makes" value={yields} onValueChange={setYields} unit={yields === 1 ? 'portion' : 'portions'} min={1} max={100} step={1} scrub={false} />
          </div>
          <label className="flex flex-col gap-1.5">
            <span className="text-label text-fg-2">Note (optional)</span>
            <Textarea value={note} onChange={(e) => setNote(e.currentTarget.value)} minRows={2} className="rounded-md border border-line-2 bg-surface-2 px-3 py-2 text-body light:bg-surface-1" />
          </label>
        </div>

        <section className="flex flex-col gap-3">
          <div className="flex items-baseline justify-between">
            <h2 className="text-title-3 text-fg-1">Items</h2>
            <span className="num text-body-sm text-fg-3">
              {formatKcal(totalKcal)} kcal{(yields ?? 1) > 1 ? ` · ${formatKcal(perPortion)} per portion` : ''}
            </span>
          </div>
          {items.length === 0 && <p className={cn('text-body-sm', tried ? 'text-fg-1' : 'text-fg-3')}>Add at least one food.</p>}
          <ul className="flex flex-col">
            {items.map((i) => (
              <li key={i.key} className="flex min-h-12 items-center gap-3 border-b border-line-1">
                <span className="min-w-0 flex-1 truncate text-body text-fg-1">{i.name}</span>
                <Input defaultValue={formatAmount(i.quantity)} onBlur={(e) => setQty(i.key, e.currentTarget.value)} inputMode="decimal" aria-label={`${i.name} amount`} size="sm" className="num w-16 text-right" />
                <span className="w-28 truncate text-body-sm text-fg-3">{amountLabel(i.quantity, i.unit).replace(/^[\d.,/ ]+(×\s)?/, '') || i.unit}</span>
                <span className="num w-16 text-right text-body text-fg-2">{formatKcal(i.kcal ?? 0)}</span>
                <IconButton label={`Remove ${i.name}`} icon={<X />} size="sm" variant="ghost" onClick={() => setItems((l) => l.filter((x) => x.key !== i.key))} />
              </li>
            ))}
          </ul>
          <ItemPicker
            onPick={(f) => {
              const a = defaultAmount(f);
              const p = previewNutrients(f, a.quantity, a.unit);
              setItems((l) => [...l, { key: `i${++draftSeq}`, input: { foodId: f.id, ...a }, name: f.name, food: f, kcal: p?.nutrients.kcal, ...a }]);
            }}
          />
        </section>

        <div className="flex flex-wrap items-center gap-2">
          {meal && (
            <Button
              variant="ghost"
              icon={<Trash2 />}
              onClick={() => {
                del(meal);
                back();
              }}
            >
              Delete
            </Button>
          )}
          <span className="flex-1" />
          <Button variant="ghost" onClick={back}>
            Cancel
          </Button>
          <Button variant="primary" onClick={save} loading={create.isPending || update.isPending}>
            Save meal
          </Button>
        </div>
      </div>
    </NutritionFrame>
  );
}

/** Inline food search for building a saved meal (your foods first, then the database). */
function ItemPicker({ onPick }: { onPick: (f: Food) => void }) {
  const [q, setQ] = useState('');
  const recent = useRecentFoods();
  const custom = useCustomFoods();
  const term = q.trim();
  const db = useFoodSearch(term, term.length >= 2);
  const local = useMemo(() => {
    const seen = new Set<string>();
    return [...(custom.data ?? []), ...(recent.data?.recent ?? [])].filter((f) => (seen.has(f.id) ? false : (seen.add(f.id), true)));
  }, [custom.data, recent.data]);
  const results = term
    ? [...local.filter((f) => f.name.toLowerCase().includes(term.toLowerCase())), ...(db.data?.pages[0]?.results ?? [])].filter((f, i, a) => a.findIndex((x) => x.id === f.id) === i).slice(0, 8)
    : local.slice(0, 6);
  return (
    <div className="flex flex-col gap-2 rounded-lg bg-surface-1 p-3">
      <Input value={q} onChange={(e) => setQ(e.currentTarget.value)} leading={<Search />} placeholder="Add a food" aria-label="Add a food to this meal" />
      <ul className="flex flex-col">
        {results.map((f) => {
          const sv = servingSummary(f);
          return (
            <li key={f.id}>
              <button
                type="button"
                onClick={() => {
                  onPick(f);
                  setQ('');
                }}
                className="flex w-full items-center gap-3 rounded-md px-2 py-2 text-left outline-none hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-focus"
              >
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-body text-fg-1">{f.name}</span>
                  <span className="num truncate text-body-sm text-fg-3">
                    {sv.amount}
                    {sv.kcal != null ? ` · ${formatKcal(sv.kcal)} kcal` : ''}
                    {f.brand ? ` · ${f.brand}` : ''}
                  </span>
                </span>
                <Plus className="size-4 text-fg-3" aria-hidden />
              </button>
            </li>
          );
        })}
        {term.length >= 2 && db.isFetching && <li className="px-2 py-2 text-body-sm text-fg-3">Searching…</li>}
      </ul>
    </div>
  );
}

