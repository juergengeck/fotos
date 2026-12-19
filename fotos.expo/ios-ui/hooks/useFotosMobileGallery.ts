import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {AppState} from 'react-native';
import * as MediaLibrary from 'expo-media-library';
import type {ModelType} from '..';
import {getFotosPhotoKit} from '../services/FotosPhotoKit';
import {getFotosLibraryAutoSync} from '../services/FotosLibraryAutoSync';
import {getFotosFaceNames, readFotosMobileFaceDetections} from '../services/FotosMobileFaces';
import {
    emptyFotosGallery,
    FotosMobileGalleryIndex,
    observeFotosMobileGallery,
    readFotosMobileGallery,
    readOwnedFotosCollectionsFast,
    readOwnedFotosMobileGallery,
    reconcileFotosOwnedGallery,
    type FotosGalleryLibrary,
    type FotosMobileGalleryAssetPage,
    type FotosOwnedCollectionsSnapshot,
} from '../services/FotosMobileGallery';

const PAGE_SIZE = 90;

interface PrefetchedPhotoKitPage {
    access: MediaLibrary.PermissionResponse;
    native?: ReturnType<typeof getFotosPhotoKit>;
    page?: Awaited<ReturnType<ReturnType<typeof getFotosPhotoKit>['listAssets']>>;
}

let prefetchedPhotoKitPage: Promise<PrefetchedPhotoKitPage | null> | null = null;

/**
 * Start PhotoKit permission check + first page fetch in parallel with ONE.core
 * session restore so the first 90 local tiles are already warm when Library mounts.
 */
export function prefetchInitialPhotoKitPage(): void {
    if (prefetchedPhotoKitPage) return;
    if (typeof MediaLibrary.getPermissionsAsync !== 'function') return;
    prefetchedPhotoKitPage = (async (): Promise<PrefetchedPhotoKitPage | null> => {
        try {
            const access = await MediaLibrary.getPermissionsAsync(false, ['photo', 'video']);
            if (!access.granted) return {access};
            const native = getFotosPhotoKit();
            const page = await native.listAssets(0, PAGE_SIZE);
            return {access, native, page};
        } catch {
            return null;
        }
    })();
}

function takePrefetchedPhotoKitPage(): Promise<PrefetchedPhotoKitPage | null> | null {
    const pending = prefetchedPhotoKitPage;
    prefetchedPhotoKitPage = null;
    return pending;
}

const emptyOwnedCollections: FotosOwnedCollectionsSnapshot = {
    collections: [],
    coverEntries: [],
    localHashes: new Map(),
    hasOwnedEntries: false,
};

/**
 * Fast owned-collections hook for device sharing screens.
 * Loads only FotosCollection objects + one cover per collection instead of
 * reading every FotosEntry in the library or verifying inbound shared scopes.
 */
export function useFotosOwnedCollections(model: ModelType, enabled = true) {
    const [snapshot, setSnapshot] = useState<FotosOwnedCollectionsSnapshot>(emptyOwnedCollections);
    const [loading, setLoading] = useState(enabled);
    const [error, setError] = useState<string>();
    const refresh = useRef<() => void>(() => {});

    useEffect(() => {
        if (!enabled) {
            refresh.current = () => {};
            setLoading(false);
            return;
        }
        setLoading(true);
        let disposed = false;
        let running = false;
        let pending = false;

        const load = async () => {
            if (running) {
                pending = true;
                return;
            }
            running = true;
            try {
                const next = await readOwnedFotosCollectionsFast(model);
                if (!disposed) {
                    setSnapshot(next);
                    setError(undefined);
                }
            } catch (reason) {
                if (!disposed) {
                    setSnapshot(emptyOwnedCollections);
                    setError(reason instanceof Error ? reason.message : String(reason));
                }
            } finally {
                running = false;
                if (!disposed) setLoading(false);
                if (pending && !disposed) {
                    pending = false;
                    void load();
                }
            }
        };

        let debounceTimer: ReturnType<typeof setTimeout> | null = null;
        const scheduleRefresh = () => {
            if (debounceTimer !== null) return;
            debounceTimer = setTimeout(() => {
                debounceTimer = null;
                if (!disposed) void load();
            }, 500);
        };
        refresh.current = () => {
            if (debounceTimer !== null) {
                clearTimeout(debounceTimer);
                debounceTimer = null;
            }
            void load();
        };

        const stop = observeFotosMobileGallery(
            scheduleRefresh,
            () => {},
            scheduleRefresh,
        );
        void load();
        return () => {
            disposed = true;
            if (debounceTimer !== null) clearTimeout(debounceTimer);
            stop();
        };
    }, [model, enabled]);

    const library = useMemo<FotosGalleryLibrary>(() => ({
        owned: snapshot.coverEntries,
        shared: [],
        collections: snapshot.collections,
        localHashes: snapshot.localHashes,
    }), [snapshot]);

    return {
        library,
        hasOwnedEntries: snapshot.hasOwnedEntries,
        loading,
        error,
        refresh: useCallback(() => refresh.current(), []),
    };
}

