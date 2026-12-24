import * as Crypto from 'expo-crypto';
import {File, type FileHandle} from 'expo-file-system';
import * as MediaLibrary from 'expo-media-library';
import { Platform } from 'react-native';
import {
    appendFotosDeviceBookContent,
    applyFotosMetadataPatchToFotosEntry,
    applyGalleryDelta,
    buildFotosVersionSnapshotFromEntry,
    createFotosManualCollection,
    createFotosMediaLocator,
    createFotosMediaVariant,
    FOTOS_VARIANT_ROLE_ORDER,
    FOTOS_VISUAL_VARIANT_ROLES,
    normalizeImageBytesForContentHash,
    normalizePhotoTag,
    matchesImageContentHash,
    getOwnedFotosManifestId,
    isFotosManualCollectionForOwner,
    MAX_FOTOS_COLLECTION_MEMBERS,
    MAX_FOTOS_ENTRY_TAGS,
    MAX_FOTOS_TAG_LENGTH,
    makeFotosDeviceBookId,
    projectFotosEntryReferences,
    type FotosContentVersions,
    type FotosDeviceBook,
    type FotosCollection,
    type FotosEntryVersionSnapshot,
    type FotosGalleryAlbumBinding,
    type FotosMediaVariantInfo,
    type FotosMetadataPatch,
    recordFotosAcquisition,
    type FotosEntry,
    type FotosManifest,
    type FotosMediaLocator,
    type FotosMediaVariant,
} from '@refinio/fotos.core';
import {FOTOS_PREVIEW_MAX_BYTES, FOTOS_PREVIEW_MAX_EDGE, FOTOS_THUMBNAIL_MAX_EDGE, readFotosPreviewDimensions, readFotosThumbnailDimensions} from '@refinio/fotos.core/filesystem';
import type {FotosShareSnapshotBlobPolicy} from '@refinio/fotos.core/share-publication';
import {
    appendMediaBookContent,
    createMediaSource,
    createMediaSourceEntry,
    readMediaBook,
} from '@refinio/source.media';
import type {Source, SourceEntry} from '@refinio/source.core';
import {createAccess} from '@refinio/one.core/lib/access.js';
import {createError} from '@refinio/one.core/lib/errors.js';
import {SET_ACCESS_MODE, STORAGE, type SimpleReadStream} from '@refinio/one.core/lib/storage-base-common.js';
import {getObject, getObjectWithType} from '@refinio/one.core/lib/storage-unversioned-objects.js';
import * as versionedStorage from '@refinio/one.core/lib/storage-versioned-objects.js';
import {exists} from '@refinio/one.core/lib/system/storage-base.js';
import {readBlobAsArrayBuffer, storeArrayBufferAsBlob} from '@refinio/one.core/lib/storage-blob.js';
import {dispatchContentArrival} from '@refinio/one.core/lib/storage-content-arrivals.js';
import {registerExternalBlobProvider, type ExternalBlobReadEncoding} from '@refinio/one.core/lib/system/storage-streams.js';
import {createEventSource} from '@refinio/one.core/lib/util/one-event-source.js';
import {createTrackingPromise} from '@refinio/one.core/lib/util/promise.js';
import {importFileAsBlob} from '@refinio/one.core-expo/system/storage-streams';
import {StreamingSha256} from '@refinio/one.core-expo/system/streaming-sha256';
import type {BLOB, Person} from '@refinio/one.core/lib/recipes.js';
import type { SHA256Hash, SHA256IdHash } from '@refinio/one.core/lib/util/type-checks.js';
import {
    deleteFotosShareInboxBatch,
    getFotosShareInboxStatus,
    readFotosShareInboxBatches,
    retainFailedFotosShareInboxItems,
    type FotosShareInboxQueuedItem,
    type FotosShareInboxStatus,
} from './FotosShareInbox';
import {getFotosPhotoKit, type FotosPhotoKitAsset, type FotosPhotoKitChange, type FotosPhotoKitNative} from './FotosPhotoKit';
import {reconcileFotosPhotoKitAlbums} from './FotosPhotoKitAlbums';
import {visitFotosPhotoKitPages} from './FotosPhotoKitPaging';
import {
    listFotosCollectionIdsSharedWithPeer,
    revokeFotosMobileCollectionForPeer,
    shareFotosMobileCollection,
} from './FotosMobileCollectionShare';
import {
    createEventLoopYielder,
    readDeviceLocatorCache,
    readSourceEntriesCache,
    writeDeviceLocatorCache,
    writeSourceEntriesCache,
    type CachedDeviceLocatorResolution,
    type CachedSourceEntryResolution,
} from './FotosStartupCache';
import type {FotosAutoSharePolicy} from '../fotos-settings';

const DEFAULT_RECENT_LIMIT = 12;
// Serialize the read/merge/write publication sequence across service instances.
let publications: Promise<void> = Promise.resolve();
function publishSerially<T>(work: () => Promise<T>): Promise<T> {
    const next = publications.then(work);
    publications = next.then(() => undefined, () => undefined);
    return next;
}
const GALLERY_LOCATORS = {
    ios: {platform: 'ios', kind: 'phasset'},
    android: {platform: 'android', kind: 'media-store'},
} as const;

function getGalleryLocator() {
    const platform = Platform.OS;
    return platform === 'ios' || platform === 'android' ? GALLERY_LOCATORS[platform] : undefined;
}

export function isEditableFotosCollection(owner: string | undefined, id: string): boolean {
    return owner !== undefined && isFotosManualCollectionForOwner(id, owner);
}

interface VersionedObjectLookup {
    obj: unknown;
    hash?: string;
}

interface StoredVersionedObject {
    idHash: string;
    hash: string;
}

export interface FotosMobileSourceCheckpoint {
    v: 1;
    completedAt?: number;
    newestCreationTime?: number;
    oldestScannedCreationTime?: number;
    discoveredCount?: number;
}

export interface FotosPhotoLibraryPersistedStatus {
    discoveredCount: number;
    processedCount: number;
    syncedCount: number;
    deferredCount: number;
    skippedCount: number;
    completedAt?: number;
}

interface FotosMediaLibrarySyncDeps {
    calculateIdHashOfObj: (obj: object) => Promise<string>;
    getObjectByIdHash: (idHash: string) => Promise<VersionedObjectLookup>;
    storeVersionedObject: (obj: object) => Promise<StoredVersionedObject>;
    compactVersionHeadToCurrent?: (idHash: SHA256IdHash<FotosEntry>) => Promise<unknown>;
    getInstanceId: () => string | undefined;
    getOwnerId: () => string | undefined;
}

export interface FotosPhotoLibrarySyncIssue {
    assetId: string;
    filename: string;
    reason: string;
}

export interface FotosPhotoLibrarySyncProgress {
    discoveredCount: number;
    processedCount: number;
    syncedCount: number;
    deferredCount: number;
    skippedCount: number;
}

export interface FotosPhotoLibrarySyncOptions {
    mode?: 'auto' | 'full';
    requestPermission?: boolean;
    limit?: number;
    rescanExisting?: boolean;
    allowNetworkAccess?: boolean;
    batchSize?: number;
    /** Optional default sharing policy (recent N Camera Roll photos + Favorites, full images served directly from gallery over CHUM without copying originals). */
    sharePolicy?: FotosAutoSharePolicy;
    isCancelled?: () => boolean;
    onProgress?: (progress: FotosPhotoLibrarySyncProgress) => void;
}

export interface FotosPhotoLibrarySyncSummary {
    permissionGranted: boolean;
    accessPrivileges: MediaLibrary.PermissionResponse['accessPrivileges'] | null;
    requestedCount: number;
    syncedCount: number;
    skippedCount: number;
    syncedEntries: Array<{
        assetId: string;
        contentHash: string;
    }>;
    deferredAssets: FotosDeferredPhotoKitAsset[];
    issues: FotosPhotoLibrarySyncIssue[];
    albumSyncError?: string;
    cancelled?: boolean;
}

export interface FotosDeferredPhotoKitAsset {
    asset: FotosPhotoKitAsset;
    status: 'icloud-deferred';
    thumbnailUri?: string;
}

export interface FotosSharedFileImportIssue {
    locator: string;
    filename: string;
    reason: string;
}

export interface FotosSharedFileImportEntry {
    locator: string;
    contentHash: string;
    originalName?: string;
    mimeType?: string;
    matchedExisting?: boolean;
}

export interface FotosSharedFileImportBatchSummary {
    batchId: string;
    createdAt: string;
    sourceApp?: string;
    requestedCount: number;
    syncedCount: number;
    skippedCount: number;
    syncedEntries: FotosSharedFileImportEntry[];
    issues: FotosSharedFileImportIssue[];
}

export interface FotosSharedFileImportSummary {
    batchCount: number;
    requestedCount: number;
    syncedCount: number;
    skippedCount: number;
    syncedEntries: FotosSharedFileImportEntry[];
    issues: FotosSharedFileImportIssue[];
    batches?: FotosSharedFileImportBatchSummary[];
}

export interface FotosNativeAlbumSummary {
    albumId: string;
    assetCount: number;
    coverAssetId?: string;
}

export interface FotosCollectionPreviewProgress {
    collectionId: string;
    phase?: 'indexing' | 'previews' | 'publishing';
    processedCount: number;
    totalCount: number;
}

export interface FotosCollectionPreviewSummary {
    collectionId: string;
    totalCount: number;
    generatedCount: number;
    skippedCount: number;
}

export interface EnsureCollectionPreviewOptions {
    allowNetworkAccess?: boolean;
    onProgress?: (progress: FotosCollectionPreviewProgress) => void;
    /**
     * Thin display receivers (e.g. Fire TV) exclude raw video originals from
     * the snapshot so CHUM never imports multi-GB originals onto the stick;
     * playback streams them on demand instead. Defaults to `'all'`.
     */
    snapshotBlobPolicy?: FotosShareSnapshotBlobPolicy;
    /**
     * Known local gallery asset IDs keyed by contentHash (for example, the active
     * lightbox asset). Avoids waiting on cold FotosDeviceBook hydration when the
     * target photo's gallery locator is already in hand.
     */
    assetIdHints?: Readonly<Record<string, string>>;
}

interface SyncedAssetResult {
    assetId: string;
    contentHash: string;
}

type KnownSourceEntryStatus = 'synced' | 'deferred' | 'skipped';

interface StagedLocalAssetCommit {
    assetId: string;
    contentHash: string;
    locatorHash?: string;
    sourceEntryIdHash?: string;
    blobHash?: string;
    addedBlobAsset?: boolean;
    verifiedAt?: string;
    updatedAt: number;
}

interface StagedNonSyncedCommit {
    assetId: string;
    sourceEntryIdHash?: string;
    status: 'deferred' | 'skipped';
    updatedAt: number;
}

interface PublishBatch {
    deviceEntries: Set<SHA256Hash<FotosEntry>>;
    deviceVariants: Set<SHA256Hash<FotosMediaVariant>>;
    deviceLocators: Set<SHA256Hash<FotosMediaLocator>>;
    deviceSourceIdHashes: Set<string>;
    deviceEntryIdHashes: Set<string>;
    mediaSourceIdHashes: Set<string>;
    mediaEntryIdHashes: Set<string>;
    mediaSourceRefs: Set<string>;
    mediaArtifactIdHashes: Set<string>;
    manifestEntries: Set<SHA256Hash<FotosEntry>>;
    stagedLocalAssets: StagedLocalAssetCommit[];
    stagedNonSyncedAssets: StagedNonSyncedCommit[];
}

function createPublishBatch(): PublishBatch {
    return {
        deviceEntries: new Set(),
        deviceVariants: new Set(),
        deviceLocators: new Set(),
        deviceSourceIdHashes: new Set(),
        deviceEntryIdHashes: new Set(),
        mediaSourceIdHashes: new Set(),
        mediaEntryIdHashes: new Set(),
        mediaSourceRefs: new Set(),
        mediaArtifactIdHashes: new Set(),
        manifestEntries: new Set(),
        stagedLocalAssets: [],
        stagedNonSyncedAssets: [],
    };
}

type AssetSyncOutcome =
    | { status: 'synced'; result: SyncedAssetResult }
    | { status: 'icloud-deferred'; result: FotosDeferredPhotoKitAsset }
    | { status: 'skipped'; issue: FotosPhotoLibrarySyncIssue; persistSkip?: boolean };

function toHex(buffer: ArrayBuffer): string {
    const bytes = new Uint8Array(buffer);
    let hex = '';
    for (const value of bytes) {
        hex += value.toString(16).padStart(2, '0');
    }
    return hex;
}

const BLOB_VERIFY_SHARD_BYTES = 1024 * 1024;
// 65,535 bytes (~64 KiB, divisible by 3 so base64 chunks never inject mid-stream '=' padding).
const GALLERY_STREAM_CHUNK_BYTES = 65535;

function uint8ArrayToBase64(bytes: Uint8Array): string {
    let binary = '';
    for (let i = 0; i < bytes.byteLength; i += 1) {
        binary += String.fromCharCode(bytes[i]);
    }
    return btoa(binary);
}

function hashFileHandleInShards(handle: FileHandle): string {
    const expectedSize = handle.size;
    if (expectedSize === null) {
        throw new Error('Cannot determine gallery original size for SHA-256 verification');
    }
    const hasher = new StreamingSha256();
    handle.offset = 0;
    let offset = 0;
    while (offset < expectedSize) {
        const chunk = handle.readBytes(Math.min(BLOB_VERIFY_SHARD_BYTES, expectedSize - offset));
        if (chunk.length === 0) {
            throw new Error('Gallery original file was truncated during SHA-256 verification');
        }
        hasher.update(chunk);
        offset += chunk.length;
    }
    handle.offset = 0;
    return hasher.digestHex();
}

function createGalleryOriginalBlobStream<E extends ExternalBlobReadEncoding>(params: {
    expectedHash: SHA256Hash<BLOB>;
    assetIds: readonly string[];
    native: FotosPhotoKitNative;
    encoding: E;
    digestBytes: (bytes: Uint8Array) => Promise<string>;
}): SimpleReadStream<E> {
    const {expectedHash, assetIds, native, encoding, digestBytes} = params;
    const streamTracker = createTrackingPromise<void>();
    const onDataEvents =
        createEventSource<E extends undefined ? ArrayBufferLike | Uint8Array : string>();

    let started = false;
    let isPaused = false;
    let isCancelled = false;
    let isScheduled = false;
    let handle: FileHandle | null = null;
    let activeTempUri: string | null = null;
    let memoryBytes: Uint8Array | null = null;
    let memoryOffset = 0;

    const cleanup = () => {
        if (handle) {
            const current = handle;
            handle = null;
            try {
                current.close();
            } catch {
                // Ignore close errors during cleanup.
            }
        }
        if (activeTempUri) {
            const uri = activeTempUri;
            activeTempUri = null;
            deleteTemporaryFile(uri);
        }
        memoryBytes = null;
    };

    const hasReader = () => handle !== null || memoryBytes !== null;

    const scheduleRead = () => {
        if (!hasReader() || isPaused || isCancelled || isScheduled) return;
        isScheduled = true;
        setTimeout(readChunk, 0);
    };

    const readChunk = () => {
        isScheduled = false;
        if (!hasReader() || isPaused || isCancelled) return;
        try {
            let chunk: Uint8Array;
            if (handle) {
                chunk = handle.readBytes(GALLERY_STREAM_CHUNK_BYTES);
            } else {
                const bytes = memoryBytes!;
                if (memoryOffset >= bytes.byteLength) {
                    chunk = new Uint8Array(0);
                } else {
                    const end = Math.min(bytes.byteLength, memoryOffset + GALLERY_STREAM_CHUNK_BYTES);
                    chunk = bytes.subarray(memoryOffset, end);
                    memoryOffset = end;
                }
            }

            if (chunk.length === 0) {
                cleanup();
                streamTracker.resolve();
                return;
            }

            if (encoding === 'base64') {
                onDataEvents.dispatch(uint8ArrayToBase64(chunk) as any);
            } else {
                const buffer = chunk.buffer;
                if (chunk.byteOffset !== 0 || chunk.byteLength < buffer.byteLength) {
                    onDataEvents.dispatch(
                        buffer.slice(chunk.byteOffset, chunk.byteOffset + chunk.byteLength) as any,
                    );
                } else {
                    onDataEvents.dispatch(buffer as any);
                }
            }

            if (!isPaused && !isCancelled && hasReader()) {
                scheduleRead();
            }
        } catch (error) {
            cleanup();
            if (!isCancelled) {
                streamTracker.reject(createError('SST-CR4', error instanceof Error ? error : {cause: error}));
            }
        }
    };

    const resolveAndStart = async () => {
        for (const assetId of assetIds) {
            if (isCancelled) return;
            let uri: string | null = null;
            try {
                uri = await native.originalFile(assetId, true);
            } catch {
                continue;
            }
            if (isCancelled) {
                if (uri) deleteTemporaryFile(uri);
                return;
            }
            if (!uri) continue;

            const file = new File(uri);
            if (typeof (file as {open?: unknown}).open === 'function') {
                let opened: FileHandle | null = null;
                try {
                    try {
                        opened = (file.open as (mode?: string) => FileHandle)('r');
                    } catch {
                        opened = file.open();
                    }
                    const actualHash = hashFileHandleInShards(opened);
                    if (isCancelled) {
                        opened.close();
                        deleteTemporaryFile(uri);
                        return;
                    }
                    if (actualHash !== expectedHash) {
                        opened.close();
                        deleteTemporaryFile(uri);
                        continue;
                    }
                    handle = opened;
                    activeTempUri = uri;
                    if (!isPaused && !isCancelled) {
                        scheduleRead();
                    }
                    return;
                } catch {
                    try {
                        opened?.close();
                    } catch {
                        // Ignore close errors.
                    }
                    deleteTemporaryFile(uri);
                    continue;
                }
            }

            // Fallback when expo-file-system FileHandle.open() is unavailable (e.g. unit-test mocks).
            try {
                const bytes = await readTemporaryBytes(uri);
                if (isCancelled) return;
                const actualHash = await digestBytes(bytes);
                if (isCancelled) return;
                if (actualHash !== expectedHash) {
                    continue;
                }
                memoryBytes = bytes;
                memoryOffset = 0;
                if (!isPaused && !isCancelled) {
                    scheduleRead();
                }
                return;
            } catch {
                continue;
            }
        }

        if (!isCancelled) {
            streamTracker.reject(
                createError('SST-CR3', {
                    name: 'FileNotFoundError',
                    filename: expectedHash,
                    type: STORAGE.OBJECTS,
                }),
            );
        }
    };

    onDataEvents.onListenerChange = (_oldSize: number, newSize: number) => {
        if (newSize > 1) {
            throw createError('SST-CR2');
        }
        if (newSize === 0) {
            isPaused = true;
            return;
        }
        if (started) {
            isPaused = false;
            scheduleRead();
            return;
        }
        started = true;
        isPaused = false;
        void resolveAndStart().catch(error => {
            cleanup();
            if (!isCancelled) {
                streamTracker.reject(createError('SST-CR4', error instanceof Error ? error : {cause: error}));
            }
        });
    };

    return {
        encoding,
        onData: onDataEvents.consumer,
        pause: () => {
            isPaused = true;
        },
        resume: () => {
            if (!isPaused || isCancelled) return;
            isPaused = false;
            scheduleRead();
        },
        cancel: () => {
            if (isCancelled) return;
            isCancelled = true;
            cleanup();
            streamTracker.reject(createError('SST-CR6'));
        },
        promise: streamTracker.promise,
    };
}

function deleteTemporaryFile(uri: string): void {
    try {
        const file = new File(uri);
        if (file.exists) file.delete();
    } catch (error) {
        console.warn('[FotosPhotoKit] Temporary file cleanup failed', error);
    }
}

async function readTemporaryBytes(uri: string): Promise<Uint8Array> {
    try {
        return await new File(uri).bytes();
    } finally {
        deleteTemporaryFile(uri);
    }
}

function toIsoTimestamp(value: number | undefined): string | undefined {
    if (value === undefined || !Number.isFinite(value)) {
        return undefined;
    }
    return new Date(value).toISOString();
}

function normalizeModTime(value: number | undefined): number {
    return typeof value === 'number' && Number.isFinite(value) ? Math.floor(value) : 0;
}

function parseSourceCheckpoint(raw: string | undefined): FotosMobileSourceCheckpoint {
    if (!raw) return {v: 1};
    try {
        const parsed = JSON.parse(raw) as Partial<FotosMobileSourceCheckpoint>;
        if (!parsed || typeof parsed !== 'object' || parsed.v !== 1) return {v: 1};
        return {
            v: 1,
            ...(typeof parsed.completedAt === 'number' && Number.isFinite(parsed.completedAt)
                ? {completedAt: parsed.completedAt} : {}),
            ...(typeof parsed.newestCreationTime === 'number' && Number.isFinite(parsed.newestCreationTime)
                ? {newestCreationTime: parsed.newestCreationTime} : {}),
            ...(typeof parsed.oldestScannedCreationTime === 'number' && Number.isFinite(parsed.oldestScannedCreationTime)
                ? {oldestScannedCreationTime: parsed.oldestScannedCreationTime} : {}),
            ...(typeof parsed.discoveredCount === 'number' && Number.isFinite(parsed.discoveredCount) && parsed.discoveredCount >= 0
                ? {discoveredCount: Math.floor(parsed.discoveredCount)} : {}),
        };
    } catch {
        return {v: 1};
    }
}

function sourceEntryStatusRank(status: KnownSourceEntryStatus): number {
    if (status === 'synced') return 2;
    if (status === 'deferred') return 1;
    return 0;
}

function getExifRecord(value: unknown): Record<string, unknown> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return {};
    }
    return value as Record<string, unknown>;
}

function getExifString(exif: Record<string, unknown>, keys: string[]): string | undefined {
    for (const key of keys) {
        const value = exif[key];
        if (typeof value === 'string' && value.trim().length > 0) {
            return value.trim();
        }
        if (typeof value === 'number' && Number.isFinite(value)) {
            return String(value);
        }
    }
    return undefined;
}

