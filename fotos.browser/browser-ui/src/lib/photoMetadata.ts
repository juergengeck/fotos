import type {SHA256Hash, SHA256IdHash} from '@refinio/one.core/lib/util/type-checks.js';
import type {BLOB} from '@refinio/one.core/lib/recipes.js';
import {
    compactVersionHeadToCurrent,
    getObjectByIdHash,
    getVersionsNodeHashes,
    getVersionsNodes,
    storeVersionedObject,
} from '@refinio/one.core/lib/storage-versioned-objects.js';
import {getObject, getObjectWithType} from '@refinio/one.core/lib/storage-unversioned-objects.js';
import {readBlobAsArrayBuffer} from '@refinio/one.core/lib/storage-blob.js';
import {exists} from '@refinio/one.core/lib/system/storage-base.js';
import {getInstanceOwnerIdHash} from '@refinio/one.core/lib/instance.js';
import {calculateIdHashOfObj} from '@refinio/one.core/lib/util/object.js';
import {
    MAX_FOTOS_ENTRY_TAGS,
    MAX_FOTOS_TAG_LENGTH,
    type FotosEntry,
    type FotosMediaVariant,
    type FotosMediaVariantRole,
} from '@refinio/fotos.core';
import {getMediaMimeType} from '@refinio/media.core/media-types';
import type {ExifData, PhotoEntry} from '@/types/fotos';
import {addEntryToManifest} from './fotos-manifest.js';
import {isMissingVersionedObject} from './one-storage-errors.js';

export interface PhotoMetadataExifPatch {
    date?: string | null;
    camera?: string | null;
    lens?: string | null;
    focalLength?: string | null;
    aperture?: string | null;
    shutter?: string | null;
    iso?: number | null;
    gps?: {lat: number; lon: number} | null;
}

export interface PhotoMetadataPatch {
    name?: string;
    favorite?: boolean;
    tags?: string[];
    capturedAt?: string | null;
    exif?: PhotoMetadataExifPatch;
}

export interface PhotoEntryVersionSnapshot {
    entryHash: string;
    versionNodeHash: string | null;
    createdAt: number | null;
    isCurrent: boolean;
    isLocalOnly?: boolean;
    name: string;
    favorite: boolean;
    tags: string[];
    capturedAt?: string;
    updatedAt?: string;
    exif?: ExifData;
    faceCount?: number;
    variantCount: number;
    entry: FotosEntry | null;
}

export interface PhotoMediaVariantInfo {
    variantHash: string;
    contentHash: string;
    role: FotosMediaVariantRole;
    mime: string;
    byteSize?: number;
    width?: number;
    height?: number;
    label?: string;
    createdAt?: string;
    blobHash?: string;
    hasLocalBlob: boolean;
    isVisual: boolean;
}

export interface PhotoContentVersions {
    entryIdHash: string | null;
    entryVersions: PhotoEntryVersionSnapshot[];
    variants: PhotoMediaVariantInfo[];
    hasOneCoreEntry: boolean;
}

const VARIANT_ROLE_ORDER: Record<FotosMediaVariantRole, number> = {
    edit: 0,
    original: 1,
    preview: 2,
    transcode: 3,
    thumbnail: 4,
    'face-crop': 5,
    'analysis-input': 6,
    'analysis-output': 7,
};

const VISUAL_VARIANT_ROLES = new Set<FotosMediaVariantRole>([
    'edit',
    'original',
    'preview',
    'transcode',
    'thumbnail',
    'face-crop',
]);

