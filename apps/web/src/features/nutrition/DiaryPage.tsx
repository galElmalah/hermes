/**
 * Nutrition home — the diary for one day (UX spec §2). Answers "how much can I still eat today, and
 * is what's logged right?": the ring + macro bars (aside), the four meals with their entries, water,
 * the agent review banner, copy/move/clear with Undo, multi-select and the Nutrition shortcuts.
 */
import type { FoodEntry, LocalDate, MealSlot, NutrientKey, NutritionDay } from '@cadence/core';
import { addDays } from '@cadence/core/time';
import { NUTRIENT_META } from '@cadence/core';
import { Link, useNavigate, useParams, useSearch } from '@tanstack/react-router';
import { Apple, Bot, Check, ChevronLeft, ChevronRight, Copy, Ellipsis, Plus, Settings2, Trash2, X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';
import { cn } from '@/lib/cn';
import { formatWeight, MINUS } from '@/lib/format';
import { useIsMobile } from '@/lib/hooks';
import { useWeight } from '@/lib/queries/weight';
import { useUnits } from '@/lib/units';
import { spring } from '@/motion/tokens';
import type { NutritionDaySearch } from '@/shell/search';
import { useShortcut } from '@/shell/shortcuts';
import { Button, ContextMenu, EmptyState, IconButton, Menu, Meter, MonthGrid, Popover, Section, Skeleton, Tooltip, type MenuEntry } from '@/ui';
import { toast } from '@/ui/toast';
import { closeAddFood, getAddFood, openAddFood, useAddFood } from './addStore';
import { EntryEditor } from './EntryEditor';
import { NutritionFrame } from './layout';
import { amountLabel, dayLabel, entryAriaLabel, formatKcal, formatNutrient, macroLine, MEAL_LABEL, MEALS, mealNow, nextDay, plural, prevDay, reviewBannerTitle, shortDate } from './model';
import { AnchoredPopover, CalorieRing, DateMealPicker, MacroBars, NameForm, RingSkeleton, Sheet, SourceGlyph, WaterRow } from './parts';
import { useCreateMealFromEntries, useDiaryActions, useNutritionDay, usePrefetchDay, useSetDayComplete, type DiaryActions } from './queries';
import { useNutritionTodayState } from './today';

// ───────────────────────────── in-memory clipboard (spec §5: ⌘C / ⌘V) ─────────────────────────────

let clipboard: { ids: string[]; label: string } | null = null;

// ───────────────────────────── page ─────────────────────────────

export function NutritionDayPage() {
  const params = useParams({ strict: false }) as { date?: string };
  const search = useSearch({ strict: false }) as NutritionDaySearch;
  const navigate = useNavigate();
  const { today, ready } = useNutritionTodayState();
  const date = params.date ?? today;
  const enabled = !!params.date || ready;
  const q = useNutritionDay(date, enabled);
  const yesterday = useNutritionDay(prevDay(date), enabled);
  const prefetch = usePrefetchDay();
  const actions = useDiaryActions();
  const units = useUnits();
  const mobile = useIsMobile();
  const day = q.data?.date === date ? q.data : undefined;

  useEffect(() => {
    prefetch(nextDay(date));
  }, [date]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── navigation ──
  const goDay = useCallback(
    (d: LocalDate, replace = false) => void navigate({ to: d === today ? '/nutrition' : '/nutrition/day/$date', params: d === today ? {} : { date: d }, replace, resetScroll: false } as never),
    [navigate, today],
  );

  // ── add sheet ⇄ ?add= ──
  const sheet = useAddFood();
  const openAdd = useCallback(
    (meal: MealSlot = mealNow(), panel?: 'quick') => void navigate({ to: '.', search: (p: NutritionDaySearch) => ({ ...p, add: meal, ...(panel ? { panel } : { panel: undefined }) }) } as never),
    [navigate],
  );
  useEffect(() => {
    if (search.add) {
      openAddFood({
        date,
        meal: search.add,
        panel: search.panel ?? 'search',
        onClose: () => void navigate({ to: '.', search: (p: NutritionDaySearch) => ({ ...p, add: undefined, panel: undefined }), replace: true } as never),
      });
    } else if (getAddFood().open && getAddFood().onClose) {
      closeAddFood();
    }
  }, [search.add, search.panel, date]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── selection, editor, review ──
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<{ id: string; anchor: HTMLElement | null } | null>(null);
  const [reviewing, setReviewing] = useState(false);
  useEffect(() => {
    setSelected(new Set());
    setEditing(null);
    setReviewing(false);
  }, [date]);

  const entries = useMemo(() => day?.meals.flatMap((m) => m.entries) ?? [], [day]);
  const unreviewed = entries.filter((e) => e.source === 'agent' && e.reviewedAt == null);
  const editingEntry = editing ? entries.find((e) => e.id === editing.id) : undefined;
  useEffect(() => {
    if (editing && day && !editingEntry && !editing.id.startsWith('tmp_')) setEditing(null);
  }, [editing, editingEntry, day]);
  // Moving the entry to another meal re-mounts its row there (the old row animates out and detaches),
  // so follow it: re-anchor the editor to the new row and bring it into view.
  const editMeal = editingEntry?.meal;
  useEffect(() => {
    if (!editing || !editMeal) return;
    // after the row's enter animation has given it its height
    const t = setTimeout(() => {
      const el = document.querySelector<HTMLElement>(`section[aria-labelledby="meal-${editMeal}"] [data-entry-id="${CSS.escape(editing.id)}"]`);
      if (!el || el === editing.anchor) return;
      el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      setEditing((cur) => (cur && cur.id === editing.id ? { ...cur, anchor: el } : cur));
    }, 180);
    return () => clearTimeout(t);
  }, [editMeal]); // eslint-disable-line react-hooks/exhaustive-deps

  // "All caught up" once the last unreviewed entry of this day is reviewed
  const prevUnreviewed = useRef<{ date: string; n: number } | null>(null);
  useEffect(() => {
    if (!day) return;
    const p = prevUnreviewed.current;
    if (p && p.date === day.date && p.n > 0 && day.unreviewedCount === 0) toast.success('All caught up');
    prevUnreviewed.current = { date: day.date, n: day.unreviewedCount };
  }, [day]);

  const rowEl = (id: string) => document.querySelector<HTMLElement>(`[data-entry-id="${CSS.escape(id)}"]`);
  const openEditor = (e: FoodEntry, el?: HTMLElement | null) => setEditing({ id: e.id, anchor: el ?? rowEl(e.id) });
  const startReview = () => {
    const first = unreviewed[0];
    if (!first) return;
    setReviewing(true);
    const el = rowEl(first.id);
    el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    openEditor(first, el);
  };
  const nextReview = () => {
    const rest = unreviewed.filter((e) => e.id !== editing?.id);
    if (!rest.length) {
      setEditing(null);
      setReviewing(false);
      return;
    }
    const el = rowEl(rest[0]!.id);
    el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    openEditor(rest[0]!, el);
  };

  const toggleSelect = (id: string) =>
    setSelected((s) => {
      const n = new Set(s);
      n.has(id) ? n.delete(id) : n.add(id);
      return n;
    });
  const selectedEntries = entries.filter((e) => selected.has(e.id));

  // ── shortcuts (spec §1.1) ──
  const noSheet = !sheet.open;
  const focusedEntry = () => {
    const id = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('[data-entry-id]')?.dataset.entryId;
    return id ? entries.find((e) => e.id === id) : undefined;
  };
  const focusedMeal = (): MealSlot | undefined => {
    const el = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('[data-meal]');
    return el?.dataset.meal as MealSlot | undefined;
  };
  useShortcut('nutrition.add', () => openAdd(), { enabled: noSheet });
  useShortcut('nutrition.quick', () => openAdd(mealNow(), 'quick'), { enabled: noSheet });
  useShortcut('left', () => goDay(prevDay(date), true), { enabled: noSheet && !editing });
  useShortcut('right', () => goDay(nextDay(date), true), { enabled: noSheet && !editing });
  useShortcut('nutrition.today', () => goDay(today), { enabled: noSheet });
  useShortcut('nutrition.water', () => day && actions.setWater(date, day.water.totalMl + day.water.glassMl), { enabled: noSheet && !!day });
  useShortcut('nutrition.review', startReview, { enabled: noSheet && unreviewed.length > 0 });
  useShortcut(
    'backspace',
    () => {
      const e = focusedEntry();
      if (e) {
        const rows = [...document.querySelectorAll<HTMLElement>('[data-entry-id]')];
        const i = rows.findIndex((r) => r.dataset.entryId === e.id);
        actions.remove([e]);
        requestAnimationFrame(() => (rows[i + 1] ?? rows[i - 1])?.focus());
      }
    },
    { enabled: noSheet && !editing },
  );
  useShortcut(
    'mod+c',
    () => {
      if (window.getSelection()?.toString()) return;
      const e = focusedEntry();
      const m = focusedMeal();
      const list = selectedEntries.length ? selectedEntries : e ? [e] : m ? (day?.meals.find((x) => x.meal === m)?.entries ?? []) : [];
      if (!list.length) return;
      clipboard = { ids: list.map((x) => x.id), label: list.length === 1 ? list[0]!.name : m && !e ? MEAL_LABEL[m] : plural(list.length, 'item') };
      toast(`Copied ${clipboard.label} · paste with ⌘V on any meal`);
    },
    { enabled: noSheet && !editing, allowInInputs: false, preventDefault: false },
  );
  useShortcut(
    'mod+v',
    () => {
      const m = focusedMeal() ?? focusedEntry()?.meal;
      if (!clipboard || !m) return;
      void actions.copy({ ids: clipboard.ids }, { date, meal: m });
    },
    { enabled: noSheet && !editing, allowInInputs: false, preventDefault: false },
  );
  useShortcut('esc', () => setSelected(new Set()), { enabled: selected.size > 0 && noSheet && !editing });

  // ── header ──
  const toolbar = <DateSwitcher date={date} today={today} onDate={goDay} />;
  const headerActions = (
    <div className="flex items-center gap-1">
      <DayMenu day={day} date={date} today={today} actions={actions} yesterdayCount={yesterday.data?.date === prevDay(date) ? yesterday.data.entryCount : 0} />
      <Tooltip content="Targets">
        <Link
          to="/nutrition/targets"
          aria-label="Targets"
          className="flex size-8 items-center justify-center rounded-md text-fg-2 outline-none transition-colors duration-(--dur-fast) hover:bg-surface-2 hover:text-fg-1 focus-visible:outline-2 focus-visible:outline-focus"
        >
          <Settings2 className="size-4" />
        </Link>
      </Tooltip>
    </div>
  );

  const planned = date > today;
  const empty = day && day.entryCount === 0;
  const yCount = yesterday.data?.date === prevDay(date) ? yesterday.data.entryCount : 0;

  return (
    <NutritionFrame title="Nutrition" eyebrow={dayLabel(date, today) === 'Today' ? undefined : dayLabel(date, today)} toolbar={toolbar} actions={headerActions}>
      {q.isError && !day ? (
        <ErrorBanner onRetry={() => void q.refetch()} />
      ) : (
        <div className="flex flex-col gap-8">
          {day && (
          <AnimatePresence initial={false}>
            {unreviewed.length > 0 && (
              <motion.div key="review" initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }} transition={spring.smooth} className="overflow-hidden">
                <ReviewBanner entries={entries} unreviewed={unreviewed} date={date} today={today} onReview={startReview} onMarkAll={() => actions.review(unreviewed)} />
              </motion.div>
            )}
          </AnimatePresence>
          )}

          <div className="grid items-start gap-10 lg:grid-cols-[minmax(0,1fr)_288px] lg:grid-rows-[auto_1fr] lg:gap-x-12 xl:gap-x-16">
            {/* summary: ring + macros (aside on desktop, first on phones) */}
            <section aria-label="Calories and macros" className="flex flex-col gap-8 lg:col-start-2 lg:row-start-1">
              {day ? (
                <>
                  <CalorieRing
                    day={day}
                    planned={planned}
                    onSetTarget={() => void navigate({ to: '/nutrition/targets' })}
                    targetsLink={
                      <Link to="/nutrition/targets" className="text-fg-1 underline underline-offset-2">
                        Edit targets
                      </Link>
                    }
                  />
                  <MacroBars totals={day.totals} targets={day.targets} split={day.macroSplit} />
                </>
              ) : (
                <>
                  <RingSkeleton />
                  <div className="flex flex-col gap-4">
                    {[0, 1, 2, 3].map((i) => (
                      <Skeleton key={i} className="h-6 w-full" />
                    ))}
                  </div>
                </>
              )}
            </section>

            {/* meals */}
            <div className="flex min-w-0 flex-col gap-8 lg:col-start-1 lg:row-span-2 lg:row-start-1">
              {!day ? (
                <MealsSkeleton />
              ) : empty ? (
                <EmptyDay date={date} today={today} yesterdayCount={yCount} onAdd={() => openAdd()} onCopyYesterday={() => void actions.copy({ from: { date: prevDay(date) } }, { date })} />
              ) : (
                MEALS.map((meal) => (
                  <MealBlock
                    key={meal}
                    day={day}
                    meal={meal}
                    today={today}
                    yesterdayMeal={yesterday.data?.date === prevDay(date) ? yesterday.data.meals.find((m) => m.meal === meal)?.entries ?? [] : []}
                    actions={actions}
                    selected={selected}
                    editingId={editing?.id}
                    onAdd={(panel) => openAdd(meal, panel)}
                    onOpen={(e, el, ev) => {
                      if (ev && (ev.shiftKey || ev.metaKey || ev.ctrlKey)) return toggleSelect(e.id);
                      if (selected.size) return toggleSelect(e.id);
                      openEditor(e, el);
                    }}
                  />
                ))
              )}
              {day && !empty && <NutrientsToday day={day} />}
            </div>

            {/* water + weight */}
            <div className="flex flex-col gap-8 lg:col-start-2 lg:row-start-2">
              {day ? <WaterRow day={day} imperial={units.system === 'imperial'} onSet={(ml) => actions.setWater(date, ml)} /> : <Skeleton className="h-16 w-full" />}
              <WeightSummary date={date} />
            </div>
          </div>
        </div>
      )}

      {/* entry editor: popover anchored to the row (desktop) / bottom sheet (phones) */}
      {editingEntry &&
        (mobile ? (
          <Sheet open onOpenChange={(o) => !o && (setEditing(null), setReviewing(false))} title={`Edit ${editingEntry.name}`}>
            <div className="p-4">
              <EntryEditor
                entry={editingEntry}
                day={day}
                actions={actions}
                review={reviewing ? { hasNext: unreviewed.filter((e) => e.id !== editingEntry.id).length > 0, onNext: nextReview } : null}
                onClose={() => (setEditing(null), setReviewing(false))}
              />
            </div>
          </Sheet>
        ) : (
          <AnchoredPopover
            open
            onOpenChange={(o) => !o && (setEditing(null), setReviewing(false))}
            anchor={editing?.anchor?.isConnected ? editing.anchor : rowEl(editingEntry.id)}
            title={`Edit ${editingEntry.name}`}
            side="bottom"
            align="end"
            width={380}
          >
            <EntryEditor
              entry={editingEntry}
              day={day}
              actions={actions}
              review={reviewing ? { hasNext: unreviewed.filter((e) => e.id !== editingEntry.id).length > 0, onNext: nextReview } : null}
              onClose={() => (setEditing(null), setReviewing(false))}
            />
          </AnchoredPopover>
        ))}

      <SelectionBar entries={selectedEntries} date={date} today={today} actions={actions} onClear={() => setSelected(new Set())} />
    </NutritionFrame>
  );
}

// ───────────────────────────── date switcher (spec §2.2) ─────────────────────────────

function DateSwitcher({ date, today, onDate }: { date: LocalDate; today: LocalDate; onDate: (d: LocalDate, replace?: boolean) => void }) {
  return (
    <div className="flex items-center gap-1">
      <IconButton label="Previous day" icon={<ChevronLeft />} size="sm" variant="ghost" kbd="left" onClick={() => onDate(prevDay(date), true)} />
      <Popover
        title="Pick a day"
        trigger={
          <button type="button" className="num h-8 min-w-24 rounded-md px-2 text-body-sm font-medium text-fg-1 outline-none transition-colors duration-(--dur-fast) hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-focus">
            {dayLabel(date, today)}
          </button>
        }
      >
        {(close) => (
          <MonthGrid
            value={date}
            today={today}
            onSelect={(d) => {
              onDate(d);
              close();
            }}
          />
        )}
      </Popover>
      <IconButton label="Next day" icon={<ChevronRight />} size="sm" variant="ghost" kbd="right" onClick={() => onDate(nextDay(date), true)} />
      {date !== today && (
        <Button size="sm" variant="secondary" kbd="t" onClick={() => onDate(today)} className="ml-1">
          Today
        </Button>
      )}
    </div>
  );
}

// ───────────────────────────── day menu (spec §5) ─────────────────────────────

function DayMenu({ day, date, today, actions, yesterdayCount }: { day?: NutritionDay; date: LocalDate; today: LocalDate; actions: DiaryActions; yesterdayCount: number }) {
  const [picker, setPicker] = useState<null | 'to' | 'from'>(null);
  const complete = useSetDayComplete();
  const anchor = useRef<HTMLButtonElement>(null);
  const entries = day?.meals.flatMap((m) => m.entries) ?? [];
  const items: MenuEntry[] = [
    { label: 'Copy this day to…', onSelect: () => setPicker('to'), disabled: !entries.length },
    { label: 'Copy from another day…', onSelect: () => setPicker('from') },
    ...(yesterdayCount ? [{ label: 'Copy from yesterday', onSelect: () => void actions.copy({ from: { date: prevDay(date) } }, { date }) }] : []),
    { type: 'separator' },
    day?.complete
      ? { label: 'Mark day incomplete', onSelect: () => complete.mutate({ date, complete: false }) }
      : { label: 'Mark day complete', onSelect: () => complete.mutate({ date, complete: true }) },
    { type: 'separator' },
    { label: 'Clear day', destructive: true, disabled: !entries.length, onSelect: () => actions.clear(date, undefined, entries) },
  ];
  return (
    <>
      <Menu trigger={<IconButton ref={anchor} label="Day actions" icon={<Ellipsis />} size="sm" variant="ghost" />} items={items} />
      <AnchoredPopover open={picker !== null} onOpenChange={(o) => !o && setPicker(null)} anchor={anchor.current} title={picker === 'to' ? 'Copy this day to' : 'Copy from another day'} width={300} align="end">
        {picker && (
          <div className="flex flex-col gap-2">
            <p className="text-label text-fg-3">{picker === 'to' ? 'Copy this day to' : `Copy into ${dayLabel(date, today)} from`}</p>
            <DateMealPicker
              verb="Copy"
              count={picker === 'to' ? entries.length : 0}
              initialDate={picker === 'to' ? nextDay(date) : prevDay(date)}
              initialMeal={null}
              today={today}
              onCancel={() => setPicker(null)}
              onSubmit={(to) => {
                if (picker === 'to') void actions.copy({ from: { date } }, to);
                else void actions.copy({ from: { date: to.date } }, { date, ...(to.meal ? { meal: to.meal } : {}) });
                setPicker(null);
              }}
            />
          </div>
        )}
      </AnchoredPopover>
    </>
  );
}

// ───────────────────────────── review banner (spec §2.6) ─────────────────────────────

function ReviewBanner({ entries, unreviewed, date, today, onReview, onMarkAll }: { entries: FoodEntry[]; unreviewed: FoodEntry[]; date: LocalDate; today: LocalDate; onReview: () => void; onMarkAll: () => void }) {
  return (
    <div role="status" className="flex flex-col gap-3 rounded-lg bg-surface-1 px-4 py-3.5 sm:flex-row sm:items-center">
      <Bot className="hidden size-4 shrink-0 text-fg-2 sm:block" aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="text-body font-medium text-fg-1">{reviewBannerTitle(entries, date, today)}</p>
        <p className="text-body text-fg-2">
          {unreviewed.length} not reviewed yet. Check the amounts, especially anything marked estimated.
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <Button size="sm" variant="secondary" kbd="r" onClick={onReview}>
          Review
        </Button>
        <Button size="sm" variant="ghost" onClick={onMarkAll}>
          Mark all reviewed
        </Button>
      </div>
    </div>
  );
}

// ───────────────────────────── meals (spec §2.5) ─────────────────────────────

function MealBlock({
  day,
  meal,
  today,
  yesterdayMeal,
  actions,
  selected,
  editingId,
  onAdd,
  onOpen,
}: {
  day: NutritionDay;
  meal: MealSlot;
  today: LocalDate;
  yesterdayMeal: FoodEntry[];
  actions: DiaryActions;
  selected: Set<string>;
  editingId?: string;
  onAdd: (panel?: 'quick') => void;
  onOpen: (e: FoodEntry, el: HTMLElement | null, ev?: ReactMouseEvent) => void;
}) {
  const m = day.meals.find((x) => x.meal === meal)!;
  const n = m.entries.length;
  const toReview = m.entries.filter((e) => e.source === 'agent' && e.reviewedAt == null);
  const [picker, setPicker] = useState<null | 'copy' | 'move' | 'save'>(null);
  const headRef = useRef<HTMLDivElement>(null);
  const saveMeal = useCreateMealFromEntries();
  const copyYesterday = () => void actions.copy({ from: { date: prevDay(day.date), meal } }, { date: day.date, meal });
  const items: MenuEntry[] = [
    { label: 'Add food', onSelect: () => onAdd() },
    { label: 'Quick add', onSelect: () => onAdd('quick') },
    ...(yesterdayMeal.length ? [{ label: 'Copy from yesterday', onSelect: copyYesterday }] : []),
    { label: 'Copy to…', disabled: !n, onSelect: () => setPicker('copy') },
    { label: 'Move to…', disabled: !n, onSelect: () => setPicker('move') },
    { label: 'Save as meal…', disabled: !n, onSelect: () => setPicker('save') },
    ...(toReview.length ? [{ label: 'Mark all reviewed', onSelect: () => actions.review(toReview) }] : []),
    { type: 'separator' },
    { label: 'Clear meal', destructive: true, disabled: !n, onSelect: () => actions.clear(day.date, meal, m.entries) },
  ];
  return (
    <section aria-labelledby={`meal-${meal}`} className="flex flex-col">
      <div ref={headRef} data-meal={meal} tabIndex={-1} className="flex min-h-11 items-center gap-3 rounded-md outline-none focus-visible:outline-2 focus-visible:outline-focus">
        <h3 id={`meal-${meal}`} className="text-title-3 text-fg-1">
          {MEAL_LABEL[meal]}
        </h3>
        {toReview.length > 0 && <span className="text-body-sm text-fg-3">{toReview.length} to review</span>}
        <span className="flex-1" />
        <span className="num text-body text-fg-2">{n ? `${formatKcal(m.totals.kcal ?? 0)} kcal` : '—'}</span>
        <Menu trigger={<IconButton label={`${MEAL_LABEL[meal]} actions`} icon={<Ellipsis />} size="sm" variant="ghost" className="-mr-1.5" />} items={items} />
      </div>
      {n > 0 && <p className="num -mt-1 mb-1 text-body-sm text-fg-3">{macroLine(m.totals)}</p>}
      <ul className="flex flex-col">
        <AnimatePresence initial={false}>
          {m.entries.map((e) => (
            <motion.li key={e.id} layout="position" initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, height: 0 }} transition={spring.snappy}>
              <EntryRow entry={e} day={day} today={today} actions={actions} selected={selected.has(e.id)} active={editingId === e.id} onOpen={onOpen} />
            </motion.li>
          ))}
        </AnimatePresence>
      </ul>
      <div className="flex items-center gap-1">
        <AddRow onClick={() => onAdd()}>
          <Plus className="size-3.5" aria-hidden />
          Add food
        </AddRow>
        {n === 0 && yesterdayMeal.length > 0 && (
          <AddRow onClick={copyYesterday}>
            <Copy className="size-3.5" aria-hidden />
            Copy from yesterday
          </AddRow>
        )}
      </div>
      <AnchoredPopover open={picker !== null} onOpenChange={(o) => !o && setPicker(null)} anchor={headRef.current} title={picker === 'save' ? 'Save as meal' : picker === 'copy' ? 'Copy to' : 'Move to'} width={300} align="end">
        {picker === 'save' ? (
          <NameForm
            initial={`${MEAL_LABEL[meal]}, ${shortDate(day.date)}`}
            submitLabel="Save meal"
            onSubmit={(name) => {
              saveMeal.mutate({ sel: { from: { date: day.date, meal } }, name, defaultMeal: meal });
              setPicker(null);
            }}
          />
        ) : picker ? (
          <DateMealPicker
            verb={picker === 'copy' ? 'Copy' : 'Move'}
            count={n}
            initialDate={picker === 'copy' ? nextDay(day.date) : day.date}
            initialMeal={null}
            today={today}
            onCancel={() => setPicker(null)}
            onSubmit={(to) => {
              if (picker === 'copy') void actions.copy({ from: { date: day.date, meal } }, { date: to.date, meal: to.meal ?? meal });
              else actions.moveMany(m.entries, { date: to.date, meal: to.meal ?? meal });
              setPicker(null);
            }}
          />
        ) : null}
      </AnchoredPopover>
    </section>
  );
}

