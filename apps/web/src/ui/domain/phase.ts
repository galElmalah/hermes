/**
 * Training periods (phases): one label and one colour per type, so a cycle — say three build weeks
 * and a recovery week — reads at a glance down the calendar. Colours reuse the zone ramp by effort:
 * recovery calm green, base blue, build amber, peak red, taper violet, race pink, transition grey.
 * The label always travels with the colour (colour never names a period on its own).
 */
import type { Phase } from '@cadence/core/domain';

export const PHASE_TYPE_LABEL: Record<Phase['type'], string> = {
  base: 'Base',
  build: 'Build',
  peak: 'Peak',
  taper: 'Taper',
  race: 'Race',
  recovery: 'Recovery',
  transition: 'Transition',
};

const PHASE_ZONE: Record<Phase['type'], number> = { transition: 1, base: 2, recovery: 3, build: 4, peak: 5, taper: 6, race: 7 };

/** CSS colour for a phase type. */
export const phaseColor = (t: Phase['type']): string => `var(--color-z${PHASE_ZONE[t]})`;

/** "Build · Wk 2/3" */
export const phaseWeekLabel = (t: Phase['type'], index: number, count: number): string => `${PHASE_TYPE_LABEL[t]} · Wk ${index}/${count}`;
