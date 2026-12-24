import {
    applyLiveStreamWatchToggle,
    evaluateLiveStreamFulfillment,
    matchesLiveStreamVisibility,
    normalizeLiveAudienceFilter,
    parseFotosLiveSupplyFeedId,
    reconcileLiveStreamSupplyForViewer,
    type FotosLiveAudienceFilter,
    type FotosLiveFulfillmentPlan,
    type FotosLivePeerIdentity,
    type FotosLiveStreamDemandPayload,
    type FotosLiveStreamSupplyPayload,
    type FotosSuppliedLiveStreamItem,
} from '@refinio/fotos.core/live-stream-sync';
import {
    clampLiveFeedConfig,
    createDefaultLiveFeedConfig,
    createLiveDeviceCapabilities,
    partitionGalleryLiveFeeds,
    resolveLiveFeedDemand,
    transitionLiveFeedOnDiscardCache,
    transitionLiveFeedOnStop,
    type FotosLiveDeviceCapabilities,
    type FotosLiveFeed,
    type FotosLiveFeedConfig,
    type FotosLiveFeedPhase,
    type FotosLiveQualityPreset,
    type FotosLiveSourceCapabilities,
    type LiveIngestSelection,
    type LiveStagingCacheIndex,
} from '@refinio/fotos.core/live-streams';
import {
    LiveTileBatchScheduler,
    type FotosLiveTileFrameUpdate,
} from '@refinio/fotos.core/live-tile-scheduler';
import type {LiveMediaDescriptor} from '@vger/vger.core/plans/LiveStreamContract.js';
import type {
    DirectEsp32CameraConfig,
    DirectEsp32CameraDemand,
    DirectEsp32CameraEndpoint,
    FotosEsp32CameraSnapshot,
    NativeEsp32StagingCacheIndexEvent,
} from './FotosEsp32CameraService';
import type {FotosLiveCastSnapshot, StartLiveCastRequest} from './FotosLiveCastService';
import type {FotosLiveStreamIngestResult} from './FotosLiveStreamIngestService';
import {
    FotosLocalMediaSources,
    type ActiveLocalMediaSession,
    type LocalMediaDeviceDescriptor,
} from './FotosLocalMediaSources';

export interface Esp32ServiceLike {
    getSnapshot(): FotosEsp32CameraSnapshot;
    subscribe(listener: (snapshot: FotosEsp32CameraSnapshot) => void): () => void;
    discover(timeoutMs?: number): Promise<DirectEsp32CameraEndpoint[]>;
    connect(endpoint: DirectEsp32CameraEndpoint, demand?: DirectEsp32CameraDemand): Promise<void>;
    applyManualConfig(config: DirectEsp32CameraConfig | null): Promise<boolean>;
    stop(): Promise<void>;
}

export interface LiveCastSessionSummary {
    id: string;
    peerInstanceId: string;
    phase: string;
    role?: 'offerer' | 'answerer';
    streamTable?: {
        streams?: Array<{
            streamId: string;
            kind: string;
            schema?: string;
            video?: {maxWidth?: number; maxHeight?: number; maxFrameRate?: number};
        }>;
    };
}

export interface LiveCastServiceLike {
    getSnapshot(): FotosLiveCastSnapshot;
    subscribe(listener: (snapshot: FotosLiveCastSnapshot) => void): () => void;
    canReachPeer?(peerPersonId: string, preferredInstanceId?: string): boolean;
    prewarmRuntime?(): void;
    startCast(request: StartLiveCastRequest): Promise<string>;
    toggleMute(): Promise<boolean>;
    switchCamera(): 'environment' | 'user';
    stopCast(): Promise<void>;
    plan?: {
        list(): LiveCastSessionSummary[];
        accept?(args: {id: string}): Promise<unknown>;
        close?(args: {id: string}): Promise<unknown>;
    };
}

export interface FotosLiveFeedManagerSnapshot {
    feeds: FotosLiveFeed[];
    now: FotosLiveFeed[];
    available: FotosLiveFeed[];
    incomingOffers: FotosLiveFeed[];
    deviceCapabilities: FotosLiveDeviceCapabilities;
    viewerAudience: FotosLiveAudienceFilter;
    discovering: boolean;
}

export interface StagingCacheBridge {
    configure(
        feedId: string,
        streamId: string,
        mode: 'off' | 'ring' | 'session',
        maxBytes: number,
        maxDurationMs?: number,
    ): Promise<NativeEsp32StagingCacheIndexEvent | null>;
    discard(feedId: string): Promise<void>;
    subscribeIndex(listener: (index: NativeEsp32StagingCacheIndexEvent) => void): () => void;
}

export interface FotosLiveFeedManagerDeps {
    localSources?: FotosLocalMediaSources;
    getEsp32Service: () => Esp32ServiceLike | null;
    getLiveCastService: () => LiveCastServiceLike | null;
    stagingCache?: StagingCacheBridge;
    ingestSelection?: (
        feed: FotosLiveFeed,
        selection: LiveIngestSelection,
    ) => Promise<FotosLiveStreamIngestResult>;
    resolvePeerName?: (peerPersonOrInstanceId: string) => string;
    startPeerCast?: (request: StartLiveCastRequest) => Promise<string>;
    onPreparePeerConnectivity?: () => void;
    onSupplyStateChanged?: (immediate?: boolean) => void;
    onSetRemoteWatch?: (
        supplierPersonId: string,
        streamId: string,
        mode: 'watch' | 'dismiss' | 'clear',
        demand: FotosLiveStreamDemandPayload,
    ) => Promise<void> | void;
    deviceCapabilities?: FotosLiveDeviceCapabilities;
    now?: () => number;
}

function qualityPresetToEsp32Config(preset: FotosLiveQualityPreset): DirectEsp32CameraConfig | null {
    switch (preset) {
        case 'fhd':
            return {frameSize: 'FHD', fps: 8, jpegQuality: 14};
        case 'hd':
            return {frameSize: 'HD', fps: 12, jpegQuality: 14};
        case 'vga':
            return {frameSize: 'VGA', fps: 12, jpegQuality: 16};
        case 'qvga':
            return {frameSize: 'QVGA', fps: 15, jpegQuality: 16};
        case 'auto':
        default:
            return null;
    }
}

function esp32CapabilitiesFromEndpoint(endpoint: DirectEsp32CameraEndpoint): FotosLiveSourceCapabilities {
    const sensor = endpoint.sensor ?? 'unknown';
    const isHighRes = sensor === 'OV5640' || sensor === 'OV3660';
    return {
        mediaKinds: 'video',
        maxWidth: isHighRes ? 1920 : 1280,
        maxHeight: isHighRes ? 1080 : 720,
        maxFps: 15,
        supportsSnapshotPreview: true,
        supportsQualityOverride: true,
        supportsAudioMute: false,
        sensor,
        ...(typeof endpoint.rssiDbm === 'number' ? {rssiDbm: endpoint.rssiDbm} : {}),
    };
}

