import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ActionSheetIOS,
  ActivityIndicator,
  Alert,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  TextInput,
  View,
  useColorScheme,
} from 'react-native';
import {
  Camera,
  ChevronDown,
  ChevronUp,
  Globe,
  Images,
  Laptop,
  Monitor,
  Plus,
  QrCode,
  Server,
  ShieldCheck,
  ShieldQuestionMark,
  ShieldUser,
  Smartphone,
  Trash2,
  Tv,
  Video,
} from 'lucide-react-native';
import { useNavigation, useRouter } from 'expo-router';
import type { ManagedDeviceSummary } from '@refinio/ui.core/types/devices';
import { SettingsRegistry } from '@refinio/settings.core';
import { useModel, type ModelType } from '../../ios-ui';
import { FotosQrScannerModal } from '../../ios-ui/components/FotosQrScannerModal';
import { FotosLiveCastModal } from '../../ios-ui/components/FotosLiveCastModal';
import { FotosEsp32CameraModal } from '../../ios-ui/components/FotosEsp32CameraModal';
import type { FotosLiveCastSnapshot } from '../../ios-ui/services/FotosLiveCastService';
import type {
  DirectEsp32CameraEndpoint,
  FotosEsp32CameraSnapshot,
} from '../../ios-ui/services/FotosEsp32CameraService';
import { useDevices, type TrustLevel } from '../../ios-ui/hooks/useDevices';
import { useInstances } from '../../ios-ui/hooks/useInstances';
import { getFotosLibraryAutoSync } from '../../ios-ui/services/FotosLibraryAutoSync';
import {
  buildIomDeviceList,
  isIomDeviceExpanded,
  toggleIomDeviceExpanded,
  type IomDeviceListItem,
} from '../../ios-ui/services/FotosIomDevicesModel';
import {
  formatPairedPeerDisplayName,
  parseFotosPairingInvitationUrl,
} from '../../ios-ui/services/FotosPairingInvitation';
import { useFotosRuntime } from '../../src/hooks/use-fotos-runtime';
import {
  borderColor,
  cardBackground,
  mutedCardBackground,
  mutedTextColor,
  palette,
  screenBackground,
  textColor,
} from '../../src/theme';

function DevicePlatformIcon({
  platform,
  color,
  size = 18,
}: {
  platform: string;
  color: string;
  size?: number;
}) {
  const normalized = platform.toLowerCase();
  if (normalized === 'fire' || normalized.includes('tv')) return <Tv size={size} color={color} />;
  if (normalized === 'browser' || normalized === 'html') return <Globe size={size} color={color} />;
  if (normalized === 'headless' || normalized === 'server') return <Server size={size} color={color} />;
  if (normalized === 'desktop' || normalized === 'cube') return <Laptop size={size} color={color} />;
  if (normalized === 'ios' || normalized === 'expo' || normalized === 'mobile' || normalized.includes('android')) {
    return <Smartphone size={size} color={color} />;
  }
  return <Monitor size={size} color={color} />;
}

function formatPlatformLabel(platform: string): string {
  switch (platform.toLowerCase()) {
    case 'ios':
      return 'iOS';
    case 'expo':
    case 'mobile':
      return 'Mobile';
    case 'browser':
    case 'html':
      return 'Browser';
    case 'desktop':
    case 'cube':
      return 'Desktop';
    case 'fire':
      return 'Fire TV';
    case 'headless':
      return 'Server';
    case 'unknown':
    case '':
      return 'Device';
    default:
      return platform;
  }
}

