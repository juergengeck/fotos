import {
    getOwnedFotosManifestId,
    projectFotosEntryReferences,
    type FotosCollection,
    type FotosEntry,
} from '@refinio/fotos.core';
import {projectReceivedFotosShares} from '@refinio/fotos.core/received-shares';
import {onChumImportBatch} from '@refinio/one.core/lib/chum-sync.js';
import {getObjectWithType} from '@refinio/one.core/lib/storage-unversioned-objects.js';
import {getObjectByIdHash, onVersionedObj} from '@refinio/one.core/lib/storage-versioned-objects.js';
import {calculateIdHashOfObj} from '@refinio/one.core/lib/util/object.js';
import type {Signature} from '@refinio/one.models/lib/recipes/SignatureRecipes.js';
import type Model from '../Model';
import type {FotosPhotoKitAsset} from './FotosPhotoKit';

export type FotosGalleryItem = {
    id: string;
    name: string;
    date?: string;
    asset?: FotosPhotoKitAsset;
    entry?: FotosEntry;
    owned: boolean;
    shared: boolean;
    albums: string[];
};

export type FotosGalleryLibrary = {
    owned: FotosEntry[];
    shared: FotosEntry[];
    collections: FotosCollection[];
    localHashes: ReadonlyMap<string, string>;
};

export const emptyFotosGallery: FotosGalleryLibrary = {
    owned: [], shared: [], collections: [], localHashes: new Map(),
};
interface ModelObjectCaches {
    entries: Map<string, FotosEntry>;
    collections: Map<string, FotosCollection>;
}

const galleryReads = new WeakMap<Model, Promise<FotosGalleryLibrary>>();
const ownedGalleryReads = new WeakMap<Model, Promise<Omit<FotosGalleryLibrary, 'shared'>>>();
const modelObjectCaches = new WeakMap<Model, ModelObjectCaches>();
const MAX_IMMUTABLE_CACHE_SIZE = 12000;

function getModelCaches(model: Model): ModelObjectCaches {
    let caches = modelObjectCaches.get(model);
    if (!caches) {
        caches = {entries: new Map(), collections: new Map()};
        modelObjectCaches.set(model, caches);
    }
    return caches;
}

function setBoundedCache<V>(cache: Map<string, V>, key: string, value: V): void {
    if (cache.size >= MAX_IMMUTABLE_CACHE_SIZE) {
        const oldest = cache.keys().next().value;
        if (oldest !== undefined) cache.delete(oldest);
    }
    cache.set(key, value);
}

async function readCachedEntry(cache: Map<string, FotosEntry>, hash: any): Promise<{hash: any; entry: FotosEntry}> {
    const key = String(hash);
    const cached = cache.get(key);
    if (cached) return {hash, entry: cached};
    const entry = await getObjectWithType(hash, 'FotosEntry');
    setBoundedCache(cache, key, entry);
    return {hash, entry};
}

async function readCachedCollection(cache: Map<string, FotosCollection>, hash: any): Promise<FotosCollection> {
    const key = String(hash);
    const cached = cache.get(key);
    if (cached) return cached;
    const collection = await getObjectWithType(hash, 'FotosCollection');
    setBoundedCache(cache, key, collection);
    return collection;
}

function isMissing(error: unknown): boolean {
    return error instanceof Error && error.name === 'FileNotFoundError';
}

async function readRefs<Hash, Object>(hashes: ReadonlySet<Hash> | undefined, read: (hash: Hash) => Promise<Object>): Promise<Object[]> {
    const refs = [...hashes ?? []];
    const objects: Object[] = [];
    for (let offset = 0; offset < refs.length; offset += 16) {
        const batch = await Promise.all(refs.slice(offset, offset + 16).map(async hash => {
            try {
                return await read(hash);
            } catch (error) {
                if (isMissing(error)) return undefined;
                throw error;
            }
        }));
        for (const object of batch) if (object !== undefined) objects.push(object);
    }
    return objects;
}

async function readOwnedGallery(owner: string, caches: ModelObjectCaches) {
    const id = getOwnedFotosManifestId(owner);
    const hash = await calculateIdHashOfObj({$type$: 'FotosManifest', id, entries: new Set()});
    try {
        const {obj} = await getObjectByIdHash(hash);
        if (obj.$type$ !== 'FotosManifest' || obj.id !== id) throw new Error('Invalid owner gallery manifest');
        const [owned, collections] = await Promise.all([
            readRefs(obj.entries, entryHash => readCachedEntry(caches.entries, entryHash)),
            readRefs(obj.collections, collectionHash => readCachedCollection(caches.collections, collectionHash)),
        ]);
        const byHash = new Map(owned.map(({hash, entry}) => [String(hash), entry]));
        const entries = projectFotosEntryReferences(owned).map(({entry, hashes}) => {
            const tags = new Set(hashes.flatMap(hash => [...byHash.get(hash)?.tags ?? []]));
            return tags.size ? {...entry, tags} : entry;
        });
        return {owned: entries, collections};
    } catch (error) {
        if (isMissing(error)) return {owned: [], collections: []};
        throw error;
    }
}

