import type {FotosEntry, FotosMediaVariant} from '@refinio/fotos.core';
import type {ReceivedFotosShareScope} from '@refinio/fotos.core/received-shares';
import type {FireCollection, FirePhoto, FireTvPeerSyncOverview} from '../ui/types';
import {
  ESTIMATED_PREVIEW_BYTES,
  ESTIMATED_THUMBNAIL_BYTES,
  FIRE_TV_CACHE_INDEX_FILE,
  FireTvCacheIndex,
  fireTvBlobCacheName,
  planFireTvMaterialization,
  type FireTvCacheEntry,
  type FireTvCacheTier,
  type FireTvMediaCandidate,
} from './budget';

export function isMissingObject(error: unknown): boolean {
  const value = error as {name?: string; code?: string} | null;
  return value?.name === 'FileNotFoundError' || value?.code === 'SB-READ2';
}

export function blobCacheName(hash: string, mime: string): string {
  return fireTvBlobCacheName(hash, mime);
}

export interface BlobCacheStorage {
  exists(name: string): boolean;
  write(name: string, bytes: Uint8Array): void;
  uri(name: string): string;
  delete?(name: string): void;
  list?(): string[];
  size?(name: string): number | undefined;
  read?(name: string): Uint8Array | undefined | Promise<Uint8Array | undefined>;
  freeSpaceBytes?(): number | Promise<number>;
  totalDiskBytes?(): number | undefined | Promise<number | undefined>;
}

export interface BlobMediaCacheStats {
  files: number;
  bytes: number;
  budgetBytes: number;
}

/** Byte-budgeted priority LRU cache. Only successful materializations persist. */
export class BlobMediaCache {
  private readonly index = new FireTvCacheIndex();
  private restored = false;
  private budgetBytes: number;
  private readonly now: () => number;

  constructor(
    private readonly storage: BlobCacheStorage,
    private readonly readBlob: (hash: string) => Promise<ArrayBuffer>,
    options?: {budgetBytes?: number; now?: () => number},
  ) {
    this.budgetBytes = options?.budgetBytes ?? 512 * 1024 * 1024;
    this.now = options?.now ?? Date.now;
  }

  getBudgetBytes(): number {
    return this.budgetBytes;
  }

  setBudgetBytes(budgetBytes: number): void {
    this.budgetBytes = Math.max(0, Math.floor(budgetBytes));
  }

  snapshotIndex(): FireTvCacheEntry[] {
    return this.index.values();
  }

  getStats(): BlobMediaCacheStats {
    return {files: this.index.size, bytes: this.index.usedBytes(), budgetBytes: this.budgetBytes};
  }

  async freeSpaceBytes(): Promise<number> {
    const value = await this.storage.freeSpaceBytes?.();
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
  }

  async totalDiskBytes(): Promise<number | undefined> {
    const value = await this.storage.totalDiskBytes?.();
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
  }

  /**
   * Load the persisted index and reconcile it against the directory: drop
   * entries whose files are gone and delete orphan files. Idempotent.
   */
  async restore(): Promise<void> {
    if (this.restored) return;
    this.restored = true;
    let changed = false;
    const raw = await this.storage.read?.(FIRE_TV_CACHE_INDEX_FILE);
    if (raw && raw.length > 0) {
      try {
        const loaded = FireTvCacheIndex.deserialize(new TextDecoder().decode(raw));
        for (const entry of loaded.values()) this.index.set(entry);
      } catch {
        // A corrupt index never blocks startup; the directory is the truth.
        changed = true;
      }
    }
    let listed: string[] | undefined;
    try {
      listed = this.storage.list?.();
    } catch {
      listed = undefined;
    }
    if (listed) {
      const onDisk = new Set(listed);
      for (const entry of this.index.values()) {
        if (!onDisk.has(entry.name) && !this.storage.exists(entry.name)) {
          this.index.delete(entry.name);
          changed = true;
        }
      }
      const known = new Set(this.index.names());
      known.add(FIRE_TV_CACHE_INDEX_FILE);
      for (const name of onDisk) {
        if (known.has(name) || !/^[0-9a-f]{64}\.[a-z0-9]+$/i.test(name)) continue;
        try {
          this.storage.delete?.(name);
        } catch {
          // Best effort: an undeletable orphan is retried on the next boot.
        }
      }
    } else {
      for (const entry of this.index.values()) {
        if (!this.storage.exists(entry.name)) {
          this.index.delete(entry.name);
          changed = true;
        }
      }
    }
    if (this.refreshSizes()) changed = true;
    if (changed || (!raw && this.index.size > 0)) {
      this.persistIndex();
    }
  }

