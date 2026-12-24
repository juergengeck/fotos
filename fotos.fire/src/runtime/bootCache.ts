import type {FireCollection, FirePhoto, FireTvCacheStatus, FireTvPeerStatus, FireTvPeerSyncOverview} from '../ui/types';

export const FIRE_TV_BOOT_SNAPSHOT_FILE = 'boot-snapshot.json';
export const FIRE_TV_SIGNATURE_CACHE_FILE = 'signature-proofs.json';
export const FIRE_TV_SCHEMA_STAMP_FILE = 'schema-stamp.json';

const BOOT_SNAPSHOT_VERSION = 1;
const SIGNATURE_CACHE_VERSION = 1;
const SCHEMA_STAMP_VERSION = 1;
const MAX_PERSISTED_SIGNATURES = 512;

export interface BootCacheStorage {
  readText(name: string): Promise<string | undefined> | string | undefined;
  writeText(name: string, content: string): Promise<void> | void;
  deleteFile(name: string): Promise<void> | void;
  fileExistsUri?(uri: string): boolean;
}

export interface FireTvBootSnapshot {
  version: typeof BOOT_SNAPSHOT_VERSION;
  savedAt: number;
  photos: FirePhoto[];
  collections: FireCollection[];
  peers: FireTvPeerStatus[];
  peerSync: FireTvPeerSyncOverview[];
  cacheStats?: FireTvCacheStatus;
}

export interface PersistedSignatureProof {
  issuer: string;
  data: string;
  verifiedAt: number;
}

interface PersistedSignatureCacheFile {
  version: typeof SIGNATURE_CACHE_VERSION;
  entries: Record<string, PersistedSignatureProof>;
}

interface PersistedSchemaStampFile {
  version: typeof SCHEMA_STAMP_VERSION;
  instanceHash: string;
  schemaDigest: string;
}

/**
 * Load the last verified Fire TV gallery snapshot so cached photos & galleries
 * can paint immediately on cold launch while ONE boots and re-verifies in the
 * background. Only retains photos whose cached media/thumb files still exist on
 * disk and marks peers disconnected until live networking connects.
 */
export async function loadFireTvBootSnapshot(
  storage: BootCacheStorage,
): Promise<FireTvBootSnapshot | null> {
  try {
    const raw = await storage.readText(FIRE_TV_BOOT_SNAPSHOT_FILE);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<FireTvBootSnapshot>;
    if (parsed?.version !== BOOT_SNAPSHOT_VERSION || !Array.isArray(parsed.photos)) {
      return null;
    }
    const exists = storage.fileExistsUri ?? (() => true);
    const photos: FirePhoto[] = [];
    for (const rawPhoto of parsed.photos) {
      if (!rawPhoto || typeof rawPhoto.id !== 'string' || typeof rawPhoto.name !== 'string') continue;
      // Never hydrate USB photos from a previous boot; USB discovery re-scans live.
      if (rawPhoto.source === 'usb') continue;
      const thumbnailUri = rawPhoto.thumbnailUri && exists(rawPhoto.thumbnailUri) ? rawPhoto.thumbnailUri : undefined;
      const mediaUri = rawPhoto.mediaUri && exists(rawPhoto.mediaUri) ? rawPhoto.mediaUri : undefined;
      if (!thumbnailUri && !mediaUri) continue;
      const {streamUrl: _u, streamLeaseId: _l, streamFailed: _f, ...rest} = rawPhoto;
      photos.push({
        ...rest,
        thumbnailUri,
        mediaUri,
      });
    }
    if (photos.length === 0) return null;

    const validIds = new Set<string>();
    for (const p of photos) {
      if (p.collectionId) validIds.add(p.collectionId);
      for (const cid of p.collectionIds ?? []) validIds.add(cid);
    }

    const collections: FireCollection[] = (Array.isArray(parsed.collections) ? parsed.collections : [])
      .filter(col => col && typeof col.id === 'string' && col.source === 'shared' && validIds.has(col.id))
      .map(col => ({
        ...col,
        coverUri: col.coverUri && exists(col.coverUri) ? col.coverUri : undefined,
      }));

    const peers: FireTvPeerStatus[] = (Array.isArray(parsed.peers) ? parsed.peers : [])
      .filter(peer => peer && typeof peer.id === 'string' && typeof peer.name === 'string')
      .map(peer => ({...peer, connected: false}));

    const peerSync: FireTvPeerSyncOverview[] = (Array.isArray(parsed.peerSync) ? parsed.peerSync : [])
      .filter(entry => entry && typeof entry.peerId === 'string')
      .map(entry => ({...entry, connected: false}));

    return {
      version: BOOT_SNAPSHOT_VERSION,
      savedAt: typeof parsed.savedAt === 'number' ? parsed.savedAt : Date.now(),
      photos,
      collections,
      peers,
      peerSync,
      ...(parsed.cacheStats ? {cacheStats: parsed.cacheStats} : {}),
    };
  } catch {
    return null;
  }
}

