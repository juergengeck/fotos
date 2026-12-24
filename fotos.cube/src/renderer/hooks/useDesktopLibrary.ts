import { useCallback, useEffect, useRef, useState } from 'react';
import {
  applyFotosMetadataPatchToRecord,
  decodeFotosServiceFaceData,
  normalizeFotosServiceManagedMode,
  type FotosFolderMetadata,
  type FotosIngestStatus,
  type FotosMetadataPatch,
  type FotosServiceEntry,
} from '@refinio/fotos.core';
import {
  DEFAULT_FOTOS_COLOR_MODE,
  DEFAULT_FOTOS_SKIN,
  DEFAULT_SETTINGS,
  applyFotosSkinToDocument,
  type DisplaySettings,
  type FotosColorMode,
  type FotosSettings,
  type FotosSkin,
  type PhotoEntry,
} from '@refinio/fotos.ui';
import type {
  FotosCoreStatus,
  FotosCubeAppearance,
  FotosLibraryRoot,
  FotosProgressEvent,
  FotosSystemInfo,
  LanPeerInfo,
} from '../../shared/ipc-types';

function serviceEntryToPhotoEntry(raw: FotosServiceEntry): PhotoEntry {
  const decodedFaces = decodeFotosServiceFaceData(raw.faceData);
  const entry: PhotoEntry = {
    hash: raw.hash ?? raw.streamId ?? raw.contentHash ?? raw.sourcePath,
    contentHash: raw.contentHash,
    name: raw.name ?? '',
    managed: normalizeFotosServiceManagedMode(raw.managed),
    sourcePath: raw.sourcePath,
    folderPath: raw.folderPath,
    mimeType: raw.mime,
    thumb: raw.thumb,
    tags: raw.tags ?? [],
    favorite: raw.favorite,
    capturedAt: raw.capturedAt,
    updatedAt: raw.updatedAt,
    exif: raw.exif,
    addedAt: raw.addedAt ?? new Date().toISOString(),
    size: raw.size ?? 0,
  };

  if (decodedFaces) {
    entry.faces = {
      count: decodedFaces.count,
      bboxes: decodedFaces.bboxes,
      scores: decodedFaces.scores,
      embeddings: decodedFaces.embeddings,
      crops: decodedFaces.crops,
    };
  }

  return entry;
}

