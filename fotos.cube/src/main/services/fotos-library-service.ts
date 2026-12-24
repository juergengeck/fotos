import fs from 'node:fs';
import path from 'node:path';
import {
  applyFotosMetadataPatchToRecord,
  buildIndexHtmlMetadataAttrs,
  type FotosFolderMetadata,
  type FotosIngestStatus,
  type FotosMetadataPatch,
  type FotosServiceBrowseData,
  type FotosServiceBrowseParams,
  type FotosServiceEntry,
  type FotosServiceFoldersData,
  type FotosServiceFoldersParams,
  type FotosServiceResult,
  type FotosServiceStatusData,
  type FotosServiceUpdateMetadataData,
  type FotosServiceUpdateMetadataParams,
} from '@refinio/fotos.core';
import {
  ONE_DIR,
  parseFolderIndex,
  parseFolderMeta,
  renderIndexHtml,
  type FsEntry,
  type ParsedPhotoEntry,
} from '@refinio/fotos.core/ingest';
import { ingestFolder, updateParentIndex } from '@refinio/fotos.core/ingest/pipeline';
import {
  discoverFolders,
  listImages,
  setThumbnailGenerator,
  type ThumbnailGenerator,
} from '@refinio/fotos.core/ingest/platform-node';
import { getMediaMimeType, isSupportedMediaFile } from '@refinio/media.core/media-types';
import type { FotosProgressEvent } from '../../shared/ipc-types.js';

function normalizeRelFolder(folder?: string): string {
  if (!folder) return '';
  return folder
    .replace(/\\/g, '/')
    .replace(/^\/+|\/+$/g, '')
    .split('/')
    .filter((segment) => segment && segment !== '.' && segment !== '..')
    .join('/');
}

function resolveInsideRoot(rootDir: string, relativePath: string): string | null {
  const normalizedRoot = path.resolve(rootDir);
  const candidate = path.resolve(normalizedRoot, relativePath);
  if (candidate !== normalizedRoot && !candidate.startsWith(normalizedRoot + path.sep)) {
    return null;
  }
  return candidate;
}

function parsedEntryToServiceEntry(entry: ParsedPhotoEntry, folderRelPath: string): FotosServiceEntry {
  return {
    hash: entry.hash || entry.streamId || entry.contentHash || entry.sourcePath,
    contentHash: entry.contentHash || undefined,
    streamId: entry.streamId || undefined,
    name: entry.name,
    managed: 'metadata',
    sourcePath: entry.sourcePath,
    folderPath: folderRelPath,
    thumb: entry.thumb,
    mime: entry.mime,
    size: entry.size,
    tags: entry.tags ?? [],
    favorite: entry.favorite,
    capturedAt: entry.capturedAt,
    updatedAt: entry.updatedAt,
    addedAt: entry.addedAt,
    exif: entry.exif,
    faceData: entry.faceData,
  };
}

function parsedEntryToFsEntry(entry: ParsedPhotoEntry, relFolder: string): FsEntry {
  const fileName = path.basename(entry.sourcePath);
  const data: Record<string, string> = {};

  if (entry.contentHash) data['content-hash'] = entry.contentHash;
  if (entry.streamId) data['stream-id'] = entry.streamId;

  const metaAttrs = buildIndexHtmlMetadataAttrs(
    {
      name: entry.name,
      tags: entry.tags,
      favorite: entry.favorite,
      capturedAt: entry.capturedAt,
      updatedAt: entry.updatedAt,
      exif: entry.exif,
    },
    fileName,
  );
  for (const [key, value] of Object.entries(metaAttrs)) {
    if (value !== undefined) {
      data[key.startsWith('data-') ? key.slice('data-'.length) : key] = value;
    }
  }

  if (entry.exif?.width !== undefined) data['exif-width'] = String(entry.exif.width);
  if (entry.exif?.height !== undefined) data['exif-height'] = String(entry.exif.height);
  if (entry.faceData) Object.assign(data, entry.faceData);

  if (entry.thumb) {
    const prefix = relFolder ? `${relFolder}/${ONE_DIR}/` : `${ONE_DIR}/`;
    data['thumb'] = entry.thumb.startsWith(prefix) ? entry.thumb.slice(prefix.length) : entry.thumb;
  }

  return {
    name: fileName,
    size: entry.size,
    mtime: entry.updatedAt ? Date.parse(entry.updatedAt) || Date.now() : Date.now(),
    mime: entry.mime,
    contentHash: entry.contentHash,
    path: entry.sourcePath,
    data,
  };
}

