import type {
  IAuditService,
  IAgentService,
  IProviderRegistry,
  IDatabaseService,
  IFileSystemService,
  ISettingsService,
  IUsageService,
} from '@domain/interfaces';
import type { AuditResult, ProviderId, StreamEvent } from '@domain/types';
import { nanoid } from 'nanoid';
import {
  VERITY_AUDIT_AGENT_FILE,
  VERITY_AUDIT_MAX_TOKENS,
  VERITY_AUDIT_THINKING_BUDGET,
  VERITY_AUDIT_THINKING_CHAR_CAP,
  AGENT_REGISTRY,
  CLAUDE_CLI_PROVIDER_ID,
  MULTI_CALL_SCRATCH_DIR,
  MULTI_CALL_TARGET_WORDS_PER_BATCH,
} from '@domain/constants';
import { resolveThinkingBudget } from './thinkingBudget';
import { checkFailedNote, checkFailureReason, fixFailedNote, formatStyleCheck, styleCheckLabel } from '@domain/chapterCheck';
import { modelForAgent } from '@domain/agentModels';

/** Shown in the chat in place of the check's JSON while the report is written. */
export const WRITING_UP_LINE = 'Writing up the findings…';

/** Long text cut to its start and end, for a failure note (the end shows where it went wrong). */
function clip(text: string, head = 2_000, tail = 6_000): string {
  if (text.length <= head + tail) return text;
  return `${text.slice(0, head)}\n\n[… ${(text.length - head - tail).toLocaleString('en-US')} characters left out …]\n\n${text.slice(-tail)}`;
}

/**
 * AuditService — Owns the chapter audit/fix subsystem.
 *
 * Three cohesive operations:
 * - auditChapter: Run Verity's audit agent on a single chapter draft
 * - fixChapter: Run Verity's fix pass using audit findings
 * - runMotifAudit: Run Lumen's phrase/motif audit across the full manuscript
 */
export class AuditService implements IAuditService {
  constructor(
    private settings: ISettingsService,
    private agents: IAgentService,
    private providers: IProviderRegistry,
    private db: IDatabaseService,
    private fs: IFileSystemService,
    private usage: IUsageService,
  ) {}

  /**
   * Resolve the model for the audit pass.
   *
   * Prefer the user's secondary model (Settings → Secondary Model) when that
   * model is registered by an available provider. Fall back to the primary
   * model if the secondary choice is missing or no longer available.
   */
  private async resolveAuditModel(): Promise<{ model: string; maxTokens: number }> {
    const appSettings = await this.settings.load();

    if (appSettings.secondaryModel && this.providers.getProviderForModel(appSettings.secondaryModel)) {
      return { model: appSettings.secondaryModel, maxTokens: VERITY_AUDIT_MAX_TOKENS };
    }

    const resolved = await this.providers.requireModel(modelForAgent(appSettings, 'Verity'));
    return { model: resolved.model, maxTokens: Math.max(appSettings.maxTokens, VERITY_AUDIT_MAX_TOKENS) };
  }

