import {
    MAX_FOTOS_ENTRY_TAGS,
    MAX_FOTOS_TAG_LENGTH,
    type FotosEntry,
} from './recipes/FotosRecipes.js';
import type {FotosMediaVariantRole} from './recipes/FotosMediaRecipes.js';

export interface FotosMetadataExif {
    date?: string;
    camera?: string;
    lens?: string;
    focalLength?: string;
    aperture?: string;
    shutter?: string;
    iso?: number;
    gps?: {lat: number; lon: number};
    width?: number;
    height?: number;
}

export interface FotosMetadataExifPatch {
    date?: string | null;
    camera?: string | null;
    lens?: string | null;
    focalLength?: string | null;
    aperture?: string | null;
    shutter?: string | null;
    iso?: number | null;
    gps?: {lat: number; lon: number} | null;
}

export interface FotosMetadataPatch {
    name?: string;
    favorite?: boolean;
    tags?: string[];
    capturedAt?: string | null;
    exif?: FotosMetadataExifPatch;
}

export interface FotosMetadataDraft {
    name: string;
    favorite: boolean;
    capturedAt: string;
    camera: string;
    lens: string;
    focalLength: string;
    aperture: string;
    shutter: string;
    iso: string;
    gpsLat: string;
    gpsLon: string;
}

export interface FotosMetadataRecord {
    name: string;
    favorite?: boolean;
    tags: string[];
    capturedAt?: string;
    updatedAt?: string;
    exif?: FotosMetadataExif;
}

export interface FotosEntryVersionSnapshot {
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
    exif?: FotosMetadataExif;
    faceCount?: number;
    variantCount: number;
    entry: FotosEntry | null;
}

