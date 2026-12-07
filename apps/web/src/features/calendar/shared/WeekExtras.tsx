/**
 * The calendar week summary's extras:
 *   PhaseTag  — the training period this week belongs to ("Build · Wk 2/3", a dot in the phase colour);
 *               it opens PeriodEditor, which also marks a new period from this week (incl. a one-tap
 *               3 build + 1 recovery cycle).
 *   RampLine  — the change from last week as one short line of percentages (month view); its tooltip
 *               spells out last week → this week.
 *   WeekCompareBlock — the week view's "vs last week": time, distance, sessions and load as
 *               last week → this week with the absolute and percentage change (projected = done +
 *               still planned for the current and future weeks, so a planned week shows what it adds).
 *   WeekNotePreview — the week note (opening / review) as a two-line preview; the full note renders
 *               as Markdown in a popover.
 */
import { Link } from '@tanstack/react-router';
import { ArrowDown, ArrowUp, Pilcrow, Plus, Trash2, TriangleAlert } from 'lucide-react';
import { useState, type ReactElement } from 'react';
import { PHASE_TYPES, type Phase } from '@cadence/core/domain';
import { addDays, diffDays } from '@cadence/core/time';
import { cn } from '@/lib/cn';
import { formatPercent, formatWeekRange } from '@/lib/format';
import { markdownToText } from '@/lib/markdown';
import { useUnits } from '@/lib/units';
import { compareRowText, RAMP_CAUTION, weekCompare, weekCompareText, type CompareRow } from '@/lib/weekCompare';
import { links } from '@/shell/links';
import { Button, Input, Markdown, NumberField, Popover, Select, toast } from '@/ui';
import { PHASE_TYPE_LABEL, phaseColor, phaseWeekLabel } from '@/ui/domain/phase';
import { usePhaseMutations } from '../day/kit';
import type { WeekData } from './data';

export { RAMP_CAUTION };

/** The week's period, with its colour; a button that opens the period editor. */
export function PhaseTag({ week, open, onOpenChange, compact, className }: { week: WeekData; open: boolean; onOpenChange: (v: boolean) => void; compact?: boolean; className?: string }) {
  const ph = week.phase;
  const trigger: ReactElement = ph ? (
    <button
      type="button"
      onClick={(e) => e.stopPropagation()}
      title={`${ph.phase.label} · ${PHASE_TYPE_LABEL[ph.phase.type]}, week ${ph.index} of ${ph.count}`}
      className={cn('inline-flex min-w-0 items-center gap-1.5 rounded-sm text-label text-fg-2 outline-none transition-colors hover:text-fg-1 focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-focus', className)}
    >
      <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: phaseColor(ph.phase.type) }} aria-hidden />
      <span className="truncate num">
        {phaseWeekLabel(ph.phase.type, ph.index, ph.count)}
        {!compact && ph.phase.label !== PHASE_TYPE_LABEL[ph.phase.type] && <span className="text-fg-3"> · {ph.phase.label}</span>}
      </span>
    </button>
  ) : (
    <button
      type="button"
      onClick={(e) => e.stopPropagation()}
      className={cn('inline-flex items-center gap-1 rounded-sm text-label text-fg-4 outline-none transition-colors hover:text-fg-1 focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-focus', className)}
    >
      <Plus className="size-3" aria-hidden /> Period
    </button>
  );
  return (
    <Popover trigger={trigger} open={open} onOpenChange={onOpenChange} title={ph ? 'Training period' : 'Mark a training period'} showTitle className="!max-w-[min(22rem,var(--available-width))] p-3">
      {(close) => <PeriodEditor week={week} onDone={close} />}
    </Popover>
  );
}

