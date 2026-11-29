/**
 * Settings → Gear: shoes, bikes and other kit with their mileage. One quiet list (active items, then a
 * collapsed "Retired" section); each row shows the total distance as its value, a thin bar towards the
 * retire-at distance and one context line. Tapping a row opens its editor in place (no modal), where
 * the item can be renamed, given default sports, retired, back-filled onto past activities or deleted
 * (immediately, with undo).
 */
import { SPORTS, SPORT_META, type GearInput, type GearKind, type GearPatch, type GearSummary, type Sport } from '@cadence/core/domain';
import { ArchiveRestore, Archive, History, Plus, Trash2 } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useState, type ReactNode } from 'react';
import { cn } from '@/lib/cn';
import { distanceParts, formatDateMedium, formatDuration, formatNumber, formatRelativeDay } from '@/lib/format';
import { useBackfillGear, useCreateGear, useDeleteGear, useGear, useRestoreGear, useUpdateGear } from '@/lib/queries/gear';
import { distanceUnit, useUnits, type UnitPrefs } from '@/lib/units';
import { spring, tween } from '@/motion/tokens';
import { Button } from '@/ui/Button';
import { Chip } from '@/ui/Chip';
import { DatePicker } from '@/ui/DatePicker';
import { EmptyState } from '@/ui/EmptyState';
import { Field, Input, Textarea } from '@/ui/Field';
import { Meter } from '@/ui/Meter';
import { NumberField } from '@/ui/NumberField';
import { Section } from '@/ui/Section';
import { Segmented } from '@/ui/Segmented';
import { Skeleton } from '@/ui/Skeleton';
import { GEAR_KIND_LABEL, GearDueMark, GearGlyph, SportGlyph } from '@/ui/domain';
import { toast } from '@/ui/toast';
import { InlineError, useApiToday } from './common';

/** Typical retirement distance suggested for new shoes (running shoes last ~600–800 km). */
const SHOE_RETIRE_M = 700_000;
const KINDS: GearKind[] = ['shoes', 'bike', 'other'];

const distance = (m: number, units: UnitPrefs) => distanceParts(m, 'run', units);
const sportsLabel = (sports: Sport[]) =>
  sports.length === 0 ? '' : sports.length > 3 ? `${sports.length} sports` : sports.map((s) => SPORT_META[s].label.toLowerCase() + 's').join(', ');

export function SettingsGearPage() {
  const q = useGear();
  const [editing, setEditing] = useState<string | null>(null);
  const all = q.data ?? [];
  // items due for retirement lead the list (the row itself carries the warning; no separate banner)
  const active = all.filter((g) => !g.retired).sort((a, b) => Number(b.wear === 'due') - Number(a.wear === 'due'));
  const retired = all.filter((g) => g.retired);

  return (
    <>
      <Section
        title="Gear"
        description="Shoes, bikes and other kit. Each item adds up the activities it was used for; new activities get the default gear of their sport."
        actions={
          editing !== 'new' && (
            <Button size="sm" icon={<Plus />} onClick={() => setEditing('new')}>
              Add gear
            </Button>
          )
        }
      >
        {q.isPending ? (
          <div className="flex flex-col gap-6" aria-hidden>
            {[0, 1, 2].map((i) => (
              <div key={i} className="flex gap-3">
                <Skeleton className="size-8" radius="md" />
                <div className="flex flex-1 flex-col gap-2">
                  <Skeleton className="h-5 w-2/3" radius="sm" />
                  <Skeleton className="h-1 w-full" radius="sm" />
                  <Skeleton className="h-4 w-1/2" radius="sm" />
                </div>
              </div>
            ))}
          </div>
        ) : q.isError ? (
          <InlineError action={<Button size="sm" variant="ghost" onClick={() => void q.refetch()}>Retry</Button>}>Couldn't load your gear.</InlineError>
        ) : (
          <div className="flex flex-col gap-2">
            <AnimatePresence initial={false}>
              {editing === 'new' && (
                <Expand key="new">
                  <GearEditor onDone={() => setEditing(null)} />
                </Expand>
              )}
            </AnimatePresence>
            {active.length === 0 && editing !== 'new' ? (
              <EmptyState size="sm" icon={<GearGlyph kind="shoes" />} title="No gear yet" action={<Button icon={<Plus />} onClick={() => setEditing('new')}>Add shoes or a bike</Button>}>
                Track how far your shoes have gone and when they are due, and how much your bike has done.
              </EmptyState>
            ) : (
              <GearList items={active} editing={editing} setEditing={setEditing} />
            )}
          </div>
        )}
      </Section>

      {retired.length > 0 && (
        <Section title="Retired" id="gear-retired" collapsible={{ key: 'settings.gear.retired', phone: false, desktop: false }} collapsedHint={`${retired.length}`}>
          <GearList items={retired} editing={editing} setEditing={setEditing} />
        </Section>
      )}
    </>
  );
}

