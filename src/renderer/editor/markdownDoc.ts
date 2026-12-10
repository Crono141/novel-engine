import { Marked, type Token, type Tokens } from 'marked';
import type { JSONContent } from '@tiptap/core';
import type { Mark, Node as PMNode } from '@tiptap/pm/model';
import { alignmentOf, isUnderline, pandocMarkdown, type Alignment, type FencedDivToken, type PandocSpanToken } from './pandocMarkdown';

/**
 * Markdown ⇄ editor document conversion for the WYSIWYG editor.
 *
 * Fidelity rule: the editor must never rewrite what the user did not touch.
 * Every top-level block remembers the exact Markdown it came from; on save,
 * blocks whose document node is unchanged (ProseMirror keeps untouched nodes
 * identical across edits) are written back verbatim, and only edited blocks
 * are serialized — in the file's own style (emphasis markers, escaped quotes,
 * scene-break style).
 */

// ── Style ────────────────────────────────────────────────────────────────────

export interface MarkdownStyle {
  /** Escape `"` as `\"` (some imported manuscripts do this throughout). */
  escapeDoubleQuotes: boolean;
  /** Escape `'` as `\'`. */
  escapeSingleQuotes: boolean;
  emphasis: '*' | '_';
  strong: '**' | '__';
  bullet: '-' | '*' | '+';
  /** Exact text of the file's first horizontal rule (scene break). */
  rule: string;
  /** Whether the file ends with a newline. */
  finalNewline: boolean;
}

