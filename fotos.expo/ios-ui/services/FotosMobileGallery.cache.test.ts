import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import type {FotosCollection, FotosEntry} from '@refinio/fotos.core';
import type Model from '../Model';
import type {OwnedGalleryCacheSnapshot} from './FotosStartupCache';

const storage = vi.hoisted(() => ({
    readManifest: vi.fn(), readObject: vi.fn(), readCache: vi.fn(), writeCache: vi.fn(),
    remote: vi.fn(), local: vi.fn(), projectReceivedShares: vi.fn(),
}));
vi.mock('@refinio/one.core/lib/storage-unversioned-objects.js', () => ({getObjectWithType: storage.readObject}));
vi.mock('@refinio/one.core/lib/storage-versioned-objects.js', () => ({
    getObjectByIdHash: storage.readManifest, onVersionedObj: {addListener: storage.local},
}));
vi.mock('@refinio/one.core/lib/chum-sync.js', () => ({onChumImportBatch: {addListener: storage.remote}}));
vi.mock('@refinio/one.core/lib/util/object.js', () => ({
    calculateIdHashOfObj: async (obj: {$type$?: string; contentHash?: string}) =>
        obj.$type$ === 'FotosEntry' && obj.contentHash ? `entry-id:${obj.contentHash}` : 'manifest-id',
}));
vi.mock('@refinio/fotos.core/received-shares', () => ({
    listCertificateChainsFromShareIndexes: vi.fn(async () => []),
    projectReceivedFotosShares: storage.projectReceivedShares,
}));
vi.mock('./FotosStartupCache', async importOriginal => ({
    ...await importOriginal<typeof import('./FotosStartupCache')>(),
    readOwnedGalleryCache: storage.readCache, writeOwnedGalleryCache: storage.writeCache,
}));

import {getOwnedFotosManifestId} from '@refinio/fotos.core';
import {
    FotosMobileGalleryIndex,
    observeFotosMobileGallery,
    readFotosMobileGallery,
    readOwnedFotosCollectionsFast,
    readOwnedFotosMobileGallery,
    reconcileFotosOwnedGallery,
} from './FotosMobileGallery';
import {FotosMobileGalleryRowsIndex} from './FotosMobileGalleryRows';

const owner = 'a'.repeat(64);
const entry: FotosEntry = {$type$: 'FotosEntry', contentHash: 'b'.repeat(64), streamId: 'library', mime: 'image/jpeg', size: 42};
const secondEntry: FotosEntry = {...entry, contentHash: 'c'.repeat(64)};
const collection: FotosCollection = {$type$: 'FotosCollection', id: 'album', name: 'Late album', photoHashes: new Set([entry.contentHash])};

function model(): Model { return {ownerId: owner} as Model; }
function manifest(entries: string[], collections: string[] = []) {
    storage.readManifest.mockResolvedValue({hash: 'unchanged-exact-manifest', obj: {
        $type$: 'FotosManifest', id: getOwnedFotosManifestId(owner),
        entries: new Set(entries), collections: new Set(collections),
    }});
}
function serve(objects: Map<string, FotosEntry | FotosCollection>) {
    storage.readObject.mockImplementation(async (hash: string) => {
        const object = objects.get(hash);
        if (!object) throw Object.assign(new Error(`Missing ${hash}`), {name: 'FileNotFoundError'});
        return object;
    });
}
function snapshot(entriesByHash: Record<string, FotosEntry>, collectionsByHash: Record<string, FotosCollection> = {}): OwnedGalleryCacheSnapshot {
    return {v: 3, owner, manifestHash: 'unchanged-exact-manifest', entriesByHash, collectionsByHash,
        projectedRefs: Object.keys(entriesByHash).map(hash => ({hash})), collectionHashes: Object.keys(collectionsByHash)};
}

beforeEach(() => {
    vi.useFakeTimers();
    vi.resetAllMocks();
    storage.readCache.mockReturnValue(null);
    storage.projectReceivedShares.mockResolvedValue([]);
});
afterEach(() => { vi.useRealTimers(); });

