import { blockOfLine, markdownBlockStartLines, type SelectedPassage } from '@domain/selectedPassage';

/** Name of the CSS highlight that keeps a held passage visible after focus moves to the chat. */
export const HELD_HIGHLIGHT = 'chat-selection';

/** The top-level block of a prose root that contains `node`, as an index, or -1. */
function blockIndexOf(root: Element, node: Node | null): number {
  let el: Node | null = node;
  while (el && el.parentNode !== root) el = el.parentNode;
  return el ? Array.prototype.indexOf.call(root.children, el) : -1;
}

/**
 * The passage currently selected inside `view` (the element holding the
 * Reader, Editor or RAW), or null if nothing there is selected. Also returns
 * the DOM range for Reader/Editor so it can stay highlighted.
 */
export function readSelectedPassage(
  view: HTMLElement | null,
  path: string,
  chapterTitle: string,
): { passage: SelectedPassage; range: Range | null } | null {
  if (!view) return null;

  // RAW: the text box's own selection (Markdown source).
  const textarea = view.querySelector<HTMLTextAreaElement>('textarea[data-scroll-root]');
  if (textarea && document.activeElement === textarea) {
    const { selectionStart: start, selectionEnd: end, value } = textarea;
    if (start === end) return null;
    const text = value.slice(start, end);
    if (!text.trim()) return null;
    const starts = markdownBlockStartLines(value);
    const lineOf = (offset: number) => value.slice(0, offset).split('\n').length - 1;
    return {
      passage: {
        path,
        chapterTitle,
        startBlock: blockOfLine(starts, lineOf(start)),
        endBlock: blockOfLine(starts, lineOf(end - 1)),
        blockCount: Math.max(1, starts.length),
        selectedText: text,
      },
      range: null,
    };
  }

  // Reader / Editor: the page selection inside the prose.
  const root = view.querySelector('[data-prose-root]');
  const selection = window.getSelection();
  if (!root || !selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return null;
  const text = selection.toString();
  if (!text.trim()) return null;
  const startBlock = blockIndexOf(root, range.startContainer);
  const endBlock = blockIndexOf(root, range.endContainer);
  if (startBlock < 0 || endBlock < 0) return null;
  return {
    passage: { path, chapterTitle, startBlock, endBlock, blockCount: Math.max(1, root.children.length), selectedText: text },
    range: range.cloneRange(),
  };
}

/** Whether the page's selection (or the RAW box's) is an empty caret inside `view` — the writer clicked elsewhere in the chapter. */
export function caretInside(view: HTMLElement | null): boolean {
  if (!view) return false;
  const active = document.activeElement;
  if (active instanceof HTMLTextAreaElement && view.contains(active)) return active.selectionStart === active.selectionEnd;
  const selection = window.getSelection();
  return Boolean(selection && selection.isCollapsed && selection.anchorNode && view.contains(selection.anchorNode));
}

type HighlightRegistry = { set: (name: string, h: unknown) => void; delete: (name: string) => void };
type HighlightCtor = new (...ranges: Range[]) => unknown;

/** Keep a passage visibly highlighted (CSS Custom Highlight API), or clear it. */
export function showHeldHighlight(range: Range | null): void {
  const registry = (globalThis.CSS as unknown as { highlights?: HighlightRegistry } | undefined)?.highlights;
  const Highlight = (globalThis as unknown as { Highlight?: HighlightCtor }).Highlight;
  if (!registry || !Highlight) return;
  if (range) registry.set(HELD_HIGHLIGHT, new Highlight(range));
  else registry.delete(HELD_HIGHLIGHT);
}
