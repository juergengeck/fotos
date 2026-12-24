import assert from 'node:assert/strict';
import test from 'node:test';
import {FireTvLiveFeedsManager} from './liveFeeds.ts';

test('FireTvLiveFeedsManager enforces restricted Fire TV capability defaults and merges mics, ESP32, and WebRTC offers', async () => {
  const accepted = [];
  const rejected = [];
  const connected = [];
  const configured = [];
  const stoppedDirect = [];
  let micOpened = 0;

  const manager = new FireTvLiveFeedsManager({
    discoverEsp32Cameras: async () => [
      {deviceId: 'porch-cam', name: 'Porch ESP32', address: '192.168.1.40', port: 49497},
    ],
    listAudioInputDevices: async () => [
      {id: 7, type: 11, name: 'USB Desk Mic', isUsb: true},
    ],
    acceptWebRtcOffer: async id => {
      accepted.push(id);
    },
    rejectWebRtcOffer: async id => {
      rejected.push(id);
    },
    stopWebRtcSession: async () => {},
    connectDirectCamera: async (endpoint, demand) => {
      connected.push({endpoint, demand});
    },
    configureDirectCamera: async (feedId, config) => {
      configured.push({feedId, config});
    },
    stopDirectFeed: async id => {
      stoppedDirect.push(id);
    },
    openLocalMicrophone: async () => {
      micOpened += 1;
    },
    closeLocalMicrophone: async () => {},
  });

  // Restricted Fire TV defaults protect flash and decode concurrency.
  assert.equal(manager.deviceCapabilities.tier, 'restricted');
  assert.equal(manager.deviceCapabilities.tileBatchIntervalMs, 1000);
  assert.equal(manager.deviceCapabilities.maxTilesPerBatchTick, 2);
  assert.equal(manager.deviceCapabilities.allowsLocalCache, false);
  assert.equal(manager.deviceCapabilities.allowsLocalPersistence, false);

  await manager.refreshAvailableSources(50);
  manager.updateWebRtcFeeds([
    {
      sessionId: 'sess-1',
      peerInstanceId: 'iphone-1',
      peerName: 'iPhone',
      phase: 'offered',
      schema: 'media/av',
      transportKind: 'webrtc-live-cast',
      resolution: '1280×720',
      fps: 30,
    },
  ]);

  const snap = manager.getSnapshot();
  assert.deepEqual(snap.now.map(f => f.feedId), []);
  assert.deepEqual(snap.incomingOffers.map(f => f.feedId), ['webrtc:sess-1']);
  assert.deepEqual(snap.available.map(f => f.feedId), [
    'webrtc:sess-1',
    'esp32:porch-cam',
    'local:mic:7',
  ]);

  // Explicit info-first activation accepts offer and connects direct camera with clamped config.
  await manager.activateFeed('webrtc:sess-1', {cacheMode: 'ring'});
  assert.deepEqual(accepted, ['sess-1']);
  // Cache mode is clamped to 'off' on restricted Fire TV.
  assert.equal(manager.getOrCreateConfig(snap.available[0]).cacheMode, 'off');

  await manager.activateFeed('esp32:porch-cam', {qualityPreset: 'vga'});
  assert.equal(connected.length, 1);
  assert.equal(connected[0].endpoint.deviceId, 'porch-cam');
  assert.deepEqual(configured, [{feedId: 'porch-cam', config: {frameSize: 'VGA', fps: 12, jpegQuality: 16}}]);

  await manager.activateFeed('local:mic:7');
  assert.equal(micOpened, 1);

  // Dismissing a peer offer rejects it cleanly.
  await manager.dismissFeed('webrtc:sess-1');
  assert.deepEqual(rejected, ['sess-1']);

  await manager.deactivateFeed('esp32:porch-cam');
  assert.deepEqual(stoppedDirect, ['porch-cam']);
  manager.dispose();
});

