/**
 * External USB `one/` gallery discovery, caching, and on-demand projection.
 *
 * Uses the same `<folder>/one/index.html` + `<folder>/one/thumbs/*.jpg` layout
 * as `@refinio/fotos.core/ingest`:
 * - Folders that already contain `one/index.html` load thumbnails and metadata
 *   directly without touching full-resolution media files.
 * - Raw media folders without `one/index.html` (or with newly added files)
 *   auto-generate bounded JPEG thumbnails and persist `one/index.html` on the
 *   USB drive when writable, so subsequent boots discover them instantly.
 * - Full-resolution photos and videos are never copied into internal flash:
 *   their `mediaUri` points directly to the `file://` path on the USB volume
 *   and is opened on demand only when selected in the viewer.
 */
import {
  IMAGE_EXTS,
  ONE_DIR,
  THUMBS_DIR,
  parseFolderIndex,
  renderIndexHtml,
  type FolderMetadata,
  type FsEntry,
  type ParsedPhotoEntry,
} from '@refinio/fotos.core/ingest';
import type {FireCollection, FirePhoto, FireUsbVolume} from '../ui/types';
import type {NativeDirEntry, NativeStorageVolume, NativeThumbnailResult} from './hardware';

const VIDEO_EXTS = new Set(['.mp4', '.mov', '.m4v', '.webm', '.mkv']);
const IGNORED_DIRS = new Set([
  ONE_DIR,
  'android',
  'lost.dir',
  'system volume information',
  '$recycle.bin',
  '.trashes',
  '.spotlight-v100',
  '.fseventsd',
  '__macosx',
]);

const MIME_BY_EXT: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff',
  '.avif': 'image/avif',
  '.heic': 'image/heic',
  '.heif': 'image/heif',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.m4v': 'video/x-m4v',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
};

const MAX_SCAN_DEPTH = 4;
const USB_THUMB_MAX_EDGE = 512;

export interface UsbGalleryFs {
  listStorageVolumes(): Promise<NativeStorageVolume[]>;
  listDirectory(dirPath: string): Promise<NativeDirEntry[]>;
  readTextFile(filePath: string): Promise<string | null>;
  writeTextFile(filePath: string, content: string): Promise<boolean>;
  generateThumbnail(sourcePath: string, targetPath: string, maxEdge: number): Promise<NativeThumbnailResult>;
}

export interface UsbDiscoveryResult {
  volumes: FireUsbVolume[];
  collections: FireCollection[];
  photos: FirePhoto[];
}

function joinPath(base: string, ...parts: string[]): string {
  let out = base.replace(/\/+$/, '');
  for (const part of parts) {
    const clean = part.replace(/^\/+/, '').replace(/\/+$/, '');
    if (!clean) continue;
    out = out ? `${out}/${clean}` : clean;
  }
  return out;
}

function toFileUri(absPath: string): string {
  if (absPath.startsWith('file://')) return absPath;
  const encoded = absPath
    .split('/')
    .map(segment => encodeURIComponent(segment))
    .join('/');
  return `file://${encoded.startsWith('/') ? encoded : `/${encoded}`}`;
}

function extOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot >= 0 ? name.slice(dot).toLowerCase() : '';
}

function mimeForFile(name: string): string | undefined {
  const ext = extOf(name);
  if (!IMAGE_EXTS.has(ext) && !VIDEO_EXTS.has(ext)) return undefined;
  return MIME_BY_EXT[ext];
}

function isIgnoredDir(name: string): boolean {
  if (!name || name.startsWith('.')) return true;
  return IGNORED_DIRS.has(name.toLowerCase());
}

/** Deterministic 16-hex identifier for raw USB files when hashing full bytes is avoided. */
function stableLocalId(relPath: string, size: number, mtime: number): string {
  const input = `${relPath}|${Math.trunc(size)}|${Math.trunc(mtime)}`;
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (ch + i), 0x85ebca6b) >>> 0;
  }
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
}

function toIsoDate(mtime: number): string | undefined {
  if (!Number.isFinite(mtime) || mtime <= 0) return undefined;
  try {
    return new Date(mtime).toISOString();
  } catch {
    return undefined;
  }
}

interface ScanRoot {
  volumeId: string;
  volumeLabel: string;
  basePath: string;
  writable: boolean;
}

