import {describe, expect, it, vi} from 'vitest';
import type {BLOB, Person} from '@refinio/one.core/lib/recipes.js';
import type {SHA256Hash, SHA256IdHash} from '@refinio/one.core/lib/util/type-checks.js';
import type {FotosManifest} from '@refinio/fotos.core';
import {
    FotosLiveStreamIngestService,
    type LiveStreamExporter,
} from './FotosLiveStreamIngestService';

describe('FotosLiveStreamIngestService', () => {
    const ownerId = '0'.repeat(64) as SHA256IdHash<Person>;
    const feed = {
        feedId: 'esp32:porch',
        streamId: 'stream:esp32:porch:session-1',
        title: 'Porch Camera',
        sourceKind: 'lan-esp32-quicvc' as const,
        capabilities: {
            mediaKinds: 'video' as const,
            supportsSnapshotPreview: true,
            supportsQualityOverride: true,
            supportsAudioMute: false,
            sensor: 'OV5640',
        },
    };

    it('ingests a still frame and a trimmed clip into canonical FotosEntry + FotosManifest and cleans temp files', async () => {
        const storedBlobs: ArrayBuffer[] = [];
        const storedObjects: Array<Record<string, unknown>> = [];
        const deletedFiles: string[] = [];
        let manifest: FotosManifest | undefined;

        const exporter: LiveStreamExporter = {
            exportStill: vi.fn(async (_feedId, timestampMs) => ({
                filePath: '/tmp/still.jpg',
                fileUri: 'file:///tmp/still.jpg',
                contentHash: 'a'.repeat(64),
                mime: 'image/jpeg',
                byteSize: 4,
                capturedAtMs: timestampMs,
                width: 1280,
                height: 720,
            })),
            exportClip: vi.fn(async (_feedId, startMs, endMs) => ({
                filePath: '/tmp/clip.mp4',
                fileUri: 'file:///tmp/clip.mp4',
                contentHash: 'b'.repeat(64),
                mime: 'video/mp4',
                byteSize: 8,
                capturedAtMs: startMs ?? 1000,
                durationMs: endMs && startMs ? endMs - startMs : 5000,
                width: 1280,
                height: 720,
                thumbnailPath: '/tmp/thumb.jpg',
                thumbnailUri: 'file:///tmp/thumb.jpg',
                thumbnailHash: 'c'.repeat(64),
                thumbnailByteSize: 4,
            })),
        };

        let counter = 0;
        const service = new FotosLiveStreamIngestService({
            getOwnerId: () => ownerId,
            exporter,
            readFileBytes: async uri => new Uint8Array(uri.includes('clip') ? 8 : 4).buffer,
            deleteTempFile: async uri => {
                deletedFiles.push(uri);
            },
            storeBlob: async bytes => {
                storedBlobs.push(bytes);
                return {hash: `blob-${++counter}` as SHA256Hash<BLOB>};
            },
            storeVersioned: async obj => {
                const rec = obj as Record<string, unknown>;
                storedObjects.push(rec);
                const hash = `obj-hash-${++counter}`;
                const idHash = `obj-id-${counter}`;
                if (rec.$type$ === 'FotosManifest') {
                    manifest = rec as unknown as FotosManifest;
                }
                return {hash, idHash};
            },
            readVersioned: async () => manifest as never,
            calculateIdHash: async obj => `calc-id-${(obj as {$type$: string}).$type$}`,
        });

        // 1. Grab still
        const stillTimestamp = Date.parse('2026-12-21T12:00:00.000Z');
        const stillResult = await service.ingestSelection(feed, {kind: 'still', timestampMs: stillTimestamp});
        expect(stillResult.entry.contentHash).toBe('a'.repeat(64));
        expect(stillResult.entry.streamId).toBe('stream:esp32:porch:session-1');
        expect(stillResult.entry.capturedAt).toBe('2026-12-21T12:00:00.000Z');
        expect(stillResult.entry.mime).toBe('image/jpeg');
        expect(manifest?.entries.size).toBe(1);
        expect(deletedFiles).toEqual(['file:///tmp/still.jpg']);

        // 2. Save trimmed clip (with poster thumbnail)
        const clipStart = Date.parse('2026-12-21T12:01:00.000Z');
        const clipEnd = Date.parse('2026-12-21T12:01:10.000Z');
        const clipResult = await service.ingestSelection(feed, {
            kind: 'clip',
            startMs: clipStart,
            endMs: clipEnd,
        });
        expect(clipResult.entry.contentHash).toBe('b'.repeat(64));
        expect(clipResult.entry.streamId).toBe('stream:esp32:porch:session-1');
        expect(clipResult.entry.duration).toBe(10);
        expect(clipResult.entry.variants?.size).toBe(2);
        expect(manifest?.entries.size).toBe(2);
        expect(deletedFiles).toEqual(['file:///tmp/still.jpg', 'file:///tmp/clip.mp4', 'file:///tmp/thumb.jpg']);
        expect(storedBlobs).toHaveLength(3); // still + clip + clip thumbnail
        expect(storedObjects.some(o => o.$type$ === 'FotosMediaVariant' && o.role === 'thumbnail')).toBe(true);
    });

    it('preserves temp files when ONE storage fails', async () => {
        const deletedFiles: string[] = [];
        const service = new FotosLiveStreamIngestService({
            getOwnerId: () => ownerId,
            exporter: {
                exportStill: async () => ({
                    filePath: '/tmp/still.jpg',
                    contentHash: 'a'.repeat(64),
                    mime: 'image/jpeg',
                    byteSize: 4,
                    capturedAtMs: 1000,
                }),
                exportClip: async () => {
                    throw new Error('unused');
                },
            },
            readFileBytes: async () => new Uint8Array(4).buffer,
            deleteTempFile: async uri => {
                deletedFiles.push(uri);
            },
            storeBlob: async () => {
                throw new Error('disk full');
            },
        });

        await expect(service.ingestSelection(feed, {kind: 'still', timestampMs: 1000})).rejects.toThrow('disk full');
        expect(deletedFiles).toEqual([]);
    });
});
