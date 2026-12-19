import assert from 'node:assert/strict';
import test from 'node:test';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';

const compiled = await build({
  stdin: {
    contents: "export * from './bootCache';",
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
  FIRE_TV_BOOT_SNAPSHOT_FILE,
  FIRE_TV_SIGNATURE_CACHE_FILE,
  FIRE_TV_SCHEMA_STAMP_FILE,
  loadFireTvBootSnapshot,
  saveFireTvBootSnapshot,
  clearFireTvBootSnapshot,
  PersistedSignatureProofCache,
  computeSchemaDefinitionDigest,
  isSchemaStampCurrent,
  saveSchemaStamp,
} = await import(`data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0].text).toString('base64')}`);

function createMemoryBootStorage(existingUris = new Set()) {
  const files = new Map();
  return {
    files,
    readText: async name => files.get(name),
    writeText: async (name, content) => { files.set(name, content); },
    deleteFile: async name => { files.delete(name); },
    fileExistsUri: uri => existingUris.has(uri),
  };
}

test('boot snapshot persists shared photos, strips transient fields/USB, verifies disk files, and resets peer connected flags', async () => {
  const existingUris = new Set([
    'file:///cache/p1-thumb.jpg',
    'file:///cache/p1-hd.jpg',
    'file:///cache/p2-thumb.jpg',
  ]);
  const storage = createMemoryBootStorage(existingUris);

  await saveFireTvBootSnapshot(storage, {
    photos: [
      {
        id: 'p1',
        name: 'Beach.jpg',
        source: 'shared',
        collectionId: 'shared:c1',
        collectionIds: ['shared:c1'],
        thumbnailUri: 'file:///cache/p1-thumb.jpg',
        mediaUri: 'file:///cache/p1-hd.jpg',
        streamUrl: 'http://127.0.0.1:1234/live',
        streamLeaseId: 'lease-1',
        streamFailed: true,
      },
      {
        id: 'p2',
        name: 'MissingHd.jpg',
        source: 'shared',
        collectionId: 'shared:c1',
        collectionIds: ['shared:c1'],
        thumbnailUri: 'file:///cache/p2-thumb.jpg',
        mediaUri: 'file:///cache/gone-hd.jpg',
      },
      {
        id: 'p3',
        name: 'GoneEntirely.jpg',
        source: 'shared',
        collectionId: 'shared:c2',
        collectionIds: ['shared:c2'],
        thumbnailUri: 'file:///cache/gone.jpg',
      },
      {
        id: 'usb1',
        name: 'UsbPhoto.jpg',
        source: 'usb',
        collectionId: 'usb:1:Trip',
        collectionIds: ['usb:1:Trip'],
        thumbnailUri: 'file:///cache/p1-thumb.jpg',
      },
    ],
    collections: [
      {id: 'shared:c1', name: 'Summer', source: 'shared', count: 2, coverUri: 'file:///cache/p1-thumb.jpg'},
      {id: 'shared:c2', name: 'GoneGallery', source: 'shared', count: 1, coverUri: 'file:///cache/gone.jpg'},
      {id: 'usb:1:Trip', name: 'Trip', source: 'usb', count: 1},
    ],
    peers: [{id: 'peer-1', name: 'gecko', connected: true}],
    peerSync: [{
      peerId: 'peer-1',
      peerName: 'gecko',
      connected: true,
      mode: 'all',
      hasSupplyCatalog: true,
      items: [],
    }],
    cacheStats: {files: 2, bytes: 1024, budgetBytes: 512 * 1024 * 1024},
  }, 1700000000000);

  assert.equal(storage.files.has(FIRE_TV_BOOT_SNAPSHOT_FILE), true);

  const loaded = await loadFireTvBootSnapshot(storage);
  assert.ok(loaded);
  assert.equal(loaded.savedAt, 1700000000000);
  // USB photo & missing-disk p3 are dropped; p2 keeps thumb but drops missing mediaUri.
  assert.deepEqual(loaded.photos.map(p => p.id), ['p1', 'p2']);
  assert.equal(loaded.photos[0].streamUrl, undefined);
  assert.equal(loaded.photos[0].streamLeaseId, undefined);
  assert.equal(loaded.photos[0].streamFailed, undefined);
  assert.equal(loaded.photos[1].thumbnailUri, 'file:///cache/p2-thumb.jpg');
  assert.equal(loaded.photos[1].mediaUri, undefined);
  // Only shared:c1 still has surviving photos.
  assert.deepEqual(loaded.collections.map(c => c.id), ['shared:c1']);
  // Peer connected flags reset to false until live CHUM connects.
  assert.equal(loaded.peers[0].connected, false);
  assert.equal(loaded.peerSync[0].connected, false);
  assert.deepEqual(loaded.cacheStats, {files: 2, bytes: 1024, budgetBytes: 512 * 1024 * 1024});

  // Clearing removes the persisted snapshot.
  await clearFireTvBootSnapshot(storage);
  assert.equal(storage.files.has(FIRE_TV_BOOT_SNAPSHOT_FILE), false);
  assert.equal(await loadFireTvBootSnapshot(storage), null);
});

test('saving an empty shared photo list deletes any stale boot snapshot', async () => {
  const storage = createMemoryBootStorage(new Set(['file:///cache/a.jpg']));
  await saveFireTvBootSnapshot(storage, {
    photos: [{id: 'a', name: 'A.jpg', source: 'shared', thumbnailUri: 'file:///cache/a.jpg'}],
    collections: [],
    peers: [],
    peerSync: [],
  });
  assert.equal(storage.files.has(FIRE_TV_BOOT_SNAPSHOT_FILE), true);

  await saveFireTvBootSnapshot(storage, {
    photos: [{id: 'u', name: 'U.jpg', source: 'usb', thumbnailUri: 'file:///cache/a.jpg'}],
    collections: [],
    peers: [],
    peerSync: [],
  });
  assert.equal(storage.files.has(FIRE_TV_BOOT_SNAPSHOT_FILE), false);
});

test('PersistedSignatureProofCache matches exact (signatureHash, issuer, data) binding and wipes on clear', async () => {
  const storage = createMemoryBootStorage();
  const writer = new PersistedSignatureProofCache();
  writer.recordVerified('sig-1', 'issuer-a', 'cert-data-1', 12345);
  await writer.flush(storage);
  assert.equal(storage.files.has(FIRE_TV_SIGNATURE_CACHE_FILE), true);

  const reader = new PersistedSignatureProofCache();
  await reader.load(storage);
  assert.equal(reader.hasVerified('sig-1', 'issuer-a', 'cert-data-1'), true);
  assert.equal(reader.hasVerified('sig-1', 'issuer-b', 'cert-data-1'), false);
  assert.equal(reader.hasVerified('sig-1', 'issuer-a', 'cert-data-2'), false);
  assert.equal(reader.hasVerified('sig-2', 'issuer-a', 'cert-data-1'), false);

  await reader.clear(storage);
  assert.equal(reader.hasVerified('sig-1', 'issuer-a', 'cert-data-1'), false);
  assert.equal(storage.files.has(FIRE_TV_SIGNATURE_CACHE_FILE), false);
});

test('schema stamp matches unchanged instanceHash + schemaDigest and invalidates when either changes', async () => {
  const storage = createMemoryBootStorage();
  const schemaA = {
    recipes: [{$type$: 'Recipe', name: 'FotosEntry', rule: []}],
    reverseMaps: new Map([['FotosEntry', new Set(['contentHash', 'streamId'])]]),
    reverseMapsForIdObjects: new Map([['FotosShareIndex', new Set(['owner'])]]),
  };
  const schemaAReordered = {
    recipes: [{$type$: 'Recipe', name: 'FotosEntry', rule: []}],
    reverseMaps: new Map([['FotosEntry', new Set(['streamId', 'contentHash'])]]),
    reverseMapsForIdObjects: new Map([['FotosShareIndex', new Set(['owner'])]]),
  };
  const schemaB = {
    recipes: [{$type$: 'Recipe', name: 'FotosEntry', rule: []}, {$type$: 'Recipe', name: 'RuntimeDemand', rule: []}],
    reverseMaps: new Map([['FotosEntry', new Set(['contentHash', 'streamId'])]]),
    reverseMapsForIdObjects: new Map([['FotosShareIndex', new Set(['owner'])]]),
  };

  const digestA = computeSchemaDefinitionDigest(schemaA);
  const digestAReordered = computeSchemaDefinitionDigest(schemaAReordered);
  const digestB = computeSchemaDefinitionDigest(schemaB);
  assert.equal(digestA, digestAReordered);
  assert.notEqual(digestA, digestB);

  assert.equal(await isSchemaStampCurrent(storage, 'inst-1', digestA), false);
  await saveSchemaStamp(storage, 'inst-1', digestA);
  assert.equal(storage.files.has(FIRE_TV_SCHEMA_STAMP_FILE), true);

  assert.equal(await isSchemaStampCurrent(storage, 'inst-1', digestA), true);
  assert.equal(await isSchemaStampCurrent(storage, 'inst-2', digestA), false);
  assert.equal(await isSchemaStampCurrent(storage, 'inst-1', digestB), false);
});
