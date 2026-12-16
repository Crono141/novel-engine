/**
 * NOTE: Some constants in this file are imported by the renderer layer
 * (value imports, not type-only). Permitted for pure data constants
 * with zero Node.js dependencies. See docs/architecture/ARCHITECTURE.md.
 */
import type { AgentName, AgentMeta, AuditSeverity, CreativeAgentName, PipelinePhaseId, AppSettings, ProviderId, ProviderConfig } from './types';

// === Per-Agent Read Guidance ===

export type ReadGuidance = {
  alwaysRead: string[];
  readIfRelevant: string[];
  neverRead: string[];
};

export const AGENT_READ_GUIDANCE: Record<CreativeAgentName, ReadGuidance> = {
  Spark: {
    alwaysRead: ['author-profile.md'],
    readIfRelevant: ['source/pitch.md', 'series-bible.md'],
    neverRead: ['chapters/', 'source/reader-report.md', 'source/dev-report.md', 'source/audit-report.md'],
  },
  Verity: {
    alwaysRead: ['source/voice-profile.md', 'source/motif-ledger.json'],
    readIfRelevant: ['source/pitch.md', 'source/scene-outline.md', 'source/story-plan.md', 'source/story-bible.md', 'author-profile.md', 'source/revision-prompts.md', 'series-bible.md'],
    neverRead: ['source/reader-report.md', 'source/dev-report.md', 'source/audit-report.md'],
  },
  Ghostlight: {
    alwaysRead: [],
    readIfRelevant: ['series-bible.md'],
    neverRead: ['source/pitch.md', 'source/scene-outline.md', 'source/story-bible.md', 'author-profile.md', 'source/voice-profile.md', 'source/dev-report.md'],
  },
  Lumen: {
    alwaysRead: ['source/reader-report.md'],
    readIfRelevant: ['source/scene-outline.md', 'source/story-bible.md', 'source/pitch.md', 'source/motif-ledger.json', 'series-bible.md'],
    neverRead: ['author-profile.md', 'source/revision-prompts.md'],
  },
  Sable: {
    alwaysRead: ['source/style-sheet.md', 'source/story-bible.md'],
    readIfRelevant: ['source/motif-ledger.json', 'series-bible.md'],
    neverRead: ['source/scene-outline.md', 'source/pitch.md', 'author-profile.md', 'source/reader-report.md', 'source/dev-report.md'],
  },
  Forge: {
    alwaysRead: ['source/dev-report.md'],
    readIfRelevant: ['source/reader-report.md', 'source/audit-report.md', 'source/scene-outline.md', 'series-bible.md'],
    neverRead: ['chapters/', 'author-profile.md'],
  },
  Quill: {
    alwaysRead: ['author-profile.md'],
    readIfRelevant: ['source/story-bible.md', 'source/pitch.md', 'series-bible.md'],
    neverRead: ['chapters/', 'source/reader-report.md', 'source/dev-report.md'],
  },
};

// Agent metadata (everything except the systemPrompt, which comes from files)
export const AGENT_REGISTRY: Record<AgentName, Omit<AgentMeta, 'name'>> = {
  Spark:      { filename: 'SPARK.md',      role: 'Story Pitch',           color: '#F59E0B', thinkingBudget: 4000, maxTurns: 5 },
  Verity:     { filename: 'VERITY-CORE.md', role: 'Ghostwriter',           color: '#8B5CF6', thinkingBudget: 10000, maxTurns: 30 },
  Ghostlight: { filename: 'GHOSTLIGHT.md', role: 'First Reader',          color: '#06B6D4', thinkingBudget: 6000, maxTurns: 50 },
  Lumen:      { filename: 'LUMEN.md',      role: 'Developmental Editor',  color: '#10B981', thinkingBudget: 16000, maxTurns: 50 },
  Sable:      { filename: 'SABLE.md',      role: 'Copy Editor',           color: '#EF4444', thinkingBudget: 4000, maxTurns: 20 },
  Forge:      { filename: 'FORGE.md',      role: 'Task Master',           color: '#F97316', thinkingBudget: 8000, maxTurns: 10 },
  Quill:      { filename: 'QUILL.md',      role: 'Publisher',             color: '#6366F1', thinkingBudget: 4000, maxTurns: 8 },
  Wrangler:   { filename: 'WRANGLER.md',   role: 'Revision Plan Parser',  color: '#71717A', thinkingBudget: 4000, maxTurns: 3 },
  Helper:     { filename: 'HELPER.md',    role: 'Help & FAQ',            color: '#3B82F6', thinkingBudget: 2000, maxTurns: 5 },
};

/** Reserved book slug used for Pitch Room conversations and draft files. */
export const PITCH_ROOM_SLUG = '__pitch-room__';

/** Reserved book slug used for Helper agent conversations. */
export const HELPER_SLUG = '__helper__';

// Creative agents only — excludes Wrangler (used for UI agent lists)
export const CREATIVE_AGENT_NAMES: CreativeAgentName[] = ['Spark', 'Verity', 'Ghostlight', 'Lumen', 'Sable', 'Forge', 'Quill'];

// Pipeline phase definitions (order matters — it IS the pipeline)
export const PIPELINE_PHASES: { id: PipelinePhaseId; label: string; agent: AgentName | null; description: string }[] = [
  { id: 'pitch',              label: 'Story Pitch',           agent: 'Spark',      description: 'Discover and pitch your story concept' },
  { id: 'scaffold',           label: 'Story Scaffold',        agent: 'Verity',     description: 'Build the scene outline and story bible from the pitch' },
  { id: 'first-draft',        label: 'First Draft',           agent: 'Verity',     description: 'Write the complete first draft chapter by chapter' },
  { id: 'first-read',         label: 'First Read',            agent: 'Ghostlight', description: 'Cold read for reader experience feedback' },
  { id: 'first-assessment',   label: 'Structural Assessment', agent: 'Lumen',      description: 'Diagnose structural strengths and weaknesses' },
  { id: 'revision-plan-1',    label: 'Revision Plan',         agent: 'Forge',      description: 'Synthesize feedback into a revision task list' },
  { id: 'revision',           label: 'Revision',              agent: 'Verity',     description: 'Implement structural changes' },
  { id: 'second-read',        label: 'Second Read',           agent: 'Ghostlight', description: 'Read the revised manuscript' },
  { id: 'second-assessment',  label: 'Second Assessment',     agent: 'Lumen',      description: 'Verify revisions and assess readiness' },
  { id: 'copy-edit',          label: 'Copy Edit',             agent: 'Sable',      description: 'Grammar, consistency, and mechanical polish' },
  { id: 'revision-plan-2',    label: 'Fix Planning',          agent: 'Forge',      description: 'Plan copy-level fixes' },
  { id: 'mechanical-fixes',   label: 'Mechanical Fixes',      agent: 'Verity',     description: 'Implement copy-level fixes' },
  { id: 'build',              label: 'Build',                 agent: null,          description: 'Generate DOCX, EPUB, and PDF' },
  { id: 'publish',            label: 'Publish & Audit',       agent: 'Quill',      description: 'Audit outputs and prepare metadata' },
  { id: 'query-agents',       label: 'Query Agents',           agent: 'Quill',      description: 'Research agents and publishers, generate query letters, track submissions' },
];

/**
 * How Verity picks the folder for the next chapter she drafts. The author can
 * reorder and insert chapters from the Manuscript, so the outline's chapter
 * numbers may be out of date — the folders are the truth.
 */
export const NEXT_CHAPTER_FOLDER_RULE =
  'Use the chapter folders, not the outline\'s numbering, to name it: if an empty folder for that chapter already exists in chapters/ (one the author inserted), write chapters/<that folder>/draft.md. Otherwise create chapters/NN-slug/draft.md where NN is one more than the highest existing story-chapter number in chapters/ (zero-padded, e.g. 07), with a descriptive slug. Never reuse a number that a folder in chapters/ already has.';

/**
 * Maps pipeline phases to the output file(s) each agent is expected to write.
 *
 * Used by:
 * - Post-stream file extraction: when a non-tool-use provider finishes a
 *   pipeline conversation, the response text is written to these paths.
 * - Capability guard: ChatService warns the user when the active provider
 *   lacks tool-use and these files will be auto-extracted instead.
 *
 * Phases not listed here have no extractable single-file output (e.g.
 * 'first-draft' writes to chapters/, 'revision' modifies existing chapters,
 * 'build' is a system operation).
 */
export const PHASE_OUTPUT_FILES: Partial<Record<PipelinePhaseId, string[]>> = {
  'pitch':             ['source/pitch.md'],
  'scaffold':          ['source/scene-outline.md'],
  'first-read':        ['source/reader-report.md'],
  'first-assessment':  ['source/dev-report.md'],
  'revision-plan-1':   ['source/project-tasks.md', 'source/revision-prompts.md'],
  'second-read':       ['source/reader-report.md'],
  'second-assessment': ['source/dev-report.md'],
  'copy-edit':         ['source/audit-report.md'],
  'revision-plan-2':   ['source/project-tasks.md', 'source/revision-prompts.md'],
  'publish':           ['source/metadata.md'],
  'query-agents':      ['source/query-tracker.md'],
};

/**
 * Optional per-phase content validation for post-stream extraction.
 * If a phase has a marker regex, the response buffer must match it before
 * the auto-save fallback is allowed to write the phase's output file.
 * Prevents conversational narration from being saved into structured
 * documents (e.g. the query tracker, which is parsed section-by-section).
 */
