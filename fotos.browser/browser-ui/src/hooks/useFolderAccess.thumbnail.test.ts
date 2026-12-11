// @vitest-environment jsdom
import {beforeEach, afterEach, describe, expect, it, vi} from 'vitest';
import {File as NodeFile} from 'node:buffer';
import {hashImageFile} from '@/lib/browserIngest';
import type {PhotoEntry} from '@/types/fotos';

const hooks = vi.hoisted(() => ({useState: vi.fn(), useRef: vi.fn(), generate: vi.fn(), store: vi.fn(), persisted: new Map<string, Blob>()}));
vi.mock('react', () => ({useState: hooks.useState, useRef: hooks.useRef,
    useCallback: (value: unknown) => value, useMemo: (factory: () => unknown) => factory(), useEffect: () => {}}));
vi.mock('@/lib/mediaThumbnail', () => ({generateMediaThumbnail: hooks.generate}));
vi.mock('@/lib/galleryThumbnailCache', () => ({
    readGalleryThumbnail: async (key: string) => hooks.persisted.get(key) ?? null,
    storeGalleryThumbnail: hooks.store,
}));
vi.mock('@/lib/fotos-sync', () => ({syncPhotosToOneCore: vi.fn(), listenForFotosUpdates: vi.fn(), extractThumbUrlFromEntry: vi.fn()}));
vi.mock('@/lib/analysis-variants', () => ({extractRemoteAnalysis: vi.fn(async () => ({}))}));
vi.mock('@/lib/platform', () => ({isMobile: () => false}));
vi.mock('@/lib/hangTrace', () => ({traceHang: vi.fn()}));
vi.mock('@/workers/face.worker.ts?worker&url', () => ({default: 'face-worker'}));
vi.mock('@/workers/semantic.worker.ts?worker&url', () => ({default: 'semantic-worker'}));
import {useFolderAccess} from './useFolderAccess';

async function fixture(options: {thumb?: string; stored?: boolean; denied?: boolean; changed?: boolean; permission?: PermissionState; sourceName?: string} = {}) {
    const source = new NodeFile(['original bytes'], 'photo.jpg') as unknown as File;
    const contentHash = await hashImageFile(source);
    const photo = {hash: 'stream', contentHash, sourcePath: options.sourceName ?? 'photo.jpg', name: 'photo.jpg', managed: 'reference',
        tags: [], addedAt: '2026-01-01', size: source.size, thumb: options.thumb} as PhotoEntry;
    const reads: string[] = [];
    const getFileHandle = vi.fn(async (name: string) => {
        reads.push(name);
        if (name === 'thumb.jpg') {
            if (options.denied) throw new DOMException('Denied', 'NotAllowedError');
            if (!options.stored) throw new DOMException('Missing', 'NotFoundError');
            return {getFile: async () => new Blob(['stored thumbnail'])};
        }
        if (name === 'index.html') return {getFile: async () => ({text: async () =>
            `<table><tr class="fs-entry" data-stream-id="stream" data-content-hash="${contentHash}"></tr></table>`})};
        return {getFile: async () => options.changed ? new NodeFile(['changed'], name) : source};
    });
    const handle = {name: 'library', queryPermission: async () => options.permission ?? 'granted', getFileHandle, getDirectoryHandle: async () => handle} as unknown as FileSystemDirectoryHandle;
    const folder = {id: 'folder', label: 'library', entries: [photo], handle, isCurrent: true};
    const states: unknown[] = [true, true, 'library', [folder], [photo], false, null, null, null, true];
    const cache = new Map<string, string>();
    const entryFolders = new Map([[`${photo.hash}\n${photo.sourcePath}\n${photo.thumb ?? ''}`, 'folder']]);
    const refs: unknown[] = [handle, [folder], [photo], 'folder', entryFolders,
        new Map([[photo.sourcePath!, 'folder']]), cache];
    let stateIndex = 0, refIndex = 0;
    hooks.useState.mockImplementation(initial => [states[stateIndex++] ?? initial, vi.fn()]);
    hooks.useRef.mockImplementation(initial => ({current: refIndex < refs.length ? refs[refIndex++] : initial}));
    return {access: useFolderAccess(), photo, reads, cache, getFileHandle, entryFolders};
}