function PeriodEditor({ week, onDone }: { week: WeekData; onDone: () => void }) {
  const { create, patch, remove } = usePhaseMutations();
  const ph = week.phase?.phase;
  const [type, setType] = useState<Phase['type']>(ph?.type ?? 'build');
  const [label, setLabel] = useState(ph?.label ?? '');
  const [weeks, setWeeks] = useState<number | null>(ph ? Math.round((diffDays(ph.startDate, ph.endDate) + 1) / 7) : 3);
  const start = ph?.startDate ?? week.start;
  const n = Math.max(1, Math.min(52, weeks ?? 1));
  const end = addDays(start, n * 7 - 1);
  const err = (e: unknown) => toast.error("Couldn't save the period", { description: e instanceof Error ? e.message : undefined });

  const save = () => {
    const input = { type, label: label.trim() || PHASE_TYPE_LABEL[type], startDate: start, endDate: end };
    if (ph) patch.mutate({ id: ph.id, patch: input }, { onSuccess: () => (toast.success('Period saved'), onDone()), onError: err });
    else create.mutate(input, { onSuccess: () => (toast.success(`Marked ${n} week${n === 1 ? '' : 's'}: ${input.label}`), onDone()), onError: err });
  };
  /** The classic cycle: three building weeks, then an easier one. */
  const cycle = async () => {
    const name = label.trim() || 'Block';
    try {
      await create.mutateAsync({ type: 'build', label: `${name} · build`, startDate: week.start, endDate: addDays(week.start, 20) });
      await create.mutateAsync({ type: 'recovery', label: `${name} · recovery`, startDate: addDays(week.start, 21), endDate: addDays(week.start, 27) });
      toast.success(`4-week cycle from ${formatWeekRange(week.start)}: 3 build + 1 recovery`);
      onDone();
    } catch (e) {
      err(e);
    }
  };

  return (
    <form
      onClick={(e) => e.stopPropagation()}
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
      className="flex flex-col gap-3"
    >
      <div className="grid grid-cols-[1fr_7.5rem] gap-2">
        <Select label="Type" value={type} onValueChange={setType} options={PHASE_TYPES.map((t) => ({ value: t, label: PHASE_TYPE_LABEL[t] }))} />
        <NumberField label="Weeks" value={weeks} min={1} max={52} step={1} onValueChange={setWeeks} />
      </div>
      <label className="flex flex-col gap-1.5">
        <span className="text-label text-fg-2">Label</span>
        <Input value={label} onChange={(e) => setLabel(e.target.value)} placeholder={PHASE_TYPE_LABEL[type]} />
      </label>
      <p className="text-label text-fg-3 num">
        {formatWeekRange(start)} → {formatWeekRange(addDays(end, -6))}
      </p>
      <div className="flex items-center justify-between gap-2">
        {ph ? (
          <Button
            size="sm"
            variant="ghost"
            icon={<Trash2 />}
            onClick={() =>
              remove.mutate(ph.id, {
                onSuccess: (gone) => {
                  onDone();
                  const { id: _id, ...rest } = gone;
                  toast.undo(<>Removed <b>{gone.label}</b></>, () => create.mutate(rest));
                },
              })
            }
          >
            Remove
          </Button>
        ) : (
          <Button size="sm" variant="ghost" onClick={() => void cycle()} loading={create.isPending} title="3 build weeks and a recovery week, starting this week">
            4-week cycle
          </Button>
        )}
        <Button size="sm" type="submit" variant="primary" loading={create.isPending || patch.isPending}>
          {ph ? 'Save' : 'Mark period'}
        </Button>
      </div>
      <Link {...links.season()} onClick={onDone} className="text-label text-fg-3 underline decoration-line-3 underline-offset-4 hover:text-fg-1">
        All periods on the season page
      </Link>
    </form>
  );
}

