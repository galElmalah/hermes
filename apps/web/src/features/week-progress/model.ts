/**
 * "This week" progress (the header widget): pure formatting of `WeekProgress` (GET /api/weeks/progress).
 *
 * The comparison is Strava-style: this week so far vs LAST WEEK UP TO THE SAME WEEKDAY AND TIME OF
 * DAY (`previousToDate`), not last week's total. That is why this does not use `WeekSummary.prev*` /
 * `weekCompare` (those compare whole, projected weeks: done + still planned). The visual vocabulary
 * is the same as `weekCompare` (distance via `distanceParts`, durations via `formatDuration('short')`,
 * U+2212 minus), so both read as one system.
 *
 *   ▲ 12%   up (an increase of at least 0.5 %)
 *   ▼ 8%    down
 *   ±0%     flat (|change| < 0.5 %)
 *   —       no comparison (last week had nothing by this point)
 *
 * NOTE: `change.*Pct` from the server is in PERCENT (12.5 = +12.5 %), not a fraction.
 */
import type { LocalDate, Sport, WeekChange, WeekProgress, WeekProgressDay, WeekTotals } from '@cadence/core/domain';
import { distanceParts, elevationParts, EM_DASH, formatClockTime, formatDuration, formatLoad, formatNumber, MINUS, NBSP, weekdayLong, weekdayShort, type Parts } from '@/lib/format';
import type { UnitPrefs } from '@/lib/units';
import { SPORT_SHORT } from '@/ui/domain/SportGlyph';

export type DeltaTone = 'up' | 'down' | 'flat' | 'none';

export interface DeltaView {
  tone: DeltaTone;
  /** Glyph shown before the number ('▲', '▼', '' for flat / none). */
  arrow: string;
  /** The number with its unit and sign where needed: '12%', '±0%', '+1', '—'. */
  value: string;
  /** arrow + value, e.g. '▲ 12%' (plain text: titles, tests). */
  text: string;
  /** Screen-reader phrase: 'up 12%', 'down 8%', 'no change', 'no comparison'. */
  spoken: string;
}

const UP = '▲';
const DOWN = '▼';
/** Changes under this many percent read as flat. */
export const FLAT_PCT = 0.5;
/** Larger changes are capped in the label (a 0.4 km → 20 km jump is not worth "4,900%"). */
export const MAX_PCT = 999;

/** A percent change (server units: 12.5 = +12.5 %) → arrow + whole-percent label. */
export function pctDelta(pct: number | null | undefined): DeltaView {
  if (pct == null || !Number.isFinite(pct)) return { tone: 'none', arrow: '', value: EM_DASH, text: EM_DASH, spoken: 'no comparison' };
  if (Math.abs(pct) < FLAT_PCT) return { tone: 'flat', arrow: '', value: '±0%', text: '±0%', spoken: 'no change' };
  const capped = Math.min(Math.abs(pct), MAX_PCT);
  const n = `${formatNumber(Math.max(1, Math.round(capped)))}%${Math.abs(pct) > MAX_PCT ? '+' : ''}`;
  const up = pct > 0;
  return { tone: up ? 'up' : 'down', arrow: up ? UP : DOWN, value: n, text: `${up ? UP : DOWN}${NBSP}${n}`, spoken: `${up ? 'up' : 'down'} ${n}` };
}

/** A count change (sessions): '+1' / '−2' / '±0'. */
export function countDelta(d: number | null | undefined): DeltaView {
  if (d == null || !Number.isFinite(d)) return { tone: 'none', arrow: '', value: EM_DASH, text: EM_DASH, spoken: 'no comparison' };
  const r = Math.round(d);
  if (r === 0) return { tone: 'flat', arrow: '', value: '±0', text: '±0', spoken: 'same as last week' };
  const value = `${r > 0 ? '+' : MINUS}${formatNumber(Math.abs(r))}`;
  return { tone: r > 0 ? 'up' : 'down', arrow: '', value, text: value, spoken: `${Math.abs(r)} ${r > 0 ? 'more' : 'fewer'}` };
}

// ───────────────────────── values ─────────────────────────

