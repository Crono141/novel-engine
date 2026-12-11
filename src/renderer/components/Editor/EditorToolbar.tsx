import { useEditorState, type Editor } from '@tiptap/react';

type ToolbarProps = { editor: Editor; disabled?: boolean };

/** 16px stroke icons for the formatting toolbar. */
const PATHS: Record<string, string> = {
  undo: 'M9 14 4 9l5-5M4 9h10.5a5.5 5.5 0 0 1 0 11H11',
  redo: 'm15 14 5-5-5-5M20 9H9.5a5.5 5.5 0 0 0 0 11H13',
  alignLeft: 'M21 6H3M15 12H3M17 18H3',
  alignCenter: 'M21 6H3M17 12H7M19 18H5',
  alignRight: 'M21 6H3M21 12H9M21 18H7',
  alignJustify: 'M3 6h18M3 12h18M3 18h18',
  bulletList: 'M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01',
  orderedList: 'M10 6h11M10 12h11M10 18h11M4 6h1v4M4 10h2M6 18H4c0-1 2-2 2-3s-1-1.5-2-1',
  checklist: 'M3 5h4v4H3zM3 15h4v4H3zM4 7l1 1 2-2M11 7h10M11 17h10',
  quote: 'M3 21c3 0 7-1 7-8V5c0-1.25-.756-2.017-2-2H4c-1.25 0-2 .75-2 1.972V11c0 1.25.75 2 2 2 1 0 1 0 1 1v1c0 1-1 2-2 2s-1 .008-1 1.031V20c0 1 0 1 1 1zM15 21c3 0 7-1 7-8V5c0-1.25-.757-2.017-2-2h-4c-1.25 0-2 .75-2 1.972V11c0 1.25.75 2 2 2h.75c0 2.25.25 4-2.75 4v3c0 1 0 1 1 1z',
  rule: 'M3 12h4M10 12h4M17 12h4',
  table: 'M3 3h18v18H3zM3 9h18M3 15h18M9 3v18M15 3v18',
  clear: 'M4 7V4h16v3M5 20h6M13 4 8 20M15 15l5 5M20 15l-5 5',
};

function Glyph({ name }: { name: keyof typeof PATHS }): React.ReactElement {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={PATHS[name]} />
    </svg>
  );
}

function ToolButton({
  label,
  active = false,
  disabled = false,
  onClick,
  children,
}: {
  label: string;
  active?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}): React.ReactElement {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active}
      disabled={disabled}
      // Keep the editor's selection when clicking toolbar buttons.
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      className={`flex h-7 min-w-7 items-center justify-center rounded px-1.5 text-[13px] transition-colors disabled:cursor-not-allowed disabled:opacity-35 ${
        active ? 'bg-ne-brass-dim text-ne-ink' : 'text-ne-ink-dim hover:bg-ne-bg2 hover:text-ne-ink'
      }`}
    >
      {children}
    </button>
  );
}

const Divider = (): React.ReactElement => <span className="mx-1 h-5 w-px shrink-0 bg-ne-line" aria-hidden="true" />;

type BlockType = 'paragraph' | 'h1' | 'h2' | 'h3';

