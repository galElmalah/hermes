/**
 * /athlete — the athlete's own space: who you are, how much you train, what you train with, and a
 * view per sport (Bike · Run · Swim …). Under the header: your goals (Markdown, Settings.goals) —
 * the context your coach plans from. Phone first: one column, sport tabs that scroll sideways,
 * tap targets ≥ 36 px.
 *
 *   All     this year / last 4 weeks by sport · fitness now · gear in use (switch the current pair
 *           of shoes / bike per sport) · thresholds
 *   <sport> thresholds for the sport · records (all-time + 90 days, linked) · race predictions (run)
 *           · gear for the sport · weekly volume · recent sessions
 */
import { GOALS_MAX, SPORT_META, type GearKind, type GearSummary, type Sport, type ThresholdSnapshot, type WeekSummary } from '@cadence/core/domain';
import { getRouteApi, Link, useNavigate } from '@tanstack/react-router';
import { ArrowRight, Check, ChevronDown, PencilLine } from 'lucide-react';
import { useMemo, useState, type ComponentProps } from 'react';
import { SportMixBar, T, WeeklyBars } from '@/charts';
import { cn } from '@/lib/cn';
import { distanceParts, formatDayShort, formatDuration, formatNumber, monthShort, paceParts } from '@/lib/format';
import { useGear, useUpdateGear } from '@/lib/queries/gear';
import { useCurrentThresholds, useSettings, useUpdateSettings } from '@/lib/queries/shared';
import { useUnits, type UnitPrefs } from '@/lib/units';
import { links } from '@/shell/links';
import { GearDueMark, GearGlyph, MarkdownNote, Page, PageHeader, Popover, SaveIndicator, Section, Skeleton, SportGlyph, StatRow, StatTile, Textarea, toast } from '@/ui';
import { useChangeAutosave } from '../calendar/day/kit';
import { useActivityList, type PeakRange } from '../activities/data';
import { SPORT_TEXT } from '../activities/fmt';
import { useApiToday, usePeaks, useWeekly } from '../trends/data';
import { PaceOverTime, PowerCalculator, PowerOverTime, PowerProfileSection, RaceCalculator, RunProfileSection } from './Performance';

const route = getRouteApi('/_app/athlete');

/** Sports with gear that is "the one" per sport (shoes for running, the bike for riding). */
const SWITCHABLE: { sport: Sport; kind: GearKind; label: string }[] = [
  { sport: 'run', kind: 'shoes', label: 'Running shoes' },
  { sport: 'bike', kind: 'bike', label: 'Bike' },
  { sport: 'walk', kind: 'shoes', label: 'Walking shoes' },
  { sport: 'hike', kind: 'shoes', label: 'Hiking shoes' },
];

export function AthletePage() {
  const { sport } = route.useSearch();
  const navigate = useNavigate();
  const settings = useSettings();
  const weekly = useWeekly(104);
  const weeks = weekly.data ?? [];
  // the sports you actually do (last year), most time first
  const sports = useMemo(() => {
    const t = new Map<Sport, number>();
    for (const w of weeks.slice(-52)) for (const s of w.bySport) if (s.doneCount) t.set(s.sport, (t.get(s.sport) ?? 0) + s.doneSec);
    return [...t.entries()].sort((a, b) => b[1] - a[1]).map(([s]) => s);
  }, [weeks]);
  const tab = sport && sports.includes(sport) ? sport : null;
  const setTab = (s: Sport | null) => void navigate({ to: '/athlete', search: s ? { sport: s } : {}, replace: true });

  return (
    <Page header={<PageHeader title="Athlete" />}>
      <Section>
        <AthleteHeader name={settings.data?.name} birthYear={settings.data?.birthYear} sex={settings.data?.sex} weeks={weeks} />
      </Section>
      {settings.data ? <GoalsSection initial={settings.data.goals ?? ''} /> : <Skeleton className="h-24 w-full" radius="lg" />}
      <nav aria-label="Sports" className="sticky top-(--header-h) z-(--z-sticky) -mx-4 -mt-4 flex gap-1 overflow-x-auto bg-canvas px-4 py-2 [scrollbar-width:none] md:-mx-6 md:px-6 xl:-mx-12 xl:px-12">
        {[null, ...sports].map((s) => {
          const on = tab === s;
          return (
            <button
              key={s ?? 'all'}
              type="button"
              aria-current={on ? 'page' : undefined}
              onClick={() => setTab(s)}
              className={cn(
                'flex h-9 shrink-0 items-center gap-1.5 rounded-md px-3 text-body-sm transition-colors duration-(--dur-fast)',
                on ? 'bg-surface-2 font-medium text-fg-1' : 'text-fg-3 hover:text-fg-1',
              )}
            >
              {s && <SportGlyph sport={s} size={16} className={on ? SPORT_TEXT[s] : undefined} />}
              {s ? SPORT_META[s].label : 'All'}
            </button>
          );
        })}
      </nav>
      {weekly.isPending ? (
        <Skeleton className="h-96 w-full" radius="lg" />
      ) : tab ? (
        <SportView key={tab} sport={tab} weeks={weeks} />
      ) : (
        <Overview weeks={weeks} sports={sports} />
      )}
    </Page>
  );
}