export function useFotosGalleryEntries(model: ModelType, enabled = true, refreshOnBlobArrival = true) {
    const [library, setLibrary] = useState(emptyFotosGallery);
    const [loading, setLoading] = useState(enabled);
    const [loadingOwned, setLoadingOwned] = useState(enabled);
    const [error, setError] = useState<string>();
    const refresh = useRef<() => void>(() => {});
    const observerCallbacks = useRef({
        refreshOwned: () => {},
        invalidateShared: () => {},
        refreshAll: () => {},
    });
    useEffect(() => {
        if (!enabled) {
            refresh.current = () => {};
            observerCallbacks.current = {
                refreshOwned: () => {},
                invalidateShared: () => {},
                refreshAll: () => {},
            };
            setLoading(false);
            setLoadingOwned(false);
            return;
        }
        setLoading(true);
        setLoadingOwned(true);
        let disposed = false;
        let pendingMode: 'none' | 'owned' | 'full' = 'none';
        let running = false;
        let shareRevision = 0;
        const load = async (mode: 'owned' | 'full', progressive = false) => {
            if (running) {
                pendingMode = pendingMode === 'full' || mode === 'full' ? 'full' : 'owned';
                return;
            }
            running = true;
            const revision = shareRevision;
            try {
                if (mode === 'full') {
                    let fullDone = false;
                    if (progressive) {
                        const applyOwned = (
                            nextOwned: Omit<FotosGalleryLibrary, 'shared' | 'sharedScopes'>,
                            isFinalOwned: boolean,
                        ) => {
                            if (disposed || fullDone) return;
                            setLibrary(current => reconcileFotosOwnedGallery(current, nextOwned, revision === shareRevision));
                            setError(undefined);
                            if (isFinalOwned || nextOwned.owned.length > 0 || nextOwned.collections.length > 0) {
                                setLoadingOwned(false);
                            }
                        };
                        void readOwnedFotosMobileGallery(
                            model,
                            partial => applyOwned(partial, false),
                        ).then(nextOwned => applyOwned(nextOwned, true)).catch(() => {});
                    }
                    const next = await readFotosMobileGallery(model);
                    fullDone = true;
                    if (!disposed) {
                        setLibrary(revision === shareRevision ? next : {...next, shared: [], sharedScopes: []});
                        setError(undefined);
                    }
                } else {
                    const nextOwned = await readOwnedFotosMobileGallery(model);
                    if (!disposed) {
                        setLibrary(current => reconcileFotosOwnedGallery(current, nextOwned, revision === shareRevision));
                        setError(undefined);
                    }
                }
            } catch (reason) {
                if (!disposed) {
                    setLibrary(emptyFotosGallery);
                    setError(reason instanceof Error ? reason.message : String(reason));
                }
            } finally {
                running = false;
                if (!disposed) {
                    setLoadingOwned(false);
                    setLoading(false);
                }
                if (pendingMode !== 'none' && !disposed) {
                    const nextMode = pendingMode;
                    pendingMode = 'none';
                    void load(nextMode);
                }
            }
        };
        let debounceTimer: ReturnType<typeof setTimeout> | null = null;
        let scheduledMode: 'owned' | 'full' = 'owned';
        const scheduleRefresh = (mode: 'owned' | 'full') => {
            if (mode === 'full') scheduledMode = 'full';
            if (debounceTimer !== null) return;
            debounceTimer = setTimeout(() => {
                debounceTimer = null;
                const runMode = scheduledMode;
                scheduledMode = 'owned';
                if (!disposed) void load(runMode);
            }, 500);
        };
        refresh.current = () => {
            if (debounceTimer !== null) {
                clearTimeout(debounceTimer);
                debounceTimer = null;
            }
            scheduledMode = 'owned';
            void load('full');
        };
        const invalidateShared = () => {
            shareRevision++;
            // Clear shared entries synchronously for immediate revocation visibility,
            // then coalesce the follow-up full read so bursts of pairing/trust writes
            // do not hammer storage and trust.refreshCaches() mid-handshake.
            setLibrary(current =>
                current.shared.length || current.sharedScopes?.length
                    ? {...current, shared: [], sharedScopes: []}
                    : current,
            );
            scheduleRefresh('full');
        };
        observerCallbacks.current = {
            refreshOwned: () => scheduleRefresh('owned'),
            invalidateShared,
            refreshAll: () => scheduleRefresh('full'),
        };
        const trust = model.leuteModel.trust;
        const stopKeys = trust.onTrustedKeysChanged.listen(invalidateShared);
        const stopRights = trust.onPersonRightsChanged.listen(invalidateShared);
        void load('full', true);
        return () => {
            disposed = true;
            if (debounceTimer !== null) clearTimeout(debounceTimer);
            observerCallbacks.current = {
                refreshOwned: () => {},
                invalidateShared: () => {},
                refreshAll: () => {},
            };
            stopKeys();
            stopRights();
        };
    }, [model, enabled]);
    useEffect(() => {
        if (!enabled) return;
        return observeFotosMobileGallery(
            () => observerCallbacks.current.refreshOwned(),
            () => observerCallbacks.current.invalidateShared(),
            () => observerCallbacks.current.refreshAll(),
            {refreshOnBlobArrival},
        );
    }, [enabled, refreshOnBlobArrival]);
    return {library, loading, loadingOwned, error, refresh: useCallback(() => refresh.current(), [])};
}

