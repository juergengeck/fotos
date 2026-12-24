import {describe, expect, it} from 'vitest';
import {
    FOTOS_LIVE_STREAM_SYNC_DOMAIN,
    applyLiveStreamWatchToggle,
    buildFotosLiveStreamRuntimeDemand,
    buildFotosLiveStreamRuntimeSupply,
    buildFotosLiveSupplyFeedId,
    evaluateLiveStreamFulfillment,
    extractFotosLiveStreamDemand,
    extractFotosLiveStreamSupply,
    matchesLiveStreamAudience,
    matchesLiveStreamVisibility,
    parseFotosLiveSupplyFeedId,
    reconcileLiveStreamSupplyForViewer,
} from './live-stream-sync-contract.js';

describe('fotos live-stream demand/supply contract', () => {
    it('round-trips RuntimeSupply and RuntimeDemand deterministically', () => {
        const supplyRecord = buildFotosLiveStreamRuntimeSupply({
            supplierPersonId: 'person-iphone',
            recipientPersonId: 'person-fire',
            supplierInstanceId: 'inst-iphone',
            deviceName: 'iPhone',
            runtimeKind: 'fotos.expo',
            platform: 'ios',
            feeds: [
                {
                    streamId: 'local:cam:back',
                    title: 'Back Camera',
                    sourceKind: 'local-camera',
                    mediaKinds: 'av',
                    state: 'live',
                    remoteWakePolicy: 'live-only',
                    transports: ['webrtc-live-cast'],
                    maxWidth: 1920,
                    maxHeight: 1080,
                    maxFps: 30,
                },
            ],
            now: 1700000000000,
        });

        expect(supplyRecord.$type$).toBe('RuntimeSupply');
        expect(supplyRecord.domain).toBe(FOTOS_LIVE_STREAM_SYNC_DOMAIN);
        expect(supplyRecord.runtimeInstanceId).toBe('for:person-fire');

        const parsedSupply = extractFotosLiveStreamSupply(supplyRecord);
        expect(parsedSupply).not.toBeNull();
        expect(parsedSupply?.deviceName).toBe('iPhone');
        expect(parsedSupply?.feeds).toHaveLength(1);
        expect(parsedSupply?.feeds[0].streamId).toBe('local:cam:back');
        expect(parsedSupply?.feeds[0].state).toBe('live');

        const demandRecord = buildFotosLiveStreamRuntimeDemand({
            demanderPersonId: 'person-fire',
            supplierPersonId: 'person-iphone',
            audience: {mode: 'iom'},
            watches: [
                {
                    streamId: 'local:cam:back',
                    mode: 'watch',
                    targetWidth: 1280,
                    targetHeight: 720,
                    preferredFps: 15,
                    audioEnabled: true,
                },
            ],
            now: 1700000001000,
        });

        expect(demandRecord.$type$).toBe('RuntimeDemand');
        expect(demandRecord.domain).toBe(FOTOS_LIVE_STREAM_SYNC_DOMAIN);
        expect(demandRecord.demandId).toBe('from:person-iphone');

        const parsedDemand = extractFotosLiveStreamDemand(demandRecord);
        expect(parsedDemand?.audience.mode).toBe('iom');
        expect(parsedDemand?.watches).toHaveLength(1);
        expect(parsedDemand?.watches[0]).toMatchObject({
            streamId: 'local:cam:back',
            mode: 'watch',
            targetWidth: 1280,
            targetHeight: 720,
        });
    });

    it('matches IoM and selected names/groups audiences accurately', () => {
        const iomPeer = {personId: 'p-me', name: 'gecko', isIom: true, groupIds: ['family']};
        const friendPeer = {personId: 'p-alice', name: 'Alice', isIom: false, groupIds: ['family']};
        const outsiderPeer = {personId: 'p-bob', name: 'Bob', isIom: false, groupIds: ['work']};

        expect(matchesLiveStreamAudience(iomPeer, {mode: 'iom'})).toBe(true);
        expect(matchesLiveStreamAudience(friendPeer, {mode: 'iom'})).toBe(false);

        expect(matchesLiveStreamAudience(friendPeer, {mode: 'selected', groupIds: ['family']})).toBe(true);
        expect(matchesLiveStreamAudience(outsiderPeer, {mode: 'selected', groupIds: ['family']})).toBe(false);
        expect(matchesLiveStreamAudience(outsiderPeer, {mode: 'selected', names: ['bob']})).toBe(true);
        expect(matchesLiveStreamAudience(friendPeer, {mode: 'selected', personIds: ['p-alice']})).toBe(true);

        expect(matchesLiveStreamVisibility(iomPeer, {mode: 'local-only'})).toBe(false);
        expect(matchesLiveStreamVisibility(iomPeer, {mode: 'iom'})).toBe(true);
        expect(matchesLiveStreamVisibility(friendPeer, {mode: 'iom'})).toBe(false);
        expect(matchesLiveStreamVisibility(friendPeer, {mode: 'selected', groupIds: ['family']})).toBe(true);
    });

    it('reconciles viewer supplies against demand audience and watch toggles', () => {
        const iPhoneSupply = extractFotosLiveStreamSupply(buildFotosLiveStreamRuntimeSupply({
            supplierPersonId: 'p-iphone',
            recipientPersonId: 'p-fire',
            deviceName: 'iPhone',
            runtimeKind: 'fotos.expo',
            platform: 'ios',
            feeds: [
                {
                    streamId: 'local:cam:front',
                    title: 'Front Camera',
                    sourceKind: 'local-camera',
                    mediaKinds: 'av',
                    state: 'idle',
                    remoteWakePolicy: 'live-only',
                    transports: ['webrtc-live-cast'],
                },
                {
                    streamId: 'local:cam:back',
                    title: 'Back Camera',
                    sourceKind: 'local-camera',
                    mediaKinds: 'av',
                    state: 'live',
                    remoteWakePolicy: 'live-only',
                    transports: ['webrtc-live-cast'],
                },
            ],
        }))!;

        const demand = applyLiveStreamWatchToggle(null, {
            supplierPersonId: 'p-iphone',
            streamId: 'local:cam:back',
            mode: 'watch',
            audience: {mode: 'iom'},
        });

        const matched = reconcileLiveStreamSupplyForViewer({
            audience: {mode: 'iom'},
            peers: [
                {personId: 'p-iphone', name: 'gecko', isIom: true},
                {personId: 'p-bob', name: 'Bob', isIom: false},
            ],
            suppliesByPeer: new Map([['p-iphone', iPhoneSupply]]),
            demandsByPeer: new Map([['p-iphone', demand]]),
        });

        expect(matched.map(m => [m.feedId, m.item.state, m.demandState])).toEqual([
            [buildFotosLiveSupplyFeedId('p-iphone', 'local:cam:back'), 'live', 'watching'],
            [buildFotosLiveSupplyFeedId('p-iphone', 'local:cam:front'), 'idle', 'available'],
        ]);
        expect(parseFotosLiveSupplyFeedId(matched[0].feedId)).toEqual({
            supplierPersonId: 'p-iphone',
            streamId: 'local:cam:back',
        });
    });

    it('plans supplier fulfillment cleanly based on live state, visibility, and remoteWakePolicy', () => {
        const demander = {personId: 'p-fire', name: 'Fire TV', isIom: true};
        const demand = applyLiveStreamWatchToggle(null, {
            supplierPersonId: 'p-iphone',
            streamId: 'local:cam:back',
            mode: 'watch',
        });

        // Live feed with IoM visibility starts fulfilling immediately.
        const livePlan = evaluateLiveStreamFulfillment({
            demander,
            demand,
            localFeeds: [{
                streamId: 'local:cam:back',
                state: 'live',
                visibility: {mode: 'iom'},
                remoteWakePolicy: 'live-only',
            }],
            activeFulfilledStreamIds: new Set(),
        });
        expect(livePlan.start.map(a => a.streamId)).toEqual(['local:cam:back']);
        expect(livePlan.prompt).toEqual([]);
        expect(livePlan.stop).toEqual([]);

        // Switching visibility to local-only revokes active fulfillment immediately.
        const revokedPlan = evaluateLiveStreamFulfillment({
            demander,
            demand,
            localFeeds: [{
                streamId: 'local:cam:back',
                state: 'live',
                visibility: {mode: 'local-only'},
                remoteWakePolicy: 'live-only',
            }],
            activeFulfilledStreamIds: new Set(['local:cam:back']),
        });
        expect(revokedPlan.start).toEqual([]);
        expect(revokedPlan.stop).toEqual(['local:cam:back']);

        // Idle feed with remoteWakePolicy='prompt' requests supplier confirmation instead of silent capture.
        const promptPlan = evaluateLiveStreamFulfillment({
            demander,
            demand,
            localFeeds: [{
                streamId: 'local:cam:back',
                state: 'idle',
                visibility: {mode: 'iom'},
                remoteWakePolicy: 'prompt',
            }],
            activeFulfilledStreamIds: new Set(),
        });
        expect(promptPlan.start).toEqual([]);
        expect(promptPlan.prompt.map(a => a.streamId)).toEqual(['local:cam:back']);
    });
});
