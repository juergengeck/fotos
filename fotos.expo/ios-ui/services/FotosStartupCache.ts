import type {FotosCollection, FotosEntry} from '@refinio/fotos.core';

export interface StartupCacheStorage {
    read(key: string): string | null;
    write(key: string, payload: string): void;
}

export interface SerializedFotosEntry {
    [key: string]: unknown;
    tags?: string[];
    mediaSubtypes?: string[];
    variants?: string[];
    acquisitionObservations?: string[];
}

export interface SerializedFotosCollection {
    [key: string]: unknown;
    photoHashes: string[];
}

export interface OwnedGalleryCacheSnapshot {
    v: 3;
    owner: string;
    manifestHash: string;
    entriesByHash: Record<string, FotosEntry>;
    collectionsByHash: Record<string, FotosCollection>;
    /** Ordered projection references into entriesByHash so FotosEntry payloads are stored once. */
    projectedRefs: Array<{hash: string; mergedTags?: string[]; mergedVariants?: string[]}>;
    collectionHashes: string[];
}

interface RawOwnedGalleryCacheSnapshot {
    v: 3;
    owner: string;
    manifestHash: string;
    entriesByHash: Record<string, SerializedFotosEntry>;
    collectionsByHash: Record<string, SerializedFotosCollection>;
    projectedRefs: Array<{hash: string; mergedTags?: string[]; mergedVariants?: string[]}>;
    collectionHashes: string[];
}

export interface CachedDeviceLocatorResolution {
    assetId: string;
    contentHash: string;
    blobHash?: string;
    lastVerifiedAt: string;
}

export interface DeviceLocatorCacheSnapshot {
    v: 2;
    deviceId: string;
    bookHash: string;
    locatorsByHash: Record<string, CachedDeviceLocatorResolution | null>;
}

export interface CachedSourceEntryResolution {
    locator: string;
    status: 'synced' | 'deferred' | 'skipped';
    updatedAt: number;
}

export interface SourceEntriesCacheSnapshot {
    v: 1;
    deviceId: string;
    sourceIdHash: string;
    sourceHash: string;
    mediaBookHash: string;
    entriesByIdHash: Record<string, CachedSourceEntryResolution | null>;
}

const MAX_CACHE_ENTRIES = 50_000;

function serializeEntry(entry: FotosEntry): SerializedFotosEntry {
    const out: SerializedFotosEntry = {...(entry as unknown as Record<string, unknown>)};
    if (entry.tags instanceof Set) out.tags = Array.from(entry.tags);
    if (entry.mediaSubtypes instanceof Set) out.mediaSubtypes = Array.from(entry.mediaSubtypes);
    if (entry.variants instanceof Set) out.variants = Array.from(entry.variants);
    if (entry.acquisitionObservations instanceof Set) {
        out.acquisitionObservations = Array.from(entry.acquisitionObservations);
    }
    return out;
}

function hydrateEntry(raw: SerializedFotosEntry): FotosEntry {
    const entry = raw as unknown as FotosEntry;
    if (Array.isArray(raw.tags)) entry.tags = new Set(raw.tags);
    if (Array.isArray(raw.mediaSubtypes)) entry.mediaSubtypes = new Set(raw.mediaSubtypes as any);
    if (Array.isArray(raw.variants)) entry.variants = new Set(raw.variants as any);
    if (Array.isArray(raw.acquisitionObservations)) {
        entry.acquisitionObservations = new Set(raw.acquisitionObservations as any);
    }
    return entry;
}

function serializeCollection(collection: FotosCollection): SerializedFotosCollection {
    return {
        ...(collection as unknown as Record<string, unknown>),
        photoHashes: Array.from(collection.photoHashes ?? []),
    };
}

function hydrateCollection(raw: SerializedFotosCollection): FotosCollection {
    const collection = raw as unknown as FotosCollection;
    collection.photoHashes = new Set(Array.isArray(raw.photoHashes) ? raw.photoHashes : []);
    return collection;
}

function isReactNativeRuntime(): boolean {
    return typeof navigator !== 'undefined' && navigator.product === 'ReactNative';
}

const reactNativeCacheStorage: StartupCacheStorage = {
    read(key: string): string | null {
        if (!isReactNativeRuntime()) return null;
        try {
            const {File, Paths} = require('expo-file-system') as typeof import('expo-file-system');
            if (!Paths?.cache) return null;
            const file = new File(Paths.cache, key);
            if (!file.exists) return null;
            if (typeof (file as {textSync?: unknown}).textSync === 'function') {
                return (file as {textSync: () => string}).textSync();
            }
            return null;
        } catch {
            return null;
        }
    },
    write(key: string, payload: string): void {
        if (!isReactNativeRuntime()) return;
        try {
            const {File, Paths} = require('expo-file-system') as typeof import('expo-file-system');
            if (!Paths?.cache) return;
            const file = new File(Paths.cache, key);
            file.write(payload);
        } catch {
            // Derived cache writes are best-effort; ONE storage remains authoritative.
        }
    },
};

function cacheKeyPrefix(id: string): string {
    return id.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24) || 'default';
}

export function ownedGalleryCacheFilename(owner: string): string {
    return `fotos-owned-gallery-v3-${cacheKeyPrefix(owner)}.json`;
}

export function deviceLocatorCacheFilename(deviceId: string): string {
    return `fotos-device-locators-v2-${cacheKeyPrefix(deviceId)}.json`;
}

export function sourceEntriesCacheFilename(deviceId: string): string {
    return `fotos-source-entries-v1-${cacheKeyPrefix(deviceId)}.json`;
}

