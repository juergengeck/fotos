import '@refinio/one.core/lib/system/load-nodejs.js';
import { WebSocket } from 'ws';

if (typeof globalThis.WebSocket === 'undefined') {
  (globalThis as Record<string, unknown>).WebSocket = WebSocket;
}

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Recipe } from '@refinio/one.core/lib/recipes.js';
import { closeInstance, getInstanceIdHash, getInstanceOwnerIdHash } from '@refinio/one.core/lib/instance.js';
import MultiUser from '@refinio/one.models/lib/models/Authenticator/MultiUser.js';
import RecipesStable from '@refinio/one.models/lib/recipes/recipes-stable.js';
import RecipesExperimental from '@refinio/one.models/lib/recipes/recipes-experimental.js';
import {
  ReverseMapsForIdObjectsStable,
  ReverseMapsStable,
} from '@refinio/one.models/lib/recipes/reversemaps-stable.js';
import {
  ReverseMapsExperimental,
  ReverseMapsForIdObjectsExperimental,
} from '@refinio/one.models/lib/recipes/reversemaps-experimental.js';
import { RefinioApiRecipes } from '@refinio/api/recipes';
import { AssemblyCoreRecipes, AssemblyCoreReverseMaps } from '@refinio/assembly.core';
import { ConnectionPhoneBookRecipes } from '@refinio/connection.core/recipes';
import { CubeCoreRecipes } from '@refinio/cube.core/recipes/index.js';
import {
  createLocalDevicesPlan,
  DeviceCoreRecipes,
  DeviceCoreReverseMaps,
  type DevicesPlan,
} from '@refinio/device.core';
import { createFotosOneCoreConfig } from '@refinio/fotos.core/one-core-config';
import { RuntimeSupplyDemandRecipes } from '@refinio/matching.core';
import { SettingsPlan } from '@refinio/settings.core/plans/SettingsPlan.js';
import { SettingsRecipes } from '@refinio/settings.core/recipes/index.js';
import {
  registerGlueSettings,
  registerRefinioSettings,
  registerSubscriptionSettings,
} from '@refinio/settings.core/sections/index.js';
import { InstanceSettingsStorage } from '@refinio/settings.core/storage/InstanceSettingsStorage.js';
import { registerDeviceSettings } from '@refinio/settings.devices';
import { SourceCoreRecipes } from '@refinio/source.core/recipes';
import {
  AllRecipes as TrustCoreRecipes,
  AllReverseMaps as TrustCoreReverseMaps,
  AllReverseMapsForIdObjects as TrustCoreReverseMapsForIdObjects,
} from '@refinio/trust.core/recipes';
import { PersonalTrustRecipes, PersonalTrustReverseMaps } from '@refinio/trust.me/recipes';
import type { FotosSettings } from '@refinio/fotos.ui';
import type {
  FotosCoreStatus,
  FotosCubeAppearance,
  FotosCubeSettingsState,
  FotosLibraryRoot,
} from '../../shared/ipc-types.js';

interface PersistedIdentityRecord {
  version: 1;
  email: string;
  instanceName: string;
  encryptedSecretBase64?: string;
  secretHex?: string;
}

interface PersistedDesktopState {
  version: 1;
  activeLibraryPath: string | null;
  libraries: FotosLibraryRoot[];
  settings: FotosSettings;
  appearance: FotosCubeAppearance;
  lanStreamingEnabled: boolean;
}

export interface SecretProtector {
  isAvailable(): boolean;
  encrypt(plainText: string): string;
  decrypt(cipherText: string): string;
}

const DEFAULT_APPEARANCE: FotosCubeAppearance = {
  skin: 'one-app',
  colorMode: 'system',
};

const DEFAULT_DESKTOP_SETTINGS: FotosSettings = {
  storage: {
    defaultMode: 'metadata',
    blobDir: 'one/blobs',
    thumbDir: 'one/thumbs',
    thumbSize: 400,
    quotaMb: 0,
    minCopies: 1,
    keepVersionHistory: true,
  },
  device: {
    name: '',
  },
  display: {
    gridSize: 'small',
    thumbScale: 160,
    sortBy: 'date',
    sortOrder: 'desc',
    skin: 'one-app',
    colorMode: 'system',
  },
  analysis: {
    faceAnalyticsEnabled: false,
    semanticSearchEnabled: false,
    clusterSensitivity: 50,
  },
};

function sanitizeInstanceSegment(raw: string): string {
  const cleaned = raw.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '');
  return cleaned || 'desktop';
}

