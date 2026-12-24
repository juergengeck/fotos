import assert from 'node:assert/strict';
import test from 'node:test';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';

const compiled = await build({
  stdin: {contents: "export * from './RuntimeController'; export * from './media'; export * from './identity'; export * from './changes'; export * from './schema'; export * from './peerConnections';",
    resolveDir: fileURLToPath(new URL('.', import.meta.url)), loader: 'ts'},
  bundle: true, write: false, format: 'esm', platform: 'node', logLevel: 'silent',
});
const {RuntimeController, BlobMediaCache, blobCacheName, projectVerifiedPhotos, projectVerifiedGalleries, deriveSharedGalleryTitle, indexProjectedVideosByPeer,
  loadDeviceIdentity, openDeviceAccount, DEVICE_IDENTITY_KEY, DEVICE_STORAGE_DIRECTORY, classifyFotosArrival, admitRuntimeSchema,
  enablePairedPeerConnections, createPeerConnectionDemander} = await import(`data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0].text).toString('base64')}`);

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((done, fail) => { resolve = done; reject = fail; });
  return {promise, resolve, reject};
}
function backend(overrides = {}) {
  let listener;
  return {open: async () => {}, close: async () => {}, projectPhotos: async () => [],
    createPairingInvitation: async () => 'https://fotos.one/invite',
    subscribeChanges: callback => { listener = callback; return () => { listener = undefined; }; },
    arrival: (change = 'authorization') => listener?.(change), ...overrides};
}
const flush = () => new Promise(resolve => setImmediate(resolve));
const hash = 'a'.repeat(64);

test('first startup persists secure identity before returning; later startup restores exactly it', async () => {
  const saved = new Map();
  const store = {getItemAsync: async key => saved.get(key) ?? null,
    setItemAsync: async (key, value) => { saved.set(key, value); }};
  let generated = 0;
  const random = async size => { generated++; return Uint8Array.from({length: size}, (_, index) => index); };
  const first = await loadDeviceIdentity(store, random);
  assert.equal(JSON.parse(saved.get(DEVICE_IDENTITY_KEY)).secret, first.credentials.secret);
  assert.equal(first.credentials.secret.length, 64);
  assert.equal(first.provisioning, 'pending');
  assert.equal(JSON.parse(saved.get(DEVICE_IDENTITY_KEY)).provisioning, 'pending');
  const restored = await loadDeviceIdentity(store, random);
  assert.deepEqual(restored.credentials, first.credentials);
  assert.equal(restored.provisioning, 'pending');
  assert.equal(generated, 1);
});

test('corrupt persisted identity and secure-store failures never replace identity or open an alternate account', async () => {
  let written = false;
  const store = {getItemAsync: async () => '{"version":1,"secret":"broken"}',
    setItemAsync: async () => { written = true; }};
  await assert.rejects(loadDeviceIdentity(store, async () => { throw new Error('must not regenerate'); }), /saved Fire TV identity is invalid/);
  assert.equal(written, false);
  await assert.rejects(loadDeviceIdentity({...store, getItemAsync: async () => 'private-secret-invalid-json'},
    async () => new Uint8Array()), error => !error.message.includes('private-secret'));
  await assert.rejects(loadDeviceIdentity({getItemAsync: async () => null,
    setItemAsync: async () => { throw new Error('Keystore unavailable'); }}, async n => new Uint8Array(n)), /Keystore unavailable/);
});

test('startup failure is visible; explicit retry closes resources and can recover', async () => {
  let opens = 0;
  let closes = 0;
  const port = backend({open: async () => { if (++opens === 1) throw new Error('Storage locked'); },
    close: async () => { closes++; }});
  const runtime = new RuntimeController(port);
  const states = [];
  runtime.subscribe(snapshot => states.push(snapshot.status));
  await runtime.start();
  assert.equal(runtime.getSnapshot().status, 'error');
  assert.equal(runtime.getSnapshot().error, 'Storage locked');
  await runtime.retry();
  assert.equal(runtime.getSnapshot().status, 'ready');
  assert.equal(closes, 1);
  assert.deepEqual(states.filter((state, index) => index === 0 || state !== states[index - 1]),
    ['starting', 'error', 'starting', 'ready']);
  await runtime.dispose();
});

test('photo arrivals coalesce during projection and a late revocation cannot publish an older result', async () => {
  let calls = 0;
  const oldProjection = deferred();
  const port = backend({projectPhotos: async () => ++calls === 1 ? oldProjection.promise : []});
  const runtime = new RuntimeController(port);
  const snapshots = [];
  runtime.subscribe(snapshot => snapshots.push(snapshot));
  const start = runtime.start();
  await flush();
  port.arrival();
  port.arrival();
  oldProjection.resolve([{id: 'revoked', name: 'Must not appear'}]);
  await start;
  assert.equal(calls, 2);
  assert.equal(snapshots.some(snapshot => snapshot.photos.some(photo => photo.id === 'revoked')), false);
  assert.deepEqual(runtime.getSnapshot().photos, []);
  await runtime.dispose();
});

test('pairing URL is transient and a creation finishing after modal closure stays hidden', async () => {
  const invitation = deferred();
  const runtime = new RuntimeController(backend({createPairingInvitation: () => invitation.promise}));
  await runtime.start();
  const pairing = runtime.createPairingInvitation();
  assert.equal(runtime.getSnapshot().pairingBusy, true);
  runtime.closePairing();
  invitation.resolve('https://fotos.one/invite#private-token');
  await pairing;
  assert.equal(runtime.getSnapshot().pairingUrl, undefined);
  assert.equal(runtime.getSnapshot().pairingBusy, false);
  await runtime.dispose();
});

test('pairing success for the active invitation clears the QR code and marks pairing connected', async () => {
  let onPaired;
  const token = 'fire-token-123';
  const inviteUrl = `https://fotos.one/invites/invitePartner?invited=true#${encodeURIComponent(JSON.stringify({token, publicKey: 'a'.repeat(64), url: 'wss://api.glue.one/comm'}))}`;
  const runtime = new RuntimeController(backend({
    createPairingInvitation: async () => inviteUrl,
    subscribePairingSuccess: listener => { onPaired = listener; return () => { onPaired = undefined; }; },
  }));
  await runtime.start();
  await runtime.createPairingInvitation();
  assert.equal(runtime.getSnapshot().pairingUrl, inviteUrl);
  assert.equal(runtime.getSnapshot().pairingConnected, false);
  // Unrelated token must not close the active invitation.
  onPaired?.('other-token');
  assert.equal(runtime.getSnapshot().pairingUrl, inviteUrl);
  assert.equal(runtime.getSnapshot().pairingConnected, false);
  // Active token transitions to connected state.
  onPaired?.(token);
  assert.equal(runtime.getSnapshot().pairingUrl, undefined);
  assert.equal(runtime.getSnapshot().pairingConnected, true);
  runtime.closePairing();
  assert.equal(runtime.getSnapshot().pairingConnected, false);
  await runtime.dispose();
});

test('projection failures clear photos visibly and a later arrival may re-evaluate the state', async () => {
  let broken = false;
  const port = backend({projectPhotos: async () => {
    if (broken) throw new Error('Signature verification failed');
    return [{id: 'one', name: 'Shared'}];
  }});
  const runtime = new RuntimeController(port);
  await runtime.start();
  broken = true;
  port.arrival();
  await flush();
  assert.equal(runtime.getSnapshot().status, 'error');
  assert.equal(runtime.getSnapshot().error, 'Signature verification failed');
  assert.deepEqual(runtime.getSnapshot().photos, []);
  broken = false;
  port.arrival();
  await flush();
  assert.equal(runtime.getSnapshot().status, 'ready');
  await runtime.dispose();
});

test('native media cache uses content-addressed paths and missing bytes are retried only by caller after arrival', async () => {
  const files = new Map();
  let arrived = false;
  let reads = 0;
  const cache = new BlobMediaCache({exists: name => files.has(name),
    write: (name, bytes) => { files.set(name, bytes); }, uri: name => `file:///app/cache/${name}`},
  async () => { reads++; if (!arrived) throw Object.assign(new Error('Missing bytes'), {name: 'FileNotFoundError'});
    return Uint8Array.from([1, 2, 3]).buffer; });
  assert.equal(await cache.resolve(hash, 'image/jpeg'), undefined);
  await flush();
  assert.equal(reads, 1);
  arrived = true;
  assert.equal(await cache.resolve(hash, 'image/jpeg'), `file:///app/cache/${hash}.jpg`);
  assert.equal(await cache.resolve(hash, 'image/jpeg'), `file:///app/cache/${hash}.jpg`);
  assert.equal(reads, 2);
  assert.deepEqual([...files.get(`${hash}.jpg`)], [1, 2, 3]);
  assert.throws(() => blobCacheName('../outside', 'image/jpeg'), /Invalid/);
  const failed = new BlobMediaCache({exists: () => false}, async () => { throw new Error('Decryption failed'); });
  await assert.rejects(failed.resolve(hash, 'image/jpeg'), /Decryption failed/);
});

test('only active verified scopes reach native media and desktop source paths never become URIs', async () => {
  const entry = {$type$: 'FotosEntry', contentHash: hash, streamId: 's', mime: 'image/jpeg', size: 4,
    sourcePath: '/Users/sender/private/image.jpg', thumb: 'b'.repeat(64), variants: new Set(['preview'])};
  const scopes = [
    {status: 'active', verified: false, entries: [{...entry, contentHash: 'unverified'}]},
    {status: 'revoked', verified: true, entries: [{...entry, contentHash: 'revoked'}]},
    {status: 'active', verified: true, entries: [entry]},
  ];
  const requested = [];
  const photos = await projectVerifiedPhotos(scopes, {
    entryId: async value => value.contentHash,
    getVariant: async () => ({$type$: 'FotosMediaVariant', family: hash, role: 'preview', mime: 'image/webp', blob: 'c'.repeat(64)}),
    mediaUri: async (blob, mime) => { requested.push(blob); return `file:///cache/${blobCacheName(blob, mime)}`; },
  });
  assert.equal(photos.length, 1);
  assert.equal(photos[0].id, hash);
  assert.equal(photos[0].name, 'image.jpg');
  assert.match(photos[0].mediaUri, /^file:\/\/\/cache\/c+\.webp$/);
  assert.equal(JSON.stringify(photos).includes('/Users/sender'), false);
  assert.deepEqual(requested, ['b'.repeat(64), 'c'.repeat(64)]);
});

