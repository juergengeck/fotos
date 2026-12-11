import {describe, expect, it, vi} from 'vitest';
import type {FotosCollection, FotosEntry} from '@refinio/fotos.core';
import {
    createEventLoopYielder,
    ownedGalleryCacheFilename,
    readDeviceLocatorCache,
    readOwnedGalleryCache,
    readSourceEntriesCache,
    writeDeviceLocatorCache,
    writeOwnedGalleryCache,
    writeSourceEntriesCache,
    type StartupCacheStorage,
} from './FotosStartupCache';

function createMemoryStorage(): StartupCacheStorage & {files: Map<string, string>} {
    const files = new Map<string, string>();
    return {
        files,
        read: key => files.get(key) ?? null,
        write: (key, payload) => { files.set(key, payload); },
    };
}

describe('FotosStartupCache', () => {
    it('round-trips owned gallery snapshots with Set fields without duplicating entry payloads', () => {
        const storage = createMemoryStorage();
        const owner = '1'.repeat(64);
        const manifestHash = '2'.repeat(64);
        const entryHash = '4'.repeat(64);
        const collectionHash = '5'.repeat(64);
        const entry: FotosEntry = {
            $type$: 'FotosEntry',
            contentHash: '3'.repeat(64),
            streamId: 'library',
            mime: 'image/heic',
            size: 12345,
            originalFilename: 'IMG_0001.HEIC',
            capturedAt: '2026-07-03T12:00:00Z',
            tags: new Set(['beach', 'summer']),
            mediaSubtypes: new Set(['live-photo']),
            variants: new Set(['b'.repeat(64) as any]),
        };
        const collection: FotosCollection = {
            $type$: 'FotosCollection',
            id: 'album-1',
            name: 'Family',
            photoHashes: new Set([entry.contentHash]),
        };

        writeOwnedGalleryCache({
            v: 3,
            owner,
            manifestHash,
            entriesByHash: {[entryHash]: entry},
            collectionsByHash: {[collectionHash]: collection},
            projectedRefs: [{hash: entryHash}],
            collectionHashes: [collectionHash],
        }, storage);

        const loaded = readOwnedGalleryCache(owner, storage);
        expect(loaded?.manifestHash).toBe(manifestHash);
        const hydratedEntry = loaded?.entriesByHash[entryHash];
        expect(hydratedEntry?.tags).toBeInstanceOf(Set);
        expect([...hydratedEntry!.tags!]).toEqual(['beach', 'summer']);
        expect(hydratedEntry?.mediaSubtypes).toBeInstanceOf(Set);
        expect([...hydratedEntry!.mediaSubtypes!]).toEqual(['live-photo']);
        expect(hydratedEntry?.variants).toBeInstanceOf(Set);
        expect([...hydratedEntry!.variants!]).toEqual(['b'.repeat(64)]);
        const hydratedCollection = loaded?.collectionsByHash[collectionHash];
        expect(hydratedCollection?.photoHashes).toBeInstanceOf(Set);
        expect(hydratedCollection?.photoHashes.has(entry.contentHash)).toBe(true);
        expect(loaded?.projectedRefs).toEqual([{hash: entryHash}]);
        expect(loaded?.collectionHashes).toEqual([collectionHash]);
        expect(readOwnedGalleryCache('9'.repeat(64), storage)).toBeNull();
    });

    it('reads and writes device locator and source entry caches safely', () => {
        const storage = createMemoryStorage();
        const deviceId = 'd'.repeat(64);

        writeDeviceLocatorCache({
            v: 2,
            deviceId,
            bookHash: 'b'.repeat(64),
            locatorsByHash: {
                ['e'.repeat(64)]: {
                    assetId: 'asset-1',
                    contentHash: 'c'.repeat(64),
                    blobHash: 'a'.repeat(64),
                    lastVerifiedAt: '2026-12-01T00:00:00Z',
                },
                ['f'.repeat(64)]: null,
            },
        }, storage);

        const locators = readDeviceLocatorCache(deviceId, storage);
        expect(locators?.bookHash).toBe('b'.repeat(64));
        expect(locators?.locatorsByHash['e'.repeat(64)]?.assetId).toBe('asset-1');
        expect(locators?.locatorsByHash['e'.repeat(64)]?.blobHash).toBe('a'.repeat(64));
        expect(locators?.locatorsByHash['f'.repeat(64)]).toBeNull();

        writeSourceEntriesCache({
            v: 1,
            deviceId,
            sourceIdHash: 's'.repeat(64),
            sourceHash: 'h'.repeat(64),
            mediaBookHash: 'm'.repeat(64),
            entriesByIdHash: {
                ['1'.repeat(64)]: {locator: 'asset-1', status: 'synced', updatedAt: 1700000000},
            },
        }, storage);

        const sourceEntries = readSourceEntriesCache(deviceId, storage);
        expect(sourceEntries?.mediaBookHash).toBe('m'.repeat(64));
        expect(sourceEntries?.entriesByIdHash['1'.repeat(64)]).toEqual({
            locator: 'asset-1',
            status: 'synced',
            updatedAt: 1700000000,
        });
    });

    it('ignores corrupt cache JSON gracefully', () => {
        const storage = createMemoryStorage();
        const owner = 'a'.repeat(64);
        storage.write(ownedGalleryCacheFilename(owner), '{not valid json');
        expect(readOwnedGalleryCache(owner, storage)).toBeNull();
    });

    it('only yields to the event loop once the slice time budget is exceeded', async () => {
        let now = 1_000;
        const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => now);
        const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');
        try {
            const maybeYield = createEventLoopYielder(12);
            now += 5;
            await maybeYield();
            expect(setTimeoutSpy).not.toHaveBeenCalled();

            now += 10;
            await maybeYield();
            expect(setTimeoutSpy).toHaveBeenCalledTimes(1);
        } finally {
            nowSpy.mockRestore();
            setTimeoutSpy.mockRestore();
        }
    });
});
