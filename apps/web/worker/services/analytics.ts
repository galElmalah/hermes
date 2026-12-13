/**
 * Derived-on-read aggregates: the fitness model (Fitness / Fatigue / Form) and week summaries.
 * Nothing here is stored — every number comes from per-day loads and the planned workouts.
 *
 * Performance: `loadWindow` fetches everything a calendar/week view needs in ONE D1 round trip
 * (see `batchedEnv`: concurrent repository calls are coalesced into a single `db.batch`).
 */
import type {
  Activity,
  DayMarker,
  DayNote,
  Event,
  FitnessDay,
  LocalDate,
  Phase,
  PlannedWorkout,
  Sport,
  WeekNote,
  WeekSummary,
  WellnessDay,
} from '@cadence/core/domain';
import { autoSeed, buildFitnessSeries, buildWeekSummaries, resolveThresholds, type FitnessSeed } from '@cadence/core/metrics';
import { weeklyCompliance } from '@cadence/core/workout';
import { addDays, diffDays, isoWeekOf, weekEnd, weekStart, type WeekStartDay } from '@cadence/core/time';
import { dailyLoads, listActivities, listThreeZoneSeconds } from '../db/activities';
import { listDayNotes, listEvents, listMarkers, listPhases, listWeekNotes, listWellness } from '../db/furniture';
import { listWorkouts } from '../db/workouts';
import { getClock, getToday } from './context';
import { decorateActivities, decorateWorkouts } from './compliance';
import { listExecutionCacheInRange, type ExecutionLookup } from './execution';
import { listThresholds } from '../db/thresholds';

// ───────────────────────────── D1 round-trip coalescing ─────────────────────────────

type Mode = 'all' | 'first' | 'run';
interface Pending {
  stmt: D1PreparedStatement;
  mode: Mode;
  col?: string;
  resolve: (v: unknown) => void;
  reject: (e: unknown) => void;
}

/**
 * A D1Database stand-in that queues `.all()/.first()/.run()` calls made in the same tick and
 * sends them as ONE `db.batch` (one round trip). Lets us call other modules' repository functions
 * concurrently without paying one round trip each. `roundTrips` counts real D1 calls.
 */
export class BatchingD1 {
  roundTrips = 0;
  private queue: Pending[] = [];
  private scheduled = false;
  constructor(readonly db: D1Database) {}

  prepare(sql: string): D1PreparedStatement {
    return this.wrap(this.db.prepare(sql));
  }
  private wrap(stmt: D1PreparedStatement): D1PreparedStatement {
    const owner = this;
    const proxy = {
      __inner: stmt,
      bind: (...values: unknown[]) => owner.wrap(stmt.bind(...values)),
      all: () => owner.enqueue(stmt, 'all'),
      first: (col?: string) => owner.enqueue(stmt, 'first', col),
      run: () => owner.enqueue(stmt, 'run'),
      raw: (opts?: { columnNames?: boolean }) => {
        owner.roundTrips++;
        return stmt.raw(opts as never);
      },
    };
    return proxy as unknown as D1PreparedStatement;
  }
  batch(stmts: D1PreparedStatement[]): Promise<D1Result[]> {
    this.roundTrips++;
    return this.db.batch(stmts.map((s) => (s as unknown as { __inner?: D1PreparedStatement }).__inner ?? s));
  }
  exec(sql: string): Promise<D1ExecResult> {
    this.roundTrips++;
    return this.db.exec(sql);
  }
  withSession(): D1DatabaseSession {
    return this.db.withSession();
  }
  dump(): Promise<ArrayBuffer> {
    return (this.db as unknown as { dump(): Promise<ArrayBuffer> }).dump();
  }
  private enqueue(stmt: D1PreparedStatement, mode: Mode, col?: string): Promise<unknown> {
    return new Promise((resolve, reject) => {
      this.queue.push({ stmt, mode, col, resolve, reject });
      if (!this.scheduled) {
        this.scheduled = true;
        setTimeout(() => void this.flush(), 0);
      }
    });
  }
  private settle(p: Pending, res: D1Result): void {
    if (p.mode === 'first') {
      const row = (res.results?.[0] ?? null) as Record<string, unknown> | null;
      p.resolve(p.col ? (row?.[p.col] ?? null) : row);
    } else p.resolve(res);
  }
  private async flush(): Promise<void> {
    const q = this.queue;
    this.queue = [];
    this.scheduled = false;
    if (!q.length) return;
    this.roundTrips++;
    try {
      const results = q.length === 1 && q[0].mode !== 'run' ? [await q[0].stmt.all()] : await this.db.batch(q.map((p) => p.stmt));
      q.forEach((p, i) => this.settle(p, results[i]));
    } catch {
      // Isolate the failing statement: run each on its own.
      for (const p of q) {
        try {
          this.roundTrips++;
          this.settle(p, await p.stmt.all());
        } catch (e) {
          p.reject(e);
        }
      }
    }
  }
}

