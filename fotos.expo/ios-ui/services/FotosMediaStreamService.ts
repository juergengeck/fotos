/**
 * FotosMediaStreamService (sender side).
 *
 * Runs on the device holding the originals (`fotos.expo`). It binds the
 * shared lease protocol (`@refinio/fotos.core/media-stream-protocol`) to
 * authenticated CHUM lanes, resolves asset bytes through the owning adapter,
 * and serves them over the loopback range server
 * (`@refinio/fotos.core/range-server`).
 *
 * Single token space: the auth lease token minted by `FotosMediaLeaseRegistry`
 * is also the HTTP bearer. The sender copies the auth expiry into its HTTP
 * lease record, so the effective lifetime is `min(auth lease, HTTP lease)` by
 * construction, and every close path revokes both layers together.
 *
 * Byte reads serve the original resolved at open (held per live lease,
 * dropped on revoke): a revoked lease serves no further bytes. The native
 * socket layer pages `readBytes` in bounded chunks; withdrawal of the
 * underlying asset is enforced via share-revoke fan-out plus the lease TTL.
 */
import {
    FotosMediaLeaseRegistry,
    isStreamOpenSuccess,
    pushStreamRevoke,
    startMediaStreamLeaseService,
    type AuthorizeStreamLease,
    type LeaseAssetErrorCode,
    type MediaStreamLane,
    type MediaStreamLaneSource,
    type MediaStreamLease,
    type MediaStreamRole,
    type StreamEndpoint,
} from '@refinio/fotos.core/media-stream-protocol';
import {
    isLeaseTokenFormat,
    type RangeLease,
    type RangeServerNativeContract,
    type RangeServerStore,
    type ReadBytes,
} from '@refinio/fotos.core/range-server';
import type {FotosEntry} from '@refinio/fotos.core';

export interface FotosMediaStreamLaneSource<TLane extends MediaStreamLane>
    extends MediaStreamLaneSource<TLane> {}

export interface FotosMediaStreamOriginal {
    /** Local file URI for native zero-copy range streaming (preferred for videos). */
    fileUri?: string;
    /** In-memory byte fallback (tests or small non-file blobs). */
    bytes?: () => Promise<Uint8Array>;
    mime: string;
    byteSize: number;
    /** Optional cleanup invoked after the native listener revokes this lease. */
    cleanup?: () => void;
}

export interface FotosMediaStreamServiceDeps {
    /** Authenticated CHUM lanes to paired peers (e.g. Fire TV). */
    lanes: MediaStreamLaneSource<MediaStreamLane>;
    /**
     * Authorize one open: return the stable scope key covering
     * (`peerPersonId`, `contentHash`), or null to deny. Renewals compare the
     * returned key, so withdrawing a share must change it.
     */
    authorize: AuthorizeStreamLease;
    /** Load the shared entry; undefined when unknown. */
    findEntry: (contentHash: string) => Promise<FotosEntry | undefined>;
    /**
     * Resolve verified original bytes (device BLOB or PhotoKit `originalFile`
     * checked against the content hash). Must throw when unavailable.
     */
    resolveOriginal: (entry: FotosEntry) => Promise<FotosMediaStreamOriginal>;
    /** Loopback range server (native glue, or a memory fake in tests). */
    rangeServer: RangeServerNativeContract;
    now?: () => number;
}

interface ServedLease {
    leaseId: string;
    token: string;
    port: number;
    fileUri?: string;
    loadBytes?: () => Promise<Uint8Array>;
    cleanup?: () => void;
    mime: string;
    byteSize: number;
    createdAt: number;
}

/**
 * Sender-side media stream service. `start` binds the lease handler to the
 * lanes; `stop` unbinds and revokes every outstanding lease. All denials are
 * fail-closed: unknown lanes, unshared content, and missing originals yield
 * `{ok: false}`, never a lease.
 */
export class FotosMediaStreamService {
    private readonly registry: FotosMediaLeaseRegistry;
    private readonly served = new Map<string, ServedLease>();
    private stopLanes?: () => void;
    private started = false;

    constructor(private readonly deps: FotosMediaStreamServiceDeps) {
        if (!deps.lanes || !deps.authorize || !deps.findEntry || !deps.resolveOriginal || !deps.rangeServer) {
            throw new Error('FotosMediaStreamService requires lanes, authorization, entry lookup, original resolution and a range server');
        }
        this.registry = new FotosMediaLeaseRegistry({now: deps.now});
    }

    private liveServed(token: string): {served: ServedLease; expiresAt: number} | undefined {
        const served = this.served.get(token);
        if (!served) return undefined;
        const lease = this.registry.getLease(served.leaseId);
        if (!lease || lease.token !== token) return undefined;
        return {served, expiresAt: lease.expiresAt};
    }

    /** Lease store for the native socket layer (`handleRequestHead`). */
    readonly httpStore: RangeServerStore = {
        findLease: (token: string): RangeLease | undefined => {
            const live = this.liveServed(token);
            if (!live) return undefined;
            return {
                token: live.served.token,
                byteSize: live.served.byteSize,
                mime: live.served.mime,
                createdAt: live.served.createdAt,
                expiresAt: live.expiresAt,
                revoked: false,
            };
        },
    };

    /**
     * Resolve the local file URI for a live lease so the native range server
     * can stream `[start, end]` directly from disk without crossing JS.
     */
    readonly resolveFileUri = (token: string): string | undefined => {
        const live = this.liveServed(token);
        if (!live) return undefined;
        return live.served.fileUri;
    };

