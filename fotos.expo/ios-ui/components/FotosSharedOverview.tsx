import {
    ActivityIndicator,
    Pressable,
    ScrollView,
    StyleSheet,
    Text,
    View,
    useColorScheme,
} from 'react-native';
import {Check, ChevronRight, Images, Share2, Tv, Users} from 'lucide-react-native';
import {FotosGalleryImage} from './FotosGalleryImage';
import type {
    ActiveSharedSelection,
    FotosSharedPreviewItem,
    FotosSharingOverviewModel,
    InboundSharedScopeItem,
    OutboundSharedCollectionItem,
} from '../services/FotosSharingOverview';
import {
    borderColor,
    cardBackground,
    mutedCardBackground,
    mutedTextColor,
    palette,
    textColor,
} from '../../src/theme';

const THUMB_GRID_COLUMNS = 4;

export interface FotosSharedOverviewProps {
    overview: FotosSharingOverviewModel;
    loading: boolean;
    search: string;
    acceptSharingEnabled: boolean;
    onSelectShare: (selection: ActiveSharedSelection) => void;
    onOpenPhoto: (selection: ActiveSharedSelection, photo: FotosSharedPreviewItem) => void;
    onManagePeer: (peer: {id: string; name: string}) => void;
    onOpenDevices: () => void;
    onOpenSettings: () => void;
}

function SharedThumbnailGrid({
    items,
    totalCount,
    dark,
    onPressPhoto,
    onPressMore,
}: {
    items: readonly FotosSharedPreviewItem[];
    totalCount: number;
    dark: boolean;
    onPressPhoto: (photo: FotosSharedPreviewItem) => void;
    onPressMore: () => void;
}) {
    if (items.length === 0) return null;
    const rows: FotosSharedPreviewItem[][] = [];
    for (let offset = 0; offset < items.length; offset += THUMB_GRID_COLUMNS) {
        rows.push(items.slice(offset, offset + THUMB_GRID_COLUMNS));
    }
    const overflowCount = Math.max(0, totalCount - items.length);

    return (
        <View style={styles.thumbGrid}>
            {rows.map((row, rowIndex) => {
                const isLastRow = rowIndex === rows.length - 1;
                return (
                    <View key={`row:${row[0].id}`} style={styles.thumbGridRow}>
                        {row.map((photo, colIndex) => {
                            const isOverflowTile =
                                overflowCount > 0 && isLastRow && colIndex === row.length - 1;
                            return (
                                <Pressable
                                    key={photo.id}
                                    accessibilityRole="button"
                                    accessibilityLabel={
                                        isOverflowTile
                                            ? `View all ${totalCount} photos`
                                            : photo.name
                                    }
                                    onPress={() =>
                                        isOverflowTile ? onPressMore() : onPressPhoto(photo)
                                    }
                                    style={[
                                        styles.thumbTile,
                                        {backgroundColor: mutedCardBackground(dark)},
                                    ]}
                                >
                                    <FotosGalleryImage
                                        item={{
                                            asset: photo.assetId ? {id: photo.assetId} : undefined,
                                            entry: photo.entry,
                                        }}
                                    />
                                    {isOverflowTile ? (
                                        <View style={styles.overflowScrim}>
                                            <Text style={styles.overflowText}>+{overflowCount}</Text>
                                        </View>
                                    ) : null}
                                </Pressable>
                            );
                        })}
                        {Array.from(
                            {length: THUMB_GRID_COLUMNS - row.length},
                            (_, index) => (
                                <View key={`spacer:${index}`} style={styles.thumbSpacer} />
                            ),
                        )}
                    </View>
                );
            })}
        </View>
    );
}

