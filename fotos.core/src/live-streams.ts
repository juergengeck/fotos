/**
 * Unified Gallery live-stream projection model for Fotos (`Now` & `Available`).
 *
 * Normalizes all live media sources — local cameras and microphones, direct LAN
 * ESP32 QuicVC cameras, and shared/offered peer WebRTC streams — under one
 * stream-identity model decoupled from immutable content-addressed `FotosEntry`
 * records until the user explicitly ingests a still, trimmed clip, or whole
 * cached session.
 */

import {
    computeEffectiveStagingCacheBudget,
    type LiveCacheMode,
    type LiveIngestSelection,
    type LiveStagingCacheBudget,
    type LiveStagingCacheIndex,
    type LiveStagingMediaKind,
    type LiveStagingSegmentMeta,
} from '@refinio/media.core';
import type {
    FotosLiveFeedVisibility,
    FotosLiveRemoteWakePolicy,
} from './live-stream-sync-contract.js';

export type {
    LiveCacheMode,
    LiveIngestSelection,
    LiveStagingCacheBudget,
    LiveStagingCacheIndex,
    LiveStagingMediaKind,
    LiveStagingSegmentMeta,
};

export type FotosLiveSection = 'now' | 'available';

export type FotosLiveSourceKind =
    | 'local-camera'
    | 'local-microphone'
    | 'lan-esp32-quicvc'
    | 'peer-webrtc'
    | 'remote-relay';

export type FotosLiveFeedPhase =
    | 'available'
    | 'connecting'
    | 'live'
    | 'reconnecting'
    | 'cached-ended'
    | 'error';

export type FotosLiveMediaKinds = 'video' | 'audio' | 'av';

export type FotosLiveQualityPreset = 'auto' | 'fhd' | 'hd' | 'vga' | 'qvga';

export type FotosLivePersistMode = 'manual' | 'sampled' | 'record';

export type FotosLiveDeviceTier = 'capable' | 'balanced' | 'restricted';

export interface FotosLiveSourceCapabilities {
    mediaKinds: FotosLiveMediaKinds;
    maxWidth?: number;
    maxHeight?: number;
    maxFps?: number;
    supportsSnapshotPreview: boolean;
    supportsQualityOverride: boolean;
    supportsAudioMute: boolean;
    supportsCameraFlip?: boolean;
    sensor?: string;
    rssiDbm?: number;
}

export interface FotosLiveDeviceCapabilities {
    tier: FotosLiveDeviceTier;
    /** Target batched tile refresh interval in ms for grid tiles. */
    tileBatchIntervalMs: number;
    /** Max live tiles refreshed per batch tick (round-robin across visible tiles). */
    maxTilesPerBatchTick: number;
    /** Max concurrent hardware decoders allowed outside the opened fullscreen viewer. */
    maxBackgroundDecoders: number;
    /** Whether local staging cache is permitted given current device/storage budget. */
    allowsLocalCache: boolean;
    /** Upper byte cap for local staging caches on this device. */
    maxCacheBytes: number;
    /** Whether this device can persist ingested media locally into ONE storage. */
    allowsLocalPersistence: boolean;
    /** Optional paired always-on peer (e.g. fotos.headless) that can host caching/persistence. */
    remoteRecorderPeerId?: string;
}

export interface FotosLiveFeedConfig {
    qualityPreset: FotosLiveQualityPreset;
    audioEnabled: boolean;
    cacheMode: LiveCacheMode;
    cacheMaxDurationMs?: number;
    cacheMaxBytes?: number;
    persistMode: FotosLivePersistMode;
    sampleEveryMs?: number;
    /** Supply visibility scope (`local-only`, `iom`, or `selected` people/groups). */
    visibility?: FotosLiveFeedVisibility;
    /** Policy for fulfilling remote watch demands when the source is idle. */
    remoteWakePolicy?: FotosLiveRemoteWakePolicy;
    /** @deprecated Legacy imperative push target; superseded by supply `visibility`. */
    shareToPeerPersonId?: string;
}

