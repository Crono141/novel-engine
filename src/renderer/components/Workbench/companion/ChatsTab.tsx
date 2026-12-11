import { useEffect, useMemo, useRef, useState } from 'react';
import { PIPELINE_PHASES } from '@domain/constants';
import type { AgentName, PipelinePhaseId } from '@domain/types';
import {
  chatFileTags,
  displayTitle,
  filterChats,
  type BookTag,
  type ChatFileTag,
  type ChatListEntry,
  type ChatSort,
} from '@domain/chatLibrary';
import { useBookStore } from '../../../stores/bookStore';
import { useChatStore } from '../../../stores/chatStore';
import { initChatLibraryListener, openChatInWorkspace, useChatLibraryStore } from '../../../stores/chatLibraryStore';
import { agentColor } from '../../common/agentColors';
import { Icon } from '../../common/Icon';
import { chatWhen } from '../../../util/chatTime';

const PHASE_LABELS = new Map(PIPELINE_PHASES.map((p) => [p.id, p.label]));

const chip = 'rounded-full border border-ne-line bg-ne-bg2 px-1.5 py-px text-[10px] text-ne-ink-dim';
const select =
  'min-w-0 rounded-md border border-ne-line bg-ne-bg2 px-1.5 py-1 text-[11px] text-ne-ink-dim outline-none transition-colors hover:border-ne-brass/50';

/**
 * The Workspace's Chats tab: every chat of the book, searchable (titles and
 * messages) and filterable by the chapters and files it changed, agent,
 * phase and the writer's own tags. Rename, pin, tag, archive and delete here.
 */
