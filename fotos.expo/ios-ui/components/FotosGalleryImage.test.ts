import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import type {FotosEntry} from '@refinio/fotos.core';

const fake = vi.hoisted(() => ({
    states: [] as unknown[],
    effects: [] as Array<{deps: unknown[]; cleanup?: () => void}>,
    pending: [] as Array<() => void>,
    cursor: 0,
    listeners: new Set<(event: unknown) => void>(),
    stat: vi.fn(), inspectFile: vi.fn(), locateThumb: vi.fn(), readOriginal: vi.fn(), readVariant: vi.fn(),
    files: new Map<string, Uint8Array>(),
}));

// Render the component's hook boundary without a device renderer. Effect deps
// and state survive each render, including unchanged cached FotosEntry refs.
vi.mock('react', async importOriginal => ({
    ...await importOriginal<typeof import('react')>(),
    useMemo: (create: () => unknown, deps: unknown[]) => {
        const index = fake.cursor++;
        const prior = fake.effects[index];
        if (!prior || !deps.every((value, i) => Object.is(value, prior.deps[i]))) {
            fake.effects[index] = {deps};
            fake.states[index] = create();
        }
        return fake.states[index];
    },
    useState: (initial: unknown) => {
        const index = fake.cursor++;
        if (!(index in fake.states)) fake.states[index] = initial;
        return [fake.states[index], (next: unknown) => {fake.states[index] = next;}];
    },
    useEffect: (effect: () => void | (() => void), deps: unknown[]) => {
        const index = fake.cursor++;
        const prior = fake.effects[index];
        if (prior && deps.every((value, i) => Object.is(value, prior.deps[i]))) return;
        fake.pending.push(() => {
            prior?.cleanup?.();
            fake.effects[index] = {deps, cleanup: effect() || undefined};
        });
    },
}));
vi.mock('react-native', () => ({Image: 'Image', View: 'View', StyleSheet: {absoluteFill: {}, create: (value: unknown) => value}}));
vi.mock('lucide-react-native', () => ({Film: 'Film'}));
vi.mock('@refinio/media.expo', () => ({requireMediaExpoImage: () => 'PhotoKitImage', getMediaExpo: () => ({inspectLocalFile: fake.inspectFile})}));
vi.mock('@refinio/one.core-expo/system/storage-base', () => ({normalizeFilename: fake.locateThumb}));
vi.mock('@refinio/one.core/lib/instance.js', () => ({getInstanceIdHash: () => 'test-instance'}));
vi.mock('@refinio/one.core/lib/storage-unversioned-objects.js', () => ({getObjectWithType: fake.readVariant}));
vi.mock('@refinio/fotos.core/filesystem', () => ({readFotosOriginal: fake.readOriginal, FOTOS_THUMBNAIL_MAX_EDGE: 512}));
vi.mock('@refinio/one.core/lib/chum-sync.js', () => ({onChumImportBatch: {addListener: (listener: (event: unknown) => void) => {
    fake.listeners.add(listener);
    return () => fake.listeners.delete(listener);
}}}));
vi.mock('expo-file-system', () => ({Paths: {cache: 'cache'}, File: class {
    uri: string;
    constructor(root: string, name?: string) {this.uri = name ? `file:///cache/${name}` : root;}
    get exists() {fake.stat(this.uri); return fake.files.has(this.uri);}
    delete() {fake.files.delete(this.uri);}
    moveSync(dst: {uri: string}) {
        const bytes = fake.files.get(this.uri);
        if (!bytes) throw Error('missing source');
        fake.files.set(dst.uri, bytes);
        this.delete();
        this.uri = dst.uri;
    }
    async move(dst: {uri: string}) {this.moveSync(dst);}
    write(bytes: Uint8Array) {fake.files.set(this.uri, bytes);}
}}));

import {FotosGalleryImage, setGalleryScrubbing} from './FotosGalleryImage';
import {clearGalleryPreviewCache} from '../services/FotosGalleryPreview';

const entry: FotosEntry = {$type$: 'FotosEntry', contentHash: 'a'.repeat(64), streamId: 'library', mime: 'image/jpeg', size: 12,
    variants: new Set(['variant-hash' as any])};

const thumbHash = 'b'.repeat(64);
const storedUri = `file:///one/objects/${thumbHash}`;
const originalUri = `file:///cache/fotos-preview-test-instance-${entry.contentHash}.jpg`;
const derivedUri = `file:///cache/fotos-preview-test-instance-${entry.contentHash}-512.jpg`;

