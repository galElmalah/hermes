/**
 * Shared interaction state of one activity page: the stream cursor (seconds, a MotionValue so
 * scrubbing never re-renders React), the committed selection (chart drag, lap / split / interval,
 * execution step, peak, typed range), a hovered span (row hover preview), the selected lap of the
 * current lap set and which lap set is shown. Map, charts, laps, execution and peaks read and
 * write it.
 */
import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react';
import type { MotionValue } from 'motion/react';
import type { Lap } from '@cadence/core/domain';
import { useStreamCursor, type StreamSelection } from '@/charts';
import { openSection } from '@/ui';

export type LapMode = 'laps' | 'splits' | 'intervals';

export interface ActivitySync {
  cursor: MotionValue<number>;
  selection: StreamSelection | null;
  hover: StreamSelection | null;
  /** Index (in the current lap set) of the lap the selection is exactly, else null. */
  selectedLap: number | null;
  /**
   * Commit a selection. Without `lap` the selection is matched against the current lap set, so a
   * span picked anywhere (an execution step, a peak, the swim table) reads as that lap / split.
   * Pass `null` to never treat it as a lap (a typed range one second off).
   */
  select: (s: StreamSelection | null, lap?: number | null) => void;
  setHover: (s: StreamSelection | null) => void;
  /** Select a span, open the chart section and bring the chart into view (phones: the chart itself). */
  showOnChart: (s: StreamSelection) => void;
  /** Device laps, distance splits or detected intervals — shared by the chart's lap strip, the lap bar and the table. */
  lapMode: LapMode;
  setLapMode: (m: LapMode) => void;
  /** The lap set currently shown (registered by the chart section). */
  registerLaps: (laps: readonly Lap[]) => void;
}

const Ctx = createContext<ActivitySync | null>(null);

/** Spans within 1.5 s of each other are the same lap (device laps round to the second). */
export const sameSpan = (l: Lap, s: StreamSelection, tol = 1.5) => Math.abs(l.startSec - s.startSec) < tol && Math.abs(l.startSec + l.durationSec - s.endSec) < tol;

/** Scroll `el` to just under the sticky header + section nav; repeat while a section expands. */
function scrollUnderNav(target: () => Element | null) {
  const go = () => {
    const el = target();
    if (!el) return;
    const nav = document.querySelector('nav[aria-label="Sections"]')?.getBoundingClientRect().bottom ?? 0;
    const top = el.getBoundingClientRect().top - nav - 12;
    if (Math.abs(top) > 4) window.scrollBy({ top, behavior: 'smooth' });
  };
  requestAnimationFrame(go);
  window.setTimeout(go, 480);
  window.setTimeout(go, 950);
}

export function ActivitySyncProvider({ children }: { children: ReactNode }) {
  const cursor = useStreamCursor();
  const [selection, setSelection] = useState<StreamSelection | null>(null);
  const [hover, setHover] = useState<StreamSelection | null>(null);
  const [selectedLap, setSelectedLap] = useState<number | null>(null);
  const [lapMode, setLapModeS] = useState<LapMode>('laps');
  const lapsRef = useRef<readonly Lap[]>([]);
  const select = useCallback((s: StreamSelection | null, lap?: number | null) => {
    setSelection(s);
    const idx = !s ? null : lap !== undefined ? lap : (() => {
      const i = lapsRef.current.findIndex((l) => sameSpan(l, s));
      return i >= 0 ? lapsRef.current[i]!.index : null;
    })();
    setSelectedLap(idx);
    setHover(null);
    // a committed selection replaces any point being inspected
    cursor.set(Number.NaN);
  }, [cursor]);
  const value = useMemo<ActivitySync>(
    () => ({
      cursor,
      selection,
      hover,
      selectedLap,
      select,
      setHover,
      showOnChart: (s) => {
        select(s);
        openSection('charts');
        const phone = window.innerWidth < 640;
        scrollUnderNav(() => (phone ? (document.querySelector('[data-lap-bar]') ?? document.querySelector('[aria-roledescription="activity streams"]')) : null) ?? document.getElementById('charts'));
      },
      lapMode,
      setLapMode: (m) => {
        // lap indexes differ between the sets: drop a lap selection when switching
        if (m !== lapMode && selectedLap != null) {
          setSelection(null);
          setSelectedLap(null);
        }
        setLapModeS(m);
      },
      registerLaps: (laps) => {
        lapsRef.current = laps;
      },
    }),
    [cursor, selection, hover, selectedLap, lapMode, select],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useActivitySync(): ActivitySync {
  const v = useContext(Ctx);
  if (!v) throw new Error('useActivitySync outside ActivitySyncProvider');
  return v;
}