const EMPTY_PEOPLE_MAP: ReadonlyMap<string, string[]> = new Map();

function useGalleryPeople(library: FotosGalleryLibrary, enabled: boolean) {
    const candidates = useMemo(() => {
        if (!enabled) return [];
        const entries = new Map(
            [...library.shared, ...library.owned]
                .filter(entry => Boolean(entry.faceCount && entry.variants?.size))
                .map(entry => [entry.contentHash, entry]),
        );
        return [...entries.values()];
    }, [library, enabled]);
    const [snapshot, setSnapshot] = useState<{library: FotosGalleryLibrary; names: ReadonlyMap<string, string[]>}>();
    useEffect(() => {
        if (!enabled || candidates.length === 0) return;
        let disposed = false;
        const scan = async () => {
            const names = new Map<string, string[]>();
            for (let index = 0; index < candidates.length && !disposed; index += 8) {
                await Promise.all(candidates.slice(index, index + 8).map(async entry => {
                    const detections = await readFotosMobileFaceDetections(entry).catch(() => undefined);
                    const labels = getFotosFaceNames(detections);
                    if (labels.length) names.set(entry.contentHash, labels);
                }));
            }
            if (!disposed) setSnapshot({library, names});
        };
        void scan();
        return () => { disposed = true; };
    }, [candidates, library, enabled]);
    if (!enabled) return undefined;
    if (candidates.length === 0) return EMPTY_PEOPLE_MAP;
    return snapshot?.names;
}

