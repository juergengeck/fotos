import {describe, expect, it} from 'vitest';
import {
    FOTOS_PREVIEW_MAX_BYTES,
    FOTOS_PREVIEW_MAX_EDGE,
    FOTOS_THUMBNAIL_MAX_BYTES,
    FOTOS_THUMBNAIL_MAX_EDGE,
    readFotosPreviewDimensions,
    readFotosThumbnailDimensions,
} from './fotos-file-system.js';

/** Minimal SOI + SOF0 + EOI JPEG carrying the given frame dimensions. */
function jpegBytes(width: number, height: number): Uint8Array {
    return Uint8Array.from([
        0xff, 0xd8,
        0xff, 0xc0, 0x00, 0x0b, 0x08,
        (height >> 8) & 0xff, height & 0xff,
        (width >> 8) & 0xff, width & 0xff,
        0x01, 0x01, 0x11, 0x00,
        0xff, 0xd9,
    ]);
}

describe('Fotos preview bounds', () => {
    it('exposes TV-HD preview limits distinct from the thumbnail cap', () => {
        expect(FOTOS_PREVIEW_MAX_EDGE).toBe(1920);
        expect(FOTOS_PREVIEW_MAX_BYTES).toBe(2 * 1024 * 1024);
        expect(FOTOS_THUMBNAIL_MAX_EDGE).toBe(512);
        expect(FOTOS_THUMBNAIL_MAX_BYTES).toBe(2 * 1024 * 1024);
    });

    it('accepts TV-HD dimensions rejected by the thumbnail reader', () => {
        expect(readFotosPreviewDimensions(jpegBytes(1920, 1080))).toEqual({width: 1920, height: 1080});
        expect(() => readFotosThumbnailDimensions(jpegBytes(1920, 1080))).toThrow(
            'Fotos thumbnail has invalid or oversized JPEG dimensions');
    });

    it('accepts small dimensions in both readers', () => {
        expect(readFotosPreviewDimensions(jpegBytes(512, 512))).toEqual({width: 512, height: 512});
        expect(readFotosThumbnailDimensions(jpegBytes(512, 512))).toEqual({width: 512, height: 512});
    });

    it('rejects previews above the TV-HD edge', () => {
        expect(() => readFotosPreviewDimensions(jpegBytes(1921, 1080))).toThrow(
            'Fotos preview has invalid or oversized JPEG dimensions');
        expect(() => readFotosPreviewDimensions(jpegBytes(2048, 2048))).toThrow(
            'Fotos preview has invalid or oversized JPEG dimensions');
    });

    it('rejects non-JPEG input as a preview', () => {
        expect(() => readFotosPreviewDimensions(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0xff, 0xd9]))).toThrow(
            'Fotos preview must be a bounded JPEG');
        expect(() => readFotosPreviewDimensions(new Uint8Array(0))).toThrow('Fotos preview must be a bounded JPEG');
    });
});
