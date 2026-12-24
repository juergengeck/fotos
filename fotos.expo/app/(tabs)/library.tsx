import {memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react';
import {
    ActivityIndicator,
    Linking,
    Pressable,
    StyleSheet,
    Text,
    TextInput,
    View,
    useColorScheme,
    useWindowDimensions,
    type NativeScrollEvent,
    type NativeSyntheticEvent,
} from 'react-native';
import {FlashList, type FlashListRef} from '@shopify/flash-list';
import {useFocusEffect, useRouter} from 'expo-router';
import {ArrowLeft, Cloud, Images, Search} from 'lucide-react-native';
import {useModel} from '../../ios-ui';
import {FotosGalleryImage, setGalleryScrubbing} from '../../ios-ui/components/FotosGalleryImage';
import {FotosGalleryLiveSections} from '../../ios-ui/components/FotosGalleryLiveSections';
import {FotosLiveStreamInfoSheet} from '../../ios-ui/components/FotosLiveStreamInfoSheet';
import {FotosLiveStreamViewer} from '../../ios-ui/components/FotosLiveStreamViewer';
import {FotosSharedOverview} from '../../ios-ui/components/FotosSharedOverview';
import type {
    FotosLiveFeed,
    FotosLiveFeedConfig,
    FotosLiveQualityPreset,
    LiveIngestSelection,
} from '@refinio/fotos.core/live-streams';
import type {FotosLiveFeedManagerSnapshot} from '../../ios-ui/services/FotosLiveFeedManager';
import {FotosNativeTimelineScrubber, isNativeFotosTimelineAvailable} from '../../ios-ui/components/FotosNativeTimelineScrubber';
import {FotosTimelineScrubber} from '../../ios-ui/components/FotosTimelineScrubber';
import {useFotosLibraryAutoSyncStatus} from '../../ios-ui/hooks/useFotosLibraryAutoSync';
import {useFotosMobileGallery} from '../../ios-ui/hooks/useFotosMobileGallery';
import {useFotosShareInboxAutoDrainStatus} from '../../ios-ui/hooks/useFotosShareInboxAutoDrain';
import {setFotosLightboxQueue} from '../../ios-ui/services/FotosLightboxQueue';
import type {FotosNativeAlbumSummary} from '../../ios-ui/services/FotosMediaLibrarySync';
import {
    observeFotosMobileGallery,
    type FotosGalleryItem,
} from '../../ios-ui/services/FotosMobileGallery';
import {
    buildFotosSharingOverview,
    type ActiveSharedSelection,
    type FotosSharedPreviewItem,
} from '../../ios-ui/services/FotosSharingOverview';
import {
    buildFotosTimelineLayout,
    clampUnit,
    FotosTimelineViewport,
} from '../../ios-ui/services/FotosTimelineScrubberModel';
import {FotosMobileGalleryRowsIndex, type FotosMobileGalleryRow as Row, type FotosMobileGalleryFilter as Filter} from '../../ios-ui/services/FotosMobileGalleryRows';
import {useFotosRuntime} from '../../src/hooks/use-fotos-runtime';
import {borderColor, cardBackground, mutedCardBackground, mutedTextColor, palette, screenBackground, textColor} from '../../src/theme';

const filters = ['All', 'Local', 'Shared', 'Albums', 'People'] as const;
const numberOfColumns = 3;
const DAY_ROW_HEIGHT = 44;

const rowKeyExtractor = (row: Row) => row.id;
const rowItemType = (row: Row) => row.kind;

function formatTileBadges(photo: FotosGalleryItem): string {
    let text = '';
    if (photo.owned) text += '✓';
    if (photo.shared) text += text ? ' ☁' : '☁';
    if (photo.albums.length > 0) text += text ? ' ▣' : '▣';
    if (photo.entry?.tags?.size) text += text ? ' #' : '#';
    if (photo.entry?.faceCount) text += text ? ' ◉' : '◉';
    return text;
}

const GalleryDayRow = memo(function GalleryDayRow({label, dark}: {label: string; dark: boolean}) {
    return (
        <View style={styles.dayRow}>
            <Text accessibilityRole="header" numberOfLines={1} style={[styles.day, dark ? styles.dayDark : styles.dayLight]}>
                {label}
            </Text>
        </View>
    );
});

const GalleryTile = memo(function GalleryTile({
    photo,
    dark,
    onOpen,
}: {
    photo: FotosGalleryItem;
    dark: boolean;
    onOpen: (photo: FotosGalleryItem) => void;
}) {
    const badges = formatTileBadges(photo);
    const handlePress = useCallback(() => onOpen(photo), [onOpen, photo]);
    return (
        <Pressable
            accessibilityRole="button"
            accessibilityLabel={photo.name}
            onPress={handlePress}
            style={[styles.tile, dark ? styles.tileDark : styles.tileLight]}
        >
            <FotosGalleryImage item={photo} />
            {badges ? (
                <View style={styles.badges} pointerEvents="none">
                    <Text style={styles.badgeText} numberOfLines={1}>{badges}</Text>
                </View>
            ) : null}
        </Pressable>
    );
});

const GalleryPhotoRow = memo(function GalleryPhotoRow({
    items,
    dark,
    rowHeight,
    onOpen,
}: {
    items: FotosGalleryItem[];
    dark: boolean;
    rowHeight: number;
    onOpen: (photo: FotosGalleryItem) => void;
}) {
    const missing = numberOfColumns - items.length;
    return (
        <View style={[styles.photoRow, {height: rowHeight}]}>
            {items.map((photo, column) => (
                <GalleryTile key={column} photo={photo} dark={dark} onOpen={onOpen} />
            ))}
            {missing > 0 ? <View style={styles.tile} /> : null}
            {missing > 1 ? <View style={styles.tile} /> : null}
        </View>
    );
});

function readScrollViewTag(list: FlashListRef<Row> | null): number | undefined {
    if (!list) return undefined;
    try {
        const node = list.getScrollableNode?.();
        return typeof node === 'number' && Number.isFinite(node) && node > 0 ? node : undefined;
    } catch {
        return undefined;
    }
}

export default function LibraryScreen() {
    const model = useModel();
    const [filter, setFilter] = useState<Filter>('All');
    const runtime = useFotosRuntime(filter === 'Shared');
    const inbox = useFotosShareInboxAutoDrainStatus(model);
    const librarySync = useFotosLibraryAutoSyncStatus(model);
    const router = useRouter();
    const dark = useColorScheme() === 'dark';
    const window = useWindowDimensions();
    const useNativeScrubber = isNativeFotosTimelineAvailable();
    const listRef = useRef<FlashListRef<Row> | null>(null);
    const [scrollViewTag, setScrollViewTag] = useState<number>();
    const scrubActive = useRef(false);
    const bindList = useCallback((list: FlashListRef<Row> | null) => {
        listRef.current = list;
        if (useNativeScrubber) {
            setScrollViewTag(readScrollViewTag(list));
        }
        if (!list) {
            scrubActive.current = false;
            setGalleryScrubbing(false);
        }
    }, [useNativeScrubber]);
    const viewport = useMemo(() => new FotosTimelineViewport(), []);
    const [activeShare, setActiveShare] = useState<ActiveSharedSelection | null>(null);
    const [search, setSearch] = useState('');
    const [listSize, setListSize] = useState({width: window.width, height: 0});
    const [contentHeight, setContentHeight] = useState(0);
    const rowsIndex = useMemo(() => new FotosMobileGalleryRowsIndex(), []);
    const [trustedPeers, setTrustedPeers] = useState<Array<{id: string; name: string}>>([]);
    const [sharedCollectionIdsByPeer, setSharedCollectionIdsByPeer] = useState<Map<string, Set<string>>>(() => new Map());
    const [nativeAlbums, setNativeAlbums] = useState<ReadonlyMap<string, FotosNativeAlbumSummary>>(() => new Map());
    const [loadingSharingOverview, setLoadingSharingOverview] = useState(false);
    const hasLoadedSharingOverviewRef = useRef(false);
    const [sharingRefreshTick, setSharingRefreshTick] = useState(0);
    const [liveSnapshot, setLiveSnapshot] = useState<FotosLiveFeedManagerSnapshot>(
        () => model.getLiveFeedManagerSnapshot(),
    );
    const [infoFeedId, setInfoFeedId] = useState<string | null>(null);
    const [viewerFeedId, setViewerFeedId] = useState<string | null>(null);
    const [activatingFeed, setActivatingFeed] = useState(false);
    const [liveActionError, setLiveActionError] = useState<string | undefined>(undefined);
    const searchPeople = filter === 'People' || (Boolean(search.trim()) && !(filter === 'Shared' && !activeShare));
    const gallery = useFotosMobileGallery(model, searchPeople);

    useEffect(() => {
        const manager = model.fotosLiveFeedManager;
        const unsubscribe = manager.subscribe(setLiveSnapshot);
        void manager.refreshAvailableSources(1800).catch(() => {});
        return unsubscribe;
    }, [model]);

    useEffect(() => {
        model.fotosLiveFeedManager.setFocusedViewerFeed(viewerFeedId);
    }, [model, viewerFeedId]);

    useEffect(() => {
        if (!infoFeedId || trustedPeers.length > 0) return;
        let cancelled = false;
        void model.listTrustedFotosPeers()
            .then(peers => {
                if (!cancelled && peers.length > 0) {
                    setTrustedPeers(peers);
                }
            })
            .catch(() => {});
        return () => {
            cancelled = true;
        };
    }, [infoFeedId, model, trustedPeers.length]);

    const infoFeed = useMemo(
        () => (infoFeedId ? liveSnapshot.feeds.find(feed => feed.feedId === infoFeedId) ?? null : null),
        [infoFeedId, liveSnapshot.feeds],
    );
    const viewerFeed = useMemo(
        () => (viewerFeedId ? liveSnapshot.feeds.find(feed => feed.feedId === viewerFeedId) ?? null : null),
        [viewerFeedId, liveSnapshot.feeds],
    );
    const viewerMuted = useMemo(() => {
        if (!viewerFeedId) return false;
        const castSnap = model.getLiveCastSnapshot();
        if (viewerFeedId === 'cast:outbound' || (castSnap.state !== 'idle' && castSnap.streamId === viewerFeedId)) {
            return castSnap.muted;
        }
        return model.fotosLiveFeedManager.localSources.getActiveSession(viewerFeedId)?.muted ?? false;
    }, [model, viewerFeedId, liveSnapshot]);

    const handleVisibleLiveFeedsChange = useCallback((feedIds: string[]) => {
        model.fotosLiveFeedManager.setVisibleFeeds(feedIds);
    }, [model]);

    const handlePressAvailableFeed = useCallback((feed: FotosLiveFeed) => {
        setLiveActionError(undefined);
        setInfoFeedId(feed.feedId);
    }, []);

    const handlePressNowFeed = useCallback((feed: FotosLiveFeed) => {
        setLiveActionError(undefined);
        setViewerFeedId(feed.feedId);
    }, []);

    const handlePressFeedInfo = useCallback((feed: FotosLiveFeed) => {
        setLiveActionError(undefined);
        setViewerFeedId(null);
        setInfoFeedId(feed.feedId);
    }, []);

    const handleActivateFeed = useCallback(async (feedId: string, config: FotosLiveFeedConfig) => {
        setActivatingFeed(true);
        setLiveActionError(undefined);
        try {
            await model.fotosLiveFeedManager.activateFeed(feedId, config);
            setInfoFeedId(null);
            const nextFeedId = config.shareToPeerPersonId && feedId.startsWith('local:cam:')
                ? 'cast:outbound'
                : feedId;
            setViewerFeedId(nextFeedId);
        } catch (err) {
            setLiveActionError(err instanceof Error ? err.message : String(err));
        } finally {
            setActivatingFeed(false);
        }
    }, [model]);

    const handleDeactivateFeed = useCallback((feedId: string) => {
        void model.fotosLiveFeedManager.deactivateFeed(feedId);
        setInfoFeedId(current => (current === feedId ? null : current));
        setViewerFeedId(current => (current === feedId ? null : current));
    }, [model]);

    const handleDiscardCachedFeed = useCallback((feedId: string) => {
        model.fotosLiveFeedManager.discardCachedFeed(feedId);
        setInfoFeedId(current => (current === feedId ? null : current));
        setViewerFeedId(current => (current === feedId ? null : current));
    }, [model]);

    const handleDismissFeed = useCallback((feedId: string) => {
        void model.fotosLiveFeedManager.dismissFeed(feedId);
        setInfoFeedId(current => (current === feedId ? null : current));
    }, [model]);

    const handleUpdateFeedConfig = useCallback((feedId: string, config: FotosLiveFeedConfig) => {
        model.fotosLiveFeedManager.updateFeedConfig(feedId, config);
    }, [model]);

    const handleToggleFeedMute = useCallback((feedId: string) => {
        void model.fotosLiveFeedManager.toggleMute(feedId);
    }, [model]);

    const handleSwitchFeedCamera = useCallback((feedId: string) => {
        model.fotosLiveFeedManager.switchCamera(feedId);
    }, [model]);

    const handleSelectFeedQuality = useCallback((feedId: string, preset: FotosLiveQualityPreset) => {
        void model.fotosLiveFeedManager.applyQualityPreset(feedId, preset);
    }, [model]);

    const handleIngestLiveSelection = useCallback(async (feedId: string, selection: LiveIngestSelection) => {
        await model.ingestLiveStreamSelection(feedId, selection);
        gallery.reload();
    }, [gallery, model]);

    const handleRefreshAvailableFeeds = useCallback(() => {
        void model.fotosLiveFeedManager.refreshAvailableSources(2200).catch(() => {});
    }, [model]);

    const showLiveSections = !activeShare && !search.trim() && (filter === 'All' || filter === 'Local');
    const visibleNowFeeds = useMemo(
        () => (filter === 'Local'
            ? liveSnapshot.now.filter(f => f.sourceKind !== 'peer-webrtc' && f.sourceKind !== 'remote-relay')
            : liveSnapshot.now),
        [filter, liveSnapshot.now],
    );
    const visibleAvailableFeeds = useMemo(
        () => (filter === 'Local'
            ? liveSnapshot.available.filter(f => f.sourceKind !== 'peer-webrtc' && f.sourceKind !== 'remote-relay')
            : liveSnapshot.available),
        [filter, liveSnapshot.available],
    );

    const collectionIds = useMemo(
        () => gallery.library.collections.map(collection => collection.id),
        [gallery.library.collections],
    );
    const collectionIdsRef = useRef(collectionIds);
    collectionIdsRef.current = collectionIds;
    const collectionIdsKey = useMemo(
        () => [...collectionIds].sort().join('\0'),
        [collectionIds],
    );

    useFocusEffect(useCallback(() => {
        if (filter === 'Shared') {
            setSharingRefreshTick(tick => tick + 1);
        }
    }, [filter]));

    useEffect(() => {
        if (filter !== 'Shared') return;
        let timer: ReturnType<typeof setTimeout> | null = null;
        const scheduleBump = () => {
            if (timer !== null) return;
            timer = setTimeout(() => {
                timer = null;
                setSharingRefreshTick(tick => tick + 1);
            }, 250);
        };
        const stopGallery = observeFotosMobileGallery(() => {}, scheduleBump, scheduleBump, {refreshOnBlobArrival: false});
        return () => {
            if (timer !== null) clearTimeout(timer);
            stopGallery();
        };
    }, [filter]);

    useEffect(() => {
        if (filter !== 'Shared') return;
        let cancelled = false;
        const currentCollectionIds = collectionIdsRef.current;
        if (!hasLoadedSharingOverviewRef.current) {
            setLoadingSharingOverview(true);
        }
        void (async () => {
            try {
                const peers = await model.listTrustedFotosPeers().catch(() => [] as Array<{id: string; name: string}>);
                const perPeer = await Promise.all(
                    peers.map(async peer => {
                        const sharedIds = currentCollectionIds.length > 0
                            ? await model.listSharedFotosCollectionsForPeer(currentCollectionIds, peer.id).catch(() => new Set<string>())
                            : new Set<string>();
                        return [peer.id, sharedIds] as const;
                    }),
                );
                if (cancelled) return;
                const nextSharedByPeer = new Map(perPeer);
                hasLoadedSharingOverviewRef.current = true;
                setTrustedPeers(peers);
                setSharedCollectionIdsByPeer(nextSharedByPeer);
                setLoadingSharingOverview(false);

                // Resolve PhotoKit native album counts/covers in the background for shared collections only
                // so the Shared tab never blocks on enumerating every album in Apple Photos.
                const sharedCollectionIds = new Set<string>();
                for (const ids of nextSharedByPeer.values()) {
                    for (const id of ids) sharedCollectionIds.add(id);
                }
                if (sharedCollectionIds.size > 0) {
                    const albums = await model
                        .getNativeFotosAlbumSummaries([...sharedCollectionIds])
                        .catch(() => new Map<string, FotosNativeAlbumSummary>());
                    if (!cancelled) {
                        setNativeAlbums(albums);
                    }
                } else {
                    setNativeAlbums(current => (current.size === 0 ? current : new Map()));
                }
            } finally {
                if (!cancelled) {
                    hasLoadedSharingOverviewRef.current = true;
                    setLoadingSharingOverview(false);
                }
            }
        })();
        return () => {
            cancelled = true;
        };
    }, [filter, model, collectionIdsKey, sharingRefreshTick]);

    const unfilteredSharingOverview = useMemo(
        () => filter === 'Shared' ? buildFotosSharingOverview({
            library: gallery.library,
            trustedPeers,
            sharedCollectionIdsByPeer,
            nativeAlbums,
        }) : undefined,
        [filter, gallery.library, trustedPeers, sharedCollectionIdsByPeer, nativeAlbums],
    );

    const sharingOverview = useMemo(
        () => (unfilteredSharingOverview && !activeShare && search.trim()
            ? buildFotosSharingOverview({
                library: gallery.library,
                trustedPeers,
                sharedCollectionIdsByPeer,
                nativeAlbums,
                search,
            })
            : unfilteredSharingOverview),
        [gallery.library, trustedPeers, sharedCollectionIdsByPeer, nativeAlbums, search, unfilteredSharingOverview, activeShare],
    );

    const resolvedActiveShare = useMemo<ActiveSharedSelection | null>(() => {
        if (!unfilteredSharingOverview || !activeShare) return null;
        if (activeShare.kind === 'outbound') {
            const match = unfilteredSharingOverview.outbound.find(item => item.id === activeShare.id);
            if (!match) return activeShare;
            return {
                kind: 'outbound',
                id: match.id,
                title: match.name,
                subtitle: match.subtitle,
                photoHashes: match.photoHashes,
                primaryPeer: match.recipients[0],
            };
        }
        const match = unfilteredSharingOverview.inbound.find(item => item.id === activeShare.id);
        if (!match) return activeShare;
        return {
            kind: 'inbound',
            id: match.id,
            title: match.title,
            subtitle: match.subtitle,
            photoHashes: match.photoHashes,
        };
    }, [filter, activeShare, unfilteredSharingOverview]);

    useEffect(() => {
        if (!unfilteredSharingOverview || !activeShare || loadingSharingOverview) return;
        const stillExists = activeShare.kind === 'outbound'
            ? unfilteredSharingOverview.outbound.some(item => item.id === activeShare.id)
            : unfilteredSharingOverview.inbound.some(item => item.id === activeShare.id);
        if (!stillExists) {
            setActiveShare(null);
        }
    }, [filter, activeShare, loadingSharingOverview, unfilteredSharingOverview]);

    const showSharedOverview = filter === 'Shared' && !resolvedActiveShare;
    const isSharedDrilldown = filter === 'Shared' && Boolean(resolvedActiveShare);

    const rowOptions = useMemo(() => ({
        filter, search, people: gallery.people, sharedPhotoHashes: resolvedActiveShare?.photoHashes,
    }), [filter, search, gallery.people, resolvedActiveShare?.photoHashes]);
    const {rows, timelineRows} = useMemo(
        () => rowsIndex.project(gallery.projection, rowOptions),
        [rowsIndex, gallery.projection, rowOptions],
    );
    const error = gallery.localError ?? gallery.entryError;
    const indexingEmpty = !isSharedDrilldown
        && librarySync.running
        && ((filter === 'Albums' && gallery.library.collections.length === 0)
            || (filter !== 'People' && filter !== 'Albums' && gallery.items.length === 0));
    const waitingForLocalPhotos = (filter === 'All' || filter === 'Local') && gallery.loadingPhotos;
    const loading = isSharedDrilldown
        ? (gallery.loadingEntries || (searchPeople && !gallery.people))
        : (gallery.loadingOwned || waitingForLocalPhotos || indexingEmpty || (searchPeople && !gallery.people));
    const syncIssue = librarySync.lastError ?? inbox.lastError;
    const syncLabel = librarySync.running
        ? (librarySync.discoveredCount > 0 ? `${librarySync.processedCount}/${librarySync.discoveredCount}` : 'Syncing…')
        : inbox.running ? 'Importing' : syncIssue ? 'Sync issue' : 'Sync';
    const showLocalPaging = filter === 'All' || filter === 'Local';
    const searchPlaceholder = showSharedOverview
        ? 'Search shared collections'
        : resolvedActiveShare
            ? `Search in ${resolvedActiveShare.title}`
            : 'Search photos';

    const handleSelectFilter = useCallback((nextFilter: Filter) => {
        setFilter(nextFilter);
        setActiveShare(null);
    }, []);

    const handleSelectShare = useCallback((selection: ActiveSharedSelection) => {
        setSearch('');
        viewport.setOffset(0);
        setActiveShare(selection);
    }, [viewport]);

    const handleOpenSharedPhoto = useCallback((selection: ActiveSharedSelection, photo: FotosSharedPreviewItem) => {
        const queue = gallery.items.filter(item =>
            selection.photoHashes.has(item.entry?.contentHash ?? item.id),
        );
        if (queue.length > 0) {
            setFotosLightboxQueue(queue);
        }
        router.push({
            pathname: '/photo/[contentHash]',
            params: {
                contentHash: photo.entry.contentHash,
                assetId: photo.assetId,
                title: photo.name,
            },
        });
    }, [gallery.items, router]);

    const handleManagePeer = useCallback((peer: {id: string; name: string}) => {
        router.push({pathname: '/pair-device', params: {peerId: peer.id, peerName: peer.name}});
    }, [router]);

    const handleOpenDevices = useCallback(() => {
        router.push('/(tabs)/devices');
    }, [router]);

    const handleOpenSettings = useCallback(() => {
        router.push('/(tabs)/settings');
    }, [router]);

    const photoRowHeight = useMemo(() => {
        const availableWidth = Math.max(120, (listSize.width || window.width) - 12 - (numberOfColumns - 1) * 3);
        return availableWidth / numberOfColumns + 3;
    }, [listSize.width, window.width]);

    const timelineLayout = useMemo(() => buildFotosTimelineLayout({
        rows: timelineRows,
        dayRowHeight: DAY_ROW_HEIGHT,
        photoRowHeight,
        viewportHeight: listSize.height,
    }), [timelineRows, photoRowHeight, listSize.height]);

    const maxScroll = contentHeight > 0 && listSize.height > 0
        ? Math.max(0, contentHeight - listSize.height)
        : timelineLayout.maxScroll;

    const loadMoreAtEnd = useCallback(() => {
        if (rows.length && gallery.canLoadMore && showLocalPaging && !search.trim() && !scrubActive.current) {
            gallery.loadMore();
        }
    }, [rows.length, gallery.canLoadMore, gallery.loadMore, showLocalPaging, search]);

    useEffect(() => () => setGalleryScrubbing(false), []);

    const handleScrubStart = useCallback(() => {
        scrubActive.current = true;
        setGalleryScrubbing(true);
    }, []);
    const handleScrubEnd = useCallback(({nativeEvent}: NativeSyntheticEvent<{ratio: number; cancelled: boolean}>) => {
        scrubActive.current = false;
        setGalleryScrubbing(false);
        if (!nativeEvent.cancelled && nativeEvent.ratio >= 0.92) loadMoreAtEnd();
    }, [loadMoreAtEnd]);
    const handleContentSizeChange = useCallback((_width: number, height: number) => {
        setContentHeight(current => (Math.abs(current - height) < 1 ? current : height));
    }, []);

    // The iOS control observes its UIScrollView directly. Other platforms use
    // the existing React Native timeline and list ref.
    const handleScroll = useCallback(({nativeEvent}: NativeSyntheticEvent<NativeScrollEvent>) => {
        viewport.setOffset(nativeEvent.contentOffset.y);
    }, [viewport]);
    const handleScrubToRatio = useCallback((ratio: number) => {
        const offset = clampUnit(ratio) * maxScroll;
        viewport.setOffset(offset);
        listRef.current?.scrollToOffset({offset, animated: false});
        if (ratio >= 0.92) loadMoreAtEnd();
    }, [viewport, maxScroll, loadMoreAtEnd]);
    const handleScrollToTop = useCallback(() => {
        viewport.setOffset(0);
        listRef.current?.scrollToOffset({offset: 0, animated: true});
    }, [viewport]);

    const currentRows = useRef(rows);
    useLayoutEffect(() => { currentRows.current = rows; }, [rows]);
    useLayoutEffect(() => {
        if (!useNativeScrubber || showSharedOverview) return;
        const tag = readScrollViewTag(listRef.current);
        if (tag !== undefined) {
            setScrollViewTag(current => (current === tag ? current : tag));
        }
    }, [useNativeScrubber, showSharedOverview, rows.length, listSize.height, contentHeight]);
    const openPhoto = useCallback((photo: FotosGalleryItem) => {
        setFotosLightboxQueue(currentRows.current.flatMap(row => row.kind === 'photos' ? row.items : []));
        router.push({pathname: '/photo/[contentHash]', params: {
            contentHash: photo.entry?.contentHash ?? (photo.id === photo.asset?.id ? 'local' : photo.id),
            assetId: photo.asset?.id ?? photo.localAssetId, title: photo.name,
        }});
    }, [router]);

    // FlashList reassigns rows. Each column keeps its mounted tile as its photo changes.
    const renderRow = useCallback(({item}: {item: Row}) => item.kind === 'day' ? (
        <GalleryDayRow label={item.label} dark={dark} />
    ) : (
        <GalleryPhotoRow items={item.items} dark={dark} rowHeight={photoRowHeight} onOpen={openPhoto} />
    ), [dark, photoRowHeight, openPhoto]);

    return (
        <View style={[styles.screen, {backgroundColor: screenBackground(dark)}]}>
            <View style={styles.controls}>
                <View style={styles.toolbar}>
                    <View style={[styles.search, {backgroundColor: cardBackground(dark), borderColor: borderColor(dark)}]}>
                        <Search size={17} color={mutedTextColor(dark)} />
                        <TextInput accessibilityLabel={searchPlaceholder} value={search} onChangeText={setSearch}
                            placeholder={searchPlaceholder} placeholderTextColor={mutedTextColor(dark)}
                            style={[styles.searchInput, {color: textColor(dark)}]} returnKeyType="search" clearButtonMode="while-editing" />
                    </View>
                    <Pressable accessibilityRole="button" accessibilityLabel="Open sync status" onPress={() => router.push('/runtime')}
                        style={[styles.pill, {backgroundColor: syncIssue ? cardBackground(dark) : mutedCardBackground(dark)}]}>
                        <Cloud size={15} color={syncIssue ? palette.danger : palette.accent} />
                        <Text numberOfLines={1} style={{color: textColor(dark), fontWeight: '600', fontSize: 12}}>
                            {syncLabel}
                        </Text>
                    </Pressable>
                </View>
                <View style={styles.filters}>
                    {filters.map(name => (
                        <Pressable key={name} accessibilityRole="button" accessibilityState={{selected: name === filter}}
                            onPress={() => handleSelectFilter(name)} style={[styles.filter, name === filter && {backgroundColor: palette.accentSoft}]}>
                            <Text
                                numberOfLines={1}
                                adjustsFontSizeToFit
                                minimumFontScale={0.8}
                                maxFontSizeMultiplier={1.2}
                                style={[styles.filterText, {color: name === filter ? palette.accentStrong : mutedTextColor(dark)}]}
                            >
                                {name}
                            </Text>
                        </Pressable>
                    ))}
                </View>
                {resolvedActiveShare ? (
                    <View style={[styles.shareBanner, {backgroundColor: cardBackground(dark), borderColor: palette.accent}]}>
                        <Pressable
                            accessibilityRole="button"
                            accessibilityLabel="Back to shared collections"
                            onPress={() => {
                                setSearch('');
                                setActiveShare(null);
                            }}
                            style={[styles.shareBackButton, {backgroundColor: palette.accentSoft}]}
                        >
                            <ArrowLeft size={18} color={palette.accentStrong} />
                        </Pressable>
                        <View style={styles.shareBannerBody}>
                            <Text numberOfLines={1} style={[styles.shareBannerTitle, {color: textColor(dark)}]}>
                                {resolvedActiveShare.title}
                            </Text>
                            <Text numberOfLines={1} style={[styles.shareBannerSubtitle, {color: palette.accentStrong}]}>
                                {resolvedActiveShare.subtitle}
                            </Text>
                        </View>
                        {resolvedActiveShare.kind === 'outbound' ? (
                            <Pressable
                                accessibilityRole="button"
                                accessibilityLabel={`Manage sharing for ${resolvedActiveShare.title}`}
                                onPress={() => {
                                    if (resolvedActiveShare.primaryPeer) {
                                        handleManagePeer(resolvedActiveShare.primaryPeer);
                                    } else {
                                        handleOpenDevices();
                                    }
                                }}
                                style={[styles.shareManagePill, {backgroundColor: palette.accentSoft}]}
                            >
                                <Text style={[styles.shareManageText, {color: palette.accentStrong}]}>Manage</Text>
                            </Pressable>
                        ) : null}
                    </View>
                ) : null}
                {gallery.supportsPhotos && gallery.permission && !gallery.permission.granted ? (
                    <Pressable accessibilityRole="button" onPress={() => void (
                        gallery.permission?.canAskAgain ? gallery.requestPermission() : Linking.openSettings()
                    )}>
                        <Text style={styles.action}>{gallery.permission.canAskAgain ? 'Show photos from this device' : 'Open photo permission settings'}</Text>
                    </Pressable>
                ) : null}
                {error ? (
                    <Pressable accessibilityRole="button" accessibilityLabel="Refresh library" onPress={gallery.reload}>
                        <Text style={{color: palette.danger}}>{error} Tap to retry.</Text>
                    </Pressable>
                ) : null}
            </View>
            {showSharedOverview && sharingOverview ? (
                <FotosSharedOverview
                    overview={sharingOverview}
                    loading={loadingSharingOverview}
                    search={search}
                    acceptSharingEnabled={runtime.snapshot.fotosSettings.acceptSharing}
                    onSelectShare={handleSelectShare}
                    onOpenPhoto={handleOpenSharedPhoto}
                    onManagePeer={handleManagePeer}
                    onOpenDevices={handleOpenDevices}
                    onOpenSettings={handleOpenSettings}
                />
            ) : (
                <View
                    style={styles.listContainer}
                    onLayout={event => {
                        const {width, height} = event.nativeEvent.layout;
                        setListSize(current =>
                            Math.abs(current.width - width) < 1 && Math.abs(current.height - height) < 1
                                ? current
                                : {width, height},
                        );
                    }}
                >
                    <FlashList<Row>
                        ref={bindList}
                        data={rows}
                        keyExtractor={rowKeyExtractor}
                        getItemType={rowItemType}
                        drawDistance={600}
                        contentContainerStyle={styles.grid}
                        keyboardShouldPersistTaps="handled"
                        showsVerticalScrollIndicator={false}
                        scrollEventThrottle={16}
                        onScroll={useNativeScrubber ? undefined : handleScroll}
                        onContentSizeChange={useNativeScrubber ? undefined : handleContentSizeChange}
                        onEndReached={loadMoreAtEnd}
                        onEndReachedThreshold={0.55}
                        ListHeaderComponent={showLiveSections ? (
                            <FotosGalleryLiveSections
                                nowFeeds={visibleNowFeeds}
                                availableFeeds={visibleAvailableFeeds}
                                discovering={liveSnapshot.discovering}
                                dark={dark}
                                onPressNowFeed={handlePressNowFeed}
                                onPressAvailableFeed={handlePressAvailableFeed}
                                onPressFeedInfo={handlePressFeedInfo}
                                onRefreshAvailable={handleRefreshAvailableFeeds}
                                onVisibleFeedsChange={handleVisibleLiveFeedsChange}
                            />
                        ) : null}
                        ListEmptyComponent={(
                            <View style={styles.empty}>
                                {loading ? <ActivityIndicator color={palette.accent} /> : <Images color={mutedTextColor(dark)} size={32} />}
                                <Text style={{color: mutedTextColor(dark), textAlign: 'center'}}>
                                    {indexingEmpty
                                        ? (librarySync.discoveredCount > 0
                                            ? `Indexing local photos and albums… (${librarySync.processedCount}/${librarySync.discoveredCount})`
                                            : 'Indexing local photos and albums…')
                                        : loading
                                            ? 'Loading photos…'
                                            : search
                                                ? 'No photos match your search'
                                                : isSharedDrilldown
                                                    ? 'No synced photos in this shared collection yet'
                                                    : filter === 'People'
                                                        ? 'No detected people yet'
                                                        : 'No photos to show'}
                                </Text>
                            </View>
                        )}
                        ListFooterComponent={rows.length > 0 && gallery.canLoadMore && showLocalPaging ? (
                            <Pressable accessibilityRole="button" onPress={gallery.loadMore} disabled={gallery.loadingPhotos} style={styles.more}>
                                <Text style={styles.action}>{gallery.loadingPhotos ? 'Loading photos…' : 'Load more local photos'}</Text>
                            </Pressable>
                        ) : null}
                        renderItem={renderRow}
                    />
                    {useNativeScrubber ? (
                        <FotosNativeTimelineScrubber layout={timelineLayout} scrollViewTag={scrollViewTag} dark={dark}
                            onScrubStart={handleScrubStart} onScrubEnd={handleScrubEnd} />
                    ) : (
                        <FotosTimelineScrubber layout={timelineLayout} viewport={viewport} maxScroll={maxScroll}
                            onScrubToRatio={handleScrubToRatio} onScrollToTop={handleScrollToTop} />
                    )}
                </View>
            )}
            <FotosLiveStreamInfoSheet
                visible={Boolean(infoFeed)}
                feed={infoFeed}
                deviceCapabilities={liveSnapshot.deviceCapabilities}
                castPeers={trustedPeers}
                busy={activatingFeed}
                error={liveActionError}
                onClose={() => {
                    setInfoFeedId(null);
                    setLiveActionError(undefined);
                }}
                onActivate={(feedId, config) => {
                    void handleActivateFeed(feedId, config);
                }}
                onUpdateConfig={handleUpdateFeedConfig}
                onDeactivate={handleDeactivateFeed}
                onDiscardCache={handleDiscardCachedFeed}
                onDismiss={handleDismissFeed}
                onOpenViewer={feed => {
                    setInfoFeedId(null);
                    setViewerFeedId(feed.feedId);
                }}
            />
            <FotosLiveStreamViewer
                visible={Boolean(viewerFeed)}
                feed={viewerFeed}
                muted={viewerMuted}
                onMinimize={() => setViewerFeedId(null)}
                onDeactivate={handleDeactivateFeed}
                onDiscardCache={handleDiscardCachedFeed}
                onOpenInfo={handlePressFeedInfo}
                onToggleMute={handleToggleFeedMute}
                onSwitchCamera={handleSwitchFeedCamera}
                onSelectQuality={handleSelectFeedQuality}
                onIngestSelection={handleIngestLiveSelection}
            />
        </View>
    );
}

const styles = StyleSheet.create({
    screen: {flex: 1},
    listContainer: {flex: 1},
    controls: {paddingVertical: 10, paddingHorizontal: 12, gap: 10},
    toolbar: {flexDirection: 'row', alignItems: 'center', gap: 8},
    search: {flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8, borderWidth: 1, borderRadius: 12, paddingHorizontal: 10},
    searchInput: {flex: 1, minHeight: 40, fontSize: 15},
    pill: {flexDirection: 'row', alignItems: 'center', gap: 6, borderRadius: 16, paddingVertical: 8, paddingHorizontal: 10, flexShrink: 0},
    filters: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 4},
    filter: {paddingVertical: 6, paddingHorizontal: 8, borderRadius: 16, alignItems: 'center', justifyContent: 'center', flexShrink: 1},
    filterText: {fontWeight: '700', fontSize: 13},
    shareBanner: {flexDirection: 'row', alignItems: 'center', gap: 10, borderRadius: 16, borderWidth: 1, paddingHorizontal: 12, paddingVertical: 10},
    shareBackButton: {width: 34, height: 34, borderRadius: 10, alignItems: 'center', justifyContent: 'center'},
    shareBannerBody: {flex: 1, gap: 2},
    shareBannerTitle: {fontSize: 15, fontWeight: '700'},
    shareBannerSubtitle: {fontSize: 13},
    shareManagePill: {borderRadius: 999, paddingHorizontal: 12, paddingVertical: 6},
    shareManageText: {fontSize: 13, fontWeight: '700'},
    grid: {paddingHorizontal: 6, paddingBottom: 18},
    dayRow: {height: DAY_ROW_HEIGHT, justifyContent: 'flex-end', paddingBottom: 8, paddingHorizontal: 6},
    day: {fontSize: 17, fontWeight: '700'},
    dayLight: {color: textColor(false)},
    dayDark: {color: textColor(true)},
    photoRow: {flexDirection: 'row', gap: 3, paddingBottom: 3},
    tile: {flex: 1, height: '100%', overflow: 'hidden', borderRadius: 4, justifyContent: 'flex-end', alignItems: 'flex-start'},
    tileLight: {backgroundColor: mutedCardBackground(false)},
    tileDark: {backgroundColor: mutedCardBackground(true)},
    badges: {backgroundColor: 'rgba(0,0,0,0.52)', borderRadius: 5, margin: 4, paddingHorizontal: 5, paddingVertical: 1},
    badgeText: {color: '#ffffff', fontSize: 11, fontWeight: '700', lineHeight: 14},
    empty: {alignItems: 'center', padding: 28, gap: 8},
    more: {alignItems: 'center', padding: 14},
    action: {color: palette.accent, padding: 4, fontWeight: '700'},
});
