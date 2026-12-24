import type {FotosLiveFeedConfig} from '@refinio/fotos.core/live-streams';
import type {FotosLiveAudienceFilter} from '@refinio/fotos.core/live-stream-sync';
import type {FireTvGalleryLiveSnapshot} from '../runtime/liveFeeds';

export interface FirePhoto {
  id: string;
  name: string;
  thumbnailUri?: string;
  mediaUri?: string;
  mimeType?: string;
  favorite?: boolean;
  /** True when the TV-HD preview bytes are already cached on this device. */
  hdCached?: boolean;
  takenAt?: string;
  /** Entry content hash for videos whose originals stream on demand. */
  contentHash?: string;
  /** Lease-bound playback URL from the sender's range server. */
  streamUrl?: string;
  /** Live lease behind `streamUrl`; closed on unmount, revoke, or retire. */
  streamLeaseId?: string;
  /** True when the lease open failed; the poster stays with a retry hint. */
  streamFailed?: boolean;
  /** Primary owning gallery/collection id (e.g. `shared:<cert>` or `usb:<vol>:<folder>`). */
  collectionId?: string;
  /** All gallery/collection ids this photo belongs to (supports multi-collection shares). */
  collectionIds?: string[];
  /** Human-readable primary gallery/collection name. */
  collectionName?: string;
  /** Origin of the photo: encrypted ONE share or attached USB storage. */
  source?: 'shared' | 'usb';
}

export interface FireCollection {
  id: string;
  name: string;
  source: 'shared' | 'usb';
  count: number;
  /** Best cover thumbnail or image URI for the gallery card. */
  coverUri?: string;
  /** Share scope kind when `source === 'shared'`. */
  scopeKind?: 'gallery' | 'collection' | 'person';
  /** Sharing peer person ID when `source === 'shared'`. */
  issuerId?: string;
  /** Human-readable sharing peer name when `source === 'shared'`. */
  issuerName?: string;
  volumeLabel?: string;
  dateRangeStart?: string;
  dateRangeEnd?: string;
}

export interface FireUsbVolume {
  id: string;
  label: string;
  writable: boolean;
  totalBytes: number;
  freeBytes: number;
}

export interface FireVoiceStatus {
  open: boolean;
  permissionGranted: boolean;
  state: 'idle' | 'armed' | 'speaking' | 'error';
  source?: string;
  rms: number;
  peak: number;
  streamingToPeer?: string;
  chunksSent: number;
  utterancesSent: number;
  lastReplyText?: string;
  error?: string;
}

export interface FireTvCacheStatus {
  files: number;
  bytes: number;
  budgetBytes: number;
}

export interface FireTvKeyMismatchPrompt {
  remotePersonId: string;
  remotePersonPublicKey: string;
  remoteRoutePublicKey: string;
  message: string;
}

export interface FireTvPeerStatus {
  id: string;
  name: string;
  connected: boolean;
}

export interface FireTvPeerSyncItem {
  scopeKey: string;
  scopeKind: 'gallery' | 'collection' | 'person';
  scopeId: string;
  name: string;
  photoCount: number;
  authorization: 'approved' | 'revoked' | 'unapproved';
  demandState: 'syncing' | 'paused' | 'requested' | 'available';
  galleryId?: string;
}

export interface FireTvPeerSyncOverview {
  peerId: string;
  peerName: string;
  connected: boolean;
  hasSupplyCatalog: boolean;
  items: FireTvPeerSyncItem[];
}

export interface FireTvSyncActivity {
  active: boolean;
  receivedCount: number;
}

export interface FireTvLiveCastState {
  sessionId: string;
  /** Native feed channel identifier for multi-feed direct QuicVC views. */
  feedId?: string;
  /** Origin supplied stream ID when fulfilled over WebRTC (e.g. `local:cam:back`). */
  streamId?: string;
  /** Supplier person ID when resolved from the authenticated CHUM lane. */
  peerPersonId?: string;
  peerInstanceId: string;
  peerName: string;
  phase: 'offered' | 'connecting' | 'live' | 'error';
  schema: 'video/camera' | 'video/screen' | 'media/av';
  streamUrl?: string;
  /** Direct LAN QuicVC ME32 camera frame URI (Path B, rendered natively without WebRTC transcode). */
  frameUri?: string;
  transportKind?: 'webrtc-live-cast' | 'direct-quicvc';
  /** Active resolution badge (e.g. "1280×720"). */
  resolution?: string;
  /** Active target/measured FPS badge. */
  fps?: number;
  error?: string;
}

export interface FireTvAppProps {
  status: 'starting' | 'ready' | 'error';
  /** True while a persisted boot snapshot is shown before live verification completes. */
  booting?: boolean;
  startupStage?: string;
  startupProgress?: number;
  error?: string;
  photos: FirePhoto[];
  collections?: FireCollection[];
  usbVolumes?: FireUsbVolume[];
  voice?: FireVoiceStatus;
  peers?: FireTvPeerStatus[];
  peerSync?: FireTvPeerSyncOverview[];
  deviceName: string;
  pairingUrl?: string;
  pairingBusy: boolean;
  pairingFinishing?: boolean;
  pairingConnected?: boolean;
  pairingError?: string;
  pairingKeyMismatch?: FireTvKeyMismatchPrompt;
  syncActivity?: FireTvSyncActivity;
  cacheStats?: FireTvCacheStatus;
  liveCast?: FireTvLiveCastState;
  /** All active/offered live feeds (WebRTC + direct LAN QuicVC) combined for multi-feed wall view. */
  liveFeeds?: FireTvLiveCastState[];
  /** Unified Gallery live-stream projection (`Now` & `Available`, including local mics, LAN cameras, and peer offers). */
  galleryLive?: FireTvGalleryLiveSnapshot;
  onPair: () => void;
  onClosePairing: () => void;
  onRespondKeyMismatch?: (trust: boolean) => void;
  onRetry: () => void;
  onTouchPhoto?: (id: string) => void;
  onOpenVideoStream?: (id: string) => void;
  onCloseVideoStream?: (id: string) => void;
  onAcceptLiveCast?: (sessionId: string) => void;
  onRejectLiveCast?: (sessionId: string) => void;
  onStopLiveFeed?: (sessionId: string) => void;
  onStopLiveCast?: () => void;
  onActivateLiveFeed?: (feedId: string, config?: Partial<FotosLiveFeedConfig>) => void;
  onDeactivateLiveFeed?: (feedId: string) => void;
  onDismissLiveFeed?: (feedId: string) => void;
  onUpdateLiveFeedConfig?: (feedId: string, config: Partial<FotosLiveFeedConfig>) => void;
  onSetVisibleLiveFeeds?: (feedIds: string[]) => void;
  onRefreshLiveSources?: () => void;
  onSetLiveAudience?: (filter: FotosLiveAudienceFilter) => void;
  onOpenVoice?: (context?: {photoId?: string; collectionId?: string}) => void;
  onCloseVoice?: () => void;
  onGrantVoiceConsent?: () => void;
  onOpenVoiceSettings?: () => void;
  onRescanUsb?: () => void;
  onToggleCollectionDemand?: (peerId: string, item: FireTvPeerSyncItem) => void;
  onSetPeerDemandPolicy?: (peerId: string, action: 'sync-all' | 'pause-all') => void;
}
