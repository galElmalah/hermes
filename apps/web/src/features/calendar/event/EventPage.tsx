/**
 * Event / race page — /events/$id (product.md §2.2, §3.7). Edit everything in place (priority,
 * status, date, start time, sport, distance, goal time + free-text goal, location, link), a
 * countdown, the goal time's target pace, the training period it falls in, Fitness / Form projected
 * for race day, the taper weeks leading in, the description and notes in Markdown, and — once the
 * day has passed — the linked result activity with actual vs goal. Delete is immediate with undo.
 */
import { EVENT_STATUSES, SPORTS, SPORT_META, type Event, type EventDetail, type EventStatus, type LocalDate, type Sport } from '@cadence/core/domain';
import { addDays, diffDays } from '@cadence/core/time';
import { getRouteApi, Link, useNavigate } from '@tanstack/react-router';
import { ExternalLink, Flag, RotateCw, Trash2, Trophy } from 'lucide-react';
import { motion } from 'motion/react';
import { useState } from 'react';
import { cn } from '@/lib/cn';
import { formatClockTime, formatDateLong, formatDuration, formatLoad, formatWeekRange, formatSigned, speedOrPaceParts } from '@/lib/format';
import { parseRaceTime } from '@/lib/raceTime';
import { useUnits } from '@/lib/units';
import { useCalendar } from '@/lib/queries/training';
import { Odometer } from '@/motion/Ticker';
import { PageItem } from '@/motion/PageTransition';
import { spring } from '@/motion/tokens';
import { links } from '@/shell/links';
import {
  Banner,
  Button,
  DatePicker,
  EmptyState,
  FormZoneLabel,
  Input,
  InlineEdit,
  NumberField,
  Page,
  PageHeader,
  SaveIndicator,
  Section,
  Segmented,
  Select,
  Skeleton,
  SportGlyph,
  Textarea,
  MarkdownNote,
  PHASE_TYPE_LABEL,
  phaseColor,
  toast,
} from '@/ui';
import { hm, SessionStats, useChangeAutosave, useEventDetail, useEventMutations, useEvents, useFitnessTrend, useTodayData, useWeeklyTrend } from '../day/kit';

const eventApi = getRouteApi('/_app/events/$id');

export function EventPage() {
  const { id } = eventApi.useParams();
  const q = useEvents();
  const ev = q.data?.find((e) => e.id === id);
  if (q.isError && !q.data)
    return (
      <Page header={<PageHeader title="Event" back={{ to: '/season' }} />}>
        <Section>
          <Banner tone="error" title="Couldn't load the event" action={<Button size="sm" icon={<RotateCw />} onClick={() => q.refetch()}>Retry</Button>} />
        </Section>
      </Page>
    );
  if (!q.data)
    return (
      <Page header={<PageHeader title={<Skeleton className="h-10 w-80" />} titleText="Event" back={{ to: '/season' }} />}>
        <Skeleton className="h-48 rounded-lg" />
      </Page>
    );
  if (!ev)
    return (
      <Page header={<PageHeader title="Event" back={{ to: '/season' }} />}>
        <EmptyState icon={<Flag />} title="This event doesn't exist any more" action={<Link {...links.season()} className="text-label text-fg-1 underline underline-offset-4">Open the season</Link>}>
          It may have been deleted.
        </EmptyState>
      </Page>
    );
  return <EventView key={ev.id} ev={ev} />;
}

const SPORT_OPTS = SPORTS.map((s) => ({ value: s, label: SPORT_META[s].label, icon: <SportGlyph sport={s} size={14} /> }));

const STATUS_LABEL: Record<EventStatus, string> = { planned: 'Planned', completed: 'Completed', dnf: 'DNF', dns: 'DNS' };
const STATUS_OPTS = EVENT_STATUSES.map((s) => ({ value: s, label: STATUS_LABEL[s] }));

