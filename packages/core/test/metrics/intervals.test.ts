import { describe, expect, it } from 'vitest';
import { detectIntervals } from '../../src/metrics/intervals';

/** 1 Hz series from [seconds, level] blocks with deterministic noise (±amp). */
function series(blocks: [number, number][], amp = 0.06): { t: number[]; v: number[] } {
  const t: number[] = [];
  const v: number[] = [];
  let s = 0;
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  for (const [sec, lvl] of blocks)
    for (let i = 0; i < sec; i++) {
      t.push(s++);
      v.push(lvl * (1 + amp * rnd()));
    }
  return { t, v };
}

describe('detectIntervals', () => {
  it('finds 4×3′ at 300 W with 2′ recoveries after a warm-up', () => {
    const { t, v } = series([[600, 170], ...Array.from({ length: 4 }, (_, i) => [[180, 300], ...(i < 3 ? [[120, 140]] : [])] as [number, number][]).flat(), [600, 160]]);
    const r = detectIntervals(t, v, { threshold: 280 });
    const work = r.filter((x) => x.kind === 'work');
    expect(work).toHaveLength(4);
    for (const w of work) {
      expect(w.endSec - w.startSec).toBeGreaterThan(172);
      expect(w.endSec - w.startSec).toBeLessThan(188);
    }
    expect(r.filter((x) => x.kind === 'rest')).toHaveLength(3);
    expect(Math.abs(work[0]!.startSec - 600)).toBeLessThan(5);
    expect(r[0]!.kind).toBe('steady');
    expect(r[r.length - 1]!.kind).toBe('steady');
    // segments tile the recording
    expect(r[0]!.startSec).toBe(0);
    for (let k = 1; k < r.length; k++) expect(r[k]!.startSec).toBe(r[k - 1]!.endSec);
  });

  it('finds run reps on speed without a threshold', () => {
    const { t, v } = series([[600, 2.9], ...Array.from({ length: 6 }, () => [[120, 4.4], [90, 2.6]] as [number, number][]).flat(), [300, 2.8]], 0.04);
    const work = detectIntervals(t, v).filter((x) => x.kind === 'work');
    expect(work).toHaveLength(6);
  });

  it('treats many short irregular surges as terrain, not intervals', () => {
    const blocks: [number, number][] = [[600, 180]];
    for (let i = 0; i < 20; i++) blocks.push([40 + ((i * 37) % 70), 270], [150 + ((i * 53) % 200), 175]);
    const { t, v } = series(blocks);
    expect(detectIntervals(t, v, { threshold: 280 })).toEqual([]);
  });

  it('steady riding around short hard openers is not work', () => {
    const blocks: [number, number][] = [[900, 170]];
    for (let i = 0; i < 4; i++) blocks.push([60, 320], [120, 150]);
    blocks.push([600, 215], [120, 185], [400, 225], [200, 190], [500, 210]);
    const { t, v } = series(blocks, 0.04);
    const work = detectIntervals(t, v, { threshold: 280 }).filter((x) => x.kind === 'work');
    expect(work).toHaveLength(4);
    for (const w of work) expect(w.mean).toBeGreaterThan(280);
  });

  it('returns nothing for a steady ride', () => {
    const { t, v } = series([[3600, 200]], 0.1);
    expect(detectIntervals(t, v, { threshold: 280 })).toEqual([]);
  });

  it('returns nothing for one long steady tempo block that is most of the session', () => {
    const { t, v } = series([[300, 170], [2400, 250], [300, 160]]);
    expect(detectIntervals(t, v)).toEqual([]);
  });
});
