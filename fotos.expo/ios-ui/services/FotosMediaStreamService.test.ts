import {beforeEach, describe, expect, it, vi} from 'vitest';
import type {FotosEntry} from '@refinio/fotos.core';
import type {SHA256Hash} from '@refinio/one.core/lib/util/type-checks.js';
import {
    FOTOS_MEDIA_STREAM_SERVICE_ID,
    MEDIA_STREAM_LEASE_TTL_MS,
    type MediaStreamLane,
    type MediaStreamLaneSource,
} from '@refinio/fotos.core/media-stream-protocol';
import type {RangeServerNativeContract} from '@refinio/fotos.core/range-server';
import type {ChumSyncOptions} from '@refinio/one.core/lib/chum-sync.js';
import type {Person} from '@refinio/one.core/lib/recipes.js';
import type {SHA256IdHash} from '@refinio/one.core/lib/util/type-checks.js';
import {createExpoChumLaneSource} from './chumLanes';
import {FotosMediaStreamService} from './FotosMediaStreamService';

const peer = 'p'.repeat(64);
const contentHash = 'd'.repeat(64);
const entry = {$type$: 'FotosEntry', contentHash, mime: 'video/mp4'} as FotosEntry;
const videoBytes = Uint8Array.from({length: 64}, (_, index) => index & 0xff);

function makeLane(): MediaStreamLane & {handler?: (message: unknown) => Promise<unknown>; sent: Array<readonly unknown[]>} {
    const lane: MediaStreamLane & {handler?: (message: unknown) => Promise<unknown>; sent: Array<readonly unknown[]>} = {
        connectionId: 7,
        remotePersonId: peer,
        remoteInstanceId: 'instance-1',
        sent: [],
        addService: vi.fn((_id: number, handler: (message: unknown) => Promise<unknown>) => {
            lane.handler = handler;
        }),
        removeService: vi.fn(),
        sendWithOptions: vi.fn(async (_options: unknown, _type: number, ...args: readonly unknown[]) => {
            lane.sent.push(args);
            return true;
        }),
    };
    return lane;
}

function makeLanes(lane: MediaStreamLane) {
    const starts: Array<(lane: MediaStreamLane) => void> = [];
    const ends: Array<(lane: MediaStreamLane) => void> = [];
    const source: MediaStreamLaneSource<MediaStreamLane> = {
        active: () => [lane],
        onStart: listener => {
            starts.push(listener);
            return () => {};
        },
        onEnd: listener => {
            ends.push(listener);
            return () => {};
        },
    };
    return {source, starts, ends};
}

function makeRangeServer() {
    const live = new Map<number, string>();
    let nextPort = 9000;
    const contract: RangeServerNativeContract & {live: Map<number, string>} = {
        live,
        serve: async (leaseToken: string) => {
            const port = nextPort++;
            live.set(port, leaseToken);
            return {port, url: `http://127.0.0.1:${port}/?lease=${leaseToken}`};
        },
        revoke: async (port: number) => {
            live.delete(port);
        },
    };
    return contract;
}

function makeService() {
    const lane = makeLane();
    const {source} = makeLanes(lane);
    const rangeServer = makeRangeServer();
    const service = new FotosMediaStreamService({
        lanes: source,
        authorize: async (candidatePeer, hash) => candidatePeer === peer && hash === contentHash ? `collection:summer` : null,
        findEntry: async hash => hash === contentHash ? entry : undefined,
        resolveOriginal: async candidate => {
            if (candidate.contentHash !== contentHash) throw new Error('unknown entry');
            return {bytes: async () => videoBytes.slice(), mime: 'video/mp4', byteSize: videoBytes.byteLength};
        },
        rangeServer,
    });
    return {service, lane, rangeServer};
}

async function openOk(service: FotosMediaStreamService, lane: {handler?: (message: unknown) => Promise<unknown>}) {
    const response = await lane.handler!({type: 'stream-open', contentHash, role: 'original'});
    expect(response).toMatchObject({ok: true});
    return response as {ok: true; leaseId: string; token: string; endpoints: Array<{kind: string; url: string}>};
}

