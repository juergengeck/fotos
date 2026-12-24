import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import type {
  FotosLibraryChangedEvent,
  FotosServiceBrowseParams,
  FotosServiceFoldersParams,
  FotosServiceUpdateMetadataParams,
} from '../../shared/ipc-types.js';
import type { FotosNodeCore } from '../core/fotos-node-core.js';
import type { FotosLibraryService } from '../services/fotos-library-service.js';
import type { LanDiscoveryService } from '../services/lan-discovery-service.js';
import type { FotosMediaRangeServer } from '../services/media-range-server.js';

export interface IpcRegistrationDeps {
  getMainWindow: () => BrowserWindow | null;
  core: FotosNodeCore;
  library: FotosLibraryService;
  rangeServer: FotosMediaRangeServer;
  lanDiscovery: LanDiscoveryService;
}

export function registerFotosIpc(deps: IpcRegistrationDeps): () => void {
  const { getMainWindow, core, library, rangeServer, lanDiscovery } = deps;

  const sendToRenderer = (channel: string, payload?: unknown) => {
    const win = getMainWindow();
    if (!win || win.isDestroyed()) return;
    win.webContents.send(channel, payload);
  };

  const emitLibraryChanged = (folder?: string) => {
    const state = core.getLibrariesState();
    const event: FotosLibraryChangedEvent = {
      activeLibraryPath: state.activeLibraryPath,
      libraries: state.libraries,
      folder,
    };
    sendToRenderer('fotos:library-changed', event);
  };

  const unsubProgress = library.onProgress((event) => {
    sendToRenderer('fotos:progress', event);
    if (event.phase === 'done') {
      emitLibraryChanged(event.folder);
    }
  });

  const unsubCore = core.onStatusChange((status) => {
    sendToRenderer('core:status-changed', status);
  });

  const unsubLan = lanDiscovery.onPeersChange((peers) => {
    sendToRenderer('lan:peers-changed', peers);
  });

  // ── Fotos Service Contract ─────────────────────────────────────────
  ipcMain.handle('fotos:status', () => library.status());
  ipcMain.handle('fotos:browse', (_event, params?: FotosServiceBrowseParams) => library.browse(params));
  ipcMain.handle('fotos:folders', (_event, params?: FotosServiceFoldersParams) => library.folders(params));
  ipcMain.handle('fotos:ingest', () => library.startIngest(0));
  ipcMain.handle('fotos:pause', () => library.pauseIngest());
  ipcMain.handle('fotos:resume', () => library.resumeIngest());
  ipcMain.handle('fotos:updateMetadata', (_event, params: FotosServiceUpdateMetadataParams) =>
    library.updateMetadata(params),
  );

  // ── Native Desktop Library & File Operations ───────────────────────
  ipcMain.handle('fotos:openFolderDialog', async () => {
    const win = getMainWindow();
    const result = win
      ? await dialog.showOpenDialog(win, {
          title: 'Open Photo Folder',
          properties: ['openDirectory'],
        })
      : await dialog.showOpenDialog({
          title: 'Open Photo Folder',
          properties: ['openDirectory'],
        });

    if (result.canceled || result.filePaths.length === 0) {
      return { canceled: true, library: null };
    }

    const selectedPath = result.filePaths[0];
    const saved = core.upsertLibrary(selectedPath);
    library.setRootDir(saved.path);
    emitLibraryChanged('');
    return { canceled: false, library: saved };
  });

  ipcMain.handle('fotos:listLibraries', () => core.getLibrariesState());

  ipcMain.handle('fotos:setActiveLibrary', (_event, libraryPath: string) => {
    if (!libraryPath || !fs.existsSync(libraryPath)) {
      return { ok: false, error: 'Selected folder no longer exists on disk' };
    }
    const ok = core.setActiveLibrary(libraryPath);
    if (!ok) {
      return { ok: false, error: 'Failed to activate library folder' };
    }
    library.setRootDir(libraryPath);
    emitLibraryChanged('');
    return { ok: true };
  });

  ipcMain.handle('fotos:removeLibrary', (_event, libraryPath: string) => {
    const next = core.removeLibrary(libraryPath);
    library.setRootDir(next.activeLibraryPath);
    emitLibraryChanged('');
    return { ok: true, ...next };
  });

  ipcMain.handle('fotos:rescan', () => {
    const rootDir = library.getRootDir();
    if (!rootDir) {
      return { success: false, error: 'No photo library folder is open' };
    }
    emitLibraryChanged('');
    return library.status();
  });

  ipcMain.handle('fotos:deletePhoto', async (_event, sourcePath: string) => {
    const resolved = library.resolveMediaFile('file', sourcePath);
    if (!resolved) {
      return { ok: false, error: 'Photo file not found inside active library' };
    }
    try {
      await shell.trashItem(resolved.absPath);
      const folder = sourcePath.includes('/') ? sourcePath.slice(0, sourcePath.lastIndexOf('/')) : '';
      emitLibraryChanged(folder);
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  });

  ipcMain.handle('fotos:revealInFileManager', (_event, relativePath: string) => {
    const resolved = library.resolveMediaFile('file', relativePath);
    if (!resolved) {
      const rootDir = library.getRootDir();
      if (rootDir && !relativePath) {
        void shell.openPath(rootDir);
        return { ok: true };
      }
      return { ok: false, error: 'File not found in active library' };
    }
    shell.showItemInFolder(path.resolve(resolved.absPath));
    return { ok: true };
  });

  ipcMain.handle('fotos:getMediaUrl', (_event, kind: 'thumb' | 'file', relativePath: string) => {
    const resolved = library.resolveMediaFile(kind, relativePath);
    if (!resolved) return null;
    try {
      return rangeServer.leaseFile(resolved.absPath, resolved.mime);
    } catch {
      return null;
    }
  });

  // ── ONE.core, Settings & LAN Discovery ─────────────────────────────
  ipcMain.handle('core:getStatus', () => core.getStatus());
  ipcMain.handle('core:getSettings', () => core.getSettingsState());
  ipcMain.handle('core:updateSettings', (_event, patch) => core.updateSettingsState(patch));
  ipcMain.handle('core:getLanPeers', () => lanDiscovery.getPeers());

  ipcMain.handle('system:getInfo', () => ({
    appName: app.getName(),
    version: app.getVersion(),
    platform: process.platform,
    arch: process.arch,
    electronVersion: process.versions.electron,
    nodeVersion: process.versions.node,
  }));

  // ── Window Controls ────────────────────────────────────────────────
  ipcMain.on('window:minimize', () => getMainWindow()?.minimize());
  ipcMain.on('window:maximize', () => {
    const win = getMainWindow();
    if (!win) return;
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
  });
  ipcMain.on('window:close', () => getMainWindow()?.close());

  return () => {
    unsubProgress();
    unsubCore();
    unsubLan();
  };
}
