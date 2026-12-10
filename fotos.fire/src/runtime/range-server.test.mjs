import assert from 'node:assert/strict';
import test from 'node:test';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';

const compiled = await build({
  stdin: {contents: "export * from './range-server';",
    resolveDir: fileURLToPath(new URL('.', import.meta.url)), loader: 'ts'},
  bundle: true, write: false, format: 'esm', platform: 'node', logLevel: 'silent',
});
const server = await import(`data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0].text).toString('base64')}`);
const {newLeaseToken, isLeaseTokenFormat, leaseTokenEquals, issueLease, isLeaseLive,
  parseRequestHead, extractLeaseToken, parseRangeHeader, buildResponseHead,
  handleRequestHead, LEASE_TOKEN_HEX_LENGTH, LEASE_TTL_MS} = server;

const deterministic = (seed => length => {
  const out = new Uint8Array(length);
  for (let i = 0; i < length; i++) out[i] = (seed + i * 31) & 0xff;
  return out;
})(7);

const token = 'a'.repeat(64);
const storeFor = (lease, live = true) => ({
  findLease: candidate => candidate === token && live ? lease : undefined,
});
const get = (target, headers = {}) =>
  `GET ${target} HTTP/1.1\r\n${Object.entries(headers).map(([k, v]) => `${k}: ${v}`).join('\r\n')}${Object.keys(headers).length ? '\r\n' : ''}\r\n`;

test('lease tokens are 256-bit hex and well-formed', () => {
  const first = newLeaseToken(deterministic);
  assert.equal(first.length, LEASE_TOKEN_HEX_LENGTH);
  assert.ok(isLeaseTokenFormat(first));
  assert.ok(!isLeaseTokenFormat(first.slice(0, 63)));
  assert.ok(!isLeaseTokenFormat('g'.repeat(64)));
  assert.ok(!isLeaseTokenFormat(''));
});

test('lease token comparison is exact and rejects malformed input', () => {
  assert.ok(leaseTokenEquals(token, token));
  assert.ok(!leaseTokenEquals(token, 'b'.repeat(64)));
  assert.ok(!leaseTokenEquals('short', 'short'));
});

test('issueLease rejects unknown sizes and empty mime types', () => {
  const lease = issueLease(1024, 'video/mp4', {now: 1000, randomBytes: deterministic});
  assert.equal(lease.byteSize, 1024);
  assert.equal(lease.createdAt, 1000);
  assert.ok(isLeaseLive(lease, 1000 + LEASE_TTL_MS));
  assert.ok(!isLeaseLive(lease, 1000 + LEASE_TTL_MS + 1));
  assert.throws(() => issueLease(-1, 'video/mp4'), /unknown media size/);
  assert.throws(() => issueLease(Number.NaN, 'video/mp4'), /unknown media size/);
  assert.throws(() => issueLease(10, 'not-a-mime'), /mime/);
});

test('issueLease honours a sender-aligned ttlMs upper bound', () => {
  const fiveMinutes = 5 * 60 * 1000;
  const lease = issueLease(1024, 'video/mp4', {now: 1000, randomBytes: deterministic, ttlMs: fiveMinutes});
  assert.equal(lease.expiresAt, 1000 + fiveMinutes);
  assert.ok(isLeaseLive(lease, 1000 + fiveMinutes));
  assert.ok(!isLeaseLive(lease, 1000 + fiveMinutes + 1));
  assert.throws(() => issueLease(1024, 'video/mp4', {ttlMs: 0}), /non-positive TTL/);
});

test('range parsing covers open, closed, suffix, and clamped ranges', () => {
  assert.deepEqual(parseRangeHeader('bytes=0-99', 1000), {kind: 'range', start: 0, end: 99});
  assert.deepEqual(parseRangeHeader('bytes=500-', 1000), {kind: 'range', start: 500, end: 999});
  assert.deepEqual(parseRangeHeader('bytes=-200', 1000), {kind: 'range', start: 800, end: 999});
  assert.deepEqual(parseRangeHeader('bytes=-2000', 1000), {kind: 'range', start: 0, end: 999});
  assert.deepEqual(parseRangeHeader('bytes=900-5000', 1000), {kind: 'range', start: 900, end: 999});
  assert.deepEqual(parseRangeHeader('bytes=0-99, 200-299', 1000), {kind: 'range', start: 0, end: 99});
});

test('range parsing rejects garbage and unsatisfiable ranges', () => {
  for (const bad of ['bytes=abc-def', 'bytes=100', 'bytes=5-3', 'bytes=-0', 'items=0-10', '']) {
    assert.deepEqual(parseRangeHeader(bad, 1000), {kind: 'invalid'}, bad);
  }
  assert.deepEqual(parseRangeHeader('bytes=1000-', 1000), {kind: 'unsatisfiable'});
  assert.deepEqual(parseRangeHeader('bytes=5000-6000', 1000), {kind: 'unsatisfiable'});
  assert.deepEqual(parseRangeHeader('bytes=-10', 0), {kind: 'unsatisfiable'});
});

