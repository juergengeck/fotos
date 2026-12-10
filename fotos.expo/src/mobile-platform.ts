import { Platform } from 'react-native';

export type FotosMobileRuntimePlatform = 'ios' | 'android' | 'unknown';
export type FotosInstancePlatform =
  | FotosMobileRuntimePlatform
  | 'cube'
  | 'browser'
  | 'headless'
  | 'html'
  | 'fire';

export interface FotosPlatformCapabilities {
  currentPlatform: FotosMobileRuntimePlatform;
  platformLabel: string;
  supportsLocalNetworkDiscovery: boolean;
  supportsVerifiedPeerCollection: boolean;
  supportsPeerPairing: boolean;
  supportsUdpHandshake: boolean;
  supportsPhotoLibrarySync: boolean;
  supportsShareInbox: boolean;
  supportsLocalModels: boolean;
  supportsLocalMLX: boolean;
}

export interface FotosPlatformDefaults {
  storageDirectory: string;
  localDeviceType: string;
  localInstancePlatform: FotosInstancePlatform;
  defaultDeviceDisplayName: string;
  defaultInstanceName: string;
  appLabel: string;
}

function getCurrentPlatform(): FotosMobileRuntimePlatform {
  if (Platform.OS === 'ios') {
    return 'ios';
  }

  if (Platform.OS === 'android') {
    return 'android';
  }

  return 'unknown';
}

export function getFotosPlatformCapabilities(): FotosPlatformCapabilities {
  const currentPlatform = getCurrentPlatform();

  if (currentPlatform === 'ios') {
    return {
      currentPlatform,
      platformLabel: 'iOS',
      supportsLocalNetworkDiscovery: true,
      supportsVerifiedPeerCollection: true,
      supportsPeerPairing: true,
      supportsUdpHandshake: true,
      supportsPhotoLibrarySync: true,
      supportsShareInbox: true,
      supportsLocalModels: true,
      supportsLocalMLX: true,
    };
  }

  if (currentPlatform === 'android') {
    return {
      currentPlatform,
      platformLabel: 'Android',
      supportsLocalNetworkDiscovery: true,
      supportsVerifiedPeerCollection: false,
      supportsPeerPairing: true,
      supportsUdpHandshake: true,
      supportsPhotoLibrarySync: true,
      supportsShareInbox: true,
      supportsLocalModels: false,
      supportsLocalMLX: false,
    };
  }

  return {
    currentPlatform,
    platformLabel: 'Mobile',
    supportsLocalNetworkDiscovery: false,
    supportsVerifiedPeerCollection: false,
    supportsPeerPairing: false,
    supportsUdpHandshake: false,
    supportsPhotoLibrarySync: false,
    supportsShareInbox: false,
    supportsLocalModels: false,
    supportsLocalMLX: false,
  };
}

export interface FotosLocalDeviceContext {
  deviceName: string;
  os: string;
  osVersion?: string;
  osLabel: string;
  deviceModel?: string;
  app: string;
  runtimeKind: string;
  transports: string[];
}

export function getFotosLocalDeviceContext(deviceName?: string): FotosLocalDeviceContext {
  const defaults = getFotosPlatformDefaults();
  const version = Platform.Version !== undefined && Platform.Version !== null
    ? String(Platform.Version).trim()
    : undefined;
  const constants = (Platform as any).constants as Record<string, unknown> | undefined;

  if (Platform.OS === 'ios') {
    const isPad = Boolean((Platform as any).isPad);
    return {
      deviceName: deviceName?.trim() || defaults.defaultDeviceDisplayName,
      os: isPad ? 'ipados' : 'ios',
      ...(version ? { osVersion: version } : {}),
      osLabel: `${isPad ? 'iPadOS' : 'iOS'}${version ? ` ${version}` : ''}`,
      deviceModel: isPad ? 'iPad' : 'iPhone',
      app: 'Fotos',
      runtimeKind: 'fotos.expo',
      transports: ['quicvc', 'webrtc', 'commserver-relay'],
    };
  }

  if (Platform.OS === 'android') {
    const model = [constants?.Brand, constants?.Model]
      .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
      .join(' ');
    return {
      deviceName: deviceName?.trim() || defaults.defaultDeviceDisplayName,
      os: 'android',
      ...(version ? { osVersion: version } : {}),
      osLabel: `Android${version ? ` ${version}` : ''}`,
      ...(model ? { deviceModel: model } : {}),
      app: 'Fotos',
      runtimeKind: 'fotos.expo',
      transports: ['quicvc', 'webrtc', 'commserver-relay'],
    };
  }

  return {
    deviceName: deviceName?.trim() || defaults.defaultDeviceDisplayName,
    os: String(Platform.OS || 'mobile'),
    osLabel: defaults.appLabel,
    app: 'Fotos',
    runtimeKind: 'fotos.expo',
    transports: ['webrtc', 'commserver-relay'],
  };
}

export function getFotosPlatformDefaults(): FotosPlatformDefaults {
  const capabilities = getFotosPlatformCapabilities();

  if (capabilities.currentPlatform === 'ios') {
    return {
      storageDirectory: 'fotos.ios.storage',
      localDeviceType: 'ios',
      localInstancePlatform: 'ios',
      defaultDeviceDisplayName: 'fotos iOS',
      defaultInstanceName: 'fotos-ios',
      appLabel: 'fotos iOS',
    };
  }

  if (capabilities.currentPlatform === 'android') {
    return {
      storageDirectory: 'fotos.android.storage',
      localDeviceType: 'android',
      localInstancePlatform: 'android',
      defaultDeviceDisplayName: 'fotos Android',
      defaultInstanceName: 'fotos-android',
      appLabel: 'fotos Android',
    };
  }

  return {
    storageDirectory: 'fotos.mobile.storage',
    localDeviceType: 'mobile',
    localInstancePlatform: 'unknown',
    defaultDeviceDisplayName: 'fotos Mobile',
    defaultInstanceName: 'fotos-mobile',
    appLabel: 'fotos Mobile',
  };
}
