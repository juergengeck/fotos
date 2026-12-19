import {describe, expect, it, vi} from 'vitest';
import {
    createFotosAlbumCollection,
    createFotosManualCollection,
} from '@refinio/fotos.core';
import {
    addCurrentPhotoToSharedCollection,
    buildFotosLightboxShareModel,
    formatAddPhotoToSharedCollectionNotice,
    formatShareRecipientsLabel,
    isFireTvPeer,
} from './FotosLightboxShare';

const OWNER = 'a'.repeat(64);
const FIRE_PEER = 'b'.repeat(64);
const FRIEND_PEER = 'c'.repeat(64);
const PHOTO_1 = '1'.repeat(64);
const PHOTO_2 = '2'.repeat(64);
const LIB_ID = 'd'.repeat(64);

describe('FotosLightboxShare', () => {
    it('detects Fire TV peers from instance metadata or display name', () => {
        expect(isFireTvPeer({id: FIRE_PEER, name: 'Living Room'}, [{platform: 'fire'}])).toBe(true);
        expect(isFireTvPeer({id: FIRE_PEER, name: 'Living Room'}, [{deviceModel: 'AFTKRT'}])).toBe(true);
        expect(isFireTvPeer({id: FIRE_PEER, name: 'Fotos Fire TV'})).toBe(true);
        expect(isFireTvPeer({id: FIRE_PEER, name: `fire-${'f'.repeat(32)}@device.fotos.one`})).toBe(true);
        expect(isFireTvPeer({id: FRIEND_PEER, name: 'Alice'}, [{platform: 'ios'}])).toBe(false);
    });

    it('partitions Fire TV shared, other shared, unshared editable, and read-only native collections', () => {
        const fireCollection = createFotosManualCollection({
            owner: OWNER,
            uuid: '11111111-1111-4111-8111-111111111111',
            name: 'Living Room',
            photoHashes: [PHOTO_1, PHOTO_2],
        });
        const friendCollection = createFotosManualCollection({
            owner: OWNER,
            uuid: '22222222-2222-4222-8222-222222222222',
            name: 'Weekend Trip',
            photoHashes: [PHOTO_2],
        });
        const unsharedCollection = createFotosManualCollection({
            owner: OWNER,
            uuid: '33333333-3333-4333-8333-333333333333',
            name: 'Favorites',
            photoHashes: [],
        });
        const nativeAlbum = createFotosAlbumCollection({
            owner: OWNER,
            libraryId: LIB_ID,
            albumId: 'apple-album-1',
            name: 'Camera Favorites',
            photoHashes: [PHOTO_1],
        });

        const model = buildFotosLightboxShareModel({
            ownerId: OWNER,
            collections: [fireCollection, friendCollection, unsharedCollection, nativeAlbum],
            currentContentHash: PHOTO_1,
            trustedPeers: [
                {id: FRIEND_PEER, name: 'Alice'},
                {id: FIRE_PEER, name: 'Fotos Fire TV'},
            ],
            sharedCollectionIdsByPeer: new Map([
                [FIRE_PEER, new Set([fireCollection.id, nativeAlbum.id])],
                [FRIEND_PEER, new Set([friendCollection.id])],
            ]),
            contactInstances: new Map([
                [FIRE_PEER, [{platform: 'fire', status: 'online'}]],
                [FRIEND_PEER, [{platform: 'ios', status: 'offline'}]],
            ]),
        });

        expect(model.fireTvPeers).toEqual([
            {id: FIRE_PEER, name: 'Fotos Fire TV', isFireTv: true, online: true},
        ]);
        expect(model.otherPeers).toEqual([
            {id: FRIEND_PEER, name: 'Alice', isFireTv: false, online: false},
        ]);
        expect(model.fireTvSharedCollections).toHaveLength(1);
        expect(model.fireTvSharedCollections[0]).toMatchObject({
            id: fireCollection.id,
            name: 'Living Room',
            photoCount: 2,
            containsCurrentPhoto: true,
            editable: true,
            sharedWithFireTv: true,
        });
        expect(model.otherSharedCollections).toHaveLength(1);
        expect(model.otherSharedCollections[0]).toMatchObject({
            id: friendCollection.id,
            name: 'Weekend Trip',
            containsCurrentPhoto: false,
            sharedWithFireTv: false,
        });
        expect(model.unsharedEditableCollections.map(c => c.name)).toEqual(['Favorites']);
        expect(model.readOnlySharedCollections.map(c => c.name)).toEqual(['Camera Favorites']);
        expect(formatShareRecipientsLabel(model.fireTvSharedCollections[0].recipients)).toBe('Fotos Fire TV');
    });

    it('adds an owned photo to a Fire TV shared collection and republishes with exclude-video-originals', async () => {
        const collection = createFotosManualCollection({
            owner: OWNER,
            uuid: '11111111-1111-4111-8111-111111111111',
            name: 'Living Room',
            photoHashes: [PHOTO_1],
        });
        const syncAssetById = vi.fn();
        const addPhotosToCollection = vi.fn(async () => ({
            collection,
            addedCount: 1,
            alreadyPresentCount: 0,
        }));
        const shareCollection = vi.fn(async () => {});

        const result = await addCurrentPhotoToSharedCollection(
            {syncAssetById, addPhotosToCollection, shareCollection},
            {
                ownedContentHash: PHOTO_1,
                target: {id: collection.id},
                recipients: [{id: FIRE_PEER, name: 'Fotos Fire TV', isFireTv: true, online: true}],
            },
        );

        expect(syncAssetById).not.toHaveBeenCalled();
        expect(addPhotosToCollection).toHaveBeenCalledWith([PHOTO_1], {id: collection.id});
        expect(shareCollection).toHaveBeenCalledWith(
            collection.id,
            FIRE_PEER,
            {snapshotBlobPolicy: 'exclude-video-originals'},
        );
        expect(result.added).toBe(true);
        expect(result.publishedPeers).toHaveLength(1);
        expect(result.failedPeers).toEqual([]);
        expect(formatAddPhotoToSharedCollectionNotice(result)).toBe(
            'Added to "Living Room" · Synced to Fotos Fire TV.',
        );
    });

    it('indexes a local-only asset before adding and creating a shared Fire TV collection', async () => {
        const created = createFotosManualCollection({
            owner: OWNER,
            uuid: '44444444-4444-4444-8444-444444444444',
            name: 'TV Wall',
            photoHashes: [PHOTO_2],
        });
        const syncAssetById = vi.fn(async () => ({
            syncedEntries: [{assetId: 'asset-42', contentHash: PHOTO_2}],
            deferredAssets: [],
            issues: [],
        }));
        const addPhotosToCollection = vi.fn(async () => ({
            collection: created,
            addedCount: 1,
            alreadyPresentCount: 0,
        }));
        const shareCollection = vi.fn(async () => {});

        const statuses: string[] = [];
        const result = await addCurrentPhotoToSharedCollection(
            {syncAssetById, addPhotosToCollection, shareCollection},
            {
                activeAssetId: 'asset-42',
                target: {name: 'TV Wall'},
                recipients: [{id: FIRE_PEER, name: 'Fotos Fire TV', isFireTv: true, online: true}],
                onStatus: status => statuses.push(status),
            },
        );

        expect(syncAssetById).toHaveBeenCalledWith('asset-42');
        expect(addPhotosToCollection).toHaveBeenCalledWith([PHOTO_2], {name: 'TV Wall'});
        expect(shareCollection).toHaveBeenCalledWith(
            created.id,
            FIRE_PEER,
            {
                snapshotBlobPolicy: 'exclude-video-originals',
                assetIdHints: {[PHOTO_2]: 'asset-42'},
            },
        );
        expect(result.contentHash).toBe(PHOTO_2);
        expect(statuses).toEqual([
            'Downloading & indexing photo…',
            'Creating collection…',
            'Syncing to Fotos Fire TV…',
        ]);
    });

    it('uses default snapshot blob policy for non-Fire-TV peers and reports partial failures', async () => {
        const collection = createFotosManualCollection({
            owner: OWNER,
            uuid: '22222222-2222-4222-8222-222222222222',
            name: 'Weekend Trip',
            photoHashes: [PHOTO_1],
        });
        const shareCollection = vi.fn(async (_collectionId: string, peerId: string) => {
            if (peerId === 'e'.repeat(64)) {
                throw new Error('Peer offline');
            }
        });

        const result = await addCurrentPhotoToSharedCollection(
            {
                syncAssetById: vi.fn(),
                addPhotosToCollection: vi.fn(async () => ({
                    collection,
                    addedCount: 1,
                    alreadyPresentCount: 0,
                })),
                shareCollection,
            },
            {
                ownedContentHash: PHOTO_1,
                target: {id: collection.id},
                recipients: [
                    {id: FRIEND_PEER, name: 'Alice', isFireTv: false, online: true},
                    {id: 'e'.repeat(64), name: 'Bob', isFireTv: false, online: false},
                ],
            },
        );

        expect(shareCollection).toHaveBeenCalledWith(collection.id, FRIEND_PEER, {});
        expect(result.publishedPeers).toHaveLength(1);
        expect(result.failedPeers).toHaveLength(1);
        expect(formatAddPhotoToSharedCollectionNotice(result)).toBe(
            'Added to "Weekend Trip" · Synced to Alice (1 failed).',
        );
    });

    it('surfaces clear error when a local-only asset is deferred in iCloud', async () => {
        await expect(
            addCurrentPhotoToSharedCollection(
                {
                    syncAssetById: vi.fn(async () => ({
                        syncedEntries: [],
                        deferredAssets: [{assetId: 'icloud-1'}],
                        issues: [],
                    })),
                    addPhotosToCollection: vi.fn(),
                    shareCollection: vi.fn(),
                },
                {
                    activeAssetId: 'icloud-1',
                    target: {id: 'col-1'},
                    recipients: [{id: FIRE_PEER, name: 'Fotos Fire TV', isFireTv: true, online: true}],
                },
            ),
        ).rejects.toThrow('iCloud');
    });
});