export interface FotosMediaVariantInfo {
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

export interface FotosContentVersions {
    entryIdHash: string | null;
    entryVersions: FotosEntryVersionSnapshot[];
    variants: FotosMediaVariantInfo[];
    hasOneCoreEntry: boolean;
}

export const FOTOS_VARIANT_ROLE_ORDER: Record<FotosMediaVariantRole, number> = {
    edit: 0,
    original: 1,
    preview: 2,
    transcode: 3,
    thumbnail: 4,
    'face-crop': 5,
    'analysis-input': 6,
    'analysis-output': 7,
};

export const FOTOS_VISUAL_VARIANT_ROLES: ReadonlySet<FotosMediaVariantRole> = new Set<FotosMediaVariantRole>([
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

export function formatMetadataTimestamp(value: string | number | null | undefined): string | null {
    if (value === null || value === undefined || value === '') return null;
    const date = typeof value === 'number' ? new Date(value) : new Date(value);
    if (Number.isNaN(date.getTime())) {
        return typeof value === 'string' ? value : null;
    }
    return date.toLocaleString(undefined, {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
    });
}

function formatCompactDecimal(value: number, maxDecimals: number): string {
    const fixed = value.toFixed(maxDecimals);
    return fixed.replace(/\.?0+$/, '');
}

export function formatFocalLength(value: string | number | null | undefined): string | null {
    if (value === null || value === undefined) return null;
    const raw = typeof value === 'number' ? String(value) : value.trim();
    if (!raw) return null;
    if (/^\d+(?:\.\d+)?$/.test(raw)) {
        const parsed = Number(raw);
        if (Number.isFinite(parsed) && parsed > 0) {
            return `${formatCompactDecimal(parsed, 1)} mm`;
        }
    }
    return raw;
}

export function formatAperture(value: string | number | null | undefined): string | null {
    if (value === null || value === undefined) return null;
    const raw = typeof value === 'number' ? String(value) : value.trim();
    if (!raw) return null;
    if (/^\d+(?:\.\d+)?$/.test(raw)) {
        const parsed = Number(raw);
        if (Number.isFinite(parsed) && parsed > 0) {
            return `f/${formatCompactDecimal(parsed, 1)}`;
        }
    }
    return raw;
}

export function formatShutterSpeed(value: string | number | null | undefined): string | null {
    if (value === null || value === undefined) return null;
    const raw = typeof value === 'number' ? String(value) : value.trim();
    if (!raw) return null;
    if (/^\d+(?:\.\d+)?$/.test(raw)) {
        const seconds = Number(raw);
        if (!Number.isFinite(seconds) || seconds <= 0) return raw;
        if (seconds < 1) {
            const denominator = Math.round(1 / seconds);
            if (denominator >= 2) {
                return `1/${denominator}s`;
            }
        }
        return `${formatCompactDecimal(seconds, 2)}s`;
    }
    return raw;
}

export function formatVariantRole(role: FotosMediaVariantRole): string {
    switch (role) {
        case 'original': return 'Original';
        case 'preview': return 'Preview';
        case 'thumbnail': return 'Thumbnail';
        case 'edit': return 'Edit';
        case 'transcode': return 'Transcode';
        case 'face-crop': return 'Face crop';
        case 'analysis-input': return 'Analysis input';
        case 'analysis-output': return 'Analysis output';
    }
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

export function normalizeOptionalMetadataText(value: string | null | undefined): string | undefined {
    if (value === null || value === undefined) return undefined;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
}

export function normalizeOptionalMetadataIso(value: number | null | undefined): number | undefined {
    if (value === null || value === undefined) return undefined;
    const rounded = Math.round(value);
    if (!Number.isFinite(rounded) || rounded <= 0) {
        throw new Error('ISO must be a positive integer.');
    }
    return rounded;
}

export function normalizeOptionalMetadataGps(
    value: {lat: number; lon: number} | null | undefined,
): {lat: number; lon: number} | undefined {
    if (value === null || value === undefined) return undefined;
    const {lat, lon} = value;
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
        throw new Error('GPS coordinates must have latitude in [-90, 90] and longitude in [-180, 180].');
    }
    return {lat, lon};
}

export function basenameFromPhotoPath(value: string | undefined): string | undefined {
    if (!value) return undefined;
    const segments = value.split('/').filter(Boolean);
    return segments.length > 0 ? segments[segments.length - 1] : undefined;
}

export function extractExifFromFotosEntry(entry: FotosEntry): FotosMetadataExif | undefined {
    const gps = typeof entry.exifGpsLat === 'number' && typeof entry.exifGpsLon === 'number'
        ? {lat: entry.exifGpsLat, lon: entry.exifGpsLon}
        : undefined;
    const exif: FotosMetadataExif = {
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

export function createFotosMetadataDraft(record: FotosMetadataRecord): FotosMetadataDraft {
    return {
        name: record.name ?? '',
        favorite: record.favorite === true,
        capturedAt: record.exif?.date ?? record.capturedAt ?? '',
        camera: record.exif?.camera ?? '',
        lens: record.exif?.lens ?? '',
        focalLength: record.exif?.focalLength ?? '',
        aperture: record.exif?.aperture ?? '',
        shutter: record.exif?.shutter ?? '',
        iso: record.exif?.iso !== undefined ? String(record.exif.iso) : '',
        gpsLat: record.exif?.gps ? String(record.exif.gps.lat) : '',
        gpsLon: record.exif?.gps ? String(record.exif.gps.lon) : '',
    };
}

export function createFotosMetadataDraftFromEntry(
    entry: FotosEntry | undefined,
    fallbackName = '',
): FotosMetadataDraft {
    if (!entry) {
        return {
            name: fallbackName,
            favorite: false,
            capturedAt: '',
            camera: '',
            lens: '',
            focalLength: '',
            aperture: '',
            shutter: '',
            iso: '',
            gpsLat: '',
            gpsLon: '',
        };
    }
    return {
        name: entry.originalFilename ?? basenameFromPhotoPath(entry.sourcePath) ?? fallbackName,
        favorite: entry.favorite === true,
        capturedAt: entry.exifDate ?? entry.capturedAt ?? '',
        camera: entry.exifCamera ?? '',
        lens: entry.exifLens ?? '',
        focalLength: entry.exifFocalLength ?? '',
        aperture: entry.exifAperture ?? '',
        shutter: entry.exifShutter ?? '',
        iso: entry.exifIso !== undefined ? String(entry.exifIso) : '',
        gpsLat: typeof entry.exifGpsLat === 'number' ? String(entry.exifGpsLat) : '',
        gpsLon: typeof entry.exifGpsLon === 'number' ? String(entry.exifGpsLon) : '',
    };
}

export type ValidateFotosMetadataDraftResult =
    | {ok: true; patch: FotosMetadataPatch}
    | {ok: false; error: string};

export function validateFotosMetadataDraft(draft: FotosMetadataDraft): ValidateFotosMetadataDraftResult {
    let isoValue: number | null = null;
    if (draft.iso.trim()) {
        const parsedIso = Number(draft.iso.trim());
        if (!Number.isFinite(parsedIso) || parsedIso <= 0 || !Number.isInteger(parsedIso)) {
            return {ok: false, error: 'ISO must be a positive whole number.'};
        }
        isoValue = parsedIso;
    }

    let gpsValue: {lat: number; lon: number} | null = null;
    const latStr = draft.gpsLat.trim();
    const lonStr = draft.gpsLon.trim();
    if (latStr || lonStr) {
        if (!latStr || !lonStr) {
            return {ok: false, error: 'Enter both latitude and longitude for GPS coordinates.'};
        }
        const lat = Number(latStr);
        const lon = Number(lonStr);
        if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
            return {ok: false, error: 'GPS latitude must be -90..90 and longitude -180..180.'};
        }
        gpsValue = {lat, lon};
    }

    const trimmedName = draft.name.trim();
    if (!trimmedName) {
        return {ok: false, error: 'Name cannot be empty.'};
    }

    const captured = draft.capturedAt.trim() || null;
    return {
        ok: true,
        patch: {
            name: trimmedName,
            favorite: draft.favorite,
            capturedAt: captured,
            exif: {
                date: captured,
                camera: draft.camera.trim() || null,
                lens: draft.lens.trim() || null,
                focalLength: draft.focalLength.trim() || null,
                aperture: draft.aperture.trim() || null,
                shutter: draft.shutter.trim() || null,
                iso: isoValue,
                gps: gpsValue,
            },
        },
    };
}

export function mergeFotosMetadataExif(
    existing: FotosMetadataExif | undefined,
    patch: FotosMetadataExifPatch | undefined,
): FotosMetadataExif | undefined {
    if (!patch) return existing;
    const next: FotosMetadataExif = {...(existing ?? {})};

    if ('date' in patch) {
        const val = normalizeOptionalMetadataText(patch.date);
        if (val) next.date = val;
        else delete next.date;
    }
    if ('camera' in patch) {
        const val = normalizeOptionalMetadataText(patch.camera);
        if (val) next.camera = val;
        else delete next.camera;
    }
    if ('lens' in patch) {
        const val = normalizeOptionalMetadataText(patch.lens);
        if (val) next.lens = val;
        else delete next.lens;
    }
    if ('focalLength' in patch) {
        const val = normalizeOptionalMetadataText(patch.focalLength);
        if (val) next.focalLength = val;
        else delete next.focalLength;
    }
    if ('aperture' in patch) {
        const val = normalizeOptionalMetadataText(patch.aperture);
        if (val) next.aperture = val;
        else delete next.aperture;
    }
    if ('shutter' in patch) {
        const val = normalizeOptionalMetadataText(patch.shutter);
        if (val) next.shutter = val;
        else delete next.shutter;
    }
    if ('iso' in patch) {
        const val = normalizeOptionalMetadataIso(patch.iso);
        if (val !== undefined) next.iso = val;
        else delete next.iso;
    }
    if ('gps' in patch) {
        const val = normalizeOptionalMetadataGps(patch.gps);
        if (val) next.gps = val;
        else delete next.gps;
    }

    return Object.keys(next).length > 0 ? next : undefined;
}

export function applyFotosMetadataPatchToRecord<T extends FotosMetadataRecord>(
    record: T,
    patch: FotosMetadataPatch,
    updatedAt = new Date().toISOString(),
): T {
    const nextName = patch.name !== undefined
        ? normalizeOptionalMetadataText(patch.name) ?? record.name
        : record.name;
    const nextTags = patch.tags !== undefined ? normalizePhotoTags(patch.tags) : record.tags;
    const nextFavorite = patch.favorite !== undefined ? patch.favorite : record.favorite;
    const nextExif = mergeFotosMetadataExif(record.exif, patch.exif);

    let nextCapturedAt = record.capturedAt;
    if ('capturedAt' in patch) {
        nextCapturedAt = normalizeOptionalMetadataText(patch.capturedAt);
    } else if (patch.exif && 'date' in patch.exif) {
        nextCapturedAt = normalizeOptionalMetadataText(patch.exif.date) ?? record.capturedAt;
    }

    return {
        ...record,
        name: nextName,
        tags: nextTags,
        ...(nextFavorite !== undefined ? {favorite: nextFavorite} : {}),
        ...(nextCapturedAt ? {capturedAt: nextCapturedAt} : {capturedAt: undefined}),
        updatedAt,
        exif: nextExif,
    };
}

export function applyFotosMetadataPatchToFotosEntry(
    base: FotosEntry,
    patch: FotosMetadataPatch,
    options: {fallbackName?: string; updatedAt?: string} = {},
): FotosEntry {
    const updatedAt = options.updatedAt ?? new Date().toISOString();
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
        const name = normalizeOptionalMetadataText(patch.name);
        if (name) next.originalFilename = name;
        else delete next.originalFilename;
    } else if (!next.originalFilename && options.fallbackName) {
        next.originalFilename = options.fallbackName;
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
        const capturedAt = normalizeOptionalMetadataText(patch.capturedAt);
        if (capturedAt) next.capturedAt = capturedAt;
        else delete next.capturedAt;
    }

    if (patch.exif) {
        if ('date' in patch.exif) {
            const val = normalizeOptionalMetadataText(patch.exif.date);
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
            const val = normalizeOptionalMetadataText(patch.exif.camera);
            if (val) next.exifCamera = val;
            else delete next.exifCamera;
        }
        if ('lens' in patch.exif) {
            const val = normalizeOptionalMetadataText(patch.exif.lens);
            if (val) next.exifLens = val;
            else delete next.exifLens;
        }
        if ('focalLength' in patch.exif) {
            const val = normalizeOptionalMetadataText(patch.exif.focalLength);
            if (val) next.exifFocalLength = val;
            else delete next.exifFocalLength;
        }
        if ('aperture' in patch.exif) {
            const val = normalizeOptionalMetadataText(patch.exif.aperture);
            if (val) next.exifAperture = val;
            else delete next.exifAperture;
        }
        if ('shutter' in patch.exif) {
            const val = normalizeOptionalMetadataText(patch.exif.shutter);
            if (val) next.exifShutter = val;
            else delete next.exifShutter;
        }
        if ('iso' in patch.exif) {
            const val = normalizeOptionalMetadataIso(patch.exif.iso);
            if (val !== undefined) next.exifIso = val;
            else delete next.exifIso;
        }
        if ('gps' in patch.exif) {
            const val = normalizeOptionalMetadataGps(patch.exif.gps);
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

export function buildFotosVersionSnapshotFromEntry(
    entry: FotosEntry,
    entryHash: string,
    versionNodeHash: string | null,
    createdAt: number | null,
    isCurrent: boolean,
    fallbackName: string,
): FotosEntryVersionSnapshot {
    return {
        entryHash,
        versionNodeHash,
        createdAt,
        isCurrent,
        name: entry.originalFilename ?? basenameFromPhotoPath(entry.sourcePath) ?? fallbackName,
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

export function describeFotosVersionChanges(
    current: FotosEntryVersionSnapshot,
    previous: FotosEntryVersionSnapshot | undefined,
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

export function buildIndexHtmlMetadataAttrs(
    record: FotosMetadataRecord,
    originalFilename?: string,
): Record<string, string | undefined> {
    const exif = record.exif;
    return {
        'data-display-name': originalFilename && record.name !== originalFilename ? record.name : undefined,
        'data-favorite': record.favorite ? 'true' : undefined,
        'data-tags': record.tags.length > 0 ? record.tags.join(',') : undefined,
        'data-captured-at': record.capturedAt,
        'data-updated-at': record.updatedAt,
        'data-exif-date': exif?.date,
        'data-exif-camera': exif?.camera,
        'data-exif-lens': exif?.lens,
        'data-exif-focal': exif?.focalLength,
        'data-exif-aperture': exif?.aperture,
        'data-exif-shutter': exif?.shutter,
        'data-exif-iso': exif?.iso !== undefined ? String(exif.iso) : undefined,
        'data-exif-gps': exif?.gps ? `${exif.gps.lat},${exif.gps.lon}` : undefined,
    };
}
