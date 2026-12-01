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

export interface FireTvAppProps {
  status: 'starting' | 'ready' | 'error';
  error?: string;
  photos: FirePhoto[];
  deviceName: string;
  pairingUrl?: string;
  pairingBusy: boolean;
  pairingConnected?: boolean;
  pairingError?: string;
  cacheStats?: FireTvCacheStatus;
  onPair: () => void;
  onClosePairing: () => void;
  onRetry: () => void;
  onTouchPhoto?: (id: string) => void;
}