export function useDesktopLibrary() {
  const api = window.fotosAPI;

  const [libraries, setLibraries] = useState<FotosLibraryRoot[]>([]);
  const [activeLibraryPath, setActiveLibraryPath] = useState<string | null>(null);
  const [folderName, setFolderName] = useState<string | null>(null);
  const [currentFolder, setCurrentFolder] = useState('');
  const [folderChildren, setFolderChildren] = useState<FotosFolderMetadata[]>([]);
  const [entries, setEntries] = useState<PhotoEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [ingestStatus, setIngestStatus] = useState<FotosIngestStatus | null>(null);
  const [progress, setProgress] = useState<FotosProgressEvent | null>(null);
  const [coreStatus, setCoreStatus] = useState<FotosCoreStatus | null>(null);
  const [lanPeers, setLanPeers] = useState<LanPeerInfo[]>([]);
  const [systemInfo, setSystemInfo] = useState<FotosSystemInfo | null>(null);
  const [settings, setSettings] = useState<FotosSettings>(DEFAULT_SETTINGS);
  const [appearance, setAppearance] = useState<FotosCubeAppearance>({
    skin: DEFAULT_FOTOS_SKIN,
    colorMode: DEFAULT_FOTOS_COLOR_MODE,
  });
  const [lanStreamingEnabled, setLanStreamingEnabled] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const thumbUrlCacheRef = useRef<Map<string, string>>(new Map());
  const currentFolderRef = useRef(currentFolder);
  currentFolderRef.current = currentFolder;

  // Apply skin/color mode to document
  useEffect(() => {
    const apply = () => applyFotosSkinToDocument(appearance.skin, appearance.colorMode);
    apply();
    if (appearance.colorMode !== 'system') return;
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    media.addEventListener('change', apply);
    return () => media.removeEventListener('change', apply);
  }, [appearance.skin, appearance.colorMode]);

  const loadFolder = useCallback(
    async (folder?: string) => {
      const target = folder ?? currentFolderRef.current;
      setLoading(true);
      try {
        const [statusRes, browseRes] = await Promise.all([
          api.status(),
          api.browse({ folder: target, limit: 2000 }),
        ]);

        if (statusRes.success) {
          setIngestStatus(statusRes.data);
          setFolderName(statusRes.data.folderName ?? null);
        }

        if (browseRes.success) {
          setEntries(browseRes.data.entries.map(serviceEntryToPhotoEntry));
          setFolderChildren(browseRes.data.children);
          setErrorMessage(null);
        } else {
          setErrorMessage(browseRes.error);
        }
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : String(err));
      } finally {
        setLoading(false);
      }
    },
    [api],
  );

  // Initial bootstrap from Electron main process
  useEffect(() => {
    let active = true;

    void (async () => {
      const [libState, core, settingsState, peers, sysInfo] = await Promise.all([
        api.listLibraries(),
        api.getCoreStatus(),
        api.getSettings(),
        api.getLanPeers(),
        api.getSystemInfo(),
      ]);
      if (!active) return;

      setLibraries(libState.libraries);
      setActiveLibraryPath(libState.activeLibraryPath);
      setCoreStatus(core);
      setSettings(settingsState.settings);
      setAppearance(settingsState.appearance);
      setLanStreamingEnabled(settingsState.lanStreamingEnabled);
      setLanPeers(peers);
      setSystemInfo(sysInfo);

      if (libState.activeLibraryPath) {
        await loadFolder('');
      } else {
        setLoading(false);
      }
    })();

    const unsubProgress = api.onProgress((event) => {
      setProgress(event.phase === 'done' ? null : event);
      setIngestStatus(event.status);
    });

    const unsubLibrary = api.onLibraryChanged((event) => {
      thumbUrlCacheRef.current.clear();
      setLibraries(event.libraries);
      setActiveLibraryPath(event.activeLibraryPath);
      const nextFolder = event.folder !== undefined ? event.folder : '';
      setCurrentFolder(nextFolder);
      if (event.activeLibraryPath) {
        void loadFolder(nextFolder);
      } else {
        setEntries([]);
        setFolderChildren([]);
        setFolderName(null);
        setLoading(false);
      }
    });

    const unsubCore = api.onCoreStatusChanged((next) => setCoreStatus(next));
    const unsubLan = api.onLanPeersChanged((next) => setLanPeers(next));
    const unsubMenuOpen = api.onMenuOpenFolder(() => {
      void api.openFolderDialog();
    });
    const unsubMenuRescan = api.onMenuRescan(() => {
      void loadFolder();
    });

    return () => {
      active = false;
      unsubProgress();
      unsubLibrary();
      unsubCore();
      unsubLan();
      unsubMenuOpen();
      unsubMenuRescan();
    };
  }, [api, loadFolder]);

  const openFolder = useCallback(async () => {
    const result = await api.openFolderDialog();
    if (!result.canceled && result.library) {
      thumbUrlCacheRef.current.clear();
      setCurrentFolder('');
    }
  }, [api]);

  const selectLibrary = useCallback(
    async (libraryPath: string) => {
      thumbUrlCacheRef.current.clear();
      setCurrentFolder('');
      const res = await api.setActiveLibrary(libraryPath);
      if (!res.ok && res.error) setErrorMessage(res.error);
    },
    [api],
  );

  const removeLibrary = useCallback(
    async (libraryPath: string) => {
      thumbUrlCacheRef.current.clear();
      await api.removeLibrary(libraryPath);
    },
    [api],
  );

  const navigateToFolder = useCallback(
    (folderPath: string) => {
      setCurrentFolder(folderPath);
      void loadFolder(folderPath);
    },
    [loadFolder],
  );

  const navigateUp = useCallback(() => {
    if (!currentFolderRef.current) return;
    const segments = currentFolderRef.current.split('/').filter(Boolean);
    segments.pop();
    const parent = segments.join('/');
    setCurrentFolder(parent);
    void loadFolder(parent);
  }, [loadFolder]);

  const startIngest = useCallback(async () => {
    const res = await api.ingest();
    if (res.success) setIngestStatus(res.data);
  }, [api]);

  const pauseIngest = useCallback(async () => {
    const res = await api.pause();
    if (res.success) setIngestStatus(res.data);
  }, [api]);

  const resumeIngest = useCallback(async () => {
    const res = await api.resume();
    if (res.success) setIngestStatus(res.data);
  }, [api]);

  const rescan = useCallback(async () => {
    thumbUrlCacheRef.current.clear();
    await loadFolder(currentFolderRef.current);
  }, [loadFolder]);

  const updatePhotoMetadata = useCallback(
    async (hash: string, patch: FotosMetadataPatch): Promise<PhotoEntry> => {
      const target = entries.find((item) => item.hash === hash);
      if (!target) {
        throw new Error('Photo not found');
      }

      const res = await api.updateMetadata({
        hash,
        sourcePath: target.sourcePath,
        folder: target.folderPath ?? currentFolderRef.current,
        patch,
      });

      if (!res.success) {
        throw new Error(res.error);
      }

      const updated = serviceEntryToPhotoEntry(res.data.entry);
      const merged: PhotoEntry = {
        ...target,
        ...applyFotosMetadataPatchToRecord(target, patch),
        ...updated,
      };
      setEntries((prev) => prev.map((item) => (item.hash === hash ? merged : item)));
      return merged;
    },
    [api, entries],
  );

  const deletePhoto = useCallback(
    async (hash: string) => {
      const target = entries.find((item) => item.hash === hash);
      if (!target?.sourcePath) return;
      const res = await api.deletePhoto(target.sourcePath);
      if (res.ok) {
        setEntries((prev) => prev.filter((item) => item.hash !== hash));
      } else if (res.error) {
        setErrorMessage(res.error);
      }
    },
    [api, entries],
  );

  const revealInFileManager = useCallback(
    async (relativePath: string) => {
      await api.revealInFileManager(relativePath);
    },
    [api],
  );

  const getCachedThumbUrl = useCallback((entry: PhotoEntry): string | null => {
    const key = entry.thumb ?? entry.sourcePath ?? '';
    return key ? thumbUrlCacheRef.current.get(key) ?? null : null;
  }, []);

  const getThumbUrl = useCallback(
    async (entry: PhotoEntry): Promise<string | null> => {
      const key = entry.thumb ?? entry.sourcePath ?? '';
      if (!key) return null;
      const cached = thumbUrlCacheRef.current.get(key);
      if (cached) return cached;

      const kind: 'thumb' | 'file' = entry.thumb ? 'thumb' : 'file';
      const url = await api.getMediaUrl(kind, key);
      if (url) {
        thumbUrlCacheRef.current.set(key, url);
      }
      return url;
    },
    [api],
  );

  const getFileUrl = useCallback(
    async (relativePath: string): Promise<string> => {
      const url = await api.getMediaUrl('file', relativePath);
      return url ?? '';
    },
    [api],
  );

  const updateStorage = useCallback(
    (updates: Partial<FotosSettings['storage']>) => {
      setSettings((prev) => ({ ...prev, storage: { ...prev.storage, ...updates } }));
      void api.updateSettings({ storage: updates });
    },
    [api],
  );

  const updateDisplay = useCallback(
    (updates: Partial<DisplaySettings>) => {
      setSettings((prev) => ({ ...prev, display: { ...prev.display, ...updates } }));
      void api.updateSettings({ display: updates });
    },
    [api],
  );

  const updateDeviceName = useCallback(
    (deviceName: string) => {
      setSettings((prev) => ({ ...prev, device: { ...prev.device, name: deviceName } }));
      void api.updateSettings({ deviceName });
    },
    [api],
  );

  const updateSkin = useCallback(
    (skin: FotosSkin) => {
      setAppearance((prev) => ({ ...prev, skin }));
      void api.updateSettings({ appearance: { skin } });
    },
    [api],
  );

  const updateColorMode = useCallback(
    (colorMode: FotosColorMode) => {
      setAppearance((prev) => ({ ...prev, colorMode }));
      void api.updateSettings({ appearance: { colorMode } });
    },
    [api],
  );

  const updateLanStreaming = useCallback(
    (enabled: boolean) => {
      setLanStreamingEnabled(enabled);
      void api.updateSettings({ lanStreamingEnabled: enabled });
    },
    [api],
  );

  return {
    libraries,
    activeLibraryPath,
    isOpen: Boolean(activeLibraryPath),
    folderName,
    currentFolder,
    folderChildren,
    entries,
    loading,
    ingestStatus,
    progress,
    coreStatus,
    lanPeers,
    systemInfo,
    settings,
    appearance,
    lanStreamingEnabled,
    errorMessage,
    clearError: () => setErrorMessage(null),
    openFolder,
    selectLibrary,
    removeLibrary,
    navigateToFolder,
    navigateUp,
    startIngest,
    pauseIngest,
    resumeIngest,
    rescan,
    updatePhotoMetadata,
    deletePhoto,
    revealInFileManager,
    getCachedThumbUrl,
    getThumbUrl,
    getFileUrl,
    updateStorage,
    updateDisplay,
    updateDeviceName,
    updateSkin,
    updateColorMode,
    updateLanStreaming,
  };
}
