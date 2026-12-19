/**
 * Browser-side media ingestion using File System Access API.
 *
 * Walks a directory tree, extracts EXIF, generates thumbnails via canvas,
 * computes content hashes via crypto.subtle, and writes one/index.html
 * per directory using the same format as one.fotos CLI.
 */

import ExifReader from 'exifreader';
import {hasLegacyRawImageHash, matchesImageContentHash, normalizeImageBytesForContentHash} from '@refinio/fotos.core/content-hash';
import { getMediaMimeType, getMediaPlaybackKind, isSupportedMediaFile } from '@refinio/media.core/media-types';
import { generateMediaThumbnail } from './mediaThumbnail.js';
import { getRuntimeBrowserCryptoSupport } from './browserCryptoSupport.js';

// ── Constants ──────────────────────────────────────────────────────────

const THUMB_MAX = 400;
const THUMB_QUALITY = 0.8;
const ONE_DIR = 'one';
const THUMBS_DIR = 'thumbs';

// ── Types ──────────────────────────────────────────────────────────────

interface ExifData {
    date?: string;
    camera?: string;
    lens?: string;
    focalLength?: string;
    aperture?: string;
    shutter?: string;
    iso?: number;
    gps?: { lat: number; lon: number };
    width?: number;
    height?: number;
}

interface ImageFile {
    name: string;
    file: File;
    handle: FileSystemFileHandle;
    relPath: string;
    mime: string;
}

interface FsEntry {
    name: string;
    size: number;
    mtime: number;
    mime: string;
    contentHash?: string;
    path: string;
    data?: Record<string, string>;
}

interface DirBucket {
    dirHandle: FileSystemDirectoryHandle;
    relPath: string;
    images: ImageFile[];
    children: string[];
}

type PreservedAttrsByHash = Map<string, Record<string, string>>;

// ── MIME helpers ───────────────────────────────────────────────────────

export function isImportableMediaFile(file: File): boolean {
    return isSupportedMediaFile(file.name, file.type);
}

// ── Crypto ─────────────────────────────────────────────────────────────

async function sha256(data: BufferSource): Promise<string> {
    const cryptoSupport = getRuntimeBrowserCryptoSupport();
    if (!cryptoSupport.supported || !globalThis.crypto?.subtle) {
        throw new Error(cryptoSupport.message ?? 'Local ingest requires crypto.subtle.');
    }
    const hash = await crypto.subtle.digest('SHA-256', data);
    return Array.from(new Uint8Array(hash))
        .map(b => b.toString(16).padStart(2, '0'))
        .join('');
}

export async function hashImageFile(file: File): Promise<string> {
    const bytes = new Uint8Array(await file.arrayBuffer());
    return sha256(normalizeImageBytesForContentHash(bytes).slice());
}

export function matchesOriginalContentHash(content: ArrayBuffer, contentHash: string): Promise<boolean> {
    return matchesImageContentHash(new Uint8Array(content), contentHash, input => sha256(input.slice()));
}

async function computeStreamId(
    contentHash: string,
    exifDate: string | undefined,
    mime: string
): Promise<string> {
    // Use exifDate + mime for deterministic identity when available
    if (exifDate) {
        const encoder = new TextEncoder();
        return sha256(encoder.encode(`browser:${exifDate}:${mime}`));
    }
    return contentHash;
}

// ── EXIF ───────────────────────────────────────────────────────────────