export function detectStyle(markdown: string): MarkdownStyle {
  const count = (re: RegExp): number => (markdown.match(re) ?? []).length;
  const escapedDouble = count(/\\"/g);
  const escapedSingle = count(/\\'/g);
  const rule = /^ {0,3}((?:\* *){3,}|(?:- *){3,}|(?:_ *){3,})$/m.exec(markdown)?.[1]?.trim() ?? '---';
  const bulletChar = /^ {0,3}([-*+]) /m.exec(markdown)?.[1] as MarkdownStyle['bullet'] | undefined;
  return {
    escapeDoubleQuotes: escapedDouble > 0 && escapedDouble >= count(/(?<!\\)"/g),
    escapeSingleQuotes: escapedSingle > 0 && escapedSingle >= count(/(?<![\\\w])'|(?<!\\)'(?!\w)/g),
    emphasis: count(/(?<![\w_])_[^_\s][^_\n]*_(?![\w_])/g) > count(/(?<![\w*])\*[^*\s][^*\n]*\*(?![\w*])/g) ? '_' : '*',
    strong: count(/__[^_\n]+__/g) > count(/\*\*[^*\n]+\*\*/g) ? '__' : '**',
    bullet: bulletChar ?? '-',
    rule,
    finalNewline: markdown.endsWith('\n'),
  };
}

// ── Parsing ──────────────────────────────────────────────────────────────────

/** The exact source of one or more consecutive top-level nodes. */
export interface SourceBlock {
  raw: string;
  /** Whitespace that followed it in the file (blank lines). */
  gap: string;
  /** Node types it produced, to verify the editor document lines up before trusting it. */
  types: string[];
  /** Position among the file's blocks. */
  index: number;
}

export interface ParsedMarkdown {
  doc: JSONContent;
  /** Leading whitespace before the first block. */
  leading: string;
  blocks: SourceBlock[];
  style: MarkdownStyle;
}

function createLexer(): Marked {
  const marked = new Marked({ gfm: true, breaks: false });
  marked.use(pandocMarkdown);
  return marked;
}

const lexer = createLexer();

/** Inline tokens using this instance's options (so Pandoc spans are recognised). */
function lexInline(src: string): Token[] {
  return lexer.Lexer.lexInline(src, lexer.defaults);
}

type Marks = NonNullable<JSONContent['marks']>;

function textNodes(text: string, marks: Marks): JSONContent[] {
  // Soft line breaks inside a paragraph stay line breaks, remembered as soft.
  const out: JSONContent[] = [];
  text.split('\n').forEach((part, i) => {
    if (i > 0) out.push({ type: 'hardBreak', attrs: { source: 'soft' } });
    if (part) out.push(marks.length ? { type: 'text', text: part, marks } : { type: 'text', text: part });
  });
  return out;
}

function inline(tokens: Token[] | undefined, marks: Marks = []): JSONContent[] {
  const out: JSONContent[] = [];
  for (const token of tokens ?? []) {
    switch (token.type) {
      case 'text': {
        const t = token as Tokens.Text;
        if (t.tokens && t.tokens.length > 0) out.push(...inline(t.tokens, marks));
        else out.push(...textNodes(decodeEntities(t.text), marks));
        break;
      }
      case 'escape':
        out.push(...textNodes((token as Tokens.Escape).text, marks));
        break;
      case 'strong':
        out.push(...inline((token as Tokens.Strong).tokens, [...marks, { type: 'bold' }]));
        break;
      case 'em':
        out.push(...inline((token as Tokens.Em).tokens, [...marks, { type: 'italic' }]));
        break;
      case 'del':
        out.push(...inline((token as Tokens.Del).tokens, [...marks, { type: 'strike' }]));
        break;
      case 'codespan':
        out.push({ type: 'text', text: decodeEntities((token as Tokens.Codespan).text), marks: [...marks, { type: 'code' }] });
        break;
      case 'br':
        out.push({ type: 'hardBreak', attrs: { source: token.raw.startsWith('\\') ? 'backslash' : 'spaces' } });
        break;
      case 'link': {
        const link = token as Tokens.Link;
        out.push(...inline(link.tokens, [...marks, { type: 'link', attrs: { href: link.href, title: link.title ?? null } }]));
        break;
      }
      case 'pandocSpan': {
        const span = token as PandocSpanToken;
        if (isUnderline(span.attrs) && span.tokens.length > 0) out.push(...inline(span.tokens, [...marks, { type: 'underline' }]));
        else out.push({ type: 'rawInline', attrs: { raw: span.raw } });
        break;
      }
      default:
        // Inline HTML, images, autolinks we can't edit faithfully: keep verbatim.
        out.push({ type: 'rawInline', attrs: { raw: token.raw } });
    }
  }
  return out;
}

function decodeEntities(text: string): string {
  // marked leaves HTML entities in text; the editor shows characters. Only the
  // entities marked itself introduces need handling.
  return text.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

function paragraph(tokens: Token[] | undefined, align: Alignment | null = null): JSONContent {
  const content = inline(tokens);
  return {
    type: 'paragraph',
    ...(align ? { attrs: { textAlign: align } } : {}),
    ...(content.length ? { content } : {}),
  };
}

const HTML_ALIGNED_P = /^<p\s+align\s*=\s*"?(left|center|right|justify)"?\s*>\s*([\s\S]*?)\s*<\/p>\s*$/i;

/** Map one top-level token to editor nodes; unknown constructs become raw blocks. */
function blocks(token: Token, align: Alignment | null = null): JSONContent[] {
  switch (token.type) {
    case 'paragraph':
      return [paragraph((token as Tokens.Paragraph).tokens, align)];
    case 'text':
      return [paragraph((token as Tokens.Text).tokens ?? lexInline((token as Tokens.Text).text), align)];
    case 'heading': {
      const h = token as Tokens.Heading;
      const content = inline(h.tokens);
      return [{ type: 'heading', attrs: { level: Math.min(h.depth, 6), ...(align ? { textAlign: align } : {}) }, ...(content.length ? { content } : {}) }];
    }
    case 'hr':
      return [{ type: 'horizontalRule' }];
    case 'blockquote':
      return [{ type: 'blockquote', content: childBlocks((token as Tokens.Blockquote).tokens) }];
    case 'list': {
      const list = token as Tokens.List;
      if (list.items.length > 0 && list.items.every((item) => item.task)) {
        return [{
          type: 'taskList',
          content: list.items.map((item) => ({
            type: 'taskItem',
            attrs: { checked: item.checked === true },
            content: childBlocks(item.tokens.filter((t) => t.type !== 'checkbox')),
          })),
        }];
      }
      return [{
        type: list.ordered ? 'orderedList' : 'bulletList',
        ...(list.ordered && list.start !== '' && list.start !== 1 ? { attrs: { start: Number(list.start) } } : {}),
        content: list.items.map((item) => ({ type: 'listItem', content: childBlocks(item.tokens) })),
      }];
    }
    case 'code': {
      const code = token as Tokens.Code;
      if (code.codeBlockStyle === 'indented') return [{ type: 'rawBlock', attrs: { raw: token.raw } }];
      return [{ type: 'codeBlock', attrs: { language: code.lang || null }, ...(code.text ? { content: [{ type: 'text', text: code.text }] } : {}) }];
    }
    case 'table': {
      const table = token as Tokens.Table;
      const cell = (type: string, c: Tokens.TableCell): JSONContent => ({ type, content: [paragraph(c.tokens)] });
      return [{
        type: 'table',
        content: [
          { type: 'tableRow', content: table.header.map((c) => cell('tableHeader', c)) },
          ...table.rows.map((row) => ({ type: 'tableRow', content: row.map((c) => cell('tableCell', c)) })),
        ],
      }];
    }
    case 'html': {
      const aligned = HTML_ALIGNED_P.exec(token.raw.trim());
      if (aligned) return [paragraph(lexInline(aligned[2]), aligned[1].toLowerCase() as Alignment)];
      return [{ type: 'rawBlock', attrs: { raw: token.raw.replace(/\n+$/, '') } }];
    }
    case 'fencedDiv': {
      const div = token as FencedDivToken;
      const divAlign = alignmentOf(div.attrs);
      if (!divAlign) return [{ type: 'rawBlock', attrs: { raw: token.raw } }];
      return div.tokens.filter((t) => t.type !== 'space').flatMap((t) => blocks(t, divAlign));
    }
    default:
      return [{ type: 'rawBlock', attrs: { raw: token.raw.replace(/\n+$/, '') } }];
  }
}

function childBlocks(tokens: Token[]): JSONContent[] {
  const content = tokens.filter((t) => t.type !== 'space').flatMap((t) => blocks(t));
  return content.length ? content : [{ type: 'paragraph' }];
}

/** Parse Markdown into an editor document plus the source of every top-level block. */
export function parseMarkdown(markdown: string): ParsedMarkdown {
  const tokens = lexer.lexer(markdown);
  const content: JSONContent[] = [];
  const sourceBlocks: SourceBlock[] = [];
  let leading = '';
  for (const token of tokens) {
    if (token.type === 'space') {
      if (sourceBlocks.length === 0) leading += token.raw;
      else sourceBlocks[sourceBlocks.length - 1].gap += token.raw;
      continue;
    }
    const nodes = blocks(token);
    // A token's raw can carry its own trailing newline (e.g. tables); keep it as gap.
    const raw = token.raw.replace(/\n+$/, '');
    sourceBlocks.push({ raw, gap: token.raw.slice(raw.length), types: nodes.map((n) => n.type ?? ''), index: sourceBlocks.length });
    content.push(...nodes);
  }
  if (content.length === 0) content.push({ type: 'paragraph' });
  return { doc: { type: 'doc', content }, leading, blocks: sourceBlocks, style: detectStyle(markdown) };
}

// ── Serialization ────────────────────────────────────────────────────────────

/**
 * Pairs the editor's initial top-level nodes with their source Markdown.
 *
 * If the editor's document does not line up block for block with what was
 * parsed (count and node types), preservation is switched off entirely and
 * everything is serialized — never risk writing one block's text for another.
 */
export class SourceMap {
  private readonly byFirstNode = new Map<PMNode, { nodes: PMNode[]; block: SourceBlock }>();
  /** False when the document did not match the parse; nothing is preserved. */
  readonly aligned: boolean;

  constructor(
    readonly parsed: ParsedMarkdown,
    initialDoc: PMNode,
  ) {
    const expected = parsed.blocks.flatMap((b) => b.types);
    const actual: string[] = [];
    initialDoc.forEach((child) => actual.push(child.type.name));
    this.aligned = expected.length > 0 && expected.length === actual.length && expected.every((t, i) => t === actual[i]);
    if (!this.aligned) return;
    let index = 0;
    for (const block of parsed.blocks) {
      const nodes: PMNode[] = [];
      for (let i = 0; i < block.types.length; i++) nodes.push(initialDoc.child(index++));
      if (nodes.length > 0) this.byFirstNode.set(nodes[0], { nodes, block });
    }
  }

  /** The source block starting at `doc.child(index)` if all its nodes are untouched. */
  unchangedAt(doc: PMNode, index: number): { block: SourceBlock; length: number } | null {
    const entry = this.byFirstNode.get(doc.child(index));
    if (!entry || index + entry.nodes.length > doc.childCount) return null;
    for (let i = 0; i < entry.nodes.length; i++) if (doc.child(index + i) !== entry.nodes[i]) return null;
    return { block: entry.block, length: entry.nodes.length };
  }
}

type Segment =
  | { kind: 'kept'; block: SourceBlock; length: number }
  | { kind: 'edited'; nodes: PMNode[] };

/** Split the document into runs of untouched source blocks and edited nodes. */
function segments(doc: PMNode, source: SourceMap | null): Segment[] {
  const out: Segment[] = [];
  let i = 0;
  while (i < doc.childCount) {
    const unchanged = source?.unchangedAt(doc, i) ?? null;
    if (unchanged) {
      out.push({ kind: 'kept', block: unchanged.block, length: unchanged.length });
      i += unchanged.length;
      continue;
    }
    const last = out.at(-1);
    if (last?.kind === 'edited') last.nodes.push(doc.child(i));
    else out.push({ kind: 'edited', nodes: [doc.child(i)] });
    i++;
  }
  return out;
}

/** Serialize nodes, wrapping consecutive blocks with the same alignment in one div. */
function serializeNodes(nodes: PMNode[], style: MarkdownStyle): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < nodes.length) {
    const align = alignmentOfNode(nodes[i]);
    const group: PMNode[] = [nodes[i++]];
    while (align && i < nodes.length && alignmentOfNode(nodes[i]) === align) group.push(nodes[i++]);
    const parts = group.map((n) => serializeBlock(n, style)).filter((t) => t !== '');
    if (parts.length === 0) continue; // empty paragraphs have no Markdown form
    const text = parts.join('\n\n');
    out.push(align ? `::: {.${align}}\n${text}\n:::` : text);
  }
  return out;
}

/**
 * Serialize the document. With a SourceMap, untouched blocks are written back
 * exactly as they were, and the file's own spacing between blocks is kept
 * wherever blocks are still in their original places (even edited ones).
 * Without one, everything is serialized.
 */
export function serializeMarkdown(doc: PMNode, source: SourceMap | null, style: MarkdownStyle): string {
  const blocks = source?.aligned ? source.parsed.blocks : [];
  let out = source?.aligned ? source.parsed.leading : '';
  let wroteAny = false;
  /** The source block whose position the last written text occupies, if any. */
  let prev: SourceBlock | null = null;

  /** Write text occupying the positions of source blocks first..last (null: new content). */
  const write = (text: string, first: SourceBlock | null, last: SourceBlock | null = first): void => {
    if (wroteAny) {
      // Original spacing when this follows its original predecessor; else a blank line.
      const keepGap = prev !== null && first !== null && first.index === prev.index + 1 && prev.gap !== '';
      out += keepGap ? (prev as SourceBlock).gap : '\n\n';
    }
    out += text;
    wroteAny = true;
    prev = last;
  };

  const segs = segments(doc, source);
  segs.forEach((seg, n) => {
    if (seg.kind === 'kept') {
      write(seg.block.raw, seg.block);
      return;
    }
    // Edited nodes between untouched blocks a and b: if they have exactly the
    // shapes of the original blocks in between, they are those blocks, edited.
    const before = segs[n - 1];
    const after = segs[n + 1];
    const from = before?.kind === 'kept' ? before.block.index + 1 : 0;
    const to = after?.kind === 'kept' ? after.block.index : blocks.length;
    const originals = blocks.slice(from, to);
    const sameShape =
      originals.length > 0 &&
      originals.flatMap((b) => b.types).join() === seg.nodes.map((node) => node.type.name).join();
    if (sameShape) {
      // Pair each original block with its (edited) nodes; consecutive blocks that
      // are now entirely the same alignment share one div.
      let k = 0;
      const pairs = originals.map((original) => {
        const nodes = seg.nodes.slice(k, k + original.types.length);
        k += original.types.length;
        return { original, nodes };
      });
      const alignOf = (nodes: PMNode[]): Alignment | null => {
        const a = alignmentOfNode(nodes[0]);
        return a && nodes.every((node) => alignmentOfNode(node) === a) ? a : null;
      };
      let p = 0;
      while (p < pairs.length) {
        const align = alignOf(pairs[p].nodes);
        let q = p + 1;
        while (align && q < pairs.length && alignOf(pairs[q].nodes) === align) q++;
        const text = serializeNodes(pairs.slice(p, q).flatMap((x) => x.nodes), style).join('\n\n');
        if (text !== '') write(text, pairs[p].original, pairs[q - 1].original);
        p = q;
      }
    } else {
      for (const text of serializeNodes(seg.nodes, style)) write(text, null);
    }
  });

  const last = prev as SourceBlock | null;
  if (last && last.index === blocks.length - 1 && blocks.length > 0) out += last.gap;
  else if (style.finalNewline && out !== '' && !out.endsWith('\n')) out += '\n';
  return out;
}

function alignmentOfNode(node: PMNode): Alignment | null {
  const align = node.attrs.textAlign as string | null | undefined;
  return align && align !== 'left' ? (align as Alignment) : null;
}

function indent(text: string, first: string, rest: string): string {
  return text
    .split('\n')
    .map((line, i) => (i === 0 ? first + line : line ? rest + line : line))
    .join('\n');
}

function serializeBlock(node: PMNode, style: MarkdownStyle): string {
  switch (node.type.name) {
    case 'paragraph':
      return escapeLineStart(serializeInline(node, style));
    case 'heading':
      return `${'#'.repeat(node.attrs.level as number)} ${serializeInline(node, style)}`;
    case 'horizontalRule':
      return style.rule;
    case 'blockquote': {
      const inner = childrenToMarkdown(node, style, '\n\n');
      return inner.split('\n').map((line) => (line ? `> ${line}` : '>')).join('\n');
    }
    case 'bulletList':
      return listItems(node, style, () => `${style.bullet} `);
    case 'taskList':
      return listItems(node, style, (_i, item) => `${style.bullet} [${item.attrs.checked ? 'x' : ' '}] `);
    case 'orderedList': {
      const start = (node.attrs.start as number | undefined) ?? 1;
      return listItems(node, style, (i) => `${start + i}. `);
    }
    case 'codeBlock': {
      const fence = node.textContent.includes('```') ? '~~~' : '```';
      return `${fence}${(node.attrs.language as string | null) ?? ''}\n${node.textContent}\n${fence}`;
    }
    case 'table':
      return serializeTable(node, style);
    case 'rawBlock':
      return node.attrs.raw as string;
    default:
      return childrenToMarkdown(node, style, '\n\n');
  }
}

function childrenToMarkdown(node: PMNode, style: MarkdownStyle, separator: string): string {
  const parts: string[] = [];
  node.forEach((child) => {
    const text = serializeBlock(child, style);
    if (text !== '') parts.push(text);
  });
  return parts.join(separator);
}

function listItems(list: PMNode, style: MarkdownStyle, marker: (index: number, item: PMNode) => string): string {
  const items: string[] = [];
  let loose = false;
  list.forEach((item) => {
    if (item.childCount > 1) loose = true;
  });
  list.forEach((item, _offset, index) => {
    const m = marker(index, item);
    items.push(indent(childrenToMarkdown(item, style, '\n\n'), m, ' '.repeat(m.length)));
  });
  return items.join(loose ? '\n\n' : '\n');
}

function serializeTable(table: PMNode, style: MarkdownStyle): string {
  const rows: string[][] = [];
  table.forEach((row) => {
    const cells: string[] = [];
    row.forEach((cell) => {
      const text = childrenToMarkdown(cell, style, ' ').replace(/\n/g, ' ').replace(/\|/g, '\\|');
      cells.push(text);
    });
    rows.push(cells);
  });
  if (rows.length === 0) return '';
  const width = Math.max(...rows.map((r) => r.length));
  const line = (cells: string[]): string => `| ${Array.from({ length: width }, (_, i) => cells[i] ?? '').join(' | ')} |`;
  return [line(rows[0]), `| ${Array.from({ length: width }, () => '---').join(' | ')} |`, ...rows.slice(1).map(line)].join('\n');
}

// ── Inline ───────────────────────────────────────────────────────────────────

const MARK_ORDER = ['link', 'bold', 'italic', 'underline', 'strike', 'code'];

function markOpen(mark: Mark, style: MarkdownStyle): string {
  switch (mark.type.name) {
    case 'bold': return style.strong;
    case 'italic': return style.emphasis;
    case 'strike': return '~~';
    case 'code': return '`';
    case 'link': case 'underline': return '[';
    default: return '';
  }
}

function markClose(mark: Mark, style: MarkdownStyle): string {
  switch (mark.type.name) {
    case 'bold': return style.strong;
    case 'italic': return style.emphasis;
    case 'strike': return '~~';
    case 'code': return '`';
    case 'underline': return ']{.underline}';
    case 'link': {
      const href = String(mark.attrs.href ?? '').replace(/[ )]/g, (c) => encodeURIComponent(c));
      const title = mark.attrs.title ? ` "${String(mark.attrs.title).replace(/"/g, '\\"')}"` : '';
      return `](${href}${title})`;
    }
    default: return '';
  }
}

function sortedMarks(marks: readonly Mark[]): Mark[] {
  return [...marks]
    .filter((m) => MARK_ORDER.includes(m.type.name))
    .sort((a, b) => MARK_ORDER.indexOf(a.type.name) - MARK_ORDER.indexOf(b.type.name));
}

export function escapeText(text: string, style: MarkdownStyle): string {
  let out = text
    .replace(/\\/g, '\\\\')
    .replace(/([*`~[\]])/g, '\\$1')
    .replace(/(^|\W)_|_(?=\W|$)/g, (m) => m.replace('_', '\\_'))
    .replace(/<(?=[A-Za-z/!])/g, '\\<');
  if (style.escapeDoubleQuotes) out = out.replace(/"/g, '\\"');
  if (style.escapeSingleQuotes) out = out.replace(/'/g, "\\'");
  return out;
}

/** Escape characters that would turn the start of a paragraph into another block. */
function escapeLineStart(text: string): string {
  return text
    .split('\n')
    .map((line) =>
      line
        .replace(/^(\s*)(#{1,6}(?:\s|$)|>|[-+](?=\s)|:{3,})/, '$1\\$2')
        .replace(/^(\s*\d+)([.)])(?=\s)/, '$1\\$2'),
    )
    .join('\n');
}

function hardBreak(node: PMNode): string {
  switch (node.attrs.source) {
    case 'soft': return '\n';
    case 'spaces': return '  \n';
    default: return '\\\n';
  }
}

/**
 * Serialize inline content, opening and closing marks in a consistent nesting
 * order. Emphasis can't begin or end with whitespace, so edge spaces are moved
 * outside the markers (`** bold **` → ` **bold** `).
 */
export function serializeInline(parent: PMNode, style: MarkdownStyle): string {
  let out = '';
  let active: Mark[] = [];
  /** Whitespace held back until we know whether marks close after it. */
  let pending = '';
  const flush = (): void => {
    out += pending;
    pending = '';
  };
  const closeTo = (keep: number): void => {
    for (let i = active.length - 1; i >= keep; i--) out += markClose(active[i], style);
    active = active.slice(0, keep);
    flush();
  };

  const children: PMNode[] = [];
  parent.forEach((child) => children.push(child));
  /** How many consecutive text siblings from `index` carry `mark` (longer runs open first, so they stay open). */
  const runLength = (index: number, mark: Mark): number => {
    let n = 0;
    while (index + n < children.length && children[index + n].isText && mark.isInSet(children[index + n].marks)) n++;
    return n;
  };

  children.forEach((child, index) => {
    let text = '';
    if (child.isText) {
      const marks = sortedMarks(child.marks);
      const isCode = marks.some((m) => m.type.name === 'code');
      text = isCode ? (child.text ?? '') : escapeText(child.text ?? '', style);
      if (!isCode && text.trim() === '') {
        // Whitespace alone never opens or closes emphasis.
        pending += text;
        return;
      }
      // Keep the longest prefix of open marks that this text still carries.
      let keep = 0;
      while (keep < active.length && active[keep].isInSet(marks)) keep++;
      if (keep < active.length) closeTo(keep);
      else flush();
      const opening = marks
        .filter((m) => !m.isInSet(active))
        .sort((a, b) => runLength(index, b) - runLength(index, a));
      if (opening.length > 0) {
        const lead = isCode ? '' : (/^\s*/.exec(text)?.[0] ?? '');
        out += lead;
        text = text.slice(lead.length);
        for (const mark of opening) {
          out += markOpen(mark, style);
          active.push(mark);
        }
      }
      const trail = active.length > 0 && !isCode ? (/\s*$/.exec(text)?.[0] ?? '') : '';
      out += text.slice(0, text.length - trail.length);
      pending = trail;
      return;
    }
    if (child.type.name === 'hardBreak') {
      closeTo(0);
      out += hardBreak(child);
      return;
    }
    flush();
    if (child.type.name === 'rawInline') out += child.attrs.raw as string;
  });
  closeTo(0);
  return out;
}
