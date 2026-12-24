import {
  applyLiveStreamWatchToggle,
  normalizeLiveAudienceFilter,
  parseFotosLiveSupplyFeedId,
  reconcileLiveStreamSupplyForViewer,
  type FotosLiveAudienceFilter,
  type FotosLivePeerIdentity,
  type FotosLiveStreamDemandPayload,
  type FotosLiveStreamSupplyPayload,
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
} from '@refinio/fotos.core/live-streams';
import {
  LiveTileBatchScheduler,
  type FotosLiveTileFrameUpdate,
} from '@refinio/fotos.core/live-tile-scheduler';
import type {FireTvLiveCastState, FireVoiceStatus} from '../ui/types';
import type {
  DirectEsp32CameraConfig,
  DirectEsp32CameraDemand,
  DirectEsp32CameraEndpoint,
} from './directEsp32Camera';
import type {NativeAudioInputDevice, NativeEsp32CameraDiscovered} from './hardware';

export interface FireTvGalleryLiveSnapshot {
  feeds: FotosLiveFeed[];
  now: FotosLiveFeed[];
  available: FotosLiveFeed[];
  incomingOffers: FotosLiveFeed[];
  deviceCapabilities: FotosLiveDeviceCapabilities;
  audience: FotosLiveAudienceFilter;
  discovering: boolean;
}

export interface FireTvLiveFeedsManagerDeps {
  discoverEsp32Cameras?: (timeoutMs?: number) => Promise<NativeEsp32CameraDiscovered[]>;
  listAudioInputDevices?: () => Promise<NativeAudioInputDevice[]>;
  acceptWebRtcOffer: (sessionId: string) => Promise<void>;
  rejectWebRtcOffer: (sessionId: string) => Promise<void>;
  stopWebRtcSession: (sessionId: string) => Promise<void>;
  connectDirectCamera: (endpoint: DirectEsp32CameraEndpoint, demand?: DirectEsp32CameraDemand) => Promise<void>;
  configureDirectCamera?: (feedId: string, config: DirectEsp32CameraConfig | null) => Promise<void>;
  stopDirectFeed: (feedIdOrSessionId: string) => Promise<void>;
  setRemoteStreamWatch?: (
    supplierPersonId: string,
    streamId: string,
    mode: 'watch' | 'dismiss' | 'clear',
    demand: FotosLiveStreamDemandPayload,
  ) => Promise<void> | void;
  openLocalMicrophone?: () => Promise<void>;
  closeLocalMicrophone?: () => Promise<void>;
  freeDiskBytes?: number;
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
      return {frameSize: 'QVGA', fps: 12, jpegQuality: 18};
    case 'auto':
    default:
      return null;
  }
}

function esp32EndpointCapabilities(endpoint: DirectEsp32CameraEndpoint): FotosLiveSourceCapabilities {
  const sensor = endpoint.sensor ?? 'unknown';
  const isHighRes = sensor === 'OV5640' || sensor === 'OV3660';
  return {
    mediaKinds: 'video',
    maxWidth: isHighRes ? 1920 : 1280,
    maxHeight: isHighRes ? 1080 : 720,
    maxFps: 14,
    supportsSnapshotPreview: true,
    supportsQualityOverride: true,
    supportsAudioMute: false,
    sensor,
    ...(typeof endpoint.rssiDbm === 'number' ? {rssiDbm: endpoint.rssiDbm} : {}),
  };
}

function normalizeWireStreamId(streamId: string): string {
  return streamId.trim().replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 48);
}

function sameLiveStreamId(left?: string, right?: string): boolean {
  if (!left || !right) return false;
  return left === right || normalizeWireStreamId(left) === normalizeWireStreamId(right);
}

function parseResolutionDimensions(resolution?: string): {width?: number; height?: number} {
  if (!resolution) return {};
  const match = /^(\d+)[×x](\d+)$/.exec(resolution.trim());
  if (!match) return {};
  return {width: Number(match[1]), height: Number(match[2])};
}

