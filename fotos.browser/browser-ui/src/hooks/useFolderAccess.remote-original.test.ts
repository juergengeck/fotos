import '@refinio/one.core/lib/system/load-nodejs.js';
import {File as NodeFile} from 'node:buffer';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import type {PhotoEntry} from '@/types/fotos';
import type {FotosEntry} from '@refinio/fotos.core';
import {hashImageBytes} from '../../../../fotos.core/src/ingest/hash.js';

const runtime = vi.hoisted(() => ({
    receive: undefined as undefined | ((entry: unknown) => void),
    committed: undefined as undefined | ((entries: Array<{sourcePath?: string}>) => void),
    getObject: vi.fn(), readBlob: vi.fn(), readVersionHead: vi.fn(), generate: vi.fn(), extract: vi.fn(), persisted: new Map<string, Blob>(),
    localHandle: null as unknown,
    rootRefCreated: false,
    refs: [] as Array<{current: unknown}>,
    thumbnail: 'blob:thumbnail-only',
}));
vi.mock('react', () => ({
    useState: (initial: unknown) => {
        let current = typeof initial === 'function' ? initial() : initial;
        return [current, (next: unknown) => {
            current = typeof next === 'function' ? next(current) : next;
            if (Array.isArray(current) && current.length && current[0].hash) runtime.committed?.(current);
        }];
    },
    useRef: (initial: unknown) => {
        if (!runtime.rootRefCreated) {
            runtime.rootRefCreated = true;
            const ref = {current: runtime.localHandle};
            runtime.refs.push(ref);
            return ref;
        }
        // Device folder/share-target restoration has already run in this focused fixture.
        const ref = {current: initial === false ? true : initial};
        runtime.refs.push(ref);
        return ref;
    },
    useCallback: (value: unknown) => value,
    useMemo: (factory: () => unknown) => factory(),
    // Execute subscription/projection effects; keep resource cleanup registered.
    useEffect: (effect: () => void, dependencies: unknown[]) => {if (dependencies.length) effect();},
}));
vi.mock('@/lib/fotos-sync', () => ({
    syncPhotosToOneCore: vi.fn(),
    listenForFotosUpdates: (receive: (entry: unknown) => void) => {runtime.receive = receive; return () => {};},
    extractThumbUrlFromEntry: runtime.extract,
}));
vi.mock('@/lib/photoMetadata', () => ({
    compactPhotoEntryVersionHistory: vi.fn(async () => true),
    persistPhotoMetadataEdit: vi.fn(async (photo: PhotoEntry) => ({photo, entryHash: null})),
    restorePhotoEntryVersion: vi.fn(async (photo: PhotoEntry) => ({photo, entryHash: 'restored-hash'})),
}));
vi.mock('@/lib/mediaThumbnail', () => ({generateMediaThumbnail: runtime.generate}));
vi.mock('@/lib/galleryThumbnailCache', () => ({
    readGalleryThumbnail: async (key: string) => runtime.persisted.get(key) ?? null,
    storeGalleryThumbnail: async (key: string, value: Blob) => {runtime.persisted.set(key, value);},
}));
vi.mock('@/lib/analysis-variants', () => ({extractRemoteAnalysis: async () => ({})}));
vi.mock('@/lib/platform', () => ({isMobile: () => false}));
vi.mock('@/lib/hangTrace', () => ({traceHang: vi.fn()}));
vi.mock('@/workers/face.worker.ts?worker&url', () => ({default: 'face-worker'}));
vi.mock('@/workers/semantic.worker.ts?worker&url', () => ({default: 'semantic-worker'}));
vi.mock('@refinio/one.core/lib/util/object.js', () => ({calculateIdHashOfObj: async () => 'entry-id'}));
vi.mock('@refinio/one.core/lib/storage-unversioned-objects.js', () => ({getObject: runtime.getObject}));
vi.mock('@refinio/one.core/lib/storage-versioned-objects.js', () => ({getObjectByIdHash: runtime.readVersionHead, storeVersionedObject: vi.fn()}));
vi.mock('@refinio/one.core/lib/storage-blob.js', () => ({readBlobAsArrayBuffer: runtime.readBlob, storeArrayBufferAsBlob: vi.fn()}));

import {useFolderAccess} from './useFolderAccess';