function getExifNumber(exif: Record<string, unknown>, keys: string[]): number | undefined {
    for (const key of keys) {
        const raw = exif[key];
        const value = Array.isArray(raw) ? raw[0] : raw;
        if (typeof value === 'number' && Number.isFinite(value)) {
            return value;
        }
        if (typeof value === 'string' && value.length > 0) {
            const parsed = Number(value);
            if (Number.isFinite(parsed)) {
                return parsed;
            }
        }
    }
    return undefined;
}

function normalizeExifDate(value: string | undefined): string | undefined {
    if (!value) {
        return undefined;
    }

    const match = value.match(/^(\d{4}):(\d{2}):(\d{2})[ T](.+)$/);
    if (!match) {
        return value;
    }

    return `${match[1]}-${match[2]}-${match[3]}T${match[4]}`;
}

function mimeFromFilename(filename: string): string {
    const lower = filename.toLowerCase();
    if (lower.endsWith('.heic')) return 'image/heic';
    if (lower.endsWith('.heif')) return 'image/heif';
    if (lower.endsWith('.avif')) return 'image/avif';
    if (lower.endsWith('.png')) return 'image/png';
    if (lower.endsWith('.webp')) return 'image/webp';
    if (lower.endsWith('.gif')) return 'image/gif';
    if (lower.endsWith('.tif') || lower.endsWith('.tiff')) return 'image/tiff';
    if (lower.endsWith('.dng')) return 'image/x-adobe-dng';
    if (lower.endsWith('.mov')) return 'video/quicktime';
    if (lower.endsWith('.mp4')) return 'video/mp4';
    if (lower.endsWith('.m4v')) return 'video/x-m4v';
    if (lower.endsWith('.webm')) return 'video/webm';
    if (lower.endsWith('.mkv')) return 'video/x-matroska';
    if (lower.endsWith('.3gp')) return 'video/3gpp';
    if (lower.endsWith('.avi')) return 'video/x-msvideo';
    return 'image/jpeg';
}

function fileExtension(filename: string): string {
    return filename.match(/\.([a-z0-9]{1,10})$/i)?.[1].toLowerCase() ?? 'jpg';
}

function timestampOrNow(value: string | undefined): string {
    return value ?? new Date().toISOString();
}

function createIssue(asset: Pick<FotosPhotoKitAsset, 'id' | 'filename'>, reason: string): FotosPhotoLibrarySyncIssue {
    return {
        assetId: asset.id,
        filename: asset.filename,
        reason,
    };
}

export function buildEntryFromAsset(params: {
    asset: FotosPhotoKitAsset;
    contentHash: string;
    byteSize: number;
}): FotosEntry {
    const {asset, contentHash, byteSize} = params;
    const rawExif = getExifRecord(asset.exif);
    const exif = {...getExifRecord(rawExif['{TIFF}'] ?? rawExif.TIFF),
        ...getExifRecord(rawExif['{ExifAux}'] ?? rawExif.ExifAux),
        ...getExifRecord(rawExif['{Exif}'] ?? rawExif.Exif), ...rawExif};
    const gps = getExifRecord(rawExif['{GPS}'] ?? rawExif.GPS);
    const cameraMake = getExifString(exif, ['Make']);
    const cameraModel = getExifString(exif, ['Model']);
    const camera = [cameraMake, cameraModel].filter(Boolean).join(' ').trim();
    const reportedLat = getExifNumber(exif, ['GPSLatitude', 'latitude']) ?? getExifNumber(gps, ['Latitude']);
    const reportedLon = getExifNumber(exif, ['GPSLongitude', 'longitude']) ?? getExifNumber(gps, ['Longitude']);
    const gpsLat = asset.location?.latitude ?? (reportedLat === undefined ? undefined
        : getExifString(gps, ['LatitudeRef']) === 'S' ? -Math.abs(reportedLat) : reportedLat);
    const gpsLon = asset.location?.longitude ?? (reportedLon === undefined ? undefined
        : getExifString(gps, ['LongitudeRef']) === 'W' ? -Math.abs(reportedLon) : reportedLon);
    const mediaSubtypes = new Set(asset.mediaSubtypes);
    const reportedAltitude = getExifNumber(exif, ['GPSAltitude', 'altitude']) ?? getExifNumber(gps, ['Altitude']);
    const altitude = asset.location?.altitude ?? (reportedAltitude === undefined ? undefined
        : getExifNumber(gps, ['AltitudeRef']) === 1 ? -Math.abs(reportedAltitude) : reportedAltitude);
    const orientation = getExifNumber(exif, ['Orientation']);

    const entry: FotosEntry = {
        $type$: 'FotosEntry',
        contentHash,
        streamId: contentHash,
        mime: asset.mimeType ?? mimeFromFilename(asset.filename),
        size: byteSize,
        sourcePath: `Photo Library/${contentHash}.${fileExtension(asset.filename)}`,
        folderPath: 'Photo Library',
        originalFilename: asset.filename,
        ...(Number.isFinite(asset.duration) && asset.duration >= 0 ? {duration: asset.duration} : {}),
        ...(asset.favorite !== undefined ? {favorite: asset.favorite} : {}),
        ...(mediaSubtypes.size ? {mediaSubtypes} : {}),
        ...(altitude !== undefined ? {exifGpsAlt: altitude} : {}),
        ...(orientation !== undefined ? {orientation} : {}),
        ...(toIsoTimestamp(asset.creationTime) ? { capturedAt: toIsoTimestamp(asset.creationTime) } : {}),
        ...(toIsoTimestamp(asset.modificationTime) ? { updatedAt: toIsoTimestamp(asset.modificationTime) } : {}),
        ...(normalizeExifDate(getExifString(exif, ['DateTimeOriginal', 'DateTimeDigitized', 'DateTime']))
            ? { exifDate: normalizeExifDate(getExifString(exif, ['DateTimeOriginal', 'DateTimeDigitized', 'DateTime'])) }
            : {}),
        ...(camera ? { exifCamera: camera } : {}),
        ...(getExifString(exif, ['LensModel', 'LensMake']) ? { exifLens: getExifString(exif, ['LensModel', 'LensMake']) } : {}),
        ...(getExifString(exif, ['FocalLength']) ? { exifFocalLength: getExifString(exif, ['FocalLength']) } : {}),
        ...(getExifString(exif, ['FNumber', 'ApertureValue']) ? { exifAperture: getExifString(exif, ['FNumber', 'ApertureValue']) } : {}),
        ...(getExifString(exif, ['ExposureTime', 'ShutterSpeedValue']) ? { exifShutter: getExifString(exif, ['ExposureTime', 'ShutterSpeedValue']) } : {}),
        ...(getExifNumber(exif, ['ISOSpeedRatings', 'PhotographicSensitivity', 'ISO']) !== undefined
            ? { exifIso: getExifNumber(exif, ['ISOSpeedRatings', 'PhotographicSensitivity', 'ISO']) }
            : {}),
        ...(gpsLat !== undefined ? { exifGpsLat: gpsLat } : {}),
        ...(gpsLon !== undefined ? { exifGpsLon: gpsLon } : {}),
        ...(asset.width > 0 ? { exifWidth: asset.width } : {}),
        ...(asset.height > 0 ? { exifHeight: asset.height } : {}),
    };

    return entry;
}

export class FotosMediaLibrarySync {
    private readonly galleryLocator = getGalleryLocator();
    private androidVisibility?: {ids: Set<string>; complete: boolean};
    private readonly localAssets = new Map<string, Set<string>>();
    private readonly localBlobAssets = new Map<string, Set<string>>();
    private readonly albumAssetHashes = new Map<string, string>();
    private localPhotoHashesSnapshot?: ReadonlyMap<string, string>;
    private readonly assetVerificationTimes = new Map<string, string>();
    private readonly deferredAssets = new Map<string, FotosDeferredPhotoKitAsset>();
    private readonly knownSourceEntries = new Map<string, {status: KnownSourceEntryStatus; updatedAt: number}>();
    private mobileSource?: {id: string; idHash: string; hash?: string; checkpoint: FotosMobileSourceCheckpoint};
    private deviceLocatorLoad?: Promise<void>;
    private deviceLocatorHydrated = false;
    private sourceEntryLoad?: Promise<void>;
    private deviceLocatorCacheState?: {
        deviceId: string;
        bookHash: string;
        locatorsByHash: Record<string, CachedDeviceLocatorResolution | null>;
    };
    private sourceEntriesCacheState?: {
        deviceId: string;
        sourceIdHash: string;
        sourceHash: string;
        mediaBookHash: string;
        entriesByIdHash: Record<string, CachedSourceEntryResolution | null>;
    };
    private deviceLocatorCacheWriteTimer?: ReturnType<typeof setTimeout>;
    private sourceEntriesCacheWriteTimer?: ReturnType<typeof setTimeout>;
    private subscription?: {remove(): void};
    private unregisterExternalBlobProvider?: () => void;
    private pendingWork: Promise<void> = Promise.resolve();
    private activeLibrarySyncCount = 0;
    private deferredLibraryChange?: {
        inserted: Set<string>;
        changed: Set<string>;
        removed: Set<string>;
        albumsChanged: boolean;
        requiresReload: boolean;
    };
    private closed = false;

    constructor(private readonly deps: FotosMediaLibrarySyncDeps) {
        if (this.galleryLocator && typeof registerExternalBlobProvider === 'function') {
            this.unregisterExternalBlobProvider = registerExternalBlobProvider({
                hasBlob: hash => this.hasExternalBlob(hash),
                openReadStream: (hash, encoding) => this.openExternalBlobReadStream(hash, encoding),
            });
        }
    }

    /** True when this device's gallery can stream the raw original bytes for `hash` without copying into ONE storage. */
    async hasExternalBlob(hash: SHA256Hash<BLOB>): Promise<boolean> {
        if (this.closed || !this.galleryLocator) return false;
        if (this.localBlobAssets.get(String(hash))?.size) return true;
        if (!this.deps.getInstanceId()) return false;
        try {
            await this.ensureDeviceLocatorIndex();
        } catch {
            return false;
        }
        return Boolean(this.localBlobAssets.get(String(hash))?.size);
    }

    /** Open an on-demand verified read stream directly from Apple Photos / Android MediaStore. */
    async openExternalBlobReadStream<E extends ExternalBlobReadEncoding>(
        hash: SHA256Hash<BLOB>,
        encoding: E,
    ): Promise<SimpleReadStream<E> | undefined> {
        if (this.closed || !this.galleryLocator) return undefined;
        let ids = this.localBlobAssets.get(String(hash));
        if (!ids?.size) {
            if (!this.deps.getInstanceId()) return undefined;
            try {
                await this.ensureDeviceLocatorIndex();
            } catch {
                return undefined;
            }
            ids = this.localBlobAssets.get(String(hash));
        }
        if (!ids?.size) return undefined;
        let native: FotosPhotoKitNative;
        try {
            native = getFotosPhotoKit();
        } catch {
            return undefined;
        }
        return createGalleryOriginalBlobStream({
            expectedHash: hash,
            assetIds: [...ids],
            native,
            encoding,
            digestBytes: bytes => this.digestBytes(bytes),
        });
    }

    async getPersistedLibrarySyncStatus(): Promise<FotosPhotoLibraryPersistedStatus> {
        if (!this.galleryLocator) {
            return {discoveredCount: 0, processedCount: 0, syncedCount: 0, deferredCount: 0, skippedCount: 0};
        }
        await this.ensureLocalAssetIndex();
        return this.computePersistedSyncStatus();
    }

    private computePersistedSyncStatus(excludeAssetIds?: ReadonlySet<string>): FotosPhotoLibraryPersistedStatus {
        let syncedCount = 0;
        let deferredCount = 0;
        let skippedCount = 0;
        const counted = new Set<string>();
        for (const assetId of this.albumAssetHashes.keys()) {
            if (excludeAssetIds?.has(assetId)) continue;
            counted.add(assetId);
            syncedCount += 1;
        }
        for (const [assetId, entry] of this.knownSourceEntries) {
            if (counted.has(assetId) || excludeAssetIds?.has(assetId)) continue;
            counted.add(assetId);
            if (entry.status === 'synced') syncedCount += 1;
            else if (entry.status === 'deferred') deferredCount += 1;
            else skippedCount += 1;
        }
        for (const assetId of this.deferredAssets.keys()) {
            if (counted.has(assetId) || excludeAssetIds?.has(assetId)) continue;
            counted.add(assetId);
            deferredCount += 1;
        }
        const processedCount = syncedCount + deferredCount + skippedCount;
        const checkpoint = this.mobileSource?.checkpoint;
        const discoveredCount = Math.max(checkpoint?.discoveredCount ?? 0, processedCount);
        return {
            discoveredCount,
            processedCount,
            syncedCount,
            deferredCount,
            skippedCount,
            ...(checkpoint?.completedAt !== undefined ? {completedAt: checkpoint.completedAt} : {}),
        };
    }

    private getAssetDagStatus(assetId: string): KnownSourceEntryStatus {
        if (this.albumAssetHashes.has(assetId)) return 'synced';
        const known = this.knownSourceEntries.get(assetId);
        if (known) return known.status;
        if (this.deferredAssets.has(assetId)) return 'deferred';
        return 'synced';
    }

    async syncRecentAssets(limit: number = DEFAULT_RECENT_LIMIT): Promise<FotosPhotoLibrarySyncSummary> {
        return this.syncAfterPermission(0, async native => {
            const count = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : DEFAULT_RECENT_LIMIT;
            if (!count) return [];
            const ids = new Set<string>();
            await visitFotosPhotoKitPages(
                (offset, cursor) => native.listAssets(offset, Math.min(200, count - ids.size), cursor),
                cursor => native.releaseCursor(cursor),
                page => {
                    if (!page.assets.length && page.nextOffset !== undefined) {
                        throw new Error('The gallery returned an empty continuing asset page');
                    }
                    for (const asset of page.assets) ids.add(asset.id);
                    return ids.size < count;
                },
            );
            return [...ids];
        });
    }

    async syncLibrary(options: FotosPhotoLibrarySyncOptions = {}): Promise<FotosPhotoLibrarySyncSummary> {
        const empty: FotosPhotoLibrarySyncSummary = {
            permissionGranted: false,
            accessPrivileges: null,
            requestedCount: 0,
            syncedCount: 0,
            skippedCount: 0,
            syncedEntries: [],
            deferredAssets: [],
            issues: [],
        };
        if (!this.galleryLocator) {
            return {
                ...empty,
                skippedCount: 1,
                issues: [{
                    assetId: 'platform',
                    filename: 'photo-library',
                    reason: 'Photo-library sync requires iOS or Android.',
                }],
            };
        }
        const permission = options.requestPermission
            ? await this.ensurePermission()
            : await MediaLibrary.getPermissionsAsync(false, ['photo', 'video']);
        if (!permission.granted) {
            return {...empty, accessPrivileges: permission.accessPrivileges ?? null};
        }

        const native = this.observeLibrary(permission);
        const shouldCancel = () => this.closed || Boolean(options.isCancelled?.());
        try {
            await this.ensureLocalAssetIndex();
        } catch (error) {
            const reason = error instanceof Error ? error.message : String(error);
            return {
                permissionGranted: true,
                accessPrivileges: permission.accessPrivileges ?? null,
                requestedCount: 0,
                syncedCount: 0,
                skippedCount: 0,
                syncedEntries: [],
                deferredAssets: [],
                issues: [],
                albumSyncError: reason,
            };
        }

        const mode = options.mode ?? 'full';
        const rescanExisting = Boolean(options.rescanExisting);
        const sharePolicy = options.sharePolicy
            ? {
                recentCameraRollCount: Number.isFinite(options.sharePolicy.recentCameraRollCount)
                    ? Math.max(0, Math.floor(options.sharePolicy.recentCameraRollCount))
                    : 0,
                includeFavorites: Boolean(options.sharePolicy.includeFavorites),
            }
            : undefined;
        const sourceCheckpoint = this.mobileSource?.checkpoint ?? {v: 1};
        const incrementalHeadOnly = !sharePolicy && mode === 'auto' && !rescanExisting && sourceCheckpoint.completedAt !== undefined;
        const limit = options.limit !== undefined && Number.isFinite(options.limit)
            ? Math.max(0, Math.floor(options.limit))
            : undefined;
        const visibleIds = new Set<string>();
        const selectedShareAssetIds: string[] = [];
        const pendingAssets: Array<{id: string; filename: string; modTime: number; creationTime?: number}> = [];
        let handledSyncedCount = 0;
        let handledDeferredCount = 0;
        let handledSkippedCount = 0;
        let cancelled = shouldCancel();
        let consecutiveKnown = 0;
        let seenRecentPhotos = 0;
        let newestVisibleCreationTime = sourceCheckpoint.newestCreationTime;
        let oldestScannedCreationTime = sourceCheckpoint.oldestScannedCreationTime;

        const shouldScanAssets = !cancelled
            && (limit === undefined || limit > 0)
            && (!sharePolicy || sharePolicy.recentCameraRollCount > 0 || sharePolicy.includeFavorites);

        if (shouldScanAssets) {
            const pageSize = incrementalHeadOnly ? 60 : 200;
            await visitFotosPhotoKitPages(
                (offset, cursor) => {
                    const remaining = limit === undefined ? pageSize : Math.min(pageSize, limit - visibleIds.size);
                    return native.listAssets(offset, Math.max(1, remaining), cursor);
                },
                cursor => native.releaseCursor(cursor),
                page => {
                    if (!page.assets.length && page.nextOffset !== undefined) {
                        throw new Error('The gallery returned an empty continuing asset page');
                    }
                    for (const asset of page.assets) {
                        if (visibleIds.has(asset.id)) continue;
                        if (sharePolicy) {
                            if (asset.mediaType !== 'photo') continue;
                            const inRecentWindow = seenRecentPhotos < sharePolicy.recentCameraRollCount;
                            if (inRecentWindow) {
                                seenRecentPhotos += 1;
                            }
                            const isFavorite = sharePolicy.includeFavorites && asset.favorite === true;
                            if (!inRecentWindow && !isFavorite) {
                                continue;
                            }
                            selectedShareAssetIds.push(asset.id);
                        }
                        visibleIds.add(asset.id);
                        if (typeof asset.creationTime === 'number' && Number.isFinite(asset.creationTime)) {
                            const created = Math.floor(asset.creationTime);
                            newestVisibleCreationTime = newestVisibleCreationTime === undefined
                                ? created : Math.max(newestVisibleCreationTime, created);
                        }
                        const modTime = normalizeModTime(asset.modificationTime);
                        const handled = !rescanExisting && this.isAssetHandledInDag(asset.id, modTime);
                        if (handled) {
                            const status = this.getAssetDagStatus(asset.id);
                            if (status === 'synced') handledSyncedCount += 1;
                            else if (status === 'deferred') handledDeferredCount += 1;
                            else handledSkippedCount += 1;
                            consecutiveKnown += 1;
                            if (incrementalHeadOnly && consecutiveKnown >= 12) {
                                return false;
                            }
                        } else {
                            consecutiveKnown = 0;
                            pendingAssets.push({
                                id: asset.id,
                                filename: asset.filename,
                                modTime,
                                creationTime: asset.creationTime,
                            });
                        }
                        if (limit !== undefined && visibleIds.size >= limit) break;
                        if (sharePolicy && !sharePolicy.includeFavorites && seenRecentPhotos >= sharePolicy.recentCameraRollCount) {
                            return false;
                        }
                    }
                    if (shouldCancel()) {
                        cancelled = true;
                        return false;
                    }
                    if (incrementalHeadOnly && pendingAssets.length === 0) {
                        return false;
                    }
                    return limit === undefined || visibleIds.size < limit;
                },
            );
        }

        if (incrementalHeadOnly && pendingAssets.length === 0) {
            return {
                permissionGranted: true,
                accessPrivileges: permission.accessPrivileges ?? null,
                requestedCount: 0,
                syncedCount: 0,
                skippedCount: 0,
                syncedEntries: [],
                deferredAssets: [],
                issues: [],
                ...(cancelled ? {cancelled: true} : {}),
            };
        }

        const syncedEntries: SyncedAssetResult[] = [];
        const deferredAssets: FotosDeferredPhotoKitAsset[] = [];
        const issues: FotosPhotoLibrarySyncIssue[] = [];
        let baseSyncedCount = handledSyncedCount;
        let baseDeferredCount = handledDeferredCount;
        let baseSkippedCount = handledSkippedCount;
        let progressTotal = visibleIds.size;
        if (incrementalHeadOnly) {
            const pendingIdSet = new Set(pendingAssets.map(asset => asset.id));
            const persistedBase = this.computePersistedSyncStatus(pendingIdSet);
            baseSyncedCount = persistedBase.syncedCount;
            baseDeferredCount = persistedBase.deferredCount;
            baseSkippedCount = persistedBase.skippedCount;
            progressTotal = Math.max(
                sourceCheckpoint.discoveredCount ?? 0,
                persistedBase.processedCount + pendingAssets.length,
            );
        }
        const alreadyHandledCount = baseSyncedCount + baseDeferredCount + baseSkippedCount;
        let processedCount = 0;
        const emitProgress = () => {
            if (pendingAssets.length === 0) return;
            options.onProgress?.({
                discoveredCount: progressTotal,
                processedCount: alreadyHandledCount + processedCount,
                syncedCount: baseSyncedCount + syncedEntries.length,
                deferredCount: baseDeferredCount + deferredAssets.length,
                skippedCount: baseSkippedCount + issues.length,
            });
        };
        emitProgress();

        const batchSize = options.batchSize !== undefined && Number.isFinite(options.batchSize)
            ? Math.max(1, Math.floor(options.batchSize))
            : 8;
        const allowNetworkAccess = Boolean(options.allowNetworkAccess);
        let albumBindingsChanged = false;
        let albumSyncError: string | undefined;

        this.activeLibrarySyncCount += 1;
        try {
            for (let start = 0; start < pendingAssets.length; start += batchSize) {
                if (shouldCancel()) {
                    cancelled = true;
                    break;
                }
                const chunk = pendingAssets.slice(start, start + batchSize);
                const isFirstChunk = start === 0;
                const isFinalChunk = start + batchSize >= pendingAssets.length;
                await this.enqueue(async () => {
                    const chunkStartedAt = Date.now();
                    const batch = createPublishBatch();
                    let chunkBindingsChanged = false;
                    let chunkAdvancedWatermark = false;
                    let chunkSynced = 0;
                    let chunkDeferred = 0;
                    let chunkSkipped = 0;
                    for (const {id: assetId, filename, modTime, creationTime} of chunk) {
                        if (shouldCancel()) {
                            cancelled = true;
                            break;
                        }
                        const previousHash = this.albumAssetHashes.get(assetId);
                        const assetStartedAt = Date.now();
                        const outcome = await this.syncAsset(native, assetId, allowNetworkAccess, batch);
                        const elapsedMs = Date.now() - assetStartedAt;
                        processedCount += 1;
                        if (outcome.status === 'synced') {
                            const changed = previousHash !== outcome.result.contentHash;
                            chunkBindingsChanged ||= changed;
                            albumBindingsChanged ||= changed;
                            syncedEntries.push(outcome.result);
                            chunkAdvancedWatermark = true;
                            chunkSynced += 1;
                            if (elapsedMs > 3000) {
                                console.warn(`[FotosLibrarySync] Slow asset ${assetId} took ${elapsedMs}ms`);
                            }
                        } else if (outcome.status === 'icloud-deferred') {
                            deferredAssets.push(outcome.result);
                            chunkAdvancedWatermark = true;
                            chunkDeferred += 1;
                        } else {
                            issues.push(outcome.issue);
                            chunkSkipped += 1;
                            if (outcome.persistSkip) {
                                await this.recordSkippedSourceEntry(
                                    {id: assetId, filename: filename || outcome.issue.filename, modificationTime: modTime},
                                    outcome.issue.reason,
                                    batch,
                                );
                                chunkAdvancedWatermark = true;
                            }
                            console.warn(`[FotosLibrarySync] Skipped ${outcome.issue.filename} (${elapsedMs}ms): ${outcome.issue.reason}`);
                        }
                        if (typeof creationTime === 'number' && Number.isFinite(creationTime)) {
                            const created = Math.floor(creationTime);
                            oldestScannedCreationTime = oldestScannedCreationTime === undefined
                                ? created : Math.min(oldestScannedCreationTime, created);
                        }
                        emitProgress();
                    }

                    if (!this.closed) {
                        try {
                            await this.flushPublishBatch(batch);
                        } catch (error) {
                            this.rollbackStagedBlobAssets(batch);
                            throw error;
                        }
                    } else {
                        this.rollbackStagedBlobAssets(batch);
                    }

                    if (chunkAdvancedWatermark && !this.closed) {
                        await this.advanceMobileLibraryCheckpoint({
                            ...(newestVisibleCreationTime !== undefined ? {newestCreationTime: newestVisibleCreationTime} : {}),
                            ...(oldestScannedCreationTime !== undefined ? {oldestScannedCreationTime} : {}),
                            ...(limit === undefined ? {discoveredCount: progressTotal} : {}),
                        });
                    }

                    // Avoid burning background suspension time on album reconciliation when cancelled.
                    const chunkIndex = Math.floor(start / batchSize);
                    const shouldReconcileAlbums = !cancelled && (
                        (isFirstChunk && chunkBindingsChanged)
                        || (chunkBindingsChanged && chunkIndex > 0 && chunkIndex % 10 === 0)
                        || isFinalChunk
                    );
                    if (shouldReconcileAlbums && !this.closed) {
                        try {
                            await this.syncAlbums(native, permission.accessPrivileges === 'all');
                            albumSyncError = undefined;
                        } catch (error) {
                            albumSyncError = error instanceof Error ? error.message : String(error);
                        }
                    }

                    console.log(
                        `[FotosLibrarySync] Chunk ${start + 1}-${start + chunk.length}/${pendingAssets.length}: `
                        + `synced=${chunkSynced} deferred=${chunkDeferred} skipped=${chunkSkipped} (${Date.now() - chunkStartedAt}ms)`,
                    );
                });
                if (cancelled) break;
            }

            if (pendingAssets.length === 0 && !cancelled && !this.closed) {
                await this.enqueue(async () => {
                    try {
                        await this.syncAlbums(native, permission.accessPrivileges === 'all');
                        albumSyncError = undefined;
                    } catch (error) {
                        albumSyncError = error instanceof Error ? error.message : String(error);
                    }
                });
            }

            if (!cancelled && !this.closed && sharePolicy && selectedShareAssetIds.length > 0) {
                const targetHashes = new Set<string>();
                for (const assetId of selectedShareAssetIds) {
                    const hash = this.albumAssetHashes.get(assetId);
                    if (hash) targetHashes.add(hash);
                }
                if (targetHashes.size > 0) {
                    await this.enqueue(async () => {
                        await this.ensureOriginalBlobReferencesForContentHashes(native, targetHashes, {
                            allowNetworkAccess,
                            isCancelled: shouldCancel,
                        });
                    });
                }
            }

            if (!cancelled && limit === undefined && !sharePolicy && !this.closed) {
                await this.enqueue(async () => {
                    const finalDiscoveredCount = incrementalHeadOnly
                        ? Math.max(progressTotal, this.computePersistedSyncStatus().processedCount)
                        : visibleIds.size;
                    await this.advanceMobileLibraryCheckpoint({
                        completedAt: Date.now(),
                        discoveredCount: finalDiscoveredCount,
                        ...(newestVisibleCreationTime !== undefined ? {newestCreationTime: newestVisibleCreationTime} : {}),
                        ...(oldestScannedCreationTime !== undefined ? {oldestScannedCreationTime} : {}),
                    });
                });
            }
        } finally {
            this.activeLibrarySyncCount = Math.max(0, this.activeLibrarySyncCount - 1);
            if (this.activeLibrarySyncCount === 0 && !cancelled && !this.closed && this.deferredLibraryChange) {
                const pending = this.deferredLibraryChange;
                this.deferredLibraryChange = undefined;
                this.onLibraryChange(native, {
                    inserted: [...pending.inserted],
                    changed: [...pending.changed],
                    removed: [...pending.removed],
                    albumsChanged: pending.albumsChanged,
                    requiresReload: pending.requiresReload,
                });
            }
        }

        return {
            permissionGranted: true,
            accessPrivileges: permission.accessPrivileges ?? null,
            requestedCount: pendingAssets.length,
            syncedCount: syncedEntries.length,
            skippedCount: issues.length,
            syncedEntries,
            deferredAssets,
            issues,
            ...(albumSyncError ? {albumSyncError} : {}),
            ...(cancelled ? {cancelled: true} : {}),
        };
    }

