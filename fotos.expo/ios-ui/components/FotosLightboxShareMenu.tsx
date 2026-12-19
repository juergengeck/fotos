import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
    ActivityIndicator,
    KeyboardAvoidingView,
    Modal,
    Platform,
    Pressable,
    ScrollView,
    StyleSheet,
    Text,
    TextInput,
    View,
    useWindowDimensions,
} from 'react-native';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {
    Check,
    ChevronDown,
    ChevronRight,
    FolderPlus,
    Plus,
    Share2,
    Tv,
    Users,
    X,
} from 'lucide-react-native';
import type {FotosCollection} from '@refinio/fotos.core';
import {useModel} from '../hooks/ModelContext';
import {useInstances} from '../hooks/useInstances';
import {getFotosLibraryAutoSync} from '../services/FotosLibraryAutoSync';
import {
    addCurrentPhotoToSharedCollection,
    buildFotosLightboxShareModel,
    formatAddPhotoToSharedCollectionNotice,
    formatShareRecipientsLabel,
    type FotosLightboxShareCollection,
    type FotosSharePeer,
} from '../services/FotosLightboxShare';
import {palette} from '../../src/theme';

export interface FotosLightboxShareMenuProps {
    visible: boolean;
    onClose: () => void;
    onRequestNativeShare?: () => void;
    canNativeShare: boolean;
    canAddToCollection: boolean;
    photoName: string;
    ownedContentHash?: string;
    activeAssetId?: string;
    collections: readonly FotosCollection[];
    onLibraryChanged: () => void;
    onNotice: (message: string) => void;
    onOpenDevices: () => void;
    onManageFireTvCollections: (peer: {id: string; name: string}) => void;
}