export interface FotosLiveFeed {
    /** Stable feed key across Available <-> Now transitions. */
    feedId: string;
    /** Origin stream identifier propagated to ingested `FotosEntry.streamId`. */
    streamId: string;
    section: FotosLiveSection;
    sourceKind: FotosLiveSourceKind;
    phase: FotosLiveFeedPhase;
    title: string;
    subtitle?: string;
    ownerPeerId?: string;
    ownerPeerName?: string;
    capabilities: FotosLiveSourceCapabilities;
    config: FotosLiveFeedConfig;
    /** Latest-only preview/tile frame URI (never retained history in Available). */
    previewUri?: string;
    /** Native view/surface identifier when rendered via platform video surface. */
    nativeSurfaceId?: string;
    /** Active WebRTC stream URL when accepted and connected. */
    rtcStreamUrl?: string;
    /** Normalized current audio level in [0, 1] for audio/AV feeds. */
    audioLevel?: number;
    resolutionLabel?: string;
    fps?: number;
    cache?: LiveStagingCacheIndex;
    dismissed?: boolean;
    error?: string;
    updatedAt: number;
}

export interface FotosLiveGallerySections {
    /** Active feeds and stopped feeds retaining an un-ingested staging cache. */
    now: FotosLiveFeed[];
    /** Inactive / unaccepted sources ready for info-first inspection. */
    available: FotosLiveFeed[];
    /** Subset of `available` representing live incoming peer offers needing attention. */
    incomingOffers: FotosLiveFeed[];
}

export interface FotosLiveDemandProfile {
    mode: 'paused' | 'preview' | 'grid' | 'fullscreen' | 'cache-ingest';
    targetWidth: number;
    targetHeight: number;
    preferredFps: number;
    minFps: number;
}

const MIB = 1024 * 1024;

const DEFAULT_TIER_CAPABILITIES: Record<FotosLiveDeviceTier, FotosLiveDeviceCapabilities> = {
    capable: {
        tier: 'capable',
        tileBatchIntervalMs: 66,
        maxTilesPerBatchTick: 8,
        maxBackgroundDecoders: 4,
        allowsLocalCache: true,
        maxCacheBytes: 512 * MIB,
        allowsLocalPersistence: true,
    },
    balanced: {
        tier: 'balanced',
        tileBatchIntervalMs: 250,
        maxTilesPerBatchTick: 4,
        maxBackgroundDecoders: 2,
        allowsLocalCache: true,
        maxCacheBytes: 256 * MIB,
        allowsLocalPersistence: true,
    },
    restricted: {
        tier: 'restricted',
        tileBatchIntervalMs: 1000,
        maxTilesPerBatchTick: 2,
        maxBackgroundDecoders: 1,
        allowsLocalCache: false,
        maxCacheBytes: 64 * MIB,
        allowsLocalPersistence: false,
    },
};

export interface CreateLiveDeviceCapabilitiesOptions {
    freeDiskBytes?: number;
    reserveFreeBytes?: number;
    maxCacheBytes?: number;
    allowsLocalCache?: boolean;
    allowsLocalPersistence?: boolean;
    remoteRecorderPeerId?: string;
    tileBatchIntervalMs?: number;
    maxTilesPerBatchTick?: number;
    maxBackgroundDecoders?: number;
}

/**
 * Derive runtime capability limits for Gallery live streams, clamping local
 * cache capacity against available disk headroom so constrained devices (such
 * as Fire TV Stick) never breach their flash reserve.
 */
export function createLiveDeviceCapabilities(
    tier: FotosLiveDeviceTier,
    options: CreateLiveDeviceCapabilitiesOptions = {},
): FotosLiveDeviceCapabilities {
    const base = DEFAULT_TIER_CAPABILITIES[tier];
    const requestedMax = options.maxCacheBytes ?? base.maxCacheBytes;
    const reserveFreeBytes = options.reserveFreeBytes ?? (tier === 'restricted' ? 512 * MIB : 256 * MIB);
    const effectiveMaxCacheBytes = computeEffectiveStagingCacheBudget(
        {maxBytes: requestedMax, reserveFreeBytes},
        options.freeDiskBytes,
    );
    const requestedAllowsCache = options.allowsLocalCache ?? base.allowsLocalCache;
    const allowsLocalCache = requestedAllowsCache && effectiveMaxCacheBytes > 0;

    return {
        tier,
        tileBatchIntervalMs: Math.max(16, Math.floor(options.tileBatchIntervalMs ?? base.tileBatchIntervalMs)),
        maxTilesPerBatchTick: Math.max(1, Math.floor(options.maxTilesPerBatchTick ?? base.maxTilesPerBatchTick)),
        maxBackgroundDecoders: Math.max(0, Math.floor(options.maxBackgroundDecoders ?? base.maxBackgroundDecoders)),
        allowsLocalCache,
        maxCacheBytes: allowsLocalCache ? effectiveMaxCacheBytes : 0,
        allowsLocalPersistence: options.allowsLocalPersistence ?? base.allowsLocalPersistence,
        ...(options.remoteRecorderPeerId ? {remoteRecorderPeerId: options.remoteRecorderPeerId} : {}),
    };
}