test('verified video entries project playable media with poster thumbnails and skip documents', async () => {
  const imageEntry = {$type$: 'FotosEntry', contentHash: hash, streamId: 's', mime: 'image/jpeg', size: 4,
    variants: new Set(['thumb'])};
  const videoEntry = {$type$: 'FotosEntry', contentHash: 'c'.repeat(64), streamId: 's', mime: 'video/mp4', size: 8,
    thumb: 'e'.repeat(64), variants: new Set(['original'])};
  const docEntry = {$type$: 'FotosEntry', contentHash: 'f'.repeat(64), streamId: 's', mime: 'application/pdf', size: 8,
    variants: new Set()};
  const scopes = [{status: 'active', verified: true, entries: [imageEntry, videoEntry, docEntry]}];
  const photos = await projectVerifiedPhotos(scopes, {
    entryId: async value => value.contentHash,
    getVariant: async variantHash => {
      if (variantHash === 'thumb') return {$type$: 'FotosMediaVariant', family: hash, role: 'thumbnail', mime: 'image/jpeg', blob: 'b'.repeat(64)};
      if (variantHash === 'original') return {$type$: 'FotosMediaVariant', family: 'c'.repeat(64), role: 'original', mime: 'video/mp4', blob: 'd'.repeat(64), byteSize: 1024};
      throw new Error('unknown variant');
    },
    mediaUri: async (blob, mime) => `file:///cache/${blobCacheName(blob, mime)}`,
  });
  assert.equal(photos.length, 2);
  const video = photos.find(photo => photo.id === 'c'.repeat(64));
  assert.equal(video.mimeType, 'video/mp4');
  assert.match(video.mediaUri, /\.mp4$/);
  assert.match(video.thumbnailUri, /\.jpg$/);
  assert.equal(photos.some(photo => photo.mimeType === 'application/pdf'), false);
});

test('metadata remains present when referenced variants or blobs have not arrived', async () => {
  const photos = await projectVerifiedPhotos([{status: 'active', verified: true, entries: [
    {$type$: 'FotosEntry', contentHash: hash, streamId: 's', mime: 'image/jpeg', size: 4, variants: new Set(['late'])},
  ]}], {entryId: async () => hash, getVariant: async () => { throw Object.assign(new Error('late'), {name: 'FileNotFoundError'}); },
    mediaUri: async () => undefined});
  assert.equal(photos.length, 1);
  assert.equal(photos[0].mediaUri, undefined);
  assert.equal(photos[0].thumbnailUri, undefined);
});


test('concurrent retry actions share one restart and dispose retires pending pairing work', async () => {
  let opens = 0;
  let closes = 0;
  const closing = deferred();
  const invitation = deferred();
  const runtime = new RuntimeController(backend({open: async () => { opens++; },
    close: async () => { closes++; if (closes === 1) await closing.promise; },
    createPairingInvitation: () => invitation.promise}));
  await runtime.start();
  const pairing = runtime.createPairingInvitation();
  const first = runtime.retry();
  const second = runtime.retry();
  assert.equal(first, second);
  await flush();
  assert.equal(closes, 1);
  closing.resolve();
  await first;
  assert.equal(opens, 2);
  invitation.resolve('https://fotos.one/retired');
  await pairing;
  assert.equal(runtime.getSnapshot().pairingUrl, undefined);
  const disposal = runtime.dispose();
  assert.equal(runtime.dispose(), disposal);
  await disposal;
  assert.equal(closes, 2);
});


test('authorization evidence clears the old fullscreen photo synchronously while the new projection is unresolved', async () => {
  const pending = deferred();
  let projections = 0;
  const revoked = {id: 'revoked-photo', name: 'Previously shared', mediaUri: 'file:///cache/revoked.jpg'};
  const port = backend({projectPhotos: async () => ++projections === 1 ? [revoked] : pending.promise});
  const runtime = new RuntimeController(port);
  await runtime.start();
  assert.equal(runtime.getSnapshot().photos[0].id, revoked.id);
  port.arrival('authorization');
  // Do not resolve the projection: the already displayed photo must disappear
  // in the arrival callback, before verification or native blob reads finish.
  assert.equal(runtime.getSnapshot().status, 'starting');
  assert.deepEqual(runtime.getSnapshot().photos, []);
  await flush();
  assert.deepEqual(runtime.getSnapshot().photos, []);
  pending.resolve([]);
  await flush();
  assert.equal(runtime.getSnapshot().status, 'ready');
  assert.deepEqual(runtime.getSnapshot().photos, []);
  await runtime.dispose();
});

test('blob-only arrivals retain the authorized gallery while native materialization is unresolved', async () => {
  const pending = deferred();
  let projections = 0;
  const authorized = {id: 'allowed-photo', name: 'Still shared', thumbnailUri: 'file:///cache/thumb.jpg'};
  const port = backend({projectPhotos: async () => ++projections === 1 ? [authorized] : pending.promise});
  const runtime = new RuntimeController(port);
  await runtime.start();
  port.arrival('media');
  assert.equal(runtime.getSnapshot().status, 'ready');
  assert.deepEqual(runtime.getSnapshot().photos, [authorized]);
  await flush();
  assert.deepEqual(runtime.getSnapshot().photos, [authorized]);
  pending.resolve([{...authorized, mediaUri: 'file:///cache/preview.jpg'}]);
  await flush();
  assert.equal(runtime.getSnapshot().photos[0].mediaUri, 'file:///cache/preview.jpg');
  await runtime.dispose();
});

test('native arrivals distinguish authorization evidence from blob and variant materialization', () => {
  for (const type of ['FotosShareIndex', 'FotosShareCertificate', 'FotosShareCertificateChain', 'FotosShareManifest',
    'Signature', 'Profile', 'Someone', 'Keys', 'TrustKeysCertificate', 'Certificate',
    'IssuerKeyBundleStatus', 'EffectiveIssuerKeyHead', 'PersonalTrustAttestation',
    'PersonalTrustProjection', 'OwnerCredentialTrustProjection', 'OwnerCredentialTrustState']) {
    assert.equal(classifyFotosArrival({kind: 'object', type}), 'authorization');
  }
  assert.equal(classifyFotosArrival({kind: 'blob', type: 'BLOB'}), 'media');
  assert.equal(classifyFotosArrival({kind: 'object', type: 'FotosMediaVariant'}), 'media');
  assert.equal(classifyFotosArrival({kind: 'object', type: 'FotosEntry'}), 'media');
  assert.equal(classifyFotosArrival({kind: 'object', type: 'RuntimeSupply'}), 'media');
  assert.equal(classifyFotosArrival({kind: 'object', type: 'RuntimeDemand'}), 'media');
  assert.equal(classifyFotosArrival({kind: 'object', type: 'RuntimeSupply', domain: 'fotos-collection-sync'}), 'media');
  assert.equal(classifyFotosArrival({kind: 'object', type: 'RuntimeSupply', domain: 'fotos-live-streams'}), undefined);
  assert.equal(classifyFotosArrival({kind: 'object', type: 'RuntimeDemand', domain: 'fotos-live-streams'}), undefined);
  assert.equal(classifyFotosArrival({kind: 'object', type: 'Unrelated'}), undefined);
});


test('legacy and explicitly established identities never register a replacement after login failure', async () => {
  for (const marker of [undefined, 'established']) {
    const original = {version: 1, email: `fire-${'1'.repeat(32)}@device.fotos.one`,
      secret: '2'.repeat(64), instanceName: 'Fotos Fire TV', ...(marker ? {provisioning: marker} : {})};
    const serialized = JSON.stringify(original);
    let writes = 0;
    const store = {getItemAsync: async key => {
      assert.equal(key, 'fotos.fire.local-identity.v1');
      return serialized;
    }, setItemAsync: async () => { writes++; }};
    const loaded = await loadDeviceIdentity(store, async () => { throw new Error('must not generate new credentials'); });
    const logins = [];
    let provisioningCalls = 0;
    const auth = {login: async (...args) => { logins.push(args); throw new Error('Existing storage unavailable'); },
      loginOrRegister: async () => { provisioningCalls++; }};
    await assert.rejects(openDeviceAccount(auth, loaded, store,
      () => { throw new Error('authentication never succeeded'); }), /Existing storage unavailable/);
    assert.deepEqual(logins, [[original.email, original.secret, original.instanceName]]);
    assert.equal(provisioningCalls, 0);
    assert.equal(writes, 0);
    assert.equal(loaded.provisioning, 'established');
  }
  assert.equal(DEVICE_STORAGE_DIRECTORY, 'fotos.fire.storage');
});

test('a process restart before ONE storage creation provisions with the same durable credentials', async () => {
  let serialized;
  let entropyCalls = 0;
  const store = {getItemAsync: async () => serialized ?? null,
    setItemAsync: async (_key, value) => { serialized = value; }};
  const first = await loadDeviceIdentity(store, async size => { entropyCalls++; return new Uint8Array(size); });
  assert.equal(JSON.parse(serialized).provisioning, 'pending');
  // The process stops here, before any ONE storage creation. Its replacement reads
  // the durable pending marker and must use exactly those same credentials.
  const restarted = await loadDeviceIdentity(store, async () => { throw new Error('must not regenerate'); });
  const registrations = [];
  let authenticated = false;
  await openDeviceAccount({login: async () => { throw new Error('pending first provisioning needs existence-aware admission'); },
    loginOrRegister: async (...args) => {
      assert.equal(JSON.parse(serialized).provisioning, 'pending');
      registrations.push(args);
    }}, restarted, store, () => { authenticated = true; });
  assert.deepEqual(registrations, [[first.credentials.email, first.credentials.secret, first.credentials.instanceName]]);
  assert.equal(entropyCalls, 1);
  assert.equal(authenticated, true);
  assert.equal(JSON.parse(serialized).provisioning, 'established');
  assert.equal(restarted.provisioning, 'established');
  assert.equal('created' in JSON.parse(serialized), false);
  const established = await loadDeviceIdentity(store, async () => { throw new Error('must not regenerate'); });
  assert.deepEqual(established.credentials, first.credentials);
  assert.equal(established.provisioning, 'established');
});

