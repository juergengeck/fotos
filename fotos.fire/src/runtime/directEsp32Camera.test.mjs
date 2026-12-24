import assert from 'node:assert/strict';
import test from 'node:test';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';

const compiled = await build({
  stdin: {
    contents: "export * from './directEsp32Camera';",
    resolveDir: fileURLToPath(new URL('.', import.meta.url)),
    loader: 'ts',
  },
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'node',
  logLevel: 'silent',
});

const {
  DirectEsp32CameraReceiver,
  negotiateFireTvDirectCameraSettings,
  selectBestDirectEsp32Camera,
} = await import(
  `data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0].text).toString('base64')}`
);

test('negotiateFireTvDirectCameraSettings picks 720p HD on OV5640 with strong Wi-Fi and adapts down under weak RSSI or no PSRAM', () => {
  const strong = negotiateFireTvDirectCameraSettings({
    sensor: 'OV5640',
    psramBytes: 4 * 1024 * 1024,
    maxPayloadBytes: 256 * 1024,
    rssiDbm: -48,
  });
  assert.equal(strong.frameSize, 'HD');
  assert.ok(strong.fps >= 10 && strong.fps <= 14);

  const midWifi = negotiateFireTvDirectCameraSettings({
    sensor: 'OV5640',
    psramBytes: 4 * 1024 * 1024,
    maxPayloadBytes: 256 * 1024,
    rssiDbm: -73,
  });
  assert.equal(midWifi.frameSize, 'HD');

  const weakWifi = negotiateFireTvDirectCameraSettings({
    sensor: 'OV5640',
    psramBytes: 4 * 1024 * 1024,
    maxPayloadBytes: 256 * 1024,
    rssiDbm: -84,
  });
  assert.notEqual(weakWifi.frameSize, 'HD');
  assert.notEqual(weakWifi.frameSize, 'FHD');

  const noPsram = negotiateFireTvDirectCameraSettings({
    sensor: 'OV2640',
    psramBytes: 0,
    maxPayloadBytes: 48 * 1024,
    rssiDbm: -45,
  });
  assert.equal(noPsram.frameSize, 'QVGA');
});

test('selectBestDirectEsp32Camera picks OV5640 by capability and honors room preference while rejecting offline cameras', () => {
  const cameras = [
    {deviceId: 'cam-offline', address: '192.168.178.101', sensor: 'OV5640', psramBytes: 4 * 1024 * 1024, rssiDbm: -40, online: false},
    {deviceId: 'cam-kitchen', roomId: 'kitchen', address: '192.168.178.102', sensor: 'OV2640', psramBytes: 4 * 1024 * 1024, rssiDbm: -55, online: true},
    {deviceId: 'cam-living', roomId: 'living', address: '192.168.178.113', sensor: 'OV5640', psramBytes: 4 * 1024 * 1024, rssiDbm: -48, online: true},
  ];

  const auto = selectBestDirectEsp32Camera(cameras);
  assert.equal(auto?.endpoint.deviceId, 'cam-living');
  assert.equal(auto?.settings.frameSize, 'HD');

  const kitchen = selectBestDirectEsp32Camera(cameras, {preferredRoomId: 'kitchen'});
  assert.equal(kitchen?.endpoint.deviceId, 'cam-kitchen');
});

