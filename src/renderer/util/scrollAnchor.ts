/**
 * Keep your place when switching a chapter between Reader, Editor and RAW.
 *
 * The three views lay text out differently (column widths differ; RAW shows
 * Markdown source in a monospace box where each paragraph is one long,
 * soft-wrapped line), so a pixel offset means nothing across them. Instead
 * the place is a *block* — the top-most visible paragraph, heading or scene
 * break — plus how far into it the view is.
 *
 * Views mark their scrolling element with `data-scroll-root` and, for
 * rendered prose, the element whose children are the blocks with
 * `data-prose-root`. RAW's scroller is its <textarea>.
 */

export type ScrollAnchor = {
  /** Index of the top-most visible block. */
  block: number;
  /** Number of blocks in the view it was taken from (for proportional mapping when counts differ). */
  blocks: number;
  /** How far into that block the top of the view is (0–1). */
  fraction: number;
};

// ── Markdown blocks (for RAW) ───────────────────────────────────────────────

/**
 * Index of the first source line of each top-level Markdown block: runs of
 * non-blank lines separated by blank lines. ATX headings are blocks of their
 * own; fenced code (``` / ~~~) and Pandoc fenced divs (:::) stay one block
 * even with blank lines inside, as they render as one block.
 */
export function markdownBlockStartLines(markdown: string): number[] {
  const lines = markdown.split('\n');
  const starts: number[] = [];
  let inBlock = false;
  let fence: string | null = null;
  let divDepth = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();

    if (fence) {
      if (trimmed.startsWith(fence)) fence = null;
      continue;
    }
    if (divDepth > 0) {
      if (/^:{3,}\s*$/.test(trimmed)) divDepth--;
      else if (/^:{3,}\s*\S/.test(trimmed)) divDepth++;
      continue;
    }

    if (trimmed === '') {
      inBlock = false;
      continue;
    }
    const opensFence = /^(```|~~~)/.exec(trimmed);
    const opensDiv = /^:{3,}\s*\S/.test(trimmed);
    const isHeading = /^#{1,6}\s/.test(trimmed);

    if (!inBlock || isHeading || opensFence || opensDiv) starts.push(i);
    inBlock = !isHeading; // a heading ends its own block
    if (opensFence) fence = opensFence[1];
    if (opensDiv) divDepth = 1;
  }
  return starts;
}

/** Index of the block containing source line `line`. */
function blockOfLine(starts: number[], line: number): number {
  let block = 0;
  for (let i = 0; i < starts.length && starts[i] <= line; i++) block = i;
  return block;
}

/**
 * Pixel top of every source line in a textarea, measured with a hidden
 * mirror that wraps exactly like it (same width, font, padding).
 */
export function measureTextareaLineTops(textarea: HTMLTextAreaElement): number[] {
  const style = getComputedStyle(textarea);
  const mirror = document.createElement('div');
  for (const prop of [
    'fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'letterSpacing', 'lineHeight', 'textTransform',
    'wordSpacing', 'textIndent', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'tabSize',
  ] as const) {
    mirror.style[prop] = style[prop];
  }
  Object.assign(mirror.style, {
    position: 'absolute',
    visibility: 'hidden',
    top: '0',
    left: '-100000px',
    width: `${textarea.clientWidth}px`,
    boxSizing: 'border-box',
    whiteSpace: 'pre-wrap',
    overflowWrap: 'break-word',
    wordBreak: 'normal',
  });
  const lineEls = textarea.value.split('\n').map((text) => {
    const el = document.createElement('div');
    el.textContent = text === '' ? '​' : text;
    mirror.appendChild(el);
    return el;
  });
  document.body.appendChild(mirror);
  const tops = lineEls.map((el) => el.offsetTop);
  mirror.remove();
  return tops;
}

// ── Capture / restore ───────────────────────────────────────────────────────

function proseBlocks(view: HTMLElement): HTMLElement[] {
  const root = view.querySelector<HTMLElement>('[data-prose-root]');
  return root ? (Array.from(root.children) as HTMLElement[]) : [];
}

function scrollRoot(view: HTMLElement): HTMLElement | null {
  return view.querySelector<HTMLElement>('[data-scroll-root]');
}

const clamp01 = (n: number): number => (Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0);

/** The place shown in `view` (the element containing one of the three views), or null if unknown. */
export function captureScrollAnchor(view: HTMLElement | null): ScrollAnchor | null {
  const scroller = view && scrollRoot(view);
  if (!scroller) return null;
  if (scroller.scrollTop <= 0) return { block: 0, blocks: 1, fraction: 0 };

  if (scroller instanceof HTMLTextAreaElement) {
    const starts = markdownBlockStartLines(scroller.value);
    if (starts.length === 0) return null;
    const tops = measureTextareaLineTops(scroller);
    const y = scroller.scrollTop + (parseFloat(getComputedStyle(scroller).paddingTop) || 0);
    let line = 0;
    for (let i = 0; i < tops.length && tops[i] <= y; i++) line = i;
    const block = blockOfLine(starts, line);
    const blockTop = tops[starts[block]] ?? 0;
    const blockBottom = block + 1 < starts.length ? tops[starts[block + 1]] : scroller.scrollHeight;
    return { block, blocks: starts.length, fraction: clamp01((y - blockTop) / Math.max(1, blockBottom - blockTop)) };
  }

  const blocks = proseBlocks(view);
  if (blocks.length === 0) return null;
  const top = scroller.getBoundingClientRect().top;
  const index = blocks.findIndex((b) => b.getBoundingClientRect().bottom > top + 1);
  const block = index === -1 ? blocks.length - 1 : index;
  const rect = blocks[block].getBoundingClientRect();
  return { block, blocks: blocks.length, fraction: clamp01((top - rect.top) / Math.max(1, rect.height)) };
}

/** Which block in a view with `count` blocks corresponds to the anchor's block. */
function targetBlock(anchor: ScrollAnchor, count: number): number {
  const index = anchor.blocks === count ? anchor.block : Math.round((anchor.block / Math.max(1, anchor.blocks)) * count);
  return Math.min(Math.max(0, index), Math.max(0, count - 1));
}

/** Scroll `view` to the anchor's place. False if the view isn't ready (no content yet). */
export function applyScrollAnchor(view: HTMLElement | null, anchor: ScrollAnchor): boolean {
  const scroller = view && scrollRoot(view);
  if (!scroller) return false;
  if (anchor.block === 0 && anchor.fraction === 0) {
    scroller.scrollTop = 0;
    return true;
  }

  // Not laid out yet (first frame after a switch): measuring now would be wrong.
  if (scroller.clientWidth === 0 || scroller.clientHeight === 0) return false;

  if (scroller instanceof HTMLTextAreaElement) {
    if (!scroller.value) return false;
    const starts = markdownBlockStartLines(scroller.value);
    if (starts.length === 0) return false;
    const tops = measureTextareaLineTops(scroller);
    const block = targetBlock(anchor, starts.length);
    const blockTop = tops[starts[block]] ?? 0;
    const blockBottom = block + 1 < starts.length ? tops[starts[block + 1]] : scroller.scrollHeight;
    const padTop = parseFloat(getComputedStyle(scroller).paddingTop) || 0;
    scroller.scrollTop = Math.max(0, blockTop + anchor.fraction * (blockBottom - blockTop) - padTop);
    return true;
  }

  const blocks = proseBlocks(view);
  if (blocks.length === 0) return false;
  const el = blocks[targetBlock(anchor, blocks.length)];
  if (el.getBoundingClientRect().height === 0) return false;
  const rect = el.getBoundingClientRect();
  scroller.scrollTop += rect.top - scroller.getBoundingClientRect().top + anchor.fraction * rect.height;
  return true;
}

/**
 * Apply the anchor once the new view has rendered its content (it may still
 * be loading): retried every ~16 ms for up to ~2 seconds. Timers rather than
 * animation frames, which pause while the window is hidden or covered.
 */
export function restoreScrollAnchor(getView: () => HTMLElement | null, anchor: ScrollAnchor | null): void {
  if (!anchor) return;
  let tries = 0;
  const attempt = (): void => {
    if (applyScrollAnchor(getView(), anchor) || ++tries > 120) return;
    setTimeout(attempt, 16);
  };
  setTimeout(attempt, 0);
}
