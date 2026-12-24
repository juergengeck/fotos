import React, {useEffect, useMemo, useState} from 'react';
import {
    ActivityIndicator,
    Modal,
    Platform,
    Pressable,
    StyleSheet,
    Text,
    View,
} from 'react-native';
import {requireNativeView} from 'expo';
import {
    Camera,
    ChevronDown,
    Film,
    Info,
    Maximize2,
    Mic,
    MicOff,
    Minimize2,
    Power,
    RefreshCw,
    Scissors,
    SlidersHorizontal,
    Trash2,
} from 'lucide-react-native';
import type {
    FotosLiveFeed,
    FotosLiveQualityPreset,
    LiveIngestSelection,
} from '@refinio/fotos.core/live-streams';
import {palette} from '../../src/theme';

interface NativeEsp32CameraViewProps {
    objectFit?: 'contain' | 'cover';
    style?: unknown;
}

interface RtcViewProps {
    streamURL: string;
    objectFit?: 'contain' | 'cover';
    mirror?: boolean;
    style?: unknown;
}

type ExpoGlobalWithViewConfig = {
    expo?: {
        getViewConfig?: (moduleName: string, viewName?: string) => unknown;
    };
};

let cachedNativeEsp32View: React.ComponentType<NativeEsp32CameraViewProps> | null | undefined;
let cachedRtcView: React.ComponentType<RtcViewProps> | null | undefined;

function getNativeEsp32View(): React.ComponentType<NativeEsp32CameraViewProps> | null {
    if (cachedNativeEsp32View !== undefined) return cachedNativeEsp32View;
    if (Platform.OS !== 'ios') {
        cachedNativeEsp32View = null;
        return null;
    }
    try {
        const available = Boolean((globalThis as ExpoGlobalWithViewConfig).expo?.getViewConfig?.('FotosEsp32Camera'));
        cachedNativeEsp32View = available
            ? requireNativeView<NativeEsp32CameraViewProps>('FotosEsp32Camera')
            : null;
    } catch {
        cachedNativeEsp32View = null;
    }
    return cachedNativeEsp32View;
}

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

const QUALITY_CYCLE: readonly FotosLiveQualityPreset[] = ['auto', 'hd', 'vga', 'qvga'];

export interface FotosLiveStreamViewerProps {
    visible: boolean;
    feed: FotosLiveFeed | null;
    muted?: boolean;
    /** Close fullscreen viewer while keeping the feed active in Gallery `Now`. */
    onMinimize: () => void;
    /** Stop/turn off the feed (returns to `Available`, or `Cached · Ended` if cached). */
    onDeactivate: (feedId: string) => void;
    onDiscardCache?: (feedId: string) => void;
    onOpenInfo: (feed: FotosLiveFeed) => void;
    onToggleMute?: (feedId: string) => void;
    onSwitchCamera?: (feedId: string) => void;
    onSelectQuality?: (feedId: string, preset: FotosLiveQualityPreset) => void;
    onIngestSelection?: (feedId: string, selection: LiveIngestSelection) => Promise<void> | void;
}

/**
 * Unified fullscreen viewer for active Gallery `Now` streams (local camera,
 * local microphone, direct LAN ESP32 QuicVC camera, and peer WebRTC streams).
 *
 * Minimizing returns to Gallery while leaving the feed active in `Now` so many
 * live feeds can stay active simultaneously; `Turn Off` stops the feed.
 */