/** Build safe default feed config for the Stream Info & Config sheet. */
export function createDefaultLiveFeedConfig(
    sourceCaps: FotosLiveSourceCapabilities,
    deviceCaps: FotosLiveDeviceCapabilities,
): FotosLiveFeedConfig {
    const audioEnabled = sourceCaps.mediaKinds !== 'video';
    const canRingCache = deviceCaps.allowsLocalCache && deviceCaps.maxCacheBytes > 0;
    return {
        qualityPreset: 'auto',
        audioEnabled,
        cacheMode: canRingCache ? 'ring' : 'off',
        ...(canRingCache ? {cacheMaxDurationMs: 5 * 60 * 1000, cacheMaxBytes: Math.min(deviceCaps.maxCacheBytes, 128 * MIB)} : {}),
        persistMode: 'manual',
        visibility: {mode: 'iom'},
        remoteWakePolicy: 'live-only',
    };
}

/** Clamp a user-supplied feed config to both source and local device capabilities. */
export function clampLiveFeedConfig(
    config: FotosLiveFeedConfig,
    sourceCaps: FotosLiveSourceCapabilities,
    deviceCaps: FotosLiveDeviceCapabilities,
): FotosLiveFeedConfig {
    const qualityPreset: FotosLiveQualityPreset = sourceCaps.supportsQualityOverride ? config.qualityPreset : 'auto';
    const audioEnabled = sourceCaps.mediaKinds === 'video' ? false : Boolean(config.audioEnabled);

    const canCache = deviceCaps.allowsLocalCache && deviceCaps.maxCacheBytes > 0;
    const cacheMode: LiveCacheMode = canCache ? config.cacheMode : 'off';
    const cacheMaxBytes = cacheMode !== 'off'
        ? Math.max(1, Math.min(deviceCaps.maxCacheBytes, Math.floor(config.cacheMaxBytes ?? deviceCaps.maxCacheBytes)))
        : undefined;
    const cacheMaxDurationMs = cacheMode === 'ring' && config.cacheMaxDurationMs && config.cacheMaxDurationMs > 0
        ? Math.floor(config.cacheMaxDurationMs)
        : undefined;

    const persistMode: FotosLivePersistMode = deviceCaps.allowsLocalPersistence || deviceCaps.remoteRecorderPeerId
        ? config.persistMode
        : 'manual';
    const sampleEveryMs = persistMode === 'sampled'
        ? Math.max(1000, Math.floor(config.sampleEveryMs ?? 30_000))
        : undefined;

    return {
        qualityPreset,
        audioEnabled,
        cacheMode,
        ...(cacheMaxDurationMs !== undefined ? {cacheMaxDurationMs} : {}),
        ...(cacheMaxBytes !== undefined ? {cacheMaxBytes} : {}),
        persistMode,
        ...(sampleEveryMs !== undefined ? {sampleEveryMs} : {}),
        ...(config.visibility ? {visibility: config.visibility} : {}),
        ...(config.remoteWakePolicy ? {remoteWakePolicy: config.remoteWakePolicy} : {}),
        ...(config.shareToPeerPersonId ? {shareToPeerPersonId: config.shareToPeerPersonId} : {}),
    };
}

/** Determine whether a feed holds non-empty un-ingested staging cache bytes. */
export function hasRetainedLiveCache(feed: Pick<FotosLiveFeed, 'cache'>): boolean {
    return Boolean(feed.cache && feed.cache.segments.length > 0 && feed.cache.totalBytes > 0);
}

/** Derive canonical Gallery section (`now` vs `available`) from feed phase and cache state. */
export function deriveLiveFeedSection(feed: Pick<FotosLiveFeed, 'phase' | 'cache'>): FotosLiveSection {
    if (
        feed.phase === 'live'
        || feed.phase === 'connecting'
        || feed.phase === 'reconnecting'
        || feed.phase === 'cached-ended'
    ) {
        return 'now';
    }
    if (feed.phase === 'error' && hasRetainedLiveCache(feed)) {
        return 'now';
    }
    return 'available';
}

