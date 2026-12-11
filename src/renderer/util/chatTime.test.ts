import { describe, expect, it } from 'vitest';
import { chatWhen, parseStoredTime } from './chatTime';

describe('chatTime', () => {
  it('reads SQLite times as UTC', () => {
    expect(parseStoredTime('2026-12-10 22:42:38').toISOString()).toBe('2026-12-10T22:42:38.000Z');
    expect(parseStoredTime('2026-12-10T22:42:38.000Z').toISOString()).toBe('2026-12-10T22:42:38.000Z');
  });

  it('says Today / Yesterday with a time, else the date (with the year when it differs)', () => {
    const now = new Date(2026, 11, 11, 15, 0);
    const local = (y: number, m: number, d: number, h = 9): string => new Date(y, m, d, h, 5).toISOString();
    expect(chatWhen(local(2026, 11, 11), now)).toMatch(/^Today /);
    expect(chatWhen(local(2026, 11, 10), now)).toMatch(/^Yesterday /);
    expect(chatWhen(local(2026, 11, 2), now)).not.toMatch(/2026/);
    expect(chatWhen(local(2025, 5, 2), now)).toMatch(/2025/);
  });
});
