// @vitest-environment jsdom
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {readGalleryThumbnail, storeGalleryThumbnail} from './galleryThumbnailCache';

describe('app-owned gallery thumbnail bytes', () => {
    const stored = new Map<string, Blob>();
    const listKeys = vi.fn(async () => [...stored.keys()].map(url => ({url})));
    const keyOf = (request: string | Request) => typeof request === 'string' ? request : request.url;
    beforeEach(async () => {
        vi.stubGlobal('caches', {open: async () => {throw new Error('Reset fixture storage');}});
        await storeGalleryThumbnail('reset', new Blob());
        stored.clear();
        listKeys.mockClear();
        vi.stubGlobal('Response', class {constructor(public thumbnail: Blob) {}});
        vi.stubGlobal('caches', {open: async () => ({
            match: async (request: string) => stored.has(request) ? {blob: async () => stored.get(request)} : undefined,
            put: async (request: string, response: {thumbnail: Blob}) => {stored.set(request, response.thumbnail);},
            delete: async (request: string | Request) => stored.delete(keyOf(request)),
            keys: listKeys,
        })});
    });
    afterEach(() => vi.unstubAllGlobals());
    it('reuses blobs by owner, immutable original and thumbnail reference', async () => {
        const blob = new Blob(['thumbnail']);
        await storeGalleryThumbnail('library-a:hash-a:ref-a', blob);
        expect(await readGalleryThumbnail('library-a:hash-a:ref-a')).toBe(blob);
        expect(await readGalleryThumbnail('library-b:hash-a:ref-a')).toBeNull();
        expect(await readGalleryThumbnail('library-a:hash-b:ref-a')).toBeNull();
        expect(await readGalleryThumbnail('library-a:hash-a:ref-b')).toBeNull();
    });
    it('bounds persistent entries even when writes arrive together', async () => {
        await Promise.all(Array.from({length: 1030}, (_, index) => storeGalleryThumbnail(String(index), new Blob(['thumbnail']))));
        expect(stored.size).toBe(1024);
        expect(listKeys.mock.calls.length).toBeLessThan(20);
        expect(await readGalleryThumbnail('0')).toBeNull();
        expect(await readGalleryThumbnail('1029')).not.toBeNull();
    });
    it('treats unavailable or denied app storage as a retryable cache miss', async () => {
        vi.stubGlobal('caches', {open: async () => {throw new Error('Storage unavailable');}});
        expect(await readGalleryThumbnail('key')).toBeNull();
        await expect(storeGalleryThumbnail('key', new Blob())).resolves.toBeUndefined();
        vi.stubGlobal('caches', undefined);
        expect(await readGalleryThumbnail('key')).toBeNull();
    });
});