    async syncAssetIds(
        assetIds: string[],
        allowNetworkAccess = false,
        options?: {ensureOriginals?: boolean; ensurePreviews?: boolean; skipAlbumSync?: boolean},
    ): Promise<FotosPhotoLibrarySyncSummary> {
        const ids = [...new Set(assetIds.filter(assetId => assetId.length > 0))];
        return this.syncAfterPermission(ids.length, async () => ids, allowNetworkAccess, options);
    }

    private async syncAfterPermission(
        requestedCount: number,
        getIds: (native: FotosPhotoKitNative) => Promise<string[]>,
        allowNetworkAccess = false,
        options?: {ensureOriginals?: boolean; ensurePreviews?: boolean; skipAlbumSync?: boolean},
    ): Promise<FotosPhotoLibrarySyncSummary> {
        const empty = {permissionGranted: false, accessPrivileges: null, requestedCount, syncedCount: 0,
            skippedCount: 0, syncedEntries: [], deferredAssets: [], issues: []};
        if (!this.galleryLocator) {
            return {...empty, skippedCount: 1, issues: [{
                assetId: 'platform', filename: 'photo-library', reason: 'Photo-library sync requires iOS or Android.',
            }]};
        }
        const permission = await this.ensurePermission();
        if (!permission.granted) return {...empty, accessPrivileges: permission.accessPrivileges ?? null};
        const native = this.observeLibrary(permission);
        return this.enqueue(async () => {
            const ids = await getIds(native);
            const summary = await this.syncAssetRefsSerially(
                native,
                ids,
                permission,
                allowNetworkAccess,
                !options?.skipAlbumSync,
                Boolean(options?.skipAlbumSync),
            );
            if ((options?.ensureOriginals || options?.ensurePreviews) && !this.closed) {
                const targetHashes = new Set<string>();
                for (const synced of summary.syncedEntries) targetHashes.add(synced.contentHash);
                for (const assetId of ids) {
                    const existing = this.albumAssetHashes.get(assetId);
                    if (existing) targetHashes.add(existing);
                }
                if (targetHashes.size > 0) {
                    if (options.ensureOriginals) {
                        await this.ensureOriginalBlobReferencesForContentHashes(native, targetHashes, {allowNetworkAccess});
                    }
                    if (options.ensurePreviews) {
                        await this.ensurePreviewVariantsForContentHashes(native, targetHashes, {allowNetworkAccess});
                    }
                }
            }
            return summary;
        });
    }

    private observeLibrary(permission: MediaLibrary.PermissionResponse): FotosPhotoKitNative {
        if (this.closed) throw new Error('Photo-library sync has stopped');
        const native = getFotosPhotoKit();
        if (!this.subscription) {
            if (this.galleryLocator?.platform === 'android') {
                void this.enqueue(async () => {
                    this.androidVisibility = await this.readAndroidVisibility(native, permission);
                }).catch(error => {
                    if (!this.closed) console.warn('[FotosGallery] Android gallery scan failed', error);
                });
            }
            this.subscription = native.addListener('onLibraryChange', change => this.onLibraryChange(native, change));
        }
        return native;
    }

    private async readAndroidVisibility(native: FotosPhotoKitNative, permission: MediaLibrary.PermissionResponse) {
        const ids = new Set<string>();
        await visitFotosPhotoKitPages(
            (offset, cursor) => native.listAssets(offset, 200, cursor),
            cursor => native.releaseCursor(cursor),
            page => {
                if (!page.assets.length && page.nextOffset !== undefined) {
                    throw new Error('The gallery returned an empty continuing asset page');
                }
                for (const asset of page.assets) ids.add(asset.id);
            },
        );
        const current = await MediaLibrary.getPermissionsAsync(false, ['photo', 'video']);
        return {ids, complete: permission.accessPrivileges === 'all' && current.granted && current.accessPrivileges === 'all'};
    }

    private enqueue<T>(work: () => Promise<T>): Promise<T> {
        const result = publishSerially(async () => {
            if (this.closed) throw new Error('Photo-library sync has stopped');
            return work();
        });
        this.pendingWork = result.then(() => undefined, () => undefined);
        return result;
    }

    async dispose(): Promise<void> {
        this.closed = true;
        this.deferredLibraryChange = undefined;
        this.unregisterExternalBlobProvider?.();
        this.unregisterExternalBlobProvider = undefined;
        this.subscription?.remove();
        this.subscription = undefined;
        if (this.deviceLocatorCacheWriteTimer !== undefined) {
            clearTimeout(this.deviceLocatorCacheWriteTimer);
            this.deviceLocatorCacheWriteTimer = undefined;
        }
        if (this.sourceEntriesCacheWriteTimer !== undefined) {
            clearTimeout(this.sourceEntriesCacheWriteTimer);
            this.sourceEntriesCacheWriteTimer = undefined;
        }
        await this.pendingWork;
        await Promise.all([
            this.deviceLocatorLoad?.catch(() => undefined),
            this.sourceEntryLoad?.catch(() => undefined),
        ]);
        for (const assetId of this.deferredAssets.keys()) this.clearDeferredAsset(assetId);
    }

    async getShareInboxStatus(): Promise<FotosShareInboxStatus> {
        return getFotosShareInboxStatus();
    }

    async importPendingSharedInbox(): Promise<FotosSharedFileImportSummary> {
        return this.enqueue(() => this.importSharedInbox());
    }

    private async importSharedInbox(): Promise<FotosSharedFileImportSummary> {
        const batches = await readFotosShareInboxBatches();
        if (batches.length === 0) {
            return {
                batchCount: 0,
                requestedCount: 0,
                syncedCount: 0,
                skippedCount: 0,
                syncedEntries: [],
                issues: [],
                batches: [],
            };
        }

        const ownedEntriesByHash = await this.readOwnedEntriesByContentHash();
        const batchSummaries: FotosSharedFileImportBatchSummary[] = [];
        const summary: FotosSharedFileImportSummary = {
            batchCount: batches.length,
            requestedCount: 0,
            syncedCount: 0,
            skippedCount: 0,
            syncedEntries: [],
            issues: [],
            batches: batchSummaries,
        };

        for (const batch of batches) {
            summary.requestedCount += batch.items.length;
            const result = await this.syncSharedFileItems(batch.items, ownedEntriesByHash);
            summary.syncedCount += result.syncedCount;
            summary.skippedCount += result.skippedCount;
            summary.syncedEntries.push(...result.syncedEntries);
            summary.issues.push(...result.issues);
            batchSummaries.push({
                batchId: batch.manifest?.batchId ?? batch.items[0]?.batchId ?? 'shared-batch',
                createdAt: batch.manifest?.createdAt ?? batch.items[0]?.createdAt ?? new Date().toISOString(),
                ...(batch.manifest?.sourceApp ? {sourceApp: batch.manifest.sourceApp} : {}),
                requestedCount: batch.items.length,
                syncedCount: result.syncedCount,
                skippedCount: result.skippedCount,
                syncedEntries: result.syncedEntries,
                issues: result.issues,
            });

            if (result.skippedCount === 0) {
                await deleteFotosShareInboxBatch(batch);
            } else if (result.syncedCount > 0) {
                retainFailedFotosShareInboxItems(batch, new Set(result.issues.map(issue => issue.locator)));
            }
        }

        return summary;
    }

    private async readOwnedEntriesByContentHash(): Promise<Map<string, FotosEntry>> {
        const owner = this.deps.getOwnerId();
        const byHash = new Map<string, FotosEntry>();
        if (!owner) return byHash;
        const id = getOwnedFotosManifestId(owner);
        const manifestId = await this.deps.calculateIdHashOfObj({$type$: 'FotosManifest', id}) as SHA256IdHash<FotosManifest>;
        const manifest = await this.readVersionedObject<FotosManifest>(manifestId);
        if (!manifest || manifest.$type$ !== 'FotosManifest' || manifest.id !== id || !manifest.entries?.size) {
            return byHash;
        }
        const references: Array<{hash: SHA256Hash<FotosEntry>; entry: FotosEntry}> = [];
        const entryRefs = [...manifest.entries];
        for (let offset = 0; offset < entryRefs.length; offset += 32) {
            const loaded = await Promise.all(entryRefs.slice(offset, offset + 32).map(async hash => {
                try {
                    const entry = await getObject(hash) as FotosEntry | undefined;
                    return entry && entry.$type$ === 'FotosEntry' && typeof entry.contentHash === 'string'
                        ? {hash, entry}
                        : null;
                } catch {
                    return null;
                }
            }));
            for (const item of loaded) {
                if (item) references.push(item);
            }
        }
        for (const {entry} of projectFotosEntryReferences(references)) {
            byHash.set(entry.contentHash, entry);
        }
        return byHash;
    }

    private async syncAssetRefsSerially(
        native: FotosPhotoKitNative,
        assetIds: string[],
        permission: MediaLibrary.PermissionResponse,
        allowNetworkAccess = false,
        refreshAlbums = true,
        skipAlbumSync = false,
    ): Promise<FotosPhotoLibrarySyncSummary> {
        const syncedEntries: SyncedAssetResult[] = [];
        const deferredAssets: FotosDeferredPhotoKitAsset[] = [];
        const issues: FotosPhotoLibrarySyncIssue[] = [];
        try {
            if (!skipAlbumSync) {
                await this.ensureDeviceLocatorIndex();
            }
        } catch (error) {
            const reason = error instanceof Error ? error.message : String(error);
            return {
                permissionGranted: true,
                accessPrivileges: permission.accessPrivileges ?? null,
                requestedCount: assetIds.length,
                syncedCount: 0,
                skippedCount: assetIds.length,
                syncedEntries,
                deferredAssets,
                issues: assetIds.map(assetId => ({assetId, filename: assetId, reason})),
                albumSyncError: reason,
            };
        }
        let albumBindingsChanged = false;

        for (const assetId of assetIds) {
            const previousHash = this.albumAssetHashes.get(assetId);
            const outcome = await this.syncAsset(native, assetId, allowNetworkAccess);
            if (outcome.status === 'synced') {
                albumBindingsChanged ||= previousHash !== outcome.result.contentHash;
                syncedEntries.push(outcome.result);
            }
            else if (outcome.status === 'icloud-deferred') deferredAssets.push(outcome.result);
            else issues.push(outcome.issue);
        }

        let albumSyncError: string | undefined;
        try {
            if (!skipAlbumSync && (refreshAlbums || albumBindingsChanged)) {
                await this.syncAlbums(native, permission.accessPrivileges === 'all');
            }
        } catch (error) {
            albumSyncError = error instanceof Error ? error.message : String(error);
        }
        return {
            permissionGranted: true,
            accessPrivileges: permission.accessPrivileges ?? null,
            requestedCount: assetIds.length,
            syncedCount: syncedEntries.length,
            skippedCount: issues.length,
            syncedEntries,
            deferredAssets,
            issues,
            ...(albumSyncError ? {albumSyncError} : {}),
        };
    }

    private async ensurePermission(): Promise<MediaLibrary.PermissionResponse> {
        const existing = await MediaLibrary.getPermissionsAsync(false, ['photo', 'video']);
        return existing.granted ? existing : MediaLibrary.requestPermissionsAsync(false, ['photo', 'video']);
    }

    private async syncAsset(
        native: FotosPhotoKitNative,
        assetId: string,
        allowNetworkAccess: boolean,
        batch?: PublishBatch,
    ): Promise<AssetSyncOutcome> {
        let original;
        try {
            original = await native.inspectOriginal(assetId, allowNetworkAccess, FOTOS_THUMBNAIL_MAX_EDGE);
        } catch (error) {
            return {
                status: 'skipped',
                issue: createIssue({id: assetId, filename: assetId},
                    'Failed to inspect gallery original: ' + (error instanceof Error ? error.message : String(error))),
                persistSkip: true,
            };
        }
        const {asset} = original;
        if (original.status === 'icloud-deferred') {
            const deferred = await this.deferAsset(native, asset);
            await this.recordDeferredSourceEntry(asset, batch);
            return {status: 'icloud-deferred', result: deferred};
        }

        const {contentHash, byteSize} = original;
        const rawBlobHash = typeof original.blobHash === 'string' && /^[a-f0-9]{64}$/.test(original.blobHash)
            ? original.blobHash as SHA256Hash<BLOB>
            : undefined;
        let unconsumedThumbnail = original.thumbnailUri;
        let addedTempBlobAsset = false;
        if (!/^[a-f0-9]{64}$/.test(contentHash) || !Number.isSafeInteger(byteSize) || byteSize <= 0) {
            if (unconsumedThumbnail) deleteTemporaryFile(unconsumedThumbnail);
            return {
                status: 'skipped',
                issue: createIssue(asset, 'Failed to persist fotos objects: The gallery returned an invalid media identity'),
                persistSkip: true,
            };
        }
        try {
            const entry = buildEntryFromAsset({asset, contentHash, byteSize});
            const entryIdHash = await this.deps.calculateIdHashOfObj(entry as object) as SHA256IdHash<FotosEntry>;
            const existingEntry = await this.readVersionedObject<FotosEntry>(entryIdHash);

            const observer = this.requireOwner();
            const originalVariant = createFotosMediaVariant({
                contentHash,
                family: entryIdHash,
                role: 'original',
                mime: entry.mime,
                byteSize: entry.size,
                width: entry.exifWidth,
                height: entry.exifHeight,
                ...(rawBlobHash ? {blob: rawBlobHash} : {}),
                createdAt: entry.capturedAt ?? entry.updatedAt,
                label: asset.filename,
            });
            const variantResult = await this.deps.storeVersionedObject(originalVariant as object);
            const verifiedAt = this.albumAssetHashes.get(asset.id) === contentHash
                ? this.assetVerificationTimes.get(asset.id) : new Date().toISOString();
            const locatorResult = await this.storeLocalLocator(
                variantResult.idHash as SHA256IdHash<FotosMediaVariant>,
                asset.id,
                verifiedAt,
            );
            const updatedAt = normalizeModTime(asset.modificationTime);
            const sourceState = await this.storeMobileLibrarySourceState({
                assetId: asset.id,
                filename: asset.filename,
                contentHash,
                updatedAt,
                deferInMemoryCommit: Boolean(batch),
            });

            const thumbnailUri = asset.mediaType === 'video'
                ? await native.thumbnailFile(asset.id, FOTOS_THUMBNAIL_MAX_EDGE, allowNetworkAccess)
                : unconsumedThumbnail;
            unconsumedThumbnail = undefined;
            const thumbnail = thumbnailUri
                ? await this.storeThumbnail(thumbnailUri, entryIdHash, variantResult.idHash as SHA256IdHash<FotosMediaVariant>)
                : undefined;
            const mergedVariants = new Set(existingEntry?.variants ?? new Set<SHA256Hash<FotosMediaVariant>>());
            mergedVariants.add(variantResult.hash as SHA256Hash<FotosMediaVariant>);
            if (thumbnail) mergedVariants.add(thumbnail.hash as SHA256Hash<FotosMediaVariant>);

            const mergedEntry: FotosEntry = {
                ...applyGalleryDelta(existingEntry ?? undefined, {observed: entry}),
                ...(thumbnail ? {thumb: thumbnail.blob} : {}),
                variants: mergedVariants,
            };

            if (rawBlobHash && !this.localBlobAssets.get(rawBlobHash)?.has(asset.id)) {
                this.rememberLocalBlobAsset(rawBlobHash, asset.id);
                addedTempBlobAsset = true;
            }

            mergedEntry.acquisitionObservations = new Set([
                ...(existingEntry?.acquisitionObservations ?? []),
                await recordFotosAcquisition({
                    observer: observer as SHA256IdHash<Person>,
                    originalVariant: variantResult.hash as SHA256Hash<FotosMediaVariant>,
                    context: {
                        acquiredAt: Date.now(), surface: 'mobile-library', source: asset.id,
                        ...(entry.capturedAt ? {reportedCaptureTime: entry.capturedAt} : {}),
                        ...(entry.exifCamera ? {reportedCamera: entry.exifCamera} : {}),
                        ...(entry.exifGpsLat !== undefined ? {reportedGpsLat: entry.exifGpsLat} : {}),
                        ...(entry.exifGpsLon !== undefined ? {reportedGpsLon: entry.exifGpsLon} : {}),
                    },
                }),
            ]);
            const entryResult = await this.deps.storeVersionedObject(mergedEntry as object);
            if (batch) {
                batch.deviceEntries.add(entryResult.hash as SHA256Hash<FotosEntry>);
                batch.deviceSourceIdHashes.add(sourceState.sourceIdHash);
                batch.deviceEntryIdHashes.add(sourceState.entryIdHash);
                for (const variantHash of mergedVariants) batch.deviceVariants.add(variantHash);
                batch.deviceLocators.add(locatorResult.hash);
                batch.mediaSourceIdHashes.add(sourceState.sourceIdHash);
                batch.mediaEntryIdHashes.add(sourceState.entryIdHash);
                if (sourceState.sourceRef) batch.mediaSourceRefs.add(sourceState.sourceRef);
                batch.mediaArtifactIdHashes.add(String(entryResult.idHash));
                batch.mediaArtifactIdHashes.add(String(variantResult.idHash));
                batch.mediaArtifactIdHashes.add(String(locatorResult.idHash));
                batch.manifestEntries.add(entryResult.hash as SHA256Hash<FotosEntry>);
                batch.stagedLocalAssets.push({
                    assetId: asset.id,
                    contentHash,
                    locatorHash: String(locatorResult.hash),
                    sourceEntryIdHash: sourceState.entryIdHash,
                    ...(rawBlobHash ? {blobHash: rawBlobHash} : {}),
                    ...(addedTempBlobAsset ? {addedBlobAsset: true} : {}),
                    verifiedAt,
                    updatedAt,
                });
                addedTempBlobAsset = false;
            } else {
                const deviceId = this.deps.getInstanceId() ?? Platform.OS;
                const deviceBookResult = await appendFotosDeviceBookContent(this.deps, {
                    deviceId,
                    role: 'mobile',
                    entries: [entryResult.hash as SHA256Hash<FotosEntry>],
                    sourceIdHashes: [sourceState.sourceIdHash as any],
                    entryIdHashes: [sourceState.entryIdHash as any],
                    variants: mergedVariants,
                    locators: [locatorResult.hash],
                });
                const mediaBookResult = await appendMediaBookContent(this.deps, {
                    author: observer as SHA256IdHash<Person>,
                    deviceId,
                    sourceIdHashes: [sourceState.sourceIdHash],
                    entryIdHashes: [sourceState.entryIdHash],
                    sourceRefs: sourceState.sourceRef ? [sourceState.sourceRef] : undefined,
                    artifactIdHashes: [
                        String(entryResult.idHash),
                        String(variantResult.idHash),
                        String(locatorResult.idHash),
                    ],
                });

                await this.addEntriesToManifest([entryResult.hash as SHA256Hash<FotosEntry>]);
                this.rememberLocalAsset(contentHash, asset.id);
                if (rawBlobHash) this.rememberLocalBlobAsset(rawBlobHash, asset.id);
                addedTempBlobAsset = false;
                this.setLocalPhotoHash(asset.id, contentHash);
                if (verifiedAt) this.assetVerificationTimes.set(asset.id, verifiedAt);
                this.recordDeviceLocatorCacheUpdates(String(deviceBookResult?.stored?.hash ?? ''), [{
                    locatorHash: String(locatorResult.hash),
                    resolution: {
                        assetId: asset.id,
                        contentHash,
                        ...(rawBlobHash ? {blobHash: rawBlobHash} : {}),
                        lastVerifiedAt: verifiedAt ?? '',
                    },
                }]);
                this.recordSourceEntriesCacheUpdates(String(mediaBookResult?.stored?.hash ?? ''), [{
                    entryIdHash: sourceState.entryIdHash,
                    resolution: {locator: asset.id, status: 'synced', updatedAt},
                }]);
                this.clearDeferredAsset(asset.id);
            }
            return {
                status: 'synced',
                result: {
                    assetId: asset.id,
                    contentHash,
                },
            };
        } catch (error) {
            if (addedTempBlobAsset && rawBlobHash) {
                this.forgetLocalBlobAsset(rawBlobHash, asset.id);
            }
            return {
                status: 'skipped',
                issue: createIssue(
                    asset,
                    `Failed to persist fotos objects: ${error instanceof Error ? error.message : String(error)}`,
                ),
            };
        } finally {
            if (unconsumedThumbnail) deleteTemporaryFile(unconsumedThumbnail);
        }
    }