export class FotosLibraryService {
  private rootDir: string | null = null;
  private ingestStatus: FotosIngestStatus = {
    state: 'idle',
    folderIndex: 0,
    totalFolders: 0,
    photoIndex: 0,
    photosInFolder: 0,
    totalProcessed: 0,
    totalFound: 0,
  };
  private ingestAbortSignal: { aborted: boolean } | null = null;
  private ingestPromise: Promise<void> | null = null;
  private resumeFolderIndex = 0;
  private readonly progressListeners = new Set<(event: FotosProgressEvent) => void>();

  constructor(options?: { thumbnailGenerator?: ThumbnailGenerator }) {
    if (options?.thumbnailGenerator) {
      setThumbnailGenerator(options.thumbnailGenerator);
    }
  }

  setThumbnailGenerator(generator: ThumbnailGenerator | null): void {
    setThumbnailGenerator(generator);
  }

  onProgress(listener: (event: FotosProgressEvent) => void): () => void {
    this.progressListeners.add(listener);
    return () => {
      this.progressListeners.delete(listener);
    };
  }

  getRootDir(): string | null {
    return this.rootDir;
  }

  setRootDir(dirPath: string | null): void {
    this.pauseInternal();
    this.rootDir = dirPath ? path.resolve(dirPath) : null;
    this.resumeFolderIndex = 0;
    this.ingestStatus = {
      state: 'idle',
      folderIndex: 0,
      totalFolders: 0,
      photoIndex: 0,
      photosInFolder: 0,
      totalProcessed: 0,
      totalFound: 0,
      dir: this.rootDir ?? undefined,
    };
  }

  resolveMediaFile(kind: 'thumb' | 'file', relativePath: string): { absPath: string; mime: string } | null {
    if (!this.rootDir) return null;
    const cleanRel = relativePath.replace(/\\/g, '/').replace(/^\/+/, '');
    const absPath = resolveInsideRoot(this.rootDir, cleanRel);
    if (!absPath || !fs.existsSync(absPath)) return null;
    const stat = fs.statSync(absPath);
    if (!stat.isFile()) return null;
    const mime = kind === 'thumb'
      ? (getMediaMimeType(absPath) ?? 'image/jpeg')
      : (getMediaMimeType(absPath) ?? 'application/octet-stream');
    return { absPath, mime };
  }

  status(): FotosServiceResult<FotosServiceStatusData> {
    return {
      success: true,
      data: {
        ...this.ingestStatus,
        dir: this.rootDir ?? undefined,
        folderName: this.rootDir ? path.basename(this.rootDir) || this.rootDir : undefined,
      },
    };
  }

  folders(params?: FotosServiceFoldersParams): FotosServiceResult<FotosServiceFoldersData> {
    if (!this.rootDir || !fs.existsSync(this.rootDir)) {
      return { success: true, data: { folders: [] } };
    }

    const relFolder = normalizeRelFolder(params?.path);
    const absFolder = resolveInsideRoot(this.rootDir, relFolder);
    if (!absFolder || !fs.existsSync(absFolder)) {
      return { success: false, error: `Folder not found: ${relFolder}` };
    }

    return {
      success: true,
      data: {
        folders: this.readChildFolders(absFolder, relFolder),
      },
    };
  }

  browse(params?: FotosServiceBrowseParams): FotosServiceResult<FotosServiceBrowseData> {
    if (!this.rootDir || !fs.existsSync(this.rootDir)) {
      return {
        success: true,
        data: { entries: [], children: [], total: 0, limit: params?.limit ?? 500, offset: params?.offset ?? 0 },
      };
    }

    const relFolder = normalizeRelFolder(params?.folder);
    const absFolder = resolveInsideRoot(this.rootDir, relFolder);
    if (!absFolder || !fs.existsSync(absFolder)) {
      return { success: false, error: `Folder not found: ${relFolder}` };
    }

    const limit = Math.max(1, Math.min(5000, params?.limit ?? 500));
    const offset = Math.max(0, params?.offset ?? 0);

    const { entries, children } = this.readFolderContents(absFolder, relFolder);
    const page = entries.slice(offset, offset + limit);

    return {
      success: true,
      data: {
        entries: page,
        children,
        total: entries.length,
        limit,
        offset,
      },
    };
  }