export function ChatsTab(): React.ReactElement {
  const activeSlug = useBookStore((s) => s.activeSlug);
  const { entries, tags, filters, matchedIds, bookSlug, load, setFilters } = useChatLibraryStore();
  const activeId = useChatStore((s) => s.activeConversation?.id ?? null);
  const chapters = useBookStore((s) => s.chapters);
  const [manageTags, setManageTags] = useState(false);
  // Chapter tags only for chapters that exist now (old folder names stay linked, unshown).
  const liveChapters = useMemo(() => new Set(chapters.map((c) => `chapters/${c.slug}`)), [chapters]);
  const tagsOf = (e: ChatListEntry): ChatFileTag[] => chatFileTags(e).filter((t) => t.kind !== 'chapter' || liveChapters.has(t.key));
  // Empty chats (nothing sent yet) are left out, unless one is open.
  const listed = useMemo(() => entries.filter((e) => e.messageCount > 0 || e.conversation.id === activeId), [entries, activeId]);

  useEffect(() => {
    initChatLibraryListener();
    if (activeSlug && bookSlug !== activeSlug) void load(activeSlug);
  }, [activeSlug, bookSlug, load]);

  const shown = useMemo(() => filterChats(listed, filters, matchedIds), [listed, filters, matchedIds]);

  // Filter choices come from what the book's chats actually touch.
  const fileChoices = useMemo(() => {
    const byKey = new Map<string, ChatFileTag>();
    for (const e of listed) for (const t of tagsOf(e)) byKey.set(t.key, t);
    return [...byKey.values()].sort((a, b) => a.order - b.order || a.label.localeCompare(b.label));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listed, liveChapters]);
  const agentChoices = useMemo(() => [...new Set(entries.map((e) => e.conversation.agentName))].sort(), [entries]);
  const phaseChoices = useMemo(
    () => PIPELINE_PHASES.filter((p) => entries.some((e) => e.conversation.pipelinePhase === p.id)),
    [entries],
  );
  const archivedCount = listed.filter((e) => e.conversation.archived).length;
  const filtered = filters.query.trim() !== '' || filters.fileKeys.length > 0 || filters.agent !== null || filters.phase !== null || filters.tagIds.length > 0;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Search + sort */}
      <div className="flex shrink-0 items-center gap-2 border-b border-ne-line-soft px-3 py-2">
        <div className="flex min-w-0 flex-1 items-center gap-1.5 rounded-md border border-ne-line bg-ne-bg0 px-2 py-1 focus-within:border-ne-brass/60">
          <Icon name="search" size={11} strokeWidth={2} className="shrink-0 text-ne-ink-faint" />
          <input
            value={filters.query}
            onChange={(e) => setFilters({ query: e.target.value })}
            placeholder="Search chats and their messages"
            aria-label="Search chats"
            className="min-w-0 flex-1 bg-transparent text-[12px] text-ne-ink outline-none placeholder:text-ne-ink-faint"
          />
          {filters.query && (
            <button onClick={() => setFilters({ query: '' })} title="Clear search" className="text-ne-ink-faint hover:text-ne-ink">
              <Icon name="x" size={10} strokeWidth={2} />
            </button>
          )}
        </div>
        <select
          value={filters.sort}
          onChange={(e) => setFilters({ sort: e.target.value as ChatSort })}
          aria-label="Sort chats"
          className={select}
        >
          <option value="recent">Most recent</option>
          <option value="oldest">Oldest first</option>
          <option value="title">A–Z</option>
        </select>
      </div>

      {/* Filters */}
      <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-ne-line-soft px-3 py-1.5">
        <select
          value={filters.fileKeys[0] ?? ''}
          onChange={(e) => setFilters({ fileKeys: e.target.value ? [e.target.value] : [] })}
          aria-label="Filter by chapter or file"
          className={select}
        >
          <option value="">All chapters & files</option>
          {fileChoices.map((t) => (
            <option key={t.key} value={t.key}>{t.label}</option>
          ))}
        </select>
        {agentChoices.length > 1 && (
          <select
            value={filters.agent ?? ''}
            onChange={(e) => setFilters({ agent: (e.target.value || null) as AgentName | null })}
            aria-label="Filter by agent"
            className={select}
          >
            <option value="">All agents</option>
            {agentChoices.map((a) => <option key={a} value={a}>{a}</option>)}
          </select>
        )}
        {phaseChoices.length > 1 && (
          <select
            value={filters.phase ?? ''}
            onChange={(e) => setFilters({ phase: (e.target.value || null) as PipelinePhaseId | null })}
            aria-label="Filter by phase"
            className={select}
          >
            <option value="">All phases</option>
            {phaseChoices.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
          </select>
        )}
        {tags.length > 0 && (
          <select
            value=""
            onChange={(e) => e.target.value && setFilters({ tagIds: [...filters.tagIds, e.target.value] })}
            aria-label="Filter by tag"
            className={select}
          >
            <option value="">Tag…</option>
            {tags.filter((t) => !filters.tagIds.includes(t.id)).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
        )}
        {filters.tagIds.map((id) => {
          const tag = tags.find((t) => t.id === id);
          return tag ? (
            <button
              key={id}
              onClick={() => setFilters({ tagIds: filters.tagIds.filter((t) => t !== id) })}
              title="Remove this tag filter"
              className="flex items-center gap-1 rounded-full border border-ne-brass/40 bg-ne-brass/10 px-1.5 py-px text-[10px] text-ne-brass-hi"
            >
              #{tag.name}
              <Icon name="x" size={8} strokeWidth={2} />
            </button>
          ) : null;
        })}
        <label className="ml-auto flex cursor-pointer items-center gap-1 text-[10.5px] text-ne-ink-faint" title="Show archived chats">
          <input type="checkbox" checked={filters.showArchived} onChange={(e) => setFilters({ showArchived: e.target.checked })} />
          Archived{archivedCount > 0 ? ` (${archivedCount})` : ''}
        </label>
        <button onClick={() => setManageTags((v) => !v)} className="text-[10.5px] text-ne-ink-faint hover:text-ne-ink" title="Rename or remove the book's tags">
          Tags…
        </button>
      </div>

      {manageTags && <ManageTags tags={tags} onClose={() => setManageTags(false)} />}

      {/* The list */}
      <div className="min-h-0 flex-1 overflow-y-auto py-1">
        {shown.length === 0 ? (
          <div className="px-6 pt-10 text-center text-sm text-ne-ink-faint">
            {listed.length === 0 ? 'No chats yet for this book.' : filtered ? 'No chats match.' : 'No chats to show.'}
          </div>
        ) : (
          shown.map((entry) => (
            <ChatRow key={entry.conversation.id} entry={entry} fileTags={tagsOf(entry)} tags={tags} active={entry.conversation.id === activeId} />
          ))
        )}
      </div>
      <div className="shrink-0 border-t border-ne-line-soft px-3 py-1 text-[10.5px] text-ne-ink-faint">
        {shown.length} of {listed.length - (filters.showArchived ? 0 : archivedCount)} chats
        {filtered && (
          <button
            onClick={() => setFilters({ query: '', fileKeys: [], agent: null, phase: null, tagIds: [] })}
            className="ml-2 text-ne-ink-dim hover:text-ne-ink"
          >
            Clear filters
          </button>
        )}
      </div>
    </div>
  );
}

