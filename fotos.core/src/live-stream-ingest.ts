/**
 * Adapter mapping an exported still frame, trimmed clip `[inMs, outMs]`, or
 * whole cached live stream into canonical content-addressed `FotosEntry` and
 * `FotosMediaVariant` payloads.
 *
 * Preserves:
 * - `contentHash` as canonical immutable media identity
 * - `streamId` linking every still, clip, or recording back to its originating live stream
 * - `capturedAt` set to the real capture timestamp so ingested items land in
 *   `Today` (or their true capture date) even when ingested later
 */

import type {BLOB} from '@refinio/one.core/lib/recipes.js';
import type {SHA256Hash, SHA256IdHash} from '@refinio/one.core/lib/util/type-checks.js';
import type {LiveIngestSelection} from '@refinio/media.core';
import type {FotosLiveFeed} from './live-streams.js';
import type {FotosMediaVariant} from './recipes/FotosMediaRecipes.js';
import type {FotosEntry} from './recipes/FotosRecipes.js';

export interface FotosLiveIngestThumbnail {
    contentHash: string;
    mime: string;
    byteSize?: number;
    width?: number;
    height?: number;
    blob?: SHA256Hash<BLOB>;
}

export interface FotosLiveIngestAsset {
    feed: Pick<FotosLiveFeed, 'feedId' | 'streamId' | 'title' | 'sourceKind' | 'ownerPeerName' | 'capabilities'>;
    selection: LiveIngestSelection;
    contentHash: string;
    mime: string;
    byteSize: number;
    /** Real wall-clock capture time (ms since epoch) of the still or clip start. */
    capturedAtMs: number;
    /** Duration in ms for clips or whole recordings (omitted for stills). */
    durationMs?: number;
    width?: number;
    height?: number;
    originalFilename?: string;
    originalBlob?: SHA256Hash<BLOB>;
    thumbnail?: FotosLiveIngestThumbnail;
    tags?: readonly string[];
    updatedAtMs?: number;
}

export interface FotosLiveIngestMaterialization {
    entry: FotosEntry;
    /** Build the `original` `FotosMediaVariant` once `entryIdHash` is computed/stored. */
    createOriginalVariant: (family: SHA256IdHash<FotosEntry>) => FotosMediaVariant;
    /** Build the `thumbnail` `FotosMediaVariant` when a poster thumbnail was extracted. */
    createThumbnailVariant?: (
        family: SHA256IdHash<FotosEntry>,
        derivedFrom?: SHA256IdHash<FotosMediaVariant>,
    ) => FotosMediaVariant;
}

const MIME_EXTENSIONS: Readonly<Record<string, string>> = {
    'image/jpeg': 'jpg',
    'image/png': 'png',
    'image/webp': 'webp',
    'video/mp4': 'mp4',
    'video/quicktime': 'mov',
    'video/webm': 'webm',
    'audio/mp4': 'm4a',
    'audio/aac': 'aac',
    'audio/opus': 'opus',
    'audio/webm': 'weba',
    'audio/wav': 'wav',
};

function extensionForMime(mime: string): string {
    const normalized = mime.split(';')[0].trim().toLowerCase();
    return MIME_EXTENSIONS[normalized] ?? 'bin';
}

function sanitizeSlug(value: string): string {
    const slug = value
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 40);
    return slug || 'stream';
}