export function formatByteSize(bytes: number | undefined): string {
    if (bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return '';
    if (bytes === 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    const exponent = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
    const value = bytes / Math.pow(1024, exponent);
    return `${value < 10 && exponent > 0 ? value.toFixed(1) : Math.round(value)} ${units[exponent]}`;
}

export function normalizePhotoTag(value: string): string {
    const normalized = value.normalize('NFC').trim().replace(/\s+/g, ' ');
    if (!normalized) {
        return '';
    }
    if (normalized.length > MAX_FOTOS_TAG_LENGTH) {
        throw new Error(`Tags must be at most ${MAX_FOTOS_TAG_LENGTH} characters.`);
    }
    return normalized;
}

export function normalizePhotoTags(values: readonly string[]): string[] {
    const seenLower = new Set<string>();
    const result: string[] = [];
    for (const raw of values) {
        const tag = normalizePhotoTag(raw);
        if (!tag) continue;
        const key = tag.toLowerCase();
        if (seenLower.has(key)) continue;
        if (result.length >= MAX_FOTOS_ENTRY_TAGS) {
            throw new Error(`A photo can have at most ${MAX_FOTOS_ENTRY_TAGS} tags.`);
        }
        seenLower.add(key);
        result.push(tag);
    }
    return result;
}

function normalizeOptionalText(value: string | null | undefined): string | undefined {
    if (value === null || value === undefined) return undefined;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
}

function normalizeOptionalIso(value: number | null | undefined): number | undefined {
    if (value === null || value === undefined) return undefined;
    const rounded = Math.round(value);
    if (!Number.isFinite(rounded) || rounded <= 0) {
        throw new Error('ISO must be a positive integer.');
    }
    return rounded;
}

function normalizeOptionalGps(
    value: {lat: number; lon: number} | null | undefined,
): {lat: number; lon: number} | undefined {
    if (value === null || value === undefined) return undefined;
    const {lat, lon} = value;
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
        throw new Error('GPS coordinates must have latitude in [-90, 90] and longitude in [-180, 180].');
    }
    return {lat, lon};
}

function basenameFromPath(value: string | undefined): string | undefined {
    if (!value) return undefined;
    const segments = value.split('/').filter(Boolean);
    return segments.length > 0 ? segments[segments.length - 1] : undefined;
}

export function extractExifFromFotosEntry(entry: FotosEntry): ExifData | undefined {
    const gps = typeof entry.exifGpsLat === 'number' && typeof entry.exifGpsLon === 'number'
        ? {lat: entry.exifGpsLat, lon: entry.exifGpsLon}
        : undefined;
    const exif: ExifData = {
        ...(entry.exifDate ? {date: entry.exifDate} : {}),
        ...(entry.exifCamera ? {camera: entry.exifCamera} : {}),
        ...(entry.exifLens ? {lens: entry.exifLens} : {}),
        ...(entry.exifFocalLength ? {focalLength: entry.exifFocalLength} : {}),
        ...(entry.exifAperture ? {aperture: entry.exifAperture} : {}),
        ...(entry.exifShutter ? {shutter: entry.exifShutter} : {}),
        ...(entry.exifIso !== undefined ? {iso: entry.exifIso} : {}),
        ...(gps ? {gps} : {}),
        ...(entry.exifWidth !== undefined ? {width: entry.exifWidth} : {}),
        ...(entry.exifHeight !== undefined ? {height: entry.exifHeight} : {}),
    };
    return Object.keys(exif).length > 0 ? exif : undefined;
}

function mergeExifData(
    existing: ExifData | undefined,
    patch: PhotoMetadataExifPatch | undefined,
): ExifData | undefined {
    if (!patch) return existing;
    const next: ExifData = {...(existing ?? {})};

    if ('date' in patch) {
        const val = normalizeOptionalText(patch.date);
        if (val) next.date = val;
        else delete next.date;
    }
    if ('camera' in patch) {
        const val = normalizeOptionalText(patch.camera);
        if (val) next.camera = val;
        else delete next.camera;
    }
    if ('lens' in patch) {
        const val = normalizeOptionalText(patch.lens);
        if (val) next.lens = val;
        else delete next.lens;
    }
    if ('focalLength' in patch) {
        const val = normalizeOptionalText(patch.focalLength);
        if (val) next.focalLength = val;
        else delete next.focalLength;
    }
    if ('aperture' in patch) {
        const val = normalizeOptionalText(patch.aperture);
        if (val) next.aperture = val;
        else delete next.aperture;
    }
    if ('shutter' in patch) {
        const val = normalizeOptionalText(patch.shutter);
        if (val) next.shutter = val;
        else delete next.shutter;
    }
    if ('iso' in patch) {
        const val = normalizeOptionalIso(patch.iso);
        if (val !== undefined) next.iso = val;
        else delete next.iso;
    }
    if ('gps' in patch) {
        const val = normalizeOptionalGps(patch.gps);
        if (val) next.gps = val;
        else delete next.gps;
    }

    return Object.keys(next).length > 0 ? next : undefined;
}

export function applyPhotoMetadataPatchToPhotoEntry(
    photo: PhotoEntry,
    patch: PhotoMetadataPatch,
    updatedAt = new Date().toISOString(),
): PhotoEntry {
    const nextName = patch.name !== undefined ? normalizeOptionalText(patch.name) ?? photo.name : photo.name;
    const nextTags = patch.tags !== undefined ? normalizePhotoTags(patch.tags) : photo.tags;
    const nextFavorite = patch.favorite !== undefined ? patch.favorite : photo.favorite;
    const nextExif = mergeExifData(photo.exif, patch.exif);

    let nextCapturedAt = photo.capturedAt;
    if ('capturedAt' in patch) {
        nextCapturedAt = normalizeOptionalText(patch.capturedAt);
    } else if (patch.exif && 'date' in patch.exif) {
        nextCapturedAt = normalizeOptionalText(patch.exif.date) ?? photo.capturedAt;
    }

    return {
        ...photo,
        name: nextName,
        tags: nextTags,
        ...(nextFavorite !== undefined ? {favorite: nextFavorite} : {}),
        ...(nextCapturedAt ? {capturedAt: nextCapturedAt} : {capturedAt: undefined}),
        updatedAt,
        exif: nextExif,
    };
}

function buildBaseFotosEntryFromPhoto(photo: PhotoEntry): FotosEntry {
    const contentHash = photo.contentHash ?? photo.hash;
    const entry: FotosEntry = {
        $type$: 'FotosEntry',
        contentHash,
        streamId: photo.hash,
        mime: getMediaMimeType(photo.name, photo.mimeType),
        size: photo.size,
    };
    if (photo.name) entry.originalFilename = photo.name;
    if (photo.capturedAt) entry.capturedAt = photo.capturedAt;
    if (photo.updatedAt) entry.updatedAt = photo.updatedAt;
    if (photo.sourcePath && !photo.sourcePath.startsWith('remote:')) entry.sourcePath = photo.sourcePath;
    if (photo.folderPath) entry.folderPath = photo.folderPath;
    if (photo.favorite !== undefined) entry.favorite = photo.favorite;
    if (photo.tags.length > 0) entry.tags = new Set(normalizePhotoTags(photo.tags));
    if (photo.exif) {
        if (photo.exif.date) entry.exifDate = photo.exif.date;
        if (photo.exif.camera) entry.exifCamera = photo.exif.camera;
        if (photo.exif.lens) entry.exifLens = photo.exif.lens;
        if (photo.exif.focalLength) entry.exifFocalLength = photo.exif.focalLength;
        if (photo.exif.aperture) entry.exifAperture = photo.exif.aperture;
        if (photo.exif.shutter) entry.exifShutter = photo.exif.shutter;
        if (photo.exif.iso !== undefined) entry.exifIso = photo.exif.iso;
        if (photo.exif.gps) {
            entry.exifGpsLat = photo.exif.gps.lat;
            entry.exifGpsLon = photo.exif.gps.lon;
        }
        if (photo.exif.width !== undefined) entry.exifWidth = photo.exif.width;
        if (photo.exif.height !== undefined) entry.exifHeight = photo.exif.height;
    }
    if (photo.faces && photo.faces.count > 0) {
        entry.faceCount = photo.faces.count;
    }
    return entry;
}

export function applyPhotoMetadataPatchToFotosEntry(
    base: FotosEntry,
    photo: PhotoEntry,
    patch: PhotoMetadataPatch,
    updatedAt = new Date().toISOString(),
): FotosEntry {
    const {
        $versionHash$: _omittedVersionHash,
        ...rest
    } = base;
    const next: FotosEntry = {
        ...rest,
        $type$: 'FotosEntry',
        updatedAt,
    };

    if (patch.name !== undefined) {
        const name = normalizeOptionalText(patch.name);
        if (name) next.originalFilename = name;
        else delete next.originalFilename;
    } else if (!next.originalFilename && photo.name) {
        next.originalFilename = photo.name;
    }

    if (patch.favorite !== undefined) {
        if (patch.favorite) next.favorite = true;
        else delete next.favorite;
    }

    if (patch.tags !== undefined) {
        const tags = normalizePhotoTags(patch.tags);
        if (tags.length > 0) next.tags = new Set(tags);
        else delete next.tags;
    }

    if ('capturedAt' in patch) {
        const capturedAt = normalizeOptionalText(patch.capturedAt);
        if (capturedAt) next.capturedAt = capturedAt;
        else delete next.capturedAt;
    }

    if (patch.exif) {
        if ('date' in patch.exif) {
            const val = normalizeOptionalText(patch.exif.date);
            if (val) {
                next.exifDate = val;
                if (!('capturedAt' in patch)) {
                    next.capturedAt = val;
                }
            } else {
                delete next.exifDate;
            }
        }
        if ('camera' in patch.exif) {
            const val = normalizeOptionalText(patch.exif.camera);
            if (val) next.exifCamera = val;
            else delete next.exifCamera;
        }
        if ('lens' in patch.exif) {
            const val = normalizeOptionalText(patch.exif.lens);
            if (val) next.exifLens = val;
            else delete next.exifLens;
        }
        if ('focalLength' in patch.exif) {
            const val = normalizeOptionalText(patch.exif.focalLength);
            if (val) next.exifFocalLength = val;
            else delete next.exifFocalLength;
        }
        if ('aperture' in patch.exif) {
            const val = normalizeOptionalText(patch.exif.aperture);
            if (val) next.exifAperture = val;
            else delete next.exifAperture;
        }
        if ('shutter' in patch.exif) {
            const val = normalizeOptionalText(patch.exif.shutter);
            if (val) next.exifShutter = val;
            else delete next.exifShutter;
        }
        if ('iso' in patch.exif) {
            const val = normalizeOptionalIso(patch.exif.iso);
            if (val !== undefined) next.exifIso = val;
            else delete next.exifIso;
        }
        if ('gps' in patch.exif) {
            const val = normalizeOptionalGps(patch.exif.gps);
            if (val) {
                next.exifGpsLat = val.lat;
                next.exifGpsLon = val.lon;
            } else {
                delete next.exifGpsLat;
                delete next.exifGpsLon;
            }
        }
    }

    return next;
}

export function buildPhotoEntryFromFotosEntry(photo: PhotoEntry, entry: FotosEntry): PhotoEntry {
    const exif = extractExifFromFotosEntry(entry);
    const mergedExif: ExifData | undefined = exif || photo.exif?.width || photo.exif?.height
        ? {
            ...(photo.exif?.width !== undefined ? {width: photo.exif.width} : {}),
            ...(photo.exif?.height !== undefined ? {height: photo.exif.height} : {}),
            ...(exif ?? {}),
        }
        : undefined;
    const name = entry.originalFilename ?? basenameFromPath(entry.sourcePath) ?? photo.name;
    const tags = entry.tags ? [...entry.tags].sort((a, b) => a.localeCompare(b)) : [];

    return {
        ...photo,
        name,
        favorite: entry.favorite === true,
        tags,
        capturedAt: entry.capturedAt ?? entry.exifDate ?? photo.capturedAt,
        updatedAt: entry.updatedAt ?? photo.updatedAt,
        exif: mergedExif && Object.keys(mergedExif).length > 0 ? mergedExif : undefined,
    };
}

export function describeVersionChanges(
    current: PhotoEntryVersionSnapshot,
    previous: PhotoEntryVersionSnapshot | undefined,
): string[] {
    if (!previous) {
        return ['Initial version'];
    }
    const changes: string[] = [];
    if (current.name !== previous.name) changes.push('Name');
    if (current.favorite !== previous.favorite) changes.push(current.favorite ? 'Favorited' : 'Unfavorited');
    const curTags = [...current.tags].sort().join('\u0000');
    const prevTags = [...previous.tags].sort().join('\u0000');
    if (curTags !== prevTags) changes.push('Tags');
    if ((current.capturedAt ?? '') !== (previous.capturedAt ?? '') || (current.exif?.date ?? '') !== (previous.exif?.date ?? '')) {
        changes.push('Date');
    }
    if ((current.exif?.camera ?? '') !== (previous.exif?.camera ?? '')) changes.push('Camera');
    if ((current.exif?.lens ?? '') !== (previous.exif?.lens ?? '')) changes.push('Lens');
    if ((current.exif?.focalLength ?? '') !== (previous.exif?.focalLength ?? '')) changes.push('Focal length');
    if ((current.exif?.aperture ?? '') !== (previous.exif?.aperture ?? '')) changes.push('Aperture');
    if ((current.exif?.shutter ?? '') !== (previous.exif?.shutter ?? '')) changes.push('Shutter');
    if (current.exif?.iso !== previous.exif?.iso) changes.push('ISO');
    const curGps = current.exif?.gps ? `${current.exif.gps.lat},${current.exif.gps.lon}` : '';
    const prevGps = previous.exif?.gps ? `${previous.exif.gps.lat},${previous.exif.gps.lon}` : '';
    if (curGps !== prevGps) changes.push('GPS');
    if (current.faceCount !== previous.faceCount) changes.push('Faces');
    if (current.variantCount !== previous.variantCount) changes.push('Variants');
    return changes.length > 0 ? changes : ['Metadata updated'];
}

function buildLocalFallbackVersions(photo: PhotoEntry): PhotoContentVersions {
    const contentHash = photo.contentHash ?? photo.hash;
    const localSnapshot: PhotoEntryVersionSnapshot = {
        entryHash: contentHash,
        versionNodeHash: null,
        createdAt: photo.updatedAt ? Date.parse(photo.updatedAt) || null : null,
        isCurrent: true,
        isLocalOnly: true,
        name: photo.name,
        favorite: photo.favorite === true,
        tags: [...photo.tags],
        capturedAt: photo.capturedAt,
        updatedAt: photo.updatedAt,
        exif: photo.exif,
        faceCount: photo.faces?.count,
        variantCount: photo.sourcePath ? 1 : 0,
        entry: null,
    };

    const variants: PhotoMediaVariantInfo[] = [];
    if (photo.sourcePath) {
        variants.push({
            variantHash: `local-original:${contentHash}`,
            contentHash,
            role: 'original',
            mime: getMediaMimeType(photo.name, photo.mimeType),
            byteSize: photo.size,
            width: photo.exif?.width,
            height: photo.exif?.height,
            label: photo.name,
            createdAt: photo.capturedAt ?? photo.addedAt,
            hasLocalBlob: !photo.sourcePath.startsWith('remote:'),
            isVisual: true,
        });
    }

    return {
        entryIdHash: null,
        entryVersions: [localSnapshot],
        variants,
        hasOneCoreEntry: false,
    };
}

async function resolveVariantsFromEntry(entry: FotosEntry): Promise<PhotoMediaVariantInfo[]> {
    const variantHashes = entry.variants ? [...entry.variants] : [];
    const resolved = await Promise.all(variantHashes.map(async (variantHash): Promise<PhotoMediaVariantInfo | null> => {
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
                isVisual: VISUAL_VARIANT_ROLES.has(variant.role),
            };
        } catch {
            return null;
        }
    }));

    return resolved
        .filter((item): item is PhotoMediaVariantInfo => item !== null)
        .sort((left, right) =>
            (VARIANT_ROLE_ORDER[left.role] ?? 99) - (VARIANT_ROLE_ORDER[right.role] ?? 99)
            || (left.label ?? '').localeCompare(right.label ?? '')
            || left.variantHash.localeCompare(right.variantHash),
        );
}

