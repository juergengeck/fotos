import {describe, expect, it, vi} from 'vitest';

vi.mock('expo-modules-core', () => ({
    requireOptionalNativeModule: vi.fn(() => null),
}));

import {createLiveDeviceCapabilities} from '@refinio/fotos.core/live-streams';
import {
    FotosLiveFeedManager,
    type Esp32ServiceLike,
    type LiveCastServiceLike,
    type LiveCastSessionSummary,
} from './FotosLiveFeedManager';
import {FotosLocalMediaSources, type LocalCaptureStream} from './FotosLocalMediaSources';
import type {StartLiveCastRequest} from './FotosLiveCastService';
import {
    IDLE_ESP32_CAMERA_SNAPSHOT,
    type DirectEsp32CameraEndpoint,
    type FotosEsp32CameraSnapshot,
} from './FotosEsp32CameraService';
import type {FotosLiveCastSnapshot} from './FotosLiveCastService';

function createFakeStream(url: string): LocalCaptureStream & {stopped: boolean; audioEnabled: boolean} {
    const audioTrack = {enabled: true, kind: 'audio', stop: vi.fn()};
    const videoTrack = {enabled: true, kind: 'video', stop: vi.fn(), _switchCamera: vi.fn()};
    const state = {stopped: false, audioEnabled: true};
    return {
        get stopped() {
            return state.stopped;
        },
        get audioEnabled() {
            return audioTrack.enabled;
        },
        toURL: () => url,
        getTracks: () => [
            {
                ...audioTrack,
                stop: () => {
                    state.stopped = true;
                    audioTrack.stop();
                },
            },
            {
                ...videoTrack,
                stop: () => {
                    state.stopped = true;
                    videoTrack.stop();
                },
            },
        ],
        getAudioTracks: () => [audioTrack],
        getVideoTracks: () => [videoTrack],
    };
}

function createMockEsp32(endpoints: DirectEsp32CameraEndpoint[] = []) {
    let snap: FotosEsp32CameraSnapshot = {...IDLE_ESP32_CAMERA_SNAPSHOT};
    const listeners = new Set<(s: FotosEsp32CameraSnapshot) => void>();
    const emit = (next: FotosEsp32CameraSnapshot) => {
        snap = next;
        for (const listener of listeners) listener(snap);
    };
    const service: Esp32ServiceLike = {
        getSnapshot: () => snap,
        subscribe: listener => {
            listeners.add(listener);
            listener(snap);
            return () => listeners.delete(listener);
        },
        discover: vi.fn(async () => endpoints),
        connect: vi.fn(async (endpoint: DirectEsp32CameraEndpoint) => {
            emit({
                state: 'live',
                deviceId: endpoint.deviceId,
                name: endpoint.name,
                address: endpoint.address,
                port: endpoint.port,
                sensor: endpoint.sensor,
                activeConfig: {frameSize: 'HD', fps: 12, jpegQuality: 14},
                manualConfigOverride: false,
            });
        }),
        applyManualConfig: vi.fn(async () => true),
        stop: vi.fn(async () => {
            emit({...IDLE_ESP32_CAMERA_SNAPSHOT});
        }),
    };
    return {service, emit};
}

function createMockLiveCast(initialSessions: LiveCastSessionSummary[] = []) {
    let snap: FotosLiveCastSnapshot = {
        state: 'idle',
        audioEnabled: true,
        muted: false,
        facingMode: 'environment',
    };
    let sessions = [...initialSessions];
    const listeners = new Set<(s: FotosLiveCastSnapshot) => void>();
    const emit = (next: FotosLiveCastSnapshot) => {
        snap = next;
        for (const listener of listeners) listener(snap);
    };
    const service: LiveCastServiceLike = {
        getSnapshot: () => snap,
        subscribe: listener => {
            listeners.add(listener);
            listener(snap);
            return () => listeners.delete(listener);
        },
        startCast: vi.fn(async request => {
            emit({
                state: 'live',
                sessionId: 'cast-1',
                streamId: request.streamId ?? 'live-cast',
                peerPersonId: request.peerPersonId,
                peerName: request.peerName,
                localStreamUrl: 'webrtc://local-cast',
                audioEnabled: request.audio ?? true,
                muted: false,
                facingMode: request.facingMode ?? 'environment',
            });
            return 'cast-1';
        }),
        toggleMute: vi.fn(async () => {
            emit({...snap, muted: !snap.muted});
            return snap.muted;
        }),
        switchCamera: vi.fn(() => {
            const next = snap.facingMode === 'user' ? 'environment' : 'user';
            emit({...snap, facingMode: next});
            return next;
        }),
        stopCast: vi.fn(async () => {
            emit({state: 'idle', audioEnabled: true, muted: false, facingMode: 'environment'});
        }),
        plan: {
            list: () => sessions,
            accept: vi.fn(async ({id}: {id: string}) => {
                sessions = sessions.map(s => (s.id === id ? {...s, phase: 'accepted'} : s));
            }),
            close: vi.fn(async ({id}: {id: string}) => {
                sessions = sessions.filter(s => s.id !== id);
            }),
        },
    };
    return {service, emit};
}

