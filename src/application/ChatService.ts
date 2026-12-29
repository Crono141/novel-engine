import { ConversationCompactor } from './ConversationCompactor';
import { COMPACT_MIN_ROOM_TOKENS, type ConversationSummary } from '@domain/compaction';
import { attachmentForAgent, buildAttachment, SELECTION_CHAR_LIMIT, SELECTION_CHAR_LIMIT_SMALL, type MessageAttachment, type SelectedPassage } from '@domain/selectedPassage';
import { looseNameKey, normalizeBookPath } from '@domain/bookPaths';
import type {
  IAgentService,
  IAdhocRevisionService,
  IChatService,
  IHotTakeService,
  IPitchRoomService,
  IChapterValidator,
  IModelProvider,
  IProviderRegistry,
  IDatabaseService,
  IFileSystemService,
  ISeriesService,
  ISettingsService,
  IVersionService,
} from '@domain/interfaces';
import type {
  AssembledContext,
  ActiveStreamInfo,
  AgentName,
  ContextDiagnostics,
  Conversation,
  ConversationPurpose,
  Message,
  PipelinePhaseId,
  StreamEvent,
  StreamSessionRecord,
} from '@domain/types';
import { nanoid } from 'nanoid';
import {
  VERITY_PHASE_FILES,
  VERITY_LEDGER_FILE,
  AGENT_REGISTRY,
  AGENT_RESPONSE_BUFFER,
  PHASE_OUTPUT_FILES,
  PHASE_OUTPUT_CONTENT_MARKERS,
  CLAUDE_CLI_PROVIDER_ID,
  CONTEXT_RESERVE_TOKENS,
  MAX_CALL_CONTEXT_TOKENS,
  STORY_PLANNING_DIGEST_MAX_TOKENS,
  STORY_PLANNING_DIGEST_MIN_TOKENS,
  STORY_PLANNING_INSTRUCTIONS_FILE,
  STORY_PLANNING_MAX_TURNS,
  STORY_PLANNING_PROTECTED_DIRS,
  HOT_TAKE_DISCUSSION_FILE,
  LLAMA_SERVER_PROVIDER_ID,
  OLLAMA_CLI_PROVIDER_ID,
  HOT_TAKE_PROTECTED_DIRS,
  HOT_TAKE_PROTECTED_FILES,
  STORY_PLANNING_PROTECTED_FILES,
  STORY_PLANNING_READ_GUIDANCE,
  STORY_PLANNING_UNKNOWN_WINDOW_TOKENS,
  outputTokensFor,
} from '@domain/constants';
import { randomPreparingStatus, randomWaitingStatus } from '@domain/statusMessages';
import { ContextBuilder } from './ContextBuilder';
import { StoryPlanningDigestBuilder } from './context/StoryPlanningDigest';
import { TokenEstimator } from './context/TokenEstimator';
import { ProtectedFileGuard, describeGuardReport, hasGuardFindings } from './ProtectedFileGuard';
import type { GuardReport } from './ProtectedFileGuard';
import { MultiCallOrchestrator } from './MultiCallOrchestrator';
import { StreamManager } from './StreamManager';
import { resolveThinkingBudget } from './thinkingBudget';
import { announcesFileChange, claimsFileChange, hasLeakedToolCall, NO_FILES_CHANGED_NOTE } from '@domain/fileChangeClaims';
import { modelForAgent } from '@domain/agentModels';
import { HOT_TAKE_START_MESSAGE, deliveredHotTake, hotTakeDiscussion, hotTakeHandoff } from '@domain/hotTakeDiscussion';
import { readerCoverNote } from '@domain/readerCover';
import { markupHandoffMode } from '@domain/markup';
import { asksForRewrite, formatTaskListForAgent } from '@domain/chatTasks';
import { chatTaskHost } from './chatTaskHost';
import { BOOK_REFERENCE_FILES, buildBookReference } from '@domain/bookReference';

/** The most of Verity's instructions the book reference may take (it is also held to 15% of the model's window). */
const BOOK_REFERENCE_MAX_TOKENS = 30_000;


/** What the writer's chat shows of a hot-take read running for it: progress, not Ghostlight's text. */
const READ_PROGRESS_EVENTS = new Set<StreamEvent['type']>(['status', 'multiCallProgress', 'toolUse', 'toolDuration', 'progressStage', 'callStart', 'warning']);

/**
 * ChatService — Central orchestrator for the send→stream→save message flow.
 *
 * Coordinates the full lifecycle of a single agent interaction:
 * 1. Validate CLI availability
 * 2. Save the user message
 * 3. Build a lightweight file manifest and lean system prompt via ContextBuilder
 * 4. Stream the agent response via Claude CLI (full agent mode with tool use)
 * 5. Accumulate and save the assistant response
 * 6. Record token usage
 *
 * Depends entirely on injected interfaces — no concrete infrastructure imports.
 */
/** How long a stopped provider gets to report back before the turn is ended anyway. */
const STOP_FALLBACK_MS = 5_000;

export class ChatService implements IChatService {
  /** Runs after each completed turn (the chat library names new chats). Set once at startup. */
  private afterTurn: ((conversationId: string, model: string) => Promise<void>) | null = null;
  /** The writer's chat → the hot-take read running for it (see reviewHotTake). */
  private readonly linkedReads = new Map<string, string>();
  /** Writers' chats whose hot-take read was stopped (the review doesn't run). */
  private readonly stoppedReviews = new Set<string>();

  setAfterTurn(fn: (conversationId: string, model: string) => Promise<void>): void {
    this.afterTurn = fn;
  }

  private diagnosticsMap: Map<string, ContextDiagnostics> = new Map();
  private static readonly MAX_DIAGNOSTICS_ENTRIES = 20;
  private contextBuilder = new ContextBuilder();
  private compactor: ConversationCompactor;
  private recoveredOrphans: StreamSessionRecord[] = [];
  private multiCallOrchestrator: MultiCallOrchestrator;

  constructor(
    private settings: ISettingsService,
    private agents: IAgentService,
    private db: IDatabaseService,
    private providers: IProviderRegistry,
    private fs: IFileSystemService,
    private chapterValidator: IChapterValidator,
    private pitchRoom: IPitchRoomService,
    private hotTake: IHotTakeService,
    private adhocRevision: IAdhocRevisionService,
    private streamManager: StreamManager,
    private series: ISeriesService,
    private version: IVersionService,
  ) {
    this.compactor = new ConversationCompactor(db, providers);
    this.multiCallOrchestrator = new MultiCallOrchestrator(
      settings, agents, db, providers, fs, streamManager, series, version,
    );
  }

  isCliIdle(bookSlug?: string): boolean {
    if (bookSlug) {
      return !this.providers.hasActiveProcessesForBook(bookSlug);
    }
    return !this.providers.hasActiveProcesses();
  }

  /**
   * Called once at app startup. Checks for orphaned stream sessions
   * (started but never finished) and marks them as interrupted.
   *
   * Returns the list of interrupted sessions so the UI can display
   * a recovery notice (e.g., "Previous session interrupted during: drafting").
   */
  async recoverOrphanedSessions(): Promise<StreamSessionRecord[]> {
    const orphans = this.db.getActiveStreamSessions();

    for (const session of orphans) {
      this.db.markSessionInterrupted(session.id, session.finalStage);
    }

    this.recoveredOrphans = orphans;
    return orphans;
  }

  /** Returns orphans recovered at startup (cached). */
  getRecoveredOrphans(): StreamSessionRecord[] {
    return this.recoveredOrphans;
  }