/**
 * Unified Fire TV Gallery live-feed controller (`Now` & `Available`).
 *
 * Runs with Fire TV's `restricted` capability tier (`tileBatchIntervalMs: 1000`,
 * `maxTilesPerBatchTick: 2`, `maxBackgroundDecoders: 1`, persistence off by
 * default) so multiple active feeds update smoothly in batched slow ticks
 * without exhausting MediaCodec instances or starving CHUM keepalives.
 */
export class FireTvLiveFeedsManager {
  readonly deviceCapabilities: FotosLiveDeviceCapabilities;

  private readonly now: () => number;
  private readonly scheduler: LiveTileBatchScheduler<FotosLiveTileFrameUpdate>;
  private readonly listeners = new Set<(snapshot: FireTvGalleryLiveSnapshot) => void>();

  private webRtcFeeds: FireTvLiveCastState[] = [];
  private directFeeds: FireTvLiveCastState[] = [];
  private voiceStatus?: FireVoiceStatus;
  private audioInputs: NativeAudioInputDevice[] = [];
  private readonly discoveredEsp32 = new Map<string, DirectEsp32CameraEndpoint>();
  private readonly configs = new Map<string, FotosLiveFeedConfig>();
  private readonly dismissedIds = new Set<string>();
  private readonly cachedEndedFeeds = new Map<string, FotosLiveFeed>();
  private readonly batchedTiles = new Map<string, FotosLiveTileFrameUpdate>();
  private readonly feedErrors = new Map<string, string>();
  private readonly directPhaseByFeedId = new Map<string, string>();
  private readonly knownPeers = new Map<string, FotosLivePeerIdentity>();
  private readonly peerSupplies = new Map<string, FotosLiveStreamSupplyPayload | null>();
  private readonly peerDemands = new Map<string, FotosLiveStreamDemandPayload | null>();
  private audience: FotosLiveAudienceFilter = {mode: 'iom'};

  private visibleFeedIds = new Set<string>();
  private focusedViewerFeedId: string | null = null;
  private readonly deps: FireTvLiveFeedsManagerDeps;
  private discovering = false;
  private snapshot: FireTvGalleryLiveSnapshot;

  constructor(deps: FireTvLiveFeedsManagerDeps) {
    this.deps = deps;
    this.deviceCapabilities = deps.deviceCapabilities ?? createLiveDeviceCapabilities('restricted', {
      freeDiskBytes: deps.freeDiskBytes,
      allowsLocalCache: false,
      allowsLocalPersistence: false,
    });
    this.now = deps.now ?? (() => Date.now());
    this.scheduler = new LiveTileBatchScheduler<FotosLiveTileFrameUpdate>({
      capabilities: this.deviceCapabilities,
      onCommitBatch: updates => {
        for (const update of updates) {
          const prev = this.batchedTiles.get(update.feedId);
          this.batchedTiles.set(update.feedId, {...prev, ...update.payload});
        }
        this.recomputeAndPublish();
      },
      now: this.now,
    });
    this.snapshot = this.buildSnapshot();
  }

  getSnapshot(): FireTvGalleryLiveSnapshot {
    return this.snapshot;
  }

  getFeed(feedId: string): FotosLiveFeed | undefined {
    return this.snapshot.feeds.find(feed => feed.feedId === feedId);
  }

