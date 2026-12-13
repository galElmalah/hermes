/**
 * "This week" header widget (web): delta labels (percent from the server, arrow + number, flat and
 * "no comparison" states), value formatting in km / mi, the aria summary, the empty week, the
 * per-sport default focus, the cumulative series and the remaining-plan line. Typed fixture of
 * `WeekProgress` (GET /api/weeks/progress).
 */
import { describe, expect, it } from 'vitest';
import type { WeekProgress, WeekTotals } from '@cadence/core/domain';
import {
  asOfText,
  compareHint,
  countDelta,
  cumulative,
  distanceText,
  dominantSport,
  emptyText,
  isEmptyWeek,
  metricRows,
  pctDelta,
  plannedText,
  sportOrder,
  summaryLabel,
  timeText,
  weekRangeText,
} from '../src/features/week-progress/model';
import { NBSP } from '../src/lib/format';
import type { UnitPrefs } from '../src/lib/units';

const NB = NBSP;
const KM: UnitPrefs = { system: 'metric', swim: 'm' };
const MI: UnitPrefs = { system: 'imperial', swim: 'm' };

const totals = (p: Partial<WeekTotals> = {}): WeekTotals => ({ distanceM: 0, movingSec: 0, elevationGainM: 0, load: 0, sessions: 0, ...p });
const day = (date: string, distanceM = 0, movingSec = 0, sessions = 0) => ({ date, distanceM, movingSec, sessions });

/** Sunday 13 Dec 2026, 18:40: this week 32.4 km in 4h 5m (5 sessions) vs 28.9 km / 4h 13m (4) last week by now. */
const fixture = (p: Partial<WeekProgress> = {}): WeekProgress => ({
  asOf: '2026-12-13T18:40:00',
  weekStart: '2026-12-07',
  weekEnd: '2026-12-13',
  dayIndex: 6,
  current: totals({ distanceM: 32_400, movingSec: 14_700, elevationGainM: 410, load: 312, sessions: 5 }),
  previousToDate: totals({ distanceM: 28_900, movingSec: 15_180, elevationGainM: 380, load: 330, sessions: 4 }),
  previousFull: totals({ distanceM: 34_100, movingSec: 17_400, elevationGainM: 420, load: 371, sessions: 5 }),
  change: { distancePct: 12.1, movingPct: -3.2, elevationPct: 7.9, loadPct: -5.5, sessionsDelta: 1 },
  days: [day('2026-12-07', 8000, 2700, 1), day('2026-12-08'), day('2026-12-09', 10_400, 3600, 2), day('2026-12-10'), day('2026-12-11', 6000, 2400, 1), day('2026-12-12'), day('2026-12-13', 8000, 6000, 1)],
  previousDays: [day('2026-11-30', 6000, 2100, 1), day('2026-12-01', 5000, 1800, 1), day('2026-12-02'), day('2026-12-03', 9900, 3480, 1), day('2026-12-04'), day('2026-12-05', 8000, 7800, 1), day('2026-12-06', 5200, 2220, 1)],
  planned: { remainingSec: 0, remainingDistanceM: null, remainingSessions: 0 },
  bySport: [
    { sport: 'bike', current: totals({ distanceM: 20_000, movingSec: 3600, sessions: 1 }), previousToDate: totals({ distanceM: 18_000, movingSec: 3300, sessions: 1 }), change: { distancePct: 11.1, movingPct: 9.1, elevationPct: null, loadPct: null, sessionsDelta: 0 } },
    { sport: 'run', current: totals({ distanceM: 12_400, movingSec: 9000, sessions: 3 }), previousToDate: totals({ distanceM: 10_900, movingSec: 8600, sessions: 2 }), change: { distancePct: 13.8, movingPct: 4.7, elevationPct: null, loadPct: null, sessionsDelta: 1 } },
    { sport: 'strength', current: totals({ movingSec: 2100, sessions: 1 }), previousToDate: totals({ movingSec: 3280, sessions: 1 }), change: { distancePct: null, movingPct: -36, elevationPct: null, loadPct: null, sessionsDelta: 0 } },
  ],
  ...p,
});

