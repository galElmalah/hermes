/**
 * "vs last time" (findPreviousSimilar): an earlier session of the same kind wins over a merely
 * same-length one — same planned template / title, then same title, then same intensity class,
 * then a compatible intensity, then the old ±25 % duration rule.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import type { IntensityClass, PlannedWorkout } from '@cadence/core/domain';
import { findPreviousSimilar, getActivity } from '../worker/db/activities';
import { insertWorkouts } from '../worker/db/workouts';

const now = '2026-11-01T00:00:00.000Z';

async function addActivity(id: string, o: { day: number; title: string; min: number; intensity: IntensityClass; sport?: string; workoutId?: string }) {
  const date = `2026-10-${String(o.day).padStart(2, '0')}`;
  await env.DB.prepare(
    `INSERT INTO activities (id, source, started_at, local_date, sport, title, duration_sec, moving_sec, load, intensity_auto, paired_workout_id, created_at, updated_at)
     VALUES (?, 'manual', ?, ?, ?, ?, ?, ?, 50, ?, ?, ?, ?)`,
  )
    .bind(id, `${date}T08:00:00.000Z`, date, o.sport ?? 'run', o.title, o.min * 60, o.min * 60, o.intensity, o.workoutId ?? null, now, now)
    .run();
}

function workout(id: string, day: number, title: string, templateId?: string): PlannedWorkout {
  return {
    id,
    date: `2026-10-${String(day).padStart(2, '0')}`,
    sport: 'run',
    title,
    isKey: false,
    intensity: 'high',
    tags: [],
    environment: 'any',
    status: 'planned',
    garmin: { syncState: 'none' },
    ...(templateId ? { templateId } : {}),
    createdAt: now,
    updatedAt: now,
  } as PlannedWorkout;
}

const prev = async (id: string) => (await findPreviousSimilar(env.DB, (await getActivity(env.DB, id))!))?.id;

beforeAll(async () => {
  await insertWorkouts(env.DB, [
    workout('wk_a', 2, '6 × 800 m', 'tpl_intervals'),
    workout('wk_b', 10, 'Track session', 'tpl_intervals'),
    workout('wk_c', 20, 'Track session', 'tpl_intervals'),
  ]);
  // Oldest first. The interval sessions (paired to the same template) are separated by easy runs
  // of the same length — the old rule picked the most recent easy run.
  await addActivity('a_int1', { day: 2, title: 'Intervals', min: 50, intensity: 'high', workoutId: 'wk_a' });
  await addActivity('a_easy1', { day: 5, title: 'Easy run', min: 50, intensity: 'endurance' });
  await addActivity('a_int2', { day: 10, title: 'Barcelona Running', min: 55, intensity: 'high', workoutId: 'wk_b' });
  await addActivity('a_easy2', { day: 15, title: 'Easy run', min: 52, intensity: 'endurance' });
  await addActivity('a_tempo', { day: 16, title: 'Tempo', min: 50, intensity: 'tempo' });
  await addActivity('a_ride', { day: 17, title: 'Track session', min: 50, intensity: 'high', sport: 'bike' });
  await addActivity('a_int3', { day: 20, title: 'Track session', min: 50, intensity: 'high', workoutId: 'wk_c' });
  // Unpaired.
  await addActivity('a_easy3', { day: 22, title: 'Easy run', min: 30, intensity: 'endurance' });
  await addActivity('a_prog', { day: 24, title: 'Progression', min: 52, intensity: 'tempo' });
  await addActivity('a_long', { day: 26, title: 'Sunday long', min: 49, intensity: 'recovery' });
  await addActivity('a_race', { day: 28, title: 'Parkrun', min: 30, intensity: 'race' });
});

describe('findPreviousSimilar', () => {
  it('prefers the last session from the same planned template over a closer easy run', async () => {
    expect(await prev('a_int3')).toBe('a_int2');
    expect(await prev('a_int2')).toBe('a_int1');
  });

  it('then the same title (at a compatible intensity), regardless of duration', async () => {
    expect(await prev('a_easy3')).toBe('a_easy2');
  });

  it('then the same intensity class within ±25 % of the duration', async () => {
    // "Progression" has no namesake; the last tempo run of a similar length, not the newer intervals.
    expect(await prev('a_prog')).toBe('a_tempo');
  });

  it('then a compatible intensity (easy / moderate / hard) within ±25 % of the duration', async () => {
    // No other recovery run and no namesake: the last easy ~50 min run, not the newer tempo or intervals.
    expect(await prev('a_long')).toBe('a_easy2');
  });

  it('falls back to any same-sport session of a similar length', async () => {
    // No other hard ~30 min run: the most recent ~30 min run.
    expect(await prev('a_race')).toBe('a_easy3');
  });

  it('returns null without an earlier session of the sport', async () => {
    expect(await prev('a_int1')).toBeUndefined();
  });
});
