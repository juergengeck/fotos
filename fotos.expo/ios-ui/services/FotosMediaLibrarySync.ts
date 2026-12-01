import * as Crypto from 'expo-crypto';
import {File} from 'expo-file-system';
import * as MediaLibrary from 'expo-media-library';
import { Platform } from 'react-native';
import {
    appendFotosDeviceBookContent,
    applyGalleryDelta,
    createFotosManualCollection,
    createFotosMediaLocator,
    createFotosMediaVariant,
    normalizeImageBytesForContentHash,
    matchesImageContentHash,
    getOwnedFotosManifestId,
    isFotosManualCollectionForOwner,
    MAX_FOTOS_COLLECTION_MEMBERS,
    MAX_FOTOS_ENTRY_TAGS,
    MAX_FOTOS_TAG_LENGTH,
    makeFotosDeviceBookId,
    projectFotosEntryReferences,
    type FotosDeviceBook,
    type FotosCollection,
    type FotosGalleryAlbumBinding,
    recordFotosAcquisition,
    type FotosEntry,
    type FotosManifest,
    type FotosMediaLocator,
    type FotosMediaVariant,
} from '@refinio/fotos.core';
import {FOTOS_PREVIEW_MAX_BYTES, FOTOS_PREVIEW_MAX_EDGE, FOTOS_THUMBNAIL_MAX_EDGE, readFotosPreviewDimensions, readFotosThumbnailDimensions} from '@refinio/fotos.core/filesystem';
import {
    appendMediaBookContent,
    createMediaSource,
    createMediaSourceEntry,
    readMediaBook,
} from '@refinio/source.media';
import type {Source, SourceEntry} from '@refinio/source.core';
import {createAccess} from '@refinio/one.core/lib/access.js';
import {SET_ACCESS_MODE} from '@refinio/one.core/lib/storage-base-common.js';
import {getObject} from '@refinio/one.core/lib/storage-unversioned-objects.js';
import {readBlobAsArrayBuffer, storeArrayBufferAsBlob} from '@refinio/one.core/lib/storage-blob.js';
import {dispatchContentArrival} from '@refinio/one.core/lib/storage-content-arrivals.js';
import {importFileAsBlob} from '@refinio/one.core-expo/system/storage-streams';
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
}

interface SyncedAssetResult {
    assetId: string;
    contentHash: string;
}

type KnownSourceEntryStatus = 'synced' | 'deferred' | 'skipped';

interface StagedLocalAssetCommit {
    assetId: string;
    contentHash: string;
    verifiedAt?: string;
    updatedAt: number;
}

interface StagedNonSyncedCommit {
    assetId: string;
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
    private readonly albumAssetHashes = new Map<string, string>();
    private readonly assetVerificationTimes = new Map<string, string>();
    private readonly deferredAssets = new Map<string, FotosDeferredPhotoKitAsset>();
    private readonly knownSourceEntries = new Map<string, {status: KnownSourceEntryStatus; updatedAt: number}>();
    private mobileSource?: {id: string; idHash: string; hash?: string; checkpoint: FotosMobileSourceCheckpoint};
    private localAssetLoad?: Promise<void>;
    private subscription?: {remove(): void};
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

    constructor(private readonly deps: FotosMediaLibrarySyncDeps) {}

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
        const sourceCheckpoint = this.mobileSource?.checkpoint ?? {v: 1};
        const incrementalHeadOnly = mode === 'auto' && !rescanExisting && sourceCheckpoint.completedAt !== undefined;
        const limit = options.limit !== undefined && Number.isFinite(options.limit)
            ? Math.max(0, Math.floor(options.limit))
            : undefined;
        const visibleIds = new Set<string>();
        const pendingAssets: Array<{id: string; filename: string; modTime: number; creationTime?: number}> = [];
        let handledSyncedCount = 0;
        let handledDeferredCount = 0;
        let handledSkippedCount = 0;
        let cancelled = shouldCancel();
        let consecutiveKnown = 0;
        let newestVisibleCreationTime = sourceCheckpoint.newestCreationTime;
        let oldestScannedCreationTime = sourceCheckpoint.oldestScannedCreationTime;