  subscribe(listener: (snapshot: FireTvGalleryLiveSnapshot) => void): () => void {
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

  updateWebRtcFeeds(feeds: readonly FireTvLiveCastState[]): void {
    this.webRtcFeeds = [...feeds];
    this.recomputeAndPublish();
  }

  updateDirectFeeds(feeds: readonly FireTvLiveCastState[]): void {
    this.directFeeds = [...feeds];
    let structuralChange = false;
    const seen = new Set<string>();

    for (const feed of feeds) {
      const rawId = feed.feedId || feed.peerInstanceId || feed.sessionId;
      const feedId = `esp32:${rawId}`;
      seen.add(feedId);
      const prevPhase = this.directPhaseByFeedId.get(feedId);
      this.directPhaseByFeedId.set(feedId, feed.phase);

      if (prevPhase !== feed.phase) {
        structuralChange = true;
      } else if (feed.phase === 'live') {
        // Coalesce high-frequency frame/stats events through the slow restricted batch scheduler.
        this.scheduler.markDirty(feedId, {
          previewUri: feed.frameUri && !feed.frameUri.startsWith('native://') ? feed.frameUri : undefined,
          resolutionLabel: feed.resolution,
          fps: feed.fps,
        });
      }
    }

    for (const knownId of [...this.directPhaseByFeedId.keys()]) {
      if (!seen.has(knownId)) {
        this.directPhaseByFeedId.delete(knownId);
        this.batchedTiles.delete(knownId);
        structuralChange = true;
      }
    }

    if (structuralChange || feeds.length === 0) {
      this.recomputeAndPublish();
    }
  }

  updateVoiceStatus(voice: FireVoiceStatus | undefined): void {
    this.voiceStatus = voice;
    this.recomputeAndPublish();
  }

  ingestDiscoveredEsp32(endpoints: readonly DirectEsp32CameraEndpoint[]): void {
    for (const endpoint of endpoints) {
      if (!endpoint.deviceId || !endpoint.address) continue;
      this.discoveredEsp32.set(`esp32:${endpoint.deviceId}`, endpoint);
    }
    this.recomputeAndPublish();
  }

  getAudience(): FotosLiveAudienceFilter {
    return this.audience;
  }

  setAudience(filter: FotosLiveAudienceFilter): void {
    this.audience = normalizeLiveAudienceFilter(filter);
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

  ensureKnownPeer(peer: FotosLivePeerIdentity): void {
    const id = peer.personId.trim();
    if (!id) return;
    const existing = this.knownPeers.get(id);
    if (existing && (!peer.name || existing.name === peer.name)) return;
    this.knownPeers.set(id, {
      personId: id,
      ...(peer.name ? {name: peer.name} : existing?.name ? {name: existing.name} : {}),
      ...(peer.groupIds ? {groupIds: [...peer.groupIds]} : existing?.groupIds ? {groupIds: [...existing.groupIds]} : {}),
      isIom: peer.isIom === true || existing?.isIom === true,
    });
  }

  getPeerLiveDemand(supplierPersonId: string): FotosLiveStreamDemandPayload | null {
    return this.peerDemands.get(supplierPersonId.trim()) ?? null;
  }

  setPeerLiveSupply(peerPersonId: string, supply: FotosLiveStreamSupplyPayload | null): void {
    const id = peerPersonId.trim();
    if (!id) return;
    if (supply) {
      this.peerSupplies.set(id, supply);
    } else {
      this.peerSupplies.delete(id);
    }
    this.recomputeAndPublish();
  }

  setPeerLiveDemand(supplierPersonId: string, demand: FotosLiveStreamDemandPayload | null): void {
    const id = supplierPersonId.trim();
    if (!id) return;
    if (demand) {
      this.peerDemands.set(id, demand);
    } else {
      this.peerDemands.delete(id);
    }
    this.recomputeAndPublish();
  }

  /** True when Fire TV has an active `watch` demand matching `supplierPersonId` + `streamId`. */
  hasActiveWatchDemand(supplierPersonId: string, streamId?: string): boolean {
    const demand = this.peerDemands.get(supplierPersonId);
    if (!demand) return false;
    return demand.watches.some(
      watch =>
        watch.mode === 'watch'
        && (!streamId || streamId === 'live-cast' || sameLiveStreamId(watch.streamId, streamId)),
    );
  }

  async refreshAvailableSources(timeoutMs = 2000): Promise<void> {
    this.discovering = true;
    this.recomputeAndPublish();
    try {
      const [audioInputs, cameras] = await Promise.all([
        this.deps.listAudioInputDevices?.().catch(() => [] as NativeAudioInputDevice[]) ?? Promise.resolve([] as NativeAudioInputDevice[]),
        this.deps.discoverEsp32Cameras?.(timeoutMs).catch(() => [] as NativeEsp32CameraDiscovered[]) ?? Promise.resolve([] as NativeEsp32CameraDiscovered[]),
      ]);
      this.audioInputs = audioInputs;
      for (const cam of cameras) {
        if (!cam.deviceId || !cam.address) continue;
        this.discoveredEsp32.set(`esp32:${cam.deviceId}`, {
          deviceId: cam.deviceId,
          name: cam.name,
          address: cam.address,
          port: cam.port,
          online: true,
        });
      }
    } finally {
      this.discovering = false;
      this.recomputeAndPublish();
    }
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
    const clamped = clampLiveFeedConfig(
      {...this.getOrCreateConfig(feed), ...patch},
      feed.capabilities,
      this.deviceCapabilities,
    );
    this.configs.set(feedId, clamped);
    if (feed.sourceKind === 'lan-esp32-quicvc' && feed.section === 'now' && this.deps.configureDirectCamera) {
      const rawId = feedId.slice('esp32:'.length);
      void this.deps.configureDirectCamera(rawId, qualityPresetToEsp32Config(clamped.qualityPreset));
    }
    this.recomputeAndPublish();
    return clamped;
  }

  async activateFeed(feedId: string, configOverride?: Partial<FotosLiveFeedConfig>): Promise<void> {
    const feed = this.getFeed(feedId);
    if (!feed) {
      throw new Error(`Live stream not found: ${feedId}`);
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
      if (feedId.startsWith('supply:')) {
        const parsed = parseFotosLiveSupplyFeedId(feedId);
        if (!parsed) {
          throw new Error(`Invalid live supply feed ID: ${feedId}`);
        }
        const supply = this.peerSupplies.get(parsed.supplierPersonId);
        const item = supply?.feeds.find(candidate => candidate.streamId === parsed.streamId);
        // If the supplier advertised a direct LAN QuicVC camera with address, connect directly.
        if (item?.transports.includes('direct-quicvc') && item.lanAddress) {
          const endpoint: DirectEsp32CameraEndpoint = {
            deviceId: item.streamId.replace(/^esp32:/, ''),
            name: item.title,
            address: item.lanAddress,
            port: item.lanPort ?? 49497,
            sensor: item.sensor as DirectEsp32CameraEndpoint['sensor'],
            online: true,
          };
          this.discoveredEsp32.set(`esp32:${endpoint.deviceId}`, endpoint);
          await this.deps.connectDirectCamera(endpoint, {
            preferredDeviceId: endpoint.deviceId,
            targetWidth: 640,
            targetHeight: 480,
            preferredFps: 10,
            minFps: 2,
          });
          this.recomputeAndPublish();
          return;
        }
        const demandBounds = resolveLiveFeedDemand(
          {section: 'now', config: nextConfig, capabilities: feed.capabilities},
          {
            isFullscreen: true,
            isVisible: true,
            deviceTier: this.deviceCapabilities.tier,
          },
        );
        const currentDemand = this.peerDemands.get(parsed.supplierPersonId) ?? null;
        const nextDemand = applyLiveStreamWatchToggle(currentDemand, {
          supplierPersonId: parsed.supplierPersonId,
          streamId: parsed.streamId,
          mode: 'watch',
          audience: this.audience,
          targetWidth: Math.min(1280, demandBounds.targetWidth || 1280),
          targetHeight: Math.min(720, demandBounds.targetHeight || 720),
          preferredFps: Math.min(24, demandBounds.preferredFps || 15),
          audioEnabled: nextConfig.audioEnabled,
          now: this.now(),
        });
        this.peerDemands.set(parsed.supplierPersonId, nextDemand);
        // Move the watched supply into `Now` immediately before awaiting durable storage
        // so the TV fullscreen `Connecting…` viewer opens with zero latency and never races
        // with `FireTvApp`'s active-feed auto-close effect.
        this.recomputeAndPublish();
        await this.deps.setRemoteStreamWatch?.(parsed.supplierPersonId, parsed.streamId, 'watch', nextDemand);
        this.recomputeAndPublish();
        return;
      }
      if (feed.sourceKind === 'peer-webrtc') {
        const sessionId = feedId.slice('webrtc:'.length);
        await this.deps.acceptWebRtcOffer(sessionId);
        this.recomputeAndPublish();
        return;
      }
      if (feed.sourceKind === 'lan-esp32-quicvc') {
        const endpoint = this.discoveredEsp32.get(feedId);
        if (!endpoint) {
          throw new Error('LAN camera endpoint is no longer reachable.');
        }
        const demand = resolveLiveFeedDemand(
          {section: 'now', config: nextConfig, capabilities: feed.capabilities},
          {
            isFullscreen: this.focusedViewerFeedId === feedId,
            isVisible: true,
            deviceTier: this.deviceCapabilities.tier,
          },
        );
        await this.deps.connectDirectCamera(endpoint, {
          preferredDeviceId: endpoint.deviceId,
          targetWidth: demand.targetWidth || 640,
          targetHeight: demand.targetHeight || 480,
          preferredFps: demand.preferredFps || 8,
          minFps: demand.minFps || 2,
        });
        const manual = qualityPresetToEsp32Config(nextConfig.qualityPreset);
        if (manual && this.deps.configureDirectCamera) {
          await this.deps.configureDirectCamera(endpoint.deviceId, manual);
        }
        this.recomputeAndPublish();
        return;
      }
      if (feed.sourceKind === 'local-microphone') {
        if (!this.deps.openLocalMicrophone) {
          throw new Error('Local microphone capture is unavailable on this TV.');
        }
        await this.deps.openLocalMicrophone();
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
    this.batchedTiles.delete(feedId);

    if (feed) {
      const stopped = transitionLiveFeedOnStop(feed, this.now());
      if (stopped.phase === 'cached-ended') {
        this.cachedEndedFeeds.set(feedId, stopped);
      } else {
        this.cachedEndedFeeds.delete(feedId);
      }
    }

    if (feedId.startsWith('supply:')) {
      const parsed = parseFotosLiveSupplyFeedId(feedId);
      if (parsed) {
        await this.clearRemoteWatch(parsed.supplierPersonId, parsed.streamId);
        const matchingRtc = this.webRtcFeeds.find(
          rtc => rtc.peerPersonId === parsed.supplierPersonId && (!rtc.streamId || sameLiveStreamId(rtc.streamId, parsed.streamId)),
        );
        if (matchingRtc) {
          await this.deps.stopWebRtcSession(matchingRtc.sessionId);
        }
      }
    } else if (feedId.startsWith('webrtc:')) {
      const sessionId = feedId.slice('webrtc:'.length);
      const rtc = this.webRtcFeeds.find(candidate => candidate.sessionId === sessionId);
      if (rtc?.peerPersonId) {
        await this.clearRemoteWatch(rtc.peerPersonId, rtc.streamId);
      }
      await this.deps.stopWebRtcSession(sessionId);
    } else if (feedId.startsWith('esp32:')) {
      await this.deps.stopDirectFeed(feedId.slice('esp32:'.length));
    } else if (feedId.startsWith('local:mic:')) {
      await this.deps.closeLocalMicrophone?.();
    }
    this.recomputeAndPublish();
  }

  /** Clear active watch demand(s) for a supplier (called when Fire TV stops watching). */
  async clearRemoteWatch(supplierPersonId: string, streamId?: string): Promise<void> {
    const current = this.peerDemands.get(supplierPersonId);
    if (!current || current.watches.length === 0) return;
    const targetIds = streamId
      ? current.watches
          .filter(w => sameLiveStreamId(w.streamId, streamId))
          .map(w => w.streamId)
      : current.watches.filter(w => w.mode === 'watch').map(w => w.streamId);
    if (targetIds.length === 0) return;
    let next: FotosLiveStreamDemandPayload = current;
    for (const id of targetIds) {
      next = applyLiveStreamWatchToggle(next, {
        supplierPersonId,
        streamId: id,
        mode: 'clear',
        audience: this.audience,
        now: this.now(),
      });
    }
    this.peerDemands.set(supplierPersonId, next);
    await this.deps.setRemoteStreamWatch?.(supplierPersonId, targetIds[0] ?? '*', 'clear', next);
  }

  async clearAllRemoteWatches(): Promise<void> {
    for (const supplierPersonId of [...this.peerDemands.keys()]) {
      await this.clearRemoteWatch(supplierPersonId);
    }
    this.recomputeAndPublish();
  }

  discardCachedFeed(feedId: string): void {
    const retained = this.cachedEndedFeeds.get(feedId);
    if (retained) {
      transitionLiveFeedOnDiscardCache(retained, this.now());
      this.cachedEndedFeeds.delete(feedId);
      this.recomputeAndPublish();
    }
  }

  async dismissFeed(feedId: string): Promise<void> {
    if (feedId.startsWith('webrtc:')) {
      await this.deps.rejectWebRtcOffer(feedId.slice('webrtc:'.length));
    } else {
      this.dismissedIds.add(feedId);
    }
    this.recomputeAndPublish();
  }

  /** Map a gallery `feedId` to the backing `FireTvLiveCastState.sessionId` for `LiveCastView`. */
  resolveLiveCastSessionId(feedId: string): string | null {
    if (feedId.startsWith('webrtc:')) {
      return feedId.slice('webrtc:'.length);
    }
    if (feedId.startsWith('esp32:')) {
      const rawId = feedId.slice('esp32:'.length);
      const match = this.directFeeds.find(f => (f.feedId || f.peerInstanceId || f.sessionId) === rawId);
      return match?.sessionId ?? null;
    }
    return null;
  }

  dispose(): void {
    this.scheduler.dispose();
    this.listeners.clear();
  }

  private recomputeAndPublish(): void {
    this.snapshot = this.buildSnapshot();
    for (const listener of this.listeners) {
      listener(this.snapshot);
    }
  }

  private buildSnapshot(): FireTvGalleryLiveSnapshot {
    const feeds: FotosLiveFeed[] = [];
    const ts = this.now();

    // 1. Peer WebRTC streams (offered -> Available, connecting/live -> Now)
    const matchedSupplies = reconcileLiveStreamSupplyForViewer({
      audience: this.audience,
      peers: [...this.knownPeers.values()],
      suppliesByPeer: this.peerSupplies,
      demandsByPeer: this.peerDemands,
    });
    const matchedSupplyByKey = new Map(
      matchedSupplies.map(match => [`${match.supplierPersonId}:${match.item.streamId}`, match]),
    );
    const activeRtcSupplyKeys = new Set<string>();

    for (const rtc of this.webRtcFeeds) {
      const feedId = `webrtc:${rtc.sessionId}`;
      const supplyMatch = rtc.peerPersonId && rtc.streamId
        ? (matchedSupplyByKey.get(`${rtc.peerPersonId}:${rtc.streamId}`)
            ?? matchedSupplies.find(m => m.supplierPersonId === rtc.peerPersonId && sameLiveStreamId(m.item.streamId, rtc.streamId)))
        : rtc.peerPersonId
          ? matchedSupplies.find(m => m.supplierPersonId === rtc.peerPersonId && m.demandState === 'watching')
          : undefined;
      if (supplyMatch) {
        activeRtcSupplyKeys.add(`${supplyMatch.supplierPersonId}:${supplyMatch.item.streamId}`);
      }
      const dims = parseResolutionDimensions(rtc.resolution);
      const capabilities: FotosLiveSourceCapabilities = {
        mediaKinds: rtc.schema === 'media/av' ? 'av' : 'video',
        maxWidth: dims.width,
        maxHeight: dims.height,
        maxFps: rtc.fps,
        supportsSnapshotPreview: false,
        supportsQualityOverride: false,
        supportsAudioMute: rtc.schema === 'media/av',
      };
      const phase: FotosLiveFeedPhase = rtc.phase === 'offered'
        ? 'available'
        : rtc.phase === 'live'
          ? 'live'
          : rtc.phase === 'error'
            ? 'error'
            : 'connecting';
      feeds.push({
        feedId,
        streamId: rtc.streamId ?? `stream:${feedId}`,
        section: phase === 'available' || phase === 'error' ? 'available' : 'now',
        sourceKind: 'peer-webrtc',
        phase,
        title: supplyMatch ? supplyMatch.item.title : (rtc.peerName || 'Paired Fotos Device'),
        subtitle: phase === 'available'
          ? 'Incoming live cast · Select for info'
          : supplyMatch
            ? `${supplyMatch.deviceName} · Encrypted WebRTC`
            : 'Encrypted WebRTC stream',
        ownerPeerId: rtc.peerPersonId ?? rtc.peerInstanceId,
        ownerPeerName: supplyMatch?.supplierName ?? rtc.peerName,
        capabilities,
        config: this.getOrCreateConfig({feedId, capabilities}),
        rtcStreamUrl: rtc.streamUrl,
        resolutionLabel: rtc.resolution,
        fps: rtc.fps,
        ...(rtc.error ? {error: rtc.error} : {}),
        updatedAt: ts,
      });
    }

    // 1b. Matched remote peer supplies (filtered by viewer Demand audience: IoM or selected peers/groups)
    for (const match of matchedSupplies) {
      const key = `${match.supplierPersonId}:${match.item.streamId}`;
      if (activeRtcSupplyKeys.has(key)) continue;
      const isDirectEsp = match.item.sourceKind === 'lan-esp32-quicvc';
      if (isDirectEsp && this.discoveredEsp32.has(match.item.streamId)) {
        // Already discovered locally on LAN; avoid duplicate tile.
        continue;
      }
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
        sourceKind: isDirectEsp ? 'lan-esp32-quicvc' : 'peer-webrtc',
        phase: error ? 'error' : isWatching ? 'connecting' : 'available',
        title: match.item.title,
        subtitle: isWatching
          ? match.item.state !== 'live' && match.item.remoteWakePolicy === 'live-only'
            ? `Waiting for ${match.deviceName} to go live…`
            : match.item.state !== 'live' && match.item.remoteWakePolicy === 'prompt'
              ? `Waiting for ${match.deviceName} to approve…`
              : `${match.deviceName} · Connecting…`
          : match.item.state === 'live'
            ? `${match.deviceName} · LIVE NOW`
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

    // 2. Direct LAN ESP32 QuicVC cameras (active -> Now, idle discovered -> Available)
    const activeDirectById = new Map<string, FireTvLiveCastState>();
    for (const direct of this.directFeeds) {
      const rawId = direct.feedId || direct.peerInstanceId || direct.sessionId;
      activeDirectById.set(`esp32:${rawId}`, direct);
    }

    const allEsp32Ids = new Set<string>([
      ...this.discoveredEsp32.keys(),
      ...activeDirectById.keys(),
      ...[...this.cachedEndedFeeds.keys()].filter(id => id.startsWith('esp32:')),
    ]);

    for (const feedId of allEsp32Ids) {
      const endpoint = this.discoveredEsp32.get(feedId);
      const active = activeDirectById.get(feedId);
      const retained = this.cachedEndedFeeds.get(feedId);
      const capabilities = endpoint
        ? esp32EndpointCapabilities(endpoint)
        : {
            mediaKinds: 'video' as const,
            maxWidth: 1280,
            maxHeight: 720,
            maxFps: 14,
            supportsSnapshotPreview: true,
            supportsQualityOverride: true,
            supportsAudioMute: false,
          };
      const config = this.getOrCreateConfig({feedId, capabilities});

      if (active) {
        const batched = this.batchedTiles.get(feedId);
        const phase: FotosLiveFeedPhase = active.phase === 'live'
          ? 'live'
          : active.phase === 'error'
            ? 'error'
            : 'connecting';
        feeds.push({
          feedId,
          streamId: `stream:${feedId}`,
          section: phase === 'error' ? 'available' : 'now',
          sourceKind: 'lan-esp32-quicvc',
          phase,
          title: active.peerName || endpoint?.name || feedId.slice('esp32:'.length),
          subtitle: endpoint?.address ? `Direct LAN · ${endpoint.address}` : 'Direct LAN QuicVC',
          capabilities,
          config,
          nativeSurfaceId: active.feedId || feedId.slice('esp32:'.length),
          previewUri: batched?.previewUri ?? (active.frameUri && !active.frameUri.startsWith('native://') ? active.frameUri : undefined),
          resolutionLabel: batched?.resolutionLabel ?? active.resolution,
          fps: batched?.fps ?? active.fps,
          ...(active.error ? {error: active.error} : {}),
          updatedAt: ts,
        });
      } else if (retained) {
        feeds.push(retained);
      } else if (endpoint) {
        const error = this.feedErrors.get(feedId);
        feeds.push({
          feedId,
          streamId: `stream:${feedId}`,
          section: 'available',
          sourceKind: 'lan-esp32-quicvc',
          phase: error ? 'error' : 'available',
          title: endpoint.name || `ESP32 ${endpoint.deviceId.slice(0, 6)}`,
          subtitle: `Direct LAN · ${endpoint.address}`,
          capabilities,
          config,
          dismissed: this.dismissedIds.has(feedId),
          ...(error ? {error} : {}),
          updatedAt: ts,
        });
      }
    }

    // 3. Local TV microphones (USB microphones or Fire TV remote mic)
    const micCapabilities: FotosLiveSourceCapabilities = {
      mediaKinds: 'audio',
      supportsSnapshotPreview: false,
      supportsQualityOverride: false,
      supportsAudioMute: true,
    };
    // Fire OS reports multiple internal virtual audio input IDs with the same model name
    // (e.g. "AFTKM"). Expose each attached USB microphone individually and collapse
    // built-in Fire TV inputs into one clean TV Remote Microphone source.
    const usbMics = this.audioInputs.filter(device => device.isUsb);
    const micList: Array<{feedId: string; title: string; subtitle: string}> = usbMics.length > 0
      ? usbMics.map(device => ({
          feedId: `local:mic:${device.id}`,
          title: device.name || 'USB Microphone',
          subtitle: 'USB audio input',
        }))
      : [
          {
            feedId: 'local:mic:remote',
            title: 'TV Remote Microphone',
            subtitle: 'Fire TV audio input',
          },
        ];

    const voiceActive = Boolean(this.voiceStatus?.open);
    micList.forEach((mic, index) => {
      const isThisActive = voiceActive && index === 0;
      const config = this.getOrCreateConfig({feedId: mic.feedId, capabilities: micCapabilities});
      const error = this.feedErrors.get(mic.feedId);
      feeds.push({
        feedId: mic.feedId,
        streamId: `stream:${mic.feedId}`,
        section: isThisActive ? 'now' : 'available',
        sourceKind: 'local-microphone',
        phase: isThisActive ? 'live' : error ? 'error' : 'available',
        title: mic.title,
        subtitle: isThisActive
          ? (this.voiceStatus?.state === 'speaking' ? 'Streaming voice…' : 'Armed · Local microphone')
          : mic.subtitle,
        capabilities: micCapabilities,
        config,
        audioLevel: isThisActive && this.voiceStatus ? Math.min(1, this.voiceStatus.rms / 8000) : undefined,
        dismissed: this.dismissedIds.has(mic.feedId),
        ...(error ? {error} : {}),
        updatedAt: ts,
      });
    });

    const sections = partitionGalleryLiveFeeds(feeds);
    return {
      feeds,
      now: sections.now,
      available: sections.available,
      incomingOffers: sections.incomingOffers,
      deviceCapabilities: this.deviceCapabilities,
      audience: this.audience,
      discovering: this.discovering,
    };
  }
}
