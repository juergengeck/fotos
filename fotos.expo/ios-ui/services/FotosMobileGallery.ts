import {
    buildFotosShareManifestId,
    getOwnedFotosManifestId,
    projectFotosEntryReferences,
    type FotosCollection,
    type FotosEntry,
    type FotosShareCertificate,
    type FotosShareCertificateChain,
    type FotosShareManifest,
} from '@refinio/fotos.core';
import {
    listCertificateChainsFromShareIndexes,
    projectReceivedFotosShares,
    type ReceivedFotosShareProjectionDeps,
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
    createEventLoopYielder,
    readOwnedGalleryCache,
    writeOwnedGalleryCache,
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
    shareChains: Map<string, FotosShareCertificateChain>;
    shareCertificates: Map<string, FotosShareCertificate>;
    shareSignatures: Map<string, unknown>;
    certificateIdHashes: Map<string, string>;
    diskHydratedOwners: Set<string>;
    lastOwner?: string;
    lastManifestHash?: string;
    lastProjected?: {owned: FotosEntry[]; collections: FotosCollection[]};
    /** Older snapshots may have been written before every child arrived. */
    restoredSnapshot?: OwnedGalleryCacheSnapshot;
    cacheWriteTimer?: ReturnType<typeof setTimeout>;
}

type OwnedGalleryProjection = {owned: FotosEntry[]; collections: FotosCollection[]};
type OwnedGalleryWithLocators = Omit<FotosGalleryLibrary, 'shared' | 'sharedScopes'>;

interface InFlightOwnedManifestRead {
    promise: Promise<OwnedGalleryProjection>;
    listeners: Set<(partial: OwnedGalleryProjection) => void>;
}

interface InFlightOwnedGalleryRead {
    promise: Promise<OwnedGalleryWithLocators>;
    listeners: Set<(partial: OwnedGalleryWithLocators) => void>;
}

const galleryReads = new WeakMap<Model, Promise<FotosGalleryLibrary>>();
const ownedManifestReads = new WeakMap<Model, InFlightOwnedManifestRead>();
const ownedGalleryReads = new WeakMap<Model, InFlightOwnedGalleryRead>();
const modelObjectCaches = new WeakMap<Model, ModelObjectCaches>();
const MAX_IMMUTABLE_CACHE_SIZE = 50_000;
const READ_REFS_BATCH_SIZE = 64;
const COLD_ALBUM_PRELOAD_ENTRY_THRESHOLD = 64;
const COLD_ALBUM_PRELOAD_LIMIT = 240;

