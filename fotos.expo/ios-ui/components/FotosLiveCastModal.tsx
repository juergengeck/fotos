import React, {useMemo} from 'react';
import {ActivityIndicator, Modal, Pressable, StyleSheet, Text, View} from 'react-native';
import {Mic, MicOff, PhoneOff, RefreshCw, Tv} from 'lucide-react-native';
import {palette} from '../../src/theme';
import type {FotosLiveCastSnapshot} from '../services/FotosLiveCastService';

interface RtcViewProps {
  streamURL: string;
  objectFit?: 'contain' | 'cover';
  mirror?: boolean;
  style?: unknown;
}

function getRtcView(): React.ComponentType<RtcViewProps> | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require('react-native-webrtc') as {RTCView?: React.ComponentType<RtcViewProps>};
    return mod?.RTCView ?? null;
  } catch {
    return null;
  }
}

export interface FotosLiveCastModalProps {
  visible: boolean;
  snapshot: FotosLiveCastSnapshot;
  onToggleMute: () => void;
  onSwitchCamera: () => void;
  onStop: () => void;
}

export function FotosLiveCastModal({
  visible,
  snapshot,
  onToggleMute,
  onSwitchCamera,
  onStop,
}: FotosLiveCastModalProps) {
  const RtcView = useMemo(() => (visible ? getRtcView() : null), [visible]);
  const statusLabel = snapshot.state === 'live'
    ? `LIVE · ${snapshot.peerName || 'Paired device'}`
    : snapshot.state === 'connecting'
      ? `Connecting to ${snapshot.peerName || 'paired device'}…`
      : snapshot.state === 'offering'
        ? `Waiting for ${snapshot.peerName || 'paired device'} to accept…`
        : snapshot.state === 'error'
          ? 'Stream ended'
          : 'Starting stream…';

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="fullScreen" onRequestClose={onStop}>
      <View style={styles.root}>
        {snapshot.localStreamUrl && RtcView ? (
          <RtcView
            streamURL={snapshot.localStreamUrl}
            objectFit="cover"
            mirror={snapshot.facingMode === 'user'}
            style={StyleSheet.absoluteFill}
          />
        ) : (
          <View style={styles.placeholder}>
            {snapshot.state === 'error' ? (
              <Tv size={42} color="#f5a38a" />
            ) : (
              <ActivityIndicator size="large" color={palette.accent} />
            )}
            <Text style={styles.placeholderTitle}>
              {snapshot.state === 'error' ? 'Could not share live stream' : statusLabel}
            </Text>
            {snapshot.error ? (
              <Text style={styles.placeholderError}>{snapshot.error}</Text>
            ) : null}
          </View>
        )}

        <View style={styles.topBar}>
          <View style={[styles.statusPill, snapshot.state === 'live' ? styles.statusPillLive : null]}>
            <View style={[styles.dot, {backgroundColor: snapshot.state === 'live' ? '#ff5d5d' : '#ffd76a'}]} />
            <Text numberOfLines={1} style={styles.statusText}>{statusLabel}</Text>
          </View>
        </View>

        <View style={styles.controlsBar}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Switch camera"
            onPress={onSwitchCamera}
            disabled={!snapshot.localStreamUrl}
            style={[styles.controlBtn, !snapshot.localStreamUrl && styles.controlBtnDisabled]}
          >
            <RefreshCw size={22} color="#f2f5f3" />
            <Text style={styles.controlLabel}>Flip</Text>
          </Pressable>

          {snapshot.audioEnabled ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={snapshot.muted ? 'Unmute microphone' : 'Mute microphone'}
              onPress={onToggleMute}
              disabled={!snapshot.localStreamUrl}
              style={[
                styles.controlBtn,
                snapshot.muted && styles.controlBtnActive,
                !snapshot.localStreamUrl && styles.controlBtnDisabled,
              ]}
            >
              {snapshot.muted ? <MicOff size={22} color={palette.accentStrong} /> : <Mic size={22} color="#f2f5f3" />}
              <Text style={[styles.controlLabel, snapshot.muted && styles.controlLabelDark]}>
                {snapshot.muted ? 'Muted' : 'Mute'}
              </Text>
            </Pressable>
          ) : null}

          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Stop casting"
            onPress={onStop}
            style={[styles.controlBtn, styles.stopBtn]}
          >
            <PhoneOff size={22} color="#ffffff" />
            <Text style={styles.controlLabel}>Stop</Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#09111b',
  },
  placeholder: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 32,
    gap: 14,
  },
  placeholderTitle: {
    color: '#f2f5f3',
    fontSize: 18,
    fontWeight: '700',
    textAlign: 'center',
  },
  placeholderError: {
    color: '#edbba9',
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
    maxWidth: '90%',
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
  },
  controlsBar: {
    position: 'absolute',
    bottom: 44,
    left: 24,
    right: 24,
    flexDirection: 'row',
    justifyContent: 'center',
    gap: 18,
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