export function FotosLightboxShareMenu({
    visible,
    onClose,
    onRequestNativeShare,
    canNativeShare,
    canAddToCollection,
    photoName,
    ownedContentHash,
    activeAssetId,
    collections,
    onLibraryChanged,
    onNotice,
    onOpenDevices,
    onManageFireTvCollections,
}: FotosLightboxShareMenuProps) {
    const model = useModel();
    const {contactInstances} = useInstances();
    const insets = useSafeAreaInsets();
    const {width: windowWidth, height: windowHeight} = useWindowDimensions();

    const [loadingPeers, setLoadingPeers] = useState(false);
    const [trustedPeers, setTrustedPeers] = useState<Array<{id: string; name: string}>>([]);
    const [sharedCollectionIdsByPeer, setSharedCollectionIdsByPeer] = useState<Map<string, Set<string>>>(
        () => new Map(),
    );
    const [activeActionKey, setActiveActionKey] = useState<string | null>(null);
    const [actionStatus, setActionStatus] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [showCreateForm, setShowCreateForm] = useState(false);
    const [showUnshared, setShowUnshared] = useState(false);
    const [newCollectionName, setNewCollectionName] = useState('');
    const [selectedPeerIds, setSelectedPeerIds] = useState<Set<string>>(() => new Set());
    const pendingNativeShareRef = useRef(false);
    const mountedRef = useRef(true);
    const actionGenerationRef = useRef(0);
    const wasVisibleRef = useRef(false);
    const busyRef = useRef(false);
    busyRef.current = activeActionKey !== null;

    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
        };
    }, []);

    // Pause background full-library indexing whenever the share menu is open or
    // publishing so Fire TV collection creation and preview generation never
    // wait behind background library chunks.
    useEffect(() => {
        if (!visible && !activeActionKey) return;
        return getFotosLibraryAutoSync(model).suspend();
    }, [activeActionKey, model, visible]);

    const collectionIds = useMemo(
        () => collections.map(collection => collection.id),
        [collections],
    );
    const collectionIdsRef = useRef(collectionIds);
    collectionIdsRef.current = collectionIds;
    const collectionIdsKey = useMemo(
        () => [...collectionIds].sort().join('\0'),
        [collectionIds],
    );

    useEffect(() => {
        const justOpened = visible && !wasVisibleRef.current;
        wasVisibleRef.current = visible;
        if (!visible) return;
        if (!justOpened && busyRef.current) return;
        if (justOpened) {
            setError(null);
            setShowCreateForm(false);
            setShowUnshared(false);
            setNewCollectionName('');
        }

        if (!canAddToCollection) {
            setLoadingPeers(false);
            return;
        }

        let cancelled = false;
        setLoadingPeers(true);
        void (async () => {
            try {
                const peers = await model.listTrustedFotosPeers();
                if (cancelled) return;
                setTrustedPeers(peers);

                const currentCollectionIds = collectionIdsRef.current;
                const entries = await Promise.all(
                    peers.map(async peer => {
                        const shared = currentCollectionIds.length > 0
                            ? await model.listSharedFotosCollectionsForPeer(currentCollectionIds, peer.id).catch(() => new Set<string>())
                            : new Set<string>();
                        return [peer.id, shared] as const;
                    }),
                );
                if (cancelled) return;
                setSharedCollectionIdsByPeer(new Map(entries));
            } catch (err) {
                if (!cancelled) {
                    setError(err instanceof Error ? err.message : String(err));
                }
            } finally {
                if (!cancelled) {
                    setLoadingPeers(false);
                }
            }
        })();

        return () => {
            cancelled = true;
        };
    }, [canAddToCollection, collectionIdsKey, model, visible]);

    const shareModel = useMemo(
        () => buildFotosLightboxShareModel({
            ownerId: model.ownerId,
            collections,
            currentContentHash: ownedContentHash,
            trustedPeers,
            sharedCollectionIdsByPeer,
            contactInstances,
        }),
        [collections, contactInstances, model.ownerId, ownedContentHash, sharedCollectionIdsByPeer, trustedPeers],
    );

    // Pre-select Fire TV peers (or the sole trusted peer) whenever the available peers change.
    useEffect(() => {
        if (!visible) return;
        if (shareModel.fireTvPeers.length > 0) {
            setSelectedPeerIds(new Set([shareModel.fireTvPeers[0].id]));
        } else if (shareModel.allPeers.length > 0) {
            setSelectedPeerIds(new Set([shareModel.allPeers[0].id]));
        } else {
            setSelectedPeerIds(new Set());
        }
    }, [shareModel.allPeers, shareModel.fireTvPeers, visible]);

    const selectedPeers = useMemo(
        () => shareModel.allPeers.filter(peer => selectedPeerIds.has(peer.id)),
        [selectedPeerIds, shareModel.allPeers],
    );

    const busy = activeActionKey !== null;

    const handleClose = useCallback(() => {
        actionGenerationRef.current += 1;
        setActiveActionKey(null);
        setActionStatus(null);
        onClose();
    }, [onClose]);

    const handleModalDismiss = useCallback(() => {
        if (pendingNativeShareRef.current) {
            pendingNativeShareRef.current = false;
            onRequestNativeShare?.();
        }
    }, [onRequestNativeShare]);

    const triggerNativeShare = useCallback(() => {
        if (busy || !onRequestNativeShare) return;
        pendingNativeShareRef.current = true;
        onClose();
        if (Platform.OS !== 'ios') {
            setTimeout(() => {
                if (pendingNativeShareRef.current) {
                    pendingNativeShareRef.current = false;
                    onRequestNativeShare();
                }
            }, 120);
        }
    }, [busy, onClose, onRequestNativeShare]);

    const togglePeerSelection = useCallback((peerId: string) => {
        setSelectedPeerIds(current => {
            const next = new Set(current);
            if (next.has(peerId)) {
                next.delete(peerId);
            } else {
                next.add(peerId);
            }
            return next;
        });
    }, []);

    const publishToCollection = useCallback(async (
        actionKey: string,
        target: {id: string} | {name: string},
        recipients: readonly FotosSharePeer[],
    ) => {
        if (busy) return;
        const generation = ++actionGenerationRef.current;
        const releaseSuspend = getFotosLibraryAutoSync(model).suspend();
        setActiveActionKey(actionKey);
        setActionStatus('Preparing…');
        setError(null);
        try {
            const result = await addCurrentPhotoToSharedCollection(
                {
                    syncAssetById: assetId => model.syncPhotoLibraryAssetsById([assetId], true, {skipAlbumSync: true}),
                    addPhotosToCollection: (hashes, nextTarget) => model.addPhotosToCollection(hashes, nextTarget),
                    shareCollection: (collectionId, peerId, options) =>
                        model.shareFotosCollection(collectionId, peerId, progress => {
                            if (!mountedRef.current || actionGenerationRef.current !== generation) return;
                            const peerName = recipients.find(peer => peer.id === peerId)?.name ?? 'device';
                            if (progress.phase === 'previews') {
                                setActionStatus(
                                    progress.totalCount > 1
                                        ? `Preparing previews (${progress.processedCount}/${progress.totalCount})…`
                                        : 'Preparing preview…',
                                );
                            } else if (progress.phase === 'publishing') {
                                setActionStatus(`Syncing to ${peerName}…`);
                            }
                        }, options),
                },
                {
                    ownedContentHash,
                    activeAssetId,
                    target,
                    recipients,
                    onStatus: status => {
                        if (mountedRef.current && actionGenerationRef.current === generation) {
                            setActionStatus(status);
                        }
                    },
                },
            );
            onLibraryChanged();
            const notice = formatAddPhotoToSharedCollectionNotice(result);
            if (!mountedRef.current || actionGenerationRef.current !== generation) {
                if (mountedRef.current) onNotice(notice);
                return;
            }

            if (result.publishedPeers.length > 0) {
                setSharedCollectionIdsByPeer(current => {
                    const next = new Map(current);
                    for (const peer of result.publishedPeers) {
                        const set = new Set(next.get(peer.id) ?? []);
                        set.add(result.collection.id);
                        next.set(peer.id, set);
                    }
                    return next;
                });
            }

            if (result.failedPeers.length > 0) {
                setError(notice);
            } else {
                onNotice(notice);
                onClose();
            }
        } catch (err) {
            if (mountedRef.current && actionGenerationRef.current === generation) {
                setError(err instanceof Error ? err.message : String(err));
            }
        } finally {
            releaseSuspend();
            if (mountedRef.current && actionGenerationRef.current === generation) {
                setActiveActionKey(null);
                setActionStatus(null);
            }
        }
    }, [activeAssetId, busy, model, onClose, onLibraryChanged, onNotice, ownedContentHash]);

    const handleAddToSharedCollection = useCallback((collection: FotosLightboxShareCollection) => {
        void publishToCollection(
            `collection:${collection.id}`,
            {id: collection.id},
            collection.recipients,
        );
    }, [publishToCollection]);

    const handleAddToUnsharedCollection = useCallback((collection: FotosLightboxShareCollection) => {
        if (selectedPeers.length === 0) {
            setError('Choose a Fire TV or trusted peer to share with.');
            return;
        }
        void publishToCollection(
            `unshared:${collection.id}`,
            {id: collection.id},
            selectedPeers,
        );
    }, [publishToCollection, selectedPeers]);

    const handleCreateAndShare = useCallback(() => {
        const trimmed = newCollectionName.trim();
        if (!trimmed) {
            setError('Enter a name for the new collection.');
            return;
        }
        if (selectedPeers.length === 0) {
            setError('Choose at least one device or peer to share with.');
            return;
        }
        void publishToCollection('create', {name: trimmed}, selectedPeers);
    }, [newCollectionName, publishToCollection, selectedPeers]);

    const handleManageFireTv = useCallback(() => {
        if (busy) return;
        onClose();
        if (shareModel.fireTvPeers.length === 1) {
            onManageFireTvCollections({
                id: shareModel.fireTvPeers[0].id,
                name: shareModel.fireTvPeers[0].name,
            });
        } else {
            onOpenDevices();
        }
    }, [busy, onClose, onManageFireTvCollections, onOpenDevices, shareModel.fireTvPeers]);

    const handlePairFireStick = useCallback(() => {
        if (busy) return;
        onClose();
        onOpenDevices();
    }, [busy, onClose, onOpenDevices]);

    const popupWidth = Math.min(340, Math.max(260, windowWidth - 28));
    const popupMaxHeight = Math.max(260, Math.floor(windowHeight * 0.72));
    const hasFireTv = shareModel.fireTvPeers.length > 0;
    const hasAnyPeers = shareModel.allPeers.length > 0;
    const primaryFireTvLabel = shareModel.fireTvPeers.length === 1
        ? shareModel.fireTvPeers[0].name
        : 'Fire Stick';

    const renderCollectionRow = (
        collection: FotosLightboxShareCollection,
        actionKey: string,
        onPress: () => void,
        iconKind: 'fire' | 'peer',
    ) => {
        const isRowBusy = activeActionKey === actionKey;
        const alreadyIn = collection.containsCurrentPhoto;
        const recipientSummary = formatShareRecipientsLabel(collection.recipients);
        const countLabel = `${collection.photoCount} ${collection.photoCount === 1 ? 'photo' : 'photos'}`;
        const anyOnline = collection.recipients.some(peer => peer.online);

        return (
            <Pressable
                key={collection.id}
                accessibilityRole="button"
                accessibilityLabel={
                    alreadyIn
                        ? `${collection.name}, already includes this photo`
                        : `Add to ${collection.name}, shared with ${recipientSummary}`
                }
                disabled={busy || alreadyIn}
                onPress={onPress}
                style={({pressed}) => [
                    styles.menuRow,
                    pressed && !busy && !alreadyIn && styles.menuRowPressed,
                    (busy && !isRowBusy) && styles.menuRowDimmed,
                ]}
            >
                <View style={[styles.rowIconBox, iconKind === 'fire' && styles.rowIconBoxFire]}>
                    {iconKind === 'fire' ? (
                        <Tv size={16} color={palette.accent} />
                    ) : (
                        <Users size={16} color="#93c5fd" />
                    )}
                </View>
                <View style={styles.rowTextBlock}>
                    <Text numberOfLines={1} style={styles.rowTitle}>{collection.name}</Text>
                    <View style={styles.rowMetaRow}>
                        {anyOnline ? <View style={styles.onlineDot} /> : null}
                        <Text numberOfLines={1} style={styles.rowSubtitle}>
                            {recipientSummary} · {countLabel}
                        </Text>
                    </View>
                </View>
                <View style={styles.rowTrailing}>
                    {isRowBusy ? (
                        <ActivityIndicator size="small" color={palette.accent} />
                    ) : alreadyIn ? (
                        <View style={styles.addedBadge}>
                            <Check size={13} color="#ffffff" strokeWidth={3} />
                        </View>
                    ) : (
                        <Plus size={18} color="#d4d4d8" />
                    )}
                </View>
            </Pressable>
        );
    };

    const renderPeerChips = () => {
        if (shareModel.allPeers.length <= 1) return null;
        return (
            <View style={styles.peerChips}>
                {shareModel.allPeers.map(peer => {
                    const selected = selectedPeerIds.has(peer.id);
                    return (
                        <Pressable
                            key={peer.id}
                            accessibilityRole="checkbox"
                            accessibilityState={{checked: selected}}
                            disabled={busy}
                            onPress={() => togglePeerSelection(peer.id)}
                            style={[
                                styles.peerChip,
                                selected && styles.peerChipSelected,
                            ]}
                        >
                            {peer.isFireTv ? (
                                <Tv size={12} color={selected ? '#ffffff' : '#d4d4d8'} />
                            ) : (
                                <Users size={12} color={selected ? '#ffffff' : '#d4d4d8'} />
                            )}
                            <Text
                                numberOfLines={1}
                                style={[
                                    styles.peerChipText,
                                    selected && styles.peerChipTextSelected,
                                ]}
                            >
                                {peer.name}
                            </Text>
                        </Pressable>
                    );
                })}
            </View>
        );
    };

    return (
        <Modal
            visible={visible}
            transparent
            animationType="fade"
            statusBarTranslucent
            onRequestClose={handleClose}
            onDismiss={handleModalDismiss}
        >
            <KeyboardAvoidingView
                style={styles.overlay}
                behavior={Platform.OS === 'ios' ? 'padding' : undefined}
            >
                <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Close share menu"
                    style={StyleSheet.absoluteFill}
                    onPress={handleClose}
                />

                <View
                    style={[
                        styles.popup,
                        {
                            top: insets.top + 52,
                            right: Math.max(14, insets.right + 14),
                            width: popupWidth,
                            maxHeight: popupMaxHeight,
                        },
                    ]}
                >
                    <View style={styles.popupHeader}>
                        <Text numberOfLines={1} style={styles.popupTitle}>
                            Share “{photoName}”
                        </Text>
                        <Pressable
                            accessibilityRole="button"
                            accessibilityLabel="Close share menu"
                            onPress={handleClose}
                            hitSlop={8}
                            style={styles.closeButton}
                        >
                            <X size={18} color="#a1a1aa" />
                        </Pressable>
                    </View>

                    <ScrollView
                        style={styles.popupScroll}
                        contentContainerStyle={styles.popupContent}
                        keyboardShouldPersistTaps="handled"
                        showsVerticalScrollIndicator={false}
                    >
                        {canNativeShare && onRequestNativeShare ? (
                            <>
                                <Pressable
                                    accessibilityRole="button"
                                    accessibilityLabel="Share photo with other apps"
                                    disabled={busy}
                                    onPress={triggerNativeShare}
                                    style={({pressed}) => [
                                        styles.menuRow,
                                        pressed && !busy && styles.menuRowPressed,
                                    ]}
                                >
                                    <View style={styles.rowIconBox}>
                                        <Share2 size={16} color="#f4f4f5" />
                                    </View>
                                    <View style={styles.rowTextBlock}>
                                        <Text style={styles.rowTitle}>Share…</Text>
                                        <Text style={styles.rowSubtitle}>AirDrop, Messages, Apps</Text>
                                    </View>
                                    <ChevronRight size={16} color="#71717a" />
                                </Pressable>
                                {canAddToCollection ? <View style={styles.divider} /> : null}
                            </>
                        ) : null}

                        {canAddToCollection ? (
                            loadingPeers && trustedPeers.length === 0 ? (
                                <View style={styles.loadingRow}>
                                    <ActivityIndicator size="small" color={palette.accent} />
                                    <Text style={styles.mutedText}>Loading shared collections…</Text>
                                </View>
                            ) : (
                                <>
                                    <View style={styles.sectionHeaderRow}>
                                        <Tv size={12} color={palette.accent} />
                                        <Text style={styles.sectionLabel}>
                                            {hasFireTv ? `SHARE TO ${primaryFireTvLabel.toUpperCase()}` : 'FIRE STICK'}
                                        </Text>
                                    </View>

                                    {shareModel.fireTvSharedCollections.map(collection =>
                                        renderCollectionRow(
                                            collection,
                                            `collection:${collection.id}`,
                                            () => handleAddToSharedCollection(collection),
                                            'fire',
                                        ),
                                    )}

                                    {shareModel.fireTvSharedCollections.length === 0 && hasFireTv ? (
                                        <Text style={styles.hintText}>
                                            {shareModel.readOnlySharedCollections.some(c => c.sharedWithFireTv)
                                                ? 'Albums synced from your device gallery are read-only here. Create a Fotos collection below to add photos directly to your Fire Stick.'
                                                : `No editable collections are shared with ${primaryFireTvLabel} yet. Create one below to send this photo now.`}
                                        </Text>
                                    ) : null}

                                    {!hasFireTv ? (
                                        <Pressable
                                            accessibilityRole="button"
                                            accessibilityLabel="Pair Fire Stick"
                                            disabled={busy}
                                            onPress={handlePairFireStick}
                                            style={({pressed}) => [
                                                styles.menuRow,
                                                pressed && !busy && styles.menuRowPressed,
                                            ]}
                                        >
                                            <View style={[styles.rowIconBox, styles.rowIconBoxFire]}>
                                                <Tv size={16} color={palette.accent} />
                                            </View>
                                            <View style={styles.rowTextBlock}>
                                                <Text style={styles.rowTitle}>Pair Fire Stick…</Text>
                                                <Text style={styles.rowSubtitle}>Connect your Fire TV in Devices</Text>
                                            </View>
                                            <ChevronRight size={16} color="#71717a" />
                                        </Pressable>
                                    ) : null}

                                    {shareModel.otherSharedCollections.length > 0 ? (
                                        <>
                                            <View style={styles.divider} />
                                            <View style={styles.sectionHeaderRow}>
                                                <Users size={12} color="#93c5fd" />
                                                <Text style={styles.sectionLabel}>SHARED COLLECTIONS</Text>
                                            </View>
                                            {shareModel.otherSharedCollections.map(collection =>
                                                renderCollectionRow(
                                                    collection,
                                                    `collection:${collection.id}`,
                                                    () => handleAddToSharedCollection(collection),
                                                    'peer',
                                                ),
                                            )}
                                        </>
                                    ) : null}

                                    {hasAnyPeers ? (
                                        <>
                                            <View style={styles.divider} />
                                            <Pressable
                                                accessibilityRole="button"
                                                disabled={busy}
                                                onPress={() => {
                                                    setShowCreateForm(current => !current);
                                                    setError(null);
                                                }}
                                                style={({pressed}) => [
                                                    styles.menuRow,
                                                    pressed && !busy && styles.menuRowPressed,
                                                ]}
                                            >
                                                <View style={styles.rowIconBox}>
                                                    <FolderPlus size={16} color={palette.accent} />
                                                </View>
                                                <View style={styles.rowTextBlock}>
                                                    <Text style={[styles.rowTitle, {color: palette.accent}]}>
                                                        {hasFireTv ? 'New Fire Stick collection…' : 'New shared collection…'}
                                                    </Text>
                                                </View>
                                                {showCreateForm ? (
                                                    <ChevronDown size={16} color="#a1a1aa" />
                                                ) : (
                                                    <ChevronRight size={16} color="#71717a" />
                                                )}
                                            </Pressable>

                                            {showCreateForm ? (
                                                <View style={styles.inlineForm}>
                                                    <TextInput
                                                        accessibilityLabel="New shared collection name"
                                                        value={newCollectionName}
                                                        onChangeText={setNewCollectionName}
                                                        editable={!busy}
                                                        placeholder={hasFireTv ? 'e.g. Living Room' : 'Collection name'}
                                                        placeholderTextColor="#71717a"
                                                        returnKeyType="done"
                                                        onSubmitEditing={handleCreateAndShare}
                                                        style={styles.input}
                                                    />
                                                    {renderPeerChips()}
                                                    <Pressable
                                                        accessibilityRole="button"
                                                        disabled={busy || !newCollectionName.trim() || selectedPeers.length === 0}
                                                        onPress={handleCreateAndShare}
                                                        style={[
                                                            styles.primaryButton,
                                                            (busy || !newCollectionName.trim() || selectedPeers.length === 0) && styles.primaryButtonDisabled,
                                                        ]}
                                                    >
                                                        {activeActionKey === 'create' ? (
                                                            <View style={{flexDirection: 'row', alignItems: 'center', gap: 8}}>
                                                                <ActivityIndicator size="small" color="#ffffff" />
                                                                {actionStatus ? (
                                                                    <Text numberOfLines={1} style={styles.primaryButtonText}>
                                                                        {actionStatus}
                                                                    </Text>
                                                                ) : null}
                                                            </View>
                                                        ) : (
                                                            <Text style={styles.primaryButtonText}>
                                                                Create &amp; Share
                                                            </Text>
                                                        )}
                                                    </Pressable>
                                                </View>
                                            ) : null}

                                            {shareModel.unsharedEditableCollections.length > 0 ? (
                                                <>
                                                    <Pressable
                                                        accessibilityRole="button"
                                                        disabled={busy}
                                                        onPress={() => {
                                                            setShowUnshared(current => !current);
                                                            setError(null);
                                                        }}
                                                        style={({pressed}) => [
                                                            styles.compactToggleRow,
                                                            pressed && !busy && styles.menuRowPressed,
                                                        ]}
                                                    >
                                                        <Text style={styles.compactToggleText}>
                                                            Share an existing collection ({shareModel.unsharedEditableCollections.length})
                                                        </Text>
                                                        {showUnshared ? (
                                                            <ChevronDown size={15} color="#a1a1aa" />
                                                        ) : (
                                                            <ChevronRight size={15} color="#71717a" />
                                                        )}
                                                    </Pressable>
                                                    {showUnshared ? (
                                                        <View style={styles.unsharedBlock}>
                                                            {renderPeerChips()}
                                                            {shareModel.unsharedEditableCollections.map(collection =>
                                                                renderCollectionRow(
                                                                    collection,
                                                                    `unshared:${collection.id}`,
                                                                    () => handleAddToUnsharedCollection(collection),
                                                                    hasFireTv ? 'fire' : 'peer',
                                                                ),
                                                            )}
                                                        </View>
                                                    ) : null}
                                                </>
                                            ) : null}

                                            {hasFireTv ? (
                                                <Pressable
                                                    accessibilityRole="button"
                                                    disabled={busy}
                                                    onPress={handleManageFireTv}
                                                    style={({pressed}) => [
                                                        styles.compactToggleRow,
                                                        pressed && !busy && styles.menuRowPressed,
                                                    ]}
                                                >
                                                    <Text style={styles.compactLinkText}>
                                                        Manage {primaryFireTvLabel} collections
                                                    </Text>
                                                    <ChevronRight size={15} color="#71717a" />
                                                </Pressable>
                                            ) : null}
                                        </>
                                    ) : null}
                                </>
                            )
                        ) : !canNativeShare ? (
                            <Text style={styles.hintText}>
                                This shared photo can be saved from Photo details.
                            </Text>
                        ) : null}

                        {error ? (
                            <View style={styles.errorBanner}>
                                <Text accessibilityRole="alert" style={styles.errorText}>{error}</Text>
                            </View>
                        ) : null}
                    </ScrollView>
                </View>
            </KeyboardAvoidingView>
        </Modal>
    );
}