  /**
   * Send a message to an agent and stream the response.
   *
   * This is the primary entry point for all agent interactions. It orchestrates
   * the full flow: context assembly via the lean ContextBuilder, CLI call,
   * response capture, and usage tracking. Agents run in full agent mode with
   * tool use — they can read and write files directly in the book directory.
   *
   * All stream events are forwarded to the caller's onEvent callback, including
   * thinking deltas, text deltas, tool use events, and the final done/error events.
   */
  async sendMessage(params: {
    agentName: AgentName;
    message: string;
    conversationId: string;
    bookSlug: string;
    thinkingBudgetOverride?: number;
    /** Per-call turn budget. Overrides the agent's registry maxTurns —
     *  used by turn-hungry pipeline flows (e.g. web research). */
    maxTurnsOverride?: number;
    callId?: string;
    /** A passage the writer had selected in the chapter beside the chat. */
    selection?: SelectedPassage;
    /** Auto Draft's own request: already-approved drafting — no task list or task rules this turn. */
    autoDraft?: boolean;
    /** Verity reviewing a hot take brought into the chat: talk only, no file changes. */
    hotTakeReview?: boolean;
    onEvent: (event: StreamEvent) => void;
  }): Promise<{ changedFiles: string[] }> {
    const { agentName, message, conversationId, bookSlug, onEvent } = params;

    // Step 1–2: exactly the model the writer chose for this agent (never a
    // silent substitute), and its provider must be up.
    const appSettings = await this.settings.load();
    let effectiveModel: string;
    let chosenProvider: IModelProvider | null;
    try {
      const chosen = await this.providers.requireModel(modelForAgent(appSettings, agentName));
      effectiveModel = chosen.model;
      chosenProvider = this.providers.getProvider(chosen.providerId);
    } catch (err) {
      onEvent({ type: 'error', message: err instanceof Error ? err.message : String(err) });
      return { changedFiles: [] };
    }
    if (!chosenProvider || !(await chosenProvider.isAvailable())) {
      onEvent({
        type: 'error',
        message: `The provider for ${effectiveModel} isn't available right now, so nothing was sent. Check it's running (Settings → Providers), then send again.`,
      });
      return { changedFiles: [] };
    }
    const effectiveAppSettings = { ...appSettings, model: effectiveModel };

    // Step 2b: Check provider capabilities for pipeline conversations
    const activeProvider = this.providers.getProviderForModel(effectiveModel)
      ?? this.providers.getDefaultProvider();
    const providerHasToolUse = activeProvider.capabilities.includes('tool-use');

    console.log(
      `[ChatService] Routing: model=${effectiveModel}, ` +
      `provider=${activeProvider.providerId}, ` +
      `toolUse=${providerHasToolUse}, agent=${agentName}`,
    );

    // Claude CLI is the only provider with a proven, reliable agent loop.
    // All other providers (Ollama, OpenAI-compatible) may or may not actually
    // use tools depending on the specific model. For these providers, we
    // pre-load manuscript content into the context as a safety net.
    const isClaudeCli = activeProvider.providerId === CLAUDE_CLI_PROVIDER_ID;

    // Look up model's context window for budget-aware context building, capped at global ceiling
    const modelInfo = this.providers.listAllModels().find(m => m.id === effectiveModel);
    // A user cap on the provider (e.g. Ollama's "Max context") applies at once.
    const providerContextCap = this.providers.getProviderConfig(activeProvider.providerId)?.maxContextTokens ?? Infinity;
    const modelContextWindow = Math.min(
      modelInfo?.contextWindow ?? MAX_CALL_CONTEXT_TOKENS,
      MAX_CALL_CONTEXT_TOKENS,
      providerContextCap,
    );
    // Planning sessions inline the book, so an unknown window on a local
    // model is treated as small rather than as the 250K ceiling.
    const planningContextWindow = Math.min(
      modelInfo?.contextWindow ?? (isClaudeCli ? MAX_CALL_CONTEXT_TOKENS : STORY_PLANNING_UNKNOWN_WINDOW_TOKENS),
      MAX_CALL_CONTEXT_TOKENS,
      providerContextCap,
    );

    // Step 3: Load the agent metadata and system prompt
    const agent = await this.agents.load(agentName);

    // Step 4: Save the user message, with the passage they had selected (if
    // any) mapped onto the chapter's paragraphs as it is on disk now — open
    // editors were saved just before sending.
    let attachment: MessageAttachment | undefined;
    if (params.selection) {
      const markdown = await this.fs.readFile(bookSlug, params.selection.path).catch(() => params.selection!.selectedText);
      const limit = modelContextWindow < 64_000 ? SELECTION_CHAR_LIMIT_SMALL : SELECTION_CHAR_LIMIT;
      attachment = buildAttachment(params.selection, markdown, limit);
    }
    this.db.saveMessage({
      conversationId,
      role: 'user',
      content: message,
      thinking: '',
      ...(attachment ? { attachment } : {}),
    });

    // Create a session record for orphan detection
    const sessionId = nanoid();
    this.db.createStreamSession({
      id: sessionId,
      conversationId,
      agentName,
      model: effectiveModel,
      bookSlug,
      startedAt: new Date().toISOString(),
      endedAt: null,
      finalStage: 'idle',
      filesTouched: {},
      interrupted: false,
    });

    // Steps 5–9: Context assembly → CLI call → response capture
    // Wrapped in try/catch so errors are always forwarded as events
    // Set once the managed stream starts; an error after that ends the turn through it.
    let startedStream: ReturnType<StreamManager['startStream']> | undefined;
    // A reply in a hot-take chat that already has its hot take: a discussion
    // of it with Ghostlight (these messages), not another read.
    let hotTakeTalk: Message[] | null = null;
    try {
      // Step 5: Retrieve conversation to check purpose
      const conversation = this.db.getConversation(conversationId);

      // Pitch Room branch — skip wrangler, minimal context, custom working dir
      if (conversation?.purpose === 'pitch-room') {
        await this.pitchRoom.handleMessage({
          conversationId, agentName, bookSlug, appSettings: effectiveAppSettings, agent, onEvent, sessionId,
          thinkingBudgetOverride: params.thinkingBudgetOverride,
          callId: params.callId,
        });
        return { changedFiles: [] };
      }

      // Hot Take branch — the first message runs the read (Ghostlight reads
      // the manuscript and gives the hot take, no files written); replies after
      // the hot take are a conversation about it (below, as a normal chat).
      if (conversation?.purpose === 'hot-take') hotTakeTalk = hotTakeDiscussion(this.db.getMessages(conversationId));
      if (conversation?.purpose === 'hot-take' && !hotTakeTalk) {
        await this.hotTake.handleMessage({
          conversationId, bookSlug, appSettings: effectiveAppSettings, agent, onEvent, sessionId,
          thinkingBudgetOverride: params.thinkingBudgetOverride,
          callId: params.callId,
        });
        return { changedFiles: [] };
      }

      // Ad Hoc Revision branch — Forge generates project-tasks.md and revision-prompts.md
      if (conversation?.purpose === 'adhoc-revision') {
        await this.adhocRevision.handleMessage({
          conversationId, bookSlug, message, appSettings: effectiveAppSettings, agent, onEvent, sessionId,
          thinkingBudgetOverride: params.thinkingBudgetOverride,
          callId: params.callId,
        });
        return { changedFiles: [] };
      }

      // Multi-call orchestration branch — break heavy pipeline agents into
      // sequential smaller calls (Sable, Lumen, Ghostlight). Only triggers
      // for pipeline conversations whose agent has multi-call steps defined.
      // Freeform chat messages and agents without steps bypass this entirely.
      // Note: <= 1 because the user message was already saved above (Step 4).
      if (
        conversation?.purpose === 'pipeline' &&
        MultiCallOrchestrator.hasMultiCallSteps(agentName) &&
        this.db.getMessages(conversationId).length <= 1  // First message (just saved above)
      ) {
        const result = await this.multiCallOrchestrator.runMultiCall({
          agentName,
          conversationId,
          bookSlug,
          thinkingBudgetOverride: params.thinkingBudgetOverride,
          callId: params.callId,
          onEvent,
        });
        return result;
      }

      // Step 5b: Build lightweight manifest (fast — just file listing)
      onEvent({ type: 'status', message: randomPreparingStatus() });
      const manifest = await this.fs.getProjectManifest(bookSlug);

      // Step 6: Get conversation messages from DB. A message sent with a
      // selected passage reaches the agent with that passage before it (in
      // later turns too, so "this section" keeps its meaning).
      // A local model's earlier replies go with their transcripts: the tool
      // calls they made and what came back, as it happened.
      const transcripts = this.db.getTranscripts(conversationId);
      const messages = (hotTakeTalk ?? this.db.getMessages(conversationId)).map((m) => {
        const transcript = m.role === 'assistant' ? transcripts.get(m.id) : undefined;
        if (transcript) return { ...m, transcript };
        return m.role === 'user' && m.attachment ? { ...m, content: `${attachmentForAgent(m.attachment)}\n\n${m.content}` } : m;
      });

      // Step 7: Determine purpose-specific instructions (loaded from agent files)
      const isStoryPlanning = conversation?.purpose === 'story-planning';
      let purposeInstructions: string | undefined;
      if (isStoryPlanning) {
        purposeInstructions = await this.agents.loadRaw(STORY_PLANNING_INSTRUCTIONS_FILE);
      } else if (conversation?.purpose === 'voice-setup') {
        purposeInstructions = await this.agents.loadRaw('VOICE-SETUP.md');
      } else if (conversation?.purpose === 'author-profile') {
        const authorProfilePath = this.fs.getAuthorProfilePath();
        const authorProfileTemplate = await this.agents.loadRaw('AUTHOR-PROFILE.md');
        purposeInstructions = authorProfileTemplate.replace(
          'author-profile.md',
          authorProfilePath,
        );
      } else if (conversation?.agentName === 'Verity' && conversation?.title === 'Revision Verification') {
        purposeInstructions = await this.agents.loadRaw('REVISION-VERIFICATION.md');
      } else if (hotTakeTalk) {
        purposeInstructions = await this.agents.loadRaw(HOT_TAKE_DISCUSSION_FILE);
        const cover = readerCoverNote(await this.fs.readFile(bookSlug, 'about.json').catch(() => ''));
        if (cover) purposeInstructions += `\n\n${cover}`;
      }

      // Step 7b: Determine thinking budget (needed for both context and CLI call)
      const thinkingBudget = resolveThinkingBudget(appSettings, agent.name, agent.thinkingBudget, params.thinkingBudgetOverride);

      // Step 7c: Phase-aware system prompt assembly for Verity
      let effectiveSystemPrompt = agent.systemPrompt;

      if (agentName === 'Verity' && conversation?.purpose === 'pipeline') {
        const supplements: string[] = [];
        if (conversation.pipelinePhase) {
          const phaseFile = VERITY_PHASE_FILES[conversation.pipelinePhase];
          if (phaseFile) {
            supplements.push(phaseFile);
          }
        }
        supplements.push(VERITY_LEDGER_FILE);
        effectiveSystemPrompt = await this.agents.loadComposite(
          AGENT_REGISTRY.Verity.filename,
          supplements,
        );
      }

      // Step 7c2: Story planning — inline "the book so far" within the model's
      // context budget, and snapshot the files this session must not change.
      // Turns that must leave the book's files alone (planning, hot-take
      // discussions) are guarded: a protected file the agent changes is put back.
      let fileGuard: ProtectedFileGuard | null = null;
      let guardedSession = 'a planning session';
      let guardedArea = 'your written chapters';
      if (isStoryPlanning) {
        const budgetTokens = this.storyPlanningDigestBudget({
          contextWindow: planningContextWindow,
          fixedText: effectiveSystemPrompt + (purposeInstructions ?? ''),
          messages,
          agentName,
          thinkingBudget,
        });
        const digest = await new StoryPlanningDigestBuilder(this.fs).build({
          bookSlug,
          manifest,
          budgetTokens,
          canReadFiles: providerHasToolUse,
          today: new Date().toISOString().slice(0, 10),
        });
        console.log(
          `[ChatService] Story planning digest: ~${digest.tokens} tokens (budget ${budgetTokens}, ` +
          `window ${planningContextWindow}), ${digest.chaptersInFull.length} chapter(s) in full, ` +
          `${digest.chaptersExcerpted.length} excerpted`,
        );
        purposeInstructions = `${purposeInstructions ?? ''}\n\n---\n\n${digest.text}`;
        fileGuard = await ProtectedFileGuard.capture(
          this.fs, bookSlug, STORY_PLANNING_PROTECTED_FILES, STORY_PLANNING_PROTECTED_DIRS,
        );
      }

      if (hotTakeTalk || params.hotTakeReview) {
        guardedSession = hotTakeTalk ? 'a hot-take discussion' : 'a hot-take review';
        guardedArea = "your book's files";
        fileGuard = await ProtectedFileGuard.capture(this.fs, bookSlug, HOT_TAKE_PROTECTED_FILES, HOT_TAKE_PROTECTED_DIRS);
      }

      // The author's markup sent "to discuss": talk only, no file changes.
      const markupTalk = markupHandoffMode(message) === 'discuss';
      if (markupTalk && !fileGuard) {
        guardedSession = 'a markup discussion';
        guardedArea = "your book's files";
        fileGuard = await ProtectedFileGuard.capture(this.fs, bookSlug, HOT_TAKE_PROTECTED_FILES, HOT_TAKE_PROTECTED_DIRS);
      }

      // Step 7d: Resolve series bible path (if book is part of a series)
      const seriesBiblePath = await this.series.getSeriesBiblePath(bookSlug);

      // Step 7e: Build context using the lean ContextBuilder (budget-aware compaction)
      // Author-edits section: only Verity revises chapters, so only Verity needs it
      let authorEditsSection: string | undefined;
      if (agentName === 'Verity') {
        try {
          authorEditsSection = (await this.version.buildAuthorEditsSection(bookSlug)) ?? undefined;
        } catch (err) {
          console.error('[author-edits] section build failed:', err);
        }
      }

      // The author's own turns get the chat's task list (kept by the app). Local
      // models also get the task tools, and see earlier replies' edits as the
      // tool calls they were (not as change lists in their own words).
      const authorTurn = !hotTakeTalk && !params.hotTakeReview && !params.autoDraft;
      const toolHistory = activeProvider.providerId === LLAMA_SERVER_PROVIDER_ID || activeProvider.providerId === OLLAMA_CLI_PROVIDER_ID;
      const tasks = authorTurn ? this.db.getChatTasks(conversationId).filter((t) => !t.archived) : [];
      const taskList = authorTurn && (toolHistory || tasks.length > 0) ? formatTaskListForAgent(tasks, toolHistory) : undefined;
      const taskHost = authorTurn && toolHistory ? chatTaskHost(this.db, conversationId) : undefined;

      // Verity writes from the outline, the bible and the plan: they go into her
      // instructions every turn, as they are on disk now.
      const bookReference = agentName === 'Verity'
        ? buildBookReference(
            await Promise.all(BOOK_REFERENCE_FILES.map(async (f) => ({
              ...f,
              content: await this.fs.readFile(bookSlug, f.path).catch(() => null),
            }))),
            Math.min(BOOK_REFERENCE_MAX_TOKENS, Math.floor(modelContextWindow * 0.15)),
          ) ?? undefined
        : undefined;

      const authorProfileAbsPath = this.fs.getAuthorProfilePath();
      const contextWindow = isStoryPlanning ? planningContextWindow : modelContextWindow;
      // A compacted conversation: its summary stands in for the messages it
      // covers (if that message is gone, the summary no longer lines up — skip it).
      const afterSummary = (summary: ConversationSummary | null): { summary: ConversationSummary | null; rest: Message[] } => {
        if (!summary) return { summary: null, rest: messages };
        const at = messages.findIndex((m) => m.id === summary.coversThroughMessageId);
        return at === -1 ? { summary: null, rest: messages } : { summary, rest: messages.slice(at + 1) };
      };
      const buildContext = (summary: ConversationSummary | null): AssembledContext => {
        const view = afterSummary(summary);
        return this.contextBuilder.build({
          agentName,
          agentSystemPrompt: effectiveSystemPrompt,
          manifest,
          messages: view.rest,
          earlierSummary: view.summary ? { content: view.summary.content, messagesCovered: view.summary.messagesCovered } : undefined,
          purposeInstructions,
          authorProfilePath: authorProfileAbsPath,
          seriesBiblePath: seriesBiblePath ?? undefined,
          thinkingBudget,
          maxContextTokens: contextWindow,
          authorEditsSection,
          readGuidance: isStoryPlanning ? STORY_PLANNING_READ_GUIDANCE : undefined,
          toolHistory,
          taskList,
          bookReference,
        });
      };
      let summary = afterSummary(this.db.getConversationSummary(conversationId)).summary;
      let assembled = buildContext(summary);

      // Step 7e2: The conversation no longer fits: fold the older messages
      // into a summary (with the same model) instead of dropping them.
      const dropped = assembled.diagnostics.conversationTurnsDropped;
      const turnBudget = assembled.diagnostics.turnBudgetTokens;
      if (dropped > 0 && turnBudget && turnBudget >= COMPACT_MIN_ROOM_TOKENS) {
        try {
          const next = await this.compactor.compact({
            conversationId,
            agentName,
            bookSlug,
            model: effectiveModel,
            contextWindow,
            turnBudgetTokens: turnBudget,
            messages,
            previous: summary,
            onStatus: (message) => onEvent({ type: 'status', message }),
            onUsage: (record) => this.streamManager.recordUsage(record),
          });
          if (next) {
            summary = next;
            assembled = buildContext(summary);
          }
        } catch (err) {
          const reason = err instanceof Error ? err.message : String(err);
          console.error('[compaction] failed:', reason);
          onEvent({
            type: 'warning',
            message: `This conversation is longer than the model can read, and summarizing the earlier messages failed (${reason}). The oldest ${dropped} message${dropped === 1 ? ' was' : 's were'} left out of this turn.`,
          });
        }
      }

      // Step 7f: For non-Claude-CLI providers, add explicit file-path guidance
      // so the model knows where to find content using its Read/Write/Edit/LS
      // tools. Unlike Claude CLI (which discovers files via its own agent loop),
      // Ollama and other providers benefit from being told exactly which files
      // to read. This keeps the context small — the model loads content on
      // demand rather than having the entire manuscript pre-loaded.
      if (!isClaudeCli && conversation?.purpose === 'pipeline') {
        const outputFiles = conversation.pipelinePhase ? PHASE_OUTPUT_FILES[conversation.pipelinePhase] : undefined;
        const fileGuidance = this.buildFileGuidance(manifest, outputFiles);
        if (fileGuidance) {
          assembled.systemPrompt += '\n\n' + fileGuidance;
        }
      }

      // Step 8: Store diagnostics keyed by conversationId
      this.diagnosticsMap.set(conversationId, assembled.diagnostics);

      // Prune old entries to prevent unbounded growth
      if (this.diagnosticsMap.size > ChatService.MAX_DIAGNOSTICS_ENTRIES) {
        const oldest = this.diagnosticsMap.keys().next().value;
        if (oldest) this.diagnosticsMap.delete(oldest);
      }

      // Step 8b: Determine pipeline context for post-stream extraction
      const isPipelineConversation = conversation?.purpose === 'pipeline';
      const pipelinePhase = conversation?.pipelinePhase ?? null;
      const phaseOutputFiles = pipelinePhase ? PHASE_OUTPUT_FILES[pipelinePhase] : undefined;
      const phaseContentMarker = pipelinePhase ? PHASE_OUTPUT_CONTENT_MARKERS[pipelinePhase] : undefined;

      // Warn upfront for non-Claude-CLI pipeline conversations: the model
      // has file tools available but may or may not use them. If it doesn't
      // write the expected output file, the post-stream extraction fallback
      // will auto-save the response text.
      if (isPipelineConversation && !isClaudeCli && phaseOutputFiles) {
        onEvent({
          type: 'warning',
          message: `File locations provided. If the model doesn't write to ${phaseOutputFiles.join(' and ')}, the response will be auto-saved there when complete.`,
        });
      }

      // Story-planning guard plumbing: restores run as soon as a write to a
      // protected file is reported, and once more when the turn ends.
      const guardPending: Promise<void>[] = [];
      let turnEnded = false;
      const reportGuard = (report: GuardReport): void => {
        if (!hasGuardFindings(report)) return;
        const notice = describeGuardReport(report, agentName, { session: guardedSession, area: guardedArea });
        console.warn(`[ChatService] Story planning guard: ${notice}`);
        if (turnEnded) {
          onEvent({ type: 'warning', message: notice });
        } else {
          // Part of the reply, so the author sees it and Spark remembers it.
          stream.onEvent({ type: 'textDelta', text: `\n\n> **Novel Engine:** ${notice}\n\n` });
        }
        const touched = [...report.restored, ...report.removed];
        if (touched.length > 0) stream.onEvent({ type: 'filesChanged', paths: touched });
      };
      const finishGuard = async (touchedPaths: string[]): Promise<void> => {
        if (!fileGuard) return;
        await Promise.all(guardPending);
        reportGuard(await fileGuard.enforce(touchedPaths));
        reportGuard(await fileGuard.sweepDeleted());
      };

      // Step 8c–9: Start managed stream and call the agent
      const stream = this.streamManager.startStream({
        conversationId,
        agentName,
        model: effectiveModel,
        bookSlug,
        sessionId,
        callId: params.callId ?? '',
        onEvent,
      }, {
        onDone: async (doneEvent) => {
          if (fileGuard) {
            // Planning sessions never produce chapter files, so the chapter
            // validator (which moves stray files INTO chapters/) is skipped.
            await finishGuard(Object.keys(doneEvent.filesTouched));
            return;
          }

          // Validate and correct chapter file placement (Verity sometimes misplaces files)
          try {
            const correctedChapters = await this.chapterValidator.validateAndCorrect(bookSlug);
            if (correctedChapters.length > 0) {
              console.log('Corrected chapter placement:', correctedChapters);
              onEvent({
                type: 'status',
                message: `Fixed ${correctedChapters.length} chapter file placement issue(s)`,
              });
            }
          } catch (err) {
            console.error('Chapter validation error:', err);
          }

          // A model may write a near-miss name (scene_outline.md beside
          // scene-outline.md), creating a stray copy. Local models are
          // corrected as they write; for the CLIs, say so afterwards.
          // Saved as a note in the conversation (the chat reloads once the turn
          // has fully finished), so the writer sees it and the agent learns
          // the real name — a warning event alone arrives after the chat has
          // stopped listening.
          try {
            for (const message of await this.nearDuplicateWarnings(bookSlug, agentName, Object.keys(doneEvent.filesTouched))) {
              this.db.saveMessage({ conversationId, role: 'assistant', content: `> **Novel Engine:** ${message}`, thinking: '' });
              onEvent({ type: 'warning', message });
            }
          } catch (err) {
            console.error('Near-duplicate check failed:', err);
          }

          // The reply says it changed a file, but nothing was written this
          // turn (local models sometimes print the prose and say they saved
          // it). Say so in the conversation — the writer sees it at once and
          // the agent reads it next turn. Phases that auto-save the reply
          // text are left to that fallback.
          const autoSavesReply = isPipelineConversation && Boolean(phaseOutputFiles);
          if (
            !autoSavesReply &&
            Object.keys(doneEvent.filesTouched).length === 0 &&
            (claimsFileChange(stream.getResponseBuffer())
              || announcesFileChange(stream.getResponseBuffer())
              || hasLeakedToolCall(stream.getResponseBuffer()))
          ) {
            this.db.saveMessage({ conversationId, role: 'assistant', content: `> **Novel Engine:** ${NO_FILES_CHANGED_NOTE}`, thinking: '' });
            onEvent({ type: 'warning', message: NO_FILES_CHANGED_NOTE });
          }

          // Post-stream file extraction: when the agent finishes a pipeline
          // conversation WITHOUT writing any files, extract the response text
          // and write it to the expected output file(s).
          //
          // This handles three cases:
          // 1. Provider has no tool-use at all (e.g. OpenAI-compatible HTTP)
          // 2. Provider offers tools but the model ignores them (e.g. Ollama
          //    model that doesn't support function calling — generates text
          //    describing what it would do instead of actually calling tools)
          // 3. Claude CLI agent that failed to write the expected file
          //
          // Use filesTouched from the done event (populated during the stream
          // via tracker.touchFile) rather than stream.getChangedFiles(), which
          // relies on filesChanged events that may arrive AFTER the done event
          // for Claude CLI (filesChanged is emitted from the process close
          // handler, which fires after the result event that triggers done).
          const noFilesWritten = Object.keys(doneEvent.filesTouched).length === 0;
          if (isPipelineConversation && phaseOutputFiles && noFilesWritten) {
            console.log(
              `[ChatService] Post-stream extraction: phase=${pipelinePhase}, ` +
              `files=${phaseOutputFiles.join(', ')}, bufferLen=${stream.getResponseBuffer().length}`,
            );
            await this.extractResponseToFiles(bookSlug, stream.getResponseBuffer(), phaseOutputFiles, onEvent, phaseContentMarker);
          }
        },

        // Error fallback: if the stream errors but the response buffer has
        // content, still attempt to extract the output file. This covers
        // cases where the model streamed a valid response but then errored
        // (e.g. context window overflow mid-stream, connection drop after
        // the model finished generating but before the done event).
        onError: async (errorResponseBuffer: string) => {
          if (fileGuard) {
            await finishGuard(stream.getChangedFiles());
            return;
          }
          if (isPipelineConversation && phaseOutputFiles && errorResponseBuffer.trim()) {
            console.log(
              `[ChatService] Post-stream extraction (error fallback): phase=${pipelinePhase}, ` +
              `files=${phaseOutputFiles.join(', ')}, bufferLen=${errorResponseBuffer.length}`,
            );
            await this.extractResponseToFiles(bookSlug, errorResponseBuffer, phaseOutputFiles, onEvent, phaseContentMarker);
          }
        },
      });
      startedStream = stream;

      onEvent({ type: 'status', message: randomWaitingStatus() });

      const guard = fileGuard;
      const providerOnEvent = guard
        ? (event: StreamEvent): void => {
            if (event.type === 'done' || event.type === 'error') turnEnded = true;
            stream.onEvent(event);
            if (
              event.type === 'toolUse' &&
              event.tool.status === 'complete' &&
              event.tool.filePath &&
              (event.tool.toolName === 'Write' || event.tool.toolName === 'Edit')
            ) {
              guardPending.push(
                guard.enforce([event.tool.filePath])
                  .then(reportGuard)
                  .catch((err: unknown) => console.error('[ChatService] Story planning guard failed:', err)),
              );
            }
          }
        : stream.onEvent;

      const defaultMaxTurns = isStoryPlanning
        ? Math.max(agent.maxTurns, STORY_PLANNING_MAX_TURNS)
        : agent.maxTurns;

      await this.providers.sendMessage({
        model: effectiveModel,
        systemPrompt: assembled.systemPrompt,
        messages: assembled.conversationMessages,
        maxTokens: outputTokensFor(agentName, appSettings.maxTokens),
        thinkingBudget,
        maxTurns: params.maxTurnsOverride ?? defaultMaxTurns,
        bookSlug,
        sessionId,
        conversationId,
        // The author's own turn: an edit the reply meant to make must not be lost.
        // (Hot-take discussions and reviews make no edits, so their suggestions aren't chased.)
        verifyEdits: !hotTakeTalk && !params.hotTakeReview && !markupTalk,
        taskHost,
        // A polish goes through Edit; a whole chapter is written back only when the author asks for that.
        allowChapterRewrite: asksForRewrite(message),
        onEvent: providerOnEvent,
      });

      // Stopped, and the provider returned without reporting how it ended: end it now.
      const stopped = this.streamManager.wasStopped(conversationId);
      if (stopped) this.streamManager.finishStopped(conversationId);
      // A new chat gets a short title from the model (in the background, after the turn).
      else if (this.afterTurn) void this.afterTurn(conversationId, effectiveModel);

      // Await any pending async hooks (onDone/onError) to ensure post-stream
      // file extraction completes before we return. Without this, the file
      // write is fire-and-forget and can be interrupted by HMR or process exit.
      await stream.awaitPendingHook();

      return { changedFiles: stream.getChangedFiles() };
    } catch (err) {
      if (this.streamManager.wasStopped(conversationId)) {
        // Stopped by the writer: the provider's exit is not an error.
        this.streamManager.finishStopped(conversationId);
        return { changedFiles: [] }; // changes made before the stop were reported as they happened
      }
      const errorMessage = err instanceof Error ? err.message : String(err);
      if (startedStream) {
        // End the turn through the stream so what already arrived is kept
        // (a second error for the same turn is ignored there).
        startedStream.onEvent({ type: 'error', message: errorMessage });
      } else {
        this.streamManager.cleanupErroredStream(conversationId, sessionId);
        onEvent({ type: 'error', message: errorMessage });
      }
      return { changedFiles: [] };
    }
  }

