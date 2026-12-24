import React, {memo, useEffect, useMemo} from 'react';
import {
    ActivityIndicator,
    Image,
    Pressable,
    ScrollView,
    StyleSheet,
    Text,
    View,
} from 'react-native';
import {Camera, Info, Mic, Radio, RefreshCw, Video, Wifi} from 'lucide-react-native';
import {
    canPreviewFeedInAvailable,
    type FotosLiveFeed,
} from '@refinio/fotos.core/live-streams';
import {
    borderColor,
    cardBackground,
    mutedCardBackground,
    mutedTextColor,
    palette,
    textColor,
} from '../../src/theme';

interface RtcViewProps {
    streamURL: string;
    objectFit?: 'contain' | 'cover';
    mirror?: boolean;
    style?: unknown;
}

let cachedRtcView: React.ComponentType<RtcViewProps> | null | undefined;
function getRtcView(): React.ComponentType<RtcViewProps> | null {
    if (cachedRtcView !== undefined) return cachedRtcView;
    try {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const mod = require('react-native-webrtc') as {RTCView?: React.ComponentType<RtcViewProps>};
        cachedRtcView = mod?.RTCView ?? null;
    } catch {
        cachedRtcView = null;
    }
    return cachedRtcView;
}

export interface FotosGalleryLiveSectionsProps {
    nowFeeds: readonly FotosLiveFeed[];
    availableFeeds: readonly FotosLiveFeed[];
    discovering: boolean;
    dark: boolean;
    onPressNowFeed: (feed: FotosLiveFeed) => void;
    onPressAvailableFeed: (feed: FotosLiveFeed) => void;
    onPressFeedInfo: (feed: FotosLiveFeed) => void;
    onRefreshAvailable: () => void;
    onVisibleFeedsChange?: (feedIds: string[]) => void;
}

function sourceBadgeLabel(feed: FotosLiveFeed): string {
    switch (feed.sourceKind) {
        case 'local-camera':
            return 'CAM';
        case 'local-microphone':
            return 'MIC';
        case 'lan-esp32-quicvc':
            return 'LAN';
        case 'peer-webrtc':
            return 'SHARED';
        case 'remote-relay':
            return 'RELAY';
    }
}

function SourceIcon({feed, size = 22, color}: {feed: FotosLiveFeed; size?: number; color: string}) {
    switch (feed.sourceKind) {
        case 'local-microphone':
            return <Mic size={size} color={color} />;
        case 'lan-esp32-quicvc':
            return <Wifi size={size} color={color} />;
        case 'peer-webrtc':
        case 'remote-relay':
            return <Radio size={size} color={color} />;
        case 'local-camera':
        default:
            return <Camera size={size} color={color} />;
    }
}