test('registration failure preserves pending credentials and surfaces the auth owner error', async () => {
  let serialized;
  const store = {getItemAsync: async () => serialized ?? null,
    setItemAsync: async (_key, value) => { serialized = value; }};
  const first = await loadDeviceIdentity(store, async size => new Uint8Array(size));
  const failure = new Error('Instance creation interrupted');
  await assert.rejects(openDeviceAccount({login: async () => {},
    loginOrRegister: async () => { throw failure; }}, first, store,
  () => { throw new Error('authentication never succeeded'); }), error => error === failure);
  assert.equal(JSON.parse(serialized).provisioning, 'pending');
  const restarted = await loadDeviceIdentity(store, async () => { throw new Error('must not regenerate'); });
  assert.deepEqual(restarted.credentials, first.credentials);
  assert.equal(restarted.provisioning, 'pending');
});

test('a completion-marker write failure reopens a fully provisioned instance without replacing its identity', async () => {
  let serialized;
  let failCompletion = true;
  const store = {getItemAsync: async () => serialized ?? null, setItemAsync: async (_key, value) => {
    if (JSON.parse(value).provisioning === 'established' && failCompletion) throw new Error('Keystore write interrupted');
    serialized = value;
  }};
  const first = await loadDeviceIdentity(store, async size => new Uint8Array(size));
  let instanceExists = false;
  let registrations = 0;
  let existingLogins = 0;
  let authenticated = 0;
  const auth = {login: async () => { throw new Error('pending provisioning must resolve interrupted registration'); },
    loginOrRegister: async (...credentials) => {
      assert.deepEqual(credentials, [first.credentials.email, first.credentials.secret, first.credentials.instanceName]);
      if (instanceExists) existingLogins++;
      else { registrations++; instanceExists = true; }
    }};
  await assert.rejects(openDeviceAccount(auth, first, store, () => { authenticated++; }), /Keystore write interrupted/);
  assert.equal(authenticated, 1, 'backend owns logout cleanup before completion persistence can fail');
  assert.equal(JSON.parse(serialized).provisioning, 'pending');
  failCompletion = false;
  const restarted = await loadDeviceIdentity(store, async () => { throw new Error('must not regenerate'); });
  await openDeviceAccount(auth, restarted, store, () => { authenticated++; });
  assert.equal(registrations, 1);
  assert.equal(existingLogins, 1);
  assert.equal(authenticated, 2);
  assert.equal(JSON.parse(serialized).provisioning, 'established');
});

test('current runtime schema adds only missing recipe hashes and new index types, preserving stored definitions', async () => {
  const oldRecipe = {$type$: 'Recipe', name: 'Existing', rule: []};
  const newRecipe = {$type$: 'Recipe', name: 'NewTrustEvidence', rule: []};
  const current = {recipe: new Set(['old-hash']),
    enabledReverseMapTypes: new Map([['Existing', new Set(['subject'])], ['OldOnly', new Set(['owner'])]]),
    enabledReverseMapTypesForIdObjects: new Map([['Existing', new Set(['id'])]])};
  const desired = {recipes: [oldRecipe, newRecipe],
    reverseMaps: new Map([['Existing', new Set(['subject'])], ['NewTrustEvidence', new Set(['subject'])]]),
    reverseMapsForIdObjects: new Map([['Existing', new Set(['id'])], ['NewTrustEvidence', new Set(['id'])]])};
  const writes = [];
  await admitRuntimeSchema(current, desired, {
    hashRecipe: async recipe => recipe === oldRecipe ? 'old-hash' : 'new-hash',
    publish: async additions => { writes.push(additions); },
  });
  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0].recipes, [newRecipe]);
  assert.deepEqual([...writes[0].enabledReverseMapTypes], [['NewTrustEvidence', new Set(['subject'])]]);
  assert.deepEqual([...writes[0].enabledReverseMapTypesForIdObjects], [['NewTrustEvidence', new Set(['id'])]]);
  assert.deepEqual([...current.enabledReverseMapTypes], [['Existing', new Set(['subject'])], ['OldOnly', new Set(['owner'])]]);
  assert.deepEqual([...current.recipe], ['old-hash']);
  // The exact persisted schema on the next startup requires no additional write.
  await admitRuntimeSchema({recipe: new Set(['old-hash', 'new-hash']),
    enabledReverseMapTypes: new Map([...current.enabledReverseMapTypes, ...writes[0].enabledReverseMapTypes]),
    enabledReverseMapTypesForIdObjects: new Map([...current.enabledReverseMapTypesForIdObjects, ...writes[0].enabledReverseMapTypesForIdObjects])},
  desired, {hashRecipe: async recipe => recipe === oldRecipe ? 'old-hash' : 'new-hash',
    publish: async () => { throw new Error('schema is already admitted'); }});
});

test('conflicting existing object or identity index definitions stop admission before any persistence', async () => {
  for (const conflictingField of ['reverseMaps', 'reverseMapsForIdObjects']) {
    const current = {recipe: new Set(),
      enabledReverseMapTypes: new Map([['Existing', new Set(['subject'])]]),
      enabledReverseMapTypesForIdObjects: new Map([['Existing', new Set(['id'])]])};
    const desired = {recipes: [], reverseMaps: new Map([['Existing', new Set(['subject'])]]),
      reverseMapsForIdObjects: new Map([['Existing', new Set(['id'])]])};
    desired[conflictingField].get('Existing').add('new-property');
    let writes = 0;
    await assert.rejects(admitRuntimeSchema(current, desired, {
      hashRecipe: async () => { throw new Error('conflicts must fail before recipe hashing'); },
      publish: async () => { writes++; },
    }), /saved Fire TV reverse-map definition conflicts for Existing/);
    assert.equal(writes, 0);
    assert.deepEqual([...current.enabledReverseMapTypes.get('Existing')], ['subject']);
    assert.deepEqual([...current.enabledReverseMapTypesForIdObjects.get('Existing')], ['id']);
  }
});

test('schema persistence failure remains a startup failure and never mutates the admitted preimage', async () => {
  const current = {recipe: new Set(['existing-hash']),
    enabledReverseMapTypes: new Map(), enabledReverseMapTypesForIdObjects: new Map()};
  const failure = new Error('Instance publication failed');
  await assert.rejects(admitRuntimeSchema(current, {recipes: [],
    reverseMaps: new Map([['NewTrustEvidence', new Set(['subject'])]]), reverseMapsForIdObjects: new Map()}, {
    hashRecipe: async () => '', publish: async () => { throw failure; },
  }), error => error === failure);
  assert.equal(current.enabledReverseMapTypes.size, 0);
  assert.deepEqual([...current.recipe], ['existing-hash']);
});


test('an auth-owner partial-storage failure is visible in the app and preserves pending credentials without replacement or erase', async () => {
  const pending = {version: 1, email: `fire-${'3'.repeat(32)}@device.fotos.one`,
    secret: '4'.repeat(64), instanceName: 'Fotos Fire TV', provisioning: 'pending'};
  const serialized = JSON.stringify(pending);
  let writes = 0;
  let replacements = 0;
  let erases = 0;
  let authenticated = false;
  const ownerFailure = new Error('[one.core] Required existing Instance record is missing; refusing identity creation');
  const store = {getItemAsync: async () => serialized, setItemAsync: async () => { writes++; }};
  const auth = {
    login: async () => { throw new Error('pending state must use the canonical pending API'); },
    loginOrRegister: async (...credentials) => {
      assert.deepEqual(credentials, [pending.email, pending.secret, pending.instanceName]);
      // Canonical instanceExists sees the partial directory, then strict login
      // refuses its missing Instance record. The app must retain that failure.
      throw ownerFailure;
    },
    register: async () => { replacements++; },
    erase: async () => { erases++; },
    logoutAndErase: async () => { erases++; },
  };
  const runtime = new RuntimeController(backend({open: async () => {
    const loaded = await loadDeviceIdentity(store, async () => { throw new Error('must not generate replacement credentials'); });
    await openDeviceAccount(auth, loaded, store, () => { authenticated = true; });
  }}));
  await runtime.start();
  assert.equal(runtime.getSnapshot().status, 'error');
  assert.equal(runtime.getSnapshot().error, ownerFailure.message);
  assert.deepEqual(runtime.getSnapshot().photos, []);
  assert.equal(authenticated, false);
  assert.equal(writes, 0);
  assert.equal(replacements, 0);
  assert.equal(erases, 0);
  const preserved = await loadDeviceIdentity(store, async () => { throw new Error('must not regenerate'); });
  assert.equal(preserved.provisioning, 'pending');
  assert.equal(preserved.credentials.secret, pending.secret);
  assert.equal(await store.getItemAsync(DEVICE_IDENTITY_KEY), serialized);
  await runtime.dispose();
});

function memoryStorage() {
  const files = new Map();
  return {files,
    exists: name => files.has(name),
    write: (name, bytes) => { files.set(name, bytes); },
    uri: name => `file:///app/cache/${name}`,
    delete: name => { files.delete(name); },
    list: () => [...files.keys()],
    size: name => files.has(name) ? files.get(name).length : undefined,
    read: name => files.get(name)};
}

