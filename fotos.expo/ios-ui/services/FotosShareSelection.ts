import type {FotosEntry} from '@refinio/fotos.core';
import type {FotosSharedFileImportBatchSummary} from './FotosMediaLibrarySync';
import type {FotosGalleryLibrary} from './FotosMobileGallery';

export interface FotosSharedSelectionItem {
    contentHash: string;
    name: string;
    mimeType: string;
    isVideo: boolean;
    matchedExisting: boolean;
    entry?: FotosEntry;
    assetId?: string;
}

export interface FotosSharedSelectionSummary {
    totalCount: number;
    selectedCount: number;
    matchedExistingCount: number;
    newlyImportedCount: number;
    videoCount: number;
    photoCount: number;
}

export function buildSharedSelectionItems(
    batch: FotosSharedFileImportBatchSummary | null | undefined,
    library: Pick<FotosGalleryLibrary, 'owned' | 'localHashes'>,
): FotosSharedSelectionItem[] {
    if (!batch?.syncedEntries.length) {
        return [];
    }

    const ownedByHash = new Map<string, FotosEntry>();
    for (const entry of library.owned) {
        if (!ownedByHash.has(entry.contentHash)) {
            ownedByHash.set(entry.contentHash, entry);
        }
    }

    const assetIdByHash = new Map<string, string>();
    for (const [assetId, contentHash] of library.localHashes.entries()) {
        if (!assetIdByHash.has(contentHash)) {
            assetIdByHash.set(contentHash, assetId);
        }
    }

    const seen = new Set<string>();
    const items: FotosSharedSelectionItem[] = [];

    for (const synced of batch.syncedEntries) {
        if (seen.has(synced.contentHash)) {
            continue;
        }
        seen.add(synced.contentHash);

        const entry = ownedByHash.get(synced.contentHash);
        const mimeType = entry?.mime ?? synced.mimeType ?? 'image/jpeg';
        const name = entry?.originalFilename ?? synced.originalName ?? 'Shared media';
        const assetId = assetIdByHash.get(synced.contentHash);

        items.push({
            contentHash: synced.contentHash,
            name,
            mimeType,
            isVideo: mimeType.toLowerCase().startsWith('video/'),
            matchedExisting: Boolean(synced.matchedExisting),
            ...(entry ? {entry} : {}),
            ...(assetId ? {assetId} : {}),
        });
    }

    return items;
}

export function summarizeSharedSelection(
    items: readonly FotosSharedSelectionItem[],
    selectedHashes: ReadonlySet<string>,
): FotosSharedSelectionSummary {
    let selectedCount = 0;
    let matchedExistingCount = 0;
    let newlyImportedCount = 0;
    let videoCount = 0;
    let photoCount = 0;

    for (const item of items) {
        if (selectedHashes.has(item.contentHash)) {
            selectedCount += 1;
        }
        if (item.matchedExisting) {
            matchedExistingCount += 1;
        } else {
            newlyImportedCount += 1;
        }
        if (item.isVideo) {
            videoCount += 1;
        } else {
            photoCount += 1;
        }
    }

    return {
        totalCount: items.length,
        selectedCount,
        matchedExistingCount,
        newlyImportedCount,
        videoCount,
        photoCount,
    };
}

export function formatSharedSelectionSubtitle(summary: FotosSharedSelectionSummary): string {
    const parts: string[] = [];
    parts.push(`${summary.selectedCount} of ${summary.totalCount} selected`);
    if (summary.matchedExistingCount > 0 && summary.newlyImportedCount > 0) {
        parts.push(`${summary.matchedExistingCount} matched in library, ${summary.newlyImportedCount} imported`);
    } else if (summary.matchedExistingCount > 0) {
        parts.push('matched in library');
    } else if (summary.newlyImportedCount > 0) {
        parts.push('imported to library');
    }
    return parts.join(' · ');
}