/** A copy of env whose DB coalesces concurrent queries. */
export function batchedEnv(env: Env): { env: Env; db: BatchingD1 } {
  const db = new BatchingD1(env.DB);
  return { env: { ...env, DB: db as unknown as D1Database }, db };
}

// ───────────────────────────── fitness ─────────────────────────────

/** Planned load per date of still-open workouts (unpaired, not skipped) on/after today. */
export function plannedRemainingDaily(workouts: readonly PlannedWorkout[], today: LocalDate, sport?: Sport): Map<LocalDate, number> {
  const m = new Map<LocalDate, number>();
  for (const w of workouts) {
    if (w.date < today || w.status !== 'planned' || w.pairedActivityId || !(w.plannedLoad! > 0)) continue;
    if (sport && w.sport !== sport) continue;
    m.set(w.date, (m.get(w.date) ?? 0) + w.plannedLoad!);
  }
  return m;
}

/**
 * Steady-state seed for the fitness model (metrics.md §6.4): Fitness = Fatigue = mean daily load
 * of the first ≤ 28 days of history (rest days count as 0, never past `today`), as the state at
 * the end of the day before the first activity. A history that starts abruptly (e.g. the first
 * day of a 12-month backfill) then starts at a believable level instead of 0, with Form ≈ 0
 * rather than deeply negative for the first weeks. Independent of the requested range.
 */
export function fitnessSeed(daily: Map<LocalDate, number>, today: LocalDate): FitnessSeed | undefined {
  let firstData: LocalDate | undefined;
  for (const [d, v] of daily) if (v > 0 && d <= today && (!firstData || d < firstData)) firstData = d;
  if (!firstData) return undefined;
  const n = Math.max(1, Math.min(28, diffDays(firstData, today) + 1));
  const value = autoSeed(Array.from({ length: n }, (_, i) => daily.get(addDays(firstData, i)) ?? 0));
  return { date: addDays(firstData, -1), fitness: value, fatigue: value };
}

/**
 * Fitness series over [from, to] — the single code path behind trends, calendar/week summaries
 * and /today. The EWMA starts at the first activity ever (daily loads cover the whole history),
 * seeded with {@link fitnessSeed}, so values do not depend on `from`/`to`.
 */
export function fitnessFrom(
  daily: Map<LocalDate, number>,
  planned: Map<LocalDate, number>,
  from: LocalDate,
  to: LocalDate,
  today: LocalDate,
): FitnessDay[] {
  const seed = fitnessSeed(daily, today);
  return buildFitnessSeries({ dailyLoad: daily, plannedLoad: planned, from, to, today, ...(seed ? { seed } : {}) }).map(roundFitness);
}

const r1 = (v: number) => Math.round(v * 10) / 10;
function roundFitness(d: FitnessDay): FitnessDay {
  return {
    ...d,
    load: r1(d.load),
    plannedLoad: r1(d.plannedLoad),
    fitness: r1(d.fitness),
    fatigue: r1(d.fatigue),
    form: r1(d.form),
    formPct: d.formPct === null ? null : r1(d.formPct),
    ramp: d.ramp === null ? null : r1(d.ramp),
  };
}

/** Open planned workouts (for the projection) between two dates, as a light SQL query. */
async function plannedDailySql(db: D1Database, from: LocalDate, to: LocalDate, sport?: Sport): Promise<Map<LocalDate, number>> {
  const { results } = await db
    .prepare(
      `SELECT date, SUM(planned_load) AS load FROM workouts
       WHERE date >= ? AND date <= ? AND status = 'planned' AND paired_activity_id IS NULL AND planned_load > 0${sport ? ' AND sport = ?' : ''}
       GROUP BY date`,
    )
    .bind(...(sport ? [from, to, sport] : [from, to]))
    .all<{ date: string; load: number }>();
  return new Map(results.map((r) => [r.date, r.load ?? 0]));
}

export async function fitnessSeries(env: Env, q: { from: LocalDate; to: LocalDate; sport?: Sport }): Promise<FitnessDay[]> {
  const { env: benv } = batchedEnv(env);
  const today = await getToday(benv);
  const [daily, planned] = await Promise.all([
    dailyLoads(benv.DB, { sport: q.sport }),
    q.to >= today ? plannedDailySql(benv.DB, today, q.to, q.sport) : Promise.resolve(new Map<LocalDate, number>()),
  ]);
  return fitnessFrom(daily, planned, q.from, q.to, today);
}

