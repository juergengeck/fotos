import React, {useEffect, useState} from 'react';
import {Modal, StyleSheet, Text, View} from 'react-native';
import {
  clampLiveFeedConfig,
  type FotosLiveDeviceCapabilities,
  type FotosLiveFeed,
  type FotosLiveFeedConfig,
  type FotosLiveQualityPreset,
} from '@refinio/fotos.core/live-streams';
import {fireTvColors} from './theme';

export interface LiveStreamInfoModalProps {
  visible: boolean;
  feed: FotosLiveFeed | null;
  deviceCapabilities: FotosLiveDeviceCapabilities;
  scale: number;
  width: number;
  onClose: () => void;
  onActivate: (feedId: string, config: FotosLiveFeedConfig) => void;
  onUpdateConfig: (feedId: string, config: FotosLiveFeedConfig) => void;
  onDeactivate: (feedId: string) => void;
  onDismiss: (feedId: string) => void;
  onOpenViewer?: (feed: FotosLiveFeed) => void;
  renderButton: (props: {
    label: string;
    onPress: () => void;
    preferred?: boolean;
    active?: boolean;
    compact?: boolean;
  }) => React.ReactNode;
}

const QUALITY_OPTIONS: readonly {id: FotosLiveQualityPreset; label: string}[] = [
  {id: 'auto', label: 'Auto'},
  {id: 'hd', label: 'HD'},
  {id: 'vga', label: 'VGA'},
  {id: 'qvga', label: 'QVGA'},
];

function sourceKindLabel(feed: FotosLiveFeed): string {
  if (feed.feedId.startsWith('supply:')) {
    return feed.ownerPeerName
      ? `LIVE SUPPLY · ${feed.ownerPeerName.toUpperCase()}`
      : 'LIVE SUPPLY · PEER STREAM';
  }
  switch (feed.sourceKind) {
    case 'local-microphone':
      return 'LOCAL MICROPHONE';
    case 'local-camera':
      return 'LOCAL CAMERA';
    case 'lan-esp32-quicvc':
      return 'DIRECT LAN CAMERA · QUICVC';
    case 'peer-webrtc':
      return 'SHARED PEER STREAM · WEBRTC';
    case 'remote-relay':
      return 'REMOTE STREAM';
  }
}

/**
 * TV D-pad focusable Stream Info & Config modal (info-first activation).
 *
 * Opened when selecting an `Available` live stream tile on Fire TV so the user
 * reviews source capabilities, transport, and device-bounded quality/cache
 * posture before turning it on into `Now`.
 */
