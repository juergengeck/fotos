import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import type {ModelType} from '..';

const ports = vi.hoisted(() => ({
    observe: vi.fn(() => () => {}),
    readFull: vi.fn(),
    readOwned: vi.fn(),
    cleanup: [] as Array<() => void>,
    effectDeps: [] as Array<unknown[] | undefined>,
    stateSetters: [] as Array<ReturnType<typeof vi.fn>>,
}));
// As in the other hook lifecycle tests, run mount effects with deterministic
// state ports; native paging is disabled so this checks gallery entry wiring.
vi.mock('react', () => ({
    useState: (initial: unknown) => {
        const setter = vi.fn();
        ports.stateSetters.push(setter);
        return [initial, setter];
    },
    useMemo: (factory: () => unknown) => factory(),
    useCallback: (callback: unknown) => callback,
    useRef: (current: unknown) => ({current}),
    useEffect: (effect: () => void | (() => void), deps?: unknown[]) => {
        ports.effectDeps.push(deps);
        const stop = effect();
        if (stop) ports.cleanup.push(stop);
    },
}));
vi.mock('react-native', () => ({AppState: {currentState: 'active', addEventListener: vi.fn()}}));
vi.mock('expo-media-library', () => ({}));
vi.mock('../services/FotosPhotoKit', () => ({getFotosPhotoKit: vi.fn()}));
vi.mock('../services/FotosLibraryAutoSync', () => ({getFotosLibraryAutoSync: vi.fn()}));
vi.mock('../services/FotosMobileFaces', () => ({getFotosFaceNames: vi.fn(), readFotosMobileFaceDetections: vi.fn()}));
vi.mock('../services/FotosMobileGallery', async importOriginal => {
    const actual = await importOriginal<typeof import('../services/FotosMobileGallery')>();
    ports.readFull.mockImplementation(async () => actual.emptyFotosGallery);
    ports.readOwned.mockImplementation(async () => actual.emptyFotosGallery);
    return {...actual, observeFotosMobileGallery: ports.observe,
        readFotosMobileGallery: ports.readFull,
        readOwnedFotosMobileGallery: ports.readOwned};
});

import {useFotosGalleryEntries, useFotosMobileGallery} from './useFotosMobileGallery';

const model = {
    platformCapabilities: {supportsPhotoLibrarySync: false},
    leuteModel: {trust: {onTrustedKeysChanged: {listen: () => () => {}}, onPersonRightsChanged: {listen: () => () => {}}}},
} as unknown as ModelType;

beforeEach(() => {
    ports.observe.mockClear();
    ports.readFull.mockClear();
    ports.readOwned.mockClear();
    ports.effectDeps.splice(0);
    ports.stateSetters.splice(0);
});
afterEach(() => {for (const stop of ports.cleanup.splice(0)) stop();});

describe('mobile gallery arrival subscriptions', () => {
    it('opts normal grid browsing out of BLOB-only catalog rebuilds', () => {
        useFotosMobileGallery(model, false);
        expect(ports.observe).toHaveBeenCalledWith(expect.any(Function), expect.any(Function), expect.any(Function), {refreshOnBlobArrival: false});
    });

    it('keeps late face-detection BLOB retries enabled during People/name search', () => {
        useFotosMobileGallery(model, true);
        expect(ports.observe).toHaveBeenCalledWith(expect.any(Function), expect.any(Function), expect.any(Function), {refreshOnBlobArrival: true});
    });

    it('preserves the default BLOB refresh for lightbox and other catalog consumers', () => {
        useFotosGalleryEntries(model);
        expect(ports.observe).toHaveBeenCalledWith(expect.any(Function), expect.any(Function), expect.any(Function), {refreshOnBlobArrival: true});
    });

    it('keeps the main gallery loader effect independent of refreshOnBlobArrival toggles', () => {
        useFotosGalleryEntries(model, true, false);
        // First effect loads gallery entries ([model, enabled]); second effect owns arrival subscription ([enabled, refreshOnBlobArrival]).
        expect(ports.effectDeps[0]).toEqual([model, true]);
        expect(ports.effectDeps[1]).toEqual([true, false]);
    });

    it('clears loadingOwned when owned entries resolve even while shared gallery read is still pending', async () => {
        let resolveFull!: (value: unknown) => void;
        ports.readFull.mockImplementationOnce(() => new Promise(resolve => { resolveFull = resolve; }));
        useFotosGalleryEntries(model, true, false);
        // stateSetters order in useFotosGalleryEntries: [setLibrary, setLoading, setLoadingOwned, setError]
        const setLoading = ports.stateSetters[1];
        const setLoadingOwned = ports.stateSetters[2];
        await Promise.resolve();
        await Promise.resolve();
        expect(setLoadingOwned).toHaveBeenCalledWith(false);
        expect(setLoading).not.toHaveBeenCalledWith(false);
        resolveFull({owned: [], shared: [], sharedScopes: [], collections: [], localHashes: new Map()});
        await Promise.resolve();
        await Promise.resolve();
        expect(setLoading).toHaveBeenCalledWith(false);
    });
});
