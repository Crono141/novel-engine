import { describe, expect, it } from 'vitest';
import { applyScrollAnchor, captureScrollAnchor, markdownBlockStartLines } from './scrollAnchor';

describe('markdownBlockStartLines', () => {
  it('splits paragraphs on blank lines and makes headings their own blocks', () => {
    const md = ['# Chapter One', 'First line of para one.', 'Still para one.', '', 'Para two.', '', '* * *', '', 'Para three.'].join('\n');
    expect(markdownBlockStartLines(md)).toEqual([0, 1, 4, 6, 8]);
  });

  it('keeps fenced code and Pandoc fenced divs as one block, blank lines and all', () => {
    const md = ['Intro.', '', '::: {.center}', 'Centered.', '', 'Still centered.', ':::', '', '```', 'code', '', 'more', '```', '', 'After.'].join('\n');
    expect(markdownBlockStartLines(md)).toEqual([0, 2, 8, 14]);
  });
});

/** A view with a scroller and prose blocks of known heights (jsdom has no layout, so rects are faked). */
function fakeProseView(heights: number[], scrollTop: number) {
  const view = document.createElement('div');
  const scroller = document.createElement('div');
  scroller.setAttribute('data-scroll-root', '');
  const root = document.createElement('div');
  root.setAttribute('data-prose-root', '');
  scroller.appendChild(root);
  view.appendChild(scroller);
  let y = 0;
  const tops = heights.map((h) => { const t = y; y += h; return t; });
  heights.forEach((h, i) => {
    const el = document.createElement('p');
    el.getBoundingClientRect = () => ({ top: tops[i] - scroller.scrollTop, bottom: tops[i] + h - scroller.scrollTop, height: h } as DOMRect);
    root.appendChild(el);
  });
  scroller.getBoundingClientRect = () => ({ top: 0 } as DOMRect);
  Object.defineProperty(scroller, 'clientWidth', { value: 600 });
  Object.defineProperty(scroller, 'clientHeight', { value: 400 });
  scroller.scrollTop = scrollTop;
  return view;
}

describe('captureScrollAnchor / applyScrollAnchor (prose views)', () => {
  it('captures the top-most visible block and how far into it the view is', () => {
    const reader = fakeProseView([100, 200, 100, 300], 150); // halfway into the 2nd block... 50px of 200
    expect(captureScrollAnchor(reader)).toEqual({ block: 1, blocks: 4, fraction: 0.25 });
  });

  it('restores the same block at the top in a view with a different layout', () => {
    const editor = fakeProseView([140, 260, 130, 400], 0); // wider column, different heights
    expect(applyScrollAnchor(editor, { block: 1, blocks: 4, fraction: 0.25 })).toBe(true);
    const scroller = editor.querySelector('[data-scroll-root]') as HTMLElement;
    expect(scroller.scrollTop).toBe(140 + 0.25 * 260);
  });

  it('maps proportionally when the two views count blocks differently', () => {
    const view = fakeProseView([100, 100, 100, 100, 100, 100, 100, 100], 0);
    applyScrollAnchor(view, { block: 2, blocks: 4, fraction: 0 }); // half-way → block 4 of 8
    expect((view.querySelector('[data-scroll-root]') as HTMLElement).scrollTop).toBe(400);
  });

  it('reports the top when the view is not scrolled, and "not ready" for an empty view', () => {
    expect(captureScrollAnchor(fakeProseView([100, 100], 0))).toEqual({ block: 0, blocks: 1, fraction: 0 });
    expect(applyScrollAnchor(fakeProseView([], 0), { block: 3, blocks: 5, fraction: 0.5 })).toBe(false);
  });

  it("treats an editor's room for the header ribbon as its top, so the text lines up with the Reader's", () => {
    const editor = fakeProseView([100, 100], 120);
    const scroller = editor.querySelector('[data-scroll-root]') as HTMLElement;
    scroller.dataset.scrollInset = '120';
    expect(captureScrollAnchor(editor)).toEqual({ block: 0, blocks: 1, fraction: 0 }); // scrolled by just the ribbon: the top
    scroller.scrollTop = 0;
    applyScrollAnchor(editor, { block: 0, blocks: 1, fraction: 0 });
    expect(scroller.scrollTop).toBe(120);
  });
});