async function readSharedGallery(model: Model, owner: string): Promise<FotosEntry[]> {
    const trust = model.leuteModel.trust;
    await trust.refreshCaches();
    const scopes = await projectReceivedFotosShares(owner, signature =>
        trust.verifySignatureWithTrustedKeys(signature as Signature));
    return scopes.filter(scope => scope.status === 'active' && scope.verified).flatMap(scope => scope.entries);
}

export type FotosOwnedCollectionsSnapshot = {
    collections: FotosCollection[];
    coverEntries: FotosEntry[];
    localHashes: ReadonlyMap<string, string>;
    hasOwnedEntries: boolean;
};

const ownedCollectionsReads = new WeakMap<Model, Promise<FotosOwnedCollectionsSnapshot>>();

/**
 * Lightweight reader for collection-selection screens (e.g. Fire TV sharing).
 * Reads only the owned manifest's FotosCollection objects and at most one cover
 * FotosEntry per collection — avoiding scanning every FotosEntry in the library
 * or running readSharedGallery() / trust.refreshCaches().
 */
export function readOwnedFotosCollectionsFast(model: Model): Promise<FotosOwnedCollectionsSnapshot> {
    const pending = ownedCollectionsReads.get(model);
    if (pending) return pending;
    const read = loadOwnedCollectionsFast(model).finally(() => ownedCollectionsReads.delete(model));
    ownedCollectionsReads.set(model, read);
    return read;
}

async function loadOwnedCollectionsFast(model: Model): Promise<FotosOwnedCollectionsSnapshot> {
    const owner = model.ownerId;
    if (!owner) {
        return {collections: [], coverEntries: [], localHashes: new Map(), hasOwnedEntries: false};
    }
    const caches = getModelCaches(model);
    const id = getOwnedFotosManifestId(owner);
    const manifestIdHash = await calculateIdHashOfObj({$type$: 'FotosManifest', id, entries: new Set()});
    const localHashesPromise = model.fotosMediaLibrarySync?.getLocalPhotoHashes()
        ?? Promise.resolve(new Map<string, string>());

    let collections: FotosCollection[] = [];
    let ownedEntryHashes: ReadonlySet<any> = new Set();
    try {
        const {obj} = await getObjectByIdHash(manifestIdHash);
        if (obj.$type$ === 'FotosManifest' && obj.id === id) {
            ownedEntryHashes = obj.entries;
            collections = await readRefs(
                obj.collections,
                collectionHash => readCachedCollection(caches.collections, collectionHash),
            );
        }
    } catch (error) {
        if (!isMissing(error)) throw error;
    }

    const cachedByContentHash = new Map<string, FotosEntry>();
    for (const entry of caches.entries.values()) {
        if (!cachedByContentHash.has(entry.contentHash)) {
            cachedByContentHash.set(entry.contentHash, entry);
        }
    }

    const coverContentHashesToLoad = new Set<string>();
    const coverEntries: FotosEntry[] = [];
    const seenCoverHashes = new Set<string>();
    for (const collection of collections) {
        for (const contentHash of collection.photoHashes) {
            const cached = cachedByContentHash.get(contentHash);
            if (cached) {
                if (!seenCoverHashes.has(contentHash)) {
                    seenCoverHashes.add(contentHash);
                    coverEntries.push(cached);
                }
                break;
            }
            coverContentHashesToLoad.add(contentHash);
            break;
        }
    }

    const [loadedCovers, localHashes] = await Promise.all([
        Promise.all([...coverContentHashesToLoad].map(async contentHash => {
            try {
                const entryIdHash = await calculateIdHashOfObj({$type$: 'FotosEntry', contentHash});
                const stored = await getObjectByIdHash(entryIdHash as any);
                if (
                    stored?.obj?.$type$ === 'FotosEntry'
                    && stored.hash
                    && ownedEntryHashes.has(stored.hash)
                ) {
                    setBoundedCache(caches.entries, String(stored.hash), stored.obj);
                    return stored.obj;
                }
            } catch {
                // Entry may not be indexed locally yet; coverAssetId will still render.
            }
            return undefined;
        })),
        localHashesPromise,
    ]);

    for (const entry of loadedCovers) {
        if (entry && !seenCoverHashes.has(entry.contentHash)) {
            seenCoverHashes.add(entry.contentHash);
            coverEntries.push(entry);
        }
    }

    if (model.ownerId !== owner) {
        return {collections: [], coverEntries: [], localHashes: new Map(), hasOwnedEntries: false};
    }
    return {
        collections,
        coverEntries,
        localHashes,
        hasOwnedEntries: ownedEntryHashes.size > 0,
    };
}