// ───────────────────────────── header ─────────────────────────────

function AthleteHeader({ name, birthYear, sex, weeks }: { name?: string; birthYear?: number; sex?: string; weeks: WeekSummary[] }) {
  const th = useCurrentThresholds();
  const { today } = useApiToday();
  const weight = Object.values(th.data?.sports ?? {}).find((s) => (s as ThresholdSnapshot | undefined)?.weightKg)?.weightKg;
  const units = useUnits();
  const first = weeks.find((w) => w.bySport.some((s) => s.doneCount));
  const initials = (name ?? '')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]!.toUpperCase())
    .join('');
  const age = birthYear && today ? Number(today.slice(0, 4)) - birthYear : null;
  const facts = [
    age ? `${age} years` : null,
    sex === 'male' ? 'Male' : sex === 'female' ? 'Female' : null,
    weight ? (units.system === 'imperial' ? `${formatNumber(weight / 0.45359237, 0)} lb` : `${formatNumber(weight, 1)} kg`) : null,
    first ? `Training here since ${monthShort(first.startDate)} ${first.startDate.slice(0, 4)}` : null,
  ].filter(Boolean);
  return (
    <div className="flex items-center gap-4">
      <span className="grid size-16 shrink-0 place-items-center rounded-full bg-accent text-title-2 font-medium text-on-accent" aria-hidden>
        {initials || '·'}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <h2 className="truncate text-title-1 text-fg-1">{name || 'You'}</h2>
        <p className="text-body-sm text-fg-3">{facts.join(' · ')}</p>
      </div>
      <Link {...links.settingsProfile()} className="grid size-9 shrink-0 place-items-center rounded-md text-fg-3 transition-colors hover:bg-surface-2 hover:text-fg-1" aria-label="Edit profile">
        <PencilLine className="size-4" />
      </Link>
    </div>
  );
}

// ───────────────────────────── goals ─────────────────────────────

/** The athlete's overall goals (Settings.goals): context for the coach, autosaved; empty clears. */
function GoalsSection({ initial }: { initial: string }) {
  const update = useUpdateSettings();
  const [v, setV] = useState(initial);
  const status = useChangeAutosave(v, (x) => update.mutateAsync({ goals: x.trim() }), 800);
  return (
    <Section title="Goals" description="What you're training for and in what order. Your coach plans from this." actions={<SaveIndicator status={status} />}>
      <MarkdownNote value={v} label="Goals">
        {() => (
          <Textarea
            aria-label="Goals"
            value={v}
            onChange={(e) => setV(e.target.value)}
            maxLength={GOALS_MAX}
            minRows={4}
            maxRows={24}
            placeholder={'e.g.\n1. Lose ~5 kg by spring while keeping easy running\n2. Then build back up for an autumn marathon'}
            autoFocus={!!v}
          />
        )}
      </MarkdownNote>
    </Section>
  );
}

// ───────────────────────────── overview ─────────────────────────────

const yearOf = (w: WeekSummary) => w.endDate.slice(0, 4);

function totalsOf(weeks: WeekSummary[], sport?: Sport) {
  let sec = 0;
  let dist = 0;
  let count = 0;
  let elev = 0;
  for (const w of weeks)
    for (const s of w.bySport) {
      if (sport && s.sport !== sport) continue;
      sec += s.doneSec;
      dist += s.doneDistanceM;
      count += s.doneCount;
      elev += s.elevationGainM;
    }
  return { sec, dist, count, elev };
}