describe('FotosLiveFeedManager', () => {
    it('surfaces local cameras and microphones in Available passively without starting capture', async () => {
        const acquireLocalStream = vi.fn(async () => createFakeStream('local://cam'));
        const localSources = new FotosLocalMediaSources({acquireLocalStream});
        const esp32 = createMockEsp32();
        const cast = createMockLiveCast();

        const manager = new FotosLiveFeedManager({
            localSources,
            getEsp32Service: () => esp32.service,
            getLiveCastService: () => cast.service,
        });

        const snap = manager.getSnapshot();
        expect(snap.now).toEqual([]);
        expect(snap.available.map(f => f.feedId)).toEqual([
            'local:cam:back',
            'local:cam:front',
            'local:mic:default',
        ]);
        expect(acquireLocalStream).not.toHaveBeenCalled();

        // Explicit Turn On activates capture and promotes to Now.
        await manager.activateFeed('local:mic:default', {cacheMode: 'ring'});
        expect(acquireLocalStream).toHaveBeenCalledTimes(1);
        expect(manager.getSnapshot().now.map(f => f.feedId)).toEqual(['local:mic:default']);
        expect(manager.getSnapshot().available.map(f => f.feedId)).toEqual([
            'local:cam:back',
            'local:cam:front',
        ]);

        // Toggle mute updates local audio track state; deactivate returns to Available.
        expect(await manager.toggleMute('local:mic:default')).toBe(true);
        await manager.deactivateFeed('local:mic:default');
        expect(manager.getSnapshot().now).toEqual([]);
        expect(manager.getSnapshot().available.map(f => f.feedId)).toContain('local:mic:default');
        manager.dispose();
    });

    it('merges discovered LAN ESP32 cameras and incoming WebRTC offers into Available with info-first activation', async () => {
        const esp32 = createMockEsp32([
            {
                deviceId: 'cam-garden',
                name: 'Garden ESP32',
                address: '192.168.1.50',
                port: 49497,
                sensor: 'OV5640',
                rssiDbm: -58,
                online: true,
            },
        ]);
        const cast = createMockLiveCast([
            {
                id: 'offer-42',
                peerInstanceId: 'peer-tv-1',
                phase: 'offered',
                streamTable: {
                    streams: [
                        {
                            streamId: 'live-cast',
                            kind: 'media',
                            schema: 'media/av',
                            video: {maxWidth: 1280, maxHeight: 720, maxFrameRate: 30},
                        },
                    ],
                },
            },
        ]);

        const manager = new FotosLiveFeedManager({
            localSources: new FotosLocalMediaSources({
                acquireLocalStream: async () => createFakeStream('local://stream'),
            }),
            getEsp32Service: () => esp32.service,
            getLiveCastService: () => cast.service,
            resolvePeerName: () => 'Living Room',
            deviceCapabilities: createLiveDeviceCapabilities('balanced'),
        });

        await manager.refreshAvailableSources(100);
        const initial = manager.getSnapshot();
        expect(initial.incomingOffers.map(f => f.feedId)).toEqual(['webrtc:offer-42']);
        expect(initial.available.map(f => f.feedId)).toEqual([
            'webrtc:offer-42',
            'esp32:cam-garden',
            'local:cam:back',
            'local:cam:front',
            'local:mic:default',
        ]);

        // Activate LAN camera -> moves to Now, connects with negotiated demand.
        await manager.activateFeed('esp32:cam-garden', {qualityPreset: 'hd', cacheMode: 'ring'});
        expect(esp32.service.connect).toHaveBeenCalledTimes(1);
        expect(esp32.service.applyManualConfig).toHaveBeenCalledWith({
            frameSize: 'HD',
            fps: 12,
            jpegQuality: 14,
        });
        expect(manager.getSnapshot().now.map(f => f.feedId)).toEqual(['esp32:cam-garden']);

        // Accept peer offer -> moves to Now alongside LAN camera (many live!).
        await manager.activateFeed('webrtc:offer-42');
        expect(cast.service.plan?.accept).toHaveBeenCalledWith({id: 'offer-42'});
        expect(manager.getSnapshot().now.map(f => f.feedId)).toEqual([
            'esp32:cam-garden',
            'webrtc:offer-42',
        ]);

        // Dismiss local camera hides it from Available without disconnecting Now feeds.
        await manager.dismissFeed('local:cam:front');
        expect(manager.getSnapshot().available.map(f => f.feedId)).not.toContain('local:cam:front');
        expect(manager.getSnapshot().now).toHaveLength(2);
        manager.dispose();
    });

    it('routes local camera activation with shareToPeerPersonId through WebRTC casting into Now', async () => {
        const esp32 = createMockEsp32();
        const cast = createMockLiveCast();
        const startPeerCast = vi.fn(request => cast.service.startCast(request));

        const manager = new FotosLiveFeedManager({
            localSources: new FotosLocalMediaSources({
                acquireLocalStream: async () => createFakeStream('local://unused'),
            }),
            getEsp32Service: () => esp32.service,
            getLiveCastService: () => cast.service,
            resolvePeerName: () => 'Living Room TV',
            startPeerCast,
        });

        await manager.activateFeed('local:cam:back', {
            audioEnabled: true,
            shareToPeerPersonId: 'peer-fire-tv',
        });

        expect(startPeerCast).toHaveBeenCalledWith({
            peerPersonId: 'peer-fire-tv',
            peerName: 'Living Room TV',
            audio: true,
            facingMode: 'environment',
        });
        expect(manager.getSnapshot().now.map(f => f.feedId)).toEqual(['cast:outbound']);
        manager.dispose();
    });

    it('advertises visible local feeds as Supply and fulfills incoming Demand without duplicate tiles', async () => {
        const acquireLocalStream = vi.fn(async () => createFakeStream('local://back'));
        const localSources = new FotosLocalMediaSources({acquireLocalStream});
        const esp32 = createMockEsp32();
        const cast = createMockLiveCast();
        const onSupplyStateChanged = vi.fn();
        const startPeerCast = vi.fn(request => cast.service.startCast(request));

        const manager = new FotosLiveFeedManager({
            localSources,
            getEsp32Service: () => esp32.service,
            getLiveCastService: () => cast.service,
            resolvePeerName: () => 'Living Room TV',
            startPeerCast,
            onSupplyStateChanged,
        });

        const tvPeer = {personId: 'peer-fire-tv', name: 'Living Room TV', isIom: true};
        const guestPeer = {personId: 'peer-guest', name: 'Guest', isIom: false};

        // Default visibility is IoM: TV sees idle local feeds, non-IoM guest sees none.
        expect(manager.getSuppliedLocalFeedsForRecipient(tvPeer).map(f => `${f.streamId}:${f.state}`)).toEqual([
            'local:cam:back:idle',
            'local:cam:front:idle',
            'local:mic:default:idle',
        ]);
        expect(manager.getSuppliedLocalFeedsForRecipient(guestPeer)).toEqual([]);

        // User turns on Back Camera locally -> supply updates to live & triggers publish callback.
        await manager.activateFeed('local:cam:back');
        expect(onSupplyStateChanged).toHaveBeenCalled();
        expect(manager.getSuppliedLocalFeedsForRecipient(tvPeer).find(f => f.streamId === 'local:cam:back')?.state).toBe('live');

        // TV demands local:cam:back -> fulfilled via WebRTC and merged seamlessly into local:cam:back in Now.
        const plan = await manager.reconcileIncomingPeerDemand(tvPeer, {
            version: 1,
            supplierPersonId: 'self-owner',
            audience: {mode: 'iom'},
            watches: [{streamId: 'local:cam:back', mode: 'watch', targetWidth: 1280, targetHeight: 720, preferredFps: 15}],
        });
        expect(plan.start.map(a => a.streamId)).toEqual(['local:cam:back']);
        expect(startPeerCast).toHaveBeenCalledWith(expect.objectContaining({
            peerPersonId: 'peer-fire-tv',
            streamId: 'local:cam:back',
            maxWidth: 1280,
            maxHeight: 720,
            maxFrameRate: 15,
            existingStream: expect.objectContaining({toURL: expect.any(Function)}),
        }));
        expect(manager.getSnapshot().now.map(f => f.feedId)).toEqual(['local:cam:back']);

        // TV stops watching -> WebRTC stops and local capture resumes on iPhone.
        const stopPlan = await manager.reconcileIncomingPeerDemand(tvPeer, {
            version: 1,
            supplierPersonId: 'self-owner',
            audience: {mode: 'iom'},
            watches: [],
        });
        expect(stopPlan.stop).toEqual(['local:cam:back']);
        expect(cast.service.stopCast).toHaveBeenCalled();
        expect(manager.getSnapshot().now.map(f => f.feedId)).toEqual(['local:cam:back']);
        manager.dispose();
    });

    it('keeps local camera live and never shadows it with a remote peer offline/cast error', async () => {
        const acquireLocalStream = vi.fn(async () => createFakeStream('local://back-live'));
        const localSources = new FotosLocalMediaSources({acquireLocalStream});
        const esp32 = createMockEsp32();
        const cast = createMockLiveCast();
        let reachable = false;
        cast.service.canReachPeer = () => reachable;
        const startPeerCast = vi.fn(async (req: StartLiveCastRequest) => {
            cast.emit({
                state: 'error',
                streamId: req.streamId,
                peerPersonId: req.peerPersonId,
                peerName: req.peerName,
                audioEnabled: true,
                muted: false,
                facingMode: 'environment',
                error: `${req.peerName} is not currently connected.`,
            });
            throw new Error(`${req.peerName} is not currently connected.`);
        });

        const manager = new FotosLiveFeedManager({
            localSources,
            getEsp32Service: () => esp32.service,
            getLiveCastService: () => cast.service,
            startPeerCast,
        });

        await manager.activateFeed('local:cam:back');
        const offlinePeer = {personId: 'peer-remote-1', name: 'Remote Display', isIom: true};

        // Peer is offline -> local camera must not be stopped or called to cast.
        await manager.reconcileIncomingPeerDemand(offlinePeer, {
            version: 1,
            supplierPersonId: 'self-owner',
            audience: {mode: 'iom'},
            watches: [{streamId: 'local:cam:back', mode: 'watch'}],
        });
        expect(startPeerCast).not.toHaveBeenCalled();
        expect(manager.getSnapshot().now.find(f => f.feedId === 'local:cam:back')).toMatchObject({
            phase: 'live',
            rtcStreamUrl: 'local://back-live',
        });

        // Even if cast throws after peer becomes reachable, local camera stays live without error overlay.
        reachable = true;
        await manager.reconcileIncomingPeerDemand(offlinePeer, {
            version: 1,
            supplierPersonId: 'self-owner',
            audience: {mode: 'iom'},
            watches: [{streamId: 'local:cam:back', mode: 'watch'}],
        });
        expect(startPeerCast).toHaveBeenCalledTimes(1);
        const backFeed = manager.getSnapshot().now.find(f => f.feedId === 'local:cam:back');
        expect(backFeed).toMatchObject({
            phase: 'live',
            rtcStreamUrl: 'local://back-live',
        });
        expect(backFeed?.error).toBeUndefined();
        expect(manager.getSnapshot().feeds.some(f => f.feedId === 'cast:outbound')).toBe(false);
        manager.dispose();
    });

    it('projects matching remote peer supplies into Available and promotes to Now when watched', async () => {
        const esp32 = createMockEsp32();
        const cast = createMockLiveCast();
        const onSetRemoteWatch = vi.fn();

        const manager = new FotosLiveFeedManager({
            localSources: new FotosLocalMediaSources({
                acquireLocalStream: async () => createFakeStream('local://unused'),
            }),
            getEsp32Service: () => esp32.service,
            getLiveCastService: () => cast.service,
            onSetRemoteWatch,
        });

        manager.setKnownPeers([
            {personId: 'peer-mac', name: 'Mac Studio', isIom: true},
            {personId: 'peer-alice', name: 'Alice', isIom: false},
        ]);
        manager.setPeerLiveSupply('peer-mac', {
            version: 1,
            supplierPersonId: 'peer-mac',
            deviceName: 'Mac Studio',
            feeds: [{
                streamId: 'local:cam:desk',
                title: 'Desk Camera',
                sourceKind: 'local-camera',
                mediaKinds: 'av',
                state: 'live',
                remoteWakePolicy: 'live-only',
                transports: ['webrtc-live-cast'],
            }],
        });
        manager.setPeerLiveSupply('peer-alice', {
            version: 1,
            supplierPersonId: 'peer-alice',
            deviceName: 'Alice iPhone',
            feeds: [{
                streamId: 'local:cam:back',
                title: 'Alice Cam',
                sourceKind: 'local-camera',
                mediaKinds: 'av',
                state: 'live',
                remoteWakePolicy: 'live-only',
                transports: ['webrtc-live-cast'],
            }],
        });

        // Default audience is IoM -> only Mac Studio shows up.
        expect(manager.getSnapshot().available.map(f => f.feedId)).toContain('supply:peer-mac:local:cam:desk');
        expect(manager.getSnapshot().available.map(f => f.feedId)).not.toContain('supply:peer-alice:local:cam:back');

        // Switching audience to selected name includes Alice.
        manager.setViewerAudience({mode: 'selected', names: ['Alice']});
        expect(manager.getSnapshot().available.map(f => f.feedId)).toContain('supply:peer-alice:local:cam:back');
        expect(manager.getSnapshot().available.map(f => f.feedId)).not.toContain('supply:peer-mac:local:cam:desk');

        // Activating supply publishes watch demand and promotes to Now.
        await manager.activateFeed('supply:peer-alice:local:cam:back');
        expect(onSetRemoteWatch).toHaveBeenCalledWith(
            'peer-alice',
            'local:cam:back',
            'watch',
            expect.objectContaining({
                supplierPersonId: 'peer-alice',
                watches: [expect.objectContaining({streamId: 'local:cam:back', mode: 'watch'})],
            }),
        );
        expect(manager.getSnapshot().now.map(f => f.feedId)).toContain('supply:peer-alice:local:cam:back');
        manager.dispose();
    });

    it('prewarms WebRTC and wakes offline peers before local camera startup finishes and notifies supply immediately', async () => {
        const events: string[] = [];
        const esp32 = createMockEsp32();
        const cast = createMockLiveCast();
        cast.service.prewarmRuntime = vi.fn(() => {
            events.push('prewarmRuntime');
        });
        const onPreparePeerConnectivity = vi.fn(() => {
            events.push('preparePeerConnectivity');
        });
        const onSupplyStateChanged = vi.fn((immediate?: boolean) => {
            events.push(`supplyChanged:${immediate === true ? 'immediate' : 'debounced'}`);
        });
        const localSources = new FotosLocalMediaSources({
            acquireLocalStream: async () => {
                events.push('acquireLocalStream');
                return createFakeStream('local://cam-back');
            },
        });

        const manager = new FotosLiveFeedManager({
            localSources,
            getEsp32Service: () => esp32.service,
            getLiveCastService: () => cast.service,
            onPreparePeerConnectivity,
            onSupplyStateChanged,
        });

        await manager.activateFeed('local:cam:back');
        expect(events).toEqual([
            'prewarmRuntime',
            'preparePeerConnectivity',
            'acquireLocalStream',
            'supplyChanged:immediate',
        ]);

        events.length = 0;
        await manager.deactivateFeed('local:cam:back');
        expect(events).toContain('supplyChanged:immediate');
        manager.dispose();
    });
});
