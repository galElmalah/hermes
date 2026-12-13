/**
 * Entry editor (UX spec §4): amount + unit, meal, date, live nutrition, the source line with the
 * agent's original words, "Find a match" for estimated entries, and review. Edits autosave
 * (600 ms, SaveIndicator); changing the meal or date moves the entry with an Undo toast.
 * Rendered in a popover anchored to the row on desktop and a bottom sheet on phones (the diary
 * picks the container).
 */
import type { FoodEntry, FoodSnapshot, LocalDate, MealSlot, NutritionDay } from '@cadence/core';
import { useNavigate } from '@tanstack/react-router';
import { ChevronRight, Ellipsis } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { cn } from '@/lib/cn';
import { Button, DatePicker, Input, Menu, NumberField, SaveIndicator, Select, useAutosave, type MenuEntry } from '@/ui';
import { toast } from '@/ui/toast';
import { openAddFood } from './addStore';
import { amountLabel, formatAmount, mealOptions, parseAmount, previewNutrients, sourceLine, unitOptions } from './model';
import { NutrientList, NutritionSummary } from './parts';
import { useCreateFood, type DiaryActions } from './queries';

export interface EntryEditorProps {
  entry: FoodEntry;
  day?: NutritionDay;
  actions: DiaryActions;
  /** Review mode (from the banner / `r`): the review button reads "Looks right · Next". */
  review?: { hasNext: boolean; onNext: () => void } | null;
  onClose: () => void;
  onCopyTo?: (entry: FoodEntry) => void;
}