function render(current: FotosEntry = entry, asset?: {id: string; modificationTime?: number; hasAdjustments?: boolean}, resizeMode: 'cover' | 'contain' = 'cover', localAssetId?: string) {
    fake.cursor = 0;
    const result = FotosGalleryImage({item: {entry: current, asset, localAssetId}, resizeMode});
    for (const effect of fake.pending.splice(0)) effect();
    return result;
}
async function settle() {await new Promise(resolve => setImmediate(resolve));}
function arrive(kind: string, hash: string, type = kind === 'blob' ? 'BLOB' : 'FotosMediaVariant') {
    for (const listener of fake.listeners) listener({batch: {imported: [{kind, hash, type}]}});
}
function missing() {return Object.assign(new Error('Media has not arrived'), {name: 'FileNotFoundError'});}

beforeEach(() => {
    vi.resetAllMocks();
    clearGalleryPreviewCache();
    fake.states = []; fake.effects = []; fake.pending = []; fake.cursor = 0;
    fake.listeners.clear(); fake.files.clear();
    fake.locateThumb.mockImplementation((hash: string) => `file:///one/objects/${hash}`);
    fake.inspectFile.mockResolvedValue({});
    fake.readVariant.mockResolvedValue({role: 'original', blob: 'original-blob', contentHash: entry.contentHash});
});
afterEach(() => {for (const effect of fake.effects) effect?.cleanup?.();});

