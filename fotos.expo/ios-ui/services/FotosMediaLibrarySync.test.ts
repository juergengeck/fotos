import {readFileSync} from 'node:fs';
import {URL} from 'node:url';
import {createHash} from 'node:crypto';
import {normalizeImageBytesForContentHash} from '@refinio/fotos.core/content-hash';
import {buildFotosGalleryAlbumBindingId} from '@refinio/fotos.core';
import type {FotosPhotoKitAsset, FotosPhotoKitChange} from './FotosPhotoKit';
import {beforeEach, describe, expect, it, vi} from 'vitest';
const OWNER = 'a'.repeat(64);
const CONTENT = '9f64a747e1b97f131fabb6b447296c9b6f0201e79fb3c5356e6c77e89b6a806a';
const fixtureDirectory = new URL('../../../../one/packages/media.core/test/fixtures/bitfield-hash/', import.meta.url);
const JPEG = Uint8Array.from(readFileSync(new URL('with-exif.jpg', fixtureDirectory)));
const mocks = vi.hoisted(() => ({
    platform: 'ios',
    record: vi.fn<(params: any) => Promise<string>>(async () => 'observation-hash'),
    blob: vi.fn(async () => ({hash: 'stored-blob', status: 'new'})),
    importBlob: vi.fn(async () => ({hash: 'imported-file-blob', status: 'new'})),
    dispatchArrival: vi.fn(),
    batches: vi.fn(async (): Promise<any[]> => []),
    deleteBatch: vi.fn(),
    retainFailed: vi.fn(),
    access: vi.fn(async () => []), objects: new Map<string, any>(),
    registerExternalBlobProvider: vi.fn(() => mocks.unregisterExternalBlobProvider),
    unregisterExternalBlobProvider: vi.fn(),
    asset: vi.fn<(id: string) => Promise<FotosPhotoKitAsset>>(),
    inspect: vi.fn(), inspectLocalFile: vi.fn(), thumbnail: vi.fn(), preview: vi.fn(), originalFile: vi.fn(), listAssets: vi.fn(), releaseCursor: vi.fn(),
    permissions: vi.fn(),
    listAlbums: vi.fn(), listAlbumMembers: vi.fn(),
    read: vi.fn<(uri: string) => Promise<Uint8Array>>(), remove: vi.fn(), thumbnailDimensions: vi.fn(), previewDimensions: vi.fn(), readBlob: vi.fn(),
    nativeOriginal: vi.fn<() => Uint8Array>(), unsubscribe: vi.fn(),
    listener: undefined as undefined | ((change: FotosPhotoKitChange) => void),
}));
vi.mock('react-native', () => ({Platform: {get OS() { return mocks.platform; }}}));
vi.mock('expo-crypto', () => ({randomUUID: () => '22b699dd-136c-407b-83f4-48f2e47b2b18',
    CryptoDigestAlgorithm: {SHA256: 'SHA256'}, digest: async (_algorithm: string, bytes: Uint8Array) =>
    Uint8Array.from((await import('node:crypto')).createHash('sha256').update(bytes).digest()).buffer}));
vi.mock('expo-file-system', () => ({
    File: class {
        readonly exists = true;
        constructor(private readonly uri: string) {}
        bytes() { return mocks.read(this.uri); }
        delete() { mocks.remove(this.uri); }
    },
}));
vi.mock('./FotosPhotoKit', () => ({getFotosPhotoKit: () => ({
    inspectOriginal: mocks.inspect,
    ...(mocks.inspectLocalFile.getMockImplementation() ? {inspectLocalFile: mocks.inspectLocalFile} : {}),
    thumbnailFile: mocks.thumbnail, previewFile: mocks.preview, originalFile: mocks.originalFile,
    listAssets: mocks.listAssets, listAlbums: mocks.listAlbums, listAlbumMembers: mocks.listAlbumMembers,
    releaseCursor: mocks.releaseCursor,
    addListener: (_name: string, listener: (change: FotosPhotoKitChange) => void) => {
        mocks.listener = listener;
        return {remove: mocks.unsubscribe};
    },
})}));
vi.mock('expo-media-library', () => ({getPermissionsAsync: mocks.permissions}));
vi.mock('@refinio/one.core/lib/storage-blob.js', () => ({storeArrayBufferAsBlob: mocks.blob, readBlobAsArrayBuffer: mocks.readBlob}));
vi.mock('@refinio/one.core/lib/storage-content-arrivals.js', () => ({dispatchContentArrival: mocks.dispatchArrival}));
vi.mock('@refinio/one.core/lib/system/storage-streams.js', () => ({
    registerExternalBlobProvider: mocks.registerExternalBlobProvider,
}));
vi.mock('@refinio/one.core-expo/system/storage-streams', () => ({importFileAsBlob: mocks.importBlob}));
vi.mock('@refinio/one.core-expo/system/streaming-sha256', () => ({
    StreamingSha256: class {
        private chunks: Uint8Array[] = [];
        update(chunk: Uint8Array) { this.chunks.push(chunk); }
        digestHex() {
            const hash = createHash('sha256');
            for (const c of this.chunks) hash.update(c);
            return hash.digest('hex');
        }
    },
}));
vi.mock('@refinio/one.core/lib/storage-unversioned-objects.js', () => ({getObject: async (hash: string) => mocks.objects.get(hash)}));
vi.mock('@refinio/one.core/lib/access.js', () => ({createAccess: mocks.access}));
vi.mock('@refinio/one.core/lib/storage-base-common.js', () => ({SET_ACCESS_MODE: {ADD: 'add'}, STORAGE: {OBJECTS: 'objects'}}));
vi.mock('@refinio/fotos.core', async importOriginal => ({
    ...await importOriginal<typeof import('@refinio/fotos.core')>(),
    MAX_FOTOS_ENTRY_TAGS: 64, MAX_FOTOS_TAG_LENGTH: 80,
    getOwnedFotosManifestId: (owner: string) => `fotos:${owner}`,
    makeFotosDeviceBookId: (deviceId: string) => `fotos-device-book:${deviceId}`,
    recordFotosAcquisition: mocks.record,
    createFotosMediaVariant: (params: object) => ({$type$: 'FotosMediaVariant', ...params}),
    createFotosMediaLocator: (params: object) => ({$type$: 'FotosMediaLocator', ...params}),
    appendFotosDeviceBookContent: async (deps: any, params: any) => {
        const id = `fotos-device-book:${params.deviceId}`;
        const idHash = await deps.calculateIdHashOfObj({$type$: 'FotosDeviceBook', id});
        let current: any;
        try {current = (await deps.getObjectByIdHash(idHash)).obj;} catch {current = {};}
        await deps.storeVersionedObject({$type$: 'FotosDeviceBook', id, deviceId: params.deviceId, updatedAt: Date.now(),
            entries: new Set([...(current.entries ?? []), ...params.entries]),
            locators: new Set([...(current.locators ?? []), ...params.locators])});
    },
}));
vi.mock('@refinio/fotos.core/filesystem', () => ({FOTOS_THUMBNAIL_MAX_EDGE: 512,
    FOTOS_PREVIEW_MAX_EDGE: 1920, FOTOS_PREVIEW_MAX_BYTES: 2 * 1024 * 1024,
    readFotosThumbnailDimensions: mocks.thumbnailDimensions,
    readFotosPreviewDimensions: mocks.previewDimensions}));
// Exercise the real @refinio/source.media DAG functions (Source, SourceEntry, Book) against the fixture store.
vi.mock('./FotosShareInbox', () => ({
    readFotosShareInboxBatches: mocks.batches,
    deleteFotosShareInboxBatch: mocks.deleteBatch,
    retainFailedFotosShareInboxItems: mocks.retainFailed,
    getFotosShareInboxStatus: async () => ({}),
}));
vi.mock('./FotosMobileCollectionShare', () => ({shareFotosMobileCollection: vi.fn()}));
import {FotosMediaLibrarySync} from './FotosMediaLibrarySync';
import {shareFotosMobileCollection} from './FotosMobileCollectionShare';
function idOf(obj: any): string {
    if (obj.$type$ === 'FotosEntry') return `entry:${obj.contentHash}`;
    if (obj.$type$ === 'FotosCollection') return createHash('sha256').update(`collection:${obj.id}`).digest('hex');
    if (obj.$type$ === 'FotosMediaVariant') return `variant:${obj.contentHash}:${obj.role}`;
    if (obj.$type$ === 'FotosMediaLocator') return `locator:${obj.variant}:${obj.locator}`;
    if (obj.$type$ === 'Book') return `Book:${obj.author}:${obj.name}`;
    return `${obj.$type$}:${obj.id ?? obj.locator ?? ''}`;
}
function fixture(owner: string | undefined = OWNER) {
    const stored = new Map<string, any>(), hashes = new Map<string, string>(), writes: any[] = [];
    const deps = {
        calculateIdHashOfObj: async (obj: any) => idOf(obj),
        getObjectByIdHash: async (id: string) => {
            if (!stored.has(id)) throw Object.assign(new Error('not found'), {name: 'FileNotFoundError'});
            return {obj: stored.get(id), hash: hashes.get(id)};
        },
        storeVersionedObject: async (obj: any) => {
            const idHash = idOf(obj), hash = `hash:${writes.length}:${idHash}`;
            writes.push(obj); stored.set(idHash, obj); hashes.set(idHash, hash); mocks.objects.set(hash, obj);
            return {hash, idHash};
        },
        getOwnerId: (): string | undefined => owner, getInstanceId: () => 'device-1',
    };
    return {writes, stored, deps, service: new FotosMediaLibrarySync(deps)};
}
function asset(id: string, details: Partial<FotosPhotoKitAsset> = {}): FotosPhotoKitAsset {
    return {id, filename: 'photo.jpg', creationTime: 1000, modificationTime: 2000,
        width: 2, height: 2, duration: 0, mediaType: 'photo', mediaSubtypes: [], favorite: false,
        exif: {Make: 'Reported', Model: 'Camera'}, ...details};
}

