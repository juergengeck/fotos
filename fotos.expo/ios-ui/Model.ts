import { createFotosRuntimeModules, DEFAULT_GLUE_API_BASE } from './fotos-runtime-modules';
import { getFotosRuntimeRecipeConfig } from './fotos-runtime-recipes';
/** Fotos mobile runtime: identity, trust, connections, settings and gallery sync. */
import MultiUser from '@refinio/one.models/lib/models/Authenticator/MultiUser.js';
import { OEvent } from '@refinio/one.models/lib/misc/OEvent.js';

// ONE.core imports for StoryFactory and instance info
import { storeVersionedObject, getObjectByIdHash, getIdObject, onVersionedObj } from '@refinio/one.core/lib/storage-versioned-objects.js';
import { getObject, storeUnversionedObject } from '@refinio/one.core/lib/storage-unversioned-objects.js';
import { getOnlyLatestReferencingObjsHashAndId } from '@refinio/one.core/lib/reverse-map-query.js';
import type { SHA256IdHash } from '@refinio/one.core/lib/util/type-checks.js';
import type { Instance, Keys, Person } from '@refinio/one.core/lib/recipes.js';
import { getActiveChumSyncOptions, onChumEnd, onChumImportBatch, onChumStart } from '@refinio/one.core/lib/chum-sync.js';
import type {FotosShareSnapshotBlobPolicy} from '@refinio/fotos.core/share-publication';
import type {FotosCollection, FotosCollectionDemandPayload, FotosEntry, FotosManifest} from '@refinio/fotos.core';
import {
    FOTOS_LIVE_STREAM_SYNC_DOMAIN,
    FOTOS_LIVE_STREAM_SYNC_VERSION,
    extractFotosLiveStreamDemand,
    extractFotosLiveStreamSupply,
    type FotosLivePeerIdentity,
    type FotosLiveStreamDemandPayload,
    type FotosLiveStreamSupplyPayload,
} from '@refinio/fotos.core/live-stream-sync';
import {
    publishFotosCollectionSupplyForPeer,
    readPeerFotosCollectionDemand,
} from './services/FotosCollectionSyncPublisher';
import {
    publishFotosLiveStreamDemandForPeer,
    publishFotosLiveStreamSupplyForPeer,
    readPeerFotosLiveStreamDemand,
    readPeerFotosLiveStreamSupply,
} from './services/FotosLiveStreamSyncPublisher';
import {requireOptionalNativeModule} from 'expo-modules-core';
import { getInstanceIdHash, getInstanceOwnerIdHash } from '@refinio/one.core/lib/instance.js';
import { createCryptoApiFromDefaultKeys, getDefaultKeys } from '@refinio/one.core/lib/keychain/keychain.js';
import { calculateHashOfObj, calculateIdHashOfObj } from '@refinio/one.core/lib/util/object.js';
import {
    DEFAULT_GLUE_CONNECTION_BINDING_ID,
    getGlueBindingPersonId,
    initGlueCore,
} from '@glueone/glue.core';
import { ensureCommserverEndpointForPerson } from '@vger/vger.glue';

// Device management - Device.displayName is source of truth for mDNS name
import {
    DevicePlan,
    DevicesPlan,
    registerDevicesPlan,
    type Device,
} from '@refinio/device.core';

// Instance tracking - creates retroactive assemblies for Instance and Owner
import { InstancePlan } from '@vger/vger.core/plans/InstancePlan.js';

import { ModuleRegistry, setGlobalOperationRegistry } from '@refinio/api/plan-system';

import { ExportPlan } from '@vger/vger.core/plans/ExportPlan.js';
import { registerDeviceSettings } from '@refinio/settings.devices';
import {
    glueEnrollmentInstanceKeyPairs,
    installMobileGlueEnrollment,
    type GlueEnrollmentReceipt,
} from '@glueone/auth.core/mobile';
import appConfig from '../app.json';
import {
    getFotosLocalDeviceContext,
    getFotosPlatformCapabilities,
    getFotosPlatformDefaults,
    type FotosInstancePlatform,
    type FotosPlatformCapabilities,
} from '../src/mobile-platform';

// Settings.core recipes and storage (for IoM-compatible settings)
import {
    SettingsPlan,
    SettingsPlanMetadata,
    SecretsPlan,
    SecretsPlanMetadata,
    InstanceSettingsStorage,
    registerBuiltInSettings,
} from '@refinio/settings.core';
import {
    FOTOS_SETTINGS_MODULE_ID,
    readFotosAutoSharePolicy,
    registerFotosSettings,
    type FotosSettingsSectionValues,
} from './fotos-settings';

// Module system
import { getGlobalOperationRegistry, operationRegistry } from '@refinio/api/registry';

// Native mDNS discovery for direct peer routes.
import { iOSMDNSDiscoveryAdapter, type iOSMDNSConfig } from './services/iOSMDNSDiscoveryAdapter';
import {
    getDiscoveryCollectionSettings,
    getPersistedDiscoveryEnabled,
    readDiscoveryEnabledFromSettings,
} from './services/discovery-settings';
import {
    FotosMediaLibrarySync,
    type FotosCollectionPreviewProgress,
    type FotosNativeAlbumSummary,
    type FotosPhotoLibraryPersistedStatus,
    type FotosPhotoLibrarySyncOptions,
    type FotosSharedFileImportSummary,
    type FotosPhotoLibrarySyncSummary,
} from './services/FotosMediaLibrarySync';
import { AppState } from 'react-native';
import {FotosMediaStreamService} from './services/FotosMediaStreamService';
import {
    FotosLiveCastService,
    type FotosLiveCastSnapshot,
    type StartLiveCastRequest,
} from './services/FotosLiveCastService';
import {
    FotosEsp32CameraService,
    getFotosEsp32CameraNativeModule,
    IDLE_ESP32_CAMERA_SNAPSHOT,
    type DirectEsp32CameraConfig,
    type DirectEsp32CameraDemand,
    type DirectEsp32CameraEndpoint,
    type FotosEsp32CameraSnapshot,
} from './services/FotosEsp32CameraService';
import {
    FotosLiveFeedManager,
    type FotosLiveFeedManagerSnapshot,
} from './services/FotosLiveFeedManager';
import {
    FotosLiveStreamIngestService,
    type FotosLiveStreamIngestResult,
} from './services/FotosLiveStreamIngestService';
import type {LiveIngestSelection} from '@refinio/fotos.core/live-streams';
import {
    startLiveStreamSignaling,
    type LiveStatePeer,
    type LiveStateSignal,
} from '@vger/vger.core/services/LiveStreamSignaling.js';
import type {NativeMediaStream, NativeWebRtcRuntime} from '@vger/vger.core/services/NativeLiveConnection.js';
import {createExpoChumLaneSource} from './services/chumLanes';
import {createNativeRangeServer, type FotosRangeServerNativeModule} from './services/nativeRangeServer';
import {findAuthorizingCollectionScopeForContent} from './services/FotosMobileCollectionShare';
import type { FotosShareInboxStatus } from './services/FotosShareInbox';

// Discovery collection adapter (verified peer discovery)
import { DiscoveryCollectionAdapter } from './services/DiscoveryCollectionAdapter';
import { createFotosDirectTransports } from './services/FotosDirectTransports';

interface ModelOptions {
    webUrl?: string;
    storageDirectory?: string;
    localDeviceType?: string;
    localInstancePlatform?: FotosInstancePlatform;
    defaultDeviceDisplayName?: string;
    defaultInstanceName?: string;
    appLabel?: string;
}

type ResolvedModelOptions = Required<ModelOptions>;

interface InitializedModuleRegistry {
    getModule(moduleName: string): any;
    getStoryFactory?: () => any;
    shutdownAll(): Promise<void>;
}

function getDefaultModelOptions(): ResolvedModelOptions {
    return {
        webUrl: 'https://fotos.one',
        ...getFotosPlatformDefaults(),
    };
}

// =============================================================================
// MODEL CLASS
// =============================================================================

/**
 * Model - Fotos mobile runtime
 *
 * Uses modular architecture with ModuleRegistry.
 * Modules handle their own initialization and dependencies.
 */
export default class Model {
    public onOneModelsReady = new OEvent<() => void>();
    public onStartupProgress = new OEvent<(stage: string, progress: number) => void>();
    public onTopicsChanged = new OEvent<() => void>();
    public onContactsChanged = new OEvent<() => void>();
    public onConnectionsChanged = new OEvent<() => void>();
    public initialized: boolean = false;

    // ownerId and instanceId are available from ONE.core after login
    get ownerId(): string | undefined { return getInstanceOwnerIdHash(); }
    get instanceId(): string | undefined { return getInstanceIdHash(); }

    private moduleRegistry: InitializedModuleRegistry | null = null;
    private modules: Map<string, any> = new Map();
    private readonly runtimeCore: Record<string, any>;
    private runtimeCoreInitialized = false;
    private readonly webUrl: string;
    private readonly modelOptions: ResolvedModelOptions;
    private readonly currentPlatformCapabilities: FotosPlatformCapabilities;
    private readonly fotosOneCoreConfig = getFotosRuntimeRecipeConfig();

    // MultiUser instance (ONE.core authentication and storage)
    public one: MultiUser;

    // Discovery collection adapter (verified peer discovery via handshake)
    private discoveryCollectionAdapter: DiscoveryCollectionAdapter | null = null;
    private directTransports: Awaited<ReturnType<typeof createFotosDirectTransports>> | null = null;

    // Settings storage (lazy initialized)
    private _settingsStorage: InstanceSettingsStorage | null = null;
    private _settingsPlan: SettingsPlan | null = null;
    private _secretsPlan: SecretsPlan | null = null;
    private _devicesPlan: DevicesPlan | null = null;
    private _fotosMediaLibrarySync: FotosMediaLibrarySync | null = null;
    private _fotosMediaStreamService: FotosMediaStreamService | null = null;
    private _fotosLiveCastService: FotosLiveCastService | null = null;
    private _fotosLiveCastSignalingStop: (() => void) | null = null;
    private _fotosLiveCastAppStateSub: {remove(): void} | null = null;
    private _liveSignalSendState: ((peer: LiveStatePeer, message: LiveStateSignal) => Promise<void>) | null = null;
    private readonly _liveSignalPeersByPerson = new Map<string, LiveStatePeer[]>();
    private _liveSignalSeq = 0;
    private _cachedTrustedLivePeers: FotosLivePeerIdentity[] | null = null;
    private readonly _lastLiveDemandTimestampByPeer = new Map<string, number>();
    private readonly _latestLiveDemandByPeer = new Map<string, FotosLiveStreamDemandPayload>();
    private readonly _lastLiveSupplyTimestampByPeer = new Map<string, number>();
    private readonly _latestLiveSupplyByPeer = new Map<string, FotosLiveStreamSupplyPayload>();
    private _fotosEsp32CameraService: FotosEsp32CameraService | null = null;
    private _fotosEsp32CameraAppStateSub: {remove(): void} | null = null;
    private _networkReconnectAppStateSub: {remove(): void} | null = null;
    private _fotosLiveFeedManager: FotosLiveFeedManager | null = null;
    private _liveStreamSyncStop: (() => void) | null = null;
    private _liveStreamSupplyTimer: ReturnType<typeof setTimeout> | null = null;
    private _liveStreamReconcileActive: Promise<void> | null = null;
    private _liveStreamReconcileDirty = false;
    private readonly _lastPublishedLiveSupplyDigestByPeer = new Map<string, string>();
    private readonly _knownPeerNames = new Map<string, string>();
    private _nativeRangeServer: ReturnType<typeof createNativeRangeServer> | null = null;
    private settingsUnsubscribe: (() => void) | null = null;
    private connectionsStateUnsubscribe: (() => void) | null = null;
    private lastDiscoveryEnabled: boolean | null = null;
    private pendingDiscoveryEnabledPromise: Promise<boolean> | null = null;
    private pendingGlueEnrollment: GlueEnrollmentReceipt | null = null;

