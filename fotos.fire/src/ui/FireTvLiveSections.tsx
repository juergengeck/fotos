import React, {memo, useEffect, useMemo, useState} from 'react';
import {Image, Pressable, ScrollView, StyleSheet, Text, View} from 'react-native';
import type {FotosLiveFeed} from '@refinio/fotos.core/live-streams';
import {fireTvColors} from './theme';

export interface FireTvLiveSectionsProps {
  nowFeeds: readonly FotosLiveFeed[];
  availableFeeds: readonly FotosLiveFeed[];
  scale: number;
  onSelectNowFeed: (feed: FotosLiveFeed) => void;
  onSelectAvailableFeed: (feed: FotosLiveFeed) => void;
  onVisibleFeedsChange?: (feedIds: string[]) => void;
}

function sourceBadge(feed: FotosLiveFeed): string {
  switch (feed.sourceKind) {
    case 'local-microphone':
      return 'MIC';
    case 'local-camera':
      return 'CAM';
    case 'lan-esp32-quicvc':
      return 'LAN';
    case 'peer-webrtc':
      if (feed.feedId.startsWith('supply:')) {
        if (feed.subtitle?.includes('LIVE NOW')) return 'LIVE NOW';
        return feed.capabilities.mediaKinds === 'audio' ? 'MIC' : 'CAM';
      }
      return feed.section === 'available' ? 'OFFER' : 'LIVE';
    case 'remote-relay':
      return 'RELAY';
  }
}

