import {beforeEach, describe, expect, it} from 'vitest';
import type {FotosEntry} from '@refinio/fotos.core';
import {
    clampLightboxIndex,
    clearFotosLightboxQueue,
    getFotosLightboxQueue,
    resolveFotosLightboxSession,
    setFotosLightboxQueue,
} from './FotosLightboxQueue';
import {emptyFotosGallery, mergeFotosMobileGallery, type FotosGalleryItem, type FotosGalleryLibrary} from './FotosMobileGallery';

function makeEntry(contentHash: string, originalFilename: string): FotosEntry {
    return {
        $type$: 'FotosEntry',
        contentHash,
        mime: 'image/jpeg',
        size: 1024,
        originalFilename,
    } as FotosEntry;
}

function makeGalleryItem(id: string, name: string, options?: {assetId?: string; entry?: FotosEntry}): FotosGalleryItem {
    return {
        id,
        name,
        asset: options?.assetId ? {id: options.assetId, filename: name, mediaType: 'photo', mediaSubtypes: [], width: 100, height: 100, duration: 0} : undefined,
        entry: options?.entry,
        owned: Boolean(options?.entry),
        shared: false,
        albums: [],
    };
}

describe('FotosLightboxQueue', () => {
    beforeEach(() => {
        clearFotosLightboxQueue();
    });

    it('keeps an indexed Local photo native-renderable and exportable beyond metadata pages', () => {
        const first = makeEntry('hash-first', 'First.jpg');
        const distant = makeEntry('hash-distant', 'Distant.jpg');
        const library: FotosGalleryLibrary = {...emptyFotosGallery, owned: [first, distant],
            localHashes: new Map([['native-first', first.contentHash], ['native-distant', distant.contentHash]])};
        const photos = mergeFotosMobileGallery([], library);
        setFotosLightboxQueue(photos);
        const session = resolveFotosLightboxSession(getFotosLightboxQueue(), {contentHash: distant.contentHash, assetId: 'native-distant'}, library);
        const selected = session.items[session.initialIndex];
        expect(selected.assetId).toBe('native-distant');
        expect(selected.contentHash).toBe(distant.contentHash);
        // Immutable original/share actions keep the exact admitted entry.
        expect(selected.entry).toBe(distant);
        expect(session.items.map(item => item.assetId)).toEqual(photos.map(item => item.localAssetId));
    });

    it('preserves local locators on direct deep links and gives an explicit current locator precedence', () => {
        const first = makeEntry('hash-first', 'First.jpg');
        const distant = makeEntry('hash-distant', 'Distant.jpg');
        const library: FotosGalleryLibrary = {...emptyFotosGallery, owned: [first, distant],
            localHashes: new Map([['native-first', first.contentHash], ['remembered', distant.contentHash]])};
        const session = resolveFotosLightboxSession([], {contentHash: distant.contentHash, assetId: 'current'}, library);
        expect(session.items[session.initialIndex].assetId).toBe('current');
        expect(session.items[0].assetId).toBe('native-first');
    });

    it('preserves filtered library order and resolves initial index by contentHash or assetId', () => {
        const entryA = makeEntry('hash-a', 'First.jpg');
        const entryC = makeEntry('hash-c', 'Third.jpg');
        const items: FotosGalleryItem[] = [
            makeGalleryItem('hash-a', 'First.jpg', {assetId: 'asset-1', entry: entryA}),
            makeGalleryItem('asset-2', 'Second.jpg', {assetId: 'asset-2'}),
            makeGalleryItem('hash-c', 'Third.jpg', {entry: entryC}),
        ];
        setFotosLightboxQueue(items);
        expect(getFotosLightboxQueue()).toHaveLength(3);

        const library: FotosGalleryLibrary = {
            ...emptyFotosGallery,
            owned: [entryA, entryC],
            localHashes: new Map([['asset-1', 'hash-a']]),
        };

        const byAsset = resolveFotosLightboxSession(
            getFotosLightboxQueue(),
            {contentHash: 'local', assetId: 'asset-2', title: 'Second.jpg'},
            library,
        );
        expect(byAsset.initialIndex).toBe(1);
        expect(byAsset.items.map(item => item.title)).toEqual(['First.jpg', 'Second.jpg', 'Third.jpg']);

        const byHash = resolveFotosLightboxSession(
            getFotosLightboxQueue(),
            {contentHash: 'hash-c'},
            library,
        );
        expect(byHash.initialIndex).toBe(2);
    });

    it('hydrates newly synced local assets from live library without losing swipe order', () => {
        const entryB = makeEntry('hash-b', 'SyncedSecond.jpg');
        setFotosLightboxQueue([
            makeGalleryItem('asset-1', 'First.jpg', {assetId: 'asset-1'}),
            makeGalleryItem('asset-2', 'Second.jpg', {assetId: 'asset-2'}),
        ]);

        const library: FotosGalleryLibrary = {
            ...emptyFotosGallery,
            owned: [entryB],
            localHashes: new Map([['asset-2', 'hash-b']]),
        };

        const session = resolveFotosLightboxSession(
            getFotosLightboxQueue(),
            {contentHash: 'local', assetId: 'asset-2'},
            library,
        );
        expect(session.initialIndex).toBe(1);
        expect(session.items[1].contentHash).toBe('hash-b');
        expect(session.items[1].entry).toBe(entryB);
    });

    it('falls back to owned and shared entries on direct deep-links and clamps indices safely', () => {
        const entry1 = makeEntry('hash-1', 'One.jpg');
        const entry2 = makeEntry('hash-2', 'Two.jpg');
        const library: FotosGalleryLibrary = {
            ...emptyFotosGallery,
            owned: [entry1],
            shared: [entry2],
        };

        const session = resolveFotosLightboxSession([], {contentHash: 'hash-2'}, library);
        expect(session.initialIndex).toBe(1);
        expect(session.items).toHaveLength(2);
        expect(clampLightboxIndex(-3, 2)).toBe(0);
        expect(clampLightboxIndex(99, 2)).toBe(1);
        expect(clampLightboxIndex(0, 0)).toBe(0);
    });
});
