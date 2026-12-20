import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
    FlatList,
    Image,
    KeyboardAvoidingView,
    Platform,
    Pressable,
    ScrollView,
    Share,
    StyleSheet,
    Text,
    View,
    useColorScheme,
    useWindowDimensions,
    type NativeScrollEvent,
    type NativeSyntheticEvent,
} from 'react-native';
import {useLocalSearchParams, useRouter} from 'expo-router';
import {File, Paths} from 'expo-file-system';
import * as MediaLibrary from 'expo-media-library';
import {ArrowLeft, ChevronDown, ChevronUp, Info, Share2, Star} from 'lucide-react-native';
import {
    traceFotosAcquisitions,
    type FotosContentVersions,
    type FotosEntry,
    type FotosFaceDetections,
    type FotosMetadataPatch,
} from '@refinio/fotos.core';
import {readFotosOriginal} from '@refinio/fotos.core/filesystem';
import {useModel} from '../../ios-ui';
import {FotosGalleryImage} from '../../ios-ui/components/FotosGalleryImage';
import {FotosLightboxShareMenu} from '../../ios-ui/components/FotosLightboxShareMenu';
import {FotosMetadataSection} from '../../ios-ui/components/FotosMetadataSection';
import {
    FOTOS_SETTINGS_MODULE_ID,
    normalizeFotosSettingsSection,
} from '../../ios-ui/fotos-settings';
import {useFotosGalleryEntries} from '../../ios-ui/hooks/useFotosMobileGallery';
import {getFotosPhotoKit, type FotosPhotoKitOriginal} from '../../ios-ui/services/FotosPhotoKit';
import {getFotosFaceNames, readFotosMobileFaceDetections} from '../../ios-ui/services/FotosMobileFaces';
import {buildEntryFromAsset, isEditableFotosCollection} from '../../ios-ui/services/FotosMediaLibrarySync';
import {
    clampLightboxIndex,
    getFotosLightboxQueue,
    resolveFotosLightboxSession,
    type FotosLightboxItem,
} from '../../ios-ui/services/FotosLightboxQueue';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {borderColor, palette, screenBackground, textColor} from '../../src/theme';

const extensions: Record<string, string> = {
    'image/jpeg': 'jpg', 'image/png': 'png', 'image/heic': 'heic', 'image/heif': 'heif',
    'image/avif': 'avif', 'image/webp': 'webp', 'image/gif': 'gif', 'image/tiff': 'tiff',
    'video/quicktime': 'mov', 'video/mp4': 'mp4',
};