async function extractExif(file: File): Promise<ExifData> {
    const buf = await file.arrayBuffer();
    let tags;
    try {
        tags = ExifReader.load(buf, { expanded: true });
    } catch {
        return {};
    }

    const exif: ExifData = {};

    const dateTag = tags.exif?.DateTimeOriginal ?? tags.exif?.DateTime;
    if (dateTag?.description) {
        exif.date = dateTag.description.replace(/^(\d{4}):(\d{2}):(\d{2})/, '$1-$2-$3');
    }

    const make = tags.exif?.Make?.description;
    const model = tags.exif?.Model?.description;
    if (make || model) {
        const m = model ?? '';
        exif.camera = make && !m.startsWith(make) ? `${make} ${m}` : m;
    }

    if (tags.exif?.LensModel?.description) exif.lens = tags.exif.LensModel.description;
    if (tags.exif?.FocalLength?.description) exif.focalLength = tags.exif.FocalLength.description;
    if (tags.exif?.FNumber?.description) {
        const fNum = tags.exif.FNumber.description;
        exif.aperture = fNum.startsWith('f/') ? fNum : `f/${fNum}`;
    }
    if (tags.exif?.ExposureTime?.description) exif.shutter = tags.exif.ExposureTime.description;

    const iso = tags.exif?.ISOSpeedRatings?.description;
    if (iso) exif.iso = Number(iso);

    const lat = tags.gps?.Latitude;
    const lon = tags.gps?.Longitude;
    if (lat !== undefined && lon !== undefined) exif.gps = { lat, lon };

    const w = tags.file?.['Image Width']?.value ?? tags.exif?.PixelXDimension?.value;
    const h = tags.file?.['Image Height']?.value ?? tags.exif?.PixelYDimension?.value;
    if (w) exif.width = Number(w);
    if (h) exif.height = Number(h);

    return exif;
}

// ── Thumbnail via Canvas ───────────────────────────────────────────────

async function generateThumbBlob(file: File): Promise<Blob> {
    return generateMediaThumbnail(file, THUMB_MAX, THUMB_QUALITY);
}

// ── Directory scanning ─────────────────────────────────────────────────

async function scanDirectory(
    dirHandle: FileSystemDirectoryHandle,
    relPath: string,
    buckets: DirBucket[],
    signal?: AbortSignal,
): Promise<void> {
    if (signal?.aborted) return;
    const images: ImageFile[] = [];
    const children: string[] = [];

    for await (const [name, handle] of (dirHandle as any).entries()) {
        if (signal?.aborted) return;
        if (name.startsWith('.')) continue;

        if (handle.kind === 'file') {
            const file = await (handle as FileSystemFileHandle).getFile();
            if (!isImportableMediaFile(file)) continue;
            images.push({
                name,
                file,
                handle: handle as FileSystemFileHandle,
                relPath: relPath ? `${relPath}/${name}` : name,
                mime: getMediaMimeType(name, file.type),
            });
        } else if (handle.kind === 'directory' && name !== 'node_modules' && name !== 'one') {
            children.push(name);
        }
    }

    if (images.length > 0) {
        buckets.push({ dirHandle, relPath, images, children });
    }

    // Recurse into subdirectories
    for (const childName of children) {
        if (signal?.aborted) return;
        const childHandle = await dirHandle.getDirectoryHandle(childName);
        const childPath = relPath ? `${relPath}/${childName}` : childName;
        await scanDirectory(childHandle, childPath, buckets, signal);
    }
}

// ── HTML renderer ──────────────────────────────────────────────────────
//
// Temporary stopgap:
// This hand-rolled `one/index.html` renderer predates the intended
// `fotos.html` packaging story. The canonical fallback browser for stored
// `one/` folders should be `fotos.html`, which also needs to serve as the
// media plugin surface for `vger.html` / `glue.browser`; until that is
// wired in, we still emit this portable static listing so folders remain
// browsable without `fotos.browser`.

