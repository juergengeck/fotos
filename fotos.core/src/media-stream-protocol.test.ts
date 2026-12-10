import {describe, expect, it, vi} from 'vitest';
import {
    FOTOS_MEDIA_STREAM_SERVICE_ID,
    FotosMediaLeaseRegistry,
    createLeaseRequestHandler,
    createRevokeHandler,
    findAuthorizingScope,
    isMediaStreamRequest,
    isStreamOpenSuccess,
    pushStreamRevoke,
    startMediaStreamLeaseService,
    type AuthorizeStreamLease,
    type MediaStreamLane,
    type MediaStreamScopeGrant,
} from './media-stream-protocol.js';

const PEER = 'peer-person-id';
const HASH = 'content-hash-1';

function deterministicBytesSource() {
    let counter = 0;
    return (size: number): Uint8Array => {
        counter += 1;
        return Uint8Array.from({length: size}, (_, index) => (index * 7 + counter) & 0xff);
    };
}

function registry(grants: readonly MediaStreamScopeGrant[] = [], now = {value: 1_000_000}) {
    const reg = new FotosMediaLeaseRegistry({now: () => now.value, randomBytes: deterministicBytesSource()});
    const authorize: AuthorizeStreamLease = (peer, contentHash) =>
        findAuthorizingScope(grants, peer, contentHash);
    return {reg, authorize, now};
}

const activeGrant: MediaStreamScopeGrant = {
    peerPersonId: PEER,
    scopeKey: 'collection:summer-2026',
    status: 'active',
    contentHashes: new Set([HASH]),
};