describe('owned gallery exact-manifest cache completeness', () => {
    it('keeps a populated gallery projection idle across repeated unchanged owned-manifest refreshes', async () => {
        const entriesByHash = Object.fromEntries(Array.from({length: 10000}, (_, index) => [`ref-${index}`, {
            ...entry, contentHash: `photo-${index}`, capturedAt: new Date(Date.UTC(2026, 10, 1) - index * 3600000).toISOString(),
        }]));
        const refs = Object.keys(entriesByHash);
        manifest(refs);
        storage.readCache.mockReturnValue(snapshot(entriesByHash));
        const hashes = new Map(refs.map((ref, index) => [`native-${index}`, entriesByHash[ref].contentHash]));
        const current = {...model(), fotosMediaLibrarySync: {getLocalPhotoHashes: vi.fn(async () => hashes)}} as unknown as Model;
        const owned = await readOwnedFotosMobileGallery(current);
        const library = {...owned, shared: [], sharedScopes: []};
        const gallery = new FotosMobileGalleryIndex();
        const rows = new FotosMobileGalleryRowsIndex();
        const options = {filter: 'All' as const, search: ''};
        const projection = gallery.project(undefined, library);
        const grouped = rows.project(projection, options);

        for (let update = 0; update < 10; update++) {
            const refreshed = await readOwnedFotosMobileGallery(current);
            const next = reconcileFotosOwnedGallery(library, refreshed, true);
            expect(next).toBe(library);
            expect(gallery.project(undefined, next)).toBe(projection);
            expect(rows.project(projection, options)).toBe(grouped);
        }
        expect(storage.readManifest).toHaveBeenCalledTimes(11);
        expect(storage.readObject).not.toHaveBeenCalled();
        expect(storage.writeCache).not.toHaveBeenCalled();
    });

    it.each(['entry', 'collection', 'entry with additional variant refs'])(
        'shows available photos but retries a missing %s under the same exact manifest', async missing => {
            const lateEntry = missing === 'entry with additional variant refs'
                ? {...entry, variants: new Set(['late-variant' as any])} : secondEntry;
            manifest(['ready', 'late'], ['album']);
            const objects = new Map<string, FotosEntry | FotosCollection>([['ready', entry]]);
            if (missing === 'collection') objects.set('late', lateEntry);
            else objects.set('album', collection);
            serve(objects);
            const current = model();

            const partial = await readOwnedFotosMobileGallery(current);
            expect(partial.owned).toContainEqual(entry);
            await vi.runAllTimersAsync();
            expect(storage.writeCache).not.toHaveBeenCalled();

            objects.set('late', lateEntry);
            objects.set('album', collection);
            const complete = await readOwnedFotosMobileGallery(current);
            expect(complete.collections).toEqual([collection]);
            if (missing === 'entry with additional variant refs') {
                expect(complete.owned).toHaveLength(1);
                expect(complete.owned[0].variants).toEqual(new Set(['late-variant']));
            } else expect(complete.owned).toHaveLength(2);
            await vi.runAllTimersAsync();
            expect(storage.writeCache).toHaveBeenCalledOnce();

            const reads = storage.readObject.mock.calls.length;
            const warm = await readOwnedFotosMobileGallery(current);
            expect(warm.owned).toBe(complete.owned);
            expect(storage.readObject).toHaveBeenCalledTimes(reads);

            storage.readCache.mockReturnValue(storage.writeCache.mock.calls[0][0]);
            const reopened = await readOwnedFotosMobileGallery(model());
            expect(reopened.owned).toEqual(complete.owned);
            expect(storage.readObject).toHaveBeenCalledTimes(reads);
        },
    );

    it.each(['entry', 'collection'])(
        'repairs a previously persisted partial snapshot missing a manifest %s', async missing => {
            manifest(['ready', 'late'], ['album']);
            storage.readCache.mockReturnValue(snapshot(
                missing === 'entry' ? {ready: entry} : {ready: entry, late: secondEntry},
                missing === 'collection' ? {} : {album: collection},
            ));
            const objects = new Map<string, FotosEntry | FotosCollection>([['ready', entry]]);
            if (missing === 'entry') objects.set('album', collection);
            else objects.set('late', secondEntry);
            serve(objects);
            const current = model();
            await readOwnedFotosMobileGallery(current);
            await vi.runAllTimersAsync();
            expect(storage.writeCache).not.toHaveBeenCalled();

            // A restart while still incomplete must retain the same retry behavior.
            const restarted = model();
            await readOwnedFotosMobileGallery(restarted);
            objects.set('late', secondEntry);
            objects.set('album', collection);
            const complete = await readOwnedFotosMobileGallery(restarted);
            expect(complete.owned).toHaveLength(2);
            expect(complete.collections).toEqual([collection]);
            await vi.runAllTimersAsync();
            expect(storage.writeCache).toHaveBeenCalledOnce();
        },
    );

    it('reuses a complete cold snapshot without reading children', async () => {
        manifest(['ready'], ['album']);
        storage.readCache.mockReturnValue(snapshot({ready: entry}, {album: collection}));
        const result = await readOwnedFotosMobileGallery(model());
        expect(result.owned).toEqual([entry]);
        expect(result.collections).toEqual([collection]);
        expect(storage.readObject).not.toHaveBeenCalled();
    });

    it('validates a restored snapshot even when Select Collections hydrated it first', async () => {
        manifest(['ready', 'late'], ['album']);
        storage.readCache.mockReturnValue(snapshot({ready: entry}, {album: collection}));
        serve(new Map<string, FotosEntry | FotosCollection>([['ready', entry], ['late', secondEntry], ['album', collection]]));
        const current = model();
        expect((await readOwnedFotosCollectionsFast(current)).collections).toEqual([collection]);
        expect((await readOwnedFotosMobileGallery(current)).owned).toHaveLength(2);
        expect(storage.readCache).toHaveBeenCalledOnce();
        expect(storage.readObject).toHaveBeenCalledExactlyOnceWith('late', 'FotosEntry');
    });

    it('refreshes for late entry, collection, variant and BLOB arrivals', () => {
        const refresh = vi.fn();
        storage.local.mockReturnValue(vi.fn());
        storage.remote.mockReturnValue(vi.fn());
        observeFotosMobileGallery(vi.fn(), vi.fn(), refresh);
        const arrival = storage.remote.mock.calls[0][0];
        for (const type of ['FotosEntry', 'FotosCollection', 'FotosMediaVariant']) {
            arrival({batch: {imported: [{kind: 'versioned', type}]}});
        }
        arrival({batch: {imported: [{kind: 'blob', type: 'BLOB'}]}});
        expect(refresh).toHaveBeenCalledTimes(4);
    });

    it('lets grids skip raw BLOB-only batches while retaining late catalog and authorization updates', () => {
        const refresh = vi.fn();
        const invalidate = vi.fn();
        storage.local.mockReturnValue(vi.fn());
        storage.remote.mockReturnValue(vi.fn());
        observeFotosMobileGallery(vi.fn(), invalidate, refresh, {refreshOnBlobArrival: false});
        const arrival = storage.remote.mock.calls[0][0];
        arrival({batch: {imported: [{kind: 'blob', type: 'BLOB'}]}});
        expect(refresh).not.toHaveBeenCalled();
        for (const type of ['FotosEntry', 'FotosCollection', 'FotosMediaVariant', 'FotosManifest']) {
            arrival({batch: {imported: [{kind: 'blob', type: 'BLOB'}, {kind: 'versioned', type}]}});
        }
        expect(refresh).toHaveBeenCalledTimes(4);
        arrival({batch: {imported: [{kind: 'blob', type: 'BLOB'}, {kind: 'versioned', type: 'FotosShareCertificateChain'}]}});
        expect(invalidate).toHaveBeenCalledOnce();
        expect(refresh).toHaveBeenCalledTimes(4);
    });

    it('coalesces concurrent owned and full gallery reads without double-reading entries', async () => {
        manifest(['ready', 'second'], ['album']);
        serve(new Map<string, FotosEntry | FotosCollection>([
            ['ready', entry],
            ['second', secondEntry],
            ['album', collection],
        ]));
        const current = {
            ownerId: owner,
            leuteModel: {trust: {verifySignatureWithTrustedKeys: vi.fn(async () => true)}},
        } as unknown as Model;

        const [owned, full] = await Promise.all([
            readOwnedFotosMobileGallery(current),
            readFotosMobileGallery(current),
        ]);

        expect(owned.owned).toHaveLength(2);
        expect(full.owned).toBe(owned.owned);
        expect(full.collections).toBe(owned.collections);
        expect(storage.readObject).toHaveBeenCalledTimes(3);
    });

    it('preloads album entries progressively on cold large libraries without double-reading them', async () => {
        const entryRefs = Array.from({length: 80}, (_, index) => `entry-ref-${index}`);
        const albumEntry: FotosEntry = {...entry, contentHash: 'album-photo-0'};
        const objects = new Map<string, FotosEntry | FotosCollection>();
        for (let index = 0; index < entryRefs.length; index++) {
            const ref = entryRefs[index];
            objects.set(ref, index === 0 ? albumEntry : {...entry, contentHash: `photo-${index}`});
        }
        const album: FotosCollection = {
            $type$: 'FotosCollection',
            id: 'vacation',
            name: 'Vacation',
            photoHashes: new Set([albumEntry.contentHash]),
        };
        objects.set('album-ref', album);

        storage.readManifest.mockImplementation(async (idHash: string) => {
            if (idHash === 'manifest-id') {
                return {
                    hash: 'cold-large-manifest',
                    obj: {
                        $type$: 'FotosManifest',
                        id: getOwnedFotosManifestId(owner),
                        entries: new Set(entryRefs),
                        collections: new Set(['album-ref']),
                    },
                };
            }
            if (idHash === `entry-id:${albumEntry.contentHash}`) {
                return {hash: 'entry-ref-0', obj: albumEntry};
            }
            throw Object.assign(new Error(`Missing ${idHash}`), {name: 'FileNotFoundError'});
        });
        serve(objects);

        const partials: Array<{ownedCount: number; collectionCount: number}> = [];
        const result = await readOwnedFotosMobileGallery(model(), partial => {
            partials.push({ownedCount: partial.owned.length, collectionCount: partial.collections.length});
        });

        expect(partials.length).toBeGreaterThanOrEqual(1);
        expect(partials[0]).toEqual({ownedCount: 1, collectionCount: 1});
        expect(result.owned).toHaveLength(80);
        expect(result.collections).toEqual([album]);
        // entry-ref-0 was cached by the album pre-pass so getObjectWithType never reads it again.
        const entryReads = storage.readObject.mock.calls.filter(([hash]) => hash === 'entry-ref-0');
        expect(entryReads).toHaveLength(0);
    });

    it('emits owned albums before slow device locator hydration resolves', async () => {
        manifest(['ready'], ['album']);
        serve(new Map<string, FotosEntry | FotosCollection>([['ready', entry], ['album', collection]]));
        let resolveLocators!: (value: ReadonlyMap<string, string>) => void;
        const locatorsPromise = new Promise<ReadonlyMap<string, string>>(resolve => {
            resolveLocators = resolve;
        });
        const current = {
            ownerId: owner,
            fotosMediaLibrarySync: {
                getCachedLocalPhotoHashes: () => undefined,
                getLocalPhotoHashes: () => locatorsPromise,
            },
        } as unknown as Model;

        const partials: Array<{owned: FotosEntry[]; collections: FotosCollection[]; localHashes: ReadonlyMap<string, string>}> = [];
        const pending = readOwnedFotosMobileGallery(current, partial => partials.push(partial));

        await vi.waitFor(() => expect(partials).toHaveLength(1));
        expect(partials[0].owned).toEqual([entry]);
        expect(partials[0].collections).toEqual([collection]);
        expect(partials[0].localHashes.size).toBe(0);

        const resolvedMap = new Map([['asset-1', entry.contentHash]]);
        resolveLocators(resolvedMap);
        const complete = await pending;
        expect(complete.localHashes).toBe(resolvedMap);
    });

    it('reuses cached FotosEntry objects across repeated shared gallery reads', async () => {
        manifest(['ready']);
        serve(new Map<string, FotosEntry | FotosCollection>([['ready', entry], ['shared-ref', secondEntry]]));
        storage.projectReceivedShares.mockImplementation(async (_subject, _verify, deps) => {
            const sharedEntry = await deps.getEntry('shared-ref');
            return [{
                certificateIdHash: 'cert-id',
                certificateHash: 'cert-hash',
                issuer: 'f'.repeat(64),
                scope: {kind: 'collection', id: 'shared-album'},
                status: 'active',
                verified: true,
                photoCount: 1,
                entries: [sharedEntry],
                observedAt: 1,
                issuedAt: null,
                revokedAt: null,
                revocationReason: null,
            }];
        });
        const current = {
            ownerId: owner,
            leuteModel: {trust: {verifySignatureWithTrustedKeys: vi.fn(async () => true)}},
        } as unknown as Model;

        const first = await readFotosMobileGallery(current);
        const second = await readFotosMobileGallery(current);
        expect(first.shared).toEqual([secondEntry]);
        expect(second.shared).toEqual([secondEntry]);
        const sharedReads = storage.readObject.mock.calls.filter(([hash]) => hash === 'shared-ref');
        expect(sharedReads).toHaveLength(1);
    });
});
