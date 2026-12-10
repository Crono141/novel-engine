import { describe, expect, it } from 'vitest';
import {
  bodyNumberWidth,
  chapterNameFromTempFolder,
  formatChapterFolder,
  humanizeSlug,
  numberSection,
  numberToWords,
  parseChapterFolder,
  renumberChapterHeading,
  replaceFirstHeading,
  rewriteChapterRefs,
  sectionStart,
  slugifyTitle,
  wordsToNumber,
} from './chapterLayout';

describe('chapter folder names', () => {
  it('parses front matter, story chapters and back matter', () => {
    expect(parseChapterFolder('00-0-copyright')).toMatchObject({ section: 'front', number: 0, fixed: true });
    expect(parseChapterFolder('00-1-dedication')).toMatchObject({ section: 'front', number: 1, fixed: true });
    expect(parseChapterFolder('00-2-epigraph')).toMatchObject({ section: 'front', number: 2, titleSlug: 'epigraph', fixed: false });
    expect(parseChapterFolder('03-the-storm')).toMatchObject({ section: 'body', number: 3, titleSlug: 'the-storm' });
    expect(parseChapterFolder('z1-afterword')).toMatchObject({ section: 'back', number: 1, titleSlug: 'afterword' });
    expect(parseChapterFolder('Z2-notes')).toMatchObject({ section: 'back', number: 2 });
    expect(parseChapterFolder('loose-folder')).toBeNull();
    // Older books: 00-copyright and 01-dedication are fixed front matter, not chapters 0 and 1.
    expect(parseChapterFolder('00-copyright')).toMatchObject({ section: 'front', number: 0, fixed: true });
    expect(parseChapterFolder('01-dedication')).toMatchObject({ section: 'front', number: 1, fixed: true });
    expect(parseChapterFolder('01-dedications-galore')).toMatchObject({ section: 'body', number: 1 });
  });

  it('formats and numbers sections', () => {
    expect(formatChapterFolder('front', 2, 'epigraph')).toBe('00-2-epigraph');
    expect(formatChapterFolder('back', 0, 'afterword')).toBe('z0-afterword');
    expect(formatChapterFolder('body', 7, 'x')).toBe('07-x');
    expect(numberSection('body', ['a', 'b'], 2)).toEqual(['02-a', '03-b']);
    expect(numberSection('body', Array(100).fill('x'), 1).at(-1)).toBe('100-x');
    expect(bodyNumberWidth(5)).toBe(2);
  });

  it('starts numbering where the book already does', () => {
    expect(sectionStart('body', [2, 3, 5])).toBe(2);
    expect(sectionStart('body', [])).toBe(1);
    expect(sectionStart('front', [2])).toBe(2);
    expect(sectionStart('back', [3])).toBe(0);
  });

  it('slugifies and humanizes titles', () => {
    expect(slugifyTitle('  The Fever — Part Two! ')).toBe('the-fever-part-two');
    expect(slugifyTitle('Café')).toBe('cafe');
    expect(slugifyTitle('!!!')).toBe('');
    expect(humanizeSlug('the-fever')).toBe('The Fever');
  });
});

describe('rewriteChapterRefs', () => {
  it('swaps names in one pass and leaves look-alikes alone', () => {
    const text = '@chapters/03-a/draft.md then 04-b and 03-a-2 and x03-a';
    expect(rewriteChapterRefs(text, { '03-a': '04-a', '04-b': '03-b' })).toBe(
      '@chapters/04-a/draft.md then 03-b and 03-a-2 and x03-a',
    );
  });

  it('prefers the longest match and ignores identity/empty maps', () => {
    expect(rewriteChapterRefs('03-a-2', { '03-a': 'X', '03-a-2': 'Y' })).toBe('Y');
    expect(rewriteChapterRefs('03-a', { '03-a': '03-a' })).toBe('03-a');
    expect(rewriteChapterRefs('', { a: 'b' })).toBe('');
  });
});

describe('number words', () => {
  it('converts both ways for 1–99', () => {
    expect(numberToWords(3)).toBe('three');
    expect(numberToWords(21)).toBe('twenty-one');
    expect(numberToWords(40)).toBe('forty');
    expect(numberToWords(21, ' ')).toBe('twenty one');
    expect(numberToWords(0)).toBeNull();
    expect(numberToWords(100)).toBeNull();
    expect(wordsToNumber('Twenty-One')).toBe(21);
    expect(wordsToNumber('twenty one')).toBe(21);
    expect(wordsToNumber('THIRTY')).toBe(30);
    expect(wordsToNumber('saturation')).toBeNull();
    expect(wordsToNumber('one two three')).toBeNull();
    expect(wordsToNumber('twenty twenty')).toBeNull();
  });
});