function OutboundShareCard({
    item,
    dark,
    onPress,
    onPressPhoto,
}: {
    item: OutboundSharedCollectionItem;
    dark: boolean;
    onPress: () => void;
    onPressPhoto: (photo: FotosSharedPreviewItem) => void;
}) {
    const hasGrid = item.previewItems.length > 0;
    return (
        <View
            style={[
                styles.collectionCardShell,
                {
                    backgroundColor: cardBackground(dark),
                    borderColor: palette.accent,
                    borderWidth: 2,
                },
            ]}
        >
            <Pressable
                accessibilityRole="button"
                accessibilityLabel={`${item.name}, ${item.subtitle}`}
                onPress={onPress}
                style={styles.collectionCardHeader}
            >
                {!hasGrid ? (
                    <View style={[styles.thumbBox, {backgroundColor: mutedCardBackground(dark)}]}>
                        {item.coverEntry || item.coverAssetId ? (
                            <FotosGalleryImage
                                item={{
                                    asset: item.coverAssetId ? {id: item.coverAssetId} : undefined,
                                    entry: item.coverEntry,
                                }}
                            />
                        ) : (
                            <Images size={22} color={mutedTextColor(dark)} />
                        )}
                    </View>
                ) : null}
                <View style={styles.cardBody}>
                    <Text numberOfLines={1} style={[styles.cardTitle, {color: textColor(dark)}]}>
                        {item.name}
                    </Text>
                    <Text numberOfLines={1} style={[styles.cardSubtitle, {color: palette.accentStrong}]}>
                        {item.subtitle}
                    </Text>
                </View>
                <View style={styles.cardTrailing}>
                    <View style={styles.checkBadge}>
                        <Check size={15} color="#ffffff" />
                    </View>
                    <ChevronRight size={18} color={mutedTextColor(dark)} />
                </View>
            </Pressable>
            <SharedThumbnailGrid
                items={item.previewItems}
                totalCount={item.photoCount}
                dark={dark}
                onPressPhoto={onPressPhoto}
                onPressMore={onPress}
            />
        </View>
    );
}

function InboundShareCard({
    item,
    dark,
    onPress,
    onPressPhoto,
}: {
    item: InboundSharedScopeItem;
    dark: boolean;
    onPress: () => void;
    onPressPhoto: (photo: FotosSharedPreviewItem) => void;
}) {
    const hasGrid = item.previewItems.length > 0;
    return (
        <View
            style={[
                styles.collectionCardShell,
                {
                    backgroundColor: cardBackground(dark),
                    borderColor: palette.accent,
                    borderWidth: 2,
                },
            ]}
        >
            <Pressable
                accessibilityRole="button"
                accessibilityLabel={`${item.title}, ${item.subtitle}`}
                onPress={onPress}
                style={styles.collectionCardHeader}
            >
                {!hasGrid ? (
                    <View style={[styles.thumbBox, {backgroundColor: mutedCardBackground(dark)}]}>
                        {item.coverEntry ? (
                            <FotosGalleryImage item={{entry: item.coverEntry}} />
                        ) : (
                            <Images size={22} color={mutedTextColor(dark)} />
                        )}
                    </View>
                ) : null}
                <View style={styles.cardBody}>
                    <Text numberOfLines={1} style={[styles.cardTitle, {color: textColor(dark)}]}>
                        {item.title}
                    </Text>
                    <Text numberOfLines={1} style={[styles.cardSubtitle, {color: palette.accentStrong}]}>
                        {item.subtitle}
                    </Text>
                </View>
                <View style={styles.cardTrailing}>
                    <View style={styles.checkBadge}>
                        <Check size={15} color="#ffffff" />
                    </View>
                    <ChevronRight size={18} color={mutedTextColor(dark)} />
                </View>
            </Pressable>
            <SharedThumbnailGrid
                items={item.previewItems}
                totalCount={item.photoCount}
                dark={dark}
                onPressPhoto={onPressPhoto}
                onPressMore={onPress}
            />
        </View>
    );
}

