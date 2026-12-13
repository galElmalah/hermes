/**
 * The add-food sheet (UX spec §3): search with Recent / Frequent / My foods / Meals, unified results
 * (your foods → saved meals → database), one-tap ＋ with the last-used portion, the serving picker
 * with a live preview, quick add, create food, and saved-meal logging. Stays open after adding
 * (running tally + Done). Also hosts "Find a match" / "Replace food…" for an existing entry.
 * Opened through `addStore` (global portal mounted by the shell).
 */
import type { Food, FoodEntry, LocalDate, MealSlot, SavedMeal } from '@cadence/core';
import { useNavigate } from '@tanstack/react-router';
import { ArrowLeft, ChevronRight, Plus, RotateCw, ScanBarcode, Search, X } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { cn } from '@/lib/cn';
import { useLocalStorage } from '@/lib/hooks';
import { Button, Checkbox, IconButton, Input, MonthGrid, NumberField, Popover, Segmented, Select, Skeleton } from '@/ui';
import { toast } from '@/ui/toast';
import { closeAddFood, updateAddFood, useAddFood } from './addStore';
import { FoodForm } from './FoodForm';
import {
  amountLabel,
  convertAmount,
  dayLabel,
  defaultAmount,
  formatAmount,
  foodSearchDownMessage,
  formatKcal,
  isBarcode,
  macroKcalHint,
  MEAL_LABEL,
  mealOptions,
  parseAmount,
  plural,
  previewNutrients,
  servingSummary,
  unitOptions,
} from './model';
import { NutrientList, NutritionSummary, Sheet } from './parts';
import { foodInputOf, useBarcode, useCreateFood, useDiaryActions, useFood, useFoodSearch, useNutritionDay, useRecentFoods, useSavedMeals, useCustomFoods } from './queries';
import { useNutritionToday } from './today';

type Panel = { kind: 'search' } | { kind: 'food'; food: Food } | { kind: 'quick' } | { kind: 'create'; name?: string; barcode?: string } | { kind: 'meal'; meal: SavedMeal };
type Tab = 'recent' | 'frequent' | 'mine' | 'meals';

