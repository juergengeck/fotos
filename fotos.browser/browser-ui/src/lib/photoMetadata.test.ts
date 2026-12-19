import {beforeEach, describe, expect, it, vi} from 'vitest';
import type {FotosEntry, FotosMediaVariant} from '@refinio/fotos.core';
import type {PhotoEntry} from '@/types/fotos';

const {
    compactVersionHeadToCurrentMock,
    getObjectByIdHashMock,
    getVersionsNodesMock,
    getVersionsNodeHashesMock,
    storeVersionedObjectMock,
    getObjectMock,
    getObjectWithTypeMock,
    readBlobAsArrayBufferMock,
    existsMock,
    getInstanceOwnerIdHashMock,
    calculateIdHashOfObjMock,
    addEntryToManifestMock,
} = vi.hoisted(() => ({
    compactVersionHeadToCurrentMock: vi.fn(async () => 'edge-hash'),
    getObjectByIdHashMock: vi.fn(),
    getVersionsNodesMock: vi.fn(),
    getVersionsNodeHashesMock: vi.fn(),
    storeVersionedObjectMock: vi.fn(async (obj: Record<string, unknown>) => ({
        hash: `stored-${String(obj.updatedAt ?? 'hash')}`,
        idHash: 'entry-id-hash',
        obj,
        status: 'new',
    })),
    getObjectMock: vi.fn(),
    getObjectWithTypeMock: vi.fn(),
    readBlobAsArrayBufferMock: vi.fn(),
    existsMock: vi.fn(async () => true),
    getInstanceOwnerIdHashMock: vi.fn<() => string | null>(() => 'owner-id-hash'),
    calculateIdHashOfObjMock: vi.fn(async () => 'entry-id-hash'),
    addEntryToManifestMock: vi.fn(async () => undefined),
}));

vi.mock('@refinio/one.core/lib/storage-versioned-objects.js', () => ({
    compactVersionHeadToCurrent: compactVersionHeadToCurrentMock,
    getObjectByIdHash: getObjectByIdHashMock,
    getVersionsNodes: getVersionsNodesMock,
    getVersionsNodeHashes: getVersionsNodeHashesMock,
    storeVersionedObject: storeVersionedObjectMock,
}));

vi.mock('@refinio/one.core/lib/storage-unversioned-objects.js', () => ({
    getObject: getObjectMock,
    getObjectWithType: getObjectWithTypeMock,
}));

vi.mock('@refinio/one.core/lib/storage-blob.js', () => ({
    readBlobAsArrayBuffer: readBlobAsArrayBufferMock,
}));

vi.mock('@refinio/one.core/lib/system/storage-base.js', () => ({
    exists: existsMock,
}));

vi.mock('@refinio/one.core/lib/instance.js', () => ({
    getInstanceOwnerIdHash: getInstanceOwnerIdHashMock,
}));

vi.mock('@refinio/one.core/lib/util/object.js', () => ({
    calculateIdHashOfObj: calculateIdHashOfObjMock,
}));

vi.mock('./fotos-manifest.js', () => ({
    addEntryToManifest: addEntryToManifestMock,
}));

import {
    applyPhotoMetadataPatchToPhotoEntry,
    compactPhotoEntryVersionHistory,
    describeVersionChanges,
    formatByteSize,
    loadPhotoContentVersions,
    normalizePhotoTags,
    persistPhotoMetadataEdit,
    restorePhotoEntryVersion,
    type PhotoEntryVersionSnapshot,
} from './photoMetadata.js';

function makePhoto(overrides: Partial<PhotoEntry> = {}): PhotoEntry {
    return {
        hash: 'a'.repeat(64),
        contentHash: 'a'.repeat(64),
        name: 'IMG_0001.jpg',
        managed: 'metadata',
        sourcePath: 'trips/IMG_0001.jpg',
        folderPath: 'trips',
        mimeType: 'image/jpeg',
        tags: ['trips'],
        capturedAt: '2025-10-29T16:02:00.000Z',
        updatedAt: '2025-10-29T16:05:00.000Z',
        addedAt: '2025-10-29T16:02:00.000Z',
        size: 1_536_000,
        exif: {
            width: 2406,
            height: 888,
            camera: 'Fujifilm X-T5',
        },
        ...overrides,
    };
}