export const PHASE_OUTPUT_CONTENT_MARKERS: Partial<Record<PipelinePhaseId, RegExp>> = {
  // Canonical: ## [Agent Name] — drafting. Lenient: optional brackets,
  // em dash / en dash / hyphen separator (space-delimited). Must stay in
  // sync with QueryService.SECTION_HEADING.
  'query-agents': /^## \[?.+?\]?\s+[—–-]\s+.+$/m,
};

/**
 * @deprecated Use `BUILT_IN_PROVIDER_CONFIGS[0].models` or
 * `IProviderRegistry.listAllModels()` instead. Retained for backward
 * compatibility until the renderer SettingsView is updated.
 */
export const AVAILABLE_MODELS = [
  { id: 'opus',   label: 'Claude Opus',   description: 'Best quality — recommended for all agents' },
  { id: 'sonnet', label: 'Claude Sonnet', description: 'Faster and cheaper — good for copy editing' },
  { id: 'haiku',  label: 'Claude Haiku',  description: 'Fastest and cheapest — for quick, simple passes' },
] as const;

/** The built-in Claude CLI provider ID. Always present, cannot be removed. */
export const CLAUDE_CLI_PROVIDER_ID: ProviderId = 'claude-cli';

/** Reserved provider ID for OpenCode CLI (future implementation). */
export const OPENCODE_CLI_PROVIDER_ID: ProviderId = 'opencode-cli';

/** Built-in Ollama CLI provider ID. Always present if CLI is detected. */
export const OLLAMA_CLI_PROVIDER_ID: ProviderId = 'ollama-cli';

/** Built-in llama-server provider ID. Always present, enabled when server is reachable. */
export const LLAMA_SERVER_PROVIDER_ID: ProviderId = 'llama-server';

/** Built-in Codex CLI provider ID. Always present if CLI is detected. */
export const CODEX_CLI_PROVIDER_ID: ProviderId = 'codex-cli';

/**
 * Claude CLI alias for the newest Claude Fable.
 * Not included in BUILT_IN_PROVIDER_CONFIGS — probed at startup and added
 * to the Claude CLI model list only if this account can use it.
 */
export const FABLE_MODEL_ID = 'fable';

/** Default provider configurations shipped with the app. */
export const BUILT_IN_PROVIDER_CONFIGS: ProviderConfig[] = [
  {
    id: CLAUDE_CLI_PROVIDER_ID,
    type: 'claude-cli',
    name: 'Claude CLI',
    enabled: true,
    isBuiltIn: true,
    // The Claude CLI's model aliases always mean the newest model of each
    // family, so this list can't go stale when Anthropic retires a version
    // (Opus 4 and Sonnet 4, the original IDs here, were retired 2026-06-15).
    models: [
      {
        id: 'opus',
        label: 'Claude Opus',
        description: 'Best quality — recommended for all agents (always the newest Opus)',
        providerId: CLAUDE_CLI_PROVIDER_ID,
        contextWindow: 200_000,
        supportsThinking: true,
        supportsToolUse: true,
      },
      {
        id: 'sonnet',
        label: 'Claude Sonnet',
        description: 'Faster and cheaper — good for copy editing (always the newest Sonnet)',
        providerId: CLAUDE_CLI_PROVIDER_ID,
        contextWindow: 200_000,
        supportsThinking: true,
        supportsToolUse: true,
      },
      {
        id: 'haiku',
        label: 'Claude Haiku',
        description: 'Fastest and cheapest — for quick, simple passes (always the newest Haiku)',
        providerId: CLAUDE_CLI_PROVIDER_ID,
        contextWindow: 200_000,
        supportsThinking: true,
        supportsToolUse: true,
      },
    ],
    defaultModel: 'opus',
    capabilities: ['text-completion', 'tool-use', 'thinking', 'streaming'],
  },
  {
    id: OLLAMA_CLI_PROVIDER_ID,
    type: 'ollama-cli',
    name: 'Ollama CLI',
    enabled: false, // enabled dynamically when CLI is detected
    isBuiltIn: true,
    models: [], // populated at runtime via `ollama list`
    capabilities: ['text-completion', 'streaming', 'tool-use'],
  },
  {
    id: LLAMA_SERVER_PROVIDER_ID,
    type: 'llama-server',
    name: 'llama-server',
    enabled: false, // enabled dynamically when server is reachable
    isBuiltIn: true,
    baseUrl: 'http://127.0.0.1:8080',
    models: [], // populated at runtime via /v1/models
    capabilities: ['text-completion', 'streaming', 'tool-use'],
  },
  {
    id: CODEX_CLI_PROVIDER_ID,
    type: 'codex-cli',
    name: 'Codex CLI',
    enabled: false, // enabled dynamically when CLI is detected
    isBuiltIn: true,
    models: [
      {
        id: 'gpt-5.3-codex',
        label: 'GPT-5.3 Codex',
        description: 'Codex CLI default fallback model',
        providerId: CODEX_CLI_PROVIDER_ID,
        supportsThinking: true,
        supportsToolUse: true,
      },
    ],
    defaultModel: 'gpt-5.3-codex',
    capabilities: ['text-completion', 'tool-use', 'thinking', 'streaming'],
  },
];

// ── Derived Claude CLI model IDs ──────────────────────────────────────────
// Computed from BUILT_IN_PROVIDER_CONFIGS — single source of truth.
// To change available models, edit BUILT_IN_PROVIDER_CONFIGS above.

/** Reference to the Claude CLI built-in provider config (always index 0). */
const _claudeCliConfig = BUILT_IN_PROVIDER_CONFIGS[0];

/**
 * The primary (highest-quality) Claude CLI model — Opus-tier.
 * Equals the provider's defaultModel.
 * Used for Ghostlight hot-take and RevisionQueue opus-tier sessions.
 */
export const CLAUDE_CLI_PRIMARY_MODEL: string =
  _claudeCliConfig.defaultModel ?? _claudeCliConfig.models[0]?.id ?? '';

/**
 * The secondary (faster/cheaper) Claude CLI model — Sonnet-tier.
 * First model in the list whose ID differs from the primary.
 * Falls back to primary if only one model is configured.
 * Used for audit passes and RevisionQueue sonnet-tier sessions.
 */
export const CLAUDE_CLI_SECONDARY_MODEL: string =
  _claudeCliConfig.models.find((m) => m.id !== CLAUDE_CLI_PRIMARY_MODEL)?.id
  ?? CLAUDE_CLI_PRIMARY_MODEL;

// Default settings
/** The fork's GitHub repository ("owner/name"): releases are checked for updates here. */
export const UPDATE_REPOSITORY = 'Crono141/novel-engine';
export const PROJECT_URL = `https://github.com/${UPDATE_REPOSITORY}`;
export const RELEASES_URL = `${PROJECT_URL}/releases`;

export const DEFAULT_SETTINGS: AppSettings = {
  hasClaudeCli: false,
  hasOllamaCli: false,
  hasCodexCli: false,
  model: CLAUDE_CLI_PRIMARY_MODEL,
  secondaryModel: CLAUDE_CLI_SECONDARY_MODEL,
  maxTokens: 8192,
  enableThinking: false,
  thinkingBudget: 5000,
  overrideThinkingBudget: false,
  autoCollapseThinking: true,
  autoTitleChats: true,
  enableNotifications: true,
  checkForUpdates: true,
  theme: 'dark',
  initialized: false,
  authorName: '',
  providers: BUILT_IN_PROVIDER_CONFIGS,
  activeProviderId: CLAUDE_CLI_PROVIDER_ID,
  completedTours: [],
  savedPrompts: [],
};

// === Agent Quick Actions ===
// Pre-built prompts shown in a dropdown next to the chat input, per agent.

export type QuickAction = {
  label: string;     // short label shown in the dropdown
  prompt: string;    // the full text inserted into the chat input
};

/** Verity's Hot Take quick action: Ghostlight reads the draft cold, then Verity reviews the hot take in the chat. */
export const HOT_TAKE_REVIEW_ACTION = '__HOT_TAKE_REVIEW__';

/** Verity's quick action: run the style check on the chapter open beside the chat and list the findings (nothing changed). */
export const STYLE_CHECK_ACTION = '__STYLE_CHECK__';

