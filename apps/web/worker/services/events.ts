/**
 * The event (race / goal) page's data in one call: countdown, the training period it falls in,
 * goal pace, fitness today and on the day (projected while ≤ 8 weeks ahead), and the result.
 */
import type { Activity, Event, EventDetail, EventResultActivity, FitnessDay } from '@cadence/core/domain';
import { addDays, diffDays } from '@cadence/core/time';
import { getActivity, listActivities } from '../db/activities';
import { listPhases } from '../db/furniture';
import { fitnessSeries } from './analytics';
import { getToday } from './context';

/** The fitness projection reaches this far ahead (same horizon as GET trends/fitness). */
const PROJECTION_DAYS = 56;

const resultOf = (a: Activity): EventResultActivity => ({
  id: a.id,
  title: a.title,
  sport: a.sport,
  startedAt: a.startedAt,
  durationSec: a.durationSec,
  movingSec: a.movingSec,
  distanceM: a.distanceM ?? null,
  load: a.load,
});

const fitnessOf = (d: FitnessDay | undefined) =>
  d ? { date: d.date, fitness: d.fitness, fatigue: d.fatigue, form: d.form, formZone: d.formZone, projected: d.projected } : null;

/** Target speed for a goal time over the event distance (m/s), when both are known. */
export function goalSpeed(e: Pick<Event, 'distanceM' | 'goalTimeSec'>): number | null {
  return e.distanceM && e.distanceM > 0 && e.goalTimeSec && e.goalTimeSec > 0 ? e.distanceM / e.goalTimeSec : null;
}

export async function eventDetail(env: Env, ev: Event): Promise<EventDetail> {
  const today = await getToday(env);
  const daysUntil = diffDays(today, ev.date);
  const past = daysUntil <= 0;
  const from = ev.date < today ? ev.date : today;
  const horizon = addDays(today, PROJECTION_DAYS);
  const to = ev.date > today ? (ev.date < horizon ? ev.date : horizon) : today;
  const [phases, fitness, linked, dayActs] = await Promise.all([
    listPhases(env.DB, { from: ev.date, to: ev.date }),
    fitnessSeries(env, { from, to }),
    ev.resultActivityId ? getActivity(env.DB, ev.resultActivityId) : Promise.resolve(null),
    past ? listActivities(env.DB, { from: ev.date, to: ev.date }) : Promise.resolve([] as Activity[]),
  ]);
  const phase = phases[0] ?? null;
  const phaseWeek = phase
    ? { index: Math.floor(diffDays(phase.startDate, ev.date) / 7) + 1, count: Math.max(1, Math.round((diffDays(phase.startDate, phase.endDate) + 1) / 7)) }
    : null;
  const result = linked ? resultOf(linked) : null;
  const resultTimeSec = ev.resultTimeSec ?? result?.durationSec ?? null;
  return {
    event: ev,
    today,
    daysUntil,
    phase,
    phaseWeek,
    goalSpeedMps: goalSpeed(ev),
    fitnessNow: fitnessOf(fitness.find((d) => d.date === today)),
    eventDay: fitnessOf(fitness.find((d) => d.date === ev.date)),
    result,
    resultTimeSec,
    goalDeltaSec: resultTimeSec != null && ev.goalTimeSec ? Math.round(resultTimeSec - ev.goalTimeSec) : null,
    candidates: dayActs.map(resultOf),
  };
}
