import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { useModel, type ModelType } from '../../ios-ui';
import {
  DEFAULT_FOTOS_SECTION_VALUES,
  FOTOS_SETTINGS_MODULE_ID,
  normalizeFotosSettingsSection,
  type FotosSettingsSectionValues,
} from '../../ios-ui/fotos-settings';
import { readDiscoveryEnabledFromSettings } from '../../ios-ui/services/discovery-settings';
import type { FotosPlatformCapabilities } from '../mobile-platform';

export interface FotosRuntimeSnapshot {
  ownerId: string | null;
  instanceId: string | null;
  publicationIdentity: string | null;
  platformCapabilities: FotosPlatformCapabilities;
  discoveryEnabled: boolean;
  discoveryRunning: boolean;
  discoveryCollectionActive: boolean;
  trustedDeviceCount: number;
  fotosSettings: FotosSettingsSectionValues;
  glueSection: Record<string, unknown>;
}

interface FotosRuntimeState {
  loading: boolean;
  snapshot: FotosRuntimeSnapshot;
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return {};
  }

  return value as Record<string, unknown>;
}

function buildSnapshotFromSettings(
  model: ModelType,
  allSettings: Record<string, unknown>,
  previous?: FotosRuntimeSnapshot,
): FotosRuntimeSnapshot {
  const platformCapabilities = model.platformCapabilities;
  const glueValues = asRecord(allSettings.glue);
  const publicationIdentity =
    typeof glueValues.publicationIdentity === 'string'
      ? glueValues.publicationIdentity
      : typeof glueValues.identity === 'string'
        ? glueValues.identity
        : previous?.publicationIdentity ?? null;

  return {
    ownerId: model.ownerId ?? null,
    instanceId: model.instanceId ?? null,
    publicationIdentity,
    platformCapabilities,
    discoveryEnabled: platformCapabilities.supportsLocalNetworkDiscovery
      ? readDiscoveryEnabledFromSettings(allSettings as never)
      : false,
    discoveryRunning: platformCapabilities.supportsLocalNetworkDiscovery
      ? Boolean(model.discoveryService?.isRunning?.())
      : false,
    discoveryCollectionActive: platformCapabilities.supportsVerifiedPeerCollection
      ? model.discoveryCollection?.isActive?.() ?? false
      : false,
    trustedDeviceCount: previous?.trustedDeviceCount ?? 0,
    fotosSettings: normalizeFotosSettingsSection(
      asRecord(allSettings[FOTOS_SETTINGS_MODULE_ID]) as Partial<FotosSettingsSectionValues>,
    ),
    glueSection: glueValues,
  };
}

function createInitialState(model: ModelType): FotosRuntimeState {
  return {
    loading: Boolean(model.settingsPlan),
    snapshot: {
      ownerId: model.ownerId ?? null,
      instanceId: model.instanceId ?? null,
      publicationIdentity: null,
      platformCapabilities: model.platformCapabilities,
      discoveryEnabled: false,
      discoveryRunning: model.platformCapabilities.supportsLocalNetworkDiscovery
        ? Boolean(model.discoveryService?.isRunning?.())
        : false,
      discoveryCollectionActive: model.platformCapabilities.supportsVerifiedPeerCollection
        ? model.discoveryCollection?.isActive?.() ?? false
        : false,
      trustedDeviceCount: 0,
      fotosSettings: DEFAULT_FOTOS_SECTION_VALUES,
      glueSection: {},
    },
  };
}

class FotosRuntimeStore {
  private state: FotosRuntimeState;
  private listeners = new Set<() => void>();
  private unsubscribeSettings?: () => void;
  private inflightRefresh: Promise<void> | null = null;
  private hydrated = false;

  constructor(private readonly model: ModelType) {
    this.state = createInitialState(model);
  }

  getState = (): FotosRuntimeState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    if (this.listeners.size === 1) {
      this.attach();
    }
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) {
        this.detach();
      }
    };
  };

  private emit(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }

  private setState(next: FotosRuntimeState): void {
    this.state = next;
    this.emit();
  }

  private attach(): void {
    if (!this.unsubscribeSettings && this.model.settingsPlan?.subscribe) {
      this.unsubscribeSettings = this.model.settingsPlan.subscribe((allSettings: Record<string, unknown>) => {
        this.hydrated = true;
        this.setState({
          loading: false,
          snapshot: buildSnapshotFromSettings(this.model, allSettings, this.state.snapshot),
        });
      });
    }
  }

  private detach(): void {
    this.unsubscribeSettings?.();
    this.unsubscribeSettings = undefined;
  }

  ensureHydrated(): void {
    if (this.hydrated || this.inflightRefresh) {
      return;
    }
    void this.refresh();
  }

  refresh = async (): Promise<void> => {
    const settingsPlan = this.model.settingsPlan;
    if (!settingsPlan) {
      this.hydrated = true;
      if (this.state.loading) {
        this.setState({ ...this.state, loading: false });
      }
      return;
    }

    if (this.inflightRefresh) {
      return this.inflightRefresh;
    }

    const run = (async () => {
      try {
        let allSettings: Record<string, unknown>;
        if (typeof settingsPlan.getAll === 'function') {
          const response = await settingsPlan.getAll().catch(() => ({ settings: {} }));
          allSettings = asRecord((response as { settings?: unknown }).settings);
        } else {
          const [fotosSection, deviceSection, glueSection] = await Promise.all([
            settingsPlan.getSection({ moduleId: FOTOS_SETTINGS_MODULE_ID }).catch(() => ({ values: {} })),
            settingsPlan.getSection({ moduleId: 'device' }).catch(() => ({ values: {} })),
            settingsPlan.getSection({ moduleId: 'glue' }).catch(() => ({ values: {} })),
          ]);
          allSettings = {
            [FOTOS_SETTINGS_MODULE_ID]: asRecord(fotosSection.values),
            device: asRecord(deviceSection.values),
            glue: asRecord(glueSection.values),
          };
        }

        this.hydrated = true;
        this.setState({
          loading: false,
          snapshot: buildSnapshotFromSettings(this.model, allSettings, this.state.snapshot),
        });
      } finally {
        if (this.state.loading) {
          this.setState({ ...this.state, loading: false });
        }
      }
    })().finally(() => {
      if (this.inflightRefresh === run) {
        this.inflightRefresh = null;
      }
    });

    this.inflightRefresh = run;
    return run;
  };
}

const runtimeStores = new WeakMap<ModelType, FotosRuntimeStore>();

function getRuntimeStore(model: ModelType): FotosRuntimeStore {
  let store = runtimeStores.get(model);
  if (!store) {
    store = new FotosRuntimeStore(model);
    runtimeStores.set(model, store);
  }
  return store;
}

export function useFotosRuntime(enabled = true) {
  const model = useModel();
  const store = getRuntimeStore(model);
  const { loading, snapshot } = useSyncExternalStore(
    store.subscribe,
    store.getState,
    store.getState,
  );

  useEffect(() => {
    if (enabled) {
      store.ensureHydrated();
    }
  }, [enabled, store]);

  const updateFotosSettings = useCallback(
    async (values: Partial<FotosSettingsSectionValues>) => {
      if (!model.settingsPlan) {
        return;
      }

      await model.settingsPlan.updateSection({
        moduleId: FOTOS_SETTINGS_MODULE_ID,
        values,
      });
      await store.refresh();
    },
    [model.settingsPlan, store],
  );

  return {
    loading,
    snapshot,
    refresh: store.refresh,
    updateFotosSettings,
  };
}
