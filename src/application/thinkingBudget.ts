import type { AgentName, AppSettings, CreativeAgentName } from '@domain/types';

/**
 * Resolve the effective thinking budget for a call.
 *
 * Priority:
 * 1. Per-message override (from the chat input slider)
 * 2. The agent's own budget, chosen beside its model in the Writing settings
 * 3. Thinking disabled globally → 0
 * 4. Global override (settings.overrideThinkingBudget + settings.thinkingBudget)
 * 5. Per-agent default (agent.thinkingBudget)
 *
 * The agent's own budget sits above the global switches because it is the
 * more specific choice: different models need very different budgets.
 */
export function resolveThinkingBudget(
  settings: Pick<AppSettings, 'enableThinking' | 'thinkingBudget' | 'overrideThinkingBudget' | 'agentThinkingBudgets'>,
  agentName: AgentName,
  agentThinkingBudget: number,
  perMessageOverride?: number,
): number {
  // Per-message override takes highest priority
  if (perMessageOverride !== undefined) {
    return perMessageOverride > 0 ? perMessageOverride : 0;
  }
  const own = settings.agentThinkingBudgets?.[agentName as CreativeAgentName];
  if (typeof own === 'number' && Number.isFinite(own)) return own > 0 ? Math.round(own) : 0;
  // Thinking disabled globally → 0, which providers that think by default
  // (llama-server, Ollama) read as "turn thinking off".
  if (!settings.enableThinking) return 0;
  // Global override → use settings slider value for all agents
  if (settings.overrideThinkingBudget) return settings.thinkingBudget;
  // Default → per-agent budget
  return agentThinkingBudget;
}
