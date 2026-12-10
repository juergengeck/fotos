import {describe, expect, it, vi} from 'vitest';
import type {FotosEntry} from '@refinio/fotos.core';
import type {FotosPhotoKitAsset} from './FotosPhotoKit';
import {FotosMobileGalleryIndex, mergeFotosMobileGallery, reconcileFotosOwnedGallery, type FotosGalleryLibrary, type FotosMobileGalleryAssetPage} from './FotosMobileGallery';

describe('mobile gallery identity', () => {
    const contentHash = 'a'.repeat(64);
    const entry: FotosEntry = {
        $type$: 'FotosEntry', contentHash, streamId: 'library', mime: 'image/heic', size: 42,
        originalFilename: 'Desktop.heic', capturedAt: '2026-07-03T12:00:00Z',
    };
    const asset: FotosPhotoKitAsset = {
        id: 'example/L0/001', filename: 'iPhone.heic', width: 10, height: 10, duration: 0,
        favorite: false, mediaType: 'photo', mediaSubtypes: [],
    };

    it('merges renamed local and shared copies through the verified content hash', () => {
        const items = mergeFotosMobileGallery([asset], {
            owned: [entry],
            shared: [{...entry, originalFilename: 'Shared.heic', capturedAt: '2026-07-02T12:00:00Z'}],
            localHashes: new Map([[asset.id, contentHash]]),
            collections: [{$type$: 'FotosCollection', id: 'album', name: 'Weekend', photoHashes: new Set([contentHash])}],
        });
        expect(items).toEqual([{
            id: contentHash, name: entry.originalFilename, date: entry.capturedAt, entry, asset, localAssetId: asset.id,
            owned: true, shared: true, albums: ['Weekend'],
        }]);
    });

    it('keeps same-named media separate until a verified locator links them', () => {
        const items = mergeFotosMobileGallery([{...asset, filename: entry.originalFilename!}], {
            owned: [entry], shared: [], collections: [], localHashes: new Map(),
        });
        expect(items.map(item => item.id)).toEqual([contentHash, asset.id]);
    });

    it('joins and sorts only a new 90-asset page while preserving existing item identity', () => {
        const owned = Array.from({length: 1200}, (_, index) => ({...entry,
            contentHash: `entry-${index}`, capturedAt: new Date(Date.UTC(2026, 0, index + 1)).toISOString(),
        }));
        const readOwned = vi.fn(() => owned);
        const library: FotosGalleryLibrary = {get owned() {return readOwned();}, shared: [], collections: [], localHashes: new Map()};
        const first: FotosMobileGalleryAssetPage = {assets: [{...asset, id: 'first'}]};
        const page = {previous: first, assets: Array.from({length: 90}, (_, index) => ({...asset,
            id: `page-${index}`, creationTime: Date.UTC(2026, 0, index * 17 + 1),
        }))};
        const expected = mergeFotosMobileGallery([...first.assets, ...page.assets], library);
        const index = new FotosMobileGalleryIndex();
        const initial = index.project(first, library);
        readOwned.mockClear();
        const sorting = vi.spyOn(Array.prototype, 'sort');
        const next = index.project(page, library);
        const sortedSizes = sorting.mock.contexts.map(array => (array as unknown[]).length);
        sorting.mockRestore();

        expect(next.items).toEqual(expected);
        expect(readOwned).not.toHaveBeenCalled();
        expect(sortedSizes).toEqual([90]);
        expect(next.changed).toHaveLength(90);
        expect(next.previousVersion).toBe(initial.version);
        const retained = new Map(initial.items.map(item => [item.id, item]));
        for (const item of next.items.filter(item => retained.has(item.id))) expect(item).toBe(retained.get(item.id));
        expect(index.project(page, library)).toBe(next);
    });

    it('merges later native locators without losing entry precedence, album membership or shared flags', () => {
        const library: FotosGalleryLibrary = {
            owned: [{...entry, capturedAt: undefined}], shared: [entry],
            collections: [{$type$: 'FotosCollection', id: 'album', name: 'Weekend', photoHashes: new Set([contentHash])}],
            localHashes: new Map([[asset.id, contentHash], ['second-locator', contentHash]]),
        };
        const index = new FotosMobileGalleryIndex();
        const first = {assets: []};
        index.project(first, library);
        const page = {previous: first, assets: [{...asset, creationTime: Date.UTC(2026, 1, 1)}]};
        const next = index.project(page, library);
        expect(next.items).toEqual(mergeFotosMobileGallery(page.assets, library));
        expect(next.items[0]).toMatchObject({name: 'Desktop.heic', owned: true, shared: true, albums: ['Weekend']});
        expect(index.project({previous: page, assets: [{...asset, id: 'second-locator'}]}, library)).toBe(next);
    });

    it('handles coalesced pages and replaces native snapshots instead of retaining deleted assets', () => {
        const library: FotosGalleryLibrary = {owned: [], shared: [], collections: [], localHashes: new Map()};
        const index = new FotosMobileGalleryIndex();
        const first = {assets: [asset]};
        index.project(first, library);
        const second = {previous: first, assets: [{...asset, id: 'second'}]};
        const third = {previous: second, assets: [{...asset, id: 'third'}]};
        expect(index.project(third, library).items).toEqual(mergeFotosMobileGallery([...first.assets, ...second.assets, ...third.assets], library));
        const replacement = index.project({assets: [{...asset, id: 'replacement'}]}, library);
        expect(replacement.items.map(item => item.id)).toEqual(['replacement']);
        expect(replacement.previousVersion).toBeUndefined();
        expect(index.project(undefined, library).items).toEqual([]);
    });

    it('rebuilds for late entries/collections, verified identity changes and immediate share invalidation', () => {
        const index = new FotosMobileGalleryIndex();
        const page = {assets: [asset]};
        const empty: FotosGalleryLibrary = {owned: [], shared: [], collections: [], localHashes: new Map()};
        index.project(page, empty);
        const received = {...empty, shared: [entry]};
        expect(index.project(page, received).items).toEqual(mergeFotosMobileGallery(page.assets, received));
        const linked = {...received, localHashes: new Map([[asset.id, contentHash]])};
        expect(index.project(page, linked).items).toHaveLength(1);
        const lateAlbum = {...linked, collections: [{$type$: 'FotosCollection' as const, id: 'late', name: 'Late', photoHashes: new Set([contentHash])}]};
        expect(index.project(page, lateAlbum).items[0].albums).toEqual(['Late']);
        const invalidated = index.project(page, {...lateAlbum, shared: []});
        expect(invalidated.items).toEqual(mergeFotosMobileGallery(page.assets, {...lateAlbum, shared: []}));
        expect(invalidated.items[0].entry).toBeUndefined();
        expect(invalidated.items[0].shared).toBe(false);
    });

    it('suppresses unchanged owned refreshes but publishes catalog, locator and authorization changes', () => {
        const owned = {owned: [entry], collections: [], localHashes: new Map([[asset.id, contentHash]])};
        const current: FotosGalleryLibrary = {...owned, shared: [entry], sharedScopes: []};
        expect(reconcileFotosOwnedGallery(current, {...owned}, true)).toBe(current);
        const changedEntry = reconcileFotosOwnedGallery(current, {...owned, owned: [{...entry, originalFilename: 'Renamed.jpg'}]}, true);
        expect(changedEntry.owned[0].originalFilename).toBe('Renamed.jpg');
        const changedLocator = reconcileFotosOwnedGallery(current, {...owned, localHashes: new Map()}, true);
        expect(changedLocator.localHashes.size).toBe(0);
        expect(changedLocator.shared).toBe(current.shared);
        const invalidated = reconcileFotosOwnedGallery(current, owned, false);
        expect(invalidated.shared).toEqual([]);
        expect(invalidated.sharedScopes).toEqual([]);
        expect(reconcileFotosOwnedGallery(invalidated, owned, false)).toBe(invalidated);
        const scopesOnly = {...current, shared: [], sharedScopes: [{} as never]};
        expect(reconcileFotosOwnedGallery(scopesOnly, owned, false).sharedScopes).toEqual([]);
    });
});
