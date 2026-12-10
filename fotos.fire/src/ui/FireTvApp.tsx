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
  StatusBar,
  StyleSheet,
  Text,
  View,
  useTVEventHandler,
  useWindowDimensions,
} from 'react-native';
import {LiveCastView} from './LiveCastView';
import {PairingCode} from './PairingCode';
import {TV_COLUMNS, computeFireTvViewportMetrics, formatFireTvPhotoLabel} from './layout';
import {adjacentPhotoId, canPlayVideo, canShowPhoto, canStreamVideo, hasHdMedia, isImage, isVideo, needsStreamLease, resolveStillPhotoDirection, resolveTvRemoteAction, shouldUseVideoViewer} from './navigation';
import type {FirePhoto, FireTvAppProps} from './types';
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

function TvButton({label, onPress, preferred = false, disabled = false, compact = false, active = false, scale = 1}: {
  label: string;
  onPress: () => void;
  preferred?: boolean;
  disabled?: boolean;
  compact?: boolean;
  active?: boolean;
  scale?: number;
}) {
  const [focused, setFocused] = useState(false);
  const borderColor = focused ? '#d4ffc1' : active ? '#7fa88f' : '#34414b';
  const backgroundColor = focused ? '#c5f5ae' : active ? '#24402f' : '#1b2933';
  const textColor = focused ? '#122219' : active ? '#d7f5e3' : '#edf1f0';
  return <Pressable
    accessibilityRole="button"
    accessibilityLabel={label}
    accessibilityState={{disabled, selected: active}}
    disabled={disabled}
    focusable={!disabled}
    hasTVPreferredFocus={preferred}
    onFocus={() => setFocused(true)}
    onBlur={() => setFocused(false)}
    onPress={onPress}
    style={{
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
      borderColor: focused ? '#c5f5ae' : '#1b2833',
      backgroundColor: focused ? '#1e352a' : '#111b24',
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
      <Text numberOfLines={1} style={{fontSize: 13 * scale, lineHeight: 16 * scale, color: focused ? '#e0ffd1' : '#cfd9de', fontWeight: focused ? '600' : '400'}}>{label}</Text>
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
    {!firstFrame && !photo.thumbnailUri && <View style={styles.viewerMessage}><ActivityIndicator color="#c5f5ae" size="large" /><Text style={[styles.muted, {fontSize: 17 * scale, marginTop: 16 * scale}]}>Loading video…</Text></View>}
    <VideoView
      player={player}
      contentFit="contain"
      nativeControls={false}
      style={StyleSheet.absoluteFill}
      onFirstFrameRender={() => setFirstFrame(true)}
    />
    <Animated.View pointerEvents="none" style={{opacity: hudOpacity, position: 'absolute', top: safeTop, right: safeX, paddingHorizontal: 10 * scale, paddingVertical: 4 * scale, borderRadius: 999, backgroundColor: '#09111b99'}}>
      <Text style={{fontSize: 10 * scale, color: '#c5f5ae', fontWeight: '600', letterSpacing: 0.8 * scale}}>{playing ? 'VIDEO' : 'PAUSED'}</Text>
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
    {openable && !loaded && !failed && <View style={styles.viewerMessage}><ActivityIndicator color="#c5f5ae" size="large" /><Text style={[styles.muted, {fontSize: 17 * scale, marginTop: 16 * scale}]}>Loading photo…</Text></View>}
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
          <Text style={{color: '#c5f5ae', fontSize: 12 * scale, fontWeight: '600'}}>Slideshow</Text>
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

export function FireTvApp({status, startupStage, startupProgress, error, photos, collections = [], usbVolumes = [], voice, peers = [], deviceName, pairingUrl, pairingBusy, pairingFinishing, pairingConnected, pairingError, pairingKeyMismatch, syncActivity, cacheStats, liveCast, onPair, onClosePairing, onRespondKeyMismatch, onRetry, onTouchPhoto, onOpenVideoStream, onCloseVideoStream, onAcceptLiveCast, onRejectLiveCast, onStopLiveCast, onOpenVoice, onCloseVoice, onGrantVoiceConsent, onOpenVoiceSettings, onRescanUsb}: FireTvAppProps) {
  const {width, height} = useWindowDimensions();
  const metrics = useMemo(() => computeFireTvViewportMetrics(width, height), [width, height]);
  const {scale, safeX, safeTop, safeBottom, headerHeight, headerMarginBottom, footerHeight, footerMarginTop, gap, gridPadY, tileWidth, imageHeight, captionHeight, tileHeight, rowStep, gridViewportHeight: baseGridViewportHeight} = metrics;
  const showCollectionBar = collections.length > 0;
  const collectionBarHeight = showCollectionBar ? Math.round(44 * scale) : 0;
  const collectionBarGap = showCollectionBar ? Math.round(10 * scale) : 0;
  const gridViewportHeight = Math.max(tileHeight, baseGridViewportHeight - collectionBarHeight - collectionBarGap);

  const listRef = useRef<FlatList<FirePhoto>>(null);
  const videoControls = useRef<VideoControls | null>(null);
  const lastFocusedRowRef = useRef<number>(-1);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [lastSelectedId, setLastSelectedId] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [hudPulse, setHudPulse] = useState(0);
  const [pairingOpen, setPairingOpen] = useState(false);
  const [filter, setFilter] = useState<string>('all');
  const connectedPeers = useMemo(() => peers.filter(peer => peer.connected), [peers]);
  const primaryPeer = connectedPeers[0] ?? peers[0];
  const favorites = useMemo(() => photos.filter(photo => photo.favorite === true), [photos]);
  useEffect(() => {
    if (filter === 'favorites' && favorites.length === 0) {
      setFilter('all');
    } else if (filter !== 'all' && filter !== 'favorites' && !collections.some(c => c.id === filter)) {
      setFilter('all');
    }
  }, [filter, favorites.length, collections]);
  const activeCollection = useMemo(
    () => (filter !== 'all' && filter !== 'favorites' ? collections.find(c => c.id === filter) : undefined),
    [collections, filter],
  );
  const visible = useMemo(() => {
    if (filter === 'favorites') return favorites;
    if (filter === 'all') return photos;
    return photos.filter(photo => photo.collectionId === filter);
  }, [filter, favorites, photos]);
  const showVoice = Boolean(voice?.open);
  const totalRows = Math.ceil(visible.length / TV_COLUMNS);
  const selectedIndex = visible.findIndex(photo => photo.id === selectedId);
  const selected = selectedIndex >= 0 ? visible[selectedIndex] : undefined;
  const restoredIndex = Math.max(0, visible.findIndex(photo => photo.id === lastSelectedId));
  // Slideshow prefers cached HD photos; when none have arrived yet it falls
  // back to progressive thumbnails instead of an empty dead end. Videos never
  // auto-advance: they play on demand in the video viewer.
  const hdPhotos = useMemo(() => visible.filter(photo => isImage(photo) && hasHdMedia(photo) && canShowPhoto(photo)), [visible]);
  const openablePhotos = useMemo(() => visible.filter(photo => isImage(photo) && canShowPhoto(photo)), [visible]);
  const playable = hdPhotos.length > 0 ? hdPhotos : openablePhotos;
  const showPairing = pairingOpen || pairingBusy || Boolean(pairingUrl) || Boolean(pairingConnected) || Boolean(pairingKeyMismatch);

  const closeViewer = useCallback(() => {setLastSelectedId(selectedId); setSelectedId(null); setPlaying(false);}, [selectedId]);
  const closePairing = useCallback(() => {setPairingOpen(false); onClosePairing();}, [onClosePairing]);
  const openPairing = useCallback(() => {setPairingOpen(true); setPlaying(false); onPair();}, [onPair]);
  const openVoiceModal = useCallback(() => {
    setPlaying(false);
    onOpenVoice?.({
      ...(selectedId ? {photoId: selectedId} : {}),
      ...(activeCollection ? {collectionId: activeCollection.id} : {}),
    });
  }, [activeCollection, onOpenVoice, selectedId]);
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
    const maxOffset = Math.max(0, contentHeight - gridViewportHeight);
    let targetOffset: number;
    if (rowIndex <= 0) {
      targetOffset = 0;
    } else if (rowIndex >= totalRows - 1) {
      targetOffset = maxOffset;
    } else {
      const rowTop = gridPadY + rowIndex * rowStep;
      const centeredOffset = rowTop - Math.floor((gridViewportHeight - tileHeight) / 2);
      targetOffset = Math.max(0, Math.min(maxOffset, centeredOffset));
    }
    // Defer one animation frame so our centered offset runs cleanly after Android TV's
    // native focus requestChildRectangleOnScreen instead of fighting it on the same frame.
    requestAnimationFrame(() => {
      listRef.current?.scrollToOffset({offset: targetOffset, animated: true});
    });
  }, [gap, gridPadY, gridViewportHeight, rowStep, tileHeight, totalRows]);

  const handleScrollToIndexFailed = useCallback((info: {index: number}) => {
    const offset = Math.max(0, gridPadY + info.index * rowStep);
    listRef.current?.scrollToOffset({offset, animated: true});
  }, [gridPadY, rowStep]);

  const rowSeparator = useCallback(() => <View style={{height: gap}} />, [gap]);

  const getItemLayout = useCallback((_: ArrayLike<FirePhoto> | null | undefined, row: number) => ({
    length: tileHeight,
    offset: gridPadY + row * rowStep,
    index: row,
  }), [gridPadY, rowStep, tileHeight]);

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

  useEffect(() => {
    if (pairingConnected && photos.length > 0) {
      closePairing();
    }
  }, [pairingConnected, photos.length, closePairing]);

  useEffect(() => {
    if (selectedId !== null && !selected) closeViewer();
  }, [selectedId, selected, closeViewer]);

  useEffect(() => {
    if (!playing || showPairing || showVoice || Boolean(liveCast) || !selected || playable.length < 2) return;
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
      if (liveCast) {
        if (liveCast.phase === 'offered') onRejectLiveCast?.(liveCast.sessionId);
        else onStopLiveCast?.();
        return true;
      }
      if (showVoice) {closeVoiceModal(); return true;}
      if (showPairing) {closePairing(); return true;}
      if (selectedId !== null) {closeViewer(); return true;}
      return false;
    });
    return () => handler.remove();
  }, [closePairing, closeViewer, closeVoiceModal, liveCast, onRejectLiveCast, onStopLiveCast, selectedId, showPairing, showVoice]);

  const pulseHud = useCallback(() => setHudPulse(value => value + 1), []);
  // Stable across renders so the viewer's mount-only lease effect never refires.
  const openVideoStream = useCallback((id: string) => {
    onOpenVideoStream?.(id);
  }, [onOpenVideoStream]);
  const closeVideoStream = useCallback((id: string) => {
    onCloseVideoStream?.(id);
  }, [onCloseVideoStream]);

  useTVEventHandler(event => {
    if (showPairing || showVoice) return;
    if (liveCast) {
      if (liveCast.phase === 'live') pulseHud();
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
      <View style={{height: headerHeight, marginBottom: headerMarginBottom, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 16 * scale}}>
        <View style={{flexDirection: 'row', alignItems: 'center', gap: 14 * scale, flex: 1, minWidth: 0}}>
          <View>
            <Text style={{color: '#c5f5ae', fontSize: 11 * scale, fontWeight: '700', letterSpacing: 2.6 * scale}}>FOTOS / TV</Text>
            <Text numberOfLines={1} style={{color: '#f1f5f1', fontSize: 22 * scale, fontWeight: '600', marginTop: 2 * scale}}>
              {photos.length > 0
                ? <>{filter === 'favorites' ? 'Favorites' : activeCollection ? activeCollection.name : 'Your gallery'}<Text style={{color: '#8c9ca7', fontWeight: '400'}}> · {visible.length}</Text></>
                : 'Your photos on the big screen'}
            </Text>
          </View>
          {syncActivity?.active && <View style={{flexDirection: 'row', alignItems: 'center', gap: 6 * scale, paddingHorizontal: 10 * scale, paddingVertical: 5 * scale, borderRadius: 999, backgroundColor: '#183426', borderWidth: scale, borderColor: '#4d8a64'}}>
            <ActivityIndicator size="small" color="#c5f5ae" />
            <Text style={{color: '#d7f5e3', fontSize: 12 * scale, fontWeight: '600'}}>
              {syncActivity.receivedCount > 0 ? `Syncing · ${syncActivity.receivedCount}` : 'Syncing…'}
            </Text>
          </View>}
        </View>
        <View style={{flexDirection: 'row', alignItems: 'center', gap: 10 * scale}}>
          {peers.length > 0 && <View style={{flexDirection: 'row', alignItems: 'center', gap: 7 * scale, paddingHorizontal: 12 * scale, paddingVertical: 7 * scale, borderRadius: 999, backgroundColor: connectedPeers.length > 0 ? '#183426' : '#1b2933', borderWidth: scale, borderColor: connectedPeers.length > 0 ? '#4d8a64' : '#34414b'}}>
            <View style={{width: 7 * scale, height: 7 * scale, borderRadius: 4 * scale, backgroundColor: connectedPeers.length > 0 ? '#c5f5ae' : '#8c9ca7'}} />
            <Text numberOfLines={1} style={{color: connectedPeers.length > 0 ? '#d7f5e3' : '#b4c1c9', fontSize: 12 * scale, fontWeight: '600', maxWidth: 190 * scale}}>{peerStatusLabel}</Text>
          </View>}
          {photos.length > 0 && favorites.length > 0 && !showCollectionBar && <>
            <TvButton label="All" onPress={() => setFilter('all')} active={filter === 'all'} compact scale={scale} />
            <TvButton label={`★ ${favorites.length}`} onPress={() => setFilter('favorites')} active={filter === 'favorites'} compact scale={scale} />
          </>}
          {onOpenVoice && <TvButton label={voice?.state === 'speaking' ? 'Listening…' : 'Talk'} onPress={openVoiceModal} active={showVoice} disabled={status !== 'ready'} compact scale={scale} />}
          {photos.length > 0 && (status === 'error'
            ? <TvButton label="Reconnect" onPress={onRetry} compact scale={scale} />
            : <TvButton label="Slideshow" onPress={toggleSlideshow} disabled={playable.length === 0} compact scale={scale} />)}
          <TvButton label={peers.length > 0 ? 'Pair device' : 'Pair a device'} onPress={openPairing} disabled={status !== 'ready'} preferred={status === 'ready' && photos.length === 0} compact scale={scale} />
        </View>
      </View>
      {showCollectionBar && <View style={{height: collectionBarHeight, marginBottom: collectionBarGap, flexDirection: 'row', alignItems: 'center', gap: 8 * scale}}>
        <TvButton label={`All (${photos.length})`} onPress={() => setFilter('all')} active={filter === 'all'} compact scale={scale} />
        {favorites.length > 0 && <TvButton label={`★ ${favorites.length}`} onPress={() => setFilter('favorites')} active={filter === 'favorites'} compact scale={scale} />}
        {collections.map(col => (
          <TvButton
            key={col.id}
            label={col.source === 'usb' ? `USB · ${col.name} (${col.count})` : `${col.name} (${col.count})`}
            onPress={() => setFilter(col.id)}
            active={filter === col.id}
            compact
            scale={scale}
          />
        ))}
        {onRescanUsb && usbVolumes.length > 0 && <TvButton label="Rescan USB" onPress={onRescanUsb} compact scale={scale} />}
      </View>}
      {photos.length > 0 ? (
        <FlatList
          ref={listRef}
          style={{height: gridViewportHeight}}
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
      ) : <View style={[styles.empty, {height: gridViewportHeight}]}>
        {status === 'starting' ? <>
          <ActivityIndicator color="#c5f5ae" size="large" />
          <Text style={{color: '#f2f5f3', fontSize: 28 * scale, fontWeight: '600', marginTop: 22 * scale}}>Opening your library</Text>
          <Text style={{color: '#9eafb9', fontSize: 17 * scale, marginTop: 10 * scale}}>{startupStage || 'Getting Fotos ready on this TV…'}</Text>
          <View style={{width: 340 * scale, height: 6 * scale, borderRadius: 999, backgroundColor: '#1d2d38', overflow: 'hidden', marginTop: 18 * scale}}>
            <View style={{width: `${Math.round(Math.max(0.08, Math.min(1, startupProgress ?? 0.15)) * 100)}%`, height: '100%', borderRadius: 999, backgroundColor: '#c5f5ae'}} />
          </View>
        </> : status === 'error' ? <>
          <Text style={{color: '#f2f5f3', fontSize: 28 * scale, fontWeight: '600'}}>Fotos could not connect</Text>
          <Text style={{color: '#b4c1c9', fontSize: 17 * scale, marginTop: 12 * scale, textAlign: 'center', maxWidth: 610 * scale}}>{error || 'Please try connecting again.'}</Text>
          <View style={{marginTop: 24 * scale}}><TvButton label="Try again" onPress={onRetry} preferred scale={scale} /></View>
        </> : peers.length > 0 ? <>
          <View style={{width: 66 * scale, height: 54 * scale, borderWidth: 2 * scale, borderColor: connectedPeers.length > 0 ? '#7fa88f' : '#51695c', backgroundColor: connectedPeers.length > 0 ? '#183426' : '#16252f', borderRadius: 10 * scale, justifyContent: 'center', alignItems: 'center', marginBottom: 22 * scale}}>
            {syncActivity?.active ? <ActivityIndicator color="#c5f5ae" size="small" /> : <Text style={{color: '#c5f5ae', fontSize: 27 * scale, fontWeight: '700'}}>✓</Text>}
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
          <Text style={{color: '#708794', fontSize: 13 * scale, marginTop: 20 * scale}}>
            {syncActivity?.active
              ? (syncActivity.receivedCount > 0
                ? `Live encrypted sync active · ${syncActivity.receivedCount} ${syncActivity.receivedCount === 1 ? 'photo' : 'photos'} synced`
                : 'Live encrypted sync active…')
              : connectedPeers.length > 0
                ? 'Live encrypted connection active · Waiting for shared collections'
                : 'Waiting for your paired Fotos device to come online…'}
          </Text>
        </> : <>
          <View style={{width: 66 * scale, height: 54 * scale, borderWidth: 2 * scale, borderColor: '#51695c', borderRadius: 10 * scale, justifyContent: 'center', alignItems: 'center', marginBottom: 22 * scale}}><Text style={{color: '#c5f5ae', fontSize: 29 * scale}}>＋</Text></View>
          <Text style={{color: '#f2f5f3', fontSize: 31 * scale, fontWeight: '600'}}>Bring your photos to the big screen</Text>
          <Text style={{color: '#a9b8c0', fontSize: 17 * scale, lineHeight: 26 * scale, textAlign: 'center', maxWidth: 610 * scale, marginTop: 14 * scale}}>Pair this TV with an existing Fotos device.{"\n"}Your shared photos will appear here.</Text>
          <Text style={{color: '#708794', fontSize: 13 * scale, marginTop: 20 * scale}}>Choose “Pair a device” above to get started.</Text>
        </>}
      </View>}
      <View style={{height: footerHeight, marginTop: footerMarginTop, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 24 * scale}}>
        <Text numberOfLines={1} style={{color: '#718591', fontSize: 12 * scale, flex: 1}}>
          {deviceName || 'Fotos TV'}
          {cacheStats ? ` · ${formatBytes(cacheStats.bytes)} / ${formatBytes(cacheStats.budgetBytes)}` : ''}
          {usbVolumes.length > 0 ? ` · USB: ${usbVolumes.map(v => v.label).join(', ')}` : ''}
          {status === 'error' && error ? ` · ${error}` : status === 'starting' && startupStage ? ` · ${startupStage}` : ''}
        </Text>
        <Text style={{color: '#718591', fontSize: 12 * scale}}>D-pad  Explore     ·     Select  Open     ·     Play  Slideshow</Text>
      </View>
    </View>}
    <Modal visible={showVoice} transparent animationType="fade" onRequestClose={closeVoiceModal} supportedOrientations={['landscape']}>
      <View style={styles.modalBackdrop}>
        <View style={{width: Math.min(width - 96 * scale, 720 * scale), padding: 30 * scale, borderRadius: 18 * scale, backgroundColor: '#14212b', borderColor: voice?.state === 'speaking' ? '#c5f5ae' : '#33444f', borderWidth: 2 * scale}}>
          <Text style={{color: '#c5f5ae', fontSize: 12 * scale, fontWeight: '700', letterSpacing: 2 * scale}}>VOICE CONVERSATION</Text>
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
                  backgroundColor: voice.state === 'speaking' ? '#c5f5ae' : '#4d8a64',
                }} />
              </View>
              <Text style={{color: '#d7f5e3', fontSize: 15 * scale, fontWeight: '600'}}>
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
          <Text style={{color: pairingKeyMismatch ? '#ffd76a' : '#c5f5ae', fontSize: 12 * scale, fontWeight: '700', letterSpacing: 2 * scale}}>{pairingKeyMismatch ? 'SECURITY CONFIRMATION' : 'CONNECT YOUR LIBRARY'}</Text>
          <Text style={{color: '#f2f5f3', fontSize: 28 * scale, fontWeight: '600', marginTop: 8 * scale}}>{pairingKeyMismatch ? 'Confirm device key change' : pairingConnected ? 'Connected to Fotos' : pairingFinishing ? 'Completing pairing…' : 'Pair with Fotos'}</Text>
          <View style={{flexDirection: 'row', gap: 28 * scale, marginTop: 22 * scale, alignItems: 'center'}}>
            <View style={{width: 198 * scale, height: 198 * scale, justifyContent: 'center', alignItems: 'center', backgroundColor: pairingKeyMismatch ? '#352817' : pairingConnected ? '#1d3729' : '#1d303c', borderRadius: 8 * scale, overflow: 'hidden'}}>
              {pairingKeyMismatch ? (
                <Text style={{color: '#ffd76a', fontSize: 64 * scale, fontWeight: '700'}}>!</Text>
              ) : pairingConnected ? (
                <Text style={{color: '#c5f5ae', fontSize: 64 * scale, fontWeight: '700'}}>✓</Text>
              ) : pairingFinishing ? (
                <ActivityIndicator size="large" color="#c5f5ae" />
              ) : pairingUrl ? <PairingCode url={pairingUrl} size={198 * scale} /> : pairingError ? <Text style={{color: '#edbba9', fontSize: 15 * scale, padding: 20 * scale, textAlign: 'center'}}>Invitation unavailable</Text> : <ActivityIndicator size="large" color="#c5f5ae" />}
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
    {liveCast && (
      <LiveCastView
        liveCast={liveCast}
        scale={scale}
        safeX={safeX}
        safeTop={safeTop}
        safeBottom={safeBottom}
        hudPulse={hudPulse}
        onAccept={sessionId => onAcceptLiveCast?.(sessionId)}
        onReject={sessionId => onRejectLiveCast?.(sessionId)}
        onStop={() => onStopLiveCast?.()}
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
