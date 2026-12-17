import { useCallback, useEffect, useRef, useState } from 'react';
import { useBookStore } from '../../../stores/bookStore';
import { useDashboardStore } from '../../../stores/dashboardStore';
import { useViewStore } from '../../../stores/viewStore';
import { useWorkspaceStore } from '../../../stores/workspaceStore';
import { useChatLibraryStore } from '../../../stores/chatLibraryStore';
import { chatTouchesChapter } from '@domain/chatLibrary';
import { Icon } from '../../common/Icon';
import { ProseViewer, useBookFile } from '../../common/ProseViewer';
import { VersionHistoryModal } from '../../common/VersionHistoryModal';
import { BookFileEditor, type BookFileEditorHandle } from '../../Editor/BookFileEditor';
import { captureScrollAnchor, restoreScrollAnchor } from '../../../util/scrollAnchor';
import { caretInside, readSelectedPassage, showHeldHighlight } from '../../../util/selectedPassage';
import { useChapterSelectionStore } from '../../../stores/chapterSelectionStore';
import { UnsavedTextBanner } from '../../Manuscript/UnsavedTextBanner';
import { useChapterFind } from '../../Editor/useChapterFind';
import { FindReplaceModal } from '../../Files/FindReplaceModal';
import { MarkupPanel } from '../../Manuscript/MarkupPanel';
import { useMarkup } from '../../Manuscript/useMarkup';
import { useMarkupStore } from '../../../stores/markupStore';

type Mode = 'reader' | 'editor' | 'raw';
const MODES: { id: Mode; label: string }[] = [
  { id: 'reader', label: 'Reader' },
  { id: 'editor', label: 'Editor' },
  { id: 'raw', label: 'RAW' },
];

