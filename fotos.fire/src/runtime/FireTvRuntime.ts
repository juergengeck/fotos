import * as SecureStore from 'expo-secure-store';
import {getRandomBytesAsync} from 'expo-crypto';
import {Directory, File, Paths} from 'expo-file-system';
import {
  PersistedSignatureProofCache,
  clearFireTvBootSnapshot,
  computeSchemaDefinitionDigest,
  isSchemaStampCurrent,
  loadFireTvBootSnapshot,
  saveFireTvBootSnapshot,
  saveSchemaStamp,
  type BootCacheStorage,
  type FireTvBootSnapshot,
} from './bootCache';
import {computeEffectiveBudget} from './budget';
import MultiUser from '@refinio/one.models/lib/models/Authenticator/MultiUser.js';
import type {Signature} from '@refinio/one.models/lib/recipes/SignatureRecipes.js';
import {getInstanceIdHash, getInstanceOwnerIdHash} from '@refinio/one.core/lib/instance.js';
import {createAccess} from '@refinio/one.core/lib/access.js';
import {SET_ACCESS_MODE} from '@refinio/one.core/lib/storage-base-common.js';
import {getCurrentVersionHash, getObjectByIdHash, onVersionedObj, storeVersionedObject} from '@refinio/one.core/lib/storage-versioned-objects.js';
import {getObject, getObjectWithType, storeUnversionedObject} from '@refinio/one.core/lib/storage-unversioned-objects.js';
import {calculateHashOfObj, calculateIdHashOfObj} from '@refinio/one.core/lib/util/object.js';
import {readBlobAsArrayBuffer} from '@refinio/one.core/lib/storage-blob.js';
import {updateInstance} from '@refinio/one.core/lib/instance-updater.js';
import {onChumEnd, onChumImportBatch} from '@refinio/one.core/lib/chum-sync.js';
import {createMessageBus} from '@refinio/one.core/lib/message-bus.js';
import type {BLOB, Instance, Person} from '@refinio/one.core/lib/recipes.js';
import type {SHA256Hash, SHA256IdHash} from '@refinio/one.core/lib/util/type-checks.js';
import {SettingsPlan, SecretsPlan, InstanceSettingsStorage, registerBuiltInSettings,
  SettingsPlanMetadata, SecretsPlanMetadata} from '@refinio/settings.core';
import {DevicesPlan, registerDevicesPlan} from '@refinio/device.core';
import {registerDeviceSettings} from '@refinio/settings.devices';
import {ModuleRegistry, initializeModuleGraph} from '@refinio/api/plan-system';
import {getGlobalOperationRegistry} from '@refinio/api/registry';
import {CoreModule} from '@vger/vger.core/modules/CoreModule.js';
import {TrustModule} from '@vger/vger.core/modules/TrustModule.js';
import {IssuerKeyLifecycleModule} from '@refinio/trust.core/modules/IssuerKeyLifecycleModule.js';
import {InstanceAuthorityModule} from '@refinio/trust.core/modules/InstanceAuthorityModule.js';
import {PersonalTrustModule} from '@refinio/trust.me/modules/PersonalTrustModule.js';
import {JournalModule} from '@vger/vger.core/modules/JournalModule.js';
import {ChatModule} from '@vger/vger.core/modules/ChatModule.js';
import {ConnectionModule} from '@vger/vger.core/modules/ConnectionModule.js';
import {DeviceModule} from '@vger/vger.core/modules/DeviceModule.js';
import {InstanceModule} from '@vger/vger.core/modules/InstanceModule.js';
import {ExportPlan} from '@vger/vger.core/plans/ExportPlan.js';
import {projectReceivedFotosShares} from '@refinio/fotos.core/received-shares';
import {
  FOTOS_COLLECTION_SYNC_DOMAIN,
  applyBulkCollectionDemandPolicy,
  applyCollectionDemandToggle,
  buildFotosCollectionDemandId,
  buildFotosCollectionRuntimeDemand,
  buildFotosCollectionSupplyRuntimeId,
  extractFotosCollectionDemand,
  extractFotosCollectionSupply,
  isFotosScopeDemanded,
  reconcilePeerCollectionSyncState,
  type FotosCollectionDemandPayload,
  type FotosCollectionSupplyPayload,
} from '@refinio/fotos.core/collection-sync';
import {
  FOTOS_LIVE_STREAM_SYNC_DOMAIN,
  buildFotosLiveStreamDemandId,
  buildFotosLiveStreamRuntimeDemand,
  buildFotosLiveStreamSupplyRuntimeId,
  extractFotosLiveStreamDemand,
  extractFotosLiveStreamSupply,
  type FotosLiveAudienceFilter,
  type FotosLiveStreamDemandPayload,
  type FotosLiveStreamSupplyPayload,
} from '@refinio/fotos.core/live-stream-sync';
import type {FotosMediaVariant} from '@refinio/fotos.core';
import {DEVICE_NAME, DEVICE_STORAGE_DIRECTORY, loadDeviceIdentity, openDeviceAccount} from './identity';
import {BlobMediaCache, deriveSharedGalleryTitle, indexProjectedVideosByPeer, projectVerifiedGalleries, sharedGalleryId, type BlobMediaCacheStats, type ProjectedGalleriesResult} from './media';
import {fireOneCoreConfig} from './recipes';
import {admitRuntimeSchema} from './schema';
import {RuntimeController, type FireTvBackend, type FireTvKeyMismatchRequest, type FireTvVideoLease} from './RuntimeController';
import {MediaStreamClient, isAllowedLanStreamUrl} from './streamClient';
import {createChumLaneSource, type ChumLaneOptions} from './chumLanes';
import {getActiveChumSyncOptions, onChumStart} from '@refinio/one.core/lib/chum-sync.js';
import {
  startLiveStreamSignaling,
  type LiveStatePeer,
  type LiveStateSignal,
} from '@vger/vger.core/services/LiveStreamSignaling.js';
import type {NativeWebRtcRuntime} from '@vger/vger.core/services/NativeLiveConnection.js';
import {FireTvLiveReceiver} from './liveReceiver';
import type {FotosLiveFeedConfig} from '@refinio/fotos.core/live-streams';
import {
  DirectEsp32CameraReceiver,
  type DirectEsp32CameraDemand,
  type DirectEsp32CameraEndpoint,
} from './directEsp32Camera';
import {
  FireTvLiveFeedsManager,
  type FireTvGalleryLiveSnapshot,
} from './liveFeeds';
import type {FireTvLiveCastState, FireTvPeerStatus, FireTvPeerSyncItem, FireTvPeerSyncOverview, FireVoiceStatus} from '../ui/types';
import {classifyFotosArrival, type FireTvChange} from './changes';
import {createPeerConnectionDemander} from './peerConnections';
import {getFireHardwareModule, isPermissionGranted} from './hardware';
import {discoverUsbGalleries, type UsbDiscoveryResult} from './usbGallery';
import {VoiceStreamClient, type VoiceStreamContext} from './voiceStream';

class NativeFireTvBackend implements FireTvBackend {
  onLeaseRevoked?: (leaseIds: string[]) => void;
  private readonly laneSource = createChumLaneSource({
    active: () => getActiveChumSyncOptions() as unknown as readonly ChumLaneOptions[],
    onStart: listener => onChumStart.addListener(options => {
      listener(options as unknown as ChumLaneOptions);
    }),
    onEnd: listener => onChumEnd.addListener(options => {
      listener(options as unknown as ChumLaneOptions);
    }),
  });
  /**
   * Video content hashes in the last verified projection, indexed by sharing
   * issuer (`peerPersonId`). `canServe` answers per peer so multi-sender setups
   * route lease requests only to a peer that actually shared the video.
   */
  private projectedVideosByPeer = new Map<string, Set<string>>();
  private readonly streamClient = new MediaStreamClient({
    listLanes: () => this.laneSource.active(),
    canServe: (peerPersonId, contentHash) => this.projectedVideosByPeer.get(peerPersonId)?.has(contentHash) === true,
    onRevoke: leaseIds => {
      this.stopRenewals(leaseIds);
      this.onLeaseRevoked?.(leaseIds);
    },
  });
  private readonly renewalStops = new Map<string, () => void>();
  private readonly peerNames = new Map<string, string>();
  private readonly cachedContactNames = new Map<string, string>();
  private contactsCacheDirty = true;
  private liveSupplyRefreshActive?: Promise<void>;
  private liveSupplyRefreshDirty = false;
  private liveSupplyRefreshTimer?: ReturnType<typeof setTimeout>;
  private readonly liveStreamSyncHashes = new Set<string>();
  private readonly watchDemandStartedAt = new Map<string, number>();
  private liveSignalSendState?: (peer: LiveStatePeer, message: LiveStateSignal) => Promise<void>;
  private readonly liveSignalPeersByPerson = new Map<string, LiveStatePeer[]>();
  private liveSignalSeq = 0;
  private readonly lastLiveSupplyTimestampByPeer = new Map<string, number>();
  private readonly latestLiveSupplyByPeer = new Map<string, FotosLiveStreamSupplyPayload>();
  private activePeerProjection?: Promise<FireTvPeerStatus[]>;
  private readonly entryIdCache = new Map<string, string>();
  private readonly variantCache = new Map<string, FotosMediaVariant>();
  private lastConnectedPeerIds = new Set<string>();
  private readonly voiceListeners = new Set<(voice: FireVoiceStatus) => void>();
  private readonly liveCastListeners = new Set<(liveCast: FireTvLiveCastState | undefined) => void>();
  private readonly liveFeedListeners = new Set<(feeds: FireTvLiveCastState[]) => void>();
  private galleryLiveManager?: FireTvLiveFeedsManager;
  private liveReceiver?: FireTvLiveReceiver;
  private liveSignalingCleanup?: () => void;
  private liveReceiverUnsub?: () => void;
  private directCameraReceiver?: DirectEsp32CameraReceiver;
  private directCameraUnsub?: () => void;
  private webRtcLiveFeeds: FireTvLiveCastState[] = [];
  private directLiveFeeds: FireTvLiveCastState[] = [];
  private readonly autoAcceptedLiveSessions = new Set<string>();
  private liveFeedsState: FireTvLiveCastState[] = [];
  private liveCastState?: FireTvLiveCastState;
  private webRtcRuntimePromise?: Promise<NativeWebRtcRuntime>;
  private voiceHardwareCleanups: Array<() => void> = [];
  private voiceContext?: VoiceStreamContext;
  private voiceStatus: FireVoiceStatus = {
    open: false,
    permissionGranted: false,
    state: 'idle',
    rms: 0,
    peak: 0,
    chunksSent: 0,
    utterancesSent: 0,
  };
  private readonly voiceStream = new VoiceStreamClient({
    listLanes: () => this.laneSource.active(),
    resolvePeerName: id => this.peerNames.get(id),
    onReplyText: evt => {
      this.updateVoiceStatus({lastReplyText: evt.text});
    },
    onReplyAudio: evt => {
      const hw = getFireHardwareModule();
      if (hw) void hw.playPcmBase64(evt.pcmBase64, evt.sampleRate);
    },
  });
  private one?: MultiUser;
  private loggedIn = false;
  private initialized = false;
  private registry?: ModuleRegistry;
  private connectionModule?: ConnectionModule;
  private networkingStarted = false;
  private deviceModule?: DeviceModule;
  private settingsPlan?: SettingsPlan;
  private secretsPlan?: SecretsPlan;
  private devicesPlan?: DevicesPlan;
  private keyMismatchHandler?: (request: FireTvKeyMismatchRequest) => Promise<boolean>;
  private pairingTrustCleanup?: () => void;
  private peerConnectionCleanups: Array<() => void> = [];
  private trustVerificationEpoch = 0;
  private readonly signatureVerificationCache = new Map<string, boolean>();
  private readonly persistedSignatureProofs = new PersistedSignatureProofCache();
  private signatureVerifyQueue: Promise<unknown> = Promise.resolve();
  private readonly bootDirectory = new Directory(Paths.cache, 'fotos.fire.boot');
  private readonly bootStorage: BootCacheStorage = {
    readText: async name => {
      const file = new File(this.bootDirectory, name);
      if (!file.exists) return undefined;
      return file.text();
    },
    writeText: (name, content) => {
      this.bootDirectory.create({idempotent: true, intermediates: true});
      new File(this.bootDirectory, name).write(content);
    },
    deleteFile: name => {
      const file = new File(this.bootDirectory, name);
      if (file.exists) file.delete();
    },
    fileExistsUri: uri => {
      try {
        return new File(uri).exists;
      } catch {
        return false;
      }
    },
  };
  private readonly cacheDirectory = new Directory(Paths.cache, 'fotos.fire.media');
  private readonly photoBlobs = new Map<string, Set<string>>();
  private readonly cache = new BlobMediaCache({
    exists: name => new File(this.cacheDirectory, name).exists,
    write: (name, bytes) => {
      this.cacheDirectory.create({idempotent: true, intermediates: true});
      new File(this.cacheDirectory, name).write(bytes);
    },
    uri: name => new File(this.cacheDirectory, name).uri,
    delete: name => {
      new File(this.cacheDirectory, name).delete();
    },
    list: () => {
      if (!this.cacheDirectory.exists) return [];
      const names: string[] = [];
      for (const entry of this.cacheDirectory.list()) {
        if (entry instanceof File) names.push(entry.name);
      }
      return names;
    },
    size: name => {
      const file = new File(this.cacheDirectory, name);
      return file.exists ? file.size : undefined;
    },
    read: name => {
      const file = new File(this.cacheDirectory, name);
      if (!file.exists) return undefined;
      return file.arrayBuffer().then(buffer => new Uint8Array(buffer));
    },
    freeSpaceBytes: () => Paths.availableDiskSpace,
    totalDiskBytes: () => Paths.totalDiskSpace,
  }, hash => readBlobAsArrayBuffer(hash as SHA256Hash<BLOB>));