/**
 * Enforce consent and hardware privacy boundaries for `Available` current-state
 * previews:
 * - Never triggers WebRTC media transport before acceptance (`admission: 'consent'`).
 * - Never activates local camera/microphone hardware unless explicitly permitted
 *   and opted into preview.
 * - Allows low-cost latest-only snapshot preview for visible LAN cameras that
 *   advertise `supportsSnapshotPreview`.
 */
export function canPreviewFeedInAvailable(
    feed: Pick<FotosLiveFeed, 'section' | 'sourceKind' | 'capabilities' | 'previewUri'>,
    options: {
        isVisible: boolean;
        localPermissionGranted?: boolean;
        allowLocalPreview?: boolean;
    },
): boolean {
    if (!options.isVisible || feed.section !== 'available') {
        return false;
    }
    if (feed.sourceKind === 'peer-webrtc') {
        // Only display a sender-provided poster URI; never open WebRTC media tracks pre-consent.
        return Boolean(feed.previewUri);
    }
    if (feed.sourceKind === 'local-camera' || feed.sourceKind === 'local-microphone') {
        return Boolean(
            options.localPermissionGranted
            && options.allowLocalPreview
            && feed.capabilities.supportsSnapshotPreview,
        );
    }
    return feed.capabilities.supportsSnapshotPreview;
}

const NOW_PHASE_PRIORITY: Record<FotosLiveFeedPhase, number> = {
    live: 0,
    connecting: 1,
    reconnecting: 2,
    'cached-ended': 3,
    error: 4,
    available: 5,
};

const AVAILABLE_SOURCE_PRIORITY: Record<FotosLiveSourceKind, number> = {
    'peer-webrtc': 0,
    'remote-relay': 1,
    'lan-esp32-quicvc': 2,
    'local-camera': 3,
    'local-microphone': 4,
};

/**
 * Partition live feeds into `Now` and `Available` sections pinned above `Today`,
 * omitting dismissed `Available` sources and flagging live incoming peer offers.
 */
export function partitionGalleryLiveFeeds(feeds: readonly FotosLiveFeed[]): FotosLiveGallerySections {
    const now: FotosLiveFeed[] = [];
    const available: FotosLiveFeed[] = [];

    for (const feed of feeds) {
        const section = deriveLiveFeedSection(feed);
        const normalized = feed.section === section ? feed : {...feed, section};
        if (section === 'now') {
            now.push(normalized);
        } else if (!normalized.dismissed) {
            available.push(normalized);
        }
    }

    now.sort((a, b) =>
        NOW_PHASE_PRIORITY[a.phase] - NOW_PHASE_PRIORITY[b.phase]
        || a.title.localeCompare(b.title)
        || a.feedId.localeCompare(b.feedId),
    );
    available.sort((a, b) =>
        AVAILABLE_SOURCE_PRIORITY[a.sourceKind] - AVAILABLE_SOURCE_PRIORITY[b.sourceKind]
        || a.title.localeCompare(b.title)
        || a.feedId.localeCompare(b.feedId),
    );

    const incomingOffers = available.filter(feed => feed.sourceKind === 'peer-webrtc');
    return {now, available, incomingOffers};
}

/**
 * Transition an active `Now` feed when stopped or disconnected.
 * If an un-ingested staging cache exists, retain the feed in `Now` as
 * `cached-ended` so the user can ingest whole or parts later.
 */
export function transitionLiveFeedOnStop(feed: FotosLiveFeed, nowMs = Date.now()): FotosLiveFeed {
    if (hasRetainedLiveCache(feed)) {
        return {
            ...feed,
            section: 'now',
            phase: 'cached-ended',
            rtcStreamUrl: undefined,
            nativeSurfaceId: undefined,
            audioLevel: undefined,
            cache: feed.cache ? {...feed.cache, active: false} : undefined,
            updatedAt: nowMs,
        };
    }
    return {
        ...feed,
        section: 'available',
        phase: 'available',
        rtcStreamUrl: undefined,
        nativeSurfaceId: undefined,
        audioLevel: undefined,
        error: undefined,
        updatedAt: nowMs,
    };
}

