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

export interface FireTvAppProps {
  status: 'starting' | 'ready' | 'error';
  startupStage?: string;
  startupProgress?: number;
  error?: string;
  photos: FirePhoto[];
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
  onPair: () => void;
  onClosePairing: () => void;
  onRespondKeyMismatch?: (trust: boolean) => void;
  onRetry: () => void;
  onTouchPhoto?: (id: string) => void;
}