function AddRow({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="-ml-2 flex h-9 items-center gap-1.5 rounded-md px-2 text-body-sm text-fg-3 outline-none transition-colors duration-(--dur-fast) hover:bg-surface-1 hover:text-accent-ink focus-visible:outline-2 focus-visible:outline-focus pointer-coarse:h-11"
    >
      {children}
    </button>
  );
}

function EntryRow({
  entry: e,
  day,
  today,
  actions,
  selected,
  active,
  onOpen,
}: {
  entry: FoodEntry;
  day: NutritionDay;
  today: LocalDate;
  actions: DiaryActions;
  selected: boolean;
  active: boolean;
  onOpen: (e: FoodEntry, el: HTMLElement | null, ev?: ReactMouseEvent) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [copyOpen, setCopyOpen] = useState<null | 'copy' | 'move'>(null);
  const unreviewed = e.source === 'agent' && e.reviewedAt == null;
  const pending = e.id.startsWith('tmp_');
  const tip = `P ${Math.round(e.nutrients.proteinG ?? 0)} · C ${Math.round(e.nutrients.carbsG ?? 0)} · F ${Math.round(e.nutrients.fatG ?? 0)} g`;
  const menu: MenuEntry[] = [
    { label: 'Edit', onSelect: () => onOpen(e, ref.current) },
    ...(unreviewed ? [{ label: 'Mark reviewed', onSelect: () => actions.review([e]) }] : []),
    { label: 'Copy to…', onSelect: () => setCopyOpen('copy') },
    { label: 'Move to…', onSelect: () => setCopyOpen('move') },
    { label: 'Duplicate', onSelect: () => void actions.duplicate(e) },
    { label: 'Replace food…', onSelect: () => openAddFood({ date: e.date, meal: e.meal, query: e.name, replace: e }) },
    { type: 'separator' },
    { label: 'Delete', destructive: true, onSelect: () => actions.remove([e]) },
  ];
  // an unlabelled quick add is already called "Quick add"; don't repeat it on the second line
  const amount = e.kind === 'quick' ? (e.quantity === 1 ? (e.name.trim().toLowerCase() === 'quick add' ? null : 'Quick add') : `${amountLabel(e.quantity, e.unit)}`) : amountLabel(e.quantity, e.unit);
  const line2 = [amount, e.brand, e.estimated ? 'estimated' : null].filter(Boolean).join(' · ');
  return (
    <ContextMenu items={menu} className="block">
      <div
        ref={ref}
        role="button"
        tabIndex={0}
        data-entry-id={e.id}
        aria-label={entryAriaLabel(e)}
        aria-pressed={selected || undefined}
        aria-busy={pending || undefined}
        onClick={(ev) => !pending && onOpen(e, ref.current, ev)}
        onKeyDown={(ev) => {
          if ((ev.key === 'Enter' || ev.key === ' ') && ev.target === ev.currentTarget) {
            ev.preventDefault();
            onOpen(e, ref.current);
          } else if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
            const rows = [...document.querySelectorAll<HTMLElement>('[data-entry-id]')];
            const i = rows.indexOf(ev.currentTarget);
            const next = rows[i + (ev.key === 'ArrowDown' ? 1 : -1)];
            if (next) {
              ev.preventDefault();
              next.focus();
            }
          }
        }}
        className={cn(
          'group relative -mx-2 flex min-h-[52px] cursor-default items-center gap-3 rounded-md px-2 py-1.5 outline-none transition-colors duration-(--dur-fast)',
          'hover:bg-surface-1 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus',
          (selected || active) && 'bg-surface-2 hover:bg-surface-2',
          pending && 'opacity-60',
        )}
      >
        <Tooltip content={tip} side="left">
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="flex min-w-0 items-center gap-1.5">
              {unreviewed && <span className="size-1.5 shrink-0 rounded-full border border-fg-2" aria-hidden />}
              <span className="truncate text-body text-fg-1">{e.name}</span>
            </span>
            <span className="min-h-[1lh] truncate text-body-sm text-fg-3">{line2}</span>
          </div>
        </Tooltip>
        <span className="num shrink-0 text-body text-fg-1 group-hover:hidden group-focus-within:hidden pointer-coarse:!inline">{formatKcal(e.nutrients.kcal ?? 0)}</span>
        <span className="shrink-0 group-hover:hidden group-focus-within:hidden pointer-coarse:!flex">
          <SourceGlyph entry={e} />
        </span>
        {/* hover / focus actions (spec §2.5) */}
        <span className="hidden shrink-0 items-center gap-0.5 group-hover:flex group-focus-within:flex pointer-coarse:!hidden" onClick={(ev) => ev.stopPropagation()}>
          <span className="num mr-1 text-body text-fg-1">{formatKcal(e.nutrients.kcal ?? 0)}</span>
          {unreviewed && <IconButton label="Mark reviewed" icon={<Check />} size="sm" variant="ghost" onClick={() => actions.review([e])} />}
          <AnchoredPopover
            open={copyOpen !== null}
            onOpenChange={(o) => !o && setCopyOpen(null)}
            trigger={<IconButton label="Copy to…" icon={<Copy />} size="sm" variant="ghost" onClick={() => setCopyOpen('copy')} />}
            title={copyOpen === 'move' ? 'Move to' : 'Copy to'}
            width={300}
            align="end"
          >
            {copyOpen && (
              <DateMealPicker
                verb={copyOpen === 'copy' ? 'Copy' : 'Move'}
                count={1}
                initialDate={copyOpen === 'copy' ? nextDay(day.date) : day.date}
                initialMeal={null}
                today={today}
                onCancel={() => setCopyOpen(null)}
                onSubmit={(to) => {
                  if (copyOpen === 'copy') void actions.copy({ ids: [e.id] }, { date: to.date, meal: to.meal ?? e.meal });
                  else actions.moveEntry(e, { date: to.date, meal: to.meal ?? e.meal });
                  setCopyOpen(null);
                }}
              />
            )}
          </AnchoredPopover>
          <IconButton label="Delete" icon={<Trash2 />} size="sm" variant="ghost" onClick={() => actions.remove([e])} />
        </span>
      </div>
    </ContextMenu>
  );
}

