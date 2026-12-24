import {describe, expect, it} from 'vitest';
import {buildLiveStagingCacheIndex} from '@refinio/media.core';
import {
    canPreviewFeedInAvailable,
    clampLiveFeedConfig,
    createDefaultLiveFeedConfig,
    createLiveDeviceCapabilities,
    deriveLiveFeedSection,
    partitionGalleryLiveFeeds,
    resolveLiveFeedDemand,
    transitionLiveFeedOnDiscardCache,
    transitionLiveFeedOnStop,
    type FotosLiveFeed,
    type FotosLiveSourceCapabilities,
} from './live-streams.js';

const MIB = 1024 * 1024;

function makeFeed(overrides: Partial<FotosLiveFeed> = {}): FotosLiveFeed {
    const capabilities: FotosLiveSourceCapabilities = {
        mediaKinds: 'video',
        maxWidth: 1280,
        maxHeight: 720,
        maxFps: 15,
        supportsSnapshotPreview: true,
        supportsQualityOverride: true,
        supportsAudioMute: false,
        sensor: 'OV5640',
        ...overrides.capabilities,
    };
    const deviceCaps = createLiveDeviceCapabilities('balanced');
    return {
        feedId: 'esp32:cam-1',
        streamId: 'stream:esp32:cam-1',
        section: 'available',
        sourceKind: 'lan-esp32-quicvc',
        phase: 'available',
        title: 'Garden Camera',
        capabilities,
        config: createDefaultLiveFeedConfig(capabilities, deviceCaps),
        updatedAt: 1_000,
        ...overrides,
    };
}

