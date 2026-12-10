/**
 * Fire TV storage budget planner (pure: no I/O, no native imports).
 *
 * The planner decides which verified blobs may live in
 * `Paths.cache/fotos.fire.media`, in priority order:
 *
 *  1. Tier `thumbnail` (pinned): 512px thumbnails for every active share.
 *  2. Tier `favorite` (pinned): 1920px `preview` blobs for favorite entries.
 *  3. Tier `collection` (fill-to-capacity): `preview` blobs for explicitly
 *     shared collections (`scopeKind === 'collection'`).
 *  4. Tier `lru` (overflow): any other HD blob, evicted least-recently-used.
 *
 * Dynamic budget formula
 * ----------------------
 * Floors and caps are dynamic: they derive from device resources instead of
 * fixed 512 MB constants, so a 4 GB stick stays flash-safe while a larger box
 * with more headroom caches more HD previews.
 *
 * - reserveBytes = max(baseReserve, 10% of totalDiskBytes when known)
 *   (`baseReserve` defaults to 512 MiB). Fire OS needs headroom for itself;
 *   on roomy devices the reserve grows proportionally with total flash.
 * - maxBytes = min(2 GiB cap, max(baseMax, 25% of freeDiskBytes,
 *   10% of totalDiskBytes when known)) (`baseMax` defaults to 512 MiB).
 *   The usable cap scales up with resources but never exceeds 2 GiB, keeping
 *   the app cache bounded even on large drives.
 * - effectiveBudget = clamp(freeDiskBytes - reserveBytes, 64 MiB, maxBytes).
 *   The 64 MiB floor keeps thumbnail browsing alive when flash is nearly
 *   full; the dynamic max keeps large shares from crowding out the OS.
 *
 * When `totalDiskBytes` is unknown (platform does not report it), both rules
 * degrade to their fixed bases: reserve 512 MiB, max at least 512 MiB.
 */

export const BYTES_PER_MIB = 1024 * 1024;
export const BYTES_PER_GIB = 1024 * 1024 * 1024;

export const FIRE_TV_MIN_BUDGET_BYTES = 64 * BYTES_PER_MIB;
export const FIRE_TV_BASE_RESERVE_BYTES = 512 * BYTES_PER_MIB;
export const FIRE_TV_BASE_MAX_BYTES = 512 * BYTES_PER_MIB;
export const FIRE_TV_MAX_BUDGET_CAP_BYTES = 2 * BYTES_PER_GIB;
export const FIRE_TV_THUMBNAIL_RESERVE_BYTES = 192 * BYTES_PER_MIB;
export const FIRE_TV_ORIGINAL_FALLBACK_MAX_BYTES = 4 * BYTES_PER_MIB;

/** Conservative estimates used when a blob size is not known yet. */
export const ESTIMATED_THUMBNAIL_BYTES = 45 * 1024;
export const ESTIMATED_PREVIEW_BYTES = 350 * 1024;

export const FIRE_TV_CACHE_INDEX_FILE = 'cache-index.json';

export interface FireTvStorageBudget {
  /** Base usable media cap before dynamic scaling (default 512 MiB). */
  maxTotalBytes: number;
  /** Base flash reserve kept free for Fire OS (default 512 MiB). */
  minFreeSystemBytes: number;
  /** Bytes of the budget set aside for Tier 1 thumbnails (default 192 MiB). */
  thumbnailReserveBytes: number;
}

export const DEFAULT_FIRE_TV_STORAGE_BUDGET: FireTvStorageBudget = {
  maxTotalBytes: FIRE_TV_BASE_MAX_BYTES,
  minFreeSystemBytes: FIRE_TV_BASE_RESERVE_BYTES,
  thumbnailReserveBytes: FIRE_TV_THUMBNAIL_RESERVE_BYTES,
};

function clampBytes(value: number, low: number, high: number): number {
  return Math.min(Math.max(value, low), high);
}