test('budgeted projection pins favorite HD, skips overflow blobs, and deletes revoked files', async () => {
  const store = memoryStorage();
  const sizes = new Map();
  const cache = new BlobMediaCache(store, async hash => new Uint8Array(sizes.get(hash) ?? 3).buffer);
  const favThumb = 'd'.repeat(64), favPreview = 'f'.repeat(64);
  const plainThumb = 'c'.repeat(64), plainPreview = 'e'.repeat(64);
  sizes.set(favThumb, 45 * 1024).set(favPreview, 350 * 1024)
    .set(plainThumb, 45 * 1024).set(plainPreview, 350 * 1024);
  const variants = new Map([
    ['v-fav-thumb', {$type$: 'FotosMediaVariant', family: 'fav', role: 'thumbnail', mime: 'image/jpeg', blob: favThumb, byteSize: 45 * 1024}],
    ['v-fav-hd', {$type$: 'FotosMediaVariant', family: 'fav', role: 'preview', mime: 'image/jpeg', blob: favPreview, byteSize: 350 * 1024}],
    ['v-plain-thumb', {$type$: 'FotosMediaVariant', family: 'plain', role: 'thumbnail', mime: 'image/jpeg', blob: plainThumb, byteSize: 45 * 1024}],
    ['v-plain-hd', {$type$: 'FotosMediaVariant', family: 'plain', role: 'preview', mime: 'image/jpeg', blob: plainPreview, byteSize: 350 * 1024}],
  ]);
  const entry = (id, favorite, thumb, hashes) => ({contentHash: id, streamId: 's', mime: 'image/jpeg', size: 1,
    thumb, variants: new Set(hashes), ...(favorite ? {favorite: true} : {})});
  const requested = [];
  const deps = {entryId: async value => value.contentHash,
    getVariant: async value => variants.get(value),
    mediaUri: async (blob, mime) => { requested.push(blob); return `file:///cache/${blobCacheName(blob, mime)}`; }};
  const scope = entries => [{status: 'active', verified: true, scope: {kind: 'collection', id: 'c1'}, entries}];
  // Pre-materialize every blob so eviction has real files to delete.
  for (const blob of [favThumb, favPreview, plainThumb, plainPreview]) await cache.resolve(blob, 'image/jpeg');
  // 500KiB budget: two 45KiB thumbs + the 350KiB favorite preview fit (440KiB);
  // the plain 350KiB preview would overflow and stays a thumbnail-only photo.
  const photos = await projectVerifiedPhotos(scope([
    entry('fav', true, favThumb, ['v-fav-thumb', 'v-fav-hd']),
    entry('plain', false, plainThumb, ['v-plain-thumb', 'v-plain-hd']),
  ]), deps, {cache, budgetBytes: 500 * 1024});
  const byId = new Map(photos.map(photo => [photo.id, photo]));
  assert.ok(byId.get('fav').mediaUri);
  assert.ok(byId.get('fav').thumbnailUri);
  assert.equal(byId.get('fav').favorite, true);
  assert.equal(byId.get('plain').mediaUri, undefined);
  assert.ok(byId.get('plain').thumbnailUri);
  assert.equal(requested.includes(plainPreview), false);
  assert.equal(store.files.has(blobCacheName(favPreview, 'image/jpeg')), true);
  assert.equal(store.files.has(blobCacheName(plainPreview, 'image/jpeg')), false);
  // Revoking the plain share deletes its remaining thumbnail file as well.
  await projectVerifiedPhotos(scope([entry('fav', true, favThumb, ['v-fav-thumb', 'v-fav-hd'])]),
    deps, {cache, budgetBytes: 500 * 1024});
  assert.equal(store.files.has(blobCacheName(plainThumb, 'image/jpeg')), false);
  assert.equal(store.files.has(blobCacheName(favThumb, 'image/jpeg')), true);
});

test('cache touch, stats, authorized reconciliation, and index restore round-trip', async () => {
  const store = memoryStorage();
  const cache = new BlobMediaCache(store, async () => new Uint8Array([7, 8, 9]).buffer);
  await cache.restore();
  const one = '1'.repeat(64), two = '2'.repeat(64);
  await cache.resolve(one, 'image/jpeg', 'favorite');
  await cache.resolve(two, 'image/jpeg', 'lru');
  assert.equal(cache.touchHash(one), 1);
  assert.equal(cache.touchHash('0'.repeat(64)), 0);
  const stats = cache.getStats();
  assert.equal(stats.files, 2);
  assert.equal(stats.bytes, 6);
  assert.equal(stats.budgetBytes, 512 * 1024 * 1024);
  const deleted = cache.reconcileAuthorized(new Set([blobCacheName(one, 'image/jpeg')]));
  assert.deepEqual(deleted, [blobCacheName(two, 'image/jpeg')]);
  assert.equal(store.files.has(blobCacheName(two, 'image/jpeg')), false);
  assert.equal(store.files.has(blobCacheName(one, 'image/jpeg')), true);
  // A restart reloads the persisted index, drops entries whose files are gone,
  // and deletes orphan files that match no entry.
  const stray = `${'3'.repeat(64)}.jpg`;
  store.files.set(stray, new Uint8Array([1]));
  store.files.delete(blobCacheName(one, 'image/jpeg'));
  const revived = new BlobMediaCache(store, async () => { throw new Error('unreachable'); });
  await revived.restore();
  assert.equal(revived.snapshotIndex().length, 0);
  assert.equal(store.files.has(stray), false);
  assert.equal(store.files.has('cache-index.json'), true);
  assert.deepEqual(revived.getStats().files, 0);
});

test('budgeted projection keeps metadata when blobs have not arrived', async () => {
  const store = memoryStorage();
  const cache = new BlobMediaCache(store, async () => { throw new Error('no bytes yet'); });
  const photos = await projectVerifiedPhotos([{status: 'active', verified: true,
    scope: {kind: 'gallery', id: 'g'},
    entries: [{contentHash: hash, streamId: 's', mime: 'image/jpeg', size: 4, favorite: true}]}],
  {entryId: async () => hash,
    getVariant: async () => { throw Object.assign(new Error('late'), {name: 'FileNotFoundError'}); },
    mediaUri: async () => undefined},
  {cache, budgetBytes: 512 * 1024 * 1024});
  assert.equal(photos.length, 1);
  assert.equal(photos[0].mediaUri, undefined);
  assert.equal(photos[0].thumbnailUri, undefined);
  assert.equal(photos[0].favorite, true);
});

test('controller touchPhoto delegates to the backend and publishes cache stats', async () => {
  const touched = [];
  const port = backend({projectPhotos: async () => [{id: 'one', name: 'One'}],
    touchPhoto: async id => { touched.push(id); },
    getCacheStats: () => ({files: 2, bytes: 100, budgetBytes: 512 * 1024 * 1024})});
  const runtime = new RuntimeController(port);
  await runtime.start();
  assert.deepEqual(runtime.getSnapshot().cacheStats, {files: 2, bytes: 100, budgetBytes: 512 * 1024 * 1024});
  await runtime.touchPhoto('one');
  assert.deepEqual(touched, ['one']);
  await runtime.dispose();
});

test('budgeted projection preserves LRU access times and real blob sizes across passes', async () => {
  let clock = 1000;
  const store = memoryStorage();
  const realBytes = new Map();
  const cache = new BlobMediaCache(store, async blobHash => new Uint8Array(realBytes.get(blobHash) ?? 100).buffer, {
    now: () => clock,
  });
  await cache.restore();

  const makeHash = char => char.repeat(64);
  const aThumb = makeHash('1'), aHd = makeHash('2');
  const bThumb = makeHash('3'), bHd = makeHash('4');
  const cThumb = makeHash('5'), cHd = makeHash('6');
  // 3 thumbs (30 KB total) + budget 250 KB -> room for 2 HD previews (100 KB each), not 3.
  for (const h of [aThumb, bThumb, cThumb]) realBytes.set(h, 10 * 1024);
  for (const h of [aHd, bHd, cHd]) realBytes.set(h, 100 * 1024);

  const variants = new Map([
    ['va-t', {$type$: 'FotosMediaVariant', family: 'a', role: 'thumbnail', mime: 'image/jpeg', blob: aThumb, byteSize: 10 * 1024}],
    ['va-p', {$type$: 'FotosMediaVariant', family: 'a', role: 'preview', mime: 'image/jpeg', blob: aHd}],
    ['vb-t', {$type$: 'FotosMediaVariant', family: 'b', role: 'thumbnail', mime: 'image/jpeg', blob: bThumb, byteSize: 10 * 1024}],
    ['vb-p', {$type$: 'FotosMediaVariant', family: 'b', role: 'preview', mime: 'image/jpeg', blob: bHd}],
    ['vc-t', {$type$: 'FotosMediaVariant', family: 'c', role: 'thumbnail', mime: 'image/jpeg', blob: cThumb, byteSize: 10 * 1024}],
    ['vc-p', {$type$: 'FotosMediaVariant', family: 'c', role: 'preview', mime: 'image/jpeg', blob: cHd}],
  ]);
  const scopes = [{
    status: 'active',
    verified: true,
    scope: {kind: 'collection', id: 'trip'},
    entries: [
      {contentHash: 'a', streamId: 's', mime: 'image/jpeg', size: 1, capturedAt: '2026-03-01', thumb: aThumb, variants: new Set(['va-t', 'va-p'])},
      {contentHash: 'b', streamId: 's', mime: 'image/jpeg', size: 1, capturedAt: '2026-02-01', thumb: bThumb, variants: new Set(['vb-t', 'vb-p'])},
      {contentHash: 'c', streamId: 's', mime: 'image/jpeg', size: 1, capturedAt: '2026-01-01', thumb: cThumb, variants: new Set(['vc-t', 'vc-p'])},
    ],
  }];
  const deps = {
    entryId: async entry => entry.contentHash,
    getVariant: async id => variants.get(id),
    mediaUri: (blobHash, mime) => cache.resolve(blobHash, mime),
  };

  // Pass 1 (t=1000): a and b admitted (newest first); note real 100 KB byte size (not 350 KB estimate).
  // Give budget=800 KB on pass 1 only? No: without variant.byteSize, planner estimates 350 KB until cached,
  // so pass 1 with 750 KB fits 2 estimated HD (700 KB) + 3 thumbs (30 KB) = 730 KB.
  await projectVerifiedPhotos(scopes, deps, {cache, budgetBytes: 750 * 1024, now: clock});
  const afterPass1 = new Map(cache.snapshotIndex().map(entry => [entry.hash, entry]));
  assert.equal(afterPass1.get(aHd)?.bytes, 100 * 1024);
  assert.equal(afterPass1.get(bHd)?.bytes, 100 * 1024);
  assert.equal(afterPass1.has(cHd), false);
  assert.equal(afterPass1.get(aHd)?.lastAccessedAt, 1000);
  assert.equal(afterPass1.get(bHd)?.lastAccessedAt, 1000);

  // Touch b at t=2000 so b is newer than a, then re-project at t=3000: a must keep t=1000 and b keep t=2000.
  clock = 2000;
  cache.touchHash(bHd);
  clock = 3000;
  await projectVerifiedPhotos(scopes, deps, {cache, budgetBytes: 250 * 1024, now: clock});
  const afterPass2 = new Map(cache.snapshotIndex().map(entry => [entry.hash, entry]));
  assert.equal(afterPass2.get(aHd)?.lastAccessedAt, 1000);
  assert.equal(afterPass2.get(bHd)?.lastAccessedAt, 2000);

  // Touch c's thumbnail at t=4000 -> c promotes into HD and evicts stale a (t=1000), keeping recently touched b (t=2000).
  clock = 4000;
  cache.touchHash(cThumb);
  // Planner estimates cHd at 350 KB before first read; give 500 KB budget (30 KB thumbs + 350 KB c + 100 KB b = 480 KB <= 500 KB, cannot also fit a's 100 KB).
  const pass3 = await projectVerifiedPhotos(scopes, deps, {cache, budgetBytes: 500 * 1024, now: clock});
  const byId = new Map(pass3.map(photo => [photo.id, photo]));
  assert.ok(byId.get('c')?.mediaUri);
  assert.ok(byId.get('b')?.mediaUri);
  assert.equal(byId.get('a')?.mediaUri, undefined);
});

