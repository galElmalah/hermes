/**
 * Athlete performance views (Athlete → Ride / Run):
 *
 *   Ride  Power profile (radar of 5 s · 1 min · 5 min · threshold in W/kg against the Coggan
 *         table, a period over all-time, and the rider type) · Power calculator (CP model: what
 *         you can hold for a time, how long you can hold a power, and the decay from CP) · Power
 *         over time (peak power per duration, month by month, shaded against your best).
 *   Run   Running profile (VDOT of each best effort — speed vs endurance) · Race calculator (your
 *         own fatigue exponent: predicted times and how your pace decays with distance) · Pace
 *         over time (best times per distance, month by month).
 */
import { cpPower, curveAt, powerClassOf, fatigueFit, fatiguePredict, powerProfile, RIDER_TYPE, runProfile, RUNNER_TYPE, slowdownPerDoubling, timeToExhaustion } from '@cadence/core/metrics';
import type { Sport, ThresholdSnapshot } from '@cadence/core/domain';
import { Link } from '@tanstack/react-router';
import { useMemo, useState } from 'react';
import { Radar } from '@/charts';
import { cn } from '@/lib/cn';
import { distanceParts, formatDuration, formatNumber, paceParts, parseDuration } from '@/lib/format';
import { useCurrentThresholds, useSettings } from '@/lib/queries/shared';
import { useUnits } from '@/lib/units';
import { Section, Segmented, Skeleton } from '@/ui';
import type { PeakRange } from '../activities/data';
import { useApiToday, usePeaks } from '../trends/data';

type Peaks = { ranges: PeakRange[]; estimate?: { criticalPower?: { cp: number; wPrime: number; valid: boolean } } };
const asPeaks = (d: unknown) => d as Peaks | undefined;

const PERIODS = [
  { value: '42d', label: '6 wk' },
  { value: '90d', label: '90 d' },
  { value: 'season', label: 'Season' },
  { value: 'all', label: 'All-time' },
] as const;
type Period = (typeof PERIODS)[number]['value'];

function useWeightAndSex() {
  const th = useCurrentThresholds();
  const s = useSettings();
  const snaps = Object.values(th.data?.sports ?? {}) as ThresholdSnapshot[];
  return { weightKg: snaps.find((x) => x?.weightKg)?.weightKg, sex: s.data?.sex ?? 'unspecified' };
}

/** The last `n` calendar months as 'YYYY-MM', newest first. */
function lastMonths(today: string, n: number) {
  const y = Number(today.slice(0, 4));
  const m = Number(today.slice(5, 7)) - 1;
  return Array.from({ length: n }, (_, k) => {
    const d = new Date(Date.UTC(y, m - k, 1));
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
  });
}
const monthLabel = (ym: string) => new Date(`${ym}-15T12:00:00Z`).toLocaleDateString(undefined, { month: 'short', timeZone: 'UTC' }) + (ym.endsWith('-01') ? ` ${ym.slice(2, 4)}` : '');

// ───────────────────────────── ride: power profile ─────────────────────────────