describe('FotosMediaStreamService', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
    });

    it('grants a lan-http lease for shared content', async () => {
        const {service, lane, rangeServer} = makeService();
        service.start();
        const grant = await openOk(service, lane);
        expect(grant.token).toMatch(/^[0-9a-f]{64}$/);
        expect(grant.endpoints).toHaveLength(1);
        expect(grant.endpoints[0].url).toContain(`?lease=${grant.token}`);
        expect(rangeServer.live.size).toBe(1);
        expect(service.activeLeaseCount).toBe(1);
        const slice = await service.readBytes(grant.token, 10, 19);
        expect(slice).toEqual(videoBytes.slice(10, 20));
        await service.stop();
    });

    it('denies unshared content and unknown entries fail-closed', async () => {
        const {service, lane} = makeService();
        service.start();
        const denied = await lane.handler!({type: 'stream-open', contentHash: 'e'.repeat(64), role: 'original'});
        expect(denied).toMatchObject({ok: false, code: 'unauthorized'});
        expect(service.activeLeaseCount).toBe(0);
        await service.stop();
    });

    it('rejects malformed messages without throwing across the lane', async () => {
        const {service, lane} = makeService();
        service.start();
        const denied = await lane.handler!({type: 'stream-open'});
        expect(denied).toMatchObject({ok: false});
        await service.stop();
    });

    it('stream-close revokes the token and the listener', async () => {
        const {service, lane, rangeServer} = makeService();
        service.start();
        const grant = await openOk(service, lane);
        const closed = await lane.handler!({type: 'stream-close', leaseId: grant.leaseId});
        expect(closed).toEqual({ok: true});
        expect(service.activeLeaseCount).toBe(0);
        expect(rangeServer.live.size).toBe(0);
        await expect(service.readBytes(grant.token, 0, 1)).rejects.toThrow();
        await service.stop();
    });

    it('rejects out-of-bounds reads', async () => {
        const {service, lane} = makeService();
        service.start();
        const grant = await openOk(service, lane);
        await expect(service.readBytes(grant.token, 0, 64)).rejects.toThrow(RangeError);
        await expect(service.readBytes('f'.repeat(64), 0, 1)).rejects.toThrow();
        await service.stop();
    });

    it('revokeForPeer drops leases and pushes stream-revoke', async () => {
        const {service, lane} = makeService();
        service.start();
        const grant = await openOk(service, lane);
        const revoked = await service.revokeForPeer(peer);
        expect(revoked).toEqual([grant.leaseId]);
        expect(service.activeLeaseCount).toBe(0);
        const pushes = lane.sent.filter(args => (args[0] as {type?: string})?.type === 'stream-revoke');
        expect(pushes).toHaveLength(1);
        await service.stop();
    });

    it('serves only over the registered service id', () => {
        const {service, lane} = makeService();
        service.start();
        expect(lane.addService).toHaveBeenCalledWith(FOTOS_MEDIA_STREAM_SERVICE_ID, expect.any(Function));
        return service.stop();
    });

    it('stop revokes every outstanding lease', async () => {
        const {service, lane, rangeServer} = makeService();
        service.start();
        await openOk(service, lane);
        const revoked = await service.stop();
        expect(revoked).toHaveLength(1);
        expect(service.activeLeaseCount).toBe(0);
        expect(rangeServer.live.size).toBe(0);
    });

    it('requires lanes, authorization, entry lookup, original resolution and a range server', () => {
        const {source} = makeLanes(makeLane());
        expect(() => new FotosMediaStreamService({
            lanes: source,
            authorize: async () => null,
            findEntry: async () => undefined,
            resolveOriginal: async () => {
                throw new Error('no');
            },
            rangeServer: undefined as unknown as RangeServerNativeContract,
        })).toThrow();
    });

    it('double start throws', async () => {
        const {service} = makeService();
        service.start();
        expect(() => service.start()).toThrow();
        await service.stop();
    });

    it('missing original fails the open without leaking a lease', async () => {
        const lane = makeLane();
        const {source} = makeLanes(lane);
        const rangeServer = makeRangeServer();
        const service = new FotosMediaStreamService({
            lanes: source,
            authorize: async () => `collection:summer`,
            findEntry: async () => entry,
            resolveOriginal: async () => {
                throw new Error('icloud only');
            },
            rangeServer,
        });
        service.start();
        const response = await lane.handler!({type: 'stream-open', contentHash, role: 'original'});
        expect(response).toMatchObject({ok: false});
        expect(service.activeLeaseCount).toBe(0);
        expect(rangeServer.live.size).toBe(0);
        await service.stop();
    });

    it('hash exposes the lease store for the socket layer', async () => {
        const {service, lane} = makeService();
        service.start();
        const grant = await openOk(service, lane);
        const stored = service.httpStore.findLease(grant.token);
        expect(stored?.byteSize).toBe(videoBytes.byteLength);
        expect(service.httpStore.findLease('f'.repeat(64))).toBeUndefined();
        await service.stop();
    });

    it('exposes fileUri for file-backed originals and runs cleanup after revoke', async () => {
        const lane = makeLane();
        const {source} = makeLanes(lane);
        const order: string[] = [];
        const rangeServer: RangeServerNativeContract = {
            serve: async leaseToken => ({port: 9100, url: `http://192.168.178.42:9100/?lease=${leaseToken}`}),
            revoke: async () => { order.push('revoke'); },
        };
        const service = new FotosMediaStreamService({
            lanes: source,
            authorize: async () => 'collection:summer',
            findEntry: async () => entry,
            resolveOriginal: async () => ({
                fileUri: 'file:///tmp/clip.mp4',
                mime: 'video/mp4',
                byteSize: 4096,
                cleanup: () => { order.push('cleanup'); },
            }),
            rangeServer,
        });
        service.start();
        const grant = await openOk(service, lane);
        expect(service.resolveFileUri(grant.token)).toBe('file:///tmp/clip.mp4');
        await lane.handler!({type: 'stream-close', leaseId: grant.leaseId});
        expect(service.resolveFileUri(grant.token)).toBeUndefined();
        expect(order).toEqual(['revoke', 'cleanup']);
        await service.stop();
    });

    it('keeps serving byte ranges and file URI past the initial 5-minute TTL after lease renewal', async () => {
        let now = 1_000_000;
        const lane = makeLane();
        const {source} = makeLanes(lane);
        const rangeServer = makeRangeServer();
        const service = new FotosMediaStreamService({
            lanes: source,
            authorize: async () => 'collection:summer',
            findEntry: async () => entry,
            resolveOriginal: async () => ({
                fileUri: 'file:///tmp/long-clip.mp4',
                bytes: async () => videoBytes.slice(),
                mime: 'video/mp4',
                byteSize: videoBytes.byteLength,
            }),
            rangeServer,
            now: () => now,
        });
        service.start();
        const grant = await openOk(service, lane);
        const initialExpiry = now + MEDIA_STREAM_LEASE_TTL_MS;
        expect(service.httpStore.findLease(grant.token)?.expiresAt).toBe(initialExpiry);

        // Renew 3 minutes in; new expiry is 8 minutes after open.
        now += 3 * 60 * 1000;
        const renewed = await lane.handler!({type: 'stream-renew', leaseId: grant.leaseId}) as {ok: true; expiresAt: number};
        expect(renewed).toEqual({ok: true, expiresAt: now + MEDIA_STREAM_LEASE_TTL_MS});

        // Advance past the initial 5-minute TTL (to 6 minutes after open).
        now += 3 * 60 * 1000;
        expect(now).toBeGreaterThan(initialExpiry);
        expect(service.httpStore.findLease(grant.token)?.expiresAt).toBe(renewed.expiresAt);
        expect(service.resolveFileUri(grant.token)).toBe('file:///tmp/long-clip.mp4');
        const slice = await service.readBytes(grant.token, 0, 7);
        expect(slice).toEqual(videoBytes.slice(0, 8));

        // Advance past the renewed expiry; all HTTP access fails closed.
        now = renewed.expiresAt + 1;
        expect(service.httpStore.findLease(grant.token)).toBeUndefined();
        expect(service.resolveFileUri(grant.token)).toBeUndefined();
        await expect(service.readBytes(grant.token, 0, 7)).rejects.toThrow();
        await service.stop();
    });

    it('revokes leases and HTTP listeners when the real Expo CHUM lane adapter emits onEnd', async () => {
        const starts: Array<(lane: ChumSyncOptions) => void> = [];
        const ends: Array<(lane: ChumSyncOptions) => void> = [];
        let registeredHandler: ((message: unknown) => Promise<unknown>) | undefined;
        const removedServices: number[] = [];
        const connection = {
            promise: Promise.resolve({} as never),
            connId: 55,
            addService: (_id: number, handler: (message: unknown) => Promise<unknown>) => {
                registeredHandler = handler;
            },
            removeService: (id: number) => {
                removedServices.push(id);
            },
            clearServices() {},
            send: async () => true,
            close() {},
            stats: {} as never,
        };
        const laneOpts: ChumSyncOptions = {
            connection,
            localPersonId: 'l'.repeat(64) as SHA256IdHash<Person>,
            remotePersonId: peer as SHA256IdHash<Person>,
            chumName: 'test-tv',
            localInstanceName: 'iphone',
            remoteInstanceName: 'firetv',
        };
        const rangeServer = makeRangeServer();
        const service = new FotosMediaStreamService({
            lanes: createExpoChumLaneSource({
                active: () => [],
                onStart: listener => {
                    starts.push(listener);
                    return () => {};
                },
                onEnd: listener => {
                    ends.push(listener);
                    return () => {};
                },
            }),
            authorize: async () => 'collection:summer',
            findEntry: async () => entry,
            resolveOriginal: async () => ({
                fileUri: 'file:///tmp/disconnect-clip.mp4',
                bytes: async () => videoBytes.slice(),
                mime: 'video/mp4',
                byteSize: videoBytes.byteLength,
            }),
            rangeServer,
        });
        service.start();
        starts.forEach(emit => emit(laneOpts));
        expect(registeredHandler).toBeDefined();

        const grant = await registeredHandler!({type: 'stream-open', contentHash, role: 'original'}) as {ok: true; leaseId: string; token: string};
        expect(grant.ok).toBe(true);
        expect(service.activeLeaseCount).toBe(1);
        expect(rangeServer.live.size).toBe(1);

        // Emit onEnd via the real adapter (creates a brand-new wrapper object).
        ends.forEach(emit => emit(laneOpts));
        // Allow async revokeServed microtask to settle.
        await Promise.resolve();
        await Promise.resolve();

        expect(removedServices).toEqual([FOTOS_MEDIA_STREAM_SERVICE_ID]);
        expect(service.activeLeaseCount).toBe(0);
        expect(rangeServer.live.size).toBe(0);
        expect(service.resolveFileUri(grant.token)).toBeUndefined();
        await service.stop();
    });
});
