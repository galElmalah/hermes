/**
 * Optimistic-update machinery for training entities (planned workouts and activities).
 *
 * The same workout or activity is cached in many shapes: calendar windows (`workouts[]`),
 * `/today` (`workouts[]`, `activities[]`, `pendingLogs[]`), week bundles (`days[].workouts`,
 * `keySessions[].workout`), the workout / activity detail, activity lists (infinite pages) …
 * Rather than teach every mutation each shape, `patchTrainingCaches` walks every cached
 * training query and rewrites any object that *is* the entity (same id + the entity's
 * signature fields), keeping untouched branches referentially equal.
 *
 * Usage (TanStack onMutate / onError / onSettled):
 *   onMutate:  ({ id, patch }) => patchTrainingCaches(qc, { workoutId: id, workout: (w) => ({ ...w, ...patch }) })
 *   onError:   (_e, _v, ctx) => ctx && restoreTrainingCaches(qc, ctx)
 *   onSettled: () => settleTraining(qc)
 */
import type { QueryClient, QueryKey } from '@tanstack/react-query';
import type { Activity, PlannedWorkout } from '@cadence/core/domain';
import { invalidateTraining, qk } from '../query';

/** Shared by every optimistic training patch so concurrent ones can see each other. */
export const TRAINING_PATCH_KEY = ['training', 'patch'] as const;

/** Query roots that can hold a planned workout or an activity. */
const ROOTS: readonly QueryKey[] = [qk.calendar.all, qk.today, qk.weeks.all, qk.workouts.all, qk.activities.all, qk.journal.all];

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const isWorkout = (o: Obj): boolean => typeof o.id === 'string' && 'garmin' in o && 'status' in o && 'date' in o;
const isActivity = (o: Obj): boolean => typeof o.id === 'string' && 'startedAt' in o && 'localDate' in o;

/** Structural-sharing deep map: `hit` returns a replacement for a matching object, or undefined. */
function deepMap(value: unknown, hit: (o: Obj) => Obj | undefined, depth = 0): unknown {
  if (depth > 8 || typeof value !== 'object' || value === null) return value;
  if (Array.isArray(value)) {
    if (value.length === 0 || typeof value[0] !== 'object') return value; // number series etc.
    let changed = false;
    const out = value.map((v) => {
      const n = deepMap(v, hit, depth + 1);
      if (n !== v) changed = true;
      return n;
    });
    return changed ? out : value;
  }
  const o = value as Obj;
  const replaced = hit(o);
  if (replaced) return replaced;
  let changed = false;
  const out: Obj = {};
  for (const k of Object.keys(o)) {
    const n = deepMap(o[k], hit, depth + 1);
    if (n !== o[k]) changed = true;
    out[k] = n;
  }
  return changed ? out : o;
}

export interface TrainingEdit {
  workoutId?: string;
  workout?: (w: PlannedWorkout) => PlannedWorkout;
  activityId?: string;
  activity?: (a: Activity) => Activity;
}

/** Pure: apply an edit to any cached payload (exported for tests). */
export function applyTrainingEdit<T>(data: T, edit: TrainingEdit): T {
  return deepMap(data, (o) => {
    if (edit.workoutId && edit.workout && o.id === edit.workoutId && isWorkout(o)) return edit.workout(o as unknown as PlannedWorkout) as unknown as Obj;
    if (edit.activityId && edit.activity && o.id === edit.activityId && isActivity(o)) return edit.activity(o as unknown as Activity) as unknown as Obj;
    return undefined;
  }) as T;
}

export type TrainingSnapshot = Array<[QueryKey, unknown]>;

/**
 * Cancel in-flight training fetches (so they cannot overwrite the optimistic state), snapshot
 * every training query, then apply the edit everywhere. Returns the snapshot for rollback.
 */
export async function patchTrainingCaches(qc: QueryClient, edit: TrainingEdit): Promise<TrainingSnapshot> {
  await Promise.all(ROOTS.map((queryKey) => qc.cancelQueries({ queryKey })));
  const snapshot: TrainingSnapshot = [];
  for (const queryKey of ROOTS) {
    for (const [key, data] of qc.getQueriesData({ queryKey })) {
      if (data === undefined || key[1] === 'streams') continue;
      const next = applyTrainingEdit(data, edit);
      if (next === data) continue;
      snapshot.push([key, data]);
      qc.setQueryData(key, next);
    }
  }
  return snapshot;
}

export function restoreTrainingCaches(qc: QueryClient, snapshot: TrainingSnapshot | undefined): void {
  for (const [key, data] of snapshot ?? []) qc.setQueryData(key, data);
}

/**
 * Refetch derived training data once the last overlapping optimistic patch settles — refetching
 * between two quick toggles would briefly show the first server answer over the second click.
 * Call from onSettled (the settling mutation still counts as pending there).
 */
export function settleTraining(qc: QueryClient): Promise<unknown> {
  if (qc.isMutating({ mutationKey: TRAINING_PATCH_KEY }) > 1) return Promise.resolve();
  return invalidateTraining(qc);
}