export const AGENT_QUICK_ACTIONS: Record<CreativeAgentName, QuickAction[]> = {
  Spark: [
    { label: 'Pitch me a story', prompt: 'Pitch me a story. Ask me questions to discover what I\'m drawn to — genre, themes, emotions, a character, a "what if." When the concept crystallizes, produce a full pitch card and write it to source/pitch.md.' },
    { label: 'I have an idea...', prompt: 'I have a story idea. Here it is:' },
    { label: 'Revisit the pitch', prompt: 'Read the current pitch in source/pitch.md. Let\'s refine it — something isn\'t clicking yet. Ask me what feels off, then revise and rewrite the pitch file.' },
  ],
  Verity: [
    { label: 'Next chapter', prompt: 'Write the next chapter of this novel according to the scene outline.\nInstructions:\n1. Read source/scene-outline.md to identify all planned chapters in order. If source/story-plan.md exists, read it too — it holds the big-picture direction I agreed with Spark, and where it differs from the outline for chapters not yet written, follow the story plan.\n2. Check the chapters/ directory to see which chapters already have a draft.md.\n3. Find the next chapter that is missing a draft.md and write the complete prose for it. ' + NEXT_CHAPTER_FOLDER_RULE + '\n4. After writing the chapter, update source/story-bible.md to record any new characters, locations, or significant plot developments introduced.\n5. If all chapters in the scene outline already have draft files, tell me the draft is complete.' },
    { label: 'Build scene outline', prompt: 'Read the pitch in source/pitch.md and build a complete scene outline. Create a chapter-by-chapter structural plan with scene beats, POV, and dramatic purpose for each chapter. Write it to source/scene-outline.md.' },
    { label: 'Build story bible', prompt: 'Read the pitch in source/pitch.md and the scene outline in source/scene-outline.md. Build the story bible — characters (with arcs, wants, needs, flaws), key relationships, world rules, locations, and timeline. Write it to source/story-bible.md.' },
    { label: 'Revise chapter...', prompt: 'Revise chapter' },
    { label: 'Hot Take', prompt: HOT_TAKE_REVIEW_ACTION },
    { label: 'Style check', prompt: STYLE_CHECK_ACTION },
  ],
  Ghostlight: [
    { label: 'Read the manuscript', prompt: 'Read the full manuscript from beginning to end — every chapter in order. Then produce your reader report and write it to source/reader-report.md. Give me your honest, unfiltered experience as a first reader.' },
    { label: 'Hot Take', prompt: '__HOT_TAKE__' },
    // ── Granular passes (manual fallback for multi-call orchestration) ──
    { label: 'Read first half', prompt: 'Read the first half of the manuscript chapters (by word count). Track your engagement, emotions, clarity, pull quotes, drift points, and running questions for each chapter. Write your chapter-by-chapter tracker to source/.scratch/ghostlight-read-1.md.' },
    { label: 'Read second half', prompt: 'Read the second half of the manuscript chapters (by word count). Read source/.scratch/ghostlight-read-1.md first to recall your experience from the first batch. Continue tracking for each chapter. Write your tracker to source/.scratch/ghostlight-read-2.md.' },
    { label: 'Synthesize report', prompt: 'Synthesize the final Reader Report. Read source/.scratch/ghostlight-read-1.md and source/.scratch/ghostlight-read-2.md. Combine into the complete reader report with engagement map, emotional arc, running questions, prediction log, strongest/weakest moments, and overall verdict. Write to source/reader-report.md.' },
  ],
  Lumen: [
    { label: 'Full assessment', prompt: 'Run the full developmental assessment. Read the entire manuscript, apply all seven lenses, and produce the complete report with pacing map, scene necessity audit, and revision roadmap. Write it to source/dev-report.md.' },
    { label: 'Pacing & scenes', prompt: 'Focus on Lens 4 (Pacing & Momentum) and Lens 5 (Scene Necessity). Read the manuscript, produce the pacing map and scene audit table, and flag any sagging sections or underperforming scenes.' },
    { label: 'Character arcs', prompt: 'Focus on Lens 2 (Protagonist Arc) and Lens 3 (Supporting Cast). Map the protagonist\'s internal trajectory and assess every significant supporting character\'s function. Flag arc stalls, unearned transformations, and redundant characters.' },
    // ── Granular passes (manual fallback for multi-call orchestration) ──
    // Step 1: Read the manuscript in batches, building structural tracking notes
    { label: 'Read first half', prompt: 'Read the first half of the manuscript chapters (by word count) as a developmental editor. For each chapter, track: premise signals, protagonist arc beats, supporting cast function, pacing (tempo/tension), scene purpose, prose/craft notes, thematic markers, and key quotes. Write your structural tracking notes to source/.scratch/lumen-read-1.md.' },
    { label: 'Read second half', prompt: 'Read the second half of the manuscript chapters (by word count) as a developmental editor. First read source/.scratch/lumen-read-1.md to carry forward your observations. Continue tracking for each chapter: premise signals, protagonist arc beats, supporting cast, pacing, scene purpose, prose/craft, thematic markers, and key quotes. Write to source/.scratch/lumen-read-2.md.' },
    // Step 2: Analyze tracking notes through lenses (do NOT re-read chapters)
    { label: 'Lenses 1–3: Structure', prompt: 'Run Lenses 1–3 only. Do NOT read manuscript chapters — read ONLY the tracking note files in source/.scratch/ that start with lumen-read-. Analyze Premise & Promise, Protagonist Arc, and Supporting Cast from your structural notes. Write your analysis to source/.scratch/lumen-lenses-1-3.md. Do not produce the final dev report.' },
    { label: 'Lenses 4–5: Pacing', prompt: 'Run Lenses 4–5 only. Do NOT read manuscript chapters — read ONLY the tracking note files in source/.scratch/ that start with lumen-read-, plus source/.scratch/lumen-lenses-1-3.md for context. Produce the pacing map and scene necessity audit from your structural notes. Write to source/.scratch/lumen-lenses-4-5.md. Do not produce the final dev report.' },
    { label: 'Lenses 6–7: Craft', prompt: 'Run Lenses 6–7 only. Do NOT read manuscript chapters — read ONLY the tracking note files in source/.scratch/ that start with lumen-read-, plus source/.scratch/lumen-lenses-1-3.md and source/.scratch/lumen-lenses-4-5.md for context. Analyze Prose & Craft and Thematic Integration from your structural notes. Write to source/.scratch/lumen-lenses-6-7.md. Do not produce the final dev report.' },
    { label: 'Synthesize report', prompt: 'Synthesize the final Developmental Assessment. Read source/.scratch/lumen-lenses-1-3.md, source/.scratch/lumen-lenses-4-5.md, and source/.scratch/lumen-lenses-6-7.md. Do NOT read manuscript chapters. Produce the complete dev report with all 7 lenses, pacing map, scene audit table, and revision roadmap. Write to source/dev-report.md.' },
  ],
  Sable: [
    { label: 'Copy edit', prompt: 'Copy edit the full manuscript. Read every chapter in order, audit for grammar, consistency, and mechanical issues, then produce the audit report and write it to source/audit-report.md. Build or update the style sheet at source/style-sheet.md.' },
    { label: 'Build style sheet', prompt: 'Read the manuscript and build a style sheet — catalog all character name spellings, place names, hyphenation choices, number formatting, recurring constructions, and any inconsistencies. Write it to source/style-sheet.md.' },
    // ── Granular passes (manual fallback for sip-and-track orchestration) ──
    { label: 'Read first half', prompt: 'Read the first half of the manuscript chapters (by word count) as a copy editor. For each chapter, track: style sheet items (names, spellings, capitalization, hyphenation), continuity flags (character details, timeline, geography), grammar/punctuation issues, repetition/echo words, and formatting issues. Write your chapter-by-chapter tracker to source/.scratch/sable-read-1.md.' },
    { label: 'Read second half', prompt: 'Read the second half of the manuscript chapters (by word count). Read source/.scratch/sable-read-1.md first to recall your observations from the first batch. Continue tracking for each chapter. Write your tracker to source/.scratch/sable-read-2.md.' },
    { label: 'Analysis 1: Style & Continuity', prompt: 'Run Analysis 1: Style Sheet & Continuity. Do NOT read manuscript chapters — read ONLY the tracking note files in source/.scratch/ that start with sable-read-. Build the style sheet at source/style-sheet.md. Consolidate all continuity flags. Write findings to source/.scratch/sable-analysis-1.md.' },
    { label: 'Analysis 2: Grammar & Repetition', prompt: 'Run Analysis 2: Grammar & Repetition. Do NOT read manuscript chapters — read ONLY the tracking note files in source/.scratch/ that start with sable-read-. Consolidate grammar issues and repetition patterns. Produce crutch word frequency counts. Write findings to source/.scratch/sable-analysis-2.md.' },
    { label: 'Analysis 3: Formatting', prompt: 'Run Analysis 3: Formatting & Production. Do NOT read manuscript chapters — read ONLY the tracking note files in source/.scratch/ that start with sable-read-. Consolidate all formatting issues. Write findings to source/.scratch/sable-analysis-3.md.' },
    { label: 'Synthesize report', prompt: 'Synthesize the final Copy Edit Audit Report. Read source/.scratch/sable-analysis-1.md, source/.scratch/sable-analysis-2.md, and source/.scratch/sable-analysis-3.md. Do NOT read manuscript chapters. Produce the complete audit report with summary, findings by chapter, global findings, crutch word table, and queries for author. Write to source/audit-report.md. Update source/style-sheet.md if needed.' },
  ],
  Forge: [
    { label: 'Create revision plan', prompt: 'Read source/reader-report.md and source/dev-report.md. Synthesize both into a prioritized revision plan with phased tasks and session prompts for Verity. Write the task list to source/project-tasks.md and the session prompts to source/revision-prompts.md.' },
    { label: 'Plan copy fixes', prompt: 'Read source/audit-report.md. Create a fix plan with session prompts for Verity to implement the mechanical fixes. Write tasks to source/project-tasks.md and session prompts to source/revision-prompts.md.' },
    { label: 'Plan from my feedback', prompt: 'I have specific revisions I want made. Here\'s what I need changed:\n\n' },
  ],
  Quill: [
    { label: 'Prepare for publication', prompt: 'Audit the build outputs in dist/. Generate publication metadata — title, subtitle, description, keywords, categories, and back-cover copy. Flag any remaining issues. Write metadata to source/metadata.md.' },
    { label: 'Generate metadata', prompt: 'Read the manuscript and pitch. Generate publication metadata — title, subtitle, description, keywords, BISAC categories, comp titles, and back-cover copy. Write it to source/metadata.md.' },
    { label: 'Query Letter (Traditional)', prompt: `Write a professional query letter for traditional publishing submission.

A query letter is approximately 250-300 words and has three parts:
1. Hook + premise (one compelling paragraph that introduces protagonist, inciting incident, and stakes)
2. Plot summary (one paragraph: setup, conflict, midpoint, climax hint — no spoilers on resolution)
3. Brief bio + comp titles (your relevant credentials and 2-3 recent comparable titles)

Read the pitch, story bible, and voice profile for context. Write the letter in first person as the author. Output to source/query-letter.md.` },
    { label: 'Synopsis (Traditional)', prompt: `Write a full-plot synopsis for traditional publishing.

A synopsis is 1-2 pages (400-800 words). Unlike a query letter, it does NOT withhold the ending — agents need to know the full arc.

Include:
- Protagonist introduction and core want/need
- Inciting incident
- Key turning points and midpoint
- Climax and resolution
- Protagonist's arc and change

Read the full manuscript and scene outline. Write in present tense, third person. Output to source/synopsis.md.` },
    { label: 'Analyze for queries', prompt: 'Read the manuscript, pitch, story bible, and metadata. Analyze the book\'s market position — genre, comp titles, themes, word count, and target audience. Identify the types of literary agents, publishers, or platforms that would be the best fit for this book. Write your analysis to source/query-analysis.md.' },
    { label: 'Find agents for this book', prompt: 'Read source/query-analysis.md if it exists, plus the pitch and story bible. Based on the book\'s genre, themes, and comp titles, identify 5-10 literary agents or publishers who represent or publish similar work. For each, note their name, agency/publisher, what they\'re looking for (based on MSWL or known preferences), and why this book is a fit. Write the list to source/query-research.md.' },
  ],
};