const styles = StyleSheet.create({
    overlay: {
        flex: 1,
        backgroundColor: 'rgba(0, 0, 0, 0.45)',
    },
    popup: {
        position: 'absolute',
        borderRadius: 16,
        backgroundColor: '#171920',
        borderWidth: 1,
        borderColor: '#2c303a',
        overflow: 'hidden',
        shadowColor: '#000000',
        shadowOpacity: 0.45,
        shadowRadius: 18,
        shadowOffset: {width: 0, height: 10},
        elevation: 14,
    },
    popupHeader: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        paddingHorizontal: 14,
        paddingVertical: 11,
        borderBottomWidth: StyleSheet.hairlineWidth,
        borderBottomColor: '#2c303a',
        gap: 10,
    },
    popupTitle: {
        flex: 1,
        color: '#f4f4f5',
        fontSize: 14,
        fontWeight: '700',
    },
    closeButton: {
        width: 28,
        height: 28,
        borderRadius: 14,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: '#232630',
    },
    popupScroll: {
        flexGrow: 0,
    },
    popupContent: {
        paddingVertical: 6,
    },
    divider: {
        height: StyleSheet.hairlineWidth,
        backgroundColor: '#2c303a',
        marginVertical: 6,
        marginHorizontal: 14,
    },
    sectionHeaderRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        paddingHorizontal: 14,
        paddingTop: 6,
        paddingBottom: 4,
    },
    sectionLabel: {
        color: '#a1a1aa',
        fontSize: 11,
        fontWeight: '700',
        letterSpacing: 0.6,
    },
    menuRow: {
        flexDirection: 'row',
        alignItems: 'center',
        paddingHorizontal: 14,
        paddingVertical: 10,
        gap: 11,
    },
    menuRowPressed: {
        backgroundColor: '#232733',
    },
    menuRowDimmed: {
        opacity: 0.45,
    },
    rowIconBox: {
        width: 32,
        height: 32,
        borderRadius: 9,
        backgroundColor: '#242834',
        alignItems: 'center',
        justifyContent: 'center',
    },
    rowIconBoxFire: {
        backgroundColor: 'rgba(220, 38, 38, 0.16)',
    },
    rowTextBlock: {
        flex: 1,
        gap: 2,
    },
    rowTitle: {
        color: '#f4f4f5',
        fontSize: 14,
        fontWeight: '600',
    },
    rowMetaRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 5,
    },
    onlineDot: {
        width: 6,
        height: 6,
        borderRadius: 3,
        backgroundColor: '#22c55e',
    },
    rowSubtitle: {
        flex: 1,
        color: '#a1a1aa',
        fontSize: 12,
    },
    rowTrailing: {
        width: 26,
        alignItems: 'center',
        justifyContent: 'center',
    },
    addedBadge: {
        width: 22,
        height: 22,
        borderRadius: 11,
        backgroundColor: palette.accent,
        alignItems: 'center',
        justifyContent: 'center',
    },
    loadingRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
        paddingHorizontal: 14,
        paddingVertical: 14,
    },
    mutedText: {
        color: '#a1a1aa',
        fontSize: 13,
    },
    hintText: {
        color: '#a1a1aa',
        fontSize: 12,
        lineHeight: 17,
        paddingHorizontal: 14,
        paddingVertical: 6,
    },
    inlineForm: {
        paddingHorizontal: 14,
        paddingTop: 4,
        paddingBottom: 10,
        gap: 10,
    },
    input: {
        minHeight: 40,
        borderRadius: 10,
        borderWidth: 1,
        borderColor: '#343946',
        backgroundColor: '#101217',
        color: '#f4f4f5',
        paddingHorizontal: 12,
        fontSize: 14,
    },
    peerChips: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        gap: 6,
    },
    peerChip: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 5,
        paddingHorizontal: 10,
        paddingVertical: 6,
        borderRadius: 999,
        backgroundColor: '#232733',
        borderWidth: 1,
        borderColor: '#343946',
        maxWidth: '100%',
    },
    peerChipSelected: {
        backgroundColor: palette.accent,
        borderColor: palette.accent,
    },
    peerChipText: {
        color: '#e4e4e7',
        fontSize: 12,
        fontWeight: '600',
    },
    peerChipTextSelected: {
        color: '#ffffff',
    },
    primaryButton: {
        minHeight: 40,
        borderRadius: 10,
        backgroundColor: palette.accent,
        alignItems: 'center',
        justifyContent: 'center',
        paddingHorizontal: 14,
    },
    primaryButtonDisabled: {
        opacity: 0.45,
    },
    primaryButtonText: {
        color: '#ffffff',
        fontSize: 14,
        fontWeight: '700',
    },
    compactToggleRow: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        paddingHorizontal: 14,
        paddingVertical: 9,
        gap: 8,
    },
    compactToggleText: {
        color: '#d4d4d8',
        fontSize: 13,
        fontWeight: '600',
    },
    compactLinkText: {
        color: '#a1a1aa',
        fontSize: 12,
        fontWeight: '600',
    },
    unsharedBlock: {
        paddingBottom: 4,
        gap: 4,
    },
    errorBanner: {
        marginHorizontal: 14,
        marginTop: 6,
        marginBottom: 8,
        padding: 10,
        borderRadius: 10,
        backgroundColor: 'rgba(220, 38, 38, 0.16)',
        borderWidth: 1,
        borderColor: 'rgba(248, 113, 113, 0.35)',
    },
    errorText: {
        color: '#fca5a5',
        fontSize: 12,
        lineHeight: 17,
    },
});
