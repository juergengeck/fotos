import {
    getOwnedFotosManifestId,
    projectFotosEntryReferences,
    type FotosCollection,
    type FotosEntry,
} from '@refinio/fotos.core';
import {
    projectReceivedFotosShares,
    type ReceivedFotosShareScope,
} from '@refinio/fotos.core/received-shares';
import {onChumImportBatch} from '@refinio/one.core/lib/chum-sync.js';
import {getObjectWithType} from '@refinio/one.core/lib/storage-unversioned-objects.js';
import {getObjectByIdHash, onVersionedObj} from '@refinio/one.core/lib/storage-versioned-objects.js';
import {calculateIdHashOfObj} from '@refinio/one.core/lib/util/object.js';
import type {Signature} from '@refinio/one.models/lib/recipes/SignatureRecipes.js';
import type Model from '../Model';
import type {FotosPhotoKitAsset} from './FotosPhotoKit';
import {
    readOwnedGalleryCache,
    writeOwnedGalleryCache,
    yieldToEventLoop,
    type OwnedGalleryCacheSnapshot,
} from './FotosStartupCache';

export type FotosGalleryItem = {
    id: string;
    name: string;
    date?: string;
    asset?: FotosPhotoKitAsset;
    /** Verified device locator; it does not assert current PHAsset metadata or bytes. */
    localAssetId?: string;
    entry?: FotosEntry;
    owned: boolean;
    shared: boolean;
    albums: string[];
};

export type FotosGalleryLibrary = {
    owned: FotosEntry[];
    shared: FotosEntry[];
    sharedScopes?: ReceivedFotosShareScope[];
    collections: FotosCollection[];
    localHashes: ReadonlyMap<string, string>;
};

export const emptyFotosGallery: FotosGalleryLibrary = {
    owned: [], shared: [], sharedScopes: [], collections: [], localHashes: new Map(),
};

/** Publish an owned refresh only when its immutable catalog inputs changed. */
export function reconcileFotosOwnedGallery(
    current: FotosGalleryLibrary,
    owned: Omit<FotosGalleryLibrary, 'shared' | 'sharedScopes'>,
    sharedStillAuthorized: boolean,
): FotosGalleryLibrary {
    if (current.owned === owned.owned && current.collections === owned.collections
        && current.localHashes === owned.localHashes
        && (sharedStillAuthorized || (!current.shared.length && !current.sharedScopes?.length))) return current;
    return {
        ...owned,
        shared: sharedStillAuthorized ? current.shared : [],
        sharedScopes: sharedStillAuthorized ? (current.sharedScopes ?? []) : [],
    };
}
interface ModelObjectCaches {
    entries: Map<string, FotosEntry>;
    collections: Map<string, FotosCollection>;
    diskHydratedOwners: Set<string>;
    lastOwner?: string;
    lastManifestHash?: string;
    lastProjected?: {owned: FotosEntry[]; collections: FotosCollection[]};
    /** Older snapshots may have been written before every child arrived. */
    restoredSnapshot?: OwnedGalleryCacheSnapshot;
}

const galleryReads = new WeakMap<Model, Promise<FotosGalleryLibrary>>();
const ownedGalleryReads = new WeakMap<Model, Promise<Omit<FotosGalleryLibrary, 'shared' | 'sharedScopes'>>>();
const modelObjectCaches = new WeakMap<Model, ModelObjectCaches>();
const MAX_IMMUTABLE_CACHE_SIZE = 12000;

function getModelCaches(model: Model): ModelObjectCaches {
    let caches = modelObjectCaches.get(model);
    if (!caches) {
        caches = {
            entries: new Map(),
            collections: new Map(),
            diskHydratedOwners: new Set(),
        };
        modelObjectCaches.set(model, caches);
    }
    return caches;
}

