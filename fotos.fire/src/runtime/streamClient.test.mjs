import assert from 'node:assert/strict';
import test from 'node:test';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';

const protocolPath = fileURLToPath(new URL('../../../fotos.core/src/media-stream-protocol.ts', import.meta.url));
const compiled = await build({
  stdin: {contents: "export * from './streamClient';",
    resolveDir: fileURLToPath(new URL('.', import.meta.url)), loader: 'ts'},
  bundle: true, write: false, format: 'esm', platform: 'node', logLevel: 'silent',
  alias: {'@refinio/fotos.core/media-stream-protocol': protocolPath},
});
const {MediaStreamClient, isAllowedLanStreamUrl} = await import(`data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0].text).toString('base64')}`);

const HASH = 'content-hash-1';
const PEER = 'peer-person-1';

let nextLeaseId = 1;
function lane(overrides = {}) {
  const sent = [];
  const services = new Map();
  return {
    sent,
    connection: {
      connectionId: 11,
      sendWithOptions: async (_options, type, ...args) => {
        assert.equal(type, 0x465354);
        sent.push(args[0]);
        const id = String(nextLeaseId++).padStart(64, 'l');
        return {ok: true, leaseId: id, endpoints: [{kind: 'lan-http', url: 'http://192.168.1.2/stream/x'}],
          token: 't'.repeat(64), mime: 'video/mp4', byteSize: 4096, expiresAt: 2_000_000};
      },
      addService: (id, handler) => services.set(id, handler),
      removeService: id => services.delete(id),
      ...overrides.connection,
    },
    laneFields: {connectionId: 11, instanceId: 'inst-1', peerPersonId: PEER, routePriority: 0, ...overrides.lane},
    services,
  };
}

function client(overrides = {}) {
  const revoked = [];
  const lanes = overrides.lanes ?? [lane()];
  const deps = {
    listLanes: () => lanes.map(entry => ({...entry.laneFields, connection: entry.connection})),
    canServe: () => true,
    onRevoke: (ids, reason) => revoked.push({ids, reason}),
    ...overrides.deps,
  };
  return {client: new MediaStreamClient(deps), lanes, revoked, deps};
}

test('openStream picks the highest-priority serving lane and validates the lease response', async () => {
  const low = lane({lane: {connectionId: 3, routePriority: 0}});
  const high = lane({lane: {connectionId: 4, routePriority: 10}});
  const direct = lane({lane: {connectionId: 5, routePriority: 10}});
  const {client: c} = client({lanes: [low, high, direct]});
  const lease = await c.openStream(HASH, 'original');
  assert.equal(lease.laneConnectionId, 4);
  assert.equal(lease.peerPersonId, PEER);
  assert.equal(lease.token.length, 64);
  assert.deepEqual(lease.endpoints, [{kind: 'lan-http', url: 'http://192.168.1.2/stream/x'}]);
  assert.equal(low.sent.length, 0);
  assert.equal(high.sent.length, 1);
  assert.equal(direct.sent.length, 0);
});

test('openStream throws fail-closed when no lane serves or the response is malformed', async () => {
  const {client: c} = client({deps: {canServe: () => false}});
  await assert.rejects(c.openStream(HASH), /No connected peer/);
  const bad = lane({connection: {sendWithOptions: async () => ({ok: true, leaseId: 'short'})}});
  const {client: c2} = client({lanes: [bad]});
  await assert.rejects(c2.openStream(HASH), /denied/);
  assert.equal(c2.leaseCount(), 0);
  const denied = lane({connection: {sendWithOptions: async () => ({ok: false, code: 'unauthorized', message: 'no'})}});
  const {client: c3} = client({lanes: [denied]});
  await assert.rejects(c3.openStream(HASH), /unauthorized/);
});

test('renew extends the lease; revoked responses drop it locally', async () => {
  const {client: c, lanes} = client();
  const lease = await c.openStream(HASH);
  lanes[0].connection.sendWithOptions = async () => ({ok: true, expiresAt: 9_999_999});
  assert.equal(await c.renewStream(lease.leaseId), 9_999_999);
  lanes[0].connection.sendWithOptions = async () => ({ok: false, code: 'revoked', message: 'gone'});
  await assert.rejects(c.renewStream(lease.leaseId), /revoked/);
  assert.equal(c.leaseCount(), 0);
  await assert.rejects(c.renewStream('missing'), /Unknown stream lease/);
});