/** Word-processor style formatting toolbar for the WYSIWYG editor. */
export function EditorToolbar({ editor, disabled = false }: ToolbarProps): React.ReactElement {
  const state = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      block: (e.isActive('heading', { level: 1 }) ? 'h1'
        : e.isActive('heading', { level: 2 }) ? 'h2'
        : e.isActive('heading', { level: 3 }) ? 'h3'
        : 'paragraph') as BlockType,
      bold: e.isActive('bold'),
      italic: e.isActive('italic'),
      underline: e.isActive('underline'),
      strike: e.isActive('strike'),
      align: (['center', 'right', 'justify'].find((a) => e.isActive({ textAlign: a })) ?? 'left') as string,
      bulletList: e.isActive('bulletList'),
      orderedList: e.isActive('orderedList'),
      taskList: e.isActive('taskList'),
      blockquote: e.isActive('blockquote'),
      inTable: e.isActive('table'),
      canUndo: e.can().undo(),
      canRedo: e.can().redo(),
    }),
  });

  const chain = () => editor.chain().focus();
  const setBlock = (block: BlockType): void => {
    if (block === 'paragraph') chain().setParagraph().run();
    else chain().setHeading({ level: Number(block.slice(1)) as 1 | 2 | 3 }).run();
  };
  const setAlign = (align: string): void => {
    if (align === 'left') chain().unsetTextAlign().run();
    else chain().setTextAlign(align).run();
  };

  return (
    <div
      role="toolbar"
      aria-label="Formatting"
      className={`flex shrink-0 flex-wrap items-center justify-center gap-0.5 border-b border-ne-line-soft px-4 py-1.5 ${disabled ? 'pointer-events-none opacity-50' : ''}`}
    >
      <ToolButton label="Undo (Ctrl+Z)" disabled={!state.canUndo} onClick={() => chain().undo().run()}><Glyph name="undo" /></ToolButton>
      <ToolButton label="Redo (Ctrl+Shift+Z)" disabled={!state.canRedo} onClick={() => chain().redo().run()}><Glyph name="redo" /></ToolButton>
      <Divider />

      <select
        aria-label="Paragraph style"
        value={state.block}
        onChange={(e) => setBlock(e.target.value as BlockType)}
        className="h-7 rounded border border-ne-line bg-ne-bg1 px-1.5 text-[12px] text-ne-ink outline-none focus:border-ne-brass/60"
      >
        <option value="paragraph">Normal text</option>
        <option value="h1">Heading 1</option>
        <option value="h2">Heading 2</option>
        <option value="h3">Heading 3</option>
      </select>
      <Divider />

      <ToolButton label="Bold (Ctrl+B)" active={state.bold} onClick={() => chain().toggleBold().run()}><span className="font-bold">B</span></ToolButton>
      <ToolButton label="Italic (Ctrl+I)" active={state.italic} onClick={() => chain().toggleItalic().run()}><span className="font-ne-serif italic">I</span></ToolButton>
      <ToolButton label="Underline (Ctrl+U)" active={state.underline} onClick={() => chain().toggleUnderline().run()}><span className="underline">U</span></ToolButton>
      <ToolButton label="Strikethrough" active={state.strike} onClick={() => chain().toggleStrike().run()}><span className="line-through">S</span></ToolButton>
      <ToolButton label="Clear formatting" onClick={() => chain().unsetAllMarks().run()}><Glyph name="clear" /></ToolButton>
      <Divider />

      <ToolButton label="Align left" active={state.align === 'left'} onClick={() => setAlign('left')}><Glyph name="alignLeft" /></ToolButton>
      <ToolButton label="Center" active={state.align === 'center'} onClick={() => setAlign('center')}><Glyph name="alignCenter" /></ToolButton>
      <ToolButton label="Align right" active={state.align === 'right'} onClick={() => setAlign('right')}><Glyph name="alignRight" /></ToolButton>
      <ToolButton label="Justify" active={state.align === 'justify'} onClick={() => setAlign('justify')}><Glyph name="alignJustify" /></ToolButton>
      <Divider />

      <ToolButton label="Bulleted list" active={state.bulletList} onClick={() => chain().toggleBulletList().run()}><Glyph name="bulletList" /></ToolButton>
      <ToolButton label="Numbered list" active={state.orderedList} onClick={() => chain().toggleOrderedList().run()}><Glyph name="orderedList" /></ToolButton>
      <ToolButton label="Checklist" active={state.taskList} onClick={() => chain().toggleTaskList().run()}><Glyph name="checklist" /></ToolButton>
      <ToolButton label="Block quote" active={state.blockquote} onClick={() => chain().toggleBlockquote().run()}><Glyph name="quote" /></ToolButton>
      <ToolButton label="Scene break" onClick={() => chain().setHorizontalRule().run()}><Glyph name="rule" /></ToolButton>
      <Divider />

      <ToolButton
        label="Insert table"
        active={state.inTable}
        disabled={state.inTable}
        onClick={() => chain().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()}
      >
        <Glyph name="table" />
      </ToolButton>
      {state.inTable && (
        <>
          <ToolButton label="Add row below" onClick={() => chain().addRowAfter().run()}><span className="text-[11px]">+Row</span></ToolButton>
          <ToolButton label="Add column right" onClick={() => chain().addColumnAfter().run()}><span className="text-[11px]">+Col</span></ToolButton>
          <ToolButton label="Delete row" onClick={() => chain().deleteRow().run()}><span className="text-[11px]">−Row</span></ToolButton>
          <ToolButton label="Delete column" onClick={() => chain().deleteColumn().run()}><span className="text-[11px]">−Col</span></ToolButton>
          <ToolButton label="Delete table" onClick={() => chain().deleteTable().run()}><span className="text-[11px]">Delete table</span></ToolButton>
        </>
      )}
    </div>
  );
}