// === Story Planning ("Plan the story") ===
// A Spark session that re-plans a book already in progress. Not tied to a
// pipeline phase, so it never marks anything done or undone.

/** Where agreed big-picture direction is saved. Verity reads it before drafting. */
export const STORY_PLAN_FILE = 'source/story-plan.md';

/** Purpose-specific instruction file appended to Spark's prompt for planning sessions. */
export const STORY_PLANNING_INSTRUCTIONS_FILE = 'STORY-PLANNING.md';

/**
 * Tool turns per planning message. Spark's registry default (5) is tuned for
 * pitching; planning may read a few chapters in full and then save a plan.
 */
export const STORY_PLANNING_MAX_TURNS = 12;

/**
 * Book files a planning session must never change. Enforced in code
 * (ProtectedFileGuard): if Spark writes to one of these anyway, the previous
 * content is put back. `about.json` and `pipeline-state.json` drive pipeline
 * detection, so they are protected too.
 */
export const STORY_PLANNING_PROTECTED_FILES: readonly string[] = [
  'source/pitch.md',
  'about.json',
  'pipeline-state.json',
];

/** Directories (book-relative, trailing slash) a planning session must never change. */
export const STORY_PLANNING_PROTECTED_DIRS: readonly string[] = ['chapters/'];

/** Upper bound for the "book so far" digest, whatever the model's window. */
/** Instructions for replies in a hot-take chat after the hot take: a discussion with Ghostlight. */
export const HOT_TAKE_DISCUSSION_FILE = 'HOT-TAKE-DISCUSSION.md';

/** What a hot-take discussion must leave as it is: it talks about the book, it doesn't change it. */
export const HOT_TAKE_PROTECTED_FILES: readonly string[] = ['about.json', 'pipeline-state.json'];
export const HOT_TAKE_PROTECTED_DIRS: readonly string[] = ['chapters/', 'source/'];

export const STORY_PLANNING_DIGEST_MAX_TOKENS = 80_000;

/** Never shrink the digest below this, even on a very small window. */
export const STORY_PLANNING_DIGEST_MIN_TOKENS = 1_500;

/**
 * Context window to assume for a non-Claude provider that did not report one.
 * Deliberately small: overfilling a local model's n_ctx fails the request,
 * while a smaller digest only means more excerpts.
 */
export const STORY_PLANNING_UNKNOWN_WINDOW_TOKENS = 32_768;

/**
 * Read guidance for Spark in a planning session. Replaces Spark's pitch-time
 * guidance, which tells it to skip chapters/.
 */
export const STORY_PLANNING_READ_GUIDANCE: ReadGuidance = {
  alwaysRead: ['author-profile.md'],
  readIfRelevant: ['chapters/', 'series-bible.md', 'source/reader-report.md', 'source/dev-report.md'],
  neverRead: [],
};

/** Quick actions offered in a planning session instead of Spark's pitch actions. */
export const STORY_PLANNING_QUICK_ACTIONS: QuickAction[] = [
  {
    label: "I'm stuck on the middle",
    prompt: "I'm stuck on the middle of this book. Look at where the story actually is and help me work out what the middle needs to do. Ask me questions before you suggest anything.",
  },
  {
    label: 'Where should the midpoint land?',
    prompt: 'Where should the midpoint turn land, given what I have written so far? Tell me what it should change for the main character, and give me two or three options.',
  },
  {
    label: 'Threads to pay off or cut',
    prompt: 'Which story threads have I set up so far? For each one, tell me whether to pay it off, grow it, or cut it, and why.',
  },
  {
    label: 'Show me 2–3 directions',
    prompt: 'Give me two or three different directions the rest of the book could take from here, with the trade-offs of each. Do not pick one for me yet.',
  },
];

// Token estimation: ~4 chars per token for English
export const CHARS_PER_TOKEN = 4;

/** Appended to a reply the writer stopped partway (the agent sees it next turn). */
export const STOPPED_MARKER = '*[Stopped by the writer]*';

/** Saved as the reply when the writer stopped a turn before any text arrived. */
export const STOPPED_BEFORE_REPLY = '*[Stopped by the writer before a reply arrived.]*';

/** Appended to a reply an error cut off partway (the agent sees it next turn). */
export const INTERRUPTED_MARKER = '*[Interrupted by an error \u2014 this reply is incomplete]*';

/** Saved when an error ended a turn after the agent had thought but before any reply text. */
export const INTERRUPTED_BEFORE_REPLY = '*[Interrupted by an error before a reply arrived.]*';
// Opus context window (used for budget fraction calculations)
export const MAX_CONTEXT_TOKENS = 200_000;
/**
 * Hard ceiling for any single CLI call's context window.
 * Applies across all providers (Claude CLI, Ollama, llama-server).
 * Keeps each call well within the 128K context limit of most models
 * and prevents runaway context accumulation in multi-turn agent loops.
 */
export const MAX_CALL_CONTEXT_TOKENS = 250_000;
// Reserve for response + system prompt overhead
export const CONTEXT_RESERVE_TOKENS = 14_000;

// === Model Pricing (USD per 1M tokens at API rates — used for cost estimation) ===

export type ModelPricing = {
  inputPer1M: number;
  outputPer1M: number;
};

// Keyed by the Claude CLI aliases; prices are those of the newest model each
// alias meant at the time of writing (Opus 5.5, Sonnet 5.5, Haiku 5.5, Fable 5.2).
// The first entry is used as the general estimate (see StatisticsService).
export const MODEL_PRICING: Record<string, ModelPricing> = {
  opus: { inputPer1M: 4, outputPer1M: 20 },
  sonnet: { inputPer1M: 2, outputPer1M: 10 },
  haiku: { inputPer1M: 0.1, outputPer1M: 0.5 },
  fable: { inputPer1M: 8, outputPer1M: 40 },
};

// === Dynamic Turn Budget ===

/**
 * Turn budget thresholds — expressed as fractions of the total context window.
 * The compactor uses the *remaining* token budget (after system prompt, thinking,
 * and response reserve are subtracted) to decide how many turns to keep.
 *
 * - GENEROUS: > 40% of window is free → keep all turns (strip old thinking)
 * - MODERATE: 20–40% free → keep last 6–8 turns, prepend a summary note
 * - TIGHT:    10–20% free → keep last 3–4 turns, prepend a summary note
 * - CRITICAL: < 10% free → keep only current turn + brief recap
 */
export const TURN_BUDGET_THRESHOLDS = {
  /** Above this fraction → keep all turns */
  generous: 0.40,
  /** Above this fraction → keep 6–8 recent turns */
  moderate: 0.20,
  /** Above this fraction → keep 3–4 recent turns */
  tight: 0.10,
  /** Below tight → emergency mode, 1 turn + recap */
} as const;

/**
 * How many recent turns to keep at each compaction level.
 * "turns" means individual messages (both user and assistant).
 */
export const TURN_KEEP_COUNTS = {
  /** Moderate budget — keep this many recent turns */
  moderate: 8,
  /** Tight budget — keep this many recent turns */
  tight: 4,
  /** Critical budget — keep only this many (the current exchange) */
  critical: 2,
} as const;

// Per-agent expected response sizes (tokens) — used for response buffer calculation
/**
 * Output caps above the app-wide setting, for agents whose replies run long:
 * a Forge revision plan can pass 25,000 characters, and at the default 8,192
 * tokens the call stopped partway through writing the plan file. Verity's
 * thinking (up to 10,000 tokens) and a whole chapter written in one call
 * (a 4,500-word chapter is about 6,000 tokens) share one cap; at 8,192 a long
 * think left too little room and the chapter was cut off.
 */
export const AGENT_MIN_OUTPUT_TOKENS: Partial<Record<AgentName, number>> = {
  Verity: 24576,
  Forge: 16384,
};

/** The output cap for an agent's call: the app-wide setting, raised where the agent needs more. */
export function outputTokensFor(agentName: AgentName, settingsMaxTokens: number): number {
  return Math.max(settingsMaxTokens, AGENT_MIN_OUTPUT_TOKENS[agentName] ?? 0);
}

export const AGENT_RESPONSE_BUFFER: Record<AgentName, number> = {
  Spark:      4000,
  Verity:     14000, // a whole chapter in one Write (see AGENT_MIN_OUTPUT_TOKENS)
  Ghostlight: 12000,
  Lumen:      12000,
  Sable:      10000,
  Forge:      16000, // room for a long plan (see AGENT_MIN_OUTPUT_TOKENS)
  Quill:      6000,
  Wrangler:   2000,
  Helper:     2000,
};