    constructor(
        private commServerUrl: string,
        webUrlOrOptions: string | ModelOptions = 'https://fotos.one'
    ) {
        const options = typeof webUrlOrOptions === 'string'
            ? { webUrl: webUrlOrOptions }
            : webUrlOrOptions;

        this.currentPlatformCapabilities = getFotosPlatformCapabilities();
        this.modelOptions = {
            ...getDefaultModelOptions(),
            ...options,
        };
        this.webUrl = this.modelOptions.webUrl;
        this.runtimeCore = this.createRuntimeCore();

        console.log(`[Model] Constructing ${this.modelOptions.appLabel} Model (Modular Architecture)...`);
        console.log('[Model] Runtime platform:', this.currentPlatformCapabilities.platformLabel);
        console.log('[Model] CommServer URL:', commServerUrl);
        console.log('[Model] Web URL:', this.webUrl);

        // Setup ONE.core MultiUser with all recipes
        this.one = this.createMultiUser();

        // Setup login/logout handlers
        this.one.onLogin(this.init.bind(this));
        this.one.onLogout(this.shutdown.bind(this));

        console.log('[Model] Construction complete - waiting for login');
    }

    private createRuntimeCore(): Record<string, any> {
        const model = this;
        return {
            get initialized() { return model.runtimeCoreInitialized; },
            get ownerId() { return getInstanceOwnerIdHash(); },
            get instanceId() { return getInstanceIdHash(); },
            get instanceName() { return model.modelOptions.defaultInstanceName; },
            get platformCapabilities() { return model.currentPlatformCapabilities; },
            get instanceModule() { return model.modules.get('instance'); },
            get settingsPlan() { return model._settingsPlan ?? undefined; },
            get secretsPlan() { return model._secretsPlan ?? undefined; },
            get devicesPlan() { return model._devicesPlan ?? undefined; },
            getInfo: () => ({
                ownerId: getInstanceOwnerIdHash(),
                initialized: model.initialized,
            }),
            storeVersionedObject,
            storeUnversionedObject,
            getObjectByIdHash,
            getObject,
            calculateHashOfObj,
            calculateIdHashOfObj,
        };
    }

    /**
     * Create MultiUser instance with all recipes.
     */
    private createMultiUser(): MultiUser {
        const {recipes, reverseMaps, reverseMapsForIdObjects} = this.fotosOneCoreConfig;
        return new MultiUser({
            directory: this.modelOptions.storageDirectory,
            recipes,
            reverseMaps: reverseMaps as never,
            reverseMapsForIdObjects,
            storageInitTimeout: 20000
        });
    }

    // =========================================================================
    // PHASE 3-5: INITIALIZATION (called on login)
    // =========================================================================

    async loginWithGlueEnrollment(receipt: GlueEnrollmentReceipt): Promise<void> {
        glueEnrollmentInstanceKeyPairs(receipt);
        this.pendingGlueEnrollment = receipt;
        try {
            await this.one.registerWithIdentityKeys(receipt.keys, receipt.creds);
        } finally {
            this.pendingGlueEnrollment = null;
        }
    }

    async init(instanceName?: string, _secret?: string): Promise<void> {
        if (this.initialized) {
            throw new Error('Model already initialized');
        }

        try {
            const initStartedAt = Date.now();
            console.log('[Model] ===== Initializing all modules =====');
            this.onStartupProgress.emit('Loading settings…', 0.35);

            this.moduleRegistry = await this.initializeRuntime();
            this.bindInitializedModules(this.moduleRegistry);
            this.runtimeCoreInitialized = true;

            // Verify critical modules are initialized
            this.verifyCriticalModules();

            // Configure InstanceModule with local instance info
            this.configureInstanceModule();

            // PHASE 5: Synchronous fast post-init wiring
            this.onStartupProgress.emit('Opening library…', 0.92);
            this.postInitSync();

            // Mark as initialized so UI opens immediately without waiting on
            // background network/discovery/journal tasks.
            this.initialized = true;
            console.log(`[Model] Owner ID: ${this.ownerId?.substring(0, 8)}...`);
            console.log(`[FotosFlow][perf] T1.mobile-runtime-boot: ${Date.now() - initStartedAt}ms`);
            console.log(`[Model][perf] init total: ${Date.now() - initStartedAt}ms`);

            // Materialize CHUM routes for trusted paired IoP peers (e.g. Fire TV) once
            // background ConnectionsModel.init completes.
            this.scheduleTrustedFotosPeerConnections();
            // Bind the on-demand media lease service to authenticated lanes.
            // Lease opens stay fail-closed until the native range server lands.
            this.startFotosMediaStreaming();
            this.startLiveStreamSupplyDemandSync();

            // Emit onOneModelsReady event before kicking off background networking so
            // the Library shell mounts uncontended first.
            this.onStartupProgress.emit('Ready', 1);
            this.onOneModelsReady.emit();

            // Run background networking, journal assemblies, and discovery after UI opens.
            void this.runDeferredPostInit(instanceName);

            console.log('[Model] ===== Initialization complete =====');
        } catch (error) {
            console.error('[Model] Initialization failed:', error);
            try { await this.shutdown(); } catch (cleanupError) {
                throw new AggregateError([error, cleanupError], 'Fotos runtime startup and cleanup failed', {cause: error});
            }
            throw error;
        }
    }

    // =========================================================================
    // PHASE 3: SETUP PROVIDERS
    // =========================================================================

    private async initializeRuntime(): Promise<ModuleRegistry> {
        await this.supplySettingsPlan();
        // Read persisted discovery preference concurrently without blocking module boot;
        // mDNS auto-start runs in runDeferredPostInit() after the Library UI opens.
        this.lastDiscoveryEnabled = false;
        this.pendingDiscoveryEnabledPromise = this.currentPlatformCapabilities.supportsLocalNetworkDiscovery
            ? getPersistedDiscoveryEnabled({ settingsPlan: this._settingsPlan }).catch(() => false)
            : Promise.resolve(false);
        const glueSettingsPromise = this._settingsPlan
            ?.getSection({ moduleId: 'glue' })
            .catch(() => ({ values: {} }));
        initGlueCore({
            apiBase: DEFAULT_GLUE_API_BASE,
            trustedAuthorityRootPublicKeys: appConfig.expo.extra.glueAuthorityRootPublicKeys,
        });
        const {modules, connection, glue} = createFotosRuntimeModules(
            this.commServerUrl,
            this.webUrl,
            DEFAULT_GLUE_API_BASE,
        );
        const ownerId = getInstanceOwnerIdHash();
        const instanceId = getInstanceIdHash();
        if (ownerId && instanceId) {
            glue.localPersonId = String(ownerId);
            glue.localInstanceId = String(instanceId);
            glue.getLocalPresenceDevices = async () => {
                const keys = await getObject(await getDefaultKeys(instanceId)) as Keys;
                const leaseExpiresAt = Date.now() + 60_000;
                return [{
                    instanceId: String(instanceId),
                    publicEncryptionKey: keys.publicKey,
                    transportCapabilities: ['commserver-relay'],
                    routes: [{ transport: 'commserver-relay', leaseExpiresAt }],
                }];
            };
        }
        const glueSettings = ((await glueSettingsPromise)?.values ?? {}) as Record<string, unknown>;
        const configuredGluePublicationId = getGlueBindingPersonId(
            glueSettings,
            DEFAULT_GLUE_CONNECTION_BINDING_ID,
        );
        const glueSyncEnabled = glueSettings.syncEnabled === true && Boolean(configuredGluePublicationId);
        // ConnectionModule requires chat/group plans for pairing and group sync.
        // AI, memory, inference, agent and IMAP modules are not part of this graph.
        const registry = new ModuleRegistry(getGlobalOperationRegistry());
        setGlobalOperationRegistry(registry.getOperationRegistry());
        try {
            registry.setStorageFunction(storeVersionedObject);
            const supplies: Record<string, unknown> = {
                OneCore: this.runtimeCore,
                ExportPlan: new ExportPlan(),
                SettingsPlan: this._settingsPlan,
                SecretsPlan: this._secretsPlan,
                DevicesPlan: this._devicesPlan,
                SyncRules: new Map(this.fotosOneCoreConfig.syncRules),
                PostStoreImportBatch: onChumImportBatch,
                ...(glueSyncEnabled && configuredGluePublicationId ? {
                    GlueOwnerId: String(configuredGluePublicationId),
                    PublicationIdentity: String(configuredGluePublicationId),
                } : {}),
            };
            for (const [targetType, instance] of Object.entries(supplies)) {
                registry.supply(targetType, instance);
            }
            for (const module of modules) {
                registry.register(module);
            }
            this.onStartupProgress.emit('Initializing identity & trust…', 0.45);
            if (this.currentPlatformCapabilities.supportsUdpHandshake) {
                const udpOwnerId = getInstanceOwnerIdHash();
                const udpInstanceId = getInstanceIdHash();
                if (!udpOwnerId || !udpInstanceId) throw new Error('Direct transports require a Fotos instance identity');
                // Create only the isolated QuicVC manager here so ConnectionModule can wire
                // its event handler; keychain reads, UDP bind, and WebRTC run in runDeferredPostInit().
                this.directTransports = await createFotosDirectTransports({
                    connection, ownerId: udpOwnerId, instanceId: udpInstanceId, commServerUrl: this.commServerUrl,
                    deferWebRTCRegistration: true,
                    deferTransportInit: true,
                    assertCurrent: () => {
                        if (this.ownerId !== udpOwnerId || this.instanceId !== udpInstanceId) {
                            throw new Error('Fotos direct transport identity was retired');
                        }
                    },
                });
                registry.supply('QuicVCProvider', this.directTransports.manager);
            }
            if (this.currentPlatformCapabilities.supportsLocalNetworkDiscovery) {
                // Defer DevicePlan lookup and Bonjour publish/scan until runDeferredPostInit().
                connection.setLocalDiscoveryProvider(
                    new iOSMDNSDiscoveryAdapter(() => this.buildMDNSConfig()), false);
            }
            const unsatisfied = registry.getUnsatisfiedDemands();
            if (unsatisfied.length > 0) {
                console.warn('[Model] Unsatisfied module demands:', unsatisfied.map(demand => demand.targetType));
            }
            await registry.initAll({ concurrency: 'layer' });
        } catch (startupError) {
            try {
                await registry.shutdownAll();
            } catch (cleanupError) {
                throw new AggregateError([startupError, cleanupError], '[Model] Startup and cleanup failed', { cause: startupError });
            }
            throw startupError;
        }
        return registry;
    }