function formatEsp32Resolution(frameSize?: string): string | undefined {
    switch (frameSize) {
        case 'FHD':
            return '1920×1080';
        case 'HD':
            return '1280×720';
        case 'SVGA':
            return '800×600';
        case 'VGA':
            return '640×480';
        case 'QVGA':
            return '320×240';
        case 'QQVGA':
            return '160×120';
        default:
            return frameSize;
    }
}

/**
 * Unified Gallery live-feed manager for `fotos.expo`.
 *
 * Aggregates:
 * - Local cameras & microphones (`FotosLocalMediaSources`)
 * - Direct LAN ESP32 QuicVC cameras (`FotosEsp32CameraService`)
 * - Outbound & inbound WebRTC live streams (`FotosLiveCastService`)
 *
 * Enforces info-first activation (`Available` -> Stream Info -> `Now`),
 * capability-clamped configs, and batched visible tile updates via
 * `LiveTileBatchScheduler`.
 */
export class FotosLiveFeedManager {
    readonly localSources: FotosLocalMediaSources;
    readonly deviceCapabilities: FotosLiveDeviceCapabilities;

    private readonly now: () => number;
    private readonly scheduler: LiveTileBatchScheduler<FotosLiveTileFrameUpdate>;
    private readonly listeners = new Set<(snapshot: FotosLiveFeedManagerSnapshot) => void>();

    private readonly esp32Endpoints = new Map<string, DirectEsp32CameraEndpoint>();
    private readonly configs = new Map<string, FotosLiveFeedConfig>();
    private readonly dismissedIds = new Set<string>();
    private readonly cachedEndedFeeds = new Map<string, FotosLiveFeed>();
    private readonly stagingIndexes = new Map<string, LiveStagingCacheIndex>();
    private readonly tileUpdates = new Map<string, FotosLiveTileFrameUpdate>();
    private readonly feedErrors = new Map<string, string>();
    private readonly locallyOpenedFeeds = new Set<string>();
    private readonly knownPeers = new Map<string, FotosLivePeerIdentity>();
    private readonly remoteSuppliesByPeer = new Map<string, FotosLiveStreamSupplyPayload | null>();
    private readonly remoteDemandsByPeer = new Map<string, FotosLiveStreamDemandPayload | null>();
    private readonly activeFulfillments = new Map<string, {demanderPersonId: string; streamId: string}>();
    private readonly fulfillmentCooldownUntil = new Map<string, {until: number; requestedAt?: number}>();
    private viewerAudience: FotosLiveAudienceFilter = {mode: 'iom'};

    private esp32Snapshot: FotosEsp32CameraSnapshot | null = null;
    private liveCastSnapshot: FotosLiveCastSnapshot | null = null;
    private esp32Unsub: (() => void) | null = null;
    private liveCastUnsub: (() => void) | null = null;
    private localUnsub: (() => void) | null = null;
    private stagingUnsub: (() => void) | null = null;
    private focusedViewerFeedId: string | null = null;
    private visibleFeedIds = new Set<string>();
    private discovering = false;
    private snapshot: FotosLiveFeedManagerSnapshot;

    constructor(private readonly deps: FotosLiveFeedManagerDeps) {
        this.localSources = deps.localSources ?? new FotosLocalMediaSources();
        this.deviceCapabilities = deps.deviceCapabilities ?? createLiveDeviceCapabilities('balanced');
        this.now = deps.now ?? (() => Date.now());
        this.scheduler = new LiveTileBatchScheduler<FotosLiveTileFrameUpdate>({
            capabilities: this.deviceCapabilities,
            onCommitBatch: updates => {
                for (const update of updates) {
                    const prev = this.tileUpdates.get(update.feedId);
                    this.tileUpdates.set(update.feedId, {...prev, ...update.payload});
                }
                this.recomputeAndPublish();
            },
            now: this.now,
        });
        this.localUnsub = this.localSources.subscribe(() => this.recomputeAndPublish());
        if (deps.stagingCache) {
            this.stagingUnsub = deps.stagingCache.subscribeIndex(index => {
                if (!index.feedId) return;
                if (index.totalBytes > 0 && index.segments.length > 0) {
                    this.stagingIndexes.set(index.feedId, index);
                } else {
                    this.stagingIndexes.delete(index.feedId);
                }
                this.recomputeAndPublish();
            });
        }
        this.snapshot = this.buildSnapshot();
        this.attachTransportListeners();
    }

    attachTransportListeners(): void {
        const esp32 = this.deps.getEsp32Service();
        if (esp32 && !this.esp32Unsub) {
            this.esp32Snapshot = esp32.getSnapshot();
            this.esp32Unsub = esp32.subscribe(next => {
                const prevState = this.esp32Snapshot?.state;
                this.esp32Snapshot = next;
                if (next.deviceId && next.address) {
                    const feedId = `esp32:${next.deviceId}`;
                    if (!this.esp32Endpoints.has(feedId)) {
                        this.esp32Endpoints.set(feedId, {
                            deviceId: next.deviceId,
                            name: next.name,
                            address: next.address,
                            port: next.port,
                            sensor: next.sensor,
                            online: true,
                        });
                    }
                    if (prevState === next.state && next.state === 'live') {
                        // Coalesce high-frequency frame/telemetry ticks through the single batch scheduler.
                        this.scheduler.markDirty(feedId, {
                            resolutionLabel: formatEsp32Resolution(next.activeConfig?.frameSize),
                            fps: next.activeConfig?.fps,
                        });
                        return;
                    }
                }
                this.recomputeAndPublish();
                if ((prevState === 'live') !== (next.state === 'live')) {
                    this.deps.onSupplyStateChanged?.();
                }
            });
        }

        const cast = this.deps.getLiveCastService();
        if (cast && !this.liveCastUnsub) {
            this.liveCastSnapshot = cast.getSnapshot();
            this.liveCastUnsub = cast.subscribe(next => {
                const prev = this.liveCastSnapshot;
                this.liveCastSnapshot = next;
                if (
                    prev
                    && prev.state !== 'idle'
                    && prev.state !== 'error'
                    && (next.state === 'idle' || next.state === 'error')
                ) {
                    if (prev.peerPersonId && prev.streamId) {
                        this.activeFulfillments.delete(`${prev.peerPersonId}:${prev.streamId}`);
                    } else {
                        this.activeFulfillments.clear();
                    }
                    if (
                        prev.streamId
                        && this.locallyOpenedFeeds.has(prev.streamId)
                        && !this.localSources.getActiveSession(prev.streamId)
                    ) {
                        const desc = this.localSources.getDescriptors().find(d => d.feedId === prev.streamId);
                        if (desc) {
                            const cfg = this.getOrCreateConfig({feedId: desc.feedId, capabilities: desc.capabilities});
                            void this.localSources.start(prev.streamId, cfg).catch(() => {});
                        }
                    }
                }
                this.recomputeAndPublish();
                const prevActive = Boolean(prev && prev.state !== 'idle' && prev.state !== 'error');
                const nextActive = next.state !== 'idle' && next.state !== 'error';
                if (prevActive !== nextActive || prev?.streamId !== next.streamId) {
                    this.deps.onSupplyStateChanged?.();
                }
            });
        }
    }

