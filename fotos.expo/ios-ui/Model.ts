import { createFotosRuntimeModules } from './fotos-runtime-modules';
import { getFotosRuntimeRecipeConfig } from './fotos-runtime-recipes';
/** Fotos mobile runtime: identity, trust, connections, settings and gallery sync. */
import MultiUser from '@refinio/one.models/lib/models/Authenticator/MultiUser.js';
import { OEvent } from '@refinio/one.models/lib/misc/OEvent.js';

// ONE.core imports for StoryFactory and instance info
import { storeVersionedObject, getObjectByIdHash } from '@refinio/one.core/lib/storage-versioned-objects.js';
import { getObject, storeUnversionedObject } from '@refinio/one.core/lib/storage-unversioned-objects.js';
import { getOnlyLatestReferencingObjsHashAndId } from '@refinio/one.core/lib/reverse-map-query.js';
import type { SHA256IdHash } from '@refinio/one.core/lib/util/type-checks.js';
import type { Instance, Person } from '@refinio/one.core/lib/recipes.js';
import { onChumImportBatch } from '@refinio/one.core/lib/chum-sync.js';
import { getInstanceIdHash, getInstanceOwnerIdHash } from '@refinio/one.core/lib/instance.js';
import { createCryptoApiFromDefaultKeys } from '@refinio/one.core/lib/keychain/keychain.js';
import { calculateHashOfObj, calculateIdHashOfObj } from '@refinio/one.core/lib/util/object.js';

// Device management - Device.displayName is source of truth for mDNS name
import {
    DevicePlan,
    DevicesPlan,
    registerDevicesPlan,
    type Device,
} from '@refinio/device.core';

// Instance tracking - creates retroactive assemblies for Instance and Owner
import { InstancePlan } from '@vger/vger.core/plans/InstancePlan.js';

import { ModuleRegistry, initializeModuleGraph } from '@refinio/api/plan-system';