function EventView({ ev }: { ev: Event }) {
  const { patch, remove, create } = useEventMutations();
  const navigate = useNavigate();
  const todayQ = useTodayData();
  const detail = useEventDetail(ev.id).data;
  const today = detail?.today ?? todayQ.data?.date;
  const days = today ? diffDays(today, ev.date) : null;
  const past = days != null && days < 0;
  const set = (p: Record<string, unknown>) => patch.mutate({ id: ev.id, patch: p });
  const status = ev.status ?? 'planned';

  const del = () =>
    remove.mutate(ev.id, {
      onSuccess: (gone) => {
        void navigate(links.season());
        const { id: _id, ...rest } = gone;
        toast.undo(<>Deleted <b>{gone.name}</b></>, () => create.mutate(rest, { onSuccess: (e) => void navigate(links.event(e.id)) }));
      },
    });

  const eyebrow = [`${ev.priority} race`, formatDateLong(ev.date, true), ev.startTime ? formatClockTime(ev.startTime) : null, ev.location, status !== 'planned' ? STATUS_LABEL[status] : null]
    .filter(Boolean)
    .join(' · ');

  return (
    <Page
      width="page"
      header={
        <PageHeader
          title={<InlineEdit aria-label="Event name" value={ev.name} variant="title" className="w-[min(calc(100vw-var(--rail-w)-7rem),56rem)]" onSave={(v) => patch.mutateAsync({ id: ev.id, patch: { name: v } })} />}
          titleText={ev.name}
          eyebrow={eyebrow}
          glyph={<Flag className={cn('size-6', ev.priority === 'A' ? 'fill-fg-1 text-fg-1' : 'text-fg-3')} />}
          back={{ to: '/season' }}
          breadcrumb={[{ label: 'Season', link: links.season() }]}
          actions={
            <>
              {ev.url && (
                <Button size="sm" variant="ghost" icon={<ExternalLink />} onClick={() => window.open(ev.url, '_blank', 'noopener,noreferrer')}>
                  Website
                </Button>
              )}
              <Button size="sm" variant="danger" icon={<Trash2 />} onClick={del}>
                Delete
              </Button>
            </>
          }
        />
      }
    >
      <PageItem className="grid items-start gap-12 md:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)] md:gap-16">
        <div className="flex flex-col gap-6">
          <div className="flex flex-col gap-1">
            <span className="text-label text-fg-3">{past ? (status === 'dns' ? 'Did not start' : 'Raced') : days === 0 ? 'Race day' : 'Countdown'}</span>
            {days == null ? (
              <Skeleton className="h-14 w-40" />
            ) : (
              <span className="flex items-baseline gap-2">
                <span className="text-stat-xl text-fg-1 num">
                  <Odometer value={Math.abs(days)} />
                </span>
                <span className="text-title-3 font-medium text-fg-3">{days === 0 ? 'today' : `day${Math.abs(days) === 1 ? '' : 's'}${past ? ' ago' : ''}`}</span>
              </span>
            )}
            {!past && days != null && days > 6 && (
              <span className="text-body-sm text-fg-3 num">
                {Math.floor(days / 7)} {Math.floor(days / 7) === 1 ? 'week' : 'weeks'}
                {days % 7 ? ` ${days % 7} ${days % 7 === 1 ? 'day' : 'days'}` : ''} to go
              </span>
            )}
          </div>
          <GoalBlock ev={ev} detail={detail} />
          {detail?.phase && (
            <div className="flex flex-col gap-1">
              <span className="text-label text-fg-3">Training period</span>
              <Link {...links.season()} className="flex items-center gap-2 self-start rounded-sm text-body text-fg-1 hover:underline">
                <span className="h-3 w-1.5 rounded-full" style={{ background: phaseColor(detail.phase.type) }} aria-hidden />
                {detail.phase.label}
                <span className="text-fg-3">
                  {PHASE_TYPE_LABEL[detail.phase.type]}
                  {detail.phaseWeek ? ` · week ${detail.phaseWeek.index} of ${detail.phaseWeek.count}` : ''}
                </span>
              </Link>
            </div>
          )}
        </div>
        <RaceDayProjection ev={ev} today={today} />
      </PageItem>

      {past && <Result ev={ev} detail={detail} />}

      <Section title="Details">
        <div className="grid gap-x-8 gap-y-5 sm:grid-cols-2">
          <label className="flex flex-col gap-1.5">
            <span className="text-label text-fg-2">Priority</span>
            <Segmented
              aria-label="Priority"
              value={ev.priority}
              onValueChange={(p) => set({ priority: p })}
              options={[
                { value: 'A', label: 'A · main goal' },
                { value: 'B', label: 'B · important' },
                { value: 'C', label: 'C · training' },
              ]}
            />
          </label>
          <label className="flex flex-col gap-1.5">
            <span className="text-label text-fg-2">Status</span>
            <Segmented aria-label="Status" value={status} onValueChange={(v) => set({ status: v === 'planned' ? null : v })} options={STATUS_OPTS} />
          </label>
          <DatePicker label="Date" value={ev.date} onValueChange={(d) => set({ date: d })} />
          <label className="flex flex-col gap-1.5">
            <span className="text-label text-fg-2">Start time</span>
            <Input type="time" aria-label="Start time" defaultValue={ev.startTime ?? ''} onBlur={(e) => { const v = e.currentTarget.value; if (v !== (ev.startTime ?? '')) set({ startTime: v || null }); }} />
          </label>
          <Select<Sport> label="Sport" value={ev.sport ?? null} placeholder="Multisport / not set" options={SPORT_OPTS} onValueChange={(s) => set({ sport: s })} />
          <NumberField
            label="Distance"
            unit="km"
            value={ev.distanceM != null ? Math.round(ev.distanceM / 10) / 100 : null}
            min={0}
            step={0.1}
            format={{ maximumFractionDigits: 2 }}
            onValueChange={(v) => set({ distanceM: v == null ? null : Math.round(v * 1000) })}
          />
          <GoalTimeField ev={ev} />
          <AutoText label="Goal" value={ev.goal ?? ''} placeholder="Sub 1:30, even splits" onSave={(v) => patch.mutateAsync({ id: ev.id, patch: { goal: v || null } })} />
          <AutoText label="Location" value={ev.location ?? ''} placeholder="Where" onSave={(v) => patch.mutateAsync({ id: ev.id, patch: { location: v || null } })} />
          <AutoText label="Website" value={ev.url ?? ''} placeholder="https://" onSave={(v) => patch.mutateAsync({ id: ev.id, patch: { url: v || null } })} />
        </div>
      </Section>

      <NotesCard ev={ev} field="description" label="About the event" placeholder="Course, start waves, logistics, cut-offs…" />

      {!past && <TaperWeeks ev={ev} today={today} />}

      <NotesCard ev={ev} field="note" label={past ? 'Race report' : 'Plan & notes'} placeholder={past ? 'How it went, splits, what to change…' : 'Pacing plan, fuelling, kit list…'} />
    </Page>
  );
}