function hydrateModelCachesFromDisk(owner: string, caches: ModelObjectCaches) {
    if (caches.diskHydratedOwners.has(owner)) return null;
    caches.diskHydratedOwners.add(owner);
    const snapshot = readOwnedGalleryCache(owner);
    if (!snapshot) return null;
    for (const [key, entry] of Object.entries(snapshot.entriesByHash)) {
        setBoundedCache(caches.entries, key, entry);
    }
    for (const [key, collection] of Object.entries(snapshot.collectionsByHash)) {
        setBoundedCache(caches.collections, key, collection);
    }
    const projectedOwned: FotosEntry[] = [];
    for (const ref of snapshot.projectedRefs) {
        const base = snapshot.entriesByHash[ref.hash];
        if (!base) continue;
        projectedOwned.push(
            ref.mergedTags || ref.mergedVariants
                ? {
                    ...base,
                    ...(ref.mergedTags ? {tags: new Set(ref.mergedTags)} : {}),
                    ...(ref.mergedVariants ? {variants: new Set(ref.mergedVariants as any)} : {}),
                }
                : base,
        );
    }
    const collections: FotosCollection[] = [];
    for (const hash of snapshot.collectionHashes) {
        const collection = snapshot.collectionsByHash[hash];
        if (collection) collections.push(collection);
    }
    caches.lastOwner = owner;
    caches.lastManifestHash = snapshot.manifestHash;
    caches.lastProjected = {owned: projectedOwned, collections};
    caches.restoredSnapshot = snapshot;
    return snapshot;
}

function snapshotCoversManifest(
    snapshot: OwnedGalleryCacheSnapshot,
    manifest: {entries: ReadonlySet<unknown>; collections?: ReadonlySet<unknown>},
): boolean {
    const projectedContentHashes = new Set(snapshot.projectedRefs.map(ref => snapshot.entriesByHash[ref.hash]?.contentHash));
    const collectionHashes = new Set(snapshot.collectionHashes);
    return [...manifest.entries].every(hash => {
        const entry = snapshot.entriesByHash[String(hash)];
        return entry && projectedContentHashes.has(entry.contentHash);
    }) && [...manifest.collections ?? []].every(hash =>
        snapshot.collectionsByHash[String(hash)] && collectionHashes.has(String(hash)));
}

function setBoundedCache<V>(cache: Map<string, V>, key: string, value: V): void {
    if (cache.size >= MAX_IMMUTABLE_CACHE_SIZE) {
        const oldest = cache.keys().next().value;
        if (oldest !== undefined) cache.delete(oldest);
    }
    cache.set(key, value);
}

async function readCachedEntry(cache: Map<string, FotosEntry>, hash: any): Promise<{hash: any; entry: FotosEntry; fromCache: boolean}> {
    const key = String(hash);
    const cached = cache.get(key);
    if (cached) return {hash, entry: cached, fromCache: true};
    const entry = await getObjectWithType(hash, 'FotosEntry');
    setBoundedCache(cache, key, entry);
    return {hash, entry, fromCache: false};
}

async function readCachedCollection(cache: Map<string, FotosCollection>, hash: any): Promise<{value: FotosCollection; fromCache: boolean}> {
    const key = String(hash);
    const cached = cache.get(key);
    if (cached) return {value: cached, fromCache: true};
    const collection = await getObjectWithType(hash, 'FotosCollection');
    setBoundedCache(cache, key, collection);
    return {value: collection, fromCache: false};
}

function isMissing(error: unknown): boolean {
    return error instanceof Error && error.name === 'FileNotFoundError';
}