export function AddFoodSheet() {
  const s = useAddFood();
  const today = useNutritionToday();
  const actions = useDiaryActions();
  const [panel, setPanel] = useState<Panel>({ kind: s.panel === 'quick' ? 'quick' : 'search' });
  const [query, setQuery] = useState(s.query ?? '');
  const [tally, setTally] = useState({ count: 0, kcal: 0 });
  const searchRef = useRef<HTMLInputElement>(null);
  const quickRef = useRef<HTMLInputElement>(null);

  // a new open (seq) resets the sheet
  useEffect(() => {
    setPanel({ kind: s.panel === 'quick' ? 'quick' : 'search' });
    setQuery(s.query ?? '');
    setTally({ count: 0, kcal: 0 });
  }, [s.seq]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (s.open && s.panel === 'quick') setPanel({ kind: 'quick' });
  }, [s.panel, s.open]);

  const replacing = s.replace;
  const counted = (entries: FoodEntry[]) => setTally((t) => ({ count: t.count + entries.length, kcal: t.kcal + entries.reduce((a, e) => a + (e.nutrients.kcal ?? 0), 0) }));

  const backToSearch = () => {
    setPanel({ kind: 'search' });
    requestAnimationFrame(() => searchRef.current?.focus());
  };

  /** One-tap add / serving add / replace. */
  const logFood = async (food: Food, amount: { quantity: number; unit: string }, fromPanel = false) => {
    try {
      if (replacing) {
        await actions.replaceFood(replacing, food, amount);
        closeAddFood();
        return;
      }
      const created = await actions.addFood(food, { date: s.date, meal: s.meal, ...amount });
      counted(created);
      if (fromPanel) backToSearch();
    } catch {
      /* toast shown by the mutation */
    }
  };

  const oneTap = (food: Food) => void logFood(food, replacing ? convertAmount(replacing, food) : defaultAmount(food));

  const header = (
    <div className="flex items-center gap-2 border-b border-line-1 px-3 py-2.5 md:px-4">
      {panel.kind !== 'search' ? <IconButton label="Back to search" icon={<ArrowLeft />} size="sm" variant="ghost" onClick={backToSearch} /> : <span className="w-1" />}
      {replacing ? (
        <p className="min-w-0 flex-1 truncate text-body text-fg-1">
          Replace <span className="font-medium">{replacing.name}</span>
        </p>
      ) : (
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span className="shrink-0 text-body text-fg-2">Add to</span>
          <Select label="Meal" hideLabel size="sm" value={s.meal} onValueChange={(m) => updateAddFood({ meal: m })} options={mealOptions} className="w-32" />
          <Popover
            title="Date"
            trigger={
              <button type="button" className="num h-7 shrink-0 truncate rounded-md px-2 text-body-sm text-fg-3 outline-none hover:bg-surface-2 hover:text-fg-1 focus-visible:outline-2 focus-visible:outline-focus">
                {dayLabel(s.date, today)}
              </button>
            }
          >
            {(close) => (
              <MonthGrid
                value={s.date}
                today={today}
                onSelect={(d) => {
                  updateAddFood({ date: d });
                  close();
                }}
              />
            )}
          </Popover>
        </div>
      )}
      <IconButton label="Close" icon={<X />} size="sm" variant="ghost" kbd="esc" onClick={closeAddFood} />
    </div>
  );

  const doneVariant = panel.kind === 'search' ? 'primary' : 'secondary';
  const footer = (
    <div className="flex items-center gap-2">
      {panel.kind === 'search' && !replacing && (
        <>
          <Button size="sm" variant="secondary" onClick={() => setPanel({ kind: 'quick' })}>
            Quick add
          </Button>
          <Button size="sm" variant="secondary" onClick={() => setPanel({ kind: 'create', name: query.trim() && !isBarcode(query) ? query.trim() : undefined, barcode: isBarcode(query) ? query.trim() : undefined })}>
            Create food
          </Button>
        </>
      )}
      <span className="flex-1" />
      {tally.count > 0 && (
        <span className="num text-body-sm text-fg-3" aria-live="polite">
          {tally.count} added · {formatKcal(tally.kcal)} kcal
        </span>
      )}
      <Button size="sm" variant={doneVariant} onClick={closeAddFood}>
        Done
      </Button>
    </div>
  );

  return (
    <Sheet
      open={s.open}
      onOpenChange={(o) => !o && closeAddFood()}
      title={replacing ? `Replace ${replacing.name}` : `Add food to ${MEAL_LABEL[s.meal]}`}
      initialFocus={panel.kind === 'quick' ? quickRef : searchRef}
      header={header}
      footer={footer}
    >
      {panel.kind === 'search' && (
        <SearchPanel
          inputRef={searchRef}
          query={query}
          onQuery={setQuery}
          replacing={!!replacing}
          onPick={(food) => setPanel({ kind: 'food', food })}
          onOneTap={oneTap}
          onPickMeal={(meal) => setPanel({ kind: 'meal', meal })}
          onOneTapMeal={async (meal) => {
            const created = await actions.logMeal(meal, { date: s.date, meal: s.meal });
            counted(created);
          }}
          onCreate={(name, barcode) => setPanel({ kind: 'create', name, barcode })}
          onQuick={() => setPanel({ kind: 'quick' })}
        />
      )}
      {panel.kind === 'food' && (
        <ServingPanel
          key={panel.food.id}
          food={panel.food}
          date={s.date}
          meal={s.meal}
          replacing={replacing}
          onAdd={(food, amount) => void logFood(food, amount, true)}
          onEditFood={() => closeAddFood()}
        />
      )}
      {panel.kind === 'quick' && (
        <QuickPanel
          inputRef={quickRef}
          meal={s.meal}
          onAdd={async (quick) => {
            const created = await actions.addQuick({ date: s.date, meal: s.meal }, quick);
            counted(created);
          }}
        />
      )}
      {panel.kind === 'create' && (
        <CreatePanel
          name={panel.name}
          barcode={panel.barcode}
          onCreated={(food) => void logFood(food, defaultAmount(food), true)}
          onCancel={backToSearch}
        />
      )}
      {panel.kind === 'meal' && (
        <MealPanel
          meal={panel.meal}
          slot={s.meal}
          onAdd={async (items, portions) => {
            const created = await actions.logMeal(panel.meal, { date: s.date, meal: s.meal }, { items, portions });
            counted(created);
            backToSearch();
          }}
        />
      )}
    </Sheet>
  );
}

// ───────────────────────────── search (spec §3.2) ─────────────────────────────

