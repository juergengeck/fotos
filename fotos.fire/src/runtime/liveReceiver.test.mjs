import assert from 'node:assert/strict';
import test from 'node:test';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';

const vgerCoreDir = fileURLToPath(new URL('../../../../one/packages/vger.core/src', import.meta.url));
const mediaCoreDir = fileURLToPath(new URL('../../../../one/packages/media.core/src', import.meta.url));

const compiled = await build({
  stdin: {
    contents: "export * from './liveReceiver';",
    resolveDir: fileURLToPath(new URL('.', import.meta.url)),
    loader: 'ts',
  },
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'node',
  logLevel: 'silent',
  alias: {
    '@vger/vger.core/plans/LiveStreamContract.js': `${vgerCoreDir}/plans/LiveStreamContract.ts`,
    '@vger/vger.core/plans/LiveStreamPlan.js': `${vgerCoreDir}/plans/LiveStreamPlan.ts`,
    '@vger/vger.core/services/NativeLiveConnection.js': `${vgerCoreDir}/services/NativeLiveConnection.ts`,
    '@refinio/media.core/services/LiveStateContract.js': `${mediaCoreDir}/services/LiveStateContract.ts`,
  },
});

const {FireTvLiveReceiver, validateFireTvCastTable} = await import(
  `data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0].text).toString('base64')}`
);

const VALID_SDP = 'v=0\r\na=fingerprint:sha-256 ' + Array.from({length: 32}, () => 'cd').join(':') + '\r\n';
const SESSION_ID = '11111111-1111-4111-8111-111111111111';

function makeFakeWebRtcRuntime() {
  const pcs = [];
  class FakePC {
    localDescription = null;
    iceGatheringState = 'complete';
    iceConnectionState = 'new';
    connectionState = 'new';
    onicecandidate = null;
    onicegatheringstatechange = null;
    oniceconnectionstatechange = null;
    onconnectionstatechange = null;
    ontrack = null;
    closed = false;
    constructor() { pcs.push(this); }
    getTransceivers() { return []; }
    async setRemoteDescription() {}
    async createAnswer() { return {type: 'answer', sdp: VALID_SDP}; }
    async setLocalDescription(desc) { this.localDescription = desc; }
    close() { this.closed = true; }
    emitRemoteVideo(url = 'stream://live-tv-1') {
      const track = {kind: 'video', enabled: true, stop() {}};
      const stream = {getTracks: () => [track], toURL: () => url};
      this.ontrack?.({track, streams: [stream]});
    }
    emitConnected() {
      this.connectionState = 'connected';
      this.iceConnectionState = 'connected';
      this.onconnectionstatechange?.();
    }
  }
  return {runtime: {RTCPeerConnection: FakePC}, pcs};
}

test('validateFireTvCastTable accepts recvonly video/AV offers and rejects audio-only or bidirectional', () => {
  validateFireTvCastTable({
    version: 1,
    streams: [{streamId: 'cast', kind: 'media', schema: 'media/av', direction: 'send', delivery: 'ordered', admission: 'consent'}],
  });
  assert.throws(() => validateFireTvCastTable({
    version: 1,
    streams: [{streamId: 'mic', kind: 'media', schema: 'audio/microphone', direction: 'send', delivery: 'ordered', admission: 'consent'}],
  }), /only accepts video/);
  assert.throws(() => validateFireTvCastTable({
    version: 1,
    streams: [{streamId: 'cast', kind: 'media', schema: 'media/av', direction: 'sendrecv', delivery: 'ordered', admission: 'consent'}],
  }), /receive-only/);
});

test('FireTvLiveReceiver defers WebRTC load until accept, surfaces offered -> live with streamUrl, and tears down on stop', async () => {
  const sent = [];
  let loadedCount = 0;
  const {runtime, pcs} = makeFakeWebRtcRuntime();
  const receiver = new FireTvLiveReceiver(
    {
      resolve: () => ({instanceId: 'phone-inst', connectionId: 9}),
      send: async (_peer, message) => { sent.push(message); },
    },
    {
      localInstanceId: 'fire-inst',
      loadWebRtcRuntime: async () => {
        loadedCount += 1;
        return runtime;
      },
      resolvePeerName: () => 'Juergen iPhone',
    },
  );
  const states = [];
  receiver.subscribe(state => states.push(state));

  await receiver.plan.receive({instanceId: 'phone-inst', connectionId: 9}, {
    type: 'offer',
    id: SESSION_ID,
    profile: {microphone: false, pose: 'latest'},
    persistence: {audio: 'off', pose: 'off'},
    sdp: VALID_SDP,
    streamTable: {
      version: 1,
      streams: [{streamId: 'cast', kind: 'media', schema: 'media/av', direction: 'send', delivery: 'ordered', admission: 'consent'}],
    },
  });

  // WebRTC native module must NOT be loaded before the user accepts.
  assert.equal(loadedCount, 0);
  assert.deepEqual(receiver.getState(), {
    sessionId: SESSION_ID,
    peerInstanceId: 'phone-inst',
    peerName: 'Juergen iPhone',
    phase: 'offered',
    schema: 'media/av',
    transportKind: 'webrtc-live-cast',
  });
  assert.equal(receiver.getFeeds().length, 1);

  await receiver.accept(SESSION_ID);
  assert.equal(loadedCount, 1);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].type, 'answer');

  pcs[0].emitRemoteVideo('stream://tv-cast');
  pcs[0].emitConnected();
  assert.equal(receiver.getState()?.phase, 'live');
  assert.equal(receiver.getState()?.streamUrl, 'stream://tv-cast');

  await receiver.stopActive();
  assert.equal(receiver.getState(), undefined);
  assert.equal(pcs[0].closed, true);
  await receiver.dispose();
});

test('FireTvLiveReceiver prewarmRuntime loads WebRTC once and reuses it when accept runs', async () => {
  let loadedCount = 0;
  const {runtime} = makeFakeWebRtcRuntime();
  const receiver = new FireTvLiveReceiver(
    {
      resolve: () => ({instanceId: 'phone-inst', connectionId: 9}),
      send: async () => {},
    },
    {
      localInstanceId: 'fire-inst',
      loadWebRtcRuntime: async () => {
        loadedCount += 1;
        return runtime;
      },
    },
  );
  receiver.prewarmRuntime();
  receiver.prewarmRuntime();
  await Promise.resolve();
  assert.equal(loadedCount, 1);

  await receiver.plan.receive({instanceId: 'phone-inst', connectionId: 9}, {
    type: 'offer',
    id: SESSION_ID,
    profile: {microphone: false, pose: 'latest'},
    persistence: {audio: 'off', pose: 'off'},
    sdp: VALID_SDP,
    streamTable: {
      version: 1,
      streams: [{streamId: 'cast', kind: 'media', schema: 'media/av', direction: 'send', delivery: 'ordered', admission: 'consent'}],
    },
  });
  await receiver.accept(SESSION_ID);
  assert.equal(loadedCount, 1);
  await receiver.dispose();
});
