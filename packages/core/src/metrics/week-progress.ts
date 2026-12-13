/**
 * Week progress — "this week so far vs last week at the same point" (Strava-style).
 *
 * A thin layer over the week summaries (`buildWeekSummaries`, weekly.ts): every total here is a
 * `WeekSummary` done total (doneDistanceM, doneSec, elevationGainM, doneLoad, doneSessions, bySport,
 * dailySec / dailyDistanceM / dailySessions) and `planned` is its projected − done remainder. The only
 * new piece is the time cut: activities are filtered by their LOCAL start — `localDate` + the time of
 * day of `startedAt + utcOffsetMin` — before summarising, this week up to `asOf` and last week up to
 * the same weekday and time of day (a run started 07:10 last Tuesday counts towards "last week to
 * date" from Tuesday 07:10 onwards).
 */
import type { Activity, LocalDate, PlannedWorkout, SportTotals, WeekChange, WeekProgress, WeekProgressDay, WeekSummary, WeekTotals } from '../domain';
import { addDays, eachDay, weekdayIndex, weekStart as weekStartOf, type WeekStartDay } from '../time';
import { buildWeekSummaries } from './weekly';

export interface WeekProgressInput {
  /** Local date-time in the athlete's time zone, "YYYY-MM-DDTHH:MM:SS" (seconds optional). */
  asOf: string;
  weekStart?: WeekStartDay;
  /** At least this week's and last week's activities (non-deleted); others are ignored. */
  activities: readonly Activity[];
  /** This week's planned workouts (for `planned`). */
  workouts?: readonly PlannedWorkout[];
}

const r0 = (v: number) => Math.round(v);
const r1 = (v: number) => Math.round(v * 10) / 10;

/** "YYYY-MM-DDTHH:MM:SS" key of an activity's local start (date from `localDate`). */
function localKey(a: Activity): string {
  const ms = Date.parse(a.startedAt) + (a.utcOffsetMin || 0) * 60_000;
  const time = Number.isFinite(ms) ? new Date(ms).toISOString().slice(11, 19) : '00:00:00';
  return `${a.localDate}T${time}`;
}

/** Normalise "YYYY-MM-DDTHH:MM[:SS[.sss]]" to "YYYY-MM-DDTHH:MM:SS". */
function normalizeAsOf(asOf: string): string {
  const m = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?/.exec(asOf);
  if (!m) throw new Error(`weekProgress: bad asOf ${asOf}`);
  return `${m[1]}T${m[2] ?? '00'}:${m[3] ?? '00'}:${m[4] ?? '00'}`;
}

const fromWeek = (w: WeekSummary): WeekTotals => ({
  distanceM: r0(w.doneDistanceM),
  movingSec: r0(w.doneSec),
  elevationGainM: r0(w.elevationGainM),
  load: r1(w.doneLoad),
  sessions: w.doneSessions ?? 0,
});
const fromSport = (s: SportTotals | undefined): WeekTotals => ({
  distanceM: r0(s?.doneDistanceM ?? 0),
  movingSec: r0(s?.doneSec ?? 0),
  elevationGainM: r0(s?.elevationGainM ?? 0),
  load: r1(s?.doneLoad ?? 0),
  sessions: s?.doneCount ?? 0,
});
const daysOf = (w: WeekSummary): WeekProgressDay[] =>
  eachDay(w.startDate, w.endDate).map((date, i) => ({
    date,
    distanceM: r0(w.dailyDistanceM?.[i] ?? 0),
    movingSec: r0(w.dailySec?.[i] ?? 0),
    sessions: w.dailySessions?.[i] ?? 0,
  }));

/** Percent change (1 decimal); null when the reference is 0. */
export function pctChange(current: number, previous: number): number | null {
  if (!(previous > 0)) return null;
  return r1(((current - previous) / previous) * 100);
}

export function weekChange(current: WeekTotals, previous: WeekTotals): WeekChange {
  return {
    distancePct: pctChange(current.distanceM, previous.distanceM),
    movingPct: pctChange(current.movingSec, previous.movingSec),
    elevationPct: pctChange(current.elevationGainM, previous.elevationGainM),
    loadPct: pctChange(current.load, previous.load),
    sessionsDelta: current.sessions - previous.sessions,
  };
}