function escapeHtml(text: string): string {
    return text.replace(/&/g, '&amp;').replace(/</g, '&lt;')
        .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function formatSize(bytes: number): string {
    if (bytes === 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    const i = Math.floor(Math.log(bytes) / Math.log(1024));
    const val = bytes / Math.pow(1024, i);
    return `${val < 10 ? val.toFixed(1) : Math.round(val)} ${units[i]}`;
}

function formatDate(mtime: number): string {
    return new Date(mtime).toLocaleDateString('en-US', {
        year: 'numeric', month: 'short', day: 'numeric'
    });
}

function renderFacesCell(data: Record<string, string> | undefined): string {
    if (!data) return '';
    const count = parseInt(data['face-count'] ?? '0', 10);
    if (count === 0) return '';

    const crops = data['face-crops']?.split(';') ?? [];
    const names = data['face-names']?.split(';') ?? [];
    const clusterIds = data['face-cluster-hashes']?.split(';') ?? [];

    const faces: string[] = [];
    for (let i = 0; i < count; i++) {
        const name = names[i] && names[i] !== 'Unknown' ? escapeHtml(names[i]) : '';
        const cropSrc = crops[i] ? `<img class="fs-face-crop" src="${escapeHtml(crops[i])}" loading="lazy" alt="${name}">` : '';
        const nameLabel = name ? `<span class="fs-face-name">${name}</span>` : '';
        const clusterId = clusterIds[i];
        // Wrap in cluster link if we have both a name and a cluster id
        if (clusterId && name) {
            faces.push(`<a class="fs-face" data-cluster="${escapeHtml(clusterId)}">${cropSrc}${nameLabel}</a>`);
        } else {
            faces.push(`<span class="fs-face">${cropSrc}${nameLabel}</span>`);
        }
    }
    return faces.join('');
}

function renderIndexHtml(
    dirPath: string,
    entries: FsEntry[],
    children: string[],
    scannedAt: number
): string {
    const title = dirPath || 'root';
    const scanned = new Date(scannedAt).toISOString();

    const childRows = children.map(c =>
        `        <tr class="fs-child">
            <td class="fs-icon">\u{1F4C1}</td>
            <td class="fs-name"><a href="${escapeHtml(c)}/one/index.html">${escapeHtml(c)}/</a></td>
            <td class="fs-faces"></td><td class="fs-size"></td><td class="fs-date"></td><td class="fs-path"></td>
        </tr>`
    ).join('\n');

    const entryRows = entries.map(e => {
        let attrs = ` data-mime="${escapeHtml(e.mime)}"`;
        if (e.contentHash) attrs += ` data-hash="${escapeHtml(e.contentHash)}"`;
        if (e.data) {
            for (const [key, value] of Object.entries(e.data)) {
                attrs += ` data-${escapeHtml(key)}="${escapeHtml(value)}"`;
            }
        }
        const thumbSrc = e.data?.thumb;
        const imgLink = `<a href="../${escapeHtml(e.name)}" target="_blank">`;
        const nameContent = thumbSrc
            ? `${imgLink}<img class="fs-thumb" src="${escapeHtml(thumbSrc)}" loading="lazy" alt=""></a>${imgLink}${escapeHtml(e.name)}</a>`
            : `${imgLink}${escapeHtml(e.name)}</a>`;

        const facesHtml = renderFacesCell(e.data);

        return `        <tr class="fs-entry" data-size-bytes="${e.size}"${attrs}>
            <td class="fs-icon">\u{1F5BC}</td>
            <td class="fs-name">${nameContent}</td>
            <td class="fs-faces">${facesHtml}</td>
            <td class="fs-size">${formatSize(e.size)}</td>
            <td class="fs-date">${formatDate(e.mtime)}</td>
            <td class="fs-path">${escapeHtml(e.path)}</td>
        </tr>`;
    }).join('\n');

    const summary = `${entries.length} files, ${children.length} folders`;

    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta name="generator" content="fotos.one browser-ingest">
<title>${escapeHtml(title)}</title>
<style>
:root{--fs-bg:#0e0e0e;--fs-fg:#d4d4d4;--fs-muted:#666;--fs-border:#222;--fs-accent:#4a9eff;--fs-row-hover:rgba(255,255,255,0.03)}
*{margin:0;padding:0;box-sizing:border-box}
body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;background:var(--fs-bg);color:var(--fs-fg);line-height:1.5}
.fs-node{max-width:960px;margin:0 auto;padding:24px 20px}
.fs-header{margin-bottom:24px;padding-bottom:16px;border-bottom:1px solid var(--fs-border)}
.fs-title{font-size:1.4em;font-weight:600}
.fs-meta{display:flex;gap:16px;margin-top:6px;font-size:0.85em;color:var(--fs-muted)}
.fs-table{width:100%;border-collapse:collapse;font-size:0.9em}
.fs-table th{text-align:left;padding:8px 12px;font-size:0.75em;font-weight:600;text-transform:uppercase;letter-spacing:0.05em;color:var(--fs-muted);border-bottom:1px solid var(--fs-border)}
.fs-table td{padding:6px 12px;border-bottom:1px solid var(--fs-border);white-space:nowrap}
.fs-table tr:hover td{background:var(--fs-row-hover)}
.fs-icon{width:28px;text-align:center}.fs-name{font-weight:500;white-space:normal}
.fs-thumb{width:40px;height:40px;object-fit:cover;border-radius:3px;vertical-align:middle;margin-right:8px}
.fs-name a{color:var(--fs-accent);text-decoration:none}.fs-name a:hover{text-decoration:underline}.fs-thumb:hover{opacity:0.8}
.fs-size{text-align:right;color:var(--fs-muted);font-variant-numeric:tabular-nums;width:80px}
.fs-date{color:var(--fs-muted);width:100px}
.fs-path{color:var(--fs-muted);font-family:ui-monospace,monospace;font-size:0.85em;max-width:300px;overflow:hidden;text-overflow:ellipsis}
.fs-footer{max-width:960px;margin:24px auto 0;padding:16px 20px;border-top:1px solid var(--fs-border);text-align:right}
.fs-footer a{color:var(--fs-muted);text-decoration:none;font-size:0.75em;display:inline-flex;align-items:center;gap:4px}
.fs-footer a:hover{color:var(--fs-fg)}
.fotos-icon{width:14px;height:14px}
.fs-faces{white-space:normal;min-width:60px}
.fs-face{display:inline-flex;flex-direction:column;align-items:center;margin:2px 4px;vertical-align:top;text-decoration:none;color:var(--fs-fg)}
.fs-face-crop{width:32px;height:32px;object-fit:cover;border-radius:50%;border:1px solid var(--fs-border)}
.fs-face-name{font-size:0.7em;color:var(--fs-muted);max-width:56px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-align:center}
a.fs-face:hover .fs-face-name{color:var(--fs-accent)}
@media(max-width:640px){.fs-path{display:none}.fs-date{display:none}}
</style>
</head>
<body>
<article class="fs-node" data-path="${escapeHtml(dirPath)}" data-scanned="${scanned}">
    <header class="fs-header">
        <h1 class="fs-title">${escapeHtml(title)}</h1>
        <div class="fs-meta"><span class="fs-summary">${summary}</span></div>
    </header>
    <table class="fs-table">
        <thead><tr><th></th><th>Name</th><th>People</th><th>Size</th><th>Modified</th><th>Path</th></tr></thead>
        <tbody>
${childRows}${entryRows}
        </tbody>
    </table>
</article>
<footer class="fs-footer">
    <a href="https://fotos.one" target="_blank" rel="noopener">fotos.one</a>
</footer>
</body>
</html>`;
}

// ── File System Access write helpers ───────────────────────────────────

async function getOrCreateDir(
    parent: FileSystemDirectoryHandle,
    name: string
): Promise<FileSystemDirectoryHandle> {
    return parent.getDirectoryHandle(name, { create: true });
}

async function writeFile(
    dirHandle: FileSystemDirectoryHandle,
    name: string,
    data: Blob | string
): Promise<void> {
    const fileHandle = await dirHandle.getFileHandle(name, { create: true });
    const writable = await fileHandle.createWritable();
    await writable.write(data);
    await writable.close();
}

async function fileExists(
    dirHandle: FileSystemDirectoryHandle,
    name: string,
): Promise<boolean> {
    try {
        await dirHandle.getFileHandle(name);
        return true;
    } catch {
        return false;
    }
}

async function uniqueFileName(
    dirHandle: FileSystemDirectoryHandle,
    fileName: string,
): Promise<string> {
    if (!(await fileExists(dirHandle, fileName))) {
        return fileName;
    }

    const dotIndex = fileName.lastIndexOf('.');
    const stem = dotIndex > 0 ? fileName.slice(0, dotIndex) : fileName;
    const ext = dotIndex > 0 ? fileName.slice(dotIndex) : '';

    let index = 1;
    while (true) {
        const candidate = `${stem} (${index})${ext}`;
        if (!(await fileExists(dirHandle, candidate))) {
            return candidate;
        }
        index += 1;
    }
}

function getImportPathParts(file: File): { folders: string[]; fileName: string } {
    const rawRelativePath = typeof (file as { webkitRelativePath?: unknown }).webkitRelativePath === 'string'
        ? String((file as { webkitRelativePath?: string }).webkitRelativePath)
        : '';
    const parts = rawRelativePath.split('/').filter(Boolean);
    if (parts.length <= 1) {
        return {
            folders: [],
            fileName: file.name,
        };
    }

    return {
        // Drop the user-selected root folder name so imports land directly in the destination.
        folders: parts.slice(1, -1),
        fileName: parts[parts.length - 1] || file.name,
    };
}

export async function copyFilesToDirectory(
    rootHandle: FileSystemDirectoryHandle,
    fileList: FileList | readonly File[],
): Promise<number> {
    let copied = 0;
    const selectedFiles = Array.from(fileList);
    for (let index = 0; index < selectedFiles.length; index++) {
        const file = selectedFiles[index];
        if (!isImportableMediaFile(file)) {
            continue;
        }

        const { folders, fileName } = getImportPathParts(file);
        let dirHandle = rootHandle;
        for (let folderIndex = 0; folderIndex < folders.length; folderIndex++) {
            dirHandle = await getOrCreateDir(dirHandle, folders[folderIndex]);
        }

        const outputFileName = await uniqueFileName(dirHandle, fileName);
        await writeFile(dirHandle, outputFileName, file);
        copied += 1;
    }

    return copied;
}

async function loadPreservedIndexAttrs(
    oneDir: FileSystemDirectoryHandle,
): Promise<PreservedAttrsByHash> {
    try {
        const indexHandle = await oneDir.getFileHandle('index.html');
        const file = await indexHandle.getFile();
        const html = await file.text();
        const doc = new DOMParser().parseFromString(html, 'text/html');
        const preserved = new Map<string, Record<string, string>>();

        for (const row of doc.querySelectorAll<HTMLTableRowElement>('tr.fs-entry')) {
            const contentHash = row.getAttribute('data-content-hash') ?? row.getAttribute('data-hash');
            if (!contentHash) {
                continue;
            }

            const attrs: Record<string, string> = {};
            for (const attrName of row.getAttributeNames()) {
                if (!attrName.startsWith('data-face-') && !attrName.startsWith('data-semantic-')) {
                    continue;
                }

                const value = row.getAttribute(attrName);
                if (value !== null) {
                    attrs[attrName.slice('data-'.length)] = value;
                }
            }

            if (Object.keys(attrs).length > 0) {
                preserved.set(contentHash, attrs);
            }
        }

        return preserved;
    } catch (cause) {
        if (cause instanceof DOMException && cause.name === 'NotFoundError') return new Map();
        throw cause;
    }
}

// ── Main ingest ────────────────────────────────────────────────────────

const FACES_DIR = 'faces';

export interface IngestProgress {
    phase: 'scanning' | 'processing' | 'preparing-faces' | 'faces' | 'preparing-semantic' | 'semantic' | 'writing' | 'done';
    current: number;
    total: number;
    fileName?: string;
    statusLabel?: string;
}

export interface FaceWorkerHandle {
    analyze(imageBlob: Blob, imageId: string): Promise<{
        dataAttrs: Record<string, string>;
        cropBlobs: Array<{ name: string; blob: Blob }>;
    }>;
}

export interface IngestedEntry {
    name: string;
    size: number;
    mtime: number;
    mime: string;
    contentHash: string;
    relPath: string;
    sourcePath: string;
    data: Record<string, string>;
    scannedAt: string;
}

export interface IngestDirectoryOptions {
    signal?: AbortSignal;
    onEntries?: (entries: IngestedEntry[]) => void;
    batchSize?: number;
}

/**
 * Ingest a directory: scan for media, extract metadata, generate static posters,
 * write one/index.html per directory.
 *
 * Requires the directory to be opened with `mode: 'readwrite'`.
 */
export async function ingestDirectory(
    rootHandle: FileSystemDirectoryHandle,
    onProgress?: (p: IngestProgress) => void,
    faceWorker?: FaceWorkerHandle,
    options?: IngestDirectoryOptions,
): Promise<number> {
    const signal = options?.signal;
    const onEntries = options?.onEntries;
    const batchSize = Math.max(1, options?.batchSize ?? 20);
    const firstBatchSize = Math.min(batchSize, 6);
    let emittedFirstBatch = false;

    // Phase 1: Scan
    onProgress?.({ phase: 'scanning', current: 0, total: 0 });
    const buckets: DirBucket[] = [];
    await scanDirectory(rootHandle, '', buckets, signal);
    if (signal?.aborted) return 0;

    const totalImages = buckets.reduce((n, b) => n + b.images.length, 0);
    if (totalImages === 0) return 0;

    // Phase 2: Process each directory bucket
    let processed = 0;

    for (const bucket of buckets) {
        if (signal?.aborted) return processed;
        const oneDir = await getOrCreateDir(bucket.dirHandle, ONE_DIR);
        const thumbsDir = await getOrCreateDir(oneDir, THUMBS_DIR);
        const preservedIndexAttrs = await loadPreservedIndexAttrs(oneDir);
        const scannedAtMs = Date.now();
        const scannedAtIso = new Date(scannedAtMs).toISOString();

        const entries: FsEntry[] = [];
        let pendingBatch: IngestedEntry[] = [];

        const flushPendingBatch = () => {
            if (!onEntries || pendingBatch.length === 0) return;
            const batch = pendingBatch;
            pendingBatch = [];
            emittedFirstBatch = true;
            onEntries(batch);
        };

        for (const img of bucket.images) {
            if (signal?.aborted) return processed;
            processed += 1;
            onProgress?.({
                phase: 'processing',
                current: processed,
                total: totalImages,
                fileName: img.name,
            });

            const data: Record<string, string> = {};

            // Content hash
            const bytes = new Uint8Array(await img.file.arrayBuffer());
            if (signal?.aborted) return processed;
            const normalized = normalizeImageBytesForContentHash(bytes);
            const contentHash = await sha256(normalized.slice());
            data['content-hash'] = contentHash;

            // EXIF
            const exif: ExifData = getMediaPlaybackKind(img.name, img.mime) === 'video' ? {} : await extractExif(img.file);
            if (exif.date) data['exif-date'] = exif.date;
            if (exif.camera) data['exif-camera'] = exif.camera;
            if (exif.lens) data['exif-lens'] = exif.lens;
            if (exif.focalLength) data['exif-focal'] = exif.focalLength;
            if (exif.aperture) data['exif-aperture'] = exif.aperture;
            if (exif.shutter) data['exif-shutter'] = exif.shutter;
            if (exif.iso) data['exif-iso'] = String(exif.iso);
            if (exif.gps) data['exif-gps'] = `${exif.gps.lat},${exif.gps.lon}`;
            if (exif.width) data['exif-width'] = String(exif.width);
            if (exif.height) data['exif-height'] = String(exif.height);

            // Stream ID
            const streamId = await computeStreamId(contentHash, exif.date, img.mime);
            data['stream-id'] = streamId;

            let preserved = preservedIndexAttrs.get(contentHash);
            if (!preserved && preservedIndexAttrs.size && hasLegacyRawImageHash(bytes, normalized)) {
                preserved = preservedIndexAttrs.get(await sha256(bytes));
            }
            if (preserved) {
                Object.assign(data, preserved);
            }

            // Thumbnail
            try {
                const thumbBlob = await generateThumbBlob(img.file);
                if (signal?.aborted) return processed;
                const thumbName = `${streamId.slice(0, 8)}.jpg`;
                await writeFile(thumbsDir, thumbName, thumbBlob);
                data['thumb'] = `${THUMBS_DIR}/${thumbName}`;
            } catch (err) {
                console.warn(`Thumbnail failed for ${img.name}:`, err);
            }

            // Face detection + recognition (optional; background pass handles faces after ingest)
            if (faceWorker && data['face-count'] === undefined && getMediaPlaybackKind(img.name, img.mime) !== 'video') {
                onProgress?.({
                    phase: 'faces',
                    current: processed,
                    total: totalImages,
                    fileName: img.name,
                });
                try {
                    const facesDir = await getOrCreateDir(oneDir, FACES_DIR);
                    const result = await faceWorker.analyze(img.file, streamId);
                    // Merge face data attributes
                    for (const [key, value] of Object.entries(result.dataAttrs)) {
                        data[key] = value;
                    }
                    // Write crop blobs
                    for (const crop of result.cropBlobs) {
                        const cropName = crop.name.split('/').pop()!;
                        await writeFile(facesDir, cropName, crop.blob);
                    }
                } catch (err) {
                    console.warn(`Face detection failed for ${img.name}:`, err);
                }
            }

            entries.push({
                name: img.name,
                size: img.file.size,
                mtime: img.file.lastModified,
                mime: img.mime,
                contentHash,
                path: img.relPath,
                data,
            });

            if (onEntries) {
                pendingBatch.push({
                    name: img.name,
                    size: img.file.size,
                    mtime: img.file.lastModified,
                    mime: img.mime,
                    contentHash,
                    relPath: bucket.relPath,
                    sourcePath: img.relPath,
                    data: { ...data },
                    scannedAt: scannedAtIso,
                });
                const flushThreshold = emittedFirstBatch ? batchSize : firstBatchSize;
                if (pendingBatch.length >= flushThreshold) {
                    flushPendingBatch();
                }
            }
        }

        if (signal?.aborted) return processed;
        flushPendingBatch();

        // Phase 3: Write one/index.html
        onProgress?.({
            phase: 'writing',
            current: processed,
            total: totalImages,
        });

        const html = renderIndexHtml(
            bucket.relPath || '.',
            entries,
            bucket.children.filter(c => buckets.some(b =>
                b.relPath === (bucket.relPath ? `${bucket.relPath}/${c}` : c)
            )),
            scannedAtMs
        );

        await writeFile(oneDir, 'index.html', html);
    }

    if (signal?.aborted) return processed;
    onProgress?.({ phase: 'done', current: totalImages, total: totalImages });
    return totalImages;
}

// ── Mobile ingest (in-memory, no one/ write) ──────────────────────────

export interface MobilePhotoEntry {
    hash: string;
    name: string;
    managed: 'metadata';
    sourcePath: string;
    folderPath?: string;
    mimeType?: string;
    /** Object URL for thumbnail */
    thumb?: string;
    /** Object URL for the original media */
    objectUrl: string;
    tags: string[];
    capturedAt?: string;
    updatedAt?: string;
    exif?: ExifData;
    addedAt: string;
    size: number;
}

/**
 * Ingest a FileList (from <input type="file">) in-memory.
 * Returns PhotoEntry-compatible objects with object URLs for display.
 * No filesystem writes — works on mobile browsers without FSA API.
 */
export async function ingestFiles(
    fileList: FileList | readonly File[],
    onProgress?: (p: IngestProgress) => void
): Promise<MobilePhotoEntry[]> {
    const files: File[] = [];
    const selectedFiles = Array.from(fileList);
    for (let i = 0; i < selectedFiles.length; i++) {
        const f = selectedFiles[i];
        if (isImportableMediaFile(f)) {
            files.push(f);
        }
    }

    if (files.length === 0) return [];

    const entries: MobilePhotoEntry[] = [];

    for (let i = 0; i < files.length; i++) {
        const file = files[i];
        onProgress?.({
            phase: 'processing',
            current: i + 1,
            total: files.length,
            fileName: file.name,
        });

        const contentHash = await hashImageFile(file);
        const exif: ExifData = getMediaPlaybackKind(file.name, file.type) === 'video' ? {} : await extractExif(file);
        const relPath = (file as any).webkitRelativePath || file.name;
        const folder = relPath.includes('/') ? relPath.split('/').slice(1, -1).join('/') : '';

        // Generate thumbnail as object URL
        let thumb: string | undefined;
        try {
            const thumbBlob = await generateThumbBlob(file);
            thumb = URL.createObjectURL(thumbBlob);
        } catch { /* skip */ }

        entries.push({
            hash: contentHash,
            name: file.name,
            managed: 'metadata',
            sourcePath: relPath,
            folderPath: folder || undefined,
            mimeType: getMediaMimeType(file.name, file.type),
            thumb,
            objectUrl: URL.createObjectURL(file),
            tags: folder ? [folder.split('/')[0]] : [],
            capturedAt: exif.date ?? new Date(file.lastModified).toISOString(),
            updatedAt: new Date(file.lastModified).toISOString(),
            exif: Object.keys(exif).length > 0 ? exif : undefined,
            addedAt: exif.date ?? new Date(file.lastModified).toISOString(),
            size: file.size,
        });
    }

    onProgress?.({ phase: 'done', current: files.length, total: files.length });
    return entries;
}