describe('pctDelta (server percent → label)', () => {
  it('rounds to whole percent with an arrow; the arrow carries the sign', () => {
    expect(pctDelta(12.1)).toMatchObject({ tone: 'up', arrow: '▲', value: '12%', text: `▲${NB}12%`, spoken: 'up 12%' });
    expect(pctDelta(-8.4)).toMatchObject({ tone: 'down', arrow: '▼', value: '8%', spoken: 'down 8%' });
  });
  it('is flat under half a percent, and never shows "0%" for a small real change', () => {
    expect(pctDelta(0.4)).toMatchObject({ tone: 'flat', text: '±0%', spoken: 'no change' });
    expect(pctDelta(-0.49).tone).toBe('flat');
    expect(pctDelta(0.6).value).toBe('1%');
  });
  it('is neutral "—" when last week had nothing to compare with', () => {
    expect(pctDelta(null)).toMatchObject({ tone: 'none', text: '—', spoken: 'no comparison' });
    expect(pctDelta(undefined).tone).toBe('none');
    expect(pctDelta(Number.NaN).tone).toBe('none');
  });
  it('caps huge jumps and groups thousands', () => {
    expect(pctDelta(4900).value).toBe('999%+');
    expect(pctDelta(-100).value).toBe('100%');
  });
});

describe('countDelta (sessions)', () => {
  it('signs with + / U+2212 and says more / fewer', () => {
    expect(countDelta(1)).toMatchObject({ tone: 'up', text: '+1', spoken: '1 more' });
    expect(countDelta(-2)).toMatchObject({ tone: 'down', text: '−2', spoken: '2 fewer' });
    expect(countDelta(0)).toMatchObject({ tone: 'flat', text: '±0' });
  });
});

describe('values', () => {
  it('follows the unit setting', () => {
    expect(distanceText(32_400, KM)).toBe(`32.4${NB}km`);
    expect(distanceText(32_400, MI)).toBe(`20.1${NB}mi`);
    expect(distanceText(1800, KM, 'swim')).toBe(`1,800${NB}m`);
    expect(distanceText(0, KM)).toBe(`0${NB}km`);
  });
  it('formats moving time compactly', () => {
    expect(timeText(14_700)).toBe(`4h${NB}5m`);
    expect(timeText(2700)).toBe('45m');
    expect(timeText(10)).toBe('0m');
  });
  it('describes the cut-off and the week', () => {
    const wp = fixture();
    expect(asOfText(wp)).toBe('Sunday 18:40');
    expect(compareHint(wp)).toBe('Compared with last week up to the same day and time (Sunday 18:40).');
    expect(weekRangeText(wp)).toBe('7–13 Dec');
    expect(weekRangeText({ weekStart: '2026-11-30', weekEnd: '2026-12-06' })).toBe('30 Nov – 6 Dec');
  });
});

describe('summaryLabel (aria)', () => {
  it('reads distance, time and sessions with their changes', () => {
    expect(summaryLabel(fixture(), KM)).toBe(
      `This week: 32.4${NB}km, up 12%; 4h${NB}5m moving, down 3%; 5 sessions, 1 more. Compared with last week up to the same day and time. Show week details.`,
    );
  });
  it('drops distance for a strength-only week', () => {
    const wp = fixture({ current: totals({ movingSec: 3600, sessions: 2 }), previousToDate: totals({ movingSec: 1800, sessions: 1 }), change: { distancePct: null, movingPct: 100, elevationPct: null, loadPct: null, sessionsDelta: 1 } });
    expect(summaryLabel(wp, KM)).toBe('This week: 1h moving, up 100%; 2 sessions, 1 more. Compared with last week up to the same day and time. Show week details.');
  });
});

describe('empty week', () => {
  it('says so and gives last week at this point', () => {
    const wp = fixture({ current: totals(), dayIndex: 1, previousToDate: totals({ distanceM: 12_400, movingSec: 4000, sessions: 1 }) });
    expect(isEmptyWeek(wp)).toBe(true);
    expect(emptyText(wp, KM)).toBe(`No activities yet this week · last week by now: 12.4${NB}km`);
    expect(emptyText({ previousToDate: totals({ movingSec: 2700, sessions: 1 }) }, KM)).toBe('No activities yet this week · last week by now: 45m');
    expect(emptyText({ previousToDate: totals() }, KM)).toBe('No activities yet this week · none last week by now either');
    expect(summaryLabel(wp, KM)).toMatch(/^This week: No activities yet this week · last week by now: 12\.4/);
  });
});