    /**
     * Create the shared `settings`, `secrets`, and `devices` plans.
     * The retained modules consume these plans through ModuleRegistry demands.
     */
    private async supplySettingsPlan(): Promise<void> {
        const instanceId = this.instanceId;
        if (!instanceId) {
            throw new Error('[Model] Cannot create SettingsPlan - instanceId not available');
        }

        // Register dynamic settings sections before creating storage.
        registerBuiltInSettings();
        registerDeviceSettings();
        registerFotosSettings();

        const storage = new InstanceSettingsStorage({
            instanceIdHash: instanceId as SHA256IdHash<Instance>,
            ownerPersonIdHash: this.ownerId as SHA256IdHash<Person> | undefined,
        });
        const settingsPlan = new SettingsPlan(storage);
        if (this.pendingGlueEnrollment) {
            await installMobileGlueEnrollment(this.pendingGlueEnrollment, settingsPlan, {
                trustedAuthorityRootPublicKeys: appConfig.expo.extra.glueAuthorityRootPublicKeys,
            });
        }
        const localDeviceContext = getFotosLocalDeviceContext(this.modelOptions.defaultDeviceDisplayName);
        const secretsPlan = new SecretsPlan();
        const devicesPlan = new DevicesPlan({
            getDevicePlan: () => this.devicePlan,
            getOwnerPersonIdHash: () => this.ownerId as SHA256IdHash<Person> | undefined,
            getCurrentInstanceIdHash: () => this.instanceId as SHA256IdHash<Instance> | undefined,
            getCurrentDevicePlatform: () => 'mobile',
            getCurrentDeviceContext: () => ({
                os: localDeviceContext.osLabel,
                deviceModel: localDeviceContext.deviceModel,
                app: localDeviceContext.app,
            }),
            onDeviceRenamed: async ({ isCurrentDevice, displayName }) => {
                if (isCurrentDevice) {
                    this.modules.get('instance')?.updateLocalName?.(displayName);
                }
            },
        });

        this._settingsStorage = storage;
        this._settingsPlan = settingsPlan;
        this._secretsPlan = secretsPlan;
        this._devicesPlan = devicesPlan;
        operationRegistry.register('settings', settingsPlan, SettingsPlanMetadata);
        operationRegistry.register('secrets', secretsPlan, SecretsPlanMetadata);
        registerDevicesPlan(operationRegistry, devicesPlan);

        console.log('[Model] SettingsPlan, SecretsPlan, and DevicesPlan prepared');
    }

    /**
     * Build mDNS discovery config from ONE.core identity.
     * Uses Device.displayName as the source of truth for mDNS name.
     */
    private async buildMDNSConfig(): Promise<iOSMDNSConfig> {
        const ownerId = this.ownerId;
        const instanceId = this.instanceId;
        if (!ownerId || !instanceId) {
            throw new Error('[Model] Cannot build mDNS config - ownerId or instanceId not available');
        }

        const direct = this.directTransports;
        if (!direct) throw new Error('mDNS discovery requires the bound Fotos direct transport');
        await direct.prepareTransport();

        const { getInstanceOwnerEmail } = await import('@refinio/one.core/lib/instance.js');
        const email = getInstanceOwnerEmail();

        // Get or create local Device - displayName is the source of truth for mDNS name
        const devicePlan = new DevicePlan({
            storeVersionedObject,
            getObjectByIdHash,
            getObject,
            getReverseMapEntries: async (key: any, type: string) => {
                return await getOnlyLatestReferencingObjsHashAndId(key, type as any);
            }
        });

        const localDeviceResult = await devicePlan.getOrCreateLocalDevice(
            instanceId as SHA256IdHash<Instance>,
            ownerId as SHA256IdHash<Person>,
            this.modelOptions.defaultDeviceDisplayName
        );

        if (!localDeviceResult.success || !localDeviceResult.device) {
            throw new Error(`[Model] Failed to get/create local device for mDNS: ${localDeviceResult.error}`);
        }

        const displayName = localDeviceResult.device.displayName;
        console.log(`[Model] Local Device: ${localDeviceResult.created ? 'created' : 'found'}, displayName="${displayName}"`);

        return {
            deviceId: instanceId,
            pubKey: direct.localPublicKeyHex,
            personId: ownerId,
            ...(email ? { email } : {}),
            displayName,
            deviceType: this.modelOptions.localDeviceType,
            quicvcPort: direct.port,
            capabilities: ['quicvc', 'webrtc', 'commserver-relay'],
        };
    }

    private bindInitializedModules(registry: InitializedModuleRegistry): void {
        const requiredModules = {
            core: 'CoreModule',
            assembly: 'AssemblyModule',
            trust: 'TrustModule',
            personalTrust: 'PersonalTrustModule',
            chat: 'ChatModule',
            connection: 'ConnectionModule',
            glue: 'GlueModule',
            device: 'DeviceModule',
            instance: 'InstanceModule',
        } as const;

        const nextModules = new Map<string, any>();
        for (const [alias, moduleName] of Object.entries(requiredModules)) {
            const module = registry.getModule(moduleName);
            if (!module) {
                throw new Error(`[Model] ${moduleName} was not initialized by the shared module graph`);
            }
            nextModules.set(alias, module);
        }
        this.modules = nextModules;
    }

    /**
     * Verify critical modules are initialized correctly.
     */
    private verifyCriticalModules(): void {
        const chatModule = this.modules.get('chat');
        if (!chatModule?.chatPlan) {
            console.error('[Model] ChatModule.chatPlan is undefined after init!');
            console.error('[Model] ChatModule exists:', !!chatModule);
            console.error('[Model] ChatModule keys:', chatModule ? Object.keys(chatModule) : 'N/A');
            throw new Error('ChatModule initialization failed - chatPlan is undefined');
        }
        console.log('[Model] ChatModule.chatPlan verified');
    }

    /**
     * Configure InstanceModule with local instance info.
     */
    private configureInstanceModule(): void {
        const instanceModule = this.modules.get('instance');
        if (instanceModule && this.instanceId) {
            const deviceContext = getFotosLocalDeviceContext(this.modelOptions.defaultDeviceDisplayName);
            void instanceModule.setLocalInstance(
                this.instanceId as any,
                this.modelOptions.localInstancePlatform,
                ['settings', 'secrets', 'devices', 'connections', 'trust'],
                deviceContext.deviceName,
                deviceContext
            );
            console.log('[Model] InstanceModule configured');
        }
    }

    // =========================================================================
    // PHASE 5: POST-INIT
    // =========================================================================

    /**
     * Synchronous post-init wiring required immediately before emitting ready.
     */
    private postInitSync(): void {
        this.wireConnectionEvents();
        this.wireDiscoverySettings();
    }

    /**
     * Non-critical post-init tasks run in the background after the UI opens.
     */
    private async runDeferredPostInit(instanceName?: string): Promise<void> {
        if (!this.initialized) return;
        console.log('[Model] Deferred post-init starting in background...');
        // Let the Library screen mount, resolve PhotoKit's first page, and paint the grid
        // uncontended before UDP bind, WebRTC native audio, mDNS, CommServer, and instance assemblies run.
        await new Promise(resolve => setTimeout(resolve, 900));
        if (!this.initialized) return;
        // Register the zero-copy gallery BLOB provider before any CHUM route opens so
        // peers requesting shared full-resolution images stream directly from the gallery.
        if (this.currentPlatformCapabilities.supportsPhotoLibrarySync) {
            void this.fotosMediaLibrarySync;
        }
        if (this.directTransports) {
            try {
                await this.directTransports.prepareTransport();
                if (!this.initialized) return;
                await this.directTransports.prepareWebRTC();
                if (!this.initialized) return;
                this.directTransports.start(this.trustModel);
            } catch (error) {
                console.warn('[Model] Failed to start deferred direct transports:', error);
            }
        }
        if (!this.initialized) return;
        if (this.currentPlatformCapabilities.supportsLocalNetworkDiscovery && this.pendingDiscoveryEnabledPromise) {
            const discoveryEnabled = await this.pendingDiscoveryEnabledPromise;
            this.pendingDiscoveryEnabledPromise = null;
            if (!this.initialized) return;
            if (discoveryEnabled && this.lastDiscoveryEnabled !== true) {
                this.lastDiscoveryEnabled = true;
                this.discoveryService?.start({ methods: ['local'] });
            }
        }
        const connectionModule = this.modules.get('connection');
        if (typeof connectionModule?.startDeferredNetworking === 'function') {
            void Promise.resolve(connectionModule.startDeferredNetworking())
                .then(async () => {
                    if (!this.initialized) return;
                    void this.enableTrustedFotosPeerConnections();
                    this.schedulePublishLiveStreamSupplies(250);
                    await this.activateDeferredGlueSync();
                })
                .catch((error: unknown) => {
                    console.warn('[Model] Deferred networking / Glue sync failed:', error);
                });
        } else {
            void this.enableTrustedFotosPeerConnections();
            this.schedulePublishLiveStreamSupplies(250);
            void this.activateDeferredGlueSync().catch((error: unknown) => {
                console.warn('[Model] Deferred Glue sync failed:', error);
            });
        }
        await this.createInstanceAssemblies(instanceName);
        if (!this.initialized) return;
        await this.initializeDiscoveryCollection();
        console.log('[Model] Deferred post-init complete');
    }

    private async activateDeferredGlueSync(): Promise<void> {
        if (!this.initialized || !this._settingsPlan || !this.ownerId) return;
        const glueModule = this.modules.get('glue');
        const connectionModule = this.modules.get('connection');
        const coreModule = this.modules.get('core');
        if (!glueModule || !connectionModule || !coreModule?.leuteModel) return;

        const glueSection = ((await this._settingsPlan.getSection({ moduleId: 'glue' }).catch(() => ({ values: {} })))?.values ?? {}) as Record<string, unknown>;
        const publicationIdentity = getGlueBindingPersonId(
            glueSection,
            DEFAULT_GLUE_CONNECTION_BINDING_ID,
        );
        if (glueSection.syncEnabled !== true || !publicationIdentity) return;

        await ensureCommserverEndpointForPerson(
            coreModule.leuteModel,
            publicationIdentity as SHA256IdHash<Person>,
            this.commServerUrl,
        );
        if (!this.initialized) return;
        await glueModule.activateForIdentity(String(publicationIdentity));
        if (!this.initialized) return;
        if (typeof connectionModule.connectToGlueServer === 'function') {
            await connectionModule.connectToGlueServer(publicationIdentity as SHA256IdHash<Person>);
        }
    }

    /**
     * Create retroactive Assemblies for Instance and Owner (bootstrap problem).
     * Instance and Owner were created before StoryFactory existed.
     */
    private async createInstanceAssemblies(instanceName?: string): Promise<void> {
        try {
            const storyFactory = this.moduleRegistry?.getStoryFactory?.();
            if (!storyFactory || !this.ownerId || !this.instanceId) {
                console.warn('[Model] Cannot record instance creation - missing StoryFactory or IDs');
                return;
            }

            const instancePlan = new InstancePlan({
                storyFactory: storyFactory as any,
                ownerId: this.ownerId as any,
                instanceId: this.instanceId as any,
                instanceName: instanceName || this.modelOptions.defaultInstanceName
            });
            await instancePlan.init();
            await instancePlan.recordInstanceCreation();
            console.log('[Model] Instance and Owner assemblies created in journal');
        } catch (error) {
            console.error('[Model] Failed to record instance creation:', error);
            // Non-critical - continue without instance assembly
        }
    }

    /**
     * Wire up event emitters from ConnectionModule to Model.
     */
    private wireConnectionEvents(): void {
        const connectionModule = this.modules.get('connection');
        connectionModule.onContactsChanged(() => this.onContactsChanged.emit());
        connectionModule.onConnectionsChanged(() => this.onConnectionsChanged.emit());
    }