test('FireTvLiveFeedsManager batches rapid live direct-camera frame updates without flooding listeners', () => {
  let notifications = 0;
  const manager = new FireTvLiveFeedsManager({
    acceptWebRtcOffer: async () => {},
    rejectWebRtcOffer: async () => {},
    stopWebRtcSession: async () => {},
    connectDirectCamera: async () => {},
    stopDirectFeed: async () => {},
  });

  manager.ingestDiscoveredEsp32([
    {deviceId: 'cam-1', name: 'Cam 1', address: '192.168.1.41', port: 49497, online: true},
  ]);
  manager.setVisibleFeeds(['esp32:cam-1']);
  manager.subscribe(() => {
    notifications += 1;
  });

  // Initial subscribe + phase change to live = 2 notifications.
  manager.updateDirectFeeds([
    {
      sessionId: 'esp32-quicvc:cam-1:1',
      feedId: 'cam-1',
      peerInstanceId: 'cam-1',
      peerName: 'Cam 1',
      phase: 'live',
      schema: 'video/camera',
      transportKind: 'direct-quicvc',
      frameUri: 'file:///tmp/frame-1.jpg',
      resolution: '640×480',
      fps: 12,
    },
  ]);
  const afterLive = notifications;

  // Burst of 5 live frame updates must NOT fire 5 synchronous UI snapshots.
  for (let i = 2; i <= 6; i += 1) {
    manager.updateDirectFeeds([
      {
        sessionId: 'esp32-quicvc:cam-1:1',
        feedId: 'cam-1',
        peerInstanceId: 'cam-1',
        peerName: 'Cam 1',
        phase: 'live',
        schema: 'video/camera',
        transportKind: 'direct-quicvc',
        frameUri: `file:///tmp/frame-${i}.jpg`,
        resolution: '640×480',
        fps: 12,
      },
    ]);
  }
  assert.equal(notifications, afterLive);
  manager.dispose();
});

test('FireTvLiveFeedsManager collapses duplicate built-in Fire TV audio inputs into one TV Remote Microphone', async () => {
  const manager = new FireTvLiveFeedsManager({
    listAudioInputDevices: async () => [
      {id: 1, type: 15, name: 'AFTKM', isUsb: false},
      {id: 2, type: 25, name: 'AFTKM', isUsb: false},
    ],
    acceptWebRtcOffer: async () => {},
    rejectWebRtcOffer: async () => {},
    stopWebRtcSession: async () => {},
    connectDirectCamera: async () => {},
    stopDirectFeed: async () => {},
  });

  await manager.refreshAvailableSources(50);
  const mics = manager.getSnapshot().available.filter(f => f.sourceKind === 'local-microphone');
  assert.equal(mics.length, 1);
  assert.equal(mics[0].feedId, 'local:mic:remote');
  assert.equal(mics[0].title, 'TV Remote Microphone');
  manager.dispose();
});