  async startIngest(fromFolderIndex = 0): Promise<FotosServiceResult<FotosIngestStatus>> {
    if (!this.rootDir || !fs.existsSync(this.rootDir)) {
      return { success: false, error: 'No photo library folder is open' };
    }
    if (this.ingestStatus.state === 'running') {
      return { success: true, data: { ...this.ingestStatus } };
    }

    const rootDir = this.rootDir;
    const folders = discoverFolders(rootDir);
    const totalFound = folders.reduce((sum, folder) => sum + listImages(folder.absPath).length, 0);

    const startIdx = Math.max(0, Math.min(fromFolderIndex, folders.length));
    const signal = { aborted: false };
    this.ingestAbortSignal = signal;

    this.ingestStatus = {
      state: 'running',
      currentFolder: folders[startIdx]?.relPath ?? '',
      folderIndex: startIdx,
      totalFolders: folders.length,
      photoIndex: 0,
      photosInFolder: 0,
      totalProcessed: startIdx === 0 ? 0 : this.ingestStatus.totalProcessed,
      totalFound,
      totalPhotos: totalFound,
      dir: rootDir,
    };

    this.emitProgress({
      phase: 'scanning',
      current: this.ingestStatus.totalProcessed,
      total: totalFound,
      folder: this.ingestStatus.currentFolder,
      status: { ...this.ingestStatus },
    });

    this.ingestPromise = (async () => {
      try {
        for (let idx = startIdx; idx < folders.length; idx += 1) {
          if (signal.aborted || this.rootDir !== rootDir) {
            this.resumeFolderIndex = idx;
            return;
          }

          const folder = folders[idx];
          this.ingestStatus = {
            ...this.ingestStatus,
            currentFolder: folder.relPath,
            folderIndex: idx,
            photoIndex: 0,
          };

          const result = await ingestFolder(
            folder.absPath,
            folder.relPath,
            (progress) => {
              this.ingestStatus = {
                ...this.ingestStatus,
                photoIndex: progress.current,
                photosInFolder: progress.total,
                totalProcessed:
                  progress.phase === 'processing'
                    ? this.ingestStatus.totalProcessed + 1
                    : this.ingestStatus.totalProcessed,
              };
              this.emitProgress({
                phase: progress.phase === 'done' ? 'writing' : progress.phase,
                current: Math.min(this.ingestStatus.totalProcessed, totalFound),
                total: totalFound,
                fileName: progress.fileName,
                folder: folder.relPath,
                status: { ...this.ingestStatus },
              });
            },
            signal,
          );

          if (signal.aborted || this.rootDir !== rootDir) {
            this.resumeFolderIndex = idx;
            return;
          }

          if (folder.relPath) {
            const parentRel = folder.relPath.includes('/')
              ? folder.relPath.slice(0, folder.relPath.lastIndexOf('/'))
              : '';
            const parentAbs = parentRel ? path.join(rootDir, parentRel) : rootDir;
            updateParentIndex(parentAbs, result.meta, parentRel);
          }
        }

        this.resumeFolderIndex = 0;
        this.ingestStatus = {
          ...this.ingestStatus,
          state: 'idle',
          folderIndex: folders.length,
          currentFolder: undefined,
        };
        this.emitProgress({
          phase: 'done',
          current: this.ingestStatus.totalProcessed,
          total: totalFound,
          status: { ...this.ingestStatus },
        });
      } catch (error) {
        console.error('[FotosLibraryService] Ingest error:', error);
        this.ingestStatus = {
          ...this.ingestStatus,
          state: 'idle',
        };
        this.emitProgress({
          phase: 'error',
          current: this.ingestStatus.totalProcessed,
          total: totalFound,
          status: { ...this.ingestStatus },
        });
      } finally {
        if (this.ingestAbortSignal === signal) {
          this.ingestAbortSignal = null;
        }
        this.ingestPromise = null;
      }
    })();

    return { success: true, data: { ...this.ingestStatus } };
  }

