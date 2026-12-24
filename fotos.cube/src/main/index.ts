import { app, BrowserWindow, Menu, nativeImage, safeStorage, shell } from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FotosNodeCore, type SecretProtector } from './core/fotos-node-core.js';
import { registerFotosIpc } from './ipc/register-ipc.js';
import { FotosLibraryService } from './services/fotos-library-service.js';
import { LanDiscoveryService } from './services/lan-discovery-service.js';
import { FotosMediaRangeServer } from './services/media-range-server.js';
import { getAppPaths } from './utils/app-paths.js';

app.setName('Fotos');

const overriddenUserData = process.env.FOTOS_USER_DATA_DIRECTORY?.trim();
if (overriddenUserData) {
  app.setPath('userData', overriddenUserData);
}

const disableSingleInstanceLock = process.env.FOTOS_DISABLE_SINGLE_INSTANCE_LOCK === 'true';
if (!disableSingleInstanceLock) {
  const gotLock = app.requestSingleInstanceLock();
  if (!gotLock) {
    app.quit();
    process.exit(0);
  }
}

let mainWindow: BrowserWindow | null = null;
let core: FotosNodeCore | null = null;
let library: FotosLibraryService | null = null;
let rangeServer: FotosMediaRangeServer | null = null;
let lanDiscovery: LanDiscoveryService | null = null;
let unregisterIpc: (() => void) | null = null;
let isShuttingDown = false;

const electronSecretProtector: SecretProtector = {
  isAvailable: () => safeStorage.isEncryptionAvailable(),
  encrypt: (plainText: string) => safeStorage.encryptString(plainText).toString('base64'),
  decrypt: (cipherText: string) => safeStorage.decryptString(Buffer.from(cipherText, 'base64')),
};

async function createNativeThumbnail(
  filePath: string,
  options: { maxSize: number; quality: number },
): Promise<Uint8Array> {
  const image = nativeImage.createFromPath(filePath);
  if (image.isEmpty()) {
    throw new Error(`Unsupported image for nativeImage thumbnail: ${path.basename(filePath)}`);
  }

  const { width, height } = image.getSize();
  const maxEdge = Math.max(width, height);
  const resized =
    maxEdge > options.maxSize
      ? width >= height
        ? image.resize({ width: options.maxSize, quality: 'good' })
        : image.resize({ height: options.maxSize, quality: 'good' })
      : image;

  return new Uint8Array(resized.toJPEG(Math.max(1, Math.min(100, options.quality))));
}

function buildAppMenu(): void {
  const isMac = process.platform === 'darwin';
  const sendMenuAction = (channel: 'menu:open-folder' | 'menu:rescan') => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send(channel);
    }
  };

  const template: Electron.MenuItemConstructorOptions[] = [
    ...(isMac
      ? [
          {
            label: app.name,
            submenu: [
              { role: 'about' as const },
              { type: 'separator' as const },
              { role: 'services' as const },
              { type: 'separator' as const },
              { role: 'hide' as const },
              { role: 'hideOthers' as const },
              { role: 'unhide' as const },
              { type: 'separator' as const },
              { role: 'quit' as const },
            ],
          },
        ]
      : []),
    {
      label: 'File',
      submenu: [
        {
          label: 'Open Photo Folder…',
          accelerator: 'CmdOrCtrl+O',
          click: () => sendMenuAction('menu:open-folder'),
        },
        {
          label: 'Rescan Library',
          accelerator: 'CmdOrCtrl+R',
          click: () => sendMenuAction('menu:rescan'),
        },
        { type: 'separator' },
        isMac ? { role: 'close' } : { role: 'quit' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: 'Window',
      submenu: [
        { role: 'minimize' },
        { role: 'zoom' },
        ...(isMac ? [{ type: 'separator' as const }, { role: 'front' as const }] : [{ role: 'close' as const }]),
      ],
    },
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow(): void {
  const { renderer, preload, assets, devServerUrl } = getAppPaths();
  const iconCandidate = path.join(assets, 'icons', 'icon-512.png');
  const windowIcon = fs.existsSync(iconCandidate) ? iconCandidate : undefined;

  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 920,
    minHeight: 620,
    title: 'Fotos',
    icon: windowIcon,
    backgroundColor: '#111111',
    show: false,
    ...(process.platform === 'darwin'
      ? {
          titleBarStyle: 'hiddenInset' as const,
          trafficLightPosition: { x: 16, y: 16 },
        }
      : {}),
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      webSecurity: true,
      preload,
    },
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://') || url.startsWith('http://')) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  if (devServerUrl) {
    void mainWindow.loadURL(devServerUrl);
    if (process.env.FOTOS_OPEN_DEVTOOLS === 'true') {
      mainWindow.webContents.openDevTools();
    }
  } else {
    void mainWindow.loadFile(path.join(renderer, 'index.html'));
  }
}

async function bootMainServices(): Promise<void> {
  const userDataDir = app.getPath('userData');
  core = new FotosNodeCore({
    userDataDir,
    secretProtector: electronSecretProtector,
  });

  library = new FotosLibraryService({
    thumbnailGenerator: createNativeThumbnail,
  });

  const savedLibraries = core.getLibrariesState();
  if (savedLibraries.activeLibraryPath) {
    library.setRootDir(savedLibraries.activeLibraryPath);
  }

  rangeServer = new FotosMediaRangeServer({ host: '127.0.0.1' });
  const rangePort = await rangeServer.start();
  core.setRangeServerInfo(rangePort, rangeServer.getLanUrl());

  lanDiscovery = new LanDiscoveryService(() => {
    const status = core?.getStatus();
    return {
      id: status?.instanceId ?? `fotos-cube-${os.hostname()}`,
      deviceName: status?.deviceName ?? os.hostname(),
      platform: process.platform,
      rangePort: rangeServer?.getPort() ?? null,
      ownerPrefix: status?.ownerId ? status.ownerId.slice(0, 12) : null,
    };
  });

  unregisterIpc = registerFotosIpc({
    getMainWindow: () => mainWindow,
    core,
    library,
    rangeServer,
    lanDiscovery,
  });

  void lanDiscovery.start();
  void core.init().catch((error) => {
    console.error('[FotosCube] ONE.core initialization failed:', error);
  });
}

async function shutdownMainServices(): Promise<void> {
  if (isShuttingDown) return;
  isShuttingDown = true;

  unregisterIpc?.();
  unregisterIpc = null;

  library?.pauseIngest();
  lanDiscovery?.stop();
  await rangeServer?.stop();
  await core?.shutdown();
}

app.on('second-instance', () => {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.focus();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow();
  }
});

app.on('before-quit', (event) => {
  if (isShuttingDown) return;
  event.preventDefault();
  void shutdownMainServices().finally(() => {
    app.quit();
  });
});

void app.whenReady().then(async () => {
  buildAppMenu();
  await bootMainServices();
  createWindow();
});
