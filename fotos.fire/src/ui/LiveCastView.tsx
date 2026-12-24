import React, {useEffect, useRef, useState} from 'react';
import {ActivityIndicator, Animated, Image, Pressable, StyleSheet, Text, View} from 'react-native';
import type {FireTvLiveCastState} from './types';
import {fireTvColors} from './theme';

const LIVE_HUD_TIMEOUT_MS = 4000;

interface RtcViewComponentProps {
  streamURL: string;
  objectFit?: 'contain' | 'cover';
  style?: unknown;
  zOrder?: number;
}

interface Esp32SurfaceViewProps {
  feedId?: string;
  style?: unknown;
}

let cachedRtcView: React.ComponentType<RtcViewComponentProps> | null | undefined;
let cachedEsp32SurfaceView: React.ComponentType<Esp32SurfaceViewProps> | null | undefined;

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

function getEsp32SurfaceView(): React.ComponentType<Esp32SurfaceViewProps> | null {
  if (cachedEsp32SurfaceView !== undefined) return cachedEsp32SurfaceView;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require('expo-modules-core') as {
      requireNativeViewManager?: (name: string) => React.ComponentType<Esp32SurfaceViewProps>;
    };
    cachedEsp32SurfaceView = mod?.requireNativeViewManager?.('FotosFireHardware') ?? null;
  } catch {
    cachedEsp32SurfaceView = null;
  }
  return cachedEsp32SurfaceView;
}

export function computeLiveFeedGrid(count: number): {cols: number; rows: number} {
  if (count <= 1) return {cols: 1, rows: 1};
  if (count === 2) return {cols: 2, rows: 1};
  if (count <= 4) return {cols: 2, rows: 2};
  if (count <= 6) return {cols: 3, rows: 2};
  return {cols: 3, rows: Math.ceil(count / 3)};
}

function FeedSurface({
  feed,
  RtcView,
  Esp32SurfaceView,
  scale,
  compact,
}: {
  feed: FireTvLiveCastState;
  RtcView: React.ComponentType<RtcViewComponentProps> | null;
  Esp32SurfaceView: React.ComponentType<Esp32SurfaceViewProps> | null;
  scale: number;
  compact: boolean;
}) {
  const useNativeEsp32Surface =
    feed.transportKind === 'direct-quicvc' &&
    Boolean(Esp32SurfaceView) &&
    feed.phase !== 'error';

  if (feed.streamUrl && RtcView) {
    return (
      <RtcView
        streamURL={feed.streamUrl}
        objectFit="contain"
        style={StyleSheet.absoluteFill}
      />
    );
  }
  if (useNativeEsp32Surface && Esp32SurfaceView) {
    return (
      <>
        <Esp32SurfaceView feedId={feed.feedId || 'default'} style={StyleSheet.absoluteFill} />
        {feed.phase !== 'live' ? (
          <View style={[StyleSheet.absoluteFill, styles.centerMessage]}>
            <ActivityIndicator color={fireTvColors.accentBright} size={compact ? 'small' : 'large'} />
            <Text style={{color: '#f2f5f3', fontSize: (compact ? 17 : 26) * scale, fontWeight: '600', marginTop: 12 * scale, textAlign: 'center'}}>
              Connecting to {feed.peerName}…
            </Text>
            <Text style={{color: '#9eafb9', fontSize: (compact ? 12 : 16) * scale, marginTop: 6 * scale, textAlign: 'center'}}>
              Waiting for direct LAN QuicVC video stream…
            </Text>
          </View>
        ) : null}
      </>
    );
  }
  if (feed.frameUri && !feed.frameUri.startsWith('native://')) {
    return (
      <Image
        source={{uri: feed.frameUri}}
        resizeMode="contain"
        fadeDuration={0}
        style={StyleSheet.absoluteFill}
      />
    );
  }
  return (
    <View style={styles.centerMessage}>
      {feed.phase !== 'error' ? <ActivityIndicator color={fireTvColors.accentBright} size={compact ? 'small' : 'large'} /> : null}
      <Text style={{color: '#f2f5f3', fontSize: (compact ? 18 : 26) * scale, fontWeight: '600', marginTop: 14 * scale, textAlign: 'center'}}>
        {feed.phase === 'error' ? 'Live stream unavailable' : `Connecting to ${feed.peerName}…`}
      </Text>
      <Text style={{color: '#9eafb9', fontSize: (compact ? 12 : 16) * scale, marginTop: 8 * scale, textAlign: 'center'}}>
        {feed.error || (feed.transportKind === 'direct-quicvc'
          ? 'Waiting for direct LAN QuicVC video stream…'
          : 'Waiting for encrypted WebRTC video stream…')}
      </Text>
    </View>
  );
}