beforeEach(() => {
    vi.resetAllMocks();
    mocks.platform = 'ios';
    mocks.objects.clear();
    mocks.listener = undefined;
    mocks.record.mockResolvedValue('observation-hash');
    mocks.registerExternalBlobProvider.mockImplementation(() => mocks.unregisterExternalBlobProvider);
    mocks.blob.mockResolvedValue({hash: 'stored-blob', status: 'new'});
    mocks.importBlob.mockResolvedValue({hash: 'imported-file-blob', status: 'new'});
    mocks.batches.mockResolvedValue([]);
    mocks.asset.mockImplementation(async id => asset(id));
    mocks.nativeOriginal.mockImplementation(() => Uint8Array.of(1, 2, 3, 4));
    mocks.permissions.mockResolvedValue({granted: true, accessPrivileges: 'all'});
    mocks.inspect.mockImplementation(async (id, _allowNetworkAccess, previewMaxEdge) => {
        const bytes = mocks.nativeOriginal();
        const current = await mocks.asset(id);
        return {asset: current, status: 'available', byteSize: bytes.length,
            ...(previewMaxEdge && current.mediaType === 'photo' ? {thumbnailUri: 'file:///thumbnail.jpg'} : {}),
            contentHash: createHash('sha256').update(normalizeImageBytesForContentHash(bytes)).digest('hex')};
    });
    mocks.read.mockImplementation(async uri => uri === 'file:///thumbnail.jpg' ? JPEG : Uint8Array.of(1, 2, 3, 4));
    mocks.thumbnail.mockResolvedValue('file:///thumbnail.jpg');
    mocks.preview.mockResolvedValue('file:///preview.jpg');
    mocks.previewDimensions.mockReturnValue({width: 1920, height: 1080});
    mocks.readBlob.mockResolvedValue(JPEG);
    mocks.originalFile.mockResolvedValue('file:///temporary-original.jpg');
    mocks.thumbnailDimensions.mockReturnValue({width: 1, height: 1});
    mocks.listAssets.mockResolvedValue({assets: []});
    mocks.listAlbums.mockResolvedValue({albums: []});
    mocks.listAlbumMembers.mockResolvedValue({assetIds: []});
});
describe('Expo reference-first media acquisition', () => {
    it('reuses immutable local-hash snapshots until verified mappings change', async () => {
        const {service} = fixture();
        const empty = await service.getLocalPhotoHashes();
        expect(await service.getLocalPhotoHashes()).toBe(empty);

        await service.syncAssetIds(['first']);
        const first = await service.getLocalPhotoHashes();
        expect(first).not.toBe(empty);
        expect(empty.size).toBe(0);
        expect(first.get('first')).toBe(CONTENT);
        expect(await service.getLocalPhotoHashes()).toBe(first);

        // Metadata publication can update a manifest without changing identity.
        await service.syncAssetIds(['first']);
        expect(await service.getLocalPhotoHashes()).toBe(first);
        await service.syncAssetIds(['second']);
        const second = await service.getLocalPhotoHashes();
        expect(second).not.toBe(first);
        expect(first.has('second')).toBe(false);
        expect(second.get('second')).toBe(CONTENT);

        mocks.nativeOriginal.mockReturnValue(Uint8Array.of(1, 2, 3, 5));
        await service.syncAssetIds(['first']);
        const edited = await service.getLocalPhotoHashes();
        expect(edited).not.toBe(second);
        expect(edited.get('first')).not.toBe(CONTENT);
        expect(second.get('first')).toBe(CONTENT);

        mocks.listener?.({inserted: [], changed: [], removed: ['first'], albumsChanged: false, requiresReload: false});
        await service.syncAssetIds([]);
        const removed = await service.getLocalPhotoHashes();
        expect(removed).not.toBe(edited);
        expect(removed.has('first')).toBe(false);
        expect(edited.has('first')).toBe(true);
        expect(await service.getLocalPhotoHashes()).toBe(removed);
        await service.dispose();
    });

    it('syncs Android gallery metadata through device-local locators and portable albums', async () => {
        mocks.platform = 'android';
        const id = 'content://media/external_primary/images/media/123';
        const bucket = 'media-bucket:v1:external_primary:345';
        const {service, stored, writes, deps} = fixture();
        mocks.listAlbums.mockResolvedValue({albums: [{id: bucket, name: 'Camera', kind: 'user'}]});
        mocks.listAlbumMembers.mockResolvedValue({assetIds: [id]});
        mocks.asset.mockImplementation(async () => asset(id, {favorite: true}));

        expect(await service.syncAssetIds([id])).toMatchObject({syncedCount: 1, skippedCount: 0});
        expect(writes.find(obj => obj.$type$ === 'FotosMediaLocator')).toMatchObject({
            platform: 'android', kind: 'media-store', scope: 'device-local', locator: id,
        });
        const libraryId = createHash('sha256').update('device-1').digest('hex');
        expect(writes.find(obj => obj.$type$ === 'FotosGalleryAlbumBinding')).toMatchObject({
            id: buildFotosGalleryAlbumBindingId({owner: OWNER, platform: 'android', libraryId, albumId: bucket}),
        });
        expect(writes.find(obj => obj.$type$ === 'FotosCollection')).toMatchObject({name: 'Camera', photoHashes: new Set([CONTENT])});
        await service.dispose();

        const restarted = new FotosMediaLibrarySync(deps);
        expect(await restarted.getLocalPhotoHashes()).toEqual(new Map([[id, CONTENT]]));
        expect(mocks.listener).toBeTypeOf('function');
        mocks.asset.mockImplementation(async () => asset(id, {filename: 'renamed.jpg', favorite: undefined}));
        mocks.listener?.({inserted: [], changed: [id], removed: [], albumsChanged: false, requiresReload: false});
        await vi.waitFor(() => expect(stored.get(`entry:${CONTENT}`)).toMatchObject({
            contentHash: CONTENT, originalFilename: 'renamed.jpg', favorite: true,
        }));
        expect(new Uint8Array(await restarted.resolveOriginal(stored.get(`entry:${CONTENT}`)))).toEqual(Uint8Array.of(1, 2, 3, 4));
        await restarted.dispose();
    });

    it('learns Android additions and retires primary-volume locators after an ambiguous notification', async () => {
        mocks.platform = 'android';
        const removed = 'content://media/external_primary/images/media/1';
        const detached = 'content://media/1234-5678/images/media/2';
        const inserted = 'content://media/external_primary/images/media/3';
        mocks.listAssets.mockResolvedValue({assets: [asset(removed), asset(detached)]});
        const {service, stored} = fixture();
        expect(await service.syncAssetIds([removed, detached])).toMatchObject({syncedCount: 2});

        mocks.listAssets.mockResolvedValue({assets: [asset(inserted)]});
        mocks.nativeOriginal.mockReturnValue(Uint8Array.of(1, 2, 3, 5));
        mocks.listener?.({inserted: [], changed: [], removed: [], albumsChanged: true, requiresReload: true});
        await vi.waitFor(async () => {
            const index = await service.getLocalPhotoHashes();
            expect(index.has(inserted)).toBe(true);
            expect(index.has(removed)).toBe(false);
            expect(index.get(detached)).toBe(CONTENT);
        });
        expect(stored.get(`entry:${CONTENT}`)).toBeDefined();
        await service.dispose();
    });

    it('appends one exact tag version to the owner root and skips a normalized duplicate', async () => {
        const {service, stored, writes} = fixture();
        await service.syncAssetIds(['asset-1']);
        const originalRefs = new Set(stored.get(`FotosManifest:fotos:${OWNER}`).entries);
        await service.addPhotoTag(CONTENT, '  Family   trip ');
        const photo = stored.get(`entry:${CONTENT}`);
        expect(photo).toMatchObject({contentHash: CONTENT, tags: new Set(['Family trip'])});
        expect(stored.get(`FotosManifest:fotos:${OWNER}`).entries).toEqual(new Set([...originalRefs,
            `hash:${writes.length - 2}:entry:${CONTENT}`]));
        const count = writes.length;
        await service.addPhotoTag(CONTENT, 'family trip');
        expect(writes).toHaveLength(count);
        await expect(service.addPhotoTag('b'.repeat(64), 'Unowned')).rejects.toThrow('Only photos in your library');
        expect(writes).toHaveLength(count);
    });

    it('updates photo metadata through the consolidated patch helper and persists to the owner manifest', async () => {
        const {service, stored} = fixture();
        await service.syncAssetIds(['asset-1']);
        const updated = await service.updatePhotoMetadata(CONTENT, {
            name: 'Holiday.jpg',
            favorite: true,
            tags: ['Holiday', 'beach'],
            capturedAt: '2026-08-01T10:15:00.000Z',
            exif: {
                date: '2026-08-01T10:15:00.000Z',
                camera: 'Nikon Zf',
                aperture: 'f/2',
                iso: 200,
                gps: {lat: 47.37, lon: 8.54},
            },
        });
        expect(updated).toMatchObject({
            contentHash: CONTENT,
            originalFilename: 'Holiday.jpg',
            favorite: true,
            exifCamera: 'Nikon Zf',
            exifAperture: 'f/2',
            exifIso: 200,
            exifGpsLat: 47.37,
            exifGpsLon: 8.54,
        });
        expect(stored.get(`entry:${CONTENT}`)).toMatchObject({
            originalFilename: 'Holiday.jpg',
            favorite: true,
            tags: new Set(['Holiday', 'beach']),
            exifCamera: 'Nikon Zf',
        });
        await expect(service.updatePhotoMetadata('b'.repeat(64), {name: 'Nope.jpg'})).rejects.toThrow('Only photos in your library');
    });

    it('stores only a bounded thumbnail BLOB and grants the owner-scoped root', async () => {
        const {service, writes} = fixture();
        expect(await service.syncAssetIds(['asset-1'])).toMatchObject({syncedCount: 1, skippedCount: 0});
        expect(mocks.blob).toHaveBeenCalledExactlyOnceWith(JPEG);
        expect(writes.find(obj => obj.role === 'original')).not.toHaveProperty('blob');
        expect(writes.find(obj => obj.role === 'thumbnail')).toMatchObject({blob: 'stored-blob', width: 1, height: 1, mime: 'image/jpeg'});
        expect(writes.find(obj => obj.$type$ === 'FotosEntry')).toMatchObject({thumb: 'stored-blob', exifCamera: 'Reported Camera'});
        expect(writes.find(obj => obj.$type$ === 'FotosMediaLocator')).toMatchObject({kind: 'phasset', scope: 'device-local', locator: 'asset-1', deviceId: 'device-1'});
        expect(writes.at(-1)).toMatchObject({$type$: 'FotosManifest', id: `fotos:${OWNER}`, entries: expect.any(Set)});
        expect(mocks.access).toHaveBeenCalledWith([{id: `FotosManifest:fotos:${OWNER}`, person: [OWNER], hashGroup: [], mode: 'add'}]);
        expect(mocks.record).toHaveBeenCalledWith(expect.objectContaining({observer: OWNER,
            context: expect.objectContaining({surface: 'mobile-library', source: 'asset-1', reportedCaptureTime: '1970-01-01T00:00:01.000Z'})}));
        expect(mocks.remove).toHaveBeenCalledWith('file:///thumbnail.jpg');
        expect(mocks.originalFile).not.toHaveBeenCalled();
        expect(mocks.thumbnail).not.toHaveBeenCalled();
        expect(mocks.inspect).toHaveBeenCalledExactlyOnceWith('asset-1', false, 512);
        expect(mocks.read).toHaveBeenCalledExactlyOnceWith('file:///thumbnail.jpg');
    });
    it('publishes a video reference when Photos has no frame preview', async () => {
        const {service, writes} = fixture();
        mocks.asset.mockResolvedValue(asset('video-1', {filename: 'clip.mov', mediaType: 'video', mimeType: 'video/quicktime'}));
        mocks.thumbnail.mockResolvedValue(null);
        expect(await service.syncAssetIds(['video-1'])).toMatchObject({syncedCount: 1, skippedCount: 0});
        expect(mocks.thumbnail).toHaveBeenCalledExactlyOnceWith('video-1', 512, false);
        expect(mocks.blob).not.toHaveBeenCalled();
        expect(writes.find(obj => obj.$type$ === 'FotosEntry')).toMatchObject({mime: 'video/quicktime'});
    });
    it('resyncs Expo metadata using the same content-derived entry identity', async () => {
        const {service, writes} = fixture(); await service.syncAssetIds(['asset-1']);
        mocks.asset.mockResolvedValue(asset('asset-1', {filename: 'renamed.jpg',
            creationTime: 3000, modificationTime: 4000, width: 4096, height: 2048, duration: 2,
            favorite: true, mediaSubtypes: ['live-photo', 'hdr', 'depth', 'cinematic'],
            location: {latitude: 53, longitude: 13}, exif: {Orientation: 6, GPSAltitude: 42, LensModel: 'Lens', FNumber: 2, ISO: 100}}));
        await service.syncAssetIds(['asset-1']);
        const entries = writes.filter(obj => obj.$type$ === 'FotosEntry');
        expect(entries).toHaveLength(2); expect(idOf(entries[0])).toBe(idOf(entries[1]));
        expect(entries[1]).toMatchObject({contentHash: CONTENT, originalFilename: 'renamed.jpg', duration: 2, favorite: true,
            orientation: 6, exifGpsLat: 53, exifGpsLon: 13, exifGpsAlt: 42, exifLens: 'Lens', mediaSubtypes: new Set(['live-photo', 'hdr', 'depth', 'cinematic'])});
        expect(entries[1].variants.size).toBeGreaterThanOrEqual(entries[0].variants.size);
        expect(mocks.inspect).toHaveBeenLastCalledWith('asset-1', false, 512);
    });
    it('retains one media identity and both exact versions when embedded PNG metadata changes', async () => {
        const {service, stored, writes} = fixture();
        mocks.asset.mockResolvedValue(asset('asset-1', {filename: 'photo.png'}));
        mocks.nativeOriginal
            .mockReturnValueOnce(Uint8Array.from(readFileSync(new URL('plain.png', fixtureDirectory))))
            .mockReturnValueOnce(Uint8Array.from(readFileSync(new URL('with-exif-and-text.png', fixtureDirectory))));
        await service.syncAssetIds(['asset-1']);
        mocks.asset.mockResolvedValue(asset('asset-1', {filename: 'photo.png',
            exif: {Make: 'Corrected', Model: 'Camera', GPSLatitude: 52}}));
        await service.syncAssetIds(['asset-1']);
        const entries = writes.filter(obj => obj.$type$ === 'FotosEntry');
        expect(entries).toHaveLength(2);
        expect(idOf(entries[0])).toBe(idOf(entries[1]));
        expect(entries[0].contentHash).toBe(entries[1].contentHash);
        expect(entries[0].size).not.toBe(entries[1].size);
        expect(entries[1]).toMatchObject({exifCamera: 'Corrected Camera', exifGpsLat: 52});
        expect(stored.get(`FotosManifest:fotos:${OWNER}`).entries.size).toBe(2);
    });
    it('maps native ImageIO EXIF namespaces and signed GPS values', async () => {
        mocks.asset.mockResolvedValue(asset('asset-1', {width: 2, height: 2,
            exif: {'{TIFF}': {Make: 'Reported', Model: 'Camera', Orientation: 3},
                '{ExifAux}': {LensModel: 'Lens'},
                '{Exif}': {DateTimeOriginal: '2026:11:22 12:34:56', ISOSpeedRatings: [100], FNumber: 2},
                '{GPS}': {Latitude: 20, LatitudeRef: 'S', Longitude: 30, LongitudeRef: 'W', Altitude: 10, AltitudeRef: 1}}}));
        const {service, writes} = fixture();
        expect(await service.syncAssetIds(['asset-1'])).toMatchObject({syncedCount: 1});
        expect(writes.find(obj => obj.$type$ === 'FotosEntry')).toMatchObject({exifCamera: 'Reported Camera', exifLens: 'Lens',
            exifIso: 100, orientation: 3, exifGpsLat: -20, exifGpsLon: -30, exifGpsAlt: -10, exifDate: '2026-11-22T12:34:56'});
    });
    it('rejects an invalid native JPEG thumbnail and deletes its temporary file', async () => {
        mocks.thumbnailDimensions.mockImplementationOnce(() => { throw new Error('Invalid JPEG frame'); });
        const {service, writes} = fixture();
        expect(await service.syncAssetIds(['asset-1'])).toMatchObject({syncedCount: 0, skippedCount: 1});
        expect(writes.some(obj => obj.$type$ === 'FotosEntry' || obj.$type$ === 'FotosManifest')).toBe(false);
        expect(mocks.remove).toHaveBeenCalledOnce();
    });
    it('resolves bytes through stored device locators after service restart', async () => {
        const {service, deps, stored} = fixture(); await service.syncAssetIds(['asset-1']);
        expect(new Uint8Array(await new FotosMediaLibrarySync(deps).resolveOriginal(stored.get(`entry:${CONTENT}`)))).toEqual(new Uint8Array([1, 2, 3, 4]));
        expect(mocks.originalFile).toHaveBeenLastCalledWith('asset-1', false);
        expect(mocks.remove).toHaveBeenCalledWith('file:///temporary-original.jpg');
        expect(mocks.blob).toHaveBeenCalledTimes(1);
    });
    it('refuses a stored locator whose bytes no longer match the content identity', async () => {
        const {service, deps, stored} = fixture(); await service.syncAssetIds(['asset-1']);
        mocks.read.mockResolvedValue(Uint8Array.of(5, 6, 7, 8));
        await expect(new FotosMediaLibrarySync(deps).resolveOriginal(stored.get(`entry:${CONTENT}`))).rejects.toThrow('No verified local gallery original');
    });
    it('reports iCloud-only assets without inventing a canonical identity', async () => {
        mocks.inspect.mockResolvedValueOnce({asset: asset('cloud', {filename: 'cloud.heic'}), status: 'icloud-deferred'});
        const {service, writes} = fixture();
        expect(await service.syncAssetIds(['cloud'])).toMatchObject({syncedCount: 0, skippedCount: 0,
            deferredAssets: [{asset: {id: 'cloud'}, status: 'icloud-deferred', thumbnailUri: 'file:///thumbnail.jpg'}]});
        expect(mocks.inspect).toHaveBeenLastCalledWith('cloud', false, 512);
        expect(writes.some(obj => ['FotosEntry', 'FotosMediaVariant', 'FotosMediaLocator', 'FotosManifest'].includes(obj.$type$))).toBe(false);
        expect(writes.find(obj => obj.$type$ === 'SourceEntry')).toMatchObject({locator: 'cloud', summary: 'icloud-deferred'});
        expect(writes.find(obj => obj.$type$ === 'SourceEntry')?.contentHash).toBeUndefined();
        expect(mocks.blob).not.toHaveBeenCalled();
        expect(await service.syncAssetIds(['cloud'], true)).toMatchObject({syncedCount: 1, deferredAssets: []});
        expect(mocks.inspect).toHaveBeenLastCalledWith('cloud', true, 512);
        expect(mocks.thumbnail).toHaveBeenCalledExactlyOnceWith('cloud', 512, false);
    });
    it('publishes user album membership using the synced content hash', async () => {
        const {service, stored, writes} = fixture();
        mocks.listAlbums.mockResolvedValue({albums: [
            {id: 'user-album', name: 'Trip', kind: 'user'},
            {id: 'smart-album', name: 'Favorites', kind: 'smart'},
        ]});
        mocks.listAlbumMembers.mockResolvedValue({assetIds: ['asset-1', 'unsynced']});
        expect(await service.syncAssetIds(['asset-1'])).toMatchObject({syncedCount: 1});
        const collection = writes.find(obj => obj.$type$ === 'FotosCollection');
        expect(collection).toMatchObject({name: 'Trip', photoHashes: new Set([CONTENT])});
        expect(collection.id).toBe(`fotos-gallery-collection:v1:${OWNER}:22b699dd-136c-407b-83f4-48f2e47b2b18`);
        expect(writes.find(obj => obj.$type$ === 'FotosGalleryAlbumBinding')).toMatchObject({
            name: 'Trip', collection: idOf(collection), photoHashes: new Set([CONTENT]),
        });
        expect(stored.get(`FotosManifest:fotos:${OWNER}`).albumBindings.size).toBe(1);
        expect(stored.get(`FotosManifest:fotos:${OWNER}`).collections.size).toBe(1);
        expect(mocks.listAlbumMembers).toHaveBeenCalledExactlyOnceWith('user-album', 0, 100, undefined);
    });
    it('releases the native asset snapshot after taking the requested recent items', async () => {
        const {service} = fixture();
        mocks.listAssets.mockResolvedValueOnce({assets: [asset('asset-1')], nextOffset: 1, cursor: 'recent-cursor'});
        expect(await service.syncRecentAssets(1)).toMatchObject({syncedCount: 1});
        expect(mocks.listAssets).toHaveBeenCalledExactlyOnceWith(0, 1, undefined);
        expect(mocks.releaseCursor).toHaveBeenCalledExactlyOnceWith('recent-cursor');
    });
    it('reports album failures alongside successful media publication', async () => {
        const {service, writes} = fixture();
        mocks.listAlbums.mockRejectedValueOnce(new Error('Photos albums unavailable'));
        expect(await service.syncAssetIds(['asset-1'])).toMatchObject({
            syncedCount: 1, albumSyncError: 'Photos albums unavailable',
        });
        expect(writes.some(obj => obj.$type$ === 'FotosManifest')).toBe(true);
    });
    it('preserves the owned album references when full access is narrowed during reconciliation', async () => {
        const {service, stored, writes} = fixture();
        const deviceLibrary = createHash('sha256').update('device-1').digest('hex');
        const id = `fotos-album:v1:${OWNER}:${deviceLibrary}:album`;
        const manifest = {$type$: 'FotosManifest', id: `fotos:${OWNER}`, entries: new Set(), collections: new Set(['album-ref'])};
        stored.set(`FotosManifest:fotos:${OWNER}`, manifest);
        mocks.objects.set('album-ref', {$type$: 'FotosCollection', id, name: 'Trip', photoHashes: new Set([CONTENT])});
        mocks.permissions
            .mockResolvedValueOnce({granted: true, accessPrivileges: 'all'})
            .mockResolvedValueOnce({granted: true, accessPrivileges: 'limited'});
        expect(await service.syncAssetIds([])).toMatchObject({
            albumSyncError: 'Gallery access changed during album reconciliation',
        });
        expect(stored.get(`FotosManifest:fotos:${OWNER}`)).toBe(manifest);
        expect(writes).toEqual([]);
    });
    it('applies incremental PhotoKit changes and drops removed local locators', async () => {
        const {service, stored, deps} = fixture();
        await service.syncAssetIds(['removed']);
        mocks.listener?.({inserted: ['inserted'], changed: [], removed: ['removed'],
            albumsChanged: true, requiresReload: false});
        await service.syncAssetIds([]);
        expect(mocks.inspect).toHaveBeenLastCalledWith('inserted', false, 512);
        await service.resolveOriginal(stored.get(`entry:${CONTENT}`));
        expect(mocks.originalFile).toHaveBeenCalledExactlyOnceWith('inserted', false);
        const book = stored.get('FotosDeviceBook:fotos-device-book:device-1');
        expect([...book.locators].map(ref => mocks.objects.get(ref as string).locator)).toEqual(['inserted']);
        expect(await new FotosMediaLibrarySync(deps).getLocalPhotoHashes()).toEqual(new Map([['inserted', CONTENT]]));
        expect(stored.get(`entry:${CONTENT}`)).toMatchObject({contentHash: CONTENT});
        await service.dispose();
        expect(mocks.unsubscribe).toHaveBeenCalledOnce();
    });
    it('does not persist locator retirement for removals reported under limited Photos access', async () => {
        const {service, stored, deps} = fixture();
        await service.syncAssetIds(['still-owned']);
        const before = stored.get('FotosDeviceBook:fotos-device-book:device-1');
        mocks.permissions.mockResolvedValue({granted: true, accessPrivileges: 'limited'});
        mocks.listener?.({inserted: [], changed: [], removed: ['still-owned'], albumsChanged: false, requiresReload: false});
        await service.syncAssetIds([]);
        expect(await service.getLocalPhotoHashes()).toEqual(new Map());
        expect(stored.get('FotosDeviceBook:fotos-device-book:device-1')).toBe(before);
        expect(await new FotosMediaLibrarySync(deps).getLocalPhotoHashes()).toEqual(new Map([['still-owned', CONTENT]]));
    });
    it('serializes concurrent service and inbox publication, preserving manifest extensions', async () => {
        const {service, deps, stored} = fixture();
        mocks.record.mockImplementation(async params => `observation:${params.context.source}`);
        stored.set(`FotosManifest:fotos:${OWNER}`, {$type$: 'FotosManifest', id: `fotos:${OWNER}`, entries: new Set(['old-entry']), collections: new Set(['album'])});
        mocks.objects.set('album', {id: 'fotos-album:v1:' + OWNER + ':' + 'b'.repeat(64) + ':album', name: 'Other device', photoHashes: new Set()});
        mocks.batches.mockResolvedValue([{items: [{batchId: 'batch', fileUri: 'file:///shared.png', originalName: 'shared.png'}]}]);
        await Promise.all([service.syncAssetIds(['asset-1']), new FotosMediaLibrarySync(deps).syncAssetIds(['asset-2']), service.importPendingSharedInbox()]);
        const manifest = stored.get(`FotosManifest:fotos:${OWNER}`);
        expect(manifest.entries.size).toBe(4); expect(manifest.collections).toEqual(new Set(['album']));
        expect(stored.get(`entry:${CONTENT}`).acquisitionObservations).toEqual(new Set(['observation:asset-1', 'observation:asset-2', 'observation:file:///shared.png']));
        expect(stored.get(`entry:${CONTENT}`).variants.size).toBe(5);
    });
    it('preserves the legacy global root without claiming entries of unknown ownership', async () => {
        const {service, stored} = fixture();
        const legacy = {$type$: 'FotosManifest', id: 'fotos', entries: new Set(['unknown-owner-entry'])};
        stored.set('FotosManifest:fotos', legacy); await service.syncAssetIds(['asset-1']);
        expect(stored.get('FotosManifest:fotos')).toBe(legacy);
        expect(stored.get(`FotosManifest:fotos:${OWNER}`).entries).not.toContain('unknown-owner-entry');
    });
    it('keeps Share Inbox ingest and arrival provenance, deleting only successful batches', async () => {
        mocks.batches.mockResolvedValue([{
            manifest: {batchId: 'batch', createdAt: '2026-10-21T12:00:00Z', items: []},
            items: [{batchId: 'batch', fileUri: 'file:///shared.png', originalName: 'shared.png', createdAt: '2026-10-21T12:00:00Z'}],
        }]);
        const {service, writes} = fixture();
        const result = await service.importPendingSharedInbox();
        expect(result).toMatchObject({syncedCount: 1, skippedCount: 0});
        expect(result.batches).toEqual([expect.objectContaining({
            batchId: 'batch',
            syncedCount: 1,
            syncedEntries: [expect.objectContaining({contentHash: CONTENT, originalName: 'shared.png', matchedExisting: false})],
        })]);
        expect(mocks.record.mock.calls[0][0].context).toMatchObject({surface: 'shared-file', source: 'file:///shared.png'});
        expect(mocks.record.mock.calls[0][0].context).not.toHaveProperty('reportedCaptureTime');
        expect(writes.find(obj => obj.role === 'original').blob).toBe('stored-blob');
        expect(writes.find(obj => obj.$type$ === 'FotosEntry')).not.toHaveProperty('capturedAt');
        expect(mocks.deleteBatch).toHaveBeenCalledOnce();
    });
    it('matches shared media against existing owned library entries by content hash without duplicating BLOBs', async () => {
        const {service, stored} = fixture();
        await service.syncAssetIds(['asset-1']);
        mocks.blob.mockClear();
        mocks.batches.mockResolvedValue([{
            manifest: {batchId: 'batch-matched', createdAt: '2026-11-30T10:00:00Z', items: []},
            items: [{batchId: 'batch-matched', fileUri: 'file:///IMG_0001.JPG', originalName: 'IMG_0001.JPG', mimeType: 'image/jpeg'}],
        }]);

        const summary = await service.importPendingSharedInbox();
        expect(summary).toMatchObject({
            batchCount: 1,
            requestedCount: 1,
            syncedCount: 1,
            skippedCount: 0,
        });
        expect(summary.batches?.[0]?.syncedEntries).toEqual([
            expect.objectContaining({
                contentHash: CONTENT,
                originalName: 'photo.jpg',
                matchedExisting: true,
            }),
        ]);
        expect(mocks.blob).not.toHaveBeenCalled();
        expect(stored.get(`entry:${CONTENT}`)).toMatchObject({
            folderPath: 'Photo Library',
            originalFilename: 'photo.jpg',
        });
        expect(mocks.deleteBatch).toHaveBeenCalledOnce();
    });
    it('ingests shared Android video items with an android locator and adds selections to collections in one batch', async () => {
        mocks.platform = 'android';
        const videoBytes = Uint8Array.of(9, 8, 7, 6, 5);
        const videoHash = createHash('sha256').update(videoBytes).digest('hex');
        const photoBytes = Uint8Array.of(1, 2, 3, 4);
        mocks.read.mockImplementation(async uri => uri === 'file:///clip.mp4' ? videoBytes : photoBytes);
        mocks.batches.mockResolvedValue([{
            manifest: {batchId: 'android-batch', createdAt: '2026-11-30T11:00:00Z', items: []},
            items: [
                {batchId: 'android-batch', fileUri: 'file:///clip.mp4', originalName: 'clip.mp4', mimeType: 'video/mp4'},
                {batchId: 'android-batch', fileUri: 'file:///still.jpg', originalName: 'still.jpg', mimeType: 'image/jpeg'},
            ],
        }]);

        const {service, writes} = fixture();
        const summary = await service.importPendingSharedInbox();
        expect(summary).toMatchObject({syncedCount: 2, skippedCount: 0});
        expect(writes.find(obj => obj.$type$ === 'FotosMediaLocator' && obj.locator === 'file:///clip.mp4')).toMatchObject({
            platform: 'android',
            kind: 'filesystem-path',
            scope: 'shared-cache',
        });
        expect(writes.find(obj => obj.$type$ === 'FotosEntry' && obj.contentHash === videoHash)).toMatchObject({
            mime: 'video/mp4',
            originalFilename: 'clip.mp4',
        });

        const created = await service.addPhotosToCollection([videoHash, CONTENT], {name: 'Road Trip'});
        expect(created).toMatchObject({
            addedCount: 2,
            alreadyPresentCount: 0,
            collection: {name: 'Road Trip', photoHashes: new Set([videoHash, CONTENT])},
        });

        const repeated = await service.addPhotosToCollection([videoHash], {id: created.collection.id});
        expect(repeated).toMatchObject({
            addedCount: 0,
            alreadyPresentCount: 1,
        });
    });
    it('uses native inspectLocalFile and sharded importFileAsBlob for large shared videos with bounded thumbnails', async () => {
        mocks.platform = 'ios';
        const videoHash = 'c'.repeat(64);
        mocks.inspectLocalFile.mockImplementation(async (uri: string) => ({
            contentHash: videoHash,
            byteSize: 450 * 1024 * 1024,
            width: 3840,
            height: 2160,
            thumbnailUri: uri === 'file:///4k-clip.mov' ? 'file:///thumbnail.jpg' : undefined,
        }));
        mocks.batches.mockResolvedValue([{
            manifest: {batchId: 'video-batch', createdAt: '2026-12-01T10:00:00Z', items: []},
            items: [{batchId: 'video-batch', fileUri: 'file:///4k-clip.mov', originalName: '4k-clip.mov', mimeType: 'video/quicktime'}],
        }]);

        const {service, writes} = fixture();
        const summary = await service.importPendingSharedInbox();
        expect(summary).toMatchObject({syncedCount: 1, skippedCount: 0});
        expect(mocks.inspectLocalFile).toHaveBeenCalledWith('file:///4k-clip.mov', 'video/quicktime', 512);
        expect(mocks.importBlob).toHaveBeenCalledWith('file:///4k-clip.mov');
        expect(mocks.dispatchArrival).toHaveBeenCalledWith({kind: 'blob', hash: 'imported-file-blob'});
        expect(mocks.read).toHaveBeenCalledExactlyOnceWith('file:///thumbnail.jpg');
        expect(writes.find(obj => obj.role === 'original')).toMatchObject({
            blob: 'imported-file-blob',
            byteSize: 450 * 1024 * 1024,
            width: 3840,
            height: 2160,
        });
        expect(writes.find(obj => obj.role === 'thumbnail')).toMatchObject({
            blob: 'stored-blob',
            mime: 'image/jpeg',
        });
        expect(writes.find(obj => obj.$type$ === 'FotosEntry')).toMatchObject({
            contentHash: videoHash,
            thumb: 'stored-blob',
            exifWidth: 3840,
            exifHeight: 2160,
        });
        expect(mocks.remove).toHaveBeenCalledWith('file:///thumbnail.jpg');
    });
    it('leaves publication roots unpublished on provenance failure', async () => {
        mocks.record.mockRejectedValueOnce(new Error('evidence unavailable'));
        const {service, writes} = fixture(); const result = await service.syncAssetIds(['asset-1']);
        expect(result).toMatchObject({syncedCount: 0, skippedCount: 1}); expect(result.issues[0].reason).toContain('evidence unavailable');
        expect(writes.some(obj => obj.$type$ === 'FotosEntry' || obj.$type$ === 'FotosManifest')).toBe(false);
    });
    it('does not publish a root when its owner access grant fails', async () => {
        mocks.access.mockRejectedValueOnce(new Error('access offline'));
        const {service, writes} = fixture();
        expect(await service.syncAssetIds(['asset-1'])).toMatchObject({syncedCount: 0, skippedCount: 1});
        expect(writes.some(obj => obj.$type$ === 'FotosManifest')).toBe(false);
    });
    it('requires an owner before writing any reference or BLOB', async () => {
        const {service, writes, deps} = fixture(); deps.getOwnerId = () => undefined;
        expect(await service.syncAssetIds(['asset-1'])).toMatchObject({syncedCount: 0, skippedCount: 1});
        expect(writes).toEqual([]); expect(mocks.blob).not.toHaveBeenCalled();
    });
    it('does not overwrite prior evidence after an operational read failure', async () => {
        const {service, writes, deps} = fixture(); deps.getObjectByIdHash = async () => {throw new Error('storage offline');};
        expect(await service.syncAssetIds(['asset-1'])).toMatchObject({syncedCount: 0, skippedCount: 1});
        expect(writes).toEqual([]); expect(mocks.record).not.toHaveBeenCalled();
    });
    it('auto-syncs unsynced local library assets in batches without prompting when permission is denied', async () => {
        mocks.permissions.mockResolvedValueOnce({granted: false, accessPrivileges: 'none'});
        const {service} = fixture();
        const denied = await service.syncLibrary();
        expect(denied).toMatchObject({permissionGranted: false, requestedCount: 0, syncedCount: 0});
        expect(mocks.listAssets).not.toHaveBeenCalled();
    });
    it('indexes new library assets incrementally, reports progress, attaches the change observer, and skips already-indexed assets', async () => {
        const progress: Array<{discoveredCount: number; processedCount: number; syncedCount: number}> = [];
        mocks.listAssets.mockImplementation(async (offset: number) => offset === 0 ? {
            assets: [
                {id: 'asset-1', filename: 'first.jpg', width: 2, height: 2, mediaType: 'photo', mediaSubtypes: [], duration: 0, favorite: false},
                {id: 'asset-2', filename: 'second.jpg', width: 2, height: 2, mediaType: 'photo', mediaSubtypes: [], duration: 0, favorite: false},
            ],
            nextOffset: 2,
            cursor: 'cursor-1',
        } : {
            assets: [
                {id: 'asset-3', filename: 'third.jpg', width: 2, height: 2, mediaType: 'photo', mediaSubtypes: [], duration: 0, favorite: false},
            ],
            nextOffset: undefined,
        });
        mocks.listAlbums.mockResolvedValue({
            albums: [{id: 'album-1', name: 'Favorites', kind: 'user'}],
            nextOffset: undefined,
        });
        mocks.listAlbumMembers.mockResolvedValue({
            assetIds: ['asset-1'],
            nextOffset: undefined,
        });
        const {service} = fixture();
        const firstPass = await service.syncLibrary({
            batchSize: 2,
            onProgress: value => progress.push({
                discoveredCount: value.discoveredCount,
                processedCount: value.processedCount,
                syncedCount: value.syncedCount,
            }),
        });
        expect(firstPass).toMatchObject({permissionGranted: true, requestedCount: 3, syncedCount: 3, skippedCount: 0});
        expect(progress[0]).toEqual({discoveredCount: 3, processedCount: 0, syncedCount: 0});
        expect(progress.at(-1)).toEqual({discoveredCount: 3, processedCount: 3, syncedCount: 3});
        expect(mocks.listener).toBeDefined();
        expect(mocks.listAlbums).toHaveBeenCalled();

        mocks.inspect.mockClear();
        const secondPass = await service.syncLibrary({batchSize: 2});
        expect(secondPass).toMatchObject({permissionGranted: true, requestedCount: 0, syncedCount: 0, skippedCount: 0});
        expect(mocks.inspect).not.toHaveBeenCalled();
    });
    it('stops cleanly between assets when cancelled mid-batch and preserves already-indexed items', async () => {
        mocks.listAssets.mockResolvedValue({
            assets: [
                {id: 'asset-1', filename: 'first.jpg', width: 2, height: 2, mediaType: 'photo', mediaSubtypes: [], duration: 0, favorite: false},
                {id: 'asset-2', filename: 'second.jpg', width: 2, height: 2, mediaType: 'photo', mediaSubtypes: [], duration: 0, favorite: false},
            ],
            nextOffset: undefined,
        });
        let cancelled = false;
        const {service} = fixture();
        const result = await service.syncLibrary({
            batchSize: 2,
            isCancelled: () => cancelled,
            onProgress: value => {
                if (value.processedCount >= 1) cancelled = true;
            },
        });
        expect(result).toMatchObject({permissionGranted: true, requestedCount: 2, syncedCount: 1, cancelled: true});
        expect(await service.getLocalPhotoHashes()).toEqual(new Map([['asset-1', CONTENT]]));
    });
    it('persists Source.checkpoint and deferred SourceEntry in the ONE DAG across restarts without re-scanning', async () => {
        mocks.listAssets.mockImplementation(async (offset: number) => offset === 0 ? {
            assets: [
                {id: 'asset-1', filename: 'local.jpg', width: 2, height: 2, mediaType: 'photo', mediaSubtypes: [], duration: 0, favorite: false, creationTime: 3000, modificationTime: 1000},
                {id: 'asset-2', filename: 'icloud.jpg', width: 2, height: 2, mediaType: 'photo', mediaSubtypes: [], duration: 0, favorite: false, creationTime: 2000, modificationTime: 2000},
            ],
            nextOffset: undefined,
        } : {assets: [], nextOffset: undefined});
        mocks.inspect.mockImplementation(async (id: string) => id === 'asset-2'
            ? {status: 'icloud-deferred', asset: {id: 'asset-2', filename: 'icloud.jpg', width: 2, height: 2, mediaType: 'photo', mediaSubtypes: [], duration: 0, favorite: false, creationTime: 2000, modificationTime: 2000}}
            : {status: 'available', contentHash: CONTENT, byteSize: 4, thumbnailUri: 'file:///tmp/thumb.jpg', asset: {id, filename: 'local.jpg', width: 2, height: 2, mediaType: 'photo', mediaSubtypes: [], duration: 0, favorite: false, creationTime: 3000, modificationTime: 1000}});

        // First app session: indexes asset-1, records deferred SourceEntry for asset-2, and checkpoints Source in the DAG.
        const shared = fixture();
        const pass1 = await shared.service.syncLibrary({mode: 'auto', batchSize: 10});
        expect(pass1).toMatchObject({permissionGranted: true, requestedCount: 2, syncedCount: 1});
        expect(pass1.deferredAssets).toHaveLength(1);
        const sourceObj = [...shared.stored.values()].find(obj => obj.$type$ === 'Source');
        expect(sourceObj?.checkpoint).toBeTruthy();
        expect(JSON.parse(sourceObj.checkpoint)).toMatchObject({v: 1, newestCreationTime: 3000, oldestScannedCreationTime: 2000});
        expect(typeof JSON.parse(sourceObj.checkpoint).completedAt).toBe('number');
        expect(sourceObj.predecessor).toBeTruthy();

        // Simulated cold app restart: fresh FotosMediaLibrarySync sharing ONLY the ONE DAG store (zero side-channel storage).
        mocks.inspect.mockClear();
        mocks.listAlbums.mockClear();
        const progressOnRestart: any[] = [];
        const restartedService = new FotosMediaLibrarySync(shared.deps);
        const pass2 = await restartedService.syncLibrary({
            mode: 'auto',
            onProgress: value => progressOnRestart.push(value),
        });
        expect(pass2).toMatchObject({permissionGranted: true, requestedCount: 0, syncedCount: 0, skippedCount: 0});
        expect(mocks.inspect).not.toHaveBeenCalled();
        expect(mocks.listAlbums).not.toHaveBeenCalled();
        expect(progressOnRestart).toEqual([]);
    });
    it('batches FotosManifest and FotosDeviceBook writes once per chunk and defers mid-sync library change notifications', async () => {
        mocks.listAssets.mockResolvedValue({
            assets: [
                {id: 'asset-1', filename: 'a.jpg', width: 2, height: 2, mediaType: 'photo', mediaSubtypes: [], duration: 0, favorite: false, creationTime: 3000},
                {id: 'asset-2', filename: 'b.jpg', width: 2, height: 2, mediaType: 'photo', mediaSubtypes: [], duration: 0, favorite: false, creationTime: 2000},
                {id: 'asset-3', filename: 'c.jpg', width: 2, height: 2, mediaType: 'photo', mediaSubtypes: [], duration: 0, favorite: false, creationTime: 1000},
            ],
            nextOffset: undefined,
        });
        mocks.inspect.mockImplementation(async (id: string) => ({
            status: 'available',
            contentHash: `${id.replace(/\D/g, '').padStart(1, '1')}`.repeat(64).slice(0, 64),
            byteSize: 4,
            thumbnailUri: 'file:///tmp/thumb.jpg',
            asset: {id, filename: `${id}.jpg`, width: 2, height: 2, mediaType: 'photo', mediaSubtypes: [], duration: 0, favorite: false},
        }));
        const {service, writes} = fixture();
        let firedChange = false;
        const result = await service.syncLibrary({
            batchSize: 3,
            onProgress: value => {
                if (!firedChange && value.processedCount === 1) {
                    firedChange = true;
                    mocks.listener?.({inserted: ['asset-4'], changed: [], removed: [], albumsChanged: false, requiresReload: false});
                }
            },
        });
        expect(result).toMatchObject({permissionGranted: true, requestedCount: 3, syncedCount: 3, skippedCount: 0});
        // Single 3-asset chunk should write FotosDeviceBook and FotosManifest once (not 3 times).
        const manifestWritesDuringSync = writes.filter(obj => obj.$type$ === 'FotosManifest');
        const deviceBookWritesDuringSync = writes.filter(obj => obj.$type$ === 'FotosDeviceBook');
        expect(manifestWritesDuringSync.length).toBeLessThanOrEqual(2);
        expect(deviceBookWritesDuringSync.length).toBe(1);
        // Deferred onLibraryChange for asset-4 flushes after syncLibrary completes.
        await vi.waitFor(() => expect(mocks.inspect).toHaveBeenCalledWith('asset-4', false, 512));
    });
    it('does not poison in-memory handled index when chunk publication fails, and keeps deferred changes paused on cancel', async () => {
        mocks.listAssets.mockResolvedValue({
            assets: [
                {id: 'asset-1', filename: 'a.jpg', width: 2, height: 2, mediaType: 'photo', mediaSubtypes: [], duration: 0, favorite: false, creationTime: 2000},
                {id: 'asset-2', filename: 'b.jpg', width: 2, height: 2, mediaType: 'photo', mediaSubtypes: [], duration: 0, favorite: false, creationTime: 1000},
            ],
            nextOffset: undefined,
        });
        mocks.inspect.mockImplementation(async (id: string) => ({
            status: 'available',
            contentHash: `${id.replace(/\D/g, '').padStart(1, '1')}`.repeat(64).slice(0, 64),
            byteSize: 4,
            thumbnailUri: 'file:///tmp/thumb.jpg',
            asset: {id, filename: `${id}.jpg`, width: 2, height: 2, mediaType: 'photo', mediaSubtypes: [], duration: 0, favorite: false},
        }));
        const {service} = fixture();
        // Fail manifest publish on first attempt: in-memory maps must remain uncommitted so retry indexes again.
        mocks.access.mockRejectedValueOnce(new Error('access offline'));
        await expect(service.syncLibrary({batchSize: 2})).rejects.toThrow('access offline');
        expect(await service.getLocalPhotoHashes()).toEqual(new Map());

        // Retry with cancellation mid-batch and a live change arriving while cancelling.
        mocks.inspect.mockClear();
        let cancelled = false;
        const resumed = await service.syncLibrary({
            batchSize: 2,
            isCancelled: () => cancelled,
            onProgress: value => {
                if (value.processedCount === 1) {
                    mocks.listener?.({inserted: ['asset-live'], changed: [], removed: [], albumsChanged: false, requiresReload: false});
                    cancelled = true;
                }
            },
        });
        expect(resumed).toMatchObject({cancelled: true, syncedCount: 1});
        // Live change must NOT fire immediately while backgrounded/cancelled.
        await new Promise(resolve => setTimeout(resolve, 20));
        expect(mocks.inspect).not.toHaveBeenCalledWith('asset-live', false, 512);

        // Once the next syncLibrary completes cleanly, the buffered live change drains.
        const finished = await service.syncLibrary({batchSize: 2});
        expect(finished).toMatchObject({syncedCount: 1});
        await vi.waitFor(() => expect(mocks.inspect).toHaveBeenCalledWith('asset-live', false, 512));
    });
    it('persists skipped gallery items and partial backfill progress in ONE across cold restarts', async () => {
        const libraryAssets: FotosPhotoKitAsset[] = [
            asset('asset-1', {filename: 'ok-1.jpg', creationTime: 4000, modificationTime: 1000}),
            asset('asset-2', {filename: 'icloud.jpg', creationTime: 3000, modificationTime: 2000}),
            asset('asset-3', {filename: 'broken.jpg', creationTime: 2000, modificationTime: 3000}),
            asset('asset-4', {filename: 'ok-2.jpg', creationTime: 1000, modificationTime: 4000}),
        ];
        mocks.listAssets.mockResolvedValue({assets: libraryAssets, nextOffset: undefined});
        mocks.inspect.mockImplementation(async (id: string) => {
            if (id === 'asset-2') {
                return {status: 'icloud-deferred', asset: libraryAssets[1]};
            }
            if (id === 'asset-3') {
                throw new Error('The Photos asset has no unmodified original photo or video resource');
            }
            const target = libraryAssets.find(item => item.id === id)!;
            return {
                status: 'available',
                contentHash: `${id.replace(/\D/g, '').padStart(1, '1')}`.repeat(64).slice(0, 64),
                byteSize: 4,
                thumbnailUri: 'file:///tmp/thumb.jpg',
                asset: target,
            };
        });

        // Session 1: processes 3 of 4 assets (1 synced, 1 deferred, 1 skipped), then cancels before asset-4.
        const shared = fixture();
        let cancelAfterThree = false;
        const pass1 = await shared.service.syncLibrary({
            mode: 'auto',
            batchSize: 4,
            isCancelled: () => cancelAfterThree,
            onProgress: value => {
                if (value.processedCount >= 3) cancelAfterThree = true;
            },
        });
        expect(pass1).toMatchObject({
            permissionGranted: true,
            requestedCount: 4,
            syncedCount: 1,
            skippedCount: 1,
            cancelled: true,
        });
        expect(pass1.deferredAssets).toHaveLength(1);
        expect(mocks.listAlbums).not.toHaveBeenCalled();

        // Session 2 (cold restart): hydrates exact persisted counts from ONE before syncing.
        mocks.inspect.mockClear();
        const restarted = new FotosMediaLibrarySync(shared.deps);
        expect(await restarted.getPersistedLibrarySyncStatus()).toEqual({
            discoveredCount: 4,
            processedCount: 3,
            syncedCount: 1,
            deferredCount: 1,
            skippedCount: 1,
        });

        const resumedProgress: Array<{
            discoveredCount: number;
            processedCount: number;
            syncedCount: number;
            deferredCount: number;
            skippedCount: number;
        }> = [];
        const pass2 = await restarted.syncLibrary({
            mode: 'auto',
            batchSize: 4,
            onProgress: value => resumedProgress.push({...value}),
        });
        expect(pass2).toMatchObject({permissionGranted: true, requestedCount: 1, syncedCount: 1, skippedCount: 0});
        // Only the remaining asset-4 should be inspected; synced/deferred/skipped items stay handled in ONE.
        expect(mocks.inspect).toHaveBeenCalledTimes(1);
        expect(mocks.inspect).toHaveBeenCalledWith('asset-4', false, 512);
        expect(resumedProgress[0]).toEqual({
            discoveredCount: 4,
            processedCount: 3,
            syncedCount: 1,
            deferredCount: 1,
            skippedCount: 1,
        });
        expect(resumedProgress.at(-1)).toEqual({
            discoveredCount: 4,
            processedCount: 4,
            syncedCount: 2,
            deferredCount: 1,
            skippedCount: 1,
        });

        // Session 3 (cold restart after completion): new asset at head uses incremental mode with cumulative progress.
        const newestAsset = asset('asset-5', {filename: 'new.jpg', creationTime: 5000, modificationTime: 5000});
        mocks.listAssets.mockResolvedValue({assets: [newestAsset, ...libraryAssets], nextOffset: undefined});
        mocks.inspect.mockClear();
        mocks.inspect.mockImplementation(async (id: string) => ({
            status: 'available',
            contentHash: '5'.repeat(64),
            byteSize: 4,
            thumbnailUri: 'file:///tmp/thumb.jpg',
            asset: id === 'asset-5' ? newestAsset : libraryAssets[0],
        }));
        const restarted3 = new FotosMediaLibrarySync(shared.deps);
        const persistedBeforeHead = await restarted3.getPersistedLibrarySyncStatus();
        expect(persistedBeforeHead).toMatchObject({
            discoveredCount: 4,
            processedCount: 4,
            syncedCount: 2,
            deferredCount: 1,
            skippedCount: 1,
        });
        expect(typeof persistedBeforeHead.completedAt).toBe('number');

        const incrementalProgress: Array<{
            discoveredCount: number;
            processedCount: number;
            syncedCount: number;
            deferredCount: number;
            skippedCount: number;
        }> = [];
        const pass3 = await restarted3.syncLibrary({
            mode: 'auto',
            onProgress: value => incrementalProgress.push({...value}),
        });
        expect(pass3).toMatchObject({requestedCount: 1, syncedCount: 1, skippedCount: 0});
        expect(incrementalProgress.at(-1)).toEqual({
            discoveredCount: 5,
            processedCount: 5,
            syncedCount: 3,
            deferredCount: 1,
            skippedCount: 1,
        });
        expect(await restarted3.getPersistedLibrarySyncStatus()).toMatchObject({
            discoveredCount: 5,
            processedCount: 5,
            syncedCount: 3,
            deferredCount: 1,
            skippedCount: 1,
        });
    });
});
describe('TV-HD collection preview variants', () => {
    async function syncPhotoCollection(name = 'Trip') {
        mocks.read.mockImplementation(async uri =>
            uri === 'file:///thumbnail.jpg' || uri === 'file:///preview.jpg' ? JPEG : Uint8Array.of(1, 2, 3, 4));
        const {service, stored, writes, deps} = fixture();
        expect(await service.syncAssetIds(['asset-1'])).toMatchObject({syncedCount: 1});
        const {collection} = await service.addPhotosToCollection([CONTENT], {name});
        mocks.blob.mockClear();
        mocks.preview.mockClear();
        mocks.remove.mockClear();
        return {service, stored, writes, deps, collection};
    }

    it('generates a 1920px preview once per collection photo and reports progress', async () => {
        const {service, stored, writes, collection} = await syncPhotoCollection();
        const progress: Array<{collectionId: string; processedCount: number; totalCount: number}> = [];
        const summary = await service.ensureCollectionPreviewVariants(collection.id,
            {onProgress: value => progress.push({...value})});
        expect(summary).toEqual({collectionId: collection.id, totalCount: 1, generatedCount: 1, skippedCount: 0});
        expect(mocks.preview).toHaveBeenCalledExactlyOnceWith('asset-1', 1920, false);
        expect(mocks.blob).toHaveBeenCalledExactlyOnceWith(JPEG);
        const preview = writes.find(obj => obj.role === 'preview');
        expect(preview).toMatchObject({blob: 'stored-blob', mime: 'image/jpeg', width: 1920, height: 1080,
            family: `entry:${CONTENT}`, derivedFrom: `variant:${CONTENT}:original`});
        expect(stored.get(`entry:${CONTENT}`).variants.size).toBe(3);
        expect(progress).toEqual([{collectionId: collection.id, processedCount: 1, totalCount: 1}]);
        expect(mocks.remove).toHaveBeenCalledWith('file:///preview.jpg');
    });

    it('reuses the stored preview on re-share without regenerating bytes', async () => {
        const {service, stored, writes, collection} = await syncPhotoCollection();
        expect(await service.ensureCollectionPreviewVariants(collection.id)).toMatchObject({generatedCount: 1, skippedCount: 0});
        const writeCount = writes.length;
        mocks.preview.mockClear();
        mocks.blob.mockClear();
        mocks.remove.mockClear();
        expect(await service.ensureCollectionPreviewVariants(collection.id)).toMatchObject(
            {totalCount: 1, generatedCount: 0, skippedCount: 1});
        expect(mocks.preview).not.toHaveBeenCalled();
        expect(mocks.blob).not.toHaveBeenCalled();
        expect(writes).toHaveLength(writeCount);
        expect(stored.get(`entry:${CONTENT}`).variants.size).toBe(3);
    });

    it('prepares previews before publishing a collection share', async () => {
        const {service, stored, collection} = await syncPhotoCollection();
        const peer = 'b'.repeat(64);
        await service.shareCollectionWithPeer(collection.id, peer, async () => {});
        expect(mocks.preview).toHaveBeenCalledExactlyOnceWith('asset-1', 1920, false);
        expect(stored.get(`entry:${CONTENT}`).variants.size).toBe(3);
        const share = vi.mocked(shareFotosMobileCollection);
        expect(share).toHaveBeenCalledTimes(1);
        expect(share.mock.calls[0][0]).toBe(OWNER);
        expect(share.mock.calls[0][2]).toBe(collection.id);
        expect(share.mock.calls[0][3]).toBe(peer);
    });

    it('skips videos gracefully without calling previewFile', async () => {
        mocks.nativeOriginal.mockReturnValueOnce(Uint8Array.of(7, 7, 7));
        mocks.asset.mockResolvedValueOnce(
            asset('video-1', {filename: 'clip.mov', mediaType: 'video', mimeType: 'video/quicktime'}));
        const {service, writes} = fixture();
        expect(await service.syncAssetIds(['video-1'])).toMatchObject({syncedCount: 1});
        const videoHash = createHash('sha256')
            .update(normalizeImageBytesForContentHash(Uint8Array.of(7, 7, 7))).digest('hex');
        const {collection} = await service.addPhotosToCollection([videoHash], {name: 'Clips'});
        mocks.preview.mockClear();
        mocks.blob.mockClear();
        const summary = await service.ensureCollectionPreviewVariants(collection.id);
        expect(summary).toEqual({collectionId: collection.id, totalCount: 1, generatedCount: 0, skippedCount: 1});
        expect(mocks.preview).not.toHaveBeenCalled();
        expect(mocks.blob).not.toHaveBeenCalled();
        expect(writes.some(obj => obj.role === 'preview')).toBe(false);
    });

    it('deletes the preview temp file when validation fails', async () => {
        const {service, stored, collection} = await syncPhotoCollection();
        mocks.previewDimensions.mockImplementationOnce(() => { throw new Error('Invalid JPEG frame'); });
        const summary = await service.ensureCollectionPreviewVariants(collection.id);
        expect(summary).toEqual({collectionId: collection.id, totalCount: 1, generatedCount: 0, skippedCount: 1});
        expect(mocks.remove).toHaveBeenCalledWith('file:///preview.jpg');
        expect(mocks.blob).not.toHaveBeenCalled();
        expect(stored.get(`entry:${CONTENT}`).variants.size).toBe(2);
    });

    it('reuses a small share-inbox original as the TV preview without native export', async () => {
        mocks.read.mockImplementation(async uri => uri === 'file:///still.jpg' ? JPEG : Uint8Array.of(1, 2, 3, 4));
        mocks.batches.mockResolvedValue([{
            manifest: {batchId: 'inbox', createdAt: '2026-11-30T10:00:00Z', items: []},
            items: [{batchId: 'inbox', fileUri: 'file:///still.jpg', originalName: 'still.jpg', mimeType: 'image/jpeg'}],
        }]);
        const {service, stored, writes} = fixture();
        expect(await service.importPendingSharedInbox()).toMatchObject({syncedCount: 1});
        const inboxHash = createHash('sha256').update(normalizeImageBytesForContentHash(JPEG)).digest('hex');
        const {collection} = await service.addPhotosToCollection([inboxHash], {name: 'Inbox'});
        mocks.preview.mockClear();
        mocks.blob.mockClear();
        const summary = await service.ensureCollectionPreviewVariants(collection.id);
        expect(summary).toEqual({collectionId: collection.id, totalCount: 1, generatedCount: 1, skippedCount: 0});
        expect(mocks.preview).not.toHaveBeenCalled();
        expect(mocks.blob).not.toHaveBeenCalled();
        expect(writes.find(obj => obj.role === 'preview')).toMatchObject({blob: 'stored-blob', mime: 'image/jpeg'});
        expect(stored.get(`entry:${inboxHash}`).variants.size).toBe(2);
    });
});