test('full GET returns 200 with the whole slice and no range headers', () => {
  const lease = {token, byteSize: 1000, mime: 'video/mp4', createdAt: 0, revoked: false};
  const {response, head} = handleRequestHead(get(`/v/${token.slice(0, 8)}?lease=${token}`), storeFor(lease), 1);
  assert.equal(response.status, 200);
  assert.deepEqual(response.read, {start: 0, end: 999});
  assert.ok(head.includes('Accept-Ranges: bytes'));
  assert.ok(head.includes('Content-Length: 1000'));
  assert.ok(!head.includes('Content-Range'));
});

test('ranged GET returns 206 with Content-Range and the exact slice', () => {
  const lease = {token, byteSize: 1000, mime: 'video/mp4', createdAt: 0, revoked: false};
  const {response, head} = handleRequestHead(
    get(`/v/x?lease=${token}`, {Range: 'bytes=200-399'}), storeFor(lease), 1);
  assert.equal(response.status, 206);
  assert.deepEqual(response.read, {start: 200, end: 399});
  assert.ok(head.includes('206 Partial Content'));
  assert.ok(head.includes('Content-Range: bytes 200-399/1000'));
  assert.ok(head.includes('Content-Length: 200'));
});

test('HEAD returns headers only, never a read slice', () => {
  const lease = {token, byteSize: 1000, mime: 'video/mp4', createdAt: 0, revoked: false};
  const raw = `HEAD /v/x?lease=${token} HTTP/1.1\r\nRange: bytes=0-9\r\n\r\n`;
  const {response} = handleRequestHead(raw, storeFor(lease), 1);
  assert.equal(response.status, 206);
  assert.equal(response.read, undefined);
  assert.equal(response.headers['Content-Range'], 'bytes 0-9/1000');
});

test('header-carried tokens authenticate; unknown tokens are 404', () => {
  const lease = {token, byteSize: 100, mime: 'image/jpeg', createdAt: 0, revoked: false};
  const store = storeFor(lease);
  const ok = handleRequestHead(get('/v/x', {'X-Lease-Token': token}), store, 1);
  assert.equal(ok.response.status, 200);
  assert.equal(handleRequestHead(get('/v/x'), store, 1).response.status, 404);
  assert.equal(handleRequestHead(get('/v/x?lease=nope'), store, 1).response.status, 404);
  assert.equal(handleRequestHead(get(`/v/x?lease=${'b'.repeat(64)}`), store, 1).response.status, 404);
});

test('revoked and expired leases are 410 Gone', () => {
  const revoked = {token, byteSize: 100, mime: 'video/mp4', createdAt: 0, revoked: true};
  assert.equal(handleRequestHead(get(`/v/x?lease=${token}`), storeFor(revoked), 1).response.status, 410);
  const stale = {token, byteSize: 100, mime: 'video/mp4', createdAt: 0, revoked: false};
  assert.equal(handleRequestHead(get(`/v/x?lease=${token}`), storeFor(stale),
    LEASE_TTL_MS + 1).response.status, 410);
});

test('unsatisfiable ranges answer 416 with bytes star-size', () => {
  const lease = {token, byteSize: 1000, mime: 'video/mp4', createdAt: 0, revoked: false};
  const {response, head} = handleRequestHead(
    get(`/v/x?lease=${token}`, {Range: 'bytes=5000-'}), storeFor(lease), 1);
  assert.equal(response.status, 416);
  assert.equal(response.read, undefined);
  assert.ok(head.includes('Content-Range: bytes */1000'));
});

test('malformed requests fail closed: 400, 405, oversized heads', () => {
  const lease = {token, byteSize: 100, mime: 'video/mp4', createdAt: 0, revoked: false};
  const store = storeFor(lease);
  assert.equal(handleRequestHead('garbage\r\n\r\n', store, 1).response.status, 400);
  assert.equal(handleRequestHead(get(`/v/x?lease=${token}`, {Range: 'bytes=nope'}), store, 1).response.status, 400);
  const post = handleRequestHead(`POST /v/x?lease=${token} HTTP/1.1\r\n\r\n`, store, 1);
  assert.equal(post.response.status, 405);
  assert.equal(post.response.headers.Allow, 'GET, HEAD');
  assert.equal(handleRequestHead(`GET /v/x?lease=${token} HTTP/1.0\r\n\r\n`, store, 1).response.status, 400);
  assert.equal(handleRequestHead('A'.repeat(70 * 1024), store, 1).response.status, 400);
});

test('request head parsing and token extraction round-trip', () => {
  const parsed = parseRequestHead(get(`/v/abc?lease=${token}&x=1`, {Range: 'bytes=0-1'}));
  assert.equal(parsed.method, 'GET');
  assert.equal(extractLeaseToken(parsed), token);
  assert.equal(parsed.headers.get('range'), 'bytes=0-1');
  assert.equal(parseRequestHead('GET /x HTTP/1.1\r\nNoColon\r\n\r\n'), undefined);
});

test('response heads are valid HTTP/1.1 with Connection: close', () => {
  const head = buildResponseHead(206, {'Content-Length': '10'});
  assert.ok(head.startsWith('HTTP/1.1 206 Partial Content\r\n'));
  assert.ok(head.endsWith('Connection: close\r\n\r\n'));
});