    private async inspectSharedFile(
        fileUri: string,
        mime: string,
    ): Promise<{
        contentHash: string;
        byteSize: number;
        width?: number;
        height?: number;
        thumbnailUri?: string;
        fallbackBytes?: Uint8Array;
    }> {
        try {
            const native = getFotosPhotoKit();
            if (typeof native.inspectLocalFile === 'function') {
                return await native.inspectLocalFile(fileUri, mime, FOTOS_THUMBNAIL_MAX_EDGE);
            }
        } catch {
            // Fall back to JS reading when native MediaExpo is unavailable (e.g. unit tests).
        }
        const bytes = await this.readLocalBytes(fileUri);
        return {
            contentHash: await this.computeContentHash(bytes),
            byteSize: bytes.byteLength,
            fallbackBytes: bytes,
        };
    }

    private async storeSharedOriginalBlob(fileUri: string, fallbackBytes?: Uint8Array) {
        if (!fallbackBytes) {
            const imported = await importFileAsBlob(fileUri);
            if (imported.status === 'new') {
                dispatchContentArrival({kind: 'blob', hash: imported.hash});
            }
            return imported;
        }
        return storeArrayBufferAsBlob(fallbackBytes);
    }

    private async syncSharedFileItems(
        items: FotosShareInboxQueuedItem[],
        ownedEntriesByHash: Map<string, FotosEntry> = new Map(),
    ): Promise<FotosSharedFileImportSummary> {
        const syncedEntries: FotosSharedFileImportEntry[] = [];
        const issues: FotosSharedFileImportIssue[] = [];
        const platform = Platform.OS === 'android' ? 'android' : 'ios';

        for (const item of items) {
            let unconsumedThumbnailUri: string | undefined;
            try {
                const observer = this.requireOwner();
                const mime = item.mimeType ?? mimeFromFilename(item.originalName);
                const inspected = await this.inspectSharedFile(item.fileUri, mime);
                unconsumedThumbnailUri = inspected.thumbnailUri;
                const contentHash = inspected.contentHash;

                const matchedOwned = ownedEntriesByHash.get(contentHash);
                if (matchedOwned) {
                    syncedEntries.push({
                        locator: item.fileUri,
                        contentHash,
                        originalName: matchedOwned.originalFilename ?? item.originalName,
                        mimeType: matchedOwned.mime ?? mime,
                        matchedExisting: true,
                    });
                    continue;
                }

                const entry: FotosEntry = {
                    $type$: 'FotosEntry',
                    contentHash,
                    streamId: contentHash,
                    mime,
                    size: inspected.byteSize,
                    updatedAt: timestampOrNow(item.createdAt),
                    sourcePath: `Shared Files/${contentHash}.${fileExtension(item.originalName)}`,
                    folderPath: 'Shared Files',
                    originalFilename: item.originalName,
                    ...(inspected.width && inspected.width > 0 ? {exifWidth: inspected.width} : {}),
                    ...(inspected.height && inspected.height > 0 ? {exifHeight: inspected.height} : {}),
                };

                const entryIdHash = await this.deps.calculateIdHashOfObj(entry as object) as SHA256IdHash<FotosEntry>;
                const existingEntry = await this.readVersionedObject<FotosEntry>(entryIdHash);

                const originalBlob = await this.storeSharedOriginalBlob(item.fileUri, inspected.fallbackBytes);
                const originalVariant = createFotosMediaVariant({
                    contentHash,
                    family: entryIdHash,
                    role: 'original',
                    mime,
                    byteSize: entry.size,
                    ...(inspected.width && inspected.width > 0 ? {width: inspected.width} : {}),
                    ...(inspected.height && inspected.height > 0 ? {height: inspected.height} : {}),
                    createdAt: existingEntry?.capturedAt ?? entry.capturedAt,
                    label: item.originalName,
                    blob: originalBlob.hash,
                });
                const variantResult = await this.deps.storeVersionedObject(originalVariant as object);
                let thumbnailResult: (StoredVersionedObject & {blob: SHA256Hash<BLOB>}) | undefined;
                if (unconsumedThumbnailUri) {
                    const thumbUri = unconsumedThumbnailUri;
                    unconsumedThumbnailUri = undefined;
                    try {
                        thumbnailResult = await this.storeThumbnail(
                            thumbUri,
                            entryIdHash,
                            variantResult.idHash as SHA256IdHash<FotosMediaVariant>,
                        );
                    } catch (thumbError) {
                        console.warn('[FotosShareInbox] Ignoring invalid shared media thumbnail:', thumbError);
                    }
                }
                const deviceId = this.deps.getInstanceId();

                const locator = createFotosMediaLocator({
                    variant: variantResult.idHash as SHA256IdHash<FotosMediaVariant>,
                    platform,
                    kind: 'filesystem-path',
                    scope: 'shared-cache',
                    locator: item.fileUri,
                    ...(deviceId ? { deviceId } : {}),
                    lastVerifiedAt: entry.updatedAt,
                });
                const locatorResult = await this.deps.storeVersionedObject(locator as object);
                const sourceState = await this.storeShareIntentSourceState({
                    locator: item.fileUri,
                    filename: item.originalName,
                    contentHash,
                    batchId: item.batchId,
                    updatedAt: entry.updatedAt,
                });

                const mergedVariants = new Set(existingEntry?.variants ?? new Set<SHA256Hash<FotosMediaVariant>>());
                mergedVariants.add(variantResult.hash as SHA256Hash<FotosMediaVariant>);
                if (thumbnailResult) {
                    mergedVariants.add(thumbnailResult.hash as SHA256Hash<FotosMediaVariant>);
                }

                const mergedEntry: FotosEntry = {
                    ...entry,
                    ...(existingEntry ?? {}),
                    ...(thumbnailResult && !existingEntry?.thumb ? {thumb: thumbnailResult.blob} : {}),
                    updatedAt: entry.updatedAt,
                    streamId: existingEntry?.streamId ?? entry.streamId,
                    variants: mergedVariants,
                };

                mergedEntry.acquisitionObservations = new Set([
                    ...(existingEntry?.acquisitionObservations ?? []),
                    await recordFotosAcquisition({
                        observer: observer as SHA256IdHash<Person>,
                        originalVariant: variantResult.hash as SHA256Hash<FotosMediaVariant>,
                        context: {acquiredAt: Date.now(), surface: 'shared-file', source: item.fileUri},
                    }),
                ]);
                const entryResult = await this.deps.storeVersionedObject(mergedEntry as object);
                await appendFotosDeviceBookContent(this.deps, {
                    deviceId: deviceId ?? platform,
                    role: 'mobile',
                    entries: [entryResult.hash as SHA256Hash<FotosEntry>],
                    sourceIdHashes: [sourceState.sourceIdHash as any],
                    entryIdHashes: [sourceState.entryIdHash as any],
                    variants: mergedVariants,
                    locators: [locatorResult.hash as SHA256Hash<FotosMediaLocator>],
                });
                await appendMediaBookContent(this.deps, {
                    author: observer as SHA256IdHash<Person>,
                    deviceId: deviceId ?? platform,
                    sourceIdHashes: [sourceState.sourceIdHash],
                    entryIdHashes: [sourceState.entryIdHash],
                    sourceRefs: sourceState.sourceRef ? [sourceState.sourceRef] : undefined,
                    artifactIdHashes: [
                        String(entryResult.idHash),
                        String(variantResult.idHash),
                        ...(thumbnailResult ? [String(thumbnailResult.idHash)] : []),
                        String(locatorResult.idHash),
                    ],
                });

                await this.addEntriesToManifest([entryResult.hash as SHA256Hash<FotosEntry>]);
                ownedEntriesByHash.set(contentHash, mergedEntry);
                syncedEntries.push({
                    locator: item.fileUri,
                    contentHash,
                    originalName: mergedEntry.originalFilename ?? item.originalName,
                    mimeType: mergedEntry.mime ?? mime,
                    matchedExisting: false,
                });
            } catch (error) {
                issues.push({
                    locator: item.fileUri,
                    filename: item.originalName,
                    reason: error instanceof Error ? error.message : String(error),
                });
            } finally {
                if (unconsumedThumbnailUri) {
                    deleteTemporaryFile(unconsumedThumbnailUri);
                }
            }
        }

        return {
            batchCount: new Set(items.map((item) => item.batchId)).size,
            requestedCount: items.length,
            syncedCount: syncedEntries.length,
            skippedCount: issues.length,
            syncedEntries,
            issues,
        };
    }

    private readLocalBytes(localUri: string): Promise<Uint8Array> {
        return new File(localUri).bytes();
    }

    private async computeContentHash(bytes: Uint8Array): Promise<string> {
        return this.digestBytes(normalizeImageBytesForContentHash(bytes));
    }

    private async digestBytes(bytes: Uint8Array): Promise<string> {
        const digestInput = Uint8Array.from(bytes);
        return toHex(await Crypto.digest(Crypto.CryptoDigestAlgorithm.SHA256, digestInput));
    }

    private async storeLocalLocator(
        variant: SHA256IdHash<FotosMediaVariant>,
        assetId: string,
        lastVerifiedAt?: string,
    ): Promise<{ hash: SHA256Hash<FotosMediaLocator>; idHash: SHA256IdHash<FotosMediaLocator> }> {
        const deviceId = this.deps.getInstanceId();
        if (!this.galleryLocator) throw new Error('Photo-library locators require iOS or Android.');
        const locator = createFotosMediaLocator({
            variant,
            ...this.galleryLocator,
            scope: 'device-local',
            locator: assetId,
            ...(deviceId ? { deviceId } : {}),
            ...(lastVerifiedAt ? { lastVerifiedAt } : {}),
        });

        const stored = await this.deps.storeVersionedObject(locator as object);
        return {
            hash: stored.hash as SHA256Hash<FotosMediaLocator>,
            idHash: stored.idHash as SHA256IdHash<FotosMediaLocator>,
        };
    }

    private makeMobileLibrarySourceObject(options?: {
        checkpoint?: FotosMobileSourceCheckpoint;
        predecessor?: SHA256Hash<Source>;
    }): Source {
        const platform = Platform.OS;
        const deviceId = this.deps.getInstanceId() ?? platform;
        const checkpointJson = options?.checkpoint && (
            options.checkpoint.completedAt !== undefined
            || options.checkpoint.newestCreationTime !== undefined
            || options.checkpoint.oldestScannedCreationTime !== undefined
            || options.checkpoint.discoveredCount !== undefined
        ) ? JSON.stringify(options.checkpoint) : undefined;
        return createMediaSource({
            family: 'mobile-library',
            locator: 'expo-media-library',
            platform,
            deviceId,
            title: `${platform} Photo Library`,
            ...(checkpointJson ? {checkpoint: checkpointJson} : {}),
            ...(options?.predecessor ? {predecessor: options.predecessor} : {}),
        });
    }

    private async readMobileLibrarySource(): Promise<{
        id: string;
        idHash: string;
        hash?: string;
        checkpoint: FotosMobileSourceCheckpoint;
    } | null> {
        const base = this.makeMobileLibrarySourceObject();
        const idHash = await this.deps.calculateIdHashOfObj(base as object);
        try {
            const existing = await this.deps.getObjectByIdHash(idHash);
            const obj = existing.obj as Source;
            const loaded = {
                id: obj.id ?? base.id,
                idHash,
                ...(existing.hash ? {hash: existing.hash} : {}),
                checkpoint: parseSourceCheckpoint(obj.checkpoint),
            };
            this.mobileSource = loaded;
            return loaded;
        } catch (error) {
            if (error instanceof Error && error.name === 'FileNotFoundError') return null;
            throw error;
        }
    }

    private async ensureMobileLibrarySource(): Promise<{
        id: string;
        idHash: string;
        hash?: string;
        checkpoint: FotosMobileSourceCheckpoint;
    }> {
        if (this.mobileSource) return this.mobileSource;
        const existing = await this.readMobileLibrarySource();
        if (existing) return existing;
        const created = this.makeMobileLibrarySourceObject();
        const stored = await this.deps.storeVersionedObject(created as object);
        this.mobileSource = {
            id: created.id,
            idHash: stored.idHash,
            hash: stored.hash,
            checkpoint: {v: 1},
        };
        return this.mobileSource;
    }

    private async advanceMobileLibraryCheckpoint(patch: Partial<Omit<FotosMobileSourceCheckpoint, 'v'>>): Promise<void> {
        const current = await this.ensureMobileLibrarySource();
        const next: FotosMobileSourceCheckpoint = {
            v: 1,
            ...(current.checkpoint.completedAt !== undefined ? {completedAt: current.checkpoint.completedAt} : {}),
            ...(current.checkpoint.newestCreationTime !== undefined ? {newestCreationTime: current.checkpoint.newestCreationTime} : {}),
            ...(current.checkpoint.oldestScannedCreationTime !== undefined ? {oldestScannedCreationTime: current.checkpoint.oldestScannedCreationTime} : {}),
            ...(current.checkpoint.discoveredCount !== undefined ? {discoveredCount: current.checkpoint.discoveredCount} : {}),
        };
        if (patch.completedAt !== undefined) {
            next.completedAt = patch.completedAt;
        }
        if (patch.newestCreationTime !== undefined) {
            next.newestCreationTime = next.newestCreationTime === undefined
                ? patch.newestCreationTime
                : Math.max(next.newestCreationTime, patch.newestCreationTime);
        }
        if (patch.oldestScannedCreationTime !== undefined) {
            next.oldestScannedCreationTime = next.oldestScannedCreationTime === undefined
                ? patch.oldestScannedCreationTime
                : Math.min(next.oldestScannedCreationTime, patch.oldestScannedCreationTime);
        }
        if (patch.discoveredCount !== undefined && Number.isFinite(patch.discoveredCount) && patch.discoveredCount >= 0) {
            next.discoveredCount = Math.floor(patch.discoveredCount);
        }
        if (
            next.completedAt === current.checkpoint.completedAt
            && next.newestCreationTime === current.checkpoint.newestCreationTime
            && next.oldestScannedCreationTime === current.checkpoint.oldestScannedCreationTime
            && next.discoveredCount === current.checkpoint.discoveredCount
        ) {
            return;
        }
        const updated = this.makeMobileLibrarySourceObject({
            checkpoint: next,
            ...(current.hash ? {predecessor: current.hash as SHA256Hash<Source>} : {}),
        });
        const stored = await this.deps.storeVersionedObject(updated as object);
        this.mobileSource = {
            id: current.id,
            idHash: stored.idHash,
            hash: stored.hash,
            checkpoint: next,
        };
        if (this.sourceEntriesCacheState) {
            this.sourceEntriesCacheState.sourceIdHash = stored.idHash;
            this.sourceEntriesCacheState.sourceHash = stored.hash;
            this.scheduleSourceEntriesCacheWrite();
        }
    }

    private async storeMobileLibrarySourceState(params: {
        assetId: string;
        filename: string;
        contentHash: string;
        updatedAt?: number;
        deferInMemoryCommit?: boolean;
    }): Promise<{ sourceIdHash: string; entryIdHash: string; sourceRef: string }> {
        const platform = Platform.OS;
        const source = await this.ensureMobileLibrarySource();
        const updatedAt = params.updatedAt && params.updatedAt > 0 ? params.updatedAt : undefined;
        const sourceEntry = createMediaSourceEntry({
            sourceId: source.id,
            sourceIdHash: source.idHash,
            entryKind: 'mobile-asset',
            locator: params.assetId,
            title: params.filename,
            summary: `${platform} media library asset`,
            contentHash: params.contentHash,
            ...(updatedAt !== undefined ? {updatedAt} : {}),
        });
        const storedEntry = await this.deps.storeVersionedObject(sourceEntry as object);
        if (!params.deferInMemoryCommit) {
            this.knownSourceEntries.set(params.assetId, {
                status: 'synced',
                updatedAt: updatedAt ?? 0,
            });
        }
        return {
            sourceIdHash: source.idHash,
            entryIdHash: storedEntry.idHash,
            sourceRef: String(sourceEntry.sourceRef ?? ''),
        };
    }

    private async recordDeferredSourceEntry(asset: FotosPhotoKitAsset, batch?: PublishBatch): Promise<void> {
        await this.recordNonSyncedSourceEntry(asset, 'deferred', 'icloud-deferred', batch);
    }

    private async recordSkippedSourceEntry(
        asset: Pick<FotosPhotoKitAsset, 'id' | 'filename' | 'modificationTime'>,
        reason: string,
        batch?: PublishBatch,
    ): Promise<void> {
        const trimmedReason = reason.trim().slice(0, 240);
        const summary = trimmedReason ? `sync-skipped: ${trimmedReason}` : 'sync-skipped';
        await this.recordNonSyncedSourceEntry(asset, 'skipped', summary, batch);
    }