describe('on-demand browser thumbnails', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        hooks.persisted.clear();
        hooks.store.mockImplementation(async (key: string, value: Blob) => {hooks.persisted.set(key, value);});
        hooks.generate.mockResolvedValue(new Blob(['generated thumbnail']));
        vi.stubGlobal('File', NodeFile);
        vi.stubGlobal('URL', {createObjectURL: vi.fn(() => 'blob:thumbnail'), revokeObjectURL: vi.fn()});
    });
    afterEach(() => vi.unstubAllGlobals());
    it('reuses stored thumbnails and coalesces simultaneous reads', async () => {
        const {access, photo, reads} = await fixture({thumb: 'one/thumb.jpg', stored: true});
        const first = access.getThumbUrl(photo);
        expect(access.getThumbUrl(photo)).toBe(first);
        expect(await first).toBe('blob:thumbnail');
        expect(await access.getThumbUrl({...photo})).toBe('blob:thumbnail');
        expect(reads).toEqual(['thumb.jpg']);
        expect(hooks.generate).not.toHaveBeenCalled();
        expect(URL.createObjectURL).toHaveBeenCalledOnce();
    });
    it.each([undefined, 'one/thumb.jpg'])('generates and reuses a missing thumbnail (%s) without source writes', async thumb => {
        const {access, photo, reads, getFileHandle} = await fixture({thumb});
        expect(await access.getThumbUrl(photo)).toBe('blob:thumbnail');
        expect(await access.getThumbUrl({...photo})).toBe('blob:thumbnail');
        expect(hooks.generate).toHaveBeenCalledOnce();
        expect(reads).toContain('photo.jpg');
        expect(reads).not.toContain('index.html');
        expect(getFileHandle.mock.calls.every(call => call.length === 1)).toBe(true);
        expect(photo.thumb).toBe(thumb);
        expect(photo.hash).toBe('stream');
    });
    it('keeps denied reads retryable without generating or reading the source', async () => {
        const {access, photo, reads} = await fixture({thumb: 'one/thumb.jpg', denied: true});
        expect(await access.getThumbUrl(photo)).toBeNull();
        expect(await access.getThumbUrl(photo)).toBeNull();
        expect(reads).toEqual(['thumb.jpg', 'thumb.jpg']);
        expect(hooks.generate).not.toHaveBeenCalled();
    });
    it('rejects changed source content instead of caching a thumbnail under the indexed identity', async () => {
        const {access, photo, cache} = await fixture({changed: true});
        expect(await access.getThumbUrl(photo)).toBeNull();
        expect(cache.size).toBe(0);
        expect(hooks.generate).not.toHaveBeenCalled();
    });
    it('retries failed generation and refuses unknown local folder ownership', async () => {
        const {access, photo} = await fixture();
        hooks.generate.mockRejectedValueOnce(new Error('Decode failed'));
        expect(await access.getThumbUrl(photo)).toBeNull();
        expect(await access.getThumbUrl(photo)).toBe('blob:thumbnail');
        expect(hooks.generate).toHaveBeenCalledTimes(2);
        expect(await access.getThumbUrl({...photo, hash: 'unknown', sourcePath: 'unknown.jpg'})).toBeNull();
    });
    it('reuses generated bytes after reopen and supersedes them when the stored reference changes', async () => {
        const first = await fixture();
        expect(await first.access.getThumbUrl(first.photo)).toBe('blob:thumbnail');
        const reopened = await fixture();
        expect(await reopened.access.getThumbUrl(reopened.photo)).toBe('blob:thumbnail');
        expect(reopened.reads).toEqual([]);
        expect(hooks.generate).toHaveBeenCalledOnce();
        const changed = await fixture({thumb: 'one/thumb.jpg', stored: true});
        expect(await changed.access.getThumbUrl(changed.photo)).toBe('blob:thumbnail');
        expect(changed.reads).toEqual(['thumb.jpg']);
        expect(hooks.generate).toHaveBeenCalledOnce();
    });
    it('lets a stored thumbnail arriving at the same path supersede its generated fallback', async () => {
        const test = await fixture({thumb: 'one/thumb.jpg'});
        expect(await test.access.getThumbUrl(test.photo)).toBe('blob:thumbnail');
        test.getFileHandle.mockImplementationOnce(async () => ({getFile: async () => new Blob(['arrived thumbnail'])}));
        expect(await test.access.getThumbUrl(test.photo)).toBe('blob:thumbnail');
        expect(test.reads.filter(name => name === 'photo.jpg')).toHaveLength(1);
        expect(URL.createObjectURL).toHaveBeenCalledTimes(2);
    });
    it('retains cached bytes without prompting when permission is no longer granted', async () => {
        const first = await fixture();
        await first.access.getThumbUrl(first.photo);
        const denied = await fixture({permission: 'denied'});
        expect(await denied.access.getThumbUrl(denied.photo)).toBeNull();
        expect(denied.reads).toEqual([]);
        expect(hooks.generate).toHaveBeenCalledOnce();
    });
    it('keeps direct mobile/blob thumbnails available without directory ownership', async () => {
        const test = await fixture();
        expect(await test.access.getThumbUrl({...test.photo, hash: 'mobile', sourcePath: undefined, thumb: 'blob:mobile'})).toBe('blob:mobile');
        expect(await test.access.getThumbUrl({...test.photo, hash: 'mobile', sourcePath: undefined, thumb: 'data:image/jpeg;base64,abc'})).toBe('data:image/jpeg;base64,abc');
        expect(test.reads).toEqual([]);
    });

    it('caps gallery-owned thumbnail URLs and revokes older entries', async () => {
        const test = await fixture();
        for (let index = 0; index < 520; index++) {
            const photo = {...test.photo, hash: `stream-${index}`, thumb: `one/thumb-${index}.jpg`};
            test.entryFolders.set(`${photo.hash}\n${photo.sourcePath}\n${photo.thumb}`, 'folder');
            expect(await test.access.getThumbUrl(photo)).toBe('blob:thumbnail');
        }
        expect(test.cache.size).toBe(512);
        expect(URL.revokeObjectURL).toHaveBeenCalledTimes(8);
    });

    it('displays generated thumbnails without waiting for persistent cache writes', async () => {
        hooks.store.mockImplementationOnce(() => new Promise(() => {}));
        const test = await fixture();
        expect(await test.access.getThumbUrl(test.photo)).toBe('blob:thumbnail');
        expect(hooks.store).toHaveBeenCalledOnce();
    });

    it('exposes synchronous Map hits for both stored and derived thumbnails and respects AbortSignal', async () => {
        const stored = await fixture({thumb: 'one/thumb.jpg', stored: true});
        expect(stored.access.getCachedThumbUrl?.(stored.photo)).toBeNull();
        expect(await stored.access.getThumbUrl(stored.photo)).toBe('blob:thumbnail');
        expect(stored.access.getCachedThumbUrl?.(stored.photo)).toBe('blob:thumbnail');

        const derived = await fixture();
        expect(derived.access.getCachedThumbUrl?.(derived.photo)).toBeNull();
        expect(await derived.access.getThumbUrl(derived.photo)).toBe('blob:thumbnail');
        expect(derived.access.getCachedThumbUrl?.(derived.photo)).toBe('blob:thumbnail');

        const aborted = await fixture({thumb: 'one/thumb.jpg', stored: true});
        const controller = new AbortController();
        controller.abort();
        expect(await aborted.access.getThumbUrl(aborted.photo, controller.signal)).toBeNull();
        expect(aborted.reads).toEqual([]);
    });

});