export async function saveFireTvBootSnapshot(
  storage: BootCacheStorage,
  snapshot: Omit<FireTvBootSnapshot, 'version' | 'savedAt'>,
  now: number = Date.now(),
): Promise<void> {
  try {
    const sharedPhotos = snapshot.photos
      .filter(photo => photo.source !== 'usb')
      .map(({streamUrl: _u, streamLeaseId: _l, streamFailed: _f, ...rest}) => rest);
    if (sharedPhotos.length === 0) {
      await storage.deleteFile(FIRE_TV_BOOT_SNAPSHOT_FILE);
      return;
    }
    const payload: FireTvBootSnapshot = {
      version: BOOT_SNAPSHOT_VERSION,
      savedAt: Math.floor(now),
      photos: sharedPhotos,
      collections: snapshot.collections.filter(col => col.source !== 'usb'),
      peers: snapshot.peers,
      peerSync: snapshot.peerSync,
      ...(snapshot.cacheStats ? {cacheStats: snapshot.cacheStats} : {}),
    };
    await storage.writeText(FIRE_TV_BOOT_SNAPSHOT_FILE, JSON.stringify(payload));
  } catch {
    // Boot cache persistence is best-effort and must never fail projection.
  }
}

export async function clearFireTvBootSnapshot(storage: BootCacheStorage): Promise<void> {
  try {
    await storage.deleteFile(FIRE_TV_BOOT_SNAPSHOT_FILE);
  } catch {
    // Best effort.
  }
}

/**
 * Persisted verified-signature proof cache for immutable ONE `Signature` objects.
 * Keyed by `signatureHash`, verified against exact `(issuer, data)` binding, and
 * wiped immediately whenever any trust/key object changes.
 */
export class PersistedSignatureProofCache {
  private readonly entries = new Map<string, PersistedSignatureProof>();
  private dirty = false;

  async load(storage: BootCacheStorage): Promise<void> {
    try {
      const raw = await storage.readText(FIRE_TV_SIGNATURE_CACHE_FILE);
      if (!raw) return;
      const parsed = JSON.parse(raw) as Partial<PersistedSignatureCacheFile>;
      if (parsed?.version !== SIGNATURE_CACHE_VERSION || !parsed.entries || typeof parsed.entries !== 'object') {
        return;
      }
      this.entries.clear();
      for (const [hash, proof] of Object.entries(parsed.entries)) {
        if (
          proof
          && typeof proof.issuer === 'string'
          && typeof proof.data === 'string'
          && typeof proof.verifiedAt === 'number'
        ) {
          this.entries.set(hash, proof);
        }
      }
    } catch {
      this.entries.clear();
    }
  }

  hasVerified(signatureHash: string, issuer: string, data: string): boolean {
    const proof = this.entries.get(signatureHash);
    return Boolean(proof && proof.issuer === issuer && proof.data === data);
  }