test('key mismatch during active pairing surfaces a TV prompt and resolves according to user choice or cleanup', async () => {
  let keyMismatchHandler;
  let onPaired;
  const token = 'fire-token-key-mismatch';
  const inviteUrl = `https://fotos.one/invites/invitePartner?invited=true#${encodeURIComponent(JSON.stringify({token, publicKey: 'a'.repeat(64), url: 'wss://api.glue.one/comm'}))}`;
  const runtime = new RuntimeController(backend({
    createPairingInvitation: async () => inviteUrl,
    subscribePairingSuccess: listener => { onPaired = listener; return () => { onPaired = undefined; }; },
    setKeyMismatchHandler: handler => { keyMismatchHandler = handler; },
  }));
  await runtime.start();
  assert.equal(typeof keyMismatchHandler, 'function');

  // When pairing modal is closed, key mismatch must fail closed without prompting.
  assert.equal(await keyMismatchHandler({
    remotePersonId: '1'.repeat(64),
    remotePersonPublicKey: '2'.repeat(64),
    remoteRoutePublicKey: '3'.repeat(64),
    message: 'Key changed',
    initiatedLocally: false,
    pairingToken: token,
  }), false);
  assert.equal(runtime.getSnapshot().pairingKeyMismatch, undefined);

  await runtime.createPairingInvitation();

  // Unrelated token or locally initiated mismatch must fail closed.
  assert.equal(await keyMismatchHandler({
    remotePersonId: '1'.repeat(64),
    remotePersonPublicKey: '2'.repeat(64),
    remoteRoutePublicKey: '3'.repeat(64),
    message: 'Key changed',
    initiatedLocally: false,
    pairingToken: 'other-token',
  }), false);
  assert.equal(await keyMismatchHandler({
    remotePersonId: '1'.repeat(64),
    remotePersonPublicKey: '2'.repeat(64),
    remoteRoutePublicKey: '3'.repeat(64),
    message: 'Key changed',
    initiatedLocally: true,
    pairingToken: token,
  }), false);
  assert.equal(runtime.getSnapshot().pairingKeyMismatch, undefined);

  // Matching incoming pairing mismatch prompts on TV and resolves true when approved.
  const approvedDecision = keyMismatchHandler({
    remotePersonId: '1'.repeat(64),
    remotePersonPublicKey: '2'.repeat(64),
    remoteRoutePublicKey: '3'.repeat(64),
    message: 'Key changed',
    initiatedLocally: false,
    pairingToken: token,
  });
  assert.equal(runtime.getSnapshot().pairingKeyMismatch?.remotePersonId, '1'.repeat(64));
  assert.equal(runtime.getSnapshot().pairingKeyMismatch?.remotePersonPublicKey, '2'.repeat(64));
  runtime.respondToKeyMismatch(true);
  assert.equal(await approvedDecision, true);
  assert.equal(runtime.getSnapshot().pairingKeyMismatch, undefined);

  // Pairing success still transitions to connected afterwards.
  onPaired?.(token);
  assert.equal(runtime.getSnapshot().pairingConnected, true);

  // Start another invitation and verify Reject and closePairing both resolve false cleanly.
  await runtime.createPairingInvitation();
  const rejectedDecision = keyMismatchHandler({
    remotePersonId: '4'.repeat(64),
    remotePersonPublicKey: '5'.repeat(64),
    remoteRoutePublicKey: '6'.repeat(64),
    message: 'Key changed',
    initiatedLocally: false,
    pairingToken: token,
  });
  assert.equal(runtime.getSnapshot().pairingKeyMismatch?.remotePersonId, '4'.repeat(64));
  runtime.respondToKeyMismatch(false);
  assert.equal(await rejectedDecision, false);
  assert.equal(runtime.getSnapshot().pairingKeyMismatch, undefined);

  const closedDecision = keyMismatchHandler({
    remotePersonId: '7'.repeat(64),
    remotePersonPublicKey: '8'.repeat(64),
    remoteRoutePublicKey: '9'.repeat(64),
    message: 'Key changed',
    initiatedLocally: false,
    pairingToken: token,
  });
  assert.equal(runtime.getSnapshot().pairingKeyMismatch?.remotePersonId, '7'.repeat(64));
  runtime.closePairing();
  assert.equal(await closedDecision, false);
  assert.equal(runtime.getSnapshot().pairingKeyMismatch, undefined);

  await runtime.dispose();
  assert.equal(keyMismatchHandler, undefined);
});

test('active pairing defers redundant photo projections until handshake finishes while still retiring displayed photos on authorization', async () => {
  let onProgress;
  let projections = 0;
  const token = 'fire-token-progress';
  const inviteUrl = `https://fotos.one/invites/invitePartner?invited=true#${encodeURIComponent(JSON.stringify({token, publicKey: 'a'.repeat(64), url: 'wss://api.glue.one/comm'}))}`;
  const port = backend({
    projectPhotos: async () => {
      projections += 1;
      return [{id: `p-${projections}`, name: 'Photo'}];
    },
    createPairingInvitation: async () => inviteUrl,
    subscribePairingProgress: listener => { onProgress = listener; return () => { onProgress = undefined; }; },
  });
  const runtime = new RuntimeController(port);
  await runtime.start();
  assert.equal(projections, 1);
  assert.equal(runtime.getSnapshot().photos.length, 1);

  await runtime.createPairingInvitation();
  onProgress?.({token, active: true});
  assert.equal(runtime.getSnapshot().pairingFinishing, true);

  // Authorization arrival during pairing still clears displayed photos synchronously,
  // but defers re-projecting until pairing completes.
  port.arrival('authorization');
  port.arrival('authorization');
  port.arrival('media');
  assert.deepEqual(runtime.getSnapshot().photos, []);
  await flush();
  assert.equal(projections, 1);

  // When pairing finishes, a single deferred projection runs.
  onProgress?.({token, active: false});
  assert.equal(runtime.getSnapshot().pairingFinishing, false);
  await flush();
  assert.equal(projections, 2);
  assert.equal(runtime.getSnapshot().photos[0]?.id, 'p-2');

  await runtime.dispose();
});

test('paired peers and live connection status stay projected after pairing modal closes', async () => {
  let onPaired;
  let onPeersChanged;
  let peers = [];
  const token = 'fire-token-peers';
  const inviteUrl = `https://fotos.one/invites/invitePartner?invited=true&connectionMode=primed#${encodeURIComponent(JSON.stringify({token, publicKey: 'a'.repeat(64), url: 'wss://api.glue.one/comm'}))}`;
  const runtime = new RuntimeController(backend({
    createPairingInvitation: async () => inviteUrl,
    projectPeers: async () => peers,
    subscribePeers: listener => { onPeersChanged = listener; return () => { onPeersChanged = undefined; }; },
    subscribePairingSuccess: listener => { onPaired = listener; return () => { onPaired = undefined; }; },
  }));
  await runtime.start();
  assert.deepEqual(runtime.getSnapshot().peers, []);

  await runtime.createPairingInvitation();
  peers = [{id: '1'.repeat(64), name: 'iPhone', connected: true}];
  onPaired?.(token);
  await flush();
  assert.equal(runtime.getSnapshot().pairingConnected, true);
  assert.deepEqual(runtime.getSnapshot().peers, peers);

  // Closing the pairing modal must retain the paired/connected peer state.
  runtime.closePairing();
  assert.equal(runtime.getSnapshot().pairingConnected, false);
  assert.deepEqual(runtime.getSnapshot().peers, peers);

  // Subsequent connection transitions update peer status feed-forward.
  peers = [{id: '1'.repeat(64), name: 'iPhone', connected: false}];
  onPeersChanged?.();
  await flush();
  assert.deepEqual(runtime.getSnapshot().peers, peers);

  await runtime.dispose();
});

test('startup progress and incoming sync activity are reflected in snapshot and cleared cleanly', async () => {
  const openGate = deferred();
  let onSync;
  const stages = [];
  const runtime = new RuntimeController(backend({
    open: async onProgress => {
      onProgress?.('Opening secure storage…', 0.2);
      onProgress?.('Starting identity & sync services…', 0.6);
      await openGate.promise;
    },
    subscribeSyncActivity: listener => { onSync = listener; return () => { onSync = undefined; }; },
  }));
  runtime.subscribe(snapshot => {
    if (snapshot.startupStage) stages.push([snapshot.startupStage, snapshot.startupProgress]);
  });
  const starting = runtime.start();
  await flush();
  assert.deepEqual(stages, [
    ['Opening secure storage…', 0.2],
    ['Starting identity & sync services…', 0.6],
  ]);
  openGate.resolve();
  await starting;
  assert.equal(runtime.getSnapshot().status, 'ready');
  assert.equal(runtime.getSnapshot().startupStage, undefined);

  onSync?.(3);
  onSync?.(5);
  assert.deepEqual(runtime.getSnapshot().syncActivity, {active: true, receivedCount: 8});

  await runtime.dispose();
  assert.equal(onSync, undefined);
});

