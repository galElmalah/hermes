import type { ValidationTargets } from 'hono';
import { zValidator } from '@hono/zod-validator';
import type { z } from 'zod';
import type { LocalDate, Settings } from '@cadence/core/domain';
import { localDateTimeIn, todayIn, type WeekStartDay } from '@cadence/core/time';
import { getSettings } from '../db/settings';
import { DEMO_NOW_KEY, getState } from '../db/sync';
import { isDemo } from '../env';
import { ApiError } from '../lib/http';

/**
 * "Today" in the athlete's timezone (settings.timezone). In demo mode the pinned demo clock
 * (`sync_state['demo:now']`, epoch ms — set by `POST /demo/seed`, moved by `POST /demo/advance`)
 * replaces real time, so a seeded demo keeps its "today" and agrees with the sync engine.
 */
export async function getToday(env: Env): Promise<LocalDate> {
  return (await getClock(env)).today;
}

/**
 * Today plus the settings it was derived from (one settings read) — `weekStart` is the athlete's week start.
 * `now` is the instant "today" was taken at (the demo clock in demo mode) and `nowLocal` that instant
 * as a local date-time ("YYYY-MM-DDTHH:MM:SS") in the athlete's time zone.
 */
export async function getClock(env: Env): Promise<{ today: LocalDate; settings: Settings; weekStart: WeekStartDay; now: Date; nowLocal: string }> {
  const [settings, demoMs] = await Promise.all([getSettings(env.DB), isDemo(env) ? getState<number>(env.DB, DEMO_NOW_KEY) : undefined]);
  const now = typeof demoMs === 'number' && Number.isFinite(demoMs) ? new Date(demoMs) : new Date();
  return { today: todayIn(settings.timezone, now), settings, weekStart: settings.weekStart, now, nowLocal: localDateTimeIn(settings.timezone, now) };
}

/** The athlete's week start (Settings.weekStart; 'monday' by default). */
export async function getWeekStart(env: Env): Promise<WeekStartDay> {
  return (await getSettings(env.DB)).weekStart;
}

/** Human-readable summary of zod issues: "date: YYYY-MM-DD; title: Required". */
export function describeIssues(issues: readonly { path: readonly PropertyKey[]; message: string }[]): string {
  return issues
    .slice(0, 5)
    .map((i) => (i.path.length ? `${i.path.map(String).join('.')}: ${i.message}` : i.message))
    .join('; ');
}

/**
 * zod validator middleware that fails with the API error shape
 * `400 { error: { code: 'validation', message } }` instead of the raw zod result.
 */
export const validate = <T extends z.ZodType, Target extends keyof ValidationTargets>(target: Target, schema: T) =>
  zValidator(target, schema, (result) => {
    if (!result.success) throw new ApiError(400, 'validation', describeIssues(result.error.issues));
  });