// ───────────────────────────── window loading ─────────────────────────────

export interface WindowData {
  today: LocalDate;
  /** "Now" as a local date-time in the athlete's time zone (demo clock in demo mode), "YYYY-MM-DDTHH:MM:SS". */
  nowLocal?: string;
  /** The athlete's week start (Settings.weekStart) the window was cut to. */
  weekStart: WeekStartDay;
  /** Whole weeks [start, end] (per `weekStart`) + one prior week (`prior` = start − 7) for WoW. */
  start: LocalDate;
  end: LocalDate;
  prior: LocalDate;
  workouts: PlannedWorkout[]; // decorated, prior..end
  activities: Activity[]; // decorated, prior..end
  /** Stored three-bucket zone seconds per activity id (prior..end). */
  zoneSeconds?: Map<string, { easy: number; moderate: number; hard: number }>;
  events: Event[];
  phases: Phase[];
  markers: DayMarker[];
  dayNotes: DayNote[];
  wellness: WellnessDay[];
  weekNotes: WeekNote[];
  daily: Map<LocalDate, number>;
}

const none = <T>(): Promise<T[]> => Promise.resolve([]);

/**
 * Everything a calendar / week view needs for [from, to] (expanded to whole weeks per the
 * athlete's Settings.weekStart) in one round trip (two when a paired item lies outside the window).
 * The week start is only known once settings arrive (same batch), so the queries cover the union of
 * the Monday- and Sunday-start windows and the result is trimmed afterwards.
 */
export async function loadWindow(env: Env, from: LocalDate, to: LocalDate, opts: { wellnessFrom?: LocalDate; eventsTo?: LocalDate; /** Skip events, day notes and wellness. */ lite?: boolean } = {}): Promise<WindowData & { roundTrips: number }> {
  const { env: benv, db } = batchedEnv(env);
  const minD = (a: LocalDate, b: LocalDate) => (a < b ? a : b);
  const maxD = (a: LocalDate, b: LocalDate) => (a > b ? a : b);
  const qStart = minD(weekStart(from, 'monday'), weekStart(from, 'sunday'));
  const qEnd = maxD(weekEnd(to, 'monday'), weekEnd(to, 'sunday'));
  const qPrior = addDays(qStart, -7);
  const [clock, workouts, activities, events, phases, markers, dayNotes, wellness, weekNotes, daily, zoneSeconds, execRows, thresholds] = await Promise.all([
    getClock(benv),
    listWorkouts(benv.DB, { from: qPrior, to: qEnd }),
    listActivities(benv.DB, { from: qPrior, to: qEnd }),
    opts.lite ? none<Event>() : listEvents(benv.DB, { from: qStart, to: opts.eventsTo && opts.eventsTo > qEnd ? opts.eventsTo : qEnd }),
    listPhases(benv.DB, { from: qStart, to: qEnd }),
    listMarkers(benv.DB, { from: qPrior, to: qEnd }),
    opts.lite ? none<DayNote>() : listDayNotes(benv.DB, { from: qStart, to: qEnd }),
    opts.lite ? none<WellnessDay>() : listWellness(benv.DB, { from: opts.wellnessFrom ?? qStart, to: qEnd }),
    listWeekNotes(benv.DB, { from: isoWeekOf(qPrior), to: isoWeekOf(qEnd, 'sunday') }),
    dailyLoads(benv.DB),
    listThreeZoneSeconds(benv.DB, { from: qPrior, to: qEnd }),
    listExecutionCacheInRange(benv.DB, qPrior, qEnd),
    listThresholds(benv.DB),
  ]);
  const { today, weekStart: ws, nowLocal } = clock;
  const start = weekStart(from, ws);
  const end = weekEnd(to, ws);
  const prior = addDays(start, -7);
  const executions: ExecutionLookup = {
    cache: new Map(execRows.map((r) => [r.workoutId, r])),
    thresholds: (date, sport) => resolveThresholds(thresholds, date, sport),
  };
  // Pairs that cross the window edge (manual pairs can span dates).
  const actIds = new Set(activities.map((a) => a.id));
  const wIds = new Set(workouts.map((w) => w.id));
  const missingActs = workouts.map((w) => w.pairedActivityId).filter((id): id is string => !!id && !actIds.has(id));
  const missingWs = activities.map((a) => a.pairedWorkoutId).filter((id): id is string => !!id && !wIds.has(id));
  const [extraActs, extraWs] = await Promise.all([
    missingActs.length ? listActivities(benv.DB, { ids: missingActs }) : Promise.resolve([] as Activity[]),
    missingWs.length ? listWorkouts(benv.DB, { ids: missingWs }) : Promise.resolve([] as PlannedWorkout[]),
  ]);
  const dw = decorateWorkouts([...workouts, ...extraWs], [...activities, ...extraActs], markers, today, executions);
  const da = decorateActivities(activities, dw, markers, today);
  const inWindow = (d: LocalDate) => d >= prior && d <= end;
  const wellnessFrom = opts.wellnessFrom ?? start;
  const startWeek = isoWeekOf(prior, ws);
  const endWeek = isoWeekOf(end, ws);
  return {
    today,
    nowLocal,
    weekStart: ws,
    start,
    end,
    prior,
    workouts: dw.filter((w) => inWindow(w.date)),
    activities: da.filter((a) => inWindow(a.localDate)),
    zoneSeconds,
    events: events.filter((e) => e.date >= start),
    phases: phases.filter((p) => p.startDate <= end && p.endDate >= start),
    markers: markers.filter((m) => m.date <= end && (m.endDate ?? m.date) >= prior),
    dayNotes: dayNotes.filter((n) => n.date >= start && n.date <= end),
    wellness: wellness.filter((w) => w.date >= wellnessFrom && w.date <= end),
    weekNotes: weekNotes.filter((n) => n.isoWeek >= startWeek && n.isoWeek <= endWeek),
    daily,
    roundTrips: db.roundTrips,
  };
}