function buildVersionSnapshotFromEntry(
    entry: FotosEntry,
    entryHash: string,
    versionNodeHash: string | null,
    createdAt: number | null,
    isCurrent: boolean,
    fallbackName: string,
): PhotoEntryVersionSnapshot {
    return {
        entryHash,
        versionNodeHash,
        createdAt,
        isCurrent,
        name: entry.originalFilename ?? basenameFromPath(entry.sourcePath) ?? fallbackName,
        favorite: entry.favorite === true,
        tags: entry.tags ? [...entry.tags].sort((a, b) => a.localeCompare(b)) : [],
        capturedAt: entry.capturedAt,
        updatedAt: entry.updatedAt,
        exif: extractExifFromFotosEntry(entry),
        faceCount: entry.faceCount,
        variantCount: entry.variants?.size ?? 0,
        entry,
    };
}

function isMissingVersionHistoryError(error: unknown): boolean {
    if (isMissingVersionedObject(error)) return true;
    const message = error instanceof Error ? error.message : String(error ?? '');
    return message.includes('No versions node hashes found');
}

export async function loadPhotoContentVersions(photo: PhotoEntry): Promise<PhotoContentVersions> {
    if (!getInstanceOwnerIdHash()) {
        return buildLocalFallbackVersions(photo);
    }

    const contentHash = photo.contentHash ?? photo.hash;
    const entryIdHash = await calculateIdHashOfObj({
        $type$: 'FotosEntry',
        contentHash,
    } as any) as SHA256IdHash<FotosEntry>;

    let nodes;
    let nodeHashes: Array<SHA256Hash<any>> | undefined;
    try {
        [nodes, nodeHashes] = await Promise.all([
            getVersionsNodes<FotosEntry>(entryIdHash),
            getVersionsNodeHashes<FotosEntry>(entryIdHash),
        ]);
    } catch (error) {
        if (!isMissingVersionHistoryError(error)) {
            throw error;
        }
        return buildLocalFallbackVersions(photo);
    }

    if (!nodes || nodes.length === 0) {
        return buildLocalFallbackVersions(photo);
    }

    // getVersionsNodes returns oldest -> newest; present newest (current) first.
    const orderedIndexes = nodes.map((_, idx) => idx).reverse();
    const snapshots: PhotoEntryVersionSnapshot[] = [];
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
            snapshots.push(buildVersionSnapshotFromEntry(
                entry,
                entryHash,
                versionNodeHash,
                typeof node.creationTime === 'number' ? node.creationTime : null,
                isCurrent,
                photo.name,
            ));
        } catch {
            // Historical version payload may not be present locally; still show node metadata.
            snapshots.push({
                entryHash,
                versionNodeHash,
                createdAt: typeof node.creationTime === 'number' ? node.creationTime : null,
                isCurrent,
                name: photo.name,
                favorite: false,
                tags: [],
                variantCount: 0,
                entry: null,
            });
        }
    }

    const variants = currentEntry ? await resolveVariantsFromEntry(currentEntry) : [];

    return {
        entryIdHash: String(entryIdHash),
        entryVersions: snapshots,
        variants,
        hasOneCoreEntry: true,
    };
}

