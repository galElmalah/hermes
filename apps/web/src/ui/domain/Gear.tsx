/**
 * Gear atoms shared by Settings → Gear and the activity header: the kind glyph (neutral — gear is not
 * data-coloured) and the quiet "due for retirement" mark (status `warn` icon beside fg-1 words).
 */
import type { GearKind } from '@cadence/core/domain';
import { Backpack, Bike, Footprints, TriangleAlert } from 'lucide-react';
import { cn } from '@/lib/cn';

export const GEAR_KIND_LABEL: Record<GearKind, { one: string; many: string }> = {
  shoes: { one: 'Shoes', many: 'Shoes' },
  bike: { one: 'Bike', many: 'Bikes' },
  other: { one: 'Other', many: 'Other kit' },
};

export function GearGlyph({ kind, size = 16, className }: { kind: GearKind; size?: number; className?: string }) {
  const Icon = kind === 'shoes' ? Footprints : kind === 'bike' ? Bike : Backpack;
  return <Icon aria-hidden className={cn('shrink-0', className)} style={{ width: size, height: size }} strokeWidth={1.75} />;
}

/** The small warn triangle next to an item that reached its retire-at distance (always beside words). */
export function GearDueMark({ className }: { className?: string }) {
  return <TriangleAlert aria-hidden className={cn('size-3.5 shrink-0 text-warn', className)} />;
}