function validBytes(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

/**
 * Flash reserve kept free for Fire OS: the configured base or 10% of total
 * flash when the total is known, whichever is larger.
 */
export function computeDynamicReserveBytes(
  totalDiskBytes?: number,
  baseReserveBytes: number = FIRE_TV_BASE_RESERVE_BYTES,
): number {
  if (validBytes(totalDiskBytes) && totalDiskBytes > 0) {
    return Math.max(baseReserveBytes, Math.floor(totalDiskBytes * 0.1));
  }
  return baseReserveBytes;
}

/**
 * Dynamic usable-media cap: the largest of the configured base, 25% of free
 * flash, and 10% of total flash (when known), bounded above by the 2 GiB cap.
 */
export function computeDynamicMaxBytes(
  freeDiskBytes: number,
  totalDiskBytes?: number,
  baseMaxBytes: number = FIRE_TV_BASE_MAX_BYTES,
): number {
  const free = validBytes(freeDiskBytes) ? freeDiskBytes : 0;
  const tenthTotal = validBytes(totalDiskBytes) && totalDiskBytes > 0
    ? Math.floor(totalDiskBytes * 0.1)
    : 0;
  return Math.min(
    FIRE_TV_MAX_BUDGET_CAP_BYTES,
    Math.max(baseMaxBytes, Math.floor(free * 0.25), tenthTotal),
  );
}

/**
 * Usable media cap for this boot: free flash minus the dynamic reserve,
 * clamped to [64 MiB, dynamic max]. Unknown or invalid free space degrades
 * to the 64 MiB floor so thumbnails stay browsable.
 */
export function computeEffectiveBudget(
  freeDiskBytes: number,
  totalDiskBytes?: number,
  budget: FireTvStorageBudget = DEFAULT_FIRE_TV_STORAGE_BUDGET,
): number {
  const free = validBytes(freeDiskBytes) ? freeDiskBytes : 0;
  const reserve = computeDynamicReserveBytes(totalDiskBytes, budget.minFreeSystemBytes);
  const max = computeDynamicMaxBytes(free, totalDiskBytes, budget.maxTotalBytes);
  return clampBytes(free - reserve, FIRE_TV_MIN_BUDGET_BYTES, max);
}

export type FireTvCacheTier = 'thumbnail' | 'favorite' | 'collection' | 'lru';

export interface FireTvCacheEntry {
  hash: string;
  name: string;
  mime: string;
  bytes: number;
  tier: FireTvCacheTier;
  lastAccessedAt: number;
}

export interface FireTvBlobRef {
  hash: string;
  mime: string;
  bytes: number;
}

export interface FireTvMediaCandidate {
  entryId: string;
  contentHash: string;
  favorite: boolean;
  scopeKind: string;
  takenAt?: string;
  lastAccessedAt?: number;
  thumb?: FireTvBlobRef;
  preview?: FireTvBlobRef;
  original?: FireTvBlobRef;
}

export interface FireTvMaterializationPlan {
  budgetBytes: number;
  usedBytes: number;
  /** True when total desired bytes exceed the budget (demand over supply). */
  overBudget: boolean;
  toKeep: FireTvCacheEntry[];
  toMaterialize: FireTvCacheEntry[];
  toEvict: FireTvCacheEntry[];
}

const EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp',
  'image/gif': 'gif', 'image/heic': 'heic', 'image/avif': 'avif',
  'video/mp4': 'mp4', 'video/quicktime': 'mov', 'video/x-m4v': 'm4v',
  'video/webm': 'webm',
};

export function fireTvBlobCacheName(hash: string, mime: string): string {
  if (!/^[0-9a-f]{64}$/.test(hash)) throw new Error('Invalid Fotos media blob hash');
  return `${hash}.${EXTENSIONS[mime.toLowerCase()] ?? 'bin'}`;
}

function tierRank(tier: FireTvCacheTier): number {
  switch (tier) {
    case 'thumbnail': return 0;
    case 'favorite': return 1;
    case 'collection': return 2;
    case 'lru': return 3;
  }
}

function candidateRecency(candidate: FireTvMediaCandidate): number {
  return typeof candidate.lastAccessedAt === 'number' ? candidate.lastAccessedAt : 0;
}

function compareRecency(left: FireTvMediaCandidate, right: FireTvMediaCandidate): number {
  const touch = candidateRecency(right) - candidateRecency(left);
  if (touch !== 0) return touch;
  return (right.takenAt ?? '').localeCompare(left.takenAt ?? '')
    || left.entryId.localeCompare(right.entryId);
}

/**
 * Persisted, serializable view of the on-disk media cache. The cache owns one
 * of these; the planner only reads snapshots from it.
 */
export class FireTvCacheIndex {
  private readonly entries = new Map<string, FireTvCacheEntry>();

  constructor(initial?: FireTvCacheEntry[]) {
    for (const entry of initial ?? []) this.entries.set(entry.name, {...entry});
  }

  get size(): number {
    return this.entries.size;
  }

  get(name: string): FireTvCacheEntry | undefined {
    const entry = this.entries.get(name);
    return entry ? {...entry} : undefined;
  }