  /**
   * Token budget for a story-planning digest: what is left of the context
   * window after the fixed prompt, the response, thinking, the standard
   * reserve and the conversation so far — clamped to sane bounds.
   */
  private storyPlanningDigestBudget(params: {
    contextWindow: number;
    fixedText: string;
    messages: Message[];
    agentName: AgentName;
    thinkingBudget: number | undefined;
  }): number {
    const estimator = new TokenEstimator();
    // Manifest, read guidance and file-writing instructions added by ContextBuilder.
    const CONTEXT_BUILDER_OVERHEAD = 1_500;
    const fixed = estimator.estimate(params.fixedText) + CONTEXT_BUILDER_OVERHEAD;
    const conversation = params.messages.reduce((sum, m) => sum + estimator.estimate(m.content), 0);
    const conversationReserve = Math.max(2_000, Math.min(conversation, Math.floor(params.contextWindow * 0.25)));
    const available = params.contextWindow
      - fixed
      - (AGENT_RESPONSE_BUFFER[params.agentName] ?? CONTEXT_RESERVE_TOKENS)
      - CONTEXT_RESERVE_TOKENS
      - (params.thinkingBudget ?? 0)
      - conversationReserve;
    return Math.min(
      STORY_PLANNING_DIGEST_MAX_TOKENS,
      Math.max(STORY_PLANNING_DIGEST_MIN_TOKENS, Math.floor(available * 0.8)),
    );
  }

