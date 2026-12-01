import {describe, expect, it} from 'vitest';
import type {FotosEntry} from '@refinio/fotos.core';
import type {FotosSharedFileImportBatchSummary} from './FotosMediaLibrarySync';
import {
    buildSharedSelectionItems,
    formatSharedSelectionSubtitle,
    summarizeSharedSelection,
} from './FotosShareSelection';

function makeEntry(contentHash: string, overrides: Partial<FotosEntry> = {}): FotosEntry {
    return {
        $type$: 'FotosEntry',
        contentHash,
        streamId: contentHash,
        mime: 'image/jpeg',
        size: 1024,
        sourcePath: `Photo Library/${contentHash}.jpg`,
        folderPath: 'Photo Library',
        originalFilename: `${contentHash.slice(0, 6)}.jpg`,
        ...overrides,
    };
}

describe('FotosShareSelection', () => {
    it('deduplicates shared entries, links local asset IDs, and distinguishes photos vs videos', () => {
        const photoHash = 'a'.repeat(64);
        const videoHash = 'b'.repeat(64);
        const batch: FotosSharedFileImportBatchSummary = {
            batchId: 'batch-1',
            createdAt: '2026-11-30T10:00:00Z',
            requestedCount: 3,
            syncedCount: 3,
            skippedCount: 0,
            syncedEntries: [
                {locator: 'file:///1.jpg', contentHash: photoHash, originalName: 'shared-1.jpg', matchedExisting: true},
                {locator: 'file:///1-dup.jpg', contentHash: photoHash, originalName: 'shared-1-dup.jpg', matchedExisting: true},
                {locator: 'file:///clip.mov', contentHash: videoHash, originalName: 'clip.mov', mimeType: 'video/quicktime', matchedExisting: false},
            ],
            issues: [],
        };

        const items = buildSharedSelectionItems(batch, {
            owned: [
                makeEntry(photoHash, {originalFilename: 'IMG_1001.JPG'}),
                makeEntry(videoHash, {originalFilename: 'clip.mov', mime: 'video/quicktime'}),
            ],
            localHashes: new Map([['phasset-1001', photoHash]]),
        });

        expect(items).toHaveLength(2);
        expect(items[0]).toMatchObject({
            contentHash: photoHash,
            name: 'IMG_1001.JPG',
            isVideo: false,
            matchedExisting: true,
            assetId: 'phasset-1001',
        });
        expect(items[1]).toMatchObject({
            contentHash: videoHash,
            name: 'clip.mov',
            isVideo: true,
            matchedExisting: false,
        });
        expect(items[1].assetId).toBeUndefined();

        const summary = summarizeSharedSelection(items, new Set([photoHash, videoHash]));
        expect(summary).toEqual({
            totalCount: 2,
            selectedCount: 2,
            matchedExistingCount: 1,
            newlyImportedCount: 1,
            videoCount: 1,
            photoCount: 1,
        });
        expect(formatSharedSelectionSubtitle(summary)).toBe(
            '2 of 2 selected · 1 matched in library, 1 imported',
        );
    });
});