export async function resolveVariantPreviewUrl(variant: PhotoMediaVariantInfo): Promise<string | null> {
    if (!variant.blobHash || !variant.hasLocalBlob) {
        return null;
    }
    const buffer = await readBlobAsArrayBuffer(variant.blobHash as SHA256Hash<BLOB>);
    return URL.createObjectURL(new Blob([buffer], {
        type: variant.mime || 'application/octet-stream',
    }));
}

export interface PersistPhotoMetadataOptions {
    keepVersionHistory?: boolean;
}

export async function persistPhotoMetadataEdit(
    photo: PhotoEntry,
    patch: PhotoMetadataPatch,
    options: PersistPhotoMetadataOptions = {},
): Promise<{photo: PhotoEntry; entryHash: string | null}> {
    const updatedAt = new Date().toISOString();
    const nextPhoto = applyPhotoMetadataPatchToPhotoEntry(photo, patch, updatedAt);

    if (!getInstanceOwnerIdHash()) {
        return {photo: nextPhoto, entryHash: null};
    }

    const contentHash = photo.contentHash ?? photo.hash;
    const entryIdHash = await calculateIdHashOfObj({
        $type$: 'FotosEntry',
        contentHash,
    } as any) as SHA256IdHash<FotosEntry>;

    let baseEntry: FotosEntry;
    try {
        const stored = await getObjectByIdHash(entryIdHash);
        baseEntry = stored.obj as unknown as FotosEntry;
    } catch (error) {
        if (!isMissingVersionedObject(error)) {
            throw error;
        }
        baseEntry = buildBaseFotosEntryFromPhoto(photo);
    }

    const nextEntry = applyPhotoMetadataPatchToFotosEntry(baseEntry, nextPhoto, patch, updatedAt);
    const result = await storeVersionedObject(nextEntry as unknown as FotosEntry);

    if (options.keepVersionHistory !== true) {
        await compactVersionHeadToCurrent(result.idHash as SHA256IdHash<FotosEntry>);
    }

    await addEntryToManifest(result.hash as SHA256Hash<FotosEntry>);

    return {
        photo: nextPhoto,
        entryHash: String(result.hash),
    };
}