test('enablePairedPeerConnections demands routes for trusted paired peers while skipping owner, ignored, and disabled peers', async () => {
  const owner = '0'.repeat(64);
  const peerA = '1'.repeat(64);
  const peerIgnored = '2'.repeat(64);
  const peerDisabled = '3'.repeat(64);
  const peerFailing = '4'.repeat(64);
  const peerB = '5'.repeat(64);
  const enabled = [];
  const errors = [];

  const result = await enablePairedPeerConnections({
    isReady: () => true,
    getOwnerId: () => owner,
    listOtherPersonIds: async () => [owner, peerA, peerA, peerIgnored, peerDisabled, peerFailing, peerB],
    getTrustLevel: async id => (id === peerIgnored ? 'ignore' : 'trusted'),
    isConnectionEnabled: id => id !== peerDisabled,
    enableConnectionsToPerson: async id => {
      if (id === peerFailing) throw new Error('offline');
      enabled.push(id);
    },
    onError: (id, error) => errors.push([id, error.message]),
  });

  assert.deepEqual(enabled, [peerA, peerB]);
  assert.deepEqual(result, [peerA, peerB]);
  assert.deepEqual(errors, [[peerFailing, 'offline']]);
});

test('createPeerConnectionDemander waits for readiness and coalesces overlapping triggers', async () => {
  let ready = false;
  let listCalls = 0;
  const gate = deferred();
  const enabled = [];
  let peers = ['a'.repeat(64)];

  const demander = createPeerConnectionDemander({
    isReady: () => ready,
    getOwnerId: () => '0'.repeat(64),
    listOtherPersonIds: async () => {
      listCalls += 1;
      return [...peers];
    },
    enableConnectionsToPerson: async id => {
      enabled.push(id);
      if (enabled.length === 1) await gate.promise;
    },
  });

  // Before ConnectionsModel reaches Initialised, nothing is demanded.
  await demander.schedule();
  assert.equal(listCalls, 0);

  ready = true;
  const first = demander.schedule();
  await flush();
  peers = ['a'.repeat(64), 'b'.repeat(64)];
  // Multiple concurrent triggers coalesce into one follow-up pass.
  const second = demander.schedule();
  const third = demander.schedule();
  gate.resolve();
  await Promise.all([first, second, third]);

  assert.equal(listCalls, 2);
  assert.deepEqual(enabled, ['a'.repeat(64), 'a'.repeat(64), 'b'.repeat(64)]);
});

test('RuntimeController tracks metadata sync pulses (0) separately from received photo counts', async () => {
  let emitSync;
  const controller = new RuntimeController({
    open: async () => {},
    close: async () => {},
    projectPhotos: async () => [],
    subscribeChanges: () => () => {},
    subscribeSyncActivity: listener => {
      emitSync = listener;
      return () => {};
    },
    createPairingInvitation: async () => 'https://fotos.one/invite#{}',
  });
  await controller.start();

  emitSync(0);
  assert.deepEqual(controller.getSnapshot().syncActivity, {active: true, receivedCount: 0});

  emitSync(1);
  assert.deepEqual(controller.getSnapshot().syncActivity, {active: true, receivedCount: 1});

  emitSync(0);
  assert.deepEqual(controller.getSnapshot().syncActivity, {active: true, receivedCount: 1});

  await controller.dispose();
});

test('RuntimeController starts networking only after initial cached gallery projection completes', async () => {
  const order = [];
  const controller = new RuntimeController({
    open: async () => { order.push('open'); },
    startNetworking: () => { order.push('startNetworking'); },
    close: async () => {},
    projectPhotos: async () => {
      order.push('projectPhotos');
      return [{id: 'cached-1', name: 'Cached'}];
    },
    subscribeChanges: () => () => {},
    createPairingInvitation: async () => 'https://fotos.one/invite#{}',
  });
  await controller.start();

  assert.deepEqual(order, ['open', 'projectPhotos', 'startNetworking']);
  assert.equal(controller.getSnapshot().status, 'ready');
  assert.equal(controller.getSnapshot().photos.length, 1);
  await controller.dispose();
});

test('RuntimeController coalesces CHUM media bursts and flushes immediately on CHUM end', async () => {
  let emitChange;
  let emitChumEnd;
  let projectCalls = 0;
  const controller = new RuntimeController({
    open: async () => {},
    close: async () => {},
    projectPhotos: async () => {
      projectCalls += 1;
      return [{id: `p-${projectCalls}`, name: 'Photo', mediaUri: 'file:///hd.jpg'}];
    },
    subscribeChanges: listener => {
      emitChange = listener;
      return () => {};
    },
    subscribeChumEnd: listener => {
      emitChumEnd = listener;
      return () => {};
    },
    createPairingInvitation: async () => 'https://fotos.one/invite#{}',
  }, {mediaCoalesceMs: 200, authorizationCoalesceMs: 50});

  await controller.start();
  assert.equal(projectCalls, 1);

  // 15 rapid BLOB/variant arrivals during CHUM must not fire 15 projections.
  for (let i = 0; i < 15; i += 1) emitChange('media');
  await flush();
  assert.equal(projectCalls, 1);

  // CHUM session end flushes the coalesced media refresh immediately into 1 pass.
  emitChumEnd();
  await flush();
  assert.equal(projectCalls, 2);

  // Authorization arrival still clears displayed photos synchronously.
  emitChange('authorization');
  assert.deepEqual(controller.getSnapshot().photos, []);
  assert.equal(controller.getSnapshot().status, 'starting');

  await controller.dispose();
});

test('RuntimeController touchPhoto updates LRU stats without re-projecting cached HD photos', async () => {
  let projectCalls = 0;
  let touched = [];
  const controller = new RuntimeController({
    open: async () => {},
    close: async () => {},
    projectPhotos: async () => {
      projectCalls += 1;
      return [
        {id: 'hd', name: 'HD', thumbnailUri: 'file:///t.jpg', mediaUri: 'file:///hd.jpg'},
        {id: 'overflow', name: 'Overflow', thumbnailUri: 'file:///t2.jpg'},
      ];
    },
    touchPhoto: async id => { touched.push(id); },
    getCacheStats: () => ({files: 2, bytes: 2048, budgetBytes: 100000}),
    subscribeChanges: () => () => {},
    createPairingInvitation: async () => 'https://fotos.one/invite#{}',
  });

  await controller.start();
  assert.equal(projectCalls, 1);

  // Opening an already-cached HD photo must NOT trigger projectPhotos().
  await controller.touchPhoto('hd');
  assert.deepEqual(touched, ['hd']);
  assert.equal(projectCalls, 1);

  // Opening a thumbnail-only overflow photo DOES trigger projection for HD promotion.
  await controller.touchPhoto('overflow');
  assert.deepEqual(touched, ['hd', 'overflow']);
  assert.equal(projectCalls, 2);

  await controller.dispose();
});

test('video lease opens for poster-only videos and closes on unmount', async () => {
  const video = {id: 'clip', name: 'Clip', thumbnailUri: 'file:///poster.jpg', mimeType: 'video/mp4', contentHash: 'c'.repeat(64)};
  const closed = [];
  const opened = [];
  const port = backend({
    projectPhotos: async () => [video],
    openVideoLease: async contentHash => {
      opened.push(contentHash);
      return {leaseId: 'lease-1', url: 'http://127.0.0.1:9/?lease=x'};
    },
    closeVideoLease: leaseId => { closed.push(leaseId); },
    hasVideoLease: leaseId => leaseId === 'lease-1',
  });
  const runtime = new RuntimeController(port);
  await runtime.start();
  assert.equal(runtime.getSnapshot().photos.length, 1);
  await runtime.openVideoStream('clip');
  assert.deepEqual(opened, ['c'.repeat(64)]);
  const patched = runtime.getSnapshot().photos[0];
  assert.equal(patched.streamUrl, 'http://127.0.0.1:9/?lease=x');
  assert.equal(patched.streamLeaseId, 'lease-1');
  runtime.closeVideoStream('clip');
  assert.deepEqual(closed, ['lease-1']);
  assert.equal(runtime.getSnapshot().photos[0].streamUrl, undefined);
  await runtime.dispose();
});

test('unleasable videos keep their poster with a retry hint', async () => {
  const video = {id: 'clip', name: 'Clip', thumbnailUri: 'file:///poster.jpg', mimeType: 'video/mp4', contentHash: 'c'.repeat(64)};
  const port = backend({
    projectPhotos: async () => [video],
    openVideoLease: async () => undefined,
  });
  const runtime = new RuntimeController(port);
  await runtime.start();
  await runtime.openVideoStream('clip');
  assert.equal(runtime.getSnapshot().photos[0].streamFailed, true);
  assert.equal(runtime.getSnapshot().photos[0].streamUrl, undefined);
  await runtime.dispose();
});

test('sender revoke drops the viewer stream without clearing the gallery', async () => {
  const video = {id: 'clip', name: 'Clip', mediaUri: 'file:///clip.mp4', mimeType: 'video/mp4', contentHash: 'c'.repeat(64),
    streamUrl: 'http://127.0.0.1:9/?lease=x', streamLeaseId: 'lease-1'};
  const closed = [];
  const port = backend({
    projectPhotos: async () => [video],
    closeVideoLease: leaseId => { closed.push(leaseId); },
  });
  const runtime = new RuntimeController(port);
  await runtime.start();
  assert.equal(runtime.getSnapshot().photos[0].streamUrl, 'http://127.0.0.1:9/?lease=x');
  port.onLeaseRevoked?.(['lease-1']);
  await flush();
  assert.equal(runtime.getSnapshot().photos.length, 1);
  assert.equal(runtime.getSnapshot().photos[0].streamUrl, undefined);
  assert.deepEqual(closed, []);
  await runtime.dispose();
});

