import { describe, expect, it } from 'vitest';
import { getSchema } from '@tiptap/core';
import { Node as PMNode } from '@tiptap/pm/model';
import { EditorState, TextSelection } from '@tiptap/pm/state';
import { editorExtensions } from './editorExtensions';
import { detectStyle, parseMarkdown, serializeMarkdown, SourceMap } from './markdownDoc';

const schema = getSchema(editorExtensions());

function load(markdown: string): { state: EditorState; source: SourceMap; parsed: ReturnType<typeof parseMarkdown> } {
  const parsed = parseMarkdown(markdown);
  const doc = PMNode.fromJSON(schema, parsed.doc);
  return { state: EditorState.create({ doc }), source: new SourceMap(parsed, doc), parsed };
}

/** Serialize after optional edits, preserving untouched blocks. */
function save(markdown: string, edit?: (state: EditorState) => EditorState): string {
  const { state, source, parsed } = load(markdown);
  const next = edit ? edit(state) : state;
  return serializeMarkdown(next.doc, source, parsed.style);
}

/** Serialize everything from scratch (no preservation). */
function fresh(markdown: string): string {
  const { state, parsed } = load(markdown);
  return serializeMarkdown(state.doc, null, parsed.style);
}

/** Position just inside the start of the n-th top-level block. */
function startOf(doc: PMNode, n: number): number {
  let pos = 0;
  for (let i = 0; i < n; i++) pos += doc.child(i).nodeSize;
  return pos + 1;
}

const insertAt = (n: number, text: string) => (state: EditorState): EditorState =>
  state.apply(state.tr.insertText(text, startOf(state.doc, n)));

const MANUSCRIPT = [
  '# Chapter Two: Onset',
  '',
  'She said \\"stop\\" and didn\\\'t. *Italics* and **bold** with [underlined]{.underline} and []{.mark} here.',
  'A soft-wrapped second line.',
  '',
  '<p align="center">',
  '* * *',
  '</p>',
  '',
  '::: {.center}',
  'A centered line.',
  ':::',
  '',
  '> **Author notes:**',
  '> - one',
  '> - two',
  '',
  '| Storm | Date |',
  '|---|---|',
  '| First | Monday |',
  '',
  '1. first',
  '2. second',
  '',
  '***',
  '',
  'Last paragraph \\~ with an escaped tilde.',
  '',
].join('\n');

describe('round trip without edits', () => {
  it('writes an untouched manuscript back byte for byte', () => {
    expect(save(MANUSCRIPT)).toBe(MANUSCRIPT);
  });

  it.each([
    ['no final newline', 'One.\n\nTwo.'],
    ['extra blank lines', '\n\nOne.\n\n\n\nTwo.\n\n'],
    ['only a heading', '# Title\n'],
    ['raw HTML', '<div class="x">\nkeep me\n</div>\n'],
    ['link definitions', 'See [it][1].\n\n[1]: https://example.com\n'],
    ['indented code', 'Text.\n\n    code line\n'],
  ])('keeps %s exactly', (_name, src) => {
    expect(save(src)).toBe(src);
  });

  it('opens an empty file as one empty paragraph and saves it empty', () => {
    expect(save('')).toBe('');
  });
});