  recordVerified(signatureHash: string, issuer: string, data: string, now: number = Date.now()): void {
    if (!signatureHash || !issuer || !data) return;
    if (this.entries.size >= MAX_PERSISTED_SIGNATURES && !this.entries.has(signatureHash)) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey !== undefined) this.entries.delete(oldestKey);
    }
    this.entries.set(signatureHash, {issuer, data, verifiedAt: Math.floor(now)});
    this.dirty = true;
  }

  async flush(storage: BootCacheStorage): Promise<void> {
    if (!this.dirty) return;
    this.dirty = false;
    try {
      const payload: PersistedSignatureCacheFile = {
        version: SIGNATURE_CACHE_VERSION,
        entries: Object.fromEntries(this.entries.entries()),
      };
      await storage.writeText(FIRE_TV_SIGNATURE_CACHE_FILE, JSON.stringify(payload));
    } catch {
      // Best effort.
    }
  }

  async clear(storage: BootCacheStorage): Promise<void> {
    this.entries.clear();
    this.dirty = false;
    try {
      await storage.deleteFile(FIRE_TV_SIGNATURE_CACHE_FILE);
    } catch {
      // Best effort.
    }
  }
}

/** Fast deterministic FNV-1a 64-bit hex digest of the static schema definition. */
export function computeSchemaDefinitionDigest(schema: {
  recipes: readonly unknown[];
  reverseMaps: ReadonlyMap<string, ReadonlySet<string>>;
  reverseMapsForIdObjects: ReadonlyMap<string, ReadonlySet<string>>;
}): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  let len = 0;

  const feedString = (value: string): void => {
    for (let i = 0; i < value.length; i += 1) {
      const ch = value.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 0x01000193) >>> 0;
      h2 = Math.imul(h2 ^ (ch + (len & 255)), 0x85ebca6b) >>> 0;
      len += 1;
    }
    // Delimiter between tokens so ["ab","c"] != ["a","bc"].
    h1 = Math.imul(h1 ^ 0x1f, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (0x1f + (len & 255)), 0x85ebca6b) >>> 0;
    len += 1;
  };

  const feedValue = (value: unknown): void => {
    if (value === null) { feedString('null'); return; }
    if (value === undefined) { feedString('undef'); return; }
    const kind = typeof value;
    if (kind === 'string') { feedString(`s:${value}`); return; }
    if (kind === 'number' || kind === 'boolean') { feedString(`${kind[0]}:${String(value)}`); return; }
    if (value instanceof Set) {
      feedString('Set[');
      for (const item of [...value].map(String).sort()) feedString(item);
      feedString(']');
      return;
    }
    if (Array.isArray(value)) {
      feedString('[');
      for (let i = 0; i < value.length; i += 1) feedValue(value[i]);
      feedString(']');
      return;
    }
    if (kind === 'object') {
      feedString('{');
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        if (v === undefined) continue;
        feedString(k);
        feedValue(v);
      }
      feedString('}');
    }
  };

  const feedMap = (tag: string, map: ReadonlyMap<string, ReadonlySet<string>>): void => {
    feedString(tag);
    for (const [k, set] of [...map.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
      feedString(k);
      for (const prop of [...set].sort()) feedString(prop);
    }
  };

  feedString('recipes');
  for (let i = 0; i < schema.recipes.length; i += 1) {
    feedValue(schema.recipes[i]);
  }
  feedMap('reverseMaps', schema.reverseMaps);
  feedMap('reverseMapsForIdObjects', schema.reverseMapsForIdObjects);

  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}:${len}`;
}

export async function isSchemaStampCurrent(
  storage: BootCacheStorage,
  instanceHash: string,
  schemaDigest: string,
): Promise<boolean> {
  if (!instanceHash || !schemaDigest) return false;
  try {
    const raw = await storage.readText(FIRE_TV_SCHEMA_STAMP_FILE);
    if (!raw) return false;
    const parsed = JSON.parse(raw) as Partial<PersistedSchemaStampFile>;
    return parsed?.version === SCHEMA_STAMP_VERSION
      && parsed.instanceHash === instanceHash
      && parsed.schemaDigest === schemaDigest;
  } catch {
    return false;
  }
}

export async function saveSchemaStamp(
  storage: BootCacheStorage,
  instanceHash: string,
  schemaDigest: string,
): Promise<void> {
  try {
    const payload: PersistedSchemaStampFile = {
      version: SCHEMA_STAMP_VERSION,
      instanceHash,
      schemaDigest,
    };
    await storage.writeText(FIRE_TV_SCHEMA_STAMP_FILE, JSON.stringify(payload));
  } catch {
    // Best effort.
  }
}
