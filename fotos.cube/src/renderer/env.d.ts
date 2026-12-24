/// <reference types="vite/client" />
import type { FotosDesktopApi } from '../shared/ipc-types.js';

declare global {
  interface Window {
    fotosAPI: FotosDesktopApi;
  }
}

export {};