function formatCompactTimestamp(ms: number): string {
    const iso = new Date(ms).toISOString();
    return iso.replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

function buildSourceLabel(feed: FotosLiveIngestAsset['feed']): string {
    const parts: string[] = [];
    if (feed.title.trim()) parts.push(feed.title.trim());
    if (feed.capabilities.sensor && feed.capabilities.sensor !== 'unknown') {
        parts.push(feed.capabilities.sensor);
    }
    if (feed.ownerPeerName && feed.ownerPeerName.trim() && feed.ownerPeerName.trim() !== feed.title.trim()) {
        parts.push(feed.ownerPeerName.trim());
    }
    return parts.join(' · ') || feed.sourceKind;
}

/**
 * Construct canonical `FotosEntry` and `FotosMediaVariant` builders from a
 * live-stream still, trimmed clip, or whole-session export.
 */
export function buildFotosEntryFromLiveIngest(
    asset: FotosLiveIngestAsset,
): FotosLiveIngestMaterialization {
    const contentHash = asset.contentHash.trim();
    if (!contentHash) {
        throw new Error('Live stream ingest requires a non-empty contentHash');
    }
    const streamId = asset.feed.streamId.trim();
    if (!streamId) {
        throw new Error('Live stream ingest requires a non-empty streamId');
    }
    const mime = asset.mime.trim();
    if (!mime) {
        throw new Error('Live stream ingest requires a non-empty mime type');
    }
    if (!Number.isFinite(asset.byteSize) || asset.byteSize < 0) {
        throw new Error('Live stream ingest requires a finite non-negative byteSize');
    }
    if (!Number.isFinite(asset.capturedAtMs)) {
        throw new Error('Live stream ingest requires a finite capturedAtMs timestamp');
    }
    if (asset.selection.kind === 'clip' && asset.selection.endMs <= asset.selection.startMs) {
        throw new Error('Clip ingest selection requires endMs > startMs');
    }

    const capturedAt = new Date(asset.capturedAtMs).toISOString();
    const updatedAt = new Date(asset.updatedAtMs ?? Date.now()).toISOString();
    const ext = extensionForMime(mime);
    const kindLabel = asset.selection.kind === 'still'
        ? 'still'
        : asset.selection.kind === 'clip'
            ? 'clip'
            : 'recording';
    const originalFilename = asset.originalFilename?.trim()
        || `${sanitizeSlug(asset.feed.title)}-${kindLabel}-${formatCompactTimestamp(asset.capturedAtMs)}.${ext}`;

    const durationSeconds = asset.selection.kind === 'still'
        ? undefined
        : typeof asset.durationMs === 'number' && Number.isFinite(asset.durationMs) && asset.durationMs > 0
            ? Math.round((asset.durationMs / 1000) * 1000) / 1000
            : asset.selection.kind === 'clip'
                ? Math.round(((asset.selection.endMs - asset.selection.startMs) / 1000) * 1000) / 1000
                : undefined;

    const tags = asset.tags && asset.tags.length > 0
        ? new Set(asset.tags.map(t => t.trim()).filter(Boolean))
        : undefined;

    const entry: FotosEntry = {
        $type$: 'FotosEntry',
        contentHash,
        streamId,
        mime,
        size: Math.floor(asset.byteSize),
        capturedAt,
        updatedAt,
        exifDate: capturedAt,
        exifCamera: buildSourceLabel(asset.feed),
        ...(asset.width !== undefined ? {exifWidth: Math.floor(asset.width)} : {}),
        ...(asset.height !== undefined ? {exifHeight: Math.floor(asset.height)} : {}),
        originalFilename,
        ...(durationSeconds !== undefined ? {duration: durationSeconds} : {}),
        ...(asset.thumbnail?.blob ? {thumb: asset.thumbnail.blob} : {}),
        ...(tags && tags.size > 0 ? {tags} : {}),
    };

    const createOriginalVariant = (family: SHA256IdHash<FotosEntry>): FotosMediaVariant => ({
        $type$: 'FotosMediaVariant',
        contentHash,
        family,
        role: 'original',
        mime,
        byteSize: Math.floor(asset.byteSize),
        ...(asset.width !== undefined ? {width: Math.floor(asset.width)} : {}),
        ...(asset.height !== undefined ? {height: Math.floor(asset.height)} : {}),
        ...(asset.originalBlob ? {blob: asset.originalBlob} : {}),
        createdAt: capturedAt,
        label: kindLabel,
    });

    const thumbnail = asset.thumbnail;
    const createThumbnailVariant = thumbnail
        ? (
            family: SHA256IdHash<FotosEntry>,
            derivedFrom?: SHA256IdHash<FotosMediaVariant>,
        ): FotosMediaVariant => ({
            $type$: 'FotosMediaVariant',
            contentHash: thumbnail.contentHash,
            family,
            role: 'thumbnail',
            mime: thumbnail.mime,
            ...(thumbnail.byteSize !== undefined ? {byteSize: Math.floor(thumbnail.byteSize)} : {}),
            ...(thumbnail.width !== undefined ? {width: Math.floor(thumbnail.width)} : {}),
            ...(thumbnail.height !== undefined ? {height: Math.floor(thumbnail.height)} : {}),
            ...(thumbnail.blob ? {blob: thumbnail.blob} : {}),
            ...(derivedFrom ? {derivedFrom} : {}),
            createdAt: capturedAt,
        })
        : undefined;

    return {
        entry,
        createOriginalVariant,
        ...(createThumbnailVariant ? {createThumbnailVariant} : {}),
    };
}
