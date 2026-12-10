import {
  FOTOS_MEDIA_STREAM_SERVICE_ID,
  MEDIA_STREAM_RENEW_INTERVAL_MS,
  MEDIA_STREAM_REQUEST_TIMEOUT_MS,
  createRevokeHandler,
  isStreamOpenSuccess,
  type MediaStreamRevokeReason,
  type MediaStreamRole,
  type StreamEndpoint,
} from '@refinio/fotos.core/media-stream-protocol';

function isPrivateLanIp(hostname: string): boolean {
  const bare = hostname.startsWith('[') && hostname.endsWith(']')
    ? hostname.slice(1, -1)
    : hostname;
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(bare);
  if (ipv4) {
    const octets = ipv4.slice(1).map(Number);
    if (octets.some(octet => octet < 0 || octet > 255)) return false;
    const [b0, b1] = octets;
    if (b0 === 10) return true;                          // 10.0.0.0/8 RFC1918
    if (b0 === 172 && b1 >= 16 && b1 <= 31) return true; // 172.16.0.0/12 RFC1918
    if (b0 === 192 && b1 === 168) return true;           // 192.168.0.0/16 RFC1918
    if (b0 === 169 && b1 === 254) return true;           // 169.254.0.0/16 link-local
    return false;
  }
  const lower = bare.toLowerCase();
  // Reject loopback (::1, localhost) and require IPv6 ULA (fc00::/7) or link-local (fe80::/10).
  if (lower.includes(':')) {
    if (lower === '::1') return false;
    if (/^(fc|fd)[0-9a-f]{2}:/.test(lower)) return true;
    if (/^fe[89ab][0-9a-f]:/.test(lower)) return true;
  }
  return false;
}

/**
 * Fail-closed check for `lan-http` playback URLs received over CHUM.
 * Cleartext `http://` is permitted only to private-LAN IP literals (never
 * `127.0.0.1`/loopback, never public IPs, never arbitrary hostnames).
 */
export function isAllowedLanStreamUrl(rawUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol === 'https:') return true;
  if (parsed.protocol !== 'http:') return false;
  return isPrivateLanIp(parsed.hostname);
}

export interface StreamLeaseConnection {
  readonly connectionId: number;
  sendWithOptions?: (
    options: {responseMode?: string; timeoutMs?: number; signal?: AbortSignal},
    type: number,
    ...args: readonly unknown[]
  ) => Promise<unknown>;
  addService(id: number, handler: (message: unknown) => Promise<unknown>): void;
  removeService(id: number): void;
}

export interface StreamLane {
  readonly connectionId: number;
  readonly instanceId: string;
  readonly peerPersonId: string;
  readonly routePriority?: number;
  readonly connection: StreamLeaseConnection;
}

export interface AcquiredStreamLease {
  leaseId: string;
  token: string;
  endpoints: StreamEndpoint[];
  mime: string;
  byteSize: number;
  durationMs?: number;
  expiresAt: number;
  laneConnectionId: number;
  peerPersonId: string;
  contentHash: string;
  role: MediaStreamRole;
}

export interface MediaStreamClientDeps {
  /** Active authenticated CHUM lanes. */
  listLanes: () => readonly StreamLane[];
  /** True when the lane peer is expected to serve this content (verified share projection). */
  canServe: (peerPersonId: string, contentHash: string) => boolean;
  /** Sender pushed `stream-revoke`, or authorization dropped a lease: tear down playback now. */
  onRevoke: (leaseIds: string[], reason: MediaStreamRevokeReason) => void;
  schedule?: (callback: () => void, ms: number) => unknown;
  cancelScheduled?: (handle: unknown) => void;
  timeoutMs?: number;
  renewIntervalMs?: number;
}

/**
 * Fire TV CHUM stream-lease client (`stream-open` / `stream-renew` /
 * `stream-close`, plus `stream-revoke` reception). Picks the highest-priority
 * connected lane whose peer holds the scope, renews via heartbeat, and drops
 * every lease the moment authorization changes. Fail-closed: no valid lease
 * response, no playback URLs.
 */
export class MediaStreamClient {
  private readonly leases = new Map<string, AcquiredStreamLease>();
  private readonly boundLanes = new Map<number, StreamLeaseConnection>();
  private readonly timeoutMs: number;
  private readonly renewIntervalMs: number;

  constructor(private readonly deps: MediaStreamClientDeps) {
    this.timeoutMs = deps.timeoutMs ?? MEDIA_STREAM_REQUEST_TIMEOUT_MS;
    this.renewIntervalMs = deps.renewIntervalMs ?? MEDIA_STREAM_RENEW_INTERVAL_MS;
  }

  leaseCount(): number {
    return this.leases.size;
  }

  getLease(leaseId: string): AcquiredStreamLease | undefined {
    return this.leases.get(leaseId);
  }

  /** Receive sender `stream-revoke` pushes on one lane. Idempotent per lane. */
  bindLane(connection: StreamLeaseConnection): void {
    if (this.boundLanes.has(connection.connectionId)) return;
    connection.addService(FOTOS_MEDIA_STREAM_SERVICE_ID, createRevokeHandler((leaseIds, reason) => {
      for (const leaseId of leaseIds) this.leases.delete(leaseId);
      this.deps.onRevoke(leaseIds, reason);
    }));
    this.boundLanes.set(connection.connectionId, connection);
  }