    getSnapshot(): FotosLiveFeedManagerSnapshot {
        return this.snapshot;
    }

    getFeed(feedId: string): FotosLiveFeed | undefined {
        return this.snapshot.feeds.find(feed => feed.feedId === feedId);
    }

    subscribe(listener: (snapshot: FotosLiveFeedManagerSnapshot) => void): () => void {
        this.attachTransportListeners();
        this.listeners.add(listener);
        listener(this.snapshot);
        return () => {
            this.listeners.delete(listener);
        };
    }

    setVisibleFeeds(feedIds: Iterable<string>): void {
        this.visibleFeedIds = new Set(feedIds);
        this.scheduler.setVisibleFeeds(this.visibleFeedIds);
    }

    setFocusedViewerFeed(feedId: string | null): void {
        this.focusedViewerFeedId = feedId;
        this.scheduler.setFocusedViewerFeed(feedId);
    }

    async refreshAvailableSources(timeoutMs = 2200): Promise<void> {
        this.attachTransportListeners();
        this.discovering = true;
        this.recomputeAndPublish();
        try {
            await this.localSources.refreshDescriptors().catch(() => {});
            const esp32 = this.deps.getEsp32Service();
            if (esp32) {
                const endpoints = await esp32.discover(timeoutMs).catch(() => [] as DirectEsp32CameraEndpoint[]);
                for (const endpoint of endpoints) {
                    const feedId = `esp32:${endpoint.deviceId}`;
                    this.esp32Endpoints.set(feedId, endpoint);
                }
                if (endpoints.length > 0) {
                    this.deps.onSupplyStateChanged?.();
                }
            }
        } finally {
            this.discovering = false;
            this.recomputeAndPublish();
        }
    }

    /** Seed discovered ESP32 endpoints (e.g. shared with Devices tab scan). */
    ingestDiscoveredEsp32Endpoints(endpoints: readonly DirectEsp32CameraEndpoint[]): void {
        for (const endpoint of endpoints) {
            this.esp32Endpoints.set(`esp32:${endpoint.deviceId}`, endpoint);
        }
        this.recomputeAndPublish();
        if (endpoints.length > 0) {
            this.deps.onSupplyStateChanged?.();
        }
    }

    getViewerAudience(): FotosLiveAudienceFilter {
        return this.viewerAudience;
    }

    setViewerAudience(filter: FotosLiveAudienceFilter): void {
        this.viewerAudience = normalizeLiveAudienceFilter(filter);
        this.recomputeAndPublish();
    }

    setKnownPeers(peers: readonly FotosLivePeerIdentity[]): void {
        this.knownPeers.clear();
        for (const peer of peers) {
            const id = peer.personId.trim();
            if (!id) continue;
            this.knownPeers.set(id, {
                personId: id,
                ...(peer.name ? {name: peer.name} : {}),
                ...(peer.groupIds ? {groupIds: [...peer.groupIds]} : {}),
                isIom: peer.isIom === true,
            });
        }
        this.recomputeAndPublish();
    }

    setPeerLiveSupply(peerPersonId: string, supply: FotosLiveStreamSupplyPayload | null): void {
        const id = peerPersonId.trim();
        if (!id) return;
        if (supply) {
            this.remoteSuppliesByPeer.set(id, supply);
        } else {
            this.remoteSuppliesByPeer.delete(id);
        }
        this.recomputeAndPublish();
    }

    setPeerLiveDemand(supplierPersonId: string, demand: FotosLiveStreamDemandPayload | null): void {
        const id = supplierPersonId.trim();
        if (!id) return;
        if (demand) {
            this.remoteDemandsByPeer.set(id, demand);
        } else {
            this.remoteDemandsByPeer.delete(id);
        }
        this.recomputeAndPublish();
    }

    /**
     * Build the list of live stream supplies visible to `recipient` based on each
     * local/LAN feed's visibility disclosure and live/idle state.
     */
    getSuppliedLocalFeedsForRecipient(recipient: FotosLivePeerIdentity): FotosSuppliedLiveStreamItem[] {
        const items: FotosSuppliedLiveStreamItem[] = [];
        const ts = this.now();

        for (const desc of this.localSources.getDescriptors()) {
            const config = this.getOrCreateConfig({feedId: desc.feedId, capabilities: desc.capabilities});
            if (!matchesLiveStreamVisibility(recipient, config.visibility)) continue;
            const isLive = Boolean(this.localSources.getActiveSession(desc.feedId))
                || this.locallyOpenedFeeds.has(desc.feedId)
                || (this.liveCastSnapshot !== null
                    && this.liveCastSnapshot.state !== 'idle'
                    && this.liveCastSnapshot.streamId === desc.feedId);
            items.push({
                streamId: desc.feedId,
                title: desc.title,
                sourceKind: desc.sourceKind,
                mediaKinds: desc.capabilities.mediaKinds,
                state: isLive ? 'live' : 'idle',
                remoteWakePolicy: config.remoteWakePolicy ?? 'live-only',
                transports: ['webrtc-live-cast'],
                ...(desc.capabilities.maxWidth ? {maxWidth: desc.capabilities.maxWidth} : {}),
                ...(desc.capabilities.maxHeight ? {maxHeight: desc.capabilities.maxHeight} : {}),
                ...(desc.capabilities.maxFps ? {maxFps: desc.capabilities.maxFps} : {}),
                updatedAt: ts,
            });
        }

        const activeEsp32 = this.esp32Snapshot;
        for (const [feedId, endpoint] of this.esp32Endpoints.entries()) {
            const capabilities = esp32CapabilitiesFromEndpoint(endpoint);
            const config = this.getOrCreateConfig({feedId, capabilities});
            if (!matchesLiveStreamVisibility(recipient, config.visibility)) continue;
            const isLive = Boolean(activeEsp32 && activeEsp32.state === 'live' && activeEsp32.deviceId === endpoint.deviceId);
            items.push({
                streamId: feedId,
                title: endpoint.name || `ESP32 ${endpoint.deviceId.slice(0, 6)}`,
                sourceKind: 'lan-esp32-quicvc',
                mediaKinds: 'video',
                state: isLive ? 'live' : 'idle',
                remoteWakePolicy: config.remoteWakePolicy ?? 'auto',
                transports: ['direct-quicvc'],
                ...(capabilities.maxWidth ? {maxWidth: capabilities.maxWidth} : {}),
                ...(capabilities.maxHeight ? {maxHeight: capabilities.maxHeight} : {}),
                ...(capabilities.maxFps ? {maxFps: capabilities.maxFps} : {}),
                ...(endpoint.sensor ? {sensor: endpoint.sensor} : {}),
                lanAddress: endpoint.address,
                lanPort: endpoint.port,
                updatedAt: ts,
            });
        }

        return items;
    }

