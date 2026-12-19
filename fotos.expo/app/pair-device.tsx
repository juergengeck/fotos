import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useColorScheme,
} from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AlertTriangle, Check, Images, QrCode, RefreshCw, Tv, X } from 'lucide-react-native';
import { useModel } from '../ios-ui';
import { FotosGalleryImage } from '../ios-ui/components/FotosGalleryImage';
import { FotosQrScannerModal } from '../ios-ui/components/FotosQrScannerModal';
import { useFotosLibraryAutoSyncStatus } from '../ios-ui/hooks/useFotosLibraryAutoSync';
import { useFotosOwnedCollections } from '../ios-ui/hooks/useFotosMobileGallery';
import { getFotosLibraryAutoSync } from '../ios-ui/services/FotosLibraryAutoSync';
import type { FotosNativeAlbumSummary } from '../ios-ui/services/FotosMediaLibrarySync';
import {
  buildSelectableFotosCollections,
  computeCollectionShareDiff,
  countSelectedCollectionPhotos,
  estimateCollectionTvBytes,
  FIRE_TV_MEDIA_BUDGET_BYTES,
  formatEstimatedBytes,
  selectedEstimatedBytes,
} from '../ios-ui/services/FotosCollectionSelection';
import {
  acceptFotosPairingInvitation,
  formatPairedPeerDisplayName,
  parseFotosPairingInvitationUrl,
} from '../ios-ui/services/FotosPairingInvitation';
import {
  borderColor,
  cardBackground,
  mutedCardBackground,
  mutedTextColor,
  palette,
  screenBackground,
  textColor,
} from '../src/theme';

type FlowStage =
  | { kind: 'pairing' }
  | { kind: 'error'; message: string; isKeyMismatch?: boolean }
  | { kind: 'iom-paired' }
  | { kind: 'select-peer'; peers: Array<{ id: string; name: string }> }
  | { kind: 'select-collections'; peerId: string; peerName: string; newlyPaired: boolean }
  | { kind: 'shared'; peerId: string; peerName: string; sharedCount: number; revokedCount: number };

interface ShareProgressState {
  collectionName: string;
  collectionIndex: number;
  collectionTotal: number;
  phase: 'indexing' | 'previews' | 'publishing' | 'revoking';
  processedCount: number;
  totalCount: number;
}

