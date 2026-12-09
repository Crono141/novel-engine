import type { MarkedExtension, Tokens } from 'marked';

/**
 * Pandoc Markdown extensions used by Novel Engine on top of GFM, shared by the
 * Reader (HTML rendering) and the WYSIWYG editor (parsing):
 *
 * - Bracketed spans: `[text]{.underline}` (also any other attributes, e.g. the
 *   empty `[]{.mark}` spans Pandoc leaves behind when importing Word files).
 * - Fenced divs: `::: {.center}` … `:::` — used for paragraph alignment.
 *
 * Both are understood by the bundled Pandoc (`--from=markdown`) at export time.
 */

export interface PandocAttrs {
  id: string | null;
  classes: string[];
  keyvals: [string, string][];
}

export const ALIGNMENTS = ['left', 'center', 'right', 'justify'] as const;
export type Alignment = (typeof ALIGNMENTS)[number];

/** Parse a Pandoc attribute block body, e.g. `.center #intro lang=en`. */
export function parseAttrs(body: string): PandocAttrs {
  const attrs: PandocAttrs = { id: null, classes: [], keyvals: [] };
  const re = /\s*(?:\.([\w-]+)|#([\w:-]+)|([\w-]+)=(?:"([^"]*)"|'([^']*)'|([^\s"']*)))/gy;
  let match: RegExpExecArray | null;
  while ((match = re.exec(body)) !== null) {
    if (match[1]) attrs.classes.push(match[1]);
    else if (match[2]) attrs.id = match[2];
    else if (match[3]) attrs.keyvals.push([match[3], match[4] ?? match[5] ?? match[6] ?? '']);
    if (re.lastIndex >= body.length) break;
  }
  return attrs;
}

/** The single alignment class of a div, if that is all it carries. */
export function alignmentOf(attrs: PandocAttrs): Alignment | null {
  if (attrs.id || attrs.keyvals.length > 0 || attrs.classes.length !== 1) return null;
  const [cls] = attrs.classes;
  return (ALIGNMENTS as readonly string[]).includes(cls) ? (cls as Alignment) : null;
}

/** True when a span's only attribute is the underline class. */
export function isUnderline(attrs: PandocAttrs): boolean {
  return !attrs.id && attrs.keyvals.length === 0 && attrs.classes.length === 1 && ['underline', 'ul'].includes(attrs.classes[0]);
}

export interface PandocSpanToken extends Tokens.Generic {
  type: 'pandocSpan';
  raw: string;
  attrs: PandocAttrs;
  tokens: Tokens.Generic[];
}

export interface FencedDivToken extends Tokens.Generic {
  type: 'fencedDiv';
  raw: string;
  attrs: PandocAttrs;
  tokens: Tokens.Generic[];
}

/** Find the `]` matching the `[` at position 0, honouring nesting and escapes. */
function matchBracket(src: string): number {
  let depth = 0;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (ch === '\\') { i++; continue; }
    if (ch === '`') {
      const close = src.indexOf('`', i + 1);
      if (close === -1) return -1;
      i = close;
      continue;
    }
    if (ch === '[') depth++;
    else if (ch === ']' && --depth === 0) return i;
    else if (ch === '\n' && src[i + 1] === '\n') return -1; // spans don't cross paragraphs
  }
  return -1;
}

const DIV_OPEN = /^(:{3,})[ \t]*(?:\{([^}\n]*)\}|([A-Za-z][\w-]*))[ \t]*:*[ \t]*(?:\n|$)/;
const DIV_CLOSE = /^:{3,}[ \t]*$/;

/** Split off a fenced div at the start of `src`: [raw, attrs body, inner]. */
function matchFencedDiv(src: string): [string, string, string] | null {
  const open = DIV_OPEN.exec(src);
  if (!open) return null;
  const body = open[2] ?? `.${open[3]}`;
  let depth = 1;
  let pos = open[0].length;
  const innerStart = pos;
  while (pos < src.length) {
    const end = src.indexOf('\n', pos);
    const line = end === -1 ? src.slice(pos) : src.slice(pos, end);
    if (DIV_OPEN.test(`${line}\n`)) depth++;
    else if (DIV_CLOSE.test(line) && --depth === 0) {
      const raw = src.slice(0, end === -1 ? src.length : end);
      return [raw, body, src.slice(innerStart, pos).replace(/\n$/, '')];
    }
    if (end === -1) break;
    pos = end + 1;
  }
  return null;
}

/** marked extension: Pandoc bracketed spans and fenced divs, with HTML rendering for the Reader. */
export const pandocMarkdown: MarkedExtension = {
  extensions: [
    {
      name: 'pandocSpan',
      level: 'inline',
      start(src: string) {
        const i = src.indexOf('[');
        return i === -1 ? undefined : i;
      },
      tokenizer(src: string) {
        if (src[0] !== '[') return undefined;
        const close = matchBracket(src);
        if (close === -1 || src[close + 1] !== '{') return undefined;
        const attrEnd = src.indexOf('}', close + 2);
        if (attrEnd === -1 || src.slice(close + 2, attrEnd).includes('\n')) return undefined;
        const raw = src.slice(0, attrEnd + 1);
        const token: PandocSpanToken = {
          type: 'pandocSpan',
          raw,
          attrs: parseAttrs(src.slice(close + 2, attrEnd)),
          tokens: [],
        };
        this.lexer.inlineTokens(src.slice(1, close), token.tokens);
        return token;
      },
      renderer(token) {
        const { attrs } = token as PandocSpanToken;
        const inner = this.parser.parseInline((token as PandocSpanToken).tokens);
        if (isUnderline(attrs)) return `<u>${inner}</u>`;
        if (attrs.classes.includes('smallcaps')) return `<span style="font-variant: small-caps">${inner}</span>`;
        if (attrs.classes.includes('mark') && inner) return `<mark>${inner}</mark>`;
        return inner;
      },
    },
    {
      name: 'fencedDiv',
      level: 'block',
      start(src: string) {
        const match = /(^|\n):{3,}/.exec(src);
        return match ? match.index + match[1].length : undefined;
      },
      tokenizer(src: string) {
        const found = matchFencedDiv(src);
        if (!found) return undefined;
        const [raw, body, inner] = found;
        const token: FencedDivToken = { type: 'fencedDiv', raw, attrs: parseAttrs(body), tokens: [] };
        this.lexer.blockTokens(inner, token.tokens);
        return token;
      },
      renderer(token) {
        const { attrs, tokens } = token as FencedDivToken;
        const align = alignmentOf(attrs);
        const inner = this.parser.parse(tokens);
        return align ? `<div class="ne-align-${align}">${inner}</div>` : `<div>${inner}</div>`;
      },
    },
  ],
};