    /**
     * Keep local mDNS runtime state fed from settings.core.
     */
    private wireDiscoverySettings(): void {
        if (!this._settingsPlan) {
            throw new Error('[Model] Cannot wire discovery settings without SettingsPlan');
        }
        const discoveryService = this.discoveryService;
        if (!discoveryService) {
            throw new Error('[Model] Cannot wire discovery settings without DiscoveryService');
        }

        this.settingsUnsubscribe?.();
        this.settingsUnsubscribe = this._settingsPlan.subscribe((settings) => {
            const enabled = readDiscoveryEnabledFromSettings(settings);
            if (enabled === this.lastDiscoveryEnabled) {
                return;
            }

            this.lastDiscoveryEnabled = enabled;
            if (enabled) {
                discoveryService.start({ methods: ['local'] });
            } else {
                discoveryService.stop();
            }
            console.log(`[Model] mDNS discovery ${enabled ? 'enabled' : 'disabled'} from settings.core`);
        });
    }

    /**
     * Initialize discovery collection adapter with required dependencies.
     */
    private async initializeDiscoveryCollection(): Promise<void> {
        if (!this.currentPlatformCapabilities.supportsVerifiedPeerCollection) return;
        try {
            const coreModule = this.modules.get('core');

            if (!coreModule?.leuteModel || !this.discoveryService) {
                console.warn('[Model] Cannot initialize discovery collection - missing dependencies');
                console.warn('[Model] leuteModel:', !!coreModule?.leuteModel);
                console.warn('[Model] discoveryService:', !!this.discoveryService);
                return;
            }

            // Get cryptoApi from ONE.core keychain
            const instanceId = getInstanceIdHash();
            if (!instanceId) {
                console.warn('[Model] Cannot initialize discovery collection - instanceId not available');
                return;
            }

            const cryptoApi = await createCryptoApiFromDefaultKeys(instanceId);
            if (!cryptoApi) {
                console.warn('[Model] Cannot initialize discovery collection - cryptoApi not available');
                return;
            }
            console.log('[Model] Got cryptoApi from keychain for instance:', instanceId.substring(0, 8));

            this.discoveryCollectionAdapter = new DiscoveryCollectionAdapter({
                cryptoApi,
                leuteModel: coreModule.leuteModel,
                discoveryService: this.discoveryService,
                getSettings: async () => getDiscoveryCollectionSettings({
                    settingsPlan: this._settingsPlan,
                }),
            });

            await this.discoveryCollectionAdapter.initialize();
        } catch (error) {
            console.error('[Model] Failed to initialize discovery collection:', error);
            // Non-critical - continue without discovery collection
        }
    }

    // =========================================================================
    // SHUTDOWN
    // =========================================================================

    async shutdown(): Promise<void> {
        console.log('[Model] Shutting down...');
        const errors: unknown[] = [];
        for (const cleanup of [
            () => {
                if (this._liveStreamSupplyTimer) {
                    clearTimeout(this._liveStreamSupplyTimer);
                    this._liveStreamSupplyTimer = null;
                }
                this._liveStreamSyncStop?.();
                this._liveStreamSyncStop = null;
                this._lastPublishedLiveSupplyDigestByPeer.clear();
                this._knownPeerNames.clear();
                this._liveSignalSendState = null;
                this._liveSignalPeersByPerson.clear();
                this._cachedTrustedLivePeers = null;
                this._lastLiveDemandTimestampByPeer.clear();
                this._latestLiveDemandByPeer.clear();
                this._lastLiveSupplyTimestampByPeer.clear();
                this._latestLiveSupplyByPeer.clear();
            },
            () => this._fotosLiveFeedManager?.dispose(),
            () => this._fotosEsp32CameraAppStateSub?.remove(),
            () => this._networkReconnectAppStateSub?.remove(),
            () => this._fotosEsp32CameraService?.dispose(),
            () => this._fotosLiveCastAppStateSub?.remove(),
            () => this._fotosLiveCastService?.dispose(),
            () => this._fotosLiveCastSignalingStop?.(),
            () => this._fotosMediaStreamService?.stop(),
            () => this._nativeRangeServer?.dispose(),
            () => this._fotosMediaLibrarySync?.dispose(),
            () => this.discoveryCollectionAdapter?.shutdown(),
            () => this.connectionsStateUnsubscribe?.(),
            () => this.settingsUnsubscribe?.(),
            () => this.directTransports?.stop(),
            () => this.modules.get('glue')?.detachUnifiedDiscovery?.(),
            () => this.moduleRegistry?.shutdownAll(),
        ]) {
            try { await cleanup(); } catch (error) { errors.push(error); }
        }
        this.connectionsStateUnsubscribe = null;
        this.settingsUnsubscribe = null;
        this.discoveryCollectionAdapter = null;
        this.directTransports = null;
        this.initialized = false;
        this.runtimeCoreInitialized = false;
        this.moduleRegistry = null;
        this.modules.clear();
        this._settingsStorage = null;
        this._settingsPlan = null;
        this._secretsPlan = null;
        this._devicesPlan = null;
        this._fotosMediaLibrarySync = null;
        this._fotosMediaStreamService = null;
        this._fotosLiveCastService = null;
        this._fotosLiveCastSignalingStop = null;
        this._fotosLiveCastAppStateSub = null;
        this._fotosEsp32CameraService = null;
        this._fotosEsp32CameraAppStateSub = null;
        this._networkReconnectAppStateSub = null;
        this._fotosLiveFeedManager = null;
        this._nativeRangeServer = null;
        this.lastDiscoveryEnabled = null;
        this.pendingDiscoveryEnabledPromise = null;
        if (errors.length) throw new AggregateError(errors, 'Fotos runtime shutdown failed');
        console.log('[Model] Shutdown complete');
    }

    // --- Core Module ---
    get leuteModel() { return this.modules.get('core').leuteModel; }
    get channelManager() { return this.modules.get('core').channelManager; }
    get topicModel() { return this.modules.get('core').topicModel; }
    get connections() { return this.modules.get('connection').connectionsModel; }
    get settings() { return this.modules.get('core').settings; }
    /** Topic update events from CoreModule - emits topicId when messages change (via CHUM or local) */

    // --- Trust Module ---
    get trustModel() { return this.modules.get('trust').trustModel; }
    get trustPlan() { return this.modules.get('trust').trustPlan; }
    get personalTrustModel() { return this.modules.get('personalTrust')?.model; }

    get chatPlan() { return this.modules.get('chat')?.chatPlan; }
    get contactsPlan() { return this.modules.get('chat')?.contactsPlan; }

    // --- Connection Module ---
    get connectionPlan() { return this.modules.get('connection')?.connectionPlan; }
    get groupChatPlan() { return this.modules.get('connection')?.groupChatPlan; }
    get discoveryService() { return this.modules.get('connection')?.discoveryService; }
    get glueModule() { return this.modules.get('glue'); }

    // --- Device Module ---
    get devicePlan() { return this.modules.get('device')?.devicePlan; }

    // --- Instance Module ---
    get instanceRegistryPlan() { return this.modules.get('instance')?.instanceRegistryPlan; }

    get platformCapabilities(): FotosPlatformCapabilities {
        return this.currentPlatformCapabilities;
    }

    // --- Discovery Collection ---
    get discoveryCollection(): DiscoveryCollectionAdapter | null {
        return this.discoveryCollectionAdapter;
    }

    // --- Settings Storage ---
    get instanceSettingsStorage(): InstanceSettingsStorage | undefined {
        return this._settingsStorage ?? undefined;
    }

    // --- Settings Plan ---
    get settingsPlan(): SettingsPlan | undefined {
        return this._settingsPlan ?? undefined;
    }

    get secretsPlan(): SecretsPlan | undefined {
        return this._secretsPlan ?? undefined;
    }

    get devicesPlan(): DevicesPlan | undefined {
        return this._devicesPlan ?? undefined;
    }

    get fotosMediaLibrarySync(): FotosMediaLibrarySync | null {
        if (!this.initialized) {
            return null;
        }

        if (!this._fotosMediaLibrarySync) {
            this._fotosMediaLibrarySync = new FotosMediaLibrarySync({
                calculateIdHashOfObj: async (obj) => await calculateIdHashOfObj(obj as any) as string,
                getObjectByIdHash: async (idHash) => await getObjectByIdHash(idHash as any),
                storeVersionedObject: async (obj) => await storeVersionedObject(obj as any) as any,
                getInstanceId: () => this.instanceId,
                getOwnerId: () => this.ownerId,
            });
        }

        return this._fotosMediaLibrarySync;
    }

    get fotosMediaStreamService(): FotosMediaStreamService | null {
        if (!this.initialized) return null;
        if (!this._fotosMediaStreamService) {
            this.startFotosMediaStreaming();
        }
        return this._fotosMediaStreamService;
    }

    get fotosLiveCastService(): FotosLiveCastService | null {
        if (!this.initialized) return null;
        return this._fotosLiveCastService;
    }

    async startLiveCast(request: StartLiveCastRequest): Promise<string> {
        if (!this._fotosLiveCastService) {
            this.startFotosLiveCasting();
        }
        const service = this._fotosLiveCastService;
        if (!service) {
            throw new Error('Live casting is unavailable while Fotos is starting.');
        }
        if (!service.canReachPeer(request.peerPersonId, request.peerInstanceId)) {
            await this.ensureFotosPeerConnection(request.peerPersonId);
        }
        return await service.startCast(request);
    }

    async stopLiveCast(): Promise<void> {
        await this._fotosLiveCastService?.stopCast();
    }

    getLiveCastSnapshot(): FotosLiveCastSnapshot {
        return this._fotosLiveCastService?.getSnapshot() ?? {
            state: 'idle',
            audioEnabled: true,
            muted: false,
            facingMode: 'environment',
        };
    }

    get fotosEsp32CameraService(): FotosEsp32CameraService | null {
        if (!this.initialized || !this.instanceId) return null;
        if (!this._fotosEsp32CameraService) {
            const localId = String(this.instanceId);
            const pubkeyHex = localId.replace(/[^0-9a-f]/gi, '').padEnd(64, '0').slice(0, 64);
            this._fotosEsp32CameraService = new FotosEsp32CameraService({
                localDeviceId: `fotos-expo-${localId.slice(0, 12)}`,
                localPubkeyHex: pubkeyHex,
            });
            this._fotosEsp32CameraAppStateSub = AppState.addEventListener('change', nextState => {
                if (nextState === 'background' && this._fotosEsp32CameraService?.getSnapshot().state !== 'idle') {
                    void this._fotosEsp32CameraService?.stop();
                }
            });
        }
        return this._fotosEsp32CameraService;
    }

    getEsp32CameraSnapshot(): FotosEsp32CameraSnapshot {
        return this._fotosEsp32CameraService?.getSnapshot() ?? IDLE_ESP32_CAMERA_SNAPSHOT;
    }

