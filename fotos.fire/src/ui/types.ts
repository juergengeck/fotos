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
  /** Owning collection id (e.g. `shared` or `usb:<vol>:<folder>`). */
  collectionId?: string;
  /** Human-readable collection name shown in the TV collection bar. */
  collectionName?: string;
  /** Origin of the photo: encrypted ONE share or attached USB storage. */
  source?: 'shared' | 'usb';
}

export interface FireCollection {
  id: string;
  name: string;
  source: 'shared' | 'usb';
  count: number;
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
  startupStage?: string;
  startupProgress?: number;
  error?: string;
  photos: FirePhoto[];
  collections?: FireCollection[];
  usbVolumes?: FireUsbVolume[];
  voice?: FireVoiceStatus;
  peers?: FireTvPeerStatus[];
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
}