    private async recordNonSyncedSourceEntry(
        asset: Pick<FotosPhotoKitAsset, 'id' | 'filename' | 'modificationTime'>,
        status: 'deferred' | 'skipped',
        summary: string,
        batch?: PublishBatch,
    ): Promise<void> {
        const modTime = normalizeModTime(asset.modificationTime);
        const existing = this.knownSourceEntries.get(asset.id);
        if (existing?.status === status && (modTime === 0 || existing.updatedAt >= modTime)) {
            return;
        }
        const owner = this.deps.getOwnerId();
        if (!owner) return;
        try {
            const source = await this.ensureMobileLibrarySource();
            const sourceEntry = createMediaSourceEntry({
                sourceId: source.id,
                sourceIdHash: source.idHash,
                entryKind: 'mobile-asset',
                locator: asset.id,
                title: asset.filename || asset.id,
                summary,
                ...(modTime > 0 ? {updatedAt: modTime} : {}),
            });
            const storedEntry = await this.deps.storeVersionedObject(sourceEntry as object);
            if (batch) {
                batch.mediaSourceIdHashes.add(source.idHash);
                batch.mediaEntryIdHashes.add(storedEntry.idHash);
                if (sourceEntry.sourceRef) batch.mediaSourceRefs.add(String(sourceEntry.sourceRef));
                batch.stagedNonSyncedAssets.push({
                    assetId: asset.id,
                    sourceEntryIdHash: storedEntry.idHash,
                    status,
                    updatedAt: modTime,
                });
            } else {
                const deviceId = this.deps.getInstanceId() ?? Platform.OS;
                const mediaBookResult = await appendMediaBookContent(this.deps, {
                    author: owner as SHA256IdHash<Person>,
                    deviceId,
                    sourceIdHashes: [source.idHash],
                    entryIdHashes: [storedEntry.idHash],
                    sourceRefs: sourceEntry.sourceRef ? [String(sourceEntry.sourceRef)] : undefined,
                });
                this.knownSourceEntries.set(asset.id, {status, updatedAt: modTime});
                this.recordSourceEntriesCacheUpdates(String(mediaBookResult?.stored?.hash ?? ''), [{
                    entryIdHash: storedEntry.idHash,
                    resolution: {locator: asset.id, status, updatedAt: modTime},
                }]);
            }
        } catch (error) {
            console.warn(`[FotosPhotoKit] Failed to record ${status} SourceEntry in DAG`, error);
        }
    }

    private async flushPublishBatch(batch: PublishBatch): Promise<void> {
        const hasDevice = batch.deviceEntries.size > 0;
        const hasMedia = batch.mediaEntryIdHashes.size > 0;
        const hasManifest = batch.manifestEntries.size > 0;
        if (!hasDevice && !hasMedia && !hasManifest) return;

        const observer = this.requireOwner();
        const deviceId = this.deps.getInstanceId() ?? Platform.OS;
        let nextDeviceBookHash = '';
        let nextMediaBookHash = '';
        if (hasDevice) {
            const result = await appendFotosDeviceBookContent(this.deps, {
                deviceId,
                role: 'mobile',
                entries: batch.deviceEntries,
                sourceIdHashes: [...batch.deviceSourceIdHashes] as any,
                entryIdHashes: [...batch.deviceEntryIdHashes] as any,
                variants: batch.deviceVariants,
                locators: batch.deviceLocators,
            });
            nextDeviceBookHash = String(result?.stored?.hash ?? '');
        }
        if (hasMedia) {
            const result = await appendMediaBookContent(this.deps, {
                author: observer as SHA256IdHash<Person>,
                deviceId,
                sourceIdHashes: [...batch.mediaSourceIdHashes],
                entryIdHashes: [...batch.mediaEntryIdHashes],
                sourceRefs: batch.mediaSourceRefs.size > 0 ? [...batch.mediaSourceRefs] : undefined,
                artifactIdHashes: batch.mediaArtifactIdHashes.size > 0 ? [...batch.mediaArtifactIdHashes] : undefined,
            });
            nextMediaBookHash = String(result?.stored?.hash ?? '');
        }
        if (hasManifest) {
            await this.addEntriesToManifest(batch.manifestEntries);
        }
        const locatorCacheUpdates: Array<{locatorHash: string; resolution: CachedDeviceLocatorResolution}> = [];
        const sourceCacheUpdates: Array<{entryIdHash: string; resolution: CachedSourceEntryResolution}> = [];
        for (const staged of batch.stagedNonSyncedAssets) {
            this.knownSourceEntries.set(staged.assetId, {status: staged.status, updatedAt: staged.updatedAt});
            if (staged.sourceEntryIdHash) {
                sourceCacheUpdates.push({
                    entryIdHash: staged.sourceEntryIdHash,
                    resolution: {locator: staged.assetId, status: staged.status, updatedAt: staged.updatedAt},
                });
            }
        }
        for (const staged of batch.stagedLocalAssets) {
            this.rememberLocalAsset(staged.contentHash, staged.assetId);
            if (staged.blobHash) this.rememberLocalBlobAsset(staged.blobHash, staged.assetId);
            this.setLocalPhotoHash(staged.assetId, staged.contentHash);
            if (staged.verifiedAt) this.assetVerificationTimes.set(staged.assetId, staged.verifiedAt);
            this.knownSourceEntries.set(staged.assetId, {status: 'synced', updatedAt: staged.updatedAt});
            this.clearDeferredAsset(staged.assetId);
            if (staged.locatorHash) {
                locatorCacheUpdates.push({
                    locatorHash: staged.locatorHash,
                    resolution: {
                        assetId: staged.assetId,
                        contentHash: staged.contentHash,
                        ...(staged.blobHash ? {blobHash: staged.blobHash} : {}),
                        lastVerifiedAt: staged.verifiedAt ?? '',
                    },
                });
            }
            if (staged.sourceEntryIdHash) {
                sourceCacheUpdates.push({
                    entryIdHash: staged.sourceEntryIdHash,
                    resolution: {locator: staged.assetId, status: 'synced', updatedAt: staged.updatedAt},
                });
            }
        }
        if (nextDeviceBookHash) {
            this.recordDeviceLocatorCacheUpdates(nextDeviceBookHash, locatorCacheUpdates);
        }
        if (nextMediaBookHash) {
            this.recordSourceEntriesCacheUpdates(nextMediaBookHash, sourceCacheUpdates);
        }
    }

    private rollbackStagedBlobAssets(batch: PublishBatch): void {
        for (const staged of batch.stagedLocalAssets) {
            if (staged.addedBlobAsset && staged.blobHash) {
                this.forgetLocalBlobAsset(staged.blobHash, staged.assetId);
            }
        }
    }

    private async storeShareIntentSourceState(params: {
        locator: string;
        filename: string;
        contentHash: string;
        batchId: string;
        updatedAt?: string;
    }): Promise<{ sourceIdHash: string; entryIdHash: string; sourceRef: string }> {
        const platform = Platform.OS;
        const deviceId = this.deps.getInstanceId() ?? platform;
        const source = createMediaSource({
            family: 'share-intent',
            locator: params.batchId,
            platform,
            deviceId,
            title: `${platform} Share Intent`,
        });
        const storedSource = await this.deps.storeVersionedObject(source as object);
        const sourceEntry = createMediaSourceEntry({
            sourceId: source.id,
            sourceIdHash: storedSource.idHash,
            entryKind: 'shared-file',
            locator: params.locator,
            title: params.filename,
            summary: `${platform} shared import`,
            contentHash: params.contentHash,
        });
        const storedEntry = await this.deps.storeVersionedObject(sourceEntry as object);
        return {
            sourceIdHash: storedSource.idHash,
            entryIdHash: storedEntry.idHash,
            sourceRef: String(sourceEntry.sourceRef ?? ''),
        };
    }

    private async readVersionedObject<T>(idHash: string): Promise<T | null> {
        try {
            const existing = await this.deps.getObjectByIdHash(idHash);
            return existing.obj as T;
        } catch (error) {
            if (error instanceof Error && error.name === 'FileNotFoundError') return null;
            throw error;
        }
    }

    private async readVersionedObjectWithHash<T>(idHash: string): Promise<{obj: T; hash: string} | null> {
        try {
            const existing = await this.deps.getObjectByIdHash(idHash);
            if (!existing?.obj) return null;
            return {obj: existing.obj as T, hash: String(existing.hash ?? '')};
        } catch (error) {
            if (error instanceof Error && error.name === 'FileNotFoundError') return null;
            throw error;
        }
    }

    /**
     * Resolve owned FotosEntry objects for a target set of content hashes in O(|targets|)
     * via direct id-hash lookups instead of scanning the entire library manifest.
     * Falls back to a batched manifest scan only for any target whose owned version hash
     * is not the current version head.
     */
    private async resolveOwnedEntriesForContentHashes(
        manifest: FotosManifest,
        contentHashes: Iterable<string>,
    ): Promise<Map<string, FotosEntry>> {
        const targets = Array.from(new Set(contentHashes)).filter(Boolean);
        const resolved = new Map<string, FotosEntry>();
        if (targets.length === 0 || manifest.entries.size === 0) return resolved;

        const unresolved = new Set<string>();
        for (let offset = 0; offset < targets.length; offset += 16) {
            const chunk = targets.slice(offset, offset + 16);
            await Promise.all(chunk.map(async contentHash => {
                try {
                    const entryIdHash = await this.deps.calculateIdHashOfObj({
                        $type$: 'FotosEntry',
                        contentHash,
                    }) as SHA256IdHash<FotosEntry>;
                    const existing = await this.readVersionedObjectWithHash<FotosEntry>(entryIdHash);
                    if (
                        existing?.obj?.$type$ === 'FotosEntry'
                        && existing.hash
                        && manifest.entries.has(existing.hash as SHA256Hash<FotosEntry>)
                    ) {
                        resolved.set(contentHash, existing.obj);
                        return;
                    }
                } catch {
                    // Fall through to manifest fallback if needed.
                }
                unresolved.add(contentHash);
            }));
        }

        if (unresolved.size === 0) return resolved;

        const entryRefs = [...manifest.entries];
        for (let offset = 0; offset < entryRefs.length && unresolved.size > 0; offset += 32) {
            const loaded = await Promise.all(entryRefs.slice(offset, offset + 32).map(async hash => {
                try {
                    const entry = await getObject(hash) as FotosEntry | undefined;
                    return entry?.$type$ === 'FotosEntry' ? entry : undefined;
                } catch {
                    return undefined;
                }
            }));
            for (const entry of loaded) {
                if (entry && unresolved.has(entry.contentHash)) {
                    resolved.set(entry.contentHash, entry);
                    unresolved.delete(entry.contentHash);
                }
            }
        }
        return resolved;
    }

    private requireOwner(): string {
        const owner = this.deps.getOwnerId();
        if (!owner) throw new Error('Fotos acquisition requires the local owner identity');
        getOwnedFotosManifestId(owner);
        return owner;
    }

    private rememberLocalAsset(contentHash: string, assetId: string): void {
        const ids = this.localAssets.get(contentHash) ?? new Set<string>();
        ids.add(assetId);
        this.localAssets.set(contentHash, ids);
    }

    private rememberLocalBlobAsset(blobHash: string, assetId: string): void {
        const ids = this.localBlobAssets.get(blobHash) ?? new Set<string>();
        ids.add(assetId);
        this.localBlobAssets.set(blobHash, ids);
    }

    private forgetLocalBlobAsset(blobHash: string, assetId: string): void {
        const ids = this.localBlobAssets.get(blobHash);
        if (!ids) return;
        ids.delete(assetId);
        if (ids.size === 0) this.localBlobAssets.delete(blobHash);
    }

    private async ensureDeviceLocatorIndex(): Promise<void> {
        this.deviceLocatorLoad ??= this.hydrateDeviceLocators().catch(error => {
            this.deviceLocatorLoad = undefined;
            throw error;
        });
        await this.deviceLocatorLoad;
    }

    private async ensureSourceEntryIndex(): Promise<void> {
        this.sourceEntryLoad ??= this.hydrateSourceEntries().catch(error => {
            this.sourceEntryLoad = undefined;
            throw error;
        });
        await this.sourceEntryLoad;
    }

    private async ensureLocalAssetIndex(): Promise<void> {
        await Promise.all([this.ensureDeviceLocatorIndex(), this.ensureSourceEntryIndex()]);
    }

    private isAssetHandledInDag(assetId: string, modTime: number): boolean {
        if (this.albumAssetHashes.has(assetId)) {
            const known = this.knownSourceEntries.get(assetId);
            return !known || modTime === 0 || known.updatedAt === 0 || known.updatedAt >= modTime;
        }
        if (this.deferredAssets.has(assetId)) return true;
        const known = this.knownSourceEntries.get(assetId);
        if (known && (modTime === 0 || known.updatedAt === 0 || known.updatedAt >= modTime)) {
            return true;
        }
        return false;
    }

    private applyDeviceLocatorResolution(resolved: CachedDeviceLocatorResolution): void {
        this.rememberLocalAsset(resolved.contentHash, resolved.assetId);
        if (resolved.blobHash) this.rememberLocalBlobAsset(resolved.blobHash, resolved.assetId);
        const currentHash = this.albumAssetHashes.get(resolved.assetId);
        const currentTime = this.assetVerificationTimes.get(resolved.assetId) ?? '';
        const lastVerifiedAt = resolved.lastVerifiedAt;
        if (!currentHash || lastVerifiedAt > currentTime || (lastVerifiedAt === currentTime && resolved.contentHash < currentHash)) {
            this.setLocalPhotoHash(resolved.assetId, resolved.contentHash);
            this.assetVerificationTimes.set(resolved.assetId, lastVerifiedAt);
        }
    }

    private applySourceEntryResolution(resolved: CachedSourceEntryResolution): void {
        const current = this.knownSourceEntries.get(resolved.locator);
        // Indexed SourceEntry (with contentHash) supersedes deferred/skipped entries; newer updatedAt wins.
        if (
            !current
            || resolved.updatedAt > current.updatedAt
            || (resolved.updatedAt === current.updatedAt && sourceEntryStatusRank(resolved.status) >= sourceEntryStatusRank(current.status))
            || (current.status !== 'synced' && resolved.status === 'synced' && resolved.updatedAt >= current.updatedAt)
        ) {
            this.knownSourceEntries.set(resolved.locator, {status: resolved.status, updatedAt: resolved.updatedAt});
        }
    }

    private scheduleDeviceLocatorCacheWrite(): void {
        if (this.closed) return;
        const state = this.deviceLocatorCacheState;
        if (!state || !state.bookHash) return;
        if (this.deviceLocatorCacheWriteTimer !== undefined) {
            clearTimeout(this.deviceLocatorCacheWriteTimer);
        }
        this.deviceLocatorCacheWriteTimer = setTimeout(() => {
            this.deviceLocatorCacheWriteTimer = undefined;
            if (this.closed) return;
            const current = this.deviceLocatorCacheState;
            if (!current || !current.bookHash) return;
            writeDeviceLocatorCache({
                v: 2,
                deviceId: current.deviceId,
                bookHash: current.bookHash,
                locatorsByHash: {...current.locatorsByHash},
            });
        }, 1000);
    }

    private recordDeviceLocatorCacheUpdates(
        bookHash: string,
        updates: ReadonlyArray<{locatorHash: string; resolution: CachedDeviceLocatorResolution}>,
    ): void {
        if (!bookHash) return;
        const deviceId = this.deps.getInstanceId();
        if (!deviceId) return;
        if (!this.deviceLocatorCacheState) {
            if (!this.deviceLocatorHydrated) return;
            this.deviceLocatorCacheState = {deviceId, bookHash, locatorsByHash: {}};
        }
        if (this.deviceLocatorCacheState.deviceId !== deviceId) return;
        for (const update of updates) {
            this.deviceLocatorCacheState.locatorsByHash[update.locatorHash] = update.resolution;
        }
        this.deviceLocatorCacheState.bookHash = bookHash;
        this.scheduleDeviceLocatorCacheWrite();
    }

    private scheduleSourceEntriesCacheWrite(): void {
        if (this.closed) return;
        const state = this.sourceEntriesCacheState;
        if (!state || !state.mediaBookHash || !state.sourceHash || !state.sourceIdHash) return;
        if (this.sourceEntriesCacheWriteTimer !== undefined) {
            clearTimeout(this.sourceEntriesCacheWriteTimer);
        }
        this.sourceEntriesCacheWriteTimer = setTimeout(() => {
            this.sourceEntriesCacheWriteTimer = undefined;
            if (this.closed) return;
            const current = this.sourceEntriesCacheState;
            if (!current || !current.mediaBookHash || !current.sourceHash || !current.sourceIdHash) return;
            writeSourceEntriesCache({
                v: 1,
                deviceId: current.deviceId,
                sourceIdHash: current.sourceIdHash,
                sourceHash: current.sourceHash,
                mediaBookHash: current.mediaBookHash,
                entriesByIdHash: {...current.entriesByIdHash},
            });
        }, 1000);
    }

    private recordSourceEntriesCacheUpdates(
        mediaBookHash: string,
        updates: ReadonlyArray<{entryIdHash: string; resolution: CachedSourceEntryResolution}>,
    ): void {
        if (!mediaBookHash) return;
        const deviceId = this.deps.getInstanceId();
        const sourceIdHash = this.mobileSource?.idHash ?? '';
        const sourceHash = this.mobileSource?.hash ?? '';
        if (!deviceId || !sourceIdHash || !sourceHash) return;
        if (!this.sourceEntriesCacheState) {
            if (!this.sourceEntryLoad) return;
            this.sourceEntriesCacheState = {
                deviceId,
                sourceIdHash,
                sourceHash,
                mediaBookHash,
                entriesByIdHash: {},
            };
        }
        if (this.sourceEntriesCacheState.deviceId !== deviceId) return;
        for (const update of updates) {
            this.sourceEntriesCacheState.entriesByIdHash[update.entryIdHash] = update.resolution;
        }
        this.sourceEntriesCacheState.sourceIdHash = sourceIdHash;
        this.sourceEntriesCacheState.sourceHash = sourceHash;
        this.sourceEntriesCacheState.mediaBookHash = mediaBookHash;
        this.scheduleSourceEntriesCacheWrite();
    }

    private async hydrateDeviceLocators(): Promise<void> {
        if (!this.galleryLocator) {
            this.deviceLocatorHydrated = true;
            return;
        }
        const deviceId = this.deps.getInstanceId();
        if (!deviceId) throw new Error('The gallery requires the local device identity');

        const bookId = await this.deps.calculateIdHashOfObj({$type$: 'FotosDeviceBook', id: makeFotosDeviceBookId(deviceId)});
        const storedBook = await this.readVersionedObjectWithHash<FotosDeviceBook>(bookId);
        const book = storedBook?.obj ?? null;
        const bookHash = storedBook?.hash ?? '';
        const locatorHashes = [...(book?.locators ?? [])];

        const diskCache = readDeviceLocatorCache(deviceId);
        if (bookHash && diskCache && diskCache.bookHash === bookHash) {
            const locatorsByHash: Record<string, CachedDeviceLocatorResolution | null> = {};
            for (const hash of locatorHashes) {
                const key = String(hash);
                const cached = diskCache.locatorsByHash[key] ?? null;
                locatorsByHash[key] = cached;
                if (cached) this.applyDeviceLocatorResolution(cached);
            }
            this.deviceLocatorCacheState = {deviceId, bookHash, locatorsByHash};
            this.deviceLocatorHydrated = true;
            return;
        }

        const cachedByHash = diskCache?.locatorsByHash ?? {};
        const nextByHash: Record<string, CachedDeviceLocatorResolution | null> = {};
        const uncachedHashes: SHA256Hash<FotosMediaLocator>[] = [];
        for (const hash of locatorHashes) {
            const key = String(hash);
            if (Object.prototype.hasOwnProperty.call(cachedByHash, key)) {
                const cached = cachedByHash[key];
                nextByHash[key] = cached;
                if (cached) this.applyDeviceLocatorResolution(cached);
            } else {
                uncachedHashes.push(hash);
            }
        }

        const variantCache = new Map<string, Promise<FotosMediaVariant | null>>();
        const readVariant = (variantIdHash: string): Promise<FotosMediaVariant | null> => {
            let cached = variantCache.get(variantIdHash);
            if (!cached) {
                cached = this.readVersionedObject<FotosMediaVariant>(variantIdHash);
                variantCache.set(variantIdHash, cached);
            }
            return cached;
        };

        const maybeYield = createEventLoopYielder();
        for (let offset = 0; offset < uncachedHashes.length; offset += 64) {
            const chunk = uncachedHashes.slice(offset, offset + 64);
            const batch = await Promise.all(chunk.map(async hash => {
                const key = String(hash);
                let locator: FotosMediaLocator;
                try {
                    locator = await getObject(hash);
                } catch (error) {
                    if (error instanceof Error && error.name === 'FileNotFoundError') {
                        return {key, resolved: null as CachedDeviceLocatorResolution | null};
                    }
                    throw error;
                }
                if (!locator || !this.isDeviceGalleryLocator(locator, deviceId)) {
                    return {key, resolved: null as CachedDeviceLocatorResolution | null};
                }
                const variant = await readVariant(locator.variant);
                if (variant?.role !== 'original') {
                    return {key, resolved: null as CachedDeviceLocatorResolution | null};
                }
                return {
                    key,
                    resolved: {
                        assetId: locator.locator,
                        contentHash: variant.contentHash,
                        ...(variant.blob ? {blobHash: String(variant.blob)} : {}),
                        lastVerifiedAt: locator.lastVerifiedAt ?? '',
                    } satisfies CachedDeviceLocatorResolution,
                };
            }));
            for (const item of batch) {
                nextByHash[item.key] = item.resolved;
                if (item.resolved) this.applyDeviceLocatorResolution(item.resolved);
            }
            if (offset + 64 < uncachedHashes.length) {
                await maybeYield();
            }
        }

        this.deviceLocatorCacheState = {deviceId, bookHash, locatorsByHash: nextByHash};
        this.deviceLocatorHydrated = true;
        if (bookHash) {
            this.scheduleDeviceLocatorCacheWrite();
        }
    }

