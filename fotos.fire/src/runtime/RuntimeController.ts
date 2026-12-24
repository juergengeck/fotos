import type {FotosLiveFeedConfig} from '@refinio/fotos.core/live-streams';
import type {FotosLiveAudienceFilter} from '@refinio/fotos.core/live-stream-sync';
import type {FireCollection, FirePhoto, FireTvAppProps, FireTvKeyMismatchPrompt, FireTvLiveCastState, FireTvPeerStatus, FireTvPeerSyncItem, FireTvPeerSyncOverview, FireUsbVolume, FireVoiceStatus} from '../ui/types';
import {DEVICE_NAME} from './identity';
import type {FireTvBootSnapshot} from './bootCache';
import type {FireTvChange} from './changes';
import type {DirectEsp32CameraDemand, DirectEsp32CameraEndpoint} from './directEsp32Camera';
import type {FireTvGalleryLiveSnapshot} from './liveFeeds';
import type {BlobMediaCacheStats, ProjectedGalleriesResult} from './media';
import type {UsbDiscoveryResult} from './usbGallery';
import type {VoiceStreamContext} from './voiceStream';

export type FireTvKeyMismatchRequest = FireTvKeyMismatchPrompt & {
  initiatedLocally?: boolean;
  pairingToken?: string;
};

export type FireTvSnapshot = Omit<
  FireTvAppProps,
  | 'onPair'
  | 'onClosePairing'
  | 'onRespondKeyMismatch'
  | 'onRetry'
  | 'onTouchPhoto'
  | 'onOpenVideoStream'
  | 'onCloseVideoStream'
  | 'onAcceptLiveCast'
  | 'onRejectLiveCast'
  | 'onStopLiveFeed'
  | 'onStopLiveCast'
  | 'onActivateLiveFeed'
  | 'onDeactivateLiveFeed'
  | 'onDismissLiveFeed'
  | 'onUpdateLiveFeedConfig'
  | 'onSetVisibleLiveFeeds'
  | 'onRefreshLiveSources'
  | 'onSetLiveAudience'
  | 'onOpenVoice'
  | 'onCloseVoice'
  | 'onGrantVoiceConsent'
  | 'onOpenVoiceSettings'
  | 'onRescanUsb'
  | 'onToggleCollectionDemand'
  | 'onSetPeerDemandPolicy'
> & {
  peers: FireTvPeerStatus[];
  peerSync?: FireTvPeerSyncOverview[];
  collections?: FireCollection[];
  usbVolumes?: FireUsbVolume[];
  voice?: FireVoiceStatus;
  cacheStats?: BlobMediaCacheStats;
};

/** A leased video playback URL minted from a live stream lease. */
export interface FireTvVideoLease {
  leaseId: string;
  url: string;
}

/** The backend owns native ONE resources; this controller owns their UI lifecycle. */
export interface FireTvBackend {
  /** Sender pushed `stream-revoke`; the controller drops the matching stream state. */
  onLeaseRevoked?: (leaseIds: string[]) => void;
  /** Open a stream lease for one video content hash. Undefined when unleasable. */
  openVideoLease?: (contentHash: string) => Promise<FireTvVideoLease | undefined>;
  /** Best-effort `stream-close`; the local lease always drops. */
  closeVideoLease?: (leaseId: string) => void;
  /** True while the backend still holds a live lease. */
  hasVideoLease?: (leaseId: string) => boolean;
  open(onProgress?: (stage: string, progress: number) => void): Promise<void>;
  /** Start background networking / CHUM routes after initial cached gallery hydration. */
  startNetworking?(): void;
  close(): Promise<void>;
  projectPhotos(): Promise<FirePhoto[]>;
  projectGalleries?(): Promise<ProjectedGalleriesResult>;
  projectPeers?(): Promise<FireTvPeerStatus[]>;
  subscribeChanges(listener: (change: FireTvChange) => void): () => void;
  subscribeChumEnd?(listener: () => void): () => void;
  subscribePeers?(listener: () => void): () => void;
  subscribeSyncActivity?(listener: (count: number) => void): () => void;
  subscribePairingSuccess?(listener: (token: string) => void): () => void;
  subscribePairingProgress?(listener: (event: {token: string; active: boolean}) => void): () => void;
  setKeyMismatchHandler?(handler: ((request: FireTvKeyMismatchRequest) => Promise<boolean>) | undefined): void;
  createPairingInvitation(): Promise<string>;
  touchPhoto?(id: string): Promise<void>;
  getCacheStats?(): BlobMediaCacheStats | undefined | Promise<BlobMediaCacheStats | undefined>;
  projectUsbGalleries?(): Promise<UsbDiscoveryResult>;
  subscribeUsbChanges?(listener: () => void): () => void;
  openVoice?(context?: VoiceStreamContext): Promise<FireVoiceStatus>;
  closeVoice?(): Promise<void>;
  grantVoiceConsent?(): Promise<FireVoiceStatus>;
  openVoiceSettings?(): Promise<boolean>;
  subscribeVoiceStatus?(listener: (voice: FireVoiceStatus) => void): () => void;
  subscribeLiveCast?(listener: (liveCast: FireTvLiveCastState | undefined) => void): () => void;
  subscribeLiveFeeds?(listener: (feeds: FireTvLiveCastState[]) => void): () => void;
  subscribeGalleryLive?(listener: (snapshot: FireTvGalleryLiveSnapshot) => void): () => void;
  acceptLiveCast?(sessionId: string): Promise<void>;
  rejectLiveCast?(sessionId: string): Promise<void>;
  stopLiveFeed?(sessionId: string): Promise<void>;
  stopLiveCast?(): Promise<void>;
  connectDirectEsp32Camera?(endpoint: DirectEsp32CameraEndpoint, demand?: DirectEsp32CameraDemand): Promise<void>;
  activateLiveFeed?(feedId: string, config?: Partial<FotosLiveFeedConfig>): Promise<void>;
  deactivateLiveFeed?(feedId: string): Promise<void>;
  dismissLiveFeed?(feedId: string): Promise<void>;
  updateLiveFeedConfig?(feedId: string, config: Partial<FotosLiveFeedConfig>): void;
  setVisibleLiveFeeds?(feedIds: string[]): void;
  refreshLiveSources?(): Promise<void>;
  setLiveAudience?(filter: FotosLiveAudienceFilter): Promise<void>;
  toggleCollectionDemand?(peerId: string, item: FireTvPeerSyncItem): Promise<void>;
  setPeerDemandPolicy?(peerId: string, action: 'sync-all' | 'pause-all'): Promise<void>;
  loadBootSnapshot?(): Promise<FireTvBootSnapshot | null>;
  saveBootSnapshot?(snapshot: Omit<FireTvBootSnapshot, 'version' | 'savedAt'>): Promise<void>;
  clearBootSnapshot?(): Promise<void>;
}