// ───────────────────────────── selection bar (spec §2.5 multi-select) ─────────────────────────────

function SelectionBar({ entries, date, today, actions, onClear }: { entries: FoodEntry[]; date: LocalDate; today: LocalDate; actions: DiaryActions; onClear: () => void }) {
  const [picker, setPicker] = useState<null | 'copy' | 'move'>(null);
  const unreviewed = entries.filter((e) => e.reviewedAt == null);
  return (
    <AnimatePresence>
      {entries.length > 0 && (
        <motion.div
          initial={{ opacity: 0, y: 16 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: 16 }}
          transition={spring.snappy}
          className="fixed inset-x-0 bottom-[calc(var(--bottom-bar-h)+1rem)] z-(--z-sticky) flex justify-center px-4"
        >
          <div role="toolbar" aria-label="Selected entries" className="popup-surface flex flex-wrap items-center gap-1 rounded-xl border border-line-2 p-1.5 shadow-lg">
            <span className="num px-2 text-body-sm text-fg-2">{entries.length} selected</span>
            {(['copy', 'move'] as const).map((k) => (
              <AnchoredPopover
                key={k}
                open={picker === k}
                onOpenChange={(o) => !o && setPicker(null)}
                trigger={
                  <Button size="sm" variant="ghost" onClick={() => setPicker(k)}>
                    {k === 'copy' ? 'Copy to…' : 'Move to…'}
                  </Button>
                }
                title={k === 'copy' ? 'Copy to' : 'Move to'}
                width={300}
                side="top"
              >
                <DateMealPicker
                  verb={k === 'copy' ? 'Copy' : 'Move'}
                  count={entries.length}
                  initialDate={k === 'copy' ? nextDay(date) : date}
                  initialMeal={null}
                  today={today}
                  onCancel={() => setPicker(null)}
                  onSubmit={(to) => {
                    if (k === 'copy') void actions.copy({ ids: entries.map((e) => e.id) }, to);
                    else actions.moveMany(entries, to);
                    setPicker(null);
                    onClear();
                  }}
                />
              </AnchoredPopover>
            ))}
            {unreviewed.length > 0 && (
              <Button size="sm" variant="ghost" onClick={() => (actions.review(unreviewed), onClear())}>
                Mark reviewed
              </Button>
            )}
            <Button size="sm" variant="ghost" onClick={() => (actions.remove(entries), onClear())}>
              Delete
            </Button>
            <IconButton label="Clear selection" icon={<X />} size="sm" variant="ghost" kbd="esc" onClick={onClear} />
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

// ───────────────────────────── nutrients today (spec §2.8) ─────────────────────────────

function microStatus(day: NutritionDay) {
  const rows: { key: NutrientKey; value: number; target?: number; max?: number; status: 'low' | 'high' | null }[] = [];
  for (const [k, goal] of Object.entries(day.targets?.micros ?? {}) as [NutrientKey, { target?: number; max?: number }][]) {
    if (k === 'kcal' || k === 'proteinG' || k === 'carbsG' || k === 'fatG') continue;
    const v = day.totals[k] ?? 0;
    const status = goal.max != null && v > goal.max ? 'high' : goal.target != null && v < goal.target * 0.67 ? 'low' : null;
    rows.push({ key: k, value: v, target: goal.target, max: goal.max, status });
  }
  return rows;
}

function NutrientsToday({ day }: { day: NutritionDay }) {
  const rows = microStatus(day);
  const low = rows.filter((r) => r.status === 'low').length;
  const high = rows.filter((r) => r.status === 'high').length;
  const enough = day.microsCoveragePct >= 50;
  const hint = !enough ? 'Not enough data' : low || high ? [low ? `${low} low` : null, high ? `${high} high` : null].filter(Boolean).join(' · ') : 'All on track';
  const sorted = [...rows].sort((a, b) => (a.status ? 0 : 1) - (b.status ? 0 : 1) || (a.target ? a.value / a.target : 1) - (b.target ? b.value / b.target : 1)).slice(0, 12);
  return (
    <Section title="Nutrients today" collapsible={{ key: 'nutrition.micros', phone: false, desktop: false }} collapsedHint={hint} stagger={false}>
      <div className="flex flex-col gap-3">
        {!enough && <p className="text-body-sm text-fg-3">Less than half of today's calories come from foods with micronutrient data, so these run low.</p>}
        <ul className="grid gap-x-8 gap-y-3 sm:grid-cols-2">
          {sorted.map((r) => {
            const ref = r.target ?? r.max ?? 1;
            return (
              <li key={r.key}>
                <Meter
                  value={r.value}
                  max={ref}
                  target={r.target ?? r.max}
                  label={NUTRIENT_META[r.key].label}
                  valueLabel={
                    <span>
                      {formatNutrient(r.key, r.value)}
                      <span className="text-fg-3">
                        {' '}
                        / {r.max != null && r.target == null ? '≤ ' : ''}
                        {formatNutrient(r.key, r.target ?? r.max)}
                        {r.status ? ` · ${r.status === 'low' ? 'Low' : 'High'}` : ''}
                      </span>
                    </span>
                  }
                  aria-label={`${NUTRIENT_META[r.key].label}: ${formatNutrient(r.key, r.value)} of ${formatNutrient(r.key, ref)}${r.status ? `, ${r.status}` : ''}`}
                />
              </li>
            );
          })}
        </ul>
        <Link to="/nutrition/nutrients" className="self-start text-body-sm text-fg-2 hover:text-fg-1">
          All nutrients →
        </Link>
      </div>
    </Section>
  );
}

// ───────────────────────────── weight (spec §2.9) ─────────────────────────────

function WeightSummary({ date }: { date: LocalDate }) {
  const q = useWeight(addDays(date, -27), date);
  const units = useUnits();
  const s = q.data;
  if (!s || s.trendKg == null) return null;
  const rate = s.ratePerWeekKg;
  return (
    <section aria-label="Weight" className="flex flex-col gap-1">
      <Link to="/nutrition/weight" className="text-body-sm text-fg-3 hover:text-fg-1">
        Weight
      </Link>
      <p className="num text-body text-fg-1">
        {formatWeight(s.trendKg, units)}
        {rate != null && (
          <span className="text-fg-3">
            {' '}
            · {rate > 0 ? '+' : rate < 0 ? MINUS : '±'}
            {formatWeight(Math.abs(rate), units)}/wk
          </span>
        )}
      </p>
    </section>
  );
}

// ───────────────────────────── empty / loading / error ─────────────────────────────

function EmptyDay({ date, today, yesterdayCount, onAdd, onCopyYesterday }: { date: LocalDate; today: LocalDate; yesterdayCount: number; onAdd: () => void; onCopyYesterday: () => void }) {
  const future = date > today;
  const title = date === today ? 'Nothing logged yet today' : future ? `Nothing planned for ${shortDate(date)}` : `Nothing logged on ${shortDate(date)}`;
  const body = date === today ? 'Add your first meal, or ask your agent to log it for you.' : future ? "Plan meals ahead to see what's left." : 'Fill it in from memory or copy another day.';
  return (
    <EmptyState
      icon={<Apple />}
      title={title}
      className="rounded-lg bg-surface-1"
      action={
        <div className="flex flex-wrap items-center justify-center gap-2">
          <Button variant="primary" icon={<Plus />} kbd="a" onClick={onAdd}>
            Add food
          </Button>
          {yesterdayCount > 0 && (
            <Button variant="secondary" icon={<Copy />} onClick={onCopyYesterday}>
              Copy yesterday
            </Button>
          )}
        </div>
      }
    >
      {body}
    </EmptyState>
  );
}

function MealsSkeleton() {
  return (
    <div className="flex flex-col gap-8" aria-hidden>
      {MEALS.map((m) => (
        <div key={m} className="flex flex-col gap-3">
          <div className="flex h-11 items-center justify-between">
            <Skeleton className="h-5 w-24" />
            <Skeleton className="h-4 w-16" />
          </div>
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </div>
      ))}
    </div>
  );
}

function ErrorBanner({ onRetry }: { onRetry: () => void }) {
  return (
    <div role="alert" className="flex items-center gap-3 rounded-lg bg-surface-2 px-4 py-3.5">
      <span className="flex-1 text-body font-semibold text-fg-1">Couldn't load this day</span>
      <Button size="sm" onClick={onRetry}>
        Retry
      </Button>
    </div>
  );
}