export function readOwnedFotosMobileGallery(model: Model): Promise<Omit<FotosGalleryLibrary, 'shared'>> {
    const pending = ownedGalleryReads.get(model);
    if (pending) return pending;
    const read = loadOwnedGallery(model).finally(() => ownedGalleryReads.delete(model));
    ownedGalleryReads.set(model, read);
    return read;
}

async function loadOwnedGallery(model: Model): Promise<Omit<FotosGalleryLibrary, 'shared'>> {
    const owner = model.ownerId;
    if (!owner) return {owned: [], collections: [], localHashes: new Map()};
    const [owned, localHashes] = await Promise.all([
        readOwnedGallery(owner, getModelCaches(model)),
        model.fotosMediaLibrarySync?.getLocalPhotoHashes() ?? new Map<string, string>(),
    ]);
    if (model.ownerId !== owner) return {owned: [], collections: [], localHashes: new Map()};
    return {...owned, localHashes};
}

export function readFotosMobileGallery(model: Model): Promise<FotosGalleryLibrary> {
    const pending = galleryReads.get(model);
    if (pending) return pending;
    const read = loadGallery(model).finally(() => galleryReads.delete(model));
    galleryReads.set(model, read);
    return read;
}

async function loadGallery(model: Model): Promise<FotosGalleryLibrary> {
    const owner = model.ownerId;
    if (!owner) return emptyFotosGallery;
    const [owned, shared, localHashes] = await Promise.all([
        readOwnedGallery(owner, getModelCaches(model)),
        readSharedGallery(model, owner),
        model.fotosMediaLibrarySync?.getLocalPhotoHashes() ?? new Map<string, string>(),
    ]);
    if (model.ownerId !== owner) return emptyFotosGallery;
    return {...owned, shared, localHashes};
}

const shareAuthorizationTypes = new Set([
    'FotosShareManifest', 'FotosShareCertificateChain', 'FotosShareCertificate',
    'Signature', 'Profile', 'Person', 'Keys', 'TrustKeysCertificate',
]);
const localOwnedGalleryTypes = new Set(['FotosManifest']);
const remoteGalleryObjectTypes = new Set(['FotosManifest', 'FotosEntry', 'FotosCollection', 'FotosDeviceBook', 'FotosMediaVariant']);

export function observeFotosMobileGallery(
    refreshOwned: () => void,
    invalidateShared: () => void,
    refreshAll: () => void = refreshOwned,
): () => void {
    const stopLocal = onVersionedObj.addListener(({obj}) => {
        if (shareAuthorizationTypes.has(obj.$type$)) invalidateShared();
        else if (localOwnedGalleryTypes.has(obj.$type$)) refreshOwned();
    });
    const stopRemote = onChumImportBatch.addListener(({batch}) => {
        if (batch.imported.some(item => shareAuthorizationTypes.has(item.type))) {
            invalidateShared();
            return;
        }
        if (batch.imported.some(item => item.kind === 'blob' || remoteGalleryObjectTypes.has(item.type))) {
            refreshAll();
        }
    });
    return () => {
        stopLocal();
        stopRemote();
    };
}

export function mergeFotosMobileGallery(assets: readonly FotosPhotoKitAsset[], library: FotosGalleryLibrary): FotosGalleryItem[] {
    const albumsByHash = new Map<string, string[]>();
    for (const collection of library.collections) {
        for (const hash of collection.photoHashes) {
            const names = albumsByHash.get(hash) ?? [];
            if (!names.includes(collection.name)) names.push(collection.name);
            albumsByHash.set(hash, names);
        }
    }
    const items = new Map<string, FotosGalleryItem>();
    const ownedHashes = new Set(library.owned.map(entry => entry.contentHash));
    const sharedHashes = new Set(library.shared.map(entry => entry.contentHash));
    for (const entry of [...library.owned, ...library.shared]) {
        const id = entry.contentHash;
        if (items.has(id)) continue;
        items.set(id, {
            id, entry, name: entry.originalFilename ?? entry.sourcePath?.split('/').pop() ?? 'Photo',
            date: [entry.capturedAt, entry.exifDate, entry.updatedAt].find(date => date && Number.isFinite(Date.parse(date))),
            owned: ownedHashes.has(id), shared: sharedHashes.has(id), albums: albumsByHash.get(id) ?? [],
        });
    }
    for (const asset of assets) {
        const id = library.localHashes.get(asset.id) ?? asset.id;
        const current = items.get(id);
        if (current?.asset) continue;
        const date = asset.creationTime === undefined ? undefined : new Date(asset.creationTime).toISOString();
        items.set(id, current ? {...current, asset, date: current.date ?? date} : {
            id, asset, name: asset.filename,
            date,
            owned: false, shared: false, albums: [],
        });
    }
    return [...items.values()].sort((a, b) => (b.date ?? '').localeCompare(a.date ?? '') || a.id.localeCompare(b.id));
}