    /**
     * Slice reader for the native socket layer. The token is the capability:
     * unknown, expired, or revoked leases throw instead of serving bytes.
     */
    readonly readBytes: ReadBytes = async (token: string, start: number, endInclusive: number) => {
        const live = this.liveServed(token);
        if (!live) throw new Error('Stream lease is unknown or expired');
        const {served} = live;
        if (!Number.isInteger(start) || !Number.isInteger(endInclusive)
            || start < 0 || endInclusive < start || endInclusive >= served.byteSize) {
            throw new RangeError(`slice [${start}, ${endInclusive}] out of bounds (size ${served.byteSize})`);
        }
        if (!served.loadBytes) throw new Error('Stream original is file-backed only');
        const bytes = await served.loadBytes();
        if (bytes.byteLength < served.byteSize) throw new Error('Stream original is unavailable');
        return bytes.subarray(start, endInclusive + 1);
    };

    /** Bind the lease handler to authenticated CHUM lanes. */
    start(): void {
        if (this.started) throw new Error('FotosMediaStreamService is already started');
        this.started = true;
        const service = startMediaStreamLeaseService(
            this.deps.lanes,
            {
                registry: this.registry,
                authorize: this.deps.authorize,
                resolveAsset: (contentHash, role, lease) => this.resolveAsset(contentHash, role, lease),
            },
            {
                onClosed: leaseId => {
                    void this.revokeServed(leaseId);
                },
                onLaneRevoked: (_lane, leaseIds) => {
                    for (const leaseId of leaseIds) void this.revokeServed(leaseId);
                },
            },
        );
        this.stopLanes = () => service.stop();
    }

    /**
     * Unbind the lanes and revoke every outstanding lease. Returns revoked
     * lease ids. No `stream-revoke` is pushed (lanes are already unbound);
     * receivers learn via failed renewal, bounded by the lease TTL.
     */
    async stop(): Promise<string[]> {
        const before = [...new Set([...this.served.values()].map(served => served.leaseId))];
        this.stopLanes?.();
        this.stopLanes = undefined;
        this.started = false;
        const after = await this.revokeAll();
        return [...new Set([...before, ...after])];
    }

    get activeLeaseCount(): number {
        return this.served.size;
    }

    /**
     * Revoke every lease held by one peer (e.g. after a share revoke) and push
     * `stream-revoke` so the TV tears down playback synchronously.
     */
    async revokeForPeer(peerPersonId: string, scopeKey?: string): Promise<string[]> {
        const revoked = this.registry.revokeForPeer(peerPersonId, scopeKey);
        for (const leaseId of revoked) await this.revokeServed(leaseId);
        if (revoked.length > 0) {
            const lane = this.deps.lanes.active().find(candidate => candidate.remotePersonId === peerPersonId);
            if (lane) await pushStreamRevoke(lane, revoked, 'revoked');
        }
        return revoked;
    }

    private async resolveAsset(
        contentHash: string,
        _role: MediaStreamRole,
        lease: MediaStreamLease,
    ): Promise<{ok: true; asset: {endpoints: StreamEndpoint[]; mime: string; byteSize: number}} | {ok: false; code: LeaseAssetErrorCode; message: string}> {
        let entry: FotosEntry | undefined;
        try {
            entry = await this.deps.findEntry(contentHash);
        } catch {
            entry = undefined;
        }
        if (!entry) return {ok: false, code: 'not-found', message: 'Fotos entry is unknown'};
        let original: FotosMediaStreamOriginal;
        try {
            original = await this.deps.resolveOriginal(entry);
        } catch {
            return {ok: false, code: 'icloud-only', message: 'Fotos original is unavailable'};
        }
        if (!original || original.byteSize < 1 || (!original.fileUri && !original.bytes)) {
            original?.cleanup?.();
            return {ok: false, code: 'unsupported', message: 'Fotos original is empty'};
        }
        let served: {port: number; url: string};
        try {
            served = await this.deps.rangeServer.serve(lease.token, original.mime, original.byteSize);
        } catch {
            original.cleanup?.();
            return {ok: false, code: 'busy', message: 'Stream endpoint unavailable'};
        }
        this.served.set(lease.token, {
            leaseId: lease.leaseId,
            token: lease.token,
            port: served.port,
            fileUri: original.fileUri,
            loadBytes: original.bytes,
            cleanup: original.cleanup,
            mime: original.mime,
            byteSize: original.byteSize,
            createdAt: this.deps.now?.() ?? Date.now(),
        });
        return {ok: true, asset: {endpoints: [{kind: 'lan-http', url: served.url}], mime: original.mime, byteSize: original.byteSize}};
    }

    private async revokeServed(leaseId: string): Promise<void> {
        for (const [token, served] of this.served) {
            if (served.leaseId !== leaseId) continue;
            this.served.delete(token);
            try {
                await this.deps.rangeServer.revoke(served.port);
            } catch {
                // Best effort: the token is already dropped, so no further bytes serve.
            } finally {
                try {
                    served.cleanup?.();
                } catch {
                    // Best effort temporary file cleanup.
                }
            }
        }
    }

    private async revokeAll(): Promise<string[]> {
        const ids = [...this.served.values()].map(served => served.leaseId);
        for (const leaseId of new Set(ids)) await this.revokeServed(leaseId);
        this.registry.pruneExpired();
        return [...new Set(ids)];
    }
}

/** Validate a grant before handing its URL to native playback. Fail-closed on any shape drift. */
export function isStreamGrantPlayable(response: unknown): response is {ok: true; leaseId: string; token: string; endpoints: StreamEndpoint[]; mime: string; byteSize: number; expiresAt: number} {
    if (!isStreamOpenSuccess(response)) return false;
    if (!isLeaseTokenFormat(response.token)) return false;
    return response.endpoints.some(endpoint => endpoint.kind === 'lan-http');
}