test('closeStream always drops locally even when the lane is gone', async () => {
  const {client: c} = client();
  const lease = await c.openStream(HASH);
  c.unbindLane(lease.laneConnectionId);
  await c.closeStream(lease.leaseId);
  assert.equal(c.leaseCount(), 0);
  await c.closeStream('missing');
});

test('sender stream-revoke on a bound lane drops leases and notifies', async () => {
  const {client: c, lanes, revoked} = client();
  const lease = await c.openStream(HASH);
  c.bindLane(lanes[0].connection);
  const handler = lanes[0].services.get(0x465354);
  assert.equal(await handler({type: 'stream-revoke', leaseIds: [lease.leaseId], reason: 'revoked'}), true);
  assert.equal(c.leaseCount(), 0);
  assert.deepEqual(revoked, [{ids: [lease.leaseId], reason: 'revoked'}]);
  c.unbindLane(lanes[0].connection.connectionId);
  assert.equal(lanes[0].services.has(0x465354), false);
});

test('authorization changes tear down only uncovered leases', async () => {
  const {client: c, revoked} = client();
  const video = await c.openStream('video-hash');
  const photo = await c.openStream('photo-hash', 'preview');
  assert.equal(c.leaseCount(), 2);
  const dropped = c.handleAuthorizationChanged(lease => lease.contentHash === 'photo-hash');
  assert.deepEqual(dropped.map(lease => lease.leaseId), [video.leaseId]);
  assert.deepEqual(c.getLease(photo.leaseId)?.contentHash, 'photo-hash');
  assert.deepEqual(revoked, [{ids: [video.leaseId], reason: 'revoked'}]);
  const throwing = c.handleAuthorizationChanged(() => { throw new Error('projection failed'); });
  assert.equal(throwing.length, 1);
  assert.equal(c.leaseCount(), 0);
});

test('renewal heartbeat renews and stops on loss', async () => {
  let now = 0;
  const timers = new Map();
  let nextId = 1;
  const deps = {
    schedule: (callback, _ms) => {
      const id = nextId++;
      timers.set(id, callback);
      return id;
    },
    cancelScheduled: id => timers.delete(id),
  };
  const {client: c, lanes} = client({deps});
  const lease = await c.openStream(HASH);
  const lost = [];
  const stop = c.startRenewal(lease.leaseId, (id, error) => lost.push({id, error}));
  assert.equal(timers.size, 1);
  now += 1;
  lanes[0].connection.sendWithOptions = async () => ({ok: true, expiresAt: 5_000_000});
  await [...timers.values()][0]();
  assert.equal(c.getLease(lease.leaseId)?.expiresAt, 5_000_000);
  lanes[0].connection.sendWithOptions = async () => ({ok: false, code: 'expired', message: 'old'});
  await [...timers.values()][0]();
  assert.equal(lost.length, 1);
  assert.equal(timers.size, 0);
  assert.equal(c.leaseCount(), 0);
  stop();
});

test('isAllowedLanStreamUrl accepts private LAN IPs and https, rejects loopback and public cleartext', () => {
  assert.equal(isAllowedLanStreamUrl('http://192.168.178.42:54321/?lease=abc'), true);
  assert.equal(isAllowedLanStreamUrl('http://10.0.0.5:8080/?lease=abc'), true);
  assert.equal(isAllowedLanStreamUrl('http://172.16.4.2:8080/?lease=abc'), true);
  assert.equal(isAllowedLanStreamUrl('http://169.254.1.2:8080/?lease=abc'), true);
  assert.equal(isAllowedLanStreamUrl('http://[fd12:3456:789a::1]:8080/?lease=abc'), true);
  assert.equal(isAllowedLanStreamUrl('https://192.168.178.42:8443/?lease=abc'), true);

  assert.equal(isAllowedLanStreamUrl('http://127.0.0.1:54321/?lease=abc'), false);
  assert.equal(isAllowedLanStreamUrl('http://localhost:54321/?lease=abc'), false);
  assert.equal(isAllowedLanStreamUrl('http://[::1]:54321/?lease=abc'), false);
  assert.equal(isAllowedLanStreamUrl('http://8.8.8.8:8080/?lease=abc'), false);
  assert.equal(isAllowedLanStreamUrl('http://172.32.0.1:8080/?lease=abc'), false);
  assert.equal(isAllowedLanStreamUrl('http://example.com/?lease=abc'), false);
  assert.equal(isAllowedLanStreamUrl('file:///etc/passwd'), false);
});