describe('editing changes only the edited block', () => {
  it('rewrites just the paragraph that was typed in, in the file\'s escaping style', () => {
    const out = save(MANUSCRIPT, insertAt(1, 'NEW '));
    const before = MANUSCRIPT.split('\n');
    const after = out.split('\n');
    expect(after[2]).toBe('NEW She said \\"stop\\" and didn\\\'t. *Italics* and **bold** with [underlined]{.underline} and []{.mark} here.');
    // Everything else is untouched.
    expect(after.slice(3)).toEqual(before.slice(3));
    expect(after.slice(0, 2)).toEqual(before.slice(0, 2));
  });

  it('turns an edited legacy <p align="center"> into a Pandoc centered div', () => {
    const out = save(MANUSCRIPT, insertAt(2, 'x'));
    expect(out).toContain('::: {.center}\nx\\* \\* \\*\n:::');
    expect(out).not.toContain('<p align="center">');
  });

  it('deleting a block leaves its neighbours intact', () => {
    const out = save('One.\n\nTwo.\n\nThree.\n', (state) => {
      const from = startOf(state.doc, 1) - 1;
      return state.apply(state.tr.delete(from, from + state.doc.child(1).nodeSize));
    });
    expect(out).toBe('One.\n\nThree.\n');
  });

  it('adding a paragraph at the end keeps the final newline', () => {
    const out = save('One.\n', (state) =>
      state.apply(state.tr.insert(state.doc.content.size, schema.nodes.paragraph.create(null, schema.text('Two.')))),
    );
    expect(out).toBe('One.\n\nTwo.\n');
  });
});

describe('formatting from the toolbar serializes to Pandoc Markdown', () => {
  function formatted(apply: (state: EditorState) => EditorState): string {
    return save('Hello world here.\n', apply);
  }
  const range = (state: EditorState, word: string): [number, number] => {
    const from = state.doc.textContent.indexOf(word) + 1;
    return [from, from + word.length];
  };
  const mark = (name: string, word: string, attrs?: Record<string, unknown>) => (state: EditorState) => {
    const [from, to] = range(state, word);
    return state.apply(state.tr.addMark(from, to, schema.marks[name].create(attrs)));
  };

  it.each([
    ['bold', '**world**'],
    ['italic', '*world*'],
    ['underline', '[world]{.underline}'],
    ['strike', '~~world~~'],
    ['code', '`world`'],
  ])('%s', (name, expected) => {
    expect(formatted(mark(name, 'world'))).toBe(`Hello ${expected} here.\n`);
  });

  it('a link', () => {
    expect(formatted(mark('link', 'world', { href: 'https://example.com' }))).toBe('Hello [world](https://example.com) here.\n');
  });

  it('nested marks close in order', () => {
    const out = formatted((s) => mark('italic', 'world here')(mark('bold', 'world')(s)));
    expect(out).toBe('Hello ***world** here*.\n');
  });

  it('moves spaces outside emphasis markers', () => {
    expect(formatted(mark('bold', ' world '))).toBe('Hello **world** here.\n');
  });

  it('alignment groups consecutive blocks into one fenced div', () => {
    const out = save('One.\n\nTwo.\n\nThree.\n', (state) => {
      const tr = state.tr;
      tr.setNodeMarkup(startOf(state.doc, 0) - 1, undefined, { textAlign: 'center' });
      tr.setNodeMarkup(startOf(state.doc, 1) - 1, undefined, { textAlign: 'center' });
      tr.setNodeMarkup(startOf(state.doc, 2) - 1, undefined, { textAlign: 'right' });
      return state.apply(tr);
    });
    expect(out).toBe('::: {.center}\nOne.\n\nTwo.\n:::\n\n::: {.right}\nThree.\n:::\n');
  });

  it('headings, scene breaks in the file\'s style, and new hard breaks', () => {
    const out = save('Intro.\n\n* * *\n\nBody.\n', (state) => {
      let tr = state.tr.setNodeMarkup(0, schema.nodes.heading, { level: 2 });
      tr = tr.insert(tr.doc.content.size, schema.nodes.horizontalRule.create());
      const end = tr.doc.content.size;
      tr = tr.insert(end, schema.nodes.paragraph.create(null, [schema.text('a'), schema.nodes.hardBreak.create(), schema.text('b')]));
      return state.apply(tr);
    });
    expect(out).toBe('## Intro.\n\n* * *\n\nBody.\n\n* * *\n\na\\\nb\n');
  });

  it('escapes text that would otherwise become Markdown', () => {
    const out = save('x\n', (state) => {
      const tr = state.tr.insertText('# not a heading *nor emphasis* <b>raw</b> 1. list', 1, 2);
      return state.apply(tr);
    });
    expect(out).toBe('\\# not a heading \\*nor emphasis\\* \\<b>raw\\</b> 1. list\n');
  });
});