function Expand({ children }: { children: ReactNode }) {
  return (
    <motion.div
      initial={{ opacity: 0, height: 0 }}
      animate={{ opacity: 1, height: 'auto' }}
      exit={{ opacity: 0, height: 0, transition: tween('fast', 'in') }}
      transition={spring.smooth}
      className="overflow-hidden"
    >
      <div className="pb-4">{children}</div>
    </motion.div>
  );
}

function GearList({ items, editing, setEditing }: { items: GearSummary[]; editing: string | null; setEditing: (id: string | null) => void }) {
  return (
    <ul className="flex flex-col">
      {items.map((g) => (
        <motion.li key={g.id} layout="position" transition={spring.smooth} className="border-b border-line-1 last:border-b-0">
          <AnimatePresence initial={false} mode="popLayout">
            {editing === g.id ? (
              <Expand key="edit">
                <div className="pt-4">
                  <GearEditor gear={g} onDone={() => setEditing(null)} />
                </div>
              </Expand>
            ) : (
              <motion.div key="row" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={tween('fast')}>
                <GearRow g={g} onEdit={() => setEditing(g.id)} />
              </motion.div>
            )}
          </AnimatePresence>
        </motion.li>
      ))}
    </ul>
  );
}

function GearRow({ g, onEdit }: { g: GearSummary; onEdit: () => void }) {
  const units = useUnits();
  const today = useApiToday();
  const d = distance(g.totals.distanceM, units);
  const limit = g.retireAtM ? distance(g.retireAtM, units) : undefined;
  const sub = [[g.brand, g.model].filter(Boolean).join(' '), g.retired ? (g.retiredOn ? `Retired ${formatDateMedium(g.retiredOn, true)}` : 'Retired') : g.defaultSports.length ? `Default for ${sportsLabel(g.defaultSports)}` : '']
    .filter(Boolean)
    .join(' · ');
  const context = [
    g.totals.activityCount ? `${formatNumber(g.totals.activityCount)} ${g.totals.activityCount === 1 ? 'activity' : 'activities'}` : 'Not used yet',
    g.totals.movingSec ? formatDuration(g.totals.movingSec, 'short') : '',
    g.totals.lastUsed && today ? `last ${formatRelativeDay(g.totals.lastUsed, today).toLowerCase()}` : '',
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <button
      type="button"
      onClick={onEdit}
      aria-label={`Edit ${g.name}`}
      className="group -mx-3 flex w-[calc(100%+1.5rem)] flex-col gap-2.5 rounded-lg px-3 py-4 text-left transition-colors duration-(--dur-fast) hover:bg-surface-1 focus-visible:outline-2 focus-visible:outline-focus"
    >
      <span className="flex w-full items-start gap-3">
        <span className={cn('flex size-8 shrink-0 items-center justify-center rounded-md bg-surface-2', g.retired ? 'text-fg-4' : 'text-fg-2')}>
          <GearGlyph kind={g.kind} />
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex items-baseline justify-between gap-3">
            <span className={cn('truncate text-body font-medium', g.retired ? 'text-fg-2' : 'text-fg-1')}>{g.name}</span>
            <span className="shrink-0 text-stat-sm text-fg-1">
              {d.value}
              <span className="text-body-sm text-fg-3">{' '}{d.unit}</span>
            </span>
          </span>
          <span className="flex items-baseline justify-between gap-3 text-body-sm text-fg-3">
            <span className="truncate">{sub || GEAR_KIND_LABEL[g.kind].one}</span>
            {limit && !g.retired && (
              <span className="shrink-0">
                of {limit.value}
                {' '}
                {limit.unit}
              </span>
            )}
          </span>
        </span>
      </span>
      <span className="flex w-full flex-col gap-2 pl-11">
        {g.retireAtM && !g.retired && <Meter value={g.totals.distanceM} max={g.retireAtM} target={g.totals.distanceM > g.retireAtM ? g.retireAtM : undefined} size="sm" aria-label={`${g.name}: ${d.value} of ${limit!.value} ${limit!.unit}`} />}
        {g.wear === 'due' && (
          <span className="flex items-center gap-1.5 text-body-sm font-medium text-fg-1">
            <GearDueMark />
            Due for retirement
          </span>
        )}
        <span className="text-body-sm text-fg-3">
          {g.wear === 'soon' && limit ? `${distance(g.retireAtM! - g.totals.distanceM, units).value} ${limit.unit} to go · ` : ''}
          {context}
        </span>
      </span>
    </button>
  );
}