export function FotosSharedOverview({
    overview,
    loading,
    search,
    acceptSharingEnabled,
    onSelectShare,
    onOpenPhoto,
    onManagePeer,
    onOpenDevices,
    onOpenSettings,
}: FotosSharedOverviewProps) {
    const dark = useColorScheme() === 'dark';
    const hasSearch = search.trim().length > 0;
    const {outbound, inbound, peers} = overview;
    const peersWithoutShares = peers.filter(peer => peer.sharedCollectionCount === 0);

    const handleManageOutbound = () => {
        if (peers.length === 1) {
            onManagePeer(peers[0]);
        } else {
            onOpenDevices();
        }
    };

    const outboundSummary = outbound.length > 0
        ? `Sharing ${outbound.length} ${outbound.length === 1 ? 'collection' : 'collections'}. Tap a collection to view its photos.`
        : peers.length > 0
            ? 'Choose photo collections to share with your paired devices and peers.'
            : 'Pair a TV or device to share full photo collections directly from your library.';

    const inboundSummary = inbound.length > 0
        ? `${inbound.length} ${inbound.length === 1 ? 'collection' : 'collections'} shared with this device. Tap to browse.`
        : 'Photo collections shared with you by trusted peers and devices appear here.';

    if (loading && outbound.length === 0 && inbound.length === 0 && peers.length === 0) {
        return (
            <View style={styles.loadingBlock}>
                <ActivityIndicator color={palette.accent} />
                <Text style={{color: mutedTextColor(dark), fontSize: 14}}>
                    Loading shared collections…
                </Text>
            </View>
        );
    }

    return (
        <ScrollView
            contentContainerStyle={styles.content}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
        >
            {/* Shared by you */}
            <View style={styles.section}>
                <View
                    style={[
                        styles.bannerCard,
                        {
                            backgroundColor: cardBackground(dark),
                            borderColor: outbound.length > 0 ? palette.accent : borderColor(dark),
                        },
                    ]}
                >
                    <View style={[styles.bannerIcon, {backgroundColor: palette.accentSoft}]}>
                        <Share2 size={20} color={palette.accent} />
                    </View>
                    <View style={styles.bannerBody}>
                        <Text style={[styles.bannerTitle, {color: textColor(dark)}]}>
                            Shared by you
                        </Text>
                        <Text style={[styles.bannerSubtitle, {color: mutedTextColor(dark)}]}>
                            {outboundSummary}
                        </Text>
                    </View>
                    {peers.length > 0 ? (
                        <Pressable
                            accessibilityRole="button"
                            accessibilityLabel="Manage shared collections"
                            onPress={handleManageOutbound}
                            style={[styles.managePill, {backgroundColor: palette.accentSoft}]}
                        >
                            <Text style={[styles.managePillText, {color: palette.accentStrong}]}>
                                Manage
                            </Text>
                        </Pressable>
                    ) : null}
                </View>

                {outbound.length > 0 ? (
                    <View style={styles.cardList}>
                        {outbound.map(item => {
                            const selection: ActiveSharedSelection = {
                                kind: 'outbound',
                                id: item.id,
                                title: item.name,
                                subtitle: item.subtitle,
                                photoHashes: item.photoHashes,
                                primaryPeer: item.recipients[0],
                            };
                            return (
                                <OutboundShareCard
                                    key={item.id}
                                    item={item}
                                    dark={dark}
                                    onPress={() => onSelectShare(selection)}
                                    onPressPhoto={photo => onOpenPhoto(selection, photo)}
                                />
                            );
                        })}
                    </View>
                ) : hasSearch ? (
                    <View
                        style={[
                            styles.emptyCard,
                            {backgroundColor: cardBackground(dark), borderColor: borderColor(dark)},
                        ]}
                    >
                        <Text style={[styles.emptyText, {color: mutedTextColor(dark)}]}>
                            No shared collections match “{search.trim()}”.
                        </Text>
                    </View>
                ) : peersWithoutShares.length > 0 ? (
                    <View style={styles.cardList}>
                        {peersWithoutShares.map(peer => (
                            <Pressable
                                key={peer.id}
                                accessibilityRole="button"
                                onPress={() => onManagePeer(peer)}
                                style={[
                                    styles.collectionCard,
                                    {
                                        backgroundColor: cardBackground(dark),
                                        borderColor: borderColor(dark),
                                        borderWidth: 1,
                                    },
                                ]}
                            >
                                <View style={[styles.thumbBox, {backgroundColor: palette.accentSoft}]}>
                                    <Tv size={22} color={palette.accent} />
                                </View>
                                <View style={styles.cardBody}>
                                    <Text numberOfLines={1} style={[styles.cardTitle, {color: textColor(dark)}]}>
                                        {peer.name}
                                    </Text>
                                    <Text numberOfLines={1} style={[styles.cardSubtitle, {color: mutedTextColor(dark)}]}>
                                        Tap to choose collections to share
                                    </Text>
                                </View>
                                <ChevronRight size={18} color={mutedTextColor(dark)} />
                            </Pressable>
                        ))}
                    </View>
                ) : (
                    <Pressable
                        accessibilityRole="button"
                        onPress={onOpenDevices}
                        style={[
                            styles.emptyCard,
                            {backgroundColor: cardBackground(dark), borderColor: borderColor(dark)},
                        ]}
                    >
                        <Text style={[styles.emptyText, {color: mutedTextColor(dark)}]}>
                            No paired devices yet.
                        </Text>
                        <Text style={styles.linkText}>Open Devices</Text>
                    </Pressable>
                )}
            </View>

            {/* Shared with you */}
            <View style={styles.section}>
                <View
                    style={[
                        styles.bannerCard,
                        {
                            backgroundColor: cardBackground(dark),
                            borderColor: inbound.length > 0 ? palette.accent : borderColor(dark),
                        },
                    ]}
                >
                    <View style={[styles.bannerIcon, {backgroundColor: palette.accentSoft}]}>
                        <Users size={20} color={palette.accent} />
                    </View>
                    <View style={styles.bannerBody}>
                        <Text style={[styles.bannerTitle, {color: textColor(dark)}]}>
                            Shared with you
                        </Text>
                        <Text style={[styles.bannerSubtitle, {color: mutedTextColor(dark)}]}>
                            {inboundSummary}
                        </Text>
                    </View>
                </View>

                {inbound.length > 0 ? (
                    <View style={styles.cardList}>
                        {inbound.map(item => {
                            const selection: ActiveSharedSelection = {
                                kind: 'inbound',
                                id: item.id,
                                title: item.title,
                                subtitle: item.subtitle,
                                photoHashes: item.photoHashes,
                            };
                            return (
                                <InboundShareCard
                                    key={item.id}
                                    item={item}
                                    dark={dark}
                                    onPress={() => onSelectShare(selection)}
                                    onPressPhoto={photo => onOpenPhoto(selection, photo)}
                                />
                            );
                        })}
                    </View>
                ) : (
                    <View
                        style={[
                            styles.emptyCard,
                            {backgroundColor: cardBackground(dark), borderColor: borderColor(dark)},
                        ]}
                    >
                        <Text style={[styles.emptyText, {color: mutedTextColor(dark)}]}>
                            {hasSearch
                                ? `No received shares match “${search.trim()}”.`
                                : acceptSharingEnabled
                                    ? 'Nothing shared with you yet.'
                                    : 'Nothing shared with you yet. Trusted sharing is currently off in Settings.'}
                        </Text>
                        {!hasSearch && !acceptSharingEnabled ? (
                            <Pressable accessibilityRole="button" onPress={onOpenSettings}>
                                <Text style={styles.linkText}>Open Settings</Text>
                            </Pressable>
                        ) : null}
                    </View>
                )}
            </View>
        </ScrollView>
    );
}