function Overview({ weeks, sports }: { weeks: WeekSummary[]; sports: Sport[] }) {
  const units = useUnits();
  const { today } = useApiToday();
  const year = today?.slice(0, 4) ?? '';
  const done = weeks.filter((w) => today && w.startDate <= today);
  const thisYear = done.filter((w) => yearOf(w) === year);
  const y = totalsOf(thisYear);
  const last4 = totalsOf(done.slice(-4));
  const now = done[done.length - 1];
  const mix = sports.map((s) => ({ sport: s, value: totalsOf(thisYear, s).sec })).filter((m) => m.value > 0);
  const km = (m: number) => distanceParts(m, 'run', units);
  return (
    <>
      <Section title={`${year} so far`} description={`${y.count} sessions · last 4 weeks ${formatDuration(last4.sec / 4, 'short')} a week on average.`}>
        <div className="flex flex-col gap-5">
          <StatRow columns={4}>
            <StatTile label="Time" value={y.sec / 3600} format={(v) => formatNumber(v, 0)} unit="h" />
            <StatTile label="Distance" value={Number(km(y.dist).value.replace(/[^\d.]/g, ''))} format={(v) => formatNumber(v, 0)} unit={km(y.dist).unit} />
            <StatTile label="Sessions" value={y.count} format={(v) => formatNumber(v, 0)} />
            <StatTile label="Elevation" value={units.system === 'imperial' ? y.elev / 0.3048 : y.elev} format={(v) => formatNumber(v, 0)} unit={units.system === 'imperial' ? 'ft' : 'm'} />
          </StatRow>
          {mix.length > 1 && (
            <div className="flex flex-col gap-2">
              <SportMixBar segments={mix} height={8} />
              <ul className="flex flex-wrap gap-x-4 gap-y-1 text-body-sm">
                {mix.map((m) => (
                  <li key={m.sport} className="flex items-center gap-1.5 text-fg-2">
                    <SportGlyph sport={m.sport} size={14} className={SPORT_TEXT[m.sport]} />
                    {SPORT_META[m.sport].label}
                    <span className="text-fg-3 tabular-nums">{formatDuration(m.value, 'short')}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </Section>

      {now && (
        <Section title="Fitness now" actions={<MoreLink to={links.trendsFitness()} label="Fitness" />}>
          <StatRow columns={3}>
            <StatTile label="Fitness" value={now.fitness} format={(v) => formatNumber(v, 0)} hint="Chronic load (42 days)" />
            <StatTile label="Fatigue" value={now.fatigue} format={(v) => formatNumber(v, 0)} hint="Acute load (7 days)" />
            <StatTile label="Form" value={now.form} format={(v) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${formatNumber(Math.abs(v), 0)}`} hint={now.form < -20 ? 'Deep in a block' : now.form > 5 ? 'Fresh' : 'Training'} />
          </StatRow>
        </Section>
      )}

      <GearInUse />
      <ThresholdsSection />
    </>
  );
}

type LinkTarget = ComponentProps<typeof Link>;
function MoreLink({ to, label }: { to: unknown; label: string }) {
  return (
    <Link {...(to as LinkTarget)} className="group inline-flex h-9 items-center gap-1 rounded-md px-2 text-body-sm text-fg-2 transition-colors hover:bg-surface-2 hover:text-fg-1">
      {label}
      <ArrowRight className="size-3.5 transition-transform duration-(--dur-fast) group-hover:translate-x-0.5" aria-hidden />
    </Link>
  );
}

// ───────────────────────────── gear in use ─────────────────────────────

/**
 * What you train with now: per sport the current pair of shoes / bike (switchable in one tap — new
 * activities of that sport get it), plus the other kit in use. Wear bars toward retire-at.
 */
function GearInUse({ sport }: { sport?: Sport }) {
  const gear = useGear();
  const all = (gear.data ?? []).filter((g) => !g.retired);
  const slots = SWITCHABLE.filter(
    (s) => (!sport || s.sport === sport) && all.some((g) => g.kind === s.kind) && (s.sport === 'run' || s.sport === 'bike' || s.sport === sport || all.some((g) => g.defaultSports.includes(s.sport))),
  );
  const other = all.filter((g) => g.kind === 'other' && (!sport || g.defaultSports.includes(sport)));
  if (gear.isPending) return <Skeleton className="h-40 w-full" radius="lg" />;
  return (
    <Section
      title={sport ? 'Gear' : 'Gear in use'}
      description={all.length ? 'The current pair or bike goes on new activities automatically. Tap to switch.' : undefined}
      actions={<MoreLink to={links.settingsGear()} label="Manage" />}
    >
      {!all.length ? (
        <div className="flex flex-col items-start gap-3 rounded-lg bg-surface-1 p-4">
          <p className="text-body text-fg-2">Add your shoes and bike to track their distance and know when they're due.</p>
          <Link {...links.settingsGear()} className="inline-flex h-9 items-center rounded-md bg-surface-2 px-3 text-body-sm font-medium text-fg-1 hover:bg-surface-3">
            Add gear
          </Link>
        </div>
      ) : (
        <ul className="flex max-w-2xl flex-col divide-y divide-line-1">
          {slots.map((s) => (
            <GearSlot key={s.sport} slot={s} options={all.filter((g) => g.kind === s.kind)} />
          ))}
          {other.map((g) => (
            <li key={g.id} className="py-3">
              <GearRow g={g} caption={g.defaultSports.length ? `With ${g.defaultSports.map((x) => SPORT_META[x].label.toLowerCase()).join(', ')}` : 'Other kit'} />
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

function GearSlot({ slot, options }: { slot: (typeof SWITCHABLE)[number]; options: GearSummary[] }) {
  const update = useUpdateGear();
  const current = options.find((g) => g.defaultSports.includes(slot.sport));
  const choose = (g: GearSummary, close: () => void) => {
    close();
    if (g.id === current?.id) return;
    update.mutate(
      { id: g.id, patch: { defaultSports: [...new Set([...g.defaultSports, slot.sport])] } },
      {
        onSuccess: () => toast.success(<>New {SPORT_META[slot.sport].label.toLowerCase()} activities get <b>{g.name}</b></>),
        onError: (e) => toast.error(`Couldn’t switch ${slot.label.toLowerCase()}: ${e.message}`),
      },
    );
  };
  return (
    <li className="py-3">
      <Popover
        title={slot.label}
        showTitle
        trigger={
          <button type="button" className="-mx-2 flex w-[calc(100%+1rem)] items-center gap-2 rounded-md px-2 py-1 text-left transition-colors hover:bg-surface-1" aria-label={`${slot.label}: ${current?.name ?? 'none'}. Switch`}>
            <span className="min-w-0 flex-1">
              {current ? <GearRow g={current} caption={slot.label} /> : <span className="flex h-10 items-center text-body text-fg-3">{slot.label}: none set — choose</span>}
            </span>
            <ChevronDown className="size-4 shrink-0 text-fg-3" aria-hidden />
          </button>
        }
      >
        {(close) => (
          <ul className="flex w-72 max-w-full flex-col">
            {options.map((g) => (
              <li key={g.id}>
                <button type="button" onClick={() => choose(g, close)} className="flex min-h-11 w-full items-center gap-2.5 rounded-md px-2 py-2 text-left transition-colors hover:bg-surface-2">
                  <span className="flex size-4 shrink-0 items-center justify-center">{g.id === current?.id && <Check className="size-4 text-fg-1" aria-hidden />}</span>
                  <span className="min-w-0 flex-1 truncate text-body-sm text-fg-1">{g.name}</span>
                  {g.wear === 'due' && <GearDueMark />}
                  <GearDistance g={g} className="text-label text-fg-3" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </Popover>
    </li>
  );
}

function GearDistance({ g, className }: { g: GearSummary; className?: string }) {
  const units = useUnits();
  const d = distanceParts(g.totals.distanceM, 'run', units, 0);
  return (
    <span className={cn('shrink-0 tabular-nums', className)}>
      {d.value} {d.unit}
    </span>
  );
}

/** Name, caption, distance and a thin bar toward the retire-at distance. */
function GearRow({ g, caption }: { g: GearSummary; caption: string }) {
  const units = useUnits();
  const f = g.retireAtM ? Math.min(1, g.totals.distanceM / g.retireAtM) : null;
  const left = g.retireAtM ? distanceParts(Math.max(0, g.retireAtM - g.totals.distanceM), 'run', units, 0) : null;
  return (
    <span className="flex items-center gap-3">
      <span className="grid size-10 shrink-0 place-items-center rounded-md bg-surface-1 text-fg-2">
        <GearGlyph kind={g.kind} size={18} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="flex items-baseline justify-between gap-2">
          <span className="truncate text-body font-medium text-fg-1">{g.name}</span>
          <GearDistance g={g} className="text-body-sm text-fg-2" />
        </span>
        {f != null && (
          <span className="h-1 overflow-hidden rounded-full bg-surface-2" aria-hidden>
            <span className={cn('block h-full rounded-full', g.wear === 'due' ? 'bg-warn' : g.wear === 'soon' ? 'bg-fg-2' : 'bg-fg-3')} style={{ width: `${f * 100}%` }} />
          </span>
        )}
        <span className="flex items-center gap-1 text-label text-fg-3">
          {g.wear === 'due' && <GearDueMark className="size-3" />}
          {g.wear === 'due' ? 'Due for retirement' : caption}
          {left && g.wear !== 'due' && <span> · {left.value} {left.unit} left</span>}
          {g.totals.lastUsed && <span> · last used {formatDayShort(g.totals.lastUsed)}</span>}
        </span>
      </span>
    </span>
  );
}

// ───────────────────────────── thresholds ─────────────────────────────

function thresholdTiles(th: ThresholdSnapshot, sport: Sport | null, units: UnitPrefs) {
  const pace = (mps: number, sp: Sport) => {
    const p = paceParts(mps, sp, units);
    return { v: p.value, u: p.unit };
  };
  const tiles: { label: string; v: string; u?: string; hint?: string }[] = [];
  const want = (s: Sport) => !sport || sport === s;
  if (want('bike') && th.ftp) tiles.push({ label: 'FTP', v: formatNumber(th.ftp, 0), u: 'W', hint: th.weightKg ? `${formatNumber(th.ftp / th.weightKg, 2)} W/kg` : undefined });
  if (want('run') && th.runThresholdMps) tiles.push({ label: 'Threshold pace', ...pace(th.runThresholdMps, 'run') });
  if (want('swim') && th.swimCssMps) tiles.push({ label: 'CSS', ...pace(th.swimCssMps, 'swim') });
  if (want('row') && th.rowThresholdW) tiles.push({ label: 'Threshold power', v: formatNumber(th.rowThresholdW, 0), u: 'W' });
  if (th.lthr) tiles.push({ label: 'Threshold HR', v: formatNumber(th.lthr, 0), u: 'bpm' });
  if (th.hrMax) tiles.push({ label: 'Max HR', v: formatNumber(th.hrMax, 0), u: 'bpm' });
  if (!sport && th.hrRest) tiles.push({ label: 'Resting HR', v: formatNumber(th.hrRest, 0), u: 'bpm' });
  return tiles;
}

function ThresholdsSection({ sport }: { sport?: Sport }) {
  const th = useCurrentThresholds();
  const units = useUnits();
  const snap = (th.data?.sports as Record<string, ThresholdSnapshot> | undefined)?.[sport ?? 'bike'] ?? {};
  const tiles = thresholdTiles(snap, sport ?? null, units);
  if (th.isPending) return <Skeleton className="h-28 w-full" radius="lg" />;
  return (
    <Section title="Thresholds" description={th.data?.date ? `Effective ${formatDayShort(th.data.date)}. They set your zones and load.` : undefined} actions={<MoreLink to={links.settingsZones()} label="Zones" />}>
      {tiles.length ? (
        <div className="grid grid-cols-2 gap-x-6 gap-y-5 sm:grid-cols-3 lg:grid-cols-6">
          {tiles.map((t) => (
            <div key={t.label} className="flex min-w-0 flex-col gap-0.5">
              <span className="truncate text-body-sm text-fg-3">{t.label}</span>
              <span className="flex items-baseline gap-1 text-stat-sm font-medium text-fg-1 tabular-nums">
                {t.v}
                {t.u && <span className="text-body-sm font-normal text-fg-3">{t.u}</span>}
              </span>
              {t.hint && <span className="text-label text-fg-3">{t.hint}</span>}
            </div>
          ))}
        </div>
      ) : (
        <p className="text-body text-fg-3">No thresholds set yet.</p>
      )}
    </Section>
  );
}

// ───────────────────────────── one sport ─────────────────────────────

function SportView({ sport, weeks }: { sport: Sport; weeks: WeekSummary[] }) {
  const units = useUnits();
  const { today } = useApiToday();
  const navigate = useNavigate();
  const year = today?.slice(0, 4) ?? '';
  const done = weeks.filter((w) => today && w.startDate <= today);
  const y = totalsOf(done.filter((w) => yearOf(w) === year), sport);
  const l4 = totalsOf(done.slice(-4), sport);
  const hasDist = SPORT_META[sport].hasDistance;
  const dist = (m: number) => distanceParts(m, sport, units, 0);
  const sportWeeks = useMemo(
    () => {
      const recent = weeks.slice(-26);
      const first = recent.findIndex((w) => w.bySport.some((x) => x.sport === sport && x.doneCount));
      return recent.slice(Math.max(0, Math.min(first < 0 ? 0 : first, recent.length - 8))).map((w) => {
        const s = w.bySport.find((x) => x.sport === sport);
        return { ...w, bySport: s ? [s] : [], doneSec: s?.doneSec ?? 0, doneLoad: s?.doneLoad ?? 0, doneDistanceM: s?.doneDistanceM ?? 0, plannedSec: s?.plannedSec ?? 0, plannedLoad: s?.plannedLoad ?? 0, plannedDistanceM: s?.plannedDistanceM ?? 0 };
      });
    },
    [weeks, sport],
  );
  return (
    <>
      <Section title={`${SPORT_META[sport].label} in ${year}`} description={`Last 4 weeks: ${l4.count} sessions · ${formatDuration(l4.sec, 'short')}${hasDist && l4.dist ? ` · ${dist(l4.dist).value} ${dist(l4.dist).unit}` : ''}`}>
        <StatRow columns={4}>
          <StatTile label="Sessions" value={y.count} format={(v) => formatNumber(v, 0)} />
          <StatTile label="Time" value={y.sec / 3600} format={(v) => formatNumber(v, 0)} unit="h" />
          {hasDist && <StatTile label="Distance" value={Number(dist(y.dist).value.replace(/[^\d.]/g, ''))} format={(v) => formatNumber(v, 0)} unit={dist(y.dist).unit} />}
          {hasDist && <StatTile label="Elevation" value={units.system === 'imperial' ? y.elev / 0.3048 : y.elev} format={(v) => formatNumber(v, 0)} unit={units.system === 'imperial' ? 'ft' : 'm'} />}
        </StatRow>
      </Section>
      {sport === 'bike' && <PowerProfileSection />}
      {sport === 'run' && <RunProfileSection />}
      <ThresholdsSection sport={sport} />
      {sport === 'bike' && <PowerCalculator />}
      {sport === 'run' && <RaceCalculator />}
      <Records sport={sport} />
      {sport === 'bike' && <PowerOverTime />}
      {sport === 'run' && <PaceOverTime />}
      {(SWITCHABLE.some((s) => s.sport === sport) || sport === 'swim') && <GearInUse sport={sport} />}
      <Section title="Weekly volume" description="Up to the last 26 weeks. Tap a week to review it." actions={<MoreLink to={links.trendsSport(sport)} label="Trends" />}>
        <WeeklyBars weeks={sportWeeks} stack="total" totalColor={T.sport(sport)} height={200} defaultMetric={hasDist ? 'distance' : 'hours'} showLegend={false} onWeekClick={(w) => navigate({ to: '/week/$isoWeek', params: { isoWeek: w } })} />
      </Section>
      <Recent sport={sport} />
    </>
  );
}

const POWER_DURS = [5, 60, 300, 1200, 3600];
const durLabel = (s: number) => (s < 60 ? `${s} s` : s < 3600 ? `${s / 60} min` : `${s / 3600} h`);

/** All-time and 90-day bests for the sport, each linking to the activity it came from. */
function Records({ sport }: { sport: Sport }) {
  const units = useUnits();
  const q = usePeaks(sport, '90d,all');
  const ranges = (q.data as unknown as { ranges: PeakRange[] } | undefined)?.ranges;
  const r90 = ranges?.find((r) => r.key === '90d');
  const all = ranges?.find((r) => r.key === 'all');
  const power = (sport === 'bike' || sport === 'row') && !!all?.power?.length;
  type Row = { key: string; label: string; best: string; sub?: string; date?: string; activityId?: string; recent?: string };
  const rows: Row[] = power
    ? POWER_DURS.flatMap((d) => {
        const b = all!.power!.find((p) => p.durationSec === d);
        if (!b) return [];
        const r = r90?.power?.find((p) => p.durationSec === d);
        return [{ key: String(d), label: durLabel(d), best: `${Math.round(b.value)} W`, date: b.date, activityId: b.activityId, recent: r ? `${Math.round(r.value)} W` : '—' }];
      })
    : (all?.efforts ?? []).map((e) => {
        const r = r90?.efforts?.find((x) => x.distanceM === e.distanceM);
        const d = distanceParts(e.distanceM, sport, units, e.distanceM % 1000 === 0 ? 0 : 1);
        return {
          key: String(e.distanceM),
          label:
            Math.abs(e.distanceM - 21097.5) < 1 ? 'Half'
            : Math.abs(e.distanceM - 42195) < 1 ? 'Marathon'
            : Math.abs(e.distanceM - 1609.344) < 1 ? 'Mile'
            : e.distanceM < 1000 || sport === 'swim' || sport === 'row' ? `${formatNumber(e.distanceM, 0)} m`
            : `${d.value} ${d.unit}`,
          best: formatDuration(e.timeSec, 'hms'),
          sub: `${paceParts(e.distanceM / e.timeSec, sport, units).value} ${paceParts(1, sport, units).unit}`,
          date: e.date,
          activityId: e.activityId,
          recent: r ? formatDuration(r.timeSec, 'hms') : '—',
        };
      });
  if (q.isPending) return <Skeleton className="h-48 w-full" radius="lg" />;
  if (!rows.length) return null;
  return (
    <>
      <Section title="Records" description={power ? 'Best average power for each duration.' : 'Fastest time over each distance.'} actions={<MoreLink to={{ to: '/trends/peaks', search: { sport } }} label="Peaks" />}>
        <ul className="flex flex-col divide-y divide-line-1">
          <li className="flex items-center gap-3 pb-2 text-label text-fg-3" aria-hidden>
            <span className="w-20 shrink-0">{power ? 'Duration' : 'Distance'}</span>
            <span className="flex-1 text-right">All-time</span>
            <span className="w-20 shrink-0 text-right">90 days</span>
          </li>
          {rows.map((r) => (
            <li key={r.key}>
              <Link
                {...(r.activityId ? { to: '/activities/$id', params: { id: r.activityId } } : { to: '/athlete' })}
                className="flex min-h-12 items-center gap-3 py-2 transition-colors hover:bg-surface-1"
              >
                <span className="w-20 shrink-0 text-body text-fg-2">{r.label}</span>
                <span className="flex flex-1 flex-col items-end">
                  <span className="text-body font-medium text-fg-1 tabular-nums">{r.best}</span>
                  <span className="text-label text-fg-3">{[r.sub, r.date && formatDayShort(r.date)].filter(Boolean).join(' · ')}</span>
                </span>
                <span className="w-20 shrink-0 text-right text-body text-fg-2 tabular-nums">{r.recent}</span>
              </Link>
            </li>
          ))}
        </ul>
      </Section>
    </>
  );
}

function Recent({ sport }: { sport: Sport }) {
  const units = useUnits();
  const q = useActivityList({ sport });
  const items = q.data?.pages[0]?.items.slice(0, 6) ?? [];
  if (q.isPending) return <Skeleton className="h-48 w-full" radius="lg" />;
  if (!items.length) return null;
  return (
    <Section title="Recent sessions" actions={<MoreLink to={{ to: '/activities', search: { sport } }} label="All" />}>
      <ul className="flex flex-col divide-y divide-line-1">
        {items.map((a) => {
          const d = a.distanceM ? distanceParts(a.distanceM, sport, units) : null;
          return (
            <li key={a.id}>
              <Link {...links.activity(a.id)} className="flex min-h-14 items-center gap-3 py-2 transition-colors hover:bg-surface-1">
                <SportGlyph sport={a.sport} size={20} className={SPORT_TEXT[a.sport]} />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-body text-fg-1">{a.title}</span>
                  <span className="text-label text-fg-3">{formatDayShort(a.localDate)}</span>
                </span>
                <span className="flex shrink-0 flex-col items-end text-body-sm tabular-nums">
                  <span className="text-fg-1">{formatDuration(a.movingSec || a.durationSec, 'hms')}</span>
                  {d && (
                    <span className="text-fg-3">
                      {d.value} {d.unit}
                    </span>
                  )}
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </Section>
  );
}
