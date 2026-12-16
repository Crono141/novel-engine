import { describe, expect, it } from 'vitest';
import { chapterCheckLabel, checkFailedNote, checkFailureReason, fixFailedNote, formatStyleCheck, isCheckFailureNote, needsFix, styleCheckChapter, styleCheckLabel } from './chapterCheck';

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
    expect(checkFailureReason(new Error('llama-server closed the connection partway through the reply. The server may have restarted.'))).toBe('the model server closed the connection partway through');
    expect(checkFailureReason(new Error('The check kept thinking without writing the report'))).toBe('it kept thinking without writing the report');
    expect(checkFailureReason(new Error('llama-server not reachable. Check the endpoint in Settings → Providers.'))).toBe("the model server couldn't be reached");
    expect(checkFailureReason(new Error('llama-server API error 500: model failed to load\nstack'))).toBe('llama-server API error 500: model failed to load');
  });

  it('fixes only moderate or heavy findings', () => {
    expect(['clean', 'minor', 'moderate', 'heavy'].map(needsFix)).toEqual([false, false, true, true]);
  });

  it('style check labels round-trip, and are not the Auto Draft label', () => {
    expect(styleCheckChapter(styleCheckLabel('04-return'))).toBe('04-return');
    expect(styleCheckChapter('[Auto-audit: 04-return]')).toBeNull();
    expect(chapterCheckLabel('[Style check: 04-return]')).toBeNull();
  });

  it('lists the findings, numbered, for the author to pick from', () => {
    const text = formatStyleCheck('04-return', {
      violations: [
        { type: 'voice-drift', location: 'paragraph 12', quote: 'It was  a   lot.', reason: 'Too flat for the voice' },
        { type: 'anti-pattern', pattern: 'negative-parallelism', location: 'paragraph 20', quote: 'Not fear, but hunger', reason: 'Banned reframe' },
        { type: 'voice-drift', location: 'paragraph 30', quote: 'x', reason: 'y' },
      ],
      summary: { total: 3, severity: 'moderate' },
    }, 'qwen4-35b');
    expect(text).toContain('**Style check — 04-return** (run by Novel Engine on qwen4-35b)');
    expect(text).toContain('3 findings (moderate): voice drift 2, banned pattern 1.');
    expect(text).toContain('1. **Voice drift** · paragraph 12 — "It was a lot." — Too flat for the voice');
    expect(text).toContain('2. **Banned pattern (negative-parallelism)** · paragraph 20');
    expect(text).toContain('Nothing has been changed.');
    expect(formatStyleCheck('04-return', { violations: [], summary: { total: 0, severity: 'clean' } }, 'm')).toContain('No findings');
  });
});