  async resolve(
    hash: string,
    mime: string,
    tier: FireTvCacheTier = 'lru',
  ): Promise<string | undefined> {
    const name = blobCacheName(hash, mime);
    if (this.restored && this.index.has(name)) {
      return this.storage.uri(name);
    }
    if (!this.storage.exists(name)) {
      let bytes: ArrayBuffer;
      try {
        bytes = await this.readBlob(hash);
      } catch (error) {
        if (isMissingObject(error)) return undefined;
        throw error;
      }
      this.storage.write(name, new Uint8Array(bytes));
      this.noteResolved(name, tier, bytes.byteLength, hash, mime);
    } else if (!this.index.has(name)) {
      this.noteResolved(name, tier, this.storage.size?.(name) ?? 0, hash, mime);
    }
    return this.storage.uri(name);
  }

  /** Record a blob materialized through another path (e.g. the planner). */
  noteResolved(
    name: string,
    tier: FireTvCacheTier,
    bytes: number,
    hash?: string,
    mime?: string,
    options?: {preserveAccessTime?: boolean; deferPersist?: boolean},
  ): void {
    const known = this.index.get(name);
    const resolvedBytes = known && known.bytes > 0
      ? known.bytes
      : Math.max(0, Math.floor(bytes));
    const lastAccessedAt = options?.preserveAccessTime && known
      ? known.lastAccessedAt
      : this.now();
    this.index.set({hash: hash ?? known?.hash ?? name.split('.')[0], name,
      mime: mime ?? known?.mime ?? 'image/jpeg', bytes: resolvedBytes,
      tier, lastAccessedAt});
    if (!options?.deferPersist) this.persistIndex();
  }

  flushIndex(): void {
    this.persistIndex();
  }

  touchHash(hash: string): number {
    const touched = this.index.touchHash(hash, this.now());
    if (touched > 0) this.persistIndex();
    return touched;
  }

  deleteName(name: string): boolean {
    if (name === FIRE_TV_CACHE_INDEX_FILE) return false;
    try {
      this.storage.delete?.(name);
    } catch {
      return false;
    }
    const removed = this.index.delete(name);
    if (removed) this.persistIndex();
    return removed;
  }

  /**
   * Delete every cached file outside the authorized set (plus stale index
   * entries); returns the deleted names. Without directory listing only the
   * indexed entries outside the set are removed.
   */
  reconcileAuthorized(authorized: Set<string>): string[] {
    const deleted: string[] = [];
    let listed: string[] | undefined;
    try {
      listed = this.storage.list?.();
    } catch {
      listed = undefined;
    }
    const names = new Set<string>(listed ?? this.index.names());
    for (const entry of this.index.values()) names.add(entry.name);
    for (const name of names) {
      if (name === FIRE_TV_CACHE_INDEX_FILE || authorized.has(name)) continue;
      if (this.deleteName(name)) deleted.push(name);
      else if (listed && !this.index.has(name)) {
        try {
          this.storage.delete?.(name);
          deleted.push(name);
        } catch {
          // Best effort; retried on the next authorization arrival.
        }
      }
    }
    return deleted;
  }