describe('metricRows', () => {
  it('lists distance, time, elevation, load and sessions with last week by now and in total', () => {
    const wp = fixture();
    const rows = metricRows(wp.current, wp.previousToDate, wp.change, KM, wp.previousFull);
    expect(rows.map((r) => r.key)).toEqual(['distance', 'time', 'elevation', 'load', 'sessions']);
    expect(rows[0]).toMatchObject({ current: `32.4${NB}km`, previousToDate: `28.9${NB}km`, previousFull: `34.1${NB}km` });
    expect(rows[0]!.delta.text).toBe(`▲${NB}12%`);
    expect(rows[1]!.delta.tone).toBe('down');
    expect(rows[2]!.current).toBe(`410${NB}m`);
    expect(rows[4]).toMatchObject({ current: '5', previousToDate: '4', previousFull: '5' });
    expect(rows[4]!.delta.text).toBe('+1');
  });
  it('skips distance and elevation when neither week has any; no total for one sport', () => {
    const s = fixture().bySport[2]!;
    const rows = metricRows(s.current, s.previousToDate, s.change, KM, null, s.sport);
    expect(rows.map((r) => r.key)).toEqual(['time', 'load', 'sessions']);
    expect(rows.every((r) => r.previousFull === null)).toBe(true);
  });
  it('uses feet and miles for imperial', () => {
    const wp = fixture();
    const rows = metricRows(wp.current, wp.previousToDate, wp.change, MI, wp.previousFull);
    expect(rows[0]!.current).toBe(`20.1${NB}mi`);
    expect(rows[2]!.current).toMatch(/ft$/);
  });
});

describe('sport focus', () => {
  it('opens on the sport with the most time (a runner sees Run first, even if the ride was longer)', () => {
    const wp = fixture();
    expect(dominantSport(wp.bySport)).toBe('run');
    expect(sportOrder(wp.bySport).map((s) => s.sport)).toEqual(['run', 'bike', 'strength']);
    expect(sportOrder(wp.bySport)[0]!.label).toBe('Run');
    expect(dominantSport([])).toBeNull();
  });
});

describe('cumulative', () => {
  it('runs this week up to today and last week for all seven days', () => {
    const wp = fixture({ dayIndex: 3 });
    const pts = cumulative(wp.days, wp.previousDays, wp.dayIndex);
    expect(pts.map((p) => p.current)).toEqual([8000, 8000, 18_400, 18_400, null, null, null]);
    expect(pts.map((p) => p.previous)).toEqual([6000, 11_000, 11_000, 20_900, 20_900, 28_900, 34_100]);
    expect(pts[0]!.day).toBe('Mon');
  });
});

describe('plannedText', () => {
  it('lists what is still planned, or says nothing is', () => {
    expect(plannedText({ remainingSec: 6300, remainingDistanceM: 18_000, remainingSessions: 2 }, KM)).toBe(`Still planned: 2 sessions · 1h${NB}45m · 18${NB}km`);
    expect(plannedText({ remainingSec: 2700, remainingDistanceM: null, remainingSessions: 1 }, KM)).toBe('Still planned: 1 session · 45m');
    expect(plannedText({ remainingSec: 0, remainingDistanceM: null, remainingSessions: 0 }, KM)).toBe('Nothing else planned this week');
  });
});

describe('DeltaChip (render)', () => {
  it('pairs the colour with an arrow and a spoken phrase; neutral when there is nothing to compare', async () => {
    const { createElement } = await import('react');
    const { renderToString } = await import('react-dom/server');
    const { DeltaChip } = await import('../src/features/week-progress/WeekProgressWidget');
    const up = renderToString(createElement(DeltaChip, { d: pctDelta(12.1) }));
    expect(up).toContain('▲');
    expect(up).toContain('12%');
    expect(up).toContain('bg-good/12');
    expect(up).toContain('up 12%');
    const down = renderToString(createElement(DeltaChip, { d: pctDelta(-8) }));
    expect(down).toContain('▼');
    expect(down).toContain('bg-serious/12');
    const none = renderToString(createElement(DeltaChip, { d: pctDelta(null) }));
    expect(none).toContain('—');
    expect(none).toContain('bg-surface-2');
    expect(none).not.toContain('▲');
  }, 30_000);
});