test('re-projection keeps live leases and closes vanished ones', async () => {
  let gallery = [
    {id: 'keep', name: 'Keep', mimeType: 'video/mp4', contentHash: 'k'.repeat(64)},
    {id: 'gone', name: 'Gone', mimeType: 'video/mp4', contentHash: 'g'.repeat(64)},
  ];
  const live = new Set();
  const closed = [];
  const port = backend({
    projectPhotos: async () => gallery,
    openVideoLease: async contentHash => {
      const leaseId = `lease-${contentHash.slice(0, 1)}`;
      live.add(leaseId);
      return {leaseId, url: `http://x/?lease=${leaseId}`};
    },
    closeVideoLease: leaseId => {
      closed.push(leaseId);
      live.delete(leaseId);
    },
    hasVideoLease: leaseId => live.has(leaseId),
  });
  const runtime = new RuntimeController(port);
  await runtime.start();
  await runtime.openVideoStream('keep');
  await runtime.openVideoStream('gone');
  assert.equal(runtime.getSnapshot().photos.find(photo => photo.id === 'keep')?.streamLeaseId, 'lease-k');
  gallery = [{id: 'keep', name: 'Keep', mimeType: 'video/mp4', contentHash: 'k'.repeat(64)}];
  port.arrival('media');
  await flush();
  await flush();
  const photos = runtime.getSnapshot().photos;
  assert.equal(photos.find(photo => photo.id === 'keep')?.streamLeaseId, 'lease-k');
  assert.equal(photos.find(photo => photo.id === 'gone'), undefined);
  assert.deepEqual(closed, ['lease-g']);
  await runtime.dispose();
});

test('re-projection closes the last leased video even when no leases survive', async () => {
  let gallery = [
    {id: 'only', name: 'Only Video', mimeType: 'video/mp4', contentHash: 'o'.repeat(64)},
  ];
  const live = new Set();
  const closed = [];
  const port = backend({
    projectPhotos: async () => gallery,
    openVideoLease: async () => {
      live.add('lease-only');
      return {leaseId: 'lease-only', url: 'http://x/?lease=only'};
    },
    closeVideoLease: leaseId => {
      closed.push(leaseId);
      live.delete(leaseId);
    },
    hasVideoLease: leaseId => live.has(leaseId),
  });
  const runtime = new RuntimeController(port);
  await runtime.start();
  await runtime.openVideoStream('only');
  assert.equal(runtime.getSnapshot().photos[0]?.streamLeaseId, 'lease-only');

  gallery = [{id: 'still', name: 'Still Photo', mimeType: 'image/jpeg', contentHash: 's'.repeat(64)}];
  port.arrival('media');
  await flush();
  await flush();

  assert.deepEqual(closed, ['lease-only']);
  assert.equal(live.size, 0);
  await runtime.dispose();
});

test('indexProjectedVideosByPeer maps active verified videos only to the sharing issuer', () => {
  const videoA = {$type$: 'FotosEntry', contentHash: '1'.repeat(64), streamId: 'a', mime: 'video/mp4', size: 10};
  const videoB = {$type$: 'FotosEntry', contentHash: '2'.repeat(64), streamId: 'b', mime: 'video/quicktime', size: 20};
  const photoA = {$type$: 'FotosEntry', contentHash: '3'.repeat(64), streamId: 'p', mime: 'image/jpeg', size: 5};
  const byPeer = indexProjectedVideosByPeer([
    {issuer: 'peer-a', status: 'active', verified: true, entries: [videoA, photoA]},
    {issuer: 'peer-b', status: 'active', verified: true, entries: [videoB]},
    {issuer: 'peer-a', status: 'revoked', verified: true, entries: [videoB]},
    {issuer: 'peer-c', status: 'active', verified: false, entries: [videoB]},
  ]);
  assert.equal(byPeer.get('peer-a')?.has(videoA.contentHash), true);
  assert.equal(byPeer.get('peer-a')?.has(videoB.contentHash), false);
  assert.equal(byPeer.get('peer-a')?.has(photoA.contentHash), false);
  assert.equal(byPeer.get('peer-b')?.has(videoB.contentHash), true);
  assert.equal(byPeer.get('peer-b')?.has(videoA.contentHash), false);
  assert.equal(byPeer.has('peer-c'), false);
});

test('projectVerifiedGalleries projects separate galleries per verified scope, tracks multi-collection membership, and resolves titles', async () => {
  const peerAlice = 'a'.repeat(64);
  const peerBob = 'b'.repeat(64);
  const h1 = '1'.repeat(64);
  const h2 = '2'.repeat(64);
  const h3 = '3'.repeat(64);
  const t1 = '4'.repeat(64);
  const t2 = '5'.repeat(64);
  const t3 = '6'.repeat(64);
  const sharedEntry = {$type$: 'FotosEntry', contentHash: h1, streamId: 's1', mime: 'image/jpeg', size: 10, capturedAt: '2026-07-20T12:00:00Z', thumb: t1, variants: new Set()};
  const aliceOnly = {$type$: 'FotosEntry', contentHash: h2, streamId: 's2', mime: 'image/jpeg', size: 10, capturedAt: '2026-07-10T12:00:00Z', thumb: t2, folderPath: 'Photo Library/Alps', variants: new Set()};
  const bobEntry = {$type$: 'FotosEntry', contentHash: h3, streamId: 's3', mime: 'image/jpeg', size: 10, capturedAt: '2026-08-05T12:00:00Z', thumb: t3, variants: new Set()};

  const scopes = [
    {
      certificateIdHash: 'cert-alice-summer',
      issuer: peerAlice,
      scope: {kind: 'collection', id: `fotos-gallery-collection:v1:${peerAlice}:550e8400-e29b-41d4-a716-446655440000`},
      scopeName: 'Summer 2026',
      status: 'active',
      verified: true,
      entries: [sharedEntry, aliceOnly],
    },
    {
      certificateIdHash: 'cert-alice-alps',
      issuer: peerAlice,
      scope: {kind: 'collection', id: `fotos-gallery-collection:v1:${peerAlice}:660e8400-e29b-41d4-a716-446655440000`},
      status: 'active',
      verified: true,
      // Legacy scope without scopeName falls back to common folderPath leaf.
      entries: [aliceOnly],
    },
    {
      certificateIdHash: 'cert-bob-main',
      issuer: peerBob,
      scope: {kind: 'gallery', id: 'main'},
      scopeName: 'Bob Family Archive',
      status: 'active',
      verified: true,
      entries: [sharedEntry, bobEntry],
    },
    {
      certificateIdHash: 'cert-revoked',
      issuer: peerBob,
      scope: {kind: 'collection', id: 'revoked-trip'},
      scopeName: 'Revoked Trip',
      status: 'revoked',
      verified: true,
      entries: [bobEntry],
    },
  ];

  const {photos, collections} = await projectVerifiedGalleries(scopes, {
    entryId: async entry => entry.contentHash,
    getVariant: async () => { throw Object.assign(new Error('missing'), {name: 'FileNotFoundError'}); },
    mediaUri: async (blob, mime) => `file:///cache/${blobCacheName(blob, mime)}`,
  }, undefined, {
    peerNames: new Map([[peerAlice, 'Alice'], [peerBob, 'Bob']]),
  });

  assert.equal(photos.length, 3);
  assert.equal(collections.length, 3);
  assert.deepEqual(collections.map(c => ({id: c.id, name: c.name, count: c.count, issuerName: c.issuerName, hasCover: Boolean(c.coverUri)})), [
    {id: 'shared:cert-bob-main', name: 'Bob Family Archive', count: 2, issuerName: 'Bob', hasCover: true},
    {id: 'shared:cert-alice-summer', name: 'Summer 2026', count: 2, issuerName: 'Alice', hasCover: true},
    {id: 'shared:cert-alice-alps', name: 'Alps', count: 1, issuerName: 'Alice', hasCover: true},
  ]);

  // Shared entry belongs to BOTH Alice's Summer 2026 and Bob's archive without duplicating the photo.
  const photo1 = photos.find(p => p.id === h1);
  assert.deepEqual(photo1.collectionIds, ['shared:cert-alice-summer', 'shared:cert-bob-main']);
  const photo2 = photos.find(p => p.id === h2);
  assert.deepEqual(photo2.collectionIds, ['shared:cert-alice-summer', 'shared:cert-alice-alps']);
});

test('deriveSharedGalleryTitle handles explicit scopeName, readable scopeId, folder fallback, and defaults', () => {
  const opaque = 'fotos-gallery-collection:v1:' + 'a'.repeat(64) + ':550e8400-e29b-41d4-a716-446655440000';
  assert.equal(deriveSharedGalleryTitle({scope: {kind: 'collection', id: opaque}, scopeName: 'Japan Trip'}, []), 'Japan Trip');
  assert.equal(deriveSharedGalleryTitle({scope: {kind: 'collection', id: 'Family Favorites'}}, []), 'Family Favorites');
  assert.equal(deriveSharedGalleryTitle({scope: {kind: 'gallery', id: 'main'}}, []), 'Shared Library');
  assert.equal(deriveSharedGalleryTitle({scope: {kind: 'person', id: 'a'.repeat(64)}}, []), 'Shared People');
  assert.equal(deriveSharedGalleryTitle({scope: {kind: 'collection', id: opaque}}, [
    {contentHash: '1', folderPath: 'Trips/Italy'},
    {contentHash: '2', folderPath: 'Trips/Italy'},
  ]), 'Italy');
  assert.equal(deriveSharedGalleryTitle({scope: {kind: 'collection', id: opaque}}, [
    {contentHash: '1', folderPath: 'Photo Library'},
  ]), 'Shared Collection');
});