/** Distance in the athlete's units ('32.4 km', '1,800 m' for swims). All sports together read as run units (km / mi). */
export const distanceOf = (m: number, units: UnitPrefs, sport: Sport | 'all' = 'all'): Parts => distanceParts(m, sport === 'all' ? 'run' : sport, units);
export const distanceText = (m: number, units: UnitPrefs, sport: Sport | 'all' = 'all') => {
  const p = distanceOf(m, units, sport);
  return `${p.value}${NBSP}${p.unit}`;
};
/** Moving time: '4h 5m', '45m', '0m'. */
export const timeText = (sec: number) => (sec < 30 ? '0m' : formatDuration(sec, 'short'));
export const sessionsText = (n: number) => `${formatNumber(n)} ${n === 1 ? 'session' : 'sessions'}`;

// ───────────────────────── context lines ─────────────────────────

const timeOf = (asOf: string) => asOf.slice(11, 16);

/** 'Sunday 18:40' — the cut-off last week is compared at. */
export const asOfText = (wp: Pick<WeekProgress, 'asOf'>, hour12 = false) => `${weekdayLong(wp.asOf.slice(0, 10))} ${formatClockTime(timeOf(wp.asOf), hour12)}`;

/** Tooltip / popover explainer. */
export const COMPARE_HINT = 'Compared with last week up to the same day and time';
export const compareHint = (wp: Pick<WeekProgress, 'asOf'>, hour12 = false) => `${COMPARE_HINT} (${asOfText(wp, hour12)}).`;

/** Nothing done yet this week. */
export const isEmptyWeek = (wp: Pick<WeekProgress, 'current'>) => wp.current.sessions === 0 && wp.current.movingSec === 0 && wp.current.distanceM === 0;

/** 'No activities yet this week · last week by now: 12.4 km' (or '… by now: 45m' / '… nothing either'). */
export function emptyText(wp: Pick<WeekProgress, 'previousToDate'>, units: UnitPrefs): string {
  const p = wp.previousToDate;
  const prev = p.distanceM > 0 ? distanceText(p.distanceM, units) : p.movingSec > 0 ? timeText(p.movingSec) : p.sessions > 0 ? sessionsText(p.sessions) : null;
  return `No activities yet this week · ${prev ? `last week by now: ${prev}` : 'none last week by now either'}`;
}

/**
 * One sentence for the trigger's aria-label:
 * 'This week: 32.4 km, up 12%; 4h 5m moving, down 3%; 5 sessions, 1 more. Compared with last week up to the same day and time.'
 */
export function summaryLabel(wp: WeekProgress, units: UnitPrefs): string {
  if (isEmptyWeek(wp)) return `This week: ${emptyText(wp, units)}. Show week details.`;
  const c = wp.current;
  const parts = [
    ...(c.distanceM > 0 || wp.previousToDate.distanceM > 0 ? [`${distanceText(c.distanceM, units)}, ${pctDelta(wp.change.distancePct).spoken}`] : []),
    `${timeText(c.movingSec)} moving, ${pctDelta(wp.change.movingPct).spoken}`,
    `${sessionsText(c.sessions)}, ${countDelta(wp.change.sessionsDelta).spoken}`,
  ];
  return `This week: ${parts.join('; ')}. ${COMPARE_HINT}. Show week details.`;
}

// ───────────────────────── comparison table ─────────────────────────

export type MetricKey = 'distance' | 'time' | 'elevation' | 'load' | 'sessions';

export interface MetricRow {
  key: MetricKey;
  label: string;
  current: string;
  previousToDate: string;
  /** Last week's whole total (null for a single sport: the server sends it for all sports only). */
  previousFull: string | null;
  delta: DeltaView;
}