    get fotosLiveFeedManager(): FotosLiveFeedManager {
        if (!this._fotosLiveFeedManager) {
            const ingestService = new FotosLiveStreamIngestService({
                getOwnerId: () => this.ownerId ?? undefined,
                exporter: {
                    exportStill: async (_feedId, timestampMs) => {
                        const native = getFotosEsp32CameraNativeModule();
                        if (!native?.exportStagedStill) {
                            throw new Error('Native live stream still export is unavailable on this device.');
                        }
                        return await native.exportStagedStill(timestampMs);
                    },
                    exportClip: async (_feedId, startMs, endMs) => {
                        const native = getFotosEsp32CameraNativeModule();
                        if (!native?.exportStagedClip) {
                            throw new Error('Native live stream clip export is unavailable on this device.');
                        }
                        return await native.exportStagedClip(startMs ?? null, endMs ?? null);
                    },
                },
            });
            this._fotosLiveFeedManager = new FotosLiveFeedManager({
                getEsp32Service: () => this.fotosEsp32CameraService,
                getLiveCastService: () => this.fotosLiveCastService,
                resolvePeerName: id => this._knownPeerNames.get(id) ?? 'Paired device',
                startPeerCast: request => this.startLiveCast(request),
                onPreparePeerConnectivity: () => {
                    void this.wakeOfflineTrustedLivePeers();
                },
                onSupplyStateChanged: immediate => this.schedulePublishLiveStreamSupplies(immediate ? 0 : 150),
                onSetRemoteWatch: async (supplierPersonId, _streamId, _mode, demand) => {
                    const owner = this.ownerId;
                    if (!owner || !/^[a-f0-9]{64}$/.test(supplierPersonId)) return;
                    const updatedAt = Date.now();
                    const sentDirect = this.sendLiveStateFrameToPeer(
                        supplierPersonId,
                        'fotos:live-demand',
                        'fotos.live-demand.v1',
                        demand,
                        updatedAt,
                    );
                    const persistPromise = publishFotosLiveStreamDemandForPeer({
                        ownerPersonId: owner,
                        supplierPersonId,
                        audience: demand.audience,
                        watches: demand.watches,
                        now: updatedAt,
                    });
                    if (sentDirect) {
                        void persistPromise.catch(error => {
                            console.warn(`[Model] Background live demand persist failed for ${supplierPersonId.slice(0, 8)}:`, error);
                        });
                    } else {
                        await persistPromise;
                        if (demand.watches.some(w => w.mode === 'watch')) {
                            void this.ensureFotosPeerConnection(supplierPersonId);
                        }
                    }
                },
                stagingCache: {
                    configure: async (feedId, streamId, mode, maxBytes, maxDurationMs) => {
                        const native = getFotosEsp32CameraNativeModule();
                        if (!native?.configureStagingCache) return null;
                        return await native.configureStagingCache(
                            feedId,
                            streamId,
                            mode,
                            maxBytes,
                            maxDurationMs ?? null,
                        );
                    },
                    discard: async () => {
                        const native = getFotosEsp32CameraNativeModule();
                        await native?.discardStagingCache?.();
                    },
                    subscribeIndex: listener => {
                        const native = getFotosEsp32CameraNativeModule();
                        if (!native?.addListener) return () => {};
                        const sub = native.addListener('onEsp32StagingCacheIndex', listener);
                        return () => sub.remove();
                    },
                },
                ingestSelection: (feed, selection) => ingestService.ingestSelection(feed, selection),
            });
        } else {
            this._fotosLiveFeedManager.attachTransportListeners();
        }
        return this._fotosLiveFeedManager;
    }

    async ingestLiveStreamSelection(
        feedId: string,
        selection: LiveIngestSelection,
    ): Promise<FotosLiveStreamIngestResult> {
        return await this.fotosLiveFeedManager.ingestFeedSelection(feedId, selection);
    }

    getLiveFeedManagerSnapshot(): FotosLiveFeedManagerSnapshot {
        return this.fotosLiveFeedManager.getSnapshot();
    }

    async discoverEsp32Cameras(timeoutMs = 2200): Promise<DirectEsp32CameraEndpoint[]> {
        const service = this.fotosEsp32CameraService;
        if (!service) return [];
        const endpoints = await service.discover(timeoutMs);
        this._fotosLiveFeedManager?.ingestDiscoveredEsp32Endpoints(endpoints);
        return endpoints;
    }

    async openDirectEsp32Camera(demand?: DirectEsp32CameraDemand): Promise<void> {
        const service = this.fotosEsp32CameraService;
        if (!service) {
            throw new Error('Live camera streaming is unavailable while Fotos is starting.');
        }
        await this.stopLiveCast();
        await service.openBestCamera(demand);
    }

    async connectDirectEsp32Camera(
        endpoint: DirectEsp32CameraEndpoint,
        demand?: DirectEsp32CameraDemand,
    ): Promise<void> {
        const service = this.fotosEsp32CameraService;
        if (!service) {
            throw new Error('Live camera streaming is unavailable while Fotos is starting.');
        }
        await this.stopLiveCast();
        await service.connect(endpoint, demand);
    }

    async configureDirectEsp32Camera(config: DirectEsp32CameraConfig | null): Promise<boolean> {
        const service = this.fotosEsp32CameraService;
        if (!service) return false;
        return await service.applyManualConfig(config);
    }

    async stopDirectEsp32Camera(): Promise<void> {
        await this._fotosEsp32CameraService?.stop();
    }

    private startFotosLiveCasting(): void {
        if (!this.initialized || this._fotosLiveCastService || !this.instanceId) return;
        try {
            let service!: FotosLiveCastService;
            const signaling = startLiveStreamSignaling(
                async (peer, message) => {
                    await service.plan.receive(peer, message);
                },
                connectionId => {
                    this.removeLiveSignalPeer(connectionId);
                    void service.plan.peerClosed(connectionId).catch(console.error);
                },
                {
                    opened: peer => {
                        this.addLiveSignalPeer(peer);
                        void this.pushLiveSupplyDirectlyOnPeerOpened(peer);
                    },
                    receive: (peer, message) => {
                        this.handleIncomingLiveStateSignal(peer, message);
                    },
                },
            );
            this._liveSignalSendState = signaling.sendStateSignal;
            service = new FotosLiveCastService(signaling, {
                localInstanceId: String(this.instanceId),
                resolvePeerInstanceId: (peerPersonId, preferredInstanceId) => {
                    const lanes = getActiveChumSyncOptions()
                        .filter(opt => String(opt.remotePersonId ?? '') === peerPersonId && opt.remoteInstanceId)
                        .sort((a, b) => (b.routePriority ?? 0) - (a.routePriority ?? 0) || a.connection.connId - b.connection.connId);
                    if (preferredInstanceId) {
                        const exact = lanes.find(opt => String(opt.remoteInstanceId) === preferredInstanceId);
                        if (exact?.remoteInstanceId) return String(exact.remoteInstanceId);
                    }
                    return lanes[0]?.remoteInstanceId ? String(lanes[0].remoteInstanceId) : undefined;
                },
                loadWebRtcRuntime: async (): Promise<NativeWebRtcRuntime> => {
                    await this.directTransports?.prepareWebRTC();
                    const webrtc = await import('react-native-webrtc') as unknown as {
                        registerGlobals?: () => void;
                        RTCPeerConnection: NativeWebRtcRuntime['RTCPeerConnection'];
                        RTCSessionDescription?: NativeWebRtcRuntime['RTCSessionDescription'];
                        MediaStream?: NativeWebRtcRuntime['MediaStream'];
                        RTCRtpSender?: {getCapabilities?: (kind: string) => {codecs?: Array<{mimeType: string}>} | null};
                    };
                    webrtc.registerGlobals?.();
                    return {
                        RTCPeerConnection: webrtc.RTCPeerConnection,
                        RTCSessionDescription: webrtc.RTCSessionDescription,
                        MediaStream: webrtc.MediaStream,
                        getVideoCodecCapabilities: () => webrtc.RTCRtpSender?.getCapabilities?.('video')?.codecs,
                    };
                },
                acquireLocalStream: async ({audio, facingMode, sourceKind, maxWidth, maxHeight, maxFrameRate}): Promise<NativeMediaStream> => {
                    await this.directTransports?.prepareWebRTC();
                    const webrtc = await import('react-native-webrtc') as unknown as {
                        mediaDevices: {
                            getUserMedia: (constraints: Record<string, unknown>) => Promise<NativeMediaStream>;
                        };
                    };
                    if (sourceKind === 'local-microphone') {
                        return await webrtc.mediaDevices.getUserMedia({audio: true, video: false});
                    }
                    const width = maxWidth ?? 1280;
                    const height = maxHeight ?? 720;
                    const fps = maxFrameRate ?? 30;
                    return await webrtc.mediaDevices.getUserMedia({
                        audio,
                        video: {
                            facingMode,
                            width: {ideal: width, max: Math.max(width, 1920)},
                            height: {ideal: height, max: Math.max(height, 1080)},
                            frameRate: {ideal: fps, max: Math.max(fps, 30)},
                        },
                    });
                },
            });
            this._fotosLiveCastService = service;
            this._fotosLiveFeedManager?.attachTransportListeners();
            this.startLiveStreamSupplyDemandSync();
            this._fotosLiveCastSignalingStop = () => {
                this._liveSignalSendState = null;
                this._liveSignalPeersByPerson.clear();
                signaling.stop();
            };
            this._fotosLiveCastAppStateSub = AppState.addEventListener('change', nextState => {
                if (nextState === 'background' && this._fotosLiveCastService?.getSnapshot().state !== 'idle') {
                    void this._fotosLiveCastService?.stopCast();
                }
            });
        } catch (error) {
            console.warn('[Model] Live cast service unavailable:', error);
        }
    }

    private addLiveSignalPeer(peer: LiveStatePeer): void {
        const list = this._liveSignalPeersByPerson.get(peer.personId) ?? [];
        const filtered = list.filter(existing => existing.connectionId !== peer.connectionId);
        filtered.push(peer);
        this._liveSignalPeersByPerson.set(peer.personId, filtered);
    }

    private removeLiveSignalPeer(connectionId: number): void {
        for (const [personId, list] of this._liveSignalPeersByPerson.entries()) {
            const next = list.filter(existing => existing.connectionId !== connectionId);
            if (next.length === list.length) continue;
            if (next.length === 0) {
                this._liveSignalPeersByPerson.delete(personId);
                this._lastLiveDemandTimestampByPeer.delete(personId);
                this._latestLiveDemandByPeer.delete(personId);
                this._lastLiveSupplyTimestampByPeer.delete(personId);
                this._latestLiveSupplyByPeer.delete(personId);
            } else {
                this._liveSignalPeersByPerson.set(personId, next);
            }
            break;
        }
    }

    private sendLiveStateFrameToPeer(
        peerPersonId: string,
        streamId: 'fotos:live-supply' | 'fotos:live-demand',
        schema: 'fotos.live-supply.v1' | 'fotos.live-demand.v1',
        payload: FotosLiveStreamSupplyPayload | FotosLiveStreamDemandPayload,
        timestamp: number,
    ): boolean {
        const sendState = this._liveSignalSendState;
        const peers = this._liveSignalPeersByPerson.get(peerPersonId);
        if (!sendState || !peers || peers.length === 0) return false;
        const frame = {
            schema,
            sequence: ++this._liveSignalSeq,
            timestamp,
            payload,
        };
        const message = {
            type: 'state-frame' as const,
            streamId,
            frame,
        } as unknown as LiveStateSignal;
        for (const peer of peers) {
            void sendState(peer, message).catch(() => {
                // Older peers or closing lanes fall back cleanly to durable CHUM sync.
            });
        }
        return true;
    }

