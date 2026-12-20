import {describe, expect, it} from 'vitest';
import type {FotosEntry} from './recipes/FotosRecipes.js';
import {
    applyFotosMetadataPatchToFotosEntry,
    applyFotosMetadataPatchToRecord,
    buildIndexHtmlMetadataAttrs,
    createFotosMetadataDraftFromEntry,
    describeFotosVersionChanges,
    formatAperture,
    formatByteSize,
    formatFocalLength,
    formatShutterSpeed,
    normalizePhotoTag,
    normalizePhotoTags,
    validateFotosMetadataDraft,
} from './photo-metadata.js';

describe('photo-metadata consolidated core logic', () => {
    it('formats focal length, aperture, shutter speed, and byte size cleanly', () => {
        expect(formatFocalLength('17.4')).toBe('17.4 mm');
        expect(formatFocalLength('35 mm')).toBe('35 mm');
        expect(formatAperture('4.9')).toBe('f/4.9');
        expect(formatAperture('f/2.8')).toBe('f/2.8');
        expect(formatShutterSpeed('0.010787486515641856')).toBe('1/93s');
        expect(formatShutterSpeed('0.5')).toBe('1/2s');
        expect(formatShutterSpeed('2')).toBe('2s');
        expect(formatShutterSpeed('1/250s')).toBe('1/250s');
        expect(formatByteSize(524_288)).toBe('512 KB');
    });

    it('normalizes tags and rejects invalid lengths', () => {
        expect(normalizePhotoTag('  Summer   Trip  ')).toBe('Summer Trip');
        expect(normalizePhotoTags(['Beach', 'beach', '  sunset '])).toEqual(['Beach', 'sunset']);
        expect(() => normalizePhotoTag('x'.repeat(81))).toThrow(/at most 80/);
    });

    it('validates metadata drafts and rejects bad ISO or GPS', () => {
        const baseDraft = createFotosMetadataDraftFromEntry({
            $type$: 'FotosEntry',
            contentHash: 'abc',
            streamId: 'abc',
            mime: 'image/jpeg',
            size: 1000,
            originalFilename: 'IMG_0001.JPG',
            exifCamera: 'NIKON E775',
            exifIso: 100,
        });

        const valid = validateFotosMetadataDraft({
            ...baseDraft,
            camera: 'Leica Q3',
            gpsLat: '52.52',
            gpsLon: '13.405',
        });
        expect(valid.ok).toBe(true);
        if (valid.ok) {
            expect(valid.patch.name).toBe('IMG_0001.JPG');
            expect(valid.patch.exif?.camera).toBe('Leica Q3');
            expect(valid.patch.exif?.iso).toBe(100);
            expect(valid.patch.exif?.gps).toEqual({lat: 52.52, lon: 13.405});
        }

        expect(validateFotosMetadataDraft({...baseDraft, name: '   '}).ok).toBe(false);
        expect(validateFotosMetadataDraft({...baseDraft, iso: '-5'}).ok).toBe(false);
        expect(validateFotosMetadataDraft({...baseDraft, gpsLat: '52.52', gpsLon: ''}).ok).toBe(false);
        expect(validateFotosMetadataDraft({...baseDraft, gpsLat: '95', gpsLon: '10'}).ok).toBe(false);
    });

    it('applies metadata patches identically to FotosEntry and gallery records', () => {
        const baseEntry: FotosEntry = {
            $type$: 'FotosEntry',
            contentHash: 'hash-1',
            streamId: 'hash-1',
            mime: 'image/jpeg',
            size: 1234,
            originalFilename: 'old.jpg',
            exifCamera: 'NIKON E775',
        };
        const updatedEntry = applyFotosMetadataPatchToFotosEntry(baseEntry, {
            name: 'Sunset.jpg',
            favorite: true,
            tags: ['Vacation', 'sunset'],
            capturedAt: '2026-07-01T18:30:00.000Z',
            exif: {
                date: '2026-07-01T18:30:00.000Z',
                camera: 'Nikon Zf',
                aperture: 'f/2',
                iso: 400,
                gps: {lat: 47.37, lon: 8.54},
            },
        }, {updatedAt: '2026-12-19T12:00:00.000Z'});

        expect(updatedEntry.originalFilename).toBe('Sunset.jpg');
        expect(updatedEntry.favorite).toBe(true);
        expect([...(updatedEntry.tags ?? [])]).toEqual(['Vacation', 'sunset']);
        expect(updatedEntry.exifCamera).toBe('Nikon Zf');
        expect(updatedEntry.exifGpsLat).toBe(47.37);
        expect(updatedEntry.exifGpsLon).toBe(8.54);

        const updatedRecord = applyFotosMetadataPatchToRecord({
            name: 'old.jpg',
            tags: [],
            exif: {camera: 'NIKON E775'},
        }, {
            name: 'Sunset.jpg',
            favorite: true,
            tags: ['Vacation', 'sunset'],
            exif: {camera: 'Nikon Zf', iso: 400},
        }, '2026-12-19T12:00:00.000Z');

        expect(updatedRecord.name).toBe('Sunset.jpg');
        expect(updatedRecord.favorite).toBe(true);
        expect(updatedRecord.tags).toEqual(['Vacation', 'sunset']);
        expect(updatedRecord.exif?.camera).toBe('Nikon Zf');

        const attrs = buildIndexHtmlMetadataAttrs(updatedRecord, 'old.jpg');
        expect(attrs['data-display-name']).toBe('Sunset.jpg');
        expect(attrs['data-favorite']).toBe('true');
        expect(attrs['data-tags']).toBe('Vacation,sunset');
        expect(attrs['data-exif-camera']).toBe('Nikon Zf');
        expect(attrs['data-exif-iso']).toBe('400');
    });

    it('describes version changes accurately', () => {
        const changes = describeFotosVersionChanges(
            {
                entryHash: 'v2',
                versionNodeHash: null,
                createdAt: null,
                isCurrent: true,
                name: 'New.jpg',
                favorite: true,
                tags: ['a'],
                variantCount: 1,
                entry: null,
            },
            {
                entryHash: 'v1',
                versionNodeHash: null,
                createdAt: null,
                isCurrent: false,
                name: 'Old.jpg',
                favorite: false,
                tags: [],
                variantCount: 1,
                entry: null,
            },
        );
        expect(changes).toEqual(['Name', 'Favorited', 'Tags']);
    });
});