export default function PhotoLightbox() {
    const {contentHash, assetId, title} = useLocalSearchParams<{contentHash: string; assetId?: string; title?: string}>();
    const router = useRouter();
    const model = useModel();
    const dark = useColorScheme() === 'dark';
    const insets = useSafeAreaInsets();
    const {width: windowWidth, height: windowHeight} = useWindowDimensions();
    const pageWidth = Math.max(1, windowWidth);
    const {library, loading, error: libraryError, refresh} = useFotosGalleryEntries(model);

    // Capture the queue snapshot on open so library refreshes keep the same swipe sequence.
    const queueSnapshotRef = useRef<readonly FotosLightboxItem[]>(getFotosLightboxQueue());
    const session = useMemo(
        () => resolveFotosLightboxSession(queueSnapshotRef.current, {
            contentHash: contentHash ?? 'local',
            assetId,
            title,
        }, library),
        [assetId, contentHash, library, title],
    );

    const listRef = useRef<FlatList<FotosLightboxItem>>(null);
    const [activeIndex, setActiveIndex] = useState(session.initialIndex);
    const initializedRouteKeyRef = useRef(`${contentHash ?? ''}:${assetId ?? ''}`);
    useEffect(() => {
        const routeKey = `${contentHash ?? ''}:${assetId ?? ''}`;
        if (initializedRouteKeyRef.current !== routeKey) {
            initializedRouteKeyRef.current = routeKey;
            setActiveIndex(session.initialIndex);
            listRef.current?.scrollToIndex({index: session.initialIndex, animated: false});
        } else {
            setActiveIndex(current => clampLightboxIndex(current, session.items.length));
        }
    }, [assetId, contentHash, session.initialIndex, session.items.length]);

    const safeIndex = clampLightboxIndex(activeIndex, session.items.length);
    const activeItem = session.items[safeIndex];
    const activeContentHash = activeItem?.contentHash ?? contentHash ?? 'local';
    const activeAssetId = activeItem?.assetId ?? (session.items.length <= 1 ? assetId : undefined);
    const activeTitle = activeItem?.title ?? title;

    const [details, setDetails] = useState(false);
    const [shareMenuOpen, setShareMenuOpen] = useState(false);
    const [local, setLocal] = useState<FotosPhotoKitOriginal>();
    const [networkAccess, setNetworkAccess] = useState(false);
    const [original, setOriginal] = useState<{entry: FotosEntry; uri: string}>();
    const [traces, setTraces] = useState<Awaited<ReturnType<typeof traceFotosAcquisitions>>>();
    const [versions, setVersions] = useState<FotosContentVersions | null>(null);
    const [versionsLoading, setVersionsLoading] = useState(false);
    const [versionsRevision, setVersionsRevision] = useState(0);
    const [keepVersionHistory, setKeepVersionHistory] = useState(false);
    const [busy, setBusy] = useState(false);
    const [message, setMessage] = useState<string>();
    const [faceAnalysis, setFaceAnalysis] = useState<{entry: FotosEntry; detections: FotosFaceDetections}>();
    const files = useRef(new Set<File>());
    const alive = useRef(true);

    const resolvedContentHash = activeContentHash !== 'local'
        ? activeContentHash
        : (activeAssetId ? library.localHashes.get(activeAssetId) : undefined)
            ?? (local?.status === 'available' ? local.contentHash : undefined);
    const ownedEntry = resolvedContentHash
        ? library.owned.find(item => item.contentHash === resolvedContentHash)
        : undefined;
    const entry = ownedEntry
        ?? (resolvedContentHash ? library.shared.find(item => item.contentHash === resolvedContentHash) : undefined)
        ?? activeItem?.entry;
    const currentEntry = useRef(entry);
    currentEntry.current = entry;
    const collections = resolvedContentHash
        ? library.collections.filter(collection => collection.photoHashes.has(resolvedContentHash))
        : [];
    const editableCollections = useMemo(
        () => library.collections.filter(collection => isEditableFotosCollection(model.ownerId, collection.id)),
        [library.collections, model.ownerId],
    );
    const hash = local?.status === 'available' ? local.contentHash : resolvedContentHash;
    const name = entry?.originalFilename ?? local?.asset.filename ?? activeTitle ?? 'Photo';

    // Load keepVersionHistory setting from Fotos settings
    useEffect(() => {
        let disposed = false;
        void model.settingsPlan?.getSection({moduleId: FOTOS_SETTINGS_MODULE_ID})
            .then(result => {
                if (disposed) return;
                const normalized = normalizeFotosSettingsSection(result?.values as Record<string, unknown> | undefined);
                setKeepVersionHistory(normalized.keepVersionHistory);
            })
            .catch(() => {});
        return () => { disposed = true; };
    }, [model]);

    const handleKeepVersionHistoryChange = useCallback((enabled: boolean) => {
        setKeepVersionHistory(enabled);
        void model.settingsPlan?.updateSection({
            moduleId: FOTOS_SETTINGS_MODULE_ID,
            values: {keepVersionHistory: enabled},
        }).catch(() => {});
    }, [model]);

    // Reset per-photo transient state whenever the user swipes to another photo.
    useEffect(() => {
        setLocal(undefined);
        setNetworkAccess(false);
        setTraces(undefined);
        setVersions(null);
        setFaceAnalysis(undefined);
        setMessage(undefined);
        setShareMenuOpen(false);
    }, [activeContentHash, activeAssetId]);

    useEffect(() => {
        alive.current = true;
        const temporary = files.current;
        return () => {
            alive.current = false;
            for (const file of temporary) {
                if (file.exists) file.delete();
            }
            temporary.clear();
        };
    }, []);

    useEffect(() => {
        if (!activeAssetId || (!details && !networkAccess)) return;
        let disposed = false;
        void (async () => {
            try {
                const result = await getFotosPhotoKit().inspectOriginal(activeAssetId, networkAccess);
                if (!disposed) setLocal(result);
            } catch (error) {
                if (!disposed) setMessage(error instanceof Error ? error.message : String(error));
            }
        })();
        return () => { disposed = true; };
    }, [activeAssetId, details, networkAccess]);

    useEffect(() => {
        setTraces(undefined);
        if (!details || !entry?.acquisitionObservations?.size) return;
        let disposed = false;
        void traceFotosAcquisitions(entry, {maxDepth: 4, maxNodes: 24, maxResources: 48}).then(result => {
            if (!disposed) setTraces(result);
        }).catch(error => {
            if (!disposed) setMessage(error instanceof Error ? error.message : String(error));
        });
        return () => { disposed = true; };
    }, [details, entry]);

    useEffect(() => {
        if (!details || !ownedEntry) {
            setVersions(null);
            setVersionsLoading(false);
            return;
        }
        const service = model.fotosMediaLibrarySync;
        if (!service) return;
        let disposed = false;
        setVersionsLoading(true);
        void service.loadPhotoContentVersions(ownedEntry.contentHash, name)
            .then(loaded => {
                if (!disposed) setVersions(loaded);
            })
            .catch(() => {
                if (!disposed) setVersions(null);
            })
            .finally(() => {
                if (!disposed) setVersionsLoading(false);
            });
        return () => { disposed = true; };
    }, [details, model.fotosMediaLibrarySync, name, ownedEntry, versionsRevision]);

    useEffect(() => {
        if (!details || !entry?.faceCount) return;
        let disposed = false;
        void readFotosMobileFaceDetections(entry).then(detections => {
            if (!disposed && detections) setFaceAnalysis({entry, detections});
        }).catch(error => {
            if (!disposed) setMessage(error instanceof Error ? error.message : String(error));
        });
        return () => { disposed = true; };
    }, [details, entry]);

    useEffect(() => {
        if (activeAssetId || !entry || !entry.mime.startsWith('image/')) return;
        const ext = extensions[entry.mime];
        if (!ext) return;
        if (original?.entry === entry) return;
        let disposed = false;
        void (async () => {
            try {
                const {content} = await readFotosOriginal(entry);
                if (disposed || !alive.current || currentEntry.current !== entry) return;
                const file = new File(Paths.cache, `fotos-${entry.contentHash}-${Date.now()}.${ext}`);
                files.current.add(file);
                file.create();
                file.write(new Uint8Array(content));
                setOriginal({entry, uri: file.uri});
            } catch {
                // Keep thumbnail fallback visible; the user can retry via "Load original".
            }
        })();
        return () => { disposed = true; };
    }, [activeAssetId, entry, original]);

    async function loadOriginal(save: boolean) {
        if (!entry || busy) return;
        const ext = extensions[entry.mime];
        if (!ext) {
            setMessage('This original format is unavailable for export.');
            return;
        }
        setBusy(true);
        setMessage(undefined);
        try {
            let uri = original?.entry === entry ? original.uri : undefined;
            if (!uri) {
                const {content} = await readFotosOriginal(entry);
                if (!alive.current || currentEntry.current !== entry) return;
                const file = new File(Paths.cache, `fotos-${entry.contentHash}-${Date.now()}.${ext}`);
                files.current.add(file);
                file.create();
                file.write(new Uint8Array(content));
                uri = file.uri;
                setOriginal({entry, uri});
            }
            if (save) {
                const existing = await MediaLibrary.getPermissionsAsync(true);
                const access = existing.granted ? existing : await MediaLibrary.requestPermissionsAsync(true);
                if (!access.granted) throw new Error('Allow fotos to add photos to your library to save this original.');
                await MediaLibrary.Asset.create(uri);
                if (alive.current) setMessage('Saved to Apple Photos.');
            }
        } catch (error) {
            if (alive.current) setMessage(error instanceof Error ? error.message : String(error));
        } finally {
            if (alive.current) setBusy(false);
        }
    }

    async function addToCollection(target: {id: string} | {name: string}) {
        if (!ownedEntry || busy) return;
        setBusy(true);
        try {
            const service = model.fotosMediaLibrarySync;
            if (!service) throw new Error('Your Fotos library is unavailable.');
            await service.addPhotoToCollection(ownedEntry.contentHash, target);
            if (!alive.current) return;
            setMessage('Added to collection.');
        } catch (error) {
            if (alive.current) setMessage(error instanceof Error ? error.message : String(error));
        } finally {
            if (alive.current) setBusy(false);
        }
    }

    const handleUpdateMetadata = useCallback(async (patch: FotosMetadataPatch) => {
        if (!ownedEntry) throw new Error('Only photos in your library can be edited.');
        const service = model.fotosMediaLibrarySync;
        if (!service) throw new Error('Your Fotos library is unavailable.');
        await service.updatePhotoMetadata(ownedEntry.contentHash, patch, {keepVersionHistory});
        if (!alive.current) return;
        setVersionsRevision(rev => rev + 1);
        refresh();
    }, [keepVersionHistory, model.fotosMediaLibrarySync, ownedEntry, refresh]);

    const handleRestoreVersion = useCallback(async (targetEntryHash: string) => {
        if (!ownedEntry) throw new Error('Only photos in your library can be restored.');
        const service = model.fotosMediaLibrarySync;
        if (!service) throw new Error('Your Fotos library is unavailable.');
        await service.restorePhotoEntryVersion(ownedEntry.contentHash, targetEntryHash, {keepVersionHistory});
        if (!alive.current) return;
        setVersionsRevision(rev => rev + 1);
        refresh();
    }, [keepVersionHistory, model.fotosMediaLibrarySync, ownedEntry, refresh]);

    const handleCompactVersions = useCallback(async () => {
        if (!ownedEntry) return;
        const service = model.fotosMediaLibrarySync;
        if (!service) return;
        await service.compactPhotoEntryVersionHistory(ownedEntry.contentHash);
        if (!alive.current) return;
        setVersionsRevision(rev => rev + 1);
    }, [model.fotosMediaLibrarySync, ownedEntry]);

    const handleToggleFavorite = useCallback(async () => {
        if (!ownedEntry || busy) return;
        setBusy(true);
        setMessage(undefined);
        try {
            await handleUpdateMetadata({favorite: !ownedEntry.favorite});
        } catch (error) {
            if (alive.current) setMessage(error instanceof Error ? error.message : String(error));
        } finally {
            if (alive.current) setBusy(false);
        }
    }, [busy, handleUpdateMetadata, ownedEntry]);

    async function shareCurrentPhotoNatively() {
        if (busy) return;
        setBusy(true);
        setMessage(undefined);
        try {
            let fileUri: string | undefined;
            if (activeAssetId) {
                fileUri = await getFotosPhotoKit().originalFile(activeAssetId, true);
            } else if (entry) {
                const ext = extensions[entry.mime];
                if (!ext) {
                    throw new Error('This original format is unavailable for sharing.');
                }
                fileUri = original?.entry === entry ? original.uri : undefined;
                if (!fileUri) {
                    const {content} = await readFotosOriginal(entry);
                    if (!alive.current || currentEntry.current !== entry) return;
                    const file = new File(Paths.cache, `fotos-${entry.contentHash}-${Date.now()}.${ext}`);
                    files.current.add(file);
                    file.create();
                    file.write(new Uint8Array(content));
                    fileUri = file.uri;
                    setOriginal({entry, uri: fileUri});
                }
            }
            if (!fileUri) {
                throw new Error('This photo is unavailable for sharing.');
            }
            await Share.share({url: fileUri, title: name});
        } catch (error) {
            if (alive.current) setMessage(error instanceof Error ? error.message : String(error));
        } finally {
            if (alive.current) setBusy(false);
        }
    }

    async function addToLibrary() {
        if (!activeAssetId || busy) return;
        setBusy(true);
        setMessage(undefined);
        try {
            const summary = await model.syncPhotoLibraryAssetsById([activeAssetId], networkAccess);
            if (!alive.current) return;
            const saved = summary.syncedEntries.find(item => item.assetId === activeAssetId);
            if (!saved) {
                const reason = summary.deferredAssets.length ? 'Load the original from iCloud to add it to Fotos.' : 'This photo could not be added to Fotos.';
                setMessage(summary.issues[0]?.reason ?? reason);
                return;
            }
            setMessage('Added to Fotos.');
        } catch (error) {
            if (alive.current) setMessage(error instanceof Error ? error.message : String(error));
        } finally {
            if (alive.current) setBusy(false);
        }
    }

    const handleMomentumScrollEnd = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
        const nextIndex = clampLightboxIndex(
            Math.round(event.nativeEvent.contentOffset.x / pageWidth),
            session.items.length,
        );
        setActiveIndex(nextIndex);
    }, [pageWidth, session.items.length]);

    const getItemLayout = useCallback((_: ArrayLike<FotosLightboxItem> | null | undefined, index: number) => ({
        length: pageWidth,
        offset: pageWidth * index,
        index,
    }), [pageWidth]);

    const handleScrollToIndexFailed = useCallback((info: {index: number}) => {
        listRef.current?.scrollToOffset({offset: info.index * pageWidth, animated: false});
    }, [pageWidth]);

    const photoDetails = entry ?? (local?.status === 'available' ? buildEntryFromAsset(local) : undefined);
    const names = getFotosFaceNames(faceAnalysis?.entry === entry ? faceAnalysis?.detections : undefined);
    const preview = original && original.entry === entry && entry.mime.startsWith('image/') ? original.uri : undefined;
    const dockedImageHeight = Math.max(180, Math.min(340, Math.round(windowHeight * 0.36)));

    const renderPage = useCallback(({item, index}: {item: FotosLightboxItem; index: number}) => {
        const isCurrent = index === safeIndex;
        const pagePreview = isCurrent ? preview : undefined;
        return (
            <View style={{width: pageWidth, flex: 1}}>
                <ScrollView
                    style={styles.viewer}
                    contentContainerStyle={styles.viewerContent}
                    minimumZoomScale={1}
                    maximumZoomScale={4}
                    centerContent
                    bouncesZoom
                    showsVerticalScrollIndicator={false}
                    showsHorizontalScrollIndicator={false}
                >
                    {pagePreview ? (
                        <Image style={StyleSheet.absoluteFill} source={{uri: pagePreview}} resizeMode="contain" />
                    ) : (
                        <FotosGalleryImage
                            item={{localAssetId: item.assetId, entry: item.entry}}
                            resizeMode="contain"
                            allowNetworkAccess={isCurrent && networkAccess}
                        />
                    )}
                </ScrollView>
            </View>
        );
    }, [networkAccess, pageWidth, preview, safeIndex]);

    return (
        <KeyboardAvoidingView
            style={[styles.screen, {paddingTop: insets.top, paddingBottom: insets.bottom}]}
            behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        >
            <View style={styles.bar}>
                <Pressable accessibilityRole="button" accessibilityLabel="Back to library" onPress={() => router.canGoBack() ? router.back() : router.replace('/library')}>
                    <ArrowLeft size={24} color="white" />
                </Pressable>
                <View style={styles.titleBlock}>
                    <Text numberOfLines={1} style={styles.title}>{name}</Text>
                    {session.items.length > 1 ? (
                        <Text style={styles.counter}>{safeIndex + 1} / {session.items.length}</Text>
                    ) : null}
                </View>
                <View style={styles.barActions}>
                    {ownedEntry ? (
                        <Pressable
                            accessibilityRole="button"
                            accessibilityLabel={ownedEntry.favorite ? 'Remove from favorites' : 'Add to favorites'}
                            hitSlop={8}
                            disabled={busy}
                            onPress={() => void handleToggleFavorite()}
                        >
                            <Star
                                size={22}
                                color={ownedEntry.favorite ? '#f59e0b' : 'white'}
                                fill={ownedEntry.favorite ? '#f59e0b' : 'none'}
                            />
                        </Pressable>
                    ) : null}
                    <Pressable
                        accessibilityRole="button"
                        accessibilityLabel="Share photo"
                        hitSlop={8}
                        onPress={() => setShareMenuOpen(true)}
                    >
                        <Share2 size={22} color="white" />
                    </Pressable>
                    <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={details ? 'Hide photo details' : 'Show photo details'}
                        hitSlop={8}
                        onPress={() => setDetails(open => !open)}
                    >
                        <Info size={24} color={details ? palette.accent : 'white'} />
                    </Pressable>
                </View>
            </View>

            {/* Image stage — stays visibly pinned above the scrollable details section */}
            <View style={details ? {height: dockedImageHeight} : styles.pager}>
                <FlatList
                    ref={listRef}
                    style={styles.pager}
                    data={session.items}
                    keyExtractor={(item, index) => `${item.id}:${index}`}
                    horizontal
                    pagingEnabled
                    showsHorizontalScrollIndicator={false}
                    initialScrollIndex={session.initialIndex}
                    getItemLayout={getItemLayout}
                    onScrollToIndexFailed={handleScrollToIndexFailed}
                    onMomentumScrollEnd={handleMomentumScrollEnd}
                    initialNumToRender={1}
                    maxToRenderPerBatch={2}
                    windowSize={3}
                    extraData={`${safeIndex}:${preview ?? ''}:${networkAccess}`}
                    renderItem={renderPage}
                />
            </View>

            {details ? (
                /* Non-overlay scrollable metadata & editing section directly beneath the image */
                <View
                    style={[
                        styles.detailsPane,
                        {backgroundColor: screenBackground(dark), borderTopColor: borderColor(dark)},
                    ]}
                >
                    <View style={[styles.detailsHeader, {borderBottomColor: borderColor(dark)}]}>
                        <Text style={[styles.headingText, {color: textColor(dark)}]}>Photo details</Text>
                        <Pressable
                            accessibilityRole="button"
                            accessibilityLabel="Hide photo details"
                            onPress={() => setDetails(false)}
                            style={styles.hideBtn}
                        >
                            <ChevronDown size={16} color={palette.accent} />
                            <Text style={styles.action}>Hide</Text>
                        </Pressable>
                    </View>
                    <ScrollView
                        style={styles.detailsScroll}
                        contentContainerStyle={styles.detailsContent}
                        keyboardShouldPersistTaps="handled"
                    >
                        <FotosMetadataSection
                            dark={dark}
                            name={name}
                            hash={hash}
                            photoDetails={photoDetails}
                            ownedEntry={ownedEntry}
                            activeAssetId={activeAssetId}
                            fallbackLocation={local?.asset.location}
                            collections={collections}
                            editableCollections={editableCollections}
                            faceCount={entry?.faceCount}
                            peopleNames={names}
                            traces={traces}
                            versions={versions}
                            versionsLoading={versionsLoading}
                            keepVersionHistory={keepVersionHistory}
                            onKeepVersionHistoryChange={handleKeepVersionHistoryChange}
                            onUpdateMetadata={ownedEntry ? handleUpdateMetadata : undefined}
                            onRestoreVersion={ownedEntry ? handleRestoreVersion : undefined}
                            onCompactVersions={ownedEntry ? handleCompactVersions : undefined}
                            onAddToCollection={ownedEntry ? addToCollection : undefined}
                            onAddToLibrary={addToLibrary}
                            onSaveToApplePhotos={() => loadOriginal(true)}
                            showAddToLibrary={Boolean(activeAssetId && !ownedEntry && !loading)}
                            showSaveToApplePhotos={Boolean(!activeAssetId && entry && model.platformCapabilities.currentPlatform === 'ios')}
                            busy={busy}
                            message={message}
                        />
                    </ScrollView>
                </View>
            ) : (
                <View style={styles.footer}>
                    {model.platformCapabilities.currentPlatform === 'ios' && activeAssetId && !networkAccess && local?.status !== 'available' ? (
                        <Pressable accessibilityRole="button" onPress={() => setNetworkAccess(true)}><Text style={styles.footerText}>Load from iCloud</Text></Pressable>
                    ) : null}
                    {!activeAssetId && entry && !preview ? (
                        <Pressable accessibilityRole="button" disabled={busy} onPress={() => void loadOriginal(false)}>
                            <Text style={styles.footerText}>{busy ? 'Loading original…' : 'Load original'}</Text>
                        </Pressable>
                    ) : null}
                    {!activeAssetId && !entry ? <Text style={styles.footerText}>{libraryError ?? (loading ? 'Loading photo…' : 'Photo unavailable')}</Text> : null}
                    {message ? <Text style={styles.footerText}>{message}</Text> : null}
                    <Pressable
                        accessibilityRole="button"
                        accessibilityLabel="Show photo details"
                        onPress={() => setDetails(true)}
                        style={styles.detailsTrigger}
                    >
                        <ChevronUp size={16} color="#a1a1aa" />
                        <Text style={styles.detailsTriggerText}>Photo details & metadata</Text>
                    </Pressable>
                </View>
            )}

            <FotosLightboxShareMenu
                visible={shareMenuOpen}
                onClose={() => setShareMenuOpen(false)}
                canNativeShare={Platform.OS === 'ios' && Boolean(activeAssetId || entry)}
                onRequestNativeShare={() => void shareCurrentPhotoNatively()}
                canAddToCollection={Boolean(ownedEntry || activeAssetId)}
                photoName={name}
                ownedContentHash={ownedEntry?.contentHash}
                activeAssetId={activeAssetId}
                collections={library.collections}
                onLibraryChanged={refresh}
                onNotice={setMessage}
                onOpenDevices={() => router.push('/(tabs)/devices')}
                onManageFireTvCollections={peer =>
                    router.push({
                        pathname: '/pair-device',
                        params: {peerId: peer.id, peerName: peer.name},
                    })
                }
            />
        </KeyboardAvoidingView>
    );
}

