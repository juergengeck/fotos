import React, {useEffect, useRef, useState} from 'react';
import {ActivityIndicator, Animated, StyleSheet, Text, View} from 'react-native';
import type {FireTvLiveCastState} from './types';
import {fireTvColors} from './theme';

const LIVE_HUD_TIMEOUT_MS = 3500;

interface RtcViewComponentProps {
  streamURL: string;
  objectFit?: 'contain' | 'cover';
  style?: unknown;
  zOrder?: number;
}

let cachedRtcView: React.ComponentType<RtcViewComponentProps> | null | undefined;

function getRtcView(): React.ComponentType<RtcViewComponentProps> | null {
  if (cachedRtcView !== undefined) return cachedRtcView;
  try {
    // Lazy require keeps react-native-webrtc off Fire TV cold-start and safe in unit tests.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require('react-native-webrtc') as {RTCView?: React.ComponentType<RtcViewComponentProps>};
    cachedRtcView = mod?.RTCView ?? null;
  } catch {
    cachedRtcView = null;
  }
  return cachedRtcView;
}

export interface LiveCastViewProps {
  liveCast: FireTvLiveCastState;
  scale: number;
  safeX: number;
  safeTop: number;
  safeBottom: number;
  hudPulse: number;
  onAccept: (sessionId: string) => void;
  onReject: (sessionId: string) => void;
  onStop: () => void;
  renderButton: (props: {
    label: string;
    onPress: () => void;
    preferred?: boolean;
    active?: boolean;
    compact?: boolean;
    scale: number;
  }) => React.ReactNode;
}

export function LiveCastView({
  liveCast,
  scale,
  safeX,
  safeTop,
  safeBottom,
  hudPulse,
  onAccept,
  onReject,
  onStop,
  renderButton,
}: LiveCastViewProps) {
  const hudOpacity = useRef(new Animated.Value(1)).current;
  const [RtcView] = useState(() => getRtcView());

  useEffect(() => {
    if (liveCast.phase !== 'live') {
      hudOpacity.stopAnimation();
      hudOpacity.setValue(1);
      return undefined;
    }
    hudOpacity.stopAnimation();
    hudOpacity.setValue(1);
    const timer = setTimeout(() => {
      Animated.timing(hudOpacity, {
        toValue: 0,
        duration: 350,
        useNativeDriver: true,
      }).start();
    }, LIVE_HUD_TIMEOUT_MS);
    return () => {
      clearTimeout(timer);
      hudOpacity.stopAnimation();
    };
  }, [hudOpacity, hudPulse, liveCast.phase, liveCast.sessionId]);

  if (liveCast.phase === 'offered') {
    const mediaLabel = liveCast.schema === 'media/av'
      ? 'live video and audio'
      : liveCast.schema === 'video/screen'
        ? 'their screen'
        : 'live video';
    return (
      <View style={styles.modalBackdrop}>
        <View
          style={{
            width: Math.min(720 * scale, 780),
            padding: 30 * scale,
            borderRadius: 18 * scale,
            backgroundColor: '#14212b',
            borderColor: fireTvColors.accentStrong,
            borderWidth: scale,
          }}
        >
          <Text style={{color: fireTvColors.accentText, fontSize: 12 * scale, fontWeight: '700', letterSpacing: 2 * scale}}>
            LIVE CAST REQUEST
          </Text>
          <Text style={{color: '#f2f5f3', fontSize: 28 * scale, fontWeight: '600', marginTop: 8 * scale}}>
            {liveCast.peerName} wants to cast to this TV
          </Text>
          <Text style={{color: '#b1c0c8', fontSize: 16 * scale, lineHeight: 23 * scale, marginTop: 14 * scale}}>
            Accept to display {mediaLabel} directly on this screen over an encrypted WebRTC connection. Press Back at any time to stop.
          </Text>
          <View style={{flexDirection: 'row', justifyContent: 'flex-end', gap: 12 * scale, marginTop: 26 * scale}}>
            {renderButton({
              label: 'Decline',
              onPress: () => onReject(liveCast.sessionId),
              scale,
            })}
            {renderButton({
              label: 'Accept',
              onPress: () => onAccept(liveCast.sessionId),
              preferred: true,
              active: true,
              scale,
            })}
          </View>
        </View>
      </View>
    );
  }

  return (
    <View style={styles.stage}>
      {liveCast.streamUrl && RtcView ? (
        <RtcView
          streamURL={liveCast.streamUrl}
          objectFit="contain"
          style={StyleSheet.absoluteFill}
        />
      ) : (
        <View style={styles.centerMessage}>
          <ActivityIndicator color={fireTvColors.accentBright} size="large" />
          <Text style={{color: '#f2f5f3', fontSize: 26 * scale, fontWeight: '600', marginTop: 18 * scale}}>
            {liveCast.phase === 'error' ? 'Live stream unavailable' : `Connecting to ${liveCast.peerName}…`}
          </Text>
          <Text style={{color: '#9eafb9', fontSize: 16 * scale, marginTop: 10 * scale, textAlign: 'center'}}>
            {liveCast.error || 'Waiting for encrypted WebRTC video stream…'}
          </Text>
        </View>
      )}
      <Animated.View
        pointerEvents="none"
        style={{
          opacity: hudOpacity,
          position: 'absolute',
          top: safeTop,
          left: safeX,
          flexDirection: 'row',
          alignItems: 'center',
          gap: 8 * scale,
          paddingHorizontal: 14 * scale,
          paddingVertical: 7 * scale,
          borderRadius: 999,
          backgroundColor: '#09111bcc',
          borderWidth: scale,
          borderColor: fireTvColors.accentStrong,
        }}
      >
        <View style={{width: 8 * scale, height: 8 * scale, borderRadius: 4 * scale, backgroundColor: fireTvColors.accentBright}} />
        <Text style={{color: '#f2f5f3', fontSize: 13 * scale, fontWeight: '700', letterSpacing: 1 * scale}}>
          LIVE
        </Text>
        <Text style={{color: '#9eafb9', fontSize: 13 * scale}}>·</Text>
        <Text style={{color: '#e8eeeb', fontSize: 13 * scale, fontWeight: '500'}}>
          {liveCast.peerName}
        </Text>
      </Animated.View>
      <Animated.View
        style={{
          opacity: hudOpacity,
          position: 'absolute',
          right: safeX,
          bottom: safeBottom,
          flexDirection: 'row',
          alignItems: 'center',
          gap: 12 * scale,
        }}
      >
        <Text style={{color: '#b4c1c9', fontSize: 12 * scale, backgroundColor: '#09111b99', paddingHorizontal: 12 * scale, paddingVertical: 6 * scale, borderRadius: 999}}>
          Press Back to stop casting
        </Text>
        {renderButton({
          label: 'Stop',
          onPress: onStop,
          compact: true,
          scale,
        })}
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  stage: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: '#000000',
    zIndex: 40,
  },
  centerMessage: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: '10%',
  },
  modalBackdrop: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: '#040a12e8',
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 50,
  },
});
