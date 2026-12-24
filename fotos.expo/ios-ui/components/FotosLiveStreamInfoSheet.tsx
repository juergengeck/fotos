import React, {useEffect, useState} from 'react';
import {
    ActivityIndicator,
    Image,
    Modal,
    Pressable,
    ScrollView,
    StyleSheet,
    Text,
    View,
    useColorScheme,
} from 'react-native';
import {Camera, Mic, Power, Radio, Trash2, Video, Wifi, X} from 'lucide-react-native';
import {
    clampLiveFeedConfig,
    type FotosLiveDeviceCapabilities,
    type FotosLiveFeed,
    type FotosLiveFeedConfig,
    type FotosLiveQualityPreset,
    type LiveCacheMode,
} from '@refinio/fotos.core/live-streams';
import type {
    FotosLiveRemoteWakePolicy,
    FotosLiveVisibilityMode,
} from '@refinio/fotos.core/live-stream-sync';
import {
    borderColor,
    cardBackground,
    mutedCardBackground,
    mutedTextColor,
    palette,
    screenBackground,
    textColor,
} from '../../src/theme';

export interface FotosLiveStreamInfoSheetProps {
    visible: boolean;
    feed: FotosLiveFeed | null;
    deviceCapabilities: FotosLiveDeviceCapabilities;
    castPeers?: readonly {id: string; name: string}[];
    busy?: boolean;
    error?: string;
    onClose: () => void;
    onActivate: (feedId: string, config: FotosLiveFeedConfig) => void;
    onUpdateConfig: (feedId: string, config: FotosLiveFeedConfig) => void;
    onDeactivate: (feedId: string) => void;
    onDiscardCache: (feedId: string) => void;
    onDismiss: (feedId: string) => void;
    onOpenViewer?: (feed: FotosLiveFeed) => void;
}

const QUALITY_OPTIONS: readonly {id: FotosLiveQualityPreset; label: string}[] = [
    {id: 'auto', label: 'Auto'},
    {id: 'hd', label: 'HD'},
    {id: 'vga', label: 'VGA'},
    {id: 'qvga', label: 'QVGA'},
];

const CACHE_OPTIONS: readonly {id: LiveCacheMode; label: string}[] = [
    {id: 'off', label: 'Off'},
    {id: 'ring', label: 'Ring (5m)'},
    {id: 'session', label: 'Session'},
];

const VISIBILITY_OPTIONS: readonly {id: FotosLiveVisibilityMode; label: string}[] = [
    {id: 'local-only', label: 'This device'},
    {id: 'iom', label: 'My devices (IoM)'},
    {id: 'selected', label: 'Selected people'},
];

const WAKE_POLICY_OPTIONS: readonly {id: FotosLiveRemoteWakePolicy; label: string}[] = [
    {id: 'live-only', label: 'When live'},
    {id: 'prompt', label: 'Ask me'},
    {id: 'auto', label: 'Always'},
];

function sourceKindLabel(feed: FotosLiveFeed): string {
    switch (feed.sourceKind) {
        case 'local-camera':
            return 'Local Camera';
        case 'local-microphone':
            return 'Local Microphone';
        case 'lan-esp32-quicvc':
            return 'Direct LAN Camera (QuicVC)';
        case 'peer-webrtc':
            return 'Shared Peer Stream (WebRTC)';
        case 'remote-relay':
            return 'Remote Stream';
    }
}

function mediaKindsLabel(feed: FotosLiveFeed): string {
    switch (feed.capabilities.mediaKinds) {
        case 'av':
            return 'Video + Audio';
        case 'audio':
            return 'Audio only';
        case 'video':
        default:
            return 'Video only';
    }
}

function formatMiB(bytes: number): string {
    if (bytes <= 0) return '0 MB';
    return `${Math.max(1, Math.round(bytes / (1024 * 1024)))} MB`;
}

/**
 * Info-first Stream Info & Config modal sheet.
 *
 * Opened whenever the user taps an `Available` tile (before activating capture
 * or accepting a remote stream) or taps the Info icon on an active `Now` feed.
 */