function buildOneCoreConfig() {
  return createFotosOneCoreConfig({
    recipes: [
      ...RecipesStable,
      ...RecipesExperimental,
      ...TrustCoreRecipes,
      ...PersonalTrustRecipes,
      ...CubeCoreRecipes,
      ...SettingsRecipes,
      ...DeviceCoreRecipes,
      ...AssemblyCoreRecipes,
      ...ConnectionPhoneBookRecipes,
      ...RuntimeSupplyDemandRecipes,
      ...SourceCoreRecipes,
      ...RefinioApiRecipes,
    ] as Recipe[],
    reverseMaps: [
      DeviceCoreReverseMaps,
      ReverseMapsStable,
      ReverseMapsExperimental,
      TrustCoreReverseMaps,
      PersonalTrustReverseMaps,
      AssemblyCoreReverseMaps,
    ],
    reverseMapsForIdObjects: [
      ReverseMapsForIdObjectsStable,
      ReverseMapsForIdObjectsExperimental,
      TrustCoreReverseMapsForIdObjects,
    ],
  });
}

export class FotosNodeCore {
  private readonly userDataDir: string;
  private readonly storageDir: string;
  private readonly identityPath: string;
  private readonly statePath: string;
  private readonly secretProtector?: SecretProtector;
  private readonly listeners = new Set<(status: FotosCoreStatus) => void>();

  private multiUser: MultiUser | null = null;
  private settingsPlan: SettingsPlan | null = null;
  private devicesPlan: DevicesPlan | null = null;
  private state: PersistedDesktopState;
  private status: FotosCoreStatus;

  constructor(options: {
    userDataDir: string;
    secretProtector?: SecretProtector;
  }) {
    this.userDataDir = options.userDataDir;
    this.storageDir = path.join(options.userDataDir, 'OneDB');
    this.identityPath = path.join(options.userDataDir, 'fotos-cube-identity.json');
    this.statePath = path.join(options.userDataDir, 'fotos-cube-state.json');
    this.secretProtector = options.secretProtector;

    this.state = this.loadDesktopState();
    const defaultHost = os.hostname() || 'desktop';
    const identity = this.peekIdentityMetadata(defaultHost);
    this.status = {
      initialized: false,
      initializing: false,
      error: null,
      ownerId: null,
      instanceId: null,
      instanceName: identity.instanceName,
      email: identity.email,
      storageDir: this.storageDir,
      deviceName: this.state.settings.device.name || defaultHost,
      platform: process.platform,
      rangeServerPort: null,
      lanStreamUrl: null,
    };
  }