// ───────────────────────────── editor ─────────────────────────────

interface Draft {
  name: string;
  kind: GearKind;
  brand: string;
  model: string;
  defaultSports: Sport[];
  startDate: string | null;
  /** display units (km / mi) */
  startDistance: number | null;
  retireAt: number | null;
  notes: string;
}

const round1 = (x: number) => Math.round(x * 10) / 10;

function draftOf(g: GearSummary | undefined, units: UnitPrefs): Draft {
  const { mPer } = distanceUnit('run', units);
  return {
    name: g?.name ?? '',
    kind: g?.kind ?? 'shoes',
    brand: g?.brand ?? '',
    model: g?.model ?? '',
    defaultSports: g?.defaultSports ?? SUGGESTED.shoes,
    startDate: g?.startDate ?? null,
    startDistance: g ? (g.startDistanceM ? round1(g.startDistanceM / mPer) : null) : null,
    retireAt: g ? (g.retireAtM ? round1(g.retireAtM / mPer) : null) : Math.round(SHOE_RETIRE_M / mPer / 10) * 10,
    notes: g?.notes ?? '',
  };
}

/** Sports offered as defaults: the distance sports first (where gear wears), then the rest. */
const SPORT_CHOICES: Sport[] = [...SPORTS.filter((s) => SPORT_META[s].hasDistance), ...SPORTS.filter((s) => !SPORT_META[s].hasDistance)];
const SUGGESTED: Record<GearKind, Sport[]> = { shoes: ['run'], bike: ['bike'], other: [] };