/** The goal: the structured time large with its target pace, the free-text goal under it. */
function GoalBlock({ ev, detail }: { ev: Event; detail?: EventDetail }) {
  const units = useUnits();
  if (!ev.goalTimeSec && !ev.goal) return null;
  const speed = detail?.goalSpeedMps ?? (ev.distanceM && ev.goalTimeSec ? ev.distanceM / ev.goalTimeSec : null);
  const pace = speed ? speedOrPaceParts(speed, ev.sport ?? 'run', units) : null;
  return (
    <div className="flex flex-col gap-0.5">
      <span className="text-label text-fg-3">Goal</span>
      {ev.goalTimeSec ? (
        <span className="flex flex-wrap items-baseline gap-x-3">
          <span className="text-stat-md text-fg-1 num">{formatDuration(ev.goalTimeSec, 'hms')}</span>
          {pace && (
            <span className="text-body text-fg-2 num">
              {pace.value} {pace.unit} target
            </span>
          )}
        </span>
      ) : null}
      {ev.goal && <span className={cn(ev.goalTimeSec ? 'text-body text-fg-2' : 'text-title-2 text-fg-1')}>{ev.goal}</span>}
    </div>
  );
}

function GoalTimeField({ ev }: { ev: Event }) {
  const { patch } = useEventMutations();
  const [v, setV] = useState(ev.goalTimeSec ? formatDuration(ev.goalTimeSec, 'hms') : '');
  const [bad, setBad] = useState(false);
  const commit = () => {
    const t = v.trim();
    if (!t) {
      setBad(false);
      if (ev.goalTimeSec) patch.mutate({ id: ev.id, patch: { goalTimeSec: null } });
      return;
    }
    const sec = parseRaceTime(t, ev.distanceM);
    setBad(sec == null);
    if (sec == null) return;
    setV(formatDuration(sec, 'hms'));
    if (sec !== ev.goalTimeSec) patch.mutate({ id: ev.id, patch: { goalTimeSec: sec } });
  };
  return (
    <label className="flex flex-col gap-1.5">
      <span className="flex h-4 items-center justify-between text-label text-fg-2">
        Goal time
        {bad && <span className="text-fg-1">Use h:mm:ss</span>}
      </span>
      <Input value={v} onChange={(e) => setV(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && commit()} placeholder="e.g. 1:29:00" aria-invalid={bad || undefined} className="num" />
    </label>
  );
}

function AutoText({ label, value, placeholder, onSave }: { label: string; value: string; placeholder?: string; onSave: (v: string) => Promise<unknown> }) {
  const [v, setV] = useState(value);
  const status = useChangeAutosave(v, (x) => onSave(x.trim()), 700);
  return (
    <label className="flex flex-col gap-1.5">
      {/* fixed-height label row so the save indicator doesn't push this field below its neighbour */}
      <span className="flex h-4 items-center justify-between text-label text-fg-2">
        {label}
        <SaveIndicator status={status} />
      </span>
      <Input value={v} onChange={(e) => setV(e.target.value)} placeholder={placeholder} />
    </label>
  );
}

function NotesCard({ ev, field, label, placeholder }: { ev: Event; field: 'note' | 'description'; label: string; placeholder: string }) {
  const { patch } = useEventMutations();
  const [v, setV] = useState(ev[field] ?? '');
  const status = useChangeAutosave(v, (x) => patch.mutateAsync({ id: ev.id, patch: { [field]: x.trim() ? x : null } }), 800);
  return (
    <Section title={label} actions={<SaveIndicator status={status} />}>
      <MarkdownNote value={v} label={label}>
        {() => <Textarea aria-label={label} value={v} onChange={(e) => setV(e.target.value)} minRows={field === 'note' ? 5 : 3} maxRows={30} placeholder={placeholder} autoFocus={!!v} />}
      </MarkdownNote>
    </Section>
  );
}

function RaceDayProjection({ ev, today }: { ev: Event; today?: LocalDate }) {
  const past = today ? ev.date < today : false;
  const q = useFitnessTrend(today ? (past ? addDays(ev.date, -1) : today) : undefined, today ? (past ? ev.date : ev.date) : undefined);
  const d = q.data?.days.find((x) => x.date === ev.date);
  const now = q.data?.days.find((x) => x.date === today);
  return (
    <section className="flex flex-col gap-4" aria-label={past ? 'On race day' : 'Projected for race day'}>
      <div className="flex flex-col gap-0.5">
        <h2 className="text-title-3 text-fg-1">{past ? 'On race day' : 'Race day, if you train as planned'}</h2>
      </div>
      {q.isPending ? (
        <Skeleton className="h-20 w-full" />
      ) : !d ? (
        <p className="text-body text-fg-3">Projection starts 8 weeks out. Keep planning — the numbers appear as race day nears.</p>
      ) : (
        <>
          <div className="grid grid-cols-3 gap-6">
            <Proj label="Form" value={d.form} delta={now && !past ? d.form - now.form : null} signed />
            <Proj label="Fitness" value={d.fitness} delta={now && !past ? d.fitness - now.fitness : null} />
            <Proj label="Fatigue" value={d.fatigue} delta={now && !past ? d.fatigue - now.fatigue : null} />
          </div>
          <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-body-sm text-fg-2">
            <FormZoneLabel zone={d.formZone} />
            <span className="text-fg-3">
              {d.formZone === 'fresh' ? 'Right where you want to be.' : d.formZone === 'productive' || d.formZone === 'overreaching' ? 'Still carrying fatigue — a deeper taper would freshen you up.' : d.formZone === 'transition' ? 'Very fresh — maybe too much rest.' : 'Balanced.'}
            </span>
          </p>
        </>
      )}
    </section>
  );
}

function Proj({ label, value, delta, signed }: { label: string; value: number; delta: number | null; signed?: boolean }) {
  return (
    <div className="flex flex-col gap-0.5">
      <span className="text-label text-fg-3">{label}</span>
      <span className="text-stat-md text-fg-1 num">{signed ? formatSigned(Math.round(value)) : Math.round(value)}</span>
      {delta != null && <span className="text-body-sm text-fg-3 num">{formatSigned(Math.round(delta))} from today</span>}
    </div>
  );
}

function TaperWeeks({ ev, today }: { ev: Event; today?: LocalDate }) {
  const q = useWeeklyTrend(4, ev.date);
  const weeks = q.data ?? [];
  const max = Math.max(1, ...weeks.map((w) => Math.max(w.plannedLoad, w.doneLoad, w.targetLoad ?? 0)));
  return (
    <Section title="Into race day" description="The last four weeks: load done against plan.">
      <div className="flex flex-col">
        {q.isPending
          ? Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="my-2 h-10" />)
          : weeks.map((w, i) => {
              const raceWeek = w.startDate <= ev.date && ev.date <= w.endDate;
              const cur = today ? w.startDate <= today && today <= w.endDate : false;
              return (
                <Link
                  key={w.isoWeek}
                  {...links.calendarWeek(w.isoWeek)}
                  aria-label={`W${Number(w.isoWeek.slice(6))}: ${formatLoad(w.doneLoad)} done of ${formatLoad(w.plannedLoad)} planned load`}
                  className={cn('-mx-3 grid min-h-11 grid-cols-[96px_minmax(0,1fr)_auto] items-center gap-4 rounded-md px-3 py-2.5 outline-none transition-colors duration-(--dur-fast) hover:bg-surface-2 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus sm:grid-cols-[140px_minmax(0,1fr)_auto]', i > 0 && 'border-t border-line-1')}
                >
                  <span className="flex flex-col">
                    <span className={cn('text-body font-medium', cur ? 'text-accent-ink' : 'text-fg-1')}>
                      W{Number(w.isoWeek.slice(6))}
                      {raceWeek && <span className="font-normal text-fg-3"> · race week</span>}
                    </span>
                    <span className="text-body-sm text-fg-3">{formatWeekRange(w.startDate)}</span>
                  </span>
                  <span className="relative h-1 rounded-full bg-surface-3" aria-hidden>
                    <span className="absolute inset-y-0 left-0 rounded-full bg-gray-7 light:bg-gray-6" style={{ width: `${(w.plannedLoad / max) * 100}%` }} />
                    <motion.span className="absolute inset-y-0 left-0 w-full origin-left rounded-full bg-fg-2" initial={{ scaleX: 0 }} animate={{ scaleX: w.doneLoad / max }} transition={{ ...spring.smooth, delay: i * 0.04 }} />
                    {w.targetLoad != null && <span className="absolute -inset-y-1 w-px bg-fg-3" style={{ left: `${(w.targetLoad / max) * 100}%` }} />}
                  </span>
                  <span className="flex items-baseline gap-3 text-body-sm text-fg-3 num">
                    <span className="max-sm:hidden">{hm(w.doneSec || w.plannedSec)} h</span>
                    <span className="w-28 text-right">
                      {w.doneLoad > 0 ? (
                        <>
                          <span className="text-fg-1">{formatLoad(w.doneLoad)}</span> of {formatLoad(w.plannedLoad)}
                        </>
                      ) : (
                        <>
                          <span className="text-fg-1">{formatLoad(w.plannedLoad)}</span> planned
                        </>
                      )}
                    </span>
                  </span>
                </Link>
              );
            })}
      </div>
    </Section>
  );
}