    private async pushLiveSupplyDirectlyOnPeerOpened(peer: LiveStatePeer): Promise<void> {
        const owner = this.ownerId;
        if (!this.initialized || !owner || peer.personId === owner) return;
        const peers = await this.listTrustedLivePeerIdentities();
        const identity = peers.find(candidate => candidate.personId === peer.personId);
        if (!identity) return;
        const manager = this.fotosLiveFeedManager;
        const feeds = manager.getSuppliedLocalFeedsForRecipient(identity);
        if (!feeds.some(feed => feed.state === 'live')) return;
        const deviceName = this.modelOptions.defaultInstanceName || 'Fotos iPhone';
        const payload: FotosLiveStreamSupplyPayload = {
            version: FOTOS_LIVE_STREAM_SYNC_VERSION,
            supplierPersonId: owner,
            ...(this.instanceId ? {supplierInstanceId: String(this.instanceId)} : {}),
            deviceName,
            feeds,
        };
        this.sendLiveStateFrameToPeer(peer.personId, 'fotos:live-supply', 'fotos.live-supply.v1', payload, Date.now());
    }

    private handleIncomingLiveStateSignal(peer: LiveStatePeer, message: LiveStateSignal): void {
        if (message.type !== 'state-frame' || !this.initialized || !this.ownerId) return;
        const frame = message.frame as unknown as {timestamp?: number; payload?: unknown};
        const ts = typeof frame?.timestamp === 'number' && Number.isFinite(frame.timestamp) ? frame.timestamp : Date.now();
        if (message.streamId === 'fotos:live-demand') {
            const demand = extractFotosLiveStreamDemand({
                $type$: 'RuntimeDemand',
                domain: FOTOS_LIVE_STREAM_SYNC_DOMAIN,
                metadata: frame?.payload,
            });
            if (!demand || demand.supplierPersonId !== this.ownerId) return;
            const prevTs = this._lastLiveDemandTimestampByPeer.get(peer.personId) ?? 0;
            if (ts < prevTs) return;
            this._lastLiveDemandTimestampByPeer.set(peer.personId, ts);
            this._latestLiveDemandByPeer.set(peer.personId, demand);
            console.log(
                `[Model] Direct live demand from ${peer.personId.slice(0, 8)}: watches=${demand.watches.map(w => `${w.streamId}:${w.mode}`).join(',') || 'none'}`,
            );
            void this.reconcileDirectPeerDemand(peer.personId, demand);
        } else if (message.streamId === 'fotos:live-supply') {
            const supply = extractFotosLiveStreamSupply({
                $type$: 'RuntimeSupply',
                domain: FOTOS_LIVE_STREAM_SYNC_DOMAIN,
                supplierPersonId: peer.personId,
                metadata: frame?.payload,
            });
            if (!supply || supply.supplierPersonId !== peer.personId) return;
            const prevTs = this._lastLiveSupplyTimestampByPeer.get(peer.personId) ?? 0;
            if (ts < prevTs) return;
            this._lastLiveSupplyTimestampByPeer.set(peer.personId, ts);
            this._latestLiveSupplyByPeer.set(peer.personId, supply);
            this.fotosLiveFeedManager.setPeerLiveSupply(peer.personId, supply);
        }
    }

    private async reconcileDirectPeerDemand(
        peerPersonId: string,
        demand: FotosLiveStreamDemandPayload,
    ): Promise<void> {
        if (!this.initialized || !this.ownerId) return;
        const peers = await this.listTrustedLivePeerIdentities();
        const identity = peers.find(candidate => candidate.personId === peerPersonId);
        if (!identity) return;
        const manager = this.fotosLiveFeedManager;
        manager.setKnownPeers(peers);
        const plan = await manager.reconcileIncomingPeerDemand(identity, demand);
        if (demand.watches.length > 0 || plan.stop.length > 0) {
            console.log(
                `[Model] Reconciled live demand from ${identity.name ?? peerPersonId.slice(0, 8)} (${peerPersonId.slice(0, 8)}): watches=${demand.watches.map(w => `${w.streamId}:${w.mode}`).join(',') || 'none'} start=${plan.start.length} prompt=${plan.prompt.length} stop=${plan.stop.length}`,
            );
        }
    }

    private startLiveStreamSupplyDemandSync(): void {
        if (this._liveStreamSyncStop || !this.initialized) return;
        const stopVersioned = onVersionedObj.addListener(({obj}) => {
            if (
                (obj.$type$ !== 'RuntimeDemand' && obj.$type$ !== 'RuntimeSupply')
                || (obj as any).domain !== FOTOS_LIVE_STREAM_SYNC_DOMAIN
            ) {
                return;
            }
            const owner = this.ownerId;
            if (!owner) return;
            const updatedAt = typeof (obj as any).updatedAt === 'number' ? (obj as any).updatedAt : 0;
            if (obj.$type$ === 'RuntimeDemand') {
                const demanderId = typeof (obj as any).demanderPersonId === 'string' ? (obj as any).demanderPersonId.trim() : '';
                if (!demanderId || demanderId === owner) return;
                const demand = extractFotosLiveStreamDemand(obj);
                if (!demand || demand.supplierPersonId !== owner) return;
                const prevTs = this._lastLiveDemandTimestampByPeer.get(demanderId) ?? 0;
                if (updatedAt > 0 && updatedAt <= prevTs && this._latestLiveDemandByPeer.has(demanderId)) return;
                if (updatedAt > prevTs) this._lastLiveDemandTimestampByPeer.set(demanderId, updatedAt);
                this._latestLiveDemandByPeer.set(demanderId, demand);
                void this.reconcileDirectPeerDemand(demanderId, demand);
                return;
            }
            const supplierId = typeof (obj as any).supplierPersonId === 'string' ? (obj as any).supplierPersonId.trim() : '';
            if (!supplierId || supplierId === owner) return;
            const supply = extractFotosLiveStreamSupply(obj);
            if (!supply) return;
            const prevTs = this._lastLiveSupplyTimestampByPeer.get(supplierId) ?? 0;
            if (updatedAt > 0 && updatedAt <= prevTs && this._latestLiveSupplyByPeer.has(supplierId)) return;
            if (updatedAt > prevTs) this._lastLiveSupplyTimestampByPeer.set(supplierId, updatedAt);
            this._latestLiveSupplyByPeer.set(supplierId, supply);
            this.fotosLiveFeedManager.setPeerLiveSupply(supplierId, supply);
        });
        const stopChumBatch = onChumImportBatch.addListener(({batch}) => {
            if (batch.imported.some(item => item.type === 'RuntimeDemand' || item.type === 'RuntimeSupply')) {
                void this.reconcileLiveStreamSyncForTrustedPeers();
            }
        });
        const stopChumStart = onChumStart.addListener(options => {
            const peerId = options?.remotePersonId ? String(options.remotePersonId).trim() : undefined;
            this._fotosLiveFeedManager?.clearFulfillmentCooldowns(peerId);
            this.schedulePublishLiveStreamSupplies(100);
            void this.reconcileLiveStreamSyncForTrustedPeers();
        });
        const stopChumEnd = onChumEnd.addListener(() => {
            void this.reconcileLiveStreamSyncForTrustedPeers();
        });
        const stopConnections = this.onConnectionsChanged.listen(() => {
            this.schedulePublishLiveStreamSupplies(250);
            void this.reconcileLiveStreamSyncForTrustedPeers();
        });
        const stopContacts = this.onContactsChanged.listen(() => {
            this._cachedTrustedLivePeers = null;
            this.schedulePublishLiveStreamSupplies(250);
        });
        this._liveStreamSyncStop = () => {
            stopVersioned();
            stopChumBatch();
            stopChumStart();
            stopChumEnd();
            stopConnections();
            stopContacts();
        };
        this.schedulePublishLiveStreamSupplies(400);
        void this.reconcileLiveStreamSyncForTrustedPeers();
    }

    private schedulePublishLiveStreamSupplies(delayMs = 150): void {
        if (!this.initialized || !this.ownerId) return;
        if (this._liveStreamSupplyTimer) {
            clearTimeout(this._liveStreamSupplyTimer);
            this._liveStreamSupplyTimer = null;
        }
        if (delayMs <= 0) {
            void this.publishLiveStreamSuppliesToTrustedPeers();
            return;
        }
        this._liveStreamSupplyTimer = setTimeout(() => {
            this._liveStreamSupplyTimer = null;
            void this.publishLiveStreamSuppliesToTrustedPeers();
        }, delayMs);
    }

    private async listTrustedLivePeerIdentities(forceRefresh = false): Promise<FotosLivePeerIdentity[]> {
        if (!forceRefresh && this._cachedTrustedLivePeers) {
            return this._cachedTrustedLivePeers;
        }
        const peers = await this.listTrustedFotosPeers().catch(() => []);
        const identities: FotosLivePeerIdentity[] = [];
        for (const peer of peers) {
            this._knownPeerNames.set(peer.id, peer.name);
            identities.push({
                personId: peer.id,
                name: peer.name,
                // All personal-trust paired Fotos devices (e.g. own Fire TV / Mac / iPad)
                // belong to the owner's IoM trust circle.
                isIom: true,
            });
        }
        this._cachedTrustedLivePeers = identities;
        return identities;
    }

    private async wakeOfflineTrustedLivePeers(): Promise<void> {
        if (!this.initialized || !this.ownerId) return;
        const peers = await this.listTrustedLivePeerIdentities();
        const activePeerIds = new Set(
            getActiveChumSyncOptions()
                .map(lane => String(lane.remotePersonId ?? '').trim())
                .filter(Boolean),
        );
        for (const peer of peers) {
            if (!activePeerIds.has(peer.personId)) {
                void this.ensureFotosPeerConnection(peer.personId);
            }
        }
    }

    async publishLiveStreamSuppliesToTrustedPeers(): Promise<void> {
        const owner = this.ownerId;
        if (!this.initialized || !owner) return;
        const manager = this.fotosLiveFeedManager;
        const peers = await this.listTrustedLivePeerIdentities();
        manager.setKnownPeers(peers);
        const deviceName = this.modelOptions.defaultInstanceName || 'Fotos iPhone';
        const activePeerIds = new Set(
            getActiveChumSyncOptions()
                .map(lane => String(lane.remotePersonId ?? '').trim())
                .filter(Boolean),
        );

        let publishedAnyLive = false;
        for (const peer of peers) {
            const feeds = manager.getSuppliedLocalFeedsForRecipient(peer);
            const liveCount = feeds.filter(feed => feed.state === 'live').length;
            if (liveCount > 0) publishedAnyLive = true;
            const digest = JSON.stringify({
                deviceName,
                feeds: feeds.map(({updatedAt: _ignored, ...stable}) => stable),
            });
            const hasActiveLane = activePeerIds.has(peer.personId);
            if (this._lastPublishedLiveSupplyDigestByPeer.get(peer.personId) === digest) {
                if (liveCount > 0 && !hasActiveLane) {
                    void this.ensureFotosPeerConnection(peer.personId);
                }
                continue;
            }
            const updatedAt = Date.now();
            const supplyPayload: FotosLiveStreamSupplyPayload = {
                version: FOTOS_LIVE_STREAM_SYNC_VERSION,
                supplierPersonId: owner,
                ...(this.instanceId ? {supplierInstanceId: String(this.instanceId)} : {}),
                deviceName,
                feeds,
            };
            const sentDirect = this.sendLiveStateFrameToPeer(
                peer.personId,
                'fotos:live-supply',
                'fotos.live-supply.v1',
                supplyPayload,
                updatedAt,
            );
            this._lastPublishedLiveSupplyDigestByPeer.set(peer.personId, digest);
            console.log(
                `[Model] Published live stream supply to ${peer.name} (${peer.personId.slice(0, 8)}): feeds=${feeds.length} live=${liveCount} direct=${sentDirect}`,
            );
            const persistPromise = publishFotosLiveStreamSupplyForPeer({
                ownerPersonId: owner,
                recipientPersonId: peer.personId,
                supplierInstanceId: this.instanceId ? String(this.instanceId) : undefined,
                deviceName,
                feeds,
                now: updatedAt,
            });
            if (sentDirect) {
                void persistPromise.catch(error => {
                    this._lastPublishedLiveSupplyDigestByPeer.delete(peer.personId);
                    console.warn(`[Model] Failed to persist live stream supply to ${peer.personId.slice(0, 8)}:`, error);
                });
            } else {
                try {
                    await persistPromise;
                    if (!hasActiveLane) {
                        void this.ensureFotosPeerConnection(peer.personId);
                    }
                } catch (error) {
                    this._lastPublishedLiveSupplyDigestByPeer.delete(peer.personId);
                    console.warn(`[Model] Failed to publish live stream supply to ${peer.personId.slice(0, 8)}:`, error);
                }
            }
        }
        if (publishedAnyLive) {
            void this.reconcileLiveStreamSyncForTrustedPeers();
        }
    }