export async function restorePhotoEntryVersion(
    photo: PhotoEntry,
    targetEntryHash: string,
    options: PersistPhotoMetadataOptions = {},
): Promise<{photo: PhotoEntry; entryHash: string}> {
    if (!getInstanceOwnerIdHash()) {
        throw new Error('ONE storage is not initialized.');
    }

    const target = await getObject(targetEntryHash as SHA256Hash<FotosEntry>) as FotosEntry;
    const contentHash = photo.contentHash ?? photo.hash;
    if (target.contentHash !== contentHash) {
        throw new Error('Version does not belong to this photo.');
    }

    const entryIdHash = await calculateIdHashOfObj({
        $type$: 'FotosEntry',
        contentHash,
    } as any) as SHA256IdHash<FotosEntry>;

    let currentEntry: FotosEntry | undefined;
    try {
        currentEntry = (await getObjectByIdHash(entryIdHash)).obj as unknown as FotosEntry;
    } catch (error) {
        if (!isMissingVersionedObject(error)) throw error;
    }

    const {$versionHash$: _ignored, ...targetRest} = target;
    const restoredEntry: FotosEntry = {
        ...targetRest,
        $type$: 'FotosEntry',
        updatedAt: new Date().toISOString(),
        ...(currentEntry?.variants?.size && !target.variants?.size ? {variants: currentEntry.variants} : {}),
        ...(currentEntry?.thumb && !target.thumb ? {thumb: currentEntry.thumb} : {}),
        ...(currentEntry?.acquisitionObservations?.size && !target.acquisitionObservations?.size
            ? {acquisitionObservations: currentEntry.acquisitionObservations}
            : {}),
    };

    const result = await storeVersionedObject(restoredEntry as unknown as FotosEntry);
    if (options.keepVersionHistory !== true) {
        await compactVersionHeadToCurrent(result.idHash as SHA256IdHash<FotosEntry>);
    }
    await addEntryToManifest(result.hash as SHA256Hash<FotosEntry>);

    return {
        photo: buildPhotoEntryFromFotosEntry(photo, restoredEntry),
        entryHash: String(result.hash),
    };
}

export async function compactPhotoEntryVersionHistory(photo: PhotoEntry): Promise<boolean> {
    if (!getInstanceOwnerIdHash()) {
        return false;
    }
    const contentHash = photo.contentHash ?? photo.hash;
    const entryIdHash = await calculateIdHashOfObj({
        $type$: 'FotosEntry',
        contentHash,
    } as any) as SHA256IdHash<FotosEntry>;

    const compacted = await compactVersionHeadToCurrent(entryIdHash);
    if (!compacted) {
        return false;
    }
    try {
        const current = await getObjectByIdHash(entryIdHash);
        await addEntryToManifest(current.hash as SHA256Hash<FotosEntry>);
    } catch (error) {
        if (!isMissingVersionedObject(error)) throw error;
    }
    return true;
}
