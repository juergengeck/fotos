import React, {memo, useCallback, useEffect, useMemo, useState} from 'react';
import {FlatList, Modal, Pressable, StyleSheet, Text, View} from 'react-native';
import type {FotosLiveAudienceFilter} from '@refinio/fotos.core/live-stream-sync';
import type {FireCollection, FireTvPeerStatus, FireTvPeerSyncItem, FireTvPeerSyncOverview, FireUsbVolume} from './types';
import {fireTvColors} from './theme';

interface SyncMenuButtonProps {
  label: string;
  onPress: () => void;
  preferred?: boolean;
  disabled?: boolean;
  compact?: boolean;
  active?: boolean;
  scale?: number;
}

export interface SyncMenuModalProps {
  visible: boolean;
  scale: number;
  width: number;
  height: number;
  peers: readonly FireTvPeerStatus[];
  peerSync: readonly FireTvPeerSyncOverview[];
  usbCollections: readonly FireCollection[];
  usbVolumes: readonly FireUsbVolume[];
  liveAudience?: FotosLiveAudienceFilter;
  onClose: () => void;
  onOpenPairing: () => void;
  onRescanUsb?: () => void;
  onRefreshLiveSources?: () => void;
  onSetLiveAudience?: (filter: FotosLiveAudienceFilter) => void;
  onToggleCollectionDemand?: (peerId: string, item: FireTvPeerSyncItem) => void;
  onSetPeerDemandPolicy?: (peerId: string, action: 'sync-all' | 'pause-all') => void;
  renderButton: (props: SyncMenuButtonProps) => React.ReactElement;
}

