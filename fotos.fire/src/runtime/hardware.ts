import {requireOptionalNativeModule} from 'expo-modules-core';

export interface NativeStorageVolume {
  id: string;
  label: string;
  uuid?: string | null;
  rootPath?: string | null;
  rootReadable: boolean;
  rootWritable: boolean;
  appFilesPath?: string | null;
  appFilesWritable: boolean;
  removable: boolean;
  totalBytes: number;
  freeBytes: number;
}

export interface NativeDirEntry {
  name: string;
  path: string;
  isDirectory: boolean;
  size: number;
  mtime: number;
}

export interface NativeThumbnailResult {
  ok: boolean;
  width?: number;
  height?: number;
  bytes?: number;
  error?: string;
}

export interface NativeAudioInputDevice {
  id: number;
  type: number;
  name: string;
  address?: string;
  isUsb: boolean;
}

export interface NativeVoiceStartResult {
  ok: boolean;
  sessionId?: string;
  sampleRate?: number;
  source?: 'fire-remote' | 'usb' | string;
  error?: string;
}

export interface NativeVoiceStateEvent {
  sessionId?: string;
  state: 'armed' | 'speaking' | 'stopped' | 'error';
  source?: string;
  reason?: string;
  error?: string;
}

export interface NativeVoiceChunkEvent {
  sessionId: string;
  utteranceId: string;
  seq: number;
  pcmBase64: string;
  sampleRate: number;
  channels: number;
  rms: number;
  peak: number;
}

export interface NativeVoiceUtteranceEndEvent {
  sessionId: string;
  utteranceId: string;
  totalChunks: number;
  durationMs: number;
  reason: 'release' | 'silence' | 'stopped' | string;
}

export interface NativeStorageChangedEvent {
  action: string;
  uri?: string;
}

export interface NativePermissionResponse {
  granted?: boolean;
  status?: string;
}

export interface FotosFireHardwareNativeModule {
  listStorageVolumes(): Promise<NativeStorageVolume[]>;
  listDirectory(dirPath: string): Promise<NativeDirEntry[]>;
  readTextFile(filePath: string): Promise<string | null>;
  writeTextFile(filePath: string, content: string): Promise<boolean>;
  generateThumbnail(sourcePath: string, targetPath: string, maxEdge: number): Promise<NativeThumbnailResult>;
  hasRecordAudioPermission(): Promise<boolean>;
  requestRecordAudioPermission(): Promise<boolean | NativePermissionResponse>;
  openAppPermissionsSettings(): Promise<boolean>;
  openAllFilesAccessSettings(): Promise<boolean>;
  listAudioInputDevices(): Promise<NativeAudioInputDevice[]>;
  startVoiceCapture(sampleRate?: number, chunkMs?: number): Promise<NativeVoiceStartResult>;
  stopVoiceCapture(): Promise<boolean>;
  playPcmBase64(pcmBase64: string, sampleRate?: number): Promise<boolean>;
  stopPlayback(): Promise<boolean>;
  addListener(eventName: 'onStorageChanged', listener: (event: NativeStorageChangedEvent) => void): {remove(): void};
  addListener(eventName: 'onVoiceState', listener: (event: NativeVoiceStateEvent) => void): {remove(): void};
  addListener(eventName: 'onVoiceChunk', listener: (event: NativeVoiceChunkEvent) => void): {remove(): void};
  addListener(eventName: 'onVoiceUtteranceEnd', listener: (event: NativeVoiceUtteranceEndEvent) => void): {remove(): void};
}

let cached: FotosFireHardwareNativeModule | null | undefined;

export function getFireHardwareModule(): FotosFireHardwareNativeModule | null {
  if (cached !== undefined) return cached;
  try {
    const mod = requireOptionalNativeModule('FotosFireHardware') as unknown as FotosFireHardwareNativeModule | null;
    cached = mod ?? null;
  } catch {
    cached = null;
  }
  return cached;
}

export function isPermissionGranted(result: boolean | NativePermissionResponse | null | undefined): boolean {
  if (typeof result === 'boolean') return result;
  if (!result || typeof result !== 'object') return false;
  if (typeof result.granted === 'boolean') return result.granted;
  return result.status === 'granted';
}