const styles = StyleSheet.create({
    content: {
        padding: 16,
        gap: 20,
        paddingBottom: 28,
    },
    loadingBlock: {
        flex: 1,
        alignItems: 'center',
        justifyContent: 'center',
        paddingVertical: 32,
        gap: 10,
    },
    section: {
        gap: 10,
    },
    bannerCard: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
        borderRadius: 18,
        borderWidth: 1,
        padding: 14,
    },
    bannerIcon: {
        width: 42,
        height: 42,
        borderRadius: 12,
        alignItems: 'center',
        justifyContent: 'center',
    },
    bannerBody: {
        flex: 1,
        gap: 2,
    },
    bannerTitle: {
        fontSize: 15,
        fontWeight: '700',
    },
    bannerSubtitle: {
        fontSize: 13,
        lineHeight: 18,
    },
    managePill: {
        borderRadius: 999,
        paddingHorizontal: 12,
        paddingVertical: 6,
    },
    managePillText: {
        fontSize: 13,
        fontWeight: '700',
    },
    cardList: {
        gap: 10,
    },
    collectionCardShell: {
        borderRadius: 16,
        padding: 12,
        gap: 10,
    },
    collectionCardHeader: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
    },
    collectionCard: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
        borderRadius: 16,
        padding: 12,
    },
    thumbGrid: {
        gap: 4,
    },
    thumbGridRow: {
        flexDirection: 'row',
        gap: 4,
    },
    thumbTile: {
        flex: 1,
        aspectRatio: 1,
        borderRadius: 8,
        overflow: 'hidden',
        alignItems: 'center',
        justifyContent: 'center',
    },
    thumbSpacer: {
        flex: 1,
        aspectRatio: 1,
    },
    overflowScrim: {
        position: 'absolute',
        top: 0,
        right: 0,
        bottom: 0,
        left: 0,
        backgroundColor: 'rgba(0, 0, 0, 0.48)',
        alignItems: 'center',
        justifyContent: 'center',
    },
    overflowText: {
        color: '#ffffff',
        fontSize: 15,
        fontWeight: '700',
    },
    thumbBox: {
        width: 56,
        height: 56,
        borderRadius: 10,
        overflow: 'hidden',
        alignItems: 'center',
        justifyContent: 'center',
    },
    cardBody: {
        flex: 1,
        gap: 3,
    },
    cardTitle: {
        fontSize: 16,
        fontWeight: '700',
    },
    cardSubtitle: {
        fontSize: 13,
    },
    cardTrailing: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
    },
    checkBadge: {
        width: 26,
        height: 26,
        borderRadius: 13,
        backgroundColor: palette.accent,
        alignItems: 'center',
        justifyContent: 'center',
    },
    emptyCard: {
        borderRadius: 16,
        borderWidth: 1,
        paddingHorizontal: 14,
        paddingVertical: 14,
        gap: 6,
    },
    emptyText: {
        fontSize: 13,
        lineHeight: 18,
    },
    linkText: {
        color: palette.accent,
        fontSize: 13,
        fontWeight: '700',
    },
});
