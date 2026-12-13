/**
 * Week over week, in plain numbers: last week's value → this week's, the absolute change and the
 * percentage. Both sides are "projected" volume (done + still planned; for past weeks that is just
 * what was done), so a planned week already shows what it adds.
 *
 *   Time      3h 10m → 4h 35m   +1h 25m · +45%   (steep: > 15 %)
 *   Distance  28.8 → 34.2 km    +5.4 km · +19%
 *   Sessions  4 → 5             +1 · runs 3 → 4
 *   Load      310 → 344         +34 · +11%
 *
 * The server sends the previous week's totals (prevProjected*); with an older server the caller may
 * pass the previous week's summary instead.
 */
import type { WeekSummary } from '@cadence/core/domain';
import { distanceParts, formatDuration, formatLoad, formatNumber, formatPercent, formatSigned, MINUS, NBSP } from './format';
import type { UnitPrefs } from './units';

/** Week-to-week increases above this get a caution mark (the usual "≤ 10–15 % a week" guidance). */
export const RAMP_CAUTION = 0.15;

export type CompareKey = 'time' | 'distance' | 'sessions' | 'load';

export interface CompareRow {
  key: CompareKey;
  label: string;
  from: string;
  to: string;
  /** Signed absolute change ("+1h 25m", "+5.4 km", "+1", "−34"). */
  delta: string;
  /** Fractional change; null when last week was zero. */
  pct: number | null;
  direction: 'up' | 'down' | 'flat';
  /** A rise above RAMP_CAUTION (time, distance, load). */
  steep: boolean;
  /** Extra context ("runs 3 → 4"). */
  note?: string;
}

export interface WeekCompare {
  rows: CompareRow[];
  /** This week still has planned sessions in it (its numbers include them). */
  includesPlanned: boolean;
  /** Planned sessions still to come this week. */
  remaining: number;
}

const frac = (cur: number, prev: number): number | null => (prev > 0 ? (cur - prev) / prev : null);
const dir = (d: number, flat: number) => (Math.abs(d) <= flat ? 'flat' : d > 0 ? 'up' : 'down') as CompareRow['direction'];
const signedDuration = (sec: number) => {
  if (Math.abs(sec) < 30) return '±0m';
  return (sec > 0 ? '+' : MINUS) + formatDuration(Math.abs(sec), 'short');
};

/** The comparison rows, or null when there is nothing to compare (no previous totals, both weeks empty). */
export function weekCompare(s: WeekSummary, units?: UnitPrefs, prev?: WeekSummary): WeekCompare | null {
  const pSec = s.prevProjectedSec ?? prev?.projectedSec;
  const pLoad = s.prevProjectedLoad ?? prev?.projectedLoad;
  const pDist = s.prevProjectedDistanceM ?? prev?.projectedDistanceM ?? prev?.doneDistanceM;
  const pSessions = s.prevSessions ?? prev?.projectedSessions;
  const pRuns = s.prevRuns ?? prev?.projectedRuns;
  if (pSec === undefined || pLoad === undefined) return null;
  const cSec = s.projectedSec;
  const cLoad = s.projectedLoad;
  const cDist = s.projectedDistanceM ?? s.doneDistanceM;
  if (cSec === 0 && pSec === 0 && cLoad === 0 && pLoad === 0) return null;

  const rows: CompareRow[] = [];
  const time = frac(cSec, pSec);
  rows.push({
    key: 'time',
    label: 'Time',
    from: formatDuration(pSec, 'short'),
    to: formatDuration(cSec, 'short'),
    delta: signedDuration(cSec - pSec),
    pct: time,
    direction: dir(cSec - pSec, 30),
    steep: (time ?? 0) > RAMP_CAUTION,
  });
  if (pDist !== undefined && (pDist > 0 || cDist > 0)) {
    const a = distanceParts(pDist, 'run', units);
    const b = distanceParts(cDist, 'run', units);
    // The change is shown no finer than the coarser of the two values: 72 → 135 km is "+63 km",
    // not "+63.3 km" (which would not add up with what is on screen).
    // (distanceParts uses 1 decimal under 100 km/mi and trims ".0", so judge by magnitude, not by the text)
    const num = (v: string) => Number(v.replace(/,/g, ''));
    const dec = (p: { value: string; unit: string }) => (p.unit === 'm' || p.unit === 'yd' || num(p.value) >= 100 ? 0 : 1);
    const raw = distanceParts(Math.abs(cDist - pDist), 'run', units);
    const places = Math.min(dec(a), dec(b), dec(raw));
    const d = { unit: raw.unit, value: formatNumber(num(raw.value), places, { trim: true }) };
    const dd = dir(cDist - pDist, 50);
    const dist = frac(cDist, pDist);
    rows.push({
      key: 'distance',
      label: 'Distance',
      from: a.unit === b.unit ? a.value : `${a.value}${NBSP}${a.unit}`,
      to: `${b.value}${NBSP}${b.unit}`,
      delta: dd === 'flat' ? `±0${NBSP}${d.unit}` : `${dd === 'up' ? '+' : MINUS}${d.value}${NBSP}${d.unit}`,
      pct: dist,
      direction: dd,
      steep: (dist ?? 0) > RAMP_CAUTION,
    });
  }
  const cSessions = s.projectedSessions;
  if (cSessions !== undefined && pSessions !== undefined) {
    const cRuns = s.projectedRuns ?? 0;
    const runsDiffer = (cRuns > 0 || (pRuns ?? 0) > 0) && (cRuns !== cSessions || pRuns !== pSessions);
    rows.push({
      key: 'sessions',
      label: 'Sessions',
      from: formatNumber(pSessions),
      to: formatNumber(cSessions),
      delta: cSessions === pSessions ? '±0' : formatSigned(cSessions - pSessions),
      pct: frac(cSessions, pSessions),
      direction: dir(cSessions - pSessions, 0),
      steep: false,
      note: runsDiffer && pRuns !== undefined ? `runs ${pRuns} → ${cRuns}` : undefined,
    });
  }
  const load = frac(cLoad, pLoad);
  rows.push({
    key: 'load',
    label: 'Load',
    from: formatLoad(pLoad),
    to: formatLoad(cLoad),
    delta: Math.round(cLoad) === Math.round(pLoad) ? '±0' : formatSigned(cLoad - pLoad),
    pct: load,
    direction: dir(cLoad - pLoad, 0.5),
    steep: (load ?? 0) > RAMP_CAUTION,
  });
  const remaining = s.remainingSessions ?? 0;
  return { rows, includesPlanned: s.isProjected && (remaining > 0 || s.projectedSec > s.doneSec), remaining };
}

/** "Time 3h 10m → 4h 35m (+1h 25m, +45%)" — one row as plain text (tooltips, aria labels). */
export function compareRowText(r: CompareRow): string {
  const pct = r.pct != null && r.key !== 'sessions' ? `, ${formatPercent(r.pct, { signed: true })}` : '';
  return `${r.label} ${r.from} → ${r.to} (${r.delta}${pct})${r.note ? ` · ${r.note}` : ''}`;
}

/** All rows, " · "-joined: "Time 3h 10m → 4h 35m (+1h 25m, +45%) · Distance 28.8 → 34.2 km (+5.4 km, +19%) · …". */
export function weekCompareText(c: WeekCompare): string {
  return c.rows.map(compareRowText).join(' · ');
}