/** Week summaries for every week (per data.weekStart) in [start, end] of a loaded window. */
export function computeWeeks(data: WindowData): { weeks: WeekSummary[]; fitness: FitnessDay[] } {
  const { today, start, end, prior } = data;
  const fitness = fitnessFrom(data.daily, plannedRemainingDaily(data.workouts, today), prior, end, today);
  const weeks = buildWeekSummaries({
    workouts: data.workouts,
    activities: data.activities,
    fitness,
    weekNotes: data.weekNotes,
    phases: data.phases,
    from: start,
    to: end,
    today,
    zoneSeconds: data.zoneSeconds,
    weekStart: data.weekStart,
  }).map((w) => {
    // Week compliance excludes excused workouts (sick/injured/travel markers, skips) — §3.6.3.
    const items = data.workouts.filter((x) => x.date >= w.startDate && x.date <= w.endDate);
    const c = weeklyCompliance(items, today);
    return roundWeek({ ...w, compliancePct: c === null ? null : c * 100 });
  });
  return { weeks, fitness };
}

function roundWeek(w: WeekSummary): WeekSummary {
  const round = (v: number) => Math.round(v * 10) / 10;
  const frac = (v: number | null) => (v === null ? null : Math.round(v * 1000) / 1000);
  return {
    ...w,
    plannedLoad: round(w.plannedLoad),
    doneLoad: round(w.doneLoad),
    projectedLoad: round(w.projectedLoad),
    doneDistanceM: round(w.doneDistanceM),
    elevationGainM: round(w.elevationGainM),
    compliancePct: w.compliancePct === null ? null : round(w.compliancePct),
    fitness: round(w.fitness),
    fatigue: round(w.fatigue),
    form: round(w.form),
    formPct: w.formPct === null ? null : round(w.formPct),
    fitnessDelta: round(w.fitnessDelta),
    wowSec: frac(w.wowSec),
    wowLoad: frac(w.wowLoad),
    wowDistanceM: frac(w.wowDistanceM),
    ...(w.rampSec !== undefined ? { rampSec: frac(w.rampSec), rampLoad: frac(w.rampLoad ?? null), rampDistanceM: frac(w.rampDistanceM ?? null) } : {}),
    ...(w.projectedDistanceM !== undefined ? { projectedDistanceM: round(w.projectedDistanceM) } : {}),
    ...(w.prevProjectedLoad !== undefined ? { prevProjectedLoad: round(w.prevProjectedLoad) } : {}),
    ...(w.prevProjectedDistanceM !== undefined ? { prevProjectedDistanceM: round(w.prevProjectedDistanceM) } : {}),
    dailyLoad: w.dailyLoad.map(round),
    ...(w.dailySec ? { dailySec: w.dailySec.map(Math.round) } : {}),
    ...(w.dailyDistanceM ? { dailyDistanceM: w.dailyDistanceM.map(Math.round) } : {}),
    bySport: w.bySport.map((s) => ({ ...s, plannedLoad: round(s.plannedLoad), doneLoad: round(s.doneLoad), doneDistanceM: round(s.doneDistanceM), elevationGainM: round(s.elevationGainM) })),
  };
}

export async function weekSummaries(env: Env, q: { from: LocalDate; to: LocalDate }): Promise<WeekSummary[]> {
  const data = await loadWindow(env, q.from, q.to, { lite: true });
  return computeWeeks(data).weeks;
}
