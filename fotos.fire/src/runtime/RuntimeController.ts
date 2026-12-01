import type {FirePhoto, FireTvAppProps, FireTvKeyMismatchPrompt, FireTvPeerStatus} from '../ui/types';
import {DEVICE_NAME} from './identity';
import type {FireTvChange} from './changes';
import type {BlobMediaCacheStats} from './media';

export type FireTvKeyMismatchRequest = FireTvKeyMismatchPrompt & {
  initiatedLocally?: boolean;
  pairingToken?: string;
};

export type FireTvSnapshot = Omit<
  FireTvAppProps,
  'onPair' | 'onClosePairing' | 'onRespondKeyMismatch' | 'onRetry' | 'onTouchPhoto'
> & {
  peers: FireTvPeerStatus[];
  cacheStats?: BlobMediaCacheStats;
};

/** The backend owns native ONE resources; this controller owns their UI lifecycle. */
export interface FireTvBackend {
  open(onProgress?: (stage: string, progress: number) => void): Promise<void>;
  /** Start background networking / CHUM routes after initial cached gallery hydration. */
  startNetworking?(): void;
  close(): Promise<void>;
  projectPhotos(): Promise<FirePhoto[]>;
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
}

export interface RuntimeControllerOptions {
  /** Trailing coalesce window (ms) for media/BLOB arrivals during active CHUM bursts. */
  mediaCoalesceMs?: number;
  /** Short trailing coalesce window (ms) for authorization bursts (cert + sig + chain + manifest). */
  authorizationCoalesceMs?: number;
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
  private syncIdleTimer?: ReturnType<typeof setTimeout>;
  private refreshCoalesceTimer?: ReturnType<typeof setTimeout>;
  private refreshCoalesceKind?: FireTvChange;
  private receivedSyncItems = 0;
  private dirty = false;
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

  constructor(private readonly backend: FireTvBackend, options?: RuntimeControllerOptions) {
    this.mediaCoalesceMs = Math.max(0, options?.mediaCoalesceMs ?? 0);
    this.authorizationCoalesceMs = Math.max(0, options?.authorizationCoalesceMs ?? 0);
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
      await this.backend.open((startupStage, startupProgress) => {
        if (!this.disposed && this.snapshot.status === 'starting') {
          this.publish({startupStage, startupProgress});
        }
      });
      if (this.disposed) return;
      this.publish({startupStage: 'Loading your gallery…', startupProgress: 0.9});
      this.unsubscribe = this.backend.subscribeChanges(change => {
        if (change === 'authorization' && this.snapshot.photos.length > 0) {
          // Retire fullscreen and gallery content synchronously. Materializing
          // the next verified projection may take much longer than revocation.
          this.publish({status: 'starting', photos: [], error: undefined});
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
      // Hydrate cached verified photos and paired peers FIRST so the Fire TV JS thread
      // renders the gallery before background ConnectionsModel/CHUM networking starts.
      await Promise.all([this.refresh(), this.refreshPeers()]);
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
        if (!this.peersDirty) this.publish({peers});
      } catch {
        // Peer projection is advisory status; keep last snapshot and never fail photo playback.
      }
    }
  }

  private refresh(): Promise<void> {
    this.dirty = true;
    if (this.projection) return this.projection;
    const projection = this.reconcile().finally(() => {
      if (this.projection === projection) this.projection = undefined;
    });
    this.projection = projection;
    return projection;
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
      try {
        const photos = await this.backend.projectPhotos();
        const cacheStats = await this.backend.getCacheStats?.() ?? undefined;
        if (!this.dirty) {
          this.publish({
            status: 'ready',
            startupStage: undefined,
            startupProgress: undefined,
            photos,
            cacheStats,
            error: undefined,
          });
        }
      } catch (error) {
        if (!this.dirty) {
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
    this.activePairingCount = 0;
    this.deferredRefresh = false;
    this.deferredPeerRefresh = false;
    this.backend.setKeyMismatchHandler?.(undefined);
    this.resolvePendingKeyMismatch(false, false);
    await Promise.all([this.projection, this.peerProjection]);
    try {
      await this.backend.close();
      this.publish({status: 'starting', startupStage: undefined, startupProgress: undefined, syncActivity: undefined, photos: [], peers: [], error: undefined});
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
    await Promise.all([this.projection, this.peerProjection]);
    await this.backend.close();
  }
}
