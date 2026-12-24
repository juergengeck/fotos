import type {BLOB} from '@refinio/one.core/lib/recipes.js';
import type {SHA256Hash, SHA256IdHash} from '@refinio/one.core/lib/util/type-checks.js';
import {storeArrayBufferAsBlob} from '@refinio/one.core/lib/storage-blob.js';
import {getObjectByIdHash, storeVersionedObject} from '@refinio/one.core/lib/storage-versioned-objects.js';
import {calculateIdHashOfObj} from '@refinio/one.core/lib/util/object.js';
import {getOwnedFotosManifestId, type FotosEntry, type FotosManifest} from '@refinio/fotos.core';
import type {FotosLiveFeed, LiveIngestSelection} from '@refinio/fotos.core/live-streams';
import {buildFotosEntryFromLiveIngest} from '@refinio/fotos.core/live-stream-ingest';

export interface NativeExportedLiveAsset {
    filePath: string;
    fileUri?: string;
    contentHash: string;
    mime: string;
    byteSize: number;
    capturedAtMs: number;
    durationMs?: number;
    width?: number;
    height?: number;
    thumbnailPath?: string;
    thumbnailUri?: string;
    thumbnailHash?: string;
    thumbnailByteSize?: number;
}

export interface LiveStreamExporter {
    exportStill(feedId: string, timestampMs: number): Promise<NativeExportedLiveAsset>;
    exportClip(feedId: string, startMs?: number, endMs?: number): Promise<NativeExportedLiveAsset>;
}

export interface FotosLiveStreamIngestResult {
    entryHash: SHA256Hash<FotosEntry>;
    entryIdHash: SHA256IdHash<FotosEntry>;
    entry: FotosEntry;
}

export interface FotosLiveStreamIngestDeps {
    getOwnerId: () => string | undefined;
    exporter: LiveStreamExporter;
    readFileBytes?: (fileUriOrPath: string) => Promise<ArrayBuffer>;
    deleteTempFile?: (fileUriOrPath: string) => Promise<void>;
    storeBlob?: (bytes: ArrayBuffer) => Promise<{hash: SHA256Hash<BLOB>}>;
    storeVersioned?: (obj: object) => Promise<{hash: string; idHash: string}>;
    readVersioned?: <T>(idHash: SHA256IdHash<T>) => Promise<T | undefined>;
    calculateIdHash?: (obj: object) => Promise<string>;
    onEntryIngested?: (result: FotosLiveStreamIngestResult) => void;
}

async function defaultReadFileBytes(fileUriOrPath: string): Promise<ArrayBuffer> {
    const uri = fileUriOrPath.startsWith('file://') ? fileUriOrPath : `file://${fileUriOrPath}`;
    const response = await fetch(uri);
    if (!response.ok) {
        throw new Error(`Could not read exported live media file (${response.status})`);
    }
    return await response.arrayBuffer();
}

async function defaultDeleteTempFile(fileUriOrPath: string): Promise<void> {
    try {
        const fsMod = (await import('expo-file-system')) as unknown as {
            File?: new (uri: string) => {delete?: () => void};
        };
        const uri = fileUriOrPath.startsWith('file://') ? fileUriOrPath : `file://${fileUriOrPath}`;
        if (fsMod?.File) {
            new fsMod.File(uri).delete?.();
        }
    } catch {
        // Best-effort temp cleanup.
    }
}

/**
 * Ingests a user-selected still frame, trimmed clip `[startMs, endMs]`, or
 * whole cached live stream from native staging storage into the owner's
 * canonical ONE `FotosManifest` as an immutable content-addressed `FotosEntry`.
 */
export class FotosLiveStreamIngestService {
    constructor(private readonly deps: FotosLiveStreamIngestDeps) {}