  private refreshSizes(): boolean {
    let changed = false;
    for (const entry of this.index.values()) {
      // Content-addressed blobs are immutable; only stat entries with unknown size.
      if (entry.bytes > 0) continue;
      let size: number | undefined;
      try {
        size = this.storage.size?.(entry.name);
      } catch {
        size = undefined;
      }
      if (typeof size === 'number' && size >= 0 && size !== entry.bytes) {
        this.index.set({...entry, bytes: Math.floor(size)});
        changed = true;
      }
    }
    return changed;
  }

  private persistIndex(): void {
    try {
      this.storage.write(FIRE_TV_CACHE_INDEX_FILE,
        new TextEncoder().encode(this.index.serialize()));
    } catch {
      // Best effort: the in-memory index stays authoritative this boot.
    }
  }
}

function isShowableEntryMime(mime: string): boolean {
  return mime.startsWith('image/') || mime.startsWith('video/');
}

function isShowableVariantMime(mime: string): boolean {
  return mime.startsWith('image/') || mime.startsWith('video/');
}

export interface PhotoProjectionDependencies {
  entryId(entry: FotosEntry): Promise<string>;
  getVariant(hash: string): Promise<FotosMediaVariant>;
  mediaUri(hash: string, mime: string): Promise<string | undefined>;
}

export interface PhotoProjectionBudget {
  cache: BlobMediaCache;
  budgetBytes: number;
  now?: number;
  onResolvedBlob?: (entryId: string, blobHash: string) => void;
}

function knownBytes(
  indexedByName: ReadonlyMap<string, FireTvCacheEntry>,
  name: string | undefined,
  variantBytes: number | undefined,
  fallback: number | undefined,
): number | undefined {
  if (name) {
    const known = indexedByName.get(name);
    if (known && known.bytes > 0) return known.bytes;
  }
  if (typeof variantBytes === 'number' && variantBytes > 0) return Math.floor(variantBytes);
  return fallback;
}

export interface ProjectedGalleriesResult {
  photos: FirePhoto[];
  collections: FireCollection[];
  peerSync?: FireTvPeerSyncOverview[];
}

export interface ProjectVerifiedGalleriesOptions {
  peerNames?: ReadonlyMap<string, string>;
  /** Optional demand filter: paused scopes are excluded from display & cache budget. */
  isScopeDemanded?: (issuer: string, scope: {kind: 'gallery' | 'collection' | 'person'; id: string}) => boolean;
}

const OPAQUE_SCOPE_ID_RE = /^(?:fotos-[a-z0-9-]+:|(?:[0-9a-f]{64})|(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}))/i;
const GENERIC_FOLDER_NAMES = new Set(['photo library', 'shared files', 'photos', '']);

/**
 * Derive a clean human-readable TV gallery title for a verified share scope.
 * Prefers explicit `scopeName` from the manifest, then falls back cleanly for
 * legacy shares that predate `scopeName`.
 */
export function deriveSharedGalleryTitle(
  scope: Pick<ReceivedFotosShareScope, 'scope' | 'scopeName'>,
  entries: readonly FotosEntry[],
): string {
  const explicitName = scope.scopeName?.trim();
  if (explicitName) return explicitName;
  const kind = scope.scope?.kind ?? 'gallery';
  const rawId = scope.scope?.id?.trim() ?? '';
  if (kind === 'gallery') {
    if (rawId && rawId !== 'main' && !OPAQUE_SCOPE_ID_RE.test(rawId) && rawId.length <= 80) {
      return rawId;
    }
    return 'Shared Library';
  }
  if (kind === 'person') {
    if (rawId && !OPAQUE_SCOPE_ID_RE.test(rawId) && rawId.length <= 80) {
      return rawId;
    }
    return 'Shared People';
  }
  if (rawId && !OPAQUE_SCOPE_ID_RE.test(rawId) && rawId.length <= 80) {
    return rawId;
  }
  const folders = new Set<string>();
  for (const entry of entries) {
    const folder = entry.folderPath?.trim();
    if (folder && !GENERIC_FOLDER_NAMES.has(folder.toLocaleLowerCase())) {
      folders.add(folder.split('/').pop() ?? folder);
    }
  }
  if (folders.size === 1) {
    return [...folders][0];
  }
  return 'Shared Collection';
}