function collectScanRoots(volume: NativeStorageVolume): ScanRoot[] {
  const roots: ScanRoot[] = [];
  const seen = new Set<string>();
  const add = (basePath: string | null | undefined, readable: boolean, writable: boolean) => {
    if (!basePath || !readable) return;
    const normalized = basePath.replace(/\/+$/, '');
    if (!normalized || seen.has(normalized)) return;
    seen.add(normalized);
    roots.push({
      volumeId: volume.id,
      volumeLabel: volume.label || 'USB Storage',
      basePath: normalized,
      writable,
    });
  };
  // Prefer root mount first when readable (direct top-level folders), and also
  // scan app-private files dir (always accessible on Fire OS 8 without extra perms).
  add(volume.rootPath, volume.rootReadable, volume.rootWritable);
  add(volume.appFilesPath, Boolean(volume.appFilesPath), volume.appFilesWritable);
  return roots;
}

function normalizeOneThumbRel(thumb: string | undefined): string | undefined {
  if (!thumb) return undefined;
  const marker = `/${ONE_DIR}/`;
  const idx = thumb.lastIndexOf(marker);
  if (idx >= 0) return thumb.slice(idx + marker.length);
  if (thumb.startsWith(`${ONE_DIR}/`)) return thumb.slice(ONE_DIR.length + 1);
  return thumb;
}

function parsedEntryToFsEntry(entry: ParsedPhotoEntry, folderRelPath: string, diskFile?: NativeDirEntry): FsEntry {
  const data: Record<string, string> = {};
  if (entry.contentHash) data['content-hash'] = entry.contentHash;
  if (entry.streamId) data['stream-id'] = entry.streamId;
  const normalizedThumb = normalizeOneThumbRel(entry.thumb);
  if (normalizedThumb) data['thumb'] = normalizedThumb;
  if (entry.exif?.date) data['exif-date'] = entry.exif.date;
  if (entry.exif?.camera) data['exif-camera'] = entry.exif.camera;
  if (entry.exif?.lens) data['exif-lens'] = entry.exif.lens;
  if (entry.exif?.focalLength) data['exif-focal'] = entry.exif.focalLength;
  if (entry.exif?.aperture) data['exif-aperture'] = entry.exif.aperture;
  if (entry.exif?.shutter) data['exif-shutter'] = entry.exif.shutter;
  if (entry.exif?.iso !== undefined) data['exif-iso'] = String(entry.exif.iso);
  if (entry.exif?.gps) data['exif-gps'] = `${entry.exif.gps.lat},${entry.exif.gps.lon}`;
  if (entry.exif?.width !== undefined) data['exif-width'] = String(entry.exif.width);
  if (entry.exif?.height !== undefined) data['exif-height'] = String(entry.exif.height);
  if (entry.faceData) Object.assign(data, entry.faceData);

  const mtime = diskFile?.mtime
    ?? (entry.addedAt ? Date.parse(entry.addedAt) || 0 : 0);

  return {
    name: entry.name,
    size: diskFile?.size ?? entry.size,
    mtime,
    mime: entry.mime || mimeForFile(entry.name) || 'image/jpeg',
    contentHash: entry.contentHash || undefined,
    path: folderRelPath ? `${folderRelPath}/${entry.name}` : entry.name,
    data,
  };
}

/**
 * Discover all attached USB volumes, read/populate `one/` metadata + thumbnails,
 * and return collections + on-demand `FirePhoto[]` entries.
 */
