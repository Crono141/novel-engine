/**
 * Find (and replace) within the chapter on screen: the Reader, the Editor or
 * RAW. Each view gets an adapter; the find bar talks to whichever is showing.
 *
 * Matches are plain text (no patterns), case-insensitive unless asked, and
 * never span two paragraphs.
 */

export type FindOptions = { caseSensitive: boolean };

/** Where the selection was when find opened. */
export type FindStart = { node: Node; offset: number } | { textOffset: number };

export type FindAdapter = {
  /** Find every match; returns how many. */
  find: (query: string, opts: FindOptions) => number;
  /** Highlight every match and mark `index` as current; bring it into view unless `scroll` is false (a repaint after an edit). */
  show: (index: number, scroll?: boolean) => void;
  /**
   * Where to start: the first match at or after `from` (where the selection
   * was when find opened: a DOM position, or an offset in a text box), else
   * the first one at or below the top of what's on screen.
   */
  nearest: (from?: FindStart) => number;
  /** Leave match `index` selected in the view (when the find bar closes). */
  selectMatch: (index: number) => void;
  /** Remove all highlights and listeners. */
  clear: () => void;
  /** Call `cb` when the text changes (an edit, a reload, an agent's write). */
  onChange: (cb: () => void) => () => void;
  /** Whether replace works right now (an editor, not locked). */
  canReplace: () => boolean;
  replace: (index: number, replacement: string) => void;
  /** Replace every match (one undo step); returns how many. */
  replaceAll: (replacement: string) => number;
};

/** Start/end offsets of every match of `query` in `text`. */
export function findMatches(text: string, query: string, opts: FindOptions): [number, number][] {
  if (!query) return [];
  const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), opts.caseSensitive ? 'g' : 'gi');
  const found: [number, number][] = [];
  for (let m = pattern.exec(text); m; m = pattern.exec(text)) {
    found.push([m.index, m.index + m[0].length]);
    if (m[0].length === 0) pattern.lastIndex++;
  }
  return found;
}

// ── Highlights ──────────────────────────────────────────────────────────────

export const FIND_MATCH = 'find-match';
export const FIND_CURRENT = 'find-current';

type HighlightRegistry = { set: (name: string, h: unknown) => void; delete: (name: string) => void };
type HighlightCtor = new (...ranges: Range[]) => unknown;

function paintHighlights(all: Range[], current: Range | null): void {
  const registry = (globalThis.CSS as unknown as { highlights?: HighlightRegistry } | undefined)?.highlights;
  const Highlight = (globalThis as unknown as { Highlight?: HighlightCtor }).Highlight;
  if (!registry || !Highlight) return;
  registry.set(FIND_MATCH, new Highlight(...all.filter((r) => r !== current)));
  if (current) registry.set(FIND_CURRENT, new Highlight(current));
  else registry.delete(FIND_CURRENT);
}

function clearHighlights(): void {
  const registry = (globalThis.CSS as unknown as { highlights?: HighlightRegistry } | undefined)?.highlights;
  registry?.delete(FIND_MATCH);
  registry?.delete(FIND_CURRENT);
}

/** Room covered at the top of a scroller: an editor's header ribbon (see scrollAnchor). */
function coveredTop(scroller: HTMLElement, extra: number): number {
  return (Number(scroller.dataset.scrollInset) || 0) + extra;
}

/** Scroll so a match between `top` and `bottom` (px from the scroller's visible top) is in view. */
function bringIntoView(scroller: HTMLElement, top: number, bottom: number, covered: number): void {
  const margin = 24;
  if (top >= covered + margin && bottom <= scroller.clientHeight - margin) return;
  const room = scroller.clientHeight - covered;
  scroller.scrollTop += top - (covered + Math.max(margin, room * 0.3));
}

function watchChanges(target: Node, cb: () => void, options: MutationObserverInit): () => void {
  if (typeof MutationObserver === 'undefined') return () => undefined;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const observer = new MutationObserver(() => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(cb, 60);
  });
  observer.observe(target, options);
  return () => {
    observer.disconnect();
    if (timer) clearTimeout(timer);
  };
}

// ── Rendered text: the Reader, and the Editor (ProseMirror's DOM) ──────────

/** The parts of TipTap the adapter needs (the editor instance, from the editor's own element). */
export type TiptapLike = {
  isEditable: boolean;
  view: {
    posAtDOM: (node: Node, offset: number) => number;
    dispatch: (tr: unknown) => void;
    focus: () => void;
  };
  state: { tr: { insertText: (text: string, from: number, to: number) => unknown } };
  commands: { setTextSelection: (r: { from: number; to: number }) => boolean };
};

/** Where a range is on screen (null where ranges have no layout, as in tests). */
function rectOf(r: Range): DOMRect | null {
  return typeof r.getBoundingClientRect === 'function' ? r.getBoundingClientRect() : null;
}

