/**
 * Nutrition building blocks shared by the diary, the add-food sheet and the editors: the product's
 * one ring (calories left), macro bars, water dots, source glyphs, the sheet container, the
 * copy/move picker and the "save as meal" popover.
 */
import { Dialog } from '@base-ui/react/dialog';
import { Popover as BasePopover } from '@base-ui/react/popover';
import type { FoodEntry, LocalDate, MealSlot, NutrientKey, Nutrients, NutritionDay } from '@cadence/core';
import { NUTRIENT_META } from '@cadence/core';
import { Bot, Minus, Plus, ScanBarcode, TriangleAlert, X } from 'lucide-react';
import { motion } from 'motion/react';
import { useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { cn } from '@/lib/cn';
import { Ticker } from '@/motion';
import { useReducedMotionPref } from '@/motion/prefs';
import { spring } from '@/motion/tokens';
import { Button, IconButton, Input, Meter, MonthGrid, NumberField, Select, Tooltip } from '@/ui';
import {
  FL_OZ_ML,
  formatKcal,
  formatNutrient,
  formatWater,
  MEAL_LABEL,
  mealOptions,
  plural,
  ringAriaLabel,
  ringModel,
  shortDate,
  sourceLine,
  type RingModel,
} from './model';

// ───────────────────────────── the ring (the product's one ring, spec §2.3) ─────────────────────────────

const RING = 168;
const STROKE = 10;

export function CalorieRing({ day, planned, onSetTarget, targetsLink }: { day: NutritionDay; planned?: boolean; onSetTarget?: () => void; targetsLink?: ReactNode }) {
  const r = ringModel(day);
  const reduce = useReducedMotionPref();
  const radius = (RING - STROKE) / 2;
  const c = 2 * Math.PI * radius;
  const arc = (frac: number) => ({ strokeDasharray: c, strokeDashoffset: c * (1 - frac) });
  return (
    <div className="flex flex-col items-center gap-3">
      <div role="img" aria-label={ringAriaLabel(r, planned)} className="relative" style={{ width: RING, height: RING }}>
        <svg width={RING} height={RING} viewBox={`0 0 ${RING} ${RING}`} className="-rotate-90" aria-hidden>
          <circle cx={RING / 2} cy={RING / 2} r={radius} fill="none" strokeWidth={STROKE} className="stroke-surface-3" />
          {r.state !== 'none' && (
            <motion.circle
              cx={RING / 2}
              cy={RING / 2}
              r={radius}
              fill="none"
              strokeWidth={STROKE}
              strokeLinecap="round"
              className="stroke-accent"
              initial={reduce ? false : { strokeDashoffset: c }}
              animate={arc(Math.max(r.fraction, r.eaten > 0 ? 0.004 : 0))}
              style={{ strokeDasharray: c }}
              transition={spring.gentle}
            />
          )}
          {r.state === 'over' && (
            <motion.circle
              cx={RING / 2}
              cy={RING / 2}
              r={radius}
              fill="none"
              strokeWidth={STROKE}
              strokeLinecap="round"
              style={{ stroke: 'var(--color-warn)', strokeDasharray: c }}
              initial={reduce ? false : { strokeDashoffset: c }}
              animate={arc(r.over)}
              transition={spring.gentle}
            />
          )}
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-0.5" aria-hidden>
          <Ticker value={r.value} className="text-stat-xl font-semibold leading-none text-fg-1" />
          <span className="flex items-center gap-1 text-label text-fg-3">
            {r.state === 'over' && <TriangleAlert className="size-3 text-fg-2" />}
            {r.state === 'none' ? 'kcal eaten' : r.state === 'over' ? 'kcal over' : planned ? 'kcal planned' : 'kcal left'}
          </span>
        </div>
      </div>
      {r.state === 'none' ? (
        onSetTarget && (
          <Button variant="ghost" size="sm" onClick={onSetTarget}>
            Set a target
          </Button>
        )
      ) : (
        <Equation r={r} day={day} targetsLink={targetsLink} />
      )}
    </div>
  );
}

function Equation({ r, day, targetsLink }: { r: RingModel; day: NutritionDay; targetsLink?: ReactNode }) {
  const adj = day.targets?.exerciseAdjust ?? 'full';
  const exerciseTip = (
    <div className="flex max-w-64 flex-col gap-1">
      {day.exercise.activities.length ? (
        day.exercise.activities.map((a) => (
          <span key={a.id} className="num">
            {a.title} · {formatKcal(a.kcal)} kcal
          </span>
        ))
      ) : (
        <span>No activities with calories yet.</span>
      )}
      <span className="text-fg-3">{adj === 'full' ? "Counting all of Garmin's estimate" : adj === 'half' ? "Counting half of Garmin's estimate" : 'Exercise calories are not counted'}</span>
    </div>
  );
  const Term = ({ tip, children }: { tip: ReactNode; children: ReactNode }) => (
    <Tooltip content={tip}>
      <span tabIndex={0} className="cursor-default rounded-xs outline-none hover:text-fg-2 focus-visible:outline-2 focus-visible:outline-focus">
        {children}
      </span>
    </Tooltip>
  );
  return (
    <p className="num text-center text-body-sm text-fg-3">
      <Term
        tip={
          <span className="flex flex-col gap-1">
            <span>Your daily calorie target.</span>
            {targetsLink}
          </span>
        }
      >
        {formatKcal(r.target)} target
      </Term>{' '}
      − <Term tip="Calories logged today.">{formatKcal(r.eaten)} food</Term> + <Term tip={exerciseTip}>{formatKcal(r.exercise)} exercise</Term>
    </p>
  );
}

export function RingSkeleton() {
  return (
    <div className="flex flex-col items-center gap-3">
      <div className="rounded-full border-[10px] border-surface-2" style={{ width: RING, height: RING }} />
      <div className="skeleton h-4 w-48 rounded-sm" />
    </div>
  );
}

// ───────────────────────────── macro bars (spec §2.4) ─────────────────────────────

export const MACROS = [
  { key: 'proteinG', label: 'Protein', color: 'var(--color-macro-protein)', overOk: true },
  { key: 'carbsG', label: 'Carbs', color: 'var(--color-macro-carbs)', overOk: false },
  { key: 'fatG', label: 'Fat', color: 'var(--color-macro-fat)', overOk: false },
  { key: 'fiberG', label: 'Fiber', color: undefined, overOk: true },
] as const;

export function MacroBars({ totals, targets, split }: { totals: Nutrients; targets: NutritionDay['targets']; split: NutritionDay['macroSplit'] }) {
  const tip = split ? `Protein ${split.proteinPct}% · Carbs ${split.carbsPct}% · Fat ${split.fatPct}%${split.alcoholPct ? ` · Alcohol ${split.alcoholPct}%` : ''} of calories` : 'No macros logged yet';
  return (
    <Tooltip content={tip}>
      <div tabIndex={0} className="flex flex-col gap-3.5 rounded-sm outline-none focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-focus" aria-label={`Macros. ${tip}`}>
        {MACROS.map((m) => {
          const v = Math.round(totals[m.key] ?? 0);
          const t = targets?.[m.key];
          const over = t != null && v > t && !m.overOk;
          const valueLabel = (
            <span className="num text-body-sm">
              <span className="text-fg-1">{v}</span>
              {t != null ? <span className="text-fg-3"> / {Math.round(t)} g</span> : <span className="text-fg-3"> g</span>}
              {over && <span className="text-fg-3"> · over</span>}
            </span>
          );
          const label = (
            <span className="flex items-center gap-2">
              <span className="size-1.5 rounded-full" style={{ background: m.color ?? 'var(--color-fg-2)' }} aria-hidden />
              {m.label}
            </span>
          );
          if (t == null)
            return (
              <div key={m.key} className="flex items-baseline justify-between gap-3 text-body-sm text-fg-3">
                {label}
                {valueLabel}
              </div>
            );
          return (
            <Meter
              key={m.key}
              value={Math.min(v, t)}
              max={t}
              label={label}
              valueLabel={valueLabel}
              color={m.color}
              aria-label={`${m.label}: ${v} of ${Math.round(t)} grams`}
            />
          );
        })}
      </div>
    </Tooltip>
  );
}

// ───────────────────────────── water (spec §2.7) ─────────────────────────────

export function WaterRow({ day, imperial, onSet }: { day: NutritionDay; imperial: boolean; onSet: (totalMl: number) => void }) {
  const { totalMl, targetMl, glassMl } = day.water;
  const glasses = Math.round(totalMl / glassMl);
  const slots = Math.max(8, Math.ceil((targetMl ?? 2000) / glassMl), glasses);
  const [editing, setEditing] = useState(false);
  const [exact, setExact] = useState<number | null>(null);
  const unit = imperial ? 'fl oz' : 'ml';
  const toMl = (v: number) => (imperial ? v * FL_OZ_ML : v);
  const label = `Water, ${formatWater(totalMl, imperial, false)}${targetMl ? ` of ${formatWater(targetMl, imperial, false)}` : ''} ${imperial ? 'fluid ounces' : 'litres'}`;
  return (
    <section aria-label={label} className="flex flex-col gap-2">
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="text-body-sm text-fg-3">Water</h3>
        {editing ? (
          <form
            className="flex items-center gap-1.5"
            onSubmit={(e) => {
              e.preventDefault();
              if (exact != null) onSet(toMl(exact));
              setEditing(false);
            }}
          >
            <NumberField label="Water total" hideLabel size="sm" value={exact} onValueChange={setExact} unit={unit} step={imperial ? 1 : 50} min={0} scrub={false} className="w-28" />
            <Button size="sm" type="submit">
              Set
            </Button>
          </form>
        ) : (
          <button
            type="button"
            className="num rounded-xs text-body-sm text-fg-1 outline-none hover:text-fg-2 focus-visible:outline-2 focus-visible:outline-focus"
            onClick={() => {
              setExact(imperial ? Math.round(totalMl / FL_OZ_ML) : totalMl);
              setEditing(true);
            }}
            aria-label={`${label}. Enter an exact amount`}
          >
            {formatWater(totalMl, imperial, false)}
            <span className="text-fg-3">
              {targetMl ? ` / ${formatWater(targetMl, imperial)}` : ` ${imperial ? 'fl oz' : 'L'}`}
            </span>
          </button>
        )}
      </div>
      <div className="flex items-center gap-1">
        <IconButton label="Remove a glass" icon={<Minus />} size="sm" variant="ghost" disabled={totalMl <= 0} onClick={() => onSet(Math.max(0, totalMl - glassMl))} className="pointer-coarse:size-11" />
        <div role="radiogroup" aria-label="Glasses of water" className="flex flex-1 flex-wrap items-center justify-center gap-1">
          {Array.from({ length: slots }, (_, i) => {
            const n = i + 1;
            const filled = n <= glasses;
            return (
              <button
                key={i}
                type="button"
                role="radio"
                aria-checked={n === glasses}
                aria-label={plural(n, 'glass', 'glasses')}
                onClick={() => onSet((n === glasses ? n - 1 : n) * glassMl)}
                className="group flex size-4 items-center justify-center rounded-full outline-none pointer-coarse:size-6 focus-visible:outline-2 focus-visible:outline-focus"
              >
                <span className={cn('size-2.5 rounded-full transition-colors duration-(--dur-fast)', filled ? 'bg-fg-2' : 'border border-line-2 group-hover:border-line-3')} />
              </button>
            );
          })}
        </div>
        <IconButton label="Add a glass" icon={<Plus />} size="sm" variant="ghost" kbd="w" onClick={() => onSet(totalMl + glassMl)} className="pointer-coarse:size-11" />
      </div>
    </section>
  );
}

// ───────────────────────────── entry source glyph (spec §2.5) ─────────────────────────────

export function SourceGlyph({ entry }: { entry: FoodEntry }) {
  const line = entry.source === 'agent' || entry.source === 'barcode' ? sourceLine(entry) : null;
  if (!line) return <span className="w-3" aria-hidden />;
  const icon =
    entry.source === 'agent' ? (
      <Bot className={cn('size-3', entry.reviewedAt ? 'text-fg-4' : 'text-fg-2')} aria-hidden />
    ) : (
      <ScanBarcode className="size-3 text-fg-4" aria-hidden />
    );
  return (
    <Tooltip content={line}>
      <span className="flex w-3 justify-center" aria-label={line}>
        {icon}
      </span>
    </Tooltip>
  );
}

// ───────────────────────────── sheet container (add food, saved meal log) ─────────────────────────────

/**
 * Right-hand sheet (480px) on ≥ 768, full height on phones. Base UI Dialog, scrim, Esc closes,
 * focus returns to the opener. Sits under popovers so Selects inside it work.
 */
export function Sheet({
  open,
  onOpenChange,
  title,
  children,
  initialFocus,
  footer,
  header,
  width = 480,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  children: ReactNode;
  initialFocus?: React.RefObject<HTMLElement | null>;
  footer?: ReactNode;
  header?: ReactNode;
  width?: number;
}) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Backdrop className="ui-palette-backdrop fixed inset-0 z-(--z-drag)" />
        <Dialog.Popup
          initialFocus={initialFocus}
          aria-label={title}
          style={{ ['--sheet-w' as string]: `${width}px` }}
          className={cn(
            'popup-surface fixed inset-y-0 right-0 z-(--z-drag) flex w-full flex-col outline-none md:w-(--sheet-w) md:border-l md:border-line-2',
            'transition-transform duration-(--dur-slow) ease-(--ease-out) data-[starting-style]:translate-x-full data-[ending-style]:translate-x-full max-md:data-[starting-style]:translate-x-0 max-md:data-[starting-style]:translate-y-full max-md:data-[ending-style]:translate-x-0 max-md:data-[ending-style]:translate-y-full',
            'pt-safe',
          )}
        >
          <Dialog.Title className="sr-only">{title}</Dialog.Title>
          {header}
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">{children}</div>
          {footer && <div className="border-t border-line-1 px-5 py-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))]">{footer}</div>}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function SheetClose({ onClose }: { onClose: () => void }) {
  return <IconButton label="Close" icon={<X />} size="sm" variant="ghost" kbd="esc" onClick={onClose} />;
}

// ───────────────────────────── anchored popover (entry editor, pickers) ─────────────────────────────

/** A popover anchored to an element (or opened from a trigger), wider than the kit's picker popover. */
export function AnchoredPopover({
  open,
  onOpenChange,
  anchor,
  trigger,
  title,
  width = 360,
  side = 'bottom',
  align = 'start',
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  anchor?: Element | null;
  trigger?: ReactElement;
  title: string;
  width?: number;
  side?: 'top' | 'bottom' | 'left' | 'right';
  align?: 'start' | 'center' | 'end';
  children: ReactNode;
}) {
  const popupRef = useRef<HTMLDivElement>(null);
  return (
    <BasePopover.Root open={open} onOpenChange={onOpenChange}>
      {trigger && <BasePopover.Trigger render={trigger} />}
      <BasePopover.Portal>
        <BasePopover.Positioner anchor={anchor ?? undefined} side={side} align={align} sideOffset={6} collisionPadding={12} className="z-(--z-popover)">
          <BasePopover.Popup
            ref={popupRef}
            initialFocus={() => popupRef.current?.querySelector<HTMLElement>('[data-autofocus]') ?? true}
            style={{ width: `min(${width}px, var(--available-width))` }}
            className="ui-popup max-h-(--available-height) overflow-y-auto overscroll-contain rounded-lg p-4"
          >
            <BasePopover.Title className="sr-only">{title}</BasePopover.Title>
            {children}
          </BasePopover.Popup>
        </BasePopover.Positioner>
      </BasePopover.Portal>
    </BasePopover.Root>
  );
}

// ───────────────────────────── copy / move picker (spec §5) ─────────────────────────────

export function DateMealPicker({
  verb,
  count,
  initialDate,
  initialMeal,
  today,
  onSubmit,
  onCancel,
}: {
  verb: 'Copy' | 'Move';
  count: number;
  initialDate: LocalDate;
  /** null = "Same meal". */
  initialMeal: MealSlot | null;
  today: LocalDate;
  onSubmit: (to: { date: LocalDate; meal?: MealSlot }) => void;
  onCancel?: () => void;
}) {
  const [date, setDate] = useState(initialDate);
  const [meal, setMeal] = useState<MealSlot | 'same'>(initialMeal ?? 'same');
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit({ date, ...(meal !== 'same' ? { meal } : {}) });
      }}
    >
      <MonthGrid value={date} onSelect={setDate} today={today} />
      <Select label="Meal" value={meal} onValueChange={(v) => setMeal(v as MealSlot | 'same')} options={[{ value: 'same', label: 'Same meal' }, ...mealOptions]} size="sm" />
      <div className="flex items-center justify-end gap-2">
        {onCancel && (
          <Button variant="ghost" size="sm" type="button" onClick={onCancel}>
            Cancel
          </Button>
        )}
        <Button variant="secondary" size="sm" type="submit">
          {verb} {plural(count, 'item')}
        </Button>
      </div>
    </form>
  );
}