/** The rows of the popover table, for all sports or one sport. Distance is left out when neither week has any (strength-only). */
export function metricRows(cur: WeekTotals, prev: WeekTotals, change: WeekChange, units: UnitPrefs, full: WeekTotals | null, sport: Sport | 'all' = 'all'): MetricRow[] {
  const elev = (m: number) => {
    const p = elevationParts(m, units);
    return `${p.value}${NBSP}${p.unit}`;
  };
  const rows: MetricRow[] = [];
  if (cur.distanceM > 0 || prev.distanceM > 0 || (full?.distanceM ?? 0) > 0)
    rows.push({ key: 'distance', label: 'Distance', current: distanceText(cur.distanceM, units, sport), previousToDate: distanceText(prev.distanceM, units, sport), previousFull: full ? distanceText(full.distanceM, units, sport) : null, delta: pctDelta(change.distancePct) });
  rows.push({ key: 'time', label: 'Moving time', current: timeText(cur.movingSec), previousToDate: timeText(prev.movingSec), previousFull: full ? timeText(full.movingSec) : null, delta: pctDelta(change.movingPct) });
  if (cur.elevationGainM > 0 || prev.elevationGainM > 0 || (full?.elevationGainM ?? 0) > 0)
    rows.push({ key: 'elevation', label: 'Elevation', current: elev(cur.elevationGainM), previousToDate: elev(prev.elevationGainM), previousFull: full ? elev(full.elevationGainM) : null, delta: pctDelta(change.elevationPct) });
  rows.push({ key: 'load', label: 'Load', current: formatLoad(cur.load), previousToDate: formatLoad(prev.load), previousFull: full ? formatLoad(full.load) : null, delta: pctDelta(change.loadPct) });
  rows.push({ key: 'sessions', label: 'Sessions', current: formatNumber(cur.sessions), previousToDate: formatNumber(prev.sessions), previousFull: full ? formatNumber(full.sessions) : null, delta: countDelta(change.sessionsDelta) });
  return rows;
}

// ───────────────────────── sports ─────────────────────────

/**
 * The sport the athlete mostly does (most moving time over this week + last week to date), so the
 * per-sport block opens on it (a runner sees Run first). Null without any sport.
 */
export function dominantSport(bySport: WeekProgress['bySport']): Sport | null {
  let best: Sport | null = null;
  let bestSec = -1;
  for (const s of bySport) {
    const sec = s.current.movingSec + s.previousToDate.movingSec;
    if (sec > bestSec) {
      best = s.sport;
      bestSec = sec;
    }
  }
  return best;
}

/** Sports for the selector: the dominant one first, then by moving time; at most `max`. */
export function sportOrder(bySport: WeekProgress['bySport'], max = 4): { sport: Sport; label: string }[] {
  const sec = (s: WeekProgress['bySport'][number]) => s.current.movingSec + s.previousToDate.movingSec;
  return [...bySport]
    .sort((a, b) => sec(b) - sec(a))
    .slice(0, max)
    .map((s) => ({ sport: s.sport, label: SPORT_SHORT[s.sport] }));
}

// ───────────────────────── cumulative chart ─────────────────────────

export interface CumulativePoint {
  date: LocalDate;
  /** Short weekday ('Mon'). */
  day: string;
  /** This week's running total in metres; null after today. */
  current: number | null;
  /** Last week's running total in metres (whole week). */
  previous: number;
}

/** Running totals per day: this week up to `dayIndex` (later days null), last week for all seven. */
export function cumulative(days: readonly WeekProgressDay[], previousDays: readonly WeekProgressDay[], dayIndex: number): CumulativePoint[] {
  let c = 0;
  let p = 0;
  return days.map((d, i) => {
    c += d.distanceM;
    p += previousDays[i]?.distanceM ?? 0;
    return { date: d.date, day: weekdayShort(d.date), current: i <= dayIndex ? c : null, previous: p };
  });
}

// ───────────────────────── remaining plan ─────────────────────────

/** 'Still planned: 2 sessions · 1h 45m · 18 km' or 'Nothing else planned this week'. */
export function plannedText(p: WeekProgress['planned'], units: UnitPrefs): string {
  if (p.remainingSessions === 0) return 'Nothing else planned this week';
  const bits = [sessionsText(p.remainingSessions)];
  if (p.remainingSec > 0) bits.push(timeText(p.remainingSec));
  if (p.remainingDistanceM != null && p.remainingDistanceM > 0) bits.push(distanceText(p.remainingDistanceM, units));
  return `Still planned: ${bits.join(' · ')}`;
}

/** '7–13 Dec' style range of the week. */
export function weekRangeText(wp: Pick<WeekProgress, 'weekStart' | 'weekEnd'>): string {
  const d = (s: string) => Number(s.slice(8, 10));
  const m = (s: string) => new Intl.DateTimeFormat('en-GB', { month: 'short', timeZone: 'UTC' }).format(new Date(`${s}T00:00:00Z`));
  return m(wp.weekStart) === m(wp.weekEnd) ? `${d(wp.weekStart)}–${d(wp.weekEnd)} ${m(wp.weekEnd)}` : `${d(wp.weekStart)} ${m(wp.weekStart)} – ${d(wp.weekEnd)} ${m(wp.weekEnd)}`;
}
