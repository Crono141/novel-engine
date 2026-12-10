import { afterEach, describe, expect, it } from 'vitest';
import { findMatches, proseFindAdapter, textareaFindAdapter } from './find';

afterEach(() => {
  document.body.innerHTML = '';
});

describe('findMatches', () => {
  it('finds plain text, ignoring case unless asked', () => {
    expect(findMatches('Kaori met kaori. KAORI!', 'kaori', { caseSensitive: false })).toEqual([[0, 5], [10, 15], [17, 22]]);
    expect(findMatches('Kaori met kaori.', 'kaori', { caseSensitive: true })).toEqual([[10, 15]]);
  });

  it('treats the search as text, not a pattern', () => {
    expect(findMatches('a.b axb (c)', 'a.b', { caseSensitive: false })).toEqual([[0, 3]]);
    expect(findMatches('a.b axb (c)', '(c)', { caseSensitive: false })).toEqual([[8, 11]]);
    expect(findMatches('anything', '', { caseSensitive: false })).toEqual([]);
  });
});

function prose(html: string): { root: HTMLElement; scroller: HTMLElement } {
  const scroller = document.createElement('div');
  scroller.innerHTML = `<div data-prose-root>${html}</div>`;
  document.body.appendChild(scroller);
  return { root: scroller.firstElementChild as HTMLElement, scroller };
}

describe('proseFindAdapter (Reader)', () => {
  it('finds words split across formatting, but never across paragraphs', () => {
    const { root, scroller } = prose('<p>Kao<em>ri</em> ran.</p><p>Then Kaori</p><p>slept.</p>');
    const find = proseFindAdapter(root, scroller);
    expect(find.find('kaori', { caseSensitive: false })).toBe(2);
    expect(find.find('Kaori slept', { caseSensitive: false })).toBe(0);
  });

  it('starts from where the selection was', () => {
    const { root, scroller } = prose('<p>one two one</p><p>one</p>');
    const find = proseFindAdapter(root, scroller);
    find.find('one', { caseSensitive: false });
    const text = root.querySelector('p')!.firstChild!;
    expect(find.nearest({ node: text, offset: 4 })).toBe(1);
    expect(find.nearest({ node: root.children[1].firstChild!, offset: 0 })).toBe(2);
  });

  it('leaves the match selected when the bar closes, and cannot replace in the Reader', () => {
    const { root, scroller } = prose('<p>alpha beta</p>');
    const find = proseFindAdapter(root, scroller);
    find.find('beta', { caseSensitive: false });
    find.selectMatch(0);
    expect(window.getSelection()?.toString()).toBe('beta');
    expect(find.canReplace()).toBe(false);
  });
});

describe('textareaFindAdapter (RAW)', () => {
  function box(value: string): HTMLTextAreaElement {
    const host = document.createElement('div');
    const ta = document.createElement('textarea');
    ta.value = value;
    host.appendChild(ta);
    document.body.appendChild(host);
    return ta;
  }

  it('draws every match on an overlay, and removes it when done', () => {
    const ta = box('one two one\n\none');
    const find = textareaFindAdapter(ta);
    expect(find.find('one', { caseSensitive: false })).toBe(3);
    find.show(1);
    const marks = [...document.querySelectorAll('[data-find-overlay] mark')];
    expect(marks.map((m) => m.className)).toEqual(['ne-find-match', 'ne-find-current', 'ne-find-match']);
    find.clear();
    expect(document.querySelector('[data-find-overlay]')).toBeNull();
  });

  it('replaces one match or all of them, and starts from the caret', () => {
    const ta = box('cat dog cat dog cat');
    let edits = 0;
    ta.addEventListener('input', () => edits++);
    const find = textareaFindAdapter(ta);
    find.find('cat', { caseSensitive: false });
    expect(find.nearest({ textOffset: 5 })).toBe(1);
    find.replace(1, 'cow');
    expect(ta.value).toBe('cat dog cow dog cat');
    find.find('cat', { caseSensitive: false });
    expect(find.replaceAll('emu')).toBe(2);
    expect(ta.value).toBe('emu dog cow dog emu');
    expect(edits).toBe(2); // each went through an input event (the editor sees it as typing)
  });

  it("doesn't replace in a read-only box (an agent is working)", () => {
    const ta = box('cat');
    ta.readOnly = true;
    const find = textareaFindAdapter(ta);
    find.find('cat', { caseSensitive: false });
    expect(find.canReplace()).toBe(false);
    expect(find.replaceAll('dog')).toBe(0);
    expect(ta.value).toBe('cat');
  });
});
