import { describe, expect, it } from 'vitest';
import { closestPassage, copyDifferences, doubledParagraphs, findEditTarget, trimReplacementLikeOld } from './editMatch';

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


describe('a long passage copied almost exactly', () => {
  // About 120 words: the size of passage a local model replaces whole and can't copy exactly.
  const sentence = (n: number): string => `Sentence ${n} walks the corridor past the lab where the light falls on the bench and the jars wait in rows (row ${n}).`;
  const passage = Array.from({ length: 6 }, (_, i) => sentence(i + 1)).join(' ');
  const file = `Before it all.\n\n${passage}\n\nAfter it all.\n`;

  it('is found when a word or two differ, and the whole passage in the file is the span', () => {
    const copy = passage.replace('Sentence 3 walks the corridor', 'Sentence 3 walks corridor');
    const m = findEditTarget(file, copy);
    expect(m).toMatchObject({ kind: 'near', differences: 1 });
    if (m.kind === 'near') expect(file.slice(m.start, m.end)).toBe(passage);
  });

  it('is not found when too much differs', () => {
    const copy = passage.replace(/the jars wait in rows/g, 'the bottles stand in lines');
    expect(findEditTarget(file, copy).kind).toBe('none');
  });

  it('is not found for a short passage, or when its first words are in the file twice', () => {
    expect(findEditTarget(file, sentence(3).replace('the corridor', 'corridor')).kind).toBe('none');
    const twice = `${passage}\n\n${passage.slice(0, 80)}\n`;
    expect(findEditTarget(twice, passage.replace('Sentence 3 walks the', 'Sentence 3 walks')).kind).toBe('none');
  });

  it('lists where a failed copy differs from the file: a dropped word, a paragraph left out', () => {
    const extra = 'A paragraph the author added by hand.';
    const withExtra = file.replace(sentence(4), `${extra} ${sentence(4)}`);
    const copy = passage.replace('Sentence 2 walks the corridor', 'Sentence 2 walks corridor');
    const hint = copyDifferences(withExtra, copy);
    expect(hint).toContain("isn't an exact copy of it. Where they differ:");
    expect(hint).toContain('(1) after "…1). Sentence 2 walks", the file has "the", which yours leaves out');
    expect(hint).toContain(`(2) after "…in rows (row 3).", the file has "${extra}", which yours leaves out`);
    expect(hint).not.toContain('(3)');
    expect(copyDifferences(file, 'Nothing like it at all, not anywhere in the file, not one word of it here, nor there, nor anywhere.')).toBeNull();
  });

  it('counts the differences it leaves out, and shows words the copy has that the file does not', () => {
    const copy = passage.replace(/the light falls/g, 'the light softly falls');
    const hint = copyDifferences(file, copy);
    expect(hint).toContain('Where they differ (and 3 more):');
    expect(hint).toContain('(1) after "…lab where the light", yours has "softly", which the file doesn\'t');
  });
});

describe('doubledParagraphs', () => {
  const closing = '"Okay, Hana. We\'ll go out and compare notes."';
  const before = `"Let me show you," she said.\n\nA paragraph the author added by hand.\n\n${closing}\n\nThe bell rang.\n`;

  it("names an edge paragraph of the new text that now sits twice, close together", () => {
    const replacement = `"Let me show you how," she said, softer now.\n\n${closing}`;
    const after = before.replace('"Let me show you," she said.', replacement);
    expect(doubledParagraphs(before, after, replacement)).toEqual([closing]);
  });

  it('leaves alone a paragraph kept as it was, one already there twice, and short lines', () => {
    const kept = `${closing}\n\nThe bell rang, and rang again.`;
    expect(doubledParagraphs(before, before.replace(`${closing}\n\nThe bell rang.`, kept), kept)).toEqual([]);
    const twice = `${closing}\n\nMiddle.\n\n${closing}\n`;
    const replacement = `${closing}\n\nMiddle, changed.`;
    expect(doubledParagraphs(twice, twice.replace(`${closing}\n\nMiddle.`, replacement), replacement)).toEqual([]);
    const short = `Yes.\n\nNo.\n\nYes.`;
    expect(doubledParagraphs('Yes.\n\nNo.', short, short)).toEqual([]);
  });
});
