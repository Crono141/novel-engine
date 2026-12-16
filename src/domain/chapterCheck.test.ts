import { describe, expect, it } from 'vitest';
import { chapterCheckLabel, checkFailedNote, checkFailureReason, fixFailedNote, isCheckFailureNote, needsFix } from './chapterCheck';

describe('chapter check', () => {
  it('reads the chapter from the app labels, and nothing else', () => {
    expect(chapterCheckLabel('[Auto-audit: 04-return]')).toBe('04-return');
    expect(chapterCheckLabel('[Auto-audit retry 2: 04-return]')).toBe('04-return');
    expect(chapterCheckLabel('[Auto-fix: 3 violations in 04-return]')).toBe('04-return');
    expect(chapterCheckLabel('[Auto-fix: 1 violation in 04-return]')).toBe('04-return');
    expect(chapterCheckLabel('Please audit [Auto-audit: 04-return]')).toBeNull();
    expect(chapterCheckLabel('Tighten chapter 4')).toBeNull();
  });

  it('recognizes its failure notes', () => {
    expect(isCheckFailureNote(checkFailedNote('04-return', 'it timed out after 10 minutes'))).toBe(true);
    expect(isCheckFailureNote(fixFailedNote('04-return', 'x'))).toBe(true);
    expect(isCheckFailureNote('[Audit complete: clean]')).toBe(false);
  });

  it('says why in plain words', () => {
    expect(checkFailureReason(new Error('Audit timed out after 600s'))).toBe('it timed out after 10 minutes');
    expect(checkFailureReason(new Error('Audit timed out after 90s'))).toBe('it timed out after 90 seconds');
    expect(checkFailureReason(new Error('Audit response is not valid JSON. Response starts with: "I read…"'))).toBe("its reply couldn't be read as a check result");
    expect(checkFailureReason(new Error('llama-server API error 500: model failed to load\nstack'))).toBe('llama-server API error 500: model failed to load');
  });

  it('fixes only moderate or heavy findings', () => {
    expect(['clean', 'minor', 'moderate', 'heavy'].map(needsFix)).toEqual([false, false, true, true]);
  });
});
