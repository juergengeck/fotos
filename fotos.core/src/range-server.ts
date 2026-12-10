/**
 * Ephemeral HTTP/1.1 byte-range server core (pure: no I/O, no native imports).
 *
 * Purpose: let a platform player (ExoPlayer on Fire TV / Android, AVPlayer on
 * iOS) stream a photo original or video that lives in ONE encrypted storage
 * or behind a device-local locator (`phasset` / `media-store`) without ever
 * writing a full decrypted copy to disk. The native socket layer serves only
 * the requested byte slice, read on demand through `readBytes`.
 *
 * Native socket layer (thin glue, NOT in this file)
 * -------------------------------------------------
 * iOS (`Network.framework`): `NWListener(using: .tcp, on: .init("127.0.0.1",
 * port: 0))`, Bonjour off. Per connection `receive(minimumIncompleteLength: 1,
 * maximumLength: 65536)` until `\r\n\r\n`, then call `handleRequestHead` in
 * this file and `send(content: head)` followed by chunked `send(content:)`
 * from `readBytes(start, end)`. `cancel()` the listener when the last lease
 * is revoked; never `bind(to:)` a fixed port.
 * Android (`java.net`): `ServerSocket(0, 0,
 * InetAddress.getByName("127.0.0.1"))`, `setSoTimeout(5000)`, one thread per
 * connection. Read the head with a bounded buffer (fail closed past 64 KiB),
 * call `handleRequestHead`, write the head bytes, then stream `readBytes`
 * slices. `close()` the socket when the last lease is revoked.
 *
 * Security model
 * --------------
 * - Loopback only: the socket layer binds `127.0.0.1`, never `0.0.0.0`.
 * - Per-lease 256-bit bearer tokens (`newLeaseToken`): presented either as
 *   the `lease` query parameter or the `x-lease-token` header, compared in
 *   constant time. A missing or unknown token is 404 (not 403, to avoid
 *   confirming which paths exist).
 * - Leases are ephemeral: revoked explicitly (`revokeLease`) or by expiry
 *   (`expiresAt`, defaulting to `createdAt + LEASE_TTL_MS`); a revoked lease
 *   answers 410 Gone.
 * - Two lifetimes coexist by design: the CHUM stream-lease registry
 *   (`MEDIA_STREAM_LEASE_TTL_MS`, 5 min, renewed by heartbeat) is the
 *   authorization gate, and the HTTP lease is an upper bound for one
 *   playback. Effective lifetime is `min(auth lease, HTTP lease)`: the
 *   sender passes the auth TTL as `ttlMs` at `issueLease` time and calls
 *   `revokeLease` on `stream-close` / `stream-revoke` / lane close.
 * - Zero full-file copies: this module never holds media bytes. The socket
 *   layer reads exactly `[start, end]` via the injected `readBytes` slice
 *   reader, ideally in bounded chunks (e.g. 64 KiB).
 */

export const LEASE_TOKEN_BYTES = 32;
export const LEASE_TOKEN_HEX_LENGTH = LEASE_TOKEN_BYTES * 2;
/** A lease lives at most 30 minutes; players re-request per item anyway. */
export const LEASE_TTL_MS = 30 * 60 * 1000;
export const RANGE_SERVER_MAX_HEAD_BYTES = 64 * 1024;

export type RandomBytes = (length: number) => Uint8Array;

const defaultRandomBytes: RandomBytes = length => {
  const cryptoRef = (globalThis as {crypto?: {getRandomValues?: (array: Uint8Array) => Uint8Array}}).crypto;
  if (!cryptoRef?.getRandomValues) {
    throw new Error('range-server requires globalThis.crypto.getRandomValues (or an injected RandomBytes)');
  }
  return cryptoRef.getRandomValues(new Uint8Array(length));
};

const HEX_BYTE = (byte: number): string => byte.toString(16).padStart(2, '0');

