import { describe, expect, it } from 'vitest';
import type { Gear } from '../../src/domain';
import { defaultGearFor, gearInUseOn, gearWear, gearWearFraction, releasedDefaults } from '../../src/metrics/gear';

const T = '2026-01-01T00:00:00Z';
const gear = (over: Partial<Gear> & Pick<Gear, 'id' | 'kind'>): Gear => ({
  name: over.id,
  defaultSports: [],
  startDistanceM: 0,
  retired: false,
  createdAt: T,
  updatedAt: T,
  ...over,
});

describe('gearWear', () => {
  it('is ok below 90 %, soon from 90 %, due at the limit', () => {
    const g = { retireAtM: 700_000, retired: false };
    expect(gearWear(g, 600_000)).toBe('ok');
    expect(gearWear(g, 630_000)).toBe('soon');
    expect(gearWear(g, 700_000)).toBe('due');
    expect(gearWear(g, 812_000)).toBe('due');
  });

  it('is always ok without a limit or once retired', () => {
    expect(gearWear({ retired: false }, 9e6)).toBe('ok');
    expect(gearWear({ retireAtM: 700_000, retired: true }, 9e6)).toBe('ok');
  });

  it('reports the used fraction', () => {
    expect(gearWearFraction({ retireAtM: 500_000 }, 250_000)).toBe(0.5);
    expect(gearWearFraction({}, 250_000)).toBeUndefined();
  });
});

describe('gearInUseOn', () => {
  it('respects the start date and the retirement date', () => {
    const g = { startDate: '2026-03-01', retired: true, retiredOn: '2026-09-30' };
    expect(gearInUseOn(g, '2026-02-28')).toBe(false);
    expect(gearInUseOn(g, '2026-03-01')).toBe(true);
    expect(gearInUseOn(g, '2026-09-29')).toBe(true);
    expect(gearInUseOn(g, '2026-09-30')).toBe(false);
    expect(gearInUseOn({ retired: false }, '2000-01-01')).toBe(true);
  });
});

describe('defaultGearFor', () => {
  const oldShoes = gear({ id: 'old', kind: 'shoes', defaultSports: ['run'], startDate: '2025-10-01', retired: true, retiredOn: '2026-06-30' });
  const newShoes = gear({ id: 'new', kind: 'shoes', defaultSports: ['run', 'walk'], startDate: '2026-06-15' });
  const bike = gear({ id: 'bike', kind: 'bike', defaultSports: ['bike'] });
  const pm = gear({ id: 'pm', kind: 'other', defaultSports: ['bike'] });
  const hrm = gear({ id: 'hrm', kind: 'other', defaultSports: ['bike', 'run'] });
  const all = [oldShoes, newShoes, bike, pm, hrm];
  const ids = (sport: Gear['defaultSports'][number], date: string) => defaultGearFor(all, sport, date).map((g) => g.id).sort();

  it('picks the shoes in use on the date (retired pairs still cover their own window)', () => {
    expect(ids('run', '2026-01-10')).toEqual(['hrm', 'old']);
    expect(ids('run', '2026-11-20')).toEqual(['hrm', 'new']);
    // overlap: the pair put into use most recently wins
    expect(ids('run', '2026-06-20')).toEqual(['hrm', 'new']);
  });

  it('prefers a pair with a start date over one without, and an active pair over a retired one', () => {
    const undated = gear({ id: 'undated', kind: 'shoes', defaultSports: ['run'] });
    expect(defaultGearFor([oldShoes, undated], 'run', '2026-01-10').map((g) => g.id)).toEqual(['old']);
    expect(defaultGearFor([oldShoes, undated], 'run', '2026-07-01').map((g) => g.id)).toEqual(['undated']);
    const retiredUndated = gear({ id: 'ru', kind: 'shoes', defaultSports: ['run'], retired: true, retiredOn: '2026-12-01' });
    expect(defaultGearFor([retiredUndated, undated], 'run', '2026-07-01').map((g) => g.id)).toEqual(['undated']);
  });

  it('stacks other kit with the bike', () => {
    expect(ids('bike', '2026-11-20')).toEqual(['bike', 'hrm', 'pm']);
  });

  it('returns nothing for a sport without defaults', () => {
    expect(ids('swim', '2026-11-20')).toEqual([]);
  });
});

describe('releasedDefaults', () => {
  it('moves a sport off the other active item of the same exclusive kind', () => {
    const a = gear({ id: 'a', kind: 'shoes', defaultSports: ['run', 'walk'] });
    const b = gear({ id: 'b', kind: 'shoes', defaultSports: [] });
    const r = gear({ id: 'r', kind: 'shoes', defaultSports: ['run'], retired: true, retiredOn: '2026-01-01' });
    const o = gear({ id: 'o', kind: 'other', defaultSports: ['run'] });
    expect(releasedDefaults([a, b, r, o], b, ['run'])).toEqual([{ id: 'a', defaultSports: ['walk'] }]);
  });

  it('never touches other kit or a retired owner', () => {
    const a = gear({ id: 'a', kind: 'other', defaultSports: ['bike'] });
    const b = gear({ id: 'b', kind: 'other', defaultSports: [] });
    expect(releasedDefaults([a, b], b, ['bike'])).toEqual([]);
    const s1 = gear({ id: 's1', kind: 'shoes', defaultSports: ['run'] });
    const s2 = gear({ id: 's2', kind: 'shoes', defaultSports: [], retired: true });
    expect(releasedDefaults([s1, s2], s2, ['run'])).toEqual([]);
  });
});