/** Clear an un-ingested staging cache; demote `cached-ended` feeds back to `Available`. */
export function transitionLiveFeedOnDiscardCache(feed: FotosLiveFeed, nowMs = Date.now()): FotosLiveFeed {
    const nextPhase: FotosLiveFeedPhase = feed.phase === 'cached-ended' ? 'available' : feed.phase;
    const nextSection: FotosLiveSection = nextPhase === 'available' ? 'available' : deriveLiveFeedSection({phase: nextPhase});
    return {
        ...feed,
        section: nextSection,
        phase: nextPhase,
        cache: undefined,
        updatedAt: nowMs,
    };
}

const PRESET_DIMENSIONS: Record<Exclude<FotosLiveQualityPreset, 'auto'>, {width: number; height: number; fps: number}> = {
    fhd: {width: 1920, height: 1080, fps: 30},
    hd: {width: 1280, height: 720, fps: 15},
    vga: {width: 640, height: 480, fps: 15},
    qvga: {width: 320, height: 240, fps: 12},
};

/**
 * Compute transport/capture demand for a feed based on view state, cache
 * configuration, and device tier:
 * - `Available`: low-res latest-only preview while visible; paused off-screen.
 * - `Now` with caching enabled: capture at ingest quality even while displayed
 *   as a grid tile (grid renderer still throttles display via batched scheduler).
 * - `Now` with caching off: full quality in fullscreen, down-negotiated in grid,
 *   paused when neither visible nor fullscreen.
 */
export function resolveLiveFeedDemand(
    feed: Pick<FotosLiveFeed, 'section' | 'config' | 'capabilities'>,
    context: {
        isFullscreen: boolean;
        isVisible: boolean;
        deviceTier: FotosLiveDeviceTier;
    },
): FotosLiveDemandProfile {
    if (feed.section === 'available') {
        if (!context.isVisible) {
            return {mode: 'paused', targetWidth: 0, targetHeight: 0, preferredFps: 0, minFps: 0};
        }
        return {
            mode: 'preview',
            targetWidth: context.deviceTier === 'restricted' ? 160 : 320,
            targetHeight: context.deviceTier === 'restricted' ? 120 : 240,
            preferredFps: context.deviceTier === 'restricted' ? 1 : 2,
            minFps: 1,
        };
    }

    const preset = feed.config.qualityPreset;
    const explicit = preset !== 'auto' ? PRESET_DIMENSIONS[preset] : undefined;
    const caching = feed.config.cacheMode !== 'off';

    if (caching && !context.isFullscreen) {
        return {
            mode: 'cache-ingest',
            targetWidth: explicit?.width ?? Math.min(feed.capabilities.maxWidth ?? 1280, 1920),
            targetHeight: explicit?.height ?? Math.min(feed.capabilities.maxHeight ?? 720, 1080),
            preferredFps: explicit?.fps ?? Math.min(feed.capabilities.maxFps ?? 15, 30),
            minFps: 5,
        };
    }

    if (context.isFullscreen) {
        return {
            mode: 'fullscreen',
            targetWidth: explicit?.width ?? Math.min(feed.capabilities.maxWidth ?? 1920, 1920),
            targetHeight: explicit?.height ?? Math.min(feed.capabilities.maxHeight ?? 1080, 1080),
            preferredFps: explicit?.fps ?? Math.min(feed.capabilities.maxFps ?? 30, 30),
            minFps: 5,
        };
    }

    if (!context.isVisible) {
        return {mode: 'paused', targetWidth: 0, targetHeight: 0, preferredFps: 0, minFps: 0};
    }

    if (context.deviceTier === 'restricted') {
        return {
            mode: 'grid',
            targetWidth: explicit ? Math.min(explicit.width, 640) : 320,
            targetHeight: explicit ? Math.min(explicit.height, 480) : 240,
            preferredFps: 2,
            minFps: 1,
        };
    }

    if (context.deviceTier === 'balanced') {
        return {
            mode: 'grid',
            targetWidth: explicit ? Math.min(explicit.width, 640) : 640,
            targetHeight: explicit ? Math.min(explicit.height, 480) : 480,
            preferredFps: 8,
            minFps: 2,
        };
    }

    return {
        mode: 'grid',
        targetWidth: explicit?.width ?? 640,
        targetHeight: explicit?.height ?? 480,
        preferredFps: explicit?.fps ?? 15,
        minFps: 5,
    };
}
