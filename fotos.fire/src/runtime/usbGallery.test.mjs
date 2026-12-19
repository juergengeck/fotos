import assert from 'node:assert/strict';
import test from 'node:test';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';

const packageRoot = fileURLToPath(new URL('../../', import.meta.url));
const compiled = await build({
  entryPoints: [fileURLToPath(new URL('./usbGallery.ts', import.meta.url))],
  bundle: true,
  write: false,
  format: 'cjs',
  platform: 'node',
  logLevel: 'silent',
  plugins: [{
    name: 'fotos-core-ingest',
    setup(b) {
      b.onResolve({filter: /^@refinio\/fotos\.core\/ingest$/}, () => ({
        path: fileURLToPath(new URL('../../../fotos.core/src/ingest/index.ts', import.meta.url)),
      }));
    },
  }],
});

const mod = {exports: {}};
new Function('module', 'exports', 'require', compiled.outputFiles[0].text)(mod, mod.exports, () => ({}));
const {discoverUsbGalleries} = mod.exports;

// Also load renderIndexHtml directly for fixture setup.
const ingestCompiled = await build({
  entryPoints: [fileURLToPath(new URL('../../../fotos.core/src/ingest/index.ts', import.meta.url))],
  bundle: true,
  write: false,
  format: 'cjs',
  platform: 'node',
  logLevel: 'silent',
});
const ingestMod = {exports: {}};
new Function('module', 'exports', 'require', ingestCompiled.outputFiles[0].text)(ingestMod, ingestMod.exports, () => ({}));
const {renderIndexHtml, parseFolderIndex} = ingestMod.exports;

function createMemUsbFs(initialFiles, volumes) {
  const files = new Map(Object.entries(initialFiles));
  const writes = [];
  const generatedThumbs = [];

  function norm(p) {
    return p.replace(/\/+$/, '');
  }

  return {
    files,
    writes,
    generatedThumbs,
    async listStorageVolumes() {
      return volumes;
    },
    async listDirectory(dirPath) {
      const base = norm(dirPath);
      const prefix = `${base}/`;
      const children = new Map();
      for (const [fullPath, entry] of files.entries()) {
        if (!fullPath.startsWith(prefix)) continue;
        const rest = fullPath.slice(prefix.length);
        const slash = rest.indexOf('/');
        if (slash === -1) {
          children.set(rest, {
            name: rest,
            path: fullPath,
            isDirectory: entry.isDirectory === true,
            size: entry.size ?? (typeof entry.text === 'string' ? entry.text.length : 1024),
            mtime: entry.mtime ?? 1700000000000,
          });
        } else {
          const dirName = rest.slice(0, slash);
          if (!children.has(dirName)) {
            children.set(dirName, {
              name: dirName,
              path: `${base}/${dirName}`,
              isDirectory: true,
              size: 0,
              mtime: 1700000000000,
            });
          }
        }
      }
      return [...children.values()];
    },
    async readTextFile(filePath) {
      const entry = files.get(norm(filePath));
      return typeof entry?.text === 'string' ? entry.text : null;
    },
    async writeTextFile(filePath, content) {
      const p = norm(filePath);
      writes.push(p);
      files.set(p, {text: content, size: content.length, mtime: Date.now()});
      return true;
    },
    async generateThumbnail(sourcePath, targetPath, maxEdge) {
      const t = norm(targetPath);
      generatedThumbs.push({sourcePath, targetPath: t, maxEdge});
      files.set(t, {size: 12345, mtime: Date.now()});
      return {ok: true, width: 512, height: 384, bytes: 12345};
    },
  };
}

