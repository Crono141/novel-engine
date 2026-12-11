import { describe, it, expect } from 'vitest';
import { readerCoverNote } from './readerCover';

describe('readerCoverNote', () => {
  it('lists title, genre (with subgenre), audience and comp titles — never the author', () => {
    const note = readerCoverNote(JSON.stringify({
      title: 'The Sweet Scent', author: 'Joel', genre: 'Literary Erotica', subgenre: 'Speculative coming-of-age',
      audience: 'Adult', comp_titles: ['Convenience Store Woman', 'Brave New World'],
    }));
    expect(note).toContain('## On the Cover');
    expect(note).toContain('- **Title:** The Sweet Scent');
    expect(note).toContain('- **Genre:** Literary Erotica — Speculative coming-of-age');
    expect(note).toContain('- **Audience:** Adult');
    expect(note).toContain('- **Comparable titles:** Convenience Store Woman, Brave New World');
    expect(note).not.toContain('Joel');
  });

  it('skips missing or blank fields', () => {
    const note = readerCoverNote(JSON.stringify({ title: 'Only Title', genre: '  ', comp_titles: [] }));
    expect(note).toContain('- **Title:** Only Title');
    expect(note).not.toContain('Genre');
    expect(note).not.toContain('Comparable');
  });

  it('returns nothing for bad JSON or an empty object', () => {
    expect(readerCoverNote('{not json')).toBe('');
    expect(readerCoverNote('null')).toBe('');
    expect(readerCoverNote('{}')).toBe('');
  });
});