    private async hydrateSourceEntries(): Promise<void> {
        if (!this.galleryLocator) return;
        const deviceId = this.deps.getInstanceId();
        if (!deviceId) throw new Error('The gallery requires the local device identity');

        // Hydrate mobile-library Source checkpoint and known SourceEntries directly from the ONE DAG.
        const source = await this.readMobileLibrarySource().catch(error => {
            console.warn('[FotosLibrarySync] Failed to read mobile Source checkpoint from ONE', error);
            return null;
        });
        const owner = this.deps.getOwnerId();
        if (!owner || typeof readMediaBook !== 'function') {
            return;
        }
        const mediaBook = await readMediaBook(this.deps, owner as SHA256IdHash<Person>, deviceId).catch(error => {
            console.warn('[FotosLibrarySync] Failed to read mobile MediaBook from ONE', error);
            return undefined;
        });
        const entryIdHashes = mediaBook?.obj?.entryIdHashes ?? [];
        const mediaBookHash = String((mediaBook as {hash?: unknown} | undefined)?.hash ?? '');
        const sourceIdHash = source?.idHash ?? '';
        const sourceHash = source?.hash ?? '';

        const diskCache = readSourceEntriesCache(deviceId);
        if (
            mediaBookHash
            && sourceHash
            && diskCache
            && diskCache.mediaBookHash === mediaBookHash
            && diskCache.sourceHash === sourceHash
            && diskCache.sourceIdHash === sourceIdHash
        ) {
            const entriesByIdHash: Record<string, CachedSourceEntryResolution | null> = {};
            for (const idHash of entryIdHashes) {
                const key = String(idHash);
                const cached = diskCache.entriesByIdHash[key] ?? null;
                entriesByIdHash[key] = cached;
                if (cached) this.applySourceEntryResolution(cached);
            }
            this.sourceEntriesCacheState = {deviceId, sourceIdHash, sourceHash, mediaBookHash, entriesByIdHash};
            return;
        }

        const nextByIdHash: Record<string, CachedSourceEntryResolution | null> = {};
        const maybeYield = createEventLoopYielder();
        for (let offset = 0; offset < entryIdHashes.length; offset += 64) {
            const chunk = entryIdHashes.slice(offset, offset + 64);
            const entries = await Promise.all(chunk.map(async idHash => {
                const entry = await this.readVersionedObject<SourceEntry>(idHash).catch(() => null);
                return {key: String(idHash), entry};
            }));
            for (const {key, entry} of entries) {
                if (!entry || entry.$type$ !== 'SourceEntry' || entry.kind !== 'mobile-asset') {
                    nextByIdHash[key] = null;
                    continue;
                }
                if (source && entry.sourceId !== source.idHash) {
                    nextByIdHash[key] = null;
                    continue;
                }
                const updatedAt = normalizeModTime(entry.updatedAt);
                const status: KnownSourceEntryStatus = entry.contentHash
                    ? 'synced'
                    : entry.summary === 'icloud-deferred'
                        ? 'deferred'
                        : entry.summary?.startsWith('sync-skipped')
                            ? 'skipped'
                            : 'synced';
                const resolved: CachedSourceEntryResolution = {locator: entry.locator, status, updatedAt};
                nextByIdHash[key] = resolved;
                this.applySourceEntryResolution(resolved);
            }
            if (offset + 64 < entryIdHashes.length) {
                await maybeYield();
            }
        }

        this.sourceEntriesCacheState = {deviceId, sourceIdHash, sourceHash, mediaBookHash, entriesByIdHash: nextByIdHash};
        if (mediaBookHash && sourceHash) {
            this.scheduleSourceEntriesCacheWrite();
        }
    }

    private isDeviceGalleryLocator(locator: FotosMediaLocator, deviceId: string): boolean {
        return locator.scope === 'device-local' && locator.deviceId === deviceId
            && locator.kind === this.galleryLocator?.kind && locator.platform === this.galleryLocator?.platform;
    }

    getCachedLocalPhotoHashes(): ReadonlyMap<string, string> | undefined {
        if (!this.deviceLocatorHydrated) return undefined;
        return this.localPhotoHashesSnapshot ??= new Map(this.albumAssetHashes);
    }

    async getLocalPhotoHashes(): Promise<ReadonlyMap<string, string>> {
        await this.ensureDeviceLocatorIndex();
        if (this.galleryLocator && !this.closed && !this.subscription) {
            const access = await MediaLibrary.getPermissionsAsync(false, ['photo', 'video']);
            if (access.granted && !this.closed) this.observeLibrary(access);
        }
        return this.localPhotoHashesSnapshot ??= new Map(this.albumAssetHashes);
    }

    private setLocalPhotoHash(assetId: string, contentHash: string): void {
        if (this.albumAssetHashes.get(assetId) === contentHash) return;
        this.albumAssetHashes.set(assetId, contentHash);
        this.localPhotoHashesSnapshot = undefined;
    }

    private removeLocalPhotoHash(assetId: string): void {
        if (this.albumAssetHashes.delete(assetId)) this.localPhotoHashesSnapshot = undefined;
    }

    async addPhotoTag(contentHash: string, value: string): Promise<void> {
        let tag: string;
        try {
            tag = normalizePhotoTag(value);
        } catch {
            throw new Error(`Enter a tag of up to ${MAX_FOTOS_TAG_LENGTH} characters.`);
        }
        if (!tag) throw new Error(`Enter a tag of up to ${MAX_FOTOS_TAG_LENGTH} characters.`);
        await this.enqueue(async () => {
            const owner = this.requireOwner();
            const {manifest, manifestId} = await this.requireOwnedManifest(owner);
            const references = [];
            const tags = new Set<string>();
            for (const hash of manifest.entries) {
                const entry = await getObject(hash);
                if (entry.contentHash !== contentHash) continue;
                references.push({hash, entry});
                for (const label of entry.tags ?? []) tags.add(label);
            }
            const selected = projectFotosEntryReferences(references)[0];
            if (!selected) throw new Error('Only photos in your library can be tagged.');
            if ([...tags].some(label => label.toLowerCase() === tag.toLowerCase())) return;
            if (tags.size >= MAX_FOTOS_ENTRY_TAGS) throw new Error(`A photo can have up to ${MAX_FOTOS_ENTRY_TAGS} tags.`);
            const tagged = applyFotosMetadataPatchToFotosEntry(selected.entry, {tags: [...tags, tag]});
            const stored = await this.deps.storeVersionedObject(tagged);
            await this.storeOwnedManifest(owner, manifestId, {
                ...manifest, entries: new Set([...manifest.entries, stored.hash as SHA256Hash<FotosEntry>]),
            });
        });
    }

    async updatePhotoMetadata(
        contentHash: string,
        patch: FotosMetadataPatch,
        options: {keepVersionHistory?: boolean} = {},
    ): Promise<FotosEntry> {
        return this.enqueue(async () => {
            const owner = this.requireOwner();
            const {manifest, manifestId} = await this.requireOwnedManifest(owner);
            const references = [];
            for (const hash of manifest.entries) {
                const entry = await getObject(hash);
                if (entry.contentHash !== contentHash) continue;
                references.push({hash, entry});
            }
            const selected = projectFotosEntryReferences(references)[0];
            if (!selected) throw new Error('Only photos in your library can be edited.');

            const updated = applyFotosMetadataPatchToFotosEntry(selected.entry, patch);
            const stored = await this.deps.storeVersionedObject(updated);

            if (options.keepVersionHistory !== true) {
                await this.tryCompactVersionHead(stored.idHash as SHA256IdHash<FotosEntry>);
            }

            await this.storeOwnedManifest(owner, manifestId, {
                ...manifest,
                entries: new Set([...manifest.entries, stored.hash as SHA256Hash<FotosEntry>]),
            });
            return updated;
        });
    }

    async loadPhotoContentVersions(
        contentHash: string,
        fallbackName: string,
    ): Promise<FotosContentVersions> {
        const entryIdHash = await this.deps.calculateIdHashOfObj({
            $type$: 'FotosEntry',
            contentHash,
        }) as SHA256IdHash<FotosEntry>;

        let nodes;
        let nodeHashes: Array<SHA256Hash<any>> | undefined;
        try {
            [nodes, nodeHashes] = await Promise.all([
                versionedStorage.getVersionsNodes<FotosEntry>(entryIdHash),
                versionedStorage.getVersionsNodeHashes<FotosEntry>(entryIdHash),
            ]);
        } catch {
            return {
                entryIdHash: String(entryIdHash),
                entryVersions: [],
                variants: [],
                hasOneCoreEntry: false,
            };
        }

        if (!nodes || nodes.length === 0) {
            return {
                entryIdHash: String(entryIdHash),
                entryVersions: [],
                variants: [],
                hasOneCoreEntry: false,
            };
        }

        const orderedIndexes = nodes.map((_, idx) => idx).reverse();
        const snapshots: FotosEntryVersionSnapshot[] = [];
        const seenDataHashes = new Set<string>();
        let currentEntry: FotosEntry | null = null;

        for (const idx of orderedIndexes) {
            const node = nodes[idx]!;
            const entryHash = String(node.data);
            if (seenDataHashes.has(entryHash)) continue;
            seenDataHashes.add(entryHash);

            const isCurrent = snapshots.length === 0;
            const versionNodeHash = nodeHashes?.[idx] ? String(nodeHashes[idx]) : null;
            try {
                const entry = await getObject(node.data as SHA256Hash<FotosEntry>) as FotosEntry;
                if (isCurrent) {
                    currentEntry = entry;
                }
                snapshots.push(buildFotosVersionSnapshotFromEntry(
                    entry,
                    entryHash,
                    versionNodeHash,
                    typeof node.creationTime === 'number' ? node.creationTime : null,
                    isCurrent,
                    fallbackName,
                ));
            } catch {
                snapshots.push({
                    entryHash,
                    versionNodeHash,
                    createdAt: typeof node.creationTime === 'number' ? node.creationTime : null,
                    isCurrent,
                    name: fallbackName,
                    favorite: false,
                    tags: [],
                    variantCount: 0,
                    entry: null,
                });
            }
        }

        const variantHashes = currentEntry?.variants ? [...currentEntry.variants] : [];
        const resolvedVariants = await Promise.all(variantHashes.map(async (variantHash): Promise<FotosMediaVariantInfo | null> => {
            try {
                const variant = await getObjectWithType(
                    variantHash as SHA256Hash<FotosMediaVariant>,
                    'FotosMediaVariant',
                ) as FotosMediaVariant;
                const blobHash = typeof variant.blob === 'string' && variant.blob.length > 0
                    ? variant.blob
                    : undefined;
                const hasLocalBlob = blobHash ? await exists(blobHash as SHA256Hash<BLOB>) : false;
                return {
                    variantHash: String(variantHash),
                    contentHash: variant.contentHash,
                    role: variant.role,
                    mime: variant.mime,
                    byteSize: variant.byteSize,
                    width: variant.width,
                    height: variant.height,
                    label: variant.label,
                    createdAt: variant.createdAt,
                    blobHash,
                    hasLocalBlob,
                    isVisual: FOTOS_VISUAL_VARIANT_ROLES.has(variant.role),
                };
            } catch {
                return null;
            }
        }));

        const variants = resolvedVariants
            .filter((item): item is FotosMediaVariantInfo => item !== null)
            .sort((left, right) =>
                (FOTOS_VARIANT_ROLE_ORDER[left.role] ?? 99) - (FOTOS_VARIANT_ROLE_ORDER[right.role] ?? 99)
                || (left.label ?? '').localeCompare(right.label ?? '')
                || left.variantHash.localeCompare(right.variantHash),
            );

        return {
            entryIdHash: String(entryIdHash),
            entryVersions: snapshots,
            variants,
            hasOneCoreEntry: true,
        };
    }

    async restorePhotoEntryVersion(
        contentHash: string,
        targetEntryHash: string,
        options: {keepVersionHistory?: boolean} = {},
    ): Promise<FotosEntry> {
        return this.enqueue(async () => {
            const owner = this.requireOwner();
            const {manifest, manifestId} = await this.requireOwnedManifest(owner);
            const target = await getObject(targetEntryHash as SHA256Hash<FotosEntry>) as FotosEntry;
            if (target.contentHash !== contentHash) {
                throw new Error('Version does not belong to this photo.');
            }

            const references = [];
            for (const hash of manifest.entries) {
                const entry = await getObject(hash);
                if (entry.contentHash !== contentHash) continue;
                references.push({hash, entry});
            }
            const currentEntry = projectFotosEntryReferences(references)[0]?.entry;
            const {$versionHash$: _ignored, ...targetRest} = target;
            const restored: FotosEntry = {
                ...targetRest,
                $type$: 'FotosEntry',
                updatedAt: new Date().toISOString(),
                ...(currentEntry?.variants?.size && !target.variants?.size ? {variants: currentEntry.variants} : {}),
                ...(currentEntry?.thumb && !target.thumb ? {thumb: currentEntry.thumb} : {}),
                ...(currentEntry?.acquisitionObservations?.size && !target.acquisitionObservations?.size
                    ? {acquisitionObservations: currentEntry.acquisitionObservations}
                    : {}),
            };

            const stored = await this.deps.storeVersionedObject(restored);
            if (options.keepVersionHistory !== true) {
                await this.tryCompactVersionHead(stored.idHash as SHA256IdHash<FotosEntry>);
            }
            await this.storeOwnedManifest(owner, manifestId, {
                ...manifest,
                entries: new Set([...manifest.entries, stored.hash as SHA256Hash<FotosEntry>]),
            });
            return restored;
        });
    }

    async compactPhotoEntryVersionHistory(contentHash: string): Promise<boolean> {
        return this.enqueue(async () => {
            const entryIdHash = await this.deps.calculateIdHashOfObj({
                $type$: 'FotosEntry',
                contentHash,
            }) as SHA256IdHash<FotosEntry>;
            return this.tryCompactVersionHead(entryIdHash);
        });
    }

    private async tryCompactVersionHead(entryIdHash: SHA256IdHash<FotosEntry>): Promise<boolean> {
        if (typeof this.deps.compactVersionHeadToCurrent === 'function') {
            return Boolean(await this.deps.compactVersionHeadToCurrent(entryIdHash));
        }
        if (
            this.deps.storeVersionedObject !== (versionedStorage.storeVersionedObject as unknown)
            || typeof versionedStorage.compactVersionHeadToCurrent !== 'function'
        ) {
            return false;
        }
        return Boolean(await versionedStorage.compactVersionHeadToCurrent(entryIdHash));
    }

    async getNativeAlbumSummaries(
        collectionIds?: readonly string[],
    ): Promise<ReadonlyMap<string, FotosNativeAlbumSummary>> {
        const summaries = new Map<string, FotosNativeAlbumSummary>();
        if (!this.galleryLocator) return summaries;
        if (collectionIds && collectionIds.length === 0) return summaries;
        const owner = this.deps.getOwnerId();
        const deviceId = this.deps.getInstanceId();
        if (!owner || !deviceId) return summaries;
        const permission = await MediaLibrary.getPermissionsAsync(false, ['photo', 'video']).catch(() => null);
        if (!permission?.granted) return summaries;

        const manifestId = await this.deps.calculateIdHashOfObj({
            $type$: 'FotosManifest',
            id: getOwnedFotosManifestId(owner),
        }) as SHA256IdHash<FotosManifest>;
        const manifest = await this.readVersionedObject<FotosManifest>(manifestId);
        if (!manifest?.albumBindings?.size || !manifest.collections?.size) return summaries;

        const targetIds = collectionIds ? new Set(collectionIds) : undefined;
        const albumIdsByCollectionId = await this.resolveLocalAlbumIdsByCollectionId(owner, deviceId, manifest, targetIds);
        if (albumIdsByCollectionId.size === 0) return summaries;

        const native = getFotosPhotoKit();
        const releaseCursor = (cursor: string) => native.releaseCursor(cursor);
        const albumEntries = [...albumIdsByCollectionId.entries()];
        let cursorIndex = 0;
        const worker = async () => {
            while (cursorIndex < albumEntries.length) {
                const current = albumEntries[cursorIndex++];
                if (!current) break;
                const [collectionId, albumIds] = current;
                const seenAssetIds = new Set<string>();
                let coverAssetId: string | undefined;
                for (const albumId of albumIds) {
                    try {
                        await visitFotosPhotoKitPages(
                            (offset, cursor) => native.listAlbumMembers(albumId, offset, 200, cursor),
                            releaseCursor,
                            page => {
                                if (!Array.isArray(page.assetIds)) return false;
                                for (const assetId of page.assetIds) {
                                    if (typeof assetId !== 'string' || !assetId) continue;
                                    if (!coverAssetId) coverAssetId = assetId;
                                    seenAssetIds.add(assetId);
                                }
                            },
                        );
                    } catch {
                        // Album may have been removed or restricted; skip without failing other albums.
                    }
                }
                if (seenAssetIds.size > 0) {
                    summaries.set(collectionId, {
                        albumId: albumIds[0],
                        assetCount: seenAssetIds.size,
                        ...(coverAssetId ? {coverAssetId} : {}),
                    });
                }
            }
        };
        const concurrency = Math.min(4, albumEntries.length);
        await Promise.all(Array.from({length: concurrency}, () => worker()));
        return summaries;
    }

    private async resolveLocalAlbumIdsByCollectionId(
        owner: string,
        deviceId: string,
        manifest: FotosManifest,
        targetCollectionIds?: ReadonlySet<string>,
    ): Promise<Map<string, string[]>> {
        const result = new Map<string, string[]>();
        if (!this.galleryLocator || !manifest.albumBindings?.size || !manifest.collections?.size) {
            return result;
        }
        const libraryId = await this.digestBytes(new TextEncoder().encode(deviceId));
        const bindingPrefix = `fotos-gallery-album-binding:v1:${owner}:${this.galleryLocator.platform}:${libraryId}:`;
        const collectionIdByHash = new Map<string, string>();
        if (targetCollectionIds && targetCollectionIds.size > 0) {
            await Promise.all([...targetCollectionIds].map(async collectionId => {
                const idHash = await this.deps.calculateIdHashOfObj({
                    $type$: 'FotosCollection',
                    id: collectionId,
                });
                collectionIdByHash.set(String(idHash), collectionId);
            }));
        } else {
            const collectionRefs = [...manifest.collections];
            for (let offset = 0; offset < collectionRefs.length; offset += 16) {
                const loaded = await Promise.all(collectionRefs.slice(offset, offset + 16).map(async ref => {
                    try {
                        const collection = await getObject(ref) as FotosCollection | undefined;
                        if (collection?.$type$ !== 'FotosCollection' || typeof collection.id !== 'string') return undefined;
                        const idHash = await this.deps.calculateIdHashOfObj({
                            $type$: 'FotosCollection',
                            id: collection.id,
                        });
                        return [String(idHash), collection.id] as const;
                    } catch {
                        return undefined;
                    }
                }));
                for (const item of loaded) {
                    if (item) collectionIdByHash.set(item[0], item[1]);
                }
            }
        }
        if (collectionIdByHash.size === 0) return result;

        const bindingRefs = [...manifest.albumBindings];
        for (let offset = 0; offset < bindingRefs.length; offset += 32) {
            const bindings = await Promise.all(bindingRefs.slice(offset, offset + 32).map(async bindingRef => {
                try {
                    return await getObject(bindingRef) as FotosGalleryAlbumBinding | undefined;
                } catch {
                    return undefined;
                }
            }));
            for (const binding of bindings) {
                if (binding?.$type$ !== 'FotosGalleryAlbumBinding' || typeof binding.id !== 'string') continue;
                if (!binding.id.startsWith(bindingPrefix)) continue;
                const collectionId = collectionIdByHash.get(String(binding.collection));
                if (!collectionId) continue;
                const albumId = decodeURIComponent(binding.id.slice(bindingPrefix.length));
                if (!albumId) continue;
                const existing = result.get(collectionId) ?? [];
                if (!existing.includes(albumId)) {
                    existing.push(albumId);
                    result.set(collectionId, existing);
                }
            }
        }
        return result;
    }

    private async ensureCollectionAlbumAssetsSynced(
        owner: string,
        collectionId: string,
        options: EnsureCollectionPreviewOptions,
    ): Promise<void> {
        if (!this.galleryLocator || isFotosManualCollectionForOwner(collectionId, owner)) return;
        const deviceId = this.deps.getInstanceId();
        if (!deviceId) return;
        const permission = await MediaLibrary.getPermissionsAsync(false, ['photo', 'video']).catch(() => null);
        if (!permission?.granted) return;

        await this.ensureDeviceLocatorIndex();
        const {manifest} = await this.requireOwnedManifest(owner);
        const albumIdsByCollectionId = await this.resolveLocalAlbumIdsByCollectionId(owner, deviceId, manifest);
        const albumIds = albumIdsByCollectionId.get(collectionId);
        if (!albumIds?.length) return;

        let existingCollectionSize = 0;
        try {
            const existingCollection = await this.findCollectionInManifest(manifest, collectionId);
            existingCollectionSize = existingCollection.photoHashes.size;
        } catch {
            existingCollectionSize = 0;
        }

        const native = getFotosPhotoKit();
        const releaseCursor = (cursor: string) => native.releaseCursor(cursor);
        const albumAssetIds: string[] = [];
        const seenAssets = new Set<string>();
        for (const albumId of albumIds) {
            try {
                await visitFotosPhotoKitPages(
                    (offset, cursor) => native.listAlbumMembers(albumId, offset, 200, cursor),
                    releaseCursor,
                    page => {
                        if (!Array.isArray(page.assetIds)) return false;
                        for (const assetId of page.assetIds) {
                            if (typeof assetId !== 'string' || !assetId || seenAssets.has(assetId)) continue;
                            seenAssets.add(assetId);
                            albumAssetIds.push(assetId);
                        }
                    },
                );
            } catch {
                continue;
            }
        }
        if (albumAssetIds.length === 0) return;

        const knownAlbumHashes = albumAssetIds
            .map(assetId => this.albumAssetHashes.get(assetId))
            .filter((hash): hash is string => Boolean(hash));
        const ownedEntries = await this.resolveOwnedEntriesForContentHashes(manifest, knownAlbumHashes);

        const missingAssetIds = albumAssetIds.filter(assetId => {
            const contentHash = this.albumAssetHashes.get(assetId);
            return !contentHash || !ownedEntries.has(contentHash);
        });

        let syncedAny = false;
        const allowNetworkAccess = options.allowNetworkAccess ?? false;
        if (missingAssetIds.length > 0) {
            const totalCount = missingAssetIds.length;
            let processedCount = 0;
            const report = () => options.onProgress?.({
                collectionId,
                phase: 'indexing',
                processedCount,
                totalCount,
            });
            report();
            for (let start = 0; start < missingAssetIds.length && !this.closed; start += 8) {
                const batch = createPublishBatch();
                for (const assetId of missingAssetIds.slice(start, start + 8)) {
                    if (this.closed) break;
                    const outcome = await this.syncAsset(native, assetId, allowNetworkAccess, batch);
                    if (outcome.status === 'synced') {
                        syncedAny = true;
                    }
                    processedCount += 1;
                    report();
                }
                if (!this.closed) {
                    try {
                        await this.flushPublishBatch(batch);
                    } catch (error) {
                        this.rollbackStagedBlobAssets(batch);
                        throw error;
                    }
                } else {
                    this.rollbackStagedBlobAssets(batch);
                }
            }
        }

        if ((syncedAny || existingCollectionSize === 0) && !this.closed) {
            await this.syncAlbums(native, permission.accessPrivileges === 'all');
        }
    }