  /**
   * Create a new conversation for a book and agent.
   *
   * Generates a unique ID via nanoid and delegates to the database service.
   * The title is left empty — the DB service sets it from the first user message.
   */
  async createConversation(params: {
    bookSlug: string;
    agentName: AgentName;
    pipelinePhase: PipelinePhaseId | null;
    purpose?: ConversationPurpose;
  }): Promise<Conversation> {
    const { bookSlug, agentName, pipelinePhase, purpose } = params;

    return this.db.createConversation({
      id: nanoid(),
      bookSlug,
      agentName,
      pipelinePhase,
      purpose: purpose ?? 'pipeline',
      title: '',
    });
  }

  /**
   * List all conversations for a book, ordered by most recent.
   */
  async getConversations(bookSlug: string): Promise<Conversation[]> {
    return this.db.listConversations(bookSlug);
  }

  /**
   * Get all messages in a conversation, ordered chronologically.
   */
  async getSummary(conversationId: string): Promise<ConversationSummary | null> {
    return this.db.getConversationSummary(conversationId);
  }

  async getMessages(conversationId: string): Promise<Message[]> {
    return this.db.getMessages(conversationId);
  }

  /**
   * Returns info about any active CLI stream, or null if idle.
   * Used by the renderer to restore streaming UI state after a window refresh.
   * Returns the first active stream found (for backward compat).
   */
  getActiveStream(): ActiveStreamInfo | null {
    return this.streamManager.getActiveStream();
  }