  has(name: string): boolean {
    return this.entries.has(name);
  }

  set(entry: FireTvCacheEntry): void {
    this.entries.set(entry.name, {...entry});
  }

  delete(name: string): boolean {
    return this.entries.delete(name);
  }

  names(): string[] {
    return [...this.entries.keys()];
  }

  values(): FireTvCacheEntry[] {
    return [...this.entries.values()].map(entry => ({...entry}));
  }

  usedBytes(): number {
    let total = 0;
    for (const entry of this.entries.values()) total += entry.bytes;
    return total;
  }

  touch(name: string, now: number): boolean {
    const entry = this.entries.get(name);
    if (!entry) return false;
    entry.lastAccessedAt = now;
    return true;
  }

  /** Promote every cached file derived from a blob hash; returns touches. */
  touchHash(hash: string, now: number): number {
    let touched = 0;
    for (const entry of this.entries.values()) {
      if (entry.hash === hash || entry.name.startsWith(`${hash}.`)) {
        entry.lastAccessedAt = now;
        touched++;
      }
    }
    return touched;
  }

  serialize(): string {
    return JSON.stringify(this.values());
  }

  static deserialize(json: string): FireTvCacheIndex {
    const parsed: unknown = JSON.parse(json);
    if (!Array.isArray(parsed)) throw new Error('Invalid Fire TV cache index');
    const entries: FireTvCacheEntry[] = [];
    for (const raw of parsed) {
      const value = raw as Partial<FireTvCacheEntry>;
      if (typeof value?.hash !== 'string' || typeof value?.name !== 'string'
        || typeof value?.mime !== 'string' || typeof value?.bytes !== 'number'
        || typeof value?.lastAccessedAt !== 'number') {
        throw new Error('Invalid Fire TV cache index entry');
      }
      if (value.tier !== 'thumbnail' && value.tier !== 'favorite'
        && value.tier !== 'collection' && value.tier !== 'lru') {
        throw new Error('Invalid Fire TV cache tier in cache index');
      }
      entries.push({hash: value.hash, name: value.name, mime: value.mime,
        bytes: value.bytes, tier: value.tier, lastAccessedAt: value.lastAccessedAt});
    }
    return new FireTvCacheIndex(entries);
  }
}

interface DesiredBlob {
  candidate: FireTvMediaCandidate;
  blob: FireTvBlobRef;
  tier: FireTvCacheTier;
  name: string;
}

function desiredBlobs(candidates: FireTvMediaCandidate[]): DesiredBlob[] {
  const desired: DesiredBlob[] = [];
  for (const candidate of candidates) {
    if (candidate.thumb && candidate.thumb.bytes > 0) {
      desired.push({candidate, blob: candidate.thumb, tier: 'thumbnail',
        name: fireTvBlobCacheName(candidate.thumb.hash, candidate.thumb.mime)});
    }
    const hd = candidate.preview
      ?? (candidate.original && candidate.original.bytes > 0
        && candidate.original.bytes <= FIRE_TV_ORIGINAL_FALLBACK_MAX_BYTES
        ? candidate.original : undefined);
    if (hd && hd.bytes > 0) {
      const tier: FireTvCacheTier = candidate.favorite
        ? 'favorite'
        : candidate.scopeKind === 'collection' ? 'collection' : 'lru';
      desired.push({candidate, blob: hd, tier,
        name: fireTvBlobCacheName(hd.hash, hd.mime)});
    }
  }
  return desired;
}

function asIndex(
  existing: FireTvCacheIndex | FireTvCacheEntry[] | Map<string, FireTvCacheEntry>,
): Map<string, FireTvCacheEntry> {
  if (existing instanceof FireTvCacheIndex) {
    return new Map(existing.values().map(entry => [entry.name, entry]));
  }
  if (Array.isArray(existing)) return new Map(existing.map(entry => [entry.name, entry]));
  return new Map(existing);
}

/**
 * Pure 4-tier admission: thumbnails up to the thumbnail reserve, then pinned
 * favorites (newest/touched first), then explicit-collection previews filling
 * the remaining budget, then LRU overflow. Revoked or unreferenced hashes are
 * always evicted. Eviction never drops pinned tiers to make room for lower
 * tiers: admission is greedy in priority order, so a lower tier only takes
 * bytes no higher tier claimed.
 */