export function useFotosMobileGallery(model: ModelType, searchPeople: boolean) {
    const supportsPhotos = model.platformCapabilities.supportsPhotoLibrarySync;
    // Let the first PhotoKit page resolve and paint uncontended before kicking off
    // ONE.core gallery hydration (important on cold cache misses), with a short
    // fallback timer so non-PhotoKit or denied-permission sessions never wait.
    const [entriesReady, setEntriesReady] = useState(!supportsPhotos);
    // Grid images subscribe to exact arrivals. Face-name search still needs the
    // catalog notification to retry a face-detection BLOB that arrived late.
    const {library, loading: loadingEntriesRaw, loadingOwned: loadingOwnedRaw, error: entryError, refresh} = useFotosGalleryEntries(model, entriesReady, searchPeople);
    const loadingEntries = !entriesReady || loadingEntriesRaw;
    const loadingOwned = !entriesReady || loadingOwnedRaw;
    const people = useGalleryPeople(library, searchPeople);
    const [assetPage, setAssetPage] = useState<FotosMobileGalleryAssetPage>();
    const galleryIndex = useMemo(() => new FotosMobileGalleryIndex(), [model]);
    const [permission, setPermission] = useState<MediaLibrary.PermissionResponse>();
    const [localError, setLocalError] = useState<string>();
    const [loadingPhotos, setLoadingPhotos] = useState(false);
    const [canLoadMore, setCanLoadMore] = useState(false);
    const [revision, setRevision] = useState(0);
    const nextPage = useRef<() => void>(() => {});

    useEffect(() => {
        if (!supportsPhotos || entriesReady) return;
        const timer = setTimeout(() => setEntriesReady(true), 250);
        return () => clearTimeout(timer);
    }, [supportsPhotos, entriesReady]);
    const requestPermission = useCallback(async () => {
        try {
            const access = await MediaLibrary.requestPermissionsAsync(false, ['photo', 'video']);
            setPermission(access);
            setRevision(value => value + 1);
            if (access.granted) {
                void getFotosLibraryAutoSync(model).trigger();
            }
        } catch (reason) {
            setLocalError(reason instanceof Error ? reason.message : String(reason));
        }
    }, [model]);

    useEffect(() => {
        if (!supportsPhotos) return;
        let previousState = AppState.currentState;
        const session = AppState.addEventListener('change', state => {
            const returnedFromBackground = previousState === 'background' && state === 'active';
            previousState = state;
            if (returnedFromBackground) {
                setRevision(value => value + 1);
                refresh();
            }
        });
        return () => session.remove();
    }, [supportsPhotos, refresh]);

    useEffect(() => {
        if (!supportsPhotos) return;
        let disposed = false;
        let inFlight = false;
        let offset: number | undefined = 0;
        let cursor: string | undefined;
        let native: ReturnType<typeof getFotosPhotoKit> | undefined;
        let subscription: ReturnType<NonNullable<typeof native>['addListener']> | undefined;
        const load = async () => {
            if (disposed || inFlight || offset === undefined) return;
            inFlight = true;
            setLoadingPhotos(true);
            try {
                const first = offset === 0;
                const prefetched = first && revision === 0 ? await takePrefetchedPhotoKitPage() : null;
                if (disposed) {
                    if (prefetched?.page?.cursor) await prefetched.native?.releaseCursor(prefetched.page.cursor);
                    return;
                }
                let page: Awaited<ReturnType<ReturnType<typeof getFotosPhotoKit>['listAssets']>>;
                if (prefetched) {
                    setPermission(prefetched.access);
                    if (!prefetched.access.granted || !prefetched.native || !prefetched.page) {
                        setAssetPage(undefined);
                        setCanLoadMore(false);
                        setEntriesReady(true);
                        return;
                    }
                    native = prefetched.native;
                    subscription = native.addListener('onLibraryChange', () => setRevision(value => value + 1));
                    page = prefetched.page;
                } else {
                    if (!native) {
                        const access = await MediaLibrary.getPermissionsAsync(false, ['photo', 'video']);
                        if (disposed) return;
                        setPermission(access);
                        if (!access.granted) {
                            setAssetPage(undefined);
                            setCanLoadMore(false);
                            setEntriesReady(true);
                            return;
                        }
                        native = getFotosPhotoKit();
                        subscription = native.addListener('onLibraryChange', () => setRevision(value => value + 1));
                    }
                    page = await native.listAssets(offset, PAGE_SIZE, cursor);
                    if (disposed) {
                        if (page.cursor) await native.releaseCursor(page.cursor);
                        return;
                    }
                }
                cursor = page.cursor;
                offset = page.nextOffset;
                setAssetPage(previous => ({assets: page.assets, previous: first ? undefined : previous}));
                setCanLoadMore(offset !== undefined);
                setLocalError(undefined);
                if (first) {
                    // Schedule ONE.core gallery hydration after this PhotoKit paint commits.
                    setTimeout(() => {
                        if (!disposed) setEntriesReady(true);
                    }, 0);
                }
            } catch (reason) {
                if (!disposed) setLocalError(reason instanceof Error ? reason.message : String(reason));
            } finally {
                inFlight = false;
                if (!disposed) setLoadingPhotos(false);
            }
        };
        nextPage.current = () => void load();
        void load();
        return () => {
            disposed = true;
            subscription?.remove();
            if (cursor) void native?.releaseCursor(cursor);
        };
    }, [supportsPhotos, revision]);

    const projection = useMemo(() => galleryIndex.project(assetPage, library), [galleryIndex, assetPage, library]);
    const reload = useCallback(() => {
        refresh();
        setRevision(value => value + 1);
    }, [refresh]);
    return {
        items: projection.items, projection, library, people, loadingEntries, loadingOwned, loadingPhotos, entryError, localError, supportsPhotos, permission, canLoadMore,
        reload, requestPermission, loadMore: useCallback(() => nextPage.current(), []),
    };
}