export function EntryEditor({ entry, day, actions, review, onClose, onCopyTo }: EntryEditorProps) {
  const navigate = useNavigate();
  const createFood = useCreateFood();
  const isFood = entry.kind === 'food' && !!entry.food;
  const units = useMemo(() => (isFood ? unitOptions(entry.food as FoodSnapshot) : []), [isFood, entry.food]);
  const [amountText, setAmountText] = useState(formatAmount(entry.quantity));
  const [unit, setUnit] = useState(entry.unit);
  const [quick, setQuick] = useState({ name: entry.name, kcal: entry.nutrients.kcal ?? null, p: entry.nutrients.proteinG ?? null, c: entry.nutrients.carbsG ?? null, f: entry.nutrients.fatG ?? null });
  const [showMicros, setShowMicros] = useState(false);
  const quantity = parseAmount(amountText);
  const unreviewed = entry.source === 'agent' && entry.reviewedAt == null;

  // keep the unit valid when the entry's unit isn't one of the listed options (e.g. "serving")
  const unitList = useMemo(() => (units.some((u) => u.value === unit) || !isFood ? units : [{ value: unit, label: unit, kind: 'serving' as const }, ...units]), [units, unit, isFood]);

  const preview = isFood && quantity ? previewNutrients(entry.food as FoodSnapshot, quantity, unit) : null;
  const nutrients = isFood
    ? (preview?.nutrients ?? entry.nutrients)
    : { ...entry.nutrients, kcal: quick.kcal ?? undefined, proteinG: quick.p ?? undefined, carbsG: quick.c ?? undefined, fatG: quick.f ?? undefined };

  const draft = isFood ? JSON.stringify({ q: quantity, unit }) : JSON.stringify(quick);
  const status = useAutosave(draft, async () => {
    if (isFood) {
      if (!quantity || (quantity === entry.quantity && unit === entry.unit)) return;
      await actions.patch(entry, { quantity, unit });
    } else {
      if (quick.kcal == null && quick.p == null && quick.c == null && quick.f == null) return;
      await actions.patch(entry, {
        name: quick.name.trim() || 'Quick add',
        nutrients: { ...(quick.kcal != null ? { kcal: quick.kcal } : {}), ...(quick.p != null ? { proteinG: quick.p } : {}), ...(quick.c != null ? { carbsG: quick.c } : {}), ...(quick.f != null ? { fatG: quick.f } : {}) },
      });
    }
  });

  // reset local state when another entry is shown in the same editor (review → next)
  useEffect(() => {
    setAmountText(formatAmount(entry.quantity));
    setUnit(entry.unit);
    setQuick({ name: entry.name, kcal: entry.nutrients.kcal ?? null, p: entry.nutrients.proteinG ?? null, c: entry.nutrients.carbsG ?? null, f: entry.nutrients.fatG ?? null });
    setShowMicros(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entry.id]);

  const move = (to: { date?: LocalDate; meal?: MealSlot }) => {
    actions.moveEntry(entry, to);
    if (to.date && to.date !== entry.date) onClose();
  };

  const findMatch = () => {
    onClose();
    openAddFood({ date: entry.date, meal: entry.meal, query: entry.name, replace: entry });
  };

  const saveAsCustom = () =>
    createFood.mutate(
      {
        name: entry.name,
        ...(entry.brand ? { brand: entry.brand } : {}),
        basis: 'perServing',
        nutrients: entry.nutrients,
        serving: { label: amountLabel(entry.quantity, entry.unit), ...(entry.grams ? { grams: entry.grams } : {}) },
      },
      { onSuccess: (f) => toast.success(`Saved "${f.name}" to My foods`), onError: (e) => toast.error(e.message) },
    );

  const menu: MenuEntry[] = [
    ...(onCopyTo ? [{ label: 'Copy to…', onSelect: () => onCopyTo(entry) }] : []),
    { label: 'Duplicate', onSelect: () => void actions.duplicate(entry) },
    ...(isFood || entry.estimated ? [{ label: 'Replace food…', onSelect: findMatch }] : []),
    ...(entry.foodId?.startsWith('food_') ? [{ label: 'Edit food', onSelect: () => void navigate({ to: '/nutrition/foods/$id', params: { id: entry.foodId! } }) }] : []),
    ...(entry.kind === 'quick' || entry.estimated ? [{ label: 'Save as custom food', onSelect: saveAsCustom }] : []),
  ];

  return (
    <div className="flex flex-col gap-4" data-entry-editor>
      <header className="flex flex-col gap-1">
        <div className="flex items-start justify-between gap-2">
          <h3 className="min-w-0 flex-1 text-title-3 text-fg-1">{entry.name}</h3>
          <SaveIndicator status={status} className="mt-0.5" />
          <Menu trigger={<Button variant="ghost" size="sm" icon={<Ellipsis />} aria-label="More actions" className="-mr-1.5" />} items={menu} />
        </div>
        <p className="text-body-sm text-fg-3">{sourceLine(entry)}</p>
        {entry.description && <p className="text-body-sm text-fg-3">“{entry.description}”</p>}
        {entry.estimated && (
          <div className="mt-1 flex flex-wrap items-center justify-between gap-2 rounded-md bg-surface-2 px-3 py-2">
            <span className="text-body-sm text-fg-2">Estimated by the agent, not matched to a database food.</span>
            <Button variant="ghost" size="sm" onClick={findMatch}>
              Find a match
            </Button>
          </div>
        )}
      </header>

      {isFood ? (
        <div className="grid grid-cols-[minmax(0,6rem)_minmax(0,1fr)] gap-3">
          <label className="flex flex-col gap-1.5">
            <span className="text-label text-fg-2">Amount</span>
            <Input
              data-autofocus
              value={amountText}
              inputMode="decimal"
              onChange={(e) => setAmountText(e.currentTarget.value)}
              onFocus={(e) => e.currentTarget.select()}
              aria-invalid={quantity == null}
              className="num text-right"
            />
          </label>
          <Select label="Unit" value={unit} onValueChange={setUnit} options={unitList.map((u) => ({ value: u.value, label: u.label }))} />
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          <label className="flex flex-col gap-1.5">
            <span className="text-label text-fg-2">Label</span>
            <Input value={quick.name} onChange={(e) => setQuick({ ...quick, name: e.currentTarget.value })} />
          </label>
          <div className="grid grid-cols-4 gap-2">
            <NumberField label="Calories" value={quick.kcal} onValueChange={(v) => setQuick({ ...quick, kcal: v })} min={0} scrub={false} />
            <NumberField label="Protein" value={quick.p} onValueChange={(v) => setQuick({ ...quick, p: v })} min={0} unit="g" scrub={false} />
            <NumberField label="Carbs" value={quick.c} onValueChange={(v) => setQuick({ ...quick, c: v })} min={0} unit="g" scrub={false} />
            <NumberField label="Fat" value={quick.f} onValueChange={(v) => setQuick({ ...quick, f: v })} min={0} unit="g" scrub={false} />
          </div>
        </div>
      )}

      <div className="grid grid-cols-2 gap-3">
        <Select label="Meal" value={entry.meal} onValueChange={(m) => move({ meal: m })} options={mealOptions} />
        <DatePicker label="Date" value={entry.date} onValueChange={(d) => d !== entry.date && move({ date: d })} />
      </div>

      <div className="flex flex-col gap-2 border-t border-line-1 pt-4">
        <NutritionSummary n={nutrients} size="md" />
        <button
          type="button"
          onClick={() => setShowMicros((v) => !v)}
          aria-expanded={showMicros}
          className="flex items-center gap-1 self-start rounded-xs text-body-sm text-fg-3 outline-none hover:text-fg-1 focus-visible:outline-2 focus-visible:outline-focus"
        >
          <ChevronRight className={cn('size-3.5 transition-transform duration-(--dur-fast)', showMicros && 'rotate-90')} aria-hidden />
          Nutrients
        </button>
        {showMicros && <NutrientList nutrients={nutrients} targets={day?.targets} />}
      </div>

      {/* sticky so Done / Looks right stay reachable when the popover is taller than the space */}
      <footer className="popup-surface sticky bottom-0 z-1 -mx-4 -mb-4 flex flex-wrap items-center gap-2 border-t border-line-1 px-4 pt-4 pb-4">
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            onClose();
            actions.remove([entry]);
          }}
        >
          Delete
        </Button>
        <span className="flex-1" />
        {(unreviewed || review) && (
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              actions.review([entry], { silent: true });
              if (review) review.onNext();
              else onClose();
            }}
          >
            {review ? (review.hasNext ? 'Looks right · Next' : 'Looks right · Done') : 'Mark reviewed'}
          </Button>
        )}
        <Button variant="secondary" size="sm" onClick={onClose}>
          Done
        </Button>
      </footer>
    </div>
  );
}
