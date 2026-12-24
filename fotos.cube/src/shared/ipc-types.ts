import type {
  FotosFolderMetadata,
  FotosIngestStatus,
  FotosMetadataPatch,
  FotosServiceBrowseData,
  FotosServiceBrowseParams,
  FotosServiceEntry,
  FotosServiceFoldersData,
  FotosServiceFoldersParams,
  FotosServiceResult,
  FotosServiceStatusData,
  FotosServiceUpdateMetadataData,
  FotosServiceUpdateMetadataParams,
} from '@refinio/fotos.core';
import type { FotosColorMode, FotosSettings, FotosSkin } from '@refinio/fotos.ui';

export interface FotosLibraryRoot {
  id: string;
  path: string;
  name: string;
  addedAt: string;
  lastOpenedAt: string;
}

export interface FotosCoreStatus {
  initialized: boolean;
  initializing: boolean;
  error: string | null;
  ownerId: string | null;
  instanceId: string | null;
  instanceName: string;
  email: string;
  storageDir: string;
  deviceName: string;
  platform: string;
  rangeServerPort: number | null;
  lanStreamUrl: string | null;
}

export interface LanPeerInfo {
  id: string;
  deviceName: string;
  platform: string;
  address: string;
  rangePort: number | null;
  ownerPrefix: string | null;
  lastSeenAt: number;
}

export interface FotosCubeAppearance {
  skin: FotosSkin;
  colorMode: FotosColorMode;
}

export interface FotosCubeSettingsState {
  settings: FotosSettings;
  appearance: FotosCubeAppearance;
  lanStreamingEnabled: boolean;
}

export interface FotosProgressEvent {
  phase: 'scanning' | 'processing' | 'writing' | 'done' | 'error';
  current: number;
  total: number;
  fileName?: string;
  folder?: string;
  status: FotosIngestStatus;
}

export interface FotosLibraryChangedEvent {
  activeLibraryPath: string | null;
  libraries: FotosLibraryRoot[];
  folder?: string;
}

export interface FotosSystemInfo {
  appName: string;
  version: string;
  platform: string;
  arch: string;
  electronVersion: string;
  nodeVersion: string;
}

export interface FotosDesktopApi {
  readonly isElectron: true;
  readonly platform: string;

  // Fotos service contract (mirrors fotos.core/service-contract.ts)
  status(): Promise<FotosServiceResult<FotosServiceStatusData>>;
  browse(params?: FotosServiceBrowseParams): Promise<FotosServiceResult<FotosServiceBrowseData>>;
  folders(params?: FotosServiceFoldersParams): Promise<FotosServiceResult<FotosServiceFoldersData>>;
  ingest(): Promise<FotosServiceResult<FotosIngestStatus>>;
  pause(): Promise<FotosServiceResult<FotosIngestStatus>>;
  resume(): Promise<FotosServiceResult<FotosIngestStatus>>;
  updateMetadata(
    params: FotosServiceUpdateMetadataParams,
  ): Promise<FotosServiceResult<FotosServiceUpdateMetadataData>>;

  // Desktop native library & file management
  openFolderDialog(): Promise<{ canceled: boolean; library: FotosLibraryRoot | null }>;
  listLibraries(): Promise<{ activeLibraryPath: string | null; libraries: FotosLibraryRoot[] }>;
  setActiveLibrary(libraryPath: string): Promise<{ ok: boolean; error?: string }>;
  removeLibrary(libraryPath: string): Promise<{ ok: boolean; libraries: FotosLibraryRoot[]; activeLibraryPath: string | null }>;
  rescan(): Promise<FotosServiceResult<FotosServiceStatusData>>;
  deletePhoto(sourcePath: string): Promise<{ ok: boolean; error?: string }>;
  revealInFileManager(relativePath: string): Promise<{ ok: boolean; error?: string }>;
  getMediaUrl(kind: 'thumb' | 'file', relativePath: string): Promise<string | null>;

  // Node ONE.core, settings, and LAN discovery
  getCoreStatus(): Promise<FotosCoreStatus>;
  getSettings(): Promise<FotosCubeSettingsState>;
  updateSettings(patch: {
    storage?: Partial<FotosSettings['storage']>;
    display?: Partial<FotosSettings['display']>;
    deviceName?: string;
    appearance?: Partial<FotosCubeAppearance>;
    lanStreamingEnabled?: boolean;
  }): Promise<FotosCubeSettingsState>;
  getLanPeers(): Promise<LanPeerInfo[]>;
  getSystemInfo(): Promise<FotosSystemInfo>;

  // Window controls
  minimizeWindow(): void;
  maximizeWindow(): void;
  closeWindow(): void;

  // Events pushed from main process
  onProgress(listener: (event: FotosProgressEvent) => void): () => void;
  onLibraryChanged(listener: (event: FotosLibraryChangedEvent) => void): () => void;
  onCoreStatusChanged(listener: (status: FotosCoreStatus) => void): () => void;
  onLanPeersChanged(listener: (peers: LanPeerInfo[]) => void): () => void;
  onMenuOpenFolder(listener: () => void): () => void;
  onMenuRescan(listener: () => void): () => void;
}

export type {
  FotosFolderMetadata,
  FotosIngestStatus,
  FotosMetadataPatch,
  FotosServiceBrowseData,
  FotosServiceBrowseParams,
  FotosServiceEntry,
  FotosServiceFoldersData,
  FotosServiceFoldersParams,
  FotosServiceResult,
  FotosServiceStatusData,
  FotosServiceUpdateMetadataData,
  FotosServiceUpdateMetadataParams,
};
