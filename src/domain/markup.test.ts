import { describe, expect, it } from 'vitest';
import {
  LATEST_MARKUP_ONLY,
  foldEarlierMarkups,
  foldedMarkupNote,
  isMarkupChapterSlug,
  locateQuote,
  markupHandoff,
  markupHandoffMode,
  markupPathFor,
  parseMarkup,
  placeComments,
  readableText,
  serializeMarkup,
  type MarkupComment,
} from './markup';

const comment = (over: Partial<MarkupComment>): MarkupComment => ({
  id: 'c', note: 'note', quote: '', before: '', after: '', createdAt: '2026-12-17T00:00:00Z', ...over,
});

describe('markup file', () => {
  it('lives in the chapter folder', () => {
    expect(markupPathFor('04-return')).toBe('chapters/04-return/markup.json');
  });

  it('only accepts plain chapter folder names', () => {
    expect(isMarkupChapterSlug('04-return')).toBe(true);
    expect(isMarkupChapterSlug('../x')).toBe(false);
    expect(isMarkupChapterSlug('a/b')).toBe(false);
    expect(isMarkupChapterSlug('.restructure')).toBe(false);
    expect(isMarkupChapterSlug('')).toBe(false);
  });

  it('round-trips, and treats a damaged file as no comments', () => {
    const markup = { comments: [comment({ id: 'a', quote: 'q', sentAt: 't', sentTo: 'Verity' })] };
    expect(parseMarkup(serializeMarkup(markup))).toEqual(markup);
    expect(parseMarkup('{oops')).toEqual({ comments: [] });
    expect(parseMarkup(null)).toEqual({ comments: [] });
    expect(parseMarkup('{"comments":[{"id":1},{"id":"b","note":"n"}]}').comments.map((c) => c.id)).toEqual(['b']);
  });
});

describe('locateQuote', () => {
  const text = 'He said no. She said no. Then the door opened.';

  it('finds a passage, and picks the right one of a repeated phrase by its surroundings', () => {
    expect(locateQuote(text, { quote: 'said no.', before: 'He ', after: ' She' })).toEqual([3, 11]);
    expect(locateQuote(text, { quote: 'said no.', before: 'no. She ', after: ' Then' })).toEqual([16, 24]);
  });

  it('ignores differences in line breaks and spacing', () => {
    expect(locateQuote(text, { quote: 'no.\n\nThen  the', before: '', after: '' })).toEqual([21, 33]);
  });

  it('returns null when the passage was rewritten, or for a whole-chapter note', () => {
    expect(locateQuote(text, { quote: 'the window opened', before: '', after: '' })).toBeNull();
    expect(locateQuote(text, { quote: '', before: '', after: '' })).toBeNull();
  });
});

describe('placeComments', () => {
  it('puts whole-chapter notes first, then reading order, then changed passages', () => {
    const text = 'Alpha beta. Gamma delta.';
    const placed = placeComments(text, [
      comment({ id: 'late', quote: 'Gamma' }),
      comment({ id: 'gone', quote: 'Omega' }),
      comment({ id: 'early', quote: 'Alpha' }),
      comment({ id: 'whole' }),
    ]);
    expect(placed.map((p) => p.comment.id)).toEqual(['whole', 'early', 'late', 'gone']);
    expect(placed.map((p) => p.changed)).toEqual([false, false, false, true]);
  });
});

describe('readableText', () => {
  it('drops Markdown marks so a passage read on screen is found in the file', () => {
    const md = '# Ten\n\nShe *never* said\nit.\n\n> **Run,** she wrote.\n\n[low]{.underline} \\*star\\*';
    expect(readableText(md)).toBe('Ten She never said it. Run, she wrote. low *star*');
  });
});