function ChatRow({ entry, fileTags, tags, active }: { entry: ChatListEntry; fileTags: ChatFileTag[]; tags: BookTag[]; active: boolean }): React.ReactElement {
  const c = entry.conversation;
  const { update, remove, setFilters } = useChatLibraryStore();
  const [menu, setMenu] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [editingTags, setEditingTags] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const ownTags = entry.tagIds.map((id) => tags.find((t) => t.id === id)).filter((t): t is BookTag => Boolean(t));
  const phase = c.pipelinePhase ? PHASE_LABELS.get(c.pipelinePhase) : c.purpose === 'story-planning' ? 'Planning' : null;

  return (
    <div
      data-chat-row={c.id}
      className={`group relative mx-1.5 rounded-md px-2 py-1.5 ${active ? 'bg-ne-bg2' : 'hover:bg-ne-bg1'} ${c.archived ? 'opacity-60' : ''}`}
    >
      {/* The whole row opens the chat; the tag chips and ⋯ menu stop the click so they keep their own jobs. */}
      <div className="flex cursor-pointer items-start gap-2" onClick={() => { if (!renaming) void openChatInWorkspace(c); }}>
        <span className="mt-[5px] inline-block h-[7px] w-[7px] shrink-0 rounded-full" style={{ background: agentColor(c.agentName) }} />
        <div className="min-w-0 flex-1">
          {renaming ? (
            <RenameInput
              initial={displayTitle(c)}
              onDone={(title) => {
                setRenaming(false);
                if (title !== null && title !== c.title) void update(c.id, { title });
              }}
            />
          ) : (
            <button
              className={`block w-full truncate text-left text-[12.5px] ${active ? 'text-ne-brass-hi' : 'text-ne-ink'}`}
              title={displayTitle(c)}
            >
              {c.pinned && <span className="mr-1 text-ne-brass" title="Pinned">•</span>}
              {displayTitle(c)}
            </button>
          )}
          <div className="mt-0.5 flex flex-wrap items-center gap-1 text-[10.5px] text-ne-ink-faint">
            <span>{c.agentName}</span>
            {phase && <span>· {phase}</span>}
            <span>· {entry.messageCount} msg{entry.messageCount === 1 ? '' : 's'}</span>
            {c.archived && <span>· archived</span>}
            {fileTags.map((t) => (
              <button key={t.key} onClick={(e) => { e.stopPropagation(); setFilters({ fileKeys: [t.key] }); }} className={`${chip} hover:text-ne-ink`} title={`Show chats about ${t.label}`}>
                {t.label}
              </button>
            ))}
            {ownTags.map((t) => (
              <button key={t.id} onClick={(e) => { e.stopPropagation(); setFilters({ tagIds: [t.id] }); }} className="rounded-full bg-ne-brass/10 px-1.5 py-px text-[10px] text-ne-brass-hi hover:bg-ne-brass/20" title={`Show chats tagged ${t.name}`}>
                #{t.name}
              </button>
            ))}
          </div>
        </div>
        <span className="shrink-0 pt-0.5 text-[10.5px] text-ne-ink-faint">{chatWhen(c.updatedAt)}</span>
        <button
          onClick={(e) => { e.stopPropagation(); setMenu((v) => !v); }}
          aria-label={`Actions for ${displayTitle(c)}`}
          className="shrink-0 rounded px-1 text-ne-ink-faint opacity-0 transition-opacity hover:bg-ne-bg3 hover:text-ne-ink group-hover:opacity-100 focus:opacity-100"
        >
          ⋯
        </button>
      </div>

      {menu && (
        <>
          <div className="fixed inset-0 z-30" onClick={() => setMenu(false)} />
          <div className="absolute right-2 top-7 z-40 w-40 rounded-md border border-ne-line bg-ne-bg1 py-1 text-[12px] shadow-xl" role="menu">
            <MenuItem label="Rename" onClick={() => { setMenu(false); setRenaming(true); }} />
            <MenuItem label={c.pinned ? 'Unpin' : 'Pin to top'} onClick={() => { setMenu(false); void update(c.id, { pinned: !c.pinned }); }} />
            <MenuItem label="Tags…" onClick={() => { setMenu(false); setEditingTags(true); }} />
            <MenuItem label={c.archived ? 'Unarchive' : 'Archive'} onClick={() => { setMenu(false); void update(c.id, { archived: !c.archived }); }} />
            {c.archived && <MenuItem label="Delete…" danger onClick={() => { setMenu(false); setConfirmDelete(true); }} />}
          </div>
        </>
      )}

      {editingTags && <TagPicker entry={entry} tags={tags} onClose={() => setEditingTags(false)} />}

      {confirmDelete && (
        <div className="mt-1.5 rounded-md border border-red-500/40 bg-red-500/10 px-2 py-1.5 text-[11px] text-ne-ink-dim">
          Delete “{displayTitle(c)}” and its {entry.messageCount} messages for good? This can’t be undone.
          <div className="mt-1 flex justify-end gap-2">
            <button onClick={() => setConfirmDelete(false)} className="rounded px-2 py-0.5 hover:bg-ne-bg2">Cancel</button>
            <button
              onClick={() => { setConfirmDelete(false); void remove(c.id); }}
              className="rounded bg-red-600 px-2 py-0.5 text-white hover:bg-red-500"
            >
              Delete
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function MenuItem({ label, onClick, danger = false }: { label: string; onClick: () => void; danger?: boolean }): React.ReactElement {
  return (
    <button
      role="menuitem"
      onClick={onClick}
      className={`block w-full px-3 py-1 text-left hover:bg-ne-bg2 ${danger ? 'text-red-400' : 'text-ne-ink-dim hover:text-ne-ink'}`}
    >
      {label}
    </button>
  );
}

function RenameInput({ initial, onDone }: { initial: string; onDone: (title: string | null) => void }): React.ReactElement {
  const [value, setValue] = useState(initial);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  return (
    <input
      ref={ref}
      value={value}
      aria-label="Chat name"
      onChange={(e) => setValue(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') onDone(value.trim() || null);
        if (e.key === 'Escape') onDone(null);
      }}
      onBlur={() => onDone(value.trim() || null)}
      className="w-full rounded border border-ne-brass/60 bg-ne-bg0 px-1.5 py-0.5 text-[12.5px] text-ne-ink outline-none"
    />
  );
}

/** Tick the book's tags for this chat; type a new one to add it to the book's list. */
function TagPicker({ entry, tags, onClose }: { entry: ChatListEntry; tags: BookTag[]; onClose: () => void }): React.ReactElement {
  const { setTags, createTag } = useChatLibraryStore();
  const [name, setName] = useState('');
  const selected = new Set(entry.tagIds);
  const toggle = (id: string): void => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    void setTags(entry.conversation.id, [...next]);
  };
  const add = async (): Promise<void> => {
    const tag = await createTag(name);
    setName('');
    if (tag && !selected.has(tag.id)) await setTags(entry.conversation.id, [...selected, tag.id]);
  };
  return (
    <div className="mt-1.5 rounded-md border border-ne-line bg-ne-bg1 p-2 text-[11.5px]" data-tag-picker>
      {tags.length === 0 && <div className="pb-1 text-ne-ink-faint">No tags yet — add one below.</div>}
      <div className="flex flex-wrap gap-1">
        {tags.map((t) => (
          <button
            key={t.id}
            onClick={() => toggle(t.id)}
            aria-pressed={selected.has(t.id)}
            className={`rounded-full border px-2 py-px text-[10.5px] ${selected.has(t.id) ? 'border-ne-brass/60 bg-ne-brass/15 text-ne-brass-hi' : 'border-ne-line text-ne-ink-dim hover:text-ne-ink'}`}
          >
            #{t.name}
          </button>
        ))}
      </div>
      <div className="mt-1.5 flex gap-1.5">
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void add();
            if (e.key === 'Escape') onClose();
          }}
          placeholder="New tag"
          aria-label="New tag"
          className="min-w-0 flex-1 rounded border border-ne-line bg-ne-bg0 px-1.5 py-0.5 text-ne-ink outline-none focus:border-ne-brass/60"
        />
        <button onClick={() => void add()} disabled={!name.trim()} className="rounded px-2 text-ne-ink-dim hover:bg-ne-bg2 disabled:opacity-40">Add</button>
        <button onClick={onClose} className="rounded px-2 text-ne-ink-dim hover:bg-ne-bg2">Done</button>
      </div>
    </div>
  );
}

/** Rename or remove the book's tags (removing one takes it off every chat). */
function ManageTags({ tags, onClose }: { tags: BookTag[]; onClose: () => void }): React.ReactElement {
  const { renameTag, deleteTag } = useChatLibraryStore();
  const [confirm, setConfirm] = useState<string | null>(null);
  return (
    <div className="shrink-0 border-b border-ne-line-soft bg-ne-bg1 px-3 py-2 text-[11.5px]" data-manage-tags>
      <div className="mb-1 flex items-center justify-between text-ne-ink-faint">
        <span>The book’s tags</span>
        <button onClick={onClose} className="hover:text-ne-ink">Done</button>
      </div>
      {tags.length === 0 && <div className="text-ne-ink-faint">No tags yet. Add them from a chat’s ⋯ menu → Tags….</div>}
      {tags.map((t) => (
        <div key={t.id} className="flex items-center gap-2 py-0.5">
          <input
            defaultValue={t.name}
            aria-label={`Tag ${t.name}`}
            onBlur={(e) => {
              const name = e.target.value.trim();
              if (name && name !== t.name) void renameTag(t.id, name);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
            }}
            className="min-w-0 flex-1 rounded border border-transparent bg-transparent px-1 py-px text-ne-ink outline-none hover:border-ne-line focus:border-ne-brass/60"
          />
          {confirm === t.id ? (
            <>
              <span className="text-ne-ink-faint">Remove from every chat?</span>
              <button onClick={() => { setConfirm(null); void deleteTag(t.id); }} className="text-red-400 hover:underline">Remove</button>
              <button onClick={() => setConfirm(null)} className="text-ne-ink-dim hover:underline">Keep</button>
            </>
          ) : (
            <button onClick={() => setConfirm(t.id)} className="text-ne-ink-faint hover:text-red-400" aria-label={`Remove tag ${t.name}`}>
              <Icon name="x" size={10} strokeWidth={2} />
            </button>
          )}
        </div>
      ))}
    </div>
  );
}
