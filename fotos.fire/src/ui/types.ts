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
  peerInstanceId: string;
  peerName: string;
  phase: 'offered' | 'connecting' | 'live' | 'error';
  schema: 'video/camera' | 'video/screen' | 'media/av';
  streamUrl?: string;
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
  onPair: () => void;
  onClosePairing: () => void;
  onRespondKeyMismatch?: (trust: boolean) => void;
  onRetry: () => void;
  onTouchPhoto?: (id: string) => void;
  onOpenVideoStream?: (id: string) => void;
  onCloseVideoStream?: (id: string) => void;
  onAcceptLiveCast?: (sessionId: string) => void;
  onRejectLiveCast?: (sessionId: string) => void;
  onStopLiveCast?: () => void;
  onOpenVoice?: (context?: {photoId?: string; collectionId?: string}) => void;
  onCloseVoice?: () => void;
  onGrantVoiceConsent?: () => void;
  onOpenVoiceSettings?: () => void;
  onRescanUsb?: () => void;
  onToggleCollectionDemand?: (peerId: string, item: FireTvPeerSyncItem) => void;
  onSetPeerDemandPolicy?: (peerId: string, action: 'sync-all' | 'pause-all') => void;
}
