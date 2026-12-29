import type { AgentName, AppSettings, CreativeAgentName } from './types';

/**
 * The model an agent's calls go to: the one chosen for that agent in the
 * Writing settings, or the primary model. Only the creative agents
 * (CREATIVE_AGENT_NAMES) can have their own; Wrangler and Helper always use
 * the primary.
 */
export function modelForAgent(settings: Pick<AppSettings, 'model' | 'agentModels'>, agentName: AgentName): string {
  const own = (settings.agentModels as Partial<Record<AgentName, string>> | undefined)?.[agentName];
  return own || settings.model;
}

/** The agent models with one agent's choice set, or cleared (back to the primary model) when `model` is empty. */
export function withAgentModel(
  agentModels: AppSettings['agentModels'],
  agentName: CreativeAgentName,
  model: string,
): NonNullable<AppSettings['agentModels']> {
  const next = { ...(agentModels ?? {}) };
  if (model) next[agentName] = model;
  else delete next[agentName];
  return next;
}

/** The agents' own thinking budgets with one agent's set, or cleared (back to its default) when `budget` is undefined. */
export function withAgentThinkingBudget(
  budgets: AppSettings['agentThinkingBudgets'],
  agentName: CreativeAgentName,
  budget: number | undefined,
): NonNullable<AppSettings['agentThinkingBudgets']> {
  const next = { ...(budgets ?? {}) };
  if (budget === undefined || !Number.isFinite(budget)) delete next[agentName];
  else next[agentName] = Math.max(0, Math.round(budget));
  return next;
}