  pauseIngest(): FotosServiceResult<FotosIngestStatus> {
    this.pauseInternal();
    return { success: true, data: { ...this.ingestStatus } };
  }

  async resumeIngest(): Promise<FotosServiceResult<FotosIngestStatus>> {
    return this.startIngest(this.resumeFolderIndex);
  }

  async waitForIngest(): Promise<void> {
    if (this.ingestPromise) {
      await this.ingestPromise;
    }
  }

  updateMetadata(
    params: FotosServiceUpdateMetadataParams,
  ): FotosServiceResult<FotosServiceUpdateMetadataData> {
    if (!this.rootDir || !fs.existsSync(this.rootDir)) {
      return { success: false, error: 'No photo library folder is open' };
    }

    const relFolder = normalizeRelFolder(
      params.folder ?? (params.sourcePath?.includes('/') ? params.sourcePath.slice(0, params.sourcePath.lastIndexOf('/')) : ''),
    );
    const absFolder = resolveInsideRoot(this.rootDir, relFolder);
    if (!absFolder || !fs.existsSync(absFolder)) {
      return { success: false, error: `Folder not found: ${relFolder}` };
    }

    const indexPath = path.join(absFolder, ONE_DIR, 'index.html');
    const existing = fs.existsSync(indexPath)
      ? parseFolderIndex(fs.readFileSync(indexPath, 'utf8'), relFolder)
      : {
          meta: { path: relFolder, name: path.basename(absFolder), photoCount: 0, localCount: 0, childCount: 0 },
          children: this.readChildFolders(absFolder, relFolder),
          entries: this.scanUnindexedFolderEntries(absFolder, relFolder),
        };

    const matchIndex = existing.entries.findIndex((entry) => {
      if (params.sourcePath && entry.sourcePath === params.sourcePath) return true;
      return entry.hash === params.hash || entry.streamId === params.hash || entry.contentHash === params.hash;
    });

    if (matchIndex < 0) {
      return { success: false, error: `Photo entry not found: ${params.hash}` };
    }

    const current = existing.entries[matchIndex];
    const updatedRecord = applyFotosMetadataPatchToRecord(
      {
        name: current.name,
        tags: current.tags,
        favorite: current.favorite,
        capturedAt: current.capturedAt,
        updatedAt: current.updatedAt,
        addedAt: current.addedAt,
        exif: current.exif,
      },
      params.patch as FotosMetadataPatch,
    );

    const updatedEntry: ParsedPhotoEntry = {
      ...current,
      name: updatedRecord.name,
      tags: updatedRecord.tags,
      favorite: updatedRecord.favorite,
      capturedAt: updatedRecord.capturedAt,
      updatedAt: updatedRecord.updatedAt,
      addedAt: updatedRecord.addedAt ?? current.addedAt,
      exif: updatedRecord.exif,
    };

    existing.entries[matchIndex] = updatedEntry;

    const fsEntries = existing.entries.map((entry) => parsedEntryToFsEntry(entry, relFolder));
    const rendered = renderIndexHtml(relFolder || '.', fsEntries, existing.children, Date.now());
    fs.mkdirSync(path.dirname(indexPath), { recursive: true });
    fs.writeFileSync(indexPath, rendered, 'utf8');

    return {
      success: true,
      data: {
        entry: parsedEntryToServiceEntry(updatedEntry, relFolder),
      },
    };
  }

  private pauseInternal(): void {
    if (this.ingestAbortSignal) {
      this.ingestAbortSignal.aborted = true;
    }
    if (this.ingestStatus.state === 'running') {
      this.ingestStatus = {
        ...this.ingestStatus,
        state: 'paused',
      };
    }
  }

  private emitProgress(event: FotosProgressEvent): void {
    for (const listener of this.progressListeners) {
      listener(event);
    }
  }

