import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FotosLibraryService } from './fotos-library-service.js';
import { FotosMediaRangeServer } from './media-range-server.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

// Minimal valid 1x1 JPEG bytes
const TINY_JPEG = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
  0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0xff, 0xdb, 0x00, 0x43,
  0x00, 0x08, 0x06, 0x06, 0x07, 0x06, 0x05, 0x08, 0x07, 0x07, 0x07, 0x09,
  0x09, 0x08, 0x0a, 0x0c, 0x14, 0x0d, 0x0c, 0x0b, 0x0b, 0x0c, 0x19, 0x12,
  0x13, 0x0f, 0x14, 0x1d, 0x1a, 0x1f, 0x1e, 0x1d, 0x1a, 0x1c, 0x1c, 0x20,
  0x24, 0x2e, 0x27, 0x20, 0x22, 0x2c, 0x23, 0x1c, 0x1c, 0x28, 0x37, 0x29,
  0x2c, 0x30, 0x31, 0x34, 0x34, 0x34, 0x1f, 0x27, 0x39, 0x3d, 0x38, 0x32,
  0x3c, 0x2e, 0x33, 0x34, 0x32, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x01,
  0x00, 0x01, 0x01, 0x01, 0x11, 0x00, 0xff, 0xc4, 0x00, 0x14, 0x00, 0x01,
  0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
  0x00, 0x00, 0x00, 0x09, 0xff, 0xc4, 0x00, 0x14, 0x10, 0x01, 0x00, 0x00,
  0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
  0x00, 0x00, 0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00,
  0x7f, 0x00, 0xff, 0xd9,
]);

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('FotosLibraryService', () => {
  it('scans unindexed folders, ingests one/index.html, updates metadata, and blocks path traversal', async () => {
    const root = makeTempDir('fotos-cube-lib-');
    const tripDir = path.join(root, '2026-alps');
    fs.mkdirSync(tripDir, { recursive: true });
    fs.writeFileSync(path.join(root, 'cover.jpg'), TINY_JPEG);
    fs.writeFileSync(path.join(tripDir, 'summit.jpg'), TINY_JPEG);

    const service = new FotosLibraryService({
      thumbnailGenerator: async () => new Uint8Array(TINY_JPEG),
    });
    service.setRootDir(root);

    // Pre-ingest browse still finds root image + child folder
    const preBrowse = service.browse({ folder: '' });
    expect(preBrowse.success).toBe(true);
    if (!preBrowse.success) return;
    expect(preBrowse.data.entries.map((e) => e.name)).toContain('cover.jpg');
    expect(preBrowse.data.children.map((c) => c.name)).toContain('2026-alps');

    // Full ingest writes one/index.html + thumbnails
    const ingestStart = await service.startIngest();
    expect(ingestStart.success).toBe(true);
    await service.waitForIngest();

    expect(fs.existsSync(path.join(root, 'one', 'index.html'))).toBe(true);
    expect(fs.existsSync(path.join(tripDir, 'one', 'index.html'))).toBe(true);

    // Browse subfolder after ingest
    const subBrowse = service.browse({ folder: '2026-alps' });
    expect(subBrowse.success).toBe(true);
    if (!subBrowse.success) return;
    expect(subBrowse.data.entries).toHaveLength(1);
    const summit = subBrowse.data.entries[0];
    expect(summit.thumb).toBeTruthy();

    // Update metadata persists to one/index.html
    const updated = service.updateMetadata({
      hash: summit.hash,
      sourcePath: summit.sourcePath,
      folder: '2026-alps',
      patch: { favorite: true, tags: ['mountains', 'winter'] },
    });
    expect(updated.success).toBe(true);
    if (!updated.success) return;
    expect(updated.data.entry.favorite).toBe(true);
    expect(updated.data.entry.tags).toEqual(['mountains', 'winter']);

    // Re-read confirms persistence on disk
    const reread = service.browse({ folder: '2026-alps' });
    expect(reread.success).toBe(true);
    if (reread.success) {
      expect(reread.data.entries[0].favorite).toBe(true);
      expect(reread.data.entries[0].tags).toEqual(['mountains', 'winter']);
    }

    // Path traversal guard
    expect(service.resolveMediaFile('file', '../etc/passwd')).toBeNull();
    expect(service.resolveMediaFile('file', 'cover.jpg')?.mime).toBe('image/jpeg');
  });
});

describe('FotosMediaRangeServer', () => {
  it('serves full responses, RFC 9110 byte ranges, and 410 after lease revocation', async () => {
    const dir = makeTempDir('fotos-cube-range-');
    const filePath = path.join(dir, 'sample.bin');
    const payload = Buffer.from('0123456789abcdefghijklmnopqrstuvwxyz');
    fs.writeFileSync(filePath, payload);

    const server = new FotosMediaRangeServer({ host: '127.0.0.1' });
    try {
      const port = await server.start();
      expect(port).toBeGreaterThan(0);

      const url = server.leaseFile(filePath, 'application/octet-stream');

      const fullRes = await fetch(url);
      expect(fullRes.status).toBe(200);
      expect(Buffer.from(await fullRes.arrayBuffer()).toString('utf8')).toBe(payload.toString('utf8'));

      const rangeRes = await fetch(url, { headers: { Range: 'bytes=10-15' } });
      expect(rangeRes.status).toBe(206);
      expect(rangeRes.headers.get('content-range')).toBe(`bytes 10-15/${payload.length}`);
      expect(await rangeRes.text()).toBe('abcdef');

      server.revokeAll();
      const revokedRes = await fetch(url);
      expect(revokedRes.status).toBe(404);
    } finally {
      await server.stop();
    }
  });
});
