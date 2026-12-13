/** The Journal composer adopts a newer day note from elsewhere only while the box is clean. */
import { describe, expect, it } from 'vitest';
import { adoptServerNote } from '../src/features/journal/composer';

describe('adoptServerNote', () => {
  it('waits for the server, then seeds the box', () => {
    expect(adoptServerNote(null, null, null)).toBeNull();
    expect(adoptServerNote('morning', null, null)).toBe('morning');
    expect(adoptServerNote('', null, null)).toBe('');
  });
  it('follows a newer note saved on Today or Day while the box is clean', () => {
    expect(adoptServerNote('newer from Today', 'old', 'old')).toBe('newer from Today');
  });
  it('never overwrites unsaved typing', () => {
    expect(adoptServerNote('newer from Today', 'old + typing', 'old')).toBeNull();
  });
  it('does nothing when the box already matches', () => {
    expect(adoptServerNote('same', 'same', 'same')).toBeNull();
  });
});