export function weekProgress(input: WeekProgressInput): WeekProgress {
  const ws = input.weekStart ?? 'monday';
  const asOf = normalizeAsOf(input.asOf);
  const asOfDate = asOf.slice(0, 10) as LocalDate;
  const start = weekStartOf(asOfDate, ws);
  const end = addDays(start, 6);
  const prevStart = addDays(start, -7);
  const prevAsOf = `${addDays(asOfDate, -7)}T${asOf.slice(11)}`;

  const prevAll: Activity[] = [];
  const prevToDate: Activity[] = [];
  const curToDate: Activity[] = [];
  for (const a of input.activities) {
    if (a.localDate < prevStart || a.localDate > end) continue;
    const key = localKey(a);
    if (a.localDate >= start) {
      if (key <= asOf) curToDate.push(a); // later (or future-dated) entries are not "so far"
    } else {
      prevAll.push(a);
      if (key <= prevAsOf) prevToDate.push(a);
    }
  }
  const workouts = (input.workouts ?? []).filter((w) => w.date >= prevStart && w.date <= end);
  const summarise = (activities: Activity[], from: LocalDate, to: LocalDate) =>
    buildWeekSummaries({ workouts, activities, fitness: [], from, to, today: asOfDate, weekStart: ws });
  // Remaining plan = WeekSummary projected − done with today = asOf's date (unpaired, not skipped, dated ≥ today).
  const [prevW, curW] = summarise([...prevAll, ...curToDate], prevStart, end);
  const [prevToDateW] = summarise(prevToDate, prevStart, prevStart);

  const current = fromWeek(curW);
  const previousToDate = fromWeek(prevToDateW);
  const curSport = new Map(curW.bySport.map((s) => [s.sport, s] as const));
  const prevSport = new Map(prevToDateW.bySport.map((s) => [s.sport, s] as const));
  const sports = [...new Set([...curSport.keys(), ...prevSport.keys()])].filter((s) => (curSport.get(s)?.doneCount ?? 0) + (prevSport.get(s)?.doneCount ?? 0) > 0);
  const bySport = sports
    .map((sport) => {
      const c = fromSport(curSport.get(sport));
      const p = fromSport(prevSport.get(sport));
      return { sport, current: c, previousToDate: p, change: weekChange(c, p) };
    })
    .sort(
      (a, b) =>
        b.current.distanceM - a.current.distanceM ||
        b.previousToDate.distanceM - a.previousToDate.distanceM ||
        b.current.movingSec - a.current.movingSec ||
        b.previousToDate.movingSec - a.previousToDate.movingSec ||
        a.sport.localeCompare(b.sport),
    );

  const remainingSessions = curW.remainingSessions ?? 0;
  const remainingDist = r0((curW.projectedDistanceM ?? curW.doneDistanceM) - curW.doneDistanceM);

  return {
    asOf,
    weekStart: start,
    weekEnd: end,
    dayIndex: weekdayIndex(asOfDate, ws) - 1,
    current,
    previousToDate,
    previousFull: fromWeek(prevW),
    change: weekChange(current, previousToDate),
    days: daysOf(curW),
    previousDays: daysOf(prevW),
    planned: {
      remainingSec: Math.max(0, r0(curW.projectedSec - curW.doneSec)),
      remainingDistanceM: remainingSessions === 0 ? 0 : remainingDist > 0 ? remainingDist : null,
      remainingSessions,
    },
    bySport,
  };
}

/** One line for agents: "Week so far (…): 42.3 km · 4h10 · 5 sessions · load 310 — +12% distance, … vs the same point last week". */
export function weekProgressLine(p: WeekProgress): string {
  const km = (m: number) => `${(m / 1000).toFixed(1)} km`;
  const hm = (s: number) => {
    const min = Math.round(s / 60);
    return `${Math.floor(min / 60)}h${String(min % 60).padStart(2, '0')}`;
  };
  const pct = (v: number | null) => (v === null ? null : `${v > 0 ? '+' : ''}${Math.round(v)}%`);
  const c = p.current;
  const base = `Week so far (${p.weekStart}…${p.asOf.slice(0, 10)}): ${km(c.distanceM)} · ${hm(c.movingSec)} · ${c.sessions} session${c.sessions === 1 ? '' : 's'} · load ${Math.round(c.load)}`;
  const parts = [
    pct(p.change.distancePct) && `${pct(p.change.distancePct)} distance`,
    pct(p.change.movingPct) && `${pct(p.change.movingPct)} time`,
    pct(p.change.loadPct) && `${pct(p.change.loadPct)} load`,
  ].filter(Boolean);
  const vs = parts.length ? ` — ${parts.join(', ')} vs the same point last week` : p.previousToDate.sessions === 0 ? ' — nothing at this point last week' : '';
  const left = p.planned.remainingSessions ? `; ${p.planned.remainingSessions} planned still to do (${hm(p.planned.remainingSec)})` : '';
  return `${base}${vs}${left}.`;
}