type Row = { key: string; kind: 'food'; food: Food; group: string } | { key: string; kind: 'meal'; meal: SavedMeal; group: string };

const matches = (q: string, ...texts: (string | undefined)[]) => {
  const hay = texts.filter(Boolean).join(' ').toLowerCase();
  return q
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((t) => hay.includes(t));
};

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

function SearchPanel({
  inputRef,
  query,
  onQuery,
  replacing,
  onPick,
  onOneTap,
  onPickMeal,
  onOneTapMeal,
  onCreate,
  onQuick,
}: {
  inputRef: React.RefObject<HTMLInputElement | null>;
  query: string;
  onQuery: (q: string) => void;
  replacing: boolean;
  onPick: (f: Food) => void;
  onOneTap: (f: Food) => void;
  onPickMeal: (m: SavedMeal) => void;
  onOneTapMeal: (m: SavedMeal) => void;
  onCreate: (name?: string, barcode?: string) => void;
  onQuick: () => void;
}) {
  const [tab, setTab] = useLocalStorage<Tab>('hermes.nutrition.addTab', 'recent');
  const recent = useRecentFoods();
  const custom = useCustomFoods();
  const meals = useSavedMeals();
  const q = query.trim();
  const dq = useDebounced(q, 250);
  const barcode = isBarcode(dq) ? dq : null;
  const db = useFoodSearch(dq, !barcode && dq.length >= 2);
  const bc = useBarcode(barcode);
  const listId = useId();
  const [active, setActive] = useState(0);
  const [limit, setLimit] = useState(20);

  const local = useMemo(() => {
    const seen = new Set<string>();
    const out: Food[] = [];
    for (const f of [...(recent.data?.recent ?? []), ...(recent.data?.frequent ?? []), ...(custom.data ?? [])]) {
      if (seen.has(f.id)) continue;
      seen.add(f.id);
      out.push(f);
    }
    return out;
  }, [recent.data, custom.data]);

  const rows: Row[] = useMemo(() => {
    if (!q) {
      if (tab === 'meals') return (meals.data ?? []).slice().sort((a, b) => a.name.localeCompare(b.name)).map((m) => ({ key: `m:${m.id}`, kind: 'meal' as const, meal: m, group: '' }));
      const list = tab === 'recent' ? recent.data?.recent : tab === 'frequent' ? recent.data?.frequent : (custom.data ?? []).slice().sort((a, b) => a.name.localeCompare(b.name));
      return (list ?? []).map((f) => ({ key: `f:${f.id}`, kind: 'food' as const, food: f, group: '' }));
    }
    const yours = local.filter((f) => matches(q, f.name, f.brand)).slice(0, 8);
    const ids = new Set(yours.map((f) => f.id));
    const savedMeals = replacing ? [] : (meals.data ?? []).filter((m) => matches(q, m.name)).slice(0, 5);
    const dbFoods: Food[] = barcode ? (bc.data ? [bc.data] : []) : (db.data?.pages.flatMap((p) => p.results) ?? []);
    const dbRows = dbFoods.filter((f) => !ids.has(f.id)).slice(0, limit);
    return [
      ...yours.map((f) => ({ key: `f:${f.id}`, kind: 'food' as const, food: f, group: 'Your foods' })),
      ...savedMeals.map((m) => ({ key: `m:${m.id}`, kind: 'meal' as const, meal: m, group: 'Saved meals' })),
      ...dbRows.map((f) => ({ key: `d:${f.id}`, kind: 'food' as const, food: f, group: barcode ? 'Barcode' : 'Database' })),
    ];
  }, [q, tab, local, meals.data, recent.data, custom.data, db.data, bc.data, barcode, limit, replacing]);

  useEffect(() => setActive(0), [q, tab]);
  useEffect(() => setLimit(20), [dq]);
  useEffect(() => {
    document.getElementById(`${listId}-${active}`)?.scrollIntoView({ block: 'nearest' });
  }, [active, listId]);

  const dbLoading = !!q && q.length >= 2 && (q !== dq || (barcode ? bc.isFetching && !bc.data : db.isFetching && !db.data));
  const dbSources = db.data?.pages[0]?.sources;
  // USDA / Open Food Facts down (502), offline, or every remote source failed: say so, offer a retry.
  const downMsg = barcode ? (bc.isError ? foodSearchDownMessage({ error: bc.error, barcode: true }) : null) : foodSearchDownMessage({ error: db.isError ? db.error : null, sources: dbSources });
  const dbDown = !!downMsg;
  const hasMore = !barcode && (db.hasNextPage || (db.data?.pages.flatMap((p) => p.results).length ?? 0) > limit);

  const run = (r: Row, oneTap: boolean) => {
    if (r.kind === 'meal') return oneTap ? onOneTapMeal(r.meal) : onPickMeal(r.meal);
    return oneTap ? onOneTap(r.food) : onPick(r.food);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((i) => Math.min(rows.length - 1, i + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((i) => Math.max(0, i - 1));
    } else if (e.key === 'Enter' && rows[active]) {
      e.preventDefault();
      run(rows[active]!, e.metaKey || e.ctrlKey);
    } else if (e.key === 'Escape' && query) {
      e.preventDefault();
      e.stopPropagation();
      onQuery('');
    }
  };

  let lastGroup = '';
  const empty = !rows.length && !dbLoading;

  return (
    <div className="flex flex-col">
      <div className="sticky top-0 z-[1] flex flex-col gap-3 bg-popup px-4 pt-4 pb-3 md:px-5">
        <Input
          ref={inputRef}
          value={query}
          onChange={(e) => onQuery(e.currentTarget.value)}
          onKeyDown={onKeyDown}
          leading={<Search />}
          trailing={query ? <IconButton label="Clear search" icon={<X />} size="sm" variant="ghost" onClick={() => (onQuery(''), inputRef.current?.focus())} /> : undefined}
          placeholder="Search foods"
          aria-label="Search foods"
          role="combobox"
          aria-expanded
          aria-controls={listId}
          aria-activedescendant={rows[active] ? `${listId}-${active}` : undefined}
          aria-autocomplete="list"
          autoComplete="off"
          spellCheck={false}
          size="lg"
        />
        {!q && (
          <Segmented
            aria-label="Food lists"
            size="sm"
            block
            value={tab}
            onValueChange={setTab}
            options={[
              { value: 'recent', label: 'Recent' },
              { value: 'frequent', label: 'Frequent' },
              { value: 'mine', label: 'My foods' },
              ...(replacing ? [] : [{ value: 'meals' as const, label: 'Meals' }]),
            ]}
          />
        )}
      </div>
      <div id={listId} role="listbox" aria-label="Foods" className="flex flex-col px-2 pb-4 md:px-3">
        {rows.map((r, i) => {
          const heading = r.group && r.group !== lastGroup ? r.group : null;
          lastGroup = r.group;
          return (
            <div key={r.key} className="contents">
              {heading && (
                <div role="presentation" className="px-3 pt-4 pb-1.5 text-label font-normal text-fg-3">
                  {heading}
                </div>
              )}
              <ResultRow id={`${listId}-${i}`} row={r} active={i === active} onHover={() => setActive(i)} onOpen={() => run(r, false)} onAdd={() => run(r, true)} replacing={replacing} />
            </div>
          );
        })}
        {dbLoading && (
          <div className="flex flex-col gap-1 px-3 pt-3" aria-label="Searching the food database">
            {!rows.some((r) => r.group === 'Database') && <div className="pb-1.5 text-label font-normal text-fg-3">Database</div>}
            {[0, 1, 2].map((i) => (
              <div key={i} className="flex h-14 items-center gap-3">
                <div className="flex flex-1 flex-col gap-1.5">
                  <Skeleton className="h-4 w-2/3" />
                  <Skeleton className="h-3 w-1/3" />
                </div>
              </div>
            ))}
          </div>
        )}
        {!dbLoading && hasMore && (
          <Button variant="ghost" size="sm" className="mx-3 mt-2 self-start" onClick={() => (rows.filter((r) => r.group === 'Database').length >= limit && db.hasNextPage ? void db.fetchNextPage() : undefined, setLimit((l) => l + 20))}>
            Show more
          </Button>
        )}
        {q && dbDown && !dbLoading && (
          <div role="status" className="mx-3 mt-3 flex items-center justify-between gap-3 rounded-md bg-surface-2 px-3 py-2.5">
            <span className="text-body-sm text-fg-2">{downMsg}</span>
            <Button size="sm" variant="ghost" icon={<RotateCw />} loading={barcode ? bc.isFetching : db.isFetching} onClick={() => void (barcode ? bc.refetch() : db.refetch())}>
              Try again
            </Button>
          </div>
        )}
        {empty && q && !dbDown && (
          <div className="flex flex-col items-center gap-3 px-6 py-12 text-center">
            <div className="flex flex-col gap-1">
              <p className="text-title-3 text-fg-1">{barcode ? `No match for ${barcode}` : `No foods match “${q}”`}</p>
              <p className="text-body text-fg-2">{barcode ? 'Create it once and it will scan next time.' : 'Check the spelling, scan the barcode, or create it.'}</p>
            </div>
            <div className="flex flex-wrap justify-center gap-2">
              <Button size="sm" variant="secondary" icon={barcode ? <ScanBarcode /> : <Plus />} onClick={() => (barcode ? onCreate(undefined, barcode) : onCreate(q))}>
                {barcode ? 'Create food' : `Create “${q.length > 24 ? `${q.slice(0, 24)}…` : q}”`}
              </Button>
              {!replacing && (
                <Button size="sm" variant="ghost" onClick={onQuick}>
                  Quick add
                </Button>
              )}
            </div>
          </div>
        )}
        {empty && !q && (
          <p className="px-3 py-10 text-center text-body text-fg-3">
            {tab === 'recent' || tab === 'frequent'
              ? 'Foods you log show up here. Search to find your first one.'
              : tab === 'mine'
                ? 'No custom foods yet. Create one from the footer.'
                : "No saved meals yet. Save a meal from the diary's ⋯ menu to log it again in one tap."}
          </p>
        )}
      </div>
      <p className="px-5 pb-4 text-label font-normal text-fg-4 max-md:hidden">↑↓ to move · Enter for amount · ⌘Enter to add · Esc to clear</p>
    </div>
  );
}

function ResultRow({ id, row, active, onHover, onOpen, onAdd, replacing }: { id: string; row: Row; active: boolean; onHover: () => void; onOpen: () => void; onAdd: () => void; replacing: boolean }) {
  let name: string;
  let line2: ReactNode;
  let addLabel: string;
  if (row.kind === 'meal') {
    name = row.meal.name;
    line2 = `${plural(row.meal.items.length, 'item')} · ${formatKcal(row.meal.perPortion.kcal ?? 0)} kcal`;
    addLabel = `Add ${row.meal.name}`;
  } else {
    const f = row.food;
    const sv = servingSummary(f);
    name = f.name;
    line2 = (
      <>
        {sv.amount}
        {sv.kcal != null ? ` · ${formatKcal(sv.kcal)} kcal` : ''}
        {f.brand ? ` · ${f.brand}` : ''}
        {f.verified && <span className="text-label text-fg-3"> · Verified</span>}
      </>
    );
    addLabel = `${replacing ? 'Use' : 'Add'} ${f.name}, ${sv.amount}`;
  }
  return (
    <div
      id={id}
      role="option"
      aria-selected={active}
      onPointerMove={onHover}
      onClick={onOpen}
      className={cn('group flex min-h-14 cursor-default items-center gap-2 rounded-md px-3 py-2 transition-colors duration-(--dur-fast)', active ? 'bg-surface-3 light:bg-surface-active' : 'hover:bg-surface-3 light:hover:bg-surface-active')}
    >
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-body text-fg-1">{name}</span>
        <span className="num truncate text-body-sm text-fg-3">{line2}</span>
      </div>
      <IconButton
        label={addLabel}
        icon={<Plus />}
        size="sm"
        variant="ghost"
        tabIndex={-1}
        onClick={(e) => {
          e.stopPropagation();
          onAdd();
        }}
        className="pointer-coarse:size-11"
      />
    </div>
  );
}

// ───────────────────────────── serving picker (spec §3.3) ─────────────────────────────

function ServingPanel({ food: hit, date, meal, replacing, onAdd, onEditFood }: { food: Food; date: LocalDate; meal: MealSlot; replacing?: FoodEntry; onAdd: (food: Food, amount: { quantity: number; unit: string }) => void; onEditFood: () => void }) {
  const details = useFood(hit.id);
  const food = details.data ? { ...details.data, lastUsed: details.data.lastUsed ?? hit.lastUsed } : hit;
  const day = useNutritionDay(date);
  const navigate = useNavigate();
  const createFood = useCreateFood();
  const initial = replacing ? convertAmount(replacing, food) : defaultAmount(food);
  const [text, setText] = useState(formatAmount(initial.quantity));
  const [unit, setUnit] = useState(initial.unit);
  const [micros, setMicros] = useState(false);
  const amountRef = useRef<HTMLInputElement>(null);
  const units = unitOptions(food);
  const unitList = units.some((u) => u.value === unit) ? units : [{ value: unit, label: unit, kind: 'serving' as const }, ...units];
  const quantity = parseAmount(text);
  const preview = previewNutrients(food, quantity, unit);
  const microCount = preview ? Object.keys(preview.nutrients).filter((k) => !['kcal', 'proteinG', 'carbsG', 'fatG'].includes(k)).length : 0;
  const custom = food.source === 'custom';

  useEffect(() => {
    amountRef.current?.focus();
    amountRef.current?.select();
  }, []);

  const submit = () => quantity && preview && onAdd(food, { quantity, unit });

  return (
    <form
      className="flex flex-col gap-6 p-4 md:p-5"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <header className="flex flex-col gap-1">
        <h2 className="text-title-2 text-fg-1">{food.name}</h2>
        <p className="text-body-sm text-fg-3">{[food.brand, food.verified ? 'Verified' : null, food.dataType].filter(Boolean).join(' · ') || (custom ? 'My food' : '')}</p>
      </header>

      <div className="flex flex-col gap-3">
        <div className="grid grid-cols-[minmax(0,7rem)_minmax(0,1fr)] gap-3">
          <label className="flex flex-col gap-1.5">
            <span className="text-label text-fg-2">Amount</span>
            <Input
              ref={amountRef}
              value={text}
              inputMode="decimal"
              onChange={(e) => setText(e.currentTarget.value)}
              onFocus={(e) => e.currentTarget.select()}
              onKeyDown={(e) => {
                if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                  e.preventDefault();
                  const step = ['g', 'ml'].includes(unit) ? (e.shiftKey ? 50 : 10) : e.shiftKey ? 1 : 0.25;
                  const next = Math.max(step, (quantity ?? 0) + (e.key === 'ArrowUp' ? step : -step));
                  setText(formatAmount(Math.round(next * 100) / 100));
                }
              }}
              aria-invalid={quantity == null}
              className="num text-right"
              size="lg"
            />
          </label>
          <Select label="Unit" value={unit} onValueChange={setUnit} options={unitList.map((u) => ({ value: u.value, label: u.label }))} />
        </div>
        {food.servings.length > 0 && (
          <div className="flex flex-wrap gap-1.5" aria-label="Servings">
            {food.servings.slice(0, 6).map((sv) => (
              <button
                key={sv.label}
                type="button"
                onClick={() => {
                  setText('1');
                  setUnit(sv.label);
                }}
                aria-pressed={unit === sv.label && quantity === 1}
                className="h-7 rounded-full bg-surface-2 px-3 text-body-sm text-fg-2 outline-none transition-colors duration-(--dur-fast) hover:bg-surface-3 hover:text-fg-1 focus-visible:outline-2 focus-visible:outline-focus aria-pressed:bg-surface-active aria-pressed:text-fg-1"
              >
                {sv.label}
              </button>
            ))}
            {!food.servingOnly && (
              <button
                type="button"
                onClick={() => {
                  setText('100');
                  setUnit('g');
                }}
                aria-pressed={unit === 'g' && quantity === 100}
                className="h-7 rounded-full bg-surface-2 px-3 text-body-sm text-fg-2 outline-none transition-colors duration-(--dur-fast) hover:bg-surface-3 hover:text-fg-1 focus-visible:outline-2 focus-visible:outline-focus aria-pressed:bg-surface-active aria-pressed:text-fg-1"
              >
                100 g
              </button>
            )}
          </div>
        )}
      </div>

      <div className="flex flex-col gap-3 rounded-lg bg-surface-1 p-4">
        {preview ? <NutritionSummary n={preview.nutrients} /> : <p className="text-body text-fg-3">Enter an amount to see the nutrition.</p>}
        {preview?.grams != null && unit !== 'g' && quantity !== 1 && <p className="num text-body-sm text-fg-3">{amountLabel(quantity!, unit)} = {formatAmount(preview.grams)} g</p>}
        {preview && (
          <>
            <button
              type="button"
              onClick={() => setMicros((v) => !v)}
              aria-expanded={micros}
              className="flex items-center gap-1 self-start rounded-xs text-body-sm text-fg-3 outline-none hover:text-fg-1 focus-visible:outline-2 focus-visible:outline-focus"
            >
              <ChevronRight className={cn('size-3.5 transition-transform duration-(--dur-fast)', micros && 'rotate-90')} aria-hidden />
              Nutrients ({microCount})
            </button>
            {micros && <NutrientList nutrients={preview.nutrients} targets={day.data?.targets} />}
          </>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {custom ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              onEditFood();
              void navigate({ to: '/nutrition/foods/$id', params: { id: food.id } });
            }}
          >
            Edit food
          </Button>
        ) : (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            loading={createFood.isPending}
            onClick={() => createFood.mutate(foodInputOf(food), { onSuccess: (f) => toast.success(`Copied "${f.name}" to My foods`), onError: (e) => toast.error(e.message) })}
          >
            Copy to my foods
          </Button>
        )}
        <span className="flex-1" />
        <Button type="submit" variant="primary" disabled={!preview} kbd="enter">
          {replacing ? 'Replace' : `Add to ${MEAL_LABEL[meal]}`}
        </Button>
      </div>
    </form>
  );
}