  loadBootSnapshot(): Promise<FireTvBootSnapshot | null> {
    return loadFireTvBootSnapshot(this.bootStorage);
  }

  saveBootSnapshot(snapshot: Omit<FireTvBootSnapshot, 'version' | 'savedAt'>): Promise<void> {
    return saveFireTvBootSnapshot(this.bootStorage, snapshot);
  }

  clearBootSnapshot(): Promise<void> {
    return clearFireTvBootSnapshot(this.bootStorage);
  }

  async open(onProgress?: (stage: string, progress: number) => void): Promise<void> {
    if (this.initialized) return;
    const openStartedAt = Date.now();
    onProgress?.('Opening secure storage…', 0.12);
    const preAuthStartedAt = Date.now();
    const [, , identity] = await Promise.all([
      this.cache.restore(),
      this.persistedSignatureProofs.load(this.bootStorage),
      loadDeviceIdentity(SecureStore, getRandomBytesAsync),
    ]);
    console.log(`[FireTvRuntime][perf] preAuth: ${Date.now() - preAuthStartedAt}ms`);
    this.one = new MultiUser({
      directory: DEVICE_STORAGE_DIRECTORY,
      recipes: fireOneCoreConfig.recipes,
      reverseMaps: fireOneCoreConfig.reverseMaps as never,
      reverseMapsForIdObjects: fireOneCoreConfig.reverseMapsForIdObjects,
      storageInitTimeout: 20000,
    });
    // Module initialization is outside onLogin: a module failure must never
    // invoke MultiUser.register's closeAndDeleteCurrentInstance failure path.
    const authStartedAt = Date.now();
    await openDeviceAccount(this.one, identity, SecureStore, () => { this.loggedIn = true; });
    console.log(`[FireTvRuntime][perf] openDeviceAccount: ${Date.now() - authStartedAt}ms`);
    const instanceId = getInstanceIdHash();
    const ownerId = getInstanceOwnerIdHash();
    if (!instanceId || !ownerId) throw new Error('ONE did not publish the Fire TV identity');
    onProgress?.('Checking gallery schema…', 0.3);
    const schemaStartedAt = Date.now();
    const instanceVersionHash = await getCurrentVersionHash(instanceId);
    const schemaDigest = computeSchemaDefinitionDigest(fireOneCoreConfig);
    const stampCurrent = instanceVersionHash
      ? await isSchemaStampCurrent(this.bootStorage, String(instanceVersionHash), schemaDigest)
      : false;
    if (!stampCurrent) {
      const storedInstance = await getObjectByIdHash(instanceId);
      await admitRuntimeSchema(storedInstance.obj, fireOneCoreConfig, {
        hashRecipe: calculateHashOfObj,
        publish: additions => updateInstance({
          recipes: additions.recipes,
          enabledReverseMapTypes: additions.enabledReverseMapTypes as Instance['enabledReverseMapTypes'],
          enabledReverseMapTypesForIdObjects: additions.enabledReverseMapTypesForIdObjects as Instance['enabledReverseMapTypesForIdObjects'],
        }),
      });
      const latestVersionHash = await getCurrentVersionHash(instanceId)
        ?? (await getObjectByIdHash(instanceId)).hash;
      await saveSchemaStamp(this.bootStorage, String(latestVersionHash), schemaDigest);
    }
    console.log(`[FireTvRuntime][perf] admitRuntimeSchema: ${Date.now() - schemaStartedAt}ms${stampCurrent ? ' (cached)' : ''}`);
    registerBuiltInSettings();
    registerDeviceSettings();
    this.settingsPlan = new SettingsPlan(new InstanceSettingsStorage({
      instanceIdHash: instanceId as SHA256IdHash<Instance>,
      ownerPersonIdHash: ownerId as SHA256IdHash<Person>,
    }));
    this.secretsPlan = new SecretsPlan();
    this.deviceModule = new DeviceModule();
    this.devicesPlan = new DevicesPlan({
      getDevicePlan: () => this.deviceModule?.devicePlan ?? null,
      getOwnerPersonIdHash: getInstanceOwnerIdHash,
      getCurrentInstanceIdHash: getInstanceIdHash,
      getCurrentDevicePlatform: () => 'fire',
      getCurrentDeviceContext: () => ({
        os: 'Fire OS',
        deviceModel: 'Fire TV',
        app: 'Fotos TV',
      }),
    });
    const operationRegistry = getGlobalOperationRegistry();
    operationRegistry.register('settings', this.settingsPlan, SettingsPlanMetadata);
    operationRegistry.register('secrets', this.secretsPlan, SecretsPlanMetadata);
    registerDevicesPlan(operationRegistry, this.devicesPlan);
    const backend = this;
    const oneCore = {
      get initialized() { return backend.initialized; },
      get ownerId() { return getInstanceOwnerIdHash(); },
      get instanceId() { return getInstanceIdHash(); },
      instanceName: DEVICE_NAME,
      get settingsPlan() { return backend.settingsPlan; },
      get secretsPlan() { return backend.secretsPlan; },
      get devicesPlan() { return backend.devicesPlan; },
      getInfo: () => ({ownerId: getInstanceOwnerIdHash(), initialized: this.initialized}),
      storeVersionedObject, storeUnversionedObject, getObjectByIdHash, getObject,
      calculateHashOfObj, calculateIdHashOfObj,
    };
    const connection = new ConnectionModule('wss://api.glue.one/comm', 'https://fotos.one');
    connection.setGlueContentSyncEnabled(false);
    connection.setManagedOutgoingConnections(true);
    // Hold ConnectionsModel.init() until after initial cached gallery projection
    // completes so Fire TV's single JS thread renders cached photos immediately
    // without fighting background route startup or CommServer WebSocket handshakes.
    connection.setDeferredIncomingRouteStart(true, {manualStart: true});
    this.connectionModule = connection;
    this.networkingStarted = false;
    // Defer the expensive PersonalTrust write (~12s on Fire TV Stick ARMv7) out of
    // onPairingSuccess so the peer receives `success` well before its 30s protocol
    // read timeout. We still establish 'trusted' inside onPairingAcknowledged,
    // before onPairingAcknowledgementCommitted starts CHUM.
    connection.setPairingTrustPolicy(() => undefined);
    connection.setKeyMismatchHandler(async (remotePersonId, message, remoteRoutePublicKey, remotePersonPublicKey, context) => {
      if (!this.keyMismatchHandler) return false;
      return this.keyMismatchHandler({
        remotePersonId,
        message,
        remoteRoutePublicKey,
        remotePersonPublicKey,
        initiatedLocally: context?.initiatedLocally,
        pairingToken: context?.pairingToken,
      });
    });
    const instance = new InstanceModule();
    await instance.setLocalInstance(
      instanceId,
      'fire',
      ['settings', 'secrets', 'devices', 'connections', 'trust'],
      DEVICE_NAME,
      {
        deviceName: DEVICE_NAME,
        os: 'fireos',
        osLabel: 'Fire OS',
        deviceModel: 'Fire TV',
        app: 'Fotos TV',
        runtimeKind: 'fotos.fire',
        transports: ['commserver-relay'],
      },
    );
    onProgress?.('Starting identity & sync services…', 0.5);
    this.registry = await initializeModuleGraph({
      registry: new ModuleRegistry(operationRegistry),
      modules: [new CoreModule('wss://api.glue.one/comm', undefined, {initialProfileName: DEVICE_NAME, createAppDataChannel: false}), new TrustModule(),
        new IssuerKeyLifecycleModule(), new InstanceAuthorityModule(), new PersonalTrustModule(),
        new JournalModule(), new ChatModule(), connection, this.deviceModule, instance],
      supplies: {
        OneCore: oneCore,
        ExportPlan: new ExportPlan(),
        SettingsPlan: this.settingsPlan,
        SecretsPlan: this.secretsPlan,
        DevicesPlan: this.devicesPlan,
        SyncRules: new Map(fireOneCoreConfig.syncRules),
        PostStoreImportBatch: onChumImportBatch,
      },
      storageFunction: storeVersionedObject,
      concurrency: 'layer',
    });
    this.initialized = true;
    const trust = this.registry.getModule<TrustModule>('TrustModule');
    const pairing = connection.connectionsModel?.pairing;
    if (pairing?.onPairingAcknowledged && trust?.trustPlan) {
      this.pairingTrustCleanup = pairing.onPairingAcknowledged(
        async (initiatedLocally, localPersonId, _localInstanceId, remotePersonId) => {
          if (initiatedLocally) return;
          try {
            const existing = await trust.trustPlan.getTrustLevel({personId: remotePersonId});
            if (existing.trustLevel === 'trusted' || existing.trustLevel === 'me') {
              return;
            }
            await trust.trustPlan.setTrustLevel({
              personId: remotePersonId,
              trustLevel: 'trusted',
              establishedBy: localPersonId,
              reason: 'Invitation accepted',
            });
          } catch (error) {
            console.error('[FireTvRuntime] Failed to assign post-acknowledgement pairing trust:', error);
          }
        },
      );
    }
    onProgress?.('Preparing trusted library…', 0.8);
    // CoreModule.leuteModel.init() already loaded TrustedKeysManager caches.
    // Only pay the ~8s full cache rebuild if we actually mutated a legacy device profile.
    const profileUpdated = await this.ensureDeviceProfileName();
    if (profileUpdated) {
      await this.core.leuteModel.trust.refreshCaches();
    }
    console.log(`[FotosFlow][perf] T2.fire-tv-open: ${Date.now() - openStartedAt}ms`);
    console.log(`[FireTvRuntime][perf] open total: ${Date.now() - openStartedAt}ms`);
  }

