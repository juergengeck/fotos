import React, {useMemo, useState} from 'react';
import {ActivityIndicator, Modal, Platform, Pressable, StyleSheet, Text, View} from 'react-native';
import {requireNativeView} from 'expo';
import {Camera, Maximize2, Minimize2, RefreshCw, SlidersHorizontal, X} from 'lucide-react-native';
import {palette} from '../../src/theme';
import {
    ESP32_QUALITY_PRESETS,
    type DirectEsp32CameraConfig,
    type FotosEsp32CameraSnapshot,
} from '../services/FotosEsp32CameraService';

interface NativeEsp32CameraViewProps {
    objectFit?: 'contain' | 'cover';
    style?: unknown;
}

type ExpoGlobalWithViewConfig = {
    expo?: {
        getViewConfig?: (moduleName: string, viewName?: string) => unknown;
    };
};

let cachedNativeCameraView: React.ComponentType<NativeEsp32CameraViewProps> | null | undefined;

export function isNativeEsp32CameraViewAvailable(): boolean {
    if (Platform.OS !== 'ios') return false;
    try {
        return Boolean((globalThis as ExpoGlobalWithViewConfig).expo?.getViewConfig?.('FotosEsp32Camera'));
    } catch {
        return false;
    }
}

function getNativeEsp32CameraView(): React.ComponentType<NativeEsp32CameraViewProps> | null {
    if (cachedNativeCameraView !== undefined) return cachedNativeCameraView;
    if (!isNativeEsp32CameraViewAvailable()) {
        cachedNativeCameraView = null;
        return null;
    }
    try {
        cachedNativeCameraView = requireNativeView<NativeEsp32CameraViewProps>('FotosEsp32Camera');
    } catch {
        cachedNativeCameraView = null;
    }
    return cachedNativeCameraView;
}

export interface FotosEsp32CameraModalProps {
    visible: boolean;
    snapshot: FotosEsp32CameraSnapshot;
    onSelectConfig: (config: DirectEsp32CameraConfig | null) => void;
    onRetry: () => void;
    onStop: () => void;
}