/** 256-bit token rendered as 64 lowercase hex characters. */
export function newLeaseToken(randomBytes: RandomBytes = defaultRandomBytes): string {
  const bytes = randomBytes(LEASE_TOKEN_BYTES);
  if (bytes.length !== LEASE_TOKEN_BYTES) {
    throw new Error(`range-server expected ${LEASE_TOKEN_BYTES} random bytes, got ${bytes.length}`);
  }
  let token = '';
  for (const byte of bytes) token += HEX_BYTE(byte);
  return token;
}

export function isLeaseTokenFormat(token: string): boolean {
  return token.length === LEASE_TOKEN_HEX_LENGTH && /^[0-9a-f]+$/.test(token);
}

/** Constant-time bearer comparison: never early-out on content. */
export function leaseTokenEquals(left: string, right: string): boolean {
  if (!isLeaseTokenFormat(left) || !isLeaseTokenFormat(right)) return false;
  let diff = 0;
  for (let index = 0; index < LEASE_TOKEN_HEX_LENGTH; index++) {
    diff |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return diff === 0;
}

export interface RangeLease {
  token: string;
  /** Exact media byte size; ranges clamp against this, never guessed. */
  byteSize: number;
  mime: string;
  createdAt: number;
  /**
   * Absolute expiry epoch ms. Defaults to `createdAt + LEASE_TTL_MS`.
   * Senders aligning with the CHUM stream-lease registry pass its TTL here
   * so the HTTP lease never outlives the authorization gate.
   */
  expiresAt: number;
  revoked: boolean;
}

export function issueLease(
  byteSize: number,
  mime: string,
  options?: {now?: number; randomBytes?: RandomBytes; ttlMs?: number},
): RangeLease {
  if (!Number.isInteger(byteSize) || byteSize < 0) {
    throw new Error(`range-server cannot lease an unknown media size: ${String(byteSize)}`);
  }
  if (!mime.includes('/')) throw new Error(`range-server cannot lease an empty mime type`);
  const ttlMs = options?.ttlMs ?? LEASE_TTL_MS;
  if (!Number.isSafeInteger(ttlMs) || ttlMs < 1) {
    throw new Error(`range-server cannot lease with a non-positive TTL: ${String(options?.ttlMs)}`);
  }
  const createdAt = options?.now ?? Date.now();
  return {token: newLeaseToken(options?.randomBytes),
    byteSize, mime, createdAt, expiresAt: createdAt + ttlMs, revoked: false};
}

export function isLeaseLive(lease: RangeLease, now: number = Date.now()): boolean {
  const expiresAt = Number.isSafeInteger(lease.expiresAt)
    ? lease.expiresAt
    : lease.createdAt + LEASE_TTL_MS;
  return !lease.revoked && now <= expiresAt;
}

export interface ParsedRequestHead {
  method: string;
  target: string;
  version: string;
  headers: Map<string, string>;
}

/** Minimal HTTP/1.1 request-head parser for the bounded socket-layer buffer. */
export function parseRequestHead(head: string): ParsedRequestHead | undefined {
  const lines = head.split('\r\n');
  const [method, target, version] = (lines[0] ?? '').split(' ');
  if (!method || !target || version !== 'HTTP/1.1') return undefined;
  const headers = new Map<string, string>();
  for (const line of lines.slice(1)) {
    if (line === '') break;
    const colon = line.indexOf(':');
    if (colon <= 0) return undefined;
    headers.set(line.slice(0, colon).trim().toLowerCase(), line.slice(colon + 1).trim());
  }
  return {method: method.toUpperCase(), target, version, headers};
}

/** Bearer token from `?lease=` or the `x-lease-token` header. */
export function extractLeaseToken(request: ParsedRequestHead): string | undefined {
  const query = request.target.includes('?') ? request.target.split('?')[1] : '';
  for (const pair of query.split('&')) {
    const [key, value = ''] = pair.split('=');
    if (key === 'lease' && value.length > 0) return decodeURIComponent(value);
  }
  return request.headers.get('x-lease-token');
}

export type RangeResolution =
  | {kind: 'range'; start: number; end: number}
  | {kind: 'invalid'}
  | {kind: 'unsatisfiable'};

/**
 * RFC 9110 single-range resolution against an exact `byteSize`.
 * Multi-range requests serve their first range; multipart bodies are
 * intentionally unsupported (players send single ranges).
 */
export function parseRangeHeader(value: string, byteSize: number): RangeResolution {
  const trimmed = value.trim();
  if (!trimmed.toLowerCase().startsWith('bytes=')) return {kind: 'invalid'};
  const first = trimmed.slice('bytes='.length).split(',')[0]?.trim() ?? '';
  const dash = first.indexOf('-');
  if (dash < 0) return {kind: 'invalid'};
  const startText = first.slice(0, dash).trim();
  const endText = first.slice(dash + 1).trim();
  if (!/^\d*$/.test(startText) || !/^\d*$/.test(endText)) return {kind: 'invalid'};

  if (startText === '') {
    // Suffix range: last N bytes.
    const suffix = Number(endText);
    if (endText === '' || !Number.isSafeInteger(suffix) || suffix <= 0) return {kind: 'invalid'};
    if (byteSize === 0) return {kind: 'unsatisfiable'};
    const start = Math.max(0, byteSize - suffix);
    return {kind: 'range', start, end: byteSize - 1};
  }
  const start = Number(startText);
  if (!Number.isSafeInteger(start)) return {kind: 'invalid'};
  if (start >= byteSize) return {kind: 'unsatisfiable'};
  if (endText === '') return {kind: 'range', start, end: byteSize - 1};
  const end = Number(endText);
  if (!Number.isSafeInteger(end) || end < start) return {kind: 'invalid'};
  return {kind: 'range', start, end: Math.min(end, byteSize - 1)};
}

export type RangeStatus = 200 | 206 | 400 | 404 | 405 | 410 | 416;

export interface RangeResponse {
  status: RangeStatus;
  reason: string;
  headers: Record<string, string>;
  /** Inclusive byte slice the socket layer must stream; absent for head-only. */
  read?: {start: number; end: number};
}

const REASONS: Record<RangeStatus, string> = {
  200: 'OK', 206: 'Partial Content', 400: 'Bad Request', 404: 'Not Found',
  405: 'Method Not Allowed', 410: 'Gone', 416: 'Range Not Satisfiable',
};

export function buildResponseHead(status: RangeStatus, headers: Record<string, string>): string {
  let head = `HTTP/1.1 ${status} ${REASONS[status]}\r\n`;
  for (const [name, value] of Object.entries(headers)) head += `${name}: ${value}\r\n`;
  return `${head}Connection: close\r\n\r\n`;
}

export interface RangeServerStore {
  findLease(token: string): RangeLease | undefined;
}

/**
 * Byte-slice access over one leased blob. The lease token is the capability:
 * the socket layer calls this only for the `{start, end}` slice the
 * dispatcher returned for a live lease, so revoked/expired leases and
 * withdrawn originals serve no bytes.
 */
export type ReadBytes = (
  token: string,
  /** First byte offset, inclusive. */
  start: number,
  /** Last byte offset, inclusive. */
  endInclusive: number,
) => Promise<Uint8Array>;

export interface ByteSliceSource {
  readonly size: number;
  readBytes(start: number, endInclusive: number): Promise<Uint8Array>;
}

/** In-memory slice source (tests and non-native hosts). */
export function createMemoryByteSliceSource(bytes: Uint8Array): ByteSliceSource {
  const copy = Uint8Array.from(bytes);
  return {
    size: copy.byteLength,
    async readBytes(start: number, endInclusive: number): Promise<Uint8Array> {
      if (!Number.isInteger(start) || !Number.isInteger(endInclusive)
        || start < 0 || endInclusive < start || endInclusive >= copy.byteLength) {
        throw new RangeError(`slice [${start}, ${endInclusive}] out of bounds (size ${copy.byteLength})`);
      }
      return copy.slice(start, endInclusive + 1);
    },
  };
}

/**
 * Exact native-module surface the iOS (NWListener) and Android
 * (ServerSocket) glue must expose to JS. Method names are the Expo
 * native-module function names; native code enforces loopback-only
 * (bind 127.0.0.1, port 0; drop non-loopback remotes) and `revoke`
 * closes the listener plus every accepted connection.
 *
 * Per-connection flow: read the head (bounded at
 * `RANGE_SERVER_MAX_HEAD_BYTES`), call `handleRequestHead` against the
 * sender's lease store, then stream `readBytes` slices for
 * `response.read` in bounded chunks (e.g. 64 KiB).
 */
export interface RangeServerNativeContract {
  /**
   * Start a loopback server for the blob behind one lease token; resolves
   * with the bound port and the full playback URL (which already carries
   * the `?lease=` bearer token).
   */
  serve(leaseToken: string, mime: string, byteSize: number): Promise<{port: number; url: string}>;
  /** Close the listener and all its connections. Idempotent. */
  revoke(port: number): Promise<void>;
}

/**
 * Pure request dispatcher. Returns the response head plus, for 200/206 GET,
 * the exact slice to stream — the socket layer reads only that slice, so no
 * full-file copy ever exists in memory or on disk.
 */
export function handleRequestHead(
  rawHead: string,
  store: RangeServerStore,
  now: number = Date.now(),
): {response: RangeResponse; head: string} {
  const fail = (status: RangeStatus): {response: RangeResponse; head: string} => {
    const response: RangeResponse = {status, reason: REASONS[status],
      headers: {'Content-Length': '0'}};
    return {response, head: buildResponseHead(status, response.headers)};
  };
  if (rawHead.length > RANGE_SERVER_MAX_HEAD_BYTES) return fail(400);
  const request = parseRequestHead(rawHead);
  if (!request) return fail(400);
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    const response: RangeResponse = {status: 405, reason: REASONS[405],
      headers: {Allow: 'GET, HEAD', 'Content-Length': '0'}};
    return {response, head: buildResponseHead(405, response.headers)};
  }
  const token = extractLeaseToken(request);
  if (!token || !isLeaseTokenFormat(token)) return fail(404);
  const lease = store.findLease(token);
  if (!lease) return fail(404);
  if (lease.revoked || !isLeaseLive(lease, now)) {
    const response: RangeResponse = {status: 410, reason: REASONS[410],
      headers: {'Content-Length': '0'}};
    return {response, head: buildResponseHead(410, response.headers)};
  }

  const base = {'Content-Type': lease.mime, 'Accept-Ranges': 'bytes',
    ETag: `"${lease.token.slice(0, 16)}-${lease.byteSize.toString(16)}"`};
  const rangeValue = request.headers.get('range');
  if (!rangeValue) {
    const headers = {...base, 'Content-Length': String(lease.byteSize)};
    const response: RangeResponse = {status: 200, reason: REASONS[200], headers,
      ...(request.method === 'GET' && lease.byteSize > 0
        ? {read: {start: 0, end: lease.byteSize - 1}}
        : {})};
    return {response, head: buildResponseHead(200, headers)};
  }
  const resolved = parseRangeHeader(rangeValue, lease.byteSize);
  if (resolved.kind === 'invalid') return fail(400);
  if (resolved.kind === 'unsatisfiable') {
    const headers = {...base, 'Content-Range': `bytes */${lease.byteSize}`,
      'Content-Length': '0'};
    const response: RangeResponse = {status: 416, reason: REASONS[416], headers};
    return {response, head: buildResponseHead(416, headers)};
  }
  const length = resolved.end - resolved.start + 1;
  const headers = {...base, 'Content-Range': `bytes ${resolved.start}-${resolved.end}/${lease.byteSize}`,
    'Content-Length': String(length)};
  const response: RangeResponse = {status: 206, reason: REASONS[206], headers,
    ...(request.method === 'GET' ? {read: {start: resolved.start, end: resolved.end}} : {})};
  return {response, head: buildResponseHead(206, headers)};
}