describe('live-streams projection model', () => {
    it('clamps device cache capability fail-closed against free disk headroom', () => {
        const constrained = createLiveDeviceCapabilities('restricted', {
            allowsLocalCache: true,
            freeDiskBytes: 500 * MIB,
            reserveFreeBytes: 512 * MIB,
        });
        expect(constrained.allowsLocalCache).toBe(false);
        expect(constrained.maxCacheBytes).toBe(0);
        expect(constrained.tileBatchIntervalMs).toBe(1000);
        expect(constrained.maxTilesPerBatchTick).toBe(2);

        const withHeadroom = createLiveDeviceCapabilities('restricted', {
            allowsLocalCache: true,
            freeDiskBytes: 560 * MIB,
            reserveFreeBytes: 512 * MIB,
            maxCacheBytes: 64 * MIB,
        });
        expect(withHeadroom.allowsLocalCache).toBe(true);
        expect(withHeadroom.maxCacheBytes).toBe(48 * MIB);
    });

    it('clamps feed config against both source and local device capabilities', () => {
        const videoOnlySource: FotosLiveSourceCapabilities = {
            mediaKinds: 'video',
            supportsSnapshotPreview: true,
            supportsQualityOverride: false,
            supportsAudioMute: false,
        };
        const fireTvCaps = createLiveDeviceCapabilities('restricted');
        const clamped = clampLiveFeedConfig(
            {
                qualityPreset: 'fhd',
                audioEnabled: true,
                cacheMode: 'ring',
                cacheMaxDurationMs: 120_000,
                cacheMaxBytes: 100 * MIB,
                persistMode: 'record',
            },
            videoOnlySource,
            fireTvCaps,
        );
        expect(clamped.qualityPreset).toBe('auto');
        expect(clamped.audioEnabled).toBe(false);
        expect(clamped.cacheMode).toBe('off');
        expect(clamped.cacheMaxBytes).toBeUndefined();
        expect(clamped.persistMode).toBe('manual');
    });

    it('enforces consent and privacy boundaries for Available current-state previews', () => {
        const peerOffer = makeFeed({
            feedId: 'webrtc:peer-1:live-cast',
            sourceKind: 'peer-webrtc',
            capabilities: {
                mediaKinds: 'av',
                supportsSnapshotPreview: true,
                supportsQualityOverride: false,
                supportsAudioMute: true,
            },
        });
        // Without a sender-provided poster URI, never open WebRTC media tracks pre-consent.
        expect(canPreviewFeedInAvailable(peerOffer, {isVisible: true})).toBe(false);
        expect(
            canPreviewFeedInAvailable({...peerOffer, previewUri: 'data:image/jpeg;base64,abc'}, {isVisible: true}),
        ).toBe(true);

        // Local camera & microphone never activate preview until permitted AND explicitly opted in.
        const localCam = makeFeed({
            feedId: 'local:cam:back',
            sourceKind: 'local-camera',
            title: 'Back Camera',
        });
        expect(canPreviewFeedInAvailable(localCam, {isVisible: true})).toBe(false);
        expect(canPreviewFeedInAvailable(localCam, {isVisible: true, localPermissionGranted: true})).toBe(false);
        expect(
            canPreviewFeedInAvailable(localCam, {
                isVisible: true,
                localPermissionGranted: true,
                allowLocalPreview: true,
            }),
        ).toBe(true);

        // LAN ESP32 snapshot preview is gated by viewport visibility.
        const lanCam = makeFeed();
        expect(canPreviewFeedInAvailable(lanCam, {isVisible: true})).toBe(true);
        expect(canPreviewFeedInAvailable(lanCam, {isVisible: false})).toBe(false);
    });

    it('partitions feeds into Now and Available, prioritizing peer offers and hiding dismissed sources', () => {
        const localMic = makeFeed({
            feedId: 'local:mic:default',
            sourceKind: 'local-microphone',
            title: 'iPhone Microphone',
            capabilities: {
                mediaKinds: 'audio',
                supportsSnapshotPreview: false,
                supportsQualityOverride: false,
                supportsAudioMute: true,
            },
        });
        const localCam = makeFeed({
            feedId: 'local:cam:back',
            sourceKind: 'local-camera',
            title: 'Back Camera',
        });
        const lanCam = makeFeed({
            feedId: 'esp32:porch',
            sourceKind: 'lan-esp32-quicvc',
            title: 'Porch ESP32',
        });
        const peerOffer = makeFeed({
            feedId: 'webrtc:alice:cast',
            sourceKind: 'peer-webrtc',
            title: 'Alice iPhone',
        });
        const dismissedLan = makeFeed({
            feedId: 'esp32:ignored',
            sourceKind: 'lan-esp32-quicvc',
            title: 'Ignored Cam',
            dismissed: true,
        });
        const activeFeed = makeFeed({
            feedId: 'esp32:living',
            phase: 'live',
            section: 'now',
            title: 'Living Room',
        });
        const cachedEndedFeed = makeFeed({
            feedId: 'local:cam:front',
            sourceKind: 'local-camera',
            phase: 'cached-ended',
            section: 'now',
            title: 'Front Camera',
            cache: buildLiveStagingCacheIndex({
                feedId: 'local:cam:front',
                streamId: 'stream:local:cam:front',
                mode: 'session',
                active: false,
                budgetBytes: 10 * MIB,
                segments: [{segmentId: 's1', startMs: 0, endMs: 5000, byteSize: 50_000, mediaKind: 'av'}],
            }),
        });

        const sections = partitionGalleryLiveFeeds([
            localMic,
            localCam,
            lanCam,
            peerOffer,
            dismissedLan,
            cachedEndedFeed,
            activeFeed,
        ]);

        expect(sections.now.map(f => f.feedId)).toEqual(['esp32:living', 'local:cam:front']);
        expect(sections.available.map(f => f.feedId)).toEqual([
            'webrtc:alice:cast',
            'esp32:porch',
            'local:cam:back',
            'local:mic:default',
        ]);
        expect(sections.incomingOffers.map(f => f.feedId)).toEqual(['webrtc:alice:cast']);
    });

    it('retains cached feeds as cached-ended in Now on stop until cache is discarded', () => {
        const cachedFeed = makeFeed({
            phase: 'live',
            section: 'now',
            rtcStreamUrl: 'webrtc://live',
            cache: buildLiveStagingCacheIndex({
                feedId: 'esp32:cam-1',
                streamId: 'stream:esp32:cam-1',
                mode: 'ring',
                active: true,
                budgetBytes: 5 * MIB,
                segments: [{segmentId: 's1', startMs: 1000, endMs: 6000, byteSize: 20_000, mediaKind: 'mjpeg'}],
            }),
        });

        const stopped = transitionLiveFeedOnStop(cachedFeed, 7000);
        expect(stopped.phase).toBe('cached-ended');
        expect(stopped.section).toBe('now');
        expect(deriveLiveFeedSection(stopped)).toBe('now');
        expect(stopped.cache?.active).toBe(false);
        expect(stopped.rtcStreamUrl).toBeUndefined();

        const discarded = transitionLiveFeedOnDiscardCache(stopped, 8000);
        expect(discarded.phase).toBe('available');
        expect(discarded.section).toBe('available');
        expect(discarded.cache).toBeUndefined();

        const uncachedStopped = transitionLiveFeedOnStop(
            makeFeed({phase: 'live', section: 'now', cache: undefined}),
            9000,
        );
        expect(uncachedStopped.phase).toBe('available');
        expect(uncachedStopped.section).toBe('available');
    });

    it('captures at ingest quality when caching is on, and down-negotiates grid when caching is off', () => {
        const cachedNow = makeFeed({
            section: 'now',
            phase: 'live',
            config: {
                qualityPreset: 'hd',
                audioEnabled: false,
                cacheMode: 'ring',
                persistMode: 'manual',
            },
        });
        const cachedGridDemand = resolveLiveFeedDemand(cachedNow, {
            isFullscreen: false,
            isVisible: true,
            deviceTier: 'restricted',
        });
        expect(cachedGridDemand.mode).toBe('cache-ingest');
        expect(cachedGridDemand.targetWidth).toBe(1280);
        expect(cachedGridDemand.targetHeight).toBe(720);

        const uncachedNow = makeFeed({
            section: 'now',
            phase: 'live',
            config: {
                qualityPreset: 'auto',
                audioEnabled: false,
                cacheMode: 'off',
                persistMode: 'manual',
            },
        });
        const restrictedGridDemand = resolveLiveFeedDemand(uncachedNow, {
            isFullscreen: false,
            isVisible: true,
            deviceTier: 'restricted',
        });
        expect(restrictedGridDemand.mode).toBe('grid');
        expect(restrictedGridDemand.preferredFps).toBe(2);

        const offscreenUncached = resolveLiveFeedDemand(uncachedNow, {
            isFullscreen: false,
            isVisible: false,
            deviceTier: 'restricted',
        });
        expect(offscreenUncached.mode).toBe('paused');

        const fullscreenDemand = resolveLiveFeedDemand(uncachedNow, {
            isFullscreen: true,
            isVisible: false,
            deviceTier: 'restricted',
        });
        expect(fullscreenDemand.mode).toBe('fullscreen');
        expect(fullscreenDemand.targetWidth).toBe(1280);
    });
});