const TvLiveCard = memo(function TvLiveCard({
  feed,
  isNow,
  scale,
  onPress,
}: {
  feed: FotosLiveFeed;
  isNow: boolean;
  scale: number;
  onPress: (feed: FotosLiveFeed) => void;
}) {
  const [focused, setFocused] = useState(false);
  const isSupplyLive = !isNow && feed.feedId.startsWith('supply:') && Boolean(feed.subtitle?.includes('LIVE NOW'));
  const isOffer = !isNow && feed.sourceKind === 'peer-webrtc' && !feed.feedId.startsWith('supply:');
  const dotColor = isNow
    ? (feed.phase === 'live' ? '#ff5d5d' : '#ffd76a')
    : isSupplyLive
      ? '#ff5d5d'
      : isOffer
        ? fireTvColors.accentBright
        : '#7d93a1';

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${feed.title}. ${isNow ? 'Live in Now. Select to open viewer' : 'Available stream. Select for stream info'}`}
      focusable
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      onPress={() => onPress(feed)}
      style={{
        width: (isNow ? 196 : 176) * scale,
        height: 76 * scale,
        borderRadius: 10 * scale,
        overflow: 'hidden',
        borderWidth: 2 * scale,
        borderColor: focused
          ? fireTvColors.accentFocusBorder
          : isNow || isOffer || isSupplyLive
            ? fireTvColors.accentStrong
            : '#293a47',
        backgroundColor: focused ? fireTvColors.accentSurface : '#121e28',
        transform: [{scale: focused ? 1.03 : 1}],
        justifyContent: 'space-between',
        padding: 8 * scale,
      }}
    >
      {feed.previewUri ? (
        <Image
          source={{uri: feed.previewUri}}
          resizeMode="cover"
          fadeDuration={0}
          style={[StyleSheet.absoluteFill, {opacity: 0.42}]}
        />
      ) : null}
      <View style={{flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 6 * scale}}>
        <View style={{flexDirection: 'row', alignItems: 'center', gap: 5 * scale}}>
          <View style={{width: 6.5 * scale, height: 6.5 * scale, borderRadius: 4 * scale, backgroundColor: dotColor}} />
          <Text style={{color: '#f2f5f3', fontSize: 10 * scale, fontWeight: '800', letterSpacing: 0.6 * scale}}>
            {isNow ? (feed.phase === 'live' ? 'LIVE' : feed.phase.toUpperCase()) : sourceBadge(feed)}
          </Text>
        </View>
        {feed.resolutionLabel ? (
          <Text style={{color: '#b7c9d4', fontSize: 9.5 * scale, fontWeight: '700'}}>
            {feed.resolutionLabel}
          </Text>
        ) : null}
      </View>
      <View>
        <Text numberOfLines={1} style={{color: '#f1f5f1', fontSize: 12.5 * scale, fontWeight: '700'}}>
          {feed.title}
        </Text>
        <Text numberOfLines={1} style={{color: '#9db1bd', fontSize: 10 * scale, marginTop: 1 * scale}}>
          {isNow
            ? (feed.phase === 'live' && feed.fps
                ? `${sourceBadge(feed)} · ${feed.fps} fps`
                : (feed.subtitle || sourceBadge(feed)))
            : (feed.subtitle || (isOffer ? 'Incoming · Select for info' : 'Select for info'))}
        </Text>
      </View>
    </Pressable>
  );
});

/**
 * Compact TV-safe `Now` & `Available` live-stream strip pinned above the Fire
 * TV gallery grid. Collapses completely when empty so photo rows stay untouched.
 */
export const FireTvLiveSections = memo(function FireTvLiveSections({
  nowFeeds,
  availableFeeds,
  scale,
  onSelectNowFeed,
  onSelectAvailableFeed,
  onVisibleFeedsChange,
}: FireTvLiveSectionsProps) {
  const visibleKey = useMemo(
    () => [...nowFeeds.map(f => f.feedId), ...availableFeeds.map(f => f.feedId)].join('\0'),
    [nowFeeds, availableFeeds],
  );

  useEffect(() => {
    if (!onVisibleFeedsChange) return;
    onVisibleFeedsChange(visibleKey ? visibleKey.split('\0') : []);
    return () => onVisibleFeedsChange([]);
  }, [visibleKey, onVisibleFeedsChange]);

  if (nowFeeds.length === 0 && availableFeeds.length === 0) {
    return null;
  }

  return (
    <View style={{marginBottom: 10 * scale}}>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{flexDirection: 'row', alignItems: 'center', gap: 10 * scale, paddingVertical: 2 * scale}}
      >
        {nowFeeds.length > 0 ? (
          <View style={{flexDirection: 'row', alignItems: 'center', gap: 8 * scale}}>
            <View style={{paddingHorizontal: 8 * scale, paddingVertical: 4 * scale, borderRadius: 8 * scale, backgroundColor: '#28171c', borderWidth: scale, borderColor: '#69323d'}}>
              <Text style={{color: '#ff8a8a', fontSize: 10.5 * scale, fontWeight: '800', letterSpacing: 1 * scale}}>
                NOW · {nowFeeds.length}
              </Text>
            </View>
            {nowFeeds.map(feed => (
              <TvLiveCard
                key={feed.feedId}
                feed={feed}
                isNow
                scale={scale}
                onPress={onSelectNowFeed}
              />
            ))}
          </View>
        ) : null}

        {availableFeeds.length > 0 ? (
          <View style={{flexDirection: 'row', alignItems: 'center', gap: 8 * scale, marginLeft: nowFeeds.length > 0 ? 8 * scale : 0}}>
            <View style={{paddingHorizontal: 8 * scale, paddingVertical: 4 * scale, borderRadius: 8 * scale, backgroundColor: '#16242e', borderWidth: scale, borderColor: '#2c4150'}}>
              <Text style={{color: '#9db5c4', fontSize: 10.5 * scale, fontWeight: '800', letterSpacing: 1 * scale}}>
                AVAILABLE · {availableFeeds.length}
              </Text>
            </View>
            {availableFeeds.map(feed => (
              <TvLiveCard
                key={feed.feedId}
                feed={feed}
                isNow={false}
                scale={scale}
                onPress={onSelectAvailableFeed}
              />
            ))}
          </View>
        ) : null}
      </ScrollView>
    </View>
  );
});