function formatLastSeen(timestamp: number | undefined): string | null {
  if (timestamp === undefined) return null;
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatSharingSummary(device: IomDeviceListItem): string | null {
  if (device.setup.length === 0) return null;
  const parts: string[] = [];
  for (const setup of device.setup) {
    if (setup.status === 'rejected') {
      parts.push(`${setup.moduleId}: not applied`);
      continue;
    }
    if (setup.moduleId === 'iom') {
      const enabled = [
        setup.values.shareDiscoveredDevices === true ? 'devices' : null,
        setup.values.shareAiPersonas === true ? 'personas' : null,
        setup.values.shareChats === true ? 'chats' : null,
      ].filter(Boolean);
      parts.push(enabled.length > 0 ? `Sharing ${enabled.join(', ')}` : 'IoM sharing off');
      continue;
    }
    const section = SettingsRegistry.getSection(setup.moduleId);
    if (section) parts.push(section.name);
  }
  return parts.length > 0 ? parts.join(' · ') : null;
}

function DetailRow({
  label,
  value,
  isDark,
}: {
  label: string;
  value: string;
  isDark: boolean;
}) {
  return (
    <View style={styles.detailRow}>
      <Text style={{ color: mutedTextColor(isDark), fontSize: 13, fontWeight: '600' }}>
        {label}
      </Text>
      <Text
        selectable
        style={{
          color: textColor(isDark),
          fontSize: 13,
          textAlign: 'right',
          flexShrink: 1,
        }}
      >
        {value}
      </Text>
    </View>
  );
}

function StatusBadge({
  device,
  isDark,
}: {
  device: IomDeviceListItem;
  isDark: boolean;
}) {
  if (device.isCurrentDevice) {
    return (
      <View style={[styles.pill, { backgroundColor: palette.accentSoft }]}>
        <Text numberOfLines={1} style={{ color: palette.accentStrong, fontSize: 11, fontWeight: '700' }}>
          This device
        </Text>
      </View>
    );
  }
  if (device.iomStatus === 'approval-required') {
    return (
      <View style={[styles.pill, { backgroundColor: '#f5ead6' }]}>
        <Text numberOfLines={1} style={{ color: palette.warning, fontSize: 11, fontWeight: '700' }}>
          Approval needed
        </Text>
      </View>
    );
  }
  if (device.status === 'online' || device.status === 'syncing') {
    return (
      <View style={[styles.pill, { backgroundColor: palette.accentSoft }]}>
        <Text numberOfLines={1} style={{ color: palette.accentStrong, fontSize: 11, fontWeight: '700' }}>
          {device.status === 'syncing' ? 'Syncing' : 'Online'}
        </Text>
      </View>
    );
  }
  if (device.status === 'offline') {
    return (
      <View style={[styles.pill, { backgroundColor: mutedCardBackground(isDark) }]}>
        <Text numberOfLines={1} style={{ color: mutedTextColor(isDark), fontSize: 11, fontWeight: '600' }}>
          Offline
        </Text>
      </View>
    );
  }
  return null;
}

type TrustBadgeVariant = 'me' | 'trusted' | 'unverified';

function TrustBadge({
  variant,
  online = false,
  isDark,
}: {
  variant: TrustBadgeVariant;
  online?: boolean;
  isDark: boolean;
}) {
  const isVerified = variant !== 'unverified';
  const backgroundColor = isVerified ? palette.accentSoft : mutedCardBackground(isDark);
  const iconColor = isVerified ? palette.accentStrong : mutedTextColor(isDark);
  const label =
    variant === 'me'
      ? 'My device'
      : variant === 'trusted'
        ? online
          ? 'Trusted · Online'
          : 'Trusted'
        : 'Unverified';

  return (
    <View
      accessible
      accessibilityRole="image"
      accessibilityLabel={label}
      style={[styles.trustBadge, { backgroundColor }]}
    >
      {variant === 'me' ? (
        <ShieldUser size={13} color={iconColor} />
      ) : variant === 'trusted' ? (
        <ShieldCheck size={13} color={iconColor} />
      ) : (
        <ShieldQuestionMark size={13} color={iconColor} />
      )}
      {online ? (
        <View
          style={[
            styles.onlineDot,
            {
              backgroundColor: palette.accent,
              borderColor: cardBackground(isDark),
            },
          ]}
        />
      ) : null}
    </View>
  );
}

type TrustedPeerSummary = { id: string; name: string; email?: string; trustLevel?: string };

interface DevicesScreenCache {
  ownerId: string | undefined;
  registeredDevices: ManagedDeviceSummary[];
  trustedPeers: TrustedPeerSummary[];
  esp32Cameras: DirectEsp32CameraEndpoint[];
}

const devicesScreenCache = new WeakMap<ModelType, DevicesScreenCache>();

export default function DevicesScreen() {
  const isDark = useColorScheme() === 'dark';
  const navigation = useNavigation();
  const router = useRouter();
  const model = useModel();
  const { snapshot } = useFotosRuntime();
  const supportsPairing = snapshot.platformCapabilities.supportsPeerPairing;
  const {
    discoveredDevices,
    collectedPeers,
    isScanning,
    startDiscovery,
    pairWithDevice,
    ignoreDevice,
  } = useDevices();
  const {
    localInstance,
    myInstances,
    contactInstances,
    isLoading: instancesLoading,
    refresh: refreshInstances,
  } = useInstances();

  const cachedScreen = devicesScreenCache.get(model);
  const initialScreenCache = cachedScreen && cachedScreen.ownerId === model.ownerId ? cachedScreen : undefined;
  const [liveCast, setLiveCast] = useState<FotosLiveCastSnapshot>(() => model.getLiveCastSnapshot());
  const [liveCastOpen, setLiveCastOpen] = useState(false);
  const [esp32Camera, setEsp32Camera] = useState<FotosEsp32CameraSnapshot>(() => model.getEsp32CameraSnapshot());
  const [esp32CameraOpen, setEsp32CameraOpen] = useState(false);
  const [esp32Cameras, setEsp32Cameras] = useState<DirectEsp32CameraEndpoint[]>(
    () => initialScreenCache?.esp32Cameras ?? [],
  );
  const lastEsp32EndpointRef = useRef<DirectEsp32CameraEndpoint | null>(null);

  useEffect(() => {
    const service = model.fotosLiveCastService;
    if (!service) return undefined;
    return service.subscribe(next => {
      setLiveCast(next);
      if (next.state === 'idle') setLiveCastOpen(false);
    });
  }, [model, model.fotosLiveCastService]);

  useEffect(() => {
    const service = model.fotosEsp32CameraService;
    if (!service) return undefined;
    return service.subscribe(next => {
      setEsp32Camera(next);
      if (next.state === 'idle') setEsp32CameraOpen(false);
    });
  }, [model, model.fotosEsp32CameraService]);

  const handleCastLive = useCallback((peerId: string, peerName: string, peerInstanceId?: string) => {
    setLiveCastOpen(true);
    void model.startLiveCast({
      peerPersonId: peerId,
      peerInstanceId,
      peerName,
      audio: true,
    }).catch(() => {
      // Snapshot already records the user-facing error inside FotosLiveCastModal.
    });
  }, [model]);

  const handleOpenLiveCamera = useCallback(() => {
    lastEsp32EndpointRef.current = null;
    setEsp32CameraOpen(true);
    void model.openDirectEsp32Camera().catch(() => {
      // Snapshot already records the user-facing error inside FotosEsp32CameraModal.
    });
  }, [model]);

  const handleWatchEsp32Camera = useCallback((endpoint: DirectEsp32CameraEndpoint) => {
    lastEsp32EndpointRef.current = endpoint;
    setEsp32CameraOpen(true);
    void model.connectDirectEsp32Camera(endpoint).catch(() => {
      // Snapshot already records the user-facing error inside FotosEsp32CameraModal.
    });
  }, [model]);

  const handleRetryEsp32Camera = useCallback(() => {
    const endpoint = lastEsp32EndpointRef.current;
    setEsp32CameraOpen(true);
    if (endpoint) {
      void model.connectDirectEsp32Camera(endpoint).catch(() => {});
    } else {
      void model.openDirectEsp32Camera().catch(() => {});
    }
  }, [model]);

  const [registeredDevices, setRegisteredDevices] = useState<ManagedDeviceSummary[]>(
    () => initialScreenCache?.registeredDevices ?? [],
  );
  const [trustedPeers, setTrustedPeers] = useState<TrustedPeerSummary[]>(
    () => initialScreenCache?.trustedPeers ?? [],
  );
  const [devicesLoading, setDevicesLoading] = useState(
    () => Boolean(model.devicesPlan) && !initialScreenCache,
  );
  const [manualRefreshing, setManualRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [expandedOverrides, setExpandedOverrides] = useState<Record<string, boolean>>({});
  const [editingDeviceId, setEditingDeviceId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState('');
  const [showInviteForm, setShowInviteForm] = useState(false);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [invitationUrl, setInvitationUrl] = useState('');
  const generationRef = useRef(0);
  const mountedRef = useRef(true);
  const hasDevicesRef = useRef(registeredDevices.length > 0);
  hasDevicesRef.current = registeredDevices.length > 0;

  const loadTrustedPeers = useCallback(async () => {
    try {
      const next = await model.listTrustedFotosPeers();
      if (!mountedRef.current) return;
      setTrustedPeers(next);
      const prev = devicesScreenCache.get(model);
      devicesScreenCache.set(model, {
        ownerId: model.ownerId,
        registeredDevices: prev && prev.ownerId === model.ownerId ? prev.registeredDevices : [],
        trustedPeers: next,
        esp32Cameras: prev && prev.ownerId === model.ownerId ? prev.esp32Cameras : [],
      });
    } catch {
      // Non-fatal; trusted peer list refreshes once contacts settle.
    }
  }, [model]);

  const loadEsp32Cameras = useCallback(async () => {
    try {
      const next = await model.discoverEsp32Cameras(2200);
      if (!mountedRef.current) return;
      setEsp32Cameras(next);
      const prev = devicesScreenCache.get(model);
      devicesScreenCache.set(model, {
        ownerId: model.ownerId,
        registeredDevices: prev && prev.ownerId === model.ownerId ? prev.registeredDevices : [],
        trustedPeers: prev && prev.ownerId === model.ownerId ? prev.trustedPeers : [],
        esp32Cameras: next,
      });
    } catch {
      // Non-fatal; LAN camera discovery is best-effort.
    }
  }, [model]);

  const loadDevices = useCallback(async (options?: { showSpinner?: boolean }) => {
    const devicesPlan = model.devicesPlan;
    if (!devicesPlan) {
      setRegisteredDevices([]);
      setDevicesLoading(false);
      return;
    }
    const generation = ++generationRef.current;
    if (options?.showSpinner ?? !hasDevicesRef.current) {
      setDevicesLoading(true);
    }
    try {
      const next = await devicesPlan.listDevices();
      if (mountedRef.current && generation === generationRef.current) {
        setRegisteredDevices(next);
        setError(null);
        const prev = devicesScreenCache.get(model);
        devicesScreenCache.set(model, {
          ownerId: model.ownerId,
          registeredDevices: next,
          trustedPeers: prev && prev.ownerId === model.ownerId ? prev.trustedPeers : [],
          esp32Cameras: prev && prev.ownerId === model.ownerId ? prev.esp32Cameras : [],
        });
      }
    } catch (cause) {
      if (mountedRef.current && generation === generationRef.current) {
        setError(cause instanceof Error ? cause.message : String(cause));
      }
    } finally {
      if (mountedRef.current && generation === generationRef.current) {
        setDevicesLoading(false);
      }
    }
  }, [model]);

  useEffect(() => {
    mountedRef.current = true;
    const devicesPlan = model.devicesPlan;
    if (!devicesPlan) {
      setRegisteredDevices([]);
      setDevicesLoading(false);
      return () => {
        mountedRef.current = false;
      };
    }

    let rafId: number | null = null;
    let initialTimer: ReturnType<typeof setTimeout> | null = null;
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;

    const scheduleBackgroundRefresh = () => {
      if (debounceTimer !== null) return;
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        if (mountedRef.current) {
          void loadDevices({ showSpinner: false });
        }
      }, 150);
    };

    const dispose = devicesPlan.subscribe?.(scheduleBackgroundRefresh);

    // Yield one frame so the tab transition paints cleanly before synchronous
    // JSI storage reads inside DevicesPlan.listDevices().
    rafId = requestAnimationFrame(() => {
      rafId = null;
      initialTimer = setTimeout(() => {
        initialTimer = null;
        if (mountedRef.current) {
          void loadDevices();
        }
      }, 0);
    });

    return () => {
      mountedRef.current = false;
      generationRef.current += 1;
      if (rafId !== null) cancelAnimationFrame(rafId);
      if (initialTimer !== null) clearTimeout(initialTimer);
      if (debounceTimer !== null) clearTimeout(debounceTimer);
      dispose?.();
    };
  }, [model.devicesPlan, loadDevices]);

  useEffect(() => {
    let rafId: number | null = null;
    let initialTimer: ReturnType<typeof setTimeout> | null = null;
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;

    const scheduleTrustedPeersRefresh = () => {
      if (debounceTimer !== null) return;
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        if (mountedRef.current) {
          void loadTrustedPeers();
        }
      }, 150);
    };

    rafId = requestAnimationFrame(() => {
      rafId = null;
      initialTimer = setTimeout(() => {
        initialTimer = null;
        if (mountedRef.current) {
          void loadTrustedPeers();
        }
      }, 0);
    });

    const stopContacts = model.onContactsChanged(scheduleTrustedPeersRefresh);
    const stopConnections = model.onConnectionsChanged(scheduleTrustedPeersRefresh);
    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      if (initialTimer !== null) clearTimeout(initialTimer);
      if (debounceTimer !== null) clearTimeout(debounceTimer);
      stopContacts();
      stopConnections();
    };
  }, [loadTrustedPeers, model]);

  useEffect(() => {
    const timer = setTimeout(() => {
      if (mountedRef.current) {
        void loadEsp32Cameras();
      }
    }, 350);
    return () => {
      clearTimeout(timer);
    };
  }, [loadEsp32Cameras]);

  // Pause background full-library indexing briefly while Devices performs its
  // initial empty load so PhotoKit/storage work does not starve the screen.
  useEffect(() => {
    if (!devicesLoading && !instancesLoading) return;
    if (registeredDevices.length > 0 || myInstances.length > 0) return;
    return getFotosLibraryAutoSync(model).suspend();
  }, [devicesLoading, instancesLoading, model, myInstances.length, registeredDevices.length]);

  const iomDevices = useMemo(
    () => buildIomDeviceList(registeredDevices, myInstances, localInstance),
    [registeredDevices, myInstances, localInstance],
  );

  // Build verified lookup maps by exact authenticated instanceId for enriching nearby sightings
  // without ever trusting unverified mDNS personId claims.
  const verifiedInstancesById = useMemo(() => {
    const map = new Map<string, {
      name: string;
      ownerName?: string;
      ownerEmail?: string;
      platform?: string;
      os?: string;
      deviceModel?: string;
      app?: string;
      trustLevel: string;
      isOwn: boolean;
    }>();
    for (const inst of myInstances) {
      const rich = inst as typeof inst & {
        ownerName?: string;
        ownerEmail?: string;
        os?: string;
        deviceModel?: string;
        app?: string;
      };
      map.set(String(inst.instanceId), {
        name: inst.name,
        ownerName: rich.ownerName,
        ownerEmail: rich.ownerEmail,
        platform: inst.platform,
        os: rich.os,
        deviceModel: rich.deviceModel,
        app: rich.app,
        trustLevel: 'me',
        isOwn: true,
      });
    }
    const peerById = new Map(trustedPeers.map((peer) => [peer.id, peer]));
    for (const [personId, entries] of contactInstances.entries()) {
      const trustedPeer = peerById.get(personId);
      for (const inst of entries) {
        if (inst.trustLevel !== 'trusted' && !trustedPeer) continue;
        const rich = inst as typeof inst & {
          ownerName?: string;
          ownerEmail?: string;
          os?: string;
          deviceModel?: string;
          app?: string;
        };
        map.set(String(inst.instanceId), {
          name: inst.name,
          ownerName: rich.ownerName ?? trustedPeer?.name,
          ownerEmail: rich.ownerEmail ?? trustedPeer?.email,
          platform: inst.platform,
          os: rich.os,
          deviceModel: rich.deviceModel,
          app: rich.app,
          trustLevel: inst.trustLevel,
          isOwn: false,
        });
      }
    }
    for (const peer of collectedPeers) {
      if (peer.handshakeStatus !== 'verified' || map.has(peer.id)) continue;
      if (peer.trustLevel !== 'me' && peer.trustLevel !== 'trusted') continue;
      const trustedPeer = peer.personId ? peerById.get(String(peer.personId)) : undefined;
      map.set(peer.id, {
        name: peer.name,
        ownerName: trustedPeer?.name,
        ownerEmail: trustedPeer?.email,
        platform: peer.platform,
        trustLevel: peer.trustLevel,
        isOwn: peer.trustLevel === 'me',
      });
    }
    return map;
  }, [myInstances, contactInstances, trustedPeers, collectedPeers]);

  const handleRefresh = useCallback(async () => {
    setManualRefreshing(true);
    try {
      const tasks: Array<Promise<unknown>> = [
        loadDevices(),
        loadTrustedPeers(),
        refreshInstances(),
        loadEsp32Cameras(),
      ];
      if (snapshot.discoveryEnabled && snapshot.platformCapabilities.supportsLocalNetworkDiscovery) {
        tasks.push(startDiscovery());
      }
      await Promise.allSettled(tasks);
    } finally {
      setManualRefreshing(false);
    }
  }, [
    loadDevices,
    loadEsp32Cameras,
    loadTrustedPeers,
    refreshInstances,
    snapshot.discoveryEnabled,
    snapshot.platformCapabilities.supportsLocalNetworkDiscovery,
    startDiscovery,
  ]);

  const runAction = async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
      await Promise.allSettled([loadDevices(), refreshInstances()]);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  const handleAddDevice = () => {
    const connectionPlan = model.connectionPlan;
    if (!connectionPlan) return;
    void runAction(async () => {
      const result = await connectionPlan.createPairingInvitation({ mode: 'IoM' });
      if (!result.success || !result.invitation?.url) {
        throw new Error(result.error || 'Could not create device invitation');
      }
      await Share.share({ message: result.invitation.url });
    });
  };

  const handlePairInvitation = () => {
    const trimmed = invitationUrl.trim();
    if (!trimmed) return;
    const parsed = parseFotosPairingInvitationUrl(trimmed);
    if (parsed) {
      setInvitationUrl('');
      setShowInviteForm(false);
      router.push({
        pathname: '/pair-device',
        params: { invitationUrl: parsed.invitationUrl },
      });
      return;
    }
    const connectionPlan = model.connectionPlan;
    if (!connectionPlan?.acceptPairingInvitation) return;
    void runAction(async () => {
      const result = await connectionPlan.acceptPairingInvitation!({ invitationUrl: trimmed });
      if (!result.success) {
        throw new Error(result.error || 'Device pairing failed');
      }
      setInvitationUrl('');
      setShowInviteForm(false);
      await loadTrustedPeers();
    });
  };

  const handleSaveRename = (deviceId: string) => {
    const trimmed = draftName.trim();
    if (!model.devicesPlan || !trimmed) return;
    void runAction(async () => {
      await model.devicesPlan!.renameDevice({ deviceId: deviceId as any, displayName: trimmed });
      setEditingDeviceId(null);
      setDraftName('');
    });
  };

  const handleConnectDevice = (device: IomDeviceListItem) => {
    if (!model.devicesPlan?.connectDevice || !device.deviceId) return;
    const instanceId = device.instanceIds[0];
    if (!instanceId) return;
    void runAction(async () => {
      await model.devicesPlan!.connectDevice!({ deviceId: device.deviceId!, instanceId });
    });
  };

  const handleApproveSync = (device: IomDeviceListItem) => {
    if (!model.devicesPlan?.confirmDevice || !device.deviceId) return;
    void runAction(async () => {
      await model.devicesPlan!.confirmDevice!({ deviceId: device.deviceId! });
    });
  };

  const handleForgetDevice = (device: IomDeviceListItem) => {
    if (!model.devicesPlan || !device.deviceId) return;
    Alert.alert(
      `Forget ${device.name}?`,
      'Removes this device from your list. It does not revoke access, erase data, or sign it out.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Forget',
          style: 'destructive',
          onPress: () => {
            void runAction(async () => {
              await model.devicesPlan!.removeDevice({ deviceId: device.deviceId as any });
            });
          },
        },
      ],
    );
  };

  const presentTrustSelection = (deviceId: string, deviceName: string) => {
    const trustLevels: TrustLevel[] = ['me', 'trusted', 'low', 'unknown'];
    const options = ['My device (IoM)', 'Trusted', 'Low trust', 'Unknown'];

    if (Platform.OS === 'ios') {
      ActionSheetIOS.showActionSheetWithOptions(
        {
          title: `Pair with ${deviceName}`,
          options: ['Cancel', ...options],
          cancelButtonIndex: 0,
        },
        (buttonIndex) => {
          if (buttonIndex > 0) {
            void pairWithDevice(deviceId, trustLevels[buttonIndex - 1]);
          }
        },
      );
      return;
    }

    Alert.alert(`Pair with ${deviceName}`, undefined, [
      { text: 'Cancel', style: 'cancel' },
      ...options.map((label, index) => ({
        text: label,
        onPress: () => void pairWithDevice(deviceId, trustLevels[index]),
      })),
    ]);
  };

  const isLoading = devicesLoading || instancesLoading;
  const showHeaderSpinner = isScanning || isLoading || manualRefreshing;

  useLayoutEffect(() => {
    navigation.setOptions({
      headerTitle: ({
        children,
        allowFontScaling,
      }: {
        children: string;
        allowFontScaling?: boolean;
      }) => (
        <View style={styles.headerTitleRow}>
          {Platform.OS === 'ios' ? <View style={styles.headerSpinnerSlot} /> : null}
          <Text
            numberOfLines={1}
            allowFontScaling={allowFontScaling}
            style={[styles.headerTitleText, { color: textColor(isDark) }]}
          >
            {children}
          </Text>
          <View style={styles.headerSpinnerSlot}>
            {showHeaderSpinner ? (
              <ActivityIndicator
                size="small"
                color={mutedTextColor(isDark)}
                accessibilityLabel="Scanning for devices"
              />
            ) : null}
          </View>
        </View>
      ),
    });
  }, [isDark, navigation, showHeaderSpinner]);

  return (
    <ScrollView
      contentInsetAdjustmentBehavior="automatic"
      style={{ flex: 1, backgroundColor: screenBackground(isDark) }}
      contentContainerStyle={styles.content}
      refreshControl={
        <RefreshControl
          refreshing={manualRefreshing}
          onRefresh={() => void handleRefresh()}
        />
      }
    >
      {error ? (
        <View
          style={[
            styles.card,
            { backgroundColor: cardBackground(isDark), borderColor: palette.danger },
          ]}
        >
          <Text accessibilityRole="alert" style={{ color: palette.danger, fontSize: 13, lineHeight: 18 }}>
            {error}
          </Text>
        </View>
      ) : null}

      {isLoading && iomDevices.length === 0 ? (
        <View style={styles.loadingState}>
          <ActivityIndicator color={palette.accent} />
          <Text style={{ color: mutedTextColor(isDark), fontSize: 14 }}>Loading your devices…</Text>
        </View>
      ) : iomDevices.length === 0 ? (
        <View
          style={[
            styles.card,
            { backgroundColor: cardBackground(isDark), borderColor: borderColor(isDark) },
          ]}
        >
          <Text style={{ color: textColor(isDark), fontSize: 16, fontWeight: '700' }}>
            No devices yet
          </Text>
          <Text style={{ color: mutedTextColor(isDark), fontSize: 14, lineHeight: 20 }}>
            Add another device to sync your photo library directly across your Internet of Me.
          </Text>
        </View>
      ) : (
        <View style={{ gap: 12 }}>
          {iomDevices.map((device) => {
            const expanded = isIomDeviceExpanded(device, expandedOverrides);
            const isEditing = editingDeviceId === device.id;
            const lastSeen = formatLastSeen(device.lastSeenAt);
            const sharingSummary = formatSharingSummary(device);
            const subtitle = [
              formatPlatformLabel(device.platform),
              device.os ?? null,
              !device.isCurrentDevice && lastSeen ? `Seen ${lastSeen}` : null,
            ].filter(Boolean).join(' · ');

            return (
              <View
                key={device.id}
                testID={`iom-device-${device.id}`}
                style={[
                  styles.deviceCard,
                  {
                    backgroundColor: cardBackground(isDark),
                    borderColor: device.isCurrentDevice ? palette.accent : borderColor(isDark),
                  },
                ]}
              >
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ expanded }}
                  onPress={() => {
                    if (isEditing) return;
                    setExpandedOverrides((current) => toggleIomDeviceExpanded(device, current));
                  }}
                  style={styles.deviceHeader}
                >
                  <View style={[styles.deviceIcon, { backgroundColor: mutedCardBackground(isDark) }]}>
                    <DevicePlatformIcon platform={device.platform} color={palette.accent} />
                  </View>

                  <View style={{ flex: 1, gap: 3 }}>
                    <View style={styles.titleRow}>
                      <Text
                        numberOfLines={1}
                        style={{ color: textColor(isDark), fontSize: 16, fontWeight: '700', flexShrink: 1 }}
                      >
                        {device.name}
                      </Text>
                      <StatusBadge device={device} isDark={isDark} />
                    </View>
                    <Text numberOfLines={1} style={{ color: mutedTextColor(isDark), fontSize: 13 }}>
                      {subtitle}
                    </Text>
                  </View>

                  {expanded ? (
                    <ChevronUp size={18} color={mutedTextColor(isDark)} />
                  ) : (
                    <ChevronDown size={18} color={mutedTextColor(isDark)} />
                  )}
                </Pressable>

                {expanded ? (
                  <View style={[styles.deviceBody, { borderTopColor: borderColor(isDark) }]}>
                    <View style={[styles.detailBox, { backgroundColor: mutedCardBackground(isDark) }]}>
                      <DetailRow
                        label="Status"
                        value={
                          device.isCurrentDevice
                            ? 'Active on this device'
                            : device.status === 'syncing'
                              ? 'Syncing'
                              : device.status === 'online'
                                ? 'Connected'
                                : device.status === 'offline'
                                  ? 'Disconnected'
                                  : 'Registered'
                        }
                        isDark={isDark}
                      />
                      <DetailRow
                        label="Platform"
                        value={formatPlatformLabel(device.platform)}
                        isDark={isDark}
                      />
                      {device.os ? (
                        <DetailRow
                          label="OS"
                          value={device.arch ? `${device.os} (${device.arch})` : device.os}
                          isDark={isDark}
                        />
                      ) : null}
                      {device.deviceModel ? (
                        <DetailRow label="Device" value={device.deviceModel} isDark={isDark} />
                      ) : null}
                      {device.app ? (
                        <DetailRow label="App" value={device.app} isDark={isDark} />
                      ) : null}
                      {lastSeen ? (
                        <DetailRow label="Last seen" value={lastSeen} isDark={isDark} />
                      ) : null}
                      {device.transports.length > 0 ? (
                        <DetailRow
                          label="Transports"
                          value={device.transports.join(', ')}
                          isDark={isDark}
                        />
                      ) : null}
                      {device.services.length > 0 ? (
                        <DetailRow
                          label="Services"
                          value={device.services.join(', ')}
                          isDark={isDark}
                        />
                      ) : null}
                      {sharingSummary ? (
                        <DetailRow label="Sharing" value={sharingSummary} isDark={isDark} />
                      ) : null}
                    </View>

                    {!device.isCurrentDevice && device.iomStatus === 'approved' ? (
                      <Text style={{ color: mutedTextColor(isDark), fontSize: 13 }}>
                        Sync approved on this device.
                      </Text>
                    ) : null}

                    {isEditing && device.deviceId ? (
                      <View style={{ gap: 8 }}>
                        <TextInput
                          value={draftName}
                          onChangeText={setDraftName}
                          placeholder="Device name"
                          placeholderTextColor={mutedTextColor(isDark)}
                          maxLength={120}
                          autoFocus
                          returnKeyType="done"
                          onSubmitEditing={() => handleSaveRename(device.deviceId!)}
                          style={[
                            styles.input,
                            {
                              backgroundColor: mutedCardBackground(isDark),
                              borderColor: borderColor(isDark),
                              color: textColor(isDark),
                            },
                          ]}
                        />
                        <View style={styles.inlineActions}>
                          <Pressable
                            accessibilityRole="button"
                            disabled={busy || !draftName.trim()}
                            onPress={() => handleSaveRename(device.deviceId!)}
                            style={[
                              styles.smallButton,
                              {
                                backgroundColor: palette.accent,
                                opacity: busy || !draftName.trim() ? 0.55 : 1,
                              },
                            ]}
                          >
                            <Text style={{ color: '#ffffff', fontSize: 13, fontWeight: '700' }}>
                              Save
                            </Text>
                          </Pressable>
                          <Pressable
                            accessibilityRole="button"
                            onPress={() => {
                              setEditingDeviceId(null);
                              setDraftName('');
                            }}
                            style={[
                              styles.smallButton,
                              {
                                backgroundColor: mutedCardBackground(isDark),
                                borderWidth: 1,
                                borderColor: borderColor(isDark),
                              },
                            ]}
                          >
                            <Text style={{ color: textColor(isDark), fontSize: 13, fontWeight: '600' }}>
                              Cancel
                            </Text>
                          </Pressable>
                        </View>
                      </View>
                    ) : (
                      <View style={styles.inlineActions}>
                        {!device.isCurrentDevice
                          && device.status !== 'online'
                          && device.status !== 'syncing'
                          && device.deviceId
                          && device.instanceIds.length > 0
                          && model.devicesPlan?.connectDevice ? (
                            <Pressable
                              accessibilityRole="button"
                              disabled={busy}
                              onPress={() => handleConnectDevice(device)}
                              style={[
                                styles.smallButton,
                                { backgroundColor: palette.accent, opacity: busy ? 0.6 : 1 },
                              ]}
                            >
                              <Text style={{ color: '#ffffff', fontSize: 13, fontWeight: '700' }}>
                                Connect
                              </Text>
                            </Pressable>
                          ) : null}

                        {!device.isCurrentDevice
                          && device.iomStatus === 'approval-required'
                          && device.deviceId
                          && model.devicesPlan?.confirmDevice ? (
                            <Pressable
                              accessibilityRole="button"
                              disabled={busy}
                              onPress={() => handleApproveSync(device)}
                              style={[
                                styles.smallButton,
                                { backgroundColor: palette.accent, opacity: busy ? 0.6 : 1 },
                              ]}
                            >
                              <Text style={{ color: '#ffffff', fontSize: 13, fontWeight: '700' }}>
                                Allow sync
                              </Text>
                            </Pressable>
                          ) : null}

                        {device.canRename && device.deviceId ? (
                          <Pressable
                            accessibilityRole="button"
                            disabled={busy}
                            onPress={() => {
                              setEditingDeviceId(device.id);
                              setDraftName(device.name);
                            }}
                            style={[
                              styles.smallButton,
                              {
                                backgroundColor: mutedCardBackground(isDark),
                                borderWidth: 1,
                                borderColor: borderColor(isDark),
                              },
                            ]}
                          >
                            <Text style={{ color: textColor(isDark), fontSize: 13, fontWeight: '600' }}>
                              Rename
                            </Text>
                          </Pressable>
                        ) : null}

                        {device.canForget && device.deviceId ? (
                          <Pressable
                            accessibilityRole="button"
                            disabled={busy}
                            onPress={() => handleForgetDevice(device)}
                            style={[
                              styles.smallButton,
                              {
                                backgroundColor: mutedCardBackground(isDark),
                                borderWidth: 1,
                                borderColor: borderColor(isDark),
                                flexDirection: 'row',
                                gap: 5,
                              },
                            ]}
                          >
                            <Trash2 size={13} color={palette.danger} />
                            <Text style={{ color: palette.danger, fontSize: 13, fontWeight: '600' }}>
                              Forget
                            </Text>
                          </Pressable>
                        ) : null}
                      </View>
                    )}
                  </View>
                ) : null}
              </View>
            );
          })}
        </View>
      )}

      {model.connectionPlan ? (
        <View style={{ gap: 10 }}>
          {model.connectionPlan.acceptPairingInvitation ? (
            <Pressable
              accessibilityRole="button"
              disabled={busy}
              onPress={() => setScannerOpen(true)}
              style={[
                styles.primaryButton,
                { backgroundColor: palette.accent, opacity: busy ? 0.6 : 1 },
              ]}
            >
              <Camera size={16} color="#ffffff" />
              <Text style={{ color: '#ffffff', fontSize: 15, fontWeight: '700' }}>
                Scan QR code
              </Text>
            </Pressable>
          ) : null}

          <View style={styles.actionRow}>
            <Pressable
              accessibilityRole="button"
              disabled={busy}
              onPress={handleAddDevice}
              style={[
                styles.secondaryButton,
                {
                  backgroundColor: cardBackground(isDark),
                  borderColor: borderColor(isDark),
                  opacity: busy ? 0.6 : 1,
                },
              ]}
            >
              <Plus size={16} color={textColor(isDark)} />
              <Text style={{ color: textColor(isDark), fontSize: 15, fontWeight: '600' }}>
                Add device
              </Text>
            </Pressable>

            {model.connectionPlan.acceptPairingInvitation ? (
              <Pressable
                accessibilityRole="button"
                disabled={busy}
                onPress={() => setShowInviteForm((current) => !current)}
                style={[
                  styles.secondaryButton,
                  {
                    backgroundColor: cardBackground(isDark),
                    borderColor: borderColor(isDark),
                  },
                ]}
              >
                <QrCode size={16} color={textColor(isDark)} />
                <Text style={{ color: textColor(isDark), fontSize: 15, fontWeight: '600' }}>
                  {showInviteForm ? 'Close' : 'Paste invite'}
                </Text>
              </Pressable>
            ) : null}
          </View>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Open live ESP32 camera stream"
            disabled={busy}
            onPress={handleOpenLiveCamera}
            style={[
              styles.secondaryButton,
              {
                backgroundColor: cardBackground(isDark),
                borderColor: borderColor(isDark),
                opacity: busy ? 0.6 : 1,
              },
            ]}
          >
            <Video size={16} color={palette.accent} />
            <Text style={{ color: textColor(isDark), fontSize: 15, fontWeight: '600' }}>
              Live Camera
            </Text>
          </Pressable>

          {showInviteForm && model.connectionPlan.acceptPairingInvitation ? (
            <View
              style={[
                styles.card,
                { backgroundColor: cardBackground(isDark), borderColor: borderColor(isDark) },
              ]}
            >
              <Text style={{ color: mutedTextColor(isDark), fontSize: 13, fontWeight: '600' }}>
                Paste invitation link from your other device
              </Text>
              <TextInput
                accessibilityLabel="Invitation from your other device"
                placeholder="https://fotos.one/..."
                placeholderTextColor={mutedTextColor(isDark)}
                value={invitationUrl}
                onChangeText={setInvitationUrl}
                autoCapitalize="none"
                autoCorrect={false}
                style={[
                  styles.input,
                  {
                    backgroundColor: mutedCardBackground(isDark),
                    borderColor: borderColor(isDark),
                    color: textColor(isDark),
                  },
                ]}
              />
              <Pressable
                accessibilityRole="button"
                disabled={busy || !invitationUrl.trim()}
                onPress={handlePairInvitation}
                style={[
                  styles.primaryButton,
                  {
                    backgroundColor: palette.accent,
                    opacity: busy || !invitationUrl.trim() ? 0.5 : 1,
                  },
                ]}
              >
                <Text style={{ color: '#ffffff', fontSize: 15, fontWeight: '700' }}>
                  {busy ? 'Pairing…' : 'Pair this device'}
                </Text>
              </Pressable>
            </View>
          ) : null}
        </View>
      ) : null}

      {esp32Cameras.length > 0 ? (
        <View style={{ gap: 10 }}>
          <Text style={[styles.sectionHeader, { color: mutedTextColor(isDark) }]}>
            LIVE CAMERAS ({esp32Cameras.length})
          </Text>
          {esp32Cameras.map((camera) => {
            const displayName = camera.name || camera.deviceId;
            const subtitle = [
              'ESP32-CAM · QuicVC',
              `${camera.address}:${camera.port ?? 49497}`,
            ].join(' · ');

            return (
              <View
                key={camera.deviceId}
                style={[
                  styles.card,
                  { backgroundColor: cardBackground(isDark), borderColor: borderColor(isDark) },
                ]}
              >
                <View style={styles.peerRow}>
                  <View style={[styles.deviceIcon, { backgroundColor: mutedCardBackground(isDark) }]}>
                    <Video size={18} color={palette.accent} />
                  </View>
                  <View style={{ flex: 1, gap: 2 }}>
                    <View style={styles.peerTitleRow}>
                      <Text
                        numberOfLines={1}
                        style={{ color: textColor(isDark), fontSize: 15, fontWeight: '700', flexShrink: 1 }}
                      >
                        {displayName}
                      </Text>
                      <View style={[styles.pill, { backgroundColor: palette.accentSoft }]}>
                        <Text numberOfLines={1} style={{ color: palette.accentStrong, fontSize: 11, fontWeight: '700' }}>
                          Direct LAN
                        </Text>
                      </View>
                    </View>
                    <Text numberOfLines={2} style={{ color: mutedTextColor(isDark), fontSize: 13 }}>
                      {subtitle}
                    </Text>
                  </View>
                </View>

                <View style={styles.inlineActions}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`Watch live camera ${displayName}`}
                    onPress={() => handleWatchEsp32Camera(camera)}
                    style={[
                      styles.smallButton,
                      {
                        backgroundColor: palette.accent,
                        flexDirection: 'row',
                        gap: 6,
                      },
                    ]}
                  >
                    <Video size={14} color="#ffffff" />
                    <Text style={{ color: '#ffffff', fontSize: 13, fontWeight: '700' }}>
                      Watch live
                    </Text>
                  </Pressable>
                </View>
              </View>
            );
          })}
        </View>
      ) : null}

      {trustedPeers.length > 0 ? (
        <View style={{ gap: 10 }}>
          <Text style={[styles.sectionHeader, { color: mutedTextColor(isDark) }]}>
            PAIRED TVS &amp; SHARING PEERS ({trustedPeers.length})
          </Text>
          {trustedPeers.map((peer) => {
            const displayName = formatPairedPeerDisplayName(peer.name, peer.id);
            const peerInstances = (contactInstances.get(peer.id) ?? []) as Array<{
              instanceId: string;
              name: string;
              platform: string;
              status: string;
              os?: string;
              deviceModel?: string;
              app?: string;
              transports?: string[];
            }>;
            const onlineInstance = peerInstances.find((inst) => inst.status === 'online' || inst.status === 'syncing');
            const primaryInstance = onlineInstance ?? peerInstances[0];
            const ownerSubtitle = [
              peer.email ?? null,
              primaryInstance ? formatPlatformLabel(primaryInstance.platform) : null,
              primaryInstance?.os ?? null,
              primaryInstance?.deviceModel ?? null,
              !primaryInstance ? 'Trusted peer · Share photo collections' : null,
            ].filter(Boolean).join(' · ');

            return (
              <View
                key={peer.id}
                style={[
                  styles.card,
                  { backgroundColor: cardBackground(isDark), borderColor: borderColor(isDark) },
                ]}
              >
                <View style={styles.peerRow}>
                  <View style={[styles.deviceIcon, { backgroundColor: mutedCardBackground(isDark) }]}>
                    {primaryInstance ? (
                      <DevicePlatformIcon platform={primaryInstance.platform} color={palette.accent} />
                    ) : (
                      <Tv size={18} color={palette.accent} />
                    )}
                  </View>
                  <View style={{ flex: 1, gap: 2 }}>
                    <View style={styles.peerTitleRow}>
                      <Text numberOfLines={1} style={{ color: textColor(isDark), fontSize: 15, fontWeight: '700', flexShrink: 1 }}>
                        {displayName}
                      </Text>
                      <TrustBadge variant="trusted" online={Boolean(onlineInstance)} isDark={isDark} />
                    </View>
                    <Text numberOfLines={2} style={{ color: mutedTextColor(isDark), fontSize: 13 }}>
                      {ownerSubtitle}
                    </Text>
                  </View>
                </View>

                <View style={styles.inlineActions}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`Cast live video to ${displayName}`}
                    onPress={() => handleCastLive(peer.id, displayName, onlineInstance?.instanceId)}
                    style={[
                      styles.smallButton,
                      {
                        backgroundColor: mutedCardBackground(isDark),
                        borderWidth: 1,
                        borderColor: borderColor(isDark),
                        flexDirection: 'row',
                        gap: 5,
                      },
                    ]}
                  >
                    <Video size={14} color={textColor(isDark)} />
                    <Text style={{ color: textColor(isDark), fontSize: 13, fontWeight: '700' }}>
                      Cast
                    </Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    onPress={() =>
                      router.push({
                        pathname: '/pair-device',
                        params: { peerId: peer.id, peerName: displayName },
                      })
                    }
                    style={[
                      styles.smallButton,
                      {
                        backgroundColor: palette.accentSoft,
                        flexDirection: 'row',
                        gap: 6,
                      },
                    ]}
                  >
                    <Images size={14} color={palette.accentStrong} />
                    <Text style={{ color: palette.accentStrong, fontSize: 13, fontWeight: '700' }}>
                      Collections
                    </Text>
                  </Pressable>
                </View>

                {peerInstances.length > 0 ? (
                  <View style={[styles.detailBox, { backgroundColor: mutedCardBackground(isDark) }]}>
                    {peerInstances.map((inst) => {
                      const deviceMeta = [
                        formatPlatformLabel(inst.platform),
                        inst.os ?? null,
                        inst.deviceModel ?? null,
                        inst.app ?? null,
                        inst.status === 'online' ? 'Online' : inst.status === 'syncing' ? 'Syncing' : 'Offline',
                      ].filter(Boolean).join(' · ');
                      return (
                        <DetailRow
                          key={inst.instanceId}
                          label={inst.name !== displayName ? inst.name : formatPlatformLabel(inst.platform)}
                          value={deviceMeta}
                          isDark={isDark}
                        />
                      );
                    })}
                  </View>
                ) : null}
              </View>
            );
          })}
        </View>
      ) : null}

      {discoveredDevices.length > 0 ? (
        <View style={{ gap: 10 }}>
          <Text style={[styles.sectionHeader, { color: mutedTextColor(isDark) }]}>
            NEARBY ({discoveredDevices.length})
          </Text>
          {discoveredDevices.map((device) => {
            const verified = verifiedInstancesById.get(device.deviceId);
            const displayTitle = verified?.name || device.name;
            const resolvedPlatform = verified?.platform ?? device.platform ?? device.deviceType ?? 'unknown';
            const contextLine = [
              resolvedPlatform !== 'unknown' ? formatPlatformLabel(resolvedPlatform) : null,
              verified?.os ?? null,
              verified?.deviceModel ?? null,
              `${device.address}:${device.port}`,
            ].filter(Boolean).join(' · ');
            const ownerLine = verified
              ? [
                  verified.isOwn ? 'Your device (IoM)' : `Owner: ${verified.ownerName ?? 'Trusted contact'}`,
                  !verified.isOwn && verified.ownerEmail ? verified.ownerEmail : null,
                ].filter(Boolean).join(' · ')
              : null;

            return (
              <View
                key={device.deviceId}
                style={[
                  styles.card,
                  { backgroundColor: cardBackground(isDark), borderColor: borderColor(isDark) },
                ]}
              >
                <View style={styles.peerRow}>
                  <View style={[styles.deviceIcon, { backgroundColor: mutedCardBackground(isDark) }]}>
                    <DevicePlatformIcon platform={resolvedPlatform} color={palette.accent} />
                  </View>
                  <View style={{ flex: 1, gap: 2 }}>
                    <View style={styles.peerTitleRow}>
                      <Text numberOfLines={1} style={{ color: textColor(isDark), fontSize: 15, fontWeight: '700', flexShrink: 1 }}>
                        {displayTitle}
                      </Text>
                      <TrustBadge
                        variant={verified ? (verified.isOwn ? 'me' : 'trusted') : 'unverified'}
                        isDark={isDark}
                      />
                    </View>
                    {ownerLine ? (
                      <Text numberOfLines={1} style={{ color: textColor(isDark), fontSize: 13, fontWeight: '500' }}>
                        {ownerLine}
                      </Text>
                    ) : null}
                    <Text numberOfLines={2} style={{ color: mutedTextColor(isDark), fontSize: 13 }}>
                      {contextLine}
                    </Text>
                  </View>
                </View>
                <View style={styles.inlineActions}>
                  <Pressable
                    accessibilityRole="button"
                    disabled={!supportsPairing}
                    onPress={() => presentTrustSelection(device.deviceId, displayTitle)}
                    style={[
                      styles.smallButton,
                      {
                        backgroundColor: palette.accentSoft,
                        opacity: supportsPairing ? 1 : 0.55,
                      },
                    ]}
                  >
                    <Text style={{ color: palette.accentStrong, fontSize: 13, fontWeight: '700' }}>
                      Pair
                    </Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => void ignoreDevice(device.deviceId)}
                    style={[
                      styles.smallButton,
                      {
                        backgroundColor: mutedCardBackground(isDark),
                        borderWidth: 1,
                        borderColor: borderColor(isDark),
                      },
                    ]}
                  >
                    <Text style={{ color: textColor(isDark), fontSize: 13, fontWeight: '600' }}>
                      Ignore
                    </Text>
                  </Pressable>
                </View>
              </View>
            );
          })}
        </View>
      ) : null}
      {scannerOpen ? (
        <FotosQrScannerModal
          visible={scannerOpen}
          onClose={() => setScannerOpen(false)}
          onScanned={(scannedUrl) => {
            setScannerOpen(false);
            router.push({
              pathname: '/pair-device',
              params: { invitationUrl: scannedUrl },
            });
          }}
        />
      ) : null}
      <FotosLiveCastModal
        visible={liveCastOpen || liveCast.state !== 'idle'}
        snapshot={liveCast}
        onToggleMute={() => { void model.fotosLiveCastService?.toggleMute(); }}
        onSwitchCamera={() => { model.fotosLiveCastService?.switchCamera(); }}
        onStop={() => {
          setLiveCastOpen(false);
          void model.stopLiveCast();
        }}
      />
      <FotosEsp32CameraModal
        visible={esp32CameraOpen || esp32Camera.state !== 'idle'}
        snapshot={esp32Camera}
        onSelectConfig={(config) => { void model.configureDirectEsp32Camera(config); }}
        onRetry={handleRetryEsp32Camera}
        onStop={() => {
          setEsp32CameraOpen(false);
          void model.stopDirectEsp32Camera();
        }}
      />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  headerTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  headerTitleText: {
    fontSize: 17,
    fontWeight: '700',
  },
  headerSpinnerSlot: {
    width: 20,
    height: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  content: {
    padding: 16,
    gap: 16,
    paddingBottom: 28,
  },
  loadingState: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 32,
    gap: 10,
  },
  card: {
    borderRadius: 20,
    borderWidth: 1,
    padding: 16,
    gap: 12,
  },
  deviceCard: {
    borderRadius: 20,
    borderWidth: 1,
    overflow: 'hidden',
  },
  deviceHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 16,
    gap: 12,
  },
  deviceIcon: {
    width: 38,
    height: 38,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flexWrap: 'wrap',
  },
  peerTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  pill: {
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 2,
    flexShrink: 0,
  },
  trustBadge: {
    width: 22,
    height: 22,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  onlineDot: {
    position: 'absolute',
    right: -2,
    bottom: -2,
    width: 8,
    height: 8,
    borderRadius: 4,
    borderWidth: 1.5,
  },
  deviceBody: {
    borderTopWidth: StyleSheet.hairlineWidth,
    padding: 16,
    paddingTop: 14,
    gap: 12,
  },
  detailBox: {
    borderRadius: 14,
    paddingHorizontal: 14,
    paddingVertical: 6,
  },
  detailRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 16,
    paddingVertical: 6,
  },
  inlineActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  smallButton: {
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionRow: {
    flexDirection: 'row',
    gap: 10,
  },
  primaryButton: {
    minHeight: 46,
    borderRadius: 16,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: 14,
  },
  secondaryButton: {
    flex: 1,
    minHeight: 46,
    borderRadius: 16,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: 14,
  },
  input: {
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
  },
  sectionHeader: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.6,
    paddingHorizontal: 4,
  },
  peerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
});
