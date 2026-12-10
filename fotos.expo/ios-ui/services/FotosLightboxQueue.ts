import type {FotosEntry} from '@refinio/fotos.core';
import {resolveFotosGalleryAssetId, type FotosGalleryItem, type FotosGalleryLibrary} from './FotosMobileGallery';

export interface FotosLightboxItem {
    id: string;
    contentHash: string;
    assetId?: string;
    title: string;
    entry?: FotosEntry;
}

let activeQueue: FotosLightboxItem[] = [];

export function toFotosLightboxItem(photo: FotosGalleryItem): FotosLightboxItem {
    const contentHash = photo.entry?.contentHash ?? (photo.id === photo.asset?.id ? 'local' : photo.id);
    return {
        id: photo.id,
        contentHash,
        assetId: resolveFotosGalleryAssetId(photo),
        title: photo.name,
        entry: photo.entry,
    };
}

export function setFotosLightboxQueue(photos: readonly FotosGalleryItem[]): void {
    activeQueue = photos.map(toFotosLightboxItem);
}

export function getFotosLightboxQueue(): readonly FotosLightboxItem[] {
    return activeQueue;
}

export function clearFotosLightboxQueue(): void {
    activeQueue = [];
}

function hydrateItem(item: FotosLightboxItem, library: FotosGalleryLibrary): FotosLightboxItem {
    const resolvedHash = item.contentHash !== 'local'
        ? item.contentHash
        : (item.assetId ? library.localHashes.get(item.assetId) : undefined);
    const liveEntry = resolvedHash
        ? (library.owned.find(entry => entry.contentHash === resolvedHash)
            ?? library.shared.find(entry => entry.contentHash === resolvedHash))
        : undefined;
    if (!liveEntry) return item;
    return {
        ...item,
        contentHash: liveEntry.contentHash,
        title: liveEntry.originalFilename ?? item.title,
        entry: liveEntry,
    };
}

function matchesTarget(
    item: FotosLightboxItem,
    target: {contentHash: string; assetId?: string},
): boolean {
    if (target.assetId && item.assetId && item.assetId === target.assetId) {
        return true;
    }
    if (target.contentHash && target.contentHash !== 'local' && item.contentHash === target.contentHash) {
        return true;
    }
    return false;
}

/**
 * Resolve the ordered swipe list and initial index for the mobile photo lightbox.
 * Prefers the active Library sequence (preserving filter/search order), falls back
 * to owned + shared ONE entries on deep links, and always includes the target photo.
 */
export function resolveFotosLightboxSession(
    queue: readonly FotosLightboxItem[],
    target: {contentHash: string; assetId?: string; title?: string},
    library: FotosGalleryLibrary,
): {items: FotosLightboxItem[]; initialIndex: number} {
    const hydratedQueue = queue.map(item => hydrateItem(item, library));
    const queueIndex = hydratedQueue.findIndex(item => matchesTarget(item, target));
    if (queueIndex >= 0) {
        return {items: hydratedQueue, initialIndex: queueIndex};
    }

    const byHash = new Map<string, FotosLightboxItem>();
    const localAssetIds = new Map<string, string>();
    for (const [assetId, hash] of library.localHashes) {
        if (!localAssetIds.has(hash)) localAssetIds.set(hash, assetId);
    }
    for (const entry of [...library.owned, ...library.shared]) {
        if (byHash.has(entry.contentHash)) continue;
        byHash.set(entry.contentHash, {
            id: entry.contentHash,
            contentHash: entry.contentHash,
            title: entry.originalFilename ?? 'Photo',
            entry,
            assetId: entry.contentHash === target.contentHash
                ? (target.assetId ?? localAssetIds.get(entry.contentHash))
                : localAssetIds.get(entry.contentHash),
        });
    }
    const fallbackList = [...byHash.values()];
    const fallbackIndex = fallbackList.findIndex(item => matchesTarget(item, target));
    if (fallbackIndex >= 0) {
        return {items: fallbackList, initialIndex: fallbackIndex};
    }

    const single = hydrateItem({
        id: target.assetId ?? target.contentHash,
        contentHash: target.contentHash,
        assetId: target.assetId,
        title: target.title ?? 'Photo',
    }, library);
    return {items: [single], initialIndex: 0};
}

export function clampLightboxIndex(index: number, length: number): number {
    if (length <= 0) return 0;
    return Math.max(0, Math.min(length - 1, index));
}