    async reconcileLiveStreamSyncForTrustedPeers(): Promise<void> {
        const owner = this.ownerId;
        if (!this.initialized || !owner) return;
        this._liveStreamReconcileDirty = true;
        if (this._liveStreamReconcileActive) return this._liveStreamReconcileActive;
        const run = (async () => {
            while (this._liveStreamReconcileDirty && this.initialized && this.ownerId) {
                this._liveStreamReconcileDirty = false;
                const currentOwner = this.ownerId;
                const manager = this.fotosLiveFeedManager;
                const peers = await this.listTrustedLivePeerIdentities();
                manager.setKnownPeers(peers);

                const activePeerIds = new Set(
                    getActiveChumSyncOptions()
                        .map(lane => String(lane.remotePersonId ?? '').trim())
                        .filter(Boolean),
                );

                for (const peer of peers) {
                    const isOnline = activePeerIds.has(peer.personId);
                    if (!isOnline) {
                        this._latestLiveSupplyByPeer.delete(peer.personId);
                        this._lastLiveSupplyTimestampByPeer.delete(peer.personId);
                        this._latestLiveDemandByPeer.delete(peer.personId);
                        this._lastLiveDemandTimestampByPeer.delete(peer.personId);
                        manager.setPeerLiveSupply(peer.personId, null);
                        continue;
                    }
                    const cachedSupply = this._latestLiveSupplyByPeer.get(peer.personId);
                    const cachedDemand = this._latestLiveDemandByPeer.get(peer.personId);
                    const [remoteSupply, remoteDemand] = await Promise.all([
                        cachedSupply !== undefined
                            ? Promise.resolve(cachedSupply)
                            : readPeerFotosLiveStreamSupply({ownerPersonId: currentOwner, peerPersonId: peer.personId}),
                        cachedDemand !== undefined
                            ? Promise.resolve(cachedDemand)
                            : readPeerFotosLiveStreamDemand({ownerPersonId: currentOwner, peerPersonId: peer.personId}),
                    ]);
                    if (remoteSupply && cachedSupply === undefined) {
                        this._latestLiveSupplyByPeer.set(peer.personId, remoteSupply);
                    }
                    if (remoteDemand && cachedDemand === undefined) {
                        this._latestLiveDemandByPeer.set(peer.personId, remoteDemand);
                    }
                    manager.setPeerLiveSupply(peer.personId, remoteSupply);
                    if (remoteDemand) {
                        const plan = await manager.reconcileIncomingPeerDemand(peer, remoteDemand);
                        if (remoteDemand.watches.length > 0) {
                            console.log(
                                `[Model] Reconciled live demand from ${peer.name} (${peer.personId.slice(0, 8)}): watches=${remoteDemand.watches.map(w => `${w.streamId}:${w.mode}`).join(',')} start=${plan.start.length} prompt=${plan.prompt.length} stop=${plan.stop.length}`,
                            );
                        }
                    }
                }
            }
        })().finally(() => {
            if (this._liveStreamReconcileActive === run) {
                this._liveStreamReconcileActive = null;
            }
        });
        this._liveStreamReconcileActive = run;
        return run;
    }

    /**
     * Bind the on-demand media lease service to authenticated CHUM lanes.
     * Opens stay fail-closed (`busy`) until the native loopback range server
     * lands; lane attach/detach and share-revoke fan-out work from day one.
     */
    private startFotosMediaStreaming(): void {
        if (!this.initialized || this._fotosMediaStreamService) return;
        try {
            const owner = this.ownerId;
            const sync = this.fotosMediaLibrarySync;
            if (!owner) throw new Error('Fotos owner is unavailable.');
            if (!sync) throw new Error('Fotos library sync is unavailable.');
            const service = new FotosMediaStreamService({
                lanes: createExpoChumLaneSource({
                    active: () => getActiveChumSyncOptions(),
                    onStart: listener => onChumStart.addListener(listener),
                    onEnd: listener => onChumEnd.addListener(listener),
                }),
                authorize: (peerPersonId, contentHash) =>
                    this.authorizeFotosStreamContent(owner, contentHash, peerPersonId),
                findEntry: hash => this.findFotosStreamEntry(hash),
                resolveOriginal: async entry => {
                    const resolved = await sync.resolveOriginalFile(entry, false);
                    return {
                        fileUri: resolved.uri,
                        mime: entry.mime,
                        byteSize: resolved.byteSize,
                        cleanup: resolved.cleanup,
                    };
                },
                rangeServer: {
                    serve: (...args) => this.nativeRangeServer().then(native => native.serve(...args)),
                    revoke: async port => {
                        try {
                            await (await this.nativeRangeServer()).revoke(port);
                        } catch {
                            // Fail-closed: the token is already dropped, so no
                            // further bytes serve even if revoke races a boot.
                        }
                    },
                },
            });
            service.start();
            this._fotosMediaStreamService = service;
            this.startFotosLiveCasting();
        } catch (error) {
            console.warn('[Model] Media stream service unavailable:', error);
        }
    }

    /**
     * Native loopback range server, created once. Throws while the
     * `FotosRangeServer` Expo module is not installed (e.g. an older build),
     * so every lease open stays fail-closed until the native glue ships.
     */
    private async nativeRangeServer(): Promise<ReturnType<typeof createNativeRangeServer>> {
        if (!this._nativeRangeServer) {
            const nativeModule = requireOptionalNativeModule(
                'FotosRangeServer') as unknown as FotosRangeServerNativeModule | undefined;
            if (!nativeModule) {
                throw new Error('Loopback range server is unavailable: the FotosRangeServer native module is not installed');
            }
            const service = this._fotosMediaStreamService;
            if (!service) throw new Error('Media stream service is unavailable');
            this._nativeRangeServer = createNativeRangeServer(
                nativeModule, service.httpStore, service.readBytes, service.resolveFileUri);
        }
        return this._nativeRangeServer;
    }

    private async authorizeFotosStreamContent(
        owner: string,
        contentHash: string,
        peerPersonId: string,
    ): Promise<string | null> {
        const sync = this.fotosMediaLibrarySync;
        if (!sync) return null;
        try {
            const manifest = await sync.getOwnedFotosManifest(owner);
            return await findAuthorizingCollectionScopeForContent(
                owner as SHA256IdHash<Person>, manifest as FotosManifest,
                contentHash, peerPersonId as SHA256IdHash<Person>);
        } catch {
            return null;
        }
    }

    private async findFotosStreamEntry(contentHash: string): Promise<FotosEntry | undefined> {
        try {
            const idHash = await calculateIdHashOfObj({$type$: 'FotosEntry', contentHash});
            const stored = await getObjectByIdHash(idHash as SHA256IdHash<FotosEntry>);
            if (stored?.obj?.$type$ === 'FotosEntry') return stored.obj as FotosEntry;
            return undefined;
        } catch {
            return undefined;
        }
    }

    async getPersistedPhotoLibrarySyncStatus(): Promise<FotosPhotoLibraryPersistedStatus | null> {
        const service = this.fotosMediaLibrarySync;
        if (!service) {
            return null;
        }

        return service.getPersistedLibrarySyncStatus();
    }

    async syncPhotoLibrary(options?: FotosPhotoLibrarySyncOptions): Promise<FotosPhotoLibrarySyncSummary> {
        const service = this.fotosMediaLibrarySync;
        if (!service) {
            throw new Error('[Model] Photo-library sync is unavailable before runtime initialization');
        }

        let resolvedOptions = options;
        if (options?.mode === 'auto' && options.sharePolicy === undefined) {
            const section = await this._settingsPlan
                ?.getSection({ moduleId: FOTOS_SETTINGS_MODULE_ID })
                .catch(() => ({ values: {} }));
            resolvedOptions = {
                ...options,
                sharePolicy: readFotosAutoSharePolicy(
                    section?.values as Partial<FotosSettingsSectionValues> | undefined,
                ),
            };
        }

        return service.syncLibrary(resolvedOptions);
    }

    async syncRecentPhotoLibraryAssets(limit?: number): Promise<FotosPhotoLibrarySyncSummary> {
        const service = this.fotosMediaLibrarySync;
        if (!service) {
            throw new Error('[Model] Photo-library sync is unavailable before runtime initialization');
        }

        return service.syncRecentAssets(limit);
    }

    async syncPhotoLibraryAssetsById(
        assetIds: string[],
        allowNetworkAccess = false,
        options?: { ensureOriginals?: boolean; ensurePreviews?: boolean; skipAlbumSync?: boolean },
    ): Promise<FotosPhotoLibrarySyncSummary> {
        const service = this.fotosMediaLibrarySync;
        if (!service) {
            throw new Error('[Model] Photo-library sync is unavailable before runtime initialization');
        }

        return service.syncAssetIds(assetIds, allowNetworkAccess, options);
    }

    async sharePhotoLibraryAssetsById(
        assetIds: string[],
        allowNetworkAccess = false,
    ): Promise<FotosPhotoLibrarySyncSummary> {
        return this.syncPhotoLibraryAssetsById(assetIds, allowNetworkAccess, { ensureOriginals: true });
    }

    async getPendingSharedInboxStatus(): Promise<FotosShareInboxStatus> {
        const service = this.fotosMediaLibrarySync;
        if (!service) {
            throw new Error('[Model] Share inbox is unavailable before runtime initialization');
        }

        return service.getShareInboxStatus();
    }

    async importPendingSharedInbox(): Promise<FotosSharedFileImportSummary> {
        const service = this.fotosMediaLibrarySync;
        if (!service) {
            throw new Error('[Model] Share inbox is unavailable before runtime initialization');
        }

        return service.importPendingSharedInbox();
    }

    async addPhotosToCollection(
        contentHashes: readonly string[],
        target: {id: string} | {name: string},
    ) {
        const service = this.fotosMediaLibrarySync;
        if (!service) {
            throw new Error('Your Fotos library is unavailable.');
        }

        return service.addPhotosToCollection(contentHashes, target);
    }