// ───────────────────────────── quick add (spec §3.5) ─────────────────────────────

function QuickPanel({ inputRef, meal, onAdd }: { inputRef: React.RefObject<HTMLInputElement | null>; meal: MealSlot; onAdd: (q: { name?: string; nutrients: { kcal?: number; proteinG?: number; carbsG?: number; fatG?: number } }) => Promise<void> }) {
  const [kcal, setKcal] = useState<number | null>(null);
  const [p, setP] = useState<number | null>(null);
  const [c, setC] = useState<number | null>(null);
  const [f, setF] = useState<number | null>(null);
  const [label, setLabel] = useState('');
  const [busy, setBusy] = useState(false);
  const hint = macroKcalHint(kcal, p, c, f);
  const derived = kcal ?? (p != null || c != null || f != null ? Math.round((p ?? 0) * 4 + (c ?? 0) * 4 + (f ?? 0) * 9) : null);
  useEffect(() => {
    requestAnimationFrame(() => inputRef.current?.focus());
  }, [inputRef]);
  const submit = async () => {
    if (!derived) return;
    setBusy(true);
    try {
      await onAdd({
        ...(label.trim() ? { name: label.trim() } : {}),
        nutrients: { ...(kcal != null ? { kcal } : {}), ...(p != null ? { proteinG: p } : {}), ...(c != null ? { carbsG: c } : {}), ...(f != null ? { fatG: f } : {}) },
      });
      setKcal(null);
      setP(null);
      setC(null);
      setF(null);
      setLabel('');
      inputRef.current?.focus();
    } catch {
      /* toast shown */
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      className="flex flex-col gap-5 p-4 md:p-5"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <h2 className="text-title-2 text-fg-1">Quick add</h2>
      <label className="flex flex-col gap-1.5">
        <span className="text-label text-fg-2">Calories</span>
        <Input
          ref={inputRef}
          value={kcal ?? ''}
          inputMode="numeric"
          onChange={(e) => {
            const v = e.currentTarget.value.replace(/[^\d]/g, '');
            setKcal(v ? Math.min(20000, Number(v)) : null);
          }}
          trailing="kcal"
          size="lg"
          className="num"
          placeholder={kcal == null && derived ? formatKcal(derived) : '350'}
        />
        {kcal == null && derived ? <span className="num text-body-sm text-fg-3">From macros (4 / 4 / 9 kcal per g). Type to override.</span> : null}
      </label>
      <div className="grid grid-cols-3 gap-3">
        <NumberField label="Protein" value={p} onValueChange={setP} unit="g" min={0} scrub={false} />
        <NumberField label="Carbs" value={c} onValueChange={setC} unit="g" min={0} scrub={false} />
        <NumberField label="Fat" value={f} onValueChange={setF} unit="g" min={0} scrub={false} />
      </div>
      {hint != null && <p className="num -mt-2 text-body-sm text-fg-3">Macros add up to {formatKcal(hint)} kcal</p>}
      <label className="flex flex-col gap-1.5">
        <span className="text-label text-fg-2">Label (optional)</span>
        <Input value={label} onChange={(e) => setLabel(e.currentTarget.value)} placeholder="e.g. Office cake" maxLength={200} />
      </label>
      <div className="flex justify-end">
        <Button type="submit" variant="primary" disabled={!derived} loading={busy}>
          {derived ? `Add ${formatKcal(derived)} kcal to ${MEAL_LABEL[meal]}` : 'Add'}
        </Button>
      </div>
    </form>
  );
}

// ───────────────────────────── create food (spec §3.6, inside the sheet) ─────────────────────────────

function CreatePanel({ name, barcode, onCreated, onCancel }: { name?: string; barcode?: string; onCreated: (f: Food) => void; onCancel: () => void }) {
  const create = useCreateFood();
  return (
    <div className="flex flex-col gap-6 p-4 md:p-5">
      <h2 className="text-title-2 text-fg-1">Create food</h2>
      <FoodForm
        initialName={name}
        initialBarcode={barcode}
        submitLabel="Save and add"
        busy={create.isPending}
        onCancel={onCancel}
        onSubmit={(input) =>
          create.mutate(input, {
            onSuccess: (f) => onCreated(f),
            onError: (e) => toast.error(`Couldn't save: ${e.message}`),
          })
        }
      />
    </div>
  );
}

// ───────────────────────────── saved meal (spec §3.7) ─────────────────────────────

const PORTIONS = [
  { value: '0.5', label: '0.5×' },
  { value: '1', label: '1×' },
  { value: '1.5', label: '1.5×' },
  { value: '2', label: '2×' },
];

function MealPanel({ meal, slot, onAdd }: { meal: SavedMeal; slot: MealSlot; onAdd: (items: number[], portions: number) => Promise<void> }) {
  const [on, setOn] = useState<boolean[]>(() => meal.items.map(() => true));
  const [portion, setPortion] = useState<number | null>(1);
  const [busy, setBusy] = useState(false);
  const picked = on.map((v, i) => (v ? i : -1)).filter((i) => i >= 0);
  const scale = (portion ?? 1) / meal.yields;
  const kcal = picked.reduce((a, i) => a + (meal.items[i]!.nutrients.kcal ?? 0) * scale, 0);
  return (
    <div className="flex flex-col gap-5 p-4 md:p-5">
      <header className="flex flex-col gap-1">
        <h2 className="text-title-2 text-fg-1">{meal.name}</h2>
        {meal.note && <p className="text-body-sm text-fg-3">{meal.note}</p>}
      </header>
      <ul className="flex flex-col">
        {meal.items.map((it, i) => (
          <li key={i} className="flex min-h-12 items-center gap-3 border-b border-line-1 last:border-b-0">
            <Checkbox checked={on[i]!} onCheckedChange={(v) => setOn(on.map((x, j) => (j === i ? v : x)))} aria-label={it.name} />
            <div className="flex min-w-0 flex-1 flex-col">
              <span className="truncate text-body text-fg-1">{it.name}</span>
              <span className="num text-body-sm text-fg-3">{amountLabel(Math.round(it.quantity * scale * 100) / 100, it.unit)}</span>
            </div>
            <span className="num text-body text-fg-2">{formatKcal((it.nutrients.kcal ?? 0) * scale)}</span>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap items-end gap-3">
        <div className="flex flex-col gap-1.5">
          <span className="text-label text-fg-2">Portion</span>
          <Segmented aria-label="Portion" size="sm" value={PORTIONS.some((p) => Number(p.value) === portion) ? String(portion) : ''} onValueChange={(v) => setPortion(Number(v))} options={PORTIONS} />
        </div>
        <NumberField label="Custom" value={portion} onValueChange={setPortion} min={0.1} step={0.25} unit="×" size="sm" scrub={false} className="w-32" />
      </div>
      <div className="flex items-center justify-between gap-3">
        <span className="num text-body-sm text-fg-3">{formatKcal(kcal)} kcal</span>
        <Button
          variant="primary"
          disabled={!picked.length || !portion}
          loading={busy}
          onClick={async () => {
            setBusy(true);
            try {
              await onAdd(picked, portion ?? 1);
            } finally {
              setBusy(false);
            }
          }}
        >
          Add {plural(picked.length, 'item')} to {MEAL_LABEL[slot]}
        </Button>
      </div>
    </div>
  );
}

