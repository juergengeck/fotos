import {describe, expect, it} from 'vitest';
import type {FotosCollection, FotosEntry} from '@refinio/fotos.core';
import type {ReceivedFotosShareScope} from '@refinio/fotos.core/received-shares';
import {buildFotosSharingOverview} from './FotosSharingOverview';

function makeEntry(contentHash: string, overrides: Partial<FotosEntry> = {}): FotosEntry {
    return {
        $type$: 'FotosEntry',
        contentHash,
        streamId: contentHash,
        mime: 'image/jpeg',
        size: 120_000,
        originalFilename: `${contentHash.slice(0, 6)}.jpg`,
        ...overrides,
    };
}

function makeCollection(id: string, name: string, hashes: string[]): FotosCollection {
    return {
        $type$: 'FotosCollection',
        id,
        name,
        photoHashes: new Set(hashes),
    };
}

describe('buildFotosSharingOverview', () => {
    const peerTv = {id: '1'.repeat(64), name: 'Fotos Fire TV'};
    const peerAlice = {id: '2'.repeat(64), name: 'Alice'};

    it('projects both outbound shared collections and inbound received scopes using peer names and covers', () => {
        const dropboxHash = 'a'.repeat(64);
        const privateHash = 'b'.repeat(64);
        const aliceHash = 'c'.repeat(64);
        const dropboxEntry = makeEntry(dropboxHash, {originalFilename: 'vacation.jpg'});
        const aliceEntry = makeEntry(aliceHash, {
            originalFilename: 'dinner.jpg',
            folderPath: 'Summer Trip',
            thumb: 'd'.repeat(64) as any,
        });

        const receivedScope: ReceivedFotosShareScope = {
            certificateIdHash: 'cert-1',
            certificateHash: 'cert-hash-1',
            issuer: peerAlice.id,
            scope: {kind: 'collection', id: `fotos-gallery-collection:v1:${peerAlice.id}:uuid-1`},
            status: 'active',
            verified: true,
            photoCount: 1,
            entries: [aliceEntry],
            observedAt: 1000,
            issuedAt: '2026-12-01T10:00:00Z',
            revokedAt: null,
            revocationReason: null,
        };

        const overview = buildFotosSharingOverview({
            library: {
                owned: [dropboxEntry, makeEntry(privateHash)],
                shared: [aliceEntry],
                sharedScopes: [receivedScope],
                collections: [
                    makeCollection('col-dropbox', 'Dropbox', [dropboxHash]),
                    makeCollection('col-private', 'Private', [privateHash]),
                ],
                localHashes: new Map([['asset-dropbox', dropboxHash]]),
            },
            trustedPeers: [peerTv, peerAlice],
            sharedCollectionIdsByPeer: new Map([
                [peerTv.id, new Set(['col-dropbox'])],
            ]),
            nativeAlbums: new Map([
                ['col-dropbox', {assetCount: 20, coverAssetId: 'asset-dropbox'}],
            ]),
        });

        expect(overview.outbound).toHaveLength(1);
        expect(overview.outbound[0]).toMatchObject({
            id: 'col-dropbox',
            name: 'Dropbox',
            photoCount: 20,
            coverAssetId: 'asset-dropbox',
            subtitle: '20 photos · Shared with Fotos Fire TV',
            recipients: [{id: peerTv.id, name: 'Fotos Fire TV'}],
        });

        expect(overview.inbound).toHaveLength(1);
        expect(overview.inbound[0]).toMatchObject({
            id: 'cert-1',
            title: 'Summer Trip',
            issuerName: 'Alice',
            photoCount: 1,
            coverEntry: aliceEntry,
            subtitle: '1 photo · From Alice',
        });

        expect(overview.peers).toEqual([
            {id: peerTv.id, name: 'Fotos Fire TV', sharedCollectionCount: 1},
            {id: peerAlice.id, name: 'Alice', sharedCollectionCount: 0},
        ]);
    });

    it('filters both outbound and inbound shares by search query across names, peers, and photo metadata', () => {
        const dropboxHash = 'a'.repeat(64);
        const aliceHash = 'c'.repeat(64);
        const receivedScope: ReceivedFotosShareScope = {
            certificateIdHash: 'cert-1',
            certificateHash: 'cert-hash-1',
            issuer: peerAlice.id,
            scope: {kind: 'gallery', id: 'gallery'},
            status: 'active',
            verified: true,
            photoCount: 1,
            entries: [makeEntry(aliceHash, {originalFilename: 'mountains.jpg'})],
            observedAt: 1000,
            issuedAt: '2026-12-01T10:00:00Z',
            revokedAt: null,
            revocationReason: null,
        };

        const byPeer = buildFotosSharingOverview({
            library: {
                owned: [makeEntry(dropboxHash)],
                shared: receivedScope.entries,
                sharedScopes: [receivedScope],
                collections: [makeCollection('col-dropbox', 'Dropbox', [dropboxHash])],
                localHashes: new Map(),
            },
            trustedPeers: [peerTv, peerAlice],
            sharedCollectionIdsByPeer: new Map([[peerTv.id, new Set(['col-dropbox'])]]),
            search: 'alice',
        });

        expect(byPeer.outbound).toHaveLength(0);
        expect(byPeer.inbound).toHaveLength(1);
        expect(byPeer.inbound[0].title).toBe('Shared Library');

        const byCollection = buildFotosSharingOverview({
            library: {
                owned: [makeEntry(dropboxHash)],
                shared: receivedScope.entries,
                sharedScopes: [receivedScope],
                collections: [makeCollection('col-dropbox', 'Dropbox', [dropboxHash])],
                localHashes: new Map(),
            },
            trustedPeers: [peerTv, peerAlice],
            sharedCollectionIdsByPeer: new Map([[peerTv.id, new Set(['col-dropbox'])]]),
            search: 'dropbox',
        });

        expect(byCollection.outbound).toHaveLength(1);
        expect(byCollection.inbound).toHaveLength(0);
    });

    it('builds up to 8 newest-first preview thumbnails for outbound and inbound shared cards', () => {
        const entries = Array.from({length: 10}, (_, index) => {
            const hash = `${index.toString(16)}`.padStart(64, '0');
            return makeEntry(hash, {
                originalFilename: `photo-${index}.jpg`,
                capturedAt: `2026-12-${String(index + 1).padStart(2, '0')}T12:00:00Z`,
            });
        });
        const hashes = entries.map(entry => entry.contentHash);

        const overview = buildFotosSharingOverview({
            library: {
                owned: entries,
                shared: [],
                sharedScopes: [],
                collections: [makeCollection('col-trip', 'Trip', hashes)],
                localHashes: new Map([['asset-latest', hashes[9]]]),
            },
            trustedPeers: [peerTv],
            sharedCollectionIdsByPeer: new Map([[peerTv.id, new Set(['col-trip'])]]),
        });

        expect(overview.outbound).toHaveLength(1);
        expect(overview.outbound[0].previewItems).toHaveLength(8);
        expect(overview.outbound[0].previewItems[0]).toMatchObject({
            id: hashes[9],
            assetId: 'asset-latest',
            name: 'photo-9.jpg',
        });
        expect(overview.outbound[0].previewItems[7].id).toBe(hashes[2]);
    });
});