async function readRefs<Hash, Object>(
    hashes: ReadonlySet<Hash> | undefined,
    read: (hash: Hash) => Promise<{value: Object; fromCache: boolean}>,
): Promise<{objects: Object[]; diskReads: number; complete: boolean}> {
    const refs = [...hashes ?? []];
    const objects: Object[] = [];
    let diskReads = 0;
    for (let offset = 0; offset < refs.length; offset += 16) {
        let batchDiskReads = 0;
        const batch = await Promise.all(refs.slice(offset, offset + 16).map(async hash => {
            try {
                const res = await read(hash);
                if (!res.fromCache) batchDiskReads++;
                return res.value;
            } catch (error) {
                if (isMissing(error)) {
                    batchDiskReads++;
                    return undefined;
                }
                throw error;
            }
        }));
        diskReads += batchDiskReads;
        for (const object of batch) if (object !== undefined) objects.push(object);
        // Yield a macrotask after uncached JSI file reads so native PhotoKit callbacks,
        // React renders, and touch events never starve during cold hydration.
        if (batchDiskReads > 0 && offset + 16 < refs.length) {
            await yieldToEventLoop();
        }
    }
    return {objects, diskReads, complete: objects.length === refs.length};
}

async function readOwnedGallery(owner: string, caches: ModelObjectCaches) {
    const id = getOwnedFotosManifestId(owner);
    const hash = await calculateIdHashOfObj({$type$: 'FotosManifest', id, entries: new Set()});
    try {
        const stored = await getObjectByIdHash(hash);
        const obj = stored.obj;
        const manifestHash = String(stored.hash ?? '');
        if (obj.$type$ !== 'FotosManifest' || obj.id !== id) throw new Error('Invalid owner gallery manifest');

        hydrateModelCachesFromDisk(owner, caches);
        if (
            manifestHash
            && caches.lastOwner === owner
            && caches.lastManifestHash === manifestHash
            && caches.lastProjected
            && (!caches.restoredSnapshot || snapshotCoversManifest(caches.restoredSnapshot, obj))
        ) {
            // Validate restored snapshots once against the authoritative root,
            // then retain the O(1) complete-projection warm path.
            caches.restoredSnapshot = undefined;
            return caches.lastProjected;
        }

        const [ownedResult, collectionsResult] = await Promise.all([
            readRefs(obj.entries, async entryHash => {
                const res = await readCachedEntry(caches.entries, entryHash);
                return {value: {hash: res.hash, entry: res.entry}, fromCache: res.fromCache};
            }),
            readRefs(obj.collections, collectionHash => readCachedCollection(caches.collections, collectionHash)),
        ]);
        const owned = ownedResult.objects;
        const collections = collectionsResult.objects;
        const byHash = new Map(owned.map(({hash, entry}) => [String(hash), entry]));
        const projectedRefs: Array<{hash: string; mergedTags?: string[]; mergedVariants?: string[]}> = [];
        const entries = projectFotosEntryReferences(owned).map(({entry, hashes}) => {
            const tags = new Set(hashes.flatMap(hash => [...byHash.get(hash)?.tags ?? []]));
            const variants = new Set(hashes.flatMap(hash => [...byHash.get(hash)?.variants ?? []]));
            const baseHash = hashes[0];
            const baseTags = baseHash ? byHash.get(baseHash)?.tags : undefined;
            const baseVariants = baseHash ? byHash.get(baseHash)?.variants : undefined;
            const tagsDiffer = tags.size > 0 && (!baseTags || tags.size !== baseTags.size || [...tags].some(t => !baseTags.has(t)));
            const variantsDiffer = variants.size > 0 && (!baseVariants || variants.size !== baseVariants.size || [...variants].some(v => !baseVariants.has(v)));
            if (baseHash) {
                projectedRefs.push({
                    hash: baseHash,
                    ...(tagsDiffer ? {mergedTags: [...tags]} : {}),
                    ...(variantsDiffer ? {mergedVariants: [...variants]} : {}),
                });
            }
            return tags.size || variants.size
                ? {
                    ...entry,
                    ...(tags.size ? {tags} : {}),
                    ...(variants.size ? {variants} : {}),
                }
                : entry;
        });
        const projected = {owned: entries, collections};
        if (manifestHash && ownedResult.complete && collectionsResult.complete) {
            caches.lastOwner = owner;
            caches.lastManifestHash = manifestHash;
            caches.lastProjected = projected;
            caches.restoredSnapshot = undefined;
            const entriesByHash: Record<string, FotosEntry> = {};
            for (const {hash: entryHash, entry} of owned) {
                entriesByHash[String(entryHash)] = entry;
            }
            const collectionsByHash: Record<string, FotosCollection> = {};
            const collectionHashes: string[] = [];
            const collectionRefs = [...obj.collections ?? []];
            for (let index = 0; index < collections.length; index++) {
                const key = String(collectionRefs[index]);
                collectionsByHash[key] = collections[index];
                collectionHashes.push(key);
            }
            setTimeout(() => {
                writeOwnedGalleryCache({
                    v: 3,
                    owner,
                    manifestHash,
                    entriesByHash,
                    collectionsByHash,
                    projectedRefs,
                    collectionHashes,
                });
            }, 0);
        }
        return projected;
    } catch (error) {
        if (isMissing(error)) {
            return {owned: [], collections: []};
        }
        throw error;
    }
}