export function readOwnedGalleryCache(
    owner: string,
    storage: StartupCacheStorage = reactNativeCacheStorage,
): OwnedGalleryCacheSnapshot | null {
    const raw = storage.read(ownedGalleryCacheFilename(owner));
    if (!raw) return null;
    try {
        const parsed = JSON.parse(raw) as RawOwnedGalleryCacheSnapshot;
        if (
            !parsed
            || parsed.v !== 3
            || parsed.owner !== owner
            || typeof parsed.manifestHash !== 'string'
            || !parsed.entriesByHash
            || !parsed.collectionsByHash
            || !Array.isArray(parsed.projectedRefs)
            || !Array.isArray(parsed.collectionHashes)
        ) {
            return null;
        }
        const entriesByHash: Record<string, FotosEntry> = {};
        for (const key in parsed.entriesByHash) {
            entriesByHash[key] = hydrateEntry(parsed.entriesByHash[key]);
        }
        const collectionsByHash: Record<string, FotosCollection> = {};
        for (const key in parsed.collectionsByHash) {
            collectionsByHash[key] = hydrateCollection(parsed.collectionsByHash[key]);
        }
        return {
            v: 3,
            owner: parsed.owner,
            manifestHash: parsed.manifestHash,
            entriesByHash,
            collectionsByHash,
            projectedRefs: parsed.projectedRefs,
            collectionHashes: parsed.collectionHashes,
        };
    } catch {
        return null;
    }
}

export function writeOwnedGalleryCache(
    snapshot: OwnedGalleryCacheSnapshot,
    storage: StartupCacheStorage = reactNativeCacheStorage,
): void {
    const keys = Object.keys(snapshot.entriesByHash);
    if (keys.length > MAX_CACHE_ENTRIES) return;
    const entriesByHash: Record<string, SerializedFotosEntry> = {};
    for (const key of keys) {
        entriesByHash[key] = serializeEntry(snapshot.entriesByHash[key]);
    }
    const collectionsByHash: Record<string, SerializedFotosCollection> = {};
    for (const key of Object.keys(snapshot.collectionsByHash)) {
        collectionsByHash[key] = serializeCollection(snapshot.collectionsByHash[key]);
    }
    const raw: RawOwnedGalleryCacheSnapshot = {
        v: 3,
        owner: snapshot.owner,
        manifestHash: snapshot.manifestHash,
        entriesByHash,
        collectionsByHash,
        projectedRefs: snapshot.projectedRefs,
        collectionHashes: snapshot.collectionHashes,
    };
    storage.write(ownedGalleryCacheFilename(snapshot.owner), JSON.stringify(raw));
}

export function readDeviceLocatorCache(
    deviceId: string,
    storage: StartupCacheStorage = reactNativeCacheStorage,
): DeviceLocatorCacheSnapshot | null {
    const raw = storage.read(deviceLocatorCacheFilename(deviceId));
    if (!raw) return null;
    try {
        const parsed = JSON.parse(raw) as DeviceLocatorCacheSnapshot;
        if (
            !parsed
            || parsed.v !== 2
            || parsed.deviceId !== deviceId
            || typeof parsed.bookHash !== 'string'
            || !parsed.locatorsByHash
            || typeof parsed.locatorsByHash !== 'object'
        ) {
            return null;
        }
        return parsed;
    } catch {
        return null;
    }
}

export function writeDeviceLocatorCache(
    snapshot: DeviceLocatorCacheSnapshot,
    storage: StartupCacheStorage = reactNativeCacheStorage,
): void {
    if (Object.keys(snapshot.locatorsByHash).length > MAX_CACHE_ENTRIES) return;
    storage.write(deviceLocatorCacheFilename(snapshot.deviceId), JSON.stringify(snapshot));
}

export function readSourceEntriesCache(
    deviceId: string,
    storage: StartupCacheStorage = reactNativeCacheStorage,
): SourceEntriesCacheSnapshot | null {
    const raw = storage.read(sourceEntriesCacheFilename(deviceId));
    if (!raw) return null;
    try {
        const parsed = JSON.parse(raw) as SourceEntriesCacheSnapshot;
        if (
            !parsed
            || parsed.v !== 1
            || parsed.deviceId !== deviceId
            || typeof parsed.sourceIdHash !== 'string'
            || typeof parsed.sourceHash !== 'string'
            || typeof parsed.mediaBookHash !== 'string'
            || !parsed.entriesByIdHash
            || typeof parsed.entriesByIdHash !== 'object'
        ) {
            return null;
        }
        return parsed;
    } catch {
        return null;
    }
}

export function writeSourceEntriesCache(
    snapshot: SourceEntriesCacheSnapshot,
    storage: StartupCacheStorage = reactNativeCacheStorage,
): void {
    if (Object.keys(snapshot.entriesByIdHash).length > MAX_CACHE_ENTRIES) return;
    storage.write(sourceEntriesCacheFilename(snapshot.deviceId), JSON.stringify(snapshot));
}

/** Yield one macrotask so native callbacks (PhotoKit, touch events, frames) never starve behind synchronous JSI reads. */
export function yieldToEventLoop(): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, 0));
}

/**
 * Yield only when a burst of synchronous JSI reads exceeds a frame budget,
 * avoiding dozens of idle timer hops on fast cached/small-object batches.
 */
export function createEventLoopYielder(budgetMs = 12): () => Promise<void> {
    let sliceStart = Date.now();
    return async () => {
        if (Date.now() - sliceStart < budgetMs) return;
        await yieldToEventLoop();
        sliceStart = Date.now();
    };
}