    clearFulfillmentCooldowns(peerPersonId?: string): void {
        if (!peerPersonId) {
            this.fulfillmentCooldownUntil.clear();
            return;
        }
        const prefix = `${peerPersonId}:`;
        for (const key of [...this.fulfillmentCooldownUntil.keys()]) {
            if (key.startsWith(prefix)) {
                this.fulfillmentCooldownUntil.delete(key);
            }
        }
    }

    /**
     * Supplier-side reconciliation of an incoming peer `RuntimeDemand`:
     * automatically starts WebRTC fulfillment for watched feeds that are live
     * (or have `remoteWakePolicy === 'auto'`) and stops streams no longer demanded.
     */
    async reconcileIncomingPeerDemand(
        demander: FotosLivePeerIdentity,
        demand: FotosLiveStreamDemandPayload | null,
    ): Promise<FotosLiveFulfillmentPlan> {
        const localFeeds = this.localSources.getDescriptors().map(desc => {
            const config = this.getOrCreateConfig({feedId: desc.feedId, capabilities: desc.capabilities});
            const isLive = Boolean(this.localSources.getActiveSession(desc.feedId))
                || this.locallyOpenedFeeds.has(desc.feedId)
                || (this.liveCastSnapshot !== null
                    && this.liveCastSnapshot.state !== 'idle'
                    && this.liveCastSnapshot.streamId === desc.feedId);
            return {
                streamId: desc.feedId,
                state: (isLive ? 'live' : 'idle') as 'live' | 'idle',
                visibility: config.visibility,
                remoteWakePolicy: config.remoteWakePolicy ?? 'live-only',
            };
        });

        const activeForDemander = new Set<string>();
        for (const entry of this.activeFulfillments.values()) {
            if (entry.demanderPersonId === demander.personId) {
                activeForDemander.add(entry.streamId);
            }
        }

        const plan = evaluateLiveStreamFulfillment({
            demander,
            demand,
            localFeeds,
            activeFulfilledStreamIds: activeForDemander,
        });

        for (const streamId of plan.stop) {
            this.activeFulfillments.delete(`${demander.personId}:${streamId}`);
            if (
                this.liveCastSnapshot
                && this.liveCastSnapshot.state !== 'idle'
                && this.liveCastSnapshot.peerPersonId === demander.personId
                && this.liveCastSnapshot.streamId === streamId
            ) {
                await this.deps.getLiveCastService()?.stopCast();
                if (this.locallyOpenedFeeds.has(streamId) && !this.localSources.getActiveSession(streamId)) {
                    const desc = this.localSources.getDescriptors().find(d => d.feedId === streamId);
                    if (desc) {
                        const cfg = this.getOrCreateConfig({feedId: desc.feedId, capabilities: desc.capabilities});
                        await this.localSources.start(streamId, cfg).catch(() => {});
                    }
                }
            }
        }

        for (const action of plan.start) {
            const desc = this.localSources.getDescriptors().find(d => d.feedId === action.streamId);
            if (!desc) continue;
            const liveCast = this.deps.getLiveCastService();
            if (liveCast?.canReachPeer && !liveCast.canReachPeer(demander.personId)) {
                // Keep the local camera/microphone uninterrupted while this demander has no live lane.
                // `onChumStart` will reconcile again the moment the peer connects.
                continue;
            }
            const fulfillmentKey = `${demander.personId}:${action.streamId}`;
            const cooldown = this.fulfillmentCooldownUntil.get(fulfillmentKey);
            if (
                cooldown
                && this.now() < cooldown.until
                && (action.request.requestedAt ?? 0) <= (cooldown.requestedAt ?? 0)
            ) {
                continue;
            }
            const cfg = this.getOrCreateConfig({feedId: desc.feedId, capabilities: desc.capabilities});
            const activeLocal = this.localSources.getActiveSession(action.streamId);
            const wasLocalActive = Boolean(activeLocal);
            const wantedAudio = desc.sourceKind === 'local-microphone' ? true : (action.request.audioEnabled ?? cfg.audioEnabled);
            const wantedFacing = desc.facingMode ?? 'environment';
            let handedOffStream: StartLiveCastRequest['existingStream'];
            if (activeLocal) {
                this.locallyOpenedFeeds.add(action.streamId);
                const canReuseStream =
                    typeof activeLocal.stream?.getTracks === 'function'
                    && activeLocal.audioEnabled === wantedAudio
                    && (desc.sourceKind === 'local-microphone' || activeLocal.facingMode === wantedFacing);
                if (canReuseStream) {
                    // Hand the already-live MediaStream directly to WebRTC without tearing down
                    // and reopening AVCaptureSession (~0.8-1.5s faster, zero camera flicker).
                    handedOffStream = this.localSources.detach(action.streamId)?.stream as StartLiveCastRequest['existingStream'];
                } else {
                    // Release local-only capture so WebRTC holds the single AVCaptureSession
                    // while rendering seamlessly in the same local camera `Now` tile.
                    this.localSources.stop(action.streamId);
                }
            }
            const peerName = demander.name?.trim() || this.deps.resolvePeerName?.(demander.personId) || 'Paired device';
            const request: StartLiveCastRequest = {
                peerPersonId: demander.personId,
                peerName,
                streamId: action.streamId,
                sourceKind: desc.sourceKind,
                audio: wantedAudio,
                facingMode: wantedFacing,
                ...(action.request.targetWidth ? {maxWidth: action.request.targetWidth} : {}),
                ...(action.request.targetHeight ? {maxHeight: action.request.targetHeight} : {}),
                ...(action.request.preferredFps ? {maxFrameRate: action.request.preferredFps} : {}),
                ...(handedOffStream ? {existingStream: handedOffStream} : {}),
            };
            this.activeFulfillments.set(fulfillmentKey, {
                demanderPersonId: demander.personId,
                streamId: action.streamId,
            });
            try {
                console.log(
                    `[FotosLiveFeedManager] Fulfilling watch demand: stream=${action.streamId} demander=${demander.personId.slice(0, 8)} (${peerName}) reusedStream=${Boolean(handedOffStream)}`,
                );
                if (this.deps.startPeerCast) {
                    await this.deps.startPeerCast(request);
                } else {
                    const cast = this.deps.getLiveCastService();
                    if (!cast) throw new Error('Live casting service is not ready yet.');
                    await cast.startCast(request);
                }
                this.fulfillmentCooldownUntil.delete(fulfillmentKey);
            } catch (error) {
                this.activeFulfillments.delete(fulfillmentKey);
                this.fulfillmentCooldownUntil.set(fulfillmentKey, {
                    until: this.now() + 10_000,
                    requestedAt: action.request.requestedAt,
                });
                if (handedOffStream) {
                    for (const track of handedOffStream.getTracks()) {
                        try { track.stop(); } catch { /* best effort */ }
                    }
                }
                if (wasLocalActive && this.locallyOpenedFeeds.has(action.streamId)) {
                    await this.localSources.start(action.streamId, cfg).catch(() => {});
                }
                console.warn(`[FotosLiveFeedManager] Failed to fulfill ${action.streamId} for ${demander.personId.slice(0, 8)}:`, error);
            }
        }

        this.recomputeAndPublish();
        return plan;
    }