import { ExportPlan } from '@vger/vger.core/plans/ExportPlan.js';
import { registerDeviceSettings } from '@refinio/settings.devices';
import {
    glueEnrollmentInstanceKeyPairs,
    installMobileGlueEnrollment,
    type GlueEnrollmentReceipt,
} from '@glueone/auth.core/mobile';
import appConfig from '../app.json';
import {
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
import { registerFotosSettings } from './fotos-settings';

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
    private settingsUnsubscribe: (() => void) | null = null;
    private connectionsStateUnsubscribe: (() => void) | null = null;
    private lastDiscoveryEnabled: boolean | null = null;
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
        const discoveryEnabled = this.currentPlatformCapabilities.supportsLocalNetworkDiscovery
            ? await getPersistedDiscoveryEnabled({ settingsPlan: this._settingsPlan }) : false;
        this.lastDiscoveryEnabled = discoveryEnabled;
        const {modules, connection} = createFotosRuntimeModules(this.commServerUrl, this.webUrl);
        // ConnectionModule requires chat/group plans for pairing and group sync.
        // AI, memory, inference, agent and IMAP modules are not part of this graph.
        return initializeModuleGraph({
            registry: new ModuleRegistry(getGlobalOperationRegistry()),
            modules,
            supplies: {
                OneCore: this.runtimeCore,
                ExportPlan: new ExportPlan(),
                SettingsPlan: this._settingsPlan,
                SecretsPlan: this._secretsPlan,
                DevicesPlan: this._devicesPlan,
                SyncRules: new Map(this.fotosOneCoreConfig.syncRules),
                PostStoreImportBatch: onChumImportBatch,
            },
            storageFunction: storeVersionedObject,
            beforeInit: async registry => {
                this.onStartupProgress.emit('Preparing local transports…', 0.45);
                if (this.currentPlatformCapabilities.supportsUdpHandshake) {
                    const ownerId = getInstanceOwnerIdHash();
                    const instanceId = getInstanceIdHash();
                    if (!ownerId || !instanceId) throw new Error('Direct transports require a Fotos instance identity');
                    this.directTransports = await createFotosDirectTransports({
                        connection, ownerId, instanceId, commServerUrl: this.commServerUrl,
                        assertCurrent: () => {
                            if (this.ownerId !== ownerId || this.instanceId !== instanceId) {
                                throw new Error('Fotos direct transport identity was retired');
                            }
                        },
                    });
                    registry.supply('QuicVCProvider', this.directTransports.manager);
                    registry.supply('TransportMatcher', this.directTransports.matcher);
                }
                if (this.currentPlatformCapabilities.supportsLocalNetworkDiscovery) {
                    connection.setLocalDiscoveryProvider(
                        new iOSMDNSDiscoveryAdapter(await this.buildMDNSConfig()), discoveryEnabled);
                }
                this.onStartupProgress.emit('Initializing identity & trust…', 0.62);
            },
        });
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
        const secretsPlan = new SecretsPlan();
        const devicesPlan = new DevicesPlan({
            getDevicePlan: () => this.devicePlan,
            getOwnerPersonIdHash: () => this.ownerId as SHA256IdHash<Person> | undefined,
            getCurrentInstanceIdHash: () => this.instanceId as SHA256IdHash<Instance> | undefined,
            getCurrentDevicePlatform: () => 'mobile',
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
            chat: 'ChatModule',
            connection: 'ConnectionModule',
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
            instanceModule.setLocalInstance(
                this.instanceId as any,
                this.modelOptions.localInstancePlatform,
                ['settings', 'secrets', 'devices', 'connections', 'trust'],
                this.modelOptions.defaultDeviceDisplayName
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
        this.directTransports?.start(this.trustModel);
        this.wireConnectionEvents();
        this.wireDiscoverySettings();
    }

    /**
     * Non-critical post-init tasks run in the background after the UI opens.
     */
    private async runDeferredPostInit(instanceName?: string): Promise<void> {
        if (!this.initialized) return;
        console.log('[Model] Deferred post-init starting in background...');
        // Yield one macrotask so the Library tab paints before background networking starts.
        await new Promise(resolve => setTimeout(resolve, 0));
        if (!this.initialized) return;
        const connectionModule = this.modules.get('connection');
        if (typeof connectionModule?.startDeferredNetworking === 'function') {
            void connectionModule.startDeferredNetworking();
        }
        await this.createInstanceAssemblies(instanceName);
        if (!this.initialized) return;
        await this.initializeDiscoveryCollection();
        console.log('[Model] Deferred post-init complete');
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
            () => this._fotosMediaLibrarySync?.dispose(),
            () => this.discoveryCollectionAdapter?.shutdown(),
            () => this.connectionsStateUnsubscribe?.(),
            () => this.settingsUnsubscribe?.(),
            () => this.directTransports?.stop(),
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
        this.lastDiscoveryEnabled = null;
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

    get chatPlan() { return this.modules.get('chat')?.chatPlan; }
    get contactsPlan() { return this.modules.get('chat')?.contactsPlan; }

    // --- Connection Module ---
    get connectionPlan() { return this.modules.get('connection')?.connectionPlan; }
    get groupChatPlan() { return this.modules.get('connection')?.groupChatPlan; }
    get discoveryService() { return this.modules.get('connection')?.discoveryService; }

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

        return service.syncLibrary(options);
    }

    async syncRecentPhotoLibraryAssets(limit?: number): Promise<FotosPhotoLibrarySyncSummary> {
        const service = this.fotosMediaLibrarySync;
        if (!service) {
            throw new Error('[Model] Photo-library sync is unavailable before runtime initialization');
        }

        return service.syncRecentAssets(limit);
    }

    async syncPhotoLibraryAssetsById(assetIds: string[], allowNetworkAccess = false): Promise<FotosPhotoLibrarySyncSummary> {
        const service = this.fotosMediaLibrarySync;
        if (!service) {
            throw new Error('[Model] Photo-library sync is unavailable before runtime initialization');
        }

        return service.syncAssetIds(assetIds, allowNetworkAccess);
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

    async listTrustedFotosPeers(): Promise<Array<{id: string; name: string}>> {
        const owner = this.ownerId;
        if (!this.initialized || !owner || !this.contactsPlan) throw new Error('Trusted contacts are unavailable.');
        const result = await this.contactsPlan.getContactsWithTrust();
        if (!result.success || !result.data) throw new Error(result.error ?? 'Trusted contacts are unavailable.');
        if (this.ownerId !== owner) throw new Error('Your Fotos account changed.');
        const peers = new Map<string, {id: string; name: string}>();
        for (const contact of result.data) {
            const id = contact.personId;
            if (typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id) || id === owner
                || contact.trustLevel !== 'trusted' || contact.canSync !== true || contact.isAI) continue;
            peers.set(id, {id, name: contact.name || contact.email || id});
        }
        return [...peers.values()].sort((a, b) => a.name.localeCompare(b.name));
    }

    async shareFotosCollection(
        collectionId: string,
        peerId: string,
        onProgress?: (progress: FotosCollectionPreviewProgress) => void,
    ): Promise<void> {
        const service = this.fotosMediaLibrarySync;
        if (!service) throw new Error('Your Fotos library is unavailable.');
        await service.shareCollectionWithPeer(collectionId, peerId, async () => {
            if (!(await this.listTrustedFotosPeers()).some(peer => peer.id === peerId)) {
                throw new Error('This peer is no longer trusted to sync.');
            }
        }, {allowNetworkAccess: true, ...(onProgress ? {onProgress} : {})});
        await this.ensureFotosPeerConnection(peerId);
    }

    async getNativeFotosAlbumSummaries(): Promise<ReadonlyMap<string, FotosNativeAlbumSummary>> {
        const service = this.fotosMediaLibrarySync;
        if (!service) return new Map();
        return service.getNativeAlbumSummaries();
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
        await this.ensureFotosPeerConnection(peerId);
    }

    private async ensureFotosPeerConnection(peerId: string): Promise<void> {
        try {
            const connections = this.modules.get('connection')?.connectionsModel;
            if (!connections || connections.state?.currentState !== 'Initialised') return;
            await connections.enableConnectionsToPerson(peerId as SHA256IdHash<Person>);
        } catch (error) {
            console.warn(`[Model] Failed to activate CHUM route for peer ${peerId.substring(0, 8)}:`, error);
        }
    }

    private scheduleTrustedFotosPeerConnections(): void {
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