describe('media stream lease protocol', () => {
    it('uses SERVICE_ID 0x465354', () => {
        expect(FOTOS_MEDIA_STREAM_SERVICE_ID).toBe(0x465354);
    });

    it('mints a lease only for an actively authorized peer', async () => {
        const {reg, authorize} = registry([activeGrant]);
        const opened = await reg.open(PEER, HASH, 'original', authorize);
        expect(opened.ok).toBe(true);
        if (!opened.ok) return;
        expect(opened.lease.token).toMatch(/^[0-9a-f]{64}$/);
        expect(opened.lease.leaseId).toMatch(/^[0-9a-f]{64}$/);
        expect(opened.lease.token).not.toBe(opened.lease.leaseId);
        expect(opened.lease.scopeKey).toBe('collection:summer-2026');
        expect(reg.leaseCount()).toBe(1);
    });

    it('fails closed: revoked, foreign, unknown, and throwing authorizers deny', async () => {
        const revoked: MediaStreamScopeGrant = {...activeGrant, status: 'revoked'};
        const foreign: MediaStreamScopeGrant = {...activeGrant, peerPersonId: 'someone-else'};
        for (const grants of [[revoked], [foreign], []] as const) {
            const {reg, authorize} = registry(grants);
            const opened = await reg.open(PEER, HASH, 'original', authorize);
            expect(opened).toMatchObject({ok: false, code: 'unauthorized'});
            expect(reg.leaseCount()).toBe(0);
        }
        const {reg} = registry([activeGrant]);
        const throwing = await reg.open(PEER, HASH, 'original', () => {
            throw new Error('storage unavailable');
        });
        expect(throwing).toMatchObject({ok: false, code: 'unauthorized'});
        const emptyPrincipal = await reg.open('', HASH, 'original', async () => 'collection:x');
        expect(emptyPrincipal).toMatchObject({ok: false, code: 'unauthorized'});
    });

    it('renews a live lease and rejects unknown, foreign, and expired leases', async () => {
        const ctx = registry([activeGrant]);
        const opened = await ctx.reg.open(PEER, HASH, 'original', ctx.authorize);
        expect(opened.ok).toBe(true);
        if (!opened.ok) return;
        const renewed = await ctx.reg.renew(opened.lease.leaseId, PEER);
        expect(renewed.ok).toBe(true);

        expect(await ctx.reg.renew('missing-lease-id', PEER)).toMatchObject({ok: false, code: 'expired'});
        expect(await ctx.reg.renew(opened.lease.leaseId, 'someone-else')).toMatchObject({ok: false, code: 'expired'});
        expect(ctx.reg.leaseCount()).toBe(0);

        const second = registry([activeGrant]);
        const opened2 = await second.reg.open(PEER, HASH, 'original', second.authorize);
        expect(opened2.ok).toBe(true);
        if (!opened2.ok) return;
        second.now.value += 10 * 60 * 1000;
        expect(await second.reg.renew(opened2.lease.leaseId, PEER)).toMatchObject({ok: false, code: 'expired'});
        expect(second.reg.leaseCount()).toBe(0);
    });

    it('revokes on re-authorization loss and supports selective peer/scope revocation', async () => {
        const ctx = registry([activeGrant]);
        const first = await ctx.reg.open(PEER, HASH, 'original', ctx.authorize);
        const second = await ctx.reg.open(PEER, HASH, 'preview', ctx.authorize);
        expect(first.ok && second.ok).toBe(true);
        if (!first.ok || !second.ok) return;

        const revokedRenew = await ctx.reg.renew(first.lease.leaseId, PEER, async () => null);
        expect(revokedRenew).toMatchObject({ok: false, code: 'revoked'});

        const revokedIds = ctx.reg.revokeForPeer(PEER, 'collection:summer-2026');
        expect(revokedIds).toEqual([second.lease.leaseId]);
        expect(ctx.reg.leaseCount()).toBe(0);

        const ctx2 = registry([activeGrant]);
        const other: MediaStreamScopeGrant = {
            peerPersonId: PEER,
            scopeKey: 'gallery:main',
            status: 'active',
            contentHashes: [HASH],
        };
        const a = await ctx2.reg.open(PEER, HASH, 'original', peer => findAuthorizingScope([activeGrant], peer, HASH));
        const b = await ctx2.reg.open(PEER, HASH, 'original', peer => findAuthorizingScope([other], peer, HASH));
        expect(a.ok && b.ok).toBe(true);
        if (!a.ok || !b.ok) return;
        expect(ctx2.reg.revokeForPeer(PEER, 'gallery:main')).toEqual([b.lease.leaseId]);
        expect(ctx2.reg.activeForPeer(PEER).map(lease => lease.leaseId)).toEqual([a.lease.leaseId]);
        expect(ctx2.reg.revokeForPeer(PEER)).toEqual([a.lease.leaseId]);
    });

    it('closes only the owning peer lease', async () => {
        const {reg, authorize} = registry([activeGrant]);
        const opened = await reg.open(PEER, HASH, 'original', authorize);
        expect(opened.ok).toBe(true);
        if (!opened.ok) return;
        expect(reg.close(opened.lease.leaseId, 'someone-else')).toBe(false);
        expect(reg.close(opened.lease.leaseId, PEER)).toBe(true);
        expect(reg.close(opened.lease.leaseId, PEER)).toBe(false);
    });

    it('rejects malformed wire messages', () => {
        expect(isMediaStreamRequest({type: 'stream-open', contentHash: HASH, role: 'original'})).toBe(true);
        expect(isMediaStreamRequest({type: 'stream-open', contentHash: HASH, role: 'original', preferTranscode: 'h264'})).toBe(true);
        expect(isMediaStreamRequest({type: 'stream-open', contentHash: '', role: 'original'})).toBe(false);
        expect(isMediaStreamRequest({type: 'stream-open', contentHash: HASH, role: 'thumbnail'})).toBe(false);
        expect(isMediaStreamRequest({type: 'stream-open', contentHash: HASH, role: 'original', preferTranscode: 'vp9'})).toBe(false);
        expect(isMediaStreamRequest({type: 'stream-renew', leaseId: 'x'})).toBe(true);
        expect(isMediaStreamRequest({type: 'stream-renew'})).toBe(false);
        expect(isMediaStreamRequest({type: 'stream-close', leaseId: 'x'})).toBe(true);
        expect(isMediaStreamRequest({type: 'stream-revoke', leaseIds: ['a'], reason: 'revoked'})).toBe(true);
        expect(isMediaStreamRequest({type: 'stream-revoke', leaseIds: [], reason: 'revoked'})).toBe(false);
        expect(isMediaStreamRequest({type: 'stream-revoke', leaseIds: ['a'], reason: 'nope'})).toBe(false);
        expect(isMediaStreamRequest({type: 'stream-evil'})).toBe(false);
        expect(isMediaStreamRequest(null)).toBe(false);
    });

    it('sender handler composes open responses and drops the lease when asset resolution fails', async () => {
        const {reg, authorize} = registry([activeGrant]);
        const resolveAsset = vi.fn(async () => ({
            ok: true as const,
            asset: {endpoints: [{kind: 'lan-http' as const, url: 'http://192.168.1.2:0/stream/x'}], mime: 'video/mp4', byteSize: 42, durationMs: 9000},
        }));
        const handler = createLeaseRequestHandler(PEER, {registry: reg, authorize, resolveAsset});
        const response = await handler({type: 'stream-open', contentHash: HASH, role: 'original'});
        expect(response).toMatchObject({ok: true, mime: 'video/mp4', byteSize: 42});
        expect(isStreamOpenSuccess(response)).toBe(true);
        expect(reg.leaseCount()).toBe(1);

        resolveAsset.mockResolvedValueOnce({ok: false as const, code: 'icloud-only' as const, message: 'iCloud only'});
        const failed = await handler({type: 'stream-open', contentHash: HASH, role: 'original'});
        expect(failed).toMatchObject({ok: false, code: 'icloud-only'});
        expect(reg.leaseCount()).toBe(1);

        const denied = await createLeaseRequestHandler('stranger', {registry: reg, authorize, resolveAsset})({
            type: 'stream-open', contentHash: HASH, role: 'original',
        });
        expect(denied).toMatchObject({ok: false, code: 'unauthorized'});

        const malformed = await handler({type: 'stream-open'});
        expect(malformed).toMatchObject({ok: false, code: 'unsupported'});

        const close = await handler({type: 'stream-close', leaseId: 'missing'});
        expect(close).toEqual({ok: true});
    });

    it('revoke handler notifies only on well-formed sender revokes', async () => {
        const seen: Array<{ids: string[]; reason: string}> = [];
        const handler = createRevokeHandler((leaseIds, reason) => {
            seen.push({ids: leaseIds, reason});
        });
        expect(await handler({type: 'stream-revoke', leaseIds: ['a', 'b'], reason: 'revoked'})).toBe(true);
        expect(seen).toEqual([{ids: ['a', 'b'], reason: 'revoked'}]);
        expect(await handler({type: 'stream-open', contentHash: HASH, role: 'original'})).toMatchObject({ok: false});
        expect(seen).toHaveLength(1);
    });

    it('lane service attaches per lane and revokes that peer on lane end', () => {
        const {reg, authorize} = registry([activeGrant]);
        const lanes = new Map<number, {lane: MediaStreamLane; handler?: (message: unknown) => Promise<unknown>}>();
        const source = {
            active: () => [] as MediaStreamLane[],
            onStart: (listener: (lane: MediaStreamLane) => void) => {
                starts.push(listener);
                return () => {};
            },
            onEnd: (listener: (lane: MediaStreamLane) => void) => {
                ends.push(listener);
                return () => {};
            },
        };
        const starts: Array<(lane: MediaStreamLane) => void> = [];
        const ends: Array<(lane: MediaStreamLane) => void> = [];
        const revoked: Array<{connectionId: number; ids: string[]}> = [];
        const service = startMediaStreamLeaseService(source, {
            registry: reg,
            authorize,
            resolveAsset: async () => ({ok: false as const, code: 'busy' as const, message: 'busy'}),
        }, {onLaneRevoked: (lane, ids) => revoked.push({connectionId: lane.connectionId, ids})});

        const lane: MediaStreamLane = {
            connectionId: 7,
            remotePersonId: PEER,
            addService: (id, handler) => {
                expect(id).toBe(FOTOS_MEDIA_STREAM_SERVICE_ID);
                lanes.set(7, {lane, handler});
            },
            removeService: id => {
                expect(id).toBe(FOTOS_MEDIA_STREAM_SERVICE_ID);
                lanes.delete(7);
            },
        };
        starts.forEach(emit => emit(lane));
        expect(lanes.has(7)).toBe(true);
        // Duplicate attach for the same connection is ignored.
        starts.forEach(emit => emit(lane));
        ends.forEach(emit => emit(lane));
        expect(lanes.has(7)).toBe(false);
        service.stop();
    });

    it('lane end drops that peer leases and reports them', async () => {
        const {reg, authorize} = registry([activeGrant]);
        const opened = await reg.open(PEER, HASH, 'original', authorize);
        expect(opened.ok).toBe(true);
        const starts: Array<(lane: MediaStreamLane) => void> = [];
        const ends: Array<(lane: MediaStreamLane) => void> = [];
        const reported: string[][] = [];
        const lane: MediaStreamLane = {
            connectionId: 9,
            remotePersonId: PEER,
            addService: () => {},
            removeService: () => {},
        };
        const service = startMediaStreamLeaseService({
            active: () => [lane],
            onStart: listener => {
                starts.push(listener);
                return () => {};
            },
            onEnd: listener => {
                ends.push(listener);
                return () => {};
            },
        }, {
            registry: reg,
            authorize,
            resolveAsset: async () => ({ok: false as const, code: 'busy' as const, message: 'busy'}),
        }, {onLaneRevoked: (_lane, ids) => reported.push(ids)});
        ends.forEach(emit => emit(lane));
        expect(reported).toHaveLength(1);
        expect(reg.leaseCount()).toBe(0);
        service.stop();
    });

    it('lane end matches by connectionId even when the adapter emits a fresh lane wrapper', async () => {
        const {reg, authorize} = registry([activeGrant]);
        const opened = await reg.open(PEER, HASH, 'original', authorize);
        expect(opened.ok).toBe(true);
        const ends: Array<(lane: MediaStreamLane) => void> = [];
        const reported: string[][] = [];
        const removeService = vi.fn();
        const initialLane: MediaStreamLane = {
            connectionId: 42,
            remotePersonId: PEER,
            addService: () => {},
            removeService,
        };
        const service = startMediaStreamLeaseService({
            active: () => [initialLane],
            onStart: () => () => {},
            onEnd: listener => {
                ends.push(listener);
                return () => {};
            },
        }, {
            registry: reg,
            authorize,
            resolveAsset: async () => ({ok: false as const, code: 'busy' as const, message: 'busy'}),
        }, {onLaneRevoked: (_lane, ids) => reported.push(ids)});

        // Simulate createExpoChumLaneSource building a new wrapper object for onEnd.
        const freshEndWrapper: MediaStreamLane = {
            connectionId: 42,
            remotePersonId: PEER,
            addService: () => {},
            removeService: () => {},
        };
        ends.forEach(emit => emit(freshEndWrapper));

        expect(removeService).toHaveBeenCalledWith(FOTOS_MEDIA_STREAM_SERVICE_ID);
        expect(reported).toHaveLength(1);
        expect(reg.leaseCount()).toBe(0);
        service.stop();
    });

    it('pushStreamRevoke returns false without a sender', async () => {
        const lane: MediaStreamLane = {
            connectionId: 1,
            remotePersonId: PEER,
            addService: () => {},
            removeService: () => {},
        };
        expect(await pushStreamRevoke(lane, ['a'], 'revoked')).toBe(false);
        const failing: MediaStreamLane = {...lane, sendWithOptions: async () => { throw new Error('gone'); }};
        expect(await pushStreamRevoke(failing, ['a'], 'revoked')).toBe(false);
        const okLane: MediaStreamLane = {
            ...lane,
            sendWithOptions: async (_options, type, ...args) => {
                expect(type).toBe(FOTOS_MEDIA_STREAM_SERVICE_ID);
                expect(args).toEqual([{type: 'stream-revoke', leaseIds: ['a'], reason: 'backgrounded'}]);
                return true;
            },
        };
        expect(await pushStreamRevoke(okLane, ['a'], 'backgrounded')).toBe(true);
    });
});
