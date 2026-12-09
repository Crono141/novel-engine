import { Node, mergeAttributes, type AnyExtension } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import HardBreak from '@tiptap/extension-hard-break';
import TextAlign from '@tiptap/extension-text-align';
import { TableCell, TableHeader, TableKit } from '@tiptap/extension-table';
import { TaskItem, TaskList } from '@tiptap/extension-list';

/**
 * Markdown the editor cannot represent (raw HTML, unknown Pandoc spans or
 * divs, link definitions, …) is kept verbatim as an atom: shown as a small
 * protected chip, never rewritten, and deletable as a whole.
 */
export const RawBlock = Node.create({
  name: 'rawBlock',
  group: 'block',
  atom: true,
  selectable: true,
  addAttributes() {
    return { raw: { default: '' } };
  },
  parseHTML() {
    return [{ tag: 'div[data-raw-block]', getAttrs: (el) => ({ raw: (el as HTMLElement).textContent ?? '' }) }];
  },
  renderHTML({ node, HTMLAttributes }) {
    return [
      'div',
      mergeAttributes(HTMLAttributes, {
        'data-raw-block': '',
        class: 'ne-raw-block',
        title: 'Kept exactly as written — edit it in RAW',
      }),
      node.attrs.raw as string,
    ];
  },
});

export const RawInline = Node.create({
  name: 'rawInline',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  addAttributes() {
    return { raw: { default: '' } };
  },
  parseHTML() {
    return [{ tag: 'span[data-raw-inline]', getAttrs: (el) => ({ raw: (el as HTMLElement).textContent ?? '' }) }];
  },
  renderHTML({ node, HTMLAttributes }) {
    return [
      'span',
      mergeAttributes(HTMLAttributes, {
        'data-raw-inline': '',
        class: 'ne-raw-inline',
        title: 'Kept exactly as written — edit it in RAW',
      }),
      node.attrs.raw as string,
    ];
  },
});

/**
 * Hard break that remembers how it was written, so an edited paragraph keeps a
 * plain line break (`soft`), a backslash break or two trailing spaces as-is.
 * New breaks (Shift+Enter) are written as Pandoc/CommonMark backslash breaks.
 */
export const SourceHardBreak = HardBreak.extend({
  addAttributes() {
    return {
      source: {
        default: 'backslash',
        parseHTML: (el) => el.getAttribute('data-source') ?? 'backslash',
        renderHTML: (attrs) => ({ 'data-source': attrs.source as string }),
      },
    };
  },
});

/**
 * Markdown (pipe) table cells hold a single line of inline text, so cells
 * accept exactly one paragraph — no nested tables, lists or extra paragraphs
 * that could not be written back.
 */
export const MarkdownTableCell = TableCell.extend({ content: 'paragraph' });
export const MarkdownTableHeader = TableHeader.extend({ content: 'paragraph' });

/** The editor's schema: everything the Markdown converter maps to and from. */
export function editorExtensions(): AnyExtension[] {
  return [
    StarterKit.configure({
      hardBreak: false,
      // A trailing empty paragraph would change the document on load.
      trailingNode: false,
      link: { openOnClick: false, autolink: false, linkOnPaste: true },
    }),
    SourceHardBreak,
    TextAlign.configure({
      types: ['heading', 'paragraph'],
      alignments: ['left', 'center', 'right', 'justify'],
      defaultAlignment: null,
    }),
    TableKit.configure({ table: { resizable: false }, tableCell: false, tableHeader: false }),
    MarkdownTableCell,
    MarkdownTableHeader,
    TaskList,
    TaskItem.configure({ nested: true }),
    RawBlock,
    RawInline,
  ];
}
