import { describe, expect, it } from 'vitest';
import type { FotosCollection, FotosEntry } from '@refinio/fotos.core';
import {
  buildSelectableFotosCollections,
  computeCollectionShareDiff,
  countSelectedCollectionPhotos,
  ESTIMATED_THUMBNAIL_BYTES,
  ESTIMATED_TV_PREVIEW_BYTES,
  estimateCollectionTvBytes,
  formatEstimatedBytes,
  selectedEstimatedBytes,
} from './FotosCollectionSelection';

const entryA: FotosEntry = {
  $type$: 'FotosEntry',
  contentHash: 'a'.repeat(64),
  streamId: 'a',
  mime: 'image/jpeg',
  size: 100,
};
const entryB: FotosEntry = {
  $type$: 'FotosEntry',
  contentHash: 'b'.repeat(64),
  streamId: 'b',
  mime: 'image/jpeg',
  size: 200,
};

const collections: FotosCollection[] = [
  { $type$: 'FotosCollection', id: 'empty', name: 'Empty', photoHashes: new Set() },
  { $type$: 'FotosCollection', id: 'trips', name: 'Trips', photoHashes: new Set([entryA.contentHash, entryB.contentHash]) },
  { $type$: 'FotosCollection', id: 'family', name: 'Family', photoHashes: new Set([entryA.contentHash]) },
  { $type$: 'FotosCollection', id: 'incomplete', name: 'Incomplete', photoHashes: new Set([entryA.contentHash, 'c'.repeat(64)]) },
];

describe('FotosCollectionSelection', () => {
  it('orders already-shared and shareable collections first and attaches cover media', () => {
    const items = buildSelectableFotosCollections(
      {
        owned: [entryA, entryB],
        shared: [],
        collections,
        localHashes: new Map([['asset-1', entryA.contentHash]]),
      },
      new Set(['family']),
    );

    expect(items.map(item => [item.id, item.canShare, item.alreadyShared])).toEqual([
      ['family', true, true],
      ['trips', true, false],
      ['incomplete', false, false],
      ['empty', false, false],
    ]);
    expect(items[0].coverEntry).toBe(entryA);
    expect(items[0].coverAssetId).toBe('asset-1');
  });

  it('computes minimal share and revoke diffs', () => {
    const diff = computeCollectionShareDiff(
      new Set(['family', 'old']),
      new Set(['family', 'trips']),
      new Set(['family', 'trips', 'old']),
    );
    expect(diff).toEqual({
      toShare: ['trips'],
      toRevoke: ['old'],
      unchangedCount: 1,
    });
  });

  it('deduplicates photo counts across overlapping selected collections', () => {
    expect(countSelectedCollectionPhotos(collections, new Set(['trips', 'family']))).toBe(2);
    expect(countSelectedCollectionPhotos(collections, new Set(['family']))).toBe(1);
    expect(countSelectedCollectionPhotos(collections, new Set())).toBe(0);
  });

  it('estimates TV storage per collection and across deduplicated selections', () => {
    expect(ESTIMATED_TV_PREVIEW_BYTES).toBe(350 * 1024);
    expect(ESTIMATED_THUMBNAIL_BYTES).toBe(45 * 1024);
    expect(estimateCollectionTvBytes(142)).toBe(142 * ESTIMATED_TV_PREVIEW_BYTES);
    expect(estimateCollectionTvBytes(0)).toBe(0);
    expect(estimateCollectionTvBytes(-3)).toBe(0);
    expect(selectedEstimatedBytes(collections, new Set(['trips', 'family']))).toBe(
      2 * ESTIMATED_TV_PREVIEW_BYTES);
    expect(selectedEstimatedBytes(collections, new Set(['family']))).toBe(ESTIMATED_TV_PREVIEW_BYTES);
    expect(selectedEstimatedBytes(collections, new Set())).toBe(0);
  });

  it('allows selecting native-bound albums before background indexing finishes using native counts and cover asset', () => {
    const nativeAlbums = new Map([
      ['empty', { assetCount: 24, coverAssetId: 'ph-berlin-1' }],
      ['incomplete', { assetCount: 10, coverAssetId: 'ph-inc-1' }],
    ]);

    const items = buildSelectableFotosCollections(
      {
        owned: [entryA, entryB],
        shared: [],
        collections,
        localHashes: new Map([['asset-1', entryA.contentHash]]),
      },
      new Set(),
      nativeAlbums,
    );

    const berlin = items.find(item => item.id === 'empty');
    expect(berlin).toMatchObject({
      photoCount: 24,
      availableCount: 0,
      canShare: true,
      needsSync: true,
      coverAssetId: 'ph-berlin-1',
    });
    expect(countSelectedCollectionPhotos(collections, new Set(['empty', 'family']), nativeAlbums)).toBe(25);
    expect(selectedEstimatedBytes(collections, new Set(['empty']), nativeAlbums)).toBe(
      24 * ESTIMATED_TV_PREVIEW_BYTES,
    );
  });

  it('supports lightweight cover-only snapshots when assumeIndexedCollectionsComplete is enabled', () => {
    const items = buildSelectableFotosCollections(
      {
        owned: [entryA],
        shared: [],
        collections: [collections[1]], // trips: [entryA, entryB]
        localHashes: new Map([['asset-1', entryA.contentHash]]),
      },
      new Set(),
      undefined,
      { assumeIndexedCollectionsComplete: true },
    );

    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      id: 'trips',
      photoCount: 2,
      availableCount: 2,
      canShare: true,
      needsSync: false,
      coverEntry: entryA,
      coverAssetId: 'asset-1',
    });
  });

  it('formats estimated byte counts for TV display', () => {
    expect(formatEstimatedBytes(0)).toBe('0 B');
    expect(formatEstimatedBytes(512)).toBe('512 B');
    expect(formatEstimatedBytes(ESTIMATED_TV_PREVIEW_BYTES)).toBe('~350 KB');
    expect(formatEstimatedBytes(2 * ESTIMATED_TV_PREVIEW_BYTES)).toBe('~700 KB');
    expect(formatEstimatedBytes(142 * ESTIMATED_TV_PREVIEW_BYTES)).toBe('~48.5 MB');
    expect(formatEstimatedBytes(210 * ESTIMATED_TV_PREVIEW_BYTES)).toBe('~71.8 MB');
  });
});
