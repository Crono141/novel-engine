import { describe, expect, it } from 'vitest';
import { REFUSE_AT, RepeatGuard, STOP_AT, isStuckRepeating } from './repeatGuard';

describe('RepeatGuard', () => {
  it('runs a call until it has been repeated, then refuses it, then stops the reply', () => {
    const guard = new RepeatGuard();
    const args = { file_path: 'a.md', old_string: 'x', new_string: 'y' };
    const verdicts = Array.from({ length: STOP_AT }, () => guard.check('Edit', { ...args }));
    expect(verdicts.slice(0, REFUSE_AT - 1).every((v) => v === 'run')).toBe(true);
    expect(verdicts[REFUSE_AT - 1]).toBe('refuse');
    expect(verdicts.at(-1)).toBe('stop');
  });

  it('treats the same arguments in another order as the same call, and any change as a new one', () => {
    const guard = new RepeatGuard();
    guard.check('Edit', { a: 1, b: 2 });
    guard.check('Edit', { b: 2, a: 1 });
    expect(guard.check('Edit', { a: 1, b: 2 })).toBe('refuse');
    expect(guard.check('Edit', { a: 1, b: 3 })).toBe('run');
    expect(guard.check('Read', { a: 1, b: 3 })).toBe('run');
  });
});

describe('isStuckRepeating', () => {
  it('spots a stream that has fallen into a loop', () => {
    const start = 'Okay, Hana. Let\'s figure it out together. La';
    expect(isStuckRepeating(start + ' la la la...'.repeat(150))).toBe(true);
    expect(isStuckRepeating('Wait. '.repeat(300))).toBe(true);
  });

  it('leaves prose alone, and a short stretch of repetition', () => {
    const prose = Array.from({ length: 80 }, (_, i) => `She counted ${i} jars on the shelf and none of them were the same.`).join(' ');
    expect(isStuckRepeating(prose)).toBe(false);
    expect(isStuckRepeating('Some text first. ' + 'la '.repeat(100))).toBe(false);
  });
});