export function FotosLiveStreamInfoSheet({
    visible,
    feed,
    deviceCapabilities,
    castPeers = [],
    busy = false,
    error,
    onClose,
    onActivate,
    onUpdateConfig,
    onDeactivate,
    onDiscardCache,
    onDismiss,
    onOpenViewer,
}: FotosLiveStreamInfoSheetProps) {
    const dark = useColorScheme() === 'dark';
    const [draft, setDraft] = useState<FotosLiveFeedConfig | null>(null);

    useEffect(() => {
        if (feed) {
            setDraft(clampLiveFeedConfig(feed.config, feed.capabilities, deviceCapabilities));
        } else {
            setDraft(null);
        }
    }, [feed, deviceCapabilities]);

    if (!feed || !draft) {
        return null;
    }

    const isAvailable = feed.section === 'available';
    const isCachedEnded = feed.phase === 'cached-ended';
    const canChooseQuality = feed.capabilities.supportsQualityOverride;
    const canToggleAudio = feed.capabilities.mediaKinds === 'av';
    const canCache = deviceCapabilities.allowsLocalCache && deviceCapabilities.maxCacheBytes > 0;
    const canConfigureSupply = feed.sourceKind === 'local-camera'
        || feed.sourceKind === 'local-microphone'
        || feed.sourceKind === 'lan-esp32-quicvc';
    const visibilityMode: FotosLiveVisibilityMode = draft.visibility?.mode ?? 'iom';
    const selectedPeerIds = draft.visibility?.personIds ?? [];
    const wakePolicy: FotosLiveRemoteWakePolicy = draft.remoteWakePolicy ?? 'live-only';

    const updateDraft = (patch: Partial<FotosLiveFeedConfig>) => {
        setDraft(current => {
            if (!current) return current;
            return clampLiveFeedConfig({...current, ...patch}, feed.capabilities, deviceCapabilities);
        });
    };

    const Icon = feed.sourceKind === 'local-microphone'
        ? Mic
        : feed.sourceKind === 'lan-esp32-quicvc'
            ? Wifi
            : feed.sourceKind === 'peer-webrtc'
                ? Radio
                : Camera;

    return (
        <Modal
            visible={visible}
            transparent
            animationType="slide"
            onRequestClose={onClose}
        >
            <View style={styles.backdrop}>
                <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityLabel="Dismiss sheet" />
                <View style={[styles.sheet, {backgroundColor: screenBackground(dark), borderColor: borderColor(dark)}]}>
                    <View style={styles.header}>
                        <View style={styles.headerLeft}>
                            <View style={[styles.headerIcon, {backgroundColor: mutedCardBackground(dark)}]}>
                                <Icon size={18} color={palette.accent} />
                            </View>
                            <View style={{flex: 1}}>
                                <Text numberOfLines={1} style={[styles.title, {color: textColor(dark)}]}>
                                    {feed.title}
                                </Text>
                                <Text numberOfLines={1} style={[styles.subtitle, {color: mutedTextColor(dark)}]}>
                                    {sourceKindLabel(feed)}
                                </Text>
                            </View>
                        </View>
                        <Pressable
                            accessibilityRole="button"
                            accessibilityLabel="Close stream info"
                            onPress={onClose}
                            style={[styles.closeBtn, {backgroundColor: mutedCardBackground(dark)}]}
                        >
                            <X size={18} color={textColor(dark)} />
                        </Pressable>
                    </View>

                    <ScrollView contentContainerStyle={styles.body} showsVerticalScrollIndicator={false}>
                        {feed.previewUri ? (
                            <View style={styles.previewBox}>
                                <Image source={{uri: feed.previewUri}} resizeMode="cover" style={StyleSheet.absoluteFill} />
                                <View style={styles.previewBadge}>
                                    <Text style={styles.previewBadgeText}>Current state preview</Text>
                                </View>
                            </View>
                        ) : null}

                        <View style={[styles.infoCard, {backgroundColor: cardBackground(dark), borderColor: borderColor(dark)}]}>
                            <InfoRow
                                label="Status"
                                value={
                                    isAvailable
                                        ? 'Available · Current state only (no buffer)'
                                        : isCachedEnded
                                            ? 'Ended · Staging cache retained for ingestion'
                                            : feed.phase === 'live'
                                                ? 'Live in Now'
                                                : feed.phase
                                }
                                dark={dark}
                            />
                            <InfoRow label="Media" value={mediaKindsLabel(feed)} dark={dark} />
                            {feed.capabilities.sensor && feed.capabilities.sensor !== 'unknown' ? (
                                <InfoRow label="Sensor" value={feed.capabilities.sensor} dark={dark} />
                            ) : null}
                            {feed.resolutionLabel || (feed.capabilities.maxWidth && feed.capabilities.maxHeight) ? (
                                <InfoRow
                                    label="Resolution"
                                    value={
                                        feed.resolutionLabel
                                        ?? `Up to ${feed.capabilities.maxWidth}×${feed.capabilities.maxHeight}`
                                    }
                                    dark={dark}
                                />
                            ) : null}
                            {typeof feed.capabilities.rssiDbm === 'number' ? (
                                <InfoRow label="Signal" value={`${feed.capabilities.rssiDbm} dBm`} dark={dark} />
                            ) : null}
                            {feed.ownerPeerName ? (
                                <InfoRow label="Shared by" value={feed.ownerPeerName} dark={dark} />
                            ) : null}
                        </View>

                        {canChooseQuality ? (
                            <View style={styles.controlGroup}>
                                <Text style={[styles.controlTitle, {color: textColor(dark)}]}>Quality</Text>
                                <View style={styles.chipRow}>
                                    {QUALITY_OPTIONS.map(option => {
                                        const selected = draft.qualityPreset === option.id;
                                        return (
                                            <Pressable
                                                key={option.id}
                                                accessibilityRole="button"
                                                accessibilityState={{selected}}
                                                onPress={() => updateDraft({qualityPreset: option.id})}
                                                style={[
                                                    styles.chip,
                                                    {
                                                        backgroundColor: selected ? palette.accentSoft : cardBackground(dark),
                                                        borderColor: selected ? palette.accent : borderColor(dark),
                                                    },
                                                ]}
                                            >
                                                <Text
                                                    style={[
                                                        styles.chipText,
                                                        {color: selected ? palette.accentStrong : textColor(dark)},
                                                    ]}
                                                >
                                                    {option.label}
                                                </Text>
                                            </Pressable>
                                        );
                                    })}
                                </View>
                            </View>
                        ) : null}

                        {canToggleAudio ? (
                            <View style={styles.controlGroup}>
                                <Text style={[styles.controlTitle, {color: textColor(dark)}]}>Audio</Text>
                                <View style={styles.chipRow}>
                                    {([true, false] as const).map(enabled => {
                                        const selected = draft.audioEnabled === enabled;
                                        return (
                                            <Pressable
                                                key={String(enabled)}
                                                accessibilityRole="button"
                                                accessibilityState={{selected}}
                                                onPress={() => updateDraft({audioEnabled: enabled})}
                                                style={[
                                                    styles.chip,
                                                    {
                                                        backgroundColor: selected ? palette.accentSoft : cardBackground(dark),
                                                        borderColor: selected ? palette.accent : borderColor(dark),
                                                    },
                                                ]}
                                            >
                                                <Text
                                                    style={[
                                                        styles.chipText,
                                                        {color: selected ? palette.accentStrong : textColor(dark)},
                                                    ]}
                                                >
                                                    {enabled ? 'Audio On' : 'Video Only'}
                                                </Text>
                                            </Pressable>
                                        );
                                    })}
                                </View>
                            </View>
                        ) : null}

                        <View style={styles.controlGroup}>
                            <Text style={[styles.controlTitle, {color: textColor(dark)}]}>
                                Active Feed Cache (for later ingest)
                            </Text>
                            {canCache ? (
                                <>
                                    <View style={styles.chipRow}>
                                        {CACHE_OPTIONS.map(option => {
                                            const selected = draft.cacheMode === option.id;
                                            return (
                                                <Pressable
                                                    key={option.id}
                                                    accessibilityRole="button"
                                                    accessibilityState={{selected}}
                                                    onPress={() =>
                                                        updateDraft({
                                                            cacheMode: option.id,
                                                            cacheMaxDurationMs: option.id === 'ring' ? 5 * 60 * 1000 : undefined,
                                                        })
                                                    }
                                                    style={[
                                                        styles.chip,
                                                        {
                                                            backgroundColor: selected ? palette.accentSoft : cardBackground(dark),
                                                            borderColor: selected ? palette.accent : borderColor(dark),
                                                        },
                                                    ]}
                                                >
                                                    <Text
                                                        style={[
                                                            styles.chipText,
                                                            {color: selected ? palette.accentStrong : textColor(dark)},
                                                        ]}
                                                    >
                                                        {option.label}
                                                    </Text>
                                                </Pressable>
                                            );
                                        })}
                                    </View>
                                    <Text style={[styles.hint, {color: mutedTextColor(dark)}]}>
                                        Bounded local staging cache (up to {formatMiB(deviceCapabilities.maxCacheBytes)}). Stays off CHUM until you ingest stills, clips, or the whole session.
                                    </Text>
                                </>
                            ) : (
                                <Text style={[styles.hint, {color: mutedTextColor(dark)}]}>
                                    Local caching is disabled by this device's current storage/capability budget.
                                </Text>
                            )}
                        </View>

                        {canConfigureSupply ? (
                            <View style={styles.controlGroup}>
                                <Text style={[styles.controlTitle, {color: textColor(dark)}]}>
                                    Share Supply With
                                </Text>
                                <View style={styles.chipRow}>
                                    {VISIBILITY_OPTIONS.map(option => {
                                        const selected = visibilityMode === option.id;
                                        return (
                                            <Pressable
                                                key={option.id}
                                                accessibilityRole="button"
                                                accessibilityState={{selected}}
                                                onPress={() =>
                                                    updateDraft({
                                                        shareToPeerPersonId: undefined,
                                                        visibility: {
                                                            mode: option.id,
                                                            ...(option.id === 'selected' && selectedPeerIds.length > 0
                                                                ? {personIds: selectedPeerIds}
                                                                : {}),
                                                        },
                                                    })
                                                }
                                                style={[
                                                    styles.chip,
                                                    {
                                                        backgroundColor: selected ? palette.accentSoft : cardBackground(dark),
                                                        borderColor: selected ? palette.accent : borderColor(dark),
                                                    },
                                                ]}
                                            >
                                                <Text
                                                    style={[
                                                        styles.chipText,
                                                        {color: selected ? palette.accentStrong : textColor(dark)},
                                                    ]}
                                                >
                                                    {option.label}
                                                </Text>
                                            </Pressable>
                                        );
                                    })}
                                </View>
                                {visibilityMode === 'selected' ? (
                                    castPeers.length > 0 ? (
                                        <View style={styles.chipRow}>
                                            {castPeers.map(peer => {
                                                const selected = selectedPeerIds.includes(peer.id);
                                                return (
                                                    <Pressable
                                                        key={peer.id}
                                                        accessibilityRole="button"
                                                        accessibilityState={{selected}}
                                                        onPress={() => {
                                                            const nextIds = selected
                                                                ? selectedPeerIds.filter(id => id !== peer.id)
                                                                : [...selectedPeerIds, peer.id];
                                                            updateDraft({
                                                                shareToPeerPersonId: undefined,
                                                                visibility: {
                                                                    mode: 'selected',
                                                                    ...(nextIds.length > 0 ? {personIds: nextIds} : {}),
                                                                },
                                                            });
                                                        }}
                                                        style={[
                                                            styles.chip,
                                                            {
                                                                backgroundColor: selected ? palette.accentSoft : cardBackground(dark),
                                                                borderColor: selected ? palette.accent : borderColor(dark),
                                                            },
                                                        ]}
                                                    >
                                                        <Text
                                                            style={[
                                                                styles.chipText,
                                                                {color: selected ? palette.accentStrong : textColor(dark)},
                                                            ]}
                                                        >
                                                            {peer.name}
                                                        </Text>
                                                    </Pressable>
                                                );
                                            })}
                                        </View>
                                    ) : (
                                        <Text style={[styles.hint, {color: mutedTextColor(dark)}]}>
                                            Pair a device or trusted contact first to share selectively.
                                        </Text>
                                    )
                                ) : null}
                                {visibilityMode !== 'local-only' ? (
                                    <>
                                        <Text style={[styles.controlTitle, {color: textColor(dark), marginTop: 4}]}>
                                            Remote Wake
                                        </Text>
                                        <View style={styles.chipRow}>
                                            {WAKE_POLICY_OPTIONS.map(option => {
                                                const selected = wakePolicy === option.id;
                                                return (
                                                    <Pressable
                                                        key={option.id}
                                                        accessibilityRole="button"
                                                        accessibilityState={{selected}}
                                                        onPress={() => updateDraft({remoteWakePolicy: option.id})}
                                                        style={[
                                                            styles.chip,
                                                            {
                                                                backgroundColor: selected ? palette.accentSoft : cardBackground(dark),
                                                                borderColor: selected ? palette.accent : borderColor(dark),
                                                            },
                                                        ]}
                                                    >
                                                        <Text
                                                            style={[
                                                                styles.chipText,
                                                                {color: selected ? palette.accentStrong : textColor(dark)},
                                                            ]}
                                                        >
                                                            {option.label}
                                                        </Text>
                                                    </Pressable>
                                                );
                                            })}
                                        </View>
                                    </>
                                ) : null}
                                <Text style={[styles.hint, {color: mutedTextColor(dark)}]}>
                                    {visibilityMode === 'local-only'
                                        ? 'Only visible on this device.'
                                        : visibilityMode === 'iom'
                                            ? 'Your paired IoM devices see this feed in Available and can watch it when allowed.'
                                            : 'Only the selected peers see this feed in Available.'}
                                </Text>
                            </View>
                        ) : null}

                        {error || feed.error ? (
                            <Text style={styles.errorText}>{error || feed.error}</Text>
                        ) : null}
                    </ScrollView>

                    <View style={[styles.footer, {borderTopColor: borderColor(dark)}]}>
                        {isAvailable ? (
                            <>
                                <Pressable
                                    accessibilityRole="button"
                                    accessibilityLabel={`Dismiss ${feed.title}`}
                                    onPress={() => onDismiss(feed.feedId)}
                                    disabled={busy}
                                    style={[styles.secondaryBtn, {borderColor: borderColor(dark)}]}
                                >
                                    <Text style={[styles.secondaryLabel, {color: mutedTextColor(dark)}]}>Dismiss</Text>
                                </Pressable>
                                <Pressable
                                    accessibilityRole="button"
                                    accessibilityLabel={feed.sourceKind === 'peer-webrtc' ? `Accept ${feed.title}` : `Turn on ${feed.title}`}
                                    onPress={() => onActivate(feed.feedId, draft)}
                                    disabled={busy}
                                    style={[styles.primaryBtn, {backgroundColor: palette.accent}]}
                                >
                                    {busy ? (
                                        <ActivityIndicator size="small" color="#ffffff" />
                                    ) : (
                                        <>
                                            <Power size={16} color="#ffffff" />
                                            <Text style={styles.primaryLabel}>
                                                {feed.sourceKind === 'peer-webrtc' ? 'Accept Stream' : 'Turn On'}
                                            </Text>
                                        </>
                                    )}
                                </Pressable>
                            </>
                        ) : (
                            <>
                                {isCachedEnded ? (
                                    <Pressable
                                        accessibilityRole="button"
                                        accessibilityLabel="Discard cached stream"
                                        onPress={() => onDiscardCache(feed.feedId)}
                                        style={[styles.secondaryBtn, {borderColor: palette.danger}]}
                                    >
                                        <Trash2 size={15} color={palette.danger} />
                                        <Text style={[styles.secondaryLabel, {color: palette.danger}]}>Discard Cache</Text>
                                    </Pressable>
                                ) : (
                                    <Pressable
                                        accessibilityRole="button"
                                        accessibilityLabel={`Turn off ${feed.title}`}
                                        onPress={() => onDeactivate(feed.feedId)}
                                        style={[styles.secondaryBtn, {borderColor: palette.danger}]}
                                    >
                                        <Text style={[styles.secondaryLabel, {color: palette.danger}]}>Turn Off</Text>
                                    </Pressable>
                                )}
                                <Pressable
                                    accessibilityRole="button"
                                    accessibilityLabel="Save stream settings"
                                    onPress={() => {
                                        onUpdateConfig(feed.feedId, draft);
                                        if (onOpenViewer && !isCachedEnded) {
                                            onOpenViewer(feed);
                                        } else {
                                            onClose();
                                        }
                                    }}
                                    style={[styles.primaryBtn, {backgroundColor: palette.accent}]}
                                >
                                    <Video size={16} color="#ffffff" />
                                    <Text style={styles.primaryLabel}>
                                        {isCachedEnded ? 'Done' : 'Apply & View'}
                                    </Text>
                                </Pressable>
                            </>
                        )}
                    </View>
                </View>
            </View>
        </Modal>
    );
}

