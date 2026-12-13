import type { IProviderActivator, ISettingsService } from '@domain/interfaces';
import type { ModelInfo, ProviderConfig, ProviderId, ProviderStatus } from '@domain/types';
import {
  activeProviderIds,
  resolveProviderActivation,
  withProviderActive,
  type ModelSection,
  type ProviderActivation,
} from '@domain/providerActivation';

/** Contacts one provider: is it reachable, and (when it reports them) which models it has. */
export type ProviderProbe = () => Promise<{ available: boolean; models?: ModelInfo[] }>;

type Registry = {
  updateProviderConfig(providerId: ProviderId, partial: Partial<ProviderConfig>): void;
  checkProviderStatus(providerId: ProviderId): Promise<ProviderStatus>;
};

/**
 * Contacts only the providers the writer has switched on in the Writing
 * settings — at startup and when one is switched on — and lets go of one
 * switched off everywhere (Ollama: the server the app started is stopped).
 * Providers that are not active are registered but never contacted.
 */
export class ProviderActivator implements IProviderActivator {
  constructor(
    private readonly deps: {
      registry: Registry;
      settings: Pick<ISettingsService, 'load' | 'update'>;
      /** Built-in providers' checks; a provider without one (custom providers) gets a status check. */
      probes: Partial<Record<ProviderId, ProviderProbe>>;
      /** Called when a provider is no longer active in any section. */
      onDeactivated?: Partial<Record<ProviderId, () => void>>;
    },
  ) {}

  async activation(): Promise<ProviderActivation> {
    return resolveProviderActivation(await this.deps.settings.load());
  }

  /** Contacts one provider and records what it offers. */
  async refresh(providerId: ProviderId): Promise<ProviderStatus> {
    const probe = this.deps.probes[providerId];
    if (!probe) return this.deps.registry.checkProviderStatus(providerId);
    try {
      const { available, models } = await probe();
      const patch: Partial<ProviderConfig> = { enabled: available };
      if (models) {
        patch.models = models;
        patch.defaultModel = models[0]?.id;
      }
      this.deps.registry.updateProviderConfig(providerId, patch);
      return available ? 'available' : 'unavailable';
    } catch (err) {
      console.error(`[providers] Checking ${providerId} failed:`, err);
      this.deps.registry.updateProviderConfig(providerId, { enabled: false });
      return 'error';
    }
  }

  /** At startup: save the activation (settings from before it existed get it worked out) and contact the active providers. */
  async startup(): Promise<void> {
    const settings = await this.deps.settings.load();
    const activation = resolveProviderActivation(settings);
    if (!settings.providerActivation) await this.deps.settings.update({ providerActivation: activation });
    await Promise.all(activeProviderIds(activation).map((id) => this.refresh(id)));
  }

  /** Switches a provider on or off in one section; switching on contacts it straight away. */
  async setActive(
    section: ModelSection,
    providerId: ProviderId,
    active: boolean,
  ): Promise<{ activation: ProviderActivation; status: ProviderStatus | null }> {
    const before = await this.activation();
    const after = withProviderActive(before, section, providerId, active);
    await this.deps.settings.update({ providerActivation: after });

    const wasActive = activeProviderIds(before).includes(providerId);
    const isActive = activeProviderIds(after).includes(providerId);
    let status: ProviderStatus | null = null;
    if (isActive) {
      status = await this.refresh(providerId);
    } else if (wasActive) {
      // Built-ins are offered only while active; a custom provider's own
      // Enabled switch (in Providers) is the writer's, so it is left alone.
      if (this.deps.probes[providerId]) this.deps.registry.updateProviderConfig(providerId, { enabled: false });
      this.deps.onDeactivated?.[providerId]?.();
    }
    return { activation: after, status };
  }
}