function GearEditor({ gear, onDone }: { gear?: GearSummary; onDone: () => void }) {
  const units = useUnits();
  const today = useApiToday();
  const { mPer, unit } = distanceUnit('run', units);
  const [d, setD] = useState<Draft>(() => draftOf(gear, units));
  const [error, setError] = useState<string | null>(null);
  const create = useCreateGear();
  const update = useUpdateGear();
  const del = useDeleteGear();
  const restore = useRestoreGear();
  const backfill = useBackfillGear();
  const set = (p: Partial<Draft>) => setD((x) => ({ ...x, ...p }));
  const isNew = !gear;
  const saving = create.isPending || update.isPending;

  const toggleSport = (s: Sport) => set({ defaultSports: d.defaultSports.includes(s) ? d.defaultSports.filter((x) => x !== s) : [...d.defaultSports, s] });

  const submit = async () => {
    const name = d.name.trim();
    if (!name) {
      setError('Give it a name, e.g. “Pegasus 41”.');
      return;
    }
    setError(null);
    const startDistanceM = d.startDistance ? Math.round(d.startDistance * mPer) : 0;
    const retireAtM = d.retireAt ? Math.round(d.retireAt * mPer) : undefined;
    try {
      if (isNew) {
        const input: GearInput = { name, kind: d.kind, defaultSports: d.defaultSports, startDistanceM };
        if (d.brand.trim()) input.brand = d.brand.trim();
        if (d.model.trim()) input.model = d.model.trim();
        if (d.startDate) input.startDate = d.startDate;
        if (retireAtM) input.retireAtM = retireAtM;
        if (d.notes.trim()) input.notes = d.notes.trim();
        const g = await create.mutateAsync(input);
        toast.success(<>Added <b>{g.name}</b></>);
      } else {
        const patch: GearPatch = {
          name,
          kind: d.kind,
          brand: d.brand.trim() || null,
          model: d.model.trim() || null,
          defaultSports: d.defaultSports,
          startDistanceM,
          startDate: d.startDate,
          retireAtM: retireAtM ?? null,
          notes: d.notes.trim() || null,
        };
        await update.mutateAsync({ id: gear.id, patch });
        toast.success(<>Saved <b>{name}</b></>);
      }
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save');
    }
  };

  const setRetired = async (retired: boolean) => {
    if (!gear) return;
    try {
      await update.mutateAsync({ id: gear.id, patch: { retired } });
      onDone();
      if (retired) toast.undo(<>Retired <b>{gear.name}</b></>, () => update.mutate({ id: gear.id, patch: { retired: false, defaultSports: gear.defaultSports } }));
      else toast.success(<><b>{gear.name}</b> is back in use</>);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not update');
    }
  };

  const remove = async () => {
    if (!gear) return;
    onDone();
    try {
      const res = await del.mutateAsync(gear.id);
      toast.undo(<>Deleted <b>{gear.name}</b></>, () => restore.mutate(res));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not delete');
    }
  };

  const runBackfill = async () => {
    if (!gear) return;
    try {
      const r = await backfill.mutateAsync({ id: gear.id });
      toast.success(r.linked ? <>Added <b>{gear.name}</b> to {r.linked} earlier {r.linked === 1 ? 'activity' : 'activities'}</> : 'No earlier activities without gear to add it to');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not update');
    }
  };

  const savedDefaults = gear?.defaultSports ?? [];
  const canBackfill = !!gear && savedDefaults.length > 0;

  return (
    <form
      aria-label={isNew ? 'New gear' : `Edit ${gear.name}`}
      className="flex flex-col gap-6 rounded-lg bg-surface-1 p-5 md:p-6"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
      onKeyDown={(e) => e.key === 'Escape' && onDone()}
    >
      <div className="flex flex-col gap-4">
        <h3 className="text-title-3 text-fg-1">{isNew ? 'New gear' : gear.name}</h3>
        <Segmented<GearKind>
          aria-label="Kind"
          value={d.kind}
          onValueChange={(kind) => {
            const next: Partial<Draft> = { kind };
            if (isNew && d.defaultSports.every((s) => SUGGESTED[d.kind].includes(s))) next.defaultSports = SUGGESTED[kind];
            if (isNew && kind !== 'shoes' && d.retireAt === draftOf(undefined, units).retireAt) next.retireAt = null;
            if (isNew && kind === 'shoes' && d.retireAt === null) next.retireAt = draftOf(undefined, units).retireAt;
            set(next);
          }}
          options={KINDS.map((k) => ({ value: k, label: GEAR_KIND_LABEL[k].one, icon: <GearGlyph kind={k} size={14} /> }))}
        />
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Name" className="sm:col-span-2" error={error ?? undefined}>
          <Input value={d.name} onChange={(e) => set({ name: e.currentTarget.value })} placeholder={d.kind === 'shoes' ? 'Pegasus 41' : d.kind === 'bike' ? 'Road bike' : 'Power pedals'} autoFocus={isNew} maxLength={80} />
        </Field>
        <Field label="Brand" aside={<span className="text-label text-fg-4">Optional</span>}>
          <Input value={d.brand} onChange={(e) => set({ brand: e.currentTarget.value })} maxLength={80} />
        </Field>
        <Field label="Model" aside={<span className="text-label text-fg-4">Optional</span>}>
          <Input value={d.model} onChange={(e) => set({ model: e.currentTarget.value })} maxLength={80} />
        </Field>
      </div>

      <fieldset className="flex flex-col gap-2">
        <legend className="mb-2 text-label text-fg-2">Default for</legend>
        <div className="flex flex-wrap gap-1.5">
          {SPORT_CHOICES.map((s) => (
            <Chip key={s} selected={d.defaultSports.includes(s)} onClick={() => toggleSport(s)} icon={<SportGlyph sport={s} size={14} neutral={!d.defaultSports.includes(s)} />}>
              {SPORT_META[s].label}
            </Chip>
          ))}
        </div>
        <p className="text-body-sm text-fg-3">
          New activities of these sports get it automatically.
          {d.kind !== 'other' && ` One ${d.kind === 'shoes' ? 'pair' : 'bike'} per sport: this takes over from the current default.`}
        </p>
      </fieldset>

      <div className="grid gap-4 sm:grid-cols-3">
        <DatePicker label="In use since" value={d.startDate} onValueChange={(v) => set({ startDate: v })} max={today} placeholder="Any date" />
        <NumberField label="Distance before" unit={unit} value={d.startDistance} min={0} step={10} scrub={false} onValueChange={(v) => set({ startDistance: v })} placeholder="0" />
        <NumberField
          label="Retire at"
          unit={unit}
          value={d.retireAt}
          min={0}
          step={50}
          scrub={false}
          onValueChange={(v) => set({ retireAt: v && v > 0 ? v : null })}
          placeholder="No limit"
          hint={d.kind === 'shoes' ? `Running shoes last about ${unit === 'mi' ? '370–500 mi' : '600–800 km'}.` : undefined}
        />
      </div>

      <Field label="Notes" aside={<span className="text-label text-fg-4">Optional</span>}>
        <Textarea value={d.notes} onChange={(e) => set({ notes: e.currentTarget.value })} minRows={2} maxLength={2000} />
      </Field>

      {canBackfill && (
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
          <p className="text-body-sm text-fg-3">
            Earlier {sportsLabel(savedDefaults)}{gear.startDate ? ` since ${formatDateMedium(gear.startDate, true)}` : ''} without {gear.kind === 'other' ? 'it' : `${gear.kind === 'shoes' ? 'shoes' : 'a bike'}`} can get it too.
          </p>
          <Button size="sm" variant="secondary" icon={<History />} loading={backfill.isPending} onClick={() => void runBackfill()} className="self-start sm:self-auto">
            Add to past activities
          </Button>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line-1 pt-5">
        <div className="flex flex-wrap items-center gap-2">
          {gear && (
            <>
              <Button size="sm" variant="secondary" icon={gear.retired ? <ArchiveRestore /> : <Archive />} onClick={() => void setRetired(!gear.retired)} disabled={saving}>
                {gear.retired ? 'Back in use' : 'Retire'}
              </Button>
              <Button size="sm" variant="ghost" icon={<Trash2 />} onClick={() => void remove()}>
                Delete
              </Button>
            </>
          )}
        </div>
        <div className="ml-auto flex items-center gap-2">
          <Button size="sm" variant="ghost" onClick={onDone}>
            Cancel
          </Button>
          <Button size="sm" variant="primary" type="submit" loading={saving}>
            {isNew ? 'Add' : 'Save'}
          </Button>
        </div>
      </div>
    </form>
  );
}