    async listTrustedFotosPeers(): Promise<Array<{id: string; name: string; email?: string; trustLevel?: string}>> {
        const owner = this.ownerId;
        if (!this.initialized || !owner || !this.contactsPlan) throw new Error('Trusted contacts are unavailable.');

        // Fast path: read the in-memory PersonalTrustModel snapshot first so we only
        // resolve LeuteModel profiles for trusted peers instead of loading every
        // untrusted contact in storage.
        const personalTrust = this.personalTrustModel;
        const leuteModel = this.modules.get('core')?.leuteModel;
        if (personalTrust && typeof personalTrust.getPersonalTrustSnapshot === 'function' && leuteModel) {
            try {
                const snapshot = personalTrust.getPersonalTrustSnapshot({
                    owner: owner as SHA256IdHash<Person>,
                    scope: 'personal',
                });
                const trustedIds: string[] = [];
                for (const entry of snapshot) {
                    const id = String(entry?.subject ?? '');
                    if (
                        entry?.state !== 'effective'
                        || entry?.trustLevel !== 'trusted'
                        || !/^[a-f0-9]{64}$/.test(id)
                        || id === owner
                    ) {
                        continue;
                    }
                    trustedIds.push(id);
                }
                if (this.ownerId !== owner) throw new Error('Your Fotos account changed.');
                if (trustedIds.length === 0) {
                    return [];
                }
                const resolved = await Promise.all(trustedIds.map(async (id) => {
                    let name = id;
                    let email: string | undefined;
                    try {
                        const someone = await leuteModel.getSomeone(id as SHA256IdHash<Person>);
                        if (!someone) return null;
                        const profile = typeof someone.mainProfile === 'function'
                            ? await someone.mainProfile()
                            : someone.mainProfile;
                        if (profile) {
                            const personName = (profile as any).personDescriptions?.find(
                                (d: any) => d?.$type$ === 'PersonName' && typeof d?.name === 'string' && d.name.trim(),
                            );
                            if (personName?.name) {
                                name = personName.name.trim();
                            }
                            const endpoints = Array.isArray((profile as any).communicationEndpoints)
                                ? (profile as any).communicationEndpoints
                                : [];
                            const emailEp = endpoints.find(
                                (ep: any) => ep?.$type$ === 'Email' && typeof ep?.email === 'string' && ep.email.trim(),
                            );
                            if (emailEp?.email) {
                                email = emailEp.email.trim();
                            }
                        }
                        if (!email) {
                            const personObj = await getIdObject(id as SHA256IdHash<Person>).catch(() => null);
                            if (typeof (personObj as any)?.email === 'string' && (personObj as any).email.trim()) {
                                email = (personObj as any).email.trim();
                            }
                        }
                        if (name === id && email) {
                            name = email;
                        }
                    } catch {
                        // Fall back to personId if profile cannot be loaded.
                    }
                    return {
                        id,
                        name,
                        ...(email ? { email } : {}),
                        trustLevel: 'trusted',
                    };
                }));
                if (this.ownerId !== owner) throw new Error('Your Fotos account changed.');
                return resolved
                    .filter((peer): peer is NonNullable<typeof peer> => peer !== null)
                    .sort((a, b) => a.name.localeCompare(b.name));
            } catch (error) {
                if (error instanceof Error && error.message === 'Your Fotos account changed.') {
                    throw error;
                }
                // Fall back to ContactsPlan if PersonalTrustModel snapshot is unavailable.
            }
        }

        const result = await this.contactsPlan.getContactsWithTrust();
        if (!result.success || !result.data) throw new Error(result.error ?? 'Trusted contacts are unavailable.');
        if (this.ownerId !== owner) throw new Error('Your Fotos account changed.');
        const peers = new Map<string, {id: string; name: string; email?: string; trustLevel?: string}>();
        for (const contact of result.data) {
            const id = contact.personId;
            if (typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id) || id === owner
                || contact.trustLevel !== 'trusted' || contact.canSync !== true || contact.isAI) continue;
            peers.set(id, {
                id,
                name: contact.name || contact.email || id,
                ...(typeof contact.email === 'string' && contact.email.trim() ? { email: contact.email.trim() } : {}),
                trustLevel: contact.trustLevel,
            });
        }
        return [...peers.values()].sort((a, b) => a.name.localeCompare(b.name));
    }

    async shareFotosCollection(
        collectionId: string,
        peerId: string,
        onProgress?: (progress: FotosCollectionPreviewProgress) => void,
        options: {
            snapshotBlobPolicy?: FotosShareSnapshotBlobPolicy;
            assetIdHints?: Readonly<Record<string, string>>;
        } = {},
    ): Promise<void> {
        const service = this.fotosMediaLibrarySync;
        if (!service) throw new Error('Your Fotos library is unavailable.');
        await service.shareCollectionWithPeer(collectionId, peerId, async () => {
            if (!(await this.listTrustedFotosPeers()).some(peer => peer.id === peerId)) {
                throw new Error('This peer is no longer trusted to sync.');
            }
        }, {
            allowNetworkAccess: true,
            ...(onProgress ? {onProgress} : {}),
            ...(options.snapshotBlobPolicy ? {snapshotBlobPolicy: options.snapshotBlobPolicy} : {}),
            ...(options.assetIdHints ? {assetIdHints: options.assetIdHints} : {}),
        });
        // Route activation runs in the background so the UI never blocks once
        // the share certificate and manifest are durably committed.
        void this.publishFotosCollectionSupplyForPeer(peerId);
        void this.ensureFotosPeerConnection(peerId);
    }

    async publishFotosCollectionSupplyForPeer(
        peerId: string,
        collectionsOverride?: readonly Pick<FotosCollection, 'id' | 'name' | 'photoHashes'>[],
        nativeCounts?: ReadonlyMap<string, number>,
    ): Promise<void> {
        const owner = this.ownerId;
        const service = this.fotosMediaLibrarySync;
        if (!owner || !service || !/^[a-f0-9]{64}$/.test(peerId) || peerId === owner) return;
        try {
            let collections: readonly Pick<FotosCollection, 'id' | 'name' | 'photoHashes'>[] = collectionsOverride ?? [];
            if (!collectionsOverride) {
                const manifest = await service.getOwnedFotosManifest(owner);
                const loaded: FotosCollection[] = [];
                for (const ref of manifest.collections ?? []) {
                    try {
                        const obj = await getObject(ref) as FotosCollection | undefined;
                        if (obj?.$type$ === 'FotosCollection' && typeof obj.id === 'string') {
                            loaded.push(obj);
                        }
                    } catch {
                        // Ignore unreadable collection refs.
                    }
                }
                collections = loaded;
            }
            const approvedIds = collections.length > 0
                ? await service.listSharedCollectionIdsForPeer(collections.map(c => c.id), peerId)
                : new Set<string>();
            await publishFotosCollectionSupplyForPeer({
                ownerPersonId: owner,
                recipientPersonId: peerId,
                collections,
                approvedCollectionIds: approvedIds,
                nativeCounts,
            });
        } catch (error) {
            console.warn(`[Model] Failed to publish Fotos collection supply for peer ${peerId.substring(0, 8)}:`, error);
        }
    }

    async getPeerFotosCollectionDemand(peerId: string): Promise<FotosCollectionDemandPayload | null> {
        const owner = this.ownerId;
        if (!owner || !/^[a-f0-9]{64}$/.test(peerId) || peerId === owner) return null;
        return readPeerFotosCollectionDemand({
            ownerPersonId: owner,
            peerPersonId: peerId,
        });
    }

    async getNativeFotosAlbumSummaries(
        collectionIds?: readonly string[],
    ): Promise<ReadonlyMap<string, FotosNativeAlbumSummary>> {
        const service = this.fotosMediaLibrarySync;
        if (!service) return new Map();
        return service.getNativeAlbumSummaries(collectionIds);
    }

    async listSharedFotosCollectionsForPeer(collectionIds: readonly string[], peerId: string): Promise<Set<string>> {
        const service = this.fotosMediaLibrarySync;
        if (!service) return new Set();
        return service.listSharedCollectionIdsForPeer(collectionIds, peerId);
    }

    async revokeFotosCollectionForPeer(collectionId: string, peerId: string): Promise<void> {
        const service = this.fotosMediaLibrarySync;
        if (!service) throw new Error('Your Fotos library is unavailable.');
        await service.revokeCollectionForPeer(collectionId, peerId);
        await this._fotosMediaStreamService?.revokeForPeer(peerId, `collection:${collectionId}`);
        void this.publishFotosCollectionSupplyForPeer(peerId);
        void this.ensureFotosPeerConnection(peerId);
    }

    private async ensureFotosPeerConnection(peerId: string): Promise<void> {
        try {
            if (getActiveChumSyncOptions().some(opt => String(opt.remotePersonId ?? '') === peerId)) {
                return;
            }
            const connections = this.modules.get('connection')?.connectionsModel;
            if (!connections || connections.state?.currentState !== 'Initialised') return;
            await connections.ensureCommServerConnectionsActive?.();
            await connections.enableConnectionsToPerson(peerId as SHA256IdHash<Person>);
        } catch (error) {
            console.warn(`[Model] Failed to activate CHUM route for peer ${peerId.substring(0, 8)}:`, error);
        }
    }

    private ensureNetworkForegroundReconnectListener(): void {
        if (this._networkReconnectAppStateSub) return;
        let lastState: string = AppState.currentState;
        this._networkReconnectAppStateSub = AppState.addEventListener('change', nextState => {
            const resumed = nextState === 'active' && lastState !== 'active';
            lastState = nextState;
            if (!resumed || !this.initialized) return;
            const connections = this.modules.get('connection')?.connectionsModel;
            if (!connections || connections.state?.currentState !== 'Initialised') return;
            void Promise.resolve(connections.ensureCommServerConnectionsActive?.())
                .catch(error => console.warn('[Model] Failed to refresh incoming routes on foreground:', error))
                .finally(() => {
                    if (this.initialized) {
                        void this.enableTrustedFotosPeerConnections();
                    }
                });
        });
    }

    private scheduleTrustedFotosPeerConnections(): void {
        this.ensureNetworkForegroundReconnectListener();
        this.connectionsStateUnsubscribe?.();
        this.connectionsStateUnsubscribe = null;
        const connections = this.modules.get('connection')?.connectionsModel;
        if (!connections) return;
        if (connections.state?.currentState === 'Initialised') {
            void this.enableTrustedFotosPeerConnections();
            return;
        }
        if (typeof connections.state?.onEnterState === 'function') {
            const unsubscribe = connections.state.onEnterState((state: string) => {
                if (state !== 'Initialised') return;
                unsubscribe();
                if (this.connectionsStateUnsubscribe === unsubscribe) {
                    this.connectionsStateUnsubscribe = null;
                }
                void this.enableTrustedFotosPeerConnections();
            });
            this.connectionsStateUnsubscribe = unsubscribe;
        }
    }

    private async enableTrustedFotosPeerConnections(): Promise<void> {
        try {
            const connections = this.modules.get('connection')?.connectionsModel;
            if (!connections || connections.state?.currentState !== 'Initialised') return;
            const peers = await this.listTrustedFotosPeers();
            for (const peer of peers) {
                if (!this.initialized || connections.state?.currentState !== 'Initialised') break;
                if (typeof connections.connectionsEnabledToPerson === 'function'
                    && !connections.connectionsEnabledToPerson(peer.id as SHA256IdHash<Person>)) {
                    continue;
                }
                await this.ensureFotosPeerConnection(peer.id);
            }
        } catch (error) {
            console.warn('[Model] Failed to activate CHUM routes for trusted peers:', error);
        }
    }

}