/** The model used for Ghostlight hot-take (single-call Claude CLI mode). Derived from BUILT_IN_PROVIDER_CONFIGS. */
export const HOT_TAKE_MODEL: string = CLAUDE_CLI_PRIMARY_MODEL;

// Canonical file manifest keys — maps internal keys to display paths.
// NOTE: paths are relative to the book root EXCEPT authorProfile which lives in
// {userDataDir}/author-profile.md.
export const FILE_MANIFEST_KEYS: { key: string; path: string }[] = [
  { key: 'voiceProfile',    path: 'source/voice-profile.md' },
  { key: 'sceneOutline',    path: 'source/scene-outline.md' },
  { key: 'storyBible',      path: 'source/story-bible.md' },
  { key: 'pitch',           path: 'source/pitch.md' },
  { key: 'authorProfile',   path: 'author-profile.md' },
  { key: 'seriesBible',     path: 'series-bible.md' },  // resolved to absolute path at runtime
  { key: 'readerReport',    path: 'source/reader-report.md' },
  { key: 'devReport',       path: 'source/dev-report.md' },
  { key: 'auditReport',     path: 'source/audit-report.md' },
  { key: 'revisionPrompts', path: 'source/revision-prompts.md' },
  { key: 'styleSheet',      path: 'source/style-sheet.md' },
  { key: 'projectTasks',    path: 'source/project-tasks.md' },
  { key: 'motifLedger',     path: 'source/motif-ledger.json' },
  { key: 'metadata',        path: 'source/metadata.md' },
];

// ── Verity Pipeline Constants ────────────────────────────────────────────────

/**
 * Maps pipeline phase IDs to the Verity sub-prompt filenames that should be
 * appended to VERITY-CORE.md during system prompt assembly.
 *
 * Phases not listed here get core only (e.g., voice-setup and author-profile
 * are handled by their own purpose-specific instructions, not phase files).
 */
export const VERITY_PHASE_FILES: Partial<Record<PipelinePhaseId, string>> = {
  'scaffold':        'VERITY-SCAFFOLD.md',
  'first-draft':     'VERITY-DRAFT.md',
  'revision':        'VERITY-REVISION.md',
  'mechanical-fixes': 'VERITY-MECHANICAL.md',
};

/**
 * The auditor agent filename. Loaded separately — not a Verity sub-prompt.
 * Run on Sonnet for cost efficiency.
 */
export const VERITY_LEDGER_FILE = 'VERITY-LEDGER.md';

export const VERITY_AUDIT_AGENT_FILE = 'VERITY-AUDIT.md';

/** Model used for the audit pass — the secondary Claude CLI model (faster/cheaper). Derived from BUILT_IN_PROVIDER_CONFIGS. */
export const VERITY_AUDIT_MODEL: string = CLAUDE_CLI_SECONDARY_MODEL;

/**
 * The style check's output cap. Thinking and the JSON report share it: a local
 * model thinking through a 4,000-word chapter used ~3,900 tokens, and at 4,096
 * the report never came out.
 */
export const VERITY_AUDIT_MAX_TOKENS = 16384;

/** Thinking for the style check — enough to work through a chapter, leaving room for the report. */
export const VERITY_AUDIT_THINKING_BUDGET = 8000;

/**
 * Thinking past this many characters (about 1.5× the budget) means the check
 * has run away — a server that ignores the budget, or a model stuck in a loop.
 * The app stops it and asks again with thinking off.
 */
export const VERITY_AUDIT_THINKING_CHAR_CAP = Math.round(VERITY_AUDIT_THINKING_BUDGET * 4 * 1.5);

/**
 * Severity threshold at which the fix pass is triggered automatically.
 * 'minor' = skip fix pass. 'moderate' or 'heavy' = run fix pass.
 */
export const VERITY_AUDIT_FIX_THRESHOLD: AuditSeverity = 'moderate';

/**
 * During auto-draft, run a motif/phrase audit (via Lumen's
 * MOTIF-AUDIT.md agent file) every N chapters. This keeps the motif
 * ledger's flaggedPhrases section accurate without waiting for the
 * formal Lumen assessment phase.
 */
export const MOTIF_AUDIT_CADENCE = 3;

// === Multi-Call Orchestration Step Schemas ===
//
// Agents listed here have their pipeline work broken into multiple smaller
// CLI calls by MultiCallOrchestrator. Each step is a separate sendMessage
// call with a focused prompt and bounded context. Intermediate results go
// to source/.scratch/ and are cleaned up after synthesis.
//
// Agents NOT listed (Spark, Verity, Quill, etc.) run as a single call.

import type { MultiCallStep } from '@domain/types';

/** Scratch directory for intermediate multi-call outputs. */
export const MULTI_CALL_SCRATCH_DIR = 'source/.scratch';

/**
 * Target word count per read batch for dynamic steps.
 *
 * The orchestrator computes how many read batches are needed by dividing
 * the total manuscript word count by this target. For a 102K-word manuscript,
 * this yields ~6 batches of ~17K words each.
 *
 * Lower values = more batches = smaller context per call = slower but safer.
 * Higher values = fewer batches = larger context = faster but may stall.
 *
 * At 20K words/batch (~27K tokens of manuscript), each batch stays well
 * under the MAX_CALL_CONTEXT_TOKENS ceiling (125K) even after adding
 * system prompt, tool definitions, tool results, and assistant responses.
 */
export const MULTI_CALL_TARGET_WORDS_PER_BATCH = 20_000;

/**
 * Maximum number of retry attempts when a multi-call step fails.
 *
 * The most common failure mode is the model exhausting its maxTurns
 * limit before writing the expected scratch file. On retry, maxTurns
 * is bumped by MULTI_CALL_RETRY_EXTRA_TURNS to give the model more room.
 */
export const MULTI_CALL_MAX_RETRIES = 2;

/**
 * Extra turns granted to each retry attempt.
 *
 * Added cumulatively: attempt 1 gets +5, attempt 2 gets +10, etc.
 */
export const MULTI_CALL_RETRY_EXTRA_TURNS = 5;

/**
 * Maximum number of automatic re-spawn attempts when the Codex CLI exits
 * after exhausting its internal model-stream retries without producing any
 * output. Only fully-empty failures are retried — if any assistant text
 * streamed or any file was touched, the run is NOT retried (avoids
 * duplicate writes into the book workspace).
 */
export const CODEX_STREAM_RETRY_MAX = 2;

/**
 * Base delay before a Codex stream retry. Attempt N waits N × this value
 * (linear backoff: 2s, then 4s).
 */
export const CODEX_STREAM_RETRY_DELAY_MS = 2000;

/**
 * Sable (Copy Edit) — sip-and-track pattern (same as Lumen/Ghostlight).
 *
 * 1. Dynamic read batches (~25K words each) scan chapters and track ALL
 *    copy-edit categories per chapter: style, continuity, grammar,
 *    repetition, and formatting observations.
 * 2. Three analysis passes work ONLY from tracking notes (never re-read chapters):
 *    - Style Sheet & Consistency + Continuity
 *    - Grammar & Mechanics + Repetition
 *    - Formatting & Production
 * 3. Synthesis step combines all analysis files into the final audit report.
 *
 * The read batches have `dynamic: true` — the orchestrator expands them
 * based on actual manuscript word count (e.g. 102K words → 4 read batches).
 */
