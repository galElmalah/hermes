/**
 * The add-food sheet is one global portal (UX spec §10.1) driven by this tiny store, so it opens from
 * anywhere: the diary, the Today card, the mobile ＋, the command palette, the `a` / `q` shortcuts.
 * On diary routes the open state is mirrored into `?add=<meal>` (the diary page syncs it), so Back
 * closes the sheet. Keep this module dependency-free: the shell imports it eagerly.
 *
 *   openAddFood({ date, meal: 'lunch' })          // search panel
 *   openAddFood({ date, meal, panel: 'quick' })   // quick add
 */
import { useSyncExternalStore } from 'react';
import type { FoodEntry, LocalDate, MealSlot } from '@cadence/core';

export type AddPanel = 'search' | 'quick';

export interface AddFoodState {
  open: boolean;
  date: LocalDate;
  meal: MealSlot;
  panel: AddPanel;
  /** Prefilled search text ("Find a match" / "Create food"). */
  query?: string;
  /** Replace this entry's food instead of adding ("Find a match" / "Replace food…"). */
  replace?: FoodEntry;
  /** Called once when the sheet closes (the diary drops `?add=`). */
  onClose?: () => void;
  /** Bumps on every open so the sheet resets its panels. */
  seq: number;
}

let state: AddFoodState = { open: false, date: '1970-01-01', meal: 'breakfast', panel: 'search', seq: 0 };
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());

export function openAddFood(p: { date: LocalDate; meal: MealSlot; panel?: AddPanel; query?: string; replace?: FoodEntry; onClose?: () => void }) {
  // Re-opening for the same target while open (route sync) keeps the sheet as is.
  if (state.open && state.date === p.date && state.meal === p.meal && (p.panel ?? 'search') === state.panel && !p.replace && !p.query) {
    if (p.onClose) state = { ...state, onClose: p.onClose };
    return;
  }
  state = { open: true, date: p.date, meal: p.meal, panel: p.panel ?? 'search', query: p.query, replace: p.replace, onClose: p.onClose, seq: state.seq + 1 };
  emit();
}

/** Update the target while open (meal / date pickers in the sheet header). */
export function updateAddFood(p: Partial<Pick<AddFoodState, 'date' | 'meal' | 'panel'>>) {
  if (!state.open) return;
  state = { ...state, ...p };
  emit();
}

export function closeAddFood() {
  if (!state.open) return;
  const cb = state.onClose;
  state = { ...state, open: false, onClose: undefined, replace: undefined, query: undefined };
  emit();
  cb?.();
}

export const getAddFood = () => state;

export function useAddFood(): AddFoodState {
  return useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => {
        subs.delete(f);
      };
    },
    getAddFood,
    getAddFood,
  );
}
