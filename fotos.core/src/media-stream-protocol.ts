/**
 * FotosMediaStreamProtocol -- authenticated on-demand media leases (Phase 1).
 *
 * Fire TV (`fotos.fire`) cannot sync multi-MB video originals over CHUM and
 * cannot push video bytes through the Hermes JS bridge. Instead the TV
 * negotiates a short-lived stream lease with a paired sender
 * (`fotos.expo`, `fotos.headless`) over an already-authenticated ONE CHUM
 * lane, then hands the lease URL + bearer token to native playback
 * (ExoPlayer / `expo-video`), which fetches byte ranges directly from the
 * sender's ephemeral LAN range server.
 *
 * Wire: multiplexed on active CHUM lanes via
 * `connection.addService(FOTOS_MEDIA_STREAM_SERVICE_ID, handler)` and
 * `connection.sendWithOptions({responseMode: 'json', ...}, SERVICE_ID, msg)`,
 * mirroring `LiveStreamSignaling` in `vger.core` (SERVICE_ID `0x4c4956`).
 *
 * Fail-closed authorization: the sender mints a lease only when the
 * requesting `remotePersonId` currently holds a valid, ACTIVE
 * `FotosShareCertificate` for a scope whose manifest contains `contentHash`.
 * Every denial, malformed message, expired lease, or authorizer error resolves
 * to `{ok: false, ...}` -- never to a lease, and never throws across the lane.
 * Revoking a collection must call `revokeForPeer` and push `stream-revoke`
 * so the TV tears down playback synchronously.
 *
 * This module is intentionally dependency-free (no `one.core` imports): lane
 * objects are accepted structurally so `fotos.expo`, `fotos.headless`, and
 * `fotos.fire` can all use it without new package edges. The caller binds the
 * real `ChumSyncOptions.connection` into the structural `MediaStreamLane`.
 */

export const FOTOS_MEDIA_STREAM_SERVICE_ID = 0x465354; // 'FST'

/** Lease lifetime: 5 minutes, renewable while playback continues. */
export const MEDIA_STREAM_LEASE_TTL_MS = 5 * 60 * 1000;

/** TV heartbeat cadence while a leased stream is open. */
export const MEDIA_STREAM_RENEW_INTERVAL_MS = 2 * 60 * 1000;

/** Request timeout for one lease round-trip over CHUM. */
export const MEDIA_STREAM_REQUEST_TIMEOUT_MS = 15_000;

/** 256-bit lease token / lease id, hex-encoded. */
export const MEDIA_STREAM_TOKEN_BYTES = 32;

export type MediaStreamRole = 'original' | 'preview';
export type MediaStreamTranscode = 'h264';
export type MediaStreamRevokeReason = 'revoked' | 'backgrounded';

export type StreamEndpoint =
    | {kind: 'lan-http'; url: string; tlsPinSha256?: string}
    | {kind: 'p2p-range'; peerInstanceId: string; chunkSize: number}; // Phase 1B

export type MediaStreamRequest =
    | {type: 'stream-open'; contentHash: string; role: MediaStreamRole; preferTranscode?: MediaStreamTranscode}
    | {type: 'stream-renew'; leaseId: string}
    | {type: 'stream-close'; leaseId: string}
    | {type: 'stream-revoke'; leaseIds: string[]; reason: MediaStreamRevokeReason};

export type MediaStreamOpenErrorCode =
    | 'unauthorized'
    | 'not-found'
    | 'icloud-only'
    | 'busy'
    | 'unsupported';

export type MediaStreamRenewErrorCode = 'revoked' | 'expired' | 'unsupported';

export type MediaStreamResponse =
    | {
        ok: true;
        leaseId: string;
        endpoints: StreamEndpoint[];
        token: string;
        mime: string;
        byteSize: number;
        durationMs?: number;
        expiresAt: number;
    }
    | {ok: false; code: MediaStreamOpenErrorCode | MediaStreamRenewErrorCode; message: string}
    | {ok: true}; // stream-close acknowledgement