    getOrCreateConfig(feed: Pick<FotosLiveFeed, 'feedId' | 'capabilities'>): FotosLiveFeedConfig {
        const existing = this.configs.get(feed.feedId);
        if (existing) {
            return clampLiveFeedConfig(existing, feed.capabilities, this.deviceCapabilities);
        }
        return createDefaultLiveFeedConfig(feed.capabilities, this.deviceCapabilities);
    }

    updateFeedConfig(feedId: string, patch: Partial<FotosLiveFeedConfig>): FotosLiveFeedConfig | undefined {
        const feed = this.getFeed(feedId);
        if (!feed) return undefined;
        const current = this.getOrCreateConfig(feed);
        const clamped = clampLiveFeedConfig({...current, ...patch}, feed.capabilities, this.deviceCapabilities);
        this.configs.set(feedId, clamped);

        // Apply live quality override immediately if this ESP32 feed is currently active.
        if (feed.sourceKind === 'lan-esp32-quicvc' && feed.section === 'now') {
            const esp32 = this.deps.getEsp32Service();
            if (esp32) {
                void esp32.applyManualConfig(qualityPresetToEsp32Config(clamped.qualityPreset));
            }
        }
        this.recomputeAndPublish();
        if (patch.visibility !== undefined || patch.remoteWakePolicy !== undefined) {
            this.deps.onSupplyStateChanged?.();
        }
        return clamped;
    }

    /**
     * Activate a feed after explicit user confirmation in the Stream Info sheet.
     * Moves the feed from `Available` -> `Now` with capability-clamped config.
     */
    async activateFeed(feedId: string, configOverride?: Partial<FotosLiveFeedConfig>): Promise<void> {
        this.attachTransportListeners();
        const feed = this.getFeed(feedId);
        if (!feed) {
            throw new Error(`Stream source not found: ${feedId}`);
        }
        this.dismissedIds.delete(feedId);
        this.cachedEndedFeeds.delete(feedId);
        this.feedErrors.delete(feedId);

        const nextConfig = clampLiveFeedConfig(
            {...this.getOrCreateConfig(feed), ...configOverride},
            feed.capabilities,
            this.deviceCapabilities,
        );
        this.configs.set(feedId, nextConfig);

        try {
            if (feed.sourceKind === 'local-camera' || feed.sourceKind === 'local-microphone') {
                // Pre-warm native WebRTC and wake offline trusted peers in parallel with AVCaptureSession startup.
                this.deps.getLiveCastService()?.prewarmRuntime?.();
                this.deps.onPreparePeerConnectivity?.();
                if (nextConfig.shareToPeerPersonId && feed.sourceKind === 'local-camera') {
                    const peerName = this.deps.resolvePeerName?.(nextConfig.shareToPeerPersonId) ?? 'Paired device';
                    const request: StartLiveCastRequest = {
                        peerPersonId: nextConfig.shareToPeerPersonId,
                        peerName,
                        audio: nextConfig.audioEnabled,
                        facingMode: feedId === 'local:cam:front' ? 'user' : 'environment',
                    };
                    if (this.deps.startPeerCast) {
                        await this.deps.startPeerCast(request);
                    } else {
                        const cast = this.deps.getLiveCastService();
                        if (!cast) throw new Error('Live casting service is not ready yet.');
                        await cast.startCast(request);
                    }
                } else {
                    await this.localSources.start(feedId, nextConfig);
                    this.locallyOpenedFeeds.add(feedId);
                }
                this.recomputeAndPublish();
                this.deps.onSupplyStateChanged?.(true);
                return;
            }

            if (feedId.startsWith('supply:')) {
                const parsed = parseFotosLiveSupplyFeedId(feedId);
                if (!parsed) {
                    throw new Error(`Invalid live supply feed ID: ${feedId}`);
                }
                const currentDemand = this.remoteDemandsByPeer.get(parsed.supplierPersonId) ?? null;
                const demand = resolveLiveFeedDemand(
                    {section: 'now', config: nextConfig, capabilities: feed.capabilities},
                    {
                        isFullscreen: this.focusedViewerFeedId === feedId,
                        isVisible: true,
                        deviceTier: this.deviceCapabilities.tier,
                    },
                );
                const nextDemand = applyLiveStreamWatchToggle(currentDemand, {
                    supplierPersonId: parsed.supplierPersonId,
                    streamId: parsed.streamId,
                    mode: 'watch',
                    audience: this.viewerAudience,
                    ...(demand.targetWidth ? {targetWidth: demand.targetWidth} : {}),
                    ...(demand.targetHeight ? {targetHeight: demand.targetHeight} : {}),
                    ...(demand.preferredFps ? {preferredFps: demand.preferredFps} : {}),
                    audioEnabled: nextConfig.audioEnabled,
                    now: this.now(),
                });
                this.remoteDemandsByPeer.set(parsed.supplierPersonId, nextDemand);
                await this.deps.onSetRemoteWatch?.(parsed.supplierPersonId, parsed.streamId, 'watch', nextDemand);
                this.recomputeAndPublish();
                return;
            }

            if (feed.sourceKind === 'lan-esp32-quicvc') {
                const esp32 = this.deps.getEsp32Service();
                const endpoint = this.esp32Endpoints.get(feedId);
                if (!esp32 || !endpoint) {
                    throw new Error('LAN camera is no longer reachable.');
                }
                const demand = resolveLiveFeedDemand(
                    {section: 'now', config: nextConfig, capabilities: feed.capabilities},
                    {
                        isFullscreen: this.focusedViewerFeedId === feedId,
                        isVisible: this.visibleFeedIds.has(feedId) || true,
                        deviceTier: this.deviceCapabilities.tier,
                    },
                );
                await esp32.connect(endpoint, {
                    preferredDeviceId: endpoint.deviceId,
                    targetWidth: demand.targetWidth || 1280,
                    targetHeight: demand.targetHeight || 720,
                    preferredFps: demand.preferredFps || 12,
                    minFps: demand.minFps || 5,
                });
                if (this.deps.stagingCache) {
                    const index = await this.deps.stagingCache.configure(
                        feedId,
                        feed.streamId,
                        nextConfig.cacheMode,
                        nextConfig.cacheMaxBytes ?? this.deviceCapabilities.maxCacheBytes,
                        nextConfig.cacheMaxDurationMs,
                    );
                    if (index && index.totalBytes > 0 && index.segments.length > 0) {
                        this.stagingIndexes.set(feedId, index);
                    }
                }
                const manual = qualityPresetToEsp32Config(nextConfig.qualityPreset);
                if (manual) {
                    await esp32.applyManualConfig(manual);
                }
                this.recomputeAndPublish();
                return;
            }

            if (feed.sourceKind === 'peer-webrtc') {
                const cast = this.deps.getLiveCastService();
                const sessionId = feedId.startsWith('webrtc:') ? feedId.slice('webrtc:'.length) : feedId;
                if (!cast?.plan?.accept) {
                    throw new Error('Peer stream receiver is unavailable.');
                }
                await cast.plan.accept({id: sessionId});
                this.recomputeAndPublish();
                return;
            }
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            this.feedErrors.set(feedId, message);
            this.recomputeAndPublish();
            throw error;
        }
    }