export const SABLE_MULTI_CALL_STEPS: MultiCallStep[] = [
  // ── Dynamic read batches (expanded at runtime by word count) ──
  // Template: 2 read steps that get expanded to N batches.
  // The orchestrator uses the first dynamic step as the template.
  {
    id: 'sable-read-1',
    label: 'Read First Half',
    promptTemplate: `Read the following manuscript chapters as a copy editor, building detailed tracking notes.

{{CHAPTER_LIST}}

**Instructions:**
1. Use the **Read** tool on each chapter file listed above, one at a time, in order.
2. After reading ALL chapters in this batch, use the **Write** tool to create the tracker file.

For each chapter, track these copy-edit observations in concise bullet form:
- **Style sheet items**: Character name spellings, place names, hyphenation choices, capitalization patterns, number formatting, recurring constructions. Note the first occurrence of each.
- **Continuity flags**: Character details (eye color, age, clothing), timeline markers, geography, object tracking. Flag any contradictions or impossibilities.
- **Grammar & mechanics**: Incorrect grammar, punctuation errors, syntax problems, dialogue punctuation issues. Note the specific sentence or phrase.
- **Repetition & word-level**: Echo words (same word repeated within a paragraph/page), crutch words, unintentional repetition patterns, malapropisms.
- **Formatting issues**: Chapter heading format, scene break style, stray placeholder text, double spaces, inconsistent dash types, quote style mismatches, markup artifacts.
- **Voice profile notes**: Any intentional style choices to preserve (dialect, sentence fragments, unconventional punctuation). These are NOT errors.

**IMPORTANT: You MUST use the Write tool to create \`source/.scratch/sable-read-1.md\` before finishing.** Do not end without writing the file.

Do NOT read any reference docs (story-bible, voice-profile, etc.) — focus only on the chapters listed above.
Do NOT write any analysis, audit report, or style sheet yet — this is a reading pass only.`,
    scratchFile: 'source/.scratch/sable-read-1.md',
    maxTurns: 15,
    isSynthesis: false,
    dynamic: true,
    lightweightPrompt: true,
  },
  {
    id: 'sable-read-2',
    label: 'Read Second Half',
    promptTemplate: `Continue reading manuscript chapters as a copy editor, building detailed tracking notes.

{{CHAPTER_LIST}}

**Instructions:**
1. Use the **Read** tool on \`source/.scratch/sable-read-1.md\` to recall your observations from the previous batch.
2. Use the **Read** tool on each chapter file listed above, one at a time, in order.
3. After reading ALL chapters in this batch, use the **Write** tool to create the tracker file.

For each chapter, track these copy-edit observations in concise bullet form:
- **Style sheet items**: Character name spellings, place names, hyphenation choices, capitalization patterns, number formatting, recurring constructions. Note first occurrences AND deviations from patterns established in earlier batches.
- **Continuity flags**: Character details, timeline markers, geography, object tracking. Flag contradictions with earlier chapters.
- **Grammar & mechanics**: Incorrect grammar, punctuation errors, syntax problems, dialogue punctuation issues.
- **Repetition & word-level**: Echo words, crutch words, unintentional repetition patterns, malapropisms.
- **Formatting issues**: Chapter heading format, scene break style, stray placeholder text, double spaces, dash types, quote styles, markup artifacts.
- **Voice profile notes**: Intentional style choices to preserve.

**IMPORTANT: You MUST use the Write tool to create \`source/.scratch/sable-read-2.md\` before finishing.** Do not end without writing the file.

Do NOT read any reference docs or other files — focus only on the chapters listed above and the prior batch tracker.
Do NOT write any analysis, audit report, or style sheet yet — this is a reading pass only.`,
    scratchFile: 'source/.scratch/sable-read-2.md',
    maxTurns: 15,
    isSynthesis: false,
    dynamic: true,
    lightweightPrompt: true,
  },
  // ── Analysis passes (work from tracking notes, NOT raw chapters) ──
  // Three analysis groups that consolidate the 5 audit categories.
  {
    id: 'sable-analysis-1',
    label: 'Style Sheet & Continuity',
    promptTemplate: `Run Copy Edit Analysis 1: Style Sheet Construction + Continuity Audit.

**IMPORTANT**: Do NOT read any manuscript chapters. Do NOT use the Read tool on any chapters/ files. Your tracking notes already contain everything you need.

Read ONLY these tracking note files (use the Read tool on each one):
{{READ_TRACKER_FILES}}

These contain your chapter-by-chapter copy-edit observations from the reading passes.

After reading all tracking files, perform two analyses:

**Style Sheet Construction:**
- Compile all style sheet items from your tracking notes into a comprehensive style sheet
- Catalog: character name spellings (all variants seen), place names, hyphenation choices, capitalization patterns, number formatting conventions, recurring constructions
- Flag every deviation from the dominant pattern (e.g. "grey" 47× vs "gray" 3×)
- Build or update the style sheet at source/style-sheet.md

**Continuity & Facts Audit:**
- Cross-reference all continuity flags from your tracking notes
- Track character details across chapters (physical descriptions, ages, relationships)
- Verify timeline consistency, geography, object continuity
- Flag contradictions and impossibilities with chapter references

Write your combined analysis to source/.scratch/sable-analysis-1.md in audit report format (findings by chapter + global findings).

Do NOT produce the final audit report yet — this is analysis pass 1 of 3.`,
    scratchFile: 'source/.scratch/sable-analysis-1.md',
    maxTurns: 10,
    isSynthesis: false,
  },
  {
    id: 'sable-analysis-2',
    label: 'Grammar & Repetition',
    promptTemplate: `Run Copy Edit Analysis 2: Grammar & Mechanics + Repetition Audit.

**IMPORTANT**: Do NOT read any manuscript chapters. Do NOT use the Read tool on any chapters/ files. Your tracking notes already contain everything you need.

Read ONLY these tracking note files (use the Read tool on each one):
{{READ_TRACKER_FILES}}

Focus on the **Grammar & mechanics** and **Repetition & word-level** fields in each chapter's tracking notes. Also reference the **Voice profile notes** to avoid flagging intentional style choices.

After reading all tracking files, perform two analyses:

**Grammar & Mechanics Audit:**
- Consolidate all grammar/punctuation/syntax issues from your tracking notes
- Give dialogue punctuation its own section (common source of errors)
- Cross-reference voice profile notes — do NOT flag intentional choices as errors
- Categorize by severity: error (must fix), query (needs author decision), note (minor)

**Repetition & Word-Level Audit:**
- Compile all echo words, crutch words, and repetition patterns from your notes
- Produce frequency counts for crutch words across the full manuscript
- Flag malapropisms and word confusions
- Distinguish between unintentional repetition and deliberate stylistic echoes

Write your combined analysis to source/.scratch/sable-analysis-2.md in audit report format.

Do NOT produce the final audit report yet — this is analysis pass 2 of 3.`,
    scratchFile: 'source/.scratch/sable-analysis-2.md',
    maxTurns: 10,
    isSynthesis: false,
  },
  {
    id: 'sable-analysis-3',
    label: 'Formatting & Production',
    promptTemplate: `Run Copy Edit Analysis 3: Formatting & Production Audit.

**IMPORTANT**: Do NOT read any manuscript chapters. Do NOT use the Read tool on any chapters/ files. Your tracking notes already contain everything you need.

Read ONLY these tracking note files (use the Read tool on each one):
{{READ_TRACKER_FILES}}

Focus on the **Formatting issues** fields in each chapter's tracking notes.

After reading all tracking files, analyze:

**Formatting & Production Audit:**
- Verify chapter heading format consistency across all chapters
- Check scene break style consistency
- Flag stray placeholder text, TODO markers, or author notes left in prose
- Audit part.txt dividers if applicable
- Flag formatting issues: double spaces, inconsistent dash types (em vs en vs hyphen), curly vs straight quotes, markup artifacts, orphaned whitespace
- Check for consistent use of italics, bold, or other markup

Write your analysis to source/.scratch/sable-analysis-3.md in audit report format.

Do NOT produce the final audit report yet — this is analysis pass 3 of 3.`,
    scratchFile: 'source/.scratch/sable-analysis-3.md',
    maxTurns: 10,
    isSynthesis: false,
  },
  // ── Synthesis (reads all analysis files, writes final report) ──
  {
    id: 'sable-synthesis',
    label: 'Synthesize Audit Report',
    lightweightPrompt: true,
    promptTemplate: `Synthesize the final Copy Edit Audit Report.

**CRITICAL RULES — read carefully before doing anything:**
1. You have EXACTLY 3 files to read. Do NOT read anything else — no chapters, no batch trackers, no other files.
2. After reading all 3 files, write the report IMMEDIATELY. Do not re-read files.
3. If you are tempted to read a file not listed below, STOP and write the report instead.

Read these 3 files (use the Read tool on each):
- source/.scratch/sable-analysis-1.md (Style Sheet & Continuity)
- source/.scratch/sable-analysis-2.md (Grammar & Repetition)
- source/.scratch/sable-analysis-3.md (Formatting & Production)

Then IMMEDIATELY write the final report to source/audit-report.md with:
- Summary with total counts by severity (error / query / note)
- Findings by chapter (merged from all analysis passes)
- Global findings (patterns that span the whole manuscript)
- Crutch word frequency table
- Queries for author

Also update source/style-sheet.md if the analysis-1 pass built or modified it.`,
    scratchFile: null,
    outputFile: 'source/audit-report.md',
    maxTurns: 30,
    isSynthesis: true,
  },
];

/**
 * Lumen (Developmental Editor) — 7 steps: N read batches + 3 lens analyses + synthesis.
 *
 * Uses the same sip-and-track pattern as Ghostlight:
 *   1. Dynamic read batches (~25K words each) produce structural tracking notes
 *   2. Three lens-group steps analyze the tracking notes (never re-read chapters)
 *   3. Synthesis step combines all analyses into the final dev report
 *
 * The read batches have `dynamic: true` — the orchestrator expands them
 * based on actual manuscript word count (e.g. 102K words → 4 read batches).
 */