        if (!cancelled && (limit === undefined || limit > 0)) {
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
                        await this.flushPublishBatch(batch);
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

            if (!cancelled && limit === undefined && !this.closed) {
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

    async syncAssetIds(assetIds: string[], allowNetworkAccess = false): Promise<FotosPhotoLibrarySyncSummary> {
        const ids = [...new Set(assetIds.filter(assetId => assetId.length > 0))];
        return this.syncAfterPermission(ids.length, async () => ids, allowNetworkAccess);
    }

    private async syncAfterPermission(
        requestedCount: number,
        getIds: (native: FotosPhotoKitNative) => Promise<string[]>,
        allowNetworkAccess = false,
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
        return this.enqueue(async () => this.syncAssetRefsSerially(native, await getIds(native), permission, allowNetworkAccess));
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
        this.subscription?.remove();
        this.subscription = undefined;
        await this.pendingWork;
        await this.localAssetLoad?.catch(() => undefined);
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
    ): Promise<FotosPhotoLibrarySyncSummary> {
        const syncedEntries: SyncedAssetResult[] = [];
        const deferredAssets: FotosDeferredPhotoKitAsset[] = [];
        const issues: FotosPhotoLibrarySyncIssue[] = [];
        try {
            await this.ensureLocalAssetIndex();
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
            if (refreshAlbums || albumBindingsChanged) await this.syncAlbums(native, permission.accessPrivileges === 'all');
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
        let unconsumedThumbnail = original.thumbnailUri;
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
                    verifiedAt,
                    updatedAt,
                });
            } else {
                const deviceId = this.deps.getInstanceId() ?? Platform.OS;
                await appendFotosDeviceBookContent(this.deps, {
                    deviceId,
                    role: 'mobile',
                    entries: [entryResult.hash as SHA256Hash<FotosEntry>],
                    sourceIdHashes: [sourceState.sourceIdHash as any],
                    entryIdHashes: [sourceState.entryIdHash as any],
                    variants: mergedVariants,
                    locators: [locatorResult.hash],
                });
                await appendMediaBookContent(this.deps, {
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
                this.albumAssetHashes.set(asset.id, contentHash);
                if (verifiedAt) this.assetVerificationTimes.set(asset.id, verifiedAt);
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
                batch.stagedNonSyncedAssets.push({assetId: asset.id, status, updatedAt: modTime});
            } else {
                const deviceId = this.deps.getInstanceId() ?? Platform.OS;
                await appendMediaBookContent(this.deps, {
                    author: owner as SHA256IdHash<Person>,
                    deviceId,
                    sourceIdHashes: [source.idHash],
                    entryIdHashes: [storedEntry.idHash],
                    sourceRefs: sourceEntry.sourceRef ? [String(sourceEntry.sourceRef)] : undefined,
                });
                this.knownSourceEntries.set(asset.id, {status, updatedAt: modTime});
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
        if (hasDevice) {
            await appendFotosDeviceBookContent(this.deps, {
                deviceId,
                role: 'mobile',
                entries: batch.deviceEntries,
                sourceIdHashes: [...batch.deviceSourceIdHashes] as any,
                entryIdHashes: [...batch.deviceEntryIdHashes] as any,
                variants: batch.deviceVariants,
                locators: batch.deviceLocators,
            });
        }
        if (hasMedia) {
            await appendMediaBookContent(this.deps, {
                author: observer as SHA256IdHash<Person>,
                deviceId,
                sourceIdHashes: [...batch.mediaSourceIdHashes],
                entryIdHashes: [...batch.mediaEntryIdHashes],
                sourceRefs: batch.mediaSourceRefs.size > 0 ? [...batch.mediaSourceRefs] : undefined,
                artifactIdHashes: batch.mediaArtifactIdHashes.size > 0 ? [...batch.mediaArtifactIdHashes] : undefined,
            });
        }
        if (hasManifest) {
            await this.addEntriesToManifest(batch.manifestEntries);
        }
        for (const staged of batch.stagedNonSyncedAssets) {
            this.knownSourceEntries.set(staged.assetId, {status: staged.status, updatedAt: staged.updatedAt});
        }
        for (const staged of batch.stagedLocalAssets) {
            this.rememberLocalAsset(staged.contentHash, staged.assetId);
            this.albumAssetHashes.set(staged.assetId, staged.contentHash);
            if (staged.verifiedAt) this.assetVerificationTimes.set(staged.assetId, staged.verifiedAt);
            this.knownSourceEntries.set(staged.assetId, {status: 'synced', updatedAt: staged.updatedAt});
            this.clearDeferredAsset(staged.assetId);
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

    private async ensureLocalAssetIndex(): Promise<void> {
        this.localAssetLoad ??= this.loadLocalAssetIndex().catch(error => {
            this.localAssetLoad = undefined;
            throw error;
        });
        await this.localAssetLoad;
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

    private async loadLocalAssetIndex(): Promise<void> {
        if (!this.galleryLocator) return;
        const deviceId = this.deps.getInstanceId();
        if (!deviceId) throw new Error('The gallery requires the local device identity');

        const hydrateDeviceLocators = async () => {
            const bookId = await this.deps.calculateIdHashOfObj({$type$: 'FotosDeviceBook', id: makeFotosDeviceBookId(deviceId)});
            const book = await this.readVersionedObject<FotosDeviceBook>(bookId);
            const locatorHashes = [...(book?.locators ?? [])];
            const variantCache = new Map<string, Promise<FotosMediaVariant | null>>();
            const readVariant = (variantIdHash: string): Promise<FotosMediaVariant | null> => {
                let cached = variantCache.get(variantIdHash);
                if (!cached) {
                    cached = this.readVersionedObject<FotosMediaVariant>(variantIdHash);
                    variantCache.set(variantIdHash, cached);
                }
                return cached;
            };
            for (let offset = 0; offset < locatorHashes.length; offset += 32) {
                const batch = await Promise.all(locatorHashes.slice(offset, offset + 32).map(async hash => {
                    let locator: FotosMediaLocator;
                    try {
                        locator = await getObject(hash);
                    } catch (error) {
                        if (error instanceof Error && error.name === 'FileNotFoundError') return null;
                        throw error;
                    }
                    if (!locator || !this.isDeviceGalleryLocator(locator, deviceId)) return null;
                    const variant = await readVariant(locator.variant);
                    if (variant?.role !== 'original') return null;
                    return {locator, variant};
                }));
                for (const resolved of batch) {
                    if (!resolved) continue;
                    const {locator, variant} = resolved;
                    this.rememberLocalAsset(variant.contentHash, locator.locator);
                    const currentHash = this.albumAssetHashes.get(locator.locator);
                    const currentTime = this.assetVerificationTimes.get(locator.locator) ?? '';
                    const lastVerifiedAt = locator.lastVerifiedAt ?? '';
                    if (!currentHash || lastVerifiedAt > currentTime || (lastVerifiedAt === currentTime && variant.contentHash < currentHash)) {
                        this.albumAssetHashes.set(locator.locator, variant.contentHash);
                        this.assetVerificationTimes.set(locator.locator, lastVerifiedAt);
                    }
                }
            }
        };

        const hydrateSourceEntries = async () => {
            // Hydrate mobile-library Source checkpoint and known SourceEntries directly from the ONE DAG.
            const source = await this.readMobileLibrarySource().catch(error => {
                console.warn('[FotosLibrarySync] Failed to read mobile Source checkpoint from ONE', error);
                return null;
            });
            const owner = this.deps.getOwnerId();
            if (!owner || typeof readMediaBook !== 'function') return;
            const mediaBook = await readMediaBook(this.deps, owner as SHA256IdHash<Person>, deviceId).catch(error => {
                console.warn('[FotosLibrarySync] Failed to read mobile MediaBook from ONE', error);
                return undefined;
            });
            const entryIdHashes = mediaBook?.obj?.entryIdHashes ?? [];
            for (let offset = 0; offset < entryIdHashes.length; offset += 32) {
                const entries = await Promise.all(entryIdHashes.slice(offset, offset + 32).map(async idHash => {
                    return this.readVersionedObject<SourceEntry>(idHash).catch(() => null);
                }));
                for (const entry of entries) {
                    if (!entry || entry.$type$ !== 'SourceEntry' || entry.kind !== 'mobile-asset') continue;
                    if (source && entry.sourceId !== source.idHash) continue;
                    const updatedAt = normalizeModTime(entry.updatedAt);
                    const status: KnownSourceEntryStatus = entry.contentHash
                        ? 'synced'
                        : entry.summary === 'icloud-deferred'
                            ? 'deferred'
                            : entry.summary?.startsWith('sync-skipped')
                                ? 'skipped'
                                : 'synced';
                    const current = this.knownSourceEntries.get(entry.locator);
                    // Indexed SourceEntry (with contentHash) supersedes deferred/skipped entries; newer updatedAt wins.
                    if (
                        !current
                        || updatedAt > current.updatedAt
                        || (updatedAt === current.updatedAt && sourceEntryStatusRank(status) >= sourceEntryStatusRank(current.status))
                        || (current.status !== 'synced' && status === 'synced' && updatedAt >= current.updatedAt)
                    ) {
                        this.knownSourceEntries.set(entry.locator, {status, updatedAt});
                    }
                }
            }
        };

        await Promise.all([hydrateDeviceLocators(), hydrateSourceEntries()]);
    }

    private isDeviceGalleryLocator(locator: FotosMediaLocator, deviceId: string): boolean {
        return locator.scope === 'device-local' && locator.deviceId === deviceId
            && locator.kind === this.galleryLocator?.kind && locator.platform === this.galleryLocator?.platform;
    }

    async getLocalPhotoHashes(): Promise<ReadonlyMap<string, string>> {
        await this.ensureLocalAssetIndex();
        if (this.galleryLocator && !this.closed && !this.subscription) {
            const access = await MediaLibrary.getPermissionsAsync(false, ['photo', 'video']);
            if (access.granted && !this.closed) this.observeLibrary(access);
        }
        return new Map(this.albumAssetHashes);
    }

    async addPhotoTag(contentHash: string, value: string): Promise<void> {
        const tag = value.normalize('NFC').trim().replace(/\s+/g, ' ');
        if (!tag || tag.length > MAX_FOTOS_TAG_LENGTH) throw new Error(`Enter a tag of up to ${MAX_FOTOS_TAG_LENGTH} characters.`);
        return this.enqueue(async () => {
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
            const tagged: FotosEntry = {...selected.entry, tags: new Set([...tags, tag])};
            const stored = await this.deps.storeVersionedObject(tagged);
            await this.storeOwnedManifest(owner, manifestId, {
                ...manifest, entries: new Set([...manifest.entries, stored.hash as SHA256Hash<FotosEntry>]),
            });
        });
    }

    async getNativeAlbumSummaries(): Promise<ReadonlyMap<string, FotosNativeAlbumSummary>> {
        const summaries = new Map<string, FotosNativeAlbumSummary>();
        if (!this.galleryLocator) return summaries;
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

        const albumIdsByCollectionId = await this.resolveLocalAlbumIdsByCollectionId(owner, deviceId, manifest);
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
    ): Promise<Map<string, string[]>> {
        const result = new Map<string, string[]>();
        if (!this.galleryLocator || !manifest.albumBindings?.size || !manifest.collections?.size) {
            return result;
        }
        const libraryId = await this.digestBytes(new TextEncoder().encode(deviceId));
        const bindingPrefix = `fotos-gallery-album-binding:v1:${owner}:${this.galleryLocator.platform}:${libraryId}:`;
        const collectionIdByHash = new Map<string, string>();
        for (const ref of manifest.collections) {
            try {
                const collection = await getObject(ref) as FotosCollection | undefined;
                if (collection?.$type$ !== 'FotosCollection' || typeof collection.id !== 'string') continue;
                const idHash = await this.deps.calculateIdHashOfObj({
                    $type$: 'FotosCollection',
                    id: collection.id,
                });
                collectionIdByHash.set(String(idHash), collection.id);
            } catch {
                continue;
            }
        }

        for (const bindingRef of manifest.albumBindings) {
            try {
                const binding = await getObject(bindingRef) as FotosGalleryAlbumBinding | undefined;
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
            } catch {
                continue;
            }
        }
        return result;
    }

    private async ensureCollectionAlbumAssetsSynced(
        owner: string,
        collectionId: string,
        options: EnsureCollectionPreviewOptions,
    ): Promise<void> {
        if (!this.galleryLocator) return;
        const deviceId = this.deps.getInstanceId();
        if (!deviceId) return;
        const permission = await MediaLibrary.getPermissionsAsync(false, ['photo', 'video']).catch(() => null);
        if (!permission?.granted) return;

        await this.ensureLocalAssetIndex();
        const {manifest} = await this.requireOwnedManifest(owner);
        const albumIdsByCollectionId = await this.resolveLocalAlbumIdsByCollectionId(owner, deviceId, manifest);
        const albumIds = albumIdsByCollectionId.get(collectionId);
        if (!albumIds?.length) return;

        let existingCollectionSize = 0;
        for (const ref of manifest.collections ?? []) {
            try {
                const collection = await getObject(ref) as FotosCollection | undefined;
                if (collection?.$type$ === 'FotosCollection' && collection.id === collectionId) {
                    existingCollectionSize = collection.photoHashes.size;
                    break;
                }
            } catch {
                continue;
            }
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
                    await this.flushPublishBatch(batch);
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
            await this.buildCollectionPreviewVariants(collectionId, options);
            options.onProgress?.({collectionId, phase: 'publishing', processedCount: 0, totalCount: 1});
            const {manifest} = await this.requireOwnedManifest(owner);
            await shareFotosMobileCollection(owner as SHA256IdHash<Person>, manifest, collectionId, peerId as SHA256IdHash<Person>);
            options.onProgress?.({collectionId, phase: 'publishing', processedCount: 1, totalCount: 1});
        });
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
        await this.ensureLocalAssetIndex();
        const native = getFotosPhotoKit();
        let photoHashes: Set<string> | undefined;
        for (const ref of manifest.collections ?? []) {
            let collection: FotosCollection | undefined;
            try {
                collection = await getObject(ref) as FotosCollection | undefined;
            } catch {
                continue;
            }
            if (collection?.$type$ === 'FotosCollection' && collection.id === collectionId) {
                photoHashes = collection.photoHashes;
                break;
            }
        }
        if (!photoHashes) throw new Error('This Fotos collection is unavailable.');
        const ownedEntries = await this.resolveOwnedEntriesForContentHashes(manifest, photoHashes);
        const targets = [...photoHashes];
        const totalCount = targets.length;
        let processedCount = 0;
        let generatedCount = 0;
        let skippedCount = 0;
        const addedEntryHashes: Array<SHA256Hash<FotosEntry>> = [];
        const report = () => options.onProgress?.({collectionId, processedCount, totalCount});
        const allowNetworkAccess = options.allowNetworkAccess ?? false;
        const concurrency = Math.min(4, Math.max(1, targets.length));
        let cursor = 0;
        const worker = async (): Promise<void> => {
            while (!this.closed) {
                const index = cursor++;
                if (index >= targets.length) break;
                const contentHash = targets[index];
                try {
                    const owned = ownedEntries.get(contentHash);
                    const added = await this.ensureEntryPreviewVariant(native, owned, {
                        allowNetworkAccess,
                    });
                    if (added) {
                        generatedCount += 1;
                        addedEntryHashes.push(added);
                    } else {
                        skippedCount += 1;
                    }
                } catch (error) {
                    console.warn('[FotosPhotoKit] TV preview generation skipped a photo', error);
                    skippedCount += 1;
                } finally {
                    processedCount += 1;
                    report();
                }
            }
        };
        await Promise.all(Array.from({length: concurrency}, () => worker()));
        if (addedEntryHashes.length > 0) {
            await this.addEntriesToManifest(addedEntryHashes);
        }
        return {collectionId, totalCount, generatedCount, skippedCount};
    }

    private async ensureEntryPreviewVariant(
        native: FotosPhotoKitNative,
        entry: FotosEntry | undefined,
        options: {allowNetworkAccess: boolean},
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
        const resolved = await this.resolvePreviewBytes(native, entry, originalVariant, options.allowNetworkAccess);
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
    ): Promise<{bytes: Uint8Array; reusedBlob?: SHA256Hash<BLOB>} | null> {
        for (const assetId of this.localAssets.get(entry.contentHash) ?? []) {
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
            const ownedHashes = new Set<string>();
            for (const ref of manifest.entries) {
                try {
                    const entry = await getObject(ref) as FotosEntry | undefined;
                    if (entry?.contentHash) ownedHashes.add(entry.contentHash);
                } catch {
                    // Ignore missing/unresolvable manifest refs when checking ownership.
                }
            }
            const missing = uniqueHashes.filter(hash => !ownedHashes.has(hash));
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
                for (const ref of refs) {
                    const existing = await getObject(ref);
                    if (existing.id !== target.id) continue;
                    collection = existing;
                    refs.delete(ref);
                    break;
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

    /** Resolve a verified original from any device-local locator, including legacy raw IDs. */
    async resolveOriginal(entry: FotosEntry, allowNetworkAccess = false): Promise<ArrayBuffer> {
        const native = getFotosPhotoKit();
        await this.ensureLocalAssetIndex();
        for (const id of this.localAssets.get(entry.contentHash) ?? []) {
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
                this.albumAssetHashes.delete(assetId);
                this.assetVerificationTimes.delete(assetId);
                this.knownSourceEntries.delete(assetId);
                this.clearDeferredAsset(assetId);
            }
            if (removed.size) {
                for (const [hash, assets] of this.localAssets) {
                    for (const id of assets) if (removed.has(id)) assets.delete(id);
                    if (!assets.size) this.localAssets.delete(hash);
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
                await this.deps.storeVersionedObject({...book, locators, updatedAt: Math.max(Date.now(), book.updatedAt)});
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