/** Sender-side grant: one ACTIVE certificate + the manifest entries it covers. */
export interface MediaStreamScopeGrant {
    peerPersonId: string;
    /** `${scopeKind}:${scopeId}`, e.g. `collection:summer-2026`. */
    scopeKey: string;
    status: 'active' | 'revoked';
    contentHashes: ReadonlySet<string> | readonly string[];
}

export interface MediaStreamLease {
    leaseId: string;
    token: string;
    peerPersonId: string;
    scopeKey: string;
    contentHash: string;
    role: MediaStreamRole;
    expiresAt: number;
}

export interface MediaStreamRegistryOptions {
    leaseTtlMs?: number;
    now?: () => number;
    randomBytes?: (size: number) => Uint8Array;
}

export type AuthorizeStreamLease = (peerPersonId: string, contentHash: string) => Promise<string | null> | string | null;

const MAX_HASH_LENGTH = 256;
const MAX_ID_LENGTH = 256;

function isNonEmptyString(value: unknown, maxLength: number): value is string {
    return typeof value === 'string' && value.length > 0 && value.length <= maxLength;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null;
}

/**
 * Fail-closed scope check over sender-held share state. Returns the
 * authorizing `scopeKey`, or `null` when the peer must not receive the bytes.
 * Revoked certificates, missing manifests, empty grants, and any structural
 * mismatch all deny -- the caller must treat `null` and thrown errors alike.
 */
export function findAuthorizingScope(
    grants: readonly MediaStreamScopeGrant[],
    peerPersonId: string,
    contentHash: string,
): string | null {
    if (!isNonEmptyString(peerPersonId, MAX_HASH_LENGTH) || !isNonEmptyString(contentHash, MAX_HASH_LENGTH)) {
        return null;
    }
    for (const grant of grants) {
        if (!isRecord(grant)) continue;
        if (grant.status !== 'active') continue;
        if (grant.peerPersonId !== peerPersonId) continue;
        if (!isNonEmptyString(grant.scopeKey, MAX_HASH_LENGTH)) continue;
        const hashes = grant.contentHashes;
        const contains = hashes instanceof Set ? hashes.has(contentHash) : Array.isArray(hashes) && hashes.includes(contentHash);
        if (contains) return grant.scopeKey;
    }
    return null;
}

/** Wire-shape validation for inbound CHUM lease messages. Unknown shapes are rejected. */
export function isMediaStreamRequest(message: unknown): message is MediaStreamRequest {
    if (!isRecord(message) || typeof message.type !== 'string') return false;
    switch (message.type) {
        case 'stream-open':
            return isNonEmptyString(message.contentHash, MAX_HASH_LENGTH)
                && (message.role === 'original' || message.role === 'preview')
                && (message.preferTranscode === undefined || message.preferTranscode === 'h264');
        case 'stream-renew':
        case 'stream-close':
            return isNonEmptyString(message.leaseId, MAX_ID_LENGTH);
        case 'stream-revoke':
            return Array.isArray(message.leaseIds)
                && message.leaseIds.length > 0
                && message.leaseIds.every(id => isNonEmptyString(id, MAX_ID_LENGTH))
                && (message.reason === 'revoked' || message.reason === 'backgrounded');
        default:
            return false;
    }
}

