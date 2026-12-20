import {File, Paths} from 'expo-file-system';
import {getMediaExpo} from '@refinio/media.expo';
import type {FotosEntry} from '@refinio/fotos.core';
import {FOTOS_THUMBNAIL_MAX_EDGE} from '@refinio/fotos.core/filesystem';

const IMAGE_PREVIEW_EXTENSIONS: Record<string, string> = {
    'image/jpeg': 'jpg',
    'image/png': 'png',
    'image/heic': 'heic',
    'image/heif': 'heif',
    'image/webp': 'webp',
    'image/gif': 'gif',
    'image/tiff': 'tiff',
    'image/avif': 'avif',
};

const generating = new Map<string, Promise<string>>();
const cachedCoverUris = new Map<string, string>();
const MAX_CACHED_PREVIEW_URIS = 2000;

function previewCacheKey(instanceId: string, entry: FotosEntry, mode: 'cover' | 'contain'): string {
    return `${instanceId}:${entry.contentHash}:${mode}`;
}

function rememberCoverUri(key: string, uri: string): string {
    if (cachedCoverUris.has(key)) {
        cachedCoverUris.delete(key);
    } else if (cachedCoverUris.size >= MAX_CACHED_PREVIEW_URIS) {
        const oldest = cachedCoverUris.keys().next().value;
        if (oldest !== undefined) cachedCoverUris.delete(oldest);
    }
    cachedCoverUris.set(key, uri);
    return uri;
}

/** Return an already-cached preview URI synchronously without reading or generating from the original. */
export function getCachedGalleryPreviewUri(
    instanceId: string,
    entry: FotosEntry,
    mode: 'cover' | 'contain',
): string | undefined {
    if (mode !== 'cover') return undefined;
    const key = previewCacheKey(instanceId, entry, mode);
    const hit = cachedCoverUris.get(key);
    if (hit) return hit;
    const thumbnail = new File(Paths.cache, `fotos-preview-${instanceId}-${entry.contentHash}-${FOTOS_THUMBNAIL_MAX_EDGE}.jpg`);
    if (thumbnail.exists) return rememberCoverUri(key, thumbnail.uri);
    return undefined;
}

/** Drop a remembered preview URI after the decoder rejects it. */
export function evictGalleryPreviewUri(instanceId: string, entry: FotosEntry, mode: 'cover' | 'contain'): void {
    cachedCoverUris.delete(previewCacheKey(instanceId, entry, mode));
}

export function clearGalleryPreviewCache(): void {
    cachedCoverUris.clear();
}

function publish(source: File, destination: File) {
    if (!destination.exists) source.moveSync(destination);
}

function discardTemporary(file: File, publishedUri: string) {
    // Expo updates a File's URI when it moves. Only delete the unpublished temporary.
    if (file.uri !== publishedUri && file.exists) file.delete();
}

/** Cache a small native rendition of a verified original when its entry has no available thumbnail. */
export async function resolveGalleryPreview(
    instanceId: string,
    entry: FotosEntry,
    mode: 'cover' | 'contain',
    readOriginal: () => Promise<{content: ArrayBuffer}>,
): Promise<string> {
    const prefix = `fotos-preview-${instanceId}-${entry.contentHash}`;
    const ext = IMAGE_PREVIEW_EXTENSIONS[entry.mime.toLowerCase()] ?? 'jpg';
    const original = new File(Paths.cache, `${prefix}.${ext}`);
    const thumbnail = new File(Paths.cache, `${prefix}-${FOTOS_THUMBNAIL_MAX_EDGE}.jpg`);
    const key = previewCacheKey(instanceId, entry, mode);
    if (mode === 'cover') {
        if (thumbnail.exists) return rememberCoverUri(key, thumbnail.uri);
        const pending = generating.get(thumbnail.uri);
        if (pending) return pending;
    }

    // Each tile tracks the variants/BLOBs it is missing. Only share generation
    // after original verification, so every waiting tile can observe its own arrivals.
    const bytes = original.exists ? undefined : (await readOriginal()).content;
    if (mode === 'contain') {
        if (bytes && !original.exists) {
            const staging = new File(Paths.cache, `${prefix}.writing`);
            try {
                staging.write(new Uint8Array(bytes));
                publish(staging, original);
            } finally {
                discardTemporary(staging, original.uri);
            }
        }
        return original.uri;
    }

    if (thumbnail.exists) return rememberCoverUri(key, thumbnail.uri);
    const pending = generating.get(thumbnail.uri);
    if (pending) return pending;
    const generate = async () => {
        const input = bytes && !original.exists
            ? new File(Paths.cache, `${prefix}-source.${ext}`)
            : original;
        try {
            if (input !== original && bytes) input.write(new Uint8Array(bytes));
            try {
                const result = await getMediaExpo().inspectLocalFile(input.uri, entry.mime, FOTOS_THUMBNAIL_MAX_EDGE);
                if (result.thumbnailUri) {
                    const generated = new File(result.thumbnailUri);
                    try {
                        publish(generated, thumbnail);
                        return rememberCoverUri(key, thumbnail.uri);
                    } finally {
                        discardTemporary(generated, thumbnail.uri);
                    }
                }
            } catch {
                // Some formats can be displayed by Image even if native thumbnail generation fails.
            }
            if (input !== original) publish(input, original);
            return original.uri;
        } finally {
            if (input !== original) discardTemporary(input, original.uri);
        }
    };
    const task = generate().finally(() => generating.delete(thumbnail.uri));
    generating.set(thumbnail.uri, task);
    return task;
}