    async ingestSelection(
        feed: Pick<FotosLiveFeed, 'feedId' | 'streamId' | 'title' | 'sourceKind' | 'ownerPeerName' | 'capabilities'>,
        selection: LiveIngestSelection,
    ): Promise<FotosLiveStreamIngestResult> {
        const ownerId = this.deps.getOwnerId();
        if (!ownerId) {
            throw new Error('Cannot ingest live stream before Fotos identity is initialized.');
        }

        const exported = selection.kind === 'still'
            ? await this.deps.exporter.exportStill(feed.feedId, selection.timestampMs)
            : selection.kind === 'clip'
                ? await this.deps.exporter.exportClip(feed.feedId, selection.startMs, selection.endMs)
                : await this.deps.exporter.exportClip(feed.feedId, undefined, undefined);

        const readFileBytes = this.deps.readFileBytes ?? defaultReadFileBytes;
        const storeBlob = this.deps.storeBlob ?? (bytes => storeArrayBufferAsBlob(bytes));
        const storeVersioned = this.deps.storeVersioned
            ?? (async (obj: object) => {
                const res = await storeVersionedObject(obj as never);
                return {hash: String(res.hash), idHash: String(res.idHash)};
            });
        const readVersioned = this.deps.readVersioned
            ?? (async <T>(idHash: SHA256IdHash<T>): Promise<T | undefined> => {
                try {
                    const result = await getObjectByIdHash(idHash as never);
                    return result?.obj as T | undefined;
                } catch {
                    return undefined;
                }
            });
        const calculateIdHash = this.deps.calculateIdHash
            ?? (async (obj: object) => String(await calculateIdHashOfObj(obj as never)));

        const originalBytes = await readFileBytes(exported.fileUri ?? exported.filePath);
        const storedOriginalBlob = await storeBlob(originalBytes);

        let storedThumbBlob: SHA256Hash<BLOB> | undefined;
        if (exported.thumbnailPath || exported.thumbnailUri) {
            const thumbBytes = await readFileBytes(exported.thumbnailUri ?? exported.thumbnailPath!);
            storedThumbBlob = (await storeBlob(thumbBytes)).hash;
        }

        const materialized = buildFotosEntryFromLiveIngest({
            feed,
            selection,
            contentHash: exported.contentHash,
            mime: exported.mime,
            byteSize: exported.byteSize || originalBytes.byteLength,
            capturedAtMs: exported.capturedAtMs,
            durationMs: exported.durationMs,
            width: exported.width,
            height: exported.height,
            originalBlob: storedOriginalBlob.hash,
            ...(exported.thumbnailHash && storedThumbBlob
                ? {
                    thumbnail: {
                        contentHash: exported.thumbnailHash,
                        mime: 'image/jpeg',
                        byteSize: exported.thumbnailByteSize,
                        width: exported.width,
                        height: exported.height,
                        blob: storedThumbBlob,
                    },
                }
                : {}),
        });

        const entryIdHash = (await calculateIdHash({
            $type$: 'FotosEntry',
            contentHash: materialized.entry.contentHash,
        })) as SHA256IdHash<FotosEntry>;

        const originalVariant = materialized.createOriginalVariant(entryIdHash);
        const storedOriginalVariant = await storeVersioned(originalVariant);
        const variantHashes = new Set<string>([storedOriginalVariant.hash]);

        if (materialized.createThumbnailVariant) {
            const thumbVariant = materialized.createThumbnailVariant(
                entryIdHash,
                storedOriginalVariant.idHash as never,
            );
            const storedThumbVariant = await storeVersioned(thumbVariant);
            variantHashes.add(storedThumbVariant.hash);
        }

        const finalEntry: FotosEntry = {
            ...materialized.entry,
            variants: variantHashes as FotosEntry['variants'],
        };
        const storedEntry = await storeVersioned(finalEntry);

        const manifestId = getOwnedFotosManifestId(ownerId);
        const manifestIdHash = (await calculateIdHash({
            $type$: 'FotosManifest',
            id: manifestId,
        })) as SHA256IdHash<FotosManifest>;
        const existingManifest = await readVersioned<FotosManifest>(manifestIdHash);
        const nextEntries = new Set<SHA256Hash<FotosEntry>>(existingManifest?.entries ?? []);
        nextEntries.add(storedEntry.hash as SHA256Hash<FotosEntry>);

        const nextManifest: FotosManifest = {
            $type$: 'FotosManifest',
            id: manifestId,
            entries: nextEntries,
            ...(existingManifest?.authenticityAttestations
                ? {authenticityAttestations: existingManifest.authenticityAttestations}
                : {}),
            ...(existingManifest?.collections ? {collections: existingManifest.collections} : {}),
            ...(existingManifest?.albumBindings ? {albumBindings: existingManifest.albumBindings} : {}),
        };
        await storeVersioned(nextManifest);

        const deleteTemp = this.deps.deleteTempFile ?? defaultDeleteTempFile;
        await deleteTemp(exported.fileUri ?? exported.filePath);
        if (exported.thumbnailUri || exported.thumbnailPath) {
            await deleteTemp(exported.thumbnailUri ?? exported.thumbnailPath!);
        }

        const result: FotosLiveStreamIngestResult = {
            entryHash: storedEntry.hash as SHA256Hash<FotosEntry>,
            entryIdHash: storedEntry.idHash as SHA256IdHash<FotosEntry>,
            entry: finalEntry,
        };
        this.deps.onEntryIngested?.(result);
        return result;
    }
}