function hexToken(randomBytes: (size: number) => Uint8Array, size: number): string {
    const bytes = randomBytes(size);
    if (bytes.length !== size) throw new Error('Media stream random source returned short bytes');
    return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

function defaultRandomBytes(size: number): Uint8Array {
    const cryptoRef = (globalThis as {crypto?: {getRandomValues?: (array: Uint8Array) => Uint8Array}}).crypto;
    if (!cryptoRef?.getRandomValues) throw new Error('No secure random source for media stream leases');
    return cryptoRef.getRandomValues(new Uint8Array(size));
}

/**
 * Sender-side lease table. Tracks `(peerPersonId, scopeKey, contentHash,
 * expiresAt)` per lease; authorization itself is supplied per open via
 * `AuthorizeStreamLease` so storage lookups stay in the product layer
 * (`FotosMediaStreamService`), while this table stays pure and testable.
 */
export class FotosMediaLeaseRegistry {
    private readonly leases = new Map<string, MediaStreamLease>();
    private readonly leaseTtlMs: number;
    private readonly now: () => number;
    private readonly randomBytes: (size: number) => Uint8Array;

    constructor(options?: MediaStreamRegistryOptions) {
        const ttl = options?.leaseTtlMs ?? MEDIA_STREAM_LEASE_TTL_MS;
        if (!Number.isSafeInteger(ttl) || ttl < 1) throw new Error('Media stream lease TTL must be a positive integer');
        this.leaseTtlMs = ttl;
        this.now = options?.now ?? Date.now;
        this.randomBytes = options?.randomBytes ?? defaultRandomBytes;
    }

    leaseCount(): number {
        return this.leases.size;
    }

    /** Look up one currently live lease by id (returns undefined when unknown or expired). */
    getLease(leaseId: string): MediaStreamLease | undefined {
        if (!isNonEmptyString(leaseId, MAX_ID_LENGTH)) return undefined;
        const lease = this.leases.get(leaseId);
        if (!lease || lease.expiresAt <= this.now()) return undefined;
        return lease;
    }

    /** Mint a lease after `authorize` resolves the authorizing scope. Fail-closed: deny on any error. */
    async open(
        peerPersonId: string,
        contentHash: string,
        role: MediaStreamRole,
        authorize: AuthorizeStreamLease,
    ): Promise<{ok: true; lease: MediaStreamLease} | {ok: false; code: 'unauthorized'; message: string}> {
        if (!isNonEmptyString(peerPersonId, MAX_HASH_LENGTH) || !isNonEmptyString(contentHash, MAX_HASH_LENGTH)) {
            return {ok: false, code: 'unauthorized', message: 'Invalid lease principal'};
        }
        if (role !== 'original' && role !== 'preview') {
            return {ok: false, code: 'unauthorized', message: 'Invalid lease role'};
        }
        let scopeKey: string | null;
        try {
            scopeKey = await authorize(peerPersonId, contentHash);
        } catch {
            scopeKey = null;
        }
        if (!isNonEmptyString(scopeKey, MAX_HASH_LENGTH)) {
            return {ok: false, code: 'unauthorized', message: 'No active share scope covers this media'};
        }
        const now = this.now();
        let leaseId = hexToken(this.randomBytes, MEDIA_STREAM_TOKEN_BYTES);
        for (let attempt = 0; attempt < 3 && this.leases.has(leaseId); attempt += 1) {
            leaseId = hexToken(this.randomBytes, MEDIA_STREAM_TOKEN_BYTES);
        }
        if (this.leases.has(leaseId)) throw new Error('Media stream lease id collision');
        const lease: MediaStreamLease = {
            leaseId,
            token: hexToken(this.randomBytes, MEDIA_STREAM_TOKEN_BYTES),
            peerPersonId,
            scopeKey,
            contentHash,
            role,
            expiresAt: now + this.leaseTtlMs,
        };
        this.leases.set(lease.leaseId, lease);
        return {ok: true, lease};
    }

    /** Extend a live lease bound to the same lane peer. Unknown/foreign/expired leases stay denied. */
    renew(
        leaseId: string,
        peerPersonId: string,
        reauthorize?: AuthorizeStreamLease,
    ): Promise<{ok: true; expiresAt: number} | {ok: false; code: 'revoked' | 'expired'; message: string}> {
        return (async () => {
            const lease = isNonEmptyString(leaseId, MAX_ID_LENGTH) ? this.leases.get(leaseId) : undefined;
            if (!lease || lease.peerPersonId !== peerPersonId || lease.expiresAt <= this.now()) {
                if (lease) this.leases.delete(lease.leaseId);
                return {ok: false as const, code: 'expired' as const, message: 'Unknown or expired lease'};
            }
            if (reauthorize) {
                let scopeKey: string | null = null;
                try {
                    scopeKey = await reauthorize(lease.peerPersonId, lease.contentHash);
                } catch {
                    scopeKey = null;
                }
                if (scopeKey !== lease.scopeKey) {
                    this.leases.delete(lease.leaseId);
                    return {ok: false as const, code: 'revoked' as const, message: 'Share authorization changed'};
                }
            }
            lease.expiresAt = this.now() + this.leaseTtlMs;
            return {ok: true as const, expiresAt: lease.expiresAt};
        })();
    }

    /** Release one lease. Returns false for unknown or foreign leases (still fail-closed). */
    close(leaseId: string, peerPersonId: string): boolean {
        const lease = isNonEmptyString(leaseId, MAX_ID_LENGTH) ? this.leases.get(leaseId) : undefined;
        if (!lease || lease.peerPersonId !== peerPersonId) return false;
        this.leases.delete(leaseId);
        return true;
    }

    activeForPeer(peerPersonId: string): MediaStreamLease[] {
        const now = this.now();
        return [...this.leases.values()].filter(lease => lease.peerPersonId === peerPersonId && lease.expiresAt > now);
    }

    /**
     * Revoke leases after a certificate/scope change. With `scopeKey`, only
     * leases minted under that scope drop; without it, every lease of the
     * peer drops (peer disconnect / full unshare). Returns revoked ids for
     * the `stream-revoke` push.
     */
    revokeForPeer(peerPersonId: string, scopeKey?: string): string[] {
        const revoked: string[] = [];
        for (const lease of this.leases.values()) {
            if (lease.peerPersonId !== peerPersonId) continue;
            if (scopeKey !== undefined && lease.scopeKey !== scopeKey) continue;
            revoked.push(lease.leaseId);
            this.leases.delete(lease.leaseId);
        }
        return revoked;
    }

    pruneExpired(): number {
        const now = this.now();
        let pruned = 0;
        for (const lease of this.leases.values()) {
            if (lease.expiresAt <= now) {
                this.leases.delete(lease.leaseId);
                pruned += 1;
            }
        }
        return pruned;
    }
}

/** Structural lane: bind a real `ChumSyncOptions.connection` into this shape. */
export interface MediaStreamLane {
    readonly connectionId: number;
    readonly remotePersonId: string;
    readonly remoteInstanceId?: string;
    addService(id: number, handler: (message: unknown) => Promise<unknown>): void;
    removeService(id: number): void;
    sendWithOptions?: (
        options: {responseMode?: 'json'; timeoutMs?: number; signal?: AbortSignal},
        type: number,
        ...args: readonly unknown[]
    ) => Promise<unknown>;
}

export interface LeaseAssetResolution {
    endpoints: StreamEndpoint[];
    mime: string;
    byteSize: number;
    durationMs?: number;
}

export type LeaseAssetErrorCode = 'not-found' | 'icloud-only' | 'busy' | 'unsupported';

export interface MediaStreamServiceDeps {
    registry: FotosMediaLeaseRegistry;
    authorize: AuthorizeStreamLease;
    resolveAsset: (
        contentHash: string,
        role: MediaStreamRole,
        lease: MediaStreamLease,
    ) => Promise<{ok: true; asset: LeaseAssetResolution} | {ok: false; code: LeaseAssetErrorCode; message: string}>;
}

/**
 * Lifecycle notices for the sender product layer (`FotosMediaStreamService`).
 * `onOpened` fires after a grant so the sender can serve the lease token
 * over its loopback range server; `onClosed` fires whenever a lease stops
 * being live (close, failed renew) so the token and listener are revoked.
 */
export interface MediaStreamServiceEvents {
    onOpened?: (lease: MediaStreamLease) => void;
    onClosed?: (leaseId: string, peerPersonId: string) => void;
}

/**
 * Per-lane CHUM handler for the sender. Closes over the lane's authenticated
 * `remotePersonId` (never trusts a peer id carried in the message body).
 * Network-malformed input yields `{ok: false}`, never a throw.
 */
export function createLeaseRequestHandler(
    lanePersonId: string,
    deps: MediaStreamServiceDeps,
    events?: MediaStreamServiceEvents,
): (message: unknown) => Promise<MediaStreamResponse> {
    return async (message: unknown): Promise<MediaStreamResponse> => {
        if (!isMediaStreamRequest(message)) {
            return {ok: false, code: 'unsupported', message: 'Unknown stream message'};
        }
        switch (message.type) {
            case 'stream-open': {
                const opened = await deps.registry.open(lanePersonId, message.contentHash, message.role, deps.authorize);
                if (!opened.ok) return {ok: false, code: 'unauthorized', message: opened.message};
                const resolved = await deps.resolveAsset(message.contentHash, message.role, opened.lease);
                if (!resolved.ok) {
                    deps.registry.close(opened.lease.leaseId, lanePersonId);
                    return {ok: false, code: resolved.code, message: resolved.message};
                }
                try {
                    events?.onOpened?.(opened.lease);
                } catch {
                    deps.registry.close(opened.lease.leaseId, lanePersonId);
                    return {ok: false, code: 'busy', message: 'Stream endpoint unavailable'};
                }
                return {
                    ok: true,
                    leaseId: opened.lease.leaseId,
                    endpoints: resolved.asset.endpoints,
                    token: opened.lease.token,
                    mime: resolved.asset.mime,
                    byteSize: resolved.asset.byteSize,
                    ...(resolved.asset.durationMs !== undefined ? {durationMs: resolved.asset.durationMs} : {}),
                    expiresAt: opened.lease.expiresAt,
                };
            }
            case 'stream-renew': {
                const renewed = await deps.registry.renew(message.leaseId, lanePersonId);
                if (!renewed.ok) events?.onClosed?.(message.leaseId, lanePersonId);
                return renewed;
            }
            case 'stream-close': {
                deps.registry.close(message.leaseId, lanePersonId);
                events?.onClosed?.(message.leaseId, lanePersonId);
                return {ok: true};
            }
            case 'stream-revoke':
                // Revokes flow sender -> TV only; a TV must never revoke the sender.
                return {ok: false, code: 'unsupported', message: 'Revokes originate from the sender'};
        }
    };
}

/** TV-side handler: sender pushes `stream-revoke`; returns true when handled. */
export function createRevokeHandler(onRevoke: (leaseIds: string[], reason: MediaStreamRevokeReason) => void) {
    return async (message: unknown): Promise<MediaStreamResponse | boolean> => {
        if (!isMediaStreamRequest(message) || message.type !== 'stream-revoke') {
            return {ok: false, code: 'unsupported', message: 'Unknown stream message'};
        }
        onRevoke([...message.leaseIds], message.reason);
        return true;
    };
}

export interface MediaStreamLaneSource<TLane extends MediaStreamLane> {
    active(): readonly TLane[];
    onStart(listener: (lane: TLane) => void): () => void;
    onEnd(listener: (lane: TLane) => void): () => void;
}

/**
 * Sender-side lane manager mirroring `startLiveStreamSignaling`: registers
 * `FOTOS_MEDIA_STREAM_SERVICE_ID` on every authenticated lane, drops it on
 * lane end, and revokes the lane peer's leases when the lane closes so a
 * disconnected TV holds no live lease. `stream-revoke` delivery itself stays
 * with the caller (it owns the endpoint list); `onLaneRevoked` reports the
 * dropped ids per closed lane.
 */
export function startMediaStreamLeaseService<TLane extends MediaStreamLane>(
    lanes: MediaStreamLaneSource<TLane>,
    deps: MediaStreamServiceDeps,
    events?: {
        onLaneRevoked?: (lane: TLane, leaseIds: string[]) => void;
    } & MediaStreamServiceEvents,
): {stop(): void} {
    const attached = new Map<number, TLane>();
    const add = (lane: TLane) => {
        if (!lane || attached.has(lane.connectionId)) return;
        if (!isNonEmptyString(lane.remotePersonId, MAX_HASH_LENGTH)) return;
        lane.addService(FOTOS_MEDIA_STREAM_SERVICE_ID, createLeaseRequestHandler(lane.remotePersonId, deps, events));
        attached.set(lane.connectionId, lane);
    };
    const remove = (lane: TLane) => {
        if (!lane) return;
        const current = attached.get(lane.connectionId);
        if (!current) return;
        attached.delete(lane.connectionId);
        try {
            current.removeService(FOTOS_MEDIA_STREAM_SERVICE_ID);
        } finally {
            const revoked = deps.registry.revokeForPeer(current.remotePersonId);
            if (revoked.length > 0) events?.onLaneRevoked?.(current, revoked);
        }
    };
    const stopStart = lanes.onStart(add);
    const stopEnd = lanes.onEnd(remove);
    try {
        for (const lane of lanes.active()) add(lane);
    } catch (error) {
        stopStart();
        stopEnd();
        throw error;
    }
    return {
        stop() {
            stopStart();
            stopEnd();
            for (const lane of [...attached.values()]) remove(lane);
        },
    };
}

/** Push a `stream-revoke` to one lane. Returns false when the lane cannot send. */
export async function pushStreamRevoke(
    lane: MediaStreamLane,
    leaseIds: string[],
    reason: MediaStreamRevokeReason,
): Promise<boolean> {
    if (!lane.sendWithOptions || leaseIds.length === 0) return false;
    try {
        const result = await lane.sendWithOptions(
            {responseMode: 'json', timeoutMs: MEDIA_STREAM_REQUEST_TIMEOUT_MS},
            FOTOS_MEDIA_STREAM_SERVICE_ID,
            {type: 'stream-revoke', leaseIds, reason},
        );
        return result === true;
    } catch {
        return false;
    }
}

/** Validate a `stream-open` success response before handing URLs to native playback. Fail-closed on any shape drift. */
export function isStreamOpenSuccess(response: unknown): response is Extract<MediaStreamResponse, {ok: true; leaseId: string}> {
    if (!isRecord(response) || response.ok !== true) return false;
    if (!isNonEmptyString(response.leaseId, MAX_ID_LENGTH)) return false;
    if (!isNonEmptyString(response.token, MAX_ID_LENGTH)) return false;
    if (!isNonEmptyString(response.mime, MAX_HASH_LENGTH)) return false;
    if (typeof response.byteSize !== 'number' || !Number.isSafeInteger(response.byteSize) || response.byteSize < 1) {
        return false;
    }
    if (typeof response.expiresAt !== 'number' || !Number.isFinite(response.expiresAt)) return false;
    if (!Array.isArray(response.endpoints) || response.endpoints.length === 0) return false;
    return (response.endpoints as unknown[]).every(endpoint => {
        if (!isRecord(endpoint)) return false;
        if (endpoint.kind === 'lan-http') return isNonEmptyString(endpoint.url, 2048);
        if (endpoint.kind === 'p2p-range') {
            return isNonEmptyString(endpoint.peerInstanceId, MAX_HASH_LENGTH)
                && typeof endpoint.chunkSize === 'number'
                && Number.isSafeInteger(endpoint.chunkSize)
                && (endpoint.chunkSize as number) > 0;
        }
        return false;
    });
}