  /**
   * Returns the active CLI stream for a specific book, or null if that book
   * has no active stream. Used when switching books to recover an in-flight
   * stream without interfering with other books' streams.
   */
  getActiveStreamForBook(bookSlug: string): ActiveStreamInfo | null {
    return this.streamManager.getActiveStreamForBook(bookSlug);
  }

  /**
   * Immediately abort an active CLI stream for the given conversation.
   *
   * Kills the child process, saves any partial response accumulated so far,
   * marks the stream session as interrupted, and cleans up active stream state.
   * No-op if no active stream exists for the given conversationId.
   */
  /**
   * Stop the conversation's turn (the chat's Stop button, the Activity panel's
   * Kill). The provider is stopped — the CLI process ended, a local request
   * cancelled — and the turn then ends as a stop (see StreamManager): what
   * arrived is saved once, marked "[Stopped by the writer]", and no error is shown.
   */
  /**
   * Hot Take from the writer's chat with Verity: Ghostlight reads the draft
   * cold (in a hot-take conversation of its own, kept in the chat list), then
   * the hot take is brought into this chat and Verity reviews it — which
   * points it agrees with, which depend on the author's intent, an order for
   * fixing — without changing anything, holding for the author's comments.
   *
   * Events of both steps go to `onEvent`; the read shows only its progress
   * (status, steps, files read), and only the review's end ends the turn.
   */
  async reviewHotTake(params: {
    bookSlug: string;
    /** The writer's conversation with Verity. */
    conversationId: string;
    callId?: string;
    onEvent: (event: StreamEvent) => void;
  }): Promise<{ hotTakeConversationId: string }> {
    const { bookSlug, conversationId, onEvent } = params;
    const date = new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
    const read = this.db.createConversation({
      id: nanoid(),
      bookSlug,
      agentName: 'Ghostlight',
      pipelinePhase: null,
      purpose: 'hot-take',
      title: `Hot Take — ${date}`,
    });

    let readError: string | null = null;
    const readProgress = (event: StreamEvent): void => {
      if (event.type === 'error') readError = event.message;
      // Ghostlight's own scratch notes aren't part of this chat: show its reads only.
      if (event.type === 'toolUse' && event.tool.toolName !== 'Read') return;
      if (READ_PROGRESS_EVENTS.has(event.type)) onEvent(event);
    };
    // Stopping the writer's chat stops the read too.
    this.linkedReads.set(conversationId, read.id);
    try {
      onEvent({ type: 'status', message: 'Ghostlight is reading the draft for a hot take…' });
      await this.sendMessage({
        agentName: 'Ghostlight',
        message: HOT_TAKE_START_MESSAGE,
        conversationId: read.id,
        bookSlug,
        callId: params.callId,
        onEvent: readProgress,
      });
    } finally {
      this.linkedReads.delete(conversationId);
    }

    const finish = (event: StreamEvent): { hotTakeConversationId: string } => {
      onEvent(event);
      return { hotTakeConversationId: read.id };
    };
    if (this.stoppedReviews.delete(conversationId)) {
      return finish({ type: 'done', inputTokens: 0, outputTokens: 0, thinkingTokens: 0, filesTouched: {} });
    }
    const hotTake = deliveredHotTake(this.db.getMessages(read.id));
    if (!hotTake) {
      return finish({
        type: 'error',
        message: `Ghostlight's read didn't finish${readError ? ` (${readError})` : ''}, so there's no hot take to review. Try again, or open the hot take from the chat list.`,
      });
    }

    await this.sendMessage({
      agentName: 'Verity',
      message: hotTakeHandoff(hotTake),
      conversationId,
      bookSlug,
      callId: params.callId,
      hotTakeReview: true,
      onEvent,
    });
    return { hotTakeConversationId: read.id };
  }