describe('renumberChapterHeading', () => {
  const from = { folderNumber: 3, ordinal: 3 };
  const to = { folderNumber: 5, ordinal: 5 };

  it('keeps words vs digits, casing and the rest of the heading', () => {
    expect(renumberChapterHeading('# Chapter Three: Saturation\n\nText', from, to)).toEqual({
      before: '# Chapter Three: Saturation',
      after: '# Chapter Five: Saturation',
    });
    expect(renumberChapterHeading('## Chapter 3\n', from, to)?.after).toBe('## Chapter 5');
    expect(renumberChapterHeading('# CHAPTER THREE — Storm', from, to)?.after).toBe('# CHAPTER FIVE — Storm');
    expect(renumberChapterHeading('# chapter three', from, to)?.after).toBe('# chapter five');
    expect(renumberChapterHeading('# Chapter 03', from, to)?.after).toBe('# Chapter 05');
    expect(renumberChapterHeading('# Chapter Three The Light', from, to)?.after).toBe('# Chapter Five The Light');
  });

  it('handles compound number words and their joiner', () => {
    const f = { folderNumber: 21, ordinal: 21 };
    const t = { folderNumber: 22, ordinal: 22 };
    expect(renumberChapterHeading('# Chapter Twenty-One', f, t)?.after).toBe('# Chapter Twenty-Two');
    expect(renumberChapterHeading('# Chapter twenty one', f, t)?.after).toBe('# Chapter twenty two');
  });

  it('matches the place in the book when folders start at 02', () => {
    const f = { folderNumber: 4, ordinal: 3 };
    const t = { folderNumber: 6, ordinal: 5 };
    expect(renumberChapterHeading('# Chapter Three', f, t)?.after).toBe('# Chapter Five');
    expect(renumberChapterHeading('# Chapter 4', f, t)?.after).toBe('# Chapter 6');
  });

  it('leaves other headings alone', () => {
    expect(renumberChapterHeading('# Saturation\n## Chapter 3', from, to)).toBeNull();
    expect(renumberChapterHeading('# Chapter Seven', from, to)).toBeNull();
    expect(renumberChapterHeading('# Chapter Saturation', from, to)).toBeNull();
    expect(renumberChapterHeading('No heading at all', from, to)).toBeNull();
    expect(renumberChapterHeading('# Chapter 3', from, from)).toBeNull();
    expect(renumberChapterHeading('# Chapter Three', from, { folderNumber: 120, ordinal: 120 })).toBeNull();
  });

  it('only replaces a first heading that is still as expected', () => {
    expect(replaceFirstHeading('# Chapter 5\n\nBody', '# Chapter 5', '# Chapter 3')).toBe('# Chapter 3\n\nBody');
    expect(replaceFirstHeading('# Chapter 6\n\nBody', '# Chapter 5', '# Chapter 3')).toBeNull();
    expect(replaceFirstHeading('Body', '# Chapter 5', '# Chapter 3')).toBeNull();
  });
});

describe('chapterNameFromTempFolder', () => {
  it('reads both leftover formats and refuses anything else', () => {
    expect(chapterNameFromTempFolder('.restructure-mxh5bola-2-1-02-the-return')).toBe('02-the-return');
    expect(chapterNameFromTempFolder('.restructure-mxh5bola-1-0-00-2-epigraph')).toBe('00-2-epigraph');
    expect(chapterNameFromTempFolder('.restructure-mxh4nixc-1-03-the-storm')).toBe('03-the-storm');
    expect(chapterNameFromTempFolder('.restructure-mxh4nixc-1-00-2-epigraph')).toBe('00-2-epigraph');
    expect(chapterNameFromTempFolder('.restructure-mxh4nixc-1-z0-afterword')).toBe('z0-afterword');
    expect(chapterNameFromTempFolder('.restructure-mxh4nixc-1-10-tenth')).toBe('10-tenth');
    // "12-3-body-count" is an early-format destination, not current-format i=12 + "3-body-count".
    expect(chapterNameFromTempFolder('.restructure-s-1-12-3-body-count')).toBe('12-3-body-count');
    expect(chapterNameFromTempFolder('.restructure-s-1-0-01-dedication')).toBe('01-dedication');
    expect(chapterNameFromTempFolder('.restructure-what')).toBeNull();
    expect(chapterNameFromTempFolder('03-the-storm')).toBeNull();
  });
});