export function sharedGalleryId(
  scope: Pick<ReceivedFotosShareScope, 'certificateIdHash' | 'issuer' | 'scope'>,
  fallbackIndex = 0,
): string {
  const certId = scope.certificateIdHash?.trim();
  if (certId) return `shared:${certId}`;
  const issuer = scope.issuer?.trim() || 'peer';
  const kind = scope.scope?.kind ?? 'gallery';
  const id = scope.scope?.id?.trim() || `scope-${fallbackIndex}`;
  return `shared:${issuer}:${kind}:${id}`;
}

function formatMonthYear(iso?: string): string | undefined {
  if (!iso) return undefined;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return undefined;
  return date.toLocaleDateString(undefined, {year: 'numeric', month: 'short'});
}

function disambiguateSharedGalleryNames(collections: FireCollection[]): void {
  const groups = new Map<string, FireCollection[]>();
  for (const col of collections) {
    const key = `${col.issuerId ?? ''}::${col.name.toLocaleLowerCase()}`;
    const list = groups.get(key) ?? [];
    list.push(col);
    groups.set(key, list);
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const dateLabels = group.map(col => formatMonthYear(col.dateRangeEnd ?? col.dateRangeStart));
    const uniqueDates = new Set(dateLabels.filter(Boolean));
    if (uniqueDates.size === group.length) {
      for (let i = 0; i < group.length; i += 1) {
        group[i].name = `${group[i].name} · ${dateLabels[i]}`;
      }
    } else {
      for (let i = 0; i < group.length; i += 1) {
        group[i].name = `${group[i].name} ${i + 1}`;
      }
    }
  }
}