  startNetworking(): void {
    if (!this.initialized || this.networkingStarted) return;
    const connection = this.connectionModule;
    if (!connection) return;
    this.networkingStarted = true;
    const trust = this.registry?.getModule<TrustModule>('TrustModule');
    this.wirePairedPeerConnections(connection, trust);
    // Bind stream-revoke and voice-stream services on active and future CHUM lanes.
    for (const lane of this.laneSource.active()) {
      this.streamClient.bindLane(lane.connection);
      this.voiceStream.bindLane(lane);
    }
    this.peerConnectionCleanups.push(
      this.laneSource.onStart(lane => {
        this.streamClient.bindLane(lane.connection);
        this.voiceStream.bindLane(lane);
        console.log(`[FireTvRuntime] CHUM lane started: peer=${lane.peerPersonId.slice(0, 8)} inst=${lane.instanceId.slice(0, 8)}`);
        void this.refreshLiveStreamSupplies();
      }),
      this.laneSource.onEnd(lane => {
        this.streamClient.unbindLane(lane.connectionId);
        this.voiceStream.unbindLane(lane.connectionId);
        void this.refreshLiveStreamSupplies();
      }),
      onChumEnd.addListener(() => {
        void this.refreshLiveStreamSupplies();
      }),
      onChumImportBatch.addListener(event => {
        if (event.batch.imported.some(item => item.type === 'RuntimeSupply' || item.type === 'RuntimeDemand')) {
          const hasUncoveredOnlinePeer = this.laneSource
            .active()
            .some(lane => !this.latestLiveSupplyByPeer.has(lane.peerPersonId));
          if (hasUncoveredOnlinePeer || event.batch.imported.some(item => item.type === 'RuntimeDemand')) {
            this.scheduleLiveStreamSupplyRefresh();
          }
        }
      }),
      onVersionedObj.addListener(({obj, hash, idHash}) => {
        if (
          (obj.$type$ === 'RuntimeSupply' || obj.$type$ === 'RuntimeDemand')
          && (obj as {domain?: string}).domain === FOTOS_LIVE_STREAM_SYNC_DOMAIN
        ) {
          this.recordLiveStreamSyncHash(hash);
          this.recordLiveStreamSyncHash(idHash);
          if (obj.$type$ === 'RuntimeSupply' && this.applyLiveStreamSupplyObjectInMemory(obj)) {
            return;
          }
          this.scheduleLiveStreamSupplyRefresh();
        }
      }),
    );
    this.startLiveCastReceiver();
    void this.ensureGalleryLiveManager().refreshAvailableSources(1800).catch(() => {});
    void this.refreshLiveStreamSupplies();
    void connection.startDeferredNetworking().then(() => {
      if (this.initialized) {
        void this.refreshLiveStreamSupplies();
      }
    });
  }

  private async loadNativeWebRtcRuntime(): Promise<NativeWebRtcRuntime> {
    this.webRtcRuntimePromise ??= (async () => {
      const webrtc = await import('react-native-webrtc') as unknown as {
        registerGlobals?: () => void;
        RTCPeerConnection: NativeWebRtcRuntime['RTCPeerConnection'];
        RTCSessionDescription?: NativeWebRtcRuntime['RTCSessionDescription'];
        MediaStream?: NativeWebRtcRuntime['MediaStream'];
        RTCRtpReceiver?: {getCapabilities?: (kind: string) => {codecs?: Array<{mimeType: string}>} | null};
      };
      webrtc.registerGlobals?.();
      return {
        RTCPeerConnection: webrtc.RTCPeerConnection,
        RTCSessionDescription: webrtc.RTCSessionDescription,
        MediaStream: webrtc.MediaStream,
        getVideoCodecCapabilities: () => webrtc.RTCRtpReceiver?.getCapabilities?.('video')?.codecs,
      };
    })().catch(error => {
      this.webRtcRuntimePromise = undefined;
      throw error;
    });
    return await this.webRtcRuntimePromise;
  }

  private startLiveCastReceiver(): void {
    const instanceId = getInstanceIdHash();
    if (!instanceId || this.liveReceiver) return;
    let receiver!: FireTvLiveReceiver;
    const signaling = startLiveStreamSignaling(
      async (peer, message) => {
        const demandAt = message.type === 'offer' ? this.watchDemandStartedAt.get(peer.personId) : undefined;
        const sinceDemand = demandAt !== undefined ? ` (+${Date.now() - demandAt}ms since watch demand)` : '';
        console.log(
          `[FireTvRuntime] live-signal received: type=${message.type} id=${message.id.slice(0, 8)} peer=${peer.personId.slice(0, 8)} conn=${peer.connectionId}${sinceDemand}`,
        );
        try {
          await receiver.plan.receive(peer, message);
        } catch (error) {
          console.error(
            `[FireTvRuntime] live-signal receive failed: type=${message.type} id=${message.id.slice(0, 8)}:`,
            error,
          );
          throw error;
        }
      },
      connectionId => {
        this.removeLiveSignalPeer(connectionId);
        void receiver.plan.peerClosed(connectionId).catch(console.error);
      },
      {
        opened: peer => {
          this.addLiveSignalPeer(peer);
          const demand = this.galleryLiveManager?.getPeerLiveDemand(peer.personId);
          if (demand && demand.watches.some(watch => watch.mode === 'watch')) {
            this.sendLiveStateFrameToPeer(peer.personId, 'fotos:live-demand', 'fotos.live-demand.v1', demand, Date.now());
          }
        },
        receive: (peer, message) => {
          this.handleIncomingLiveStateSignal(peer, message);
        },
      },
    );
    this.liveSignalSendState = signaling.sendStateSignal;
    receiver = new FireTvLiveReceiver(signaling, {
      localInstanceId: String(instanceId),
      loadWebRtcRuntime: () => this.loadNativeWebRtcRuntime(),
      resolvePeerName: peerInstanceId => {
        const lane = this.laneSource.active().find(candidate => candidate.instanceId === peerInstanceId);
        if (lane) {
          const named = this.peerNames.get(lane.peerPersonId);
          if (named) return named;
        }
        return 'Fotos device';
      },
      resolvePeerPersonId: peerInstanceId => {
        const lane = this.laneSource.active().find(candidate => candidate.instanceId === peerInstanceId);
        return lane?.peerPersonId;
      },
    });
    this.liveReceiver = receiver;
    this.liveSignalingCleanup = () => {
      this.liveSignalSendState = undefined;
      this.liveSignalPeersByPerson.clear();
      signaling.stop();
    };
    this.liveReceiverUnsub = receiver.subscribeFeeds(feeds => {
      this.webRtcLiveFeeds = feeds;
      if (feeds.length > 0) {
        console.log(
          '[FireTvRuntime] live-webrtc feeds:',
          feeds.map(f => `${f.sessionId.slice(0, 8)}:${f.streamId ?? 'cast'}:${f.phase}:url=${Boolean(f.streamUrl)}`).join(', '),
        );
      }
      const activeIds = new Set(feeds.map(f => f.sessionId));
      for (const id of [...this.autoAcceptedLiveSessions]) {
        if (!activeIds.has(id)) this.autoAcceptedLiveSessions.delete(id);
      }
      for (const feed of feeds) {
        if (
          feed.phase === 'offered'
          && feed.peerPersonId
          && !this.autoAcceptedLiveSessions.has(feed.sessionId)
          && this.galleryLiveManager?.hasActiveWatchDemand(feed.peerPersonId, feed.streamId)
        ) {
          this.autoAcceptedLiveSessions.add(feed.sessionId);
          console.log(
            `[FireTvRuntime] Auto-accepting demanded live stream: session=${feed.sessionId.slice(0, 8)} stream=${feed.streamId ?? 'cast'} peer=${feed.peerPersonId.slice(0, 8)}`,
          );
          void this.acceptLiveCast(feed.sessionId).catch(error => {
            this.autoAcceptedLiveSessions.delete(feed.sessionId);
            console.warn('[FireTvRuntime] Auto-accept demanded live stream failed:', error);
          });
        }
      }
      this.publishMergedLiveCastState();
    });
    if (!this.directCameraReceiver) {
      const localId = String(instanceId);
      const pubkeyHex = localId.replace(/[^0-9a-f]/gi, '').padEnd(64, '0').slice(0, 64);
      this.directCameraReceiver = new DirectEsp32CameraReceiver({
        localDeviceId: `fotos-fire-${localId.slice(0, 12)}`,
        localPubkeyHex: pubkeyHex,
        getHardware: getFireHardwareModule,
      });
      this.directCameraUnsub = this.directCameraReceiver.subscribeFeeds(feeds => {
        this.directLiveFeeds = feeds;
        this.publishMergedLiveCastState();
      });
    }
  }

  private publishMergedLiveCastState(): void {
    const nextFeeds: FireTvLiveCastState[] = [
      ...this.webRtcLiveFeeds,
      ...this.directLiveFeeds,
    ];
    this.liveFeedsState = nextFeeds;
    this.liveCastState = nextFeeds[0];
    this.galleryLiveManager?.updateWebRtcFeeds(this.webRtcLiveFeeds);
    this.galleryLiveManager?.updateDirectFeeds(this.directLiveFeeds);
    for (const listener of this.liveFeedListeners) {
      listener(nextFeeds);
    }
    for (const listener of this.liveCastListeners) {
      listener(this.liveCastState);
    }
  }

  private ensureGalleryLiveManager(): FireTvLiveFeedsManager {
    if (!this.galleryLiveManager) {
      this.galleryLiveManager = new FireTvLiveFeedsManager({
        discoverEsp32Cameras: async timeoutMs => {
          const hw = getFireHardwareModule();
          return (await hw?.discoverEsp32Cameras?.(timeoutMs)) ?? [];
        },
        listAudioInputDevices: async () => {
          const hw = getFireHardwareModule();
          return (await hw?.listAudioInputDevices?.()) ?? [];
        },
        acceptWebRtcOffer: sessionId => this.acceptLiveCast(sessionId),
        rejectWebRtcOffer: sessionId => this.rejectLiveCast(sessionId),
        stopWebRtcSession: sessionId => this.stopLiveFeed(sessionId),
        connectDirectCamera: (endpoint, demand) => this.connectDirectEsp32Camera(endpoint, demand),
        configureDirectCamera: async (feedId, config) => {
          const hw = getFireHardwareModule();
          if (!hw || !config) return;
          const json = JSON.stringify(config);
          if (hw.configureEsp32CameraFeed) {
            await hw.configureEsp32CameraFeed(feedId, json);
          } else if (hw.configureEsp32Camera) {
            await hw.configureEsp32Camera(json);
          }
        },
        stopDirectFeed: feedIdOrSessionId => this.stopLiveFeed(feedIdOrSessionId),
        setRemoteStreamWatch: async (supplierPersonId, _streamId, mode, demand) => {
          const localPersonId = getInstanceOwnerIdHash();
          if (!localPersonId || !supplierPersonId) return;
          const updatedAt = Date.now();
          if (mode === 'watch') {
            this.watchDemandStartedAt.set(supplierPersonId, updatedAt);
            // Pre-warm react-native-webrtc in parallel with direct live demand signaling & peer offer creation.
            this.liveReceiver?.prewarmRuntime();
          } else {
            this.watchDemandStartedAt.delete(supplierPersonId);
          }
          const sentDirect = this.sendLiveStateFrameToPeer(
            supplierPersonId,
            'fotos:live-demand',
            'fotos.live-demand.v1',
            demand,
            updatedAt,
          );
          if (sentDirect) {
            console.log(
              `[FireTvRuntime] live-demand direct sent: peer=${supplierPersonId.slice(0, 8)} watches=${demand.watches.map(w => `${w.streamId}:${w.mode}`).join(',') || 'none'}`,
            );
            void this.writeLocalLiveStreamDemand(supplierPersonId, String(localPersonId), demand, updatedAt).catch(error => {
              console.warn(`[FireTvRuntime] Background live-demand write failed for ${supplierPersonId.slice(0, 8)}:`, error);
            });
          } else {
            await this.writeLocalLiveStreamDemand(supplierPersonId, String(localPersonId), demand, updatedAt);
          }
        },
        openLocalMicrophone: async () => {
          await this.openVoice();
        },
        closeLocalMicrophone: async () => {
          await this.closeVoice();
        },
      });
      this.galleryLiveManager.updateWebRtcFeeds(this.webRtcLiveFeeds);
      this.galleryLiveManager.updateDirectFeeds(this.directLiveFeeds);
      this.galleryLiveManager.updateVoiceStatus(this.voiceStatus);
    }
    return this.galleryLiveManager;
  }

