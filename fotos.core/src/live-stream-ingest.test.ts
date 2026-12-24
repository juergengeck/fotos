import {describe, expect, it} from 'vitest';
import type {BLOB} from '@refinio/one.core/lib/recipes.js';
import type {SHA256Hash, SHA256IdHash} from '@refinio/one.core/lib/util/type-checks.js';
import type {FotosMediaVariant} from './recipes/FotosMediaRecipes.js';
import type {FotosEntry} from './recipes/FotosRecipes.js';
import {buildFotosEntryFromLiveIngest} from './live-stream-ingest.js';

describe('buildFotosEntryFromLiveIngest', () => {
    const sampleFeed = {
        feedId: 'esp32:porch',
        streamId: 'stream:esp32:porch:20261221',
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

    it('materializes a still frame with contentHash, streamId, and capture timestamp', () => {
        const capturedAtMs = Date.parse('2026-12-21T10:15:30.000Z');
        const result = buildFotosEntryFromLiveIngest({
            feed: sampleFeed,
            selection: {kind: 'still', timestampMs: capturedAtMs},
            contentHash: 'a'.repeat(64),
            mime: 'image/jpeg',
            byteSize: 42_500,
            capturedAtMs,
            width: 1280,
            height: 720,
            originalBlob: 'b'.repeat(64) as SHA256Hash<BLOB>,
            tags: ['porch', 'live'],
            updatedAtMs: Date.parse('2026-12-21T10:20:00.000Z'),
        });

        expect(result.entry).toEqual({
            $type$: 'FotosEntry',
            contentHash: 'a'.repeat(64),
            streamId: 'stream:esp32:porch:20261221',
            mime: 'image/jpeg',
            size: 42_500,
            capturedAt: '2026-12-21T10:15:30.000Z',
            updatedAt: '2026-12-21T10:20:00.000Z',
            exifDate: '2026-12-21T10:15:30.000Z',
            exifCamera: 'Porch Camera · OV5640',
            exifWidth: 1280,
            exifHeight: 720,
            originalFilename: 'porch-camera-still-20261221T101530Z.jpg',
            tags: new Set(['porch', 'live']),
        });

        const family = 'f'.repeat(64) as SHA256IdHash<FotosEntry>;
        const originalVariant = result.createOriginalVariant(family);
        expect(originalVariant.role).toBe('original');
        expect(originalVariant.family).toBe(family);
        expect(originalVariant.blob).toBe('b'.repeat(64));
        expect(originalVariant.label).toBe('still');
    });

    it('materializes a trimmed clip with derived duration and thumbnail variant', () => {
        const startMs = Date.parse('2026-12-21T11:00:00.000Z');
        const endMs = Date.parse('2026-12-21T11:00:12.500Z');
        const result = buildFotosEntryFromLiveIngest({
            feed: sampleFeed,
            selection: {kind: 'clip', startMs, endMs},
            contentHash: 'c'.repeat(64),
            mime: 'video/mp4',
            byteSize: 2_400_000,
            capturedAtMs: startMs,
            width: 1280,
            height: 720,
            thumbnail: {
                contentHash: 'd'.repeat(64),
                mime: 'image/jpeg',
                byteSize: 18_000,
                width: 512,
                height: 288,
                blob: 'e'.repeat(64) as SHA256Hash<BLOB>,
            },
        });

        expect(result.entry.duration).toBe(12.5);
        expect(result.entry.thumb).toBe('e'.repeat(64));
        expect(result.entry.originalFilename).toBe('porch-camera-clip-20261221T110000Z.mp4');

        const family = 'f'.repeat(64) as SHA256IdHash<FotosEntry>;
        const origId = '1'.repeat(64) as SHA256IdHash<FotosMediaVariant>;
        const thumbVariant = result.createThumbnailVariant?.(family, origId);
        expect(thumbVariant).toMatchObject({
            $type$: 'FotosMediaVariant',
            contentHash: 'd'.repeat(64),
            family,
            role: 'thumbnail',
            mime: 'image/jpeg',
            derivedFrom: origId,
            blob: 'e'.repeat(64),
        });
    });

    it('rejects invalid clip ranges or missing contentHash', () => {
        expect(() =>
            buildFotosEntryFromLiveIngest({
                feed: sampleFeed,
                selection: {kind: 'clip', startMs: 5000, endMs: 5000},
                contentHash: 'a'.repeat(64),
                mime: 'video/mp4',
                byteSize: 100,
                capturedAtMs: 5000,
            }),
        ).toThrow(/endMs > startMs/);

        expect(() =>
            buildFotosEntryFromLiveIngest({
                feed: sampleFeed,
                selection: {kind: 'whole'},
                contentHash: '   ',
                mime: 'video/mp4',
                byteSize: 100,
                capturedAtMs: 5000,
            }),
        ).toThrow(/contentHash/);
    });
});