/** "+12% load · +8% time · +10% km" vs last week (projected for the current / future weeks). */
export function RampLine({ week, short, className }: { week: WeekData; short?: boolean; className?: string }) {
  const units = useUnits();
  const s = week.summary;
  if (!s) return null;
  const parts: Array<{ k: string; v: number }> = [];
  if (s.rampLoad != null && Number.isFinite(s.rampLoad)) parts.push({ k: 'load', v: s.rampLoad });
  if (!short && s.rampSec != null && Number.isFinite(s.rampSec)) parts.push({ k: 'time', v: s.rampSec });
  if (s.rampDistanceM != null && Number.isFinite(s.rampDistanceM) && (s.projectedDistanceM ?? 0) > 0) parts.push({ k: short ? 'km' : 'distance', v: s.rampDistanceM });
  if (!parts.length) return null;
  const caution = (s.rampLoad ?? 0) > RAMP_CAUTION;
  const cmp = weekCompare(s, units);
  const label = `vs last week${s.isProjected ? ' (planned)' : ''}: ${cmp ? weekCompareText(cmp) : parts.map((p) => `${p.k} ${formatPercent(p.v, { signed: true })}`).join(', ')}`;
  return (
    <span className={cn('flex min-w-0 items-center gap-1 text-label whitespace-nowrap num', caution ? 'text-fg-1' : 'text-fg-3', className)} title={label + (caution ? ' — a big jump' : '')} aria-label={label}>
      {caution && <TriangleAlert className="size-3 shrink-0 text-warn" aria-hidden />}
      <span className="truncate">
        {parts.map((p, i) => (
          <span key={p.k}>
            {i > 0 && <span className="text-fg-4"> · </span>}
            <span className={cn(p.v > 0.005 ? 'text-fg-2' : 'text-fg-3', p.k === 'load' && caution && 'font-medium text-fg-1')}>{formatPercent(p.v, { signed: true })}</span> {p.k}
          </span>
        ))}
      </span>
    </span>
  );
}

function DeltaText({ r, className }: { r: CompareRow; className?: string }) {
  const Arrow = r.direction === 'up' ? ArrowUp : r.direction === 'down' ? ArrowDown : null;
  return (
    <span className={cn('inline-flex min-w-0 items-center gap-1 whitespace-nowrap num', r.steep ? 'font-medium text-fg-1' : 'text-fg-3', className)} title={r.steep ? 'A big jump: more than 15 % on last week' : undefined}>
      {Arrow && <Arrow className={cn('size-3 shrink-0', r.steep ? 'text-warn' : 'text-fg-4')} aria-hidden />}
      <span>{r.delta}</span>
      {r.pct != null && r.key !== 'sessions' && (
        <>
          <span className="text-fg-4">·</span>
          <span>{formatPercent(r.pct, { signed: true })}</span>
        </>
      )}
      {r.note && (
        <>
          <span className="text-fg-4">·</span>
          <span className="text-fg-3">{r.note}</span>
        </>
      )}
    </span>
  );
}

/**
 * "vs last week" — time, distance, sessions and load as last week → this week, with the change
 * (absolute and %). Rises above 15 % are marked (warn arrow, stronger text). `grid`: four compact
 * stats (2×2 on narrow screens); `list`: one row each (hover card).
 */