function FeedTile({
  feed,
  RtcView,
  Esp32SurfaceView,
  scale,
  preferred,
  onSelect,
}: {
  feed: FireTvLiveCastState;
  RtcView: React.ComponentType<RtcViewComponentProps> | null;
  Esp32SurfaceView: React.ComponentType<Esp32SurfaceViewProps> | null;
  scale: number;
  preferred: boolean;
  onSelect: () => void;
}) {
  const [focused, setFocused] = useState(false);
  const isDirect = feed.transportKind === 'direct-quicvc';
  const badgeColor = isDirect ? '#34d399' : fireTvColors.accentBright;

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${feed.peerName}. Select to expand full screen`}
      focusable
      hasTVPreferredFocus={preferred}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      onPress={onSelect}
      style={{
        flex: 1,
        borderRadius: 12 * scale,
        overflow: 'hidden',
        backgroundColor: '#050a10',
        borderWidth: (focused ? 3 : 1.5) * scale,
        borderColor: focused ? fireTvColors.accentFocusBorder : '#263643',
      }}
    >
      <FeedSurface
        feed={feed}
        RtcView={RtcView}
        Esp32SurfaceView={Esp32SurfaceView}
        scale={scale}
        compact
      />
      <View
        pointerEvents="none"
        style={{
          position: 'absolute',
          top: 10 * scale,
          left: 10 * scale,
          flexDirection: 'row',
          alignItems: 'center',
          gap: 6 * scale,
          paddingHorizontal: 10 * scale,
          paddingVertical: 5 * scale,
          borderRadius: 999,
          backgroundColor: '#09111bd9',
          borderWidth: scale,
          borderColor: focused ? fireTvColors.accentStrong : '#2a3c4a',
        }}
      >
        <View style={{width: 7 * scale, height: 7 * scale, borderRadius: 4 * scale, backgroundColor: badgeColor}} />
        <Text style={{color: '#f2f5f3', fontSize: 11.5 * scale, fontWeight: '700', letterSpacing: 0.8 * scale}}>
          {isDirect ? 'QUICVC · DIRECT' : 'WEBRTC · MAC'}
        </Text>
        <Text style={{color: '#9eafb9', fontSize: 11.5 * scale}}>·</Text>
        <Text numberOfLines={1} style={{color: '#e8eeeb', fontSize: 11.5 * scale, fontWeight: '500', maxWidth: 180 * scale}}>
          {feed.peerName}
        </Text>
        {feed.resolution ? (
          <>
            <Text style={{color: '#9eafb9', fontSize: 11 * scale}}>·</Text>
            <Text style={{color: '#b7c9d4', fontSize: 11 * scale, fontWeight: '600'}}>
              {feed.resolution}
            </Text>
          </>
        ) : null}
      </View>
      {focused ? (
        <View
          pointerEvents="none"
          style={{
            position: 'absolute',
            right: 10 * scale,
            bottom: 10 * scale,
            paddingHorizontal: 10 * scale,
            paddingVertical: 4 * scale,
            borderRadius: 999,
            backgroundColor: fireTvColors.accent,
          }}
        >
          <Text style={{color: fireTvColors.inkOnAccent, fontSize: 11 * scale, fontWeight: '700'}}>
            Select to expand
          </Text>
        </View>
      ) : null}
    </Pressable>
  );
}

export interface LiveCastViewProps {
  /** Legacy single-feed prop (used if `feeds` is omitted). */
  liveCast?: FireTvLiveCastState;
  /** All active and offered live feeds combined for multi-feed wall display. */
  feeds?: FireTvLiveCastState[];
  /** Selected feed sessionId when expanded full-screen from a multi-feed wall. */
  focusedFeedId?: string | null;
  scale: number;
  safeX: number;
  safeTop: number;
  safeBottom: number;
  hudPulse: number;
  onAccept: (sessionId: string) => void;
  onReject: (sessionId: string) => void;
  onSelectFeed?: (sessionId: string | null) => void;
  onStopFeed?: (sessionId: string) => void;
  onStop: () => void;
  onAddLiveCamera?: () => void;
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
  feeds,
  focusedFeedId,
  scale,
  safeX,
  safeTop,
  safeBottom,
  hudPulse,
  onAccept,
  onReject,
  onSelectFeed,
  onStopFeed,
  onStop,
  onAddLiveCamera,
  renderButton,
}: LiveCastViewProps) {
  const hudOpacity = useRef(new Animated.Value(1)).current;
  const [RtcView] = useState(() => getRtcView());
  const [Esp32SurfaceView] = useState(() => getEsp32SurfaceView());

  const allFeeds = feeds && feeds.length > 0 ? feeds : (liveCast ? [liveCast] : []);
  const offeredFeed = allFeeds.find(f => f.phase === 'offered');
  const activeFeeds = allFeeds.filter(f => f.phase !== 'offered');
  const focusedFeed = focusedFeedId
    ? activeFeeds.find(f => f.sessionId === focusedFeedId)
    : undefined;
  const isWallMode = activeFeeds.length > 1 && !focusedFeed;
  const singleFeed = focusedFeed ?? (activeFeeds.length === 1 ? activeFeeds[0] : undefined);
  const allLive = activeFeeds.length > 0 && activeFeeds.every(f => f.phase === 'live');
  const hasDirectFeed = activeFeeds.some(f => f.transportKind === 'direct-quicvc');

  useEffect(() => {
    // Keep HUD visible in multi-feed wall mode or while connecting/offering so controls stay clear.
    if (!allLive || isWallMode || Boolean(offeredFeed)) {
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
  }, [allLive, hudOpacity, hudPulse, isWallMode, offeredFeed, singleFeed?.sessionId]);

  // Full-screen consent modal when no other feed is active yet.
  if (offeredFeed && activeFeeds.length === 0) {
    const mediaLabel = offeredFeed.schema === 'media/av'
      ? 'live video and audio'
      : offeredFeed.schema === 'video/screen'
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
            {offeredFeed.peerName} wants to cast to this TV
          </Text>
          <Text style={{color: '#b1c0c8', fontSize: 16 * scale, lineHeight: 23 * scale, marginTop: 14 * scale}}>
            Accept to display {mediaLabel} directly on this screen over an encrypted WebRTC connection. Press Back at any time to stop.
          </Text>
          <View style={{flexDirection: 'row', justifyContent: 'flex-end', gap: 12 * scale, marginTop: 26 * scale}}>
            {renderButton({
              label: 'Decline',
              onPress: () => onReject(offeredFeed.sessionId),
              scale,
            })}
            {renderButton({
              label: 'Accept',
              onPress: () => onAccept(offeredFeed.sessionId),
              preferred: true,
              active: true,
              scale,
            })}
          </View>
        </View>
      </View>
    );
  }

  const grid = computeLiveFeedGrid(activeFeeds.length);
  const rows: FireTvLiveCastState[][] = [];
  if (isWallMode) {
    for (let i = 0; i < activeFeeds.length; i += grid.cols) {
      rows.push(activeFeeds.slice(i, i + grid.cols));
    }
  }

  return (
    <View style={styles.stage}>
      {isWallMode ? (
        <View
          style={{
            flex: 1,
            paddingTop: safeTop + 44 * scale,
            paddingBottom: safeBottom + 56 * scale,
            paddingHorizontal: safeX,
            gap: 12 * scale,
          }}
        >
          {rows.map((row, rowIdx) => (
            <View key={`row-${rowIdx}`} style={{flex: 1, flexDirection: 'row', gap: 12 * scale}}>
              {row.map((feed, colIdx) => (
                <FeedTile
                  key={feed.sessionId}
                  feed={feed}
                  RtcView={RtcView}
                  Esp32SurfaceView={Esp32SurfaceView}
                  scale={scale}
                  preferred={!offeredFeed && rowIdx === 0 && colIdx === 0}
                  onSelect={() => onSelectFeed?.(feed.sessionId)}
                />
              ))}
            </View>
          ))}
        </View>
      ) : singleFeed ? (
        <FeedSurface
          feed={singleFeed}
          RtcView={RtcView}
          Esp32SurfaceView={Esp32SurfaceView}
          scale={scale}
          compact={false}
        />
      ) : null}

      {/* Top-left live status badge */}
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
        {isWallMode ? (
          <>
            <Text style={{color: '#f2f5f3', fontSize: 13 * scale, fontWeight: '700', letterSpacing: 1 * scale}}>
              LIVE WALL · {activeFeeds.length} FEEDS
            </Text>
            <Text style={{color: '#9eafb9', fontSize: 13 * scale}}>·</Text>
            <Text style={{color: '#e8eeeb', fontSize: 13 * scale, fontWeight: '500'}}>
              Select any feed to expand
            </Text>
          </>
        ) : singleFeed ? (
          <>
            <Text style={{color: '#f2f5f3', fontSize: 13 * scale, fontWeight: '700', letterSpacing: 1 * scale}}>
              {singleFeed.transportKind === 'direct-quicvc' ? 'LIVE · QUICVC' : 'LIVE · WEBRTC'}
            </Text>
            <Text style={{color: '#9eafb9', fontSize: 13 * scale}}>·</Text>
            <Text style={{color: '#e8eeeb', fontSize: 13 * scale, fontWeight: '500'}}>
              {singleFeed.peerName}
            </Text>
            {singleFeed.resolution ? (
              <>
                <Text style={{color: '#9eafb9', fontSize: 13 * scale}}>·</Text>
                <Text style={{color: '#b7c9d4', fontSize: 12.5 * scale, fontWeight: '600'}}>
                  {singleFeed.resolution}
                </Text>
              </>
            ) : null}
          </>
        ) : null}
      </Animated.View>

      {/* Floating consent banner when an incoming WebRTC offer arrives while another feed is already live */}
      {offeredFeed && activeFeeds.length > 0 ? (
        <View
          style={{
            position: 'absolute',
            top: safeTop,
            right: safeX,
            maxWidth: 520 * scale,
            padding: 16 * scale,
            borderRadius: 14 * scale,
            backgroundColor: '#14212bf0',
            borderWidth: 2 * scale,
            borderColor: fireTvColors.accentStrong,
            zIndex: 60,
          }}
        >
          <Text style={{color: fireTvColors.accentText, fontSize: 11 * scale, fontWeight: '700', letterSpacing: 1.5 * scale}}>
            INCOMING LIVE FEED
          </Text>
          <Text style={{color: '#f2f5f3', fontSize: 18 * scale, fontWeight: '600', marginTop: 4 * scale}}>
            {offeredFeed.peerName} wants to add a feed
          </Text>
          <View style={{flexDirection: 'row', justifyContent: 'flex-end', gap: 10 * scale, marginTop: 12 * scale}}>
            {renderButton({
              label: 'Decline',
              onPress: () => onReject(offeredFeed.sessionId),
              compact: true,
              scale,
            })}
            {renderButton({
              label: 'Accept & Combine',
              onPress: () => onAccept(offeredFeed.sessionId),
              preferred: true,
              active: true,
              compact: true,
              scale,
            })}
          </View>
        </View>
      ) : null}

      {/* Bottom-right HUD controls */}
      <Animated.View
        style={{
          opacity: hudOpacity,
          position: 'absolute',
          right: safeX,
          bottom: safeBottom,
          flexDirection: 'row',
          alignItems: 'center',
          gap: 10 * scale,
        }}
      >
        <Text style={{color: '#b4c1c9', fontSize: 12 * scale, backgroundColor: '#09111b99', paddingHorizontal: 12 * scale, paddingVertical: 6 * scale, borderRadius: 999}}>
          {focusedFeed && activeFeeds.length > 1
            ? 'Press Back for all feeds'
            : 'Press Back to stop'}
        </Text>
        {focusedFeed && activeFeeds.length > 1 && onSelectFeed ? renderButton({
          label: `All Feeds (${activeFeeds.length})`,
          onPress: () => onSelectFeed(null),
          compact: true,
          scale,
        }) : null}
        {onAddLiveCamera && !hasDirectFeed ? renderButton({
          label: '+ Live Cam',
          onPress: onAddLiveCamera,
          compact: true,
          scale,
        }) : null}
        {focusedFeed && activeFeeds.length > 1 && onStopFeed ? renderButton({
          label: 'Stop Feed',
          onPress: () => {
            onSelectFeed?.(null);
            onStopFeed(focusedFeed.sessionId);
          },
          compact: true,
          scale,
        }) : null}
        {renderButton({
          label: activeFeeds.length > 1 ? 'Stop All' : 'Stop',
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
    paddingHorizontal: '8%',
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