function InfoRow({label, value, dark}: {label: string; value: string; dark: boolean}) {
    return (
        <View style={styles.infoRow}>
            <Text style={[styles.infoLabel, {color: mutedTextColor(dark)}]}>{label}</Text>
            <Text style={[styles.infoValue, {color: textColor(dark)}]} numberOfLines={2}>
                {value}
            </Text>
        </View>
    );
}

const styles = StyleSheet.create({
    backdrop: {
        flex: 1,
        backgroundColor: 'rgba(5, 10, 16, 0.62)',
        justifyContent: 'flex-end',
    },
    sheet: {
        maxHeight: '84%',
        borderTopLeftRadius: 22,
        borderTopRightRadius: 22,
        borderTopWidth: 1,
        paddingTop: 14,
    },
    header: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        paddingHorizontal: 18,
        paddingBottom: 12,
        gap: 10,
    },
    headerLeft: {
        flex: 1,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
    },
    headerIcon: {
        width: 38,
        height: 38,
        borderRadius: 12,
        alignItems: 'center',
        justifyContent: 'center',
    },
    title: {
        fontSize: 17,
        fontWeight: '700',
    },
    subtitle: {
        fontSize: 12.5,
        marginTop: 1,
    },
    closeBtn: {
        width: 32,
        height: 32,
        borderRadius: 16,
        alignItems: 'center',
        justifyContent: 'center',
    },
    body: {
        paddingHorizontal: 18,
        paddingBottom: 18,
        gap: 14,
    },
    previewBox: {
        height: 150,
        borderRadius: 14,
        overflow: 'hidden',
        backgroundColor: '#0c151f',
        justifyContent: 'flex-end',
    },
    previewBadge: {
        alignSelf: 'flex-start',
        margin: 8,
        paddingHorizontal: 9,
        paddingVertical: 4,
        borderRadius: 999,
        backgroundColor: 'rgba(9,17,27,0.8)',
    },
    previewBadgeText: {
        color: '#f2f5f3',
        fontSize: 11,
        fontWeight: '700',
    },
    infoCard: {
        borderRadius: 14,
        borderWidth: 1,
        paddingHorizontal: 14,
        paddingVertical: 10,
        gap: 8,
    },
    infoRow: {
        flexDirection: 'row',
        justifyContent: 'space-between',
        alignItems: 'center',
        gap: 12,
    },
    infoLabel: {
        fontSize: 12.5,
        fontWeight: '600',
    },
    infoValue: {
        fontSize: 13,
        fontWeight: '600',
        flexShrink: 1,
        textAlign: 'right',
    },
    controlGroup: {
        gap: 8,
    },
    controlTitle: {
        fontSize: 13.5,
        fontWeight: '700',
    },
    chipRow: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        gap: 8,
    },
    chip: {
        paddingHorizontal: 12,
        paddingVertical: 7,
        borderRadius: 999,
        borderWidth: 1,
    },
    chipText: {
        fontSize: 13,
        fontWeight: '700',
    },
    hint: {
        fontSize: 12,
        lineHeight: 17,
    },
    errorText: {
        color: palette.danger,
        fontSize: 13,
        fontWeight: '600',
    },
    footer: {
        flexDirection: 'row',
        gap: 10,
        paddingHorizontal: 18,
        paddingTop: 12,
        paddingBottom: 28,
        borderTopWidth: 1,
    },
    secondaryBtn: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 6,
        paddingHorizontal: 16,
        paddingVertical: 12,
        borderRadius: 14,
        borderWidth: 1,
    },
    secondaryLabel: {
        fontSize: 14,
        fontWeight: '700',
    },
    primaryBtn: {
        flex: 1,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 8,
        paddingHorizontal: 18,
        paddingVertical: 12,
        borderRadius: 14,
    },
    primaryLabel: {
        color: '#ffffff',
        fontSize: 15,
        fontWeight: '700',
    },
});