export function WeekCompareBlock({ summary, previous, layout = 'grid', className }: { summary: WeekData['summary']; previous?: WeekData['summary']; layout?: 'grid' | 'list'; className?: string }) {
  const units = useUnits();
  if (!summary) return null;
  const cmp = weekCompare(summary, units, previous);
  if (!cmp) return null;
  const heading = (
    <span className="text-label text-fg-3">
      vs last week
      {cmp.includesPlanned && <span className="text-fg-4"> · incl. {cmp.remaining > 0 ? `${cmp.remaining} still planned` : 'the plan'}</span>}
    </span>
  );
  if (layout === 'list')
    return (
      <div className={cn('flex flex-col gap-1 text-body-sm', className)} aria-label={`vs last week: ${weekCompareText(cmp)}`}>
        {heading}
        {cmp.rows.map((r) => (
          <div key={r.key} className="flex flex-wrap items-baseline justify-between gap-x-3" title={compareRowText(r)}>
            <span className="text-fg-3">{r.label}</span>
            <span className="flex flex-wrap items-baseline justify-end gap-x-2 text-right num">
              <span>
                <span className="text-fg-3">{r.from}</span> <span className="text-fg-4">→</span> <span className="text-fg-1">{r.to}</span>
              </span>
              <DeltaText r={r} className="text-label" />
            </span>
          </div>
        ))}
      </div>
    );
  return (
    <section className={cn('flex min-w-0 flex-col gap-2', className)} aria-label={`vs last week: ${weekCompareText(cmp)}`}>
      {heading}
      <dl className="grid min-w-0 grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-4">
        {cmp.rows.map((r) => (
          <div key={r.key} className="flex min-w-0 flex-col gap-0.5" title={compareRowText(r)}>
            <dt className="text-label text-fg-3">{r.label}</dt>
            <dd className="flex min-w-0 flex-col gap-0.5">
              <span className="truncate text-body-sm num">
                <span className="text-fg-3">{r.from}</span> <span className="text-fg-4">→</span> <span className="font-medium text-fg-1">{r.to}</span>
              </span>
              <DeltaText r={r} className="text-label" />
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

/** Two-line preview of the week note; the whole note (Markdown) in a popover. */
export function WeekNotePreview({ week, lines = 2, className }: { week: WeekData; lines?: 1 | 2 | 3; className?: string }) {
  const note = week.note;
  if (!note) return null;
  const text = markdownToText(note.body);
  return (
    <Popover
      trigger={
        <button
          type="button"
          onClick={(e) => e.stopPropagation()}
          className={cn('flex min-w-0 items-start gap-1.5 rounded-sm text-left text-label text-fg-3 outline-none transition-colors hover:text-fg-1 focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-focus', className)}
          aria-label={`Week note: ${text.slice(0, 120)}`}
        >
          <Pilcrow className="mt-0.5 size-3 shrink-0" aria-hidden />
          <span className={cn(lines === 1 ? 'line-clamp-1' : lines === 2 ? 'line-clamp-2' : 'line-clamp-3')}>{text}</span>
        </button>
      }
      title="Week note"
      showTitle
      side="bottom"
      align="end"
      className="!max-w-[min(34rem,var(--available-width))] max-h-[min(70vh,var(--available-height))] p-4"
    >
      <div onClick={(e) => e.stopPropagation()} className="flex flex-col gap-3">
        <Markdown source={note.body} size="sm" />
        <Link {...links.week(week.isoWeek)} className="self-start text-label text-fg-3 underline decoration-line-3 underline-offset-4 hover:text-fg-1">
          Edit on the weekly review
        </Link>
      </div>
    </Popover>
  );
}

/** Left-edge colour band for a week in a period (consecutive weeks line up into one band). */
export function phaseBandStyle(week: WeekData): React.CSSProperties | undefined {
  return week.phase ? { boxShadow: `inset 3px 0 0 ${phaseColor(week.phase.phase.type)}` } : undefined;
}

/** The week note rendered in place (week view header): collapsed to a few lines, "Show all" expands it. */
export function WeekNoteInline({ week, className }: { week: WeekData; className?: string }) {
  const [open, setOpen] = useState(false);
  const note = week.note;
  if (!note) return null;
  const long = note.body.split('\n').length > 6 || note.body.length > 420;
  return (
    <div className={cn('flex min-w-0 flex-col gap-1.5', className)}>
      <div className={cn('relative min-w-0 max-w-[80ch]', long && !open && 'max-h-28 overflow-hidden [mask-image:linear-gradient(to_bottom,black_60%,transparent)]')}>
        <Markdown source={note.body} size="sm" />
      </div>
      <span className="flex items-center gap-3 text-label">
        {long && (
          <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="rounded-sm text-fg-2 hover:text-fg-1">
            {open ? 'Show less' : 'Show all'}
          </button>
        )}
        <Link {...links.week(week.isoWeek)} className="text-fg-3 underline decoration-line-3 underline-offset-4 hover:text-fg-1">
          Edit
        </Link>
      </span>
    </div>
  );
}
