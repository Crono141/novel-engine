import { useCallback, useEffect, useMemo, useState } from 'react';
import { chapterCheckLabel, styleCheckChapter } from '@domain/chapterCheck';
import { chapterToCheck, runStyleCheck } from '../../util/chapterCheck';
import { AGENT_REGISTRY, HOT_TAKE_REVIEW_ACTION, STORY_PLANNING_QUICK_ACTIONS, STYLE_CHECK_ACTION } from '@domain/constants';
import type { Conversation, CreativeAgentName, Message, PipelinePhase } from '@domain/types';
import { openStoryPlanningSession } from '../../actions/agentActions';
import { useBookStore } from '../../stores/bookStore';
import { useChatStore } from '../../stores/chatStore';
import { useSettingsStore } from '../../stores/settingsStore';
import { useWorkspaceStore } from '../../stores/workspaceStore';
import { agentColor } from '../common/agentColors';
import { ChatInput } from '../Chat/ChatInput';
import { ChatTaskList } from '../Chat/ChatTaskList';
import { MessageList } from '../Chat/MessageList';
import { Icon } from '../common/Icon';
import { usePhaseConversations } from './usePhaseConversations';
import { useChatLibraryStore } from '../../stores/chatLibraryStore';
import { chapterTagLabel, dropdownSections, type ChatListEntry } from '@domain/chatLibrary';
import { chatWhen } from '../../util/chatTime';
import { runBookTurnUntilCallEnds } from '../../stores/bookTurnStore';
import { useChapterSelectionStore } from '../../stores/chapterSelectionStore';
import { MarkupSendCard, prepareMarkupSend } from './MarkupSendCard';
import { useMarkupStore } from '../../stores/markupStore';
import type { MarkupMode } from '@domain/markup';