function getModelCaches(model: Model): ModelObjectCaches {
    let caches = modelObjectCaches.get(model);
    if (!caches) {
        caches = {
            entries: new Map(),
            collections: new Map(),
            shareChains: new Map(),
            shareCertificates: new Map(),
            shareSignatures: new Map(),
            certificateIdHashes: new Map(),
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

async function readCachedImmutable<T>(cache: Map<string, T>, hash: any, expectedType?: string): Promise<T> {
    const key = String(hash);
    const cached = cache.get(key);
    if (cached !== undefined) return cached;
    const value = expectedType
        ? await getObjectWithType(hash, expectedType as any)
        : await getObjectWithType(hash);
    setBoundedCache(cache, key, value as T);
    return value as T;
}

function isMissing(error: unknown): boolean {
    return error instanceof Error && error.name === 'FileNotFoundError';
}

async function readRefs<Hash, Object>(
    hashes: ReadonlySet<Hash> | undefined,
    read: (hash: Hash) => Promise<{value: Object; fromCache: boolean}>,
    peek?: (hash: Hash) => Object | undefined,
): Promise<{objects: Object[]; diskReads: number; complete: boolean}> {
    const refs = [...hashes ?? []];
    const objects: Object[] = [];
    const uncached: Array<{index: number; hash: Hash}> = [];
    if (peek) {
        for (let index = 0; index < refs.length; index++) {
            const cached = peek(refs[index]);
            if (cached !== undefined) {
                objects.push(cached);
            } else {
                objects.push(undefined as unknown as Object);
                uncached.push({index, hash: refs[index]});
            }
        }
        if (uncached.length === 0) {
            return {objects, diskReads: 0, complete: true};
        }
        const maybeYield = createEventLoopYielder();
        let diskReads = 0;
        let missingCount = 0;
        for (let offset = 0; offset < uncached.length; offset += READ_REFS_BATCH_SIZE) {
            const slice = uncached.slice(offset, offset + READ_REFS_BATCH_SIZE);
            const batch = await Promise.all(slice.map(async item => {
                try {
                    const res = await read(item.hash);
                    if (!res.fromCache) diskReads++;
                    return {index: item.index, value: res.value as Object | undefined};
                } catch (error) {
                    if (isMissing(error)) {
                        diskReads++;
                        return {index: item.index, value: undefined};
                    }
                    throw error;
                }
            }));
            for (const result of batch) {
                if (result.value !== undefined) objects[result.index] = result.value;
                else missingCount++;
            }
            if (offset + READ_REFS_BATCH_SIZE < uncached.length) {
                await maybeYield();
            }
        }
        if (missingCount === 0) {
            return {objects, diskReads, complete: true};
        }
        const compacted = objects.filter((object): object is Object => object !== undefined);
        return {objects: compacted, diskReads, complete: compacted.length === refs.length};
    }

    const maybeYield = createEventLoopYielder();
    let diskReads = 0;
    for (let offset = 0; offset < refs.length; offset += READ_REFS_BATCH_SIZE) {
        let batchDiskReads = 0;
        const batch = await Promise.all(refs.slice(offset, offset + READ_REFS_BATCH_SIZE).map(async hash => {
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
        if (batchDiskReads > 0 && offset + READ_REFS_BATCH_SIZE < refs.length) {
            await maybeYield();
        }
    }
    return {objects, diskReads, complete: objects.length === refs.length};
}

function countUncachedUpTo(hashes: ReadonlySet<unknown>, cache: ReadonlyMap<string, unknown>, limit: number): number {
    let missing = 0;
    for (const hash of hashes) {
        if (!cache.has(String(hash))) {
            missing++;
            if (missing >= limit) return missing;
        }
    }
    return missing;
}

async function preloadAlbumEntriesForColdRead(
    collections: readonly FotosCollection[],
    ownedEntryHashes: ReadonlySet<any>,
    caches: ModelObjectCaches,
): Promise<FotosEntry[]> {
    const cachedByContentHash = new Map<string, FotosEntry>();
    for (const entry of caches.entries.values()) {
        if (!cachedByContentHash.has(entry.contentHash)) {
            cachedByContentHash.set(entry.contentHash, entry);
        }
    }
    const targetHashes: string[] = [];
    const seen = new Set<string>();
    for (const collection of collections) {
        for (const contentHash of collection.photoHashes) {
            if (seen.has(contentHash)) continue;
            seen.add(contentHash);
            targetHashes.push(contentHash);
            if (targetHashes.length >= COLD_ALBUM_PRELOAD_LIMIT) break;
        }
        if (targetHashes.length >= COLD_ALBUM_PRELOAD_LIMIT) break;
    }

    const entries: FotosEntry[] = [];
    const missingHashes: string[] = [];
    for (const contentHash of targetHashes) {
        const cached = cachedByContentHash.get(contentHash);
        if (cached) entries.push(cached);
        else missingHashes.push(contentHash);
    }

    const maybeYield = createEventLoopYielder();
    for (let offset = 0; offset < missingHashes.length; offset += 32) {
        const slice = missingHashes.slice(offset, offset + 32);
        const batch = await Promise.all(slice.map(async contentHash => {
            try {
                const entryIdHash = await calculateIdHashOfObj({$type$: 'FotosEntry', contentHash});
                const stored = await getObjectByIdHash(entryIdHash as any);
                if (
                    stored?.obj?.$type$ === 'FotosEntry'
                    && stored.hash
                    && ownedEntryHashes.has(stored.hash)
                ) {
                    setBoundedCache(caches.entries, String(stored.hash), stored.obj);
                    return stored.obj as FotosEntry;
                }
            } catch {
                // Full manifest scan will resolve any entries not reachable by latest ID head.
            }
            return undefined;
        }));
        for (const entry of batch) {
            if (entry) entries.push(entry);
        }
        if (offset + 32 < missingHashes.length) {
            await maybeYield();
        }
    }
    return entries;
}

async function readOwnedGallery(
    owner: string,
    caches: ModelObjectCaches,
    partialSink?: {emit: (partial: OwnedGalleryProjection) => void; hasListeners: () => boolean},
): Promise<OwnedGalleryProjection> {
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

        // Publish the warm owned projection immediately (stale-while-revalidate)
        // when the manifest only advanced by a delta since the last cached snapshot.
        const wantPartial = Boolean(partialSink?.hasListeners());
        const hasWarmStale = Boolean(
            wantPartial
            && caches.lastOwner === owner
            && caches.lastProjected
            && (caches.lastProjected.owned.length > 0 || caches.lastProjected.collections.length > 0),
        );
        if (hasWarmStale) {
            partialSink!.emit(caches.lastProjected!);
        }

        let collectionsResult: {objects: FotosCollection[]; diskReads: number; complete: boolean} | undefined;
        const readCollections = () => readRefs(
            obj.collections,
            collectionHash => readCachedCollection(caches.collections, collectionHash),
            collectionHash => caches.collections.get(String(collectionHash)),
        );

        // On a cold read of a large library, resolve collections and their album photos
        // first so the Albums filter renders immediately instead of waiting on every photo.
        if (
            wantPartial
            && !hasWarmStale
            && (obj.collections?.size ?? 0) > 0
            && obj.entries.size > COLD_ALBUM_PRELOAD_ENTRY_THRESHOLD
            && countUncachedUpTo(obj.entries, caches.entries, COLD_ALBUM_PRELOAD_ENTRY_THRESHOLD + 1) > COLD_ALBUM_PRELOAD_ENTRY_THRESHOLD
        ) {
            collectionsResult = await readCollections();
            if (collectionsResult.objects.length > 0) {
                const preloadedAlbumEntries = await preloadAlbumEntriesForColdRead(
                    collectionsResult.objects,
                    obj.entries,
                    caches,
                );
                if (preloadedAlbumEntries.length > 0 && partialSink?.hasListeners()) {
                    partialSink.emit({owned: preloadedAlbumEntries, collections: collectionsResult.objects});
                }
            }
        }

        const [ownedResult, resolvedCollections] = await Promise.all([
            readRefs(
                obj.entries,
                async entryHash => {
                    const res = await readCachedEntry(caches.entries, entryHash);
                    return {value: {hash: res.hash, entry: res.entry}, fromCache: res.fromCache};
                },
                entryHash => {
                    const cached = caches.entries.get(String(entryHash));
                    return cached ? {hash: entryHash, entry: cached} : undefined;
                },
            ),
            collectionsResult ? Promise.resolve(collectionsResult) : readCollections(),
        ]);
        collectionsResult = resolvedCollections;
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
            if (caches.cacheWriteTimer !== undefined) {
                clearTimeout(caches.cacheWriteTimer);
            }
            const nextSnapshot: OwnedGalleryCacheSnapshot = {
                v: 3,
                owner,
                manifestHash,
                entriesByHash,
                collectionsByHash,
                projectedRefs,
                collectionHashes,
            };
            caches.cacheWriteTimer = setTimeout(() => {
                caches.cacheWriteTimer = undefined;
                writeOwnedGalleryCache(nextSnapshot);
            }, 1000);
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
    const caches = getModelCaches(model);
    const deps: ReceivedFotosShareProjectionDeps = {
        listLatestCertificateChains: subject => listCertificateChainsFromShareIndexes(subject),
        getEntry: async hash => (await readCachedEntry(caches.entries, hash)).entry,
        getCertificateChain: hash => readCachedImmutable(caches.shareChains, hash) as Promise<FotosShareCertificateChain>,
        getCertificate: hash => readCachedImmutable(caches.shareCertificates, hash) as Promise<FotosShareCertificate>,
        getManifest: async (issuer, scope) => {
            const id = buildFotosShareManifestId(issuer, scope);
            const idHash = await calculateIdHashOfObj({$type$: 'FotosShareManifest', id});
            return (await getObjectByIdHash(idHash as any)).obj as FotosShareManifest;
        },
        certificateIdHash: async certificate => {
            const cached = caches.certificateIdHashes.get(certificate.id);
            if (cached) return cached;
            const idHash = String(await calculateIdHashOfObj({
                $type$: 'FotosShareCertificate',
                id: certificate.id,
            }));
            setBoundedCache(caches.certificateIdHashes, certificate.id, idHash);
            return idHash;
        },
        getCertificateSignature: hash => readCachedImmutable(caches.shareSignatures, hash),
    };
    // TrustedKeysManager hydrates per-person lazily during verifySignatureWithTrustedKeys
    // and maintains live arrival listeners; do not wipe and rebuild all contact caches here.
    const scopes = await projectReceivedFotosShares(owner, signature =>
        trust.verifySignatureWithTrustedKeys(signature as Signature), deps);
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

function readOwnedManifestCoalesced(
    model: Model,
    owner: string,
    onPartial?: (partial: OwnedGalleryProjection) => void,
): Promise<OwnedGalleryProjection> {
    const pending = ownedManifestReads.get(model);
    if (pending) {
        if (onPartial) pending.listeners.add(onPartial);
        return pending.promise;
    }
    const listeners = new Set<(partial: OwnedGalleryProjection) => void>();
    if (onPartial) listeners.add(onPartial);
    const emitPartial = (partial: OwnedGalleryProjection) => {
        for (const listener of listeners) listener(partial);
    };
    const promise = readOwnedGallery(
        owner,
        getModelCaches(model),
        {
            emit: emitPartial,
            hasListeners: () => listeners.size > 0,
        },
    ).finally(() => ownedManifestReads.delete(model));
    ownedManifestReads.set(model, {promise, listeners});
    return promise;
}

export function readOwnedFotosMobileGallery(
    model: Model,
    onPartial?: (partial: OwnedGalleryWithLocators) => void,
): Promise<OwnedGalleryWithLocators> {
    const pending = ownedGalleryReads.get(model);
    if (pending) {
        if (onPartial) pending.listeners.add(onPartial);
        return pending.promise;
    }
    const listeners = new Set<(partial: OwnedGalleryWithLocators) => void>();
    if (onPartial) listeners.add(onPartial);
    const emitPartial = (partial: OwnedGalleryWithLocators) => {
        for (const listener of listeners) listener(partial);
    };
    const promise = loadOwnedGallery(
        model,
        partial => {
            if (listeners.size > 0) emitPartial(partial);
        },
    ).finally(() => ownedGalleryReads.delete(model));
    ownedGalleryReads.set(model, {promise, listeners});
    return promise;
}

async function loadOwnedGallery(
    model: Model,
    onPartial?: (partial: OwnedGalleryWithLocators) => void,
): Promise<OwnedGalleryWithLocators> {
    const owner = model.ownerId;
    if (!owner) return {owned: [], collections: [], localHashes: new Map()};
    const sync = model.fotosMediaLibrarySync;
    let resolvedLocalHashes: ReadonlyMap<string, string> | undefined =
        typeof sync?.getCachedLocalPhotoHashes === 'function' ? sync.getCachedLocalPhotoHashes() : undefined;
    const localHashesPromise = (sync?.getLocalPhotoHashes()
        ?? Promise.resolve(new Map<string, string>())).then(hashes => {
        resolvedLocalHashes = hashes;
        return hashes;
    });
    const emitPartial = onPartial
        ? (partial: OwnedGalleryProjection) => {
            if (model.ownerId !== owner) return;
            onPartial({...partial, localHashes: resolvedLocalHashes ?? new Map()});
        }
        : undefined;
    const ownedPromise = readOwnedManifestCoalesced(model, owner, emitPartial);
    if (emitPartial && !resolvedLocalHashes) {
        void ownedPromise.then(owned => {
            if (!resolvedLocalHashes && model.ownerId === owner) {
                onPartial!({...owned, localHashes: new Map()});
            }
        }).catch(() => {});
    }
    const [owned, localHashes] = await Promise.all([ownedPromise, localHashesPromise]);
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
    const [owned, sharedResult] = await Promise.all([
        readOwnedFotosMobileGallery(model),
        readSharedGallery(model, owner),
    ]);
    if (model.ownerId !== owner) return emptyFotosGallery;
    return {...owned, shared: sharedResult.shared, sharedScopes: sharedResult.sharedScopes};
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
    const aDate = a.date ?? '';
    const bDate = b.date ?? '';
    if (aDate !== bDate) return aDate < bDate ? 1 : -1;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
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