  subscribeGalleryLive(listener: (snapshot: FireTvGalleryLiveSnapshot) => void): () => void {
    return this.ensureGalleryLiveManager().subscribe(listener);
  }

  async activateLiveFeed(feedId: string, config?: Partial<FotosLiveFeedConfig>): Promise<void> {
    await this.ensureGalleryLiveManager().activateFeed(feedId, config);
  }

  async deactivateLiveFeed(feedId: string): Promise<void> {
    await this.ensureGalleryLiveManager().deactivateFeed(feedId);
  }

  async dismissLiveFeed(feedId: string): Promise<void> {
    await this.ensureGalleryLiveManager().dismissFeed(feedId);
  }

  updateLiveFeedConfig(feedId: string, config: Partial<FotosLiveFeedConfig>): void {
    this.ensureGalleryLiveManager().updateFeedConfig(feedId, config);
  }

  setVisibleLiveFeeds(feedIds: string[]): void {
    this.ensureGalleryLiveManager().setVisibleFeeds(feedIds);
  }

  async refreshLiveSources(): Promise<void> {
    await Promise.all([
      this.ensureGalleryLiveManager().refreshAvailableSources(2000),
      this.refreshLiveStreamSupplies(),
    ]);
  }

  async setLiveAudience(filter: FotosLiveAudienceFilter): Promise<void> {
    const manager = this.ensureGalleryLiveManager();
    manager.setAudience(filter);
    await this.refreshLiveStreamSupplies();
  }

  private async readPeerLiveStreamSupply(
    peerId: string,
    localPersonId: string,
  ): Promise<FotosLiveStreamSupplyPayload | null> {
    try {
      const idHash = await calculateIdHashOfObj({
        $type$: 'RuntimeSupply',
        domain: FOTOS_LIVE_STREAM_SYNC_DOMAIN,
        supplierPersonId: peerId,
        runtimeInstanceId: buildFotosLiveStreamSupplyRuntimeId(localPersonId),
      } as never);
      this.recordLiveStreamSyncHash(idHash);
      const stored = await getObjectByIdHash(idHash as never);
      return extractFotosLiveStreamSupply(stored?.obj);
    } catch {
      return null;
    }
  }

  private async readLocalLiveStreamDemand(
    peerId: string,
    localPersonId: string,
  ): Promise<FotosLiveStreamDemandPayload | null> {
    try {
      const idHash = await calculateIdHashOfObj({
        $type$: 'RuntimeDemand',
        domain: FOTOS_LIVE_STREAM_SYNC_DOMAIN,
        demanderPersonId: localPersonId,
        demandId: buildFotosLiveStreamDemandId(peerId),
      } as never);
      this.recordLiveStreamSyncHash(idHash);
      const stored = await getObjectByIdHash(idHash as never);
      return extractFotosLiveStreamDemand(stored?.obj);
    } catch {
      return null;
    }
  }

  private addLiveSignalPeer(peer: LiveStatePeer): void {
    const list = this.liveSignalPeersByPerson.get(peer.personId) ?? [];
    const filtered = list.filter(existing => existing.connectionId !== peer.connectionId);
    filtered.push(peer);
    this.liveSignalPeersByPerson.set(peer.personId, filtered);
  }

  private removeLiveSignalPeer(connectionId: number): void {
    for (const [personId, list] of this.liveSignalPeersByPerson.entries()) {
      const next = list.filter(existing => existing.connectionId !== connectionId);
      if (next.length === list.length) continue;
      if (next.length === 0) {
        this.liveSignalPeersByPerson.delete(personId);
        this.lastLiveSupplyTimestampByPeer.delete(personId);
        this.latestLiveSupplyByPeer.delete(personId);
      } else {
        this.liveSignalPeersByPerson.set(personId, next);
      }
      break;
    }
  }

