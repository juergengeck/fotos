import React, {memo, useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  ActivityIndicator,
  Animated,
  AppState,
  BackHandler,
  FlatList,
  Image,
  Modal,
  Pressable,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  View,
  findNodeHandle,
  useTVEventHandler,
  useWindowDimensions,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';
import {FireTvLiveSections} from './FireTvLiveSections';
import {LiveCastView} from './LiveCastView';
import {LiveStreamInfoModal} from './LiveStreamInfoModal';
import type {FotosLiveFeed} from '@refinio/fotos.core/live-streams';
import {PairingCode} from './PairingCode';
import {SyncMenuModal} from './SyncMenuModal';
import {fireTvColors} from './theme';
import {
  ALL_GALLERY_ID,
  FAVORITES_GALLERY_ID,
  buildGalleryCards,
  filterPhotosForGallery,
  formatActiveGalleryMeta,
  formatPhotoCountLabel,
  type FireGalleryCard,
} from './galleries';
import {
  TV_COLUMNS,
  TV_GALLERY_COLUMNS,
  computeFireTvGalleryCardMetrics,
  computeFireTvViewportMetrics,
  formatFireTvPhotoLabel,
} from './layout';
import {
  buildFireTvHeaderItems,
  computeFireTvHeaderScrollOffset,
  computeFireTvHeaderTitleMaxWidth,
  type FireTvHeaderItemId,
} from './header';
import {adjacentPhotoId, canShowPhoto, canStreamVideo, hasHdMedia, isImage, isVideo, needsStreamLease, resolveStillPhotoDirection, resolveTvRemoteAction, shouldUseVideoViewer} from './navigation';
import type {FirePhoto, FireTvAppProps, FireTvLiveCastState} from './types';
import {useVideoPlayer, VideoView} from 'expo-video';

const SLIDE_DURATION_MS = 8000;
const VIEWER_HUD_TIMEOUT_MS = 2500;
const VIDEO_SEEK_SECONDS = 10;

export interface VideoControls {
  toggle: () => void;
  play: () => void;
  pause: () => void;
  seekBy: (seconds: number) => void;
}

function TvButton({label, onPress, preferred = false, disabled = false, compact = false, active = false, scale = 1, buttonRef, onFocus, onLayout, nextFocusLeft, nextFocusRight}: {
  label: string;
  onPress: () => void;
  preferred?: boolean;
  disabled?: boolean;
  compact?: boolean;
  active?: boolean;
  scale?: number;
  buttonRef?: React.Ref<View>;
  onFocus?: () => void;
  onLayout?: (event: LayoutChangeEvent) => void;
  nextFocusLeft?: number;
  nextFocusRight?: number;
}) {
  const [focused, setFocused] = useState(false);
  const borderColor = focused ? fireTvColors.accentFocusBorder : active ? fireTvColors.accent : '#34414b';
  const backgroundColor = focused ? fireTvColors.accent : active ? fireTvColors.accentSurfaceActive : '#1b2933';
  const textColor = focused ? fireTvColors.inkOnAccent : active ? fireTvColors.accentOnTint : '#edf1f0';
  return <Pressable
    ref={buttonRef}
    accessibilityRole="button"
    accessibilityLabel={label}
    accessibilityState={{disabled, selected: active}}
    disabled={disabled}
    focusable={!disabled}
    hasTVPreferredFocus={preferred}
    nextFocusLeft={nextFocusLeft}
    nextFocusRight={nextFocusRight}
    onLayout={onLayout}
    onFocus={() => {
      setFocused(true);
      onFocus?.();
    }}
    onBlur={() => setFocused(false)}
    onPress={onPress}
    style={{
      flexShrink: 0,
      minHeight: (compact ? 38 : 48) * scale,
      paddingHorizontal: (compact ? 16 : 22) * scale,
      justifyContent: 'center',
      borderRadius: 10 * scale,
      borderWidth: 2 * scale,
      borderColor,
      backgroundColor,
      opacity: disabled ? 0.4 : 1,
      transform: [{scale: focused ? 1.03 : 1}],
    }}>
    <Text numberOfLines={1} style={{color: textColor, fontSize: (compact ? 14 : 17) * scale, fontWeight: '600'}}>{label}</Text>
  </Pressable>;
}

function PeerStatusButton({
  label,
  connected,
  pendingCount,
  disabled = false,
  scale = 1,
  onPress,
  buttonRef,
  onFocus,
  onLayout,
  nextFocusLeft,
  nextFocusRight,
}: {
  label: string;
  connected: boolean;
  pendingCount: number;
  disabled?: boolean;
  scale?: number;
  onPress: () => void;
  buttonRef?: React.Ref<View>;
  onFocus?: () => void;
  onLayout?: (event: LayoutChangeEvent) => void;
  nextFocusLeft?: number;
  nextFocusRight?: number;
}) {
  const [focused, setFocused] = useState(false);
  const borderColor = focused ? fireTvColors.accentFocusBorder : connected ? '#3c4e5b' : '#34414b';
  const backgroundColor = focused ? fireTvColors.accent : '#1b2933';
  const textColor = focused ? fireTvColors.inkOnAccent : connected ? '#edf1f0' : '#b4c1c9';
  const dotColor = focused ? fireTvColors.inkOnAccent : connected ? fireTvColors.success : '#8c9ca7';
  return (
    <Pressable
      ref={buttonRef}
      accessibilityRole="button"
      accessibilityLabel={`${label}. Open sync demand and supply menu`}
      disabled={disabled}
      focusable={!disabled}
      nextFocusLeft={nextFocusLeft}
      nextFocusRight={nextFocusRight}
      onLayout={onLayout}
      onFocus={() => {
        setFocused(true);
        onFocus?.();
      }}
      onBlur={() => setFocused(false)}
      onPress={onPress}
      style={{
        flexShrink: 0,
        minHeight: 38 * scale,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6 * scale,
        paddingHorizontal: 11 * scale,
        borderRadius: 999,
        backgroundColor,
        borderWidth: 2 * scale,
        borderColor,
        opacity: disabled ? 0.5 : 1,
        transform: [{scale: focused ? 1.03 : 1}],
      }}
    >
      <View style={{width: 7 * scale, height: 7 * scale, borderRadius: 4 * scale, backgroundColor: dotColor}} />
      <Text numberOfLines={1} style={{color: textColor, fontSize: 13 * scale, fontWeight: '600', maxWidth: 165 * scale}}>
        {label}
      </Text>
      {pendingCount > 0 && (
        <View style={{paddingHorizontal: 6 * scale, paddingVertical: 1 * scale, borderRadius: 999, backgroundColor: focused ? fireTvColors.accentBorderMuted : '#2b2416'}}>
          <Text style={{color: focused ? fireTvColors.accentOnTint : '#ffd76a', fontSize: 10.5 * scale, fontWeight: '700'}}>
            +{pendingCount}
          </Text>
        </View>
      )}
      <Text style={{color: textColor, fontSize: 11 * scale, fontWeight: '700'}}>▾</Text>
    </Pressable>
  );
}

const PhotoTile = memo(function PhotoTile({
  photo,
  rowIndex,
  width,
  imageHeight,
  captionHeight,
  scale,
  preferred,
  onPressPhoto,
  onFocusRow,
}: {
  photo: FirePhoto;
  rowIndex: number;
  width: number;
  imageHeight: number;
  captionHeight: number;
  scale: number;
  preferred: boolean;
  onPressPhoto: (id: string) => void;
  onFocusRow: (rowIndex: number) => void;
}) {
  const [focused, setFocused] = useState(false);
  const [failedUri, setFailedUri] = useState<string>();
  const uri = photo.thumbnailUri || (canShowPhoto(photo) ? photo.mediaUri : undefined);
  const video = isVideo(photo);
  const playable = canStreamVideo(photo) || needsStreamLease(photo);
  const label = useMemo(() => formatFireTvPhotoLabel(photo.name, photo.takenAt), [photo.name, photo.takenAt]);

  const handleFocus = useCallback(() => {
    setFocused(true);
    onFocusRow(rowIndex);
  }, [onFocusRow, rowIndex]);

  const handleBlur = useCallback(() => {
    setFocused(false);
  }, []);

  const handlePress = useCallback(() => {
    onPressPhoto(photo.id);
  }, [onPressPhoto, photo.id]);

  return <Pressable
    accessibilityRole="button"
    accessibilityLabel={`${label}${photo.favorite ? ', favorite' : ''}${video ? (playable ? ', video' : ', video, playback unavailable') : ''}`}
    hasTVPreferredFocus={preferred}
    onFocus={handleFocus}
    onBlur={handleBlur}
    onPress={handlePress}
    style={{
      width,
      borderRadius: 10 * scale,
      padding: 3 * scale,
      borderWidth: 2 * scale,
      borderColor: focused ? fireTvColors.accentBright : '#1b2833',
      backgroundColor: focused ? fireTvColors.accentSurface : '#111b24',
    }}>
    <View style={{height: imageHeight, borderRadius: 6 * scale, overflow: 'hidden', backgroundColor: '#17232d', justifyContent: 'center', alignItems: 'center'}}>
      {uri && failedUri !== uri
        ? <Image source={{uri}} resizeMode="cover" onError={() => setFailedUri(uri)} style={StyleSheet.absoluteFill} />
        : <Text style={{fontSize: 13 * scale, color: '#b4c1c9'}}>{video ? 'Video' : 'Preview unavailable'}</Text>}
      {photo.favorite && <View style={{position: 'absolute', top: 6 * scale, left: 6 * scale, width: 22 * scale, height: 22 * scale, borderRadius: 11 * scale, backgroundColor: '#0c141de6', justifyContent: 'center', alignItems: 'center'}}>
        <Text style={{fontSize: 12 * scale, color: '#ffd76a', fontWeight: '700'}}>★</Text>
      </View>}
      {video && <View style={{position: 'absolute', bottom: 6 * scale, right: 6 * scale, paddingHorizontal: 6 * scale, paddingVertical: 2 * scale, borderRadius: 4 * scale, backgroundColor: '#0c141de6'}}>
        <Text style={{fontSize: 10 * scale, color: '#ffffff', fontWeight: '700'}}>VIDEO</Text>
      </View>}
    </View>
    <View style={{height: captionHeight, justifyContent: 'center', paddingHorizontal: 6 * scale}}>
      <Text numberOfLines={1} style={{fontSize: 13 * scale, lineHeight: 16 * scale, color: focused ? fireTvColors.accentOnTint : '#cfd9de', fontWeight: focused ? '600' : '400'}}>{label}</Text>
    </View>
  </Pressable>;
});

const GalleryCard = memo(function GalleryCard({
  card,
  rowIndex,
  width,
  coverHeight,
  footerHeight,
  scale,
  preferred,
  onPressCard,
  onFocusRow,
}: {
  card: FireGalleryCard;
  rowIndex: number;
  width: number;
  coverHeight: number;
  footerHeight: number;
  scale: number;
  preferred: boolean;
  onPressCard: (id: string) => void;
  onFocusRow: (rowIndex: number) => void;
}) {
  const [focused, setFocused] = useState(false);
  const [failedUri, setFailedUri] = useState<string>();

  const handleFocus = useCallback(() => {
    setFocused(true);
    onFocusRow(rowIndex);
  }, [onFocusRow, rowIndex]);

  const handleBlur = useCallback(() => {
    setFocused(false);
  }, []);

  const handlePress = useCallback(() => {
    onPressCard(card.id);
  }, [card.id, onPressCard]);

  const badgeBg = card.source === 'usb'
    ? '#162d3de6'
    : card.source === 'favorites'
      ? '#2f2612e6'
      : card.source === 'all'
        ? fireTvColors.accentBadgeBg
        : '#0c141de6';
  const badgeColor = card.source === 'usb'
    ? '#8bd3f5'
    : card.source === 'favorites'
      ? '#ffd76a'
      : fireTvColors.accentText;

  return <Pressable
    accessibilityRole="button"
    accessibilityLabel={`${card.title}, ${formatPhotoCountLabel(card.count)}${card.subtitle ? `, ${card.subtitle}` : ''}`}
    hasTVPreferredFocus={preferred}
    onFocus={handleFocus}
    onBlur={handleBlur}
    onPress={handlePress}
    style={{
      width,
      borderRadius: 12 * scale,
      padding: 3 * scale,
      borderWidth: 2 * scale,
      borderColor: focused ? fireTvColors.accentBright : '#1b2833',
      backgroundColor: focused ? fireTvColors.accentSurface : '#111b24',
    }}>
    <View style={{height: coverHeight, borderRadius: 8 * scale, overflow: 'hidden', backgroundColor: '#17232d', justifyContent: 'center', alignItems: 'center'}}>
      {card.coverUri && failedUri !== card.coverUri
        ? <Image source={{uri: card.coverUri}} resizeMode="cover" onError={() => setFailedUri(card.coverUri)} style={StyleSheet.absoluteFill} />
        : <Text style={{fontSize: 15 * scale, color: '#7e97a5', fontWeight: '600'}}>{card.source === 'favorites' ? '★' : card.source === 'usb' ? 'USB' : 'Photos'}</Text>}
      {card.badge && <View style={{position: 'absolute', top: 8 * scale, left: 8 * scale, maxWidth: '65%', paddingHorizontal: 8 * scale, paddingVertical: 3 * scale, borderRadius: 6 * scale, backgroundColor: badgeBg}}>
        <Text numberOfLines={1} style={{fontSize: 10 * scale, color: badgeColor, fontWeight: '700', letterSpacing: 0.6 * scale}}>{card.badge}</Text>
      </View>}
      <View style={{position: 'absolute', bottom: 8 * scale, right: 8 * scale, paddingHorizontal: 8 * scale, paddingVertical: 3 * scale, borderRadius: 6 * scale, backgroundColor: '#0c141de6'}}>
        <Text style={{fontSize: 11 * scale, color: '#e8eeeb', fontWeight: '600'}}>{formatPhotoCountLabel(card.count)}</Text>
      </View>
    </View>
    <View style={{height: footerHeight, justifyContent: 'center', paddingHorizontal: 8 * scale}}>
      <Text numberOfLines={1} style={{fontSize: 15 * scale, lineHeight: 19 * scale, color: focused ? fireTvColors.accentOnTint : '#f1f5f1', fontWeight: '600'}}>{card.title}</Text>
      {card.subtitle && <Text numberOfLines={1} style={{fontSize: 11.5 * scale, lineHeight: 15 * scale, color: focused ? fireTvColors.accentOnTintMuted : '#8fa5b2', marginTop: 2 * scale}}>{card.subtitle}</Text>}
    </View>
  </Pressable>;
});

function VideoViewer({photo, index, count, hudPulse, scale, safeX, safeTop, safeBottom, controlsRef, onOpenVideoStream, onCloseVideoStream}: {
  photo: FirePhoto;
  index: number;
  count: number;
  hudPulse: number;
  scale: number;
  safeX: number;
  safeTop: number;
  safeBottom: number;
  controlsRef: React.MutableRefObject<VideoControls | null>;
  onOpenVideoStream?: (id: string) => void;
  onCloseVideoStream?: (id: string) => void;
}) {
  const [firstFrame, setFirstFrame] = useState(false);
  const [playing, setPlaying] = useState(true);
  const [activity, setActivity] = useState(0);
  const hudOpacity = useRef(new Animated.Value(1)).current;
  // Lease lifecycle: a video without cached bytes opens its stream lease once
  // on mount and closes it on unmount. The grant lands via the snapshot
  // (same viewer key), so this effect never refires for its own grant —
  // `photo.id` only changes on remount. The poster shows until then.
  // Callbacks must be stable (useCallback) so navigation never re-opens.
  useEffect(() => {
    if (!needsStreamLease(photo)) return undefined;
    onOpenVideoStream?.(photo.id);
    return () => {
      onCloseVideoStream?.(photo.id);
    };
    // Mount/unmount only by design; see above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [photo.id]);
  const sourceUri = photo.streamUrl ?? photo.mediaUri ?? '';
  useEffect(() => {
    if (!sourceUri) setFirstFrame(false);
  }, [sourceUri]);
  // The hook owns the native player and releases it on unmount; revocation
  // drops `streamUrl`, clearing `sourceUri` so playback tears down immediately.
  const player = useVideoPlayer(sourceUri, next => {
    next.loop = false;
    if (sourceUri.length > 0) next.play();
  });
  const label = formatFireTvPhotoLabel(photo.name, photo.takenAt);

  useEffect(() => () => {
    try {
      player.pause();
    } catch {
      // Best effort: the hook still releases the native player on unmount.
    }
  }, [player]);

  const pokeHud = useCallback(() => setActivity(value => value + 1), []);

  const toggle = useCallback(() => {
    if (player.playing) player.pause();
    else player.play();
    setPlaying(player.playing);
    pokeHud();
  }, [player, pokeHud]);
  const play = useCallback(() => {
    player.play();
    setPlaying(true);
    pokeHud();
  }, [player, pokeHud]);
  const pause = useCallback(() => {
    player.pause();
    setPlaying(false);
    pokeHud();
  }, [player, pokeHud]);
  const seekBy = useCallback((seconds: number) => {
    const duration = player.duration;
    const target = player.currentTime + seconds;
    player.currentTime = Number.isFinite(duration) && duration > 0
      ? Math.min(Math.max(0, target), duration)
      : Math.max(0, target);
    pokeHud();
  }, [player, pokeHud]);

  useEffect(() => {
    controlsRef.current = {toggle, play, pause, seekBy};
    return () => {
      controlsRef.current = null;
    };
  }, [controlsRef, toggle, play, pause, seekBy]);

  useEffect(() => {
    hudOpacity.stopAnimation();
    hudOpacity.setValue(1);
    const timer = setTimeout(() => {
      Animated.timing(hudOpacity, {
        toValue: 0,
        duration: 350,
        useNativeDriver: true,
      }).start();
    }, VIEWER_HUD_TIMEOUT_MS);
    return () => {
      clearTimeout(timer);
      hudOpacity.stopAnimation();
    };
  }, [hudOpacity, hudPulse, activity, photo.id, playing]);

  return <View style={styles.viewer} accessibilityRole="button" accessibilityLabel={`${label}. Video ${index + 1} of ${count}. ${playing ? 'Playing' : 'Paused'}. Use left and right to seek, play-pause to ${playing ? 'pause' : 'play'}, Back for gallery.`}>
    {!firstFrame && photo.thumbnailUri && <Image
      source={{uri: photo.thumbnailUri}}
      resizeMode="contain"
      style={StyleSheet.absoluteFill}
    />}
    {!firstFrame && !photo.thumbnailUri && <View style={styles.viewerMessage}><ActivityIndicator color={fireTvColors.accentBright} size="large" /><Text style={[styles.muted, {fontSize: 17 * scale, marginTop: 16 * scale}]}>Loading video…</Text></View>}
    <VideoView
      player={player}
      contentFit="contain"
      nativeControls={false}
      style={StyleSheet.absoluteFill}
      onFirstFrameRender={() => setFirstFrame(true)}
    />
    <Animated.View pointerEvents="none" style={{opacity: hudOpacity, position: 'absolute', top: safeTop, right: safeX, paddingHorizontal: 10 * scale, paddingVertical: 4 * scale, borderRadius: 999, backgroundColor: '#09111b99'}}>
      <Text style={{fontSize: 10 * scale, color: fireTvColors.accentText, fontWeight: '600', letterSpacing: 0.8 * scale}}>{playing ? 'VIDEO' : 'PAUSED'}</Text>
    </Animated.View>
    <Animated.View pointerEvents="none" style={{opacity: hudOpacity, position: 'absolute', left: safeX, right: safeX, bottom: safeBottom, alignItems: 'center'}}>
      <View style={{flexDirection: 'row', alignItems: 'center', gap: 10 * scale, backgroundColor: '#09111b99', paddingHorizontal: 14 * scale, paddingVertical: 6 * scale, borderRadius: 999, maxWidth: '80%'}}>
        <Text numberOfLines={1} style={{color: '#e8eeeb', fontSize: 13 * scale, fontWeight: '500', flexShrink: 1}}>{label}</Text>
        <Text style={{color: '#9eafb9', fontSize: 12 * scale}}>·</Text>
        <Text style={{color: '#b4c1c9', fontSize: 12 * scale}}>{index + 1} / {count}</Text>
      </View>
    </Animated.View>
  </View>;
}

function PhotoViewer({photo, index, count, playing, hudPulse, scale, safeX, safeTop, safeBottom, onToggle}: {
  photo: FirePhoto;
  index: number;
  count: number;
  playing: boolean;
  hudPulse: number;
  scale: number;
  safeX: number;
  safeTop: number;
  safeBottom: number;
  onToggle: () => void;
}) {
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const [hdFailed, setHdFailed] = useState(false);
  const hudOpacity = useRef(new Animated.Value(1)).current;
  const openable = canShowPhoto(photo);
  const showHd = openable && hasHdMedia(photo) && !hdFailed;
  // Progressive fullscreen: HD when cached, otherwise the thumbnail immediately
  // behind a subtle PREVIEW pill — never a dead-end screen while HD syncs or is over budget.
  const uri = showHd ? photo.mediaUri : photo.thumbnailUri;
  const label = formatFireTvPhotoLabel(photo.name, photo.takenAt);

  useEffect(() => {
    hudOpacity.stopAnimation();
    hudOpacity.setValue(1);
    const timer = setTimeout(() => {
      Animated.timing(hudOpacity, {
        toValue: 0,
        duration: 350,
        useNativeDriver: true,
      }).start();
    }, VIEWER_HUD_TIMEOUT_MS);
    return () => {
      clearTimeout(timer);
      hudOpacity.stopAnimation();
    };
  }, [hudOpacity, hudPulse, photo.id, playing]);

  return <Pressable
    style={styles.viewer}
    hasTVPreferredFocus
    accessibilityRole="button"
    accessibilityLabel={`${label}. ${index + 1} of ${count}. ${playing ? 'Pause' : 'Start'} slideshow. Use left and right to browse, Back for gallery.`}
    onPress={onToggle}>
    {openable && !failed && <Image
      source={{uri}}
      resizeMode="contain"
      style={StyleSheet.absoluteFill}
      onLoad={() => setLoaded(true)}
      onError={() => {
        if (showHd && photo.thumbnailUri) setHdFailed(true);
        else setFailed(true);
      }}
    />}
    {openable && !loaded && !failed && <View style={styles.viewerMessage}><ActivityIndicator color={fireTvColors.accentBright} size="large" /><Text style={[styles.muted, {fontSize: 17 * scale, marginTop: 16 * scale}]}>Loading photo…</Text></View>}
    {openable && !showHd && !failed && <Animated.View pointerEvents="none" style={{opacity: hudOpacity, position: 'absolute', top: safeTop, right: safeX, paddingHorizontal: 10 * scale, paddingVertical: 4 * scale, borderRadius: 999, backgroundColor: '#09111b99'}}>
      <Text style={{fontSize: 10 * scale, color: '#ffd76a', fontWeight: '600', letterSpacing: 0.8 * scale}}>{isVideo(photo) ? 'VIDEO · WAITING FOR SYNC' : 'PREVIEW'}</Text>
    </Animated.View>}
    {(!openable || failed) && <View style={styles.viewerMessage}>
      <Text style={{color: '#f2f5f3', fontSize: 30 * scale, fontWeight: '600'}}>{isVideo(photo) ? 'Video playback unavailable' : 'Photo unavailable'}</Text>
      <Text style={{color: '#b4c1c9', fontSize: 17 * scale, marginTop: 12 * scale, textAlign: 'center'}}>{isVideo(photo) ? (photo.streamFailed ? 'This video could not be streamed. Try again.' : 'This video has not synced to this TV yet.') : failed ? 'This image could not be opened. Try another photo.' : 'The original image is not available on this TV yet.'}</Text>
    </View>}
    <Animated.View pointerEvents="none" style={{opacity: hudOpacity, position: 'absolute', left: safeX, right: safeX, bottom: safeBottom, alignItems: 'center'}}>
      <View style={{flexDirection: 'row', alignItems: 'center', gap: 10 * scale, backgroundColor: '#09111b99', paddingHorizontal: 14 * scale, paddingVertical: 6 * scale, borderRadius: 999, maxWidth: '80%'}}>
        <Text numberOfLines={1} style={{color: '#e8eeeb', fontSize: 13 * scale, fontWeight: '500', flexShrink: 1}}>{label}</Text>
        <Text style={{color: '#9eafb9', fontSize: 12 * scale}}>·</Text>
        <Text style={{color: '#b4c1c9', fontSize: 12 * scale}}>{index + 1} / {count}</Text>
        {playing && <>
          <Text style={{color: '#9eafb9', fontSize: 12 * scale}}>·</Text>
          <Text style={{color: fireTvColors.accentText, fontSize: 12 * scale, fontWeight: '600'}}>Slideshow</Text>
        </>}
      </View>
    </Animated.View>
  </Pressable>;
}

function formatBytes(value: number): string {
  if (!Number.isFinite(value) || value < 0) return '0 KB';
  if (value >= 1024 * 1024) return `${Math.round(value / (1024 * 1024))} MB`;
  return `${Math.max(1, Math.round(value / 1024))} KB`;
}

function formatKeyFingerprint(hex: string): string {
  const clean = hex.trim();
  if (clean.length <= 16) return clean || 'unknown';
  return `${clean.slice(0, 8)}…${clean.slice(-8)}`;
}

export function FireTvApp({status, booting = false, startupStage, startupProgress, error, photos, collections = [], usbVolumes = [], voice, peers = [], peerSync = [], deviceName, pairingUrl, pairingBusy, pairingFinishing, pairingConnected, pairingError, pairingKeyMismatch, syncActivity, cacheStats, liveCast, liveFeeds, galleryLive, onPair, onClosePairing, onRespondKeyMismatch, onRetry, onTouchPhoto, onOpenVideoStream, onCloseVideoStream, onAcceptLiveCast, onRejectLiveCast, onStopLiveFeed, onStopLiveCast, onActivateLiveFeed, onDeactivateLiveFeed, onDismissLiveFeed, onUpdateLiveFeedConfig, onSetVisibleLiveFeeds, onRefreshLiveSources, onSetLiveAudience, onOpenVoice, onCloseVoice, onGrantVoiceConsent, onOpenVoiceSettings, onRescanUsb, onToggleCollectionDemand, onSetPeerDemandPolicy}: FireTvAppProps) {
  const {width, height} = useWindowDimensions();
  const metrics = useMemo(() => computeFireTvViewportMetrics(width, height), [width, height]);
  const galleryMetrics = useMemo(() => computeFireTvGalleryCardMetrics(width, height), [width, height]);
  const {scale, safeX, safeTop, safeBottom, headerHeight, headerMarginBottom, footerHeight, footerMarginTop, gap, gridPadY, tileWidth, imageHeight, captionHeight, tileHeight, rowStep, gridViewportHeight} = metrics;
  const nowLiveFeeds = galleryLive?.now ?? [];
  const availableLiveFeeds = galleryLive?.available ?? [];
  const showLiveStrip = nowLiveFeeds.length > 0 || availableLiveFeeds.length > 0;
  const liveStripHeight = showLiveStrip ? Math.round(90 * scale) : 0;
  const effectiveGridViewportHeight = Math.max(Math.round(140 * scale), gridViewportHeight - liveStripHeight);

  const listRef = useRef<FlatList<FirePhoto>>(null);
  const galleryListRef = useRef<FlatList<FireGalleryCard>>(null);
  const headerScrollRef = useRef<ScrollView>(null);
  const headerScrollOffsetRef = useRef(0);
  const headerViewportWidthRef = useRef(0);
  const headerContentWidthRef = useRef(0);
  const headerItemLayoutsRef = useRef<Partial<Record<FireTvHeaderItemId, {x: number; width: number}>>>({});
  const headerFocusHandlesRef = useRef<Record<string, number>>({});
  const headerRefSettersRef = useRef<Record<string, (node: View | null) => void>>({});
  const videoControls = useRef<VideoControls | null>(null);
  const lastFocusedRowRef = useRef<number>(-1);
  const lastGalleryRowRef = useRef<number>(-1);
  const [headerFocusHandles, setHeaderFocusHandles] = useState<Record<string, number>>({});
  const [headerOverflow, setHeaderOverflow] = useState<{left: boolean; right: boolean}>({left: false, right: false});
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [lastSelectedId, setLastSelectedId] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [hudPulse, setHudPulse] = useState(0);
  const [pairingOpen, setPairingOpen] = useState(false);
  const [syncMenuOpen, setSyncMenuOpen] = useState(false);
  const [activeGalleryId, setActiveGalleryId] = useState<string | null>(null);
  const [lastGalleryId, setLastGalleryId] = useState<string | null>(null);
  const [inGalleryFavoritesOnly, setInGalleryFavoritesOnly] = useState(false);
  const connectedPeers = useMemo(() => peers.filter(peer => peer.connected), [peers]);
  const primaryPeer = connectedPeers[0] ?? peers[0];
  const usbCollections = useMemo(() => collections.filter(col => col.source === 'usb'), [collections]);
  const availableSupplyCount = useMemo(
    () => peerSync.reduce((sum, peer) => sum + peer.items.filter(item => item.demandState === 'available').length, 0),
    [peerSync],
  );
  const allFavorites = useMemo(() => photos.filter(photo => photo.favorite === true), [photos]);
  const hasMultipleGalleries = collections.length > 1;
  const galleryCards = useMemo(
    () => (hasMultipleGalleries ? buildGalleryCards(photos, collections) : []),
    [collections, hasMultipleGalleries, photos],
  );

  useEffect(() => {
    if (activeGalleryId === null) return;
    if (activeGalleryId === FAVORITES_GALLERY_ID && allFavorites.length === 0) {
      setActiveGalleryId(null);
      setInGalleryFavoritesOnly(false);
    } else if (
      activeGalleryId !== ALL_GALLERY_ID
      && activeGalleryId !== FAVORITES_GALLERY_ID
      && !collections.some(c => c.id === activeGalleryId)
    ) {
      setActiveGalleryId(null);
      setInGalleryFavoritesOnly(false);
    }
  }, [activeGalleryId, allFavorites.length, collections]);

  const showGalleriesHome = photos.length > 0 && hasMultipleGalleries && activeGalleryId === null;
  const effectiveGalleryId = activeGalleryId
    ?? (collections.length === 1 ? collections[0].id : ALL_GALLERY_ID);
  const activeCollection = useMemo(
    () => collections.find(c => c.id === effectiveGalleryId),
    [collections, effectiveGalleryId],
  );
  const galleryPhotos = useMemo(
    () => (showGalleriesHome ? photos : filterPhotosForGallery(photos, effectiveGalleryId)),
    [effectiveGalleryId, photos, showGalleriesHome],
  );
  const galleryFavorites = useMemo(
    () => galleryPhotos.filter(photo => photo.favorite === true),
    [galleryPhotos],
  );
  useEffect(() => {
    if (inGalleryFavoritesOnly && galleryFavorites.length === 0) {
      setInGalleryFavoritesOnly(false);
    }
  }, [galleryFavorites.length, inGalleryFavoritesOnly]);

  const visible = useMemo(() => {
    if (showGalleriesHome) return photos;
    if (inGalleryFavoritesOnly && effectiveGalleryId !== FAVORITES_GALLERY_ID && galleryFavorites.length > 0) {
      return galleryFavorites;
    }
    return galleryPhotos;
  }, [effectiveGalleryId, galleryFavorites, galleryPhotos, inGalleryFavoritesOnly, photos, showGalleriesHome]);

  const activeGalleryTitle = useMemo(() => {
    if (inGalleryFavoritesOnly && effectiveGalleryId !== FAVORITES_GALLERY_ID) {
      return activeCollection ? `${activeCollection.name} · Favorites` : 'Favorites';
    }
    if (effectiveGalleryId === FAVORITES_GALLERY_ID) return 'Favorites';
    if (effectiveGalleryId === ALL_GALLERY_ID) return hasMultipleGalleries ? 'All Photos' : 'Your gallery';
    return activeCollection?.name ?? 'Your gallery';
  }, [activeCollection, effectiveGalleryId, hasMultipleGalleries, inGalleryFavoritesOnly]);

  const activeGalleryMeta = useMemo(
    () => (effectiveGalleryId === ALL_GALLERY_ID || effectiveGalleryId === FAVORITES_GALLERY_ID
      ? undefined
      : formatActiveGalleryMeta(activeCollection, collections)),
    [activeCollection, collections, effectiveGalleryId],
  );

  const showVoice = Boolean(voice?.open);
  const totalRows = Math.ceil(visible.length / TV_COLUMNS);
  const totalGalleryRows = Math.ceil(galleryCards.length / TV_GALLERY_COLUMNS);
  const selectedIndex = visible.findIndex(photo => photo.id === selectedId);
  const selected = selectedIndex >= 0 ? visible[selectedIndex] : undefined;
  const restoredIndex = Math.max(0, visible.findIndex(photo => photo.id === lastSelectedId));
  const restoredGalleryIndex = Math.max(0, galleryCards.findIndex(card => card.id === lastGalleryId));
  // Slideshow prefers cached HD photos; when none have arrived yet it falls
  // back to progressive thumbnails instead of an empty dead end. Videos never
  // auto-advance: they play on demand in the video viewer.
  const hdPhotos = useMemo(() => visible.filter(photo => isImage(photo) && hasHdMedia(photo) && canShowPhoto(photo)), [visible]);
  const openablePhotos = useMemo(() => visible.filter(photo => isImage(photo) && canShowPhoto(photo)), [visible]);
  const playable = hdPhotos.length > 0 ? hdPhotos : openablePhotos;
  const showPairing = pairingOpen || pairingBusy || Boolean(pairingUrl) || Boolean(pairingConnected) || Boolean(pairingKeyMismatch);

  const closeViewer = useCallback(() => {setLastSelectedId(selectedId); setSelectedId(null); setPlaying(false);}, [selectedId]);
  const openGallery = useCallback((id: string) => {
    setLastGalleryId(id);
    setActiveGalleryId(id);
    setInGalleryFavoritesOnly(false);
    setLastSelectedId(null);
    lastFocusedRowRef.current = -1;
  }, []);
  const returnToGalleries = useCallback(() => {
    if (activeGalleryId) setLastGalleryId(activeGalleryId);
    setActiveGalleryId(null);
    setInGalleryFavoritesOnly(false);
    setPlaying(false);
    lastGalleryRowRef.current = -1;
  }, [activeGalleryId]);
  const closePairing = useCallback(() => {setPairingOpen(false); onClosePairing();}, [onClosePairing]);
  const openPairing = useCallback(() => {setSyncMenuOpen(false); setPairingOpen(true); setPlaying(false); onPair();}, [onPair]);
  const openSyncMenu = useCallback(() => {setPlaying(false); setSyncMenuOpen(true);}, []);
  const closeSyncMenu = useCallback(() => {setSyncMenuOpen(false);}, []);
  const openVoiceModal = useCallback(() => {
    setPlaying(false);
    onOpenVoice?.({
      ...(selectedId ? {photoId: selectedId} : {}),
      ...(!showGalleriesHome && activeCollection ? {collectionId: activeCollection.id} : {}),
    });
  }, [activeCollection, onOpenVoice, selectedId, showGalleriesHome]);
  const closeVoiceModal = useCallback(() => {
    onCloseVoice?.();
  }, [onCloseVoice]);
  const openPhoto = useCallback((id: string) => {setLastSelectedId(id); setSelectedId(id); setPlaying(false); onTouchPhoto?.(id);}, [onTouchPhoto]);
  const toggleSlideshow = useCallback(() => {
    if (playable.length === 0) return;
    if (playing) {setPlaying(false); return;}
    if (!selected || !canShowPhoto(selected)) setSelectedId(playable[0].id);
    setPlaying(true);
  }, [playable, playing, selected]);

  const handleFocusRow = useCallback((rowIndex: number) => {
    if (rowIndex === lastFocusedRowRef.current || totalRows <= 2) {
      lastFocusedRowRef.current = rowIndex;
      return;
    }
    lastFocusedRowRef.current = rowIndex;
    const contentHeight = gridPadY * 2 + totalRows * tileHeight + Math.max(0, totalRows - 1) * gap;
    const maxOffset = Math.max(0, contentHeight - effectiveGridViewportHeight);
    let targetOffset: number;
    if (rowIndex <= 0) {
      targetOffset = 0;
    } else if (rowIndex >= totalRows - 1) {
      targetOffset = maxOffset;
    } else {
      const rowTop = gridPadY + rowIndex * rowStep;
      const centeredOffset = rowTop - Math.floor((effectiveGridViewportHeight - tileHeight) / 2);
      targetOffset = Math.max(0, Math.min(maxOffset, centeredOffset));
    }
    // Defer one animation frame so our centered offset runs cleanly after Android TV's
    // native focus requestChildRectangleOnScreen instead of fighting it on the same frame.
    requestAnimationFrame(() => {
      listRef.current?.scrollToOffset({offset: targetOffset, animated: true});
    });
  }, [effectiveGridViewportHeight, gap, gridPadY, rowStep, tileHeight, totalRows]);

  const handleFocusGalleryRow = useCallback((rowIndex: number) => {
    if (rowIndex === lastGalleryRowRef.current || totalGalleryRows <= 2) {
      lastGalleryRowRef.current = rowIndex;
      return;
    }
    lastGalleryRowRef.current = rowIndex;
    const {gridPadY: gPadY, cardHeight, gap: gGap, rowStep: gRowStep} = galleryMetrics;
    const contentHeight = gPadY * 2 + totalGalleryRows * cardHeight + Math.max(0, totalGalleryRows - 1) * gGap;
    const maxOffset = Math.max(0, contentHeight - effectiveGridViewportHeight);
    let targetOffset: number;
    if (rowIndex <= 0) {
      targetOffset = 0;
    } else if (rowIndex >= totalGalleryRows - 1) {
      targetOffset = maxOffset;
    } else {
      const rowTop = gPadY + rowIndex * gRowStep;
      const centeredOffset = rowTop - Math.floor((effectiveGridViewportHeight - cardHeight) / 2);
      targetOffset = Math.max(0, Math.min(maxOffset, centeredOffset));
    }
    requestAnimationFrame(() => {
      galleryListRef.current?.scrollToOffset({offset: targetOffset, animated: true});
    });
  }, [effectiveGridViewportHeight, galleryMetrics, totalGalleryRows]);

  const handleScrollToIndexFailed = useCallback((info: {index: number}) => {
    const offset = Math.max(0, gridPadY + info.index * rowStep);
    listRef.current?.scrollToOffset({offset, animated: true});
  }, [gridPadY, rowStep]);

  const handleGalleryScrollToIndexFailed = useCallback((info: {index: number}) => {
    const offset = Math.max(0, galleryMetrics.gridPadY + info.index * galleryMetrics.rowStep);
    galleryListRef.current?.scrollToOffset({offset, animated: true});
  }, [galleryMetrics.gridPadY, galleryMetrics.rowStep]);

  const rowSeparator = useCallback(() => <View style={{height: gap}} />, [gap]);
  const galleryRowSeparator = useCallback(() => <View style={{height: galleryMetrics.gap}} />, [galleryMetrics.gap]);

  const getItemLayout = useCallback((_: ArrayLike<FirePhoto> | null | undefined, row: number) => ({
    length: tileHeight,
    offset: gridPadY + row * rowStep,
    index: row,
  }), [gridPadY, rowStep, tileHeight]);

  const getGalleryItemLayout = useCallback((_: ArrayLike<FireGalleryCard> | null | undefined, row: number) => ({
    length: galleryMetrics.cardHeight,
    offset: galleryMetrics.gridPadY + row * galleryMetrics.rowStep,
    index: row,
  }), [galleryMetrics.cardHeight, galleryMetrics.gridPadY, galleryMetrics.rowStep]);

  const renderTile = useCallback(({item, index}: {item: FirePhoto; index: number}) => (
    <PhotoTile
      photo={item}
      rowIndex={Math.floor(index / TV_COLUMNS)}
      width={tileWidth}
      imageHeight={imageHeight}
      captionHeight={captionHeight}
      scale={scale}
      preferred={index === restoredIndex}
      onPressPhoto={openPhoto}
      onFocusRow={handleFocusRow}
    />
  ), [captionHeight, handleFocusRow, imageHeight, openPhoto, restoredIndex, scale, tileWidth]);

  const renderGalleryCard = useCallback(({item, index}: {item: FireGalleryCard; index: number}) => (
    <GalleryCard
      card={item}
      rowIndex={Math.floor(index / TV_GALLERY_COLUMNS)}
      width={galleryMetrics.cardWidth}
      coverHeight={galleryMetrics.coverHeight}
      footerHeight={galleryMetrics.footerHeight}
      scale={scale}
      preferred={index === restoredGalleryIndex}
      onPressCard={openGallery}
      onFocusRow={handleFocusGalleryRow}
    />
  ), [galleryMetrics.cardWidth, galleryMetrics.coverHeight, galleryMetrics.footerHeight, handleFocusGalleryRow, openGallery, restoredGalleryIndex, scale]);

  useEffect(() => {
    if (pairingConnected && photos.length > 0) {
      closePairing();
    }
  }, [pairingConnected, photos.length, closePairing]);

  useEffect(() => {
    if (selectedId !== null && !selected) closeViewer();
  }, [selectedId, selected, closeViewer]);

  const [focusedFeedId, setFocusedFeedId] = useState<string | null>(null);
  const [infoFeedId, setInfoFeedId] = useState<string | null>(null);
  const [liveViewerOpen, setLiveViewerOpen] = useState(false);
  const hadLiveFeedsRef = useRef(false);
  const effectiveLiveFeeds = useMemo(
    () => (liveFeeds && liveFeeds.length > 0 ? liveFeeds : (liveCast ? [liveCast] : [])),
    [liveCast, liveFeeds],
  );
  // Pending `supply:` watches in `Now` (waiting for peer WebRTC offer) surface directly in
  // `LiveCastView` so clicking "Watch Live" shows an immediate fullscreen connecting screen.
  const pendingSupplyCastFeeds = useMemo<FireTvLiveCastState[]>(() => {
    const now = galleryLive?.now ?? [];
    return now
      .filter(feed => feed.feedId.startsWith('supply:'))
      .map(feed => ({
        sessionId: feed.feedId,
        streamId: feed.streamId,
        ...(feed.ownerPeerId ? {peerPersonId: feed.ownerPeerId} : {}),
        peerInstanceId: feed.ownerPeerId ?? feed.feedId,
        peerName: feed.ownerPeerName || feed.title,
        phase: feed.phase === 'error' ? 'error' : 'connecting',
        schema: feed.capabilities.mediaKinds === 'av' ? 'media/av' : 'video/camera',
        transportKind: feed.sourceKind === 'lan-esp32-quicvc' ? 'direct-quicvc' : 'webrtc-live-cast',
        ...(feed.resolutionLabel ? {resolution: feed.resolutionLabel} : {}),
        ...(feed.fps ? {fps: feed.fps} : {}),
        ...(feed.error ? {error: feed.error} : {}),
      }));
  }, [galleryLive?.now]);
  const viewerLiveFeeds = useMemo(
    () => [...effectiveLiveFeeds, ...pendingSupplyCastFeeds],
    [effectiveLiveFeeds, pendingSupplyCastFeeds],
  );
  const activeCastFeeds = useMemo(
    () => viewerLiveFeeds.filter(feed => feed.phase !== 'offered'),
    [viewerLiveFeeds],
  );
  const incomingCastOffer = useMemo(
    () => effectiveLiveFeeds.find(feed => feed.phase === 'offered'),
    [effectiveLiveFeeds],
  );
  const infoFeed = useMemo(
    () => (infoFeedId ? galleryLive?.feeds.find(feed => feed.feedId === infoFeedId) ?? null : null),
    [galleryLive?.feeds, infoFeedId],
  );
  const hasLiveFeeds = activeCastFeeds.length > 0;
  const showLiveViewer = (liveViewerOpen && hasLiveFeeds) || Boolean(incomingCastOffer && !infoFeed);

  const handleSelectAvailableLiveFeed = useCallback((feed: FotosLiveFeed) => {
    setPlaying(false);
    setInfoFeedId(feed.feedId);
  }, []);

  const handleSelectNowLiveFeed = useCallback((feed: FotosLiveFeed) => {
    setPlaying(false);
    if (feed.sourceKind === 'local-microphone') {
      openVoiceModal();
      return;
    }
    if (feed.feedId.startsWith('supply:')) {
      setFocusedFeedId(feed.feedId);
      setLiveViewerOpen(true);
      return;
    }
    const matchingCast = activeCastFeeds.find(candidate =>
      `webrtc:${candidate.sessionId}` === feed.feedId
      || `esp32:${candidate.feedId || candidate.peerInstanceId || candidate.sessionId}` === feed.feedId,
    );
    setFocusedFeedId(matchingCast?.sessionId ?? null);
    setLiveViewerOpen(true);
  }, [activeCastFeeds, openVoiceModal]);

  useEffect(() => {
    if (hasLiveFeeds) {
      hadLiveFeedsRef.current = true;
      return;
    }
    if (hadLiveFeedsRef.current && liveViewerOpen) {
      hadLiveFeedsRef.current = false;
      setLiveViewerOpen(false);
    }
  }, [hasLiveFeeds, liveViewerOpen]);

  useEffect(() => {
    if (!focusedFeedId) return;
    if (!viewerLiveFeeds.some(f => f.sessionId === focusedFeedId)) {
      setFocusedFeedId(null);
    }
  }, [viewerLiveFeeds, focusedFeedId]);

  useEffect(() => {
    if (!playing || showPairing || showVoice || syncMenuOpen || showLiveViewer || Boolean(infoFeed) || !selected || playable.length < 2) return;
    const timeout = setTimeout(() => {
      const next = adjacentPhotoId(playable, selected.id, 1, true);
      if (next) {
        setSelectedId(next);
        setLastSelectedId(next);
        onTouchPhoto?.(next);
      }
    }, SLIDE_DURATION_MS);
    return () => clearTimeout(timeout);
  }, [playing, showPairing, showVoice, selected, playable, onTouchPhoto]);

  useEffect(() => {
    if (!showVoice || voice?.permissionGranted) return;
    const sub = AppState.addEventListener('change', nextState => {
      if (nextState === 'active') {
        openVoiceModal();
      }
    });
    return () => sub.remove();
  }, [openVoiceModal, showVoice, voice?.permissionGranted]);

  useEffect(() => {
    const handler = BackHandler.addEventListener('hardwareBackPress', () => {
      if (infoFeed) {
        setInfoFeedId(null);
        return true;
      }
      if (showLiveViewer) {
        if (incomingCastOffer && !hasLiveFeeds) {
          onRejectLiveCast?.(incomingCastOffer.sessionId);
          return true;
        }
        if (focusedFeedId && activeCastFeeds.length > 1) {
          setFocusedFeedId(null);
          return true;
        }
        // Stop active live streams on Back so Fire TV releases MediaCodec/AudioTrack
        // and clears remote watch demand instead of leaking decoders in background.
        setFocusedFeedId(null);
        setLiveViewerOpen(false);
        onStopLiveCast?.();
        return true;
      }
      if (showVoice) {closeVoiceModal(); return true;}
      if (syncMenuOpen) {closeSyncMenu(); return true;}
      if (showPairing) {closePairing(); return true;}
      if (selectedId !== null) {closeViewer(); return true;}
      if (hasMultipleGalleries && activeGalleryId !== null) {returnToGalleries(); return true;}
      return false;
    });
    return () => handler.remove();
  }, [activeCastFeeds, activeGalleryId, closePairing, closeSyncMenu, closeViewer, closeVoiceModal, focusedFeedId, hasLiveFeeds, hasMultipleGalleries, incomingCastOffer, infoFeed, onRejectLiveCast, onStopLiveCast, returnToGalleries, selectedId, showLiveViewer, showPairing, showVoice, syncMenuOpen]);

  const pulseHud = useCallback(() => setHudPulse(value => value + 1), []);
  // Stable across renders so the viewer's mount-only lease effect never refires.
  const openVideoStream = useCallback((id: string) => {
    onOpenVideoStream?.(id);
  }, [onOpenVideoStream]);
  const closeVideoStream = useCallback((id: string) => {
    onCloseVideoStream?.(id);
  }, [onCloseVideoStream]);

  useTVEventHandler(event => {
    if (showPairing || showVoice || syncMenuOpen || Boolean(infoFeed)) return;
    if (showLiveViewer) {
      if (activeCastFeeds.some(f => f.phase === 'live')) pulseHud();
      return;
    }
    const action = resolveTvRemoteAction(event);
    if (!action) return;
    // An open playable video owns every transport key: D-pad left/right and
    // rewind/fast-forward seek, play/pause toggles playback, up/down shows
    // the HUD. Back still closes the viewer via the hardware back handler.
    if (selected && canStreamVideo(selected)) {
      if (action === 'toggleSlideshow') { videoControls.current?.toggle(); return; }
      if (action === 'playSlideshow') { videoControls.current?.play(); return; }
      if (action === 'pauseSlideshow') { videoControls.current?.pause(); return; }
      if (action === 'previous' || action === 'seekBackward') { videoControls.current?.seekBy(-VIDEO_SEEK_SECONDS); pulseHud(); return; }
      if (action === 'next' || action === 'seekForward') { videoControls.current?.seekBy(VIDEO_SEEK_SECONDS); pulseHud(); return; }
      if (action === 'showHud') { pulseHud(); return; }
      return;
    }
    if (action === 'toggleSlideshow') {toggleSlideshow(); return;}
    if (action === 'playSlideshow') {
      if (!playing && playable.length > 0) {
        if (!selected || !canShowPhoto(selected)) setSelectedId(playable[0].id);
        setPlaying(true);
      }
      return;
    }
    if (action === 'pauseSlideshow') {setPlaying(false); return;}
    if (!selected) return;
    if (action === 'showHud') {
      pulseHud();
      return;
    }
    const direction = resolveStillPhotoDirection(action);
    if (!direction) return;
    setPlaying(false);
    const id = adjacentPhotoId(visible, selected.id, direction);
    if (id) {
      setSelectedId(id);
      setLastSelectedId(id);
      onTouchPhoto?.(id);
    }
  });

  const peerStatusLabel = connectedPeers.length > 0
    ? (connectedPeers.length === 1 ? `Connected · ${connectedPeers[0].name}` : `Connected · ${connectedPeers.length} devices`)
    : (peers.length === 1 ? `Paired · ${peers[0].name}` : `Paired · ${peers.length} devices`);

  const showBackButton = !showGalleriesHome && hasMultipleGalleries && photos.length > 0;
  const showRescanUsb = Boolean(
    onRescanUsb
    && usbVolumes.length > 0
    && (showGalleriesHome || !hasMultipleGalleries || activeCollection?.source === 'usb'),
  );
  const usableHeaderWidth = Math.max(320 * scale, width - 2 * safeX);
  const headerTitleMaxWidth = useMemo(
    () => computeFireTvHeaderTitleMaxWidth({
      usableWidth: usableHeaderWidth,
      hasBackButton: showBackButton,
      hasPhotos: photos.length > 0,
      scale,
    }),
    [photos.length, scale, showBackButton, usableHeaderWidth],
  );

  const headerItems = useMemo(
    () => buildFireTvHeaderItems({
      status,
      booting,
      syncActive: Boolean(syncActivity?.active),
      photosCount: photos.length,
      playableCount: playable.length,
      peersCount: peers.length,
      showGalleriesHome,
      galleryFavoritesCount: galleryFavorites.length,
      isFavoritesGallery: effectiveGalleryId === FAVORITES_GALLERY_ID,
      hasVoice: Boolean(onOpenVoice),
      showRescanUsb,
    }),
    [
      booting,
      effectiveGalleryId,
      galleryFavorites.length,
      onOpenVoice,
      peers.length,
      photos.length,
      playable.length,
      showGalleriesHome,
      showRescanUsb,
      status,
      syncActivity?.active,
    ],
  );

  const focusableStripIds = useMemo(
    () => headerItems.filter(item => item.focusable).map(item => item.id),
    [headerItems],
  );
  const focusableHeaderKeys = useMemo(
    () => (showBackButton ? ['back', ...focusableStripIds] : focusableStripIds),
    [focusableStripIds, showBackButton],
  );

  const registerHeaderHandle = useCallback((key: string, node: View | null) => {
    const prev = headerFocusHandlesRef.current[key];
    const next = node ? findNodeHandle(node) : null;
    if (typeof next === 'number') {
      if (prev === next) return;
      headerFocusHandlesRef.current[key] = next;
      setHeaderFocusHandles(current => (current[key] === next ? current : {...current, [key]: next}));
    } else if (prev !== undefined) {
      delete headerFocusHandlesRef.current[key];
      setHeaderFocusHandles(current => {
        if (!(key in current)) return current;
        const copy = {...current};
        delete copy[key];
        return copy;
      });
    }
  }, []);

  const getHeaderRefSetter = useCallback((key: string) => {
    let setter = headerRefSettersRef.current[key];
    if (!setter) {
      setter = (node: View | null) => registerHeaderHandle(key, node);
      headerRefSettersRef.current[key] = setter;
    }
    return setter;
  }, [registerHeaderHandle]);

  const headerFocusNeighbors = useMemo(() => {
    const neighbors: Record<string, {left?: number; right?: number}> = {};
    for (let i = 0; i < focusableHeaderKeys.length; i += 1) {
      const key = focusableHeaderKeys[i];
      const selfHandle = headerFocusHandles[key];
      const prevHandle = i > 0 ? headerFocusHandles[focusableHeaderKeys[i - 1]] : selfHandle;
      const nextHandle = i < focusableHeaderKeys.length - 1 ? headerFocusHandles[focusableHeaderKeys[i + 1]] : selfHandle;
      neighbors[key] = {
        ...(typeof prevHandle === 'number' ? {left: prevHandle} : {}),
        ...(typeof nextHandle === 'number' ? {right: nextHandle} : {}),
      };
    }
    return neighbors;
  }, [focusableHeaderKeys, headerFocusHandles]);

  const updateHeaderOverflow = useCallback(() => {
    const viewport = headerViewportWidthRef.current;
    const content = headerContentWidthRef.current;
    const offset = headerScrollOffsetRef.current;
    const threshold = 6 * scale;
    const maxOffset = Math.max(0, content - viewport);
    const left = maxOffset > threshold && offset > threshold;
    const right = maxOffset > threshold && maxOffset - offset > threshold;
    setHeaderOverflow(prev => (prev.left === left && prev.right === right ? prev : {left, right}));
  }, [scale]);

  const handleHeaderViewportLayout = useCallback((event: LayoutChangeEvent) => {
    headerViewportWidthRef.current = event.nativeEvent.layout.width;
    if (headerContentWidthRef.current <= headerViewportWidthRef.current && headerScrollOffsetRef.current > 0) {
      headerScrollOffsetRef.current = 0;
      headerScrollRef.current?.scrollTo({x: 0, y: 0, animated: false});
    }
    updateHeaderOverflow();
  }, [updateHeaderOverflow]);

  const handleHeaderContentSizeChange = useCallback((contentWidth: number) => {
    headerContentWidthRef.current = contentWidth;
    if (contentWidth <= headerViewportWidthRef.current && headerScrollOffsetRef.current > 0) {
      headerScrollOffsetRef.current = 0;
      headerScrollRef.current?.scrollTo({x: 0, y: 0, animated: false});
    }
    updateHeaderOverflow();
  }, [updateHeaderOverflow]);

  const handleHeaderScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    headerScrollOffsetRef.current = event.nativeEvent.contentOffset.x;
    updateHeaderOverflow();
  }, [updateHeaderOverflow]);

  const handleHeaderItemFocus = useCallback((id: FireTvHeaderItemId) => {
    const layout = headerItemLayoutsRef.current[id];
    if (!layout) return;
    const focusIndex = focusableStripIds.indexOf(id);
    const targetOffset = computeFireTvHeaderScrollOffset({
      itemX: layout.x,
      itemWidth: layout.width,
      currentOffset: headerScrollOffsetRef.current,
      viewportWidth: headerViewportWidthRef.current,
      contentWidth: headerContentWidthRef.current,
      edgePadding: 24 * scale,
      isFirst: focusIndex === 0,
      isLast: focusIndex >= 0 && focusIndex === focusableStripIds.length - 1,
    });
    if (Math.abs(targetOffset - headerScrollOffsetRef.current) < 1) return;
    // Defer one frame so our scroll target settles cleanly after Android TV's
    // native focus requestChildRectangleOnScreen instead of fighting it.
    requestAnimationFrame(() => {
      headerScrollOffsetRef.current = targetOffset;
      headerScrollRef.current?.scrollTo({x: targetOffset, y: 0, animated: true});
      updateHeaderOverflow();
    });
  }, [focusableStripIds, scale, updateHeaderOverflow]);

  useEffect(() => {
    headerScrollOffsetRef.current = 0;
    headerScrollRef.current?.scrollTo({x: 0, y: 0, animated: false});
    updateHeaderOverflow();
  }, [effectiveGalleryId, showGalleriesHome, updateHeaderOverflow]);

  const renderHeaderItem = (id: FireTvHeaderItemId) => {
    const neighbors = headerFocusNeighbors[id];
    const onItemLayout = (event: LayoutChangeEvent) => {
      headerItemLayoutsRef.current[id] = {
        x: event.nativeEvent.layout.x,
        width: event.nativeEvent.layout.width,
      };
    };
    const onItemFocus = () => handleHeaderItemFocus(id);

    switch (id) {
      case 'reconnect':
        return (
          <TvButton
            key={id}
            label="Reconnect"
            onPress={onRetry}
            compact
            scale={scale}
            buttonRef={getHeaderRefSetter(id)}
            onLayout={onItemLayout}
            onFocus={onItemFocus}
            nextFocusLeft={neighbors?.left}
            nextFocusRight={neighbors?.right}
          />
        );
      case 'slideshow':
        return (
          <TvButton
            key={id}
            label="Slideshow"
            onPress={toggleSlideshow}
            disabled={playable.length === 0}
            compact
            scale={scale}
            buttonRef={getHeaderRefSetter(id)}
            onLayout={onItemLayout}
            onFocus={onItemFocus}
            nextFocusLeft={neighbors?.left}
            nextFocusRight={neighbors?.right}
          />
        );
      case 'filter-all':
        return (
          <TvButton
            key={id}
            label="All"
            onPress={() => setInGalleryFavoritesOnly(false)}
            active={!inGalleryFavoritesOnly}
            compact
            scale={scale}
            buttonRef={getHeaderRefSetter(id)}
            onLayout={onItemLayout}
            onFocus={onItemFocus}
            nextFocusLeft={neighbors?.left}
            nextFocusRight={neighbors?.right}
          />
        );
      case 'filter-favorites':
        return (
          <TvButton
            key={id}
            label={`★ ${galleryFavorites.length}`}
            onPress={() => setInGalleryFavoritesOnly(true)}
            active={inGalleryFavoritesOnly}
            compact
            scale={scale}
            buttonRef={getHeaderRefSetter(id)}
            onLayout={onItemLayout}
            onFocus={onItemFocus}
            nextFocusLeft={neighbors?.left}
            nextFocusRight={neighbors?.right}
          />
        );
      case 'talk':
        return onOpenVoice ? (
          <TvButton
            key={id}
            label={voice?.state === 'speaking' ? 'Listening…' : 'Talk'}
            onPress={openVoiceModal}
            active={showVoice}
            disabled={status !== 'ready'}
            compact
            scale={scale}
            buttonRef={getHeaderRefSetter(id)}
            onLayout={onItemLayout}
            onFocus={onItemFocus}
            nextFocusLeft={neighbors?.left}
            nextFocusRight={neighbors?.right}
          />
        ) : null;
      case 'peer-status':
        return (
          <PeerStatusButton
            key={id}
            label={peerStatusLabel}
            connected={connectedPeers.length > 0}
            pendingCount={availableSupplyCount}
            disabled={status !== 'ready'}
            scale={scale}
            onPress={openSyncMenu}
            buttonRef={getHeaderRefSetter(id)}
            onLayout={onItemLayout}
            onFocus={onItemFocus}
            nextFocusLeft={neighbors?.left}
            nextFocusRight={neighbors?.right}
          />
        );
      case 'activity-status':
        return (
          <View
            key={id}
            onLayout={onItemLayout}
            style={{
              flexShrink: 0,
              flexDirection: 'row',
              alignItems: 'center',
              gap: 6 * scale,
              minHeight: 34 * scale,
              paddingHorizontal: 11 * scale,
              paddingVertical: 5 * scale,
              borderRadius: 999,
              backgroundColor: fireTvColors.accentSurfaceActive,
              borderWidth: scale,
              borderColor: fireTvColors.accentStrong,
            }}
          >
            <ActivityIndicator size="small" color={fireTvColors.accentBright} />
            <Text numberOfLines={1} style={{color: fireTvColors.accentOnTint, fontSize: 12 * scale, fontWeight: '600', maxWidth: 210 * scale}}>
              {syncActivity?.active
                ? (syncActivity.receivedCount > 0 ? `Syncing · ${syncActivity.receivedCount}` : 'Syncing…')
                : (startupStage || 'Verifying…')}
            </Text>
          </View>
        );
      case 'rescan-usb':
        return onRescanUsb ? (
          <TvButton
            key={id}
            label="Rescan USB"
            onPress={onRescanUsb}
            compact
            scale={scale}
            buttonRef={getHeaderRefSetter(id)}
            onLayout={onItemLayout}
            onFocus={onItemFocus}
            nextFocusLeft={neighbors?.left}
            nextFocusRight={neighbors?.right}
          />
        ) : null;
      case 'pair':
        return (
          <TvButton
            key={id}
            label={peers.length > 0 ? 'Pair device' : 'Pair a device'}
            onPress={openPairing}
            disabled={status !== 'ready'}
            preferred={status === 'ready' && photos.length === 0}
            compact
            scale={scale}
            buttonRef={getHeaderRefSetter(id)}
            onLayout={onItemLayout}
            onFocus={onItemFocus}
            nextFocusLeft={neighbors?.left}
            nextFocusRight={neighbors?.right}
          />
        );
    }
  };

  return <View style={[styles.root, {width, height}]}>
    <StatusBar hidden />
    {selected ? (shouldUseVideoViewer(selected) ? <VideoViewer
      key={`${selected.id}:${selected.mediaUri || ''}`}
      photo={selected}
      index={selectedIndex}
      count={visible.length}
      hudPulse={hudPulse}
      scale={scale}
      safeX={safeX}
      safeTop={safeTop}
      safeBottom={safeBottom}
      controlsRef={videoControls}
      onOpenVideoStream={openVideoStream}
      onCloseVideoStream={closeVideoStream}
    /> : <PhotoViewer
      key={`${selected.id}:${selected.mediaUri || ''}:${selected.thumbnailUri || ''}`}
      photo={selected}
      index={selectedIndex}
      count={visible.length}
      playing={playing}
      hudPulse={hudPulse}
      scale={scale}
      safeX={safeX}
      safeTop={safeTop}
      safeBottom={safeBottom}
      onToggle={toggleSlideshow}
    />) : <View style={{width, height, paddingHorizontal: safeX, paddingTop: safeTop, paddingBottom: safeBottom}}>
      <View style={{height: headerHeight, marginBottom: headerMarginBottom, flexDirection: 'row', alignItems: 'center', gap: 16 * scale}}>
        <View style={{flexDirection: 'row', alignItems: 'center', gap: 14 * scale, flexShrink: 0}}>
          {showBackButton && (
            <TvButton
              label="← Galleries"
              onPress={returnToGalleries}
              compact
              scale={scale}
              buttonRef={getHeaderRefSetter('back')}
              nextFocusLeft={headerFocusNeighbors.back?.left}
              nextFocusRight={headerFocusNeighbors.back?.right}
            />
          )}
          <View style={{flexShrink: 0, maxWidth: headerTitleMaxWidth}}>
            <Text numberOfLines={1} style={{color: fireTvColors.accentText, fontSize: 11 * scale, fontWeight: '700', letterSpacing: 2.2 * scale}}>
              {showGalleriesHome ? 'FOTOS / TV' : activeGalleryMeta ? `FOTOS / TV · ${activeGalleryMeta.toUpperCase()}` : 'FOTOS / TV'}
            </Text>
            <Text numberOfLines={1} style={{color: '#f1f5f1', fontSize: 22 * scale, fontWeight: '600', marginTop: 2 * scale}}>
              {photos.length > 0
                ? showGalleriesHome
                  ? <>Galleries<Text style={{color: '#8c9ca7', fontWeight: '400'}}> · {collections.length}</Text></>
                  : <>{activeGalleryTitle}<Text style={{color: '#8c9ca7', fontWeight: '400'}}> · {visible.length}</Text></>
                : 'Your photos on the big screen'}
            </Text>
          </View>
        </View>
        <View style={{flex: 1, minWidth: 0, height: headerHeight, justifyContent: 'center'}}>
          <ScrollView
            ref={headerScrollRef}
            horizontal
            showsHorizontalScrollIndicator={false}
            removeClippedSubviews={false}
            scrollEventThrottle={16}
            onLayout={handleHeaderViewportLayout}
            onContentSizeChange={handleHeaderContentSizeChange}
            onScroll={handleHeaderScroll}
            style={{flex: 1}}
            contentContainerStyle={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: 8 * scale,
              paddingVertical: 4 * scale,
              paddingHorizontal: 4 * scale,
              flexGrow: 1,
              justifyContent: 'flex-end',
            }}
          >
            {headerItems.map(item => renderHeaderItem(item.id))}
          </ScrollView>
          {headerOverflow.left && (
            <View
              pointerEvents="none"
              style={{
                position: 'absolute',
                left: 0,
                top: 0,
                bottom: 0,
                width: 18 * scale,
                justifyContent: 'center',
                alignItems: 'flex-start',
                backgroundColor: '#0b141dd9',
              }}
            >
              <Text style={{color: '#8fa5b2', fontSize: 16 * scale, fontWeight: '700'}}>‹</Text>
            </View>
          )}
          {headerOverflow.right && (
            <View
              pointerEvents="none"
              style={{
                position: 'absolute',
                right: 0,
                top: 0,
                bottom: 0,
                width: 18 * scale,
                justifyContent: 'center',
                alignItems: 'flex-end',
                backgroundColor: '#0b141dd9',
              }}
            >
              <Text style={{color: '#8fa5b2', fontSize: 16 * scale, fontWeight: '700'}}>›</Text>
            </View>
          )}
        </View>
      </View>
      {showLiveStrip ? (
        <FireTvLiveSections
          nowFeeds={nowLiveFeeds}
          availableFeeds={availableLiveFeeds}
          scale={scale}
          onSelectNowFeed={handleSelectNowLiveFeed}
          onSelectAvailableFeed={handleSelectAvailableLiveFeed}
          onVisibleFeedsChange={onSetVisibleLiveFeeds}
        />
      ) : null}
      {photos.length > 0 ? (showGalleriesHome ? (
        <FlatList
          key="galleries-home-grid"
          ref={galleryListRef}
          style={{height: effectiveGridViewportHeight}}
          data={galleryCards}
          keyExtractor={card => card.id}
          numColumns={TV_GALLERY_COLUMNS}
          extraData={lastGalleryId}
          columnWrapperStyle={{gap: galleryMetrics.gap}}
          ItemSeparatorComponent={galleryRowSeparator}
          contentContainerStyle={{paddingVertical: galleryMetrics.gridPadY}}
          showsVerticalScrollIndicator={false}
          initialScrollIndex={totalGalleryRows > 0 ? Math.min(totalGalleryRows - 1, Math.floor(restoredGalleryIndex / TV_GALLERY_COLUMNS)) : 0}
          getItemLayout={getGalleryItemLayout}
          onScrollToIndexFailed={handleGalleryScrollToIndexFailed}
          initialNumToRender={6}
          maxToRenderPerBatch={6}
          windowSize={5}
          removeClippedSubviews={false}
          renderItem={renderGalleryCard}
        />
      ) : (
        <FlatList
          key={`photos-grid:${effectiveGalleryId}`}
          ref={listRef}
          style={{height: effectiveGridViewportHeight}}
          data={visible}
          keyExtractor={photo => photo.id}
          numColumns={TV_COLUMNS}
          extraData={lastSelectedId}
          columnWrapperStyle={{gap}}
          ItemSeparatorComponent={rowSeparator}
          contentContainerStyle={{paddingVertical: gridPadY}}
          showsVerticalScrollIndicator={false}
          initialScrollIndex={totalRows > 0 ? Math.min(totalRows - 1, Math.floor(restoredIndex / TV_COLUMNS)) : 0}
          getItemLayout={getItemLayout}
          onScrollToIndexFailed={handleScrollToIndexFailed}
          initialNumToRender={8}
          maxToRenderPerBatch={8}
          windowSize={5}
          removeClippedSubviews={false}
          renderItem={renderTile}
        />
      )) : <View style={[styles.empty, {height: effectiveGridViewportHeight}]}>
        {status === 'starting' ? <>
          <ActivityIndicator color={fireTvColors.accentBright} size="large" />
          <Text style={{color: '#f2f5f3', fontSize: 28 * scale, fontWeight: '600', marginTop: 22 * scale}}>
            {peers.length > 0 && startupStage === 'Verifying shared library…' ? 'Refreshing your library' : 'Opening your library'}
          </Text>
          <Text style={{color: '#9eafb9', fontSize: 17 * scale, marginTop: 10 * scale}}>{startupStage || 'Getting Fotos ready on this TV…'}</Text>
          <View style={{width: 340 * scale, height: 6 * scale, borderRadius: 999, backgroundColor: '#1d2d38', overflow: 'hidden', marginTop: 18 * scale}}>
            <View style={{width: `${Math.round(Math.max(0.08, Math.min(1, startupProgress ?? 0.15)) * 100)}%`, height: '100%', borderRadius: 999, backgroundColor: fireTvColors.accent}} />
          </View>
        </> : status === 'error' ? <>
          <Text style={{color: '#f2f5f3', fontSize: 28 * scale, fontWeight: '600'}}>Fotos could not connect</Text>
          <Text style={{color: '#b4c1c9', fontSize: 17 * scale, marginTop: 12 * scale, textAlign: 'center', maxWidth: 610 * scale}}>{error || 'Please try connecting again.'}</Text>
          <View style={{marginTop: 24 * scale}}><TvButton label="Try again" onPress={onRetry} preferred scale={scale} /></View>
        </> : peers.length > 0 ? <>
          <View style={{width: 66 * scale, height: 54 * scale, borderWidth: 2 * scale, borderColor: connectedPeers.length > 0 ? fireTvColors.successBorder : '#3c4e5b', backgroundColor: connectedPeers.length > 0 ? fireTvColors.successSurface : '#16252f', borderRadius: 10 * scale, justifyContent: 'center', alignItems: 'center', marginBottom: 22 * scale}}>
            {syncActivity?.active ? <ActivityIndicator color={fireTvColors.accentBright} size="small" /> : <Text style={{color: fireTvColors.success, fontSize: 27 * scale, fontWeight: '700'}}>✓</Text>}
          </View>
          <Text style={{color: '#f2f5f3', fontSize: 31 * scale, fontWeight: '600', textAlign: 'center'}}>
            {syncActivity?.active
              ? 'Receiving shared photos…'
              : connectedPeers.length > 0
                ? `Connected to ${primaryPeer?.name || 'Fotos'}`
                : `Paired with ${primaryPeer?.name || 'Fotos'}`}
          </Text>
          <Text style={{color: '#a9b8c0', fontSize: 17 * scale, lineHeight: 26 * scale, textAlign: 'center', maxWidth: 640 * scale, marginTop: 14 * scale}}>
            {syncActivity?.active
              ? (syncActivity.receivedCount > 0
                ? `Syncing encrypted photo metadata and previews (${syncActivity.receivedCount} ${syncActivity.receivedCount === 1 ? 'photo' : 'photos'} received). Your gallery will appear automatically.`
                : 'Syncing encrypted photo metadata and previews. Your gallery will appear automatically.')
              : connectedPeers.length > 0
                ? 'Select photo collections to share in the Fotos app on your phone.\nYour shared photos will appear here automatically.'
                : 'Open Fotos on your paired device and choose photo collections to share.\nThis TV will receive them automatically as soon as your device connects.'}
          </Text>
          <View style={{marginTop: 22 * scale}}>
            <TvButton
              label={peerSync.some(p => p.items.length > 0) ? 'Choose collections to sync' : 'Sync settings'}
              onPress={openSyncMenu}
              disabled={status !== 'ready'}
              preferred={status === 'ready'}
              scale={scale}
            />
          </View>
          <Text style={{color: '#708794', fontSize: 13 * scale, marginTop: 16 * scale}}>
            {syncActivity?.active
              ? (syncActivity.receivedCount > 0
                ? `Live encrypted sync active · ${syncActivity.receivedCount} ${syncActivity.receivedCount === 1 ? 'photo' : 'photos'} synced`
                : 'Live encrypted sync active…')
              : connectedPeers.length > 0
                ? 'Live encrypted connection active · Waiting for shared collections'
                : 'Waiting for your paired Fotos device to come online…'}
          </Text>
        </> : <>
          <View style={{width: 66 * scale, height: 54 * scale, borderWidth: 2 * scale, borderColor: fireTvColors.accentBorderMuted, borderRadius: 10 * scale, justifyContent: 'center', alignItems: 'center', marginBottom: 22 * scale}}><Text style={{color: fireTvColors.accentBright, fontSize: 29 * scale}}>＋</Text></View>
          <Text style={{color: '#f2f5f3', fontSize: 31 * scale, fontWeight: '600'}}>Bring your photos to the big screen</Text>
          <Text style={{color: '#a9b8c0', fontSize: 17 * scale, lineHeight: 26 * scale, textAlign: 'center', maxWidth: 610 * scale, marginTop: 14 * scale}}>Pair this TV with an existing Fotos device.{"\n"}Your shared photos will appear here.</Text>
          <View style={{marginTop: 22 * scale}}>
            <TvButton
              label={peerSync.some(p => p.items.length > 0) ? 'Choose collections to sync' : 'Sync settings'}
              onPress={openSyncMenu}
              disabled={status !== 'ready'}
              preferred={status === 'ready'}
              scale={scale}
            />
          </View>
          <Text style={{color: '#708794', fontSize: 13 * scale, marginTop: 16 * scale}}>Choose “Pair a device” above to get started.</Text>
        </>}
      </View>}
      <View style={{height: footerHeight, marginTop: footerMarginTop, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 24 * scale}}>
        <Text numberOfLines={1} style={{color: '#718591', fontSize: 12 * scale, flex: 1}}>
          {deviceName || 'Fotos TV'}
          {cacheStats ? ` · ${formatBytes(cacheStats.bytes)} / ${formatBytes(cacheStats.budgetBytes)}` : ''}
          {usbVolumes.length > 0 ? ` · USB: ${usbVolumes.map(v => v.label).join(', ')}` : ''}
          {status === 'error' && error ? ` · ${error}` : status === 'starting' && startupStage ? ` · ${startupStage}` : ''}
        </Text>
        <Text numberOfLines={1} style={{color: '#718591', fontSize: 12 * scale, flexShrink: 1}}>
          {showGalleriesHome
            ? 'D-pad Choose gallery  ·  Select Open  ·  Play Slideshow'
            : hasMultipleGalleries && photos.length > 0
              ? 'D-pad Explore  ·  Select Open  ·  Back Galleries'
              : 'D-pad Explore  ·  Select Open  ·  Play Slideshow'}
        </Text>
      </View>
    </View>}
    <Modal visible={showVoice} transparent animationType="fade" onRequestClose={closeVoiceModal} supportedOrientations={['landscape']}>
      <View style={styles.modalBackdrop}>
        <View style={{width: Math.min(width - 96 * scale, 720 * scale), padding: 30 * scale, borderRadius: 18 * scale, backgroundColor: '#14212b', borderColor: voice?.state === 'speaking' ? fireTvColors.accentBright : '#33444f', borderWidth: 2 * scale}}>
          <Text style={{color: fireTvColors.accentText, fontSize: 12 * scale, fontWeight: '700', letterSpacing: 2 * scale}}>VOICE CONVERSATION</Text>
          <Text style={{color: '#f2f5f3', fontSize: 28 * scale, fontWeight: '600', marginTop: 8 * scale}}>
            {!voice?.permissionGranted
              ? 'Allow microphone on this TV'
              : voice.state === 'speaking'
                ? 'Streaming voice…'
                : voice.source === 'usb'
                  ? 'USB microphone ready'
                  : 'Hold the remote mic button to talk'}
          </Text>
          {!voice?.permissionGranted ? (
            <View style={{marginTop: 18 * scale, gap: 12 * scale}}>
              <Text style={{color: '#b1c0c8', fontSize: 16 * scale, lineHeight: 24 * scale}}>
                Voice audio streams directly over your encrypted ONE connection to your paired device and is never copied to Refinio. Your peer decides whether to transcribe, encode, or save it.
              </Text>
              <Text style={{color: '#7e97a5', fontSize: 13 * scale, lineHeight: 20 * scale}}>
                Microphone capture is only active while this Talk window is open.
              </Text>
              {voice?.error && <Text style={{color: '#edbba9', fontSize: 14 * scale}}>{voice.error}</Text>}
            </View>
          ) : (
            <View style={{marginTop: 20 * scale, gap: 14 * scale}}>
              <View style={{height: 12 * scale, borderRadius: 999, backgroundColor: '#1d2d38', overflow: 'hidden'}}>
                <View style={{
                  width: `${Math.min(100, Math.max(voice.state === 'speaking' ? 8 : 0, Math.round((voice.rms / 8000) * 100)))}%`,
                  height: '100%',
                  borderRadius: 999,
                  backgroundColor: voice.state === 'speaking' ? fireTvColors.accentBright : fireTvColors.accentBorderMuted,
                }} />
              </View>
              <Text style={{color: fireTvColors.accentOnTint, fontSize: 15 * scale, fontWeight: '600'}}>
                {voice.streamingToPeer
                  ? `Peer stream: ${voice.streamingToPeer} · ${voice.utterancesSent} turns · ${voice.chunksSent} chunks`
                  : connectedPeers.length > 0
                    ? `Connected to ${connectedPeers[0].name} · Hold mic button to stream`
                    : 'No paired peer connected · Capturing locally'}
              </Text>
              {voice.lastReplyText && (
                <View style={{padding: 16 * scale, borderRadius: 12 * scale, backgroundColor: '#1b2b36', borderWidth: scale, borderColor: '#365260'}}>
                  <Text style={{color: '#8fa9b7', fontSize: 11 * scale, fontWeight: '700', letterSpacing: 1.4 * scale}}>PEER REPLY</Text>
                  <Text style={{color: '#f1f5f1', fontSize: 17 * scale, lineHeight: 24 * scale, marginTop: 6 * scale}}>{voice.lastReplyText}</Text>
                </View>
              )}
              {voice.error && <Text style={{color: '#edbba9', fontSize: 14 * scale}}>{voice.error}</Text>}
            </View>
          )}
          <View style={{flexDirection: 'row', justifyContent: 'flex-end', gap: 12 * scale, marginTop: 24 * scale}}>
            {!voice?.permissionGranted ? <>
              <TvButton label="Cancel" onPress={closeVoiceModal} scale={scale} />
              {onOpenVoiceSettings && <TvButton label="Open TV Settings" onPress={() => onOpenVoiceSettings()} preferred={Boolean(voice?.error)} scale={scale} />}
              <TvButton label="Allow microphone" onPress={() => onGrantVoiceConsent?.()} preferred={!voice?.error} active scale={scale} />
            </> : (
              <TvButton label="Done" onPress={closeVoiceModal} preferred scale={scale} />
            )}
          </View>
        </View>
      </View>
    </Modal>
    <Modal visible={showPairing} transparent animationType="fade" onRequestClose={closePairing} supportedOrientations={['landscape']}>
      <View style={styles.modalBackdrop}>
        <View style={{width: Math.min(width - 96 * scale, 780 * scale), padding: 30 * scale, borderRadius: 18 * scale, backgroundColor: '#14212b', borderColor: pairingKeyMismatch ? '#8a6b35' : '#33444f', borderWidth: scale}}>
          <Text style={{color: pairingKeyMismatch ? '#ffd76a' : fireTvColors.accentText, fontSize: 12 * scale, fontWeight: '700', letterSpacing: 2 * scale}}>{pairingKeyMismatch ? 'SECURITY CONFIRMATION' : 'CONNECT YOUR LIBRARY'}</Text>
          <Text style={{color: '#f2f5f3', fontSize: 28 * scale, fontWeight: '600', marginTop: 8 * scale}}>{pairingKeyMismatch ? 'Confirm device key change' : pairingConnected ? 'Connected to Fotos' : pairingFinishing ? 'Completing pairing…' : 'Pair with Fotos'}</Text>
          <View style={{flexDirection: 'row', gap: 28 * scale, marginTop: 22 * scale, alignItems: 'center'}}>
            <View style={{width: 198 * scale, height: 198 * scale, justifyContent: 'center', alignItems: 'center', backgroundColor: pairingKeyMismatch ? '#352817' : pairingConnected ? fireTvColors.successSurface : '#1d303c', borderRadius: 8 * scale, overflow: 'hidden'}}>
              {pairingKeyMismatch ? (
                <Text style={{color: '#ffd76a', fontSize: 64 * scale, fontWeight: '700'}}>!</Text>
              ) : pairingConnected ? (
                <Text style={{color: fireTvColors.success, fontSize: 64 * scale, fontWeight: '700'}}>✓</Text>
              ) : pairingFinishing ? (
                <ActivityIndicator size="large" color={fireTvColors.accentBright} />
              ) : pairingUrl ? <PairingCode url={pairingUrl} size={198 * scale} /> : pairingError ? <Text style={{color: '#edbba9', fontSize: 15 * scale, padding: 20 * scale, textAlign: 'center'}}>Invitation unavailable</Text> : <ActivityIndicator size="large" color={fireTvColors.accentBright} />}
            </View>
            <View style={{flex: 1, gap: 13 * scale}}>
              <Text style={{color: '#edf3ef', fontSize: 19 * scale, fontWeight: '600'}}>{pairingKeyMismatch ? 'A known Fotos account is pairing with a new key' : pairingConnected ? 'Select collections on your phone' : pairingFinishing ? 'Finishing encrypted handshake…' : pairingError ? 'Please try again' : pairingUrl ? 'Scan this QR code with your phone' : 'Preparing your invitation…'}</Text>
              <Text style={{color: '#b1c0c8', fontSize: 15 * scale, lineHeight: 22 * scale}}>{pairingKeyMismatch ? 'This happens if you reinstalled Fotos or are pairing another device from the same account. Only trust this key if you just scanned this QR code.' : pairingConnected ? 'This TV is paired. Choose which photo collections to share in the Fotos app — your photos will appear here automatically.' : pairingFinishing ? 'Keep Fotos open on your phone while this TV finishes securing the connection.' : pairingError || 'Point your phone’s camera at this code, or open Fotos → Devices → Scan QR. After pairing, select which collections to display on this TV.'}</Text>
              <Text style={{color: '#7e97a5', fontSize: 13 * scale, lineHeight: 20 * scale}}>{pairingKeyMismatch ? `Account: ${formatKeyFingerprint(pairingKeyMismatch.remotePersonId)}   ·   New key: ${formatKeyFingerprint(pairingKeyMismatch.remotePersonPublicKey)}` : pairingConnected ? 'You can press Done now or wait here for your photos to arrive.' : pairingFinishing ? 'This usually takes a few seconds.' : 'Pairing connects the devices without granting library access until you choose collections in Fotos.'}</Text>
            </View>
          </View>
          {pairingUrl && !pairingConnected && !pairingKeyMismatch && !pairingFinishing && <Text numberOfLines={3} selectable={false} style={{fontSize: 11 * scale, lineHeight: 15 * scale, color: '#94a9b5', marginTop: 16 * scale}}>{pairingUrl}</Text>}
          <View style={{flexDirection: 'row', justifyContent: 'flex-end', gap: 12 * scale, marginTop: 22 * scale}}>
            {pairingKeyMismatch ? <>
              <TvButton label="Reject" onPress={() => onRespondKeyMismatch?.(false)} preferred scale={scale} />
              <TvButton label="Trust new key" onPress={() => onRespondKeyMismatch?.(true)} active scale={scale} />
            </> : <>
              {pairingError && <TvButton label="Try again" onPress={onPair} disabled={pairingBusy} scale={scale} />}
              <TvButton label="Done" onPress={closePairing} preferred scale={scale} />
            </>}
          </View>
        </View>
      </View>
    </Modal>
    <SyncMenuModal
      visible={syncMenuOpen}
      scale={scale}
      width={width}
      height={height}
      peers={peers}
      peerSync={peerSync}
      usbCollections={usbCollections}
      usbVolumes={usbVolumes}
      liveAudience={galleryLive?.audience}
      onClose={closeSyncMenu}
      onOpenPairing={openPairing}
      onRescanUsb={onRescanUsb}
      onRefreshLiveSources={onRefreshLiveSources}
      onSetLiveAudience={onSetLiveAudience}
      onToggleCollectionDemand={onToggleCollectionDemand}
      onSetPeerDemandPolicy={onSetPeerDemandPolicy}
      renderButton={props => <TvButton {...props} scale={scale} />}
    />
    <LiveStreamInfoModal
      visible={Boolean(infoFeed)}
      feed={infoFeed}
      deviceCapabilities={galleryLive?.deviceCapabilities ?? {
        tier: 'restricted',
        tileBatchIntervalMs: 1000,
        maxTilesPerBatchTick: 2,
        maxBackgroundDecoders: 1,
        allowsLocalCache: false,
        maxCacheBytes: 0,
        allowsLocalPersistence: false,
      }}
      scale={scale}
      width={width}
      onClose={() => setInfoFeedId(null)}
      onActivate={(feedId, config) => {
        onActivateLiveFeed?.(feedId, config);
        if (!feedId.startsWith('local:mic:')) {
          setLiveViewerOpen(true);
        }
      }}
      onUpdateConfig={(feedId, config) => onUpdateLiveFeedConfig?.(feedId, config)}
      onDeactivate={feedId => onDeactivateLiveFeed?.(feedId)}
      onDismiss={feedId => onDismissLiveFeed?.(feedId)}
      onOpenViewer={feed => handleSelectNowLiveFeed(feed)}
      renderButton={props => <TvButton {...props} scale={scale} />}
    />
    {showLiveViewer && (
      <LiveCastView
        liveCast={viewerLiveFeeds[0]}
        feeds={viewerLiveFeeds}
        focusedFeedId={focusedFeedId}
        scale={scale}
        safeX={safeX}
        safeTop={safeTop}
        safeBottom={safeBottom}
        hudPulse={hudPulse}
        onAccept={sessionId => {
          setLiveViewerOpen(true);
          onAcceptLiveCast?.(sessionId);
        }}
        onReject={sessionId => onRejectLiveCast?.(sessionId)}
        onSelectFeed={sessionId => setFocusedFeedId(sessionId)}
        onStopFeed={sessionId => {
          if (sessionId.startsWith('supply:')) {
            onDeactivateLiveFeed?.(sessionId);
          } else {
            onStopLiveFeed?.(sessionId);
          }
        }}
        onStop={() => {
          setFocusedFeedId(null);
          setLiveViewerOpen(false);
          onStopLiveCast?.();
        }}
        renderButton={props => <TvButton {...props} />}
      />
    )}
  </View>;
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: '#0b141d'},
  grid: {flex: 1},
  viewer: {flex: 1, backgroundColor: '#000000'},
  viewerMessage: {flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: '10%', paddingBottom: 70},
  muted: {color: '#b4c1c9'},
  empty: {flex: 1, alignItems: 'center', justifyContent: 'center', paddingBottom: 20},
  modalBackdrop: {flex: 1, backgroundColor: '#040a12e8', alignItems: 'center', justifyContent: 'center'},
});