export function FotosLiveStreamViewer({
    visible,
    feed,
    muted = false,
    onMinimize,
    onDeactivate,
    onDiscardCache,
    onOpenInfo,
    onToggleMute,
    onSwitchCamera,
    onSelectQuality,
    onIngestSelection,
}: FotosLiveStreamViewerProps) {
    const [objectFit, setObjectFit] = useState<'contain' | 'cover'>('contain');
    const [scrubMs, setScrubMs] = useState<number | null>(null);
    const [clipInMs, setClipInMs] = useState<number | null>(null);
    const [ingestingLabel, setIngestingLabel] = useState<string | null>(null);
    const [ingestMessage, setIngestMessage] = useState<string | null>(null);
    const NativeEsp32View = useMemo(
        () => (visible && feed?.nativeSurfaceId === 'FotosEsp32Camera' ? getNativeEsp32View() : null),
        [visible, feed?.nativeSurfaceId],
    );
    const RtcView = useMemo(
        () => (visible && feed?.rtcStreamUrl ? getRtcView() : null),
        [visible, feed?.rtcStreamUrl],
    );

    useEffect(() => {
        setScrubMs(null);
        setClipInMs(null);
        setIngestMessage(null);
    }, [feed?.feedId]);

    if (!feed) {
        return null;
    }

    const isAudioOnly = feed.capabilities.mediaKinds === 'audio';
    const isCachedEnded = feed.phase === 'cached-ended';
    const isLive = feed.phase === 'live';
    const cache = feed.cache;
    const hasCache = Boolean(
        cache
        && cache.totalBytes > 0
        && cache.cacheStartMs !== undefined
        && cache.cacheEndMs !== undefined,
    );
    const cacheStart = cache?.cacheStartMs ?? 0;
    const cacheEnd = cache?.cacheEndMs ?? 0;
    const cacheSpanMs = Math.max(0, cacheEnd - cacheStart);
    const activeScrubMs = scrubMs !== null
        ? Math.max(cacheStart, Math.min(cacheEnd, scrubMs))
        : cacheEnd;

    const runIngest = async (label: string, selection: LiveIngestSelection) => {
        if (!onIngestSelection || ingestingLabel) return;
        setIngestingLabel(label);
        setIngestMessage(null);
        try {
            await onIngestSelection(feed.feedId, selection);
            setIngestMessage(`${label} saved to Gallery`);
            setClipInMs(null);
        } catch (err) {
            setIngestMessage(err instanceof Error ? err.message : `Could not save ${label.toLowerCase()}`);
        } finally {
            setIngestingLabel(null);
        }
    };

    const formatDurationSec = (ms: number) => {
        const secs = Math.max(0, Math.round(ms / 1000));
        const mins = Math.floor(secs / 60);
        const rem = secs % 60;
        return `${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
    };

    const handleCycleQuality = () => {
        if (!onSelectQuality) return;
        const currentIndex = QUALITY_CYCLE.indexOf(feed.config.qualityPreset);
        const nextPreset = QUALITY_CYCLE[(currentIndex + 1) % QUALITY_CYCLE.length];
        onSelectQuality(feed.feedId, nextPreset);
    };

    const telemetry = [
        feed.capabilities.sensor && feed.capabilities.sensor !== 'unknown' ? feed.capabilities.sensor : undefined,
        feed.resolutionLabel,
        feed.fps ? `${feed.fps} fps` : undefined,
        feed.config.cacheMode !== 'off' ? `Cache: ${feed.config.cacheMode}` : undefined,
    ].filter(Boolean).join(' · ');

    return (
        <Modal
            visible={visible}
            animationType="slide"
            presentationStyle="fullScreen"
            supportedOrientations={['portrait', 'landscape', 'landscape-left', 'landscape-right']}
            onRequestClose={onMinimize}
        >
            <View style={styles.root}>
                {feed.rtcStreamUrl && RtcView && !isAudioOnly ? (
                    <RtcView
                        streamURL={feed.rtcStreamUrl}
                        objectFit={objectFit}
                        mirror={feed.feedId === 'local:cam:front'}
                        style={StyleSheet.absoluteFill}
                    />
                ) : null}

                {NativeEsp32View && feed.phase !== 'error' && !isCachedEnded ? (
                    <NativeEsp32View objectFit={objectFit} style={StyleSheet.absoluteFill} />
                ) : null}

                {isAudioOnly || isCachedEnded || feed.phase === 'error' || (!feed.rtcStreamUrl && (!NativeEsp32View || feed.phase !== 'live')) ? (
                    <View style={[StyleSheet.absoluteFill, styles.placeholder]}>
                        {isAudioOnly ? (
                            <>
                                <View style={[styles.audioRing, muted && styles.audioRingMuted]}>
                                    {muted ? <MicOff size={38} color="#f5a38a" /> : <Mic size={38} color={palette.accent} />}
                                </View>
                                <Text style={styles.placeholderTitle}>{feed.title}</Text>
                                <Text style={styles.placeholderHint}>
                                    {muted ? 'Microphone muted' : 'Live local audio capture active in Now'}
                                </Text>
                            </>
                        ) : isCachedEnded ? (
                            <>
                                <Text style={styles.placeholderTitle}>Cached stream ended</Text>
                                <Text style={styles.placeholderHint}>
                                    Un-ingested cache is retained in Now until you save or discard it.
                                </Text>
                            </>
                        ) : feed.phase === 'error' ? (
                            <>
                                <Text style={styles.placeholderTitle}>Stream unavailable</Text>
                                <Text style={styles.placeholderHint}>{feed.error || 'Connection lost'}</Text>
                            </>
                        ) : (
                            <>
                                <ActivityIndicator size="large" color={palette.accent} />
                                <Text style={styles.placeholderTitle}>Connecting to {feed.title}…</Text>
                                <Text style={styles.placeholderHint}>{feed.subtitle || 'Starting live media stream…'}</Text>
                            </>
                        )}
                    </View>
                ) : null}

                <View style={styles.topBar}>
                    <Pressable
                        accessibilityRole="button"
                        accessibilityLabel="Return to Gallery and keep feed live"
                        onPress={onMinimize}
                        style={styles.topIconBtn}
                    >
                        <ChevronDown size={20} color="#f2f5f3" />
                    </Pressable>

                    <View style={styles.topCenter}>
                        <View style={[styles.statusPill, isLive && styles.statusPillLive]}>
                            <View
                                style={[
                                    styles.dot,
                                    {
                                        backgroundColor: isLive
                                            ? '#ff5d5d'
                                            : isCachedEnded
                                                ? palette.accent
                                                : '#ffd76a',
                                    },
                                ]}
                            />
                            <Text numberOfLines={1} style={styles.statusText}>
                                {isLive ? `LIVE · ${feed.title}` : feed.title}
                            </Text>
                        </View>
                        {telemetry ? (
                            <View style={styles.telemetryPill}>
                                <Text numberOfLines={1} style={styles.telemetryText}>
                                    {telemetry}
                                </Text>
                            </View>
                        ) : null}
                    </View>

                    <Pressable
                        accessibilityRole="button"
                        accessibilityLabel="Stream info and settings"
                        onPress={() => onOpenInfo(feed)}
                        style={styles.topIconBtn}
                    >
                        <Info size={18} color="#f2f5f3" />
                    </Pressable>
                </View>

                {hasCache && onIngestSelection ? (
                    <View style={styles.cacheBar}>
                        <View style={styles.cacheHeader}>
                            <Text style={styles.cacheTitle}>
                                Cached {formatDurationSec(cacheSpanMs)} · {Math.max(1, Math.round((cache?.totalBytes ?? 0) / 1024))} KB
                            </Text>
                            <View style={styles.scrubBtns}>
                                <Pressable
                                    accessibilityRole="button"
                                    accessibilityLabel="Rewind 10 seconds"
                                    onPress={() => setScrubMs(Math.max(cacheStart, activeScrubMs - 10_000))}
                                    style={styles.scrubPill}
                                >
                                    <Text style={styles.scrubPillText}>-10s</Text>
                                </Pressable>
                                <Pressable
                                    accessibilityRole="button"
                                    accessibilityLabel="Mark clip start"
                                    onPress={() => setClipInMs(activeScrubMs)}
                                    style={[styles.scrubPill, clipInMs !== null && styles.scrubPillActive]}
                                >
                                    <Text style={styles.scrubPillText}>
                                        {clipInMs !== null ? `In -${formatDurationSec(cacheEnd - clipInMs)}` : 'Mark In'}
                                    </Text>
                                </Pressable>
                                {scrubMs !== null ? (
                                    <Pressable
                                        accessibilityRole="button"
                                        accessibilityLabel="Jump to live edge"
                                        onPress={() => setScrubMs(null)}
                                        style={styles.scrubPill}
                                    >
                                        <Text style={styles.scrubPillText}>Live</Text>
                                    </Pressable>
                                ) : null}
                            </View>
                        </View>

                        <View style={styles.ingestRow}>
                            <Pressable
                                accessibilityRole="button"
                                accessibilityLabel="Save still frame to Gallery"
                                disabled={Boolean(ingestingLabel)}
                                onPress={() => void runIngest('Still', {kind: 'still', timestampMs: activeScrubMs})}
                                style={styles.ingestBtn}
                            >
                                <Camera size={14} color="#f2f5f3" />
                                <Text style={styles.ingestBtnText}>
                                    {ingestingLabel === 'Still' ? 'Saving…' : 'Grab Still'}
                                </Text>
                            </Pressable>
                            <Pressable
                                accessibilityRole="button"
                                accessibilityLabel="Save clip to Gallery"
                                disabled={Boolean(ingestingLabel) || cacheSpanMs < 500}
                                onPress={() => {
                                    const start = clipInMs ?? Math.max(cacheStart, activeScrubMs - 15_000);
                                    const end = Math.max(start + 1000, activeScrubMs);
                                    void runIngest('Clip', {kind: 'clip', startMs: start, endMs: Math.min(cacheEnd, end)});
                                }}
                                style={styles.ingestBtn}
                            >
                                <Scissors size={14} color="#f2f5f3" />
                                <Text style={styles.ingestBtnText}>
                                    {ingestingLabel === 'Clip' ? 'Saving…' : clipInMs !== null ? 'Save Trim' : 'Save 15s'}
                                </Text>
                            </Pressable>
                            <Pressable
                                accessibilityRole="button"
                                accessibilityLabel="Save whole cached stream to Gallery"
                                disabled={Boolean(ingestingLabel)}
                                onPress={() => void runIngest('Recording', {kind: 'whole'})}
                                style={[styles.ingestBtn, styles.ingestBtnPrimary]}
                            >
                                <Film size={14} color="#ffffff" />
                                <Text style={styles.ingestBtnText}>
                                    {ingestingLabel === 'Recording' ? 'Saving…' : 'Save Whole'}
                                </Text>
                            </Pressable>
                        </View>
                        {ingestMessage ? (
                            <Text style={styles.ingestMessage}>{ingestMessage}</Text>
                        ) : null}
                    </View>
                ) : null}

                <View style={styles.controlsBar}>
                    {feed.capabilities.supportsCameraFlip && onSwitchCamera && !isCachedEnded ? (
                        <Pressable
                            accessibilityRole="button"
                            accessibilityLabel="Switch camera"
                            onPress={() => onSwitchCamera(feed.feedId)}
                            style={styles.controlBtn}
                        >
                            <RefreshCw size={20} color="#f2f5f3" />
                            <Text style={styles.controlLabel}>Flip</Text>
                        </Pressable>
                    ) : null}

                    {feed.capabilities.supportsAudioMute && feed.config.audioEnabled && onToggleMute && !isCachedEnded ? (
                        <Pressable
                            accessibilityRole="button"
                            accessibilityLabel={muted ? 'Unmute microphone' : 'Mute microphone'}
                            onPress={() => onToggleMute(feed.feedId)}
                            style={[styles.controlBtn, muted && styles.controlBtnActive]}
                        >
                            {muted ? <MicOff size={20} color={palette.accentStrong} /> : <Mic size={20} color="#f2f5f3" />}
                            <Text style={[styles.controlLabel, muted && styles.controlLabelDark]}>
                                {muted ? 'Muted' : 'Mute'}
                            </Text>
                        </Pressable>
                    ) : null}

                    {feed.capabilities.supportsQualityOverride && onSelectQuality && !isCachedEnded ? (
                        <Pressable
                            accessibilityRole="button"
                            accessibilityLabel="Cycle stream quality"
                            onPress={handleCycleQuality}
                            style={styles.controlBtn}
                        >
                            <SlidersHorizontal size={20} color="#f2f5f3" />
                            <Text style={styles.controlLabel}>{feed.config.qualityPreset.toUpperCase()}</Text>
                        </Pressable>
                    ) : null}

                    {!isAudioOnly && !isCachedEnded ? (
                        <Pressable
                            accessibilityRole="button"
                            accessibilityLabel={objectFit === 'contain' ? 'Fill screen' : 'Fit video'}
                            onPress={() => setObjectFit(prev => (prev === 'contain' ? 'cover' : 'contain'))}
                            style={styles.controlBtn}
                        >
                            {objectFit === 'contain' ? (
                                <Maximize2 size={20} color="#f2f5f3" />
                            ) : (
                                <Minimize2 size={20} color="#f2f5f3" />
                            )}
                            <Text style={styles.controlLabel}>{objectFit === 'contain' ? 'Fill' : 'Fit'}</Text>
                        </Pressable>
                    ) : null}

                    {isCachedEnded && onDiscardCache ? (
                        <Pressable
                            accessibilityRole="button"
                            accessibilityLabel="Discard cached stream"
                            onPress={() => {
                                onDiscardCache(feed.feedId);
                                onMinimize();
                            }}
                            style={[styles.controlBtn, styles.stopBtn]}
                        >
                            <Trash2 size={20} color="#ffffff" />
                            <Text style={styles.controlLabel}>Discard</Text>
                        </Pressable>
                    ) : (
                        <Pressable
                            accessibilityRole="button"
                            accessibilityLabel={`Turn off ${feed.title}`}
                            onPress={() => {
                                onDeactivate(feed.feedId);
                                onMinimize();
                            }}
                            style={[styles.controlBtn, styles.stopBtn]}
                        >
                            <Power size={20} color="#ffffff" />
                            <Text style={styles.controlLabel}>Turn Off</Text>
                        </Pressable>
                    )}
                </View>
            </View>
        </Modal>
    );
}

const styles = StyleSheet.create({
    root: {
        flex: 1,
        backgroundColor: '#000000',
    },
    placeholder: {
        alignItems: 'center',
        justifyContent: 'center',
        paddingHorizontal: 32,
        gap: 12,
        backgroundColor: '#09111bcc',
    },
    audioRing: {
        width: 86,
        height: 86,
        borderRadius: 43,
        borderWidth: 2,
        borderColor: palette.accent,
        backgroundColor: 'rgba(13, 27, 42, 0.9)',
        alignItems: 'center',
        justifyContent: 'center',
    },
    audioRingMuted: {
        borderColor: '#f5a38a',
    },
    placeholderTitle: {
        color: '#f2f5f3',
        fontSize: 18,
        fontWeight: '700',
        textAlign: 'center',
    },
    placeholderHint: {
        color: '#b4c4cf',
        fontSize: 14,
        textAlign: 'center',
        lineHeight: 20,
    },
    topBar: {
        position: 'absolute',
        top: 54,
        left: 16,
        right: 16,
        flexDirection: 'row',
        alignItems: 'flex-start',
        justifyContent: 'space-between',
        gap: 10,
    },
    topIconBtn: {
        width: 38,
        height: 38,
        borderRadius: 19,
        backgroundColor: 'rgba(9,17,27,0.8)',
        borderWidth: 1,
        borderColor: '#293946',
        alignItems: 'center',
        justifyContent: 'center',
    },
    topCenter: {
        flex: 1,
        alignItems: 'center',
        gap: 6,
    },
    statusPill: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 7,
        paddingHorizontal: 13,
        paddingVertical: 7,
        borderRadius: 999,
        backgroundColor: 'rgba(9,17,27,0.86)',
        borderWidth: 1,
        borderColor: '#293946',
        maxWidth: '100%',
    },
    statusPillLive: {
        borderColor: palette.accent,
    },
    dot: {
        width: 8,
        height: 8,
        borderRadius: 4,
    },
    statusText: {
        color: '#f2f5f3',
        fontSize: 12.5,
        fontWeight: '700',
    },
    telemetryPill: {
        paddingHorizontal: 10,
        paddingVertical: 4,
        borderRadius: 999,
        backgroundColor: 'rgba(9,17,27,0.75)',
    },
    telemetryText: {
        color: '#b7c9d4',
        fontSize: 11,
        fontWeight: '600',
    },
    controlsBar: {
        position: 'absolute',
        bottom: 42,
        left: 16,
        right: 16,
        flexDirection: 'row',
        justifyContent: 'center',
        flexWrap: 'wrap',
        gap: 10,
    },
    controlBtn: {
        minWidth: 74,
        paddingHorizontal: 14,
        paddingVertical: 11,
        borderRadius: 16,
        backgroundColor: 'rgba(17,27,36,0.88)',
        borderWidth: 1,
        borderColor: '#2d3f4d',
        alignItems: 'center',
        gap: 4,
    },
    controlBtnActive: {
        backgroundColor: palette.accentSoft,
        borderColor: palette.accent,
    },
    stopBtn: {
        backgroundColor: '#b9382c',
        borderColor: '#d9534f',
    },
    controlLabel: {
        color: '#f2f5f3',
        fontSize: 11.5,
        fontWeight: '700',
    },
    controlLabelDark: {
        color: palette.accentStrong,
    },
    cacheBar: {
        position: 'absolute',
        bottom: 122,
        left: 16,
        right: 16,
        padding: 12,
        borderRadius: 16,
        backgroundColor: 'rgba(9,17,27,0.88)',
        borderWidth: 1,
        borderColor: '#293946',
        gap: 10,
    },
    cacheHeader: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 8,
    },
    cacheTitle: {
        color: '#dbe5ec',
        fontSize: 12,
        fontWeight: '700',
    },
    scrubBtns: {
        flexDirection: 'row',
        gap: 6,
    },
    scrubPill: {
        paddingHorizontal: 9,
        paddingVertical: 4,
        borderRadius: 999,
        backgroundColor: 'rgba(255,255,255,0.1)',
    },
    scrubPillActive: {
        backgroundColor: palette.accent,
    },
    scrubPillText: {
        color: '#f2f5f3',
        fontSize: 11,
        fontWeight: '700',
    },
    ingestRow: {
        flexDirection: 'row',
        gap: 8,
    },
    ingestBtn: {
        flex: 1,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 5,
        paddingVertical: 8,
        paddingHorizontal: 10,
        borderRadius: 12,
        backgroundColor: 'rgba(255,255,255,0.12)',
    },
    ingestBtnPrimary: {
        backgroundColor: palette.accent,
    },
    ingestBtnText: {
        color: '#ffffff',
        fontSize: 11.5,
        fontWeight: '700',
    },
    ingestMessage: {
        color: '#a8e6cf',
        fontSize: 11.5,
        fontWeight: '600',
        textAlign: 'center',
    },
});
