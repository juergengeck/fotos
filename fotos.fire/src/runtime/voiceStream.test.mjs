import assert from 'node:assert/strict';
import test from 'node:test';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';

const compiled = await build({
  entryPoints: [fileURLToPath(new URL('./voiceStream.ts', import.meta.url))],
  bundle: true,
  write: false,
  format: 'cjs',
  platform: 'node',
  logLevel: 'silent',
});
const mod = {exports: {}};
new Function('module', 'exports', 'require', compiled.outputFiles[0].text)(mod, mod.exports, () => ({}));
const {FOTOS_VOICE_STREAM_SERVICE_ID, VoiceStreamClient} = mod.exports;

function createMockLane(connectionId, peerPersonId, routePriority = 10) {
  const sent = [];
  const handlers = new Map();
  return {
    sent,
    handlers,
    lane: {
      connectionId,
      instanceId: `inst-${connectionId}`,
      peerPersonId,
      routePriority,
      connection: {
        connectionId,
        addService(id, handler) {
          handlers.set(id, handler);
        },
        removeService(id) {
          handlers.delete(id);
        },
        async sendWithOptions(_opts, serviceId, message) {
          sent.push({serviceId, message});
          return {ok: true};
        },
      },
    },
  };
}

test('VoiceStreamClient sends ordered voice-start, voice-chunk, and voice-end over highest-priority lane', async () => {
  const low = createMockLane(1, 'peer-low', 5);
  const high = createMockLane(2, 'peer-high', 20);
  const client = new VoiceStreamClient({
    listLanes: () => [low.lane, high.lane],
    resolvePeerName: id => (id === 'peer-high' ? 'iPhone' : 'Other'),
  });

  const r0 = client.sendChunk({
    streamId: 'utt-1',
    seq: 0,
    pcmBase64: 'AAAA',
    sampleRate: 16000,
    channels: 1,
    rms: 1200,
    peak: 9000,
    context: {photoId: 'photo-1', collectionId: 'usb:1:Summer'},
  });
  assert.equal(r0.sent, true);
  assert.equal(r0.streamingToPeer, 'iPhone');

  client.sendChunk({
    streamId: 'utt-1',
    seq: 1,
    pcmBase64: 'BBBB',
    sampleRate: 16000,
    channels: 1,
    rms: 1500,
    peak: 11000,
  });

  const ended = await client.endStream({
    streamId: 'utt-1',
    totalChunks: 2,
    durationMs: 200,
    reason: 'release',
  });
  assert.equal(ended, true);
  assert.equal(low.sent.length, 0);
  assert.equal(high.sent.length, 4);
  assert.deepEqual(
    high.sent.map(x => [x.serviceId, x.message.type]),
    [
      [FOTOS_VOICE_STREAM_SERVICE_ID, 'voice-start'],
      [FOTOS_VOICE_STREAM_SERVICE_ID, 'voice-chunk'],
      [FOTOS_VOICE_STREAM_SERVICE_ID, 'voice-chunk'],
      [FOTOS_VOICE_STREAM_SERVICE_ID, 'voice-end'],
    ],
  );
  assert.equal(high.sent[0].message.contextPhotoId, 'photo-1');
  assert.equal(high.sent[1].message.seq, 0);
  assert.equal(high.sent[2].message.seq, 1);
  assert.equal(high.sent[3].message.reason, 'release');
});

test('VoiceStreamClient dispatches inbound reply text and PCM audio from bound peer lane', async () => {
  const mock = createMockLane(7, 'peer-a');
  const texts = [];
  const audios = [];
  const client = new VoiceStreamClient({
    listLanes: () => [mock.lane],
    onReplyText: evt => texts.push(evt),
    onReplyAudio: evt => audios.push(evt),
  });

  client.bindLane(mock.lane);
  const handler = mock.handlers.get(FOTOS_VOICE_STREAM_SERVICE_ID);
  assert.ok(handler);

  const res1 = await handler({type: 'voice-reply-text', streamId: 'utt-1', text: 'This was in Italy!', final: true});
  const res2 = await handler({type: 'voice-reply-chunk', streamId: 'utt-1', seq: 0, pcmBase64: 'CCCC', sampleRate: 16000});
  assert.deepEqual(res1, {ok: true});
  assert.deepEqual(res2, {ok: true});
  assert.deepEqual(texts, [{peerPersonId: 'peer-a', streamId: 'utt-1', text: 'This was in Italy!', final: true}]);
  assert.deepEqual(audios, [{peerPersonId: 'peer-a', streamId: 'utt-1', seq: 0, pcmBase64: 'CCCC', sampleRate: 16000}]);

  client.unbindLane(7);
  assert.equal(mock.handlers.has(FOTOS_VOICE_STREAM_SERVICE_ID), false);
});

test('VoiceStreamClient degrades cleanly when no peer lane is connected', async () => {
  const client = new VoiceStreamClient({listLanes: () => []});
  const r = client.sendChunk({
    streamId: 'utt-offline',
    seq: 0,
    pcmBase64: 'AAAA',
    sampleRate: 16000,
    channels: 1,
    rms: 500,
    peak: 2000,
  });
  assert.equal(r.sent, false);
  assert.equal(await client.endStream({streamId: 'utt-offline', totalChunks: 1, durationMs: 100, reason: 'release'}), false);
});