/** Every match in the rendered text under `root`, as DOM ranges (one paragraph at a time). */
function proseRanges(root: Element, query: string, opts: FindOptions): Range[] {
  const ranges: Range[] = [];
  for (const block of Array.from(root.children)) {
    const nodes: { node: Text; start: number }[] = [];
    let text = '';
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      nodes.push({ node: n as Text, start: text.length });
      text += (n as Text).data;
    }
    const locate = (offset: number, end: boolean): { node: Text; offset: number } => {
      // The text node containing `offset` (for an end, the one it ends in).
      let i = nodes.length - 1;
      while (i > 0 && (end ? nodes[i].start >= offset : nodes[i].start > offset)) i--;
      return { node: nodes[i].node, offset: offset - nodes[i].start };
    };
    for (const [s, e] of findMatches(text, query, opts)) {
      const a = locate(s, false);
      const b = locate(e, true);
      const range = document.createRange();
      range.setStart(a.node, a.offset);
      range.setEnd(b.node, b.offset);
      ranges.push(range);
    }
  }
  return ranges;
}

/**
 * Find in rendered prose: the Reader's text, or the Editor's (pass `editor`
 * to replace through it, as ordinary undoable edits).
 */
export function proseFindAdapter(root: Element, scroller: HTMLElement, opts: { editor?: TiptapLike; covered?: () => number } = {}): FindAdapter {
  let ranges: Range[] = [];
  let last: { query: string; opts: FindOptions } = { query: '', opts: { caseSensitive: false } };
  const covered = (): number => coveredTop(scroller, opts.covered?.() ?? 0);
  const posOf = (r: Range): { from: number; to: number } | null => {
    if (!opts.editor) return null;
    try {
      return { from: opts.editor.view.posAtDOM(r.startContainer, r.startOffset), to: opts.editor.view.posAtDOM(r.endContainer, r.endOffset) };
    } catch {
      return null;
    }
  };
  return {
    find: (query, o) => {
      last = { query, opts: o };
      ranges = proseRanges(root, query, o);
      return ranges.length;
    },
    show: (index, scroll = true) => {
      const current = ranges[index] ?? null;
      paintHighlights(ranges, current);
      const rect = current && scroll ? rectOf(current) : null;
      if (!rect) return;
      const top = scroller.getBoundingClientRect().top;
      bringIntoView(scroller, rect.top - top, rect.bottom - top, covered());
    },
    nearest: (from) => {
      if (from && 'node' in from && root.contains(from.node)) {
        const at = ranges.findIndex((r) => r.comparePoint(from.node, from.offset) <= 0);
        if (at !== -1) return at;
      }
      const visibleTop = scroller.getBoundingClientRect().top + covered();
      const i = ranges.findIndex((r) => (rectOf(r)?.bottom ?? Infinity) > visibleTop);
      return i === -1 ? 0 : i;
    },
    selectMatch: (index) => {
      const r = ranges[index];
      if (!r) return;
      const pos = posOf(r);
      if (opts.editor && pos) {
        opts.editor.commands.setTextSelection(pos);
        opts.editor.view.focus();
        return;
      }
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(r.cloneRange());
    },
    clear: () => {
      ranges = [];
      clearHighlights();
    },
    // contenteditable: the editor locks and unlocks (whether replace works).
    onChange: (cb) => watchChanges(root, cb, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['contenteditable'] }),
    canReplace: () => Boolean(opts.editor?.isEditable),
    replace: (index, replacement) => {
      const pos = ranges[index] && posOf(ranges[index]);
      if (!opts.editor?.isEditable || !pos) return;
      opts.editor.view.dispatch(opts.editor.state.tr.insertText(replacement, pos.from, pos.to));
    },
    replaceAll: (replacement) => {
      const editor = opts.editor;
      if (!editor?.isEditable) return 0;
      const positions = proseRanges(root, last.query, last.opts).map(posOf).filter((p): p is { from: number; to: number } => p !== null);
      if (positions.length === 0) return 0;
      const tr = editor.state.tr;
      for (const p of [...positions].reverse()) tr.insertText(replacement, p.from, p.to);
      editor.view.dispatch(tr);
      return positions.length;
    },
  };
}

// ── RAW: the Markdown text box ──────────────────────────────────────────────

const MIRRORED_STYLES = [
  'fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'letterSpacing', 'lineHeight', 'textTransform', 'wordSpacing',
  'textIndent', 'tabSize', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'boxSizing',
] as const;

/**
 * Find in a text box. A text box can only show its own selection, so the
 * matches are drawn on a see-through copy of its text laid exactly over it.
 * Replacing goes through the browser's editing, so Ctrl+Z undoes it.
 */