const SyncItemRow = memo(function SyncItemRow({
  item,
  peerName,
  scale,
  preferred,
  onPress,
}: {
  item: FireTvPeerSyncItem;
  peerName: string;
  scale: number;
  preferred: boolean;
  onPress: (item: FireTvPeerSyncItem) => void;
}) {
  const [focused, setFocused] = useState(false);

  const handlePress = useCallback(() => {
    onPress(item);
  }, [item, onPress]);

  const countLabel = `${item.photoCount} ${item.photoCount === 1 ? 'item' : 'items'}`;
  let statusText: string;
  let badgeBg: string;
  let badgeBorder: string;
  let badgeColor: string;
  let subtitle: string;
  let actionHint: string;

  if (item.demandState === 'syncing') {
    statusText = 'SYNCING';
    badgeBg = fireTvColors.successSurface;
    badgeBorder = fireTvColors.successBorder;
    badgeColor = fireTvColors.success;
    subtitle = `${countLabel} · Approved by ${peerName}`;
    actionHint = 'Select to pause';
  } else if (item.demandState === 'paused') {
    statusText = 'PAUSED';
    badgeBg = '#1b2933';
    badgeBorder = '#3c4e5b';
    badgeColor = '#b4c1c9';
    subtitle = `${countLabel} · Approved by ${peerName} · Hidden on this TV`;
    actionHint = 'Select to sync';
  } else if (item.demandState === 'requested') {
    statusText = 'REQUESTED';
    badgeBg = '#162d3d';
    badgeBorder = '#4d85a8';
    badgeColor = '#8bd3f5';
    subtitle = `${countLabel} · Waiting for confirmation on ${peerName}`;
    actionHint = 'Select to cancel';
  } else {
    statusText = 'AVAILABLE';
    badgeBg = '#2b2416';
    badgeBorder = '#8a6b35';
    badgeColor = '#ffd76a';
    subtitle = `${countLabel} · Supplied by ${peerName} · Confirm on phone to share`;
    actionHint = 'Select to request';
  }

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${item.name}, ${statusText.toLowerCase()}, ${subtitle}. ${actionHint}`}
      hasTVPreferredFocus={preferred}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      onPress={handlePress}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 14 * scale,
        paddingHorizontal: 16 * scale,
        paddingVertical: 12 * scale,
        borderRadius: 12 * scale,
        borderWidth: 2 * scale,
        borderColor: focused ? fireTvColors.accentBright : '#243542',
        backgroundColor: focused ? fireTvColors.accentSurface : '#101b24',
      }}
    >
      <View style={{flex: 1, minWidth: 0}}>
        <Text numberOfLines={1} style={{color: focused ? fireTvColors.accentOnTint : '#f1f5f1', fontSize: 16 * scale, fontWeight: '600'}}>
          {item.name}
        </Text>
        <Text numberOfLines={1} style={{color: focused ? fireTvColors.accentOnTintMuted : '#8fa5b2', fontSize: 12.5 * scale, marginTop: 3 * scale}}>
          {subtitle}
        </Text>
      </View>
      <View style={{alignItems: 'flex-end', gap: 4 * scale}}>
        <View
          style={{
            paddingHorizontal: 10 * scale,
            paddingVertical: 4 * scale,
            borderRadius: 999,
            backgroundColor: badgeBg,
            borderWidth: scale,
            borderColor: badgeBorder,
          }}
        >
          <Text style={{color: badgeColor, fontSize: 11 * scale, fontWeight: '700', letterSpacing: 0.8 * scale}}>
            {statusText}
          </Text>
        </View>
        <Text style={{color: focused ? fireTvColors.accentText : '#708794', fontSize: 11 * scale}}>
          {actionHint}
        </Text>
      </View>
    </Pressable>
  );
});

export function SyncMenuModal({
  visible,
  scale,
  width,
  height,
  peers,
  peerSync,
  usbCollections,
  usbVolumes,
  liveAudience,
  onClose,
  onOpenPairing,
  onRescanUsb,
  onRefreshLiveSources,
  onSetLiveAudience,
  onToggleCollectionDemand,
  onSetPeerDemandPolicy,
  renderButton,
}: SyncMenuModalProps) {
  const mergedPeers = useMemo<FireTvPeerSyncOverview[]>(() => {
    const byId = new Map<string, FireTvPeerSyncOverview>();
    for (const entry of peerSync) {
      byId.set(entry.peerId, entry);
    }
    for (const peer of peers) {
      const existing = byId.get(peer.id);
      if (existing) {
        byId.set(peer.id, {...existing, peerName: peer.name, connected: peer.connected});
      } else {
        byId.set(peer.id, {
          peerId: peer.id,
          peerName: peer.name,
          connected: peer.connected,
          hasSupplyCatalog: false,
          items: [],
        });
      }
    }
    return [...byId.values()].sort((left, right) => {
      if (left.connected !== right.connected) return left.connected ? -1 : 1;
      return left.peerName.localeCompare(right.peerName);
    });
  }, [peerSync, peers]);

  const [selectedPeerId, setSelectedPeerId] = useState<string | null>(null);

  useEffect(() => {
    if (!visible) return;
    if (!selectedPeerId || !mergedPeers.some(p => p.peerId === selectedPeerId)) {
      setSelectedPeerId(mergedPeers[0]?.peerId ?? null);
    }
  }, [mergedPeers, selectedPeerId, visible]);

  const activePeer = useMemo(
    () => mergedPeers.find(p => p.peerId === selectedPeerId) ?? mergedPeers[0],
    [mergedPeers, selectedPeerId],
  );

  const counts = useMemo(() => {
    let syncing = 0;
    let paused = 0;
    let requested = 0;
    let available = 0;
    for (const item of activePeer?.items ?? []) {
      if (item.demandState === 'syncing') syncing += 1;
      else if (item.demandState === 'paused') paused += 1;
      else if (item.demandState === 'requested') requested += 1;
      else available += 1;
    }
    return {syncing, paused, requested, available};
  }, [activePeer]);

  const handleToggleItem = useCallback((item: FireTvPeerSyncItem) => {
    if (!activePeer) return;
    onToggleCollectionDemand?.(activePeer.peerId, item);
  }, [activePeer, onToggleCollectionDemand]);

  const handleOpenPair = useCallback(() => {
    onClose();
    onOpenPairing();
  }, [onClose, onOpenPairing]);

  const summaryParts = [
    counts.syncing > 0 ? `${counts.syncing} syncing` : undefined,
    counts.paused > 0 ? `${counts.paused} paused` : undefined,
    counts.requested > 0 ? `${counts.requested} requested` : undefined,
    counts.available > 0 ? `${counts.available} available` : undefined,
  ].filter(Boolean);

  const modalWidth = Math.min(width - 80 * scale, 820 * scale);
  const modalMaxHeight = Math.min(height - 56 * scale, 470 * scale);

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose} supportedOrientations={['landscape']}>
      <View style={styles.backdrop}>
        <View
          style={{
            width: modalWidth,
            maxHeight: modalMaxHeight,
            padding: 24 * scale,
            borderRadius: 18 * scale,
            backgroundColor: '#14212b',
            borderColor: '#33444f',
            borderWidth: scale,
          }}
        >
          <View style={{flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 14 * scale}}>
            <View style={{flex: 1, minWidth: 0}}>
              <Text style={{color: fireTvColors.accentText, fontSize: 11 * scale, fontWeight: '700', letterSpacing: 2 * scale}}>
                SYNC · DEMAND &amp; SUPPLY
              </Text>
              <View style={{flexDirection: 'row', alignItems: 'center', gap: 10 * scale, marginTop: 4 * scale}}>
                <View
                  style={{
                    width: 9 * scale,
                    height: 9 * scale,
                    borderRadius: 5 * scale,
                    backgroundColor: activePeer?.connected ? fireTvColors.success : '#8c9ca7',
                  }}
                />
                <Text numberOfLines={1} style={{color: '#f2f5f3', fontSize: 24 * scale, fontWeight: '600', flexShrink: 1}}>
                  {activePeer ? activePeer.peerName : 'Paired devices'}
                </Text>
                {activePeer && (
                  <Text style={{color: '#8fa5b2', fontSize: 13 * scale}}>
                    {activePeer.connected ? 'Connected' : 'Paired · offline'}
                  </Text>
                )}
              </View>
            </View>
            <View style={{flexDirection: 'row', alignItems: 'center', gap: 8 * scale}}>
              {renderButton({
                label: 'Pair device',
                onPress: handleOpenPair,
                compact: true,
                scale,
              })}
              {renderButton({
                label: 'Done',
                onPress: onClose,
                preferred: !activePeer || activePeer.items.length === 0,
                compact: true,
                scale,
              })}
            </View>
          </View>

          {mergedPeers.length > 1 && (
            <View style={{flexDirection: 'row', alignItems: 'center', gap: 8 * scale, marginTop: 14 * scale, flexWrap: 'wrap'}}>
              {mergedPeers.map(peer => renderButton({
                label: `${peer.connected ? '● ' : '○ '}${peer.peerName}`,
                onPress: () => setSelectedPeerId(peer.peerId),
                active: peer.peerId === activePeer?.peerId,
                compact: true,
                scale,
              }))}
            </View>
          )}

          {activePeer && (
            <View style={{flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 * scale, marginTop: 14 * scale, marginBottom: 10 * scale}}>
              <Text numberOfLines={1} style={{color: '#9eafb9', fontSize: 13 * scale, flex: 1}}>
                {summaryParts.length > 0
                  ? summaryParts.join(' · ')
                  : `No collections supplied by ${activePeer.peerName} yet`}
              </Text>
              <View style={{flexDirection: 'row', alignItems: 'center', gap: 8 * scale}}>
                {counts.paused > 0 && onSetPeerDemandPolicy && renderButton({
                  label: 'Sync all',
                  onPress: () => onSetPeerDemandPolicy(activePeer.peerId, 'sync-all'),
                  compact: true,
                  scale,
                })}
                {counts.syncing > 0 && onSetPeerDemandPolicy && renderButton({
                  label: 'Pause all',
                  onPress: () => onSetPeerDemandPolicy(activePeer.peerId, 'pause-all'),
                  compact: true,
                  scale,
                })}
              </View>
            </View>
          )}

          {activePeer && activePeer.items.length > 0 ? (
            <FlatList
              style={{maxHeight: Math.round(230 * scale)}}
              data={activePeer.items}
              keyExtractor={item => item.scopeKey}
              ItemSeparatorComponent={() => <View style={{height: 8 * scale}} />}
              showsVerticalScrollIndicator={false}
              renderItem={({item, index}) => (
                <SyncItemRow
                  item={item}
                  peerName={activePeer.peerName}
                  scale={scale}
                  preferred={index === 0}
                  onPress={handleToggleItem}
                />
              )}
            />
          ) : (
            <View style={{paddingVertical: 24 * scale, alignItems: 'center'}}>
              <Text style={{color: '#d7e1e6', fontSize: 16 * scale, fontWeight: '600', textAlign: 'center'}}>
                {activePeer
                  ? `Waiting for collections from ${activePeer.peerName}`
                  : 'No paired devices yet'}
              </Text>
              <Text style={{color: '#8fa5b2', fontSize: 13.5 * scale, lineHeight: 20 * scale, textAlign: 'center', marginTop: 8 * scale, maxWidth: 560 * scale}}>
                {activePeer
                  ? `Open Fotos on ${activePeer.peerName} and choose collections to share with this TV. Available collections will appear here so you can choose what to sync.`
                  : 'Choose Pair device to connect your phone or browser library to this TV.'}
              </Text>
            </View>
          )}

          {activePeer && !activePeer.hasSupplyCatalog && activePeer.items.length > 0 && (
            <Text style={{color: '#708794', fontSize: 11.5 * scale, marginTop: 10 * scale}}>
              Showing collections currently shared by {activePeer.peerName}. Update Fotos on {activePeer.peerName} to browse and request additional collections directly from this TV.
            </Text>
          )}

          {onSetLiveAudience && (
            <View
              style={{
                marginTop: 14 * scale,
                paddingTop: 12 * scale,
                borderTopWidth: scale,
                borderTopColor: '#243542',
                gap: 8 * scale,
              }}
            >
              <View style={{flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 * scale}}>
                <Text style={{color: fireTvColors.accentText, fontSize: 11 * scale, fontWeight: '700', letterSpacing: 1.5 * scale}}>
                  LIVE STREAMS DEMAND
                </Text>
                <View style={{flexDirection: 'row', alignItems: 'center', gap: 8 * scale, flexWrap: 'wrap'}}>
                  {renderButton({
                    label: 'My devices (IoM)',
                    onPress: () => onSetLiveAudience({mode: 'iom'}),
                    active: (liveAudience?.mode ?? 'iom') === 'iom',
                    compact: true,
                    scale,
                  })}
                  {renderButton({
                    label: 'Selected people',
                    onPress: () => onSetLiveAudience({
                      mode: 'selected',
                      personIds: liveAudience?.personIds?.length
                        ? liveAudience.personIds
                        : mergedPeers.map(p => p.peerId),
                    }),
                    active: liveAudience?.mode === 'selected',
                    compact: true,
                    scale,
                  })}
                  {onRefreshLiveSources && renderButton({
                    label: 'Refresh',
                    onPress: onRefreshLiveSources,
                    compact: true,
                    scale,
                  })}
                </View>
              </View>
              {liveAudience?.mode === 'selected' && mergedPeers.length > 0 && (
                <View style={{flexDirection: 'row', alignItems: 'center', gap: 8 * scale, flexWrap: 'wrap'}}>
                  {mergedPeers.map(peer => {
                    const selectedIds = liveAudience.personIds ?? [];
                    const selected = selectedIds.includes(peer.peerId);
                    return (
                      <React.Fragment key={peer.peerId}>
                        {renderButton({
                          label: `${selected ? '✓ ' : ''}${peer.peerName}`,
                          onPress: () => {
                            const nextIds = selected
                              ? selectedIds.filter(id => id !== peer.peerId)
                              : [...selectedIds, peer.peerId];
                            onSetLiveAudience({
                              mode: 'selected',
                              ...(nextIds.length > 0 ? {personIds: nextIds} : {}),
                            });
                          },
                          active: selected,
                          compact: true,
                          scale,
                        })}
                      </React.Fragment>
                    );
                  })}
                </View>
              )}
            </View>
          )}

          {usbVolumes.length > 0 && (
            <View
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12 * scale,
                marginTop: 14 * scale,
                paddingTop: 12 * scale,
                borderTopWidth: scale,
                borderTopColor: '#243542',
              }}
            >
              <Text numberOfLines={1} style={{color: '#8bd3f5', fontSize: 12.5 * scale, flex: 1}}>
                USB Supply: {usbCollections.length} {usbCollections.length === 1 ? 'gallery' : 'galleries'} on {usbVolumes.map(v => v.label).join(', ')}
              </Text>
              {onRescanUsb && renderButton({
                label: 'Rescan USB',
                onPress: onRescanUsb,
                compact: true,
                scale,
              })}
            </View>
          )}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: '#040a12e8',
    alignItems: 'center',
    justifyContent: 'center',
  },
});
