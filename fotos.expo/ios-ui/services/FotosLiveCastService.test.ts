import {describe, expect, it, vi} from 'vitest';
import type {LiveSignal} from '@vger/vger.core/plans/LiveStreamPlan.js';
import type {
    NativeMediaStream,
    NativeMediaStreamTrack,
    NativeRtcPeerConnection,
    NativeWebRtcRuntime,
} from '@vger/vger.core/services/NativeLiveConnection.js';
import {FotosLiveCastService} from './FotosLiveCastService';

const VALID_SDP = 'v=0\r\na=fingerprint:sha-256 ' + Array.from({length: 32}, () => 'ef').join(':') + '\r\n';

function makeFakeStack() {
    const videoTrack: NativeMediaStreamTrack & {stopped: boolean; switched: number} = {
        kind: 'video',
        enabled: true,
        stopped: false,
        switched: 0,
        stop() { this.stopped = true; },
        _switchCamera() { this.switched += 1; },
    };
    const audioTrack: NativeMediaStreamTrack & {stopped: boolean} = {
        kind: 'audio',
        enabled: true,
        stopped: false,
        stop() { this.stopped = true; },
    };
    const localStream: NativeMediaStream = {
        getTracks: () => [videoTrack, audioTrack],
        getVideoTracks: () => [videoTrack],
        getAudioTracks: () => [audioTrack],
        toURL: () => 'stream://phone-local',
    };
    const pcs: Array<FakePC> = [];
    class FakePC implements NativeRtcPeerConnection {
        localDescription: {type: 'offer' | 'answer'; sdp: string} | null = null;
        iceGatheringState = 'complete';
        iceConnectionState = 'new';
        connectionState = 'new';
        onicecandidate = null;
        onicegatheringstatechange = null;
        oniceconnectionstatechange: (() => void) | null = null;
        onconnectionstatechange: (() => void) | null = null;
        ontrack = null;
        closed = false;
        constructor() { pcs.push(this); }
        addTrack() { return {track: videoTrack}; }
        getSenders() { return []; }
        getTransceivers() { return []; }
        async createOffer() { return {type: 'offer' as const, sdp: VALID_SDP}; }
        async createAnswer() { return {type: 'answer' as const, sdp: VALID_SDP}; }
        async setLocalDescription(desc: {type: 'offer' | 'answer'; sdp: string}) { this.localDescription = desc; }
        async setRemoteDescription() {}
        close() { this.closed = true; }
        connect() {
            this.connectionState = 'connected';
            this.iceConnectionState = 'connected';
            this.onconnectionstatechange?.();
        }
    }
    const runtime: NativeWebRtcRuntime = {
        RTCPeerConnection: FakePC as unknown as NativeWebRtcRuntime['RTCPeerConnection'],
    };
    return {runtime, localStream, videoTrack, audioTrack, pcs};
}

describe('FotosLiveCastService', () => {
    it('fails cleanly with actionable error when Fire TV peer is offline', async () => {
        const {runtime, localStream} = makeFakeStack();
        const service = new FotosLiveCastService(
            {resolve: () => ({instanceId: 'fire-1', connectionId: 1}), send: vi.fn()},
            {
                localInstanceId: 'phone-1',
                resolvePeerInstanceId: () => undefined,
                loadWebRtcRuntime: async () => runtime,
                acquireLocalStream: async () => localStream,
            },
        );
        await expect(service.startCast({peerPersonId: 'tv-person', peerName: 'Living Room TV'}))
            .rejects.toThrow('not currently connected');
        expect(service.getSnapshot().state).toBe('error');
        await service.dispose();
    });

    it('offers media/av to Fire TV, transitions to live on answer, toggles mute, switches camera, and cleans up on stop', async () => {
        const {runtime, localStream, videoTrack, audioTrack, pcs} = makeFakeStack();
        const sent: LiveSignal[] = [];
        const service = new FotosLiveCastService(
            {
                resolve: instanceId => ({instanceId, connectionId: 5}),
                send: async (_peer, message) => { sent.push(message); },
            },
            {
                localInstanceId: 'phone-1',
                resolvePeerInstanceId: () => 'fire-1',
                loadWebRtcRuntime: async () => runtime,
                acquireLocalStream: async () => localStream,
                newId: () => '33333333-3333-4333-8333-333333333333',
            },
        );

        const id = await service.startCast({
            peerPersonId: 'tv-person',
            peerName: 'Fotos Fire TV',
            streamId: 'local:cam:back',
            audio: true,
        });
        expect(id).toBe('33333333-3333-4333-8333-333333333333');
        expect(sent).toHaveLength(1);
        expect(sent[0].type).toBe('offer');
        if (sent[0].type === 'offer') {
            expect(sent[0].streamTable?.streams[0]?.streamId).toBe('local_cam_back');
        }
        expect(service.getSnapshot()).toMatchObject({
            state: 'offering',
            sessionId: id,
            streamId: 'local:cam:back',
            localStreamUrl: 'stream://phone-local',
            peerName: 'Fotos Fire TV',
        });

        await service.plan.receive({instanceId: 'fire-1', connectionId: 5}, {
            type: 'answer',
            id,
            persistence: {audio: 'off', pose: 'off'},
            sdp: VALID_SDP,
            streamTableVersion: 1,
        });
        expect(service.getSnapshot().state).toBe('connecting');

        pcs[0].connect();
        expect(service.getSnapshot().state).toBe('live');

        expect(await service.toggleMute()).toBe(true);
        expect(audioTrack.enabled).toBe(false);
        expect(service.switchCamera()).toBe('user');
        expect(videoTrack.switched).toBe(1);

        await service.stopCast();
        expect(service.getSnapshot().state).toBe('idle');
        expect(videoTrack.stopped).toBe(true);
        expect(audioTrack.stopped).toBe(true);
        expect(pcs[0].closed).toBe(true);
        await service.dispose();
    });
});