describe('markupHandoff', () => {
  const placed = placeComments('One two three. Four five.', [
    comment({ id: 'a', quote: 'Four five.', note: 'Too\nflat.' }),
    comment({ id: 'b', note: 'Mara is older than Jon.' }),
    comment({ id: 'c', quote: 'Six seven', note: 'Cut?' }),
  ]);

  it('numbers every comment with its passage, and flags passages that changed', () => {
    const message = markupHandoff({ chapterTitle: 'Ch 4 — Return', chapterPath: 'chapters/04-return/draft.md', comments: placed, mode: 'revise' });
    expect(message).toContain('Markup on Ch 4 — Return: 3 comments, to revise. (Sent by the app.)');
    expect(message).toContain('1. On the whole chapter: Mara is older than Jon.');
    expect(message).toContain('2. On "Four five.": Too flat.');
    expect(message).toMatch(/3\. On "Six seven" \(this passage has changed[^)]*\): Cut\?/);
    expect(message).toContain('backing docs');
    expect(message).toContain('just a reminder for me');
    expect(message).not.toContain("Don't change any files");
    expect(message).toContain(LATEST_MARKUP_ONLY);
  });

  it('a discussion changes nothing', () => {
    const message = markupHandoff({ chapterTitle: 'Ch 4', chapterPath: 'p', comments: placed.slice(0, 1), mode: 'discuss' });
    expect(message).toContain('1 comment, to discuss.');
    expect(message).toContain("Don't change any files yet.");
    expect(message).toContain(LATEST_MARKUP_ONLY);
  });

  it('shortens a very long passage', () => {
    const long = 'word '.repeat(200).trim();
    const message = markupHandoff({
      chapterTitle: 'Ch 1', chapterPath: 'p', mode: 'revise',
      comments: placeComments(long, [comment({ quote: long })]),
    });
    expect(message).toContain(' … ');
    expect(message.length).toBeLessThan(long.length + 2000);
  });

  it("carries the author's own note first, quoted, and is still recognised", () => {
    const message = markupHandoff({
      chapterTitle: 'Ch 4', chapterPath: 'p', comments: placed, mode: 'discuss',
      authorNote: '  Only 2 and 3 matter.\nLeave the rest.  ',
    });
    expect(message).toContain('My note with the markup (read it first');
    expect(message).toContain('> Only 2 and 3 matter.\n> Leave the rest.');
    expect(message.indexOf('Only 2 and 3')).toBeLessThan(message.indexOf('1. On the whole chapter'));
    expect(markupHandoffMode(message)).toBe('discuss');
    // No note: no empty section.
    expect(markupHandoff({ chapterTitle: 'Ch 4', chapterPath: 'p', comments: placed, mode: 'discuss', authorNote: '  ' })).not.toContain('My note');
  });

  it('is recognised again from the message, with its kind', () => {
    const revise = markupHandoff({ chapterTitle: 'Ch 4', chapterPath: 'p', comments: placed, mode: 'revise' });
    const discuss = markupHandoff({ chapterTitle: 'Ch 4', chapterPath: 'p', comments: placed, mode: 'discuss' });
    expect(markupHandoffMode(revise)).toBe('revise');
    expect(markupHandoffMode(discuss)).toBe('discuss');
    expect(markupHandoffMode('Markup on Ch 4 is great')).toBeNull();
  });
});

describe('foldEarlierMarkups', () => {
  const send = (title: string, path: string, notes: string[], mode: 'discuss' | 'revise' = 'revise') =>
    markupHandoff({
      chapterTitle: title,
      chapterPath: path,
      mode,
      comments: notes.map((note, i) => ({ comment: comment({ id: `c${i}`, note }), at: null, changed: false })),
    });

  it('keeps only the newest markup on a chapter in full', () => {
    const first = send('Ch 4', 'chapters/04-return/draft.md', ['old one', 'old two']);
    const second = send('Ch 4', 'chapters/04-return/draft.md', ['new one']);
    const out = foldEarlierMarkups([
      { role: 'user', content: first },
      { role: 'assistant', content: 'Done.' },
      { role: 'user', content: second },
      { role: 'assistant', content: 'Done again.' },
      { role: 'user', content: 'You missed one.' },
    ]);
    expect(out[0].content).toBe(foldedMarkupNote('Ch 4', 2));
    expect(out[0].content).not.toContain('old one');
    expect(out.slice(1).map((m) => m.content)).toEqual(['Done.', second, 'Done again.', 'You missed one.']);
  });

  it('leaves a markup alone when it is the only one on its chapter', () => {
    const ch4 = send('Ch 4', 'chapters/04-return/draft.md', ['four']);
    const ch5 = send('Ch 5', 'chapters/05-next/draft.md', ['five']);
    const messages = [{ role: 'user', content: ch4 }, { role: 'user', content: ch5 }];
    expect(foldEarlierMarkups(messages)).toEqual(messages);
  });

  it('folds a discussed markup once the chapter is marked up again, and keeps other fields', () => {
    const talk = send('Ch 4', 'chapters/04-return/draft.md', ['one'], 'discuss');
    const revise = send('Ch 4', 'chapters/04-return/draft.md', ['one'], 'revise');
    const out = foldEarlierMarkups([
      { role: 'user', content: talk, id: 'a' },
      { role: 'user', content: revise, id: 'b' },
    ]);
    expect(out[0]).toEqual({ role: 'user', content: foldedMarkupNote('Ch 4', 1), id: 'a' });
    expect(out[1].content).toBe(revise);
  });

  it('ignores a reply that quotes a markup', () => {
    const quoted = send('Ch 4', 'chapters/04-return/draft.md', ['one']);
    const messages = [
      { role: 'assistant', content: quoted },
      { role: 'user', content: send('Ch 4', 'chapters/04-return/draft.md', ['two']) },
    ];
    expect(foldEarlierMarkups(messages)).toEqual(messages);
  });
});