export function PowerProfileSection() {
  const [period, setPeriod] = useState<Period>('90d');
  const q = usePeaks('bike', '42d,90d,season,all');
  const { weightKg, sex } = useWeightAndSex();
  const data = asPeaks(q.data);
  const cur = data?.ranges.find((r) => r.key === period);
  const all = data?.ranges.find((r) => r.key === 'all');
  const prof = cur?.power && weightKg ? powerProfile(cur.power, weightKg, sex) : null;
  const best = all?.power && weightKg ? powerProfile(all.power, weightKg, sex) : null;
  if (q.isPending) return <Skeleton className="h-96 w-full" radius="lg" />;
  if (!weightKg) return <Section title="Power profile"><p className="text-body text-fg-3">Set your weight in Settings → Profile to see your power profile in W/kg.</p></Section>;
  if (!best) return null;
  const shown = prof ?? best;
  const type = RIDER_TYPE[shown.type];
  // zoom the radar to the rider's level (most riders sit in the lower half of the table) so the
  // shape — sprinter vs diesel — is readable; the rings name the class at their radius
  const top = Math.max(...shown.axes.map((a) => a.score), ...best.axes.map((a) => a.score));
  const D = Math.max(50, Math.min(100, Math.ceil((top + 12) / 25) * 25));
  const r = (score: number) => Math.max(0.06, score / D);
  const SHORT: Record<string, string> = { sprint: '5 s', anaerobic: '1 min', vo2: '5 min', threshold: 'FTP' };
  return (
    <Section
      title="Power profile"
      description="Your best 5 s, 1 min, 5 min and threshold power in W/kg, against the Coggan power-profile table (approximate)."
      actions={<Segmented size="sm" aria-label="Period" value={period} onValueChange={(v) => setPeriod(v as Period)} options={PERIODS.map((p) => ({ value: p.value, label: p.label }))} />}
    >
      <div className="grid items-center gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <Radar
          summary={`Power profile: ${shown.axes.map((a) => `${a.label} ${a.wkg.toFixed(1)} W/kg (${a.klass})`).join(', ')}. Rider type ${type.label}.`}
          axes={shown.axes.map((a) => ({ label: SHORT[a.key]!, value: `${a.wkg.toFixed(1)} W/kg` }))}
          series={[
            ...(period !== 'all' && prof ? [{ id: 'all', label: 'All-time', values: best.axes.map((a) => r(a.score)), variant: 'comparison' as const }] : []),
            { id: 'cur', label: PERIODS.find((p) => p.value === period)!.label, values: shown.axes.map((a) => r(a.score)), variant: 'primary' as const },
          ]}
          ringLabels={[0.25, 0.5, 0.75, 1].map((f) => powerClassOf(f * D - 0.01))}
        />
        <div className="flex flex-col gap-5">
          <div className="flex flex-col gap-1">
            <span className="text-label text-fg-3">Rider type</span>
            <span className="text-title-2 text-fg-1">{type.label}</span>
            <p className="text-body text-fg-2">{type.blurb}</p>
            {!prof && period !== 'all' && <p className="text-body-sm text-fg-3">Not enough rides in this period — showing all-time.</p>}
          </div>
          <ul className="flex flex-col divide-y divide-line-1">
            {shown.axes.map((a, i) => (
              <li key={a.key} className="flex min-h-11 items-center gap-3 py-1.5">
                <span className="min-w-0 flex-1 text-body-sm text-fg-2">{a.label}</span>
                <span className="text-body text-fg-1 tabular-nums">{Math.round(a.watts)} W</span>
                <span className="w-20 text-right text-body-sm text-fg-2 tabular-nums">{a.wkg.toFixed(2)} W/kg</span>
                <span className="w-24 text-right text-body-sm text-fg-3">{a.klass}</span>
                {period !== 'all' && prof && <span className="sr-only">all-time {best.axes[i]!.wkg.toFixed(2)} W/kg</span>}
              </li>
            ))}
          </ul>
          {period !== 'all' && prof && (
            <p className="flex items-center gap-2 text-label text-fg-3">
              <svg width="18" height="6" aria-hidden><line x1="0" y1="3" x2="18" y2="3" stroke="currentColor" strokeDasharray="3 3" /></svg>
              Dashed: all-time best
            </p>
          )}
        </div>
      </div>
    </Section>
  );
}

// ───────────────────────────── ride: power calculator ─────────────────────────────

const DECAY_MIN = [3, 5, 10, 20, 30, 60];

