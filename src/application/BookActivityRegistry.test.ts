import { describe, expect, it } from 'vitest';
import { BookActivityRegistry } from './BookActivityRegistry';

describe('BookActivityRegistry', () => {
  it('tracks running activities per book until they all stop or the renderer reloads', () => {
    const registry = new BookActivityRegistry();
    expect(registry.isBusy('a')).toBe(false);
    registry.set('a', 'auto-draft', true);
    registry.set('a', 'other', true);
    registry.set('a', 'auto-draft', false);
    expect(registry.isBusy('a')).toBe(true);
    registry.set('a', 'other', false);
    expect(registry.isBusy('a')).toBe(false);
    registry.set('b', 'auto-draft', true);
    registry.clear();
    expect(registry.isBusy('b')).toBe(false);
  });
});