/** Actual vs goal: the finish time (official, else the linked activity's), the delta and the pace. */
function ResultSummary({ ev, detail }: { ev: Event; detail?: EventDetail }) {
  const units = useUnits();
  const t = detail?.resultTimeSec ?? ev.resultTimeSec ?? null;
  if (t == null) return null;
  const delta = detail?.goalDeltaSec ?? (ev.goalTimeSec ? Math.round(t - ev.goalTimeSec) : null);
  const pace = ev.distanceM ? speedOrPaceParts(ev.distanceM / t, ev.sport ?? 'run', units) : null;
  return (
    <div className="mb-6 grid grid-cols-2 gap-6 sm:grid-cols-4">
      <div className="flex flex-col gap-0.5">
        <span className="text-label text-fg-3">{ev.resultTimeSec ? 'Official time' : 'Time'}</span>
        <span className="text-stat-md text-fg-1 num">{formatDuration(t, 'hms')}</span>
      </div>
      {ev.goalTimeSec && (
        <div className="flex flex-col gap-0.5">
          <span className="text-label text-fg-3">Goal</span>
          <span className="text-stat-md text-fg-2 num">{formatDuration(ev.goalTimeSec, 'hms')}</span>
        </div>
      )}
      {delta != null && (
        <div className="flex flex-col gap-0.5">
          <span className="text-label text-fg-3">{delta <= 0 ? 'Under goal' : 'Over goal'}</span>
          <span className={cn('text-stat-md num', delta <= 0 ? 'text-accent-ink' : 'text-fg-1')}>
            {delta === 0 ? '0:00' : `${delta < 0 ? '−' : '+'}${formatDuration(Math.abs(delta), 'hms')}`}
          </span>
        </div>
      )}
      {pace && (
        <div className="flex flex-col gap-0.5">
          <span className="text-label text-fg-3">Average</span>
          <span className="text-stat-md text-fg-1 num">
            {pace.value} <span className="text-body text-fg-3">{pace.unit}</span>
          </span>
        </div>
      )}
    </div>
  );
}