export function textareaFindAdapter(textarea: HTMLTextAreaElement): FindAdapter {
  let matches: [number, number][] = [];
  let overlay: HTMLDivElement | null = null;
  let current = -1;
  let last: { query: string; opts: FindOptions } = { query: '', opts: { caseSensitive: false } };
  const syncScroll = (): void => {
    if (overlay) overlay.scrollTop = textarea.scrollTop;
  };

  const render = (): void => {
    const host = textarea.parentElement;
    if (!host) return;
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.setAttribute('data-find-overlay', '');
      overlay.setAttribute('aria-hidden', 'true');
      if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
      host.appendChild(overlay);
      textarea.addEventListener('scroll', syncScroll);
    }
    const style = getComputedStyle(textarea);
    for (const prop of MIRRORED_STYLES) overlay.style[prop] = style[prop];
    Object.assign(overlay.style, {
      position: 'absolute',
      left: `${textarea.offsetLeft}px`,
      top: `${textarea.offsetTop}px`,
      width: `${textarea.clientWidth}px`,
      height: `${textarea.clientHeight}px`,
      overflow: 'hidden',
      pointerEvents: 'none',
      whiteSpace: 'pre-wrap',
      overflowWrap: 'break-word',
      color: 'transparent',
      zIndex: '1',
    });
    const text = textarea.value;
    const fragment = document.createDocumentFragment();
    let at = 0;
    matches.forEach(([s, e], i) => {
      fragment.appendChild(document.createTextNode(text.slice(at, s)));
      const mark = document.createElement('mark');
      mark.textContent = text.slice(s, e);
      mark.dataset.findIndex = String(i);
      mark.className = i === current ? 'ne-find-current' : 'ne-find-match';
      fragment.appendChild(mark);
      at = e;
    });
    fragment.appendChild(document.createTextNode(`${text.slice(at)}\n`));
    overlay.replaceChildren(fragment);
    syncScroll();
  };

  const markTop = (index: number): { top: number; bottom: number } | null => {
    const mark = overlay?.querySelector<HTMLElement>(`mark[data-find-index="${index}"]`);
    return mark ? { top: mark.offsetTop - textarea.scrollTop, bottom: mark.offsetTop + mark.offsetHeight - textarea.scrollTop } : null;
  };

  const setText = (start: number, end: number, replacement: string): void => {
    const keep = textarea.scrollTop;
    textarea.focus();
    textarea.setSelectionRange(start, end);
    const done = typeof document.execCommand === 'function' && document.execCommand('insertText', false, replacement);
    if (!done) {
      textarea.setRangeText(replacement, start, end, 'end');
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    }
    textarea.scrollTop = keep;
  };

  return {
    find: (query, o) => {
      last = { query, opts: o };
      matches = findMatches(textarea.value, query, o);
      current = -1;
      render();
      return matches.length;
    },
    show: (index, scroll = true) => {
      current = index;
      render();
      const pos = scroll ? markTop(index) : null;
      if (pos) bringIntoView(textarea, pos.top, pos.bottom, coveredTop(textarea, 0));
      syncScroll();
    },
    nearest: (from) => {
      if (from && 'textOffset' in from) {
        const at = matches.findIndex(([, e]) => e > from.textOffset);
        if (at !== -1) return at;
      }
      const covered = coveredTop(textarea, 0);
      for (let i = 0; i < matches.length; i++) {
        const pos = markTop(i);
        if (pos && pos.bottom > covered) return i;
      }
      return 0;
    },
    selectMatch: (index) => {
      const m = matches[index];
      if (!m) return;
      textarea.focus();
      textarea.setSelectionRange(m[0], m[1]);
    },
    clear: () => {
      matches = [];
      textarea.removeEventListener('scroll', syncScroll);
      overlay?.remove();
      overlay = null;
    },
    onChange: (cb) => {
      textarea.addEventListener('input', cb);
      const stop = watchChanges(textarea, cb, { attributes: true, attributeFilter: ['style', 'data-scroll-inset'] });
      return () => {
        textarea.removeEventListener('input', cb);
        stop();
      };
    },
    canReplace: () => !textarea.readOnly && !textarea.disabled,
    replace: (index, replacement) => {
      const m = matches[index];
      if (!m || textarea.readOnly) return;
      setText(m[0], m[1], replacement);
    },
    replaceAll: (replacement) => {
      if (textarea.readOnly) return 0;
      const found = findMatches(textarea.value, last.query, last.opts);
      if (found.length === 0) return 0;
      let next = '';
      let at = 0;
      for (const [s, e] of found) {
        next += textarea.value.slice(at, s) + replacement;
        at = e;
      }
      next += textarea.value.slice(at);
      setText(0, textarea.value.length, next);
      return found.length;
    },
  };
}