export interface RuntimeControllerOptions {
  /** Trailing coalesce window (ms) for media/BLOB arrivals during active CHUM bursts. */
  mediaCoalesceMs?: number;
  /** Short trailing coalesce window (ms) for authorization bursts (cert + sig + chain + manifest). */
  authorizationCoalesceMs?: number;
  /**
   * Synchronous stream-lease teardown on authorization arrivals (Phase 1B
   * binds `MediaStreamClient.handleAuthorizationChanged` here so leased
   * playback dies in the same tick as the gallery, fail-closed).
   */
  onAuthorizationRetire?: () => void;
}

function extractPairingToken(url: string): string | undefined {
  const hashIndex = url.indexOf('#');
  if (hashIndex === -1) return undefined;
  try {
    const parsed = JSON.parse(decodeURIComponent(url.slice(hashIndex + 1))) as {token?: unknown};
    return typeof parsed?.token === 'string' && parsed.token.length > 0 ? parsed.token : undefined;
  } catch {
    return undefined;
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class RuntimeController {
  private snapshot: FireTvSnapshot = {
    status: 'starting', photos: [], peers: [], deviceName: DEVICE_NAME, pairingBusy: false, pairingFinishing: false, pairingConnected: false,
  };
  private readonly listeners = new Set<(snapshot: FireTvSnapshot) => void>();
  private opening?: Promise<void>;
  private retrying?: Promise<void>;
  private disposing?: Promise<void>;
  private projection?: Promise<void>;
  private peerProjection?: Promise<void>;
  private unsubscribe?: () => void;
  private unsubscribeChumEnd?: () => void;
  private unsubscribePeers?: () => void;
  private unsubscribeSyncActivity?: () => void;
  private unsubscribePairing?: () => void;
  private unsubscribePairingProgress?: () => void;
  private unsubscribeUsb?: () => void;
  private unsubscribeVoice?: () => void;
  private unsubscribeLiveCast?: () => void;
  private unsubscribeLiveFeeds?: () => void;
  private unsubscribeGalleryLive?: () => void;
  private sharedPhotos: FirePhoto[] = [];
  private sharedCollections: FireCollection[] = [];
  private usbDiscovery: UsbDiscoveryResult = {volumes: [], collections: [], photos: []};
  private usbProjection?: Promise<void>;
  private usbDirty = false;
  private syncIdleTimer?: ReturnType<typeof setTimeout>;
  private refreshCoalesceTimer?: ReturnType<typeof setTimeout>;
  private refreshCoalesceKind?: FireTvChange;
  private receivedSyncItems = 0;
  private dirty = false;
  private authorizationEpoch = 0;
  private peersDirty = false;
  private disposed = false;
  private pairingGeneration = 0;
  private activePairingToken?: string;
  private activePairingCount = 0;
  private deferredRefresh = false;
  private deferredPeerRefresh = false;
  private pendingKeyMismatch?: {resolve: (trust: boolean) => void};
  private readonly mediaCoalesceMs: number;
  private readonly authorizationCoalesceMs: number;
  private readonly onAuthorizationRetire?: () => void;

  constructor(private readonly backend: FireTvBackend, options?: RuntimeControllerOptions) {
    this.mediaCoalesceMs = Math.max(0, options?.mediaCoalesceMs ?? 0);
    this.authorizationCoalesceMs = Math.max(0, options?.authorizationCoalesceMs ?? 0);
    this.onAuthorizationRetire = options?.onAuthorizationRetire;
  }

  getSnapshot = (): FireTvSnapshot => this.snapshot;

  subscribe = (listener: (snapshot: FireTvSnapshot) => void): (() => void) => {
    this.listeners.add(listener);
    listener(this.snapshot);
    return () => { this.listeners.delete(listener); };
  };

  private publish(patch: Partial<FireTvSnapshot>): void {
    if (this.disposed) return;
    this.snapshot = {...this.snapshot, ...patch};
    for (const listener of this.listeners) listener(this.snapshot);
  }

  start = (): Promise<void> => {
    if (this.disposed || this.snapshot.status === 'ready') return Promise.resolve();
    if (this.opening) return this.opening;
    this.publish({status: 'starting', error: undefined});
    const opening = this.open().finally(() => {
      if (this.opening === opening) this.opening = undefined;
    });
    this.opening = opening;
    return opening;
  };

  private async open(): Promise<void> {
    try {
      const bootSnapshot = await this.backend.loadBootSnapshot?.().catch(() => null);
      if (!this.disposed && bootSnapshot && bootSnapshot.photos.length > 0) {
        this.sharedPhotos = bootSnapshot.photos;
        this.sharedCollections = bootSnapshot.collections;
        this.publish({
          status: 'starting',
          booting: true,
          startupStage: 'Verifying library…',
          photos: bootSnapshot.photos,
          collections: bootSnapshot.collections.length > 0 ? bootSnapshot.collections : undefined,
          peers: bootSnapshot.peers,
          peerSync: bootSnapshot.peerSync,
          ...(bootSnapshot.cacheStats ? {cacheStats: bootSnapshot.cacheStats} : {}),
        });
      }
      await this.backend.open((startupStage, startupProgress) => {
        if (!this.disposed && this.snapshot.status === 'starting') {
          this.publish({startupStage, startupProgress});
        }
      });
      if (this.disposed) return;
      this.publish({startupStage: 'Loading your gallery…', startupProgress: 0.9});
      this.unsubscribe = this.backend.subscribeChanges(change => {
        if (change === 'authorization') {
          this.authorizationEpoch += 1;
        }
        if (change === 'authorization' && this.snapshot.photos.length > 0) {
          // Retire fullscreen and gallery content synchronously. Materializing
          // the next verified projection may take much longer than revocation.
          // Stream leases die in the same tick (fail-closed) via the backend.
          try {
            this.onAuthorizationRetire?.();
          } finally {
            this.dropAllStreams();
            this.sharedPhotos = [];
            this.sharedCollections = [];
            void this.backend.clearBootSnapshot?.();
            this.publish({
              status: 'starting',
              booting: false,
              startupStage: 'Verifying shared library…',
              startupProgress: 0.65,
              photos: this.usbDiscovery.photos,
              collections: this.buildCollections(this.sharedPhotos, this.sharedCollections, this.usbDiscovery.collections),
              error: undefined,
            });
          }
        }
        if (this.activePairingCount > 0) {
          // Defer projection scans while an incoming pairing handshake is writing
          // trust/contact/topic objects so the Fire TV JS thread does not starve keepalives.
          this.deferredRefresh = true;
          return;
        }
        this.scheduleRefresh(change);
      });
      this.unsubscribeChumEnd = this.backend.subscribeChumEnd?.(() => {
        if (this.disposed || this.activePairingCount > 0) return;
        if (this.refreshCoalesceTimer) {
          this.flushCoalescedRefresh();
        }
      });
      this.unsubscribePeers = this.backend.subscribePeers?.(() => {
        if (this.activePairingCount > 0) {
          this.deferredPeerRefresh = true;
          return;
        }
        void this.refreshPeers();
      });
      this.unsubscribeSyncActivity = this.backend.subscribeSyncActivity?.(count => {
        if (this.disposed || count < 0) return;
        this.receivedSyncItems += count;
        this.publish({syncActivity: {active: true, receivedCount: this.receivedSyncItems}});
        if (this.syncIdleTimer) clearTimeout(this.syncIdleTimer);
        this.syncIdleTimer = setTimeout(() => {
          this.syncIdleTimer = undefined;
          this.receivedSyncItems = 0;
          if (!this.disposed && this.snapshot.syncActivity?.active) {
            this.publish({syncActivity: {active: false, receivedCount: 0}});
          }
        }, 2500);
      });
      this.unsubscribePairingProgress = this.backend.subscribePairingProgress?.(({token, active}) => {
        if (active) {
          this.activePairingCount += 1;
          if (this.snapshot.pairingUrl && (!this.activePairingToken || !token || token === this.activePairingToken)) {
            this.publish({pairingFinishing: true});
          }
          return;
        }
        this.activePairingCount = Math.max(0, this.activePairingCount - 1);
        if (this.activePairingCount === 0) {
          if (this.snapshot.pairingFinishing) {
            this.publish({pairingFinishing: false});
          }
          if (this.deferredRefresh) {
            this.deferredRefresh = false;
            void this.refresh();
          }
          if (this.deferredPeerRefresh) {
            this.deferredPeerRefresh = false;
            void this.refreshPeers();
          }
        }
      });
      this.unsubscribePairing = this.backend.subscribePairingSuccess?.(token => {
        if (!this.snapshot.pairingUrl && !this.snapshot.pairingBusy) return;
        if (this.activePairingToken && token && token !== this.activePairingToken) return;
        this.activePairingToken = undefined;
        ++this.pairingGeneration;
        this.resolvePendingKeyMismatch(false, false);
        this.publish({
          pairingUrl: undefined,
          pairingBusy: false,
          pairingFinishing: false,
          pairingError: undefined,
          pairingConnected: true,
          pairingKeyMismatch: undefined,
        });
        void this.refreshPeers();
      });
      this.backend.setKeyMismatchHandler?.(request => this.handleKeyMismatch(request));
      this.backend.onLeaseRevoked = leaseIds => {
        if (!this.disposed) this.dropStreamsForLeaseIds(leaseIds);
      };
      this.unsubscribeUsb = this.backend.subscribeUsbChanges?.(() => {
        if (!this.disposed) void this.refreshUsb();
      });
      this.unsubscribeVoice = this.backend.subscribeVoiceStatus?.(voice => {
        if (!this.disposed) this.publish({voice});
      });
      this.unsubscribeLiveCast = this.backend.subscribeLiveCast?.(liveCast => {
        if (!this.disposed) this.publish({liveCast});
      });
      this.unsubscribeLiveFeeds = this.backend.subscribeLiveFeeds?.(liveFeeds => {
        if (!this.disposed) this.publish({liveFeeds, liveCast: liveFeeds[0]});
      });
      this.unsubscribeGalleryLive = this.backend.subscribeGalleryLive?.(galleryLive => {
        if (!this.disposed) this.publish({galleryLive});
      });
      // Hydrate cached verified photos, attached USB galleries, and paired peers in parallel
      // so the Fire TV JS thread renders the gallery before background ConnectionsModel/CHUM starts.
      await Promise.all([this.refreshPeers(), this.refresh(), this.refreshUsb()]);
      if (!this.disposed) {
        this.backend.startNetworking?.();
      }
    } catch (error) {
      this.publish({status: 'error', error: errorMessage(error), photos: []});
    }
  }

  private clearRefreshCoalesceTimer(): void {
    if (this.refreshCoalesceTimer) {
      clearTimeout(this.refreshCoalesceTimer);
      this.refreshCoalesceTimer = undefined;
    }
    this.refreshCoalesceKind = undefined;
  }

  private flushCoalescedRefresh(): void {
    this.clearRefreshCoalesceTimer();
    void this.refresh();
  }

  /**
   * Coalesce rapid CHUM import bursts so Fire TV does not run 30+ full storage
   * projections while BLOBs and variants are actively streaming over WebSocket.
   */
  private scheduleRefresh(change: FireTvChange): void {
    const delayMs = change === 'authorization'
      ? this.authorizationCoalesceMs
      : this.mediaCoalesceMs;
    if (delayMs <= 0) {
      this.clearRefreshCoalesceTimer();
      void this.refresh();
      return;
    }
    // Authorization arrivals take precedence over pending media timers so
    // revocations/manifest commits are never delayed behind a longer media window.
    if (this.refreshCoalesceKind === 'authorization' && change === 'media') {
      return;
    }
    if (this.refreshCoalesceTimer) {
      clearTimeout(this.refreshCoalesceTimer);
    }
    this.refreshCoalesceKind = change;
    this.refreshCoalesceTimer = setTimeout(() => {
      this.refreshCoalesceTimer = undefined;
      this.refreshCoalesceKind = undefined;
      if (!this.disposed && this.activePairingCount === 0) {
        void this.refresh();
      }
    }, delayMs);
  }

  private refreshPeers(): Promise<void> {
    if (!this.backend.projectPeers) return Promise.resolve();
    this.peersDirty = true;
    if (this.peerProjection) return this.peerProjection;
    const projection = this.reconcilePeers().finally(() => {
      if (this.peerProjection === projection) this.peerProjection = undefined;
    });
    this.peerProjection = projection;
    return projection;
  }

  private async reconcilePeers(): Promise<void> {
    while (this.peersDirty && !this.disposed) {
      this.peersDirty = false;
      try {
        const peers = await this.backend.projectPeers?.() ?? [];
        if (!this.peersDirty) {
          const peerById = new Map(peers.map(peer => [peer.id, peer]));
          const updatedPeerSync = this.snapshot.peerSync?.map(entry => {
            const peer = peerById.get(entry.peerId);
            return peer
              ? {...entry, peerName: peer.name, connected: peer.connected}
              : entry;
          });
          this.publish({
            peers,
            ...(updatedPeerSync ? {peerSync: updatedPeerSync} : {}),
            ...(this.sharedCollections.length > 0
              ? {collections: this.buildCollections(this.sharedPhotos, this.sharedCollections, this.usbDiscovery.collections, peers)}
              : {}),
          });
        }
      } catch {
        // Peer projection is advisory status; keep last snapshot and never fail photo playback.
      }
    }
  }

  private buildCollections(
    shared: FirePhoto[],
    sharedCollections: FireCollection[],
    usbCollections: FireCollection[],
    peers: readonly FireTvPeerStatus[] = this.snapshot.peers,
  ): FireCollection[] | undefined {
    const peerNameById = new Map(peers.map(peer => [peer.id, peer.name]));
    const enrichedShared = sharedCollections.map(col => {
      const resolvedIssuerName = col.issuerId ? peerNameById.get(col.issuerId) : undefined;
      if (resolvedIssuerName && resolvedIssuerName !== col.issuerName) {
        return {...col, issuerName: resolvedIssuerName};
      }
      return col;
    });
    if (enrichedShared.length > 0) {
      return [...enrichedShared, ...usbCollections];
    }
    if (usbCollections.length === 0) return undefined;
    const result: FireCollection[] = [];
    if (shared.length > 0) {
      const cover = shared.find(p => Boolean(p.thumbnailUri)) ?? shared.find(p => Boolean(p.mediaUri));
      result.push({
        id: 'shared',
        name: 'Shared',
        source: 'shared',
        count: shared.length,
        ...(cover ? {coverUri: cover.thumbnailUri ?? cover.mediaUri} : {}),
      });
    }
    result.push(...usbCollections);
    return result;
  }

  private mergePhotos(shared: FirePhoto[], usbPhotos: FirePhoto[]): FirePhoto[] {
    if (usbPhotos.length === 0) return shared;
    const taggedShared = shared.map(photo => (
      photo.collectionId || (photo.collectionIds && photo.collectionIds.length > 0)
        ? photo
        : {...photo, collectionId: 'shared', collectionIds: ['shared'], collectionName: 'Shared', source: 'shared' as const}
    ));
    return [...taggedShared, ...usbPhotos];
  }

  private refreshUsb(): Promise<void> {
    if (!this.backend.projectUsbGalleries) return Promise.resolve();
    this.usbDirty = true;
    if (this.usbProjection) return this.usbProjection;
    const projection = this.reconcileUsb().finally(() => {
      if (this.usbProjection === projection) this.usbProjection = undefined;
    });
    this.usbProjection = projection;
    return projection;
  }

  private async reconcileUsb(): Promise<void> {
    while (this.usbDirty && !this.disposed) {
      this.usbDirty = false;
      try {
        const discovered = await this.backend.projectUsbGalleries?.();
        if (!discovered || this.disposed) return;
        this.usbDiscovery = discovered;
        if (!this.usbDirty) {
          const merged = this.mergePhotos(this.sharedPhotos, discovered.photos);
          this.publish({
            photos: this.reattachStreams(merged),
            collections: this.buildCollections(this.sharedPhotos, this.sharedCollections, discovered.collections),
            usbVolumes: discovered.volumes,
          });
        }
      } catch {
        // USB discovery is best-effort and must never break encrypted ONE playback.
      }
    }
  }

  rescanUsb = (): Promise<void> => this.refreshUsb();

  toggleCollectionDemand = async (peerId: string, item: FireTvPeerSyncItem): Promise<void> => {
    if (this.disposed || !this.backend.toggleCollectionDemand) return;
    await this.backend.toggleCollectionDemand(peerId, item);
    if (!this.disposed) {
      await this.refresh();
    }
  };

  setPeerDemandPolicy = async (peerId: string, action: 'sync-all' | 'pause-all'): Promise<void> => {
    if (this.disposed || !this.backend.setPeerDemandPolicy) return;
    await this.backend.setPeerDemandPolicy(peerId, action);
    if (!this.disposed) {
      await this.refresh();
    }
  };

  openVoice = async (context?: VoiceStreamContext): Promise<void> => {
    if (this.disposed || !this.backend.openVoice) return;
    const voice = await this.backend.openVoice(context);
    if (!this.disposed) this.publish({voice});
  };

  closeVoice = async (): Promise<void> => {
    if (this.disposed || !this.backend.closeVoice) return;
    await this.backend.closeVoice();
    if (!this.disposed && this.snapshot.voice) {
      this.publish({voice: {...this.snapshot.voice, open: false, state: 'idle', rms: 0, peak: 0}});
    }
  };

  grantVoiceConsent = async (): Promise<void> => {
    if (this.disposed || !this.backend.grantVoiceConsent) return;
    const voice = await this.backend.grantVoiceConsent();
    if (!this.disposed) this.publish({voice});
  };

  openVoiceSettings = async (): Promise<void> => {
    if (this.disposed || !this.backend.openVoiceSettings) return;
    await this.backend.openVoiceSettings();
  };

  private refresh(): Promise<void> {
    this.dirty = true;
    if (this.projection) return this.projection;
    const projection = this.reconcile().finally(() => {
      if (this.projection === projection) this.projection = undefined;
    });
    this.projection = projection;
    return projection;
  }

  /**
   * Open a stream lease for one video photo. Posters (`thumbnailUri`) render
   * immediately; the viewer swaps to `streamUrl` when the grant lands.
   * Fail-closed: an unleasable video keeps its poster with a retry hint.
   */
  openVideoStream = async (id: string): Promise<void> => {
    if (this.disposed || !this.backend.openVideoLease) return;
    const photo = this.snapshot.photos.find(item => item.id === id);
    if (!photo || photo.streamUrl || photo.streamLeaseId || !photo.contentHash) return;
    try {
      const lease = await this.backend.openVideoLease(photo.contentHash);
      if (this.disposed || !lease) throw new Error('Stream lease unavailable');
      if (!this.snapshot.photos.some(item => item.id === id)) {
        this.backend.closeVideoLease?.(lease.leaseId);
        return;
      }
      this.publish({photos: this.snapshot.photos.map(item => item.id === id
        ? {...item, streamUrl: lease.url, streamLeaseId: lease.leaseId, streamFailed: false}
        : item)});
    } catch {
      if (!this.disposed) {
        this.publish({photos: this.snapshot.photos.map(item => item.id === id
          ? {...item, streamFailed: true}
          : item)});
      }
    }
  };

  closeVideoStream = (id: string): void => {
    const photo = this.snapshot.photos.find(item => item.id === id);
    if (photo?.streamLeaseId) this.backend.closeVideoLease?.(photo.streamLeaseId);
    if (photo && (photo.streamUrl || photo.streamLeaseId || photo.streamFailed)) {
      this.publish({photos: this.snapshot.photos.map(item => item.id === id
        ? {...item, streamUrl: undefined, streamLeaseId: undefined, streamFailed: false}
        : item)});
    }
  };

  private dropStreamsForLeaseIds(leaseIds: readonly string[]): void {
    if (leaseIds.length === 0) return;
    const dropped = new Set(leaseIds);
    if (!this.snapshot.photos.some(photo => photo.streamLeaseId && dropped.has(photo.streamLeaseId))) return;
    this.publish({photos: this.snapshot.photos.map(photo => photo.streamLeaseId && dropped.has(photo.streamLeaseId)
      ? {...photo, streamUrl: undefined, streamLeaseId: undefined, streamFailed: false}
      : photo)});
  }

  /**
   * Carry live stream state across re-projections by photo id. Vanished
   * photos lose their leases (closed, never leaked); retained photos keep
   * playing without re-opening while the backend still holds the lease.
   */
  private reattachStreams(photos: FirePhoto[]): FirePhoto[] {
    const previous = new Map(this.snapshot.photos.map(photo => [photo.id, photo]));
    if (previous.size === 0) return photos;
    let carried = false;
    const merged = photos.map(photo => {
      const old = previous.get(photo.id);
      if (!old?.streamLeaseId || !old.streamUrl) return photo;
      if (!this.backend.hasVideoLease?.(old.streamLeaseId)) return photo;
      carried = true;
      return {...photo, streamUrl: old.streamUrl, streamLeaseId: old.streamLeaseId};
    });
    const retained = new Set(merged.map(photo => photo.streamLeaseId).filter(Boolean));
    for (const old of previous.values()) {
      if (old.streamLeaseId && !retained.has(old.streamLeaseId)) {
        try {
          this.backend.closeVideoLease?.(old.streamLeaseId);
        } catch {
          // Best effort: the backend drops the local lease regardless.
        }
      }
    }
    return carried ? merged : photos;
  }

  private dropAllStreams(): void {
    let touched = false;
    const photos = this.snapshot.photos.map(photo => {
      if (!photo.streamLeaseId && !photo.streamUrl && !photo.streamFailed) return photo;
      touched = true;
      if (photo.streamLeaseId) {
        try {
          this.backend.closeVideoLease?.(photo.streamLeaseId);
        } catch {
          // Best effort: the backend drops the local lease regardless.
        }
      }
      return {...photo, streamUrl: undefined, streamLeaseId: undefined, streamFailed: false};
    });
    if (touched) this.publish({photos});
  }

  touchPhoto = async (id: string): Promise<void> => {
    if (this.disposed) return;
    await this.backend.touchPhoto?.(id);
    if (this.disposed) return;
    const photo = this.snapshot.photos.find(item => item.id === id);
    // Only re-project when an overflow photo lacks HD media and needs cache promotion.
    // Opening an already-cached photo or advancing a slideshow updates LRU in O(1).
    if (photo && !photo.mediaUri) {
      await this.refresh();
      return;
    }
    const cacheStats = await this.backend.getCacheStats?.() ?? undefined;
    if (!this.disposed && cacheStats) {
      this.publish({cacheStats});
    }
  };

  private async reconcile(): Promise<void> {
    // Each additional pass is caused by an actual arrival while the previous
    // projection ran. No timer, fetch retry, or missing-prerequisite loop exists.
    while (this.dirty && !this.disposed) {
      this.dirty = false;
      const passAuthEpoch = this.authorizationEpoch;
      try {
        const projected = this.backend.projectGalleries
          ? await this.backend.projectGalleries()
          : {photos: await this.backend.projectPhotos(), collections: []};
        if (this.disposed || passAuthEpoch !== this.authorizationEpoch) {
          continue;
        }
        this.sharedPhotos = projected.photos;
        this.sharedCollections = projected.collections;
        const cacheStats = await this.backend.getCacheStats?.() ?? undefined;
        if (this.disposed || passAuthEpoch !== this.authorizationEpoch) {
          continue;
        }
        // Publish every verified projection that is still authorization-current even when
        // a concurrent media batch dirtied another pass; otherwise continuous CHUM photo
        // sync starves `status: 'ready'` and traps the TV on "Opening your library".
        const merged = this.mergePhotos(projected.photos, this.usbDiscovery.photos);
        const nextCollections = this.buildCollections(projected.photos, projected.collections, this.usbDiscovery.collections);
        const nextPeerSync = projected.peerSync ?? this.snapshot.peerSync;
        this.publish({
          status: 'ready',
          booting: false,
          startupStage: undefined,
          startupProgress: undefined,
          photos: this.reattachStreams(merged),
          collections: nextCollections,
          ...(projected.peerSync !== undefined ? {peerSync: projected.peerSync} : {}),
          usbVolumes: this.usbDiscovery.volumes.length > 0 ? this.usbDiscovery.volumes : this.snapshot.usbVolumes,
          cacheStats,
          error: undefined,
        });
        void this.backend.saveBootSnapshot?.({
          photos: projected.photos,
          collections: projected.collections,
          peers: this.snapshot.peers,
          peerSync: nextPeerSync ?? [],
          ...(cacheStats ? {cacheStats} : {}),
        });
      } catch (error) {
        if (!this.dirty && passAuthEpoch === this.authorizationEpoch) {
          this.dropAllStreams();
          this.publish({
            status: 'error',
            startupStage: undefined,
            startupProgress: undefined,
            error: errorMessage(error),
            photos: [],
          });
        }
      }
    }
  }

  private handleKeyMismatch(request: FireTvKeyMismatchRequest): Promise<boolean> {
    if (this.disposed) return Promise.resolve(false);
    if (request.initiatedLocally === true) return Promise.resolve(false);
    if (!this.snapshot.pairingUrl && !this.snapshot.pairingBusy) return Promise.resolve(false);
    if (this.activePairingToken && request.pairingToken && request.pairingToken !== this.activePairingToken) {
      return Promise.resolve(false);
    }
    this.resolvePendingKeyMismatch(false, false);
    return new Promise<boolean>(resolve => {
      this.pendingKeyMismatch = {resolve};
      this.publish({
        pairingKeyMismatch: {
          remotePersonId: request.remotePersonId,
          remotePersonPublicKey: request.remotePersonPublicKey,
          remoteRoutePublicKey: request.remoteRoutePublicKey,
          message: request.message,
        },
      });
    });
  }

  private resolvePendingKeyMismatch(trust: boolean, clearSnapshot = true): void {
    const pending = this.pendingKeyMismatch;
    this.pendingKeyMismatch = undefined;
    if (clearSnapshot && this.snapshot.pairingKeyMismatch !== undefined) {
      this.publish({pairingKeyMismatch: undefined});
    }
    pending?.resolve(trust);
  }

  respondToKeyMismatch = (trust: boolean): void => {
    const pending = this.pendingKeyMismatch;
    this.pendingKeyMismatch = undefined;
    if (this.snapshot.pairingKeyMismatch !== undefined || (trust && !this.snapshot.pairingFinishing)) {
      this.publish({
        pairingKeyMismatch: undefined,
        ...(trust ? {pairingFinishing: true} : {}),
      });
    }
    pending?.resolve(trust);
  };

  createPairingInvitation = async (): Promise<void> => {
    if (this.disposed || this.snapshot.status !== 'ready' || this.snapshot.pairingBusy) return;
    const generation = ++this.pairingGeneration;
    this.activePairingToken = undefined;
    this.resolvePendingKeyMismatch(false, false);
    this.publish({
      pairingBusy: true,
      pairingFinishing: false,
      pairingUrl: undefined,
      pairingError: undefined,
      pairingConnected: false,
      pairingKeyMismatch: undefined,
    });
    try {
      const pairingUrl = await this.backend.createPairingInvitation();
      if (generation === this.pairingGeneration) {
        this.activePairingToken = extractPairingToken(pairingUrl);
        this.publish({pairingBusy: false, pairingFinishing: false, pairingUrl, pairingConnected: false});
      }
    } catch (error) {
      if (generation === this.pairingGeneration) {
        this.publish({pairingBusy: false, pairingFinishing: false, pairingError: errorMessage(error), pairingConnected: false});
      }
    }
  };

  closePairing = (): void => {
    ++this.pairingGeneration;
    this.activePairingToken = undefined;
    this.resolvePendingKeyMismatch(false, false);
    this.publish({
      pairingUrl: undefined,
      pairingBusy: false,
      pairingFinishing: false,
      pairingError: undefined,
      pairingConnected: false,
      pairingKeyMismatch: undefined,
    });
  };

  acceptLiveCast = async (sessionId: string): Promise<void> => {
    if (this.disposed) return;
    await this.backend.acceptLiveCast?.(sessionId);
  };

  rejectLiveCast = async (sessionId: string): Promise<void> => {
    if (this.disposed) return;
    await this.backend.rejectLiveCast?.(sessionId);
  };

  stopLiveFeed = async (sessionId: string): Promise<void> => {
    if (this.disposed) return;
    await this.backend.stopLiveFeed?.(sessionId);
  };

  stopLiveCast = async (): Promise<void> => {
    if (this.disposed) return;
    await this.backend.stopLiveCast?.();
  };

  connectDirectEsp32Camera = async (
    endpoint: DirectEsp32CameraEndpoint,
    demand?: DirectEsp32CameraDemand,
  ): Promise<void> => {
    if (this.disposed) return;
    await this.backend.connectDirectEsp32Camera?.(endpoint, demand);
  };

  activateLiveFeed = async (feedId: string, config?: Partial<FotosLiveFeedConfig>): Promise<void> => {
    if (this.disposed) return;
    await this.backend.activateLiveFeed?.(feedId, config);
  };

  deactivateLiveFeed = async (feedId: string): Promise<void> => {
    if (this.disposed) return;
    await this.backend.deactivateLiveFeed?.(feedId);
  };

  dismissLiveFeed = async (feedId: string): Promise<void> => {
    if (this.disposed) return;
    await this.backend.dismissLiveFeed?.(feedId);
  };

  updateLiveFeedConfig = (feedId: string, config: Partial<FotosLiveFeedConfig>): void => {
    if (this.disposed) return;
    this.backend.updateLiveFeedConfig?.(feedId, config);
  };

  setVisibleLiveFeeds = (feedIds: string[]): void => {
    if (this.disposed) return;
    this.backend.setVisibleLiveFeeds?.(feedIds);
  };

  refreshLiveSources = async (): Promise<void> => {
    if (this.disposed) return;
    await this.backend.refreshLiveSources?.();
  };

  setLiveAudience = async (filter: FotosLiveAudienceFilter): Promise<void> => {
    if (this.disposed) return;
    await this.backend.setLiveAudience?.(filter);
  };

  retry = (): Promise<void> => {
    if (this.disposed) return Promise.resolve();
    if (this.retrying) return this.retrying;
    this.closePairing();
    const retrying = this.restart().finally(() => {
      if (this.retrying === retrying) this.retrying = undefined;
    });
    this.retrying = retrying;
    return retrying;
  };

  private async restart(): Promise<void> {
    await this.opening;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.unsubscribeChumEnd?.();
    this.unsubscribeChumEnd = undefined;
    this.clearRefreshCoalesceTimer();
    this.unsubscribePeers?.();
    this.unsubscribePeers = undefined;
    this.unsubscribeSyncActivity?.();
    this.unsubscribeSyncActivity = undefined;
    if (this.syncIdleTimer) {
      clearTimeout(this.syncIdleTimer);
      this.syncIdleTimer = undefined;
    }
    this.receivedSyncItems = 0;
    this.unsubscribePairing?.();
    this.unsubscribePairing = undefined;
    this.unsubscribePairingProgress?.();
    this.unsubscribePairingProgress = undefined;
    this.unsubscribeUsb?.();
    this.unsubscribeUsb = undefined;
    this.unsubscribeVoice?.();
    this.unsubscribeVoice = undefined;
    this.unsubscribeLiveCast?.();
    this.unsubscribeLiveCast = undefined;
    this.unsubscribeLiveFeeds?.();
    this.unsubscribeLiveFeeds = undefined;
    this.unsubscribeGalleryLive?.();
    this.unsubscribeGalleryLive = undefined;
    this.activePairingCount = 0;
    this.deferredRefresh = false;
    this.deferredPeerRefresh = false;
    this.backend.setKeyMismatchHandler?.(undefined);
    this.resolvePendingKeyMismatch(false, false);
    await Promise.all([this.projection, this.peerProjection, this.usbProjection]);
    try {
      await this.backend.close();
      this.publish({status: 'starting', startupStage: undefined, startupProgress: undefined, syncActivity: undefined, liveCast: undefined, liveFeeds: undefined, galleryLive: undefined, photos: [], peers: [], error: undefined});
      await this.start();
    } catch (error) {
      this.publish({status: 'error', error: errorMessage(error), photos: []});
    }
  }

  dispose = (): Promise<void> => {
    if (this.disposing) return this.disposing;
    this.disposed = true;
    ++this.pairingGeneration;
    this.activePairingToken = undefined;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.unsubscribeChumEnd?.();
    this.unsubscribeChumEnd = undefined;
    this.clearRefreshCoalesceTimer();
    this.unsubscribePeers?.();
    this.unsubscribePeers = undefined;
    this.unsubscribeSyncActivity?.();
    this.unsubscribeSyncActivity = undefined;
    if (this.syncIdleTimer) {
      clearTimeout(this.syncIdleTimer);
      this.syncIdleTimer = undefined;
    }
    this.receivedSyncItems = 0;
    this.unsubscribePairing?.();
    this.unsubscribePairing = undefined;
    this.unsubscribePairingProgress?.();
    this.unsubscribePairingProgress = undefined;
    this.unsubscribeUsb?.();
    this.unsubscribeUsb = undefined;
    this.unsubscribeVoice?.();
    this.unsubscribeVoice = undefined;
    this.unsubscribeLiveCast?.();
    this.unsubscribeLiveCast = undefined;
    this.unsubscribeLiveFeeds?.();
    this.unsubscribeLiveFeeds = undefined;
    this.unsubscribeGalleryLive?.();
    this.unsubscribeGalleryLive = undefined;
    this.activePairingCount = 0;
    this.deferredRefresh = false;
    this.deferredPeerRefresh = false;
    this.backend.setKeyMismatchHandler?.(undefined);
    this.resolvePendingKeyMismatch(false, false);
    this.listeners.clear();
    this.disposing = this.close();
    return this.disposing;
  };

  private async close(): Promise<void> {
    await this.retrying;
    await this.opening;
    await Promise.all([this.projection, this.peerProjection, this.usbProjection]);
    await this.backend.close();
  }
}