const NowFeedCard = memo(function NowFeedCard({
    feed,
    dark,
    onPress,
    onPressInfo,
}: {
    feed: FotosLiveFeed;
    dark: boolean;
    onPress: (feed: FotosLiveFeed) => void;
    onPressInfo: (feed: FotosLiveFeed) => void;
}) {
    const RtcView = useMemo(() => (feed.rtcStreamUrl ? getRtcView() : null), [feed.rtcStreamUrl]);
    const isLive = feed.phase === 'live';
    const isCachedEnded = feed.phase === 'cached-ended';
    const isConnecting = feed.phase === 'connecting' || feed.phase === 'reconnecting';
    const badgeColor = isLive ? '#ff5d5d' : isCachedEnded ? palette.accent : '#ffd76a';
    const statusText = isLive
        ? 'LIVE'
        : isCachedEnded
            ? 'CACHED'
            : isConnecting
                ? 'CONNECTING'
                : 'ERROR';

    return (
        <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${feed.title}, ${statusText}. Open live viewer`}
            onPress={() => onPress(feed)}
            style={[
                styles.card,
                styles.nowCard,
                {
                    backgroundColor: dark ? '#111a24' : '#131d28',
                    borderColor: isLive ? palette.accent : borderColor(dark),
                },
            ]}
        >
            <View style={styles.mediaSurface}>
                {feed.rtcStreamUrl && RtcView ? (
                    <RtcView
                        streamURL={feed.rtcStreamUrl}
                        objectFit="cover"
                        mirror={feed.feedId === 'local:cam:front'}
                        style={StyleSheet.absoluteFill}
                    />
                ) : feed.previewUri ? (
                    <Image source={{uri: feed.previewUri}} resizeMode="cover" style={StyleSheet.absoluteFill} />
                ) : (
                    <View style={styles.surfaceFallback}>
                        {isConnecting ? (
                            <ActivityIndicator size="small" color={palette.accent} />
                        ) : (
                            <SourceIcon feed={feed} size={26} color="#dbe5ec" />
                        )}
                    </View>
                )}

                <View style={styles.topOverlay}>
                    <View style={styles.statusPill}>
                        <View style={[styles.dot, {backgroundColor: badgeColor}]} />
                        <Text style={styles.statusText}>{statusText}</Text>
                    </View>
                    <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={`Stream info for ${feed.title}`}
                        hitSlop={8}
                        onPress={() => onPressInfo(feed)}
                        style={styles.infoIconBtn}
                    >
                        <Info size={14} color="#edf2f5" />
                    </Pressable>
                </View>

                <View style={styles.bottomOverlay}>
                    <Text numberOfLines={1} style={styles.cardTitleLight}>
                        {feed.title}
                    </Text>
                    <Text numberOfLines={1} style={styles.cardMetaLight}>
                        {[
                            sourceBadgeLabel(feed),
                            feed.resolutionLabel,
                            feed.fps ? `${feed.fps} fps` : undefined,
                            feed.cache && feed.cache.totalBytes > 0 ? 'Cached' : undefined,
                        ].filter(Boolean).join(' · ')}
                    </Text>
                </View>
            </View>
        </Pressable>
    );
});

const AvailableFeedCard = memo(function AvailableFeedCard({
    feed,
    dark,
    onPress,
}: {
    feed: FotosLiveFeed;
    dark: boolean;
    onPress: (feed: FotosLiveFeed) => void;
}) {
    const showPreview = Boolean(
        feed.previewUri
        && canPreviewFeedInAvailable(feed, {isVisible: true}),
    );
    const isOffer = feed.sourceKind === 'peer-webrtc';

    return (
        <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${feed.title}, available stream. Tap to view stream info and turn on`}
            onPress={() => onPress(feed)}
            style={[
                styles.card,
                {
                    backgroundColor: cardBackground(dark),
                    borderColor: isOffer ? palette.accent : borderColor(dark),
                },
            ]}
        >
            <View style={[styles.availableThumb, {backgroundColor: mutedCardBackground(dark)}]}>
                {showPreview && feed.previewUri ? (
                    <Image source={{uri: feed.previewUri}} resizeMode="cover" style={StyleSheet.absoluteFill} />
                ) : (
                    <SourceIcon feed={feed} size={22} color={isOffer ? palette.accent : mutedTextColor(dark)} />
                )}
                <View style={styles.kindTag}>
                    <Text style={styles.kindTagText}>
                        {isOffer ? 'OFFER' : sourceBadgeLabel(feed)}
                    </Text>
                </View>
            </View>
            <View style={styles.availableBody}>
                <Text numberOfLines={1} style={[styles.availableTitle, {color: textColor(dark)}]}>
                    {feed.title}
                </Text>
                <Text numberOfLines={1} style={[styles.availableSubtitle, {color: mutedTextColor(dark)}]}>
                    {feed.error || feed.subtitle || 'Tap for info'}
                </Text>
            </View>
        </Pressable>
    );
});

/**
 * Pinned `Now` and `Available` live-stream sections rendered above `Today` in
 * Gallery. Both sections collapse completely when empty and stay decoupled from
 * date-indexed photo rows and timeline scrubber offsets.
 */
export const FotosGalleryLiveSections = memo(function FotosGalleryLiveSections({
    nowFeeds,
    availableFeeds,
    discovering,
    dark,
    onPressNowFeed,
    onPressAvailableFeed,
    onPressFeedInfo,
    onRefreshAvailable,
    onVisibleFeedsChange,
}: FotosGalleryLiveSectionsProps) {
    const visibleKey = useMemo(
        () => [...nowFeeds.map(f => f.feedId), ...availableFeeds.map(f => f.feedId)].join('\0'),
        [nowFeeds, availableFeeds],
    );

    useEffect(() => {
        if (!onVisibleFeedsChange) return;
        const ids = visibleKey ? visibleKey.split('\0') : [];
        onVisibleFeedsChange(ids);
        return () => {
            onVisibleFeedsChange([]);
        };
    }, [visibleKey, onVisibleFeedsChange]);

    if (nowFeeds.length === 0 && availableFeeds.length === 0) {
        return null;
    }

    return (
        <View style={styles.container}>
            {nowFeeds.length > 0 ? (
                <View style={styles.section}>
                    <View style={styles.sectionHeader}>
                        <View style={styles.sectionTitleRow}>
                            <View style={[styles.sectionDot, {backgroundColor: '#ff5d5d'}]} />
                            <Text accessibilityRole="header" style={[styles.sectionTitle, {color: textColor(dark)}]}>
                                Now
                            </Text>
                            <Text style={[styles.sectionCount, {color: mutedTextColor(dark)}]}>
                                {nowFeeds.length}
                            </Text>
                        </View>
                    </View>
                    <ScrollView
                        horizontal
                        showsHorizontalScrollIndicator={false}
                        contentContainerStyle={styles.strip}
                    >
                        {nowFeeds.map(feed => (
                            <NowFeedCard
                                key={feed.feedId}
                                feed={feed}
                                dark={dark}
                                onPress={onPressNowFeed}
                                onPressInfo={onPressFeedInfo}
                            />
                        ))}
                    </ScrollView>
                </View>
            ) : null}

            {availableFeeds.length > 0 ? (
                <View style={styles.section}>
                    <View style={styles.sectionHeader}>
                        <View style={styles.sectionTitleRow}>
                            <Video size={15} color={mutedTextColor(dark)} />
                            <Text accessibilityRole="header" style={[styles.sectionTitle, {color: textColor(dark)}]}>
                                Available
                            </Text>
                            <Text style={[styles.sectionCount, {color: mutedTextColor(dark)}]}>
                                {availableFeeds.length}
                            </Text>
                        </View>
                        <Pressable
                            accessibilityRole="button"
                            accessibilityLabel="Refresh available streams"
                            onPress={onRefreshAvailable}
                            disabled={discovering}
                            style={styles.refreshBtn}
                        >
                            {discovering ? (
                                <ActivityIndicator size="small" color={palette.accent} />
                            ) : (
                                <>
                                    <RefreshCw size={13} color={palette.accent} />
                                    <Text style={styles.refreshLabel}>Scan</Text>
                                </>
                            )}
                        </Pressable>
                    </View>
                    <ScrollView
                        horizontal
                        showsHorizontalScrollIndicator={false}
                        contentContainerStyle={styles.strip}
                    >
                        {availableFeeds.map(feed => (
                            <AvailableFeedCard
                                key={feed.feedId}
                                feed={feed}
                                dark={dark}
                                onPress={onPressAvailableFeed}
                            />
                        ))}
                    </ScrollView>
                </View>
            ) : null}
        </View>
    );
});