    async shareCollectionWithPeer(
        collectionId: string,
        peerId: string,
        verifyPeer: () => Promise<void>,
        options: EnsureCollectionPreviewOptions = {},
    ): Promise<void> {
        return this.enqueue(async () => {
            const owner = this.requireOwner();
            if (!/^[a-f0-9]{64}$/.test(peerId) || peerId === owner) throw new Error('Choose a trusted peer.');
            await verifyPeer();
            if (this.requireOwner() !== owner) throw new Error('Your Fotos account changed.');
            await this.ensureCollectionAlbumAssetsSynced(owner, collectionId, options);
            const {manifest, manifestId} = await this.requireOwnedManifest(owner);
            const preparedManifest = await this.prepareCollectionForShare(
                owner,
                manifest,
                manifestId,
                collectionId,
                options,
            );
            options.onProgress?.({collectionId, phase: 'publishing', processedCount: 0, totalCount: 1});
            await shareFotosMobileCollection(
                owner as SHA256IdHash<Person>,
                preparedManifest,
                collectionId,
                peerId as SHA256IdHash<Person>,
                {snapshotBlobPolicy: options.snapshotBlobPolicy},
            );
            options.onProgress?.({collectionId, phase: 'publishing', processedCount: 1, totalCount: 1});
        });
    }

    private async findCollectionInManifest(
        manifest: FotosManifest,
        collectionId: string,
    ): Promise<FotosCollection> {
        const refs = manifest.collections;
        if (!refs?.size) {
            throw new Error('This Fotos collection is unavailable.');
        }
        try {
            const collectionIdHash = await this.deps.calculateIdHashOfObj({
                $type$: 'FotosCollection',
                id: collectionId,
            }) as SHA256IdHash<FotosCollection>;
            const existing = await this.readVersionedObjectWithHash<FotosCollection>(collectionIdHash);
            if (
                existing?.obj?.$type$ === 'FotosCollection'
                && existing.obj.id === collectionId
                && existing.hash
                && refs.has(existing.hash as SHA256Hash<FotosCollection>)
            ) {
                return existing.obj;
            }
        } catch {
            // Fall through to manifest collection scan when the referenced version is not head.
        }
        const refList = [...refs];
        for (let offset = 0; offset < refList.length; offset += 16) {
            const loaded = await Promise.all(refList.slice(offset, offset + 16).map(async ref => {
                try {
                    const collection = await getObject(ref) as FotosCollection | undefined;
                    return collection?.$type$ === 'FotosCollection' ? collection : undefined;
                } catch {
                    return undefined;
                }
            }));
            for (const collection of loaded) {
                if (collection?.id === collectionId) {
                    return collection;
                }
            }
        }
        throw new Error('This Fotos collection is unavailable.');
    }

    private async findCollectionPhotoHashes(
        manifest: FotosManifest,
        collectionId: string,
    ): Promise<Set<string>> {
        return (await this.findCollectionInManifest(manifest, collectionId)).photoHashes;
    }

    private async resolveLocalAssetIds(
        contentHash: string,
        assetIdHints?: Readonly<Record<string, string>>,
    ): Promise<string[]> {
        const hint = assetIdHints?.[contentHash];
        const existing = this.localAssets.get(contentHash);
        if (hint || existing?.size) {
            const ids = new Set<string>();
            if (hint) ids.add(hint);
            if (existing) {
                for (const id of existing) ids.add(id);
            }
            return [...ids];
        }
        await this.ensureDeviceLocatorIndex();
        return [...(this.localAssets.get(contentHash) ?? [])];
    }

    /**
     * Prepare a collection's entries in a single pass before publishing a share:
     * backfills missing original BLOB references (skipping raw video originals for
     * thin receivers) and generates missing TV-HD preview variants with at most one
     * FotosEntry write per photo and one FotosManifest write for the whole share.
     */
    private async prepareCollectionForShare(
        owner: string,
        manifest: FotosManifest,
        manifestId: SHA256IdHash<FotosManifest>,
        collectionId: string,
        options: EnsureCollectionPreviewOptions,
    ): Promise<FotosManifest> {
        const photoHashes = await this.findCollectionPhotoHashes(manifest, collectionId);
        if (photoHashes.size === 0) return manifest;
        const native = getFotosPhotoKit();
        const ownedEntries = await this.resolveOwnedEntriesForContentHashes(manifest, photoHashes);
        const targets = [...photoHashes];
        const totalCount = targets.length;
        const allowNetworkAccess = options.allowNetworkAccess ?? false;
        const excludeVideoOriginals = options.snapshotBlobPolicy === 'exclude-video-originals';
        let processedCount = 0;
        const addedEntryHashes: Array<SHA256Hash<FotosEntry>> = [];
        const addedOriginalVariantHashes: Array<SHA256Hash<FotosMediaVariant>> = [];
        const report = () => options.onProgress?.({
            collectionId,
            phase: 'previews',
            processedCount,
            totalCount,
        });
        const concurrency = Math.min(4, Math.max(1, targets.length));
        let cursor = 0;
        const worker = async (): Promise<void> => {
            while (!this.closed) {
                const index = cursor++;
                if (index >= targets.length) break;
                const contentHash = targets[index];
                try {
                    const owned = ownedEntries.get(contentHash);
                    const prepared = await this.prepareEntryForShare(native, owned, {
                        allowNetworkAccess,
                        excludeVideoOriginals,
                        assetIdHints: options.assetIdHints,
                    });
                    if (prepared) {
                        addedEntryHashes.push(prepared.entryHash);
                        if (prepared.originalVariantHash) {
                            addedOriginalVariantHashes.push(prepared.originalVariantHash);
                        }
                    }
                } catch (error) {
                    console.warn('[FotosPhotoKit] Share preparation skipped a photo', error);
                } finally {
                    processedCount += 1;
                    report();
                }
            }
        };
        await Promise.all(Array.from({length: concurrency}, () => worker()));
        if (addedOriginalVariantHashes.length > 0 && !this.closed) {
            const deviceId = this.deps.getInstanceId() ?? Platform.OS;
            const deviceBookResult = await appendFotosDeviceBookContent(this.deps, {
                deviceId,
                role: 'mobile',
                entries: addedEntryHashes,
                variants: addedOriginalVariantHashes,
                locators: [],
            });
            const nextBookHash = String(deviceBookResult?.stored?.hash ?? '');
            if (nextBookHash) {
                this.recordDeviceLocatorCacheUpdates(nextBookHash, []);
            }
        }
        if (addedEntryHashes.length > 0 && !this.closed) {
            const entries = new Set(manifest.entries);
            for (const entryHash of addedEntryHashes) {
                entries.add(entryHash);
            }
            const nextManifest: FotosManifest = {
                ...manifest,
                entries,
                authenticityAttestations: new Set(manifest.authenticityAttestations ?? []),
            };
            await this.storeOwnedManifest(owner, manifestId, nextManifest);
            return nextManifest;
        }
        return manifest;
    }

    private async prepareEntryForShare(
        native: FotosPhotoKitNative,
        entry: FotosEntry | undefined,
        options: {
            allowNetworkAccess: boolean;
            excludeVideoOriginals: boolean;
            assetIdHints?: Readonly<Record<string, string>>;
        },
    ): Promise<{entryHash: SHA256Hash<FotosEntry>; originalVariantHash?: SHA256Hash<FotosMediaVariant>} | null> {
        if (!entry) return null;
        const variantRefs = [...(entry.variants ?? [])];
        const loadedVariants = await Promise.all(variantRefs.map(async ref => {
            try {
                const variant = await getObject(ref) as FotosMediaVariant | undefined;
                return variant?.$type$ === 'FotosMediaVariant' ? variant : undefined;
            } catch {
                return undefined;
            }
        }));
        let originalVariant: FotosMediaVariant | undefined;
        let hasOriginalBlob = false;
        let hasPreviewBlob = false;
        for (const variant of loadedVariants) {
            if (!variant) continue;
            if (variant.role === 'original' && variant.contentHash === entry.contentHash) {
                if (variant.blob) hasOriginalBlob = true;
                if (!originalVariant || (!originalVariant.blob && variant.blob)) {
                    originalVariant = variant;
                }
            } else if (variant.role === 'preview' && variant.blob) {
                hasPreviewBlob = true;
            }
        }

        const isVideo = entry.mime.startsWith('video/');
        const isImage = entry.mime.startsWith('image/');
        const needOriginalBlob = !hasOriginalBlob && !(options.excludeVideoOriginals && isVideo);
        const needPreview = isImage && !hasPreviewBlob;
        if (!needOriginalBlob && !needPreview) return null;

        const assetIds = await this.resolveLocalAssetIds(entry.contentHash, options.assetIdHints);
        const nextVariants = new Set(entry.variants ?? []);
        let entryIdHash: SHA256IdHash<FotosEntry> | undefined;
        const getEntryIdHash = async (): Promise<SHA256IdHash<FotosEntry>> => {
            entryIdHash ??= await this.deps.calculateIdHashOfObj(entry as object) as SHA256IdHash<FotosEntry>;
            return entryIdHash;
        };

        let originalVariantHash: SHA256Hash<FotosMediaVariant> | undefined;
        let changed = false;

        if (needOriginalBlob && assetIds.length > 0) {
            for (const assetId of assetIds) {
                let inspected;
                try {
                    inspected = await native.inspectOriginal(assetId, options.allowNetworkAccess);
                } catch {
                    continue;
                }
                if (inspected.status !== 'available') continue;
                if (inspected.thumbnailUri) deleteTemporaryFile(inspected.thumbnailUri);
                if (
                    inspected.contentHash !== entry.contentHash
                    || typeof inspected.blobHash !== 'string'
                    || !/^[a-f0-9]{64}$/.test(inspected.blobHash)
                ) {
                    continue;
                }
                const blobHash = inspected.blobHash as SHA256Hash<BLOB>;
                const updatedVariant = createFotosMediaVariant({
                    contentHash: entry.contentHash,
                    family: await getEntryIdHash(),
                    role: 'original',
                    mime: originalVariant?.mime ?? entry.mime,
                    byteSize: originalVariant?.byteSize ?? inspected.byteSize,
                    ...(originalVariant?.width !== undefined ? {width: originalVariant.width} : entry.exifWidth ? {width: entry.exifWidth} : {}),
                    ...(originalVariant?.height !== undefined ? {height: originalVariant.height} : entry.exifHeight ? {height: entry.exifHeight} : {}),
                    blob: blobHash,
                    ...(originalVariant?.createdAt ? {createdAt: originalVariant.createdAt} : (entry.capturedAt ?? entry.updatedAt) ? {createdAt: entry.capturedAt ?? entry.updatedAt} : {}),
                    ...(originalVariant?.label ? {label: originalVariant.label} : entry.originalFilename ? {label: entry.originalFilename} : {}),
                });
                this.rememberLocalBlobAsset(blobHash, assetId);
                const storedVariant = await this.deps.storeVersionedObject(updatedVariant as object);
                originalVariantHash = storedVariant.hash as SHA256Hash<FotosMediaVariant>;
                originalVariant = updatedVariant;
                nextVariants.add(originalVariantHash);
                changed = true;
                break;
            }
        }

        if (needPreview) {
            try {
                const resolved = await this.resolvePreviewBytes(
                    native,
                    entry,
                    originalVariant,
                    options.allowNetworkAccess,
                    assetIds,
                );
                if (resolved) {
                    const {width, height} = readFotosPreviewDimensions(resolved.bytes);
                    const blob = resolved.reusedBlob ?? (await storeArrayBufferAsBlob(resolved.bytes)).hash;
                    const previewVariant = createFotosMediaVariant({
                        contentHash: await this.digestBytes(resolved.bytes),
                        family: await getEntryIdHash(),
                        role: 'preview',
                        mime: 'image/jpeg',
                        byteSize: resolved.bytes.byteLength,
                        width,
                        height,
                        blob,
                        ...(originalVariant
                            ? {derivedFrom: await this.deps.calculateIdHashOfObj(originalVariant as object) as SHA256IdHash<FotosMediaVariant>}
                            : {}),
                    });
                    const storedPreview = await this.deps.storeVersionedObject(previewVariant as object);
                    nextVariants.add(storedPreview.hash as SHA256Hash<FotosMediaVariant>);
                    changed = true;
                }
            } catch (error) {
                console.warn('[FotosPhotoKit] Preview generation skipped a photo', error);
            }
        }

        if (!changed) return null;

        const mergedEntry: FotosEntry = {
            ...entry,
            variants: nextVariants,
        };
        const storedEntry = await this.deps.storeVersionedObject(mergedEntry as object);
        return {
            entryHash: storedEntry.hash as SHA256Hash<FotosEntry>,
            ...(originalVariantHash ? {originalVariantHash} : {}),
        };
    }

    /**
     * Upgrade any previously indexed gallery entries whose `original` variant lacks a
     * content-addressed `blob` hash, without copying original media bytes into ONE storage.
     * CHUM serves these BLOBs directly on demand from the device gallery via the external
     * BLOB provider.
     */
    private async ensureOriginalBlobReferencesForContentHashes(
        native: FotosPhotoKitNative,
        photoHashes: ReadonlySet<string>,
        options: {
            allowNetworkAccess: boolean;
            isCancelled?: () => boolean;
        },
    ): Promise<{totalCount: number; updatedCount: number; skippedCount: number}> {
        const owner = this.requireOwner();
        const {manifest} = await this.requireOwnedManifest(owner);
        const ownedEntries = await this.resolveOwnedEntriesForContentHashes(manifest, photoHashes);
        const targets = [...photoHashes];
        const totalCount = targets.length;
        let updatedCount = 0;
        let skippedCount = 0;
        const addedEntryHashes: Array<SHA256Hash<FotosEntry>> = [];
        const addedVariantHashes: Array<SHA256Hash<FotosMediaVariant>> = [];
        const concurrency = Math.min(4, Math.max(1, targets.length));
        let cursor = 0;
        const worker = async (): Promise<void> => {
            while (!this.closed && !options.isCancelled?.()) {
                const index = cursor++;
                if (index >= targets.length) break;
                const contentHash = targets[index];
                try {
                    const owned = ownedEntries.get(contentHash);
                    const updated = await this.ensureEntryOriginalBlobReference(native, owned, {
                        allowNetworkAccess: options.allowNetworkAccess,
                    });
                    if (updated) {
                        updatedCount += 1;
                        addedEntryHashes.push(updated.entryHash);
                        addedVariantHashes.push(updated.variantHash);
                    } else {
                        skippedCount += 1;
                    }
                } catch (error) {
                    console.warn('[FotosPhotoKit] Original BLOB reference backfill skipped a photo', error);
                    skippedCount += 1;
                }
            }
        };
        await Promise.all(Array.from({length: concurrency}, () => worker()));
        if (addedEntryHashes.length > 0 && !this.closed) {
            const deviceId = this.deps.getInstanceId() ?? Platform.OS;
            const deviceBookResult = await appendFotosDeviceBookContent(this.deps, {
                deviceId,
                role: 'mobile',
                entries: addedEntryHashes,
                variants: addedVariantHashes,
                locators: [],
            });
            const nextBookHash = String(deviceBookResult?.stored?.hash ?? '');
            if (nextBookHash) {
                this.recordDeviceLocatorCacheUpdates(nextBookHash, []);
            }
            await this.addEntriesToManifest(addedEntryHashes);
        }
        return {totalCount, updatedCount, skippedCount};
    }

    private async ensureEntryOriginalBlobReference(
        native: FotosPhotoKitNative,
        entry: FotosEntry | undefined,
        options: {allowNetworkAccess: boolean},
    ): Promise<{entryHash: SHA256Hash<FotosEntry>; variantHash: SHA256Hash<FotosMediaVariant>} | null> {
        if (!entry) return null;
        let originalVariant: FotosMediaVariant | undefined;
        for (const ref of entry.variants ?? []) {
            let variant: FotosMediaVariant | undefined;
            try {
                variant = await getObject(ref) as FotosMediaVariant | undefined;
            } catch {
                continue;
            }
            if (!variant || variant.$type$ !== 'FotosMediaVariant') continue;
            if (variant.role === 'original' && variant.contentHash === entry.contentHash) {
                if (variant.blob) return null;
                if (!originalVariant) originalVariant = variant;
            }
        }
        const assetIds = await this.resolveLocalAssetIds(entry.contentHash);
        if (assetIds.length === 0) return null;

        for (const assetId of assetIds) {
            let inspected;
            try {
                inspected = await native.inspectOriginal(assetId, options.allowNetworkAccess);
            } catch {
                continue;
            }
            if (inspected.status !== 'available') continue;
            if (inspected.thumbnailUri) deleteTemporaryFile(inspected.thumbnailUri);
            if (
                inspected.contentHash !== entry.contentHash
                || typeof inspected.blobHash !== 'string'
                || !/^[a-f0-9]{64}$/.test(inspected.blobHash)
            ) {
                continue;
            }
            const blobHash = inspected.blobHash as SHA256Hash<BLOB>;
            const entryIdHash = await this.deps.calculateIdHashOfObj(entry as object) as SHA256IdHash<FotosEntry>;
            const updatedVariant = createFotosMediaVariant({
                contentHash: entry.contentHash,
                family: entryIdHash,
                role: 'original',
                mime: originalVariant?.mime ?? entry.mime,
                byteSize: originalVariant?.byteSize ?? inspected.byteSize,
                ...(originalVariant?.width !== undefined ? {width: originalVariant.width} : entry.exifWidth ? {width: entry.exifWidth} : {}),
                ...(originalVariant?.height !== undefined ? {height: originalVariant.height} : entry.exifHeight ? {height: entry.exifHeight} : {}),
                blob: blobHash,
                ...(originalVariant?.createdAt ? {createdAt: originalVariant.createdAt} : (entry.capturedAt ?? entry.updatedAt) ? {createdAt: entry.capturedAt ?? entry.updatedAt} : {}),
                ...(originalVariant?.label ? {label: originalVariant.label} : entry.originalFilename ? {label: entry.originalFilename} : {}),
            });
            this.rememberLocalBlobAsset(blobHash, assetId);
            const storedVariant = await this.deps.storeVersionedObject(updatedVariant as object);
            const mergedEntry: FotosEntry = {
                ...entry,
                variants: new Set([...(entry.variants ?? []), storedVariant.hash as SHA256Hash<FotosMediaVariant>]),
            };
            const storedEntry = await this.deps.storeVersionedObject(mergedEntry as object);
            return {
                entryHash: storedEntry.hash as SHA256Hash<FotosEntry>,
                variantHash: storedVariant.hash as SHA256Hash<FotosMediaVariant>,
            };
        }
        return null;
    }

    async ensureCollectionPreviewVariants(
        collectionId: string,
        options: EnsureCollectionPreviewOptions = {},
    ): Promise<FotosCollectionPreviewSummary> {
        return this.enqueue(() => this.buildCollectionPreviewVariants(collectionId, options));
    }

    private async buildCollectionPreviewVariants(
        collectionId: string,
        options: EnsureCollectionPreviewOptions,
    ): Promise<FotosCollectionPreviewSummary> {
        const owner = this.requireOwner();
        const {manifest} = await this.requireOwnedManifest(owner);
        const native = getFotosPhotoKit();
        const photoHashes = await this.findCollectionPhotoHashes(manifest, collectionId);
        const {totalCount, generatedCount, skippedCount} = await this.ensurePreviewVariantsForContentHashes(
            native,
            photoHashes,
            {
                allowNetworkAccess: options.allowNetworkAccess ?? false,
                assetIdHints: options.assetIdHints,
                onProgress: (processedCount, total) => options.onProgress?.({collectionId, processedCount, totalCount: total}),
            },
            manifest,
        );
        return {collectionId, totalCount, generatedCount, skippedCount};
    }

    private async ensurePreviewVariantsForContentHashes(
        native: FotosPhotoKitNative,
        photoHashes: ReadonlySet<string>,
        options: {
            allowNetworkAccess: boolean;
            assetIdHints?: Readonly<Record<string, string>>;
            isCancelled?: () => boolean;
            onProgress?: (processedCount: number, totalCount: number) => void;
        },
        existingManifest?: FotosManifest,
    ): Promise<{totalCount: number; generatedCount: number; skippedCount: number}> {
        const owner = this.requireOwner();
        const manifest = existingManifest ?? (await this.requireOwnedManifest(owner)).manifest;
        const ownedEntries = await this.resolveOwnedEntriesForContentHashes(manifest, photoHashes);
        const targets = [...photoHashes];
        const totalCount = targets.length;
        let processedCount = 0;
        let generatedCount = 0;
        let skippedCount = 0;
        const addedEntryHashes: Array<SHA256Hash<FotosEntry>> = [];
        const report = () => options.onProgress?.(processedCount, totalCount);
        const concurrency = Math.min(4, Math.max(1, targets.length));
        let cursor = 0;
        const worker = async (): Promise<void> => {
            while (!this.closed && !options.isCancelled?.()) {
                const index = cursor++;
                if (index >= targets.length) break;
                const contentHash = targets[index];
                try {
                    const owned = ownedEntries.get(contentHash);
                    const added = await this.ensureEntryPreviewVariant(native, owned, {
                        allowNetworkAccess: options.allowNetworkAccess,
                        assetIdHints: options.assetIdHints,
                    });
                    if (added) {
                        generatedCount += 1;
                        addedEntryHashes.push(added);
                    } else {
                        skippedCount += 1;
                    }
                } catch (error) {
                    console.warn('[FotosPhotoKit] Preview generation skipped a photo', error);
                    skippedCount += 1;
                } finally {
                    processedCount += 1;
                    report();
                }
            }
        };
        await Promise.all(Array.from({length: concurrency}, () => worker()));
        if (addedEntryHashes.length > 0 && !this.closed) {
            await this.addEntriesToManifest(addedEntryHashes);
        }
        return {totalCount, generatedCount, skippedCount};
    }