    async deactivateFeed(feedId: string): Promise<void> {
        const feed = this.getFeed(feedId);
        this.feedErrors.delete(feedId);
        this.tileUpdates.delete(feedId);

        if (feed) {
            const stopped = transitionLiveFeedOnStop(feed, this.now());
            if (stopped.phase === 'cached-ended') {
                this.cachedEndedFeeds.set(feedId, stopped);
            } else {
                this.cachedEndedFeeds.delete(feedId);
            }
        }

        if (feedId.startsWith('local:')) {
            this.locallyOpenedFeeds.delete(feedId);
            this.localSources.stop(feedId);
            for (const [key, entry] of this.activeFulfillments.entries()) {
                if (entry.streamId === feedId) {
                    this.activeFulfillments.delete(key);
                }
            }
            const castSnap = this.liveCastSnapshot;
            if (castSnap && castSnap.state !== 'idle') {
                const castFacingFeed = castSnap.facingMode === 'user' ? 'local:cam:front' : 'local:cam:back';
                if (castSnap.streamId === feedId || castFacingFeed === feedId) {
                    await this.deps.getLiveCastService()?.stopCast();
                }
            }
            this.deps.onSupplyStateChanged?.(true);
        } else if (feedId.startsWith('esp32:')) {
            await this.deps.getEsp32Service()?.stop();
            this.deps.onSupplyStateChanged?.(true);
        } else if (feedId.startsWith('supply:')) {
            const parsed = parseFotosLiveSupplyFeedId(feedId);
            if (parsed) {
                const currentDemand = this.remoteDemandsByPeer.get(parsed.supplierPersonId) ?? null;
                const nextDemand = applyLiveStreamWatchToggle(currentDemand, {
                    supplierPersonId: parsed.supplierPersonId,
                    streamId: parsed.streamId,
                    mode: 'clear',
                    audience: this.viewerAudience,
                    now: this.now(),
                });
                this.remoteDemandsByPeer.set(parsed.supplierPersonId, nextDemand);
                await this.deps.onSetRemoteWatch?.(parsed.supplierPersonId, parsed.streamId, 'clear', nextDemand);
            }
        } else if (feedId === 'cast:outbound') {
            await this.deps.getLiveCastService()?.stopCast();
        } else if (feedId.startsWith('webrtc:')) {
            const sessionId = feedId.slice('webrtc:'.length);
            await this.deps.getLiveCastService()?.plan?.close?.({id: sessionId});
        }

        this.recomputeAndPublish();
    }

    discardCachedFeed(feedId: string): void {
        const retained = this.cachedEndedFeeds.get(feedId);
        if (retained) {
            transitionLiveFeedOnDiscardCache(retained, this.now());
            this.cachedEndedFeeds.delete(feedId);
        }
        this.stagingIndexes.delete(feedId);
        void this.deps.stagingCache?.discard(feedId).catch(() => {});
        this.recomputeAndPublish();
    }

    async ingestFeedSelection(
        feedId: string,
        selection: LiveIngestSelection,
    ): Promise<FotosLiveStreamIngestResult> {
        const feed = this.getFeed(feedId);
        if (!feed) {
            throw new Error(`Live stream not found: ${feedId}`);
        }
        if (!this.deps.ingestSelection) {
            throw new Error('Live stream ingestion is unavailable in this runtime.');
        }
        return await this.deps.ingestSelection(feed, selection);
    }

    async dismissFeed(feedId: string): Promise<void> {
        if (feedId.startsWith('webrtc:')) {
            const sessionId = feedId.slice('webrtc:'.length);
            await this.deps.getLiveCastService()?.plan?.close?.({id: sessionId});
        } else {
            this.dismissedIds.add(feedId);
        }
        this.recomputeAndPublish();
    }

    restoreDismissedFeeds(): void {
        this.dismissedIds.clear();
        this.recomputeAndPublish();
    }

    async toggleMute(feedId: string): Promise<boolean> {
        if (feedId === 'cast:outbound' || (this.liveCastSnapshot?.state !== 'idle' && this.liveCastSnapshot?.streamId === feedId)) {
            return (await this.deps.getLiveCastService()?.toggleMute()) ?? false;
        }
        return this.localSources.toggleMute(feedId);
    }

    switchCamera(feedId: string): 'environment' | 'user' | undefined {
        if (feedId === 'cast:outbound' || (this.liveCastSnapshot?.state !== 'idle' && this.liveCastSnapshot?.streamId === feedId)) {
            return this.deps.getLiveCastService()?.switchCamera();
        }
        return this.localSources.switchCamera(feedId);
    }

