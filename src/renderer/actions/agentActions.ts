import { useBookStore } from '../stores/bookStore';
import { useChatStore } from '../stores/chatStore';
import { useModalChatStore } from '../stores/modalChatStore';
import { useRevisionQueueStore } from '../stores/revisionQueueStore';
import { openConversationInWorkspace } from '../stores/workspaceStore';
import { runBookTurnUntilCallEnds } from '../stores/bookTurnStore';

/**
 * Shared agent-action triggers — one code path each for the command palette
 * and the workbench phase-header quick actions. Extracted from the legacy
 * Sidebar button files (HotTakeButton / AdhocRevisionButton / VoiceSetupButton)
 * when SESSION-14 deleted them.
 */

/**
 * Start a Hot Take session for the active book and show it in the workspace
 * chat pane (hot-take conversations carry no pipeline-phase tag, so they use
 * the ad-hoc conversation slot). No-ops when there is no active book or a
 * stream is already running.
 */
export async function startHotTake(): Promise<void> {
  const { activeSlug } = useBookStore.getState();
  const { isStreaming, loadConversations, setActiveConversation, attachToExternalStream } =
    useChatStore.getState();
  if (!activeSlug || isStreaming) return;

  try {
    const { conversationId, callId } = await runBookTurnUntilCallEnds(activeSlug, () => window.novelEngine.hotTake.start(activeSlug));

    await loadConversations(activeSlug);
    await setActiveConversation(conversationId);
    attachToExternalStream(callId, conversationId);
    openConversationInWorkspace(conversationId);
  } catch (error) {
    console.error('Failed to start hot take:', error);
  }
}

/**
 * "Plan the story": open a fresh Spark planning conversation for the active
 * book in the workspace chat pane. Planning conversations have no pipeline
 * phase, so they use the ad-hoc slot and are never read-only; they do not
 * touch pipeline state. The author sends the first message (which becomes
 * the title). No-ops when there is no active book or a stream is running.
 */
export async function startStoryPlanning(): Promise<void> {
  const { activeSlug } = useBookStore.getState();
  if (!activeSlug || useChatStore.getState().isStreaming) return;

  // Reuse an untouched session (no message sent yet, so still untitled)
  // rather than piling up empty ones.
  const unused = useChatStore.getState().conversations.find(
    (c) => c.purpose === 'story-planning' && c.bookSlug === activeSlug && !c.title,
  );
  if (unused) {
    await openStoryPlanningSession(unused.id);
    return;
  }

  try {
    const conversation = await window.novelEngine.chat.createConversation({
      bookSlug: activeSlug,
      agentName: 'Spark',
      pipelinePhase: null,
      purpose: 'story-planning',
    });
    useChatStore.setState((state) => ({
      conversations: [conversation, ...state.conversations.filter((c) => c.id !== conversation.id)],
    }));
    await openStoryPlanningSession(conversation.id);
  } catch (error) {
    console.error('Failed to start a story planning session:', error);
  }
}

/**
 * Show a planning session (new or earlier) in the workspace chat pane.
 * The ad-hoc slot is claimed BEFORE the conversation is activated, so the
 * workspace's "activate this phase's latest chat" effect never steals it.
 */
export async function openStoryPlanningSession(conversationId: string): Promise<void> {
  openConversationInWorkspace(conversationId);
  await useChatStore.getState().setActiveConversation(conversationId);
}

/**
 * Open the shared revision queue modal (RevisionQueueModal, mounted in
 * AppLayout) for the active book. No-ops when there is no active book.
 */
export function openAdhocRevisions(): void {
  const { activeSlug } = useBookStore.getState();
  if (!activeSlug) return;
  useRevisionQueueStore.getState().openModal(activeSlug);
}

/**
 * Open the voice-profile setup ChatModal for the active book.
 * No-ops without a book.
 */
export async function openVoiceSetup(): Promise<void> {
  const { activeSlug } = useBookStore.getState();
  if (!activeSlug) return;
  await useModalChatStore.getState().open('voice-setup', activeSlug);
}
