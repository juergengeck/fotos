import {describe, expect, it} from 'vitest';
import type {FotosEntry} from '@refinio/fotos.core';
import {FotosMobileGalleryIndex, type FotosGalleryLibrary, type FotosMobileGalleryAssetPage} from './FotosMobileGallery';
import {FotosMobileGalleryRowsIndex, type FotosMobileGalleryRow, type FotosMobileGalleryRowOptions} from './FotosMobileGalleryRows';
import {buildFotosTimelineLayout} from './FotosTimelineScrubberModel';
import type {FotosPhotoKitAsset} from './FotosPhotoKit';

const entry = (id: string, capturedAt?: string): FotosEntry => ({
    $type$: 'FotosEntry', contentHash: id, streamId: 'library', mime: 'image/jpeg', size: 42,
    originalFilename: `${id}.jpg`, capturedAt,
});
const asset = (id: string, day: number): FotosPhotoKitAsset => ({
    id, filename: `${id}.jpg`, creationTime: Date.UTC(2026, 10, day, 12), width: 10, height: 10,
    duration: 0, favorite: false, mediaType: 'photo', mediaSubtypes: [],
});
const photos = (rows: FotosMobileGalleryRow[]) => rows.flatMap(row => row.kind === 'photos' ? row.items : []);
const options: FotosMobileGalleryRowOptions = {filter: 'All', search: ''};

function fixture() {
    const library: FotosGalleryLibrary = {
        owned: [entry('newest', '2026-11-25T12:00:00Z'), entry('older', '2026-11-23T12:00:00Z'), entry('undated')],
        shared: [], collections: [], localHashes: new Map([['native-undated', 'undated']]),
    };
    const index = new FotosMobileGalleryIndex();
    const rows = new FotosMobileGalleryRowsIndex();
    const first = {assets: [asset('middle', 24)]};
    const projection = index.project(first, library);
    const initial = rows.project(projection, options);
    return {library, index, rows, first, projection, initial};
}