  onStatusChange(listener: (status: FotosCoreStatus) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getStatus(): FotosCoreStatus {
    return { ...this.status };
  }

  setRangeServerInfo(port: number | null, lanStreamUrl: string | null): void {
    this.status = {
      ...this.status,
      rangeServerPort: port,
      lanStreamUrl,
    };
    this.emitStatus();
  }

  getSettingsState(): FotosCubeSettingsState {
    return {
      settings: structuredClone(this.state.settings),
      appearance: { ...this.state.appearance },
      lanStreamingEnabled: this.state.lanStreamingEnabled,
    };
  }

  updateSettingsState(patch: {
    storage?: Partial<FotosSettings['storage']>;
    display?: Partial<FotosSettings['display']>;
    deviceName?: string;
    appearance?: Partial<FotosCubeAppearance>;
    lanStreamingEnabled?: boolean;
  }): FotosCubeSettingsState {
    if (patch.storage) {
      this.state.settings = {
        ...this.state.settings,
        storage: { ...this.state.settings.storage, ...patch.storage },
      };
    }
    if (patch.display) {
      this.state.settings = {
        ...this.state.settings,
        display: { ...this.state.settings.display, ...patch.display },
      };
    }
    if (typeof patch.deviceName === 'string' && patch.deviceName.trim()) {
      const nextName = patch.deviceName.trim();
      this.state.settings = {
        ...this.state.settings,
        device: { ...this.state.settings.device, name: nextName },
      };
      this.status = { ...this.status, deviceName: nextName };
      this.emitStatus();
    }
    if (patch.appearance) {
      this.state.appearance = {
        ...this.state.appearance,
        ...patch.appearance,
      };
    }
    if (typeof patch.lanStreamingEnabled === 'boolean') {
      this.state.lanStreamingEnabled = patch.lanStreamingEnabled;
    }

    this.saveDesktopState();
    return this.getSettingsState();
  }

  getLibrariesState(): { activeLibraryPath: string | null; libraries: FotosLibraryRoot[] } {
    return {
      activeLibraryPath: this.state.activeLibraryPath,
      libraries: this.state.libraries.map((lib) => ({ ...lib })),
    };
  }

  upsertLibrary(dirPath: string): FotosLibraryRoot {
    const resolved = path.resolve(dirPath);
    const now = new Date().toISOString();
    const name = path.basename(resolved) || resolved;
    const existing = this.state.libraries.find((item) => item.path === resolved);
    if (existing) {
      existing.name = name;
      existing.lastOpenedAt = now;
      this.state.activeLibraryPath = resolved;
      this.saveDesktopState();
      return { ...existing };
    }

    const entry: FotosLibraryRoot = {
      id: crypto.createHash('sha256').update(resolved).digest('hex').slice(0, 16),
      path: resolved,
      name,
      addedAt: now,
      lastOpenedAt: now,
    };
    this.state.libraries = [entry, ...this.state.libraries];
    this.state.activeLibraryPath = resolved;
    this.saveDesktopState();
    return { ...entry };
  }

  setActiveLibrary(dirPath: string): boolean {
    const resolved = path.resolve(dirPath);
    const existing = this.state.libraries.find((item) => item.path === resolved);
    if (!existing) {
      if (!fs.existsSync(resolved)) return false;
      this.upsertLibrary(resolved);
      return true;
    }
    existing.lastOpenedAt = new Date().toISOString();
    this.state.activeLibraryPath = resolved;
    this.saveDesktopState();
    return true;
  }

  removeLibrary(dirPath: string): { activeLibraryPath: string | null; libraries: FotosLibraryRoot[] } {
    const resolved = path.resolve(dirPath);
    this.state.libraries = this.state.libraries.filter((item) => item.path !== resolved);
    if (this.state.activeLibraryPath === resolved) {
      this.state.activeLibraryPath = this.state.libraries[0]?.path ?? null;
    }
    this.saveDesktopState();
    return this.getLibrariesState();
  }

  getSettingsPlan(): SettingsPlan | null {
    return this.settingsPlan;
  }

  getDevicesPlan(): DevicesPlan | null {
    return this.devicesPlan;
  }

  async init(): Promise<FotosCoreStatus> {
    if (this.status.initialized || this.status.initializing) {
      return this.getStatus();
    }

    this.status = { ...this.status, initializing: true, error: null };
    this.emitStatus();

    try {
      fs.mkdirSync(this.userDataDir, { recursive: true });
      fs.mkdirSync(this.storageDir, { recursive: true });

      const creds = this.loadOrCreateIdentity();
      const oneConfig = buildOneCoreConfig();

      const multiUser = new MultiUser({
        directory: this.storageDir,
        recipes: oneConfig.recipes,
        reverseMaps: oneConfig.reverseMaps as never,
        reverseMapsForIdObjects: oneConfig.reverseMapsForIdObjects as never,
      });

      await multiUser.loginOrRegister(creds.email, creds.secret, creds.instanceName);
      this.multiUser = multiUser;

      registerSubscriptionSettings();
      registerDeviceSettings();
      registerGlueSettings();
      registerRefinioSettings();

      const instanceId = getInstanceIdHash();
      const ownerId = getInstanceOwnerIdHash();
      if (!instanceId || !ownerId) {
        throw new Error('ONE.core instance started without owner or instance hash');
      }

      const storage = new InstanceSettingsStorage({ instanceIdHash: instanceId });
      this.settingsPlan = new SettingsPlan(storage);

      const displayName = this.state.settings.device.name || os.hostname() || 'Fotos Desktop';
      this.devicesPlan = await createLocalDevicesPlan({
        displayName,
        platform: 'cube',
      });

      this.status = {
        ...this.status,
        initialized: true,
        initializing: false,
        error: null,
        ownerId: String(ownerId),
        instanceId: String(instanceId),
        instanceName: creds.instanceName,
        email: creds.email,
        deviceName: displayName,
      };
      this.emitStatus();
      return this.getStatus();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.status = {
        ...this.status,
        initialized: false,
        initializing: false,
        error: message,
      };
      this.emitStatus();
      throw error;
    }
  }

  async shutdown(): Promise<void> {
    try {
      if (this.multiUser && this.multiUser.authState.currentState === 'logged_in') {
        await this.multiUser.logout();
      } else if (this.status.initialized) {
        closeInstance();
      }
    } catch (error) {
      console.warn('[FotosNodeCore] Shutdown cleanup warning:', error);
    } finally {
      this.multiUser = null;
      this.settingsPlan = null;
      this.devicesPlan = null;
      this.status = {
        ...this.status,
        initialized: false,
        initializing: false,
      };
      this.emitStatus();
    }
  }

  private emitStatus(): void {
    const snapshot = this.getStatus();
    for (const listener of this.listeners) {
      listener(snapshot);
    }
  }

  private peekIdentityMetadata(host: string): { email: string; instanceName: string } {
    try {
      if (fs.existsSync(this.identityPath)) {
        const parsed = JSON.parse(fs.readFileSync(this.identityPath, 'utf8')) as Partial<PersistedIdentityRecord>;
        if (parsed.email && parsed.instanceName) {
          return { email: parsed.email, instanceName: parsed.instanceName };
        }
      }
    } catch {
      // Fall through to deterministic default
    }
    const slug = sanitizeInstanceSegment(host);
    return {
      email: `fotos-${slug}@fotos.local`,
      instanceName: `fotos-cube-${slug}`,
    };
  }

  private loadOrCreateIdentity(): { email: string; instanceName: string; secret: string } {
    if (fs.existsSync(this.identityPath)) {
      const parsed = JSON.parse(fs.readFileSync(this.identityPath, 'utf8')) as PersistedIdentityRecord;
      let secret: string | null = null;
      if (parsed.encryptedSecretBase64 && this.secretProtector?.isAvailable()) {
        secret = this.secretProtector.decrypt(parsed.encryptedSecretBase64);
      } else if (parsed.secretHex) {
        secret = parsed.secretHex;
      }
      if (parsed.email && parsed.instanceName && secret) {
        return {
          email: parsed.email,
          instanceName: parsed.instanceName,
          secret,
        };
      }
    }

    const host = os.hostname() || 'desktop';
    const slug = sanitizeInstanceSegment(host);
    const email = `fotos-${slug}@fotos.local`;
    const instanceName = `fotos-cube-${slug}`;
    const secret = crypto.randomBytes(32).toString('hex');

    const record: PersistedIdentityRecord = {
      version: 1,
      email,
      instanceName,
    };

    if (this.secretProtector?.isAvailable()) {
      record.encryptedSecretBase64 = this.secretProtector.encrypt(secret);
    } else {
      record.secretHex = secret;
    }

    fs.mkdirSync(path.dirname(this.identityPath), { recursive: true });
    fs.writeFileSync(this.identityPath, JSON.stringify(record, null, 2), { mode: 0o600 });
    return { email, instanceName, secret };
  }

  private loadDesktopState(): PersistedDesktopState {
    const defaultDeviceName = os.hostname() || 'Fotos Desktop';
    const fallback: PersistedDesktopState = {
      version: 1,
      activeLibraryPath: null,
      libraries: [],
      settings: {
        ...structuredClone(DEFAULT_DESKTOP_SETTINGS),
        device: {
          ...DEFAULT_DESKTOP_SETTINGS.device,
          name: defaultDeviceName,
        },
      },
      appearance: { ...DEFAULT_APPEARANCE },
      lanStreamingEnabled: true,
    };

    try {
      if (!fs.existsSync(this.statePath)) {
        return fallback;
      }
      const raw = JSON.parse(fs.readFileSync(this.statePath, 'utf8')) as Partial<PersistedDesktopState>;
      const libraries = Array.isArray(raw.libraries)
        ? raw.libraries.filter((item) => item && typeof item.path === 'string' && fs.existsSync(item.path))
        : [];
      const activeLibraryPath =
        typeof raw.activeLibraryPath === 'string' && fs.existsSync(raw.activeLibraryPath)
          ? raw.activeLibraryPath
          : libraries[0]?.path ?? null;

      return {
        version: 1,
        activeLibraryPath,
        libraries,
        settings: {
          storage: { ...fallback.settings.storage, ...(raw.settings?.storage ?? {}) },
          device: { ...fallback.settings.device, ...(raw.settings?.device ?? {}) },
          display: { ...fallback.settings.display, ...(raw.settings?.display ?? {}) },
          analysis: { ...fallback.settings.analysis, ...(raw.settings?.analysis ?? {}) },
        },
        appearance: {
          skin: raw.appearance?.skin ?? fallback.appearance.skin,
          colorMode: raw.appearance?.colorMode ?? fallback.appearance.colorMode,
        },
        lanStreamingEnabled:
          typeof raw.lanStreamingEnabled === 'boolean'
            ? raw.lanStreamingEnabled
            : fallback.lanStreamingEnabled,
      };
    } catch {
      return fallback;
    }
  }

  private saveDesktopState(): void {
    fs.mkdirSync(path.dirname(this.statePath), { recursive: true });
    fs.writeFileSync(this.statePath, JSON.stringify(this.state, null, 2), 'utf8');
  }
}