  /**
   * Run the audit pass on a chapter draft. Returns the parsed audit result.
   * Uses the secondary model for speed and cost when available through any
   * registered provider. Returns null if the audit fails.
   */
  async auditChapter(params: {
    bookSlug: string;
    chapterSlug: string;
    conversationId?: string;
    /**
     * Run from the chat for the author to review: the label reads "[Style check: …]"
     * and the full findings list is saved in the chat (not just a summary line).
     */
    report?: boolean;
    onEvent?: (event: StreamEvent) => void;
  }): Promise<AuditResult | null> {
    const { bookSlug, chapterSlug, conversationId: targetConversationId, report = false } = params;
    const onEvent = params.onEvent ?? (() => {});
    console.log(`[AuditService] auditChapter starting for ${chapterSlug} in ${bookSlug}`);

    // Read the chapter draft
    let draft: string;
    try {
      draft = await this.fs.readFile(bookSlug, `chapters/${chapterSlug}/draft.md`);
      console.log(`[AuditService] Read draft for ${chapterSlug}: ${draft.length} chars`);
    } catch {
      console.warn(`[AuditService] Cannot read draft for ${chapterSlug}, skipping audit`);
      return null;
    }

    // Read supporting context (non-fatal if missing)
    let voiceProfile = '';
    try {
      voiceProfile = await this.fs.readFile(bookSlug, 'source/voice-profile.md');
    } catch { /* no voice profile yet */ }

    let motifLedger = '';
    try {
      const raw = await this.fs.readFile(bookSlug, 'source/motif-ledger.json');
      const parsed = JSON.parse(raw);
      // Extract just the flaggedPhrases section for the auditor
      if (parsed.flaggedPhrases?.length) {
        motifLedger = JSON.stringify(parsed.flaggedPhrases, null, 2);
      }
    } catch { /* no motif ledger yet */ }

    // Load the auditor prompt
    let auditorPrompt: string;
    try {
      auditorPrompt = await this.agents.loadRaw(VERITY_AUDIT_AGENT_FILE);
    } catch {
      console.warn('[AuditService] Audit agent file not found, skipping audit');
      return null;
    }

    // Assemble the user message with all context
    const userMessageParts = [
      `## Chapter Draft (${chapterSlug})\n\n${draft}`,
    ];
    if (voiceProfile) {
      userMessageParts.push(`## Voice Profile\n\n${voiceProfile}`);
    }
    // Say plainly when there is none, so the model doesn't go looking for it.
    userMessageParts.push(`## Flagged Phrases (from motif ledger)\n\n${motifLedger || '(None flagged yet.)'}`);
    userMessageParts.push('Everything you need is above and in your instructions — there are no files to look up. Reply with the JSON report only.');
    const userMessage = userMessageParts.join('\n\n---\n\n');

    if (targetConversationId) {
      this.db.saveMessage({
        conversationId: targetConversationId,
        role: 'user',
        content: report ? styleCheckLabel(chapterSlug) : `[Auto-audit: ${chapterSlug}]`,
        thinking: '',
      });
    }

    // What each failed try left behind, kept on the failure note so it can be looked at.
    const leftovers: string[] = [];
    try {
      const { model: auditModel, maxTokens: auditMaxTokens } = await this.resolveAuditModel();
      onEvent({ type: 'callStart', agentName: 'Verity', model: auditModel, bookSlug });
      onEvent({ type: 'status', message: `Auditing ${chapterSlug} for voice/style violations…` });

      // The report streams in as JSON, which means nothing to the author: show one
      // line while it's written. The readable result replaces it when the check ends.
      let writingShown = false;
      const shown = (event: StreamEvent): void => {
        if (event.type === 'textDelta') {
          if (!writingShown) {
            writingShown = true;
            onEvent({ type: 'textDelta', text: WRITING_UP_LINE });
          }
          return;
        }
        onEvent(event);
      };

      const attempt = (thinkingBudget: number) => this.runAuditAttempt({
        bookSlug, chapterSlug, auditorPrompt, userMessage, thinkingBudget,
        onEvent: shown,
        model: auditModel,
        maxTokens: auditMaxTokens,
        usageConversationId: targetConversationId,
      });

      // First try thinks it through. If that goes wrong — the server drops the
      // connection, the thinking runs away, the report comes out unreadable —
      // ask once more with thinking off: the report alone is quick to write.
      let tryResult = await attempt(VERITY_AUDIT_THINKING_BUDGET);
      let result: AuditResult;
      try {
        result = tryResult.parse();
      } catch (firstErr) {
        const firstReason = checkFailureReason(firstErr);
        console.warn(`[AuditService] First check try failed for ${chapterSlug}: ${firstErr instanceof Error ? firstErr.message : firstErr}`);
        leftovers.push(tryResult.leftover(`First try (${firstReason})`));
        onEvent({ type: 'status', message: `The first try didn't finish (${firstReason}) — asking once more without the long think…` });
        tryResult = await attempt(0);
        try {
          result = tryResult.parse();
        } catch (secondErr) {
          const secondReason = checkFailureReason(secondErr);
          leftovers.push(tryResult.leftover(`Second try (${secondReason})`));
          throw Object.assign(new Error(`Both check tries failed: ${firstReason}; ${secondReason}`), {
            plainReason: secondReason === firstReason
              ? `${secondReason}, twice`
              : `${firstReason}, then ${secondReason} on a second try`,
          });
        }
      }
      const thinkingText = tryResult.thinkingText;

      if (targetConversationId) {
        const severity = result.summary.severity;
        const total = result.summary.total;
        const summaryLine = total > 0
          ? `[Audit complete: ${total} violation${total === 1 ? '' : 's'} — ${severity}]`
          : `[Audit complete: clean]`;
        this.db.saveMessage({
          conversationId: targetConversationId,
          role: 'assistant',
          content: report ? formatStyleCheck(chapterSlug, result, auditModel) : summaryLine,
          thinking: thinkingText,
        });
      }

      return result;
    } catch (err) {
      console.warn(`[AuditService] Audit failed for ${chapterSlug}:`, err);
      if (targetConversationId) {
        // Say so in the chat; the note gets "Try again", which runs the check again.
        this.db.saveMessage({
          conversationId: targetConversationId,
          role: 'assistant',
          content: checkFailedNote(chapterSlug, (err as { plainReason?: string }).plainReason ?? checkFailureReason(err)),
          thinking: leftovers.join('\n\n'),
        });
      }
      return null;
    }
  }

