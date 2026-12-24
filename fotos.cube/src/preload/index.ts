import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type {
  FotosCoreStatus,
  FotosDesktopApi,
  FotosLibraryChangedEvent,
  FotosProgressEvent,
  LanPeerInfo,
} from '../shared/ipc-types.js';

function subscribe<T>(channel: string, listener: (payload: T) => void): () => void {
  const handler = (_event: IpcRendererEvent, payload: T) => listener(payload);
  ipcRenderer.on(channel, handler);
  return () => {
    ipcRenderer.removeListener(channel, handler);
  };
}

function subscribeVoid(channel: string, listener: () => void): () => void {
  const handler = () => listener();
  ipcRenderer.on(channel, handler);
  return () => {
    ipcRenderer.removeListener(channel, handler);
  };
}

const fotosAPI: FotosDesktopApi = {
  isElectron: true,
  platform: process.platform,

  status: () => ipcRenderer.invoke('fotos:status'),
  browse: (params) => ipcRenderer.invoke('fotos:browse', params),
  folders: (params) => ipcRenderer.invoke('fotos:folders', params),
  ingest: () => ipcRenderer.invoke('fotos:ingest'),
  pause: () => ipcRenderer.invoke('fotos:pause'),
  resume: () => ipcRenderer.invoke('fotos:resume'),
  updateMetadata: (params) => ipcRenderer.invoke('fotos:updateMetadata', params),

  openFolderDialog: () => ipcRenderer.invoke('fotos:openFolderDialog'),
  listLibraries: () => ipcRenderer.invoke('fotos:listLibraries'),
  setActiveLibrary: (libraryPath) => ipcRenderer.invoke('fotos:setActiveLibrary', libraryPath),
  removeLibrary: (libraryPath) => ipcRenderer.invoke('fotos:removeLibrary', libraryPath),
  rescan: () => ipcRenderer.invoke('fotos:rescan'),
  deletePhoto: (sourcePath) => ipcRenderer.invoke('fotos:deletePhoto', sourcePath),
  revealInFileManager: (relativePath) => ipcRenderer.invoke('fotos:revealInFileManager', relativePath),
  getMediaUrl: (kind, relativePath) => ipcRenderer.invoke('fotos:getMediaUrl', kind, relativePath),

  getCoreStatus: () => ipcRenderer.invoke('core:getStatus'),
  getSettings: () => ipcRenderer.invoke('core:getSettings'),
  updateSettings: (patch) => ipcRenderer.invoke('core:updateSettings', patch),
  getLanPeers: () => ipcRenderer.invoke('core:getLanPeers'),
  getSystemInfo: () => ipcRenderer.invoke('system:getInfo'),

  minimizeWindow: () => ipcRenderer.send('window:minimize'),
  maximizeWindow: () => ipcRenderer.send('window:maximize'),
  closeWindow: () => ipcRenderer.send('window:close'),

  onProgress: (listener: (event: FotosProgressEvent) => void) => subscribe('fotos:progress', listener),
  onLibraryChanged: (listener: (event: FotosLibraryChangedEvent) => void) =>
    subscribe('fotos:library-changed', listener),
  onCoreStatusChanged: (listener: (status: FotosCoreStatus) => void) =>
    subscribe('core:status-changed', listener),
  onLanPeersChanged: (listener: (peers: LanPeerInfo[]) => void) =>
    subscribe('lan:peers-changed', listener),
  onMenuOpenFolder: (listener: () => void) => subscribeVoid('menu:open-folder', listener),
  onMenuRescan: (listener: () => void) => subscribeVoid('menu:rescan', listener),
};

contextBridge.exposeInMainWorld('fotosAPI', fotosAPI);
