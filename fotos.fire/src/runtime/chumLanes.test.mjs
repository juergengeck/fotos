import assert from 'node:assert/strict';
import test from 'node:test';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';

const protocolPath = fileURLToPath(new URL('../../../fotos.core/src/media-stream-protocol.ts', import.meta.url));
const compiled = await build({
  stdin: {contents: "export * from './chumLanes';",
    resolveDir: fileURLToPath(new URL('.', import.meta.url)), loader: 'ts'},
  bundle: true, write: false, format: 'esm', platform: 'node', logLevel: 'silent',
  alias: {'@refinio/fotos.core/media-stream-protocol': protocolPath},
});
const {createChumLaneSource} = await import(`data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0].text).toString('base64')}`);

function connection(connId = 3) {
  return {
    connId,
    added: [],
    removed: [],
    addService(id, handler) { this.added.push([id, handler]); },
    removeService(id) { this.removed.push(id); },
  };
}

function events(lanes, starts = [], ends = []) {
  return {
    active: () => lanes,
    onStart: listener => { starts.push(listener); return () => {}; },
    onEnd: listener => { ends.push(listener); return () => {}; },
  };
}

test('shapes authenticated chum options into lease lanes', () => {
  const conn = connection(11);
  const source = createChumLaneSource(events([
    {connection: conn, remotePersonId: 'p'.repeat(64), remoteInstanceId: 'i1', routePriority: 5},
  ]));
  const lanes = source.active();
  assert.equal(lanes.length, 1);
  assert.equal(lanes[0].connectionId, 11);
  assert.equal(lanes[0].instanceId, 'i1');
  assert.equal(lanes[0].peerPersonId, 'p'.repeat(64));
  assert.equal(lanes[0].routePriority, 5);
  assert.equal(typeof lanes[0].connection.sendWithOptions, 'undefined');
  lanes[0].connection.addService(1, async () => true);
  assert.deepEqual(conn.added.map(([id]) => id), [1]);
});

test('skips anonymous lanes and forwards start/end', () => {
  const starts = [];
  const ends = [];
  const source = createChumLaneSource(events([
    {connection: connection(1), remotePersonId: ''},
    {connection: connection(2), remotePersonId: 'q'.repeat(64)},
  ], starts, ends));
  assert.equal(source.active().length, 1);
  const seen = [];
  const gone = [];
  source.onStart(lane => seen.push(lane.connectionId));
  source.onEnd(lane => gone.push(lane.connectionId));
  starts[0]({connection: connection(9), remotePersonId: ''});
  starts[0]({connection: connection(10), remotePersonId: 'r'.repeat(64)});
  ends[0]({connection: connection(10), remotePersonId: 'r'.repeat(64)});
  assert.deepEqual(seen, [10]);
  assert.deepEqual(gone, [10]);
});