  private sendLiveStateFrameToPeer(
    peerPersonId: string,
    streamId: 'fotos:live-demand',
    schema: 'fotos.live-demand.v1',
    payload: FotosLiveStreamDemandPayload,
    timestamp: number,
  ): boolean {
    const sendState = this.liveSignalSendState;
    const peers = this.liveSignalPeersByPerson.get(peerPersonId);
    if (!sendState || !peers || peers.length === 0) return false;
    const frame = {
      schema,
      sequence: ++this.liveSignalSeq,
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

  private handleIncomingLiveStateSignal(peer: LiveStatePeer, message: LiveStateSignal): void {
    if (message.type !== 'state-frame' || message.streamId !== 'fotos:live-supply' || !this.initialized) return;
    const frame = message.frame as unknown as {timestamp?: number; payload?: unknown};
    const supply = extractFotosLiveStreamSupply({
      $type$: 'RuntimeSupply',
      domain: FOTOS_LIVE_STREAM_SYNC_DOMAIN,
      supplierPersonId: peer.personId,
      metadata: frame?.payload,
    });
    if (!supply || supply.supplierPersonId !== peer.personId) return;
    const ts = typeof frame?.timestamp === 'number' && Number.isFinite(frame.timestamp) ? frame.timestamp : Date.now();
    const prevTs = this.lastLiveSupplyTimestampByPeer.get(peer.personId) ?? 0;
    if (ts < prevTs) return;
    this.lastLiveSupplyTimestampByPeer.set(peer.personId, ts);
    this.latestLiveSupplyByPeer.set(peer.personId, supply);
    const manager = this.ensureGalleryLiveManager();
    manager.ensureKnownPeer({
      personId: peer.personId,
      name: this.peerNames.get(peer.personId) ?? supply.deviceName,
      isIom: true,
    });
    manager.setPeerLiveSupply(peer.personId, supply);
    const liveCount = supply.feeds.filter(feed => feed.state === 'live').length;
    console.log(
      `[FireTvRuntime] live-supply direct: peer=${peer.personId.slice(0, 8)} feeds=${supply.feeds.length} live=${liveCount}`,
    );
  }

  private applyLiveStreamSupplyObjectInMemory(obj: unknown): boolean {
    const localPersonId = getInstanceOwnerIdHash();
    if (!localPersonId) return false;
    const localId = String(localPersonId);
    const record = obj as {runtimeInstanceId?: unknown; updatedAt?: unknown};
    if (record.runtimeInstanceId !== buildFotosLiveStreamSupplyRuntimeId(localId)) {
      return false;
    }
    const supply = extractFotosLiveStreamSupply(obj);
    if (!supply || supply.supplierPersonId === localId) return false;
    const updatedAt = typeof record.updatedAt === 'number' && Number.isFinite(record.updatedAt) ? record.updatedAt : 0;
    const prevTs = this.lastLiveSupplyTimestampByPeer.get(supply.supplierPersonId) ?? 0;
    if (updatedAt > 0 && updatedAt <= prevTs && this.latestLiveSupplyByPeer.has(supply.supplierPersonId)) {
      return true;
    }
    if (updatedAt > prevTs) {
      this.lastLiveSupplyTimestampByPeer.set(supply.supplierPersonId, updatedAt);
    }
    this.latestLiveSupplyByPeer.set(supply.supplierPersonId, supply);
    const manager = this.ensureGalleryLiveManager();
    manager.ensureKnownPeer({
      personId: supply.supplierPersonId,
      name: this.peerNames.get(supply.supplierPersonId) ?? supply.deviceName,
      isIom: true,
    });
    manager.setPeerLiveSupply(supply.supplierPersonId, supply);
    return true;
  }

  private async writeLocalLiveStreamDemand(
    peerId: string,
    localPersonId: string,
    demand: FotosLiveStreamDemandPayload,
    now?: number,
  ): Promise<void> {
    const t0 = Date.now();
    const record = buildFotosLiveStreamRuntimeDemand({
      demanderPersonId: localPersonId,
      supplierPersonId: peerId,
      audience: demand.audience,
      watches: demand.watches,
      now,
    });
    const idHash = await calculateIdHashOfObj({
      $type$: 'RuntimeDemand',
      domain: record.domain,
      demanderPersonId: record.demanderPersonId,
      demandId: record.demandId,
    } as never);
    this.recordLiveStreamSyncHash(idHash);
    // Always invoke createAccess(ADD): one.core skips disk writes when the grant set is
    // unchanged while ensuring KNOWN_ACCESS_GRANTS is hydrated for CHUM live wakeups.
    await createAccess([{
      id: idHash as never,
      person: [peerId as SHA256IdHash<Person>],
      hashGroup: [],
      mode: SET_ACCESS_MODE.ADD,
    }]);
    await storeVersionedObject(record as never);
    console.log(
      `[FireTvRuntime] live-demand write (${Date.now() - t0}ms): peer=${peerId.slice(0, 8)} watches=${demand.watches.map(w => `${w.streamId}:${w.mode}`).join(',') || 'none'}`,
    );
    const hasActiveWatch = demand.watches.some(watch => watch.mode === 'watch');
    const hasActiveLane = this.laneSource.active().some(lane => lane.peerPersonId === peerId);
    const connectionsModel = this.connectionModule?.connectionsModel;
    if (hasActiveWatch && !hasActiveLane && connectionsModel?.state?.currentState === 'Initialised') {
      void Promise.resolve(connectionsModel.ensureCommServerConnectionsActive?.())
        .catch(() => {})
        .then(() => connectionsModel.enableConnectionsToPerson(peerId as SHA256IdHash<Person>))
        .catch(error => {
          console.warn(`[FireTvRuntime] Failed to wake CHUM route for live demand peer=${peerId.slice(0, 8)}:`, error);
        });
    }
  }

  private recordLiveStreamSyncHash(hash: unknown): void {
    const key = typeof hash === 'string' ? hash : String(hash ?? '');
    if (!key) return;
    if (this.liveStreamSyncHashes.size > 256) {
      this.liveStreamSyncHashes.clear();
    }
    this.liveStreamSyncHashes.add(key);
  }

  private scheduleLiveStreamSupplyRefresh(delayMs = 60): void {
    if (!this.initialized) return;
    if (this.liveSupplyRefreshTimer) {
      clearTimeout(this.liveSupplyRefreshTimer);
    }
    this.liveSupplyRefreshTimer = setTimeout(() => {
      this.liveSupplyRefreshTimer = undefined;
      void this.refreshLiveStreamSupplies();
    }, delayMs);
  }

  private async refreshLiveStreamSupplies(): Promise<void> {
    if (!this.initialized) return;
    this.liveSupplyRefreshDirty = true;
    if (this.liveSupplyRefreshActive) return this.liveSupplyRefreshActive;
    const run = (async () => {
      while (this.liveSupplyRefreshDirty && this.initialized) {
        this.liveSupplyRefreshDirty = false;
        const localPersonId = getInstanceOwnerIdHash();
        if (!localPersonId) return;
        const localId = String(localPersonId);
        const manager = this.ensureGalleryLiveManager();
        try {
          const peers = this.peerNames.size > 0
            ? [...this.peerNames.entries()].map(([id, name]) => ({
                id,
                name,
                connected: this.lastConnectedPeerIds.has(id),
              }))
            : await this.projectPeers();
          manager.setKnownPeers(peers.map(peer => ({
            personId: peer.id,
            name: peer.name,
            isIom: true,
          })));
          const activePeerIds = new Set(this.laneSource.active().map(lane => lane.peerPersonId));
          let totalFeeds = 0;
          await Promise.all(peers.map(async peer => {
            const isOnline = activePeerIds.has(peer.id);
            if (!isOnline) {
              this.latestLiveSupplyByPeer.delete(peer.id);
              this.lastLiveSupplyTimestampByPeer.delete(peer.id);
            }
            const cachedSupply = isOnline ? this.latestLiveSupplyByPeer.get(peer.id) : undefined;
            const [supply, demand] = await Promise.all([
              !isOnline
                ? Promise.resolve(null)
                : cachedSupply !== undefined
                  ? Promise.resolve(cachedSupply)
                  : this.readPeerLiveStreamSupply(peer.id, localId),
              this.readLocalLiveStreamDemand(peer.id, localId),
            ]);
            if (isOnline && supply && cachedSupply === undefined) {
              this.latestLiveSupplyByPeer.set(peer.id, supply);
            }
            if (supply) totalFeeds += supply.feeds.length;
            manager.setPeerLiveSupply(peer.id, supply);
            if (demand) {
              manager.setPeerLiveDemand(peer.id, demand);
            }
          }));
          console.log(`[FireTvRuntime] live-supply refresh: peers=${peers.length} onlinePeers=${activePeerIds.size} suppliedFeeds=${totalFeeds}`);
        } catch (error) {
          console.warn('[FireTvRuntime] Failed to refresh live stream supplies:', error);
        }
      }
    })().finally(() => {
      if (this.liveSupplyRefreshActive === run) {
        this.liveSupplyRefreshActive = undefined;
      }
    });
    this.liveSupplyRefreshActive = run;
    return run;
  }

  subscribeLiveCast(listener: (liveCast: FireTvLiveCastState | undefined) => void): () => void {
    this.liveCastListeners.add(listener);
    listener(this.liveCastState);
    return () => {
      this.liveCastListeners.delete(listener);
    };
  }

  subscribeLiveFeeds(listener: (feeds: FireTvLiveCastState[]) => void): () => void {
    this.liveFeedListeners.add(listener);
    listener(this.liveFeedsState);
    return () => {
      this.liveFeedListeners.delete(listener);
    };
  }

  async acceptLiveCast(sessionId: string): Promise<void> {
    await this.liveReceiver?.accept(sessionId);
    // When combining WebRTC + direct QuicVC simultaneously from a shared ESP32-CAM,
    // dial direct feeds to balanced VGA so both streams share the 2.4 GHz link cleanly.
    if (this.directLiveFeeds.length > 0) {
      const hw = getFireHardwareModule();
      const balanced = JSON.stringify({frameSize: 'VGA', fps: 12, jpegQuality: 16});
      for (const feed of this.directLiveFeeds) {
        if (feed.feedId && hw?.configureEsp32CameraFeed) {
          void hw.configureEsp32CameraFeed(feed.feedId, balanced).catch(() => {});
        } else if (hw?.configureEsp32Camera) {
          void hw.configureEsp32Camera(balanced).catch(() => {});
        }
      }
    }
  }

  async rejectLiveCast(sessionId: string): Promise<void> {
    await this.liveReceiver?.reject(sessionId);
  }

  async stopLiveFeed(sessionId: string): Promise<void> {
    const stoppedDirect = await this.directCameraReceiver?.stopFeed(sessionId);
    if (stoppedDirect) return;
    const rtc = this.webRtcLiveFeeds.find(candidate => candidate.sessionId === sessionId);
    if (rtc?.peerPersonId) {
      await this.galleryLiveManager?.clearRemoteWatch(rtc.peerPersonId, rtc.streamId);
    }
    await this.liveReceiver?.stopSession(sessionId);
  }

  async stopLiveCast(): Promise<void> {
    await Promise.all([
      this.galleryLiveManager?.clearAllRemoteWatches(),
      this.liveReceiver?.stopActive(),
      this.directCameraReceiver?.stop(),
    ]);
    this.publishMergedLiveCastState();
  }

  async connectDirectEsp32Camera(
    endpoint: DirectEsp32CameraEndpoint,
    demand?: DirectEsp32CameraDemand,
  ): Promise<void> {
    if (!this.directCameraReceiver) {
      this.startLiveCastReceiver();
    }
    const multiFeedDemand: DirectEsp32CameraDemand =
      this.webRtcLiveFeeds.length > 0
        ? {targetWidth: 640, targetHeight: 480, preferredFps: 12, ...demand}
        : (demand ?? {});
    await this.directCameraReceiver?.connectFeed(endpoint, multiFeedDemand);
  }

  private wirePairedPeerConnections(connection: ConnectionModule, trust: TrustModule | undefined): void {
    const connectionsModel = connection.connectionsModel;
    if (!connectionsModel) return;
    const demander = createPeerConnectionDemander({
      isReady: () => this.initialized && connectionsModel.state.currentState === 'Initialised',
      getOwnerId: () => getInstanceOwnerIdHash(),
      listOtherPersonIds: async () => {
        const others = await this.core.leuteModel.others();
        const ids: string[] = [];
        for (const someone of others) {
          ids.push(String(await someone.mainIdentity()));
        }
        return ids;
      },
      getTrustLevel: trust?.trustPlan
        ? async personId => (await trust.trustPlan.getTrustLevel({personId: personId as SHA256IdHash<Person>})).trustLevel
        : undefined,
      isConnectionEnabled: personId => connectionsModel.connectionsEnabledToPerson(personId as SHA256IdHash<Person>),
      enableConnectionsToPerson: async personId => {
        console.log(`[FireTvRuntime] Enabling CHUM routes for paired peer ${personId.substring(0, 8)}...`);
        await connectionsModel.enableConnectionsToPerson(personId as SHA256IdHash<Person>);
      },
      onError: (personId, error) => {
        console.error(`[FireTvRuntime] Failed to enable CHUM routes for peer ${personId.substring(0, 8)}:`, error);
      },
    });
    const trigger = () => {
      void demander.schedule();
    };
    if (connectionsModel.state.currentState === 'Initialised') {
      trigger();
    } else if (connectionsModel.state.onStateChange?.listen) {
      this.peerConnectionCleanups.push(
        connectionsModel.state.onStateChange.listen((_src: unknown, dst: string) => {
          if (dst === 'Initialised') trigger();
        }),
      );
    }
    if (connection.onContactsChanged?.listen) {
      this.peerConnectionCleanups.push(connection.onContactsChanged.listen(trigger));
    }
    if (connectionsModel.pairing?.onPairingAcknowledgementCommitted) {
      this.peerConnectionCleanups.push(
        connectionsModel.pairing.onPairingAcknowledgementCommitted((initiatedLocally) => {
          if (!initiatedLocally) trigger();
        }),
      );
    }
    this.peerConnectionCleanups.push(
      onChumEnd.addListener(options => {
        console.log('[FireTvRuntime] CHUM session ended', {
          remotePerson: String(options.remotePersonId ?? '').slice(0, 8),
          remoteInstance: String(options.remoteInstanceName ?? '').slice(0, 16),
          connection: options.connection?.connId,
        });
      }),
    );
    if (connectionsModel.onConnectionError?.listen) {
      this.peerConnectionCleanups.push(
        connectionsModel.onConnectionError.listen((error: unknown, conn: {id?: number}, _lp: unknown, _li: unknown, remotePersonId: unknown) => {
          console.warn('[FireTvRuntime] Connection error', {
            connId: conn?.id,
            remotePerson: String(remotePersonId ?? '').slice(0, 8),
            error: error instanceof Error ? error.message : String(error),
          });
        }),
      );
    }
    const diagBus = createMessageBus('FireTvChumDiag');
    const onDiagLog = (src: string, ...args: unknown[]) => {
      const text = args.map(arg => (arg instanceof Error ? `${arg.message}` : String(arg))).join(' ');
      if (
        src === 'chum-sync'
        || text.includes('ERROR')
        || text.includes('BAD REQUEST')
        || text.includes('ENDED')
        || text.includes('Failure')
        || text.includes('DECLINED')
        || text.includes('declined')
      ) {
        console.warn(`[FireTvRuntime][${src}]`, text);
      }
    };
    for (const channel of [
      'chum-importer:log',
      'chum-exporter:log',
      'chum-sync:log',
      'chum-sync:alert',
      'chum-importer:error',
      'chum-sync:error',
      'chum-importer-request-functions:error',
    ]) {
      diagBus.on(channel, onDiagLog);
      this.peerConnectionCleanups.push(() => diagBus.remove(channel, onDiagLog));
    }
  }

  private async ensureDeviceProfileName(): Promise<boolean> {
    try {
      const me = await this.core.leuteModel.me();
      const mainProfileId = me.mainProfileLazyLoad().idHash;
      const {obj: rawProfile} = await getObjectByIdHash(mainProfileId);
      const descriptionHashes = Array.isArray(rawProfile.personDescription) ? rawProfile.personDescription : [];
      const descriptions = await Promise.all(
        descriptionHashes.map(hash => getObject(hash).catch(() => undefined)),
      );
      const names = descriptions.filter(
        (d): d is {$type$: 'PersonName'; name: string} => d?.$type$ === 'PersonName' && typeof d.name === 'string',
      );
      const needsCreate = names.length === 0;
      const needsLegacyRename = !needsCreate && names.every(entry => /^Fire-[a-f0-9]{32}$/i.test(entry.name.trim()));
      if (!needsCreate && !needsLegacyRename) {
        return false;
      }
      const profile = await me.mainProfile();
      const loadedNames = profile.personDescriptions.filter(
        (d): d is {$type$: 'PersonName'; name: string} => d.$type$ === 'PersonName',
      );
      if (loadedNames.length === 0) {
        profile.personDescriptions.push({$type$: 'PersonName', name: DEVICE_NAME});
        await profile.saveAndLoad();
        return true;
      } else if (loadedNames.every(entry => /^Fire-[a-f0-9]{32}$/i.test(entry.name.trim()))) {
        for (const entry of loadedNames) entry.name = DEVICE_NAME;
        await profile.saveAndLoad();
        return true;
      }
      return false;
    } catch {
      // Non-fatal: pairing still succeeds even if updating a legacy display name fails.
      return false;
    }
  }

  private get core(): CoreModule {
    const core = this.registry?.getModule<CoreModule>('CoreModule');
    if (!core) throw new Error('The Fire TV core module is unavailable');
    return core;
  }

  private invalidateSignatureCache(clearPersisted = false): void {
    this.trustVerificationEpoch += 1;
    this.signatureVerificationCache.clear();
    if (clearPersisted) {
      void this.persistedSignatureProofs.clear(this.bootStorage);
    }
  }

  private verifyShareSignature(signature: Signature, signatureHash?: string): Promise<boolean> {
    const issuerStr = String(signature.issuer);
    const dataStr = String(signature.data);
    const cacheKey = signatureHash || `${issuerStr}:${dataStr}`;
    const cached = this.signatureVerificationCache.get(cacheKey);
    if (cached !== undefined) return Promise.resolve(cached);
    if (signatureHash && this.persistedSignatureProofs.hasVerified(signatureHash, issuerStr, dataStr)) {
      this.signatureVerificationCache.set(cacheKey, true);
      return Promise.resolve(true);
    }
    const epoch = this.trustVerificationEpoch;
    const run = this.signatureVerifyQueue.then(async () => {
      const hit = this.signatureVerificationCache.get(cacheKey);
      if (hit !== undefined) return hit;
      // Yield to the macrotask queue before pure-JS Ed25519 verification on Fire TV
      // ARMv7 so WebSocket keepalive pings and incoming CHUM frames are never starved.
      await new Promise(resolve => setTimeout(resolve, 0));
      if (!this.initialized) return false;
      const verified = await this.core.leuteModel.trust.verifySignatureWithTrustedKeys(signature);
      if (epoch === this.trustVerificationEpoch) {
        this.signatureVerificationCache.set(cacheKey, verified);
        if (verified && signatureHash) {
          this.persistedSignatureProofs.recordVerified(signatureHash, issuerStr, dataStr);
        }
      }
      return verified;
    });
    this.signatureVerifyQueue = run.catch(() => {});
    return run;
  }

  private async readPeerCollectionSupply(
    peerId: string,
    localPersonId: string,
  ): Promise<FotosCollectionSupplyPayload | null> {
    try {
      const idHash = await calculateIdHashOfObj({
        $type$: 'RuntimeSupply',
        domain: FOTOS_COLLECTION_SYNC_DOMAIN,
        supplierPersonId: peerId,
        runtimeInstanceId: buildFotosCollectionSupplyRuntimeId(localPersonId),
      } as never);
      const stored = await getObjectByIdHash(idHash as never);
      return extractFotosCollectionSupply(stored?.obj);
    } catch {
      return null;
    }
  }

  private async readLocalCollectionDemand(
    peerId: string,
    localPersonId: string,
  ): Promise<FotosCollectionDemandPayload | null> {
    try {
      const idHash = await calculateIdHashOfObj({
        $type$: 'RuntimeDemand',
        domain: FOTOS_COLLECTION_SYNC_DOMAIN,
        demanderPersonId: localPersonId,
        demandId: buildFotosCollectionDemandId(peerId),
      } as never);
      const stored = await getObjectByIdHash(idHash as never);
      return extractFotosCollectionDemand(stored?.obj);
    } catch {
      return null;
    }
  }

  private async writeLocalCollectionDemand(
    peerId: string,
    localPersonId: string,
    demand: FotosCollectionDemandPayload,
  ): Promise<void> {
    const record = buildFotosCollectionRuntimeDemand({
      demanderPersonId: localPersonId,
      supplierPersonId: peerId,
      defaultPolicy: demand.defaultPolicy,
      entries: demand.entries,
    });
    const idHash = await calculateIdHashOfObj({
      $type$: 'RuntimeDemand',
      domain: record.domain,
      demanderPersonId: record.demanderPersonId,
      demandId: record.demandId,
    } as never);
    await createAccess([{
      id: idHash as never,
      person: [peerId as SHA256IdHash<Person>],
      hashGroup: [],
      mode: SET_ACCESS_MODE.ADD,
    }]);
    await storeVersionedObject(record as never);
  }

  async toggleCollectionDemand(peerId: string, item: FireTvPeerSyncItem): Promise<void> {
    const localPersonId = getInstanceOwnerIdHash();
    if (!localPersonId || !peerId) return;
    const current = await this.readLocalCollectionDemand(peerId, String(localPersonId));
    const next = applyCollectionDemandToggle(current, {
      supplierPersonId: peerId,
      item,
    });
    await this.writeLocalCollectionDemand(peerId, String(localPersonId), next);
  }

  async setPeerDemandPolicy(peerId: string, action: 'sync-all' | 'pause-all'): Promise<void> {
    const localPersonId = getInstanceOwnerIdHash();
    if (!localPersonId || !peerId) return;
    const current = await this.readLocalCollectionDemand(peerId, String(localPersonId));
    const next = applyBulkCollectionDemandPolicy(current, {
      supplierPersonId: peerId,
      action,
    });
    await this.writeLocalCollectionDemand(peerId, String(localPersonId), next);
  }

  async projectGalleries(): Promise<ProjectedGalleriesResult> {
    const startedAt = Date.now();
    const subject = getInstanceOwnerIdHash();
    if (!subject) throw new Error('The Fire TV photo recipient is unavailable');
    const localPersonId = String(subject);
    const trustWaitStartedAt = Date.now();
    await this.core.leuteModel.trust.waitForPendingTrustUpdates();
    const waitTrustMs = Date.now() - trustWaitStartedAt;
    const scopesStartedAt = Date.now();
    let verifyCalls = 0;
    let verifyMs = 0;
    const scopes = await projectReceivedFotosShares(localPersonId, async (signature, signatureHash) => {
      verifyCalls += 1;
      const t0 = Date.now();
      try {
        return await this.verifyShareSignature(signature as Signature, signatureHash);
      } finally {
        verifyMs += Date.now() - t0;
      }
    });
    const scopesMs = Date.now() - scopesStartedAt;
    void this.persistedSignatureProofs.flush(this.bootStorage);
    const trustDiag = (this.core.leuteModel.trust as {getDiagnostics?: () => unknown}).getDiagnostics?.();
    console.log(`[FotosFlow][perf] T6.verify-scopes: scopes=${scopes.length} total=${scopesMs}ms verifyCalls=${verifyCalls} verifyMs=${verifyMs}ms`, trustDiag ? JSON.stringify(trustDiag) : '');
    console.log(`[FireTvRuntime][perf] projectPhotos scopes (${Date.now() - startedAt}ms):`, scopes.map(scope => ({
      status: scope.status,
      verified: scope.verified,
      photos: scope.photoCount,
      scope: `${scope.scope.kind}:${scope.scope.id}`,
      ...(scope.scopeName ? {scopeName: scope.scopeName} : {}),
      issuer: scope.issuer.slice(0, 8),
      ...(scope.invalidReason ? {invalidReason: scope.invalidReason} : {}),
    })));

    // If initial peer projection is running concurrently, wait for it only after
    // scope verification has overlapped with it so knownPeerIds is complete.
    if (this.peerNames.size === 0 && this.activePeerProjection) {
      await this.activePeerProjection.catch(() => {});
    }
    // Read collection Supply (from peers) and local Demand (from this TV) in parallel.
    const knownPeerIds = new Set<string>(this.peerNames.keys());
    for (const scope of scopes) {
      if (scope.issuer && scope.issuer !== localPersonId) knownPeerIds.add(scope.issuer);
    }
    const peerIds = [...knownPeerIds];
    const supplyByPeer = new Map<string, FotosCollectionSupplyPayload | null>();
    const demandByPeer = new Map<string, FotosCollectionDemandPayload | null>();
    await Promise.all(peerIds.map(async peerId => {
      const [supply, demand] = await Promise.all([
        this.readPeerCollectionSupply(peerId, localPersonId),
        this.readLocalCollectionDemand(peerId, localPersonId),
      ]);
      supplyByPeer.set(peerId, supply);
      demandByPeer.set(peerId, demand);
    }));

    const materializeStartedAt = Date.now();
    const budgetBytes = computeEffectiveBudget(
      await this.cache.freeSpaceBytes(), await this.cache.totalDiskBytes());
    this.cache.setBudgetBytes(budgetBytes);
    this.photoBlobs.clear();
    const result = await projectVerifiedGalleries(scopes, {
      entryId: async entry => {
        const cached = this.entryIdCache.get(entry.contentHash);
        if (cached) return cached;
        const computed = String(await calculateIdHashOfObj({$type$: 'FotosEntry', contentHash: entry.contentHash}));
        this.entryIdCache.set(entry.contentHash, computed);
        return computed;
      },
      getVariant: async hash => {
        const cached = this.variantCache.get(hash);
        if (cached) return cached;
        const loaded = await getObjectWithType(hash as SHA256Hash<FotosMediaVariant>, 'FotosMediaVariant');
        this.variantCache.set(hash, loaded);
        return loaded;
      },
      mediaUri: (hash, mime) => this.cache.resolve(hash, mime),
    }, {
      cache: this.cache,
      budgetBytes,
      onResolvedBlob: (entryId, blobHash) => {
        let hashes = this.photoBlobs.get(entryId);
        if (!hashes) {
          hashes = new Set();
          this.photoBlobs.set(entryId, hashes);
        }
        hashes.add(blobHash);
      },
    }, {
      peerNames: this.peerNames,
      isScopeDemanded: (issuer, scope) => isFotosScopeDemanded(demandByPeer.get(issuer), scope),
    });

    const peerSync: FireTvPeerSyncOverview[] = peerIds
      .map(peerId => {
        const supply = supplyByPeer.get(peerId) ?? null;
        const demand = demandByPeer.get(peerId) ?? null;
        const items = reconcilePeerCollectionSyncState({
          peerId,
          scopes,
          supply,
          demand,
          resolveScopeTitle: scope => deriveSharedGalleryTitle(scope, scope.entries),
          resolveGalleryId: scope => sharedGalleryId(scope),
        });
        return {
          peerId,
          peerName: this.peerNames.get(peerId) ?? 'Fotos device',
          connected: this.lastConnectedPeerIds.has(peerId),
          hasSupplyCatalog: supply !== null,
          items,
        };
      })
      .sort((left, right) => {
        if (left.connected !== right.connected) return left.connected ? -1 : 1;
        return left.peerName.localeCompare(right.peerName);
      });

    const materializeMs = Date.now() - materializeStartedAt;
    const totalMs = Date.now() - startedAt;
    console.log(`[FotosFlow][perf] T7.fire-tv-projectPhotos: waitTrust=${waitTrustMs}ms scopes=${scopesMs}ms materialize=${materializeMs}ms total=${totalMs}ms photos=${result.photos.length} galleries=${result.collections.length}`);
    const demandedScopes = scopes.filter(scope =>
      scope.status === 'active' && scope.verified && isFotosScopeDemanded(demandByPeer.get(scope.issuer), scope.scope),
    );
    this.projectedVideosByPeer = indexProjectedVideosByPeer(demandedScopes);
    return {...result, peerSync};
  }

  async projectPhotos() {
    const result = await this.projectGalleries();
    return result.photos;
  }

  async projectPeers(): Promise<FireTvPeerStatus[]> {
    const startedAt = Date.now();
    const run = (async (): Promise<FireTvPeerStatus[]> => {
      const ownerId = getInstanceOwnerIdHash();
      const module = this.registry?.getModule<ConnectionModule>('ConnectionModule');
      const connectionsInfo = module?.connectionsModel?.connectionsInfo?.() ?? [];
      const connectedPersonIds = new Set<string>();
      for (const info of connectionsInfo) {
        if (info?.isConnected && typeof info.remotePersonId === 'string' && info.remotePersonId !== ownerId) {
          connectedPersonIds.add(info.remotePersonId);
        }
      }

      if (this.contactsCacheDirty || this.cachedContactNames.size === 0) {
        try {
          const others = await this.core.leuteModel.others();
          const resolved = await Promise.all(others.map(async someone => {
            const personId = String(await someone.mainIdentity());
            if (!personId || personId === ownerId) return null;
            let name = 'Fotos device';
            try {
              // Read only Profile.personDescription instead of someone.mainProfile() so a peer
              // with dozens of historical OneInstanceEndpoints does not trigger 50+ bridge reads
              // just to resolve a display name.
              const mainProfileId = someone.mainProfileLazyLoad().idHash;
              const {obj: rawProfile} = await getObjectByIdHash(mainProfileId);
              const descriptionHashes = Array.isArray(rawProfile.personDescription) ? rawProfile.personDescription : [];
              const descriptions = await Promise.all(
                descriptionHashes.map(hash => getObject(hash).catch(() => undefined)),
              );
              const personName = descriptions.find(
                (d): d is {$type$: 'PersonName'; name: string} =>
                  d?.$type$ === 'PersonName' && typeof d.name === 'string' && d.name.trim().length > 0,
              );
              if (personName) name = personName.name.trim();
            } catch {
              // Keep default fallback display name if profile descriptions are unavailable.
            }
            return [personId, name] as const;
          }));
          this.cachedContactNames.clear();
          for (const entry of resolved) {
            if (entry) this.cachedContactNames.set(entry[0], entry[1]);
          }
          this.contactsCacheDirty = false;
        } catch {
          // Fall back to cached names / live connections if contact enumeration is temporarily unavailable.
        }
      }

      const peersById = new Map<string, FireTvPeerStatus>();
      for (const [personId, name] of this.cachedContactNames) {
        peersById.set(personId, {
          id: personId,
          name,
          connected: connectedPersonIds.has(personId),
        });
      }

      for (const personId of connectedPersonIds) {
        if (!peersById.has(personId)) {
          peersById.set(personId, {
            id: personId,
            name: 'Fotos device',
            connected: true,
          });
        }
      }

      const sorted = [...peersById.values()].sort((left, right) => {
        if (left.connected !== right.connected) return left.connected ? -1 : 1;
        return left.name.localeCompare(right.name);
      });
      this.peerNames.clear();
      this.lastConnectedPeerIds = new Set(connectedPersonIds);
      for (const peer of sorted) this.peerNames.set(peer.id, peer.name);
      console.log(`[FireTvRuntime][perf] projectPeers: ${Date.now() - startedAt}ms (others=${this.cachedContactNames.size}, peers=${sorted.length})`);
      return sorted;
    })();
    this.activePeerProjection = run;
    try {
      return await run;
    } finally {
      if (this.activePeerProjection === run) this.activePeerProjection = undefined;
    }
  }

  subscribePeers(listener: () => void): () => void {
    const module = this.registry?.getModule<ConnectionModule>('ConnectionModule');
    const cleanups: Array<() => void> = [];
    let debounceTimer: ReturnType<typeof setTimeout> | undefined;
    const scheduleNotify = () => {
      if (debounceTimer) return;
      debounceTimer = setTimeout(() => {
        debounceTimer = undefined;
        listener();
      }, 120);
    };
    cleanups.push(() => {
      if (debounceTimer) {
        clearTimeout(debounceTimer);
        debounceTimer = undefined;
      }
    });
    if (module?.connectionsModel?.onConnectionsChange) {
      cleanups.push(module.connectionsModel.onConnectionsChange.listen(scheduleNotify));
    } else if (module?.onConnectionsChanged) {
      cleanups.push(module.onConnectionsChanged.listen(scheduleNotify));
    }
    if (module?.onContactsChanged) {
      cleanups.push(module.onContactsChanged.listen(() => {
        this.contactsCacheDirty = true;
        scheduleNotify();
      }));
    }
    if (this.core.leuteModel.onProfileUpdate) {
      cleanups.push(this.core.leuteModel.onProfileUpdate.listen(() => {
        this.contactsCacheDirty = true;
        listener();
      }));
    }
    return () => { for (const cleanup of cleanups) cleanup(); };
  }

  async touchPhoto(id: string): Promise<void> {
    for (const hash of this.photoBlobs.get(id) ?? []) this.cache.touchHash(hash);
  }

  /**
   * Open a stream lease for one video content hash and return the
   * lease-bound playback URL. The sender's `lan-http` endpoint already
   * carries the `?lease=` bearer; the TV appends nothing.
   */
  async openVideoLease(contentHash: string): Promise<FireTvVideoLease | undefined> {
    let lease;
    try {
      lease = await this.streamClient.openStream(contentHash, 'original');
    } catch {
      return undefined;
    }
    const endpoint = lease.endpoints.find(
      candidate => candidate.kind === 'lan-http' && isAllowedLanStreamUrl(candidate.url),
    );
    if (!endpoint || endpoint.kind !== 'lan-http') {
      await this.streamClient.closeStream(lease.leaseId);
      return undefined;
    }
    this.renewalStops.set(lease.leaseId, this.streamClient.startRenewal(lease.leaseId, () => {
      this.stopRenewals([lease.leaseId]);
      this.onLeaseRevoked?.([lease.leaseId]);
    }));
    return {leaseId: lease.leaseId, url: endpoint.url};
  }

  closeVideoLease(leaseId: string): void {
    this.stopRenewals([leaseId]);
    void this.streamClient.closeStream(leaseId);
  }

  hasVideoLease(leaseId: string): boolean {
    return this.streamClient.getLease(leaseId) !== undefined;
  }

  /** Authorization retired: revoke every open video lease now. */
  handleAuthorizationChanged(): void {
    this.projectedVideosByPeer.clear();
    const renewals = [...this.renewalStops.keys()];
    this.stopRenewals(renewals);
    this.streamClient.handleAuthorizationChanged(() => false);
  }

  private stopRenewals(leaseIds: readonly string[]): void {
    for (const leaseId of leaseIds) {
      const stop = this.renewalStops.get(leaseId);
      this.renewalStops.delete(leaseId);
      try {
        stop?.();
      } catch {
        // Renewal timers are best-effort; the lease itself always drops.
      }
    }
  }

  getCacheStats(): BlobMediaCacheStats {
    return this.cache.getStats();
  }

  async projectUsbGalleries(): Promise<UsbDiscoveryResult> {
    const hw = getFireHardwareModule();
    if (!hw) return {volumes: [], collections: [], photos: []};
    return discoverUsbGalleries(hw);
  }

  subscribeUsbChanges(listener: () => void): () => void {
    const hw = getFireHardwareModule();
    if (!hw) return () => {};
    const sub = hw.addListener('onStorageChanged', () => listener());
    return () => sub.remove();
  }

  private updateVoiceStatus(patch: Partial<FireVoiceStatus>): FireVoiceStatus {
    this.voiceStatus = {...this.voiceStatus, ...patch};
    this.galleryLiveManager?.updateVoiceStatus(this.voiceStatus);
    for (const listener of this.voiceListeners) listener(this.voiceStatus);
    return this.voiceStatus;
  }

  subscribeVoiceStatus(listener: (voice: FireVoiceStatus) => void): () => void {
    this.voiceListeners.add(listener);
    listener(this.voiceStatus);
    return () => { this.voiceListeners.delete(listener); };
  }

  private clearVoiceHardwareListeners(): void {
    for (const cleanup of this.voiceHardwareCleanups) cleanup();
    this.voiceHardwareCleanups = [];
  }

  private async armVoiceCapture(): Promise<FireVoiceStatus> {
    const hw = getFireHardwareModule();
    if (!hw) {
      return this.updateVoiceStatus({
        open: true,
        permissionGranted: false,
        state: 'error',
        error: 'Native Fire TV audio module is not available in this build.',
      });
    }
    this.clearVoiceHardwareListeners();
    const stateSub = hw.addListener('onVoiceState', evt => {
      this.updateVoiceStatus({
        state: evt.state === 'stopped' ? 'idle' : evt.state,
        ...(evt.source ? {source: evt.source} : {}),
        ...(evt.state === 'armed' || evt.state === 'stopped' ? {rms: 0, peak: 0} : {}),
        ...(evt.error ? {error: evt.error} : {error: undefined}),
      });
    });
    const chunkSub = hw.addListener('onVoiceChunk', evt => {
      const res = this.voiceStream.sendChunk({
        streamId: evt.utteranceId,
        seq: evt.seq,
        pcmBase64: evt.pcmBase64,
        sampleRate: evt.sampleRate,
        channels: evt.channels,
        rms: evt.rms,
        peak: evt.peak,
        context: this.voiceContext,
      });
      this.updateVoiceStatus({
        state: 'speaking',
        rms: evt.rms,
        peak: evt.peak,
        streamingToPeer: res.streamingToPeer,
        chunksSent: this.voiceStatus.chunksSent + (res.sent ? 1 : 0),
      });
    });
    const endSub = hw.addListener('onVoiceUtteranceEnd', evt => {
      void this.voiceStream.endStream({
        streamId: evt.utteranceId,
        totalChunks: evt.totalChunks,
        durationMs: evt.durationMs,
        reason: evt.reason,
      }).then(sent => {
        this.updateVoiceStatus({
          state: 'armed',
          rms: 0,
          peak: 0,
          utterancesSent: this.voiceStatus.utterancesSent + (sent ? 1 : 0),
        });
      });
    });
    this.voiceHardwareCleanups = [
      () => stateSub.remove(),
      () => chunkSub.remove(),
      () => endSub.remove(),
    ];

    const started = await hw.startVoiceCapture(16000, 100);
    if (!started.ok) {
      this.clearVoiceHardwareListeners();
      return this.updateVoiceStatus({
        open: true,
        permissionGranted: true,
        state: 'error',
        error: started.error || 'Could not start microphone capture.',
      });
    }
    const activeLane = this.voiceStream.pickLane();
    const peerLabel = activeLane
      ? (this.peerNames.get(activeLane.peerPersonId) || activeLane.peerPersonId.slice(0, 8))
      : undefined;
    return this.updateVoiceStatus({
      open: true,
      permissionGranted: true,
      state: 'armed',
      source: started.source,
      streamingToPeer: peerLabel,
      rms: 0,
      peak: 0,
      error: undefined,
    });
  }

  async openVoice(context?: VoiceStreamContext): Promise<FireVoiceStatus> {
    this.voiceContext = context;
    const hw = getFireHardwareModule();
    if (!hw) {
      return this.updateVoiceStatus({
        open: true,
        permissionGranted: false,
        state: 'error',
        error: 'Native Fire TV audio module is not available in this build.',
      });
    }
    const granted = await hw.hasRecordAudioPermission();
    if (!granted) {
      return this.updateVoiceStatus({
        open: true,
        permissionGranted: false,
        state: 'idle',
        rms: 0,
        peak: 0,
        error: undefined,
      });
    }
    return this.armVoiceCapture();
  }

  async grantVoiceConsent(): Promise<FireVoiceStatus> {
    const hw = getFireHardwareModule();
    if (!hw) {
      return this.updateVoiceStatus({
        open: true,
        permissionGranted: false,
        state: 'error',
        error: 'Native Fire TV audio module is not available in this build.',
      });
    }
    const granted = isPermissionGranted(await hw.requestRecordAudioPermission())
      || await hw.hasRecordAudioPermission();
    if (!granted) {
      return this.updateVoiceStatus({
        open: true,
        permissionGranted: false,
        state: 'error',
        error: 'Fire OS did not show the microphone prompt. Choose “Open TV Settings” → Permissions → Microphone, then press Back.',
      });
    }
    return this.armVoiceCapture();
  }

  async openVoiceSettings(): Promise<boolean> {
    const hw = getFireHardwareModule();
    if (!hw) return false;
    return hw.openAppPermissionsSettings();
  }

  async closeVoice(): Promise<void> {
    this.clearVoiceHardwareListeners();
    const hw = getFireHardwareModule();
    if (hw) {
      try { await hw.stopVoiceCapture(); } catch { /* best effort */ }
      try { await hw.stopPlayback(); } catch { /* best effort */ }
    }
    this.updateVoiceStatus({
      open: false,
      state: 'idle',
      rms: 0,
      peak: 0,
      error: undefined,
    });
  }

  subscribeChanges(listener: (change: FireTvChange) => void): () => void {
    const notify = (imported: {kind: string; type: string}) => {
      const change = classifyFotosArrival(imported);
      if (!change) return;
      listener(change);
    };
    const notifyTrustChange = () => {
      this.invalidateSignatureCache(true);
      listener('authorization');
    };
    const personalTrust = this.registry?.getModule<PersonalTrustModule>('PersonalTrustModule');
    if (!personalTrust) throw new Error('The Fire TV personal trust owner is unavailable');
    const cleanups = [
      onVersionedObj.addListener(result => {
        const domain = (result.obj as {domain?: string}).domain;
        if (
          (result.obj.$type$ === 'RuntimeSupply' || result.obj.$type$ === 'RuntimeDemand')
          && domain === FOTOS_LIVE_STREAM_SYNC_DOMAIN
        ) {
          this.recordLiveStreamSyncHash(result.hash);
          this.recordLiveStreamSyncHash(result.idHash);
          return;
        }
        const change = classifyFotosArrival({kind: 'object', type: result.obj.$type$, domain});
        // Immediate revocation/authorization reactivity; media batches are handled via onChumImportBatch.
        if (change === 'authorization') listener(change);
      }),
      onChumImportBatch.addListener(event => {
        const typeCounts = new Map<string, number>();
        let change: FireTvChange | undefined;
        for (const imported of event.batch.imported) {
          typeCounts.set(imported.type, (typeCounts.get(imported.type) ?? 0) + 1);
          const domain = (imported.type === 'RuntimeSupply' || imported.type === 'RuntimeDemand')
            && this.liveStreamSyncHashes.has(String(imported.hash))
            ? FOTOS_LIVE_STREAM_SYNC_DOMAIN
            : undefined;
          const arrivalChange = classifyFotosArrival(domain ? {...imported, domain} : imported);
          if (arrivalChange === 'authorization' || !change) change = arrivalChange;
        }
        console.log('[FireTvRuntime] CHUM import batch:', {
          connId: event.connectionId,
          remote: String(event.remotePersonId).slice(0, 8),
          types: Object.fromEntries(typeCounts),
        });
        if (change) notify({kind: 'object', type: change === 'authorization' ? 'FotosShareManifest' : 'FotosEntry'});
      }),
      this.core.leuteModel.trust.onTrustedKeysChanged.listen(notifyTrustChange),
      this.core.leuteModel.trust.onPersonRightsChanged.listen(notifyTrustChange),
      personalTrust.model.onChanged.listen(notifyTrustChange),
      personalTrust.model.onOwnerCredentialChanged.listen(notifyTrustChange),
      personalTrust.model.onOwnerCredentialProjectionChanged.listen(notifyTrustChange),
      personalTrust.model.onOwnerCredentialRevoked.listen(notifyTrustChange),
    ];
    return () => { for (const cleanup of cleanups) cleanup(); };
  }

  subscribeChumEnd(listener: () => void): () => void {
    return onChumEnd.addListener(() => {
      listener();
    });
  }

  subscribeSyncActivity(listener: (count: number) => void): () => void {
    const cleanups = [
      onChumImportBatch.addListener(event => {
        let photoEntries = 0;
        let relevant = false;
        for (const imported of event.batch.imported) {
          if (imported.type === 'FotosEntry') {
            photoEntries += 1;
            relevant = true;
          } else {
            const domain = (imported.type === 'RuntimeSupply' || imported.type === 'RuntimeDemand')
              && this.liveStreamSyncHashes.has(String(imported.hash))
              ? FOTOS_LIVE_STREAM_SYNC_DOMAIN
              : undefined;
            if (classifyFotosArrival(domain ? {...imported, domain} : imported)) {
              relevant = true;
            }
          }
        }
        if (relevant) listener(photoEntries);
      }),
    ];
    return () => { for (const cleanup of cleanups) cleanup(); };
  }

  subscribePairingSuccess(listener: (token: string) => void): () => void {
    const module = this.registry?.getModule<ConnectionModule>('ConnectionModule');
    const pairing = module?.connectionsModel?.pairing;
    // Wait for the authenticated acknowledgement barrier (after the peer receives
    // `success` and sends `success_received`) so Fire TV never claims success if
    // the pairing transport dropped before reaching the phone.
    const event = pairing?.onPairingAcknowledged ?? pairing?.onPairingSuccess;
    if (!event) return () => {};
    return event((initiatedLocally, _localPerson, _localInstance, _remotePerson, _remoteInstance, token) => {
      if (!initiatedLocally) listener(String(token ?? ''));
    });
  }

  subscribePairingProgress(listener: (event: {token: string; active: boolean}) => void): () => void {
    const module = this.registry?.getModule<ConnectionModule>('ConnectionModule');
    const pairing = module?.connectionsModel?.pairing;
    if (!pairing?.onPairingPeerAuthenticated) return () => {};
    const cleanups = new Set<() => void>();
    const activeByToken = new Map<string, Set<() => void>>();
    const unsubAuth = pairing.onPairingPeerAuthenticated((conn, _remotePerson, _remoteInstance, token) => {
      const normalizedToken = String(token ?? '');
      let finished = false;
      let unsubState: (() => void) | undefined;
      const finish = () => {
        if (finished) return;
        finished = true;
        if (unsubState) {
          unsubState();
          cleanups.delete(unsubState);
          unsubState = undefined;
        }
        const finishers = activeByToken.get(normalizedToken);
        finishers?.delete(finish);
        if (finishers && finishers.size === 0) activeByToken.delete(normalizedToken);
        listener({token: normalizedToken, active: false});
      };
      let finishers = activeByToken.get(normalizedToken);
      if (!finishers) {
        finishers = new Set();
        activeByToken.set(normalizedToken, finishers);
      }
      finishers.add(finish);
      listener({token: normalizedToken, active: true});
      const currentState = conn?.state?.currentState;
      if (currentState === 'closed') {
        finish();
        return;
      }
      if (conn?.state?.onStateChange?.listen) {
        unsubState = conn.state.onStateChange.listen((_src: unknown, dst: string) => {
          if (dst === 'closed') finish();
        });
        cleanups.add(unsubState);
      }
    });
    cleanups.add(unsubAuth);
    if (pairing.onPairingAcknowledged) {
      const unsubAck = pairing.onPairingAcknowledged((initiatedLocally, _lp, _li, _rp, _ri, token) => {
        if (initiatedLocally) return;
        const normalizedToken = String(token ?? '');
        const finishers = activeByToken.get(normalizedToken);
        if (!finishers) return;
        for (const finish of [...finishers]) finish();
      });
      cleanups.add(unsubAck);
    }
    return () => {
      activeByToken.clear();
      for (const cleanup of cleanups) cleanup();
      cleanups.clear();
    };
  }

  setKeyMismatchHandler(handler: ((request: FireTvKeyMismatchRequest) => Promise<boolean>) | undefined): void {
    this.keyMismatchHandler = handler;
  }

  async createPairingInvitation(): Promise<string> {
    const module = this.registry?.getModule<ConnectionModule>('ConnectionModule');
    if (!module?.connectionPlan) throw new Error('Pairing is unavailable before the connection module is ready');
    // Standard IoP opens a full-content CHUM lane right after pairing.
    // Primed pairing routes are classified as infrastructureOnly (phone-book mode)
    // by ConnectionModule, which stalls photo sync until a separate CHUM lane opens.
    const response = await module.connectionPlan.createPairingInvitation({
      mode: 'IoP',
    });
    if (!response.success || !response.invitation?.url) {
      throw new Error(response.error || 'The connection module did not return a pairing invitation');
    }
    return response.invitation.url;
  }

  async close(): Promise<void> {
    this.initialized = false;
    this.networkingStarted = false;
    this.cachedContactNames.clear();
    this.contactsCacheDirty = true;
    this.liveSupplyRefreshDirty = false;
    this.liveSupplyRefreshActive = undefined;
    if (this.liveSupplyRefreshTimer) {
      clearTimeout(this.liveSupplyRefreshTimer);
      this.liveSupplyRefreshTimer = undefined;
    }
    this.liveStreamSyncHashes.clear();
    this.watchDemandStartedAt.clear();
    this.liveSignalSendState = undefined;
    this.liveSignalPeersByPerson.clear();
    this.lastLiveSupplyTimestampByPeer.clear();
    this.latestLiveSupplyByPeer.clear();
    this.projectedVideosByPeer.clear();
    this.stopRenewals([...this.renewalStops.keys()]);
    this.streamClient.handleAuthorizationChanged(() => false);
    this.liveReceiverUnsub?.();
    this.liveReceiverUnsub = undefined;
    try {
      await this.liveReceiver?.dispose();
    } catch {
      // Best effort live cast teardown.
    }
    this.liveReceiver = undefined;
    this.liveSignalingCleanup?.();
    this.liveSignalingCleanup = undefined;
    this.directCameraUnsub?.();
    this.directCameraUnsub = undefined;
    try {
      await this.directCameraReceiver?.dispose();
    } catch {
      // Best effort direct camera teardown.
    }
    this.directCameraReceiver = undefined;
    this.webRtcLiveFeeds = [];
    this.directLiveFeeds = [];
    this.autoAcceptedLiveSessions.clear();
    this.liveFeedsState = [];
    this.liveCastState = undefined;
    this.liveCastListeners.clear();
    this.liveFeedListeners.clear();
    this.galleryLiveManager?.dispose();
    this.galleryLiveManager = undefined;
    await this.closeVoice();
    this.voiceStream.dispose();
    this.voiceListeners.clear();
    this.connectionModule = undefined;
    this.invalidateSignatureCache();
    this.keyMismatchHandler = undefined;
    this.pairingTrustCleanup?.();
    this.pairingTrustCleanup = undefined;
    for (const cleanup of this.peerConnectionCleanups) cleanup();
    this.peerConnectionCleanups = [];
    await this.registry?.shutdownAll();
    this.registry = undefined;
    if (this.loggedIn && this.one) {
      await this.one.logout();
      this.loggedIn = false;
    }
    this.one = undefined;
    this.settingsPlan = undefined;
    this.secretsPlan = undefined;
    this.devicesPlan = undefined;
    this.deviceModule = undefined;
  }
}

export class FireTvRuntime extends RuntimeController {
  constructor() {
    const backend = new NativeFireTvBackend();
    super(backend, {
      mediaCoalesceMs: 350,
      authorizationCoalesceMs: 120,
      // Video leases die with the grant that allowed them, in the same tick
      // as the gallery retire.
      onAuthorizationRetire: () => {
        backend.handleAuthorizationChanged();
      },
    });
  }
}

export type {FireTvSnapshot} from './RuntimeController';
