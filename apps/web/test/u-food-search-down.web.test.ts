/**
 * Add food: a friendly retry message when the food databases are down (USDA / Open Food Facts
 * 502 upstream_unavailable, every remote source failing) or the device is offline.
 */
import { describe, expect, it } from 'vitest';
import { foodSearchDownMessage } from '../src/features/nutrition/model';

const ok = (source: string) => ({ source, ok: true });
const down = (source: string) => ({ source, ok: false });

describe('foodSearchDownMessage', () => {
  it('is quiet when the search worked (even with one source down)', () => {
    expect(foodSearchDownMessage({})).toBeNull();
    expect(foodSearchDownMessage({ sources: [ok('local'), ok('usda'), ok('off')] })).toBeNull();
    expect(foodSearchDownMessage({ sources: [ok('local'), down('usda'), ok('off')] })).toBeNull();
    expect(foodSearchDownMessage({ sources: [ok('local')] })).toBeNull();
  });
  it('names the upstream outage on a 502 / 503 / 504 or when every remote source failed', () => {
    const msg = "The food databases (USDA, Open Food Facts) aren't responding right now. Your own foods still work. Try again in a moment.";
    expect(foodSearchDownMessage({ error: { status: 502, code: 'upstream_unavailable' } })).toBe(msg);
    expect(foodSearchDownMessage({ error: { status: 503 } })).toBe(msg);
    expect(foodSearchDownMessage({ error: { status: 504 } })).toBe(msg);
    expect(foodSearchDownMessage({ sources: [ok('local'), down('usda'), down('off')] })).toBe(msg);
  });
  it('tells an offline device apart, and a generic failure', () => {
    expect(foodSearchDownMessage({ error: { status: 0, code: 'network' } })).toMatch(/^You're offline/);
    expect(foodSearchDownMessage({ error: { status: 500, code: 'internal' } })).toBe('Search hit a problem. Your own foods still work. Try again.');
  });
  it('covers barcode lookups (404 = unknown code, not an outage)', () => {
    expect(foodSearchDownMessage({ error: { status: 404 }, barcode: true })).toBeNull();
    expect(foodSearchDownMessage({ error: { status: 502, code: 'upstream_unavailable' }, barcode: true })).toMatch(/^Couldn't look up this barcode: the food databases/);
  });
});