async function readSharedGallery(
    model: Model,
    owner: string,
): Promise<{shared: FotosEntry[]; sharedScopes: ReceivedFotosShareScope[]}> {
    const trust = model.leuteModel.trust;
    // TrustedKeysManager hydrates per-person lazily during verifySignatureWithTrustedKeys
    // and maintains live arrival listeners; do not wipe and rebuild all contact caches here.
    const scopes = await projectReceivedFotosShares(owner, signature =>
        trust.verifySignatureWithTrustedKeys(signature as Signature));
    const activeScopes = scopes.filter(scope => scope.status === 'active' && scope.verified);
    return {
        shared: activeScopes.flatMap(scope => scope.entries),
        sharedScopes: activeScopes,
    };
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
    hydrateModelCachesFromDisk(owner, caches);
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
            collections = (await readRefs(
                obj.collections,
                collectionHash => readCachedCollection(caches.collections, collectionHash),
            )).objects;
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

export function readOwnedFotosMobileGallery(model: Model): Promise<Omit<FotosGalleryLibrary, 'shared' | 'sharedScopes'>> {
    const pending = ownedGalleryReads.get(model);
    if (pending) return pending;
    const read = loadOwnedGallery(model).finally(() => ownedGalleryReads.delete(model));
    ownedGalleryReads.set(model, read);
    return read;
}

async function loadOwnedGallery(model: Model): Promise<Omit<FotosGalleryLibrary, 'shared' | 'sharedScopes'>> {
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
    const [owned, sharedResult, localHashes] = await Promise.all([
        readOwnedGallery(owner, getModelCaches(model)),
        readSharedGallery(model, owner),
        model.fotosMediaLibrarySync?.getLocalPhotoHashes() ?? new Map<string, string>(),
    ]);
    if (model.ownerId !== owner) return emptyFotosGallery;
    return {...owned, shared: sharedResult.shared, sharedScopes: sharedResult.sharedScopes, localHashes};
}

const shareAuthorizationTypes = new Set([
    'FotosShareManifest', 'FotosShareIndex', 'FotosShareCertificateChain', 'FotosShareCertificate',
    'Signature', 'Profile', 'Person', 'Keys', 'TrustKeysCertificate',
]);
const localOwnedGalleryTypes = new Set(['FotosManifest']);
const remoteGalleryObjectTypes = new Set(['FotosManifest', 'FotosEntry', 'FotosCollection', 'FotosDeviceBook', 'FotosMediaVariant']);

export function observeFotosMobileGallery(
    refreshOwned: () => void,
    invalidateShared: () => void,
    refreshAll: () => void = refreshOwned,
    options: {refreshOnBlobArrival?: boolean} = {},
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
        if (batch.imported.some(item => remoteGalleryObjectTypes.has(item.type)
            || (options.refreshOnBlobArrival !== false && item.kind === 'blob'))) {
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
    // The device locator index covers indexed photos beyond the currently read
    // native page. Keep those locators separate from current PhotoKit metadata.
    for (const [assetId, hash] of library.localHashes) {
        const current = items.get(hash);
        if (current && !current.localAssetId) items.set(hash, {...current, localAssetId: assetId});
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
    return [...items.values()].sort(compareFotosGalleryItems);
}

export function compareFotosGalleryItems(a: FotosGalleryItem, b: FotosGalleryItem): number {
    return (b.date ?? '').localeCompare(a.date ?? '') || a.id.localeCompare(b.id);
}

export function resolveFotosGalleryAssetId(item: {asset?: {id: string}; localAssetId?: string}): string | undefined {
    return item.asset?.id ?? item.localAssetId;
}

/** A replacement starts a new chain; subsequent native pages retain their predecessor. */
export interface FotosMobileGalleryAssetPage {
    assets: readonly FotosPhotoKitAsset[];
    previous?: FotosMobileGalleryAssetPage;
}

export interface FotosMobileGalleryProjection {
    items: FotosGalleryItem[];
    version: object;
    /** Present only when this is an incremental update of that exact snapshot. */
    previousVersion?: object;
    changed: readonly FotosGalleryItem[];
}

/**
 * Cache the verified entry/album projection across PhotoKit pages. Only incoming
 * assets are joined and sorted; unchanged entries and gallery items retain identity.
 * Library invalidation and native replacement intentionally rebuild the join.
 */
export class FotosMobileGalleryIndex {
    private library?: FotosGalleryLibrary;
    private page?: FotosMobileGalleryAssetPage;
    private snapshot?: FotosMobileGalleryProjection;
    private byId = new Map<string, FotosGalleryItem>();

    project(page: FotosMobileGalleryAssetPage | undefined, library: FotosGalleryLibrary): FotosMobileGalleryProjection {
        if (this.snapshot && this.page === page && this.library === library) return this.snapshot;
        const pages: FotosMobileGalleryAssetPage[] = [];
        let cursor = page;
        while (cursor && cursor !== this.page) {
            pages.push(cursor);
            cursor = cursor.previous;
        }
        if (!this.snapshot || this.library !== library || cursor !== this.page || !page) {
            const allPages: FotosMobileGalleryAssetPage[] = [];
            for (let current = page; current; current = current.previous) allPages.push(current);
            const assets = allPages.reverse().flatMap(current => current.assets);
            const items = mergeFotosMobileGallery(assets, library);
            this.byId = new Map(items.map(item => [item.id, item]));
            this.snapshot = {items, changed: items, version: {}};
        } else {
            const changed = new Map<string, FotosGalleryItem>();
            for (const currentPage of pages.reverse()) {
                for (const asset of currentPage.assets) {
                    const id = library.localHashes.get(asset.id) ?? asset.id;
                    const current = this.byId.get(id);
                    // The first native locator wins, including duplicates across pages.
                    if (current?.asset) continue;
                    const date = asset.creationTime === undefined ? undefined : new Date(asset.creationTime).toISOString();
                    const item: FotosGalleryItem = current
                        ? {...current, asset, date: current.date ?? date}
                        : {id, asset, name: asset.filename, date, owned: false, shared: false, albums: []};
                    this.byId.set(id, item);
                    changed.set(id, item);
                }
            }
            if (changed.size) {
                const incoming = [...changed.values()].sort(compareFotosGalleryItems);
                const previous = this.snapshot;
                const items: FotosGalleryItem[] = [];
                let incomingIndex = 0;
                for (const item of previous.items) {
                    if (changed.has(item.id)) continue;
                    while (incomingIndex < incoming.length && compareFotosGalleryItems(incoming[incomingIndex], item) < 0) {
                        items.push(incoming[incomingIndex++]);
                    }
                    items.push(item);
                }
                items.push(...incoming.slice(incomingIndex));
                this.snapshot = {items, previousVersion: previous.version, version: {}, changed: incoming};
            }
        }
        this.library = library;
        this.page = page;
        return this.snapshot;
    }
}
