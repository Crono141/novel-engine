import { describe, expect, it } from 'vitest';
import { REFUSE_AT, RepeatGuard, STOP_AT } from './repeatGuard';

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