const styles = StyleSheet.create({
    screen: {flex: 1, backgroundColor: '#0b0b0b'},
    bar: {flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 18, minHeight: 48},
    barActions: {flexDirection: 'row', alignItems: 'center', gap: 16},
    titleBlock: {flex: 1, alignItems: 'center'},
    title: {textAlign: 'center', color: 'white', fontSize: 16, fontWeight: '600'},
    counter: {color: '#a1a1aa', fontSize: 12, marginTop: 1},
    pager: {flex: 1},
    viewer: {flex: 1},
    viewerContent: {flexGrow: 1},
    footer: {alignItems: 'center', paddingVertical: 10, paddingHorizontal: 14, gap: 8},
    footerText: {color: '#f0f0f0', textAlign: 'center'},
    detailsTrigger: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        paddingHorizontal: 14,
        paddingVertical: 6,
        borderRadius: 999,
        backgroundColor: 'rgba(255,255,255,0.08)',
    },
    detailsTriggerText: {color: '#e4e4e7', fontSize: 13, fontWeight: '600'},
    detailsPane: {
        flex: 1,
        borderTopWidth: StyleSheet.hairlineWidth,
    },
    detailsHeader: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        paddingHorizontal: 18,
        paddingVertical: 12,
        borderBottomWidth: StyleSheet.hairlineWidth,
    },
    detailsScroll: {flex: 1},
    detailsContent: {padding: 18, paddingBottom: 32},
    headingText: {fontSize: 16, fontWeight: '700'},
    hideBtn: {flexDirection: 'row', alignItems: 'center', gap: 4},
    action: {color: palette.accent, fontWeight: '700'},
});
