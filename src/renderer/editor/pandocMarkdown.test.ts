import { describe, expect, it } from 'vitest';
import { Marked } from 'marked';
import { alignmentOf, isUnderline, parseAttrs, pandocMarkdown, type FencedDivToken, type PandocSpanToken } from './pandocMarkdown';

function lexer(): Marked {
  const marked = new Marked({ gfm: true, breaks: false });
  marked.use(pandocMarkdown);
  return marked;
}

describe('parseAttrs', () => {
  it('reads classes, id and key/value pairs', () => {
    expect(parseAttrs('.center #intro lang=en title="A b"')).toEqual({
      id: 'intro',
      classes: ['center'],
      keyvals: [['lang', 'en'], ['title', 'A b']],
    });
  });

  it('recognises alignment and underline only when they are the sole attribute', () => {
    expect(alignmentOf(parseAttrs('.center'))).toBe('center');
    expect(alignmentOf(parseAttrs('.center .other'))).toBeNull();
    expect(isUnderline(parseAttrs('.underline'))).toBe(true);
    expect(isUnderline(parseAttrs('.mark'))).toBe(false);
  });
});

describe('pandocMarkdown lexing', () => {
  const src =
    'A [x **y**]{.underline} and []{.mark} and [link](u) end.\n\n' +
    '::: {.center}\nDiv **text**\n\nSecond\n:::\n\n' +
    '::: right\nR\n:::\n';

  it('keeps raw coverage of the whole source', () => {
    expect(lexer().lexer(src).map((t) => t.raw).join('')).toBe(src);
  });

  it('lexes bracketed spans with inline content, leaving ordinary links alone', () => {
    const [para] = lexer().lexer(src);
    const inner = (para as { tokens: { type: string }[] }).tokens;
    const spans = inner.filter((t): t is PandocSpanToken => t.type === 'pandocSpan');
    expect(spans.map((s) => s.raw)).toEqual(['[x **y**]{.underline}', '[]{.mark}']);
    expect(spans[0].tokens.map((t) => t.type)).toEqual(['text', 'strong']);
    expect(inner.some((t) => t.type === 'link')).toBe(true);
  });

  it('lexes fenced divs (attribute and bare-word forms) with block content', () => {
    const divs = lexer().lexer(src).filter((t): t is FencedDivToken => t.type === 'fencedDiv');
    expect(divs).toHaveLength(2);
    expect(divs[0].attrs.classes).toEqual(['center']);
    expect(divs[0].tokens.filter((t) => t.type === 'paragraph')).toHaveLength(2);
    expect(divs[1].attrs.classes).toEqual(['right']);
  });

  it('handles nested divs and leaves an unclosed fence as text', () => {
    const nested = '::: {.outer}\n::: {.center}\nIn\n:::\n:::';
    const [outer] = lexer().lexer(nested) as unknown as FencedDivToken[];
    expect(outer.type).toBe('fencedDiv');
    expect(outer.raw).toBe(nested);
    expect(outer.tokens[0].type).toBe('fencedDiv');
    expect(lexer().lexer('::: {.center}\nnever closed')[0].type).toBe('paragraph');
  });

  it('renders underline, alignment and empty marker spans for the Reader', () => {
    const html = lexer().parse(src) as string;
    expect(html).toContain('<u>x <strong>y</strong></u>');
    expect(html).toContain('<div class="ne-align-center">');
    expect(html).toContain('<div class="ne-align-right">');
    expect(html).not.toContain('{.mark}');
  });
});