  abortStream(conversationId: string): void {
    const read = this.linkedReads.get(conversationId);
    if (read) {
      this.stoppedReviews.add(conversationId);
      this.abortStream(read);
      return;
    }
    this.streamManager.markStopped(conversationId);
    this.providers.abortStream(conversationId);
    // A provider that just stops without reporting back: end the turn anyway.
    setTimeout(() => this.streamManager.finishStopped(conversationId), STOP_FALLBACK_MS);
  }

  /**
   * Returns the ContextDiagnostics from the most recent sendMessage call.
   *
   * Used by the IPC layer to expose context assembly diagnostics to the UI,
   * showing what files are available, conversation turns, and manifest token cost.
   */
  getLastDiagnostics(conversationId?: string): ContextDiagnostics | null {
    if (conversationId) {
      return this.diagnosticsMap.get(conversationId) ?? null;
    }
    // Fallback: return the most recently added entry
    let last: ContextDiagnostics | null = null;
    for (const diag of this.diagnosticsMap.values()) {
      last = diag;
    }
    return last;
  }

  /**
   * Extract the agent's response text and write it to the expected pipeline output file(s).
   *
   * Called after a non-tool-use provider (e.g. Ollama without function calling) finishes
   * a pipeline conversation. The provider streamed the response as chat text but could not
   * write files. This method takes the accumulated response buffer and writes it to the
   * file(s) that the pipeline phase expects.
   *
   * For single-file phases (Ghostlight → reader-report.md, Lumen → dev-report.md),
   * the entire response is written as-is.
   *
   * For multi-file phases (Forge → project-tasks.md + revision-prompts.md), the response
   * is split at a well-known delimiter. The system prompt already instructs agents to write
   * content for each file in sequence. We look for the second file's path as a markdown
   * heading to split. If no delimiter is found, the full response goes to the primary file.
   */

