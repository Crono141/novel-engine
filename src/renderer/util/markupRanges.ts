import { MARKUP_CONTEXT_CHARS } from '@domain/markup';

/** CSS highlights for markup: every commented passage, and the one being looked at (or written about). */
export const MARKUP_HIGHLIGHT = 'markup';
export const MARKUP_ACTIVE = 'markup-active';

/**
 * The text under a prose root (Reader or Editor) as a reader sees it:
 * whitespace collapsed, one space between paragraphs, with the page
 * position of every character so passages found in it can be highlighted.
 */
export type ProseText = { text: string; nodes: Text[]; offsets: number[] };

export function proseText(root: Element): ProseText {
  let text = '';
  const nodes: Text[] = [];
  const offsets: number[] = [];
  const push = (ch: string, node: Text, offset: number): void => {
    text += ch;
    nodes.push(node);
    offsets.push(offset);
  };
  // Whitespace, a line break (<br>) or a new paragraph: one space before the next character.
  let space = false;
  for (const block of Array.from(root.children)) {
    space = true;
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (n.nodeType === Node.ELEMENT_NODE) {
        if ((n as Element).tagName === 'BR') space = true;
        continue;
      }
      const node = n as Text;
      const data = node.data;
      for (let i = 0; i < data.length; i++) {
        const ch = data[i];
        if (/\s/.test(ch)) {
          space = true;
          continue;
        }
        if (space && text.length > 0) push(' ', node, i);
        space = false;
        push(ch, node, i);
      }
    }
  }
  return { text, nodes, offsets };
}

/** A page range for characters [start, end) of the prose text. */
export function rangeFor(prose: ProseText, [start, end]: [number, number]): Range | null {
  if (start < 0 || end > prose.text.length || start >= end) return null;
  const range = document.createRange();
  range.setStart(prose.nodes[start], prose.offsets[start]);
  range.setEnd(prose.nodes[end - 1], prose.offsets[end - 1] + 1);
  return range;
}

/** Which characters of the prose text a page range covers, as [start, end), or null if none. */
export function spanOfRange(prose: ProseText, range: Range): [number, number] | null {
  let start = -1;
  let end = -1;
  for (let i = 0; i < prose.text.length; i++) {
    const node = prose.nodes[i];
    const offset = prose.offsets[i];
    if (range.isPointInRange(node, offset) && range.isPointInRange(node, offset + 1)) {
      if (start < 0) start = i;
      end = i + 1;
    }
  }
  if (start < 0) return null;
  while (start < end && prose.text[start] === ' ') start++;
  while (end > start && prose.text[end - 1] === ' ') end--;
  return start < end ? [start, end] : null;
}

/** The passage, and a little of the text either side, for a new comment on characters [start, end). */
export function quoteAt(prose: ProseText, [start, end]: [number, number]): { quote: string; before: string; after: string } {
  return {
    quote: prose.text.slice(start, end),
    before: prose.text.slice(Math.max(0, start - MARKUP_CONTEXT_CHARS), start),
    after: prose.text.slice(end, end + MARKUP_CONTEXT_CHARS),
  };
}

type HighlightRegistry = { set: (name: string, h: unknown) => void; delete: (name: string) => void };
type HighlightCtor = new (...ranges: Range[]) => unknown;

/** Each view's highlights (the Manuscript and the Workspace both show markup, and stay mounted). */
const painted = new Map<string, { ranges: Range[]; active: Range | null }>();

/**
 * Show one view's commented passages (CSS Custom Highlight API), the active
 * one stronger; no ranges clears that view's. Views are combined, so one
 * view repainting never wipes out another's.
 */
export function paintMarkup(owner: string, ranges: Range[], active: Range | null): void {
  if (ranges.length === 0 && !active) painted.delete(owner);
  else painted.set(owner, { ranges, active });
  const registry = (globalThis.CSS as unknown as { highlights?: HighlightRegistry } | undefined)?.highlights;
  const Highlight = (globalThis as unknown as { Highlight?: HighlightCtor }).Highlight;
  if (!registry || !Highlight) return;
  const rest: Range[] = [];
  const actives: Range[] = [];
  for (const view of painted.values()) {
    for (const r of view.ranges) if (r !== view.active) rest.push(r);
    if (view.active) actives.push(view.active);
  }
  if (rest.length > 0) registry.set(MARKUP_HIGHLIGHT, new Highlight(...rest));
  else registry.delete(MARKUP_HIGHLIGHT);
  if (actives.length > 0) registry.set(MARKUP_ACTIVE, new Highlight(...actives));
  else registry.delete(MARKUP_ACTIVE);
}