export function planFireTvMaterialization(
  candidates: FireTvMediaCandidate[],
  existing: FireTvCacheIndex | FireTvCacheEntry[] | Map<string, FireTvCacheEntry>,
  budgetBytes: number,
  options?: {thumbnailReserveBytes?: number; now?: number},
): FireTvMaterializationPlan {
  const budget = Math.max(0, Math.floor(budgetBytes));
  const reserve = Math.min(
    options?.thumbnailReserveBytes ?? FIRE_TV_THUMBNAIL_RESERVE_BYTES, budget);
  const now = options?.now ?? Date.now();
  const previous = asIndex(existing);

  // Dedupe by file name; the highest-priority tier wins for shared blobs.
  const byName = new Map<string, DesiredBlob>();
  for (const blob of desiredBlobs(candidates)) {
    const kept = byName.get(blob.name);
    if (!kept || tierRank(blob.tier) < tierRank(kept.tier)) byName.set(blob.name, blob);
  }

  const take = (tier: FireTvCacheTier): DesiredBlob[] => [...byName.values()]
    .filter(blob => blob.tier === tier)
    .sort((left, right) => left.candidate.entryId.localeCompare(right.candidate.entryId)
      || left.name.localeCompare(right.name));

  const takeHd = (tier: 'favorite' | 'collection' | 'lru'): DesiredBlob[] =>
    [...byName.values()].filter(blob => blob.tier === tier)
      .sort((left, right) => compareRecency(left.candidate, right.candidate));

  const keep = new Map<string, FireTvCacheEntry>();
  let used = 0;
  const admit = (blob: DesiredBlob, cap: number): boolean => {
    if (keep.has(blob.name) || used + blob.blob.bytes > cap) return false;
    keep.set(blob.name, {hash: blob.blob.hash, name: blob.name, mime: blob.blob.mime,
      bytes: blob.blob.bytes, tier: blob.tier,
      lastAccessedAt: previous.get(blob.name)?.lastAccessedAt ?? now});
    used += blob.blob.bytes;
    return true;
  };

  // Tier 1: thumbnails up to the reserve; overflow thumbs retry at the end.
  const thumbs = take('thumbnail');
  const deferredThumbs: DesiredBlob[] = [];
  for (const blob of thumbs) {
    if (used + blob.blob.bytes <= reserve) admit(blob, reserve);
    else deferredThumbs.push(blob);
  }
  // Tier 2: pinned favorites, newest/most-recently-touched first.
  for (const blob of takeHd('favorite')) admit(blob, budget);
  // Tier 3: explicit collections fill the remaining budget.
  for (const blob of takeHd('collection')) admit(blob, budget);
  // Tier 4: overflow by recency.
  for (const blob of takeHd('lru')) admit(blob, budget);
  // Leftover thumbnails still outrank nothing cached: admit with spare room.
  for (const blob of deferredThumbs) admit(blob, budget);

  const toKeep = [...keep.values()].sort((left, right) =>
    tierRank(left.tier) - tierRank(right.tier) || left.name.localeCompare(right.name));
  const toMaterialize = toKeep.filter(entry => !previous.has(entry.name));
  const toEvict = [...previous.values()]
    .filter(entry => !keep.has(entry.name))
    .sort((left, right) => tierRank(right.tier) - tierRank(left.tier)
      || left.lastAccessedAt - right.lastAccessedAt || left.name.localeCompare(right.name));
  let desired = 0;
  for (const blob of byName.values()) desired += blob.blob.bytes;

  return {budgetBytes: budget, usedBytes: used, overBudget: desired > budget,
    toKeep, toMaterialize, toEvict};
}

export interface FireTvBudgetQuote {
  freeDiskBytes: number;
  totalDiskBytes?: number;
  budget?: Partial<FireTvStorageBudget>;
}

/**
 * Convenience entry: derive the effective budget from device resources, then
 * run the 4-tier materialization plan against it.
 */
export function planFireTvMediaBudget(
  candidates: FireTvMediaCandidate[],
  existing: FireTvCacheIndex | FireTvCacheEntry[] | Map<string, FireTvCacheEntry>,
  quote: FireTvBudgetQuote,
  options?: {now?: number},
): FireTvMaterializationPlan {
  const budget: FireTvStorageBudget = {...DEFAULT_FIRE_TV_STORAGE_BUDGET, ...quote.budget};
  const effective = computeEffectiveBudget(quote.freeDiskBytes, quote.totalDiskBytes, budget);
  return planFireTvMaterialization(candidates, existing, effective,
    {thumbnailReserveBytes: budget.thumbnailReserveBytes, now: options?.now});
}
