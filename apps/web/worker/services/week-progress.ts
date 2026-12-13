/**
 * `GET /api/weeks/progress` (docs/MOBILE_API.md §5): this week so far vs last week at the same
 * weekday and time of day. The numbers come from core/metrics `weekProgress`; this module only picks
 * "now" in the athlete's time zone and feeds it the window `loadWindow` already loads for /today and
 * the widget snapshot (this week + the prior week), so embedding it there costs no extra query.
 */
import type { WeekProgress } from '@cadence/core/domain';
import { weekProgress } from '@cadence/core/metrics';
import { localDateTimeIn } from '@cadence/core/time';
import { badRequest } from '../lib/http';
import { loadWindow, type WindowData } from './analytics';
import { getClock } from './context';

const LOCAL = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?$/;
const WITH_OFFSET = /(?:Z|[+-]\d{2}:?\d{2})$/i;

/**
 * `?at=` → local date-time in `timezone`. An instant with an offset ("…Z", "…+02:00") is converted to
 * the athlete's zone; a bare local date-time ("2026-12-09T12:00", or a date = 00:00) is taken as is.
 */
export function resolveAt(at: string, timezone: string): string {
  const s = at.trim();
  if (WITH_OFFSET.test(s)) {
    const ms = Date.parse(s);
    if (!Number.isFinite(ms)) throw badRequest('at: expected an ISO date-time');
    return localDateTimeIn(timezone, new Date(ms));
  }
  const m = LOCAL.exec(s);
  if (!m || !Number.isFinite(Date.parse(`${m[1]}T00:00:00Z`))) throw badRequest('at: expected an ISO date-time');
  return `${m[1]}T${m[2] ?? '00'}:${m[3] ?? '00'}:${m[4] ?? '00'}`;
}

/** Week progress from a loaded window (must cover asOf's week and the one before it). */
export function weekProgressFromWindow(data: WindowData, asOf?: string): WeekProgress {
  return weekProgress({
    asOf: asOf ?? data.nowLocal ?? `${data.today}T23:59:59`,
    weekStart: data.weekStart,
    activities: data.activities,
    workouts: data.workouts,
  });
}

/** Two light D1 round trips: the clock/settings, then this + last week (no wellness/events/notes). */
export async function getWeekProgress(env: Env, at?: string): Promise<WeekProgress> {
  const clock = await getClock(env);
  const asOf = at ? resolveAt(at, clock.settings.timezone) : clock.nowLocal;
  const date = asOf.slice(0, 10);
  const data = await loadWindow(env, date, date, { lite: true });
  return weekProgressFromWindow(data, asOf);
}