function OfficialTimeField({ ev }: { ev: Event }) {
  const { patch } = useEventMutations();
  const [v, setV] = useState(ev.resultTimeSec ? formatDuration(ev.resultTimeSec, 'hms') : '');
  const commit = () => {
    const t = v.trim();
    const sec = t ? parseRaceTime(t, ev.distanceM) : null;
    if (t && sec == null) return;
    if (sec != null) setV(formatDuration(sec, 'hms'));
    if ((sec ?? undefined) !== ev.resultTimeSec) patch.mutate({ id: ev.id, patch: { resultTimeSec: sec } });
  };
  return (
    <label className="mt-4 flex max-w-60 flex-col gap-1.5">
      <span className="text-label text-fg-2">Official time</span>
      <Input value={v} onChange={(e) => setV(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && commit()} placeholder="From the results page" className="num" />
    </label>
  );
}

function Result({ ev, detail }: { ev: Event; detail?: EventDetail }) {
  const { patch } = useEventMutations();
  const cal = useCalendar(ev.date, ev.date);
  const acts = cal.data?.activities.filter((a) => a.localDate === ev.date) ?? [];
  const linked = acts.find((a) => a.id === ev.resultActivityId);
  return (
    <>
      <Section title="Result" description={linked ? undefined : 'Pick the activity that was the race.'}>
        <ResultSummary ev={ev} detail={detail} />
        {cal.isPending ? (
          <Skeleton className="h-24 rounded-lg" />
        ) : acts.length === 0 ? (
          <p className="text-body text-fg-3">No activities on {formatDateLong(ev.date)}. Sync or upload the race, then link it here.</p>
        ) : (
          <div className="flex flex-col gap-2" role="radiogroup" aria-label="Result activity">
            {acts.map((a) => {
              const on = a.id === ev.resultActivityId;
              return (
                <div key={a.id} className={cn('flex flex-col gap-3 rounded-lg p-4 transition-colors duration-(--dur-fast) sm:flex-row sm:items-center', on ? 'bg-surface-2' : 'bg-surface-1')}>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={on}
                    onClick={() => patch.mutate({ id: ev.id, patch: { resultActivityId: on ? null : a.id } })}
                    className="flex min-w-0 flex-1 items-center gap-3 rounded-sm text-left outline-none focus-visible:outline-2 focus-visible:outline-focus"
                  >
                    <span className={cn('grid size-9 shrink-0 place-items-center rounded-full', on ? 'bg-surface-active text-fg-1' : 'bg-surface-2 text-fg-3')}>
                      {on ? <Trophy className="size-4" /> : <SportGlyph sport={a.sport} size={16} />}
                    </span>
                    <span className="flex min-w-0 flex-col">
                      <span className="truncate text-body font-medium text-fg-1">{a.title}</span>
                      <span className="text-body-sm text-fg-3 num">
                        {formatDuration(a.durationSec, 'clock')} · {formatLoad(a.load)} load {on ? '· linked result' : '· tap to link'}
                      </span>
                    </span>
                  </button>
                  {on && <SessionStats durationSec={a.durationSec} distanceM={a.distanceM} load={a.load} sport={a.sport} />}
                  <Link {...links.activity(a.id)} className="text-label text-fg-2 underline decoration-line-3 underline-offset-4 hover:text-fg-1">
                    Analysis
                  </Link>
                </div>
              );
            })}
          </div>
        )}
        <OfficialTimeField ev={ev} />
      </Section>
    </>
  );
}