describe('mobile incremental day rows', () => {
    it('exposes the full indexed Local timeline before native metadata pages reach it', () => {
        const owned = Array.from({length: 1000}, (_, index) => entry(`indexed-${index.toString().padStart(4, '0')}`,
            new Date(Date.UTC(2026, 10, 25) - index * 3600000).toISOString()));
        const localHashes = new Map(owned.map((entry, index) => [`native-${index}`, entry.contentHash]));
        const library: FotosGalleryLibrary = {owned, shared: [entry('remote')], collections: [], localHashes};
        const index = new FotosMobileGalleryIndex();
        const rows = new FotosMobileGalleryRowsIndex();
        const localOptions: FotosMobileGalleryRowOptions = {filter: 'Local', search: ''};
        const first = {assets: Array.from({length: 90}, (_, i) => asset(`native-${i}`, 25))};
        const projection = index.project(first, library);
        const local = photos(rows.project(projection, localOptions).rows);
        expect(local.map(item => item.id)).toEqual(owned.map(entry => entry.contentHash));
        expect(local.filter(item => item.asset)).toHaveLength(90);
        expect(local[999]).toMatchObject({localAssetId: 'native-999', entry: owned[999]});
        expect(local[999].asset).toBeUndefined();

        const next = index.project({previous: first, assets: Array.from({length: 90}, (_, i) => asset(`native-${i + 90}`, 25))}, library);
        expect(photos(rows.project(next, localOptions).rows).map(item => item.id)).toEqual(local.map(item => item.id));
        expect(photos(rows.project(next, {...localOptions, search: 'indexed-0999'}).rows).map(item => item.id)).toEqual(['indexed-0999']);
        expect(photos(rows.project(next, options).rows)).toHaveLength(1001);
        expect(photos(rows.project(next, {filter: 'Shared', search: '', sharedPhotoHashes: new Set(['remote'])}).rows).map(item => item.id)).toEqual(['remote']);

        const removedLocator = new Map(localHashes);
        removedLocator.delete('native-999');
        const removed = index.project(first, {...library, localHashes: removedLocator});
        expect(photos(rows.project(removed, localOptions).rows)).toHaveLength(999);
        expect(photos(rows.project(removed, options).rows)).toHaveLength(1001);
    });

    it('keeps a first-load Local timeline limited to known native metadata and indexed entries', () => {
        const index = new FotosMobileGalleryIndex();
        const rows = new FotosMobileGalleryRowsIndex();
        const library: FotosGalleryLibrary = {owned: [], shared: [], collections: [], localHashes: new Map([['unresolved-native', 'missing-entry']])};
        const projection = index.project({assets: [asset('first-page', 25)]}, library);
        const local = photos(rows.project(projection, {filter: 'Local', search: ''}).rows);
        expect(local.map(item => item.id)).toEqual(['first-page']);
    });

    it('updates only affected days when a page inserts older/newer dates and dates an existing entry', () => {
        const {library, index, rows, first, initial} = fixture();
        const next = rows.project(index.project({previous: first, assets: [
            asset('oldest', 20), asset('native-undated', 26), asset('middle-second', 24),
        ]}, library), options);
        expect(photos(next.rows).map(item => item.id)).toEqual(['undated', 'newest', 'middle', 'middle-second', 'older', 'oldest']);
        const newest = initial.rows.find(row => row.id === 'row:newest');
        const older = initial.rows.find(row => row.id === 'row:older');
        expect(next.rows.find(row => row.id === 'row:newest')).toBe(newest);
        expect(next.rows.find(row => row.id === 'row:older')).toBe(older);
        expect(next.rows.some(row => row.id === 'day:undefined')).toBe(false);
        expect(next.rows.filter(row => row.kind === 'day')).toHaveLength(5);
    });

    it('retains existing chunks even within a day when older assets extend its tail', () => {
        const library: FotosGalleryLibrary = {owned: [], shared: [], collections: [], localHashes: new Map()};
        const index = new FotosMobileGalleryIndex();
        const rows = new FotosMobileGalleryRowsIndex();
        const first = {assets: Array.from({length: 6}, (_, i) => asset(`a${i}`, 25))};
        const initial = rows.project(index.project(first, library), options);
        const next = rows.project(index.project({previous: first, assets: [asset('z', 25)]}, library), options);
        expect(next.rows).toHaveLength(4);
        expect(next.rows[0]).toBe(initial.rows[0]);
        expect(next.rows[1]).toBe(initial.rows[1]);
        expect(next.rows[2]).toBe(initial.rows[2]);
    });

    it('preserves local/album/people/share filters and searches metadata and face labels', () => {
        const library: FotosGalleryLibrary = {
            owned: [{...entry('tagged', '2026-11-25T12:00:00Z'), tags: new Set(['Travel']), faceCount: 1},
                {...entry('camera'), exifCamera: 'Leica'}],
            shared: [entry('received')],
            collections: [{$type$: 'FotosCollection', id: 'album', name: 'Holiday', photoHashes: new Set(['tagged'])}],
            localHashes: new Map([['native', 'tagged']]),
        };
        const index = new FotosMobileGalleryIndex();
        const rows = new FotosMobileGalleryRowsIndex();
        const page = {assets: [asset('native', 25)]};
        const projection = index.project(page, library);
        const select = (override: Partial<FotosMobileGalleryRowOptions>) => photos(rows.project(projection, {...options, ...override}).rows).map(item => item.id);
        expect(select({filter: 'Local'})).toEqual(['tagged']);
        expect(select({filter: 'Albums'})).toEqual(['tagged']);
        expect(select({filter: 'People'})).toEqual(['tagged']);
        expect(select({filter: 'Shared'})).toEqual([]);
        expect(select({filter: 'Shared', sharedPhotoHashes: new Set(['tagged'])})).toEqual(['tagged']);
        expect(select({filter: 'Shared', sharedPhotoHashes: new Set(['received'])})).toEqual(['received']);
        expect(select({search: 'holiday'})).toEqual(['tagged']);
        expect(select({search: 'travel'})).toEqual(['tagged']);
        expect(select({search: 'leica'})).toEqual(['camera']);
        expect(select({search: 'Ada', people: new Map([['tagged', ['Ada']]])})).toEqual(['tagged']);

        const localOptions: FotosMobileGalleryRowOptions = {filter: 'Local', search: ''};
        rows.project(projection, localOptions);
        const later = index.project({previous: page, assets: [asset('another', 24)]}, library);
        expect(photos(rows.project(later, localOptions).rows).map(item => item.id)).toEqual(['tagged', 'another']);
    });

    it('rebuilds correctly after skipped projections, native replacement and received-share invalidation', () => {
        const {library, index, rows, first} = fixture();
        const second = {previous: first, assets: [asset('second', 22)]};
        index.project(second, library);
        const third = {previous: second, assets: [asset('third', 21)]};
        const next = index.project(third, library);
        expect(photos(rows.project(next, options).rows).map(item => item.id)).toEqual(next.items.map(item => item.id));
        const replacement = index.project({assets: []}, {...library, owned: [], shared: [entry('received')]});
        expect(photos(rows.project(replacement, options).rows).map(item => item.id)).toEqual(['received']);
        const invalidated = index.project(undefined, {...library, owned: [], shared: []});
        expect(rows.project(invalidated, options).rows).toEqual([]);
    });

    it('builds identical timeline offsets from day runs and individual photo rows', () => {
        const {library, index, rows, first} = fixture();
        const page: FotosMobileGalleryAssetPage = {previous: first, assets: Array.from({length: 90}, (_, i) => asset(`page-${i}`, 24))};
        const result = rows.project(index.project(page, library), options);
        const layout = {dayRowHeight: 44, photoRowHeight: 120, viewportHeight: 600};
        expect(buildFotosTimelineLayout({...layout, rows: result.timelineRows}))
            .toEqual(buildFotosTimelineLayout({...layout, rows: result.rows}));
        expect(result.timelineRows).toHaveLength(8);
        expect(result.rows.length).toBeGreaterThan(result.timelineRows.length);
    });
});
