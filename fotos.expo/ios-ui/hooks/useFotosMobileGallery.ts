import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {AppState} from 'react-native';
import * as MediaLibrary from 'expo-media-library';
import type {ModelType} from '..';
import {getFotosPhotoKit, type FotosPhotoKitAsset} from '../services/FotosPhotoKit';
import {getFotosLibraryAutoSync} from '../services/FotosLibraryAutoSync';
import {getFotosFaceNames, readFotosMobileFaceDetections} from '../services/FotosMobileFaces';
import {
    emptyFotosGallery,
    mergeFotosMobileGallery,
    observeFotosMobileGallery,
    readFotosMobileGallery,
    readOwnedFotosCollectionsFast,
    readOwnedFotosMobileGallery,
    type FotosGalleryLibrary,
    type FotosOwnedCollectionsSnapshot,
} from '../services/FotosMobileGallery';

const PAGE_SIZE = 90;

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

export function useFotosGalleryEntries(model: ModelType, enabled = true) {
    const [library, setLibrary] = useState(emptyFotosGallery);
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
        let pendingMode: 'none' | 'owned' | 'full' = 'none';
        let running = false;
        let shareRevision = 0;
        const load = async (mode: 'owned' | 'full') => {
            if (running) {
                pendingMode = pendingMode === 'full' || mode === 'full' ? 'full' : 'owned';
                return;
            }
            running = true;
            const revision = shareRevision;
            try {
                if (mode === 'full') {
                    const next = await readFotosMobileGallery(model);
                    if (!disposed) {
                        setLibrary(revision === shareRevision ? next : {...next, shared: []});
                        setError(undefined);
                    }
                } else {
                    const nextOwned = await readOwnedFotosMobileGallery(model);
                    if (!disposed) {
                        setLibrary(current => ({
                            ...nextOwned,
                            shared: revision === shareRevision ? current.shared : [],
                        }));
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
                if (!disposed) setLoading(false);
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
            setLibrary(current => current.shared.length ? {...current, shared: []} : current);
            scheduleRefresh('full');
        };
        const stop = observeFotosMobileGallery(
            () => scheduleRefresh('owned'),
            invalidateShared,
            () => scheduleRefresh('full'),
        );
        const trust = model.leuteModel.trust;
        const stopKeys = trust.onTrustedKeysChanged.listen(invalidateShared);
        const stopRights = trust.onPersonRightsChanged.listen(invalidateShared);
        void load('full');
        return () => {
            disposed = true;
            if (debounceTimer !== null) clearTimeout(debounceTimer);
            stop();
            stopKeys();
            stopRights();
        };
    }, [model, enabled]);
    return {library, loading, error, refresh: useCallback(() => refresh.current(), [])};
}

function useGalleryPeople(library: FotosGalleryLibrary, enabled: boolean) {
    const [snapshot, setSnapshot] = useState<{library: FotosGalleryLibrary; names: ReadonlyMap<string, string[]>}>();
    useEffect(() => {
        if (!enabled) return;
        let disposed = false;
        const entries = new Map([...library.shared, ...library.owned]
            .filter(entry => Boolean(entry.faceCount && entry.variants?.size)).map(entry => [entry.contentHash, entry]));
        const scan = async () => {
            const candidates = [...entries.values()];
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
    }, [library, enabled]);
    return enabled && snapshot?.library === library ? snapshot.names : undefined;
}

export function useFotosMobileGallery(model: ModelType, searchPeople: boolean) {
    const {library, loading: loadingEntries, error: entryError, refresh} = useFotosGalleryEntries(model);
    const people = useGalleryPeople(library, searchPeople);
    const supportsPhotos = model.platformCapabilities.supportsPhotoLibrarySync;
    const [assets, setAssets] = useState<FotosPhotoKitAsset[]>([]);
    const [permission, setPermission] = useState<MediaLibrary.PermissionResponse>();
    const [localError, setLocalError] = useState<string>();
    const [loadingPhotos, setLoadingPhotos] = useState(false);
    const [canLoadMore, setCanLoadMore] = useState(false);
    const [revision, setRevision] = useState(0);
    const nextPage = useRef<() => void>(() => {});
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
                if (!native) {
                    const access = await MediaLibrary.getPermissionsAsync(false, ['photo', 'video']);
                    if (disposed) return;
                    setPermission(access);
                    if (!access.granted) {
                        setAssets([]);
                        setCanLoadMore(false);
                        return;
                    }
                    native = getFotosPhotoKit();
                    subscription = native.addListener('onLibraryChange', () => setRevision(value => value + 1));
                }
                const first = offset === 0;
                const page = await native.listAssets(offset, PAGE_SIZE, cursor);
                if (disposed) {
                    if (page.cursor) await native.releaseCursor(page.cursor);
                    return;
                }
                cursor = page.cursor;
                offset = page.nextOffset;
                setAssets(previous => first ? page.assets : previous.concat(page.assets));
                setCanLoadMore(offset !== undefined);
                setLocalError(undefined);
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

    const items = useMemo(() => mergeFotosMobileGallery(assets, library), [assets, library]);
    const reload = useCallback(() => {
        refresh();
        setRevision(value => value + 1);
    }, [refresh]);
    return {
        items, people, loadingEntries, loadingPhotos, entryError, localError, supportsPhotos, permission, canLoadMore,
        reload, requestPermission, loadMore: useCallback(() => nextPage.current(), []),
    };
}
