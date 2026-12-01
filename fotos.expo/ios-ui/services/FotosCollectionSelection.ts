import type { FotosCollection, FotosEntry } from '@refinio/fotos.core';
import type { FotosGalleryLibrary } from './FotosMobileGallery';
import type { FotosNativeAlbumSummary } from './FotosMediaLibrarySync';

/** Estimated TV storage per shared photo: a 1920px JPEG preview at quality 0.85. */
export const ESTIMATED_TV_PREVIEW_BYTES = 350 * 1024;
/** Estimated TV storage per shared photo thumbnail (512px, always synced for browsing). */
export const ESTIMATED_THUMBNAIL_BYTES = 45 * 1024;
/** Default Fire TV media budget; selections above this keep favorites pinned and browse the rest via thumbnails. */
export const FIRE_TV_MEDIA_BUDGET_BYTES = 512 * 1024 * 1024;

export function estimateCollectionTvBytes(photoCount: number): number {
  if (!Number.isFinite(photoCount) || photoCount <= 0) return 0;
  return Math.floor(photoCount) * ESTIMATED_TV_PREVIEW_BYTES;
}

export function selectedEstimatedBytes(
  collections: readonly FotosCollection[],
  selectedIds: ReadonlySet<string>,
  nativeAlbums?: ReadonlyMap<string, Pick<FotosNativeAlbumSummary, 'assetCount'>>,
): number {
  return countSelectedCollectionPhotos(collections, selectedIds, nativeAlbums) * ESTIMATED_TV_PREVIEW_BYTES;
}

export function formatEstimatedBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kilobytes = bytes / 1024;
  if (kilobytes < 1024) return `~${Math.round(kilobytes)} KB`;
  const megabytes = kilobytes / 1024;
  if (megabytes < 1024) {
    const rounded = megabytes >= 100 ? Math.round(megabytes) : Math.round(megabytes * 10) / 10;
    return `~${rounded} MB`;
  }
  const gigabytes = megabytes / 1024;
  const rounded = gigabytes >= 100 ? Math.round(gigabytes) : Math.round(gigabytes * 10) / 10;
  return `~${rounded} GB`;
}

export interface SelectableFotosCollectionItem {
  id: string;
  name: string;
  photoCount: number;
  availableCount: number;
  canShare: boolean;
  needsSync: boolean;
  alreadyShared: boolean;
  coverEntry?: FotosEntry;
  coverAssetId?: string;
}

export interface CollectionShareDiff {
  toShare: string[];
  toRevoke: string[];
  unchangedCount: number;
}

export function buildSelectableFotosCollections(
  library: FotosGalleryLibrary,
  alreadySharedIds: ReadonlySet<string>,
  nativeAlbums?: ReadonlyMap<string, Pick<FotosNativeAlbumSummary, 'assetCount' | 'coverAssetId'>>,
  options?: { assumeIndexedCollectionsComplete?: boolean },
): SelectableFotosCollectionItem[] {
  const ownedByHash = new Map<string, FotosEntry>();
  for (const entry of library.owned) {
    ownedByHash.set(entry.contentHash, entry);
  }
  const assetByHash = new Map<string, string>();
  for (const [assetId, contentHash] of library.localHashes.entries()) {
    if (!assetByHash.has(contentHash)) {
      assetByHash.set(contentHash, assetId);
    }
  }
  const assumeIndexed = options?.assumeIndexedCollectionsComplete === true;

  return library.collections
    .map(collection => {
      let availableCount = 0;
      let coverEntry: FotosEntry | undefined;
      let coverAssetId: string | undefined;
      for (const hash of collection.photoHashes) {
        const entry = ownedByHash.get(hash);
        if (entry) {
          availableCount += 1;
          if (!coverEntry) {
            coverEntry = entry;
            coverAssetId = assetByHash.get(hash);
          }
        } else if (!coverAssetId) {
          coverAssetId = assetByHash.get(hash);
        }
      }
      const nativeSummary = nativeAlbums?.get(collection.id);
      const nativeCount = nativeSummary?.assetCount ?? 0;
      const indexedCount = collection.photoHashes.size;
      if (assumeIndexed && indexedCount > 0) {
        availableCount = indexedCount;
      }
      const photoCount = Math.max(indexedCount, nativeCount);
      const canShare = (indexedCount > 0 && availableCount === indexedCount) || nativeCount > 0;
      const needsSync = nativeCount > availableCount;
      if (!coverAssetId && nativeSummary?.coverAssetId) {
        coverAssetId = nativeSummary.coverAssetId;
      }
      return {
        id: collection.id,
        name: collection.name,
        photoCount,
        availableCount,
        canShare,
        needsSync,
        alreadyShared: alreadySharedIds.has(collection.id),
        ...(coverEntry ? { coverEntry } : {}),
        ...(coverAssetId ? { coverAssetId } : {}),
      };
    })
    .sort((left, right) => {
      if (left.alreadyShared !== right.alreadyShared) return left.alreadyShared ? -1 : 1;
      if (left.canShare !== right.canShare) return left.canShare ? -1 : 1;
      if (right.photoCount !== left.photoCount) return right.photoCount - left.photoCount;
      return left.name.localeCompare(right.name);
    });
}

export function computeCollectionShareDiff(
  initialSharedIds: ReadonlySet<string>,
  selectedIds: ReadonlySet<string>,
  validCollectionIds: ReadonlySet<string>,
): CollectionShareDiff {
  const toShare: string[] = [];
  const toRevoke: string[] = [];
  let unchangedCount = 0;

  for (const id of selectedIds) {
    if (!validCollectionIds.has(id)) continue;
    if (initialSharedIds.has(id)) {
      unchangedCount += 1;
    } else {
      toShare.push(id);
    }
  }

  for (const id of initialSharedIds) {
    if (!selectedIds.has(id)) {
      toRevoke.push(id);
    }
  }

  return { toShare, toRevoke, unchangedCount };
}

export function countSelectedCollectionPhotos(
  collections: readonly FotosCollection[],
  selectedIds: ReadonlySet<string>,
  nativeAlbums?: ReadonlyMap<string, Pick<FotosNativeAlbumSummary, 'assetCount'>>,
): number {
  const hashes = new Set<string>();
  let unindexedNativeExtras = 0;
  for (const collection of collections) {
    if (!selectedIds.has(collection.id)) continue;
    for (const hash of collection.photoHashes) {
      hashes.add(hash);
    }
    const nativeCount = nativeAlbums?.get(collection.id)?.assetCount ?? 0;
    if (nativeCount > collection.photoHashes.size) {
      unindexedNativeExtras += nativeCount - collection.photoHashes.size;
    }
  }
  return hashes.size + unindexedNativeExtras;
}
