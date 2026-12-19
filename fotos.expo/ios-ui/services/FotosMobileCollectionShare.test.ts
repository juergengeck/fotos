import {beforeEach, describe, expect, it, vi} from 'vitest';
import type {FotosCollection, FotosEntry, FotosManifest} from '@refinio/fotos.core';
import type {Person} from '@refinio/one.core/lib/recipes.js';
import type {SHA256Hash, SHA256IdHash} from '@refinio/one.core/lib/util/type-checks.js';
import {
    findAuthorizingCollectionScopeForContent,
    listFotosCollectionIdsSharedWithPeer,
    revokeFotosMobileCollectionForPeer,
    shareFotosMobileCollection,
} from './FotosMobileCollectionShare';

const mocks = vi.hoisted(() => ({
    read: vi.fn(),
    readByIdHash: vi.fn(),
    calcIdHash: vi.fn(async (obj: { $type$: string; id: string }) => `${obj.$type$}:${obj.id}`),
    publish: vi.fn(),
    commit: vi.fn(),
}));
vi.mock('@refinio/one.core/lib/storage-unversioned-objects.js', () => ({getObjectWithType: mocks.read}));
vi.mock('@refinio/one.core/lib/storage-versioned-objects.js', () => ({getObjectByIdHash: mocks.readByIdHash}));
vi.mock('@refinio/one.core/lib/util/object.js', () => ({calculateIdHashOfObj: mocks.calcIdHash}));
vi.mock('@refinio/one.models/lib/misc/Signature.js', () => ({sign: vi.fn()}));
vi.mock('@refinio/fotos.core/share-publication', () => ({
    createFotosSharePublicationDeps: vi.fn(() => ({})),
    grantFotosShareScopeToPerson: mocks.publish,
    commitFotosShareScope: mocks.commit,
}));

const owner = 'a'.repeat(64) as SHA256IdHash<Person>;
const previous = 'b'.repeat(64) as SHA256IdHash<Person>;
const recipient = 'c'.repeat(64) as SHA256IdHash<Person>;
const photo: FotosEntry = {
    $type$: 'FotosEntry', contentHash: 'd'.repeat(64), mime: 'image/jpeg', size: 12, streamId: 'album',
};
const collection: FotosCollection = {
    $type$: 'FotosCollection', id: 'summer', name: 'Summer', photoHashes: new Set([photo.contentHash]),
};
const entryHash = 'e'.repeat(64) as SHA256Hash<FotosEntry>;
const collectionHash = 'f'.repeat(64) as SHA256Hash<FotosCollection>;
const root: FotosManifest = {$type$: 'FotosManifest', id: `fotos:${owner}`, entries: new Set([entryHash]), collections: new Set([collectionHash])};

describe('mobile collection sharing', () => {
    beforeEach(() => {
        vi.resetAllMocks();
        mocks.read.mockImplementation(async hash => hash === entryHash ? photo : collection);
    });

    it('adds a recipient to the existing scoped grant using exact authorized entries', async () => {
        await shareFotosMobileCollection(owner, root, 'summer', recipient);
        expect(mocks.publish).toHaveBeenCalledExactlyOnceWith({
            issuer: owner, scope: {kind: 'collection', id: 'summer'}, scopeName: 'Summer', recipient, entryHashes: [entryHash],
        }, {});
    });

    it('does not publish a partial collection or a different owner root', async () => {
        await expect(shareFotosMobileCollection(owner, {...root, entries: new Set()}, 'summer', recipient))
            .rejects.toThrow('Some collection photos are unavailable');
        await expect(shareFotosMobileCollection(owner, {...root, id: `fotos:${previous}`}, 'summer', recipient))
            .rejects.toThrow('Your Fotos library changed');
        expect(mocks.publish).not.toHaveBeenCalled();
    });

    it('lists only collections with active share certificates for the target peer', async () => {
        mocks.readByIdHash.mockImplementation(async (idHash: string) => {
            if (idHash.endsWith(':collection:summer')) {
                return {obj: {$type$: 'FotosShareCertificate', status: 'active'}};
            }
            if (idHash.endsWith(':collection:winter')) {
                return {obj: {$type$: 'FotosShareCertificate', status: 'revoked', revokedAt: '2026-01-01', revocationReason: 'Removed'}};
            }
            throw Object.assign(new Error('missing'), {name: 'FileNotFoundError'});
        });
        const shared = await listFotosCollectionIdsSharedWithPeer(owner, ['summer', 'winter', 'spring'], recipient);
        expect([...shared]).toEqual(['summer']);
    });

    it('forwards the thin-receiver snapshot policy to the grant', async () => {
        await shareFotosMobileCollection(owner, root, 'summer', recipient,
            {snapshotBlobPolicy: 'exclude-video-originals'});
        expect(mocks.publish).toHaveBeenCalledExactlyOnceWith({
            issuer: owner, scope: {kind: 'collection', id: 'summer'}, scopeName: 'Summer', recipient, entryHashes: [entryHash],
            snapshotBlobPolicy: 'exclude-video-originals',
        }, {});
    });

    it('authorizes shared video content with a stable collection scope key', async () => {
        mocks.readByIdHash.mockImplementation(async (idHash: string) => {
            if (idHash.endsWith(':collection:summer')) {
                return {obj: {$type$: 'FotosShareCertificate', status: 'active'}};
            }
            throw Object.assign(new Error('missing'), {name: 'FileNotFoundError'});
        });
        const scope = await findAuthorizingCollectionScopeForContent(
            owner, root, photo.contentHash, recipient);
        expect(scope).toBe('collection:summer');
    });

    it('denies content outside every shared collection', async () => {
        mocks.readByIdHash.mockImplementation(async () => {
            throw Object.assign(new Error('missing'), {name: 'FileNotFoundError'});
        });
        await expect(findAuthorizingCollectionScopeForContent(
            owner, root, photo.contentHash, recipient)).resolves.toBeNull();
        await expect(findAuthorizingCollectionScopeForContent(
            owner, root, 'z'.repeat(64), recipient)).resolves.toBeNull();
    });

    it('revokes one peer while retaining other direct recipients from IdAccess', async () => {
        mocks.readByIdHash.mockResolvedValue({
            obj: {$type$: 'IdAccess', id: 'manifest-id', person: [previous, recipient], hashGroup: []},
        });
        await revokeFotosMobileCollectionForPeer(owner, root, 'summer', recipient);
        expect(mocks.commit).toHaveBeenCalledExactlyOnceWith({
            issuer: owner,
            scope: {kind: 'collection', id: 'summer'},
            scopeName: 'Summer',
            previousPersonIds: [previous, recipient],
            nextPersonIds: [previous],
            entryHashes: [entryHash],
            revocationReason: 'Collection removed from shared device',
        }, {});
    });

});