describe('fresh serialization', () => {
  it.each([
    MANUSCRIPT,
    'Para with **bold *and italic*** text.\n',
    '- a\n- b\n\n  continued\n- c\n',
    '> quoted\n>\n> second para\n',
    '| a | b |\n| --- | --- |\n| 1 | x \\| y |\n',
    '```js\nconst a = 1;\n```\n',
    '- [ ] open item\n- [x] done item\n',
  ])('is stable: serializing twice gives the same Markdown (%#)', (src) => {
    const once = fresh(src);
    expect(fresh(once)).toBe(once);
  });

  it('keeps the meaning of the manuscript (same document after a full rewrite)', () => {
    const rewritten = fresh(MANUSCRIPT);
    expect(load(rewritten).state.doc.toJSON()).toEqual(load(MANUSCRIPT).state.doc.toJSON());
  });
});

describe('tables', () => {
  it('cannot nest a table (or any block) inside a table cell', () => {
    const { state } = load('| a | b |\n| --- | --- |\n| 1 | 2 |\n');
    const cellPos = state.doc.resolve(4).before(3); // inside the first header cell's paragraph
    const table = schema.nodes.table.create(null, [
      schema.nodes.tableRow.create(null, [schema.nodes.tableHeader.create(null, schema.nodes.paragraph.create())]),
    ]);
    const tr = state.tr.replaceWith(cellPos + 1, cellPos + 1, table);
    // ProseMirror refuses the content outright or places it outside the cell.
    let nested = false;
    tr.doc.descendants((node, _pos, parent) => {
      if (node.type.name === 'table' && parent && ['tableCell', 'tableHeader'].includes(parent.type.name)) nested = true;
    });
    expect(nested).toBe(false);
  });
});

describe('checklists', () => {
  it('parses GFM task lists as checklist items and writes them back', () => {
    const { state } = load('- [ ] open\n- [x] done\n');
    const list = state.doc.child(0);
    expect(list.type.name).toBe('taskList');
    expect(list.child(1).attrs.checked).toBe(true);
    expect(fresh('- [ ] open\n- [x] done\n')).toBe('- [ ] open\n- [x] done\n');
  });

  it('ticking an item rewrites only that list', () => {
    const out = save('Intro.\n\n- [ ] open\n- [ ] other\n\nEnd.\n', (state) => {
      const listPos = startOf(state.doc, 1) - 1;
      const firstItemPos = listPos + 1;
      return state.apply(state.tr.setNodeMarkup(firstItemPos, undefined, { checked: true }));
    });
    expect(out).toBe('Intro.\n\n- [x] open\n- [ ] other\n\nEnd.\n');
  });
});

describe('safety', () => {
  it('turns preservation off when the editor document does not line up with the parse', () => {
    const parsed = parseMarkdown('One.\n\nTwo.\n');
    const other = PMNode.fromJSON(schema, parseMarkdown('# Different\n').doc);
    const source = new SourceMap(parsed, other);
    expect(source.aligned).toBe(false);
    expect(serializeMarkdown(other, source, parsed.style)).toBe('# Different\n');
  });

  it('detects the file\'s quote-escaping and emphasis style', () => {
    expect(detectStyle('\\"a\\" \\"b\\" "c"').escapeDoubleQuotes).toBe(true);
    expect(detectStyle('"a" "b" \\"c\\"').escapeDoubleQuotes).toBe(false);
    expect(detectStyle('_a_ and _b_ and *c*').emphasis).toBe('_');
  });

  it('selection helpers stay usable on the parsed document', () => {
    const { state } = load(MANUSCRIPT);
    expect(() => TextSelection.create(state.doc, 1)).not.toThrow();
  });
});
