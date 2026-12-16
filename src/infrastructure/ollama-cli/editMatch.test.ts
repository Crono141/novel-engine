import { describe, expect, it } from 'vitest';
import { closestPassage, findEditTarget, trimReplacementLikeOld } from './editMatch';

describe('findEditTarget', () => {
  it('prefers an exact match', () => {
    expect(findEditTarget('a b c', 'b')).toEqual({ kind: 'exact', start: 2, end: 3 });
  });

  it('reports several exact matches', () => {
    expect(findEditTarget('a a', 'a')).toEqual({ kind: 'multiple', count: 2 });
  });

  it('ignores quote and dash style', () => {
    const text = 'It’s “fine” — really.';
    const m = findEditTarget(text, `It's "fine" - really.`);
    expect(m).toMatchObject({ kind: 'loose' });
    if (m.kind === 'loose') expect(text.slice(m.start, m.end)).toBe(text);
  });

  it('treats "--" and an em dash alike', () => {
    const text = 'wait—no';
    const m = findEditTarget(text, 'wait--no');
    expect(m).toMatchObject({ kind: 'loose', start: 0, end: text.length });
  });

  it('ignores trailing spaces, blank lines and surrounding whitespace', () => {
    const text = 'One.  \n\n\nTwo.\nThree.';
    const m = findEditTarget(text, '\nOne.\nTwo.\n');
    expect(m).toMatchObject({ kind: 'loose' });
    if (m.kind === 'loose') expect(text.slice(m.start, m.end)).toBe('One.  \n\n\nTwo.');
  });

  it('maps an ellipsis to three dots', () => {
    const text = 'And then… silence.';
    const m = findEditTarget(text, 'And then... silence.');
    expect(m).toMatchObject({ kind: 'loose', start: 0, end: text.length });
  });

  it('refuses a loose match that is not unique', () => {
    expect(findEditTarget('“hi” and “hi”', '"hi"')).toEqual({ kind: 'multiple', count: 2 });
  });

  it('finds nothing for different words or a blank old_string', () => {
    expect(findEditTarget('the cat sat', 'the dog sat')).toEqual({ kind: 'none' });
    expect(findEditTarget('text', '   ')).toEqual({ kind: 'none' });
  });
});

describe('trimReplacementLikeOld', () => {
  it('drops whitespace the old string had around it', () => {
    expect(trimReplacementLikeOld('\nold\n', '\nnew\n')).toBe('new');
    expect(trimReplacementLikeOld('old', ' new ')).toBe(' new ');
  });
});

describe('closestPassage', () => {
  const content = 'Alpha line here.\n\nThe boy approached the table slowly.\nHe knelt.\n\nOmega line.';

  it('returns the best-matching run of lines', () => {
    expect(closestPassage(content, 'The boy walked to the table slowly.\nHe kneeled.')).toBe(
      'The boy approached the table slowly.\nHe knelt.',
    );
  });

  it('returns null when nothing is close', () => {
    expect(closestPassage(content, 'Completely unrelated words everywhere.')).toBeNull();
  });
});

describe('dash spacing', () => {
  it('ignores spaces around a dash on either side', () => {
    const text = 'Stop—now. Or not — later.';
    expect(findEditTarget(text, 'Stop -- now.')).toMatchObject({ kind: 'loose', start: 0, end: 9 });
    const m = findEditTarget(text, 'not-later');
    expect(m).toMatchObject({ kind: 'loose' });
    if (m.kind === 'loose') expect(text.slice(m.start, m.end)).toBe('not — later');
  });

  it('keeps a list dash after a line break separate from the indentation span', () => {
    const text = 'Intro\n  - item one\n';
    const m = findEditTarget(text, 'Intro\n- item one');
    expect(m).toMatchObject({ kind: 'loose' });
    if (m.kind === 'loose') expect(text.slice(m.start, m.end)).toBe('Intro\n  - item one');
  });
});

describe('LaTeX symbols in old_string', () => {
  it('match the plain characters in the file', () => {
    const content = 'Symptom → Response → Surge.\nNext line.';
    const match = findEditTarget(content, 'Symptom $\\rightarrow$ Response $\\rightarrow$ Surge.');
    expect(match.kind).toBe('loose');
    if (match.kind === 'loose') expect(content.slice(match.start, match.end)).toBe('Symptom → Response → Surge.');
  });

  it('still match exactly when the file itself has the LaTeX', () => {
    expect(findEditTarget('From A $\\rightarrow$ B.', 'A $\\rightarrow$ B').kind).toBe('exact');
  });
});

