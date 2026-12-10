import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { getSchema } from '@tiptap/core';
import { Node as PMNode } from '@tiptap/pm/model';
import { EditorState } from '@tiptap/pm/state';
import { editorExtensions } from './editorExtensions';
import { parseMarkdown, serializeMarkdown, SourceMap } from './markdownDoc';

/**
 * Opt-in fidelity check against real manuscripts (read-only):
 *
 *   NE_REAL_BOOKS="$HOME/.config/Novel Engine/books" npx vitest run realManuscripts
 *
 * For every Markdown file under the books folder: opening and saving without
 * edits is byte-identical; typing into one paragraph changes only that
 * paragraph's lines; and a full rewrite still parses to the same document.
 */
const booksDir = process.env.NE_REAL_BOOKS;

function markdownFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    if (entry.startsWith('.') || entry === '_archived' || entry === 'dist') continue;
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...markdownFiles(full));
    else if (entry.endsWith('.md')) out.push(full);
  }
  return out;
}

const files = booksDir ? markdownFiles(booksDir) : [];
const schema = getSchema(editorExtensions());

describe.skipIf(!booksDir)('real manuscripts (NE_REAL_BOOKS)', () => {
  it('found Markdown files to check', () => {
    expect(files.length).toBeGreaterThan(0);
  });

  describe.each(files.map((f) => [path.relative(booksDir ?? '', f), f]))('%s', (_name, file) => {
    const original = readFileSync(file, 'utf-8');
    const parsed = parseMarkdown(original);
    const doc = PMNode.fromJSON(schema, parsed.doc);
    const source = new SourceMap(parsed, doc);

    it('lines up block for block with the parse', () => {
      expect(source.aligned || original.trim() === '').toBe(true);
    });

    it('saves byte for byte when nothing was edited', () => {
      expect(serializeMarkdown(doc, source, parsed.style)).toBe(original);
    });

    it('changes only the edited paragraph', () => {
      let index = -1;
      doc.forEach((child, _offset, i) => {
        if (index === -1 && child.type.name === 'paragraph' && child.textContent.length > 0) index = i;
      });
      if (index === -1) return;
      let pos = 0;
      for (let i = 0; i < index; i++) pos += doc.child(i).nodeSize;
      const state = EditorState.create({ doc });
      const edited = state.apply(state.tr.insertText('EDIT ', pos + 1)).doc;
      const out = serializeMarkdown(edited, source, parsed.style);

      const before = original.split('\n');
      const after = out.split('\n');
      const changed = after.filter((line, i) => line !== before[i]);
      expect(after.length).toBe(before.length);
      expect(changed.length).toBeGreaterThan(0);
      expect(changed.every((line) => line.includes('EDIT '))).toBe(true);
    });

    it('a full rewrite keeps the same document', () => {
      const rewritten = serializeMarkdown(doc, null, parsed.style);
      const reparsed = PMNode.fromJSON(schema, parseMarkdown(rewritten).doc);
      expect(reparsed.toJSON()).toEqual(doc.toJSON());
    });
  });
});
