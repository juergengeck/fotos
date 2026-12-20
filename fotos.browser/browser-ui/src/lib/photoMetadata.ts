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
    FOTOS_VARIANT_ROLE_ORDER,
    FOTOS_VISUAL_VARIANT_ROLES,
    applyFotosMetadataPatchToFotosEntry,
    applyFotosMetadataPatchToRecord,
    basenameFromPhotoPath,
    buildFotosVersionSnapshotFromEntry,
    describeFotosVersionChanges,
    extractExifFromFotosEntry,
    formatByteSize,
    normalizePhotoTag,
    normalizePhotoTags,
    type FotosContentVersions,
    type FotosEntry,
    type FotosEntryVersionSnapshot,
    type FotosMediaVariant,
    type FotosMediaVariantInfo,
    type FotosMetadataExifPatch,
    type FotosMetadataPatch,
} from '@refinio/fotos.core';
import {getMediaMimeType} from '@refinio/media.core/media-types';
import type {ExifData, PhotoEntry} from '@/types/fotos';
import {addEntryToManifest} from './fotos-manifest.js';
import {isMissingVersionedObject} from './one-storage-errors.js';

export type PhotoMetadataExifPatch = FotosMetadataExifPatch;
export type PhotoMetadataPatch = FotosMetadataPatch;
export type PhotoEntryVersionSnapshot = FotosEntryVersionSnapshot;
export type PhotoMediaVariantInfo = FotosMediaVariantInfo;
export type PhotoContentVersions = FotosContentVersions;

export {
    formatByteSize,
    normalizePhotoTag,
    normalizePhotoTags,
    extractExifFromFotosEntry,
    describeFotosVersionChanges as describeVersionChanges,
};

export function applyPhotoMetadataPatchToPhotoEntry(
    photo: PhotoEntry,
    patch: PhotoMetadataPatch,
    updatedAt = new Date().toISOString(),
): PhotoEntry {
    return applyFotosMetadataPatchToRecord(photo, patch, updatedAt);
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
    return applyFotosMetadataPatchToFotosEntry(base, patch, {
        fallbackName: photo.name,
        updatedAt,
    });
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
    const name = entry.originalFilename ?? basenameFromPhotoPath(entry.sourcePath) ?? photo.name;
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
                isVisual: FOTOS_VISUAL_VARIANT_ROLES.has(variant.role),
            };
        } catch {
            return null;
        }
    }));

    return resolved
        .filter((item): item is PhotoMediaVariantInfo => item !== null)
        .sort((left, right) =>
            (FOTOS_VARIANT_ROLE_ORDER[left.role] ?? 99) - (FOTOS_VARIANT_ROLE_ORDER[right.role] ?? 99)
            || (left.label ?? '').localeCompare(right.label ?? '')
            || left.variantHash.localeCompare(right.variantHash),
        );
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
            snapshots.push(buildFotosVersionSnapshotFromEntry(
                entry,
                entryHash,
                versionNodeHash,
                typeof node.creationTime === 'number' ? node.creationTime : null,
                isCurrent,
                photo.name,
            ));
        } catch {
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