    private async ensureEntryPreviewVariant(
        native: FotosPhotoKitNative,
        entry: FotosEntry | undefined,
        options: {allowNetworkAccess: boolean; assetIdHints?: Readonly<Record<string, string>>},
    ): Promise<SHA256Hash<FotosEntry> | null> {
        if (!entry || !entry.mime.startsWith('image/')) return null;
        let originalVariant: FotosMediaVariant | undefined;
        for (const ref of entry.variants ?? []) {
            let variant: FotosMediaVariant | undefined;
            try {
                variant = await getObject(ref) as FotosMediaVariant | undefined;
            } catch {
                continue;
            }
            if (!variant || variant.$type$ !== 'FotosMediaVariant') continue;
            if (variant.role === 'preview' && variant.blob) return null;
            if (variant.role === 'original' && !originalVariant) originalVariant = variant;
        }
        const assetIds = await this.resolveLocalAssetIds(entry.contentHash, options.assetIdHints);
        const resolved = await this.resolvePreviewBytes(native, entry, originalVariant, options.allowNetworkAccess, assetIds);
        if (!resolved) return null;
        const {width, height} = readFotosPreviewDimensions(resolved.bytes);
        const entryIdHash = await this.deps.calculateIdHashOfObj(entry as object) as SHA256IdHash<FotosEntry>;
        const blob = resolved.reusedBlob ?? (await storeArrayBufferAsBlob(resolved.bytes)).hash;
        const previewVariant = createFotosMediaVariant({
            contentHash: await this.digestBytes(resolved.bytes),
            family: entryIdHash,
            role: 'preview',
            mime: 'image/jpeg',
            byteSize: resolved.bytes.byteLength,
            width,
            height,
            blob,
            ...(originalVariant
                ? {derivedFrom: await this.deps.calculateIdHashOfObj(originalVariant as object) as SHA256IdHash<FotosMediaVariant>}
                : {}),
        });
        const stored = await this.deps.storeVersionedObject(previewVariant as object);
        const mergedEntry: FotosEntry = {
            ...entry,
            variants: new Set([...(entry.variants ?? []), stored.hash as SHA256Hash<FotosMediaVariant>]),
        };
        const entryResult = await this.deps.storeVersionedObject(mergedEntry as object);
        return entryResult.hash as SHA256Hash<FotosEntry>;
    }

    private async resolvePreviewBytes(
        native: FotosPhotoKitNative,
        entry: FotosEntry,
        originalVariant: FotosMediaVariant | undefined,
        allowNetworkAccess: boolean,
        assetIds?: readonly string[],
    ): Promise<{bytes: Uint8Array; reusedBlob?: SHA256Hash<BLOB>} | null> {
        for (const assetId of assetIds ?? this.localAssets.get(entry.contentHash) ?? []) {
            let uri: string | null = null;
            try {
                uri = await native.previewFile(assetId, FOTOS_PREVIEW_MAX_EDGE, allowNetworkAccess);
            } catch {
                uri = null;
            }
            if (!uri) continue;
            // readTemporaryBytes deletes the native temp file in a finally block.
            const bytes = await readTemporaryBytes(uri);
            if (bytes.byteLength > 0 && bytes.byteLength <= FOTOS_PREVIEW_MAX_BYTES) return {bytes};
        }
        if (originalVariant?.blob && (originalVariant.byteSize ?? Number.MAX_SAFE_INTEGER) <= FOTOS_PREVIEW_MAX_BYTES) {
            try {
                const bytes = new Uint8Array(await readBlobAsArrayBuffer(originalVariant.blob));
                if (bytes.byteLength > 0 && bytes.byteLength <= FOTOS_PREVIEW_MAX_BYTES) {
                    readFotosPreviewDimensions(bytes);
                    return {bytes, reusedBlob: originalVariant.blob};
                }
            } catch {
                return null;
            }
        }
        return null;
    }

    async listSharedCollectionIdsForPeer(collectionIds: readonly string[], peerId: string): Promise<Set<string>> {
        const owner = this.requireOwner();
        if (!/^[a-f0-9]{64}$/.test(peerId) || peerId === owner) return new Set();
        return listFotosCollectionIdsSharedWithPeer(
            owner as SHA256IdHash<Person>,
            collectionIds,
            peerId as SHA256IdHash<Person>,
        );
    }

    async revokeCollectionForPeer(collectionId: string, peerId: string): Promise<void> {
        return this.enqueue(async () => {
            const owner = this.requireOwner();
            if (!/^[a-f0-9]{64}$/.test(peerId) || peerId === owner) throw new Error('Choose a trusted peer.');
            const {manifest} = await this.requireOwnedManifest(owner);
            await revokeFotosMobileCollectionForPeer(
                owner as SHA256IdHash<Person>,
                manifest,
                collectionId,
                peerId as SHA256IdHash<Person>,
            );
        });
    }

    async addPhotoToCollection(contentHash: string, target: {id: string} | {name: string}): Promise<void> {
        await this.addPhotosToCollection([contentHash], target);
    }

    async addPhotosToCollection(
        contentHashes: readonly string[],
        target: {id: string} | {name: string},
    ): Promise<{collection: FotosCollection; addedCount: number; alreadyPresentCount: number}> {
        const uniqueHashes = [...new Set(contentHashes.filter(hash => typeof hash === 'string' && hash.length > 0))];
        if (uniqueHashes.length === 0) {
            throw new Error('Select at least one photo to add to a Fotos collection.');
        }

        return this.enqueue(async () => {
            const owner = this.requireOwner();
            const {manifest, manifestId} = await this.requireOwnedManifest(owner);
            const resolvedOwned = await this.resolveOwnedEntriesForContentHashes(manifest, uniqueHashes);
            const missing = uniqueHashes.filter(hash => !resolvedOwned.has(hash));
            if (missing.length > 0) {
                throw new Error(
                    uniqueHashes.length === 1
                        ? 'Add a photo from your library to a Fotos collection.'
                        : 'Some selected items are not in your Fotos library yet.',
                );
            }

            const refs = new Set(manifest.collections ?? []);
            let collection: FotosCollection | undefined;
            if ('id' in target) {
                if (!isEditableFotosCollection(owner, target.id)) throw new Error('Choose an editable Fotos collection.');
                try {
                    const collectionIdHash = await this.deps.calculateIdHashOfObj({
                        $type$: 'FotosCollection',
                        id: target.id,
                    }) as SHA256IdHash<FotosCollection>;
                    const existing = await this.readVersionedObjectWithHash<FotosCollection>(collectionIdHash);
                    if (
                        existing?.obj?.$type$ === 'FotosCollection'
                        && existing.obj.id === target.id
                        && existing.hash
                        && refs.has(existing.hash as SHA256Hash<FotosCollection>)
                    ) {
                        collection = existing.obj;
                        refs.delete(existing.hash as SHA256Hash<FotosCollection>);
                    }
                } catch {
                    // Fall back to manifest collection scan when not at head.
                }
                if (!collection) {
                    for (const ref of refs) {
                        const existing = await getObject(ref);
                        if (existing.id !== target.id) continue;
                        collection = existing;
                        refs.delete(ref);
                        break;
                    }
                }
                if (!collection) throw new Error('This Fotos collection is unavailable.');
            } else {
                const name = target.name.trim();
                if (!name) throw new Error('Enter a collection name.');
                collection = createFotosManualCollection({owner, uuid: Crypto.randomUUID(), name, photoHashes: []});
            }

            const toAdd = uniqueHashes.filter(hash => !collection!.photoHashes.has(hash));
            const alreadyPresentCount = uniqueHashes.length - toAdd.length;
            if (toAdd.length === 0 && 'id' in target) {
                return {collection, addedCount: 0, alreadyPresentCount};
            }
            if (collection.photoHashes.size + toAdd.length > MAX_FOTOS_COLLECTION_MEMBERS) {
                throw new Error('This collection is full.');
            }

            const next: FotosCollection = {
                $type$: 'FotosCollection',
                id: collection.id,
                name: collection.name,
                photoHashes: new Set([...collection.photoHashes, ...toAdd]),
            };
            const stored = await this.deps.storeVersionedObject(next);
            refs.add(stored.hash as SHA256Hash<FotosCollection>);
            await this.storeOwnedManifest(owner, manifestId, {...manifest, collections: refs});
            return {collection: next, addedCount: toAdd.length, alreadyPresentCount};
        });
    }

    private async requireOwnedManifest(owner: string) {
        const id = getOwnedFotosManifestId(owner);
        const manifestId = await this.deps.calculateIdHashOfObj({$type$: 'FotosManifest', id}) as SHA256IdHash<FotosManifest>;
        const manifest = await this.readVersionedObject<FotosManifest>(manifestId);
        if (!manifest || manifest.$type$ !== 'FotosManifest' || manifest.id !== id) {
            throw new Error('Your Fotos library is unavailable.');
        }
        return {manifest, manifestId};
    }

    /** Owned manifest for stream-lease authorization (read-only). */
    async getOwnedFotosManifest(owner: string): Promise<FotosManifest> {
        const {manifest} = await this.requireOwnedManifest(owner);
        return manifest;
    }

    /** Resolve a verified original from any device-local locator, including legacy raw IDs. */
    async resolveOriginal(entry: FotosEntry, allowNetworkAccess = false): Promise<ArrayBuffer> {
        const native = getFotosPhotoKit();
        const assetIds = await this.resolveLocalAssetIds(entry.contentHash);
        for (const id of assetIds) {
            try {
                const bytes = await this.readVerifiedOriginal(native, id, entry, allowNetworkAccess);
                return Uint8Array.from(bytes).buffer;
            } catch {
                // Try the next locator for this exact content.
                continue;
            }
        }
        throw new Error('No verified local gallery original is available for this content hash');
    }

    /**
     * Resolve a verified local file URI for native zero-copy range streaming
     * without loading the media payload into JS memory. Caller must invoke
     * `cleanup()` once streaming finishes or the lease is revoked.
     */
    async resolveOriginalFile(
        entry: FotosEntry,
        allowNetworkAccess = false,
    ): Promise<{uri: string; byteSize: number; cleanup: () => void}> {
        const native = getFotosPhotoKit();
        const assetIds = await this.resolveLocalAssetIds(entry.contentHash);
        for (const id of assetIds) {
            let uri: string | undefined;
            try {
                uri = await native.originalFile(id, allowNetworkAccess);
                if (typeof native.inspectLocalFile === 'function') {
                    const inspected = await native.inspectLocalFile(uri, entry.mime);
                    if (inspected.contentHash !== entry.contentHash) {
                        deleteTemporaryFile(uri);
                        continue;
                    }
                    const fileUri = uri;
                    return {
                        uri: fileUri,
                        byteSize: inspected.byteSize,
                        cleanup: () => deleteTemporaryFile(fileUri),
                    };
                }
                const bytes = await new File(uri).bytes();
                if (!await matchesImageContentHash(bytes, entry.contentHash, value => this.digestBytes(value))) {
                    deleteTemporaryFile(uri);
                    continue;
                }
                const fileUri = uri;
                return {
                    uri: fileUri,
                    byteSize: bytes.byteLength,
                    cleanup: () => deleteTemporaryFile(fileUri),
                };
            } catch {
                if (uri) deleteTemporaryFile(uri);
                continue;
            }
        }
        throw new Error('No verified local gallery original is available for this content hash');
    }

    private async readVerifiedOriginal(
        native: FotosPhotoKitNative, assetId: string, entry: FotosEntry, allowNetworkAccess: boolean,
    ): Promise<Uint8Array> {
        const bytes = await readTemporaryBytes(await native.originalFile(assetId, allowNetworkAccess));
        if (!await matchesImageContentHash(bytes, entry.contentHash, value => this.digestBytes(value))) {
            throw new Error('The gallery original no longer matches the expected content hash');
        }
        return bytes;
    }

    private async storeThumbnail(
        uri: string,
        family: SHA256IdHash<FotosEntry>,
        original: SHA256IdHash<FotosMediaVariant>,
    ): Promise<StoredVersionedObject & {blob: SHA256Hash<BLOB>}> {
        const bytes = await readTemporaryBytes(uri);
        const {width, height} = readFotosThumbnailDimensions(bytes);
        const blob = await storeArrayBufferAsBlob(bytes);
        const variant = await this.deps.storeVersionedObject(createFotosMediaVariant({
            contentHash: await this.digestBytes(bytes), family, role: 'thumbnail', mime: 'image/jpeg',
            byteSize: bytes.byteLength, width, height, blob: blob.hash, derivedFrom: original,
        }));
        return {...variant, blob: blob.hash};
    }

    private async deferAsset(native: FotosPhotoKitNative, asset: FotosPhotoKitAsset): Promise<FotosDeferredPhotoKitAsset> {
        const previous = this.deferredAssets.get(asset.id);
        const thumbnailUri = previous?.asset.modificationTime === asset.modificationTime && previous?.thumbnailUri
            || await native.thumbnailFile(asset.id, FOTOS_THUMBNAIL_MAX_EDGE, false).catch(() => null);
        if (previous?.thumbnailUri && previous.thumbnailUri !== thumbnailUri) deleteTemporaryFile(previous.thumbnailUri);
        const deferred: FotosDeferredPhotoKitAsset = {asset, status: 'icloud-deferred', ...(thumbnailUri ? {thumbnailUri} : {})};
        this.deferredAssets.set(asset.id, deferred);
        return deferred;
    }

    private clearDeferredAsset(assetId: string): void {
        const deferred = this.deferredAssets.get(assetId);
        if (deferred?.thumbnailUri) deleteTemporaryFile(deferred.thumbnailUri);
        this.deferredAssets.delete(assetId);
    }

    private onLibraryChange(native: FotosPhotoKitNative, change: FotosPhotoKitChange): void {
        if (this.closed) return;
        if (this.activeLibrarySyncCount > 0) {
            this.deferredLibraryChange ??= {
                inserted: new Set(),
                changed: new Set(),
                removed: new Set(),
                albumsChanged: false,
                requiresReload: false,
            };
            for (const id of change.inserted) this.deferredLibraryChange.inserted.add(id);
            for (const id of change.changed) this.deferredLibraryChange.changed.add(id);
            for (const id of change.removed) this.deferredLibraryChange.removed.add(id);
            this.deferredLibraryChange.albumsChanged ||= change.albumsChanged;
            this.deferredLibraryChange.requiresReload ||= change.requiresReload;
            return;
        }
        void this.enqueue(async () => {
            const permission = await MediaLibrary.getPermissionsAsync(false, ['photo', 'video']);
            if (!permission.granted) {
                this.androidVisibility = undefined;
                for (const assetId of this.deferredAssets.keys()) this.clearDeferredAsset(assetId);
                return;
            }
            await this.ensureLocalAssetIndex();
            const removed = new Set(change.removed);
            const changed = new Set([...change.inserted, ...change.changed]);
            if (this.galleryLocator?.platform === 'android') {
                await this.applyAndroidVisibility(native, permission, change, changed, removed);
            } else if (change.requiresReload) {
                for (const assetId of this.albumAssetHashes.keys()) changed.add(assetId);
                for (const assetId of this.deferredAssets.keys()) changed.add(assetId);
            }
            if (removed.size && permission.accessPrivileges === 'all') {
                await this.retireLocalPhotoLocators(removed);
            }
            for (const assetId of removed) {
                this.removeLocalPhotoHash(assetId);
                this.assetVerificationTimes.delete(assetId);
                this.knownSourceEntries.delete(assetId);
                this.clearDeferredAsset(assetId);
            }
            if (removed.size) {
                for (const [hash, assets] of this.localAssets) {
                    for (const id of assets) if (removed.has(id)) assets.delete(id);
                    if (!assets.size) this.localAssets.delete(hash);
                }
                for (const [blobHash, assets] of this.localBlobAssets) {
                    for (const id of assets) if (removed.has(id)) assets.delete(id);
                    if (!assets.size) this.localBlobAssets.delete(blobHash);
                }
            }
            for (const assetId of removed) changed.delete(assetId);
            const refreshAlbums = change.albumsChanged || removed.size > 0 || change.requiresReload;
            const result = changed.size
                ? await this.syncAssetRefsSerially(native, [...changed], permission, false, refreshAlbums)
                : undefined;
            if (result?.skippedCount || result?.albumSyncError) console.warn('[FotosPhotoKit] Some changes could not be applied');
            if (!result && refreshAlbums) {
                await this.syncAlbums(native, permission.accessPrivileges === 'all');
            }
        }).catch(error => {
            if (!this.closed) console.warn('[FotosPhotoKit] Library change could not be applied', error);
        });
    }

    private async applyAndroidVisibility(
        native: FotosPhotoKitNative, permission: MediaLibrary.PermissionResponse, change: FotosPhotoKitChange,
        changed: Set<string>, removed: Set<string>,
    ): Promise<void> {
        const previous = this.androidVisibility;
        if (!change.requiresReload) {
            for (const id of change.inserted) previous?.ids.add(id);
            for (const id of removed) previous?.ids.delete(id);
            return;
        }

        const observed = await this.readAndroidVisibility(native, permission);
        this.androidVisibility = observed;
        for (const id of observed.ids) {
            if (this.albumAssetHashes.has(id) || (observed.complete && previous?.complete && !previous.ids.has(id))) {
                changed.add(id);
            }
        }
        if (!observed.complete || !previous?.complete) return;
        for (const id of previous.ids) {
            // A detachable volume can disappear from the visible gallery without deleting its originals.
            if (!observed.ids.has(id) && /^content:\/\/media\/external(?:_primary)?\//.test(id)) removed.add(id);
        }
    }

    private async retireLocalPhotoLocators(removed: ReadonlySet<string>): Promise<void> {
        const deviceId = this.deps.getInstanceId();
        if (!deviceId) throw new Error('The gallery requires the local device identity');
        const idHash = await this.deps.calculateIdHashOfObj({$type$: 'FotosDeviceBook', id: makeFotosDeviceBookId(deviceId)});
        const book = await this.readVersionedObject<FotosDeviceBook>(idHash);
        if (!book?.locators?.size) return;
        const locators = new Set<SHA256Hash<FotosMediaLocator>>();
        for (const ref of book.locators) {
            const locator = await getObject(ref);
            if (this.isDeviceGalleryLocator(locator, deviceId) && removed.has(locator.locator)) continue;
            locators.add(ref);
        }
        if (locators.size !== book.locators.size) {
            const access = await MediaLibrary.getPermissionsAsync(false, ['photo', 'video']);
            if (access.granted && access.accessPrivileges === 'all') {
                const stored = await this.deps.storeVersionedObject({...book, locators, updatedAt: Math.max(Date.now(), book.updatedAt)});
                if (this.deviceLocatorCacheState) {
                    const nextLocatorsByHash: Record<string, CachedDeviceLocatorResolution | null> = {};
                    for (const ref of locators) {
                        const key = String(ref);
                        if (Object.prototype.hasOwnProperty.call(this.deviceLocatorCacheState.locatorsByHash, key)) {
                            nextLocatorsByHash[key] = this.deviceLocatorCacheState.locatorsByHash[key];
                        }
                    }
                    this.deviceLocatorCacheState = {
                        deviceId,
                        bookHash: stored.hash,
                        locatorsByHash: nextLocatorsByHash,
                    };
                    this.scheduleDeviceLocatorCacheWrite();
                }
            }
        }
    }

    private async syncAlbums(native: FotosPhotoKitNative, fullAccess: boolean): Promise<void> {
        if (!this.galleryLocator) return;
        const owner = this.requireOwner();
        const deviceId = this.deps.getInstanceId();
        if (!deviceId) throw new Error('Gallery albums require the local device identity');
        const id = getOwnedFotosManifestId(owner);
        const manifestIdHash = await this.deps.calculateIdHashOfObj({$type$: 'FotosManifest', id}) as SHA256IdHash<FotosManifest>;
        const manifest = await this.readVersionedObject<FotosManifest>(manifestIdHash);
        const {collections, albumBindings, changed} = await reconcileFotosPhotoKitAlbums({
            native, ownerId: owner, platform: this.galleryLocator.platform,
            libraryId: await this.digestBytes(new TextEncoder().encode(deviceId)),
            fullAccess, assetHashes: this.albumAssetHashes, existingRefs: manifest?.collections ?? new Set(),
            bindingRefs: manifest?.albumBindings ?? new Set(),
            allocateCollectionUuid: Crypto.randomUUID,
            calculateCollectionId: async collection => await this.deps.calculateIdHashOfObj(
                {$type$: 'FotosCollection', id: collection.id},
            ) as SHA256IdHash<FotosCollection>,
            readCollection: hash => getObject(hash),
            readBinding: hash => getObject(hash),
            storeCollection: async collection => (await this.deps.storeVersionedObject(collection)).hash as SHA256Hash<FotosCollection>,
            storeBinding: async binding => (await this.deps.storeVersionedObject(binding)).hash as SHA256Hash<FotosGalleryAlbumBinding>,
        });
        if (!changed) return;
        const currentAccess = await MediaLibrary.getPermissionsAsync(false, ['photo', 'video']);
        if (!currentAccess.granted || (fullAccess && currentAccess.accessPrivileges !== 'all')) {
            throw new Error('Gallery access changed during album reconciliation');
        }
        await this.storeOwnedManifest(owner, manifestIdHash, {
            ...(manifest ?? {}), $type$: 'FotosManifest', id, entries: manifest?.entries ?? new Set(), collections, albumBindings,
        });
    }

    private async addEntriesToManifest(entryHashes: Iterable<SHA256Hash<FotosEntry>>): Promise<void> {
        const owner = this.requireOwner();
        const id = getOwnedFotosManifestId(owner);
        const manifestIdHash = await this.deps.calculateIdHashOfObj({$type$: 'FotosManifest', id}) as SHA256IdHash<FotosManifest>;
        const manifest = await this.readVersionedObject<FotosManifest>(manifestIdHash);
        // The legacy global root may contain peer-owned entries. Preserve it untouched;
        // never republish its contents under the current owner's authority without evidence.
        const entries = new Set(manifest?.entries ?? []);
        for (const entryHash of entryHashes) {
            entries.add(entryHash);
        }
        await this.storeOwnedManifest(owner, manifestIdHash, {
            ...(manifest ?? {}), $type$: 'FotosManifest', id, entries,
            authenticityAttestations: new Set(manifest?.authenticityAttestations ?? []),
        });
    }

    private async storeOwnedManifest(owner: string, idHash: SHA256IdHash<FotosManifest>, manifest: FotosManifest): Promise<void> {
        await createAccess([{id: idHash,
            person: [owner as SHA256IdHash<Person>], hashGroup: [], mode: SET_ACCESS_MODE.ADD}]);
        await this.deps.storeVersionedObject(manifest);
    }
}