describe('photoMetadata', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        getInstanceOwnerIdHashMock.mockReturnValue('owner-id-hash');
        existsMock.mockResolvedValue(true);
    });

    it('normalizes tags case-insensitively and formats byte sizes', () => {
        expect(normalizePhotoTags(['  Summer  ', 'summer', '  Alps   Trip ', ''])).toEqual([
            'Summer',
            'Alps Trip',
        ]);
        expect(formatByteSize(0)).toBe('0 B');
        expect(formatByteSize(512)).toBe('512 B');
        expect(formatByteSize(1536)).toBe('1.5 KB');
        expect(formatByteSize(2_621_440)).toBe('2.5 MB');
    });

    it('applies metadata patches while preserving read-only dimensions and clearing nulled fields', () => {
        const photo = makePhoto();
        const updated = applyPhotoMetadataPatchToPhotoEntry(photo, {
            name: 'Comic Strip.png',
            favorite: true,
            tags: ['comics', 'peanuts'],
            capturedAt: '2025-10-29T16:02:00.000Z',
            exif: {
                camera: null,
                lens: '35mm f/1.4',
                iso: 400,
                gps: {lat: 52.52, lon: 13.405},
            },
        }, '2026-01-01T00:00:00.000Z');

        expect(updated.name).toBe('Comic Strip.png');
        expect(updated.favorite).toBe(true);
        expect(updated.tags).toEqual(['comics', 'peanuts']);
        expect(updated.exif).toEqual({
            width: 2406,
            height: 888,
            lens: '35mm f/1.4',
            iso: 400,
            gps: {lat: 52.52, lon: 13.405},
        });
    });

    it('compacts version history by default on metadata edits and keeps history when enabled', async () => {
        const baseEntry: FotosEntry = {
            $type$: 'FotosEntry',
            contentHash: 'a'.repeat(64),
            streamId: 'a'.repeat(64),
            mime: 'image/jpeg',
            size: 1_536_000,
            exifWidth: 2406,
            exifHeight: 888,
        };
        getObjectByIdHashMock.mockResolvedValue({hash: 'v1-hash', idHash: 'entry-id-hash', obj: baseEntry});

        await persistPhotoMetadataEdit(makePhoto(), {favorite: true, tags: ['comics']});
        expect(storeVersionedObjectMock).toHaveBeenCalledOnce();
        expect(compactVersionHeadToCurrentMock).toHaveBeenCalledWith('entry-id-hash');
        expect(addEntryToManifestMock).toHaveBeenCalledOnce();

        vi.clearAllMocks();
        getObjectByIdHashMock.mockResolvedValue({hash: 'v1-hash', idHash: 'entry-id-hash', obj: baseEntry});

        await persistPhotoMetadataEdit(
            makePhoto(),
            {tags: ['comics', 'peanuts']},
            {keepVersionHistory: true},
        );
        expect(storeVersionedObjectMock).toHaveBeenCalledOnce();
        expect(compactVersionHeadToCurrentMock).not.toHaveBeenCalled();
        expect(addEntryToManifestMock).toHaveBeenCalledOnce();
    });

    it('loads available ONE.core metadata versions (newest first) and media variants', async () => {
        const v1: FotosEntry = {
            $type$: 'FotosEntry',
            contentHash: 'a'.repeat(64),
            streamId: 'a'.repeat(64),
            mime: 'image/jpeg',
            size: 1_536_000,
            originalFilename: 'IMG_0001.jpg',
        };
        const v2: FotosEntry = {
            ...v1,
            favorite: true,
            tags: new Set(['comics']),
            variants: new Set(['var-orig' as any, 'var-preview' as any, 'var-analysis' as any]),
        };
        getVersionsNodesMock.mockResolvedValue([
            {$type$: 'VersionNodeEdge', depth: 0, data: 'v1-hash', creationTime: 1000},
            {$type$: 'VersionNodeChange', depth: 1, data: 'v2-hash', prev: 'node-1', creationTime: 2000},
        ]);
        getVersionsNodeHashesMock.mockResolvedValue(['node-1', 'node-2']);
        getObjectMock.mockImplementation(async (hash: string) => {
            if (hash === 'v1-hash') return v1;
            if (hash === 'v2-hash') return v2;
            throw new Error(`unexpected ${hash}`);
        });
        const variantsByHash: Record<string, FotosMediaVariant> = {
            'var-orig': {
                $type$: 'FotosMediaVariant',
                contentHash: 'a'.repeat(64),
                family: 'entry-id-hash' as any,
                role: 'original',
                mime: 'image/jpeg',
                byteSize: 1_536_000,
                width: 2406,
                height: 888,
                blob: 'blob-orig' as any,
            },
            'var-preview': {
                $type$: 'FotosMediaVariant',
                contentHash: 'b'.repeat(64),
                family: 'entry-id-hash' as any,
                role: 'preview',
                mime: 'image/jpeg',
                byteSize: 210_000,
                width: 1920,
                height: 708,
                blob: 'blob-preview' as any,
            },
            'var-analysis': {
                $type$: 'FotosMediaVariant',
                contentHash: 'c'.repeat(64),
                family: 'entry-id-hash' as any,
                role: 'analysis-output',
                mime: 'application/vnd.fotos.embedding-set',
                label: 'clip-vit-base-patch32',
            },
        };
        getObjectWithTypeMock.mockImplementation(async (hash: string) => variantsByHash[hash]);

        const loaded = await loadPhotoContentVersions(makePhoto());
        expect(loaded.hasOneCoreEntry).toBe(true);
        expect(loaded.entryVersions).toHaveLength(2);
        expect(loaded.entryVersions[0]).toMatchObject({
            entryHash: 'v2-hash',
            isCurrent: true,
            favorite: true,
            tags: ['comics'],
        });
        expect(loaded.entryVersions[1]).toMatchObject({
            entryHash: 'v1-hash',
            isCurrent: false,
            favorite: false,
            tags: [],
        });
        expect(describeVersionChanges(loaded.entryVersions[0], loaded.entryVersions[1])).toEqual([
            'Favorited',
            'Tags',
            'Variants',
        ]);
        expect(loaded.variants.map(v => v.role)).toEqual(['original', 'preview', 'analysis-output']);
        expect(loaded.variants[0].isVisual).toBe(true);
        expect(loaded.variants[2].isVisual).toBe(false);
    });

    it('restores an earlier version and compacts version history on demand', async () => {
        const older: FotosEntry = {
            $type$: 'FotosEntry',
            contentHash: 'a'.repeat(64),
            streamId: 'a'.repeat(64),
            mime: 'image/jpeg',
            size: 1_536_000,
            originalFilename: 'Original Name.jpg',
            tags: new Set(['old-tag']),
        };
        const current: FotosEntry = {
            ...older,
            originalFilename: 'Renamed.jpg',
            variants: new Set(['var-orig' as any]),
        };
        getObjectMock.mockResolvedValue(older);
        getObjectByIdHashMock.mockResolvedValue({hash: 'v2-hash', idHash: 'entry-id-hash', obj: current});

        const restored = await restorePhotoEntryVersion(makePhoto({name: 'Renamed.jpg'}), 'v1-hash', {
            keepVersionHistory: false,
        });
        expect(restored.photo.name).toBe('Original Name.jpg');
        expect(restored.photo.tags).toEqual(['old-tag']);
        expect(compactVersionHeadToCurrentMock).toHaveBeenCalledWith('entry-id-hash');
        expect(addEntryToManifestMock).toHaveBeenCalledOnce();

        vi.clearAllMocks();
        getObjectByIdHashMock.mockResolvedValue({hash: 'v3-hash', idHash: 'entry-id-hash', obj: current});
        expect(await compactPhotoEntryVersionHistory(makePhoto())).toBe(true);
        expect(compactVersionHeadToCurrentMock).toHaveBeenCalledWith('entry-id-hash');
        expect(addEntryToManifestMock).toHaveBeenCalledWith('v3-hash');
    });

    it('falls back to a single local snapshot when ONE.core is not initialized', async () => {
        getInstanceOwnerIdHashMock.mockReturnValue(null);
        const loaded = await loadPhotoContentVersions(makePhoto());
        expect(loaded.hasOneCoreEntry).toBe(false);
        expect(loaded.entryVersions).toHaveLength(1);
        expect(loaded.entryVersions[0].isLocalOnly).toBe(true);
        expect(loaded.variants).toHaveLength(1);
        expect(loaded.variants[0].role).toBe('original');
    });

    it('describes initial version when there is no predecessor', () => {
        const snapshot: PhotoEntryVersionSnapshot = {
            entryHash: 'hash',
            versionNodeHash: null,
            createdAt: null,
            isCurrent: true,
            name: 'photo.jpg',
            favorite: false,
            tags: [],
            variantCount: 0,
            entry: null,
        };
        expect(describeVersionChanges(snapshot, undefined)).toEqual(['Initial version']);
    });
});