export async function projectVerifiedGalleries(
  scopes: ReceivedFotosShareScope[],
  deps: PhotoProjectionDependencies,
  budget?: PhotoProjectionBudget,
  options?: ProjectVerifiedGalleriesOptions,
): Promise<ProjectedGalleriesResult> {
  interface ScopeMeta {
    galleryId: string;
    scope: ReceivedFotosShareScope;
    showableEntries: FotosEntry[];
    contentHashes: Set<string>;
    name: string;
  }
  const activeScopesMeta: ScopeMeta[] = [];
  const entries = new Map<string, {
    entry: FotosEntry;
    favorite: boolean;
    scopeKind: string;
    collectionIds: string[];
    primaryCollectionName?: string;
  }>();

  let scopeIndex = 0;
  for (const scope of scopes) {
    if (scope.status !== 'active' || !scope.verified) continue;
    if (options?.isScopeDemanded && !options.isScopeDemanded(scope.issuer, scope.scope)) {
      continue;
    }
    const galleryId = sharedGalleryId(scope, scopeIndex++);
    const showableEntries: FotosEntry[] = [];
    const contentHashes = new Set<string>();
    for (const entry of scope.entries) {
      if (!isShowableEntryMime(entry.mime)) continue;
      if (!contentHashes.has(entry.contentHash)) {
        contentHashes.add(entry.contentHash);
        showableEntries.push(entry);
      }
    }
    if (showableEntries.length === 0) continue;
    const name = deriveSharedGalleryTitle(scope, showableEntries);
    activeScopesMeta.push({galleryId, scope, showableEntries, contentHashes, name});

    const scopeKind = scope.scope?.kind ?? 'gallery';
    for (const entry of showableEntries) {
      const seen = entries.get(entry.contentHash);
      if (!seen) {
        entries.set(entry.contentHash, {
          entry,
          favorite: entry.favorite === true,
          scopeKind,
          collectionIds: [galleryId],
          primaryCollectionName: name,
        });
      } else {
        seen.favorite = seen.favorite || entry.favorite === true;
        if (!seen.collectionIds.includes(galleryId)) {
          seen.collectionIds.push(galleryId);
        }
        // Explicit collection shares outrank broader gallery/person scopes.
        if (seen.scopeKind !== 'collection' && scopeKind === 'collection') {
          seen.scopeKind = scopeKind;
          seen.primaryCollectionName = name;
        }
      }
    }
  }

  interface CollectedPhoto {
    id: string;
    entry: FotosEntry;
    favorite: boolean;
    scopeKind: string;
    collectionIds: string[];
    primaryCollectionName?: string;
    variants: FotosMediaVariant[];
  }
  const entryValues = [...entries.values()];
  const collected: CollectedPhoto[] = [];
  // Resolve immutable entry IDs and small FotosMediaVariant metadata in bounded
  // parallel batches (BLOB byte materialization below stays strictly 1-at-a-time).
  for (let offset = 0; offset < entryValues.length; offset += 16) {
    const chunk = entryValues.slice(offset, offset + 16);
    const batch = await Promise.all(chunk.map(async ({entry, favorite, scopeKind, collectionIds, primaryCollectionName}) => {
      const id = await deps.entryId(entry);
      const variantHashes = [...entry.variants ?? []];
      const loadedVariants = await Promise.all(variantHashes.map(async hash => {
        try {
          const variant = await deps.getVariant(String(hash));
          if (variant.$type$ === 'FotosMediaVariant' && String(variant.family) === id
            && isShowableVariantMime(variant.mime)) {
            return variant;
          }
        } catch (error) {
          if (!isMissingObject(error)) throw error;
        }
        return undefined;
      }));
      const variants = loadedVariants.filter((variant): variant is FotosMediaVariant => variant !== undefined);
      return {id, entry, favorite, scopeKind, collectionIds, primaryCollectionName, variants};
    }));
    collected.push(...batch);
  }

  const photoName = (entry: FotosEntry): string =>
    entry.sourcePath?.split(/[\\/]/).pop() || `Photo ${entry.contentHash.slice(0, 8)}`;
  const byTakenAt = (left: FirePhoto, right: FirePhoto): number =>
    (right.takenAt ?? '').localeCompare(left.takenAt ?? '') || left.id.localeCompare(right.id);

  let photos: FirePhoto[];
  if (!budget) {
    photos = [];
    // Bound native memory to one photo's encoded bytes during materialization.
    for (const {id, entry, favorite, collectionIds, primaryCollectionName, variants} of collected) {
      const thumbnailVariant = variants.find(variant => variant.role === 'thumbnail' && variant.blob);
      let thumbnailUri = entry.thumb
        ? await deps.mediaUri(String(entry.thumb), 'image/jpeg')
        : undefined;
      if (!thumbnailUri && thumbnailVariant?.blob) {
        thumbnailUri = await deps.mediaUri(String(thumbnailVariant.blob), thumbnailVariant.mime);
      }
      let mediaUri: string | undefined;
      for (const role of ['preview', 'original'] as const) {
        for (const variant of variants.filter(value => value.role === role && value.blob)) {
          mediaUri = await deps.mediaUri(String(variant.blob), variant.mime);
          if (mediaUri) break;
        }
        if (mediaUri) break;
      }
      photos.push({
        id,
        name: photoName(entry),
        thumbnailUri,
        mediaUri,
        mimeType: entry.mime,
        favorite,
        takenAt: entry.capturedAt ?? entry.exifDate,
        contentHash: entry.contentHash,
        collectionId: collectionIds[0],
        collectionIds,
        collectionName: primaryCollectionName,
        source: 'shared',
      });
    }
    photos.sort(byTakenAt);
  } else {
    // Budgeted path: plan first across every verified photo, then materialize
    // only admitted blobs so a nearly-full stick is never written past its cap.
    const now = budget.now ?? Date.now();
    const indexed = budget.cache.snapshotIndex();
    const indexedByName = new Map(indexed.map(entry => [entry.name, entry]));
    const lastTouchByHash = new Map<string, number>();
    for (const entry of indexed) {
      const current = lastTouchByHash.get(entry.hash) ?? 0;
      if (entry.lastAccessedAt > current) lastTouchByHash.set(entry.hash, entry.lastAccessedAt);
    }
    const touchedAt = (hashes: Array<string | undefined>): number | undefined => {
      let max = 0;
      for (const hash of hashes) {
        if (hash == null) continue;
        max = Math.max(max, lastTouchByHash.get(String(hash)) ?? 0);
      }
      return max > 0 ? max : undefined;
    };
    const candidates: FireTvMediaCandidate[] = collected.map(({id, entry, favorite, scopeKind, variants}) => {
      const thumbnailVariant = variants.find(variant => variant.role === 'thumbnail' && variant.blob);
      const previewVariant = variants.find(variant => variant.role === 'preview' && variant.blob);
      const originalVariant = variants.find(variant => variant.role === 'original' && variant.blob);
      const thumbHash = thumbnailVariant?.blob ?? entry.thumb;
      const candidate: FireTvMediaCandidate = {entryId: id, contentHash: entry.contentHash,
        favorite, scopeKind, takenAt: entry.capturedAt ?? entry.exifDate,
        lastAccessedAt: touchedAt([thumbHash != null ? String(thumbHash) : undefined,
          previewVariant?.blob != null ? String(previewVariant.blob) : undefined,
          originalVariant?.blob != null ? String(originalVariant.blob) : undefined])};
      if (thumbHash != null) {
        const mime = thumbnailVariant?.mime ?? 'image/jpeg';
        candidate.thumb = {hash: String(thumbHash), mime,
          bytes: knownBytes(indexedByName, blobCacheName(String(thumbHash), mime),
            thumbnailVariant?.byteSize, ESTIMATED_THUMBNAIL_BYTES) ?? ESTIMATED_THUMBNAIL_BYTES};
      }
      if (previewVariant?.blob != null) {
        candidate.preview = {hash: String(previewVariant.blob), mime: previewVariant.mime,
          bytes: knownBytes(indexedByName,
            blobCacheName(String(previewVariant.blob), previewVariant.mime),
            previewVariant.byteSize, ESTIMATED_PREVIEW_BYTES) ?? ESTIMATED_PREVIEW_BYTES};
      }
      if (originalVariant?.blob != null) {
        const size = knownBytes(indexedByName,
          blobCacheName(String(originalVariant.blob), originalVariant.mime),
          originalVariant.byteSize, undefined);
        // Unknown original size cannot prove the TV byte cap: skip, never guess.
        if (size !== undefined) {
          candidate.original = {hash: String(originalVariant.blob),
            mime: originalVariant.mime, bytes: size};
        }
      }
      return candidate;
    });
    const plan = planFireTvMaterialization(candidates, indexed, budget.budgetBytes, {now});
    const keepByName = new Map(plan.toKeep.map(entry => [entry.name, entry]));

    // Bound native memory to one photo's encoded bytes during materialization.
    photos = [];
    for (const {id, entry, favorite, collectionIds, primaryCollectionName, variants} of collected) {
      const thumbnailVariant = variants.find(variant => variant.role === 'thumbnail' && variant.blob);
      const resolveKept = async (hash: string, mime: string): Promise<string | undefined> => {
        const name = blobCacheName(hash, mime);
        const kept = keepByName.get(name);
        if (!kept) return undefined;
        const uri = await deps.mediaUri(hash, mime);
        if (!uri) return undefined;
        budget.cache.noteResolved(name, kept.tier, kept.bytes, hash, mime, {
          preserveAccessTime: true,
          deferPersist: true,
        });
        budget.onResolvedBlob?.(id, hash);
        return uri;
      };
      let thumbnailUri: string | undefined;
      if (entry.thumb != null) thumbnailUri = await resolveKept(String(entry.thumb), 'image/jpeg');
      if (!thumbnailUri && thumbnailVariant?.blob != null) {
        thumbnailUri = await resolveKept(String(thumbnailVariant.blob), thumbnailVariant.mime);
      }
      let mediaUri: string | undefined;
      for (const role of ['preview', 'original'] as const) {
        for (const variant of variants.filter(value => value.role === role && value.blob)) {
          mediaUri = await resolveKept(String(variant.blob), variant.mime);
          if (mediaUri) break;
        }
        if (mediaUri) break;
      }
      photos.push({
        id,
        name: photoName(entry),
        thumbnailUri,
        mediaUri,
        mimeType: entry.mime,
        favorite,
        takenAt: entry.capturedAt ?? entry.exifDate,
        contentHash: entry.contentHash,
        collectionId: collectionIds[0],
        collectionIds,
        collectionName: primaryCollectionName,
        source: 'shared',
      });
    }
    for (const evicted of plan.toEvict) budget.cache.deleteName(evicted.name);
    budget.cache.reconcileAuthorized(new Set(plan.toKeep.map(entry => entry.name)));
    budget.cache.flushIndex();
    photos.sort(byTakenAt);
  }

  const photoByContentHash = new Map<string, FirePhoto>();
  for (const photo of photos) {
    if (photo.contentHash) photoByContentHash.set(photo.contentHash, photo);
  }

  const collections: FireCollection[] = activeScopesMeta.map(({galleryId, scope, contentHashes, name}) => {
    const memberPhotos: FirePhoto[] = [];
    for (const contentHash of contentHashes) {
      const photo = photoByContentHash.get(contentHash);
      if (photo) memberPhotos.push(photo);
    }
    memberPhotos.sort(byTakenAt);
    const coverPhoto = memberPhotos.find(photo => Boolean(photo.thumbnailUri))
      ?? memberPhotos.find(photo => Boolean(photo.mediaUri));
    const dates = memberPhotos
      .map(photo => photo.takenAt)
      .filter((value): value is string => Boolean(value))
      .sort();
    const issuerId = scope.issuer?.trim() || undefined;
    const issuerName = issuerId ? options?.peerNames?.get(issuerId) : undefined;
    return {
      id: galleryId,
      name,
      source: 'shared' as const,
      count: memberPhotos.length,
      ...(coverPhoto ? {coverUri: coverPhoto.thumbnailUri ?? coverPhoto.mediaUri} : {}),
      scopeKind: scope.scope?.kind ?? 'gallery',
      ...(issuerId ? {issuerId} : {}),
      ...(issuerName ? {issuerName} : {}),
      ...(dates.length > 0 ? {dateRangeStart: dates[0], dateRangeEnd: dates[dates.length - 1]} : {}),
    };
  });

  collections.sort((left, right) =>
    (right.dateRangeEnd ?? '').localeCompare(left.dateRangeEnd ?? '')
    || left.name.localeCompare(right.name)
    || left.id.localeCompare(right.id),
  );
  disambiguateSharedGalleryNames(collections);

  const nameById = new Map(collections.map(col => [col.id, col.name]));
  for (const photo of photos) {
    if (photo.collectionId && nameById.has(photo.collectionId)) {
      photo.collectionName = nameById.get(photo.collectionId);
    }
  }

  return {photos, collections};
}

export async function projectVerifiedPhotos(
  scopes: ReceivedFotosShareScope[],
  deps: PhotoProjectionDependencies,
  budget?: PhotoProjectionBudget,
): Promise<FirePhoto[]> {
  const result = await projectVerifiedGalleries(scopes, deps, budget);
  return result.photos;
}

/** Map each verified active issuer to the video content hashes they share with this TV. */
export function indexProjectedVideosByPeer(
  scopes: readonly Pick<ReceivedFotosShareScope, 'issuer' | 'status' | 'verified' | 'entries'>[],
): Map<string, Set<string>> {
  const byPeer = new Map<string, Set<string>>();
  for (const scope of scopes) {
    if (scope.status !== 'active' || !scope.verified || !scope.issuer) continue;
    for (const entry of scope.entries) {
      if (!entry.mime?.startsWith('video/') || !entry.contentHash) continue;
      let hashes = byPeer.get(scope.issuer);
      if (!hashes) {
        hashes = new Set<string>();
        byPeer.set(scope.issuer, hashes);
      }
      hashes.add(entry.contentHash);
    }
  }
  return byPeer;
}