  private readFolderContents(
    absFolder: string,
    relFolder: string,
  ): { entries: FotosServiceEntry[]; children: FotosFolderMetadata[] } {
    const indexPath = path.join(absFolder, ONE_DIR, 'index.html');
    const diskChildren = this.readChildFolders(absFolder, relFolder);

    if (fs.existsSync(indexPath)) {
      try {
        const html = fs.readFileSync(indexPath, 'utf8');
        const parsed = parseFolderIndex(html, relFolder);
        const byPath = new Map<string, FotosFolderMetadata>();
        for (const child of diskChildren) byPath.set(child.path, child);
        for (const child of parsed.children) {
          if (resolveInsideRoot(this.rootDir!, child.path) && fs.existsSync(path.join(this.rootDir!, child.path))) {
            byPath.set(child.path, child);
          }
        }
        return {
          entries: parsed.entries.map((entry) => parsedEntryToServiceEntry(entry, relFolder)),
          children: Array.from(byPath.values()).sort((a, b) => a.name.localeCompare(b.name)),
        };
      } catch (error) {
        console.warn(`[FotosLibraryService] Failed to parse ${indexPath}, falling back to directory scan:`, error);
      }
    }

    const scanned = this.scanUnindexedFolderEntries(absFolder, relFolder);
    return {
      entries: scanned.map((entry) => parsedEntryToServiceEntry(entry, relFolder)),
      children: diskChildren,
    };
  }

  private scanUnindexedFolderEntries(absFolder: string, relFolder: string): ParsedPhotoEntry[] {
    let dirents: fs.Dirent[];
    try {
      dirents = fs.readdirSync(absFolder, { withFileTypes: true });
    } catch {
      return [];
    }

    const results: ParsedPhotoEntry[] = [];
    for (const dirent of dirents) {
      if (!dirent.isFile() || dirent.name.startsWith('.')) continue;
      if (!isSupportedMediaFile(dirent.name)) continue;

      const absFile = path.join(absFolder, dirent.name);
      let stat: fs.Stats;
      try {
        stat = fs.statSync(absFile);
      } catch {
        continue;
      }

      const sourcePath = relFolder ? `${relFolder}/${dirent.name}` : dirent.name;
      const isoDate = stat.mtime.toISOString();
      const mime = getMediaMimeType(dirent.name) ?? 'application/octet-stream';

      results.push({
        name: dirent.name,
        hash: `file:${sourcePath}:${stat.size}:${Math.trunc(stat.mtimeMs)}`,
        contentHash: '',
        streamId: '',
        sourcePath,
        mime,
        size: stat.size,
        tags: relFolder ? [relFolder.split('/')[0]] : [],
        capturedAt: isoDate,
        addedAt: isoDate,
      });
    }

    results.sort((a, b) => b.addedAt.localeCompare(a.addedAt));
    return results;
  }

  private readChildFolders(absFolder: string, relFolder: string): FotosFolderMetadata[] {
    let dirents: fs.Dirent[];
    try {
      dirents = fs.readdirSync(absFolder, { withFileTypes: true });
    } catch {
      return [];
    }

    const children: FotosFolderMetadata[] = [];
    for (const dirent of dirents) {
      if (!dirent.isDirectory()) continue;
      if (dirent.name.startsWith('.') || dirent.name === ONE_DIR || dirent.name === 'node_modules') {
        continue;
      }

      const childAbs = path.join(absFolder, dirent.name);
      const childRel = relFolder ? `${relFolder}/${dirent.name}` : dirent.name;
      const childIndex = path.join(childAbs, ONE_DIR, 'index.html');

      if (fs.existsSync(childIndex)) {
        try {
          const meta = parseFolderMeta(fs.readFileSync(childIndex, 'utf8'));
          children.push({
            ...meta,
            path: childRel,
            name: dirent.name,
          });
          continue;
        } catch {
          // Fall through to lightweight count
        }
      }

      const localImages = listImages(childAbs);
      const subDirs = this.countSubdirectories(childAbs);
      if (localImages.length > 0 || subDirs > 0) {
        children.push({
          path: childRel,
          name: dirent.name,
          photoCount: localImages.length,
          localCount: localImages.length,
          childCount: subDirs,
        });
      }
    }

    children.sort((a, b) => a.name.localeCompare(b.name));
    return children;
  }

  private countSubdirectories(absFolder: string): number {
    try {
      return fs
        .readdirSync(absFolder, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== ONE_DIR)
        .length;
    } catch {
      return 0;
    }
  }
}
