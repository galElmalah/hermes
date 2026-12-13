/** Event goal / official times typed on the event page: two-part times follow the race distance. */
import { describe, expect, it } from 'vitest';
import { parseRaceTime } from '../src/lib/raceTime';

describe('parseRaceTime', () => {
  it('reads two-part times as m:ss for short races and h:mm for long ones', () => {
    expect(parseRaceTime('39:30', 10_000)).toBe(39 * 60 + 30);
    expect(parseRaceTime('3:15', 42_195)).toBe(3 * 3600 + 15 * 60);
    expect(parseRaceTime('1:30', 21_097.5)).toBe(5400);
  });
  it('guesses without a distance', () => {
    expect(parseRaceTime('1:30')).toBe(5400);
    expect(parseRaceTime('19:45')).toBe(19 * 60 + 45);
  });
  it('takes full clock times and unit forms', () => {
    expect(parseRaceTime('1:28:30', 10_000)).toBe(5310);
    expect(parseRaceTime('3h15m')).toBe(11_700);
  });
  it('rejects junk and zero', () => {
    expect(parseRaceTime('fast')).toBeNull();
    expect(parseRaceTime('0:00', 5000)).toBeNull();
    expect(parseRaceTime('', 5000)).toBeNull();
  });
});
