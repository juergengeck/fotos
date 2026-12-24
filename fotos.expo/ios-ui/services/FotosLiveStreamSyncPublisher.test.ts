import {describe, expect, it, vi} from 'vitest';
import {
    FOTOS_LIVE_STREAM_SYNC_DOMAIN,
    buildFotosLiveStreamDemandId,
    buildFotosLiveStreamRuntimeDemand,
    buildFotosLiveStreamRuntimeSupply,
    buildFotosLiveStreamSupplyRuntimeId,
} from '@refinio/fotos.core/live-stream-sync';
import {
    publishFotosLiveStreamDemandForPeer,
    publishFotosLiveStreamSupplyForPeer,
    readPeerFotosLiveStreamDemand,
    readPeerFotosLiveStreamSupply,
    type LiveStreamSyncStorageDeps,
} from './FotosLiveStreamSyncPublisher';

vi.mock('react-native', () => ({Platform: {OS: 'ios'}}));

const OWNER = 'a'.repeat(64);
const PEER = 'b'.repeat(64);

describe('FotosLiveStreamSyncPublisher', () => {
    it('grants IdAccess before storing RuntimeSupply for a peer', async () => {
        const calls: string[] = [];
        const storedObjects: any[] = [];
        const deps: LiveStreamSyncStorageDeps = {
            calculateIdHashOfObj: vi.fn(async (obj: any) => {
                calls.push(`idHash:${obj.$type$}:${obj.runtimeInstanceId}`);
                return 'c'.repeat(64) as any;
            }),
            createAccess: vi.fn(async (requests: any) => {
                calls.push(`access:${requests[0].person[0]}`);
            }) as any,
            storeVersionedObject: vi.fn(async (obj: any) => {
                calls.push(`store:${obj.$type$}:${obj.domain}`);
                storedObjects.push(obj);
                return {} as any;
            }) as any,
            getObjectByIdHash: vi.fn() as any,
        };

        await publishFotosLiveStreamSupplyForPeer({
            ownerPersonId: OWNER,
            recipientPersonId: PEER,
            deviceName: 'iPhone',
            feeds: [{
                streamId: 'local:cam:back',
                title: 'Back Camera',
                sourceKind: 'local-camera',
                mediaKinds: 'av',
                state: 'live',
                remoteWakePolicy: 'live-only',
                transports: ['webrtc-live-cast'],
            }],
            now: 1700000000000,
        }, deps);

        expect(calls).toEqual([
            `idHash:RuntimeSupply:${buildFotosLiveStreamSupplyRuntimeId(PEER)}`,
            `access:${PEER}`,
            `store:RuntimeSupply:${FOTOS_LIVE_STREAM_SYNC_DOMAIN}`,
        ]);
        expect(storedObjects[0].metadata.feeds).toHaveLength(1);
        expect(storedObjects[0].metadata.feeds[0].streamId).toBe('local:cam:back');
    });

    it('publishes and reads RuntimeDemand / RuntimeSupply round-trip', async () => {
        const supplyRecord = buildFotosLiveStreamRuntimeSupply({
            supplierPersonId: PEER,
            recipientPersonId: OWNER,
            deviceName: 'Mac Studio',
            runtimeKind: 'fotos.desktop',
            platform: 'macos',
            feeds: [{
                streamId: 'local:cam:desk',
                title: 'Desk Camera',
                sourceKind: 'local-camera',
                mediaKinds: 'av',
                state: 'live',
                remoteWakePolicy: 'auto',
                transports: ['webrtc-live-cast'],
            }],
            now: 1700000000100,
        });
        const demandRecord = buildFotosLiveStreamRuntimeDemand({
            demanderPersonId: PEER,
            supplierPersonId: OWNER,
            audience: {mode: 'iom'},
            watches: [{streamId: 'local:cam:back', mode: 'watch', targetWidth: 1280, targetHeight: 720, preferredFps: 15}],
            now: 1700000000200,
        });

        const byKey = new Map<string, any>([
            [`RuntimeSupply:${PEER}:${buildFotosLiveStreamSupplyRuntimeId(OWNER)}`, supplyRecord],
            [`RuntimeDemand:${PEER}:${buildFotosLiveStreamDemandId(OWNER)}`, demandRecord],
        ]);

        const deps: LiveStreamSyncStorageDeps = {
            calculateIdHashOfObj: vi.fn(async (obj: any) => {
                const key = obj.$type$ === 'RuntimeSupply'
                    ? `RuntimeSupply:${obj.supplierPersonId}:${obj.runtimeInstanceId}`
                    : `RuntimeDemand:${obj.demanderPersonId}:${obj.demandId}`;
                return key as any;
            }),
            createAccess: vi.fn(async () => {}) as any,
            storeVersionedObject: vi.fn(async (obj: any) => {
                const key = obj.$type$ === 'RuntimeSupply'
                    ? `RuntimeSupply:${obj.supplierPersonId}:${obj.runtimeInstanceId}`
                    : `RuntimeDemand:${obj.demanderPersonId}:${obj.demandId}`;
                byKey.set(key, obj);
                return {} as any;
            }) as any,
            getObjectByIdHash: vi.fn(async (key: any) => {
                const obj = byKey.get(String(key));
                if (!obj) throw new Error('Not found');
                return {obj} as any;
            }) as any,
        };

        const supply = await readPeerFotosLiveStreamSupply({ownerPersonId: OWNER, peerPersonId: PEER}, deps);
        expect(supply?.deviceName).toBe('Mac Studio');
        expect(supply?.feeds[0]?.streamId).toBe('local:cam:desk');

        const demand = await readPeerFotosLiveStreamDemand({ownerPersonId: OWNER, peerPersonId: PEER}, deps);
        expect(demand?.watches[0]?.streamId).toBe('local:cam:back');
        expect(demand?.watches[0]?.preferredFps).toBe(15);

        await publishFotosLiveStreamDemandForPeer({
            ownerPersonId: OWNER,
            supplierPersonId: PEER,
            audience: {mode: 'selected', personIds: [PEER]},
            watches: [{streamId: 'local:cam:desk', mode: 'watch'}],
            now: 1700000000300,
        }, deps);
        expect(byKey.has(`RuntimeDemand:${OWNER}:${buildFotosLiveStreamDemandId(PEER)}`)).toBe(true);
    });
});