test('RuntimeController projects multi-gallery collections, enriches peer names, and retires shared galleries on authorization', async () => {
  let onPeersChanged;
  let peers = [];
  const issuerA = 'a'.repeat(64);
  const sharedPhotos = [
    {id: 's1', name: 'Beach', thumbnailUri: 'file:///s1.jpg', collectionId: 'shared:c1', collectionIds: ['shared:c1'], source: 'shared'},
    {id: 's2', name: 'Ski', thumbnailUri: 'file:///s2.jpg', collectionId: 'shared:c2', collectionIds: ['shared:c2'], source: 'shared'},
  ];
  const sharedCols = [
    {id: 'shared:c1', name: 'Summer', source: 'shared', count: 1, coverUri: 'file:///s1.jpg', issuerId: issuerA},
    {id: 'shared:c2', name: 'Winter', source: 'shared', count: 1, coverUri: 'file:///s2.jpg', issuerId: issuerA},
  ];
  const usbResult = {
    volumes: [{id: 'USB1', label: 'SanDisk', writable: true, totalBytes: 64e9, freeBytes: 32e9}],
    collections: [{id: 'usb:USB1:Alps', name: 'Alps', source: 'usb', count: 1, coverUri: 'file:///usb-alps.jpg', volumeLabel: 'SanDisk'}],
    photos: [{id: 'usb:USB1:Alps/peak.jpg', name: 'peak.jpg', thumbnailUri: 'file:///usb-alps.jpg', mediaUri: 'file:///peak.jpg', collectionId: 'usb:USB1:Alps', collectionIds: ['usb:USB1:Alps'], source: 'usb'}],
  };

  let pendingNext = deferred();
  let calls = 0;
  const port = backend({
    projectGalleries: async () => ++calls === 1 ? {photos: sharedPhotos, collections: sharedCols} : pendingNext.promise,
    projectUsbGalleries: async () => usbResult,
    projectPeers: async () => peers,
    subscribePeers: listener => { onPeersChanged = listener; return () => { onPeersChanged = undefined; }; },
  });

  const controller = new RuntimeController(port);
  await controller.start();
  assert.equal(controller.getSnapshot().photos.length, 3);
  assert.deepEqual(controller.getSnapshot().collections.map(c => c.id), ['shared:c1', 'shared:c2', 'usb:USB1:Alps']);

  // Peer profile arrival enriches issuerName on shared galleries without re-projecting media.
  peers = [{id: issuerA, name: 'Elena', connected: true}];
  onPeersChanged?.();
  await flush();
  assert.equal(controller.getSnapshot().collections[0].issuerName, 'Elena');
  assert.equal(controller.getSnapshot().collections[1].issuerName, 'Elena');
  assert.equal(calls, 1);

  // Authorization arrival synchronously drops shared galleries & photos while keeping USB gallery alive.
  port.arrival('authorization');
  assert.deepEqual(controller.getSnapshot().collections.map(c => c.id), ['usb:USB1:Alps']);
  assert.deepEqual(controller.getSnapshot().photos.map(p => p.id), ['usb:USB1:Alps/peak.jpg']);

  pendingNext.resolve({photos: [], collections: []});
  await flush();
  assert.equal(controller.getSnapshot().status, 'ready');
  assert.deepEqual(controller.getSnapshot().collections.map(c => c.id), ['usb:USB1:Alps']);
  await controller.dispose();
});

test('projectVerifiedGalleries excludes paused scopes when isScopeDemanded returns false', async () => {
  const peerAlice = 'a'.repeat(64);
  const h1 = '1'.repeat(64);
  const h2 = '2'.repeat(64);
  const t1 = '4'.repeat(64);
  const t2 = '5'.repeat(64);
  const entryA = {$type$: 'FotosEntry', contentHash: h1, streamId: 's1', mime: 'image/jpeg', size: 10, thumb: t1, variants: new Set()};
  const entryB = {$type$: 'FotosEntry', contentHash: h2, streamId: 's2', mime: 'image/jpeg', size: 10, thumb: t2, variants: new Set()};

  const scopes = [
    {
      certificateIdHash: 'cert-active',
      issuer: peerAlice,
      scope: {kind: 'collection', id: 'col-active'},
      scopeName: 'Active Trip',
      status: 'active',
      verified: true,
      entries: [entryA],
    },
    {
      certificateIdHash: 'cert-paused',
      issuer: peerAlice,
      scope: {kind: 'collection', id: 'col-paused'},
      scopeName: 'Paused Trip',
      status: 'active',
      verified: true,
      entries: [entryB],
    },
  ];

  const {photos, collections} = await projectVerifiedGalleries(scopes, {
    entryId: async entry => entry.contentHash,
    getVariant: async () => { throw Object.assign(new Error('missing'), {name: 'FileNotFoundError'}); },
    mediaUri: async (blob, mime) => `file:///cache/${blobCacheName(blob, mime)}`,
  }, undefined, {
    isScopeDemanded: (_issuer, scope) => scope.id !== 'col-paused',
  });

  assert.deepEqual(photos.map(p => p.id), [h1]);
  assert.deepEqual(collections.map(c => c.name), ['Active Trip']);
});

test('RuntimeController hydrates cached boot snapshot while opening, settles on live projection, and delegates demand updates', async () => {
  const opening = deferred();
  const cleared = [];
  const toggled = [];
  const policies = [];
  const syncItem = {
    scopeKind: 'collection',
    scopeId: 'col-1',
    title: 'Summer',
    itemCount: 3,
    authorized: true,
    demanded: true,
    status: 'syncing',
    galleryId: 'shared:cert-1',
  };
  let peerSyncState = [{
    peerId: 'peer-gecko',
    peerName: 'gecko',
    connected: true,
    mode: 'all',
    hasSupplyCatalog: true,
    items: [syncItem],
  }];

  const port = backend({
    loadBootSnapshot: async () => ({
      version: 1,
      savedAt: 1700000000000,
      photos: [{id: 'cached-1', name: 'Cached.jpg', source: 'shared', thumbnailUri: 'file:///cached-1.jpg', collectionId: 'shared:cert-1', collectionIds: ['shared:cert-1']}],
      collections: [{id: 'shared:cert-1', name: 'Summer', source: 'shared', count: 1, coverUri: 'file:///cached-1.jpg'}],
      peers: [{id: 'peer-gecko', name: 'gecko', connected: false}],
      peerSync: [{peerId: 'peer-gecko', peerName: 'gecko', connected: false, mode: 'all', hasSupplyCatalog: true, items: []}],
    }),
    clearBootSnapshot: async () => { cleared.push(true); },
    open: () => opening.promise,
    projectPeers: async () => [{id: 'peer-gecko', name: 'gecko', connected: true}],
    projectGalleries: async () => ({
      photos: [{id: 'live-1', name: 'Live.jpg', source: 'shared', thumbnailUri: 'file:///live-1.jpg', collectionId: 'shared:cert-1', collectionIds: ['shared:cert-1']}],
      collections: [{id: 'shared:cert-1', name: 'Summer', source: 'shared', count: 1, coverUri: 'file:///live-1.jpg'}],
      peerSync: peerSyncState,
    }),
    toggleCollectionDemand: async (peerId, item) => {
      toggled.push({peerId, scopeId: item.scopeId, nextDemanded: !item.demanded});
      peerSyncState = [{
        ...peerSyncState[0],
        mode: 'selected',
        items: [{...item, demanded: !item.demanded, status: !item.demanded ? 'syncing' : 'paused'}],
      }];
    },
    setPeerDemandPolicy: async (peerId, action) => {
      policies.push({peerId, action});
      peerSyncState = [{...peerSyncState[0], mode: action === 'sync-all' ? 'all' : 'none'}];
    },
  });

  const controller = new RuntimeController(port);
  const startPromise = controller.start();
  await flush();
  await flush();

  // While open() is still pending, cached photos & collections are visible with status='starting' + booting=true.
  assert.equal(controller.getSnapshot().status, 'starting');
  assert.equal(controller.getSnapshot().booting, true);
  assert.deepEqual(controller.getSnapshot().photos.map(p => p.id), ['cached-1']);
  assert.equal(controller.getSnapshot().peers[0].connected, false);

  opening.resolve();
  await startPromise;

  assert.equal(controller.getSnapshot().status, 'ready');
  assert.equal(controller.getSnapshot().booting, false);
  assert.deepEqual(controller.getSnapshot().photos.map(p => p.id), ['live-1']);
  assert.equal(controller.getSnapshot().peerSync[0].items[0].status, 'syncing');

  // Demand toggle & policy delegate to backend and refresh snapshot.
  await controller.toggleCollectionDemand('peer-gecko', syncItem);
  assert.deepEqual(toggled, [{peerId: 'peer-gecko', scopeId: 'col-1', nextDemanded: false}]);
  assert.equal(controller.getSnapshot().peerSync[0].items[0].status, 'paused');

  await controller.setPeerDemandPolicy('peer-gecko', 'pause-all');
  assert.deepEqual(policies, [{peerId: 'peer-gecko', action: 'pause-all'}]);
  assert.equal(controller.getSnapshot().peerSync[0].mode, 'none');

  // Authorization arrival clears boot snapshot synchronously.
  port.arrival('authorization');
  assert.equal(cleared.length, 1);

  await controller.dispose();
});

test('concurrent media arrivals during projection do not starve status ready after authorization reset, while newer authorization stays fail-closed', async () => {
  const pass2 = deferred();
  const pass3 = deferred();
  let calls = 0;
  const initialPhoto = {id: 'photo-1', name: 'Initial', mediaUri: 'file:///cache/1.jpg'};
  const refreshedPhoto = {id: 'photo-2', name: 'Refreshed', mediaUri: 'file:///cache/2.jpg'};
  const latestPhoto = {id: 'photo-3', name: 'Latest', mediaUri: 'file:///cache/3.jpg'};
  const port = backend({
    projectPhotos: async () => {
      calls += 1;
      if (calls === 1) return [initialPhoto];
      if (calls === 2) return pass2.promise;
      return pass3.promise;
    },
  });
  const controller = new RuntimeController(port);
  await controller.start();
  assert.equal(controller.getSnapshot().status, 'ready');

  // Authorization retires displayed photos with explicit verification progress.
  port.arrival('authorization');
  assert.equal(controller.getSnapshot().status, 'starting');
  assert.equal(controller.getSnapshot().startupStage, 'Verifying shared library…');

  // A media arrival mid-projection dirties another pass, but pass 2 is still authorization-current
  // and must publish `ready` instead of staying stuck on "Opening your library".
  port.arrival('media');
  pass2.resolve([refreshedPhoto]);
  await flush();
  assert.equal(controller.getSnapshot().status, 'ready');
  assert.deepEqual(controller.getSnapshot().photos.map(p => p.id), ['photo-2']);

  // Meanwhile pass 3 is running for the dirty media batch; a newer authorization event
  // invalidates pass 3 so stale pre-revocation photos are never published (fail-closed).
  port.arrival('authorization');
  assert.equal(controller.getSnapshot().status, 'starting');
  pass3.resolve([latestPhoto]);
  await flush();
  assert.equal(controller.getSnapshot().status, 'ready');

  await controller.dispose();
});