function shortRelativeTime(isoDate: string): string {
  const diff = Date.now() - new Date(isoDate).getTime();
  const minutes = Math.floor(diff / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

/** Display title for a conversation, with a friendly fallback for new ones. */
function conversationTitle(conversation: Conversation): string {
  if (conversation.title) return conversation.title;
  return conversation.purpose === 'story-planning' ? 'New planning session' : 'Untitled';
}

/**
 * Conversation dropdown chip — replaces ConversationList inside the workspace.
 * Also lists the book's earlier "Plan the story" sessions so they can be
 * reopened (they have no phase, so they never appear in a phase's own list).
 */
function ConversationChip({ phaseId }: { phaseId: string }): React.ReactElement {
  const { conversations, activeConversation, selectConversation, createConversation } =
    usePhaseConversations(phaseId);
  // The phase's chats with what each one changed (from the chat library), for
  // "Most recent" and "<chapter> chats" — the chapter open in the Chapter tab.
  const libraryEntries = useChatLibraryStore((s) => s.entries);
  const openChapterKey = useWorkspaceStore((s) => s.openChapterKey);
  const sections = useMemo(() => {
    const byId = new Map(libraryEntries.map((e) => [e.conversation.id, e]));
    const entries: ChatListEntry[] = conversations.map((c) => {
      const known = byId.get(c.id);
      // The library's copy is refreshed right after a rename/archive; the chat store's may lag.
      return known ?? { conversation: c, messageCount: 0, files: [], tagIds: [] };
    });
    return dropdownSections(entries, openChapterKey);
  }, [conversations, libraryEntries, openChapterKey]);
  const byIdArchived = useMemo(() => new Map(libraryEntries.map((e) => [e.conversation.id, Boolean(e.conversation.archived)])), [libraryEntries]);
  const chapterLabel = openChapterKey ? chapterTagLabel(openChapterKey.replace(/^chapters\//, '')) : null;
  const liveCount = conversations.filter((c) => !(byIdArchived.get(c.id) ?? c.archived)).length;
  const allConversations = useChatStore((s) => s.conversations);
  const planningSessions = useMemo(
    () => allConversations
      // Untitled = nothing sent yet; "Plan the story" reuses those, so hide them.
      .filter((c) => c.purpose === 'story-planning' && c.title)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    [allConversations],
  );
  const [open, setOpen] = useState(false);

  return (
    <div className="relative min-w-0">
      <button
        onClick={() => setOpen((prev) => !prev)}
        className="flex max-w-full items-center gap-1.5 rounded-md border border-ne-line bg-ne-bg2 px-2.5 py-1 text-[11px] text-ne-ink-dim transition-colors hover:border-ne-brass/50 hover:text-ne-ink"
        title="Switch conversation"
      >
        <span className="truncate">
          {activeConversation?.title || 'New conversation'}
        </span>
        {liveCount > 1 && (
          <span className="shrink-0 rounded-full bg-ne-bg3 px-1.5 text-[9px] text-ne-ink-faint">
            {liveCount}
          </span>
        )}
        <Icon name="chevronDown" size={11} strokeWidth={2} className="shrink-0" />
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-30" onClick={() => setOpen(false)} />
          <div className="absolute left-0 top-full z-40 mt-1 w-72 rounded-lg border border-ne-line bg-ne-bg1 py-1 shadow-xl">
            {sections.recent.length > 0 && <SectionLabel>Most recent</SectionLabel>}
            {sections.recent.map((entry) => (
              <ConversationItem
                key={`recent-${entry.conversation.id}`}
                entry={entry}
                active={entry.conversation.id === activeConversation?.id}
                onPick={() => {
                  setOpen(false);
                  void selectConversation(entry.conversation.id);
                }}
              />
            ))}
            {sections.chapter.length > 0 && (
              <>
                <div className="my-1 border-t border-ne-line-soft" />
                <SectionLabel>{chapterLabel ? `${chapterLabel} chats` : 'Chapter chats'}</SectionLabel>
                {sections.chapter.map((entry) => (
                  <ConversationItem
                    key={`chapter-${entry.conversation.id}`}
                    entry={entry}
                    active={entry.conversation.id === activeConversation?.id}
                    onPick={() => {
                      setOpen(false);
                      void selectConversation(entry.conversation.id);
                    }}
                  />
                ))}
              </>
            )}
            <button
              onClick={() => {
                setOpen(false);
                useWorkspaceStore.getState().setCompanionTab('chats');
              }}
              className="flex w-full items-center gap-1.5 px-3 py-1.5 text-left text-xs text-ne-ink-dim hover:bg-ne-bg2 hover:text-ne-ink"
            >
              <Icon name="search" size={11} strokeWidth={2} />
              All chats ({liveCount})…
            </button>
            <div className="my-1 border-t border-ne-line-soft" />
            <button
              onClick={() => {
                setOpen(false);
                void createConversation();
              }}
              className="flex w-full items-center gap-1.5 px-3 py-1.5 text-left text-xs text-ne-ink-dim hover:bg-ne-bg2 hover:text-ne-ink"
            >
              <Icon name="plus" size={11} strokeWidth={2} />
              New conversation
            </button>
            {planningSessions.length > 0 && (
              <>
                <div className="my-1 border-t border-ne-line-soft" />
                <div className="px-3 pb-0.5 pt-1 text-[10px] uppercase tracking-wide text-ne-ink-faint">
                  Planning sessions
                </div>
                <div className="max-h-48 overflow-y-auto">
                  {planningSessions.map((conversation) => (
                    <button
                      key={conversation.id}
                      onClick={() => {
                        setOpen(false);
                        void openStoryPlanningSession(conversation.id);
                      }}
                      className="flex w-full items-baseline gap-2 px-3 py-1.5 text-left text-xs text-ne-ink-dim hover:bg-ne-bg2"
                    >
                      <span
                        className="inline-block h-[6px] w-[6px] shrink-0 self-center rounded-full"
                        style={{ background: agentColor('Spark') }}
                      />
                      <span className="min-w-0 flex-1 truncate">{conversationTitle(conversation)}</span>
                      <span className="shrink-0 text-[10px] text-ne-ink-faint">
                        {shortRelativeTime(conversation.updatedAt)}
                      </span>
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        </>
      )}
    </div>
  );
}

function SectionLabel({ children }: { children: React.ReactNode }): React.ReactElement {
  return <div className="px-3 pb-0.5 pt-1 text-[10px] uppercase tracking-wide text-ne-ink-faint">{children}</div>;
}

function ConversationItem({ entry, active, onPick }: { entry: ChatListEntry; active: boolean; onPick: () => void }): React.ReactElement {
  const c = entry.conversation;
  return (
    <button
      onClick={onPick}
      className={`flex w-full items-baseline gap-2 px-3 py-1.5 text-left text-xs hover:bg-ne-bg2 ${active ? 'text-ne-brass-hi' : 'text-ne-ink-dim'}`}
    >
      <span className="min-w-0 flex-1 truncate">{c.title || 'Untitled'}</span>
      <span className="shrink-0 text-[10px] text-ne-ink-faint">{chatWhen(c.updatedAt)}</span>
    </button>
  );
}

/**
 * The workspace chat pane — ChatView's message/stream logic without its
 * chrome (ChatTitleBar / ConversationList / AgentHeader). Identity lives in
 * the phase header; conversations are switched via the dropdown chip.
 */
export function ChatPane({ phase }: { phase: PipelinePhase | null }): React.ReactElement {
  const isStreaming = useChatStore((s) => s.isStreaming);
  const stopTurn = useChatStore((s) => s.stopTurn);
  const messageCount = useChatStore((s) => s.messages.length);
  const sendMessage = useChatStore((s) => s.sendMessage);
  const interruptedSession = useChatStore((s) => s.interruptedSession);
  const dismissInterrupted = useChatStore((s) => s.dismissInterrupted);
  const { activeSlug } = useBookStore();
  const enableThinking = useSettingsStore((s) => s.settings?.enableThinking ?? false);
  const overrideThinkingBudget = useSettingsStore((s) => s.settings?.overrideThinkingBudget ?? false);
  const globalThinkingBudget = useSettingsStore((s) => s.settings?.thinkingBudget ?? 5000);

  const { activeConversation: phaseConversation, createConversation } =
    usePhaseConversations(phase?.id ?? null);

  // Ad-hoc override — hot takes, deep dives, Spark sessions (untagged
  // conversations routed here via openConversationInWorkspace).
  const adhocConversationId = useWorkspaceStore((s) => s.adhocConversationId);
  const setAdhocConversation = useWorkspaceStore((s) => s.setAdhocConversation);
  const chatActive = useChatStore((s) => s.activeConversation);
  const adhocConversation =
    adhocConversationId && chatActive?.id === adhocConversationId ? chatActive : null;

  const activeConversation = adhocConversation ?? phaseConversation;
  const isPlanning = adhocConversation?.purpose === 'story-planning';

  // Same default-budget derivation as ChatView.
  const defaultThinkingBudget = useMemo(() => {
    if (!activeConversation) return 0;
    if (!enableThinking) return 0;
    if (overrideThinkingBudget) return globalThinkingBudget;
    return AGENT_REGISTRY[activeConversation.agentName]?.thinkingBudget ?? 0;
  }, [activeConversation, enableThinking, overrideThinkingBudget, globalThinkingBudget]);

  const [thinkingBudget, setThinkingBudget] = useState<number>(defaultThinkingBudget);
  useEffect(() => {
    setThinkingBudget(defaultThinkingBudget);
  }, [defaultThinkingBudget]);

  // Read-only when the selected phase is neither active nor pending-completion
  // (same rule the legacy ChatView derived from the conversation's phase).
  // Ad-hoc conversations are never read-only — they have no phase gate.
  const isReadOnly =
    adhocConversation === null &&
    phase !== null &&
    phase.status !== 'active' &&
    phase.status !== 'pending-completion';

  // Same send handling as ChatView, including the hot-take quick action.
  const handleSend = useCallback(
    async (content: string) => {
      if (content === '__HOT_TAKE__') {
        if (!activeSlug) return;
        try {
          const { conversationId, callId } = await runBookTurnUntilCallEnds(activeSlug, () => window.novelEngine.hotTake.start(activeSlug));
          await useChatStore.getState().loadConversations(activeSlug);
          await useChatStore.getState().setActiveConversation(conversationId);
          useChatStore.getState().attachToExternalStream(callId, conversationId);
        } catch (error) {
          console.error('Failed to start hot take:', error);
        }
        return;
      }
      // Verity's Hot Take: Ghostlight reads, then Verity reviews it right here.
      if (content === HOT_TAKE_REVIEW_ACTION) {
        const conversation = useChatStore.getState().activeConversation;
        if (!activeSlug || !conversation) return;
        try {
          const { callId } = await runBookTurnUntilCallEnds(activeSlug, () => window.novelEngine.hotTake.review(activeSlug, conversation.id));
          useChatStore.getState().attachToExternalStream(callId, conversation.id);
        } catch (error) {
          console.error('Failed to start hot take review:', error);
        }
        return;
      }
      // Verity's Style check: check the chapter open beside the chat and list the findings.
      if (content === STYLE_CHECK_ACTION || styleCheckChapter(content)) {
        const conversation = useChatStore.getState().activeConversation;
        if (!activeSlug || !conversation) return;
        const chapter = styleCheckChapter(content) ?? await chapterToCheck(activeSlug, useWorkspaceStore.getState().openChapterKey);
        if (chapter) await runStyleCheck(activeSlug, chapter, conversation.id);
        return;
      }
      // The app's own style-check label, sent (or pasted) as a message: run the
      // check for that chapter and list the findings (nothing is fixed unasked).
      const checkedChapter = chapterCheckLabel(content);
      if (checkedChapter) {
        const conversation = useChatStore.getState().activeConversation;
        if (activeSlug && conversation) await runStyleCheck(activeSlug, checkedChapter, conversation.id);
        return;
      }
      // A passage selected in the chapter pane goes with the message.
      const held = useChapterSelectionStore.getState().held;
      const selection = held && held.bookSlug === activeSlug ? held : undefined;
      if (selection) {
        // It stays highlighted in the chapter until the reply has fully arrived.
        useChapterSelectionStore.getState().markSent();
        void sendMessage(content, thinkingBudget, selection).finally(() =>
          useChapterSelectionStore.getState().replyArrived(selection),
        );
      } else sendMessage(content, thinkingBudget);
      setThinkingBudget(defaultThinkingBudget);
    },
    [sendMessage, thinkingBudget, defaultThinkingBudget, activeSlug],
  );

  // Markup sent from the Manuscript: every comment goes to this chat's agent, to discuss or to revise.
  const pendingMarkup = useMarkupStore((s) => s.pendingSend);
  const handleMarkupSend = useCallback(
    async (mode: MarkupMode, authorNote: string) => {
      if (!activeConversation) return;
      const message = await prepareMarkupSend(mode, activeConversation.agentName, authorNote);
      if (message) void sendMessage(message, thinkingBudget);
    },
    [activeConversation, sendMessage, thinkingBudget],
  );

  // "Try again" on the writer's last message after an interrupted turn: send
  // it again as-is, with the passage it carried (not whatever is selected now).
  const handleRetry = useCallback(
    (message: Message) => {
      // The app's own style-check label: run the check again, don't send the label to the agent.
      const styleChapter = styleCheckChapter(message.content);
      if (styleChapter && activeConversation) {
        void runStyleCheck(activeConversation.bookSlug, styleChapter, activeConversation.id);
        return;
      }
      const checkedChapter = chapterCheckLabel(message.content);
      if (checkedChapter && activeConversation) {
        // An Auto Draft check or fix-up note: list the findings; the author picks what to fix.
        void runStyleCheck(activeConversation.bookSlug, checkedChapter, activeConversation.id);
        return;
      }
      void sendMessage(message.content, defaultThinkingBudget, message.attachment ?? undefined);
    },
    [sendMessage, defaultThinkingBudget, activeConversation],
  );

  return (
    <div data-tour="chat-view" className="flex h-full min-h-0 flex-col">
      {/* Pane header — conversation dropdown chip, or the ad-hoc banner */}
      <div className="flex shrink-0 items-center gap-2 border-b border-ne-line-soft px-4 py-2">
        {adhocConversation ? (
          <div className="flex min-w-0 items-center gap-1.5 rounded-md border border-ne-line bg-ne-bg2 px-2.5 py-1 text-[11px] text-ne-ink-dim">
            <span
              className="inline-block h-[6px] w-[6px] shrink-0 rounded-full"
              style={{ background: agentColor(adhocConversation.agentName) }}
            />
            <span className="truncate">
              {isPlanning
                ? `Plan the story — ${conversationTitle(adhocConversation)}`
                : `${adhocConversation.agentName} — ${conversationTitle(adhocConversation)}`}
            </span>
            <button
              onClick={() => setAdhocConversation(null)}
              title="Back to phase conversations"
              className="ml-1 shrink-0 text-ne-ink-faint transition-colors hover:text-ne-ink"
            >
              <Icon name="x" size={11} strokeWidth={2} />
            </button>
          </div>
        ) : phase ? (
          <ConversationChip phaseId={phase.id} />
        ) : (
          <span className="text-[11px] text-ne-ink-faint">No phase selected</span>
        )}
      </div>

      {interruptedSession && (
        <div className="mx-4 mt-2 flex items-center justify-between rounded-lg border border-ne-spark/30 bg-ne-spark/10 px-4 py-2 text-xs text-ne-ink-dim">
          <span>
            Previous <strong className="text-ne-ink">{interruptedSession.agentName}</strong>{' '}
            session was interrupted
            {interruptedSession.finalStage !== 'idle' && (
              <>
                {' '}
                during <strong className="text-ne-ink">{interruptedSession.finalStage}</strong>
              </>
            )}
          </span>
          <button
            onClick={dismissInterrupted}
            className="rounded px-2 py-0.5 text-[11px] text-ne-spark hover:bg-ne-spark/20"
          >
            Dismiss
          </button>
        </div>
      )}

      {activeConversation ? (
        <>
          {isPlanning && messageCount === 0 && !isStreaming ? (
            <div className="flex flex-1 items-center justify-center px-8">
              <div className="max-w-md text-center text-xs leading-relaxed text-ne-ink-dim">
                <p className="mb-2 text-sm text-ne-ink">Plan the story with Spark</p>
                <p>
                  Spark has read your pitch, outline, story bible and the chapters so far.
                  Talk through where the story goes next: the middle, the midpoint, which
                  threads to keep. Nothing changes in your book unless you say yes.
                </p>
              </div>
            </div>
          ) : (
            <MessageList hideStreaming={isReadOnly} onRetry={isReadOnly ? undefined : handleRetry} />
          )}
          {pendingMarkup && pendingMarkup.bookSlug === activeSlug && !isReadOnly && (
            <MarkupSendCard
              agentName={activeConversation.agentName}
              disabled={isStreaming}
              onSend={handleMarkupSend}
            />
          )}
          <ChatInput
            onSend={(content) => void handleSend(content)}
            disabled={isStreaming || isReadOnly}
            onStop={isStreaming && !isReadOnly ? stopTurn : undefined}
            lockedAgentName={null}
            agentName={
              activeConversation.agentName !== 'Wrangler'
                ? (activeConversation.agentName as CreativeAgentName)
                : null
            }
            quickActions={isPlanning ? STORY_PLANNING_QUICK_ACTIONS : undefined}
            header={
              !isReadOnly && activeConversation.purpose !== 'hot-take'
                ? <ChatTaskList conversationId={activeConversation.id} />
                : undefined
            }
            placeholder={isPlanning ? "What's on your mind about the story?" : undefined}
            readOnly={isReadOnly}
            thinkingBudget={thinkingBudget}
            defaultThinkingBudget={defaultThinkingBudget}
            onThinkingBudgetChange={setThinkingBudget}
            compact
          />
        </>
      ) : (
        <div className="flex flex-1 items-center justify-center">
          <div className="text-center">
            <p className="text-sm text-ne-ink-dim">No conversation for this phase yet</p>
            {phase?.agent && activeSlug && (
              <button
                onClick={() => void createConversation()}
                className="mt-4 rounded-[7px] bg-gradient-to-b from-ne-brass-hi to-ne-brass px-4 py-2 text-xs font-semibold text-ne-bg0 transition-[filter] hover:brightness-110"
              >
                Start with {phase.agent}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