export async function discoverUsbGalleries(
  fs: UsbGalleryFs,
  options?: {now?: () => number},
): Promise<UsbDiscoveryResult> {
  const now = options?.now ?? Date.now;
  const nativeVolumes = await fs.listStorageVolumes();
  const volumes: FireUsbVolume[] = nativeVolumes.map(v => ({
    id: v.id,
    label: v.label || 'USB Storage',
    writable: v.rootWritable || v.appFilesWritable,
    totalBytes: v.totalBytes,
    freeBytes: v.freeBytes,
  }));

  const collections: FireCollection[] = [];
  const photos: FirePhoto[] = [];
  const seenPhotoIds = new Set<string>();

  async function walk(root: ScanRoot, absPath: string, relPath: string, depth: number): Promise<FolderMetadata> {
    const folderName = relPath
      ? relPath.split('/').filter(Boolean).pop() || root.volumeLabel
      : root.volumeLabel;
    const dirEntries = await fs.listDirectory(absPath);
    const subdirs = dirEntries
      .filter(e => e.isDirectory && !isIgnoredDir(e.name))
      .sort((a, b) => a.name.localeCompare(b.name));

    // Recurse children first so parent `one/index.html` gets accurate child metadata.
    const childMetas: FolderMetadata[] = [];
    if (depth < MAX_SCAN_DEPTH) {
      for (const subdir of subdirs) {
        const childRel = relPath ? `${relPath}/${subdir.name}` : subdir.name;
        const childMeta = await walk(root, subdir.path, childRel, depth + 1);
        if (childMeta.photoCount > 0) childMetas.push(childMeta);
      }
    }

    const mediaFiles = dirEntries
      .filter(e => !e.isDirectory && !e.name.startsWith('.') && Boolean(mimeForFile(e.name)))
      .sort((a, b) => a.name.localeCompare(b.name));

    const oneDir = joinPath(absPath, ONE_DIR);
    const thumbsDir = joinPath(oneDir, THUMBS_DIR);
    const indexHtmlPath = joinPath(oneDir, 'index.html');
    const existingHtml = await fs.readTextFile(indexHtmlPath);

    const existingByName = new Map<string, ParsedPhotoEntry>();
    if (existingHtml) {
      try {
        const parsed = parseFolderIndex(existingHtml, relPath);
        for (const entry of parsed.entries) existingByName.set(entry.name, entry);
      } catch {
        // Ignore malformed index.html and rebuild from disk.
      }
    }

    const existingThumbs = new Set<string>();
    const thumbEntries = await fs.listDirectory(thumbsDir);
    for (const t of thumbEntries) {
      if (!t.isDirectory) existingThumbs.add(t.name);
    }

    const collectionId = `usb:${root.volumeId}:${relPath || '_root'}`;
    const fsEntries: FsEntry[] = [];
    const localPhotos: FirePhoto[] = [];
    let needsIndexWrite = false;
    const mediaByName = new Map(mediaFiles.map(file => [file.name, file]));
    if (existingHtml && existingByName.size !== mediaFiles.length) {
      needsIndexWrite = true;
    }

    for (const file of mediaFiles) {
      const mime = mimeForFile(file.name) ?? 'image/jpeg';
      const existing = existingByName.get(file.name);
      if (existing) {
        let thumbRel = normalizeOneThumbRel(existing.thumb);
        const thumbFileName = thumbRel ? thumbRel.replace(/^thumbs\//, '') : undefined;
        const thumbExists = Boolean(thumbFileName && existingThumbs.has(thumbFileName));
        if (!thumbExists && root.writable) {
          const fallbackId = (existing.streamId || existing.contentHash || stableLocalId(relPath ? `${relPath}/${file.name}` : file.name, file.size, file.mtime)).slice(0, 12);
          const targetName = `${fallbackId}.jpg`;
          const thumbRes = await fs.generateThumbnail(file.path, joinPath(thumbsDir, targetName), USB_THUMB_MAX_EDGE);
          if (thumbRes.ok) {
            thumbRel = `${THUMBS_DIR}/${targetName}`;
            existingThumbs.add(targetName);
            needsIndexWrite = true;
          }
        }
        fsEntries.push(parsedEntryToFsEntry({...existing, thumb: thumbRel}, relPath, file));
        const resolvedThumb = thumbRel && existingThumbs.has(thumbRel.replace(/^thumbs\//, ''))
          ? toFileUri(joinPath(oneDir, thumbRel))
          : undefined;
        localPhotos.push({
          id: `${collectionId}/${file.name}`,
          name: file.name,
          thumbnailUri: resolvedThumb,
          mediaUri: toFileUri(file.path),
          mimeType: mime,
          hdCached: true,
          takenAt: existing.exif?.date ?? toIsoDate(file.mtime),
          contentHash: existing.contentHash || undefined,
          collectionId,
          collectionIds: [collectionId],
          collectionName: folderName,
          source: 'usb',
        });
        continue;
      }

      needsIndexWrite = true;
      const itemRel = relPath ? `${relPath}/${file.name}` : file.name;
      const localId = stableLocalId(itemRel, file.size, file.mtime);
      const data: Record<string, string> = {'stream-id': localId};
      const takenAt = toIsoDate(file.mtime);
      if (takenAt) data['exif-date'] = takenAt;

      let resolvedThumb: string | undefined;
      if (root.writable) {
        const targetName = `${localId.slice(0, 12)}.jpg`;
        const targetPath = joinPath(thumbsDir, targetName);
        if (existingThumbs.has(targetName)) {
          data.thumb = `${THUMBS_DIR}/${targetName}`;
          resolvedThumb = toFileUri(targetPath);
        } else {
          const thumbRes = await fs.generateThumbnail(file.path, targetPath, USB_THUMB_MAX_EDGE);
          if (thumbRes.ok) {
            data.thumb = `${THUMBS_DIR}/${targetName}`;
            existingThumbs.add(targetName);
            resolvedThumb = toFileUri(targetPath);
          }
        }
      }

      fsEntries.push({
        name: file.name,
        size: file.size,
        mtime: file.mtime,
        mime,
        path: itemRel,
        data,
      });
      localPhotos.push({
        id: `${collectionId}/${file.name}`,
        name: file.name,
        thumbnailUri: resolvedThumb,
        mediaUri: toFileUri(file.path),
        mimeType: mime,
        hdCached: true,
        takenAt,
        collectionId,
        collectionIds: [collectionId],
        collectionName: folderName,
        source: 'usb',
      });
    }

    if (existingHtml && !needsIndexWrite) {
      for (const name of existingByName.keys()) {
        if (!mediaByName.has(name)) {
          needsIndexWrite = true;
          break;
        }
      }
    }

    if (root.writable && mediaFiles.length > 0 && (!existingHtml || needsIndexWrite)) {
      try {
        const html = renderIndexHtml(relPath, fsEntries, childMetas, now());
        await fs.writeTextFile(indexHtmlPath, html);
      } catch {
        // Best-effort cache write.
      }
    }

    const dates = [
      ...localPhotos.map(p => p.takenAt).filter((d): d is string => Boolean(d)),
      ...childMetas.flatMap(c => [c.dateRangeStart, c.dateRangeEnd]).filter((d): d is string => Boolean(d)),
    ].sort();

    if (localPhotos.length > 0) {
      const sortedLocal = [...localPhotos].sort(
        (a, b) => (b.takenAt ?? '').localeCompare(a.takenAt ?? '') || a.name.localeCompare(b.name),
      );
      const coverPhoto = sortedLocal.find(p => Boolean(p.thumbnailUri))
        ?? sortedLocal.find(p => !p.mimeType?.startsWith('video/') && Boolean(p.mediaUri));
      collections.push({
        id: collectionId,
        name: folderName,
        source: 'usb',
        count: localPhotos.length,
        ...(coverPhoto ? {coverUri: coverPhoto.thumbnailUri ?? coverPhoto.mediaUri} : {}),
        volumeLabel: root.volumeLabel,
        dateRangeStart: dates[0],
        dateRangeEnd: dates.length > 0 ? dates[dates.length - 1] : undefined,
      });
      for (const photo of localPhotos) {
        if (!seenPhotoIds.has(photo.id)) {
          seenPhotoIds.add(photo.id);
          photos.push(photo);
        }
      }
    }

    return {
      path: relPath,
      name: folderName,
      photoCount: localPhotos.length + childMetas.reduce((sum, c) => sum + c.photoCount, 0),
      localCount: localPhotos.length,
      dateRangeStart: dates[0],
      dateRangeEnd: dates.length > 0 ? dates[dates.length - 1] : undefined,
      childCount: childMetas.length,
    };
  }

  for (const volume of nativeVolumes) {
    for (const root of collectScanRoots(volume)) {
      await walk(root, root.basePath, '', 0);
    }
  }

  // Sort collections alphabetically; photos newest-first within discovery.
  collections.sort((a, b) => a.name.localeCompare(b.name));
  photos.sort((a, b) => (b.takenAt ?? '').localeCompare(a.takenAt ?? '') || a.name.localeCompare(b.name));

  return {volumes, collections, photos};
}