export function PowerCalculator() {
  const q = usePeaks('bike', '90d');
  const { weightKg } = useWeightAndSex();
  const cp = asPeaks(q.data)?.estimate?.criticalPower;
  const curve = asPeaks(q.data)?.ranges[0]?.power ?? [];
  const [dur, setDur] = useState('20:00');
  const [watts, setWatts] = useState('');
  if (q.isPending) return <Skeleton className="h-64 w-full" radius="lg" />;
  if (!cp?.valid || cp.wPrime < 5000) return null;
  const durSec = parseDuration(dur, { twoPart: 'm:ss' });
  const p = durSec && durSec >= 60 ? cpPower(cp.cp, cp.wPrime, durSec) : null;
  const w = Number(watts.replace(',', '.'));
  const tte = w > 0 ? timeToExhaustion(cp.cp, cp.wPrime, w) : null;
  const wkg = (x: number) => (weightKg ? ` · ${(x / weightKg).toFixed(2)} W/kg` : '');
  return (
    <Section title="Power calculator" description={`From your critical-power model (90-day bests): CP ${cp.cp} W, W′ ${formatNumber(cp.wPrime / 1000, 1)} kJ. Most reliable between 2 and 30 minutes.`}>
      <div className="grid gap-6 md:grid-cols-2">
        <label className="flex flex-col gap-2 rounded-lg bg-surface-1 p-4">
          <span className="text-body-sm text-fg-3">I want to ride for</span>
          <input value={dur} onChange={(e) => setDur(e.currentTarget.value)} inputMode="numeric" aria-label="Duration (m:ss or h:mm:ss)" className="h-11 rounded-md bg-surface-2 px-3 text-body-lg text-fg-1 tabular-nums outline-none focus-visible:outline-2 focus-visible:outline-focus" />
          <span className="text-body-sm text-fg-3">
            You can hold about{' '}
            <span className="text-stat-sm font-medium text-fg-1 tabular-nums">{p ? `${Math.round(p)} W` : '—'}</span>
            {p ? wkg(p) : durSec && durSec < 60 ? ' (sprints are outside the model)' : ''}
          </span>
        </label>
        <label className="flex flex-col gap-2 rounded-lg bg-surface-1 p-4">
          <span className="text-body-sm text-fg-3">I want to hold (W)</span>
          <input value={watts} onChange={(e) => setWatts(e.currentTarget.value)} inputMode="numeric" placeholder={String(Math.round(cp.cp * 1.1))} aria-label="Power in watts" className="h-11 rounded-md bg-surface-2 px-3 text-body-lg text-fg-1 tabular-nums outline-none placeholder:text-fg-4 focus-visible:outline-2 focus-visible:outline-focus" />
          <span className="text-body-sm text-fg-3">
            {tte == null ? 'Type a power to see how long you can hold it.' : tte === Infinity ? 'At or below CP: sustainable for a long time (until glycogen and fatigue say otherwise).' : (
              <>
                For about <span className="text-stat-sm font-medium text-fg-1 tabular-nums">{formatDuration(tte, 'hms')}</span>
              </>
            )}
          </span>
        </label>
      </div>
      <div className="mt-6 flex flex-col gap-2">
        <span className="text-body-sm text-fg-3">How your power decays with duration</span>
        <div className="-mx-4 overflow-x-auto px-4 md:mx-0 md:px-0">
          <table className="w-full min-w-[28rem] border-separate border-spacing-0 text-body-sm">
            <thead>
              <tr className="text-right text-label text-fg-3">
                <th className="h-9 border-b border-line-1 pr-3 text-left font-medium">Duration</th>
                {DECAY_MIN.map((m) => (
                  <th key={m} className="h-9 border-b border-line-1 px-2 font-medium">{m < 60 ? `${m} min` : '1 h'}</th>
                ))}
              </tr>
            </thead>
            <tbody className="tabular-nums">
              <tr className="text-right">
                <td className="h-10 border-b border-line-1 pr-3 text-left text-fg-3">Model</td>
                {DECAY_MIN.map((m) => (
                  <td key={m} className="h-10 border-b border-line-1 px-2 text-fg-1">{Math.round(cpPower(cp.cp, cp.wPrime, m * 60))}</td>
                ))}
              </tr>
              <tr className="text-right">
                <td className="h-10 border-b border-line-1 pr-3 text-left text-fg-3">Your 90 d best</td>
                {DECAY_MIN.map((m) => {
                  const v = curveAt(curve, m * 60);
                  return <td key={m} className="h-10 border-b border-line-1 px-2 text-fg-2">{v ? Math.round(v) : '—'}</td>;
                })}
              </tr>
              <tr className="text-right">
                <td className="h-10 pr-3 text-left text-fg-3">% of CP</td>
                {DECAY_MIN.map((m) => (
                  <td key={m} className="h-10 px-2 text-fg-3">{Math.round((cpPower(cp.cp, cp.wPrime, m * 60) / cp.cp) * 100)}%</td>
                ))}
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </Section>
  );
}