export default function PairDeviceScreen() {
  const params = useLocalSearchParams<{
    invitationUrl?: string;
    peerId?: string;
    peerName?: string;
  }>();
  const initialInvitationUrl = typeof params.invitationUrl === 'string' ? params.invitationUrl.trim() : '';
  const initialPeerId = typeof params.peerId === 'string' ? params.peerId.trim() : '';
  const initialPeerName = typeof params.peerName === 'string' ? params.peerName.trim() : '';

  const router = useRouter();
  const model = useModel();
  const dark = useColorScheme() === 'dark';
  const insets = useSafeAreaInsets();
  const librarySync = useFotosLibraryAutoSyncStatus(model);

  const [activeInvitationUrl, setActiveInvitationUrl] = useState(initialInvitationUrl);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [stage, setStage] = useState<FlowStage>(() => {
    if (initialPeerId) {
      return {
        kind: 'select-collections',
        peerId: initialPeerId,
        peerName: formatPairedPeerDisplayName(initialPeerName, initialPeerId),
        newlyPaired: false,
      };
    }
    if (initialInvitationUrl) {
      return { kind: 'pairing' };
    }
    return { kind: 'error', message: 'No pairing invitation was provided.' };
  });

  const [initialSharedIds, setInitialSharedIds] = useState<Set<string>>(() => new Set());
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [requestedByPeerIds, setRequestedByPeerIds] = useState<Set<string>>(() => new Set());
  const [pausedByPeerIds, setPausedByPeerIds] = useState<Set<string>>(() => new Set());
  const [nativeAlbums, setNativeAlbums] = useState<ReadonlyMap<string, FotosNativeAlbumSummary>>(() => new Map());
  const [loadingShares, setLoadingShares] = useState(false);
  const [loadingNativeAlbums, setLoadingNativeAlbums] = useState(false);
  const [savingShares, setSavingShares] = useState(false);
  const [shareError, setShareError] = useState<string | null>(null);
  const [saveProgress, setSaveProgress] = useState<ShareProgressState | null>(null);
  const [pairingElapsedSec, setPairingElapsedSec] = useState(0);
  const initializedPeerRef = useRef<string | null>(null);
  const userEditedSelectionRef = useRef(false);
  const pairingRunRef = useRef(0);

  useEffect(() => {
    if (stage.kind !== 'pairing') {
      setPairingElapsedSec(0);
      return;
    }
    setPairingElapsedSec(0);
    const interval = setInterval(() => {
      setPairingElapsedSec(prev => prev + 1);
    }, 1000);
    return () => clearInterval(interval);
  }, [stage.kind]);

  const { library, hasOwnedEntries, loading: loadingLibrary, refresh } = useFotosOwnedCollections(model, stage.kind !== 'pairing');

  // Pause background full-library indexing while pairing, loading collections, or sharing
  // so handshakes and album exports own the JS thread and storage.
  useEffect(() => {
    if (stage.kind !== 'pairing' && !loadingLibrary && !savingShares) return;
    return getFotosLibraryAutoSync(model).suspend();
  }, [loadingLibrary, model, savingShares, stage.kind]);

  useEffect(() => {
    if (initialInvitationUrl && initialInvitationUrl !== activeInvitationUrl) {
      setActiveInvitationUrl(initialInvitationUrl);
    }
  }, [initialInvitationUrl, activeInvitationUrl]);

  useEffect(() => {
    if (!initialPeerId) return;
    initializedPeerRef.current = null;
    userEditedSelectionRef.current = false;
    setStage({
      kind: 'select-collections',
      peerId: initialPeerId,
      peerName: formatPairedPeerDisplayName(initialPeerName, initialPeerId),
      newlyPaired: false,
    });
  }, [initialPeerId, initialPeerName]);

  const runPairing = useCallback(async (url: string, skipLocalKeyCompare = false) => {
    const runId = ++pairingRunRef.current;
    const parsed = parseFotosPairingInvitationUrl(url);
    if (!parsed) {
      setStage({
        kind: 'error',
        message: 'This QR code is not a valid Fotos pairing invitation.',
      });
      return;
    }

    setStage({ kind: 'pairing' });
    setShareError(null);
    const result = await acceptFotosPairingInvitation(model, parsed.invitationUrl, {
      skipLocalKeyCompare,
    });
    if (runId !== pairingRunRef.current) return;

    if (!result.success) {
      setStage({
        kind: 'error',
        message: result.error || 'Could not pair with this device.',
        isKeyMismatch: result.isKeyMismatch,
      });
      return;
    }

    if (result.mode === 'IoM') {
      setStage({ kind: 'iom-paired' });
      return;
    }

    if (result.peerId) {
      initializedPeerRef.current = null;
      userEditedSelectionRef.current = false;
      setStage({
        kind: 'select-collections',
        peerId: result.peerId,
        peerName: result.peerName || 'Fotos Fire TV',
        newlyPaired: true,
      });
      return;
    }

    try {
      const peers = await model.listTrustedFotosPeers();
      if (runId !== pairingRunRef.current) return;
      if (peers.length === 1) {
        initializedPeerRef.current = null;
        userEditedSelectionRef.current = false;
        setStage({
          kind: 'select-collections',
          peerId: peers[0].id,
          peerName: formatPairedPeerDisplayName(peers[0].name, peers[0].id),
          newlyPaired: true,
        });
        return;
      }
      setStage({ kind: 'select-peer', peers });
    } catch (error) {
      if (runId !== pairingRunRef.current) return;
      setStage({
        kind: 'error',
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }, [model, refresh]);

  useEffect(() => {
    if (initialPeerId || !activeInvitationUrl) return;
    void runPairing(activeInvitationUrl);
    return () => {
      pairingRunRef.current += 1;
    };
  }, [activeInvitationUrl, initialPeerId, runPairing]);

  const activePeerId = stage.kind === 'select-collections' || stage.kind === 'shared'
    ? stage.peerId
    : null;

  const collectionIdsKey = useMemo(
    () => library.collections.map(collection => collection.id).sort().join('|'),
    [library.collections],
  );

  const collectionsRef = useRef(library.collections);
  collectionsRef.current = library.collections;
  const nativeAlbumsRef = useRef(nativeAlbums);
  nativeAlbumsRef.current = nativeAlbums;

  useEffect(() => {
    if (!activePeerId || stage.kind !== 'select-collections') return;
    const currentCollections = collectionsRef.current;
    const ids = currentCollections.map(collection => collection.id);
    if (ids.length === 0) {
      // Wait for library collections to load before hydrating selection state;
      // otherwise we lock in an empty selection before existing shares can be read.
      setLoadingShares(loadingLibrary);
      return;
    }
    let cancelled = false;
    if (initializedPeerRef.current !== activePeerId) {
      setLoadingShares(true);
    }
    void Promise.all([
      model.listSharedFotosCollectionsForPeer(ids, activePeerId),
      model.getPeerFotosCollectionDemand(activePeerId).catch(() => null),
    ])
      .then(([shared, peerDemand]) => {
        if (cancelled) return;
        setInitialSharedIds(shared);
        const requested = new Set<string>();
        const paused = new Set<string>();
        for (const entry of peerDemand?.entries ?? []) {
          if (entry.scopeKind !== 'collection') continue;
          if (entry.mode === 'request') requested.add(entry.scopeId);
          else if (entry.mode === 'pause') paused.add(entry.scopeId);
        }
        setRequestedByPeerIds(requested);
        setPausedByPeerIds(paused);
        if (initializedPeerRef.current !== activePeerId || !userEditedSelectionRef.current) {
          initializedPeerRef.current = activePeerId;
          setSelectedIds(new Set(shared));
        }
        // Advertise this library's available collections to the paired TV as canonical RuntimeSupply.
        const nativeCounts = new Map<string, number>();
        for (const [colId, summary] of nativeAlbumsRef.current.entries()) {
          nativeCounts.set(colId, summary.assetCount);
        }
        void model.publishFotosCollectionSupplyForPeer(activePeerId, currentCollections, nativeCounts);
      })
      .catch(() => {
        if (!cancelled) {
          setInitialSharedIds(new Set());
          setRequestedByPeerIds(new Set());
          setPausedByPeerIds(new Set());
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingShares(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activePeerId, collectionIdsKey, loadingLibrary, model, stage.kind]);

  useEffect(() => {
    if (stage.kind !== 'select-collections') return;
    let cancelled = false;
    const startedAt = Date.now();
    setLoadingNativeAlbums(true);
    void model
      .getNativeFotosAlbumSummaries()
      .then(summaries => {
        if (!cancelled) {
          console.log(`[FotosFlow][perf] F4.native-albums: ${Date.now() - startedAt}ms (${summaries.size} albums)`);
          setNativeAlbums(summaries);
        }
      })
      .catch(() => {
        if (!cancelled) setNativeAlbums(new Map());
      })
      .finally(() => {
        if (!cancelled) setLoadingNativeAlbums(false);
      });
    return () => {
      cancelled = true;
    };
  }, [model, stage.kind]);

  const selectableCollections = useMemo(
    () => buildSelectableFotosCollections(library, initialSharedIds, nativeAlbums, {
      assumeIndexedCollectionsComplete: hasOwnedEntries,
    }),
    [hasOwnedEntries, library, initialSharedIds, nativeAlbums],
  );

  const shareableCollections = useMemo(
    () => selectableCollections.filter(item => item.canShare),
    [selectableCollections],
  );

  const validCollectionIds = useMemo(
    () => new Set(shareableCollections.map(item => item.id)),
    [shareableCollections],
  );

  const diff = useMemo(
    () => computeCollectionShareDiff(initialSharedIds, selectedIds, validCollectionIds),
    [initialSharedIds, selectedIds, validCollectionIds],
  );

  const selectedPhotoCount = useMemo(
    () => countSelectedCollectionPhotos(library.collections, selectedIds, nativeAlbums),
    [library.collections, selectedIds, nativeAlbums],
  );

  const selectedTvBytes = useMemo(
    () => selectedEstimatedBytes(library.collections, selectedIds, nativeAlbums),
    [library.collections, selectedIds, nativeAlbums],
  );

  const overTvBudget = selectedTvBytes > FIRE_TV_MEDIA_BUDGET_BYTES;

  const allShareableSelected =
    shareableCollections.length > 0
    && shareableCollections.every(item => selectedIds.has(item.id));

  const closeScreen = useCallback(() => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace('/(tabs)/library');
    }
  }, [router]);

  const toggleCollection = useCallback((id: string) => {
    userEditedSelectionRef.current = true;
    setShareError(null);
    setSelectedIds(current => {
      const next = new Set(current);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  }, []);

  const toggleAllCollections = useCallback(() => {
    userEditedSelectionRef.current = true;
    setShareError(null);
    if (allShareableSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(shareableCollections.map(item => item.id)));
    }
  }, [allShareableSelected, shareableCollections]);

  const applySelection = useCallback(async () => {
    if (stage.kind !== 'select-collections' || savingShares) return;
    const { peerId, peerName } = stage;
    const totalOps = diff.toShare.length + diff.toRevoke.length;
    if (totalOps === 0) {
      closeScreen();
      return;
    }

    setSavingShares(true);
    setShareError(null);
    const updatedShared = new Set(initialSharedIds);
    const errors: string[] = [];
    let completedOps = 0;

    try {
      for (const collectionId of diff.toShare) {
        completedOps += 1;
        const shareName = library.collections.find(c => c.id === collectionId)?.name ?? collectionId;
        const collectionIndex = completedOps;
        setSaveProgress({
          collectionName: shareName,
          collectionIndex,
          collectionTotal: totalOps,
          phase: 'previews',
          processedCount: 0,
          totalCount: 0,
        });
        try {
          // Flow 04: this screen shares with a paired Fire TV (thin display
          // receiver). Raw video originals stay out of the snapshot so the
          // stick never imports multi-GB originals; playback streams them.
          await model.shareFotosCollection(collectionId, peerId, progress => {
            setSaveProgress({
              collectionName: shareName,
              collectionIndex,
              collectionTotal: totalOps,
              phase: progress.phase ?? 'previews',
              processedCount: progress.processedCount,
              totalCount: progress.totalCount,
            });
          }, {snapshotBlobPolicy: 'exclude-video-originals'});
          updatedShared.add(collectionId);
        } catch (error) {
          errors.push(`${shareName}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }

      for (const collectionId of diff.toRevoke) {
        completedOps += 1;
        const name = library.collections.find(c => c.id === collectionId)?.name ?? collectionId;
        setSaveProgress({
          collectionName: name,
          collectionIndex: completedOps,
          collectionTotal: totalOps,
          phase: 'revoking',
          processedCount: 0,
          totalCount: 1,
        });
        try {
          await model.revokeFotosCollectionForPeer(collectionId, peerId);
          updatedShared.delete(collectionId);
        } catch (error) {
          errors.push(`${name}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }

      setInitialSharedIds(updatedShared);
      setSelectedIds(new Set(updatedShared));

      if (errors.length > 0) {
        setShareError(errors.join('\n'));
      } else {
        setStage({
          kind: 'shared',
          peerId,
          peerName,
          sharedCount: diff.toShare.length,
          revokedCount: diff.toRevoke.length,
        });
      }
    } finally {
      setSavingShares(false);
      setSaveProgress(null);
    }
  }, [closeScreen, diff, initialSharedIds, library.collections, model, savingShares, stage]);

  const headerTitle =
    stage.kind === 'pairing'
      ? 'Pairing Device'
      : stage.kind === 'select-collections'
        ? 'Select Collections'
        : stage.kind === 'shared'
          ? 'Collections Shared'
          : stage.kind === 'iom-paired'
            ? 'Device Paired'
            : stage.kind === 'select-peer'
              ? 'Choose Device'
              : 'Pair Device';

  const headerSubtitle =
    stage.kind === 'select-collections'
      ? `${stage.newlyPaired ? 'Paired with' : 'Sharing with'} ${stage.peerName}`
      : stage.kind === 'shared'
        ? stage.peerName
        : undefined;

  const hasChanges = diff.toShare.length > 0 || diff.toRevoke.length > 0;
  const actionButtonLabel = (() => {
    if (savingShares) {
      if (!saveProgress) return 'Sharing…';
      if (saveProgress.phase === 'indexing') return 'Syncing collection photos…';
      if (saveProgress.phase === 'publishing') return 'Publishing to Fire TV…';
      if (saveProgress.phase === 'revoking') return 'Updating TV shares…';
      return 'Preparing TV HD previews…';
    }
    if (stage.kind !== 'select-collections') return 'Done';
    if (!hasChanges) {
      return selectedIds.size > 0 ? 'Done' : 'Select a Collection';
    }
    if (diff.toRevoke.length === 0) {
      const count = diff.toShare.length;
      return `Share ${count} ${count === 1 ? 'Collection' : 'Collections'} to ${stage.peerName}`;
    }
    if (diff.toShare.length === 0) {
      return `Remove ${diff.toRevoke.length} ${diff.toRevoke.length === 1 ? 'Collection' : 'Collections'}`;
    }
    return `Save Changes (${selectedIds.size} shared)`;
  })();

  const actionButtonDisabled =
    savingShares || (stage.kind === 'select-collections' && !hasChanges && selectedIds.size === 0);

  return (
    <View
      style={[
        styles.screen,
        {
          backgroundColor: screenBackground(dark),
          paddingTop: insets.top,
          paddingBottom: insets.bottom,
        },
      ]}
    >
      <View style={[styles.header, { borderBottomColor: borderColor(dark) }]}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Close pairing flow"
          onPress={closeScreen}
          style={styles.iconButton}
        >
          <X size={22} color={textColor(dark)} />
        </Pressable>
        <View style={styles.headerCenter}>
          <Text numberOfLines={1} style={[styles.headerTitle, { color: textColor(dark) }]}>
            {headerTitle}
          </Text>
          {headerSubtitle ? (
            <Text numberOfLines={1} style={[styles.headerSubtitle, { color: mutedTextColor(dark) }]}>
              {headerSubtitle}
            </Text>
          ) : null}
        </View>
        {stage.kind === 'select-collections' && shareableCollections.length > 1 ? (
          <Pressable
            accessibilityRole="button"
            disabled={savingShares}
            onPress={toggleAllCollections}
            style={styles.headerAction}
          >
            <Text style={styles.accentActionText}>
              {allShareableSelected ? 'None' : 'All'}
            </Text>
          </Pressable>
        ) : (
          <View style={styles.iconButton} />
        )}
      </View>

      {stage.kind === 'pairing' ? (
        <View style={styles.centered}>
          <View style={[styles.badgeCircle, { backgroundColor: palette.accentSoft }]}>
            <Tv size={32} color={palette.accent} />
          </View>
          <ActivityIndicator size="large" color={palette.accent} />
          <Text style={[styles.heroTitle, { color: textColor(dark) }]}>
            Connecting to your Fire TV…
          </Text>
          <View style={styles.pairingProgressWrap}>
            <View style={[styles.progressTrack, { backgroundColor: mutedCardBackground(dark) }]}>
              <View
                style={[
                  styles.progressFill,
                  {
                    width: `${Math.min(92, Math.max(18, Math.round(18 + pairingElapsedSec * 5)))}%`,
                  },
                ]}
              />
            </View>
            <Text style={[styles.progressMeta, { color: mutedTextColor(dark) }]}>
              {pairingElapsedSec < 3
                ? 'Step 1 of 3 · Reaching Fire TV relay…'
                : pairingElapsedSec < 8
                  ? 'Step 2 of 3 · Exchanging encrypted keys…'
                  : `Step 3 of 3 · Waiting for Fire TV to finish securing (${pairingElapsedSec}s)…`}
            </Text>
          </View>
          <Text style={[styles.statusText, { color: mutedTextColor(dark) }]}>
            If your TV asks to confirm a new device key, select “Trust new key” with your TV remote.
          </Text>
        </View>
      ) : stage.kind === 'error' ? (
        <View style={styles.centered}>
          <View style={[styles.badgeCircle, { backgroundColor: '#fdebe7' }]}>
            <AlertTriangle size={30} color={palette.danger} />
          </View>
          <Text style={[styles.heroTitle, { color: textColor(dark) }]}>
            {stage.isKeyMismatch ? 'Device identity changed' : 'Pairing did not complete'}
          </Text>
          <Text style={[styles.statusText, { color: mutedTextColor(dark) }]}>
            {stage.isKeyMismatch
              ? 'This TV presented a different cryptographic key than before (for example after reinstalling the TV app). Only continue if you are looking at the TV screen right now.'
              : stage.message.includes('user declined to trust changed key')
                ? 'The TV declined this device’s new key. Tap Try Again, then select “Trust new key” on your TV screen if you reinstalled Fotos or are pairing another device.'
                : stage.message}
          </Text>
          <View style={styles.buttonStack}>
            {stage.isKeyMismatch && activeInvitationUrl ? (
              <Pressable
                accessibilityRole="button"
                onPress={() => void runPairing(activeInvitationUrl, true)}
                style={styles.primaryButton}
              >
                <Text style={styles.primaryButtonText}>Trust New Key &amp; Pair</Text>
              </Pressable>
            ) : activeInvitationUrl ? (
              <Pressable
                accessibilityRole="button"
                onPress={() => void runPairing(activeInvitationUrl)}
                style={styles.primaryButton}
              >
                <RefreshCw size={16} color="#ffffff" />
                <Text style={styles.primaryButtonText}>Try Again</Text>
              </Pressable>
            ) : null}
            <Pressable
              accessibilityRole="button"
              onPress={() => setScannerOpen(true)}
              style={[
                styles.secondaryButton,
                { backgroundColor: cardBackground(dark), borderColor: borderColor(dark) },
              ]}
            >
              <QrCode size={16} color={textColor(dark)} />
              <Text style={[styles.secondaryButtonText, { color: textColor(dark) }]}>
                Scan Another QR Code
              </Text>
            </Pressable>
          </View>
        </View>
      ) : stage.kind === 'iom-paired' ? (
        <View style={styles.centered}>
          <View style={[styles.badgeCircle, { backgroundColor: palette.accentSoft }]}>
            <Check size={32} color={palette.accent} />
          </View>
          <Text style={[styles.heroTitle, { color: textColor(dark) }]}>
            Device Paired
          </Text>
          <Text style={[styles.statusText, { color: mutedTextColor(dark) }]}>
            This device has been added to your Internet of Me and will sync automatically.
          </Text>
          <View style={styles.buttonStack}>
            <Pressable accessibilityRole="button" onPress={closeScreen} style={styles.primaryButton}>
              <Text style={styles.primaryButtonText}>Done</Text>
            </Pressable>
          </View>
        </View>
      ) : stage.kind === 'select-peer' ? (
        <ScrollView contentContainerStyle={styles.content}>
          <View
            style={[
              styles.card,
              { backgroundColor: cardBackground(dark), borderColor: borderColor(dark) },
            ]}
          >
            <Text style={[styles.sectionTitle, { color: textColor(dark) }]}>
              Choose which device to share with
            </Text>
            <Text style={{ color: mutedTextColor(dark), fontSize: 13, lineHeight: 19 }}>
              Pairing succeeded. Pick your Fire TV below to choose collections for it.
            </Text>
            {stage.peers.length === 0 ? (
              <Text style={{ color: mutedTextColor(dark), fontSize: 14 }}>
                No trusted devices are visible yet. Pull to refresh on the Devices tab in a moment.
              </Text>
            ) : (
              stage.peers.map(peer => (
                <Pressable
                  key={peer.id}
                  accessibilityRole="button"
                  onPress={() => {
                    initializedPeerRef.current = null;
                    userEditedSelectionRef.current = false;
                    setStage({
                      kind: 'select-collections',
                      peerId: peer.id,
                      peerName: formatPairedPeerDisplayName(peer.name, peer.id),
                      newlyPaired: true,
                    });
                  }}
                  style={[
                    styles.peerRow,
                    { backgroundColor: mutedCardBackground(dark), borderColor: borderColor(dark) },
                  ]}
                >
                  <Tv size={18} color={palette.accent} />
                  <Text style={{ color: textColor(dark), fontSize: 15, fontWeight: '600', flex: 1 }}>
                    {formatPairedPeerDisplayName(peer.name, peer.id)}
                  </Text>
                  <Text style={styles.accentActionText}>Select</Text>
                </Pressable>
              ))
            )}
          </View>
        </ScrollView>
      ) : stage.kind === 'shared' ? (
        <View style={styles.centered}>
          <View style={[styles.badgeCircle, { backgroundColor: palette.accentSoft }]}>
            <Check size={32} color={palette.accent} />
          </View>
          <Text style={[styles.heroTitle, { color: textColor(dark) }]}>
            Ready on {stage.peerName}
          </Text>
          <Text style={[styles.statusText, { color: mutedTextColor(dark) }]}>
            {stage.sharedCount > 0 && stage.revokedCount > 0
              ? `Shared ${stage.sharedCount} and removed ${stage.revokedCount} ${stage.revokedCount === 1 ? 'collection' : 'collections'} on ${stage.peerName}.`
              : stage.sharedCount > 0
                ? `Shared ${stage.sharedCount} ${stage.sharedCount === 1 ? 'collection' : 'collections'} with ${stage.peerName}. Your photos will appear on the TV shortly.`
                : `Removed ${stage.revokedCount} ${stage.revokedCount === 1 ? 'collection' : 'collections'} from ${stage.peerName}.`}
          </Text>
          <View style={styles.buttonStack}>
            <Pressable accessibilityRole="button" onPress={closeScreen} style={styles.primaryButton}>
              <Text style={styles.primaryButtonText}>Done</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                setStage({
                  kind: 'select-collections',
                  peerId: stage.peerId,
                  peerName: stage.peerName,
                  newlyPaired: false,
                });
              }}
              style={[
                styles.secondaryButton,
                { backgroundColor: cardBackground(dark), borderColor: borderColor(dark) },
              ]}
            >
              <Text style={[styles.secondaryButtonText, { color: textColor(dark) }]}>
                Adjust Collections
              </Text>
            </Pressable>
          </View>
        </View>
      ) : (
        <>
          <ScrollView contentContainerStyle={styles.content}>
            <View
              style={[
                styles.pairedBanner,
                { backgroundColor: cardBackground(dark), borderColor: palette.accent },
              ]}
            >
              <View style={[styles.bannerIcon, { backgroundColor: palette.accentSoft }]}>
                <Tv size={20} color={palette.accent} />
              </View>
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={{ color: textColor(dark), fontSize: 15, fontWeight: '700' }}>
                  {stage.newlyPaired ? `Paired with ${stage.peerName}` : stage.peerName}
                </Text>
                <Text style={{ color: mutedTextColor(dark), fontSize: 13, lineHeight: 18 }}>
                  Choose which photo collections to display on this TV. Uncheck any collection to stop sharing it.
                </Text>
              </View>
            </View>

            {shareError ? (
              <View
                style={[
                  styles.card,
                  { backgroundColor: cardBackground(dark), borderColor: palette.danger },
                ]}
              >
                <Text accessibilityRole="alert" style={styles.errorText}>
                  {shareError}
                </Text>
              </View>
            ) : null}

            {(loadingLibrary || loadingShares || loadingNativeAlbums) && selectableCollections.length === 0 ? (
              <View style={styles.loadingBlock}>
                <ActivityIndicator color={palette.accent} />
                <Text style={{ color: mutedTextColor(dark), fontSize: 14 }}>
                  Loading your collections…
                </Text>
              </View>
            ) : selectableCollections.length === 0 ? (
              <View
                style={[
                  styles.card,
                  { backgroundColor: cardBackground(dark), borderColor: borderColor(dark) },
                ]}
              >
                <View style={styles.emptyHeader}>
                  <Images size={24} color={mutedTextColor(dark)} />
                  <Text style={[styles.sectionTitle, { color: textColor(dark) }]}>
                    {librarySync.running ? 'Indexing your albums…' : 'No collections yet'}
                  </Text>
                </View>
                <Text style={{ color: mutedTextColor(dark), fontSize: 14, lineHeight: 20 }}>
                  {librarySync.running
                    ? (librarySync.discoveredCount > 0
                      ? `Syncing your photo library (${librarySync.processedCount}/${librarySync.discoveredCount}). Your albums will appear here automatically.`
                      : 'Syncing your photo library and albums. They will appear here automatically.')
                    : 'Sync your photo library or create a collection from your gallery, then return to Devices to select collections for this TV.'}
                </Text>
                {librarySync.running && librarySync.discoveredCount > 0 ? (
                  <View style={[styles.progressTrack, { backgroundColor: mutedCardBackground(dark) }]}>
                    <View
                      style={[
                        styles.progressFill,
                        {
                          width: `${Math.min(100, Math.round((librarySync.processedCount / librarySync.discoveredCount) * 100))}%`,
                        },
                      ]}
                    />
                  </View>
                ) : null}
                {!librarySync.running ? (
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => router.replace('/(tabs)/runtime')}
                    style={[
                      styles.secondaryButton,
                      { backgroundColor: mutedCardBackground(dark), borderColor: borderColor(dark) },
                    ]}
                  >
                    <Text style={[styles.secondaryButtonText, { color: textColor(dark) }]}>
                      Open Photo Sync
                    </Text>
                  </Pressable>
                ) : null}
              </View>
            ) : (
              <View style={{ gap: 10 }}>
                {selectableCollections.map(item => {
                  const selected = selectedIds.has(item.id);
                  const requestedOnTv = requestedByPeerIds.has(item.id) && !item.alreadyShared;
                  const pausedOnTv = pausedByPeerIds.has(item.id) && item.alreadyShared;
                  const photoLabel = `${item.photoCount} ${item.photoCount === 1 ? 'photo' : 'photos'}`;
                  const tvEstimate = `${formatEstimatedBytes(estimateCollectionTvBytes(item.photoCount))} on TV`;
                  const subtitle = !item.canShare
                    ? (item.photoCount === 0
                      ? 'No photos yet'
                      : `${item.availableCount} of ${item.photoCount} synced`)
                    : requestedOnTv
                      ? `${photoLabel} · Requested on TV`
                      : pausedOnTv
                        ? `${photoLabel} · Paused on TV`
                        : item.alreadyShared
                          ? `${photoLabel} · Currently on TV`
                          : `${photoLabel} · ${tvEstimate}`;

                  return (
                    <Pressable
                      key={item.id}
                      accessibilityRole="checkbox"
                      accessibilityState={{ checked: selected, disabled: !item.canShare || savingShares }}
                      disabled={!item.canShare || savingShares}
                      onPress={() => toggleCollection(item.id)}
                      style={[
                        styles.collectionCard,
                        {
                          backgroundColor: cardBackground(dark),
                          borderColor: selected ? palette.accent : borderColor(dark),
                          borderWidth: selected ? 2 : 1,
                          opacity: item.canShare ? 1 : 0.55,
                        },
                      ]}
                    >
                      <View
                        style={[
                          styles.thumbBox,
                          { backgroundColor: mutedCardBackground(dark) },
                        ]}
                      >
                        {item.coverEntry || item.coverAssetId ? (
                          <FotosGalleryImage
                            item={{
                              asset: item.coverAssetId ? { id: item.coverAssetId } : undefined,
                              entry: item.coverEntry,
                            }}
                          />
                        ) : (
                          <Images size={22} color={mutedTextColor(dark)} />
                        )}
                      </View>
                      <View style={{ flex: 1, gap: 3 }}>
                        <Text
                          numberOfLines={1}
                          style={{ color: textColor(dark), fontSize: 16, fontWeight: '700' }}
                        >
                          {item.name}
                        </Text>
                        <Text
                          numberOfLines={1}
                          style={{
                            color: item.alreadyShared ? palette.accentStrong : mutedTextColor(dark),
                            fontSize: 13,
                          }}
                        >
                          {subtitle}
                        </Text>
                      </View>
                      <View
                        style={[
                          styles.checkbox,
                          selected
                            ? { backgroundColor: palette.accent, borderColor: palette.accent }
                            : { backgroundColor: 'transparent', borderColor: borderColor(dark) },
                        ]}
                      >
                        {selected ? <Check size={15} color="#ffffff" /> : null}
                      </View>
                    </Pressable>
                  );
                })}
              </View>
            )}
          </ScrollView>

          <View
            style={[
              styles.footer,
              {
                backgroundColor: cardBackground(dark),
                borderTopColor: borderColor(dark),
              },
            ]}
          >
            {savingShares && saveProgress ? (() => {
              const phaseTitle =
                saveProgress.phase === 'indexing'
                  ? 'Syncing photos'
                  : saveProgress.phase === 'publishing'
                    ? `Publishing to ${stage.peerName}`
                    : saveProgress.phase === 'revoking'
                      ? `Removing from ${stage.peerName}`
                      : 'Preparing TV HD previews';
              const hasCounts = saveProgress.totalCount > 0 && (saveProgress.phase === 'indexing' || saveProgress.phase === 'previews');
              const pct = hasCounts
                ? Math.min(100, Math.round((saveProgress.processedCount / saveProgress.totalCount) * 100))
                : saveProgress.phase === 'publishing'
                  ? (saveProgress.processedCount > 0 ? 100 : 88)
                  : 35;
              const multiPrefix = saveProgress.collectionTotal > 1
                ? `(${saveProgress.collectionIndex}/${saveProgress.collectionTotal}) `
                : '';
              return (
                <View
                  style={[
                    styles.shareProgressBox,
                    { backgroundColor: mutedCardBackground(dark), borderColor: borderColor(dark) },
                  ]}
                >
                  <View style={styles.shareProgressHeader}>
                    <Text numberOfLines={1} style={[styles.shareProgressTitle, { color: textColor(dark) }]}>
                      {`${multiPrefix}${phaseTitle} · ${saveProgress.collectionName}`}
                    </Text>
                    <Text style={[styles.shareProgressCount, { color: palette.accentStrong }]}>
                      {hasCounts ? `${saveProgress.processedCount}/${saveProgress.totalCount} · ${pct}%` : `${pct}%`}
                    </Text>
                  </View>
                  <View style={[styles.progressTrack, { backgroundColor: borderColor(dark) }]}>
                    <View style={[styles.progressFill, { width: `${pct}%` }]} />
                  </View>
                </View>
              );
            })() : (
              <>
                <Text style={{ color: mutedTextColor(dark), fontSize: 13, textAlign: 'center' }}>
                  {selectedIds.size > 0
                    ? `${selectedIds.size} ${selectedIds.size === 1 ? 'collection' : 'collections'} selected · ${selectedPhotoCount} ${selectedPhotoCount === 1 ? 'photo' : 'photos'} · ${formatEstimatedBytes(selectedTvBytes)} on TV`
                    : `Select collections to show on ${stage.peerName}`}
                </Text>
                {overTvBudget ? (
                  <Text style={{ color: mutedTextColor(dark), fontSize: 12, textAlign: 'center' }}>
                    Over 512 MB — favorites and recent photos stay in HD; older photos browse via thumbnails.
                  </Text>
                ) : null}
              </>
            )}
            <Pressable
              accessibilityRole="button"
              disabled={actionButtonDisabled}
              onPress={() => void applySelection()}
              style={[
                styles.primaryButton,
                actionButtonDisabled && styles.disabledButton,
              ]}
            >
              {savingShares ? <ActivityIndicator color="#ffffff" size="small" /> : null}
              <Text numberOfLines={1} style={styles.primaryButtonText}>
                {actionButtonLabel}
              </Text>
            </Pressable>
          </View>
        </>
      )}

      <FotosQrScannerModal
        visible={scannerOpen}
        onClose={() => setScannerOpen(false)}
        onScanned={scannedUrl => {
          setScannerOpen(false);
          if (scannedUrl === activeInvitationUrl) {
            void runPairing(scannedUrl);
          } else {
            setActiveInvitationUrl(scannedUrl);
          }
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 10,
  },
  iconButton: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerCenter: {
    flex: 1,
    alignItems: 'center',
    gap: 2,
  },
  headerTitle: {
    fontSize: 17,
    fontWeight: '700',
  },
  headerSubtitle: {
    fontSize: 12,
  },
  headerAction: {
    minWidth: 44,
    alignItems: 'flex-end',
    justifyContent: 'center',
    paddingVertical: 6,
  },
  accentActionText: {
    color: palette.accent,
    fontSize: 14,
    fontWeight: '700',
  },
  centered: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 28,
    gap: 14,
  },
  badgeCircle: {
    width: 68,
    height: 68,
    borderRadius: 34,
    alignItems: 'center',
    justifyContent: 'center',
  },
  heroTitle: {
    fontSize: 21,
    fontWeight: '700',
    textAlign: 'center',
  },
  statusText: {
    fontSize: 14,
    lineHeight: 21,
    textAlign: 'center',
    maxWidth: 320,
  },
  buttonStack: {
    width: '100%',
    maxWidth: 320,
    gap: 10,
    marginTop: 8,
  },
  content: {
    padding: 16,
    gap: 14,
    paddingBottom: 28,
  },
  pairedBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    borderRadius: 18,
    borderWidth: 1,
    padding: 14,
  },
  bannerIcon: {
    width: 42,
    height: 42,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  card: {
    borderRadius: 18,
    borderWidth: 1,
    padding: 16,
    gap: 12,
  },
  sectionTitle: {
    fontSize: 16,
    fontWeight: '700',
  },
  emptyHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  loadingBlock: {
    alignItems: 'center',
    paddingVertical: 32,
    gap: 10,
  },
  collectionCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    borderRadius: 16,
    padding: 12,
  },
  thumbBox: {
    width: 56,
    height: 56,
    borderRadius: 10,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
  },
  checkbox: {
    width: 26,
    height: 26,
    borderRadius: 13,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  peerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  footer: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 14,
    gap: 10,
  },
  primaryButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    borderRadius: 14,
    backgroundColor: palette.accent,
    minHeight: 48,
    paddingHorizontal: 18,
    paddingVertical: 12,
  },
  disabledButton: {
    opacity: 0.45,
  },
  primaryButtonText: {
    color: '#ffffff',
    fontSize: 15,
    fontWeight: '700',
  },
  secondaryButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    borderRadius: 14,
    borderWidth: 1,
    minHeight: 46,
    paddingHorizontal: 18,
    paddingVertical: 12,
  },
  secondaryButtonText: {
    fontSize: 15,
    fontWeight: '600',
  },
  errorText: {
    color: palette.danger,
    fontSize: 13,
    lineHeight: 18,
  },
  pairingProgressWrap: {
    width: '100%',
    maxWidth: 300,
    gap: 8,
    marginTop: 4,
  },
  progressTrack: {
    width: '100%',
    height: 6,
    borderRadius: 999,
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    borderRadius: 999,
    backgroundColor: palette.accent,
  },
  progressMeta: {
    fontSize: 12,
    textAlign: 'center',
  },
  shareProgressBox: {
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 8,
  },
  shareProgressHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  shareProgressTitle: {
    flex: 1,
    fontSize: 13,
    fontWeight: '600',
  },
  shareProgressCount: {
    fontSize: 12,
    fontWeight: '700',
  },
});