test('DirectEsp32CameraReceiver auto-configures camera from CAPABILITIES and streams live frames into FireTvLiveCastState', async () => {
  const listeners = new Map();
  const configured = [];
  let stopped = 0;

  const hw = {
    startEsp32CameraStream: async () => true,
    configureEsp32Camera: async json => {
      configured.push(JSON.parse(json));
      return true;
    },
    stopEsp32CameraStream: async () => {
      stopped += 1;
      return true;
    },
    addListener: (eventName, cb) => {
      if (!listeners.has(eventName)) listeners.set(eventName, new Set());
      listeners.get(eventName).add(cb);
      return {remove: () => listeners.get(eventName).delete(cb)};
    },
  };

  const emit = (eventName, payload) => {
    for (const cb of listeners.get(eventName) ?? []) cb(payload);
  };

  const receiver = new DirectEsp32CameraReceiver({
    localDeviceId: 'fotos-fire-test',
    localPubkeyHex: '00'.repeat(32),
    getHardware: () => hw,
  });

  const states = [];
  receiver.subscribe(state => states.push(state));

  await receiver.connect({
    deviceId: 'esp32cam-3c8a1fd45834',
    name: 'Living Room ESP32-CAM',
    address: '192.168.178.113',
    port: 49497,
  });

  assert.equal(states.at(-1)?.phase, 'connecting');
  assert.equal(states.at(-1)?.transportKind, 'direct-quicvc');

  // Camera announces OV5640 currently running QVGA @ 1fps -> receiver negotiates HD & configures live.
  emit('onEsp32CameraCapabilities', {
    json: JSON.stringify({
      deviceId: 'esp32cam-3c8a1fd45834',
      sensor: 'OV5640',
      psramBytes: 4 * 1024 * 1024,
      maxPayloadBytes: 256 * 1024,
      rssiDbm: -48,
      activeFrameSize: 'QVGA',
      activeFps: 1,
      activeJpegQuality: 14,
    }),
  });

  assert.equal(configured.length, 1);
  assert.equal(configured[0].frameSize, 'HD');

  emit('onEsp32CameraFrame', {
    uri: 'file:///cache/esp32_live_0.jpg?seq=1',
    sequence: 1,
    timestampTicks: 0,
    bytes: 41200,
  });

  assert.equal(states.at(-1)?.phase, 'live');
  assert.equal(states.at(-1)?.frameUri, 'file:///cache/esp32_live_0.jpg?seq=1');
  assert.equal(states.at(-1)?.transportKind, 'direct-quicvc');

  await receiver.stop();
  assert.equal(states.at(-1), undefined);
  assert.ok(stopped >= 1);
});

test('DirectEsp32CameraReceiver supports multiple concurrent feeds keyed by feedId and stops them individually', async () => {
  const listeners = new Map();
  const startedFeeds = [];
  const stoppedFeeds = [];

  const hw = {
    startEsp32CameraFeed: async (feedId, address) => {
      startedFeeds.push({feedId, address});
      return true;
    },
    configureEsp32CameraFeed: async () => true,
    stopEsp32CameraFeed: async feedId => {
      stoppedFeeds.push(feedId);
      return true;
    },
    stopEsp32CameraStream: async () => true,
    addListener: (eventName, cb) => {
      if (!listeners.has(eventName)) listeners.set(eventName, new Set());
      listeners.get(eventName).add(cb);
      return {remove: () => listeners.get(eventName).delete(cb)};
    },
  };

  const emit = (eventName, payload) => {
    for (const cb of listeners.get(eventName) ?? []) cb(payload);
  };

  const receiver = new DirectEsp32CameraReceiver({
    localDeviceId: 'fotos-fire-multi',
    localPubkeyHex: '00'.repeat(32),
    getHardware: () => hw,
  });

  const snapshots = [];
  receiver.subscribeFeeds(feeds => snapshots.push(feeds));

  await receiver.connectAll([
    {deviceId: 'cam-1', name: 'Cam 1', address: '192.168.178.113', online: true},
    {deviceId: 'cam-2', name: 'Cam 2', address: '192.168.178.114', online: true},
  ]);

  assert.equal(startedFeeds.length, 2);
  assert.equal(receiver.getFeeds().length, 2);

  emit('onEsp32CameraFrame', {feedId: 'cam-1', uri: 'native://esp32-surface/cam-1', sequence: 1, timestampTicks: 0, bytes: 12000});
  emit('onEsp32CameraFrame', {feedId: 'cam-2', uri: 'native://esp32-surface/cam-2', sequence: 1, timestampTicks: 0, bytes: 12000});

  const live = receiver.getFeeds();
  assert.equal(live.length, 2);
  assert.equal(live[0].feedId, 'cam-1');
  assert.equal(live[0].phase, 'live');
  assert.equal(live[1].feedId, 'cam-2');
  assert.equal(live[1].phase, 'live');

  await receiver.stopFeed('cam-1');
  assert.deepEqual(stoppedFeeds, ['cam-1']);
  assert.equal(receiver.getFeeds().length, 1);
  assert.equal(receiver.getFeeds()[0].feedId, 'cam-2');

  await receiver.stop();
  assert.equal(receiver.getFeeds().length, 0);
});