const styles = StyleSheet.create({
    container: {
        paddingTop: 4,
        paddingBottom: 6,
        gap: 10,
    },
    section: {
        gap: 8,
    },
    sectionHeader: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        paddingHorizontal: 6,
    },
    sectionTitleRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
    },
    sectionDot: {
        width: 8,
        height: 8,
        borderRadius: 4,
    },
    sectionTitle: {
        fontSize: 17,
        fontWeight: '700',
    },
    sectionCount: {
        fontSize: 13,
        fontWeight: '600',
    },
    refreshBtn: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 5,
        paddingHorizontal: 8,
        paddingVertical: 4,
    },
    refreshLabel: {
        color: palette.accent,
        fontSize: 12,
        fontWeight: '700',
    },
    strip: {
        paddingHorizontal: 6,
        gap: 8,
    },
    card: {
        width: 156,
        borderRadius: 12,
        borderWidth: 1,
        overflow: 'hidden',
    },
    nowCard: {
        width: 178,
        height: 118,
    },
    mediaSurface: {
        flex: 1,
        justifyContent: 'space-between',
    },
    surfaceFallback: {
        position: 'absolute',
        top: 0,
        right: 0,
        bottom: 0,
        left: 0,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: '#121d28',
    },
    topOverlay: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        padding: 7,
    },
    statusPill: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 5,
        paddingHorizontal: 7,
        paddingVertical: 3,
        borderRadius: 999,
        backgroundColor: 'rgba(9,17,27,0.82)',
    },
    dot: {
        width: 6,
        height: 6,
        borderRadius: 3,
    },
    statusText: {
        color: '#f2f5f3',
        fontSize: 10,
        fontWeight: '800',
        letterSpacing: 0.4,
    },
    infoIconBtn: {
        width: 24,
        height: 24,
        borderRadius: 12,
        backgroundColor: 'rgba(9,17,27,0.75)',
        alignItems: 'center',
        justifyContent: 'center',
    },
    bottomOverlay: {
        paddingHorizontal: 8,
        paddingVertical: 6,
        backgroundColor: 'rgba(9,17,27,0.76)',
        gap: 1,
    },
    cardTitleLight: {
        color: '#f2f5f3',
        fontSize: 12.5,
        fontWeight: '700',
    },
    cardMetaLight: {
        color: '#b4c4cf',
        fontSize: 10.5,
        fontWeight: '600',
    },
    availableThumb: {
        height: 70,
        alignItems: 'center',
        justifyContent: 'center',
        overflow: 'hidden',
    },
    kindTag: {
        position: 'absolute',
        top: 6,
        left: 6,
        paddingHorizontal: 6,
        paddingVertical: 2,
        borderRadius: 6,
        backgroundColor: 'rgba(9,17,27,0.78)',
    },
    kindTagText: {
        color: '#f2f5f3',
        fontSize: 9.5,
        fontWeight: '800',
        letterSpacing: 0.4,
    },
    availableBody: {
        paddingHorizontal: 8,
        paddingVertical: 7,
        gap: 2,
    },
    availableTitle: {
        fontSize: 12.5,
        fontWeight: '700',
    },
    availableSubtitle: {
        fontSize: 11,
    },
});