export const LUMEN_MULTI_CALL_STEPS: MultiCallStep[] = [
  // ── Dynamic read batches (expanded at runtime by word count) ──
  // Template: 2 read steps that get expanded to N batches.
  // The orchestrator uses the first dynamic step as the template.
  {
    id: 'lumen-read-1',
    label: 'Read First Half',
    promptTemplate: `Read the following manuscript chapters as a developmental editor, building structural tracking notes.

{{CHAPTER_LIST}}

**Instructions:**
1. Use the **Read** tool on each chapter file listed above, one at a time, in order.
2. After reading ALL chapters in this batch, use the **Write** tool to create the tracker file.

These notes are for you, not the author: be blunt. Measure against the best published books in this genre, not against other drafts.

For each chapter, track these structural elements in concise bullet form:
- **Premise signals**: What is promised/delivered? Genre contract beats.
- **Protagonist arc beats**: Want/need, internal state, turning points, growth/regression moments.
- **Supporting cast function**: Each named character's role (foil, catalyst, mirror, etc.), arc beats.
- **Pacing**: Scene tempo (fast/medium/slow), tension level (1–5: 3 = steady; 5 is rare, kept for the book's real peaks), momentum direction.
- **Weakest element**: The scene, beat or choice holding this chapter back most, and why. Every chapter has one — name it.
- **Scene purpose**: What each scene accomplishes. Flag scenes doing < 2 jobs.
- **Prose & craft notes**: Voice consistency, POV discipline, dialogue authenticity, standout passages.
- **Thematic markers**: Motifs, symbols, thematic statements — organic or forced?
- **Key quotes**: 1–2 pull quotes per chapter that exemplify strengths or weaknesses.

**IMPORTANT: You MUST use the Write tool to create \`source/.scratch/lumen-read-1.md\` before finishing.** Do not end without writing the file.

Do NOT read any reference docs (pitch, story-bible, etc.) — focus only on the chapters listed above.
Do NOT write any analysis or dev report yet — this is a reading pass only.`,
    scratchFile: 'source/.scratch/lumen-read-1.md',
    maxTurns: 15,
    isSynthesis: false,
    dynamic: true,
    thinkingBudgetOverride: 0,
    lightweightPrompt: true,
  },
  {
    id: 'lumen-read-2',
    label: 'Read Second Half',
    promptTemplate: `Continue reading manuscript chapters as a developmental editor, building structural tracking notes.

{{CHAPTER_LIST}}

**Instructions:**
1. Use the **Read** tool on \`source/.scratch/lumen-read-1.md\` to recall your structural notes from the previous batch.
2. Use the **Read** tool on each chapter file listed above, one at a time, in order.
3. After reading ALL chapters in this batch, use the **Write** tool to create the tracker file.

These notes are for you, not the author: be blunt. Measure against the best published books in this genre, not against other drafts.

For each chapter, track in concise bullet form:
- **Premise signals**: What is promised/delivered? Genre contract beats.
- **Protagonist arc beats**: Want/need, internal state, turning points, growth/regression moments.
- **Supporting cast function**: Each named character's role, arc beats.
- **Pacing**: Scene tempo (fast/medium/slow), tension level (1–5: 3 = steady; 5 is rare, kept for the book's real peaks), momentum direction.
- **Weakest element**: The scene, beat or choice holding this chapter back most, and why. Every chapter has one — name it.
- **Scene purpose**: What each scene accomplishes. Flag scenes doing < 2 jobs.
- **Prose & craft notes**: Voice consistency, POV discipline, dialogue authenticity, standout passages.
- **Thematic markers**: Motifs, symbols, thematic statements — organic or forced?
- **Key quotes**: 1–2 pull quotes per chapter that exemplify strengths or weaknesses.

**IMPORTANT: You MUST use the Write tool to create \`source/.scratch/lumen-read-2.md\` before finishing.** Do not end without writing the file.

Do NOT read any reference docs or other files — focus only on the chapters listed above and the prior batch tracker.
Do NOT write any analysis or dev report yet — this is a reading pass only.`,
    scratchFile: 'source/.scratch/lumen-read-2.md',
    maxTurns: 15,
    isSynthesis: false,
    dynamic: true,
    thinkingBudgetOverride: 0,
    lightweightPrompt: true,
  },
  // ── Lens analysis steps (work from tracking notes, NOT raw chapters) ──
  // These three lens groups are INDEPENDENT — they all read from tracking notes
  // and don't depend on each other. They run sequentially.
  {
    id: 'lumen-lenses-1-3',
    label: 'Lenses 1–3: Premise, Protagonist & Cast',
    promptTemplate: `Run Lenses 1–3 of the developmental assessment.

**IMPORTANT**: Do NOT read any manuscript chapters. Do NOT use the Read tool on any chapters/ files. Your structural tracking notes already contain everything you need.

Read ONLY these tracking note files (use the Read tool on each one):
{{READ_TRACKER_FILES}}

These contain your chapter-by-chapter structural observations from the reading passes.

After reading all tracking files, analyze:
- **Lens 1: Premise & Promise** — What does the manuscript promise (genre, hook, central question)? Does it deliver? Where does the contract strengthen or weaken?
- **Lens 2: Protagonist Arc** — Map the protagonist's internal trajectory from your tracked arc beats. Is the change earned? Where are the turning points? Any stalls or jumps?
- **Lens 3: Supporting Cast** — Using your tracked cast observations, does every significant character justify their page time? Who serves as foil, catalyst, mirror? Any redundant or underused characters?

Write your analysis to source/.scratch/lumen-lenses-1-3.md using the assessment framework from your system instructions.

For each lens, start with what isn't working, with chapter evidence, then what is. A draft where every lens finds nothing wrong is almost never true — measure against the best published books in this genre. State problems as what the text does now ("the scene stalls", "the turn is unmotivated"), not as risks ("may", "could", "risks feeling").

Do NOT produce the final dev report yet — this is lens group 1 of 3.`,
    scratchFile: 'source/.scratch/lumen-lenses-1-3.md',
    maxTurns: 10,
    isSynthesis: false,
  },
  {
    id: 'lumen-lenses-4-5',
    label: 'Lenses 4–5: Pacing & Scenes',
    promptTemplate: `Run Lenses 4–5 of the developmental assessment.

**IMPORTANT**: Do NOT read any manuscript chapters. Do NOT use the Read tool on any chapters/ files. Your structural tracking notes already contain everything you need.

Read ONLY these tracking note files (use the Read tool on each one):
{{READ_TRACKER_FILES}}

Focus on the **Pacing** and **Scene purpose** fields in each chapter's tracking notes.

After reading all tracking files, analyze:
- **Lens 4: Pacing & Momentum** — Using your tracked pacing data (tempo, tension levels, momentum), produce a **pacing map** (table: chapter | tempo | tension | momentum | notes). Flag sags, rushes, and structural dead zones.
- **Lens 5: Scene Necessity** — Using your tracked scene purposes, produce a **scene audit table** (chapter | scene | jobs performed | verdict). Flag underperformers (scenes doing < 2 jobs) and dead weight.

Write your analysis (including the pacing map and scene audit table) to source/.scratch/lumen-lenses-4-5.md.

For each lens, start with what isn't working, with chapter evidence, then what is. A draft where every lens finds nothing wrong is almost never true — measure against the best published books in this genre. State problems as what the text does now ("the scene stalls", "the turn is unmotivated"), not as risks ("may", "could", "risks feeling").

Do NOT produce the final dev report yet — this is lens group 2 of 3.`,
    scratchFile: 'source/.scratch/lumen-lenses-4-5.md',
    maxTurns: 10,
    isSynthesis: false,
  },
  {
    id: 'lumen-lenses-6-7',
    label: 'Lenses 6–7: Craft & Theme',
    promptTemplate: `Run Lenses 6–7 of the developmental assessment.

**IMPORTANT**: Do NOT read any manuscript chapters. Do NOT use the Read tool on any chapters/ files. Your structural tracking notes already contain everything you need.

Read ONLY these tracking note files (use the Read tool on each one):
{{READ_TRACKER_FILES}}

Focus on the **Prose & craft notes** and **Thematic markers** fields in each chapter's tracking notes.

After reading all tracking files, analyze:
- **Lens 6: Prose & Craft** — Using your tracked prose/craft notes, assess voice consistency, POV discipline, dialogue authenticity, sensory detail quality. Quote specific examples from your tracking notes.
- **Lens 7: Thematic Integration** — Using your tracked thematic markers, does the theme emerge organically? Over-signaled or under-developed? How do motifs and symbols evolve across the narrative?

Write your analysis to source/.scratch/lumen-lenses-6-7.md.

For each lens, start with what isn't working, with chapter evidence, then what is. A draft where every lens finds nothing wrong is almost never true — measure against the best published books in this genre. State problems as what the text does now ("the scene stalls", "the turn is unmotivated"), not as risks ("may", "could", "risks feeling").

Do NOT produce the final dev report yet — this is lens group 3 of 3.`,
    scratchFile: 'source/.scratch/lumen-lenses-6-7.md',
    maxTurns: 10,
    isSynthesis: false,
  },
  // ── Synthesis (reads all lens analyses, writes final report) ──
  {
    id: 'lumen-synthesis',
    label: 'Synthesize Dev Report',
    lightweightPrompt: true,
    promptTemplate: `Synthesize the final Developmental Assessment Report.

**CRITICAL RULES — read carefully before doing anything:**
1. Read ONLY the files named in this message. Do NOT read anything else — no chapters, no batch trackers, no other files.
2. After reading them, write the report IMMEDIATELY. Do not re-read files.
3. If you are tempted to read a file not named here, STOP and write the report instead.

Read these 3 files (use the Read tool on each):
- source/.scratch/lumen-lenses-1-3.md (Premise, Protagonist Arc, Supporting Cast)
- source/.scratch/lumen-lenses-4-5.md (Pacing & Scene Necessity — includes pacing map and scene audit table)
- source/.scratch/lumen-lenses-6-7.md (Prose Craft & Thematic Integration)
{{PRIOR_REPORT}}
Then IMMEDIATELY write the final report to source/dev-report.md with these sections, in this order:
- Executive summary — the single biggest problem holding this manuscript back, the readiness level and why, then what's working that revision must protect
- Readiness, on the scale in your instructions. Calibrate honestly: an unrevised draft almost always needs major or targeted revision, and "needs polish only" means you have no structural notes at all.
- Top 3 priorities for revision, then top 3 strengths to protect (specific, with chapter evidence). Each priority names a problem in the text as it stands — what happens, where, and what it costs the reader — not a goal ("ensure", "maximize", "continue", "protect").
- All 7 lens sections (consolidated from the three analyses)
- Pacing map
- Scene necessity audit table
- Prioritized revision roadmap

Measure against the best published books in this genre, not against other drafts. Do not soften a priority to make it easier to hear, and do not dress a weakness up as a strength (a "deliberate slow burn" where nothing happens is still a stall). No superlatives ("masterclass", "perfectly", "seamless", "exquisite") — show a strength with evidence instead. State problems as what the text does now, not as risks ("may", "could", "there is a risk", "must ensure").`,
    scratchFile: null,
    outputFile: 'source/dev-report.md',
    maxTurns: 30,
    isSynthesis: true,
    priorReport: {
      file: 'source/dev-report-v1.md',
      instructions: `**This is an assessment after a revision.** Also read \`source/dev-report-v1.md\` — your assessment from before the revision. It is the one extra file you may read.
Put a **Revision Check** section right after the executive summary. For each priority and roadmap item in that earlier report, say **fixed**, **partly fixed** or **not fixed**, with one line of evidence from your notes. If your notes show no evidence of a fix, it is not fixed — a problem that is easier to justify now is still not fixed. Then name anything the revision made worse. Skip this section only if the earlier report raises no specific problems.`,
    },
  },
];