describe('visible gallery media arrivals with an unchanged cached entry', () => {
    it('replaces an empty thumbnail after its exact BLOB arrives, ignoring unrelated arrivals', async () => {
        const current = {...entry, thumb: thumbHash as FotosEntry['thumb']};
        render(current)?.props.onError();
        expect(render(current)).toBeNull();
        fake.files.set(storedUri, new Uint8Array([1]));
        arrive('blob', 'unrelated');
        expect(render(current)).toBeNull();
        arrive('blob', thumbHash);
        expect(render(current)?.props.source.uri).toBe(storedUri);
        expect(fake.listeners.size).toBe(0);
    });

    it('retries a thumbnail that arrived between the decoder failure and subscription', () => {
        const current = {...entry, thumb: thumbHash as FotosEntry['thumb'], size: 20 * 1024 * 1024};
        const image = render(current);
        expect(image?.props.source.uri).toBe(storedUri);
        expect(fake.stat).not.toHaveBeenCalled();
        image?.props.onError();
        fake.files.set(storedUri, new Uint8Array([1]));
        arrive('blob', thumbHash);
        render(current);
        expect(render(current)?.props.source.uri).toBe(storedUri);
        expect(fake.listeners.size).toBe(0);
    });

    it('uses a remembered preview while waiting for a published thumbnail', async () => {
        fake.files.set(derivedUri, new Uint8Array([5]));
        const current = {...entry, thumb: thumbHash as FotosEntry['thumb']};
        render(current)?.props.onError();
        render(current);
        await settle();
        expect(render(current)?.props.source.uri).toBe(derivedUri);
        fake.files.set(storedUri, new Uint8Array([1]));
        arrive('blob', thumbHash);
        expect(render(current)?.props.source.uri).toBe(storedUri);
        expect(fake.readOriginal).not.toHaveBeenCalled();
        expect(fake.inspectFile).not.toHaveBeenCalled();
    });

    it('uses the stored file on first paint and reacts to a replaced reference on a recycled tile', () => {
        fake.files.set(storedUri, new Uint8Array([1]));
        const current = {...entry, updatedAt: new Date(100).toISOString(), thumb: thumbHash as FotosEntry['thumb']};
        const asset = {id: 'photo', modificationTime: 100};
        expect(render(current, asset)?.props.source.uri).toBe(storedUri);
        const replacement = 'c'.repeat(64);
        const changed = {...current, thumb: replacement as FotosEntry['thumb']};
        const missing = render(changed, asset);
        expect(fake.stat).not.toHaveBeenCalled();
        missing?.props.onError();
        expect(render(changed, asset)?.type).toBe('PhotoKitImage');
        const nextUri = `file:///one/objects/${replacement}`;
        fake.files.set(nextUri, new Uint8Array([2]));
        arrive('blob', replacement);
        expect(render(changed, asset)?.props.source.uri).toBe(nextUri);
        expect(fake.listeners.size).toBe(0);
    });

    it('requests the current native rendition for local edits and full-screen viewing', () => {
        fake.files.set(storedUri, new Uint8Array([1]));
        const current = {...entry, updatedAt: new Date(100).toISOString(), thumb: thumbHash as FotosEntry['thumb']};
        expect(render(current, {id: 'photo', modificationTime: 100.1})?.props.source.uri).toBe(storedUri);
        expect(render(current, {id: 'photo', modificationTime: 100, hasAdjustments: true})?.type).toBe('PhotoKitImage');
        expect(render(current, {id: 'photo', modificationTime: 101})?.type).toBe('PhotoKitImage');
        expect(render(current, {id: 'photo', modificationTime: 100}, 'contain')?.type).toBe('PhotoKitImage');
    });

    it('renders indexed device locators natively until current PHAsset metadata is available', () => {
        fake.files.set(storedUri, new Uint8Array([1]));
        const current = {...entry, updatedAt: new Date(100).toISOString(), thumb: thumbHash as FotosEntry['thumb']};
        const image = render(current, undefined, 'cover', 'outside-first-page');
        expect(image?.type).toBe('PhotoKitImage');
        expect(image?.props.assetId).toBe('outside-first-page');
        expect(fake.locateThumb).not.toHaveBeenCalled();
        expect(fake.readOriginal).not.toHaveBeenCalled();
        expect(render(current, undefined, 'contain', 'outside-first-page')?.type).toBe('PhotoKitImage');
        // A newly read native locator has precedence over the remembered one.
        expect(render(current, {id: 'current-page', hasAdjustments: true}, 'cover', 'outside-first-page')?.props.assetId).toBe('current-page');
    });

    it.each(['variant', 'original BLOB'])('replaces an empty original after its %s arrives', async late => {
        let available = false;
        fake.readVariant.mockImplementation(async () => {
            if (late === 'variant' && !available) throw missing();
            return {role: 'original', blob: 'original-blob', contentHash: entry.contentHash};
        });
        fake.readOriginal.mockImplementation(async () => {
            if (!available) throw missing();
            return {content: new Uint8Array([1, 2, 3]).buffer};
        });
        expect(render()).toBeNull();
        await settle();
        expect(render()).toBeNull();
        const reads = fake.readOriginal.mock.calls.length;
        arrive('blob', 'unrelated');
        await settle();
        expect(fake.readOriginal).toHaveBeenCalledTimes(reads);
        available = true;
        arrive(late === 'variant' ? 'object' : 'blob', late === 'variant' ? 'variant-hash' : 'original-blob');
        await settle();
        const image = render();
        expect(image?.type).toBe('Image');
        expect(image?.props.source.uri).toBe(originalUri);
        expect(fake.files.get(image!.props.source.uri)).toEqual(new Uint8Array([1, 2, 3]));
        expect(fake.listeners.size).toBe(0);
    });

    it('reads a healthy original once without separately reading variants and detaches when ready', async () => {
        fake.readOriginal.mockResolvedValue({content: new Uint8Array([1, 2, 3]).buffer});
        render();
        await settle();
        expect(render()?.type).toBe('Image');
        expect(fake.readOriginal).toHaveBeenCalledOnce();
        expect(fake.readVariant).not.toHaveBeenCalled();
        expect(fake.listeners.size).toBe(0);
        arrive('object', 'variant-hash');
        arrive('blob', 'original-blob');
        await settle();
        expect(fake.readOriginal).toHaveBeenCalledOnce();
    });

    it('rechecks once when original bytes arrive while a failed read discovers their dependency', async () => {
        let available = false;
        fake.readOriginal.mockImplementation(async () => {
            if (!available) throw missing();
            return {content: new Uint8Array([1, 2, 3]).buffer};
        });
        fake.readVariant.mockImplementation(async () => {
            available = true;
            arrive('blob', 'original-blob');
            return {role: 'original', blob: 'original-blob', contentHash: entry.contentHash};
        });
        render();
        await settle();
        expect(render()?.type).toBe('Image');
        expect(fake.readOriginal).toHaveBeenCalledTimes(2);
        expect(fake.readVariant).toHaveBeenCalledOnce();
        expect(fake.listeners.size).toBe(0);
    });

    it('remembers a generated gallery thumbnail across remounts and uses the original for contain', async () => {
        fake.readOriginal.mockResolvedValue({content: new Uint8Array([1, 2, 3]).buffer});
        const temporary = 'file:///cache/native-temp.jpg';
        fake.files.set(temporary, new Uint8Array([4, 5]));
        fake.inspectFile.mockResolvedValue({thumbnailUri: temporary});
        render();
        await settle();
        expect(render()?.props.source.uri).toBe(derivedUri);
        expect(fake.files.has(temporary)).toBe(false);
        for (const effect of fake.effects) effect?.cleanup?.();
        fake.effects = []; fake.states = [];
        fake.files.delete(originalUri);
        render();
        await settle();
        expect(render()?.props.source.uri).toBe(derivedUri);
        expect(fake.readOriginal).toHaveBeenCalledOnce();
        expect(fake.inspectFile).toHaveBeenCalledOnce();
        render(entry, undefined, 'contain');
        await settle();
        expect(render(entry, undefined, 'contain')?.props.source.uri).toBe(originalUri);
        expect(fake.readOriginal).toHaveBeenCalledTimes(2);
    });

    it('shares in-flight thumbnail generation and releases the temporary full-size input', async () => {
        const {resolveGalleryPreview} = await import('../services/FotosGalleryPreview');
        let complete!: (result: {thumbnailUri: string}) => void;
        fake.inspectFile.mockImplementation(() => new Promise(resolve => {complete = resolve;}));
        fake.readOriginal.mockResolvedValue({content: new Uint8Array([1, 2, 3]).buffer});
        const first = resolveGalleryPreview('test-instance', entry, 'cover', fake.readOriginal);
        await settle();
        const second = resolveGalleryPreview('test-instance', entry, 'cover', fake.readOriginal);
        const temporary = 'file:///cache/native-temp.jpg';
        fake.files.set(temporary, new Uint8Array([42]));
        complete({thumbnailUri: temporary});
        expect(await Promise.all([first, second])).toEqual([derivedUri, derivedUri]);
        expect(fake.readOriginal).toHaveBeenCalledOnce();
        expect(fake.inspectFile).toHaveBeenCalledOnce();
        expect([...fake.files.keys()]).toEqual([derivedUri]);
    });

    it('falls back to the local asset if the decoder rejects a stored thumbnail', () => {
        fake.files.set(storedUri, new Uint8Array([1]));
        const current = {...entry, updatedAt: new Date(100).toISOString(), thumb: thumbHash as FotosEntry['thumb']};
        const asset = {id: 'photo', modificationTime: 100};
        const image = render(current, asset);
        expect(image?.props.source.uri).toBe(storedUri);
        image?.props.onError();
        expect(render(current, asset)?.type).toBe('PhotoKitImage');
        // One replay covers an arrival racing the failure. A corrupt file then stays on PhotoKit.
        render(current, asset)?.props.onError();
        expect(render(current, asset)?.type).toBe('PhotoKitImage');
        expect(render(current, asset)?.type).toBe('PhotoKitImage');
    });

    it('detaches an unavailable BLOB listener on unmount', () => {
        const current = {...entry, thumb: thumbHash as FotosEntry['thumb'], size: 20 * 1024 * 1024};
        render(current)?.props.onError();
        render(current);
        expect(fake.listeners.size).toBe(1);
        for (const effect of fake.effects) effect?.cleanup?.();
        expect(fake.listeners.size).toBe(0);
    });

    it('keeps PhotoKit allowNetworkAccess stable while scrubbing so thumbnail caches hit', () => {
        const asset = {id: 'photo-scrub', hasAdjustments: true};
        const idle = render(entry, asset, 'cover');
        expect(idle?.type).toBe('PhotoKitImage');
        expect(idle?.props.allowNetworkAccess).toBe(true);

        setGalleryScrubbing(true);
        try {
            const scrubbing = render(entry, asset, 'cover');
            expect(scrubbing?.type).toBe('PhotoKitImage');
            expect(scrubbing?.props.allowNetworkAccess).toBe(true);
        } finally {
            setGalleryScrubbing(false);
        }
    });

    it('serves an already-cached preview thumbnail immediately while scrubbing without reading the original', () => {
        fake.files.set(derivedUri, new Uint8Array([7]));
        setGalleryScrubbing(true);
        try {
            const image = render(entry);
            expect(image?.type).toBe('Image');
            expect(image?.props.source.uri).toBe(derivedUri);
            expect(fake.readOriginal).not.toHaveBeenCalled();
            expect(fake.inspectFile).not.toHaveBeenCalled();
            expect(fake.listeners.size).toBe(0);
        } finally {
            setGalleryScrubbing(false);
        }
    });

    it('defers uncached preview original reads while scrubbing until scrub ends', async () => {
        fake.readOriginal.mockResolvedValue({content: new Uint8Array([1, 2]).buffer});
        fake.inspectFile.mockImplementation(async () => {
            fake.files.set(derivedUri, new Uint8Array([9]));
            return {thumbnailUri: derivedUri};
        });
        setGalleryScrubbing(true);
        try {
            expect(render(entry)).toBeNull();
            await settle();
            expect(fake.readOriginal).not.toHaveBeenCalled();
        } finally {
            setGalleryScrubbing(false);
        }
        await settle();
        expect(fake.readOriginal).toHaveBeenCalledTimes(1);
        expect(render(entry)?.props.source.uri).toBe(derivedUri);
    });

    it('evicts a cached preview URI on decode error and regenerates it', async () => {
        fake.files.set(derivedUri, new Uint8Array([1]));
        fake.readOriginal.mockResolvedValue({content: new Uint8Array([2, 3]).buffer});
        const image = render(entry);
        expect(image?.props.source.uri).toBe(derivedUri);
        // Simulate cache file removed between stat and decode.
        fake.files.delete(derivedUri);
        image?.props.onError();
        expect(render(entry)).toBeNull();
        await settle();
        expect(fake.readOriginal).toHaveBeenCalledTimes(1);
    });
});