// ───────────────────────────── over time tables ─────────────────────────────

const POWER_ROWS = [5, 15, 30, 60, 120, 300, 600, 1200, 3600];
const durLabel = (s: number) => (s < 60 ? `${s} s` : s < 3600 ? `${s / 60} min` : `${s / 3600} h`);

/** Text tone from how close a month came to the all-time best (1 = the best). */
const tone = (f: number) => (f >= 0.97 ? 'text-fg-1' : f >= 0.9 ? 'text-fg-2' : 'text-fg-3');

function OverTimeTable({ title, description, months, rows, cell, unitToggle }: {
  title: string;
  description: string;
  months: string[];
  rows: { key: string; label: string }[];
  cell: (rowKey: string, col: string) => { text: string; f: number; activityId?: string; best?: boolean } | null;
  unitToggle?: React.ReactNode;
}) {
  const cols = [...months, 'all'];
  const colCls = (c: string, i: number) => cn('px-1', c === 'all' ? 'border-l border-line-1 pl-3' : i === months.length - 1 && 'pr-3');
  return (
    <Section title={title} description={description} actions={unitToggle}>
      <div className="-mx-4 overflow-x-auto px-4 [scrollbar-width:thin] md:mx-0 md:px-0">
        <table className="min-w-max border-separate border-spacing-0 text-body-sm">
          <thead>
            <tr className="text-right text-label text-fg-3">
              <th className="sticky left-0 z-[2] h-9 min-w-20 border-b border-line-1 bg-canvas pr-4 text-left md:min-w-28 font-medium shadow-[-16px_0_0_var(--color-canvas)] md:shadow-none" />
              {cols.map((c, i) => (
                <th key={c} className={cn('h-9 border-b border-line-1 font-medium', colCls(c, i), c === 'all' && 'text-fg-2')}>
                  <span className="block min-w-16 px-2.5">{c === 'all' ? 'All-time' : monthLabel(c)}</span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="tabular-nums">
            {rows.map((r, ri) => (
              <tr key={r.key} className="text-right">
                <td className={cn('sticky left-0 z-[1] h-11 bg-canvas pr-4 text-left text-fg-2 shadow-[-16px_0_0_var(--color-canvas)] md:shadow-none', ri < rows.length - 1 && 'border-b border-line-1')}>{r.label}</td>
                {cols.map((c, i) => {
                  const v = cell(r.key, c);
                  const isAll = c === 'all';
                  const pill = cn(
                    'inline-flex h-7 items-center rounded-full px-2.5',
                    isAll ? 'font-medium text-fg-1' : v?.best ? 'bg-[color-mix(in_oklab,var(--color-series-1)_22%,transparent)] font-medium text-fg-1' : v ? tone(v.f) : 'text-fg-4',
                  );
                  return (
                    <td key={c} className={cn('h-11', colCls(c, i), ri < rows.length - 1 && 'border-b border-line-1')}>
                      {v ? (
                        v.activityId ? (
                          <Link to="/activities/$id" params={{ id: v.activityId }} className={cn(pill, 'transition-colors hover:bg-surface-2 hover:text-fg-1')} title={isAll || v.best ? 'All-time best' : `${Math.round(v.f * 100)}% of your best`}>
                            {v.text}
                          </Link>
                        ) : (
                          <span className={pill}>{v.text}</span>
                        )
                      ) : (
                        <span className={pill}>—</span>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-label text-fg-3">
        <span className="inline-flex items-center gap-1.5">
          <span className="inline-block h-3 w-5 rounded-full bg-[color-mix(in_oklab,var(--color-series-1)_22%,transparent)]" aria-hidden />
          Month you set your best
        </span>
        <span>Brighter = closer to your best · tap a value to open it</span>
      </p>
    </Section>
  );
}

export function PowerOverTime() {
  const { today } = useApiToday();
  const months = useMemo(() => (today ? lastMonths(today, 12) : []), [today]);
  const q = usePeaks('bike', [...months, 'all'].join(','));
  const { weightKg } = useWeightAndSex();
  const [unit, setUnit] = useState<'w' | 'wkg'>('w');
  const data = asPeaks(q.data);
  if (!today || q.isPending) return <Skeleton className="h-80 w-full" radius="lg" />;
  const byKey = new Map(data?.ranges.map((r) => [r.key, r]) ?? []);
  // only the months since riding started
  const active = months.filter((m) => byKey.get(m)?.power?.length);
  if (!active.length) return null;
  const firstActive = months.indexOf(active[active.length - 1]!);
  const shown = months.slice(0, firstActive + 1);
  const allPow = byKey.get('all')?.power ?? [];
  return (
    <OverTimeTable
      title="Power over time"
      description="Your peak power for each duration, month by month."
      months={shown}
      rows={POWER_ROWS.map((d) => ({ key: String(d), label: durLabel(d) }))}
      unitToggle={weightKg ? <Segmented size="sm" aria-label="Unit" value={unit} onValueChange={(v) => setUnit(v as 'w' | 'wkg')} options={[{ value: 'w', label: 'W' }, { value: 'wkg', label: 'W/kg' }]} /> : undefined}
      cell={(row, col) => {
        const d = Number(row);
        const pts = byKey.get(col)?.power ?? [];
        const pt = pts.find((p) => p.durationSec === d);
        const v = pt?.value ?? curveAt(pts, d);
        const best = allPow.find((p) => p.durationSec === d)?.value ?? curveAt(allPow, d);
        if (v == null || !best) return null;
        return { text: unit === 'wkg' && weightKg ? (v / weightKg).toFixed(2) : String(Math.round(v)), f: v / best, activityId: pt?.activityId, best: Math.abs(v - best) < 0.5 };
      }}
    />
  );
}

// ───────────────────────────── run: profile + calculator + table ─────────────────────────────

function effortName(m: number, sport: Sport, units: ReturnType<typeof useUnits>) {
  if (Math.abs(m - 21097.5) < 1) return 'Half';
  if (Math.abs(m - 42195) < 1) return 'Marathon';
  if (Math.abs(m - 1609.344) < 1) return 'Mile';
  if (m < 1000) return `${m} m`;
  const d = distanceParts(m, sport, units, m % 1000 === 0 ? 0 : 1);
  return `${d.value} ${d.unit}`;
}

export function RunProfileSection() {
  const units = useUnits();
  const [period, setPeriod] = useState<Period>('90d');
  const q = usePeaks('run', '42d,90d,season,all');
  const data = asPeaks(q.data);
  const cur = data?.ranges.find((r) => r.key === period);
  const all = data?.ranges.find((r) => r.key === 'all');
  const best = all?.efforts ? runProfile(all.efforts) : null;
  const prof = cur?.efforts ? runProfile(cur.efforts) : null;
  if (q.isPending) return <Skeleton className="h-96 w-full" radius="lg" />;
  if (!best) return null;
  const shown = prof ?? best;
  // same axes for both series: the all-time distances
  const dists = best.axes.map((a) => a.distanceM);
  const vd = (p: typeof best, d: number) => p.axes.find((a) => a.distanceM === d)?.vdot ?? null;
  const allV = best.axes.map((a) => a.vdot);
  const lo = Math.floor(Math.min(...allV) - 6);
  const hi = Math.ceil(Math.max(...allV) + 2);
  const f = (v: number | null) => (v == null ? 0 : (v - lo) / (hi - lo));
  const type = RUNNER_TYPE[shown.type];
  return (
    <Section
      title="Running profile"
      description="VDOT of each best effort — one fitness scale for every distance, so the shape shows where you're strong. Further out is better."
      actions={<Segmented size="sm" aria-label="Period" value={period} onValueChange={(v) => setPeriod(v as Period)} options={PERIODS.map((p) => ({ value: p.value, label: p.label }))} />}
    >
      <div className="grid items-center gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <Radar
          summary={`Running profile: ${shown.axes.map((a) => `${effortName(a.distanceM, 'run', units)} VDOT ${a.vdot.toFixed(1)}`).join(', ')}. ${type.label}.`}
          axes={dists.map((d) => ({ label: effortName(d, 'run', units), value: vd(shown, d) != null ? `VDOT ${vd(shown, d)!.toFixed(1)}` : '—' }))}
          series={[
            ...(period !== 'all' && prof ? [{ id: 'all', label: 'All-time', values: dists.map((d) => f(vd(best, d))), variant: 'comparison' as const }] : []),
            { id: 'cur', label: 'Period', values: dists.map((d) => f(vd(shown, d))), variant: 'primary' as const },
          ]}
          ringLabels={[0.25, 0.5, 0.75, 1].map((r) => `VDOT ${Math.round(lo + r * (hi - lo))}`)}
        />
        <div className="flex flex-col gap-5">
          <div className="flex flex-col gap-1">
            <span className="text-label text-fg-3">Profile</span>
            <span className="text-title-2 text-fg-1">{type.label}</span>
            <p className="text-body text-fg-2">{type.blurb}</p>
            {!prof && period !== 'all' && <p className="text-body-sm text-fg-3">Not enough runs in this period — showing all-time.</p>}
          </div>
          <ul className="flex flex-col divide-y divide-line-1">
            {shown.axes.map((a) => (
              <li key={a.distanceM} className="flex min-h-11 items-center gap-3 py-1.5">
                <span className="min-w-0 flex-1 text-body-sm text-fg-2">{effortName(a.distanceM, 'run', units)}</span>
                <span className="text-body text-fg-1 tabular-nums">{formatDuration(a.timeSec, 'hms')}</span>
                <span className="w-20 text-right text-body-sm text-fg-3 tabular-nums">{paceParts(a.distanceM / a.timeSec, 'run', units).value} {paceParts(1, 'run', units).unit}</span>
                <span className="w-16 text-right text-body-sm text-fg-2 tabular-nums">{a.vdot.toFixed(1)}</span>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </Section>
  );
}

const RACES = [
  { m: 5000, label: '5 km' },
  { m: 10000, label: '10 km' },
  { m: 21097.5, label: 'Half' },
  { m: 42195, label: 'Marathon' },
];

export function RaceCalculator() {
  const units = useUnits();
  const q = usePeaks('run', 'all');
  const efforts = asPeaks(q.data)?.ranges[0]?.efforts ?? [];
  const fit = useMemo(() => fatigueFit(efforts), [efforts]);
  const [custom, setCustom] = useState('');
  if (q.isPending) return <Skeleton className="h-64 w-full" radius="lg" />;
  if (!fit) return null;
  const imperial = units.system === 'imperial';
  const customM = Number(custom.replace(',', '.')) * (imperial ? 1609.344 : 1000);
  const rows = [...RACES, ...(customM > 400 ? [{ m: customM, label: `${custom} ${imperial ? 'mi' : 'km'}` }] : [])];
  const slow = slowdownPerDoubling(fit.exponent);
  const typical = slowdownPerDoubling(1.06);
  return (
    <Section
      title="Race calculator"
      description={`From your own fade rate, fitted on ${fit.n} best efforts: exponent ${fit.exponent.toFixed(3)} — you slow ${formatNumber(slow * 100, 1)} % per metre each time the distance doubles (typical: ${formatNumber(typical * 100, 1)} %, Riegel 1.06). ${slow > typical + 0.01 ? 'You fade more than most: longer runs and tempo work pay off.' : slow < typical - 0.01 ? 'You hold pace better than most: speed work is your lever.' : 'Right on the typical fade.'}`}
    >
      <div className="flex flex-col gap-4">
        <label className="flex max-w-sm items-center gap-3">
          <span className="text-body-sm text-fg-3">Any distance</span>
          <input value={custom} onChange={(e) => setCustom(e.currentTarget.value)} inputMode="decimal" placeholder={imperial ? 'mi, e.g. 13.1' : 'km, e.g. 15'} aria-label={`Distance in ${imperial ? 'miles' : 'kilometres'}`} className="h-11 w-36 rounded-md bg-surface-2 px-3 text-body text-fg-1 tabular-nums outline-none placeholder:text-fg-4 focus-visible:outline-2 focus-visible:outline-focus" />
        </label>
        <ul className="flex flex-col divide-y divide-line-1">
          <li className="flex items-center gap-3 pb-2 text-label text-fg-3" aria-hidden>
            <span className="w-24">Distance</span>
            <span className="flex-1 text-right">Predicted</span>
            <span className="w-24 text-right">Pace</span>
            <span className="w-20 text-right">Fade</span>
          </li>
          {rows.map((r, i) => {
            const t = fatiguePredict(fit, r.m);
            const pace = paceParts(r.m / t, 'run', units);
            const base = fatiguePredict(fit, 5000) / 5000;
            const fade = t / r.m / base - 1;
            return (
              <li key={`${r.label}-${i}`} className="flex min-h-12 items-center gap-3 py-1.5">
                <span className="w-24 text-body text-fg-2">{r.label}</span>
                <span className="flex-1 text-right text-body-lg font-medium text-fg-1 tabular-nums">{formatDuration(t, 'hms')}</span>
                <span className="w-24 text-right text-body-sm text-fg-2 tabular-nums">{pace.value} {pace.unit}</span>
                <span className="w-20 text-right text-body-sm text-fg-3 tabular-nums">{Math.abs(fade) < 0.005 ? '5 km pace' : `${fade > 0 ? '+' : '−'}${formatNumber(Math.abs(fade) * 100, 1)} %`}</span>
              </li>
            );
          })}
        </ul>
      </div>
    </Section>
  );
}

const RUN_ROWS = [400, 1000, 1609.344, 5000, 10000, 21097.5, 42195];

export function PaceOverTime() {
  const units = useUnits();
  const { today } = useApiToday();
  const months = useMemo(() => (today ? lastMonths(today, 12) : []), [today]);
  const q = usePeaks('run', [...months, 'all'].join(','));
  const data = asPeaks(q.data);
  if (!today || q.isPending) return <Skeleton className="h-80 w-full" radius="lg" />;
  const byKey = new Map(data?.ranges.map((r) => [r.key, r]) ?? []);
  const active = months.filter((m) => byKey.get(m)?.efforts?.length);
  if (!active.length) return null;
  const shown = months.slice(0, months.indexOf(active[active.length - 1]!) + 1);
  const allE = byKey.get('all')?.efforts ?? [];
  const rows = RUN_ROWS.filter((m) => allE.some((e) => Math.abs(e.distanceM - m) < 1));
  return (
    <OverTimeTable
      title="Pace over time"
      description="Your best time over each distance, month by month."
      months={shown}
      rows={rows.map((m) => ({ key: String(m), label: effortName(m, 'run', units) }))}
      cell={(row, col) => {
        const m = Number(row);
        const e = byKey.get(col)?.efforts?.find((x) => Math.abs(x.distanceM - m) < 1);
        const best = allE.find((x) => Math.abs(x.distanceM - m) < 1);
        if (!e || !best) return null;
        return { text: formatDuration(e.timeSec, 'hms'), f: best.timeSec / e.timeSec, activityId: e.activityId, best: Math.abs(e.timeSec - best.timeSec) < 0.5 };
      }}
    />
  );
}