/**
 * Ghostlight (First Reader) — 3 steps: 2 chapter batches + synthesis.
 *
 * The chapter split is dynamic — determined at runtime by word count
 * targeting ~50K words per batch. The `dynamic` flag tells the orchestrator
 * to inject chapter paths into the promptTemplate at runtime.
 */
export const GHOSTLIGHT_MULTI_CALL_STEPS: MultiCallStep[] = [
  {
    id: 'ghostlight-read-1',
    label: 'Read First Half',
    promptTemplate: `Read the first batch of manuscript chapters (listed below) as a first reader.

{{CHAPTER_LIST}}

**Instructions:**
1. Use the **Read** tool on each chapter file listed above, one at a time, in order.
2. After reading each chapter, note your real-time reaction (see tracker fields below).
3. After reading ALL chapters in this batch, use the **Write** tool to create the tracker file.

Track your real-time experience for each chapter. These notes are private — be blunt. Read as a demanding reader of this genre who doesn't know the author, and write down what you actually felt, not what the book was going for. Most drafts have real problems; a first reader who finds none wasn't paying attention.
- Engagement level (1–5), with one line on why. 3 = fine but not compelled; 5 = you could not stop and never once wanted to skim — rare, and it has to be earned.
- Emotional beat ("nothing" is a valid answer)
- Weakest point — where your attention, belief or feeling dipped most in this chapter, and why. Quote it.
- Clarity issues
- Drift points
- Pull quote — the line that hit hardest
- Running questions

**IMPORTANT: You MUST use the Write tool to create \`source/.scratch/ghostlight-read-1.md\` before finishing.** Do not end without writing the file.

Do NOT write the reader report yet — this is batch 1 of 2.`,
    scratchFile: 'source/.scratch/ghostlight-read-1.md',
    maxTurns: 15,
    isSynthesis: false,
    dynamic: true,
    thinkingBudgetOverride: 0,
    lightweightPrompt: true,
  },
  {
    id: 'ghostlight-read-2',
    label: 'Read Second Half',
    promptTemplate: `Read the second batch of manuscript chapters (listed below) as a first reader, continuing from where you left off.

{{CHAPTER_LIST}}

**Instructions:**
1. Use the **Read** tool on \`source/.scratch/ghostlight-read-1.md\` to recall your experience from the first batch — carry forward your running questions and engagement trajectory.
2. Use the **Read** tool on each chapter file listed above, one at a time, in order.
3. After reading ALL chapters in this batch, use the **Write** tool to create the tracker file.

Continue tracking for each chapter. These notes are private — be blunt. Read as a demanding reader of this genre who doesn't know the author, and write down what you actually felt, not what the book was going for. Most drafts have real problems; a first reader who finds none wasn't paying attention.
- Engagement level (1–5), with one line on why. 3 = fine but not compelled; 5 = you could not stop and never once wanted to skim — rare, and it has to be earned.
- Emotional beat ("nothing" is a valid answer)
- Weakest point — where your attention, belief or feeling dipped most in this chapter, and why. Quote it.
- Clarity issues
- Drift points
- Pull quote — the line that hit hardest
- Running questions (noting which earlier questions got answered)

**IMPORTANT: You MUST use the Write tool to create \`source/.scratch/ghostlight-read-2.md\` before finishing.** Do not end without writing the file.

Do NOT write the reader report yet — this is batch 2 of 2.`,
    scratchFile: 'source/.scratch/ghostlight-read-2.md',
    maxTurns: 15,
    isSynthesis: false,
    dynamic: true,
    thinkingBudgetOverride: 0,
    lightweightPrompt: true,
  },
  {
    id: 'ghostlight-synthesis',
    label: 'Synthesize Reader Report',
    lightweightPrompt: true,
    promptTemplate: `Synthesize the final Reader Report from your reading experience.

**CRITICAL RULES — read carefully before doing anything:**
1. Read ONLY the files named in this message. Do NOT read anything else — no chapters, no manuscript files.
2. After reading them, write the report IMMEDIATELY. Do not re-read files.
3. If you are tempted to read a file not named here, STOP and write the report instead.

Read these {{BATCH_COUNT}} files (use the Read tool on each):
{{BATCH_TRACKER_FILES}}
{{PRIOR_REPORT}}
Then IMMEDIATELY write the final report to source/reader-report.md with:
- Chapter-by-chapter engagement map (merge all batches)
- Low points — at least three places the book lost you, told as your own reactions ("I skimmed…", "I stopped believing…"), each pinned to a chapter and quoted where you can. State each one plainly: no "slightly", "a little", "briefly" or "momentarily", and don't excuse it in the same breath ("it was beautiful, but…", "which fits the theme").
- High points — specific moments, quoted
- Emotional arc of the read
- Running questions resolved and unresolved
- Prediction log
- Overall reader verdict — would you recommend it, as it stands now, to a friend who reads this genre? Yes / yes with reservations / not yet — and why. A plain "yes" means you'd press it on that friend today the way you would the best published books in this genre; if your low points would bother them, it's "yes with reservations"

Measure against the best published books in this genre, not against other drafts. Don't round your reactions up, and don't hedge ("might", "could", "some readers may") — say what happened to you.`,
    scratchFile: null,
    outputFile: 'source/reader-report.md',
    maxTurns: 15,
    isSynthesis: true,
    priorReport: {
      file: 'source/reader-report-v1.md',
      instructions: `**This is a second read after a revision.** After the files above, also read \`source/reader-report-v1.md\` — your report from the read before the revision. It is the one extra file you may read. Your notes above are this read's reactions; don't let the old report change them.
Add a **Since the Last Read** section at the end. For each low point, confusion and unanswered question in the earlier report, say whether it bothered you this time — **gone**, **better** or **still there** — with one line from your notes. Judge only by what happened to you this time: if it still slowed you, confused you or left you cold, it is **still there**, even if you now see why the author did it. Don't call anything better unless your notes show what changed. Then name anything new that bothered you. Skip this section only if the earlier report raises no specific problems.`,
    },
  },
];

/**
 * Forge (Task Planner) — 2 steps: task list + session prompts.
 *
 * Forge reads diagnostic reports (dev-report, audit-report, reader-report)
 * and produces two output files. Splitting into two steps ensures each file
 * gets a dedicated call with verification — matching the same reliability
 * pattern as Sable, Lumen, and Ghostlight.
 *
 * Step 1: Read reports → write source/project-tasks.md
 * Step 2: Read task list → write source/revision-prompts.md
 */
export const FORGE_MULTI_CALL_STEPS: MultiCallStep[] = [
  {
    id: 'forge-task-list',
    label: 'Build Task List',
    promptTemplate: `Read the available diagnostic reports and produce the phased Revision Task List.

Read these files if they exist (use the Read tool):
- source/dev-report.md (Lumen's developmental assessment)
- source/audit-report.md (Sable's copy edit audit)
- source/reader-report.md (Ghostlight's reader report — for priority context)
- source/style-sheet.md (if present)

Also read for context:
- about.json
- source/voice-profile.md
- source/scene-outline.md
- source/story-bible.md

Enumerate all chapter directories under chapters/.

If source/project-tasks.md already exists, this is a second revision cycle — execute Report Archival (rename existing files to v1 archives) before proceeding.

Produce the complete phased task list following your system prompt instructions:
- Phase 0: Author Decisions (blockers)
- Phase 1–6: Structural → Chapter-Level → Continuity → Mechanical → Reference Docs → Line Polish
- Deduplicate findings across reports
- Number tasks sequentially across all phases

Write the task list to source/project-tasks.md.

Do NOT write session prompts yet — that is the next step. Do NOT append the session map yet.`,
    scratchFile: null,
    outputFile: 'source/project-tasks.md',
    maxTurns: 15,
    isSynthesis: false,
  },
  {
    id: 'forge-session-prompts',
    label: 'Write Session Prompts',
    promptTemplate: `Read the task list you produced and write the Session Map + Session Prompts.

Read these files (use the Read tool):
- source/project-tasks.md (the task list you just wrote)
- source/dev-report.md (to inline diagnostic excerpts into prompts)
- source/audit-report.md (to inline diagnostic excerpts into prompts)
- source/scene-outline.md (for chapter structure context)

Enumerate all chapter directories under chapters/ to resolve real chapter paths.

Then:
1. Build the Session Map table and APPEND it to source/project-tasks.md under a ## Session Map heading. Include dependency columns (Produces, Required By) if any inter-session contracts exist.
2. Append the Post-Revision Checklist to source/project-tasks.md under a ## Post-Revision Checklist heading.
3. Create the source/session-handoffs/ directory if any sessions have inter-session dependencies.
4. Write all session prompts to source/revision-prompts.md — fully resolved with real chapter paths, inlined diagnostic context, and session contracts (## Save Output / ## Prior Session Context where needed).

Every chapter reference must use real slugs from chapters/. Every diagnostic excerpt must be inlined — no "see file X" placeholders.`,
    scratchFile: null,
    outputFile: 'source/revision-prompts.md',
    maxTurns: 20,
    isSynthesis: true,
  },
];

/**
 * Registry mapping agents to their multi-call step schemas.
 * Agents not in this map run as a single call (existing behavior).
 */
export const AGENT_MULTI_CALL_STEPS: Partial<Record<CreativeAgentName, MultiCallStep[]>> = {
  Sable: SABLE_MULTI_CALL_STEPS,
  Lumen: LUMEN_MULTI_CALL_STEPS,
  Ghostlight: GHOSTLIGHT_MULTI_CALL_STEPS,
  Forge: FORGE_MULTI_CALL_STEPS,
};