  /**
   * Build inline manuscript content for non-tool-use providers.
   *
   * When the model can't use Read/LS tools, it needs the manuscript content
   * pre-loaded in the system prompt. This method reads all chapter drafts and
   * key source files, assembling them into a single context section.
   *
   * Follows the same pattern as HotTakeService's manuscript assembly but is
   * more general — includes source files that pipeline agents need beyond
   * just chapter content.
   */

  /**
   * Build a compact file-path guide for non-Claude-CLI providers.
   *
   * Instead of inlining the entire manuscript into the system prompt (which
   * blows out context windows on smaller models), this gives the model a
   * directory listing with word counts so it knows what's available and
   * can use its Read tool to load files on demand.
   */
  /**
   * File guidance for models without Claude Code's own agent loop (local
   * models): which files exist, how files change (only through Write/Edit),
   * and — only in phases that really have it — the auto-save fallback.
   * Telling a model its reply text "will be auto-saved" where it isn't led it
   * to print prose and say it had saved it.
   */
  private buildFileGuidance(
    manifest: { files: { path: string; wordCount: number }[] },
    outputFiles: string[] | undefined,
  ): string | null {
    if (manifest.files.length === 0) return null;

    const sourceFiles = manifest.files.filter(
      (f) => f.path.startsWith('source/') && f.wordCount > 0,
    );
    const chapterFiles = manifest.files
      .filter((f) => f.path.startsWith('chapters/') && f.path.endsWith('/draft.md'))
      .sort((a, b) => a.path.localeCompare(b.path));

    const lines: string[] = [
      '---',
      '',
      '## Available Project Files',
      '',
      'You have Read, Write, Edit, and LS tools. Files change ONLY when you call Write or Edit —',
      'writing text in your reply never saves anything.',
      '',
      '- To change a file, call Edit (a targeted change) or Write (a whole file).',
      '- Never say you have written, updated, saved, added or revised anything in a file unless a',
      '  Write or Edit call in this turn succeeded. If a call failed, say so and try again.',
      '- If you show the writer a passage in your reply before saving it, say plainly that it is not saved yet.',
      '',
    ];

    if (sourceFiles.length > 0) {
      lines.push('### Source Files');
      for (const f of sourceFiles) {
        lines.push(`- \`${f.path}\` (${f.wordCount.toLocaleString()} words)`);
      }
      lines.push('');
    }

    if (chapterFiles.length > 0) {
      const totalWords = chapterFiles.reduce((sum, f) => sum + f.wordCount, 0);
      lines.push(`### Manuscript Chapters (${chapterFiles.length} chapters, ~${totalWords.toLocaleString()} words total)`);
      for (const f of chapterFiles) {
        const chapterName = f.path.replace('chapters/', '').replace('/draft.md', '');
        lines.push(`- \`${f.path}\` — ${chapterName} (${f.wordCount.toLocaleString()} words)`);
      }
      lines.push('');
    }

    if (outputFiles && outputFiles.length > 0) {
      // Report phases: read the whole book, write one document.
      const targets = outputFiles.map((f) => `\`${f}\``).join(' and ');
      lines.push(
        'Read each chapter in order using the Read tool before producing your output.',
        `Write your final output with the Write tool to ${targets}.`,
        `If you don't, the text of your final reply is saved to ${targets} when the turn ends.`,
      );
    } else {
      lines.push(
        'Read the files this task needs before changing them — there is no need to read every chapter.',
        'Nothing in this conversation is saved automatically: only your Write and Edit calls change files.',
      );
    }

    console.log(
      `[ChatService] File guidance: ${sourceFiles.length} source files, ` +
      `${chapterFiles.length} chapters listed`,
    );

    return lines.join('\n');
  }

  private async extractResponseToFiles(
    bookSlug: string,
    responseBuffer: string,
    outputFiles: string[],
    onEvent: (event: StreamEvent) => void,
    contentMarker?: RegExp,
  ): Promise<void> {
    if (!responseBuffer.trim()) {
      console.warn('[ChatService] Post-stream extraction skipped — empty response buffer');
      return;
    }

    // Structured phases (e.g. query-agents) require the buffer to actually
    // look like the target document. Narration such as "I'll verify a few
    // more agents, then compile" must never be saved into a parsed file.
    if (contentMarker && !contentMarker.test(responseBuffer)) {
      console.warn(
        '[ChatService] Post-stream extraction skipped — response does not match ' +
        `the expected format for ${outputFiles.join(', ')}`,
      );
      onEvent({
        type: 'status',
        message: 'Agent response did not contain the expected document format — nothing was auto-saved.',
      });
      return;
    }

    // Never overwrite an output file that already has content. The fallback
    // exists for the initial generation only — on follow-up turns the agent
    // often replies conversationally without touching files, and auto-saving
    // that reply would clobber the previously generated document.
    const missingFiles: string[] = [];
    for (const filePath of outputFiles) {
      const hasContent =
        (await this.fs.fileExists(bookSlug, filePath)) &&
        (await this.fs.readFile(bookSlug, filePath)).trim().length > 0;
      if (!hasContent) missingFiles.push(filePath);
    }
    if (missingFiles.length === 0) {
      console.log(
        `[ChatService] Post-stream extraction skipped — ${outputFiles.join(', ')} already populated`,
      );
      return;
    }

    try {
      if (missingFiles.length === 1) {
        // Single-file phase — write the full response
        await this.fs.writeFile(bookSlug, missingFiles[0], responseBuffer);
        onEvent({ type: 'filesChanged', paths: [missingFiles[0]] });
        onEvent({
          type: 'status',
          message: `Auto-saved response to ${missingFiles[0]}`,
        });
      } else {
        // Multi-file phase — attempt to split at the second file's path
        const [primaryFile, ...secondaryFiles] = missingFiles;
        const segments = this.splitResponseByFiles(responseBuffer, secondaryFiles);

        // Write primary file
        await this.fs.writeFile(bookSlug, primaryFile, segments.primary);

        // Write secondary files
        for (const [filePath, content] of segments.secondary) {
          await this.fs.writeFile(bookSlug, filePath, content);
        }

        const writtenPaths = [primaryFile, ...segments.secondary.map(([p]) => p)];
        onEvent({ type: 'filesChanged', paths: writtenPaths });
        onEvent({
          type: 'status',
          message: `Auto-saved response to ${writtenPaths.join(' and ')}`,
        });
      }
    } catch (err) {
      console.error('[ChatService] Post-stream file extraction failed:', err);
      onEvent({
        type: 'status',
        message: 'Warning: Could not auto-save agent response to file. The response is preserved in the conversation.',
      });
    }
  }