    async applyQualityPreset(feedId: string, preset: FotosLiveQualityPreset): Promise<void> {
        this.updateFeedConfig(feedId, {qualityPreset: preset});
    }

    dispose(): void {
        this.scheduler.dispose();
        this.esp32Unsub?.();
        this.esp32Unsub = null;
        this.liveCastUnsub?.();
        this.liveCastUnsub = null;
        this.localUnsub?.();
        this.localUnsub = null;
        this.stagingUnsub?.();
        this.stagingUnsub = null;
        this.localSources.dispose();
        this.listeners.clear();
    }

    private recomputeAndPublish(): void {
        this.snapshot = this.buildSnapshot();
        for (const listener of this.listeners) {
            listener(this.snapshot);
        }
    }

    private buildSnapshot(): FotosLiveFeedManagerSnapshot {
        const feeds: FotosLiveFeed[] = [];
        const ts = this.now();

        // 1. Local cameras & microphones
        const cast = this.liveCastSnapshot;
        let castMergedIntoLocalFeed = false;
        for (const desc of this.localSources.getDescriptors()) {
            const active = this.localSources.getActiveSession(desc.feedId);
            const retained = this.cachedEndedFeeds.get(desc.feedId);
            const config = this.getOrCreateConfig({feedId: desc.feedId, capabilities: desc.capabilities});
            const error = this.feedErrors.get(desc.feedId);
            const fulfilledViaCast = cast !== null
                && cast.state !== 'idle'
                && cast.state !== 'error'
                && cast.streamId === desc.feedId;

            if (fulfilledViaCast && cast) {
                castMergedIntoLocalFeed = true;
                const phase: FotosLiveFeedPhase = cast.state === 'live' || Boolean(cast.localStreamUrl)
                    ? 'live'
                    : 'connecting';
                feeds.push({
                    feedId: desc.feedId,
                    streamId: desc.streamId,
                    section: 'now',
                    sourceKind: desc.sourceKind,
                    phase,
                    title: desc.title,
                    subtitle: cast.state === 'live'
                        ? (cast.peerName ? `Live · Shared with ${cast.peerName}` : 'Live · Shared via WebRTC')
                        : (cast.peerName ? `Live · Connecting to ${cast.peerName}…` : 'Live · Connecting…'),
                    ownerPeerId: cast.peerPersonId,
                    ownerPeerName: cast.peerName,
                    capabilities: desc.capabilities,
                    config,
                    rtcStreamUrl: cast.localStreamUrl,
                    updatedAt: ts,
                });
            } else if (active) {
                feeds.push(this.buildActiveLocalFeed(desc, active, config, ts));
            } else if (retained) {
                feeds.push(retained);
            } else {
                feeds.push({
                    feedId: desc.feedId,
                    streamId: desc.streamId,
                    section: 'available',
                    sourceKind: desc.sourceKind,
                    phase: error ? 'error' : 'available',
                    title: desc.title,
                    subtitle: desc.subtitle,
                    capabilities: desc.capabilities,
                    config,
                    dismissed: this.dismissedIds.has(desc.feedId),
                    ...(error ? {error} : {}),
                    updatedAt: ts,
                });
            }
        }

        // 2. Direct LAN ESP32 QuicVC cameras
        const activeEsp32 = this.esp32Snapshot;
        const activeEsp32FeedId = activeEsp32 && activeEsp32.state !== 'idle' && activeEsp32.deviceId
            ? `esp32:${activeEsp32.deviceId}`
            : undefined;

        for (const [feedId, endpoint] of this.esp32Endpoints.entries()) {
            const capabilities = esp32CapabilitiesFromEndpoint(endpoint);
            const config = this.getOrCreateConfig({feedId, capabilities});
            const retained = this.cachedEndedFeeds.get(feedId);
            const batched = this.tileUpdates.get(feedId);
            const isActive = activeEsp32FeedId === feedId && activeEsp32 !== null;

            if (isActive && activeEsp32) {
                const phase: FotosLiveFeedPhase = activeEsp32.state === 'live'
                    ? 'live'
                    : activeEsp32.state === 'error'
                        ? 'error'
                        : 'connecting';
                feeds.push({
                    feedId,
                    streamId: `stream:${feedId}`,
                    section: phase === 'error' ? 'available' : 'now',
                    sourceKind: 'lan-esp32-quicvc',
                    phase,
                    title: activeEsp32.name || endpoint.name || `ESP32 ${endpoint.deviceId.slice(0, 6)}`,
                    subtitle: `${endpoint.address}${endpoint.sensor && endpoint.sensor !== 'unknown' ? ` · ${endpoint.sensor}` : ''}`,
                    capabilities,
                    config,
                    nativeSurfaceId: 'FotosEsp32Camera',
                    resolutionLabel: batched?.resolutionLabel ?? formatEsp32Resolution(activeEsp32.activeConfig?.frameSize),
                    fps: batched?.fps ?? activeEsp32.activeConfig?.fps,
                    ...(this.stagingIndexes.get(feedId) ? {cache: this.stagingIndexes.get(feedId)} : {}),
                    ...(activeEsp32.error ? {error: activeEsp32.error} : {}),
                    updatedAt: ts,
                });
            } else if (retained) {
                const liveCache = this.stagingIndexes.get(feedId) ?? retained.cache;
                feeds.push(liveCache ? {...retained, cache: liveCache} : retained);
            } else {
                const error = this.feedErrors.get(feedId);
                feeds.push({
                    feedId,
                    streamId: `stream:${feedId}`,
                    section: 'available',
                    sourceKind: 'lan-esp32-quicvc',
                    phase: error ? 'error' : 'available',
                    title: endpoint.name || `ESP32 ${endpoint.deviceId.slice(0, 6)}`,
                    subtitle: `${endpoint.address}${endpoint.sensor && endpoint.sensor !== 'unknown' ? ` · ${endpoint.sensor}` : ''}`,
                    capabilities,
                    config,
                    dismissed: this.dismissedIds.has(feedId),
                    ...(error ? {error} : {}),
                    updatedAt: ts,
                });
            }
        }

        // 3. Outbound active WebRTC cast (if not already merged into a local camera tile)
        const isLocalCastError = cast?.state === 'error' && Boolean(cast.streamId?.startsWith('local:'));
        if (cast && cast.state !== 'idle' && !castMergedIntoLocalFeed && !isLocalCastError) {
            const capabilities: FotosLiveSourceCapabilities = {
                mediaKinds: cast.audioEnabled ? 'av' : 'video',
                maxWidth: 1920,
                maxHeight: 1080,
                maxFps: 30,
                supportsSnapshotPreview: false,
                supportsQualityOverride: false,
                supportsAudioMute: cast.audioEnabled,
                supportsCameraFlip: true,
            };
            const phase: FotosLiveFeedPhase = cast.state === 'live'
                ? 'live'
                : cast.state === 'error'
                    ? 'error'
                    : 'connecting';
            feeds.push({
                feedId: 'cast:outbound',
                streamId: `stream:cast:${cast.sessionId ?? 'active'}`,
                section: phase === 'error' ? 'available' : 'now',
                sourceKind: 'peer-webrtc',
                phase,
                title: `Sharing with ${cast.peerName || 'paired device'}`,
                subtitle: cast.facingMode === 'user' ? 'Front camera · WebRTC' : 'Back camera · WebRTC',
                ownerPeerId: cast.peerPersonId,
                ownerPeerName: cast.peerName,
                capabilities,
                config: this.getOrCreateConfig({feedId: 'cast:outbound', capabilities}),
                rtcStreamUrl: cast.localStreamUrl,
                ...(cast.error ? {error: cast.error} : {}),
                updatedAt: ts,
            });
        }

        // 4. Inbound shared WebRTC offers/sessions from trusted peers
        const planSessions = this.deps.getLiveCastService()?.plan?.list() ?? [];
        for (const session of planSessions) {
            if (session.id === cast?.sessionId) continue;
            if (session.phase !== 'offered' && session.phase !== 'preparing' && session.phase !== 'accepted') {
                continue;
            }
            const feedId = `webrtc:${session.id}`;
            const mediaDesc = session.streamTable?.streams?.find(
                (s): s is LiveMediaDescriptor => s.kind === 'media',
            );
            const hasAudio = mediaDesc?.schema === 'media/av' || mediaDesc?.schema === 'audio/microphone';
            const hasVideo = mediaDesc?.schema !== 'audio/microphone';
            const capabilities: FotosLiveSourceCapabilities = {
                mediaKinds: hasAudio && hasVideo ? 'av' : hasAudio ? 'audio' : 'video',
                maxWidth: mediaDesc?.video?.maxWidth,
                maxHeight: mediaDesc?.video?.maxHeight,
                maxFps: mediaDesc?.video?.maxFrameRate,
                supportsSnapshotPreview: false,
                supportsQualityOverride: false,
                supportsAudioMute: hasAudio,
            };
            const peerName = this.deps.resolvePeerName?.(session.peerInstanceId) ?? 'Paired device';
            const phase: FotosLiveFeedPhase = session.phase === 'offered'
                ? 'available'
                : session.phase === 'accepted'
                    ? 'live'
                    : 'connecting';
            feeds.push({
                feedId,
                streamId: `stream:${feedId}`,
                section: phase === 'available' ? 'available' : 'now',
                sourceKind: 'peer-webrtc',
                phase,
                title: `${peerName} Live`,
                subtitle: phase === 'available' ? 'Shared live stream · Tap for info' : 'Encrypted WebRTC stream',
                ownerPeerId: session.peerInstanceId,
                ownerPeerName: peerName,
                capabilities,
                config: this.getOrCreateConfig({feedId, capabilities}),
                ...(mediaDesc?.video?.maxWidth && mediaDesc?.video?.maxHeight
                    ? {resolutionLabel: `${mediaDesc.video.maxWidth}×${mediaDesc.video.maxHeight}`}
                    : {}),
                ...(mediaDesc?.video?.maxFrameRate ? {fps: mediaDesc.video.maxFrameRate} : {}),
                updatedAt: ts,
            });
        }

        // 5. Remote peer supplies matching viewer Demand audience (IoM or selected people/groups)
        const matchedSupplies = reconcileLiveStreamSupplyForViewer({
            audience: this.viewerAudience,
            peers: [...this.knownPeers.values()],
            suppliesByPeer: this.remoteSuppliesByPeer,
            demandsByPeer: this.remoteDemandsByPeer,
        });
        for (const match of matchedSupplies) {
            const capabilities: FotosLiveSourceCapabilities = {
                mediaKinds: match.item.mediaKinds,
                maxWidth: match.item.maxWidth,
                maxHeight: match.item.maxHeight,
                maxFps: match.item.maxFps,
                supportsSnapshotPreview: false,
                supportsQualityOverride: false,
                supportsAudioMute: match.item.mediaKinds !== 'video',
                ...(match.item.sensor ? {sensor: match.item.sensor} : {}),
            };
            const config = this.getOrCreateConfig({feedId: match.feedId, capabilities});
            const error = this.feedErrors.get(match.feedId);
            const isWatching = match.demandState === 'watching';
            feeds.push({
                feedId: match.feedId,
                streamId: match.item.streamId,
                section: isWatching ? 'now' : 'available',
                sourceKind: 'peer-webrtc',
                phase: error ? 'error' : isWatching ? 'connecting' : 'available',
                title: match.item.title,
                subtitle: isWatching
                    ? `${match.deviceName} · Connecting…`
                    : match.item.state === 'live'
                        ? `${match.deviceName} · Live now`
                        : `${match.deviceName} · Ready`,
                ownerPeerId: match.supplierPersonId,
                ownerPeerName: match.supplierName,
                capabilities,
                config,
                dismissed: match.demandState === 'dismissed' || this.dismissedIds.has(match.feedId),
                ...(match.item.maxWidth && match.item.maxHeight
                    ? {resolutionLabel: `${match.item.maxWidth}×${match.item.maxHeight}`}
                    : {}),
                ...(match.item.maxFps ? {fps: match.item.maxFps} : {}),
                ...(error ? {error} : {}),
                updatedAt: match.item.updatedAt ?? ts,
            });
        }

        const sections = partitionGalleryLiveFeeds(feeds);
        return {
            feeds,
            now: sections.now,
            available: sections.available,
            incomingOffers: sections.incomingOffers,
            deviceCapabilities: this.deviceCapabilities,
            viewerAudience: this.viewerAudience,
            discovering: this.discovering,
        };
    }

    private buildActiveLocalFeed(
        desc: LocalMediaDeviceDescriptor,
        active: ActiveLocalMediaSession,
        config: FotosLiveFeedConfig,
        ts: number,
    ): FotosLiveFeed {
        return {
            feedId: desc.feedId,
            streamId: desc.streamId,
            section: 'now',
            sourceKind: desc.sourceKind,
            phase: 'live',
            title: desc.title,
            subtitle: active.muted
                ? 'Muted · Local capture'
                : desc.sourceKind === 'local-microphone'
                    ? 'Listening · Local audio'
                    : `${active.facingMode === 'user' ? 'Front' : 'Back'} · Local capture`,
            capabilities: desc.capabilities,
            config,
            rtcStreamUrl: active.streamUrl,
            updatedAt: ts,
        };
    }
}