test('pre-ingested one/ folder loads thumbnails and collections with zero writes or media decodes', async () => {
  const indexHtml = renderIndexHtml(
    'Summer 2026',
    [
      {
        name: 'beach.jpg',
        size: 4_500_000,
        mtime: Date.parse('2026-07-15T12:00:00Z'),
        mime: 'image/jpeg',
        contentHash: 'a'.repeat(64),
        path: 'Summer 2026/beach.jpg',
        data: {
          'content-hash': 'a'.repeat(64),
          'stream-id': '12345678abcd',
          'exif-date': '2026-07-15T12:00:00Z',
          thumb: 'thumbs/12345678.jpg',
        },
      },
    ],
    [],
    Date.parse('2026-07-16T00:00:00Z'),
  );

  const fs = createMemUsbFs(
    {
      '/storage/USB1/Summer 2026/beach.jpg': {size: 4_500_000, mtime: Date.parse('2026-07-15T12:00:00Z')},
      '/storage/USB1/Summer 2026/one/index.html': {text: indexHtml},
      '/storage/USB1/Summer 2026/one/thumbs/12345678.jpg': {size: 24000},
      '/storage/USB1/Android/data/ignored.jpg': {size: 1000},
    },
    [{
      id: 'USB1',
      label: 'Family USB',
      uuid: 'USB1',
      rootPath: '/storage/USB1',
      rootReadable: true,
      rootWritable: true,
      appFilesPath: null,
      appFilesWritable: false,
      removable: true,
      totalBytes: 64e9,
      freeBytes: 32e9,
    }],
  );

  const res = await discoverUsbGalleries(fs);
  assert.equal(res.collections.length, 1);
  assert.equal(res.collections[0].name, 'Summer 2026');
  assert.equal(res.collections[0].count, 1);
  assert.equal(res.collections[0].source, 'usb');
  assert.equal(res.collections[0].coverUri, 'file:///storage/USB1/Summer%202026/one/thumbs/12345678.jpg');
  assert.equal(res.photos.length, 1);
  assert.deepEqual(res.photos[0].collectionIds, [res.collections[0].id]);
  assert.equal(res.photos[0].thumbnailUri, 'file:///storage/USB1/Summer%202026/one/thumbs/12345678.jpg');
  assert.equal(res.photos[0].mediaUri, 'file:///storage/USB1/Summer%202026/beach.jpg');
  assert.equal(res.photos[0].takenAt, '2026-07-15T12:00:00Z');
  assert.equal(fs.generatedThumbs.length, 0, 'must not regenerate existing thumbnails');
  assert.equal(fs.writes.length, 0, 'must not rewrite unchanged index.html');
});

test('raw media folder auto-generates one/thumbs and one/index.html on writable USB, then reuses cache on second scan', async () => {
  const fs = createMemUsbFs(
    {
      '/storage/USB2/Android/data/one.fotos.fire/files/Alps/peak.jpg': {size: 3_100_000, mtime: Date.parse('2026-08-01T10:00:00Z')},
      '/storage/USB2/Android/data/one.fotos.fire/files/Alps/clip.mp4': {size: 25_000_000, mtime: Date.parse('2026-08-02T11:00:00Z')},
    },
    [{
      id: 'USB2',
      label: 'SanDisk',
      uuid: 'USB2',
      rootPath: '/storage/USB2',
      rootReadable: false,
      rootWritable: false,
      appFilesPath: '/storage/USB2/Android/data/one.fotos.fire/files',
      appFilesWritable: true,
      removable: true,
      totalBytes: 128e9,
      freeBytes: 100e9,
    }],
  );

  const first = await discoverUsbGalleries(fs, {now: () => Date.parse('2026-08-03T00:00:00Z')});
  assert.equal(first.collections.length, 1);
  assert.equal(first.collections[0].name, 'Alps');
  assert.equal(first.collections[0].count, 2);
  assert.equal(first.photos.length, 2);
  assert.equal(fs.generatedThumbs.length, 2);
  assert.ok(fs.writes.includes('/storage/USB2/Android/data/one.fotos.fire/files/Alps/one/index.html'));

  // Verify the written index.html parses cleanly via fotos.core/ingest.
  const writtenHtml = fs.files.get('/storage/USB2/Android/data/one.fotos.fire/files/Alps/one/index.html')?.text;
  const parsed = parseFolderIndex(writtenHtml, 'Alps');
  assert.equal(parsed.entries.length, 2);
  assert.ok(parsed.entries.every(e => e.thumb?.startsWith('Alps/one/thumbs/')));

  // Second scan must hit the persisted one/ cache with zero new writes or thumb decodes.
  fs.writes.length = 0;
  fs.generatedThumbs.length = 0;
  const second = await discoverUsbGalleries(fs);
  assert.equal(second.photos.length, 2);
  assert.equal(fs.generatedThumbs.length, 0);
  assert.equal(fs.writes.length, 0);
});

test('read-only USB still exposes collections and on-demand media URIs without attempting writes', async () => {
  const fs = createMemUsbFs(
    {
      '/storage/USB3/Holidays/dinner.jpg': {size: 2_000_000, mtime: Date.parse('2025-12-25T19:00:00Z')},
    },
    [{
      id: 'USB3',
      label: 'ReadOnly Stick',
      uuid: 'USB3',
      rootPath: '/storage/USB3',
      rootReadable: true,
      rootWritable: false,
      appFilesPath: null,
      appFilesWritable: false,
      removable: true,
      totalBytes: 32e9,
      freeBytes: 0,
    }],
  );

  const res = await discoverUsbGalleries(fs);
  assert.equal(res.collections.length, 1);
  assert.equal(res.photos.length, 1);
  assert.equal(res.photos[0].mediaUri, 'file:///storage/USB3/Holidays/dinner.jpg');
  assert.equal(res.photos[0].thumbnailUri, undefined);
  assert.equal(fs.writes.length, 0);
  assert.equal(fs.generatedThumbs.length, 0);
});