export function LiveStreamInfoModal({
  visible,
  feed,
  deviceCapabilities,
  scale,
  width,
  onClose,
  onActivate,
  onUpdateConfig,
  onDeactivate,
  onDismiss,
  onOpenViewer,
  renderButton,
}: LiveStreamInfoModalProps) {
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
  const canChooseQuality = feed.capabilities.supportsQualityOverride;

  const setQuality = (qualityPreset: FotosLiveQualityPreset) => {
    setDraft(current =>
      current
        ? clampLiveFeedConfig({...current, qualityPreset}, feed.capabilities, deviceCapabilities)
        : current,
    );
  };

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose} supportedOrientations={['landscape']}>
      <View style={styles.backdrop}>
        <View
          style={{
            width: Math.min(width - 96 * scale, 720 * scale),
            padding: 28 * scale,
            borderRadius: 18 * scale,
            backgroundColor: '#14212b',
            borderWidth: 2 * scale,
            borderColor: isAvailable && feed.sourceKind === 'peer-webrtc' ? fireTvColors.accentBright : '#33444f',
          }}
        >
          <Text style={{color: fireTvColors.accentText, fontSize: 11.5 * scale, fontWeight: '700', letterSpacing: 1.8 * scale}}>
            {sourceKindLabel(feed)}
          </Text>
          <Text style={{color: '#f2f5f3', fontSize: 26 * scale, fontWeight: '700', marginTop: 6 * scale}}>
            {feed.title}
          </Text>
          <Text style={{color: '#9eb1bc', fontSize: 14.5 * scale, marginTop: 6 * scale}}>
            {isAvailable
              ? 'Available · Current state only (no history or recording buffer until turned on).'
              : 'Active in Now · Batched slow tile refresh in Gallery; full rate in fullscreen viewer.'}
          </Text>

          <View
            style={{
              marginTop: 18 * scale,
              padding: 14 * scale,
              borderRadius: 12 * scale,
              backgroundColor: '#0e1821',
              borderWidth: scale,
              borderColor: '#243542',
              gap: 8 * scale,
            }}
          >
            <Row
              label="Media"
              value={feed.capabilities.mediaKinds === 'av' ? 'Video + Audio' : feed.capabilities.mediaKinds === 'audio' ? 'Audio only' : 'Video only'}
              scale={scale}
            />
            {feed.capabilities.sensor && feed.capabilities.sensor !== 'unknown' ? (
              <Row label="Sensor" value={feed.capabilities.sensor} scale={scale} />
            ) : null}
            {feed.resolutionLabel || (feed.capabilities.maxWidth && feed.capabilities.maxHeight) ? (
              <Row
                label="Resolution"
                value={feed.resolutionLabel ?? `Up to ${feed.capabilities.maxWidth}×${feed.capabilities.maxHeight}`}
                scale={scale}
              />
            ) : null}
            {feed.subtitle ? <Row label="Source" value={feed.subtitle} scale={scale} /> : null}
            <Row
              label="TV Caching"
              value={
                deviceCapabilities.allowsLocalCache
                  ? `Bounded local cache (up to ${Math.max(1, Math.round(deviceCapabilities.maxCacheBytes / (1024 * 1024)))} MB)`
                  : 'Off (Fire TV flash budget protected; grid uses batched slow updates)'
              }
              scale={scale}
            />
          </View>

          {canChooseQuality ? (
            <View style={{marginTop: 16 * scale, gap: 8 * scale}}>
              <Text style={{color: '#dce5ea', fontSize: 13 * scale, fontWeight: '700'}}>
                Quality preset
              </Text>
              <View style={{flexDirection: 'row', gap: 10 * scale, flexWrap: 'wrap'}}>
                {QUALITY_OPTIONS.map(option => (
                  <React.Fragment key={option.id}>
                    {renderButton({
                      label: option.label,
                      compact: true,
                      active: draft.qualityPreset === option.id,
                      onPress: () => setQuality(option.id),
                    })}
                  </React.Fragment>
                ))}
              </View>
            </View>
          ) : null}

          {feed.error ? (
            <Text style={{color: '#f5a38a', fontSize: 13.5 * scale, marginTop: 14 * scale}}>
              {feed.error}
            </Text>
          ) : null}

          <View style={{flexDirection: 'row', justifyContent: 'flex-end', gap: 12 * scale, marginTop: 22 * scale}}>
            {isAvailable ? (
              <>
                {renderButton({label: 'Cancel', compact: true, onPress: onClose})}
                {renderButton({
                  label: feed.feedId.startsWith('supply:')
                    ? 'Dismiss'
                    : feed.sourceKind === 'peer-webrtc'
                      ? 'Decline'
                      : 'Dismiss',
                  compact: true,
                  onPress: () => {
                    onDismiss(feed.feedId);
                    onClose();
                  },
                })}
                {renderButton({
                  label: feed.feedId.startsWith('supply:')
                    ? 'Watch Live'
                    : feed.sourceKind === 'peer-webrtc'
                      ? 'Accept Stream'
                      : 'Turn On',
                  preferred: true,
                  active: true,
                  compact: true,
                  onPress: () => {
                    onActivate(feed.feedId, draft);
                    onClose();
                  },
                })}
              </>
            ) : (
              <>
                {renderButton({label: 'Close', compact: true, onPress: onClose})}
                {renderButton({
                  label: 'Turn Off',
                  compact: true,
                  onPress: () => {
                    onDeactivate(feed.feedId);
                    onClose();
                  },
                })}
                {renderButton({
                  label: 'Apply & Watch',
                  preferred: true,
                  active: true,
                  compact: true,
                  onPress: () => {
                    onUpdateConfig(feed.feedId, draft);
                    onOpenViewer?.(feed);
                    onClose();
                  },
                })}
              </>
            )}
          </View>
        </View>
      </View>
    </Modal>
  );
}

function Row({label, value, scale}: {label: string; value: string; scale: number}) {
  return (
    <View style={{flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 16 * scale}}>
      <Text style={{color: '#889ca8', fontSize: 13 * scale, fontWeight: '600'}}>{label}</Text>
      <Text numberOfLines={1} style={{color: '#edf2f0', fontSize: 13 * scale, fontWeight: '600', flexShrink: 1, textAlign: 'right'}}>
        {value}
      </Text>
    </View>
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