test('FireTvLiveFeedsManager reconciles peer supplies by IoM or selected demand and tracks watch state', async () => {
  const watches = [];
  const manager = new FireTvLiveFeedsManager({
    acceptWebRtcOffer: async () => {},
    rejectWebRtcOffer: async () => {},
    stopWebRtcSession: async () => {},
    connectDirectCamera: async () => {},
    stopDirectFeed: async () => {},
    setRemoteStreamWatch: async (supplierPersonId, streamId, mode, demand) => {
      watches.push({supplierPersonId, streamId, mode, watches: demand.watches});
    },
  });

  manager.setKnownPeers([
    {personId: 'peer-iphone', name: 'Juergen iPhone', isIom: true},
    {personId: 'peer-bob', name: 'Bob', isIom: false},
  ]);
  manager.setPeerLiveSupply('peer-iphone', {
    version: 1,
    supplierPersonId: 'peer-iphone',
    deviceName: 'Juergen iPhone',
    feeds: [{
      streamId: 'local:cam:back',
      title: 'Back Camera',
      sourceKind: 'local-camera',
      mediaKinds: 'av',
      state: 'live',
      remoteWakePolicy: 'live-only',
      transports: ['webrtc-live-cast'],
      maxWidth: 1920,
      maxHeight: 1080,
      maxFps: 30,
    }],
  });
  manager.setPeerLiveSupply('peer-bob', {
    version: 1,
    supplierPersonId: 'peer-bob',
    deviceName: 'Bob Phone',
    feeds: [{
      streamId: 'local:cam:back',
      title: 'Bob Cam',
      sourceKind: 'local-camera',
      mediaKinds: 'video',
      state: 'live',
      remoteWakePolicy: 'auto',
      transports: ['webrtc-live-cast'],
    }],
  });

  // Default IoM demand shows Juergen iPhone's live camera, not Bob.
  const iomAvailable = manager.getSnapshot().available.map(f => f.feedId);
  assert.ok(iomAvailable.includes('supply:peer-iphone:local:cam:back'));
  assert.ok(!iomAvailable.includes('supply:peer-bob:local:cam:back'));

  // Activating the supply writes a watch demand and moves it to Now (Connecting…).
  await manager.activateFeed('supply:peer-iphone:local:cam:back');
  assert.equal(watches.length, 1);
  assert.equal(watches[0].mode, 'watch');
  assert.equal(manager.hasActiveWatchDemand('peer-iphone', 'local:cam:back'), true);
  assert.ok(manager.getSnapshot().now.some(f => f.feedId === 'supply:peer-iphone:local:cam:back'));

  // Once the matching WebRTC session arrives, it deduplicates the supply tile cleanly.
  manager.updateWebRtcFeeds([{
    sessionId: 'rtc-99',
    streamId: 'local:cam:back',
    peerPersonId: 'peer-iphone',
    peerInstanceId: 'iphone-inst',
    peerName: 'Juergen iPhone',
    phase: 'live',
    schema: 'media/av',
    transportKind: 'webrtc-live-cast',
    streamUrl: 'stream://live',
  }]);
  const nowIds = manager.getSnapshot().now.map(f => f.feedId);
  assert.deepEqual(nowIds, ['webrtc:rtc-99']);
  assert.equal(manager.getSnapshot().now[0].title, 'Back Camera');

  // Switching audience to selected name surfaces Bob's camera.
  manager.setAudience({mode: 'selected', names: ['Bob']});
  assert.ok(manager.getSnapshot().available.some(f => f.feedId === 'supply:peer-bob:local:cam:back'));

  // Deactivating clears the watch demand.
  await manager.deactivateFeed('webrtc:rtc-99');
  assert.equal(manager.hasActiveWatchDemand('peer-iphone', 'local:cam:back'), false);
  manager.dispose();
});

test('activateFeed moves watched remote supply into Now immediately before durable storage write finishes', async () => {
  let resolveWatch;
  const watchPending = new Promise(resolve => { resolveWatch = resolve; });
  const manager = new FireTvLiveFeedsManager({
    acceptWebRtcOffer: async () => {},
    rejectWebRtcOffer: async () => {},
    stopWebRtcSession: async () => {},
    connectDirectCamera: async () => {},
    stopDirectFeed: async () => {},
    setRemoteStreamWatch: async () => {
      await watchPending;
    },
  });

  manager.setKnownPeers([{personId: 'peer-iphone', name: 'fotos-ios', isIom: true}]);
  manager.setPeerLiveSupply('peer-iphone', {
    version: 1,
    supplierPersonId: 'peer-iphone',
    deviceName: 'fotos-ios',
    feeds: [{
      streamId: 'local:cam:back',
      title: 'Back Camera',
      sourceKind: 'local-camera',
      mediaKinds: 'av',
      state: 'live',
      remoteWakePolicy: 'live-only',
      transports: ['webrtc-live-cast'],
    }],
  });

  // Before watch write resolves, the feed is already in Now (connecting).
  const activating = manager.activateFeed('supply:peer-iphone:local:cam:back');
  assert.ok(manager.getSnapshot().now.some(f => f.feedId === 'supply:peer-iphone:local:cam:back'));
  assert.equal(manager.getSnapshot().now[0].phase, 'connecting');
  resolveWatch();
  await activating;
  manager.dispose();
});