export function FotosEsp32CameraModal({
    visible,
    snapshot,
    onSelectConfig,
    onRetry,
    onStop,
}: FotosEsp32CameraModalProps) {
    const NativeCameraView = useMemo(() => (visible ? getNativeEsp32CameraView() : null), [visible]);
    const [objectFit, setObjectFit] = useState<'contain' | 'cover'>('contain');
    const [presetIndex, setPresetIndex] = useState(0);

    const activePreset = snapshot.manualConfigOverride
        ? ESP32_QUALITY_PRESETS[presetIndex] ?? ESP32_QUALITY_PRESETS[0]
        : ESP32_QUALITY_PRESETS[0];

    const handleCycleQuality = () => {
        const nextIndex = (presetIndex + 1) % ESP32_QUALITY_PRESETS.length;
        setPresetIndex(nextIndex);
        onSelectConfig(ESP32_QUALITY_PRESETS[nextIndex].config);
    };

    const statusLabel =
        snapshot.state === 'live'
            ? `LIVE · QUICVC · ${snapshot.name || 'ESP32 Camera'}`
            : snapshot.state === 'scanning'
                ? 'Scanning LAN cameras…'
                : snapshot.state === 'connecting'
                    ? `Connecting to ${snapshot.name || 'ESP32 Camera'}…`
                    : snapshot.state === 'error'
                        ? 'Live camera unavailable'
                        : 'Direct LAN Camera';

    const telemetryParts: string[] = [];
    if (snapshot.sensor && snapshot.sensor !== 'unknown') {
        telemetryParts.push(snapshot.sensor);
    }
    if (snapshot.activeConfig) {
        telemetryParts.push(`${snapshot.activeConfig.frameSize} · ${snapshot.activeConfig.fps} fps`);
    }
    if (typeof snapshot.lastFrameBytes === 'number' && snapshot.lastFrameBytes > 0) {
        telemetryParts.push(`${Math.max(1, Math.round(snapshot.lastFrameBytes / 1024))} KB`);
    }
    const telemetryLine = telemetryParts.join(' · ');

    const showNativeSurface = Boolean(NativeCameraView) && snapshot.state !== 'error';

    return (
        <Modal
            visible={visible}
            animationType="slide"
            presentationStyle="fullScreen"
            supportedOrientations={['portrait', 'landscape', 'landscape-left', 'landscape-right']}
            onRequestClose={onStop}
        >
            <View style={styles.root}>
                {showNativeSurface && NativeCameraView ? (
                    <NativeCameraView objectFit={objectFit} style={StyleSheet.absoluteFill} />
                ) : null}

                {snapshot.state !== 'live' ? (
                    <View style={[StyleSheet.absoluteFill, styles.placeholder]}>
                        {snapshot.state === 'error' ? (
                            <Camera size={42} color="#f5a38a" />
                        ) : (
                            <ActivityIndicator size="large" color={palette.accent} />
                        )}
                        <Text style={styles.placeholderTitle}>
                            {snapshot.state === 'error' ? 'Live camera unavailable' : statusLabel}
                        </Text>
                        <Text style={styles.placeholderError}>
                            {snapshot.error ||
                                (snapshot.state === 'scanning'
                                    ? 'Looking for ESP32-CAM devices advertising _one-refinio._udp…'
                                    : 'Waiting for direct LAN QuicVC video stream…')}
                        </Text>
                    </View>
                ) : null}

                <View style={styles.topBar}>
                    <View style={[styles.statusPill, snapshot.state === 'live' ? styles.statusPillLive : null]}>
                        <View
                            style={[
                                styles.dot,
                                {
                                    backgroundColor:
                                        snapshot.state === 'live'
                                            ? '#ff5d5d'
                                            : snapshot.state === 'error'
                                                ? '#f5a38a'
                                                : '#ffd76a',
                                },
                            ]}
                        />
                        <Text numberOfLines={1} style={styles.statusText}>
                            {statusLabel}
                        </Text>
                    </View>
                    {telemetryLine ? (
                        <View style={styles.telemetryPill}>
                            <Text numberOfLines={1} style={styles.telemetryText}>
                                {telemetryLine}
                            </Text>
                        </View>
                    ) : null}
                </View>

                <View style={styles.controlsBar}>
                    {snapshot.state === 'error' ? (
                        <Pressable
                            accessibilityRole="button"
                            accessibilityLabel="Retry camera connection"
                            onPress={onRetry}
                            style={styles.controlBtn}
                        >
                            <RefreshCw size={20} color="#f2f5f3" />
                            <Text style={styles.controlLabel}>Retry</Text>
                        </Pressable>
                    ) : (
                        <>
                            <Pressable
                                accessibilityRole="button"
                                accessibilityLabel="Cycle stream quality"
                                onPress={handleCycleQuality}
                                disabled={snapshot.state === 'scanning'}
                                style={[
                                    styles.controlBtn,
                                    snapshot.manualConfigOverride && styles.controlBtnActive,
                                    snapshot.state === 'scanning' && styles.controlBtnDisabled,
                                ]}
                            >
                                <SlidersHorizontal
                                    size={20}
                                    color={snapshot.manualConfigOverride ? palette.accentStrong : '#f2f5f3'}
                                />
                                <Text
                                    style={[
                                        styles.controlLabel,
                                        snapshot.manualConfigOverride && styles.controlLabelDark,
                                    ]}
                                >
                                    {activePreset.label}
                                </Text>
                            </Pressable>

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
                                <Text style={styles.controlLabel}>
                                    {objectFit === 'contain' ? 'Fill' : 'Fit'}
                                </Text>
                            </Pressable>
                        </>
                    )}

                    <Pressable
                        accessibilityRole="button"
                        accessibilityLabel="Close live camera"
                        onPress={onStop}
                        style={[styles.controlBtn, styles.stopBtn]}
                    >
                        <X size={20} color="#ffffff" />
                        <Text style={styles.controlLabel}>Close</Text>
                    </Pressable>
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
        gap: 14,
        backgroundColor: '#09111bcc',
    },
    placeholderTitle: {
        color: '#f2f5f3',
        fontSize: 18,
        fontWeight: '700',
        textAlign: 'center',
    },
    placeholderError: {
        color: '#c2d0d8',
        fontSize: 14,
        textAlign: 'center',
        lineHeight: 20,
    },
    topBar: {
        position: 'absolute',
        top: 56,
        left: 20,
        right: 20,
        alignItems: 'center',
        gap: 8,
    },
    statusPill: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
        paddingHorizontal: 16,
        paddingVertical: 9,
        borderRadius: 999,
        backgroundColor: '#0b141dd9',
        borderWidth: 1,
        borderColor: '#34414b',
        maxWidth: '92%',
    },
    statusPillLive: {
        borderColor: palette.accent,
        backgroundColor: '#2a1215d9',
    },
    dot: {
        width: 8,
        height: 8,
        borderRadius: 4,
    },
    statusText: {
        color: '#f2f5f3',
        fontSize: 13,
        fontWeight: '700',
        flexShrink: 1,
    },
    telemetryPill: {
        paddingHorizontal: 12,
        paddingVertical: 5,
        borderRadius: 999,
        backgroundColor: '#0b141db8',
        borderWidth: 1,
        borderColor: '#293540',
    },
    telemetryText: {
        color: '#cbd7df',
        fontSize: 12,
        fontWeight: '600',
    },
    controlsBar: {
        position: 'absolute',
        bottom: 44,
        left: 24,
        right: 24,
        flexDirection: 'row',
        justifyContent: 'center',
        gap: 16,
    },
    controlBtn: {
        minWidth: 78,
        paddingVertical: 12,
        paddingHorizontal: 16,
        borderRadius: 16,
        backgroundColor: '#14212be6',
        borderWidth: 1,
        borderColor: '#33444f',
        alignItems: 'center',
        gap: 4,
    },
    controlBtnActive: {
        backgroundColor: palette.accentSoft,
        borderColor: '#fca5a5',
    },
    controlBtnDisabled: {
        opacity: 0.45,
    },
    stopBtn: {
        backgroundColor: '#c23b3b',
        borderColor: '#e05b5b',
    },
    controlLabel: {
        color: '#f2f5f3',
        fontSize: 12,
        fontWeight: '600',
    },
    controlLabelDark: {
        color: palette.accentStrong,
    },
});