/** Ask for a name (save as meal). */
export function NameForm({ initial, submitLabel, onSubmit, label = 'Name' }: { initial: string; submitLabel: string; onSubmit: (name: string) => void; label?: string }) {
  const [name, setName] = useState(initial);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    ref.current?.select();
  }, []);
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (name.trim()) onSubmit(name.trim());
      }}
    >
      <label className="flex flex-col gap-1.5">
        <span className="text-label text-fg-2">{label}</span>
        <Input ref={ref} value={name} onChange={(e) => setName(e.currentTarget.value)} autoFocus maxLength={200} />
      </label>
      <div className="flex justify-end">
        <Button size="sm" type="submit" disabled={!name.trim()}>
          {submitLabel}
        </Button>
      </div>
    </form>
  );
}

// ───────────────────────────── nutrient list (serving picker, editor) ─────────────────────────────

export function NutrientList({ nutrients, targets, limit }: { nutrients: Nutrients; targets?: NutritionDay['targets']; limit?: number }) {
  const keys = (Object.keys(NUTRIENT_META) as NutrientKey[]).filter((k) => k !== 'kcal' && typeof nutrients[k] === 'number');
  if (!keys.length) return <p className="text-body-sm text-fg-3">No micronutrient data for this food.</p>;
  return (
    <dl className="grid grid-cols-[1fr_auto_auto] gap-x-4 gap-y-1.5 text-body-sm">
      {keys.slice(0, limit).map((k) => {
        const goal = targets?.micros?.[k]?.target ?? (k === 'proteinG' || k === 'carbsG' || k === 'fatG' || k === 'fiberG' ? targets?.[k] : undefined);
        const pct = goal ? Math.round(((nutrients[k] as number) / goal) * 100) : null;
        return (
          <div key={k} className="contents">
            <dt className="text-fg-2">{NUTRIENT_META[k].label}</dt>
            <dd className="num text-right text-fg-1">{formatNutrient(k, nutrients[k])}</dd>
            <dd className="num w-10 text-right text-fg-3">{pct != null ? `${pct}%` : ''}</dd>
          </div>
        );
      })}
    </dl>
  );
}

/** "146 kcal · P 20 · C 8 · F 4 g" with a ticking kcal. */
export function NutritionSummary({ n, size = 'lg' }: { n: Nutrients; size?: 'lg' | 'md' }) {
  return (
    <div className="flex flex-col gap-1">
      <span className="flex items-baseline gap-1.5">
        <Ticker value={Math.round(n.kcal ?? 0)} className={cn('font-semibold text-fg-1', size === 'lg' ? 'text-stat-lg' : 'text-stat-md')} />
        <span className="text-body-sm text-fg-3">kcal</span>
      </span>
      <span className="num flex flex-wrap items-center gap-x-3 gap-y-1 text-body-sm text-fg-2">
        {MACROS.slice(0, 3).map((m) => (
          <span key={m.key} className="inline-flex items-center gap-1.5">
            <span className="size-1.5 rounded-full" style={{ background: m.color }} aria-hidden />
            {m.label} {Math.round(n[m.key] ?? 0)}&#8239;g
          </span>
        ))}
      </span>
    </div>
  );
}

export const mealDateLabel = (meal: MealSlot, date: LocalDate) => `${MEAL_LABEL[meal]}, ${shortDate(date)}`;