  /**
   * One try at the style check. Stream errors, a runaway think and the time
   * limit all end the try; `parse()` throws with the reason, or returns the report.
   */
  private async runAuditAttempt(params: {
    bookSlug: string;
    chapterSlug: string;
    auditorPrompt: string;
    userMessage: string;
    model: string;
    maxTokens: number;
    thinkingBudget: number;
    usageConversationId?: string;
    onEvent: (event: StreamEvent) => void;
  }): Promise<{ thinkingText: string; parse: () => AuditResult; leftover: (heading: string) => string }> {
    const { bookSlug, chapterSlug, model, thinkingBudget, onEvent } = params;
    // Room for a local server to swap to the check's model and read a long chapter.
    const AUDIT_TIMEOUT_MS = 600_000;
    const sessionId = nanoid();
    const auditConversationId = `audit-${sessionId}`;
    if (!params.usageConversationId) {
      this.ensureEphemeralConversation(auditConversationId, bookSlug, 'Verity');
    }
    console.log(`[AuditService] Spawning audit for ${chapterSlug} (model: ${model}, thinking: ${thinkingBudget}, session: ${sessionId})`);

    let responseText = '';
    let thinkingText = '';
    let stopReason: string | null = null;
    const stop = (reason: string): void => {
      if (stopReason) return;
      stopReason = reason;
      this.providers.abortStream(auditConversationId);
    };

    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeoutPromise = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        stop(`Audit timed out after ${AUDIT_TIMEOUT_MS / 1000}s`);
        resolve();
      }, AUDIT_TIMEOUT_MS);
    });

    const cliPromise = this.providers.sendMessage({
      model,
      systemPrompt: params.auditorPrompt,
      messages: [{ role: 'user' as const, content: params.userMessage }],
      maxTokens: params.maxTokens,
      thinkingBudget,
      // A text-only task: with file tools offered, a local model went looking for
      // files instead of writing the report, and ran out of turns.
      noTools: true,
      maxTurns: 3,
      bookSlug,
      sessionId,
      conversationId: auditConversationId,
      onEvent: (event: StreamEvent) => {
        if (event.type === 'textDelta') {
          responseText += event.text;
        } else if (event.type === 'thinkingDelta') {
          thinkingText += event.text;
          // A server that ignores the budget, or a model looping, would think until the limit.
          if (thinkingText.length > VERITY_AUDIT_THINKING_CHAR_CAP && !responseText) {
            stop('The check kept thinking without writing the report');
          }
        } else if (event.type === 'error') {
          // The stream broke (a dropped connection, a server error): say so, not "unreadable".
          if (!stopReason) stopReason = event.message;
        }
        if (event.type === 'done' && (event.inputTokens || event.outputTokens)) {
          this.usage.recordUsage({
            conversationId: params.usageConversationId ?? auditConversationId,
            inputTokens: event.inputTokens,
            outputTokens: event.outputTokens,
            thinkingTokens: event.thinkingTokens,
            costUsd: event.costUsd,
            model,
          });
        }
        onEvent(event);
      },
    }).catch((err: unknown) => {
      if (!stopReason) stopReason = err instanceof Error ? err.message : String(err);
    });

    try {
      await Promise.race([cliPromise, timeoutPromise]);
    } finally {
      clearTimeout(timer);
    }

    return {
      thinkingText,
      parse: () => {
        // A report that came out whole counts, even if the stream broke after it.
        try {
          return this.extractAuditJson(responseText);
        } catch (err) {
          throw stopReason ? new Error(stopReason) : err;
        }
      },
      leftover: (heading: string) => {
        const parts = [`── ${heading} ──`];
        if (thinkingText.trim()) parts.push(`Thinking (${thinkingText.length.toLocaleString('en-US')} characters):\n\n${clip(thinkingText)}`);
        if (responseText.trim()) parts.push(`Reply:\n\n${clip(responseText)}`);
        if (parts.length === 1) parts.push('Nothing came back.');
        return parts.join('\n\n');
      },
    };
  }

  /**
   * Run the fix pass on a chapter using audit findings. Verity edits the
   * draft in-place to address each violation.
   */
  async fixChapter(params: {
    bookSlug: string;
    chapterSlug: string;
    auditResult: AuditResult;
    conversationId: string;
    sessionId: string;
    onEvent: (event: StreamEvent) => void;
  }): Promise<void> {
    const { bookSlug, chapterSlug, auditResult, conversationId, sessionId, onEvent } = params;

    const appSettings = await this.settings.load();
    const thinkingBudget = resolveThinkingBudget(appSettings, 'Verity', AGENT_REGISTRY.Verity.thinkingBudget);

    const fixResolved = await this.providers.requireModel(modelForAgent(appSettings, 'Verity'));
    const fixModel = fixResolved.model;

    // Build the fix prompt with audit findings (loaded from agent file)
    const auditJson = JSON.stringify(auditResult.violations, null, 2);
    const verityFixTemplate = await this.agents.loadRaw('VERITY-FIX.md');
    const fixInstructions = verityFixTemplate + '\n```json\n' + auditJson + '\n```';

    // Load Verity core + the fix instructions
    const corePrompt = await this.agents.loadComposite(AGENT_REGISTRY.Verity.filename, []);
    const systemPrompt = corePrompt + '\n\n---\n\n' + fixInstructions;

    const userMessage = `Fix the ${auditResult.violations.length} violations identified by the audit in chapters/${chapterSlug}/draft.md. Edit the file in place. Do not rewrite unflagged prose.`;

    // Save synthetic user message
    this.db.saveMessage({
      conversationId,
      role: 'user',
      content: `[Auto-fix: ${auditResult.violations.length} violations in ${chapterSlug}]`,
      thinking: '',
    });

    let responseBuffer = '';
    let thinkingBuffer = '';
    const fixConversationId = `${conversationId}-fix`;

    const FIX_TIMEOUT_MS = 600_000; // 10 minutes — fix pass uses tool use, and a local server may swap models first

    // Emit callStart so CLI Activity panel tracks this call
    onEvent({ type: 'callStart', agentName: 'Verity', model: fixModel, bookSlug });
    onEvent({ type: 'status', message: `Fixing ${auditResult.violations.length} violations in ${chapterSlug}…` });

    const cliPromise = this.providers.sendMessage({
      model: fixModel,
      systemPrompt,
      messages: [{ role: 'user' as const, content: userMessage }],
      maxTokens: appSettings.maxTokens,
      thinkingBudget,
      maxTurns: 10,
      // Change the flagged passages, never the whole chapter: a fix-up that wrote the
      // chapter back rewrote 83 of 100 paragraphs and cut a quarter of the words.
      editOnly: true,
      bookSlug,
      sessionId,
      conversationId: fixConversationId,
      onEvent: (event: StreamEvent) => {
        if (event.type === 'textDelta') {
          responseBuffer += event.text;
        } else if (event.type === 'thinkingDelta') {
          thinkingBuffer += event.text;
        }

        if (event.type === 'done') {
          // Save the fix response
          this.db.saveMessage({
            conversationId,
            role: 'assistant',
            content: responseBuffer || '[Fix pass completed]',
            thinking: thinkingBuffer,
            model: fixModel,
          });

          this.usage.recordUsage({
            conversationId,
            inputTokens: event.inputTokens,
            outputTokens: event.outputTokens,
            thinkingTokens: event.thinkingTokens,
            costUsd: event.costUsd,
            model: fixModel,
          });
        }

        // Forward ALL events to IPC layer for CLI Activity visibility
        onEvent(event);
      },
    });

    const timeoutPromise = new Promise<never>((_, reject) => {
      setTimeout(() => {
        this.providers.abortStream(fixConversationId);
        reject(new Error(`Fix pass timed out after ${FIX_TIMEOUT_MS / 1000}s`));
      }, FIX_TIMEOUT_MS);
    });

    try {
      await Promise.race([cliPromise, timeoutPromise]);
    } catch (err) {
      // Say so in the chat (Try again runs the check again and lists the findings), then let the caller retry or skip.
      this.db.saveMessage({
        conversationId,
        role: 'assistant',
        content: fixFailedNote(chapterSlug, checkFailureReason(err)),
        thinking: '',
      });
      throw err;
    }
  }

  /**
   * Run a scoped Lumen motif/phrase audit — Lens 8 only.
   * Reads the full manuscript, identifies repeated phrases and editorial intrusions,
   * and updates the motif ledger's flaggedPhrases section in source/motif-ledger.json.
   *
   * Two modes:
   *
   * 1. **Claude CLI** (single call) — Reads the full manuscript in one go via
   *    tool calls. Claude's 200K context handles even large manuscripts.
   *
   * 2. **Ollama / other providers** (multi-call sipping) — Breaks the read
   *    into batches of ~MULTI_CALL_TARGET_WORDS_PER_BATCH words. Each batch
   *    reads its chapters and writes a phrase tracker to source/.scratch/.
   *    A final synthesis call reads all trackers and updates the motif ledger.
   */
  async runMotifAudit(params: {
    bookSlug: string;
    appSettings: { model: string; maxTokens: number; enableThinking: boolean; thinkingBudget: number; overrideThinkingBudget: boolean; activeProviderId: ProviderId };
    onEvent: (event: StreamEvent) => void;
    sessionId: string;
  }): Promise<void> {
    // Lumen runs the motif audit, on its own model if the writer chose one.
    const appSettings = { ...params.appSettings, model: modelForAgent(await this.settings.load(), 'Lumen') };
    params = { ...params, appSettings };

    const activeProvider = this.providers.getProviderForModel(appSettings.model)
      ?? this.providers.getDefaultProvider();
    const isClaudeCli = activeProvider.providerId === CLAUDE_CLI_PROVIDER_ID;

    if (isClaudeCli) {
      await this.runMotifAuditSingleCall(params);
    } else {
      await this.runMotifAuditMultiCall(params);
    }
  }

  // ── Motif audit: single-call mode (Claude CLI) ──────────────────────────

  private async runMotifAuditSingleCall(params: {
    bookSlug: string;
    appSettings: { model: string; maxTokens: number; enableThinking: boolean; thinkingBudget: number; overrideThinkingBudget: boolean; activeProviderId: ProviderId };
    onEvent: (event: StreamEvent) => void;
    sessionId: string;
  }): Promise<void> {
    const { bookSlug, appSettings, onEvent, sessionId } = params;

    let lumenAgent;
    try {
      lumenAgent = await this.agents.load('Lumen');
    } catch {
      console.warn('[motif-audit] Lumen agent not found, skipping motif audit');
      return;
    }

    const manifest = await this.fs.getProjectManifest(bookSlug);
    if (manifest.chapterCount === 0) {
      return;
    }

    const chapterListing = manifest.files
      .filter((f) => f.path.startsWith('chapters/') && f.path.endsWith('/draft.md'))
      .map((f) => `- \`${f.path}\` (${f.wordCount.toLocaleString()} words)`)
      .join('\n');

    const otherFiles = manifest.files
      .filter((f) => !f.path.startsWith('chapters/'))
      .map((f) => `- \`${f.path}\` (${f.wordCount.toLocaleString()} words)`)
      .join('\n');

    const motifAuditInstructions = await this.agents.loadRaw('MOTIF-AUDIT.md');
    let systemPrompt = lumenAgent.systemPrompt + '\n\n---\n\n' + motifAuditInstructions;
    systemPrompt += `\n\n## Chapters to Audit (in order)\n\n${chapterListing}`;
    if (otherFiles) {
      systemPrompt += `\n\n## Other Files\n\n${otherFiles}`;
    }

    const thinkingBudget = resolveThinkingBudget(appSettings, 'Lumen', lumenAgent.thinkingBudget);

    const motifResolved = await this.providers.requireModel(appSettings.model);
    const motifModel = motifResolved.model;

    // Emit callStart so CLI Activity panel tracks this call
    const motifConvId = `motif-audit-${sessionId}`;
    this.ensureEphemeralConversation(motifConvId, bookSlug, 'Lumen');
    onEvent({ type: 'callStart', agentName: 'Lumen', model: motifModel, bookSlug });
    onEvent({ type: 'status', message: 'Auditing phrase patterns across manuscript…' });

    await this.providers.sendMessage({
      model: motifModel,
      systemPrompt,
      messages: [{ role: 'user' as const, content: 'Run the motif/phrase audit now. Read every chapter, build the inventory, and update the flaggedPhrases section in source/motif-ledger.json.' }],
      maxTokens: appSettings.maxTokens,
      thinkingBudget,
      maxTurns: AGENT_REGISTRY.Lumen.maxTurns,
      bookSlug,
      sessionId,
      conversationId: motifConvId,
      onEvent: (event: StreamEvent) => {
        if (event.type === 'done') {
          this.usage.recordUsage({
            conversationId: motifConvId,
            inputTokens: event.inputTokens,
            outputTokens: event.outputTokens,
            thinkingTokens: event.thinkingTokens,
            costUsd: event.costUsd,
            model: motifModel,
          });
        }
        // Forward ALL events to IPC layer for CLI Activity visibility
        onEvent(event);
      },
    });
  }

  // ── Motif audit: multi-call sipping mode (Ollama / non-Claude-CLI) ──────

  private async runMotifAuditMultiCall(params: {
    bookSlug: string;
    appSettings: { model: string; maxTokens: number; enableThinking: boolean; thinkingBudget: number; overrideThinkingBudget: boolean; activeProviderId: ProviderId };
    onEvent: (event: StreamEvent) => void;
    sessionId: string;
  }): Promise<void> {
    const { bookSlug, appSettings, onEvent, sessionId } = params;
    const resolved = await this.providers.requireModel(appSettings.model);
    const model = resolved.model;

    let lumenAgent;
    try {
      lumenAgent = await this.agents.load('Lumen');
    } catch {
      console.warn('[motif-audit] Lumen agent not found, skipping motif audit');
      return;
    }

    const manifest = await this.fs.getProjectManifest(bookSlug);
    if (manifest.chapterCount === 0) {
      return;
    }

    const chapters = manifest.files
      .filter((f) => f.path.startsWith('chapters/') && f.path.endsWith('/draft.md'))
      .sort((a, b) => a.path.localeCompare(b.path));

    if (chapters.length === 0) return;

    const motifAuditInstructions = await this.agents.loadRaw('MOTIF-AUDIT.md');
    const batches = this.computeWordCountBatches(chapters);
    const totalSteps = batches.length + 1; // N read batches + 1 synthesis
    const thinkingBudget = resolveThinkingBudget(appSettings, 'Lumen', lumenAgent.thinkingBudget);
    const scratchFiles: string[] = [];

    console.log(
      `[AuditService] Motif audit multi-call sipping: ${batches.length} read batch(es) + synthesis ` +
      `for ${chapters.length} chapters, model=${model}`,
    );

    // ── Read batches — scan chapters for repeated phrases ──────────────

    for (let batchIdx = 0; batchIdx < batches.length; batchIdx++) {
      const batch = batches[batchIdx];
      const stepNum = batchIdx + 1;
      const scratchFile = `${MULTI_CALL_SCRATCH_DIR}/motif-audit-batch-${stepNum}.md`;
      scratchFiles.push(scratchFile);

      const batchLabel = batches.length === 1
        ? 'Scanning manuscript for phrase patterns'
        : `Scanning batch ${stepNum}/${batches.length} for phrase patterns`;

      onEvent({
        type: 'multiCallProgress',
        step: stepNum,
        totalSteps,
        label: batchLabel,
      });
      onEvent({ type: 'status', message: `Step ${stepNum}/${totalSteps}: ${batchLabel}` });

      const chapterListing = batch
        .map((ch) => {
          const name = ch.path.replace('chapters/', '').replace('/draft.md', '');
          return `- \`${ch.path}\` — ${name} (${ch.wordCount.toLocaleString()} words)`;
        })
        .join('\n');

      // Prior batch context: carry forward cumulative phrase inventory
      const prevScratchFile = batchIdx > 0 ? scratchFiles[batchIdx - 1] : null;
      const priorContext = prevScratchFile
        ? `\n2. Use the **Read** tool on \`${prevScratchFile}\` to carry forward the running phrase inventory from the previous batch.\n`
        : '';
      const stepAfterPrior = prevScratchFile ? '3' : '2';

      const batchPrompt = `Scan ${batches.length === 1 ? 'the' : `batch ${stepNum} of ${batches.length} of the`} manuscript for repeated phrases, constructions, and editorial intrusions${batchIdx > 0 ? ', continuing from where you left off' : ''}.

${chapterListing}

**Instructions:**
1. Use the **Read** tool on each chapter file listed above, one at a time, in order.${priorContext}
${stepAfterPrior}. After reading ALL chapters in this batch, use the **Write** tool to create \`${scratchFile}\`.

Track every repeated element you find:
- **Thematic phrases**: Exact or near-exact phrases reused across chapters
- **Structural formulations**: Sentence templates reused with different nouns
- **Editorial intrusions**: Narrator explaining what a scene already shows
- **Rhetorical moves**: Repeated paragraph shapes or argumentative structures

For each, record: the exact phrase/construction, every chapter where it appears, and the total count.

**IMPORTANT: You MUST use the Write tool to create \`${scratchFile}\` before finishing.** Do not end without writing the file.

${batches.length > 1 ? `Do NOT update source/motif-ledger.json yet — this is batch ${stepNum} of ${batches.length}.` : 'Do NOT update source/motif-ledger.json yet — that comes in the next step.'}`;

      const batchSystemPrompt = lumenAgent.systemPrompt + '\n\n---\n\n' +
        'You are running a SCOPED PHRASE & MOTIF AUDIT — Lens 8 only.\n' +
        'This is a batch scan step. Read methodically, tracking every repeated element.\n' +
        'Be exhaustive — every repeated phrase matters.';

      const batchSessionId = nanoid();
      const batchConversationId = `motif-audit-batch-${batchSessionId}`;
      this.ensureEphemeralConversation(batchConversationId, bookSlug, 'Lumen');

      // Intermediate steps: intercept done/error to prevent caller teardown
      const wrappedOnEvent = (event: StreamEvent) => {
        if (event.type === 'done') {
          this.usage.recordUsage({
            conversationId: batchConversationId,
            inputTokens: event.inputTokens,
            outputTokens: event.outputTokens,
            thinkingTokens: event.thinkingTokens,
            costUsd: event.costUsd,
            model,
          });
          console.log(`[AuditService] Intercepted intermediate done (motif batch ${stepNum}/${batches.length})`);
          return;
        }
        if (event.type === 'error') {
          console.warn(`[AuditService] Motif batch ${stepNum} error: ${event.message}`);
          onEvent({ type: 'status', message: `Motif batch ${stepNum} warning: ${event.message}` });
          return;
        }
        onEvent(event);
      };

      try {
        onEvent({ type: 'callStart', agentName: 'Lumen', model, bookSlug });

        await this.providers.sendMessage({
          model,
          systemPrompt: batchSystemPrompt,
          messages: [{ role: 'user', content: batchPrompt }],
          maxTokens: appSettings.maxTokens,
          thinkingBudget,
          maxTurns: 15, // Enough for: N chapter reads + 1 prior-tracker read + 1 write + buffer
          bookSlug,
          sessionId: batchSessionId,
          conversationId: batchConversationId,
          onEvent: wrappedOnEvent,
        });

        console.log(`[AuditService] Motif batch ${stepNum}/${batches.length} complete`);
      } catch (err) {
        console.error(`[AuditService] Motif batch ${stepNum} failed:`, err);
        onEvent({
          type: 'error',
          message: `Motif audit batch ${stepNum}/${batches.length} failed: ` +
            `${err instanceof Error ? err.message : String(err)}. ` +
            `Partial scan saved in ${MULTI_CALL_SCRATCH_DIR}/. You can retry.`,
        });
        return;
      }
    }

    // ── Synthesis step — read all batch trackers, update motif ledger ──

    const synthLabel = 'Updating motif ledger';
    onEvent({
      type: 'multiCallProgress',
      step: totalSteps,
      totalSteps,
      label: synthLabel,
    });
    onEvent({ type: 'status', message: `Step ${totalSteps}/${totalSteps}: ${synthLabel}` });

    const scratchFileList = scratchFiles
      .map((f) => `- \`${f}\``)
      .join('\n');

    const synthPrompt = `Now synthesize your phrase/motif findings and update the motif ledger.

Read your batch scan notes (use the Read tool on each file):
${scratchFileList}

Also read \`source/motif-ledger.json\` if it exists (to preserve non-flaggedPhrases sections).
Also read \`source/reader-report.md\` if it exists (check for "Repetition Fatigue" section — prioritize phrases the reader actually noticed).

Then UPDATE \`source/motif-ledger.json\`. Rebuild the \`flaggedPhrases\` array from ground truth — your audit replaces whatever was there before. Each entry uses this shape:

\`\`\`json
{
  "id": "<short lowercase alphanumeric, 8-12 chars>",
  "phrase": "<the exact phrase or construction>",
  "category": "<retired | limited | crutch | anti-pattern>",
  "alternatives": ["<suggested replacement 1>", "<suggested replacement 2>"],
  "limit": "<number or omit — only for 'limited' category>",
  "limitChapters": ["<chapter slug where use is allowed>"],
  "notes": "<actual uses count, chapter list, recommendation>"
}
\`\`\`

Category mapping:
- RETIRE → "retired" (banned)
- KEEP 2 → "limited" with limit: 2
- ELIMINATE ALL → "retired"
- Editorial intrusions → "anti-pattern"

Preserve all other sections of the motif ledger (systems, entries, structuralDevices, foreshadows, minorCharacters, auditLog) unchanged. Only replace flaggedPhrases.

After updating the ledger, respond with a brief summary: how many phrases found, how many flagged for retirement, and the 3 worst offenders.`;

    const synthSessionId = nanoid();
    const synthConversationId = `motif-audit-synth-${synthSessionId}`;
    this.ensureEphemeralConversation(synthConversationId, bookSlug, 'Lumen');
    const synthSystemPrompt = lumenAgent.systemPrompt + '\n\n---\n\n' + motifAuditInstructions;

    onEvent({ type: 'callStart', agentName: 'Lumen', model, bookSlug });

    try {
      await this.providers.sendMessage({
        model,
        systemPrompt: synthSystemPrompt,
        messages: [{ role: 'user', content: synthPrompt }],
        maxTokens: appSettings.maxTokens,
        thinkingBudget,
        maxTurns: scratchFiles.length + 5, // reads + ledger read + reader-report read + write + buffer
        bookSlug,
        sessionId: synthSessionId,
        conversationId: synthConversationId,
        onEvent: (event: StreamEvent) => {
          if (event.type === 'done') {
            this.usage.recordUsage({
              conversationId: synthConversationId,
              inputTokens: event.inputTokens,
              outputTokens: event.outputTokens,
              thinkingTokens: event.thinkingTokens,
              costUsd: event.costUsd,
              model,
            });
          }
          // Final step — let all events through (including done)
          onEvent(event);
        },
      });

      // Clean up scratch files after successful synthesis
      await this.cleanupScratchFiles(bookSlug, scratchFiles);
    } catch (err) {
      console.error('[AuditService] Motif audit synthesis failed:', err);
      onEvent({
        type: 'error',
        message: `Motif audit synthesis failed: ${err instanceof Error ? err.message : String(err)}. ` +
          `Batch scan notes preserved in ${MULTI_CALL_SCRATCH_DIR}/ — you can retry.`,
      });
    }
  }

  // ── Helpers ──────────────────────────────────────────────────────────────

  /**
   * Extract the AuditResult JSON from a model response that may contain
   * prose preamble/postamble around the JSON object.
   *
   * Strategy:
   * 1. Strip markdown code fences and try direct parse
   * 2. Find the first `{` and last `}` and try parsing that substring
   * 3. Throw with a descriptive message if no valid JSON found
   */
  private extractAuditJson(responseText: string): AuditResult {
    // 1. Strip markdown fences first
    const stripped = responseText.replace(/```json\s*|```/g, '').trim();
    try {
      return JSON.parse(stripped) as AuditResult;
    } catch {
      // Not clean JSON — fall through to extraction
    }

    // 2. Find the outermost JSON object by matching braces
    const firstBrace = stripped.indexOf('{');
    const lastBrace = stripped.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      const candidate = stripped.slice(firstBrace, lastBrace + 1);
      try {
        return JSON.parse(candidate) as AuditResult;
      } catch {
        // Malformed JSON even after extraction
      }
    }

    throw new Error(
      `Audit response is not valid JSON. Response starts with: "${responseText.slice(0, 80)}…"`,
    );
  }

  /**
   * Create an ephemeral conversation row so that token_usage FK constraint
   * is satisfied when recording usage for audit sub-calls.
   */
  private ensureEphemeralConversation(id: string, bookSlug: string, agentName: 'Verity' | 'Lumen'): void {
    try {
      this.db.createConversation({
        id,
        bookSlug,
        agentName,
        pipelinePhase: null,
        purpose: 'pipeline',
        title: `[audit] ${id}`,
      });
    } catch {
      // Row may already exist (e.g. retry) — ignore
    }
  }

  /**
   * Split chapters into word-count-balanced batches.
   * Targets ~MULTI_CALL_TARGET_WORDS_PER_BATCH words per batch.
   */
  private computeWordCountBatches(
    chapters: { path: string; wordCount: number }[],
  ): { path: string; wordCount: number }[][] {
    const totalWords = chapters.reduce((sum, ch) => sum + ch.wordCount, 0);
    const batchCount = Math.max(1, Math.min(8, Math.ceil(totalWords / MULTI_CALL_TARGET_WORDS_PER_BATCH)));

    if (batchCount === 1) return [chapters];

    const targetPerBatch = Math.ceil(totalWords / batchCount);
    const batches: typeof chapters[] = [];
    let current: typeof chapters = [];
    let currentWords = 0;

    for (const ch of chapters) {
      current.push(ch);
      currentWords += ch.wordCount;

      if (currentWords >= targetPerBatch && batches.length < batchCount - 1) {
        batches.push(current);
        current = [];
        currentWords = 0;
      }
    }

    if (current.length > 0) {
      batches.push(current);
    }

    return batches;
  }

  /**
   * Delete scratch files after successful synthesis.
   */
  private async cleanupScratchFiles(bookSlug: string, scratchFiles: string[]): Promise<void> {
    for (const file of scratchFiles) {
      try {
        const exists = await this.fs.fileExists(bookSlug, file);
        if (exists) {
          await this.fs.deleteFile(bookSlug, file);
          console.log(`[AuditService] Cleaned up ${file}`);
        }
      } catch (err) {
        console.warn(`[AuditService] Failed to clean up ${file}:`, err);
      }
    }

    // Remove scratch dir if empty
    try {
      const entries = await this.fs.listDirectory(bookSlug, MULTI_CALL_SCRATCH_DIR);
      if (entries.length === 0) {
        await this.fs.deletePath(bookSlug, MULTI_CALL_SCRATCH_DIR);
        console.log(`[AuditService] Removed empty ${MULTI_CALL_SCRATCH_DIR}/`);
      }
    } catch {
      // Directory may not exist — fine
    }
  }
}