  /**
   * Split a multi-file response into segments keyed by file path.
   *
   * Looks for markdown headings or path references that match secondary file
   * names. For example, Forge typically writes:
   *
   *   ## project-tasks.md
   *   ...tasks content...
   *   ## revision-prompts.md
   *   ...prompts content...
   *
   * Returns the primary segment (everything before the first secondary heading)
   * and an array of [filePath, content] pairs for each secondary file found.
   */
  private splitResponseByFiles(
    response: string,
    secondaryFiles: string[],
  ): { primary: string; secondary: [string, string][] } {
    const secondary: [string, string][] = [];

    // Build regex patterns for each secondary file — match common heading styles
    // e.g. "## revision-prompts.md", "# source/revision-prompts.md", "---\nrevision-prompts.md"
    for (const filePath of secondaryFiles) {
      const fileName = filePath.split('/').pop() ?? filePath;
      const fileNameNoExt = fileName.replace(/\.md$/, '');

      // Match: heading with filename, or a line that is just the filename/path
      const pattern = new RegExp(
        `^(?:#{1,4}\\s+(?:source\\/)?(?:${this.escapeRegex(fileName)}|${this.escapeRegex(fileNameNoExt)})\\s*$|^---\\s*\\n\\s*(?:source\\/)?${this.escapeRegex(fileName)})`,
        'im',
      );

      const match = response.match(pattern);
      if (match && match.index !== undefined) {
        const splitIndex = match.index;
        const beforeSplit = response.slice(0, splitIndex);
        const afterSplit = response.slice(splitIndex + match[0].length).trim();

        response = beforeSplit;
        secondary.push([filePath, afterSplit]);
      }
    }

    return { primary: response.trim(), secondary };
  }

  /** Escape special regex characters in a string. */
  private escapeRegex(str: string): string {
    return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  /**
   * Run a chapter deep dive — a scoped Lumen craft analysis of a single chapter.
   *
   * Assembles context inline (chapter draft + optional notes + scene outline) and
   * streams Lumen's surgical assessment back via onEvent. Output is chat-only;
   * no files are written.
   */
  /**
   * Warnings for files an agent wrote whose name nearly matches another file
   * in the same folder (`_`/`-`/spaces/case aside) — likely a stray copy.
   */
  private async nearDuplicateWarnings(bookSlug: string, agentName: string, touched: string[]): Promise<string[]> {
    const bookRoot = `${normalizeBookPath(this.fs.getBooksPath())}/${bookSlug}/`;
    const warnings: string[] = [];
    for (const raw of touched) {
      const normalized = normalizeBookPath(raw);
      const rel = normalized.startsWith(bookRoot) ? normalized.slice(bookRoot.length) : normalized;
      if (rel.startsWith('/') || /^[A-Za-z]:/.test(rel)) continue; // outside the book
      const slash = rel.lastIndexOf('/');
      const dir = slash >= 0 ? rel.slice(0, slash) : '';
      const name = rel.slice(slash + 1);
      const siblings = await this.fs.listDirectory(bookSlug, dir || undefined).catch(() => []);
      const twin = siblings.find((e) => !e.isDirectory && e.name !== name && looseNameKey(e.name) === looseNameKey(name));
      if (twin) {
        const twinPath = dir ? `${dir}/${twin.name}` : twin.name;
        warnings.push(
          `${agentName} wrote "${rel}", but "${twinPath}" already exists — one is probably a stray copy. Check both, then archive the extra one in the Explorer.`,
        );
      }
    }
    return warnings;
  }

  async deepDive(params: {
    bookSlug: string;
    chapterSlug: string;
    conversationId?: string;
    callId?: string;
    onEvent: (event: StreamEvent) => void;
  }): Promise<{ conversationId: string }> {
    const { bookSlug, chapterSlug, callId, onEvent } = params;

    // Check CLI availability first
    const available = await this.providers.getDefaultProvider().isAvailable();
    if (!available) {
      onEvent({
        type: 'error',
        message: 'Claude Code CLI not found or not authenticated. Run `claude login` to set up.',
      });
      return { conversationId: params.conversationId ?? '' };
    }

    const appSettings = await this.settings.load();
    const agent = await this.agents.load('Lumen');
    const lumenModel = modelForAgent(appSettings, 'Lumen');

    // Use the pre-created conversationId if provided, otherwise create a new conversation
    let conversationId = params.conversationId;
    if (!conversationId) {
      const conversation = await this.createConversation({
        bookSlug,
        agentName: 'Lumen',
        pipelinePhase: null,
        purpose: 'pipeline',
      });
      conversationId = conversation.id;
    }

    // Assemble context inline — no Wrangler
    let chapterContent = '';
    try {
      chapterContent = await this.fs.readFile(bookSlug, `chapters/${chapterSlug}/draft.md`);
    } catch { /* chapter not found — proceed without */ }

    let notesContent = '';
    try {
      notesContent = await this.fs.readFile(bookSlug, `chapters/${chapterSlug}/notes.md`);
    } catch { /* no notes — that is fine */ }

    let sceneOutline = '';
    try {
      sceneOutline = await this.fs.readFile(bookSlug, 'source/scene-outline.md');
    } catch { /* no outline — proceed */ }

    const chapterNumber = chapterSlug.match(/^(\d+)/)?.[1] ?? '?';
    const userMessage = [
      `## Chapter Deep Dive Request`,
      ``,
      `**Chapter:** ${chapterSlug} (Chapter ${chapterNumber})`,
      ``,
      `### Chapter Draft`,
      ``,
      chapterContent || '*(draft not found)*',
      ``,
      notesContent ? `### Author Notes\n\n${notesContent}` : '',
      sceneOutline ? `### Scene Outline (full — find the relevant entry)\n\n${sceneOutline}` : '',
      ``,
      `---`,
      ``,
      `Conduct a surgical craft assessment of this single chapter only. Evaluate:`,
      `- Opening line — does it earn attention?`,
      `- Tension arc — where does tension spike, where does it go flat?`,
      `- Scene change — does the chapter open and close on different emotional territory?`,
      `- Proportion — action vs interiority vs dialogue balance for this scene's purpose`,
      `- Specific actionable notes — quote the text when identifying issues`,
      ``,
      `Do not read or reference any other chapters. Do not write any files.`,
    ].filter(Boolean).join('\n');

    this.db.saveMessage({
      conversationId,
      role: 'user',
      content: userMessage,
      thinking: '',
    });

    const sessionId = nanoid();
    this.db.createStreamSession({
      id: sessionId,
      conversationId,
      agentName: 'Lumen',
      model: lumenModel,
      bookSlug,
      startedAt: new Date().toISOString(),
      endedAt: null,
      finalStage: 'idle',
      filesTouched: {},
      interrupted: false,
    });

    try {
      const thinkingBudget = resolveThinkingBudget(appSettings, agent.name, agent.thinkingBudget, undefined);

      const stream = this.streamManager.startStream({
        conversationId,
        agentName: 'Lumen',
        model: lumenModel,
        bookSlug,
        sessionId,
        callId: callId ?? '',
        onEvent,
      });

      onEvent({ type: 'status', message: randomWaitingStatus() });

      await this.providers.sendMessage({
        model: lumenModel,
        systemPrompt: agent.systemPrompt,
        messages: [{ role: 'user', content: userMessage }],
        maxTokens: appSettings.maxTokens,
        thinkingBudget,
        maxTurns: 3,
        bookSlug,
        sessionId,
        conversationId,
        onEvent: stream.onEvent,
      });
    } catch (err) {
      this.streamManager.cleanupErroredStream(conversationId, sessionId);
      const errorMessage = err instanceof Error ? err.message : String(err);
      onEvent({ type: 'error', message: errorMessage });
    }

    return { conversationId };
  }

}