  unbindLane(connectionId: number): void {
    const connection = this.boundLanes.get(connectionId);
    if (!connection) return;
    this.boundLanes.delete(connectionId);
    connection.removeService(FOTOS_MEDIA_STREAM_SERVICE_ID);
  }

  private pickLane(contentHash: string): StreamLane {
    const lanes = [...this.deps.listLanes()]
      .filter(lane => lane.connection.sendWithOptions && this.deps.canServe(lane.peerPersonId, contentHash))
      .sort((left, right) => (right.routePriority ?? 0) - (left.routePriority ?? 0)
        || left.connectionId - right.connectionId);
    const lane = lanes[0];
    if (!lane) throw new Error('No connected peer can serve this media');
    return lane;
  }

  private laneFor(lease: AcquiredStreamLease): StreamLane {
    const lane = this.deps.listLanes().find(candidate => candidate.connectionId === lease.laneConnectionId);
    if (!lane?.connection.sendWithOptions) throw new Error('Stream lease connection is unavailable');
    return lane;
  }

  async openStream(contentHash: string, role: MediaStreamRole = 'original'): Promise<AcquiredStreamLease> {
    const lane = this.pickLane(contentHash);
    const response = await lane.connection.sendWithOptions!(
      {responseMode: 'json', timeoutMs: this.timeoutMs},
      FOTOS_MEDIA_STREAM_SERVICE_ID,
      {type: 'stream-open', contentHash, role},
    );
    if (!isStreamOpenSuccess(response)) {
      const code = typeof (response as {code?: unknown} | null)?.code === 'string'
        ? String((response as {code: string}).code)
        : 'unsupported';
      throw new Error(`Stream lease denied (${code})`);
    }
    const lease: AcquiredStreamLease = {
      leaseId: response.leaseId,
      token: response.token,
      endpoints: response.endpoints,
      mime: response.mime,
      byteSize: response.byteSize,
      ...(response.durationMs !== undefined ? {durationMs: response.durationMs} : {}),
      expiresAt: response.expiresAt,
      laneConnectionId: lane.connectionId,
      peerPersonId: lane.peerPersonId,
      contentHash,
      role,
    };
    this.leases.set(lease.leaseId, lease);
    return lease;
  }

  async renewStream(leaseId: string): Promise<number> {
    const lease = this.leases.get(leaseId);
    if (!lease) throw new Error('Unknown stream lease');
    const lane = this.laneFor(lease);
    const response = await lane.connection.sendWithOptions!(
      {responseMode: 'json', timeoutMs: this.timeoutMs},
      FOTOS_MEDIA_STREAM_SERVICE_ID,
      {type: 'stream-renew', leaseId},
    ) as {ok?: unknown; expiresAt?: unknown; code?: unknown};
    if (response?.ok === true && typeof response.expiresAt === 'number') {
      lease.expiresAt = response.expiresAt;
      return lease.expiresAt;
    }
    this.leases.delete(leaseId);
    const code = typeof response?.code === 'string' ? response.code : 'expired';
    throw new Error(`Stream lease ${code === 'revoked' ? 'revoked' : 'expired'}`);
  }

  /** Best-effort `stream-close`: the local lease always drops so playback never outlives Back. */
  async closeStream(leaseId: string): Promise<void> {
    const lease = this.leases.get(leaseId);
    this.leases.delete(leaseId);
    if (!lease) return;
    try {
      const lane = this.deps.listLanes().find(candidate => candidate.connectionId === lease.laneConnectionId);
      await lane?.connection.sendWithOptions?.(
        {responseMode: 'json', timeoutMs: this.timeoutMs},
        FOTOS_MEDIA_STREAM_SERVICE_ID,
        {type: 'stream-close', leaseId},
      );
    } catch {
      // Best effort: the sender-side lease expires on its own TTL.
    }
  }

  /**
   * Fail-closed teardown on authorization arrivals: drop every lease the
   * predicate no longer covers and report the dropped ids for player teardown.
   */
  handleAuthorizationChanged(isStillAuthorized: (lease: AcquiredStreamLease) => boolean): AcquiredStreamLease[] {
    const dropped: AcquiredStreamLease[] = [];
    for (const lease of this.leases.values()) {
      let authorized = false;
      try {
        authorized = isStillAuthorized(lease);
      } catch {
        authorized = false;
      }
      if (!authorized) {
        dropped.push(lease);
        this.leases.delete(lease.leaseId);
      }
    }
    if (dropped.length > 0) {
      this.deps.onRevoke(dropped.map(lease => lease.leaseId), 'revoked');
    }
    return dropped;
  }

  /** Heartbeat renew while playback continues; stops itself on revoke/expiry. */
  startRenewal(leaseId: string, onLost: (leaseId: string, error: Error) => void): () => void {
    const schedule = this.deps.schedule ?? ((callback, ms) => setInterval(callback, ms));
    const cancel = this.deps.cancelScheduled ?? (handle => clearInterval(handle as ReturnType<typeof setInterval>));
    let stopped = false;
    const stop = () => {
      if (stopped) return;
      stopped = true;
      cancel(handle);
    };
    const handle = schedule(() => {
      if (stopped || !this.leases.has(leaseId)) {
        stop();
        return Promise.resolve();
      }
      return this.renewStream(leaseId).catch(error => {
        stop();
        onLost(leaseId, error instanceof Error ? error : new Error(String(error)));
      });
    }, this.renewIntervalMs);
    return stop;
  }
}