describe('Zero-copy full-image CHUM sharing (Camera Roll + Favorites + manual)', () => {
    it('shares the last N Camera Roll pictures and Favorites with full original BLOB hashes served directly from the gallery over CHUM without copying into ONE storage', async () => {
        const rawBytesByAsset: Record<string, Uint8Array> = {
            'recent-1': Uint8Array.from([10, 11, 12, 13]),
            'recent-2': Uint8Array.from([20, 21, 22, 23]),
            'older-fav': Uint8Array.from([30, 31, 32, 33]),
        };
        const rawHashes: Record<string, string> = Object.fromEntries(
            Object.entries(rawBytesByAsset).map(([id, bytes]) => [
                id,
                createHash('sha256').update(bytes).digest('hex'),
            ]),
        );
        mocks.read.mockImplementation(async uri => {
            if (uri === 'file:///thumbnail.jpg') return JPEG;
            const match = /^file:\/\/\/orig-(.+)$/.exec(uri);
            return match ? rawBytesByAsset[match[1]] : Uint8Array.of(1, 2, 3, 4);
        });
        mocks.originalFile.mockImplementation(async (id: string) => `file:///orig-${id}`);
        const libraryAssets: FotosPhotoKitAsset[] = [
            asset('recent-1', {filename: 'r1.heic', creationTime: 5000, favorite: false}),
            asset('video-1', {filename: 'clip.mov', mediaType: 'video', mimeType: 'video/quicktime', creationTime: 4500, favorite: true}),
            asset('recent-2', {filename: 'r2.heic', creationTime: 4000, favorite: false}),
            asset('older-nonfav', {filename: 'old.heic', creationTime: 3000, favorite: false}),
            asset('older-fav', {filename: 'fav.heic', creationTime: 2000, favorite: true}),
        ];
        const hashes: Record<string, string> = {
            'recent-1': '1'.repeat(64),
            'recent-2': '2'.repeat(64),
            'older-nonfav': '3'.repeat(64),
            'older-fav': '4'.repeat(64),
        };
        mocks.listAssets.mockResolvedValue({assets: libraryAssets, nextOffset: undefined});
        mocks.inspect.mockImplementation(async (id: string) => {
            const target = libraryAssets.find(item => item.id === id)!;
            return {
                status: 'available',
                contentHash: hashes[id] ?? '9'.repeat(64),
                blobHash: rawHashes[id] ?? '8'.repeat(64),
                byteSize: 4_500_000,
                thumbnailUri: 'file:///thumbnail.jpg',
                asset: target,
            };
        });

        const {service, writes, deps} = fixture();
        const summary = await service.syncLibrary({
            mode: 'auto',
            sharePolicy: {recentCameraRollCount: 2, includeFavorites: true},
        });

        expect(summary.syncedCount).toBe(3);
        expect(summary.syncedEntries.map(item => item.assetId)).toEqual(['recent-1', 'recent-2', 'older-fav']);
        // Videos and non-favorite older photos are never inspected or shared.
        expect(mocks.inspect).not.toHaveBeenCalledWith('video-1', expect.anything(), expect.anything());
        expect(mocks.inspect).not.toHaveBeenCalledWith('older-nonfav', expect.anything(), expect.anything());
        // Full original BLOB hashes are attached to original variants without copying originals or previews into ONE storage.
        const originalVariants = writes.filter(obj => obj.$type$ === 'FotosMediaVariant' && obj.role === 'original');
        expect(originalVariants).toHaveLength(3);
        expect(originalVariants.map(variant => variant.blob)).toEqual([
            rawHashes['recent-1'],
            rawHashes['recent-2'],
            rawHashes['older-fav'],
        ]);
        expect(mocks.importBlob).not.toHaveBeenCalled();
        expect(mocks.preview).not.toHaveBeenCalled();
        expect(writes.some(obj => obj.$type$ === 'FotosMediaVariant' && obj.role === 'preview')).toBe(false);
        expect(mocks.originalFile).not.toHaveBeenCalled();

        // CHUM serves the full original directly on demand from Apple Photos without copying into ONE storage.
        const targetBlobHash = rawHashes['recent-1'] as any;
        expect(await service.hasExternalBlob(targetBlobHash)).toBe(true);
        const stream = await service.openExternalBlobReadStream(targetBlobHash, undefined);
        expect(stream).toBeDefined();
        const chunks: Uint8Array[] = [];
        stream!.onData.addListener(chunk => {
            chunks.push(chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk));
        });
        await stream!.promise;
        expect(Buffer.concat(chunks)).toEqual(Buffer.from(rawBytesByAsset['recent-1']));
        expect(mocks.originalFile).toHaveBeenCalledExactlyOnceWith('recent-1', true);
        expect(mocks.remove).toHaveBeenCalledWith('file:///orig-recent-1');

        // Cold restart hydrates the blobHash -> assetId index directly from FotosDeviceBook.
        await service.dispose();
        expect(mocks.unregisterExternalBlobProvider).toHaveBeenCalledOnce();
        const restarted = new FotosMediaLibrarySync(deps);
        expect(await restarted.hasExternalBlob(rawHashes['older-fav'] as any)).toBe(true);
        await restarted.dispose();
    });

    it('rejects external BLOB streaming cleanly when the gallery file no longer matches the expected SHA-256', async () => {
        const rawBytes = Uint8Array.from([1, 2, 3, 4]);
        const rawBlobHash = createHash('sha256').update(rawBytes).digest('hex');
        mocks.inspect.mockResolvedValue({
            status: 'available',
            contentHash: CONTENT,
            blobHash: rawBlobHash,
            byteSize: rawBytes.length,
            thumbnailUri: 'file:///thumbnail.jpg',
            asset: asset('asset-1'),
        });
        const {service} = fixture();
        await service.syncAssetIds(['asset-1']);

        // Mutate returned original bytes so raw SHA-256 mismatches.
        mocks.read.mockResolvedValue(Uint8Array.from([9, 9, 9, 9]));
        const stream = await service.openExternalBlobReadStream(rawBlobHash as any, undefined);
        expect(stream).toBeDefined();
        stream!.onData.addListener(() => {});
        await expect(stream!.promise).rejects.toMatchObject({name: 'FileNotFoundError'});
        expect(mocks.remove).toHaveBeenCalledWith('file:///temporary-original.jpg');
        await service.dispose();
    });

    it('upgrades legacy locator-only entries to full original BLOB references on share without copying media', async () => {
        const rawBytes = Uint8Array.from([1, 2, 3, 4]);
        const rawBlobHash = createHash('sha256').update(rawBytes).digest('hex');
        // First index as a legacy build without blobHash.
        const {service, stored, writes} = fixture();
        await service.syncAssetIds(['asset-1']);
        expect(writes.find(obj => obj.$type$ === 'FotosMediaVariant' && obj.role === 'original')?.blob).toBeUndefined();

        // Now inspectOriginal supplies blobHash; manual share upgrades the original variant without copying bytes.
        mocks.inspect.mockResolvedValue({
            status: 'available',
            contentHash: CONTENT,
            blobHash: rawBlobHash,
            byteSize: rawBytes.length,
            asset: asset('asset-1'),
        });
        mocks.blob.mockClear();
        const summary = await service.syncAssetIds(['asset-1'], false, {ensureOriginals: true});
        expect(summary.syncedCount).toBe(1);
        expect(mocks.blob).not.toHaveBeenCalled();
        expect(mocks.importBlob).not.toHaveBeenCalled();
        expect(mocks.preview).not.toHaveBeenCalled();
        const upgradedOriginal = writes.filter(obj => obj.$type$ === 'FotosMediaVariant' && obj.role === 'original').at(-1);
        expect(upgradedOriginal?.blob).toBe(rawBlobHash);
        expect(await service.hasExternalBlob(rawBlobHash as any)).toBe(true);
        expect(stored.get(`entry:${CONTENT}`).variants.size).toBeGreaterThanOrEqual(2);
        await service.dispose();
    });

    it('skips automatic photo sharing when both recent count is 0 and favorites are disabled', async () => {
        mocks.listAssets.mockResolvedValue({
            assets: [asset('recent-1', {filename: 'r1.jpg', favorite: true})],
            nextOffset: undefined,
        });
        const {service} = fixture();
        const summary = await service.syncLibrary({
            mode: 'auto',
            sharePolicy: {recentCameraRollCount: 0, includeFavorites: false},
        });
        expect(summary).toMatchObject({permissionGranted: true, requestedCount: 0, syncedCount: 0});
        expect(mocks.listAssets).not.toHaveBeenCalled();
        expect(mocks.inspect).not.toHaveBeenCalled();
        await service.dispose();
    });

    it('shares a manual collection in a single manifest/entry pass without hydrating SourceEntry or FotosDeviceBook when assetIdHints is supplied', async () => {
        const rawBytes = Uint8Array.from([1, 2, 3, 4]);
        const rawBlobHash = createHash('sha256').update(rawBytes).digest('hex');
        const {service, deps, stored, writes} = fixture();
        // Legacy index without original blobHash so shareCollectionWithPeer needs both original backfill and preview.
        await service.syncAssetIds(['asset-1']);
        const {collection} = await service.addPhotosToCollection([CONTENT], {name: 'xmas'});
        await service.dispose();

        // Simulate a cold service instance where neither FotosDeviceBook nor SourceEntry index is hydrated.
        const readIdHashes: string[] = [];
        const trackedDeps = {
            ...deps,
            getObjectByIdHash: async (idHash: string) => {
                readIdHashes.push(idHash);
                return deps.getObjectByIdHash(idHash);
            },
        };
        const restarted = new FotosMediaLibrarySync(trackedDeps);
        writes.length = 0;
        mocks.inspect.mockClear();
        mocks.preview.mockClear();
        mocks.inspect.mockResolvedValue({
            status: 'available',
            contentHash: CONTENT,
            blobHash: rawBlobHash,
            byteSize: rawBytes.length,
            asset: asset('asset-1'),
        });

        const peer = 'b'.repeat(64);
        await restarted.shareCollectionWithPeer(collection.id, peer, async () => {}, {
            allowNetworkAccess: true,
            snapshotBlobPolicy: 'exclude-video-originals',
            assetIdHints: {[CONTENT]: 'asset-1'},
        });

        // Must never hydrate MediaBook/SourceEntry or FotosDeviceBook locators during a hinted manual share.
        expect(readIdHashes.some(id => id.startsWith('Book:') || id.startsWith('Source:'))).toBe(false);
        // Combined pass: at most one FotosEntry write and one FotosManifest write for both original backfill and preview.
        expect(writes.filter(obj => obj.$type$ === 'FotosEntry')).toHaveLength(1);
        expect(writes.filter(obj => obj.$type$ === 'FotosManifest')).toHaveLength(1);
        expect(stored.get(`entry:${CONTENT}`).variants.size).toBe(3);
        expect(mocks.inspect).toHaveBeenCalledExactlyOnceWith('asset-1', true);
        expect(mocks.preview).toHaveBeenCalledExactlyOnceWith('asset-1', 1920, true);
        await restarted.dispose();
    });

    it('skips original BLOB backfill on videos when sharing with exclude-video-originals policy', async () => {
        mocks.nativeOriginal.mockReturnValueOnce(Uint8Array.of(7, 7, 7));
        mocks.asset.mockResolvedValueOnce(
            asset('video-1', {filename: 'clip.mov', mediaType: 'video', mimeType: 'video/quicktime'}));
        const {service, writes} = fixture();
        await service.syncAssetIds(['video-1']);
        const videoHash = createHash('sha256')
            .update(normalizeImageBytesForContentHash(Uint8Array.of(7, 7, 7))).digest('hex');
        const {collection} = await service.addPhotosToCollection([videoHash], {name: 'Clips'});
        writes.length = 0;
        mocks.inspect.mockClear();
        mocks.preview.mockClear();

        const peer = 'b'.repeat(64);
        await service.shareCollectionWithPeer(collection.id, peer, async () => {}, {
            allowNetworkAccess: true,
            snapshotBlobPolicy: 'exclude-video-originals',
            assetIdHints: {[videoHash]: 'video-1'},
        });

        expect(mocks.inspect).not.toHaveBeenCalled();
        expect(mocks.preview).not.toHaveBeenCalled();
        expect(writes.filter(obj => obj.$type$ === 'FotosManifest')).toHaveLength(0);
        await service.dispose();
    });
});
