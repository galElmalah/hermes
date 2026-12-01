/**
 * Optimistic key toggle (web query layer): the star flips in every cached copy of the workout
 * before the server answers, and a failure restores every copy. Pure TanStack Query — no React.
 */
import { MutationObserver, QueryClient } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import type { Activity, PlannedWorkout } from '@cadence/core/domain';
import { qk } from '../src/lib/query';
import { applyTrainingEdit } from '../src/lib/queries/optimistic';
import { patchWorkoutMutation } from '../src/lib/queries/training';

const wk = (id: string, p: Partial<PlannedWorkout> = {}): PlannedWorkout =>
  ({
    id,
    date: '2026-12-01',
    sport: 'run',
    title: `Workout ${id}`,
    isKey: false,
    intensity: 'easy',
    tags: [],
    status: 'planned',
    garmin: { syncState: 'none' },
    ...p,
  }) as unknown as PlannedWorkout;

const act = (id: string): Activity =>
  ({ id, startedAt: '2026-12-01T07:00:00Z', localDate: '2026-12-01', sport: 'run', title: 'Run', isKey: false, intensity: 'easy', intensityAuto: 'easy', load: 40 }) as unknown as Activity;

function seed() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false } } });
  const w = wk('w1');
  const other = wk('w2', { isKey: true });
  const calKey = qk.calendar.range('2026-11-30', '2026-12-06');
  qc.setQueryData(calKey, { from: '2026-11-30', to: '2026-12-06', workouts: [w, other], activities: [act('a1')] });
  qc.setQueryData(qk.calendar.range('2027-01-04', '2027-01-10'), { from: '2027-01-04', to: '2027-01-10', workouts: [], activities: [] });
  qc.setQueryData(qk.today, { date: '2026-12-01', workouts: [w], activities: [], pendingLogs: [] });
  qc.setQueryData(qk.weeks.detail('2026-W49'), { days: [{ date: '2026-12-01', workouts: [w], activities: [] }], keySessions: [{ workout: other }] });
  qc.setQueryData(qk.workouts.detail('w1'), { ...w, execution: { method: 'steps' } });
  return { qc, calKey };
}

const keyIn = (qc: QueryClient, calKey: readonly unknown[]) => ({
  calendar: (qc.getQueryData(calKey) as { workouts: PlannedWorkout[] }).workouts.find((x) => x.id === 'w1')!.isKey,
  today: (qc.getQueryData(qk.today) as { workouts: PlannedWorkout[] }).workouts[0]!.isKey,
  week: (qc.getQueryData(qk.weeks.detail('2026-W49')) as { days: { workouts: PlannedWorkout[] }[] }).days[0]!.workouts[0]!.isKey,
  detail: (qc.getQueryData(qk.workouts.detail('w1')) as PlannedWorkout).isKey,
});

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => ((resolve = res), (reject = rej)));
  return { promise, resolve, reject };
}

describe('optimistic key toggle', () => {
  it('flips isKey in every cached copy before the server answers', async () => {
    const { qc, calKey } = seed();
    const server = deferred<PlannedWorkout>();
    const before = qc.getQueryData(qk.calendar.range('2027-01-04', '2027-01-10'));
    const m = new MutationObserver(qc, patchWorkoutMutation(qc, () => server.promise));
    const done = m.mutate({ id: 'w1', patch: { isKey: true } });
    await new Promise((r) => setTimeout(r, 0)); // let onMutate run; the request is still pending

    expect(keyIn(qc, calKey)).toEqual({ calendar: true, today: true, week: true, detail: true });
    // Unrelated data is untouched (and keeps its identity).
    const cal = qc.getQueryData(calKey) as { workouts: PlannedWorkout[]; activities: Activity[] };
    expect(cal.workouts.find((x) => x.id === 'w2')!.isKey).toBe(true);
    expect(qc.getQueryData(qk.calendar.range('2027-01-04', '2027-01-10'))).toBe(before);
    // Detail-only fields survive the patch.
    expect((qc.getQueryData(qk.workouts.detail('w1')) as { execution?: unknown }).execution).toEqual({ method: 'steps' });

    server.resolve(wk('w1', { isKey: true }));
    await done;
    expect(keyIn(qc, calKey).calendar).toBe(true);
  });

  it('rolls every copy back when the server rejects', async () => {
    const { qc, calKey } = seed();
    const server = deferred<PlannedWorkout>();
    const m = new MutationObserver(qc, patchWorkoutMutation(qc, () => server.promise));
    const done = m.mutate({ id: 'w1', patch: { isKey: true } });
    await new Promise((r) => setTimeout(r, 0));
    expect(keyIn(qc, calKey).today).toBe(true);

    server.reject(new Error('boom'));
    await expect(done).rejects.toThrow('boom');
    expect(keyIn(qc, calKey)).toEqual({ calendar: false, today: false, week: false, detail: false });
  });
});

describe('applyTrainingEdit', () => {
  it('matches workouts and activities by id and shape, through nested and paged payloads', () => {
    const data = { pages: [{ items: [act('a1'), act('a2')] }], keySessions: [{ workout: wk('a1') }] };
    const out = applyTrainingEdit(data, { activityId: 'a1', activity: (a) => ({ ...a, isKey: true }) });
    expect(out.pages[0]!.items[0]!.isKey).toBe(true);
    expect(out.pages[0]!.items[1]).toBe(data.pages[0]!.items[1]);
    // A workout that happens to share the id is not an activity: left alone.
    expect(out.keySessions).toBe(data.keySessions);
  });
});
