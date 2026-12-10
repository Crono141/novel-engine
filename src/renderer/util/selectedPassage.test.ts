import { afterEach, describe, expect, it } from 'vitest';
import { caretInside, readSelectedPassage } from './selectedPassage';

afterEach(() => {
  document.body.innerHTML = '';
  window.getSelection()?.removeAllRanges();
});

function proseView(paragraphs: string[]): HTMLElement {
  const view = document.createElement('div');
  view.innerHTML = `<div data-scroll-root><div data-prose-root>${paragraphs.map((p) => `<p>${p}</p>`).join('')}</div></div>`;
  document.body.appendChild(view);
  return view;
}

describe('readSelectedPassage', () => {
  it('reads a Reader/Editor selection as its blocks and text', () => {
    const view = proseView(['One.', 'Two is here.', 'Three.', 'Four.']);
    const ps = view.querySelectorAll('p');
    const range = document.createRange();
    range.setStart(ps[1].firstChild!, 4);
    range.setEnd(ps[2].firstChild!, 5);
    window.getSelection()!.addRange(range);

    const found = readSelectedPassage(view, 'chapters/02-x/draft.md', 'Ch 2 — X');
    expect(found?.passage).toEqual({
      path: 'chapters/02-x/draft.md', chapterTitle: 'Ch 2 — X', startBlock: 1, endBlock: 2, blockCount: 4, selectedText: 'is here.Three',
    });
    expect(found?.range).not.toBeNull();
  });

  it('reads a RAW selection as Markdown lines mapped to blocks', () => {
    const view = document.createElement('div');
    const ta = document.createElement('textarea');
    ta.setAttribute('data-scroll-root', '');
    ta.value = '# Title\n\nFirst para.\n\nSecond para.\n\nThird.';
    view.appendChild(ta);
    document.body.appendChild(view);
    ta.focus();
    ta.setSelectionRange(ta.value.indexOf('Second'), ta.value.indexOf('Third') + 5);

    expect(readSelectedPassage(view, 'p.md', 'T')?.passage).toMatchObject({ startBlock: 2, endBlock: 3, blockCount: 4, selectedText: 'Second para.\n\nThird' });
  });

  it('ignores selections outside the chapter and empty ones', () => {
    const view = proseView(['One.']);
    const other = document.createElement('p');
    other.textContent = 'Chat history.';
    document.body.appendChild(other);
    const range = document.createRange();
    range.selectNodeContents(other);
    window.getSelection()!.addRange(range);
    expect(readSelectedPassage(view, 'p.md', 'T')).toBeNull();
    expect(caretInside(view)).toBe(false);
  });
});