function humanize(slug: string): string {
  return slug
    .split('-')
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

/** "02-the-burger" → "Ch 2 — The Burger"; front/back matter get their plain title. */
function chapterLabel(slug: string): string {
  const back = slug.match(/^z(\d+)-(.+)$/i);
  if (back) return humanize(back[2]);
  const front = slug.match(/^00-(\d+)-(.+)$/);
  if (front) return humanize(front[2]);
  const body = slug.match(/^(\d+)-(.+)$/);
  if (body) return `Ch ${parseInt(body[1], 10)} — ${humanize(body[2])}`;
  return slug;
}

/**
 * The Workspace's chapter pane: chapter dropdown + scrubber dots, and the
 * same Reader / Editor / RAW switch as the Manuscript screen — the editor is
 * the Manuscript's own (BookFileEditor), with all its protections, so you can
 * edit beside the chat. The reader refreshes live as agents write.
 */
export function ChapterTab(): React.ReactElement {
  const activeSlug = useBookStore((s) => s.activeSlug);
  const chapters = useBookStore((s) => s.chapters);
  const dashboardData = useDashboardStore((s) => s.data);
  const { navigate } = useViewStore();

  const [selected, setSelected] = useState<string | null>(null);
  const [historyPath, setHistoryPath] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>('reader');
  const editorRef = useRef<BookFileEditorHandle | null>(null);
  /** The area that shows the Reader, Editor or RAW (for keeping your place across a switch). */
  const viewRef = useRef<HTMLDivElement | null>(null);
  const [bookSearch, setBookSearch] = useState<string | null>(null);
  const find = useChapterFind({
    viewRef,
    surface: 'workspace',
    mode,
    targetKey: `${activeSlug}:${selected}`,
    editorRef,
    onSearchBook: setBookSearch,
  });

  // Tell the rest of the workspace which chapter is open (chat lists by chapter).
  useEffect(() => {
    useWorkspaceStore.setState({ openChapterKey: selected ? `chapters/${selected}` : null });
  }, [selected]);
  const chapterChatCount = useChatLibraryStore((s) =>
    selected ? s.entries.filter((e) => !e.conversation.archived && chatTouchesChapter(e, `chapters/${selected}`)).length : 0,
  );

  // Book switch → reset so the new book's default is adopted.
  useEffect(() => {
    setSelected(null);
    setHistoryPath(null);
    setMode('reader');
  }, [activeSlug]);

  // ── The selected passage goes to the chat with the next message ─────────
  const held = useChapterSelectionStore((s) => s.held);
  const sent = useChapterSelectionStore((s) => s.sent);
  const focus = useChapterSelectionStore((s) => s.focus);
  const handledFocusRef = useRef(focus?.seq ?? 0);
  // "Ask in Workspace" from the Manuscript: show that chapter.
  useEffect(() => {
    if (!focus || focus.seq === handledFocusRef.current || focus.bookSlug !== activeSlug) return;
    handledFocusRef.current = focus.seq;
    setSelected(focus.slug);
  }, [focus, activeSlug]);
  // A held passage from another chapter or book no longer applies.
  useEffect(() => {
    const { held: current, sent: waiting } = useChapterSelectionStore.getState();
    const here = (p: { bookSlug: string; path: string } | null): boolean =>
      !p || (p.bookSlug === activeSlug && p.path === `chapters/${selected}/draft.md`);
    if (!here(current) || !here(waiting)) useChapterSelectionStore.getState().forget();
  }, [activeSlug, selected]);
  useEffect(() => {
    if (!held && !sent) showHeldHighlight(null);
  }, [held, sent]);
  // Hold whatever the writer selects in the chapter; a plain click in the
  // chapter lets it go. Clicking into the chat box keeps it.
  useEffect(() => {
    if (!activeSlug || !selected) return;
    const path = `chapters/${selected}/draft.md`;
    const update = (): void => {
      const view = viewRef.current;
      const found = readSelectedPassage(view, path, chapterLabel(selected));
      if (found) {
        useChapterSelectionStore.getState().hold({ ...found.passage, bookSlug: activeSlug });
        showHeldHighlight(found.range);
      } else if (caretInside(view)) {
        useChapterSelectionStore.getState().clear();
      }
    };
    document.addEventListener('selectionchange', update);
    const view = viewRef.current;
    view?.addEventListener('select', update, true); // RAW text box
    view?.addEventListener('keyup', update, true);
    view?.addEventListener('mouseup', update, true);
    return () => {
      document.removeEventListener('selectionchange', update);
      view?.removeEventListener('select', update, true);
      view?.removeEventListener('keyup', update, true);
      view?.removeEventListener('mouseup', update, true);
    };
  }, [activeSlug, selected, mode]);

  /** Switching Editor ⇄ RAW carries unsaved work across. */
  const changeMode = async (next: Mode): Promise<void> => {
    if (next === mode) return;
    const place = captureScrollAnchor(viewRef.current);
    if (mode !== 'reader' && next !== 'reader') await editorRef.current?.prepareModeSwitch();
    if (mode !== 'reader' && next === 'reader') await editorRef.current?.hideRibbon();
    setMode(next);
    restoreScrollAnchor(() => viewRef.current, place);
  };

  /**
   * A chapter the editor followed to its new name, until the chapter list
   * catches up (it refreshes a moment after a restructure) — the default
   * selection below mustn't jump to another chapter meanwhile.
   */
  const awaitedSlugRef = useRef<string | null>(null);

  /** The chapter was renamed/moved (follow it) or archived (back to the reader). */
  const handlePathChange = useCallback((next: string | null) => {
    const slug = next?.match(/^chapters\/([^/]+)\/draft\.md$/)?.[1];
    if (slug) {
      awaitedSlugRef.current = slug;
      // Never wait forever (e.g. if the list refresh fails).
      setTimeout(() => {
        if (awaitedSlugRef.current === slug) awaitedSlugRef.current = null;
      }, 5000);
      setSelected(slug);
    } else {
      setMode('reader');
    }
  }, []);

  // Default: the most recently modified chapter draft (dashboard recent files,
  // kept fresh by the always-mounted LibraryView), else the last written chapter.
  useEffect(() => {
    if (chapters.length === 0) return;
    if (selected !== null && chapters.some((c) => c.slug === selected)) {
      if (awaitedSlugRef.current === selected) awaitedSlugRef.current = null;
      return;
    }
    if (selected !== null && awaitedSlugRef.current === selected) return; // list still catching up

    let fallback: string | null = null;
    if (dashboardData?.bookSlug === activeSlug) {
      const recentChapter = [...dashboardData.recentFiles]
        .sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt))
        .map((f) => f.path.match(/^chapters\/([^/]+)\/draft\.md$/)?.[1])
        .find((slug) => slug && chapters.some((c) => c.slug === slug));
      fallback = recentChapter ?? null;
    }
    if (!fallback) {
      const written = chapters.filter((c) => c.wordCount > 0);
      fallback = (written[written.length - 1] ?? chapters[chapters.length - 1]).slug;
    }
    setSelected(fallback);
  }, [chapters, selected, dashboardData, activeSlug]);

  const { content, loading, error } = useBookFile(
    activeSlug,
    selected ? `chapters/${selected}/draft.md` : null,
  );

  // ── Markup: the same comments as in the Manuscript, beside the chat ──────
  const currentView = useViewStore((s) => s.currentView);
  const companionTab = useWorkspaceStore((s) => s.companionTab);
  const [markupOn, setMarkupOn] = useState(false);
  const markupAvailable = Boolean(selected && !error && mode !== 'raw');
  const markup = useMarkup({
    viewRef,
    bookSlug: activeSlug,
    chapterSlug: selected,
    showing: markupOn && markupAvailable,
    shortcut: currentView === 'workspace' && companionTab === 'chapter' && markupAvailable,
    turnOn: () => setMarkupOn(true),
    // The passage was for the comment, not for the next chat message.
    onCommentAdded: () => {
      useChapterSelectionStore.getState().clear();
      showHeldHighlight(null);
    },
  });
  /** The comments go to the chat beside: the card above its input offers Discuss or Revise. */
  const sendMarkup = (): void => {
    if (!selected || markup.count === 0) return;
    useMarkupStore.getState().setPendingSend({ bookSlug: activeSlug, chapterSlug: selected, chapterTitle: chapterLabel(selected) });
  };
  // Comments beside the text when the pane is wide enough, else under it.
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const [wide, setWide] = useState(false);
  useEffect(() => {
    const el = bodyRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => setWide(entry.contentRect.width >= 720));
    observer.observe(el);
    return () => observer.disconnect();
  }, [chapters.length]);

  if (chapters.length === 0) {
    return (
      <div className="flex flex-1 items-center justify-center px-6 text-center text-sm text-ne-ink-faint">
        Chapters appear here as Verity drafts them.
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {activeSlug && <UnsavedTextBanner bookSlug={activeSlug} />}
      {/* Chapter select + scrubber */}
      <div className="flex shrink-0 items-center gap-3 border-b border-ne-line-soft px-3 py-2">
        <select
          value={selected ?? ''}
          onChange={(e) => setSelected(e.target.value)}
          className="min-w-0 max-w-[60%] shrink-0 rounded-md border border-ne-line bg-ne-bg2 px-2 py-1 text-[11px] text-ne-ink-dim outline-none transition-colors hover:border-ne-brass/50"
          title="Select chapter"
        >
          {chapters.map((chapter) => (
            <option key={chapter.slug} value={chapter.slug}>
              {chapterLabel(chapter.slug)}
              {chapter.wordCount > 0 ? ` · ${chapter.wordCount.toLocaleString()}w` : ''}
            </option>
          ))}
        </select>
        <div className="flex min-w-0 shrink flex-wrap items-center gap-[5px]">
          {chapters.map((chapter) => (
            <button
              key={chapter.slug}
              onClick={() => setSelected(chapter.slug)}
              title={chapterLabel(chapter.slug)}
              className={`h-[7px] w-[7px] shrink-0 rounded-full transition-colors ${
                chapter.slug === selected
                  ? 'bg-ne-brass-hi shadow-[0_0_7px_rgba(232,201,136,.7)]'
                  : chapter.wordCount > 0
                    ? 'bg-ne-brass'
                    : 'bg-ne-bg3'
              }`}
            />
          ))}
        </div>
        {/* Reader / Editor / RAW, centered in the free space between the dots and History */}
        <div className="flex min-w-0 flex-1 justify-center">
          <div className="flex shrink-0 overflow-hidden rounded-[7px] border border-ne-line" role="group" aria-label="Chapter view">
            {MODES.map((option) => (
              <button
                key={option.id}
                onClick={() => void changeMode(option.id)}
                aria-pressed={option.id === mode}
                className={`px-2.5 py-1 text-[11px] transition-colors ${
                  option.id === mode ? 'bg-ne-bg2 text-ne-ink' : 'text-ne-ink-faint hover:text-ne-ink-dim'
                }`}
              >
                {option.label}
              </button>
            ))}
          </div>
        </div>
        {selected && !error && (
          <button
            onClick={() => setHistoryPath(`chapters/${selected}/draft.md`)}
            title="Version history"
            className="flex shrink-0 items-center gap-1 rounded-md border border-ne-line bg-ne-bg2 px-2 py-1 text-[11px] text-ne-ink-dim transition-colors hover:border-ne-brass/50 hover:text-ne-ink"
          >
            <Icon name="history" size={10} strokeWidth={2} />
            History
          </button>
        )}
      </div>

      {/* No notice for a held passage: it stays highlighted in the chapter while
          the writer types, and a plain click in the chapter lets it go. */}
      <div ref={bodyRef} className={`flex min-h-0 flex-1 ${wide ? 'flex-row' : 'flex-col'}`}>
      <div ref={viewRef} className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      {find.overlay}
      {mode !== 'reader' && selected && activeSlug ? (
        <BookFileEditor
          key={`${activeSlug}:${selected}`}
          ref={editorRef}
          surface="workspace"
          bookSlug={activeSlug}
          filePath={`chapters/${selected}/draft.md`}
          ribbonExtra={find.ribbonBar}
          mode={mode}
          chapterTitle={chapterLabel(selected)}
          onPathChange={handlePathChange}
          onClose={() => {
            // The ribbon has already slid away (in the editor); keep the place.
            const place = captureScrollAnchor(viewRef.current);
            setMode('reader');
            restoreScrollAnchor(() => viewRef.current, place);
          }}
        />
      ) : (
        /* Typeset draft */
        <div data-scroll-root className="min-h-0 flex-1 overflow-y-auto px-8 py-6 pb-14">
          {error ? (
            <div className="pt-8 text-center text-sm text-ne-ink-faint">
              No draft yet for {selected ? chapterLabel(selected) : 'this chapter'}.
            </div>
          ) : loading ? (
            <div className="pt-8 text-center text-sm text-ne-ink-faint">Loading…</div>
          ) : (
            <ProseViewer content={content} />
          )}
        </div>
      )}
      </div>
      {markupOn && markupAvailable && (
        <MarkupPanel
          markup={markup}
          placement={wide ? 'side' : 'bottom'}
          canComment={held !== null}
          onSend={sendMarkup}
          onClose={() => setMarkupOn(false)}
          sendLabel="Send to chat…"
          sendTitle="Put every comment in the chat beside, to discuss or to revise"
        />
      )}
      </div>

      {/* Chats about this chapter + jump to the manuscript view */}
      {selected && (
        <div className="flex shrink-0 items-center justify-end gap-4 border-t border-ne-line-soft px-4 py-1.5">
          {markupAvailable && (
            <button
              onClick={() => setMarkupOn((on) => !on)}
              aria-pressed={markupOn}
              title={markupOn ? 'Hide markup' : 'Markup: comment on passages as you read; send the comments to the chat'}
              className={`mr-auto flex shrink-0 items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] transition-colors ${
                markupOn
                  ? 'border-ne-brass/50 bg-ne-brass/15 text-ne-brass'
                  : 'border-ne-line bg-ne-bg2 text-ne-ink-dim hover:border-ne-brass/50 hover:text-ne-ink'
              }`}
            >
              <Icon name="pencil" size={10} strokeWidth={2} />
              Markup{markup.count > 0 ? ` · ${markup.count}` : ''}
            </button>
          )}

          {chapterChatCount > 0 && (
            <button
              onClick={() => {
                useChatLibraryStore.getState().setFilters({ query: '', fileKeys: [`chapters/${selected}`], agent: null, phase: null, tagIds: [] });
                useWorkspaceStore.getState().setCompanionTab('chats');
              }}
              className="text-[11px] text-ne-ink-dim transition-colors hover:text-ne-brass-hi"
              title="Chats that changed this chapter or were sent a passage from it"
            >
              Chats about this chapter ({chapterChatCount}) →
            </button>
          )}
          <button
            onClick={() => navigate('manuscript', { chapterSlug: selected })}
            className="text-[11px] text-ne-ink-dim transition-colors hover:text-ne-brass-hi"
          >
            Open in Manuscript →
          </button>
        </div>
      )}

      {bookSearch !== null && <FindReplaceModal initialQuery={bookSearch} onClose={() => setBookSearch(null)} />}
      {historyPath && activeSlug && (
        <VersionHistoryModal
          bookSlug={activeSlug}
          filePath={historyPath}
          onClose={() => setHistoryPath(null)}
        />
      )}
    </div>
  );
}
