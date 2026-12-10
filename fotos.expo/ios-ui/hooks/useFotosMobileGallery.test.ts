import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import type {ModelType} from '..';

const ports = vi.hoisted(() => ({
    observe: vi.fn(() => () => {}),
    cleanup: [] as Array<() => void>,
}));
// As in the other hook lifecycle tests, run mount effects with deterministic
// state ports; native paging is disabled so this checks gallery entry wiring.
vi.mock('react', () => ({
    useState: (initial: unknown) => [initial, vi.fn()],
    useMemo: (factory: () => unknown) => factory(),
    useCallback: (callback: unknown) => callback,
    useRef: (current: unknown) => ({current}),
    useEffect: (effect: () => void | (() => void)) => {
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
    return {...actual, observeFotosMobileGallery: ports.observe,
        readFotosMobileGallery: vi.fn(async () => actual.emptyFotosGallery),
        readOwnedFotosMobileGallery: vi.fn(async () => actual.emptyFotosGallery)};
});

import {useFotosGalleryEntries, useFotosMobileGallery} from './useFotosMobileGallery';

const model = {
    platformCapabilities: {supportsPhotoLibrarySync: false},
    leuteModel: {trust: {onTrustedKeysChanged: {listen: () => () => {}}, onPersonRightsChanged: {listen: () => () => {}}}},
} as unknown as ModelType;

beforeEach(() => {ports.observe.mockClear();});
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
});