// The original has valid JPEG boundaries and deliberately differs from the thumbnail BLOB.
const originalBytes = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x11, 0x22, 0xff, 0xd9]);
const thumbnailBytes = Uint8Array.from([0xff, 0xd8, 0x77, 0xff, 0xd9]);

async function entryFixture(): Promise<FotosEntry> {
    return {$type$: 'FotosEntry', contentHash: await hashImageBytes(originalBytes), streamId: 'native-entry',
        mime: 'image/jpeg', size: originalBytes.length, sourcePath: 'Native/Gecko-original.jpg', thumb: 'thumb-blob',
        variants: new Set(['thumb-variant', 'original-variant'])} as unknown as FotosEntry;
}

function open(options: {receivedEntries?: FotosEntry[]} = {}) {
    const committed = new Promise<Array<{sourcePath?: string}>>(resolve => {runtime.committed = resolve;});
    const access = useFolderAccess(options);
    return {access, committed};
}

async function receive(entry: FotosEntry) {
    const test = open();
    runtime.receive!(entry);
    const [photo] = await test.committed;
    return {...test, photo};
}

describe('remote Fotos originals', () => {
    afterEach(() => vi.unstubAllGlobals());
    beforeEach(() => {
        vi.clearAllMocks();
        runtime.persisted.clear();
        runtime.rootRefCreated = false;
        runtime.refs = [];
        runtime.localHandle = null;
        runtime.thumbnail = 'blob:thumbnail-only';
        runtime.extract.mockImplementation(async () => runtime.thumbnail);
        vi.stubGlobal('File', NodeFile);
        runtime.getObject.mockImplementation(async hash => hash === 'original-variant'
            ? {$type$: 'FotosMediaVariant', role: 'original', contentHash: await hashImageBytes(originalBytes), blob: 'original-blob'}
            : {$type$: 'FotosMediaVariant', role: 'thumbnail', contentHash: await hashImageBytes(originalBytes), blob: 'thumb-blob'});
        runtime.readBlob.mockImplementation(async hash => (hash === 'original-blob' ? originalBytes : thumbnailBytes).slice().buffer);
        runtime.readVersionHead.mockRejectedValue(new Error('Version heads must not be sampled'));
    });

    it('admits references without reading thumbnail bytes, then reuses lazy reads across remounts and preview aliases', async () => {
        const entry = await entryFixture();
        const test = await receive(entry);
        expect(runtime.extract).not.toHaveBeenCalled();
        expect(runtime.readBlob).not.toHaveBeenCalled();
        expect((test.photo as PhotoEntry).contentHash).toBe(entry.contentHash);
        expect((test.photo as PhotoEntry).thumb).toBe(`remote-thumb:${entry.thumb}`);
        expect(await test.access.getThumbUrl(test.photo as PhotoEntry)).toBe('blob:thumbnail-only');
        expect(await test.access.getThumbUrl({...test.photo} as PhotoEntry)).toBe('blob:thumbnail-only');
        expect(await test.access.getFileUrl(test.photo.sourcePath!)).toBe('blob:thumbnail-only');
        expect(runtime.extract).toHaveBeenCalledExactlyOnceWith(entry);
    });
    it('supersedes a warm remote thumbnail when a different exact thumbnail reference arrives', async () => {
        const entry = await entryFixture();
        const test = await receive(entry);
        await test.access.getThumbUrl(test.photo as PhotoEntry);
        const revoke = vi.spyOn(URL, 'revokeObjectURL');
        try {
            const nextEntry = {...entry, thumb: 'new-thumbnail'} as FotosEntry;
            const updated = new Promise<Array<{sourcePath?: string}>>(resolve => {runtime.committed = resolve;});
            runtime.receive!(nextEntry);
            const [nextPhoto] = await updated;
            runtime.thumbnail = 'blob:new-thumbnail';
            expect(await test.access.getThumbUrl(test.photo as PhotoEntry)).toBeNull();
            expect(await test.access.getThumbUrl(nextPhoto as PhotoEntry)).toBe('blob:new-thumbnail');
            expect(await test.access.getFileUrl(test.photo.sourcePath!)).toBe('blob:new-thumbnail');
            expect(revoke).toHaveBeenCalledWith('blob:thumbnail-only');
            expect(runtime.extract).toHaveBeenLastCalledWith(nextEntry);
        } finally {revoke.mockRestore();}
    });
    it('revokes an async thumbnail result superseded by a newer admitted snapshot', async () => {
        const entry = await entryFixture();
        const test = await receive(entry);
        let complete!: (url: string) => void;
        runtime.extract.mockImplementationOnce(() => new Promise(resolve => {complete = resolve;}));
        const pending = test.access.getThumbUrl(test.photo as PhotoEntry);
        const updated = new Promise<Array<{sourcePath?: string}>>(resolve => {runtime.committed = resolve;});
        runtime.receive!({...entry, thumb: 'new-thumbnail'});
        await updated;
        const revoke = vi.spyOn(URL, 'revokeObjectURL');
        try {
            complete('blob:stale');
            expect(await pending).toBeNull();
            expect(revoke).toHaveBeenCalledWith('blob:stale');
        } finally {revoke.mockRestore();}
    });
    it('retries exact late thumbnail arrival and rejects a mutated admission even on warm hits', async () => {
        const entry = await entryFixture();
        const test = await receive(entry);
        runtime.extract.mockResolvedValueOnce(null);
        runtime.readBlob.mockRejectedValueOnce(new Error('Original not here yet'));
        expect(await test.access.getThumbUrl(test.photo as PhotoEntry)).toBeNull();
        expect(await test.access.getThumbUrl(test.photo as PhotoEntry)).toBe('blob:thumbnail-only');
        const warm = test.access.getThumbUrl(test.photo as PhotoEntry);
        const warmPreview = test.access.getFileUrl(test.photo.sourcePath!);
        entry.thumb = 'different-thumbnail' as FotosEntry['thumb'];
        expect(await warm).toBeNull();
        await expect(warmPreview).rejects.toThrow('admission changed');
        expect(await test.access.getThumbUrl(test.photo as PhotoEntry)).toBeNull();
        expect(runtime.extract).toHaveBeenCalledTimes(2);
    });

    it('uses the exact scoped manifest for live retry events and rejects revoked warm access', async () => {
        const entry = await entryFixture();
        const test = open({receivedEntries: [entry]});
        const [photo] = await test.committed;
        const retried = new Promise<Array<{sourcePath?: string}>>(resolve => {runtime.committed = resolve;});
        runtime.receive!({...entry, thumb: 'unscoped-head-thumbnail'});
        const [retriedPhoto] = await retried;
        expect((retriedPhoto as PhotoEntry).thumb).toBe(`remote-thumb:${entry.thumb}`);
        expect(runtime.extract).not.toHaveBeenCalled();
        expect(await test.access.getThumbUrl(photo as PhotoEntry)).toBe('blob:thumbnail-only');
        expect(runtime.extract).toHaveBeenCalledExactlyOnceWith(entry);
        const warm = test.access.getThumbUrl(photo as PhotoEntry);
        const preview = test.access.getFileUrl(photo.sourcePath!);
        const scope = runtime.refs.find(ref => ref.current instanceof Map && ref.current.get(entry.contentHash) === entry)!;
        (scope.current as Map<string, FotosEntry>).clear();
        expect(await warm).toBeNull();
        await expect(preview).rejects.toThrow();
        expect(await test.access.getThumbUrl(photo as PhotoEntry)).toBeNull();
        await expect(test.access.readFile(photo.sourcePath!)).rejects.toThrow('no matching admitted entry');
        expect(runtime.readBlob).not.toHaveBeenCalled();
    });

    it('exports original JPEG BLOB bytes from the arriving exact entry before any version backfill', async () => {
        const entry = await entryFixture();
        const test = await receive(entry);
        const file = await test.access.readFile(test.photo.sourcePath!);
        expect(file.name).toBe('Gecko-original.jpg');
        expect(file.type).toBe(entry.mime);
        expect(new Uint8Array(await file.arrayBuffer())).toEqual(originalBytes);
        expect(new Uint8Array(await file.arrayBuffer())).not.toEqual(thumbnailBytes);
        expect(runtime.readBlob).toHaveBeenCalledExactlyOnceWith('original-blob');
        expect(runtime.readVersionHead).not.toHaveBeenCalled();
    });

    it('rebuilds exact original bindings through admitted received manifest entries on reopen', async () => {
        const entry = await entryFixture();
        const test = open({receivedEntries: [entry]});
        const [photo] = await test.committed;
        expect(new Uint8Array(await (await test.access.readFile(photo.sourcePath!)).arrayBuffer())).toEqual(originalBytes);
        expect(runtime.readVersionHead).not.toHaveBeenCalled();
    });

    it('retains original export even when no thumbnail has arrived', async () => {
        runtime.thumbnail = '';
        const entry = await entryFixture();
        const test = await receive(entry);
        expect(test.photo.sourcePath).toBe(`remote:${entry.contentHash}`);
        expect(new Uint8Array(await (await test.access.readFile(test.photo.sourcePath!)).arrayBuffer())).toEqual(originalBytes);
    });

    it('generates a missing remote thumbnail from the admitted exact original and reuses it', async () => {
        runtime.thumbnail = '';
        runtime.generate.mockResolvedValue(new Blob(['derived thumbnail']));
        const createUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:derived');
        try {
            const test = await receive(await entryFixture());
            expect(await test.access.getThumbUrl(test.photo as PhotoEntry)).toBe('blob:derived');
            expect(await test.access.getThumbUrl({...test.photo} as PhotoEntry)).toBe('blob:derived');
            expect(runtime.generate).toHaveBeenCalledOnce();
            expect(runtime.readBlob).toHaveBeenCalledExactlyOnceWith('original-blob');
            expect(runtime.readVersionHead).not.toHaveBeenCalled();
            expect(runtime.persisted.size).toBe(1);
            const reopened = open({receivedEntries: [await entryFixture()]});
            const [reopenedPhoto] = await reopened.committed;
            expect(await reopened.access.getThumbUrl(reopenedPhoto as PhotoEntry)).toBe('blob:derived');
            expect(runtime.generate).toHaveBeenCalledOnce();
            expect(runtime.readBlob).toHaveBeenCalledOnce();
            runtime.thumbnail = 'blob:arrived';
            expect(await reopened.access.getThumbUrl(reopenedPhoto as PhotoEntry)).toBe('blob:arrived');
            expect(runtime.generate).toHaveBeenCalledOnce();
        } finally {createUrl.mockRestore();}
    });

    it('rejects malformed remote paths and hashes without an admitted binding', async () => {
        const {access} = open();
        await expect(access.readFile('remote:../original.jpg')).rejects.toThrow('Invalid remote Fotos source path');
        await expect(access.readFile(`remote:${'a'.repeat(64)}/extra`)).rejects.toThrow('Invalid remote Fotos source path');
        await expect(access.readFile(`remote:${'a'.repeat(64)}`)).rejects.toThrow('no matching admitted entry');
        expect(runtime.readBlob).not.toHaveBeenCalled();
    });

    it('rejects a remote binding whose exact entry no longer matches its content hash', async () => {
        const entry = await entryFixture();
        const test = await receive(entry);
        entry.contentHash = 'a'.repeat(64);
        await expect(test.access.readFile(test.photo.sourcePath!)).rejects.toThrow('no matching admitted entry');
        expect(runtime.readBlob).not.toHaveBeenCalled();
    });

    it('rejects corrupt original bytes through the canonical original reader', async () => {
        const entry = await entryFixture();
        const test = await receive(entry);
        runtime.readBlob.mockResolvedValueOnce(new Uint8Array(originalBytes.length).buffer);
        await expect(test.access.readFile(test.photo.sourcePath!)).rejects.toThrow('original content hash mismatch');
    });

    it('requires the matching entry filename and MIME type rather than guessing export metadata', async () => {
        for (const patch of [{sourcePath: undefined}, {mime: ''}]) {
            runtime.rootRefCreated = false;
            const test = await receive({...await entryFixture(), ...patch});
            await expect(test.access.readFile(test.photo.sourcePath!)).rejects.toThrow('missing its filename or MIME type');
        }
        expect(runtime.readBlob).not.toHaveBeenCalled();
    });

    it('preserves local folder file reads', async () => {
        const localFile = new NodeFile([originalBytes], 'local.jpg', {type: 'image/jpeg'});
        const getFileHandle = vi.fn(async () => ({getFile: async () => localFile}));
        runtime.localHandle = {getDirectoryHandle: vi.fn(), getFileHandle};
        const {access} = open();
        expect(await access.readFile('local.jpg')).toBe(localFile);
        expect(getFileHandle).toHaveBeenCalledWith('local.jpg');
        expect(runtime.readBlob).not.toHaveBeenCalled();
    });
});
